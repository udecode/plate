import { sha256HexSync } from '../internal/edge-crypto';
import {
  canonicalPageChromeJson,
  clampFinite,
  type CrossRefFormat,
  DEFAULT_PAGE_CHROME_SETTINGS,
  extractVisiblePlainText,
  getCaptionSeqCategory,
  type IndexedBookmarkEntry,
  type IndexedCaptionEntry,
  type IndexedCrossRefEntry,
  type IndexedTableOfCaptions,
  INLINE_CAPTION_LABELS,
  type InlineCaptionKind,
  isCrossRefFormat,
  isInlineCaptionKind,
  isRecord,
  isValidBookmarkSlug,
  MAX_TREE_NODES,
  normalizeBookmarkSlug,
  normalizeLineNumbersConfig,
  normalizePageNumbering,
  PAGE_CHROME_CROSS_REF_TYPE,
  PAGE_CHROME_INLINE_CAPTION_TYPE,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
  type PageChromeDocumentIndex,
  type PageChromeDocumentLike,
  type PageChromeMargins,
  type PageChromeNodeLike,
  type PageChromeNumberPosition,
  type PageChromePageSettings,
  type PageChromeSectionBreakType,
  type PageChromeSectionSettings,
  type PageChromeStoryRoots,
  type PageLineNumbersConfig,
  parseCaptionSeqCategory,
  type StructuralLineNumberEntry,
  type StructuralLineNumberSeal,
  UNRESOLVED_CROSS_REF_LABEL,
} from './page-chrome-01';

// JsonEditorValue layout.page reader and N+1 section projection

const parseMargins = (value: unknown): PageChromeMargins | undefined => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (!isRecord(value)) return undefined;
  const { bottom, left, right, top } = value;
  if (
    typeof bottom === 'number' &&
    typeof left === 'number' &&
    typeof right === 'number' &&
    typeof top === 'number' &&
    [bottom, left, right, top].every((n) => Number.isFinite(n) && n >= 0)
  ) {
    return { bottom, left, right, top };
  }
  return undefined;
};

