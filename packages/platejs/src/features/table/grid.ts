import {
  type Block,
  chainAt,
  elementOf,
  findAbove,
  isElementNode,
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

/** Opens Wave 1's live kernel `Grid` directly over `doc` for `tableKey`. */
export function openTableGrid(reader: Reader, tableKey: NodeKey): Grid | null {
  const state = stateOf(reader);
  const entry = state.doc.node(tableKey);
  if (!entry || !isElementNode(entry.value) || entry.value.type !== 'table') {
    return null;
  }
  const { cellType, rowType } = inferTableRowAndCellTypes(entry.value);
  try {
    return readGrid(state.doc, tableKey, {
      cells: ['tableCell', 'td', 'th', 'tableHeader'],
      empty: () => createEmptyCell('', cellType),
      row: rowType,
    });
  } catch {
    return null;
  }
}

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

/** Looks up a cell's live `(row, col, rowSpan, colSpan)` slot in `grid` by `cellKey`. */
export function findCellSlotInGrid(
  grid: Grid,
  cellKey: NodeKey
): TableCellSlot | null {
  for (let r = 0; r < grid.rows; r += 1) {
    for (let c = 0; c < grid.columns; c += 1) {
      const cell = grid.cell(r, c);
      if (cell && cell.key === cellKey && cell.row === r && cell.column === c) {
        return {
          col: cell.column,
          colSpan: cell.colSpan,
          key: cell.key,
          row: cell.row,
          rowSpan: cell.rowSpan,
        };
      }
    }
  }
  return null;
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
