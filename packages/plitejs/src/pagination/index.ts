import {
  defineIndex,
  defineStateField,
  type EditorIndex,
  type EditorJsonValue,
  type EditorStateField,
  type Element,
  type NamedRootKey,
  type NodeKey,
} from '..';
import { DEFAULT_PAGE_INSERTION_BUDGET } from './flow-insertions.internal';
import {
  convergePageLayout,
  MAX_LAYOUT_INTROSPECTION_ITERS,
} from './introspector.internal';
import {
  DEFAULT_PAGE_SETTINGS,
  samePageSettings,
} from './page-slicer.internal';

export {
  convergePageLayout,
  DEFAULT_PAGE_INSERTION_BUDGET,
  DEFAULT_PAGE_SETTINGS,
  MAX_LAYOUT_INTROSPECTION_ITERS,
};

/** Shared persisted state-field key for document page layout settings. */
export const PAGE_SETTINGS_FIELD_KEY = 'layout.page';

/** Supported standard paper page sizes. */
export type PagePreset = 'a4' | 'letter';

/** Page sheet orientation. */
export type PageOrientation = 'landscape' | 'portrait';

/** Explicit page dimensions in CSS pixels (96 DPI). */
export type PageSizePx = Readonly<{
  heightPx: number;
  widthPx: number;
}>;

/** Multi-column filling strategy inside a page or continuous section band. */
export type PageColumnFill = 'auto' | 'balance';

/** Multi-column section configuration in CSS pixels. */
export type PageColumns = Readonly<{
  count: number;
  /** How columns fill on final section pages and before continuous breaks or spanning blocks. Defaults to `'balance'`. */
  fill?: PageColumnFill;
  separator?: boolean;
  spacePx?: number;
}>;

/** OOXML-compatible section break type before the next section. */
export type PageSectionBreak =
  | 'continuous'
  | 'evenPage'
  | 'nextPage'
  | 'oddPage';

/** Header or footer band placement for dynamic page numbers. */
export type PageNumberPosition = 'footer' | 'header';

/** Page numbering settings persisted in `layout.page` (position, first-page visibility, starting number). */
export type PageNumbering = Readonly<{
  position?: PageNumberPosition;
  showOnFirstPage?: boolean;
  startAt?: number;
}>;

/** Named document roots backing editable header or footer stories for a section. */
export type PageStoryRoots = Readonly<{
  default?: string;
  even?: string;
  first?: string;
}>;

/** Uniform or per-side page margins in CSS pixels. */
export type PageMargins =
  | number
  | Readonly<{
      bottom: number;
      left: number;
      right: number;
      top: number;
    }>;

