import type {
  PageColumns,
  PageLayoutPage,
  PageLayoutSnapshot,
  PageMargins,
  PagePreset,
  PageSectionSettings,
  PageSettings,
  PageSizePx,
  PageStoryRoots,
} from './index';

export const DEFAULT_PAGE_GAP = 24;

export const DEFAULT_PAGE_SETTINGS: PageSettings = Object.freeze({
  margins: 72,
  preset: 'letter',
});

const PAGE_PRESET_SIZES: Record<
  PagePreset,
  Readonly<{ height: number; width: number }>
> = {
  a4: { height: 1123, width: 794 },
  letter: { height: 1056, width: 816 },
};

export type NormalizedPageMargins = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

export type ResolvedPageMetrics = Readonly<{
  contentHeight: number;
  contentWidth: number;
  margins: NormalizedPageMargins;
  pageGap: number;
  pageHeight: number;
  pageStride: number;
  pageWidth: number;
}>;

export type SlicerBlockInput = Readonly<{
  collapsedMarginTop: number;
  height: number;
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  key: string;
  pageBreakBefore?: boolean;
  /** True for tables that split row-by-row from their starting page rather than pushing whole. */
  splittable?: boolean;
  /** Empty trailing wrapper padding below the block's last visible row/line (for example table wrapper `pb-*`). */
  trailingPadding?: number;
}>;

export type PageBreakEntry = Readonly<{
  appliedMarginTop: number;
  extraPush: number;
  index: number;
  key: string;
  pageIndex: number;
}>;

export type PageSliceWork = Readonly<{
  blocksVisited: number;
  breaksWritten: number;
  copiedSuffix: number;
}>;

export type PageSliceState = {
  blockPages: number[];
  blockTops: number[];
  breaksByKey: Map<string, PageBreakEntry>;
  collapsedMargins: number[];
  flowFlags: number[];
  heights: number[];
  keys: string[];
  metrics: ResolvedPageMetrics;
  pageCount: number;
  pages: PageLayoutPage[];
  settings?: PageSettings;
  trailingPaddings?: number[];
  work: PageSliceWork;
};

export type TableRowCellSpan = Readonly<{
  colSpan?: number;
  rowSpan?: number;
}>;

const MAX_REPEATED_HEADER_CONTENT_SHARE = 0.5;

type TableRowBreakEntry = Readonly<{
  gapHeight: number;
  repeatHeaderCount: number;
}>;

export type TableBreakSliceInput = Readonly<{
  basePageIndex?: number;
  basePageTop?: number;
  blockTop: number;
  firstRowOffset: number;
  groupStartRow: readonly number[];
  pinnedHeaderRowCount?: number;
  rowHeights: readonly number[];
  rowKeys: ReadonlyArray<string | null>;
}>;

export type TableBreakSliceResult = Readonly<{
  addedHeight: number;
  breaks: Map<string, TableRowBreakEntry>;
  effectivePinnedHeaderRows: number;
  repeatedHeaderHeight: number;
}>;

const EPSILON = 0.5;
const EXACT_EPSILON = 1e-6;
const FLOW_PAGE_BREAK_BEFORE = 1;
const FLOW_KEEP_WITH_NEXT = 2;
const FLOW_KEEP_LINES_TOGETHER = 4;
const FLOW_SPLITTABLE = 8;

export const blockFlowFlags = (
  item: Pick<
    SlicerBlockInput,
    'keepLinesTogether' | 'keepWithNext' | 'pageBreakBefore' | 'splittable'
  >
): number =>
  (item.pageBreakBefore ? FLOW_PAGE_BREAK_BEFORE : 0) |
  (item.keepWithNext ? FLOW_KEEP_WITH_NEXT : 0) |
  (item.keepLinesTogether ? FLOW_KEEP_LINES_TOGETHER : 0) |
  (item.splittable ? FLOW_SPLITTABLE : 0);

export const flowHintsFromFlags = (
  flags: number
): Pick<
  SlicerBlockInput,
  'keepLinesTogether' | 'keepWithNext' | 'pageBreakBefore' | 'splittable'
> => ({
  ...(flags & FLOW_KEEP_LINES_TOGETHER ? { keepLinesTogether: true } : {}),
  ...(flags & FLOW_KEEP_WITH_NEXT ? { keepWithNext: true } : {}),
  ...(flags & FLOW_PAGE_BREAK_BEFORE ? { pageBreakBefore: true } : {}),
  ...(flags & FLOW_SPLITTABLE ? { splittable: true } : {}),
});

export const normalizePageMargins = (
  margins: PageMargins
): NormalizedPageMargins =>
  typeof margins === 'number'
    ? {
        bottom: margins,
        left: margins,
        right: margins,
        top: margins,
      }
    : {
        bottom: margins.bottom,
        left: margins.left,
        right: margins.right,
        top: margins.top,
      };

export const resolvePageMetrics = (
  settings: PageSettings,
  pageGap = DEFAULT_PAGE_GAP
): ResolvedPageMetrics => {
  const baseSize = settings.size
    ? { height: settings.size.heightPx, width: settings.size.widthPx }
    : PAGE_PRESET_SIZES[settings.preset];
  const size =
    settings.orientation === 'landscape' && baseSize.height > baseSize.width
      ? { height: baseSize.width, width: baseSize.height }
      : settings.orientation === 'portrait' && baseSize.width > baseSize.height
        ? { height: baseSize.width, width: baseSize.height }
        : baseSize;
  const margins = normalizePageMargins(settings.margins);
  const safeGap =
    Number.isFinite(pageGap) && pageGap >= 0 ? pageGap : DEFAULT_PAGE_GAP;

  return {
    contentHeight: Math.max(1, size.height - margins.top - margins.bottom),
    contentWidth: Math.max(1, size.width - margins.left - margins.right),
    margins,
    pageGap: safeGap,
    pageHeight: size.height,
    pageStride: size.height + safeGap,
    pageWidth: size.width,
  };
};

export const resolveSectionPageMetrics = (
  settings: PageSettings,
  sectionIndex: number,
  pageGap = DEFAULT_PAGE_GAP
): ResolvedPageMetrics => {
  const section = settings.sections?.[sectionIndex];

  if (!section) {
    return resolvePageMetrics(settings, pageGap);
  }

  const baseSize = section.size
    ? { height: section.size.heightPx, width: section.size.widthPx }
    : section.preset
      ? PAGE_PRESET_SIZES[section.preset]
      : settings.size
        ? { height: settings.size.heightPx, width: settings.size.widthPx }
        : PAGE_PRESET_SIZES[settings.preset];
  const orientation = section.orientation ?? settings.orientation;
  const size =
    orientation === 'landscape' && baseSize.height > baseSize.width
      ? { height: baseSize.width, width: baseSize.height }
      : orientation === 'portrait' && baseSize.width > baseSize.height
        ? { height: baseSize.width, width: baseSize.height }
        : baseSize;
  const margins = normalizePageMargins(section.margins ?? settings.margins);
  const safeGap =
    Number.isFinite(pageGap) && pageGap >= 0 ? pageGap : DEFAULT_PAGE_GAP;

  return {
    contentHeight: Math.max(1, size.height - margins.top - margins.bottom),
    contentWidth: Math.max(1, size.width - margins.left - margins.right),
    margins,
    pageGap: safeGap,
    pageHeight: size.height,
    pageStride: size.height + safeGap,
    pageWidth: size.width,
  };
};

