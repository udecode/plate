import type { ReactNode, RefObject } from 'react';

import type { Editor } from '../../../core';
import { blockAt, blockCount, nodeKey } from '../../../core';
import { getToroidalPlacerHost } from '../../../dom/fragments';
import type {
  PageInsertionBudget,
  PageLayoutSnapshot,
  PageSettings,
  ResolvedPageMetrics,
} from '../../../pagination';
import { estimateBlockHeight } from '../../../pagination/estimate';
import {
  buildSnapshotFromSliceState,
  computeNativePageBreaks,
  solveMeasuredTableBreaks,
} from '../../../pagination/page-breaks';
import {
  buildInitialPageLayoutSnapshot,
  totalPagesHeight,
} from '../../../pagination/page-geometry';
import { type FlowSolverBlock, solvePages } from '../../../pagination/solver';
import type { VirtualizedPaginationChildConfig } from '../../../react/pagination-bridge';
import {
  collectDirectBlocks,
  findPaginationScrollContainer,
  readBlockFlowHints,
  readPaginationScrollMetrics,
  syncPagedViewportSpacers,
} from './dom-helpers';
import type { FragmentPortRuntime } from './fragment-port';
import { createSliceStateBlockPlacer, createSolverBlockPlacer } from './placer';
import type { InstanceGapSheet } from './stylesheets';
import { measureTableMeta } from './table-breaks';
import type { TableHeaderMirrorManager, TableRowGapManager } from './table-dom';
import type {
  BlockMargins,
  DesiredTableMirrors,
  FlowBlockItem,
  InternalLayoutIntrospector,
  MeasuredTableMeta,
  NormalizedFlowSnapshot,
  PageBreakEntry,
  PageSliceState,
  PaginationRenderFootnotesProps,
  PendingPagedScrollTo,
  RowBreakStore,
  ScrollWindowMetrics,
} from './types';

export interface LayoutPassContext {
  readonly applyRootMetrics: (totalHeight: number) => void;
  readonly blockMarginsRef: RefObject<Map<string, BlockMargins>>;
  readonly breakMarginSigRef: RefObject<Map<string, string>>;
  readonly budgetRef: RefObject<PageInsertionBudget | undefined>;
  readonly commitScrollWindow: (next: ScrollWindowMetrics) => void;
  readonly editable: HTMLElement;
  readonly editor: Editor | null;
  readonly flowSnapshotRef: RefObject<NormalizedFlowSnapshot | null>;
  readonly fragmentPort: FragmentPortRuntime;
  readonly gapSheet: InstanceGapSheet;
  readonly getDocVersion: () => number;
  readonly hasChromeChildrenRef: RefObject<boolean>;
  readonly hasTableRef: RefObject<boolean>;
  readonly headerMirrorManager: TableHeaderMirrorManager;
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
  readonly rowGapManager: TableRowGapManager;
  readonly scheduleOrRunResidualCorrection: (
    state: PageSliceState,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    deferForTableBreaks: boolean
  ) => void;
  readonly scheduleSettlement: () => void;
  readonly scroller: HTMLElement | null;
  readonly settings: PageSettings;
  readonly sliceStateRef: RefObject<PageSliceState | null>;
  readonly syncBreakSignatures: (
    breaksByKey: ReadonlyMap<string, PageBreakEntry>,
    resolveEl: (key: string, index: number) => HTMLElement | undefined,
    resolvePrevEl: (index: number) => HTMLElement | undefined
  ) => void;
  readonly syncObservedBlocks: (
    elements: readonly HTMLElement[],
    state: PageSliceState | null
  ) => void;
  readonly syncPagedPlanSnapshot: (forceBump?: boolean) => void;
  readonly virtualConvergenceRef: RefObject<number>;
  readonly win: Window | null;
}

