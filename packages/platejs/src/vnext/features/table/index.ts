import {
  definePlugin,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  pluginNodeType,
} from '../../core';

const MAX_TABLE_SPAN = 1000;
const MAX_TABLE_GRID_CELLS = 250_000;

export interface TableRect {
  readonly endCol: number;
  readonly endRow: number;
  readonly startCol: number;
  readonly startRow: number;
}

export const getColSpan = (cell: Readonly<Record<string, unknown>>): number => {
  const raw = cell.colSpan;
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 1
    ? Math.min(MAX_TABLE_SPAN, raw)
    : 1;
};

export const getRowSpan = (cell: Readonly<Record<string, unknown>>): number => {
  const raw = cell.rowSpan;
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 1
    ? Math.min(MAX_TABLE_SPAN, raw)
    : 1;
};

function isTableRowNode(node: unknown): boolean {
  if (!isElementNode(node)) return false;
  const t = node.type;
  return t === 'tr' || t === 'tableRow' || t === 'table-row';
}

function isCellElement(node: unknown): node is ElementNode {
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

function getTableRows(table: ElementNode): ElementNode[] {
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

function clampDim(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(MAX_TABLE_SPAN, Math.floor(value)));
}

export function createEmptyCell(text = ''): ElementNode {
  return {
    children: [{ children: [{ text }], type: 'paragraph' }],
    type: 'td',
  };
}

export function createEmptyRow(cols: number): ElementNode {
  return {
    children: Array.from({ length: clampDim(cols, 1) }, () =>
      createEmptyCell()
    ),
    type: 'tr',
  };
}

export function createTableNode(rows = 2, cols = 2): ElementNode {
  const safeRows = clampDim(rows, 2);
  const safeCols = clampDim(cols, 2);
  return {
    children: Array.from({ length: safeRows }, () => createEmptyRow(safeCols)),
    type: 'table',
  };
}

export interface TableAxisCommandOptions {
  readonly at?: Path;
  readonly before?: boolean;
  readonly index?: number;
  readonly [key: string]: unknown;
}

export interface TablePluginOptions {
  readonly component?: unknown;
  readonly defaultTableWidth?: number;
  readonly minColumnWidth?: number;
  readonly [key: string]: unknown;
}

const defaultTableOptions: TablePluginOptions = {};

export const TablePlugin = definePlugin({
  __nodeType: pluginNodeType<TableElement>(),
  api: () => ({
    borders: (): TableBorderStates => ({
      bottom: true,
      left: true,
      none: false,
      outer: true,
      right: true,
      top: true,
    }),
    cell: (_target?: unknown): TableCellInfo | null => null,
    columnWidths: (table: TableElement | ElementNode): number[] => {
      const explicit = (table as TableElement).columnWidths;
      if (Array.isArray(explicit) && explicit.length > 0) {
        return explicit.map((w) => (typeof w === 'number' && w > 0 ? w : 0));
      }
      const map = TableMap.get(table);
      return Array.from({ length: map.width }, () => 0);
    },
    createResize: (
      _table: TableElement | ElementNode,
      target: TableResizeTarget
    ): TableResize => {
      if (typeof target.rowIndex === 'number') {
        return {
          height: target.height ?? 0,
          rowIndex: target.rowIndex,
        };
      }
      const colIndex = target.colIndex ?? 0;
      const width = target.widths?.[colIndex] ?? 0;
      return {
        columns: [{ colIndex, width }],
      };
    },
    getMap: (table: ElementNode) => TableMap.get(table),
    selection: (): TableSelection | null => null,
  }),
  commands: ({ editor }) => {
    const ed = editor;
    const isPathArg = (
      value: Path | TableAxisCommandOptions | undefined
    ): value is Path => Array.isArray(value);

    const resolveAxisTarget = (
      axis: 'col' | 'row',
      mode: 'delete' | 'insert',
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      explicitIndex?: number
    ): { readonly index: number; readonly tablePath: Path } => {
      if (isPathArg(tablePathOrOptions)) {
        return { index: explicitIndex ?? 0, tablePath: tablePathOrOptions };
      }
      if (
        tablePathOrOptions === undefined &&
        typeof explicitIndex === 'number'
      ) {
        return { index: explicitIndex, tablePath: [0] };
      }
      const opts =
        typeof tablePathOrOptions === 'object' && tablePathOrOptions !== null
          ? tablePathOrOptions
          : undefined;
      let candidatePath: Path | null = Array.isArray(opts?.at) ? opts.at : null;
      if (!candidatePath) {
        const sel = ed.read.selection();
        if (sel) {
          if ('anchor' in sel && sel.anchor && Array.isArray(sel.anchor.path)) {
            candidatePath = sel.anchor.path;
          } else if (
            'paths' in sel &&
            Array.isArray(sel.paths) &&
            sel.paths.length > 0
          ) {
            candidatePath = sel.paths[0];
          }
        }
      }
      let tablePath: Path = [0];
      let curIndex: number | null = null;
      if (candidatePath && candidatePath.length > 0) {
        for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
          const prefix = candidatePath.slice(0, depth);
          const node = ed.read.node(prefix);
          if (node && isElementNode(node) && node.type === 'table') {
            tablePath = prefix;
            const offset = axis === 'row' ? depth : depth + 1;
            if (candidatePath.length > offset) {
              curIndex = candidatePath[offset];
            }
            break;
          }
        }
      }
      const index =
        typeof opts?.index === 'number'
          ? opts.index
          : mode === 'insert'
            ? curIndex !== null
              ? opts?.before
                ? curIndex
                : curIndex + 1
              : 0
            : (curIndex ?? 0);
      return { index, tablePath };
    };

    const deleteColumn = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ) => {
      const { index: colIndex, tablePath } = resolveAxisTarget(
        'col',
        'delete',
        tablePathOrOptions,
        index
      );
      if (!Number.isSafeInteger(colIndex) || colIndex < 0) return false;
      const table = ed.read.node(tablePath);
      if (!table || !isElementNode(table)) return false;
      const map = TableMap.get(table);
      if (map.width <= 1 || colIndex >= map.width) return false;
      const committed = ed.tx((tx) => {
        for (let r = 0; r < table.children.length; r += 1) {
          const row = table.children[r];
          if (!isElementNode(row) || row.type !== 'tr') continue;
          if (colIndex < row.children.length && row.children.length > 1) {
            tx.removeNodes([...tablePath, r], colIndex, 1);
          }
        }
      });
      return committed !== null;
    };

    const deleteRow = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ) => {
      const { index: rowIndex, tablePath } = resolveAxisTarget(
        'row',
        'delete',
        tablePathOrOptions,
        index
      );
      if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) return false;
      const table = ed.read.node(tablePath);
      if (!table || !isElementNode(table)) return false;
      if (table.children.length <= 1 || rowIndex >= table.children.length) {
        return false;
      }
      const committed = ed.tx((tx) => {
        // Shrink rowSpan on any cell above rowIndex whose span covers rowIndex
        for (let r = 0; r < rowIndex; r += 1) {
          const row = table.children[r];
          if (!isElementNode(row) || row.type !== 'tr') continue;
          for (let c = 0; c < row.children.length; c += 1) {
            const cell = row.children[c];
            if (!isElementNode(cell)) continue;
            const rs = getRowSpan(cell);
            if (rs > 1 && r + rs > rowIndex) {
              const nextRs = rs - 1;
              tx.setNodeProps([...tablePath, r, c], {
                rowSpan: nextRs > 1 ? nextRs : undefined,
              });
            }
          }
        }
        tx.removeNodes(tablePath, rowIndex, 1);
      });
      return committed !== null;
    };

    return {
      deleteColumn,
      deleteRow,
      insertColumn: (
        tablePathOrOptions?: Path | TableAxisCommandOptions,
        index?: number
      ) => {
        const { index: colIndex, tablePath } = resolveAxisTarget(
          'col',
          'insert',
          tablePathOrOptions,
          index
        );
        if (!Number.isSafeInteger(colIndex) || colIndex < 0) return false;
        const table = ed.read.node(tablePath);
        if (!table || !isElementNode(table)) return false;
        const committed = ed.tx((tx) => {
          for (let r = 0; r < table.children.length; r += 1) {
            const row = table.children[r];
            if (!isElementNode(row) || row.type !== 'tr') continue;
            const idx = Math.max(0, Math.min(colIndex, row.children.length));
            tx.insertNodes([...tablePath, r], idx, [createEmptyCell()]);
          }
        });
        return committed !== null;
      },
      insertRow: (
        tablePathOrOptions?: Path | TableAxisCommandOptions,
        index?: number
      ) => {
        const { index: rowIndex, tablePath } = resolveAxisTarget(
          'row',
          'insert',
          tablePathOrOptions,
          index
        );
        if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) return false;
        const table = ed.read.node(tablePath);
        if (!table || !isElementNode(table)) return false;
        const map = TableMap.get(table);
        const clampedRow = Math.min(rowIndex, table.children.length);
        // Count cells from earlier rows whose rowSpan crosses clampedRow
        let spanningCols = 0;
        const spannedAnchors: Array<{ c: number; r: number; rs: number }> = [];
        for (let r = 0; r < clampedRow; r += 1) {
          const row = table.children[r];
          if (!isElementNode(row) || row.type !== 'tr') continue;
          for (let c = 0; c < row.children.length; c += 1) {
            const cell = row.children[c];
            if (!isElementNode(cell)) continue;
            const rs = getRowSpan(cell);
            if (rs > 1 && r + rs > clampedRow) {
              spanningCols += getColSpan(cell);
              spannedAnchors.push({ c, r, rs });
            }
          }
        }
        const colsToCreate = Math.max(0, map.width - spanningCols);
        const committed = ed.tx((tx) => {
          for (const a of spannedAnchors) {
            tx.setNodeProps([...tablePath, a.r, a.c], {
              rowSpan: a.rs + 1,
            });
          }
          const newRow: ElementNode = {
            children: Array.from({ length: Math.max(1, colsToCreate) }, () =>
              createEmptyCell()
            ),
            type: 'tr',
          };
          tx.insertNodes(tablePath, clampedRow, [newRow]);
        });
        return committed !== null;
      },
      removeColumn: deleteColumn,
      removeRow: deleteRow,
      insertTable: (index: number, rows = 2, cols = 2) => {
        if (!Number.isSafeInteger(index) || index < 0) return false;
        const committed = ed.tx((tx) => {
          tx.insertNodes([], index, [createTableNode(rows, cols)]);
        });
        return committed !== null;
      },
      mergeCells: (
        tablePath: Path,
        startRow: number,
        startCol: number,
        endRow: number,
        endCol: number
      ) => {
        if (
          !Number.isSafeInteger(startRow) ||
          !Number.isSafeInteger(startCol) ||
          !Number.isSafeInteger(endRow) ||
          !Number.isSafeInteger(endCol) ||
          endRow <= startRow ||
          endCol <= startCol
        ) {
          return false;
        }
        const table = ed.read.node(tablePath);
        if (!table || !isElementNode(table)) return false;
        const rowSpan = endRow - startRow;
        const colSpan = endCol - startCol;
        const committed = ed.tx((tx) => {
          tx.setNodeProps([...tablePath, startRow, startCol], {
            ...(colSpan > 1 ? { colSpan } : {}),
            ...(rowSpan > 1 ? { rowSpan } : {}),
          });
          for (let r = endRow - 1; r >= startRow; r -= 1) {
            const row = table.children[r];
            if (!isElementNode(row)) continue;
            const cStart = r === startRow ? startCol + 1 : startCol;
            const cEnd = Math.min(endCol, row.children.length);
            if (cEnd > cStart) {
              tx.removeNodes([...tablePath, r], cStart, cEnd - cStart);
            }
          }
        });
        return committed !== null;
      },
      splitCell: (tablePath: Path, rowIndex: number, cellIndex: number) => {
        if (
          !Number.isSafeInteger(rowIndex) ||
          !Number.isSafeInteger(cellIndex) ||
          rowIndex < 0 ||
          cellIndex < 0
        ) {
          return false;
        }
        const table = ed.read.node(tablePath);
        if (!table || !isElementNode(table)) return false;
        const originRow = table.children[rowIndex];
        if (!originRow || !isElementNode(originRow)) return false;
        const cell = originRow.children[cellIndex];
        if (!cell || !isElementNode(cell)) return false;
        const cs = getColSpan(cell);
        const rs = getRowSpan(cell);
        if (cs <= 1 && rs <= 1) return false;

        const map = TableMap.get(table);
        let targetCol = cellIndex;
        let seenInOriginRow = 0;
        for (let ord = 0; ord < map.cellCount; ord += 1) {
          if (map.cellRows[ord] !== rowIndex) continue;
          if (seenInOriginRow === cellIndex) {
            targetCol = map.cellCols[ord];
            break;
          }
          seenInOriginRow += 1;
        }

        const endRow = Math.min(table.children.length, rowIndex + rs);
        const committed = ed.tx((tx) => {
          tx.setNodeProps([...tablePath, rowIndex, cellIndex], {
            colSpan: undefined,
            rowSpan: undefined,
          });
          if (cs > 1) {
            tx.insertNodes(
              [...tablePath, rowIndex],
              Math.min(cellIndex + 1, originRow.children.length),
              Array.from({ length: cs - 1 }, () => createEmptyCell())
            );
          }
          for (let r = rowIndex + 1; r < endRow; r += 1) {
            const spannedRow = table.children[r];
            if (!spannedRow || !isElementNode(spannedRow)) continue;
            let physicalColIndex = 0;
            for (let ord = 0; ord < map.cellCount; ord += 1) {
              if (map.cellRows[ord] === r && map.cellCols[ord] < targetCol) {
                physicalColIndex += 1;
              }
            }
            const clampedInsertIndex = Math.min(
              physicalColIndex,
              spannedRow.children.length
            );
            tx.insertNodes(
              [...tablePath, r],
              clampedInsertIndex,
              Array.from({ length: cs }, () => createEmptyCell())
            );
          }
        });
        return committed !== null;
      },
    };
  },
  key: 'table',
  node: { content: 'tr+', type: 'table' },
  options: defaultTableOptions,
  renderStatic: (_node, childrenHtml) =>
    `<table><tbody>${childrenHtml}</tbody></table>`,
});

