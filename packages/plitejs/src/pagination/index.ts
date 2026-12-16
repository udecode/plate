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
import {
  convergePageLayout,
  MAX_LAYOUT_INTROSPECTION_ITERS,
} from './introspector.internal';
import { DEFAULT_PAGE_INSERTION_BUDGET } from './placement.internal';
import {
  computeDisplayPageNumbers,
  decodePageSettings,
  DEFAULT_PAGE_SETTINGS,
  normalizePageMargins,
  normalizePageNumbering,
  projectPageSections,
  resolveBlockSectionIndex,
  type ResolvedPageMetrics,
  type ResolvedPageNumberDisplay,
  resolvePageMetrics,
  resolvePageNumberDisplay,
  resolveSectionPageMetrics,
  samePageSettings,
  tryDecodePageSectionSettings,
  tryDecodePageSettings,
} from './settings.internal';

export {
  computeDisplayPageNumbers,
  convergePageLayout,
  DEFAULT_PAGE_INSERTION_BUDGET,
  DEFAULT_PAGE_SETTINGS,
  MAX_LAYOUT_INTROSPECTION_ITERS,
  normalizePageMargins,
  normalizePageNumbering,
  projectPageSections,
  resolveBlockSectionIndex,
  type ResolvedPageMetrics,
  type ResolvedPageNumberDisplay,
  resolvePageMetrics,
  resolvePageNumberDisplay,
  resolveSectionPageMetrics,
  tryDecodePageSectionSettings,
  tryDecodePageSettings,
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

/** Measured footnote insertion referenced by a body block in headless flow pagination. */
export type PageFlowFootnote = Readonly<{
  height: number;
  id: string;
  originTop?: number;
}>;

/** Neutral running header/footer marker emitted by a block (for example `STYLEREF`). */
export type PageFlowMarker = Readonly<{
  kind: string;
  value: string;
}>;

/** Headless block input for pagination with footnotes, sticky chains, and running markers. */
export type PageFlowBlock = Readonly<{
  collapsedMarginTop: number;
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  footnotes?: readonly PageFlowFootnote[];
  height: number;
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  key: string;
  markers?: readonly PageFlowMarker[];
  pageBreakBefore?: boolean;
  prevMarginBottom?: number;
  splittable?: boolean;
  trailingPadding?: number;
}>;

/** Per-page footnote insertion reservation budget. */
export type PageInsertionBudget = Readonly<{
  footnoteGapPx?: number;
  footnoteSeparatorHeightPx?: number;
  maxFootnoteRatio?: number;
  minBodyHeightPx?: number;
}>;

/** Placed footnote entry assigned to a page's footnote band. */
export type PagePlacedFootnote = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;

/** Model-only footnote citation carried by a `#2` `PageFlowSource` index (zero DOM pixel heights). */
export type PageBlockFootnoteCitation = Readonly<{
  /** Canonical definition block key (deduplicated per definition key). */
  definitionKey: string;
  id?: string;
  originTextOffset?: number;
}>;

/** Model-only per-block flow metadata produced by a `#2` `PageFlowSource` index. */
export type PageBlockFlowHint = Readonly<{
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  footnotes?: readonly PageBlockFootnoteCitation[];
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  /** True for blocks rendering layout-dependent text (TOC, PAGEREF) that must bypass the intrinsic frame cache. */
  layoutDependent?: boolean;
  markers?: readonly PageFlowMarker[];
  pageBreakBefore?: boolean;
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

/** Options for bounded headless fixed-point pagination convergence (`convergePageLayout`). */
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

/** Output of bounded headless fixed-point pagination convergence (`convergePageLayout`). */
export type ConvergePageLayoutOutput = Readonly<{
  converged: boolean;
  introspector: LayoutIntrospector;
  iterations: number;
  snapshot: PageLayoutSnapshot;
}>;

/** Geometry of one rendered page sheet inside a paginated surface. */
export type PageLayoutPage = Readonly<{
  /** Effective body flow rect inside `contentRect` when footnotes reserve space. */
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

const projectSettingsFromBreaks = (
  base: PageSettings,
  breaks: readonly PageSectionBreakEntry[],
  extractSection?: DefinePageSettingsIndexOptions['extractSection']
): PageSettings => {
  if (breaks.length === 0) {
    return base;
  }

  const sections = projectPageSections(
    base,
    breaks.map((entry) => ({
      blockIndex: entry.blockIndex,
      override: extractSection?.(entry, base),
    }))
  );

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
