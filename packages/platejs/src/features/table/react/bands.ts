import {
  countTableLeadingHeaderRows,
  openTableGrid,
  tableCanSortColumn,
  tableHeader,
  tableInsertColumn,
  tableInsertRow,
  tableLockState,
  TableMap,
  type TableSortDirection,
} from '..';
import {
  type Editor,
  elementOf,
  type Json,
  move,
  type NodeKey,
  point,
  replace,
  setProps,
  textOf,
  type Transaction,
} from '../../../core';
import { findSlot, slotsOfRow } from '../queries';
import {
  cutFor,
  readStoredTableWidths,
  type TableAxis,
  type TableBand,
} from '../table-map';
import { tableBlockOf } from './dom-utils';

/** Moves whole rows or columns to a line between two others. Columns take their widths along. */
export function moveTableBand(
  tx: Transaction,
  tableKey: NodeKey,
  { axis, end, start }: TableBand,
  cut: number
): void {
  const count = end - start;
  const isForward = cut > start;
  const table = tableBlockOf(tx, tableKey);
  const grid = openTableGrid(tx, tableKey);
  if (!table || !grid) return;
  if (axis === 'row') {
    grid.plan(axis, 'move', start, count, cut).apply(tx);
    return;
  }
  // The plan refuses columns that pass only cells merged from above in some row, so each row moves its own cells.
  const ownCells = (row: number, from: number, to: number) =>
    slotsOfRow(grid, row, { maxCol: to - 1, minCol: from });
  const moves = table.node.children.flatMap((_, row) => {
    const cells = ownCells(row, start, end);
    const passed = isForward
      ? ownCells(row, end, cut).at(-1)
      : ownCells(row, cut, start)[0];
    if (isForward) cells.reverse();
    return passed ? cells.map(({ key }) => [key, passed.key] as const) : [];
  });
  for (const [key, passed] of moves) {
    const { at, end: last } =
      elementOf(tx, passed) ?? tx.refuse('missing-node');
    move(tx, key, point(isForward ? last + 1 : at, table.root));
  }
  const widths = readStoredTableWidths(table.node);
  if (!widths) return;
  const next = [...widths];
  const moved = next.splice(start, count);
  next.splice(isForward ? cut - count : cut, 0, ...moved);
  const patch = Array.isArray(table.node.colSizes)
    ? { colSizes: next, columnWidths: next }
    : { columnWidths: next };
  setProps(tx, tableKey, patch as Readonly<Record<string, Json>>);
}

/** Adds rows or columns at the end in one undo step, and puts the caret in the last one. */
export function extendTable(
  editor: Editor,
  tableKey: NodeKey,
  axis: TableAxis,
  count: number
): void {
  const grid = openTableGrid(editor, tableKey);
  if (!grid) return;
  const isRow = axis === 'row';
  const insert = isRow ? tableInsertRow : tableInsertColumn;
  const last = (isRow ? grid.rows : grid.columns) + count - 1;
  editor.update(
    (tx) => {
      for (let index = last - count + 1; index <= last; index += 1) {
        insert(tx, { at: tableKey, index, select: index === last });
      }
    },
    { merge: false }
  );
}

const NUMBER =
  /^([$€£¥]?)\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%|ms|s|kb|mb|gb|tb|px|x)?$/i;
const collator =
  /*#__PURE__*/
  new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Sorts the rows below the header. Empty cells go last, and numbers sort by value while all share one unit. */
export function sortTableRows(
  editor: Editor,
  tableKey: NodeKey,
  column: number,
  direction: TableSortDirection
): void {
  const table = tableBlockOf(editor, tableKey)?.node;
  const grid = openTableGrid(editor, tableKey);
  if (!table || !grid) return;
  const first = countTableLeadingHeaderRows(table);
  const rows = table.children.slice(first).map((row, i) => {
    const cell = grid.cell(first + i, column);
    const text = cell ? textOf(editor, cell.key).trim() : '';
    const [, prefix = '', digits, suffix = ''] = NUMBER.exec(text) ?? [];
    const unit = digits && `${prefix}${suffix}`.toLowerCase();
    return { row, text, unit, value: Number(digits?.replaceAll(',', '')) };
  });
  const filled = rows.filter(({ text }) => text);
  const isNumeric = filled.every(
    ({ unit }) => unit !== undefined && unit === filled[0].unit
  );
  const sign = direction === 'desc' ? -1 : 1;
  const sorted = filled.toSorted(
    (a, b) =>
      sign * (isNumeric ? a.value - b.value : collator.compare(a.text, b.text))
  );
  sorted.push(...rows.filter(({ text }) => !text));
  if (sorted.every((entry, i) => entry === rows[i])) return;
  const nodes = sorted.map(({ row }) => row);
  editor.update((tx) => {
    const live = elementOf(tx, tableKey);
    if (!live) return;
    const startOf = (row: number) => {
      const slot = grid.cell(row, 0);
      const cell = slot && elementOf(tx, slot.key);
      return cell ? cell.at - 1 : live.end;
    };
    replace(tx, startOf(first), startOf(grid.rows), live.root, nodes);
  });
}

/** What the menu of a band shows, and the lines that the band can move to. */
export type TableBandMenu = NonNullable<ReturnType<typeof readBandMenu>>;

/** Reads the menu of a band. An open one names a `cell` of its band, and follows it while others change the table. */
export function readBandMenu(
  editor: Editor,
  tableKey: NodeKey,
  { axis, cell, ...last }: TableBand & Readonly<{ cell?: NodeKey }>
) {
  const table = tableBlockOf(editor, tableKey)?.node;
  const grid = openTableGrid(editor, tableKey);
  const slot = cell && grid && findSlot(grid, cell);
  if (!table || !grid || (cell && !slot)) return null;
  const isRow = axis === 'row';
  const map = TableMap.get(table);
  const size = isRow ? map.height : map.width;
  const start = slot ? slot[isRow ? 'row' : 'col'] : last.start;
  const end = Math.min(start + last.end - last.start, size);
  const band = { axis, end, start };
  const lineAt = (over: number) => {
    const cut = over >= 0 && over < size ? cutFor(map, band, over) : null;
    return cut !== null &&
      editor.can((tx) => moveTableBand(tx, tableKey, band, cut))
      ? cut
      : null;
  };
  const at = { at: tableKey, [isRow ? 'rowIndex' : 'colIndex']: start };
  return {
    ...band,
    canDelete: end - start < size,
    canSort:
      !isRow &&
      end - start === 1 &&
      tableCanSortColumn(editor, at) &&
      !tableLockState(editor, { at: tableKey }).sortLocked,
    cell: (isRow ? grid.cell(start, 0) : grid.cell(0, start))?.key,
    isHeader: tableHeader(editor, { ...at, scope: axis }) === true,
    isPinned: table.stickyHeader === true,
    next: lineAt(end),
    previous: lineAt(start - 1),
    /** The cells of the band, to select them. */
    range: isRow
      ? { at: tableKey, endRow: end - 1, startRow: start }
      : { at: tableKey, endCol: end - 1, startCol: start },
  };
}