const parseStoryRoots = (value: unknown): PageChromeStoryRoots | undefined => {
  if (!isRecord(value)) return undefined;
  const out: { default?: string; even?: string; first?: string } = {};
  for (const slot of ['default', 'even', 'first'] as const) {
    const raw = value[slot];
    if (typeof raw === 'string' && raw.trim().length > 0) {
      out[slot] = raw.trim();
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const parseSectionBreakType = (
  value: unknown
): PageChromeSectionBreakType | undefined =>
  value === 'continuous' ||
  value === 'evenPage' ||
  value === 'nextPage' ||
  value === 'oddPage'
    ? value
    : undefined;

const parseSectionSettings = (
  raw: unknown
): PageChromeSectionSettings | null => {
  if (!isRecord(raw)) return null;
  const margins = parseMargins(raw.margins);
  const headerRoots = parseStoryRoots(raw.headerRoots);
  const footerRoots = parseStoryRoots(raw.footerRoots);
  const breakType = parseSectionBreakType(raw.breakType);
  const orientation =
    raw.orientation === 'portrait' || raw.orientation === 'landscape'
      ? raw.orientation
      : undefined;
  const preset =
    raw.preset === 'a4' || raw.preset === 'letter' ? raw.preset : undefined;
  const columns =
    isRecord(raw.columns) &&
    typeof raw.columns.count === 'number' &&
    Number.isInteger(raw.columns.count) &&
    raw.columns.count >= 1 &&
    raw.columns.count <= 12
      ? {
          count: raw.columns.count,
          ...(typeof raw.columns.separator === 'boolean'
            ? { separator: raw.columns.separator }
            : {}),
          ...(typeof raw.columns.spacePx === 'number' &&
          Number.isFinite(raw.columns.spacePx) &&
          raw.columns.spacePx >= 0
            ? { spacePx: raw.columns.spacePx }
            : {}),
        }
      : undefined;
  const size =
    isRecord(raw.size) &&
    typeof raw.size.widthPx === 'number' &&
    Number.isFinite(raw.size.widthPx) &&
    raw.size.widthPx > 0 &&
    typeof raw.size.heightPx === 'number' &&
    Number.isFinite(raw.size.heightPx) &&
    raw.size.heightPx > 0
      ? { heightPx: raw.size.heightPx, widthPx: raw.size.widthPx }
      : undefined;
  const afterBlockIndex =
    typeof raw.afterBlockIndex === 'number' &&
    Number.isSafeInteger(raw.afterBlockIndex) &&
    raw.afterBlockIndex >= -1
      ? raw.afterBlockIndex
      : undefined;
  const differentFirstPage =
    typeof raw.differentFirstPage === 'boolean'
      ? raw.differentFirstPage
      : undefined;
  const lineNumbers = isRecord(raw.lineNumbers)
    ? normalizeLineNumbersConfig(raw.lineNumbers)
    : undefined;
  const pageNumbering = normalizePageNumbering(raw.pageNumbering);
  return {
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
    ...(breakType ? { breakType } : {}),
    ...(columns ? { columns } : {}),
    ...(differentFirstPage !== undefined ? { differentFirstPage } : {}),
    ...(footerRoots ? { footerRoots } : {}),
    ...(headerRoots ? { headerRoots } : {}),
    ...(lineNumbers ? { lineNumbers } : {}),
    ...(margins !== undefined ? { margins } : {}),
    ...(orientation ? { orientation } : {}),
    ...(pageNumbering ? { pageNumbering } : {}),
    ...(preset ? { preset } : {}),
    ...(size ? { size } : {}),
  };
};

/** Validates and decodes persisted `layout.page` JSON data into `PageChromePageSettings`. */
export function decodePageChromeSettings(
  raw: unknown
): PageChromePageSettings | null {
  if (!isRecord(raw)) return null;
  const preset =
    raw.preset === 'a4' || raw.preset === 'letter' ? raw.preset : null;
  const margins = parseMargins(raw.margins);
  if (!preset || margins === undefined) return null;
  const baseParsed = parseSectionSettings(raw);
  const orientation = baseParsed?.orientation;
  const headerRoots = baseParsed?.headerRoots;
  const footerRoots = baseParsed?.footerRoots;
  const pageNumbering = baseParsed?.pageNumbering;
  const columns = baseParsed?.columns;
  const size = baseParsed?.size;
  const sections = Array.isArray(raw.sections)
    ? raw.sections
        .map(parseSectionSettings)
        .filter((s): s is PageChromeSectionSettings => s !== null)
    : undefined;
  return {
    ...(columns ? { columns } : {}),
    ...(typeof raw.differentFirstPage === 'boolean'
      ? { differentFirstPage: raw.differentFirstPage }
      : {}),
    ...(typeof raw.differentOddEven === 'boolean'
      ? { differentOddEven: raw.differentOddEven }
      : {}),
    ...(footerRoots ? { footerRoots } : {}),
    ...(headerRoots ? { headerRoots } : {}),
    margins,
    ...(orientation ? { orientation } : {}),
    ...(pageNumbering ? { pageNumbering } : {}),
    preset,
    ...(sections && sections.length > 0 ? { sections } : {}),
    ...(size ? { size } : {}),
  };
}

/**
 * Read `layout.page` from a `JsonEditorValue` envelope
 * (`records['shared-state']['layout.page'].value.value` -> `meta['layout.page']`).
 */
export function readDocumentPageSettings(
  doc: PageChromeDocumentLike | null | undefined
): PageChromePageSettings | null {
  if (!doc) return null;
  const sharedState = doc.records?.['shared-state'];
  const recordEntry = isRecord(sharedState)
    ? sharedState['layout.page']
    : undefined;
  if (isRecord(recordEntry)) {
    const outer = recordEntry.value;
    if (isRecord(outer) && 'value' in outer) {
      const decoded = decodePageChromeSettings(outer.value);
      if (decoded) return decoded;
    }
    const direct = decodePageChromeSettings(outer);
    if (direct) return direct;
  }
  if (doc.meta && 'layout.page' in doc.meta) {
    return decodePageChromeSettings(doc.meta['layout.page']);
  }
  return null;
}

/** Top-level `sectionBreak` block entry used for O(K) section-settings projection. */
export type PageChromeSectionBreakEntry = Readonly<{
  index: number;
  node: PageChromeNodeLike;
}>;

/**
 * Project pre-indexed top-level `sectionBreak` entries into OOXML/Plate N+1
 * `PageChromeSectionSettings` in O(K) time without scanning document children.
 */
export function resolveEffectivePageSectionsFromBreaks(
  breakIndices: readonly PageChromeSectionBreakEntry[],
  baseSettings?: PageChromePageSettings | null
): readonly PageChromeSectionSettings[] {
  const effectiveBase = baseSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;

  if (breakIndices.length === 0) {
    if (effectiveBase.sections && effectiveBase.sections.length > 0) {
      return effectiveBase.sections;
    }
    return [
      {
        ...(effectiveBase.columns ? { columns: effectiveBase.columns } : {}),
        differentFirstPage: effectiveBase.differentFirstPage,
        footerRoots: effectiveBase.footerRoots,
        headerRoots: effectiveBase.headerRoots,
        margins: effectiveBase.margins,
        orientation: effectiveBase.orientation ?? 'portrait',
        ...(effectiveBase.pageNumbering
          ? { pageNumbering: effectiveBase.pageNumbering }
          : {}),
        preset: effectiveBase.preset,
        ...(effectiveBase.size ? { size: effectiveBase.size } : {}),
      },
    ];
  }

  const result: PageChromeSectionSettings[] = [];
  const firstBreak = breakIndices[0];
  if (!firstBreak) return result;
  result.push({
    afterBlockIndex: firstBreak.index,
    ...(effectiveBase.columns ? { columns: effectiveBase.columns } : {}),
    differentFirstPage: effectiveBase.differentFirstPage,
    footerRoots: effectiveBase.footerRoots,
    headerRoots: effectiveBase.headerRoots,
    margins: effectiveBase.margins,
    orientation: effectiveBase.orientation ?? 'portrait',
    ...(effectiveBase.pageNumbering
      ? { pageNumbering: effectiveBase.pageNumbering }
      : {}),
    preset: effectiveBase.preset,
    ...(effectiveBase.size ? { size: effectiveBase.size } : {}),
  });

  for (let i = 0; i < breakIndices.length; i += 1) {
    const current = breakIndices[i];
    if (!current) continue;
    const next = breakIndices[i + 1];
    const parsed = parseSectionSettings(current.node);
    const isFinal = next === undefined;
    const sectionPageNumbering =
      parsed?.pageNumbering ?? effectiveBase.pageNumbering;
    const sectionColumns = parsed?.columns ?? effectiveBase.columns;
    const sectionSize = parsed?.size ?? effectiveBase.size;
    result.push({
      ...(!isFinal ? { afterBlockIndex: next.index } : {}),
      breakType: parsed?.breakType ?? 'nextPage',
      ...(sectionColumns ? { columns: sectionColumns } : {}),
      ...(parsed?.differentFirstPage !== undefined
        ? { differentFirstPage: parsed.differentFirstPage }
        : effectiveBase.differentFirstPage !== undefined
          ? { differentFirstPage: effectiveBase.differentFirstPage }
          : {}),
      footerRoots: parsed?.footerRoots ?? effectiveBase.footerRoots,
      headerRoots: parsed?.headerRoots ?? effectiveBase.headerRoots,
      ...(parsed?.lineNumbers ? { lineNumbers: parsed.lineNumbers } : {}),
      margins: parsed?.margins ?? effectiveBase.margins,
      orientation:
        parsed?.orientation ?? effectiveBase.orientation ?? 'portrait',
      ...(sectionPageNumbering ? { pageNumbering: sectionPageNumbering } : {}),
      preset: parsed?.preset ?? effectiveBase.preset,
      ...(sectionSize ? { size: sectionSize } : {}),
    });
  }

  return result;
}

/**
 * Project document `sectionBreak` nodes into OOXML/Plate N+1 `PageChromeSectionSettings`.
 * If `nodes` contains zero `sectionBreak` blocks and `baseSettings.sections` already
 * exists (such as an imported DOCX), existing `baseSettings.sections` are preserved.
 */
export function resolveEffectivePageSections(
  nodes: readonly PageChromeNodeLike[],
  baseSettings?: PageChromePageSettings | null
): readonly PageChromeSectionSettings[] {
  const breakIndices: PageChromeSectionBreakEntry[] = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node && node.type === PAGE_CHROME_SECTION_BREAK_TYPE) {
      breakIndices.push({ index: i, node });
    }
  }

  return resolveEffectivePageSectionsFromBreaks(breakIndices, baseSettings);
}

const stripSectionLineNumbers = (
  section: PageChromeSectionSettings
): PageChromeSectionSettings => {
  const { lineNumbers: _lineNumbers, ...rest } = section;
  return rest;
};

/** Combines base document page settings with pre-indexed top-level `sectionBreak` entries in O(K) time. */
export function projectPageSettingsFromSectionBreaks(
  breaks: readonly PageChromeSectionBreakEntry[],
  baseSettings?: PageChromePageSettings | null
): PageChromePageSettings {
  const effectiveBase = baseSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;
  const sections = resolveEffectivePageSectionsFromBreaks(
    breaks,
    effectiveBase
  );
  return {
    ...effectiveBase,
    ...(sections.length > 1
      ? { sections: sections.map(stripSectionLineNumbers) }
      : effectiveBase.sections && effectiveBase.sections.length > 1
        ? { sections: effectiveBase.sections.map(stripSectionLineNumbers) }
        : {}),
  };
}

/** Combines base document page settings with in-document `sectionBreak` nodes into effective settings. */
export function projectPageSettingsFromNodes(
  nodes: readonly PageChromeNodeLike[],
  baseSettings?: PageChromePageSettings | null
): PageChromePageSettings {
  const breakIndices: PageChromeSectionBreakEntry[] = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node && node.type === PAGE_CHROME_SECTION_BREAK_TYPE) {
      breakIndices.push({ index: i, node });
    }
  }

  return projectPageSettingsFromSectionBreaks(breakIndices, baseSettings);
}

