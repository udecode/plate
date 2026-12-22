import {
  AuthoredPolicyPort,
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Path,
  SelectionApi,
  type Transaction,
} from '../../core';
import { comparePoints } from '../../core/clone';
import {
  blockRuns,
  type BlockUpsertOptions,
  canRetype,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';
import { ParagraphPlugin } from './paragraph';

function wrapQuote(tx: Transaction, opts?: { at?: Path; root?: string }) {
  const selection = tx.selection();
  const root =
    opts?.root ?? (selection ? SelectionApi.root(selection) : undefined);
  const blocks = selectedBlocks(tx, opts?.at, root).filter(
    ([, path]) => !tx.nodes.above({ at: path, root, type: 'blockquote' })
  );
  if (
    !blocks.length ||
    blocks.some(
      ([block, path]) =>
        block.locked ||
        !canRetype(tx, path, 'blockquote', root) ||
        !tx.schema.canInsert('blockquote', block.type)
    )
  ) {
    return false;
  }
  for (const run of blockRuns(blocks).reverse()) {
    const path = run[0][1];
    const parent = path.slice(0, -1);
    const index = path.at(-1) ?? 0;
    tx.removeNodes(parent, index, run.length, root);
    tx.insertNodes(
      parent,
      index,
      [{ children: run.map(([node]) => node), type: 'blockquote' }],
      root
    );
    const pt = tx.points.start([...path, 0], root);
    if (pt) tx.selection.set(pt);
  }
  return true;
}

function liftQuote(tx: Transaction, editor: Editor) {
  const root = tx.selection()?.root;
  const authored = editor.getPort(AuthoredPolicyPort);
  const blocks = selectedBlocks(tx).filter(([block, path]) => {
    if (path.length < 2 || block.type === 'codeBlock') return false;
    const parent = tx.nodes.get(path.slice(0, -1), root)?.[0];
    return parent && isElementNode(parent) && parent.type === 'blockquote';
  });
  if (!blocks.length) return false;
  for (const run of blockRuns(blocks).reverse()) {
    const path = run[0][1];
    const quotePath = path.slice(0, -1);
    const parent = quotePath.slice(0, -1);
    const quote = tx.nodes.get(quotePath, root)?.[0];
    if (!quote || !isElementNode(quote)) return false;
    const index = quotePath.at(-1) ?? 0;
    const start = path.at(-1) ?? 0;
    if (authored) {
      let first = -1;
      let lines = 0;
      let selected = 0;
      for (const [i, child] of quote.children.entries()) {
        const marks = authored.reviewOf?.(child)?.marks;
        if (marks?.some((mark) => mark.kind === 'delete')) continue;
        if (first < 0 || !marks?.some((mark) => mark.kind === 'join')) {
          lines += 1;
        }
        if (first < 0) first = i;
        if (i >= start && i < start + run.length && lines === selected + 1) {
          selected = lines;
        }
      }
      if (first >= 0 && selected === lines) {
        if (
          !parent.length &&
          tx.schema.rootMax !== undefined &&
          tx.children(root).length - 1 + lines > tx.schema.rootMax
        ) {
          return false;
        }
        if (!tx.nodes.unwrap({ at: quotePath, root })) return false;
        const pending =
          tx.nodes.get(quotePath, root)?.[0]?.type === 'blockquote';
        const pt = tx.points.start(
          pending ? [...quotePath, first] : [...parent, index + first],
          root
        );
        if (pt) tx.selection.set(pt);
        continue;
      }
    }
    const before = quote.children.slice(0, start);
    const after = quote.children.slice(start + run.length);
    const replacement: Descendant[] = [];
    if (before.length) replacement.push({ ...quote, children: before });
    replacement.push(...run.map(([block]) => block));
    if (after.length) replacement.push({ ...quote, children: after });
    if (
      !parent.length &&
      tx.schema.rootMax !== undefined &&
      tx.children(root).length - 1 + replacement.length > tx.schema.rootMax
    ) {
      return false;
    }
    tx.removeNodes(parent, index, 1, root);
    tx.insertNodes(parent, index, replacement, root);
    const pt = tx.points.start(
      [...parent, index + (before.length ? 1 : 0)],
      root
    );
    if (pt) tx.selection.set(pt);
  }
  return true;
}

const normalizeBlockquoteChildren = (
  node: ElementNode,
  isInlineType: (type: string) => boolean
): readonly Descendant[] | null => {
  const isInlineChild = (c: Descendant): boolean =>
    isTextNode(c) || (isElementNode(c) && isInlineType(c.type));
  if (node.children.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  if (!node.children.some(isInlineChild)) return null;
  const wrapped: Descendant[] = [];
  let inlineRun: Descendant[] = [];
  const flushRun = () => {
    if (inlineRun.length === 0) return;
    wrapped.push({ children: inlineRun, type: 'paragraph' });
    inlineRun = [];
  };
  for (const child of node.children) {
    if (isInlineChild(child)) {
      inlineRun.push(child);
    } else {
      flushRun();
      wrapped.push(child);
    }
  }
  flushRun();
  return wrapped;
};

const normalizeBlockquotesInEditor = (editor: Editor): void => {
  const isInlineType = (t: string) => editor.kit.schema.isInline(t);
  const targets: Array<{
    readonly count: number;
    readonly path: Path;
    readonly root?: string;
    readonly wrapped: readonly Descendant[];
  }> = [];
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root?: string
  ): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];
      if (!isElementNode(child)) continue;
      const p = [...prefix, i];
      if (child.type === 'blockquote') {
        const wrapped = normalizeBlockquoteChildren(child, isInlineType);
        if (wrapped) {
          targets.push({
            count: child.children.length,
            path: p,
            ...(root !== undefined ? { root } : {}),
            wrapped,
          });
          continue;
        }
      }
      if (child.children.length > 0) {
        walk(child.children, p, root);
      }
    }
  };
  const docVal = editor.read.value();
  walk(docVal.children, []);
  if (docVal.roots) {
    for (const [rk, rv] of Object.entries(docVal.roots)) {
      if (Array.isArray(rv)) walk(rv, [], rk);
    }
  }
  if (targets.length === 0) return;
  editor.tx(
    (tx) => {
      for (let i = targets.length - 1; i >= 0; i -= 1) {
        const t = targets[i];
        if (t.count > 0) tx.removeNodes(t.path, 0, t.count, t.root);
        tx.insertNodes(t.path, 0, t.wrapped, t.root);
      }
    },
    { merge: false, origin: 'blockquote:normalize', save: false }
  );
};

