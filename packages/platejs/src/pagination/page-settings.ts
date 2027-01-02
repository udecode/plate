import type { Json, Point } from '../core';
import { isRecord } from '../internal/engine-kit';

/** Document field key storing persisted page layout settings. */
export const PAGE_SETTINGS_FIELD_KEY = 'layout.page';
/** Default vertical pixel gap rendered between consecutive pages. */
export const DEFAULT_PAGE_GAP = 24;

/** The width and the height of each paper in CSS pixels, upright. */
const PAPER = {
  letter: [816, 1056],
  tabloid: [1056, 1632],
  legal: [816, 1344],
  statement: [528, 816],
  executive: [696, 1008],
  folio: [816, 1248],
  a3: [1123, 1587],
  a4: [794, 1123],
  a5: [559, 794],
  b4: [945, 1334],
  b5: [665, 945],
} as const;

/** Standard paper size preset identifier. */
export type PagePreset = keyof typeof PAPER;
/** All 11 Google Docs paper size presets supported by pagination. */
export const PAGE_PRESETS: readonly PagePreset[] =
  /*#__PURE__*/
  Object.freeze(
    /*#__PURE__*/
    Object.keys(PAPER) as PagePreset[]
  );
/** Page orientation controlling width and height swapping. */
export type PageOrientation = 'landscape' | 'portrait';
/** Column balancing mode for multi-column sections. */
export type PageColumnFill = 'auto' | 'balance';
/** Section break placement rule controlling which page starts the next section. */
export type PageSectionBreak =
  | 'continuous'
  | 'evenPage'
  | 'nextPage'
  | 'oddPage';
/** Chrome slot where automatic page numbers render. */
export type PageNumberPosition = 'footer' | 'header';
/** Selection policy when multiple running markers appear on one page. */
export type PageRunningMarkerPolicy = 'first' | 'last';

/** Explicit page dimensions in CSS pixels. */
export type PageSizePx = Readonly<{ heightPx: number; widthPx: number }>;
/** Multi-column layout settings for a document or section. */
export type PageColumns = Readonly<{
  count: number;
  fill?: PageColumnFill;
  separator?: boolean;
  spacePx?: number;
}>;
/** Page number display and restart settings. */
export type PageNumbering = Readonly<{
  position?: PageNumberPosition;
  showOnFirstPage?: boolean;
  startAt?: number;
}>;
/** Story root identifiers for default, first, and even page headers or footers. */
export type PageStoryRoots = Readonly<{
  default?: string;
  even?: string;
  first?: string;
}>;
/** Four-sided page margins normalized to non-negative pixel values. */
export type NormalizedPageMargins = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;
/** Uniform pixel margin or explicit four-sided page margins. */
export type PageMargins = number | NormalizedPageMargins;

/** Per-section page layout overrides anchored after a top-level block index. */
export type PageSectionSettings = Readonly<{
  afterBlockIndex?: number;
  breakType?: PageSectionBreak;
  columns?: PageColumns;
  differentFirstPage?: boolean;
  footerMarginPx?: number;
  footerRoots?: PageStoryRoots;
  headerMarginPx?: number;
  headerRoots?: PageStoryRoots;
  linkFooterToPrevious?: boolean;
  linkHeaderToPrevious?: boolean;
  margins?: PageMargins;
  orientation?: PageOrientation;
  pageNumbering?: PageNumbering;
  preset?: PagePreset;
  size?: PageSizePx;
}>;
/** Section layout overrides without the positional `afterBlockIndex` boundary. */
export type PageSectionOverride = Omit<PageSectionSettings, 'afterBlockIndex'>;

/** Document-level page setup, margins, numbering, chrome roots, and sections. */
export type PageSettings = Readonly<{
  columns?: PageColumns;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
  footerMarginPx?: number;
  footerRoots?: PageStoryRoots;
  headerMarginPx?: number;
  headerRoots?: PageStoryRoots;
  margins: PageMargins;
  orientation?: PageOrientation;
  pageNumbering?: PageNumbering;
  preset: PagePreset;
  sections?: readonly PageSectionSettings[];
  size?: PageSizePx;
}>;
/** Axis-aligned rectangle in page or viewport pixel coordinates. */
export type PageRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/** One column of a page with several. */
export type PageLayoutColumn = Readonly<{
  columnIndex: number;
  rect: PageRect;
}>;
/** Vertical rule coordinates drawn between adjacent columns on a page. */
export type PageLayoutColumnSeparator = Readonly<{
  height: number;
  top: number;
  x: number;
}>;
/** Footnote placement record assigned to a laid-out page. */
export type PagePlacedFootnote = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;
/** Page range and display numbering resolved for a single document block. */
export type PageBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

