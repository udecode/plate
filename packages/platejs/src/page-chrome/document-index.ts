import { sha256HexSync } from '../internal/edge-crypto';
import { isRecord } from '../internal/engine-kit';
import {
  type PageSettings,
  tryDecodePageSettings,
  DEFAULT_PAGE_SETTINGS,
  projectPageSections,
  tryDecodePageSectionSettings,
  type PageSectionSettings,
  type PageStoryRoots,
  resolveSectionStoryRoots,
  resolveBlockSectionIndex,
  type PageMargins,
  normalizePageMargins,
} from './pagination-bridge.internal';
import {
  type PageChromeDocumentLike,
  type PageChromeNodeLike,
  type PageChromeSectionSettings,
  normalizeLineNumbersConfig,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  type IndexedBookmarkEntry,
  type CrossRefFormat,
  UNRESOLVED_CROSS_REF_LABEL,
  type PageChromeDocumentIndex,
  type InlineCaptionKind,
  type IndexedCaptionEntry,
  MAX_TREE_NODES,
  PAGE_CHROME_INLINE_CAPTION_TYPE,
  isInlineCaptionKind,
  getCaptionSeqCategory,
  extractVisiblePlainText,
  isValidBookmarkSlug,
  PAGE_CHROME_CROSS_REF_TYPE,
  isCrossRefFormat,
  PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
  INLINE_CAPTION_LABELS,
  normalizeBookmarkSlug,
  parseCaptionSeqCategory,
  type IndexedCrossRefEntry,
  type IndexedTableOfCaptions,
  type PageLineNumbersConfig,
  type StructuralLineNumberSeal,
  type StructuralLineNumberEntry,
  canonicalPageChromeJson,
  clampFinite,
} from './settings';

// JsonEditorValue layout.page reader and N+1 section projection

/**
 * Read `layout.page` from a `JsonEditorValue` envelope
 * (`records['shared-state']['layout.page'].value.value` -> `meta['layout.page']`).
 */
