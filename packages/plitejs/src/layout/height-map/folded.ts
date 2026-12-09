import {
  BTREE_HEIGHT_MAP_STATE,
  findBlockAtYSigned,
  prefixSummaryOfCount,
} from './btree';
import { SPARSE_HEIGHT_MAP_STATE } from './sparse';
import {
  EMPTY_FOLDED_INTERVALS,
  type HeightMap,
  type HeightMapBlock,
  type HeightMapCoordinateMode,
  type HeightMapFoldedInterval,
  type HeightMapViewportRange,
  lowerBoundNumber,
  normalizeNonNegative,
  summarySpan,
} from './types';

type FoldMask = Readonly<{
  defaultBlockHeight: number;
  ends: Uint32Array;
  intervals: readonly HeightMapFoldedInterval[];
  placeholders: Float64Array;
  prefixDeltaFlow: Float64Array;
  prefixDeltaPaged: Float64Array;
  prefixHiddenCount: Uint32Array;
  rawDefaultCount: Uint32Array;
  rawExplicitFlow: Float64Array;
  rawPagedPush: Float64Array;
  starts: Uint32Array;
}>;

type FoldedHeightMapState = Readonly<{
  mask: FoldMask;
  rawMap: HeightMap;
}>;

export const FOLDED_HEIGHT_MAP_STATE = new WeakMap<
  HeightMap,
  FoldedHeightMapState
>();

const rawPrefixSigned = (
  rawMap: HeightMap,
  count: number,
  mode: HeightMapCoordinateMode
): number => {
  if (count <= 0) return 0;

  const sparse = SPARSE_HEIGHT_MAP_STATE.get(rawMap);

  if (sparse) {
    const clamped = Math.min(sparse.keys.length, count);
    const j =
      sparse.overrideIndices.length === 0
        ? 0
        : lowerBoundNumber(sparse.overrideIndices, clamped);
    const deltas =
      mode === 'paged' ? sparse.prefixPagedDelta : sparse.prefixFlowDelta;

    return clamped * sparse.defaultBlockHeight + deltas[j];
  }

  const btree = BTREE_HEIGHT_MAP_STATE.get(rawMap);

  if (btree) {
    const pref = prefixSummaryOfCount(btree.root, count);

    return summarySpan(pref, btree.defaultBlockHeight, mode);
  }

  const prev = rawMap.blockAtIndex(count - 1);

  return prev ? (mode === 'paged' ? prev.bottom : prev.naturalBottom) : 0;
};

const rawRangeComponents = (
  rawMap: HeightMap,
  startIndex: number,
  endIndex: number
): Readonly<{
  defaultEstimatedCount: number;
  explicitFlowSum: number;
  pagedPushSum: number;
}> => {
  const sparse = SPARSE_HEIGHT_MAP_STATE.get(rawMap);

  if (sparse) {
    const kCount = sparse.overrideIndices.length;
    const jStart =
      kCount === 0 ? 0 : lowerBoundNumber(sparse.overrideIndices, startIndex);
    const jEnd =
      kCount === 0 ? 0 : lowerBoundNumber(sparse.overrideIndices, endIndex + 1);
    const rangeCount = endIndex - startIndex + 1;
    const overrideCount = jEnd - jStart;
    const defaultOverrides =
      sparse.prefixDefaultOverrideCount[jEnd] -
      sparse.prefixDefaultOverrideCount[jStart];

    return {
      defaultEstimatedCount: rangeCount - overrideCount + defaultOverrides,
      explicitFlowSum:
        sparse.prefixExplicitFlow[jEnd] - sparse.prefixExplicitFlow[jStart],
      pagedPushSum:
        sparse.prefixPagedPush[jEnd] - sparse.prefixPagedPush[jStart],
    };
  }

  const btree = BTREE_HEIGHT_MAP_STATE.get(rawMap);

  if (btree) {
    const startPref = prefixSummaryOfCount(btree.root, startIndex);
    const endPref = prefixSummaryOfCount(btree.root, endIndex + 1);

    return {
      defaultEstimatedCount:
        endPref.defaultEstimatedCount - startPref.defaultEstimatedCount,
      explicitFlowSum:
        endPref.explicitHeightSum +
        endPref.collapsedMarginSum -
        (startPref.explicitHeightSum + startPref.collapsedMarginSum),
      pagedPushSum: endPref.pageBreakPushSum - startPref.pageBreakPushSum,
    };
  }

  const flowSpan =
    rawPrefixSigned(rawMap, endIndex + 1, 'flow') -
    rawPrefixSigned(rawMap, startIndex, 'flow');
  const pagedSpan =
    rawPrefixSigned(rawMap, endIndex + 1, 'paged') -
    rawPrefixSigned(rawMap, startIndex, 'paged');

  return {
    defaultEstimatedCount: 0,
    explicitFlowSum: flowSpan,
    pagedPushSum: pagedSpan - flowSpan,
  };
};

