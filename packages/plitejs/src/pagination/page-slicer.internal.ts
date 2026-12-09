import {
  getActiveTelemetrySink,
  runTelemetrySyncSpan,
  runTelemetrySyncSpanWithWork,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';
import { TelemetryOp } from '../telemetry/types';
import {
  balancePageColumns,
  type ColumnBalanceBlock,
  resolveColumnGeometry,
} from './columns.internal';
import type {
  PageColumns,
  PageLayoutColumn,
  PageLayoutColumnSeparator,
  PageLayoutPage,
  PageLayoutSnapshot,
  PageMargins,
  PageNumbering,
  PagePlacedFloat,
  PagePlacedFootnote,
  PagePreset,
  PageRect,
  PageSectionSettings,
  PageSettings,
  PageSizePx,
  PageStoryRoots,
} from './index';

export const DEFAULT_PAGE_GAP = 24;

/** Default page layout settings (`letter` preset with 72px margins). */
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

export type ChromeMarginInsets = Readonly<{
  footerHeight?: number;
  headerHeight?: number;
}>;

const MAX_CHROME_MARGIN_RATIO = 0.35;
const MIN_CHROME_CONTENT_HEIGHT = 120;

const applyChromeMarginInsets = (
  margins: NormalizedPageMargins,
  pageHeight: number,
  insets?: ChromeMarginInsets
): NormalizedPageMargins => {
  if (!insets) return margins;

  const rawHeader =
    typeof insets.headerHeight === 'number' &&
    Number.isFinite(insets.headerHeight) &&
    insets.headerHeight > 0
      ? Math.ceil(insets.headerHeight)
      : 0;
  const rawFooter =
    typeof insets.footerHeight === 'number' &&
    Number.isFinite(insets.footerHeight) &&
    insets.footerHeight > 0
      ? Math.ceil(insets.footerHeight)
      : 0;

  if (rawHeader <= margins.top && rawFooter <= margins.bottom) {
    return margins;
  }

  const maxBand = Math.floor(pageHeight * MAX_CHROME_MARGIN_RATIO);
  const maxTop = Math.max(margins.top, maxBand);
  const maxBottom = Math.max(margins.bottom, maxBand);
  let top = Math.min(maxTop, Math.max(margins.top, rawHeader));
  let bottom = Math.min(maxBottom, Math.max(margins.bottom, rawFooter));

  const minContent = Math.min(
    MIN_CHROME_CONTENT_HEIGHT,
    Math.max(1, Math.floor(pageHeight * 0.25))
  );
  const maxCombined = Math.max(
    margins.top + margins.bottom,
    pageHeight - minContent
  );

  if (top + bottom > maxCombined) {
    const extraTop = Math.max(0, top - margins.top);
    const extraBottom = Math.max(0, bottom - margins.bottom);
    const allowedExtra = Math.max(
      0,
      maxCombined - margins.top - margins.bottom
    );
    const totalExtra = extraTop + extraBottom;

    if (totalExtra > 0) {
      const scale = allowedExtra / totalExtra;

      top = margins.top + Math.floor(extraTop * scale);
      bottom = margins.bottom + Math.floor(extraBottom * scale);
    }
  }

  if (top === margins.top && bottom === margins.bottom) {
    return margins;
  }

  return {
    ...margins,
    bottom,
    top,
  };
};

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
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  height: number;
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  key: string;
  pageBreakBefore?: boolean;
  /** Preceding block's CSS `margin-bottom` in unzoomed px for exact CSS 2.1 §8.3.1 mixed-sign margin collapse compensation. */
  prevMarginBottom?: number;
  /** True for tables that split row-by-row from their starting page rather than pushing whole. */
  splittable?: boolean;
  /** Empty trailing wrapper padding below the block's last visible row/line (for example table wrapper `pb-*`). */
  trailingPadding?: number;
}>;

export type PageBreakEntry = Readonly<{
  allowNegative?: boolean;
  appliedMarginTop: number;
  extraPush: number;
  index: number;
  key: string;
  pageIndex: number;
  targetTop?: number;
}>;

export type PageSliceWork = Readonly<{
  blocksVisited: number;
  breaksWritten: number;
  copiedSuffix: number;
}>;

