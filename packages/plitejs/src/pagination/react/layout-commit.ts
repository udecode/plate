import type React from 'react';

import type { NodeKey } from '../../index';
import {
  createHeightMap,
  type HeightMapEntryInput,
} from '../../layout/height-map';
import type { PageFlowMarker, PageSettings } from '../index';
import {
  createLayoutIntrospector,
  MAX_LAYOUT_INTROSPECTION_ITERS,
} from '../introspector.internal';
import {
  pageContentStart,
  totalPagesHeight,
} from '../page-transitions.internal';
import type { ResolvedPageMetrics } from '../settings.internal';
import type { PageBreakEntry, PageSliceState } from '../slice-types.internal';
import { buildPageLayoutSnapshot } from '../snapshot.internal';
import {
  type PublishLayoutFn,
  SCROLL_CORRECTION_EPSILON_PX,
  type ScrollWindowMetrics,
} from './contracts';
import type { LayoutPassRefs } from './layout-pass';
import { HOST_LAYOUT_STORES } from './layout-store';
import {
  findOwnedTable,
  readBreakMarginSignature,
  resolveZoom,
} from './measure-dom';
import {
  computePagedScrollToOffset,
  readPaginationScrollMetrics,
  resolvePagedScrollContext,
  writePagedScrollOffset,
} from './scroll';
import type { InstanceGapSheet } from './styles';
import type { RowBreakStore, TableRowGapManager } from './table-breaks';
import type { TableHeaderMirrorManager } from './table-headers';
import {
  computeMissingIndexRanges,
  computePagedSpacerHeight,
} from './viewport-plan';

export type LayoutCommitContext = Readonly<{
  applyRootMetrics: (totalHeight: number) => void;
  commitScrollWindow: (next: ScrollWindowMetrics) => void;
  editable: HTMLElement;
  gapSheet: InstanceGapSheet;
  headerMirrorManager: TableHeaderMirrorManager;
  hidePlacedInsertions: boolean;
  isDisposed: () => boolean;
  layoutSettings: PageSettings;
  metrics: ResolvedPageMetrics;
  notifyAnchorListeners: () => void;
  pageGap: number;
  pagedId: string;
  publish: PublishLayoutFn;
  refs: LayoutPassRefs;
  rowBreakStore: RowBreakStore;
  rowGapManager: TableRowGapManager;
  scroller: HTMLElement | null;
  setPagedPlanVersion: React.Dispatch<React.SetStateAction<number>>;
  settings: PageSettings;
}>;

export const syncHeightMapAndCache = (
  ctx: LayoutCommitContext,
  state: PageSliceState,
  measuredKeys: ReadonlySet<string>,
  styleHash: string,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  zoom: number
) => {
  const { metrics, notifyAnchorListeners, refs } = ctx;
  const entries: HeightMapEntryInput[] = new Array(state.keys.length);
  const nextIndexByKey = new Map<string, number>();

  for (let i = 0; i < state.keys.length; i += 1) {
    const key = state.keys[i] ?? '';
    const height = state.heights[i] ?? 0;
    const collapsedMarginTop = state.collapsedMargins[i] ?? 0;
    const flowFlags = state.flowFlags[i] ?? 0;
    const push = state.breaksByKey.get(key)?.extraPush ?? 0;
    const measured = measuredKeys.has(key);
    const blockHash = refs.blockHashByKeyRef.current.get(key) ?? '';

    nextIndexByKey.set(key, i);
    entries[i] = {
      blockHash,
      collapsedMarginTop,
      estimatedHeight: measured ? null : height,
      flowFlags,
      height,
      key: key as NodeKey,
      measured,
      pageBreakPush: push,
    };

    if (measured && blockHash && height > 0) {
      const el = blockByKey.get(key);
      const storedMargins = refs.blockMarginsRef.current.get(key);
      const view = el?.ownerDocument.defaultView;
      const computed =
        !storedMargins && el && view ? view.getComputedStyle(el) : null;
      const marginTop = storedMargins
        ? storedMargins.marginTop
        : computed && !el?.hasAttribute('data-editor-page-gap')
          ? (Number.parseFloat(computed.marginTop) || 0) / zoom
          : collapsedMarginTop;
      const marginBottom = storedMargins
        ? storedMargins.marginBottom
        : computed
          ? (Number.parseFloat(computed.marginBottom) || 0) / zoom
          : 0;

      if (!el || !findOwnedTable(el)) {
        const effectiveWidth =
          state.blockWidths?.[i] ??
          state.pages[state.blockPages[i] ?? 0]?.contentRect.width ??
          metrics.contentWidth;

        refs.frameCacheRef.current.set(
          {
            blockHash,
            contentWidthPx: effectiveWidth,
            styleHash,
          },
          {
            flowFlags,
            marginBottom,
            marginTop,
            naturalHeight: height,
          }
        );
      }
    }
  }

  refs.indexByKeyRef.current = nextIndexByKey;
  refs.heightMapRef.current = createHeightMap(entries, {
    defaultBlockHeight:
      refs.virtualizedChildRef.current?.estimatedBlockSize ?? 32,
  });
  notifyAnchorListeners();
};

