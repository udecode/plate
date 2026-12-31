import type * as React from 'react';

import type { TableElement, TableLockState, TableRowElement } from '../..';
import type { Editor, NodeKey } from '../../../../core';
import type {
  ResolvedTableLocation,
  TableControlsExtendPreview,
  TableControlsOptions,
  TableControlsPlaced,
  TableNodeKey,
  TableOverlayInitialPointer,
  TablePageSlice,
} from '../types';

export interface ActiveEdgeTarget {
  cell: HTMLTableCellElement;
  colAtStart: boolean;
  gripCol: number | null;
  gripRow: number | null;
  rowAtStart: boolean;
}

interface ColumnDragState {
  admitted: boolean;
  dragging: boolean;
  from: number;
  pointerId: number;
  startX: number;
  to: number;
}

interface ExtendDragState {
  axis: 'column' | 'row';
  delta: number;
  dragging: boolean;
  pointerId: number;
  rtl: boolean;
  startPos: number;
}

interface SurfaceMutableState {
  activeEdge: ActiveEdgeTarget | null;
  clearHeld: (() => void) | null;
  closeTimer: ReturnType<typeof setTimeout> | null;
  columnDrag: ColumnDragState | null;
  columnHandle: HTMLDivElement | null;
  columnInsert: HTMLButtonElement | null;
  columnResize: HTMLDivElement | null;
  dragIndicator: HTMLDivElement | null;
  extendDrag: ExtendDragState | null;
  focusWithin: boolean;
  held: boolean;
  hoverIndicator: HTMLDivElement | null;
  insertGap: {
    column: { before: boolean; colIndex: number } | null;
    row: { before: boolean; rowIndex: number } | null;
  };
  menuOpen: boolean;
  overlay: HTMLDivElement | null;
  placed: TableControlsPlaced | null;
  pointerInside: boolean;
  resizedRows: Set<HTMLTableRowElement>;
  resizing: boolean;
  rowHandleSlot: HTMLDivElement | null;
  rowInsert: HTMLButtonElement | null;
  rowResize: HTMLDivElement | null;
  suppressColumnClick: boolean;
  suppressExtendClick: boolean;
  table: HTMLTableElement | null;
  wrapper: HTMLDivElement | null;
}

export type SurfaceRefs = ReturnType<typeof createSurfaceRefs>;

export function createSurfaceRefs(
  table: HTMLTableElement | null,
  wrapper: HTMLDivElement | null
) {
  const bag: SurfaceMutableState = {
    activeEdge: null,
    clearHeld: null,
    closeTimer: null,
    columnDrag: null,
    columnHandle: null,
    columnInsert: null,
    columnResize: null,
    dragIndicator: null,
    extendDrag: null,
    focusWithin: false,
    held: false,
    hoverIndicator: null,
    insertGap: { column: null, row: null },
    menuOpen: false,
    overlay: null,
    placed: null,
    pointerInside: false,
    resizedRows: new Set(),
    resizing: false,
    rowHandleSlot: null,
    rowInsert: null,
    rowResize: null,
    suppressColumnClick: false,
    suppressExtendClick: false,
    table,
    wrapper,
  };
  function ref<K extends keyof SurfaceMutableState>(key: K) {
    return (node: SurfaceMutableState[K]) => {
      bag[key] = node;
    };
  }
  return {
    nodes: {
      columnHandle: ref('columnHandle'),
      columnInsert: ref('columnInsert'),
      columnResize: ref('columnResize'),
      dragIndicator: ref('dragIndicator'),
      hoverIndicator: ref('hoverIndicator'),
      overlay: ref('overlay'),
      rowHandleSlot: ref('rowHandleSlot'),
      rowInsert: ref('rowInsert'),
      rowResize: ref('rowResize'),
    },
    get: <K extends keyof SurfaceMutableState>(key: K) => bag[key],
    set<K extends keyof SurfaceMutableState>(
      key: K,
      value: SurfaceMutableState[K]
    ) {
      bag[key] = value;
    },
  };
}

export interface TableSurfaceContext {
  readonly activeColIndex: number;
  readonly activeRowElement: TableRowElement | null;
  readonly activeRowIndex: number;
  readonly activeRowKey: NodeKey | null;
  readonly authoredPreview: boolean;
  readonly baseColSizes: readonly number[];
  readonly columnCount: number;
  readonly columnMenuOpen: boolean;
  readonly columnsResizable: boolean;
  readonly controlColumnWidth: number;
  readonly custom?: TableControlsOptions;
  readonly deferColumnResize: boolean;
  readonly editor: Editor | null;
  readonly effectiveGridLocked: boolean;
  readonly element: TableElement | null;
  readonly enableSort: boolean;
  readonly extendPreview: TableControlsExtendPreview | null;
  readonly getTableLocation: () => ResolvedTableLocation | null;
  readonly handleMenuOpen: boolean;
  readonly hasMultiCellSelection: boolean;
  readonly hasMultiRowSelection: boolean;
  readonly hoveredRowKey: NodeKey | null;
  readonly initialHoveredRowKey: TableNodeKey | null;
  readonly initialPointer: TableOverlayInitialPointer | null;
  readonly isResizing: boolean;
  readonly lockState: TableLockState;
  readonly menuOpen: boolean;
  readonly pageSlices: readonly TablePageSlice[];
  readonly readOnly: boolean;
  readonly refs: SurfaceRefs;
  readonly refresh: () => void;
  readonly refreshTick: number;
  readonly rowCount: number;
  readonly rowMenuOpen: boolean;
  readonly rowsResizable: boolean;
  readonly selectedColumnIndex: number | null;
  readonly selectedRowKey: NodeKey | null;
  readonly selectedSingleFullRow: number;
  readonly setActiveColIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly setActiveRowIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly setColumnMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setExtendPreview: React.Dispatch<
    React.SetStateAction<TableControlsExtendPreview | null>
  >;
  readonly setHoveredRowKey: React.Dispatch<
    React.SetStateAction<NodeKey | null>
  >;
  readonly setIsResizing: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setMenuOpen: (open: boolean) => void;
  readonly setRefreshTick: React.Dispatch<React.SetStateAction<number>>;
  readonly setRowMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly suggesting: boolean;
  readonly tableEl: HTMLTableElement | null;
  readonly tableGridLocked: boolean;
  readonly wrapperEl: HTMLDivElement | null;
}
