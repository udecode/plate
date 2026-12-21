import { type ElementNode, isElementNode } from '../../core';
import type { TableRect } from './types';

export const MAX_TABLE_SPAN = 1000;
export const MAX_TABLE_GRID_CELLS = 250_000;

/** Returns the clamped column span of a table cell node. */
export const getColSpan = (cell: Readonly<Record<string, unknown>>): number => {
  const raw = cell.colSpan;
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 1
    ? Math.min(MAX_TABLE_SPAN, raw)
    : 1;
};

/** Returns the clamped row span of a table cell node. */
export const getRowSpan = (cell: Readonly<Record<string, unknown>>): number => {
  const raw = cell.rowSpan;
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 1
    ? Math.min(MAX_TABLE_SPAN, raw)
    : 1;
};

export function isTableRowNode(node: unknown): boolean {
  if (!isElementNode(node)) return false;
  const t = node.type;
  return t === 'tr' || t === 'tableRow' || t === 'table-row';
}

export function isCellElement(node: unknown): node is ElementNode {
  if (!isElementNode(node)) return false;
  const t = node.type;
  return (
    t === 'td' ||
    t === 'th' ||
    t === 'tableCell' ||
    t === 'tableHeader' ||
    t === 'table-cell' ||
    t === 'table-header'
  );
}

function getRowChildElements(row: ElementNode): ElementNode[] {
  const cells: ElementNode[] = [];
  for (const child of row.children) {
    if (isCellElement(child) || isElementNode(child)) {
      cells.push(child);
    }
  }
  return cells;
}

export function getTableRows(table: ElementNode): ElementNode[] {
  const rows: ElementNode[] = [];
  for (const child of table.children) {
    if (!isElementNode(child)) continue;
    if (isTableRowNode(child)) {
      rows.push(child);
    } else if (
      child.type === 'tbody' ||
      child.type === 'thead' ||
      child.type === 'tfoot'
    ) {
      for (const sub of child.children) {
        if (isElementNode(sub) && isTableRowNode(sub)) rows.push(sub);
      }
    }
  }
  return rows;
}

export function isHeaderRowNode(row: unknown): boolean {
  if (!isElementNode(row)) return false;
  const cells = getRowChildElements(row);
  return (
    cells.length > 0 &&
    cells.every(
      (cell) =>
        cell.type === 'th' ||
        cell.type === 'tableHeader' ||
        cell.header === true
    )
  );
}

/** Counts consecutive leading rows whose cells are all table headers. */
export function countTableLeadingHeaderRows(table: ElementNode): number {
  const rows = getTableRows(table);
  let count = 0;
  for (const row of rows) {
    const cells = getRowChildElements(row);
    if (
      cells.length > 0 &&
      cells.every(
        (c) => c.type === 'th' || c.type === 'tableHeader' || c.header === true
      )
    ) {
      count += 1;
    } else {
      break;
    }
  }
  for (let r = 0; r < count; r += 1) {
    const cells = getRowChildElements(rows[r]);
    for (const cell of cells) {
      if (r + getRowSpan(cell) > count) return 0;
    }
  }
  return count;
}

/**
 * Flat Int32Array TableMap mined from donor bed1d70c11.
 * Span-free rectangular tables compile in a single integer pass with zero
 * anchor objects, zero path arrays, and zero Maps.
 */
export class TableMap {
  readonly cellCols: Int32Array;
  readonly cellColSpans: Int32Array;
  readonly cellCount: number;
  readonly cellRows: Int32Array;
  readonly cellRowSpans: Int32Array;
  readonly grid: Int32Array;
  readonly hasSpans: boolean;
  readonly height: number;
  readonly width: number;

  private constructor(params: {
    readonly cellCols: Int32Array;
    readonly cellColSpans: Int32Array;
    readonly cellCount: number;
    readonly cellRows: Int32Array;
    readonly cellRowSpans: Int32Array;
    readonly grid: Int32Array;
    readonly hasSpans: boolean;
    readonly height: number;
    readonly width: number;
  }) {
    this.width = params.width;
    this.height = params.height;
    this.cellCount = params.cellCount;
    this.hasSpans = params.hasSpans;
    this.grid = params.grid;
    this.cellRows = params.cellRows;
    this.cellCols = params.cellCols;
    this.cellRowSpans = params.cellRowSpans;
    this.cellColSpans = params.cellColSpans;
  }

  static get(table: ElementNode): TableMap {
    return TableMap.compute(table);
  }

