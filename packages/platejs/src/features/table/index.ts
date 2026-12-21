import {
  AuthoredPolicyPort,
  definePlugin,
  type Editor,
  type ContentSlice,
  type Descendant,
  type Selection,
  SelectionApi,
  PointApi,
  RangeApi,
  type PluginExtendResult,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  LockPolicyPort,
  NodeApi,
  type NodeKey,
  type Path,
  type Range,
  pluginNodeType,
  type Transaction,
} from '../../core';
import { compileTableGrid } from './grid-cache.internal';
import {
  buildTableSlotGrid,
  expandUncrossedTableRect,
  type TableSlotCell,
  type TableSlotGrid,
  type TableSlotRect,
} from './grid-layout.internal';
import {
  applyTablePasteInTx,
  applySlotDuplicateColumnInTx,
  applySlotDuplicateRowInTx,
  applySlotInsertColumnInTx,
  applySlotInsertRowInTx,
  applySlotMergeInTx,
  applySlotMoveColumnInTx,
  applySlotMoveRowInTx,
  applySlotRemoveColumnsInTx,
  applySlotRemoveRowsInTx,
  copyTableTile,
  handleTableTxCommand,
  hasDefaultCellContent,
  removeTableCellInTx,
} from './grid-ops.internal';
import { tableInputSlots } from './input';
import {
  getPendingColumnWidthsBefore,
  isDeletedTableRow,
  isTableGridLocked,
} from './presentation.internal';
import { readSelectionView } from './selection-view.internal';
import { serializeTable, type TableFormat } from './serialize.internal';
import { getTableSpanIndex } from './span-index.internal';
import { TableTx } from './tx';

export { TableTx, tableCommands } from './tx';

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
  readonly at?: Path | Range;
  readonly before?: boolean;
  readonly index?: number;
  readonly [key: string]: unknown;
}

/** Configuration options for the table, row, and cell plugins. */
export interface TablePluginOptions {
  readonly component?: unknown;
  readonly defaultTableWidth?: number;
  readonly expandOnPaste?: boolean;
  readonly minColumnWidth?: number;
  readonly [key: string]: unknown;
}

const defaultTableOptions: TablePluginOptions = {};

function checkIndex(axis: 'column' | 'row', index: number, count: number) {
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new RangeError(`${axis} index must be a non-negative safe integer`);
  }
  if (index >= count) {
    throw new RangeError(`${axis} index exceeds table dimensions`);
  }
}

