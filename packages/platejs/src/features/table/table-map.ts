import {
  type Block,
  type ElementNode,
  isElementNode,
  chainAt,
  type Doc,
  elementOf,
  findAbove,
  type NodeJSON,
  type NodeKey,
  type Point,
  point,
  rangeOf,
  type Reader,
  replace,
  span,
  type Span,
  stateOf,
  type Transaction,
} from '../../core';
import { type Grid, readGrid } from '../../kernel/model';
import type {
  TableCellElement,
  TableElement,
  TableRect,
  TableRowElement,
} from './types';

const MAX_TABLE_SPAN = 1000;
const MAX_TABLE_GRID_CELLS = 250_000;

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

export const isTableRowNode = (node: unknown): node is TableRowElement =>
  isElementNode(node) &&
  (node.type === 'tr' || node.type === 'tableRow' || node.type === 'table-row');

export const isCellElement = (node: unknown): node is TableCellElement =>
  isElementNode(node) &&
  (node.type === 'td' ||
    node.type === 'th' ||
    node.type === 'tableCell' ||
    node.type === 'tableHeader' ||
    node.type === 'table-cell' ||
    node.type === 'table-header');

function forEachTableRow(
  table: ElementNode,
  visit: (row: ElementNode) => boolean
): void {
  for (const child of table.children) {
    if (!isElementNode(child)) continue;
    if (isTableRowNode(child)) {
      if (!visit(child)) return;
    } else if (
      child.type === 'tbody' ||
      child.type === 'thead' ||
      child.type === 'tfoot'
    ) {
      for (const sub of child.children) {
        if (isTableRowNode(sub) && !visit(sub)) return;
      }
    }
  }
}

export function getTableRows(table: ElementNode): ElementNode[] {
  const rows: ElementNode[] = [];
  forEachTableRow(table, (row) => {
    rows.push(row);
    return true;
  });
  return rows;
}

function isHeaderRowNode(row: unknown): boolean {
  if (!isElementNode(row)) return false;
  let hasCell = false;
  for (const child of row.children) {
    if (!isElementNode(child)) continue;
    hasCell = true;
    if (
      child.type !== 'th' &&
      child.type !== 'tableHeader' &&
      child.header !== true
    ) {
      return false;
    }
  }
  return hasCell;
}

const LEADING_HEADER_ROWS_CACHE = new WeakMap<
  ElementNode,
  {
    readonly count: number;
    readonly firstChild: unknown;
    readonly length: number;
  }
>();

/** Counts consecutive leading rows whose cells are all table headers. */
export function countTableLeadingHeaderRows(table: ElementNode): number {
  const { children } = table;
  const { length } = children;
  const firstChild = length > 0 ? children[0] : undefined;
  const cached = LEADING_HEADER_ROWS_CACHE.get(table);
  if (cached && cached.length === length && cached.firstChild === firstChild) {
    return cached.count;
  }

  const headerRows: ElementNode[] = [];
  forEachTableRow(table, (row) => {
    if (!isHeaderRowNode(row)) return false;
    headerRows.push(row);
    return true;
  });

  const crossesIntoBody = headerRows.some((row, r) =>
    row.children.some(
      (child) =>
        isElementNode(child) && r + getRowSpan(child) > headerRows.length
    )
  );
  const count = crossesIntoBody ? 0 : headerRows.length;

  LEADING_HEADER_ROWS_CACHE.set(table, { count, firstChild, length });
  return count;
}

/** Reads normalized column widths stored on a table element, if present. */
export function readStoredTableWidths(
  table: ElementNode
): ReadonlyArray<number | null> | null {
  const rec = table as Readonly<Record<string, unknown>>;
  if (Array.isArray(rec.columnWidths)) {
    return rec.columnWidths as ReadonlyArray<number | null>;
  }
  return Array.isArray(rec.colSizes)
    ? (rec.colSizes as ReadonlyArray<number | null>)
    : null;
}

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

export function buildTableWidthPatch(
  table: ElementNode,
  widths: ReadonlyArray<number | null> | undefined
): Readonly<Record<string, unknown>> {
  if (widths === undefined) {
    return { colSizes: undefined, columnWidths: undefined };
  }
  return Array.isArray((table as Readonly<Record<string, unknown>>).colSizes)
    ? { colSizes: widths, columnWidths: widths }
    : { columnWidths: widths };
}

const TABLE_MAP_CACHE = new WeakMap<
  ElementNode,
  { readonly firstRowLen: number; readonly map: TableMap }
