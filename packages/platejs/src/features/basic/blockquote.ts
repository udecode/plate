import {
  AuthoredPolicyPort,
  BlockquoteToggle,
  contributionFacet,
  correctionFacet,
  Delete,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  getPlainText,
  inputRuleFacet,
  InsertBreak,
  isElementNode,
  isTextNode,
  keymap,
  lifecycleFacet,
  nodeSchema,
  nodesAbove,
  nodesBlock,
  nodesGet,
  nodesInsert,
  nodesReplaceChildren,
  nodesUnwrap,
  override,
  type Path,
  type PluginInputRule,
  type PluginShortcutBinding,
  pointsStart,
  provide,
  selectionRoot,
  selectionSet,
  type Transaction,
  valueGet,
} from '../../core';
import { comparePoints } from '../../core/clone';
import { runCommandWithBase } from '../../core/command';
import { defineBuiltinPlugin } from '../../core/plugin';
import type { BaseInputRule } from '../../core/public-types';
import { getTxDraft } from '../../core/tx-internal';
import {
  blockRuns,
  type BlockUpsertOptions,
  canRetype,
  resolveEditorFromTarget,
  runBlockUpdate,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';
import { ParagraphPlugin } from './paragraph';

function wrapQuote(tx: Transaction, opts?: { at?: Path; root?: string }) {
  const selection = tx.selection();
  const root = opts?.root ?? (selection ? selectionRoot(selection) : undefined);
  const blocks = selectedBlocks(tx, opts?.at, root).filter(
    ([, path]) => !nodesAbove(tx, { at: path, root, type: 'blockquote' })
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
    nodesReplaceChildren(tx, [], {
      at: parent,
      count: run.length,
      index,
      root,
    });
    nodesInsert(
      tx,
      [{ children: run.map(([node]) => node), type: 'blockquote' }],
      { at: [...parent, index], root }
    );
    const pt = pointsStart(tx, [...path, 0], root);
    if (pt) selectionSet(tx, pt);
  }
  return true;
}

function liftQuote(tx: Transaction, editor: Editor) {
  const root = tx.selection()?.root;
  const authored = editor.getPort(AuthoredPolicyPort);
  const blocks = selectedBlocks(tx).filter(([block, path]) => {
    if (path.length < 2 || block.type === 'codeBlock') return false;
    const parent = nodesGet(tx, path.slice(0, -1), root)?.[0];
    return parent && isElementNode(parent) && parent.type === 'blockquote';
  });
  if (!blocks.length) return false;
  for (const run of blockRuns(blocks).reverse()) {
    const path = run[0][1];
    const quotePath = path.slice(0, -1);
    const parent = quotePath.slice(0, -1);
    const quote = nodesGet(tx, quotePath, root)?.[0];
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
        if (!nodesUnwrap(tx, { at: quotePath, root })) return false;
        const pending =
          nodesGet(tx, quotePath, root)?.[0]?.type === 'blockquote';
        const pt = pointsStart(
          tx,
          pending ? [...quotePath, first] : [...parent, index + first],
          root
        );
        if (pt) selectionSet(tx, pt);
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
    nodesReplaceChildren(tx, [], { at: parent, count: 1, index, root });
    nodesInsert(tx, replacement, { at: [...parent, index], root });
    const pt = pointsStart(
      tx,
      [...parent, index + (before.length ? 1 : 0)],
      root
    );
    if (pt) selectionSet(tx, pt);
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
  const isInlineType = (t: string) => editor.state.schema.isInline(t);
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
  const docVal = valueGet(editor);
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
        if (t.count > 0) {
          nodesReplaceChildren(tx, [], {
            at: t.path,
            count: t.count,
            index: 0,
            root: t.root,
          });
        }
        nodesInsert(tx, t.wrapped, { at: [...t.path, 0], root: t.root });
      }
    },
    { merge: false, origin: 'blockquote:normalize', save: false }
  );
};

/** Inserts or upserts a blockquote container block on `target`. */
export function blockquoteUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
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
  });
}

