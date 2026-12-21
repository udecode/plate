import { useCallback, useState } from 'react';

import {
  BaseTablePlugin,
  getColSpan,
  getRowSpan,
} from '../../../features/table';
import { useOptionalEditor } from '../../react';
import { resolveTableLocation } from './dom-utils';
import { TablePlugin } from './plugin';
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
        const pluginUpdate = editor.plugin(TablePlugin).update as {
          readonly split?: (
            options?: Readonly<Record<string, unknown>>
          ) => boolean;
        };
        if (typeof pluginUpdate?.split === 'function') {
          pluginUpdate.split({
            columns: nextColumns,
            rows: nextRows,
          });
        } else {
          const loc = resolveTableLocation(editor);
          if (loc) {
            const tableCmds = editor.use(BaseTablePlugin).do;
            const cell = loc.cellElement;
            const isSpanned =
              cell !== null && (getColSpan(cell) > 1 || getRowSpan(cell) > 1);
            if (isSpanned) {
              tableCmds.splitCell(loc.tablePath, loc.rowIndex, loc.colIndex);
            } else {
              for (let c = 1; c < nextColumns; c += 1) {
                tableCmds.insertColumn(loc.tablePath, loc.colIndex + c);
              }
              for (let r = 1; r < nextRows; r += 1) {
                tableCmds.insertRow(loc.tablePath, loc.rowIndex + r);
              }
            }
          }
        }
        editor.api?.dom?.focus?.();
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
