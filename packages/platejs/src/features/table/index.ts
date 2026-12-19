import {
  definePlugin,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  pluginNodeType,
  SelectionApi,
  type Transaction,
} from '../../core';
import {
  applySlotDuplicateColumnInTx,
  applySlotDuplicateRowInTx,
  applySlotInsertColumnInTx,
  applySlotInsertRowInTx,
  applySlotMergeInTx,
  applySlotMoveColumnInTx,
  applySlotMoveRowInTx,
  applySlotRemoveColumnsInTx,
  applySlotRemoveRowsInTx,
  buildTableSlotGrid,
  expandUncrossedTableRect,
  handleTableTxCommand,
  type TableSlotCell,
  type TableSlotGrid,
  type TableSlotRect,
} from './grid-ops.internal';

const MAX_TABLE_SPAN = 1000;
const MAX_TABLE_GRID_CELLS = 250_000;

/** Inclusive row and column coordinate bounds within a table grid. */
export interface TableRect {
  readonly endCol: number;
  readonly endRow: number;
  readonly startCol: number;
  readonly startRow: number;
}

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

interface TableSchemaLike {
  readonly element?: (type: string) => unknown;
  readonly nodes?: ReadonlyMap<string, unknown> | ReadonlySet<string>;
}

function resolveSchemaTableTypes(schema?: TableSchemaLike): {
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

function inferTableRowAndCellTypes(table: ElementNode): {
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

/** Target options for inserting, deleting, or selecting a table row or column. */
export interface TableAxisCommandOptions {
  readonly at?: Path;
  readonly before?: boolean;
  readonly index?: number;
  readonly [key: string]: unknown;
}

/** Configuration options for the table, row, and cell plugins. */
export interface TablePluginOptions {
  readonly component?: unknown;
  readonly defaultTableWidth?: number;
  readonly minColumnWidth?: number;
  readonly [key: string]: unknown;
}

const defaultTableOptions: TablePluginOptions = {};

function findTableAndCellInEditor(
  editor: Editor,
  path: Path,
  root?: string
): {
  readonly cell: TableCellElement;
  readonly cellPath: Path;
  readonly colIdx: number;
  readonly rowIdx: number;
  readonly table: TableElement;
  readonly tablePath: Path;
} | null {
  for (let depth = path.length; depth >= 1; depth -= 1) {
    const prefix = path.slice(0, depth);
    const node = editor.read.node(prefix, root);
    if (node && isElementNode(node) && isCellElement(node)) {
      if (depth < 3) return null;
      const tablePath = prefix.slice(0, depth - 2);
      const tableNode = editor.read.node(tablePath, root);
      if (
        !tableNode ||
        !isElementNode(tableNode) ||
        tableNode.type !== 'table'
      ) {
        return null;
      }
      return {
        cell: node as TableCellElement,
        cellPath: prefix,
        colIdx: prefix[depth - 1],
        rowIdx: prefix[depth - 2],
        table: tableNode as TableElement,
        tablePath,
      };
    }
  }
  return null;
}

function readTableCellInfo(
  editor: Editor,
  target?: unknown
): TableCellInfo | null {
  const sel = editor.read.selection();
  let root: string | undefined =
    sel && 'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;
  let path: Path | null = null;
  let rawTarget = target;
  if (
    target &&
    typeof target === 'object' &&
    !Array.isArray(target) &&
    'at' in target
  ) {
    const obj = target as Readonly<{ at?: unknown; root?: unknown }>;
    rawTarget = obj.at;
    if (typeof obj.root === 'string') {
      ({ root } = obj);
    }
  }
  if (Array.isArray(rawTarget)) {
    path = rawTarget as Path;
  } else if (rawTarget && typeof rawTarget === 'object') {
    const entry = editor.read.nodes.get(rawTarget as ElementNode, root);
    if (entry) {
      [, path] = entry;
    } else {
      const { roots } = editor.read.value();
      if (roots) {
        for (const rootName of Object.keys(roots)) {
          if (!Object.hasOwn(roots, rootName)) continue;
          const rootEntry = editor.read.nodes.get(
            rawTarget as ElementNode,
            rootName
          );
          if (rootEntry) {
            [, path] = rootEntry;
            root = rootName;
            break;
          }
        }
      }
    }
  } else if (sel?.kind === 'text') {
    ({ path } = sel.anchor);
  } else if (sel?.kind === 'node' && sel.paths.length > 0) {
    path = sel.paths[0];
  } else if (sel?.kind === 'grid') {
    path = [...sel.tablePath, sel.anchorCell[0], sel.anchorCell[1]];
  }
  if (!path) return null;
  const found = findTableAndCellInEditor(editor, path, root);
  if (!found) return null;

  const map = TableMap.get(found.table);
  let logicalCol = found.colIdx;
  let seenInRow = 0;
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (map.cellRows[ord] !== found.rowIdx) continue;
    if (seenInRow === found.colIdx) {
      logicalCol = map.cellCols[ord];
      break;
    }
    seenInRow += 1;
  }

  const colSpan = getColSpan(found.cell);
  const rowSpan = getRowSpan(found.cell);
  const { borderStyle } = found.table;
  const resolveBorder = (dir: BorderDirection) => {
    const explicit = found.cell.borders?.[dir];
    const visible = isCellBorderEdgeVisible(found.cell, dir, borderStyle);
    if (!visible) {
      return {
        color: explicit?.color ?? '',
        style: explicit?.style ?? 'none',
        width: 0,
      };
    }
    return {
      color: explicit?.color ?? '',
      style: explicit?.style ?? 'solid',
      width:
        typeof explicit?.width === 'number' && explicit.width > 0
          ? explicit.width
          : 1,
    };
  };

  const rows = getTableRows(found.table);
  const rowNode = rows[found.rowIdx];
  const rawHeight =
    rowNode &&
    typeof rowNode.height === 'number' &&
    Number.isFinite(rowNode.height) &&
    rowNode.height > 0
      ? rowNode.height
      : undefined;
  const minHeight = rowSpan === 1 ? rawHeight : undefined;

  let width = 0;
  const colWidths = found.table.columnWidths;
  if (Array.isArray(colWidths) && colWidths.length >= logicalCol + colSpan) {
    let total = 0;
    let allFinite = true;
    for (let c = logicalCol; c < logicalCol + colSpan; c += 1) {
      const w = colWidths[c];
      if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
        total += w;
      } else {
        allFinite = false;
        break;
      }
    }
    if (allFinite) width = total;
  }

  return {
    borders: {
      bottom: resolveBorder('bottom'),
      left: resolveBorder('left'),
      right: resolveBorder('right'),
      top: resolveBorder('top'),
    },
    col: logicalCol,
    colSpan,
    entry: [found.cell, found.cellPath],
    ...(root ? { root } : {}),
    row: found.rowIdx,
    rowSpan,
    size: {
      ...(minHeight !== undefined ? { minHeight } : {}),
      width,
    },
  };
}

function readTableSelectionInfo(editor: Editor): TableSelection | null {
  const sel = editor.read.selection();
  if (!sel) return null;
  const root =
    'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;

  if (sel.kind === 'node' || sel.kind === 'grid') {
    const rawGridPaths: readonly Path[] = (() => {
      if (sel.kind === 'node') return sel.paths;
      if (
        'paths' in sel &&
        Array.isArray((sel as { readonly paths?: unknown }).paths) &&
        (sel as { readonly paths: readonly Path[] }).paths.length > 0
      ) {
        return (sel as { readonly paths: readonly Path[] }).paths;
      }
      const minR = Math.min(sel.anchorCell[0], sel.focusCell[0]);
      const maxR = Math.max(sel.anchorCell[0], sel.focusCell[0]);
      const minC = Math.min(sel.anchorCell[1], sel.focusCell[1]);
      const maxC = Math.max(sel.anchorCell[1], sel.focusCell[1]);
      const derived: Path[] = [];
      for (let r = minR; r <= maxR; r += 1) {
        for (let c = minC; c <= maxC; c += 1) {
          derived.push([...sel.tablePath, r, c]);
        }
      }
      return derived;
    })();
    if (rawGridPaths.length === 0) return null;

    const resolveTableForPath = (
      path: Path
    ): readonly [TableElement, Path] | null => {
      for (let depth = path.length; depth >= 1; depth -= 1) {
        const prefix = path.slice(0, depth);
        const node = editor.read.node(prefix, root);
        if (node && isElementNode(node) && node.type === 'table') {
          return [node as TableElement, prefix];
        }
      }
      return null;
    };

    const firstTable =
      sel.kind === 'grid'
        ? (() => {
            const node = editor.read.node(sel.tablePath, root);
            return node && isElementNode(node) && node.type === 'table'
              ? ([node as TableElement, sel.tablePath] as const)
              : resolveTableForPath(rawGridPaths[0]);
          })()
        : resolveTableForPath(rawGridPaths[0]);
    if (!firstTable) return null;
    const [table, tablePath] = firstTable;
    const tablePathLen = tablePath.length;

    for (let i = 1; i < rawGridPaths.length; i += 1) {
      const path = rawGridPaths[i];
      if (path.length < tablePathLen) return null;
      for (let depth = 0; depth < tablePathLen; depth += 1) {
        if (path[depth] !== tablePath[depth]) return null;
      }
      if (path.length > tablePathLen + 2) {
        const entry = resolveTableForPath(path);
        if (
          !entry ||
          entry[1].length !== tablePathLen ||
          entry[1].some((v, idx) => v !== tablePath[idx])
        ) {
          return null;
        }
      }
    }

    type ResolvedCell = {
      readonly cell: TableCellElement;
      readonly colIdx: number;
      readonly path: Path;
      readonly rowIdx: number;
    };
    const cellsForPath = (path: Path): ResolvedCell[] => {
      if (path.length === tablePathLen) {
        const all: ResolvedCell[] = [];
        for (let r = 0; r < table.children.length; r += 1) {
          const rowNode = table.children[r];
          if (!rowNode || !isElementNode(rowNode) || !isTableRowNode(rowNode)) {
            continue;
          }
          for (let c = 0; c < rowNode.children.length; c += 1) {
            const cellNode = rowNode.children[c];
            if (
              !cellNode ||
              !isElementNode(cellNode) ||
              !isCellElement(cellNode)
            ) {
              continue;
            }
            all.push({
              cell: cellNode as TableCellElement,
              colIdx: c,
              path: [...tablePath, r, c],
              rowIdx: r,
            });
          }
        }
        return all;
      }
      const relLen = path.length - tablePathLen;
      if (relLen === 1) {
        const r = path[tablePathLen];
        const rowNode = table.children[r];
        if (!rowNode || !isElementNode(rowNode) || !isTableRowNode(rowNode)) {
          return [];
        }
        const rowCells: ResolvedCell[] = [];
        for (let c = 0; c < rowNode.children.length; c += 1) {
          const cellNode = rowNode.children[c];
          if (
            !cellNode ||
            !isElementNode(cellNode) ||
            !isCellElement(cellNode)
          ) {
            continue;
          }
          rowCells.push({
            cell: cellNode as TableCellElement,
            colIdx: c,
            path: [...tablePath, r, c],
            rowIdx: r,
          });
        }
        return rowCells;
      }
      const r = path[tablePathLen];
      const c = path[tablePathLen + 1];
      const rowNode = table.children[r];
      if (!rowNode || !isElementNode(rowNode) || !isTableRowNode(rowNode)) {
        return [];
      }
      const cellNode = rowNode.children[c];
      if (!cellNode || !isElementNode(cellNode) || !isCellElement(cellNode)) {
        return [];
      }
      return [
        {
          cell: cellNode as TableCellElement,
          colIdx: c,
          path: [...tablePath, r, c],
          rowIdx: r,
        },
      ];
    };

    const byCoord = new Map<string, ResolvedCell>();
    for (const path of rawGridPaths) {
      const pathCells = cellsForPath(path);
      if (pathCells.length === 0) return null;
      for (const entry of pathCells) {
        byCoord.set(`${entry.rowIdx}:${entry.colIdx}`, entry);
      }
    }
    const sortedCells = Array.from(byCoord.values()).sort(
      (a, b) => a.rowIdx - b.rowIdx || a.colIdx - b.colIdx
    );
    if (sortedCells.length === 0) return null;

    const anchorPath =
      'anchorPath' in sel && Array.isArray(sel.anchorPath)
        ? (sel.anchorPath as Path)
        : sel.kind === 'grid'
          ? ([...tablePath, sel.anchorCell[0], sel.anchorCell[1]] as Path)
          : rawGridPaths[0];
    const focusPath =
      'focusPath' in sel && Array.isArray(sel.focusPath)
        ? (sel.focusPath as Path)
        : sel.kind === 'grid'
          ? ([...tablePath, sel.focusCell[0], sel.focusCell[1]] as Path)
          : rawGridPaths.at(-1);
    const anchorCell = cellsForPath(anchorPath)[0] ?? sortedCells[0];
    const focusList = focusPath ? cellsForPath(focusPath) : [];
    const focusCell = focusList.at(-1) ?? sortedCells.at(-1);
    if (!focusCell) return null;

    const tableKey = editor.read.key(table, root);
    const anchorKey = editor.read.key(anchorCell.cell, root);
    const focusKey = editor.read.key(focusCell.cell, root);
    if (tableKey === null || anchorKey === null || focusKey === null) {
      return null;
    }

    let minRow = Number.POSITIVE_INFINITY;
    let maxRow = Number.NEGATIVE_INFINITY;
    let minCol = Number.POSITIVE_INFINITY;
    let maxCol = Number.NEGATIVE_INFINITY;
    for (const entry of sortedCells) {
      if (entry.rowIdx < minRow) minRow = entry.rowIdx;
      if (entry.rowIdx > maxRow) maxRow = entry.rowIdx;
      if (entry.colIdx < minCol) minCol = entry.colIdx;
      if (entry.colIdx > maxCol) maxCol = entry.colIdx;
    }

    let expectedCount = 0;
    for (let r = minRow; r <= maxRow; r += 1) {
      const rowNode = table.children[r];
      if (!rowNode || !isElementNode(rowNode) || !isTableRowNode(rowNode)) {
        continue;
      }
      for (let c = minCol; c <= maxCol; c += 1) {
        const cellNode = rowNode.children[c];
        if (cellNode && isElementNode(cellNode) && isCellElement(cellNode)) {
          expectedCount += 1;
        }
      }
    }

    return {
      anchor: anchorKey,
      bounds: { maxCol, maxRow, minCol, minRow },
      cells: sortedCells.map((entry) => [entry.cell, entry.path] as const),
      focus: focusKey,
      rectangular: sortedCells.length === expectedCount,
      ...(root ? { root } : {}),
      table: [table, tablePath],
      tableKey,
    };
  }

  if (sel.kind !== 'text') {
    return null;
  }
  const anchorPath: Path = sel.anchor.path;
  const focusPath: Path = sel.focus.path;

  const anchorFound = findTableAndCellInEditor(editor, anchorPath, root);
  const focusFound = findTableAndCellInEditor(editor, focusPath, root);
  if (!anchorFound || !focusFound) return null;
  if (
    anchorFound.tablePath.length !== focusFound.tablePath.length ||
    anchorFound.tablePath.some((v, i) => v !== focusFound.tablePath[i])
  ) {
    return null;
  }
  const { table, tablePath } = anchorFound;
  const tableKey = editor.read.key(table, root);
  const anchorKey = editor.read.key(anchorFound.cell, root);
  const focusKey = editor.read.key(focusFound.cell, root);
  if (tableKey === null || anchorKey === null || focusKey === null) {
    return null;
  }

  const minRow = Math.min(anchorFound.rowIdx, focusFound.rowIdx);
  const maxRow = Math.max(anchorFound.rowIdx, focusFound.rowIdx);
  const minCol = Math.min(anchorFound.colIdx, focusFound.colIdx);
  const maxCol = Math.max(anchorFound.colIdx, focusFound.colIdx);

  const cells: Array<readonly [TableCellElement, Path]> = [];
  for (let r = minRow; r <= maxRow; r += 1) {
    const rowNode = table.children[r];
    if (!rowNode || !isElementNode(rowNode) || !isTableRowNode(rowNode)) {
      continue;
    }
    for (let c = minCol; c <= maxCol; c += 1) {
      const cellNode = rowNode.children[c];
      if (!cellNode || !isElementNode(cellNode) || !isCellElement(cellNode)) {
        continue;
      }
      cells.push([cellNode as TableCellElement, [...tablePath, r, c]]);
    }
  }
  if (cells.length === 0) return null;

  return {
    anchor: anchorKey,
    bounds: { maxCol, maxRow, minCol, minRow },
    cells,
    focus: focusKey,
    rectangular: true,
    ...(root ? { root } : {}),
    table: [table, tablePath],
    tableKey,
  };
}

