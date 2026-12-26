import {
  canUpdate,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  nodesInsert,
  type Path,
  pluginOptions,
  type Selection,
  type Transaction,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawSession,
  unwrapParentEditor,
} from '../../core/commit-pipeline';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';
import { readTableBorderStates } from './borders';
import { pasteCells } from './clipboard-paste';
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
import {
  deleteColumnTx,
  deleteRowTx,
  insertColumnTx,
  insertRowTx,
  type InsertTableInput,
  type InsertTableOptions,
  removeTx,
} from './update-axis';
import { clearCellsTx, mergeTx, splitTx } from './update-cells';
import type { TableUpdateCtx } from './update-context';
import {
  distributeColumnsTx,
  duplicateColumnTx,
  duplicateRowTx,
  insertTableTx,
  moveAxisTx,
  resizeTableTx,
  selectTx,
  setCellBackgroundTx,
  setCellVerticalAlignTx,
  setStyleTx,
  sortColumnTx,
  type TableSelectOptions,
  type TableSetStyleOptions,
  toggleBordersTx,
  toggleHeaderTx,
  writeBordersTx,
} from './update-style';

const TABLE_CONFIG_GETTERS =
  /*#__PURE__*/
  new WeakMap<object, () => TablePluginOptions | undefined>();

/** Registers a live table config getter for `editor` during plugin activation. */
export function registerTableConfigGetter(
  editor: Editor,
  getter: () => TablePluginOptions | undefined
): () => void {
  const session = getRawSession(editor);
  TABLE_CONFIG_GETTERS.set(session, getter);
  return () => {
    if (TABLE_CONFIG_GETTERS.get(session) === getter) {
      TABLE_CONFIG_GETTERS.delete(session);
    }
  };
}

/** Resolves effective table plugin options (including initialState overrides) for `editor`. */
export function resolveTableConfig(
  editor: Editor,
  override?: TablePluginOptions
): TablePluginOptions {
  const raw =
    override ??
    TABLE_CONFIG_GETTERS.get(getRawSession(editor))?.() ??
    pluginOptions<TablePluginOptions>(editor, 'table') ??
    defaultTableOptions;
  return raw.initialState
    ? { ...(raw.initialState as TablePluginOptions), ...raw }
    : raw;
}

