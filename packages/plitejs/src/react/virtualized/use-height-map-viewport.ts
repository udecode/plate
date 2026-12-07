import React from 'react';
import { flushSync } from 'react-dom';

import type { Editor, NodeKey, Path } from '../..';
import {
  batchSetHeightMapMeasured,
  createHeightMap,
  createUniformHeightMap,
  type HeightMap,
  type HeightMapEntryInput,
  type HeightMapViewportRange,
} from '../../core/height-map';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { flushMeasure, requestMeasure } from '../request-measure';
import { canUseWindowAsScrollRoot, parseCSSPixels } from '../scroll-root';
import {
  type HeightMapAnchorHost,
  registerHeightMapAnchorHost,
} from '../viewport-bridge';
import {
  createEditableViewportPlan,
  createInitialViewportIndexes,
  type EditableViewportPlan,
} from '../viewport-plan';

export type VirtualizedEditableOptions = {
  estimatedBlockSize: number;
  heightHint?: (index: number, key: NodeKey) => number | undefined;
  onViewportRangeChange?: (range: HeightMapViewportRange) => void;
  overscan: number;
};

const TOP_LEVEL_NATIVE_SCROLLBAR_DRAG_OVERSCAN = 96;
const SCROLLBAR_POINTER_HIT_SLOP = 24;
const MAX_SCROLL_MARGIN_OBSERVED_ANCESTORS = 8;

const getElementViewportHeight = (
  element: HTMLElement | null,
  fallback: number
) => {
  if (!element) return fallback;
  if (element.clientHeight > 0) return element.clientHeight;

  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const height = parseCSSPixels(style?.height);

  if (height > 0) return height;

  const maxHeight = parseCSSPixels(style?.maxHeight);

  return maxHeight > 0 ? maxHeight : fallback;
};

const isVerticalScrollbarPointer = (
  event: PointerEvent,
  element: HTMLElement
) => {
  const rect = element.getBoundingClientRect();
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const borderLeftWidth = parseCSSPixels(style?.borderLeftWidth);
  const scrollbarWidth = Math.max(0, element.offsetWidth - element.clientWidth);
  const gutterSize = Math.max(scrollbarWidth, SCROLLBAR_POINTER_HIT_SLOP);
  const scrollbarOnLeft =
    element.clientLeft > borderLeftWidth + 1 ||
    (scrollbarWidth === 0 && style?.direction === 'rtl');
  const start = scrollbarOnLeft ? rect.left : rect.right - gutterSize;
  const end = scrollbarOnLeft ? rect.left + gutterSize : rect.right;

  return event.clientX >= start && event.clientX <= end;
};

const readScrollMargin = (
  scrollElement: HTMLElement | null,
  rootElement: HTMLElement | null,
  useWindowScroll: boolean
) => {
  if (!rootElement) return 0;

  if (useWindowScroll) {
    const view = rootElement.ownerDocument.defaultView;
    const margin =
      rootElement.getBoundingClientRect().top + (view?.scrollY ?? 0);

    return Number.isFinite(margin) && margin > 0 ? margin : 0;
  }

  if (!scrollElement || scrollElement === rootElement) {
    return 0;
  }

  const scrollRect = scrollElement.getBoundingClientRect();
  const rootRect = rootElement.getBoundingClientRect();
  const margin =
    rootRect.top -
    (scrollRect.top + (scrollElement.clientTop || 0)) +
    scrollElement.scrollTop;

  return Number.isFinite(margin) && margin > 0 ? margin : 0;
};

const observeScrollMarginElements = (
  observer: ResizeObserver,
  rootElement: HTMLElement,
  scrollElement: HTMLElement | null,
  useWindowScroll: boolean
) => {
  const stopElement = useWindowScroll
    ? rootElement.ownerDocument.body
    : scrollElement;

  observer.observe(rootElement);
  if (scrollElement && scrollElement !== rootElement) {
    observer.observe(scrollElement);
  }

  let current: HTMLElement | null = rootElement;
  let observed = 0;

  while (
    current &&
    current !== stopElement &&
    observed < MAX_SCROLL_MARGIN_OBSERVED_ANCESTORS
  ) {
    const previous = current.previousElementSibling;

    if (previous) {
      observer.observe(previous);
      observed += 1;
    }

    const parent: HTMLElement | null = current.parentElement;

    if (parent && parent !== stopElement) {
      observer.observe(parent);
      observed += 1;
    }
    current = parent;
  }
};

/**
 * Incrementally reconcile a persistent B-tree `HeightMap` with the latest
 * `topLevelNodeKeys` via common-prefix / common-suffix O(log N + K) splicing so
 * single-block edits never rebuild all N entries.
 */
