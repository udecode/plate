import {
  cloneValue,
  type CodecEntry,
  definePlugin,
  type Descendant,
  type Editor,
  type EditorJsonValue,
  type ElementNode,
  escapeHtmlAttr,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  pathCompare,
  pathEquals,
  type Point,
  type NodeSelectionType,
  type Path,
  pluginNodeType,
  type Transaction,
  blocksInsert,
  nodeGet,
  nodesAbove,
  nodesBlock,
  nodesGet,
  pointsStart,
  selectionGet,
  selectionSet,
  nodesInsert,
  nodesMove,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { runBlockUpdate } from '../../core/tx-internal';

/** Interactive action button descriptor rendered inside a callout block. */
export type CalloutAction = Readonly<{
  confirm?: string;
  id: string;
  kind?: string;
  label: string;
  payload?: Readonly<Record<string, EditorJsonValue>>;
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
export interface BaseCalloutPluginOptions {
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
): value is EditorJsonValue => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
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
): value is Readonly<Record<string, EditorJsonValue>> => {
  if (!isPlainObject(value)) return false;

  const budget = { remainingKeys: MAX_PAYLOAD_KEYS };

  return isSafeJsonValue(value, 0, budget);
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
export type CalloutTarget = { readonly at?: Path | Point | NodeSelectionType };

/** Options for upserting a callout block. */
export interface CalloutUpsertOptions {
  readonly after?: Path;
  readonly at?: Path;
  readonly before?: Path;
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
    const token = value.split(/\s+/, 1)[0];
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

const defaultCalloutOptions: BaseCalloutPluginOptions = {};

const isCalloutPathLocked = (editor: Editor, path: Path, root?: string) =>
  editor
    .getPort(LockPolicyPort)
    ?.isPathLocked(path, root, { includeDescendants: true });

const resolveCalloutTargets = (
  tx: Transaction,
  editor: Editor,
  at?: CalloutTarget['at']
) => {
  const sel = tx.selection();
  const root =
    at && 'root' in at
      ? (at.root ?? undefined)
      : (editor.state.root ?? sel?.root ?? undefined);
  if (at && 'path' in at) return { paths: [at.path.slice(0, -1)], root };
  if (at && 'paths' in at) return { paths: at.paths, root };
  if (at) return { paths: [at], root };
  if (sel?.kind === 'node') return { paths: sel.paths, root };
  if (sel?.kind !== 'text') return { paths: [], root };
  const a = sel.anchor.path.slice(0, -1);
  const b = sel.focus.path.slice(0, -1);
  let i = 0;
  while (i < Math.min(a.length, b.length) - 1 && a[i] === b[i]) i += 1;
  const start = Math.min(a[i], b[i]);
  return {
    paths: Array.from({ length: Math.abs(a[i] - b[i]) + 1 }, (_, idx) => [
      ...a.slice(0, i),
      start + idx,
    ]),
    root,
  };
};

const findCalloutAt = (tx: Transaction, path: Path, root?: string) => {
  for (let i = path.length; i > 0; i -= 1) {
    const p = path.slice(0, i);
    const node = nodesGet(tx, p, root)?.[0];
    if (isElementNode(node) && node.type === 'callout') {
      return { node, path: p };
    }
  }
  return null;
};

const canReplaceCalloutAt = (
  tx: Transaction,
  path: Path,
  children: readonly Descendant[],
  root?: string
) => {
  if (path.length === 1) {
    return children.every(
      (child) => isElementNode(child) && tx.schema.canInsert('root', child.type)
    );
  }
  const parent = nodesGet(tx, path.slice(0, -1), root)?.[0];
  return (
    isElementNode(parent) &&
    (path.at(-1) ?? 0) >=
      (tx.schema.nodes.get(parent.type)?.contentPrefix?.length ?? 0) &&
    tx.schema.canPlace(children, { parent, replace: true })
  );
};

/** Inserts a new callout container block on `target`. */
export function calloutInsert(
  target: Editor | Transaction,
  props: CalloutProps = {},
  options?: Parameters<Transaction['blocks']['insert']>[1]
): boolean {
  if (options?.before !== undefined && options.replaceEmpty) {
    throw new Error('replaceEmpty applies only to an after landing');
  }
  return runBlockUpdate(target, (tx) =>
    Boolean(
      blocksInsert(
        tx,
        {
          ...props,
          children: [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'callout',
        },
        options
      )
    )
  );
}

/** Unwraps enclosing callout blocks around the targeted or selected blocks on `target`. */
export function calloutUnwrap(
  target: Editor | Transaction,
  opts?: CalloutTarget
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const { paths, root } = resolveCalloutTargets(tx, editor, opts?.at);
    const targets = new Map<string, { node: ElementNode; path: Path }>();
    for (const path of paths) {
      const hit = findCalloutAt(tx, path, root);
      if (
        !hit ||
        isCalloutPathLocked(editor, hit.path, root) ||
        !canReplaceCalloutAt(tx, hit.path, hit.node.children, root)
      ) {
        return false;
      }
      targets.set(hit.path.join(','), hit);
    }
    for (const { node, path } of [...targets.values()].sort((a, b) =>
      pathCompare(b.path, a.path)
    )) {
      const parent = path.slice(0, -1);
      const idx = path.at(-1) ?? 0;
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        nodesMove(tx, { at: [...path, i], to: [...parent, idx + 1], root });
      }
      nodesReplaceChildren(tx, [], { at: parent, count: 1, index: idx, root });
      selectionSet(tx, pointsStart(tx, path, root));
    }
    return targets.size > 0;
  });
}

/** Wraps the targeted or selected blocks in a callout block on `target`. */
export function calloutWrap(
  target: Editor | Transaction,
  input: CalloutProps & CalloutTarget = {},
  opts?: CalloutTarget
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const { at, ...props } = input;
    const { paths, root } = resolveCalloutTargets(tx, editor, opts?.at ?? at);
    const runs: Array<{ children: ElementNode[]; path: Path }> = [];
    for (const path of [...paths].sort(pathCompare)) {
      const node = nodesGet(tx, path, root)?.[0];
      if (
        !isElementNode(node) ||
        isCalloutPathLocked(editor, path, root) ||
        !tx.schema.canInsert('callout', node.type) ||
        !canReplaceCalloutAt(
          tx,
          path,
          [{ children: [node], type: 'callout' }],
          root
        )
      ) {
        return false;
      }
      const last = runs.at(-1);
      if (
        last &&
        pathEquals(path.slice(0, -1), last.path.slice(0, -1)) &&
        path.at(-1) === (last.path.at(-1) ?? 0) + last.children.length
      ) {
        last.children.push(node);
      } else runs.push({ children: [node], path });
    }
    for (const { children, path } of runs.reverse()) {
      const parent = path.slice(0, -1);
      const idx = path.at(-1) ?? 0;
      nodesReplaceChildren(tx, [], {
        at: parent,
        count: children.length,
        index: idx,
        root,
      });
      nodesInsert(tx, [{ ...props, children, type: 'callout' }], {
        at: [...parent, idx],
        root,
      });
      selectionSet(tx, pointsStart(tx, [...path, 0], root));
    }
    return runs.length > 0;
  });
}