/** Inserts a blockquote container block on `target`. */
export function blockquoteInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean {
  return blockquoteUpsert(target, props, opts);
}

/** Toggles blockquote wrapping around the selected blocks on `target`. */
export function blockquoteToggle(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx, editor) =>
    runCommandWithBase(
      tx,
      BlockquoteToggle,
      undefined,
      getTxDraft(tx)?.params.plugins?.commandOverrides,
      () => liftQuote(tx, editor) || wrapQuote(tx)
    )
  );
}

/** Lifts selected blocks out of their enclosing blockquote on `target`. */
export function blockquoteUntab(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx, editor) => liftQuote(tx, editor));
}

/** Wraps the targeted or selected blocks in a blockquote on `target`. */
export function blockquoteWrap(
  target: Editor | Transaction,
  opts?: { readonly at?: Path; readonly root?: string }
): boolean {
  return runBlockUpdate(target, (tx) => wrapQuote(tx, opts));
}

/** Wrap blocks in quotes and exit the quote on an empty line. */
export const BlockquotePlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<{
    readonly inputRules?: ReadonlyArray<PluginInputRule | BaseInputRule>;
    readonly shortcuts?: Readonly<Record<string, PluginShortcutBinding>>;
  }>({
    build: ({ options }) => [
      nodeSchema({ content: 'block+', type: 'blockquote' }, 'blockquote'),
      ...(options.inputRules ?? []).map((rule) =>
        provide(inputRuleFacet, {
          ...(rule as PluginInputRule),
          plugin: { key: 'blockquote' },
        })
      ),
      provide(domElementSpecFacet, {
        renderer: () => ({ tag: 'blockquote' }),
        type: 'blockquote',
      }),
      provide(lifecycleFacet, {
        key: 'blockquote',
        mount: ({ editor }) => {
          normalizeBlockquotesInEditor(editor);
        },
      }),
      provide(correctionFacet, {
        correct: ({ editor, node, path, root, tx }) => {
          if (!isElementNode(node) || node.type !== 'blockquote') return;
          const wrapped = normalizeBlockquoteChildren(node, (t) =>
            editor.state.schema.isInline(t)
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
            nodesReplaceChildren(tx, [], {
              at: path,
              count: node.children.length,
              index: 0,
              root,
            });
          }
          nodesInsert(tx, wrapped, { at: [...path, 0], root });
          if (selInside) {
            const pt = pointsStart(tx, [...path, 0], root);
            if (pt) selectionSet(tx, pt);
          }
        },
        pluginKey: 'blockquote',
      }),
      provide(contributionFacet, {
        id: 'indent.blockquote-lift',
        pluginKey: 'blockquote',
        value: true,
      }),
      keymap('blockquote', {
        toggle: {
          handler: ({ editor }) => blockquoteToggle(editor),
          keys: undefined,
        },
        untab: {
          handler: ({ editor }) => blockquoteUntab(editor),
          keys: 'shift+tab',
          priority: -1,
        },
      }),
      ...(options.shortcuts ? [keymap('blockquote', options.shortcuts)] : []),
      override(InsertBreak, ({ next, tx }) => {
        const block = nodesBlock(tx);
        if (
          !block ||
          getPlainText(block[0].children) ||
          !nodesAbove(tx, {
            at: block[1],
            root: tx.selection()?.root,
            type: 'blockquote',
          })
        ) {
          return next();
        }
        return liftQuote(tx, resolveEditorFromTarget(tx)) || next();
      }),
      override(Delete, ({ input, next, tx }) => {
        const sel = tx.selection();
        if (
          input?.at !== undefined ||
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) ||
          sel.anchor.offset ||
          sel.anchor.path.at(-1)
        ) {
          return next();
        }
        return liftQuote(tx, resolveEditorFromTarget(tx)) || next();
      }),
    ],
    key: 'blockquote',
    options: { inputRules: undefined, shortcuts: undefined },
    requires: [ParagraphPlugin],
  });
