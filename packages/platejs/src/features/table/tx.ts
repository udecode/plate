import {
  definePlugin,
  editorOf,
  hasPlugin,
  type NodeKey,
  type Span,
  type Transaction,
} from '../../core';
import {
  tableInsertColumn,
  tableInsertRow,
  tableRemoveColumn,
  tableRemoveRow,
  tableResize,
  tableSetCellBackground,
} from './api';
import type { TableAxisCommandOptions, TableResize } from './types';

/** Binds row, column, and cell commands to the current transaction. */
export function tableCommands(tx: Transaction) {
  const bindAxis =
    (
      fn: (
        target: Transaction,
        opts?: TableAxisCommandOptions,
        index?: number
      ) => boolean
    ) =>
    (opts?: TableAxisCommandOptions, index?: number) =>
      fn(tx, opts, index);
  const runGuarded = (fn: () => boolean) => {
    const ed = editorOf(tx);
    return hasPlugin(ed, 'table') && fn();
  };
  const removeColumn = bindAxis(tableRemoveColumn);
  const removeRow = bindAxis(tableRemoveRow);
  return {
    deleteColumn: removeColumn,
    deleteRow: removeRow,
    insertColumn: bindAxis(tableInsertColumn),
    insertRow: bindAxis(tableInsertRow),
    removeColumn,
    removeRow,
    resize: (input: TableResize & { readonly at?: NodeKey | Span }) =>
      runGuarded(() => tableResize(tx, input)),
    setCellBackground: (
      input: Readonly<{ at?: NodeKey | Span; color: string | null }>
    ) => runGuarded(() => tableSetCellBackground(tx, input)),
  };
}

/** Adds the table command domain marker plugin. */
export const TableTx =
  /*#__PURE__*/
  definePlugin({ build: () => [], key: '__tableTx' });
