import { isRecord } from '../internal/engine-kit';
import {
  type PageSettings,
  decodeStoredPageSettings,
  DEFAULT_PAGE_SETTINGS,
  PAGE_SETTINGS_FIELD_KEY,
  projectPageSections,
  tryDecodePageSectionSettings,
  type PageStoryRoots,
  resolveBlockSectionIndex,
} from '../pagination/page-settings';
import {
  type PageChromeDocumentLike,
  type PageChromeNodeLike,
  type PageChromeSectionSettings,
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
} from './settings';

// JsonEditorValue layout.page reader and N+1 section projection

/**
 * Read `layout.page` from a `JsonEditorValue` envelope
 * (`records['shared-state']['layout.page'].value.value` -> `meta['layout.page']`).
 */
export function readDocumentPageSettings(
  doc: PageChromeDocumentLike | null | undefined
): PageSettings | null {
  const { meta, records } = doc ?? {};
  return (
    decodeStoredPageSettings(
      records?.['shared-state']?.[PAGE_SETTINGS_FIELD_KEY]
    ) ?? decodeStoredPageSettings(meta?.[PAGE_SETTINGS_FIELD_KEY])
  );
}

/** Top-level `sectionBreak` block entry used for O(K) section-settings projection. */
export type PageChromeSectionBreakEntry = Readonly<{
  index: number;
  node: PageChromeNodeLike;
}>;

/** Combines base document page settings with pre-indexed top-level `sectionBreak` entries in O(K) time. */
export function projectPageSettingsFromSectionBreaks(
  breaks: readonly PageChromeSectionBreakEntry[],
  baseSettings?: PageSettings | null
): PageSettings {
  const base = baseSettings ?? DEFAULT_PAGE_SETTINGS;
  const sections = projectPageSections(
    base,
    breaks.map(({ index, node }) => ({
      blockIndex: index,
      override: tryDecodePageSectionSettings(node),
    }))
  );
  return sections.length > 1 ? { ...base, sections } : base;
}

/** Return the sorted unique named story root keys inspected by `compilePageChromeBrowserPrintCss`. */
export function collectPageChromePrintStoryRootKeys(
  pageSettings?: PageSettings | null
): readonly string[] {
  const { differentFirstPage, differentOddEven, footerRoots, headerRoots } =
    pageSettings ?? DEFAULT_PAGE_SETTINGS;
  const keys = [headerRoots, footerRoots].flatMap((roots) => [
    roots?.default,
    differentFirstPage && roots?.first,
    differentOddEven && roots?.even,
  ]);
  return [...new Set(keys.flatMap((key) => key || []))].sort();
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

  const { sections } = pageSettings;
  const index =
    input.sectionIndex ??
    (section && sections ? sections.indexOf(section) : -1);
  const own = section ?? sections?.[index];
  const before =
    (index > 0 && projectPageSections(pageSettings, [])[index - 1]) ||
    pageSettings;
  const rootOf = (kind: 'footerRoots' | 'headerRoots', isLinked = true) =>
    pickSlot(own?.[kind]) ?? (isLinked ? pickSlot(before[kind]) : undefined);
  return {
    footerRoot: rootOf('footerRoots', own?.linkFooterToPrevious),
    headerRoot: rootOf('headerRoots', own?.linkHeaderToPrevious),
    slot,
  };
}

// Captions, Bookmarks, Cross-References and Table of Captions indexer

/** Formats display text for a cross-reference target according to the requested `CrossRefFormat`. */
export function formatCrossRefLabel(
  target: IndexedBookmarkEntry | undefined,
  format: CrossRefFormat,
  pageNumberHint?: number
): string {
  if (!target) return UNRESOLVED_CROSS_REF_LABEL;
  const { displayLabel, sectionIndex, text } = target;
  if (format === 'page-number') {
    return `p. ${pageNumberHint ?? sectionIndex + 1}`;
  }
  if (format === 'text') return text || displayLabel;
  return format === 'full' && text ? `${displayLabel}: ${text}` : displayLabel;
}

