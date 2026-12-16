import type * as React from 'react';
import { useCallback, useMemo, useState } from 'react';

import type { Editor, NodeKey, Path } from '../../../core';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
  type TableElement,
  type TableLockState,
  type TableResize,
  type TableRowElement,
  type TableSortDirection,
  UNLOCKED_TABLE_LOCK_STATE,
} from '../../../features/table';
import { toReactPlugin, useEditorSelector } from '../../react';

export const TablePlugin = toReactPlugin(BaseTablePlugin);
export const TableRowPlugin = toReactPlugin(BaseTableRowPlugin);
export const TableCellPlugin = toReactPlugin(BaseTableCellPlugin);

type TableNodeKey = NodeKey | string;

export type TableOverlayInitialPointer = Readonly<{
  buttons: number;
  clientX: number;
  clientY: number;
  pointerType: string;
  target: Element;
}>;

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

export type TableOverlayDomTarget = Readonly<{
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

export type TableActiveOverlayState = Readonly<{
  active: TableOverlayTarget | null;
  authoredPreview: boolean;
  selectedCellCount: number;
  selectedTableKey: NodeKey | null;
  separateSelectedToolbar: TableOverlayDomTarget | null;
  setBusy: (busy: boolean) => void;
}>;

export type TablePageSlice = Readonly<{
  height: number;
  id: string;
  top: number;
}>;

export type TableControlsExtendPreview = Readonly<{
  axis: 'column' | 'row';
  delta: number;
}>;

export type TableControlsPlaced = Readonly<{
  colIndex: number;
  columnX: number;
  gripCol: number;
  gripRow: number;
  rowIndex: number;
}>;

export type TableControlsAxisAnchor = Readonly<{
  colOffset: number;
  key: NodeKey;
}>;

export type TableControlsColumnClickEvent = Readonly<{
  anchor: TableControlsAxisAnchor | null;
  cellPaths: Path[];
  colIndex: number;
  deleteTarget: Path | null;
  insertAfter: Path | null;
  insertBefore: Path | null;
  rtl: boolean;
  setMenuOpen: (open: boolean) => void;
}>;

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
  getColumnCellPaths: (colIndex: number) => Path[];
  getColumnDeleteTarget: (colIndex: number) => Path | null;
  getColumnInsertTarget: (colIndex: number, before: boolean) => Path | null;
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

export type TableToolbarDismissalState = Readonly<{
  dismiss: () => void;
  dismissed: boolean;
  isInsideTarget: (target: Element) => boolean;
}>;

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

export type TableFloatingToolbarResult = Readonly<{
  isOpen: boolean;
  showContent: boolean;
  singleCell: boolean;
}>;

export type TableToolbarStateOptions = Readonly<{
  singleCell?: boolean;
  tableNodeKey?: TableNodeKey;
}>;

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

export type TableSplitCellOptions = Readonly<{
  columnsLocked?: boolean;
  max?: number;
  onSplit?: () => void;
  rowsLocked?: boolean;
}>;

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

export function bindPassiveTableElement(el: HTMLElement | null): () => void;
export function bindPassiveTableElement(
  editor: Editor,
  element: TableElement,
  tableEl: HTMLTableElement | null
): void;
export function bindPassiveTableElement(
  _editorOrEl: Editor | HTMLElement | null,
  _element?: TableElement,
  _tableEl?: HTMLTableElement | null
): (() => void) | void {
  if (_element === undefined) {
    return () => {};
  }
}

export function schedulePassiveTableSync(
  _target: Editor | HTMLElement | null
): void {}

export function useHasTables(): boolean {
  return useEditorSelector((ed) =>
    ed.read
      .children()
      .some(
        (n) =>
          typeof n === 'object' &&
          n !== null &&
          'type' in n &&
          n.type === 'table'
      )
  );
}

export function useTableActiveOverlay(): TableActiveOverlayState {
  const [, setBusyState] = useState(false);
  const setBusy = useCallback((busy: boolean) => {
    setBusyState(busy);
  }, []);
  return {
    active: null,
    authoredPreview: false,
    selectedCellCount: 0,
    selectedTableKey: null,
    separateSelectedToolbar: null,
    setBusy,
  };
}

export function useTableToolbarDismissal(
  _tableNodeKey: TableNodeKey
): TableToolbarDismissalState {
  const [dismissed, setDismissed] = useState(false);
  return {
    dismiss: () => setDismissed(true),
    dismissed,
    isInsideTarget: () => false,
  };
}

export function useTableFloatingToolbar(
  options: TableFloatingToolbarOptions
): TableFloatingToolbarResult {
  const { selected, selectedCellCount } = options;
  return useMemo(() => {
    const open = Boolean(selected || (selectedCellCount ?? 0) > 0);
    return {
      isOpen: open,
      showContent: open,
      singleCell: (selectedCellCount ?? 1) <= 1,
    };
  }, [selected, selectedCellCount]);
}

export function useTableSplitCell(
  options: TableSplitCellOptions = {}
): TableSplitCellResult {
  const {
    columnsLocked = false,
    max = 10,
    onSplit,
    rowsLocked = false,
  } = options;
  const [rows, setRows] = useState(columnsLocked && !rowsLocked ? 2 : 1);
  const [columns, setColumns] = useState(columnsLocked ? 1 : 2);
  const effectiveRows = rowsLocked ? 1 : rows;
  const effectiveColumns = columnsLocked ? 1 : columns;

  const applySplit = useCallback(
    (nextRows = effectiveRows, nextColumns = effectiveColumns): boolean => {
      if (nextRows <= 1 && nextColumns <= 1) return false;
      if (rowsLocked && nextRows > 1) return false;
      if (columnsLocked && nextColumns > 1) return false;
      onSplit?.();
      return true;
    },
    [columnsLocked, effectiveColumns, effectiveRows, onSplit, rowsLocked]
  );

  return {
    applySplit,
    canApply: effectiveRows > 1 || effectiveColumns > 1,
    canDecreaseColumns: !columnsLocked && effectiveColumns > 1,
    canDecreaseRows: !rowsLocked && effectiveRows > 1,
    canIncreaseColumns: !columnsLocked && effectiveColumns < max,
    canIncreaseRows: !rowsLocked && effectiveRows < max,
    columns: effectiveColumns,
    decreaseColumns: () => setColumns((v) => Math.max(1, v - 1)),
    decreaseRows: () => setRows((v) => Math.max(1, v - 1)),
    increaseColumns: () => setColumns((v) => Math.min(max, v + 1)),
    increaseRows: () => setRows((v) => Math.min(max, v + 1)),
    max,
    rows: effectiveRows,
  };
}

const NOOP = () => {};

const EMPTY_COLUMN_ACTIONS: TableColumnMenuActions = Object.freeze({
  clearContents: NOOP,
  deleteColumn: NOOP,
  distributeColumns: NOOP,
  duplicate: NOOP,
  insertAfter: NOOP,
  insertBefore: NOOP,
  move: NOOP,
  select: NOOP,
  setBackground: NOOP,
  sort: NOOP,
  toggleHeader: NOOP,
});

const EMPTY_ROW_ACTIONS: TableRowMenuActions = Object.freeze({
  clearContents: NOOP,
  deleteRow: NOOP,
  duplicate: NOOP,
  insertAfter: NOOP,
  insertBefore: NOOP,
  move: NOOP,
  select: NOOP,
  setBackground: NOOP,
  toggleHeader: NOOP,
  toggleRepeatHeader: NOOP,
});

export function useTableSurface(
  _options?: TableSurfaceOptions
): TableSurfaceResult {
  return useMemo(() => {
    const controls: TableControlsResult = {
      authoredPreview: false,
      columnCount: 0,
      columnHandleContainerProps: {},
      columnHandleProps: {},
      columnResizeProps: { 'data-table-resize-handle': 'column-end' },
      columnsResizable: false,
      dragIndicatorProps: {},
      extendAxis: () => false,
      extendPreview: null,
      getAxisAnchor: () => null,
      getColumnCellPaths: () => [],
      getColumnDeleteTarget: () => null,
      getColumnInsertTarget: () => null,
      getExtendBarProps: (axis) => ({ 'data-table-extend-bar': axis }),
      getInsertButtonProps: (axis) => ({ 'data-table-insert-line': axis }),
      getPlaced: () => null,
      gridLocked: false,
      hasMultiRowSelection: false,
      hoverIndicatorProps: {},
      overlayProps: {},
      refresh: NOOP,
      resolveAxisIndex: () => null,
      rowCount: 0,
      rowResizeProps: { 'data-table-resize-handle': 'row-end' },
      rowsResizable: false,
      setMenuOpen: NOOP,
      suggesting: false,
      wrapperProps: {},
    };

    return {
      activeRowElement: null,
      activeRowKey: null,
      closeColumnMenu: NOOP,
      closeRowMenu: NOOP,
      columnActions: EMPTY_COLUMN_ACTIONS,
      columnMenu: null,
      controls,
      forceRowHandleVisible: false,
      handleMenuOpen: false,
      isResizing: false,
      lockState: UNLOCKED_TABLE_LOCK_STATE,
      openRowMenu: NOOP,
      pageSlices: [],
      rowActions: EMPTY_ROW_ACTIONS,
      rowHandleSlotProps: { 'data-table-row-handle-slot': 'true' },
      rowMenu: null,
      rowSelected: false,
    };
  }, []);
}

export function useTableToolbarState(
  _options: TableToolbarStateOptions = {}
): TableToolbarState {
  const [copied, setCopied] = useState<'csv' | 'markdown' | null>(null);
  return {
    authoredPreview: false,
    canAlignCell: true,
    canDeleteCol: true,
    canDeleteRow: true,
    canDeleteTable: true,
    canFormatCell: true,
    canInsertColAfter: true,
    canInsertColBefore: true,
    canInsertRowAfter: true,
    canInsertRowBefore: true,
    canMerge: false,
    canMutateTable: false,
    canSort: false,
    canSplitCell: false,
    canSplitColumns: false,
    canSplitRows: false,
    canStyleTable: false,
    canUnmerge: false,
    copied,
    copy: (format) => {
      setCopied(format);
    },
    element: null,
    gridLocked: false,
    installed: true,
    isDisabled: false,
    lockState: UNLOCKED_TABLE_LOCK_STATE,
    readOnly: false,
    refreshRtl: NOOP,
    rtl: false,
    runSingleCellAction: (fn) => {
      fn();
    },
    tableSelected: false,
  };
}

export type { TableResize };