export const resolveTableTxEditor = (tx: Transaction): Editor | undefined =>
  (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
  (getTxDraft(tx)?.params.editor as Editor | undefined);

function runTableTx(
  target: Editor | Transaction,
  op: (u: TableUpdateCtx) => boolean
): boolean {
  if (!('tx' in target)) {
    const ed = resolveTableTxEditor(target);
    return ed ? op({ config: resolveTableConfig(ed), ed, tx: target }) : false;
  }
  let result = false;
  const commit = target.tx((tx) => {
    result = op({ config: resolveTableConfig(target), ed: target, tx });
  });
  return commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
    ? false
    : result;
}

/** Reads resolved border visibility states across the targeted table selection in `editor`. */
export const tableBorders = (
  editor: Editor,
  options?: Readonly<{ at?: unknown }>
): TableBorderStates | null => readTableBorderStates(editor, options?.at);

/** Returns whether the targeted column in `editor` can be sorted. */
export const tableCanSortColumn = (
  editor: Editor,
  options: TableSortOptions
): boolean => {
  const view = tableSelectionAt(editor, options.at);
  return (
    !!view &&
    !!sortableRows(
      editor,
      view.table[0],
      view.table[1],
      view.root,
      options.colIndex
    )
  );
};

/** Returns whether the targeted table column can be moved in `editor`. */
export const tableCanMoveColumn = (
  editor: Editor,
  options: TableMoveOptions
): boolean =>
  !editor.state.readOnly &&
  canUpdate(editor, (tx) => tableMoveColumn(tx, options));

/** Returns whether the targeted table row can be moved in `editor`. */
export const tableCanMoveRow = (
  editor: Editor,
  options: TableMoveOptions
): boolean =>
  !editor.state.readOnly &&
  canUpdate(editor, (tx) => tableMoveRow(tx, options));

/** Returns whether the current multi-cell selection in `editor` can be merged. */
export const tableCanMerge = (editor: Editor): boolean => {
  if (editor.state.readOnly) return false;
  const sel = readTableSelectionInfo(editor);
  return !!sel?.rectangular && sel.cells.length > 1;
};

/** Returns whether the targeted table cell or selection in `editor` can be split. */
export const tableCanSplit = (
  editor: Editor,
  options?: Readonly<{ at?: unknown; columns?: number; rows?: number }>
): boolean =>
  !editor.state.readOnly &&
  resolveTableConfig(editor).allowCellSpanEditing !== false &&
  canSplitTableCells(editor, options);

/** Reads grid coordinates, spans, borders, and size info for a table cell in `editor`. */
export const tableCell = (
  editor: Editor,
  target?: unknown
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
  if (!target) return null;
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
  if (isTableGridLocked(table)) {
    throw new RangeError('Resolve the pending table change before resizing');
  }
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
    if (target.widths && !readStoredTableWidths(table)) {
      for (const [i, w] of widths.entries()) {
        if (i !== colIndex && i !== colIndex + 1) {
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
  options?: Readonly<{ at?: unknown }>
): TableLockState => computeTableLockState(editor, options);

/** Pastes tabular clipboard data into the active table selection in `editor`. */
export const tablePasteCells = (
  editor: Editor,
  input: Readonly<{ getData: (format: string) => string }>
): ReturnType<typeof pasteCells> => pasteCells(editor, input);

/** Serializes the targeted table or selected table cells in `editor` to `csv`, `tsv`, or `markdown`. */
export const tableSerialize = (
  editor: Editor,
  { at, format }: Readonly<{ at?: unknown; format: TableFormat }>
): string | null =>
  serializeTable(
    editor,
    tableSelectionAt(editor, at),
    format,
    Array.isArray(at) || typeof at === 'string' || isElementNode(at)
  );

/** Resolves the active or targeted multi-cell table selection in `editor`. */
export const tableSelection = (
  editor: Editor,
  options?: Readonly<{ at?: Selection | NodeKey | Path | ElementNode }>
): TableSelection | null => tableSelectionAt(editor, options?.at);

/** Clears the content of selected or targeted table cells in `target`. */
export const tableClearCells = (
  target: Editor | Transaction,
  options?: Readonly<{ at?: unknown }>
): boolean => runTableTx(target, (u) => clearCellsTx(u, options));

/** Distributes table columns to equal widths across `width` or clears explicit widths in `target`. */
export const tableDistributeColumns = (
  target: Editor | Transaction,
  options?: Readonly<{ at?: unknown; width?: number | null }>
): boolean => runTableTx(target, (u) => distributeColumnsTx(u, options));

/** Duplicates the targeted table column in `target`. */
export const tableDuplicateColumn = (
  target: Editor | Transaction,
  tablePathOrOptions?: Path | TableAxisCommandOptions
): boolean =>
  runTableTx(target, (u) => duplicateColumnTx(u, tablePathOrOptions));

/** Duplicates the targeted table row in `target`. */
export const tableDuplicateRow = (
  target: Editor | Transaction,
  tablePathOrOptions?: Path | TableAxisCommandOptions
): boolean => runTableTx(target, (u) => duplicateRowTx(u, tablePathOrOptions));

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

/** Inserts a new table block at top-level child `index` with `rows` by `cols` dimensions in `target`. */
export const tableInsertTable = (
  target: Editor | Transaction,
  index: number,
  rows = 2,
  cols = 2
): boolean => {
  if (!Number.isSafeInteger(index) || index < 0) return false;
  if (!('tx' in target)) {
    const types = resolveSchemaTableTypes(
      target.schema ?? resolveTableTxEditor(target)?.state?.schema
    );
    nodesInsert(target, [createTableNode(rows, cols, types)], { at: [index] });
    return true;
  }
  const types = resolveSchemaTableTypes(target.state?.schema);
  return (
    target.tx((tx) =>
      nodesInsert(tx, [createTableNode(rows, cols, types)], { at: [index] })
    ) !== null
  );
};

/** Inserts a column into the targeted table in `target`. */
export const tableInsertColumn = (
  target: Editor | Transaction,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean =>
  runTableTx(target, (u) => insertColumnTx(u, tablePathOrOptions, index));

/** Inserts a row into the targeted table in `target`. */
export const tableInsertRow = (
  target: Editor | Transaction,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean =>
  runTableTx(target, (u) => insertRowTx(u, tablePathOrOptions, index));

/** Merges the selected or targeted rectangular range of table cells in `target`. */
export const tableMerge = (
  target: Editor | Transaction,
  tablePathOrOptions?: Path | Readonly<Record<string, unknown>>,
  startRow?: number,
  startCol?: number,
  endRow?: number,
  endCol?: number
): boolean =>
  runTableTx(target, (u) =>
    mergeTx(u, tablePathOrOptions, startRow, startCol, endRow, endCol)
  );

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
  options?: Path | Readonly<{ at?: ElementNode | Path }>
): boolean => runTableTx(target, (u) => removeTx(u, options));

/** Removes a column from the targeted table in `target`. */
export const tableRemoveColumn = (
  target: Editor | Transaction,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean =>
  runTableTx(target, (u) => deleteColumnTx(u, tablePathOrOptions, index));

/** Removes a row from the targeted table in `target`. */
export const tableRemoveRow = (
  target: Editor | Transaction,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean =>
  runTableTx(target, (u) => deleteRowTx(u, tablePathOrOptions, index));

/** Applies a column width or row height resize update to a table in `target`. */
export const tableResize = (
  target: Editor | Transaction,
  input: TableResize & { readonly at?: unknown }
): boolean => runTableTx(target, (u) => resizeTableTx(u, input));

/** Sets a rectangular cell, row, column, or whole-table selection in `target`. */
export const tableSelect = (
  target: Editor | Transaction,
  options: TableSelectOptions
): boolean => {
  if (
    'state' in target &&
    unwrapParentEditor(target) !== target &&
    target.state.readOnly
  ) {
    throw new Error('Cannot update a read-only editor view.');
  }
  return runTableTx(target, (u) => selectTx(u, options));
};

/** Writes border styling onto targeted table cells in `target`. */
export const tableSetBorders = (
  target: Editor | Transaction,
  options: BorderOptions
): boolean => runTableTx(target, (u) => writeBordersTx(u, options, false));

/** Sets or clears background color on targeted table cells in `target`. */
export const tableSetCellBackground = (
  target: Editor | Transaction,
  options: Readonly<{ at?: unknown; color: string | null }>
): boolean => runTableTx(target, (u) => setCellBackgroundTx(u, options));

/** Sets or clears vertical alignment on targeted table cells in `target`. */
export const tableSetCellVerticalAlign = (
  target: Editor | Transaction,
  options: Readonly<{
    at?: unknown;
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

/** Splits a spanned table cell or subdivides a single cell in `target`. */
export const tableSplit = (
  target: Editor | Transaction,
  tablePathOrOptions?: Path | Readonly<Record<string, unknown>>,
  explicitRowIndex?: number,
  explicitCellIndex?: number
): boolean =>
  runTableTx(target, (u) =>
    splitTx(u, tablePathOrOptions, explicitRowIndex, explicitCellIndex)
  );

/** Toggles visibility of a border edge or group on targeted table cells in `target`. */
export const tableToggleBorders = (
  target: Editor | Transaction,
  options: Readonly<{
    at?: unknown;
    border: BorderDirection | 'none' | 'outer';
  }>
): boolean => runTableTx(target, (u) => toggleBordersTx(u, options));

/** Toggles header flag on targeted table row, column, or cell scope in `target`. */
export const tableToggleHeader = (
  target: Editor | Transaction,
  options?: HeaderOptions & { readonly header?: boolean }
): boolean => runTableTx(target, (u) => toggleHeaderTx(u, options));