function defaultBorderVisible(
  borderStyle: TableBorderStyle | undefined,
  direction: BorderDirection
): boolean {
  if (borderStyle === 'none') return false;
  if (borderStyle === 'horizontal') {
    return direction === 'top' || direction === 'bottom';
  }
  return true;
}

function isCellBorderEdgeVisible(
  cell: TableCellElement,
  direction: BorderDirection,
  borderStyle: TableBorderStyle | undefined
): boolean {
  const explicit = cell.borders?.[direction];
  if (explicit && typeof explicit.width === 'number') {
    return explicit.width > 0;
  }
  return defaultBorderVisible(borderStyle, direction);
}

function summarizeBorderVisibility(
  values: readonly boolean[]
): TableBorderState {
  if (values.length === 0) return false;
  if (values.every(Boolean)) return true;
  if (values.every((v) => !v)) return false;
  return 'mixed';
}

function directionsForBorderTarget(
  row: number,
  col: number,
  rowSpan: number,
  colSpan: number,
  bounds: Readonly<{
    maxCol: number;
    maxRow: number;
    minCol: number;
    minRow: number;
  }>,
  target: TableBorderTarget
): BorderDirection[] {
  if (target === 'all') return ['top', 'right', 'bottom', 'left'];
  const dirs: BorderDirection[] = [];
  if ((target === 'top' || target === 'outer') && row === bounds.minRow) {
    dirs.push('top');
  }
  if (
    (target === 'right' || target === 'outer') &&
    col + colSpan - 1 === bounds.maxCol
  ) {
    dirs.push('right');
  }
  if (
    (target === 'bottom' || target === 'outer') &&
    row + rowSpan - 1 === bounds.maxRow
  ) {
    dirs.push('bottom');
  }
  if ((target === 'left' || target === 'outer') && col === bounds.minCol) {
    dirs.push('left');
  }
  return dirs;
}

interface BorderTargetScope {
  readonly bounds: Readonly<{
    maxCol: number;
    maxRow: number;
    minCol: number;
    minRow: number;
  }>;
  readonly cells: ReadonlyArray<
    Readonly<{
      cell: TableCellElement;
      col: number;
      colSpan: number;
      path: Path;
      row: number;
      rowSpan: number;
    }>
  >;
  readonly root?: string;
  readonly table: TableElement;
  readonly tablePath: Path;
}

function resolveBorderTargetScope(
  editor: Editor,
  at?: unknown
): BorderTargetScope | null {
  const tableSel = at === undefined ? readTableSelectionInfo(editor) : null;
  if (tableSel && tableSel.cells.length > 0) {
    const [table, tablePath] = tableSel.table;
    const map = TableMap.get(table);
    const cells: Array<{
      cell: TableCellElement;
      col: number;
      colSpan: number;
      path: Path;
      row: number;
      rowSpan: number;
    }> = [];
    for (const [cell, cellPath] of tableSel.cells) {
      const physRow = cellPath[tablePath.length] ?? 0;
      const physCol = cellPath[tablePath.length + 1] ?? 0;
      let logicalRow = physRow;
      let logicalCol = physCol;
      let seenInRow = 0;
      for (let ord = 0; ord < map.cellCount; ord += 1) {
        if (map.cellRows[ord] !== physRow) continue;
        if (seenInRow === physCol) {
          logicalRow = map.cellRows[ord];
          logicalCol = map.cellCols[ord];
          break;
        }
        seenInRow += 1;
      }
      cells.push({
        cell,
        col: logicalCol,
        colSpan: getColSpan(cell),
        path: cellPath,
        row: logicalRow,
        rowSpan: getRowSpan(cell),
      });
    }
    let minRow = Number.POSITIVE_INFINITY;
    let maxRow = Number.NEGATIVE_INFINITY;
    let minCol = Number.POSITIVE_INFINITY;
    let maxCol = Number.NEGATIVE_INFINITY;
    for (const entry of cells) {
      if (entry.row < minRow) minRow = entry.row;
      if (entry.row + entry.rowSpan - 1 > maxRow) {
        maxRow = entry.row + entry.rowSpan - 1;
      }
      if (entry.col < minCol) minCol = entry.col;
      if (entry.col + entry.colSpan - 1 > maxCol) {
        maxCol = entry.col + entry.colSpan - 1;
      }
    }
    return {
      bounds: { maxCol, maxRow, minCol, minRow },
      cells,
      ...(tableSel.root ? { root: tableSel.root } : {}),
      table,
      tablePath,
    };
  }

  const cellInfo = readTableCellInfo(editor, at);
  if (!cellInfo) return null;
  const cellPath = cellInfo.entry[1];
  if (cellPath.length < 3) return null;
  const tablePath = cellPath.slice(0, -2);
  const tableNode = editor.read.node(tablePath, cellInfo.root);
  if (!tableNode || !isElementNode(tableNode)) return null;
  const table = tableNode as TableElement;
  const map = TableMap.get(table);
  let logicalCol = cellInfo.col;
  let seenInRow = 0;
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (map.cellRows[ord] !== cellInfo.row) continue;
    if (seenInRow === cellInfo.col) {
      logicalCol = map.cellCols[ord];
      break;
    }
    seenInRow += 1;
  }
  const entry = {
    cell: cellInfo.entry[0],
    col: logicalCol,
    colSpan: cellInfo.colSpan,
    path: cellPath,
    row: cellInfo.row,
    rowSpan: cellInfo.rowSpan,
  };
  return {
    bounds: {
      maxCol: entry.col + entry.colSpan - 1,
      maxRow: entry.row + entry.rowSpan - 1,
      minCol: entry.col,
      minRow: entry.row,
    },
    cells: [entry],
    ...(cellInfo.root ? { root: cellInfo.root } : {}),
    table,
    tablePath,
  };
}

type PhysicalBorderTarget = Readonly<{
  cell: TableCellElement;
  direction: BorderDirection;
  path: Path;
}>;

function resolvePhysicalBorderTargets(
  table: TableElement,
  tablePath: Path,
  row: number,
  col: number,
  rowSpan: number,
  colSpan: number,
  cell: TableCellElement,
  cellPath: Path,
  direction: BorderDirection
): PhysicalBorderTarget[] {
  if (direction === 'top' && row > 0) {
    const map = TableMap.get(table);
    const out: PhysicalBorderTarget[] = [];
    const seen = new Set<string>();
    const rowCounts = new Map<number, number>();
    for (let ord = 0; ord < map.cellCount; ord += 1) {
      const r = map.cellRows[ord];
      const physCol = rowCounts.get(r) ?? 0;
      rowCounts.set(r, physCol + 1);
      const c = map.cellCols[ord];
      const rs = map.cellRowSpans[ord];
      const cs = map.cellColSpans[ord];
      if (r + rs === row && c < col + colSpan && c + cs > col) {
        const path = [...tablePath, r, physCol];
        const key = path.join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        const rowNode = table.children[r];
        const targetCell =
          rowNode && isElementNode(rowNode) ? rowNode.children[physCol] : null;
        if (targetCell && isElementNode(targetCell)) {
          out.push({
            cell: targetCell as TableCellElement,
            direction: 'bottom',
            path,
          });
        }
      }
    }
    return out.length > 0 ? out : [{ cell, direction, path: cellPath }];
  }
  if (direction === 'left' && col > 0) {
    const map = TableMap.get(table);
    const out: PhysicalBorderTarget[] = [];
    const seen = new Set<string>();
    const rowCounts = new Map<number, number>();
    for (let ord = 0; ord < map.cellCount; ord += 1) {
      const r = map.cellRows[ord];
      const physCol = rowCounts.get(r) ?? 0;
      rowCounts.set(r, physCol + 1);
      const c = map.cellCols[ord];
      const rs = map.cellRowSpans[ord];
      const cs = map.cellColSpans[ord];
      if (c + cs === col && r < row + rowSpan && r + rs > row) {
        const path = [...tablePath, r, physCol];
        const key = path.join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        const rowNode = table.children[r];
        const targetCell =
          rowNode && isElementNode(rowNode) ? rowNode.children[physCol] : null;
        if (targetCell && isElementNode(targetCell)) {
          out.push({
            cell: targetCell as TableCellElement,
            direction: 'right',
            path,
          });
        }
      }
    }
    return out.length > 0 ? out : [{ cell, direction, path: cellPath }];
  }
  return [{ cell, direction, path: cellPath }];
}

function readTableBorderStates(
  editor: Editor,
  at?: unknown
): TableBorderStates {
  const scope = resolveBorderTargetScope(editor, at);
  if (!scope) {
    return {
      bottom: true,
      left: true,
      none: false,
      outer: true,
      right: true,
      top: true,
    };
  }
  const style = scope.table.borderStyle;
  const collect = (target: TableBorderTarget): boolean[] => {
    const out: boolean[] = [];
    for (const item of scope.cells) {
      for (const dir of directionsForBorderTarget(
        item.row,
        item.col,
        item.rowSpan,
        item.colSpan,
        scope.bounds,
        target
      )) {
        const physicalTargets = resolvePhysicalBorderTargets(
          scope.table,
          scope.tablePath,
          item.row,
          item.col,
          item.rowSpan,
          item.colSpan,
          item.cell,
          item.path,
          dir
        );
        for (const physical of physicalTargets) {
          out.push(
            isCellBorderEdgeVisible(physical.cell, physical.direction, style)
          );
        }
      }
    }
    return out;
  };
  const all = collect('all');
  return {
    bottom: summarizeBorderVisibility(collect('bottom')),
    left: summarizeBorderVisibility(collect('left')),
    none: all.length > 0 && all.every((v) => !v),
    outer: summarizeBorderVisibility(collect('outer')),
    right: summarizeBorderVisibility(collect('right')),
    top: summarizeBorderVisibility(collect('top')),
  };
}

function computeEqualTableColumnWidths(
  columnCount: number,
  targetWidth: number,
  minColumnWidth = 1
): number[] {
  const minimum =
    typeof minColumnWidth === 'number' &&
    Number.isFinite(minColumnWidth) &&
    minColumnWidth > 0
      ? minColumnWidth
      : 1;
  const total = Math.max(
    Math.round(targetWidth),
    Math.ceil(minimum) * columnCount
  );
  const base = Math.floor(total / columnCount);
  const remainder = total - base * columnCount;
  return Array.from(
    { length: columnCount },
    (_, index) => base + (index < remainder ? 1 : 0)
  );
}

function roundMeasuredTableColumnWidths(
  measured: readonly number[],
  storedWidths: ReadonlyArray<number | null> | undefined
): number[] {
  let acc = 0;
  let prev = 0;
  return measured.map((width, index) => {
    const explicit = storedWidths?.[index];
    if (
      typeof explicit === 'number' &&
      Number.isFinite(explicit) &&
      explicit > 0
    ) {
      return explicit;
    }
    acc += width;
    const next = Math.floor(acc);
    const rounded = Math.max(1, next - prev);
    prev = next;
    return rounded;
  });
}

