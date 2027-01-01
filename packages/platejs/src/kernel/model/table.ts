// The geometry of tables: where the cells of a grid are, and the same for rows that are in no document.
import { gridOf } from '../engine/model/rectangular';
import { spanOf } from '../engine/model/shape';
import { treeOf } from '../engine/model/tree';
import type { Grid, NodeJSON, NodeKey } from './types';

export { spanOf };

/** Grid coordinates and node key describing a single resolved table cell slot. */
export interface TableCellSlot {
  readonly col: number;
  readonly colSpan: number;
  readonly key: NodeKey;
  readonly row: number;
  readonly rowSpan: number;
}
/** Minimum and maximum grid coordinates of some cells. */
export type TableSelectionBounds = Readonly<
  Record<'maxCol' | 'maxRow' | 'minCol' | 'minRow', number>
>;

export function slotOf(cell: ReturnType<Grid['cell']>): TableCellSlot | null {
  if (!cell) return null;
  const { colSpan, column: col, key, row, rowSpan } = cell;
  return { col, colSpan, key, row, rowSpan };
}
export const findSlot = (grid: Grid, key: NodeKey): TableCellSlot | null =>
  slotOf(grid.find(key));
export const isMerged = ({ colSpan, rowSpan }: TableCellSlot): boolean =>
  colSpan > 1 || rowSpan > 1;

/** The cells in some rows and columns, or in all of them, in document order. */
export function slotsIn(
  grid: Grid,
  {
    maxCol = grid.columns - 1,
    maxRow = grid.rows - 1,
    minCol = 0,
    minRow = 0,
  }: Partial<TableSelectionBounds> = {}
): TableCellSlot[] {
  const slots: TableCellSlot[] = [];
  const left = Math.max(0, minCol);
  const top = Math.max(0, minRow);
  for (let row = top; row <= Math.min(maxRow, grid.rows - 1); row += 1) {
    for (let col = left; col <= Math.min(maxCol, grid.columns - 1); col += 1) {
      const slot = slotOf(grid.cell(row, col));
      // A cell takes several places and counts at the first.
      const isFirst =
        slot &&
        row === Math.max(slot.row, top) &&
        col === Math.max(slot.col, left);
      if (isFirst) slots.push(slot);
    }
  }
  return slots;
}
/** The cells that start in a row, in all columns or in some. */
export const slotsOfRow = (
  grid: Grid,
  row: number,
  columns?: Partial<TableSelectionBounds>
): TableCellSlot[] =>
  slotsIn(grid, { ...columns, maxRow: row, minRow: row }).filter(
    (slot) => slot.row === row
  );
/** The cells on both sides of the line before a row or a column. */
export const slotsAcross = (
  grid: Grid,
  axis: 'column' | 'row',
  line: number
): TableCellSlot[] =>
  grid.isPlain
    ? []
    : slotsIn(grid).filter(({ col, colSpan, row, rowSpan }) =>
        axis === 'row'
          ? row < line && row + rowSpan > line
          : col < line && col + colSpan > line
      );
/** The numbers from one to another, with both of them. */
export const range = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
export const boundsOf = (
  slots: readonly TableCellSlot[],
  from = { maxCol: -1, maxRow: -1, minCol: Infinity, minRow: Infinity }
): TableSelectionBounds =>
  slots.reduce(
    (bounds, { col, colSpan, row, rowSpan }) => ({
      maxCol: Math.max(bounds.maxCol, col + colSpan - 1),
      maxRow: Math.max(bounds.maxRow, row + rowSpan - 1),
      minCol: Math.min(bounds.minCol, col),
      minRow: Math.min(bounds.minRow, row),
    }),
    from
  );
/** Cells that reach to every side of a grid, with its first and its last one at the ends. */
export function outline(grid: Grid): TableCellSlot[] {
  if (!grid.isPlain) return slotsIn(grid);
  const { columns, rows } = grid;
  return [grid.cell(0, 0), grid.cell(rows - 1, columns - 1)].flatMap(
    (cell) => slotOf(cell) ?? []
  );
}
/** Grows bounds until no cell reaches over their border. */
export function growBounds(
  grid: Grid,
  bounds: TableSelectionBounds
): TableSelectionBounds {
  if (grid.isPlain) return bounds;
  const next = boundsOf(slotsIn(grid, bounds), bounds);
  const sizeOf = (b: TableSelectionBounds) =>
    b.maxRow - b.minRow + b.maxCol - b.minCol;
  return sizeOf(next) > sizeOf(bounds) ? growBounds(grid, next) : bounds;
}

/** Where a cell starts, and the first row and column after it. */
export type TableRect = Readonly<
  Record<'endCol' | 'endRow' | 'startCol' | 'startRow', number>