const hasNegativeSignedGaps = (rawMap: HeightMap): boolean => {
  const sparse = SPARSE_HEIGHT_MAP_STATE.get(rawMap);

  if (sparse) return sparse.minSignedGap < 0;

  const btree = BTREE_HEIGHT_MAP_STATE.get(rawMap);

  if (btree) return (btree.root?.summary.minSignedGap ?? 0) < 0;

  return false;
};

const normalizeFoldedIntervals = (
  intervals: readonly HeightMapFoldedInterval[],
  count: number
): readonly HeightMapFoldedInterval[] => {
  if (count <= 0 || intervals.length === 0) return EMPTY_FOLDED_INTERVALS;

  const valid: Array<{
    endIndex: number;
    placeholderHeight: number;
    startIndex: number;
  }> = [];

  for (const item of intervals) {
    if (!Number.isFinite(item.startIndex) || !Number.isFinite(item.endIndex)) {
      continue;
    }
    const start = Math.max(0, Math.trunc(item.startIndex));
    const end = Math.min(count - 1, Math.trunc(item.endIndex));

    if (start > end) continue;
    valid.push({
      endIndex: end,
      placeholderHeight: normalizeNonNegative(item.placeholderHeight, 0),
      startIndex: start,
    });
  }

  if (valid.length === 0) return EMPTY_FOLDED_INTERVALS;

  valid.sort((a, b) =>
    a.startIndex !== b.startIndex
      ? a.startIndex - b.startIndex
      : b.endIndex - a.endIndex
  );

  const merged: HeightMapFoldedInterval[] = [];

  for (const cur of valid) {
    const prev = merged.at(-1);

    if (prev && cur.startIndex <= prev.endIndex) {
      if (cur.endIndex > prev.endIndex) {
        merged[merged.length - 1] = Object.freeze({
          endIndex: cur.endIndex,
          placeholderHeight: prev.placeholderHeight ?? 0,
          startIndex: prev.startIndex,
        });
      }
      continue;
    }
    merged.push(
      Object.freeze({
        endIndex: cur.endIndex,
        placeholderHeight: cur.placeholderHeight,
        startIndex: cur.startIndex,
      })
    );
  }

  return Object.freeze(merged);
};

const areFoldedIntervalsEqual = (
  left: readonly HeightMapFoldedInterval[],
  right: readonly HeightMapFoldedInterval[]
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i].startIndex !== right[i].startIndex ||
      left[i].endIndex !== right[i].endIndex ||
      (left[i].placeholderHeight ?? 0) !== (right[i].placeholderHeight ?? 0)
    ) {
      return false;
    }
  }

  return true;
};

