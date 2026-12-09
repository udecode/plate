import type { NodeKey } from '../../interfaces/editor';
import { buildTreeFromEntries, createHeightMapInstance } from './btree';
import {
  assertPositiveFinite,
  EMPTY_FOLDED_INTERVALS,
  effectiveEntryHeight,
  type FoldIntervalsHandler,
  type HeightMap,
  type HeightMapBlock,
  type HeightMapCoordinateMode,
  type HeightMapEntry,
  type HeightMapEntryInput,
  type HeightMapViewportRange,
  lowerBoundNumber,
  normalizeEntry,
  normalizeFinite,
  normalizeNonNegative,
} from './types';

const SPARSE_OVERRIDE_LIMIT = 4096;

type SparseHeightMapState = Readonly<{
  defaultBlockHeight: number;
  fromOverrides: (
    nextKeys: readonly NodeKey[],
    nextDefault: number,
    nextIndices: number[],
    nextEntries: HeightMapEntry[]
  ) => HeightMap;
  keys: readonly NodeKey[];
  materialize: () => HeightMap;
  minSignedGap: number;
  overrideEntries: readonly HeightMapEntry[];
  overrideIndices: readonly number[];
  prefixDefaultOverrideCount: Uint32Array;
  prefixExplicitFlow: Float64Array;
  prefixFlowDelta: Float64Array;
  prefixPagedDelta: Float64Array;
  prefixPagedPush: Float64Array;
}>;

export const SPARSE_HEIGHT_MAP_STATE = new WeakMap<
  HeightMap,
  SparseHeightMapState
>();

const isDefaultHeightMapEntry = (entry: HeightMapEntry): boolean =>
  !entry.measured &&
  entry.estimatedHeight === null &&
  entry.collapsedMarginTop === 0 &&
  entry.pageBreakPush === 0 &&
  entry.flowFlags === 0 &&
  entry.blockHash === '';

export const isPlainDefaultEntryInput = (input: HeightMapEntryInput): boolean =>
  input.measured !== true &&
  (input.estimatedHeight === undefined || input.estimatedHeight === null) &&
  (input.height === undefined ||
    !Number.isFinite(input.height) ||
    input.height <= 0) &&
  (input.collapsedMarginTop === undefined || input.collapsedMarginTop === 0) &&
  (input.pageBreakPush === undefined || input.pageBreakPush === 0) &&
  (input.flowFlags === undefined || input.flowFlags === 0) &&
  (input.blockHash === undefined || input.blockHash === '');

const createDefaultEntry = (key: NodeKey): HeightMapEntry =>
  Object.freeze({
    blockHash: '',
    collapsedMarginTop: 0,
    estimatedHeight: null,
    flowFlags: 0,
    height: 0,
    key,
    measured: false,
    pageBreakPush: 0,
  });