/** Geometry, section, columns and footnotes of one laid-out page. Every length is in unscaled CSS pixels. */
export type PageLayoutPage = Readonly<{
  columns?: readonly PageLayoutColumn[] | undefined;
  columnSeparators?: readonly PageLayoutColumnSeparator[] | undefined;
  contentRect: PageRect;
  footnotes?: readonly PagePlacedFootnote[];
  height: number;
  index: number;
  /** Left edge of the page on the desk. */
  left: number;
  sectionIndex: number;
  sectionPageIndex: number;
  /** The row of pages that this one lies in when pages face each other. */
  spreadIndex?: number | undefined;
  top: number;
  width: number;
}>;

/** Answers where pages and blocks lie, from the layout alone. It never reads the DOM. */
export type LayoutIntrospector = Readonly<{
  /** The printed number of a page, or null for a page that does not exist. */
  getDisplayPageNumber: (pageIndex: number) => number | null;
  getPageOfBlock: (key: string) => PageBlockLocation | null;
  /** The first or the last value that the blocks of a page have for a running header or footer. */
  getRunningMarker: (
    pageIndex: number,
    kind: string,
    policy?: PageRunningMarkerPolicy
  ) => string | null;
  pageCount: number;
  /** The index of the page that a place in the document is drawn on. */
  pageOfPoint: (point: Point) => number | null;
  /** The unscaled box of a page on the desk. */
  rectOf: (pageIndex: number) => PageRect | null;
}>;

/** All pages of a document as they lie on the desk. */
export type PageLayoutSnapshot = Readonly<{
  pageCount: number;
  pageGap: number;
  /** The index of the page that a place in the document is drawn on. */
  pageOfPoint: (point: Point) => number | null;
  pages: readonly PageLayoutPage[];
  /** The unscaled box of a page on the desk. */
  rectOf: (pageIndex: number) => PageRect | null;
  settings: PageSettings;
  /** How many screen pixels a CSS pixel of a page takes. */
  zoom: number;
}>;

/** Measured header and footer chrome heights used to expand effective page margins. */
export type ChromeMarginInsets = Readonly<{
  footerHeight?: number;
  headerHeight?: number;
}>;
type ResolvedPageMetrics = Readonly<{
  contentHeight: number;
  contentWidth: number;
  margins: NormalizedPageMargins;
  pageHeight: number;
  pageWidth: number;
}>;
/** Resolved page number value and placement metadata for rendering page chrome. */
export type ResolvedPageNumberDisplay = Readonly<{
  pageCount: number;
  pageNumber: number | null;
  position: PageNumberPosition;
  showOnFirstPage: boolean;
  startAt: number;
}>;

/** Default US Letter page settings with 72px margins. */
export const DEFAULT_PAGE_SETTINGS: PageSettings = Object.freeze({
  margins: 72,
  preset: 'letter',
});

const isPagePreset = (v: unknown): v is PagePreset =>
  typeof v === 'string' && Object.hasOwn(PAPER, v);

/** Normalizes uniform or partial page margins into non-negative four-sided pixel values. */
export const normalizePageMargins = (
  m: PageMargins | null | undefined
): NormalizedPageMargins => {
  const sideOf = (side: keyof NormalizedPageMargins) =>
    length(typeof m === 'number' ? m : m?.[side]) ?? 0;
  return {
    bottom: sideOf('bottom'),
    left: sideOf('left'),
    right: sideOf('right'),
    top: sideOf('top'),
  };
};