/** Return the sorted unique named story root keys inspected by `compilePageChromeBrowserPrintCss`. */
export function collectPageChromePrintStoryRootKeys(
  pageSettings?: PageChromePageSettings | null
): readonly string[] {
  const settings = pageSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;
  const keys = new Set<string>();
  const add = (key: string | undefined) => {
    if (key && key.length > 0) keys.add(key);
  };

  add(settings.headerRoots?.default);
  add(settings.footerRoots?.default);
  if (settings.differentFirstPage) {
    add(settings.headerRoots?.first);
    add(settings.footerRoots?.first);
  }
  if (settings.differentOddEven) {
    add(settings.headerRoots?.even);
    add(settings.footerRoots?.even);
  }

  return [...keys].sort();
}

/** Maps a top-level block index to the zero-based pagination section index containing it. */
export function resolveBlockSectionIndex(
  blockIndex: number,
  sections: readonly PageChromeSectionSettings[]
): number {
  if (sections.length <= 1) return 0;
  for (let i = 0; i < sections.length - 1; i += 1) {
    const boundary = sections[i]?.afterBlockIndex;
    if (boundary !== undefined && blockIndex <= boundary) {
      return i;
    }
  }
  return sections.length - 1;
}

/** Resolves the active header and footer story root names for a specific page index and section. */
export function resolvePageHeaderFooterRoots(
  input: Readonly<{
    pageIndex: number;
    pageSettings: PageChromePageSettings;
    section?: PageChromeSectionSettings;
    sectionPageIndex: number;
  }>
): Readonly<{
  footerRoot?: string;
  headerRoot?: string;
  slot: 'default' | 'even' | 'first';
}> {
  const { pageIndex, pageSettings, section, sectionPageIndex } = input;
  const diffFirst =
    section?.differentFirstPage ?? pageSettings.differentFirstPage ?? false;
  const diffOddEven = pageSettings.differentOddEven ?? false;

  const slot: 'default' | 'even' | 'first' =
    diffFirst && sectionPageIndex === 0
      ? 'first'
      : diffOddEven && (pageIndex + 1) % 2 === 0
        ? 'even'
        : 'default';

  const pick = (
    secRoots?: PageChromeStoryRoots,
    docRoots?: PageChromeStoryRoots
  ): string | undefined =>
    (secRoots && Object.hasOwn(secRoots, slot) ? secRoots[slot] : undefined) ??
    secRoots?.default ??
    (docRoots && Object.hasOwn(docRoots, slot) ? docRoots[slot] : undefined) ??
    docRoots?.default;

  return {
    footerRoot: pick(section?.footerRoots, pageSettings.footerRoots),
    headerRoot: pick(section?.headerRoots, pageSettings.headerRoots),
    slot,
  };
}