>();
const ROW_RECT_LAYOUT_CACHE = new WeakMap<
  ElementNode,
  { readonly map: TableMap; readonly width: number }
>();
const EMPTY_INT32 = new Int32Array(0);

/**
 * Cached flat `Int32Array` topology map for a table element.
 * Span-free rectangular tables compile in one integer pass and reuse their
 * cached map across single-row text edits with zero allocations.
 */
export class TableMap {
  readonly width: number;
  readonly height: number;
  readonly cellCount: number;
  readonly hasSpans: boolean;
  readonly grid: Int32Array;
  readonly cellRows: Int32Array;
  readonly cellCols: Int32Array;
  readonly cellPhysCols: Int32Array;
  readonly cellRowSpans: Int32Array;
  readonly cellColSpans: Int32Array;
  readonly rowStartOrds: Int32Array;

  private constructor(
    width: number,
    height: number,
    cellCount: number,
    hasSpans: boolean,
    grid: Int32Array,
    cellRows: Int32Array,
    cellCols: Int32Array,
    cellPhysCols: Int32Array,
    cellRowSpans: Int32Array,
    cellColSpans: Int32Array,
    rowStartOrds: Int32Array
  ) {
    this.width = width;
    this.height = height;
    this.cellCount = cellCount;
    this.hasSpans = hasSpans;
    this.grid = grid;
    this.cellRows = cellRows;
    this.cellCols = cellCols;
    this.cellPhysCols = cellPhysCols;
    this.cellRowSpans = cellRowSpans;
    this.cellColSpans = cellColSpans;
    this.rowStartOrds = rowStartOrds;
  }

  static get(table: ElementNode): TableMap {
    const { children } = table;
    const h = children.length;
    const firstRowLen =
      h > 0 && isElementNode(children[0]) ? children[0].children.length : 0;
    const cached = TABLE_MAP_CACHE.get(table);
    if (
      cached &&
      cached.map.height === h &&
      cached.firstRowLen === firstRowLen
    ) {
      return cached.map;
    }

    if (h > 0) {
      const sample =
        ROW_RECT_LAYOUT_CACHE.get(children[0] as ElementNode) ??
        ROW_RECT_LAYOUT_CACHE.get(children[h - 1] as ElementNode);
      if (sample && sample.map.height === h) {
        const w = sample.width;
        let reusable = true;
        for (let r = 0; r < h; r += 1) {
          const row = children[r];
          if (!isTableRowNode(row) || row.children.length !== w) {
            reusable = false;
            break;
          }
          if (ROW_RECT_LAYOUT_CACHE.get(row) === sample) continue;
          for (let c = 0; c < w; c += 1) {
            const cell = row.children[c];
            if (
              !isElementNode(cell) ||
              getColSpan(cell) > 1 ||
              getRowSpan(cell) > 1
            ) {
              reusable = false;
              break;
            }
          }
          if (!reusable) break;
        }
        if (reusable) {
          TABLE_MAP_CACHE.set(table, { firstRowLen, map: sample.map });
          for (let r = 0; r < h; r += 1) {
            const row = children[r] as ElementNode;
            if (ROW_RECT_LAYOUT_CACHE.get(row) !== sample) {
              ROW_RECT_LAYOUT_CACHE.set(row, sample);
            }
          }
          return sample.map;
        }
      }
    }

    const map = TableMap.compute(table);
    TABLE_MAP_CACHE.set(table, { firstRowLen, map });
    if (
      !map.hasSpans &&
      map.height > 0 &&
      map.width > 0 &&
      map.height === h &&
      map.cellCount === map.height * map.width
    ) {
      const entry = { map, width: map.width };
      for (let r = 0; r < h; r += 1) {
        const row = children[r];
        if (isElementNode(row) && row.children.length === map.width) {
          ROW_RECT_LAYOUT_CACHE.set(row, entry);
        }
      }
    }
    return map;
  }

