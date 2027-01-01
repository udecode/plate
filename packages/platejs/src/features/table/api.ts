import {
  type Editor,
  editorOf,
  type ElementNode,
  insertBlocks,
  type NodeKey,
  pluginOptions,
  point,
  type Selection,
  type Span,
  type Transaction,
} from '../../core';
import {
  readTableBorderStates,
  toggleBordersTx,
  writeBordersTx,
} from './borders';
import {
  clearCellsTx,
  deleteColumnTx,
  deleteRowTx,
  distributeColumnsTx,
  duplicateColumnTx,
  duplicateRowTx,
  insertColumnTx,
  insertRowTx,
  type InsertTableInput,
  type InsertTableOptions,
  insertTableTx,
  mergeTx,
  moveAxisTx,
  pasteCells,
  removeTx,
  resizeTableTx,
  selectTx,
  setCellBackgroundTx,
  setCellVerticalAlignTx,
  setStyleTx,
  sortColumnTx,
  splitTx,
  type TableSelectOptions,
  type TableSetStyleOptions,
  type TableUpdateCtx,
  toggleHeaderTx,
} from './ops';
import {
  canSplitTableCells,
  checkIndex,
  checkSize,
  computeTableLockState,
  headerTarget,
  readTableCellInfo,
  readTableSelectionInfo,
  sortableRows,
  tableSelectionAt,
  tableWidths,
} from './queries';
import { serializeTable, type TableFormat } from './serialize.internal';
import {
  createTableNode,
  readStoredTableWidths,
  resolveSchemaTableTypes,
  TableMap,
} from './table-map';
import {
  type BorderDirection,
  type BorderOptions,
  defaultTableOptions,
  type HeaderOptions,
  type TableAxisCommandOptions,
  type TableBorderStates,
  type TableCellInfo,
  type TableCellVerticalAlign,
  type TableColumnResize,
  type TableElement,
  type TableLockState,
  type TableMoveOptions,
  type TablePluginOptions,
  type TableResize,
  type TableResizeTarget,
  type TableSelection,
  type TableSortOptions,
} from './types';

const TABLE_CONFIG_GETTERS = new WeakMap<
  Editor,
  () => TablePluginOptions | undefined
>();

/** Registers a live table config getter for `editor` during plugin activation. */
export function registerTableConfigGetter(
  editor: Editor,
  getter: () => TablePluginOptions | undefined
): () => void {
  TABLE_CONFIG_GETTERS.set(editor, getter);
  return () => {
    if (TABLE_CONFIG_GETTERS.get(editor) === getter) {
      TABLE_CONFIG_GETTERS.delete(editor);
    }
  };
}

/** Resolves effective table plugin options for `editor`. */
export function resolveTableConfig(
  editor: Editor,
  override?: TablePluginOptions
): TablePluginOptions {
  return (
    override ??
    TABLE_CONFIG_GETTERS.get(editor)?.() ??
    pluginOptions<TablePluginOptions>(editor, 'table') ??
    defaultTableOptions
  );
}

const isTransactionTarget = (
  target: Editor | Transaction
): target is Transaction =>
  'step' in target && typeof target.step === 'function';

function runTableTx(
  target: Editor | Transaction,
  op: (u: TableUpdateCtx) => boolean
): boolean {
  if (isTransactionTarget(target)) {
    const ed = editorOf(target);
    return op({ config: resolveTableConfig(ed), ed, tx: target });
  }
  let result = false;
  return (
    target.update((tx) => {
      result = op({ config: resolveTableConfig(target), ed: target, tx });
    }) !== null && result
  );
}

/** Reads resolved border visibility states across the targeted table selection in `editor`. */
export const tableBorders = (
  editor: Editor,
  options?: Readonly<{ at?: NodeKey | Span }>
): TableBorderStates | null => readTableBorderStates(editor, options?.at);

/** Returns whether the targeted column in `editor` can be sorted. */
export const tableCanSortColumn = (
  editor: Editor,
  options: TableSortOptions
): boolean => {
  const view = tableSelectionAt(editor, options.at);
  return Boolean(view && sortableRows(editor, view.tableKey, options.colIndex));
};

