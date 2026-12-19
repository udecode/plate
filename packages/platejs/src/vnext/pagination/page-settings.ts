import type { EditorJsonValue } from '../core';

export const PAGE_SETTINGS_FIELD_KEY = 'layout.page';
export const DEFAULT_PAGE_GAP = 24;

export type PagePreset = 'a4' | 'letter';
export type PageOrientation = 'landscape' | 'portrait';
export type PageColumnFill = 'auto' | 'balance';
export type PageSectionBreak =
  | 'continuous'
  | 'evenPage'
  | 'nextPage'
  | 'oddPage';
export type PageNumberPosition = 'footer' | 'header';
export type PageRunningMarkerPolicy = 'first' | 'last';

export type PageSizePx = Readonly<{
  heightPx: number;
  widthPx: number;
}>;

export type PageColumns = Readonly<{
  count: number;
  fill?: PageColumnFill;
  separator?: boolean;
  spacePx?: number;
}>;

export type PageNumbering = Readonly<{
  position?: PageNumberPosition;
  showOnFirstPage?: boolean;
  startAt?: number;
}>;

export type PageStoryRoots = Readonly<{
  default?: string;
  even?: string;
  first?: string;
}>;

export type PageMargins =
  | number
  | Readonly<{
      bottom: number;
      left: number;
      right: number;
      top: number;
    }>;

export type NormalizedPageMargins = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

export type PageSectionSettings = Readonly<{
  afterBlockIndex?: number;
  breakType?: PageSectionBreak;
  columns?: PageColumns;
  differentFirstPage?: boolean;
  footerRoots?: PageStoryRoots;
  headerRoots?: PageStoryRoots;
  margins?: PageMargins;
  orientation?: PageOrientation;
  pageNumbering?: PageNumbering;
  preset?: PagePreset;
  size?: PageSizePx;
}>;

export type PageSectionOverride = Omit<PageSectionSettings, 'afterBlockIndex'>;

export type PageSettings = Readonly<{
  columns?: PageColumns;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
  footerRoots?: PageStoryRoots;
  headerRoots?: PageStoryRoots;
  margins: PageMargins;
  orientation?: PageOrientation;
  pageNumbering?: PageNumbering;
  preset: PagePreset;
  sections?: readonly PageSectionSettings[];
  size?: PageSizePx;
}>;

export type PageSettingsJson = Readonly<{
  [key: string]: EditorJsonValue;
  margins:
    | number
    | Readonly<{
        bottom: number;
        left: number;
        right: number;
        top: number;
      }>;
  preset: PagePreset;
}>;

export type PageRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

export type PageBox = Readonly<{
  clipRect?: any;
  contentRect: PageRect;
  effectiveScale?: number;
  margins?: NormalizedPageMargins;
  mode?: 'paged' | 'pageless';
  pageIndex: number;
  pageRect: PageRect;
  scaleX?: number;
  scaleY?: number;
  trapped?: boolean;
  visibleContentRect?: any;
  visiblePageRect?: any;
}>;

export type PageLayoutColumn = Readonly<{
  bandIndex: number;
  columnIndex: number;
  rect: PageRect;
}>;

export type PageLayoutColumnSeparator = Readonly<{
  bandIndex: number;
  height: number;
  top: number;
  x: number;
}>;

export type PagePlacedFootnote = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;

export type PageBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

export type LayoutIntrospector = Readonly<{
  converged: boolean;
  getDisplayPageNumber: (pageIndex: number) => number | null;
  getPageOfBlock: (key: string) => PageBlockLocation | null;
  getRunningMarker: (
    pageIndex: number,
    kind: string,
    policy?: PageRunningMarkerPolicy
  ) => string | null;
  iterations: number;
  pageCount: number;
}>;

