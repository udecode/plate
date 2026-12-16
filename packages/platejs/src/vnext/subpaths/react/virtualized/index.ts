import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor, NodeKey as CoreNodeKey, Path } from '../../../core';
import { HeightMap } from '../../../dom/height-map';

/** Track key accepted by 2D virtualized grids (core numeric NodeKey or stable string key). */
export type GridTrackKey = CoreNodeKey | string;

/** Zero-based `(row, col)` cell coordinate in a 2D virtualized grid. */
export type GridCellCoord = Readonly<{
  col: number;
  row: number;
}>;

/** Merged-cell span descriptor anchored at top-left `(row, col)`. */
export type GridCellSpan = Readonly<{
  col: number;
  colSpan: number;
  row: number;
  rowSpan: number;
}>;

/** Clipped intersection of a merged cell with the active viewport window. */
export type GridSpanIntersection = Readonly<{
  col: number;
  colSpan: number;
  row: number;
  rowSpan: number;
  visibleColEnd: number;
  visibleColStart: number;
  visibleRowEnd: number;
  visibleRowStart: number;
}>;

/** Track metadata input for an explicit row or column list in `GridWindowMap`. */
export type GridTrackInput = Readonly<{
  estimatedSize?: number | null;
  key: GridTrackKey;
  measured?: boolean;
  size?: number;
}>;

/** Resolved bounding box of a cell (expanded across its merged span when spanned). */
export type GridCellRect = Readonly<{
  bottom: number;
  col: number;
  colSpan: number;
  height: number;
  left: number;
  measured: boolean;
  right: number;
  row: number;
  rowSpan: number;
  top: number;
  width: number;
}>;

/** Contiguous range of unmounted tracks (`[start..end]`, inclusive) with exact pixel extent. */
export type GridMissingRange = Readonly<{
  end: number;
  offset: number;
  size: number;
  start: number;
}>;

/** Interleaved mounted track or omitted spacer segment along one grid axis. */
export type GridTrackSegment =
  | Readonly<{
      index: number;
      key: GridTrackKey;
      kind: 'mounted';
      pageBreakPush: number;
      size: number;
      start: number;
    }>
  | Readonly<{
      end: number;
      kind: 'missing';
      offset: number;
      size: number;
      start: number;
    }>;

/** Viewport scroll rectangle, overscan, and retained-cell query for `GridWindowMap.window`. */
export type GridViewportInput = Readonly<{
  colOverscan?: number;
  retainedCells?: readonly GridCellCoord[];
  rowOverscan?: number;
  scrollLeft: number;
  scrollTop: number;
  viewportHeight: number;
  viewportWidth: number;
}>;

/** Computed 2D mounted window, canonical track segments, missing ranges, and clipped span intersections. */
export type GridWindowSnapshot = Readonly<{
  colEnd: number;
  colSegments: readonly GridTrackSegment[];
  colStart: number;
  missingColRanges: readonly GridMissingRange[];
  missingRowRanges: readonly GridMissingRange[];
  mountedCols: readonly number[];
  mountedRows: readonly number[];
  pinnedCols: number;
  pinnedHeight: number;
  pinnedRows: number;
  pinnedWidth: number;
  rowEnd: number;
  rowSegments: readonly GridTrackSegment[];
  rowStart: number;
  spanningCells: readonly GridSpanIntersection[];
  totalCols: number;
  totalHeight: number;
  totalRows: number;
  totalWidth: number;
}>;

/** Construction options for `createGridWindowMap`. */
export type CreateGridWindowMapOptions = Readonly<{
  colCount?: number;
  cols?: readonly GridTrackInput[];
  defaultColWidth?: number;
  defaultRowHeight?: number;
  pinnedCols?: number;
  pinnedRows?: number;
  rowCount?: number;
  rows?: readonly GridTrackInput[];
  spans?: readonly GridCellSpan[];
}>;

/** Per-row page-break push update applied by pagination onto `GridWindowMap`'s row axis. */
export type GridRowPageBreakPush = Readonly<{
  index: number;
  key: GridTrackKey;
  pageBreakPush: number;
}>;

/** 0-based visible-range transition reported when a virtualized 1D viewport jumps discontinuously. */
export type VirtualizedViewportJumpEvent = Readonly<{
  endIndex: number;
  previousEndIndex: number;
  previousStartIndex: number;
  reason: 'jump' | 'scroll';
  startIndex: number;
  targetIndex?: number;
  totalCount: number;
}>;

/** 0-based visible-window transition reported when a virtualized 2D grid jumps discontinuously. */
export type GridViewportJumpEvent = Readonly<{
  colEnd: number;
  colStart: number;
  previousColEnd: number;
  previousColStart: number;
  previousRowEnd: number;
  previousRowStart: number;
  reason: 'jump' | 'scroll';
  rowEnd: number;
  rowStart: number;
  targetCell?: GridCellCoord;
  totalCols: number;
  totalRows: number;
}>;

/** Immutable 2D virtualized grid geometry map. */
export type GridWindowMap = Readonly<{
  applyRowPageBreakPushes: (
    updates: readonly GridRowPageBreakPush[],
    paged?: boolean
  ) => GridWindowMap;
  cellAtPoint: (x: number, y: number) => GridCellCoord | null;
  cellRect: (row: number, col: number) => GridCellRect | null;
  readonly colCount: number;
  colKeyAt: (col: number) => GridTrackKey | null;
  colWidthAt: (col: number) => number;
  readonly defaultColWidth: number;
  readonly defaultRowHeight: number;
  readonly pagedRows: boolean;
  readonly pinnedCols: number;
  readonly pinnedRows: number;
  readonly rowCount: number;
  rowHeightAt: (row: number) => number;
  rowKeyAt: (row: number) => GridTrackKey | null;
  scrollTargetForCell: (
    row: number,
    col: number,
    viewport: Readonly<{
      align?: 'auto' | 'center' | 'end' | 'start';
      scrollLeft: number;
      scrollTop: number;
      viewportHeight: number;
      viewportWidth: number;
    }>
  ) => Readonly<{ scrollLeft: number; scrollTop: number }> | null;
  setColsMeasured: (
    updates: ReadonlyArray<
      Readonly<{ col: number; expectedKey: GridTrackKey; width: number }>
    >
  ) => GridWindowMap;
  setDefaultColWidth: (width: number) => GridWindowMap;
  setDefaultRowHeight: (height: number) => GridWindowMap;
  setPinned: (pinnedRows: number, pinnedCols: number) => GridWindowMap;
  setRowsMeasured: (
    updates: ReadonlyArray<
      Readonly<{ expectedKey: GridTrackKey; height: number; row: number }>
    >
  ) => GridWindowMap;
  setSpans: (spans: readonly GridCellSpan[]) => GridWindowMap;
  spliceCols: (
    startIndex: number,
    deleteCount: number,
    insert?: readonly GridTrackInput[]
  ) => GridWindowMap;
  spliceRows: (
    startIndex: number,
    deleteCount: number,
    insert?: readonly GridTrackInput[]
  ) => GridWindowMap;
  readonly totalHeight: number;
  readonly totalWidth: number;
  window: (viewport: GridViewportInput) => GridWindowSnapshot;
}>;

