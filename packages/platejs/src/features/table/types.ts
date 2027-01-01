import type { ElementNode, NodeKey, Span } from '../../core';
import type {
  TableSelectionBounds,
  TableCellSlot,
} from '../../kernel/model/table';

/** Configuration options for the table, row, and cell plugins. */
export interface TablePluginOptions {
  readonly allowCellSpanEditing?: boolean;
  readonly component?: unknown;
  readonly defaultTableWidth?: number;
  readonly expandOnPaste?: boolean;
  readonly minColumnWidth?: number;
  readonly [key: string]: unknown;
}
/** The place that a table command works at. Without one, it works at the selection. */
export type TableTargetOptions = Readonly<{ at?: NodeKey | Span }>;
/** Options for sorting table rows by a column index and direction. */
export type TableSortOptions = TableTargetOptions &
  Readonly<{ colIndex?: number; direction?: TableSortDirection }>;
/** Target options for querying or toggling table header cells. */
export type HeaderOptions = TableTargetOptions &
  Readonly<{
    colIndex?: number;
    rowIndex?: number;
    scope?: 'cell' | 'column' | 'row';
  }>;
/** Styling properties for one edge of a table cell border. */
export type TableCellBorder = Readonly<{
  color?: string;
  style?: string;
  width?: number;
}>;
/** Per-edge border definitions configured on a table cell. */
export type TableCellBorders = Readonly<
  Partial<Record<BorderDirection, TableCellBorder>>
>;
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
export type TableResolvedCellBorders = Readonly<
  Record<'bottom' | 'right', TableResolvedCellBorder> &
    Partial<Record<'left' | 'top', TableResolvedCellBorder>>
>;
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
export type TableCellInfo = Omit<TableCellSlot, 'key'> &
  Readonly<{
    borders: TableResolvedCellBorders;
    entry: readonly [TableCellElement, NodeKey];
    root?: string;
    size: Readonly<{ minHeight?: number; width: number }>;
  }>;
/** Input specifying a table column width or row height resize target. */
export type TableResizeTarget =
  | Readonly<{ colIndex: number; rowIndex?: never; widths?: readonly number[] }>
  | Readonly<{ colIndex?: never; height: number; rowIndex: number }>;
/** Target column index and pixel width for a column resize step. */
export type TableColumnResize = Readonly<Record<'colIndex' | 'width', number>>;
/** Normalized column width or row height resize descriptor for a table. */
export type TableResize =
  | Readonly<{
      columns: readonly [TableColumnResize, ...TableColumnResize[]];
      rowIndex?: never;
    }>
  | Readonly<{ columns?: never; height: number; rowIndex: number }>;