export type PageLayoutPage = Readonly<{
  bodyRect?: PageRect;
  columns?: readonly PageLayoutColumn[];
  columnSeparators?: readonly PageLayoutColumnSeparator[];
  contentRect: PageRect;
  footnoteRect?: PageRect;
  footnotes?: readonly PagePlacedFootnote[];
  height: number;
  index: number;
  sectionIndex: number;
  sectionPageIndex: number;
  top: number;
  width: number;
}>;

export type PageLayoutSnapshot = Readonly<{
  converged: boolean;
  iterations: number;
  pageCount: number;
  pageGap: number;
  pages: readonly PageLayoutPage[];
  settled: boolean;
  settings: PageSettings;
}>;

export type ChromeMarginInsets = Readonly<{
  footerHeight?: number;
  headerHeight?: number;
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

export type ResolvedPageNumberDisplay = Readonly<{
  pageCount: number;
  pageNumber: number | null;
  position: PageNumberPosition;
  showOnFirstPage: boolean;
  startAt: number;
}>;

export const DEFAULT_PAGE_SETTINGS: PageSettings = Object.freeze({
  margins: 72,
  preset: 'letter',
});

const PAGE_PRESET_SIZES: Readonly<
  Record<PagePreset, Readonly<{ height: number; width: number }>>
> = Object.freeze({
  a4: Object.freeze({ height: 1123, width: 794 }),
  letter: Object.freeze({ height: 1056, width: 816 }),
});

const MAX_CHROME_MARGIN_RATIO = 0.35;
const MIN_CHROME_CONTENT_HEIGHT = 120;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const clampNonNegativeMargin = (value: number): number =>
  Number.isFinite(value) && value >= 0 ? value : 0;

export const normalizePageMargins = (
  margins: PageMargins | null | undefined
): NormalizedPageMargins => {
  if (margins == null) {
    return { bottom: 0, left: 0, right: 0, top: 0 };
  }
  return typeof margins === 'number'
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
  if (rawHeader <= margins.top && rawFooter <= margins.bottom) return margins;

  const maxBand = Math.floor(pageHeight * MAX_CHROME_MARGIN_RATIO);
  let top = Math.min(
    Math.max(margins.top, maxBand),
    Math.max(margins.top, rawHeader)
  );
  let bottom = Math.min(
    Math.max(margins.bottom, maxBand),
    Math.max(margins.bottom, rawFooter)
  );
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
  return top === margins.top && bottom === margins.bottom
    ? margins
    : { ...margins, bottom, top };
};

export const resolvePageMetrics = (
  settings: PageSettings,
  pageGap = DEFAULT_PAGE_GAP,
  chromeInsets?: ChromeMarginInsets
): ResolvedPageMetrics => {
  const baseSize = settings?.size
    ? { height: settings.size.heightPx, width: settings.size.widthPx }
    : (PAGE_PRESET_SIZES[settings?.preset] ?? PAGE_PRESET_SIZES.letter);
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
  if (!section) return resolvePageMetrics(settings, pageGap, chromeInsets);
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

export const computeDisplayPageNumbers = (
  pages: ReadonlyArray<
    Pick<PageLayoutPage, 'sectionIndex' | 'sectionPageIndex'>
  >,
  settings: PageSettings
): readonly number[] => {
  const result = new Array<number>(pages.length);
  const { sections } = settings;
  let runningNum = settings.pageNumbering?.startAt ?? 1;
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

export const normalizePageNumbering = (
  value: unknown
): PageNumbering | undefined => {
  if (!isRecord(value)) return undefined;
  const out: {
    position?: PageNumberPosition;
    showOnFirstPage?: boolean;
    startAt?: number;
  } = {};
  if (value.position === 'header' || value.position === 'footer') {
    out.position = value.position;
  }
  if (typeof value.showOnFirstPage === 'boolean') {
    out.showOnFirstPage = value.showOnFirstPage;
  }
  if (
    typeof value.startAt === 'number' &&
    Number.isFinite(value.startAt) &&
    Number.isSafeInteger(Math.floor(value.startAt))
  ) {
    out.startAt = Math.min(99_999, Math.max(0, Math.floor(value.startAt)));
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const tryDecodePageMargins = (value: unknown): PageMargins | undefined => {
  if (isNonNegativeFinite(value)) return value;
  if (!isRecord(value)) return undefined;
  const { bottom, left, right, top } = value;
  if (![bottom, left, right, top].every(isNonNegativeFinite)) return undefined;
  return {
    bottom: bottom as number,
    left: left as number,
    right: right as number,
    top: top as number,
  };
};

const tryDecodePageColumns = (value: unknown): PageColumns | undefined => {
  if (
    !isRecord(value) ||
    typeof value.count !== 'number' ||
    !Number.isSafeInteger(value.count) ||
    value.count < 1 ||
    value.count > 12
  ) {
    return undefined;
  }
  return {
    count: value.count,
    ...(value.fill === 'auto' || value.fill === 'balance'
      ? { fill: value.fill }
      : {}),
    ...(typeof value.separator === 'boolean'
      ? { separator: value.separator }
      : {}),
    ...(isNonNegativeFinite(value.spacePx) ? { spacePx: value.spacePx } : {}),
  };
};

const tryDecodePageStoryRoots = (
  value: unknown
): PageStoryRoots | undefined => {
  if (!isRecord(value)) return undefined;
  const out: { default?: string; even?: string; first?: string } = {};
  for (const slot of ['default', 'even', 'first'] as const) {
    const raw = value[slot];
    if (isNonEmptyString(raw)) out[slot] = raw.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const tryDecodePageSectionBreak = (
  value: unknown
): PageSectionBreak | undefined =>
  value === 'continuous' ||
  value === 'evenPage' ||
  value === 'nextPage' ||
  value === 'oddPage'
    ? value
    : undefined;

export const tryDecodePageSectionSettings = (
  raw: unknown
): PageSectionSettings | null => {
  if (!isRecord(raw)) return null;
  const afterBlockIndex =
    typeof raw.afterBlockIndex === 'number' &&
    Number.isSafeInteger(raw.afterBlockIndex) &&
    raw.afterBlockIndex >= -1
      ? raw.afterBlockIndex
      : undefined;
  const breakType = tryDecodePageSectionBreak(raw.breakType);
  const columns = tryDecodePageColumns(raw.columns);
  const differentFirstPage =
    typeof raw.differentFirstPage === 'boolean'
      ? raw.differentFirstPage
      : undefined;
  const footerRoots = tryDecodePageStoryRoots(raw.footerRoots);
  const headerRoots = tryDecodePageStoryRoots(raw.headerRoots);
  const margins = tryDecodePageMargins(raw.margins);
  const orientation =
    raw.orientation === 'portrait' || raw.orientation === 'landscape'
      ? raw.orientation
      : undefined;
  const pageNumbering = normalizePageNumbering(raw.pageNumbering);
  const preset =
    raw.preset === 'a4' || raw.preset === 'letter' ? raw.preset : undefined;
  const size =
    isRecord(raw.size) &&
    isPositiveFinite(raw.size.widthPx) &&
    isPositiveFinite(raw.size.heightPx)
      ? { heightPx: raw.size.heightPx, widthPx: raw.size.widthPx }
      : undefined;

  return {
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
    ...(breakType !== undefined ? { breakType } : {}),
    ...(columns !== undefined ? { columns } : {}),
    ...(differentFirstPage !== undefined ? { differentFirstPage } : {}),
    ...(footerRoots !== undefined ? { footerRoots } : {}),
    ...(headerRoots !== undefined ? { headerRoots } : {}),
    ...(margins !== undefined ? { margins } : {}),
    ...(orientation !== undefined ? { orientation } : {}),
    ...(pageNumbering !== undefined ? { pageNumbering } : {}),
    ...(preset !== undefined ? { preset } : {}),
    ...(size !== undefined ? { size } : {}),
  };
};

export const tryDecodePageSettings = (raw: unknown): PageSettings | null => {
  if (!isRecord(raw)) return null;
  const preset =
    raw.preset === 'a4' || raw.preset === 'letter' ? raw.preset : null;
  const margins = tryDecodePageMargins(raw.margins);
  if (!preset || margins === undefined) return null;
  const baseParsed = tryDecodePageSectionSettings(raw);
  const sections = Array.isArray(raw.sections)
    ? raw.sections
        .map(tryDecodePageSectionSettings)
        .filter((s): s is PageSectionSettings => s !== null)
    : undefined;
  return {
    ...(baseParsed?.columns ? { columns: baseParsed.columns } : {}),
    ...(typeof raw.differentFirstPage === 'boolean'
      ? { differentFirstPage: raw.differentFirstPage }
      : {}),
    ...(typeof raw.differentOddEven === 'boolean'
      ? { differentOddEven: raw.differentOddEven }
      : {}),
    ...(baseParsed?.footerRoots ? { footerRoots: baseParsed.footerRoots } : {}),
    ...(baseParsed?.headerRoots ? { headerRoots: baseParsed.headerRoots } : {}),
    margins,
    ...(baseParsed?.orientation ? { orientation: baseParsed.orientation } : {}),
    ...(baseParsed?.pageNumbering
      ? { pageNumbering: baseParsed.pageNumbering }
      : {}),
    preset,
    ...(sections && sections.length > 0 ? { sections } : {}),
    ...(baseParsed?.size ? { size: baseParsed.size } : {}),
  };
};

export const decodePageSettings = (value: unknown): PageSettings => {
  const decoded = tryDecodePageSettings(value);
  if (!decoded) throw new Error('Invalid page settings.');
  return decoded;
};

export const pageSettingsCodec = Object.freeze({
  decode: decodePageSettings,
  encode: (value: PageSettings) =>
    decodePageSettings(value) as unknown as PageSettingsJson,
});

export const paginationPageField = Object.freeze({
  collab: 'shared' as const,
  history: 'push' as const,
  initial: (): PageSettings | null => null,
  key: PAGE_SETTINGS_FIELD_KEY,
  persist: Object.freeze({
    decode: (value: unknown) =>
      value === null ? null : pageSettingsCodec.decode(value),
    encode: (value: PageSettings | null) =>
      value === null ? null : pageSettingsCodec.encode(value),
    version: 1,
  }),
});

export const projectPageSections = (
  base: PageSettings,
  breaks: ReadonlyArray<
    Readonly<{
      blockIndex: number;
      override?: PageSectionOverride | null;
    }>
  >
): readonly PageSectionSettings[] => {
  if (breaks.length === 0) {
    if (base.sections && base.sections.length > 0) return base.sections;
    return [
      {
        ...(base.columns ? { columns: base.columns } : {}),
        ...(base.differentFirstPage !== undefined
          ? { differentFirstPage: base.differentFirstPage }
          : {}),
        ...(base.footerRoots ? { footerRoots: base.footerRoots } : {}),
        ...(base.headerRoots ? { headerRoots: base.headerRoots } : {}),
        margins: base.margins,
        ...(base.orientation ? { orientation: base.orientation } : {}),
        ...(base.pageNumbering ? { pageNumbering: base.pageNumbering } : {}),
        preset: base.preset,
        ...(base.size ? { size: base.size } : {}),
      },
    ];
  }
  const sections: PageSectionSettings[] = [
    {
      afterBlockIndex: breaks[0].blockIndex,
      ...(base.columns ? { columns: base.columns } : {}),
      ...(base.differentFirstPage !== undefined
        ? { differentFirstPage: base.differentFirstPage }
        : {}),
      ...(base.footerRoots ? { footerRoots: base.footerRoots } : {}),
      ...(base.headerRoots ? { headerRoots: base.headerRoots } : {}),
      margins: base.margins,
      ...(base.orientation ? { orientation: base.orientation } : {}),
      ...(base.pageNumbering ? { pageNumbering: base.pageNumbering } : {}),
      preset: base.preset,
      ...(base.size ? { size: base.size } : {}),
    },
  ];
  for (let i = 0; i < breaks.length; i += 1) {
    const cur = breaks[i].override;
    const next = breaks[i + 1];
    sections.push({
      ...(next ? { afterBlockIndex: next.blockIndex } : {}),
      breakType: cur?.breakType ?? 'nextPage',
      ...((cur?.columns ?? base.columns)
        ? { columns: cur?.columns ?? base.columns }
        : {}),
      ...(cur?.differentFirstPage !== undefined
        ? { differentFirstPage: cur.differentFirstPage }
        : base.differentFirstPage !== undefined
          ? { differentFirstPage: base.differentFirstPage }
          : {}),
      ...((cur?.footerRoots ?? base.footerRoots)
        ? { footerRoots: cur?.footerRoots ?? base.footerRoots }
        : {}),
      ...((cur?.headerRoots ?? base.headerRoots)
        ? { headerRoots: cur?.headerRoots ?? base.headerRoots }
        : {}),
      margins: cur?.margins ?? base.margins,
      ...((cur?.orientation ?? base.orientation)
        ? { orientation: cur?.orientation ?? base.orientation }
        : {}),
      ...(cur?.pageNumbering
        ? { pageNumbering: cur.pageNumbering }
        : base.pageNumbering
          ? {
              pageNumbering: {
                ...(base.pageNumbering.position
                  ? { position: base.pageNumbering.position }
                  : {}),
                ...(base.pageNumbering.showOnFirstPage !== undefined
                  ? { showOnFirstPage: base.pageNumbering.showOnFirstPage }
                  : {}),
              },
            }
          : {}),
      preset: cur?.preset ?? base.preset,
      ...((cur?.size ?? base.size) ? { size: cur?.size ?? base.size } : {}),
    });
  }
  return sections;
};

export const MAX_LAYOUT_INTROSPECTION_ITERS = 6;

export type PageInsertionBudget = Readonly<{
  maxInsertionsPerPass?: number;
  maxPasses?: number;
}>;

export const DEFAULT_PAGE_INSERTION_BUDGET: PageInsertionBudget = Object.freeze(
  {
    maxInsertionsPerPass: 64,
    maxPasses: 16,
  }
);

export type PageBlockFlowHint = Readonly<{
  breakAfter?: boolean;
  breakBefore?: boolean;
  keepTogether?: boolean;
  keepWithNext?: boolean;
}>;

export type PageBlockFootnoteCitation = Readonly<{
  definitionKey: string;
  height?: number;
  ref: string;
}>;

export type PageFlowBlock = Readonly<{
  blockKey: string;
  citations?: readonly PageBlockFootnoteCitation[];
  flow?: PageBlockFlowHint;
  height?: number;
}>;

export type PageFlowFootnote = Readonly<{
  height?: number;
  id: string;
  originBlockKey?: string;
}>;

export type PageFlowMarker = Readonly<{
  blockKey: string;
  kind: string;
  value: string;
}>;

export type PageFlowSnapshot = Readonly<{
  blocks?: readonly PageFlowBlock[];
  footnotes?: readonly PageFlowFootnote[];
  markers?: readonly PageFlowMarker[];
}>;

export type PageFlowSource =
  | PageFlowSnapshot
  | (() => PageFlowSnapshot | null | undefined);

export type PageSettingsStateField = Readonly<{
  initial: () => PageSettings;
  key: string;
}>;

export type PageSettingsSource =
  | PageSettings
  | PageSettingsStateField
  | (() => PageSettings | null | undefined);

export type PageSectionBreakEntry = Readonly<{
  blockIndex: number;
  override?: PageSectionOverride | null;
}>;
