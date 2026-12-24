import type { Editor, Path } from '../../../core';
import { nodeKey } from '../../../core';
import type { ResolvedPageMetrics } from '../../../pagination';
import type { VirtualizedPaginationChildConfig } from '../../../react/pagination-bridge';
import {
  findPaginationScrollContainer,
  readPaginationScrollMetrics,
  resolveZoomFromRect,
} from './dom-helpers';
import { setPaginationScrollTop } from './resize-pool';
import type {
  PageSliceState,
  PendingPagedScrollTo,
  ScrollWindowMetrics,
} from './types';

export function computePagedViewportIndexes(
  count: number,
  sliceState: PageSliceState | null,
  scrollWindow: ScrollWindowMetrics,
  virtualizedChild: VirtualizedPaginationChildConfig,
  pendingIdx: number | undefined
): number[] {
  const overscanBlocks = Math.max(2, virtualizedChild.overscan);
  const set = new Set<number>();
  const startY = Math.max(0, scrollWindow.scrollTop);
  const endY = startY + Math.max(1, scrollWindow.viewportHeight);

  if (sliceState && sliceState.blockTops.length === count) {
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const bottom =
        (sliceState.blockTops[mid] ?? 0) +
        (sliceState.heights[mid] ?? virtualizedChild.estimatedBlockSize);
      if (bottom < startY) lo = mid + 1;
      else hi = mid;
    }
    const firstVis = lo;
    let lastVis = firstVis;
    while (
      lastVis + 1 < count &&
      (sliceState.blockTops[lastVis + 1] ?? 0) <= endY
    ) {
      lastVis += 1;
    }
    const rangeStart = Math.max(0, firstVis - overscanBlocks);
    const rangeEnd = Math.min(count - 1, lastVis + overscanBlocks);
    for (let i = rangeStart; i <= rangeEnd; i += 1) {
      set.add(i);
    }
  } else {
    const approxPerPage = Math.max(
      8,
      Math.ceil(
        (scrollWindow.viewportHeight || 900) /
          Math.max(16, virtualizedChild.estimatedBlockSize)
      ) +
        overscanBlocks * 2
    );
    const estStart = Math.max(
      0,
      Math.floor(startY / Math.max(16, virtualizedChild.estimatedBlockSize)) -
        overscanBlocks
    );
    const estEnd = Math.min(count - 1, estStart + approxPerPage);
    for (let i = estStart; i <= estEnd; i += 1) {
      set.add(i);
    }
  }

  for (const idx of virtualizedChild.retainedIndexes) {
    if (idx >= 0 && idx < count) set.add(idx);
  }
  if (pendingIdx !== undefined && pendingIdx >= 0 && pendingIdx < count) {
    const lo = Math.max(0, pendingIdx - 2);
    const hi = Math.min(count - 1, pendingIdx + 4);
    for (let i = lo; i <= hi; i += 1) {
      set.add(i);
    }
  }

  return Array.from(set).sort((a, b) => a - b);
}

export function executePagedScrollToPath({
  align,
  count,
  editor,
  host,
  latestChild,
  latestState,
  measuredHeights,
  metrics,
  normRoot,
  onScrollWindow,
  path,
  scrollMarginTop,
  setPendingScrollTo,
  syncPagedPlanSnapshot,
}: Readonly<{
  align: 'auto' | 'center' | 'end' | 'start';
  count: number;
  editor: Editor;
  host: HTMLElement | null;
  latestChild: VirtualizedPaginationChildConfig | null;
  latestState: PageSliceState | null;
  measuredHeights: ReadonlyMap<string, number>;
  metrics: ResolvedPageMetrics;
  normRoot: string | undefined;
  onScrollWindow: (nextWin: ScrollWindowMetrics) => void;
  path: Path;
  scrollMarginTop: number;
  setPendingScrollTo: (next: PendingPagedScrollTo) => void;
  syncPagedPlanSnapshot: (forceBump?: boolean) => void;
}>): boolean {
  const index = path[0];
  if (typeof index !== 'number' || index < 0 || index >= count) {
    return false;
  }
  if (!latestChild || !host) return false;
  const childScroll = latestChild.scrollElement;
  const container =
    childScroll && !childScroll.hasAttribute('data-editor-pagination-shell')
      ? childScroll
      : findPaginationScrollContainer(host);

  const rawKey = nodeKey(editor, [index], normRoot);
  const key =
    latestState?.keys[index] ??
    (rawKey !== null && rawKey !== undefined ? String(rawKey) : String(index));

  setPendingScrollTo({
    align,
    attemptsRemaining: 6,
    index,
    key,
    scrollMarginTop,
  });

  const targetTop =
    latestState && index < latestState.blockTops.length
      ? (latestState.blockTops[index] ?? 0)
      : metrics.margins.top + index * latestChild.estimatedBlockSize;
  const targetHeight =
    latestState && index < latestState.heights.length
      ? (latestState.heights[index] ?? latestChild.estimatedBlockSize)
      : latestChild.estimatedBlockSize;

  if (container) {
    const vh = container.clientHeight || 520;
    const hostRect = host.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const zoom = resolveZoomFromRect(host, hostRect);
    const hostOffsetInScroller =
      container.scrollTop + (hostRect.top - containerRect.top);
    const targetOffsetInScroller = hostOffsetInScroller + targetTop * zoom;
    const targetBottomInScroller = targetOffsetInScroller + targetHeight * zoom;
    const curTop = container.scrollTop;
    const visTop = curTop + scrollMarginTop;
    const visBot = curTop + vh;
    let nextScrollTop: number | null = null;
    if (align === 'center' || !measuredHeights.has(key)) {
      nextScrollTop = Math.max(
        0,
        Math.round(
          targetOffsetInScroller -
            Math.max(scrollMarginTop + 16, (vh - targetHeight * zoom) / 2)
        )
      );
    } else if (align === 'start') {
      nextScrollTop = Math.max(
        0,
        Math.round(targetOffsetInScroller - scrollMarginTop - 12)
      );
    } else if (align === 'end') {
      nextScrollTop = Math.max(0, Math.round(targetBottomInScroller - vh + 12));
    } else if (targetOffsetInScroller < visTop) {
      nextScrollTop = Math.max(
        0,
        Math.round(targetOffsetInScroller - scrollMarginTop - 12)
      );
    } else if (targetBottomInScroller > visBot) {
      nextScrollTop = Math.max(0, Math.round(targetBottomInScroller - vh + 12));
    }
    if (nextScrollTop !== null && Math.abs(nextScrollTop - curTop) > 1) {
      setPaginationScrollTop(container, nextScrollTop);
    }
    onScrollWindow(readPaginationScrollMetrics(host, container));
  }

  syncPagedPlanSnapshot(true);
  return true;
}