export const reconcileHeightMapKeys = (
  prevMap: HeightMap,
  prevKeys: readonly NodeKey[],
  nextKeys: readonly NodeKey[],
  defaultBlockHeight: number,
  seedEntry?: (key: NodeKey, index: number) => HeightMapEntryInput
): HeightMap => {
  if (prevKeys === nextKeys) {
    return prevMap.defaultBlockHeight === defaultBlockHeight
      ? prevMap
      : prevMap.setDefaultBlockHeight(defaultBlockHeight);
  }

  let map =
    prevMap.defaultBlockHeight === defaultBlockHeight
      ? prevMap
      : prevMap.setDefaultBlockHeight(defaultBlockHeight);

  if (prevKeys.length === 0) {
    return seedEntry
      ? createHeightMap(
          nextKeys.map((key, index) => seedEntry(key, index)),
          { defaultBlockHeight }
        )
      : createUniformHeightMap(nextKeys, { defaultBlockHeight });
  }

  const prevLen = prevKeys.length;
  const nextLen = nextKeys.length;
  const minLen = Math.min(prevLen, nextLen);

  let prefix = 0;

  while (prefix < minLen && prevKeys[prefix] === nextKeys[prefix]) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < minLen - prefix &&
    prevKeys[prevLen - 1 - suffix] === nextKeys[nextLen - 1 - suffix]
  ) {
    suffix += 1;
  }

  const deleteCount = prevLen - prefix - suffix;
  const insertCount = nextLen - prefix - suffix;

  if (deleteCount === 0 && insertCount === 0) {
    return map;
  }

  // Carry over measured heights for moved/reordered keys inside the changed window.
  const reusedByKey = new Map<NodeKey, HeightMapEntryInput>();

  if (deleteCount > 0 && insertCount > 0) {
    map.forEachRange(prefix, prefix + deleteCount - 1, (block) => {
      if (block.measured || block.estimatedHeight !== null) {
        reusedByKey.set(block.key, {
          blockHash: block.blockHash,
          collapsedMarginTop: block.collapsedMarginTop,
          estimatedHeight: block.estimatedHeight,
          flowFlags: block.flowFlags,
          height: block.height,
          key: block.key,
          measured: block.measured,
          pageBreakPush: block.pageBreakPush,
        });
      }
    });
  }

  const insertEntries = new Array<HeightMapEntryInput>(insertCount);

  for (let i = 0; i < insertCount; i += 1) {
    const index = prefix + i;
    const key = nextKeys[index];

    insertEntries[i] =
      reusedByKey.get(key) ?? (seedEntry ? seedEntry(key, index) : { key });
  }

  map = map.splice(prefix, deleteCount, insertEntries);

  return map;
};

const syncObservedRowElements = (
  observer: ResizeObserver | null,
  mountedRows: Map<HTMLElement, NodeKey>,
  observedRows: Set<HTMLElement>,
  pendingMeasurements: Map<HTMLElement, number | null>
) => {
  for (const existing of mountedRows.keys()) {
    if (!existing.isConnected) {
      mountedRows.delete(existing);
      pendingMeasurements.delete(existing);
      if (observedRows.delete(existing)) {
        observer?.unobserve(existing);
      }
    }
  }

  if (!observer) return;

  for (const el of mountedRows.keys()) {
    if (el.isConnected && !observedRows.has(el)) {
      observer.observe(el, { box: 'border-box' });
      observedRows.add(el);
    }
  }
};

const readEntryBlockSize = (entry: ResizeObserverEntry): number | null => {
  const { borderBoxSize } = entry;
  const box = Array.isArray(borderBoxSize) ? borderBoxSize[0] : borderBoxSize;
  const size =
    box && typeof box === 'object' && 'blockSize' in box
      ? box.blockSize
      : undefined;

  return typeof size === 'number' && Number.isFinite(size) && size > 0
    ? size
    : null;
};

const readElementHeight = (
  el: HTMLElement,
  observedBlockSize: number | null
): number => {
  if (
    observedBlockSize !== null &&
    Number.isFinite(observedBlockSize) &&
    observedBlockSize > 0
  ) {
    return observedBlockSize;
  }

  const rectHeight = el.getBoundingClientRect().height;

  if (Number.isFinite(rectHeight) && rectHeight > 0) {
    return rectHeight;
  }

  return el.offsetHeight > 0 ? el.offsetHeight : 0;
};

type ScrollAlign = 'auto' | 'center' | 'end' | 'start';

type PendingScrollToTarget = {
  align: ScrollAlign;
  attemptsRemaining: number;
  index: number;
  key: NodeKey;
};

const MAX_SCROLL_TO_PATH_CORRECTIONS = 4;

const computeScrollToBlockOffset = ({
  align,
  blockBottom,
  blockHeight,
  blockTop,
  currentHeight,
  currentTop,
}: {
  align: ScrollAlign;
  blockBottom: number;
  blockHeight: number;
  blockTop: number;
  currentHeight: number;
  currentTop: number;
}): number | null => {
  const currentBottom = currentTop + currentHeight;

  if (align === 'start') {
    return Math.max(0, blockTop);
  }
  if (align === 'end') {
    return Math.max(0, blockBottom - currentHeight);
  }
  if (align === 'center') {
    return Math.max(0, blockTop - (currentHeight - blockHeight) / 2);
  }
  if (blockTop < currentTop) {
    return Math.max(0, blockTop);
  }
  if (blockBottom > currentBottom) {
    return Math.max(0, blockBottom - currentHeight);
  }

  return null;
};

const readScrollOffset = (
  scrollElement: HTMLElement | null,
  rootElement: HTMLElement | null,
  useWindowScroll: boolean
) => {
  if (useWindowScroll) {
    return rootElement?.ownerDocument.defaultView?.scrollY ?? 0;
  }

  return scrollElement?.scrollTop ?? 0;
};

