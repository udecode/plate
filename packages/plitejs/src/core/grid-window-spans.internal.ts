import type {
  GridCellSpan,
  GridMissingRange,
  GridSpanIntersection,
  GridTrackSegment,
} from './grid-window-map';
import type { HeightMap, HeightMapCoordinateMode } from './height-map';

export type IndexedSpan = Readonly<{
  col: number;
  colEnd: number;
  colSpan: number;
  row: number;
  rowEnd: number;
  rowSpan: number;
}>;

export type SpanIndex = Readonly<{
  byRowEndPrefixMax: readonly number[];
  spans: readonly IndexedSpan[];
}>;

const EMPTY_SPAN_INDEX: SpanIndex = Object.freeze({
  byRowEndPrefixMax: Object.freeze([]),
  spans: Object.freeze([]),
});

export const buildSpanIndex = (
  rawSpans: readonly GridCellSpan[] | undefined,
  rowCount: number,
  colCount: number
): SpanIndex => {
  if (!rawSpans || rawSpans.length === 0 || rowCount <= 0 || colCount <= 0) {
    return EMPTY_SPAN_INDEX;
  }

  const normalized: IndexedSpan[] = [];

  for (const raw of rawSpans) {
    if (
      !Number.isInteger(raw.row) ||
      !Number.isInteger(raw.col) ||
      !Number.isInteger(raw.rowSpan) ||
      !Number.isInteger(raw.colSpan) ||
      raw.row < 0 ||
      raw.col < 0 ||
      raw.row >= rowCount ||
      raw.col >= colCount
    ) {
      continue;
    }

    const rowSpan = Math.min(Math.max(1, raw.rowSpan), rowCount - raw.row);
    const colSpan = Math.min(Math.max(1, raw.colSpan), colCount - raw.col);

    if (rowSpan <= 1 && colSpan <= 1) continue;

    normalized.push(
      Object.freeze({
        col: raw.col,
        colEnd: raw.col + colSpan - 1,
        colSpan,
        row: raw.row,
        rowEnd: raw.row + rowSpan - 1,
        rowSpan,
      })
    );
  }

  if (normalized.length === 0) return EMPTY_SPAN_INDEX;

  normalized.sort((a, b) => a.row - b.row || a.col - b.col);

  const byRowEndPrefixMax = new Array<number>(normalized.length);
  let maxRowEnd = -1;

  for (let i = 0; i < normalized.length; i += 1) {
    const span = normalized[i];

    if (span.rowEnd > maxRowEnd) maxRowEnd = span.rowEnd;
    byRowEndPrefixMax[i] = maxRowEnd;
  }

  return Object.freeze({
    byRowEndPrefixMax: Object.freeze(byRowEndPrefixMax),
    spans: Object.freeze(normalized),
  });
};

/** Upper bound: count of spans with `span.row <= maxRow`. */
const upperBoundSpanRow = (
  spans: readonly IndexedSpan[],
  maxRow: number
): number => {
  let lo = 0;
  let hi = spans.length;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;

    if (spans[mid].row <= maxRow) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return lo;
};

export const findSpanContaining = (
  spanIndex: SpanIndex,
  row: number,
  col: number
): IndexedSpan | null => {
  const { byRowEndPrefixMax, spans } = spanIndex;

  if (spans.length === 0) return null;

  const limit = upperBoundSpanRow(spans, row);

  for (let i = limit - 1; i >= 0; i -= 1) {
    if (byRowEndPrefixMax[i] < row) break;
    const span = spans[i];

    if (
      span.row <= row &&
      row <= span.rowEnd &&
      span.col <= col &&
      col <= span.colEnd
    ) {
      return span;
    }
  }

  return null;
};

/**
 * Shrink requested pinned prefix to the nearest span-free boundary so no merged
 * cell ever straddles the pinned/body boundary.
 */
export const resolveEffectivePinned = (
  requested: number,
  total: number,
  spans: readonly IndexedSpan[],
  axis: 'col' | 'row'
): number => {
  const clamped = Math.max(0, Math.min(Math.floor(requested), total));

  if (clamped <= 0 || clamped >= total || spans.length === 0) {
    return clamped;
  }

  let effective = clamped;
  let changed = true;

  while (changed && effective > 0) {
    changed = false;
    for (const span of spans) {
      const start = axis === 'row' ? span.row : span.col;
      const end = axis === 'row' ? span.rowEnd : span.colEnd;

      if (start < effective && end >= effective) {
        effective = start;
        changed = true;
      }
    }
  }

  return effective;
};

