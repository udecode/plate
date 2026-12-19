import {
  cloneValue,
  definePlugin,
  type Descendant,
  type Editor,
  type EditorJsonValue,
  type ElementNode,
  escapeHtmlAttr,
  isElementNode,
  isTextNode,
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
  key: 'callout',
  node: { content: 'block+', type: 'callout' },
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
      toggle: (): boolean => {
        const sel = tx.selection();
        const root = sel && typeof sel.root === 'string' ? sel.root : undefined;
        const above = tx.nodes.above({ type: 'callout' });
        if (above) {
          const [calloutNode, calloutPath] = above;
          const parentPath = calloutPath.slice(0, -1);
          const idx = calloutPath.at(-1) ?? 0;
          const extracted =
            isElementNode(calloutNode) && calloutNode.children.length > 0
              ? calloutNode.children
              : [{ children: [{ text: '' }], type: 'paragraph' }];
          tx.removeNodes(parentPath, idx, 1, root);
          tx.insertNodes(parentPath, idx, extracted, root);
          const pt = tx.points.start([...parentPath, idx], root);
          if (pt) tx.selection.set(pt);
          return true;
        }
        const block = tx.nodes.block();
        if (!block) return false;
        const [blockNode, blockPath] = block;
        const parentPath = blockPath.slice(0, -1);
        const idx = blockPath.at(-1) ?? 0;
        const callout: CalloutElement = {
          children: [blockNode],
          type: 'callout',
        };
        tx.removeNodes(parentPath, idx, 1, root);
        tx.insertNodes(parentPath, idx, [callout], root);
        const pt = tx.points.start([...parentPath, idx, 0], root);
        if (pt) tx.selection.set(pt);
        return true;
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
        const currentBlock =
          !opts?.after && !opts?.before && !opts?.at
            ? tx.nodes.block()
            : undefined;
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
