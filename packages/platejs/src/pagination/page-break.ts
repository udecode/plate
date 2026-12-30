import {
  type Block,
  blockOf,
  chainAt,
  Delete,
  definePlugin,
  deleteRange,
  domElementSpecFacet,
  docxRule,
  draw,
  type Editor,
  type ElementNode,
  elementOf,
  htmlRule,
  insertBlocks,
  isCollapsed,
  isElementNode,
  keymap,
  nodeSchema,
  override,
  point,
  provide,
  rangeOf,
  type Reader,
  removeNode,
  renderStaticFacet,
  select,
  selectionOf,
  setProps,
  type Shortcuts,
  span,
  split,
  stateOf,
  textOf,
  type Transaction,
  widthOf,
} from '../core';
import { selectionRoot } from '../core/tree-selection';

/** Void element node forcing a manual page break after its position. */
export interface PageBreakElement extends ElementNode {
  readonly children: readonly [{ readonly text: '' }];
  readonly type: 'page_break';
}

/** Options for inserting a manual page break block. */
export interface PageBreakInsertOptions {
  readonly atIndex?: number;
  readonly root?: string;
  readonly select?: boolean;
}

/** Configuration options for `PageBreakPlugin`. */
export interface PageBreakPluginOptions {
  readonly shortcuts?: false | Shortcuts;
}

const PAGE_BREAK_TYPE = 'page_break' as const;
const PAGE_BREAK_STYLE = 'break-after: page; page-break-after: always;';

const createBreak = (): PageBreakElement => ({
  children: [{ text: '' }],
  type: PAGE_BREAK_TYPE,
});

const emptyPara = (): ElementNode => ({
  children: [{ text: '' }],
  type: 'paragraph',
});

const normRoot = (r?: string): string | undefined =>
  r === 'main' || !r ? undefined : r;

function isVoidType(tx: Transaction, type: string): boolean {
  return Boolean(tx.state.schema.nodes[type]?.void);
}

/** Returns all direct top-level element blocks in a root (including void blocks like `page_break`). */
export function topLevelBlocks(
  reader: Reader,
  root?: string
): readonly Block[] {
  const state = stateOf(reader);
  const size = state.doc.size(root);
  const out: Block[] = [];
  let cursor = 0;
  for (const [key, at, node] of state.doc.nodes(span(0, size, root))) {
    if (!isElementNode(node)) continue;
    if (at.pos < cursor) continue;
    const width = widthOf(state, node);
    out.push({
      at: at.pos,
      end: at.pos + Math.max(1, width - 1),
      key,
      node,
      root: at.root,
      start: at.pos + 1,
    });
    cursor = at.pos + width;
  }
  return out;
}