  static compute(table: ElementNode): TableMap {
    const rows = getTableRows(table);
    const height = rows.length;
    if (height === 0) {
      const empty = new Int32Array(0);
      return new TableMap({
        cellCols: empty,
        cellColSpans: empty,
        cellCount: 0,
        cellRows: empty,
        cellRowSpans: empty,
        grid: empty,
        hasSpans: false,
        height: 0,
        width: 0,
      });
    }

    const maxColsAllowed = Math.max(
      1,
      Math.min(MAX_TABLE_SPAN, Math.floor(MAX_TABLE_GRID_CELLS / height))
    );

    // First pass: check span-free rectangular fast path & count cells
    let hasSpans = false;
    let totalCells = 0;
    let maxRowLen = 0;
    let rectangular = true;
    const rowCellLists: ElementNode[][] = new Array(height);

    for (let r = 0; r < height; r += 1) {
      const cells = getRowChildElements(rows[r]);
      rowCellLists[r] = cells;
      const rowLen = Math.min(cells.length, maxColsAllowed);
      totalCells += rowLen;
      if (r > 0 && cells.length !== rowCellLists[0].length) {
        rectangular = false;
      }
      if (rowLen > maxRowLen) maxRowLen = rowLen;
      for (let c = 0; c < rowLen; c += 1) {
        if (getColSpan(cells[c]) > 1 || getRowSpan(cells[c]) > 1) {
          hasSpans = true;
        }
      }
    }

    // Span-free rectangular fast lane (zero growth reallocations)
    if (!hasSpans && rectangular && rowCellLists[0].length <= maxColsAllowed) {
      const width = rowCellLists[0].length;
      const grid = new Int32Array(height * width);
      const cellRows = new Int32Array(totalCells);
      const cellCols = new Int32Array(totalCells);
      const cellRowSpans = new Int32Array(totalCells).fill(1);
      const cellColSpans = new Int32Array(totalCells).fill(1);
      let ord = 0;
      for (let r = 0; r < height; r += 1) {
        for (let c = 0; c < width; c += 1) {
          grid[r * width + c] = ord;
          cellRows[ord] = r;
          cellCols[ord] = c;
          ord += 1;
        }
      }
      return new TableMap({
        cellCols,
        cellColSpans,
        cellCount: totalCells,
        cellRows,
        cellRowSpans,
        grid,
        hasSpans: false,
        height,
        width,
      });
    }

    // General spanned / ragged path with Int32Array grid (overlap-safe & memory-capped)
    let width = Math.min(maxColsAllowed, Math.max(1, maxRowLen));
    let grid = new Int32Array(height * width).fill(-1);
    const cellRows = new Int32Array(totalCells);
    const cellCols = new Int32Array(totalCells);
    const cellRowSpans = new Int32Array(totalCells);
    const cellColSpans = new Int32Array(totalCells);

    const growWidth = (needed: number) => {
      const nextWidth = Math.min(maxColsAllowed, Math.max(needed, width * 2));
      if (nextWidth <= width) return;
      const nextGrid = new Int32Array(height * nextWidth).fill(-1);
      for (let r = 0; r < height; r += 1) {
        for (let c = 0; c < width; c += 1) {
          nextGrid[r * nextWidth + c] = grid[r * width + c];
        }
      }
      grid = nextGrid;
      width = nextWidth;
    };

    let ord = 0;
    let actualWidth = 0;
    for (let r = 0; r < height; r += 1) {
      let col = 0;
      const cells = rowCellLists[r];
      for (const child of cells) {
        while (col < width && grid[r * width + col] !== -1) col += 1;
        if (col >= maxColsAllowed || ord >= totalCells) break;
        const cs = getColSpan(child);
        const rs = Math.min(height - r, getRowSpan(child));
        const desiredEndCol = Math.min(maxColsAllowed, col + cs);
        if (desiredEndCol > width) growWidth(desiredEndCol);
        // Clamp colSpan so it never overwrites a cell already occupied by an earlier rowSpan
        let clampedEndCol = Math.min(width, desiredEndCol);
        for (let cc = col; cc < clampedEndCol; cc += 1) {
          if (grid[r * width + cc] !== -1) {
            clampedEndCol = cc;
            break;
          }
        }
        if (clampedEndCol <= col) continue;
        const endRow = Math.min(height, r + rs);
        for (let rr = r; rr < endRow; rr += 1) {
          for (let cc = col; cc < clampedEndCol; cc += 1) {
            if (grid[rr * width + cc] === -1) {
              grid[rr * width + cc] = ord;
            }
          }
        }
        cellRows[ord] = r;
        cellCols[ord] = col;
        cellRowSpans[ord] = endRow - r;
        cellColSpans[ord] = clampedEndCol - col;
        if (clampedEndCol > actualWidth) actualWidth = clampedEndCol;
        col = clampedEndCol;
        ord += 1;
      }
    }

    // Compact grid to actualWidth if oversized
    if (actualWidth < width) {
      const compact = new Int32Array(height * actualWidth).fill(-1);
      for (let r = 0; r < height; r += 1) {
        for (let c = 0; c < actualWidth; c += 1) {
          compact[r * actualWidth + c] = grid[r * width + c];
        }
      }
      grid = compact;
      width = actualWidth;
    }

    return new TableMap({
      cellCols: ord < totalCells ? cellCols.subarray(0, ord) : cellCols,
      cellColSpans:
        ord < totalCells ? cellColSpans.subarray(0, ord) : cellColSpans,
      cellCount: ord,
      cellRows: ord < totalCells ? cellRows.subarray(0, ord) : cellRows,
      cellRowSpans:
        ord < totalCells ? cellRowSpans.subarray(0, ord) : cellRowSpans,
      grid,
      hasSpans,
      height,
      width,
    });
  }

