import {
  type CSSProperties,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import { createSignal } from '../../../core/signal';

/** A row or a column of a grid. */
export interface GridTrackInput {
  readonly key: string;
  /** Pixels. The default size until it is measured when omitted. */
  readonly size?: number | undefined;
}
/** Zero-based row and column coordinates of a cell in a virtualized grid. */
export interface GridCellCoord {
  readonly row: number;
  readonly col: number;
}
/** Rows or columns that are not on the page, from `start` up to but not including `end`. */
export interface GridMissingRange {
  readonly start: number;
  readonly end: number;
  readonly size: number;
}
/** Either a mounted track entry or a collapsed unmounted range along a grid axis. */
export type GridTrackSegment =
  | Readonly<{
      kind: 'mounted';
      index: number;
      key: string;
      /** Pixels before it. */
      start: number;
      size: number;
    }>
  | (GridMissingRange & Readonly<{ kind: 'missing' }>);
/** Viewport alignment target used when scrolling a virtualized grid cell into view. */
export type GridAlign = 'auto' | 'center' | 'end' | 'start';

/** Configuration options for the useGridWindow 2D virtualization hook. */
export interface UseGridWindowOptions {
  readonly rows: readonly GridTrackInput[];
  readonly cols: readonly GridTrackInput[];
  /** The element that scrolls. The grid starts at its top. */
  readonly scrollElement: HTMLElement | null;
  readonly defaultRowHeight?: number;
  readonly defaultColWidth?: number;
  /** How many rows at the top stay in view, such as a header. */
  readonly pinnedRows?: number;
  readonly pinnedCols?: number;
  /** How many rows are mounted before and after the visible ones. */
  readonly rowOverscan?: number;
  readonly colOverscan?: number;
  /** The cell with the focus. It stays mounted. */
  readonly activeCell?: GridCellCoord | null;
  /** Other cells that stay mounted, such as one with an open menu. */
  readonly retainedCells?: readonly GridCellCoord[];
}
/** Sizes of all rows and columns, mounted or not. */
export interface GridMap {
  readonly rowCount: number;
  readonly colCount: number;
  readonly totalHeight: number;
  readonly totalWidth: number;
  rowKeyAt(row: number): string | null;
  colKeyAt(col: number): string | null;
  rowHeightAt(row: number): number;
  colWidthAt(col: number): number;
}
/** Mounted row and column indices and axis segments for the current grid viewport. */
export interface GridWindow {
  readonly rowSegments: readonly GridTrackSegment[];
  readonly colSegments: readonly GridTrackSegment[];
  readonly mountedRows: readonly number[];
  readonly mountedCols: readonly number[];
}
/** ARIA grid count attributes applied to the virtualized grid container element. */
export type GridContainerDOMProps = Readonly<{
  'aria-colcount': number;
  'aria-rowcount': number;
}>;
/** ARIA row-index attribute applied to a mounted virtualized grid row. */
export type GridRowDOMProps = Readonly<{ 'aria-rowindex': number }>;
/** ARIA row and column index attributes applied to a mounted virtualized grid cell. */
export type GridCellDOMProps = GridRowDOMProps &
  Readonly<{ 'aria-colindex': number }>;
/** Non-interactive spacer element attributes representing collapsed unmounted grid tracks. */
export type GridSpacerDOMProps = Readonly<{
  'aria-hidden': true;
  contentEditable: false;
  style: CSSProperties;
}>;
/** Grid layout map, visible window, DOM prop helpers, measurement callbacks, and scroll API. */
export interface UseGridWindowResult {
  readonly map: GridMap;
  readonly window: GridWindow;
  getGridProps(): GridContainerDOMProps;
  getRowProps(row: number): GridRowDOMProps;
  getCellProps(row: number, col: number): GridCellDOMProps;
  /** For an element in place of rows that are not on the page. */
  getRowSpacerProps(range: GridMissingRange): GridSpacerDOMProps;
  getColSpacerProps(range: GridMissingRange): GridSpacerDOMProps;
  /** Tells the height that a row has on the page. */
  measureRow(key: string, height: number): void;
  measureCol(key: string, width: number): void;
  /** Scrolls to a cell, also when it is not on the page. False when there is no such cell. */
  scrollToCell(row: number, col: number, align?: GridAlign): boolean;
}

interface Axis {
  readonly tracks: readonly GridTrackInput[];
  /** Pixels before each track, and all of them at the end. */
  readonly offsets: readonly number[];
  readonly pinned: number;
  readonly overscan: number;
}
type Sizes = ReadonlyMap<string, number>;
function axisOf(
  tracks: readonly GridTrackInput[],
  measured: Sizes,
  fallback: number,
  pinned: number,
  overscan: number
): Axis {
  const offsets = [0];
  let end = 0;
  for (const { key, size } of tracks) {
    end += Math.max(0, measured.get(key) ?? size ?? fallback);
    offsets.push(end);
  }
  return {
    tracks,
    offsets,
    pinned: Math.min(pinned, tracks.length),
    overscan,
  };
}
/** The track at a place, by halves. */
function indexAt({ offsets, tracks }: Axis, place: number): number {
  let low = 0;
  let high = tracks.length;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if ((offsets[middle] ?? 0) <= place) low = middle;
    else high = middle;
  }
  return low;
}
const offsetAt = ({ offsets }: Axis, index: number) => offsets[index] ?? 0;
/** The tracks to mount for a part of the axis, without the pinned ones. */
function rangeOf(axis: Axis, from: number, size: number): [number, number] {
  const { tracks, pinned, overscan } = axis;
  if (!tracks.length) return [0, 0];
  const first = indexAt(axis, from + offsetAt(axis, pinned));
  const last = indexAt(axis, from + size);
  return [
    Math.max(pinned, first - overscan),
    Math.min(tracks.length, last + 1 + overscan),
  ];
}
function segmentsOf(
  axis: Axis,
  [start, end]: readonly [number, number],
  retained: readonly number[]
): readonly GridTrackSegment[] {
  const { tracks, pinned } = axis;
  const mounted = new Set<number>();
  for (let at = 0; at < pinned; at += 1) mounted.add(at);
  for (let at = start; at < end; at += 1) mounted.add(at);
  for (const at of retained) if (tracks[at]) mounted.add(at);
  const segments: GridTrackSegment[] = [];
  let next = 0;
  const skipTo = (index: number) => {
    if (index === next) return;
    segments.push({
      kind: 'missing',
      start: next,
      end: index,
      size: offsetAt(axis, index) - offsetAt(axis, next),
    });
  };
  for (const index of [...mounted].sort((a, b) => a - b)) {
    skipTo(index);
    next = index + 1;
    const place = offsetAt(axis, index);
    segments.push({
      kind: 'mounted',
      index,
      key: tracks[index]?.key ?? '',
      start: place,
      size: offsetAt(axis, next) - place,
    });
  }
  skipTo(tracks.length);
  return segments;
}
const mountedIn = (segments: readonly GridTrackSegment[]) =>
  segments.flatMap((each) => (each.kind === 'mounted' ? each.index : []));
