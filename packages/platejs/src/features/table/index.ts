export { measureDomColumnWidths } from './measure';
export { TablePlugin, TablePlugin as BaseTablePlugin } from './plugin';
export { BaseTableCellPlugin, BaseTableRowPlugin } from './repair';
export {
  countTableLeadingHeaderRows,
  createEmptyCell,
  createEmptyRow,
  createTableNode,
  getColSpan,
  getRowSpan,
  TableMap,
} from './table-map';
export { TableTx, tableCommands } from './tx';
export {
  type BorderDirection,
  type TableAxisCommandOptions,
  type TableBorderState,
  type TableBorderStates,
  type TableBorderStyle,
  type TableBorderTarget,
  type TableCellBorder,
  type TableCellBorders,
  type TableCellElement,
  type TableCellInfo,
  type TableCellVerticalAlign,
  type TableColumnResize,
  type TableDensity,
  type TableElement,
  type TableLayout,
  type TableLockState,
  type TablePluginOptions,
  type TableRect,
  type TableResize,
  type TableResizeTarget,
  type TableResolvedCellBorder,
  type TableResolvedCellBorders,
  type TableRowElement,
  type TableSelection,
  type TableSelectionBounds,
  type TableSerializeFormat,
  type TableSortDirection,
  UNLOCKED_TABLE_LOCK_STATE,
} from './types';