  static compute(table: ElementNode): TableMap {
    const rows = getTableRows(table);
    const height = rows.length;
    if (!height) {
      return new TableMap(
        0,
        0,
        0,
        false,
        EMPTY_INT32,
        EMPTY_INT32,
        EMPTY_INT32,
        EMPTY_INT32,
        EMPTY_INT32,
        EMPTY_INT32,
        new Int32Array(1)
      );
    }

    const maxColsAllowed = Math.max(
      1,
      Math.min(MAX_TABLE_SPAN, Math.floor(MAX_TABLE_GRID_CELLS / height))
    );
    let hasSpans = false;
    let totalCells = 0;
    let maxRowLen = 0;
    let rectangular = true;
    let allDirectCells = true;
    const firstLen = rows[0].children.length;

    for (let r = 0; r < height; r += 1) {
      const rowChildren = rows[r].children;
      if (rowChildren.length !== firstLen) rectangular = false;
      let elemCount = 0;
      for (const child of rowChildren) {
        if (!isElementNode(child)) {
          allDirectCells = false;
          continue;
        }
        elemCount += 1;
        if (
          elemCount <= maxColsAllowed &&
          (getColSpan(child) > 1 || getRowSpan(child) > 1)
        ) {
          hasSpans = true;
        }
      }
      const capped = Math.min(elemCount, maxColsAllowed);
      totalCells += capped;
      if (capped > maxRowLen) maxRowLen = capped;
    }

    if (
      !hasSpans &&
      rectangular &&
      allDirectCells &&
      firstLen <= maxColsAllowed
    ) {
      const width = firstLen;
      const grid = new Int32Array(height * width);
      const cellRows = new Int32Array(totalCells);
      const cellCols = new Int32Array(totalCells);
      const cellPhysCols = new Int32Array(totalCells);
      const cellRowSpans = new Int32Array(totalCells).fill(1);
      const cellColSpans = new Int32Array(totalCells).fill(1);
      const rowStartOrds = new Int32Array(height + 1);
      let ord = 0;
      for (let r = 0; r < height; r += 1) {
        rowStartOrds[r] = ord;
        for (let c = 0; c < width; c += 1) {
          grid[ord] = ord;
          cellRows[ord] = r;
          cellCols[ord] = c;
          cellPhysCols[ord] = c;
          ord += 1;
        }
      }
      rowStartOrds[height] = ord;
      return new TableMap(
        width,
        height,
        totalCells,
        false,
        grid,
        cellRows,
        cellCols,
        cellPhysCols,
        cellRowSpans,
        cellColSpans,
        rowStartOrds
      );
    }

    let width = Math.min(maxColsAllowed, Math.max(1, maxRowLen));
    let grid = new Int32Array(height * width).fill(-1);
    const cellRows = new Int32Array(totalCells);
    const cellCols = new Int32Array(totalCells);
    const cellPhysCols = new Int32Array(totalCells);
    const cellRowSpans = new Int32Array(totalCells);
    const cellColSpans = new Int32Array(totalCells);
    const rowStartOrds = new Int32Array(height + 1);

    const resizeGrid = (nextWidth: number) => {
      const nextGrid = new Int32Array(height * nextWidth).fill(-1);
      const copyCols = Math.min(width, nextWidth);
      for (let r = 0; r < height; r += 1) {
        nextGrid.set(
          grid.subarray(r * width, r * width + copyCols),
          r * nextWidth
        );
      }
      grid = nextGrid;
      width = nextWidth;
    };

    let ord = 0;
    let actualWidth = 0;
    for (let r = 0; r < height; r += 1) {
      rowStartOrds[r] = ord;
      let col = 0;
      const rowChildren = rows[r].children;
      for (let physIdx = 0; physIdx < rowChildren.length; physIdx += 1) {
        const child = rowChildren[physIdx];
        if (!isElementNode(child)) continue;
        while (col < width && grid[r * width + col] !== -1) col += 1;
        if (col >= maxColsAllowed || ord >= totalCells) break;
        const cs = getColSpan(child);
        const rs = Math.min(height - r, getRowSpan(child));
        const desiredEndCol = Math.min(maxColsAllowed, col + cs);
        if (desiredEndCol > width) {
          resizeGrid(
            Math.min(maxColsAllowed, Math.max(desiredEndCol, width * 2))
          );
        }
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
          grid.fill(ord, rr * width + col, rr * width + clampedEndCol);
        }
        cellRows[ord] = r;
        cellCols[ord] = col;
        cellPhysCols[ord] = physIdx;
        cellRowSpans[ord] = endRow - r;
        cellColSpans[ord] = clampedEndCol - col;
        if (clampedEndCol > actualWidth) actualWidth = clampedEndCol;
        col = clampedEndCol;
        ord += 1;
      }
    }
    rowStartOrds[height] = ord;
    if (actualWidth < width) resizeGrid(actualWidth);