export type PageSliceState = {
  blockBands?: number[];
  blockColumns?: number[];
  blockLefts?: number[];
  blockPages: number[];
  blockSectionIndices?: number[];
  blockTops: number[];
  blockWidths?: number[];
  breaksByKey: Map<string, PageBreakEntry>;
  collapsedMargins: number[];
  flowFlags: number[];
  geometryChanged?: boolean;
  hasMultiColumn?: boolean;
  heights: number[];
  keys: string[];
  metrics: ResolvedPageMetrics;
  pageCount: number;
  pages: PageLayoutPage[];
  prevMarginBottoms?: number[];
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
  /** Optional per-page body bottom in document-relative px (honoring footnotes and bottom floats). */
  getPageBodyBottom?: (pageIndex: number) => number;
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
const FLOW_COLUMN_BREAK_BEFORE = 16;
const FLOW_COLUMN_SPAN_ALL = 32;

export const blockFlowFlags = (
  item: Pick<
    SlicerBlockInput,
    | 'columnBreakBefore'
    | 'columnSpan'
    | 'keepLinesTogether'
    | 'keepWithNext'
    | 'pageBreakBefore'
    | 'splittable'
  >
): number =>
  (item.pageBreakBefore ? FLOW_PAGE_BREAK_BEFORE : 0) |
  (item.keepWithNext ? FLOW_KEEP_WITH_NEXT : 0) |
  (item.keepLinesTogether ? FLOW_KEEP_LINES_TOGETHER : 0) |
  (item.splittable ? FLOW_SPLITTABLE : 0) |
  (item.columnBreakBefore ? FLOW_COLUMN_BREAK_BEFORE : 0) |
  (item.columnSpan === 'all' ? FLOW_COLUMN_SPAN_ALL : 0);

export const flowHintsFromFlags = (
  flags: number
): Pick<
  SlicerBlockInput,
  | 'columnBreakBefore'
  | 'columnSpan'
  | 'keepLinesTogether'
  | 'keepWithNext'
  | 'pageBreakBefore'
  | 'splittable'
> => ({
  ...(flags & FLOW_COLUMN_BREAK_BEFORE ? { columnBreakBefore: true } : {}),
  ...(flags & FLOW_COLUMN_SPAN_ALL ? { columnSpan: 'all' as const } : {}),
  ...(flags & FLOW_KEEP_LINES_TOGETHER ? { keepLinesTogether: true } : {}),
  ...(flags & FLOW_KEEP_WITH_NEXT ? { keepWithNext: true } : {}),
  ...(flags & FLOW_PAGE_BREAK_BEFORE ? { pageBreakBefore: true } : {}),
  ...(flags & FLOW_SPLITTABLE ? { splittable: true } : {}),
});

/**
 * Resolve the effective `PageColumns` for a given section index, falling back
 * to document-level `settings.columns`.
 */
export const resolveSectionColumns = (
  settings: PageSettings | undefined,
  sectionIndex: number
): PageColumns | undefined => {
  const section = settings?.sections?.[sectionIndex];

  return section?.columns !== undefined ? section.columns : settings?.columns;
};

export const settingsHasMultiColumn = (
  settings: PageSettings | undefined
): boolean => {
  if (!settings) return false;
  if ((settings.columns?.count ?? 1) > 1) return true;
  if (settings.sections) {
    for (const section of settings.sections) {
      if ((section.columns?.count ?? 1) > 1) return true;
    }
  }

  return false;
};

/**
 * Exact closed-form inverse of CSS 2.1 §8.3.1 vertical margin collapsing:
 * returns `marginTop` such that `collapseVerticalMargins(prevMarginBottom, marginTop) === desiredGap`.
 */
const solveAppliedMarginTop = (
  prevMarginBottom: number,
  desiredGap: number
): number => {
  const b = Number.isFinite(prevMarginBottom) ? prevMarginBottom : 0;

  if (b >= 0) {
    return desiredGap >= b ? desiredGap : desiredGap - b;
  }

  return desiredGap <= b ? desiredGap : desiredGap - b;
};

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
  pageGap = DEFAULT_PAGE_GAP,
  chromeInsets?: ChromeMarginInsets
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
  const margins = applyChromeMarginInsets(
    normalizePageMargins(settings.margins),
    size.height,
    chromeInsets
  );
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

/** Resolve the 0-based section index owning `blockIndex` using the slicer's inclusive boundary rule. */
export const resolveBlockSectionIndex = (
  settings: PageSettings | undefined,
  blockIndex: number,
  fromSection = 0
): number => {
  const sections = settings?.sections;

  if (!sections || sections.length <= 1) return fromSection;
  let section = fromSection;

  while (section < sections.length - 1) {
    const boundary = sections[section]?.afterBlockIndex;

    if (boundary === undefined || blockIndex <= boundary) break;
    section += 1;
  }

  return section;
};

export const resolveSectionPageMetrics = (
  settings: PageSettings,
  sectionIndex: number,
  pageGap = DEFAULT_PAGE_GAP,
  chromeInsets?: ChromeMarginInsets
): ResolvedPageMetrics => {
  const section = settings.sections?.[sectionIndex];

  if (!section) {
    return resolvePageMetrics(settings, pageGap, chromeInsets);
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
  const margins = applyChromeMarginInsets(
    normalizePageMargins(section.margins ?? settings.margins),
    size.height,
    chromeInsets
  );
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

export const withEffectiveChromeMargins = (
  settings: PageSettings,
  chromeInsets?: ChromeMarginInsets,
  pageGap = DEFAULT_PAGE_GAP
): PageSettings => {
  if (
    !chromeInsets ||
    ((chromeInsets.headerHeight ?? 0) <= 0 &&
      (chromeInsets.footerHeight ?? 0) <= 0)
  ) {
    return settings;
  }

  const baseMargins = normalizePageMargins(settings.margins);
  const topMetrics = resolvePageMetrics(settings, pageGap, chromeInsets);
  const baseChanged =
    topMetrics.margins.top !== baseMargins.top ||
    topMetrics.margins.bottom !== baseMargins.bottom;

  let sectionsChanged = false;
  const nextSections = settings.sections?.map((section, index) => {
    const secBase = normalizePageMargins(section.margins ?? settings.margins);
    const secMetrics = resolveSectionPageMetrics(
      settings,
      index,
      pageGap,
      chromeInsets
    );

    if (
      secMetrics.margins.top === secBase.top &&
      secMetrics.margins.bottom === secBase.bottom
    ) {
      return section;
    }
    sectionsChanged = true;

    return {
      ...section,
      margins: secMetrics.margins,
    };
  });

  if (!baseChanged && !sectionsChanged) {
    return settings;
  }

  return {
    ...settings,
    ...(baseChanged ? { margins: topMetrics.margins } : {}),
    ...(sectionsChanged && nextSections ? { sections: nextSections } : {}),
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
  Boolean(left.allowNegative) === Boolean(right.allowNegative) &&
  (left.targetTop === undefined ||
    right.targetTop === undefined ||
    Math.abs(left.targetTop - right.targetTop) <= EXACT_EPSILON) &&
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
type MultiColumnConvergenceConfig = Readonly<{
  delta: number;
  maxDirty: number;
  prev: PageSliceState;
  startOffset: number;
}>;

type MultiColumnConvergenceHit = Readonly<{
  domFlowBottom: number;
  localIdx: number;
  localPage: number;
  prevIdx: number;
  prevPage: number;
}>;

type InternalSliceState = PageSliceState & {
  _convergenceHit?: MultiColumnConvergenceHit;
};

export const computePageBreaks = (
  items: readonly SlicerBlockInput[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings,
  convergence?: MultiColumnConvergenceConfig
): PageSliceState => {
  const sink = getActiveTelemetrySink();

  if (sink === null) {
    return computePageBreaksInner(items, metrics, settings, convergence);
  }

  return runTelemetrySyncSpanWithWork(
    sink,
    TelemetryOp.PaginationFull,
    () => {
      const state = computePageBreaksInner(
        items,
        metrics,
        settings,
        convergence
      );

      sink.countWorkByIndex(
        TELEMETRY_WORK_COUNTER_INDEX.paginationBlocksSliced,
        state.work.blocksVisited
      );

      return state;
    },
    (state) => state.work.blocksVisited
  );
};

const computePageBreaksInner = (
  items: readonly SlicerBlockInput[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings,
  convergence?: MultiColumnConvergenceConfig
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

  const nextSectionAfter = (blockIndex: number, fromSection: number): number =>
    resolveBlockSectionIndex(settings, blockIndex, fromSection);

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

  const hasMultiColumn = settingsHasMultiColumn(settings);
  const blockBands = hasMultiColumn
    ? new Array<number>(count).fill(0)
    : undefined;
  const blockColumns = hasMultiColumn
    ? new Array<number>(count).fill(0)
    : undefined;
  const blockLefts = hasMultiColumn
    ? new Array<number>(count).fill(0)
    : undefined;
  const blockWidths = hasMultiColumn
    ? new Array<number>(count).fill(0)
    : undefined;
  const blockSectionIndices = hasMultiColumn
    ? new Array<number>(count).fill(0)
    : undefined;
  const prevMarginBottoms = hasMultiColumn
    ? new Array<number>(count).fill(0)
    : undefined;
  const pageColumnsAccum = hasMultiColumn
    ? new Map<number, PageLayoutColumn[]>()
    : undefined;
  const pageSeparatorsAccum = hasMultiColumn
    ? new Map<number, PageLayoutColumnSeparator[]>()
    : undefined;
  const pageBandCounter = hasMultiColumn
    ? new Map<number, number>()
    : undefined;

  let sectionIndex = 0;
  let sectionPageIndex = 0;
  let pageIndex = 0;
  let cursorY = layoutPageContentStart(firstPage);
  let domFlowBottom = cursorY;
  let pageHasContent = false;
  let convergenceHit: MultiColumnConvergenceHit | undefined;
  let visitedBlocks = 0;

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
        domFlowBottom = cursorY;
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

    const currentMetrics = getSectionMetrics(sectionIndex);
    const activeColumns = resolveSectionColumns(settings, sectionIndex);
    const colGeom = resolveColumnGeometry(
      activeColumns,
      currentMetrics.contentWidth
    );

    if (hasMultiColumn && colGeom.columnCount > 1 && activeColumns) {
      // Collect maximal contiguous run in this multi-column section up to the
      // next section transition or explicit `pageBreakBefore` after runStart.
      const runStart = i;

      if (
        (sectionForcedNewPage || (item.pageBreakBefore && pageHasContent)) &&
        runStart > 0
      ) {
        if (!sectionForcedNewPage) {
          pageIndex += 1;
          sectionPageIndex += 1;
          ensurePage(pageIndex, sectionIndex, sectionPageIndex, currentMetrics);
        }
        cursorY = layoutPageContentStart(getPageAt(pageIndex));
        pageHasContent = false;
      }

      let runEnd = runStart + 1;

      while (runEnd < count) {
        const candidate = items[runEnd];

        if (!candidate) break;
        if (nextSectionAfter(runEnd, sectionIndex) !== sectionIndex) break;
        if (candidate.pageBreakBefore) break;
        runEnd += 1;
      }

      for (let k = runStart; k < runEnd; k += 1) {
        const blk = items[k];

        if (!blk) continue;
        keys[k] = blk.key;
        heights[k] = Math.max(0, blk.height);
        collapsedMargins[k] = blk.collapsedMarginTop;
        flowFlags[k] = blockFlowFlags(blk);
        trailingPaddings[k] = Math.max(0, blk.trailingPadding ?? 0);
        if (prevMarginBottoms) {
          prevMarginBottoms[k] = blk.prevMarginBottom ?? 0;
        }
      }

      let cur = runStart;

      while (cur < runEnd) {
        const page = getPageAt(pageIndex);
        const startOfPage = layoutPageContentStart(page);
        const limit = layoutPageContentEnd(page);

        if (cursorY < startOfPage - EPSILON) {
          cursorY = startOfPage;
        }

        const remainingHeight = Math.max(0, limit - cursorY);
        const sliceBlocks: ColumnBalanceBlock[] = [];
        const lookaheadBudget =
          (activeColumns.count + 2) * Math.max(1, currentMetrics.contentHeight);
        let accumMinHeight = 0;
        let sawDeepNegative = false;

        for (let k = cur; k < runEnd; k += 1) {
          const blk = items[k];
          const h = heights[k] ?? 0;
          const isSplittable =
            Boolean(blk.splittable) && !blk.keepLinesTogether;
          const forceSpanAll = blk.columnSpan === 'all' || isSplittable;
          const netContribution =
            k > cur && blk.collapsedMarginTop < 0
              ? h + blk.collapsedMarginTop
              : h;

          if (netContribution < 0) {
            sawDeepNegative = true;
          }
          if (
            !sawDeepNegative &&
            sliceBlocks.length > 0 &&
            accumMinHeight > lookaheadBudget &&
            !items[k - 1]?.keepWithNext
          ) {
            break;
          }

          sliceBlocks.push({
            collapsedMarginTop: blk.collapsedMarginTop,
            ...(blk.columnBreakBefore ? { columnBreakBefore: true } : {}),
            ...(forceSpanAll ? { columnSpan: 'all' as const } : {}),
            height: h,
            ...(blk.keepWithNext ? { keepWithNext: true } : {}),
            key: blk.key,
            ...(isSplittable ? { splittable: true } : {}),
          });
          accumMinHeight += Math.max(0, netContribution);
        }

        const bandDocTop = cursorY;
        const result = balancePageColumns(sliceBlocks, {
          columns: activeColumns,
          contentWidth: currentMetrics.contentWidth,
          maxColumnHeight: remainingHeight,
          originLeft: page.contentRect.left,
          originTop: bandDocTop - page.top,
          pageContentHeight: currentMetrics.contentHeight,
          pageHasContent,
        });

        if (result.consumedCount === 0 && pageHasContent) {
          pageIndex += 1;
          sectionPageIndex += 1;
          const nextPage = ensurePage(
            pageIndex,
            sectionIndex,
            sectionPageIndex,
            currentMetrics
          );

          cursorY = layoutPageContentStart(nextPage);
          pageHasContent = false;
          continue;
        }

        const bandBase = pageBandCounter?.get(pageIndex) ?? 0;
        let maxLocalBand = -1;
        let maxPlacedBottom = bandDocTop + result.bandHeight;

        for (const assignment of result.assignments) {
          const globalIdx = cur + assignment.blockIndex;
          const blk = items[globalIdx];
          const absTop = page.top + assignment.top;
          const absBand = bandBase + assignment.bandIndex;
          const placedBottom = absTop + (heights[globalIdx] ?? 0);

          if (placedBottom > maxPlacedBottom) {
            maxPlacedBottom = placedBottom;
          }
          if (assignment.bandIndex > maxLocalBand) {
            maxLocalBand = assignment.bandIndex;
          }

          blockPages[globalIdx] = pageIndex;
          blockTops[globalIdx] = absTop;
          if (blockLefts) blockLefts[globalIdx] = assignment.left;
          if (blockWidths) blockWidths[globalIdx] = assignment.width;
          if (blockColumns) blockColumns[globalIdx] = assignment.columnIndex;
          if (blockBands) blockBands[globalIdx] = absBand;
          if (blockSectionIndices) {
            blockSectionIndices[globalIdx] = sectionIndex;
          }

          if (globalIdx > 0 && blk) {
            const prevBottom = domFlowBottom;
            const naturalTop = prevBottom + blk.collapsedMarginTop;
            const desiredGap = absTop - prevBottom;
            const prevPageIdx = blockPages[globalIdx - 1] ?? -1;
            const prevColIdx = blockColumns?.[globalIdx - 1] ?? 0;
            const prevBandIdx = blockBands?.[globalIdx - 1] ?? 0;
            const needsBreak =
              Math.abs(absTop - naturalTop) > EPSILON ||
              pageIndex !== prevPageIdx ||
              assignment.columnIndex !== prevColIdx ||
              absBand !== prevBandIdx;

            if (needsBreak) {
              const appliedMarginTop = solveAppliedMarginTop(
                blk.prevMarginBottom ?? 0,
                desiredGap
              );

              breaksByKey.set(blk.key, {
                ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
                appliedMarginTop,
                extraPush: absTop - naturalTop,
                index: globalIdx,
                key: blk.key,
                pageIndex,
                targetTop: absTop,
              });
            }
          }

          domFlowBottom = placedBottom;
          visitedBlocks += 1;
        }

        if (result.columns.length > 0 && pageColumnsAccum) {
          const list = pageColumnsAccum.get(pageIndex) ?? [];

          for (const col of result.columns) {
            list.push(
              Object.freeze({
                bandIndex: bandBase + col.bandIndex,
                columnIndex: col.columnIndex,
                rect: col.rect,
              })
            );
          }
          pageColumnsAccum.set(pageIndex, list);
        }

        if (result.separatorLines.length > 0 && pageSeparatorsAccum) {
          const list = pageSeparatorsAccum.get(pageIndex) ?? [];

          for (const sep of result.separatorLines) {
            list.push(
              Object.freeze({
                bandIndex: bandBase + sep.bandIndex,
                height: sep.height,
                top: sep.top,
                x: sep.x,
              })
            );
          }
          pageSeparatorsAccum.set(pageIndex, list);
        }

        pageBandCounter?.set(
          pageIndex,
          bandBase + Math.max(1, maxLocalBand + 1)
        );
        cursorY = maxPlacedBottom;
        pageHasContent = true;
        cur += Math.max(1, result.consumedCount);

        let spilledPage = false;

        while (cursorY > layoutPageContentEnd(getPageAt(pageIndex)) + EPSILON) {
          pageIndex += 1;
          sectionPageIndex += 1;
          const nextPage = ensurePage(
            pageIndex,
            sectionIndex,
            sectionPageIndex,
            currentMetrics
          );

          pageHasContent = cursorY > layoutPageContentStart(nextPage) + EPSILON;
          spilledPage = true;
        }

        if (spilledPage && !pageHasContent) {
          cursorY = layoutPageContentStart(getPageAt(pageIndex));
        }

        if (cur < runEnd && !spilledPage) {
          pageIndex += 1;
          sectionPageIndex += 1;
          const nextPage = ensurePage(
            pageIndex,
            sectionIndex,
            sectionPageIndex,
            currentMetrics
          );

          cursorY = layoutPageContentStart(nextPage);
          pageHasContent = false;
        }

        if (
          convergence &&
          cur < runEnd &&
          !pageHasContent &&
          convergence.startOffset + cur > convergence.maxDirty
        ) {
          const oldIdx = convergence.startOffset + cur - convergence.delta;
          const prevState = convergence.prev;
          const curItem = items[cur];

          if (oldIdx > 0 && oldIdx < prevState.keys.length && curItem) {
            const prevPageIdx = prevState.blockPages[oldIdx] ?? -1;
            const prevBeforePage = prevState.blockPages[oldIdx - 1] ?? -1;
            const prevPageLayout = prevState.pages[prevPageIdx];
            const prevBeforeBottom =
              (prevState.blockTops[oldIdx - 1] ?? 0) +
              (prevState.heights[oldIdx - 1] ?? 0);

            if (
              prevPageLayout &&
              prevBeforePage < prevPageIdx &&
              prevBeforeBottom <=
                layoutPageContentStart(prevPageLayout) + EPSILON &&
              prevState.keys[oldIdx] === curItem.key &&
              Math.abs(
                (prevState.blockTops[oldIdx] ?? 0) -
                  layoutPageContentStart(prevPageLayout)
              ) <= EXACT_EPSILON &&
              (prevState.flowFlags[oldIdx] ?? 0) === blockFlowFlags(curItem) &&
              Math.abs(
                (prevState.heights[oldIdx] ?? 0) - Math.max(0, curItem.height)
              ) <= EXACT_EPSILON &&
              Math.abs(
                (prevState.collapsedMargins[oldIdx] ?? 0) -
                  curItem.collapsedMarginTop
              ) <= EXACT_EPSILON &&
              Math.abs(
                (prevState.prevMarginBottoms?.[oldIdx] ?? 0) -
                  (curItem.prevMarginBottom ?? 0)
              ) <= EXACT_EPSILON
            ) {
              // Drop the empty trailing page we just allocated before returning
              // so the incremental caller splices `prevState.pages[prevPageIdx..]`.
              if (pages.length > pageIndex) {
                pages.pop();
              }
              convergenceHit = {
                domFlowBottom,
                localIdx: cur,
                localPage: pageIndex,
                prevIdx: oldIdx,
                prevPage: prevPageIdx,
              };
              break;
            }
          }
        }
      }

      if (convergenceHit) {
        break;
      }

      i = runEnd - 1;
      continue;
    }

    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;

    keys[i] = item.key;
    heights[i] = height;
    collapsedMargins[i] = collapsedMarginTop;
    flowFlags[i] = blockFlowFlags(item);
    if (prevMarginBottoms) {
      prevMarginBottoms[i] = item.prevMarginBottom ?? 0;
    }
    visitedBlocks += 1;
    trailingPaddings[i] = Math.max(0, item.trailingPadding ?? 0);

    const currentPage = getPageAt(pageIndex);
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

    const flowBaseBottom = i === 0 ? startOfPage : domFlowBottom;
    const flowNaturalTop = flowBaseBottom + collapsedMarginTop;

    if (blockLefts) blockLefts[i] = currentPage.contentRect.left;
    if (blockWidths) blockWidths[i] = currentPage.contentRect.width;
    if (blockColumns) blockColumns[i] = 0;
    if (blockBands) blockBands[i] = pageBandCounter?.get(pageIndex) ?? 0;
    if (blockSectionIndices) blockSectionIndices[i] = sectionIndex;

    if (i > 0 && (sectionForcedNewPage || naturalTop < startOfPage - EPSILON)) {
      const extraPush = startOfPage - flowNaturalTop;
      const appliedMarginTop = hasMultiColumn
        ? solveAppliedMarginTop(
            item.prevMarginBottom ?? 0,
            startOfPage - flowBaseBottom
          )
        : collapsedMarginTop + extraPush;

      breaksByKey.set(item.key, {
        ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
        appliedMarginTop,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
        targetTop: startOfPage,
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
      const extraPush = targetTop - flowNaturalTop;
      const appliedMarginTop = hasMultiColumn
        ? solveAppliedMarginTop(
            item.prevMarginBottom ?? 0,
            targetTop - flowBaseBottom
          )
        : collapsedMarginTop + extraPush;

      breaksByKey.set(item.key, {
        ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
        appliedMarginTop,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
        targetTop,
      });
      blockPages[i] = pageIndex;
      blockTops[i] = targetTop;
      if (blockLefts) blockLefts[i] = nextPage.contentRect.left;
      if (blockWidths) blockWidths[i] = nextPage.contentRect.width;
      cursorY = targetTop + height;
    } else {
      if (
        hasMultiColumn &&
        i > 0 &&
        Math.abs(naturalTop - flowNaturalTop) > EPSILON
      ) {
        const appliedMarginTop = solveAppliedMarginTop(
          item.prevMarginBottom ?? 0,
          naturalTop - flowBaseBottom
        );

        breaksByKey.set(item.key, {
          ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
          appliedMarginTop,
          extraPush: naturalTop - flowNaturalTop,
          index: i,
          key: item.key,
          pageIndex,
          targetTop: naturalTop,
        });
      }
      blockPages[i] = pageIndex;
      blockTops[i] = naturalTop;
      cursorY = naturalTop + height;
    }

    domFlowBottom = cursorY;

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

  // Attach accumulated column geometry and vertical separators onto pages.
  if (hasMultiColumn && pageColumnsAccum && pageSeparatorsAccum) {
    for (let p = 0; p < pages.length; p += 1) {
      const cols = pageColumnsAccum.get(p);
      const seps = pageSeparatorsAccum.get(p);

      if ((cols && cols.length > 0) || (seps && seps.length > 0)) {
        pages[p] = Object.freeze({
          ...pages[p],
          ...(cols && cols.length > 0 ? { columns: Object.freeze(cols) } : {}),
          ...(seps && seps.length > 0
            ? { columnSeparators: Object.freeze(seps) }
            : {}),
        });
      }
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

  const resultState: InternalSliceState = {
    ...(convergenceHit ? { _convergenceHit: convergenceHit } : {}),
    ...(blockBands ? { blockBands } : {}),
    ...(blockColumns ? { blockColumns } : {}),
    ...(blockLefts ? { blockLefts } : {}),
    blockPages,
    ...(blockSectionIndices ? { blockSectionIndices } : {}),
    blockTops,
    ...(blockWidths ? { blockWidths } : {}),
    breaksByKey,
    collapsedMargins,
    flowFlags,
    ...(hasMultiColumn ? { hasMultiColumn: true } : {}),
    heights,
    keys,
    metrics: getSectionMetrics(0),
    pageCount,
    pages,
    ...(prevMarginBottoms ? { prevMarginBottoms } : {}),
    ...(settings !== undefined ? { settings } : {}),
    trailingPaddings,
    work: {
      blocksVisited: convergenceHit ? visitedBlocks : count,
      breaksWritten: breaksByKey.size,
      copiedSuffix: 0,
    },
  };

  return resultState;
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
  const sink = getActiveTelemetrySink();

  if (sink === null) {
    return computeIncrementalPageBreaksInner(
      prev,
      items,
      dirtyIndices,
      metrics,
      settings,
      options
    );
  }

  return runTelemetrySyncSpanWithWork(
    sink,
    TelemetryOp.PaginationIncremental,
    () => {
      const state = computeIncrementalPageBreaksInner(
        prev,
        items,
        dirtyIndices,
        metrics,
        settings,
        options
      );

      sink.countWorkByIndex(
        TELEMETRY_WORK_COUNTER_INDEX.paginationBlocksSliced,
        state.work.blocksVisited
      );

      return state;
    },
    (state) => state.work.blocksVisited
  );
};

const computeIncrementalPageBreaksInner = (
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
    return computePageBreaksInner(items, metrics, settings);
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
      const nextPrevMarginBottom = item.prevMarginBottom ?? 0;
      const prevPrevMarginBottom = prev.prevMarginBottoms?.[idx] ?? 0;

      if (
        prev.keys[idx] !== item.key ||
        nextFlags !== prevFlags ||
        Math.abs(Math.max(0, item.height) - prevHeight) > EXACT_EPSILON ||
        Math.abs(nextMargin - prevMargin) > EXACT_EPSILON ||
        Math.abs(nextTrailing - prevTrailing) > EXACT_EPSILON ||
        Math.abs(nextPrevMarginBottom - prevPrevMarginBottom) > EXACT_EPSILON
      ) {
        allUnchanged = false;
        break;
      }

      if (idx + 1 < nextCount) {
        const sibling = items[idx + 1];
        const prevSiblingMargin = prev.collapsedMargins[idx + 1] ?? 0;
        const prevSiblingFlags = prev.flowFlags[idx + 1] ?? 0;
        const nextSiblingPrevMarginBottom = sibling?.prevMarginBottom ?? 0;
        const prevSiblingPrevMarginBottom =
          prev.prevMarginBottoms?.[idx + 1] ?? 0;

        if (
          !sibling ||
          prev.keys[idx + 1] !== sibling.key ||
          blockFlowFlags(sibling) !== prevSiblingFlags ||
          Math.abs(sibling.collapsedMarginTop - prevSiblingMargin) >
            EXACT_EPSILON ||
          Math.abs(nextSiblingPrevMarginBottom - prevSiblingPrevMarginBottom) >
            EXACT_EPSILON
        ) {
          allUnchanged = false;
          break;
        }
      }
    }

    if (allUnchanged) {
      prev.geometryChanged = false;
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
    return computePageBreaksInner(items, metrics, settings);
  }

  // Multi-column documents treat each balanced page/band as an atomic relayout
  // unit: rewind to the start of the earliest affected page, re-slice pages
  // cleanly, and converge only at whole non-final page boundaries so edits in
  // later columns never diverge from full minimax balancing.
  if (prev.hasMultiColumn || settingsHasMultiColumn(settings)) {
    const activeColumns = resolveSectionColumns(settings, 0);

    if (!activeColumns || activeColumns.count <= 1) {
      return computePageBreaksInner(items, metrics, settings);
    }

    let start = sortedDirty[0] ?? 0;
    const maxDirty = sortedDirty.at(-1) ?? start;

    if (start > prevCount) {
      return computePageBreaksInner(items, metrics, settings);
    }

    // Rewind to the first block on `prev.blockPages[start] - 1` (so shrinking
    // or deleting the first block of page `p` can pull back onto page `p - 1`),
    // past any earlier multi-page block whose bottom spills onto `targetStartPage`,
    // and across any keepWithNext chain crossing into it.
    const rawStartPage =
      start < prevCount
        ? (prev.blockPages[start] ?? 0)
        : Math.max(0, prev.pageCount - 1);
    let targetStartPage = Math.max(0, rawStartPage - 1);

    let rewound = true;

    while (rewound && start > 0) {
      rewound = false;

      // Include every block starting on `targetStartPage` or later.
      while (
        start > 0 &&
        (prev.blockPages[start - 1] ?? 0) >= targetStartPage
      ) {
        start -= 1;
        rewound = true;
      }

      // Check ALL blocks on the immediately preceding page (any column may
      // spill past `targetStartTop` even when the last block on that page
      // sits in a shorter column).
      if (start > 0) {
        const targetPageObj = prev.pages[targetStartPage];
        const targetStartTop = targetPageObj
          ? layoutPageContentStart(targetPageObj)
          : pageContentStart(targetStartPage, effectiveMetrics);
        const checkPage = prev.blockPages[start - 1] ?? 0;
        let scan = start - 1;
        let pageSpillsIntoTarget = false;

        while (scan >= 0 && (prev.blockPages[scan] ?? 0) === checkPage) {
          const blkBottom =
            (prev.blockTops[scan] ?? 0) + (prev.heights[scan] ?? 0);

          if (blkBottom > targetStartTop - EPSILON) {
            pageSpillsIntoTarget = true;
          }
          scan -= 1;
        }

        if (pageSpillsIntoTarget) {
          targetStartPage = checkPage;
          start = scan + 1;
          rewound = true;
        }
      }

      while (
        start > 0 &&
        (((prev.flowFlags[start - 1] ?? 0) & FLOW_KEEP_WITH_NEXT) !== 0 ||
          Boolean(items[start - 1]?.keepWithNext))
      ) {
        targetStartPage = Math.min(
          targetStartPage,
          prev.blockPages[start - 1] ?? 0
        );
        start -= 1;
        rewound = true;
      }
    }

    // If the rewind reached page 0, run the clean full multi-column slicer directly.
    if (start === 0) {
      return computePageBreaksInner(items, metrics, settings);
    }

    // Verify prefix integrity before reusing pages [0 .. startPage - 1].
    if (!options?.trustedPrefix) {
      for (let i = 0; i < start; i += 1) {
        const item = items[i];

        if (
          !item ||
          prev.keys[i] !== item.key ||
          (prev.flowFlags[i] ?? 0) !== blockFlowFlags(item)
        ) {
          return computePageBreaksInner(items, metrics, settings);
        }
      }
    }

    // Re-slice suffix `[start .. nextCount)` starting at `startPage` with
    // whole-page convergence back into untouched `prev` suffix pages.
    const startPage =
      prev.blockPages[start] ?? (prev.blockPages[start - 1] ?? 0) + 1;
    const delta = nextCount - prevCount;
    const suffixSlice = computePageBreaksInner(
      items.slice(start),
      effectiveMetrics,
      settings,
      { delta, maxDirty, prev, startOffset: start }
    ) as InternalSliceState;
    const hit = suffixSlice._convergenceHit;
    const pageShift = startPage;
    const yShift = pageShift * effectiveMetrics.pageStride;

    const mergedKeys = new Array<string>(nextCount);
    const mergedHeights = new Array<number>(nextCount);
    const mergedMargins = new Array<number>(nextCount);
    const mergedPrevMarginBottoms = new Array<number>(nextCount);
    const mergedFlowFlags = new Array<number>(nextCount);
    const mergedTrailing = new Array<number>(nextCount);
    const mergedPagesArr = new Array<number>(nextCount);
    const mergedTops = new Array<number>(nextCount);
    const mergedLefts = new Array<number>(nextCount);
    const mergedWidths = new Array<number>(nextCount);
    const mergedColumns = new Array<number>(nextCount);
    const mergedBands = new Array<number>(nextCount);
    const mergedSections = new Array<number>(nextCount);
    const mergedBreaks = new Map<string, PageBreakEntry>();

    for (let i = 0; i < start; i += 1) {
      const k = prev.keys[i] ?? '';

      mergedKeys[i] = k;
      mergedHeights[i] = prev.heights[i] ?? 0;
      mergedMargins[i] = prev.collapsedMargins[i] ?? 0;
      mergedPrevMarginBottoms[i] = prev.prevMarginBottoms?.[i] ?? 0;
      mergedFlowFlags[i] = prev.flowFlags[i] ?? 0;
      mergedTrailing[i] = prev.trailingPaddings?.[i] ?? 0;
      mergedPagesArr[i] = prev.blockPages[i] ?? 0;
      mergedTops[i] = prev.blockTops[i] ?? 0;
      mergedLefts[i] = prev.blockLefts?.[i] ?? effectiveMetrics.margins.left;
      mergedWidths[i] = prev.blockWidths?.[i] ?? effectiveMetrics.contentWidth;
      mergedColumns[i] = prev.blockColumns?.[i] ?? 0;
      mergedBands[i] = prev.blockBands?.[i] ?? 0;
      mergedSections[i] = prev.blockSectionIndices?.[i] ?? 0;

      const brk = prev.breaksByKey.get(k);

      if (brk) mergedBreaks.set(k, brk);
    }

    const prefixLastBottom =
      (prev.blockTops[start - 1] ?? 0) + (prev.heights[start - 1] ?? 0);
    const middleEnd = hit ? hit.localIdx : suffixSlice.keys.length;

    for (let j = 0; j < middleEnd; j += 1) {
      const globalIdx = start + j;
      const k = suffixSlice.keys[j] ?? '';
      const absTop = (suffixSlice.blockTops[j] ?? 0) + yShift;
      const absPage = (suffixSlice.blockPages[j] ?? 0) + pageShift;

      mergedKeys[globalIdx] = k;
      mergedHeights[globalIdx] = suffixSlice.heights[j] ?? 0;
      mergedMargins[globalIdx] = suffixSlice.collapsedMargins[j] ?? 0;
      mergedPrevMarginBottoms[globalIdx] =
        suffixSlice.prevMarginBottoms?.[j] ?? 0;
      mergedFlowFlags[globalIdx] = suffixSlice.flowFlags[j] ?? 0;
      mergedTrailing[globalIdx] = suffixSlice.trailingPaddings?.[j] ?? 0;
      mergedPagesArr[globalIdx] = absPage;
      mergedTops[globalIdx] = absTop;
      mergedLefts[globalIdx] =
        suffixSlice.blockLefts?.[j] ?? effectiveMetrics.margins.left;
      mergedWidths[globalIdx] =
        suffixSlice.blockWidths?.[j] ?? effectiveMetrics.contentWidth;
      mergedColumns[globalIdx] = suffixSlice.blockColumns?.[j] ?? 0;
      mergedBands[globalIdx] = suffixSlice.blockBands?.[j] ?? 0;
      mergedSections[globalIdx] = suffixSlice.blockSectionIndices?.[j] ?? 0;

      if (j === 0) {
        const blk = items[globalIdx];
        const desiredGap = absTop - prefixLastBottom;
        const naturalTop = prefixLastBottom + (blk?.collapsedMarginTop ?? 0);
        const appliedMarginTop = solveAppliedMarginTop(
          blk?.prevMarginBottom ?? 0,
          desiredGap
        );

        mergedBreaks.set(k, {
          ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
          appliedMarginTop,
          extraPush: absTop - naturalTop,
          index: globalIdx,
          key: k,
          pageIndex: absPage,
          targetTop: absTop,
        });
      } else {
        const brk = suffixSlice.breaksByKey.get(k);

        if (brk) {
          mergedBreaks.set(k, {
            ...brk,
            index: globalIdx,
            pageIndex: brk.pageIndex + pageShift,
            ...(brk.targetTop !== undefined
              ? { targetTop: brk.targetTop + yShift }
              : {}),
          });
        }
      }
    }

    const mergedPages: PageLayoutPage[] = prev.pages.slice(0, startPage);

    for (const sp of suffixSlice.pages) {
      mergedPages.push(
        Object.freeze({
          ...sp,
          index: sp.index + pageShift,
          sectionPageIndex: sp.sectionPageIndex + pageShift,
          top: sp.top + yShift,
        })
      );
    }

    let copiedSuffix = start;

    if (hit) {
      const tailGlobalStart = start + hit.localIdx;
      const tailPageShift = startPage + hit.localPage - hit.prevPage;
      const tailYShift = tailPageShift * effectiveMetrics.pageStride;
      const middleLastBottom = hit.domFlowBottom + yShift;

      for (let g = tailGlobalStart; g < nextCount; g += 1) {
        const oldIdx = g - delta;
        const k = prev.keys[oldIdx] ?? '';
        const absTop = (prev.blockTops[oldIdx] ?? 0) + tailYShift;
        const absPage = (prev.blockPages[oldIdx] ?? 0) + tailPageShift;

        mergedKeys[g] = k;
        mergedHeights[g] = prev.heights[oldIdx] ?? 0;
        mergedMargins[g] = prev.collapsedMargins[oldIdx] ?? 0;
        mergedPrevMarginBottoms[g] = prev.prevMarginBottoms?.[oldIdx] ?? 0;
        mergedFlowFlags[g] = prev.flowFlags[oldIdx] ?? 0;
        mergedTrailing[g] = prev.trailingPaddings?.[oldIdx] ?? 0;
        mergedPagesArr[g] = absPage;
        mergedTops[g] = absTop;
        mergedLefts[g] =
          prev.blockLefts?.[oldIdx] ?? effectiveMetrics.margins.left;
        mergedWidths[g] =
          prev.blockWidths?.[oldIdx] ?? effectiveMetrics.contentWidth;
        mergedColumns[g] = prev.blockColumns?.[oldIdx] ?? 0;
        mergedBands[g] = prev.blockBands?.[oldIdx] ?? 0;
        mergedSections[g] = prev.blockSectionIndices?.[oldIdx] ?? 0;

        if (g === tailGlobalStart) {
          const blk = items[g];
          const desiredGap = absTop - middleLastBottom;
          const naturalTop = middleLastBottom + (blk?.collapsedMarginTop ?? 0);
          const appliedMarginTop = solveAppliedMarginTop(
            blk?.prevMarginBottom ?? 0,
            desiredGap
          );

          mergedBreaks.set(k, {
            ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
            appliedMarginTop,
            extraPush: absTop - naturalTop,
            index: g,
            key: k,
            pageIndex: absPage,
            targetTop: absTop,
          });
        } else {
          const brk = prev.breaksByKey.get(k);

          if (brk) {
            mergedBreaks.set(k, {
              ...brk,
              index: g,
              pageIndex: brk.pageIndex + tailPageShift,
              ...(brk.targetTop !== undefined
                ? { targetTop: brk.targetTop + tailYShift }
                : {}),
            });
          }
        }
      }

      for (let p = hit.prevPage; p < prev.pages.length; p += 1) {
        const pp = prev.pages[p];

        mergedPages.push(
          Object.freeze({
            ...pp,
            index: pp.index + tailPageShift,
            sectionPageIndex: pp.sectionPageIndex + tailPageShift,
            top: pp.top + tailYShift,
          })
        );
      }

      copiedSuffix += nextCount - tailGlobalStart;
    }

    return {
      blockBands: mergedBands,
      blockColumns: mergedColumns,
      blockLefts: mergedLefts,
      blockPages: mergedPagesArr,
      blockSectionIndices: mergedSections,
      blockTops: mergedTops,
      blockWidths: mergedWidths,
      breaksByKey: mergedBreaks,
      collapsedMargins: mergedMargins,
      flowFlags: mergedFlowFlags,
      hasMultiColumn: true,
      heights: mergedHeights,
      keys: mergedKeys,
      metrics: effectiveMetrics,
      pageCount: Math.max(1, mergedPages.length),
      pages: mergedPages,
      prevMarginBottoms: mergedPrevMarginBottoms,
      ...(settings !== undefined ? { settings } : {}),
      trailingPaddings: mergedTrailing,
      work: {
        blocksVisited: suffixSlice.work.blocksVisited,
        breaksWritten: mergedBreaks.size,
        copiedSuffix,
      },
    };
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
    return computePageBreaksInner(items, metrics, settings);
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
        return computePageBreaksInner(items, metrics, settings);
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
        return computePageBreaksInner(items, metrics, settings);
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
  let geometryChanged = deltaLen !== 0;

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

    const nextTrailing = Math.max(0, item.trailingPadding ?? 0);

    if (
      !geometryChanged &&
      (prev.keys[i] !== item.key ||
        Math.abs((prev.heights[i] ?? 0) - height) > 0.25 ||
        Math.abs((prev.blockTops[i] ?? 0) - thisTop) > 0.25 ||
        Math.abs((prev.collapsedMargins[i] ?? 0) - collapsedMarginTop) > 0.25 ||
        (prev.flowFlags[i] ?? 0) !== itemFlags ||
        (prev.blockPages[i] ?? 0) !== thisPage ||
        Math.abs((prev.trailingPaddings?.[i] ?? 0) - nextTrailing) > 0.25)
    ) {
      geometryChanged = true;
    }

    nextKeys[i] = item.key;
    nextHeights[i] = height;
    nextMargins[i] = collapsedMarginTop;
    nextFlowFlags[i] = itemFlags;
    nextTrailingPaddings[i] = nextTrailing;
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

    const resolvedGeometryChanged =
      geometryChanged ||
      breaksWritten > 0 ||
      convergedDeltaPages !== 0 ||
      pageCount !== prev.pageCount;

    return {
      blockPages: nextPages,
      blockTops: nextTops,
      breaksByKey: prev.breaksByKey,
      collapsedMargins: nextMargins,
      flowFlags: nextFlowFlags,
      geometryChanged: resolvedGeometryChanged,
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
  const resolvedGeometryChanged =
    geometryChanged || breaksWritten > 0 || pageCount !== prev.pageCount;

  return {
    blockPages: nextPages,
    blockTops: nextTops,
    breaksByKey: prev.breaksByKey,
    collapsedMargins: nextMargins,
    flowFlags: nextFlowFlags,
    geometryChanged: resolvedGeometryChanged,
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
 * Sparse O(R + S log S) equivalent of `computeTableRowSpanGroups` for virtualized
 * tables supplying only cells with `rowSpan > 1`, avoiding O(R * C) cell scans.
 */
export const computeSparseTableRowSpanGroups = (
  rowCount: number,
  spans: ReadonlyArray<Readonly<{ row: number; rowSpan: number }>>
): number[] => {
  const safeCount = Math.max(0, Math.floor(rowCount));
  const groupStartRow = Array.from({ length: safeCount }, (_, i) => i);

  if (safeCount <= 1 || spans.length === 0) {
    return groupStartRow;
  }

  const intervals: Array<readonly [start: number, end: number]> = [];

  for (const span of spans) {
    if (
      !Number.isInteger(span.row) ||
      !Number.isInteger(span.rowSpan) ||
      span.rowSpan <= 1 ||
      span.row < 0 ||
      span.row >= safeCount
    ) {
      continue;
    }

    const end = Math.min(safeCount - 1, span.row + span.rowSpan - 1);

    if (end > span.row) {
      intervals.push([span.row, end]);
    }
  }

  if (intervals.length === 0) return groupStartRow;

  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  let curStart = intervals[0][0];
  let curEnd = intervals[0][1];

  const applyInterval = (start: number, end: number) => {
    for (let r = start; r <= end; r += 1) {
      groupStartRow[r] = start;
    }
  };

  for (let i = 1; i < intervals.length; i += 1) {
    const [nextStart, nextEnd] = intervals[i];

    if (nextStart <= curEnd) {
      if (nextEnd > curEnd) curEnd = nextEnd;
    } else {
      applyInterval(curStart, curEnd);
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  applyInterval(curStart, curEnd);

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
  const tablePageEnd = (p: number) =>
    input.getPageBodyBottom
      ? input.getPageBodyBottom(p)
      : tablePageStart(p) + metrics.contentHeight;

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
          const prevEnd = tablePageEnd(pageIndex);

          pageIndex += 1;
          pageHasRepeatedHeader = false;
          if (tablePageEnd(pageIndex) <= prevEnd + EPSILON) break;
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
              const prevEnd = tablePageEnd(pageIndex);

              pageIndex += 1;
              pageHasRepeatedHeader = false;
              if (tablePageEnd(pageIndex) <= prevEnd + EPSILON) break;
            }
            continue;
          }
        }
      }
    }

    cursorY += rowH;
    while (cursorY > tablePageEnd(pageIndex) + EPSILON) {
      const prevEnd = tablePageEnd(pageIndex);

      pageIndex += 1;
      pageHasRepeatedHeader = false;
      if (tablePageEnd(pageIndex) <= prevEnd + EPSILON) break;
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
    ...(settings.pageNumbering !== undefined
      ? { pageNumbering: Object.freeze({ ...settings.pageNumbering }) }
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
                ...(section.pageNumbering !== undefined
                  ? {
                      pageNumbering: Object.freeze({
                        ...section.pageNumbering,
                      }),
                    }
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
  settled = true,
  convergence?: Readonly<{ converged: boolean; iterations: number }>
): PageLayoutSnapshot => {
  const sink = getActiveTelemetrySink();

  if (sink === null) {
    return buildPageLayoutSnapshotInner(
      pageCount,
      settings,
      pageGap,
      computedPages,
      settled,
      convergence
    );
  }

  return runTelemetrySyncSpan(sink, TelemetryOp.PaginationSnapshot, () =>
    buildPageLayoutSnapshotInner(
      pageCount,
      settings,
      pageGap,
      computedPages,
      settled,
      convergence
    )
  );
};

const buildPageLayoutSnapshotInner = (
  pageCount: number,
  settings: PageSettings,
  pageGap = DEFAULT_PAGE_GAP,
  computedPages?: readonly PageLayoutPage[],
  settled = true,
  convergence?: Readonly<{ converged: boolean; iterations: number }>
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
    converged: convergence?.converged ?? true,
    iterations: convergence?.iterations ?? 1,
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
    left?.fill === right?.fill &&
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

const samePageNumbering = (
  left: PageNumbering | undefined,
  right: PageNumbering | undefined
): boolean =>
  left === right ||
  (left?.position === right?.position &&
    left?.showOnFirstPage === right?.showOnFirstPage &&
    left?.startAt === right?.startAt);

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
    samePageNumbering(left.pageNumbering, right.pageNumbering) &&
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
    samePageNumbering(left.pageNumbering, right.pageNumbering) &&
    samePageStoryRoots(left.headerRoots, right.headerRoots) &&
    samePageStoryRoots(left.footerRoots, right.footerRoots) &&
    samePageSections(left.sections, right.sections)
  );
};

const samePageLayoutColumns = (
  left: readonly PageLayoutColumn[] | undefined,
  right: readonly PageLayoutColumn[] | undefined
): boolean => {
  const lLen = left?.length ?? 0;
  const rLen = right?.length ?? 0;

  if (lLen !== rLen) return false;
  if (lLen === 0 || left === right) return true;

  for (let i = 0; i < lLen; i += 1) {
    const lc = left?.[i];
    const rc = right?.[i];

    if (
      !lc ||
      !rc ||
      lc.bandIndex !== rc.bandIndex ||
      lc.columnIndex !== rc.columnIndex ||
      lc.rect.top !== rc.rect.top ||
      lc.rect.left !== rc.rect.left ||
      lc.rect.width !== rc.rect.width ||
      lc.rect.height !== rc.rect.height
    ) {
      return false;
    }
  }

  return true;
};

const samePageLayoutSeparators = (
  left: readonly PageLayoutColumnSeparator[] | undefined,
  right: readonly PageLayoutColumnSeparator[] | undefined
): boolean => {
  const lLen = left?.length ?? 0;
  const rLen = right?.length ?? 0;

  if (lLen !== rLen) return false;
  if (lLen === 0 || left === right) return true;

  for (let i = 0; i < lLen; i += 1) {
    const ls = left?.[i];
    const rs = right?.[i];

    if (
      !ls ||
      !rs ||
      ls.bandIndex !== rs.bandIndex ||
      ls.x !== rs.x ||
      ls.top !== rs.top ||
      ls.height !== rs.height
    ) {
      return false;
    }
  }

  return true;
};

const samePageRect = (
  left: PageRect | undefined,
  right: PageRect | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.top === right.top &&
    left.left === right.left &&
    left.width === right.width &&
    left.height === right.height
  );
};

const samePageFootnotes = (
  left: readonly PagePlacedFootnote[] | undefined,
  right: readonly PagePlacedFootnote[] | undefined
): boolean => {
  const lLen = left?.length ?? 0;
  const rLen = right?.length ?? 0;

  if (lLen !== rLen) return false;
  if (lLen === 0 || left === right) return true;

  for (let i = 0; i < lLen; i += 1) {
    const lf = left?.[i];
    const rf = right?.[i];

    if (
      !lf ||
      !rf ||
      lf.id !== rf.id ||
      lf.originBlockKey !== rf.originBlockKey ||
      lf.height !== rf.height ||
      lf.continuedFromPrev !== rf.continuedFromPrev ||
      lf.continuedOnNext !== rf.continuedOnNext ||
      lf.lineRange?.[0] !== rf.lineRange?.[0] ||
      lf.lineRange?.[1] !== rf.lineRange?.[1]
    ) {
      return false;
    }
  }

  return true;
};

const samePageFloats = (
  left: readonly PagePlacedFloat[] | undefined,
  right: readonly PagePlacedFloat[] | undefined
): boolean => {
  const lLen = left?.length ?? 0;
  const rLen = right?.length ?? 0;

  if (lLen !== rLen) return false;
  if (lLen === 0 || left === right) return true;

  for (let i = 0; i < lLen; i += 1) {
    const lf = left?.[i];
    const rf = right?.[i];

    if (
      !lf ||
      !rf ||
      lf.id !== rf.id ||
      lf.originBlockKey !== rf.originBlockKey ||
      lf.placement !== rf.placement ||
      lf.height !== rf.height ||
      !samePageRect(lf.rect, rf.rect)
    ) {
      return false;
    }
  }

  return true;
};

export const samePageLayoutSnapshot = (
  left: PageLayoutSnapshot | null,
  right: PageLayoutSnapshot | null,
  options?: Readonly<{ ignoreConvergenceMeta?: boolean }>
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.pageCount !== right.pageCount ||
    left.pageGap !== right.pageGap ||
    left.settled !== right.settled ||
    (!options?.ignoreConvergenceMeta &&
      (left.converged !== right.converged ||
        left.iterations !== right.iterations)) ||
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
      !samePageRect(lp.contentRect, rp.contentRect) ||
      !samePageRect(lp.bodyRect, rp.bodyRect) ||
      !samePageRect(lp.footnoteRect, rp.footnoteRect) ||
      !samePageFootnotes(lp.footnotes, rp.footnotes) ||
      !samePageFloats(lp.floats, rp.floats) ||
      !samePageLayoutColumns(lp.columns, rp.columns) ||
      !samePageLayoutSeparators(lp.columnSeparators, rp.columnSeparators)
    ) {
      return false;
    }
  }

  return true;
};
