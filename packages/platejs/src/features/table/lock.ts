import {
  type Editor,
  LockPolicyPort,
  type Path,
  pathEquals,
  rangeIsCollapsed,
  selectionGet,
  selectionRoot,
} from '../../core';
import { resolveBorderTargetScope } from './borders';
import { isTableGridLocked } from './presentation.internal';
import {
  findTableAndCellInEditor,
  readTableCellInfo,
  resolveTableEntryForTarget,
} from './queries-cell';
import { readTableSelectionInfo } from './queries-selection';
import {
  getColSpan,
  getRowSpan,
  getTableRows,
  isHeaderRowNode,
  MAX_TABLE_GRID_CELLS,
  MAX_TABLE_SPAN,
  TableMap,
} from './table-map';
import {
  type TableElement,
  type TableLockState,
  UNLOCKED_TABLE_LOCK_STATE,
} from './types';

export function computeTableLockState(
  editor: Editor,
  options?: Readonly<{ at?: unknown }>
): TableLockState {
  const lockPort = editor.getPort(LockPolicyPort);
  if (!lockPort) return UNLOCKED_TABLE_LOCK_STATE;
  const sel = selectionGet(editor);
  const selRoot = selectionRoot(sel) ?? undefined;

  let targetTable: TableElement | null = null;
  let tablePath: Path | null = null;
  let root: string | undefined = selRoot;
  let tableSel: ReturnType<typeof readTableSelectionInfo> = null;

  if (options?.at !== undefined) {
    const res = resolveTableEntryForTarget(editor, options.at, selRoot);
    if (res) [targetTable, tablePath, root] = res;
  } else if (sel?.kind === 'text' && rangeIsCollapsed(sel)) {
    const found = findTableAndCellInEditor(editor, sel.anchor.path, selRoot);
    if (found) ({ table: targetTable, tablePath } = found);
  } else {
    tableSel = readTableSelectionInfo(editor, sel);
    if (tableSel) {
      [targetTable, tablePath] = tableSel.table;
      ({ root } = tableSel);
    } else {
      const ci = readTableCellInfo(editor);
      const res = ci
        ? resolveTableEntryForTarget(editor, ci.entry[1], ci.root)
        : null;
      if (res) [targetTable, tablePath, root] = res;
    }
  }
  if (!targetTable || !tablePath) return UNLOCKED_TABLE_LOCK_STATE;

  const docRoot = root === 'main' ? undefined : root;
  const tableLocked = lockPort.isPathLocked(tablePath, docRoot);
  const tableContainsLocked =
    tableLocked ||
    lockPort.isPathLocked(tablePath, docRoot, { includeDescendants: true });
  if (!tableContainsLocked) return UNLOCKED_TABLE_LOCK_STATE;

  tableSel ??= readTableSelectionInfo(editor, sel);
  const map = TableMap.get(targetTable);
  const rows = getTableRows(targetTable);
  const rowLockedAt = (r: number) =>
    tableLocked || lockPort.isPathLocked([...tablePath, r], docRoot);
  const rowContainsLockedAt = (r: number) =>
    tableLocked ||
    lockPort.isPathLocked([...tablePath, r], docRoot, {
      includeDescendants: true,
    });
  const anyRowLocked = tableLocked || rows.some((_, r) => rowLockedAt(r));

  type CellMeta = Readonly<{
    col: number;
    colSpan: number;
    containsLocked: boolean;
    isLocked: boolean;
    row: number;
    rowSpan: number;
  }>;
  const allCells: CellMeta[] = Array.from(
    { length: map.cellCount },
    (_, ord) => {
      const r = map.cellRows[ord];
      const cellPath = [...tablePath, r, map.cellPhysCols[ord]];
      const isLocked = tableLocked || lockPort.isPathLocked(cellPath, docRoot);
      return {
        col: map.cellCols[ord],
        colSpan: map.cellColSpans[ord],
        containsLocked:
          isLocked ||
          lockPort.isPathLocked(cellPath, docRoot, {
            includeDescendants: true,
          }),
        isLocked,
        row: r,
        rowSpan: map.cellRowSpans[ord],
      };
    }
  );

  const selected: CellMeta[] = [];
  const pushCell = (p: Path) => {
    const ord = map.ordinalAtPhysical(
      p[tablePath.length] ?? -1,
      p[tablePath.length + 1] ?? -1
    );
    if (ord >= 0) selected.push(allCells[ord]);
  };
  if (tableSel && pathEquals(tableSel.table[1], tablePath)) {
    for (const [, p] of tableSel.cells) pushCell(p);
  } else {
    const ci = readTableCellInfo(editor);
    if (ci) pushCell(ci.entry[1]);
  }

  const hasSel = selected.length > 0;
  const cellFormatLocked = selected.some((c) => c.isLocked);
  const selectionContentLocked = selected.some((c) => c.containsLocked);
  let minRow = Infinity;
  let maxRow = -Infinity;
  let minCol = Infinity;
  let maxCol = -Infinity;
  const selRows = new Set<number>();
  const selCols = new Set<number>();
  for (const c of selected) {
    minRow = Math.min(minRow, c.row);
    maxRow = Math.max(maxRow, c.row + c.rowSpan - 1);
    minCol = Math.min(minCol, c.col);
    maxCol = Math.max(maxCol, c.col + c.colSpan - 1);
    for (let r = c.row; r < c.row + c.rowSpan; r += 1) selRows.add(r);
    for (let { col } = c; col < c.col + c.colSpan; col += 1) selCols.add(col);
  }

  const rowCrosses = (b: number) =>
    tableLocked ||
    allCells.some((c) => c.isLocked && c.row < b && c.row + c.rowSpan > b);
  const colCrosses = (b: number) =>
    anyRowLocked ||
    allCells.some((c) => c.isLocked && c.col < b && c.col + c.colSpan > b);

  let leadingHeaders = 0;
  while (
    leadingHeaders < rows.length &&
    isHeaderRowNode(rows[leadingHeaders])
  ) {
    leadingHeaders += 1;
  }

  const borderTopLocked =
    cellFormatLocked ||
    (hasSel &&
      minRow > 0 &&
      allCells.some(
        (c) =>
          c.isLocked &&
          c.row + c.rowSpan === minRow &&
          c.col <= maxCol &&
          c.col + c.colSpan - 1 >= minCol
      ));
  const borderLeftLocked =
    cellFormatLocked ||
    (hasSel &&
      minCol > 0 &&
      allCells.some(
        (c) =>
          c.isLocked &&
          c.col + c.colSpan === minCol &&
          c.row <= maxRow &&
          c.row + c.rowSpan - 1 >= minRow
      ));
  const borderNoneLocked = borderTopLocked || borderLeftLocked;

  return {
    borderBottomLocked: cellFormatLocked,
    borderLeftLocked,
    borderNoneLocked,
    borderOuterLocked: borderNoneLocked,
    borderRightLocked: cellFormatLocked,
    borderTopLocked,
    cellFormatLocked,
    columnDeleteLocked:
      tableLocked ||
      (hasSel && selCols.size >= map.width && tableContainsLocked) ||
      allCells.some((c) => {
        if (!c.containsLocked) return false;
        for (let { col } = c; col < c.col + c.colSpan; col += 1) {
          if (selCols.has(col)) return true;
        }
        return false;
      }),
    columnInsertAfterLocked: hasSel
      ? maxCol + 1 >= map.width
        ? anyRowLocked
        : colCrosses(maxCol + 1)
      : anyRowLocked,
    columnInsertBeforeLocked: hasSel
      ? minCol === 0
        ? anyRowLocked
        : colCrosses(minCol)
      : anyRowLocked,
    columnInsertLocked: anyRowLocked,
    rowDeleteLocked:
      tableLocked ||
      (hasSel && selRows.size >= map.height && tableContainsLocked) ||
      [...selRows].some(rowContainsLockedAt),
    rowInsertAfterLocked: hasSel
      ? maxRow + 1 >= map.height
        ? tableLocked
        : rowCrosses(maxRow + 1)
      : tableLocked,
    rowInsertBeforeLocked: hasSel
      ? minRow === 0
        ? tableLocked
        : rowCrosses(minRow)
      : tableLocked,
    selectionContentLocked,
    sortLocked:
      tableLocked ||
      rows
        .slice(leadingHeaders)
        .some((_, i) => rowContainsLockedAt(leadingHeaders + i)),
    splitCellColumnsLocked:
      tableLocked ||
      cellFormatLocked ||
      (hasSel &&
        (rowLockedAt(minRow) ||
          allCells.some(
            (c) => c.isLocked && c.col <= minCol && c.col + c.colSpan > minCol
          ))),
    splitCellRowsLocked:
      tableLocked ||
      cellFormatLocked ||
      (hasSel &&
        allCells.some(
          (c) => c.isLocked && c.row <= minRow && c.row + c.rowSpan > minRow
        )),
    tableContainsLocked,
    tableLocked,
    unmergeLocked:
      tableLocked ||
      selected.some((c) => {
        if (c.colSpan === 1 && c.rowSpan === 1) return false;
        if (c.isLocked) return true;
        for (let r = c.row; r < c.row + c.rowSpan; r += 1) {
          if (rowLockedAt(r)) return true;
        }
        return false;
      }),
  };
}

