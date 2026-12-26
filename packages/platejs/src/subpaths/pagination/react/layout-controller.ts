import type React from 'react';
import type { ReactNode, RefObject } from 'react';

import type { Editor } from '../../../core';
import { blockAt, blockCount, nodeKey, selectionSet } from '../../../core';
import { getToroidalPlacerHost } from '../../../dom/fragments';
import { readDOMSelectionRange } from '../../../dom/selection-writes';
import type {
  PageFlowSource,
  PageInsertionBudget,
  PageLayoutSnapshot,
  PageSettings,
  ResolvedPageMetrics,
} from '../../../pagination';
import {
  extractDirtyTopLevelIndicesFromCommit,
  hasInlineFlowInsertions,
  resolveFlowSource,
} from '../../../pagination/flow-source';
import type { PagedFlowIndex } from '../../../pagination/footnote-host';
import { totalPagesHeight } from '../../../pagination/layout-adapter';
import type { VirtualizedPaginationChildConfig } from '../../../react/pagination-bridge';
import {
  findOwnedTable,
  findPaginationScrollContainer,
  getDirectBlockKey,
  isVirtualSpacerElement,
  readBreakMarginSignature,
  readPaginationScrollMetrics,
  resolveZoom,
  resolveZoomFromRect,
} from './dom-helpers';
import { createFragmentPort } from './fragment-port';
import {
  type CachedProbedBlock,
  type LayoutPassContext,
  runFullMountedLayoutPass,
  runVirtualizedLayoutPass,
  trySparseIncrementalLayoutPass,
  tryWarmSingleBlockFastPath,
} from './layout-passes';
import { createSharedPaginationResizeHandle } from './resize-pool';
import {
  createIdleSettlementController,
  registerPaginationSettlementHandle,
} from './settle';
import { getHostLayoutSnapshot } from './stores';
import {
  acquireBaseSheet,
  createInstanceGapSheet,
  type InstanceGapSheet,
  supportsAdoptedStyleSheets,
} from './stylesheets';
import {
  createTableHeaderMirrorManager,
  createTableRowGapManager,
} from './table-dom';
import {
  type BlockMargins,
  type InternalLayoutIntrospector,
  MAX_CONVERGENCE_PASSES,
  MAX_INCREMENTAL_DIRTY_INDICES,
  type NormalizedFlowSnapshot,
  OBSERVED_VIEWPORT_BLOCK_OVERSCAN,
  type PageBreakEntry,
  type PageSliceState,
  type PaginationRenderFootnotesProps,
  type PendingPagedScrollTo,
  type RowBreakStore,
  type ScrollWindowMetrics,
} from './types';

export interface AttachPaginationControllerParams {
  readonly blockMarginsRef: RefObject<Map<string, BlockMargins>>;
  readonly breakMarginSigRef: RefObject<Map<string, string>>;
  readonly budgetRef: RefObject<PageInsertionBudget | undefined>;
  readonly editable: HTMLElement;
  readonly editor: Editor | null;
  readonly flowPropRef: RefObject<PageFlowSource | PagedFlowIndex | undefined>;
  readonly flowSnapshotRef: RefObject<NormalizedFlowSnapshot | null>;
  readonly hasChromeChildrenRef: RefObject<boolean>;
  readonly hasTableRef: RefObject<boolean>;
  readonly indexByKeyRef: RefObject<Map<string, number>>;
  readonly measuredHeightsRef: RefObject<Map<string, number>>;
  readonly metrics: ResolvedPageMetrics;
  readonly pagedId: string;
  readonly pageGap: number;
  readonly pendingScrollToRef: RefObject<PendingPagedScrollTo | null>;
  readonly publish: (
    host: HTMLElement,
    next: PageLayoutSnapshot | null,
    nextIntrospector?: InternalLayoutIntrospector | null
  ) => void;
  readonly renderFootnotesRef: RefObject<
    ((props: PaginationRenderFootnotesProps) => ReactNode) | undefined
  >;
  readonly rowBreakStore: RowBreakStore;
  readonly scrollWindowRef: RefObject<ScrollWindowMetrics>;
  readonly setScrollWindow: React.Dispatch<
    React.SetStateAction<ScrollWindowMetrics>
  >;
  readonly settings: PageSettings;
  readonly sliceStateRef: RefObject<PageSliceState | null>;
  readonly syncPagedPlanSnapshot: (forceBump?: boolean) => void;
  readonly virtualConvergenceRef: RefObject<number>;
  readonly virtualizedChildRef: RefObject<VirtualizedPaginationChildConfig | null>;
  readonly virtualizedScrollElement: HTMLElement | null;
  readonly virtualizedSyncRef: RefObject<(() => void) | null>;
}