/** Returns whether the targeted table column can be moved in `editor`. */
export const tableCanMoveColumn = (
  editor: Editor,
  options: TableMoveOptions
): boolean =>
  !editor.readOnly &&
  editor.can((tx) => {
    if (!tableMoveColumn(tx, options)) tx.refuse('table-cannot-move-column');
  });

/** Returns whether the targeted table row can be moved in `editor`. */
export const tableCanMoveRow = (
  editor: Editor,
  options: TableMoveOptions
): boolean =>
  !editor.readOnly &&
  editor.can((tx) => {
    if (!tableMoveRow(tx, options)) tx.refuse('table-cannot-move-row');
  });

/** Returns whether the current multi-cell selection in `editor` can be merged. */
export const tableCanMerge = (editor: Editor): boolean => {
  if (editor.readOnly) return false;
  const sel = readTableSelectionInfo(editor);
  return Boolean(sel?.rectangular && sel.cells.length > 1);
};

/** Returns whether the targeted table cell or selection in `editor` can be split. */
export const tableCanSplit = (
  editor: Editor,
  options?: Readonly<{ at?: NodeKey | Span; columns?: number; rows?: number }>
): boolean =>
  !editor.readOnly &&
  resolveTableConfig(editor).allowCellSpanEditing !== false &&
  canSplitTableCells(editor, options);

/** Reads grid coordinates, spans, borders, and size info for a table cell in `editor`. */
export const tableCell = (
  editor: Editor,
  target?: NodeKey | Span
): TableCellInfo | null => readTableCellInfo(editor, target);

/** Resolves effective pixel column widths for `table` using `editor`'s table configuration. */
export const tableColumnWidths = (
  editor: Editor,
  table: TableElement
): number[] => {
  const cfg = resolveTableConfig(editor);
  return tableWidths(table, cfg.minColumnWidth ?? 48, cfg.defaultTableWidth);
};

/** Reads header status (`true`, `false`, `'mixed'`, or `null`) for the targeted table scope in `editor`. */
export const tableHeader = (
  editor: Editor,
  options: HeaderOptions = {}
): boolean | 'mixed' | null => {
  const target = headerTarget(editor, options);
  if (!target || target.cells.length === 0) return null;
  const first = target.cells[0][0].header === true;
  return target.cells.every(([node]) => (node.header === true) === first)
    ? first
    : 'mixed';
};

/** Creates a pure delta-to-resize calculator for dragging a table column or row handle in `editor`. */
export const tableCreateResize = (
  editor: Editor,
  table: TableElement,
  target: TableResizeTarget
): ((delta: number) => TableResize) => {
  const cfg = resolveTableConfig(editor);
  const min = cfg.minColumnWidth ?? 48;
  const { rowIndex, height, colIndex } = target;
  if (rowIndex !== undefined) {
    checkIndex('row', rowIndex, table.children.length);
    checkSize('row height', height);
    return (delta) => {
      if (!Number.isFinite(delta)) {
        throw new TypeError('Resize delta must be finite');
      }
      return { height: Math.max(1, height + delta), rowIndex };
    };
  }
  const widths =
    target.widths ?? tableWidths(table, min, cfg.defaultTableWidth);
  if (target.widths) {
    if (widths.length !== TableMap.get(table).width) {
      throw new TypeError('Expected one width per table column.');
    }
    for (const w of widths) checkSize('column width', w);
  }
  const stored = readStoredTableWidths(table);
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
      Math.min(delta, right === undefined ? Infinity : Math.max(0, right - min))
    );
    const columns: [TableColumnResize, ...TableColumnResize[]] = [
      { colIndex, width: left + movement },
    ];
    if (right !== undefined) {
      columns.push({ colIndex: colIndex + 1, width: right - movement });
    }
    if (target.widths) {
      // The page can show other widths than the stored ones, and keeps them.
      for (const [i, w] of widths.entries()) {
        if (i !== colIndex && i !== colIndex + 1 && stored?.[i] !== w) {
          columns.push({ colIndex: i, width: w });
        }
      }
    }
    return { columns };
  };
};

/** Returns the cached `TableMap` grid index for `table`. */
export const tableGetMap = (_editor: Editor, table: ElementNode): TableMap =>
  TableMap.get(table);