/** Scans document blocks to build deterministic bookmark, caption, cross-reference, and TOC indexes. */
export function indexPageChromeDocument(
  nodes: readonly PageChromeNodeLike[],
  sections?: readonly PageChromeSectionSettings[]
): PageChromeDocumentIndex {
  const effectiveSections = sections?.length
    ? sections
    : projectPageSettingsFromSectionBreaks(
        nodes.flatMap((node, index) =>
          node?.type === PAGE_CHROME_SECTION_BREAK_TYPE ? [{ index, node }] : []
        )
      ).sections;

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
  const rawCrossRefs: Array<Pick<IndexedCrossRefEntry, 'format' | 'targetId'>> =
    [];
  const rawTables: Array<Omit<IndexedTableOfCaptions, 'entries'>> = [];

  let visited = 0;

  const registerBookmark = (entry: IndexedBookmarkEntry) => {
    if (bookmarksById[entry.bookmark]) return;
    bookmarksById[entry.bookmark] = entry;
    bookmarks.push(entry);
  };

  const addCaption = (
    captionKind: InlineCaptionKind,
    captionText: string,
    blockIndex: number,
    sectionIndex: number,
    name?: string
  ) => {
    counters[captionKind] += 1;
    const number = counters[captionKind];
    const seqCategory = getCaptionSeqCategory(captionKind);
    const displayLabel = `${seqCategory} ${number}`;
    const bookmark = name ?? `${captionKind}_${number}`;
    const entry: IndexedCaptionEntry = {
      blockIndex,
      bookmark,
      captionKind,
      captionText,
      displayLabel,
      fullLabel: captionText ? `${displayLabel}: ${captionText}` : displayLabel,
      number,
      sectionIndex,
      seqCategory,
    };
    captions.push(entry);
    captionsByBookmark[bookmark] ??= entry;
    registerBookmark({
      blockIndex,
      bookmark,
      captionKind,
      captionNumber: number,
      displayLabel,
      kind: 'caption',
      sectionIndex,
      text: captionText,
    });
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
          : resolveBlockSectionIndex(effectiveSections ?? [], i);

      if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
        addCaption(
          isInlineCaptionKind(node.captionKind) ? node.captionKind : 'figure',
          extractVisiblePlainText(node.children).trim(),
          blockIdx,
          secIdx,
          isValidBookmarkSlug(node.bookmark) ? node.bookmark : undefined
        );
      } else if (node.type === PAGE_CHROME_CROSS_REF_TYPE) {
        rawCrossRefs.push({
          format: isCrossRefFormat(node.format)
            ? node.format
            : 'label-and-number',
          targetId:
            typeof node.targetId === 'string' ? node.targetId.trim() : '',
        });
      } else if (node.type === PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE) {
        const captionKind = isInlineCaptionKind(node.captionKind)
          ? node.captionKind
          : 'all';
        const title =
          (typeof node.title === 'string' && node.title.trim()) ||
          (captionKind === 'all'
            ? 'Table of Captions'
            : `List of ${INLINE_CAPTION_LABELS[captionKind]}s`);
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
        const { caption, label } = isRecord(node.citationTarget)
          ? node.citationTarget
          : {};
        if (typeof label === 'string') {
          const slug = normalizeBookmarkSlug(label.replaceAll('-', '_'));
          const kind = parseCaptionSeqCategory(label.split('-')[0]);
          if (slug && kind && !captionsByBookmark[slug]) {
            addCaption(
              kind,
              (typeof caption === 'string'
                ? caption
                : extractVisiblePlainText(node.children)
              ).trim(),
              blockIdx,
              secIdx,
              slug
            );
          }
        }
      }

      if (Array.isArray(node.children)) {
        walk(node.children, blockIdx, secIdx);
      }
    }
  };

  walk(nodes, -1, 0);

  const crossRefs = rawCrossRefs.map((ref): IndexedCrossRefEntry => {
    const target = ref.targetId ? bookmarksById[ref.targetId] : undefined;
    return {
      ...ref,
      displayText: formatCrossRefLabel(target, ref.format),
      resolved: target !== undefined,
    };
  });
  const tablesOfCaptions = rawTables.map((table): IndexedTableOfCaptions => ({
    ...table,
    entries:
      table.captionKind === 'all'
        ? captions
        : captions.filter((c) => c.captionKind === table.captionKind),
  }));

  return {
    bookmarks,
    bookmarksById,
    brokenCrossRefs: crossRefs.filter(({ resolved }) => !resolved),
    captions,
    captionsByBookmark,
    crossRefs,
    tablesOfCaptions,
  };
}