/** Measures rendered column widths from a DOM table element (`colgroup` or content rows). */
export function measureDomColumnWidths(
  tableEl: {
    readonly querySelectorAll?: (sel: string) => Iterable<unknown>;
  },
  columnCount: number
): number[] | null {
  if (columnCount <= 0 || !tableEl?.querySelectorAll) return null;

  const cols = Array.from(
    tableEl.querySelectorAll(':scope > colgroup > col')
  ) as Array<{
    readonly getBoundingClientRect?: () => { readonly width: number };
    readonly style?: { readonly width?: string };
  }>;
  if (cols.length >= columnCount) {
    const widths: number[] = [];
    let valid = true;
    for (let i = 0; i < columnCount; i += 1) {
      const rectW = cols[i]?.getBoundingClientRect?.().width ?? 0;
      const styleW = Number.parseFloat(cols[i]?.style?.width ?? '');
      const w =
        rectW > 0 ? rectW : Number.isFinite(styleW) && styleW > 0 ? styleW : 0;
      if (w <= 0) {
        valid = false;
        break;
      }
      widths.push(w);
    }
    if (valid) return widths;
  }

  const rows = Array.from(tableEl.querySelectorAll('tr')) as Array<{
    readonly cells?: Iterable<{
      readonly colSpan?: number;
      readonly getBoundingClientRect?: () => { readonly width: number };
    }>;
    readonly getAttribute?: (name: string) => string | null;
  }>;
  for (const row of rows) {
    if (
      row.getAttribute?.('data-editor-page-gap-row') === 'true' ||
      row.getAttribute?.('data-editor-page-header-mirror') === 'true'
    ) {
      continue;
    }
    const cells = row.cells ? Array.from(row.cells) : [];
    if (
      cells.length === columnCount &&
      cells.every((c) => (c.colSpan || 1) === 1)
    ) {
      const widths = cells.map((c) => c.getBoundingClientRect?.().width ?? 0);
      if (widths.every((w) => w > 0)) return widths;
    }
  }
  for (const row of rows) {
    if (
      row.getAttribute?.('data-editor-page-gap-row') === 'true' ||
      row.getAttribute?.('data-editor-page-header-mirror') === 'true'
    ) {
      continue;
    }
    const cells = row.cells ? Array.from(row.cells) : [];
    const widths: number[] = [];
    for (const cell of cells) {
      const span = Math.max(1, cell.colSpan || 1);
      const w = (cell.getBoundingClientRect?.().width ?? 0) / span;
      for (let s = 0; s < span; s += 1) widths.push(w);
    }
    if (widths.length === columnCount && widths.every((w) => w > 0)) {
      return widths;
    }
  }
  return null;
}

function measureDomTableWidthsFromEditor(
  editor: Editor,
  table: ElementNode,
  tablePath: Path,
  columnCount: number
): number[] | null {
  if (columnCount <= 0) return null;
  const domApi = (
    editor as unknown as {
      readonly api?: {
        readonly dom?: {
          readonly resolveDOMNode?: (target: unknown) => unknown;
        };
      };
    }
  ).api?.dom;
  if (!domApi?.resolveDOMNode) return null;
  const raw =
    domApi.resolveDOMNode(table) ?? domApi.resolveDOMNode(tablePath) ?? null;
  if (!raw || typeof raw !== 'object') return null;
  const host = raw as {
    readonly querySelector?: (sel: string) => unknown;
    readonly querySelectorAll?: (sel: string) => Iterable<unknown>;
    readonly tagName?: string;
  };
  const tableEl = (
    host.tagName?.toUpperCase() === 'TABLE'
      ? host
      : host.querySelector?.('table')
  ) as {
    readonly querySelectorAll?: (sel: string) => Iterable<unknown>;
  } | null;
  if (!tableEl) return null;
  return measureDomColumnWidths(tableEl, columnCount);
}

function resolveLogicalColForAstCell(
  table: ElementNode,
  physRow: number,
  physCol: number
): number {
  const map = TableMap.get(table);
  let logicalRow = 0;
  let ordCursor = 0;
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!isElementNode(row) || !isTableRowNode(row)) continue;
    while (ordCursor < map.cellCount && map.cellRows[ordCursor] < logicalRow) {
      ordCursor += 1;
    }
    let elemIdx = 0;
    for (let c = 0; c < row.children.length; c += 1) {
      const child = row.children[c];
      if (!isElementNode(child)) continue;
      if (r === physRow && c === physCol) {
        if (
          ordCursor + elemIdx < map.cellCount &&
          map.cellRows[ordCursor + elemIdx] === logicalRow
        ) {
          return map.cellCols[ordCursor + elemIdx];
        }
        return physCol;
      }
      elemIdx += 1;
    }
    ordCursor += elemIdx;
    logicalRow += 1;
  }
  return physCol;
}

function spliceTableColumnWidthsInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  mode: 'delete' | 'insert',
  colIndex: number,
  root: string | undefined
): void {
  const tableEl = table as TableElement;
  const rawWidths = Array.isArray(tableEl.columnWidths)
    ? tableEl.columnWidths
    : Array.isArray(tableEl.colSizes)
      ? tableEl.colSizes
      : null;
  if (!rawWidths || rawWidths.length === 0) return;
  const nextWidths = [...rawWidths];
  if (mode === 'insert') {
    const insertAt = Math.max(0, Math.min(colIndex, nextWidths.length));
    const fallbackW =
      nextWidths[insertAt] ??
      nextWidths[Math.max(0, insertAt - 1)] ??
      nextWidths[0] ??
      0;
    nextWidths.splice(insertAt, 0, fallbackW);
  } else {
    if (colIndex < 0 || colIndex >= nextWidths.length) return;
    nextWidths.splice(colIndex, 1);
  }
  tx.setNodeProps(
    tablePath,
    {
      columnWidths: nextWidths,
      ...(Array.isArray(tableEl.colSizes) ? { colSizes: nextWidths } : {}),
    },
    root
  );
}

function applyDeleteColumnInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  colIndex: number,
  root: string | undefined
): boolean {
  const map = TableMap.get(table);
  if (map.width <= 1 || colIndex < 0 || colIndex >= map.width) return false;
  let removed = false;
  let rowIdx = 0;
  let ordCursor = 0;
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!isElementNode(row) || !isTableRowNode(row)) continue;
    while (ordCursor < map.cellCount && map.cellRows[ordCursor] < rowIdx) {
      ordCursor += 1;
    }
    const rowCells: Array<{
      readonly cell: ElementNode;
      readonly col: number;
      readonly colSpan: number;
      readonly physIdx: number;
    }> = [];
    for (let c = 0; c < row.children.length; c += 1) {
      const child = row.children[c];
      if (!isElementNode(child)) continue;
      if (ordCursor < map.cellCount && map.cellRows[ordCursor] === rowIdx) {
        rowCells.push({
          cell: child,
          col: map.cellCols[ordCursor],
          colSpan: map.cellColSpans[ordCursor],
          physIdx: c,
        });
        ordCursor += 1;
      }
    }
    const hit = rowCells.find(
      (entry) => entry.col <= colIndex && entry.col + entry.colSpan > colIndex
    );
    if (hit) {
      if (hit.colSpan > 1) {
        const nextSpan = hit.colSpan - 1;
        tx.setNodeProps(
          [...tablePath, r, hit.physIdx],
          { colSpan: nextSpan > 1 ? nextSpan : undefined },
          root
        );
        removed = true;
      } else if (row.children.length > 1) {
        tx.removeNodes([...tablePath, r], hit.physIdx, 1, root);
        removed = true;
      }
    }
    rowIdx += 1;
  }
  if (removed) {
    spliceTableColumnWidthsInTx(tx, table, tablePath, 'delete', colIndex, root);
  }
  return removed;
}

function applyInsertColumnInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  colIndex: number,
  root: string | undefined
): boolean {
  const { cellType } = inferTableRowAndCellTypes(table);
  const map = TableMap.get(table);
  let inserted = false;
  let rowIdx = 0;
  let ordCursor = 0;
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!isElementNode(row) || !isTableRowNode(row)) continue;
    while (ordCursor < map.cellCount && map.cellRows[ordCursor] < rowIdx) {
      ordCursor += 1;
    }
    const rowCells: Array<{
      readonly cell: ElementNode;
      readonly col: number;
      readonly colSpan: number;
      readonly physIdx: number;
    }> = [];
    for (let c = 0; c < row.children.length; c += 1) {
      const child = row.children[c];
      if (!isElementNode(child)) continue;
      if (ordCursor < map.cellCount && map.cellRows[ordCursor] === rowIdx) {
        rowCells.push({
          cell: child,
          col: map.cellCols[ordCursor],
          colSpan: map.cellColSpans[ordCursor],
          physIdx: c,
        });
        ordCursor += 1;
      }
    }
    const spanningInRow = rowCells.find(
      (entry) => entry.col < colIndex && entry.col + entry.colSpan > colIndex
    );
    if (spanningInRow) {
      tx.setNodeProps(
        [...tablePath, r, spanningInRow.physIdx],
        { colSpan: getColSpan(spanningInRow.cell) + 1 },
        root
      );
      inserted = true;
      rowIdx += 1;
      continue;
    }
    const occupyingOrd =
      colIndex > 0 && colIndex < map.width
        ? map.ordinalAt(rowIdx, colIndex)
        : -1;
    if (
      occupyingOrd >= 0 &&
      map.cellRows[occupyingOrd] < rowIdx &&
      map.cellCols[occupyingOrd] < colIndex &&
      map.cellCols[occupyingOrd] + map.cellColSpans[occupyingOrd] > colIndex
    ) {
      inserted = true;
      rowIdx += 1;
      continue;
    }
    const firstAfter = rowCells.find((entry) => entry.col >= colIndex);
    const idx = firstAfter ? firstAfter.physIdx : row.children.length;
    const rowCellType = row.type === 'tableRow' ? 'tableCell' : cellType;
    tx.insertNodes(
      [...tablePath, r],
      idx,
      [createEmptyCell('', rowCellType)],
      root
    );
    inserted = true;
    rowIdx += 1;
  }
  if (inserted) {
    spliceTableColumnWidthsInTx(tx, table, tablePath, 'insert', colIndex, root);
  }
  return inserted;
}

function clearTableCellsInTx(
  tx: Transaction,
  ed: Editor,
  atPath?: Path,
  onlyGrid = false
): boolean {
  const sel = ed.read.selection();
  if (onlyGrid && sel?.kind !== 'grid') return false;
  const tableSel = readTableSelectionInfo(ed);
  const targets: Array<{ readonly path: Path; readonly root?: string }> = [];
  if (tableSel && tableSel.cells.length > 0) {
    for (const [, cellPath] of tableSel.cells) {
      targets.push({ path: cellPath, root: tableSel.root });
    }
  } else if (!onlyGrid) {
    const cellInfo = readTableCellInfo(ed, atPath);
    if (cellInfo) {
      targets.push({ path: cellInfo.entry[1], root: cellInfo.root });
    }
  }
  if (targets.length === 0) return false;
  let cleared = false;
  for (const target of targets) {
    const liveCell = getNodeAtDoc(tx.getValue(), target.path, target.root);
    if (!liveCell || !isElementNode(liveCell)) continue;
    if (liveCell.children.length > 0) {
      tx.removeNodes(target.path, 0, liveCell.children.length, target.root);
    }
    tx.insertNodes(
      target.path,
      0,
      [{ children: [{ text: '' }], type: 'paragraph' }],
      target.root
    );
    cleared = true;
  }
  return cleared;
}

function resolveTableEntryForTarget(
  editor: Editor,
  at: unknown,
  root?: string
): readonly [TableElement, Path, string | undefined] | null {
  let candidatePath: Path | null = null;
  if (Array.isArray(at)) {
    candidatePath = at as Path;
  } else if (at && typeof at === 'object') {
    const found = editor.read.nodes.find({
      match: (node) => node === at,
      root,
    });
    if (found) candidatePath = found[1];
  }
  if (!candidatePath) return null;
  for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
    const prefix = candidatePath.slice(0, depth);
    const node = editor.read.node(prefix, root);
    if (node && isElementNode(node) && node.type === 'table') {
      return [node as TableElement, prefix, root];
    }
  }
  return null;
}