export function readDocumentPageSettings(
  doc: PageChromeDocumentLike | null | undefined
): PageSettings | null {
  if (!doc) return null;
  const sharedState = doc.records?.['shared-state'];
  const recordEntry = isRecord(sharedState)
    ? sharedState['layout.page']
    : undefined;
  if (isRecord(recordEntry)) {
    const outer = recordEntry.value;
    if (isRecord(outer) && 'value' in outer) {
      const decoded = tryDecodePageSettings(outer.value);
      if (decoded) return decoded;
    }
    const direct = tryDecodePageSettings(outer);
    if (direct) return direct;
  }
  if (doc.meta && 'layout.page' in doc.meta) {
    return tryDecodePageSettings(doc.meta['layout.page']);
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
 * `PageChromeSectionSettings` in O(K) time using the shared section projector.
 */
export function resolveEffectivePageSectionsFromBreaks(
  breakIndices: readonly PageChromeSectionBreakEntry[],
  baseSettings?: PageSettings | null
): readonly PageChromeSectionSettings[] {
  const effectiveBase = baseSettings ?? DEFAULT_PAGE_SETTINGS;

  if (breakIndices.length === 0) {
    return projectPageSections(effectiveBase, []);
  }

  const projected = projectPageSections(
    effectiveBase,
    breakIndices.map((entry) => ({
      blockIndex: entry.index,
      override: tryDecodePageSectionSettings(entry.node),
    }))
  );

  return projected.map((section, idx): PageChromeSectionSettings => {
    if (idx === 0) return section;
    const rawNode = breakIndices[idx - 1]?.node;
    const lineNumbers =
      rawNode && isRecord(rawNode.lineNumbers)
        ? normalizeLineNumbersConfig(rawNode.lineNumbers)
        : undefined;

    return lineNumbers ? { ...section, lineNumbers } : section;
  });
}

/**
 * Project document `sectionBreak` nodes into OOXML/Plate N+1 `PageChromeSectionSettings`.
 * If `nodes` contains zero `sectionBreak` blocks and `baseSettings.sections` already
 * exists (such as an imported DOCX), existing `baseSettings.sections` are preserved.
 */
export function resolveEffectivePageSections(
  nodes: readonly PageChromeNodeLike[],
  baseSettings?: PageSettings | null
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
): PageSectionSettings => {
  const { lineNumbers: _lineNumbers, ...rest } = section;
  return rest;
};

/** Combines base document page settings with pre-indexed top-level `sectionBreak` entries in O(K) time. */
export function projectPageSettingsFromSectionBreaks(
  breaks: readonly PageChromeSectionBreakEntry[],
  baseSettings?: PageSettings | null
): PageSettings {
  const effectiveBase = baseSettings ?? DEFAULT_PAGE_SETTINGS;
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
  baseSettings?: PageSettings | null
): PageSettings {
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
  pageSettings?: PageSettings | null
): readonly string[] {
  const settings = pageSettings ?? DEFAULT_PAGE_SETTINGS;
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

/** Resolves the active header and footer story root names for a specific page index and section. */
export function resolvePageHeaderFooterRoots(
  input: Readonly<{
    pageIndex: number;
    pageSettings: PageSettings;
    section?: PageChromeSectionSettings;
    sectionIndex?: number;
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

  const pickSlot = (roots?: PageStoryRoots): string | undefined =>
    (roots && Object.hasOwn(roots, slot) ? roots[slot] : undefined) ??
    roots?.default;

  const secIdx =
    input.sectionIndex ??
    (section && pageSettings.sections
      ? pageSettings.sections.indexOf(section)
      : -1);

  if (secIdx >= 0 && pageSettings.sections?.length) {
    const targetSec = section ?? pageSettings.sections[secIdx];
    const resolveFor = (
      own: PageStoryRoots | undefined,
      linkToPrevious: boolean | undefined,
      kind: 'footerRoots' | 'headerRoots'
    ): string | undefined => {
      const fromOwn = pickSlot(own);
      if (fromOwn !== undefined || linkToPrevious === false) return fromOwn;
      if (secIdx > 0) {
        const prev = resolveSectionStoryRoots(pageSettings, secIdx - 1);
        return pickSlot(prev[kind]);
      }
      return pickSlot(pageSettings[kind]);
    };
    return {
      footerRoot: resolveFor(
        targetSec?.footerRoots,
        targetSec?.linkFooterToPrevious,
        'footerRoots'
      ),
      headerRoot: resolveFor(
        targetSec?.headerRoots,
        targetSec?.linkHeaderToPrevious,
        'headerRoots'
      ),
      slot,
    };
  }

  const pick = (
    secRoots?: PageStoryRoots,
    docRoots?: PageStoryRoots,
    linkToPrevious?: boolean
  ): string | undefined => {
    const fromSec = pickSlot(secRoots);
    if (fromSec !== undefined || linkToPrevious === false) return fromSec;
    return pickSlot(docRoots);
  };

  return {
    footerRoot: pick(
      section?.footerRoots,
      pageSettings.footerRoots,
      section?.linkFooterToPrevious
    ),
    headerRoot: pick(
      section?.headerRoots,
      pageSettings.headerRoots,
      section?.linkHeaderToPrevious
    ),
    slot,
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
  pageSettings: PageSettings | null | undefined,
  sections: readonly PageChromeSectionSettings[]
): readonly EffectiveChromeSlotDescriptor[] {
  const effectiveSettings = pageSettings ?? DEFAULT_PAGE_SETTINGS;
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
        sectionIndex: s,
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
          : resolveBlockSectionIndex(effectiveSections, i);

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
    sections.length > 0 ? sections : [DEFAULT_PAGE_SETTINGS];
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
    const secIdx = resolveBlockSectionIndex(effectiveSections, i);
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
  margins: PageMargins | undefined
): Readonly<{ bottom: number; left: number; right: number; top: number }> => {
  if (margins === undefined) {
    return { bottom: 72, left: 72, right: 72, top: 72 };
  }
  if (typeof margins === 'number') {
    if (!Number.isFinite(margins) || margins < 0) {
      return { bottom: 72, left: 72, right: 72, top: 72 };
    }

    return normalizePageMargins(margins);
  }
  if (isRecord(margins)) {
    return normalizePageMargins({
      bottom: clampFinite(margins.bottom, 0, 400, 72),
      left: clampFinite(margins.left, 0, 400, 72),
      right: clampFinite(margins.right, 0, 400, 72),
      top: clampFinite(margins.top, 0, 400, 72),
    });
  }

  return { bottom: 72, left: 72, right: 72, top: 72 };
};