const writeScrollOffset = (
  scrollElement: HTMLElement | null,
  rootElement: HTMLElement | null,
  useWindowScroll: boolean,
  nextScrollTop: number
) => {
  const clamped = Math.max(0, nextScrollTop);

  if (useWindowScroll) {
    const view = rootElement?.ownerDocument.defaultView;

    if (view) {
      view.scrollTo({ behavior: 'instant' as ScrollBehavior, top: clamped });
    }
    return;
  }

  if (scrollElement) {
    scrollElement.scrollTop = clamped;
  }
};

type HeightMapState = Readonly<{
  keys: readonly NodeKey[];
  map: HeightMap;
}>;

type HeightMapStore = Readonly<{
  getSnapshot: () => HeightMapState;
  set: (next: HeightMapState) => void;
  setQuiet: (next: HeightMapState) => void;
  subscribe: (listener: () => void) => () => void;
  update: (updater: (prev: HeightMapState) => HeightMapState) => void;
}>;

const createHeightMapStore = (initial: HeightMapState): HeightMapStore => {
  let snapshot = initial;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => snapshot,
    set: (next) => {
      if (next === snapshot) return;
      snapshot = next;
      listeners.forEach((listener) => listener());
    },
    setQuiet: (next) => {
      snapshot = next;
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    update: (updater) => {
      const next = updater(snapshot);

      if (next === snapshot) return;
      snapshot = next;
      listeners.forEach((listener) => listener());
    },
  };
};

