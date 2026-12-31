import type React from 'react';
import type { ReactNode, RefObject } from 'react';

import { blockOf, type Editor, hasEdits, rangeOf, select } from '../../../core';
import { mountedOf } from '../../../dom';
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
import { topLevelBlocks } from '../../../pagination/page-break';
import {
  countTopLevelBlocks,
  createSharedPaginationResizeHandle,
  findOwnedTable,
  findPaginationScrollContainer,
  getDirectBlockKey,
  getTopLevelBlockAt,
  isVirtualSpacerElement,
  readBreakMarginSignature,
  readPaginationScrollMetrics,
  readSelectionRangeSafe,
  resolveZoom,
  resolveZoomFromRect,
} from './dom-helpers';
import { createFragmentPort } from './fragment-port';
import {
  type CachedProbedBlock,
  type LayoutPassContext,
  runUnifiedLayoutPass,
  trySparseIncrementalLayoutPass,
  tryWarmSingleBlockFastPath,
} from './layout-passes';
import type { BlockPlacer } from './placer';
import { createResidualCorrector } from './residual-corrector';
import {
  createIdleSettlementController,
  registerPaginationSettlementHandle,
} from './settle';
import { getHostLayoutSnapshot } from './stores';
import {
  acquireBaseSheet,
  createInstanceGapSheet,
  supportsAdoptedStyleSheets,
} from './stylesheets';
import {
  createTableHeaderMirrorManager,
  createTableRowGapManager,
} from './table-dom';
import {
  type BlockMargins,
  type InternalLayoutIntrospector,
  MAX_INCREMENTAL_DIRTY_INDICES,
  type MeasuredTableMeta,
  type NormalizedFlowSnapshot,
  OBSERVED_VIEWPORT_BLOCK_OVERSCAN,
  type PageSliceState,
  type PaginationRenderFootnotesProps,
  type ScrollWindowMetrics,
} from './types';

export interface ToroidalPlacerHost {
  readonly consumeChangedIndices?: () => readonly number[];
  readonly getBlockMargins?: (
    index: number
  ) => Readonly<{ marginBottom: number; marginTop: number }> | undefined;
  readonly getMountedSlot: (index: number) => HTMLElement | undefined;
  readonly getMountedSlots: () => Iterable<readonly [number, HTMLElement]>;
  readonly getNaturalHeight: (index: number) => number;
  readonly getScrollContainer?: () => HTMLElement | null;
  readonly hasUnmeasuredBlocks: () => boolean;
  readonly isBlockMeasured: (index: number) => boolean;
  readonly isPrinting?: () => boolean;
  readonly measureNextBatch: (budgetMs: number) => boolean;
  readonly setBreakHeightResolver?: (
    fn: ((key: string) => number) | null
  ) => void;
  readonly setPlacer: (
    placer: BlockPlacer | null,
    opts?: Readonly<{ preserveAnchor?: boolean }>
  ) => void;
  readonly subscribeSlotsChanged?: (
    listener: (
      change: Readonly<{
        mounted: ReadonlyArray<readonly [number, HTMLElement]>;
        unmounted: readonly number[];
      }>
    ) => void
  ) => () => void;
}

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
  readonly publish: (
    host: HTMLElement,
    next: PageLayoutSnapshot | null,
    nextIntro?: InternalLayoutIntrospector | null
  ) => void;
  readonly renderFootnotesRef: RefObject<
    ((props: PaginationRenderFootnotesProps) => ReactNode) | undefined
  >;
  readonly scrollWindowRef: RefObject<ScrollWindowMetrics>;
  readonly setScrollWindow: React.Dispatch<
    React.SetStateAction<ScrollWindowMetrics>
  >;
  readonly settings: PageSettings;
  readonly sliceStateRef: RefObject<PageSliceState | null>;
}

