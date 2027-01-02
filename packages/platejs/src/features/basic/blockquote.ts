import {
  type Block,
  blockOf,
  chainAt,
  contributionFacet,
  defineCommand,
  definePlugin,
  Delete,
  domElementSpecFacet,
  draw,
  type Editor,
  type ElementNode,
  findAbove,
  type InputRule,
  InsertBreak,
  isElementNode,
  type Json,
  keymap,
  lift,
  type NodeJSON,
  nodeSchema,
  override,
  point,
  provide,
  type Shortcuts,
  type Span,
  textOf,
  type Transaction,
  wrap,
} from '../../core';
import { configuredRules } from '../../core/input-rules';
import { blockStartingAtCaret } from '../../core/read';
import {
  type BlockUpsertOptions,
  runBlockUpdate,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';
import { ParagraphPlugin } from './paragraph';

const groupsOf = (tx: Transaction, type: string) =>
  tx.state.schema.nodes[type]?.group?.split(/\s+/) ?? [];

function parentAllowsBlockquote(tx: Transaction, block: Block): boolean {
  const parent = chainAt(tx, point(block.start, block.root)).at(-2);
  const content = parent && tx.state.schema.nodes[parent.node.type]?.content;
  if (!content) return true;
  const fits = new Set(['blockquote', ...groupsOf(tx, 'blockquote')]);
  return !!content.match(/[a-z_][\w-]*/gi)?.some((name) => fits.has(name));
}

function wrapQuote(tx: Transaction, target?: Span): boolean {
  const all = selectedBlocks(tx, target);
  if (
    all.some(
      (block) =>
        block.node.locked ||
        !groupsOf(tx, block.node.type).includes('block') ||
        !parentAllowsBlockquote(tx, block)
    )
  ) {
    return false;
  }
  const blocks = all.filter(
    (block) => !findAbove(tx, 'blockquote', point(block.start, block.root))
  );
  if (!blocks.length) return false;
  const before = tx.state.doc;
  wrap(tx, { type: 'blockquote' }, target);
  return tx.state.doc !== before;
}

function liftQuote(tx: Transaction): boolean {
  const blocks = selectedBlocks(tx).filter(
    (block) =>
      block.node.type !== 'codeBlock' &&
      findAbove(tx, 'blockquote', point(block.start, block.root))
  );
  for (const block of blocks.reverse()) lift(tx, block);
  return blocks.length > 0;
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
      ...configuredRules('blockquote', options.inputRules),
      provide(
        domElementSpecFacet,
        {
          reads: [],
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
        const leaves =
          input.backward &&
          blockStartingAtCaret(tx) &&
          findAbove(tx, 'blockquote') &&
          liftQuote(tx);
        return leaves || next();
      }),
    ],
    key: 'blockquote',
    options: {},
    requires: [ParagraphPlugin],
  });