export type TableCellBorder = Readonly<{
  color?: string;
  style?: string;
  width?: number;
}>;

export type TableCellBorders = Readonly<{
  bottom?: TableCellBorder;
  left?: TableCellBorder;
  right?: TableCellBorder;
  top?: TableCellBorder;
}>;

export type BorderDirection = 'bottom' | 'left' | 'right' | 'top';
export type TableCellVerticalAlign = 'bottom' | 'middle' | 'top';
export type TableBorderStyle = 'grid' | 'horizontal' | 'none';
export type TableDensity = 'comfortable' | 'compact';
export type TableLayout = 'default' | 'full' | 'wide';
export type TableSortDirection = 'asc' | 'desc';
export type TableSerializeFormat = 'csv' | 'markdown' | 'tsv';
export type TableBorderTarget = BorderDirection | 'all' | 'outer';
export type TableBorderState = boolean | 'mixed';

export type TableBorderStates = Readonly<
  Record<BorderDirection | 'none' | 'outer', TableBorderState>
>;

export type TableResolvedCellBorder = Readonly<Required<TableCellBorder>>;

export type TableResolvedCellBorders = Readonly<{
  bottom: TableResolvedCellBorder;
  left?: TableResolvedCellBorder;
  right: TableResolvedCellBorder;
  top?: TableResolvedCellBorder;
}>;