/** Configuration options for `useGridWindow`. */
export type UseGridWindowOptions = Readonly<{
  activeCell?: GridCellCoord | null;
  announceViewportJump?: (event: GridViewportJumpEvent) => string | null;
  colCount?: number;
  colOverscan?: number;
  cols?: readonly GridTrackInput[];
  colScrollElement?: HTMLElement | null;
  defaultColWidth?: number;
  defaultRowHeight?: number;
  editor?: Editor | null;
  enabled?: boolean;
  gridPath?: Path | null;
  onActiveCellChange?: (cell: GridCellCoord | null) => void;
  onWindowChange?: (snapshot: GridWindowSnapshot) => void;
  pinnedCols?: number;
  pinnedRows?: number;
  printCellBudget?: number;
  retainedCells?: readonly GridCellCoord[];
  rowCount?: number;
  rowOverscan?: number;
  rows?: readonly GridTrackInput[];
  rowScrollElement?: HTMLElement | null;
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

/** DOM attributes and handlers returned by `useGridWindow().getCellProps(row, col)`. */
export type GridCellDOMProps = Readonly<{
  'aria-colindex'?: number;
  'aria-colspan'?: number;
  'aria-rowindex'?: number;
  'aria-rowspan'?: number;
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
  measureCol: (col: number, expectedKey: GridTrackKey, width: number) => void;
  measureRow: (row: number, expectedKey: GridTrackKey, height: number) => void;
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

/** Visible range summary emitted by `SparseHeightMapViewportOptions.onViewportRangeChange`. */
export type HeightMapViewportRange = Readonly<{
  bottomSpacerHeight: number;
  endIndex: number;
  startIndex: number;
  topSpacerHeight: number;
  totalHeight?: number;
}>;

/** Structural sparse-viewport source decoupled from sync and workspace transports. */
export type SparseViewportSource = Readonly<{
  defaultBlockHeight?: number;
  getBlockId: (index: number) => string | null;
  getHeightHint: (index: number) => number | undefined;
  subscribe: (listener: () => void) => () => void;
  readonly totalCount: number;
}>;

/** Configuration for creating or mounting a sparse height-map viewport controller. */
export type SparseHeightMapViewportOptions = Readonly<{
  estimatedBlockSize?: number;
  onViewportRangeChange?: (range: HeightMapViewportRange) => void;
  overscan?: number;
  source: SparseViewportSource;
}>;

/** Current visible index window and spacer heights for a sparse virtualized document. */
export type SparseHeightMapViewportState = Readonly<{
  bottomSpacerHeight: number;
  endIndex: number;
  startIndex: number;
  topSpacerHeight: number;
  totalCount: number;
  totalHeight: number;
}>;

/** Imperative controller managing a sparse height-map viewport outside React. */
export type SparseHeightMapViewportController = Readonly<{
  destroy: () => void;
  getHeightMap: () => unknown;
  measureBlock: (index: number, height: number) => void;
  scrollToIndex: (index: number) => number;
  setScrollWindow: (
    scrollTop: number,
    viewportHeight: number
  ) => SparseHeightMapViewportState;
  snapshot: () => SparseHeightMapViewportState;
  subscribe: (listener: () => void) => () => void;
  syncFromSource: () => SparseHeightMapViewportState;
}>;

/** Return value of `useSparseHeightMapViewport` with window state and measurement helpers. */
export type UseSparseHeightMapViewportResult = SparseHeightMapViewportState &
  Readonly<{
    measureBlock: (index: number, height: number) => void;
    scrollToIndex: (index: number) => number;
    setScrollWindow: (scrollTop: number, viewportHeight: number) => void;
  }>;

interface AxisTrack {
  readonly key: GridTrackKey;
  readonly measured: boolean;
  readonly pageBreakPush: number;
  readonly size: number;
}

const DEFAULT_ROW_HEIGHT = 36;
const DEFAULT_COL_WIDTH = 120;
const DEFAULT_VIEWPORT_HEIGHT = 600;
const DEFAULT_VIEWPORT_WIDTH = 960;
const MAX_MEASURED_CACHE_SIZE = 2048;

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

let nextSyntheticGridId = 1;

class BoundedSizeCache<K> {
  private readonly entries = new Map<K, number>();

  readonly maxSize: number;

  constructor(maxSize = MAX_MEASURED_CACHE_SIZE) {
    this.maxSize = Math.max(1, maxSize);
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: K): number | undefined {
    const val = this.entries.get(key);
    if (val === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, val);
    return val;
  }

  set(key: K, value: number): boolean {
    const prev = this.entries.get(key);
    if (prev === value) return false;
    if (prev !== undefined) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxSize) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, value);
    return true;
  }

  prune(validKeys: ReadonlySet<K>): void {
    for (const key of this.entries.keys()) {
      if (!validKeys.has(key)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

function buildAxisTracks(
  tracks: readonly GridTrackInput[] | undefined,
  count: number | undefined,
  defaultSize: number,
  label: string
): readonly AxisTrack[] {
  if (tracks !== undefined) {
    return tracks.map((track) => ({
      key: track.key,
      measured: Boolean(track.measured),
      pageBreakPush: 0,
      size: track.size ?? track.estimatedSize ?? defaultSize,
    }));
  }
  const resolvedCount = Math.max(0, count ?? 0);
  const gridId = nextSyntheticGridId;
  nextSyntheticGridId += 1;
  const out: AxisTrack[] = [];
  for (let i = 0; i < resolvedCount; i += 1) {
    out.push({
      key: `grid:${gridId}:${label}:${i}`,
      measured: false,
      pageBreakPush: 0,
      size: defaultSize,
    });
  }
  return out;
}

function buildAxisHeightMap(
  tracks: readonly AxisTrack[],
  usePaged: boolean
): HeightMap {
  const hm = new HeightMap(tracks.length);
  if (tracks.length === 0) return hm;
  const sizes = new Array<number>(tracks.length);
  for (let i = 0; i < tracks.length; i += 1) {
    sizes[i] = tracks[i].size + (usePaged ? tracks[i].pageBreakPush : 0);
  }
  hm.reset(sizes);
  return hm;
}

function trackStartOffset(
  hm: HeightMap,
  tracks: readonly AxisTrack[],
  index: number,
  usePaged: boolean
): number {
  const base = hm.offsetOf(index);
  if (!usePaged || index < 0 || index >= tracks.length) return base;
  return base + tracks[index].pageBreakPush;
}

function computeVisibleRange(
  tracks: readonly AxisTrack[],
  hm: HeightMap,
  pinned: number,
  scroll: number,
  viewportSize: number,
  overscan: number
): { readonly end: number; readonly start: number } {
  const total = tracks.length;
  if (total === 0 || pinned >= total) {
    return { end: -1, start: 0 };
  }
  const pinnedOffset = pinned > 0 ? hm.offsetOf(pinned) : 0;
  const bodyViewport = Math.max(1, viewportSize - pinnedOffset);
  const viewStart = pinnedOffset + Math.max(0, scroll);
  const viewEnd = viewStart + bodyViewport;
  const rawStart = Math.max(pinned, hm.indexAt(viewStart));
  const rawEnd = Math.max(
    rawStart,
    hm.indexAt(Math.max(viewStart, viewEnd - 1))
  );
  return {
    end: Math.min(total - 1, rawEnd + Math.max(0, overscan)),
    start: Math.max(pinned, rawStart - Math.max(0, overscan)),
  };
}

function buildSegments(
  tracks: readonly AxisTrack[],
  hm: HeightMap,
  mountedIndices: readonly number[],
  usePaged: boolean
): {
  readonly missingRanges: readonly GridMissingRange[];
  readonly segments: readonly GridTrackSegment[];
} {
  const segments: GridTrackSegment[] = [];
  const missingRanges: GridMissingRange[] = [];
  const total = tracks.length;
  const totalExtent = hm.totalHeight();
  let cursor = 0;

  for (const idx of mountedIndices) {
    if (idx < cursor || idx >= total) continue;
    if (idx > cursor) {
      const start = cursor;
      const end = idx - 1;
      const offset = hm.offsetOf(start);
      const size = Math.max(0, hm.offsetOf(idx) - offset);
      const missing: GridMissingRange = Object.freeze({
        end,
        offset,
        size,
        start,
      });
      missingRanges.push(missing);
      segments.push(Object.freeze({ ...missing, kind: 'missing' as const }));
    }
    const track = tracks[idx];
    segments.push(
      Object.freeze({
        index: idx,
        key: track.key,
        kind: 'mounted' as const,
        pageBreakPush: usePaged ? track.pageBreakPush : 0,
        size: track.size,
        start: trackStartOffset(hm, tracks, idx, usePaged),
      })
    );
    cursor = idx + 1;
  }

  if (cursor < total) {
    const start = cursor;
    const end = total - 1;
    const offset = hm.offsetOf(start);
    const size = Math.max(0, totalExtent - offset);
    const missing: GridMissingRange = Object.freeze({
      end,
      offset,
      size,
      start,
    });
    missingRanges.push(missing);
    segments.push(Object.freeze({ ...missing, kind: 'missing' as const }));
  }

  return {
    missingRanges: Object.freeze(missingRanges),
    segments: Object.freeze(segments),
  };
}

function createGridWindowMapInstance(
  rowTracks: readonly AxisTrack[],
  colTracks: readonly AxisTrack[],
  defaultRowHeight: number,
  defaultColWidth: number,
  requestedPinnedRows: number,
  requestedPinnedCols: number,
  spans: readonly GridCellSpan[],
  pagedRows: boolean
): GridWindowMap {
  const rowCount = rowTracks.length;
  const colCount = colTracks.length;
  const pinnedRows = Math.max(0, Math.min(rowCount, requestedPinnedRows));
  const pinnedCols = Math.max(0, Math.min(colCount, requestedPinnedCols));
  const rowHeightMap = buildAxisHeightMap(rowTracks, pagedRows);
  const colWidthMap = buildAxisHeightMap(colTracks, false);
  const totalHeight = rowHeightMap.totalHeight();
  const totalWidth = colWidthMap.totalHeight();
  const pinnedHeight = pinnedRows > 0 ? rowHeightMap.offsetOf(pinnedRows) : 0;
  const pinnedWidth = pinnedCols > 0 ? colWidthMap.offsetOf(pinnedCols) : 0;

  const findSpan = (row: number, col: number): GridCellSpan | null => {
    for (const span of spans) {
      if (
        row >= span.row &&
        row < span.row + span.rowSpan &&
        col >= span.col &&
        col < span.col + span.colSpan
      ) {
        return span;
      }
    }
    return null;
  };

  const cellRect = (row: number, col: number): GridCellRect | null => {
    if (
      !Number.isInteger(row) ||
      !Number.isInteger(col) ||
      row < 0 ||
      col < 0 ||
      row >= rowCount ||
      col >= colCount
    ) {
      return null;
    }
    const span = findSpan(row, col);
    const originRow = span ? span.row : row;
    const originCol = span ? span.col : col;
    const rowSpan = span ? Math.min(span.rowSpan, rowCount - originRow) : 1;
    const colSpan = span ? Math.min(span.colSpan, colCount - originCol) : 1;
    const top = trackStartOffset(rowHeightMap, rowTracks, originRow, pagedRows);
    const bottom = rowHeightMap.offsetOf(originRow + rowSpan);
    const left = colWidthMap.offsetOf(originCol);
    const right = colWidthMap.offsetOf(originCol + colSpan);
    return Object.freeze({
      bottom,
      col: originCol,
      colSpan,
      height: Math.max(0, bottom - top),
      left,
      measured: rowTracks[originRow].measured && colTracks[originCol].measured,
      right,
      row: originRow,
      rowSpan,
      top,
      width: Math.max(0, right - left),
    });
  };

  const cellAtPoint = (x: number, y: number): GridCellCoord | null => {
    if (rowCount === 0 || colCount === 0) return null;
    const row = rowHeightMap.indexAt(Math.max(0, y));
    const col = colWidthMap.indexAt(Math.max(0, x));
    if (row < 0 || col < 0 || row >= rowCount || col >= colCount) return null;
    const span = findSpan(row, col);
    return Object.freeze({
      col: span ? span.col : col,
      row: span ? span.row : row,
    });
  };

  const scrollTargetForCell: GridWindowMap['scrollTargetForCell'] = (
    row,
    col,
    viewport
  ) => {
    const rect = cellRect(row, col);
    if (!rect) return null;
    const align = viewport.align ?? 'auto';
    const currentTop = Number.isFinite(viewport.scrollTop)
      ? Math.max(0, viewport.scrollTop)
      : 0;
    const currentLeft = Number.isFinite(viewport.scrollLeft)
      ? Math.max(0, viewport.scrollLeft)
      : 0;
    const bodyHeight = Math.max(1, viewport.viewportHeight - pinnedHeight);
    const bodyWidth = Math.max(1, viewport.viewportWidth - pinnedWidth);

    let scrollTop = currentTop;
    if (rect.row >= pinnedRows) {
      const relTop = Math.max(0, rect.top - pinnedHeight);
      const relBottom = Math.max(relTop, rect.bottom - pinnedHeight);
      if (align === 'start') scrollTop = relTop;
      else if (align === 'end') scrollTop = Math.max(0, relBottom - bodyHeight);
      else if (align === 'center') {
        scrollTop = Math.max(0, relTop - (bodyHeight - rect.height) / 2);
      } else if (relTop < currentTop) {
        scrollTop = relTop;
      } else if (relBottom > currentTop + bodyHeight) {
        scrollTop = Math.max(0, relBottom - bodyHeight);
      }
    }

    let scrollLeft = currentLeft;
    if (rect.col >= pinnedCols) {
      const relLeft = Math.max(0, rect.left - pinnedWidth);
      const relRight = Math.max(relLeft, rect.right - pinnedWidth);
      if (align === 'start') scrollLeft = relLeft;
      else if (align === 'end') scrollLeft = Math.max(0, relRight - bodyWidth);
      else if (align === 'center') {
        scrollLeft = Math.max(0, relLeft - (bodyWidth - rect.width) / 2);
      } else if (relLeft < currentLeft) {
        scrollLeft = relLeft;
      } else if (relRight > currentLeft + bodyWidth) {
        scrollLeft = Math.max(0, relRight - bodyWidth);
      }
    }

    const maxScrollTop = Math.max(0, totalHeight - viewport.viewportHeight);
    const maxScrollLeft = Math.max(0, totalWidth - viewport.viewportWidth);
    return Object.freeze({
      scrollLeft: Math.min(maxScrollLeft, Math.max(0, scrollLeft)),
      scrollTop: Math.min(maxScrollTop, Math.max(0, scrollTop)),
    });
  };

  const computeWindow = (viewport: GridViewportInput): GridWindowSnapshot => {
    const rowRange = computeVisibleRange(
      rowTracks,
      rowHeightMap,
      pinnedRows,
      viewport.scrollTop,
      viewport.viewportHeight,
      viewport.rowOverscan ?? 2
    );
    const colRange = computeVisibleRange(
      colTracks,
      colWidthMap,
      pinnedCols,
      viewport.scrollLeft,
      viewport.viewportWidth,
      viewport.colOverscan ?? 1
    );

    const mountedRowSet = new Set<number>();
    const mountedColSet = new Set<number>();

    for (let r = 0; r < pinnedRows; r += 1) mountedRowSet.add(r);
    for (let c = 0; c < pinnedCols; c += 1) mountedColSet.add(c);
    if (rowRange.end >= rowRange.start) {
      for (let r = rowRange.start; r <= rowRange.end; r += 1) {
        mountedRowSet.add(r);
      }
    }
    if (colRange.end >= colRange.start) {
      for (let c = colRange.start; c <= colRange.end; c += 1) {
        mountedColSet.add(c);
      }
    }
    if (viewport.retainedCells) {
      for (const cell of viewport.retainedCells) {
        if (
          Number.isInteger(cell.row) &&
          Number.isInteger(cell.col) &&
          cell.row >= 0 &&
          cell.row < rowCount &&
          cell.col >= 0 &&
          cell.col < colCount
        ) {
          const span = findSpan(cell.row, cell.col);
          mountedRowSet.add(span ? span.row : cell.row);
          mountedColSet.add(span ? span.col : cell.col);
        }
      }
    }

    const mountedRows = Object.freeze(
      Array.from(mountedRowSet).sort((a, b) => a - b)
    );
    const mountedCols = Object.freeze(
      Array.from(mountedColSet).sort((a, b) => a - b)
    );
    const rowSegs = buildSegments(
      rowTracks,
      rowHeightMap,
      mountedRows,
      pagedRows
    );
    const colSegs = buildSegments(colTracks, colWidthMap, mountedCols, false);

    const spanningCells: GridSpanIntersection[] = [];
    for (const span of spans) {
      const spanRowEnd = span.row + span.rowSpan - 1;
      const spanColEnd = span.col + span.colSpan - 1;
      const visibleRowStart = Math.max(span.row, rowRange.start);
      const visibleRowEnd = Math.min(spanRowEnd, rowRange.end);
      const visibleColStart = Math.max(span.col, colRange.start);
      const visibleColEnd = Math.min(spanColEnd, colRange.end);
      if (
        visibleRowEnd >= visibleRowStart &&
        visibleColEnd >= visibleColStart
      ) {
        spanningCells.push(
          Object.freeze({
            col: span.col,
            colSpan: span.colSpan,
            row: span.row,
            rowSpan: span.rowSpan,
            visibleColEnd,
            visibleColStart,
            visibleRowEnd,
            visibleRowStart,
          })
        );
      }
    }

    return Object.freeze({
      colEnd: colRange.end,
      colSegments: colSegs.segments,
      colStart: colRange.start,
      missingColRanges: colSegs.missingRanges,
      missingRowRanges: rowSegs.missingRanges,
      mountedCols,
      mountedRows,
      pinnedCols,
      pinnedHeight,
      pinnedRows,
      pinnedWidth,
      rowEnd: rowRange.end,
      rowSegments: rowSegs.segments,
      rowStart: rowRange.start,
      spanningCells: Object.freeze(spanningCells),
      totalCols: colCount,
      totalHeight,
      totalRows: rowCount,
      totalWidth,
    });
  };

  const gridMap: GridWindowMap = Object.freeze({
    applyRowPageBreakPushes: (updates, paged = true) => {
      let changed = paged !== pagedRows;
      const nextRows = rowTracks.map((track, idx) => {
        const update = updates.find(
          (u) => u.index === idx && u.key === track.key
        );
        if (!update || update.pageBreakPush === track.pageBreakPush) {
          return track;
        }
        changed = true;
        return { ...track, pageBreakPush: update.pageBreakPush };
      });
      return changed
        ? createGridWindowMapInstance(
            nextRows,
            colTracks,
            defaultRowHeight,
            defaultColWidth,
            requestedPinnedRows,
            requestedPinnedCols,
            spans,
            paged
          )
        : gridMap;
    },
    cellAtPoint,
    cellRect,
    colCount,
    colKeyAt: (col) => colTracks[col]?.key ?? null,
    colWidthAt: (col) => colTracks[col]?.size ?? defaultColWidth,
    defaultColWidth,
    defaultRowHeight,
    pagedRows,
    pinnedCols,
    pinnedRows,
    rowCount,
    rowHeightAt: (row) => rowTracks[row]?.size ?? defaultRowHeight,
    rowKeyAt: (row) => rowTracks[row]?.key ?? null,
    scrollTargetForCell,
    setColsMeasured: (updates) => {
      if (updates.length === 0) return gridMap;
      let changed = false;
      const nextCols = colTracks.slice();
      for (const u of updates) {
        const cur = nextCols[u.col];
        if (
          cur &&
          cur.key === u.expectedKey &&
          Number.isFinite(u.width) &&
          u.width > 0 &&
          (!cur.measured || cur.size !== u.width)
        ) {
          nextCols[u.col] = { ...cur, measured: true, size: u.width };
          changed = true;
        }
      }
      return changed
        ? createGridWindowMapInstance(
            rowTracks,
            nextCols,
            defaultRowHeight,
            defaultColWidth,
            requestedPinnedRows,
            requestedPinnedCols,
            spans,
            pagedRows
          )
        : gridMap;
    },
    setDefaultColWidth: (width) =>
      width === defaultColWidth
        ? gridMap
        : createGridWindowMapInstance(
            rowTracks,
            colTracks.map((t) => (t.measured ? t : { ...t, size: width })),
            defaultRowHeight,
            width,
            requestedPinnedRows,
            requestedPinnedCols,
            spans,
            pagedRows
          ),
    setDefaultRowHeight: (height) =>
      height === defaultRowHeight
        ? gridMap
        : createGridWindowMapInstance(
            rowTracks.map((t) => (t.measured ? t : { ...t, size: height })),
            colTracks,
            height,
            defaultColWidth,
            requestedPinnedRows,
            requestedPinnedCols,
            spans,
            pagedRows
          ),
    setPinned: (nextPinnedRows, nextPinnedCols) =>
      nextPinnedRows === requestedPinnedRows &&
      nextPinnedCols === requestedPinnedCols
        ? gridMap
        : createGridWindowMapInstance(
            rowTracks,
            colTracks,
            defaultRowHeight,
            defaultColWidth,
            nextPinnedRows,
            nextPinnedCols,
            spans,
            pagedRows
          ),
    setRowsMeasured: (updates) => {
      if (updates.length === 0) return gridMap;
      let changed = false;
      const nextRows = rowTracks.slice();
      for (const u of updates) {
        const cur = nextRows[u.row];
        if (
          cur &&
          cur.key === u.expectedKey &&
          Number.isFinite(u.height) &&
          u.height > 0 &&
          (!cur.measured || cur.size !== u.height)
        ) {
          nextRows[u.row] = { ...cur, measured: true, size: u.height };
          changed = true;
        }
      }
      return changed
        ? createGridWindowMapInstance(
            nextRows,
            colTracks,
            defaultRowHeight,
            defaultColWidth,
            requestedPinnedRows,
            requestedPinnedCols,
            spans,
            pagedRows
          )
        : gridMap;
    },
    setSpans: (nextSpans) =>
      createGridWindowMapInstance(
        rowTracks,
        colTracks,
        defaultRowHeight,
        defaultColWidth,
        requestedPinnedRows,
        requestedPinnedCols,
        nextSpans,
        pagedRows
      ),
    spliceCols: (startIndex, deleteCount, insert) => {
      const nextCols = colTracks.slice();
      const inserted = insert
        ? buildAxisTracks(insert, undefined, defaultColWidth, 'col')
        : [];
      nextCols.splice(startIndex, deleteCount, ...inserted);
      return createGridWindowMapInstance(
        rowTracks,
        nextCols,
        defaultRowHeight,
        defaultColWidth,
        requestedPinnedRows,
        requestedPinnedCols,
        spans,
        pagedRows
      );
    },
    spliceRows: (startIndex, deleteCount, insert) => {
      const nextRows = rowTracks.slice();
      const inserted = insert
        ? buildAxisTracks(insert, undefined, defaultRowHeight, 'row')
        : [];
      nextRows.splice(startIndex, deleteCount, ...inserted);
      return createGridWindowMapInstance(
        nextRows,
        colTracks,
        defaultRowHeight,
        defaultColWidth,
        requestedPinnedRows,
        requestedPinnedCols,
        spans,
        pagedRows
      );
    },
    totalHeight,
    totalWidth,
    window: computeWindow,
  });

  return gridMap;
}

/** Create an immutable 2D `GridWindowMap` for virtualized tables and sheets. */
export function createGridWindowMap(
  options: CreateGridWindowMapOptions
): GridWindowMap {
  const defaultRowHeight = options.defaultRowHeight ?? DEFAULT_ROW_HEIGHT;
  const defaultColWidth = options.defaultColWidth ?? DEFAULT_COL_WIDTH;
  const pinnedRows = options.pinnedRows ?? 0;
  const pinnedCols = options.pinnedCols ?? 0;
  const rowTracks = buildAxisTracks(
    options.rows,
    options.rowCount,
    defaultRowHeight,
    'row'
  );
  const colTracks = buildAxisTracks(
    options.cols,
    options.colCount,
    defaultColWidth,
    'col'
  );
  return createGridWindowMapInstance(
    rowTracks,
    colTracks,
    defaultRowHeight,
    defaultColWidth,
    pinnedRows,
    pinnedCols,
    options.spans ?? [],
    false
  );
}

const sameCell = (a: GridCellCoord | null, b: GridCellCoord | null): boolean =>
  a === b
    ? true
    : a !== null && b !== null && a.row === b.row && a.col === b.col;

const noopHandler = () => {};

/** 2D grid virtualization hook over `GridWindowMap`. */
export function useGridWindow(
  options: UseGridWindowOptions
): UseGridWindowResult {
  const {
    activeCell: controlledActiveCell,
    colCount,
    colOverscan = 1,
    cols,
    colScrollElement,
    defaultColWidth = DEFAULT_COL_WIDTH,
    defaultRowHeight = DEFAULT_ROW_HEIGHT,
    enabled = true,
    onActiveCellChange,
    onWindowChange,
    pinnedCols = 0,
    pinnedRows = 0,
    retainedCells,
    rowCount,
    rowOverscan = 2,
    rows,
    rowScrollElement,
    scrollElement = null,
    spans,
    tableRef,
  } = options;

  const gridId = useId();
  const boundaryPrefix = `grid-window:${gridId}`;
  const rowScroller = rowScrollElement ?? scrollElement;
  const colScroller = colScrollElement ?? scrollElement;

  const [internalActiveCell, setInternalActiveCell] =
    useState<GridCellCoord | null>(null);
  const [composingCell, setComposingCell] = useState<GridCellCoord | null>(
    null
  );
  const activeCell =
    controlledActiveCell !== undefined
      ? controlledActiveCell
      : internalActiveCell;

  const setActiveCell = useCallback(
    (next: GridCellCoord | null) => {
      if (controlledActiveCell === undefined) {
        setInternalActiveCell((prev) => (sameCell(prev, next) ? prev : next));
      }
      onActiveCellChange?.(next);
    },
    [controlledActiveCell, onActiveCellChange]
  );

  const measuredRowsRef = useRef<BoundedSizeCache<GridTrackKey> | null>(null);
  const measuredColsRef = useRef<BoundedSizeCache<GridTrackKey> | null>(null);
  const [measureVersion, setMeasureVersion] = useState(0);

  useEffect(() => {
    if (rows && measuredRowsRef.current) {
      measuredRowsRef.current.prune(new Set(rows.map((r) => r.key)));
    }
  }, [rows]);

  useEffect(() => {
    if (cols && measuredColsRef.current) {
      measuredColsRef.current.prune(new Set(cols.map((c) => c.key)));
    }
  }, [cols]);

  useEffect(
    () => () => {
      measuredRowsRef.current?.clear();
      measuredColsRef.current?.clear();
    },
    []
  );

  const map = useMemo<GridWindowMap>(() => {
    const rowCache = measuredRowsRef.current;
    const colCache = measuredColsRef.current;
    const resolvedRows = rows?.map((r) => {
      const measured = rowCache?.get(r.key);
      return measured !== undefined
        ? { ...r, measured: true, size: measured }
        : r;
    });
    const resolvedCols = cols?.map((c) => {
      const measured = colCache?.get(c.key);
      return measured !== undefined
        ? { ...c, measured: true, size: measured }
        : c;
    });
    return createGridWindowMap({
      ...(colCount !== undefined ? { colCount } : {}),
      ...(resolvedCols !== undefined ? { cols: resolvedCols } : {}),
      defaultColWidth,
      defaultRowHeight,
      pinnedCols,
      pinnedRows,
      ...(resolvedRows !== undefined ? { rows: resolvedRows } : {}),
      ...(rowCount !== undefined ? { rowCount } : {}),
      ...(spans !== undefined ? { spans } : {}),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Explicit layout/range primitives avoid re-rendering on outer options object identity.
  }, [
    colCount,
    cols,
    defaultColWidth,
    defaultRowHeight,
    measureVersion,
    pinnedCols,
    pinnedRows,
    rowCount,
    rows,
    spans,
  ]);

  const [scrollState, setScrollState] = useState(() => ({
    scrollLeft: colScroller?.scrollLeft ?? 0,
    scrollTop: rowScroller?.scrollTop ?? 0,
    viewportHeight:
      rowScroller && rowScroller.clientHeight > 0
        ? rowScroller.clientHeight
        : DEFAULT_VIEWPORT_HEIGHT,
    viewportWidth:
      colScroller && colScroller.clientWidth > 0
        ? colScroller.clientWidth
        : DEFAULT_VIEWPORT_WIDTH,
  }));

  const setScrollWindow = useCallback(
    (
      viewport: Readonly<{
        scrollLeft: number;
        scrollTop: number;
        viewportHeight: number;
        viewportWidth: number;
      }>
    ) => {
      setScrollState((prev) =>
        prev.scrollTop === viewport.scrollTop &&
        prev.scrollLeft === viewport.scrollLeft &&
        prev.viewportHeight === viewport.viewportHeight &&
        prev.viewportWidth === viewport.viewportWidth
          ? prev
          : {
              scrollLeft: Math.max(0, viewport.scrollLeft),
              scrollTop: Math.max(0, viewport.scrollTop),
              viewportHeight: Math.max(1, viewport.viewportHeight),
              viewportWidth: Math.max(1, viewport.viewportWidth),
            }
      );
    },
    []
  );

  useIsomorphicLayoutEffect(() => {
    const activeRow = enabled ? rowScroller : null;
    const activeCol =
      enabled && colScroller && colScroller !== rowScroller
        ? colScroller
        : null;
    const readViewport = () => {
      setScrollState((prev) => {
        const nextTop = rowScroller
          ? Math.max(0, rowScroller.scrollTop)
          : prev.scrollTop;
        const nextLeft = colScroller
          ? Math.max(0, colScroller.scrollLeft)
          : prev.scrollLeft;
        const nextHeight =
          rowScroller && rowScroller.clientHeight > 0
            ? rowScroller.clientHeight
            : DEFAULT_VIEWPORT_HEIGHT;
        const nextWidth =
          colScroller && colScroller.clientWidth > 0
            ? colScroller.clientWidth
            : DEFAULT_VIEWPORT_WIDTH;
        if (
          prev.scrollTop === nextTop &&
          prev.scrollLeft === nextLeft &&
          prev.viewportHeight === nextHeight &&
          prev.viewportWidth === nextWidth
        ) {
          return prev;
        }
        return {
          scrollLeft: nextLeft,
          scrollTop: nextTop,
          viewportHeight: Math.max(1, nextHeight),
          viewportWidth: Math.max(1, nextWidth),
        };
      });
    };
    if (activeRow || activeCol) readViewport();
    activeRow?.addEventListener('scroll', readViewport, { passive: true });
    activeCol?.addEventListener('scroll', readViewport, { passive: true });
    return () => {
      activeRow?.removeEventListener('scroll', readViewport);
      activeCol?.removeEventListener('scroll', readViewport);
    };
  }, [colScroller, enabled, rowScroller]);

  const allRetainedCells = useMemo(() => {
    const combined: GridCellCoord[] = [];
    if (activeCell) combined.push(activeCell);
    if (composingCell) combined.push(composingCell);
    if (retainedCells) {
      for (const cell of retainedCells) combined.push(cell);
    }
    return combined;
  }, [activeCell, composingCell, retainedCells]);

  const snapshot = useMemo<GridWindowSnapshot>(() => {
    if (!enabled) {
      return map.window({
        colOverscan: map.colCount,
        retainedCells: allRetainedCells,
        rowOverscan: map.rowCount,
        scrollLeft: 0,
        scrollTop: 0,
        viewportHeight: Math.max(1, map.totalHeight),
        viewportWidth: Math.max(1, map.totalWidth),
      });
    }
    return map.window({
      colOverscan,
      retainedCells: allRetainedCells,
      rowOverscan,
      scrollLeft: scrollState.scrollLeft,
      scrollTop: scrollState.scrollTop,
      viewportHeight: scrollState.viewportHeight,
      viewportWidth: scrollState.viewportWidth,
    });
  }, [
    allRetainedCells,
    colOverscan,
    enabled,
    map,
    rowOverscan,
    scrollState.scrollLeft,
    scrollState.scrollTop,
    scrollState.viewportHeight,
    scrollState.viewportWidth,
  ]);

  const onWindowChangeRef = useRef(onWindowChange);
  useIsomorphicLayoutEffect(() => {
    onWindowChangeRef.current = onWindowChange;
  }, [onWindowChange]);
  useEffect(() => {
    onWindowChangeRef.current?.(snapshot);
  }, [snapshot]);

  const measureRow = useCallback(
    (_row: number, expectedKey: GridTrackKey, height: number) => {
      if (!Number.isFinite(height) || height <= 0) return;
      measuredRowsRef.current ??= new BoundedSizeCache<GridTrackKey>(
        MAX_MEASURED_CACHE_SIZE
      );
      if (!measuredRowsRef.current.set(expectedKey, height)) return;
      setMeasureVersion((v) => v + 1);
    },
    []
  );

  const measureCol = useCallback(
    (_col: number, expectedKey: GridTrackKey, width: number) => {
      if (!Number.isFinite(width) || width <= 0) return;
      measuredColsRef.current ??= new BoundedSizeCache<GridTrackKey>(
        MAX_MEASURED_CACHE_SIZE
      );
      if (!measuredColsRef.current.set(expectedKey, width)) return;
      setMeasureVersion((v) => v + 1);
    },
    []
  );

  const scrollToCell = useCallback(
    (
      row: number,
      col: number,
      align: 'auto' | 'center' | 'end' | 'start' = 'auto'
    ): boolean => {
      const target = map.scrollTargetForCell(row, col, {
        align,
        scrollLeft: scrollState.scrollLeft,
        scrollTop: scrollState.scrollTop,
        viewportHeight: scrollState.viewportHeight,
        viewportWidth: scrollState.viewportWidth,
      });
      if (!target) return false;
      if (rowScroller) rowScroller.scrollTop = target.scrollTop;
      if (colScroller) colScroller.scrollLeft = target.scrollLeft;
      setScrollWindow({
        scrollLeft: target.scrollLeft,
        scrollTop: target.scrollTop,
        viewportHeight: scrollState.viewportHeight,
        viewportWidth: scrollState.viewportWidth,
      });
      return true;
    },
    [
      colScroller,
      map,
      rowScroller,
      scrollState.scrollLeft,
      scrollState.scrollTop,
      scrollState.viewportHeight,
      scrollState.viewportWidth,
      setScrollWindow,
    ]
  );

  const isCellEditable = useCallback(
    (row: number, col: number): boolean =>
      activeCell !== null && activeCell.row === row && activeCell.col === col,
    [activeCell]
  );

  const getGridProps = useCallback(
    (): GridContainerDOMProps => ({
      'aria-colcount': map.colCount,
      'aria-rowcount': map.rowCount,
      'data-editor-grid-virtualized': 'true',
    }),
    [map.colCount, map.rowCount]
  );

  const getRowProps = useCallback(
    (row: number): GridRowDOMProps => ({
      'aria-rowindex': row + 1,
    }),
    []
  );

  const getCellProps = useCallback(
    (row: number, col: number): GridCellDOMProps => {
      const rect = map.cellRect(row, col);
      const originRow = rect ? rect.row : row;
      const originCol = rect ? rect.col : col;
      const editable = isCellEditable(originRow, originCol);
      return {
        'aria-colindex': originCol + 1,
        ...(rect && rect.colSpan > 1 ? { 'aria-colspan': rect.colSpan } : {}),
        'aria-rowindex': originRow + 1,
        ...(rect && rect.rowSpan > 1 ? { 'aria-rowspan': rect.rowSpan } : {}),
        'data-editor-grid-cell': `${originRow}:${originCol}`,
        ...(editable
          ? { 'data-editor-grid-cell-editing': 'true' as const }
          : {}),
        onBlur: noopHandler,
        onCompositionEnd: () => setComposingCell(null),
        onCompositionStart: () =>
          setComposingCell({ col: originCol, row: originRow }),
        onFocus: () => setActiveCell({ col: originCol, row: originRow }),
        onKeyDown: noopHandler,
        onPointerDown: () => setActiveCell({ col: originCol, row: originRow }),
      };
    },
    [isCellEditable, map, setActiveCell]
  );

  const getRowSpacerProps = useCallback(
    (range: GridMissingRange): GridSpacerDOMProps => ({
      'aria-hidden': true,
      contentEditable: false,
      'data-editor-dom-coverage-boundary': `${boundaryPrefix}:row:${range.start}-${range.end}`,
      'data-editor-dom-coverage-edge': 'owner',
      'data-editor-root-chrome-ignore': 'true',
      'data-editor-viewport-boundary': 'true',
      'data-editor-viewport-spacer': 'true',
      style: { height: range.size },
    }),
    [boundaryPrefix]
  );

  const getColSpacerProps = useCallback(
    (range: GridMissingRange): GridSpacerDOMProps => ({
      'aria-hidden': true,
      contentEditable: false,
      'data-editor-dom-coverage-boundary': `${boundaryPrefix}:col:${range.start}-${range.end}`,
      'data-editor-dom-coverage-edge': 'owner',
      'data-editor-root-chrome-ignore': 'true',
      'data-editor-viewport-boundary': 'true',
      'data-editor-viewport-spacer': 'true',
      style: { width: range.size },
    }),
    [boundaryPrefix]
  );

  useIsomorphicLayoutEffect(() => {
    const tableEl = tableRef?.current;
    if (!tableEl) return undefined;
    tableEl.setAttribute('data-editor-grid-virtualized', 'true');
    return () => {
      tableEl.removeAttribute('data-editor-grid-virtualized');
    };
  }, [tableRef]);

  return useMemo<UseGridWindowResult>(
    () => ({
      activeCell,
      composingCell,
      getCellProps,
      getColSpacerProps,
      getGridProps,
      getRowProps,
      getRowSpacerProps,
      isCellEditable,
      map,
      measureCol,
      measureRow,
      scrollToCell,
      setActiveCell,
      setScrollWindow,
      window: snapshot,
    }),
    [
      activeCell,
      composingCell,
      getCellProps,
      getColSpacerProps,
      getGridProps,
      getRowProps,
      getRowSpacerProps,
      isCellEditable,
      map,
      measureCol,
      measureRow,
      scrollToCell,
      setActiveCell,
      setScrollWindow,
      snapshot,
    ]
  );
}

/** Headless sparse height-map viewport controller backed by `HeightMap` (O(log N) scroll/measure). */
export function createSparseHeightMapViewport(
  options: SparseHeightMapViewportOptions
): SparseHeightMapViewportController {
  const { onViewportRangeChange, overscan = 4, source } = options;
  const fallbackHeight = Math.max(
    1,
    options.estimatedBlockSize ?? source.defaultBlockHeight ?? 32
  );
  const heightMap = new HeightMap();
  const measured = new BoundedSizeCache<number>(MAX_MEASURED_CACHE_SIZE);
  const listeners = new Set<() => void>();
  let scrollTop = 0;
  let viewportHeight = fallbackHeight * 16;

  const heightOf = (index: number): number => {
    const m = measured.get(index);
    if (m !== undefined) return m;
    const hint = source.getHeightHint(index);
    if (hint !== undefined && Number.isFinite(hint) && hint > 0) return hint;
    return source.defaultBlockHeight ?? fallbackHeight;
  };

  const syncHeightMap = () => {
    const totalCount = Math.max(0, source.totalCount);
    const prevCount = heightMap.length;
    if (totalCount === 0) {
      if (prevCount > 0) heightMap.reset([]);
      measured.clear();
      return;
    }
    if (prevCount === 0) {
      const initial = new Array<number>(totalCount);
      for (let i = 0; i < totalCount; i += 1) initial[i] = heightOf(i);
      heightMap.reset(initial);
      return;
    }
    if (totalCount > prevCount) {
      const added = new Array<number>(totalCount - prevCount);
      for (let i = prevCount; i < totalCount; i += 1) {
        added[i - prevCount] = heightOf(i);
      }
      heightMap.splice(prevCount, 0, added);
      return;
    }
    if (totalCount < prevCount) {
      heightMap.splice(totalCount, prevCount - totalCount, []);
    }
  };

  const computeState = (): SparseHeightMapViewportState => {
    const totalCount = heightMap.length;
    if (totalCount === 0) {
      return Object.freeze({
        bottomSpacerHeight: 0,
        endIndex: -1,
        startIndex: 0,
        topSpacerHeight: 0,
        totalCount: 0,
        totalHeight: 0,
      });
    }
    const totalHeight = heightMap.totalHeight();
    const clampedTop = Math.max(0, Math.min(totalHeight, scrollTop));
    const visibleBottom = Math.min(
      totalHeight,
      clampedTop + Math.max(1, viewportHeight)
    );
    const rawStart = heightMap.indexAt(clampedTop);
    const rawEnd = Math.max(
      rawStart,
      heightMap.indexAt(Math.max(clampedTop, visibleBottom - 1))
    );
    const startIndex = Math.max(0, rawStart - overscan);
    const endIndex = Math.min(totalCount - 1, rawEnd + overscan);
    const topSpacerHeight = heightMap.offsetOf(startIndex);
    const bottomSpacerHeight = Math.max(
      0,
      totalHeight - heightMap.offsetOf(endIndex + 1)
    );
    return Object.freeze({
      bottomSpacerHeight,
      endIndex,
      startIndex,
      topSpacerHeight,
      totalCount,
      totalHeight,
    });
  };

  syncHeightMap();
  let current = computeState();

  const emit = (next: SparseHeightMapViewportState) => {
    const changed =
      current.startIndex !== next.startIndex ||
      current.endIndex !== next.endIndex ||
      current.topSpacerHeight !== next.topSpacerHeight ||
      current.bottomSpacerHeight !== next.bottomSpacerHeight ||
      current.totalCount !== next.totalCount ||
      current.totalHeight !== next.totalHeight;
    current = next;
    if (changed) {
      onViewportRangeChange?.(
        Object.freeze({
          bottomSpacerHeight: next.bottomSpacerHeight,
          endIndex: next.endIndex,
          startIndex: next.startIndex,
          topSpacerHeight: next.topSpacerHeight,
          totalHeight: next.totalHeight,
        })
      );
      for (const listener of [...listeners]) listener();
    }
  };

  let sourceUnsub: (() => void) | null = null;
  const attach = () => {
    if (sourceUnsub !== null) return;
    sourceUnsub = source.subscribe(() => {
      syncHeightMap();
      emit(computeState());
    });
  };
  const detach = () => {
    if (sourceUnsub === null) return;
    const unsub = sourceUnsub;
    sourceUnsub = null;
    unsub();
  };

  if (onViewportRangeChange) {
    attach();
    onViewportRangeChange(
      Object.freeze({
        bottomSpacerHeight: current.bottomSpacerHeight,
        endIndex: current.endIndex,
        startIndex: current.startIndex,
        topSpacerHeight: current.topSpacerHeight,
        totalHeight: current.totalHeight,
      })
    );
  }

  return Object.freeze({
    destroy: () => {
      detach();
      listeners.clear();
      measured.clear();
      heightMap.reset([]);
    },
    getHeightMap: () => heightMap,
    measureBlock: (index, height) => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= heightMap.length ||
        !Number.isFinite(height) ||
        height <= 0
      ) {
        return;
      }
      if (!measured.set(index, height)) return;
      heightMap.setHeight(index, height);
      emit(computeState());
    },
    scrollToIndex: (index) => {
      const totalCount = heightMap.length;
      if (totalCount === 0) return 0;
      const clamped = Math.max(0, Math.min(totalCount - 1, Math.floor(index)));
      const y = heightMap.offsetOf(clamped);
      scrollTop = y;
      emit(computeState());
      return y;
    },
    setScrollWindow: (nextTop, nextHeight) => {
      scrollTop = Math.max(0, Number.isFinite(nextTop) ? nextTop : 0);
      viewportHeight = Math.max(
        1,
        Number.isFinite(nextHeight) ? nextHeight : viewportHeight
      );
      const next = computeState();
      emit(next);
      return next;
    },
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      attach();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && !onViewportRangeChange) detach();
      };
    },
    syncFromSource: () => {
      syncHeightMap();
      const next = computeState();
      emit(next);
      return next;
    },
  });
}

/** React hook driving a sparse height-map viewport over any `SparseViewportSource`. */
export function useSparseHeightMapViewport(
  options: SparseHeightMapViewportOptions
): UseSparseHeightMapViewportResult {
  const onRangeRef = useRef(options.onViewportRangeChange);
  useIsomorphicLayoutEffect(() => {
    onRangeRef.current = options.onViewportRangeChange;
  }, [options.onViewportRangeChange]);

  const controller = useMemo(
    () =>
      createSparseHeightMapViewport({
        estimatedBlockSize: options.estimatedBlockSize,
        overscan: options.overscan,
        source: options.source,
      }),
    [options.estimatedBlockSize, options.overscan, options.source]
  );

  useEffect(
    () => () => {
      controller.destroy();
    },
    [controller]
  );

  const snap = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot
  );

  useEffect(() => {
    if (
      !onRangeRef.current ||
      snap.totalCount === 0 ||
      snap.endIndex < snap.startIndex
    ) {
      return;
    }
    onRangeRef.current(
      Object.freeze({
        bottomSpacerHeight: snap.bottomSpacerHeight,
        endIndex: snap.endIndex,
        startIndex: snap.startIndex,
        topSpacerHeight: snap.topSpacerHeight,
        totalHeight: snap.totalHeight,
      })
    );
  }, [
    snap.bottomSpacerHeight,
    snap.endIndex,
    snap.startIndex,
    snap.topSpacerHeight,
    snap.totalCount,
    snap.totalHeight,
  ]);

  return useMemo(
    () => ({
      ...snap,
      measureBlock: controller.measureBlock,
      scrollToIndex: controller.scrollToIndex,
      setScrollWindow: (top: number, height: number) => {
        controller.setScrollWindow(top, height);
      },
    }),
    [controller, snap]
  );
}