function createObservedBlockWindowTracker(
  editable: HTMLElement,
  scrollWindowRef: RefObject<ScrollWindowMetrics>,
  childResizeObserver: ReturnType<
    typeof createSharedPaginationResizeHandle
  > | null
) {
  const observedBlockEls = new Set<HTMLElement>();
  let cachedBlockElements: readonly HTMLElement[] = [];
  let cachedAlwaysObservedMedia = new Set<HTMLElement>();
  let lastObservedWindowKey = '';

  const applyObservedWindow = (
    elements: readonly HTMLElement[],
    media: ReadonlySet<HTMLElement>,
    state: PageSliceState | null,
    forceFull: boolean
  ) => {
    if (!childResizeObserver) return;
    const count = elements.length;
    let start = 0;
    let end = count - 1;
    let key = `all:${count}`;

    if (state && count > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2) {
      const winMetrics = scrollWindowRef.current;
      const startY = Math.max(0, winMetrics.scrollTop);
      const endY = startY + Math.max(1, winMetrics.viewportHeight);
      // Binary search blockTops for visible block window
      let lo = 0;
      let hi = count - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((state.blockTops[mid] ?? 0) + (state.heights[mid] ?? 0) < startY) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      start = Math.max(0, lo - OBSERVED_VIEWPORT_BLOCK_OVERSCAN);
      lo = start;
      hi = count - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if ((state.blockTops[mid] ?? 0) <= endY) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      end = Math.min(count - 1, lo + OBSERVED_VIEWPORT_BLOCK_OVERSCAN);
      key = `r:${start}:${end}`;
    }

    if (!forceFull && key === lastObservedWindowKey) return;
    lastObservedWindowKey = key;

    const nextObserved = new Set<HTMLElement>(media);
    for (let i = start; i <= end; i += 1) {
      const el = elements[i];
      if (el) nextObserved.add(el);
    }

    for (const el of nextObserved) {
      if (!observedBlockEls.has(el)) {
        childResizeObserver.track(el);
        observedBlockEls.add(el);
      }
    }
    for (const existing of Array.from(observedBlockEls)) {
      if (!nextObserved.has(existing)) {
        childResizeObserver.untrack(existing);
        observedBlockEls.delete(existing);
      }
    }
  };

  return {
    clear: () => {
      observedBlockEls.clear();
    },
    refreshForScroll: (state: PageSliceState | null) => {
      if (state && cachedBlockElements.length > 0) {
        applyObservedWindow(
          cachedBlockElements,
          cachedAlwaysObservedMedia,
          state,
          false
        );
      }
    },
    syncObservedBlocks: (
      elements: readonly HTMLElement[],
      state: PageSliceState | null
    ) => {
      cachedBlockElements = elements;
      const media = new Set<HTMLElement>();
      const mediaSelector = 'img, iframe, video, details, table';
      if (
        elements.length > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2 &&
        editable.querySelector(mediaSelector)
      ) {
        for (const node of editable.querySelectorAll(mediaSelector)) {
          let cur: Element | null = node;
          while (cur && cur.parentElement !== editable) {
            cur = cur.parentElement;
          }
          if (
            cur instanceof HTMLElement &&
            !cur.hasAttribute('data-editor-root-chrome-ignore') &&
            !isVirtualSpacerElement(cur)
          ) {
            media.add(cur);
          }
        }
      }
      cachedAlwaysObservedMedia = media;
      applyObservedWindow(elements, media, state, true);
    },
  };
}

