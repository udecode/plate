import {
  defaultRangeExtractor,
  useVirtualizer,
  useWindowVirtualizer,
  type Range as VirtualRange,
} from '@tanstack/react-virtual';
import React from 'react';
import { flushSync } from 'react-dom';

import type { NodeKey, Path } from '../..';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { canUseWindowAsScrollRoot, parseCSSPixels } from '../scroll-root';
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

const MAX_SCROLL_MARGIN_OBSERVED_ANCESTORS = 8;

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

const createRetainedRangeExtractor =
  ({
    count,
    retainedIndexes,
  }: {
    count: number;
    retainedIndexes: ReadonlyArray<number | null>;
  }) =>
  (range: VirtualRange) => {
    const indexes = new Set(defaultRangeExtractor(range));

    retainedIndexes.forEach((index) => {
      if (typeof index === 'number' && index >= 0 && index < count) {
        indexes.add(index);
      }
    });

    return [...indexes].sort((left, right) => left - right);
  };

export const useVirtualizedRootPlan = ({
  composingTopLevelIndex = null,
  options,
  promotedTopLevelIndexes,
  retainedPaths,
  rootElement,
  scrollElement,
  selectionPaths,
  topLevelNodeKeys,
}: {
  composingTopLevelIndex?: number | null;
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
  const useElementScroll = scrollElement != null;
  const useWindowScroll =
    !useElementScroll && canUseWindowAsScrollRoot(rootElement);
  const hasActiveScroll = useElementScroll || useWindowScroll;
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
  const [nativeScrollbarDrag, setNativeScrollbarDrag] = React.useState(false);
  const [scrollMargin, setScrollMargin] = React.useState(0);

  useIsomorphicLayoutEffect(() => {
    const updateMargin = () => {
      const next = readScrollMargin(
        scrollElement,
        rootElement,
        useWindowScroll
      );
      setScrollMargin((prev) => (prev === next ? prev : next));
    };

    updateMargin();

    if (
      !rootElement ||
      (!useWindowScroll && (!scrollElement || scrollElement === rootElement))
    ) {
      return undefined;
    }

    const view = rootElement.ownerDocument.defaultView;
    const ResizeObserverConstructor =
      view?.ResizeObserver ??
      (typeof ResizeObserver === 'undefined' ? null : ResizeObserver);
    const observer = ResizeObserverConstructor
      ? new ResizeObserverConstructor(updateMargin)
      : null;

    if (observer) {
      observeScrollMarginElements(
        observer,
        rootElement,
        scrollElement,
        useWindowScroll
      );
    }
    view?.addEventListener('resize', updateMargin);

    return () => {
      observer?.disconnect();
      view?.removeEventListener('resize', updateMargin);
    };
  }, [rootElement, scrollElement, useWindowScroll]);

  React.useEffect(() => {
    if (!scrollElement) return undefined;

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
  }, [scrollElement]);

  const effectiveOverscan = nativeScrollbarDrag
    ? Math.max(overscan, TOP_LEVEL_NATIVE_SCROLLBAR_DRAG_OVERSCAN)
    : overscan;
  const rangeExtractor = React.useMemo(
    () => createRetainedRangeExtractor({ count, retainedIndexes }),
    [count, retainedIndexes]
  );
  const estimateSize = React.useCallback(
    () => estimatedBlockSize,
    [estimatedBlockSize]
  );
  const measureRowElement = React.useCallback(
    (
      element: HTMLElement,
      entry: ResizeObserverEntry | undefined,
      instance: {
        indexFromElement: (node: HTMLElement) => number;
        itemSizeCache: Map<unknown, number>;
        options: { getItemKey: (index: number) => unknown };
      }
    ) => {
      const observed = entry?.borderBoxSize?.[0]?.blockSize;
      const measured =
        typeof observed === 'number' && observed > 0
          ? Math.round(observed)
          : element.offsetHeight;

      if (measured > 0) return measured;

      const index = instance.indexFromElement(element);
      const key = instance.options.getItemKey(index);

      return instance.itemSizeCache.get(key) ?? estimatedBlockSize;
    },
    [estimatedBlockSize]
  );
  const getItemKey = (index: number) => topLevelNodeKeys[index] ?? index;
  const view = rootElement?.ownerDocument.defaultView;
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual owns imperative measurement state; React Compiler must not memoize this hook.
  const elementVirtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count,
    enabled: useElementScroll,
    estimateSize,
    getItemKey,
    getScrollElement: () => scrollElement,
    initialRect: {
      height: getElementViewportHeight(scrollElement, estimatedBlockSize * 8),
      width: scrollElement?.clientWidth || rootElement?.clientWidth || 1024,
    },
    measureElement: measureRowElement,
    overscan: effectiveOverscan,
    rangeExtractor,
    scrollMargin,
  });
  const windowVirtualizer = useWindowVirtualizer<HTMLElement>({
    count,
    enabled: useWindowScroll,
    estimateSize,
    getItemKey,
    getScrollElement: () => view ?? null,
    initialOffset: () => view?.scrollY ?? 0,
    initialRect: {
      height:
        view?.innerHeight ||
        rootElement?.ownerDocument.documentElement.clientHeight ||
        estimatedBlockSize * 8,
      width: view?.innerWidth || rootElement?.clientWidth || 1024,
    },
    measureElement: measureRowElement,
    overscan: effectiveOverscan,
    rangeExtractor,
    scrollMargin,
  });
  const activeVirtualizer = useWindowScroll
    ? windowVirtualizer
    : elementVirtualizer;
  const virtualItems = hasActiveScroll
    ? activeVirtualizer.getVirtualItems().map((item) => ({
        index: item.index,
        size: item.size,
        start: Math.max(0, item.start - scrollMargin),
      }))
    : createInitialViewportIndexes({ count, retainedIndexes }).map((index) => ({
        index,
        size: estimatedBlockSize,
        start: index * estimatedBlockSize,
      }));
  const measureElement = React.useCallback(
    (element: HTMLElement | null) => {
      activeVirtualizer.measureElement(element);
      if (!element) return;

      const index = Number(element.dataset.index);

      if (Number.isInteger(index) && element.offsetHeight > 0) {
        activeVirtualizer.resizeItem(index, element.offsetHeight);
      }
    },
    [activeVirtualizer]
  );
  const itemsByIndex = new Map(
    virtualItems.map((item) => [item.index, item] as const)
  );

  retainedIndexes.forEach((index) => {
    if (
      typeof index === 'number' &&
      index >= 0 &&
      index < count &&
      !itemsByIndex.has(index)
    ) {
      itemsByIndex.set(index, {
        index,
        size: estimatedBlockSize,
        start: index * estimatedBlockSize,
      });
    }
  });

  const indexes = [...itemsByIndex.keys()];
  const scrollToPath: EditableViewportPlan['scrollToPath'] = (
    path,
    align = 'auto'
  ) => {
    const index = path[0];

    if (typeof index !== 'number' || index < 0 || index >= count) return false;
    if (!hasActiveScroll) return false;

    activeVirtualizer.scrollToIndex(index, { align });
    return true;
  };

  return createEditableViewportPlan({
    coordinateSpace: 'flow',
    indexes,
    measureElement,
    scrollToPath,
    sizeAtIndex: (index) => itemsByIndex.get(index)?.size ?? estimatedBlockSize,
    startAtIndex: (index) =>
      itemsByIndex.get(index)?.start ?? index * estimatedBlockSize,
    topLevelNodeKeys,
    totalSize: hasActiveScroll
      ? activeVirtualizer.getTotalSize()
      : count * estimatedBlockSize,
  });
};
