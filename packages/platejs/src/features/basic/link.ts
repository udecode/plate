import {
  defineInputRule,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  elementOf,
  type ElementNode,
  ends,
  findAbove,
  getPluginStore,
  type InputRule,
  InsertSlice,
  isCollapsed,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  override,
  pluginOptions,
  pluginStoreFacet,
  type Point,
  point,
  provide,
  rangeOf,
  replace,
  select,
  setProps,
  sliceText,
  type Span,
  span,
  split,
  textOf,
  type Transaction,
  unwrap,
  widthOf,
  wrap,
} from '../../core';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
  runBlockUpdate,
} from './block-utils';
import {
  admitLinkUrl,
  DEFAULT_LINK_ALLOWED_SCHEMES,
  parseLinkDraftUrl,
  resolveLinkAllowedSchemes,
} from './link-url';

/** Inline element node representing a hyperlink with URL and target. */
export interface LinkElement extends ElementNode {
  readonly target?: string;
  readonly type: 'link';
  readonly url: string;
}

/** Options for unwrapping an inline hyperlink. */
export interface LinkUnwrapOptions {
  readonly at?: NodeKey | Point | Span;
  readonly split?: boolean;
}

/** Options for inserting or updating an inline hyperlink. */
export interface LinkUpsertOptions {
  readonly at?: NodeKey | Point | Span;
  readonly target?: string | null;
  readonly text?: string;
  readonly url: string;
}

/** Configuration options for the link plugin. */
interface LinkPluginOptions {
  readonly allowedSchemes?: readonly string[];
  readonly defaultLinkAttributes?: Readonly<Record<string, unknown>>;
  readonly getAttributes?: (
    link: Readonly<{ url: string }>
  ) => Readonly<Record<string, unknown>>;
  readonly initialState?: Readonly<{
    readonly allowedSchemes?: readonly string[];
    readonly defaultLinkAttributes?: Readonly<Record<string, unknown>>;
    readonly keepSelectedTextOnPaste?: boolean;
    readonly parseUrl?: (
      value: string,
      fallback: (value: string) => string | undefined
    ) => string | undefined;
  }>;
  readonly inputRules?: readonly InputRule[];
  readonly keepSelectedTextOnPaste?: boolean;
  readonly parseUrl?: (
    value: string,
    fallback: (value: string) => string | undefined
  ) => string | undefined;
}

/** Reads the active link plugin configuration state/options for `editor`. */
export function readLinkPluginStateValue<T = unknown>(
  editor: Editor,
  key: string
): T | undefined {
  const store = getPluginStore(editor, 'link');
  const val = store.get(key);
  if (val !== undefined) return val as T;
  const opts = pluginOptions(editor, 'link');
  if (opts && key in opts) return opts[key] as T;
  return undefined;
}

const resolveEditorLinkAllowedSchemes = (editor: Editor): readonly string[] => {
  const store = getPluginStore(editor, 'link');
  const opts = pluginOptions(editor, 'link');
  return resolveLinkAllowedSchemes(store, opts);
};

/** Computes sanitized DOM anchor attributes for a link element on `editor`. */
export function linkGetAttributes(
  editor: Editor,
  link: Readonly<Record<string, unknown>>
): Readonly<{
  href?: string;
  rel?: string;
  target?: string;
  title?: string;
  [key: string]: unknown;
}> {
  const allowedSchemes = resolveEditorLinkAllowedSchemes(editor);
  const href =
    typeof link.url === 'string'
      ? (admitLinkUrl(link.url, allowedSchemes) ?? undefined)
      : undefined;
  const target =
    typeof link.target === 'string' && link.target.length > 0
      ? link.target
      : undefined;
  const attrs = readLinkPluginStateValue(editor, 'defaultLinkAttributes');
  const defaults =
    attrs && typeof attrs === 'object'
      ? Object.fromEntries(
          Object.entries(attrs as Record<string, unknown>).filter(
            ([key]) => key !== 'href'
          )
        )
      : {};
  return {
    ...defaults,
    ...(href ? { href } : {}),
    ...(target ? { rel: 'noopener noreferrer', target } : {}),
    ...(typeof link.title === 'string' ? { title: link.title } : {}),
  };
}

/** Parses and validates a raw link draft string against `editor`'s allowed URL schemes. */
export function linkParseDraft(
  editor: Editor,
  rawInput: string
): ReturnType<typeof parseLinkDraftUrl> {
  return parseLinkDraftUrl(rawInput, resolveEditorLinkAllowedSchemes(editor));
}

function resolveSpanFromAt(
  tx: Transaction,
  at?: NodeKey | Point | Span
): Span | null {
  if (at === undefined) return rangeOf(tx.state.selection);
  if (typeof at === 'string') {
    const el = elementOf(tx, at);
    return el ? span(el.start, el.end, el.root) : null;
  }
  if ('pos' in at) return { anchor: at, focus: at };
  return at;
}