function isHeaderRowNode(row: unknown): boolean {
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

function computeTableLockState(
  editor: Editor,
  options?: Readonly<{ at?: unknown }>
): TableLockState {
  const lockPort = editor.getPort(LockPolicyPort);
  if (!lockPort) return UNLOCKED_TABLE_LOCK_STATE;

  const tableSel = readTableSelectionInfo(editor);
  const sel = editor.read.selection();
  const selRoot =
    sel && 'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;

  let targetTable: TableElement | null = null;
  let tablePath: Path | null = null;
  let root: string | undefined = tableSel?.root ?? selRoot;

  if (options?.at !== undefined) {
    const resolved = resolveTableEntryForTarget(editor, options.at, selRoot);
    if (resolved) {
      [targetTable, tablePath, root] = resolved;
    }
  } else if (tableSel) {
    [targetTable, tablePath] = tableSel.table;
    ({ root } = tableSel);
  } else {
    const cellInfo = readTableCellInfo(editor);
    if (cellInfo) {
      const resolved = resolveTableEntryForTarget(
        editor,
        cellInfo.entry[1],
        cellInfo.root
      );
      if (resolved) {
        [targetTable, tablePath, root] = resolved;
      }
    }
  }

  if (!targetTable || !tablePath) return UNLOCKED_TABLE_LOCK_STATE;

  const docRoot = root === 'main' ? undefined : root;
  const tableLocked = lockPort.isPathLocked(tablePath, docRoot);
  const tableContainsLocked =
    tableLocked ||
    lockPort.isPathLocked(tablePath, docRoot, { includeDescendants: true });

  if (!tableContainsLocked) return UNLOCKED_TABLE_LOCK_STATE;

  const map = TableMap.get(targetTable);
  const rows = getTableRows(targetTable);
  const rowCount = map.height;
  const colCount = map.width;

  const rowLockedAt = (rowIndex: number): boolean =>
    tableLocked || lockPort.isPathLocked([...tablePath, rowIndex], docRoot);
  const rowContainsLockedAt = (rowIndex: number): boolean =>
    tableLocked ||
    lockPort.isPathLocked([...tablePath, rowIndex], docRoot, {
      includeDescendants: true,
    });
  const anyRowLocked = tableLocked || rows.some((_, r) => rowLockedAt(r));

  type CellLockMeta = Readonly<{
    col: number;
    colSpan: number;
    containsLocked: boolean;
    isLocked: boolean;
    pathKey: string;
    row: number;
    rowSpan: number;
  }>;

  const allCells: CellLockMeta[] = [];
  const byPathKey = new Map<string, CellLockMeta>();
  const rowCounts = new Map<number, number>();
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    const r = map.cellRows[ord];
    const physCol = rowCounts.get(r) ?? 0;
    rowCounts.set(r, physCol + 1);
    const cellPath = [...tablePath, r, physCol];
    const pathKey = cellPath.join(',');
    const isLocked = tableLocked || lockPort.isPathLocked(cellPath, docRoot);
    const containsLocked =
      isLocked ||
      lockPort.isPathLocked(cellPath, docRoot, { includeDescendants: true });
    const meta: CellLockMeta = {
      col: map.cellCols[ord],
      colSpan: map.cellColSpans[ord],
      containsLocked,
      isLocked,
      pathKey,
      row: r,
      rowSpan: map.cellRowSpans[ord],
    };
    allCells.push(meta);
    byPathKey.set(pathKey, meta);
  }

  const sameTableSelection =
    tableSel !== null &&
    tableSel.table[1].length === tablePath.length &&
    tableSel.table[1].every((seg, idx) => seg === tablePath[idx]);
  const selectedCellMeta: CellLockMeta[] = [];
  if (sameTableSelection) {
    for (const [, cellPath] of tableSel.cells) {
      const meta = byPathKey.get(cellPath.join(','));
      if (meta) selectedCellMeta.push(meta);
    }
  } else {
    const cellInfo = readTableCellInfo(editor);
    if (cellInfo) {
      const meta = byPathKey.get(cellInfo.entry[1].join(','));
      if (meta) selectedCellMeta.push(meta);
    }
  }

  const hasSelected = selectedCellMeta.length > 0;
  const cellFormatLocked = selectedCellMeta.some((cell) => cell.isLocked);
  const selectionContentLocked = selectedCellMeta.some(
    (cell) => cell.containsLocked
  );

  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = Number.NEGATIVE_INFINITY;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = Number.NEGATIVE_INFINITY;
  const selectedRows = new Set<number>();
  const selectedCols = new Set<number>();
  for (const cell of selectedCellMeta) {
    minRow = Math.min(minRow, cell.row);
    maxRow = Math.max(maxRow, cell.row + cell.rowSpan - 1);
    minCol = Math.min(minCol, cell.col);
    maxCol = Math.max(maxCol, cell.col + cell.colSpan - 1);
    for (let r = cell.row; r < cell.row + cell.rowSpan; r += 1) {
      selectedRows.add(r);
    }
    for (let c = cell.col; c < cell.col + cell.colSpan; c += 1) {
      selectedCols.add(c);
    }
  }

  const rowBoundaryCrossesLockedSpan = (boundaryRow: number) =>
    tableLocked ||
    allCells.some(
      (cell) =>
        cell.isLocked &&
        cell.row < boundaryRow &&
        cell.row + cell.rowSpan - 1 >= boundaryRow
    );
  const colBoundaryCrossesLockedSpan = (boundaryCol: number) =>
    anyRowLocked ||
    allCells.some(
      (cell) =>
        cell.isLocked &&
        cell.col < boundaryCol &&
        cell.col + cell.colSpan - 1 >= boundaryCol
    );

  const rowInsertBeforeLocked = hasSelected
    ? minRow === 0
      ? tableLocked
      : rowBoundaryCrossesLockedSpan(minRow)
    : tableLocked;
  const rowInsertAfterLocked = hasSelected
    ? maxRow + 1 >= rowCount
      ? tableLocked
      : rowBoundaryCrossesLockedSpan(maxRow + 1)
    : tableLocked;
  const rowDeleteLocked =
    tableLocked ||
    (hasSelected && selectedRows.size >= rowCount && tableContainsLocked) ||
    [...selectedRows].some((r) => rowContainsLockedAt(r));

  const columnInsertLocked = anyRowLocked;
  const columnInsertBeforeLocked = hasSelected
    ? minCol === 0
      ? anyRowLocked
      : colBoundaryCrossesLockedSpan(minCol)
    : anyRowLocked;
  const columnInsertAfterLocked = hasSelected
    ? maxCol + 1 >= colCount
      ? anyRowLocked
      : colBoundaryCrossesLockedSpan(maxCol + 1)
    : anyRowLocked;
  const columnDeleteLocked =
    tableLocked ||
    (hasSelected && selectedCols.size >= colCount && tableContainsLocked) ||
    allCells.some((cell) => {
      if (!cell.containsLocked) return false;
      for (let c = cell.col; c < cell.col + cell.colSpan; c += 1) {
        if (selectedCols.has(c)) return true;
      }
      return false;
    });

  let leadingHeaderRows = 0;
  while (
    leadingHeaderRows < rows.length &&
    isHeaderRowNode(rows[leadingHeaderRows])
  ) {
    leadingHeaderRows += 1;
  }
  const sortLocked =
    tableLocked ||
    rows
      .slice(leadingHeaderRows)
      .some((_, idx) => rowContainsLockedAt(leadingHeaderRows + idx));

  const borderTopLocked =
    cellFormatLocked ||
    (hasSelected &&
      minRow > 0 &&
      allCells.some(
        (cell) =>
          cell.isLocked &&
          cell.row + cell.rowSpan === minRow &&
          cell.col <= maxCol &&
          cell.col + cell.colSpan - 1 >= minCol
      ));
  const borderLeftLocked =
    cellFormatLocked ||
    (hasSelected &&
      minCol > 0 &&
      allCells.some(
        (cell) =>
          cell.isLocked &&
          cell.col + cell.colSpan === minCol &&
          cell.row <= maxRow &&
          cell.row + cell.rowSpan - 1 >= minRow
      ));
  const unmergeLocked =
    tableLocked ||
    selectedCellMeta.some((cell) => {
      if (cell.colSpan === 1 && cell.rowSpan === 1) return false;
      if (cell.isLocked) return true;
      for (let r = cell.row; r < cell.row + cell.rowSpan; r += 1) {
        if (rowLockedAt(r)) return true;
      }
      return false;
    });
  const splitCellRowsLocked =
    tableLocked ||
    cellFormatLocked ||
    (hasSelected &&
      allCells.some(
        (cell) =>
          cell.isLocked &&
          cell.row <= minRow &&
          cell.row + cell.rowSpan - 1 >= minRow
      ));
  const splitCellColumnsLocked =
    tableLocked ||
    cellFormatLocked ||
    (hasSelected &&
      (rowLockedAt(minRow) ||
        allCells.some(
          (cell) =>
            cell.isLocked &&
            cell.col <= minCol &&
            cell.col + cell.colSpan - 1 >= minCol
        )));

  const borderRightLocked = cellFormatLocked;
  const borderBottomLocked = cellFormatLocked;
  const borderNoneLocked = borderTopLocked || borderLeftLocked;
  const borderOuterLocked = borderTopLocked || borderLeftLocked;

  return {
    borderBottomLocked,
    borderLeftLocked,
    borderNoneLocked,
    borderOuterLocked,
    borderRightLocked,
    borderTopLocked,
    cellFormatLocked,
    columnDeleteLocked,
    columnInsertAfterLocked,
    columnInsertBeforeLocked,
    columnInsertLocked,
    rowDeleteLocked,
    rowInsertAfterLocked,
    rowInsertBeforeLocked,
    selectionContentLocked,
    sortLocked,
    splitCellColumnsLocked,
    splitCellRowsLocked,
    tableContainsLocked,
    tableLocked,
    unmergeLocked,
  };
}

function canSplitTableCells(
  editor: Editor,
  options?: Readonly<{ at?: unknown; columns?: number; rows?: number }>
): boolean {
  const hasSubdivision =
    options?.rows !== undefined || options?.columns !== undefined;
  const tableSel =
    options?.at === undefined ? readTableSelectionInfo(editor) : null;
  const cells: TableCellElement[] =
    tableSel && tableSel.cells.length > 0
      ? tableSel.cells.map(([c]) => c)
      : (() => {
          const info = readTableCellInfo(editor, options?.at);
          return info ? [info.entry[0]] : [];
        })();
  if (cells.length === 0) return false;
  if (hasSubdivision) {
    const subRows = options?.rows ?? 1;
    const subCols = options?.columns ?? 1;
    if (
      !Number.isSafeInteger(subRows) ||
      !Number.isSafeInteger(subCols) ||
      subRows < 1 ||
      subCols < 1 ||
      (subRows === 1 && subCols === 1)
    ) {
      return false;
    }
    return (
      cells.length === 1 &&
      getColSpan(cells[0]) === 1 &&
      getRowSpan(cells[0]) === 1
    );
  }
  return cells.some((c) => getColSpan(c) > 1 || getRowSpan(c) > 1);
}

/** Headless plugin defining table row nodes inside table elements. */
export const BaseTableRowPlugin = definePlugin({
  __nodeType: pluginNodeType<TableRowElement>(),
  dom: { element: () => ({ tag: 'tr' }) },
  key: 'tableRow',
  node: { content: '(tableCell|td|th)+', type: 'tableRow' },
  options: defaultTableOptions,
});

/** Headless plugin defining table data and header cell nodes. */
export const BaseTableCellPlugin = definePlugin({
  __nodeType: pluginNodeType<TableCellElement>(),
  dom: {
    element: (el) => ({
      tag: el.type === 'th' || el.header === true ? 'th' : 'td',
    }),
  },
  key: 'tableCell',
  node: { content: 'block+', type: 'tableCell' },
  options: defaultTableOptions,
});