/** Toggles callout wrapping on the targeted or selected blocks of `target`. */
export function calloutToggle(
  target: Editor | Transaction,
  input?: CalloutProps & CalloutTarget
): boolean {
  return runBlockUpdate(target, (tx, editor) => {
    const { paths, root } = resolveCalloutTargets(tx, editor, input?.at);
    return paths.every((path) => findCalloutAt(tx, path, root))
      ? calloutUnwrap(tx, input)
      : calloutWrap(tx, input);
  });
}

/** Inserts a new callout block or updates an empty enclosing callout on `target`. */
export function calloutUpsert(
  target: Editor | Transaction,
  props?: Partial<Omit<CalloutElement, 'children' | 'type'>>,
  opts?: CalloutUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const implicit = !opts?.after && !opts?.before && !opts?.at;
    if (implicit && !tx.selection()) return false;
    const currentBlock = implicit ? nodesBlock(tx) : undefined;
    if (currentBlock) {
      const [curNode, curPath] = currentBlock;
      const isEmptyBlock =
        isElementNode(curNode) &&
        curNode.children.every((c) => isTextNode(c) && c.text === '');
      const aboveCallout = nodesAbove(tx, { at: curPath, type: 'callout' });
      if (
        isEmptyBlock &&
        aboveCallout &&
        isElementNode(aboveCallout[0]) &&
        aboveCallout[0].children.length === 1
      ) {
        if (props && Object.keys(props).length > 0) {
          nodesSet(tx, props, { at: aboveCallout[1], root: opts?.root });
        }
        if (opts?.select) {
          const pt = pointsStart(tx, curPath, opts?.root);
          if (pt) selectionSet(tx, pt);
        }
        return true;
      }
    }
    const node: CalloutElement = {
      ...props,
      children: [{ children: [{ text: '' }], type: 'paragraph' }],
      type: 'callout',
    };
    const inserted = blocksInsert(tx, node, {
      ...(currentBlock ? { after: currentBlock[1] } : {}),
      replaceEmpty: true,
      ...opts,
    });
    return inserted !== false && inserted !== undefined;
  });
}