function insertPageBreakTx(
  tx: Transaction,
  opts?: PageBreakInsertOptions
): boolean {
  if (!tx.state.schema.nodes[PAGE_BREAK_TYPE]) return false;
  const sel = selectionOf(tx);
  const selRange = rangeOf(sel);
  const root = normRoot(
    opts?.root ?? (selRange ? selectionRoot(selRange) : undefined)
  );
  const shouldSelect = opts?.select !== false;

  const insertAtBlockIndex = (idx: number): boolean => {
    const blocks = topLevelBlocks(tx, root);
    if (idx < 0 || idx > blocks.length) return false;
    const target = blocks[idx];
    if (target) {
      insertBlocks(tx, [createBreak()], target.key, 'before');
    } else {
      const prev = blocks.at(-1);
      if (prev) {
        insertBlocks(tx, [createBreak()], prev.key, 'after');
      } else {
        insertBlocks(tx, [createBreak(), emptyPara()], point(0, root));
      }
    }
    const afterBlocks = topLevelBlocks(tx, root);
    let nextBlock = afterBlocks[idx + 1];
    if (!nextBlock || isVoidType(tx, nextBlock.node.type)) {
      const breakBlk = afterBlocks[idx];
      if (breakBlk) {
        insertBlocks(tx, [emptyPara()], breakBlk.key, 'after');
        nextBlock = topLevelBlocks(tx, root)[idx + 1];
      }
    }
    if (shouldSelect && nextBlock) {
      select(tx, point(nextBlock.start, root));
    }
    return true;
  };

  if (opts?.atIndex !== undefined) {
    return insertAtBlockIndex(opts.atIndex);
  }

  if (sel?.kind === 'node' && sel.keys.length > 0) {
    const lastKey = sel.keys.at(-1);
    const blk = lastKey ? elementOf(tx, lastKey) : null;
    if (!blk) return false;
    const blocks = topLevelBlocks(tx, blk.root);
    const idx = blocks.findIndex((b) => b.key === blk.key);
    return idx !== -1 ? insertAtBlockIndex(idx + 1) : false;
  }

  if (!selRange) return false;
  if (!isCollapsed(selRange)) {
    deleteRange(tx, selRange);
  }

  const postRange = rangeOf(selectionOf(tx));
  if (!postRange) return false;
  const chain = chainAt(tx, postRange.focus);
  const topBlock = chain[0];
  if (!topBlock) return false;

  const blocks = topLevelBlocks(tx, topBlock.root);
  const idx = blocks.findIndex((b) => b.key === topBlock.key);
  if (idx === -1) return false;

  if (chain.length > 1) {
    return insertAtBlockIndex(idx + 1);
  }

  if (isVoidType(tx, topBlock.node.type)) {
    return insertAtBlockIndex(idx + 1);
  }

  const nodeRec = topBlock.node as Readonly<Record<string, unknown>>;
  const text = textOf(tx, topBlock.key);
  if (
    topBlock.node.type === 'paragraph' &&
    !nodeRec.listType &&
    !nodeRec.indent &&
    !nodeRec.pageBreakBefore &&
    !nodeRec.pageBreakAfter &&
    text === ''
  ) {
    insertBlocks(tx, [createBreak()], topBlock.key, 'before');
    const nextPara = topLevelBlocks(tx, topBlock.root)[idx + 1];
    if (shouldSelect && nextPara) {
      select(tx, point(nextPara.start, topBlock.root));
    }
    return true;
  }

  if (postRange.focus.pos <= topBlock.start) {
    insertBlocks(tx, [createBreak()], topBlock.key, 'before');
    const nextPara = topLevelBlocks(tx, topBlock.root)[idx + 1];
    if (shouldSelect && nextPara) {
      select(tx, point(nextPara.start, topBlock.root));
    }
    return true;
  }

  if (postRange.focus.pos >= topBlock.end) {
    return insertAtBlockIndex(idx + 1);
  }

  const hadAfter = nodeRec.pageBreakAfter === true;
  const hadBefore = nodeRec.pageBreakBefore === true;
  split(tx);
  const afterSplit = topLevelBlocks(tx, topBlock.root);
  const firstHalf = afterSplit[idx];
  const secondHalf = afterSplit[idx + 1];
  if (hadAfter && firstHalf && secondHalf) {
    setProps(tx, firstHalf.key, { pageBreakAfter: null });
    setProps(tx, secondHalf.key, { pageBreakAfter: true });
  }
  if (hadBefore && secondHalf) {
    setProps(tx, secondHalf.key, { pageBreakBefore: null });
  }
  if (secondHalf) {
    insertBlocks(tx, [createBreak()], secondHalf.key, 'before');
    const finalTail = topLevelBlocks(tx, topBlock.root)[idx + 2];
    if (shouldSelect && finalTail) {
      select(tx, point(finalTail.start, topBlock.root));
    }
  }
  return true;
}

/** Inserts a manual `page_break` block at the current selection or specified index. */
export function pageBreakInsert(
  target: Editor | Transaction,
  opts?: PageBreakInsertOptions
): boolean {
  if ('step' in target) {
    return insertPageBreakTx(target, opts);
  }
  let ok = false;
  const receipt = target.update((tx) => {
    ok = insertPageBreakTx(tx, opts);
  });
  return receipt !== null && ok;
}

