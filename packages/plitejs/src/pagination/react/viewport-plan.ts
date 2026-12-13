import type React from 'react';

import type { Editor as EditorType, NodeKey, Path } from '../../index';
import type { HeightMap } from '../../layout/height-map';
import { canUseWindowAsScrollRoot } from '../../react/scroll-root';
import type { VirtualizedPaginationChildConfig } from '../../react/viewport-bridge';
import {
  createEditableViewportPlan,
  createInitialViewportIndexes,
  type EditableViewportPlan,
} from '../../react/viewport-plan';
import type { PageLayoutPage } from '../index';
import { totalPagesHeight } from '../page-transitions.internal';
import type { ResolvedPageMetrics } from '../settings.internal';
import type { PageSliceState } from '../slice-types.internal';
import {
  type BlockMargins,
  MAX_SCROLL_TO_PATH_CORRECTIONS,
  PAGE_OVERLAY_OVERSCAN,
  PAGE_OVERLAY_WINDOW_THRESHOLD,
  type PendingPagedScrollTo,
  SCROLL_CORRECTION_EPSILON_PX,
  type ScrollWindowMetrics,
} from './contracts';
import { findDirectBlockByKey, resolveZoom } from './measure-dom';
import {
  computePagedScrollToOffset,
  findPaginationScrollContainer,
  resolvePagedScrollContext,
  writePagedScrollOffset,
} from './scroll';