export const syncBreakMarginSignatures = (
  refs: LayoutPassRefs,
  breaksByKey: ReadonlyMap<string, PageBreakEntry>,
  resolveEl: (key: string, index: number) => HTMLElement | undefined,
  resolvePrevEl: (index: number) => HTMLElement | undefined
) => {
  const next = new Map<string, string>();

  for (const [key, entry] of breaksByKey) {
    const el = resolveEl(key, entry.index);

    if (!el) continue;
    next.set(key, readBreakMarginSignature(el, resolvePrevEl(entry.index)));
  }
  refs.breakMarginSigRef.current = next;
};

const resolveBreakTargetTop = (
  state: PageSliceState,
  entry: PageBreakEntry,
  metrics: ResolvedPageMetrics
): number => {
  const blockTop = state.blockTops[entry.index];

  if (blockTop !== undefined) return blockTop;
  const targetPage = state.pages[entry.pageIndex];

  return targetPage
    ? targetPage.top + targetPage.contentRect.top
    : pageContentStart(entry.pageIndex, metrics);
};

export const readMountedResidualCorrections = (
  ctx: LayoutCommitContext,
  state: PageSliceState,
  resolveEl: (key: string, index: number) => HTMLElement | undefined,
  zoom: number
) => {
  if (ctx.isDisposed() || state.breaksByKey.size === 0) return null;
  const editableTop = ctx.editable.getBoundingClientRect().top;
  const sortedBreaks = Array.from(state.breaksByKey.entries()).sort(
    (a, b) => a[1].index - b[1].index
  );
  const corrections: Array<{
    actualDelta: number;
    corrected: number;
    entry: PageBreakEntry;
    key: string;
    residual: number;
  }> = [];
  let runDelta = 0;

  for (const [key, entry] of sortedBreaks) {
    const el = resolveEl(key, entry.index);

    if (!el || !el.isConnected) continue;
    const actualTop =
      (el.getBoundingClientRect().top - editableTop) / zoom + runDelta;
    const residual =
      actualTop - resolveBreakTargetTop(state, entry, ctx.metrics);

    if (Math.abs(residual) > 0.5) {
      const rawCorrected = entry.appliedMarginTop - residual;
      const corrected = entry.allowNegative
        ? rawCorrected
        : Math.max(0, rawCorrected);
      const actualDelta = corrected - entry.appliedMarginTop;

      if (Math.abs(actualDelta) > 0.25) {
        corrections.push({ actualDelta, corrected, entry, key, residual });
        runDelta += actualDelta;
      }
    }
  }

  return corrections.length > 0 ? corrections : null;
};

export const applyMountedResidualCorrections = (
  ctx: LayoutCommitContext,
  state: PageSliceState,
  corrections: ReturnType<typeof readMountedResidualCorrections>
): number => {
  if (!corrections || ctx.isDisposed()) return 0;
  let maxResidual = 0;

  for (const { actualDelta, corrected, entry, key, residual } of corrections) {
    state.breaksByKey.set(key, {
      ...entry,
      appliedMarginTop: corrected,
      extraPush: entry.extraPush + actualDelta,
    });
    ctx.gapSheet.updateBreakMargin(key, corrected);
    if (Math.abs(actualDelta) > 0.25) {
      maxResidual = Math.max(maxResidual, Math.abs(residual));
    }
  }

  return maxResidual;
};