    const trim = (arr: Int32Array) =>
      ord < totalCells ? arr.subarray(0, ord) : arr;
    return new TableMap(
      width,
      height,
      ord,
      hasSpans,
      grid,
      trim(cellRows),
      trim(cellCols),
      trim(cellPhysCols),
      trim(cellRowSpans),
      trim(cellColSpans),
      rowStartOrds
    );
  }

  ordinalAt(row: number, col: number): number {
    return Number.isSafeInteger(row) &&
      Number.isSafeInteger(col) &&
      row >= 0 &&
      col >= 0 &&
      row < this.height &&
      col < this.width
      ? this.grid[row * this.width + col]
      : -1;
  }

  /** O(1) ordinal lookup from physical `(rowIdx, cellIdx)` in `table.children`. */
  ordinalAtPhysical(rowIdx: number, physIdx: number): number {
    if (
      !Number.isSafeInteger(rowIdx) ||
      !Number.isSafeInteger(physIdx) ||
      rowIdx < 0 ||
      physIdx < 0 ||
      rowIdx >= this.height
    ) {
      return -1;
    }
    const start = this.rowStartOrds[rowIdx];
    const end = this.rowStartOrds[rowIdx + 1];
    const direct = start + physIdx;
    if (direct < end && this.cellPhysCols[direct] === physIdx) return direct;
    for (let ord = start; ord < end; ord += 1) {
      if (this.cellPhysCols[ord] === physIdx) return ord;
    }
    return -1;
  }

  cellRectOf(ord: number): TableRect {
    const startRow = this.cellRows[ord];
    const startCol = this.cellCols[ord];
    return {
      endCol: startCol + this.cellColSpans[ord],
      endRow: startRow + this.cellRowSpans[ord],
      startCol,
      startRow,
    };
  }

  cellRectAt(row: number, col: number): TableRect | null {
    const ord = this.ordinalAt(row, col);
    return ord >= 0 && ord < this.cellCount ? this.cellRectOf(ord) : null;
  }

  /** Expands `[startRow, endRow) x [startCol, endCol)` until no merged cell crosses its border. */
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
    const { cellRows, cellCols, cellRowSpans, cellColSpans, cellCount } = this;
    for (let grown = true; grown;) {
      grown = false;
      for (let ord = 0; ord < cellCount; ord += 1) {
        const cr0 = cellRows[ord];
        const cr1 = cr0 + cellRowSpans[ord];
        const cc0 = cellCols[ord];
        const cc1 = cc0 + cellColSpans[ord];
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

  /** Expands the minimal uncrossed rectangle covering two cell ordinals. */
  expandCellPair(ordA: number, ordB: number): TableRect {
    return this.expandRect(
      Math.min(this.cellRows[ordA], this.cellRows[ordB]),
      Math.min(this.cellCols[ordA], this.cellCols[ordB]),
      Math.max(
        this.cellRows[ordA] + this.cellRowSpans[ordA],
        this.cellRows[ordB] + this.cellRowSpans[ordB]
      ),
      Math.max(
        this.cellCols[ordA] + this.cellColSpans[ordA],
        this.cellCols[ordB] + this.cellColSpans[ordB]
      )
    );
  }

  forEachCellInRect(
    rect: TableRect,
    visit: (ord: number, row: number, physCol: number) => void
  ): void {
    const r0 = Math.max(0, rect.startRow);
    const r1 = Math.min(this.height, rect.endRow);
    for (let r = r0; r < r1; r += 1) {
      for (
        let ord = this.rowStartOrds[r];
        ord < this.rowStartOrds[r + 1];
        ord += 1
      ) {
        const c = this.cellCols[ord];
        if (c >= rect.startCol && c < rect.endCol) {
          visit(ord, r, this.cellPhysCols[ord]);
        }
      }
    }
  }

  cellNode(table: ElementNode, ord: number): ElementNode | null {
    if (ord < 0 || ord >= this.cellCount) return null;
    const row = table.children[this.cellRows[ord]];
    if (!isElementNode(row)) return null;
    const cell = row.children[this.cellPhysCols[ord]];
    return isElementNode(cell) ? cell : null;
  }
}

const clampDim = (value: number, fallback: number): number =>
  Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_TABLE_SPAN, Math.floor(value)))
    : fallback;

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
    return typeof (schema.nodes as ReadonlyMap<string, unknown>)?.has ===
      'function'
      ? (schema.nodes as ReadonlyMap<string, unknown>).has(type)
      : false;
  };
  return {
    cellType: has('tableCell') || !has('td') ? 'tableCell' : 'td',
    headerCellType: has('tableCell') || !has('th') ? 'tableCell' : 'th',
    rowType: has('tableRow') || !has('tr') ? 'tableRow' : 'tr',
  };
}