function checkSize(label: string, value: number) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${label} must be a positive finite number`);
  }
}

function tableWidths(table: TableElement, minimum: number, total?: number) {
  const count =
    TableMap.get(table).width ||
    (isElementNode(table.children[0]) ? table.children[0].children.length : 0);
  const pending = getPendingColumnWidthsBefore(table, count);
  const widths =
    pending?.length === count
      ? pending
      : (table.columnWidths ?? table.colSizes);
  const fallback =
    total && count
      ? computeEqualTableColumnWidths(count, total, minimum)
      : null;
  return Array.from({ length: count }, (_, i) => {
    const width = widths?.[i];
    return typeof width === 'number' && Number.isFinite(width) && width > 0
      ? width
      : (fallback?.[i] ?? minimum);
  });
}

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

function resolveTableTarget(editor: Editor, at: unknown, fallback?: string) {
  if (Array.isArray(at)) return { path: at as Path, root: fallback };
  if (!at) return null;
  const target =
    typeof at === 'object' && 'id' in at && !('children' in at) ? at.id : at;
  if (typeof target !== 'string' && !isElementNode(target)) return null;
  const current = fallback ?? editor.read.view.root() ?? 'main';
  const find = (root: string) => {
    const entry = editor.read.nodes.get(target, root);
    return entry
      ? {
          path: entry[1],
          root: root === 'main' && !editor.read.view.root() ? undefined : root,
        }
      : null;
  };
  const direct = find(current);
  if (direct) return direct;
  for (const root of [
    'main',
    ...Object.keys(editor.read.value().roots ?? {}),
  ]) {
    if (root === current) continue;
    const match = find(root);
    if (match) return match;
  }
  return null;
}

type TableMoveOptions = {
  readonly at?: unknown;
  readonly from?: number;
  readonly to: number | 'next' | 'previous';
};

type TableSortOptions = {
  readonly at?: unknown;
  readonly colIndex: number;
  readonly direction?: TableSortDirection;
};

function sortableRows(
  editor: Editor,
  table: TableElement,
  path: Path,
  root: string | undefined,
  colIndex: number
) {
  if (
    editor.read.view.isReadOnly() ||
    editor.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting' ||
    editor
      .getPort(LockPolicyPort)
      ?.isPathLocked(path, root, { includeDescendants: true }) ||
    isTableGridLocked(table)
  ) {
    return null;
  }
  const grid = buildTableSlotGrid(table);
  if (
    !grid ||
    !Number.isSafeInteger(colIndex) ||
    colIndex < 0 ||
    colIndex >= grid.w
  ) {
    return null;
  }
  let first = 0;
  while (first < grid.h && isHeaderRowNode(table.children[first])) first += 1;
  if (
    grid.h - first < 2 ||
    grid.cells.some((cell) => cell.rs > 1 && cell.r + cell.rs > first)
  ) {
    return null;
  }
  const rows = [];
  for (let index = first; index < grid.h; index++) {
    const cell = grid.cells[grid.slots[index][colIndex]];
    if (!cell || cell.cs !== 1) return null;
    rows.push({ index, text: NodeApi.string(cell.node).trim() });
  }
  return rows;
}

function sortTableRows(
  tx: Transaction,
  rows: Array<{ index: number; text: string }>,
  path: Path,
  root: string | undefined,
  direction: TableSortDirection
) {
  const order = rows.map((row) => row.index);
  const keys = rows.map((row) => ({
    ...row,
    numeric: /^([+-]?\d+(?:\.\d+)?)\s*(.*)$/.exec(row.text),
  }));
  // Choose a comparator for the entire column so mixed units stay transitive.
  const unit = keys.find((row) => row.text)?.numeric?.[2];
  const numeric =
    unit !== undefined &&
    keys.every((row) => !row.text || row.numeric?.[2] === unit);
  keys.sort((a, b) => {
    if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
    const comparison = numeric
      ? Number(a.numeric?.[1]) - Number(b.numeric?.[1])
      : a.text.localeCompare(b.text);
    return direction === 'desc' ? -comparison : comparison;
  });
  const first = order[0];
  let changed = false;
  for (const [to, { index }] of keys.entries()) {
    if (order[to] === index) continue;
    const from = order.indexOf(index, to + 1);
    tx.moveNode([...path, first + from], [...path, first + to], root, root);
    order.splice(from, 1);
    order.splice(to, 0, index);
    changed = true;
  }
  return changed;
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
  if (rawTarget !== undefined) {
    const match = resolveTableTarget(editor, rawTarget, root);
    if (!match) return null;
    ({ path, root } = match);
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

  const grid = compileTableGrid(found.table, editor.read.revision());
  const logicalCol =
    grid?.byPhysical.get(`${found.rowIdx}:${found.colIdx}`)?.c ?? found.colIdx;
  const colSpan = getColSpan(found.cell);
  const rowSpan = getRowSpan(found.cell);
  const { borderStyle } = found.table;
  const resolveBorder = (dir: BorderDirection) => {
    const explicit = found.cell.borders?.[dir];
    const visible = isCellBorderEdgeVisible(found.cell, dir, borderStyle);
    if (!visible) {
      return {
        color: explicit?.color ?? 'currentColor',
        style: explicit?.style ?? 'none',
        width: 0,
      };
    }
    return {
      color: explicit?.color ?? 'currentColor',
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
  const pending = getPendingColumnWidthsBefore(found.table, grid?.w ?? 0);
  const colWidths =
    pending?.length === grid?.w && pending ? pending : found.table.columnWidths;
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
      ...(logicalCol === 0 ? { left: resolveBorder('left') } : {}),
      right: resolveBorder('right'),
      ...(found.rowIdx === 0 ? { top: resolveBorder('top') } : {}),
    },
    col: logicalCol,
    colSpan,
    entry: [found.cell, found.cellPath],
    ...(root && root !== 'main' ? { root } : {}),
    row: found.rowIdx,
    rowSpan,
    size: {
      ...(minHeight !== undefined ? { minHeight } : {}),
      width,
    },
  };
}

function readTableSelectionInfo(
  editor: Editor,
  sel: Selection | null = editor.read.selection()
): TableSelection | null {
  if (!sel) return null;
  const root = SelectionApi.root(sel) ?? editor.read.view.root();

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
      const table = editor.read.node(sel.tablePath, root);
      if (!isElementNode(table)) return [];
      const grid = buildTableSlotGrid(table);
      if (!grid) return [];
      const resolve = ([r, c]: readonly [number, number], path?: Path) =>
        (path ? grid.byPhysical.get(`${r}:${c}`) : undefined) ??
        grid.cells[grid.slots[r]?.[c]];
      const from = resolve(sel.anchorCell, sel.anchorCellPath);
      const to = resolve(sel.focusCell, sel.focusCellPath);
      if (!from || !to) return [];
      const { r0, r1, c0, c1 } = expandUncrossedTableRect(grid, from, to);
      return grid.cells
        .filter(({ r, c }) => r >= r0 && r < r1 && c >= c0 && c < c1)
        .map(({ rowIdx, cellIdx }) => [...sel.tablePath, rowIdx, cellIdx]);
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
    const grid = buildTableSlotGrid(table);
    if (!grid) return null;
    let covered = 0;
    for (const entry of sortedCells) {
      const slot = grid.byPhysical.get(`${entry.rowIdx}:${entry.colIdx}`);
      if (!slot) return null;
      minRow = Math.min(minRow, slot.r);
      maxRow = Math.max(maxRow, slot.r + slot.rs - 1);
      minCol = Math.min(minCol, slot.c);
      maxCol = Math.max(maxCol, slot.c + slot.cs - 1);
      covered += slot.cs * slot.rs;
    }

    return {
      anchor: anchorKey,
      bounds: { maxCol, maxRow, minCol, minRow },
      cells: sortedCells.map((entry) => [entry.cell, entry.path] as const),
      focus: focusKey,
      rectangular: covered === (maxRow - minRow + 1) * (maxCol - minCol + 1),
      ...(root && root !== 'main' ? { root } : {}),
      table: [table, tablePath],
      tableKey,
    };
  }

  if (!('anchor' in sel)) return null;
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

  const grid = buildTableSlotGrid(table);
  if (!grid) return null;
  const from = grid.byPhysical.get(
    `${anchorFound.rowIdx}:${anchorFound.colIdx}`
  );
  const to = grid.byPhysical.get(`${focusFound.rowIdx}:${focusFound.colIdx}`);
  if (!from || !to) return null;
  const {
    c0: minCol,
    c1,
    r0: minRow,
    r1,
  } = expandUncrossedTableRect(grid, from, to);
  const maxCol = c1 - 1;
  const maxRow = r1 - 1;
  const cells: Array<readonly [TableCellElement, Path]> = [];
  for (const cell of grid.cells) {
    if (cell.r >= minRow && cell.r < r1 && cell.c >= minCol && cell.c < c1) {
      cells.push([
        cell.node as TableCellElement,
        [...tablePath, cell.rowIdx, cell.cellIdx],
      ]);
    }
  }
  if (cells.length === 0) return null;

  return {
    anchor: anchorKey,
    bounds: { maxCol, maxRow, minCol, minRow },
    cells,
    focus: focusKey,
    rectangular: true,
    ...(root && root !== 'main' ? { root } : {}),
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
  at?: unknown,
  selection: Selection | null = editor.read.selection()
): BorderTargetScope | null {
  if (Array.isArray(at)) {
    const root =
      selection && 'root' in selection
        ? (selection.root ?? undefined)
        : undefined;
    const rowPath = at;
    const row = editor.read.node(rowPath, root);
    if (isTableRowNode(row) && isElementNode(row)) {
      return resolveBorderTargetScope(editor, undefined, {
        kind: 'node',
        paths: row.children.map((_, i) => [...rowPath, i]),
        root,
      });
    }
  }
  const tableSel =
    at === undefined ? readTableSelectionInfo(editor, selection) : null;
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
): TableBorderStates | null {
  const scope = resolveBorderTargetScope(editor, at);
  if (!scope) return null;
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
    readonly getBoundingClientRect?: () => { readonly width: number };
    readonly offsetWidth?: number;
    readonly querySelectorAll?: (sel: string) => Iterable<unknown>;
  },
  columnCount: number
): number[] | null {
  if (columnCount <= 0 || !tableEl?.querySelectorAll) return null;
  const tableRectW = tableEl.getBoundingClientRect?.().width ?? 0;
  const tableOffsetW = tableEl.offsetWidth ?? 0;
  const rawScaleX =
    tableOffsetW > 0 && Math.abs(tableRectW - tableOffsetW) > 0.5
      ? tableRectW / tableOffsetW
      : 1;
  const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0.05 ? rawScaleX : 1;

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
      const rectW = (cols[i]?.getBoundingClientRect?.().width ?? 0) / scaleX;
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
      const widths = cells.map(
        (c) => (c.getBoundingClientRect?.().width ?? 0) / scaleX
      );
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
      const w = (cell.getBoundingClientRect?.().width ?? 0) / scaleX / span;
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

function tableSelectionAt(editor: Editor, at?: unknown) {
  if (at === undefined) {
    return readSelectionView(editor, readTableSelectionInfo);
  }
  if (typeof at === 'string' || Array.isArray(at) || isElementNode(at)) {
    const target = resolveTableTarget(editor, at, editor.read.view.root());
    if (!target) return null;
    return readTableSelectionInfo(editor, {
      kind: 'node',
      mode: 'block',
      paths: [target.path],
      anchorPath: target.path,
      focusPath: target.path,
      root: target.root,
    });
  }
  return readTableSelectionInfo(editor, at as Selection);
}

type HeaderOptions = {
  at?: unknown;
  colIndex?: number;
  rowIndex?: number;
  scope?: 'cell' | 'column' | 'row';
};

function headerTarget(
  editor: Editor,
  { at, colIndex, rowIndex, scope = 'row' }: HeaderOptions
) {
  for (const [axis, index] of [
    ['column', colIndex],
    ['row', rowIndex],
  ] as const) {
    if (index === undefined) continue;
    if (!Number.isSafeInteger(index) || index < 0) {
      throw new TypeError(
        `Table ${axis} index must be a non-negative safe integer.`
      );
    }
    if (scope !== axis) {
      throw new TypeError(
        `Table header ${axis === 'row' ? 'rowIndex' : 'colIndex'} requires scope: "${axis}".`
      );
    }
  }
  const view = tableSelectionAt(editor, at);
  if (!view) return null;
  const [table, path] = view.table;
  const direct = resolveTableTarget(editor, at, view.root);
  const whole = direct?.path.length === path.length;
  const { minRow, maxRow, minCol, maxCol } = view.bounds;
  const grid = buildTableSlotGrid(table);
  if (!grid) return null;
  const cells =
    scope === 'cell'
      ? whole
        ? view.cells.slice(0, 1)
        : view.cells
      : grid.cells
          .filter(({ r, c }) => {
            if (scope === 'column') {
              return colIndex !== undefined || whole
                ? c === (colIndex ?? 0)
                : c >= minCol && c <= maxCol;
            }
            if (rowIndex !== undefined || whole) return r === (rowIndex ?? 0);
            if (direct?.path.length === path.length + 1) {
              return r === direct.path.at(-1);
            }
            return r >= minRow && r <= maxRow;
          })
          .map(
            ({ node, rowIdx, cellIdx }) =>
              [node, [...path, rowIdx, cellIdx]] as const
          );
  return cells.length ? { table, cells, root: view.root } : null;
}

function clearTableCellsInTx(
  tx: Transaction,
  editor: Editor,
  view: TableSelection | null,
  text?: string
): boolean {
  if (!view || isTableGridLocked(view.table[0])) return false;
  const { root, cells } = view;
  const locks = editor.getPort(LockPolicyPort);
  const doc = tx.getValue();
  for (const [, path] of cells) {
    if (locks?.isPathLocked(path, root, { includeDescendants: true })) {
      return false;
    }
    for (let depth = 1; depth <= path.length; depth++) {
      const node = getNodeAtDoc(doc, path.slice(0, depth), root);
      if (
        !isElementNode(node) ||
        editor.read.schema.element(node.type)?.behavior.readOnly
      ) {
        return false;
      }
    }
  }
  let cleared = false;
  for (const [, path] of cells) {
    const cell = getNodeAtDoc(doc, path, root);
    if (!isCellElement(cell)) continue;
    if (hasDefaultCellContent(cell)) continue;
    tx.removeNodes(path, 0, cell.children.length, root);
    tx.insertNodes(
      path,
      0,
      [{ children: [{ text: '' }], type: 'paragraph' }],
      root
    );
    cleared = true;
  }
  if (text) {
    const focus =
      cells.find(([cell]) => editor.read.key(cell, root) === view.focus) ??
      cells.at(-1);
    if (!focus) return false;
    const at = tx.points.start(focus[1], root);
    if (!at) return false;
    const previous = tx.selection();
    const preserve =
      previous && (SelectionApi.root(previous) ?? 'main') !== (root ?? 'main');
    tx.text.insert(text, { at, root });
    if (preserve) tx.setSelection(previous);
    else {
      const end = tx.points.end(focus[1], root);
      if (end) {
        tx.setSelection({
          kind: 'text',
          anchor: end,
          focus: end,
          ...(root ? { root } : {}),
        });
      }
    }
    return true;
  }
  return cleared;
}

function insertCellText(editor: Editor, tx: Transaction, rawInput: unknown) {
  const { text, options } = (rawInput ?? {}) as {
    text?: string;
    options?: { at?: Selection; root?: string };
  };
  if (!text) return undefined;
  const at = options?.at;
  if (at && (typeof at !== 'object' || !('anchor' in at || 'kind' in at))) {
    return undefined;
  }
  const selection =
    at && 'anchor' in at
      ? {
          ...at,
          kind: 'text' as const,
          root: SelectionApi.root(at) ?? options?.root,
        }
      : (at ?? tx.selection());
  if (
    !selection ||
    (selection.kind === 'text' &&
      selection.anchor.path.length === selection.focus.path.length &&
      selection.anchor.path.every(
        (part, index) => part === selection.focus.path[index]
      ))
  ) {
    return undefined;
  }
  const view = deleteCellSelection(editor, selection);
  if (!view) return undefined;
  return clearTableCellsInTx(tx, editor, view, text);
}

function deleteBesideTable(editor: Editor, tx: Transaction, forward: boolean) {
  const selection = tx.selection();
  if (!selection) return undefined;
  const root = SelectionApi.root(selection) ?? undefined;
  const doc = tx.getValue();
  const locks = editor.getPort(LockPolicyPort);
  const isTable = (path: Path) =>
    getNodeAtDoc(doc, path, root)?.type === 'table';
  if (selection.kind === 'node') {
    const related = selection.paths.some(
      (path) =>
        isTable(path.slice(0, 1)) ||
        (path.length === 1 && isTable([path[0] + (forward ? 1 : -1)]))
    );
    if (!related) return undefined;
    for (const path of selection.paths) {
      if (locks?.isPathLocked(path, root, { includeDescendants: true })) {
        return false;
      }
      for (let depth = 1; depth <= path.length; depth++) {
        const node = getNodeAtDoc(doc, path.slice(0, depth), root);
        if (
          !isElementNode(node) ||
          editor.read.schema.element(node.type)?.behavior.readOnly ||
          (isCellElement(node) && depth === path.length) ||
          (isTableRowNode(node) && depth === path.length)
        ) {
          return false;
        }
      }
    }
    tx.slice.delete();
    return true;
  }
  if (selection.kind !== 'text' || !RangeApi.isCollapsed(selection)) {
    return undefined;
  }
  const { path, offset } = selection.anchor;
  if (path.length !== 2 || offset !== 0 || path[1] !== 0) return undefined;
  const index = path[0];
  const tableIndex = index + (forward ? 1 : -1);
  if (tableIndex < 0 || !isTable([tableIndex])) return undefined;
  const paragraph = getNodeAtDoc(doc, [index], root);
  if (!isElementNode(paragraph) || paragraph.type !== 'paragraph') {
    return undefined;
  }
  const empty =
    paragraph.children.length === 1 && paragraph.children[0].text === '';
  if (forward && !empty) return undefined;
  if (locks?.isPathLocked([index], root, { includeDescendants: true })) {
    return false;
  }
  const trailing =
    !root &&
    index === doc.children.length - 1 &&
    editor.kit.pluginsByKey.has('trailingBlock');
  if (empty && !trailing) tx.removeNodes([], index, 1, root);
  const point = forward
    ? tx.points.start([index], root)
    : tx.points.end([tableIndex], root);
  if (point) {
    tx.setSelection({
      kind: 'text',
      anchor: point,
      focus: point,
      ...(root ? { root } : {}),
    });
  }
  return true;
}

function deleteCellSelection(editor: Editor, at?: Selection) {
  const selection = at ?? editor.read.selection();
  if (
    !selection ||
    (selection.kind !== 'grid' &&
      selection.kind !== 'node' &&
      selection.kind !== 'text')
  ) {
    return null;
  }
  const view = readTableSelectionInfo(editor, selection);
  if (!view || (selection.kind === 'text' && view.cells.length < 2)) {
    return null;
  }
  const depth = view.table[1].length;
  if (
    selection.kind === 'node' &&
    selection.paths.some(
      (path) => path.length <= depth || path.length > depth + 2
    )
  ) {
    return null;
  }
  return view;
}

function resolveTableEntryForTarget(
  editor: Editor,
  at: unknown,
  fallback?: string
): readonly [TableElement, Path, string | undefined] | null {
  const target = resolveTableTarget(editor, at, fallback);
  if (!target) return null;
  const { path: candidatePath, root } = target;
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

function subdivisionSize(value: unknown) {
  if (value === undefined) return 1;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_TABLE_SPAN
  ) {
    throw new TypeError('Invalid table subdivision size.');
  }
  return value;
}

function canSplitTableCells(
  editor: Editor,
  options?: Readonly<{ at?: unknown; columns?: number; rows?: number }>
): boolean {
  const hasSubdivision =
    options?.rows !== undefined || options?.columns !== undefined;
  const scope = resolveBorderTargetScope(editor, options?.at);
  if (!scope || isTableGridLocked(scope.table)) return false;
  const cells = scope.cells.map(({ cell }) => cell);
  if (cells.length === 0) return false;
  if (hasSubdivision) {
    const subRows = subdivisionSize(options?.rows);
    const subCols = subdivisionSize(options?.columns);
    if (
      (subRows === 1 && subCols === 1) ||
      subRows * subCols > MAX_TABLE_GRID_CELLS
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

const spanProperty = {
  placement: 'element',
  value: {
    kind: 'number',
    validate: (value: unknown) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
  },
};
function validTableBorders(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([side, border]) => {
    if (
      !['top', 'right', 'bottom', 'left'].includes(side) ||
      !border ||
      typeof border !== 'object' ||
      Array.isArray(border)
    ) {
      return false;
    }
    return Object.entries(border).every(([key, v]) =>
      key === 'width'
        ? typeof v === 'number' && Number.isFinite(v) && v >= 0
        : (key === 'style' || key === 'color') && typeof v === 'string'
    );
  });
}

/** Headless plugin defining table data and header cell nodes. */
export const BaseTableCellPlugin = definePlugin({
  __nodeType: pluginNodeType<TableCellElement>(),
  dom: {
    element: (el) => ({
      tag: el.type === 'th' || el.header === true ? 'th' : 'td',
      attrs: {
        ...(getColSpan(el) > 1 ? { colspan: String(getColSpan(el)) } : {}),
        ...(getRowSpan(el) > 1 ? { rowspan: String(getRowSpan(el)) } : {}),
      },
    }),
  },
  key: 'tableCell',
  node: {
    blockContent: false,
    content: 'block+',
    contentMin: 1,
    defaultChild: 'paragraph',
    structure: { kind: 'grid', role: 'cell' },
    type: 'tableCell',
    properties: {
      colSpan: spanProperty,
      rowSpan: spanProperty,
      borders: {
        placement: 'element',
        value: { kind: 'json', validate: validTableBorders },
      },
    },
  },
  options: defaultTableOptions,
});

/** Headless plugin defining table row nodes inside table elements. */
export const BaseTableRowPlugin = definePlugin({
  __nodeType: pluginNodeType<TableRowElement>(),
  dependencies: [BaseTableCellPlugin],
  dom: { element: () => ({ tag: 'tr' }) },
  key: 'tableRow',
  node: {
    blockContent: false,
    content: '(tableCell|td|th)*',
    contentMin: 0,
    defaultChild: 'tableCell',
    structure: { kind: 'grid', role: 'row' },
    type: 'tableRow',
  },
  options: defaultTableOptions,
});

function repairTableGrid({
  node,
  path,
  root,
  tx,
}: {
  node: unknown;
  path: Path;
  root?: string;
  tx: Transaction;
}) {
  if (
    !isElementNode(node) ||
    node.type !== 'table' ||
    isTableGridLocked(node as TableElement, true)
  ) {
    return;
  }
  const rows = node.children;
  if (
    !rows.length ||
    !rows.every(
      (row): row is ElementNode => isElementNode(row) && isTableRowNode(row)
    )
  ) {
    return;
  }
  const map = TableMap.get(node);
  if (
    !map.width ||
    (!map.hasSpans && map.cellCount === map.width * map.height)
  ) {
    return;
  }
  const { cellType } = inferTableRowAndCellTypes(node);
  let ordinal = 0;
  for (const [rowIndex, row] of rows.entries()) {
    if (!row.children.every(isCellElement)) return;
    if (isDeletedTableRow(row)) {
      ordinal += row.children.length;
      continue;
    }
    const rowPath = [...path, rowIndex];
    for (const [cellIndex, cell] of row.children.entries()) {
      if (map.cellRows[ordinal] !== rowIndex) return;
      const colSpan = map.cellColSpans[ordinal];
      const rowSpan = map.cellRowSpans[ordinal];
      if (getColSpan(cell) !== colSpan || getRowSpan(cell) !== rowSpan) {
        tx.setNodeProps(
          [...rowPath, cellIndex],
          {
            colSpan: colSpan > 1 ? colSpan : undefined,
            rowSpan: rowSpan > 1 ? rowSpan : undefined,
          },
          root
        );
      }
      ordinal += 1;
    }
    let missing = 0;
    for (let col = 0; col < map.width; col++) {
      if (map.ordinalAt(rowIndex, col) < 0) missing += 1;
    }
    if (missing) {
      tx.insertNodes(
        rowPath,
        row.children.length,
        Array.from({ length: missing }, () => createEmptyCell('', cellType)),
        root
      );
    }
  }
}

const tableClipboard: PluginExtendResult['readMiddleware'] = ({ around }) => [
  around('slice.export', ({ editor, input, next }) => {
    const { selection } = input as { selection: Selection | null };
    const view = readTableSelectionInfo(editor, selection);
    const base: ContentSlice = next();
    if (
      selection?.kind === 'text' &&
      selection.anchor.path[0] !== selection.focus.path[0]
    ) {
      const content = base.content.map((block, index) => {
        if (!isElementNode(block) || block.type !== 'table') return block;
        const table = block as TableElement;
        if (!table.columnWidths && !table.colSizes) return block;
        const widths = TableMap.get(table).width;
        const start = index === 0 ? -widths : 0;
        const end = index === base.content.length - 1 ? widths : undefined;
        return {
          ...table,
          ...(table.columnWidths && {
            columnWidths: table.columnWidths.slice(start, end),
          }),
          ...(table.colSizes && { colSizes: table.colSizes.slice(start, end) }),
        };
      });
      return { ...base, content };
    }
    if (!view?.rectangular || !base.content.length) return base;
    const projected = base.content[0];
    const projectedTable =
      isElementNode(projected) && projected.type === 'table' ? projected : null;
    if (
      view.cells.length === 1 &&
      selection?.kind === 'text' &&
      projectedTable
    ) {
      const row = projectedTable.children[0];
      const cell = row && isElementNode(row) ? row.children[0] : null;
      if (
        cell &&
        isElementNode(cell) &&
        isCellElement(cell) &&
        cell.children.length > 1
      ) {
        return {
          ...base,
          content: cell.children,
          openStart: Math.max(0, base.openStart - 3),
          openEnd: Math.max(0, base.openEnd - 3),
        };
      }
    }
    if (view.cells.length < 2 && selection?.kind !== 'grid') return base;
    const [table] = view.table;
    const { minCol, maxCol, minRow, maxRow } = view.bounds;
    const selected = new Set(view.cells.map(([cell]) => cell));
    const rows = table.children.slice(minRow, maxRow + 1).map((row) => {
      if (!isElementNode(row)) return row;
      return {
        ...row,
        children: row.children.filter((cell) =>
          selected.has(cell as TableCellElement)
        ),
      };
    });
    const copied = {
      ...(projectedTable ?? table),
      children: rows,
      ...(table.columnWidths
        ? { columnWidths: table.columnWidths.slice(minCol, maxCol + 1) }
        : {}),
      ...(table.colSizes
        ? { colSizes: table.colSizes.slice(minCol, maxCol + 1) }
        : {}),
    };
    const authored = editor.getPort(AuthoredPolicyPort);
    const content = authored?.project({ children: [copied] }, 'proposed')
      .children ?? [copied];
    return { ...base, content, openStart: 0, openEnd: 0 };
  }),
];

function vetoTableTransfer({
  edge,
  from,
  intent,
  payload,
  relation,
  target: [target, path],
}: {
  edge: 'after' | 'before' | 'inside';
  from: Editor;
  intent: 'copy' | 'move';
  payload: {
    kind: string;
    nodes: readonly ElementNode[];
    parentKeys: ReadonlyArray<NodeKey | null>;
  };
  relation: string;
  target: readonly [ElementNode, Path];
}) {
  if (payload.kind !== 'nodes') return false;
  const { nodes, parentKeys } = payload;
  if (nodes.some(isCellElement)) return true;
  if (!nodes.some(isTableRowNode)) return false;
  const parent = parentKeys[0];
  if (
    !parent ||
    relation !== 'document' ||
    edge === 'inside' ||
    !isTableRowNode(target) ||
    !nodes.every((node, i) => isTableRowNode(node) && parentKeys[i] === parent)
  ) {
    return true;
  }
  const table = from.read.nodes.get(parent)?.[0];
  const row = path.at(-1);
  if (
    !isElementNode(table) ||
    row === undefined ||
    table.children[row] !== target
  ) {
    return true;
  }
  const { rowIndex, spannedRows, spannedGaps } = getTableSpanIndex(
    table,
    from.read.revision()
  );
  return (
    spannedGaps.has(row + (edge === 'after' ? 1 : 0)) ||
    (intent === 'move' &&
      nodes.some((node) => spannedRows.has(rowIndex.get(node) ?? -1)))
  );
}

/** Headless plugin providing table editing, selection, merging, resizing, and borders. */
const tablePlugin = definePlugin({
  __nodeType: pluginNodeType<TableElement>(),
  contributions: [{ point: { id: 'transfer.veto' }, value: vetoTableTransfer }],
  dependencies: [BaseTableRowPlugin],
  surfaces: TableTx.spec.surfaces,
  readMiddleware: tableClipboard,
  corrections: [{ correct: repairTableGrid }],
  api: ({ editor, options: pluginOptions }) => {
    const config =
      (pluginOptions.initialState as TablePluginOptions | undefined) ??
      pluginOptions;
    const min = config.minColumnWidth ?? 48;
    const columnWidths = (table: TableElement) =>
      tableWidths(table, min, config.defaultTableWidth);
    const apiObj = {
      borders: (
        options?: Readonly<{ at?: unknown }>
      ): TableBorderStates | null => readTableBorderStates(editor, options?.at),
      canSortColumn: ({ at, colIndex }: TableSortOptions): boolean => {
        const view = tableSelectionAt(editor, at);
        return (
          !!view &&
          !!sortableRows(
            editor,
            view.table[0],
            view.table[1],
            view.root,
            colIndex
          )
        );
      },
      canMoveColumn: (options: TableMoveOptions): boolean =>
        !editor.read.view.isReadOnly() &&
        editor.read.transaction((tx) =>
          tx.plugin(TablePlugin).moveColumn(options)
        ),
      canMoveRow: (options: TableMoveOptions): boolean =>
        !editor.read.view.isReadOnly() &&
        editor.read.transaction((tx) =>
          tx.plugin(TablePlugin).moveRow(options)
        ),
      canMerge: (): boolean => {
        if (editor.read.view.isReadOnly()) return false;
        const selection = readTableSelectionInfo(editor);
        return !!selection?.rectangular && selection.cells.length > 1;
      },
      canSplit: (
        options?: Readonly<{ at?: unknown; columns?: number; rows?: number }>
      ): boolean =>
        !editor.read.view.isReadOnly() &&
        config.allowCellSpanEditing !== false &&
        canSplitTableCells(editor, options),
      cell: (target?: unknown): TableCellInfo | null =>
        readTableCellInfo(editor, target),
      columnWidths,
      header: (options: HeaderOptions = {}): boolean | 'mixed' | null => {
        const target = headerTarget(editor, options);
        if (!target) return null;
        const first = target.cells[0][0].header === true;
        return target.cells.every(([node]) => (node.header === true) === first)
          ? first
          : 'mixed';
      },
      createResize: (
        table: TableElement,
        target: TableResizeTarget
      ): ((delta: number) => TableResize) => {
        if (isTableGridLocked(table)) {
          throw new RangeError(
            'Resolve the pending table change before resizing'
          );
        }
        const { rowIndex, height, colIndex } = target;
        if (rowIndex !== undefined) {
          checkIndex('row', rowIndex, table.children.length);
          checkSize('row height', height);
          return (delta) => {
            if (!Number.isFinite(delta)) {
              throw new TypeError('Resize delta must be finite');
            }
            return { rowIndex, height: Math.max(1, height + delta) };
          };
        }
        const widths = target.widths ?? columnWidths(table);
        if (target.widths) {
          if (widths.length !== TableMap.get(table).width) {
            throw new TypeError('Expected one width per table column.');
          }
          for (const width of widths) checkSize('column width', width);
        }
        checkIndex('column', colIndex, widths.length);
        const left = widths[colIndex];
        const right = widths[colIndex + 1];
        checkSize('column width', left);
        if (right !== undefined) checkSize('column width', right);
        return (delta) => {
          if (!Number.isFinite(delta)) {
            throw new TypeError('Resize delta must be finite');
          }
          const movement = Math.max(
            Math.min(min - left, 0),
            Math.min(
              delta,
              right === undefined ? Infinity : Math.max(0, right - min)
            )
          );
          const columns: [TableColumnResize, ...TableColumnResize[]] = [
            { colIndex, width: left + movement },
          ];
          if (right !== undefined) {
            columns.push({ colIndex: colIndex + 1, width: right - movement });
          }
          if (target.widths && !table.columnWidths && !table.colSizes) {
            for (const [index, width] of widths.entries()) {
              if (index !== colIndex && index !== colIndex + 1) {
                columns.push({ colIndex: index, width });
              }
            }
          }
          return { columns };
        };
      },
      getMap: (table: ElementNode) => TableMap.get(table),
      lockState: (options?: Readonly<{ at?: unknown }>): TableLockState =>
        computeTableLockState(editor, options),
    };
    Object.defineProperty(apiObj, Symbol.for('platejs.txCommand'), {
      configurable: true,
      enumerable: true,
      value: (tx: Transaction, command: string, input: unknown) =>
        command === 'insertText'
          ? insertCellText(editor, tx, input)
          : handleTableTxCommand(tx, command, input),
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
  slots: tableInputSlots(),
  node: {
    content: '(tableRow|tr)+',
    contentMin: 1,
    defaultChild: 'tableRow',
    structure: { kind: 'grid', role: 'grid' },
    type: 'table',
    properties: {
      columnWidths: {
        placement: 'element',
        value: {
          kind: 'json',
          validate: (value: unknown) =>
            Array.isArray(value) &&
            value.every(
              (width) =>
                width === null ||
                (typeof width === 'number' &&
                  Number.isFinite(width) &&
                  width > 0)
            ),
        },
      },
    },
  },
  options: defaultTableOptions,
  renderStatic: (_node, childrenHtml) =>
    `<table><tbody>${childrenHtml}</tbody></table>`,
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    const ed = ctx.editor as Editor;
    const pluginOptions = ctx.options as TablePluginOptions;
    const config =
      (pluginOptions.initialState as TablePluginOptions | undefined) ??
      pluginOptions;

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
      let root =
        ed.read.view.root() ?? (sel && 'root' in sel ? sel.root : undefined);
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

      const range =
        opts?.at &&
        typeof opts.at === 'object' &&
        'anchor' in opts.at &&
        'focus' in opts.at
          ? (opts.at as { anchor: { path: Path }; focus: { path: Path } })
          : null;
      const target = resolveTableTarget(
        ed,
        range?.anchor.path ?? opts?.at,
        root
      );
      if (opts?.at !== undefined && !target) return null;
      if (target) ({ root } = target);
      const atPath = target?.path ?? null;
      const atHit = findTableAncestor(atPath);
      if (!tablePath && atHit) {
        ({ tablePath } = atHit);
      }

      let anchorCellPath: Path | null = atHit?.cellPath ?? null;
      let focusCellPath: Path | null = range
        ? (findTableAncestor(range.focus.path)?.cellPath ?? null)
        : null;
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

      if (!atHit && sel?.kind === 'node' && sel.paths.length > 1) {
        const selected = new Set(
          sel.paths.map((path) => cellAtPhysical(path)?.id)
        );
        if (selected.has(undefined) || !anchorCell || !focusCell) return null;
        const bounds = expandUncrossedTableRect(grid, anchorCell, focusCell);
        for (let r = bounds.r0; r < bounds.r1; r++) {
          for (let c = bounds.c0; c < bounds.c1; c++) {
            if (!selected.has(grid.slots[r][c])) return null;
          }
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
      const selection = tx.selection();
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
            removeTableCellInTx(tx, rowPath, cell.cellIdx, root);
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
      if (
        isMultiCell &&
        !ctxInfo.opts?.at &&
        explicitIndex === undefined &&
        selection?.kind === 'text'
      ) {
        const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
        const remaining = isElementNode(updated) && buildTableSlotGrid(updated);
        if (remaining) {
          const endpoint = (path: Path) => {
            const row = path[tablePath.length];
            const cell =
              remaining.cells[
                remaining.slots[row]?.[Math.min(c0, remaining.w - 1)]
              ];
            if (!cell) return null;
            const target = [...tablePath, cell.rowIdx, cell.cellIdx];
            return c0 >= remaining.w
              ? tx.points.end(target, root)
              : tx.points.start(target, root);
          };
          const anchor = endpoint(selection.anchor.path);
          const focus = endpoint(selection.focus.path);
          if (anchor && focus) tx.selection.set({ anchor, focus });
        }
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
        const at = ctxInfo.opts?.at;
        const textRange =
          at && typeof at === 'object' && 'anchor' in at && 'focus' in at;
        if (!textRange && (rect.c0 !== 0 || rect.c1 !== grid.w)) {
          return false;
        }
        ({ r0, r1 } = rect);
        if (
          textRange &&
          r0 === 0 &&
          r1 === grid.h &&
          table.children.some(isDeletedTableRow)
        ) {
          // Keep the targeted rows visible to the review guard before the
          // whole-table shortcut can turn the range into a table removal.
          tx.removeNodes(tablePath, r0, r1 - r0, root);
          return true;
        }
      } else if (anchorCell) {
        r0 = anchorCell.r;
        r1 = anchorCell.r + anchorCell.rs;
      } else {
        r0 = 0;
        r1 = 1;
      }
      const collapse =
        isMultiCell &&
        !ctxInfo.opts?.at &&
        explicitIndex === undefined &&
        tx.selection()?.kind === 'text';
      const removed = applySlotRemoveRowsInTx(
        tx,
        table,
        tablePath,
        r0,
        r1,
        root,
        () => removeTx(tablePath),
        ed.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting'
      );
      if (removed && collapse && r1 - r0 < grid.h) {
        const point =
          r1 === grid.h
            ? tx.points.end([...tablePath, r0 - 1], root)
            : tx.points.start([...tablePath, r0], root);
        if (point) tx.selection.set(point);
      }
      return removed;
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
      const inserted = applySlotInsertColumnInTx(
        tx,
        table,
        tablePath,
        targetCol,
        root,
        config
      );
      if (inserted && (opts?.select || (anchorCell && !tx.selection()))) {
        const point = tx.points.start(
          [...tablePath, anchorCell?.rowIdx ?? 0, targetCol],
          root
        );
        if (point) tx.selection.set(point);
      }
      return inserted;
    };

    const insertRowTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions, index);
      if (!ctxInfo) return false;
      const { anchorCell, explicitIndex, opts, root, table, tablePath } =
        ctxInfo;
      const at = opts?.at;
      const row =
        Array.isArray(at) && at.length === tablePath.length + 1
          ? at[tablePath.length]
          : undefined;
      const targetRow =
        row !== undefined && explicitIndex === undefined
          ? row + (opts?.before ? 0 : 1)
          : explicitIndex !== undefined
            ? explicitIndex
            : anchorCell
              ? opts?.before
                ? anchorCell.r
                : anchorCell.r + anchorCell.rs
              : 0;
      if (!Number.isSafeInteger(targetRow) || targetRow < 0) return false;
      const inserted = applySlotInsertRowInTx(
        tx,
        table,
        tablePath,
        targetRow,
        root
      );
      if (inserted && (opts?.select || (anchorCell && !tx.selection()))) {
        const point = tx.points.start([...tablePath, targetRow, 0], root);
        if (point) tx.selection.set(point);
      }
      return inserted;
    };

    const duplicateRowTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions);
      if (!ctxInfo || isTableGridLocked(ctxInfo.table as TableElement)) {
        return false;
      }
      const { table, tablePath, grid, root, opts } = ctxInfo;
      const row =
        Array.isArray(opts?.at) && opts.at.length === tablePath.length + 1
          ? opts.at[tablePath.length]
          : ctxInfo.explicitIndex;
      const anchor =
        row === undefined
          ? ctxInfo.anchorCell
          : grid.byPhysical.get(`${row}:0`);
      if (!anchor) return false;
      const inserted = applySlotDuplicateRowInTx(
        ed,
        tx,
        table,
        tablePath,
        anchor,
        root
      );
      if (inserted && opts?.select) {
        const point = tx.points.start(
          [...tablePath, anchor.r + anchor.rs, 0],
          root
        );
        if (point) tx.selection.set(point);
      }
      return inserted;
    };

    const duplicateColumnTx = (
      tablePathOrOptions?: Path | TableAxisCommandOptions
    ): boolean => {
      const ctxInfo = resolveTxGridContext(tablePathOrOptions);
      if (
        !ctxInfo?.anchorCell ||
        isTableGridLocked(ctxInfo.table as TableElement)
      ) {
        return false;
      }
      return applySlotDuplicateColumnInTx(
        ed,
        tx,
        ctxInfo.table,
        ctxInfo.tablePath,
        ctxInfo.anchorCell,
        ctxInfo.root
      );
    };

    const moveAxis = (
      axis: 'column' | 'row',
      options: TableMoveOptions
    ): boolean => {
      const valid = (index: number) =>
        Number.isSafeInteger(index) && index >= 0;
      if (
        (options.from !== undefined && !valid(options.from)) ||
        (options.to !== 'previous' &&
          options.to !== 'next' &&
          !valid(options.to))
      ) {
        throw new TypeError('Invalid table move index or direction.');
      }
      const context = resolveTxGridContext(options);
      if (
        !context ||
        ed.read.view.isReadOnly() ||
        (
          ed.api.authored as { view?: () => { preview?: string } } | undefined
        )?.view?.()?.preview ||
        isTableGridLocked(context.table as TableElement)
      ) {
        return false;
      }
      const { anchorCell, rect, table, tablePath, root } = context;
      if (ed.getPort(LockPolicyPort)?.isPathLocked(tablePath, root)) {
        return false;
      }
      const row = axis === 'row';
      if (
        options.from === undefined &&
        rect &&
        (row ? rect.r1 - rect.r0 : rect.c1 - rect.c0) > 1
      ) {
        return false;
      }
      const source = row ? anchorCell?.r : anchorCell?.c;
      const direct = row
        ? resolveTableTarget(ed, options.at, root)?.path
        : undefined;
      const from =
        options.from ??
        source ??
        (direct?.length === tablePath.length + 1 ? direct.at(-1) : undefined);
      if (from === undefined) return false;
      const to =
        typeof options.to === 'number'
          ? options.to
          : from + (options.to === 'next' ? 1 : -1);
      const move = row ? applySlotMoveRowInTx : applySlotMoveColumnInTx;
      return move(tx, table, tablePath, from, to, root);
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
        if (config.allowCellSpanEditing === false) return false;
        hasSubdivision =
          opts?.columns !== undefined || opts?.rows !== undefined;
        subCols = subdivisionSize(opts?.columns);
        subRows = subdivisionSize(opts?.rows);
        const context = resolveTxGridContext(opts);
        if (!context?.anchorCell) return false;
        if (
          hasSubdivision &&
          ((subCols === 1 && subRows === 1) ||
            context.isMultiCell ||
            context.anchorCell.cs !== 1 ||
            context.anchorCell.rs !== 1 ||
            (context.grid.w + subCols - 1) * (context.grid.h + subRows - 1) >
              MAX_TABLE_GRID_CELLS)
        ) {
          return false;
        }
        ({ tablePath, root } = context);
        rowIndex = context.anchorCell.rowIdx;
        cellIndex = context.anchorCell.cellIdx;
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
            } else if (config.defaultTableWidth) {
              baseWidths = tableWidths(
                tableEl,
                config.minColumnWidth ?? 48,
                config.defaultTableWidth
              );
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
          if (didSplit && tableSel.rectangular) {
            const updated = getNodeAtDoc(
              tx.getValue(),
              selTablePath,
              tableSel.root
            );
            const grid = isElementNode(updated) && buildTableSlotGrid(updated);
            if (grid) {
              const { minRow, maxRow, minCol, maxCol } = tableSel.bounds;
              const paths = grid.cells
                .filter(
                  ({ r, c }) =>
                    r >= minRow && r <= maxRow && c >= minCol && c <= maxCol
                )
                .map(({ rowIdx, cellIdx }) => [
                  ...selTablePath,
                  rowIdx,
                  cellIdx,
                ]);
              tx.selection.setNodes(paths, { root: tableSel.root });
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
          ...(cs > 1 ? { colSpan: undefined } : {}),
          ...(rs > 1 ? { rowSpan: undefined } : {}),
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
            createEmptyCell(
              '',
              cell.type === 'th' ? 'th' : rowCellType,
              cell.header === true
            )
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

    const clearCellsTx = (options?: Readonly<{ at?: unknown }>): boolean =>
      clearTableCellsInTx(tx, ed, tableSelectionAt(ed, options?.at));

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
      if (
        parentPath.length === 0 &&
        readParentChildrenCount(tx.getValue()) === 0
      ) {
        tx.insertNodes(
          [],
          0,
          [{ type: 'paragraph', children: [{ text: '' }] }],
          root
        );
      }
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
      let candidatePath =
        at !== undefined
          ? (resolveTableTarget(ed, at, root)?.path ?? null)
          : null;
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

    const resize = (input: TableResize & { at?: unknown }): boolean => {
      const resolved = resolveTablePathForTx(input.at);
      if (
        !resolved ||
        (isTableGridLocked(resolved.table) && !ed.api.authored)
      ) {
        return false;
      }
      const { table, path, root } = resolved;
      if (input.rowIndex !== undefined) {
        checkIndex('row', input.rowIndex, table.children.length);
        checkSize('row height', input.height);
        tx.setNodeProps(
          [...path, input.rowIndex],
          { height: input.height },
          root
        );
      } else {
        const count = TableMap.get(table).width;
        const widths = Array.from(
          { length: count },
          (_, i) => table.columnWidths?.[i] ?? null
        );
        for (const { colIndex, width } of input.columns) {
          checkIndex('column', colIndex, count);
          checkSize('column width', width);
          widths[colIndex] = width;
        }
        tx.setNodeProps(path, { columnWidths: widths }, root);
      }
      return true;
    };

    type BorderOptions = Readonly<{
      at?: unknown;
      border: TableBorderTarget;
      value: TableCellBorder;
    }>;
    const writeBorders = (
      options: BorderOptions,
      preserveStyle: boolean
    ): boolean => {
      const { width } = options.value;
      if (width !== undefined && (!Number.isFinite(width) || width < 0)) {
        throw new TypeError(
          'Border width must be a non-negative finite number'
        );
      }
      const scope = resolveBorderTargetScope(ed, options.at, tx.selection());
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
              ...(preserveStyle ? entry.borders[physical.direction] : {}),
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
      const scope = resolveBorderTargetScope(ed, options.at, tx.selection());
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
      return writeBorders(
        {
          at: options.at,
          border: target,
          value: { width },
        },
        true
      );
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
      if (!resolved || isTableGridLocked(resolved.table)) return false;
      const patch: Record<string, unknown> = {};
      const allowed = {
        borderStyle: ['grid', 'horizontal', 'none'],
        density: ['comfortable', 'compact'],
        layout: ['default', 'full', 'wide'],
        stickyColumn: [false, true],
        stickyHeader: [false, true],
        striped: [false, true],
      };
      for (const key of Object.keys(allowed) as Array<keyof typeof allowed>) {
        const value = options[key];
        if (value === undefined) continue;
        const values: readonly unknown[] = allowed[key];
        if (!values.includes(value)) {
          throw new TypeError(`Invalid table ${key}.`);
        }
        const next = value === values[0] ? undefined : value;
        if (resolved.table[key] !== next) patch[key] = next;
      }
      if (Object.keys(patch).length === 0) return false;
      tx.setNodeProps(resolved.path, patch, resolved.root);
      return true;
    };

    const distributeColumnsTx = (
      options?: Readonly<{ at?: unknown; width?: number | null }>
    ): boolean => {
      const resolved = resolveTablePathForTx(options?.at);
      if (!resolved) return false;
      const width =
        options?.width === undefined ? config.defaultTableWidth : options.width;
      const stored = resolved.table.columnWidths ?? resolved.table.colSizes;
      if (width == null) {
        if (!stored) return false;
        tx.setNodeProps(
          resolved.path,
          { colSizes: undefined, columnWidths: undefined },
          resolved.root
        );
        return true;
      }
      checkSize('table width', width);
      const map = TableMap.get(resolved.table);
      if (map.width <= 0) return false;
      const widths = computeEqualTableColumnWidths(
        map.width,
        width,
        config.minColumnWidth ?? 48
      );
      if (
        stored?.length === widths.length &&
        widths.every((size, index) => size === stored[index])
      ) {
        return false;
      }
      tx.setNodeProps(
        resolved.path,
        { colSizes: widths, columnWidths: widths },
        resolved.root
      );
      return true;
    };

    const resolveCellStyleTargets = (at?: unknown) => {
      if (Array.isArray(at)) {
        const root = ed.read.view.root() ?? getSelectionRoot();
        const value = tx.getValue();
        for (let depth = at.length; depth >= 3; depth -= 1) {
          const path = at.slice(0, depth);
          const cell = getNodeAtDoc(value, path, root);
          if (isCellElement(cell)) return { cells: [{ cell, path }], root };
        }
      }
      return resolveBorderTargetScope(ed, at, tx.selection());
    };

    const setCellBackgroundTx = (
      options: Readonly<{ at?: unknown; color: string | null }>
    ): boolean => {
      const scope = resolveCellStyleTargets(options.at);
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
      const scope = resolveCellStyleTargets(options.at);
      if (!scope || scope.cells.length === 0) return false;
      const table = resolveTablePathForTx(options.at)?.table;
      if (table && isTableGridLocked(table)) return false;
      if (
        options.verticalAlign !== null &&
        !['top', 'middle', 'bottom'].includes(options.verticalAlign)
      ) {
        throw new TypeError('Invalid cell vertical alignment.');
      }
      const verticalAlign =
        options.verticalAlign === 'top'
          ? undefined
          : (options.verticalAlign ?? undefined);
      let changed = false;
      for (const item of scope.cells) {
        if (item.cell.verticalAlign === verticalAlign) continue;
        tx.setNodeProps(item.path, { verticalAlign }, scope.root);
        changed = true;
      }
      return changed;
    };

    const selectTx = (
      options: Readonly<
        | { anchor: unknown; focus: unknown }
        | { at?: unknown; colIndex: number }
        | { at?: unknown; rowIndex: number }
        | { at?: unknown; scope: 'cell' | 'column' | 'row' | 'table' }
      >
    ): boolean => {
      if (
        'scope' in options &&
        !['table', 'row', 'column', 'cell'].includes(options.scope)
      ) {
        throw new TypeError('Invalid table selection scope.');
      }
      let root = ed.read.view.root() ?? getSelectionRoot();
      if ('at' in options && options.at !== undefined) {
        const target = resolveTableTarget(ed, options.at, root);
        if (!target) return false;
        ({ root } = target);
      }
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
        tx.selection.setNodes(cellPaths, {
          anchor: first,
          focus: last,
          root: root ?? 'main',
        });
        return true;
      };

      const resolveTableFromOption = (
        at?: unknown
      ): readonly [TableElement, Path] | null => {
        if (at !== undefined) {
          const resolved = resolveTableEntryForTarget(ed, at, root);
          return resolved ? [resolved[0], resolved[1]] : null;
        }
        const current = tx.selection();
        if (current?.kind === 'node' && current.paths.length === 1) {
          const attached = resolveTableEntryForTarget(
            ed,
            current.paths[0],
            root
          );
          if (attached) return [attached[0], attached[1]];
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
        const anchor = resolveTableTarget(ed, options.anchor, root);
        const focus = resolveTableTarget(ed, options.focus, root);
        if (!anchor || !focus || anchor.root !== focus.root) return false;
        ({ root } = anchor);
        const anchorPath = anchor.path;
        const focusPath = focus.path;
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
      options: HeaderOptions & { header?: boolean } = {}
    ): boolean => {
      if (ed.read.view.isReadOnly()) return false;
      const target = headerTarget(ed, options);
      if (!target || isTableGridLocked(target.table)) return false;
      const { cells, root } = target;
      const next =
        options.header ?? !cells.every(([cell]) => cell.header === true);
      let changed = false;
      for (const [cell, path] of cells) {
        if ((cell.header === true) === next) continue;
        tx.setNodeProps(path, { header: next ? true : undefined }, root);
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
          ? (resolveTablePathForTx()?.path ?? tx.nodes.block()?.[1])
          : undefined;
      const inserted = tx.blocks.insert(tableNode, {
        ...(currentBlock ? { after: currentBlock } : {}),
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
      moveColumn: (options: TableMoveOptions) => moveAxis('column', options),
      moveRow: (options: TableMoveOptions) => moveAxis('row', options),
      remove: removeTx,
      removeColumn: deleteColumnTx,
      removeRow: deleteRowTx,
      resize,
      select: selectTx,
      setBorders: (options: BorderOptions) => writeBorders(options, false),
      setCellBackground: setCellBackgroundTx,
      setCellVerticalAlign: setCellVerticalAlignTx,
      setStyle: setStyleTx,
      sortColumn: ({
        at,
        colIndex,
        direction = 'asc',
      }: TableSortOptions): boolean => {
        if (direction !== 'asc' && direction !== 'desc') {
          throw new TypeError('Invalid table sort direction.');
        }
        const resolved = resolveTablePathForTx(at);
        if (!resolved) return false;
        const { table, path, root } = resolved;
        const rows = sortableRows(ed, table, path, root, colIndex);
        return !!rows && sortTableRows(tx, rows, path, root, direction);
      },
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
            cleared = clearTableCellsInTx(
              tx,
              editor,
              readTableSelectionInfo(editor)
            );
          },
          { merge: false, origin: 'table:clearCells' }
        );
        return committed !== null && cleared;
      },
      keys: ['backspace', 'delete'],
    },
  },
});

function tableFromTsv(text: string, explicit: boolean): ElementNode | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const input = text.replaceAll(/\r\n?/g, '\n').replace(/\n+$/, '');
  for (let i = 0; i <= input.length; i += 1) {
    const ch = input[i];
    if (ch === '"' && (quoted || !field)) {
      if (quoted && input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (!quoted && (ch === '\t' || ch === '\n' || ch === undefined)) {
      row.push(field);
      field = '';
      if (ch !== '\t') {
        rows.push(row);
        row = [];
      }
    } else field += ch;
  }
  if (quoted || !rows.length) return null;
  const width = rows.reduce((max, fields) => Math.max(max, fields.length), 0);
  if (width < 2 || width * rows.length > 1000) return null;
  if (
    !explicit &&
    (rows.length < 2 ||
      rows.every((fields) => !fields.at(-1)) ||
      rows.some(
        (fields) =>
          fields.length !== width ||
          /^(?: {4}|[>|]|(?:[-*+•]|\d+[.)]|#{1,6})\s)/.test(fields.join('\t'))
      ) ||
      rows.every((fields) => !fields[0]))
  ) {
    return null;
  }
  return {
    type: 'table',
    children: rows.map((fields) => ({
      type: 'tableRow',
      children: fields.map((value) => ({
        type: 'tableCell',
        children: value
          .split('\n')
          .map((line) => ({ type: 'paragraph', children: [{ text: line }] })),
      })),
    })),
  };
}

function pasteCells(
  editor: Editor,
  input: Pick<DataTransfer, 'getData'>,
  view = readTableSelectionInfo(editor),
  transfer = editor.api.dom.clipboard.readSlice(input)
) {
  if (!view?.rectangular || view.cells.length < 2) return null;
  if (
    transfer.kind !== 'slice' &&
    (input.getData('application/x-editor-fragment') ||
      input.getData('text/html')?.includes('data-editor-fragment='))
  ) {
    return null;
  }
  let slice: ContentSlice;
  if (transfer.kind === 'slice') {
    ({ slice } = transfer);
  } else if (transfer.kind === 'html' && /<table\b/i.test(transfer.html)) {
    const parsed = editor.api.html?.parseSlice(transfer.html);
    if (!parsed?.ok) return null;
    ({ slice } = parsed);
  } else if (transfer.kind === 'text' && transfer.text.includes('\t')) {
    const authored = editor.api.authored as
      | { view?: () => { intent?: string } }
      | undefined;
    if (
      input.getData('vscode-editor-data') ||
      authored?.view?.()?.intent === 'propose'
    ) {
      return null;
    }
    const table = tableFromTsv(transfer.text, true);
    if (!table) return null;
    slice = { content: [table], openStart: 0, openEnd: 0 };
  } else return null;

  const [table] = slice.content;
  if (
    slice.content.length !== 1 ||
    slice.openStart ||
    slice.openEnd ||
    !isElementNode(table) ||
    table.type !== 'table'
  ) {
    return null;
  }
  const grid = buildTableSlotGrid(table);
  if (!grid) return null;
  const inserted =
    !editor.read.view.isReadOnly() &&
    !isTableGridLocked(view.table[0]) &&
    editor.update.slice.replace(slice) !== null;
  const { minRow, maxRow, minCol, maxCol } = view.bounds;
  const omitted = grid.cells.filter(
    ({ r, c }) => r > maxRow - minRow || c > maxCol - minCol
  ).length;
  const diagnostics = [];
  if (inserted && omitted) {
    diagnostics.push({
      impact: 'lossy' as const,
      message:
        transfer.kind === 'text'
          ? `Left out ${omitted} pasted ${omitted === 1 ? 'field that does' : 'fields that do'} not fit the selected cells.`
          : 'Some content did not fit here and was left out.',
    });
  }
  return { diagnostics, inserted };
}

/** Edit tables and paste or serialize a selection of cells. */
export const TablePlugin = tablePlugin.extend(({ plugin }) => ({
  api: ({ editor }) => ({
    pasteCells: (input: Pick<DataTransfer, 'getData'>) =>
      pasteCells(editor, input),
    serialize: ({ at, format }: { at?: unknown; format: TableFormat }) =>
      serializeTable(
        editor,
        tableSelectionAt(editor, at),
        format,
        Array.isArray(at) || typeof at === 'string' || isElementNode(at)
      ),
    selection: (options?: { at?: Selection | NodeKey | Path | ElementNode }) =>
      tableSelectionAt(editor, options?.at),
  }),
  commands: ({ around }) => [
    around('insertBreak', ({ input, next, tx }) => {
      const selection = tx?.selection();
      if (
        !tx ||
        input?.at ||
        selection?.kind !== 'text' ||
        selection.anchor.path[0] === selection.focus.path[0]
      ) {
        return next();
      }
      const root = SelectionApi.root(selection) ?? undefined;
      if (getNodeAtDoc(tx.getValue(), [0], root)?.type !== 'table') {
        return next();
      }
      const [start, end] = RangeApi.edges(selection);
      const first = tx.points.start([], root);
      const last = tx.points.end([], root);
      if (
        first &&
        last &&
        PointApi.equals(first, start) &&
        PointApi.equals(last, end)
      ) {
        tx.slice.delete();
      }
      return next();
    }),
    around('insertText', ({ editor, input, next, tx }) => {
      if (!tx) return next();
      return insertCellText(editor, tx, input) ?? next();
    }),
    around('insertData', ({ editor, input, next }) => {
      if (!input?.getData) return next();
      const transfer = editor.api.dom.clipboard.readSlice(input);
      const view = readTableSelectionInfo(editor);
      if (pasteCells(editor, input, view, transfer)) return true;
      if (
        view &&
        isTableGridLocked(view.table[0]) &&
        ((transfer.kind === 'html' && /<table\b/i.test(transfer.html)) ||
          (transfer.kind === 'slice' &&
            transfer.slice.content[0]?.type === 'table'))
      ) {
        return true;
      }
      if (transfer.kind === 'slice') return next();
      const multiple = !!view && view.cells.length > 1;
      if (
        multiple &&
        (input.getData('application/x-editor-fragment') ||
          input.getData('text/html')?.includes('data-editor-fragment='))
      ) {
        return true;
      }
      if (transfer.kind !== 'text' && transfer.kind !== 'markdown') {
        return next();
      }
      const text: string =
        transfer.kind === 'text' ? transfer.text : transfer.markdown;
      const selection = editor.read.selection();
      if (!selection || !text || input.getData('vscode-editor-data')) {
        return next();
      }
      const block =
        selection.kind === 'text'
          ? editor.read.node(selection.anchor.path.slice(0, -1), selection.root)
          : null;
      if (
        block &&
        isElementNode(block) &&
        block.type === 'codeBlock' &&
        text.includes('\t')
      ) {
        return editor.update.text.insert(text) !== null;
      }
      const { options } = plugin.of(editor);
      const config = (options.initialState ?? options) as TablePluginOptions;
      const authored = editor.api.authored as
        | { view?: () => { intent?: string } }
        | undefined;
      if (
        transfer.kind === 'text' &&
        text.includes('\t') &&
        (!view || view.rectangular) &&
        (multiple || config.expandOnPaste !== false) &&
        authored?.view?.()?.intent !== 'propose'
      ) {
        const parsed = tableFromTsv(text, multiple);
        if (parsed) {
          if (
            !view &&
            block &&
            isElementNode(block) &&
            block.type === 'paragraph' &&
            selection.kind === 'text' &&
            block.children.every(
              (child) => 'text' in child && child.text === ''
            )
          ) {
            return (
              editor.tx((tx) =>
                tx.nodes.replace(parsed, {
                  at: selection.anchor.path.slice(0, -1),
                  root: selection.root,
                })
              ) !== null
            );
          }
          return (
            editor.update.slice.replace({
              content: [parsed],
              openEnd: 0,
              openStart: 0,
            }) !== null
          );
        }
      }
      if (!multiple) return next();
      return (
        editor.update.slice.replace({
          content: text
            .replace(/(?:\r?\n)+$/, '')
            .split(/\r?\n/)
            .map((line) => ({ type: 'paragraph', children: [{ text: line }] })),
          openEnd: 0,
          openStart: 0,
        }) !== null
      );
    }),
    around('replaceSlice', ({ editor, input, next, state }) => {
      if (input?.at !== undefined || !input?.slice) return next();
      const slice = input.slice as ContentSlice;
      const view = readTableSelectionInfo(editor);
      if (!view || !slice.content?.length) return next();
      const hasEndMatter = (node: Descendant): boolean =>
        isElementNode(node) &&
        (editor.read.schema.getElementSlicePolicy?.(node.type)?.endMatter ===
          true ||
          node.children.some(hasEndMatter));
      if (slice.content.some(hasEndMatter)) return next();
      const [table, path] = view.table;
      if (isTableGridLocked(table)) return false;
      const [source] = slice.content;
      if (isElementNode(source) && source.type === 'table') {
        if (!view.rectangular || slice.content.length !== 1) return next();
        const grid = buildTableSlotGrid(table);
        if (!grid) return false;
        if (slice.openStart || slice.openEnd) {
          const selection = editor.read.selection();
          const sourceGrid = buildTableSlotGrid(source);
          if (
            !sourceGrid ||
            sourceGrid.w !== 1 ||
            sourceGrid.h < 2 ||
            sourceGrid.cells.length !== sourceGrid.h ||
            !slice.openStart ||
            !slice.openEnd ||
            selection?.kind !== 'text' ||
            !editor.read.selection.isCollapsed() ||
            view.cells.length !== 1 ||
            selection.anchor.offset !== 0
          ) {
            return next();
          }
          const { minRow, minCol } = view.bounds;
          const cell = grid.cells[grid.slots[minRow][minCol]];
          const start: { path: Path } | null = editor.read.points.start(
            view.cells[0][1],
            view.root
          );
          if (
            !start ||
            start.path.some((n, i) => n !== selection.anchor.path[i]) ||
            cell.cs !== 1 ||
            cell.rs !== 1
          ) {
            return next();
          }
          const { cellType, rowType } = inferTableRowAndCellTypes(table);
          const rows = sourceGrid.cells.slice(0, -1).map((item) => ({
            type: rowType,
            children: Array.from({ length: grid.w }, (_, c) =>
              c === minCol ? item.node : createEmptyCell('', cellType)
            ),
          }));
          return state.transaction((tx) => {
            const last = sourceGrid.cells[sourceGrid.h - 1];
            tx.slice.replace({
              content: last.node.children,
              openStart: 1,
              openEnd: 1,
            });
            tx.insertNodes(path, minRow, copyTableTile(tx, rows), view.root);
          });
        }
        const { minCol, maxCol, minRow, maxRow } = view.bounds;
        const { options } = plugin.of(editor);
        const config = (options.initialState ?? options) as TablePluginOptions;
        return state.transaction((tx) =>
          applyTablePasteInTx(
            tx,
            table,
            path,
            grid,
            { c0: minCol, c1: maxCol + 1, r0: minRow, r1: maxRow + 1 },
            source,
            view.root,
            config.expandOnPaste !== false,
            slice.roots
          )
        );
      }
      if (view.cells.length === 1 && editor.read.selection()?.kind === 'text') {
        return next();
      }
      const blocks: ContentSlice['content'] = slice.content.every(
        (node) => !isElementNode(node)
      )
        ? [{ type: 'paragraph', children: slice.content }]
        : slice.content;
      return state.transaction((tx) => {
        const rootCopies = new Map<string, string>();
        for (const [cell, cellPath] of view.cells) {
          tx.removeNodes(cellPath, 0, cell.children.length, view.root);
          tx.insertNodes(
            cellPath,
            0,
            copyTableTile(tx, blocks, slice.roots, rootCopies),
            view.root
          );
        }
      });
    }),
    ...(['deleteSlice', 'delete'] as const).map((command) =>
      around(command, ({ editor, input, next, state, tx: activeTx }) => {
        if (input?.at !== undefined && !input.at?.kind) return next();
        const view = deleteCellSelection(editor, input?.at);
        if (
          !view &&
          activeTx &&
          command === 'delete' &&
          input?.at === undefined
        ) {
          return (
            deleteBesideTable(
              editor,
              activeTx,
              input?.direction === 'forward'
            ) ?? next()
          );
        }
        if (!view) return next();
        if (!view.rectangular) return false;
        return state.transaction((tx) => {
          if (!clearTableCellsInTx(tx, editor, view)) return false;
          const pathOf = (key: NodeKey) =>
            view.cells.find(([cell]) => editor.key(cell) === key)?.[1];
          tx.setSelection(
            SelectionApi.grid({
              anchorCellPath: pathOf(view.anchor) ?? view.cells[0][1],
              focusCellPath:
                pathOf(view.focus) ??
                view.cells.at(-1)?.[1] ??
                view.cells[0][1],
              root: view.root,
            })
          );
          return true;
        });
      })
    ),
  ],
}));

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
  readonly columnWidths?: ReadonlyArray<number | null>;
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
