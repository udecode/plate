import {
  allBlocks,
  BookmarkPlugin as PlateBaseBookmarkPlugin,
  definePlugin,
  type DocumentJSON,
  docxRule,
  type Editor,
  ends,
  htmlRule,
  injectFacet,
  isElementNode,
  lifecycleFacet,
  markdownRule,
  type NodeJSON,
  type NodeKey,
  PageFlowPlugin as PlateBasePageFlowPlugin,
  ParagraphPlugin,
  plainTextRule,
  PLUGINS,
  provide,
  rangeOf,
  type Reader,
  recordGet,
  recordSet,
  replace,
  rootsCreate,
  rootsReplace,
  schemaContribution,
  selectionOf,
  setProps,
  span,
  valueOf,
} from 'platejs';
import {
  type CrossRefFormat,
  type InlineCaptionKind,
  type PageChromeDocumentIndex,
  type PageChromeNodeLike,
  type PageChromeSectionBreakEntry,
  type PageLineNumbersConfig,
  CROSS_REF_FORMATS,
  INLINE_CAPTION_KINDS,
  LINE_NUMBER_RESTART_MODES,
  PAGE_CHROME_CROSS_REF_TYPE,
  PAGE_CHROME_INLINE_CAPTION_TYPE,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
  PAGE_SETTINGS_FIELD_KEY,
  PageBreakPlugin,
  pageBreakInsert,
  buildCaptionSeqInstruction,
  buildCrossRefInstruction,
  formatCrossRefLabel,
  getCaptionSeqCategory,
  indexPageChromeDocument,
  isInlineCaptionKind,
  isValidBookmarkSlug,
  normalizeLineNumbersConfig,
  normalizePageNumbering,
  parseCaptionSeqCategory,
  parseCaptionSeqInstruction,
  parseCrossRefInstruction,
  UNRESOLVED_CROSS_REF_LABEL,
  DEFAULT_PAGE_SETTINGS,
  PAGE_PRESETS,
  type PageColumns,
  type PageNumberPosition,
  type PageNumbering,
  type PagePreset,
  type PageSettings,
  type PageStoryRoots,
  pageSettingsCodec,
} from 'platejs/pagination';

type DocxInline =
  | Readonly<{ kind: 'text'; text: string; [key: string]: unknown }>
  | Readonly<{ kind: 'wordField'; instruction: string; [key: string]: unknown }>
  | Readonly<{ kind: string; [key: string]: unknown }>;

type DocxBlock = Readonly<{ kind: string; [key: string]: unknown }>;

type Path = readonly number[];
type RootKey = string;

const SECTION_BREAK_TYPES = [
  'continuous',
  'evenPage',
  'nextPage',
  'oddPage',
] as const;
const TABLE_OF_CAPTIONS_KINDS = ['all', ...INLINE_CAPTION_KINDS] as const;

const HTML_SECTION_BREAK_ATTR = 'data-editor-html-section-break';
const HTML_CAPTION_ATTR = 'data-editor-html-inline-caption';
const HTML_CROSS_REF_ATTR = 'data-editor-html-cross-ref';
const HTML_CROSS_REF_FORMAT_ATTR = 'data-editor-html-cross-ref-format';
const HTML_TABLE_OF_CAPTIONS_ATTR = 'data-editor-html-table-of-captions';
const KEEP_WITH_NEXT_ATTR = 'data-editor-keep-with-next';
const KEEP_LINES_TOGETHER_ATTR = 'data-editor-keep-lines-together';
const PAGE_BREAK_BEFORE_ATTR = 'data-editor-page-break-before';
const WIDOW_CONTROL_ATTR = 'data-editor-widow-control';

// Table rows and cells sit inside their table's own anchor; bookmarking them
// would scatter ids across structural wrappers.
const STRUCTURAL_TYPES = new Set([
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'td',
  'th',
  'tr',
]);

/** Print rules for page-flow attributes and repeating table headers. */
export const PAGE_CHROME_PRINT_CSS = `@media print {
  [${KEEP_WITH_NEXT_ATTR}="true"] { break-after: avoid; }
  [${KEEP_LINES_TOGETHER_ATTR}="true"] { break-inside: avoid; }
  [${PAGE_BREAK_BEFORE_ATTR}="true"] { break-before: page; }
  [data-editor-page-break="true"], [data-editor-page-break-after="true"], [data-page-break-after="true"] { break-after: page; page-break-after: always; }
  [${WIDOW_CONTROL_ATTR}="false"] { orphans: 1; widows: 1; }
  h1, h2, h3, h4, h5, h6 { break-after: avoid; page-break-after: avoid; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
}`;