export const buildAxisSegments = (
  map: HeightMap,
  mountedIndices: readonly number[],
  mode: HeightMapCoordinateMode
): Readonly<{
  missingRanges: readonly GridMissingRange[];
  segments: readonly GridTrackSegment[];
}> => {
  const total = map.count;

  if (total === 0) {
    return {
      missingRanges: Object.freeze([]),
      segments: Object.freeze([]),
    };
  }

  const segments: GridTrackSegment[] = [];
  const missingRanges: GridMissingRange[] = [];
  let cursor = 0;

  const pushMissing = (start: number, end: number) => {
    if (start > end) return;
    const offset = start === 0 ? 0 : map.rangeSpan(0, start - 1, mode);
    const size = map.rangeSpan(start, end, mode);
    const range: GridMissingRange = Object.freeze({
      end,
      offset,
      size,
      start,
    });

    missingRanges.push(range);
    segments.push(
      Object.freeze({
        end,
        kind: 'missing' as const,
        offset,
        size,
        start,
      })
    );
  };

  for (const index of mountedIndices) {
    if (index > cursor) {
      pushMissing(cursor, index - 1);
    }

    const block = map.blockAtIndex(index);

    if (block) {
      segments.push(
        Object.freeze({
          index,
          key: block.key,
          kind: 'mounted' as const,
          pageBreakPush: mode === 'paged' ? block.pageBreakPush : 0,
          size: block.height,
          start: mode === 'paged' ? block.top : block.naturalTop,
        })
      );
    }
    cursor = index + 1;
  }

  if (cursor < total) {
    pushMissing(cursor, total - 1);
  }

  return {
    missingRanges: Object.freeze(missingRanges),
    segments: Object.freeze(segments),
  };
};

export const computeAxisVisibleRange = (
  map: HeightMap,
  pinnedCount: number,
  scrollOffset: number,
  viewportSize: number,
  overscan: number,
  mode: HeightMapCoordinateMode
): Readonly<{ end: number; start: number }> => {
  const total = map.count;

  if (total === 0 || pinnedCount >= total) {
    return { end: -1, start: pinnedCount };
  }

  const pinnedSpan =
    pinnedCount > 0 ? map.rangeSpan(0, pinnedCount - 1, mode) : 0;
  const totalSpan = map.totalHeight(mode);
  const bodyViewport = Math.max(1, viewportSize - pinnedSpan);
  const safeScroll = Number.isFinite(scrollOffset)
    ? Math.max(0, scrollOffset)
    : 0;
  const startCoord = Math.min(totalSpan, pinnedSpan + safeScroll);
  const endCoord = Math.min(totalSpan, startCoord + bodyViewport);
  const safeOverscan =
    Number.isInteger(overscan) && overscan > 0 ? overscan : 0;

  const firstBlock = map.blockAtY(startCoord, mode);
  const lastBlock = map.blockAtY(Math.max(startCoord, endCoord - 1e-3), mode);
  const rawStart = Math.max(pinnedCount, firstBlock?.index ?? pinnedCount);
  const rawEnd = Math.max(
    rawStart,
    Math.min(total - 1, lastBlock?.index ?? total - 1)
  );

  return {
    end: Math.min(total - 1, rawEnd + safeOverscan),
    start: Math.max(pinnedCount, rawStart - safeOverscan),
  };
};