export const pageTopOffset = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
) => pageIndex * metrics.pageStride;

export const pageContentStart = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
) => pageTopOffset(pageIndex, metrics) + metrics.margins.top;

export const pageContentEnd = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
) => pageContentStart(pageIndex, metrics) + metrics.contentHeight;

export const totalPagedHeight = (
  pageCount: number,
  metrics: ResolvedPageMetrics
) => {
  const count = Math.max(1, pageCount);

  return count * metrics.pageHeight + (count - 1) * metrics.pageGap;
};

export const totalPagesHeight = (
  pages: readonly PageLayoutPage[],
  fallbackMetrics: ResolvedPageMetrics
): number => {
  const last = pages.at(-1);

  return last ? last.top + last.height : fallbackMetrics.pageHeight;
};

const createPageLayoutPage = (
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

const layoutPageContentStart = (page: PageLayoutPage) =>
  page.top + page.contentRect.top;

const layoutPageContentEnd = (page: PageLayoutPage) =>
  page.top + page.contentRect.top + page.contentRect.height;

const buildUniformPages = (
  pageCount: number,
  metrics: ResolvedPageMetrics
): PageLayoutPage[] =>
  Array.from({ length: Math.max(1, pageCount) }, (_, index) =>
    createPageLayoutPage(
      index,
      pageTopOffset(index, metrics),
      metrics,
      0,
      index
    )
  );

const updateUniformPages = (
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

  const nextPages = prevPages.slice();

  for (let index = prevPages.length; index < safeCount; index += 1) {
    nextPages.push(
      createPageLayoutPage(
        index,
        pageTopOffset(index, metrics),
        metrics,
        0,
        index
      )
    );
  }

  return nextPages;
};

const isSplittableFlowFlags = (flags: number): boolean =>
  (flags & FLOW_SPLITTABLE) !== 0 && (flags & FLOW_KEEP_LINES_TOGETHER) === 0;

const shouldTrimTrailingEmptyPage = (
  lastVisualBottom: number,
  lastSplittable: boolean,
  trailingPageTop: number,
  prevPageContentEnd: number | undefined
): boolean =>
  lastVisualBottom <= trailingPageTop + EPSILON ||
  (lastSplittable &&
    prevPageContentEnd !== undefined &&
    lastVisualBottom <= prevPageContentEnd + EPSILON);

const trimUniformTrailingPageCount = (
  initialPageCount: number,
  lastAssignedPage: number,
  lastTop: number,
  lastBottom: number,
  lastTrailingPadding: number,
  lastFlags: number,
  metrics: ResolvedPageMetrics
): number => {
  let pageCount = initialPageCount;
  const lastVisualBottom = Math.max(lastTop, lastBottom - lastTrailingPadding);
  const lastSplittable = isSplittableFlowFlags(lastFlags);

  while (pageCount > 1 && lastAssignedPage < pageCount - 1) {
    if (
      !shouldTrimTrailingEmptyPage(
        lastVisualBottom,
        lastSplittable,
        pageTopOffset(pageCount - 1, metrics),
        pageContentEnd(pageCount - 2, metrics)
      )
    ) {
      break;
    }
    pageCount -= 1;
  }

  return pageCount;
};

const sameBreakEntry = (
  left: PageBreakEntry | undefined,
  right: PageBreakEntry | undefined
) =>
  left !== undefined &&
  right !== undefined &&
  left.pageIndex === right.pageIndex &&
  Math.abs(left.appliedMarginTop - right.appliedMarginTop) <= EXACT_EPSILON;

const sameMetrics = (left: ResolvedPageMetrics, right: ResolvedPageMetrics) =>
  left.pageWidth === right.pageWidth &&
  left.pageHeight === right.pageHeight &&
  left.pageGap === right.pageGap &&
  left.margins.top === right.margins.top &&
  left.margins.right === right.margins.right &&
  left.margins.bottom === right.margins.bottom &&
  left.margins.left === right.margins.left;

const shouldPushForKeepWithNext = (
  items: readonly SlicerBlockInput[],
  index: number,
  naturalTop: number,
  height: number,
  limit: number,
  contentHeight: number,
  sectionIndex: number,
  nextSectionAfter: (blockIndex: number, fromSection: number) => number,
  sectionTransitionForcesPageBreak: (
    fromSection: number,
    toSection: number
  ) => boolean
): boolean => {
  const first = items[index];

  if (!first?.keepWithNext) return false;

  let groupHeight = height;
  let currentIdx = index;
  let currentSection = sectionIndex;

  while (currentIdx + 1 < items.length) {
    const curr = items[currentIdx];

    if (!curr?.keepWithNext || (curr.splittable && !curr.keepLinesTogether)) {
      break;
    }

    const nextIdx = currentIdx + 1;
    const nextItem = items[nextIdx];

    if (
      !nextItem ||
      nextItem.pageBreakBefore ||
      (nextItem.splittable && !nextItem.keepLinesTogether)
    ) {
      break;
    }

    const nextSection = nextSectionAfter(nextIdx, currentSection);

    if (sectionTransitionForcesPageBreak(currentSection, nextSection)) {
      break;
    }

    const nextHeight = Math.max(0, nextItem.height);
    const candidateHeight =
      groupHeight + nextItem.collapsedMarginTop + nextHeight;

    if (candidateHeight > contentHeight + EPSILON) {
      break;
    }

    groupHeight = candidateHeight;
    currentIdx = nextIdx;
    currentSection = nextSection;

    if (naturalTop + groupHeight > limit + EPSILON) {
      return true;
    }
  }

  return false;
};

const NO_SECTION_TRANSITION = (_blockIndex: number, fromSection: number) =>
  fromSection;
const NO_SECTION_BREAK = () => false;

/**
 * Compute full page assignments and inter-block breaks for a flat sequence of
 * top-level blocks. Supports per-section page geometry (N+1 OOXML sections for
 * N breaks), `pageBreakBefore`, and `keepWithNext` paragraph flow. Oversized
 * indivisible blocks remain at the start of their page, advance `pageIndex`
 * across every page they span, and force the next block onto content start if
 * it would otherwise land in a bottom margin, inter-page gutter, or header band.
 */
export const computePageBreaks = (
  items: readonly SlicerBlockInput[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings
): PageSliceState => {
  const count = items.length;
  const keys = new Array<string>(count);
  const heights = new Array<number>(count);
  const collapsedMargins = new Array<number>(count);
  const flowFlags = new Array<number>(count);
  const trailingPaddings = new Array<number>(count);
  const blockPages = new Array<number>(count);
  const blockTops = new Array<number>(count);
  const breaksByKey = new Map<string, PageBreakEntry>();

  const sections = settings?.sections;
  const hasSections = Boolean(sections && sections.length > 0);
  const { pageGap } = metrics;
  const sectionMetricsList: ResolvedPageMetrics[] =
    hasSections && settings && sections
      ? sections.map((_, sIdx) =>
          resolveSectionPageMetrics(settings, sIdx, pageGap)
        )
      : [metrics];
  const getSectionMetrics = (sIdx: number): ResolvedPageMetrics =>
    sectionMetricsList[sIdx] ?? sectionMetricsList[0] ?? metrics;

  const nextSectionAfter = (
    blockIndex: number,
    fromSection: number
  ): number => {
    if (!sections || sections.length <= 1) return fromSection;
    let s = fromSection;

    while (s < sections.length - 1) {
      const boundary = sections[s]?.afterBlockIndex;

      if (boundary === undefined || blockIndex <= boundary) break;
      s += 1;
    }

    return s;
  };

  const sectionTransitionForcesPageBreak = (
    fromSection: number,
    toSection: number
  ): boolean => {
    if (!sections || toSection <= fromSection) return false;
    const prevM = getSectionMetrics(fromSection);

    for (let s = fromSection + 1; s <= toSection; s += 1) {
      const bt = sections[s]?.breakType;
      const nextM = getSectionMetrics(s);

      if (bt !== 'continuous' || !sameMetrics(prevM, nextM)) {
        return true;
      }
    }

    return false;
  };

  const firstPage = createPageLayoutPage(0, 0, getSectionMetrics(0), 0, 0);
  const pages: PageLayoutPage[] = [firstPage];

  const getPageAt = (index: number): PageLayoutPage =>
    pages[index] ?? firstPage;

  const ensurePage = (
    targetPageIdx: number,
    sIdx: number,
    sPageIdx: number,
    pageMetrics: ResolvedPageMetrics
  ): PageLayoutPage => {
    while (pages.length <= targetPageIdx) {
      const nextIdx = pages.length;
      const prevPage = pages[nextIdx - 1];
      const top = prevPage ? prevPage.top + prevPage.height + pageGap : 0;
      const isTarget = nextIdx === targetPageIdx;
      const m = isTarget
        ? pageMetrics
        : prevPage
          ? getSectionMetrics(prevPage.sectionIndex)
          : pageMetrics;
      const sec = isTarget ? sIdx : prevPage ? prevPage.sectionIndex : sIdx;
      const secPage = isTarget
        ? sPageIdx
        : prevPage
          ? prevPage.sectionPageIndex + 1
          : 0;

      pages.push(createPageLayoutPage(nextIdx, top, m, sec, secPage));
    }

    return getPageAt(targetPageIdx);
  };

  let sectionIndex = 0;
  let sectionPageIndex = 0;
  let pageIndex = 0;
  let cursorY = layoutPageContentStart(firstPage);
  let pageHasContent = false;

  for (let i = 0; i < count; i++) {
    const item = items[i];

    if (!item) continue;

    const targetSection = nextSectionAfter(i, sectionIndex);
    let sectionForcedNewPage = false;

    if (targetSection > sectionIndex && sections) {
      const prevSection = sectionIndex;
      const prevMetrics = getSectionMetrics(prevSection);
      const nextMetrics = getSectionMetrics(targetSection);
      const targetBreakType = sections[targetSection]?.breakType;
      const isContinuous =
        targetBreakType === 'continuous' &&
        !sectionTransitionForcesPageBreak(prevSection, targetSection);

      if (isContinuous) {
        sectionIndex = targetSection;
        sectionPageIndex = 0;
        const currentPage = getPageAt(pageIndex);

        pages[pageIndex] = createPageLayoutPage(
          currentPage.index,
          currentPage.top,
          nextMetrics,
          sectionIndex,
          sectionPageIndex
        );
      } else if (i === 0) {
        sectionIndex = targetSection;
        sectionPageIndex = 0;
        if (targetBreakType === 'evenPage') {
          pageIndex = 1;
          ensurePage(pageIndex, sectionIndex, sectionPageIndex, nextMetrics);
        } else {
          pages[0] = createPageLayoutPage(
            0,
            0,
            nextMetrics,
            sectionIndex,
            sectionPageIndex
          );
        }
        cursorY = layoutPageContentStart(getPageAt(pageIndex));
        pageHasContent = false;
      } else {
        let nextPageIndex = pageHasContent ? pageIndex + 1 : pageIndex;

        if (targetBreakType === 'oddPage') {
          while ((nextPageIndex + 1) % 2 !== 1) {
            ensurePage(
              nextPageIndex,
              prevSection,
              sectionPageIndex + (nextPageIndex - pageIndex),
              prevMetrics
            );
            nextPageIndex += 1;
          }
        } else if (targetBreakType === 'evenPage') {
          while ((nextPageIndex + 1) % 2 !== 0) {
            ensurePage(
              nextPageIndex,
              prevSection,
              sectionPageIndex + (nextPageIndex - pageIndex),
              prevMetrics
            );
            nextPageIndex += 1;
          }
        }

        sectionIndex = targetSection;
        sectionPageIndex = 0;
        pageIndex = nextPageIndex;

        if (pageIndex < pages.length) {
          const existing = getPageAt(pageIndex);

          pages[pageIndex] = createPageLayoutPage(
            existing.index,
            existing.top,
            nextMetrics,
            sectionIndex,
            sectionPageIndex
          );
        } else {
          ensurePage(pageIndex, sectionIndex, sectionPageIndex, nextMetrics);
        }
        pageHasContent = false;
        sectionForcedNewPage = true;
      }
    }

    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;

    keys[i] = item.key;
    heights[i] = height;
    collapsedMargins[i] = collapsedMarginTop;
    flowFlags[i] = blockFlowFlags(item);
    trailingPaddings[i] = Math.max(0, item.trailingPadding ?? 0);

    const currentPage = getPageAt(pageIndex);
    const currentMetrics = getSectionMetrics(sectionIndex);
    const naturalTop = cursorY + collapsedMarginTop;
    const startOfPage = layoutPageContentStart(currentPage);
    const limit = layoutPageContentEnd(currentPage);
    const isIndivisible = !item.splittable || Boolean(item.keepLinesTogether);
    const shouldAdvancePage =
      i > 0 &&
      naturalTop > startOfPage + EPSILON &&
      (Boolean(item.pageBreakBefore) ||
        (isIndivisible &&
          (naturalTop + height > limit + EPSILON ||
            shouldPushForKeepWithNext(
              items,
              i,
              naturalTop,
              height,
              limit,
              currentMetrics.contentHeight,
              sectionIndex,
              nextSectionAfter,
              sectionTransitionForcesPageBreak
            ))));

    if (i > 0 && (sectionForcedNewPage || naturalTop < startOfPage - EPSILON)) {
      // Section break or previous oversized block ending inside bottom margin,
      // inter-page gutter, or header band; push cleanly to content start.
      const extraPush = startOfPage - naturalTop;

      breaksByKey.set(item.key, {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });
      blockPages[i] = pageIndex;
      blockTops[i] = startOfPage;
      cursorY = startOfPage + height;
    } else if (shouldAdvancePage) {
      pageIndex += 1;
      sectionPageIndex += 1;
      const nextPage = ensurePage(
        pageIndex,
        sectionIndex,
        sectionPageIndex,
        currentMetrics
      );
      const targetTop = layoutPageContentStart(nextPage);
      const extraPush = targetTop - naturalTop;

      breaksByKey.set(item.key, {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });
      blockPages[i] = pageIndex;
      blockTops[i] = targetTop;
      cursorY = targetTop + height;
    } else {
      blockPages[i] = pageIndex;
      blockTops[i] = naturalTop;
      cursorY = naturalTop + height;
    }

    pageHasContent = true;

    while (cursorY > layoutPageContentEnd(getPageAt(pageIndex)) + EPSILON) {
      pageIndex += 1;
      sectionPageIndex += 1;
      const nextPage = ensurePage(
        pageIndex,
        sectionIndex,
        sectionPageIndex,
        currentMetrics
      );

      pageHasContent = cursorY > nextPage.top + EPSILON;
    }
  }

  // If the final block's visible content (excluding empty trailing wrapper
  // padding such as a table's bottom gutter) ended before a trailing page, keep
  // only pages that actually contain content.
  if (count > 0) {
    const lastIdx = count - 1;
    const lastAssignedPage = blockPages[lastIdx] ?? 0;
    const lastVisualBottom = Math.max(
      blockTops[lastIdx] ?? 0,
      cursorY - (trailingPaddings[lastIdx] ?? 0)
    );
    const lastSplittable = isSplittableFlowFlags(flowFlags[lastIdx] ?? 0);

    while (pages.length > 1 && lastAssignedPage < pages.length - 1) {
      const trailingPage = pages.at(-1);
      const prevPage = pages.at(-2);

      if (
        !shouldTrimTrailingEmptyPage(
          lastVisualBottom,
          lastSplittable,
          trailingPage?.top ?? 0,
          prevPage ? layoutPageContentEnd(prevPage) : undefined
        )
      ) {
        break;
      }
      pages.pop();
    }
  }

  const pageCount = Math.max(1, pages.length);

  return {
    blockPages,
    blockTops,
    breaksByKey,
    collapsedMargins,
    flowFlags,
    heights,
    keys,
    metrics: getSectionMetrics(0),
    pageCount,
    pages,
    ...(settings !== undefined ? { settings } : {}),
    trailingPaddings,
    work: {
      blocksVisited: count,
      breaksWritten: breaksByKey.size,
      copiedSuffix: 0,
    },
  };
};

/**
 * Incrementally update an existing `PageSliceState` for a sorted list of dirty
 * indices. Reuses `prev` in place when lengths match (zero linear suffix copy)
 * and converges by shifted index matched on stable `NodeKey` when blocks are
 * inserted, split, merged, or deleted.
 */
export type IncrementalPageBreakOptions = Readonly<{
  /**
   * When true, caller guarantees all blocks strictly before the earliest dirty
   * index kept identical keys and flow flags (for example, derived directly
   * from commit deltas + `HeightMap`), avoiding an O(start) prefix scan.
   */
  trustedPrefix?: boolean;
}>;

export const computeIncrementalPageBreaks = (
  prev: PageSliceState | null,
  items: readonly SlicerBlockInput[],
  dirtyIndices: readonly number[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings,
  options?: IncrementalPageBreakOptions
): PageSliceState => {
  const effectiveMetrics =
    settings?.sections && settings.sections.length > 0
      ? resolveSectionPageMetrics(settings, 0, metrics.pageGap)
      : metrics;
  const settingsChanged =
    (prev?.settings !== undefined || settings !== undefined) &&
    (!prev?.settings ||
      !settings ||
      !samePageSettings(prev.settings, settings));

  if (
    !prev ||
    !sameMetrics(prev.metrics, effectiveMetrics) ||
    settingsChanged ||
    dirtyIndices.length === 0
  ) {
    return computePageBreaks(items, metrics, settings);
  }

  const nextCount = items.length;
  const prevCount = prev.keys.length;

  if (nextCount === 0) {
    return {
      blockPages: [],
      blockTops: [],
      breaksByKey: new Map(),
      collapsedMargins: [],
      flowFlags: [],
      heights: [],
      keys: [],
      metrics: effectiveMetrics,
      pageCount: 1,
      pages: [createPageLayoutPage(0, 0, effectiveMetrics, 0, 0)],
      ...(settings !== undefined ? { settings } : {}),
      trailingPaddings: [],
      work: {
        blocksVisited: 0,
        breaksWritten: prev.breaksByKey.size,
        copiedSuffix: 0,
      },
    };
  }

  // Normalize and clamp dirty indices in ascending order.
  const sortedDirty = Array.from(
    new Set(
      dirtyIndices.map((idx) => Math.max(0, Math.min(idx, nextCount - 1)))
    )
  ).sort((a, b) => a - b);

  const deltaLen = nextCount - prevCount;

  // O(1) unchanged fast path: same length, same keys, same flowFlags, and both
  // height and collapsedMarginTop (at dirty index and its next sibling) match `prev`.
  if (deltaLen === 0) {
    let allUnchanged = true;
    let visited = 0;

    for (const idx of sortedDirty) {
      visited += 1;
      const item = items[idx];

      if (!item) continue;
      const nextMargin = item.collapsedMarginTop;
      const prevHeight = prev.heights[idx] ?? 0;
      const prevMargin = prev.collapsedMargins[idx] ?? 0;
      const nextFlags = blockFlowFlags(item);
      const prevFlags = prev.flowFlags[idx] ?? 0;
      const nextTrailing = Math.max(0, item.trailingPadding ?? 0);
      const prevTrailing = prev.trailingPaddings?.[idx] ?? 0;

      if (
        prev.keys[idx] !== item.key ||
        nextFlags !== prevFlags ||
        Math.abs(Math.max(0, item.height) - prevHeight) > EXACT_EPSILON ||
        Math.abs(nextMargin - prevMargin) > EXACT_EPSILON ||
        Math.abs(nextTrailing - prevTrailing) > EXACT_EPSILON
      ) {
        allUnchanged = false;
        break;
      }

      if (idx + 1 < nextCount) {
        const sibling = items[idx + 1];
        const prevSiblingMargin = prev.collapsedMargins[idx + 1] ?? 0;
        const prevSiblingFlags = prev.flowFlags[idx + 1] ?? 0;

        if (
          !sibling ||
          prev.keys[idx + 1] !== sibling.key ||
          blockFlowFlags(sibling) !== prevSiblingFlags ||
          Math.abs(sibling.collapsedMarginTop - prevSiblingMargin) >
            EXACT_EPSILON
        ) {
          allUnchanged = false;
          break;
        }
      }
    }

    if (allUnchanged) {
      prev.work = {
        blocksVisited: visited,
        breaksWritten: 0,
        copiedSuffix: 0,
      };
      return prev;
    }
  }

  // Multi-section documents can change variable sheet tops and odd/even parity
  // downstream of an edit; recompute exact per-section layout when blocks change.
  if (settings?.sections && settings.sections.length > 1) {
    return computePageBreaks(items, metrics, settings);
  }

  let start = sortedDirty[0] ?? 0;
  const maxDirty = sortedDirty.at(-1) ?? start;

  // Step back across any preceding keepWithNext chain so resizing/editing a
  // follower re-evaluates whether the kept-with block moves with it.
  while (
    start > 0 &&
    (((prev.flowFlags[start - 1] ?? 0) & FLOW_KEEP_WITH_NEXT) !== 0 ||
      Boolean(items[start - 1]?.keepWithNext))
  ) {
    start -= 1;
  }

  if (start > prevCount) {
    return computePageBreaks(items, metrics, settings);
  }

  // Verify prefix integrity up to `start` BEFORE mutating `prev`; if keys or
  // flow hints before `start` shifted, fall back to a clean full slice from 0.
  if (options?.trustedPrefix) {
    if (start > 0) {
      const boundary = items[start - 1];

      if (
        !boundary ||
        prev.keys[start - 1] !== boundary.key ||
        (prev.flowFlags[start - 1] ?? 0) !== blockFlowFlags(boundary)
      ) {
        return computePageBreaks(items, metrics, settings);
      }
    }
  } else {
    for (let i = 0; i < Math.min(start, prevCount); i++) {
      const item = items[i];

      if (
        !item ||
        prev.keys[i] !== item.key ||
        (prev.flowFlags[i] ?? 0) !== blockFlowFlags(item)
      ) {
        return computePageBreaks(items, metrics, settings);
      }
    }
  }

  let breaksWritten = 0;
  let pageIndex = start === 0 ? 0 : (prev.blockPages[start - 1] ?? 0);
  let cursorY =
    start === 0
      ? pageContentStart(0, effectiveMetrics)
      : (prev.blockTops[start - 1] ?? 0) + (prev.heights[start - 1] ?? 0);

  if (start > 0) {
    while (cursorY > pageContentEnd(pageIndex, effectiveMetrics) + EPSILON) {
      pageIndex += 1;
    }
  }

  let blocksVisited = 0;
  let convergedAt = -1;
  let convergedDeltaPages = 0;
  const allowConstantPageShift =
    !settings?.differentOddEven &&
    (!settings?.sections || settings.sections.length <= 1);

  // For same-length edits, mutate `prev` arrays directly in-place (zero O(N) copy).
  // For length-changing edits, collect the rewritten window then splice only on
  // convergence or grow to `nextCount`.
  const inPlace = deltaLen === 0;
  const nextKeys = inPlace ? prev.keys : new Array<string>(nextCount);
  const nextHeights = inPlace ? prev.heights : new Array<number>(nextCount);
  const nextMargins = inPlace
    ? prev.collapsedMargins
    : new Array<number>(nextCount);
  const nextFlowFlags = inPlace ? prev.flowFlags : new Array<number>(nextCount);
  const nextTrailingPaddings =
    inPlace && prev.trailingPaddings
      ? prev.trailingPaddings
      : new Array<number>(nextCount);
  const nextPages = inPlace ? prev.blockPages : new Array<number>(nextCount);
  const nextTops = inPlace ? prev.blockTops : new Array<number>(nextCount);

  if (!inPlace || !prev.trailingPaddings) {
    for (let i = 0; i < start; i++) {
      if (!inPlace) {
        nextKeys[i] = prev.keys[i] ?? '';
        nextHeights[i] = prev.heights[i] ?? 0;
        nextMargins[i] = prev.collapsedMargins[i] ?? 0;
        nextFlowFlags[i] = prev.flowFlags[i] ?? 0;
        nextPages[i] = prev.blockPages[i] ?? 0;
        nextTops[i] = prev.blockTops[i] ?? 0;
      }
      nextTrailingPaddings[i] = prev.trailingPaddings?.[i] ?? 0;
    }
  }

  const overwrittenOldKeys = new Set<string>();
  const seenNewKeys = new Set<string>();

  for (let i = start; i < nextCount; i++) {
    blocksVisited += 1;
    const item = items[i];

    if (!item) continue;
    if (inPlace) {
      const oldKey = prev.keys[i];

      if (oldKey) overwrittenOldKeys.add(oldKey);
    }
    seenNewKeys.add(item.key);
    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;
    const itemFlags = blockFlowFlags(item);
    const naturalTop = cursorY + collapsedMarginTop;
    const startOfPage = pageContentStart(pageIndex, effectiveMetrics);
    const limit = pageContentEnd(pageIndex, effectiveMetrics);
    const isIndivisible = !item.splittable || Boolean(item.keepLinesTogether);

    let thisPage = pageIndex;
    let thisTop = naturalTop;
    let newBreak: PageBreakEntry | undefined;

    if (i > 0 && naturalTop < startOfPage - EPSILON) {
      const extraPush = startOfPage - naturalTop;

      newBreak = {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      };
      thisTop = startOfPage;
      cursorY = startOfPage + height;
    } else if (
      i > 0 &&
      item.pageBreakBefore &&
      naturalTop > startOfPage + EPSILON
    ) {
      pageIndex += 1;
      const targetTop = pageContentStart(pageIndex, effectiveMetrics);
      const extraPush = targetTop - naturalTop;

      newBreak = {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      };
      thisPage = pageIndex;
      thisTop = targetTop;
      cursorY = targetTop + height;
    } else if (
      i > 0 &&
      isIndivisible &&
      naturalTop > startOfPage + EPSILON &&
      (naturalTop + height > limit + EPSILON ||
        shouldPushForKeepWithNext(
          items,
          i,
          naturalTop,
          height,
          limit,
          effectiveMetrics.contentHeight,
          0,
          NO_SECTION_TRANSITION,
          NO_SECTION_BREAK
        ))
    ) {
      pageIndex += 1;
      const targetTop = pageContentStart(pageIndex, effectiveMetrics);
      const extraPush = targetTop - naturalTop;

      newBreak = {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      };
      thisPage = pageIndex;
      thisTop = targetTop;
      cursorY = targetTop + height;
    } else {
      cursorY = naturalTop + height;
    }

    while (cursorY > pageContentEnd(pageIndex, effectiveMetrics) + EPSILON) {
      pageIndex += 1;
    }

    const oldBreak = prev.breaksByKey.get(item.key);

    if (newBreak) {
      if (!sameBreakEntry(oldBreak, newBreak)) {
        breaksWritten += 1;
      }
      prev.breaksByKey.set(item.key, newBreak);
    } else if (oldBreak) {
      prev.breaksByKey.delete(item.key);
      breaksWritten += 1;
    }

    // Check convergence BEFORE overwriting `prev` slots when in-place.
    const prevIdx = i - deltaLen;
    const prevPage =
      prevIdx >= 0 && prevIdx < prevCount
        ? (prev.blockPages[prevIdx] ?? 0)
        : -1;
    const deltaPages = thisPage - prevPage;
    const prevOffsetOnPage =
      prevPage >= 0
        ? (prev.blockTops[prevIdx] ?? 0) -
          pageContentStart(prevPage, effectiveMetrics)
        : Number.NaN;
    const thisOffsetOnPage =
      thisTop - pageContentStart(thisPage, effectiveMetrics);
    const sameFirstPageRegime =
      !settings?.differentFirstPage || (thisPage > 0 && prevPage > 0);
    const pageShiftMatches =
      deltaPages === 0
        ? Math.abs(thisTop - (prev.blockTops[prevIdx] ?? 0)) <= EXACT_EPSILON
        : allowConstantPageShift &&
          sameFirstPageRegime &&
          Math.abs(thisOffsetOnPage - prevOffsetOnPage) <= EXACT_EPSILON;
    const canConverge =
      i > maxDirty &&
      prevIdx >= 0 &&
      prevIdx < prevCount &&
      !item.keepWithNext &&
      prev.keys[prevIdx] === item.key &&
      (prev.flowFlags[prevIdx] ?? 0) === itemFlags &&
      pageShiftMatches &&
      Math.abs(height - (prev.heights[prevIdx] ?? 0)) <= EXACT_EPSILON &&
      Math.abs(collapsedMarginTop - (prev.collapsedMargins[prevIdx] ?? 0)) <=
        EXACT_EPSILON;

    nextKeys[i] = item.key;
    nextHeights[i] = height;
    nextMargins[i] = collapsedMarginTop;
    nextFlowFlags[i] = itemFlags;
    nextTrailingPaddings[i] = Math.max(0, item.trailingPadding ?? 0);
    nextPages[i] = thisPage;
    nextTops[i] = thisTop;

    if (canConverge) {
      convergedAt = i;
      convergedDeltaPages = deltaPages;
      break;
    }
  }

  // Prune breaks for keys replaced, split, or deleted in the rewritten window.
  if (!inPlace) {
    const oldWindowEnd =
      convergedAt !== -1
        ? Math.min(prevCount, convergedAt - deltaLen)
        : prevCount;

    for (let k = start; k < oldWindowEnd; k++) {
      const oldKey = prev.keys[k];

      if (oldKey) overwrittenOldKeys.add(oldKey);
    }
  }
  for (const oldKey of overwrittenOldKeys) {
    if (!seenNewKeys.has(oldKey) && prev.breaksByKey.delete(oldKey)) {
      breaksWritten += 1;
    }
  }

  let copiedSuffix = 0;

  if (convergedAt !== -1) {
    const deltaY = convergedDeltaPages * effectiveMetrics.pageStride;

    if (!inPlace || convergedDeltaPages !== 0) {
      for (let j = convergedAt + 1; j < nextCount; j++) {
        const prevIdx = j - deltaLen;
        const carriedKey = prev.keys[prevIdx] ?? '';

        if (!inPlace) {
          nextKeys[j] = carriedKey;
          nextHeights[j] = prev.heights[prevIdx] ?? 0;
          nextMargins[j] = prev.collapsedMargins[prevIdx] ?? 0;
          nextFlowFlags[j] = prev.flowFlags[prevIdx] ?? 0;
          nextTrailingPaddings[j] = prev.trailingPaddings?.[prevIdx] ?? 0;
        } else if (!prev.trailingPaddings) {
          nextTrailingPaddings[j] = 0;
        }
        nextPages[j] = (prev.blockPages[prevIdx] ?? 0) + convergedDeltaPages;
        nextTops[j] = (prev.blockTops[prevIdx] ?? 0) + deltaY;
        copiedSuffix += 1;

        const existingBreak = prev.breaksByKey.get(carriedKey);

        if (
          existingBreak &&
          (existingBreak.index !== j || convergedDeltaPages !== 0)
        ) {
          prev.breaksByKey.set(carriedKey, {
            ...existingBreak,
            index: j,
            pageIndex: existingBreak.pageIndex + convergedDeltaPages,
          });
        }
      }
    }

    // Recompute pageCount from the final block cleanly in O(1).
    const lastIdx = nextCount - 1;
    const lastTop = nextTops[lastIdx] ?? 0;
    const lastBottom = lastTop + (nextHeights[lastIdx] ?? 0);
    const lastAssignedPage = nextPages[lastIdx] ?? 0;
    let finalPage = lastAssignedPage;

    while (lastBottom > pageContentEnd(finalPage, effectiveMetrics) + EPSILON) {
      finalPage += 1;
    }
    const pageCount = trimUniformTrailingPageCount(
      Math.max(1, finalPage + 1),
      lastAssignedPage,
      lastTop,
      lastBottom,
      nextTrailingPaddings[lastIdx] ?? 0,
      nextFlowFlags[lastIdx] ?? 0,
      effectiveMetrics
    );

    return {
      blockPages: nextPages,
      blockTops: nextTops,
      breaksByKey: prev.breaksByKey,
      collapsedMargins: nextMargins,
      flowFlags: nextFlowFlags,
      heights: nextHeights,
      keys: nextKeys,
      metrics: effectiveMetrics,
      pageCount,
      pages: updateUniformPages(prev.pages, pageCount, effectiveMetrics),
      ...(settings !== undefined ? { settings } : {}),
      trailingPaddings: nextTrailingPaddings,
      work: {
        blocksVisited,
        breaksWritten,
        copiedSuffix,
      },
    };
  }

  const lastIdx = nextCount - 1;
  const lastAssignedPage = nextPages[lastIdx] ?? 0;
  const lastBlockPage = Math.max(pageIndex, lastAssignedPage);
  const pageCount = trimUniformTrailingPageCount(
    Math.max(1, lastBlockPage + 1),
    lastAssignedPage,
    nextTops[lastIdx] ?? 0,
    cursorY,
    nextTrailingPaddings[lastIdx] ?? 0,
    nextFlowFlags[lastIdx] ?? 0,
    effectiveMetrics
  );

  return {
    blockPages: nextPages,
    blockTops: nextTops,
    breaksByKey: prev.breaksByKey,
    collapsedMargins: nextMargins,
    flowFlags: nextFlowFlags,
    heights: nextHeights,
    keys: nextKeys,
    metrics: effectiveMetrics,
    pageCount,
    pages: updateUniformPages(prev.pages, pageCount, effectiveMetrics),
    ...(settings !== undefined ? { settings } : {}),
    trailingPaddings: nextTrailingPaddings,
    work: {
      blocksVisited,
      breaksWritten,
      copiedSuffix,
    },
  };
};

/**
 * Given a table's rows (each containing cells with optional `rowSpan` and
 * `colSpan`), return an array `groupStartRow` where `groupStartRow[r]` is the
 * earliest row index whose active `rowSpan` covers row `r`. A page break placed
 * at `groupStartRow[r]` never splits an active `rowSpan` cell across pages.
 */
export const computeTableRowSpanGroups = (
  rows: ReadonlyArray<readonly TableRowCellSpan[]>
): number[] => {
  const rowCount = rows.length;
  const groupStartRow = Array.from({ length: rowCount }, (_, i) => i);
  // Active span per physical column: `{ remaining, startRow }`.
  const activeCols: Array<{ remaining: number; startRow: number } | undefined> =
    [];

  for (let r = 0; r < rowCount; r++) {
    let earliestCovering = r;

    for (const active of activeCols) {
      if (active && active.remaining > 0) {
        earliestCovering = Math.min(earliestCovering, active.startRow);
      }
    }

    const groupStart = groupStartRow[earliestCovering] ?? earliestCovering;

    groupStartRow[r] = groupStart;

    let col = 0;

    for (const cell of rows[r] ?? []) {
      while ((activeCols[col]?.remaining ?? 0) > 0) {
        col += 1;
      }

      const colSpan = Math.max(1, cell.colSpan ?? 1);
      const rowSpan = Math.max(1, cell.rowSpan ?? 1);

      if (rowSpan > 1) {
        for (let offset = 0; offset < colSpan; offset++) {
          activeCols[col + offset] = {
            remaining: rowSpan,
            startRow: groupStart,
          };
        }
      }
      col += colSpan;
    }

    for (const active of activeCols) {
      if (active && active.remaining > 0) {
        active.remaining -= 1;
      }
    }
  }

  return groupStartRow;
};

/**
 * Clamp and validate a table's requested leading pinned header rows against
 * `rowSpan` boundaries and the page's content height. Suppresses repetition
 * cleanly when the header would leave insufficient body space on continuation
 * pages, preventing pathological infinite-break layouts.
 */
const resolveEffectivePinnedHeaderRows = (
  rowHeights: readonly number[],
  groupStartRow: readonly number[],
  requestedPinnedRows: number,
  contentHeight: number
): Readonly<{
  effectivePinnedHeaderRows: number;
  repeatedHeaderHeight: number;
}> => {
  if (
    !Number.isFinite(requestedPinnedRows) ||
    requestedPinnedRows <= 0 ||
    rowHeights.length <= 1 ||
    !Number.isFinite(contentHeight) ||
    contentHeight <= 0
  ) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }

  let count = Math.min(Math.floor(requestedPinnedRows), rowHeights.length - 1);

  while (count > 0 && (groupStartRow[count] ?? count) < count) {
    count -= 1;
  }

  if (count <= 0) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }

  let repeatedHeaderHeight = 0;

  for (let i = 0; i < count; i += 1) {
    repeatedHeaderHeight += Math.max(0, rowHeights[i] ?? 0);
  }

  if (
    repeatedHeaderHeight <= 0 ||
    repeatedHeaderHeight > contentHeight * MAX_REPEATED_HEADER_CONTENT_SHARE ||
    contentHeight - repeatedHeaderHeight < 1
  ) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }

  return {
    effectivePinnedHeaderRows: count,
    repeatedHeaderHeight,
  };
};