>;
type Rows = ReadonlyArray<
  Readonly<{ children: readonly NodeJSON[]; type: string }>
>;
/** Lays out rows that are in no document, with no more columns than the limit. */
export const layRows = (rows: Rows, limit: number) =>
  // The layout measures what it reads, and the content of a cell has no say in it.
  gridOf(
    treeOf(
      rows.map(({ children, type }) => ({
        children: children.flatMap((cell) =>
          cell.type === undefined
            ? []
            : {
                children: [],
                colSpan: spanOf(cell, 'colspan'),
                rowSpan: spanOf(cell, 'rowspan'),
                type: cell.type,
              }
        ),
        type,
      }))
    ),
    0,
    limit
  );
/** Where the cells of detached rows are, in flat arrays. Each cell has an ordinal, its place in document order. */
export class TableIndex {
  readonly cellCols: Int32Array;
  readonly cellColSpans: Int32Array;
  readonly cellCount: number;
  readonly cellRows: Int32Array;
  readonly cellRowSpans: Int32Array;
  readonly grid: Int32Array;
  readonly hasSpans: boolean;
  readonly height: number;
  readonly width: number;

  constructor(rows: Rows, limit: number) {
    const { rows: laidOut, width } = layRows(rows, limit);
    const cells = laidOut.flatMap((row) => row.cells);
    this.cellCols = Int32Array.from(cells, (cell) => cell.column);
    this.cellColSpans = Int32Array.from(cells, (cell) => cell.width);
    this.cellCount = cells.length;
    this.cellRows = Int32Array.from(cells, (cell) => cell.row);
    this.cellRowSpans = Int32Array.from(cells, (cell) => cell.height);
    this.grid = new Int32Array(rows.length * width).fill(-1);
    // A span counts as the cell names it, also when the last row cuts it off.
    this.hasSpans = rows.some(({ children }) =>
      children.some(
        (cell) =>
          cell.type !== undefined &&
          (spanOf(cell, 'colspan') > 1 || spanOf(cell, 'rowspan') > 1)
      )
    );
    this.height = rows.length;
    this.width = width;
    for (const [ord, cell] of cells.entries()) {
      for (let { row } = cell; row < cell.row + cell.height; row += 1) {
        const from = row * width + cell.column;
        this.grid.fill(ord, from, from + cell.width);
      }
    }
  }

  /** The ordinal of the cell at a place, or -1. */
  ordinalAt(row: number, col: number): number {
    const isInside = col >= 0 && col < this.width;
    return isInside ? (this.grid[row * this.width + col] ?? -1) : -1;
  }
  /** The place of the cell at some coordinates, or null. */
  cellRectAt(row: number, col: number): TableRect | null {
    const ord = this.ordinalAt(row, col);
    if (ord < 0) return null;
    const startCol = this.cellCols[ord] ?? 0;
    const startRow = this.cellRows[ord] ?? 0;
    const endCol = startCol + (this.cellColSpans[ord] ?? 1);
    const endRow = startRow + (this.cellRowSpans[ord] ?? 1);
    return { endCol, endRow, startCol, startRow };
  }
  /** Expands a half-open rectangle until no spanned cell crosses its border. */
  expandRect(
    startRow: number,
    startCol: number,
    endRow: number,
    endCol: number
  ): TableRect {
    let r0 = Math.max(0, Math.min(startRow, this.height));
    let r1 = Math.max(r0, Math.min(endRow, this.height));
    let c0 = Math.max(0, Math.min(startCol, this.width));
    let c1 = Math.max(c0, Math.min(endCol, this.width));
    if (!this.hasSpans) {
      return { endCol: c1, endRow: r1, startCol: c0, startRow: r0 };
    }
    const { cellCols, cellColSpans, cellCount, cellRows, cellRowSpans } = this;
    for (let grown = true; grown;) {
      grown = false;
      for (let ord = 0; ord < cellCount; ord += 1) {
        const cr0 = cellRows[ord] ?? 0;
        const cr1 = cr0 + (cellRowSpans[ord] ?? 1);
        const cc0 = cellCols[ord] ?? 0;
        const cc1 = cc0 + (cellColSpans[ord] ?? 1);
        if (cr0 >= r1 || cr1 <= r0 || cc0 >= c1 || cc1 <= c0) continue;
        if (cr0 < r0) {
          r0 = cr0;
          grown = true;
        }
        if (cr1 > r1) {
          r1 = cr1;
          grown = true;
        }
        if (cc0 < c0) {
          c0 = cc0;
          grown = true;
        }
        if (cc1 > c1) {
          c1 = cc1;
          grown = true;
        }
      }
    }
    return { endCol: c1, endRow: r1, startCol: c0, startRow: r0 };
  }
}
