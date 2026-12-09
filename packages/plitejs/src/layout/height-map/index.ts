import type { NodeKey } from '../../interfaces/editor';
import { buildTreeFromEntries, createHeightMapInstance } from './btree';
import {
  applyFoldedIntervals,
  createFoldedHeightMap,
  FOLDED_HEIGHT_MAP_STATE,
  findFoldIntervalSlot,
  rebuildMaskForTouchedSlots,
} from './folded';
import {
  createSparseUniformHeightMap,
  isPlainDefaultEntryInput,
  SPARSE_HEIGHT_MAP_STATE,
} from './sparse';
import {
  assertPositiveFinite,
  DEFAULT_BLOCK_HEIGHT,
  type HeightMap,
  type HeightMapEntry,
  type HeightMapEntryInput,
  type HeightMapNode,
  lowerBoundNumber,
  MAX_DEGREE,
  MIN_DEGREE,
  normalizeEntry,
  normalizeFinite,
  normalizeNonNegative,
} from './types';

export type {
  HeightMap,
  HeightMapCoordinateMode,
  HeightMapEntryInput,
  HeightMapFoldedInterval,
  HeightMapViewportRange,
} from './types';

export const batchSetHeightMapMeasured = (
  map: HeightMap,
  updates: ReadonlyArray<{
    collapsedMarginTop?: number;
    height: number;
    index: number;
    key: NodeKey;
  }>
): HeightMap => {
  const uLen = updates.length;

  if (uLen === 0) return map;

  const foldedState = FOLDED_HEIGHT_MAP_STATE.get(map);

  if (foldedState) {
    const nextRaw = batchSetHeightMapMeasured(foldedState.rawMap, updates);

    if (nextRaw === foldedState.rawMap) return map;

    let touched: Set<number> | null = null;

    for (const u of updates) {
      const slot = findFoldIntervalSlot(foldedState.mask, u.index);

      if (slot.folded) {
        touched ??= new Set();
        touched.add(slot.slot);
      }
    }

    return createFoldedHeightMap(
      nextRaw,
      touched
        ? rebuildMaskForTouchedSlots(nextRaw, foldedState.mask, touched)
        : foldedState.mask
    );
  }

  const sparse = SPARSE_HEIGHT_MAP_STATE.get(map);

  if (!sparse || uLen === 1) {
    let nextMap = map;

    for (const u of updates) {
      nextMap = nextMap.setMeasured(u.index, u.key, {
        ...(u.collapsedMarginTop !== undefined
          ? { collapsedMarginTop: u.collapsedMarginTop }
          : {}),
        height: u.height,
      });
    }

    return nextMap;
  }

  const {
    defaultBlockHeight,
    fromOverrides,
    keys,
    overrideEntries,
    overrideIndices,
  } = sparse;
  const count = keys.length;
  const kCount = overrideIndices.length;

  // Deduplicate and sort valid updates by index (last write wins for duplicate indexes).
  const byIndex = new Map<
    number,
    { collapsedMarginTop?: number; height: number }
  >();

  for (const u of updates) {
    const idx = u.index;

    if (!Number.isInteger(idx) || idx < 0 || idx >= count) continue;
    if (keys[idx] !== u.key) continue;
    byIndex.set(idx, {
      collapsedMarginTop:
        u.collapsedMarginTop !== undefined
          ? normalizeFinite(u.collapsedMarginTop, 0)
          : undefined,
      height: normalizeNonNegative(u.height, 0),
    });
  }

  if (byIndex.size === 0) return map;

  const sortedIndexes = Array.from(byIndex.keys()).sort((a, b) => a - b);
  const sLen = sortedIndexes.length;

  // Fast check: if every target override already has measured === true and identical geometry, bail out.
  let anyChanged = false;

  for (const idx of sortedIndexes) {
    const next = byIndex.get(idx);

    if (!next) continue;
    const pos = kCount === 0 ? 0 : lowerBoundNumber(overrideIndices, idx);

    if (pos < kCount && overrideIndices[pos] === idx) {
      const existing = overrideEntries[pos];
      const nextMargin =
        next.collapsedMarginTop === undefined
          ? existing.collapsedMarginTop
          : next.collapsedMarginTop;

      if (
        !existing.measured ||
        existing.height !== next.height ||
        existing.collapsedMarginTop !== nextMargin
      ) {
        anyChanged = true;
        break;
      }
    } else {
      anyChanged = true;
      break;
    }
  }

  if (!anyChanged) return map;

  const nextIndices: number[] = [];
  const nextEntries: HeightMapEntry[] = [];
  let oi = 0;
  let si = 0;

  while (oi < kCount && si < sLen) {
    const oIdx = overrideIndices[oi];
    const sIdx = sortedIndexes[si];

    if (oIdx < sIdx) {
      nextIndices.push(oIdx);
      nextEntries.push(overrideEntries[oi]);
      oi += 1;
    } else if (oIdx === sIdx) {
      const existing = overrideEntries[oi];
      const next = byIndex.get(sIdx);
      const nextHeight = next?.height ?? 0;
      const nextMargin =
        next?.collapsedMarginTop === undefined
          ? existing.collapsedMarginTop
          : next.collapsedMarginTop;

      nextIndices.push(oIdx);
      nextEntries.push(
        existing.measured &&
          existing.height === nextHeight &&
          existing.collapsedMarginTop === nextMargin
          ? existing
          : Object.freeze({
              ...existing,
              collapsedMarginTop: nextMargin,
              estimatedHeight: null,
              height: nextHeight,
              measured: true,
            })
      );
      oi += 1;
      si += 1;
    } else {
      const next = byIndex.get(sIdx);
      const nextHeight = next?.height ?? 0;
      const nextMargin = next?.collapsedMarginTop ?? 0;

      nextIndices.push(sIdx);
      nextEntries.push(
        Object.freeze({
          blockHash: '',
          collapsedMarginTop: nextMargin,
          estimatedHeight: null,
          flowFlags: 0,
          height: nextHeight,
          key: keys[sIdx],
          measured: true,
          pageBreakPush: 0,
        })
      );
      si += 1;
    }
  }

  while (oi < kCount) {
    nextIndices.push(overrideIndices[oi]);
    nextEntries.push(overrideEntries[oi]);
    oi += 1;
  }

  while (si < sLen) {
    const sIdx = sortedIndexes[si];
    const next = byIndex.get(sIdx);
    const nextHeight = next?.height ?? 0;
    const nextMargin = next?.collapsedMarginTop ?? 0;

    nextIndices.push(sIdx);
    nextEntries.push(
      Object.freeze({
        blockHash: '',
        collapsedMarginTop: nextMargin,
        estimatedHeight: null,
        flowFlags: 0,
        height: nextHeight,
        key: keys[sIdx],
        measured: true,
        pageBreakPush: 0,
      })
    );
    si += 1;
  }

  return fromOverrides(keys, defaultBlockHeight, nextIndices, nextEntries);
};

