import {
  type Block,
  chainAt,
  type Doc,
  type ElementNode,
  elementOf,
  findAbove,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point,
  rangeOf,
  type Reader,
  type Span,
  stateOf,
} from '../../core';
import { type Grid, readGrid } from '../../kernel/model';
import {
  createEmptyCell,
  inferTableRowAndCellTypes,
  isCellElement,
} from './table-map';
import type { TableCellElement, TableElement } from './types';

/** Grid coordinates and node key describing a single resolved table cell slot. */
export interface TableCellSlot {
  readonly col: number;
  readonly colSpan: number;
  readonly key: NodeKey;
  readonly row: number;
  readonly rowSpan: number;
}

/** Where the cells of a table are. All that reading a selection needs. */
export type TableCells = Pick<Grid, 'cell' | 'columns' | 'rows'>;

/** Reads something about a table once for each state of the document. */
function perTable<T>(read: (doc: Doc, tableKey: NodeKey) => T | null) {
  const states = new WeakMap<Doc, Map<NodeKey, T | null>>();
  return (doc: Doc, tableKey: NodeKey): T | null => {
    let known = states.get(doc);
    if (!known) {
      known = new Map();
      states.set(doc, known);
    }
    let found = known.get(tableKey);
    if (found === undefined) {
      found = read(doc, tableKey);
      known.set(tableKey, found);
    }
    return found;
  };
}

const tableAt = (doc: Doc, tableKey: NodeKey) => {
  const found = doc.node(tableKey);
  return found && isElementNode(found.value) && found.value.type === 'table'
    ? { at: found.at, node: found.value }
    : null;
};

/** The kernel `Grid` of a table in one state of the document. */
export const readTableGrid =
  /*#__PURE__*/
  perTable<Grid>((doc, tableKey) => {
    const table = tableAt(doc, tableKey);
    if (!table) return null;
    const { cellType, rowType } = inferTableRowAndCellTypes(table.node);
    try {
      return readGrid(doc, tableKey, {
        cells: ['tableCell', 'td', 'th', 'tableHeader'],
        empty: () => createEmptyCell('', cellType),
        row: rowType,
      });
    } catch {
      // It has something else than rows of cells in it.
      return null;
    }
  });

/** Opens the live kernel `Grid` of a table in the current state. */
export const openTableGrid = (reader: Reader, tableKey: NodeKey): Grid | null =>
  readTableGrid(stateOf(reader).doc, tableKey);

const plainRows = new WeakSet<NodeJSON>();
const isPlainCell = (node: NodeJSON) =>
  isElementNode(node) &&
  (node.type === 'tableCell' ||
    node.type === 'td' ||
    node.type === 'th' ||
    node.type === 'tableHeader') &&
  (node.colSpan ?? node.colspan ?? 1) === 1 &&
  (node.rowSpan ?? node.rowspan ?? 1) === 1;
/** A row of single cells. An edit leaves the other rows of its table as they were, so only the edited one is read again. */
const isPlainRow = (row: NodeJSON): row is ElementNode => {
  if (plainRows.has(row)) return true;
  if (!isElementNode(row) || !row.children.every(isPlainCell)) return false;
  plainRows.add(row);
  return true;
};

const plainCells = new WeakMap<
  TableCells,
  (key: NodeKey) => TableCellSlot | null
>();
const readTableCells =
  /*#__PURE__*/
  perTable<TableCells>((doc, tableKey) => {
    const table = tableAt(doc, tableKey);
    if (!table) return null;
    const { at, node } = table;
    const rows = node.children;
    const [first] = rows;
    const path = doc.path(at)?.path;
    if (
      !path ||
      !first ||
      !isElementNode(first) ||
      !first.children.length ||
      !rows.every(
        (row) =>
          isPlainRow(row) &&
          row.type === first.type &&
          row.children.length === first.children.length
      )
    ) {
      return readTableGrid(doc, tableKey);
    }
    // Every cell is its row and its place in it, so no grid has to be laid out.
    const columns = first.children.length;
    const cells: TableCells = {
      cell(row, column) {
        const start = doc.point([...path, row, column], 0, at.root);
        const key =
          start &&
          doc.resolve({ ...start, pos: start.pos + 1 })[path.length + 1]?.key;
        return key ? { colSpan: 1, column, key, row, rowSpan: 1 } : null;
      },
      columns,
      rows: rows.length,
    };
    plainCells.set(cells, (key) => {
      const cell = doc.node(key);
      if (!cell || cell.at.root !== at.root) return null;
      const place = doc.path(cell.at)?.path;
      const row = place?.[path.length];
      const col = place?.[path.length + 1];
      if (row === undefined || col === undefined) return null;
      return cells.cell(row, col)?.key === key
        ? { col, colSpan: 1, key, row, rowSpan: 1 }
        : null;
    });
    return cells;
  });

