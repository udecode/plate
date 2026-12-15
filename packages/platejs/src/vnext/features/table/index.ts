import {
  definePlugin,
  type ElementNode,
  isElementNode,
  type Path,
} from '../../core';

const MAX_TABLE_SPAN = 1000;

export interface TableRect {
  readonly endCol: number;
  readonly endRow: number;
  readonly startCol: number;
  readonly startRow: number;
}

export const getColSpan = (cell: Readonly<Record<string, unknown>>): number => {
  const raw = cell.colSpan;
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 1
    ? Math.min(MAX_TABLE_SPAN, raw)
    : 1;
};

export const getRowSpan = (cell: Readonly<Record<string, unknown>>): number => {
  const raw = cell.rowSpan;
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 1
    ? Math.min(MAX_TABLE_SPAN, raw)
    : 1;
};

const TABLE_MAP_CACHE = new WeakMap<ElementNode, TableMap>();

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
    const cached = TABLE_MAP_CACHE.get(table);
    if (cached) return cached;
    const built = TableMap.compute(table);
    if (Object.isFrozen(table)) {
      TABLE_MAP_CACHE.set(table, built);
    }
    return built;
  }

  static compute(table: ElementNode): TableMap {
    const rows = table.children.filter(isElementNode);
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

    // First pass: check span-free rectangular fast path & count cells
    let hasSpans = false;
    let totalCells = 0;
    let maxRowLen = 0;
    let rectangular = true;
    const firstRowCells = rows[0].children.filter(isElementNode).length;

    for (const row of rows) {
      let rowCells = 0;
      for (const child of row.children) {
        if (!isElementNode(child)) continue;
        rowCells += 1;
        totalCells += 1;
        if (getColSpan(child) > 1 || getRowSpan(child) > 1) {
          hasSpans = true;
        }
      }
      if (rowCells !== firstRowCells) rectangular = false;
      if (rowCells > maxRowLen) maxRowLen = rowCells;
    }

    // Span-free rectangular fast lane (zero growth reallocations)
    if (!hasSpans && rectangular) {
      const width = firstRowCells;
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

    // General spanned / ragged path with Int32Array grid
    let width = Math.max(1, maxRowLen);
    let grid = new Int32Array(height * width).fill(-1);
    const cellRows = new Int32Array(totalCells);
    const cellCols = new Int32Array(totalCells);
    const cellRowSpans = new Int32Array(totalCells);
    const cellColSpans = new Int32Array(totalCells);

    const growWidth = (needed: number) => {
      const nextWidth = Math.min(MAX_TABLE_SPAN, Math.max(needed, width * 2));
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
      for (const child of rows[r].children) {
        if (!isElementNode(child)) continue;
        while (col < width && grid[r * width + col] !== -1) col += 1;
        const cs = getColSpan(child);
        const rs = Math.min(height - r, getRowSpan(child));
        const endCol = Math.min(MAX_TABLE_SPAN, col + cs);
        if (endCol > width) growWidth(endCol);
        const clampedEndCol = Math.min(width, endCol);
        const endRow = Math.min(height, r + rs);
        for (let rr = r; rr < endRow; rr += 1) {
          for (let cc = col; cc < clampedEndCol; cc += 1) {
            grid[rr * width + cc] = ord;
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
      cellCols,
      cellColSpans,
      cellCount: ord,
      cellRows,
      cellRowSpans,
      grid,
      hasSpans: true,
      height,
      width,
    });
  }

  ordinalAt(row: number, col: number): number {
    if (row < 0 || col < 0 || row >= this.height || col >= this.width) {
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

export function createEmptyCell(text = ''): ElementNode {
  return {
    children: [{ children: [{ text }], type: 'paragraph' }],
    type: 'td',
  };
}

export function createEmptyRow(cols: number): ElementNode {
  return {
    children: Array.from({ length: Math.max(1, cols) }, () =>
      createEmptyCell()
    ),
    type: 'tr',
  };
}

export function createTableNode(rows = 2, cols = 2): ElementNode {
  return {
    children: Array.from({ length: Math.max(1, rows) }, () =>
      createEmptyRow(cols)
    ),
    type: 'table',
  };
}

export const TablePlugin = definePlugin({
  api: () => ({
    getMap: (table: ElementNode) => TableMap.get(table),
  }),
  commands: ({ editor }) => {
    const ed = editor;
    return {
      deleteRow: (tablePath: Path, rowIndex: number) => {
        ed.tx((tx) => {
          tx.removeNodes(tablePath, rowIndex, 1);
        });
      },
      insertColumn: (tablePath: Path, colIndex: number) => {
        const table = ed.read.node(tablePath);
        if (!table || !isElementNode(table)) return;
        ed.tx((tx) => {
          for (let r = 0; r < table.children.length; r += 1) {
            const row = table.children[r];
            if (!isElementNode(row)) continue;
            const idx = Math.min(colIndex, row.children.length);
            tx.insertNodes([...tablePath, r], idx, [createEmptyCell()]);
          }
        });
      },
      insertRow: (tablePath: Path, rowIndex: number) => {
        const table = ed.read.node(tablePath);
        if (!table || !isElementNode(table)) return;
        const map = TableMap.get(table);
        const cols = Math.max(1, map.width);
        ed.tx((tx) => {
          tx.insertNodes(tablePath, rowIndex, [createEmptyRow(cols)]);
        });
      },
      insertTable: (index: number, rows = 2, cols = 2) => {
        ed.tx((tx) => {
          tx.insertNodes([], index, [createTableNode(rows, cols)]);
        });
      },
    };
  },
  key: 'table',
  node: { content: 'tr+', type: 'table' },
  renderStatic: (_node, childrenHtml) =>
    `<table><tbody>${childrenHtml}</tbody></table>`,
});