/**
 * Compute per-row page-break spacers and repeated continuation header counts
 * for a single top-level table. Deducts `repeatedHeaderHeight` from each
 * continuation page's available content height while preserving `rowSpan`
 * groups and guaranteeing forward progress on oversized rows.
 */
export const computeTableRowBreaks = (
  input: TableBreakSliceInput,
  metrics: ResolvedPageMetrics
): TableBreakSliceResult => {
  const {
    basePageIndex = 0,
    blockTop,
    firstRowOffset,
    groupStartRow,
    pinnedHeaderRowCount = 0,
    rowHeights,
    rowKeys,
  } = input;
  const basePageTop =
    input.basePageTop ?? pageTopOffset(basePageIndex, metrics);
  const breaks = new Map<string, TableRowBreakEntry>();
  const { effectivePinnedHeaderRows, repeatedHeaderHeight } =
    resolveEffectivePinnedHeaderRows(
      rowHeights,
      groupStartRow,
      pinnedHeaderRowCount,
      metrics.contentHeight
    );

  const firstRowTop = blockTop + firstRowOffset;
  const tablePageStart = (p: number) =>
    basePageTop +
    (p - basePageIndex) * metrics.pageStride +
    metrics.margins.top;
  const tablePageEnd = (p: number) => tablePageStart(p) + metrics.contentHeight;

  let pageIndex =
    basePageIndex +
    Math.max(
      0,
      Math.floor(Math.max(0, firstRowTop - basePageTop) / metrics.pageStride)
    );
  let cursorY = firstRowTop;
  let addedHeight = 0;
  let pageHasRepeatedHeader = false;

  const rowStartY = new Array<number>(rowHeights.length);

  for (let r = 0; r < rowHeights.length; r += 1) {
    rowStartY[r] = cursorY;
    const rowH = Math.max(0, rowHeights[r] ?? 0);
    const startOfPage = tablePageStart(pageIndex);
    const limit = tablePageEnd(pageIndex);
    const pageBodyOrigin =
      startOfPage + (pageHasRepeatedHeader ? repeatedHeaderHeight : 0);

    if (
      r > 0 &&
      cursorY < startOfPage - EPSILON &&
      (groupStartRow[r] ?? r) === r
    ) {
      const breakKey = rowKeys[r];
      const gapHeight = Math.max(0, Math.round(startOfPage - cursorY));

      if (breakKey && gapHeight > 0 && !breaks.has(breakKey)) {
        const repeatHeaderCount =
          effectivePinnedHeaderRows > 0 && r >= effectivePinnedHeaderRows
            ? effectivePinnedHeaderRows
            : 0;
        const headerReserve = repeatHeaderCount > 0 ? repeatedHeaderHeight : 0;

        breaks.set(breakKey, { gapHeight, repeatHeaderCount });
        addedHeight += gapHeight + headerReserve;
        rowStartY[r] = startOfPage + headerReserve;
        cursorY = startOfPage + headerReserve + rowH;
        pageHasRepeatedHeader = repeatHeaderCount > 0;
        while (cursorY > tablePageEnd(pageIndex) + EPSILON) {
          pageIndex += 1;
          pageHasRepeatedHeader = false;
        }
        continue;
      }
    }

    if (r > 0 && cursorY + rowH > limit + EPSILON) {
      const breakRowIdx = groupStartRow[r] ?? r;
      const breakRowNaturalTop =
        breakRowIdx === r ? cursorY : (rowStartY[breakRowIdx] ?? cursorY);

      if (breakRowIdx > 0 && breakRowNaturalTop > pageBodyOrigin + EPSILON) {
        const breakKey = rowKeys[breakRowIdx];

        if (breakKey && !breaks.has(breakKey)) {
          pageIndex += 1;
          const targetTop = tablePageStart(pageIndex);
          const gapHeight = Math.max(
            0,
            Math.round(targetTop - breakRowNaturalTop)
          );

          if (gapHeight > 0) {
            const repeatHeaderCount =
              effectivePinnedHeaderRows > 0 &&
              breakRowIdx >= effectivePinnedHeaderRows
                ? effectivePinnedHeaderRows
                : 0;
            const headerReserve =
              repeatHeaderCount > 0 ? repeatedHeaderHeight : 0;

            breaks.set(breakKey, { gapHeight, repeatHeaderCount });
            addedHeight += gapHeight + headerReserve;
            let spanHeight = 0;

            for (let k = breakRowIdx; k <= r; k += 1) {
              rowStartY[k] = targetTop + headerReserve + spanHeight;
              spanHeight += Math.max(0, rowHeights[k] ?? 0);
            }
            cursorY = targetTop + headerReserve + spanHeight;
            pageHasRepeatedHeader = repeatHeaderCount > 0;
            while (cursorY > tablePageEnd(pageIndex) + EPSILON) {
              pageIndex += 1;
              pageHasRepeatedHeader = false;
            }
            continue;
          }
        }
      }
    }

    cursorY += rowH;
    while (cursorY > tablePageEnd(pageIndex) + EPSILON) {
      pageIndex += 1;
      pageHasRepeatedHeader = false;
    }
  }

  return {
    addedHeight,
    breaks,
    effectivePinnedHeaderRows,
    repeatedHeaderHeight,
  };
};