/** Per-section layout override matching Word `<w:sectPr>` sections. */
export type PageSectionSettings = Readonly<{
  /** Zero-based index of the last top-level block in this section (`undefined` on the final section). */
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

/** Page preset, margin, orientation, column, section, and header/footer configuration persisted for a paginated document. */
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

/** JSON-serializable wire shape produced by `pageSettingsCodec.encode`. */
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

/**
 * Static `PageSettings` value, persisted `EditorStateField`, or `#2` singleton
 * `EditorIndex` supplying effective page settings to `PaginationSurface`.
 */
export type PageSettingsSource<TSettings extends PageSettings = PageSettings> =
  | EditorIndex<TSettings>
  | EditorIndex<TSettings | null>
  | EditorStateField<TSettings>
  | EditorStateField<TSettings | null>
  | TSettings;

/** Top-level section-break element resolved by `definePageSettingsIndex`. */
export type PageSectionBreakEntry = Readonly<{
  blockIndex: number;
  key: NodeKey;
  node: Element;
}>;

/** Per-section override returned by `definePageSettingsIndex`'s `extractSection` callback (`afterBlockIndex` is derived automatically). */
export type PageSectionOverride = Omit<PageSectionSettings, 'afterBlockIndex'>;

/** Configuration options for `definePageSettingsIndex`. */
export type DefinePageSettingsIndexOptions = Readonly<{
  /**
   * Persisted base `PageSettings` state field.
   * When omitted, reads `paginationPageField` if installed on the editor and
   * falls back to `defaultSettings` otherwise. When explicitly supplied, the
   * field must be installed on the editor.
   */
  baseField?: EditorStateField<PageSettings | null>;
  /** Fallback settings when `baseField` holds `null` (or is omitted and not installed). Defaults to `DEFAULT_PAGE_SETTINGS`. */
  defaultSettings?: PageSettings;
  /**
   * Project one top-level section-break element into the `PageSectionSettings`
   * override for the section starting after that break.
   */
  extractSection?: (
    entry: PageSectionBreakEntry,
    base: PageSettings
  ) => PageSectionOverride | null | undefined;
  /** Optional explicit named root to inspect instead of the reading view's active root. */
  root?: NamedRootKey;
  /**
   * Element `type` (or types) marking top-level section breaks. Tracked via `#2`
   * `ctx.nodes.byType(..., { paths: true })` so non-break edits skip recomputation.
   */
  sectionBreakTypes?: string | readonly string[];
}>;

/** Axis-aligned rectangle in CSS pixels relative to a page's top-left corner. */
export type PageRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/** Axis-aligned geometry of one rendered column band slot on a page. */
export type PageLayoutColumn = Readonly<{
  bandIndex: number;
  columnIndex: number;
  rect: PageRect;
}>;

/** Vertical column rule geometry rendered between columns when `PageColumns.separator` is enabled. */
export type PageLayoutColumnSeparator = Readonly<{
  bandIndex: number;
  height: number;
  top: number;
  x: number;
}>;

/** Running header/footer marker selection policy (`STYLEREF` / `STYLEREF \l`). */
export type PageRunningMarkerPolicy = 'first' | 'last';

/** Vertical anchor placement for a page-anchored float exclusion zone. */
export type PageFloatPlacement = 'bottom' | 'top';

/** Intrinsic relative line box inside a paragraph block for line-level fragmentation. */
export type PageLineBox = Readonly<{
  /** Optional UTF-16 offset within block text where this line begins. */
  breakOffset?: number;
  height: number;
  top: number;
}>;

/** Measured footnote insertion referenced by a body block in headless flow pagination. */
export type PageFlowFootnote = Readonly<{
  height: number;
  id: string;
  lineHeights?: readonly number[];
  minLines?: number;
  originLineIndex?: number;
  originTop?: number;
  splittable?: boolean;
}>;

/** Measured page-anchored float insertion referenced by a body block. */
export type PageFlowFloat = Readonly<{
  clearancePx?: number;
  height: number;
  id: string;
  placement: PageFloatPlacement;
}>;

/** Neutral running header/footer marker emitted by a block (for example `STYLEREF`). */
export type PageFlowMarker = Readonly<{
  kind: string;
  value: string;
}>;

/** Headless block input for flow pagination with insertions, line fragmentation, and markers. */
export type PageFlowBlock = Readonly<{
  collapsedMarginTop: number;
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  floats?: readonly PageFlowFloat[];
  footnotes?: readonly PageFlowFootnote[];
  height: number;
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  key: string;
  lineBoxes?: readonly PageLineBox[];
  markers?: readonly PageFlowMarker[];
  orphans?: number;
  pageBreakBefore?: boolean;
  prevMarginBottom?: number;
  splittable?: boolean;
  trailingPadding?: number;
  widows?: number;
}>;

/** Per-page insertion reservation and widow/orphan fragmentation budgets. */
export type PageInsertionBudget = Readonly<{
  defaultOrphans?: number;
  defaultWidows?: number;
  floatGapPx?: number;
  footnoteGapPx?: number;
  footnoteSeparatorHeightPx?: number;
  maxFloatRatio?: number;
  maxFootnoteRatio?: number;
  minBodyHeightPx?: number;
}>;

/** Placed footnote entry assigned to a page's footnote band. */
export type PagePlacedFootnote = Readonly<{
  continuedFromPrev: boolean;
  continuedOnNext: boolean;
  height: number;
  id: string;
  lineRange?: readonly [startLine: number, endLine: number];
  originBlockKey: string;
}>;

/** Placed page-anchored float assigned to a page's top or bottom exclusion band. */
export type PagePlacedFloat = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
  placement: PageFloatPlacement;
  rect: PageRect;
}>;

/** Computed line-level page break inside a fragmented paragraph block. */
export type PageLineBreak = Readonly<{
  blockKey: string;
  breakOffset?: number;
  gapHeight: number;
  lineIndex: number;
  pageIndex: number;
  targetTop: number;
}>;