export type SectionBreakProps = Readonly<{
  breakType?: (typeof SECTION_BREAK_TYPES)[number];
  columns?: PageColumns;
  differentFirstPage?: boolean;
  footerMarginPx?: number;
  footerRoots?: PageStoryRoots;
  headerMarginPx?: number;
  headerRoots?: PageStoryRoots;
  lineNumbers?: PageLineNumbersConfig;
  linkFooterToPrevious?: boolean;
  linkHeaderToPrevious?: boolean;
  margins?: PageSettings['margins'];
  orientation?: 'landscape' | 'portrait';
  pageNumbering?: PageNumbering;
  preset?: PagePreset;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isMargin = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 288;

const isPageMargins = (value: unknown): value is PageSettings['margins'] =>
  isMargin(value) ||
  (isRecord(value) &&
    isMargin(value.top) &&
    isMargin(value.right) &&
    isMargin(value.bottom) &&
    isMargin(value.left));

const isStoryRoots = (value: unknown): value is PageStoryRoots =>
  isRecord(value) &&
  Object.entries(value).every(
    ([slot, root]) =>
      (slot === 'default' || slot === 'even' || slot === 'first') &&
      typeof root === 'string' &&
      /^(header|footer):[\w-]{1,40}$/.test(root)
  );

const isIntInRange = (value: unknown, min: number, max: number) =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;

const isLineNumbersConfig = (value: unknown): value is PageLineNumbersConfig =>
  isRecord(value) &&
  typeof value.enabled === 'boolean' &&
  LINE_NUMBER_RESTART_MODES.some((mode) => mode === value.restart) &&
  isIntInRange(value.start, 1, 99_999) &&
  isIntInRange(value.step, 1, 100);

const isPageNumbering = (value: unknown): value is PageNumbering =>
  normalizePageNumbering(value) !== undefined;

const pickEnum = <const T extends readonly string[]>(
  values: T,
  value: unknown
): T[number] | undefined =>
  values.find((entry): entry is T[number] => entry === value);

const isPageColumns = (value: unknown): value is PageColumns =>
  isRecord(value) &&
  isIntInRange(value.count, 1, 12) &&
  (value.fill === undefined ||
    value.fill === 'auto' ||
    value.fill === 'balance') &&
  (value.separator === undefined || typeof value.separator === 'boolean') &&
  (value.spacePx === undefined || isMargin(value.spacePx));

/** Keep only the valid `sectionBreak` settings from untrusted input. */
export function readSectionBreakProps(raw: unknown): SectionBreakProps {
  if (!isRecord(raw)) return {};
  const breakType = pickEnum(SECTION_BREAK_TYPES, raw.breakType);
  const orientation = pickEnum(['landscape', 'portrait'], raw.orientation);
  const preset = pickEnum(PAGE_PRESETS, raw.preset);

  return {
    ...(breakType ? { breakType } : {}),
    ...(isPageColumns(raw.columns) ? { columns: raw.columns } : {}),
    ...(typeof raw.differentFirstPage === 'boolean'
      ? { differentFirstPage: raw.differentFirstPage }
      : {}),
    ...(isMargin(raw.footerMarginPx)
      ? { footerMarginPx: raw.footerMarginPx }
      : {}),
    ...(isStoryRoots(raw.footerRoots) ? { footerRoots: raw.footerRoots } : {}),
    ...(isMargin(raw.headerMarginPx)
      ? { headerMarginPx: raw.headerMarginPx }
      : {}),
    ...(isStoryRoots(raw.headerRoots) ? { headerRoots: raw.headerRoots } : {}),
    ...(isRecord(raw.lineNumbers)
      ? { lineNumbers: normalizeLineNumbersConfig(raw.lineNumbers) }
      : {}),
    ...(typeof raw.linkFooterToPrevious === 'boolean'
      ? { linkFooterToPrevious: raw.linkFooterToPrevious }
      : {}),
    ...(typeof raw.linkHeaderToPrevious === 'boolean'
      ? { linkHeaderToPrevious: raw.linkHeaderToPrevious }
      : {}),
    ...(isPageMargins(raw.margins) ? { margins: raw.margins } : {}),
    ...(orientation ? { orientation } : {}),
    ...(normalizePageNumbering(raw.pageNumbering)
      ? { pageNumbering: normalizePageNumbering(raw.pageNumbering) }
      : {}),
    ...(preset ? { preset } : {}),
  };
}

const rootChildren = (
  document: DocumentJSON,
  root: RootKey
): readonly PageChromeNodeLike[] =>
  root === 'main' ? document.children : (document.roots?.[root] ?? []);

const indexCache = new WeakMap<object, PageChromeDocumentIndex>();

/** Index captions, bookmarks and cross-references, cached per tree revision. */
export function readPageChromeIndex(
  nodes: readonly PageChromeNodeLike[]
): PageChromeDocumentIndex {
  const cached = indexCache.get(nodes);
  if (cached) return cached;
  const index = indexPageChromeDocument(nodes);
  indexCache.set(nodes, index);
  return index;
}

const captionNumberCache = new WeakMap<object, Map<string, number>>();

/** Number of the caption at `path` within its kind, in document order. */
export function getCaptionNumber(
  nodes: readonly PageChromeNodeLike[],
  path: Path | undefined,
  targetNode?: PageChromeNodeLike
): number {
  let numbers = captionNumberCache.get(nodes);
  if (!numbers) {
    const found = new Map<string, number>();
    const counters: Record<InlineCaptionKind, number> = {
      equation: 0,
      figure: 0,
      listing: 0,
      table: 0,
    };
    const walk = (list: readonly PageChromeNodeLike[], base: Path) => {
      list.forEach((node, offset) => {
        const at = [...base, offset];
        if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
          const kind = isInlineCaptionKind(node.captionKind)
            ? node.captionKind
            : 'figure';
          counters[kind] += 1;
          found.set(at.join('.'), counters[kind]);
        }
        if (Array.isArray(node.children)) walk(node.children, at);
      });
    };
    walk(nodes, []);
    numbers = found;
    captionNumberCache.set(nodes, numbers);
  }
  if (Array.isArray(path)) {
    return numbers.get(path.join('.')) ?? 1;
  }
  if (targetNode) {
    let matchedPath: Path | null = null;
    const locate = (list: readonly PageChromeNodeLike[], base: Path) => {
      for (let offset = 0; offset < list.length; offset += 1) {
        const item = list[offset];
        const at = [...base, offset];
        if (
          item === targetNode ||
          (targetNode.id !== undefined && item.id === targetNode.id)
        ) {
          matchedPath = at;
          return;
        }
        if (Array.isArray(item.children)) {
          locate(item.children, at);
          if (matchedPath) return;
        }
      }
    };
    locate(nodes, []);
    if (matchedPath) {
      return numbers.get((matchedPath as Path).join('.')) ?? 1;
    }
  }
  return 1;
}

/** Bookmark a caption exports and resolves under (its own, or `figure_2`). */
export function getCaptionBookmark(
  node: object,
  kind: InlineCaptionKind,
  number: number
): string {
  return 'bookmark' in node && isValidBookmarkSlug(node.bookmark)
    ? node.bookmark
    : `${kind}_${number}`;
}

const stripCaptionPrefix = (
  children: readonly DocxInline[]
): Readonly<{ kind: InlineCaptionKind; rest: DocxInline[] }> | null => {
  const seqIndex = children.findIndex(
    (child) =>
      child.kind === 'wordField' &&
      typeof child.instruction === 'string' &&
      parseCaptionSeqInstruction(child.instruction) !== null
  );
  const seq = children[seqIndex];
  if (!seq || seq.kind !== 'wordField' || typeof seq.instruction !== 'string') {
    return null;
  }
  const kind = parseCaptionSeqInstruction(seq.instruction);
  if (!kind) return null;

  const before = children.slice(0, seqIndex);
  if (before.some((child) => child.kind !== 'text')) return null;
  const label = before
    .map((child) =>
      child.kind === 'text' && typeof child.text === 'string' ? child.text : ''
    )
    .join('')
    .trim();
  if (label && parseCaptionSeqCategory(label) !== kind) return null;

  const rest = children.slice(seqIndex + 1);
  const first = rest[0];
  if (first?.kind === 'text' && typeof first.text === 'string') {
    const text = first.text.replace(/^\s*[:.–—-]?\s*/, '');
    rest.splice(0, 1, ...(text ? [{ ...first, text }] : []));
  }
  return { kind, rest };
};

/**
 * Server-safe `sectionBreak` void block. Section geometry is derived directly
 * from top-level `sectionBreak` blocks for live layout, print, and DOCX export,
 * so the node itself emits no extra DOCX paragraph content.
 */
