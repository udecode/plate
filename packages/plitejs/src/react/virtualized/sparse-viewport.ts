import React from 'react';

import type { NodeKey } from '../..';
import {
  createHeightMap,
  type HeightMap,
  type HeightMapViewportRange,
} from '../../layout/height-map';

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
  getHeightMap: () => HeightMap;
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

const sparseKeyOf = (index: number): NodeKey => `sparse:${index}` as NodeKey;

/**
 * Pure headless `#17` `HeightMap` viewport controller for `totalCount`-row sparse
 * documents (such as a `DocumentSkeletonView` adapter or any `SparseViewportSource`)
 * without mounting ghost AST nodes.
 */
export const createSparseHeightMapViewport = (
  options: SparseHeightMapViewportOptions
): SparseHeightMapViewportController => {
  const { onViewportRangeChange, overscan = 4, source } = options;
  const fallbackHeight = Math.max(
    1,
    options.estimatedBlockSize ?? source.defaultBlockHeight ?? 32
  );

  const measuredByBlockId = new Map<string, number>();
  const blockIdAtIndex = new Map<number, string>();

  const buildMap = (count: number, defaultHeight: number): HeightMap => {
    blockIdAtIndex.clear();
    const entries = new Array<{
      estimatedHeight?: number;
      height?: number;
      key: NodeKey;
      measured?: boolean;
    }>(count);

    for (let i = 0; i < count; i += 1) {
      const id = source.getBlockId(i);

      if (id !== null) {
        blockIdAtIndex.set(i, id);
      }
      const measured = id !== null ? measuredByBlockId.get(id) : undefined;

      if (measured !== undefined) {
        entries[i] = {
          height: measured,
          key: sparseKeyOf(i),
          measured: true,
        };
        continue;
      }
      const hint = source.getHeightHint(i);

      entries[i] =
        hint !== undefined && Number.isFinite(hint) && hint > 0
          ? { estimatedHeight: hint, key: sparseKeyOf(i) }
          : { key: sparseKeyOf(i) };
    }

    return createHeightMap(entries, { defaultBlockHeight: defaultHeight });
  };

  let scrollTop = 0;
  let viewportHeight = fallbackHeight * 16;
  let heightMap = buildMap(
    Math.max(0, source.totalCount),
    source.defaultBlockHeight ?? fallbackHeight
  );
  const listeners = new Set<() => void>();
  let lastRange: HeightMapViewportRange | null = null;

  const computeState = (): SparseHeightMapViewportState => {
    const { count } = heightMap;
    const totalHeight = heightMap.totalHeight('flow');

    if (count === 0) {
      return Object.freeze({
        bottomSpacerHeight: 0,
        endIndex: -1,
        startIndex: 0,
        topSpacerHeight: 0,
        totalCount: 0,
        totalHeight: 0,
      });
    }

    const clampedTop = Math.max(0, Math.min(totalHeight, scrollTop));
    const visibleBottom = Math.min(
      totalHeight,
      clampedTop + Math.max(1, viewportHeight)
    );
    const firstBlock = heightMap.blockAtY(clampedTop, 'flow');
    const lastBlock = heightMap.blockAtY(
      Math.max(clampedTop, visibleBottom - 1),
      'flow'
    );
    const rawStart = firstBlock ? firstBlock.index : 0;
    const rawEnd = lastBlock ? lastBlock.index : count - 1;
    const startIndex = Math.max(0, rawStart - overscan);
    const endIndex = Math.min(count - 1, rawEnd + overscan);
    const startBlock = heightMap.blockAtIndex(startIndex);
    const endBlock = heightMap.blockAtIndex(endIndex);
    const topSpacerHeight = startBlock ? startBlock.naturalTop : 0;
    const endBottom = endBlock ? endBlock.naturalBottom : totalHeight;
    const bottomSpacerHeight = Math.max(0, totalHeight - endBottom);

    return Object.freeze({
      bottomSpacerHeight,
      endIndex,
      startIndex,
      topSpacerHeight,
      totalCount: count,
      totalHeight,
    });
  };

  let currentState = computeState();

  const emitIfChanged = (next: SparseHeightMapViewportState): void => {
    const rangeChanged =
      lastRange === null ||
      lastRange.startIndex !== next.startIndex ||
      lastRange.endIndex !== next.endIndex;
    const stateChanged =
      currentState.startIndex !== next.startIndex ||
      currentState.endIndex !== next.endIndex ||
      currentState.topSpacerHeight !== next.topSpacerHeight ||
      currentState.bottomSpacerHeight !== next.bottomSpacerHeight ||
      currentState.totalCount !== next.totalCount ||
      currentState.totalHeight !== next.totalHeight;

    currentState = next;
    if (rangeChanged) {
      lastRange = Object.freeze({
        bottomSpacerHeight: next.bottomSpacerHeight,
        endIndex: next.endIndex,
        startIndex: next.startIndex,
        topSpacerHeight: next.topSpacerHeight,
      });
      onViewportRangeChange?.(lastRange);
    }
    if (stateChanged) {
      for (const listener of [...listeners]) {
        listener();
      }
    }
  };

  const syncFromSource = (): SparseHeightMapViewportState => {
    const nextCount = Math.max(0, source.totalCount);
    const nextDefault = source.defaultBlockHeight ?? fallbackHeight;

    if (heightMap.count !== nextCount) {
      heightMap = buildMap(nextCount, nextDefault);
    } else {
      if (heightMap.defaultBlockHeight !== nextDefault) {
        heightMap = heightMap.setDefaultBlockHeight(nextDefault);
      }
      // Refresh visible window + any previously tracked block slots for reorders or new hints.
      const scanStart = Math.max(0, currentState.startIndex - overscan * 4);
      const scanEnd = Math.min(
        nextCount - 1,
        currentState.endIndex + overscan * 4
      );
      const indicesToCheck = new Set<number>();

      for (let i = scanStart; i <= scanEnd; i += 1) {
        indicesToCheck.add(i);
      }
      for (const idx of blockIdAtIndex.keys()) {
        if (idx >= 0 && idx < nextCount) {
          indicesToCheck.add(idx);
        }
      }

      for (const i of indicesToCheck) {
        const block = heightMap.blockAtIndex(i);

        if (!block) continue;
        const id = source.getBlockId(i);
        const prevId = blockIdAtIndex.get(i);

        if (id !== null && prevId !== id) {
          blockIdAtIndex.set(i, id);
          const knownMeasured = measuredByBlockId.get(id);

          if (knownMeasured !== undefined) {
            heightMap = heightMap.setMeasured(i, block.key, {
              height: knownMeasured,
            });
            continue;
          }
          if (block.measured) {
            const hint = source.getHeightHint(i);

            heightMap = heightMap.updateMeta(i, block.key, {
              estimatedHeight:
                hint !== undefined && Number.isFinite(hint) && hint > 0
                  ? hint
                  : null,
              measured: false,
            });
            continue;
          }
        } else if (id === null && prevId !== undefined) {
          blockIdAtIndex.delete(i);
          if (block.measured) {
            const hint = source.getHeightHint(i);

            heightMap = heightMap.updateMeta(i, block.key, {
              estimatedHeight:
                hint !== undefined && Number.isFinite(hint) && hint > 0
                  ? hint
                  : null,
              measured: false,
            });
            continue;
          }
        }

        if (block.measured) continue;
        const hint = source.getHeightHint(i);

        if (
          hint !== undefined &&
          Number.isFinite(hint) &&
          hint > 0 &&
          block.estimatedHeight !== hint
        ) {
          heightMap = heightMap.updateMeta(i, block.key, {
            estimatedHeight: hint,
          });
        }
      }
    }
    const next = computeState();

    emitIfChanged(next);

    return next;
  };

  let sourceUnsub: (() => void) | null = null;
  const attachSource = (): void => {
    if (sourceUnsub !== null) return;
    sourceUnsub = source.subscribe(() => {
      syncFromSource();
    });
  };
  const detachSource = (): void => {
    if (sourceUnsub === null) return;
    const unsub = sourceUnsub;

    sourceUnsub = null;
    unsub();
  };

  // Only subscribe eagerly when a headless caller passed onViewportRangeChange directly;
  // React hook callers rely on refcounted subscribe/unsubscribe for StrictMode safety.
  if (onViewportRangeChange) {
    attachSource();
    lastRange = Object.freeze({
      bottomSpacerHeight: currentState.bottomSpacerHeight,
      endIndex: currentState.endIndex,
      startIndex: currentState.startIndex,
      topSpacerHeight: currentState.topSpacerHeight,
    });
    onViewportRangeChange(lastRange);
  }

  return Object.freeze({
    destroy: () => {
      detachSource();
      listeners.clear();
    },
    getHeightMap: () => heightMap,
    measureBlock: (index, height) => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= heightMap.count ||
        !Number.isFinite(height) ||
        height <= 0
      ) {
        return;
      }
      const existing = heightMap.blockAtIndex(index);

      if (!existing) return;
      const id = source.getBlockId(index);

      if (id !== null) {
        measuredByBlockId.set(id, height);
        blockIdAtIndex.set(index, id);
      }
      heightMap = heightMap.setMeasured(index, existing.key, { height });
      emitIfChanged(computeState());
    },
    scrollToIndex: (index) => {
      const clamped = Math.max(
        0,
        Math.min(heightMap.count - 1, Math.floor(index))
      );
      const block = heightMap.blockAtIndex(clamped);
      const targetTop = block ? block.naturalTop : 0;

      scrollTop = targetTop;
      emitIfChanged(computeState());

      return targetTop;
    },
    setScrollWindow: (nextScrollTop, nextViewportHeight) => {
      scrollTop = Math.max(
        0,
        Number.isFinite(nextScrollTop) ? nextScrollTop : 0
      );
      viewportHeight = Math.max(
        1,
        Number.isFinite(nextViewportHeight)
          ? nextViewportHeight
          : viewportHeight
      );
      const next = computeState();

      emitIfChanged(next);

      return next;
    },
    snapshot: () => currentState,
    subscribe: (listener) => {
      listeners.add(listener);
      if (sourceUnsub === null) {
        attachSource();
        if (source.totalCount !== heightMap.count) {
          syncFromSource();
        }
      }

      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && !onViewportRangeChange) {
          detachSource();
        }
      };
    },
    syncFromSource,
  });
};