export function subdivisionSize(value: unknown) {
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

export function canSplitTableCells(
  editor: Editor,
  options?: Readonly<{ at?: unknown; columns?: number; rows?: number }>
): boolean {
  const hasSub = options?.rows !== undefined || options?.columns !== undefined;
  if (hasSub) {
    const subRows = subdivisionSize(options?.rows);
    const subCols = subdivisionSize(options?.columns);
    if (
      (subRows === 1 && subCols === 1) ||
      subRows * subCols > MAX_TABLE_GRID_CELLS
    ) {
      return false;
    }
  }
  if (options?.at === undefined) {
    const sel = selectionGet(editor);
    if (sel?.kind === 'text' && rangeIsCollapsed(sel)) {
      const found = findTableAndCellInEditor(
        editor,
        sel.anchor.path,
        selectionRoot(sel) ?? undefined
      );
      if (!found || isTableGridLocked(found.table)) return false;
      const single =
        getColSpan(found.cell) === 1 && getRowSpan(found.cell) === 1;
      return hasSub ? single : !single;
    }
  }
  const scope = resolveBorderTargetScope(editor, options?.at);
  if (!scope?.cells.length || isTableGridLocked(scope.table)) return false;
  return hasSub
    ? scope.cells.length === 1 &&
        getColSpan(scope.cells[0].cell) === 1 &&
        getRowSpan(scope.cells[0].cell) === 1
    : scope.cells.some(
        ({ cell }) => getColSpan(cell) > 1 || getRowSpan(cell) > 1
      );
}