/** Headless plugin providing blockquote container blocks and toggle commands. */
const QuotePlugin =
  /*#__PURE__*/
  definePlugin({
    activate: ({ editor }) => {
      normalizeBlockquotesInEditor(editor as Editor);
    },
    corrections: [
      {
        correct: ({
          editor,
          node,
          path,
          root,
          tx,
        }: {
          readonly editor: Editor;
          readonly node: Descendant;
          readonly path: Path;
          readonly root?: string;
          readonly tx: Transaction;
        }) => {
          if (!isElementNode(node) || node.type !== 'blockquote') return;
          const wrapped = normalizeBlockquoteChildren(node, (t) =>
            editor.kit.schema.isInline(t)
          );
          if (!wrapped) return;
          const sel = tx.selection();
          const normRoot = root ?? 'main';
          const selRoot =
            sel &&
            'root' in sel &&
            typeof sel.root === 'string' &&
            sel.root.length > 0
              ? sel.root
              : 'main';
          const selInside =
            sel?.kind === 'text' &&
            selRoot === normRoot &&
            ((sel.anchor.path.length >= path.length &&
              path.every((v, i) => sel.anchor.path[i] === v)) ||
              (sel.focus.path.length >= path.length &&
                path.every((v, i) => sel.focus.path[i] === v)));
          if (node.children.length > 0) {
            tx.removeNodes(path, 0, node.children.length, root);
          }
          tx.insertNodes(path, 0, wrapped, root);
          if (selInside) {
            const pt = tx.points.start([...path, 0], root);
            if (pt) tx.selection.set(pt);
          }
        },
      },
    ],
    contributions: [
      {
        point: { id: 'indent.blockquote-lift' },
        value: true,
      },
    ],
    dependencies: [ParagraphPlugin],
    dom: { element: () => ({ tag: 'blockquote' }) },
    key: 'blockquote',
    node: { content: 'block+', type: 'blockquote' },
    shortcuts: {
      untab: {
        handler: ({ editor }) =>
          editor.plugin({ key: 'blockquote' }).update.untab(),
        keys: 'shift+tab',
        priority: -1,
      },
    },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const editor = ctx.editor as Editor;
      const upsert = (
        props?: Readonly<Record<string, unknown>>,
        opts?: BlockUpsertOptions
      ): boolean => {
        const rawChildren = Array.isArray(props?.children)
          ? (props.children as readonly Descendant[])
          : null;
        const normalizedChildren: readonly Descendant[] =
          rawChildren && rawChildren.length > 0
            ? rawChildren.some((c) => isElementNode(c) && c.type !== 'link')
              ? rawChildren
              : [{ children: rawChildren, type: 'paragraph' }]
            : [{ children: [{ text: '' }], type: 'paragraph' }];
        const node: ElementNode = {
          ...props,
          children: normalizedChildren,
          type: 'blockquote',
        };
        return upsertBlockInTx(tx, node, opts);
      };
      return {
        insert: upsert,
        toggle: (): boolean => liftQuote(tx, editor) || wrapQuote(tx),
        untab: () => liftQuote(tx, editor),
        upsert,
        wrap: (opts?: { at?: Path; root?: string }) => wrapQuote(tx, opts),
      };
    },
  });

/** Wrap blocks in quotes and exit the quote on an empty line. */
export const BlockquotePlugin =
  /*#__PURE__*/
  QuotePlugin.extend(() => ({
    commands: ({ around }) => [
      around('insertBreak', ({ editor, next, tx }) => {
        const block = tx.nodes.block();
        if (
          !block ||
          getPlainText(block[0].children) ||
          !tx.nodes.above({
            at: block[1],
            root: tx.selection()?.root,
            type: 'blockquote',
          })
        ) {
          return next();
        }
        return liftQuote(tx, editor) || next();
      }),
      around('delete', ({ editor, input, next, tx }) => {
        const sel = tx.selection();
        if (
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) ||
          sel.anchor.offset ||
          sel.anchor.path.at(-1)
        ) {
          return next();
        }
        return liftQuote(tx, editor) || next();
      }),
    ],
  }));