export function publishEmptyLayoutState(
  ctx: LayoutPassContext,
  activeFlow: NormalizedFlowSnapshot | null,
  syncSpacers: boolean
): void {
  const {
    applyRootMetrics,
    blockMarginsRef,
    editable,
    gapSheet,
    hasTableRef,
    headerMirrorManager,
    metrics,
    pagedId,
    pageGap,
    publish,
    rowBreakStore,
    rowGapManager,
    settings,
    sliceStateRef,
  } = ctx;

  sliceStateRef.current = null;
  hasTableRef.current = false;
  rowBreakStore.clearAll();
  rowGapManager.clearAll();
  headerMirrorManager.clearAll();
  gapSheet.syncBreaks(pagedId, new Map(), () => undefined, new Map());
  if (syncSpacers) {
    syncPagedViewportSpacers(
      editable,
      {
        blockEndPages: [],
        blockPages: [],
        blockTops: [],
        breaksByKey: new Map(),
        collapsedMargins: [],
        flowFlags: [],
        heights: [],
        keys: [],
        pages: [],
        placedInsertionPages: new Map(),
        trailingPaddings: [],
      },
      metrics,
      blockMarginsRef.current,
      new Map(),
      new Set(),
      0
    );
  }
  applyRootMetrics(metrics.pageHeight);
  const emptySnap = buildInitialPageLayoutSnapshot(1, settings, pageGap);
  const emptyState: PageSliceState = {
    blockEndPages: [],
    blockPages: [],
    blockTops: [],
    breaksByKey: new Map(),
    collapsedMargins: [],
    flowFlags: [],
    heights: [],
    keys: [],
    pages: emptySnap.pages.slice(),
    placedInsertionPages: new Map(),
    trailingPaddings: [],
  };
  const { introspector: emptyIntro, snapshot: snap } =
    buildSnapshotFromSliceState(emptyState, settings, metrics, activeFlow);
  publish(editable, snap, emptyIntro);
}

function advancePendingPagedScrollTo(
  ctx: LayoutPassContext,
  activeVirtualizedChild: VirtualizedPaginationChildConfig,
  nextState: PageSliceState,
  mountedByIndex: ReadonlyMap<number, HTMLElement>,
  editableRect: DOMRect,
  zoom: number,
  heightChangedSignificantly: boolean
): void {
  const {
    commitScrollWindow,
    editable,
    measuredHeightsRef,
    metrics,
    pendingScrollToRef,
    scroller,
    syncPagedPlanSnapshot,
    virtualConvergenceRef,
  } = ctx;
  const measuredHeights = measuredHeightsRef.current;
  const pending = pendingScrollToRef.current;
  if (pending) {
    const targetEl = mountedByIndex.get(pending.index);
    const activeScroller = scroller ?? findPaginationScrollContainer(editable);
    if (targetEl && activeScroller) {
      const scrollerRect = activeScroller.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const visTop =
        scrollerRect.top + activeScroller.clientTop + pending.scrollMarginTop;
      const visBot =
        scrollerRect.top +
        activeScroller.clientTop +
        activeScroller.clientHeight;
      let delta = 0;
      if (pending.align === 'center') {
        const targetCenter = targetRect.top + targetRect.height / 2;
        const visCenter = visTop + Math.max(0, visBot - visTop) / 2;
        if (
          targetRect.top < visTop ||
          targetRect.bottom > visBot ||
          Math.abs(targetCenter - visCenter) > 24
        ) {
          delta = targetCenter - visCenter;
        }
      } else if (pending.align === 'start') {
        delta = targetRect.top - visTop - 12;
      } else if (pending.align === 'end') {
        delta = targetRect.bottom - visBot + 12;
      } else if (targetRect.top < visTop) {
        delta = targetRect.top - visTop - 12;
      } else if (targetRect.bottom > visBot) {
        delta = targetRect.bottom - visBot + 12;
      }
      if (Math.abs(delta) > 2 && pending.attemptsRemaining > 0) {
        pending.attemptsRemaining -= 1;
        activeScroller.scrollTop = Math.max(
          0,
          activeScroller.scrollTop + delta
        );
        const nextWin = readPaginationScrollMetrics(editable, activeScroller);
        commitScrollWindow(nextWin);
        syncPagedPlanSnapshot(true);
      } else if (
        measuredHeights.has(pending.key) ||
        pending.attemptsRemaining <= 0
      ) {
        pendingScrollToRef.current = null;
        syncPagedPlanSnapshot();
      }
    } else if (pending.attemptsRemaining > 0) {
      pending.attemptsRemaining -= 1;
      const targetTop =
        nextState.blockTops[pending.index] ??
        metrics.margins.top +
          pending.index * activeVirtualizedChild.estimatedBlockSize;
      const targetHeight =
        nextState.heights[pending.index] ??
        activeVirtualizedChild.estimatedBlockSize;
      if (activeScroller) {
        const vh = activeScroller.clientHeight || 520;
        const scrollerRect = activeScroller.getBoundingClientRect();
        const hostOffsetInScroller =
          activeScroller.scrollTop + (editableRect.top - scrollerRect.top);
        const targetOffsetInScroller = hostOffsetInScroller + targetTop * zoom;
        const desired = Math.max(
          0,
          Math.round(
            targetOffsetInScroller -
              Math.max(
                pending.scrollMarginTop + 16,
                (vh - targetHeight * zoom) / 2
              )
          )
        );
        if (Math.abs(activeScroller.scrollTop - desired) > 2) {
          activeScroller.scrollTop = desired;
        }
        const nextWin = readPaginationScrollMetrics(editable, activeScroller);
        commitScrollWindow(nextWin);
      }
      syncPagedPlanSnapshot(true);
    } else {
      pendingScrollToRef.current = null;
      syncPagedPlanSnapshot();
    }
  } else if (heightChangedSignificantly && virtualConvergenceRef.current < 4) {
    virtualConvergenceRef.current += 1;
    syncPagedPlanSnapshot(true);
  } else {
    virtualConvergenceRef.current = 0;
  }
}