export const collectVisibleSpanningCells = (
  spanIndex: SpanIndex,
  options: Readonly<{
    colRange: Readonly<{ end: number; start: number }>;
    pinnedCols: number;
    pinnedRows: number;
    retainedColList: readonly number[];
    retainedRowList: readonly number[];
    rowRange: Readonly<{ end: number; start: number }>;
  }>
): readonly GridSpanIntersection[] => {
  if (spanIndex.spans.length === 0) {
    return Object.freeze([]);
  }

  const {
    colRange,
    pinnedCols,
    pinnedRows,
    retainedColList,
    retainedRowList,
    rowRange,
  } = options;
  const hasBodyRows = rowRange.end >= rowRange.start;
  const hasBodyCols = colRange.end >= colRange.start;
  const seenSpanIndices = new Set<number>();
  const spanningCells: GridSpanIntersection[] = [];

  const emitSpanIfVisible = (spanIdx: number) => {
    if (seenSpanIndices.has(spanIdx)) return;
    seenSpanIndices.add(spanIdx);

    const span = spanIndex.spans[spanIdx];
    const hitsPinnedRow = pinnedRows > 0 && span.row < pinnedRows;
    const hitsBodyRow =
      hasBodyRows && span.rowEnd >= rowRange.start && span.row <= rowRange.end;
    let retainedMinRow = Number.POSITIVE_INFINITY;
    let retainedMaxRow = -1;

    for (const r of retainedRowList) {
      if (r >= span.row && r <= span.rowEnd) {
        if (r < retainedMinRow) retainedMinRow = r;
        if (r > retainedMaxRow) retainedMaxRow = r;
      }
    }
    const hitsRetainedRow = retainedMaxRow >= 0;

    if (!hitsPinnedRow && !hitsBodyRow && !hitsRetainedRow) return;

    const hitsPinnedCol = pinnedCols > 0 && span.col < pinnedCols;
    const hitsBodyCol =
      hasBodyCols && span.colEnd >= colRange.start && span.col <= colRange.end;
    let retainedMinCol = Number.POSITIVE_INFINITY;
    let retainedMaxCol = -1;

    for (const c of retainedColList) {
      if (c >= span.col && c <= span.colEnd) {
        if (c < retainedMinCol) retainedMinCol = c;
        if (c > retainedMaxCol) retainedMaxCol = c;
      }
    }
    const hitsRetainedCol = retainedMaxCol >= 0;

    if (!hitsPinnedCol && !hitsBodyCol && !hitsRetainedCol) return;

    let visibleRowStart = Number.POSITIVE_INFINITY;
    let visibleRowEnd = -1;

    if (hitsPinnedRow) {
      visibleRowStart = Math.min(visibleRowStart, span.row);
      visibleRowEnd = Math.max(
        visibleRowEnd,
        Math.min(span.rowEnd, pinnedRows - 1)
      );
    }
    if (hitsBodyRow) {
      visibleRowStart = Math.min(
        visibleRowStart,
        Math.max(span.row, rowRange.start)
      );
      visibleRowEnd = Math.max(
        visibleRowEnd,
        Math.min(span.rowEnd, rowRange.end)
      );
    }
    if (hitsRetainedRow) {
      visibleRowStart = Math.min(visibleRowStart, retainedMinRow);
      visibleRowEnd = Math.max(visibleRowEnd, retainedMaxRow);
    }

    let visibleColStart = Number.POSITIVE_INFINITY;
    let visibleColEnd = -1;

    if (hitsPinnedCol) {
      visibleColStart = Math.min(visibleColStart, span.col);
      visibleColEnd = Math.max(
        visibleColEnd,
        Math.min(span.colEnd, pinnedCols - 1)
      );
    }
    if (hitsBodyCol) {
      visibleColStart = Math.min(
        visibleColStart,
        Math.max(span.col, colRange.start)
      );
      visibleColEnd = Math.max(
        visibleColEnd,
        Math.min(span.colEnd, colRange.end)
      );
    }
    if (hitsRetainedCol) {
      visibleColStart = Math.min(visibleColStart, retainedMinCol);
      visibleColEnd = Math.max(visibleColEnd, retainedMaxCol);
    }

    if (visibleRowEnd < visibleRowStart || visibleColEnd < visibleColStart) {
      return;
    }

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
  };

  const pinnedLimit =
    pinnedRows > 0 ? upperBoundSpanRow(spanIndex.spans, pinnedRows - 1) : 0;

  for (let i = 0; i < pinnedLimit; i += 1) {
    emitSpanIfVisible(i);
  }

  if (hasBodyRows) {
    const bodyLimit = upperBoundSpanRow(spanIndex.spans, rowRange.end);

    for (let i = bodyLimit - 1; i >= pinnedLimit; i -= 1) {
      if (spanIndex.byRowEndPrefixMax[i] < rowRange.start) {
        break;
      }
      emitSpanIfVisible(i);
    }
  }

  for (const r of retainedRowList) {
    if (r < pinnedRows) continue;
    if (hasBodyRows && r >= rowRange.start && r <= rowRange.end) continue;
    const rLimit = upperBoundSpanRow(spanIndex.spans, r);

    for (let i = rLimit - 1; i >= pinnedLimit; i -= 1) {
      if (spanIndex.byRowEndPrefixMax[i] < r) {
        break;
      }
      emitSpanIfVisible(i);
    }
  }

  spanningCells.sort((a, b) => a.row - b.row || a.col - b.col);

  return Object.freeze(spanningCells);
};