const cloneFrozenSettings = (settings: PageSettings): PageSettings =>
  Object.freeze({
    ...(settings.columns !== undefined
      ? { columns: Object.freeze({ ...settings.columns }) }
      : {}),
    ...(settings.differentFirstPage !== undefined
      ? { differentFirstPage: settings.differentFirstPage }
      : {}),
    ...(settings.differentOddEven !== undefined
      ? { differentOddEven: settings.differentOddEven }
      : {}),
    ...(settings.footerRoots !== undefined
      ? { footerRoots: Object.freeze({ ...settings.footerRoots }) }
      : {}),
    ...(settings.headerRoots !== undefined
      ? { headerRoots: Object.freeze({ ...settings.headerRoots }) }
      : {}),
    margins:
      typeof settings.margins === 'number'
        ? settings.margins
        : Object.freeze({ ...settings.margins }),
    ...(settings.orientation !== undefined
      ? { orientation: settings.orientation }
      : {}),
    preset: settings.preset,
    ...(settings.sections !== undefined && settings.sections.length > 0
      ? {
          sections: Object.freeze(
            settings.sections.map((section) =>
              Object.freeze({
                ...section,
                ...(section.columns !== undefined
                  ? { columns: Object.freeze({ ...section.columns }) }
                  : {}),
                ...(section.footerRoots !== undefined
                  ? { footerRoots: Object.freeze({ ...section.footerRoots }) }
                  : {}),
                ...(section.headerRoots !== undefined
                  ? { headerRoots: Object.freeze({ ...section.headerRoots }) }
                  : {}),
                ...(section.margins !== undefined &&
                typeof section.margins !== 'number'
                  ? { margins: Object.freeze({ ...section.margins }) }
                  : {}),
                ...(section.size !== undefined
                  ? { size: Object.freeze({ ...section.size }) }
                  : {}),
              })
            )
          ),
        }
      : {}),
    ...(settings.size !== undefined
      ? { size: Object.freeze({ ...settings.size }) }
      : {}),
  });

