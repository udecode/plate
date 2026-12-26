import type { EditorJsonValue } from '../core';
import { defineStateField } from '../core/editor-state';

/** Document field key storing persisted page layout settings. */
export const PAGE_SETTINGS_FIELD_KEY = 'layout.page';
/** Default vertical pixel gap rendered between consecutive pages. */
export const DEFAULT_PAGE_GAP = 24;
/** Maximum pagination convergence passes allowed during layout introspection. */
export const MAX_LAYOUT_INTROSPECTION_ITERS = 6;

/** All 11 Google Docs paper size presets supported by pagination. */
export const PAGE_PRESETS = [
  'letter',
  'tabloid',
  'legal',
  'statement',
  'executive',
  'folio',
  'a3',
  'a4',
  'a5',
  'b4',
  'b5',
] as const;

/** Standard paper size preset identifier. */
export type PagePreset = (typeof PAGE_PRESETS)[number];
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

/** JSON-serializable representation of `PageSettings`. */
export type PageSettingsJson = Readonly<{
  [key: string]: EditorJsonValue;
  margins: PageMargins;
  preset: PagePreset;
}>;
/** Axis-aligned rectangle in page or viewport pixel coordinates. */
export type PageRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/** Measured viewport and content box geometry for one rendered page. */
export type PageBox = Readonly<{
  clipRect?: PageRect | null;
  contentRect: PageRect;
  effectiveScale?: number;
  margins?: NormalizedPageMargins;
  mode?: 'paged' | 'pageless';
  pageIndex: number;
  pageRect: PageRect;
  scaleX?: number;
  scaleY?: number;
  trapped?: boolean;
  visibleContentRect?: PageRect | null;
  visiblePageRect?: PageRect | null;
}>;

