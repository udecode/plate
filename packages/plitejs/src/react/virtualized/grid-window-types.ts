import type React from 'react';

import type { NodeKey, Path } from '../..';
import type { AnyEditor } from '../../interfaces/editor';
import type {
  GridCellCoord,
  GridCellSpan,
  GridMissingRange,
  GridTrackInput,
  GridWindowMap,
  GridWindowSnapshot,
} from '../../layout/grid-window-map';
import type { GridViewportJumpEvent } from '../editable/viewport-a11y.internal';

/** Configuration options for `useGridWindow`. */
export type UseGridWindowOptions = Readonly<{
  activeCell?: GridCellCoord | null;
  /**
   * Optional formatter for polite screen-reader announcements on discontinuous
   * 2D viewport jumps (spoken via `EditorAnnouncementLiveRegion` when `editor`
   * is attached). Silent when omitted; return `null` to suppress a specific jump.
   */
  announceViewportJump?: (event: GridViewportJumpEvent) => string | null;
  /** Total logical column count, including any header columns. */
  colCount?: number;
  colOverscan?: number;
  cols?: readonly GridTrackInput[];
  /** Optional horizontal scroll element when columns scroll independently from vertical scroll. */
  colScrollElement?: HTMLElement | null;
  defaultColWidth?: number;
  defaultRowHeight?: number;
  /** Optional editor + grid element path for selection retention, nested `DOMCoverage`, and `PaginationSurface` bridging. */
  editor?: AnyEditor | null;
  enabled?: boolean;
  gridPath?: Path | null;
  onActiveCellChange?: (cell: GridCellCoord | null) => void;
  onWindowChange?: (snapshot: GridWindowSnapshot) => void;
  pinnedCols?: number;
  pinnedRows?: number;
  /** Maximum total cells expanded synchronously during print (`beforeprint`/`matchMedia('print')`). Default: `5_000`. */
  printCellBudget?: number;
  retainedCells?: readonly GridCellCoord[];
  /** Total logical row count, including any header rows. */
  rowCount?: number;
  rowOverscan?: number;
  rows?: readonly GridTrackInput[];
  /** Optional vertical scroll element; falls back to `scrollElement`. */
  rowScrollElement?: HTMLElement | null;
  /** Shared scroll element for both axes when `rowScrollElement`/`colScrollElement` are omitted. */
  scrollElement?: HTMLElement | null;
  spans?: readonly GridCellSpan[];
  tableRef?: React.RefObject<HTMLElement | null>;
}>;

/** DOM attributes returned by `useGridWindow().getGridProps()` for the `<table>` or `[role="grid"]` host. */
export type GridContainerDOMProps = Readonly<{
  'aria-colcount': number;
  'aria-rowcount': number;
  'data-editor-grid-virtualized': 'true';
}>;

/** DOM attributes returned by `useGridWindow().getRowProps(row)` for a `<tr>` or `[role="row"]`. */
export type GridRowDOMProps = Readonly<{
  'aria-rowindex'?: number;
}>;

/**
 * DOM attributes and handlers returned by `useGridWindow().getCellProps(row, col)`.
 * Merged cells resolve to their canonical 1-based span origin via `map.cellRect(row, col)`.
 * `aria-rowspan` and `aria-colspan` apply to ARIA `gridcell` hosts; native `<td>`/`<th>`
 * elements continue using HTML `rowSpan`/`colSpan`. Render each merged cell once and omit
 * duplicate covered cells.
 */
export type GridCellDOMProps = Readonly<{
  'aria-colindex'?: number;
  'aria-colspan'?: number;
  'aria-rowindex'?: number;
  'aria-rowspan'?: number;
  /** Omitted inside a live `<EditorContent />` so cells inherit `[data-editor="true"]`; `true` on focus and `false` when inactive in standalone sheets. */
  contentEditable?: boolean;
  'data-editor-grid-cell': string;
  'data-editor-grid-cell-editing'?: 'true';
  onBlur: React.FocusEventHandler<HTMLElement>;
  onCompositionEnd: React.CompositionEventHandler<HTMLElement>;
  onCompositionStart: React.CompositionEventHandler<HTMLElement>;
  onFocus: React.FocusEventHandler<HTMLElement>;
  onKeyDown: React.KeyboardEventHandler<HTMLElement>;
  onPointerDown: React.PointerEventHandler<HTMLElement>;
  suppressContentEditableWarning?: boolean;
  /** Focusable roving tabIndex (`0 | -1`) on standalone sheets; omitted inside `<EditorContent />` so `[data-editor="true"]` keeps native focus. */
  tabIndex?: 0 | -1;
}>;

/** DOM attributes returned by `getRowSpacerProps` and `getColSpacerProps` for table/grid spacers. */
export type GridSpacerDOMProps = Readonly<{
  'aria-hidden': true;
  contentEditable: false;
  'data-editor-dom-coverage-boundary': string;
  'data-editor-dom-coverage-edge': 'owner';
  'data-editor-root-chrome-ignore': 'true';
  'data-editor-viewport-boundary': 'true';
  'data-editor-viewport-spacer': 'true';
  style: React.CSSProperties;
}>;

/** Return value of `useGridWindow`. */
export type UseGridWindowResult = Readonly<{
  activeCell: GridCellCoord | null;
  composingCell: GridCellCoord | null;
  getCellProps: (row: number, col: number) => GridCellDOMProps;
  getColSpacerProps: (range: GridMissingRange) => GridSpacerDOMProps;
  getGridProps: () => GridContainerDOMProps;
  getRowProps: (row: number) => GridRowDOMProps;
  getRowSpacerProps: (range: GridMissingRange) => GridSpacerDOMProps;
  isCellEditable: (row: number, col: number) => boolean;
  map: GridWindowMap;
  measureCol: (col: number, expectedKey: NodeKey, width: number) => void;
  measureRow: (row: number, expectedKey: NodeKey, height: number) => void;
  scrollToCell: (
    row: number,
    col: number,
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
  setActiveCell: (cell: GridCellCoord | null) => void;
  setScrollWindow: (
    viewport: Readonly<{
      scrollLeft: number;
      scrollTop: number;
      viewportHeight: number;
      viewportWidth: number;
    }>
  ) => void;
  window: GridWindowSnapshot;
}>;