export const BaseSectionBreakPlugin = definePlugin({
  key: PAGE_CHROME_SECTION_BREAK_TYPE,
  build: () => {
    const clearLegacySections = (editor: Editor) => {
      const field = tryReadPaginationPage(editor);
      if (!field.installed || !field.value?.sections?.length) return;
      if (!hasSectionBreak(valueOf(editor).children)) return;

      try {
        editor.update(
          (tx) => {
            if (!hasSectionBreak(valueOf(tx).children)) return;
            clearBakedSectionsIfInstalled(tx);
          },
          { save: false }
        );
      } catch {
        // Opening sync or read-only views leave legacy baked sections untouched until writable.
      }
    };

    return [
      schemaContribution(
        {
          element: {
            properties: {
              breakType: { kind: 'enum', values: SECTION_BREAK_TYPES },
              columns: { kind: 'json', validate: isPageColumns },
              differentFirstPage: { kind: 'boolean' },
              footerMarginPx: { kind: 'number' },
              footerRoots: { kind: 'json', validate: isStoryRoots },
              headerMarginPx: { kind: 'number' },
              headerRoots: { kind: 'json', validate: isStoryRoots },
              lineNumbers: { kind: 'json', validate: isLineNumbersConfig },
              linkFooterToPrevious: { kind: 'boolean' },
              linkHeaderToPrevious: { kind: 'boolean' },
              margins: { kind: 'json', validate: isPageMargins },
              orientation: { kind: 'enum', values: ['landscape', 'portrait'] },
              pageNumbering: { kind: 'json', validate: isPageNumbering },
              preset: { kind: 'enum', values: PAGE_PRESETS },
            },
            group: 'block',
            void: true,
          },
          roots: Object.fromEntries(
            ['header', 'footer'].flatMap((area) =>
              ['default', 'even', 'first'].map((slot) => [
                `${area}:${slot}`,
                'block+',
              ])
            )
          ),
        },
        PAGE_CHROME_SECTION_BREAK_TYPE
      ),
      docxRule(PAGE_CHROME_SECTION_BREAK_TYPE, {
        encode: () => null,
      }),
      htmlRule(PAGE_CHROME_SECTION_BREAK_TYPE, {
        decode: ({
          element,
          preserve,
        }: Readonly<{
          element: Readonly<{ getAttribute: (name: string) => string | null }>;
          preserve: (...attrs: string[]) => void;
        }>) => {
          const raw = element.getAttribute(HTML_SECTION_BREAK_ATTR);
          if (raw === null) return undefined;
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw || '{}');
          } catch {
            return undefined;
          }
          preserve(HTML_SECTION_BREAK_ATTR);
          return {
            children: [{ text: '' }],
            ...readSectionBreakProps(parsed),
          };
        },
        encode: ({
          content,
          node,
        }: Readonly<{ content: unknown; node: unknown }>) => ({
          attributes: {
            [HTML_SECTION_BREAK_ATTR]: JSON.stringify(
              readSectionBreakProps(node)
            ),
          },
          children: content,
          tag: 'div',
        }),
        match: [{ attributes: { [HTML_SECTION_BREAK_ATTR]: true } }],
        priority: 31,
      }),
      markdownRule(PAGE_CHROME_SECTION_BREAK_TYPE, {
        tag: PAGE_CHROME_SECTION_BREAK_TYPE,
      }),
      provide(lifecycleFacet, {
        mount: ({ editor }) => {
          clearLegacySections(editor);
        },
      }),
    ];
  },
});

/**
 * Word-style paragraph flow controls on every block. Re-exports Plate's
 * first-party `BasePageFlowPlugin` so page-chrome and line-height share one owner.
 */
export const BasePageFlowPlugin = PlateBasePageFlowPlugin;

export const PAGE_CHROME_BOOKMARK_TARGET_PLUGINS = [
  ParagraphPlugin,
  PLUGINS.heading,
  PAGE_CHROME_INLINE_CAPTION_TYPE,
] as const;

export const transformPageChromeBookmarkProps = ({
  element,
  nodeValue,
  props,
}: {
  element?: { type?: string };
  nodeValue?: unknown;
  props?: Record<string, unknown>;
}) =>
  element &&
  typeof element.type === 'string' &&
  !STRUCTURAL_TYPES.has(element.type) &&
  isValidBookmarkSlug(nodeValue)
    ? { ...props, 'data-bookmark': nodeValue, id: nodeValue }
    : (props ?? {});

/**
 * Named bookmark (Word `CT_Bookmark`) on paragraphs, headings, and captions.
 * Extends Plate's first-party `BaseBookmarkPlugin` so page-chrome keeps `id`
 * anchors while preserving `read`/`update` bookmark commands and HTML/DOCX codecs.
 */
export const BaseBookmarkPlugin = definePlugin({
  key: 'pageChromeBookmark',
  requires: [
    PlateBaseBookmarkPlugin.configure({
      targetPlugins: [...PAGE_CHROME_BOOKMARK_TARGET_PLUGINS],
    }),
  ],
  build: () => [
    provide(injectFacet, (node, spec) => {
      if (
        STRUCTURAL_TYPES.has(node.type) ||
        !isValidBookmarkSlug(node.bookmark)
      ) {
        return spec;
      }
      return {
        ...spec,
        attrs: {
          ...spec.attrs,
          'data-bookmark': node.bookmark,
          id: node.bookmark,
        },
      };
    }),
  ],
});

/**
 * Auto-numbered caption block (`Figure 3: ...`). Word export writes a native
 * `SEQ` field inside a bookmarked paragraph so Word renumbers and REF fields
 * resolve; import reverses it.
 */
export const BaseInlineCaptionPlugin = definePlugin({
  key: PAGE_CHROME_INLINE_CAPTION_TYPE,
  build: () => [
    schemaContribution(
      {
        element: {
          content: '(text|inline)*',
          group: 'block',
          properties: {
            captionKind: {
              kind: 'enum',
              required: true,
              values: INLINE_CAPTION_KINDS,
            },
          },
        },
      },
      PAGE_CHROME_INLINE_CAPTION_TYPE
    ),
    docxRule(PAGE_CHROME_INLINE_CAPTION_TYPE, {
      decode: ({
        decodeInlines,
        node,
      }: Readonly<{
        decodeInlines: (inlines: readonly DocxInline[]) => unknown[];
        node: Readonly<{
          children: readonly DocxInline[];
          props?: Readonly<{ bookmark?: unknown }>;
        }>;
      }>) => {
        const parsed = stripCaptionPrefix(node.children);
        if (!parsed) return undefined;
        const bookmark = node.props?.bookmark;
        const children = decodeInlines(parsed.rest);
        return {
          ...(isValidBookmarkSlug(bookmark) ? { bookmark } : {}),
          captionKind: parsed.kind,
          children: children.length > 0 ? children : [{ text: '' }],
          type: PAGE_CHROME_INLINE_CAPTION_TYPE,
        };
      },
      encode: ({
        document,
        encodeInlines,
        node,
        path,
        root,
      }: Readonly<{
        document: DocumentJSON;
        encodeInlines: (children: unknown) => readonly DocxInline[];
        node: PageChromeNodeLike;
        path: Path;
        root?: RootKey;
      }>) => {
        const kind = isInlineCaptionKind(node.captionKind)
          ? node.captionKind
          : 'figure';
        const number = getCaptionNumber(
          rootChildren(document, root ?? 'main'),
          path,
          node
        );
        const block: DocxBlock = {
          children: [
            { kind: 'text', text: `${getCaptionSeqCategory(kind)} ` },
            {
              instruction: buildCaptionSeqInstruction(kind),
              kind: 'wordField',
              text: String(number),
            },
            { kind: 'text', text: ': ' },
            ...encodeInlines(node.children),
          ],
          kind: 'paragraph',
          namedBookmark: getCaptionBookmark(node, kind, number),
        };
        return block;
      },
      node: 'paragraph',
    }),
    htmlRule(PAGE_CHROME_INLINE_CAPTION_TYPE, {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve: (...attrs: string[]) => void;
      }>) => {
        const kind = element.getAttribute(HTML_CAPTION_ATTR);
        if (!isInlineCaptionKind(kind)) return undefined;
        preserve(HTML_CAPTION_ATTR);
        return { captionKind: kind };
      },
      encode: ({
        content,
        node,
      }: Readonly<{ content: unknown; node: PageChromeNodeLike }>) => ({
        attributes: { [HTML_CAPTION_ATTR]: node.captionKind },
        children: content,
        tag: 'p',
      }),
      match: [{ attributes: { [HTML_CAPTION_ATTR]: true }, tag: 'p' }],
      priority: 32,
    }),
    markdownRule(PAGE_CHROME_INLINE_CAPTION_TYPE, {
      tag: PAGE_CHROME_INLINE_CAPTION_TYPE,
    }),
  ],
});

