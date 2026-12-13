import type React from 'react';

import type { Editor as EditorType } from '../../index';
import { requestMeasure } from '../../react/request-measure';
import { subscribeVirtualizedGridHostRegistrations } from '../../react/viewport-bridge';
import type { PageSettings } from '../index';
import { MAX_LAYOUT_INTROSPECTION_ITERS } from '../introspector.internal';
import { totalPagesHeight } from '../page-transitions.internal';
import type { ResolvedPageMetrics } from '../settings.internal';
import type { PageSliceState } from '../slice-types.internal';
import {
  MAX_INCREMENTAL_DIRTY_INDICES,
  OBSERVED_VIEWPORT_BLOCK_OVERSCAN,
  type PublishLayoutFn,
  type ScrollAnchor,
  type ScrollWindowMetrics,
} from './contracts';
import { createLayoutPassRunner, type LayoutPassRefs } from './layout-pass';
import {
  clearEditablePaginationAttrs,
  extractDirtyTopLevelIndices,
  resolveZoom,
  subscribeFontLoads,
} from './measure-dom';
import {
  findPaginationScrollContainer,
  readActiveBlockAnchor,
  readPaginationScrollMetrics,
  readRawScrollOffset,
  restoreScrollAnchor,
} from './scroll';
import {
  acquireBaseSheet,
  createInstanceGapSheet,
  supportsAdoptedStyleSheets,
} from './styles';
import {
  createTableRowGapManager,
  resetVirtualGridHosts,
  type RowBreakStore,
  type VirtualGridHostState,
} from './table-breaks';
import { createTableHeaderMirrorManager } from './table-headers';
import { findPageRangeInBounds } from './viewport-plan';

export type PaginationControllerArgs = Readonly<{
  editable: HTMLElement;
  editor: EditorType;
  enabled: boolean;
  gridState: VirtualGridHostState;
  hidePlacedInsertions: boolean;
  layoutSettings: PageSettings;
  metrics: ResolvedPageMetrics;
  notifyAnchorListeners: () => void;
  pageGap: number;
  pagedId: string;
  pendingToggleAnchorRef: React.RefObject<ScrollAnchor | null>;
  prevEnabledRef: React.RefObject<boolean>;
  publish: PublishLayoutFn;
  refs: LayoutPassRefs;
  rowBreakStore: RowBreakStore;
  scrollWindowRef: React.RefObject<ScrollWindowMetrics>;
  setIsPrinting: React.Dispatch<React.SetStateAction<boolean>>;
  setPagedPlanVersion: React.Dispatch<React.SetStateAction<number>>;
  setScrollWindow: React.Dispatch<React.SetStateAction<ScrollWindowMetrics>>;
  settings: PageSettings;
  virtualizedScrollElement: HTMLElement | null;
  virtualizedSyncRef: React.RefObject<(() => void) | null>;
}>;