  ordinalAt(row: number, col: number): number {
    if (
      !Number.isSafeInteger(row) ||
      !Number.isSafeInteger(col) ||
      row < 0 ||
      col < 0 ||
      row >= this.height ||
      col >= this.width
    ) {
      return -1;
    }
    return this.grid[row * this.width + col];
  }

  cellRectAt(row: number, col: number): TableRect | null {
    const ord = this.ordinalAt(row, col);
    if (ord < 0 || ord >= this.cellCount) return null;
    const startRow = this.cellRows[ord];
    const startCol = this.cellCols[ord];
    return {
      endCol: startCol + this.cellColSpans[ord],
      endRow: startRow + this.cellRowSpans[ord],
      startCol,
      startRow,
    };
  }
}

export function clampDim(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(MAX_TABLE_SPAN, Math.floor(value)));
}

interface TableSchemaLike {
  readonly element?: (type: string) => unknown;
  readonly nodes?: ReadonlyMap<string, unknown> | ReadonlySet<string>;
}

export function resolveSchemaTableTypes(schema?: TableSchemaLike): {
  readonly cellType: 'tableCell' | 'td';
  readonly headerCellType: 'tableCell' | 'th';
  readonly rowType: 'tableRow' | 'tr';
} {
  const has = (type: string): boolean => {
    if (!schema) return false;
    if (typeof schema.element === 'function') {
      return schema.element(type) !== undefined;
    }
    if (
      schema.nodes &&
      typeof (schema.nodes as ReadonlyMap<string, unknown>).has === 'function'
    ) {
      return (schema.nodes as ReadonlyMap<string, unknown>).has(type);
    }
    return false;
  };
  const rowType = has('tableRow') || !has('tr') ? 'tableRow' : 'tr';
  const cellType = has('tableCell') || !has('td') ? 'tableCell' : 'td';
  const headerCellType = has('tableCell') || !has('th') ? 'tableCell' : 'th';
  return { cellType, headerCellType, rowType };
}

export function inferTableRowAndCellTypes(table: ElementNode): {
  readonly cellType: 'tableCell' | 'td';
  readonly rowType: 'tableRow' | 'tr';
} {
  for (const child of table.children) {
    if (!isElementNode(child) || !isTableRowNode(child)) continue;
    if (child.type === 'tableRow') {
      return { cellType: 'tableCell', rowType: 'tableRow' };
    }
    for (const cell of child.children) {
      if (
        isElementNode(cell) &&
        (cell.type === 'tableCell' || cell.type === 'tableHeader')
      ) {
        return { cellType: 'tableCell', rowType: 'tableRow' };
      }
    }
    return { cellType: 'td', rowType: 'tr' };
  }
  return { cellType: 'tableCell', rowType: 'tableRow' };
}

/** Creates a table cell element containing one paragraph with optional text. */
export function createEmptyCell(
  text = '',
  cellType: 'tableCell' | 'td' | 'th' = 'tableCell',
  header?: boolean
): ElementNode {
  return {
    children: [{ children: [{ text }], type: 'paragraph' }],
    ...(header || cellType === 'th' ? { header: true } : {}),
    type: cellType,
  };
}

/** Creates a table row element populated with the given number of empty cells. */
export function createEmptyRow(
  cols: number,
  options?: {
    readonly cellType?: 'tableCell' | 'td' | 'th';
    readonly header?: boolean;
    readonly rowType?: 'tableRow' | 'tr';
  }
): ElementNode {
  const rowType = options?.rowType ?? 'tableRow';
  const cellType =
    options?.cellType ??
    (rowType === 'tr' ? (options?.header ? 'th' : 'td') : 'tableCell');
  return {
    children: Array.from({ length: clampDim(cols, 1) }, () =>
      createEmptyCell('', cellType, options?.header)
    ),
    type: rowType,
  };
}

/** Creates a table element with the requested row and column dimensions. */
export function createTableNode(
  rows = 2,
  cols = 2,
  options?: {
    readonly cellType?: 'tableCell' | 'td';
    readonly header?: boolean;
    readonly headerCellType?: 'tableCell' | 'th';
    readonly rowType?: 'tableRow' | 'tr';
  }
): ElementNode {
  const safeRows = clampDim(rows, 2);
  const safeCols = clampDim(cols, 2);
  const rowType = options?.rowType ?? 'tableRow';
  const cellType = options?.cellType ?? (rowType === 'tr' ? 'td' : 'tableCell');
  const headerCellType =
    options?.headerCellType ?? (rowType === 'tr' ? 'th' : 'tableCell');
  return {
    children: Array.from({ length: safeRows }, (_, r) =>
      createEmptyRow(
        safeCols,
        r === 0 && options?.header
          ? { cellType: headerCellType, header: true, rowType }
          : { cellType, rowType }
      )
    ),
    type: 'table',
  };
}
