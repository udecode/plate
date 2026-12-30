import {
  blockOf,
  blocksIn,
  chainAt,
  definePlugin,
  Delete,
  domElementSpecFacet,
  draw,
  type Editor,
  elementOf,
  type ElementNode,
  findAbove,
  htmlRule,
  InsertBreak,
  insertBlocks,
  isCollapsed,
  type Json,
  nodeSchema,
  override,
  type NodeKey,
  type Point,
  point,
  type Props,
  provide,
  rangeOf,
  renderStaticFacet,
  replace,
  select,
  setProps,
  type Span,
  textOf,
  type Transaction,
  unwrap,
  wrap,
} from '../../core';
import { escapeHtmlAttr } from '../../core/render-values';

/** Interactive action button descriptor rendered inside a callout block. */
export type CalloutAction = Readonly<{
  confirm?: string;
  id: string;
  kind?: string;
  label: string;
  payload?: Readonly<Record<string, Json>>;
}>;

/** Element node representing a callout container block. */
export interface CalloutElement extends ElementNode {
  readonly actions?: readonly CalloutAction[];
  readonly backgroundColor?: string;
  readonly icon?: string;
  readonly id?: string;
  readonly type: 'callout';
  readonly variant?: string;
}

/** Configuration options for the callout plugin. */
export interface CalloutPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

const MAX_CALLOUT_ACTIONS = 16;
const MAX_ACTION_ID_LENGTH = 64;
const MAX_ACTION_LABEL_LENGTH = 120;
const MAX_ACTION_KIND_LENGTH = 64;
const MAX_ACTION_CONFIRM_LENGTH = 500;
const MAX_PAYLOAD_DEPTH = 6;
const MAX_PAYLOAD_KEYS = 64;
const CALLOUT_ACTION_KEYS = new Set([
  'confirm',
  'id',
  'kind',
  'label',
  'payload',
]);
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const isNonEmptyBoundedString = (value: unknown, maxLength: number): boolean =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= maxLength;

const isSafeJsonValue = (
  value: unknown,
  depth: number,
  budget: { remainingKeys: number }
): value is Json => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (depth >= MAX_PAYLOAD_DEPTH) return false;
  if (Array.isArray(value)) {
    for (const item of value) {
      budget.remainingKeys -= 1;
      if (budget.remainingKeys < 0) return false;
      if (!isSafeJsonValue(item, depth + 1, budget)) return false;
    }
    return true;
  }
  if (!isPlainObject(value)) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) return false;
    budget.remainingKeys -= 1;
    if (budget.remainingKeys < 0) return false;
    if (!isSafeJsonValue(entry, depth + 1, budget)) return false;
  }
  return true;
};

const isSafeJsonObject = (
  value: unknown
): value is Readonly<Record<string, Json>> => {
  if (!isPlainObject(value)) return false;
  return isSafeJsonValue(value, 0, { remainingKeys: MAX_PAYLOAD_KEYS });
};

const isCalloutActions = (
  value: unknown
): value is readonly CalloutAction[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_CALLOUT_ACTIONS
  ) {
    return false;
  }
  const seenIds = new Set<string>();
  for (const item of value) {
    if (!isPlainObject(item)) return false;
    for (const key of Object.keys(item)) {
      if (!CALLOUT_ACTION_KEYS.has(key) || FORBIDDEN_JSON_KEYS.has(key)) {
        return false;
      }
    }
    const { confirm, id, kind, label, payload } = item;
    if (!isNonEmptyBoundedString(id, MAX_ACTION_ID_LENGTH)) return false;
    const trimmedId = (id as string).trim();
    if (id !== trimmedId || seenIds.has(trimmedId)) return false;
    seenIds.add(trimmedId);
    if (!isNonEmptyBoundedString(label, MAX_ACTION_LABEL_LENGTH)) return false;
    if (
      kind !== undefined &&
      !isNonEmptyBoundedString(kind, MAX_ACTION_KIND_LENGTH)
    ) {
      return false;
    }
    if (
      confirm !== undefined &&
      !isNonEmptyBoundedString(confirm, MAX_ACTION_CONFIRM_LENGTH)
    ) {
      return false;
    }
    if (payload !== undefined && !isSafeJsonObject(payload)) return false;
  }
  return true;
};

