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
} from '../../core';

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

type CalloutProps = Pick<
  CalloutElement,
  'actions' | 'backgroundColor' | 'icon' | 'variant'
>;
type CalloutTarget = { readonly at?: Path | Point | NodeSelectionType };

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
          tx.insertNodes([], index, [node]);
        }) !== null
      );
    },
    setCalloutProps: (
      path: Path,
      props: Partial<Omit<CalloutElement, 'children' | 'type'>>
    ) => {
      const existing = editor.read.node(path);
      if (
        !existing ||
        !isElementNode(existing) ||
        existing.type !== 'callout'
      ) {
        return false;
      }
      return (
        editor.tx((tx) => {
          tx.setNodeProps(path, props);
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
    const editor = ctx.editor as Editor;
    const locked = (path: Path, root?: string) =>
      editor
        .getPort(LockPolicyPort)
        ?.isPathLocked(path, root, { includeDescendants: true });
    const resolve = (at?: CalloutTarget['at']) => {
      const sel = tx.selection();
      const root =
        at && 'root' in at
          ? (at.root ?? undefined)
          : (editor.read.view.root() ?? sel?.root ?? undefined);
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
    const calloutAt = (path: Path, root?: string) => {
      for (let i = path.length; i > 0; i -= 1) {
        const p = path.slice(0, i);
        const node = tx.nodes.get(p, root)?.[0];
        if (isElementNode(node) && node.type === 'callout') {
          return { path: p, node };
        }
      }
      return null;
    };
    const canReplace = (
      path: Path,
      children: readonly Descendant[],
      root?: string
    ) => {
      if (path.length === 1) {
        return children.every(
          (child) =>
            isElementNode(child) && tx.schema.canInsert('root', child.type)
        );
      }
      const parent = tx.nodes.get(path.slice(0, -1), root)?.[0];
      return (
        isElementNode(parent) &&
        (path.at(-1) ?? 0) >=
          (tx.schema.nodes.get(parent.type)?.contentPrefix?.length ?? 0) &&
        tx.schema.canPlace(children, { parent, replace: true })
      );
    };
    const unwrap = (opts?: CalloutTarget) => {
      const { paths, root } = resolve(opts?.at);
      const targets = new Map<string, { path: Path; node: ElementNode }>();
      for (const path of paths) {
        const hit = calloutAt(path, root);
        if (
          !hit ||
          locked(hit.path, root) ||
          !canReplace(hit.path, hit.node.children, root)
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
          tx.moveNode([...path, i], [...parent, idx + 1], root, root);
        }
        tx.removeNodes(parent, idx, 1, root);
        tx.selection.set(tx.points.start(path, root));
      }
      return targets.size > 0;
    };
    const wrap = (
      input: CalloutProps & CalloutTarget = {},
      opts?: CalloutTarget
    ) => {
      const { at, ...props } = input;
      const { paths, root } = resolve(opts?.at ?? at);
      const runs: Array<{ path: Path; children: ElementNode[] }> = [];
      for (const path of [...paths].sort(pathCompare)) {
        const node = tx.nodes.get(path, root)?.[0];
        if (
          !isElementNode(node) ||
          locked(path, root) ||
          !tx.schema.canInsert('callout', node.type) ||
          !canReplace(path, [{ type: 'callout', children: [node] }], root)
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
        } else runs.push({ path, children: [node] });
      }
      for (const { path, children } of runs.reverse()) {
        const parent = path.slice(0, -1);
        const idx = path.at(-1) ?? 0;
        tx.removeNodes(parent, idx, children.length, root);
        tx.insertNodes(
          parent,
          idx,
          [{ ...props, children, type: 'callout' }],
          root
        );
        tx.selection.set(tx.points.start([...path, 0], root));
      }
      return runs.length > 0;
    };
    return {
      insert: (
        props: CalloutProps = {},
        options?: Parameters<Transaction['blocks']['insert']>[1]
      ) => {
        if (options?.before !== undefined && options.replaceEmpty) {
          throw new Error('replaceEmpty applies only to an after landing');
        }
        return Boolean(
          tx.blocks.insert(
            {
              ...props,
              children: [{ children: [{ text: '' }], type: 'paragraph' }],
              type: 'callout',
            },
            options
          )
        );
      },
      unwrap,
      toggle: (input?: CalloutProps & CalloutTarget) => {
        const { paths, root } = resolve(input?.at);
        return paths.every((path) => calloutAt(path, root))
          ? unwrap(input)
          : wrap(input);
      },
      upsert: (
        props?: Partial<Omit<CalloutElement, 'children' | 'type'>>,
        opts?: {
          readonly after?: Path;
          readonly at?: Path;
          readonly before?: Path;
          readonly replaceEmpty?: boolean;
          readonly root?: string;
          readonly select?: boolean;
        }
      ): boolean => {
        const implicit = !opts?.after && !opts?.before && !opts?.at;
        if (implicit && !tx.selection()) return false;
        const currentBlock = implicit ? tx.nodes.block() : undefined;
        if (currentBlock) {
          const [curNode, curPath] = currentBlock;
          const isEmptyBlock =
            isElementNode(curNode) &&
            curNode.children.every((c) => isTextNode(c) && c.text === '');
          const aboveCallout = tx.nodes.above({ at: curPath, type: 'callout' });
          if (
            isEmptyBlock &&
            aboveCallout &&
            isElementNode(aboveCallout[0]) &&
            aboveCallout[0].children.length === 1
          ) {
            if (props && Object.keys(props).length > 0) {
              tx.setNodeProps(aboveCallout[1], props, opts?.root);
            }
            if (opts?.select) {
              const pt = tx.points.start(curPath, opts?.root);
              if (pt) tx.selection.set(pt);
            }
            return true;
          }
        }
        const node: CalloutElement = {
          ...props,
          children: [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'callout',
        };
        const inserted = tx.blocks.insert(node, {
          ...(currentBlock ? { after: currentBlock[1] } : {}),
          replaceEmpty: true,
          ...opts,
        });
        return inserted !== false && inserted !== undefined;
      },
      wrap,
    };
  },
}).extend(() => {
  const unwrapCalloutOnBackwardDelete = (cmdEditor: Editor): boolean => {
    const sel = cmdEditor.read.selection();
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
      const candidate = cmdEditor.read.node(blockPath, root);
      if (
        !candidate ||
        !isElementNode(candidate) ||
        !cmdEditor.read.schema.isInline(candidate.type)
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
    const parentNode = cmdEditor.read.node(parentPath, root);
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
        tx.removeNodes(outerParentPath, calloutIdx, 1, root);
        tx.insertNodes(outerParentPath, calloutIdx, liftedChildren, root);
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
        const sel = cmdEditor.read.selection();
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
        const parentNode = cmdEditor.read.node(parentPath, root);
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
            tx.removeNodes(parentPath, childIdx, 1, root);
            tx.insertNodes(
              outerParentPath,
              calloutIdx + 1,
              [{ children: [{ text: '' }], type: 'paragraph' }],
              root
            );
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
