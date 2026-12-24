import {
  type Editor,
  isElementNode,
  type Path,
  type Selection,
  selectionRoot,
  nodeGet,
  nodeKey,
  selectionGet,
} from '../../core';
import {
  buildTableSlotGrid,
  expandUncrossedTableRect,
} from './grid-layout.internal';
import { findTableAndCellInEditor, resolveTableTarget } from './queries-cell';
import { readSelectionView } from './selection-view.internal';
import { isCellElement, isTableRowNode } from './table-map';
import type {
  HeaderOptions,
  TableCellElement,
  TableElement,
  TableSelection,
} from './types';

export function readTableSelectionInfo(
  editor: Editor,
  sel: Selection | null = selectionGet(editor)
): TableSelection | null {
  if (!sel) return null;
  const root = selectionRoot(sel) ?? editor.state.root;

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
      const table = nodeGet(editor, sel.tablePath, root);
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
        const node = nodeGet(editor, prefix, root);
        if (node && isElementNode(node) && node.type === 'table') {
          return [node as TableElement, prefix];
        }
      }
      return null;
    };

    const firstTable =
      sel.kind === 'grid'
        ? (() => {
            const node = nodeGet(editor, sel.tablePath, root);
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

    const tableKey = nodeKey(editor, table, root);
    const anchorKey = nodeKey(editor, anchorCell.cell, root);
    const focusKey = nodeKey(editor, focusCell.cell, root);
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
  const tableKey = nodeKey(editor, table, root);
  const anchorKey = nodeKey(editor, anchorFound.cell, root);
  const focusKey = nodeKey(editor, focusFound.cell, root);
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

export function tableSelectionAt(editor: Editor, at?: unknown) {
  if (at === undefined) {
    return readSelectionView(editor, readTableSelectionInfo);
  }
  if (typeof at === 'string' || Array.isArray(at) || isElementNode(at)) {
    const target = resolveTableTarget(editor, at, editor.state.root);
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

export function headerTarget(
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