const crossRefFallback = (
  index: PageChromeDocumentIndex,
  targetId: string,
  format: CrossRefFormat
) => formatCrossRefLabel(index.bookmarksById[targetId], format);

/**
 * Inline cross-reference to a bookmark or caption. Word export writes a
 * `REF`/`PAGEREF` field with the resolved label as its cached result; other
 * Word fields fall through to the field plugin on import.
 */
export const BaseCrossRefPlugin = definePlugin({
  key: PAGE_CHROME_CROSS_REF_TYPE,
  build: () => [
    schemaContribution(
      {
        element: {
          properties: {
            format: { kind: 'enum', values: CROSS_REF_FORMATS },
            label: { kind: 'string' },
            targetId: {
              kind: 'string',
              required: true,
              validate: isValidBookmarkSlug,
            },
          },
          inline: true,
          void: true,
        },
      },
      PAGE_CHROME_CROSS_REF_TYPE
    ),
    docxRule(PAGE_CHROME_CROSS_REF_TYPE, {
      decode: ({
        node,
      }: Readonly<{
        node: Readonly<{ instruction: string; text?: string }>;
      }>) => {
        const parsed = parseCrossRefInstruction(node.instruction);
        if (!parsed) return undefined;
        return {
          children: [{ text: '' }],
          format: parsed.format,
          ...(node.text ? { label: node.text } : {}),
          targetId: parsed.targetId,
          type: PAGE_CHROME_CROSS_REF_TYPE,
        };
      },
      encode: ({
        document,
        node,
      }: Readonly<{
        document: DocumentJSON;
        node: Readonly<{
          format?: CrossRefFormat;
          label?: string;
          targetId: string;
        }>;
      }>): DocxInline => {
        const format = node.format ?? 'label-and-number';
        const bookmarked = readPageChromeIndex(rootChildren(document, 'main'))
          .bookmarksById[node.targetId];
        return {
          instruction: buildCrossRefInstruction(node.targetId, format),
          kind: 'wordField',
          // PAGEREF's cached result is the bare page number.
          text: bookmarked
            ? formatCrossRefLabel(bookmarked, format).replace(/^p\. /, '')
            : (node.label ?? UNRESOLVED_CROSS_REF_LABEL),
        };
      },
      node: 'wordField',
    }),
    htmlRule(PAGE_CHROME_CROSS_REF_TYPE, {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{
          getAttribute: (name: string) => string | null;
          textContent?: string | null;
        }>;
        preserve: (...attrs: string[]) => void;
      }>) => {
        const targetId = element.getAttribute(HTML_CROSS_REF_ATTR);
        if (!isValidBookmarkSlug(targetId)) return undefined;
        preserve(HTML_CROSS_REF_ATTR);
        const format = pickEnum(
          CROSS_REF_FORMATS,
          element.getAttribute(HTML_CROSS_REF_FORMAT_ATTR)
        );
        if (format) preserve(HTML_CROSS_REF_FORMAT_ATTR);
        const label = element.textContent?.trim();
        return {
          children: [{ text: '' }],
          ...(format ? { format } : {}),
          ...(label ? { label } : {}),
          targetId,
        };
      },
      encode: ({
        content,
        node,
      }: Readonly<{
        content: unknown;
        node: Readonly<{ format?: string; label?: string; targetId: string }>;
      }>) => ({
        attributes: {
          [HTML_CROSS_REF_ATTR]: node.targetId,
          ...(node.format ? { [HTML_CROSS_REF_FORMAT_ATTR]: node.format } : {}),
          href: `#${node.targetId}`,
        },
        children: [content, { text: node.label ?? node.targetId }],
        tag: 'a',
      }),
      match: [{ attributes: { [HTML_CROSS_REF_ATTR]: true }, tag: 'a' }],
      priority: 33,
    }),
    markdownRule(PAGE_CHROME_CROSS_REF_TYPE, {
      tag: PAGE_CHROME_CROSS_REF_TYPE,
    }),
    plainTextRule(PAGE_CHROME_CROSS_REF_TYPE, {
      encode: ({ node }) =>
        typeof node.label === 'string'
          ? node.label
          : typeof node.targetId === 'string'
            ? node.targetId
            : '',
    }),
  ],
});

/**
 * Auto-generated list of figures/tables. A single-kind list exports as a Word
 * `TOC \c "<Category>"` table of figures; an all-kinds list has no Word
 * equivalent and exports as linked paragraphs.
 */
