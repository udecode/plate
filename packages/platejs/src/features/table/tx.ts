import { definePlugin, hasPlugin } from '../../core';
import { getTxDraft } from '../../core/tx';
import { assertOpen } from '../../core/tx-operations';
import type { Transaction } from '../../core/tx-types';
import type { Path, Point, Selection } from '../../core/types';
import {
  resolveTableTxEditor,
  tableInsertColumn,
  tableInsertRow,
  tableRemoveColumn,
  tableRemoveRow,
  tableResize,
  tableSetCellBackground,
} from './api';
import type { TableAxisCommandOptions, TableResize } from './types';

type TableAxisOpts = {
  readonly at?: Path | Point | Selection | null;
  readonly before?: boolean;
  readonly index?: number;
  readonly root?: string;
};

/** Binds row, column and cell commands to the current transaction. */
export function tableCommands(tx: Transaction) {
  const draft = getTxDraft(tx);
  const bindAxis =
    (
      fn: (
        target: Transaction,
        opts?: Path | TableAxisCommandOptions,
        index?: number
      ) => boolean
    ) =>
    (opts?: Path | TableAxisOpts, index?: number) =>
      fn(tx, opts as Path | TableAxisCommandOptions | undefined, index);
  const runGuarded = (fn: () => boolean) => {
    assertOpen(draft);
    const ed = resolveTableTxEditor(tx);
    return Boolean(ed && hasPlugin(ed, 'table') && fn());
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
    resize: (input: unknown) =>
      runGuarded(() =>
        tableResize(tx, input as TableResize & { readonly at?: unknown })
      ),
    setCellBackground: (input: unknown) =>
      runGuarded(() =>
        tableSetCellBackground(
          tx,
          input as Readonly<{ at?: unknown; color: string | null }>
        )
      ),
  };
}

/** Adds the table command domain marker plugin. */
export const TableTx =
  /*#__PURE__*/
  definePlugin({ build: () => [], key: '__tableTx' });
