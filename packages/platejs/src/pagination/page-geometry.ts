import {
  type BlockFlowHints,
  PAGE_OVERLAY_OVERSCAN,
  PAGE_OVERLAY_WINDOW_THRESHOLD,
} from './flow-types';
import {
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PageRect,
  type PageSettings,
  type ResolvedPageMetrics,
  resolvePageMetrics,
} from './page-settings';

export function blockFlowFlags(hints: BlockFlowHints): number {
  return (
    (hints.pageBreakBefore ? 1 : 0) |
    (hints.keepWithNext ? 2 : 0) |
    (hints.keepLinesTogether ? 4 : 0) |
    (hints.pageBreakAfter ? 8 : 0)
  );
}

export function flowHintsFromFlags(flags: number): BlockFlowHints {
  return {
    ...(flags & 1 ? { pageBreakBefore: true } : {}),
    ...(flags & 2 ? { keepWithNext: true } : {}),
    ...(flags & 4 ? { keepLinesTogether: true } : {}),
    ...(flags & 8 ? { pageBreakAfter: true } : {}),
  };
}

export function createPageLayoutPage(
  index: number,
  top: number,
  metrics: ResolvedPageMetrics,
  sectionIndex = 0,
  sectionPageIndex = index
): PageLayoutPage {
  const contentRect: PageRect = Object.freeze({
    height: metrics.contentHeight,
    left: metrics.margins.left,
    top: metrics.margins.top,
    width: metrics.contentWidth,
  });
  return Object.freeze({
    bodyRect: contentRect,
    contentRect,
    height: metrics.pageHeight,
    index,
    sectionIndex,
    sectionPageIndex,
    top,
    width: metrics.pageWidth,
  });
}

export function totalPagesHeight(
  pages: readonly PageLayoutPage[],
  metrics: ResolvedPageMetrics
): number {
  const last = pages.at(-1);
  if (!last) return metrics.pageHeight;
  return last.top + last.height;
}

export function buildInitialPageLayoutSnapshot(
  pageCount: number,
  settings: PageSettings,
  pageGap: number
): PageLayoutSnapshot {
  const metrics = resolvePageMetrics(settings, pageGap);
  const count = Math.max(1, pageCount);
  const pages: PageLayoutPage[] = [];
  for (let i = 0; i < count; i += 1) {
    pages.push(createPageLayoutPage(i, i * metrics.pageStride, metrics, 0, i));
  }
  return Object.freeze({
    converged: true,
    iterations: 1,
    pageCount: count,
    pageGap: metrics.pageGap,
    pages: Object.freeze(pages),
    settled: true,
    settings,
  });
}

export function findPageRangeInBounds(
  pages: readonly PageLayoutPage[],
  startY: number,
  endY: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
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
}

export function findVisiblePageRange(
  pages: readonly PageLayoutPage[],
  scrollTop: number,
  viewportHeight: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
  const count = pages.length;
  if (count === 0) return { endIndex: -1, startIndex: 0 };
  if (count <= PAGE_OVERLAY_WINDOW_THRESHOLD) {
    return { endIndex: count - 1, startIndex: 0 };
  }
  const startY = Math.max(0, scrollTop);
  const endY = startY + Math.max(1, viewportHeight);
  return findPageRangeInBounds(pages, startY, endY, overscan);
}