export const useHeightMapViewport = ({
  composingTopLevelIndex = null,
  editor,
  enabled = true,
  options,
  promotedTopLevelIndexes,
  retainedPaths,
  rootElement,
  scrollElement,
  selectionPaths,
  topLevelNodeKeys,
}: {
  composingTopLevelIndex?: number | null;
  editor: Editor;
  enabled?: boolean;
  options: VirtualizedEditableOptions;
  promotedTopLevelIndexes: readonly number[];
  retainedPaths?: readonly Path[];
  rootElement: HTMLElement | null;
  scrollElement: HTMLElement | null;
  selectionPaths: readonly Path[] | null;
  topLevelNodeKeys: readonly NodeKey[];
}): EditableViewportPlan => {
  const { estimatedBlockSize, heightHint, onViewportRangeChange, overscan } =
    options;
  const count = topLevelNodeKeys.length;
  const useElementScroll = enabled && scrollElement != null;
  const useWindowScroll =
    enabled && !useElementScroll && canUseWindowAsScrollRoot(rootElement);
  const hasActiveScroll = enabled && (useElementScroll || useWindowScroll);

  const selectedEndpointIndexes = React.useMemo(
    () =>
      selectionPaths
        ?.map((path) => path[0])
        .filter((index): index is number => typeof index === 'number') ?? [],
    [selectionPaths]
  );
  const retainedPathIndexes = React.useMemo(
    () =>
      retainedPaths
        ?.map((path) => path[0])
        .filter((index): index is number => typeof index === 'number') ?? [],
    [retainedPaths]
  );
  const retainedIndexes = React.useMemo(
    () => [
      ...selectedEndpointIndexes,
      ...retainedPathIndexes,
      ...promotedTopLevelIndexes,
      ...(composingTopLevelIndex === null ? [] : [composingTopLevelIndex]),
    ],
    [
      composingTopLevelIndex,
      promotedTopLevelIndexes,
      retainedPathIndexes,
      selectedEndpointIndexes,
    ]
  );

  const seedEntry = React.useCallback(
    (key: NodeKey, index: number): HeightMapEntryInput => {
      const hint = heightHint?.(index, key);

      return hint !== undefined && Number.isFinite(hint) && hint > 0
        ? { estimatedHeight: hint, key }
        : { key };
    },
    [heightHint]
  );

  // External store for HeightMap state so frame-0 DOM transform patches can
  // commit without a redundant React render while staying consistent on the
  // next React render via useSyncExternalStore.
  const [heightMapStore] = React.useState<HeightMapStore>(() =>
    createHeightMapStore({
      keys: topLevelNodeKeys,
      map: heightHint
        ? createHeightMap(
            topLevelNodeKeys.map((key, index) => seedEntry(key, index)),
            { defaultBlockHeight: estimatedBlockSize }
          )
        : createUniformHeightMap(topLevelNodeKeys, {
            defaultBlockHeight: estimatedBlockSize,
          }),
    })
  );
  const heightMapState = React.useSyncExternalStore(
    heightMapStore.subscribe,
    heightMapStore.getSnapshot,
    heightMapStore.getSnapshot
  );

  const heightMap = React.useMemo(
    () =>
      reconcileHeightMapKeys(
        heightMapState.map,
        heightMapState.keys,
        topLevelNodeKeys,
        estimatedBlockSize,
        heightHint ? seedEntry : undefined
      ),
    [
      estimatedBlockSize,
      heightHint,
      heightMapState.keys,
      heightMapState.map,
      seedEntry,
      topLevelNodeKeys,
    ]
  );

  // Refresh unmeasured HeightMap entries when async skeleton height hints arrive after mount.
  React.useEffect(() => {
    if (!heightHint || topLevelNodeKeys.length === 0) return undefined;
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      heightMapStore.update((prev) => {
        let nextMap = prev.map;
        let changed = false;

        for (let i = 0; i < prev.keys.length && i < nextMap.count; i += 1) {
          const block = nextMap.blockAtIndex(i);

          if (!block || block.measured) continue;
          const hint = heightHint(i, block.key);

          if (
            hint !== undefined &&
            Number.isFinite(hint) &&
            hint > 0 &&
            block.estimatedHeight !== hint
          ) {
            nextMap = nextMap.updateMeta(i, block.key, {
              estimatedHeight: hint,
            });
            changed = true;
          }
        }

        return changed ? { ...prev, map: nextMap } : prev;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [heightHint, heightMapStore, topLevelNodeKeys.length]);

  const [nativeScrollbarDrag, setNativeScrollbarDrag] = React.useState(false);
  const [scrollMargin, setScrollMargin] = React.useState(0);
  const [scrollOffset, setScrollOffset] = React.useState(0);
  const [viewportHeight, setViewportHeight] = React.useState(
    estimatedBlockSize * 8
  );

  const heightMapRef = React.useRef<HeightMap>(heightMap);
  const keysRef = React.useRef<readonly NodeKey[]>(topLevelNodeKeys);
  const anchorListenersRef = React.useRef<Set<() => void>>(new Set());
  const scrollOffsetRef = React.useRef(scrollOffset);
  const scrollMarginRef = React.useRef(scrollMargin);
  const viewportHeightRef = React.useRef(viewportHeight);
  const effectiveOverscanRef = React.useRef(overscan);
  const lastVisibleRangeRef = React.useRef<{
    endIndex: number;
    startIndex: number;
  } | null>(null);
  const caretBlockIndexRef = React.useRef<number | null>(null);
  const mountedRowsRef = React.useRef<Map<HTMLElement, NodeKey>>(new Map());
  const observedRowsRef = React.useRef<Set<HTMLElement>>(new Set());
  const rowObserverRef = React.useRef<ResizeObserver | null>(null);
  const pendingMeasurementsRef = React.useRef<Map<HTMLElement, number | null>>(
    new Map()
  );
  const pendingScrollToRef = React.useRef<PendingScrollToTarget | null>(null);
  const pendingScrollTargetRef = React.useRef<number | null>(null);
  const lastProgrammaticScrollRef = React.useRef<number | null>(null);
  const scheduleRowMeasureRef = React.useRef<() => void>(() => {});
  const measureKeyRef = React.useRef<object>({});
  const cancelMeasureRef = React.useRef<(() => void) | null>(null);
  const inSyncScrollFlushRef = React.useRef(false);
  const viewportElementRef = React.useRef<HTMLElement | null>(null);

  const activeCaretIndex =
    selectedEndpointIndexes.at(-1) ?? composingTopLevelIndex ?? null;

  useIsomorphicLayoutEffect(() => {
    heightMapRef.current = heightMap;
    keysRef.current = topLevelNodeKeys;
    const currentSnapshot = heightMapStore.getSnapshot();

    if (
      currentSnapshot.map !== heightMap ||
      currentSnapshot.keys !== topLevelNodeKeys
    ) {
      heightMapStore.setQuiet({ keys: topLevelNodeKeys, map: heightMap });
    }
    scrollOffsetRef.current = scrollOffset;
    scrollMarginRef.current = scrollMargin;
    viewportHeightRef.current = viewportHeight;
    caretBlockIndexRef.current = activeCaretIndex;
  }, [
    activeCaretIndex,
    heightMap,
    heightMapStore,
    scrollMargin,
    scrollOffset,
    topLevelNodeKeys,
    viewportHeight,
  ]);

  const notifyAnchorListeners = React.useCallback(() => {
    anchorListenersRef.current.forEach((listener) => listener());
  }, []);

  // Register host-keyed HeightMap provider for `#12` AnchorGeometry off-screen resolution.
  useIsomorphicLayoutEffect(() => {
    if (!enabled || !rootElement) return undefined;

    const listeners = anchorListenersRef.current;
    const host: HeightMapAnchorHost = {
      getBlockRect: (topLevelIndex) => {
        const block = heightMapRef.current.blockAtIndex(topLevelIndex);

        if (!block) return null;
        const width =
          rootElement.clientWidth > 0
            ? rootElement.clientWidth
            : rootElement.getBoundingClientRect().width;

        return {
          estimated: !block.measured,
          height: block.height,
          left: 0,
          top: block.naturalTop,
          width,
        };
      },
      getHeightMap: () => heightMapRef.current,
      mode: 'flow',
      subscribe: (listener) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };

    return registerHeightMapAnchorHost(rootElement, host);
  }, [enabled, rootElement]);

  // Observe scrollMargin and viewport size.
  useIsomorphicLayoutEffect(() => {
    if (!enabled) return undefined;

    const updateMetrics = () => {
      const nextMargin = readScrollMargin(
        scrollElement,
        rootElement,
        useWindowScroll
      );
      const view = rootElement?.ownerDocument.defaultView;
      const nextViewport = useWindowScroll
        ? view?.innerHeight ||
          rootElement?.ownerDocument.documentElement.clientHeight ||
          estimatedBlockSize * 8
        : getElementViewportHeight(scrollElement, estimatedBlockSize * 8);
      const nextScroll = readScrollOffset(
        scrollElement,
        rootElement,
        useWindowScroll
      );

      setScrollMargin((prev) => (prev === nextMargin ? prev : nextMargin));
      setViewportHeight((prev) =>
        prev === nextViewport ? prev : nextViewport
      );
      setScrollOffset((prev) => (prev === nextScroll ? prev : nextScroll));
    };

    updateMetrics();

    if (!rootElement) return undefined;

    const view = rootElement.ownerDocument.defaultView;
    const ResizeObserverConstructor =
      view?.ResizeObserver ??
      (typeof ResizeObserver === 'undefined' ? null : ResizeObserver);
    const observer = ResizeObserverConstructor
      ? new ResizeObserverConstructor(updateMetrics)
      : null;

    if (observer && (useWindowScroll || scrollElement)) {
      observeScrollMarginElements(
        observer,
        rootElement,
        scrollElement,
        useWindowScroll
      );
    }
    view?.addEventListener('resize', updateMetrics);

    return () => {
      observer?.disconnect();
      view?.removeEventListener('resize', updateMetrics);
    };
  }, [
    enabled,
    estimatedBlockSize,
    rootElement,
    scrollElement,
    useWindowScroll,
  ]);

  const applyScrollOffset = React.useCallback(
    (nextScroll: number) => {
      const clamped = Math.max(0, nextScroll);

      scrollOffsetRef.current = clamped;
      writeScrollOffset(scrollElement, rootElement, useWindowScroll, clamped);

      const actual = readScrollOffset(
        scrollElement,
        rootElement,
        useWindowScroll
      );

      lastProgrammaticScrollRef.current = actual;
      pendingScrollTargetRef.current =
        Math.abs(actual - clamped) > 1 ? clamped : null;
      setScrollOffset((prev) => (prev === clamped ? prev : clamped));
    },
    [rootElement, scrollElement, useWindowScroll]
  );

  // Re-apply a programmatic scroll target once a larger totalSize commits.
  useIsomorphicLayoutEffect(() => {
    if (!hasActiveScroll) return;

    const pendingTarget = pendingScrollTargetRef.current;

    if (pendingTarget === null) return;
    pendingScrollTargetRef.current = null;
    scrollOffsetRef.current = pendingTarget;
    writeScrollOffset(
      scrollElement,
      rootElement,
      useWindowScroll,
      pendingTarget
    );
    lastProgrammaticScrollRef.current = readScrollOffset(
      scrollElement,
      rootElement,
      useWindowScroll
    );
  }, [hasActiveScroll, heightMap, rootElement, scrollElement, useWindowScroll]);

  useIsomorphicLayoutEffect(() => {
    if (!hasActiveScroll) return undefined;

    const target: EventTarget | null = useWindowScroll
      ? (rootElement?.ownerDocument.defaultView ?? null)
      : scrollElement;

    if (!target) return undefined;

    const syncScrollOffset = () => {
      const next = readScrollOffset(
        scrollElement,
        rootElement,
        useWindowScroll
      );

      scrollOffsetRef.current = next;
      setScrollOffset((prev) => (prev === next ? prev : next));
    };

    const onScroll = () => {
      const next = readScrollOffset(
        scrollElement,
        rootElement,
        useWindowScroll
      );

      if (next === scrollOffsetRef.current) return;

      const isProgrammaticEcho =
        Math.abs(next - scrollOffsetRef.current) <= 1 ||
        (lastProgrammaticScrollRef.current !== null &&
          Math.abs(next - lastProgrammaticScrollRef.current) <= 1);

      if (!isProgrammaticEcho) {
        pendingScrollToRef.current = null;
        pendingScrollTargetRef.current = null;
      }
      lastProgrammaticScrollRef.current = null;

      scrollOffsetRef.current = next;
      const lastRange = lastVisibleRangeRef.current;

      if (
        lastRange !== null &&
        pendingMeasurementsRef.current.size === 0 &&
        pendingScrollToRef.current === null &&
        pendingScrollTargetRef.current === null
      ) {
        const nextStartY = Math.max(0, next - scrollMarginRef.current);
        const nextEndY =
          nextStartY + Math.max(estimatedBlockSize, viewportHeightRef.current);
        const nextRange = heightMapRef.current.visibleRange(
          nextStartY,
          nextEndY,
          effectiveOverscanRef.current,
          'flow'
        );

        if (
          nextRange.startIndex === lastRange.startIndex &&
          nextRange.endIndex === lastRange.endIndex
        ) {
          return;
        }
      }
      flushSync(() => {
        setScrollOffset((prev) => (prev === next ? prev : next));
      });
      if (pendingMeasurementsRef.current.size > 0) {
        inSyncScrollFlushRef.current = true;
        try {
          flushMeasure(editor);
        } finally {
          inSyncScrollFlushRef.current = false;
        }
      }
    };

    syncScrollOffset();
    target.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      target.removeEventListener('scroll', onScroll);
    };
  }, [editor, hasActiveScroll, rootElement, scrollElement, useWindowScroll]);

  // Native scrollbar thumb drag overscan protection.
  React.useEffect(() => {
    if (!enabled || !scrollElement) return undefined;

    const start = (event: PointerEvent) => {
      if (!isVerticalScrollbarPointer(event, scrollElement)) return;
      flushSync(() => setNativeScrollbarDrag(true));
    };
    const stop = () => setNativeScrollbarDrag(false);

    scrollElement.addEventListener('pointerdown', start);
    scrollElement.ownerDocument.addEventListener('pointerup', stop);
    scrollElement.ownerDocument.addEventListener('pointercancel', stop);

    return () => {
      scrollElement.removeEventListener('pointerdown', start);
      scrollElement.ownerDocument.removeEventListener('pointerup', stop);
      scrollElement.ownerDocument.removeEventListener('pointercancel', stop);
    };
  }, [enabled, scrollElement]);

  const pruneDisconnectedRows = React.useCallback(() => {
    const observer = rowObserverRef.current;
    const observedRows = observedRowsRef.current;
    const pendingMeasurements = pendingMeasurementsRef.current;

    for (const existing of mountedRowsRef.current.keys()) {
      if (!existing.isConnected) {
        mountedRowsRef.current.delete(existing);
        pendingMeasurements.delete(existing);
        if (observedRows.delete(existing)) {
          observer?.unobserve(existing);
        }
      }
    }
  }, []);

  const scheduleRowMeasure = React.useCallback(() => {
    if (!enabled) return;

    cancelMeasureRef.current = requestMeasure(editor, {
      key: measureKeyRef.current,
      read: () => {
        if (pendingMeasurementsRef.current.size === 0) {
          return null;
        }

        const entries = Array.from(pendingMeasurementsRef.current.entries());

        pendingMeasurementsRef.current.clear();

        const updates: Array<{ height: number; index: number; key: NodeKey }> =
          [];
        const keys = keysRef.current;

        for (const [el, observedBlockSize] of entries) {
          if (!el.isConnected) continue;
          const index = Number(el.dataset.index);

          if (!Number.isInteger(index) || index < 0 || index >= keys.length) {
            continue;
          }

          const measured = readElementHeight(el, observedBlockSize);

          // Ignore zero-height readings (for example inside hidden tabs) to preserve cached heights.
          if (measured <= 0) continue;

          updates.push({
            height: measured,
            index,
            key: keys[index],
          });
        }

        if (updates.length === 0) return null;

        const currentScroll = hasActiveScroll
          ? readScrollOffset(scrollElement, rootElement, useWindowScroll)
          : 0;

        return { currentScroll, updates };
      },
      write: (payload) => {
        if (!payload || payload.updates.length === 0) return;

        const { currentScroll, updates } = payload;
        const map = heightMapRef.current;
        const relativeScroll = Math.max(
          0,
          currentScroll - scrollMarginRef.current
        );
        const caretBlockIndex = caretBlockIndexRef.current;

        let anchorDelta = 0;

        for (const update of updates) {
          const beforeBlock = map.blockAtIndex(update.index);

          if (!beforeBlock || beforeBlock.key !== update.key) continue;
          if (beforeBlock.measured && beforeBlock.height === update.height) {
            continue;
          }

          if (
            hasActiveScroll &&
            relativeScroll > 0 &&
            beforeBlock.naturalTop < relativeScroll &&
            !(
              update.index === caretBlockIndex &&
              beforeBlock.naturalBottom > relativeScroll
            )
          ) {
            anchorDelta += update.height - beforeBlock.height;
          }
        }

        const nextMap = batchSetHeightMapMeasured(map, updates);
        const pendingScrollTo = pendingScrollToRef.current;

        if (nextMap === map) {
          if (pendingScrollTo) {
            const targetBlock = map.blockAtIndex(pendingScrollTo.index);

            if (
              !targetBlock ||
              targetBlock.key !== pendingScrollTo.key ||
              targetBlock.measured
            ) {
              pendingScrollToRef.current = null;
            }
          }
          return;
        }

        heightMapRef.current = nextMap;

        let effectiveScroll = currentScroll;

        if (hasActiveScroll && pendingScrollTo) {
          const targetBlock = nextMap.blockAtIndex(pendingScrollTo.index);

          if (!targetBlock || targetBlock.key !== pendingScrollTo.key) {
            pendingScrollToRef.current = null;
          } else {
            const corrected = computeScrollToBlockOffset({
              align: pendingScrollTo.align,
              blockBottom: scrollMarginRef.current + targetBlock.naturalBottom,
              blockHeight: targetBlock.height,
              blockTop: scrollMarginRef.current + targetBlock.naturalTop,
              currentHeight: viewportHeightRef.current,
              currentTop: currentScroll,
            });

            if (
              corrected !== null &&
              Math.abs(corrected - currentScroll) > 0.5
            ) {
              effectiveScroll = Math.max(0, corrected);
              applyScrollOffset(corrected);
              pendingScrollTo.attemptsRemaining -= 1;
              if (pendingScrollTo.attemptsRemaining <= 0) {
                pendingScrollToRef.current = null;
              }
            } else if (targetBlock.measured) {
              pendingScrollToRef.current = null;
            }
          }
        } else if (hasActiveScroll && Math.abs(anchorDelta) > 0.5) {
          effectiveScroll = Math.max(0, currentScroll + anchorDelta);
          applyScrollOffset(effectiveScroll);
        }

        const latestKeys = keysRef.current;
        const lastRange = lastVisibleRangeRef.current;

        if (
          hasActiveScroll &&
          lastRange !== null &&
          pendingScrollToRef.current === null &&
          pendingScrollTargetRef.current === null
        ) {
          let viewportEl = viewportElementRef.current;

          if (!viewportEl || !viewportEl.isConnected) {
            viewportEl =
              rootElement?.querySelector<HTMLElement>(
                '[data-editor-virtualized-viewport="true"]'
              ) ?? null;
            viewportElementRef.current = viewportEl;
          }

          if (viewportEl) {
            const nextStartY = Math.max(
              0,
              effectiveScroll - scrollMarginRef.current
            );
            const nextEndY =
              nextStartY +
              Math.max(estimatedBlockSize, viewportHeightRef.current);
            const firstMounted = nextMap.blockAtIndex(lastRange.startIndex);
            const lastMounted = nextMap.blockAtIndex(lastRange.endIndex);
            const coversViewport =
              firstMounted !== null &&
              lastMounted !== null &&
              (lastRange.startIndex === 0 ||
                firstMounted.naturalTop <= nextStartY + 1) &&
              (lastRange.endIndex >= nextMap.count - 1 ||
                lastMounted.naturalBottom >= nextEndY - 1);

            if (coversViewport) {
              heightMapStore.setQuiet({ keys: latestKeys, map: nextMap });
              viewportEl.style.height = `${nextMap.totalHeight('flow')}px`;
              for (const el of mountedRowsRef.current.keys()) {
                if (!el.isConnected) continue;
                const idx = Number(el.dataset.index);
                const block = nextMap.blockAtIndex(idx);

                if (block) {
                  el.style.transform = `translateY(${block.naturalTop}px)`;
                }
              }
              notifyAnchorListeners();
              return;
            }
          }
        }

        const commitHeightMap = () => {
          heightMapStore.set({ keys: latestKeys, map: nextMap });
        };

        if (inSyncScrollFlushRef.current) {
          flushSync(commitHeightMap);
        } else {
          commitHeightMap();
        }
        notifyAnchorListeners();
      },
    });
  }, [
    applyScrollOffset,
    editor,
    enabled,
    estimatedBlockSize,
    hasActiveScroll,
    heightMapStore,
    notifyAnchorListeners,
    rootElement,
    scrollElement,
    useWindowScroll,
  ]);

  useIsomorphicLayoutEffect(() => {
    scheduleRowMeasureRef.current = scheduleRowMeasure;
    if (enabled && pendingMeasurementsRef.current.size > 0) {
      scheduleRowMeasure();
    }
  }, [enabled, scheduleRowMeasure]);

  // Persistent ResizeObserver with incremental per-row observe/unobserve.
  useIsomorphicLayoutEffect(() => {
    if (!enabled) {
      rowObserverRef.current = null;
      observedRowsRef.current.clear();
      mountedRowsRef.current.clear();
      pendingMeasurementsRef.current.clear();
      pendingScrollToRef.current = null;
      pendingScrollTargetRef.current = null;
      return undefined;
    }

    if (!rootElement) return undefined;

    const view = rootElement.ownerDocument.defaultView;
    const ResizeObserverConstructor =
      view?.ResizeObserver ??
      (typeof ResizeObserver === 'undefined' ? null : ResizeObserver);

    if (!ResizeObserverConstructor) return undefined;

    const pendingMeasurements = pendingMeasurementsRef.current;
    const observedRows = observedRowsRef.current;
    const observer = new ResizeObserverConstructor((entries) => {
      let dirty = false;

      for (const entry of entries) {
        const { target } = entry;

        if (!(target instanceof HTMLElement) || !target.isConnected) continue;

        const observedHeight = readEntryBlockSize(entry);

        if (observedHeight !== null) {
          pendingMeasurements.set(target, observedHeight);
        } else if (!pendingMeasurements.has(target)) {
          pendingMeasurements.set(target, null);
        }
        dirty = true;
      }

      if (dirty) {
        scheduleRowMeasureRef.current();
      }
    });

    rowObserverRef.current = observer;
    syncObservedRowElements(
      observer,
      mountedRowsRef.current,
      observedRows,
      pendingMeasurements
    );

    if (pendingMeasurements.size > 0) {
      scheduleRowMeasureRef.current();
    }

    return () => {
      rowObserverRef.current = null;
      cancelMeasureRef.current?.();
      cancelMeasureRef.current = null;
      observer.disconnect();
      observedRows.clear();
      pendingMeasurements.clear();
      pendingScrollToRef.current = null;
      pendingScrollTargetRef.current = null;
    };
  }, [enabled, rootElement]);

  const measureElement = React.useCallback(
    (element: HTMLElement | null) => {
      if (!enabled) return;

      if (!element) {
        pruneDisconnectedRows();
        return;
      }

      const index = Number(element.dataset.index);
      const keys = keysRef.current;
      const key =
        Number.isInteger(index) && index >= 0 && index < keys.length
          ? keys[index]
          : null;

      if (!key) return;

      mountedRowsRef.current.set(element, key);

      if (!pendingMeasurementsRef.current.has(element)) {
        pendingMeasurementsRef.current.set(element, null);
      }
      scheduleRowMeasureRef.current();
    },
    [enabled, pruneDisconnectedRows]
  );

  const effectiveOverscan = nativeScrollbarDrag
    ? Math.max(overscan, TOP_LEVEL_NATIVE_SCROLLBAR_DRAG_OVERSCAN)
    : overscan;

  const visibleIndexes = React.useMemo(() => {
    if (count === 0) return [] as number[];

    if (!hasActiveScroll) {
      return createInitialViewportIndexes({ count, retainedIndexes });
    }

    const startY = Math.max(0, scrollOffset - scrollMargin);
    const endY = startY + Math.max(estimatedBlockSize, viewportHeight);
    const range = heightMap.visibleRange(
      startY,
      endY,
      effectiveOverscan,
      'flow'
    );
    const set = new Set<number>();

    for (let i = range.startIndex; i <= range.endIndex; i += 1) {
      set.add(i);
    }
    for (const idx of retainedIndexes) {
      if (typeof idx === 'number' && idx >= 0 && idx < count) {
        set.add(idx);
      }
    }

    return Array.from(set).sort((a, b) => a - b);
  }, [
    count,
    effectiveOverscan,
    estimatedBlockSize,
    hasActiveScroll,
    heightMap,
    retainedIndexes,
    scrollMargin,
    scrollOffset,
    viewportHeight,
  ]);

  useIsomorphicLayoutEffect(() => {
    effectiveOverscanRef.current = effectiveOverscan;
    if (hasActiveScroll && count > 0) {
      const startY = Math.max(0, scrollOffset - scrollMargin);
      const endY = startY + Math.max(estimatedBlockSize, viewportHeight);
      const range = heightMap.visibleRange(
        startY,
        endY,
        effectiveOverscan,
        'flow'
      );

      lastVisibleRangeRef.current = {
        endIndex: range.endIndex,
        startIndex: range.startIndex,
      };
    } else {
      lastVisibleRangeRef.current = null;
    }
  }, [
    count,
    effectiveOverscan,
    estimatedBlockSize,
    hasActiveScroll,
    heightMap,
    scrollMargin,
    scrollOffset,
    viewportHeight,
  ]);

  useIsomorphicLayoutEffect(() => {
    if (!enabled) return;
    syncObservedRowElements(
      rowObserverRef.current,
      mountedRowsRef.current,
      observedRowsRef.current,
      pendingMeasurementsRef.current
    );
  }, [enabled, topLevelNodeKeys, visibleIndexes]);

  const scrollToPath: EditableViewportPlan['scrollToPath'] = React.useCallback(
    (path, align = 'auto') => {
      const index = path[0];
      const map = heightMapRef.current;

      if (typeof index !== 'number' || index < 0 || index >= map.count) {
        return false;
      }
      if (!hasActiveScroll) return false;

      const block = map.blockAtIndex(index);

      if (!block) return false;

      const targetScroll = computeScrollToBlockOffset({
        align,
        blockBottom: scrollMarginRef.current + block.naturalBottom,
        blockHeight: block.height,
        blockTop: scrollMarginRef.current + block.naturalTop,
        currentHeight: viewportHeightRef.current,
        currentTop: scrollOffsetRef.current,
      });

      if (targetScroll === null) {
        pendingScrollToRef.current = block.measured
          ? null
          : {
              align,
              attemptsRemaining: MAX_SCROLL_TO_PATH_CORRECTIONS,
              index,
              key: block.key,
            };
        return true;
      }

      pendingScrollToRef.current = {
        align,
        attemptsRemaining: MAX_SCROLL_TO_PATH_CORRECTIONS,
        index,
        key: block.key,
      };
      applyScrollOffset(targetScroll);

      return true;
    },
    [applyScrollOffset, hasActiveScroll]
  );

  const onRangeRef = React.useRef(onViewportRangeChange);

  React.useLayoutEffect(() => {
    onRangeRef.current = onViewportRangeChange;
  }, [onViewportRangeChange]);
  const lastReportedRangeRef = React.useRef<Readonly<{
    endIndex: number;
    startIndex: number;
  }> | null>(null);

  React.useEffect(() => {
    const startIndex = visibleIndexes[0];
    const endIndex = visibleIndexes.at(-1);

    if (
      !onRangeRef.current ||
      startIndex === undefined ||
      endIndex === undefined
    ) {
      return;
    }
    const prev = lastReportedRangeRef.current;

    if (prev && prev.startIndex === startIndex && prev.endIndex === endIndex) {
      return;
    }
    lastReportedRangeRef.current = { endIndex, startIndex };
    const startBlock = heightMap.blockAtIndex(startIndex);
    const endBlock = heightMap.blockAtIndex(endIndex);
    const totalHeight = heightMap.totalHeight('flow');

    onRangeRef.current(
      Object.freeze({
        bottomSpacerHeight: Math.max(
          0,
          totalHeight - (endBlock?.naturalBottom ?? totalHeight)
        ),
        endIndex,
        startIndex,
        topSpacerHeight: startBlock?.naturalTop ?? 0,
      })
    );
  }, [heightMap, visibleIndexes]);

  const basePlan = React.useMemo(
    () =>
      createEditableViewportPlan({
        coordinateSpace: 'flow',
        indexes: visibleIndexes,
        metricsAtIndex: (index) => {
          const block = heightMap.blockAtIndex(index);

          return {
            size: block?.height ?? estimatedBlockSize,
            start: block?.naturalTop ?? index * estimatedBlockSize,
          };
        },
        topLevelNodeKeys,
        totalSize: heightMap.totalHeight('flow'),
      }),
    [estimatedBlockSize, heightMap, topLevelNodeKeys, visibleIndexes]
  );

  return React.useMemo(
    () => ({
      ...basePlan,
      measureElement,
      scrollToPath,
    }),
    [basePlan, measureElement, scrollToPath]
  );
};