export const BaseTableOfCaptionsPlugin = definePlugin({
  key: PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
  build: () => [
    schemaContribution(
      {
        element: {
          properties: {
            captionKind: { kind: 'enum', values: TABLE_OF_CAPTIONS_KINDS },
            title: { kind: 'string' },
          },
          group: 'block',
          void: true,
        },
      },
      PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE
    ),
    docxRule(PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE, {
      decode: ({
        node,
      }: Readonly<{ node: Readonly<{ captionCategory?: string }> }>) => {
        if (!node.captionCategory) return undefined;
        const kind = parseCaptionSeqCategory(node.captionCategory);
        if (!kind) return undefined;
        return {
          captionKind: kind,
          children: [{ text: '' }],
          type: PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
        };
      },
      encode: ({
        document,
        node,
        report,
      }: Readonly<{
        document: DocumentJSON;
        node: Readonly<{ captionKind?: 'all' | InlineCaptionKind }>;
        report: (diagnostic: Readonly<Record<string, unknown>>) => void;
      }>): DocxBlock => {
        const kind = node.captionKind ?? 'all';
        const captions = readPageChromeIndex(
          rootChildren(document, 'main')
        ).captions.filter(
          (caption) => kind === 'all' || caption.captionKind === kind
        );
        const children: DocxBlock[] =
          captions.length === 0
            ? [
                {
                  children: [
                    {
                      kind: 'text',
                      placeholder: 'toc',
                      text: 'No captions',
                    },
                  ],
                  kind: 'paragraph',
                },
              ]
            : captions.map((caption) => ({
                children: [
                  {
                    children: [{ kind: 'text', text: caption.fullLabel }],
                    kind: 'link',
                    url: `#${caption.bookmark}`,
                  },
                ],
                kind: 'paragraph',
              }));
        if (kind === 'all') {
          report({
            action: 'replaced',
            code: 'lossy-content',
            impact: 'lossy',
            message:
              'Word lists one caption category per table of figures; this list exports as linked paragraphs.',
          });
          return { children, kind: 'group' };
        }
        return {
          captionCategory: getCaptionSeqCategory(kind),
          children,
          kind: 'toc',
        };
      },
      node: 'toc',
    }),
    htmlRule(PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE, {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve: (...attrs: string[]) => void;
      }>) => {
        const kind = pickEnum(
          TABLE_OF_CAPTIONS_KINDS,
          element.getAttribute(HTML_TABLE_OF_CAPTIONS_ATTR)
        );
        if (!kind) return undefined;
        preserve(HTML_TABLE_OF_CAPTIONS_ATTR);
        return { captionKind: kind, children: [{ text: '' }] };
      },
      encode: ({
        content,
        node,
      }: Readonly<{
        content: unknown;
        node: Readonly<{ captionKind?: string }>;
      }>) => ({
        attributes: {
          [HTML_TABLE_OF_CAPTIONS_ATTR]: node.captionKind ?? 'all',
        },
        children: content,
        tag: 'nav',
      }),
      match: [
        { attributes: { [HTML_TABLE_OF_CAPTIONS_ATTR]: true }, tag: 'nav' },
      ],
      priority: 34,
    }),
    markdownRule(PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE, {
      tag: PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
    }),
  ],
});

export const BasePageChromeKit = [
  BaseSectionBreakPlugin,
  PageBreakPlugin,
  BasePageFlowPlugin,
  BaseBookmarkPlugin,
  BaseInlineCaptionPlugin,
  BaseCrossRefPlugin,
  BaseTableOfCaptionsPlugin,
];

export { PageBreakPlugin, pageBreakInsert };

const hasSectionBreak = (nodes: readonly PageChromeNodeLike[]) =>
  nodes.some((node) => node.type === PAGE_CHROME_SECTION_BREAK_TYPE);

const isSectionBodyRoot = (root: string): boolean =>
  root === 'main' || root.startsWith('tab:');

const resolveSectionBodyRoot = (
  editor: Editor,
  explicitRoot?: string
): string | null => {
  const range = rangeOf(selectionOf(editor));
  const candidate =
    explicitRoot ?? (range ? ends(range).root : undefined) ?? 'main';

  return isSectionBodyRoot(candidate) ? candidate : null;
};

const readRootChildren = (
  doc: DocumentJSON,
  root: string
): readonly PageChromeNodeLike[] =>
  root === 'main'
    ? doc.children
    : ((doc.roots?.[root] as readonly PageChromeNodeLike[] | undefined) ?? []);

const stripSectionsField = (page: PageSettings): PageSettings => {
  const { sections: _sections, ...withoutSections } = page;
  return withoutSections;
};

export const readPaginationPageRecord = (
  reader: Reader
): PageSettings | null => {
  for (const set of ['shared-state', 'v4.registers'] as const) {
    const entry = recordGet(reader, set, PAGE_SETTINGS_FIELD_KEY);
    if (!entry || typeof entry !== 'object') continue;
    const raw = 'value' in entry ? entry.value : entry;
    const inner =
      raw && typeof raw === 'object' && 'value' in raw
        ? (raw as Readonly<{ value?: unknown }>).value
        : raw;
    if (inner === null || inner === undefined) continue;
    try {
      return pageSettingsCodec.decode(inner);
    } catch {
      continue;
    }
  }
  return null;
};

export const writePaginationPageRecord = (
  tx: Parameters<typeof recordSet>[0],
  value: PageSettings
): void => {
  recordSet(tx, 'shared-state', PAGE_SETTINGS_FIELD_KEY, {
    value: pageSettingsCodec.encode(value),
  });
};

const tryReadPaginationPage = (
  reader: Reader
): Readonly<{ installed: true; value: PageSettings | null }> => ({
  installed: true,
  value: readPaginationPageRecord(reader),
});

const clearBakedSectionsIfInstalled = (
  tx: Parameters<typeof recordSet>[0]
): void => {
  const field = tryReadPaginationPage(tx);
  if (!field.installed || !field.value?.sections?.length) return;
  writePaginationPageRecord(
    tx,
    pageSettingsCodec.decode(stripSectionsField(field.value))
  );
};

/**
 * Word's "Update all fields": give every caption a stable bookmark and cache
 * each cross-reference label on the active document root without baking
 * `sectionBreak` blocks into `layout.page.sections`.
 */
export function refreshPageChrome(
  editor: Editor,
  fallbackPage?: PageSettings,
  options?: Readonly<{ root?: string }>
) {
  const targetRoot = resolveSectionBodyRoot(editor, options?.root) ?? 'main';
  const docSnapshot = valueOf(editor);
  if (targetRoot !== 'main' && docSnapshot.roots?.[targetRoot] === undefined) {
    return;
  }

  editor.update((tx) => {
    const doc = valueOf(tx);
    const children = readRootChildren(doc, targetRoot);
    const index = readPageChromeIndex(children);
    const taken = new Set<string>();
    const collect = (list: readonly PageChromeNodeLike[]) => {
      for (const node of list) {
        if (isValidBookmarkSlug(node.bookmark)) taken.add(node.bookmark);
        if (Array.isArray(node.children)) collect(node.children);
      }
    };
    collect(children);
    const counters: Record<InlineCaptionKind, number> = {
      equation: 0,
      figure: 0,
      listing: 0,
      table: 0,
    };
    let changed = false;
    const rewrite = (
      list: readonly PageChromeNodeLike[]
    ): PageChromeNodeLike[] =>
      list.map((node) => {
        let nextNode = node;
        if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
          const kind = isInlineCaptionKind(node.captionKind)
            ? node.captionKind
            : 'figure';
          counters[kind] += 1;
          if (!isValidBookmarkSlug(node.bookmark)) {
            let slug = `${kind}_${counters[kind]}`;
            for (let n = 2; taken.has(slug) && n < 1000; n += 1) {
              slug = `${kind}_${counters[kind]}_${n}`;
            }
            taken.add(slug);
            changed = true;
            nextNode = { ...nextNode, bookmark: slug };
          }
        } else if (
          node.type === PAGE_CHROME_CROSS_REF_TYPE &&
          typeof node.targetId === 'string'
        ) {
          const label = crossRefFallback(
            index,
            node.targetId,
            pickEnum(CROSS_REF_FORMATS, node.format) ?? 'label-and-number'
          );
          if (node.label !== label) {
            changed = true;
            nextNode = { ...nextNode, label };
          }
        }
        if (Array.isArray(node.children)) {
          const nextChildren = rewrite(node.children);
          if (nextChildren !== node.children) {
            nextNode = { ...nextNode, children: nextChildren };
          }
        }
        return nextNode;
      });
    const updatedChildren = rewrite(children);
    if (changed) {
      rootsReplace(
        tx,
        targetRoot === 'main' ? undefined : targetRoot,
        updatedChildren as readonly NodeJSON[]
      );
    }

    const mainHasBreaks = hasSectionBreak(valueOf(tx).children);
    const field = tryReadPaginationPage(tx);
    if (!field.installed) return;

    if (field.value === null && fallbackPage) {
      writePaginationPageRecord(
        tx,
        pageSettingsCodec.decode(
          mainHasBreaks ? stripSectionsField(fallbackPage) : fallbackPage
        )
      );
    } else if (mainHasBreaks) {
      clearBakedSectionsIfInstalled(tx);
    }
  });
}