/** Headless plugin providing table editing, selection, merging, resizing, and borders. */
export const TablePlugin = definePlugin({
  __nodeType: pluginNodeType<TableElement>(),
  dependencies: [BaseTableRowPlugin, BaseTableCellPlugin],
  api: ({ editor }) => {
    const apiObj = {
      borders: (options?: Readonly<{ at?: unknown }>): TableBorderStates =>
        readTableBorderStates(editor, options?.at),
      canSplit: (
        options?: Readonly<{ at?: unknown; columns?: number; rows?: number }>
      ): boolean => canSplitTableCells(editor, options),
      cell: (target?: unknown): TableCellInfo | null =>
        readTableCellInfo(editor, target),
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
      lockState: (options?: Readonly<{ at?: unknown }>): TableLockState =>
        computeTableLockState(editor, options),
      selection: (): TableSelection | null => readTableSelectionInfo(editor),
    };
    Object.defineProperty(apiObj, Symbol.for('platejs.txCommand'), {
      configurable: true,
      enumerable: true,
      value: handleTableTxCommand,
    });
    return apiObj;
  },
  commands: ({ editor }) => {
    const ed = editor;
    const isPathArg = (
      value: Path | TableAxisCommandOptions | undefined
    ): value is Path => Array.isArray(value);

    const resolvePathOrNode = (at: unknown, root?: string): Path | null => {
      if (Array.isArray(at)) return at as Path;
      if (at && typeof at === 'object') {
        const found = ed.read.nodes.find({
          match: (node) => node === at,
          root,
        });
        if (found) return found[1];
      }
      return null;
    };

    const resolveAxisTarget = (
      tx: Transaction | null,
      axis: 'col' | 'row',
      mode: 'delete' | 'insert',
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      explicitIndex?: number
    ): {
      readonly index: number;
      readonly root?: string;
      readonly tablePath: Path;
    } => {
      const sel = tx?.selection() ?? ed.read.selection();
      const root =
        sel && 'root' in sel && typeof sel.root === 'string'
          ? sel.root
          : undefined;
      if (isPathArg(tablePathOrOptions)) {
        return {
          index: explicitIndex ?? 0,
          root,
          tablePath: tablePathOrOptions,
        };
      }
      if (
        tablePathOrOptions === undefined &&
        typeof explicitIndex === 'number'
      ) {
        return { index: explicitIndex, root, tablePath: [0] };
      }
      const opts: TableAxisCommandOptions | undefined =
        !Array.isArray(tablePathOrOptions) &&
        typeof tablePathOrOptions === 'object' &&
        tablePathOrOptions !== null
          ? tablePathOrOptions
          : undefined;
      let candidatePath: Path | null = resolvePathOrNode(opts?.at, root);
      let isGridLogicalCandidate = false;
      if (!candidatePath && sel) {
        if (sel.kind === 'grid') {
          candidatePath = [
            ...sel.tablePath,
            sel.anchorCell[0],
            sel.anchorCell[1],
          ];
          isGridLogicalCandidate = true;
        } else if (
          'anchor' in sel &&
          sel.anchor &&
          Array.isArray(sel.anchor.path)
        ) {
          candidatePath = sel.anchor.path;
        } else if (
          'paths' in sel &&
          Array.isArray(sel.paths) &&
          sel.paths.length > 0
        ) {
          candidatePath = sel.paths[0];
        }
      }
      const readNode = (p: Path) =>
        tx ? getNodeAtDoc(tx.getValue(), p, root) : ed.read.node(p, root);
      let tablePath: Path = [0];
      let curIndex: number | null = null;
      if (candidatePath && candidatePath.length > 0) {
        for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
          const prefix = candidatePath.slice(0, depth);
          const node = readNode(prefix);
          if (node && isElementNode(node) && node.type === 'table') {
            tablePath = prefix;
            const offset = axis === 'row' ? depth : depth + 1;
            if (candidatePath.length > offset) {
              curIndex =
                axis === 'col' && !isGridLogicalCandidate
                  ? resolveLogicalColForAstCell(
                      node,
                      candidatePath[depth],
                      candidatePath[depth + 1]
                    )
                  : candidatePath[offset];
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
      return { index, root, tablePath };
    };

    const deleteColumn = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ) => {
      const {
        index: colIndex,
        root,
        tablePath,
      } = resolveAxisTarget(null, 'col', 'delete', tablePathOrOptions, index);
      if (!Number.isSafeInteger(colIndex) || colIndex < 0) return false;
      const table = ed.read.node(tablePath, root);
      if (!table || !isElementNode(table)) return false;
      const map = TableMap.get(table);
      if (map.width <= 1 || colIndex >= map.width) return false;
      let removed = false;
      const committed = ed.tx((tx) => {
        removed = applyDeleteColumnInTx(tx, table, tablePath, colIndex, root);
      });
      return committed !== null && removed;
    };

    const deleteRow = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ) => {
      const {
        index: rowIndex,
        root,
        tablePath,
      } = resolveAxisTarget(null, 'row', 'delete', tablePathOrOptions, index);
      if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) return false;
      const table = ed.read.node(tablePath, root);
      if (!table || !isElementNode(table)) return false;
      if (table.children.length <= 1 || rowIndex >= table.children.length) {
        return false;
      }
      const committed = ed.tx((tx) => {
        // Shrink rowSpan on any cell above rowIndex whose span covers rowIndex
        for (let r = 0; r < rowIndex; r += 1) {
          const row = table.children[r];
          if (!isElementNode(row) || !isTableRowNode(row)) continue;
          for (let c = 0; c < row.children.length; c += 1) {
            const cell = row.children[c];
            if (!isElementNode(cell)) continue;
            const rs = getRowSpan(cell);
            if (rs > 1 && r + rs > rowIndex) {
              const nextRs = rs - 1;
              tx.setNodeProps(
                [...tablePath, r, c],
                {
                  rowSpan: nextRs > 1 ? nextRs : undefined,
                },
                root
              );
            }
          }
        }
        tx.removeNodes(tablePath, rowIndex, 1, root);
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
        const {
          index: colIndex,
          root,
          tablePath,
        } = resolveAxisTarget(null, 'col', 'insert', tablePathOrOptions, index);
        if (!Number.isSafeInteger(colIndex) || colIndex < 0) return false;
        const table = ed.read.node(tablePath, root);
        if (!table || !isElementNode(table)) return false;
        const committed = ed.tx((tx) => {
          applyInsertColumnInTx(tx, table, tablePath, colIndex, root);
        });
        return committed !== null;
      },
      insertRow: (
        tablePathOrOptions?: Path | TableAxisCommandOptions,
        index?: number
      ) => {
        const {
          index: rowIndex,
          root,
          tablePath,
        } = resolveAxisTarget(null, 'row', 'insert', tablePathOrOptions, index);
        if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) return false;
        const table = ed.read.node(tablePath, root);
        if (!table || !isElementNode(table)) return false;
        const { cellType, rowType } = inferTableRowAndCellTypes(table);
        const map = TableMap.get(table);
        const clampedRow = Math.min(rowIndex, table.children.length);
        // Count cells from earlier rows whose rowSpan crosses clampedRow
        let spanningCols = 0;
        const spannedAnchors: Array<{ c: number; r: number; rs: number }> = [];
        for (let r = 0; r < clampedRow; r += 1) {
          const row = table.children[r];
          if (!isElementNode(row) || !isTableRowNode(row)) continue;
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
            tx.setNodeProps(
              [...tablePath, a.r, a.c],
              {
                rowSpan: a.rs + 1,
              },
              root
            );
          }
          const newRow: ElementNode = {
            children: Array.from({ length: Math.max(1, colsToCreate) }, () =>
              createEmptyCell('', cellType)
            ),
            type: rowType,
          };
          tx.insertNodes(tablePath, clampedRow, [newRow], root);
        });
        return committed !== null;
      },
      removeColumn: deleteColumn,
      removeRow: deleteRow,
      insertTable: (index: number, rows = 2, cols = 2) => {
        if (!Number.isSafeInteger(index) || index < 0) return false;
        const types = resolveSchemaTableTypes(ed.kit?.schema);
        const committed = ed.tx((tx) => {
          tx.insertNodes([], index, [createTableNode(rows, cols, types)]);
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

        const { cellType } = inferTableRowAndCellTypes(table);
        const endRow = Math.min(table.children.length, rowIndex + rs);
        const committed = ed.tx((tx) => {
          tx.setNodeProps([...tablePath, rowIndex, cellIndex], {
            colSpan: undefined,
            rowSpan: undefined,
          });
          if (cs > 1) {
            const rowCellType =
              originRow.type === 'tableRow' ? 'tableCell' : cellType;
            tx.insertNodes(
              [...tablePath, rowIndex],
              Math.min(cellIndex + 1, originRow.children.length),
              Array.from({ length: cs - 1 }, () =>
                createEmptyCell('', rowCellType)
              )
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
            const rowCellType =
              spannedRow.type === 'tableRow' ? 'tableCell' : cellType;
            tx.insertNodes(
              [...tablePath, r],
              clampedInsertIndex,
              Array.from({ length: cs }, () => createEmptyCell('', rowCellType))
            );
          }
        });
        return committed !== null;
      },
    };
  },
  key: 'table',
  node: { content: '(tableRow|tr)+', type: 'table' },
  options: defaultTableOptions,
  renderStatic: (_node, childrenHtml) =>
    `<table><tbody>${childrenHtml}</tbody></table>`,
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    const ed = ctx.editor as Editor;

    const resolvePathOrNode = (at: unknown, root?: string): Path | null => {
      if (Array.isArray(at)) return at as Path;
      if (at && typeof at === 'object') {
        const found = ed.read.nodes.find({
          match: (node) => node === at,
          root,
        });
        if (found) return found[1];
      }
      return null;
    };

    const getSelectionRoot = (): string | undefined => {
      const sel = tx.selection() ?? ed.read.selection();
      return sel && 'root' in sel && typeof sel.root === 'string'
        ? sel.root
        : undefined;
    };

    const resolveTxGridContext = (
      tablePathOrOptions?:
        | Path
        | TableAxisCommandOptions
        | Readonly<Record<string, unknown>>,
      explicitIndex?: number
    ): {
      readonly anchorCell: TableSlotCell | null;
      readonly explicitIndex?: number;
      readonly grid: TableSlotGrid;
      readonly isMultiCell: boolean;
      readonly opts?: TableAxisCommandOptions &
        Readonly<Record<string, unknown>>;
      readonly rect: TableSlotRect | null;
      readonly root?: string;
      readonly table: ElementNode;
      readonly tablePath: Path;
    } | null => {
      const sel = tx.selection() ?? ed.read.selection();
      const root =
        sel && 'root' in sel && typeof sel.root === 'string'
          ? sel.root
          : undefined;
      const docVal = tx.getValue();

      let tablePath: Path | null = null;
      let opts:
        | (TableAxisCommandOptions & Readonly<Record<string, unknown>>)
        | undefined;
      let resolvedExplicitIndex = explicitIndex;

      if (Array.isArray(tablePathOrOptions)) {
        tablePath = tablePathOrOptions;
      } else if (tablePathOrOptions && typeof tablePathOrOptions === 'object') {
        opts = tablePathOrOptions as TableAxisCommandOptions &
          Readonly<Record<string, unknown>>;
        if (typeof opts.index === 'number') {
          resolvedExplicitIndex = opts.index;
        }
      }

      const findTableAncestor = (
        p: Path | null
      ): { cellPath: Path | null; tablePath: Path } | null => {
        if (!p || p.length === 0) return null;
        for (let depth = p.length; depth >= 1; depth -= 1) {
          const prefix = p.slice(0, depth);
          const node = getNodeAtDoc(docVal, prefix, root);
          if (node && isElementNode(node) && node.type === 'table') {
            return {
              cellPath: p.length >= depth + 2 ? p.slice(0, depth + 2) : null,
              tablePath: prefix,
            };
          }
        }
        return null;
      };

      const atPath =
        opts?.at !== undefined ? resolvePathOrNode(opts.at, root) : null;
      const atHit = findTableAncestor(atPath);
      if (!tablePath && atHit) {
        ({ tablePath } = atHit);
      }

      let anchorCellPath: Path | null = atHit?.cellPath ?? null;
      let focusCellPath: Path | null = null;
      let gridCoords: {
        anchor: readonly [number, number];
        focus: readonly [number, number];
      } | null = null;

      if (!atHit && sel) {
        if (sel.kind === 'grid') {
          if (!tablePath) ({ tablePath } = sel);
          gridCoords = { anchor: sel.anchorCell, focus: sel.focusCell };
        } else if (sel.kind === 'text') {
          const aHit = findTableAncestor(sel.anchor.path);
          const fHit = findTableAncestor(sel.focus.path);
          if (!tablePath && aHit) ({ tablePath } = aHit);
          const resolvedTablePath = tablePath;
          if (
            aHit &&
            resolvedTablePath &&
            aHit.tablePath.length === resolvedTablePath.length &&
            aHit.tablePath.every((v, i) => v === resolvedTablePath[i])
          ) {
            anchorCellPath = aHit.cellPath;
          }
          if (
            fHit &&
            resolvedTablePath &&
            fHit.tablePath.length === resolvedTablePath.length &&
            fHit.tablePath.every((v, i) => v === resolvedTablePath[i])
          ) {
            focusCellPath = fHit.cellPath;
          }
        } else if (sel.kind === 'node' && sel.paths.length > 0) {
          const firstHit = findTableAncestor(sel.paths[0]);
          const lastHit = findTableAncestor(sel.paths.at(-1) ?? null);
          if (!tablePath && firstHit) ({ tablePath } = firstHit);
          if (firstHit?.cellPath) anchorCellPath = firstHit.cellPath;
          if (lastHit?.cellPath) focusCellPath = lastHit.cellPath;
        }
      }

      if (!tablePath && resolvedExplicitIndex !== undefined) {
        tablePath = [0];
      }
      if (!tablePath) return null;
      const finalTablePath = tablePath;

      const table = getNodeAtDoc(docVal, finalTablePath, root);
      if (!table || !isElementNode(table) || table.type !== 'table') {
        return null;
      }
      const grid = buildTableSlotGrid(table);
      if (!grid) return null;

      const cellAtPhysical = (cellPath: Path | null): TableSlotCell | null => {
        if (!cellPath || cellPath.length < finalTablePath.length + 2) {
          return null;
        }
        const r = cellPath[finalTablePath.length];
        const c = cellPath[finalTablePath.length + 1];
        return grid.byPhysical.get(`${r}:${c}`) ?? null;
      };

      let anchorCell = cellAtPhysical(anchorCellPath);
      let focusCell = cellAtPhysical(focusCellPath);

      if (gridCoords) {
        const aId = grid.slots[gridCoords.anchor[0]]?.[gridCoords.anchor[1]];
        const fId = grid.slots[gridCoords.focus[0]]?.[gridCoords.focus[1]];
        if (aId !== undefined && aId >= 0) {
          anchorCell = grid.cells[aId] ?? anchorCell;
        }
        if (fId !== undefined && fId >= 0) {
          focusCell = grid.cells[fId] ?? focusCell;
        }
      }

      if (!focusCell) focusCell = anchorCell;
      const rect =
        anchorCell && focusCell
          ? expandUncrossedTableRect(grid, anchorCell, focusCell)
          : null;
      const isMultiCell = Boolean(
        anchorCell && focusCell && anchorCell.id !== focusCell.id
      );

      return {
        anchorCell,
        ...(resolvedExplicitIndex !== undefined
          ? { explicitIndex: resolvedExplicitIndex }
          : {}),
        grid,
        isMultiCell,
        ...(opts ? { opts } : {}),
        rect,
        ...(root ? { root } : {}),
        table,
        tablePath,
      };
    };

    const deleteColumnTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions, index);
      if (!ctxInfo) return false;
      const {
        anchorCell,
        explicitIndex,
        grid,
        isMultiCell,
        rect,
        root,
        table,
        tablePath,
      } = ctxInfo;
      let c0: number;
      let c1: number;
      if (explicitIndex !== undefined) {
        if (
          !Number.isSafeInteger(explicitIndex) ||
          explicitIndex < 0 ||
          explicitIndex >= grid.w
        ) {
          return false;
        }
        c0 = explicitIndex;
        c1 = explicitIndex + 1;
      } else if (isMultiCell && rect) {
        if (rect.r0 !== 0 || rect.r1 !== grid.h) {
          return false;
        }
        ({ c0, c1 } = rect);
      } else if (anchorCell) {
        c0 = anchorCell.c;
        c1 = anchorCell.c + anchorCell.cs;
      } else {
        c0 = 0;
        c1 = 1;
      }
      if (c0 === 0 && c1 === grid.w) {
        return removeTx(tablePath);
      }
      const cellsByRow = new Map<number, TableSlotCell[]>();
      for (const cell of grid.cells) {
        const list = cellsByRow.get(cell.rowIdx);
        if (list) list.push(cell);
        else cellsByRow.set(cell.rowIdx, [cell]);
      }
      let canMutateSurgically = true;
      for (const [rowIdx, rowCells] of cellsByRow) {
        const rowNode = table.children[rowIdx];
        if (!rowNode || !isElementNode(rowNode)) {
          canMutateSurgically = false;
          break;
        }
        let remaining = rowNode.children.length;
        for (const cell of rowCells) {
          const overlap = Math.max(
            0,
            Math.min(cell.c + cell.cs, c1) - Math.max(cell.c, c0)
          );
          if (overlap === cell.cs) remaining -= 1;
        }
        if (remaining <= 0) {
          canMutateSurgically = false;
          break;
        }
      }
      if (!canMutateSurgically) {
        return applySlotRemoveColumnsInTx(
          tx,
          table,
          tablePath,
          c0,
          c1,
          root,
          () => removeTx(tablePath)
        );
      }
      for (const [rowIdx, rowCells] of cellsByRow) {
        const sortedDesc = [...rowCells].sort((a, b) => b.cellIdx - a.cellIdx);
        const rowPath = [...tablePath, rowIdx];
        for (const cell of sortedDesc) {
          const overlap = Math.max(
            0,
            Math.min(cell.c + cell.cs, c1) - Math.max(cell.c, c0)
          );
          if (overlap <= 0) continue;
          if (overlap === cell.cs) {
            tx.removeNodes(rowPath, cell.cellIdx, 1, root);
          } else {
            const nextColSpan = cell.cs - overlap;
            tx.setNodeProps(
              [...rowPath, cell.cellIdx],
              { colSpan: nextColSpan > 1 ? nextColSpan : undefined },
              root
            );
          }
        }
      }
      const rec = table as Readonly<Record<string, unknown>>;
      const rawWidths = Array.isArray(rec.columnWidths)
        ? rec.columnWidths
        : Array.isArray(rec.colSizes)
          ? rec.colSizes
          : null;
      if (
        rawWidths &&
        rawWidths.length === grid.w &&
        rawWidths.every(
          (item) =>
            typeof item === 'number' && Number.isFinite(item) && item > 0
        )
      ) {
        const nextWidths = (rawWidths as number[]).filter(
          (_, c) => c < c0 || c >= c1
        );
        tx.setNodeProps(
          tablePath,
          { colSizes: nextWidths, columnWidths: nextWidths },
          root
        );
      }
      return true;
    };

    const deleteRowTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions, index);
      if (!ctxInfo) return false;
      const {
        anchorCell,
        explicitIndex,
        grid,
        isMultiCell,
        rect,
        root,
        table,
        tablePath,
      } = ctxInfo;
      let r0: number;
      let r1: number;
      if (explicitIndex !== undefined) {
        if (
          !Number.isSafeInteger(explicitIndex) ||
          explicitIndex < 0 ||
          explicitIndex >= grid.h
        ) {
          return false;
        }
        r0 = explicitIndex;
        r1 = explicitIndex + 1;
      } else if (isMultiCell && rect) {
        if (rect.c0 !== 0 || rect.c1 !== grid.w) {
          return false;
        }
        ({ r0, r1 } = rect);
      } else if (anchorCell) {
        r0 = anchorCell.r;
        r1 = anchorCell.r + anchorCell.rs;
      } else {
        r0 = 0;
        r1 = 1;
      }
      return applySlotRemoveRowsInTx(tx, table, tablePath, r0, r1, root, () =>
        removeTx(tablePath)
      );
    };

    const insertColumnTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions, index);
      if (!ctxInfo) return false;
      const { anchorCell, explicitIndex, opts, root, table, tablePath } =
        ctxInfo;
      const targetCol =
        explicitIndex !== undefined
          ? explicitIndex
          : anchorCell
            ? opts?.before
              ? anchorCell.c
              : anchorCell.c + anchorCell.cs
            : 0;
      if (!Number.isSafeInteger(targetCol) || targetCol < 0) return false;
      return applySlotInsertColumnInTx(tx, table, tablePath, targetCol, root);
    };

    const insertRowTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions, index);
      if (!ctxInfo) return false;
      const { anchorCell, explicitIndex, opts, root, table, tablePath } =
        ctxInfo;
      const targetRow =
        explicitIndex !== undefined
          ? explicitIndex
          : anchorCell
            ? opts?.before
              ? anchorCell.r
              : anchorCell.r + anchorCell.rs
            : 0;
      if (!Number.isSafeInteger(targetRow) || targetRow < 0) return false;
      return applySlotInsertRowInTx(tx, table, tablePath, targetRow, root);
    };

    const duplicateRowTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions);
      if (!ctxInfo?.anchorCell) return false;
      return applySlotDuplicateRowInTx(
        tx,
        ctxInfo.table,
        ctxInfo.tablePath,
        ctxInfo.anchorCell,
        ctxInfo.root
      );
    };

    const duplicateColumnTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions);
      if (!ctxInfo?.anchorCell) return false;
      return applySlotDuplicateColumnInTx(
        tx,
        ctxInfo.table,
        ctxInfo.tablePath,
        ctxInfo.anchorCell,
        ctxInfo.root
      );
    };

    const moveRowTx = (options: {
      readonly at?: ElementNode | Path;
      readonly from: number;
      readonly to: number;
    }): boolean => {
      const ctxInfo = resolveTxGridContext(options);
      if (!ctxInfo) return false;
      return applySlotMoveRowInTx(
        tx,
        ctxInfo.table,
        ctxInfo.tablePath,
        options.from,
        options.to,
        ctxInfo.root
      );
    };

    const moveColumnTx = (options: {
      readonly at?: ElementNode | Path;
      readonly from: number;
      readonly to: number;
    }): boolean => {
      const ctxInfo = resolveTxGridContext(options);
      if (!ctxInfo) return false;
      return applySlotMoveColumnInTx(
        tx,
        ctxInfo.table,
        ctxInfo.tablePath,
        options.from,
        options.to,
        ctxInfo.root
      );
    };

    const mergeTx = (
      tablePathOrOptions?: Path | Readonly<Record<string, unknown>>,
      startRow?: number,
      startCol?: number,
      endRow?: number,
      endCol?: number
    ): boolean => {
      if (
        Array.isArray(tablePathOrOptions) &&
        typeof startRow === 'number' &&
        typeof startCol === 'number' &&
        typeof endRow === 'number' &&
        typeof endCol === 'number'
      ) {
        const root = getSelectionRoot();
        const candidate = getNodeAtDoc(tx.getValue(), tablePathOrOptions, root);
        if (!candidate || !isElementNode(candidate)) return false;
        const grid = buildTableSlotGrid(candidate);
        if (!grid) return false;
        const aId = grid.slots[startRow]?.[startCol];
        const fId = grid.slots[endRow - 1]?.[endCol - 1];
        const rect: TableSlotRect =
          aId !== undefined && aId >= 0 && fId !== undefined && fId >= 0
            ? expandUncrossedTableRect(grid, grid.cells[aId], grid.cells[fId])
            : { c0: startCol, c1: endCol, r0: startRow, r1: endRow };
        return applySlotMergeInTx(
          tx,
          candidate,
          tablePathOrOptions,
          rect,
          root
        );
      }
      const ctxInfo = resolveTxGridContext(tablePathOrOptions);
      if (!ctxInfo?.rect) return false;
      return applySlotMergeInTx(
        tx,
        ctxInfo.table,
        ctxInfo.tablePath,
        ctxInfo.rect,
        ctxInfo.root
      );
    };

    const splitTx = (
      tablePathOrOptions?: Path | Readonly<Record<string, unknown>>,
      explicitRowIndex?: number,
      explicitCellIndex?: number
    ): boolean => {
      let tablePath: Path;
      let rowIndex: number;
      let cellIndex: number;
      let root = getSelectionRoot();
      let subRows = 1;
      let subCols = 1;
      let hasSubdivision = false;
      if (
        Array.isArray(tablePathOrOptions) &&
        typeof explicitRowIndex === 'number' &&
        typeof explicitCellIndex === 'number'
      ) {
        tablePath = tablePathOrOptions;
        rowIndex = explicitRowIndex;
        cellIndex = explicitCellIndex;
      } else {
        const opts: Readonly<Record<string, unknown>> | undefined =
          tablePathOrOptions && !Array.isArray(tablePathOrOptions)
            ? (tablePathOrOptions as Readonly<Record<string, unknown>>)
            : undefined;
        if (opts) {
          const rawCols = opts.columns;
          const rawRows = opts.rows;
          if (
            typeof rawCols === 'number' &&
            Number.isSafeInteger(rawCols) &&
            rawCols >= 1
          ) {
            subCols = rawCols;
            if (rawCols > 1) hasSubdivision = true;
          }
          if (
            typeof rawRows === 'number' &&
            Number.isSafeInteger(rawRows) &&
            rawRows >= 1
          ) {
            subRows = rawRows;
            if (rawRows > 1) hasSubdivision = true;
          }
        }
        const cellInfo = readTableCellInfo(
          ed,
          opts && 'at' in opts ? resolvePathOrNode(opts.at, root) : undefined
        );
        if (!cellInfo) return false;
        const cellPath = cellInfo.entry[1];
        if (cellPath.length < 3) return false;
        tablePath = cellPath.slice(0, -2);
        rowIndex = cellInfo.row;
        cellIndex = cellInfo.col;
        ({ root } = cellInfo);
      }
      if (
        !Number.isSafeInteger(rowIndex) ||
        !Number.isSafeInteger(cellIndex) ||
        rowIndex < 0 ||
        cellIndex < 0
      ) {
        return false;
      }
      const table = getNodeAtDoc(tx.getValue(), tablePath, root);
      if (!table || !isElementNode(table)) return false;
      const originRow = table.children[rowIndex];
      if (!originRow || !isElementNode(originRow)) return false;
      const cell = originRow.children[cellIndex];
      if (!cell || !isElementNode(cell)) return false;
      const cs = getColSpan(cell);
      const rs = getRowSpan(cell);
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

      if (hasSubdivision && cs === 1 && rs === 1) {
        const isHeaderCell =
          cell.type === 'th' || (cell as TableCellElement).header === true;
        const baseCellType =
          cell.type === 'tableCell' || cell.type === 'tableHeader'
            ? 'tableCell'
            : 'td';
        const makeNewCell = (): ElementNode => {
          const base = createEmptyCell('', baseCellType);
          return isHeaderCell
            ? { ...base, header: true, type: cell.type }
            : base;
        };

        if (subCols > 1) {
          const tableEl = table as TableElement;
          const stored = tableEl.columnWidths ?? tableEl.colSizes;
          const hasStored =
            Array.isArray(stored) &&
            stored.length >= map.width &&
            stored
              .slice(0, map.width)
              .every(
                (w) => typeof w === 'number' && Number.isFinite(w) && w > 0
              );
          let baseWidths: number[] | null = null;
          if (hasStored && stored) {
            baseWidths = stored.slice(0, map.width) as number[];
          } else {
            const measured = measureDomTableWidthsFromEditor(
              ed,
              table,
              tablePath,
              map.width
            );
            if (measured) {
              baseWidths = roundMeasuredTableColumnWidths(measured, stored);
            }
          }
          if (baseWidths && targetCol < baseWidths.length) {
            const splitWidths = computeEqualTableColumnWidths(
              subCols,
              baseWidths[targetCol],
              1
            );
            const nextWidths = [...baseWidths];
            nextWidths.splice(targetCol, 1, ...splitWidths);
            tx.setNodeProps(
              tablePath,
              {
                colSizes: nextWidths,
                columnWidths: nextWidths,
              },
              root
            );
          }

          // Update cells in every row: split cell gets extra sibling cells;
          // other rows increment colSpan on the cell covering targetCol.
          for (let r = 0; r < table.children.length; r += 1) {
            const rowNode = table.children[r];
            if (!isElementNode(rowNode) || !isTableRowNode(rowNode)) continue;
            if (r === rowIndex) {
              tx.insertNodes(
                [...tablePath, r],
                Math.min(cellIndex + 1, rowNode.children.length),
                Array.from({ length: subCols - 1 }, makeNewCell),
                root
              );
              continue;
            }
            let physIdx = 0;
            for (let ord = 0; ord < map.cellCount; ord += 1) {
              if (map.cellRows[ord] !== r) continue;
              const cStart = map.cellCols[ord];
              const cSpan = map.cellColSpans[ord];
              if (cStart <= targetCol && targetCol < cStart + cSpan) {
                tx.setNodeProps(
                  [...tablePath, r, physIdx],
                  { colSpan: cSpan + subCols - 1 },
                  root
                );
                break;
              }
              physIdx += 1;
            }
          }
        }

        if (subRows > 1) {
          // Expand rowSpan on every cell covering rowIndex except the split cell itself.
          for (let r = 0; r <= rowIndex; r += 1) {
            const rowNode = table.children[r];
            if (!isElementNode(rowNode) || !isTableRowNode(rowNode)) continue;
            let physIdx = 0;
            for (let ord = 0; ord < map.cellCount; ord += 1) {
              if (map.cellRows[ord] !== r) continue;
              const rSpan = map.cellRowSpans[ord];
              const isSelf = r === rowIndex && physIdx === cellIndex;
              if (!isSelf && r <= rowIndex && rowIndex < r + rSpan) {
                const targetPhysIdx =
                  r === rowIndex && subCols > 1 && physIdx > cellIndex
                    ? physIdx + subCols - 1
                    : physIdx;
                tx.setNodeProps(
                  [...tablePath, r, targetPhysIdx],
                  { rowSpan: rSpan + subRows - 1 },
                  root
                );
              }
              physIdx += 1;
            }
          }
          const newRows: ElementNode[] = Array.from(
            { length: subRows - 1 },
            () => ({
              children: Array.from({ length: subCols }, makeNewCell),
              type: originRow.type,
            })
          );
          tx.insertNodes(tablePath, rowIndex + 1, newRows, root);
        }

        return true;
      }

      if (
        tablePathOrOptions === undefined ||
        (!Array.isArray(tablePathOrOptions) &&
          typeof tablePathOrOptions === 'object' &&
          tablePathOrOptions !== null &&
          (tablePathOrOptions as { readonly rows?: number }).rows ===
            undefined &&
          (tablePathOrOptions as { readonly columns?: number }).columns ===
            undefined &&
          (tablePathOrOptions as { readonly at?: unknown }).at === undefined)
      ) {
        const tableSel = readTableSelectionInfo(ed);
        if (tableSel && tableSel.cells.length > 1) {
          const [, selTablePath] = tableSel.table;
          const mergedCells = tableSel.cells
            .filter(([c]) => getColSpan(c) > 1 || getRowSpan(c) > 1)
            .map(([, p]) => ({
              cellIndex: p[selTablePath.length + 1] ?? 0,
              rowIndex: p[selTablePath.length] ?? 0,
            }))
            .sort(
              (a, b) => b.rowIndex - a.rowIndex || b.cellIndex - a.cellIndex
            );
          if (mergedCells.length === 0) return false;
          let didSplit = false;
          for (const target of mergedCells) {
            if (splitTx(selTablePath, target.rowIndex, target.cellIndex)) {
              didSplit = true;
            }
          }
          return didSplit;
        }
      }

      if (cs <= 1 && rs <= 1) return false;

      const { cellType } = inferTableRowAndCellTypes(table);
      const endRow = Math.min(table.children.length, rowIndex + rs);
      tx.setNodeProps(
        [...tablePath, rowIndex, cellIndex],
        {
          colSpan: undefined,
          rowSpan: undefined,
        },
        root
      );
      if (cs > 1) {
        const rowCellType =
          originRow.type === 'tableRow' ? 'tableCell' : cellType;
        tx.insertNodes(
          [...tablePath, rowIndex],
          Math.min(cellIndex + 1, originRow.children.length),
          Array.from({ length: cs - 1 }, () =>
            createEmptyCell('', rowCellType)
          ),
          root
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
        const rowCellType =
          spannedRow.type === 'tableRow' ? 'tableCell' : cellType;
        tx.insertNodes(
          [...tablePath, r],
          clampedInsertIndex,
          Array.from({ length: cs }, () => createEmptyCell('', rowCellType)),
          root
        );
      }
      return true;
    };

    const clearCellsTx = (
      options?: Readonly<{ at?: ElementNode | Path }>
    ): boolean => {
      const tableSel = readTableSelectionInfo(ed);
      if (tableSel && tableSel.cells.length > 0) {
        return clearTableCellsInTx(tx, ed);
      }
      const root = getSelectionRoot();
      const atPath = options?.at ? resolvePathOrNode(options.at, root) : null;
      return clearTableCellsInTx(tx, ed, atPath ?? undefined);
    };

    const removeTx = (
      options?: Path | Readonly<{ at?: ElementNode | Path }>
    ): boolean => {
      const root = getSelectionRoot();
      let candidatePath: Path | null = null;
      if (Array.isArray(options)) {
        candidatePath = options;
      } else if (options && typeof options === 'object' && 'at' in options) {
        const atTarget = (options as Readonly<{ at?: ElementNode | Path }>).at;
        candidatePath = resolvePathOrNode(atTarget, root);
      }
      if (!candidatePath) {
        const sel = tx.selection() ?? ed.read.selection();
        if (sel?.kind === 'grid') {
          candidatePath = sel.tablePath;
        } else if (sel?.kind === 'text') {
          candidatePath = sel.anchor.path;
        } else if (sel?.kind === 'node' && sel.paths.length > 0) {
          candidatePath = sel.paths[0];
        }
      }
      if (!candidatePath || candidatePath.length === 0) return false;
      const docVal = tx.getValue();
      let tablePath: Path | null = null;
      for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
        const prefix = candidatePath.slice(0, depth);
        const node = getNodeAtDoc(docVal, prefix, root);
        if (node && isElementNode(node) && node.type === 'table') {
          tablePath = prefix;
          break;
        }
      }
      if (!tablePath || tablePath.length === 0) return false;
      const parentPath = tablePath.slice(0, -1);
      const idx = tablePath.at(-1);
      if (idx === undefined) return false;
      const prevSel = tx.selection() ?? ed.read.selection();
      const isPathInTable = (p: Path): boolean =>
        p.length >= tablePath.length &&
        tablePath.every((seg, i) => p[i] === seg);
      const prevSelInTable =
        prevSel === null ||
        (prevSel.kind === 'grid' && isPathInTable(prevSel.tablePath)) ||
        (prevSel.kind === 'text' &&
          (isPathInTable(prevSel.anchor.path) ||
            isPathInTable(prevSel.focus.path))) ||
        (prevSel.kind === 'node' && prevSel.paths.some(isPathInTable));
      const readParentChildrenCount = (doc: typeof docVal): number => {
        if (parentPath.length === 0) {
          return root && root !== 'main'
            ? doc.roots && Object.hasOwn(doc.roots, root)
              ? doc.roots[root].length
              : 0
            : doc.children.length;
        }
        const parentNode = getNodeAtDoc(doc, parentPath, root);
        return parentNode && isElementNode(parentNode)
          ? parentNode.children.length
          : 0;
      };
      const beforeLen = readParentChildrenCount(docVal);
      tx.removeNodes(parentPath, idx, 1, root);
      const afterLen = readParentChildrenCount(tx.getValue());
      if (afterLen < beforeLen && (prevSelInTable || tx.selection() === null)) {
        const nextPt =
          idx < afterLen
            ? tx.points.start([...parentPath, idx], root)
            : idx > 0
              ? tx.points.end([...parentPath, idx - 1], root)
              : null;
        if (nextPt) {
          tx.setSelection({
            anchor: { offset: nextPt.offset, path: nextPt.path },
            focus: { offset: nextPt.offset, path: nextPt.path },
            kind: 'text',
            ...(root ? { root } : {}),
          });
        }
      }
      return true;
    };

    const resolveTablePathForTx = (
      at?: unknown
    ): Readonly<{ path: Path; root?: string; table: TableElement }> | null => {
      const root = getSelectionRoot();
      let candidatePath = at !== undefined ? resolvePathOrNode(at, root) : null;
      if (!candidatePath) {
        const sel = tx.selection() ?? ed.read.selection();
        if (sel?.kind === 'grid') {
          candidatePath = sel.tablePath;
        } else if (sel?.kind === 'text') {
          candidatePath = sel.anchor.path;
        } else if (sel?.kind === 'node' && sel.paths.length > 0) {
          candidatePath = sel.paths[0];
        }
      }
      if (!candidatePath || candidatePath.length === 0) return null;
      const docVal = tx.getValue();
      for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
        const prefix = candidatePath.slice(0, depth);
        const node = getNodeAtDoc(docVal, prefix, root);
        if (node && isElementNode(node) && node.type === 'table') {
          return {
            path: prefix,
            ...(root ? { root } : {}),
            table: node as TableElement,
          };
        }
      }
      return null;
    };

    const setBordersTx = (
      options: Readonly<{
        at?: unknown;
        border: TableBorderTarget;
        value: TableCellBorder;
      }>
    ): boolean => {
      const scope = resolveBorderTargetScope(ed, options.at);
      if (!scope || scope.cells.length === 0) return false;
      const updates = new Map<
        string,
        { borders: Record<string, TableCellBorder>; path: Path }
      >();
      for (const item of scope.cells) {
        const dirs = directionsForBorderTarget(
          item.row,
          item.col,
          item.rowSpan,
          item.colSpan,
          scope.bounds,
          options.border
        );
        if (dirs.length === 0) continue;
        for (const dir of dirs) {
          const physicalTargets = resolvePhysicalBorderTargets(
            scope.table,
            scope.tablePath,
            item.row,
            item.col,
            item.rowSpan,
            item.colSpan,
            item.cell,
            item.path,
            dir
          );
          for (const physical of physicalTargets) {
            const pathKey = physical.path.join(',');
            let entry = updates.get(pathKey);
            if (!entry) {
              const liveCell = getNodeAtDoc(
                tx.getValue(),
                physical.path,
                scope.root
              );
              const existing =
                liveCell && isElementNode(liveCell)
                  ? ((liveCell as TableCellElement).borders ?? {})
                  : (physical.cell.borders ?? {});
              entry = {
                borders: { ...existing },
                path: physical.path,
              };
              updates.set(pathKey, entry);
            }
            entry.borders[physical.direction] = {
              ...entry.borders[physical.direction],
              ...options.value,
            };
          }
        }
      }
      if (updates.size === 0) return false;
      for (const entry of updates.values()) {
        tx.setNodeProps(entry.path, { borders: entry.borders }, scope.root);
      }
      return true;
    };

    const toggleBordersTx = (
      options: Readonly<{
        at?: unknown;
        border: BorderDirection | 'none' | 'outer';
      }>
    ): boolean => {
      const scope = resolveBorderTargetScope(ed, options.at);
      if (!scope || scope.cells.length === 0) return false;
      const target: TableBorderTarget =
        options.border === 'none' ? 'all' : options.border;
      const visible: boolean[] = [];
      for (const item of scope.cells) {
        for (const dir of directionsForBorderTarget(
          item.row,
          item.col,
          item.rowSpan,
          item.colSpan,
          scope.bounds,
          target
        )) {
          const physicalTargets = resolvePhysicalBorderTargets(
            scope.table,
            scope.tablePath,
            item.row,
            item.col,
            item.rowSpan,
            item.colSpan,
            item.cell,
            item.path,
            dir
          );
          for (const physical of physicalTargets) {
            visible.push(
              isCellBorderEdgeVisible(
                physical.cell,
                physical.direction,
                scope.table.borderStyle
              )
            );
          }
        }
      }
      if (visible.length === 0) return false;
      const width =
        options.border === 'none'
          ? visible.every((v) => !v)
            ? 1
            : 0
          : visible.every(Boolean)
            ? 0
            : 1;
      return setBordersTx({
        at: options.at,
        border: target,
        value: { width },
      });
    };

    const setStyleTx = (
      options: Readonly<{
        at?: unknown;
        borderStyle?: TableBorderStyle;
        density?: TableDensity;
        layout?: TableLayout;
        stickyColumn?: boolean;
        stickyHeader?: boolean;
        striped?: boolean;
      }>
    ): boolean => {
      const resolved = resolveTablePathForTx(options.at);
      if (!resolved) return false;
      const patch: Record<string, unknown> = {};
      if (options.borderStyle !== undefined) {
        patch.borderStyle = options.borderStyle;
      }
      if (options.density !== undefined) patch.density = options.density;
      if (options.layout !== undefined) patch.layout = options.layout;
      if (options.stickyColumn !== undefined) {
        patch.stickyColumn = options.stickyColumn;
      }
      if (options.stickyHeader !== undefined) {
        patch.stickyHeader = options.stickyHeader;
      }
      if (options.striped !== undefined) patch.striped = options.striped;
      if (Object.keys(patch).length === 0) return false;
      tx.setNodeProps(resolved.path, patch, resolved.root);
      return true;
    };

    const distributeColumnsTx = (
      options?: Readonly<{ at?: unknown; width?: number | null }>
    ): boolean => {
      const resolved = resolveTablePathForTx(options?.at);
      if (!resolved) return false;
      if (options?.width === null || options?.width === undefined) {
        tx.setNodeProps(
          resolved.path,
          { colSizes: undefined, columnWidths: undefined },
          resolved.root
        );
        return true;
      }
      if (
        typeof options.width !== 'number' ||
        !Number.isFinite(options.width) ||
        options.width <= 0
      ) {
        return false;
      }
      const map = TableMap.get(resolved.table);
      if (map.width <= 0) return false;
      const widths = computeEqualTableColumnWidths(
        map.width,
        options.width,
        48
      );
      tx.setNodeProps(
        resolved.path,
        { colSizes: widths, columnWidths: widths },
        resolved.root
      );
      return true;
    };

    const setCellBackgroundTx = (
      options: Readonly<{ at?: unknown; color: string | null }>
    ): boolean => {
      const scope = resolveBorderTargetScope(ed, options.at);
      if (!scope || scope.cells.length === 0) return false;
      const color = options.color ?? undefined;
      for (const item of scope.cells) {
        tx.setNodeProps(
          item.path,
          { background: color, backgroundColor: color },
          scope.root
        );
      }
      return true;
    };

    const setCellVerticalAlignTx = (
      options: Readonly<{
        at?: unknown;
        verticalAlign: TableCellVerticalAlign | null;
      }>
    ): boolean => {
      const scope = resolveBorderTargetScope(ed, options.at);
      if (!scope || scope.cells.length === 0) return false;
      const verticalAlign = options.verticalAlign ?? undefined;
      for (const item of scope.cells) {
        tx.setNodeProps(item.path, { verticalAlign }, scope.root);
      }
      return true;
    };

    const selectTx = (
      options: Readonly<
        | { anchor: unknown; focus: unknown }
        | { at?: unknown; colIndex: number }
        | { at?: unknown; rowIndex: number }
        | { at?: unknown; scope: 'cell' | 'column' | 'row' | 'table' }
      >
    ): boolean => {
      const root = getSelectionRoot();
      const selectRect = (
        table: TableElement,
        tablePath: Path,
        minRow: number,
        maxRow: number,
        minCol: number,
        maxCol: number
      ): boolean => {
        const map = TableMap.get(table);
        if (map.height === 0 || map.width === 0) return false;
        let r0 = Math.max(0, Math.min(minRow, map.height - 1));
        let r1 = Math.max(0, Math.min(maxRow, map.height - 1));
        let c0 = Math.max(0, Math.min(minCol, map.width - 1));
        let c1 = Math.max(0, Math.min(maxCol, map.width - 1));
        let changed = true;
        while (changed) {
          changed = false;
          for (let ord = 0; ord < map.cellCount; ord += 1) {
            const cr0 = map.cellRows[ord];
            const cr1 = cr0 + map.cellRowSpans[ord] - 1;
            const cc0 = map.cellCols[ord];
            const cc1 = cc0 + map.cellColSpans[ord] - 1;
            if (cr0 <= r1 && cr1 >= r0 && cc0 <= c1 && cc1 >= c0) {
              if (cr0 < r0) {
                r0 = cr0;
                changed = true;
              }
              if (cr1 > r1) {
                r1 = cr1;
                changed = true;
              }
              if (cc0 < c0) {
                c0 = cc0;
                changed = true;
              }
              if (cc1 > c1) {
                c1 = cc1;
                changed = true;
              }
            }
          }
        }
        const cellPaths: Path[] = [];
        const rowCounts = new Map<number, number>();
        for (let ord = 0; ord < map.cellCount; ord += 1) {
          const r = map.cellRows[ord];
          const physCol = rowCounts.get(r) ?? 0;
          rowCounts.set(r, physCol + 1);
          const c = map.cellCols[ord];
          if (r >= r0 && r <= r1 && c >= c0 && c <= c1) {
            cellPaths.push([...tablePath, r, physCol]);
          }
        }
        if (cellPaths.length === 0) return false;
        const first = cellPaths[0];
        const last = cellPaths.at(-1) ?? first;
        tx.setSelection(
          SelectionApi.grid({
            anchorCellPath: first,
            focusCellPath: last,
            ...(root ? { root } : {}),
          })
        );
        return true;
      };

      const resolveTableFromOption = (
        at?: unknown
      ): readonly [TableElement, Path] | null => {
        if (at !== undefined) {
          const resolved = resolveTableEntryForTarget(ed, at, root);
          return resolved ? [resolved[0], resolved[1]] : null;
        }
        const tableSel = readTableSelectionInfo(ed);
        if (tableSel) return tableSel.table;
        const cellInfo = readTableCellInfo(ed);
        if (cellInfo) {
          const resolved = resolveTableEntryForTarget(
            ed,
            cellInfo.entry[1],
            cellInfo.root
          );
          return resolved ? [resolved[0], resolved[1]] : null;
        }
        return null;
      };

      if ('anchor' in options && 'focus' in options) {
        const anchorPath = resolvePathOrNode(options.anchor, root);
        const focusPath = resolvePathOrNode(options.focus, root);
        if (!anchorPath || !focusPath) return false;
        const anchorInfo = findTableAndCellInEditor(ed, anchorPath, root);
        const focusInfo = findTableAndCellInEditor(ed, focusPath, root);
        if (!anchorInfo || !focusInfo) return false;
        if (
          anchorInfo.tablePath.length !== focusInfo.tablePath.length ||
          anchorInfo.tablePath.some((s, i) => s !== focusInfo.tablePath[i])
        ) {
          return false;
        }
        return selectRect(
          anchorInfo.table,
          anchorInfo.tablePath,
          Math.min(anchorInfo.rowIdx, focusInfo.rowIdx),
          Math.max(
            anchorInfo.rowIdx + getRowSpan(anchorInfo.cell) - 1,
            focusInfo.rowIdx + getRowSpan(focusInfo.cell) - 1
          ),
          Math.min(anchorInfo.colIdx, focusInfo.colIdx),
          Math.max(
            anchorInfo.colIdx + getColSpan(anchorInfo.cell) - 1,
            focusInfo.colIdx + getColSpan(focusInfo.cell) - 1
          )
        );
      }

      if ('colIndex' in options && options.colIndex !== undefined) {
        if (!Number.isSafeInteger(options.colIndex) || options.colIndex < 0) {
          throw new TypeError(
            'Table column index must be a non-negative safe integer.'
          );
        }
        const found = resolveTableFromOption(options.at);
        if (!found) return false;
        const [table, tablePath] = found;
        const map = TableMap.get(table);
        if (options.colIndex >= map.width) return false;
        return selectRect(
          table,
          tablePath,
          0,
          map.height - 1,
          options.colIndex,
          options.colIndex
        );
      }

      if ('rowIndex' in options && options.rowIndex !== undefined) {
        if (!Number.isSafeInteger(options.rowIndex) || options.rowIndex < 0) {
          throw new TypeError(
            'Table row index must be a non-negative safe integer.'
          );
        }
        const found = resolveTableFromOption(options.at);
        if (!found) return false;
        const [table, tablePath] = found;
        const map = TableMap.get(table);
        if (options.rowIndex >= map.height) return false;
        return selectRect(
          table,
          tablePath,
          options.rowIndex,
          options.rowIndex,
          0,
          map.width - 1
        );
      }

      if ('scope' in options) {
        const found = resolveTableFromOption(options.at);
        if (!found) return false;
        const [table, tablePath] = found;
        const map = TableMap.get(table);
        if (options.scope === 'table') {
          return selectRect(
            table,
            tablePath,
            0,
            map.height - 1,
            0,
            map.width - 1
          );
        }
        const cellInfo = readTableCellInfo(ed, options.at);
        if (!cellInfo) return false;
        if (options.scope === 'cell') {
          return selectRect(
            table,
            tablePath,
            cellInfo.row,
            cellInfo.row + cellInfo.rowSpan - 1,
            cellInfo.col,
            cellInfo.col + cellInfo.colSpan - 1
          );
        }
        if (options.scope === 'row') {
          return selectRect(
            table,
            tablePath,
            cellInfo.row,
            cellInfo.row + cellInfo.rowSpan - 1,
            0,
            map.width - 1
          );
        }
        return selectRect(
          table,
          tablePath,
          0,
          map.height - 1,
          cellInfo.col,
          cellInfo.col + cellInfo.colSpan - 1
        );
      }

      return false;
    };

    const toggleHeaderTx = (
      options: Readonly<{
        at?: unknown;
        header?: boolean;
        scope?: 'column' | 'row';
      }> = {}
    ): boolean => {
      const root = getSelectionRoot();
      const scope = options.scope ?? 'row';
      const tableSel =
        options.at === undefined ? readTableSelectionInfo(ed) : null;
      let table: TableElement | null = null;
      let tablePath: Path | null = null;
      const cellEntries: Array<readonly [TableCellElement, Path]> = [];

      if (tableSel && tableSel.cells.length > 0) {
        [table, tablePath] = tableSel.table;
        const map = TableMap.get(table);
        const rowCounts = new Map<number, number>();
        const targetRows = new Set<number>();
        const targetCols = new Set<number>();
        for (
          let r = tableSel.bounds.minRow;
          r <= tableSel.bounds.maxRow;
          r += 1
        ) {
          targetRows.add(r);
        }
        for (
          let c = tableSel.bounds.minCol;
          c <= tableSel.bounds.maxCol;
          c += 1
        ) {
          targetCols.add(c);
        }
        for (let ord = 0; ord < map.cellCount; ord += 1) {
          const r = map.cellRows[ord];
          const physCol = rowCounts.get(r) ?? 0;
          rowCounts.set(r, physCol + 1);
          const c = map.cellCols[ord];
          const match = scope === 'row' ? targetRows.has(r) : targetCols.has(c);
          if (!match) continue;
          const rowNode = table.children[r];
          const cellNode =
            rowNode && isElementNode(rowNode)
              ? rowNode.children[physCol]
              : null;
          if (cellNode && isElementNode(cellNode)) {
            cellEntries.push([
              cellNode as TableCellElement,
              [...tablePath, r, physCol],
            ]);
          }
        }
      } else {
        const cellInfo = readTableCellInfo(ed, options.at);
        if (!cellInfo) return false;
        const resolved = resolveTableEntryForTarget(
          ed,
          cellInfo.entry[1],
          cellInfo.root ?? root
        );
        if (!resolved) return false;
        [table, tablePath] = resolved;
        const map = TableMap.get(table);
        const rowCounts = new Map<number, number>();
        for (let ord = 0; ord < map.cellCount; ord += 1) {
          const r = map.cellRows[ord];
          const physCol = rowCounts.get(r) ?? 0;
          rowCounts.set(r, physCol + 1);
          const c = map.cellCols[ord];
          const match =
            scope === 'row' ? r === cellInfo.row : c === cellInfo.col;
          if (!match) continue;
          const rowNode = table.children[r];
          const cellNode =
            rowNode && isElementNode(rowNode)
              ? rowNode.children[physCol]
              : null;
          if (cellNode && isElementNode(cellNode)) {
            cellEntries.push([
              cellNode as TableCellElement,
              [...tablePath, r, physCol],
            ]);
          }
        }
      }

      if (!table || !tablePath || cellEntries.length === 0) return false;
      const allHeader = cellEntries.every(([c]) => c.header === true);
      const nextHeader = options.header ?? !allHeader;
      let changed = false;
      for (const [cell, path] of cellEntries) {
        if ((cell.header === true) === nextHeader) continue;
        tx.setNodeProps(
          path,
          { header: nextHeader ? true : undefined },
          tableSel?.root ?? root
        );
        changed = true;
      }
      return changed;
    };

    const insertTableTx = (
      input?: {
        readonly colCount?: number;
        readonly cols?: number;
        readonly columns?: number;
        readonly header?: boolean;
        readonly rowCount?: number;
        readonly rows?: number;
        readonly [key: string]: unknown;
      },
      opts?: {
        readonly after?: Path;
        readonly at?: Path;
        readonly before?: Path;
        readonly replaceEmpty?: boolean;
        readonly root?: string;
        readonly select?: boolean;
      }
    ): boolean => {
      const rows = clampDim(input?.rowCount ?? input?.rows ?? 2, 2);
      const cols = clampDim(
        input?.colCount ?? input?.cols ?? input?.columns ?? 2,
        2
      );
      const types = resolveSchemaTableTypes(tx.schema ?? ed.kit?.schema);
      const tableRows: ElementNode[] = Array.from({ length: rows }, (_, r) =>
        r === 0 && input?.header
          ? createEmptyRow(cols, {
              cellType: types.headerCellType,
              header: true,
              rowType: types.rowType,
            })
          : createEmptyRow(cols, {
              cellType: types.cellType,
              rowType: types.rowType,
            })
      );
      const tableNode: ElementNode = {
        children: tableRows,
        type: 'table',
      };
      const currentBlock =
        !opts?.after && !opts?.before && !opts?.at
          ? tx.nodes.block()
          : undefined;
      const inserted = tx.blocks.insert(tableNode, {
        ...(currentBlock ? { after: currentBlock[1] } : {}),
        replaceEmpty: true,
        ...opts,
      });
      if (inserted === false || inserted === undefined) return false;
      if (opts?.select && Array.isArray(inserted)) {
        const pt = tx.points.start([...(inserted as Path), 0, 0, 0], opts.root);
        if (pt) tx.selection.set(pt);
      }
      return true;
    };

    return {
      clearCells: clearCellsTx,
      deleteColumn: deleteColumnTx,
      deleteRow: deleteRowTx,
      distributeColumns: distributeColumnsTx,
      duplicateColumn: duplicateColumnTx,
      duplicateRow: duplicateRowTx,
      insert: insertTableTx,
      insertColumn: insertColumnTx,
      insertRow: insertRowTx,
      merge: mergeTx,
      moveColumn: moveColumnTx,
      moveRow: moveRowTx,
      remove: removeTx,
      removeColumn: deleteColumnTx,
      removeRow: deleteRowTx,
      select: selectTx,
      setBorders: setBordersTx,
      setCellBackground: setCellBackgroundTx,
      setCellVerticalAlign: setCellVerticalAlignTx,
      setStyle: setStyleTx,
      split: splitTx,
      toggleBorders: toggleBordersTx,
      toggleHeader: toggleHeaderTx,
      upsert: insertTableTx,
    };
  },
  shortcuts: {
    clearCells: {
      handler: ({ editor }: { readonly editor: Editor }): boolean => {
        if (editor.read.selection()?.kind !== 'grid') return false;
        let cleared = false;
        const committed = editor.tx(
          (tx) => {
            cleared = clearTableCellsInTx(tx, editor, undefined, true);
          },
          { merge: false, origin: 'table:clearCells' }
        );
        return committed !== null && cleared;
      },
      keys: ['backspace', 'delete'],
    },
  },
});

