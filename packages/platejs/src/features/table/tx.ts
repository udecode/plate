import { definePlugin, hasPlugin } from '../../core';
import type { Editor } from '../../core/editor-types';
import { getTxDraft } from '../../core/tx';
import { TX_SURFACE_EDITOR } from '../../core/tx-internal';
import { assertOpen } from '../../core/tx-operations';
import type { Transaction } from '../../core/tx-types';
import type { Path, Point, Selection } from '../../core/types';
import { resolveTableConfig, tableResize, tableSetCellBackground } from './api';
import type { TableAxisCommandOptions, TableResize } from './types';
import {
  deleteColumnTx,
  deleteRowTx,
  insertColumnTx,
  insertRowTx,
} from './update-axis';
import type { TableUpdateCtx } from './update-context';

type TableAxisOpts = {
  readonly at?: Path | Point | Selection | null;
  readonly before?: boolean;
  readonly index?: number;
  readonly root?: string;
};

/** Binds row, column and cell commands to the current transaction. */
export function tableCommands(tx: Transaction) {
  const draft = getTxDraft(tx);
  const resolveEditor = (): Editor | undefined =>
    (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
    (draft.params.editor as Editor | undefined);

  const runAxis =
    (
      fn: (
        u: TableUpdateCtx,
        tablePathOrOptions?: Path | TableAxisCommandOptions,
        index?: number
      ) => boolean
    ) =>
    (
      tablePathOrOpts?: Path | TableAxisOpts,
      explicitIndex?: number
    ): boolean => {
      const ed = resolveEditor();
      if (!ed) return false;
      return fn(
        { config: resolveTableConfig(ed), ed, tx },
        tablePathOrOpts as Path | TableAxisCommandOptions | undefined,
        explicitIndex
      );
    };

  const removeColumn = runAxis(deleteColumnTx);
  const removeRow = runAxis(deleteRowTx);
  const runTableCommand = (
    command: 'resize' | 'setCellBackground',
    input: unknown
  ): boolean => {
    assertOpen(draft);
    const editor = resolveEditor();
    if (!editor || !hasPlugin(editor, 'table')) return false;
    return command === 'resize'
      ? tableResize(tx, input as TableResize & { readonly at?: unknown })
      : tableSetCellBackground(
          tx,
          input as Readonly<{ at?: unknown; color: string | null }>
        );
  };

  return {
    deleteColumn: removeColumn,
    deleteRow: removeRow,
    insertColumn: runAxis(insertColumnTx),
    insertRow: runAxis(insertRowTx),
    removeColumn,
    removeRow,
    resize: (input: unknown) => runTableCommand('resize', input),
    setCellBackground: (input: unknown) =>
      runTableCommand('setCellBackground', input),
  };
}

/** Adds the table command domain marker plugin. */
export const TableTx =
  /*#__PURE__*/
  definePlugin({
    build: () => [],
    key: '__tableTx',
  });