function createObservedBlockWindowTracker(
  editable: HTMLElement,
  scrollWindowRef: RefObject<ScrollWindowMetrics>,
  resizeObs: ReturnType<typeof createSharedPaginationResizeHandle> | null
) {
  const observed = new Set<HTMLElement>();
  let cachedEls: readonly HTMLElement[] = [];
  let cachedMedia = new Set<HTMLElement>();
  let lastKey = '';

  const applyWindow = (
    els: readonly HTMLElement[],
    media: ReadonlySet<HTMLElement>,
    state: PageSliceState | null,
    force: boolean
  ) => {
    if (!resizeObs) return;
    const count = els.length;
    let start = 0;
    let end = count - 1;
    let key = `all:${count}`;
    if (state && count > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2) {
      const startY = Math.max(0, scrollWindowRef.current.scrollTop);
      const endY = startY + Math.max(1, scrollWindowRef.current.viewportHeight);
      let lo = 0;
      let hi = count - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((state.blockTops[mid] ?? 0) + (state.heights[mid] ?? 0) < startY) {
          lo = mid + 1;
        } else hi = mid;
      }
      start = Math.max(0, lo - OBSERVED_VIEWPORT_BLOCK_OVERSCAN);
      lo = start;
      hi = count - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >>> 1;
        if ((state.blockTops[mid] ?? 0) <= endY) lo = mid;
        else hi = mid - 1;
      }
      end = Math.min(count - 1, lo + OBSERVED_VIEWPORT_BLOCK_OVERSCAN);
      key = `r:${start}:${end}`;
    }
    if (!force && key === lastKey) return;
    lastKey = key;
    const next = new Set<HTMLElement>(media);
    for (let i = start; i <= end; i += 1) if (els[i]) next.add(els[i]);
    for (const el of next) {
      if (!observed.has(el)) {
        resizeObs.track(el);
        observed.add(el);
      }
    }
    for (const el of Array.from(observed)) {
      if (!next.has(el)) {
        resizeObs.untrack(el);
        observed.delete(el);
      }
    }
  };

  return {
    clear: () => observed.clear(),
    refreshForScroll: (state: PageSliceState | null) => {
      if (state && cachedEls.length > 0) {
        applyWindow(cachedEls, cachedMedia, state, false);
      }
    },
    syncObservedBlocks: (
      els: readonly HTMLElement[],
      state: PageSliceState | null
    ) => {
      cachedEls = els;
      const media = new Set<HTMLElement>();
      const sel = 'img, iframe, video, details, table';
      if (
        els.length > OBSERVED_VIEWPORT_BLOCK_OVERSCAN * 2 &&
        editable.querySelector(sel)
      ) {
        for (const node of editable.querySelectorAll(sel)) {
          let cur: Element | null = node;
          while (cur && cur.parentElement !== editable) cur = cur.parentElement;
          if (
            cur instanceof HTMLElement &&
            !cur.hasAttribute('data-editor-root-chrome-ignore') &&
            !isVirtualSpacerElement(cur)
          ) {
            media.add(cur);
          }
        }
      }
      cachedMedia = media;
      applyWindow(els, media, state, true);
    },
  };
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
    publish,
    renderFootnotesRef,
    scrollWindowRef,
    setScrollWindow,
    settings,
    sliceStateRef,
  } = params;

  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const rootNode = editable.getRootNode();
  const styleRoot = supportsAdoptedStyleSheets(rootNode) ? rootNode : null;
  const releaseBaseSheet = styleRoot ? acquireBaseSheet(styleRoot) : null;
  const gapSheet = createInstanceGapSheet(styleRoot, doc);
  const rowGapManager = createTableRowGapManager(editable);
  const headerMirrorManager = createTableHeaderMirrorManager(editor, editable);
  let scroller: HTMLElement | null = findPaginationScrollContainer(editable);
  const probedLinesRef: RefObject<Map<string, CachedProbedBlock>> = {
    current: new Map(),
  };
  const tableMetaByKeyRef: RefObject<Map<string, MeasuredTableMeta>> = {
    current: new Map(),
  };
  let disposed = false;
  let docVersion = 0;
  let composingBlockKey: string | null = null;

  const activeRootOf = () => (editor ? mountedOf(editor)?.root : undefined);
  const resolveKeyAt = (index: number) => {
    if (!editor) return undefined;
    return topLevelBlocks(editor, activeRootOf())[index]?.key;
  };

  const fragmentPort = createFragmentPort({
    editor,
    getBlock: (index) => {
      if (!editor) return null;
      return topLevelBlocks(editor, activeRootOf())[index]?.node ?? null;
    },
    getBlockElement: (key) =>
      editable.querySelector<HTMLElement>(
        `[data-editor-node-key="${String(key)}"]`
      ),
    getDocVersion: () => docVersion,
    isBlockComposing: (key) =>
      composingBlockKey !== null && String(key) === composingBlockKey,
    resolveBlockKeyByIndex: resolveKeyAt,
    root: activeRootOf() ?? 'main',
  });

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
  let pendingPreserveAnchor = false;
  const pendingDirty = new Set<number>();

  const residualCorrector = createResidualCorrector(
    editable,
    win,
    metrics,
    gapSheet,
    fragmentPort,
    pagedId,
    scrollWindowRef,
    () => disposed
  );

  const schedulePass = (
    mode: 'full' | 'incremental',
    dirtyIndices: readonly number[] = [],
    preserveAnchor = false
  ) => {
    if (win?.matchMedia?.('print')?.matches) return;
    if (preserveAnchor) pendingPreserveAnchor = true;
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
      const nextPreserveAnchor = pendingPreserveAnchor;
      pendingMode = null;
      pendingPreserveAnchor = false;
      pendingDirty.clear();
      runLayoutPass(nextMode, nextDirty, nextPreserveAnchor);
    };
    if (typeof requestAnimationFrame === 'function') {
      pendingRafId = requestAnimationFrame(flush);
    } else flush();
  };

  const childResizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? createSharedPaginationResizeHandle((entries) => {
          if (disposed) return;
          const prev = sliceStateRef.current;
          if (!prev) {
            schedulePass('full');
            return;
          }
          const zoom = resolveZoom(editable);
          const changed: number[] = [];
          let full = false;
          const placements = prev.solverResult?.placements;
          for (const e of entries) {
            if (!(e.target instanceof HTMLElement) || !e.target.isConnected) {
              continue;
            }
            const key = getDirectBlockKey(e.target, -1);
            const idx = indexByKeyRef.current.get(key);
            if (idx === undefined || idx < 0 || idx >= prev.heights.length) {
              continue;
            }
            const nextH =
              e.borderBoxSize?.[0]?.blockSize ??
              e.target.getBoundingClientRect().height / zoom;
            const prevNatH = prev.heights[idx] ?? 0;
            const prevPl = placements?.[idx];
            const prevRenderedH =
              prevPl && prevPl.blockIndex === idx && prevPl.key === key
                ? prevPl.height
                : prevNatH;
            const breakH = fragmentPort.getTotalBreakHeight(key);
            const expectedBreakH =
              breakH > 0 ? prevNatH + breakH : prevRenderedH;
            const adjustedH = residualCorrector.getAdjustedHeight(key);
            if (
              Math.abs(nextH - prevNatH) > 0.5 &&
              Math.abs(nextH - prevRenderedH) > 1 &&
              Math.abs(nextH - expectedBreakH) > 1.5 &&
              (adjustedH === undefined || Math.abs(nextH - adjustedH) > 1.5)
            ) {
              changed.push(idx);
              if (
                !full &&
                (findOwnedTable(e.target) !== null ||
                  e.target.hasAttribute('data-widget-key'))
              ) {
                full = true;
              }
            }
          }
          if (changed.length > 0) {
            schedulePass(full ? 'full' : 'incremental', changed);
          }
        })
      : null;

  const blockWindowTracker = createObservedBlockWindowTracker(
    editable,
    scrollWindowRef,
    childResizeObserver
  );

  const settlement = createIdleSettlementController({
    batchBudgetMs: 4,
    flushLayoutSync: () => {
      if (!disposed) runLayoutPass('full', [], true);
    },
    getSnapshot: () => getHostLayoutSnapshot(editable),
    hasUnmeasuredBlocks: () => false,
    measureNextBatch: () => false,
    onSettledChange: () => {
      if (!disposed) schedulePass('full', [], true);
    },
  });
  const unregisterSettlement = registerPaginationSettlementHandle(
    editable,
    settlement
  );

  const passCtx: LayoutPassContext = {
    applyRootMetrics,
    blockMarginsRef,
    breakMarginSigRef,
    budgetRef,
    editable,
    editor,
    flowSnapshotRef,
    fragmentPort,
    gapSheet,
    hasChromeChildrenRef,
    hasTableRef,
    headerMirrorManager,
    indexByKeyRef,
    measuredHeightsRef,
    metrics,
    pagedId,
    pageGap,
    probedLinesRef,
    publish,
    renderFootnotesRef,
    rowGapManager,
    scheduleOrRunResidualCorrection: residualCorrector.scheduleOrRun,
    scheduleSettlement: settlement.schedule,
    scrollWindowRef,
    settings,
    sliceStateRef,
    syncBreakSignatures: (breaksByKey, resolveEl, resolvePrevEl) => {
      const sigMap = breakMarginSigRef.current;
      sigMap.clear();
      for (const [k, entry] of breaksByKey) {
        const el = resolveEl(k, entry.index);
        if (el) {
          sigMap.set(
            k,
            readBreakMarginSignature(el, resolvePrevEl(entry.index))
          );
        }
      }
    },
    syncObservedBlocks: blockWindowTracker.syncObservedBlocks,
    tableMetaByKeyRef,
    win,
  };

  const runLayoutPass = (
    mode: 'full' | 'incremental',
    dirtyIndices: readonly number[] = [],
    preserveAnchor = false,
    bypassWarmFastPath = false
  ) => {
    if (disposed || win?.matchMedia?.('print')?.matches) return;
    residualCorrector.cancel();
    const editableRect = editable.getBoundingClientRect();
    const zoom = resolveZoomFromRect(editable, editableRect);
    const prev = sliceStateRef.current;
    const activeFlow = resolveFlowSource(flowPropRef.current, editor);
    flowSnapshotRef.current = activeFlow;

    if (
      mode === 'incremental' &&
      prev &&
      !hasInlineFlowInsertions(activeFlow) &&
      ((!bypassWarmFastPath &&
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
        )) ||
        trySparseIncrementalLayoutPass(
          passCtx,
          editableRect,
          zoom,
          prev,
          dirtyIndices,
          preserveAnchor
        ))
    ) {
      return;
    }
    runUnifiedLayoutPass(
      passCtx,
      editableRect,
      zoom,
      prev,
      activeFlow,
      preserveAnchor
    );
  };

  const updateScrollWindow = () => {
    if (disposed) return;
    const next = readPaginationScrollMetrics(editable, scroller);
    scrollWindowRef.current = next;
    setScrollWindow((p) =>
      Math.abs(p.scrollTop - next.scrollTop) < 1 &&
      Math.abs(p.viewportHeight - next.viewportHeight) < 1
        ? p
        : next
    );
    const state = sliceStateRef.current;
    blockWindowTracker.refreshForScroll(state);
    residualCorrector.refreshForScroll(state);
    if (state && state.pages.length > 24) {
      const overscanY = Math.max(1, metrics.pageStride) * 4;
      const startY = Math.max(0, next.scrollTop - overscanY);
      const endY =
        Math.max(0, next.scrollTop) +
        Math.max(1, next.viewportHeight) +
        overscanY;
      const unprobed = new Set<number>();
      for (const [k, br] of state.breaksByKey) {
        if (probedLinesRef.current.has(k) || tableMetaByKeyRef.current.has(k)) {
          continue;
        }
        const h = state.heights[br.index] ?? 0;
        if (h <= 32) continue;
        const top = state.blockTops[br.index] ?? 0;
        if (top + h >= startY && top <= endY) unprobed.add(br.index);
      }
      for (const pl of state.solverResult?.placements ?? []) {
        if (
          !pl.lineBreaks.some((lb) => lb.synthetic) ||
          probedLinesRef.current.has(pl.key) ||
          tableMetaByKeyRef.current.has(pl.key)
        ) {
          continue;
        }
        if (pl.top + pl.height >= startY && pl.top <= endY) {
          unprobed.add(pl.blockIndex);
        }
      }
      if (unprobed.size > 0) {
        schedulePass('incremental', Array.from(unprobed), true);
      }
    }
  };

  const resizeTarget = scroller ?? editable;
  let lastResizeW: number | null = resizeTarget.clientWidth;
  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? createSharedPaginationResizeHandle(() => {
          if (disposed) return;
          const nextW = resizeTarget.clientWidth;
          if (lastResizeW === null || nextW === lastResizeW) {
            lastResizeW = nextW;
            return;
          }
          lastResizeW = nextW;
          probedLinesRef.current.clear();
          tableMetaByKeyRef.current.clear();
          measuredHeightsRef.current.clear();
          blockMarginsRef.current.clear();
          updateScrollWindow();
          schedulePass('full');
        })
      : null;
  resizeObserver?.track(resizeTarget);

  const onWindowResize = () => {
    updateScrollWindow();
    schedulePass('full');
  };
  let scrollTarget: EventTarget | null = null;
  const rebindScrollTarget = (nextScroller: HTMLElement | null) => {
    const nextTarget: EventTarget | null = nextScroller ?? win;
    if (nextTarget === scrollTarget && nextScroller === scroller) return;
    scrollTarget?.removeEventListener('scroll', updateScrollWindow);
    scroller = nextScroller;
    scrollTarget = nextTarget;
    scrollTarget?.addEventListener('scroll', updateScrollWindow, {
      passive: true,
    });
  };
  rebindScrollTarget(scroller);
  updateScrollWindow();
  win?.addEventListener('resize', onWindowResize, { passive: true });

  if (countTopLevelBlocks(editable) > 200) schedulePass('full');
  else runLayoutPass('full');

  const viewRoot = activeRootOf();
  let lastCommitBlockCount = editor
    ? topLevelBlocks(editor, viewRoot).length
    : countTopLevelBlocks(editable);

  const runSyncPrePaint = (
    mode: 'full' | 'incremental',
    dirty: readonly number[] = [],
    bypassWarmFastPath = false
  ) => {
    if (pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingRafId);
      pendingRafId = null;
      pendingMode = null;
      pendingPreserveAnchor = false;
      pendingDirty.clear();
    }
    runLayoutPass(mode, dirty, false, bypassWarmFastPath);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    settlement.notifyUserInput();
    if (
      e.defaultPrevented ||
      !editor ||
      (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey
    ) {
      return;
    }
    const selRange = rangeOf(editor.state.selection);
    if (!selRange) return;
    const range = readSelectionRangeSafe(win?.getSelection() ?? null);
    if (!range) return;
    const crossed = fragmentPort.crossVertical({
      editable,
      forward: e.key === 'ArrowDown',
      goalX: range.getBoundingClientRect().left,
      point: selRange.focus,
      root: activeRootOf() ?? 'main',
    });
    if (crossed) {
      // native-override: arrow vertical crossing over CSS exclusion gap routes caret cleanly to adjacent page line
      e.preventDefault();
      editor.update(
        (tx) =>
          select(
            tx,
            e.shiftKey ? { anchor: selRange.anchor, focus: crossed } : crossed
          ),
        { save: false }
      );
    }
  };

  const onCompStart = () => {
    settlement.notifyUserInput();
    const selRange = editor ? rangeOf(editor.state.selection) : null;
    const blk = editor && selRange ? blockOf(editor, selRange.focus) : null;
    composingBlockKey = blk ? String(blk.key) : null;
  };
  const onCompEnd = () => {
    composingBlockKey = null;
    if (disposed || !editable.isConnected) return;
    const deferred = fragmentPort.consumeDeferredKeys();
    const selRange = editor ? rangeOf(editor.state.selection) : null;
    const blk = editor && selRange ? blockOf(editor, selRange.focus) : null;
    const idx = blk ? indexByKeyRef.current.get(String(blk.key)) : undefined;
    const dirty =
      deferred.length > 0
        ? Array.from(
            new Set([
              ...(typeof idx === 'number' ? [idx] : []),
              ...deferred
                .map((k) => indexByKeyRef.current.get(k))
                .filter((i): i is number => typeof i === 'number'),
            ])
          )
        : typeof idx === 'number'
          ? [idx]
          : [];
    runSyncPrePaint(
      dirty.length > 0 ? 'incremental' : 'full',
      dirty,
      deferred.length > 0
    );
  };
  const onUserInput = () => settlement.notifyUserInput();
  const onBeforePrint = () => {
    if (!disposed) runLayoutPass('full');
  };

  editable.addEventListener('keydown', onKeyDown);
  editable.addEventListener('beforeinput', onUserInput, { passive: true });
  editable.addEventListener('compositionstart', onCompStart);
  editable.addEventListener('compositionend', onCompEnd);
  win?.addEventListener('beforeprint', onBeforePrint);

  const unsubscribeCommit = editor?.subscribe((commit) => {
    if (disposed || !hasEdits(commit)) return;
    docVersion += 1;
    fragmentPort.mapCommit(commit);
    settlement.notifyUserInput();
    const activeRoot = activeRootOf();
    const nextCount = topLevelBlocks(editor, activeRoot).length;
    const lengthChanged = nextCount !== lastCommitBlockCount;
    lastCommitBlockCount = nextCount;

    const useSync = editable.isConnected;
    const dirty = lengthChanged
      ? null
      : extractDirtyTopLevelIndicesFromCommit(commit, activeRoot ?? 'main');
    const touchesAsyncWidget =
      lengthChanged ||
      !dirty ||
      dirty.length === 0 ||
      dirty.some((idx) => {
        const ch = getTopLevelBlockAt(editable, idx);
        return (
          ch instanceof HTMLElement &&
          (ch.hasAttribute('data-widget-key') || findOwnedTable(ch) !== null)
        );
      });
    if (useSync) {
      if (lengthChanged || !dirty || dirty.length === 0) {
        runSyncPrePaint('full');
      } else runSyncPrePaint('incremental', dirty);
      if (touchesAsyncWidget) schedulePass('full');
    } else if (lengthChanged || !dirty || dirty.length === 0) {
      schedulePass('full');
    } else {
      schedulePass('incremental', dirty);
    }
  });

  settlement.schedule();

  return () => {
    disposed = true;
    if (pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingRafId);
    }
    residualCorrector.cancel();
    unregisterSettlement();
    settlement.dispose();
    fragmentPort.destroy();
    sliceStateRef.current = null;
    probedLinesRef.current.clear();
    tableMetaByKeyRef.current.clear();
    measuredHeightsRef.current.clear();
    blockMarginsRef.current.clear();
    editable.removeEventListener('keydown', onKeyDown);
    editable.removeEventListener('beforeinput', onUserInput);
    editable.removeEventListener('compositionstart', onCompStart);
    editable.removeEventListener('compositionend', onCompEnd);
    win?.removeEventListener('beforeprint', onBeforePrint);
    unsubscribeCommit?.();
    resizeObserver?.disconnect();
    childResizeObserver?.disconnect();
    blockWindowTracker.clear();
    scrollTarget?.removeEventListener('scroll', updateScrollWindow);
    win?.removeEventListener('resize', onWindowResize);
    gapSheet.detach();
    rowGapManager.dispose();
    headerMirrorManager.clearAll();
    releaseBaseSheet?.();
  };
}