/** Resolved display number and numbering settings for one rendered page. */
export type ResolvedPageNumberDisplay = Readonly<{
  pageCount: number;
  pageNumber: number | null;
  position: PageChromeNumberPosition;
  showOnFirstPage: boolean;
  startAt: number;
}>;

/**
 * Resolves the displayed page number for a rendered page index, honoring
 * `pageNumbering.startAt` and `pageNumbering.showOnFirstPage` at section or
 * document scope. Returns `pageNumber: null` when suppressed on the first page.
 */
export function resolvePageNumberDisplay(
  input: Readonly<{
    pageCount: number;
    pageIndex: number;
    pageSettings: PageChromePageSettings;
    section?: PageChromeSectionSettings;
    sectionPageIndex: number;
  }>
): ResolvedPageNumberDisplay {
  const { pageCount, pageIndex, pageSettings, section, sectionPageIndex } =
    input;
  const docNumbering = pageSettings.pageNumbering;
  const secNumbering = section?.pageNumbering;
  const position: PageChromeNumberPosition =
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

  const baseIndex =
    secNumbering?.startAt !== undefined ? sectionPageIndex : pageIndex;
  const offset = showOnFirstPage ? 0 : 1;

  return {
    pageCount,
    pageNumber: startAt + Math.max(0, baseIndex - offset),
    position,
    showOnFirstPage,
    startAt,
  };
}

