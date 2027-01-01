import {
  blockOf,
  defineInputRule,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  type ElementNode,
  type InputRule,
  insertBlocks,
  type Json,
  nodeSchema,
  point,
  provide,
  select,
  type Transaction,
} from '../../core';
import {
  type BlockUpsertOptions,
  runBlockUpdate,
  upsertBlockInTx,
} from './block-utils';

/** Inserts or upserts a horizontal rule divider block on `target`. */
export function horizontalRuleUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const node: ElementNode = {
      ...props,
      children: [],
      type: 'horizontalRule',
    };
    const ok = upsertBlockInTx(tx, node, {
      ...opts,
      select: false,
    });
    if (!ok) return false;
    if (opts?.select) {
      const cur = blockOf(tx);
      const afterPos = cur ? cur.end + 1 : tx.state.doc.size(opts.root);
      const root = cur?.root ?? opts.root;
      const para: ElementNode = { children: [{ text: '' }], type: 'paragraph' };
      insertBlocks(tx, [para], point(afterPos, root), 'after');
      select(tx, point(afterPos + 1, root));
    }
    return true;
  });
}

/** Inserts a new horizontal rule divider block on `target`. */
export function horizontalRuleInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: BlockUpsertOptions
): boolean {
  if (opts?.before !== undefined && opts.replaceEmpty !== undefined) {
    throw new TypeError('replaceEmpty applies only to an after landing');
  }
  return horizontalRuleUpsert(target, props, { ...opts, reuse: false });
}

/** Headless plugin providing horizontal rule divider void blocks. */
export const HorizontalRulePlugin =
  /*#__PURE__*/
  definePlugin<{
    readonly inputRules?: readonly InputRule[];
  }>({
    build: ({ options }) => [
      nodeSchema({ type: 'horizontalRule', void: true }, 'horizontalRule'),
      provide(
        domElementSpecFacet,
        {
          reads: [],
          renderer: () => draw({ children: [], tag: 'hr' }),
          type: 'horizontalRule',
        },
        { precedence: 'low' }
      ),
      ...(options.inputRules ?? []).flatMap((rule) =>
        defineInputRule({
          ...rule,
          pluginKey: rule.pluginKey ?? 'horizontalRule',
        })
      ),
    ],
    key: 'horizontalRule',
    options: {},
  });