/** Insert a `sectionBreak` after the selected top-level block in the active body root (`main` or `tab:*`). */
export function insertSectionBreak(
  editor: Editor,
  props: SectionBreakProps = {},
  options?: Readonly<{ root?: string }>
) {
  const targetRoot = resolveSectionBodyRoot(editor, options?.root);
  if (!targetRoot) return;
  const docSnapshot = valueOf(editor);
  if (targetRoot !== 'main' && docSnapshot.roots?.[targetRoot] === undefined) {
    return;
  }

  editor.update((tx) => {
    const doc = valueOf(tx);
    const children = readRootChildren(doc, targetRoot);
    const hadMainBreaks = targetRoot === 'main' && hasSectionBreak(children);
    const rootName = targetRoot === 'main' ? undefined : targetRoot;
    const blocks = allBlocks(tx, rootName);
    const range = rangeOf(selectionOf(tx));
    const selRoot = (range ? ends(range).root : undefined) ?? 'main';
    let insertPos = tx.state.doc.size(rootName);

    if (range && selRoot === targetRoot) {
      const hit = blocks.find(
        (b) => range.anchor.pos >= b.at && range.anchor.pos <= b.end
      );
      if (hit) insertPos = hit.end;
    }

    replace(tx, insertPos, insertPos, rootName, [
      {
        breakType: 'nextPage',
        ...props,
        children: [{ text: '' }],
        type: PAGE_CHROME_SECTION_BREAK_TYPE,
      },
    ]);

    if (hadMainBreaks) {
      clearBakedSectionsIfInstalled(tx);
    }
  });
}

/** Patch a `sectionBreak` in the active body root (`main` or `tab:*`) without baking `layout.page.sections`. */
export function updateSectionBreak(
  editor: Editor,
  at: Path,
  patch: SectionBreakProps,
  options?: Readonly<{ root?: string }>
) {
  const targetRoot = resolveSectionBodyRoot(editor, options?.root);
  if (!targetRoot || at.length !== 1) return;
  const docSnapshot = valueOf(editor);
  if (targetRoot !== 'main' && docSnapshot.roots?.[targetRoot] === undefined) {
    return;
  }

  editor.update((tx) => {
    const rootName = targetRoot === 'main' ? undefined : targetRoot;
    const pt = tx.state.doc.point([at[0]], 0, rootName);
    if (!pt) return;
    let key: NodeKey | undefined;
    let node: NodeJSON | undefined;
    for (const [k, pos, n] of tx.state.doc.nodes(
      span(pt.pos, pt.pos + 1, rootName)
    )) {
      if (pos.pos === pt.pos && isElementNode(n)) {
        key = k;
        node = n;
        break;
      }
    }
    if (
      !key ||
      !node ||
      !isElementNode(node) ||
      node.type !== PAGE_CHROME_SECTION_BREAK_TYPE
    ) {
      return;
    }

    setProps(tx, key, patch);

    if (targetRoot === 'main') {
      clearBakedSectionsIfInstalled(tx);
    }
  });
}

const isWordFieldKind = (
  node: PageChromeNodeLike,
  keyword: 'NUMPAGES' | 'PAGE'
): boolean =>
  node.type === 'field' &&
  typeof node.wordInstruction === 'string' &&
  node.wordInstruction.trim().split(/\s+/u, 1)[0]?.toUpperCase() === keyword;

/** Returns true when a header or footer story root contains at least one Word `PAGE` field. */
export function hasPageNumberField(
  nodes: readonly PageChromeNodeLike[] | undefined
): boolean {
  if (!Array.isArray(nodes)) return false;
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    if (isWordFieldKind(node, 'PAGE')) return true;
    if (Array.isArray(node.children) && hasPageNumberField(node.children)) {
      return true;
    }
  }
  return false;
}

/** Creates an inline Word `PAGE` or `NUMPAGES` dynamic field node for header/footer roots. */
export function createPageChromeFieldNode(
  instruction: 'NUMPAGES' | 'PAGE',
  value = '1',
  idSuffix = 'default'
) {
  return {
    children: [{ text: '' }],
    fieldId: `f_${instruction.toLowerCase()}_${idSuffix}`,
    kind: 'text',
    label: instruction,
    role: 'word',
    type: 'field',
    value,
    wordInstruction: instruction,
  } as const;
}

const stripPageNumberFieldsFromNodes = (
  nodes: readonly PageChromeNodeLike[]
): PageChromeNodeLike[] => {
  const nextBlocks: PageChromeNodeLike[] = [];
  for (const block of nodes) {
    if (!isRecord(block)) continue;
    const rawChildren = Array.isArray(block.children) ? block.children : [];
    const filtered: PageChromeNodeLike[] = [];
    for (const child of rawChildren) {
      if (
        isRecord(child) &&
        (isWordFieldKind(child, 'PAGE') || isWordFieldKind(child, 'NUMPAGES'))
      ) {
        continue;
      }
      filtered.push(child);
    }
    const mergedText = filtered
      .map((child) => (typeof child.text === 'string' ? child.text : ''))
      .join('')
      .trim();
    const hasNonText = filtered.some((child) => typeof child.text !== 'string');
    if (
      !hasNonText &&
      (mergedText === '' || /^(?:page|of|·|-)+$/iu.test(mergedText))
    ) {
      continue;
    }
    nextBlocks.push({
      ...block,
      children: filtered.length > 0 ? filtered : [{ text: '' }],
    });
  }
  return nextBlocks.length > 0
    ? nextBlocks
    : [{ children: [{ text: '' }], type: 'paragraph' }];
};

/**
 * Configure document page numbering (`position`, `showOnFirstPage`, `startAt`)
 * and ensure the target header/footer named root carries a live `PAGE` field.
 */
