import {
  type Editor,
  isElementNode,
  nodeGet,
  nodeKey,
  type Path,
  pathEquals,
  type Selection,
  selectionGet,
  selectionRoot,
} from '../../core';
import {
  findTableAndCellInEditor,
  resolveTableEntryForTarget,
  resolveTableTarget,
} from './queries-cell';
import { readSelectionView } from './selection-view.internal';
import { isCellElement, isTableRowNode, TableMap } from './table-map';
import type {
  HeaderOptions,
  TableCellElement,
  TableElement,
  TableRect,
  TableSelection,
} from './types';

function collectRectCells(
  table: TableElement,
  tablePath: Path,
  map: TableMap,
  rect: TableRect
): Array<readonly [TableCellElement, Path]> {
  const cells: Array<readonly [TableCellElement, Path]> = [];
  map.forEachCellInRect(rect, (_, r, physCol) => {
    const row = table.children[r];
    const cell = isElementNode(row) ? row.children[physCol] : null;
    if (isElementNode(cell)) {
      cells.push([cell as TableCellElement, [...tablePath, r, physCol]]);
    }
  });
  return cells;
}

export function readTableSelectionInfo(
  editor: Editor,
  sel: Selection | null = selectionGet(editor)
): TableSelection | null {
  if (!sel) return null;
  const root = selectionRoot(sel) ?? editor.state.root;

  if (sel.kind === 'node' || sel.kind === 'grid') {
    let rawPaths: readonly Path[];
    if (sel.kind === 'node') {
      rawPaths = sel.paths;
    } else if (
      'paths' in sel &&
      Array.isArray((sel as { readonly paths?: unknown }).paths) &&
      (sel as { readonly paths: readonly Path[] }).paths.length > 0
    ) {
      rawPaths = (sel as { readonly paths: readonly Path[] }).paths;
    } else {
      const table = nodeGet(editor, sel.tablePath, root);
      if (!isElementNode(table)) return null;
      const map = TableMap.get(table);
      if (!map.width) return null;
      const resolveOrd = ([r, c]: readonly [number, number], path?: Path) =>
        (path ? map.ordinalAtPhysical(r, c) : -1) >= 0
          ? map.ordinalAtPhysical(r, c)
          : map.ordinalAt(r, c);
      const from = resolveOrd(sel.anchorCell, sel.anchorCellPath);
      const to = resolveOrd(sel.focusCell, sel.focusCellPath);
      if (from < 0 || to < 0) return null;
      rawPaths = collectRectCells(
        table as TableElement,
        sel.tablePath,
        map,
        map.expandCellPair(from, to)
      ).map(([, p]) => p);
    }
    if (!rawPaths.length) return null;

    let table: TableElement;
    let tablePath: Path;
    const gridNode =
      sel.kind === 'grid' ? nodeGet(editor, sel.tablePath, root) : null;
    if (isElementNode(gridNode) && gridNode.type === 'table') {
      table = gridNode as TableElement;
      ({ tablePath } = sel as Extract<Selection, { kind: 'grid' }>);
    } else {
      const resolved = resolveTableEntryForTarget(editor, rawPaths[0], root);
      if (!resolved) return null;
      [table, tablePath] = resolved;
    }
    const tableLen = tablePath.length;

    for (let i = 1; i < rawPaths.length; i += 1) {
      const p = rawPaths[i];
      if (
        p.length < tableLen ||
        !tablePath.every((seg, depth) => p[depth] === seg)
      ) {
        return null;
      }
      if (p.length > tableLen + 2) {
        const entry = resolveTableEntryForTarget(editor, p, root);
        if (!entry || !pathEquals(entry[1], tablePath)) return null;
      }
    }

    type CellRec = readonly [TableCellElement, Path, number, number];
    const cellsForPath = (path: Path): CellRec[] => {
      const out: CellRec[] = [];
      const addRow = (r: number) => {
        const row = table.children[r];
        if (!isTableRowNode(row)) return;
        for (let c = 0; c < row.children.length; c += 1) {
          const cell = row.children[c];
          if (isCellElement(cell)) {
            out.push([cell, [...tablePath, r, c], r, c]);
          }
        }
      };
      if (path.length === tableLen) {
        for (let r = 0; r < table.children.length; r += 1) addRow(r);
      } else if (path.length === tableLen + 1) {
        addRow(path[tableLen]);
      } else {
        const r = path[tableLen];
        const c = path[tableLen + 1];
        const row = table.children[r];
        const cell = isTableRowNode(row) ? row.children[c] : null;
        if (isCellElement(cell)) {
          out.push([cell, [...tablePath, r, c], r, c]);
        }
      }
      return out;
    };

    const byCoord = new Map<string, CellRec>();
    for (const p of rawPaths) {
      const found = cellsForPath(p);
      if (!found.length) return null;
      for (const rec of found) byCoord.set(`${rec[2]}:${rec[3]}`, rec);
    }
    const sorted = Array.from(byCoord.values()).sort(
      (a, b) => a[2] - b[2] || a[3] - b[3]
    );
    if (!sorted.length) return null;

    const anchorPath =
      'anchorPath' in sel && Array.isArray(sel.anchorPath)
        ? (sel.anchorPath as Path)
        : sel.kind === 'grid'
          ? [...tablePath, sel.anchorCell[0], sel.anchorCell[1]]
          : rawPaths[0];
    const focusPath =
      'focusPath' in sel && Array.isArray(sel.focusPath)
        ? (sel.focusPath as Path)
        : sel.kind === 'grid'
          ? [...tablePath, sel.focusCell[0], sel.focusCell[1]]
          : rawPaths.at(-1);
    const anchorCell = cellsForPath(anchorPath)[0] ?? sorted[0];
    const focusCell =
      (focusPath ? cellsForPath(focusPath).at(-1) : undefined) ?? sorted.at(-1);
    if (!focusCell) return null;

    const tableKey = nodeKey(editor, table, root);
    const anchorKey = nodeKey(editor, anchorCell[0], root);
    const focusKey = nodeKey(editor, focusCell[0], root);
    if (tableKey === null || anchorKey === null || focusKey === null) {
      return null;
    }

    const map = TableMap.get(table);
    if (!map.width) return null;
    let minRow = Infinity;
    let maxRow = -Infinity;
    let minCol = Infinity;
    let maxCol = -Infinity;
    let covered = 0;
    for (const rec of sorted) {
      const ord = map.ordinalAtPhysical(rec[2], rec[3]);
      if (ord < 0) return null;
      const r = map.cellRows[ord];
      const c = map.cellCols[ord];
      const rs = map.cellRowSpans[ord];
      const cs = map.cellColSpans[ord];
      if (r < minRow) minRow = r;
      if (r + rs - 1 > maxRow) maxRow = r + rs - 1;
      if (c < minCol) minCol = c;
      if (c + cs - 1 > maxCol) maxCol = c + cs - 1;
      covered += cs * rs;
    }
    return {
      anchor: anchorKey,
      bounds: { maxCol, maxRow, minCol, minRow },
      cells: sorted.map(([cell, path]) => [cell, path] as const),
      focus: focusKey,
      rectangular: covered === (maxRow - minRow + 1) * (maxCol - minCol + 1),
      ...(root && root !== 'main' ? { root } : {}),
      table: [table, tablePath],
      tableKey,
    };
  }

  if (!('anchor' in sel)) return null;
  const anchorFound = findTableAndCellInEditor(editor, sel.anchor.path, root);
  if (!anchorFound) return null;
  const sameCell =
    sel.anchor.path.length >= anchorFound.cellPath.length &&
    sel.focus.path.length >= anchorFound.cellPath.length &&
    anchorFound.cellPath.every((v, i) => v === sel.focus.path[i]);
  const focusFound = sameCell
    ? anchorFound
    : findTableAndCellInEditor(editor, sel.focus.path, root);
  if (
    !focusFound ||
    (!sameCell && !pathEquals(anchorFound.tablePath, focusFound.tablePath))
  ) {
    return null;
  }

  const { table, tablePath } = anchorFound;
  const tableKey = nodeKey(editor, table, root);
  const anchorKey = nodeKey(editor, anchorFound.cell, root);
  const focusKey = sameCell
    ? anchorKey
    : nodeKey(editor, focusFound.cell, root);
  if (tableKey === null || anchorKey === null || focusKey === null) return null;

  const map = TableMap.get(table);
  if (!map.width) return null;
  const fromOrd = map.ordinalAtPhysical(anchorFound.rowIdx, anchorFound.colIdx);
  if (fromOrd < 0) return null;

  if (sameCell) {
    const r = map.cellRows[fromOrd];
    const c = map.cellCols[fromOrd];
    return {
      anchor: anchorKey,
      bounds: {
        maxCol: c + map.cellColSpans[fromOrd] - 1,
        maxRow: r + map.cellRowSpans[fromOrd] - 1,
        minCol: c,
        minRow: r,
      },
      cells: [[anchorFound.cell, anchorFound.cellPath]],
      focus: focusKey,
      rectangular: true,
      ...(root && root !== 'main' ? { root } : {}),
      table: [table, tablePath],
      tableKey,
    };
  }
  const toOrd = map.ordinalAtPhysical(focusFound.rowIdx, focusFound.colIdx);
  if (toOrd < 0) return null;
  const rect = map.expandCellPair(fromOrd, toOrd);
  const cells = collectRectCells(table, tablePath, map, rect);
  if (!cells.length) return null;
  return {
    anchor: anchorKey,
    bounds: {
      maxCol: rect.endCol - 1,
      maxRow: rect.endRow - 1,
      minCol: rect.startCol,
      minRow: rect.startRow,
    },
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
    return target
      ? readTableSelectionInfo(editor, {
          anchorPath: target.path,
          focusPath: target.path,
          kind: 'node',
          mode: 'block',
          paths: [target.path],
          root: target.root,
        })
      : null;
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
  const map = TableMap.get(table);
  if (!map.width) return null;

  let cells: ReadonlyArray<readonly [TableCellElement, Path]>;
  if (scope === 'cell') {
    cells = whole ? view.cells.slice(0, 1) : view.cells;
  } else if (scope === 'column') {
    const c0 = colIndex !== undefined || whole ? (colIndex ?? 0) : minCol;
    const c1 = colIndex !== undefined || whole ? c0 + 1 : maxCol + 1;
    cells = collectRectCells(table, path, map, {
      endCol: c1,
      endRow: map.height,
      startCol: c0,
      startRow: 0,
    });
  } else {
    const targetRow =
      rowIndex !== undefined || whole
        ? (rowIndex ?? 0)
        : direct?.path.length === path.length + 1
          ? direct.path.at(-1)
          : undefined;
    cells = collectRectCells(table, path, map, {
      endCol: map.width,
      endRow: targetRow !== undefined ? targetRow + 1 : maxRow + 1,
      startCol: 0,
      startRow: targetRow !== undefined ? targetRow : minRow,
    });
  }
  return cells.length ? { cells, root: view.root, table } : null;
}