/** Unwraps inline link elements covering the target or current selection on `target`. */
export function linkUnwrap(
  target: Editor | Transaction,
  opts?: LinkUnwrapOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    if (typeof opts?.at === 'string') {
      return unwrap(tx, opts.at);
    }
    const targetSpan = resolveSpanFromAt(tx, opts?.at);
    if (!targetSpan) return false;
    return unwrap(tx, 'link', targetSpan);
  });
}

function upsertLinkInTx(
  tx: Transaction,
  editor: Editor,
  options: LinkUpsertOptions
): boolean | undefined {
  const allowedSchemes = resolveEditorLinkAllowedSchemes(editor);
  const { at, target, text, url: rawUrl } = options;
  const hasTarget = 'target' in options;
  const normalizedTarget = target ?? null;

  const existing =
    typeof at === 'string'
      ? (() => {
          const el = elementOf(tx, at);
          return el && el.node.type === 'link' ? el : null;
        })()
      : (() => {
          const targetSpan = resolveSpanFromAt(tx, at);
          if (!targetSpan) return null;
          const anchorLink = findAbove(tx, 'link', targetSpan.anchor);
          if (!anchorLink) return null;
          const focusLink = findAbove(tx, 'link', targetSpan.focus);
          return focusLink?.key === anchorLink.key ? anchorLink : null;
        })();

  if (existing) {
    const nextUrl =
      rawUrl === existing.node.url
        ? existing.node.url
        : admitLinkUrl(rawUrl, allowedSchemes);
    if (!nextUrl) return undefined;

    let changed = false;
    const patch: Record<string, string | null> = {};
    if (nextUrl !== existing.node.url) {
      patch.url = nextUrl;
      changed = true;
    }
    if (hasTarget && (normalizedTarget ?? undefined) !== existing.node.target) {
      patch.target = normalizedTarget;
      changed = true;
    }
    if (Object.keys(patch).length > 0) {
      setProps(tx, existing.key, patch);
    }

    if (text !== undefined) {
      const nextText = text.length === 0 ? nextUrl : text;
      const currentText = textOf(tx, existing.key);
      if (nextText !== currentText) {
        const refreshed = elementOf(tx, existing.key) ?? existing;
        const firstLeaf = refreshed.node.children.find(isTextNode);
        const marks = firstLeaf
          ? Object.fromEntries(
              Object.entries(firstLeaf).filter(
                ([k, v]) => k !== 'text' && v !== undefined
              )
            )
          : {};
        replace(tx, refreshed.start, refreshed.end, refreshed.root, [
          { ...marks, text: nextText },
        ]);
        if (at === undefined) {
          select(tx, point(refreshed.start + nextText.length, refreshed.root));
        }
        changed = true;
      }
    }
    return changed || undefined;
  }

  const safe = admitLinkUrl(rawUrl, allowedSchemes);
  if (!safe) return undefined;
  const targetSpan = resolveSpanFromAt(tx, at);
  if (!targetSpan) return undefined;

  let { from, to } = ends(targetSpan);
  const { root } = ends(targetSpan);
  const linkProps = {
    ...(normalizedTarget ? { target: normalizedTarget } : {}),
    type: 'link' as const,
    url: safe,
  };

  if (isCollapsed(targetSpan)) {
    const linkText = text && text.length > 0 ? text : safe;
    const linkNode: LinkElement = {
      ...linkProps,
      children: [{ text: linkText }],
    };
    replace(tx, from, from, root, [linkNode]);
    if (at === undefined) {
      select(tx, point(from + 1 + linkText.length, root));
    }
    return true;
  }

  // Split any partially-overlapping boundary links so untouched halves remain linked,
  // then unwrap links inside the selection before replacing or wrapping.
  const endLink = findAbove(tx, 'link', point(to, root, -1));
  if (endLink && to > endLink.start && to < endLink.end) {
    tx.step({ at: point(to, root), depth: 1, kind: 'split', props: null });
    to += 1;
  }
  const startLink = findAbove(tx, 'link', point(from, root, 1));
  if (startLink && from > startLink.start && from < startLink.end) {
    tx.step({ at: point(from, root), depth: 1, kind: 'split', props: null });
    from += 1;
    to += 2;
  }

  // Unwrap any links now completely within [from, to] (adjusting `to` by -2 per unwrapped link).
  while (true) {
    let foundLink: ReturnType<typeof elementOf> = null;
    for (const [k, atPos, node] of tx.state.doc.nodes(span(from, to, root))) {
      if (isElementNode(node) && node.type === 'link' && atPos.pos >= from) {
        const el = elementOf(tx, k);
        if (el && el.end + 1 <= to) {
          foundLink = el;
          break;
        }
      }
    }
    if (!foundLink) break;
    unwrap(tx, foundLink.key);
    to -= 2;
  }

  if (text && text.length > 0) {
    const linkNode: LinkElement = {
      ...linkProps,
      children: [{ text }],
    };
    replace(tx, from, to, root, [linkNode]);
    if (at === undefined) {
      select(tx, span(from + 1, from + 1 + text.length, root));
    }
    return true;
  }

  wrap(tx, linkProps, span(from, to, root));
  return true;
}