/** Computes granular lock flags governing allowed table edits in `editor`. */
export const tableLockState = (
  editor: Editor,
  options?: Readonly<{ at?: NodeKey | Span }>
): TableLockState => computeTableLockState(editor, options);

/** Pastes tabular clipboard data into the active table selection in `editor`. */
export const tablePasteCells = (
  editor: Editor,
  input: Readonly<{ getData: (format: string) => string }>
): boolean => pasteCells(editor, input);

/** Serializes the targeted table or selected table cells in `editor` to `csv`, `tsv`, or `markdown`. */
export const tableSerialize = (
  editor: Editor,
  { at, format }: Readonly<{ at?: NodeKey | Span; format: TableFormat }>
): string | null =>
  serializeTable(tableSelectionAt(editor, at), format, typeof at === 'string');

/** Resolves the active or targeted multi-cell table selection in `editor`. */
export const tableSelection = (
  editor: Editor,
  options?: Readonly<{ at?: Selection | NodeKey | Span }>
): TableSelection | null => tableSelectionAt(editor, options?.at);

/** Clears the content of selected or targeted table cells in `target`. */
export const tableClearCells = (
  target: Editor | Transaction,
  options?: Readonly<{ at?: NodeKey | Span }>
): boolean => runTableTx(target, (u) => clearCellsTx(u, options));

/** Distributes table columns to equal widths across `width` or clears explicit widths in `target`. */
export const tableDistributeColumns = (
  target: Editor | Transaction,
  options?: Readonly<{ at?: NodeKey | Span; width?: number | null }>
): boolean => runTableTx(target, (u) => distributeColumnsTx(u, options));

/** Duplicates the targeted table column in `target`. */
export const tableDuplicateColumn = (
  target: Editor | Transaction,
  opts?: TableAxisCommandOptions
): boolean => runTableTx(target, (u) => duplicateColumnTx(u, opts));

/** Duplicates the targeted table row in `target`. */
export const tableDuplicateRow = (
  target: Editor | Transaction,
  opts?: TableAxisCommandOptions
): boolean => runTableTx(target, (u) => duplicateRowTx(u, opts));

/** Inserts a new table block at the selection or placement options in `target`. */
export const tableInsert = (
  target: Editor | Transaction,
  input?: InsertTableInput,
  opts?: InsertTableOptions
): boolean => runTableTx(target, (u) => insertTableTx(u, input, opts));

/** Inserts or upserts a table block at the selection or placement options in `target`. */
export const tableUpsert = (
  target: Editor | Transaction,
  input?: InsertTableInput,
  opts?: InsertTableOptions
): boolean => runTableTx(target, (u) => insertTableTx(u, input, opts));

/** Inserts a new table block at a point or end of document with `rows` by `cols` dimensions. */
export const tableInsertTable = (
  target: Editor | Transaction,
  atPos: number,
  rows = 2,
  cols = 2
): boolean => {
  if (!Number.isSafeInteger(atPos) || atPos < 0) return false;
  return runTableTx(target, ({ tx }) => {
    const types = resolveSchemaTableTypes({
      nodes: new Set(Object.keys(tx.state.schema.nodes)),
    });
    const clamped = Math.min(atPos, tx.state.doc.size());
    insertBlocks(tx, [createTableNode(rows, cols, types)], point(clamped));
    return true;
  });
};

/** Inserts a column into the targeted table in `target`. */
export const tableInsertColumn = (
  target: Editor | Transaction,
  opts?: TableAxisCommandOptions,
  index?: number
): boolean => runTableTx(target, (u) => insertColumnTx(u, opts, index));

/** Inserts a row into the targeted table in `target`. */
export const tableInsertRow = (
  target: Editor | Transaction,
  opts?: TableAxisCommandOptions,
  index?: number
): boolean => runTableTx(target, (u) => insertRowTx(u, opts, index));

/** Merges the selected or targeted rectangular range of table cells in `target`. */
export const tableMerge = (
  target: Editor | Transaction,
  opts?: Readonly<{
    at?: NodeKey | Span;
    endCol?: number;
    endRow?: number;
    startCol?: number;
    startRow?: number;
  }>
): boolean => runTableTx(target, (u) => mergeTx(u, opts));

