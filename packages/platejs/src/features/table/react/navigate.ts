import {
  openTableGrid,
  tableCell,
  tableClearCells,
  tableInsertRow,
  type TableSelection,
  tableSerialize,
} from '..';
import {
  blockOf,
  blocksIn,
  chainAt,
  copySlice,
  type Editor,
  elementOf,
  ends,
  firstBlock,
  isCollapsed,
  lastBlock,
  type NodeKey,
  point,
  type Point,
  rangeOf,
  select,
  type Selection,
  selectionOf,
  span,
} from '../../../core';
import {
  isComposingKeyEvent,
  type Mounted,
  mountedOf,
  resolveDOMNode,
  writeDataTransferFragment,
} from '../../../dom';
import {
  findSlot,
  resolveCellBlock,
  resolveTableBlock,
  slotsIn,
} from '../queries';
import {
  caretPointForKey,
  isPaneFixed,
  preserveTableEditorFocus,
  readActiveTableSelection,
} from './dom-utils';

export const ARROWS = {
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  ArrowUp: [-1, 0],
} as const;

/** The cells of a table in reading order. */
export const cellsOf = (editor: Editor, tableKey: NodeKey) => {
  const grid = openTableGrid(editor, tableKey);
  return grid ? slotsIn(grid) : [];
};

/** Selects the cells between two others, outside of history. */
export function selectCells(
  editor: Editor,
  table: NodeKey,
  anchor: NodeKey | undefined,
  focus: NodeKey | undefined,
  root?: string
): boolean {
  if (!anchor || !focus) return false;
  editor.update((tx) => select(tx, { anchor, focus, kind: 'grid', table }), {
    save: false,
    tags: ['table:selection'],
  });
  preserveTableEditorFocus(mountedOf(editor, { root }));
  return true;
}

const selectTable = (editor: Editor, key: NodeKey, root?: string) => {
  const cells = cellsOf(editor, key);
  return selectCells(editor, key, cells[0]?.key, cells.at(-1)?.key, root);
};

/** Whether a selection names the table as one block, which the editor handles like any other. */
const isWholeTable = (
  selection: Selection,
  { tableKey }: TableSelection
): boolean => selection.kind === 'node' && selection.keys.includes(tableKey);

/** Grows from the text of a cell to the cell, the table, the table around that, and the document. */
export function selectAllInTable(editor: Editor): boolean {
  const selection = selectionOf(editor);
  const range = selection?.kind === 'text' && rangeOf(selection);
  if (range) {
    const fromCell = resolveCellBlock(editor, {
      anchor: range.anchor,
      focus: range.anchor,
    });
    const fromTable = fromCell && resolveTableBlock(editor, fromCell.key);
    const toCell = resolveCellBlock(editor, {
      anchor: range.focus,
      focus: range.focus,
    });
    if (!fromCell || !fromTable) return false;
    const start = caretPointForKey(editor, fromCell.key);
    const end = caretPointForKey(editor, fromCell.key, true);
    const own = ends(range);
    if (
      !start ||
      !end ||
      fromCell.key !== toCell?.key ||
      (own.from <= start.pos && own.to >= end.pos)
    ) {
      return selectTable(editor, fromTable.key, fromTable.root);
    }
    editor.update((tx) => select(tx, { anchor: start, focus: end }));
    return true;
  }
  const view = readActiveTableSelection(editor);
  const table = view && elementOf(editor, view.tableKey);
  if (!table) return false;
  if (view.cells.length < cellsOf(editor, table.key).length) {
    return selectTable(editor, table.key, table.root);
  }
  const outer = chainAt(editor, point(table.at, table.root)).findLast(
    ({ node }) => node.type === 'table'
  );
  if (outer) return selectTable(editor, outer.key, outer.root);
  const first = firstBlock(editor, table.root);
  const last = lastBlock(editor, table.root);
  if (!first || !last) return false;
  const anchor = point(first.start, first.root);
  const focus = point(last.end, last.root);
  editor.update((tx) => select(tx, { anchor, focus }));
  return true;
}

/** Moves the far corner of the selected cells. One cell becomes a selection when the caret is at its edge. */
export function extendCellSelection(
  editor: Editor,
  arrow: keyof typeof ARROWS
): boolean {
  const selection = selectionOf(editor);
  const view = readActiveTableSelection(editor);
  if (!selection || !view || isWholeTable(selection, view)) return false;
  const grid = openTableGrid(editor, view.tableKey);
  const focus = grid && findSlot(grid, view.focus);
  if (!focus) return false;
  const [down, across] = ARROWS[arrow];
  const next = grid.cell(
    down > 0 ? focus.row + focus.rowSpan : focus.row + down,
    across > 0 ? focus.col + focus.colSpan : focus.col + across
  );
  if (selection.kind === 'text' && view.cells.length === 1) {
    const edge = caretPointForKey(editor, focus.key, down + across > 0);
    if (!next || edge?.pos !== selection.range.focus.pos) return false;
  }
  if (next) {
    selectCells(editor, view.tableKey, view.anchor, next.key, view.root);
  }
  return true;
}

/**
 * Where the caret is from the left, when it is on the first or last line of its cell. Null on another line, where the
 * browser moves it.
 */
