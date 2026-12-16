import { dequal } from 'dequal';
import type {
  Heading,
  Link,
  Nodes,
  Paragraph,
  Parent,
  Root,
  TableCell,
} from 'mdast';
import type { Processor, Plugin as UnifiedPlugin } from 'unified';

import { getMarkdownPeers } from '#markdown-peers';

import { isBareAutolinkLiteral } from '../../../internal/utils/urlPolicy';
import { joinMarkdownTexts } from './markdownIntrinsics';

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

type BareLinkContainer = Heading | Paragraph | TableCell;

const BARE_AUTOLINK_PROBE = 'https://a.b';
const MAX_CANDIDATES_PER_CONTAINER = 512;
const EMPTY_BARE_LINKS: ReadonlySet<Link> = new Set();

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

const hasControlCharacter = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
};

const isBareLinkCandidate = (node: Link, inTableCell: boolean): boolean =>
  !node.title &&
  node.children.length === 1 &&
  node.children[0]?.type === 'text' &&
  node.children[0].value === node.url &&
  isBareAutolinkLiteral(node.url) &&
  !hasControlCharacter(node.url) &&
  (!inTableCell || !node.url.includes('|'));

const collectContainerLinks = (
  node: Nodes,
  inTableCell: boolean,
  allLinks: Link[],
  candidates: Array<{ allLinkIndex: number; link: Link }>
) => {
  if (node.type === 'link') {
    const allLinkIndex = allLinks.length;

    allLinks.push(node);
    if (isBareLinkCandidate(node, inTableCell)) {
      candidates.push({ allLinkIndex, link: node });
    }
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectContainerLinks(child, inTableCell, allLinks, candidates);
    }
  }
};

type CandidateContainerEntry = Readonly<{
  allLinkCount: number;
  candidates: ReadonlyArray<Readonly<{ allLinkIndex: number; link: Link }>>;
  container: BareLinkContainer;
}>;

const collectCandidateContainers = (
  node: Nodes,
  entries: CandidateContainerEntry[]
) => {
  if (
    node.type === 'paragraph' ||
    node.type === 'heading' ||
    node.type === 'tableCell'
  ) {
    const allLinks: Link[] = [];
    const candidates: Array<{ allLinkIndex: number; link: Link }> = [];

    collectContainerLinks(
      node,
      node.type === 'tableCell',
      allLinks,
      candidates
    );
    if (
      candidates.length > 0 &&
      candidates.length <= MAX_CANDIDATES_PER_CONTAINER
    ) {
      entries.push({
        allLinkCount: allLinks.length,
        candidates,
        container: node,
      });
    }

    return;
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectCandidateContainers(child, entries);
    }
  }
};

const wrapContainer = (container: BareLinkContainer): Root =>
  container.type === 'tableCell'
    ? {
        children: [
          {
            align: [null],
            children: [{ children: [container], type: 'tableRow' }],
            type: 'table',
          },
        ],
        type: 'root',
      }
    : {
        children: [container],
        type: 'root',
      };

const unwrapContainer = (
  root: Root,
  kind: BareLinkContainer['type']
): BareLinkContainer | null => {
  if (root.children.length !== 1) return null;
  const [first] = root.children;

  if (kind === 'tableCell') {
    if (
      first?.type !== 'table' ||
      first.children.length !== 1 ||
      first.children[0]?.children.length !== 1
    ) {
      return null;
    }

    return first.children[0].children[0] ?? null;
  }

  return first?.type === kind ? first : null;
};

const stripLocations = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripLocations);
  if (typeof value !== 'object' || value === null) return value;

  const result: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(value)) {
    if (key === 'data' || key === 'position' || entry === undefined) continue;
    result[key] = stripLocations(entry);
  }

  return result;
};

const sameMdastNode = (left: Nodes, right: Nodes): boolean => {
  if (left.type !== right.type) return false;

  switch (left.type) {
    case 'break':
    case 'thematicBreak': {
      return true;
    }
    case 'html':
    case 'inlineCode':
    case 'text': {
      return left.value === (right as typeof left).value;
    }
    case 'heading': {
      const other = right as Heading;

      return (
        left.depth === other.depth &&
        left.children.length === other.children.length &&
        left.children.every((child, index) =>
          sameMdastNode(child, other.children[index])
        )
      );
    }
    case 'link': {
      const other = right as Link;

      return (
        left.url === other.url &&
        (left.title ?? null) === (other.title ?? null) &&
        left.children.length === other.children.length &&
        left.children.every((child, index) =>
          sameMdastNode(child, other.children[index])
        )
      );
    }
    case 'image': {
      const other = right as typeof left;

      return (
        left.url === other.url &&
        (left.title ?? null) === (other.title ?? null) &&
        (left.alt ?? '') === (other.alt ?? '')
      );
    }
    case 'delete':
    case 'emphasis':
    case 'paragraph':
    case 'strong':
    case 'tableCell': {
      const other = right as typeof left;

      return (
        left.children.length === other.children.length &&
        left.children.every((child, index) =>
          sameMdastNode(child, other.children[index])
        )
      );
    }
    default: {
      return dequal(stripLocations(left), stripLocations(right));
    }
  }
};

type LinkSnapshot = Readonly<{
  label: string | null;
  next: Nodes | undefined;
  parentType: string;
  prev: Nodes | undefined;
  title: string | null;
  url: string;
}>;

