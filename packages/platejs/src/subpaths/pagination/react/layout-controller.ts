import type React from 'react';
import type { ReactNode, RefObject } from 'react';

import type { Editor } from '../../../core';
import { blockAt, blockCount, nodeKey, selectionSet } from '../../../core';
import {
  getToroidalPlacerHost,
  subscribeToroidalPlacerHost,
  type ToroidalPlacerHost,
} from '../../../dom/fragments';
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
import {
  createSharedPaginationResizeHandle,
  findOwnedTable,
  findPaginationScrollContainer,
  getDirectBlockKey,
  isVirtualSpacerElement,
  readBreakMarginSignature,
  readPaginationScrollMetrics,
  resolveZoom,
  resolveZoomFromRect,
} from './dom-helpers';
import { createFragmentPort, type FragmentPortRuntime } from './fragment-port';
import {
  type CachedProbedBlock,
  type LayoutPassContext,
  runUnifiedLayoutPass,
  trySparseIncrementalLayoutPass,
  tryWarmSingleBlockFastPath,
  tryWarmVirtualizedBlockFastPath,
} from './layout-passes';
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
  type MeasuredTableMeta,
  type NormalizedFlowSnapshot,
  OBSERVED_VIEWPORT_BLOCK_OVERSCAN,
  type PageBreakEntry,
  type PageSliceState,
  type PaginationRenderFootnotesProps,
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

const RESIDUAL_WINDOW_BREAK_THRESHOLD = 32;
const RESIDUAL_VIEWPORT_PAGE_OVERSCAN = 6;

type ResidualAnchor =
  | Readonly<{
      entry: PageBreakEntry;
      id: string;
      index: number;
      key: string;
      kind: 'break';
    }>
  | Readonly<{
      expectedHeight: number;
      id: string;
      index: number;
      key: string;
      kind: 'split';
    }>;

function selectUnverifiedAnchors(
  ordered: readonly ResidualAnchor[],
  state: PageSliceState,
  winMetrics: ScrollWindowMetrics,
  metrics: ResolvedPageMetrics,
  verified: ReadonlySet<string>
): ResidualAnchor[] {
  if (ordered.length === 0) return [];
  if (ordered.length <= RESIDUAL_WINDOW_BREAK_THRESHOLD) {
    return ordered.filter((a) => !verified.has(a.id));
  }
  const overscan =
    RESIDUAL_VIEWPORT_PAGE_OVERSCAN * Math.max(1, metrics.pageStride);
  const startY = Math.max(0, winMetrics.scrollTop - overscan);
  const endY =
    Math.max(0, winMetrics.scrollTop) +
    Math.max(1, winMetrics.viewportHeight) +
    overscan;
  let lo = 0;
  let hi = ordered.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((state.blockTops[ordered[mid].index] ?? 0) < startY) lo = mid + 1;
    else hi = mid;
  }
  const out: ResidualAnchor[] = [];
  for (let i = lo; i < ordered.length; i += 1) {
    const a = ordered[i];
    if ((state.blockTops[a.index] ?? 0) > endY && out.length > 0) break;
    if (!verified.has(a.id)) out.push(a);
  }
  return out;
}