const RESIDUAL_WINDOW_BREAK_THRESHOLD = 32;
const RESIDUAL_VIEWPORT_PAGE_OVERSCAN = 6;

function selectUnverifiedWindowBreaks(
  orderedBreaks: readonly PageBreakEntry[],
  state: PageSliceState,
  scrollWindow: ScrollWindowMetrics,
  metrics: ResolvedPageMetrics,
  verifiedKeys: ReadonlySet<string>
): PageBreakEntry[] {
  const count = orderedBreaks.length;
  if (count === 0) return [];
  if (count <= RESIDUAL_WINDOW_BREAK_THRESHOLD) {
    return orderedBreaks.filter((entry) => !verifiedKeys.has(entry.key));
  }

  const overscanPx =
    RESIDUAL_VIEWPORT_PAGE_OVERSCAN * Math.max(1, metrics.pageStride);
  const startY = Math.max(0, scrollWindow.scrollTop - overscanPx);
  const endY =
    Math.max(0, scrollWindow.scrollTop) +
    Math.max(1, scrollWindow.viewportHeight) +
    overscanPx;

  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const entry = orderedBreaks[mid];
    const top = entry ? (state.blockTops[entry.index] ?? 0) : 0;
    if (top < startY) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const selected: PageBreakEntry[] = [];
  for (let i = lo; i < count; i += 1) {
    const entry = orderedBreaks[i];
    if (!entry) continue;
    const top = state.blockTops[entry.index] ?? 0;
    if (top > endY && selected.length > 0) break;
    if (!verifiedKeys.has(entry.key)) {
      selected.push(entry);
    }
  }
  return selected;
}

