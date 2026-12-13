import React from 'react';
import { flushSync } from 'react-dom';

import type { Editor, NodeKey, Path, Range } from '../..';
import { DOMEditor } from '../../dom/internal';
import { isDOMHTMLElement } from '../../dom/utils/dom';
import {
  createHeightMap,
  createUniformHeightMap,
  type HeightMap,
  type HeightMapEntryInput,
  type HeightMapFoldedInterval,
} from '../../layout/height-map';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { flushMeasure, requestMeasure } from '../request-measure';
import { canUseWindowAsScrollRoot } from '../scroll-root';
import { registerHeightMapAnchorHost } from '../viewport-bridge';
import {
  createEditableViewportPlan,
  type EditableViewportPlan,
} from '../viewport-plan';
import {
  applyMeasuredUpdatesToHeightMap,
  type BlockVerticalMargins,
  computeExcludedFoldRanges,
  computeFlowSpacerHeight,
  computeScrollToBlockOffset,
  computeVisibleViewportSelection,
  createFlowHeightMapAnchorHost,
  getElementViewportHeight,
  type HeightMapState,
  isVerticalScrollbarPointer,
  MAX_SCROLL_TO_PATH_CORRECTIONS,
  observeScrollMarginElements,
  type PendingScrollToTarget,
  pruneDisconnectedRowElements,
  readEntryBlockSize,
  readPendingRowMeasurements,
  readScrollMargin,
  readScrollOffset,
  reconcileHeightMapKeys,
  resolveMeasuredElementIdentity,
  syncObservedRowElements,
  TOP_LEVEL_NATIVE_SCROLLBAR_DRAG_OVERSCAN,
  type VirtualizedEditableOptions,
  writeScrollOffset,
} from './height-map-viewport-helpers';

const EMPTY_KEYS: readonly NodeKey[] = Object.freeze([]);
const EMPTY_NUMBER_ARRAY: readonly number[] = Object.freeze([]);

