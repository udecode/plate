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
  keymap,
  nodeSchema,
  override,
  point,
  provide,
  rangeOf,
  removeNode,
  renderStaticFacet,
  select,
  selectionOf,
  setProps,
  type Shortcuts,
  span,
  split,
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

const isVoid = (tx: Transaction, { node }: Block): boolean =>
  !!tx.state.schema.nodes[node.type]?.void;

/** The top block at an index of a root. */
function topBlock(tx: Transaction, index: number, root?: string): Block | null {
  const { doc } = tx.state;
  const at = index < 0 ? null : doc.point([index], 0, root);
  if (!at || at.pos >= doc.size(root)) return null;
  const [first] = doc.nodes(span(at.pos, at.pos + 1, root));
  return first ? elementOf(tx, first[0]) : null;
}

/** The index of a top block in its root, or -1 for a block inside of another one. */
const indexOf = (tx: Transaction, { at, root }: Block): number => {
  const path = tx.state.doc.path(point(at, root))?.path;
  return path?.length === 1 ? path[0] : -1;
};

/** Where a page break goes: after selected blocks, or where the caret is, which splits its block when it has to. */
function placeAtSelection(
  tx: Transaction
): Readonly<{ index: number; root?: string | undefined }> | null {
  const selection = selectionOf(tx);
  if (selection?.kind === 'node') {
    const last = selection.keys.at(-1);
    const block = last ? elementOf(tx, last) : null;
    const index = block ? indexOf(tx, block) : -1;
    return index < 0 ? null : { index: index + 1, root: block?.root };
  }
  const held = rangeOf(selection);
  if (held && !isCollapsed(held)) deleteRange(tx, held);
  const focus = rangeOf(selectionOf(tx))?.focus;
  const [top, inner] = focus ? chainAt(tx, focus) : [];
  if (!focus || !top) return null;
  const { root } = top;
  const index = indexOf(tx, top);
  if (!inner && !isVoid(tx, top)) {
    if (focus.pos <= top.start) return { index, root };
    if (focus.pos < top.end) {
      split(tx);
      const head = topBlock(tx, index, root);
      const tail = topBlock(tx, index + 1, root);
      if (head && tail && top.node.pageBreakAfter === true) {
        setProps(tx, head.key, { pageBreakAfter: null });
        setProps(tx, tail.key, { pageBreakAfter: true });
      }
      if (tail && top.node.pageBreakBefore === true) {
        setProps(tx, tail.key, { pageBreakBefore: null });
      }
    }
  }
  return { index: index + 1, root };
}

function insertPageBreakTx(
  tx: Transaction,
  {
    atIndex,
    root: name,
    select: isSelected = true,
  }: PageBreakInsertOptions = {}
): boolean {
  if (!tx.state.schema.nodes[PAGE_BREAK_TYPE]) return false;
  const held = rangeOf(selectionOf(tx));
  const place =
    atIndex === undefined
      ? placeAtSelection(tx)
      : {
          index: atIndex,
          root: normRoot(name ?? (held ? selectionRoot(held) : undefined)),
        };
  if (!place) return false;
  const { index, root } = place;
  const next = topBlock(tx, index, root);
  const prior = topBlock(tx, index - 1, root);
  if (next) insertBlocks(tx, [createBreak()], next.key, 'before');
  else if (prior) insertBlocks(tx, [createBreak()], prior.key, 'after');
  else if (index) return false;
  else insertBlocks(tx, [createBreak(), emptyPara()], point(0, root));
  const added = topBlock(tx, index, root);
  // A caret has to have a place after the break.
  if (added && (!next || isVoid(tx, next)) && (prior || next)) {
    insertBlocks(tx, [emptyPara()], added.key, 'after');
  }
  const after = topBlock(tx, index + 1, root);
  if (isSelected && after) select(tx, point(after.start, root));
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
    override(Delete, ({ input: { backward }, next, tx }) => {
      const range = rangeOf(selectionOf(tx));
      const block =
        range && isCollapsed(range) ? blockOf(tx, range.focus) : null;
      if (!block) return next();
      const edge = backward ? block.start : block.end;
      const index = range?.focus.pos === edge ? indexOf(tx, block) : -1;
      const beside =
        index < 0
          ? null
          : topBlock(tx, index + (backward ? -1 : 1), block.root);
      if (beside?.node.type !== PAGE_BREAK_TYPE) return next();
      const width = backward ? widthOf(tx.state, beside.node) : 0;
      removeNode(tx, beside.key);
      select(tx, point(edge - width, block.root));
      return true;
    }),
  ],
  key: PAGE_BREAK_TYPE,
  options: { shortcuts: undefined as false | Shortcuts | undefined },
});
