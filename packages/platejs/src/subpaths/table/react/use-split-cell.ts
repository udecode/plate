import { useCallback, useState } from 'react';

import { focusEditor } from '../../../core';
import { tableSplit } from '../../../features/table';
import { useOptionalEditor } from '../../../react/primitives';
import type { TableSplitCellOptions, TableSplitCellResult } from './types';

/** Manages row and column counts and executes cell split commands. */
export function useTableSplitCell(
  options: TableSplitCellOptions = {}
): TableSplitCellResult {
  const editor = useOptionalEditor();
  const {
    columnsLocked = false,
    max = 10,
    onSplit,
    rowsLocked = false,
  } = options;
  const [rows, setRows] = useState(columnsLocked && !rowsLocked ? 2 : 1);
  const [columns, setColumns] = useState(columnsLocked ? 1 : 2);
  const effectiveRows = rowsLocked ? 1 : rows;
  const effectiveColumns = columnsLocked ? 1 : columns;

  const applySplit = useCallback(
    (nextRows = effectiveRows, nextColumns = effectiveColumns): boolean => {
      if (nextRows <= 1 && nextColumns <= 1) return false;
      if (rowsLocked && nextRows > 1) return false;
      if (columnsLocked && nextColumns > 1) return false;

      if (editor) {
        tableSplit(editor, {
          columns: nextColumns,
          rows: nextRows,
        });
        focusEditor(editor);
      }

      onSplit?.();
      return true;
    },
    [
      columnsLocked,
      editor,
      effectiveColumns,
      effectiveRows,
      onSplit,
      rowsLocked,
    ]
  );

  return {
    applySplit,
    canApply: effectiveRows > 1 || effectiveColumns > 1,
    canDecreaseColumns: !columnsLocked && effectiveColumns > 1,
    canDecreaseRows: !rowsLocked && effectiveRows > 1,
    canIncreaseColumns: !columnsLocked && effectiveColumns < max,
    canIncreaseRows: !rowsLocked && effectiveRows < max,
    columns: effectiveColumns,
    decreaseColumns: () => setColumns((v) => Math.max(1, v - 1)),
    decreaseRows: () => setRows((v) => Math.max(1, v - 1)),
    increaseColumns: () => setColumns((v) => Math.min(max, v + 1)),
    increaseRows: () => setRows((v) => Math.min(max, v + 1)),
    max,
    rows: effectiveRows,
  };
}
