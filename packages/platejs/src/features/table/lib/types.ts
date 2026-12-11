import type {
  ElementEntry,
  NamedRootKey,
  NodeKey,
  NodeSelection,
  NodeTarget,
} from '../../../core';
import type {
  TableCellElement,
  TableElement,
  TableRowElement,
} from './BaseTablePlugin';

/** Visual border styling for one side of a table cell. */
export type TableCellBorder = Readonly<{
  color?: string;
  style?: string;
  width?: number;
}>;

/** Per-edge border configuration stored on a table cell. */
export type TableCellBorders = Readonly<{
  /** Only the last row cells have a bottom border. */
  bottom?: TableCellBorder;
  left?: TableCellBorder;
  /** Only the last column cells have a right border. */
  right?: TableCellBorder;
  top?: TableCellBorder;
}>;

/** Physical edge direction of a cell border. */
export type BorderDirection = 'bottom' | 'left' | 'right' | 'top';

/** Vertical content alignment inside a table cell. */
export type TableCellVerticalAlign = 'bottom' | 'middle' | 'top';

/** Table-level border preset applied when a cell has no explicit edge override. */
export type TableBorderStyle = 'grid' | 'horizontal' | 'none';

/** Table-level cell padding density preset. */
export type TableDensity = 'comfortable' | 'compact';

/** Table-level horizontal layout width mode. */
export type TableLayout = 'default' | 'full' | 'wide';

/** Direction for sorting table body rows by a column. */
export type TableSortDirection = 'asc' | 'desc';

/** Text serialization format supported by `read.serialize`. */
export type TableSerializeFormat = 'csv' | 'markdown' | 'tsv';

/** Target pointing to a table, row, or cell node. */
export type TableNodeTarget = NodeTarget<
  TableElement | TableRowElement | TableCellElement
>;

/** Target pointing to a table cell node. */
export type TableCellTarget = NodeTarget<TableCellElement>;

/** Common target option accepted by table read and update methods. */
export type TableTargetOptions = {
  at?: NodeSelection | TableNodeTarget;
};

/** Options for checking or splitting table cells via `read.canSplit` and `update.split`. */
export type TableSplitOptions = TableTargetOptions & {
  columns?: number;
  rows?: number;
};

/** Options for reading cell metadata via `read.cell`. */
export type TableCellReadOptions = {
  at?: TableCellTarget;
};

/** Options for creating or inserting a table via `update.insert` / `update.upsert`. */
export type TableCreateOptions = {
  columns?: number;
  header?: boolean;
  rows?: number;
};

/** Options for inserting a row or column via `update.insertRow` / `update.insertColumn`. */
export type TableAxisInsertOptions = TableTargetOptions & {
  before?: boolean;
  header?: boolean;
  select?: boolean;
};

/** Options for duplicating a row or column via `update.duplicateRow` / `update.duplicateColumn`. */
export type TableAxisDuplicateOptions = TableTargetOptions & {
  select?: boolean;
};

/** Options for moving a logical row or column via `update.moveRow` / `update.moveColumn` and their `read.canMove*` checks. */
export type TableAxisMoveOptions = {
  at?: TableNodeTarget;
  from?: number;
  to: 'next' | 'previous' | number;
};

/** Options for reading header state via `read.header`. */
export type TableHeaderOptions =
  | (TableTargetOptions & {
      colIndex?: never;
      rowIndex?: never;
      scope: 'cell' | 'column' | 'row';
    })
  | {
      at?: TableNodeTarget;
      colIndex: number;
      rowIndex?: never;
      scope: 'column';
    }
  | {
      at?: TableNodeTarget;
      colIndex?: never;
      rowIndex: number;
      scope: 'row';
    };

/** Options for toggling or setting header cells via `update.toggleHeader`. */
export type TableToggleHeaderOptions = TableHeaderOptions & {
  header?: boolean;
};

/** Options for distributing table column widths via `update.distributeColumns`. */
export type TableDistributeColumnsOptions = {
  at?: TableNodeTarget;
  /** Target total width in pixels, or `null` / omitted to clear explicit widths to fluid equal columns. */
  width?: number | null;
};

/** Options for setting or clearing cell background color via `update.setCellBackground`. */
export type TableCellBackgroundOptions = TableTargetOptions & {
  color: string | null;
};

/** Options for setting or clearing vertical cell alignment via `update.setCellVerticalAlign`. */
export type TableCellVerticalAlignOptions = TableTargetOptions & {
  verticalAlign: TableCellVerticalAlign | null;
};

/** Options for updating table-level presentation properties via `update.setStyle`. */
export type TableStyleOptions = {
  at?: TableNodeTarget;
  borderStyle?: TableBorderStyle | null;
  density?: TableDensity | null;
  layout?: TableLayout | null;
  stickyColumn?: boolean;
  stickyHeader?: boolean;
  striped?: boolean;
};