/** Where to scroll so that a track shows. */
function scrollFor(
  axis: Axis,
  index: number,
  now: number,
  size: number,
  align: GridAlign
): number {
  if (index < axis.pinned) return now;
  const pinned = offsetAt(axis, axis.pinned);
  const start = offsetAt(axis, index) - pinned;
  const end = offsetAt(axis, index + 1) - size;
  if (align === 'start' || (align === 'auto' && start < now)) return start;
  if (align === 'center') return Math.max(0, (start + end) / 2);
  // A track larger than the view shows its start.
  return align === 'end' || end > now ? Math.min(start, Math.max(0, end)) : now;
}

interface Viewport {
  readonly top: number;
  readonly left: number;
  readonly height: number;
  readonly width: number;
}
/** What a server draws, and a browser before it knows the element. */
const UNKNOWN: Viewport = { top: 0, left: 0, height: 800, width: 1280 };
function viewportOf(element: HTMLElement | null): Viewport {
  if (!element) return UNKNOWN;
  const { scrollTop, scrollLeft, clientHeight, clientWidth } = element;
  return {
    top: Math.max(0, scrollTop),
    // It counts down from zero where text runs from right to left.
    left: Math.abs(scrollLeft),
    height: clientHeight || UNKNOWN.height,
    width: clientWidth || UNKNOWN.width,
  };
}
/** The scroll place of an element. It reads the page only when that may have changed. */
function watch(element: HTMLElement | null) {
  const { tell, subscribe } = createSignal();
  let now = viewportOf(element);
  const update = () => {
    now = viewportOf(element);
    tell();
  };
  return {
    read: () => now,
    update,
    subscribe: (listener: () => void) => {
      const stop = subscribe(listener);
      const page = element?.ownerDocument.defaultView;
      const sizes = page && new page.ResizeObserver(update);
      if (element) sizes?.observe(element);
      element?.addEventListener('scroll', update, { passive: true });
      return () => {
        stop();
        sizes?.disconnect();
        element?.removeEventListener('scroll', update);
      };
    },
  };
}
/** Sizes that were measured, by key. A track that leaves and comes back still has its size. */
function useMeasured() {
  const [sizes, setSizes] = useState<Sizes>(() => new Map());
  const measure = useCallback((key: string, size: number) => {
    if (!(size > 0 && size < Infinity)) return;
    setSizes((all) =>
      all.get(key) === size ? all : new Map(all).set(key, size)
    );
  }, []);
  return [sizes, measure] as const;
}
const spacer = (style: CSSProperties): GridSpacerDOMProps => ({
  'aria-hidden': true,
  contentEditable: false,
  style,
});
const NONE: readonly GridCellCoord[] = [];

