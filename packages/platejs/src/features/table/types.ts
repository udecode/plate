import type { ElementNode, NodeKey, Span } from '../../core';

/** Inclusive row and column coordinate bounds within a table grid. */
export interface TableRect {
  readonly endCol: number;
  readonly endRow: number;
  readonly startCol: number;
  readonly startRow: number;
}

/** Target options for inserting, deleting, or selecting a table row or column. */
export interface TableAxisCommandOptions {
  readonly at?: NodeKey | Span;
  readonly before?: boolean;
  readonly index?: number;
  readonly [key: string]: unknown;
}

/** Configuration options for the table, row, and cell plugins. */
export interface TablePluginOptions {
  readonly allowCellSpanEditing?: boolean;
  readonly component?: unknown;
  readonly defaultTableWidth?: number;
  readonly expandOnPaste?: boolean;
  readonly minColumnWidth?: number;
  readonly [key: string]: unknown;
}

export const defaultTableOptions: TablePluginOptions = {
  defaultTableWidth: undefined,
  expandOnPaste: undefined,
  minColumnWidth: undefined,
};

/** Options for moving a table row or column to an adjacent or explicit index. */
export type TableMoveOptions = {
  readonly at?: NodeKey | Span;
  readonly from?: number;
  readonly to: number | 'next' | 'previous';
};

/** Options for sorting table rows by a column index and direction. */
export type TableSortOptions = {
  readonly at?: NodeKey | Span;
  readonly colIndex?: number;
  readonly direction?: TableSortDirection;
};

/** Target options for querying or toggling table header cells. */
export type HeaderOptions = {
  readonly at?: NodeKey | Span;
  readonly colIndex?: number;
  readonly rowIndex?: number;
  readonly scope?: 'cell' | 'column' | 'row';
};

/** Options for writing border styling onto targeted table cells. */
export type BorderOptions = Readonly<{
  at?: NodeKey | Span;
  border: TableBorderTarget;
  value: TableCellBorder;
}>;

/** Styling properties for one edge of a table cell border. */
export type TableCellBorder = Readonly<{
  color?: string;
  style?: string;
  width?: number;
}>;

/** Per-edge border definitions configured on a table cell. */
export type TableCellBorders = Readonly<{
  bottom?: TableCellBorder;
  left?: TableCellBorder;
  right?: TableCellBorder;
  top?: TableCellBorder;
}>;

/** Cardinal side of a table cell border. */
export type BorderDirection = 'bottom' | 'left' | 'right' | 'top';
/** Vertical content alignment inside a table cell. */
export type TableCellVerticalAlign = 'bottom' | 'middle' | 'top';
/** Overall border preset applied to a table element. */
export type TableBorderStyle = 'grid' | 'horizontal' | 'none';
/** Row padding density preset for a table element. */
export type TableDensity = 'comfortable' | 'compact';
/** Horizontal width layout mode for a table element. */
export type TableLayout = 'default' | 'full' | 'wide';
/** Sort order direction when sorting table rows by column. */
export type TableSortDirection = 'asc' | 'desc';
/** Text output format used when serializing a table. */
export type TableSerializeFormat = 'csv' | 'markdown' | 'tsv';
/** Border edge or group targeted by a table border toggle command. */
export type TableBorderTarget = BorderDirection | 'all' | 'outer';
/** Toggle state of a border across selected table cells. */
export type TableBorderState = boolean | 'mixed';

/** Resolved border states for every edge and group across a table selection. */
export type TableBorderStates = Readonly<
  Record<BorderDirection | 'none' | 'outer', TableBorderState>
>;

/** Fully resolved border style with color, style, and width populated. */
export type TableResolvedCellBorder = Readonly<Required<TableCellBorder>>;

/** Fully resolved cell border edges ready for rendering. */
export type TableResolvedCellBorders = Readonly<{
  bottom: TableResolvedCellBorder;
  left?: TableResolvedCellBorder;
  right: TableResolvedCellBorder;
  top?: TableResolvedCellBorder;
}>;

/** Element node representing a table container block with layout settings. */
export interface TableElement extends ElementNode {
  readonly borderStyle?: TableBorderStyle;
  readonly colSizes?: readonly number[];
  readonly columnWidths?: ReadonlyArray<number | null>;
  readonly density?: TableDensity;
  readonly layout?: TableLayout;
  readonly marginLeft?: number;
  readonly stickyColumn?: boolean;
  readonly stickyHeader?: boolean;
  readonly striped?: boolean;
  readonly type: 'table';
}

