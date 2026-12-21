import {
  definePlugin,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  pluginNodeType,
  type Selection,
  type Transaction,
} from '../../core';
import { readTableBorderStates } from './borders';
import { clearTableCellsInTx, insertCellText } from './cell-ops';
import {
  aroundTableDelete,
  aroundTableInsertBreak,
  aroundTableInsertData,
  aroundTableReplaceSlice,
  pasteCells,
} from './clipboard-paste';
import { createTableCommands } from './commands';
import { handleTableTxCommand } from './grid-ops.internal';
import { tableInputSlots } from './input';
import { canSplitTableCells, computeTableLockState } from './lock';
import { isTableGridLocked } from './presentation.internal';
import {
  checkIndex,
  checkSize,
  readTableCellInfo,
  sortableRows,
  tableWidths,
} from './queries-cell';
import {
  headerTarget,
  readTableSelectionInfo,
  tableSelectionAt,
} from './queries-selection';
import {
  BaseTableRowPlugin,
  repairTableGrid,
  tableClipboard,
  vetoTableTransfer,
} from './repair';
import { serializeTable, type TableFormat } from './serialize.internal';
import { TableMap } from './table-map';
import { TableTx } from './tx';
import {
  defaultTableOptions,
  type HeaderOptions,
  type TableBorderStates,
  type TableCellInfo,
  type TableColumnResize,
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
  contributions: [{ point: { id: 'transfer.veto' }, value: vetoTableTransfer }],
  dependencies: [BaseTableRowPlugin],
  surfaces: TableTx.spec.surfaces,
  readMiddleware: tableClipboard,
  corrections: [{ correct: repairTableGrid }],
  api: ({ editor, options: pluginOptions }) => {
    const config =
      (pluginOptions.initialState as TablePluginOptions | undefined) ??
      pluginOptions;
    const min = config.minColumnWidth ?? 48;
    const columnWidths = (table: TableElement) =>
      tableWidths(table, min, config.defaultTableWidth);
    const apiObj = {
      borders: (
        options?: Readonly<{ at?: unknown }>
      ): TableBorderStates | null => readTableBorderStates(editor, options?.at),
      canSortColumn: ({ at, colIndex }: TableSortOptions): boolean => {
        const view = tableSelectionAt(editor, at);
        return (
          !!view &&
          !!sortableRows(
            editor,
            view.table[0],
            view.table[1],
            view.root,
            colIndex
          )
        );
      },
      canMoveColumn: (options: TableMoveOptions): boolean =>
        !editor.read.view.isReadOnly() &&
        editor.read.transaction((tx) =>
          tx.plugin(TablePlugin).moveColumn(options)
        ),
      canMoveRow: (options: TableMoveOptions): boolean =>
        !editor.read.view.isReadOnly() &&
        editor.read.transaction((tx) =>
          tx.plugin(TablePlugin).moveRow(options)
        ),
      canMerge: (): boolean => {
        if (editor.read.view.isReadOnly()) return false;
        const selection = readTableSelectionInfo(editor);
        return !!selection?.rectangular && selection.cells.length > 1;
      },
      canSplit: (
        options?: Readonly<{ at?: unknown; columns?: number; rows?: number }>
      ): boolean =>
        !editor.read.view.isReadOnly() &&
        config.allowCellSpanEditing !== false &&
        canSplitTableCells(editor, options),
      cell: (target?: unknown): TableCellInfo | null =>
        readTableCellInfo(editor, target),
      columnWidths,
      header: (options: HeaderOptions = {}): boolean | 'mixed' | null => {
        const target = headerTarget(editor, options);
        if (!target) return null;
        const first = target.cells[0][0].header === true;
        return target.cells.every(([node]) => (node.header === true) === first)
          ? first
          : 'mixed';
      },
      createResize: (
        table: TableElement,
        target: TableResizeTarget
      ): ((delta: number) => TableResize) => {
        if (isTableGridLocked(table)) {
          throw new RangeError(
            'Resolve the pending table change before resizing'
          );
        }
        const { rowIndex, height, colIndex } = target;
        if (rowIndex !== undefined) {
          checkIndex('row', rowIndex, table.children.length);
          checkSize('row height', height);
          return (delta) => {
            if (!Number.isFinite(delta)) {
              throw new TypeError('Resize delta must be finite');
            }
            return { rowIndex, height: Math.max(1, height + delta) };
          };
        }
        const widths = target.widths ?? columnWidths(table);
        if (target.widths) {
          if (widths.length !== TableMap.get(table).width) {
            throw new TypeError('Expected one width per table column.');
          }
          for (const width of widths) checkSize('column width', width);
        }
        checkIndex('column', colIndex, widths.length);
        const left = widths[colIndex];
        const right = widths[colIndex + 1];
        checkSize('column width', left);
        if (right !== undefined) checkSize('column width', right);
        return (delta) => {
          if (!Number.isFinite(delta)) {
            throw new TypeError('Resize delta must be finite');
          }
          const movement = Math.max(
            Math.min(min - left, 0),
            Math.min(
              delta,
              right === undefined ? Infinity : Math.max(0, right - min)
            )
          );
          const columns: [TableColumnResize, ...TableColumnResize[]] = [
            { colIndex, width: left + movement },
          ];
          if (right !== undefined) {
            columns.push({ colIndex: colIndex + 1, width: right - movement });
          }
          if (target.widths && !table.columnWidths && !table.colSizes) {
            for (const [index, width] of widths.entries()) {
              if (index !== colIndex && index !== colIndex + 1) {
                columns.push({ colIndex: index, width });
              }
            }
          }
          return { columns };
        };
      },
      getMap: (table: ElementNode) => TableMap.get(table),
      lockState: (options?: Readonly<{ at?: unknown }>): TableLockState =>
        computeTableLockState(editor, options),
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
        if (editor.read.selection()?.kind !== 'grid') return false;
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
export const TablePlugin = tablePlugin.extend(({ plugin }) => ({
  api: ({ editor }) => ({
    pasteCells: (input: Pick<DataTransfer, 'getData'>) =>
      pasteCells(editor, input),
    serialize: ({ at, format }: { at?: unknown; format: TableFormat }) =>
      serializeTable(
        editor,
        tableSelectionAt(editor, at),
        format,
        Array.isArray(at) || typeof at === 'string' || isElementNode(at)
      ),
    selection: (options?: { at?: Selection | NodeKey | Path | ElementNode }) =>
      tableSelectionAt(editor, options?.at),
  }),
  commands: ({ around }) => [
    around('insertBreak', ({ input, next, tx }) =>
      aroundTableInsertBreak({ input, next, tx })
    ),
    around('insertText', ({ editor, input, next, tx }) => {
      if (!tx) return next();
      return insertCellText(editor, tx, input) ?? next();
    }),
    around('insertData', ({ editor, input, next }) => {
      const { options } = plugin.of(editor);
      const config = (options.initialState ?? options) as TablePluginOptions;
      return aroundTableInsertData({ config, editor, input, next });
    }),
    around('replaceSlice', ({ editor, input, next, state }) => {
      const { options } = plugin.of(editor);
      const config = (options.initialState ?? options) as TablePluginOptions;
      return aroundTableReplaceSlice({
        config,
        editor,
        input,
        next,
        runTx: (fn) => state.transaction(fn),
      });
    }),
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
