import type { ReactNode, RefObject } from 'react';

import type { Editor } from '../../../core';
import { blockCount, nodeKey } from '../../../core';
import type {
  PageInsertionBudget,
  PageLayoutSnapshot,
  PageSettings,
  ResolvedPageMetrics,
} from '../../../pagination';
import {
  buildSnapshotFromSliceState,
  computeNativePageBreaks,
} from '../../../pagination/page-breaks';
import {
  buildInitialPageLayoutSnapshot,
  totalPagesHeight,
} from '../../../pagination/page-geometry';
import type { VirtualizedPaginationChildConfig } from '../../../react/pagination-bridge';
import {
  collectDirectBlocks,
  findPaginationScrollContainer,
  readBlockFlowHints,
  readPaginationScrollMetrics,
  syncPagedViewportSpacers,
} from './dom-helpers';
import type { InstanceGapSheet } from './stylesheets';
import type { TableHeaderMirrorManager, TableRowGapManager } from './table-dom';
import type {
  BlockMargins,
  FlowBlockItem,
  InternalLayoutIntrospector,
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
  readonly gapSheet: InstanceGapSheet;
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
  for (let i = 0; i < totalCount; i += 1) {
    const key = allKeys[i] ?? String(i);
    const el = mountedByIndex.get(i);
    const rect = mountedRects.get(i);
    const height =
      measuredHeights.get(key) ?? activeVirtualizedChild.estimatedBlockSize;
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
    items[i] = {
      ...hints,
      ...(flowBlockHint?.keepLinesTogether ? { keepLinesTogether: true } : {}),
      ...(flowBlockHint?.keepWithNext ? { keepWithNext: true } : {}),
      ...(flowBlockHint?.pageBreakAfter ? { pageBreakAfter: true } : {}),
      ...(flowBlockHint?.pageBreakBefore ? { pageBreakBefore: true } : {}),
      collapsedMarginTop,
      height,
      key,
    };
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

  applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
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
  syncPagedViewportSpacers(
    editable,
    nextState,
    metrics,
    blockMargins,
    mountedByIndex,
    mountedIndexSet,
    totalCount
  );

  rowBreakStore.clearAll();
  rowGapManager.clearAll();
  headerMirrorManager.clearAll();
  syncObservedBlocks(elements, nextState);

  const { introspector: nextIntro, snapshot: nextSnap } =
    buildSnapshotFromSliceState(nextState, settings, metrics, activeFlow);
  publish(editable, nextSnap, nextIntro);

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