/** Un-thresholded O(log N) binary search for pages intersecting `[startY, endY]` plus overscan. */
export const findPageRangeInBounds = (
  pages: readonly PageLayoutPage[],
  startY: number,
  endY: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> => {
  const count = pages.length;

  if (count === 0) return { endIndex: -1, startIndex: 0 };

  const clampedStart = Math.max(0, startY);
  const clampedEnd = Math.max(clampedStart, endY);

  let lo = 0;
  let hi = count - 1;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const page = pages[mid];

    if (page && page.top + page.height < clampedStart) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const firstVisible = lo;

  lo = firstVisible;
  hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    const page = pages[mid];

    if (page && page.top <= clampedEnd) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return {
    endIndex: Math.min(count - 1, lo + overscan),
    startIndex: Math.max(0, firstVisible - overscan),
  };
};

export const findVisiblePageRange = (
  pages: readonly PageLayoutPage[],
  scrollTop: number,
  viewportHeight: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> => {
  const count = pages.length;

  if (count === 0) return { endIndex: -1, startIndex: 0 };
  if (count <= PAGE_OVERLAY_WINDOW_THRESHOLD) {
    return { endIndex: count - 1, startIndex: 0 };
  }

  const startY = Math.max(0, scrollTop);
  const endY = startY + Math.max(1, viewportHeight);

  return findPageRangeInBounds(pages, startY, endY, overscan);
};

const collectDomSpacers = (editable: HTMLElement): HTMLElement[] => {
  const spacers: HTMLElement[] = [];

  for (const child of editable.children) {
    if (
      child instanceof HTMLElement &&
      child.hasAttribute('data-editor-viewport-spacer')
    ) {
      spacers.push(child);
    }
  }

  return spacers;
};

export const readSpacerHeights = (
  editable: HTMLElement
): Map<string, number> => {
  const heights = new Map<string, number>();

  for (const spacer of collectDomSpacers(editable)) {
    const boundaryId = spacer.getAttribute('data-editor-dom-coverage-boundary');

    if (boundaryId) {
      heights.set(boundaryId, Number.parseFloat(spacer.style.height) || 0);
    }
  }

  return heights;
};

export const computeMissingIndexRanges = (
  mountedIndexSet: ReadonlySet<number>,
  count: number
): Array<readonly [number, number]> => {
  const ranges: Array<readonly [number, number]> = [];
  let rangeStart = -1;

  for (let i = 0; i < count; i += 1) {
    if (mountedIndexSet.has(i)) {
      if (rangeStart >= 0) {
        ranges.push([rangeStart, i - 1]);
        rangeStart = -1;
      }
    } else if (rangeStart < 0) {
      rangeStart = i;
    }
  }
  if (rangeStart >= 0) {
    ranges.push([rangeStart, count - 1]);
  }

  return ranges;
};

export const computePagedSpacerHeight = (
  state: PageSliceState,
  metrics: ResolvedPageMetrics,
  blockMargins: ReadonlyMap<string, BlockMargins>,
  startIndex: number,
  endIndex: number
): number => {
  const count = state.keys.length;
  const prevBlockKey = startIndex > 0 ? state.keys[startIndex - 1] : undefined;
  const nextBlockKey =
    endIndex + 1 < count ? state.keys[endIndex + 1] : undefined;
  const prevMarginBottom = prevBlockKey
    ? (blockMargins.get(prevBlockKey)?.marginBottom ?? 0)
    : 0;
  const nextMarginTop = nextBlockKey
    ? (blockMargins.get(nextBlockKey)?.marginTop ?? 0)
    : 0;
  const rangeStartTop =
    startIndex === 0
      ? metrics.margins.top
      : (state.blockTops[startIndex - 1] ?? 0) +
        (state.heights[startIndex - 1] ?? 0) +
        prevMarginBottom;
  const rangeEndTop =
    endIndex + 1 < count
      ? (state.blockTops[endIndex + 1] ?? 0) - nextMarginTop
      : totalPagesHeight(state.pages, metrics) - metrics.margins.bottom;

  return Math.max(0, rangeEndTop - rangeStartTop);
};

export const buildPagedViewportPlan = ({
  blockMarginsRef,
  editableRef,
  editor,
  heightMapRef,
  lastProgrammaticScrollRef,
  measuredKeysRef,
  metrics,
  mountedHost,
  pendingScrollTargetRef,
  pendingScrollToRef,
  scrollWindow,
  scrollWindowRef,
  setPagedPlanVersion,
  setScrollWindow,
  sliceStateRef,
  virtualizedChild,
  virtualizedChildRef,
}: Readonly<{
  blockMarginsRef: React.RefObject<Map<string, BlockMargins>>;
  editableRef: React.RefObject<HTMLElement | null>;
  editor: EditorType;
  heightMapRef: React.RefObject<HeightMap | null>;
  lastProgrammaticScrollRef: React.RefObject<number | null>;
  measuredKeysRef: React.RefObject<Set<string>>;
  metrics: ResolvedPageMetrics;
  mountedHost: HTMLElement | null;
  pendingScrollTargetRef: React.RefObject<number | null>;
  pendingScrollToRef: React.RefObject<PendingPagedScrollTo | null>;
  scrollWindow: ScrollWindowMetrics;
  scrollWindowRef: React.RefObject<ScrollWindowMetrics>;
  setPagedPlanVersion: React.Dispatch<React.SetStateAction<number>>;
  setScrollWindow: React.Dispatch<React.SetStateAction<ScrollWindowMetrics>>;
  sliceStateRef: React.RefObject<PageSliceState | null>;
  virtualizedChild: VirtualizedPaginationChildConfig;
  virtualizedChildRef: React.RefObject<VirtualizedPaginationChildConfig | null>;
}>): EditableViewportPlan => {
  const topLevelNodeKeys = editor.read((state) => {
    const rootChildren = state.nodes.children();
    const out = new Array<NodeKey>(rootChildren.length);

    for (let index = 0; index < rootChildren.length; index += 1) {
      out[index] = state.key([index]) as NodeKey;
    }

    return out;
  });
  const count = topLevelNodeKeys.length;
  const map = heightMapRef.current;
  const sliceState = sliceStateRef.current;

  if (count === 0) {
    return createEditableViewportPlan({
      coordinateSpace: 'paged',
      indexes: [],
      scrollToPath: () => false,
      sizeAtIndex: () => virtualizedChild.estimatedBlockSize,
      startAtIndex: () => 0,
      topLevelNodeKeys,
      totalSize: metrics.pageHeight,
    });
  }

  const scroller = virtualizedChild.scrollElement;
  const rootEl = virtualizedChild.rootElement ?? mountedHost;
  const hasScroll = scroller != null || canUseWindowAsScrollRoot(rootEl);

  let indexes: number[];
  let visibleTopLevelRange: Readonly<{
    endIndex: number;
    startIndex: number;
  }> | null = null;

  if (!hasScroll || !map) {
    indexes = createInitialViewportIndexes({
      count,
      retainedIndexes: virtualizedChild.retainedIndexes,
    });
    visibleTopLevelRange =
      count > 0 ? { endIndex: Math.min(8, count) - 1, startIndex: 0 } : null;
  } else if (sliceState?.hasMultiColumn && sliceState.pages.length > 0) {
    const pageOverscan = Math.min(2, Math.max(1, virtualizedChild.overscan));
    const visiblePagesRange = findVisiblePageRange(
      sliceState.pages,
      scrollWindow.scrollTop,
      scrollWindow.viewportHeight,
      pageOverscan
    );
    const activePages = new Set<number>();

    for (
      let p = visiblePagesRange.startIndex;
      p <= visiblePagesRange.endIndex;
      p += 1
    ) {
      activePages.add(p);
    }
    for (const idx of virtualizedChild.retainedIndexes) {
      if (idx >= 0 && idx < count) {
        const p = sliceState.blockPages[idx];

        if (p !== undefined) activePages.add(p);
      }
    }
    const firstActivePage = sliceState.pages[visiblePagesRange.startIndex];
    const lastActivePage = sliceState.pages[visiblePagesRange.endIndex];
    const activeBandTop = firstActivePage ? firstActivePage.top : 0;
    const activeBandBottom = lastActivePage
      ? lastActivePage.top + lastActivePage.height
      : Number.POSITIVE_INFINITY;
    const set = new Set<number>();
    let visMin = Number.POSITIVE_INFINITY;
    let visMax = -1;

    for (let i = 0; i < count; i += 1) {
      const startPage = sliceState.blockPages[i] ?? 0;
      const inVisibleBand =
        startPage >= visiblePagesRange.startIndex &&
        startPage <= visiblePagesRange.endIndex;

      if (inVisibleBand) {
        if (i < visMin) visMin = i;
        if (i > visMax) visMax = i;
      }

      if (activePages.has(startPage)) {
        set.add(i);
        continue;
      }
      const blockTop = sliceState.blockTops[i] ?? 0;
      const blockBottom = blockTop + (sliceState.heights[i] ?? 0);

      if (blockTop <= activeBandBottom && blockBottom >= activeBandTop) {
        set.add(i);
        if (i < visMin) visMin = i;
        if (i > visMax) visMax = i;
      }
    }
    visibleTopLevelRange =
      visMax >= visMin ? { endIndex: visMax, startIndex: visMin } : null;
    indexes = Array.from(set).sort((a, b) => a - b);
  } else {
    const range = map.visibleRange(
      scrollWindow.scrollTop,
      scrollWindow.scrollTop + scrollWindow.viewportHeight,
      virtualizedChild.overscan,
      'paged'
    );
    const set = new Set<number>();

    for (let i = range.startIndex; i <= range.endIndex; i += 1) {
      set.add(i);
    }
    for (const idx of virtualizedChild.retainedIndexes) {
      if (idx >= 0 && idx < count) set.add(idx);
    }
    visibleTopLevelRange =
      range.endIndex >= range.startIndex
        ? { endIndex: range.endIndex, startIndex: range.startIndex }
        : null;
    indexes = Array.from(set).sort((a, b) => a - b);
  }

  const scrollToPath: EditableViewportPlan['scrollToPath'] = (
    path: Path,
    align = 'auto'
  ) => {
    const index = path[0];

    if (typeof index !== 'number' || index < 0 || index >= count) {
      return false;
    }

    const latestChild = virtualizedChildRef.current ?? virtualizedChild;
    const host = latestChild.rootElement ?? editableRef.current ?? mountedHost;

    if (!host) return false;

    const childScroll = latestChild.scrollElement;
    const container =
      childScroll && !childScroll.hasAttribute('data-editor-pagination-shell')
        ? childScroll
        : findPaginationScrollContainer(host);
    const ctx = resolvePagedScrollContext(host, container);

    if (!ctx) return false;

    const latestState = sliceStateRef.current;
    const latestMap = heightMapRef.current;
    const key =
      (latestState?.keys[index] as NodeKey | undefined) ??
      latestMap?.blockAtIndex(index)?.key ??
      topLevelNodeKeys[index];

    if (!key) return false;

    const mountedEl = findDirectBlockByKey(host, key);
    const isMountedAndMeasured =
      mountedEl !== null && measuredKeysRef.current.has(key);
    const mapBlock = latestMap?.blockAtIndex(index);
    let targetTop =
      latestState && index < latestState.blockTops.length
        ? (latestState.blockTops[index] ?? 0)
        : mapBlock
          ? metrics.margins.top + mapBlock.top
          : metrics.margins.top + index * latestChild.estimatedBlockSize;
    let targetHeight =
      latestState && index < latestState.heights.length
        ? (latestState.heights[index] ?? latestChild.estimatedBlockSize)
        : (mapBlock?.height ?? latestChild.estimatedBlockSize);

    if (isMountedAndMeasured && mountedEl) {
      const zoom = resolveZoom(host);
      const elRect = mountedEl.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();

      if (elRect.height > 0) {
        targetTop = (elRect.top - hostRect.top) / zoom;
        targetHeight = elRect.height / zoom;
      }
    }

    const desired = computePagedScrollToOffset({
      align,
      blockBottom:
        ctx.scrollMargin + (targetTop + targetHeight) * ctx.scrollScale,
      blockHeight: targetHeight * ctx.scrollScale,
      blockTop: ctx.scrollMargin + targetTop * ctx.scrollScale,
      currentHeight: ctx.viewportHeight,
      currentTop: ctx.currentScrollTop,
    });

    if (
      desired === null ||
      Math.abs(desired - ctx.currentScrollTop) <= SCROLL_CORRECTION_EPSILON_PX
    ) {
      if (isMountedAndMeasured) {
        pendingScrollToRef.current = null;
        pendingScrollTargetRef.current = null;
      } else {
        pendingScrollToRef.current = {
          align,
          attemptsRemaining: MAX_SCROLL_TO_PATH_CORRECTIONS,
          index,
          key,
        };
        setPagedPlanVersion((v) => v + 1);
      }

      return true;
    }

    pendingScrollToRef.current = {
      align,
      attemptsRemaining: MAX_SCROLL_TO_PATH_CORRECTIONS,
      index,
      key,
    };
    const clamped = Math.max(0, desired);
    const actual = writePagedScrollOffset(host, container, clamped);

    lastProgrammaticScrollRef.current = actual;
    pendingScrollTargetRef.current =
      Math.abs(actual - clamped) > SCROLL_CORRECTION_EPSILON_PX
        ? clamped
        : null;

    const nextWindow = {
      scrollTop: Math.max(0, (clamped - ctx.scrollMargin) / ctx.scrollScale),
      viewportHeight: ctx.viewportHeight / ctx.scrollScale,
    };
    const prevWindow = scrollWindowRef.current;

    scrollWindowRef.current = nextWindow;
    if (
      Math.abs(prevWindow.scrollTop - nextWindow.scrollTop) >= 1 ||
      Math.abs(prevWindow.viewportHeight - nextWindow.viewportHeight) >= 1
    ) {
      setScrollWindow(nextWindow);
    } else {
      setPagedPlanVersion((v) => v + 1);
    }

    return true;
  };

  const spacerHeightForRange = (
    startIndex: number,
    endIndex: number
  ): number => {
    if (sliceState) {
      return computePagedSpacerHeight(
        sliceState,
        metrics,
        blockMarginsRef.current,
        startIndex,
        endIndex
      );
    }
    if (map) {
      const nextPush =
        endIndex + 1 < map.count
          ? (map.blockAtIndex(endIndex + 1)?.pageBreakPush ?? 0)
          : 0;

      return Math.max(
        0,
        map.rangeSpan(startIndex, endIndex, 'paged') + nextPush
      );
    }

    return (endIndex - startIndex + 1) * virtualizedChild.estimatedBlockSize;
  };

  return createEditableViewportPlan({
    coordinateSpace: 'paged',
    indexes,
    scrollToPath,
    sizeAtIndex: (index) =>
      sliceState?.heights[index] ??
      map?.blockAtIndex(index)?.height ??
      virtualizedChild.estimatedBlockSize,
    spacerHeightForRange,
    startAtIndex: (index) =>
      sliceState?.blockTops[index] ??
      map?.blockAtIndex(index)?.top ??
      index * virtualizedChild.estimatedBlockSize,
    topLevelNodeKeys,
    totalSize: sliceState
      ? totalPagesHeight(sliceState.pages, metrics)
      : (map?.totalHeight('paged') ??
        count * virtualizedChild.estimatedBlockSize),
    visibleTopLevelRange,
  });
};