/** Props accepted when creating or wrapping a callout block. */
export type CalloutProps = Pick<
  CalloutElement,
  'actions' | 'backgroundColor' | 'icon' | 'variant'
>;
/** Target location option for callout block updates. */
export type CalloutTarget = { readonly at?: NodeKey | Span };

/** Options for upserting a callout block. */
export interface CalloutUpsertOptions {
  readonly after?: NodeKey | Point;
  readonly at?: NodeKey | Point;
  readonly before?: NodeKey | Point;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}

const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', {
  granularity: 'grapheme',
});
const EMOJI_BASE_RE = /\p{Extended_Pictographic}|^\p{Regional_Indicator}{2}$/u;
const KEYCAP_EMOJI_RE = /^[0-9#*]\uFE0F?\u20E3$/;
const NON_EMOJI_TEXT_RE = /[\p{L}\p{N}\s]/u;

const isEmojiLikeIcon = (text: string) => {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const segments = Array.from(GRAPHEME_SEGMENTER.segment(trimmed));
  if (segments.length !== 1) return false;
  if (KEYCAP_EMOJI_RE.test(trimmed)) return true;
  return EMOJI_BASE_RE.test(trimmed) && !NON_EMOJI_TEXT_RE.test(trimmed);
};

function stripAsideEnd(block: ChildNode) {
  let tail = block;
  while (tail.nodeType === 1) {
    const child = [...tail.childNodes]
      .reverse()
      .find((node) => node.textContent?.trim());
    if (!child) return;
    tail = child;
  }
  tail.textContent = tail.textContent?.trimEnd().slice(0, -8).trimEnd() ?? '';
  if (!tail.textContent) {
    const before = tail.previousSibling;
    if ((before as Element | null)?.tagName === 'BR') before?.remove();
    tail.remove();
  }
}

function prepareCalloutHtmlDocument({ document }: { document: Document }) {
  for (const start of document.querySelectorAll('p')) {
    if (start.firstChild?.textContent?.trim() !== '<aside>') continue;
    const blocks: ChildNode[] = [];
    let end: ChildNode | null = start;
    while (end && !end.textContent?.trimEnd().endsWith('</aside>')) {
      blocks.push(end);
      end = end.nextSibling;
    }
    if (!end) continue;
    const aside = document.createElement('aside');
    start.before(aside);
    start.firstChild.remove();
    if (start.children[0]?.tagName === 'BR') start.children[0].remove();
    stripAsideEnd(end);
    if (end.textContent?.trim()) blocks.push(end);
    else end.remove();
    aside.append(...blocks);
  }
  for (const aside of document.querySelectorAll('aside')) {
    if (aside.hasAttribute('data-editor-html-callout')) continue;
    aside.setAttribute('data-editor-html-callout', 'true');
    const first = [...aside.childNodes].find((n) => n.textContent?.trim());
    if (!first) continue;
    const iconElement = first.nodeType === 1 ? (first as Element) : null;
    if (iconElement?.getAttribute('class')?.split(/\s+/).includes('icon')) {
      aside.setAttribute(
        'data-editor-html-callout-icon',
        iconElement.textContent?.trim() ?? ''
      );
      first.remove();
      continue;
    }
    const text = iconElement?.tagName === 'P' ? iconElement.firstChild : first;
    if (text?.nodeType !== 3) continue;
    const value = text.textContent?.trimStart() ?? '';
    const token = value.split(/\s+/, 1)[0] ?? '';
    if (isEmojiLikeIcon(token)) {
      aside.setAttribute('data-editor-html-callout-icon', token);
      text.textContent = value.slice(token.length).trimStart();
      if (!text.textContent) {
        const next = text.nextSibling;
        if ((next as Element | null)?.tagName === 'BR') next?.remove();
        text.remove();
        if (!first.textContent?.trim()) first.remove();
      }
    }
    if (first.nodeType === 3 && first.textContent) {
      const p = document.createElement('p');
      aside.append(p);
      p.append(first);
    }
  }
  for (const alert of document.querySelectorAll('div')) {
    const classes = alert.getAttribute('class')?.split(/\s+/);
    if (!classes?.includes('markdown-alert')) continue;
    const variant = classes.find((name) =>
      /^markdown-alert-(note|tip|important|warning|caution)$/.test(name)
    );
    if (!variant) continue;
    alert.setAttribute('data-editor-html-callout', 'true');
    alert.setAttribute(
      'data-editor-html-callout-variant',
      variant.slice('markdown-alert-'.length)
    );
    const title = alert.children[0];
    if (
      title
        ?.getAttribute('class')
        ?.split(/\s+/)
        .includes('markdown-alert-title')
    ) {
      title.remove();
    }
  }
}

const runCalloutTx = (
  target: Editor | Transaction,
  run: (tx: Transaction) => boolean
): boolean => {
  if ('step' in target && 'start' in target) return run(target);
  let ok = false;
  return (
    target.update((tx) => {
      ok = run(tx);
    }) !== null && ok
  );
};

/** Inserts a new callout container block on `target`. */
export function calloutInsert(
  target: Editor | Transaction,
  props: CalloutProps = {},
  options?: CalloutUpsertOptions
): boolean {
  if (options?.before !== undefined && options.replaceEmpty) {
    throw new Error('replaceEmpty applies only to an after landing');
  }
  return runCalloutTx(target, (tx) => {
    const node: CalloutElement = {
      ...props,
      children: [{ children: [{ text: '' }], type: 'paragraph' }],
      type: 'callout',
    };
    const cur = blockOf(tx);
    const anchor =
      options?.before ??
      options?.after ??
      options?.at ??
      cur?.key ??
      point(tx.state.doc.size(options?.root), options?.root);
    const side = options?.before ? 'before' : 'after';
    if (
      !options?.before &&
      !options?.after &&
      !options?.at &&
      options?.replaceEmpty &&
      cur &&
      cur.node.type === 'paragraph' &&
      textOf(tx, cur.key).length === 0
    ) {
      replace(tx, cur.at, cur.end + 1, cur.root, [node]);
      if (options.select !== false) select(tx, point(cur.at + 2, cur.root));
      return true;
    }
    insertBlocks(tx, [node], anchor, side);
    if (options?.select !== false) {
      const nextPos = cur ? cur.end + 3 : 2;
      select(tx, point(nextPos, cur?.root ?? options?.root));
    }
    return true;
  });
}

/** Unwraps enclosing callout blocks around the targeted or selected blocks on `target`. */
export function calloutUnwrap(
  target: Editor | Transaction,
  opts?: CalloutTarget
): boolean {
  return runCalloutTx(target, (tx) => {
    if (typeof opts?.at === 'string') {
      const el = elementOf(tx, opts.at);
      if (!el) return false;
      const callout =
        el.node.type === 'callout'
          ? el
          : findAbove(tx, 'callout', point(el.start, el.root));
      if (!callout || callout.node.locked) return false;
      return unwrap(tx, callout.key);
    }
    if (!opts?.at && tx.state.selection?.kind === 'node') {
      let unwrapped = false;
      for (const key of tx.state.selection.keys) {
        const el = elementOf(tx, key);
        if (!el) continue;
        const callout =
          el.node.type === 'callout'
            ? el
            : findAbove(tx, 'callout', point(el.start, el.root));
        if (!callout || callout.node.locked) continue;
        if (unwrap(tx, callout.key)) unwrapped = true;
      }
      return unwrapped;
    }
    const callout = findAbove(tx, 'callout', opts?.at?.anchor);
    if (!callout || callout.node.locked) return false;
    return unwrap(tx, callout.key);
  });
}

/** Wraps the targeted or selected blocks in a callout block on `target`. */
export function calloutWrap(
  target: Editor | Transaction,
  input: CalloutProps & CalloutTarget = {},
  opts?: CalloutTarget
): boolean {
  return runCalloutTx(target, (tx) => {
    const { at, ...props } = input;
    const loc = opts?.at ?? at;
    const targetSpan =
      typeof loc === 'string'
        ? (() => {
            const el = elementOf(tx, loc);
            return el
              ? {
                  anchor: point(el.start, el.root),
                  focus: point(el.end, el.root),
                }
              : undefined;
          })()
        : loc;
    const blocks = blocksIn(tx, targetSpan);
    if (!blocks.length || blocks.some((b) => b.node.locked)) return false;
    wrap(tx, { ...(props as Props), type: 'callout' }, targetSpan);
    return true;
  });
}

/** Toggles callout wrapping on the targeted or selected blocks of `target`. */
export function calloutToggle(
  target: Editor | Transaction,
  input?: CalloutProps & CalloutTarget
): boolean {
  return runCalloutTx(target, (tx) => {
    const loc = input?.at;
    const inCallout =
      typeof loc === 'string'
        ? (() => {
            const el = elementOf(tx, loc);
            return Boolean(
              el &&
              (el.node.type === 'callout' ||
                findAbove(tx, 'callout', point(el.start, el.root)))
            );
          })()
        : !loc && tx.state.selection?.kind === 'node'
          ? tx.state.selection.keys.some((key) => {
              const el = elementOf(tx, key);
              return Boolean(
                el &&
                (el.node.type === 'callout' ||
                  findAbove(tx, 'callout', point(el.start, el.root)))
              );
            })
          : Boolean(findAbove(tx, 'callout', loc?.anchor));
    return inCallout ? calloutUnwrap(tx, input) : calloutWrap(tx, input);
  });
}

/** Inserts a new callout block or updates an empty enclosing callout on `target`. */
export function calloutUpsert(
  target: Editor | Transaction,
  props?: Partial<Omit<CalloutElement, 'children' | 'type'>>,
  opts?: CalloutUpsertOptions
): boolean {
  return runCalloutTx(target, (tx) => {
    const implicit = !opts?.after && !opts?.before && !opts?.at;
    const cur = implicit ? blockOf(tx) : null;
    if (cur && textOf(tx, cur.key).length === 0) {
      const above = findAbove(tx, 'callout', point(cur.start, cur.root));
      if (above && above.node.children.length === 1) {
        if (props && Object.keys(props).length > 0) {
          setProps(tx, above.key, props as Props);
        }
        if (opts?.select) select(tx, point(cur.start, cur.root));
        return true;
      }
    }
    return calloutInsert(tx, props, { replaceEmpty: true, ...opts });
  });
}

/** Headless plugin providing callout block nodes, commands, and codecs. */
export const CalloutPlugin =
  /*#__PURE__*/
  definePlugin<CalloutPluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        {
          content: 'block+',
          properties: {
            actions: { kind: 'json', validate: isCalloutActions },
            backgroundColor: { kind: 'string' },
            icon: { kind: 'string' },
            variant: { kind: 'string' },
          },
          type: 'callout',
        },
        'callout'
      ),
      provide(domElementSpecFacet, {
        renderer: (el) =>
          draw({
            attrs: {
              'data-callout-icon':
                typeof el.icon === 'string' ? el.icon : undefined,
              'data-callout-variant':
                typeof el.variant === 'string' ? el.variant : undefined,
              'data-editor-html-callout': 'true',
            },
            tag: 'aside',
          }),
        type: 'callout',
      }),
      htmlRule('callout', {
        decode: ({
          element,
          preserve,
        }: {
          element: Pick<Element, 'getAttribute'>;
          preserve: (...attrs: string[]) => void;
        }) => {
          preserve(
            'data-editor-html-callout',
            'data-editor-html-callout-background-color',
            'data-editor-html-callout-icon',
            'data-editor-html-callout-variant'
          );
          const rawActions = element.getAttribute(
            'data-editor-html-callout-actions'
          );
          let actions: readonly CalloutAction[] | undefined;
          if (rawActions !== null) {
            try {
              const parsed: unknown = JSON.parse(rawActions);
              if (isCalloutActions(parsed)) {
                preserve('data-editor-html-callout-actions');
                actions = parsed;
              }
            } catch {
              // Omit malformed action JSON.
            }
          }
          const backgroundColor = element.getAttribute(
            'data-editor-html-callout-background-color'
          );
          const icon = element.getAttribute('data-editor-html-callout-icon');
          const variant = element.getAttribute(
            'data-editor-html-callout-variant'
          );
          return {
            ...(actions !== undefined ? { actions } : {}),
            ...(backgroundColor !== null ? { backgroundColor } : {}),
            ...(icon !== null ? { icon } : {}),
            ...(variant !== null ? { variant } : {}),
          };
        },
        encode: ({
          content,
          node,
          preserve,
        }: {
          content: unknown;
          node: CalloutElement;
          preserve: (...keys: string[]) => void;
        }) => {
          preserve('actions', 'backgroundColor', 'icon', 'variant');
          return {
            attributes: {
              'data-editor-html-callout': 'true',
              'data-editor-html-callout-actions': node.actions
                ? JSON.stringify(node.actions)
                : undefined,
              'data-editor-html-callout-background-color': node.backgroundColor,
              'data-editor-html-callout-icon': node.icon,
              'data-editor-html-callout-variant': node.variant,
            },
            children: content,
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-callout': true }, tag: 'div' },
          { attributes: { 'data-editor-html-callout': true }, tag: 'aside' },
        ],
        prepareDocument: prepareCalloutHtmlDocument,
        priority: 24,
      }),
      provide(renderStaticFacet, {
        options,
        render: (node, childrenHtml) => {
          const el = node as CalloutElement;
          const attrs = [
            'data-editor-html-callout="true"',
            el.variant
              ? `data-callout-variant="${escapeHtmlAttr(el.variant)}"`
              : '',
            el.icon ? `data-callout-icon="${escapeHtmlAttr(el.icon)}"` : '',
          ]
            .filter(Boolean)
            .join(' ');
          return `<aside ${attrs}>${childrenHtml}</aside>`;
        },
        type: 'callout',
      }),
      override(Delete, ({ input, next, tx }) => {
        if (!input.backward) return next();
        const range = rangeOf(tx.state.selection);
        if (!range || !isCollapsed(range)) return next();
        const block = blockOf(tx, range.focus);
        if (!block || range.focus.pos !== block.start) return next();
        const parent = chainAt(tx, point(block.at, block.root)).at(-1);
        if (
          !parent ||
          parent.node.type !== 'callout' ||
          block.at !== parent.start
        ) {
          return next();
        }
        if (parent.node.locked) return false;
        return unwrap(tx, parent.key);
      }),
      override(InsertBreak, ({ input, next, tx }) => {
        if (input.soft) return next();
        const range = rangeOf(tx.state.selection);
        if (!range || !isCollapsed(range)) return next();
        const block = blockOf(tx, range.focus);
        if (
          !block ||
          block.node.type !== 'paragraph' ||
          textOf(tx, block.key).length > 0
        ) {
          return next();
        }
        const parent = chainAt(tx, point(block.at, block.root)).at(-1);
        if (
          !parent ||
          parent.node.type !== 'callout' ||
          parent.node.children.length < 2 ||
          block.end + 1 !== parent.end
        ) {
          return next();
        }
        replace(tx, block.at, block.end + 1, block.root, []);
        const afterPos = parent.end - (block.end - block.at);
        insertBlocks(
          tx,
          [{ children: [{ text: '' }], type: 'paragraph' }],
          point(afterPos, parent.root),
          'after'
        );
        select(tx, point(afterPos + 1, parent.root));
        return true;
      }),
    ],
    key: 'callout',
    options: {},
  });