export function applyPageNumberSettings(
  editor: Editor,
  options: Readonly<{
    fallbackPage?: PageSettings;
    position: PageNumberPosition;
    showOnFirstPage: boolean;
    startAt: number;
  }>
) {
  const safeStartAt = Math.max(
    0,
    Math.min(
      99_999,
      Math.round(Number.isFinite(options.startAt) ? options.startAt : 1)
    )
  );
  const { position, showOnFirstPage } = options;
  const targetArea = position;
  const oppositeArea: PageNumberPosition =
    targetArea === 'header' ? 'footer' : 'header';
  const targetRootKey = `${targetArea}:default` as const;
  const oppositeRootKey = `${oppositeArea}:default` as const;

  editor.update((tx) => {
    const field = tryReadPaginationPage(tx);
    if (!field.installed) return;
    const current =
      field.value ?? options.fallbackPage ?? DEFAULT_PAGE_SETTINGS;
    const roots = valueOf(tx).roots ?? {};
    const existingTarget = roots[targetRootKey] as
      | readonly PageChromeNodeLike[]
      | undefined;

    if (!existingTarget) {
      rootsCreate(tx, targetRootKey, [
        {
          children: [
            { text: '' },
            createPageChromeFieldNode('PAGE', String(safeStartAt), targetArea),
            { text: '' },
          ],
          textAlign: 'right',
          type: 'paragraph',
        },
      ]);
    } else if (!hasPageNumberField(existingTarget)) {
      const firstBlock = existingTarget[0];
      const existingChildren =
        firstBlock && Array.isArray(firstBlock.children)
          ? firstBlock.children
          : [];
      const hasVisibleText = existingChildren.some(
        (child) =>
          (typeof child.text === 'string' && child.text.trim().length > 0) ||
          typeof child.text !== 'string'
      );
      const nextFirstBlock = {
        ...(isRecord(firstBlock) ? firstBlock : { type: 'paragraph' }),
        ...(!hasVisibleText ? { textAlign: 'right' } : {}),
        children: [
          ...existingChildren,
          ...(hasVisibleText ? [{ text: ' ' }] : []),
          createPageChromeFieldNode('PAGE', String(safeStartAt), targetArea),
          { text: '' },
        ],
      };
      rootsReplace(tx, targetRootKey, [
        nextFirstBlock as never,
        ...(existingTarget.slice(1) as never[]),
      ]);
    }

    const existingOpposite = roots[oppositeRootKey] as
      | readonly PageChromeNodeLike[]
      | undefined;
    if (existingOpposite && hasPageNumberField(existingOpposite)) {
      rootsReplace(
        tx,
        oppositeRootKey,
        stripPageNumberFieldsFromNodes(existingOpposite) as readonly NodeJSON[]
      );
    }

    const isEmptyStory = (nodes: readonly PageChromeNodeLike[] | undefined) =>
      !nodes ||
      nodes.every((block) =>
        (Array.isArray(block.children) ? block.children : []).every(
          (child) =>
            typeof child.text === 'string' && child.text.trim().length === 0
        )
      );

    const firstKey = `${targetArea}:first` as const;
    let nextHeaderRoots =
      targetArea === 'header'
        ? { ...current.headerRoots, default: targetRootKey }
        : current.headerRoots;
    let nextFooterRoots =
      targetArea === 'footer'
        ? { ...current.footerRoots, default: targetRootKey }
        : current.footerRoots;
    let nextDifferentFirstPage = current.differentFirstPage;

    const existingFirst = roots[firstKey] as
      | readonly PageChromeNodeLike[]
      | undefined;
    if (!showOnFirstPage) {
      if (!existingFirst) {
        rootsCreate(tx, firstKey, [
          { children: [{ text: '' }], type: 'paragraph' },
        ]);
      } else if (hasPageNumberField(existingFirst)) {
        rootsReplace(
          tx,
          firstKey,
          stripPageNumberFieldsFromNodes(existingFirst) as readonly NodeJSON[]
        );
      }
      nextDifferentFirstPage = true;
      if (targetArea === 'header') {
        nextHeaderRoots = { ...nextHeaderRoots, first: firstKey };
      } else {
        nextFooterRoots = { ...nextFooterRoots, first: firstKey };
      }
    } else if (existingFirst && isEmptyStory(existingFirst)) {
      if (targetArea === 'header' && nextHeaderRoots?.first === firstKey) {
        const { first: _drop, ...restHeader } = nextHeaderRoots;
        nextHeaderRoots =
          Object.keys(restHeader).length > 0 ? restHeader : undefined;
      } else if (
        targetArea === 'footer' &&
        nextFooterRoots?.first === firstKey
      ) {
        const { first: _drop, ...restFooter } = nextFooterRoots;
        nextFooterRoots =
          Object.keys(restFooter).length > 0 ? restFooter : undefined;
      }
    }

    writePaginationPageRecord(
      tx,
      pageSettingsCodec.decode({
        ...current,
        ...(nextDifferentFirstPage !== undefined
          ? { differentFirstPage: nextDifferentFirstPage }
          : {}),
        ...(nextFooterRoots ? { footerRoots: nextFooterRoots } : {}),
        ...(nextHeaderRoots ? { headerRoots: nextHeaderRoots } : {}),
        pageNumbering: {
          position: targetArea,
          showOnFirstPage,
          startAt: safeStartAt,
        },
      })
    );
  });
}

/** Remove dynamic `PAGE` / `NUMPAGES` fields from header and footer story roots and reset `pageNumbering`. */
export function removePageNumbers(editor: Editor, fallbackPage?: PageSettings) {
  editor.update((tx) => {
    const field = tryReadPaginationPage(tx);
    const current = field.value ?? fallbackPage ?? DEFAULT_PAGE_SETTINGS;
    const roots = valueOf(tx).roots ?? {};

    for (const [key, nodes] of Object.entries(roots)) {
      const typedNodes = nodes as readonly PageChromeNodeLike[];
      if (
        (key.startsWith('header:') || key.startsWith('footer:')) &&
        hasPageNumberField(typedNodes)
      ) {
        rootsReplace(
          tx,
          key,
          stripPageNumberFieldsFromNodes(typedNodes) as readonly NodeJSON[]
        );
      }
    }

    if (!field.installed) return;
    const { pageNumbering: _removed, ...rest } = current;
    writePaginationPageRecord(tx, pageSettingsCodec.decode(rest));
  });
}