const collectLinkSnapshots = (
  parent: Readonly<{ children: readonly Nodes[]; type: string }>,
  snapshots: LinkSnapshot[]
) => {
  parent.children.forEach((child, index) => {
    if (child.type === 'link') {
      const label =
        child.children.length === 1 && child.children[0]?.type === 'text'
          ? child.children[0].value
          : null;

      snapshots.push({
        label,
        next: parent.children[index + 1],
        parentType: parent.type,
        prev: parent.children[index - 1],
        title: child.title ?? null,
        url: child.url,
      });
    }
    if ('children' in child) {
      collectLinkSnapshots(child, snapshots);
    }
  });
};

const sameSibling = (left: Nodes | undefined, right: Nodes | undefined) => {
  if (left === undefined || right === undefined) return left === right;

  return sameMdastNode(left, right);
};

const sameLinkSnapshot = (left: LinkSnapshot, right: LinkSnapshot) =>
  left.url === right.url &&
  left.title === right.title &&
  left.label === right.label &&
  left.parentType === right.parentType &&
  sameSibling(left.prev, right.prev) &&
  sameSibling(left.next, right.next);

const parseContainer = (
  parse: (source: string) => Root,
  kind: BareLinkContainer['type'],
  markdown: string
): BareLinkContainer | null => {
  const root = parse(markdown);

  if (/[&\\]/.test(markdown)) joinMarkdownTexts(root);

  return unwrapContainer(root, kind);
};

const renderAndParseContainer = (
  container: BareLinkContainer,
  bareLinks: ReadonlySet<Link>,
  parse: (source: string) => Root,
  stringify: (tree: Root) => string
): BareLinkContainer | null =>
  parseContainer(
    parse,
    container.type,
    withBareLinks(bareLinks, () => stringify(wrapContainer(container)))
  );

export const collectSafeBareLinks = (
  tree: Root,
  {
    parse,
    stringify,
  }: Readonly<{
    parse: (source: string) => Root;
    stringify: (tree: Root) => string;
  }>
): ReadonlySet<Link> => {
  const entries: CandidateContainerEntry[] = [];

  collectCandidateContainers(tree, entries);
  if (entries.length === 0) return EMPTY_BARE_LINKS;

  const accepted = new Set<Link>();

  for (const { allLinkCount, candidates, container } of entries) {
    const trial = new Set(candidates.map((entry) => entry.link));
    const parsedTrial = renderAndParseContainer(
      container,
      trial,
      parse,
      stringify
    );

    if (parsedTrial && sameMdastNode(parsedTrial, container)) {
      for (const link of trial) accepted.add(link);
      continue;
    }

    const parsedBaseline = renderAndParseContainer(
      container,
      EMPTY_BARE_LINKS,
      parse,
      stringify
    );

    if (!parsedBaseline) continue;
    if (parsedTrial && sameMdastNode(parsedTrial, parsedBaseline)) {
      for (const link of trial) accepted.add(link);
      continue;
    }
    if (!parsedTrial || candidates.length <= 1) continue;

    const baseSnapshots: LinkSnapshot[] = [];
    const trialSnapshots: LinkSnapshot[] = [];

    collectLinkSnapshots(parsedBaseline, baseSnapshots);
    collectLinkSnapshots(parsedTrial, trialSnapshots);
    if (baseSnapshots.length !== allLinkCount) continue;

    const siblingKey = (node: Nodes | undefined) =>
      node === undefined
        ? ''
        : node.type === 'text' ||
            node.type === 'html' ||
            node.type === 'inlineCode'
          ? `${node.type}:${node.value}`
          : node.type;
    const snapshotKey = (snapshot: LinkSnapshot) =>
      `${snapshot.url}\0${snapshot.title ?? ''}\0${snapshot.parentType}\0${snapshot.label ?? ''}\0${siblingKey(snapshot.prev)}\0${siblingKey(snapshot.next)}`;
    const trialByKey = new Map<string, number[]>();

    trialSnapshots.forEach((snapshot, index) => {
      const key = snapshotKey(snapshot);
      const list = trialByKey.get(key);

      if (list) list.push(index);
      else trialByKey.set(key, [index]);
    });

    const trialKeyCursor = new Map<string, number>();
    const survivors = new Set<Link>();
    let cursor = 0;

    for (const { allLinkIndex, link } of candidates) {
      const expected = baseSnapshots[allLinkIndex];

      if (!expected) continue;

      const key = snapshotKey(expected);
      const indices = trialByKey.get(key);

      if (!indices) continue;

      let pos = trialKeyCursor.get(key) ?? 0;

      while (pos < indices.length && indices[pos] < cursor) {
        pos += 1;
      }

      let matched = -1;

      for (let scan = pos; scan < indices.length; scan += 1) {
        const trialIndex = indices[scan];

        if (sameLinkSnapshot(expected, trialSnapshots[trialIndex])) {
          matched = trialIndex;
          pos = scan + 1;
          break;
        }
      }
      trialKeyCursor.set(key, pos);
      if (matched !== -1) {
        survivors.add(link);
        cursor = matched + 1;
      }
    }

    if (survivors.size === 0) continue;

    const parsedRetry = renderAndParseContainer(
      container,
      survivors,
      parse,
      stringify
    );

    if (parsedRetry && sameMdastNode(parsedRetry, parsedBaseline)) {
      for (const link of survivors) accepted.add(link);
    }
  }

  return accepted;
};