export interface TableElement extends ElementNode {
  readonly borderStyle?: TableBorderStyle;
  readonly colSizes?: readonly number[];
  readonly columnWidths?: readonly number[];
  readonly density?: TableDensity;
  readonly layout?: TableLayout;
  readonly marginLeft?: number;
  readonly stickyColumn?: boolean;
  readonly stickyHeader?: boolean;
  readonly striped?: boolean;
  readonly type: 'table';
}

export interface TableRowElement extends ElementNode {
  readonly height?: number;
  readonly size?: number;
  readonly type: 'tr';
}

export interface TableCellElement extends ElementNode {
  readonly background?: string;
  readonly backgroundColor?: string;
  readonly borders?: TableCellBorders;
  readonly colSpan?: number;
  readonly header?: boolean;
  readonly rowSpan?: number;
  readonly type: 'td' | 'th';
  readonly verticalAlign?: TableCellVerticalAlign;
}

export type TableSelectionBounds = Readonly<{
  maxCol: number;
  maxRow: number;
  minCol: number;
  minRow: number;
}>;

export type TableSelection = Readonly<{
  anchor: NodeKey;
  bounds: TableSelectionBounds;
  cells: ReadonlyArray<readonly [TableCellElement, Path]>;
  focus: NodeKey;
  rectangular: boolean;
  root?: string;
  table: readonly [TableElement, Path];
  tableKey: NodeKey;
}>;