/** Resolved header/footer story root names for one section slot (first, odd, or even page). */
export type EffectiveChromeSlotDescriptor = Readonly<{
  footerRoot: string | undefined;
  headerRoot: string | undefined;
  sectionIndex: number;
  slot: 'default' | 'even' | 'first';
}>;

/**
 * Enumerate EVERY effective header/footer slot reachable on any page of any section.
 * Used by Business `policy.printChrome` to catch first-page, odd-even, and per-section
 * root redirection or omission.
 */
export function resolveAllEffectiveChromeSlots(
  pageSettings: PageChromePageSettings | null | undefined,
  sections: readonly PageChromeSectionSettings[]
): readonly EffectiveChromeSlotDescriptor[] {
  const effectiveSettings = pageSettings ?? DEFAULT_PAGE_CHROME_SETTINGS;
  const effectiveSections =
    sections.length > 0 ? sections : [effectiveSettings];
  const slots: EffectiveChromeSlotDescriptor[] = [];

  for (let s = 0; s < effectiveSections.length; s += 1) {
    const sec = effectiveSections[s];
    if (!sec) continue;
    const diffFirst =
      sec.differentFirstPage ?? effectiveSettings.differentFirstPage ?? false;
    const diffOddEven = effectiveSettings.differentOddEven ?? false;
    const activeSlotKinds: Array<'default' | 'even' | 'first'> = ['default'];
    if (diffFirst) activeSlotKinds.push('first');
    if (diffOddEven) activeSlotKinds.push('even');

    for (const slotKind of activeSlotKinds) {
      const pageIndex = slotKind === 'even' ? 1 : 0;
      const sectionPageIndex = slotKind === 'first' ? 0 : 1;
      const resolved = resolvePageHeaderFooterRoots({
        pageIndex,
        pageSettings: effectiveSettings,
        section: sec,
        sectionPageIndex,
      });
      slots.push({
        footerRoot: resolved.footerRoot,
        headerRoot: resolved.headerRoot,
        sectionIndex: s,
        slot: slotKind,
      });
    }
  }

  return slots;
}

// Captions, Bookmarks, Cross-References and Table of Captions indexer