function createResidualCorrector(
  editable: HTMLElement,
  win: Window | null,
  metrics: ResolvedPageMetrics,
  gapSheet: InstanceGapSheet,
  fragmentPort: FragmentPortRuntime,
  pagedId: string,
  scrollWindowRef: RefObject<ScrollWindowMetrics>,
  isDisposed: () => boolean
) {
  let rafId: number | null = null;
  let trackedState: PageSliceState | null = null;
  let ordered: ResidualAnchor[] = [];
  let cachedResolve:
    | ((key: string, index: number) => HTMLElement | undefined)
    | null = null;
  const verified = new Set<string>();

  const cancel = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const syncState = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined
  ) => {
    cachedResolve = resolveEl;
    if (trackedState === state) return;
    trackedState = state;
    verified.clear();
    const list: ResidualAnchor[] = [];
    for (const entry of state.breaksByKey.values()) {
      list.push({
        entry,
        id: `b:${entry.key}`,
        index: entry.index,
        key: entry.key,
        kind: 'break',
      });
    }
    for (const pl of state.solverResult?.placements ?? []) {
      if (pl.lineBreaks.length > 0) {
        list.push({
          expectedHeight: pl.height,
          id: `s:${pl.key}`,
          index: pl.blockIndex,
          key: pl.key,
          kind: 'split',
        });
      }
    }
    list.sort(
      (a, b) =>
        a.index - b.index ||
        (a.kind === 'break' ? -1 : b.kind === 'break' ? 1 : 0)
    );
    ordered = list;
  };

  const runNow = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined
  ) => {
    if (isDisposed() || win?.matchMedia?.('print')?.matches) return;
    syncState(state, resolveEl);
    const targets = selectUnverifiedAnchors(
      ordered,
      state,
      scrollWindowRef.current,
      metrics,
      verified
    );
    if (targets.length === 0) return;

    let lastModifiedIdx = -1;
    for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
      const hostRect = editable.getBoundingClientRect();
      const zoom = resolveZoomFromRect(editable, hostRect);
      const measured = new Map<
        number,
        Readonly<{ height: number; top: number }>
      >();
      for (const a of targets) {
        if (measured.has(a.index)) continue;
        const el = resolveEl(a.key, a.index);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        measured.set(a.index, {
          height: r.height / zoom,
          top: (r.top - hostRect.top) / zoom,
        });
      }
      let maxResidual = 0;
      let cumShift = 0;
      const breakUpdates: Array<{
        entry: PageBreakEntry;
        nextApplied: number;
        nextExtraPush: number;
      }> = [];
      const splitUpdates: Array<{ delta: number; key: string }> = [];

      for (const a of targets) {
        const m = measured.get(a.index);
        const targetTop = state.blockTops[a.index];
        if (!m || targetTop === undefined) continue;
        if (a.kind === 'break') {
          const entry = state.breaksByKey.get(a.key) ?? a.entry;
          const delta = targetTop - (m.top + cumShift);
          if (
            Math.abs(delta) > 0.5 &&
            Math.abs(delta) <= metrics.pageStride * 2
          ) {
            const nextApplied = Math.max(0, entry.appliedMarginTop + delta);
            const applied = nextApplied - entry.appliedMarginTop;
            if (Math.abs(applied) > 0.25) {
              maxResidual = Math.max(maxResidual, Math.abs(delta));
              cumShift += applied;
              lastModifiedIdx = Math.max(lastModifiedIdx, a.index);
              breakUpdates.push({
                entry,
                nextApplied,
                nextExtraPush: entry.extraPush + applied,
              });
            }
          }
        } else {
          const delta =
            targetTop + a.expectedHeight - (m.top + cumShift + m.height);
          if (
            Math.abs(delta) > 0.5 &&
            Math.abs(delta) <= metrics.pageStride * 2
          ) {
            maxResidual = Math.max(maxResidual, Math.abs(delta));
            cumShift += delta;
            lastModifiedIdx = Math.max(lastModifiedIdx, a.index);
            splitUpdates.push({ delta, key: a.key });
          }
        }
      }
      if (breakUpdates.length === 0 && splitUpdates.length === 0) break;
      if (breakUpdates.length > 0) {
        gapSheet.updateBreakMargins(
          pagedId,
          breakUpdates.map((u) => ({
            key: u.entry.key,
            marginTopPx: u.nextApplied,
          }))
        );
        for (const u of breakUpdates) {
          state.breaksByKey.set(u.entry.key, {
            ...u.entry,
            appliedMarginTop: u.nextApplied,
            extraPush: u.nextExtraPush,
          });
        }
      }
      for (const su of splitUpdates) {
        fragmentPort.adjustExclusionResume(su.key, su.delta);
      }
      if (maxResidual <= 0.5) break;
    }

    if (lastModifiedIdx >= 0 && verified.size > 0) {
      for (const a of ordered) {
        if (a.index > lastModifiedIdx) verified.delete(a.id);
      }
    }
    for (const a of targets) verified.add(a.id);
  };

  const queueRun = (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined
  ) => {
    if (typeof requestAnimationFrame === 'function') {
      cancel();
      rafId = requestAnimationFrame(() => {
        rafId = null;
        runNow(state, resolveEl);
      });
    } else runNow(state, resolveEl);
  };

  return {
    cancel,
    refreshForScroll: (state: PageSliceState | null) => {
      if (
        !state ||
        trackedState !== state ||
        !cachedResolve ||
        ordered.length <= RESIDUAL_WINDOW_BREAK_THRESHOLD ||
        verified.size >= ordered.length ||
        rafId !== null
      ) {
        return;
      }
      if (
        selectUnverifiedAnchors(
          ordered,
          state,
          scrollWindowRef.current,
          metrics,
          verified
        ).length > 0
      ) {
        queueRun(state, cachedResolve);
      }
    },
    scheduleOrRun: (
      state: PageSliceState,
      resolveEl: (key: string, index: number) => HTMLElement | undefined,
      deferForTable: boolean
    ) => {
      syncState(state, resolveEl);
      if (deferForTable || ordered.length > RESIDUAL_WINDOW_BREAK_THRESHOLD) {
        if (typeof requestAnimationFrame === 'function' || !deferForTable) {
          queueRun(state, resolveEl);
        }
      } else runNow(state, resolveEl);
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
  let scroller: HTMLElement | null =
    getToroidalPlacerHost(editable)?.getScrollContainer?.() ??
    findPaginationScrollContainer(editable);
  const probedLinesRef: RefObject<Map<string, CachedProbedBlock>> = {
    current: new Map(),
  };
  const tableMetaByKeyRef: RefObject<Map<string, MeasuredTableMeta>> = {
    current: new Map(),
  };
  let disposed = false;
  let docVersion = 0;
  let composingBlockKey: string | null = null;

  const resolveKeyAt = (index: number) => {
    if (!editor) return undefined;
    const r = editor.state.root ?? 'main';
    return nodeKey(editor, [index], r === 'main' ? undefined : r) ?? undefined;
  };

  const fragmentPort = createFragmentPort({
    getBlock: (index) => {
      if (!editor) return null;
      const r = editor.state.root ?? 'main';
      return blockAt(editor, index, r === 'main' ? undefined : r) ?? null;
    },
    getBlockElement: (key) =>
      editable.querySelector<HTMLElement>(
        `[data-editor-node-key="${String(key)}"]`
      ),
    getDocVersion: () => docVersion,
    isBlockComposing: (key) =>
      composingBlockKey !== null && String(key) === composingBlockKey,
    resolveBlockKeyByIndex: resolveKeyAt,
    root: editor?.state.root ?? 'main',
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
            if (
              Math.abs(nextH - prevNatH) > 0.5 &&
              Math.abs(nextH - prevRenderedH) > 1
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
    hasUnmeasuredBlocks: () =>
      getToroidalPlacerHost(editable)?.hasUnmeasuredBlocks() ?? false,
    measureNextBatch: (budget) => {
      const host = getToroidalPlacerHost(editable);
      if (!host) return false;
      const more = host.measureNextBatch(budget);
      const changed = host.consumeChangedIndices?.() ?? [];
      if (!disposed && changed.length > 0) {
        schedulePass('incremental', changed, true);
      }
      return more;
    },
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
    const toroidalHost = editor ? getToroidalPlacerHost(editable) : null;
    const isVirtualized = Boolean(
      toroidalHost && !toroidalHost.isPrinting?.() && editor
    );

    if (
      mode === 'incremental' &&
      prev &&
      !hasInlineFlowInsertions(activeFlow) &&
      ((!bypassWarmFastPath &&
        (isVirtualized
          ? tryWarmVirtualizedBlockFastPath(
              editable,
              editor,
              fragmentPort,
              dirtyIndices,
              prev,
              zoom
            )
          : tryWarmSingleBlockFastPath(
              editable,
              editableRect,
              metrics,
              breakMarginSigRef.current,
              fragmentPort,
              hasChromeChildrenRef.current,
              dirtyIndices,
              prev,
              zoom
            ))) ||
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

  let unsubSlotsChanged: (() => void) | null = null;
  const bindToroidalHost = (host: ToroidalPlacerHost | null) => {
    unsubSlotsChanged?.();
    unsubSlotsChanged = null;
    if (!host) {
      rebindScrollTarget(findPaginationScrollContainer(editable));
      return;
    }
    rebindScrollTarget(
      host.getScrollContainer?.() ?? findPaginationScrollContainer(editable)
    );
    unsubSlotsChanged =
      host.subscribeSlotsChanged?.((change) => {
        if (disposed) return;
        const state = sliceStateRef.current;
        if (!state) {
          if (change.mounted.length > 0) {
            schedulePass(
              'incremental',
              change.mounted.map(([idx]) => idx),
              true
            );
          }
          return;
        }
        for (const idx of change.unmounted) {
          const k = state.keys[idx];
          if (k !== undefined) fragmentPort.releaseBlock(k);
        }
        const needsWork: number[] = [];
        const placements = state.solverResult?.placements;
        for (const [idx, el] of change.mounted) {
          const k = state.keys[idx];
          const reprojected =
            k !== undefined ? fragmentPort.reprojectSlot(k, el) : false;
          const pl = placements?.[idx];
          const hasUnsolvedSplit = Boolean(
            pl &&
            pl.lineBreaks.length > 0 &&
            (!reprojected || pl.lineBreaks.some((lb) => lb.synthetic))
          );
          if (
            !host.isBlockMeasured(idx) ||
            hasUnsolvedSplit ||
            (k !== undefined && tableMetaByKeyRef.current.has(k)) ||
            findOwnedTable(el) !== null
          ) {
            needsWork.push(idx);
          }
        }
        if (needsWork.length > 0) {
          schedulePass('incremental', needsWork, true);
        }
      }) ?? null;
  };
  bindToroidalHost(getToroidalPlacerHost(editable));
  const unsubToroidalHost = subscribeToroidalPlacerHost(editable, (host) => {
    if (disposed) return;
    bindToroidalHost(host);
    schedulePass('full');
    if (host) settlement.schedule();
  });

  if (editable.children.length > 200) schedulePass('full');
  else runLayoutPass('full');

  const viewRoot = editor?.state.root ?? 'main';
  let lastCommitBlockCount = editor
    ? blockCount(editor, viewRoot)
    : editable.children.length;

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
    const sel = editor.state.selection;
    if (!sel || sel.kind !== 'text') return;
    const range = readDOMSelectionRange(win?.getSelection() ?? null, 0);
    if (!range) return;
    const crossed = fragmentPort.crossVertical({
      editable,
      forward: e.key === 'ArrowDown',
      goalX: range.getBoundingClientRect().left,
      point: sel.focus,
      root: editor.state.root ?? 'main',
    });
    if (crossed) {
      // native-override: arrow vertical crossing over CSS exclusion gap routes caret cleanly to adjacent page line
      e.preventDefault();
      editor.tx((tx) =>
        selectionSet(tx, {
          anchor: e.shiftKey ? sel.anchor : crossed,
          focus: crossed,
          kind: 'text',
        })
      );
    }
  };

  const onCompStart = () => {
    settlement.notifyUserInput();
    const sel = editor?.state.selection;
    const idx = sel?.kind === 'text' ? sel.focus.path[0] : undefined;
    const k = typeof idx === 'number' ? resolveKeyAt(idx) : undefined;
    composingBlockKey = k !== undefined ? String(k) : null;
  };
  const onCompEnd = () => {
    composingBlockKey = null;
    if (disposed || !editable.isConnected) return;
    const deferred = fragmentPort.consumeDeferredKeys();
    const sel = editor?.state.selection;
    const idx = sel?.kind === 'text' ? sel.focus.path[0] : undefined;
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
    const host = getToroidalPlacerHost(editable);
    if (host?.hasUnmeasuredBlocks()) host.measureNextBatch(500);
    if (!disposed) runLayoutPass('full');
  };

  editable.addEventListener('keydown', onKeyDown);
  editable.addEventListener('beforeinput', onUserInput, { passive: true });
  editable.addEventListener('compositionstart', onCompStart);
  editable.addEventListener('compositionend', onCompEnd);
  win?.addEventListener('beforeprint', onBeforePrint);

  const unsubscribeCommit = editor?.subscribe((commit) => {
    if (disposed || !commit.docChanged) return;
    docVersion += 1;
    fragmentPort.mapCommit(commit);
    settlement.notifyUserInput();
    const activeRoot = editor.state.root ?? 'main';
    const nextCount = blockCount(editor, activeRoot);
    const lengthChanged = nextCount !== lastCommitBlockCount;
    lastCommitBlockCount = nextCount;

    const activeHost = getToroidalPlacerHost(editable);
    const useSync =
      editable.isConnected && !(activeHost && !activeHost.isPrinting?.());
    const dirty = lengthChanged
      ? null
      : extractDirtyTopLevelIndicesFromCommit(commit, activeRoot);
    const touchesAsyncWidget =
      lengthChanged ||
      !dirty ||
      dirty.length === 0 ||
      dirty.some((idx) => {
        const ch = editable.children[idx];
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
    const host = getToroidalPlacerHost(editable);
    host?.setBreakHeightResolver?.(null);
    host?.setPlacer(null);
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
    unsubSlotsChanged?.();
    unsubToroidalHost();
    releaseBaseSheet?.();
  };
}
