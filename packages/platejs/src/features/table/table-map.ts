import { type ElementNode, isElementNode } from '../../core';
import { layRows, spanOf, TableIndex } from '../../kernel/model/table';
import type { TableMapContract } from './contracts';
import type { TableCellElement, TableRowElement } from './types';

const MAX_TABLE_SPAN = 1000;
const MAX_TABLE_GRID_CELLS = 250_000;
const ROW_TYPES = new Set(['tableRow', 'tr', 'table-row']);
const SECTION_TYPES = new Set(['thead', 'tbody', 'tfoot']);
export const CELL_TYPES: readonly string[] = [
  'tableCell',
  'td',
  'th',
  'tableHeader',
  'table-cell',
  'table-header',
];
type Attributes = Readonly<Record<string, unknown>>;
/** Returns the clamped column span of a table cell node. */
export const getColSpan = (cell: Attributes): number => spanOf(cell, 'colspan');
/** Returns the clamped row span of a table cell node. */
export const getRowSpan = (cell: Attributes): number => spanOf(cell, 'rowspan');
const isRowElement = (node: unknown): node is TableRowElement =>
  isElementNode(node) && ROW_TYPES.has(node.type);
export const isCellElement = (node: unknown): node is TableCellElement =>
  isElementNode(node) && CELL_TYPES.includes(node.type);
export const getTableRows = ({ children }: ElementNode): TableRowElement[] =>
  children.flatMap((child) => {
    if (isRowElement(child)) return child;
    const isSection = isElementNode(child) && SECTION_TYPES.has(child.type);
    return isSection ? child.children.filter(isRowElement) : [];
  });
/** Counts consecutive leading rows whose cells are all table headers. */
export function countTableLeadingHeaderRows(table: ElementNode): number {
  let count = 0;
  let reach = 0;
  for (const row of getTableRows(table)) {
    const cells = row.children.filter(isElementNode);
    const isHeader = cells.every(
      ({ header, type }) =>
        header === true || type === 'th' || type === 'tableHeader'
    );
    if (!cells.length || !isHeader) break;
    for (const cell of cells) reach = Math.max(reach, count + getRowSpan(cell));
    count += 1;
  }
  return reach > count ? 0 : count;
}
type Widths = ReadonlyArray<number | null>;
/** Reads normalized column widths stored on a table element, if present. */
export function readStoredTableWidths(table: ElementNode): Widths | null {
  const { colSizes, columnWidths } = table;
  const stored = Array.isArray(columnWidths) ? columnWidths : colSizes;
  return Array.isArray(stored) ? (stored as Widths) : null;
}
/** Reads stored table widths only when every column has a finite positive width. */
export function readPositiveTableWidths(
  table: ElementNode,
  expectedLength?: number
): readonly number[] | null {
  const raw = readStoredTableWidths(table);
  if (!raw || (expectedLength !== undefined && raw.length !== expectedLength)) {
    return null;
  }
  for (const w of raw) {
    if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) return null;
  }
  return raw as readonly number[];
}
const maps = new WeakMap<ElementNode, TableMap>();
/** How many cells a row has, or -1 when it has a span or something else than cells. */
const rowWidths = new WeakMap<ElementNode, number>();
function widthOf(row: ElementNode): number {
  let width = rowWidths.get(row);
  if (width === undefined) {
    const isPlain = row.children.every(
      (cell) =>
        isElementNode(cell) && getColSpan(cell) === 1 && getRowSpan(cell) === 1
    );
    width = isPlain ? row.children.length : -1;
    if (Object.isFrozen(row)) rowWidths.set(row, width);
  }
  return width;
}
/** How many cells each row has when they all have as many and none has a span, or -1. */
function plainWidth(rows: readonly ElementNode[]): number {
  const width = rows.length ? widthOf(rows[0]) : -1;
  return width > 0 && rows.every((row) => widthOf(row) === width) ? width : -1;
}
/** The most columns that a map has for a number of rows. */
function limitOf({ length }: readonly ElementNode[]): number {
  const most = Math.floor(MAX_TABLE_GRID_CELLS / length);
  return Math.max(1, Math.min(MAX_TABLE_SPAN, most));
}
const columns = new WeakMap<ElementNode, number>();
/** How many columns a table has. Without spans, a row tells. */
export function columnsOf(table: ElementNode): number {
  let width = columns.get(table);
  if (width === undefined) {
    const rows = getTableRows(table);
    const limit = limitOf(rows);
    width = plainWidth(rows);
    if (width < 0 || width > limit) ({ width } = layRows(rows, limit));
    if (Object.isFrozen(table)) columns.set(table, width);
  }
  return width;
}
/** The last map of a table without spans. Every other one of its size has the same. */
let plain: TableMap | undefined;
/**
 * Flat `Int32Array` topology map of a table element. Each cell has an ordinal, its place in document order. A change of
 * text keeps the map of a table without spans.
 */