/** Model-only footnote citation carried by a `#2` `PageFlowSource` index (zero DOM pixel heights). */
export type PageBlockFootnoteCitation = Readonly<{
  /** Canonical definition block key (deduplicated per definition key). */
  definitionKey: string;
  id?: string;
  originTextOffset?: number;
}>;

/** Model-only page-anchored float hint carried by a `#2` `PageFlowSource` index. */
export type PageBlockFloatHint = Readonly<{
  clearancePx?: number;
  estimatedHeight?: number;
  id: string;
  placement: PageFloatPlacement;
}>;

/** Model-only per-block flow metadata produced by a `#2` `PageFlowSource` index. */
export type PageBlockFlowHint = Readonly<{
  floats?: readonly PageBlockFloatHint[];
  footnotes?: readonly PageBlockFootnoteCitation[];
  /** True for blocks rendering layout-dependent text (TOC, PAGEREF) that must bypass the intrinsic frame cache. */
  layoutDependent?: boolean;
  markers?: readonly PageFlowMarker[];
  orphans?: number;
  widows?: number;
}>;

/** Snapshot produced by a `#2` reactive `PageFlowSource` index. */
export type PageFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, PageBlockFlowHint>;
  footnoteDefinitionKeys?: ReadonlySet<string>;
}>;

/** `#2` reactive `EditorIndex<PageFlowSnapshot>` supplying model flow facts to `PaginationSurface`. */
export type PageFlowSource = EditorIndex<PageFlowSnapshot>;

/** Resolved page placement for one document block. */
export type PageBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

/** Immutable query handle over one converged page layout. */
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

/** Options for bounded headless fixed-point flow pagination (`convergePageLayout`). */
export type ConvergePageLayoutOptions = Readonly<{
  budget?: PageInsertionBudget;
  maxIterations?: number;
  measure: (
    introspector: LayoutIntrospector | null,
    iteration: number
  ) => readonly PageFlowBlock[];
  pageGap?: number;
  settings?: PageSettings;
}>;

/** Output of bounded headless fixed-point flow pagination (`convergePageLayout`). */
export type ConvergePageLayoutOutput = Readonly<{
  converged: boolean;
  introspector: LayoutIntrospector;
  iterations: number;
  lineBreaks: readonly PageLineBreak[];
  snapshot: PageLayoutSnapshot;
}>;

/** Geometry of one rendered page sheet inside a paginated surface. */
export type PageLayoutPage = Readonly<{
  /** Effective body flow rect inside `contentRect` when footnotes or floats reserve space. */
  bodyRect?: PageRect;
  columns?: readonly PageLayoutColumn[];
  columnSeparators?: readonly PageLayoutColumnSeparator[];
  contentRect: PageRect;
  floats?: readonly PagePlacedFloat[];
  footnoteRect?: PageRect;
  footnotes?: readonly PagePlacedFootnote[];
  height: number;
  index: number;
  sectionIndex: number;
  sectionPageIndex: number;
  top: number;
  width: number;
}>;

/** Immutable serializable snapshot of the current committed page layout for a mounted editable. */
export type PageLayoutSnapshot = Readonly<{
  converged: boolean;
  iterations: number;
  pageCount: number;
  pageGap: number;
  pages: readonly PageLayoutPage[];
  /** True once every block contributing to this layout has been measured under current settings. */
  settled: boolean;
  settings: PageSettings;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const decodePageMargins = (value: unknown): PageMargins => {
  if (isNonNegativeFinite(value)) {
    return value;
  }
  if (!isRecord(value)) throw new Error('Invalid page margins.');

  const { bottom, left, right, top } = value;

  if (![bottom, left, right, top].every(isNonNegativeFinite)) {
    throw new Error('Invalid page margins.');
  }

  return {
    bottom: bottom as number,
    left: left as number,
    right: right as number,
    top: top as number,
  };
};

const decodePageOrientation = (value: unknown): PageOrientation | undefined => {
  if (value === undefined) return undefined;
  if (value !== 'portrait' && value !== 'landscape') {
    throw new Error('Invalid page orientation.');
  }

  return value;
};

const decodePageSizePx = (value: unknown): PageSizePx | undefined => {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    !isPositiveFinite(value.widthPx) ||
    !isPositiveFinite(value.heightPx)
  ) {
    throw new Error('Invalid page size.');
  }

  return {
    heightPx: value.heightPx,
    widthPx: value.widthPx,
  };
};

