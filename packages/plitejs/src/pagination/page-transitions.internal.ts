import type { PageLayoutPage, PageSettings } from './index';
import {
  type ResolvedPageMetrics,
  resolveSectionPageMetrics,
} from './settings.internal';
import {
  EPSILON,
  EXACT_EPSILON,
  FLOW_SPLITTABLE,
  type PageBreakEntry,
} from './slice-types.internal';

export const pageTopOffset = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
): number => pageIndex * metrics.pageStride;

export const pageContentStart = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
): number => pageTopOffset(pageIndex, metrics) + metrics.margins.top;

export const pageContentEnd = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
): number => pageContentStart(pageIndex, metrics) + metrics.contentHeight;

export const totalPagesHeight = (
  pageCountOrPages: number | readonly PageLayoutPage[],
  metrics: ResolvedPageMetrics
): number => {
  if (typeof pageCountOrPages !== 'number') {
    const last = pageCountOrPages.at(-1);

    if (last) return last.top + last.height;

    return metrics.pageHeight;
  }

  const safeCount = Math.max(1, pageCountOrPages);

  return safeCount * metrics.pageHeight + (safeCount - 1) * metrics.pageGap;
};

export const createPageLayoutPage = (
  index: number,
  top: number,
  metrics: ResolvedPageMetrics,
  sectionIndex: number,
  sectionPageIndex: number
): PageLayoutPage =>
  Object.freeze({
    contentRect: Object.freeze({
      height: metrics.contentHeight,
      left: metrics.margins.left,
      top: metrics.margins.top,
      width: metrics.contentWidth,
    }),
    height: metrics.pageHeight,
    index,
    sectionIndex,
    sectionPageIndex,
    top,
    width: metrics.pageWidth,
  });

export const buildUniformPages = (
  pageCount: number,
  metrics: ResolvedPageMetrics
): PageLayoutPage[] => {
  const safeCount = Math.max(1, pageCount);
  const pages = new Array<PageLayoutPage>(safeCount);

  for (let i = 0; i < safeCount; i += 1) {
    pages[i] = createPageLayoutPage(
      i,
      pageTopOffset(i, metrics),
      metrics,
      0,
      i
    );
  }

  return pages;
};

export const updateUniformPages = (
  prevPages: readonly PageLayoutPage[],
  pageCount: number,
  metrics: ResolvedPageMetrics
): PageLayoutPage[] => {
  const safeCount = Math.max(1, pageCount);

  if (prevPages.length === safeCount) {
    return prevPages as PageLayoutPage[];
  }

  if (prevPages.length > safeCount) {
    return prevPages.slice(0, safeCount);
  }

  const next = prevPages.slice();

  for (let i = prevPages.length; i < safeCount; i += 1) {
    next.push(
      createPageLayoutPage(i, pageTopOffset(i, metrics), metrics, 0, i)
    );
  }

  return next;
};

export const shouldTrimTrailingEmptyPage = (
  lastPageIndex: number,
  lastAssignedPage: number,
  lastBlockTop: number,
  lastBlockBottom: number,
  lastBlockTrailingPadding: number,
  lastBlockFlags: number,
  lastPageTop: number,
  lastPageMarginTop: number
): boolean => {
  if (lastPageIndex <= 0) return false;
  if (lastAssignedPage >= lastPageIndex) return false;

  const isSplittable = (lastBlockFlags & FLOW_SPLITTABLE) !== 0;

  if (isSplittable && lastBlockTrailingPadding > 0) {
    const visualBottom = Math.max(
      lastBlockTop,
      lastBlockBottom - lastBlockTrailingPadding
    );

    if (visualBottom <= lastPageTop + lastPageMarginTop + EPSILON) {
      return true;
    }
  }

  return lastBlockBottom <= lastPageTop + EPSILON;
};