/** Column geometry box within a multi-column page band. */
export type PageLayoutColumn = Readonly<{
  bandIndex: number;
  columnIndex: number;
  rect: PageRect;
}>;
/** Vertical rule coordinates drawn between adjacent columns on a page. */
export type PageLayoutColumnSeparator = Readonly<{
  bandIndex: number;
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

/** Read-only query interface for resolved page counts, block locations, and running markers. */
export type LayoutIntrospector = Readonly<{
  converged: boolean;
  ensureSettled?: (options?: {
    readonly signal?: { readonly aborted: boolean };
  }) => Promise<PageLayoutSnapshot>;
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

/** Geometry, section metadata, columns, and footnotes for a single laid-out page. */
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

/** Complete pagination layout snapshot emitted after a layout pass. */
export type PageLayoutSnapshot = Readonly<{
  converged: boolean;
  iterations: number;
  pageCount: number;
  pageGap: number;
  pages: readonly PageLayoutPage[];
  settled: boolean;
  settings: PageSettings;
}>;

/** Measured header and footer chrome heights used to expand effective page margins. */
export type ChromeMarginInsets = Readonly<{
  footerHeight?: number;
  headerHeight?: number;
}>;
/** Resolved pixel dimensions, margins, content box, and vertical stride for a page. */
export type ResolvedPageMetrics = Readonly<{
  contentHeight: number;
  contentWidth: number;
  margins: NormalizedPageMargins;
  pageGap: number;
  pageHeight: number;
  pageStride: number;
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

/** Per-pass and total budget limits for layout-driven page insertions. */
export type PageInsertionBudget = Readonly<{
  maxInsertionsPerPass?: number;
  maxPasses?: number;
}>;
/** Pagination break and keep constraints attached to a flow block. */
export type PageBlockFlowHint = Readonly<{
  breakAfter?: boolean;
  breakBefore?: boolean;
  keepTogether?: boolean;
  keepWithNext?: boolean;
}>;
/** Footnote citation reference declared on a flow block. */
export type PageBlockFootnoteCitation = Readonly<{
  definitionKey: string;
  height?: number;
  ref: string;
}>;
/** Block-level flow hints, citations, and optional height override for pagination. */
export type PageFlowBlock = Readonly<{
  blockKey: string;
  citations?: readonly PageBlockFootnoteCitation[];
  flow?: PageBlockFlowHint;
  height?: number;
}>;
/** Standalone footnote entry supplied in a `PageFlowSnapshot`. */
export type PageFlowFootnote = Readonly<{
  height?: number;
  id: string;
  originBlockKey?: string;
}>;
/** Running marker emitted by a block for page header and footer lookup. */
export type PageFlowMarker = Readonly<{
  blockKey: string;
  kind: string;
  value: string;
}>;
/** Snapshot of block flow hints, footnotes, and running markers fed into pagination. */
export type PageFlowSnapshot = Readonly<{
  blocks?: readonly PageFlowBlock[];
  footnotes?: readonly PageFlowFootnote[];
  markers?: readonly PageFlowMarker[];
}>;
/** Static snapshot or getter supplying pagination flow hints and markers. */
export type PageFlowSource =
  | PageFlowSnapshot
  | (() => PageFlowSnapshot | null | undefined);
/** Minimal state-field descriptor accepted as a `PageSettingsSource`. */
export type PageSettingsStateField = Readonly<{
  initial: () => PageSettings;
  key: string;
}>;
/** Static settings, state field, or getter supplying active `PageSettings`. */
export type PageSettingsSource =
  | PageSettings
  | PageSettingsStateField
  | (() => PageSettings | null | undefined);
/** Section break boundary pairing a top-level block index with optional section overrides. */
export type PageSectionBreakEntry = Readonly<{
  blockIndex: number;
  override?: PageSectionOverride | null;
}>;

/** Default US Letter page settings with 72px margins. */
export const DEFAULT_PAGE_SETTINGS: PageSettings = Object.freeze({
  margins: 72,
  preset: 'letter',
});
/** Default pass and insertion limits for pagination footnote and marker placement. */
export const DEFAULT_PAGE_INSERTION_BUDGET: PageInsertionBudget = Object.freeze(
  { maxInsertionsPerPass: 64, maxPasses: 16 }
);

const PAGE_PRESET_SET: ReadonlySet<string> = new Set(PAGE_PRESETS);
const isPagePreset = (v: unknown): v is PagePreset =>
  typeof v === 'string' && PAGE_PRESET_SET.has(v);

const PAGE_PRESET_SIZES: Readonly<
  Record<PagePreset, Readonly<{ height: number; width: number }>>
> = Object.freeze({
  a3: Object.freeze({ height: 1587, width: 1123 }),
  a4: Object.freeze({ height: 1123, width: 794 }),
  a5: Object.freeze({ height: 794, width: 559 }),
  b4: Object.freeze({ height: 1334, width: 945 }),
  b5: Object.freeze({ height: 945, width: 665 }),
  executive: Object.freeze({ height: 1008, width: 696 }),
  folio: Object.freeze({ height: 1248, width: 816 }),
  legal: Object.freeze({ height: 1344, width: 816 }),
  letter: Object.freeze({ height: 1056, width: 816 }),
  statement: Object.freeze({ height: 816, width: 528 }),
  tabloid: Object.freeze({ height: 1632, width: 1056 }),
});

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isPos = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNeg = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;
const clampM = (v: number) => (Number.isFinite(v) && v >= 0 ? v : 0);

/** Normalizes uniform or partial page margins into non-negative four-sided pixel values. */
export const normalizePageMargins = (
  m: PageMargins | null | undefined
): NormalizedPageMargins =>
  m == null
    ? { bottom: 0, left: 0, right: 0, top: 0 }
    : typeof m === 'number'
      ? { bottom: clampM(m), left: clampM(m), right: clampM(m), top: clampM(m) }
      : {
          bottom: clampM(m.bottom),
          left: clampM(m.left),
          right: clampM(m.right),
          top: clampM(m.top),
        };

function applyChromeInsets(
  margins: NormalizedPageMargins,
  pageH: number,
  insets?: ChromeMarginInsets
): NormalizedPageMargins {
  if (!insets) return margins;
  const h = isPos(insets.headerHeight) ? Math.ceil(insets.headerHeight) : 0;
  const f = isPos(insets.footerHeight) ? Math.ceil(insets.footerHeight) : 0;
  if (h <= margins.top && f <= margins.bottom) return margins;
  const maxBand = Math.floor(pageH * 0.35);
  let top = Math.min(Math.max(margins.top, maxBand), Math.max(margins.top, h));
  let bottom = Math.min(
    Math.max(margins.bottom, maxBand),
    Math.max(margins.bottom, f)
  );
  const maxCombined = Math.max(
    margins.top + margins.bottom,
    pageH - Math.min(120, Math.max(1, Math.floor(pageH * 0.25)))
  );
  if (top + bottom > maxCombined) {
    const et = Math.max(0, top - margins.top);
    const eb = Math.max(0, bottom - margins.bottom);
    if (et + eb > 0) {
      const scale =
        Math.max(0, maxCombined - margins.top - margins.bottom) / (et + eb);
      top = margins.top + Math.floor(et * scale);
      bottom = margins.bottom + Math.floor(eb * scale);
    }
  }
  return top === margins.top && bottom === margins.bottom
    ? margins
    : { ...margins, bottom, top };
}

function resolveMetricsFromSpec(
  rawSize: PageSizePx | undefined,
  preset: PagePreset | undefined,
  orientation: PageOrientation | undefined,
  rawMargins: PageMargins,
  pageGap: number,
  chromeInsets?: ChromeMarginInsets
): ResolvedPageMetrics {
  const base =
    rawSize && isPos(rawSize.heightPx) && isPos(rawSize.widthPx)
      ? { height: rawSize.heightPx, width: rawSize.widthPx }
      : (PAGE_PRESET_SIZES[preset ?? 'letter'] ?? PAGE_PRESET_SIZES.letter);
  const flip =
    (orientation === 'landscape' && base.height > base.width) ||
    (orientation === 'portrait' && base.width > base.height);
  const size = flip ? { height: base.width, width: base.height } : base;
  const margins = applyChromeInsets(
    normalizePageMargins(rawMargins),
    size.height,
    chromeInsets
  );
  const safeGap = isNonNeg(pageGap) ? pageGap : DEFAULT_PAGE_GAP;
  return {
    contentHeight: Math.max(1, size.height - margins.top - margins.bottom),
    contentWidth: Math.max(1, size.width - margins.left - margins.right),
    margins,
    pageGap: safeGap,
    pageHeight: size.height,
    pageStride: size.height + safeGap,
    pageWidth: size.width,
  };
}

/** Computes pixel page size, margins, content dimensions, and stride from page settings. */
export const resolvePageMetrics = (
  settings: PageSettings,
  pageGap = DEFAULT_PAGE_GAP,
  chromeInsets?: ChromeMarginInsets
): ResolvedPageMetrics =>
  resolveMetricsFromSpec(
    settings?.size,
    settings?.preset,
    settings?.orientation,
    settings?.margins ?? DEFAULT_PAGE_SETTINGS.margins,
    pageGap,
    chromeInsets
  );

/** Finds which page section index owns a given top-level block index. */
export const resolveBlockSectionIndex = (
  settingsOrSections: PageSettings | readonly PageSectionSettings[] | undefined,
  blockIndex: number,
  fromSection = 0
): number => {
  const sections = Array.isArray(settingsOrSections)
    ? settingsOrSections
    : (settingsOrSections as PageSettings | undefined)?.sections;
  if (!sections || sections.length <= 1) return fromSection;
  let sec = fromSection;
  while (sec < sections.length - 1) {
    const boundary = sections[sec]?.afterBlockIndex;
    if (boundary === undefined || blockIndex <= boundary) break;
    sec += 1;
  }
  return sec;
};

/** Resolves effective pixel page metrics for a specific document section. */
export const resolveSectionPageMetrics = (
  settings: PageSettings,
  sectionOrIndex: number | PageSectionSettings,
  pageGap = DEFAULT_PAGE_GAP,
  chromeInsets?: ChromeMarginInsets
): ResolvedPageMetrics => {
  const sec =
    typeof sectionOrIndex === 'number'
      ? settings.sections?.[sectionOrIndex]
      : sectionOrIndex;
  return sec
    ? resolveMetricsFromSpec(
        sec.size ?? (sec.preset ? undefined : settings.size),
        sec.preset ?? settings.preset,
        sec.orientation ?? settings.orientation,
        sec.margins ?? settings.margins,
        pageGap,
        chromeInsets
      )
    : resolvePageMetrics(settings, pageGap, chromeInsets);
};

/** Computes displayed page numbers across all laid-out pages respecting section restarts. */
export const computeDisplayPageNumbers = (
  pages: ReadonlyArray<
    Pick<PageLayoutPage, 'sectionIndex' | 'sectionPageIndex'>
  >,
  settings: PageSettings
): readonly number[] => {
  const out = new Array<number>(pages.length);
  let num = settings.pageNumbering?.startAt ?? 1;
  for (let i = 0; i < pages.length; i += 1) {
    const s =
      settings.sections?.[pages[i].sectionIndex]?.pageNumbering?.startAt;
    if (pages[i].sectionPageIndex === 0 && s !== undefined) num = s;
    else if (i > 0) num += 1;
    out[i] = num;
  }
  return out;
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
  const d = input.pageSettings.pageNumbering;
  const s = input.section?.pageNumbering;
  const position: PageNumberPosition = s?.position ?? d?.position ?? 'footer';
  const showOnFirstPage = s?.showOnFirstPage ?? d?.showOnFirstPage ?? true;
  const startAt = s?.startAt ?? d?.startAt ?? 1;
  if (!showOnFirstPage && input.sectionPageIndex === 0) {
    return {
      pageCount: input.pageCount,
      pageNumber: null,
      position,
      showOnFirstPage,
      startAt,
    };
  }
  const pageNumber =
    typeof input.displayPageNumber === 'number'
      ? input.displayPageNumber
      : input.pages &&
          input.pageIndex >= 0 &&
          input.pageIndex < input.pages.length
        ? (computeDisplayPageNumbers(input.pages, input.pageSettings)[
            input.pageIndex
          ] ?? startAt + input.pageIndex)
        : startAt +
          Math.max(
            0,
            s?.startAt !== undefined ? input.sectionPageIndex : input.pageIndex
          );
  return {
    pageCount: input.pageCount,
    pageNumber,
    position,
    showOnFirstPage,
    startAt,
  };
};

/** Validates and normalizes an unknown page numbering configuration object. */
export const normalizePageNumbering = (
  v: unknown
): PageNumbering | undefined => {
  if (!isRecord(v)) return undefined;
  const out: {
    position?: PageNumberPosition;
    showOnFirstPage?: boolean;
    startAt?: number;
  } = {};
  if (v.position === 'header' || v.position === 'footer') {
    out.position = v.position;
  }
  if (typeof v.showOnFirstPage === 'boolean') {
    out.showOnFirstPage = v.showOnFirstPage;
  }
  if (typeof v.startAt === 'number' && Number.isFinite(v.startAt)) {
    out.startAt = Math.min(99_999, Math.max(0, Math.floor(v.startAt)));
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const tryMargins = (v: unknown): PageMargins | undefined => {
  if (isNonNeg(v)) return v;
  if (!isRecord(v) || ![v.bottom, v.left, v.right, v.top].every(isNonNeg)) {
    return undefined;
  }
  return {
    bottom: v.bottom as number,
    left: v.left as number,
    right: v.right as number,
    top: v.top as number,
  };
};
const tryColumns = (v: unknown): PageColumns | undefined =>
  isRecord(v) &&
  typeof v.count === 'number' &&
  Number.isSafeInteger(v.count) &&
  v.count >= 1 &&
  v.count <= 12
    ? {
        count: v.count,
        ...(v.fill === 'auto' || v.fill === 'balance' ? { fill: v.fill } : {}),
        ...(typeof v.separator === 'boolean' ? { separator: v.separator } : {}),
        ...(isNonNeg(v.spacePx) ? { spacePx: v.spacePx } : {}),
      }
    : undefined;
const tryRoots = (v: unknown): PageStoryRoots | undefined => {
  if (!isRecord(v)) return undefined;
  const out: { default?: string; even?: string; first?: string } = {};
  for (const k of ['default', 'even', 'first'] as const) {
    if (typeof v[k] === 'string' && v[k].trim()) out[k] = v[k].trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/** Safely decodes an unknown value into `PageSectionSettings`, or null if invalid. */
export const tryDecodePageSectionSettings = (
  raw: unknown
): PageSectionSettings | null => {
  if (!isRecord(raw)) return null;
  const breakType =
    raw.breakType === 'continuous' ||
    raw.breakType === 'evenPage' ||
    raw.breakType === 'nextPage' ||
    raw.breakType === 'oddPage'
      ? raw.breakType
      : undefined;
  const size =
    isRecord(raw.size) && isPos(raw.size.widthPx) && isPos(raw.size.heightPx)
      ? { heightPx: raw.size.heightPx, widthPx: raw.size.widthPx }
      : undefined;
  const afterBlockIndex =
    typeof raw.afterBlockIndex === 'number' &&
    Number.isSafeInteger(raw.afterBlockIndex) &&
    raw.afterBlockIndex >= -1
      ? raw.afterBlockIndex
      : undefined;
  const columns = tryColumns(raw.columns);
  const footerRoots = tryRoots(raw.footerRoots);
  const headerRoots = tryRoots(raw.headerRoots);
  const margins = tryMargins(raw.margins);
  const orientation =
    raw.orientation === 'portrait' || raw.orientation === 'landscape'
      ? raw.orientation
      : undefined;
  const pageNumbering = normalizePageNumbering(raw.pageNumbering);
  const preset = isPagePreset(raw.preset) ? raw.preset : undefined;
  const headerMarginPx =
    isNonNeg(raw.headerMarginPx) && raw.headerMarginPx <= 288
      ? raw.headerMarginPx
      : undefined;
  const footerMarginPx =
    isNonNeg(raw.footerMarginPx) && raw.footerMarginPx <= 288
      ? raw.footerMarginPx
      : undefined;
  return {
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
    ...(breakType ? { breakType } : {}),
    ...(columns ? { columns } : {}),
    ...(typeof raw.differentFirstPage === 'boolean'
      ? { differentFirstPage: raw.differentFirstPage }
      : {}),
    ...(footerMarginPx !== undefined ? { footerMarginPx } : {}),
    ...(footerRoots ? { footerRoots } : {}),
    ...(headerMarginPx !== undefined ? { headerMarginPx } : {}),
    ...(headerRoots ? { headerRoots } : {}),
    ...(typeof raw.linkFooterToPrevious === 'boolean'
      ? { linkFooterToPrevious: raw.linkFooterToPrevious }
      : {}),
    ...(typeof raw.linkHeaderToPrevious === 'boolean'
      ? { linkHeaderToPrevious: raw.linkHeaderToPrevious }
      : {}),
    ...(margins !== undefined ? { margins } : {}),
    ...(orientation ? { orientation } : {}),
    ...(pageNumbering ? { pageNumbering } : {}),
    ...(preset ? { preset } : {}),
    ...(size ? { size } : {}),
  };
};

/** Safely decodes an unknown value into `PageSettings`, or null if invalid. */
export const tryDecodePageSettings = (raw: unknown): PageSettings | null => {
  if (!isRecord(raw)) return null;
  const preset = isPagePreset(raw.preset) ? raw.preset : null;
  const margins = tryMargins(raw.margins);
  if (!preset || margins === undefined) return null;
  const base = tryDecodePageSectionSettings(raw);
  const sections = Array.isArray(raw.sections)
    ? raw.sections
        .map(tryDecodePageSectionSettings)
        .filter((s): s is PageSectionSettings => s !== null)
    : undefined;
  return {
    ...(base?.columns ? { columns: base.columns } : {}),
    ...(typeof raw.differentFirstPage === 'boolean'
      ? { differentFirstPage: raw.differentFirstPage }
      : {}),
    ...(typeof raw.differentOddEven === 'boolean'
      ? { differentOddEven: raw.differentOddEven }
      : {}),
    ...(base?.footerMarginPx !== undefined
      ? { footerMarginPx: base.footerMarginPx }
      : {}),
    ...(base?.footerRoots ? { footerRoots: base.footerRoots } : {}),
    ...(base?.headerMarginPx !== undefined
      ? { headerMarginPx: base.headerMarginPx }
      : {}),
    ...(base?.headerRoots ? { headerRoots: base.headerRoots } : {}),
    margins,
    ...(base?.orientation ? { orientation: base.orientation } : {}),
    ...(base?.pageNumbering ? { pageNumbering: base.pageNumbering } : {}),
    preset,
    ...(sections?.length ? { sections } : {}),
    ...(base?.size ? { size: base.size } : {}),
  };
};

/** Decodes an unknown value into `PageSettings`, throwing on invalid input. */
export const decodePageSettings = (value: unknown): PageSettings => {
  const decoded = tryDecodePageSettings(value);
  if (!decoded) throw new Error('Invalid page settings.');
  return decoded;
};

/** Codec validating and encoding `PageSettings` values for persistence. */
export const pageSettingsCodec = Object.freeze({
  decode: decodePageSettings,
  encode: (value: PageSettings) =>
    decodePageSettings(value) as unknown as PageSettingsJson,
});

/** Shared editor state field descriptor persisting document page settings. */
export const paginationPageField =
  /*#__PURE__*/
  defineStateField<PageSettings | null>({
    collab: 'shared',
    history: 'push',
    initial: (): PageSettings | null => null,
    key: PAGE_SETTINGS_FIELD_KEY,
    persist: Object.freeze({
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

/** Projects base page settings and section break markers into ordered section configs. */
export const projectPageSections = (
  base: PageSettings,
  breaks: ReadonlyArray<
    Readonly<{ blockIndex: number; override?: PageSectionOverride | null }>
  >
): readonly PageSectionSettings[] => {
  const mergeSec = (
    cur?: PageSectionOverride | null,
    afterBlockIndex?: number,
    isFollow?: boolean,
    prev?: PageSectionSettings
  ): PageSectionSettings => {
    const inhNum = base.pageNumbering
      ? {
          ...(base.pageNumbering.position
            ? { position: base.pageNumbering.position }
            : {}),
          ...(base.pageNumbering.showOnFirstPage !== undefined
            ? { showOnFirstPage: base.pageNumbering.showOnFirstPage }
            : {}),
        }
      : undefined;
    const cols = cur?.columns ?? base.columns;
    const diffFirst = cur?.differentFirstPage ?? base.differentFirstPage;
    const linkHeader = cur?.linkHeaderToPrevious;
    const linkFooter = cur?.linkFooterToPrevious;
    const mergeStoryRoots = (
      fallback?: PageStoryRoots,
      own?: PageStoryRoots
    ): PageStoryRoots | undefined =>
      own && fallback ? { ...fallback, ...own } : (own ?? fallback);
    const fRoots = !isFollow
      ? mergeStoryRoots(base.footerRoots, cur?.footerRoots)
      : linkFooter === false
        ? cur?.footerRoots
        : mergeStoryRoots(prev?.footerRoots, cur?.footerRoots);
    const hRoots = !isFollow
      ? mergeStoryRoots(base.headerRoots, cur?.headerRoots)
      : linkHeader === false
        ? cur?.headerRoots
        : mergeStoryRoots(prev?.headerRoots, cur?.headerRoots);
    const headerMarginPx = cur?.headerMarginPx ?? base.headerMarginPx;
    const footerMarginPx = cur?.footerMarginPx ?? base.footerMarginPx;
    const orient = cur?.orientation ?? base.orientation;
    const sz = cur?.size ?? base.size;
    const pNum = cur?.pageNumbering ?? (isFollow ? inhNum : base.pageNumbering);
    return {
      ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
      ...(isFollow ? { breakType: cur?.breakType ?? 'nextPage' } : {}),
      ...(cols ? { columns: cols } : {}),
      ...(diffFirst !== undefined ? { differentFirstPage: diffFirst } : {}),
      ...(footerMarginPx !== undefined ? { footerMarginPx } : {}),
      ...(fRoots ? { footerRoots: fRoots } : {}),
      ...(headerMarginPx !== undefined ? { headerMarginPx } : {}),
      ...(hRoots ? { headerRoots: hRoots } : {}),
      ...(linkFooter !== undefined ? { linkFooterToPrevious: linkFooter } : {}),
      ...(linkHeader !== undefined ? { linkHeaderToPrevious: linkHeader } : {}),
      margins: cur?.margins ?? base.margins,
      ...(orient ? { orientation: orient } : {}),
      ...(pNum ? { pageNumbering: pNum } : {}),
      preset: cur?.preset ?? base.preset,
      ...(sz ? { size: sz } : {}),
    };
  };
  if (breaks.length === 0) {
    if (!base.sections?.length) return [mergeSec()];
    const normalized: PageSectionSettings[] = [];
    for (let i = 0; i < base.sections.length; i += 1) {
      const s = base.sections[i];
      normalized.push(
        mergeSec(s, s?.afterBlockIndex, i > 0, normalized.at(-1))
      );
    }
    return normalized;
  }
  const out: PageSectionSettings[] = [
    mergeSec(undefined, breaks[0].blockIndex, false),
  ];
  for (let i = 0; i < breaks.length; i += 1) {
    const b = breaks[i];
    out.push(mergeSec(b.override, breaks[i + 1]?.blockIndex, true, out.at(-1)));
  }
  return out;
};

/** Resolves effective header and footer story roots for `sectionIndex` across `linkHeaderToPrevious`/`linkFooterToPrevious` chains. */
export const resolveSectionStoryRoots = (
  settings: PageSettings,
  sectionIndex: number
): Readonly<{
  footerRoots?: PageStoryRoots;
  headerRoots?: PageStoryRoots;
}> => {
  const { sections } = settings;
  if (!sections?.length || sectionIndex < 0) {
    return {
      footerRoots: settings.footerRoots,
      headerRoots: settings.headerRoots,
    };
  }
  const mergeStoryRoots = (
    fallback?: PageStoryRoots,
    own?: PageStoryRoots
  ): PageStoryRoots | undefined =>
    own && fallback ? { ...fallback, ...own } : (own ?? fallback);
  const limit = Math.min(sectionIndex, sections.length - 1);
  let headerRoots: PageStoryRoots | undefined = settings.headerRoots;
  let footerRoots: PageStoryRoots | undefined = settings.footerRoots;
  for (let i = 0; i <= limit; i += 1) {
    const sec = sections[i];
    if (i === 0) {
      headerRoots = mergeStoryRoots(settings.headerRoots, sec?.headerRoots);
      footerRoots = mergeStoryRoots(settings.footerRoots, sec?.footerRoots);
    } else {
      headerRoots =
        sec?.linkHeaderToPrevious === false
          ? sec.headerRoots
          : mergeStoryRoots(headerRoots, sec?.headerRoots);
      footerRoots =
        sec?.linkFooterToPrevious === false
          ? sec.footerRoots
          : mergeStoryRoots(footerRoots, sec?.footerRoots);
    }
  }
  return { footerRoots, headerRoots };
};