/** Makes the margins hold a header and a footer, as far as a page keeps room for text. */
function applyChromeInsets(
  margins: NormalizedPageMargins,
  pageH: number,
  { footerHeight, headerHeight }: ChromeMarginInsets = {}
): NormalizedPageMargins {
  const most = Math.floor(pageH * 0.35);
  const more = (margin: number, band?: number) =>
    Math.max(0, Math.min(most, Math.ceil(length(band) ?? 0)) - margin);
  const top = more(margins.top, headerHeight);
  const bottom = more(margins.bottom, footerHeight);
  if (!top && !bottom) return margins;
  const text = Math.min(120, Math.max(1, Math.floor(pageH * 0.25)));
  const free = Math.max(0, pageH - text - margins.top - margins.bottom);
  const fit = (inset: number) =>
    top + bottom > free ? Math.floor((inset * free) / (top + bottom)) : inset;
  return {
    ...margins,
    bottom: margins.bottom + fit(bottom),
    top: margins.top + fit(top),
  };
}

/** The paper and the margins of a section. */
export const paperOf = (
  settings: PageSettings,
  own: PageSectionSettings | undefined,
  chromeInsets?: ChromeMarginInsets
): Pick<ResolvedPageMetrics, 'margins' | 'pageHeight' | 'pageWidth'> => {
  const size = own?.size ?? (own?.preset ? undefined : settings.size);
  const preset = own?.preset ?? settings.preset;
  const orientation = own?.orientation ?? settings.orientation;
  const [width, height]: readonly number[] =
    size && length(size.heightPx) && length(size.widthPx)
      ? [size.widthPx, size.heightPx]
      : PAPER[isPagePreset(preset) ? preset : 'letter'];
  const isTurned =
    orientation === 'landscape'
      ? height > width
      : orientation === 'portrait' && width > height;
  const [pageWidth, pageHeight] = isTurned ? [height, width] : [width, height];
  const margins = applyChromeInsets(
    normalizePageMargins(
      own?.margins ?? settings.margins ?? DEFAULT_PAGE_SETTINGS.margins
    ),
    pageHeight,
    chromeInsets
  );
  return { margins, pageHeight, pageWidth };
};

/** Computes pixel page size, margins and content dimensions from page settings. */
export const resolvePageMetrics = (
  settings: PageSettings,
  chromeInsets?: ChromeMarginInsets
): ResolvedPageMetrics => {
  const paper = paperOf(settings, undefined, chromeInsets);
  const { margins, pageHeight, pageWidth } = paper;
  return {
    contentHeight: Math.max(1, pageHeight - margins.top - margins.bottom),
    contentWidth: Math.max(1, pageWidth - margins.left - margins.right),
    ...paper,
  };
};

/** Finds the section that a top-level block lies in. Each one ends after its `afterBlockIndex`. */
export const resolveBlockSectionIndex = (
  sections: readonly PageSectionSettings[],
  blockIndex: number
): number => {
  const index = sections.findIndex(
    ({ afterBlockIndex: last }) => last === undefined || blockIndex <= last
  );
  return index === -1 ? Math.max(0, sections.length - 1) : index;
};

/** Computes displayed page numbers across all laid-out pages respecting section restarts. */
export const computeDisplayPageNumbers = (
  pages: ReadonlyArray<
    Pick<PageLayoutPage, 'sectionIndex' | 'sectionPageIndex'>
  >,
  settings: PageSettings
): readonly number[] => {
  let num = (settings.pageNumbering?.startAt ?? 1) - 1;
  return pages.map(({ sectionIndex, sectionPageIndex }) => {
    const { pageNumbering } = settings.sections?.[sectionIndex] ?? {};
    num = (sectionPageIndex ? undefined : pageNumbering?.startAt) ?? num + 1;
    return num;
  });
};

/** Resolves visibility, position, and number metadata for rendering a page's number. */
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
  const { displayPageNumber, pageCount, pageIndex, pages, pageSettings } =
    input;
  const own = input.section?.pageNumbering;
  const {
    position = 'footer',
    showOnFirstPage = true,
    startAt = 1,
  }: PageNumbering = {
    ...compact({ ...pageSettings.pageNumbering }),
    ...compact({ ...own }),
  };
  const isHidden = !showOnFirstPage && input.sectionPageIndex === 0;
  const counted =
    own?.startAt === undefined ? pageIndex : input.sectionPageIndex;
  return {
    pageCount,
    pageNumber: isHidden
      ? null
      : (displayPageNumber ??
        (pages && computeDisplayPageNumbers(pages, pageSettings)[pageIndex]) ??
        startAt + Math.max(0, counted)),
    position,
    showOnFirstPage,
    startAt,
  };
};