/** Remove the header or footer story area from `layout.page`, `sectionBreak` overrides, and named roots. */
export function removeStoryArea(
  editor: Editor,
  area: 'footer' | 'header',
  _slot: 'default' | 'even' | 'first',
  fallbackPage?: PageSettings
) {
  const storyProp = area === 'header' ? 'headerRoots' : 'footerRoots';

  editor.update((tx) => {
    const field = tryReadPaginationPage(tx);
    const current = field.value ?? fallbackPage ?? DEFAULT_PAGE_SETTINGS;
    const doc = valueOf(tx);
    const roots = doc.roots ?? {};
    const keysToClear = new Set<string>();
    const collectMap = (
      map:
        | Readonly<Partial<Record<'default' | 'even' | 'first', string>>>
        | undefined
    ) => {
      if (!map) return;
      for (const value of Object.values(map)) {
        if (value) keysToClear.add(value);
      }
    };

    collectMap(current[storyProp]);
    for (const section of current.sections ?? []) {
      collectMap(section[storyProp]);
    }
    for (const key of Object.keys(roots)) {
      if (key.startsWith(`${area}:`)) {
        keysToClear.add(key);
      }
    }

    const bodyRoots: string[] = [
      'main',
      ...Object.keys(roots).filter((key) => key.startsWith('tab:')),
    ];
    for (const bodyRoot of bodyRoots) {
      const nodes = readRootChildren(doc, bodyRoot);
      for (const node of nodes) {
        if (node.type !== PAGE_CHROME_SECTION_BREAK_TYPE) continue;
        const parsed = readSectionBreakProps(node);
        collectMap(parsed[storyProp]);
      }
    }

    for (const rootKey of keysToClear) {
      if (roots[rootKey] !== undefined) {
        rootsReplace(tx, rootKey, [
          { children: [{ text: '' }], type: 'paragraph' },
        ]);
      }
    }

    for (const bodyRoot of bodyRoots) {
      const nodes = readRootChildren(valueOf(tx), bodyRoot);
      if (bodyRoot === 'main') {
        for (const [key, , node] of tx.state.doc.nodes(
          span(0, tx.state.doc.size())
        )) {
          if (
            !isElementNode(node) ||
            node.type !== PAGE_CHROME_SECTION_BREAK_TYPE
          ) {
            continue;
          }
          const parsed = readSectionBreakProps(node);
          const clearStory = parsed[storyProp] !== undefined;
          const clearNumbering = parsed.pageNumbering?.position === area;
          if (!clearStory && !clearNumbering) continue;

          setProps(tx, key, {
            ...(clearStory ? { [storyProp]: null } : {}),
            ...(clearNumbering ? { pageNumbering: null } : {}),
          });
        }
      } else {
        let changed = false;
        const nextNodes = nodes.map((node) => {
          if (!node || node.type !== PAGE_CHROME_SECTION_BREAK_TYPE) {
            return node;
          }
          const parsed = readSectionBreakProps(node);
          const clearStory = parsed[storyProp] !== undefined;
          const clearNumbering = parsed.pageNumbering?.position === area;
          if (!clearStory && !clearNumbering) return node;
          changed = true;
          const nextNode = { ...node };
          if (clearStory) delete nextNode[storyProp];
          if (clearNumbering) delete nextNode.pageNumbering;
          return nextNode;
        });
        if (changed) {
          rootsReplace(tx, bodyRoot, nextNodes as readonly NodeJSON[]);
        }
      }
    }

    const nextSections = current.sections?.map((section) => {
      const {
        footerRoots: secFooter,
        headerRoots: secHeader,
        pageNumbering: secNumbering,
        ...secRest
      } = section;
      return {
        ...secRest,
        ...(area === 'header'
          ? secFooter
            ? { footerRoots: secFooter }
            : {}
          : secHeader
            ? { headerRoots: secHeader }
            : {}),
        ...(secNumbering && secNumbering.position !== area
          ? { pageNumbering: secNumbering }
          : {}),
      };
    });

    const {
      footerRoots: oldFooter,
      headerRoots: oldHeader,
      pageNumbering: oldNumbering,
      sections: _oldSections,
      ...rest
    } = current;

    if (!field.installed) return;
    writePaginationPageRecord(
      tx,
      pageSettingsCodec.decode({
        ...rest,
        ...(area === 'header'
          ? oldFooter
            ? { footerRoots: oldFooter }
            : {}
          : oldHeader
            ? { headerRoots: oldHeader }
            : {}),
        ...(oldNumbering && oldNumbering.position !== area
          ? { pageNumbering: oldNumbering }
          : {}),
        ...(nextSections ? { sections: nextSections } : {}),
      })
    );
  });
}

const EMPTY_SECTION_BREAKS: readonly PageChromeSectionBreakEntry[] =
  Object.freeze([]);
const EMPTY_PRINT_ROOTS: Readonly<
  Record<string, readonly PageChromeNodeLike[]>
> = Object.freeze({});

export const sameSectionBreakEntries = (
  left: readonly PageChromeSectionBreakEntry[],
  right: readonly PageChromeSectionBreakEntry[]
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;

  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];

    if (!a || !b || a.index !== b.index) return false;
    if (a.node !== b.node) return false;
  }

  return true;
};

export const samePrintRoots = (
  left: Readonly<Record<string, readonly PageChromeNodeLike[]>>,
  right: Readonly<Record<string, readonly PageChromeNodeLike[]>>
): boolean => {
  if (left === right) return true;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || left[key] !== right[key]) return false;
  }

  return true;
};

/** Top-level `sectionBreak` blocks for one root (`'main'` or a `'tab:*'` root). */
export function readPageChromeSectionBreaks(
  reader: Reader,
  rootKey: string
): readonly PageChromeSectionBreakEntry[] {
  const children = readRootChildren(valueOf(reader), rootKey);
  const entries: PageChromeSectionBreakEntry[] = [];
  for (let index = 0; index < children.length; index += 1) {
    const node = children[index];
    if (node?.type === PAGE_CHROME_SECTION_BREAK_TYPE) {
      entries.push({ index, node });
    }
  }
  return entries.length === 0 ? EMPTY_SECTION_BREAKS : Object.freeze(entries);
}

/** O(1) lookup of per-section line-number overrides from `readPageChromeSectionBreaks`. */
export function sectionLineNumbersFromBreaks(
  breaks: readonly PageChromeSectionBreakEntry[],
  sectionIndex: number
): PageLineNumbersConfig | undefined {
  if (sectionIndex <= 0) return undefined;
  const entry = breaks[sectionIndex - 1];

  return entry ? readSectionBreakProps(entry.node).lineNumbers : undefined;
}

/** Reads one named story root (`header:*`, `footer:*`), or `undefined` when absent. */
export function readPageChromeStoryRoot(
  reader: Reader,
  rootKey: string
): readonly PageChromeNodeLike[] | undefined {
  if (!rootKey) return undefined;
  const { roots } = valueOf(reader);
  if (!roots || !Object.hasOwn(roots, rootKey)) return undefined;
  return roots[rootKey];
}

/** Reads only the story roots referenced by `compilePageChromeBrowserPrintCss`. */
export function readPageChromePrintRoots(
  reader: Reader,
  encodedKeys: string
): Readonly<Record<string, readonly PageChromeNodeLike[]>> {
  if (!encodedKeys) return EMPTY_PRINT_ROOTS;
  const { roots } = valueOf(reader);
  if (!roots) return EMPTY_PRINT_ROOTS;
  const out: Record<string, readonly PageChromeNodeLike[]> = {};
  let count = 0;

  for (const key of encodedKeys.split('\0')) {
    if (!key || !Object.hasOwn(roots, key)) continue;
    out[key] = roots[key];
    count += 1;
  }

  return count === 0 ? EMPTY_PRINT_ROOTS : Object.freeze(out);
}