/** Where the cells of a table are in the current state. Reads only the rows that changed when the table has no spans. */
export const openTableCells = (
  reader: Reader,
  tableKey: NodeKey
): TableCells | null => readTableCells(stateOf(reader).doc, tableKey);

/** Resolves the enclosing `table` block for a target `NodeKey`, `Span`, or current selection. */
export function resolveTableBlock(
  reader: Reader,
  at?: NodeKey | Span | null
): (Block & Readonly<{ node: TableElement }>) | null {
  const state = stateOf(reader);
  if (typeof at === 'string') {
    const direct = elementOf(state, at);
    if (!direct) return null;
    if (direct.node.type === 'table') {
      return direct as Block & Readonly<{ node: TableElement }>;
    }
    const above = findAbove(state, 'table', point(direct.start, direct.root));
    return above ? (above as Block & Readonly<{ node: TableElement }>) : null;
  }
  if (at && 'anchor' in at) {
    const above = findAbove(state, 'table', at.anchor);
    return above ? (above as Block & Readonly<{ node: TableElement }>) : null;
  }
  const sel = state.selection;
  if (sel?.kind === 'grid') {
    const direct = elementOf(state, sel.table);
    return direct?.node.type === 'table'
      ? (direct as Block & Readonly<{ node: TableElement }>)
      : null;
  }
  if (sel?.kind === 'node') {
    const first = sel.keys[0];
    return first ? resolveTableBlock(state, first) : null;
  }
  const range = rangeOf(sel);
  if (!range) return null;
  const above = findAbove(state, 'table', range.anchor);
  return above ? (above as Block & Readonly<{ node: TableElement }>) : null;
}

/** Resolves the enclosing table cell block for a target `NodeKey`, `Span`, or current selection. */
export function resolveCellBlock(
  reader: Reader,
  at?: NodeKey | Span | null
): (Block & Readonly<{ node: TableCellElement }>) | null {
  const state = stateOf(reader);
  if (typeof at === 'string') {
    const direct = elementOf(state, at);
    if (!direct) return null;
    if (isCellElement(direct.node)) {
      return direct as Block & Readonly<{ node: TableCellElement }>;
    }
    const above = findAbove(
      state,
      (node) => isCellElement(node),
      point(direct.start, direct.root)
    );
    return above
      ? (above as Block & Readonly<{ node: TableCellElement }>)
      : null;
  }
  if (at && 'anchor' in at) {
    const above = findAbove(state, (node) => isCellElement(node), at.anchor);
    return above
      ? (above as Block & Readonly<{ node: TableCellElement }>)
      : null;
  }
  const sel = state.selection;
  if (sel?.kind === 'grid') {
    const direct = elementOf(state, sel.anchor);
    return direct && isCellElement(direct.node)
      ? (direct as Block & Readonly<{ node: TableCellElement }>)
      : null;
  }
  if (sel?.kind === 'node') {
    const first = sel.keys[0];
    return first ? resolveCellBlock(state, first) : null;
  }
  const range = rangeOf(sel);
  if (!range) return null;
  const above = findAbove(state, (node) => isCellElement(node), range.anchor);
  return above ? (above as Block & Readonly<{ node: TableCellElement }>) : null;
}

const cellSlots = new WeakMap<
  TableCells,
  ReadonlyMap<NodeKey, TableCellSlot>
>();
/** Looks up a cell's live `(row, col, rowSpan, colSpan)` slot in `grid` by `cellKey`. */
export function findCellSlotInGrid(
  grid: TableCells,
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

/** Expands a rectangular grid range until no spanned cell crosses its boundary. */
export function uncrossedGridRect(
  grid: TableCells,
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
  if (plainCells.has(grid)) return { maxCol, maxRow, minCol, minRow };
  for (let grown = true; grown;) {
    grown = false;
    for (let r = minRow; r <= maxRow; r += 1) {
      for (let c = minCol; c <= maxCol; c += 1) {
        const cell = grid.cell(r, c);
        if (!cell) continue;
        const nMinRow = Math.min(minRow, cell.row);
        const nMaxRow = Math.max(maxRow, cell.row + cell.rowSpan - 1);
        const nMinCol = Math.min(minCol, cell.column);
        const nMaxCol = Math.max(maxCol, cell.column + cell.colSpan - 1);
        if (
          nMinRow !== minRow ||
          nMaxRow !== maxRow ||
          nMinCol !== minCol ||
          nMaxCol !== maxCol
        ) {
          minRow = nMinRow;
          maxRow = nMaxRow;
          minCol = nMinCol;
          maxCol = nMaxCol;
          grown = true;
        }
      }
    }
  }
  return { maxCol, maxRow, minCol, minRow };
}

/** Collects unique cell slots inside an inclusive rectangular grid range in document order. */
export function collectGridCellsInRect(
  grid: TableCells,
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