const compact = <T extends Record<string, unknown>>(obj: T): T =>
  Object.freeze(
    Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined))
  ) as T;

/** What a value says, or undefined when it is not valid. */
type Read<T> = (v: unknown) => T | undefined;
/** Reads the valid fields of a record. Undefined when it has fewer than it needs. */
const fields =
  <T extends object>(
    readers: { readonly [K in keyof T]-?: Read<T[K]> },
    least = 1
  ): Read<T> =>
  (v) => {
    if (!isRecord(v)) return undefined;
    const out: Record<string, unknown> = {};
    let n = 0;
    for (const [k, read] of Object.entries<Read<unknown>>(readers)) {
      const value = read(v[k]);
      if (value !== undefined) {
        out[k] = value;
        n += 1;
      }
    }
    return n < least ? undefined : (Object.freeze(out) as T);
  };
const oneOf =
  <T extends string>(...all: readonly T[]): Read<T> =>
  (v) =>
    all.find((each) => each === v);
const bool: Read<boolean> = (v) => (typeof v === 'boolean' ? v : undefined);
const numberIn =
  (least: number, most = Number.MAX_VALUE, whole = false): Read<number> =>
  (v) =>
    typeof v === 'number' &&
    (!whole || Number.isSafeInteger(v)) &&
    v >= least &&
    v <= most
      ? v
      : undefined;
const length =
  /*#__PURE__*/
  numberIn(0);
const band =
  /*#__PURE__*/
  numberIn(0, 288);
const sides =
  /*#__PURE__*/
  fields<NormalizedPageMargins>(
    { bottom: length, left: length, right: length, top: length },
    4
  );
const columns =
  /*#__PURE__*/
  fields<PageColumns>({
    count: numberIn(1, 12, true),
    fill: oneOf('auto', 'balance'),
    separator: bool,
    spacePx: length,
  });
const rootName: Read<string> = (v) =>
  (typeof v === 'string' && v.trim()) || undefined;
const roots =
  /*#__PURE__*/
  fields<PageStoryRoots>({
    default: rootName,
    even: rootName,
    first: rootName,
  });

/** Validates and normalizes an unknown page numbering configuration object. */
export const normalizePageNumbering: (v: unknown) => PageNumbering | undefined =
  /*#__PURE__*/
  fields<PageNumbering>({
    position: oneOf('header', 'footer'),
    showOnFirstPage: bool,
    startAt: (v) =>
      typeof v === 'number' && Number.isFinite(v)
        ? Math.min(99_999, Math.max(0, Math.floor(v)))
        : undefined,
  });

/** What a document and a section can both say. */
const SHARED =
  /*#__PURE__*/
  Object.freeze({
    columns: ((v) => {
      const read = columns(v);
      return read?.count && read;
    }) as Read<PageColumns>,
    differentFirstPage: bool,
    footerMarginPx: band,
    footerRoots: roots,
    headerMarginPx: band,
    headerRoots: roots,
    margins: (v: unknown) => length(v) ?? sides(v),
    orientation: oneOf<PageOrientation>('landscape', 'portrait'),
    pageNumbering: normalizePageNumbering,
    preset: (v: unknown) => (isPagePreset(v) ? v : undefined),
    size: fields<PageSizePx>(
      {
        heightPx: numberIn(Number.MIN_VALUE),
        widthPx: numberIn(Number.MIN_VALUE),
      },
      2
    ),
  });
const section =
  /*#__PURE__*/
  fields<PageSectionSettings>(
    {
      afterBlockIndex: numberIn(-1, undefined, true),
      breakType: oneOf('continuous', 'evenPage', 'nextPage', 'oddPage'),
      ...SHARED,
      linkFooterToPrevious: bool,
      linkHeaderToPrevious: bool,
    },
    0
  );