export const buildPageLayoutSnapshot = (
  pageCount: number,
  settings: PageSettings,
  pageGap = DEFAULT_PAGE_GAP,
  computedPages?: readonly PageLayoutPage[],
  settled = true
): PageLayoutSnapshot => {
  const metrics = resolveSectionPageMetrics(settings, 0, pageGap);
  const safeCount =
    computedPages && computedPages.length > 0
      ? computedPages.length
      : Math.max(1, pageCount);
  const pages =
    computedPages && computedPages.length > 0
      ? Object.freeze(computedPages.slice())
      : Object.freeze(buildUniformPages(safeCount, metrics));

  return Object.freeze({
    pageCount: safeCount,
    pageGap: metrics.pageGap,
    pages,
    settled,
    settings: cloneFrozenSettings(settings),
  });
};

const sameNormalizedMargins = (
  left: PageMargins | undefined,
  right: PageMargins | undefined
): boolean => {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  const l = normalizePageMargins(left);
  const r = normalizePageMargins(right);

  return (
    l.top === r.top &&
    l.right === r.right &&
    l.bottom === r.bottom &&
    l.left === r.left
  );
};

const samePageSize = (
  left: PageSizePx | undefined,
  right: PageSizePx | undefined
): boolean =>
  left === right ||
  (left?.widthPx === right?.widthPx && left?.heightPx === right?.heightPx);