/** Headless plugin providing manual `page_break` void blocks, `Mod+Enter`, Backspace deletion, HTML, and DOCX codecs. */
export const PageBreakPlugin = definePlugin({
  build: ({ options }) => [
    nodeSchema({ type: PAGE_BREAK_TYPE, void: true }, PAGE_BREAK_TYPE),
    provide(domElementSpecFacet, {
      renderer: () =>
        draw({
          attrs: {
            'data-editor-page-break': 'true',
            'data-editor-page-break-after': 'true',
          },
          style: { breakAfter: 'page', pageBreakAfter: 'always' },
          tag: 'div',
        }),
      type: PAGE_BREAK_TYPE,
    }),
    provide(renderStaticFacet, {
      options: options as unknown as Readonly<Record<string, unknown>>,
      render: () =>
        `<div data-editor-page-break="true" data-editor-page-break-after="true" style="${PAGE_BREAK_STYLE}"></div>`,
      type: PAGE_BREAK_TYPE,
    }),
    htmlRule(PAGE_BREAK_TYPE, {
      decode: ({
        element,
        preserve,
      }: {
        element: Pick<Element, 'hasAttribute' | 'textContent'>;
        preserve: (...attrs: string[]) => void;
      }) => {
        if (
          !element.hasAttribute('data-editor-html-page-break') &&
          !element.hasAttribute('data-editor-page-break') &&
          (element.textContent ?? '').trim()
        ) {
          return undefined;
        }
        preserve(
          'data-editor-html-page-break',
          'data-editor-page-break',
          'data-editor-page-break-after',
          'style'
        );
        return createBreak();
      },
      encode: () => ({
        attributes: {
          'data-editor-html-page-break': 'true',
          style: PAGE_BREAK_STYLE,
        },
        tag: 'div',
      }),
      match: [
        { attributes: { 'data-editor-html-page-break': true } },
        { attributes: { 'data-editor-page-break': true } },
        { styles: { breakAfter: /^page$/i }, tag: 'div' },
        { styles: { pageBreakAfter: /^always$/i }, tag: 'div' },
      ],
      priority: 20,
    }),
    docxRule(PAGE_BREAK_TYPE, {
      decode: createBreak,
      encode: () => ({ kind: 'pageBreak' }),
      node: 'pageBreak',
    }),
    ...(options.shortcuts === false
      ? []
      : [
          keymap(PAGE_BREAK_TYPE, {
            insertPageBreak: {
              handler: ({ editor }) => {
                const range = rangeOf(selectionOf(editor));
                if (!range) return false;
                const blk = blockOf(editor, range.focus);
                if (!blk || blk.node.type === 'codeBlock') return false;
                if (editor.state.schema.nodes[blk.node.type]?.void) {
                  return false;
                }
                return pageBreakInsert(editor);
              },
              keys: 'mod+enter',
              priority: 10,
            },
            ...options.shortcuts,
          }),
        ]),
    override(Delete, ({ input, next, tx }) => {
      const range = rangeOf(selectionOf(tx));
      if (!range || !isCollapsed(range)) return next();
      const blk = blockOf(tx, range.focus);
      if (!blk) return next();
      const blocks = topLevelBlocks(tx, blk.root);
      const idx = blocks.findIndex((b) => b.key === blk.key);
      if (idx === -1) return next();

      const atEdge = input.backward
        ? range.focus.pos === blk.start
        : range.focus.pos === blk.end;
      if (!atEdge) return next();

      const neighborIdx = input.backward ? idx - 1 : idx + 1;
      const neighbor = blocks[neighborIdx];
      if (!neighbor || neighbor.node.type !== PAGE_BREAK_TYPE) return next();

      const removedWidth = widthOf(tx.state, neighbor.node);
      removeNode(tx, neighbor.key);
      const nextPos = input.backward
        ? Math.max(0, blk.start - removedWidth)
        : blk.end;
      select(tx, point(nextPos, blk.root));
      return true;
    }),
  ],
  key: PAGE_BREAK_TYPE,
  options: { shortcuts: undefined as false | Shortcuts | undefined },
});