/** Moves a table column to an adjacent or explicit destination index in `target`. */
export const tableMoveColumn = (
  target: Editor | Transaction,
  options: TableMoveOptions
): boolean => runTableTx(target, (u) => moveAxisTx(u, 'column', options));

/** Moves a table row to an adjacent or explicit destination index in `target`. */
export const tableMoveRow = (
  target: Editor | Transaction,
  options: TableMoveOptions
): boolean => runTableTx(target, (u) => moveAxisTx(u, 'row', options));

/** Removes the targeted or active table block in `target`. */
export const tableRemove = (
  target: Editor | Transaction,
  options?: Readonly<{ at?: NodeKey | Span }>
): boolean => runTableTx(target, (u) => removeTx(u, options));

/** Removes a column from the targeted table in `target`. */
export const tableRemoveColumn = (
  target: Editor | Transaction,
  opts?: TableAxisCommandOptions,
  index?: number
): boolean => runTableTx(target, (u) => deleteColumnTx(u, opts, index));

/** Removes a row from the targeted table in `target`. */
export const tableRemoveRow = (
  target: Editor | Transaction,
  opts?: TableAxisCommandOptions,
  index?: number
): boolean => runTableTx(target, (u) => deleteRowTx(u, opts, index));

/** Applies a column width or row height resize update to a table in `target`. */
export const tableResize = (
  target: Editor | Transaction,
  input: TableResize & { readonly at?: NodeKey | Span }
): boolean => runTableTx(target, (u) => resizeTableTx(u, input));

/** Sets a rectangular cell, row, column, or whole-table selection in `target`. */
export const tableSelect = (
  target: Editor | Transaction,
  options: TableSelectOptions
): boolean => runTableTx(target, (u) => selectTx(u, options));

/** Writes border styling onto targeted table cells in `target`. */
export const tableSetBorders = (
  target: Editor | Transaction,
  options: BorderOptions
): boolean =>
  runTableTx(target, ({ ed, tx }) => writeBordersTx(tx, ed, options));

/** Sets or clears background color on targeted table cells in `target`. */
export const tableSetCellBackground = (
  target: Editor | Transaction,
  options: Readonly<{ at?: NodeKey | Span; color: string | null }>
): boolean => runTableTx(target, (u) => setCellBackgroundTx(u, options));

/** Sets or clears vertical alignment on targeted table cells in `target`. */
export const tableSetCellVerticalAlign = (
  target: Editor | Transaction,
  options: Readonly<{
    at?: NodeKey | Span;
    verticalAlign: TableCellVerticalAlign | null;
  }>
): boolean => runTableTx(target, (u) => setCellVerticalAlignTx(u, options));

/** Updates table presentation properties (borderStyle, density, layout, striped, sticky) in `target`. */
export const tableSetStyle = (
  target: Editor | Transaction,
  options: TableSetStyleOptions
): boolean => runTableTx(target, (u) => setStyleTx(u, options));

/** Sorts sortable table rows by column index and direction in `target`. */
export const tableSortColumn = (
  target: Editor | Transaction,
  options: TableSortOptions
): boolean => runTableTx(target, (u) => sortColumnTx(u, options));

/** Splits a spanned table cell or subdivides a cell into `rows x columns` in `target`. */
export const tableSplit = (
  target: Editor | Transaction,
  opts?: Readonly<{
    at?: NodeKey | Span;
    colIndex?: number;
    columns?: number;
    rowIndex?: number;
    rows?: number;
  }>
): boolean => runTableTx(target, (u) => splitTx(u, opts));

/** Toggles visibility of a border edge or group on targeted table cells in `target`. */
export const tableToggleBorders = (
  target: Editor | Transaction,
  options: Readonly<{
    at?: NodeKey | Span;
    border: BorderDirection | 'none' | 'outer';
  }>
): boolean =>
  runTableTx(target, ({ ed, tx }) => toggleBordersTx(tx, ed, options));

/** Toggles header flag on targeted table row, column, or cell scope in `target`. */
export const tableToggleHeader = (
  target: Editor | Transaction,
  options?: HeaderOptions & { readonly header?: boolean }
): boolean => runTableTx(target, (u) => toggleHeaderTx(u, options));