const decodePageColumns = (value: unknown): PageColumns | undefined => {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    typeof value.count !== 'number' ||
    !Number.isSafeInteger(value.count) ||
    value.count < 1 ||
    value.count > 12
  ) {
    throw new Error('Invalid page columns.');
  }
  if (
    value.fill !== undefined &&
    value.fill !== 'auto' &&
    value.fill !== 'balance'
  ) {
    throw new Error('Invalid page column fill.');
  }
  if (value.spacePx !== undefined && !isNonNegativeFinite(value.spacePx)) {
    throw new Error('Invalid page column spacing.');
  }
  if (value.separator !== undefined && typeof value.separator !== 'boolean') {
    throw new Error('Invalid page column separator.');
  }

  return {
    count: value.count,
    ...(value.fill !== undefined ? { fill: value.fill } : {}),
    ...(value.separator !== undefined ? { separator: value.separator } : {}),
    ...(value.spacePx !== undefined ? { spacePx: value.spacePx } : {}),
  };
};

const decodePageNumbering = (value: unknown): PageNumbering | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('Invalid page numbering.');

  if (
    value.position !== undefined &&
    value.position !== 'header' &&
    value.position !== 'footer'
  ) {
    throw new Error('Invalid page numbering position.');
  }
  if (
    value.showOnFirstPage !== undefined &&
    typeof value.showOnFirstPage !== 'boolean'
  ) {
    throw new Error('Invalid page numbering showOnFirstPage.');
  }
  if (
    value.startAt !== undefined &&
    (typeof value.startAt !== 'number' ||
      !Number.isSafeInteger(value.startAt) ||
      value.startAt < 0 ||
      value.startAt > 99_999)
  ) {
    throw new Error('Invalid page numbering startAt.');
  }

  const out: {
    position?: PageNumberPosition;
    showOnFirstPage?: boolean;
    startAt?: number;
  } = {};

  if (value.position !== undefined) out.position = value.position;
  if (value.showOnFirstPage !== undefined) {
    out.showOnFirstPage = value.showOnFirstPage;
  }
  if (value.startAt !== undefined) out.startAt = value.startAt;

  return Object.keys(out).length > 0 ? out : undefined;
};