const buildFoldMask = (
  rawMap: HeightMap,
  intervals: readonly HeightMapFoldedInterval[]
): FoldMask => {
  const f = intervals.length;
  const starts = new Uint32Array(f);
  const ends = new Uint32Array(f);
  const placeholders = new Float64Array(f);
  const rawExplicitFlow = new Float64Array(f);
  const rawDefaultCount = new Uint32Array(f);
  const rawPagedPush = new Float64Array(f);
  const prefixHiddenCount = new Uint32Array(f + 1);
  const prefixDeltaFlow = new Float64Array(f + 1);
  const prefixDeltaPaged = new Float64Array(f + 1);
  const defH = rawMap.defaultBlockHeight;

  for (let i = 0; i < f; i += 1) {
    const iv = intervals[i];
    const pH = iv.placeholderHeight ?? 0;
    const comp = rawRangeComponents(rawMap, iv.startIndex, iv.endIndex);

    starts[i] = iv.startIndex;
    ends[i] = iv.endIndex;
    placeholders[i] = pH;
    rawExplicitFlow[i] = comp.explicitFlowSum;
    rawDefaultCount[i] = comp.defaultEstimatedCount;
    rawPagedPush[i] = comp.pagedPushSum;

    const rawFlow = comp.explicitFlowSum + comp.defaultEstimatedCount * defH;
    const rawPaged = rawFlow + comp.pagedPushSum;

    prefixHiddenCount[i + 1] =
      prefixHiddenCount[i] + (iv.endIndex - iv.startIndex + 1);
    prefixDeltaFlow[i + 1] = prefixDeltaFlow[i] + (pH - rawFlow);
    prefixDeltaPaged[i + 1] = prefixDeltaPaged[i] + (pH - rawPaged);
  }

  return Object.freeze({
    defaultBlockHeight: defH,
    ends,
    intervals,
    placeholders,
    prefixDeltaFlow,
    prefixDeltaPaged,
    prefixHiddenCount,
    rawDefaultCount,
    rawExplicitFlow,
    rawPagedPush,
    starts,
  });
};

const rebuildMaskForDefaultHeight = (
  mask: FoldMask,
  nextDefaultHeight: number
): FoldMask => {
  const f = mask.starts.length;
  const prefixDeltaFlow = new Float64Array(f + 1);
  const prefixDeltaPaged = new Float64Array(f + 1);

  for (let i = 0; i < f; i += 1) {
    const rawFlow =
      mask.rawExplicitFlow[i] + mask.rawDefaultCount[i] * nextDefaultHeight;
    const rawPaged = rawFlow + mask.rawPagedPush[i];
    const pH = mask.placeholders[i];

    prefixDeltaFlow[i + 1] = prefixDeltaFlow[i] + (pH - rawFlow);
    prefixDeltaPaged[i + 1] = prefixDeltaPaged[i] + (pH - rawPaged);
  }

  return Object.freeze({
    ...mask,
    defaultBlockHeight: nextDefaultHeight,
    prefixDeltaFlow,
    prefixDeltaPaged,
  });
};

export const findFoldIntervalSlot = (
  mask: FoldMask,
  rawIndex: number
): Readonly<{ folded: boolean; slot: number }> => {
  const f = mask.starts.length;
  let lo = 0;
  let hi = f;

  // Binary search for first interval with ends[mid] >= rawIndex
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;

    if (mask.ends[mid] < rawIndex) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  if (lo < f && rawIndex >= mask.starts[lo]) {
    return { folded: true, slot: lo };
  }

  return { folded: false, slot: lo };
};

export const rebuildMaskForTouchedSlots = (
  rawMap: HeightMap,
  mask: FoldMask,
  touchedSlots: ReadonlySet<number>
): FoldMask => {
  const f = mask.starts.length;
  const rawExplicitFlow = mask.rawExplicitFlow.slice();
  const rawDefaultCount = mask.rawDefaultCount.slice();
  const rawPagedPush = mask.rawPagedPush.slice();
  const defH = rawMap.defaultBlockHeight;

  for (const slot of touchedSlots) {
    const comp = rawRangeComponents(rawMap, mask.starts[slot], mask.ends[slot]);

    rawExplicitFlow[slot] = comp.explicitFlowSum;
    rawDefaultCount[slot] = comp.defaultEstimatedCount;
    rawPagedPush[slot] = comp.pagedPushSum;
  }

  const prefixDeltaFlow = new Float64Array(f + 1);
  const prefixDeltaPaged = new Float64Array(f + 1);

  for (let i = 0; i < f; i += 1) {
    const rawFlow = rawExplicitFlow[i] + rawDefaultCount[i] * defH;
    const rawPaged = rawFlow + rawPagedPush[i];
    const pH = mask.placeholders[i];

    prefixDeltaFlow[i + 1] = prefixDeltaFlow[i] + (pH - rawFlow);
    prefixDeltaPaged[i + 1] = prefixDeltaPaged[i] + (pH - rawPaged);
  }

  return Object.freeze({
    ...mask,
    defaultBlockHeight: defH,
    intervals: Object.freeze([...mask.intervals]),
    prefixDeltaFlow,
    prefixDeltaPaged,
    rawDefaultCount,
    rawExplicitFlow,
    rawPagedPush,
  });
};