function leavingX(
  editor: Editor,
  cellKey: NodeKey,
  isUp: boolean,
  focus: Point
): number | null | undefined {
  const edge = caretPointForKey(editor, cellKey, !isUp);
  const block = blockOf(editor, focus);
  if (!edge || !block || blockOf(editor, edge)?.key !== block.key) return null;
  const view = mountedOf(editor, { root: focus.root })?.view;
  const rectsOf = (from: number, to: number) =>
    [...(view?.rects(span(from, to, focus.root)) ?? [])].filter(
      ({ height }) => height > 0
    );
  const caret = rectsOf(focus.pos, focus.pos).at(-1);
  const lines = rectsOf(block.start, block.end);
  if (!caret || !lines.length) return focus.pos === edge.pos ? undefined : null;
  const isOnEdge = isUp
    ? caret.top <= Math.min(...lines.map(({ top }) => top)) + 1
    : caret.bottom >= Math.max(...lines.map(({ bottom }) => bottom)) - 1;
  return isOnEdge ? caret.left : null;
}

/** Runs a key that means something in a table. Undefined leaves it to the editor. */
export function navigateTable(
  editor: Editor,
  event: Partial<KeyboardEvent>,
  key: string
): boolean | undefined {
  const selection = selectionOf(editor);
  const view = readActiveTableSelection(editor);
  if (!selection || !view?.cells.length || isWholeTable(selection, view)) {
    return undefined;
  }
  const { anchor, cells, focus, root, tableKey } = view;
  const isPick = selection.kind === 'grid' || selection.kind === 'node';
  const moveTo = (at: Point | null) => {
    if (!at) return false;
    editor.update((tx) => select(tx, at), { save: false });
    mountedOf(editor, { root })?.view.flush();
    return true;
  };
  const move = (target: NodeKey, end = false) =>
    moveTo(caretPointForKey(editor, target, end));

  if (isComposingKeyEvent(event)) {
    if (isPick || cells.length > 1) move(focus, true);
    return false;
  }
  if (key === 'Tab') {
    const slots = cellsOf(editor, tableKey);
    const index = slots.findIndex((slot) => slot.key === anchor);
    if (index === -1) return undefined;
    const next = slots[index + (event.shiftKey ? -1 : 1)];
    if (next) return move(next.key, event.shiftKey);
    if (event.shiftKey) return move(anchor);
    return tableInsertRow(editor, { at: anchor, select: true }) || true;
  }
  if (isPick) {
    if (key === 'Enter') return move(anchor, true);
    if (key === 'Escape') return move(focus, true);
    if (key === 'ArrowLeft') return move(cells[0][1]);
    if (key === 'ArrowRight') return move(cells.at(-1)?.[1] ?? focus, true);
  }
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return undefined;

  const isUp = key === 'ArrowUp';
  let x: number | null | undefined;
  if (!isPick) {
    if (selection.kind !== 'text' || !isCollapsed(selection.range)) {
      return undefined;
    }
    x = leavingX(editor, anchor, isUp, selection.range.focus);
    if (x === null) return undefined;
  }
  const cell = tableCell(editor, anchor);
  const grid = openTableGrid(editor, tableKey);
  if (!cell || !grid) return undefined;
  const row = isUp ? cell.row - 1 : cell.row + cell.rowSpan;
  const table = elementOf(editor, tableKey);
  if (table && (row < 0 || row >= grid.rows)) {
    const size = editor.state.doc.size(root);
    const outside = isUp
      ? blocksIn(editor, span(0, table.at, root)).at(-1)
      : blocksIn(editor, span(table.end + 1, size, root))[0];
    return outside
      ? moveTo(point(isUp ? outside.end : outside.start, root))
      : isPick && move(anchor, !isUp);
  }
  // From a merged cell, the caret goes to the cell under it and not to the first one.
  const under =
    cell.colSpan > 1 &&
    typeof x === 'number' &&
    slotsIn(grid, { maxRow: row, minRow: row }).find((slot) => {
      const box = resolveDOMNode(editor, slot.key)?.getBoundingClientRect();
      return box && box.left <= x && box.right >= x;
    });
  const target = under || grid.cell(row, cell.col);
  return target ? move(target.key, isUp && isPick) : undefined;
}

/** Puts the selected cells on the clipboard, as content of the editor and as tab-separated text. */
export function writeSelectedCells({
  editor,
  event,
  mounted,
}: Readonly<{
  editor: Editor;
  event: ClipboardEvent;
  mounted: Mounted;
}>): boolean | undefined {
  const { clipboardData, defaultPrevented, type } = event;
  const selection = selectionOf(editor);
  const view = readActiveTableSelection(editor);
  const cells = new Set(view?.cells.map(([, key]) => key));
  if (
    defaultPrevented ||
    !clipboardData ||
    !view ||
    selection?.kind === 'text' ||
    (selection?.kind === 'node' &&
      !selection.keys.every((key) => cells.has(key)))
  ) {
    return undefined;
  }
  const isCut = type === 'cut';
  if (!view.rectangular || (isCut && isPaneFixed(mounted))) return true;
  // All cells together take the table with its widths and style, and one cell gives its content.
  const isAll = cells.size === cellsOf(editor, view.tableKey).length;
  const at = cells.size === 1 ? { at: view.anchor } : {};
  const block = elementOf(editor, isAll ? view.tableKey : view.anchor);
  const edge = Number(isAll);
  const range =
    block && (isAll || at.at)
      ? span(block.start - edge, block.end + edge, block.root)
      : undefined;
  writeDataTransferFragment(
    editor,
    clipboardData,
    copySlice(editor, range),
    isCut ? 'cut' : 'copy'
  );
  const text = tableSerialize(editor, { ...at, format: 'tsv' });
  clipboardData.setData('text/plain', text ?? '');
  if (isCut) tableClearCells(editor);
  return true;
}