/** Styling properties for one edge of a table cell border. */
export type TableCellBorder = Readonly<{
  color?: string;
  style?: string;
  width?: number;
}>;

/** Per-edge border definitions configured on a table cell. */
export type TableCellBorders = Readonly<{
  bottom?: TableCellBorder;
  left?: TableCellBorder;
  right?: TableCellBorder;
  top?: TableCellBorder;
}>;

/** Cardinal side of a table cell border. */
export type BorderDirection = 'bottom' | 'left' | 'right' | 'top';
/** Vertical content alignment inside a table cell. */
export type TableCellVerticalAlign = 'bottom' | 'middle' | 'top';
/** Overall border preset applied to a table element. */
export type TableBorderStyle = 'grid' | 'horizontal' | 'none';
/** Row padding density preset for a table element. */
export type TableDensity = 'comfortable' | 'compact';
/** Horizontal width layout mode for a table element. */
export type TableLayout = 'default' | 'full' | 'wide';
/** Sort order direction when sorting table rows by column. */
export type TableSortDirection = 'asc' | 'desc';
/** Text output format used when serializing a table. */
export type TableSerializeFormat = 'csv' | 'markdown' | 'tsv';
/** Border edge or group targeted by a table border toggle command. */
export type TableBorderTarget = BorderDirection | 'all' | 'outer';
/** Toggle state of a border across selected table cells. */
export type TableBorderState = boolean | 'mixed';

