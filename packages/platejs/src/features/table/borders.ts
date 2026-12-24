import {
  type Editor,
  isElementNode,
  type Path,
  type Selection,
  nodeGet,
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
  if (values.length === 0) return false;
  if (values.every(Boolean)) return true;
  if (values.every((v) => !v)) return false;
  return 'mixed';
}

export function directionsForBorderTarget(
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
    const rowPath = at;
    const row = nodeGet(editor, rowPath, root);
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
  const tableNode = nodeGet(editor, tablePath, cellInfo.root);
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

export function resolvePhysicalBorderTargets(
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

export function readTableBorderStates(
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