export const attachPaginationController = (
  args: PaginationControllerArgs
): (() => void) | undefined => {
  const {
    editable,
    editor,
    enabled,
    gridState,
    hidePlacedInsertions,
    layoutSettings,
    metrics,
    notifyAnchorListeners,
    pageGap,
    pagedId,
    pendingToggleAnchorRef,
    prevEnabledRef,
    publish,
    refs,
    rowBreakStore,
    scrollWindowRef,
    setIsPrinting,
    setPagedPlanVersion,
    setScrollWindow,
    settings,
    virtualizedScrollElement,
    virtualizedSyncRef,
  } = args;

  const scroller =
    virtualizedScrollElement ?? findPaginationScrollContainer(editable);
  const wasEnabled = prevEnabledRef.current;
  const isToggling = wasEnabled !== enabled;
  const anchor = isToggling
    ? (pendingToggleAnchorRef.current ??
      readActiveBlockAnchor(editable, scroller))
    : null;

  pendingToggleAnchorRef.current = null;
  prevEnabledRef.current = enabled;

  if (!enabled) {
    clearEditablePaginationAttrs(editable);
    refs.sliceStateRef.current = null;
    refs.hasTableRef.current = false;
    rowBreakStore.clearAll();
    resetVirtualGridHosts(gridState);
    publish(editable, null);
    restoreScrollAnchor(editable, scroller, anchor);

    return undefined;
  }

  const rootNode = editable.getRootNode();
  const styleRoot = supportsAdoptedStyleSheets(rootNode) ? rootNode : null;
  const releaseBaseSheet = styleRoot ? acquireBaseSheet(styleRoot) : null;
  const gapSheet = createInstanceGapSheet(styleRoot);
  const rowGapManager = createTableRowGapManager(editable, rowBreakStore);
  const headerMirrorManager = createTableHeaderMirrorManager(editor, editable);

  const applyRootMetrics = (totalHeight: number) => {
    gapSheet.setRootMetrics(pagedId, metrics, totalHeight);
    editable.setAttribute('data-editor-paged', 'true');
    editable.setAttribute('data-editor-paged-id', pagedId);
  };

  applyRootMetrics(
    refs.sliceStateRef.current
      ? totalPagesHeight(refs.sliceStateRef.current.pages, metrics)
      : metrics.pageHeight
  );

  let cancelScheduledMeasure: (() => void) | null = null;
  const layoutMeasureKey = {};
  let disposed = false;
  let pendingMode: 'full' | 'incremental' | null = null;
  const pendingDirty = new Set<number>();

  const commitScrollWindow = (next: ScrollWindowMetrics) => {
    scrollWindowRef.current = next;
    setScrollWindow((prev) =>
      Math.abs(prev.scrollTop - next.scrollTop) < 1 &&
      Math.abs(prev.viewportHeight - next.viewportHeight) < 1
        ? prev
        : next
    );
  };

  const observedBlockEls = new Set<HTMLElement>();
  let runner: ReturnType<typeof createLayoutPassRunner>;

  const schedulePass = (
    mode: 'full' | 'incremental',
    dirtyIndices: readonly number[] = []
  ) => {
    if (mode === 'full' || dirtyIndices.length === 0) {
      pendingMode = 'full';
      pendingDirty.clear();
    } else if (pendingMode !== 'full') {
      pendingMode = 'incremental';
      for (const idx of dirtyIndices) {
        pendingDirty.add(idx);
        if (pendingDirty.size > MAX_INCREMENTAL_DIRTY_INDICES) {
          pendingMode = 'full';
          pendingDirty.clear();
          break;
        }
      }
    }

    if (cancelScheduledMeasure) return;
    cancelScheduledMeasure = requestMeasure(editor, {
      key: layoutMeasureKey,
      read: () => {
        cancelScheduledMeasure = null;
        const nextMode = pendingMode ?? 'full';
        const nextDirty =
          nextMode === 'incremental'
            ? Array.from(pendingDirty).sort((a, b) => a - b)
            : [];

        pendingMode = null;
        pendingDirty.clear();

        return { nextDirty, nextMode };
      },
      write: ({ nextDirty, nextMode }) => {
        runner.runLayoutPass(nextMode, nextDirty);
      },
    });
  };

  const childResizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          if (disposed) return;
          const prevState = refs.sliceStateRef.current;

          if (!prevState) {
            schedulePass('full');
            return;
          }
          const currentZoom = resolveZoom(editable);
          const changedIndices: number[] = [];
          const flowBlocks = refs.flowSnapshotRef.current?.blocks;
          let hasNonLayoutDependentResize = false;

          for (const entry of entries) {
            const { target } = entry;

            if (!(target instanceof HTMLElement) || !target.isConnected) {
              continue;
            }
            const key = target.getAttribute('data-editor-node-key');
            const idx = key ? refs.indexByKeyRef.current.get(key) : undefined;

            if (
              idx === undefined ||
              idx < 0 ||
              idx >= prevState.heights.length
            ) {
              schedulePass('full');
              return;
            }
            const nextH = target.getBoundingClientRect().height / currentZoom;

            if (Math.abs(nextH - (prevState.heights[idx] ?? 0)) > 0.5) {
              changedIndices.push(idx);
              if (!key || !flowBlocks?.get(key)?.layoutDependent) {
                hasNonLayoutDependentResize = true;
              }
            }
          }

          if (changedIndices.length === 0) return;

          if (hasNonLayoutDependentResize) {
            // Normal user/image/details resizes are external layout events,
            // never bounded as an introspection oscillation loop.
            refs.introspectionIterRef.current = 1;
            refs.introspectionFeedbackRef.current = false;
            schedulePass('incremental', changedIndices);
            return;
          }

          if (
            refs.introspectionIterRef.current >= MAX_LAYOUT_INTROSPECTION_ITERS
          ) {
            refs.introspectionFeedbackRef.current = true;
            return;
          }
          refs.introspectionFeedbackRef.current = true;
          refs.introspectionIterRef.current += 1;
          schedulePass('incremental', changedIndices);
        })
      : null;

  let cachedBlockElements: readonly HTMLElement[] = [];
  let cachedAlwaysObservedMedia = new Set<HTMLElement>();
  let cachedElementIndices: number[] = [];
  let lastObservedWindowKey = '';

  const computeObservedWindow = (
    blockCount: number,
    state: PageSliceState | null
  ): Readonly<{
    activeMultiColPages: ReadonlySet<number> | null;
    key: string;
    windowEnd: number;
    windowStart: number;
  }> => {
    const map = refs.heightMapRef.current;

    if (
      state?.hasMultiColumn &&
      state.pages.length > 0 &&
      blockCount > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2
    ) {
      const win = scrollWindowRef.current;
      const pageRange = findPageRangeInBounds(
        state.pages,
        win.scrollTop,
        win.scrollTop + Math.max(1, win.viewportHeight),
        2
      );
      const set = new Set<number>();

      for (let p = pageRange.startIndex; p <= pageRange.endIndex; p += 1) {
        set.add(p);
      }

      return {
        activeMultiColPages: set,
        key: `mc:${pageRange.startIndex}:${pageRange.endIndex}`,
        windowEnd: blockCount - 1,
        windowStart: 0,
      };
    }

    if (map && blockCount > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2) {
      const win = scrollWindowRef.current;
      const range = map.visibleRange(
        win.scrollTop,
        win.scrollTop + win.viewportHeight,
        OBSERVED_VIEWPORT_BLOCK_OVERSCAN,
        'paged'
      );

      return {
        activeMultiColPages: null,
        key: `r:${range.startIndex}:${range.endIndex}`,
        windowEnd: range.endIndex,
        windowStart: range.startIndex,
      };
    }

    return {
      activeMultiColPages: null,
      key: `all:${blockCount}`,
      windowEnd: blockCount - 1,
      windowStart: 0,
    };
  };

  const applyObservedBlockWindow = (
    blockElements: readonly HTMLElement[],
    elementIndices: readonly number[],
    alwaysObservedMedia: ReadonlySet<HTMLElement>,
    state: PageSliceState | null,
    forceFull: boolean
  ) => {
    if (!childResizeObserver) return;

    const { activeMultiColPages, key, windowEnd, windowStart } =
      computeObservedWindow(blockElements.length, state);

    if (!forceFull && key === lastObservedWindowKey) {
      return;
    }

    lastObservedWindowKey = key;

    const nextObserved = new Set<HTMLElement>(alwaysObservedMedia);

    if (
      state === null ||
      blockElements.length <= OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2
    ) {
      for (const el of blockElements) {
        nextObserved.add(el);
      }
    } else if (activeMultiColPages) {
      for (let i = 0; i < blockElements.length; i += 1) {
        const modelIndex = elementIndices[i] ?? i;

        if (activeMultiColPages.has(state.blockPages[modelIndex] ?? 0)) {
          nextObserved.add(blockElements[i]);
        }
      }
    } else {
      const start = Math.max(0, windowStart);
      const end = Math.min(blockElements.length - 1, windowEnd);

      for (let i = start; i <= end; i += 1) {
        const modelIndex = elementIndices[i] ?? i;

        if (modelIndex >= windowStart && modelIndex <= windowEnd) {
          nextObserved.add(blockElements[i]);
        }
      }

      // Virtualized mode mounts a subset of indices; include any mounted element inside [windowStart..windowEnd].
      if (blockElements.length < state.blockPages.length) {
        for (let i = 0; i < blockElements.length; i += 1) {
          const modelIndex = elementIndices[i] ?? i;

          if (modelIndex >= windowStart && modelIndex <= windowEnd) {
            nextObserved.add(blockElements[i]);
          }
        }
      }
    }

    for (const el of nextObserved) {
      if (!observedBlockEls.has(el)) {
        childResizeObserver.observe(el);
        observedBlockEls.add(el);
      }
    }
    for (const existing of Array.from(observedBlockEls)) {
      if (!nextObserved.has(existing)) {
        childResizeObserver.unobserve(existing);
        observedBlockEls.delete(existing);
      }
    }
  };

  const syncObservedBlockChildren = (
    blockElements: readonly HTMLElement[],
    state: PageSliceState | null
  ) => {
    cachedBlockElements = blockElements;
    const indices = new Array<number>(blockElements.length);
    const media = new Set<HTMLElement>();

    for (let i = 0; i < blockElements.length; i += 1) {
      const el = blockElements[i];
      const key = el.getAttribute('data-editor-node-key');

      indices[i] = (key ? refs.indexByKeyRef.current.get(key) : undefined) ?? i;
      if (
        blockElements.length > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2 &&
        el.querySelector('img, iframe, video, details, table')
      ) {
        media.add(el);
      }
    }

    cachedElementIndices = indices;
    cachedAlwaysObservedMedia = media;
    applyObservedBlockWindow(blockElements, indices, media, state, true);
  };

  runner = createLayoutPassRunner({
    applyRootMetrics,
    commitScrollWindow,
    editable,
    editor,
    gapSheet,
    gridState,
    headerMirrorManager,
    hidePlacedInsertions,
    isDisposed: () => disposed,
    layoutSettings,
    metrics,
    notifyAnchorListeners,
    pageGap,
    pagedId,
    publish,
    refs,
    rowBreakStore,
    rowGapManager,
    scroller,
    setPagedPlanVersion,
    settings,
    syncObservedBlockChildren,
  });

  refs.introspectionIterRef.current = 1;
  refs.introspectionFeedbackRef.current = false;

  const doc = editable.ownerDocument;
  const win = doc.defaultView;

  const updateScrollWindow = () => {
    refs.virtualConvergenceRef.current = 0;
    const next = readPaginationScrollMetrics(editable, scroller);

    commitScrollWindow(next);
    if (refs.sliceStateRef.current && cachedBlockElements.length > 0) {
      applyObservedBlockWindow(
        cachedBlockElements,
        cachedElementIndices,
        cachedAlwaysObservedMedia,
        refs.sliceStateRef.current,
        false
      );
    }
  };

  const resizeTarget = scroller ?? editable;
  let lastResizeWidth: number | null = null;
  let resizeAnchor: ReturnType<typeof readActiveBlockAnchor> = null;

  const captureResizeAnchor = () => {
    lastResizeWidth ??= resizeTarget.clientWidth;

    const map = refs.heightMapRef.current;
    const state = refs.sliceStateRef.current;
    let hint:
      | Readonly<{
          blockElements: readonly HTMLElement[];
          endIndex: number;
          startIndex: number;
        }>
      | undefined;

    if (
      map &&
      state &&
      !state.hasMultiColumn &&
      cachedBlockElements.length === state.blockPages.length &&
      cachedBlockElements.length > 0
    ) {
      const scrollWin = scrollWindowRef.current;
      const range = map.visibleRange(
        scrollWin.scrollTop,
        scrollWin.scrollTop + Math.max(1, scrollWin.viewportHeight),
        2,
        'paged'
      );

      hint = {
        blockElements: cachedBlockElements,
        endIndex: range.endIndex,
        startIndex: range.startIndex,
      };
    }

    resizeAnchor = readActiveBlockAnchor(editable, scroller, hint);
  };

  const onSelectionChange = () => {
    const sel = doc.getSelection();

    if (
      sel?.isCollapsed &&
      sel.rangeCount > 0 &&
      editable.contains(sel.anchorNode)
    ) {
      captureResizeAnchor();
    }
  };

  const onScrollEvent = () => {
    const rawScrollOffset = readRawScrollOffset(editable, scroller);
    const isProgrammaticEcho =
      refs.lastProgrammaticScrollRef.current !== null &&
      Math.abs(rawScrollOffset - refs.lastProgrammaticScrollRef.current) <= 1.5;

    refs.lastProgrammaticScrollRef.current = null;
    if (isProgrammaticEcho && refs.pendingScrollTargetRef.current !== null) {
      return;
    }
    if (!isProgrammaticEcho) {
      runner.cancelPendingScrollTo();
    }
    updateScrollWindow();
    if (!isProgrammaticEcho) {
      captureResizeAnchor();
    }
  };

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          const nextWidth = resizeTarget.clientWidth;
          const widthChanged =
            lastResizeWidth !== null && nextWidth !== lastResizeWidth;

          lastResizeWidth = nextWidth;
          if (widthChanged && resizeAnchor) {
            restoreScrollAnchor(editable, scroller, resizeAnchor);
          }
          refs.virtualConvergenceRef.current = 0;
          updateScrollWindow();
          schedulePass('full');
        })
      : null;

  resizeObserver?.observe(editable);
  if (scroller && scroller !== editable) {
    resizeObserver?.observe(scroller);
  }

  const onResize = () => {
    refs.virtualConvergenceRef.current = 0;
    refs.introspectionIterRef.current = 1;
    refs.introspectionFeedbackRef.current = false;
    updateScrollWindow();
    schedulePass('full');
  };

  const onFonts = () => {
    refs.virtualConvergenceRef.current = 0;
    refs.introspectionIterRef.current = 1;
    refs.introspectionFeedbackRef.current = false;
    refs.fontEpochRef.current += 1;
    refs.frameCacheRef.current.clear();
    schedulePass('full');
  };

  const onAsyncContentChange = () => {
    refs.virtualConvergenceRef.current = 0;
    refs.introspectionIterRef.current = 1;
    refs.introspectionFeedbackRef.current = false;
    schedulePass('full');
  };

  const printMedia = win?.matchMedia?.('print');
  const onBeforePrint = () => {
    setIsPrinting(true);
  };
  const onAfterPrint = () => {
    setIsPrinting(false);
    refs.virtualConvergenceRef.current = 0;
    schedulePass('full');
  };
  const onPrintMediaChange = (event: MediaQueryListEvent) => {
    setIsPrinting(event.matches);
    if (!event.matches) {
      refs.virtualConvergenceRef.current = 0;
      schedulePass('full');
    }
  };

  if (printMedia?.matches) {
    setIsPrinting(true);
  }

  updateScrollWindow();
  const scrollTarget: EventTarget | null = scroller ?? win;

  scrollTarget?.addEventListener('scroll', onScrollEvent, { passive: true });
  doc.addEventListener('selectionchange', onSelectionChange);
  scrollTarget?.addEventListener('wheel', runner.cancelPendingScrollTo, {
    passive: true,
  });
  scrollTarget?.addEventListener('touchstart', runner.cancelPendingScrollTo, {
    passive: true,
  });
  win?.addEventListener('resize', onResize);
  win?.addEventListener('beforeprint', onBeforePrint);
  win?.addEventListener('afterprint', onAfterPrint);
  printMedia?.addEventListener?.('change', onPrintMediaChange);
  editable.addEventListener('load', onAsyncContentChange, true);
  editable.addEventListener('toggle', onAsyncContentChange, true);
  const unsubscribeFonts = subscribeFontLoads(doc, onFonts, {
    awaitUnsetStatus: true,
  });

  const unsubGridHosts = subscribeVirtualizedGridHostRegistrations(
    editable,
    () => {
      refs.virtualConvergenceRef.current = 0;
      schedulePass('full');
    }
  );

  virtualizedSyncRef.current = runner.syncVirtualizedPostCommit;

  // Synchronous initial pass so first paint already has exact page geometry (no width flash).
  runner.runLayoutPass('full');
  restoreScrollAnchor(editable, scroller, anchor);

  let lastCommitBlockCount = editor.read((state) => state.children.length);
  const unsubscribeCommit = editor.subscribeCommit(({ changed }) => {
    const viewRoot = editor.read((state) => state.view.root());

    if (!changed.has('document', viewRoot)) return;
    refs.virtualConvergenceRef.current = 0;
    refs.introspectionIterRef.current = 1;
    refs.introspectionFeedbackRef.current = false;
    const nextBlockCount = editor.read((state) => state.children.length);
    const lengthChanged = nextBlockCount !== lastCommitBlockCount;

    lastCommitBlockCount = nextBlockCount;
    const dirty = extractDirtyTopLevelIndices(changed.topLevelRanges(viewRoot));
    const escalateFull =
      dirty.length === 0 || (lengthChanged && pendingDirty.size > 0);

    schedulePass(escalateFull ? 'full' : 'incremental', dirty);
  });

  return () => {
    pendingToggleAnchorRef.current = readActiveBlockAnchor(
      editable,
      scroller ?? findPaginationScrollContainer(editable)
    );
    disposed = true;
    virtualizedSyncRef.current = null;
    runner.cancelPendingScrollTo();
    cancelScheduledMeasure?.();
    cancelScheduledMeasure = null;
    runner.cancelPendingResidual();
    unsubGridHosts();
    unsubscribeCommit();
    resizeObserver?.disconnect();
    childResizeObserver?.disconnect();
    observedBlockEls.clear();
    scrollTarget?.removeEventListener('scroll', onScrollEvent);
    doc.removeEventListener('selectionchange', onSelectionChange);
    scrollTarget?.removeEventListener('wheel', runner.cancelPendingScrollTo);
    scrollTarget?.removeEventListener(
      'touchstart',
      runner.cancelPendingScrollTo
    );
    win?.removeEventListener('resize', onResize);
    win?.removeEventListener('beforeprint', onBeforePrint);
    win?.removeEventListener('afterprint', onAfterPrint);
    printMedia?.removeEventListener?.('change', onPrintMediaChange);
    editable.removeEventListener('load', onAsyncContentChange, true);
    editable.removeEventListener('toggle', onAsyncContentChange, true);
    unsubscribeFonts();
    gapSheet.detach();
    rowGapManager.clearAll();
    headerMirrorManager.clearAll();
    resetVirtualGridHosts(gridState);
    releaseBaseSheet?.();
  };
};