const samePageColumns = (
  left: PageColumns | undefined,
  right: PageColumns | undefined
): boolean =>
  left === right ||
  (left?.count === right?.count &&
    left?.spacePx === right?.spacePx &&
    left?.separator === right?.separator);

const samePageStoryRoots = (
  left: PageStoryRoots | undefined,
  right: PageStoryRoots | undefined
): boolean =>
  left === right ||
  (left?.default === right?.default &&
    left?.first === right?.first &&
    left?.even === right?.even);

const samePageSectionSettings = (
  left: PageSectionSettings,
  right: PageSectionSettings
): boolean =>
  left === right ||
  (left.afterBlockIndex === right.afterBlockIndex &&
    left.breakType === right.breakType &&
    left.differentFirstPage === right.differentFirstPage &&
    left.orientation === right.orientation &&
    left.preset === right.preset &&
    sameNormalizedMargins(left.margins, right.margins) &&
    samePageSize(left.size, right.size) &&
    samePageColumns(left.columns, right.columns) &&
    samePageStoryRoots(left.headerRoots, right.headerRoots) &&
    samePageStoryRoots(left.footerRoots, right.footerRoots));

const samePageSections = (
  left: readonly PageSectionSettings[] | undefined,
  right: readonly PageSectionSettings[] | undefined
): boolean => {
  const leftLen = left?.length ?? 0;
  const rightLen = right?.length ?? 0;

  if (leftLen !== rightLen) return false;
  if (leftLen === 0 || left === right) return true;

  for (let i = 0; i < leftLen; i += 1) {
    const ls = left?.[i];
    const rs = right?.[i];

    if (!ls || !rs || !samePageSectionSettings(ls, rs)) {
      return false;
    }
  }

  return true;
};