export const applyVirtualizedResidualCorrections = (
  ctx: LayoutCommitContext,
  state: PageSliceState,
  mountedSet: ReadonlySet<number>,
  breakMargins: ReadonlyMap<string, number>,
  blockMap: ReadonlyMap<string, HTMLElement>,
  measuredKeys: ReadonlySet<string>,
  styleHash: string,
  zoom: number
) => {
  if (ctx.isDisposed() || breakMargins.size === 0) return;

  const editableTop = ctx.editable.getBoundingClientRect().top;
  const sortedBreaks = Array.from(breakMargins.keys())
    .map((key) => {
      const entry = state.breaksByKey.get(key);

      return entry ? { entry, key } : null;
    })
    .filter(
      (item): item is { entry: PageBreakEntry; key: string } => item !== null
    )
    .sort((a, b) => a.entry.index - b.entry.index);

  let runDelta = 0;
  let prevBreakIndex = -2;
  let anyCorrected = false;

  for (const { entry, key } of sortedBreaks) {
    const el = blockMap.get(key);

    if (!el || !el.isConnected) continue;
    if (prevBreakIndex >= 0) {
      for (let idx = prevBreakIndex + 1; idx < entry.index; idx += 1) {
        if (!mountedSet.has(idx)) {
          runDelta = 0;
          break;
        }
      }
    }
    prevBreakIndex = entry.index;

    const actualTop =
      (el.getBoundingClientRect().top - editableTop) / zoom + runDelta;
    const residual =
      actualTop - resolveBreakTargetTop(state, entry, ctx.metrics);

    if (Math.abs(residual) > 0.5) {
      const rawCorrected = entry.appliedMarginTop - residual;
      const corrected = entry.allowNegative
        ? rawCorrected
        : Math.max(0, rawCorrected);
      const actualDelta = corrected - entry.appliedMarginTop;

      if (Math.abs(actualDelta) > 0.25) {
        state.breaksByKey.set(key, {
          ...entry,
          appliedMarginTop: corrected,
          extraPush: entry.extraPush + actualDelta,
        });
        ctx.gapSheet.updateBreakMargin(key, corrected);
        runDelta += actualDelta;
        anyCorrected = true;
      }
    }
  }

  if (anyCorrected) {
    syncHeightMapAndCache(ctx, state, measuredKeys, styleHash, blockMap, zoom);
  }
};

export const reconcilePendingScrollTo = (
  ctx: LayoutCommitContext,
  state: PageSliceState,
  mountedSet: ReadonlySet<number>,
  blockMap: ReadonlyMap<string, HTMLElement>,
  settledForWindow: boolean,
  cancelPendingScrollTo: () => void
) => {
  const { commitScrollWindow, editable, refs, scroller } = ctx;
  const pending = refs.pendingScrollToRef.current;

  if (!pending || ctx.isDisposed()) return;

  let targetIndex = pending.index;

  if (
    targetIndex < 0 ||
    targetIndex >= state.keys.length ||
    state.keys[targetIndex] !== pending.key
  ) {
    const relocated = refs.indexByKeyRef.current.get(pending.key);

    if (relocated === undefined) {
      cancelPendingScrollTo();
      return;
    }
    targetIndex = relocated;
    pending.index = relocated;
  }

  const scrollCtx = resolvePagedScrollContext(editable, scroller);

  if (!scrollCtx) {
    cancelPendingScrollTo();
    return;
  }

  const el = blockMap.get(pending.key);
  const isTargetMeasured =
    mountedSet.has(targetIndex) &&
    refs.measuredKeysRef.current.has(pending.key);
  const zoom = resolveZoom(editable);
  let targetTop = state.blockTops[targetIndex] ?? 0;
  let targetHeight = state.heights[targetIndex] ?? 0;

  if (settledForWindow && el && el.isConnected) {
    const elRect = el.getBoundingClientRect();
    const editableRect = editable.getBoundingClientRect();

    if (elRect.height > 0) {
      targetTop = (elRect.top - editableRect.top) / zoom;
      targetHeight = elRect.height / zoom;
    }
  }

  const desired = computePagedScrollToOffset({
    align: pending.align,
    blockBottom:
      scrollCtx.scrollMargin +
      (targetTop + targetHeight) * scrollCtx.scrollScale,
    blockHeight: targetHeight * scrollCtx.scrollScale,
    blockTop: scrollCtx.scrollMargin + targetTop * scrollCtx.scrollScale,
    currentHeight: scrollCtx.viewportHeight,
    currentTop: scrollCtx.currentScrollTop,
  });

  if (
    desired !== null &&
    Math.abs(desired - scrollCtx.currentScrollTop) >
      SCROLL_CORRECTION_EPSILON_PX
  ) {
    if (pending.attemptsRemaining <= 0) {
      refs.pendingScrollToRef.current = null;
      refs.pendingScrollTargetRef.current = null;
      return;
    }

    pending.attemptsRemaining -= 1;
    const clamped = Math.max(0, desired);
    const actual = writePagedScrollOffset(editable, scroller, clamped);

    refs.lastProgrammaticScrollRef.current = actual;

    if (
      settledForWindow &&
      isTargetMeasured &&
      Math.abs(actual - scrollCtx.currentScrollTop) <=
        SCROLL_CORRECTION_EPSILON_PX
    ) {
      refs.pendingScrollTargetRef.current = null;
      refs.pendingScrollToRef.current = null;
      commitScrollWindow(readPaginationScrollMetrics(editable, scroller));
      return;
    }

    refs.pendingScrollTargetRef.current =
      Math.abs(actual - clamped) > SCROLL_CORRECTION_EPSILON_PX
        ? clamped
        : null;
    const nextWindow = settledForWindow
      ? readPaginationScrollMetrics(editable, scroller)
      : {
          scrollTop: Math.max(
            0,
            (clamped - scrollCtx.scrollMargin) / scrollCtx.scrollScale
          ),
          viewportHeight: scrollCtx.viewportHeight / scrollCtx.scrollScale,
        };

    commitScrollWindow(nextWindow);
    return;
  }

  if (settledForWindow && isTargetMeasured) {
    refs.pendingScrollTargetRef.current = null;
    refs.pendingScrollToRef.current = null;
  }
};

