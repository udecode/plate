import type * as React from 'react';

import type { NodeKey } from '../../../core';
import type {
  TableCellElement,
  TableElement,
  TableLockState,
  TableResize,
  TableRowElement,
  TableSortDirection,
} from '../../../features/table';

export type TableNodeKey = NodeKey | string;

/** Pointer coordinates and target captured when entering a table overlay. */
export type TableOverlayInitialPointer = Readonly<{
  buttons: number;
  clientX: number;
  clientY: number;
  pointerType: string;
  target: Element;
}>;

/** Active table element, DOM nodes, and hover metadata for table overlays. */
export type TableOverlayTarget = Readonly<{
  colIndex?: number;
  element: TableElement;
  initialHoveredRowKey: NodeKey | null;
  initialPointer: TableOverlayInitialPointer | null;
  rowIndex?: number;
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

/** DOM table and wrapper references identifying a rendered table node. */
export type TableOverlayDomTarget = Readonly<{
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

/** State describing the hovered or selected table overlay and busy lock. */
export type TableActiveOverlayState = Readonly<{
  active: TableOverlayTarget | null;
  authoredPreview: boolean;
  selectedCellCount: number;
  selectedTableKey: NodeKey | null;
  separateSelectedToolbar: TableOverlayDomTarget | null;
  setBusy: (busy: boolean) => void;
}>;

/** Vertical page slice bounds used to position controls on split paged tables. */
export type TablePageSlice = Readonly<{
  height: number;
  id: string;
  top: number;
}>;

/** Preview axis and delta shown while dragging to add rows or columns. */
export type TableControlsExtendPreview = Readonly<{
  axis: 'column' | 'row';
  delta: number;
}>;

/** Resolved column, row, and grip coordinates for placed table handles. */
export type TableControlsPlaced = Readonly<{
  colIndex: number;
  columnX: number;
  gripCol: number;
  gripRow: number;
  rowIndex: number;
}>;

/** Anchor cell key and column offset for a table column or row menu. */
export type TableControlsAxisAnchor = Readonly<{
  colOffset: number;
  key: NodeKey;
}>;

/** Event payload emitted when a table column handle is clicked. */
export type TableControlsColumnClickEvent = Readonly<{
  anchor: TableControlsAxisAnchor | null;
  cellKeys: NodeKey[];
  colIndex: number;
  deleteTarget: NodeKey | null;
  insertAfter: NodeKey | null;
  insertBefore: NodeKey | null;
  rtl: boolean;
  setMenuOpen: (open: boolean) => void;
}>;

/** Props, drag indicators, and resize handles returned by table surface controls. */
export type TableControlsResult = Readonly<{
  authoredPreview: boolean;
  columnCount: number;
  columnHandleContainerProps: React.ComponentPropsWithRef<'div'>;
  columnHandleProps: React.ButtonHTMLAttributes<HTMLButtonElement>;
  columnResizeProps: React.ComponentPropsWithRef<'div'> & {
    'data-table-resize-handle': 'column-end';
  };
  columnsResizable: boolean;
  dragIndicatorProps: React.ComponentPropsWithRef<'div'>;
  extendAxis: (axis: 'column' | 'row', delta?: number) => boolean;
  extendPreview: TableControlsExtendPreview | null;
  getAxisAnchor: (
    axis: 'column' | 'row',
    index: number
  ) => TableControlsAxisAnchor | null;
  getColumnCellKeys: (colIndex: number) => NodeKey[];
  getColumnDeleteTarget: (colIndex: number) => NodeKey | null;
  getColumnInsertTarget: (colIndex: number, before: boolean) => NodeKey | null;
  getExtendBarProps: (
    axis: 'column' | 'row'
  ) => React.ButtonHTMLAttributes<HTMLButtonElement> & {
    'data-table-extend-bar': 'column' | 'row';
  };
  getInsertButtonProps: (
    axis: 'column' | 'row'
  ) => React.ComponentPropsWithRef<'button'> & {
    'data-table-insert-line': 'column' | 'row';
  };
  getPlaced: () => TableControlsPlaced | null;
  gridLocked: boolean;
  hasMultiRowSelection: boolean;
  hoverIndicatorProps: React.ComponentPropsWithRef<'div'>;
  overlayProps: React.ComponentPropsWithRef<'div'>;
  refresh: () => void;
  resolveAxisIndex: (
    axis: 'column' | 'row',
    anchor: TableControlsAxisAnchor | null,
    fallback: number
  ) => number | null;
  rowCount: number;
  rowResizeProps: React.ComponentPropsWithRef<'div'> & {
    'data-table-resize-handle': 'row-end';
  };
  rowsResizable: boolean;
  setMenuOpen: (open: boolean) => void;
  suggesting: boolean;
  wrapperProps: React.HTMLAttributes<HTMLDivElement>;
}>;

/** Enabled capabilities and anchor state for the active table column menu. */
export type TableColumnMenuState = Readonly<{
  anchor: TableControlsAxisAnchor | null;
  canClear: boolean;
  canColor: boolean;
  canDelete: boolean;
  canDistribute: boolean;
  canDuplicate: boolean;
  canHeader: boolean;
  canInsertAfter: boolean;
  canInsertBefore: boolean;
  canSort: boolean;
  colIndex: number;
  isHeader: boolean;
  next: boolean;
  previous: boolean;
  rtl: boolean;
}>;

/** Enabled capabilities and header flags for the active table row menu. */
export type TableRowMenuState = Readonly<{
  canClear: boolean;
  canColor: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  canHeader: boolean;
  canInsert: boolean;
  canPinHeader: boolean;
  isHeader: boolean;
  isHeaderPinned: boolean;
  next: boolean;
  previous: boolean;
  rtl: boolean;
}>;

/** Command handlers for modifying, moving, or styling a table column. */
export type TableColumnMenuActions = Readonly<{
  clearContents: () => void;
  deleteColumn: () => void;
  distributeColumns: () => void;
  duplicate: () => void;
  insertAfter: () => void;
  insertBefore: () => void;
  move: (direction: 'next' | 'previous') => void;
  select: () => void;
  setBackground: (color: string | null) => void;
  sort: (direction: TableSortDirection) => void;
  toggleHeader: () => void;
}>;

/** Command handlers for modifying, moving, or styling a table row. */
export type TableRowMenuActions = Readonly<{
  clearContents: () => void;
  deleteRow: () => void;
  duplicate: () => void;
  insertAfter: () => void;
  insertBefore: () => void;
  move: (direction: 'next' | 'previous', announce?: string) => void;
  select: () => void;
  setBackground: (color: string | null) => void;
  toggleHeader: () => void;
  toggleRepeatHeader: () => void;
}>;

/** Options configuring table overlay controls, sorting, and DOM references. */
export type TableSurfaceOptions = Readonly<{
  controlColumnWidth?: number;
  element: TableElement;
  enableSort?: boolean;
  initialHoveredRowKey?: TableNodeKey | null;
  initialPointer?: TableOverlayInitialPointer | null;
  isTableSelected: boolean;
  onBusyChange?: (busy: boolean) => void;
  tableEl: HTMLTableElement;
  tableNodeKey: TableNodeKey;
  wrapperEl: HTMLDivElement;
}>;

/** Row and column menus, actions, and handle state returned by useTableSurface. */
export type TableSurfaceResult = Readonly<{
  activeRowElement: TableRowElement | null;
  activeRowKey: NodeKey | null;
  closeColumnMenu: () => void;
  closeRowMenu: () => void;
  columnActions: TableColumnMenuActions;
  columnMenu: TableColumnMenuState | null;
  controls: TableControlsResult;
  forceRowHandleVisible: boolean;
  handleMenuOpen: boolean;
  isResizing: boolean;
  lockState: TableLockState;
  openRowMenu: (target: HTMLElement) => void;
  pageSlices: readonly TablePageSlice[];
  rowActions: TableRowMenuActions;
  rowHandleSlotProps: React.ComponentPropsWithRef<'div'> & {
    'data-table-row-handle-slot': 'true';
  };
  rowMenu: TableRowMenuState | null;
  rowSelected: boolean;
}>;

/** Dismissal flag and target-containment check for a table toolbar. */
export type TableToolbarDismissalState = Readonly<{
  dismiss: () => void;
  dismissed: boolean;
  isInsideTarget: (target: Element) => boolean;
}>;

/** Options controlling open state and refs for a table floating toolbar. */
export type TableFloatingToolbarOptions = Readonly<{
  barRef?: React.RefObject<HTMLDivElement | null>;
  handleMenuOpen?: boolean;
  hasToolbarAccess?: boolean;
  ownedOverlayOpen?: boolean;
  selected?: boolean;
  selectedCellCount?: number;
  tableNodeKey: TableNodeKey;
  readonly [key: string]: unknown;
}>;

/** Visibility flags returned by the table floating toolbar hook. */
export type TableFloatingToolbarResult = Readonly<{
  isOpen: boolean;
  showContent: boolean;
  singleCell: boolean;
}>;

/** Options scoping table toolbar capability checks to a table or cell mode. */
export type TableToolbarStateOptions = Readonly<{
  singleCell?: boolean;
  tableNodeKey?: TableNodeKey;
}>;

/** Read-only capability flags and state powering table toolbar controls. */
export type TableToolbarState = Readonly<{
  authoredPreview: boolean;
  canAlignCell: boolean;
  canDeleteCol: boolean;
  canDeleteRow: boolean;
  canDeleteTable: boolean;
  canFormatCell: boolean;
  canInsertColAfter: boolean;
  canInsertColBefore: boolean;
  canInsertRowAfter: boolean;
  canInsertRowBefore: boolean;
  canMerge: boolean;
  canMutateTable: boolean;
  canSort: boolean;
  canSplitCell: boolean;
  canSplitColumns: boolean;
  canSplitRows: boolean;
  canStyleTable: boolean;
  canUnmerge: boolean;
  copied: 'csv' | 'markdown' | null;
  copy: (format: 'csv' | 'markdown') => void;
  element: TableElement | null;
  gridLocked: boolean;
  installed: boolean;
  isDisabled: boolean;
  lockState: TableLockState;
  readOnly: boolean;
  refreshRtl: () => void;
  rtl: boolean;
  runSingleCellAction: (action: () => void) => void;
  tableSelected: boolean;
}>;

/** Bounds and axis locks configuring the table split-cell controls. */
export type TableSplitCellOptions = Readonly<{
  columnsLocked?: boolean;
  max?: number;
  onSplit?: () => void;
  rowsLocked?: boolean;
}>;

/** Row/column counters and apply handlers returned by useTableSplitCell. */
export type TableSplitCellResult = Readonly<{
  applySplit: (rows?: number, columns?: number) => boolean;
  canApply: boolean;
  canDecreaseColumns: boolean;
  canDecreaseRows: boolean;
  canIncreaseColumns: boolean;
  canIncreaseRows: boolean;
  columns: number;
  decreaseColumns: () => void;
  decreaseRows: () => void;
  increaseColumns: () => void;
  increaseRows: () => void;
  max: number;
  rows: number;
}>;

export interface ResolvedTableLocation {
  readonly cellElement: TableCellElement | null;
  readonly cellKey: NodeKey | null;
  readonly colIndex: number;
  readonly element: TableElement;
  readonly root?: string;
  readonly rowIndex: number;
  readonly tableKey: NodeKey;
}

export type ResizeHandle =
  | { colIndex: number; rowIndex?: never }
  | { rowIndex: number; colIndex?: never };

export type TableResizeOptions = {
  containerRef?: React.RefObject<HTMLElement | null>;
  element: TableElement;
  tableRef: React.RefObject<HTMLTableElement | null>;
  onResize: (resize: TableResize) => void;
  onResizeEnd: () => void;
};

export type TableControlsOptions = TableResizeOptions & {
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  controlColumnWidth?: number;
  deferColumnResize?: boolean;
  isAxisLocked?: (axis: 'row' | 'column', index: number) => boolean;
  onColumnHandleClick?: (event: TableControlsColumnClickEvent) => void;
};
