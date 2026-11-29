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

export type TableCellBorder = Readonly<{
  color?: string;
  style?: string;
  width?: number;
}>;

export type TableCellBorders = Readonly<{
  /** Only the last row cells have a bottom border. */
  bottom?: TableCellBorder;
  left?: TableCellBorder;
  /** Only the last column cells have a right border. */
  right?: TableCellBorder;
  top?: TableCellBorder;
}>;

export type BorderDirection = 'bottom' | 'left' | 'right' | 'top';

export type TableNodeTarget = NodeTarget<
  TableElement | TableRowElement | TableCellElement
>;

export type TableCellTarget = NodeTarget<TableCellElement>;

export type TableTargetOptions = {
  at?: NodeSelection | TableNodeTarget;
};

export type TableCreateOptions = {
  columns?: number;
  header?: boolean;
  rows?: number;
};

export type TableAxisInsertOptions = TableTargetOptions & {
  before?: boolean;
  header?: boolean;
  select?: boolean;
};

export type TableSelectionBounds = Readonly<{
  maxCol: number;
  maxRow: number;
  minCol: number;
  minRow: number;
}>;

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

export type TableResolvedCellBorder = Readonly<Required<TableCellBorder>>;

export type TableResolvedCellBorders = Readonly<{
  bottom: TableResolvedCellBorder;
  left?: TableResolvedCellBorder;
  right: TableResolvedCellBorder;
  top?: TableResolvedCellBorder;
}>;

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

export type TableBorderState = boolean | 'mixed';

export type TableBorderStates = Readonly<
  Record<BorderDirection | 'none' | 'outer', TableBorderState>
>;

/** The boundary being resized; row height is measured by the host surface. */
export type TableResizeTarget =
  | { colIndex: number; height?: never; rowIndex?: never }
  | { colIndex?: never; height: number; rowIndex: number };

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

/** Options for moving a logical column via `update.moveColumn` or checking via `read.canMoveColumn`. */
export type TableMoveColumnOptions = {
  at?: TableNodeTarget;
  from?: number;
  to: 'next' | 'previous' | number;
};

export type TableBorderTarget = BorderDirection | 'all' | 'outer';
