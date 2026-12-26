import {
  correctionFacet,
  Delete,
  DeleteSlice,
  type Editor,
  getPluginStore,
  gridReplaceFacet,
  InsertBreak,
  InsertData,
  InsertText,
  keymap,
  lifecycleFacet,
  nodeSchema,
  override,
  pluginStoreFacet,
  provide,
  renderStaticFacet,
  ReplaceSlice,
  type Selection,
  selectionGet,
  sliceExportFacet,
  slotFacet,
  transferVeto,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import { resolveEditorFromTarget } from '../../core/tx-internal';
import { registerTableConfigGetter, resolveTableConfig } from './api';
import { clearTableCellsInTx, insertCellText } from './cell-ops';
import {
  aroundTableDelete,
  aroundTableInsertBreak,
  aroundTableInsertData,
  aroundTableReplaceSlice,
} from './clipboard-paste';
import { handleTableTxCommand } from './grid-ops.internal';
import { tableInputSlots } from './input';
import { readTableSelectionInfo } from './queries-selection';
import {
  TableRowPlugin,
  repairTableGrid,
  replaceGridSlice,
  tableSliceExportHook,
  vetoTableTransfer,
} from './repair';
import { defaultTableOptions, type TablePluginOptions } from './types';

/** Edit tables and paste or serialize a selection of cells. */
export const TablePlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<TablePluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        {
          content: '(tableRow|tr)+',
          contentMin: 1,
          defaultChild: 'tableRow',
          properties: {
            columnWidths: {
              placement: 'element',
              value: {
                kind: 'json',
                validate: (value: unknown) =>
                  Array.isArray(value) &&
                  value.every(
                    (width) =>
                      width === null ||
                      (typeof width === 'number' &&
                        Number.isFinite(width) &&
                        width > 0)
                  ),
              },
            },
            marginLeft: {
              placement: 'element',
              value: {
                kind: 'number',
                validate: (value: number) =>
                  Number.isFinite(value) && value >= 0,
              },
            },
          },
          structure: { kind: 'grid', role: 'grid' },
          type: 'table',
        },
        'table'
      ),
      provide(pluginStoreFacet, {
        initialState: () => ({
          ...(options.initialState && typeof options.initialState === 'object'
            ? (options.initialState as Record<string, unknown>)
            : {}),
        }),
        key: 'table',
      }),
      provide(lifecycleFacet, {
        key: 'table',
        mount: ({ editor }) => {
          const st = getPluginStore<TablePluginOptions>(editor, 'table');
          return registerTableConfigGetter(editor, () => {
            const stateOpts = st.get();
            if (stateOpts && typeof stateOpts === 'object') {
              return { ...options, ...stateOpts };
            }
            return options;
          });
        },
      }),
      provide(gridReplaceFacet, replaceGridSlice),
      transferVeto.of(vetoTableTransfer),
      provide(sliceExportFacet, tableSliceExportHook),
      provide(correctionFacet, {
        correct: repairTableGrid,
        pluginKey: 'table',
      }),
      provide(slotFacet, {
        component: tableInputSlots().inputStages,
        name: 'inputStages',
        pluginKey: 'table',
      }),
      provide(renderStaticFacet, {
        options,
        render: (_node, childrenHtml) =>
          `<table><tbody>${childrenHtml}</tbody></table>`,
        type: 'table',
      }),
      keymap('table', {
        clearCells: {
          handler: ({ editor }: { readonly editor: Editor }): boolean => {
            if (selectionGet(editor)?.kind !== 'grid') return false;
            let cleared = false;
            const committed = editor.tx(
              (tx) => {
                cleared = clearTableCellsInTx(
                  tx,
                  editor,
                  readTableSelectionInfo(editor)
                );
              },
              { merge: false, origin: 'table:clearCells' }
            );
            return committed !== null && cleared;
          },
          keys: ['backspace', 'delete'],
        },
      }),
      override(InsertBreak, ({ input, next, tx }) =>
        Boolean(aroundTableInsertBreak({ input, next, tx }))
      ),
      override(InsertText, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        const handled = insertCellText(editor, tx, input);
        return handled !== undefined ? handled : next();
      }),
      override(InsertData, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        return Boolean(
          aroundTableInsertData({
            config: resolveTableConfig(editor),
            editor,
            input: input as Pick<DataTransfer, 'getData'> | undefined,
            next,
            tx,
          })
        );
      }),
      override(ReplaceSlice, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        return Boolean(
          aroundTableReplaceSlice({
            config: resolveTableConfig(editor),
            editor,
            input,
            next,
            runTx: (fn) => fn(tx),
          })
        );
      }),
      override(
        ReplaceSlice,
        ({ input, next, tx }) => {
          const handled = handleTableTxCommand(tx, 'replaceSlice', input);
          return handled !== undefined ? handled : next();
        },
        { precedence: 'low' }
      ),
      override(DeleteSlice, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        return Boolean(
          aroundTableDelete({
            activeTx: tx,
            command: 'deleteSlice',
            editor,
            input: input as {
              readonly at?: Selection & { readonly kind?: string };
              readonly direction?: string;
            },
            next,
            runTx: (fn) => fn(tx),
          })
        );
      }),
      override(
        DeleteSlice,
        ({ input, next, tx }) => {
          const handled = handleTableTxCommand(tx, 'deleteSlice', input);
          return handled !== undefined ? handled : next();
        },
        { precedence: 'low' }
      ),
      override(Delete, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        return Boolean(
          aroundTableDelete({
            activeTx: tx,
            command: 'delete',
            editor,
            input: input as {
              readonly at?: Selection & { readonly kind?: string };
              readonly direction?: string;
            },
            next,
            runTx: (fn) => fn(tx),
          })
        );
      }),
      override(
        Delete,
        ({ input, next, tx }) => {
          const handled = handleTableTxCommand(tx, 'delete', input);
          return handled !== undefined ? handled : next();
        },
        { precedence: 'low' }
      ),
    ],
    key: 'table',
    options: defaultTableOptions,
    requires: [TableRowPlugin],
  });