const EMPTY_OVERRIDE_INDICES: readonly number[] = Object.freeze([]);
const EMPTY_OVERRIDE_ENTRIES: readonly HeightMapEntry[] = Object.freeze([]);

export const createUniformHeightMap = (
  keys: readonly NodeKey[],
  options?: Readonly<{ defaultBlockHeight?: number }>
): HeightMap => {
  const defaultBlockHeight =
    options?.defaultBlockHeight ?? DEFAULT_BLOCK_HEIGHT;

  assertPositiveFinite(defaultBlockHeight, 'defaultBlockHeight');

  return createSparseUniformHeightMap(
    keys,
    defaultBlockHeight,
    EMPTY_OVERRIDE_INDICES,
    EMPTY_OVERRIDE_ENTRIES,
    applyFoldedIntervals
  );
};

export const createHeightMap = (
  entries: readonly HeightMapEntryInput[],
  options?: Readonly<{ defaultBlockHeight?: number }>
): HeightMap => {
  const defaultBlockHeight =
    options?.defaultBlockHeight ?? DEFAULT_BLOCK_HEIGHT;

  assertPositiveFinite(defaultBlockHeight, 'defaultBlockHeight');

  if (entries.length >= 64) {
    let allPlain = true;

    for (const entry of entries) {
      if (!isPlainDefaultEntryInput(entry)) {
        allPlain = false;
        break;
      }
    }
    if (allPlain) {
      const keys = new Array<NodeKey>(entries.length);

      for (let i = 0; i < entries.length; i += 1) {
        keys[i] = entries[i].key;
      }
      return createSparseUniformHeightMap(
        keys,
        defaultBlockHeight,
        EMPTY_OVERRIDE_INDICES,
        EMPTY_OVERRIDE_ENTRIES,
        applyFoldedIntervals
      );
    }
  }

  return createHeightMapInstance(
    buildTreeFromEntries(entries.map(normalizeEntry)),
    defaultBlockHeight,
    applyFoldedIntervals
  );
};