/** Element node representing a single row inside a table. */
export interface TableRowElement extends ElementNode {
  readonly height?: number;
  readonly size?: number;
  readonly type: 'tableRow' | 'tr';
}

/** Element node representing a data or header cell inside a table row. */
export interface TableCellElement extends ElementNode {
  readonly background?: string;
  readonly backgroundColor?: string;
  readonly borders?: TableCellBorders;
  readonly colSpan?: number;
  readonly header?: boolean;
  readonly rowSpan?: number;
  readonly type: 'tableCell' | 'td' | 'th';
  readonly verticalAlign?: TableCellVerticalAlign;
}

/** Minimum and maximum grid coordinates of a table cell selection. */
export type TableSelectionBounds = Readonly<{
  maxCol: number;
  maxRow: number;
  minCol: number;
  minRow: number;
}>;

/** Resolved multi-cell table selection with bounds, cells, and owning table. */
export type TableSelection = Readonly<{
  anchor: NodeKey;
  bounds: TableSelectionBounds;
  cells: ReadonlyArray<readonly [TableCellElement, NodeKey]>;
  focus: NodeKey;
  rectangular: boolean;
  root?: string;
  table: readonly [TableElement, NodeKey];
  tableKey: NodeKey;
}>;

/** Resolved grid position, span, borders, and dimensions for a table cell. */
export type TableCellInfo = Readonly<{
  borders: TableResolvedCellBorders;
  col: number;
  colSpan: number;
  entry: readonly [TableCellElement, NodeKey];
  root?: string;
  row: number;
  rowSpan: number;
  size: Readonly<{ minHeight?: number; width: number }>;
}>;

/** Granular lock flags governing which table mutations are blocked. */
export type TableLockState = Readonly<{
  borderBottomLocked: boolean;
  borderLeftLocked: boolean;
  borderNoneLocked: boolean;
  borderOuterLocked: boolean;
  borderRightLocked: boolean;
  borderTopLocked: boolean;
  cellFormatLocked: boolean;
  columnDeleteLocked: boolean;
  columnInsertAfterLocked: boolean;
  columnInsertBeforeLocked: boolean;
  columnInsertLocked: boolean;
  rowDeleteLocked: boolean;
  rowInsertAfterLocked: boolean;
  rowInsertBeforeLocked: boolean;
  selectionContentLocked: boolean;
  sortLocked: boolean;
  splitCellColumnsLocked: boolean;
  splitCellRowsLocked: boolean;
  tableContainsLocked: boolean;
  tableLocked: boolean;
  unmergeLocked: boolean;
}>;

/** Frozen TableLockState instance with all lock flags set to false. */
export const UNLOCKED_TABLE_LOCK_STATE: TableLockState = Object.freeze({
  borderBottomLocked: false,
  borderLeftLocked: false,
  borderNoneLocked: false,
  borderOuterLocked: false,
  borderRightLocked: false,
  borderTopLocked: false,
  cellFormatLocked: false,
  columnDeleteLocked: false,
  columnInsertAfterLocked: false,
  columnInsertBeforeLocked: false,
  columnInsertLocked: false,
  rowDeleteLocked: false,
  rowInsertAfterLocked: false,
  rowInsertBeforeLocked: false,
  selectionContentLocked: false,
  sortLocked: false,
  splitCellColumnsLocked: false,
  splitCellRowsLocked: false,
  tableContainsLocked: false,
  tableLocked: false,
  unmergeLocked: false,
});

/** Input specifying a table column width or row height resize target. */
export type TableResizeTarget =
  | Readonly<{
      colIndex: number;
      height?: never;
      rowIndex?: never;
      widths?: readonly number[];
    }>
  | Readonly<{
      colIndex?: never;
      height: number;
      rowIndex: number;
      widths?: never;
    }>;

/** Target column index and pixel width for a column resize step. */
export type TableColumnResize = Readonly<{
  colIndex: number;
  width: number;
}>;

/** Normalized column width or row height resize descriptor for a table. */
export type TableResize =
  | Readonly<{
      columns: readonly [TableColumnResize, ...TableColumnResize[]];
      height?: never;
      rowIndex?: never;
    }>
  | Readonly<{
      columns?: never;
      height: number;
      rowIndex: number;
    }>;
