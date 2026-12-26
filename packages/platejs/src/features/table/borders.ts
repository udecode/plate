import {
  type Editor,
  isElementNode,
  nodeGet,
  type Path,
  type Selection,
  selectionGet,
} from '../../core';
import { isCellBorderEdgeVisible, readTableCellInfo } from './queries-cell';
import { readTableSelectionInfo } from './queries-selection';
import { getColSpan, getRowSpan, isTableRowNode, TableMap } from './table-map';
import type {
  BorderDirection,
  TableBorderState,
  TableBorderStates,
  TableBorderTarget,
  TableCellElement,
  TableElement,
} from './types';

function summarizeBorderVisibility(
  values: readonly boolean[]
): TableBorderState {
  if (!values.length) return false;
  if (values.every(Boolean)) return true;
  return values.every((v) => !v) ? false : 'mixed';
}

export interface BorderTargetScope {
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

export function resolveBorderTargetScope(
  editor: Editor,
  at?: unknown,
  selection: Selection | null = selectionGet(editor)
): BorderTargetScope | null {
  if (Array.isArray(at)) {
    const root =
      selection && 'root' in selection
        ? (selection.root ?? undefined)
        : undefined;
    const row = nodeGet(editor, at, root);
    if (isTableRowNode(row)) {
      return resolveBorderTargetScope(editor, undefined, {
        kind: 'node',
        paths: row.children.map((_, i) => [...at, i]),
        root,
      });
    }
  }
  const tableSel =
    at === undefined ? readTableSelectionInfo(editor, selection) : null;
  if (tableSel?.cells.length) {
    const [table, tablePath] = tableSel.table;
    const map = TableMap.get(table);
    return {
      bounds: tableSel.bounds,
      cells: tableSel.cells.map(([cell, cellPath]) => {
        const physRow = cellPath[tablePath.length] ?? 0;
        const physCol = cellPath[tablePath.length + 1] ?? 0;
        const ord = map.ordinalAtPhysical(physRow, physCol);
        return {
          cell,
          col: ord >= 0 ? map.cellCols[ord] : physCol,
          colSpan: getColSpan(cell),
          path: cellPath,
          row: ord >= 0 ? map.cellRows[ord] : physRow,
          rowSpan: getRowSpan(cell),
        };
      }),
      ...(tableSel.root ? { root: tableSel.root } : {}),
      table,
      tablePath,
    };
  }
  const cellInfo = readTableCellInfo(editor, at);
  const cellPath = cellInfo?.entry[1];
  if (!cellInfo || !cellPath || cellPath.length < 3) return null;
  const tablePath = cellPath.slice(0, -2);
  const tableNode = nodeGet(editor, tablePath, cellInfo.root);
  if (!isElementNode(tableNode)) return null;
  const entry = {
    cell: cellInfo.entry[0],
    col: cellInfo.col,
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
    table: tableNode as TableElement,
    tablePath,
  };
}

export type PhysicalBorderTarget = Readonly<{
  cell: TableCellElement;
  direction: BorderDirection;
  path: Path;
}>;

export function eachPhysicalBorderTarget(
  scope: BorderTargetScope,
  target: TableBorderTarget,
  visit: (physical: PhysicalBorderTarget) => void
): void {
  const { bounds, table, tablePath } = scope;
  const map = TableMap.get(table);
  const emitAdjacent = (
    item: BorderTargetScope['cells'][number],
    dir: BorderDirection
  ) => {
    const isTop = dir === 'top' && item.row > 0;
    const isLeft = dir === 'left' && item.col > 0;
    if (!isTop && !isLeft) {
      visit({ cell: item.cell, direction: dir, path: item.path });
      return;
    }
    const start = isTop ? item.col : item.row;
    const end = start + (isTop ? item.colSpan : item.rowSpan);
    const seen = new Set<number>();
    let matched = false;
    for (let i = start; i < end; i += 1) {
      const ord = isTop
        ? map.ordinalAt(item.row - 1, i)
        : map.ordinalAt(i, item.col - 1);
      if (ord < 0 || seen.has(ord)) continue;
      seen.add(ord);
      const targetCell = map.cellNode(table, ord);
      if (targetCell) {
        matched = true;
        visit({
          cell: targetCell as TableCellElement,
          direction: isTop ? 'bottom' : 'right',
          path: [...tablePath, map.cellRows[ord], map.cellPhysCols[ord]],
        });
      }
    }
    if (!matched) visit({ cell: item.cell, direction: dir, path: item.path });
  };

  for (const item of scope.cells) {
    if (target === 'all') {
      for (const dir of ['top', 'right', 'bottom', 'left'] as const) {
        emitAdjacent(item, dir);
      }
      continue;
    }
    if (
      (target === 'top' || target === 'outer') &&
      item.row === bounds.minRow
    ) {
      emitAdjacent(item, 'top');
    }
    if (
      (target === 'right' || target === 'outer') &&
      item.col + item.colSpan - 1 === bounds.maxCol
    ) {
      emitAdjacent(item, 'right');
    }
    if (
      (target === 'bottom' || target === 'outer') &&
      item.row + item.rowSpan - 1 === bounds.maxRow
    ) {
      emitAdjacent(item, 'bottom');
    }
    if (
      (target === 'left' || target === 'outer') &&
      item.col === bounds.minCol
    ) {
      emitAdjacent(item, 'left');
    }
  }
}

export function readTableBorderStates(
  editor: Editor,
  at?: unknown
): TableBorderStates | null {
  const scope = resolveBorderTargetScope(editor, at);
  if (!scope) return null;
  const style = scope.table.borderStyle;
  const collect = (target: TableBorderTarget): boolean[] => {
    const out: boolean[] = [];
    eachPhysicalBorderTarget(scope, target, (p) =>
      out.push(isCellBorderEdgeVisible(p.cell, p.direction, style))
    );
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