/** Formats display text for a cross-reference target according to the requested `CrossRefFormat`. */
export function formatCrossRefLabel(
  target: IndexedBookmarkEntry | undefined,
  format: CrossRefFormat,
  pageNumberHint?: number
): string {
  if (!target) return UNRESOLVED_CROSS_REF_LABEL;
  if (format === 'page-number') {
    return pageNumberHint !== undefined
      ? `p. ${pageNumberHint}`
      : `p. ${target.sectionIndex + 1}`;
  }
  if (format === 'text') {
    return target.text || target.displayLabel;
  }
  if (format === 'full') {
    return target.text
      ? `${target.displayLabel}: ${target.text}`
      : target.displayLabel;
  }
  return target.displayLabel;
}

/** Scans document blocks to build deterministic bookmark, caption, cross-reference, and TOC indexes. */
export function indexPageChromeDocument(
  nodes: readonly PageChromeNodeLike[],
  sections?: readonly PageChromeSectionSettings[]
): PageChromeDocumentIndex {
  const effectiveSections =
    sections && sections.length > 0
      ? sections
      : resolveEffectivePageSections(nodes);

  const counters: Record<InlineCaptionKind, number> = {
    equation: 0,
    figure: 0,
    listing: 0,
    table: 0,
  };

  const captions: IndexedCaptionEntry[] = [];
  const captionsByBookmark: Record<string, IndexedCaptionEntry> = {};
  const bookmarks: IndexedBookmarkEntry[] = [];
  const bookmarksById: Record<string, IndexedBookmarkEntry> = {};
  const rawCrossRefs: Array<
    Readonly<{ format: CrossRefFormat; targetId: string }>
  > = [];
  const rawTables: Array<
    Readonly<{
      blockIndex: number;
      captionKind: 'all' | InlineCaptionKind;
      title: string;
    }>
  > = [];

  let visited = 0;

  const registerBookmark = (entry: IndexedBookmarkEntry) => {
    if (bookmarksById[entry.bookmark]) return;
    bookmarksById[entry.bookmark] = entry;
    bookmarks.push(entry);
  };

  const walk = (
    list: readonly PageChromeNodeLike[],
    topBlockIndex: number,
    sectionIndex: number
  ) => {
    for (let i = 0; i < list.length; i += 1) {
      if (visited >= MAX_TREE_NODES) return;
      visited += 1;
      const node = list[i];
      if (!isRecord(node)) continue;
      const blockIdx = topBlockIndex >= 0 ? topBlockIndex : i;
      const secIdx =
        topBlockIndex >= 0
          ? sectionIndex
          : resolveBlockSectionIndex(i, effectiveSections);

      if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
        const captionKind: InlineCaptionKind = isInlineCaptionKind(
          node.captionKind
        )
          ? node.captionKind
          : 'figure';
        counters[captionKind] += 1;
        const num = counters[captionKind];
        const seqCategory = getCaptionSeqCategory(captionKind);
        const displayLabel = `${seqCategory} ${num}`;
        const captionText = extractVisiblePlainText(node.children).trim();
        const fullLabel = captionText
          ? `${displayLabel}: ${captionText}`
          : displayLabel;
        const bookmark = isValidBookmarkSlug(node.bookmark)
          ? node.bookmark
          : `${captionKind}_${num}`;

        const entry: IndexedCaptionEntry = {
          blockIndex: blockIdx,
          bookmark,
          captionKind,
          captionText,
          displayLabel,
          fullLabel,
          number: num,
          sectionIndex: secIdx,
          seqCategory,
        };
        captions.push(entry);
        if (!captionsByBookmark[bookmark]) {
          captionsByBookmark[bookmark] = entry;
        }
        registerBookmark({
          blockIndex: blockIdx,
          bookmark,
          captionKind,
          captionNumber: num,
          displayLabel,
          kind: 'caption',
          sectionIndex: secIdx,
          text: captionText,
        });
      } else if (node.type === PAGE_CHROME_CROSS_REF_TYPE) {
        const targetId =
          typeof node.targetId === 'string' ? node.targetId.trim() : '';
        const format: CrossRefFormat = isCrossRefFormat(node.format)
          ? node.format
          : 'label-and-number';
        rawCrossRefs.push({ format, targetId });
      } else if (node.type === PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE) {
        const captionKind: 'all' | InlineCaptionKind = isInlineCaptionKind(
          node.captionKind
        )
          ? node.captionKind
          : 'all';
        const title =
          typeof node.title === 'string' && node.title.trim().length > 0
            ? node.title.trim()
            : captionKind === 'all'
              ? 'Table of Captions'
              : `List of ${INLINE_CAPTION_LABELS[captionKind]}s`;
        rawTables.push({ blockIndex: blockIdx, captionKind, title });
      } else {
        if (isValidBookmarkSlug(node.bookmark)) {
          const text = extractVisiblePlainText(node.children).trim();
          const isHeading =
            typeof node.type === 'string' &&
            (node.type === 'heading' || /^h[1-6]$/.test(node.type));
          registerBookmark({
            blockIndex: blockIdx,
            bookmark: node.bookmark,
            displayLabel: text || node.bookmark,
            kind: isHeading ? 'heading' : 'bookmark',
            sectionIndex: secIdx,
            text,
          });
        }
        // Interop with #17 citationTarget block property
        if (isRecord(node.citationTarget)) {
          const rawLabel = node.citationTarget.label;
          if (typeof rawLabel === 'string') {
            const slug = normalizeBookmarkSlug(rawLabel.replaceAll('-', '_'));
            const prefix = rawLabel.split('-')[0] ?? '';
            const kind = parseCaptionSeqCategory(prefix);
            if (slug && kind && !captionsByBookmark[slug]) {
              counters[kind] += 1;
              const num = counters[kind];
              const seqCategory = getCaptionSeqCategory(kind);
              const displayLabel = `${seqCategory} ${num}`;
              const captionText =
                typeof node.citationTarget.caption === 'string'
                  ? node.citationTarget.caption.trim()
                  : extractVisiblePlainText(node.children).trim();
              const entry: IndexedCaptionEntry = {
                blockIndex: blockIdx,
                bookmark: slug,
                captionKind: kind,
                captionText,
                displayLabel,
                fullLabel: captionText
                  ? `${displayLabel}: ${captionText}`
                  : displayLabel,
                number: num,
                sectionIndex: secIdx,
                seqCategory,
              };
              captions.push(entry);
              captionsByBookmark[slug] = entry;
              registerBookmark({
                blockIndex: blockIdx,
                bookmark: slug,
                captionKind: kind,
                captionNumber: num,
                displayLabel,
                kind: 'caption',
                sectionIndex: secIdx,
                text: captionText,
              });
            }
          }
        }
      }

      if (Array.isArray(node.children)) {
        walk(node.children, blockIdx, secIdx);
      }
    }
  };

  walk(nodes, -1, 0);

  const crossRefs: IndexedCrossRefEntry[] = [];
  const brokenCrossRefs: IndexedCrossRefEntry[] = [];
  for (const ref of rawCrossRefs) {
    const target = ref.targetId ? bookmarksById[ref.targetId] : undefined;
    const entry: IndexedCrossRefEntry = {
      displayText: formatCrossRefLabel(target, ref.format),
      format: ref.format,
      resolved: target !== undefined,
      targetId: ref.targetId,
    };
    crossRefs.push(entry);
    if (!entry.resolved) brokenCrossRefs.push(entry);
  }

  const tablesOfCaptions: IndexedTableOfCaptions[] = rawTables.map((table) => ({
    blockIndex: table.blockIndex,
    captionKind: table.captionKind,
    entries:
      table.captionKind === 'all'
        ? captions
        : captions.filter((c) => c.captionKind === table.captionKind),
    title: table.title,
  }));

  return {
    bookmarks,
    bookmarksById,
    brokenCrossRefs,
    captions,
    captionsByBookmark,
    crossRefs,
    tablesOfCaptions,
  };
}

