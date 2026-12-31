import {
  type Block,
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
