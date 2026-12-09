import type { NodeKey } from '../../interfaces/editor';

/**
 * Pure, immutable persistent B-tree height map (`HeightMap`) indexing top-level
 * document blocks in document order with O(log N) index/Y queries, O(log N + K)
 * splices, O(K log N) page-break push updates, and O(1) default-height oracle
 * updates.
 */

export type HeightMapCoordinateMode = 'flow' | 'paged';

/** Disjoint inclusive block-index range masked from `HeightMap` layout height. */
export type HeightMapFoldedInterval = Readonly<{
  endIndex: number;
  placeholderHeight?: number;
  startIndex: number;
}>;

export type HeightMapEntry = Readonly<{
  blockHash: string;
  collapsedMarginTop: number;
  estimatedHeight: number | null;
  flowFlags: number;
  height: number;
  key: NodeKey;
  measured: boolean;
  pageBreakPush: number;
}>;

export type HeightMapEntryInput = Readonly<{
  blockHash?: string;
  collapsedMarginTop?: number;
  estimatedHeight?: number | null;
  flowFlags?: number;
  height?: number;
  key: NodeKey;
  measured?: boolean;
  pageBreakPush?: number;
}>;

export type HeightMapBlock = Readonly<{
  blockHash: string;
  bottom: number;
  collapsedMarginTop: number;
  estimatedHeight: number | null;
  flowFlags: number;
  folded: boolean;
  height: number;
  index: number;
  key: NodeKey;
  measured: boolean;
  naturalBottom: number;
  naturalTop: number;
  pageBreakPush: number;
  top: number;
}>;

/** Visible top-level block index range and leading/trailing spacer heights reported by a virtualized viewport. */
export type HeightMapViewportRange = Readonly<{
  bottomSpacerHeight: number;
  endIndex: number;
  startIndex: number;
  topSpacerHeight: number;
}>;

type HeightMapPageBreakPushUpdate = Readonly<{
  index: number;
  key: NodeKey;
  pageBreakPush: number;
}>;

type HeightMapMeasurementUpdate = Readonly<{
  collapsedMarginTop?: number;
  flowFlags?: number;
  height: number;
}>;

type HeightMapMetaPatch = Readonly<{
  blockHash?: string;
  collapsedMarginTop?: number;
  estimatedHeight?: number | null;
  flowFlags?: number;
  measured?: boolean;
  pageBreakPush?: number;
}>;

export type HeightMap = Readonly<{
  applyPageBreakPushes: (
    updates: readonly HeightMapPageBreakPushUpdate[]
  ) => HeightMap;
  blockAtIndex: (index: number) => HeightMapBlock | null;
  blockAtY: (
    y: number,
    mode?: HeightMapCoordinateMode
  ) => HeightMapBlock | null;
  readonly count: number;
  readonly defaultBlockHeight: number;
  readonly foldedIntervals: readonly HeightMapFoldedInterval[];
  forEachRange: (
    startIndex: number,
    endIndex: number,
    visitor: (block: HeightMapBlock) => void
  ) => void;
  isIndexFolded: (index: number) => boolean;
  meanMeasuredHeight: () => number;
  readonly measuredCount: number;
  rangeSpan: (
    startIndex: number,
    endIndex: number,
    mode?: HeightMapCoordinateMode
  ) => number;
  rawIndexToVisibleIndex: (rawIndex: number) => number;
  setDefaultBlockHeight: (height: number) => HeightMap;
  setFoldedIntervals: (
    intervals: readonly HeightMapFoldedInterval[]
  ) => HeightMap;
  setMeasured: (
    index: number,
    expectedKey: NodeKey,
    measurement: HeightMapMeasurementUpdate
  ) => HeightMap;
  splice: (
    startIndex: number,
    deleteCount: number,
    insertEntries?: readonly HeightMapEntryInput[]
  ) => HeightMap;
  totalHeight: (mode?: HeightMapCoordinateMode) => number;
  updateMeta: (
    index: number,
    expectedKey: NodeKey,
    patch: HeightMapMetaPatch
  ) => HeightMap;
  readonly visibleCount: number;
  visibleIndexToRawIndex: (visibleIndex: number) => number;
  visibleRange: (
    startY: number,
    endY: number,
    overscanBlocks?: number,
    mode?: HeightMapCoordinateMode
  ) => HeightMapViewportRange;
}>;

export const MIN_DEGREE = 4;
export const MAX_DEGREE = 8;
export const DEFAULT_BLOCK_HEIGHT = 32;

export type HeightMapSummary = Readonly<{
  collapsedMarginSum: number;
  count: number;
  defaultEstimatedCount: number;
  explicitHeightSum: number;
  measuredCount: number;
  measuredHeightSum: number;
  minSignedGap: number;
  negativeMarginSum: number;
  pageBreakPushSum: number;
}>;

export const EMPTY_SUMMARY: HeightMapSummary = Object.freeze({
  collapsedMarginSum: 0,
  count: 0,
  defaultEstimatedCount: 0,
  explicitHeightSum: 0,
  measuredCount: 0,
  measuredHeightSum: 0,
  minSignedGap: 0,
  negativeMarginSum: 0,
  pageBreakPushSum: 0,
});

export const EMPTY_FOLDED_INTERVALS: readonly HeightMapFoldedInterval[] =
  Object.freeze([]);