export function inferTableRowAndCellTypes(table: ElementNode): {
  readonly cellType: 'tableCell' | 'td';
  readonly rowType: 'tableRow' | 'tr';
} {
  for (const child of table.children) {
    if (!isTableRowNode(child)) continue;
    if (
      child.type === 'tableRow' ||
      child.children.some(
        (c) =>
          isElementNode(c) &&
          (c.type === 'tableCell' || c.type === 'tableHeader')
      )
    ) {
      return { cellType: 'tableCell', rowType: 'tableRow' };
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

/** Grid coordinates and node key describing a single resolved table cell slot. */
export interface TableCellSlot {
  readonly col: number;
  readonly colSpan: number;
  readonly key: NodeKey;
  readonly row: number;
  readonly rowSpan: number;
}

/** The types of rows and cells in a table. The first row alone names them, so the others stay unread. */
export function tableTypesAt(doc: Doc, { pos, root }: Point) {
  const first = [...doc.nodes(span(pos, pos + 2, root))].find(
    ([, at]) => at.pos === pos + 1
  );
  return inferTableRowAndCellTypes({
    type: 'table',
    children: first ? [first[2]] : [],
  });
}

/** Finds a cell of a plain grid by its place in the document. */
const plainCells = new WeakMap<Grid, (key: NodeKey) => TableCellSlot | null>();

function readOnce(doc: Doc, tableKey: NodeKey): Grid | null {
  const table = doc.node(tableKey);
  if (!table || table.value.type !== 'table') return null;
  const { cellType, rowType } = tableTypesAt(doc, table.at);
  let grid: Grid;
  try {
    grid = readGrid(doc, tableKey, {
      cells: ['tableCell', 'td', 'th', 'tableHeader'],
      empty: () => createEmptyCell('', cellType),
      row: rowType,
    });
  } catch {
    // It has something else than rows of cells in it.
    return null;
  }
  if (grid.isPlain) {
    const depth = doc.path(table.at)?.path.length ?? 0;
    plainCells.set(grid, (key) => {
      const cell = doc.node(key);
      const place = cell && doc.path(cell.at)?.path;
      const row = place?.[depth];
      const col = place?.[depth + 1];
      if (row === undefined || col === undefined) return null;
      return grid.cell(row, col)?.key === key
        ? { col, colSpan: 1, key, row, rowSpan: 1 }
        : null;
    });
  }
  return grid;
}

const grids = new WeakMap<Doc, Map<NodeKey, Grid | null>>();
/** The kernel `Grid` of a table. Each state of the document reads it once. */
function readTableGrid(doc: Doc, tableKey: NodeKey): Grid | null {
  let known = grids.get(doc);
  if (!known) grids.set(doc, (known = new Map()));
  let grid = known.get(tableKey);
  if (grid === undefined) {
    grid = readOnce(doc, tableKey);
    known.set(tableKey, grid);
  }
  return grid;
}

/** Opens the live kernel `Grid` of a table in the current state. */
export const openTableGrid = (reader: Reader, tableKey: NodeKey): Grid | null =>
  readTableGrid(stateOf(reader).doc, tableKey);

function resolveBlock<T extends ElementNode>(
  reader: Reader,
  at: NodeKey | Span | null | undefined,
  matches: (node: ElementNode) => node is T,
  gridKey: 'anchor' | 'table'
) {
  const state = stateOf(reader);
  const sel = state.selection;
  const target =
    at ??
    (sel?.kind === 'grid'
      ? sel[gridKey]
      : sel?.kind === 'node'
        ? sel.keys[0]
        : rangeOf(sel));
  if (!target) return null;
  const block = typeof target === 'string' ? elementOf(state, target) : null;
  if (block && matches(block.node)) {
    return block as Block & { readonly node: T };
  }
  const anchor = block
    ? point(block.start, block.root)
    : typeof target === 'string'
      ? null
      : target.anchor;
  const parent = anchor && findAbove(state, matches, anchor);
  return parent as (Block & { readonly node: T }) | null;
}

export const resolveTableBlock = (reader: Reader, at?: NodeKey | Span | null) =>
  resolveBlock(
    reader,
    at,
    (node): node is TableElement => node.type === 'table',
    'table'
  );
export const resolveCellBlock = (reader: Reader, at?: NodeKey | Span | null) =>
  resolveBlock(reader, at, isCellElement, 'anchor');

const cellSlots = new WeakMap<Grid, ReadonlyMap<NodeKey, TableCellSlot>>();
/** Looks up a cell's live `(row, col, rowSpan, colSpan)` slot in `grid` by `cellKey`. */
export function findCellSlotInGrid(
  grid: Grid,
  cellKey: NodeKey
): TableCellSlot | null {
  const find = plainCells.get(grid);
  if (find) return find(cellKey);
  let slots = cellSlots.get(grid);
  if (!slots) {
    const all = collectGridCellsInRect(
      grid,
      0,
      grid.rows - 1,
      0,
      grid.columns - 1
    );
    slots = new Map(all.map((slot) => [slot.key, slot]));
    cellSlots.set(grid, slots);
  }
  return slots.get(cellKey) ?? null;
}

/** Puts content in place of whole rows of a plain grid, which needs no layout. */
export function replaceRows(
  tx: Transaction,
  grid: Grid,
  tableKey: NodeKey,
  from: number,
  to: number,
  children: readonly NodeJSON[]
): void {
  const table = elementOf(tx, tableKey);
  if (!table) return;
  const startOf = (row: number) => {
    const slot = grid.cell(row, 0);
    const cell = slot && elementOf(tx, slot.key);
    return cell ? cell.at - 1 : table.end;
  };
  replace(tx, startOf(from), startOf(to), table.root, children);
}

/** Expands a rectangular grid range until no spanned cell crosses its boundary. */
export function uncrossedGridRect(
  grid: Grid,
  startRow: number,
  endRow: number,
  startCol: number,
  endCol: number
): {
  readonly maxCol: number;
  readonly maxRow: number;
  readonly minCol: number;
  readonly minRow: number;
} {
  let minRow = Math.max(0, startRow);
  let maxRow = Math.min(grid.rows - 1, endRow);
  let minCol = Math.max(0, startCol);
  let maxCol = Math.min(grid.columns - 1, endCol);
  if (grid.isPlain) return { maxCol, maxRow, minCol, minRow };
  for (let grown = true; grown;) {
    grown = false;
    for (let r = minRow; r <= maxRow; r += 1) {
      for (let c = minCol; c <= maxCol; c += 1) {
        const cell = grid.cell(r, c);
        if (!cell) continue;
        const bottom = cell.row + cell.rowSpan - 1;
        const right = cell.column + cell.colSpan - 1;
        grown ||=
          cell.row < minRow ||
          bottom > maxRow ||
          cell.column < minCol ||
          right > maxCol;
        minRow = Math.min(minRow, cell.row);
        minCol = Math.min(minCol, cell.column);
        maxRow = Math.max(maxRow, bottom);
        maxCol = Math.max(maxCol, right);
      }
    }
  }
  return { maxCol, maxRow, minCol, minRow };
}

/** Collects unique cell slots inside an inclusive rectangular grid range in document order. */
export function collectGridCellsInRect(
  grid: Grid,
  minRow: number,
  maxRow: number,
  minCol: number,
  maxCol: number
): TableCellSlot[] {
  const seen = new Set<NodeKey>();
  const out: TableCellSlot[] = [];
  for (
    let r = Math.max(0, minRow);
    r <= Math.min(grid.rows - 1, maxRow);
    r += 1
  ) {
    for (
      let c = Math.max(0, minCol);
      c <= Math.min(grid.columns - 1, maxCol);
      c += 1
    ) {
      const cell = grid.cell(r, c);
      if (!cell || seen.has(cell.key)) continue;
      seen.add(cell.key);
      out.push({
        col: cell.column,
        colSpan: cell.colSpan,
        key: cell.key,
        row: cell.row,
        rowSpan: cell.rowSpan,
      });
    }
  }
  return out;
}

/** Finds the table block enclosing a point, returning `[tableBlock, cellBlock]` if inside a cell. */
export function tableAndCellAtPoint(
  reader: Reader,
  at: { readonly pos: number; readonly assoc: -1 | 1; readonly root?: string }
): {
  readonly cell: Block & Readonly<{ node: TableCellElement }>;
  readonly table: Block & Readonly<{ node: TableElement }>;
} | null {
  const chain = chainAt(reader, at);
  let table: Block | undefined;
  let cell: Block | undefined;
  for (const block of chain) {
    if (block.node.type === 'table') table = block;
    else if (isCellElement(block.node)) cell = block;
  }
  if (!table || !cell) return null;
  return {
    cell: cell as Block & Readonly<{ node: TableCellElement }>,
    table: table as Block & Readonly<{ node: TableElement }>,
  };
}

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
