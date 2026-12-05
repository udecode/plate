import React from 'react';
import { flushSync } from 'react-dom';

import type { Editor, NodeKey, Path } from '../..';
import {
  createHeightMap,
  type HeightMap,
  type HeightMapEntryInput,
} from '../../core/height-map';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { requestMeasure } from '../request-measure';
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
    return createHeightMap(
      nextKeys.map((key, index) =>
        seedEntry ? seedEntry(key, index) : { key }
      ),
      { defaultBlockHeight }
    );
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

  if (deleteCount > 0 && insertCount > 0 && deleteCount <= 256) {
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
  const { estimatedBlockSize, overscan } = options;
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

  // React-owned HeightMap state (derived purely without touching refs during render).
  const [heightMapState, setHeightMapState] = React.useState<HeightMapState>(
    () => ({
      keys: topLevelNodeKeys,
      map: createHeightMap(
        topLevelNodeKeys.map((key) => ({ key })),
        { defaultBlockHeight: estimatedBlockSize }
      ),
    })
  );

  const heightMap = React.useMemo(
    () =>
      reconcileHeightMapKeys(
        heightMapState.map,
        heightMapState.keys,
        topLevelNodeKeys,
        estimatedBlockSize
      ),
    [
      estimatedBlockSize,
      heightMapState.keys,
      heightMapState.map,
      topLevelNodeKeys,
    ]
  );

  const [nativeScrollbarDrag, setNativeScrollbarDrag] = React.useState(false);
  const [scrollMargin, setScrollMargin] = React.useState(0);
  const [scrollOffset, setScrollOffset] = React.useState(0);
  const [viewportHeight, setViewportHeight] = React.useState(
    estimatedBlockSize * 8
  );
  const [observedRowToken, setObservedRowToken] = React.useState(0);

  const heightMapRef = React.useRef<HeightMap>(heightMap);
  const keysRef = React.useRef<readonly NodeKey[]>(topLevelNodeKeys);
  const anchorListenersRef = React.useRef<Set<() => void>>(new Set());
  const scrollOffsetRef = React.useRef(scrollOffset);
  const scrollMarginRef = React.useRef(scrollMargin);
  const viewportHeightRef = React.useRef(viewportHeight);
  const caretBlockIndexRef = React.useRef<number | null>(null);
  const mountedRowsRef = React.useRef<Map<HTMLElement, NodeKey>>(new Map());
  const pendingMeasureElementsRef = React.useRef<Set<HTMLElement>>(new Set());
  const measureKeyRef = React.useRef<object>({});
  const cancelMeasureRef = React.useRef<(() => void) | null>(null);

  const activeCaretIndex =
    selectedEndpointIndexes.at(-1) ?? composingTopLevelIndex ?? null;

  useIsomorphicLayoutEffect(() => {
    heightMapRef.current = heightMap;
    keysRef.current = topLevelNodeKeys;
    scrollOffsetRef.current = scrollOffset;
    scrollMarginRef.current = scrollMargin;
    viewportHeightRef.current = viewportHeight;
    caretBlockIndexRef.current = activeCaretIndex;
  }, [
    activeCaretIndex,
    heightMap,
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
      scrollOffsetRef.current = next;
      flushSync(() => {
        setScrollOffset((prev) => (prev === next ? prev : next));
      });
    };

    syncScrollOffset();
    target.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      target.removeEventListener('scroll', onScroll);
    };
  }, [hasActiveScroll, rootElement, scrollElement, useWindowScroll]);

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

  const scheduleRowMeasure = React.useCallback(() => {
    if (!enabled) return;

    cancelMeasureRef.current = requestMeasure(editor, {
      key: measureKeyRef.current,
      read: () => {
        if (pendingMeasureElementsRef.current.size === 0) {
          return null;
        }

        const elements = Array.from(pendingMeasureElementsRef.current);

        pendingMeasureElementsRef.current.clear();

        const updates: Array<{ height: number; index: number; key: NodeKey }> =
          [];
        const keys = keysRef.current;

        for (const el of elements) {
          if (!el.isConnected) continue;
          const index = Number(el.dataset.index);

          if (!Number.isInteger(index) || index < 0 || index >= keys.length) {
            continue;
          }
          const measured =
            el.offsetHeight > 0
              ? el.offsetHeight
              : Math.round(el.getBoundingClientRect().height);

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
        const anchorBlock =
          hasActiveScroll && relativeScroll > 0
            ? map.blockAtY(relativeScroll, 'flow')
            : null;
        const anchorIndex = anchorBlock?.index ?? null;
        const anchorTopBefore = anchorBlock?.naturalTop ?? 0;

        let nextMap = map;

        for (const update of updates) {
          nextMap = nextMap.setMeasured(update.index, update.key, {
            height: update.height,
          });
        }

        if (nextMap === map) return;

        heightMapRef.current = nextMap;

        if (
          anchorIndex !== null &&
          anchorIndex > 0 &&
          anchorIndex !== caretBlockIndexRef.current
        ) {
          const anchorAfter = nextMap.blockAtIndex(anchorIndex);

          if (anchorAfter) {
            const delta = anchorAfter.naturalTop - anchorTopBefore;

            if (Math.abs(delta) > 0.5) {
              const nextScroll = Math.max(0, currentScroll + delta);

              scrollOffsetRef.current = nextScroll;
              writeScrollOffset(
                scrollElement,
                rootElement,
                useWindowScroll,
                nextScroll
              );
              setScrollOffset((prev) =>
                prev === nextScroll ? prev : nextScroll
              );
            }
          }
        }

        const latestKeys = keysRef.current;

        setHeightMapState({ keys: latestKeys, map: nextMap });
        notifyAnchorListeners();
      },
    });
  }, [
    editor,
    enabled,
    hasActiveScroll,
    notifyAnchorListeners,
    rootElement,
    scrollElement,
    useWindowScroll,
  ]);

  // Dedicated ResizeObserver managed cleanly inside an effect with explicit disconnect cleanup.
  useIsomorphicLayoutEffect(() => {
    if (!enabled) return undefined;

    const view = rootElement?.ownerDocument.defaultView;
    const ResizeObserverConstructor =
      view?.ResizeObserver ??
      (typeof ResizeObserver === 'undefined' ? null : ResizeObserver);

    if (!ResizeObserverConstructor) return undefined;

    const pendingElements = pendingMeasureElementsRef.current;
    const observer = new ResizeObserverConstructor((entries) => {
      let dirty = false;

      for (const entry of entries) {
        const { target } = entry;

        if (target instanceof HTMLElement && target.isConnected) {
          pendingElements.add(target);
          dirty = true;
        }
      }
      if (dirty) {
        scheduleRowMeasure();
      }
    });

    for (const el of mountedRowsRef.current.keys()) {
      if (el.isConnected) {
        observer.observe(el);
      }
    }

    return () => {
      cancelMeasureRef.current?.();
      cancelMeasureRef.current = null;
      observer.disconnect();
      pendingElements.clear();
    };
  }, [enabled, observedRowToken, rootElement, scheduleRowMeasure]);

  const measureElement = React.useCallback(
    (element: HTMLElement | null) => {
      if (!enabled) return;

      if (!element) {
        let removed = false;

        for (const existing of Array.from(mountedRowsRef.current.keys())) {
          if (!existing.isConnected) {
            mountedRowsRef.current.delete(existing);
            removed = true;
          }
        }
        if (removed) {
          setObservedRowToken((v) => v + 1);
        }
        return;
      }

      const index = Number(element.dataset.index);
      const keys = keysRef.current;
      const key =
        Number.isInteger(index) && index >= 0 && index < keys.length
          ? keys[index]
          : null;

      if (!key) return;

      const isNewElement = !mountedRowsRef.current.has(element);

      mountedRowsRef.current.set(element, key);
      if (isNewElement) {
        setObservedRowToken((v) => v + 1);
      }

      const map = heightMapRef.current;

      if (element.offsetHeight > 0) {
        const nextMap = map.setMeasured(index, key, {
          height: element.offsetHeight,
        });

        if (nextMap !== map) {
          heightMapRef.current = nextMap;
          setHeightMapState({ keys, map: nextMap });
          notifyAnchorListeners();
          return;
        }
      }

      pendingMeasureElementsRef.current.add(element);
      scheduleRowMeasure();
    },
    [enabled, notifyAnchorListeners, scheduleRowMeasure]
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

      const blockTop = scrollMarginRef.current + block.naturalTop;
      const blockBottom = scrollMarginRef.current + block.naturalBottom;
      const currentTop = scrollOffsetRef.current;
      const currentHeight = viewportHeightRef.current;
      const currentBottom = currentTop + currentHeight;
      let targetScroll = currentTop;

      if (align === 'start') {
        targetScroll = blockTop;
      } else if (align === 'end') {
        targetScroll = blockBottom - currentHeight;
      } else if (align === 'center') {
        targetScroll = blockTop - (currentHeight - block.height) / 2;
      } else {
        if (blockTop < currentTop) {
          targetScroll = blockTop;
        } else if (blockBottom > currentBottom) {
          targetScroll = blockBottom - currentHeight;
        } else {
          return true;
        }
      }

      const clamped = Math.max(0, targetScroll);

      scrollOffsetRef.current = clamped;
      writeScrollOffset(scrollElement, rootElement, useWindowScroll, clamped);
      setScrollOffset((prev) => (prev === clamped ? prev : clamped));

      return true;
    },
    [hasActiveScroll, rootElement, scrollElement, useWindowScroll]
  );

  const basePlan = React.useMemo(
    () =>
      createEditableViewportPlan({
        coordinateSpace: 'flow',
        indexes: visibleIndexes,
        sizeAtIndex: (index) =>
          heightMap.blockAtIndex(index)?.height ?? estimatedBlockSize,
        startAtIndex: (index) =>
          heightMap.blockAtIndex(index)?.naturalTop ??
          index * estimatedBlockSize,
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