export const samePageSettings = (
  left: PageSettings,
  right: PageSettings
): boolean => {
  if (left === right) return true;

  return (
    left.preset === right.preset &&
    left.orientation === right.orientation &&
    left.differentFirstPage === right.differentFirstPage &&
    left.differentOddEven === right.differentOddEven &&
    sameNormalizedMargins(left.margins, right.margins) &&
    samePageSize(left.size, right.size) &&
    samePageColumns(left.columns, right.columns) &&
    samePageStoryRoots(left.headerRoots, right.headerRoots) &&
    samePageStoryRoots(left.footerRoots, right.footerRoots) &&
    samePageSections(left.sections, right.sections)
  );
};

export const samePageLayoutSnapshot = (
  left: PageLayoutSnapshot | null,
  right: PageLayoutSnapshot | null
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.pageCount !== right.pageCount ||
    left.pageGap !== right.pageGap ||
    left.settled !== right.settled ||
    left.pages.length !== right.pages.length ||
    !samePageSettings(left.settings, right.settings)
  ) {
    return false;
  }

  for (let i = 0; i < left.pages.length; i += 1) {
    const lp = left.pages[i];
    const rp = right.pages[i];

    if (
      !lp ||
      !rp ||
      lp.index !== rp.index ||
      lp.sectionIndex !== rp.sectionIndex ||
      lp.sectionPageIndex !== rp.sectionPageIndex ||
      lp.top !== rp.top ||
      lp.width !== rp.width ||
      lp.height !== rp.height ||
      lp.contentRect.top !== rp.contentRect.top ||
      lp.contentRect.left !== rp.contentRect.left ||
      lp.contentRect.width !== rp.contentRect.width ||
      lp.contentRect.height !== rp.contentRect.height
    ) {
      return false;
    }
  }

  return true;
};