/** Return value of `useSparseHeightMapViewport` with window state and measurement helpers. */
export type UseSparseHeightMapViewportResult = SparseHeightMapViewportState &
  Readonly<{
    measureBlock: (index: number, height: number) => void;
    scrollToIndex: (index: number) => number;
    setScrollWindow: (scrollTop: number, viewportHeight: number) => void;
  }>;

/**
 * React hook driving a true `totalCount`-row `#17` `HeightMap` viewport over any
 * structural `SparseViewportSource` (such as a `DocumentSkeletonView` adapter).
 */
export const useSparseHeightMapViewport = (
  options: SparseHeightMapViewportOptions
): UseSparseHeightMapViewportResult => {
  const onRangeRef = React.useRef(options.onViewportRangeChange);

  React.useLayoutEffect(() => {
    onRangeRef.current = options.onViewportRangeChange;
  }, [options.onViewportRangeChange]);

  const controller = React.useMemo(
    () =>
      createSparseHeightMapViewport({
        estimatedBlockSize: options.estimatedBlockSize,
        overscan: options.overscan,
        source: options.source,
      }),
    [options.estimatedBlockSize, options.overscan, options.source]
  );

  const snap = React.useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot
  );

  React.useEffect(() => {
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

  return React.useMemo(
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
};
