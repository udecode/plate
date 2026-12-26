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
import { createHiddenBoundaryRegistry } from '../../../react/plate-view-shared';
import { registerFullPlateView } from '../../../react/view-facet-kind';
import type { ViewFeature } from '../../../react/view-features';
import { attachViewInteractions } from '../../../react/view-interactions';
import { HeightMap } from './height-map';
import { createToroidalSlotView, toroidal } from './toroidal';
import { attachLazyUnmountedBoundaryController } from './unmounted-boundary-controller';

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
export type GridSpanIntersection = GridCellSpan &
  Readonly<{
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
export type GridCellRect = GridCellSpan &
  Readonly<{
    bottom: number;
    height: number;
    left: number;
    measured: boolean;
    right: number;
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
  | (GridMissingRange & Readonly<{ kind: 'missing' }>);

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
export type SparseHeightMapViewportState = Omit<
  HeightMapViewportRange,
  'totalHeight'
> &
  Readonly<{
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
interface GridAxis {
  readonly count: number;
  readonly defaultSize: number;
  readonly hm: HeightMap;
  readonly label: 'col' | 'row';
  readonly paged: boolean;
  readonly pinned: number;
  readonly pinnedSize: number;
  readonly reqPinned: number;
  readonly total: number;
  readonly tracks: readonly AxisTrack[];
}
type ScrollViewport = Readonly<{
  scrollLeft: number;
  scrollTop: number;
  viewportHeight: number;
  viewportWidth: number;
}>;

const DEFAULT_ROW_HEIGHT = 36;
const DEFAULT_COL_WIDTH = 120;
const DEFAULT_VIEWPORT_HEIGHT = 600;
const DEFAULT_VIEWPORT_WIDTH = 960;
const MAX_MEASURED_CACHE_SIZE = 2048;
const noopHandler = () => {};
const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

let nextSyntheticGridId = 1;

class BoundedSizeCache<K> {
  private readonly entries = new Map<K, number>();
  readonly maxSize: number;
  constructor(maxSize = MAX_MEASURED_CACHE_SIZE) {
    this.maxSize = Math.max(1, maxSize);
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
    if (prev !== undefined) this.entries.delete(key);
    else if (this.entries.size >= this.maxSize) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, value);
    return true;
  }
  prune(validKeys: ReadonlySet<K>) {
    for (const k of this.entries.keys()) {
      if (!validKeys.has(k)) this.entries.delete(k);
    }
  }
  clear() {
    this.entries.clear();
  }
}

function buildTracks(
  tracks: readonly GridTrackInput[] | undefined,
  count: number | undefined,
  defaultSize: number,
  label: 'col' | 'row'
): readonly AxisTrack[] {
  if (tracks !== undefined) {
    return tracks.map((t) => ({
      key: t.key,
      measured: Boolean(t.measured),
      pageBreakPush: 0,
      size: t.size ?? t.estimatedSize ?? defaultSize,
    }));
  }
  const id = nextSyntheticGridId;
  nextSyntheticGridId += 1;
  return Array.from({ length: Math.max(0, count ?? 0) }, (_, i) => ({
    key: `grid:${id}:${label}:${i}`,
    measured: false,
    pageBreakPush: 0,
    size: defaultSize,
  }));
}

function makeAxis(
  tracks: readonly AxisTrack[],
  defaultSize: number,
  reqPinned: number,
  label: 'col' | 'row',
  paged: boolean
): GridAxis {
  const count = tracks.length;
  const pinned = Math.max(0, Math.min(count, reqPinned));
  const hm = new HeightMap(count);
  if (count > 0) {
    hm.reset(tracks.map((t) => t.size + (paged ? t.pageBreakPush : 0)));
  }
  return {
    count,
    defaultSize,
    hm,
    label,
    paged,
    pinned,
    pinnedSize: pinned > 0 ? hm.offsetOf(pinned) : 0,
    reqPinned,
    total: hm.totalHeight(),
    tracks,
  };
}

const rebuildAxis = (
  a: GridAxis,
  patch: Partial<
    Pick<GridAxis, 'defaultSize' | 'paged' | 'reqPinned' | 'tracks'>
  >
) =>
  makeAxis(
    patch.tracks ?? a.tracks,
    patch.defaultSize ?? a.defaultSize,
    patch.reqPinned ?? a.reqPinned,
    a.label,
    patch.paged ?? a.paged
  );

const trackStart = (a: GridAxis, idx: number) =>
  a.hm.offsetOf(idx) +
  (a.paged && idx >= 0 && idx < a.count ? a.tracks[idx].pageBreakPush : 0);

function visibleIndexRange(
  hm: HeightMap,
  total: number,
  viewStart: number,
  viewEnd: number,
  minIdx: number,
  overscan: number
) {
  if (total === 0 || minIdx >= total) return { end: -1, start: 0 };
  const rawStart = Math.max(minIdx, hm.indexAt(viewStart));
  const rawEnd = Math.max(
    rawStart,
    hm.indexAt(Math.max(viewStart, viewEnd - 1))
  );
  const os = Math.max(0, overscan);
  return {
    end: Math.min(total - 1, rawEnd + os),
    start: Math.max(minIdx, rawStart - os),
  };
}

function computeAxisWindow(
  a: GridAxis,
  scroll: number,
  viewportSize: number,
  overscan: number,
  retained: ReadonlySet<number>
) {
  const viewStart = a.pinnedSize + Math.max(0, scroll);
  const range = visibleIndexRange(
    a.hm,
    a.count,
    viewStart,
    viewStart + Math.max(1, viewportSize - a.pinnedSize),
    a.pinned,
    overscan
  );
  const set = new Set<number>(retained);
  for (let i = 0; i < a.pinned; i += 1) set.add(i);
  for (let i = range.start; i <= range.end; i += 1) set.add(i);
  const mounted = Object.freeze([...set].sort((x, y) => x - y));

  const segments: GridTrackSegment[] = [];
  const missingRanges: GridMissingRange[] = [];
  let cursor = 0;
  const pushMissing = (start: number, end: number, nextOff: number) => {
    const offset = a.hm.offsetOf(start);
    const m: GridMissingRange = Object.freeze({
      end,
      offset,
      size: Math.max(0, nextOff - offset),
      start,
    });
    missingRanges.push(m);
    segments.push(Object.freeze({ ...m, kind: 'missing' as const }));
  };
  for (const idx of mounted) {
    if (idx < cursor || idx >= a.count) continue;
    if (idx > cursor) pushMissing(cursor, idx - 1, a.hm.offsetOf(idx));
    const t = a.tracks[idx];
    segments.push(
      Object.freeze({
        index: idx,
        key: t.key,
        kind: 'mounted' as const,
        pageBreakPush: a.paged ? t.pageBreakPush : 0,
        size: t.size,
        start: trackStart(a, idx),
      })
    );
    cursor = idx + 1;
  }
  if (cursor < a.count) pushMissing(cursor, a.count - 1, a.total);
  return {
    end: range.end,
    missingRanges: Object.freeze(missingRanges),
    mounted,
    segments: Object.freeze(segments),
    start: range.start,
  };
}

function alignAxisScroll(
  a: GridAxis,
  index: number,
  start: number,
  end: number,
  size: number,
  scroll: number,
  viewportSize: number,
  align: 'auto' | 'center' | 'end' | 'start'
): number {
  const cur = Number.isFinite(scroll) ? Math.max(0, scroll) : 0;
  const body = Math.max(1, viewportSize - a.pinnedSize);
  let target = cur;
  if (index >= a.pinned) {
    const relStart = Math.max(0, start - a.pinnedSize);
    const relEnd = Math.max(relStart, end - a.pinnedSize);
    if (align === 'start') target = relStart;
    else if (align === 'end') target = Math.max(0, relEnd - body);
    else if (align === 'center') {
      target = Math.max(0, relStart - (body - size) / 2);
    } else if (relStart < cur) target = relStart;
    else if (relEnd > cur + body) target = Math.max(0, relEnd - body);
  }
  return Math.min(Math.max(0, a.total - viewportSize), Math.max(0, target));
}

function updateAxisMeasured<T>(
  a: GridAxis,
  updates: readonly T[],
  getFields: (u: T) => readonly [number, GridTrackKey, number]
): GridAxis | null {
  if (!updates.length) return null;
  let changed = false;
  const next = a.tracks.slice();
  for (const u of updates) {
    const [idx, key, size] = getFields(u);
    const cur = next[idx];
    if (
      cur?.key === key &&
      Number.isFinite(size) &&
      size > 0 &&
      (!cur.measured || cur.size !== size)
    ) {
      next[idx] = { ...cur, measured: true, size };
      changed = true;
    }
  }
  return changed ? rebuildAxis(a, { tracks: next }) : null;
}

const withDefaultSize = (a: GridAxis, defaultSize: number) =>
  defaultSize === a.defaultSize
    ? null
    : rebuildAxis(a, {
        defaultSize,
        tracks: a.tracks.map((t) =>
          t.measured ? t : { ...t, size: defaultSize }
        ),
      });

const spliceAxis = (
  a: GridAxis,
  start: number,
  del: number,
  insert?: readonly GridTrackInput[]
) => {
  const tracks = a.tracks.slice();
  tracks.splice(
    start,
    del,
    ...(insert ? buildTracks(insert, undefined, a.defaultSize, a.label) : [])
  );
  return rebuildAxis(a, { tracks });
};

function createGridWindowMapInstance(
  rowAxis: GridAxis,
  colAxis: GridAxis,
  spans: readonly GridCellSpan[]
): GridWindowMap {
  const inBounds = (r: number, c: number) =>
    Number.isInteger(r) &&
    Number.isInteger(c) &&
    r >= 0 &&
    c >= 0 &&
    r < rowAxis.count &&
    c < colAxis.count;

  const findSpan = (r: number, c: number) =>
    spans.find(
      (s) =>
        r >= s.row &&
        r < s.row + s.rowSpan &&
        c >= s.col &&
        c < s.col + s.colSpan
    ) ?? null;

  const cellRect = (row: number, col: number): GridCellRect | null => {
    if (!inBounds(row, col)) return null;
    const span = findSpan(row, col);
    const originRow = span ? span.row : row;
    const originCol = span ? span.col : col;
    const rowSpan = span
      ? Math.min(span.rowSpan, rowAxis.count - originRow)
      : 1;
    const colSpan = span
      ? Math.min(span.colSpan, colAxis.count - originCol)
      : 1;
    const top = trackStart(rowAxis, originRow);
    const bottom = rowAxis.hm.offsetOf(originRow + rowSpan);
    const left = colAxis.hm.offsetOf(originCol);
    const right = colAxis.hm.offsetOf(originCol + colSpan);
    return Object.freeze({
      bottom,
      col: originCol,
      colSpan,
      height: Math.max(0, bottom - top),
      left,
      measured:
        rowAxis.tracks[originRow].measured &&
        colAxis.tracks[originCol].measured,
      right,
      row: originRow,
      rowSpan,
      top,
      width: Math.max(0, right - left),
    });
  };

  const gridMap: GridWindowMap = Object.freeze({
    applyRowPageBreakPushes: (updates, paged = true) => {
      let changed = paged !== rowAxis.paged;
      const nextRows = rowAxis.tracks.map((track, idx) => {
        const u = updates.find((x) => x.index === idx && x.key === track.key);
        if (!u || u.pageBreakPush === track.pageBreakPush) return track;
        changed = true;
        return { ...track, pageBreakPush: u.pageBreakPush };
      });
      return changed
        ? createGridWindowMapInstance(
            makeAxis(
              nextRows,
              rowAxis.defaultSize,
              rowAxis.reqPinned,
              'row',
              paged
            ),
            colAxis,
            spans
          )
        : gridMap;
    },
    cellAtPoint: (x, y) => {
      if (!rowAxis.count || !colAxis.count) return null;
      const r = rowAxis.hm.indexAt(Math.max(0, y));
      const c = colAxis.hm.indexAt(Math.max(0, x));
      if (!inBounds(r, c)) return null;
      const s = findSpan(r, c);
      return Object.freeze({ col: s ? s.col : c, row: s ? s.row : r });
    },
    cellRect,
    colCount: colAxis.count,
    colKeyAt: (col) => colAxis.tracks[col]?.key ?? null,
    colWidthAt: (col) => colAxis.tracks[col]?.size ?? colAxis.defaultSize,
    defaultColWidth: colAxis.defaultSize,
    defaultRowHeight: rowAxis.defaultSize,
    pagedRows: rowAxis.paged,
    pinnedCols: colAxis.pinned,
    pinnedRows: rowAxis.pinned,
    rowCount: rowAxis.count,
    rowHeightAt: (row) => rowAxis.tracks[row]?.size ?? rowAxis.defaultSize,
    rowKeyAt: (row) => rowAxis.tracks[row]?.key ?? null,
    scrollTargetForCell: (row, col, vp) => {
      const rect = cellRect(row, col);
      if (!rect) return null;
      const align = vp.align ?? 'auto';
      return Object.freeze({
        scrollLeft: alignAxisScroll(
          colAxis,
          rect.col,
          rect.left,
          rect.right,
          rect.width,
          vp.scrollLeft,
          vp.viewportWidth,
          align
        ),
        scrollTop: alignAxisScroll(
          rowAxis,
          rect.row,
          rect.top,
          rect.bottom,
          rect.height,
          vp.scrollTop,
          vp.viewportHeight,
          align
        ),
      });
    },
    setColsMeasured: (updates) => {
      const next = updateAxisMeasured(colAxis, updates, (u) => [
        u.col,
        u.expectedKey,
        u.width,
      ]);
      return next ? createGridWindowMapInstance(rowAxis, next, spans) : gridMap;
    },
    setDefaultColWidth: (width) => {
      const next = withDefaultSize(colAxis, width);
      return next ? createGridWindowMapInstance(rowAxis, next, spans) : gridMap;
    },
    setDefaultRowHeight: (height) => {
      const next = withDefaultSize(rowAxis, height);
      return next ? createGridWindowMapInstance(next, colAxis, spans) : gridMap;
    },
    setPinned: (nextRows, nextCols) =>
      nextRows === rowAxis.reqPinned && nextCols === colAxis.reqPinned
        ? gridMap
        : createGridWindowMapInstance(
            makeAxis(
              rowAxis.tracks,
              rowAxis.defaultSize,
              nextRows,
              'row',
              rowAxis.paged
            ),
            makeAxis(
              colAxis.tracks,
              colAxis.defaultSize,
              nextCols,
              'col',
              false
            ),
            spans
          ),
    setRowsMeasured: (updates) => {
      const next = updateAxisMeasured(rowAxis, updates, (u) => [
        u.row,
        u.expectedKey,
        u.height,
      ]);
      return next ? createGridWindowMapInstance(next, colAxis, spans) : gridMap;
    },
    setSpans: (nextSpans) =>
      createGridWindowMapInstance(rowAxis, colAxis, nextSpans),
    spliceCols: (start, del, insert) =>
      createGridWindowMapInstance(
        rowAxis,
        spliceAxis(colAxis, start, del, insert),
        spans
      ),
    spliceRows: (start, del, insert) =>
      createGridWindowMapInstance(
        spliceAxis(rowAxis, start, del, insert),
        colAxis,
        spans
      ),
    totalHeight: rowAxis.total,
    totalWidth: colAxis.total,
    window: (vp) => {
      const retRows = new Set<number>();
      const retCols = new Set<number>();
      for (const cell of vp.retainedCells ?? []) {
        if (!inBounds(cell.row, cell.col)) continue;
        const s = findSpan(cell.row, cell.col);
        retRows.add(s ? s.row : cell.row);
        retCols.add(s ? s.col : cell.col);
      }
      const rWin = computeAxisWindow(
        rowAxis,
        vp.scrollTop,
        vp.viewportHeight,
        vp.rowOverscan ?? 2,
        retRows
      );
      const cWin = computeAxisWindow(
        colAxis,
        vp.scrollLeft,
        vp.viewportWidth,
        vp.colOverscan ?? 1,
        retCols
      );
      const spanningCells: GridSpanIntersection[] = [];
      for (const s of spans) {
        const visibleRowStart = Math.max(s.row, rWin.start);
        const visibleRowEnd = Math.min(s.row + s.rowSpan - 1, rWin.end);
        const visibleColStart = Math.max(s.col, cWin.start);
        const visibleColEnd = Math.min(s.col + s.colSpan - 1, cWin.end);
        if (
          visibleRowEnd >= visibleRowStart &&
          visibleColEnd >= visibleColStart
        ) {
          spanningCells.push(
            Object.freeze({
              ...s,
              visibleColEnd,
              visibleColStart,
              visibleRowEnd,
              visibleRowStart,
            })
          );
        }
      }
      return Object.freeze({
        colEnd: cWin.end,
        colSegments: cWin.segments,
        colStart: cWin.start,
        missingColRanges: cWin.missingRanges,
        missingRowRanges: rWin.missingRanges,
        mountedCols: cWin.mounted,
        mountedRows: rWin.mounted,
        pinnedCols: colAxis.pinned,
        pinnedHeight: rowAxis.pinnedSize,
        pinnedRows: rowAxis.pinned,
        pinnedWidth: colAxis.pinnedSize,
        rowEnd: rWin.end,
        rowSegments: rWin.segments,
        rowStart: rWin.start,
        spanningCells: Object.freeze(spanningCells),
        totalCols: colAxis.count,
        totalHeight: rowAxis.total,
        totalRows: rowAxis.count,
        totalWidth: colAxis.total,
      });
    },
  });

  return gridMap;
}

/** Create an immutable 2D `GridWindowMap` for virtualized tables and sheets. */
export function createGridWindowMap(
  options: CreateGridWindowMapOptions
): GridWindowMap {
  const rowH = options.defaultRowHeight ?? DEFAULT_ROW_HEIGHT;
  const colW = options.defaultColWidth ?? DEFAULT_COL_WIDTH;
  return createGridWindowMapInstance(
    makeAxis(
      buildTracks(options.rows, options.rowCount, rowH, 'row'),
      rowH,
      options.pinnedRows ?? 0,
      'row',
      false
    ),
    makeAxis(
      buildTracks(options.cols, options.colCount, colW, 'col'),
      colW,
      options.pinnedCols ?? 0,
      'col',
      false
    ),
    options.spans ?? []
  );
}

const sameCell = (a: GridCellCoord | null, b: GridCellCoord | null) =>
  a === b || (a !== null && b !== null && a.row === b.row && a.col === b.col);

const applyMeasured = (
  items: readonly GridTrackInput[] | undefined,
  cache: BoundedSizeCache<GridTrackKey> | null
) =>
  items?.map((item) => {
    const m = cache?.get(item.key);
    return m !== undefined ? { ...item, measured: true, size: m } : item;
  });

const mergeViewport = (prev: ScrollViewport, next: ScrollViewport) =>
  prev.scrollTop === next.scrollTop &&
  prev.scrollLeft === next.scrollLeft &&
  prev.viewportHeight === next.viewportHeight &&
  prev.viewportWidth === next.viewportWidth
    ? prev
    : next;

const clampViewport = (
  left: number,
  top: number,
  height: number,
  width: number
): ScrollViewport => ({
  scrollLeft: Math.max(0, left),
  scrollTop: Math.max(0, top),
  viewportHeight: Math.max(1, height),
  viewportWidth: Math.max(1, width),
});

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

  const boundaryPrefix = `grid-window:${useId()}`;
  const rowScroller = rowScrollElement ?? scrollElement;
  const colScroller = colScrollElement ?? scrollElement;
  const [internalActive, setInternalActive] = useState<GridCellCoord | null>(
    null
  );
  const [composingCell, setComposingCell] = useState<GridCellCoord | null>(
    null
  );
  const activeCell =
    controlledActiveCell !== undefined ? controlledActiveCell : internalActive;

  const setActiveCell = useCallback(
    (next: GridCellCoord | null) => {
      if (controlledActiveCell === undefined) {
        setInternalActive((prev) => (sameCell(prev, next) ? prev : next));
      }
      onActiveCellChange?.(next);
    },
    [controlledActiveCell, onActiveCellChange]
  );

  const cachesRef = useRef<{
    col: BoundedSizeCache<GridTrackKey> | null;
    row: BoundedSizeCache<GridTrackKey> | null;
  }>({ col: null, row: null });
  const [measureVersion, setMeasureVersion] = useState(0);

  useEffect(() => {
    if (rows) cachesRef.current.row?.prune(new Set(rows.map((r) => r.key)));
    if (cols) cachesRef.current.col?.prune(new Set(cols.map((c) => c.key)));
  }, [cols, rows]);
  useEffect(
    () => () => {
      cachesRef.current.row?.clear();
      cachesRef.current.col?.clear();
    },
    []
  );

  const map = useMemo<GridWindowMap>(
    () =>
      createGridWindowMap({
        ...(colCount !== undefined && { colCount }),
        ...(cols !== undefined && {
          cols: applyMeasured(cols, cachesRef.current.col),
        }),
        defaultColWidth,
        defaultRowHeight,
        pinnedCols,
        pinnedRows,
        ...(rowCount !== undefined && { rowCount }),
        ...(rows !== undefined && {
          rows: applyMeasured(rows, cachesRef.current.row),
        }),
        ...(spans !== undefined && { spans }),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Explicit layout/range primitives avoid re-rendering on outer options object identity.
    [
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
    ]
  );

  const [scrollState, setScrollState] = useState<ScrollViewport>(() =>
    clampViewport(
      colScroller?.scrollLeft ?? 0,
      rowScroller?.scrollTop ?? 0,
      rowScroller?.clientHeight || DEFAULT_VIEWPORT_HEIGHT,
      colScroller?.clientWidth || DEFAULT_VIEWPORT_WIDTH
    )
  );

  useIsomorphicLayoutEffect(() => {
    const targets = enabled
      ? [
          ...new Set(
            [rowScroller, colScroller].filter((x): x is HTMLElement =>
              Boolean(x)
            )
          ),
        ]
      : [];
    if (!targets.length) return undefined;
    const readViewport = () =>
      setScrollState((prev) =>
        mergeViewport(
          prev,
          clampViewport(
            colScroller ? colScroller.scrollLeft : prev.scrollLeft,
            rowScroller ? rowScroller.scrollTop : prev.scrollTop,
            rowScroller?.clientHeight || DEFAULT_VIEWPORT_HEIGHT,
            colScroller?.clientWidth || DEFAULT_VIEWPORT_WIDTH
          )
        )
      );
    readViewport();
    const ac = new AbortController();
    for (const t of targets) {
      t.addEventListener('scroll', readViewport, {
        passive: true,
        signal: ac.signal,
      });
    }
    return () => ac.abort();
  }, [colScroller, enabled, rowScroller]);

  const snapshot = useMemo<GridWindowSnapshot>(() => {
    const retained = [
      ...(activeCell ? [activeCell] : []),
      ...(composingCell ? [composingCell] : []),
      ...(retainedCells ?? []),
    ];
    return map.window(
      enabled
        ? { colOverscan, retainedCells: retained, rowOverscan, ...scrollState }
        : {
            colOverscan: map.colCount,
            retainedCells: retained,
            rowOverscan: map.rowCount,
            scrollLeft: 0,
            scrollTop: 0,
            viewportHeight: Math.max(1, map.totalHeight),
            viewportWidth: Math.max(1, map.totalWidth),
          }
    );
  }, [
    activeCell,
    colOverscan,
    composingCell,
    enabled,
    map,
    retainedCells,
    rowOverscan,
    scrollState,
  ]);

  const onWindowChangeRef = useRef(onWindowChange);
  useIsomorphicLayoutEffect(() => {
    onWindowChangeRef.current = onWindowChange;
  }, [onWindowChange]);
  useEffect(() => {
    onWindowChangeRef.current?.(snapshot);
  }, [snapshot]);

  useIsomorphicLayoutEffect(() => {
    const el = tableRef?.current;
    if (!el) return undefined;
    el.setAttribute('data-editor-grid-virtualized', 'true');
    return () => el.removeAttribute('data-editor-grid-virtualized');
  }, [tableRef]);

  const stable = useMemo(() => {
    const measure = (axis: 'col' | 'row', key: GridTrackKey, size: number) => {
      if (!Number.isFinite(size) || size <= 0) return;
      cachesRef.current[axis] ??= new BoundedSizeCache(MAX_MEASURED_CACHE_SIZE);
      if (cachesRef.current[axis].set(key, size)) {
        setMeasureVersion((v) => v + 1);
      }
    };
    const spacer = (
      axis: 'col' | 'row',
      range: GridMissingRange
    ): GridSpacerDOMProps => ({
      'aria-hidden': true,
      contentEditable: false,
      'data-editor-dom-coverage-boundary': `${boundaryPrefix}:${axis}:${range.start}-${range.end}`,
      'data-editor-dom-coverage-edge': 'owner',
      'data-editor-root-chrome-ignore': 'true',
      'data-editor-viewport-boundary': 'true',
      'data-editor-viewport-spacer': 'true',
      style: axis === 'row' ? { height: range.size } : { width: range.size },
    });
    return {
      getColSpacerProps: (r: GridMissingRange) => spacer('col', r),
      getRowProps: (row: number): GridRowDOMProps => ({
        'aria-rowindex': row + 1,
      }),
      getRowSpacerProps: (r: GridMissingRange) => spacer('row', r),
      measureCol: (_c: number, k: GridTrackKey, w: number) =>
        measure('col', k, w),
      measureRow: (_r: number, k: GridTrackKey, h: number) =>
        measure('row', k, h),
      setScrollWindow: (vp: ScrollViewport) => {
        const clamped = clampViewport(
          vp.scrollLeft,
          vp.scrollTop,
          vp.viewportHeight,
          vp.viewportWidth
        );
        setScrollState((prev) => mergeViewport(prev, clamped));
      },
    };
  }, [boundaryPrefix]);

  return useMemo<UseGridWindowResult>(() => {
    const isCellEditable = (row: number, col: number) =>
      activeCell !== null && activeCell.row === row && activeCell.col === col;
    return {
      ...stable,
      activeCell,
      composingCell,
      getCellProps: (row, col) => {
        const rect = map.cellRect(row, col);
        const r = rect ? rect.row : row;
        const c = rect ? rect.col : col;
        return {
          'aria-colindex': c + 1,
          ...(rect && rect.colSpan > 1 && { 'aria-colspan': rect.colSpan }),
          'aria-rowindex': r + 1,
          ...(rect && rect.rowSpan > 1 && { 'aria-rowspan': rect.rowSpan }),
          'data-editor-grid-cell': `${r}:${c}`,
          ...(isCellEditable(r, c) && {
            'data-editor-grid-cell-editing': 'true' as const,
          }),
          onBlur: noopHandler,
          onCompositionEnd: () => setComposingCell(null),
          onCompositionStart: () => setComposingCell({ col: c, row: r }),
          onFocus: () => setActiveCell({ col: c, row: r }),
          onKeyDown: noopHandler,
          onPointerDown: () => setActiveCell({ col: c, row: r }),
        };
      },
      getGridProps: () => ({
        'aria-colcount': map.colCount,
        'aria-rowcount': map.rowCount,
        'data-editor-grid-virtualized': 'true',
      }),
      isCellEditable,
      map,
      scrollToCell: (row, col, align = 'auto') => {
        const target = map.scrollTargetForCell(row, col, {
          align,
          ...scrollState,
        });
        if (!target) return false;
        if (rowScroller) rowScroller.scrollTop = target.scrollTop;
        if (colScroller) colScroller.scrollLeft = target.scrollLeft;
        stable.setScrollWindow({ ...scrollState, ...target });
        return true;
      },
      setActiveCell,
      window: snapshot,
    };
  }, [
    activeCell,
    colScroller,
    composingCell,
    map,
    rowScroller,
    scrollState,
    setActiveCell,
    snapshot,
    stable,
  ]);
}

const toRangeSummary = ({
  bottomSpacerHeight,
  endIndex,
  startIndex,
  topSpacerHeight,
  totalHeight,
}: SparseHeightMapViewportState): HeightMapViewportRange =>
  Object.freeze({
    bottomSpacerHeight,
    endIndex,
    startIndex,
    topSpacerHeight,
    totalHeight,
  });

/** Headless sparse height-map viewport controller backed by `HeightMap` (O(log N) scroll/measure). */
export function createSparseHeightMapViewport(
  options: SparseHeightMapViewportOptions
): SparseHeightMapViewportController {
  const { onViewportRangeChange, overscan = 4, source } = options;
  const fallback = Math.max(
    1,
    options.estimatedBlockSize ?? source.defaultBlockHeight ?? 32
  );
  const hm = new HeightMap();
  const measured = new BoundedSizeCache<number>(MAX_MEASURED_CACHE_SIZE);
  const listeners = new Set<() => void>();
  let scrollTop = 0;
  let viewportHeight = fallback * 16;

  const heightOf = (i: number) => {
    const m = measured.get(i);
    if (m !== undefined) return m;
    const h = source.getHeightHint(i);
    return h !== undefined && Number.isFinite(h) && h > 0
      ? h
      : (source.defaultBlockHeight ?? fallback);
  };

  const syncHeightMap = () => {
    const total = Math.max(0, source.totalCount);
    const prev = hm.length;
    if (total === 0) {
      if (prev > 0) hm.reset([]);
      measured.clear();
    } else if (prev === 0) {
      hm.reset(Array.from({ length: total }, (_, i) => heightOf(i)));
    } else if (total > prev) {
      hm.splice(
        prev,
        0,
        Array.from({ length: total - prev }, (_, i) => heightOf(prev + i))
      );
    } else if (total < prev) {
      hm.splice(total, prev - total, []);
    }
  };

  const computeState = (): SparseHeightMapViewportState => {
    const totalCount = hm.length;
    if (!totalCount) {
      return Object.freeze({
        bottomSpacerHeight: 0,
        endIndex: -1,
        startIndex: 0,
        topSpacerHeight: 0,
        totalCount: 0,
        totalHeight: 0,
      });
    }
    const totalHeight = hm.totalHeight();
    const clampedTop = Math.max(0, Math.min(totalHeight, scrollTop));
    const { end: endIndex, start: startIndex } = visibleIndexRange(
      hm,
      totalCount,
      clampedTop,
      Math.min(totalHeight, clampedTop + Math.max(1, viewportHeight)),
      0,
      overscan
    );
    return Object.freeze({
      bottomSpacerHeight: Math.max(0, totalHeight - hm.offsetOf(endIndex + 1)),
      endIndex,
      startIndex,
      topSpacerHeight: hm.offsetOf(startIndex),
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
      onViewportRangeChange?.(toRangeSummary(next));
      for (const fn of [...listeners]) fn();
    }
    return next;
  };

  let sourceUnsub: (() => void) | null = null;
  const attach = () => {
    sourceUnsub ??= source.subscribe(() => {
      syncHeightMap();
      emit(computeState());
    });
  };
  const detach = () => {
    sourceUnsub?.();
    sourceUnsub = null;
  };

  if (onViewportRangeChange) {
    attach();
    onViewportRangeChange(toRangeSummary(current));
  }

  return Object.freeze({
    destroy: () => {
      detach();
      listeners.clear();
      measured.clear();
      hm.reset([]);
    },
    getHeightMap: () => hm,
    measureBlock: (index, height) => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= hm.length ||
        !Number.isFinite(height) ||
        height <= 0 ||
        !measured.set(index, height)
      ) {
        return;
      }
      hm.setHeight(index, height);
      emit(computeState());
    },
    scrollToIndex: (index) => {
      if (!hm.length) return 0;
      const y = hm.offsetOf(
        Math.max(0, Math.min(hm.length - 1, Math.floor(index)))
      );
      scrollTop = y;
      emit(computeState());
      return y;
    },
    setScrollWindow: (top, height) => {
      scrollTop = Math.max(0, Number.isFinite(top) ? top : 0);
      viewportHeight = Math.max(
        1,
        Number.isFinite(height) ? height : viewportHeight
      );
      return emit(computeState());
    },
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      attach();
      return () => {
        listeners.delete(listener);
        if (!listeners.size && !onViewportRangeChange) detach();
      };
    },
    syncFromSource: () => {
      syncHeightMap();
      return emit(computeState());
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

  useEffect(() => () => controller.destroy(), [controller]);

  const snap = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot
  );

  useEffect(() => {
    if (snap.totalCount > 0 && snap.endIndex >= snap.startIndex) {
      onRangeRef.current?.(toRangeSummary(snap));
    }
  }, [snap]);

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

const NOOP_UNMOUNT = () => {};
const NOOP_MOUNT = () => NOOP_UNMOUNT;

/** Configuration for the automatic `virtualized()` viewport residency `ViewFeature`. */
export interface VirtualizedFeatureOptions {
  readonly estimatedBlockSize?: number;
  readonly overscan?: number;
  readonly viewportHeightPx?: number;
}

/**
 * Opt-in `ViewFeature` enabling viewport virtualization and unmounted-boundary coordination.
 * Bundles its internal slot-view engine so callers opt in with `<PlateView features={[virtualized()]} />`
 * and non-virtualized apps pay 0 B.
 */
export function virtualized(options?: VirtualizedFeatureOptions): ViewFeature {
  registerFullPlateView();
  return {
    createHiddenBoundaryRegistry,
    mount: NOOP_MOUNT,
    mountOptions: {
      boundaryController: attachLazyUnmountedBoundaryController,
      ...(options?.estimatedBlockSize !== undefined
        ? { estimatedBlockSize: options.estimatedBlockSize }
        : {}),
      interactions: attachViewInteractions,
      ...(options?.overscan !== undefined
        ? { overscan: options.overscan }
        : {}),
      slotView: createToroidalSlotView,
      ...(options?.viewportHeightPx !== undefined
        ? { viewportHeightPx: options.viewportHeightPx }
        : {}),
      virtualize: true,
    },
    name: 'virtualized',
    optionsKey: 'default',
  };
}

export { toroidal };