const remapFoldedIntervalsOnSplice = (
  intervals: readonly HeightMapFoldedInterval[],
  clampedStart: number,
  clampedDelete: number,
  insertCount: number,
  nextCount: number
): readonly HeightMapFoldedInterval[] => {
  if (intervals.length === 0 || nextCount <= 0) return EMPTY_FOLDED_INTERVALS;

  const deleteEnd = clampedStart + clampedDelete - 1;
  const delta = insertCount - clampedDelete;
  const next: HeightMapFoldedInterval[] = [];

  for (const iv of intervals) {
    if (iv.endIndex < clampedStart) {
      next.push(iv);
      continue;
    }
    if (clampedDelete === 0) {
      if (iv.startIndex >= clampedStart) {
        next.push(
          Object.freeze({
            endIndex: iv.endIndex + delta,
            placeholderHeight: iv.placeholderHeight ?? 0,
            startIndex: iv.startIndex + delta,
          })
        );
      } else {
        // Insertion inside an existing folded interval expands its end boundary.
        next.push(
          Object.freeze({
            endIndex: iv.endIndex + delta,
            placeholderHeight: iv.placeholderHeight ?? 0,
            startIndex: iv.startIndex,
          })
        );
      }
      continue;
    }

    if (iv.startIndex > deleteEnd) {
      next.push(
        Object.freeze({
          endIndex: iv.endIndex + delta,
          placeholderHeight: iv.placeholderHeight ?? 0,
          startIndex: iv.startIndex + delta,
        })
      );
      continue;
    }

    // Overlapping deletion: if completely deleted, drop; otherwise shrink surviving bounds.
    if (iv.startIndex >= clampedStart && iv.endIndex <= deleteEnd) {
      continue;
    }

    const nextStart =
      iv.startIndex < clampedStart ? iv.startIndex : clampedStart + insertCount;
    const nextEnd =
      iv.endIndex > deleteEnd ? iv.endIndex + delta : clampedStart - 1;

    if (nextStart <= nextEnd && nextStart >= 0 && nextEnd < nextCount) {
      next.push(
        Object.freeze({
          endIndex: nextEnd,
          placeholderHeight: iv.placeholderHeight ?? 0,
          startIndex: nextStart,
        })
      );
    }
  }

  return normalizeFoldedIntervals(next, nextCount);
};

export const applyFoldedIntervals = (
  map: HeightMap,
  intervals: readonly HeightMapFoldedInterval[]
): HeightMap => {
  const existing = FOLDED_HEIGHT_MAP_STATE.get(map);
  const rawMap = existing ? existing.rawMap : map;
  const normalized = normalizeFoldedIntervals(intervals, rawMap.count);

  if (normalized.length === 0) return rawMap;
  if (
    existing &&
    areFoldedIntervalsEqual(existing.mask.intervals, normalized)
  ) {
    return map;
  }

  return createFoldedHeightMap(rawMap, buildFoldMask(rawMap, normalized));
};