/** Inserts a new inline hyperlink or updates an existing hyperlink on `target`. */
export function linkUpsert(
  target: Editor | Transaction,
  options: LinkUpsertOptions
): boolean | undefined {
  if (isTransactionTarget(target)) {
    return upsertLinkInTx(target, resolveEditorFromTarget(target), options);
  }
  let result: boolean | undefined;
  const committed = target.update((tx) => {
    result = upsertLinkInTx(tx, target, options);
  });
  return committed !== null ? result : undefined;
}

/** Headless plugin providing inline hyperlinks (`<a>` elements), paste rules, and URL sanitization. */
export const LinkPlugin =
  /*#__PURE__*/
  definePlugin<LinkPluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        {
          inline: true,
          properties: {
            target: { kind: 'string' },
            title: { kind: 'string' },
            url: { kind: 'string' },
          },
          type: 'link',
        },
        'link'
      ),
      ...(options.inputRules ?? []).flatMap((rule) =>
        defineInputRule({ ...rule, pluginKey: rule.pluginKey ?? 'link' })
      ),
      provide(pluginStoreFacet, {
        initialState: () => {
          const allowedSchemes =
            options.allowedSchemes ??
            options.initialState?.allowedSchemes ??
            DEFAULT_LINK_ALLOWED_SCHEMES;
          const defaultLinkAttributes =
            options.defaultLinkAttributes ??
            options.initialState?.defaultLinkAttributes;
          const keepSelectedTextOnPaste =
            options.keepSelectedTextOnPaste ??
            options.initialState?.keepSelectedTextOnPaste;
          const parseUrl = options.parseUrl ?? options.initialState?.parseUrl;
          return {
            allowedSchemes,
            ...(defaultLinkAttributes !== undefined
              ? { defaultLinkAttributes }
              : {}),
            ...(keepSelectedTextOnPaste !== undefined
              ? { keepSelectedTextOnPaste }
              : {}),
            ...(parseUrl !== undefined ? { parseUrl } : {}),
          };
        },
        key: 'link',
      }),
      provide(
        domElementSpecFacet,
        {
          renderer: (el) => {
            const safe =
              typeof el.url === 'string'
                ? admitLinkUrl(
                    el.url,
                    resolveLinkAllowedSchemes(undefined, options)
                  )
                : null;
            return draw({
              attrs: {
                'data-semantic-link': 'true',
                ...(safe ? { href: safe } : {}),
                ...(typeof el.target === 'string' && el.target
                  ? { target: el.target }
                  : {}),
              },
              tag: 'a',
            });
          },
          type: 'link',
        },
        { precedence: 'low' }
      ),
      override(InsertSlice, ({ input, next, tx }) => {
        const range = rangeOf(tx.state.selection);
        if (!range) return next();
        const rawText = sliceText(tx.state, input);
        const text = rawText.trim();
        if (!/^https?:\/\/\S+$/i.test(text)) return next();
        const editor = resolveEditorFromTarget(tx);
        const safe = admitLinkUrl(
          text,
          resolveEditorLinkAllowedSchemes(editor)
        );
        if (!safe) return next();
        if (findAbove(tx, 'codeBlock') || findAbove(tx, 'link')) return next();
        if (!isCollapsed(range)) {
          if (
            readLinkPluginStateValue<boolean>(
              editor,
              'keepSelectedTextOnPaste'
            ) === false
          ) {
            return next();
          }
          wrap(tx, { type: 'link', url: safe }, range);
          return true;
        }
        const hasLink = (nodes: readonly NodeJSON[]): boolean =>
          nodes.some(
            (n) =>
              isElementNode(n) && (n.type === 'link' || hasLink(n.children))
          );
        if (hasLink(input.value.children)) return next();
        const { from, root } = ends(range);
        const linkNode: LinkElement = {
          children: [{ text }],
          type: 'link',
          url: safe,
        };
        replace(tx, from, from, root, [linkNode]);
        select(tx, point(from + widthOf(tx.state, linkNode), root));
        if (rawText.includes('\n')) {
          split(tx);
        }
        return true;
      }),
    ],
    key: 'link',
    options: {
      getAttributes(
        this: LinkPluginOptions,
        link: Readonly<{ url: string }>
      ): Readonly<{ href?: string }> {
        const allowedSchemes = resolveLinkAllowedSchemes(undefined, this);
        const safe = admitLinkUrl(link.url, allowedSchemes);
        return safe ? { href: safe } : {};
      },
    },
  });