export const createSparseUniformHeightMap = (
  keys: readonly NodeKey[],
  defaultBlockHeight: number,
  overrideIndices: readonly number[],
  overrideEntries: readonly HeightMapEntry[],
  onSetFoldedIntervals: FoldIntervalsHandler
): HeightMap => {
  const count = keys.length;
  const kCount = overrideIndices.length;
  const prefixFlowDelta = new Float64Array(kCount + 1);
  const prefixPagedDelta = new Float64Array(kCount + 1);
  const prefixExplicitFlow = new Float64Array(kCount + 1);
  const prefixDefaultOverrideCount = new Uint32Array(kCount + 1);
  const prefixPagedPush = new Float64Array(kCount + 1);
  let measuredCount = 0;
  let measuredHeightSum = 0;
  let minSignedGap = 0;

  for (let j = 0; j < kCount; j += 1) {
    const entry = overrideEntries[j];
    const hasExplicit = entry.measured || entry.estimatedHeight !== null;
    const explicitHeight = entry.measured
      ? entry.height
      : (entry.estimatedHeight ?? 0);
    const h = effectiveEntryHeight(entry, defaultBlockHeight);
    const flowDelta = h + entry.collapsedMarginTop - defaultBlockHeight;

    prefixFlowDelta[j + 1] = prefixFlowDelta[j] + flowDelta;
    prefixPagedDelta[j + 1] =
      prefixPagedDelta[j] + flowDelta + entry.pageBreakPush;
    prefixExplicitFlow[j + 1] =
      prefixExplicitFlow[j] + explicitHeight + entry.collapsedMarginTop;
    prefixDefaultOverrideCount[j + 1] =
      prefixDefaultOverrideCount[j] + (hasExplicit ? 0 : 1);
    prefixPagedPush[j + 1] = prefixPagedPush[j] + entry.pageBreakPush;
    if (entry.measured) {
      measuredCount += 1;
      measuredHeightSum += entry.height;
    }
    if (entry.collapsedMarginTop < minSignedGap) {
      minSignedGap = entry.collapsedMarginTop;
    }
  }

  let materialized: HeightMap | null = null;
  const materialize = (): HeightMap => {
    if (materialized) return materialized;
    const entries = new Array<HeightMapEntry>(count);
    let ov = 0;

    for (let i = 0; i < count; i += 1) {
      if (ov < kCount && overrideIndices[ov] === i) {
        entries[i] = overrideEntries[ov];
        ov += 1;
      } else {
        entries[i] = createDefaultEntry(keys[i]);
      }
    }
    materialized = createHeightMapInstance(
      buildTreeFromEntries(entries),
      defaultBlockHeight,
      onSetFoldedIntervals
    );
    return materialized;
  };

  const fromOverrides = (
    nextKeys: readonly NodeKey[],
    nextDefault: number,
    nextIndices: number[],
    nextEntries: HeightMapEntry[]
  ): HeightMap => {
    if (nextIndices.length > SPARSE_OVERRIDE_LIMIT) {
      const entries = new Array<HeightMapEntry>(nextKeys.length);
      let ov = 0;

      for (let i = 0; i < nextKeys.length; i += 1) {
        if (ov < nextIndices.length && nextIndices[ov] === i) {
          entries[i] = nextEntries[ov];
          ov += 1;
        } else {
          entries[i] = createDefaultEntry(nextKeys[i]);
        }
      }
      return createHeightMapInstance(
        buildTreeFromEntries(entries),
        nextDefault,
        onSetFoldedIntervals
      );
    }

    return createSparseUniformHeightMap(
      nextKeys,
      nextDefault,
      nextIndices,
      nextEntries,
      onSetFoldedIntervals
    );
  };

  const totalHeight = (mode: HeightMapCoordinateMode = 'flow') => {
    if (count === 0) return 0;
    const delta =
      mode === 'paged' ? prefixPagedDelta[kCount] : prefixFlowDelta[kCount];

    return Math.max(0, count * defaultBlockHeight + delta);
  };

  const blockAtIndex = (index: number): HeightMapBlock | null => {
    if (!Number.isInteger(index) || index < 0 || index >= count) return null;

    const j = kCount === 0 ? 0 : lowerBoundNumber(overrideIndices, index);
    const naturalPrefix = index * defaultBlockHeight + prefixFlowDelta[j];
    const pagedPrefix = index * defaultBlockHeight + prefixPagedDelta[j];

    if (j < kCount && overrideIndices[j] === index) {
      const entry = overrideEntries[j];
      const height = effectiveEntryHeight(entry, defaultBlockHeight);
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
    }

    return Object.freeze({
      blockHash: '',
      bottom: pagedPrefix + defaultBlockHeight,
      collapsedMarginTop: 0,
      estimatedHeight: null,
      flowFlags: 0,
      folded: false,
      height: defaultBlockHeight,
      index,
      key: keys[index],
      measured: false,
      naturalBottom: naturalPrefix + defaultBlockHeight,
      naturalTop: naturalPrefix,
      pageBreakPush: 0,
      top: pagedPrefix,
    });
  };

  const blockAtY = (
    y: number,
    mode: HeightMapCoordinateMode = 'flow'
  ): HeightMapBlock | null => {
    if (count === 0) return null;
    if (!Number.isFinite(y) || y <= 0) return blockAtIndex(0);

    const total = totalHeight(mode);

    if (y >= total) return blockAtIndex(count - 1);
    if (kCount === 0) {
      return blockAtIndex(
        Math.min(count - 1, Math.max(0, Math.floor(y / defaultBlockHeight)))
      );
    }
    if (minSignedGap < 0) {
      return materialize().blockAtY(y, mode);
    }

    const deltas = mode === 'paged' ? prefixPagedDelta : prefixFlowDelta;
    let lo = 0;
    let hi = kCount;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const endY =
        (overrideIndices[mid] + 1) * defaultBlockHeight + deltas[mid + 1];

      if (endY <= y) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    if (lo < kCount) {
      const ovIdx = overrideIndices[lo];
      const ovPrefix = ovIdx * defaultBlockHeight + deltas[lo];

      if (y >= ovPrefix) {
        return blockAtIndex(ovIdx);
      }
    }

    const runStart = lo === 0 ? 0 : overrideIndices[lo - 1] + 1;
    const runEnd = lo < kCount ? overrideIndices[lo] - 1 : count - 1;
    const runStartY = runStart * defaultBlockHeight + deltas[lo];
    const idx =
      runStart + Math.floor(Math.max(0, y - runStartY) / defaultBlockHeight);

    return blockAtIndex(Math.min(runEnd, Math.max(runStart, idx)));
  };

  const rangeSpan = (
    startIndex: number,
    endIndex: number,
    mode: HeightMapCoordinateMode = 'flow'
  ): number => {
    if (count === 0 || endIndex < startIndex || startIndex >= count) return 0;
    const clampedStart = Math.max(0, startIndex);
    const clampedEnd = Math.min(count - 1, endIndex);
    const startPrevBottom =
      clampedStart === 0
        ? 0
        : (() => {
            const prev = blockAtIndex(clampedStart - 1);

            return prev
              ? mode === 'paged'
                ? prev.bottom
                : prev.naturalBottom
              : 0;
          })();
    const endBlock = blockAtIndex(clampedEnd);

    if (!endBlock) return 0;
    const endBottom =
      mode === 'paged' ? endBlock.bottom : endBlock.naturalBottom;

    return Math.max(0, endBottom - startPrevBottom);
  };

  const visibleRange = (
    startY: number,
    endY: number,
    overscanBlocks = 0,
    mode: HeightMapCoordinateMode = 'flow'
  ): HeightMapViewportRange => {
    if (count === 0) {
      return Object.freeze({
        bottomSpacerHeight: 0,
        endIndex: -1,
        startIndex: 0,
        topSpacerHeight: 0,
      });
    }

    const safeOverscan =
      Number.isInteger(overscanBlocks) && overscanBlocks > 0
        ? overscanBlocks
        : 0;
    const firstVisible = blockAtY(Math.max(0, startY), mode);
    const lastVisible = blockAtY(Math.max(startY, endY), mode);
    const startIndex = Math.max(0, (firstVisible?.index ?? 0) - safeOverscan);
    const endIndex = Math.min(
      count - 1,
      (lastVisible?.index ?? count - 1) + safeOverscan
    );
    const topSpacerHeight =
      startIndex === 0 ? 0 : rangeSpan(0, startIndex - 1, mode);
    const bottomSpacerHeight =
      endIndex >= count - 1 ? 0 : rangeSpan(endIndex + 1, count - 1, mode);

    return Object.freeze({
      bottomSpacerHeight,
      endIndex,
      startIndex,
      topSpacerHeight,
    });
  };

  const updateAtIndex = (
    index: number,
    expectedKey: NodeKey,
    updater: (entry: HeightMapEntry) => HeightMapEntry
  ): HeightMap => {
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      return heightMap;
    }
    if (keys[index] !== expectedKey) return heightMap;

    const pos = kCount === 0 ? 0 : lowerBoundNumber(overrideIndices, index);
    const hasExisting = pos < kCount && overrideIndices[pos] === index;
    const current = hasExisting
      ? overrideEntries[pos]
      : createDefaultEntry(expectedKey);
    const next = updater(current);

    if (next === current) return heightMap;

    const nextIsDefault = isDefaultHeightMapEntry(next);

    if (hasExisting) {
      if (nextIsDefault) {
        const nextIndices = overrideIndices.slice();
        const nextEntries = overrideEntries.slice();

        nextIndices.splice(pos, 1);
        nextEntries.splice(pos, 1);
        return fromOverrides(
          keys,
          defaultBlockHeight,
          nextIndices,
          nextEntries
        );
      }

      const nextEntries = overrideEntries.slice();

      nextEntries[pos] = next;
      return fromOverrides(
        keys,
        defaultBlockHeight,
        overrideIndices.slice(),
        nextEntries
      );
    }

    if (nextIsDefault) return heightMap;

    const nextIndices = overrideIndices.slice();
    const nextEntries = overrideEntries.slice();

    nextIndices.splice(pos, 0, index);
    nextEntries.splice(pos, 0, next);
    return fromOverrides(keys, defaultBlockHeight, nextIndices, nextEntries);
  };

  const heightMap: HeightMap = Object.freeze({
    applyPageBreakPushes: (updates) => {
      if (count === 0 || updates.length === 0) return heightMap;

      let nextMap: HeightMap = heightMap;

      for (const update of updates) {
        if (
          !Number.isInteger(update.index) ||
          update.index < 0 ||
          update.index >= count ||
          keys[update.index] !== update.key
        ) {
          continue;
        }
        const nextPush = normalizeNonNegative(update.pageBreakPush, 0);

        nextMap = nextMap.updateMeta(update.index, update.key, {
          pageBreakPush: nextPush,
        });
      }

      return nextMap;
    },
    blockAtIndex,
    blockAtY,
    count,
    defaultBlockHeight,
    foldedIntervals: EMPTY_FOLDED_INTERVALS,
    forEachRange: (startIndex, endIndex, visitor) => {
      if (count === 0 || endIndex < startIndex || startIndex >= count) return;
      const from = Math.max(0, startIndex);
      const to = Math.min(count - 1, endIndex);

      for (let i = from; i <= to; i += 1) {
        const block = blockAtIndex(i);

        if (block) visitor(block);
      }
    },
    isIndexFolded: () => false,
    meanMeasuredHeight: () =>
      measuredCount > 0
        ? measuredHeightSum / measuredCount
        : defaultBlockHeight,
    measuredCount,
    rangeSpan,
    rawIndexToVisibleIndex: (rawIndex) =>
      Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < count
        ? rawIndex
        : -1,
    setDefaultBlockHeight: (nextHeight) => {
      assertPositiveFinite(nextHeight, 'defaultBlockHeight');

      return nextHeight === defaultBlockHeight
        ? heightMap
        : createSparseUniformHeightMap(
            keys,
            nextHeight,
            overrideIndices,
            overrideEntries,
            onSetFoldedIntervals
          );
    },
    setFoldedIntervals: (intervals) =>
      onSetFoldedIntervals(heightMap, intervals),
    setMeasured: (index, expectedKey, measurement) => {
      const nextHeight = normalizeNonNegative(measurement.height, 0);

      return updateAtIndex(index, expectedKey, (entry) => {
        const nextMargin =
          measurement.collapsedMarginTop === undefined
            ? entry.collapsedMarginTop
            : normalizeFinite(
                measurement.collapsedMarginTop,
                entry.collapsedMarginTop
              );
        const nextFlags =
          measurement.flowFlags === undefined
            ? entry.flowFlags
            : measurement.flowFlags;

        if (
          entry.measured &&
          entry.height === nextHeight &&
          entry.collapsedMarginTop === nextMargin &&
          entry.flowFlags === nextFlags
        ) {
          return entry;
        }

        return Object.freeze({
          ...entry,
          collapsedMarginTop: nextMargin,
          estimatedHeight: null,
          flowFlags: nextFlags,
          height: nextHeight,
          measured: true,
        });
      });
    },
    splice: (startIndex, deleteCount, insertEntries = []) => {
      const clampedStart = Math.max(0, Math.min(count, startIndex));
      const clampedDelete = Math.max(
        0,
        Math.min(count - clampedStart, deleteCount)
      );

      if (clampedDelete === 0 && insertEntries.length === 0) {
        return heightMap;
      }

      const insertLen = insertEntries.length;
      const delta = insertLen - clampedDelete;
      const nextKeys = new Array<NodeKey>(count + delta);

      for (let i = 0; i < clampedStart; i += 1) {
        nextKeys[i] = keys[i];
      }
      for (let i = 0; i < insertLen; i += 1) {
        nextKeys[clampedStart + i] = insertEntries[i].key;
      }
      const tailStart = clampedStart + clampedDelete;

      for (let i = tailStart; i < count; i += 1) {
        nextKeys[i + delta] = keys[i];
      }

      const nextIndices: number[] = [];
      const nextEntries: HeightMapEntry[] = [];
      let j = 0;

      while (j < kCount && overrideIndices[j] < clampedStart) {
        nextIndices.push(overrideIndices[j]);
        nextEntries.push(overrideEntries[j]);
        j += 1;
      }
      while (j < kCount && overrideIndices[j] < tailStart) {
        j += 1;
      }
      for (let i = 0; i < insertLen; i += 1) {
        const input = insertEntries[i];

        if (!isPlainDefaultEntryInput(input)) {
          const normalized = normalizeEntry(input);

          if (!isDefaultHeightMapEntry(normalized)) {
            nextIndices.push(clampedStart + i);
            nextEntries.push(normalized);
          }
        }
      }
      while (j < kCount) {
        nextIndices.push(overrideIndices[j] + delta);
        nextEntries.push(overrideEntries[j]);
        j += 1;
      }

      return fromOverrides(
        nextKeys,
        defaultBlockHeight,
        nextIndices,
        nextEntries
      );
    },
    totalHeight,
    updateMeta: (index, expectedKey, patch) =>
      updateAtIndex(index, expectedKey, (entry) => {
        const nextBlockHash = patch.blockHash ?? entry.blockHash;
        const nextMargin =
          patch.collapsedMarginTop === undefined
            ? entry.collapsedMarginTop
            : normalizeFinite(
                patch.collapsedMarginTop,
                entry.collapsedMarginTop
              );
        const nextFlowFlags = patch.flowFlags ?? entry.flowFlags;
        const nextPageBreakPush =
          patch.pageBreakPush === undefined
            ? entry.pageBreakPush
            : normalizeNonNegative(patch.pageBreakPush, entry.pageBreakPush);
        const nextMeasured = patch.measured ?? entry.measured;
        const nextEstimated =
          patch.estimatedHeight === undefined
            ? nextMeasured
              ? null
              : entry.estimatedHeight
            : patch.estimatedHeight === null
              ? null
              : normalizeNonNegative(patch.estimatedHeight, 0);
        const nextHeight = nextMeasured ? entry.height : 0;

        if (
          entry.blockHash === nextBlockHash &&
          entry.collapsedMarginTop === nextMargin &&
          entry.flowFlags === nextFlowFlags &&
          entry.pageBreakPush === nextPageBreakPush &&
          entry.measured === nextMeasured &&
          entry.estimatedHeight === nextEstimated &&
          entry.height === nextHeight
        ) {
          return entry;
        }

        return Object.freeze({
          ...entry,
          blockHash: nextBlockHash,
          collapsedMarginTop: nextMargin,
          estimatedHeight: nextEstimated,
          flowFlags: nextFlowFlags,
          height: nextHeight,
          measured: nextMeasured,
          pageBreakPush: nextPageBreakPush,
        });
      }),
    visibleCount: count,
    visibleIndexToRawIndex: (visibleIndex) =>
      Number.isInteger(visibleIndex) &&
      visibleIndex >= 0 &&
      visibleIndex < count
        ? visibleIndex
        : -1,
    visibleRange,
  });

  SPARSE_HEIGHT_MAP_STATE.set(heightMap, {
    defaultBlockHeight,
    fromOverrides,
    keys,
    materialize,
    minSignedGap,
    overrideEntries,
    overrideIndices,
    prefixDefaultOverrideCount,
    prefixExplicitFlow,
    prefixFlowDelta,
    prefixPagedDelta,
    prefixPagedPush,
  });

  return heightMap;
};