export const createFoldedHeightMap = (
  rawMap: HeightMap,
  mask: FoldMask
): HeightMap => {
  const { count } = rawMap;
  const f = mask.starts.length;
  const visibleCount = count - mask.prefixHiddenCount[f];

  const totalHeight = (mode: HeightMapCoordinateMode = 'flow'): number => {
    if (count === 0) return 0;
    const rawTotal = rawPrefixSigned(rawMap, count, mode);
    const delta =
      mode === 'paged' ? mask.prefixDeltaPaged[f] : mask.prefixDeltaFlow[f];

    return Math.max(0, rawTotal + delta);
  };

  const isIndexFolded = (index: number): boolean => {
    if (!Number.isInteger(index) || index < 0 || index >= count) return false;

    return findFoldIntervalSlot(mask, index).folded;
  };

  const rawIndexToVisibleIndex = (rawIndex: number): number => {
    if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= count) {
      return -1;
    }

    const { folded, slot } = findFoldIntervalSlot(mask, rawIndex);

    return folded ? -1 : rawIndex - mask.prefixHiddenCount[slot];
  };

  const visibleIndexToRawIndex = (visibleIndex: number): number => {
    if (
      !Number.isInteger(visibleIndex) ||
      visibleIndex < 0 ||
      visibleIndex >= visibleCount
    ) {
      return -1;
    }

    let lo = 0;
    let hi = f;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const visibleBeforeMid = mask.starts[mid] - mask.prefixHiddenCount[mid];

      if (visibleBeforeMid <= visibleIndex) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    return visibleIndex + mask.prefixHiddenCount[lo];
  };

  const blockAtIndex = (index: number): HeightMapBlock | null => {
    const rawBlock = rawMap.blockAtIndex(index);

    if (!rawBlock) return null;

    const { folded, slot } = findFoldIntervalSlot(mask, index);

    if (!folded) {
      const dFlow = mask.prefixDeltaFlow[slot];
      const dPaged = mask.prefixDeltaPaged[slot];

      if (dFlow === 0 && dPaged === 0) return rawBlock;

      return Object.freeze({
        ...rawBlock,
        bottom: rawBlock.bottom + dPaged,
        folded: false,
        naturalBottom: rawBlock.naturalBottom + dFlow,
        naturalTop: rawBlock.naturalTop + dFlow,
        top: rawBlock.top + dPaged,
      });
    }

    const startIdx = mask.starts[slot];
    const pH = mask.placeholders[slot];
    const foldFlowTop =
      rawPrefixSigned(rawMap, startIdx, 'flow') + mask.prefixDeltaFlow[slot];
    const foldPagedTop =
      rawPrefixSigned(rawMap, startIdx, 'paged') + mask.prefixDeltaPaged[slot];

    if (index === startIdx) {
      return Object.freeze({
        ...rawBlock,
        bottom: foldPagedTop + pH,
        folded: true,
        height: pH,
        naturalBottom: foldFlowTop + pH,
        naturalTop: foldFlowTop,
        top: foldPagedTop,
      });
    }

    return Object.freeze({
      ...rawBlock,
      bottom: foldPagedTop + pH,
      folded: true,
      height: 0,
      naturalBottom: foldFlowTop + pH,
      naturalTop: foldFlowTop + pH,
      top: foldPagedTop + pH,
    });
  };

  const firstEffectiveBlock = (): HeightMapBlock | null => {
    if (count === 0) return null;
    const firstVisibleRaw =
      visibleCount > 0 ? visibleIndexToRawIndex(0) : count;
    let firstPlaceholderRaw = count;

    for (let i = 0; i < f; i += 1) {
      if (mask.placeholders[i] > 0) {
        firstPlaceholderRaw = mask.starts[i];
        break;
      }
    }

    const bestRaw = Math.min(firstVisibleRaw, firstPlaceholderRaw);

    return bestRaw < count ? blockAtIndex(bestRaw) : null;
  };

  const lastEffectiveBlock = (): HeightMapBlock | null => {
    if (count === 0) return null;
    const lastVisibleRaw =
      visibleCount > 0 ? visibleIndexToRawIndex(visibleCount - 1) : -1;
    let lastPlaceholderRaw = -1;

    for (let i = f - 1; i >= 0; i -= 1) {
      if (mask.placeholders[i] > 0) {
        lastPlaceholderRaw = mask.starts[i];
        break;
      }
    }

    const bestRaw = Math.max(lastVisibleRaw, lastPlaceholderRaw);

    return bestRaw >= 0 ? blockAtIndex(bestRaw) : null;
  };

  const blockAtY = (
    y: number,
    mode: HeightMapCoordinateMode = 'flow'
  ): HeightMapBlock | null => {
    if (count === 0) return null;

    const total = totalHeight(mode);

    if (visibleCount === 0 && total === 0) return null;
    if (!Number.isFinite(y) || y <= 0) return firstEffectiveBlock();
    if (y >= total) return lastEffectiveBlock();

    const deltas =
      mode === 'paged' ? mask.prefixDeltaPaged : mask.prefixDeltaFlow;

    if (hasNegativeSignedGaps(rawMap)) {
      const sparseState = SPARSE_HEIGHT_MAP_STATE.get(rawMap);
      const btreeState =
        BTREE_HEIGHT_MAP_STATE.get(rawMap) ??
        (sparseState
          ? BTREE_HEIGHT_MAP_STATE.get(sparseState.materialize())
          : undefined);
      let best: HeightMapBlock | null = null;
      let cursor = 0;

      for (let slot = 0; slot <= f; slot += 1) {
        const segEnd = slot < f ? mask.starts[slot] - 1 : count - 1;

        if (cursor <= segEnd) {
          const delta = deltas[slot];
          const rawTarget = y - delta;

          if (btreeState?.root) {
            const hit = findBlockAtYSigned(
              btreeState.root,
              rawTarget,
              btreeState.defaultBlockHeight,
              mode,
              cursor,
              segEnd
            );

            if (hit) {
              best = blockAtIndex(hit.index);
            }
          } else {
            rawMap.forEachRange(cursor, segEnd, (rawBlock) => {
              const top =
                (mode === 'paged' ? rawBlock.top : rawBlock.naturalTop) + delta;
              const bottom =
                (mode === 'paged' ? rawBlock.bottom : rawBlock.naturalBottom) +
                delta;

              if (y >= top && y < bottom) {
                best = blockAtIndex(rawBlock.index);
              }
            });
          }
        }

        if (slot < f) {
          const pH = mask.placeholders[slot];

          if (pH > 0) {
            const foldTop =
              rawPrefixSigned(rawMap, mask.starts[slot], mode) + deltas[slot];

            if (y >= foldTop && y < foldTop + pH) {
              best = blockAtIndex(mask.starts[slot]);
            }
          }
          cursor = mask.ends[slot] + 1;
        }
      }

      if (best) return best;
    }

    // O(log F * log N) monotone search across folded intervals.
    let lo = 0;
    let hi = f;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const foldTop =
        rawPrefixSigned(rawMap, mask.starts[mid], mode) + deltas[mid];
      const foldBottom = foldTop + mask.placeholders[mid];

      if (y < foldTop) {
        hi = mid;
      } else if (y < foldBottom) {
        return blockAtIndex(mask.starts[mid]);
      } else {
        lo = mid + 1;
      }
    }

    // `y` lies in the visible gap between interval `lo - 1` and interval `lo`.
    const gapStart = lo === 0 ? 0 : mask.ends[lo - 1] + 1;
    const gapEnd = lo < f ? mask.starts[lo] - 1 : count - 1;

    if (gapStart <= gapEnd) {
      const rawY = y - deltas[lo];
      const rawHit = rawMap.blockAtY(rawY, mode);
      const rawIdx = rawHit
        ? Math.min(gapEnd, Math.max(gapStart, rawHit.index))
        : gapStart;

      return blockAtIndex(rawIdx);
    }

    // Adjacent folds with zero-height gap: return the nearest effective block.
    if (lo < f && mask.placeholders[lo] > 0) {
      return blockAtIndex(mask.starts[lo]);
    }
    if (lo > 0 && mask.placeholders[lo - 1] > 0) {
      return blockAtIndex(mask.starts[lo - 1]);
    }

    return firstEffectiveBlock();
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

    const firstHit = blockAtY(Math.max(0, startY), mode);
    const lastHit = blockAtY(Math.max(startY, endY), mode);

    if (!firstHit || !lastHit) {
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

    let startIndex = firstHit.index;
    let endIndex = lastHit.index;

    if (safeOverscan > 0 && visibleCount > 0) {
      const firstSlot = findFoldIntervalSlot(mask, firstHit.index);
      const firstVisRank = firstSlot.folded
        ? mask.starts[firstSlot.slot] - mask.prefixHiddenCount[firstSlot.slot]
        : firstHit.index - mask.prefixHiddenCount[firstSlot.slot];
      const expandedStartVis = Math.max(0, firstVisRank - safeOverscan);
      const expandedStartRaw = visibleIndexToRawIndex(expandedStartVis);

      if (expandedStartRaw >= 0 && expandedStartRaw < startIndex) {
        startIndex = expandedStartRaw;
      }

      const lastSlot = findFoldIntervalSlot(mask, lastHit.index);
      const lastVisRank = lastSlot.folded
        ? mask.starts[lastSlot.slot] - mask.prefixHiddenCount[lastSlot.slot] - 1
        : lastHit.index - mask.prefixHiddenCount[lastSlot.slot];
      const expandedEndVis = Math.min(
        visibleCount - 1,
        Math.max(0, lastVisRank + safeOverscan)
      );
      const expandedEndRaw = visibleIndexToRawIndex(expandedEndVis);

      if (expandedEndRaw >= 0 && expandedEndRaw > endIndex) {
        endIndex = expandedEndRaw;
      }
    }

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

  const foldedHeightMap: HeightMap = Object.freeze({
    applyPageBreakPushes: (updates) => {
      const nextRaw = rawMap.applyPageBreakPushes(updates);

      if (nextRaw === rawMap) return foldedHeightMap;

      let touched: Set<number> | null = null;

      for (const u of updates) {
        const slot = findFoldIntervalSlot(mask, u.index);

        if (slot.folded) {
          touched ??= new Set();
          touched.add(slot.slot);
        }
      }

      return createFoldedHeightMap(
        nextRaw,
        touched ? rebuildMaskForTouchedSlots(nextRaw, mask, touched) : mask
      );
    },
    blockAtIndex,
    blockAtY,
    count,
    defaultBlockHeight: rawMap.defaultBlockHeight,
    foldedIntervals: mask.intervals,
    forEachRange: (startIndex, endIndex, visitor) => {
      if (count === 0 || endIndex < startIndex || startIndex >= count) return;
      const from = Math.max(0, startIndex);
      const to = Math.min(count - 1, endIndex);

      for (let i = from; i <= to; i += 1) {
        const block = blockAtIndex(i);

        if (block) visitor(block);
      }
    },
    isIndexFolded,
    meanMeasuredHeight: () => rawMap.meanMeasuredHeight(),
    measuredCount: rawMap.measuredCount,
    rangeSpan,
    rawIndexToVisibleIndex,
    setDefaultBlockHeight: (nextHeight) => {
      const nextRaw = rawMap.setDefaultBlockHeight(nextHeight);

      if (nextRaw === rawMap) return foldedHeightMap;

      return createFoldedHeightMap(
        nextRaw,
        rebuildMaskForDefaultHeight(mask, nextHeight)
      );
    },
    setFoldedIntervals: (intervals) =>
      applyFoldedIntervals(foldedHeightMap, intervals),
    setMeasured: (index, expectedKey, measurement) => {
      const nextRaw = rawMap.setMeasured(index, expectedKey, measurement);

      if (nextRaw === rawMap) return foldedHeightMap;

      const slot = findFoldIntervalSlot(mask, index);

      return createFoldedHeightMap(
        nextRaw,
        slot.folded
          ? rebuildMaskForTouchedSlots(nextRaw, mask, new Set([slot.slot]))
          : mask
      );
    },
    splice: (startIndex, deleteCount, insertEntries = []) => {
      const clampedStart = Math.max(0, Math.min(count, startIndex));
      const clampedDelete = Math.max(
        0,
        Math.min(count - clampedStart, deleteCount)
      );
      const nextRaw = rawMap.splice(startIndex, deleteCount, insertEntries);

      if (nextRaw === rawMap) return foldedHeightMap;

      const remapped = remapFoldedIntervalsOnSplice(
        mask.intervals,
        clampedStart,
        clampedDelete,
        insertEntries.length,
        nextRaw.count
      );

      return remapped.length === 0
        ? nextRaw
        : createFoldedHeightMap(nextRaw, buildFoldMask(nextRaw, remapped));
    },
    totalHeight,
    updateMeta: (index, expectedKey, patch) => {
      const nextRaw = rawMap.updateMeta(index, expectedKey, patch);

      if (nextRaw === rawMap) return foldedHeightMap;

      const slot = findFoldIntervalSlot(mask, index);

      return createFoldedHeightMap(
        nextRaw,
        slot.folded
          ? rebuildMaskForTouchedSlots(nextRaw, mask, new Set([slot.slot]))
          : mask
      );
    },
    visibleCount,
    visibleIndexToRawIndex,
    visibleRange,
  });

  FOLDED_HEIGHT_MAP_STATE.set(foldedHeightMap, {
    mask,
    rawMap,
  });

  return foldedHeightMap;
};