export const trimUniformTrailingPageCount = (
  pageCount: number,
  lastAssignedPage: number,
  lastBlockTop: number,
  lastBlockBottom: number,
  lastBlockTrailingPadding: number,
  lastBlockFlags: number,
  metrics: ResolvedPageMetrics
): number => {
  let count = Math.max(1, pageCount);

  while (
    count > 1 &&
    shouldTrimTrailingEmptyPage(
      count - 1,
      lastAssignedPage,
      lastBlockTop,
      lastBlockBottom,
      lastBlockTrailingPadding,
      lastBlockFlags,
      pageTopOffset(count - 1, metrics),
      metrics.margins.top
    )
  ) {
    count -= 1;
  }

  return count;
};

export const sameBreakEntry = (
  left: PageBreakEntry | undefined,
  right: PageBreakEntry | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.index === right.index &&
    left.key === right.key &&
    left.pageIndex === right.pageIndex &&
    Boolean(left.allowNegative) === Boolean(right.allowNegative) &&
    Math.abs(left.appliedMarginTop - right.appliedMarginTop) <= EXACT_EPSILON &&
    Math.abs(left.extraPush - right.extraPush) <= EXACT_EPSILON
  );
};

export const sameMetrics = (
  left: ResolvedPageMetrics,
  right: ResolvedPageMetrics
): boolean =>
  left.pageWidth === right.pageWidth &&
  left.pageHeight === right.pageHeight &&
  left.pageGap === right.pageGap &&
  left.margins.top === right.margins.top &&
  left.margins.right === right.margins.right &&
  left.margins.bottom === right.margins.bottom &&
  left.margins.left === right.margins.left;

/**
 * Determine whether transitioning from `fromSection` to `toSection` requires a
 * page break: either an explicit non-continuous break type OR a geometry change
 * (sheet size, orientation, or margins) that cannot share the current sheet.
 */
export const sectionTransitionForcesPageBreak = (
  settings: PageSettings | undefined,
  fromSection: number,
  toSection: number,
  getSectionMetrics: (sectionIndex: number) => ResolvedPageMetrics
): boolean => {
  const sections = settings?.sections;

  if (!sections || toSection <= fromSection) return false;
  for (let s = fromSection + 1; s <= toSection; s += 1) {
    const breakType = sections[s]?.breakType ?? 'nextPage';

    if (breakType !== 'continuous') return true;
  }

  return !sameMetrics(
    getSectionMetrics(fromSection),
    getSectionMetrics(toSection)
  );
};

/**
 * Compute the effective section break type across a section jump
 * (`oddPage` / `evenPage` take precedence over `nextPage` / `continuous`).
 */
export const resolveEffectiveTransitionBreakType = (
  settings: PageSettings | undefined,
  fromSection: number,
  toSection: number
): 'continuous' | 'evenPage' | 'nextPage' | 'oddPage' => {
  const sections = settings?.sections;

  if (!sections || toSection <= fromSection) return 'nextPage';
  let result: 'continuous' | 'evenPage' | 'nextPage' | 'oddPage' = 'continuous';

  for (let s = fromSection + 1; s <= toSection; s += 1) {
    const bt = sections[s]?.breakType ?? 'nextPage';

    if (bt === 'oddPage' || bt === 'evenPage') {
      result = bt;
    } else if (bt === 'nextPage' && result === 'continuous') {
      result = 'nextPage';
    }
  }

  return result;
};

export const createSectionMetricsLookup = (
  metrics: ResolvedPageMetrics,
  settings?: PageSettings
): ((sectionIndex: number) => ResolvedPageMetrics) => {
  const sections =
    settings?.sections && settings.sections.length > 0
      ? settings.sections
      : undefined;

  if (!sections || !settings) {
    return () => metrics;
  }

  const cache: ResolvedPageMetrics[] = [];

  return (sectionIndex: number): ResolvedPageMetrics => {
    const cached = cache[sectionIndex];

    if (cached) return cached;
    const resolved = resolveSectionPageMetrics(
      settings,
      sectionIndex,
      metrics.pageGap
    );

    cache[sectionIndex] = resolved;

    return resolved;
  };
};
