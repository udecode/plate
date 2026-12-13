import type {
  PageColumns,
  PageLayoutPage,
  PageMargins,
  PageNumberPosition,
  PagePreset,
  PageSectionSettings,
  PageSettings,
} from './index';

export const DEFAULT_PAGE_GAP = 24;

const PAGE_PRESET_SIZES: Readonly<
  Record<PagePreset, Readonly<{ height: number; width: number }>>
> = Object.freeze({
  a4: Object.freeze({ height: 1123, width: 794 }),
  letter: Object.freeze({ height: 1056, width: 816 }),
});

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

/** Resolved physical page dimensions, content box, margins, and inter-page stride in CSS pixels. */
export type ResolvedPageMetrics = Readonly<{
  contentHeight: number;
  contentWidth: number;
  margins: NormalizedPageMargins;
  pageGap: number;
  pageHeight: number;
  pageStride: number;
  pageWidth: number;
}>;

/** Resolved Word/OOXML display page number, total page count, and visibility for one paginated sheet. */
export type ResolvedPageNumberDisplay = Readonly<{
  pageCount: number;
  pageNumber: number | null;
  position: PageNumberPosition;
  showOnFirstPage: boolean;
  startAt: number;
}>;

const MAX_CHROME_MARGIN_RATIO = 0.35;
const MIN_CHROME_CONTENT_HEIGHT = 120;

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

const clampNonNegativeMargin = (value: number): number =>
  Number.isFinite(value) && value >= 0 ? value : 0;

/** Normalize uniform or per-side `PageMargins` into clamped non-negative top, right, bottom, and left pixel insets. */
export const normalizePageMargins = (
  margins: PageMargins
): NormalizedPageMargins =>
  typeof margins === 'number'
    ? {
        bottom: clampNonNegativeMargin(margins),
        left: clampNonNegativeMargin(margins),
        right: clampNonNegativeMargin(margins),
        top: clampNonNegativeMargin(margins),
      }
    : {
        bottom: clampNonNegativeMargin(margins.bottom),
        left: clampNonNegativeMargin(margins.left),
        right: clampNonNegativeMargin(margins.right),
        top: clampNonNegativeMargin(margins.top),
      };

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

/** Compute resolved page and content dimensions in CSS pixels for document-level `PageSettings`. */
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

/** Resolve the 0-based section index owning `blockIndex` using the inclusive boundary rule. */
export const resolveBlockSectionIndex = (
  settingsOrSections: PageSettings | readonly PageSectionSettings[] | undefined,
  blockIndex: number,
  fromSection = 0
): number => {
  const sections = Array.isArray(settingsOrSections)
    ? settingsOrSections
    : (settingsOrSections as PageSettings | undefined)?.sections;

  if (!sections || sections.length <= 1) return fromSection;
  let section = fromSection;

  while (section < sections.length - 1) {
    const boundary = sections[section]?.afterBlockIndex;

    if (boundary === undefined || blockIndex <= boundary) break;
    section += 1;
  }

  return section;
};

/** Compute resolved page and content dimensions in CSS pixels for one section index or explicit `PageSectionSettings`. */
export const resolveSectionPageMetrics = (
  settings: PageSettings,
  sectionOrIndex: number | PageSectionSettings,
  pageGap = DEFAULT_PAGE_GAP,
  chromeInsets?: ChromeMarginInsets
): ResolvedPageMetrics => {
  const section =
    typeof sectionOrIndex === 'number'
      ? settings.sections?.[sectionOrIndex]
      : sectionOrIndex;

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

/**
 * Single authoritative logical display page number counter across sections.
 * Honors document and per-section `pageNumbering.startAt` independently of
 * whether first-page chrome labels are hidden (`showOnFirstPage: false`).
 */
export const computeDisplayPageNumbers = (
  pages: ReadonlyArray<
    Pick<PageLayoutPage, 'sectionIndex' | 'sectionPageIndex'>
  >,
  settings: PageSettings
): readonly number[] => {
  const result = new Array<number>(pages.length);
  const { sections } = settings;
  const docStartAt = settings.pageNumbering?.startAt ?? 1;
  let runningNum = docStartAt;

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    const section = sections?.[page.sectionIndex];

    if (
      page.sectionPageIndex === 0 &&
      section?.pageNumbering?.startAt !== undefined
    ) {
      runningNum = section.pageNumbering.startAt;
    } else if (i > 0) {
      runningNum += 1;
    }

    result[i] = runningNum;
  }

  return result;
};

/**
 * Resolve displayed page number and chrome position for one rendered page.
 * Follows Word/OOXML semantics: `showOnFirstPage: false` suppresses the first
 * page label (`pageNumber: null`) without shifting subsequent logical numbers.
 * Pass `displayPageNumber` (from `LayoutIntrospector`) or `pages` so continuing
 * sections inherit prior section restarts accurately.
 */
export const resolvePageNumberDisplay = (
  input: Readonly<{
    displayPageNumber?: number | null;
    pageCount: number;
    pageIndex: number;
    pages?: ReadonlyArray<
      Pick<PageLayoutPage, 'sectionIndex' | 'sectionPageIndex'>
    >;
    pageSettings: PageSettings;
    section?: PageSectionSettings;
    sectionPageIndex: number;
  }>
): ResolvedPageNumberDisplay => {
  const {
    displayPageNumber,
    pageCount,
    pageIndex,
    pages,
    pageSettings,
    section,
    sectionPageIndex,
  } = input;
  const docNumbering = pageSettings.pageNumbering;
  const secNumbering = section?.pageNumbering;
  const position: PageNumberPosition =
    secNumbering?.position ?? docNumbering?.position ?? 'footer';
  const showOnFirstPage =
    secNumbering?.showOnFirstPage ?? docNumbering?.showOnFirstPage ?? true;
  const startAt = secNumbering?.startAt ?? docNumbering?.startAt ?? 1;

  if (!showOnFirstPage && sectionPageIndex === 0) {
    return {
      pageCount,
      pageNumber: null,
      position,
      showOnFirstPage,
      startAt,
    };
  }

  let logicalNumber: number;

  if (typeof displayPageNumber === 'number') {
    logicalNumber = displayPageNumber;
  } else if (pages && pageIndex >= 0 && pageIndex < pages.length) {
    logicalNumber =
      computeDisplayPageNumbers(pages, pageSettings)[pageIndex] ??
      startAt + pageIndex;
  } else {
    const baseIndex =
      secNumbering?.startAt !== undefined ? sectionPageIndex : pageIndex;

    logicalNumber = startAt + Math.max(0, baseIndex);
  }

  return {
    pageCount,
    pageNumber: logicalNumber,
    position,
    showOnFirstPage,
    startAt,
  };
};