// Repeating Table Header detection and Structural Block-Line Seal

/** Checks whether a table row is marked as a repeating print header row. */
function isRepeatingHeaderRow(row: PageChromeNodeLike): boolean {
  if (row.header === true) return true;
  if (!Array.isArray(row.children) || row.children.length === 0) return false;
  return row.children.every(
    (cell) => isRecord(cell) && (cell.header === true || cell.type === 'th')
  );
}

/** Splits table rows into leading repeating header rows and remaining body rows for print compilation. */
export function splitTableHeaderRows(
  rows: readonly PageChromeNodeLike[]
): Readonly<{
  bodyRows: readonly PageChromeNodeLike[];
  headerRows: readonly PageChromeNodeLike[];
}> {
  let headerCount = 0;
  while (headerCount < rows.length) {
    const row = rows[headerCount];
    if (!row || !isRepeatingHeaderRow(row)) break;
    headerCount += 1;
  }
  return {
    bodyRows: rows.slice(headerCount),
    headerRows: rows.slice(0, headerCount),
  };
}

/**
 * Compute deterministic structural block-line numbering and SHA-256 seal.
 * Note: seals section break boundaries, line-number configuration parameters,
 * and canonical visible top-level block-line order (distinct from browser/font-wrapped
 * visual line breaks; Typst compiles actual visual line numbers via `par.line`).
 */