function createResidualCorrector(
  editable: HTMLElement,
  win: Window | null,
  metrics: ResolvedPageMetrics,
  gapSheet: InstanceGapSheet,
  pagedId: string,
  scrollWindowRef: RefObject<ScrollWindowMetrics>,
  isDisposed: () => boolean
) {
  let residualRafId: number | null = null;
  let trackedState: PageSliceState | null = null;
  let cachedOrderedBreaks: PageBreakEntry[] = [];
  let cachedResolveEl:
    | ((key: string, index: number) => HTMLElement | undefined)
    | null = null;
  const verifiedKeys = new Set<string>();

  const cancel = () => {
    if (residualRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(residualRafId);
      residualRafId = null;
    }
  };

  const syncTrackedState = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined
  ) => {
    cachedResolveEl = resolveEl;
    if (trackedState === state) return;
    trackedState = state;
    verifiedKeys.clear();
    cachedOrderedBreaks = Array.from(state.breaksByKey.values()).sort(
      (a, b) => a.index - b.index
    );
  };

  const runNow = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined
  ) => {
    if (
      state.breaksByKey.size === 0 ||
      isDisposed() ||
      win?.matchMedia?.('print')?.matches
    ) {
      return;
    }
    syncTrackedState(state, resolveEl);
    const targetBreaks = selectUnverifiedWindowBreaks(
      cachedOrderedBreaks,
      state,
      scrollWindowRef.current,
      metrics,
      verifiedKeys
    );
    if (targetBreaks.length === 0) return;

    for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
      const hostRect = editable.getBoundingClientRect();
      const zoom = resolveZoomFromRect(editable, hostRect);
      let maxResidual = 0;
      let cumulativeShift = 0;
      const updates: Array<{
        entry: PageBreakEntry;
        nextApplied: number;
        nextExtraPush: number;
      }> = [];

      for (const baseEntry of targetBreaks) {
        const entry = state.breaksByKey.get(baseEntry.key) ?? baseEntry;
        const el = resolveEl(entry.key, entry.index);
        if (!el) continue;
        const targetTop = state.blockTops[entry.index];
        if (targetTop === undefined) continue;
        const actualTop =
          (el.getBoundingClientRect().top - hostRect.top) / zoom +
          cumulativeShift;
        const delta = targetTop - actualTop;
        if (
          Math.abs(delta) > 0.5 &&
          Math.abs(delta) <= metrics.pageStride * 2
        ) {
          if (Math.abs(delta) > maxResidual) maxResidual = Math.abs(delta);
          cumulativeShift += delta;
          updates.push({
            entry,
            nextApplied: entry.appliedMarginTop + delta,
            nextExtraPush: entry.extraPush + delta,
          });
        }
      }

      if (updates.length === 0) break;
      gapSheet.updateBreakMargins(
        pagedId,
        updates.map((u) => ({
          key: u.entry.key,
          marginTopPx: u.nextApplied,
        }))
      );
      for (const u of updates) {
        state.breaksByKey.set(u.entry.key, {
          ...u.entry,
          appliedMarginTop: u.nextApplied,
          extraPush: u.nextExtraPush,
        });
      }
      if (maxResidual <= 0.5) break;
    }

    for (const entry of targetBreaks) {
      verifiedKeys.add(entry.key);
    }
  };

  const scheduleOrRun = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    deferForTableBreaks: boolean
  ) => {
    syncTrackedState(state, resolveEl);
    if (
      deferForTableBreaks ||
      state.breaksByKey.size > RESIDUAL_WINDOW_BREAK_THRESHOLD
    ) {
      if (typeof requestAnimationFrame === 'function') {
        cancel();
        residualRafId = requestAnimationFrame(() => {
          residualRafId = null;
          runNow(state, resolveEl);
        });
      } else if (!deferForTableBreaks) {
        runNow(state, resolveEl);
      }
      return;
    }
    runNow(state, resolveEl);
  };

  const refreshForScroll = (state: PageSliceState | null) => {
    if (
      !state ||
      trackedState !== state ||
      !cachedResolveEl ||
      cachedOrderedBreaks.length <= RESIDUAL_WINDOW_BREAK_THRESHOLD ||
      verifiedKeys.size >= cachedOrderedBreaks.length ||
      residualRafId !== null
    ) {
      return;
    }
    const pending = selectUnverifiedWindowBreaks(
      cachedOrderedBreaks,
      state,
      scrollWindowRef.current,
      metrics,
      verifiedKeys
    );
    if (pending.length === 0) return;
    const resolveEl = cachedResolveEl;
    if (typeof requestAnimationFrame === 'function') {
      residualRafId = requestAnimationFrame(() => {
        residualRafId = null;
        runNow(state, resolveEl);
      });
    } else {
      runNow(state, resolveEl);
    }
  };

  return { cancel, refreshForScroll, scheduleOrRun };
}

function createChildBlockResizeObserver(
  editable: HTMLElement,
  sliceStateRef: RefObject<PageSliceState | null>,
  hasTableRef: RefObject<boolean>,
  indexByKeyRef: RefObject<Map<string, number>>,
  isDisposed: () => boolean,
  schedulePass: (
    mode: 'full' | 'incremental',
    dirtyIndices?: readonly number[]
  ) => void
) {
  if (typeof ResizeObserver === 'undefined') return null;
  return createSharedPaginationResizeHandle((entries) => {
    if (isDisposed()) return;
    const prevState = sliceStateRef.current;
    if (!prevState) {
      schedulePass('full');
      return;
    }
    const currentZoom = resolveZoom(editable);
    const changedIndices: number[] = [];
    let needsFullPass = hasTableRef.current;

    for (const entry of entries) {
      const { target } = entry;
      if (!(target instanceof HTMLElement) || !target.isConnected) {
        continue;
      }
      const key = getDirectBlockKey(target, -1);
      const idx = indexByKeyRef.current.get(key);
      if (idx === undefined || idx < 0 || idx >= prevState.heights.length) {
        continue;
      }
      const nextH =
        entry.borderBoxSize?.[0]?.blockSize ??
        target.getBoundingClientRect().height / currentZoom;
      if (Math.abs(nextH - (prevState.heights[idx] ?? 0)) > 0.5) {
        changedIndices.push(idx);
        if (
          !needsFullPass &&
          (findOwnedTable(target) !== null ||
            target.hasAttribute('data-widget-key'))
        ) {
          needsFullPass = true;
        }
      }
    }

    if (changedIndices.length === 0) return;
    schedulePass(needsFullPass ? 'full' : 'incremental', changedIndices);
  });
}