export type TableCellInfo = Readonly<{
  borders: TableResolvedCellBorders;
  col: number;
  colSpan: number;
  entry: readonly [TableCellElement, Path];
  root?: string;
  row: number;
  rowSpan: number;
  size: Readonly<{ minHeight: number; width: number }>;
}>;

export type TableLockState = Readonly<{
  borderBottomLocked: boolean;
  borderLeftLocked: boolean;
  borderNoneLocked: boolean;
  borderOuterLocked: boolean;
  borderRightLocked: boolean;
  borderTopLocked: boolean;
  cellFormatLocked: boolean;
  columnDeleteLocked: boolean;
  columnInsertAfterLocked: boolean;
  columnInsertBeforeLocked: boolean;
  columnInsertLocked: boolean;
  rowDeleteLocked: boolean;
  rowInsertAfterLocked: boolean;
  rowInsertBeforeLocked: boolean;
  selectionContentLocked: boolean;
  sortLocked: boolean;
  splitCellColumnsLocked: boolean;
  splitCellRowsLocked: boolean;
  tableContainsLocked: boolean;
  tableLocked: boolean;
  unmergeLocked: boolean;
}>;

export const UNLOCKED_TABLE_LOCK_STATE: TableLockState = Object.freeze({
  borderBottomLocked: false,
  borderLeftLocked: false,
  borderNoneLocked: false,
  borderOuterLocked: false,
  borderRightLocked: false,
  borderTopLocked: false,
  cellFormatLocked: false,
  columnDeleteLocked: false,
  columnInsertAfterLocked: false,
  columnInsertBeforeLocked: false,
  columnInsertLocked: false,
  rowDeleteLocked: false,
  rowInsertAfterLocked: false,
  rowInsertBeforeLocked: false,
  selectionContentLocked: false,
  sortLocked: false,
  splitCellColumnsLocked: false,
  splitCellRowsLocked: false,
  tableContainsLocked: false,
  tableLocked: false,
  unmergeLocked: false,
});