/** Headless plugin providing callout block nodes, commands, and codecs. */
export const BaseCalloutPlugin = definePlugin({
  __nodeType: pluginNodeType<CalloutElement>(),
  commands: ({ editor }) => ({
    insertCallout: (
      index: number,
      props?: {
        readonly actions?: readonly CalloutAction[];
        readonly backgroundColor?: string;
        readonly icon?: string;
        readonly variant?: string;
      },
      children: readonly Descendant[] = [
        { children: [{ text: '' }], type: 'paragraph' },
      ]
    ) => {
      const node: CalloutElement = {
        ...props,
        children,
        type: 'callout',
      };
      return (
        editor.tx((tx) => {
          nodesInsert(tx, [node], { at: [index] });
        }) !== null
      );
    },
    setCalloutProps: (
      path: Path,
      props: Partial<Omit<CalloutElement, 'children' | 'type'>>
    ) => {
      const existing = nodeGet(editor, path);
      if (
        !existing ||
        !isElementNode(existing) ||
        existing.type !== 'callout'
      ) {
        return false;
      }
      return (
        editor.tx((tx) => {
          nodesSet(tx, props, { at: path });
        }) !== null
      );
    },
  }),
  dom: {
    element: (el) => ({
      attrs: {
        'data-callout-icon': typeof el.icon === 'string' ? el.icon : undefined,
        'data-callout-variant':
          typeof el.variant === 'string' ? el.variant : undefined,
        'data-editor-html-callout': 'true',
      },
      tag: 'aside',
    }),
  },
  formats: {
    html: {
      prepareDocument: prepareCalloutHtmlDocument,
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
            // Malformed action JSON stays unclaimed and is omitted on decode.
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
      priority: 24,
    } as unknown as CodecEntry,
  },
  key: 'callout',
  node: {
    content: 'block+',
    type: 'callout',
    properties: {
      icon: { placement: 'element', value: { kind: 'string' } },
      variant: { placement: 'element', value: { kind: 'string' } },
      actions: { kind: 'json', validate: isCalloutActions },
    },
  },
  options: defaultCalloutOptions,
  renderStatic: (node, childrenHtml) => {
    const el = node as CalloutElement;
    const attrs = [
      'data-editor-html-callout="true"',
      el.variant ? `data-callout-variant="${escapeHtmlAttr(el.variant)}"` : '',
      el.icon ? `data-callout-icon="${escapeHtmlAttr(el.icon)}"` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return `<aside ${attrs}>${childrenHtml}</aside>`;
  },
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    return {
      insert: (
        props: CalloutProps = {},
        options?: Parameters<Transaction['blocks']['insert']>[1]
      ) => calloutInsert(tx, props, options),
      toggle: (input?: CalloutProps & CalloutTarget) =>
        calloutToggle(tx, input),
      unwrap: (opts?: CalloutTarget) => calloutUnwrap(tx, opts),
      upsert: (
        props?: Partial<Omit<CalloutElement, 'children' | 'type'>>,
        opts?: CalloutUpsertOptions
      ): boolean => calloutUpsert(tx, props, opts),
      wrap: (input: CalloutProps & CalloutTarget = {}, opts?: CalloutTarget) =>
        calloutWrap(tx, input, opts),
    };
  },
}).extend(() => {
  const unwrapCalloutOnBackwardDelete = (cmdEditor: Editor): boolean => {
    const sel = selectionGet(cmdEditor);
    if (
      !sel ||
      sel.kind !== 'text' ||
      sel.anchor.offset !== 0 ||
      sel.focus.offset !== 0 ||
      sel.anchor.path.length !== sel.focus.path.length ||
      sel.anchor.path.some((v, i) => v !== sel.focus.path[i])
    ) {
      return false;
    }
    const root = typeof sel.root === 'string' ? sel.root : undefined;
    // Walk up past inline elements while staying at offset 0 of every ancestor.
    let blockPath: Path = sel.anchor.path.slice(0, -1);
    if (sel.anchor.path.at(-1) !== 0) return false;
    while (blockPath.length > 2) {
      const candidate = nodeGet(cmdEditor, blockPath, root);
      if (
        !candidate ||
        !isElementNode(candidate) ||
        !cmdEditor.state.schema.isInline(candidate.type)
      ) {
        break;
      }
      if ((blockPath.at(-1) ?? 0) !== 0) return false;
      blockPath = blockPath.slice(0, -1);
    }
    if (blockPath.length < 2) return false;
    const childIdx = blockPath.at(-1) ?? -1;
    if (childIdx !== 0) return false;
    const parentPath = blockPath.slice(0, -1);
    const parentNode = nodeGet(cmdEditor, parentPath, root);
    if (
      !parentNode ||
      !isElementNode(parentNode) ||
      parentNode.type !== 'callout' ||
      parentNode.children.length === 0
    ) {
      return false;
    }
    const firstChild = parentNode.children[0];
    if (
      !firstChild ||
      !isElementNode(firstChild) ||
      firstChild.type !== 'paragraph'
    ) {
      return false;
    }
    const outerParentPath = parentPath.slice(0, -1);
    const calloutIdx = parentPath.at(-1) ?? 0;
    const liftedChildren = parentNode.children.map((child) =>
      cloneValue(child)
    );
    const relLeafPath = sel.anchor.path.slice(blockPath.length);
    const caretPath: Path = [
      ...outerParentPath,
      calloutIdx,
      ...(relLeafPath.length > 0 ? relLeafPath : [0]),
    ];
    let applied = false;
    cmdEditor.tx(
      (tx) => {
        nodesReplaceChildren(tx, [], {
          at: outerParentPath,
          count: 1,
          index: calloutIdx,
          root,
        });
        nodesInsert(tx, liftedChildren, {
          at: [...outerParentPath, calloutIdx],
          root,
        });
        const pt = {
          offset: 0,
          path: caretPath,
          ...(root ? { root } : {}),
        };
        tx.setSelection({
          anchor: pt,
          focus: pt,
          kind: 'text',
          ...(root ? { root } : {}),
        });
        applied = true;
      },
      { origin: 'input:deleteBackward' }
    );
    return applied;
  };

  return {
    commands: ({ around }) => [
      around('delete', ({ editor: cmdEditor, input, next }) => {
        if (
          input &&
          typeof input === 'object' &&
          'at' in input &&
          (input as { readonly at?: unknown }).at !== undefined
        ) {
          return next();
        }
        const direction =
          input && typeof input === 'object' && 'direction' in input
            ? (input as { readonly direction?: string }).direction
            : undefined;
        const reverse =
          input && typeof input === 'object' && 'reverse' in input
            ? (input as { readonly reverse?: boolean }).reverse
            : undefined;
        if (direction === 'forward' || reverse === false) {
          return next();
        }
        if (unwrapCalloutOnBackwardDelete(cmdEditor)) {
          return true;
        }
        return next();
      }),
      around('deleteBackward', ({ editor: cmdEditor, next }) => {
        if (unwrapCalloutOnBackwardDelete(cmdEditor)) {
          return true;
        }
        return next();
      }),
      around('insertBreak', ({ editor: cmdEditor, next }) => {
        const sel = selectionGet(cmdEditor);
        if (
          !sel ||
          sel.kind !== 'text' ||
          sel.anchor.offset !== sel.focus.offset ||
          sel.anchor.path.length !== sel.focus.path.length ||
          sel.anchor.path.some((v, i) => v !== sel.focus.path[i])
        ) {
          return next();
        }
        const root = typeof sel.root === 'string' ? sel.root : undefined;
        const blockPath = sel.anchor.path.slice(0, -1);
        if (blockPath.length < 2) return next();
        const parentPath = blockPath.slice(0, -1);
        const parentNode = nodeGet(cmdEditor, parentPath, root);
        if (
          !parentNode ||
          !isElementNode(parentNode) ||
          parentNode.type !== 'callout' ||
          parentNode.children.length < 2
        ) {
          return next();
        }
        const childIdx = blockPath.at(-1) ?? -1;
        if (childIdx !== parentNode.children.length - 1) return next();
        const blockNode = parentNode.children[childIdx];
        if (
          !blockNode ||
          !isElementNode(blockNode) ||
          blockNode.type !== 'paragraph' ||
          !blockNode.children.every((c) => isTextNode(c) && c.text === '')
        ) {
          return next();
        }
        const outerParentPath = parentPath.slice(0, -1);
        const calloutIdx = parentPath.at(-1) ?? 0;
        const nextBlockPath: Path = [...outerParentPath, calloutIdx + 1];
        let applied = false;
        cmdEditor.tx(
          (tx) => {
            nodesReplaceChildren(tx, [], {
              at: parentPath,
              count: 1,
              index: childIdx,
              root,
            });
            nodesInsert(tx, [{ children: [{ text: '' }], type: 'paragraph' }], {
              at: [...outerParentPath, calloutIdx + 1],
              root,
            });
            const pt = {
              offset: 0,
              path: [...nextBlockPath, 0],
              ...(root ? { root } : {}),
            };
            tx.setSelection({
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(root ? { root } : {}),
            });
            applied = true;
          },
          { origin: 'input:insertParagraph' }
        );
        return applied;
      }),
    ],
  };
});

export { BaseCalloutPlugin as CalloutPlugin };
