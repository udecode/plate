import {
  type Block,
  blockOf,
  chainAt,
  contributionFacet,
  defineCommand,
  defineInputRule,
  definePlugin,
  Delete,
  domElementSpecFacet,
  draw,
  type Editor,
  type ElementNode,
  findAbove,
  type InputRule,
  InsertBreak,
  isCollapsed,
  isElementNode,
  type Json,
  keymap,
  lift,
  type NodeJSON,
  nodeSchema,
  override,
  point,
  provide,
  rangeOf,
  type Shortcuts,
  type Span,
  textOf,
  type Transaction,
  wrap,
} from '../../core';
import {
  type BlockUpsertOptions,
  runBlockUpdate,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';
import { ParagraphPlugin } from './paragraph';

function parentAllowsBlockquote(tx: Transaction, block: Block): boolean {
  const chain = chainAt(tx, point(block.start, block.root));
  const parent = chain.length >= 2 ? chain.at(-2) : null;
  if (!parent) return true;
  const content = tx.state.schema.nodes[parent.node.type]?.content;
  if (!content) return true;
  const group = tx.state.schema.nodes.blockquote?.group ?? '';
  const tokens = new Set(['blockquote', ...group.split(/\s+/).filter(Boolean)]);
  for (const match of content.matchAll(/[A-Za-z_][A-Za-z0-9_-]*/g)) {
    if (tokens.has(match[0])) return true;
  }
  return false;
}

function wrapQuote(tx: Transaction, target?: Span): boolean {
  const all = selectedBlocks(tx, target);
  if (!all.length) return false;
  if (
    all.some(
      (block) =>
        block.node.locked ||
        !tx.state.schema.nodes[block.node.type]?.group
          ?.split(' ')
          .includes('block') ||
        !parentAllowsBlockquote(tx, block)
    )
  ) {
    return false;
  }
  const blocks = all.filter(
    (block) =>
      !findAbove(tx, 'blockquote', {
        pos: block.start,
        assoc: 1,
        ...(block.root ? { root: block.root } : {}),
      })
  );
  if (!blocks.length) return false;
  const before = tx.state.doc;
  wrap(tx, { type: 'blockquote' }, target);
  return tx.state.doc !== before;
}

function liftQuote(tx: Transaction): boolean {
  const blocks = selectedBlocks(tx).filter((block) => {
    if (block.node.type === 'codeBlock') return false;
    return Boolean(
      findAbove(tx, 'blockquote', {
        pos: block.start,
        assoc: 1,
        ...(block.root ? { root: block.root } : {}),
      })
    );
  });
  if (!blocks.length) return false;
  for (const block of [...blocks].reverse()) {
    lift(tx, block);
  }
  return true;
}

/** Command toggling blockquote wrapping on the current selection. */
export const BlockquoteToggle =
  /*#__PURE__*/
  defineCommand('blockquote.toggle', (tx) => liftQuote(tx) || wrapQuote(tx));

/** Inserts or upserts a blockquote container block on `target`. */
export function blockquoteUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const rawChildren = Array.isArray(props?.children)
      ? (props.children as readonly NodeJSON[])
      : null;
    const normalizedChildren: readonly NodeJSON[] =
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
  props?: Readonly<Record<string, Json>>,
  opts?: BlockUpsertOptions
): boolean {
  return blockquoteUpsert(target, props, opts);
}

/** Toggles blockquote wrapping around the selected blocks on `target`. */
export function blockquoteToggle(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx) => tx.run(BlockquoteToggle, undefined));
}

/** Lifts selected blocks out of their enclosing blockquote on `target`. */
export function blockquoteUntab(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx) => liftQuote(tx));
}

/** Wraps the targeted or selected blocks in a blockquote on `target`. */
export function blockquoteWrap(
  target: Editor | Transaction,
  opts?: { readonly at?: Span }
): boolean {
  return runBlockUpdate(target, (tx) => wrapQuote(tx, opts?.at));
}

/** Wrap blocks in quotes and exit the quote on an empty line. */
export const BlockquotePlugin =
  /*#__PURE__*/
  definePlugin<{
    readonly inputRules?: readonly InputRule[];
    readonly shortcuts?: Shortcuts;
  }>({
    build: ({ options }) => [
      nodeSchema({ content: 'block+', type: 'blockquote' }, 'blockquote'),
      ...(options.inputRules ?? []).flatMap((rule) =>
        defineInputRule({ ...rule, pluginKey: rule.pluginKey ?? 'blockquote' })
      ),
      provide(
        domElementSpecFacet,
        {
          renderer: () => draw({ tag: 'blockquote' }),
          type: 'blockquote',
        },
        { precedence: 'low' }
      ),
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
      override(InsertBreak, ({ input, next, tx }) => {
        if (input.soft) return next();
        const block = blockOf(tx);
        if (
          !block ||
          textOf(tx, block.key).length > 0 ||
          !findAbove(tx, 'blockquote')
        ) {
          return next();
        }
        return liftQuote(tx) || next();
      }),
      override(Delete, ({ input, next, tx }) => {
        if (!input.backward) return next();
        const range = rangeOf(tx.state.selection);
        if (!range || !isCollapsed(range)) return next();
        const block = blockOf(tx);
        if (!block || range.focus.pos !== block.start) return next();
        if (!findAbove(tx, 'blockquote')) return next();
        return liftQuote(tx) || next();
      }),
    ],
    key: 'blockquote',
    options: {},
    requires: [ParagraphPlugin],
  });