export const publishEmptyLayout = (
  ctx: LayoutCommitContext,
  defaultBlockHeight: number,
  isVirtualized: boolean
) => {
  const {
    applyRootMetrics,
    editable,
    gapSheet,
    headerMirrorManager,
    layoutSettings,
    metrics,
    pageGap,
    pagedId,
    publish,
    refs,
    rowBreakStore,
    rowGapManager,
    setPagedPlanVersion,
    settings,
  } = ctx;

  refs.hasTableRef.current = false;
  gapSheet.syncBreaks(pagedId, new Map(), () => undefined, new Map());
  rowBreakStore.clearAll();
  if (!isVirtualized) {
    rowGapManager.clearAll();
    headerMirrorManager.clearAll();
  }
  refs.sliceStateRef.current = null;
  refs.breakMarginSigRef.current.clear();
  if (isVirtualized) {
    refs.blockMarginsRef.current.clear();
    refs.virtualConvergenceRef.current = 0;
  }
  refs.heightMapRef.current = createHeightMap([], { defaultBlockHeight });
  refs.measuredKeysRef.current.clear();
  applyRootMetrics(metrics.pageHeight);
  const emptyPages =
    layoutSettings === settings
      ? undefined
      : buildPageLayoutSnapshot(1, layoutSettings, pageGap, undefined, true)
          .pages;
  const emptySnapshot = buildPageLayoutSnapshot(
    1,
    settings,
    pageGap,
    emptyPages,
    true
  );

  publish(
    editable,
    emptySnapshot,
    createLayoutIntrospector({
      blockPages: [],
      converged: true,
      iterations: 1,
      keys: [],
      pages: emptySnapshot.pages,
      settings,
    })
  );
  if (isVirtualized) {
    setPagedPlanVersion((v) => v + 1);
  }
};

export const publishSliceResult = (
  ctx: LayoutCommitContext,
  state: PageSliceState,
  settled: boolean,
  markersByKey?: ReadonlyMap<string, readonly PageFlowMarker[]>
) => {
  const { editable, pageGap, publish, refs, settings } = ctx;
  const hostStore = HOST_LAYOUT_STORES.get(editable);
  const iterCount = Math.min(
    MAX_LAYOUT_INTROSPECTION_ITERS,
    refs.introspectionIterRef.current
  );
  const isConverged =
    !refs.introspectionFeedbackRef.current ||
    iterCount < MAX_LAYOUT_INTROSPECTION_ITERS;
  const nextSnapshot = buildPageLayoutSnapshot(
    state.pageCount,
    settings,
    pageGap,
    state.pages,
    settled,
    { converged: isConverged, iterations: iterCount }
  );
  const nextIntrospector = createLayoutIntrospector({
    blockEndPages: state.blockEndPages,
    blockPages: state.blockPages,
    blockTops: state.blockTops,
    converged: isConverged,
    heights: state.heights,
    iterations: iterCount,
    keys: state.keys,
    markersByKey,
    pages: state.pages,
    placedInsertionPages: state.placedInsertionPages,
    previousLocations: hostStore?.introspector?._locations,
    settings,
  });

  publish(editable, nextSnapshot, nextIntrospector);
};