export function runVirtualizedLayoutPass(
  ctx: LayoutPassContext,
  activeVirtualizedChild: VirtualizedPaginationChildConfig,
  editor: Editor,
  editableRect: DOMRect,
  zoom: number,
  prev: PageSliceState | null,
  activeFlow: NormalizedFlowSnapshot | null,
  resolveDirectBlockGap: (
    breakMarginSig: ReadonlyMap<string, string>,
    key: string,
    el: HTMLElement | null | undefined,
    prevEl: HTMLElement | null | undefined,
    rawGap: number,
    prevState: PageSliceState | null
  ) => Readonly<{
    collapsedMarginTop: number;
    existingBreak: PageBreakEntry | undefined;
    marginChanged: boolean;
  }>
): void {
  const {
    applyRootMetrics,
    blockMarginsRef,
    breakMarginSigRef,
    budgetRef,
    editable,
    gapSheet,
    hasChromeChildrenRef,
    headerMirrorManager,
    indexByKeyRef,
    measuredHeightsRef,
    metrics,
    pagedId,
    publish,
    rowBreakStore,
    rowGapManager,
    settings,
    sliceStateRef,
    syncBreakSignatures,
    syncObservedBlocks,
    syncPagedPlanSnapshot,
    win,
  } = ctx;

  const activeRoot = editable.getAttribute('data-editor-root') || 'main';
  const normRoot = activeRoot === 'main' ? undefined : activeRoot;
  const totalCount = blockCount(editor, normRoot);

  if (totalCount === 0) {
    getToroidalPlacerHost(editable)?.setPlacer(null);
    publishEmptyLayoutState(ctx, activeFlow, true);
    return;
  }

  const allKeys = new Array<string>(totalCount);
  const keyToModelIndex = new Map<string, number>();
  for (let i = 0; i < totalCount; i += 1) {
    const rawKey = nodeKey(editor, [i], normRoot);
    const keyStr =
      rawKey !== null && rawKey !== undefined ? String(rawKey) : String(i);
    allKeys[i] = keyStr;
    keyToModelIndex.set(keyStr, i);
  }

  const { elements } = collectDirectBlocks(editable);
  hasChromeChildrenRef.current = elements.length !== editable.children.length;

  const mountedByIndex = new Map<number, HTMLElement>();
  const mountedIndexSet = new Set<number>();
  const blockByKey = new Map<string, HTMLElement>();
  const nextIndexMap = indexByKeyRef.current;
  nextIndexMap.clear();
  for (let i = 0; i < totalCount; i += 1) {
    const key = allKeys[i];
    if (key) nextIndexMap.set(key, i);
  }

  let heightChangedSignificantly = false;
  const measuredHeights = measuredHeightsRef.current;
  const blockMargins = blockMarginsRef.current;
  const mountedRects = new Map<number, DOMRect>();

  for (const el of elements) {
    const keyAttr =
      el.getAttribute('data-editor-node-key') ??
      el.getAttribute('data-widget-key');
    const blockIdx = (el as { readonly __edBlockIdx?: number }).__edBlockIdx;
    let modelIdx = keyAttr !== null ? (keyToModelIndex.get(keyAttr) ?? -1) : -1;
    if (modelIdx < 0 || modelIdx >= totalCount) {
      modelIdx =
        typeof blockIdx === 'number' &&
        Number.isInteger(blockIdx) &&
        blockIdx >= 0 &&
        blockIdx < totalCount
          ? blockIdx
          : -1;
    }
    if (modelIdx < 0 || modelIdx >= totalCount) {
      const idxAttr = el.getAttribute('data-index');
      modelIdx = idxAttr !== null ? Number.parseInt(idxAttr, 10) : -1;
    }
    if (!Number.isInteger(modelIdx) || modelIdx < 0 || modelIdx >= totalCount) {
      continue;
    }
    const key = allKeys[modelIdx];
    if (!key) continue;

    mountedByIndex.set(modelIdx, el);
    mountedIndexSet.add(modelIdx);
    blockByKey.set(key, el);

    const rect = el.getBoundingClientRect();
    mountedRects.set(modelIdx, rect);
    const h = rect.height / zoom;
    if (h > 0) {
      const prevH =
        measuredHeights.get(key) ?? activeVirtualizedChild.estimatedBlockSize;
      if (Math.abs(h - prevH) > 1) {
        heightChangedSignificantly = true;
      }
      measuredHeights.set(key, h);
    }
    if (win?.getComputedStyle) {
      const cs = win.getComputedStyle(el);
      const mt = el.hasAttribute('data-editor-page-gap')
        ? (blockMargins.get(key)?.marginTop ?? 0)
        : Number.parseFloat(cs.marginTop) || 0;
      const mb = Number.parseFloat(cs.marginBottom) || 0;
      blockMargins.set(key, { marginBottom: mb, marginTop: mt });
    }
  }

  const items = new Array<FlowBlockItem>(totalCount);
  const toroidalHost = getToroidalPlacerHost(editable);
  const tableMetaByIndex = new Map<number, MeasuredTableMeta>();
  const estCtx = { contentWidthPx: metrics.contentWidth };

  for (let i = 0; i < totalCount; i += 1) {
    const key = allKeys[i] ?? String(i);
    const el = mountedByIndex.get(i);
    const rect = mountedRects.get(i);
    let height = measuredHeights.get(key);
    if (el && rect) {
      const tableMeta = measureTableMeta(el, rect, zoom);
      if (tableMeta) {
        tableMetaByIndex.set(i, tableMeta);
        height = tableMeta.naturalHeight;
        measuredHeights.set(key, height);
      }
    }
    if (height === undefined) {
      if (toroidalHost?.isBlockMeasured(i)) {
        height = toroidalHost.getNaturalHeight(i);
        measuredHeights.set(key, height);
      } else {
        const blockNode = blockAt(editor, i, normRoot);
        height = blockNode
          ? estimateBlockHeight(blockNode, estCtx)
          : activeVirtualizedChild.estimatedBlockSize;
      }
    }
    let collapsedMarginTop = 0;

    if (i === 0) {
      if (rect) {
        collapsedMarginTop = Math.max(
          0,
          (rect.top - editableRect.top) / zoom - metrics.margins.top
        );
      } else {
        collapsedMarginTop = blockMargins.get(key)?.marginTop ?? 0;
      }
    } else {
      const prevEl = mountedByIndex.get(i - 1);
      const prevRect = mountedRects.get(i - 1);
      if (el && rect && prevEl && prevRect) {
        const rawGap = (rect.top - prevRect.bottom) / zoom;
        const { collapsedMarginTop: nextGap } = resolveDirectBlockGap(
          breakMarginSigRef.current,
          key,
          el,
          prevEl,
          rawGap,
          prev
        );
        collapsedMarginTop = nextGap;
      } else {
        const prevKey = allKeys[i - 1] ?? '';
        const prevMb = blockMargins.get(prevKey)?.marginBottom ?? 0;
        const curMt = blockMargins.get(key)?.marginTop ?? 0;
        collapsedMarginTop = Math.max(prevMb, curMt);
      }
    }

    const hints = el ? readBlockFlowHints(el) : {};
    const flowBlockHint = activeFlow?.blockHints.get(key);
    const tableMeta = tableMetaByIndex.get(i);
    items[i] = {
      ...hints,
      ...(flowBlockHint?.keepLinesTogether ? { keepLinesTogether: true } : {}),
      ...(flowBlockHint?.keepWithNext ? { keepWithNext: true } : {}),
      ...(flowBlockHint?.pageBreakAfter ? { pageBreakAfter: true } : {}),
      ...(flowBlockHint?.pageBreakBefore ? { pageBreakBefore: true } : {}),
      collapsedMarginTop,
      height,
      key,
      ...(tableMeta ? { trailingPadding: tableMeta.trailingPadding } : {}),
    };
  }

  const nextTableBreaks = new Map<string, number>();
  const desiredTableMirrors = new Map<HTMLTableElement, DesiredTableMirrors>();
  if (tableMetaByIndex.size > 0) {
    solveMeasuredTableBreaks(
      items,
      tableMetaByIndex,
      metrics,
      nextTableBreaks,
      budgetRef.current,
      desiredTableMirrors
    );
  }

  const nextState = computeNativePageBreaks(items, metrics, budgetRef.current);
  sliceStateRef.current = nextState;
  syncPagedPlanSnapshot();

  const nextBreakMargins = new Map<string, number>();
  const breakIndexByKey = new Map<string, number>();
  for (const [key, entry] of nextState.breaksByKey) {
    if (
      mountedIndexSet.has(entry.index) &&
      (entry.index === 0 || mountedIndexSet.has(entry.index - 1))
    ) {
      nextBreakMargins.set(key, entry.appliedMarginTop);
      breakIndexByKey.set(key, entry.index);
    }
  }

  const totalH = totalPagesHeight(nextState.pages, metrics);
  applyRootMetrics(totalH);
  gapSheet.syncBreaks(
    pagedId,
    nextBreakMargins,
    (key) => blockByKey.get(key),
    breakIndexByKey
  );
  syncBreakSignatures(
    nextState.breaksByKey,
    (key) => blockByKey.get(key),
    (index) => (index > 0 ? mountedByIndex.get(index - 1) : undefined)
  );
  if (toroidalHost) {
    const colCount = Math.max(1, settings.columns?.count ?? 1);
    const placer =
      colCount > 1
        ? createSolverBlockPlacer(
            solvePages(
              items.map<FlowSolverBlock>((item) => {
                const hint = activeFlow?.blockHints.get(item.key);
                return {
                  collapsedMarginTop: item.collapsedMarginTop,
                  columnBreakBefore: hint?.columnBreakBefore,
                  columnSpan: hint?.columnSpan,
                  height: item.height,
                  keepLinesTogether: item.keepLinesTogether,
                  keepWithNext: item.keepWithNext,
                  key: item.key,
                  pageBreakAfter: item.pageBreakAfter,
                  pageBreakBefore: item.pageBreakBefore,
                };
              }),
              [
                {
                  columnCount: colCount,
                  columnGap: settings.columns?.spacePx ?? 24,
                  contentHeight: metrics.contentHeight,
                  contentLeft: metrics.margins.left,
                  contentTop: metrics.margins.top,
                  contentWidth: metrics.contentWidth,
                  pageGap: metrics.pageGap,
                  pageHeight: metrics.pageHeight,
                  pageWidth: metrics.pageWidth,
                },
              ]
            )
          )
        : createSliceStateBlockPlacer(
            nextState,
            metrics.margins.left,
            metrics.contentWidth,
            totalH
          );
    toroidalHost.setPlacer(placer);
  } else {
    syncPagedViewportSpacers(
      editable,
      nextState,
      metrics,
      blockMargins,
      mountedByIndex,
      mountedIndexSet,
      totalCount
    );
  }

  if (tableMetaByIndex.size > 0) {
    rowBreakStore.setAll(nextTableBreaks);
    rowGapManager.sync(nextTableBreaks);
    headerMirrorManager.sync(desiredTableMirrors);
  } else {
    rowBreakStore.clearAll();
    rowGapManager.clearAll();
    headerMirrorManager.clearAll();
  }
  syncObservedBlocks(elements, nextState);

  const { introspector: nextIntro, snapshot: rawSnap } =
    buildSnapshotFromSliceState(nextState, settings, metrics, activeFlow);
  const hasUnmeasured = Boolean(toroidalHost?.hasUnmeasuredBlocks());
  const isSettled = !hasUnmeasured;
  const nextSnap: PageLayoutSnapshot =
    rawSnap.settled === isSettled
      ? rawSnap
      : Object.freeze({ ...rawSnap, settled: isSettled });
  publish(editable, nextSnap, nextIntro);
  if (hasUnmeasured) {
    ctx.scheduleSettlement();
  }

  advancePendingPagedScrollTo(
    ctx,
    activeVirtualizedChild,
    nextState,
    mountedByIndex,
    editableRect,
    zoom,
    heightChangedSignificantly
  );
}