export const useHeightMapViewport = ({
  composingTopLevelIndex = null,
  editor,
  enabled = true,
  foldedIntervals,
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
  foldedIntervals?: readonly HeightMapFoldedInterval[];
  options: VirtualizedEditableOptions;
  promotedTopLevelIndexes: readonly number[];
  retainedPaths?: readonly Path[];
  rootElement: HTMLElement | null;
  scrollElement: HTMLElement | null;
  selectionPaths: readonly Path[] | null;
  topLevelNodeKeys: readonly NodeKey[];
}): EditableViewportPlan | null => {
  const { estimatedBlockSize, heightHint, onViewportRangeChange, overscan } =
    options;
  const activeKeys = enabled ? topLevelNodeKeys : EMPTY_KEYS;
  const count = activeKeys.length;
  const useElementScroll = enabled && scrollElement != null;
  const useWindowScroll =
    enabled && !useElementScroll && canUseWindowAsScrollRoot(rootElement);
  const hasActiveScroll = enabled && (useElementScroll || useWindowScroll);

  const resolveKeyIndex = React.useCallback(
    (key: NodeKey): number => {
      const path = editor.read((state) =>
        state.runtime.snapshot().index.pathOf(key)
      );

      return path && path.length === 1 ? path[0] : -1;
    },
    [editor]
  );

  const selectedEndpointIndexes = React.useMemo(
    () =>
      enabled
        ? (selectionPaths
            ?.map((path) => path[0])
            .filter((index): index is number => typeof index === 'number') ??
          [])
        : EMPTY_NUMBER_ARRAY,
    [enabled, selectionPaths]
  );
  const retainedPathIndexes = React.useMemo(
    () =>
      enabled
        ? (retainedPaths
            ?.map((path) => path[0])
            .filter((index): index is number => typeof index === 'number') ??
          [])
        : EMPTY_NUMBER_ARRAY,
    [enabled, retainedPaths]
  );
  const retainedIndexes = React.useMemo(
    () =>
      enabled
        ? [
            ...selectedEndpointIndexes,
            ...retainedPathIndexes,
            ...promotedTopLevelIndexes,
            ...(composingTopLevelIndex === null
              ? []
              : [composingTopLevelIndex]),
          ]
        : EMPTY_NUMBER_ARRAY,
    [
      composingTopLevelIndex,
      enabled,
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

  const [heightMapState, setHeightMapState] = React.useState<HeightMapState>(
    () => ({
      keys: activeKeys,
      map:
        enabled && heightHint
          ? createHeightMap(
              activeKeys.map((key, index) => seedEntry(key, index)),
              { defaultBlockHeight: estimatedBlockSize }
            )
          : createUniformHeightMap(activeKeys, {
              defaultBlockHeight: estimatedBlockSize,
            }),
      margins: new Map<NodeKey, BlockVerticalMargins>(),
    })
  );

  const heightMap = React.useMemo(() => {
    if (!enabled) return heightMapState.map;
    const reconciled = reconcileHeightMapKeys(
      heightMapState.map,
      heightMapState.keys,
      activeKeys,
      estimatedBlockSize,
      heightHint ? seedEntry : undefined
    );

    return foldedIntervals && foldedIntervals.length > 0
      ? reconciled.setFoldedIntervals(foldedIntervals)
      : reconciled.foldedIntervals.length > 0
        ? reconciled.setFoldedIntervals([])
        : reconciled;
  }, [
    activeKeys,
    enabled,
    estimatedBlockSize,
    foldedIntervals,
    heightHint,
    heightMapState.keys,
    heightMapState.map,
    seedEntry,
  ]);

  const [nativeScrollbarDrag, setNativeScrollbarDrag] = React.useState(false);
  const [scrollMargin, setScrollMargin] = React.useState(0);
  const [scrollOffset, setScrollOffset] = React.useState(0);
  const [viewportHeight, setViewportHeight] = React.useState(
    estimatedBlockSize * 8
  );

  const heightMapRef = React.useRef<HeightMap>(heightMap);
  const keysRef = React.useRef<readonly NodeKey[]>(activeKeys);
  const blockMarginsRef = React.useRef<Map<NodeKey, BlockVerticalMargins>>(
    new Map()
  );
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
  const mountedByKeyRef = React.useRef<Map<NodeKey, HTMLElement>>(new Map());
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

  const activeCaretIndex =
    selectedEndpointIndexes.at(-1) ?? composingTopLevelIndex ?? null;

  useIsomorphicLayoutEffect(() => {
    heightMapRef.current = heightMap;
    keysRef.current = activeKeys;
    scrollOffsetRef.current = scrollOffset;
    scrollMarginRef.current = scrollMargin;
    viewportHeightRef.current = viewportHeight;
    caretBlockIndexRef.current = activeCaretIndex;
  }, [
    activeCaretIndex,
    activeKeys,
    heightMap,
    scrollMargin,
    scrollOffset,
    viewportHeight,
  ]);

  React.useEffect(() => {
    if (!enabled || !heightHint || activeKeys.length === 0) return undefined;
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      setHeightMapState((prev) => {
        const baseMap = reconcileHeightMapKeys(
          prev.map,
          prev.keys,
          keysRef.current,
          estimatedBlockSize,
          seedEntry
        );
        let nextMap = baseMap;
        let changed = baseMap !== prev.map;

        for (
          let i = 0;
          i < keysRef.current.length && i < nextMap.count;
          i += 1
        ) {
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

        return changed
          ? { keys: keysRef.current, map: nextMap, margins: prev.margins }
          : prev;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeKeys.length, enabled, estimatedBlockSize, heightHint, seedEntry]);

  const notifyAnchorListeners = React.useCallback(() => {
    anchorListenersRef.current.forEach((listener) => listener());
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (!enabled || !rootElement) return undefined;

    return registerHeightMapAnchorHost(
      rootElement,
      createFlowHeightMapAnchorHost(
        rootElement,
        () => heightMapRef.current,
        anchorListenersRef.current
      )
    );
  }, [enabled, rootElement]);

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

  const prevFoldedIntervalsRef = React.useRef(heightMap.foldedIntervals);

  useIsomorphicLayoutEffect(() => {
    if (!hasActiveScroll) return;

    const foldsChanged =
      prevFoldedIntervalsRef.current !== heightMap.foldedIntervals;

    prevFoldedIntervalsRef.current = heightMap.foldedIntervals;

    if (foldsChanged && pendingScrollToRef.current) {
      const pending = pendingScrollToRef.current;
      const resolvedIdx = resolveKeyIndex(pending.key);
      const targetIdx = resolvedIdx >= 0 ? resolvedIdx : pending.index;
      const block = heightMap.blockAtIndex(targetIdx);

      if (block && !block.folded) {
        const nextScroll = computeScrollToBlockOffset({
          align: pending.align,
          blockBottom: scrollMarginRef.current + block.naturalBottom,
          blockHeight: block.height,
          blockTop: scrollMarginRef.current + block.naturalTop,
          currentHeight: viewportHeightRef.current,
          currentTop: scrollOffsetRef.current,
        });

        if (nextScroll !== null) {
          applyScrollOffset(nextScroll);
        }
        if (block.measured) {
          pendingScrollToRef.current = null;
        }
        return;
      }
    }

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
  }, [
    applyScrollOffset,
    hasActiveScroll,
    heightMap,
    resolveKeyIndex,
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
        flushSync(() => {
          flushMeasure(editor);
        });
      }
    };

    syncScrollOffset();
    target.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      target.removeEventListener('scroll', onScroll);
    };
  }, [
    editor,
    estimatedBlockSize,
    hasActiveScroll,
    rootElement,
    scrollElement,
    useWindowScroll,
  ]);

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
    pruneDisconnectedRowElements({
      mountedByKey: mountedByKeyRef.current,
      mountedRows: mountedRowsRef.current,
      observedRows: observedRowsRef.current,
      observer: rowObserverRef.current,
      pendingMeasurements: pendingMeasurementsRef.current,
    });
  }, []);

  const scheduleRowMeasure = React.useCallback(() => {
    if (!enabled) return;

    cancelMeasureRef.current = requestMeasure(editor, {
      key: measureKeyRef.current,
      read: () => {
        if (pendingMeasurementsRef.current.size === 0) return null;

        const entries = Array.from(pendingMeasurementsRef.current.entries());

        pendingMeasurementsRef.current.clear();

        const updates = readPendingRowMeasurements({
          blockMargins: blockMarginsRef.current,
          entries,
          keys: keysRef.current,
          mountedByKey: mountedByKeyRef.current,
          resolveKeyIndex,
          rootElement,
        });

        if (updates.length === 0) return null;

        const currentScroll = hasActiveScroll
          ? readScrollOffset(scrollElement, rootElement, useWindowScroll)
          : 0;

        return { currentScroll, updates };
      },
      write: (payload) => {
        if (!payload || payload.updates.length === 0) return;

        const prevMap = heightMapRef.current;
        const { clearPendingScrollTo, nextMap, nextScrollOffset } =
          applyMeasuredUpdatesToHeightMap({
            caretBlockIndex: caretBlockIndexRef.current,
            currentScroll: payload.currentScroll,
            hasActiveScroll,
            map: prevMap,
            pendingScrollTo: pendingScrollToRef.current,
            scrollMargin: scrollMarginRef.current,
            updates: payload.updates,
            viewportHeight: viewportHeightRef.current,
          });

        if (clearPendingScrollTo) {
          pendingScrollToRef.current = null;
        }
        if (nextMap === prevMap) return;

        heightMapRef.current = nextMap;
        if (nextScrollOffset !== null) {
          applyScrollOffset(nextScrollOffset);
        }
        setHeightMapState({
          keys: keysRef.current,
          map: nextMap,
          margins: new Map(blockMarginsRef.current),
        });
        notifyAnchorListeners();
      },
    });
  }, [
    applyScrollOffset,
    editor,
    enabled,
    hasActiveScroll,
    notifyAnchorListeners,
    resolveKeyIndex,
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

  useIsomorphicLayoutEffect(() => {
    if (!enabled) {
      rowObserverRef.current = null;
      observedRowsRef.current.clear();
      mountedRowsRef.current.clear();
      mountedByKeyRef.current.clear();
      blockMarginsRef.current.clear();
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

        if (!isDOMHTMLElement(target) || !target.isConnected) continue;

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
      mountedRowsRef.current.clear();
      mountedByKeyRef.current.clear();
      blockMarginsRef.current.clear();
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

      const identity = resolveMeasuredElementIdentity(
        element,
        keysRef.current,
        resolveKeyIndex
      );

      if (!identity) return;

      mountedRowsRef.current.set(element, identity.key);
      mountedByKeyRef.current.set(identity.key, element);

      if (!pendingMeasurementsRef.current.has(element)) {
        pendingMeasurementsRef.current.set(element, null);
      }
      scheduleRowMeasureRef.current();
    },
    [enabled, pruneDisconnectedRows, resolveKeyIndex]
  );

  const effectiveOverscan = nativeScrollbarDrag
    ? Math.max(overscan, TOP_LEVEL_NATIVE_SCROLLBAR_DRAG_OVERSCAN)
    : overscan;

  const { visibleIndexes, visibleTopLevelRange } = React.useMemo(
    () =>
      computeVisibleViewportSelection({
        count,
        effectiveOverscan,
        enabled,
        estimatedBlockSize,
        hasActiveScroll,
        heightMap,
        retainedIndexes,
        scrollMargin,
        scrollOffset,
        viewportHeight,
      }),
    [
      count,
      effectiveOverscan,
      enabled,
      estimatedBlockSize,
      hasActiveScroll,
      heightMap,
      retainedIndexes,
      scrollMargin,
      scrollOffset,
      viewportHeight,
    ]
  );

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
  }, [activeKeys, enabled, visibleIndexes]);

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
        pendingScrollToRef.current =
          block.measured && !block.folded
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

  useIsomorphicLayoutEffect(() => {
    onRangeRef.current = onViewportRangeChange;
  }, [onViewportRangeChange]);
  const lastReportedRangeRef = React.useRef<Readonly<{
    endIndex: number;
    startIndex: number;
  }> | null>(null);

  React.useEffect(() => {
    if (!enabled) {
      lastReportedRangeRef.current = null;
      return;
    }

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
  }, [enabled, heightMap, visibleIndexes]);

  const revealRange = React.useCallback(
    (range: Range): boolean => DOMEditor.reveal(editor, range),
    [editor]
  );

  const excludedRanges = React.useMemo(
    () => computeExcludedFoldRanges(heightMap.foldedIntervals),
    [heightMap.foldedIntervals]
  );

  const basePlan = React.useMemo(() => {
    if (!enabled) return null;

    return createEditableViewportPlan({
      coordinateSpace: 'flow',
      excludedRanges,
      indexes: visibleIndexes,
      metricsAtIndex: (index) => {
        const block = heightMap.blockAtIndex(index);

        return {
          size: block?.height ?? estimatedBlockSize,
          start: block?.naturalTop ?? index * estimatedBlockSize,
        };
      },
      revealRange,
      spacerHeightForRange: (startIndex, endIndex) =>
        computeFlowSpacerHeight({
          blockMargins: heightMapState.margins,
          endIndex,
          heightMap,
          startIndex,
          topLevelNodeKeys: activeKeys,
        }),
      topLevelNodeKeys: activeKeys,
      totalSize: heightMap.totalHeight('flow'),
      visibleTopLevelRange,
    });
  }, [
    activeKeys,
    enabled,
    estimatedBlockSize,
    excludedRanges,
    heightMap,
    heightMapState.margins,
    revealRange,
    visibleIndexes,
    visibleTopLevelRange,
  ]);

  return React.useMemo(
    () =>
      basePlan
        ? {
            ...basePlan,
            measureElement,
            scrollToPath,
          }
        : null,
    [basePlan, measureElement, scrollToPath]
  );
};