export const syncPlacedInsertionAttrs = (
  hidePlacedInsertions: boolean,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  placedInsertions: ReadonlyMap<string, number> | undefined
) => {
  for (const [elKey, el] of blockByKey) {
    const shouldHide =
      hidePlacedInsertions && Boolean(placedInsertions?.has(elKey));

    if (shouldHide) {
      if (el.getAttribute('data-editor-page-placed-insertion') !== 'true') {
        el.setAttribute('data-editor-page-placed-insertion', 'true');
      }
    } else if (el.hasAttribute('data-editor-page-placed-insertion')) {
      el.removeAttribute('data-editor-page-placed-insertion');
    }
  }
};

export const hasVirtualizedGeometryOrSpacerDrift = ({
  currentSpacerHeights,
  metrics,
  modelCount,
  mountedIndexSet,
  mountedMarginsChanged,
  nextState,
  prev,
  refs,
  tableCount,
}: Readonly<{
  currentSpacerHeights: ReadonlyMap<string, number>;
  metrics: ResolvedPageMetrics;
  modelCount: number;
  mountedIndexSet: ReadonlySet<number>;
  mountedMarginsChanged: boolean;
  nextState: PageSliceState;
  prev: PageSliceState | null;
  refs: LayoutPassRefs;
  tableCount: number;
}>): boolean => {
  const expectedMissingRanges = computeMissingIndexRanges(
    mountedIndexSet,
    modelCount
  );
  let expectedPositiveSpacers = 0;

  for (const [rangeStart, rangeEnd] of expectedMissingRanges) {
    const boundaryId = `viewport:${rangeStart}-${rangeEnd}`;
    const expectedHeight = computePagedSpacerHeight(
      nextState,
      metrics,
      refs.blockMarginsRef.current,
      rangeStart,
      rangeEnd
    );

    if (expectedHeight > 0) {
      expectedPositiveSpacers += 1;
      const actualHeight = currentSpacerHeights.get(boundaryId);

      if (
        actualHeight === undefined ||
        Math.abs(actualHeight - expectedHeight) > 0.5
      ) {
        return true;
      }
    } else if (currentSpacerHeights.has(boundaryId)) {
      return true;
    }
  }

  if (currentSpacerHeights.size !== expectedPositiveSpacers) {
    return true;
  }

  const inPlaceIncremental = Boolean(prev && nextState.keys === prev.keys);

  if (
    !prev ||
    prev.keys.length !== nextState.keys.length ||
    mountedMarginsChanged ||
    tableCount > 0 ||
    (inPlaceIncremental && Boolean(nextState.geometryChanged)) ||
    Math.abs(
      totalPagesHeight(prev.pages, metrics) -
        totalPagesHeight(nextState.pages, metrics)
    ) > 0.25
  ) {
    return true;
  }

  if (!inPlaceIncremental) {
    for (let i = 0; i < nextState.keys.length; i += 1) {
      if (prev.keys[i] !== nextState.keys[i]) return true;
    }
    for (const idx of mountedIndexSet) {
      if (
        Math.abs((prev.heights[idx] ?? 0) - (nextState.heights[idx] ?? 0)) >
          0.25 ||
        Math.abs((prev.blockTops[idx] ?? 0) - (nextState.blockTops[idx] ?? 0)) >
          0.25 ||
        Math.abs(
          (prev.collapsedMargins[idx] ?? 0) -
            (nextState.collapsedMargins[idx] ?? 0)
        ) > 0.25 ||
        (prev.flowFlags[idx] ?? 0) !== (nextState.flowFlags[idx] ?? 0)
      ) {
        return true;
      }
    }
  }

  return false;
};