export type LeafNode = Readonly<{
  entries: readonly HeightMapEntry[];
  height: 0;
  kind: 'leaf';
  summary: HeightMapSummary;
}>;

export type InternalNode = Readonly<{
  children: readonly HeightMapNode[];
  height: number;
  kind: 'internal';
  summary: HeightMapSummary;
}>;

export type HeightMapNode = InternalNode | LeafNode;

export const assertPositiveFinite = (value: number, label: string) => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number.`);
  }
};

export const normalizeNonNegative = (
  value: number | undefined,
  fallback = 0
) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : fallback;

export const normalizeFinite = (value: number | undefined, fallback = 0) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export const normalizeEntry = (input: HeightMapEntryInput): HeightMapEntry => {
  const measured = input.measured === true;
  const height = measured ? normalizeNonNegative(input.height, 0) : 0;
  const estimatedHeight =
    input.estimatedHeight === undefined || input.estimatedHeight === null
      ? !measured &&
        typeof input.height === 'number' &&
        Number.isFinite(input.height) &&
        input.height > 0
        ? input.height
        : null
      : normalizeNonNegative(input.estimatedHeight, 0);

  return Object.freeze({
    blockHash: input.blockHash ?? '',
    collapsedMarginTop: normalizeFinite(input.collapsedMarginTop, 0),
    estimatedHeight: measured ? null : estimatedHeight,
    flowFlags: input.flowFlags ?? 0,
    height,
    key: input.key,
    measured,
    pageBreakPush: normalizeNonNegative(input.pageBreakPush, 0),
  });
};

export const effectiveEntryHeight = (
  entry: HeightMapEntry,
  defaultBlockHeight: number
) =>
  entry.measured ? entry.height : (entry.estimatedHeight ?? defaultBlockHeight);

export const summarizeEntry = (entry: HeightMapEntry): HeightMapSummary => {
  const hasExplicit = entry.measured || entry.estimatedHeight !== null;
  const explicitHeight = entry.measured
    ? entry.height
    : (entry.estimatedHeight ?? 0);

  return Object.freeze({
    collapsedMarginSum: entry.collapsedMarginTop,
    count: 1,
    defaultEstimatedCount: hasExplicit ? 0 : 1,
    explicitHeightSum: explicitHeight,
    measuredCount: entry.measured ? 1 : 0,
    measuredHeightSum: entry.measured ? entry.height : 0,
    minSignedGap: entry.collapsedMarginTop,
    negativeMarginSum:
      entry.collapsedMarginTop < 0 ? entry.collapsedMarginTop : 0,
    pageBreakPushSum: entry.pageBreakPush,
  });
};

export const combineSummary = (
  left: HeightMapSummary,
  right: HeightMapSummary
): HeightMapSummary => {
  if (left.count === 0) return right;
  if (right.count === 0) return left;

  return Object.freeze({
    collapsedMarginSum: left.collapsedMarginSum + right.collapsedMarginSum,
    count: left.count + right.count,
    defaultEstimatedCount:
      left.defaultEstimatedCount + right.defaultEstimatedCount,
    explicitHeightSum: left.explicitHeightSum + right.explicitHeightSum,
    measuredCount: left.measuredCount + right.measuredCount,
    measuredHeightSum: left.measuredHeightSum + right.measuredHeightSum,
    minSignedGap: Math.min(left.minSignedGap, right.minSignedGap),
    negativeMarginSum: left.negativeMarginSum + right.negativeMarginSum,
    pageBreakPushSum: left.pageBreakPushSum + right.pageBreakPushSum,
  });
};

export const summarySpan = (
  summary: HeightMapSummary,
  defaultBlockHeight: number,
  mode: HeightMapCoordinateMode
) =>
  summary.explicitHeightSum +
  summary.defaultEstimatedCount * defaultBlockHeight +
  summary.collapsedMarginSum +
  (mode === 'paged' ? summary.pageBreakPushSum : 0);

export const buildBlockRecord = (
  entry: HeightMapEntry,
  index: number,
  prefixSummary: HeightMapSummary,
  defaultBlockHeight: number
): HeightMapBlock => {
  const height = effectiveEntryHeight(entry, defaultBlockHeight);
  const naturalPrefix = summarySpan(prefixSummary, defaultBlockHeight, 'flow');
  const pagedPrefix = summarySpan(prefixSummary, defaultBlockHeight, 'paged');
  const naturalTop = naturalPrefix + entry.collapsedMarginTop;
  const top = pagedPrefix + entry.collapsedMarginTop + entry.pageBreakPush;

  return Object.freeze({
    blockHash: entry.blockHash,
    bottom: top + height,
    collapsedMarginTop: entry.collapsedMarginTop,
    estimatedHeight: entry.estimatedHeight,
    flowFlags: entry.flowFlags,
    folded: false,
    height,
    index,
    key: entry.key,
    measured: entry.measured,
    naturalBottom: naturalTop + height,
    naturalTop,
    pageBreakPush: entry.pageBreakPush,
    top,
  });
};

export const lowerBoundNumber = (
  arr: readonly number[],
  target: number
): number => {
  let lo = 0;
  let hi = arr.length;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;

    if (arr[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return lo;
};

export type FoldIntervalsHandler = (
  map: HeightMap,
  intervals: readonly HeightMapFoldedInterval[]
) => HeightMap;
