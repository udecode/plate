import {
  type Editor,
  LockPolicyPort,
  type Path,
  selectionGet,
} from '../../core';
import { resolveBorderTargetScope } from './borders';
import { isTableGridLocked } from './presentation.internal';
import { readTableCellInfo, resolveTableEntryForTarget } from './queries-cell';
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

  const tableSel = readTableSelectionInfo(editor);
  const sel = selectionGet(editor);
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
