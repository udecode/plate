import type { Processor, Plugin as UnifiedPlugin } from 'unified';

import type { Link, Parent, Root } from '../mdast';
import { collectSafeBareLinksWith } from './markdownBareLinksProbe';
import { getMarkdownPeers } from './markdownPeers';

type LinkHandleState = {
  handlers: Record<string, unknown>;
  options: { resourceLink?: boolean | null };
  stack: string[];
};

type LinkHandle = ((
  node: Link,
  parent: Parent | undefined,
  state: LinkHandleState,
  info: unknown
) => string) & {
  peek?: (
    node: Link,
    parent: Parent | undefined,
    state: LinkHandleState,
    info: unknown
  ) => string;
};

const BARE_AUTOLINK_PROBE = 'https://a.b';

const captureDefaultLinkHandler = (): LinkHandle => {
  const { remarkStringify, unified } = getMarkdownPeers();
  let captured: LinkHandle | undefined;

  unified()
    .use(remarkStringify, {
      handlers: {
        root: (
          _node: unknown,
          _parent: unknown,
          state: LinkHandleState
        ): string => {
          captured = state.handlers.link as LinkHandle;

          return '';
        },
      },
    })
    .stringify({ children: [], type: 'root' });

  if (!captured) {
    throw new Error('Failed to capture default Markdown link handler.');
  }

  return captured;
};

let cachedDefaultLinkHandler: LinkHandle | null = null;

const getDefaultLinkHandler = (): LinkHandle => {
  cachedDefaultLinkHandler ??= captureDefaultLinkHandler();

  return cachedDefaultLinkHandler;
};

let activeBareLinks: ReadonlySet<Link> | null = null;

export const withBareLinks = <T>(
  bareLinks: ReadonlySet<Link>,
  run: () => T
): T => {
  const previous = activeBareLinks;

  activeBareLinks = bareLinks;
  try {
    return run();
  } finally {
    activeBareLinks = previous;
  }
};

const needsExplicitTableCellLink = (node: Link, state: LinkHandleState) =>
  state.stack.includes('tableCell') &&
  node.url.includes('|') &&
  !state.options.resourceLink;

const writeResourceLink = (
  node: Link,
  parent: Parent | undefined,
  state: LinkHandleState,
  info: unknown
) => {
  const previous = state.options.resourceLink;

  state.options.resourceLink = true;
  try {
    return getDefaultLinkHandler()(node, parent, state, info);
  } finally {
    state.options.resourceLink = previous;
  }
};

const plateLinkHandler: LinkHandle = (node, parent, state, info) => {
  if (needsExplicitTableCellLink(node, state)) {
    return writeResourceLink(node, parent, state, info);
  }
  if (activeBareLinks?.has(node)) {
    return node.url;
  }

  return getDefaultLinkHandler()(node, parent, state, info);
};

plateLinkHandler.peek = (node, parent, state, info) => {
  if (needsExplicitTableCellLink(node, state)) {
    return '[';
  }
  if (activeBareLinks?.has(node)) {
    return node.url[0] ?? '';
  }

  const handler = getDefaultLinkHandler();

  return handler.peek
    ? handler.peek(node, parent, state, info)
    : handler(node, parent, state, info);
};

const bareLinkWriterExtension = Object.freeze({
  handlers: {
    link: plateLinkHandler,
  },
});

export const isBareLinkWriterExtension = (extension: unknown): boolean =>
  extension === bareLinkWriterExtension;

/**
 * Installs Plate's link serializer handler before user remark plugins and
 * `remarkStringifyOptions` so user-configured `handlers.link` still overrides
 * it. Handles GFM table-cell pipe URLs as explicit links and writes verified
 * bare URLs without angle brackets.
 */
export const remarkBareLinkWriter: UnifiedPlugin<[], Root> = function (
  this: Processor
) {
  const data = this.data() as { toMarkdownExtensions?: unknown[] };

  (data.toMarkdownExtensions ??= []).push(bareLinkWriterExtension);
};

export const detectsBareAutolinks = (
  parse: (source: string) => Root
): boolean => {
  try {
    const root = parse(BARE_AUTOLINK_PROBE);
    const first = root.children[0];

    if (first?.type !== 'paragraph' || first.children.length !== 1) {
      return false;
    }

    const [link] = first.children;

    return (
      link?.type === 'link' &&
      link.url === BARE_AUTOLINK_PROBE &&
      link.children.length === 1 &&
      link.children[0]?.type === 'text' &&
      link.children[0].value === BARE_AUTOLINK_PROBE
    );
  } catch {
    return false;
  }
};

export const collectSafeBareLinks = (
  tree: Root,
  io: Readonly<{
    parse: (source: string) => Root;
    stringify: (tree: Root) => string;
  }>
): ReadonlySet<Link> =>
  collectSafeBareLinksWith(tree, { ...io, withBareLinks });