/**
 * Mounts the rows and columns of a large grid that show, and keeps the place of the others. The component renders again
 * only when scrolling brings other rows or columns in.
 */
export function useGridWindow({
  rows,
  cols,
  scrollElement,
  defaultRowHeight = 36,
  defaultColWidth = 160,
  pinnedRows = 0,
  pinnedCols = 0,
  rowOverscan = 2,
  colOverscan = 1,
  activeCell = null,
  retainedCells = NONE,
}: UseGridWindowOptions): UseGridWindowResult {
  const [heights, measureRow] = useMeasured();
  const [widths, measureCol] = useMeasured();
  const rowAxis = useMemo(
    () => axisOf(rows, heights, defaultRowHeight, pinnedRows, rowOverscan),
    [rows, heights, defaultRowHeight, pinnedRows, rowOverscan]
  );
  const colAxis = useMemo(
    () => axisOf(cols, widths, defaultColWidth, pinnedCols, colOverscan),
    [cols, widths, defaultColWidth, pinnedCols, colOverscan]
  );
  const viewport = useMemo(() => watch(scrollElement), [scrollElement]);
  const read = useCallback(() => {
    const { top, left, height, width } = viewport.read();
    return [
      ...rangeOf(rowAxis, top, height),
      ...rangeOf(colAxis, left, width),
    ].join(',');
  }, [viewport, rowAxis, colAxis]);
  const visible = useSyncExternalStore(viewport.subscribe, read, read);
  const window = useMemo<GridWindow>(() => {
    const [top = 0, bottom = 0, left = 0, right = 0] = visible
      .split(',')
      .map(Number);
    const kept = activeCell ? [...retainedCells, activeCell] : retainedCells;
    const rowSegments = segmentsOf(
      rowAxis,
      [top, bottom],
      kept.map(({ row }) => row)
    );
    const colSegments = segmentsOf(
      colAxis,
      [left, right],
      kept.map(({ col }) => col)
    );
    return {
      rowSegments,
      colSegments,
      mountedRows: mountedIn(rowSegments),
      mountedCols: mountedIn(colSegments),
    };
  }, [visible, rowAxis, colAxis, activeCell, retainedCells]);
  const map = useMemo<GridMap>(() => {
    const sizeIn = (axis: Axis, index: number) =>
      axis.tracks[index]
        ? offsetAt(axis, index + 1) - offsetAt(axis, index)
        : 0;
    return {
      rowCount: rowAxis.tracks.length,
      colCount: colAxis.tracks.length,
      totalHeight: offsetAt(rowAxis, rowAxis.tracks.length),
      totalWidth: offsetAt(colAxis, colAxis.tracks.length),
      rowKeyAt: (row) => rowAxis.tracks[row]?.key ?? null,
      colKeyAt: (col) => colAxis.tracks[col]?.key ?? null,
      rowHeightAt: (row) => sizeIn(rowAxis, row),
      colWidthAt: (col) => sizeIn(colAxis, col),
    };
  }, [rowAxis, colAxis]);
  const scrollToCell = useCallback(
    (row: number, col: number, align: GridAlign = 'auto') => {
      if (!scrollElement || !rowAxis.tracks[row] || !colAxis.tracks[col]) {
        return false;
      }
      const { top, left, height, width } = viewportOf(scrollElement);
      const { direction } = getComputedStyle(scrollElement);
      const side = direction === 'rtl' ? -1 : 1;
      scrollElement.scrollTo({
        top: scrollFor(rowAxis, row, top, height, align),
        left: scrollFor(colAxis, col, left, width, align) * side,
        behavior: 'instant',
      });
      viewport.update();
      return true;
    },
    [scrollElement, viewport, rowAxis, colAxis]
  );
  return {
    map,
    window,
    getGridProps: () => ({
      'aria-colcount': map.colCount,
      'aria-rowcount': map.rowCount,
    }),
    getRowProps: (row) => ({ 'aria-rowindex': row + 1 }),
    getCellProps: (row, col) => ({
      'aria-rowindex': row + 1,
      'aria-colindex': col + 1,
    }),
    getRowSpacerProps: ({ size }) => spacer({ height: size }),
    getColSpacerProps: ({ size }) => spacer({ width: size }),
    measureRow,
    measureCol,
    scrollToCell,
  };
}