export function attachPaginationController(
  params: AttachPaginationControllerParams
): () => void {
  const {
    blockMarginsRef,
    breakMarginSigRef,
    budgetRef,
    editable,
    editor,
    flowPropRef,
    flowSnapshotRef,
    hasChromeChildrenRef,
    hasTableRef,
    indexByKeyRef,
    measuredHeightsRef,
    metrics,
    pagedId,
    pageGap,
    pendingScrollToRef,
    publish,
    renderFootnotesRef,
    rowBreakStore,
    scrollWindowRef,
    setScrollWindow,
    settings,
    sliceStateRef,
    syncPagedPlanSnapshot,
    virtualConvergenceRef,
    virtualizedChildRef,
    virtualizedScrollElement,
    virtualizedSyncRef,
  } = params;

  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const rootNode = editable.getRootNode();
  const styleRoot = supportsAdoptedStyleSheets(rootNode) ? rootNode : null;
  const releaseBaseSheet = styleRoot ? acquireBaseSheet(styleRoot) : null;
  const gapSheet = createInstanceGapSheet(styleRoot, doc);
  const rowGapManager = createTableRowGapManager(editable, rowBreakStore);
  const headerMirrorManager = createTableHeaderMirrorManager(editor, editable);
  const scroller =
    virtualizedScrollElement ?? findPaginationScrollContainer(editable);
  const probedLinesRef: RefObject<Map<string, CachedProbedBlock>> = {
    current: new Map<string, CachedProbedBlock>(),
  };
  let disposed = false;
  let docVersion = 0;
  const fragmentPort = createFragmentPort({
    getBlock: (index) => {
      if (!editor) return null;
      const activeRoot = editor.state.root ?? 'main';
      return (
        blockAt(
          editor,
          index,
          activeRoot === 'main' ? undefined : activeRoot
        ) ?? null
      );
    },
    getBlockElement: (key) =>
      editable.querySelector<HTMLElement>(
        `[data-editor-node-key="${String(key)}"]`
      ),
    getDocVersion: () => docVersion,
    resolveBlockKeyByIndex: (index) => {
      if (!editor) return undefined;
      const activeRoot = editor.state.root ?? 'main';
      const raw = nodeKey(
        editor,
        [index],
        activeRoot === 'main' ? undefined : activeRoot
      );
      return raw !== null && raw !== undefined ? raw : undefined;
    },
    root: editor?.state.root ?? 'main',
  });
  const settlement = createIdleSettlementController({
    batchBudgetMs: 4,
    getSnapshot: () => getHostLayoutSnapshot(editable),
    hasUnmeasuredBlocks: () =>
      getToroidalPlacerHost(editable)?.hasUnmeasuredBlocks() ?? false,
    measureNextBatch: (maxBudgetMs) => {
      const host = getToroidalPlacerHost(editable);
      if (!host) return false;
      const more = host.measureNextBatch(maxBudgetMs);
      if (!disposed) schedulePass('full');
      return more;
    },
    onSettledChange: () => {
      if (!disposed) schedulePass('full');
    },
  });
  const unregisterSettlement = registerPaginationSettlementHandle(
    editable,
    settlement
  );

  const applyRootMetrics = (totalHeight: number) => {
    gapSheet.setRootMetrics(pagedId, metrics, totalHeight);
    if (editable.getAttribute('data-editor-paged') !== 'true') {
      editable.setAttribute('data-editor-paged', 'true');
    }
    if (editable.getAttribute('data-editor-paged-id') !== pagedId) {
      editable.setAttribute('data-editor-paged-id', pagedId);
    }
  };

  applyRootMetrics(
    sliceStateRef.current
      ? totalPagesHeight(sliceStateRef.current.pages, metrics)
      : metrics.pageHeight
  );

  let pendingRafId: number | null = null;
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

  const syncBreakSignatures = (
    breaksByKey: ReadonlyMap<string, PageBreakEntry>,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    resolvePrevEl: (index: number) => HTMLElement | undefined
  ) => {
    const sigMap = breakMarginSigRef.current;
    sigMap.clear();
    for (const [key, entry] of breaksByKey) {
      const el = resolveEl(key, entry.index);
      if (!el) continue;
      sigMap.set(key, readBreakMarginSignature(el, resolvePrevEl(entry.index)));
    }
  };

  const residualCorrector = createResidualCorrector(
    editable,
    win,
    metrics,
    gapSheet,
    pagedId,
    scrollWindowRef,
    () => disposed
  );

  const schedulePass = (
    mode: 'full' | 'incremental',
    dirtyIndices: readonly number[] = []
  ) => {
    if (win?.matchMedia?.('print')?.matches) return;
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

    if (pendingRafId !== null) return;
    const flush = () => {
      pendingRafId = null;
      if (disposed) return;
      const nextMode = pendingMode ?? 'full';
      const nextDirty =
        nextMode === 'incremental'
          ? Array.from(pendingDirty).sort((a, b) => a - b)
          : [];
      pendingMode = null;
      pendingDirty.clear();
      runLayoutPass(nextMode, nextDirty);
    };
    if (typeof requestAnimationFrame === 'function') {
      pendingRafId = requestAnimationFrame(flush);
    } else {
      flush();
    }
  };

  const childResizeObserver = createChildBlockResizeObserver(
    editable,
    sliceStateRef,
    hasTableRef,
    indexByKeyRef,
    () => disposed,
    schedulePass
  );

  const blockWindowTracker = createObservedBlockWindowTracker(
    editable,
    scrollWindowRef,
    childResizeObserver
  );

  const passCtx: LayoutPassContext = {
    applyRootMetrics,
    blockMarginsRef,
    breakMarginSigRef,
    budgetRef,
    commitScrollWindow,
    editable,
    editor,
    flowSnapshotRef,
    fragmentPort,
    gapSheet,
    getDocVersion: () => docVersion,
    hasChromeChildrenRef,
    hasTableRef,
    headerMirrorManager,
    indexByKeyRef,
    measuredHeightsRef,
    metrics,
    pagedId,
    pageGap,
    pendingScrollToRef,
    probedLinesRef,
    publish,
    renderFootnotesRef,
    rowBreakStore,
    rowGapManager,
    scheduleOrRunResidualCorrection: residualCorrector.scheduleOrRun,
    scheduleSettlement: settlement.schedule,
    scroller,
    settings,
    sliceStateRef,
    syncBreakSignatures,
    syncObservedBlocks: blockWindowTracker.syncObservedBlocks,
    syncPagedPlanSnapshot,
    virtualConvergenceRef,
    win,
  };

  const runLayoutPass = (
    mode: 'full' | 'incremental',
    dirtyIndices: readonly number[] = []
  ) => {
    if (disposed || win?.matchMedia?.('print')?.matches) return;
    residualCorrector.cancel();

    const editableRect = editable.getBoundingClientRect();
    const zoom = resolveZoomFromRect(editable, editableRect);
    const prev = sliceStateRef.current;
    const activeFlow = resolveFlowSource(flowPropRef.current, editor);
    flowSnapshotRef.current = activeFlow;
    const flowActive = hasInlineFlowInsertions(activeFlow);
    const activeVirtualizedChild = virtualizedChildRef.current;

    if (activeVirtualizedChild && !activeVirtualizedChild.printing && editor) {
      runVirtualizedLayoutPass(
        passCtx,
        activeVirtualizedChild,
        editor,
        editableRect,
        zoom,
        prev,
        activeFlow
      );
      return;
    }

    // Fast path 1: Warm single-block edit (at most ~3 getBoundingClientRect calls, 0 style calls, 0 mutations).
    if (mode === 'incremental' && prev && !flowActive) {
      if (
        tryWarmSingleBlockFastPath(
          editable,
          editableRect,
          metrics,
          breakMarginSigRef.current,
          fragmentPort,
          hasChromeChildrenRef.current,
          dirtyIndices,
          prev,
          zoom
        )
      ) {
        return;
      }

      // Fast path 2: Sparse incremental pass when block count unchanged and no tables/chrome children.
      if (
        trySparseIncrementalLayoutPass(
          passCtx,
          editableRect,
          zoom,
          prev,
          dirtyIndices
        )
      ) {
        return;
      }
    }

    // Full mounted layout pass
    runFullMountedLayoutPass(passCtx, editableRect, zoom, prev, activeFlow);
  };

  const updateScrollWindow = () => {
    if (disposed) return;
    commitScrollWindow(readPaginationScrollMetrics(editable, scroller));
    blockWindowTracker.refreshForScroll(sliceStateRef.current);
    residualCorrector.refreshForScroll(sliceStateRef.current);
  };

  const resizeTarget = scroller ?? editable;
  let lastResizeWidth: number | null = resizeTarget.clientWidth;
  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? createSharedPaginationResizeHandle(() => {
          if (disposed) return;
          const nextWidth = resizeTarget.clientWidth;
          const widthChanged =
            lastResizeWidth !== null && nextWidth !== lastResizeWidth;
          lastResizeWidth = nextWidth;
          if (!widthChanged) return;
          probedLinesRef.current.clear();
          updateScrollWindow();
          schedulePass('full');
        })
      : null;

  resizeObserver?.track(resizeTarget);

  const onWindowResize = () => {
    updateScrollWindow();
    schedulePass('full');
  };

  const cancelPendingScrollTo = () => {
    if (pendingScrollToRef.current !== null) {
      pendingScrollToRef.current = null;
    }
  };

  updateScrollWindow();
  const scrollTarget: EventTarget | null = scroller ?? win;
  scrollTarget?.addEventListener('scroll', updateScrollWindow, {
    passive: true,
  });
  scrollTarget?.addEventListener('wheel', cancelPendingScrollTo, {
    passive: true,
  });
  scrollTarget?.addEventListener('touchstart', cancelPendingScrollTo, {
    passive: true,
  });
  win?.addEventListener('resize', onWindowResize, { passive: true });

  // Defer the initial pass on large docs so first paint and mount stay responsive.
  virtualizedSyncRef.current = () => {
    if (!disposed) runLayoutPass('full');
  };
  if (editable.children.length > 200) {
    schedulePass('full');
  } else {
    runLayoutPass('full');
  }

  const viewRoot = editor?.state.root ?? 'main';
  let lastCommitBlockCount = editor
    ? blockCount(editor, viewRoot)
    : editable.children.length;

  const onEditableKeyDown = (event: KeyboardEvent) => {
    settlement.notifyUserInput();
    if (
      !editor ||
      (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    const sel = editor.state.selection;
    if (!sel || sel.kind !== 'text') return;
    const domSel = win?.getSelection();
    const range = readDOMSelectionRange(domSel ?? null, 0);
    if (!range) return;
    const caretRect = range.getBoundingClientRect();
    const crossed = fragmentPort.crossVertical({
      editable,
      forward: event.key === 'ArrowDown',
      goalX: caretRect.left,
      point: sel.focus,
      root: editor.state.root ?? 'main',
    });
    if (crossed) {
      // native-override: step ArrowUp/ArrowDown (and Shift+Arrow) across an intra-block CSS exclusion band directly to the opposing page line at goalX
      event.preventDefault();
      editor.tx((tx) => {
        selectionSet(tx, {
          anchor: event.shiftKey ? sel.anchor : crossed,
          focus: crossed,
          kind: 'text',
        });
      });
    }
  };

  const runSyncPrePaintPass = (
    mode: 'full' | 'incremental',
    dirtyIndices: readonly number[] = []
  ) => {
    if (pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingRafId);
      pendingRafId = null;
      pendingMode = null;
      pendingDirty.clear();
    }
    runLayoutPass(mode, dirtyIndices);
  };

  const onCompositionUpdate = () => {
    settlement.notifyUserInput();
    if (disposed || !editable.isConnected) return;
    const sel = editor?.state.selection;
    const idx = sel && sel.kind === 'text' ? sel.focus.path[0] : undefined;
    if (typeof idx === 'number') {
      runSyncPrePaintPass('incremental', [idx]);
    } else {
      runSyncPrePaintPass('full');
    }
  };

  const onUserInput = () => {
    settlement.notifyUserInput();
  };

  const onBeforePrint = () => {
    const host = getToroidalPlacerHost(editable);
    if (host?.hasUnmeasuredBlocks()) {
      host.measureNextBatch(500);
    }
    if (!disposed) runLayoutPass('full');
  };

  editable.addEventListener('keydown', onEditableKeyDown);
  editable.addEventListener('beforeinput', onUserInput, { passive: true });
  editable.addEventListener('compositionupdate', onCompositionUpdate);
  win?.addEventListener('beforeprint', onBeforePrint);

  const unsubscribeCommit = editor?.subscribe((commit) => {
    if (disposed || !commit.docChanged) return;
    docVersion += 1;
    fragmentPort.mapCommit(commit);
    settlement.notifyUserInput();
    const activeRoot = editor.state.root ?? 'main';
    const nextBlockCount = blockCount(editor, activeRoot);
    const lengthChanged = nextBlockCount !== lastCommitBlockCount;
    lastCommitBlockCount = nextBlockCount;

    if (lengthChanged) {
      if (editable.isConnected && !virtualizedChildRef.current) {
        runSyncPrePaintPass('full');
      } else {
        schedulePass('full');
      }
      return;
    }

    const dirty = extractDirtyTopLevelIndicesFromCommit(commit, activeRoot);
    if (!dirty || dirty.length === 0) {
      if (editable.isConnected && !virtualizedChildRef.current) {
        runSyncPrePaintPass('full');
      } else {
        schedulePass('full');
      }
    } else if (editable.isConnected && !virtualizedChildRef.current) {
      runSyncPrePaintPass('incremental', dirty);
    } else {
      schedulePass('incremental', dirty);
    }
  });

  settlement.schedule();

  return () => {
    disposed = true;
    if (pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingRafId);
      pendingRafId = null;
    }
    residualCorrector.cancel();
    unregisterSettlement();
    settlement.dispose();
    fragmentPort.destroy();
    getToroidalPlacerHost(editable)?.setPlacer(null);
    editable.removeEventListener('keydown', onEditableKeyDown);
    editable.removeEventListener('beforeinput', onUserInput);
    editable.removeEventListener('compositionupdate', onCompositionUpdate);
    win?.removeEventListener('beforeprint', onBeforePrint);
    unsubscribeCommit?.();
    resizeObserver?.disconnect();
    childResizeObserver?.disconnect();
    blockWindowTracker.clear();
    scrollTarget?.removeEventListener('scroll', updateScrollWindow);
    scrollTarget?.removeEventListener('wheel', cancelPendingScrollTo);
    scrollTarget?.removeEventListener('touchstart', cancelPendingScrollTo);
    win?.removeEventListener('resize', onWindowResize);
    gapSheet.detach();
    rowGapManager.dispose();
    headerMirrorManager.clearAll();
    virtualizedSyncRef.current = null;
    releaseBaseSheet?.();
  };
}