export function computeStructuralLineNumberSeal(
  nodes: readonly PageChromeNodeLike[],
  sections: readonly PageChromeSectionSettings[],
  defaultLineNumbers?: PageLineNumbersConfig
): StructuralLineNumberSeal {
  const baseCfg = normalizeLineNumbersConfig(defaultLineNumbers);
  const effectiveSections: readonly PageChromeSectionSettings[] =
    sections.length > 0 ? sections : [DEFAULT_PAGE_CHROME_SETTINGS];
  const sectionConfigs: PageLineNumbersConfig[] = effectiveSections.map(
    (sec) =>
      sec.lineNumbers ? normalizeLineNumbersConfig(sec.lineNumbers) : baseCfg
  );

  const entries: StructuralLineNumberEntry[] = [];
  let currentLine = sectionConfigs[0]?.start ?? 1;
  let lastSection = 0;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node || node.type === PAGE_CHROME_SECTION_BREAK_TYPE) continue;
    const secIdx = resolveBlockSectionIndex(i, effectiveSections);
    const secCfg = sectionConfigs[secIdx] ?? baseCfg;

    if (secIdx !== lastSection) {
      if (secCfg.restart === 'newSection' || secCfg.restart === 'newPage') {
        currentLine = secCfg.start;
      }
      lastSection = secIdx;
    }

    const lineNumber = currentLine;
    const displayNumber =
      secCfg.enabled &&
      (lineNumber === secCfg.start ||
        (lineNumber - secCfg.start) % secCfg.step === 0)
        ? lineNumber
        : null;

    entries.push({
      blockIndex: i,
      blockType: typeof node.type === 'string' ? node.type : 'p',
      displayNumber,
      lineNumber,
      sectionIndex: secIdx,
    });
    currentLine += 1;
  }

  const canonicalPayload = canonicalPageChromeJson({
    entries: entries.map((e) => ({
      b: e.blockIndex,
      d: e.displayNumber,
      l: e.lineNumber,
      s: e.sectionIndex,
      t: e.blockType,
    })),
    sectionConfigs,
  });

  return {
    entries,
    lineNumberDigestSha256: sha256HexSync(canonicalPayload),
    sectionConfigs,
    totalLines: entries.length,
  };
}

// 4-Context Compilers: @page Print HTML and Typst 0.15.1

export const normalizeCssMargins = (
  margins: PageChromeMargins | undefined
): Readonly<{ bottom: number; left: number; right: number; top: number }> => {
  if (typeof margins === 'number' && Number.isFinite(margins) && margins >= 0) {
    return { bottom: margins, left: margins, right: margins, top: margins };
  }
  if (isRecord(margins)) {
    return {
      bottom: clampFinite(margins.bottom, 0, 400, 72),
      left: clampFinite(margins.left, 0, 400, 72),
      right: clampFinite(margins.right, 0, 400, 72),
      top: clampFinite(margins.top, 0, 400, 72),
    };
  }
  return { bottom: 72, left: 72, right: 72, top: 72 };
};