/** Resolved border states for every edge and group across a table selection. */
export type TableBorderStates = Readonly<
  Record<BorderDirection | 'none' | 'outer', TableBorderState>
>;

/** Fully resolved border style with color, style, and width populated. */
export type TableResolvedCellBorder = Readonly<Required<TableCellBorder>>;

/** Fully resolved cell border edges ready for rendering. */
export type TableResolvedCellBorders = Readonly<{
  bottom: TableResolvedCellBorder;
  left?: TableResolvedCellBorder;
  right: TableResolvedCellBorder;
  top?: TableResolvedCellBorder;
}>;

/** Element node representing a table container block with layout settings. */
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

/** Element node representing a single row inside a table. */
export interface TableRowElement extends ElementNode {
  readonly height?: number;
  readonly size?: number;
  readonly type: 'tableRow' | 'tr';
}

/** Element node representing a data or header cell inside a table row. */
export interface TableCellElement extends ElementNode {
  readonly background?: string;
  readonly backgroundColor?: string;
  readonly borders?: TableCellBorders;
  readonly colSpan?: number;
  readonly header?: boolean;
  readonly rowSpan?: number;
  readonly type: 'tableCell' | 'td' | 'th';
  readonly verticalAlign?: TableCellVerticalAlign;
}

/** Minimum and maximum grid coordinates of a table cell selection. */
export type TableSelectionBounds = Readonly<{
  maxCol: number;
  maxRow: number;
  minCol: number;
  minRow: number;
}>;

/** Resolved multi-cell table selection with bounds, cells, and owning table. */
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

/** Resolved grid position, span, borders, and dimensions for a table cell. */
export type TableCellInfo = Readonly<{
  borders: TableResolvedCellBorders;
  col: number;
  colSpan: number;
  entry: readonly [TableCellElement, Path];
  root?: string;
  row: number;
  rowSpan: number;
  size: Readonly<{ minHeight?: number; width: number }>;
}>;

/** Granular lock flags governing which table mutations are blocked. */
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

/** Frozen TableLockState instance with all lock flags set to false. */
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

/** Input specifying a table column width or row height resize target. */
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

/** Target column index and pixel width for a column resize step. */
export type TableColumnResize = Readonly<{
  colIndex: number;
  width: number;
}>;

/** Normalized column width or row height resize descriptor for a table. */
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

export { TablePlugin as BaseTablePlugin };
