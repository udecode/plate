import {
  definePlugin,
  type Editor,
  type ElementNode,
  type NodeKey,
  type Path,
  pluginNodeType,
  type Selection,
  type Transaction,
  selectionGet,
} from '../../core';
import {
  registerTableConfigGetter,
  resolveTableConfig,
  tableBorders,
  tableCanMerge,
  tableCanMoveColumn,
  tableCanMoveRow,
  tableCanSortColumn,
  tableCanSplit,
  tableCell,
  tableColumnWidths,
  tableCreateResize,
  tableGetMap,
  tableHeader,
  tableLockState,
  tablePasteCells,
  tableSelection,
  tableSerialize,
} from './api';
import { clearTableCellsInTx, insertCellText } from './cell-ops';
import {
  aroundTableDelete,
  aroundTableInsertBreak,
  aroundTableInsertData,
  aroundTableReplaceSlice,
} from './clipboard-paste';
import { createTableCommands } from './commands';
import { handleTableTxCommand } from './grid-ops.internal';
import { tableInputSlots } from './input';
import { readTableSelectionInfo } from './queries-selection';
import {
  BaseTableRowPlugin,
  repairTableGrid,
  tableClipboard,
  vetoTableTransfer,
} from './repair';
import type { TableFormat } from './serialize.internal';
import { TableTx } from './tx';
import {
  defaultTableOptions,
  type HeaderOptions,
  type TableBorderStates,
  type TableCellInfo,
  type TableElement,
  type TableLockState,
  type TableMoveOptions,
  type TablePluginOptions,
  type TableResize,
  type TableResizeTarget,
  type TableSortOptions,
} from './types';
import { createTableUpdate } from './update-style';

/** Headless plugin providing table editing, selection, merging, resizing, and borders. */
const tablePlugin = definePlugin({
  __nodeType: pluginNodeType<TableElement>(),
  activate: ({ editor, options, store }) => {
    const ed = editor as Editor;
    const st = store as { readonly get?: () => TablePluginOptions } | undefined;
    const opts = options as TablePluginOptions;
    return registerTableConfigGetter(ed, () => {
      const stateOpts = st?.get?.();
      if (stateOpts && typeof stateOpts === 'object') {
        return { ...opts, ...stateOpts };
      }
      return opts;
    });
  },
  contributions: [{ point: { id: 'transfer.veto' }, value: vetoTableTransfer }],
  dependencies: [BaseTableRowPlugin],
  surfaces: TableTx.spec.surfaces,
  readMiddleware: tableClipboard,
  corrections: [{ correct: repairTableGrid }],
  api: ({ editor }) => {
    const apiObj = {
      borders: (
        options?: Readonly<{ at?: unknown }>
      ): TableBorderStates | null => tableBorders(editor, options),
      canSortColumn: (options: TableSortOptions): boolean =>
        tableCanSortColumn(editor, options),
      canMoveColumn: (options: TableMoveOptions): boolean =>
        tableCanMoveColumn(editor, options),
      canMoveRow: (options: TableMoveOptions): boolean =>
        tableCanMoveRow(editor, options),
      canMerge: (): boolean => tableCanMerge(editor),
      canSplit: (
        options?: Readonly<{ at?: unknown; columns?: number; rows?: number }>
      ): boolean => tableCanSplit(editor, options),
      cell: (target?: unknown): TableCellInfo | null =>
        tableCell(editor, target),
      columnWidths: (table: TableElement) => tableColumnWidths(editor, table),
      header: (options: HeaderOptions = {}): boolean | 'mixed' | null =>
        tableHeader(editor, options),
      createResize: (
        table: TableElement,
        target: TableResizeTarget
      ): ((delta: number) => TableResize) =>
        tableCreateResize(editor, table, target),
      getMap: (table: ElementNode) => tableGetMap(editor, table),
      lockState: (options?: Readonly<{ at?: unknown }>): TableLockState =>
        tableLockState(editor, options),
    };
    Object.defineProperty(apiObj, Symbol.for('platejs.txCommand'), {
      configurable: true,
      enumerable: true,
      value: (tx: Transaction, command: string, input: unknown) =>
        command === 'insertText'
          ? insertCellText(editor, tx, input)
          : handleTableTxCommand(tx, command, input),
    });
    return apiObj;
  },
  commands: createTableCommands,
  key: 'table',
  slots: tableInputSlots(),
  node: {
    content: '(tableRow|tr)+',
    contentMin: 1,
    defaultChild: 'tableRow',
    structure: { kind: 'grid', role: 'grid' },
    type: 'table',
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
    },
  },
  options: defaultTableOptions,
  renderStatic: (_node, childrenHtml) =>
    `<table><tbody>${childrenHtml}</tbody></table>`,
  update: (ctx) =>
    createTableUpdate({
      editor: ctx.editor as Editor,
      options: ctx.options as TablePluginOptions,
      tx: ctx.tx as Transaction,
    }),
  shortcuts: {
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
  },
});

/** Edit tables and paste or serialize a selection of cells. */
export const TablePlugin = tablePlugin.extend(() => ({
  api: ({ editor }) => ({
    pasteCells: (input: Pick<DataTransfer, 'getData'>) =>
      tablePasteCells(editor, input),
    serialize: (options: { at?: unknown; format: TableFormat }) =>
      tableSerialize(editor, options),
    selection: (options?: { at?: Selection | NodeKey | Path | ElementNode }) =>
      tableSelection(editor, options),
  }),
  commands: ({ around }) => [
    around('insertBreak', ({ input, next, tx }) =>
      aroundTableInsertBreak({ input, next, tx })
    ),
    around('insertText', ({ editor, input, next, tx }) => {
      if (!tx) return next();
      return insertCellText(editor, tx, input) ?? next();
    }),
    around('insertData', ({ editor, input, next }) =>
      aroundTableInsertData({
        config: resolveTableConfig(editor),
        editor,
        input,
        next,
      })
    ),
    around('replaceSlice', ({ editor, input, next, state }) =>
      aroundTableReplaceSlice({
        config: resolveTableConfig(editor),
        editor,
        input,
        next,
        runTx: (fn) => state.transaction(fn),
      })
    ),
    ...(['deleteSlice', 'delete'] as const).map((command) =>
      around(command, ({ editor, input, next, state, tx: activeTx }) =>
        aroundTableDelete({
          activeTx,
          command,
          editor,
          input,
          next,
          runTx: (fn) => state.transaction(fn),
        })
      )
    ),
  ],
}));