/** Internal diagnostic inspector for B-tree balance proofs (not exported publicly). */
const inspectHeightMapBalance = (
  entries: readonly HeightMapEntryInput[],
  defaultBlockHeight = DEFAULT_BLOCK_HEIGHT
) => {
  const root = buildTreeFromEntries(entries.map(normalizeEntry));
  const check = (
    node: HeightMapNode | null,
    isRoot: boolean
  ): {
    depth: number;
    maxDegree: number;
    minNonRootDegree: number;
    nodeCount: number;
  } => {
    if (!node) {
      return {
        depth: 0,
        maxDegree: 0,
        minNonRootDegree: MIN_DEGREE,
        nodeCount: 0,
      };
    }
    if (node.kind === 'leaf') {
      const len = node.entries.length;

      if (len > MAX_DEGREE) {
        throw new Error(`Leaf exceeded MAX_DEGREE (${len} > ${MAX_DEGREE}).`);
      }
      if (!isRoot && len < MIN_DEGREE) {
        throw new Error(
          `Non-root leaf below MIN_DEGREE (${len} < ${MIN_DEGREE}).`
        );
      }

      return {
        depth: 1,
        maxDegree: len,
        minNonRootDegree: isRoot ? MIN_DEGREE : len,
        nodeCount: 1,
      };
    }

    const len = node.children.length;

    if (len > MAX_DEGREE) {
      throw new Error(
        `Internal node exceeded MAX_DEGREE (${len} > ${MAX_DEGREE}).`
      );
    }
    if (!isRoot && len < MIN_DEGREE) {
      throw new Error(
        `Non-root internal node below MIN_DEGREE (${len} < ${MIN_DEGREE}).`
      );
    }
    if (isRoot && len < 2) {
      throw new Error(`Root internal node has fewer than 2 children (${len}).`);
    }

    let expectedDepth: number | null = null;
    let maxDegree = len;
    let minNonRootDegree = isRoot ? MIN_DEGREE : len;
    let nodeCount = 1;

    for (const child of node.children) {
      const stats = check(child, false);

      if (expectedDepth === null) {
        expectedDepth = stats.depth;
      } else if (stats.depth !== expectedDepth) {
        throw new Error(
          `Unbalanced leaf depths (${stats.depth} vs ${expectedDepth}).`
        );
      }
      maxDegree = Math.max(maxDegree, stats.maxDegree);
      minNonRootDegree = Math.min(minNonRootDegree, stats.minNonRootDegree);
      nodeCount += stats.nodeCount;
    }

    return {
      depth: (expectedDepth ?? 0) + 1,
      maxDegree,
      minNonRootDegree,
      nodeCount,
    };
  };

  assertPositiveFinite(defaultBlockHeight, 'defaultBlockHeight');

  return check(root, true);
};
Object.defineProperty(createHeightMap, Symbol.for('heightMap.inspectBalance'), {
  value: inspectHeightMapBalance,
});