export type TableResizeTarget =
  | Readonly<{
      colIndex: number;
      height?: never;
      rowIndex?: never;
      widths?: readonly number[];
    }>
  | Readonly<{
      colIndex?: never;
      height: number;
      rowIndex: number;
      widths?: never;
    }>;

export type TableColumnResize = Readonly<{
  colIndex: number;
  width: number;
}>;

export type TableResize =
  | Readonly<{
      columns: readonly [TableColumnResize, ...TableColumnResize[]];
      height?: never;
      rowIndex?: never;
    }>
  | Readonly<{
      columns?: never;
      height: number;
      rowIndex: number;
    }>;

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
  return count;
}

export { TablePlugin as BaseTablePlugin };

export const BaseTableRowPlugin = definePlugin({
  __nodeType: pluginNodeType<TableRowElement>(),
  dom: { element: () => ({ tag: 'tr' }) },
  key: 'tr',
  node: { content: '(td|th)+', type: 'tr' },
  options: defaultTableOptions,
});

export const BaseTableCellPlugin = definePlugin({
  __nodeType: pluginNodeType<TableCellElement>(),
  dom: { element: (el) => ({ tag: el.type === 'th' ? 'th' : 'td' }) },
  key: 'td',
  node: { content: 'block+', type: 'td' },
  options: defaultTableOptions,
});