const settings =
  /*#__PURE__*/
  fields<PageSettings>({
    ...SHARED,
    differentOddEven: bool,
    sections: (v) => {
      const read = Array.isArray(v)
        ? v.flatMap((each) => section(each) ?? [])
        : [];
      return read.length ? read : undefined;
    },
  });

/** Safely decodes an unknown value into `PageSectionSettings`, or null if invalid. */
export const tryDecodePageSectionSettings = (
  raw: unknown
): PageSectionSettings | null => section(raw) ?? null;

/** Safely decodes an unknown value into `PageSettings`, or null if invalid. */
const tryDecodePageSettings = (raw: unknown): PageSettings | null => {
  const read = settings(raw);
  return read?.preset && read.margins !== undefined ? read : null;
};

/** The settings in a stored record: `{ value }`, the same inside of another `value`, or the settings alone. */
export const decodeStoredPageSettings = (
  entry: unknown
): PageSettings | null => {
  const raw = isRecord(entry) && 'value' in entry ? entry.value : entry;
  return tryDecodePageSettings(
    isRecord(raw) && 'value' in raw ? raw.value : raw
  );
};

/** Codec validating, freezing and encoding `PageSettings` values for persistence. */
export const pageSettingsCodec =
  /*#__PURE__*/
  Object.freeze({
    decode(value: unknown): PageSettings {
      const decoded = tryDecodePageSettings(value);
      if (!decoded) throw new Error('Invalid page settings.');
      return decoded;
    },
    encode: (value: PageSettings): Json =>
      pageSettingsCodec.decode(value) as unknown as Json,
  });

/** Shared editor state field descriptor persisting document page settings. */
export const paginationPageField =
  /*#__PURE__*/
  Object.freeze({
    initial: (): PageSettings | null => null,
    key: PAGE_SETTINGS_FIELD_KEY,
    persist:
      /*#__PURE__*/
      Object.freeze({
        decode: (value: unknown) => {
          const s =
            isRecord(value) &&
            value.version === 1 &&
            'value' in value &&
            Object.keys(value).length === 2
              ? value.value
              : value;
          return s === null ? null : pageSettingsCodec.decode(s);
        },
        encode: (value: PageSettings | null) =>
          value === null ? null : pageSettingsCodec.encode(value),
        version: 1,
      }),
  });

/** What a section takes from the document when it does not say it itself. */
const INHERITED = [
  'columns',
  'differentFirstPage',
  'footerMarginPx',
  'headerMarginPx',
  'margins',
  'orientation',
  'preset',
  'size',
] as const;

/** Projects base page settings and section break markers into ordered section configs. */
export const projectPageSections = (
  base: PageSettings,
  breaks: ReadonlyArray<
    Readonly<{ blockIndex: number; override?: PageSectionOverride | null }>
  >
): readonly PageSectionSettings[] => {
  const own: readonly PageSectionSettings[] = breaks.length
    ? [undefined, ...breaks].map((each, i) => ({
        ...each?.override,
        afterBlockIndex: breaks[i]?.blockIndex,
      }))
    : base.sections?.length
      ? base.sections
      : [{}];
  const out: PageSectionSettings[] = [];
  for (const each of own) {
    const prior = out.at(-1);
    const rootsOf = (kind: 'footerRoots' | 'headerRoots', isLinked = true) =>
      (isLinked || !prior) && (prior ?? base)[kind]
        ? { ...(prior ?? base)[kind], ...each[kind] }
        : each[kind];
    out.push(
      compact({
        ...Object.fromEntries(
          INHERITED.map((key) => [key, each[key] ?? base[key]])
        ),
        afterBlockIndex: each.afterBlockIndex,
        breakType: prior && (each.breakType ?? 'nextPage'),
        footerRoots: rootsOf('footerRoots', each.linkFooterToPrevious),
        headerRoots: rootsOf('headerRoots', each.linkHeaderToPrevious),
        linkFooterToPrevious: each.linkFooterToPrevious,
        linkHeaderToPrevious: each.linkHeaderToPrevious,
        pageNumbering:
          each.pageNumbering ??
          (prior && base.pageNumbering
            ? compact({ ...base.pageNumbering, startAt: undefined })
            : base.pageNumbering),
      })
    );
  }
  return out;
};