export class TableMap extends TableIndex implements TableMapContract {
  static get(table: ElementNode): TableMap {
    const known = maps.get(table);
    if (known) return known;
    const rows = getTableRows(table);
    const width = plainWidth(rows);
    const isPlain = width > 0;
    const isSame = plain?.height === rows.length && plain.width === width;
    const map =
      isPlain && isSame && plain ? plain : new TableMap(rows, limitOf(rows));
    if (isPlain) plain = map;
    if (Object.isFrozen(table)) maps.set(table, map);
    return map;
  }
}
type CellType = 'tableCell' | 'td' | 'th';
/** The names of the nodes in a new table, and whether its first row is a header. */
type NewTable = Readonly<{
  cellType?: CellType;
  header?: boolean;
  headerCellType?: CellType;
  rowType?: 'tableRow' | 'tr';
}>;
const repeat = <T>(size: number, make: (i: number) => T): T[] => {
  const length = Math.min(MAX_TABLE_SPAN, Math.max(1, Math.floor(size) || 1));
  return Array.from({ length }, (_, i) => make(i));
};
/** Creates a table cell element containing one paragraph with optional text. */
export const createEmptyCell = (
  text = '',
  type: CellType = 'tableCell',
  header?: boolean
): ElementNode => ({
  children: [{ children: [{ text }], type: 'paragraph' }],
  ...((header || type === 'th') && { header: true }),
  type,
});
/** Creates a table row element populated with the given number of empty cells. */
export function createEmptyRow(
  cols: number,
  { cellType, header, rowType: type = 'tableRow' }: NewTable = {}
): ElementNode {
  const old = header ? 'th' : 'td';
  const own = cellType ?? (type === 'tr' ? old : 'tableCell');
  return {
    children: repeat(cols, () => createEmptyCell('', own, header)),
    type,
  };
}
/** Creates a table element with the requested row and column dimensions. */
export const createTableNode = (
  rows = 2,
  cols = 2,
  { cellType, header, headerCellType, rowType }: NewTable = {}
): ElementNode => ({
  children: repeat(rows, (row) =>
    createEmptyRow(
      cols,
      header && !row
        ? { cellType: headerCellType, header, rowType }
        : { cellType, rowType }
    )
  ),
  type: 'table',
});

/** The direction that a handle, a menu or a drag of a table works in. */
export type TableAxis = 'column' | 'row';

/** Rows or columns that merged cells hold together, from `start` up to `end`. */
export type TableBand = Readonly<{
  axis: TableAxis;
  end: number;
  start: number;
}>;

/** The smallest band around an index that no merged cell sticks out of. */
export function bandAt(
  map: TableMap,
  axis: TableAxis,
  index: number
): TableBand {
  if (axis === 'row') {
    const rect = map.expandRect(index, 0, index + 1, map.width);
    return { axis, end: rect.endRow, start: rect.startRow };
  }
  const rect = map.expandRect(0, index, map.height, index + 1);
  return { axis, end: rect.endCol, start: rect.startCol };
}

/** The line where a band lands for an index under the pointer, past merged cells. Null over the band itself. */
export function cutFor(
  map: TableMap,
  { axis, end, start }: TableBand,
  over: number
): number | null {
  if (over >= start && over < end) return null;
  const target = bandAt(map, axis, over);
  return over < start ? target.start : target.end;
}