/** Options for checking whether a table column can be sorted via `read.canSortColumn`. */
export type TableSortColumnTargetOptions = {
  at?: TableNodeTarget;
  colIndex?: number;
};

/** Options for sorting table body rows by a column via `update.sortColumn`. */
export type TableSortColumnOptions = TableSortColumnTargetOptions & {
  direction?: TableSortDirection;
};

/** Options for serializing a table or rectangular cell selection via `read.serialize`. */
export type TableSerializeOptions = TableTargetOptions & {
  format: TableSerializeFormat;
};

/** Target edge group for border mutations. */
export type TableBorderTarget = BorderDirection | 'all' | 'outer';

/** Options for setting or clearing cell borders via `update.setBorders`. */
export type TableSetBordersOptions = TableTargetOptions & {
  border: TableBorderTarget;
  value: TableCellBorder | null;
};

/** Options for toggling cell borders via `update.toggleBorders`. */
export type TableToggleBordersOptions = TableTargetOptions & {
  border: BorderDirection | 'none' | 'outer';
};

/** Inclusive 0-based grid rectangle bounds for a table selection. */
export type TableSelectionBounds = Readonly<{
  maxCol: number;
  maxRow: number;
  minCol: number;
  minRow: number;
}>;

/** Resolved table cell selection returned by `read.selection`. */
export type TableSelection = Readonly<{
  anchor: NodeKey;
  bounds: TableSelectionBounds;
  cells: ReadonlyArray<ElementEntry<TableCellElement>>;
  focus: NodeKey;
  rectangular: boolean;
  root?: NamedRootKey;
  table: ElementEntry<TableElement>;
  tableKey: NodeKey;
}>;

/** Fully defaulted border values returned by `read.cell`. */
export type TableResolvedCellBorder = Readonly<Required<TableCellBorder>>;

/** Fully resolved edge borders for a table cell. */
export type TableResolvedCellBorders = Readonly<{
  bottom: TableResolvedCellBorder;
  left?: TableResolvedCellBorder;
  right: TableResolvedCellBorder;
  top?: TableResolvedCellBorder;
}>;

/** Resolved geometry, span, and border metadata for a single table cell. */
export type TableCellInfo = Readonly<{
  borders: TableResolvedCellBorders;
  col: number;
  colSpan: number;
  entry: ElementEntry<TableCellElement>;
  root?: NamedRootKey;
  row: number;
  rowSpan: number;
  size: Readonly<{ minHeight: number; width: number }>;
}>;

/** Tri-state border visibility across a selection (`true`, `false`, or `'mixed'`). */
export type TableBorderState = boolean | 'mixed';

/** Map of border visibility states returned by `read.borders`. */
export type TableBorderStates = Readonly<
  Record<BorderDirection | 'none' | 'outer', TableBorderState>
>;

/** Options for reading per-command lock state via `read.lockState`. */
export type TableLockStateOptions = Readonly<{
  at?: TableNodeTarget | null;
}>;

/**
 * Per-command lock availability flags for a table and its current selection,
 * matching `BaseLockPlugin` and `BaseTablePlugin` write-target rules.
 */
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

/** The boundary being resized; row height and fluid column widths are measured by the host surface. */
export type TableResizeTarget =
  | {
      colIndex: number;
      height?: never;
      rowIndex?: never;
      widths?: readonly number[];
    }
  | { colIndex?: never; height: number; rowIndex: number; widths?: never };

/** Single column width entry in a table resize payload. */
export type TableColumnResize = Readonly<{
  colIndex: number;
  width: number;
}>;

/** Logical column or row resize payload committed through `update.resize`. */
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

/** Options for `update.resize`. */
export type TableResizeOptions = TableResize &
  Readonly<{ at?: TableNodeTarget }>;

/** Options for selecting a cell, row, column, table, or cell range via `update.select`. */
export type TableSelectOptions =
  | {
      anchor: TableCellTarget;
      at?: never;
      colIndex?: never;
      focus: TableCellTarget;
      rowIndex?: never;
      scope?: never;
    }
  | {
      anchor?: never;
      at?: TableNodeTarget;
      colIndex: number;
      focus?: never;
      rowIndex?: never;
      scope?: never;
    }
  | {
      anchor?: never;
      at?: TableNodeTarget;
      colIndex?: never;
      focus?: never;
      rowIndex: number;
      scope?: never;
    }
  | {
      anchor?: never;
      at?: TableNodeTarget;
      colIndex?: never;
      focus?: never;
      rowIndex?: never;
      scope: 'cell' | 'column' | 'row' | 'table';
    };
