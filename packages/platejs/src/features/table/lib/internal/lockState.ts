import {
  type Editor,
  type EditorStateView,
  type Element,
  ElementApi,
  type NodeKey,
} from '../../../../core';
import { getOptionalLockRead } from '../../../../internal/lock/optionalLock.internal';
import type { TableElement } from '../BaseTablePlugin';
import type { TableLockState } from '../types';
import { compileTableGrid } from './grid';
import type { TableSelectionView } from './selection';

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

export const tableLockStateEqual = (
  left: TableLockState,
  right: TableLockState
): boolean =>
  left === right ||
  (left.tableLocked === right.tableLocked &&
    left.tableContainsLocked === right.tableContainsLocked &&
    left.cellFormatLocked === right.cellFormatLocked &&
    left.selectionContentLocked === right.selectionContentLocked &&
    left.rowInsertBeforeLocked === right.rowInsertBeforeLocked &&
    left.rowInsertAfterLocked === right.rowInsertAfterLocked &&
    left.rowDeleteLocked === right.rowDeleteLocked &&
    left.columnInsertLocked === right.columnInsertLocked &&
    left.columnInsertBeforeLocked === right.columnInsertBeforeLocked &&
    left.columnInsertAfterLocked === right.columnInsertAfterLocked &&
    left.columnDeleteLocked === right.columnDeleteLocked &&
    left.sortLocked === right.sortLocked &&
    left.splitCellColumnsLocked === right.splitCellColumnsLocked &&
    left.splitCellRowsLocked === right.splitCellRowsLocked &&
    left.unmergeLocked === right.unmergeLocked &&
    left.borderTopLocked === right.borderTopLocked &&
    left.borderBottomLocked === right.borderBottomLocked &&
    left.borderLeftLocked === right.borderLeftLocked &&
    left.borderRightLocked === right.borderRightLocked &&
    left.borderNoneLocked === right.borderNoneLocked &&
    left.borderOuterLocked === right.borderOuterLocked);

const isHeaderRowElement = (row: unknown): boolean =>
  ElementApi.isElement(row) &&
  row.children.some((cell) => ElementApi.isElement(cell)) &&
  row.children.every(
    (cell) => !ElementApi.isElement(cell) || cell.header === true
  );

export const countSafeLeadingHeaderRows = (
  rows: readonly unknown[]
): number => {
  let count = 0;

  while (count < rows.length && isHeaderRowElement(rows[count])) {
    count += 1;
  }

  while (count > 0) {
    let crossesBoundary = false;

    for (let rowIndex = 0; rowIndex < count; rowIndex += 1) {
      const row = rows[rowIndex];

      if (!ElementApi.isElement(row)) continue;
      for (const cell of row.children) {
        if (!ElementApi.isElement(cell)) continue;
        const rowSpan =
          typeof cell.rowSpan === 'number' && cell.rowSpan > 1
            ? Math.floor(cell.rowSpan)
            : 1;

        if (rowIndex + rowSpan > count) {
          crossesBoundary = true;
          break;
        }
      }
      if (crossesBoundary) break;
    }

    if (!crossesBoundary) break;
    count -= 1;
  }

  return count;
};

type CellLockMeta = Readonly<{
  col: number;
  colSpan: number;
  containsLocked: boolean;
  isLocked: boolean;
  row: number;
  rowSpan: number;
}>;

/**
 * Derives per-command lock states for a table and its current selection using
 * the same write-target rules as `BaseLockPlugin` and `BaseTablePlugin`.
 * Returns an O(1) constant when no lock exists in the table.
 */
export function computeTableLockState({
  editor,
  selection,
  state,
  table,
}: Readonly<{
  editor: Editor;
  selection: TableSelectionView | null;
  state: EditorStateView;
  table: TableElement | null;
}>): TableLockState {
  const lock = getOptionalLockRead(editor);

  if (!lock) return UNLOCKED_TABLE_LOCK_STATE;

  const targetTable =
    table ?? (selection?.table as TableElement | undefined) ?? null;

  if (!targetTable) return UNLOCKED_TABLE_LOCK_STATE;

  const tableKey = state.key(targetTable);

  if (!tableKey) return UNLOCKED_TABLE_LOCK_STATE;

  const tableLocked = lock.isLocked(tableKey);
  const tableContainsLocked = tableLocked || lock.containsLocked(tableKey);

  if (!tableContainsLocked) return UNLOCKED_TABLE_LOCK_STATE;

  const rows: Element[] = [];

  for (const child of targetTable.children) {
    if (ElementApi.isElement(child)) rows.push(child);
  }

  const rowCount = rows.length;
  const anyRowLocked =
    tableLocked ||
    rows.some((row) => {
      const rowKey = state.key(row);

      return Boolean(rowKey && lock.isLocked(rowKey));
    });

  const selectedKeys = new Set<NodeKey>(
    selection && selection.tableKey === tableKey ? selection.cellKeys : []
  );
  const grid = compileTableGrid(targetTable);
  const allCells: CellLockMeta[] = [];
  const selectedCellMeta: CellLockMeta[] = [];
  let colCount = 0;

  for (const anchor of grid.anchors) {
    const cellKey = state.key(anchor.cell);

    if (!cellKey) continue;
    const cellIsLocked = tableLocked || lock.isLocked(cellKey);
    const cellContainsLocked = cellIsLocked || lock.containsLocked(cellKey);
    const meta: CellLockMeta = {
      col: anchor.col,
      colSpan: anchor.colSpan,
      containsLocked: cellContainsLocked,
      isLocked: cellIsLocked,
      row: anchor.row,
      rowSpan: anchor.rowSpan,
    };

    allCells.push(meta);
    if (selectedKeys.has(cellKey)) selectedCellMeta.push(meta);
    colCount = Math.max(colCount, anchor.col + anchor.colSpan);
  }

  const cellFormatLocked =
    tableLocked || selectedCellMeta.some((cell) => cell.isLocked);
  const selectionContentLocked =
    tableLocked || selectedCellMeta.some((cell) => cell.containsLocked);

  const hasSelected = selectedCellMeta.length > 0;
  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = -1;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = -1;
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
    [...selectedRows].some((r) => {
      const rowNode = rows[r];
      const rowKey = rowNode ? state.key(rowNode) : null;

      return Boolean(rowKey && lock.containsLocked(rowKey));
    });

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
    isHeaderRowElement(rows[leadingHeaderRows])
  ) {
    leadingHeaderRows += 1;
  }

  const sortLocked =
    tableLocked ||
    rows.slice(leadingHeaderRows).some((row) => {
      const rowKey = state.key(row);

      return Boolean(rowKey && lock.containsLocked(rowKey));
    });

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
  const rowLockedAt = (rowIndex: number) => {
    if (tableLocked) return true;
    const rowNode = rows[rowIndex];
    const rowKey = rowNode ? state.key(rowNode) : null;

    return Boolean(rowKey && lock.isLocked(rowKey));
  };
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