const decodePageStoryRoots = (value: unknown): PageStoryRoots | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('Invalid page story roots.');

  const out: { default?: string; even?: string; first?: string } = {};

  for (const slot of ['default', 'even', 'first'] as const) {
    const raw = value[slot];

    if (raw === undefined) continue;
    if (!isNonEmptyString(raw)) {
      throw new Error(`Invalid page story root for "${slot}".`);
    }
    out[slot] = raw;
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

const decodePageSectionBreak = (
  value: unknown
): PageSectionBreak | undefined => {
  if (value === undefined) return undefined;
  if (
    value !== 'continuous' &&
    value !== 'evenPage' &&
    value !== 'nextPage' &&
    value !== 'oddPage'
  ) {
    throw new Error('Invalid page section break type.');
  }

  return value;
};

const decodePageSectionSettings = (value: unknown): PageSectionSettings => {
  if (!isRecord(value)) throw new Error('Invalid page section settings.');
  if (
    value.afterBlockIndex !== undefined &&
    (typeof value.afterBlockIndex !== 'number' ||
      !Number.isSafeInteger(value.afterBlockIndex) ||
      value.afterBlockIndex < -1)
  ) {
    throw new Error('Invalid page section afterBlockIndex.');
  }
  if (
    value.preset !== undefined &&
    value.preset !== 'a4' &&
    value.preset !== 'letter'
  ) {
    throw new Error('Invalid page section preset.');
  }
  if (
    value.differentFirstPage !== undefined &&
    typeof value.differentFirstPage !== 'boolean'
  ) {
    throw new Error('Invalid page section differentFirstPage.');
  }

  const breakType = decodePageSectionBreak(value.breakType);
  const columns = decodePageColumns(value.columns);
  const footerRoots = decodePageStoryRoots(value.footerRoots);
  const headerRoots = decodePageStoryRoots(value.headerRoots);
  const margins =
    value.margins !== undefined ? decodePageMargins(value.margins) : undefined;
  const orientation = decodePageOrientation(value.orientation);
  const pageNumbering = decodePageNumbering(value.pageNumbering);
  const size = decodePageSizePx(value.size);

  return {
    ...(value.afterBlockIndex !== undefined
      ? { afterBlockIndex: value.afterBlockIndex }
      : {}),
    ...(breakType !== undefined ? { breakType } : {}),
    ...(columns !== undefined ? { columns } : {}),
    ...(value.differentFirstPage !== undefined
      ? { differentFirstPage: value.differentFirstPage }
      : {}),
    ...(footerRoots !== undefined ? { footerRoots } : {}),
    ...(headerRoots !== undefined ? { headerRoots } : {}),
    ...(margins !== undefined ? { margins } : {}),
    ...(orientation !== undefined ? { orientation } : {}),
    ...(pageNumbering !== undefined ? { pageNumbering } : {}),
    ...(value.preset !== undefined ? { preset: value.preset } : {}),
    ...(size !== undefined ? { size } : {}),
  };
};

const decodePageSettings = (value: unknown): PageSettings => {
  if (
    !isRecord(value) ||
    (value.preset !== 'a4' && value.preset !== 'letter')
  ) {
    throw new Error('Invalid page settings.');
  }
  if (
    value.differentFirstPage !== undefined &&
    typeof value.differentFirstPage !== 'boolean'
  ) {
    throw new Error('Invalid page differentFirstPage.');
  }
  if (
    value.differentOddEven !== undefined &&
    typeof value.differentOddEven !== 'boolean'
  ) {
    throw new Error('Invalid page differentOddEven.');
  }
  if (value.sections !== undefined && !Array.isArray(value.sections)) {
    throw new Error('Invalid page sections.');
  }

  const columns = decodePageColumns(value.columns);
  const footerRoots = decodePageStoryRoots(value.footerRoots);
  const headerRoots = decodePageStoryRoots(value.headerRoots);
  const orientation = decodePageOrientation(value.orientation);
  const pageNumbering = decodePageNumbering(value.pageNumbering);
  const sections = Array.isArray(value.sections)
    ? value.sections.map(decodePageSectionSettings)
    : undefined;
  const size = decodePageSizePx(value.size);

  return {
    ...(columns !== undefined ? { columns } : {}),
    ...(value.differentFirstPage !== undefined
      ? { differentFirstPage: value.differentFirstPage }
      : {}),
    ...(value.differentOddEven !== undefined
      ? { differentOddEven: value.differentOddEven }
      : {}),
    ...(footerRoots !== undefined ? { footerRoots } : {}),
    ...(headerRoots !== undefined ? { headerRoots } : {}),
    margins: decodePageMargins(value.margins),
    ...(orientation !== undefined ? { orientation } : {}),
    ...(pageNumbering !== undefined ? { pageNumbering } : {}),
    preset: value.preset,
    ...(sections !== undefined && sections.length > 0 ? { sections } : {}),
    ...(size !== undefined ? { size } : {}),
  };
};

/** Validating JSON codec for persisting `PageSettings` in an editor state field. */
export const pageSettingsCodec = Object.freeze({
  decode: decodePageSettings,
  encode: (value: PageSettings) =>
    decodePageSettings(value) as PageSettingsJson,
});

/**
 * Canonical persisted page settings state field (`layout.page`), shared across
 * sync peers, undo/redo history, `PaginationPlugin`, and `platejs/docx`.
 */
export const paginationPageField: EditorStateField<PageSettings | null> =
  defineStateField<PageSettings | null>({
    collab: 'shared',
    history: 'push',
    initial: () => null,
    key: PAGE_SETTINGS_FIELD_KEY,
    persist: {
      decode: (value) =>
        value === null ? null : pageSettingsCodec.decode(value),
      encode: (value) =>
        value === null ? null : pageSettingsCodec.encode(value),
      version: 1,
    },
  });

const buildBaseSection = (
  base: PageSettings,
  afterBlockIndex?: number
): PageSectionSettings => ({
  ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
  ...(base.columns !== undefined ? { columns: base.columns } : {}),
  ...(base.differentFirstPage !== undefined
    ? { differentFirstPage: base.differentFirstPage }
    : {}),
  ...(base.footerRoots !== undefined ? { footerRoots: base.footerRoots } : {}),
  ...(base.headerRoots !== undefined ? { headerRoots: base.headerRoots } : {}),
  margins: base.margins,
  ...(base.orientation !== undefined ? { orientation: base.orientation } : {}),
  ...(base.pageNumbering !== undefined
    ? { pageNumbering: base.pageNumbering }
    : {}),
  preset: base.preset,
  ...(base.size !== undefined ? { size: base.size } : {}),
});

const mergeSectionOverride = (
  base: PageSettings,
  override: PageSectionOverride | null | undefined,
  afterBlockIndex?: number
): PageSectionSettings => {
  const columns = override?.columns ?? base.columns;
  const differentFirstPage =
    override?.differentFirstPage !== undefined
      ? override.differentFirstPage
      : base.differentFirstPage;
  const footerRoots = override?.footerRoots ?? base.footerRoots;
  const headerRoots = override?.headerRoots ?? base.headerRoots;
  const margins = override?.margins ?? base.margins;
  const orientation = override?.orientation ?? base.orientation;
  const pageNumbering = override?.pageNumbering ?? base.pageNumbering;
  const preset = override?.preset ?? base.preset;
  const size = override?.size ?? base.size;

  return {
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
    breakType: override?.breakType ?? 'nextPage',
    ...(columns !== undefined ? { columns } : {}),
    ...(differentFirstPage !== undefined ? { differentFirstPage } : {}),
    ...(footerRoots !== undefined ? { footerRoots } : {}),
    ...(headerRoots !== undefined ? { headerRoots } : {}),
    margins,
    ...(orientation !== undefined ? { orientation } : {}),
    ...(pageNumbering !== undefined ? { pageNumbering } : {}),
    preset,
    ...(size !== undefined ? { size } : {}),
  };
};

const projectSettingsFromBreaks = (
  base: PageSettings,
  breaks: readonly PageSectionBreakEntry[],
  extractSection?: DefinePageSettingsIndexOptions['extractSection']
): PageSettings => {
  if (breaks.length === 0) {
    return base;
  }

  const sections: PageSectionSettings[] = [
    buildBaseSection(base, breaks[0].blockIndex),
  ];

  for (let i = 0; i < breaks.length; i += 1) {
    const current = breaks[i];
    const next = breaks[i + 1];
    const override = extractSection?.(current, base);

    sections.push(mergeSectionOverride(base, override, next?.blockIndex));
  }

  return {
    ...base,
    sections,
  };
};

/**
 * Define a `#2` incremental reactive `EditorIndex<PageSettings>` that derives
 * effective `PageSettings` (including OOXML N+1 `sections` with `afterBlockIndex`)
 * from `baseField` and top-level `sectionBreakTypes` elements with structural
 * Salsa early cutoff (`samePageSettings`).
 */
export const definePageSettingsIndex = (
  name: string,
  options: DefinePageSettingsIndexOptions = {}
): EditorIndex<PageSettings> => {
  const explicitBaseField = options.baseField;
  const fallbackSettings = options.defaultSettings ?? DEFAULT_PAGE_SETTINGS;
  const rawBreakTypes = options.sectionBreakTypes;
  const breakTypes =
    rawBreakTypes === undefined
      ? []
      : typeof rawBreakTypes === 'string'
        ? [rawBreakTypes]
        : [...rawBreakTypes];
  const { extractSection, root } = options;

  return defineIndex<PageSettings>(name, {
    compute: (ctx) => {
      let persisted: PageSettings | null;

      if (explicitBaseField) {
        persisted = ctx.getField(explicitBaseField);
      } else {
        try {
          persisted = ctx.getField(paginationPageField);
        } catch {
          persisted = null;
        }
      }

      const base = persisted ?? fallbackSettings;

      if (breakTypes.length === 0) {
        return base;
      }

      const matched = ctx.nodes.byType(
        breakTypes,
        root === undefined ? { paths: true } : { paths: true, root }
      );

      if (matched.length === 0) {
        return base;
      }

      const topLevelBreaks: PageSectionBreakEntry[] = [];

      for (const entry of matched) {
        if (entry.path.length !== 1) continue;
        topLevelBreaks.push({
          blockIndex: entry.path[0],
          key: entry.key,
          node: entry.node,
        });
      }

      if (topLevelBreaks.length === 0) {
        return base;
      }

      if (topLevelBreaks.length > 1) {
        topLevelBreaks.sort(
          (left, right) => left.blockIndex - right.blockIndex
        );
      }

      return projectSettingsFromBreaks(base, topLevelBreaks, extractSection);
    },
    equals: samePageSettings,
  });
};
