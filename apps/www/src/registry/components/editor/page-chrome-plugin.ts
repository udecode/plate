import {
  type DocxBlock,
  type DocxImportInline,
  type DocxInline,
  type Editor,
  type EditorDocumentValue,
  type EditorUpdateTransaction,
  type Path,
  type RootKey,
  definePlugin,
  property,
  schema,
  target,
} from 'platejs';
import {
  type PageSettings,
  pageSettingsCodec,
  paginationPageField,
} from 'platejs/pagination';

import {
  type CrossRefFormat,
  type InlineCaptionKind,
  type PageChromeDocumentIndex,
  type PageChromeNodeLike,
  type PageChromeStoryRoots,
  type PageLineNumbersConfig,
  CROSS_REF_FORMATS,
  DEFAULT_PAGE_CHROME_SETTINGS,
  INLINE_CAPTION_KINDS,
  LINE_NUMBER_RESTART_MODES,
  PAGE_CHROME_CROSS_REF_TYPE,
  PAGE_CHROME_INLINE_CAPTION_TYPE,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
  buildCaptionSeqInstruction,
  buildCrossRefInstruction,
  formatCrossRefLabel,
  getCaptionSeqCategory,
  indexPageChromeDocument,
  isInlineCaptionKind,
  isValidBookmarkSlug,
  normalizeLineNumbersConfig,
  normalizePageFlowProps,
  parseCaptionSeqCategory,
  parseCaptionSeqInstruction,
  parseCrossRefInstruction,
  projectPageSettingsFromNodes,
  UNRESOLVED_CROSS_REF_LABEL,
} from '@/registry/lib/page-chrome-engine';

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
const HTML_BOOKMARK_ATTR = 'data-editor-html-bookmark';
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
  [${WIDOW_CONTROL_ATTR}="false"] { orphans: 1; widows: 1; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
}`;

export type SectionBreakProps = Readonly<{
  breakType?: (typeof SECTION_BREAK_TYPES)[number];
  differentFirstPage?: boolean;
  footerRoots?: PageChromeStoryRoots;
  headerRoots?: PageChromeStoryRoots;
  lineNumbers?: PageLineNumbersConfig;
  margins?: PageSettings['margins'];
  orientation?: 'landscape' | 'portrait';
  preset?: 'a4' | 'letter';
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isMargin = (value: unknown) =>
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

const isStoryRoots = (value: unknown): value is PageChromeStoryRoots =>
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

const pickEnum = <const T extends readonly string[]>(
  values: T,
  value: unknown
): T[number] | undefined =>
  values.find((entry): entry is T[number] => entry === value);

/** Keep only the valid `sectionBreak` settings from untrusted input. */
export function readSectionBreakProps(raw: unknown): SectionBreakProps {
  if (!isRecord(raw)) return {};
  const breakType = pickEnum(SECTION_BREAK_TYPES, raw.breakType);
  const orientation = pickEnum(['landscape', 'portrait'], raw.orientation);
  const preset = pickEnum(['a4', 'letter'], raw.preset);

  return {
    ...(breakType ? { breakType } : {}),
    ...(typeof raw.differentFirstPage === 'boolean'
      ? { differentFirstPage: raw.differentFirstPage }
      : {}),
    ...(isStoryRoots(raw.footerRoots) ? { footerRoots: raw.footerRoots } : {}),
    ...(isStoryRoots(raw.headerRoots) ? { headerRoots: raw.headerRoots } : {}),
    ...(isRecord(raw.lineNumbers)
      ? { lineNumbers: normalizeLineNumbersConfig(raw.lineNumbers) }
      : {}),
    ...(isPageMargins(raw.margins) ? { margins: raw.margins } : {}),
    ...(orientation ? { orientation } : {}),
    ...(preset ? { preset } : {}),
  };
}

const rootChildren = (
  document: EditorDocumentValue,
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
  path: Path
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
  return numbers.get(path.join('.')) ?? 1;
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
  children: readonly DocxImportInline[]
): Readonly<{ kind: InlineCaptionKind; rest: DocxImportInline[] }> | null => {
  const seqIndex = children.findIndex(
    (child) =>
      child.kind === 'wordField' &&
      parseCaptionSeqInstruction(child.instruction) !== null
  );
  const seq = children[seqIndex];
  if (!seq || seq.kind !== 'wordField') return null;
  const kind = parseCaptionSeqInstruction(seq.instruction);
  if (!kind) return null;

  const before = children.slice(0, seqIndex);
  if (before.some((child) => child.kind !== 'text')) return null;
  const label = before
    .map((child) => (child.kind === 'text' ? child.text : ''))
    .join('')
    .trim();
  if (label && parseCaptionSeqCategory(label) !== kind) return null;

  const rest = children.slice(seqIndex + 1);
  const first = rest[0];
  if (first?.kind === 'text') {
    const text = first.text.replace(/^\s*[:.–—-]?\s*/, '');
    rest.splice(0, 1, ...(text ? [{ ...first, text }] : []));
  }
  return { kind, rest };
};

/**
 * Server-safe `sectionBreak` void block. Section geometry exports to Word
 * through `layout.page.sections` (`w:sectPr`), so the node itself emits no
 * extra DOCX content.
 */
export const BaseSectionBreakPlugin = definePlugin(
  PAGE_CHROME_SECTION_BREAK_TYPE,
  {
    schema: {
      element: {
        properties: {
          breakType: property.enum(SECTION_BREAK_TYPES),
          differentFirstPage: property.boolean(),
          footerRoots: property.json({
            validate: isStoryRoots,
            validationVersion: 1,
          }),
          headerRoots: property.json({
            validate: isStoryRoots,
            validationVersion: 1,
          }),
          lineNumbers: property.json({
            validate: isLineNumbersConfig,
            validationVersion: 1,
          }),
          margins: property.json({
            validate: isPageMargins,
            validationVersion: 1,
          }),
          orientation: property.enum(['landscape', 'portrait']),
          preset: property.enum(['a4', 'letter']),
        },
        void: 'block',
      },
    },
    formats: ({ defineFormats }) =>
      defineFormats({
        docx: { encode: () => null },
        html: {
          decode: ({ element, preserve }) => {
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
          encode: ({ content, node }) => ({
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
        },
        markdown: { tag: PAGE_CHROME_SECTION_BREAK_TYPE },
      }),
  }
);

/**
 * Word-style paragraph flow controls on every block. Renders neutral
 * `data-editor-*` attributes that pagination and print CSS read.
 */
export const BasePageFlowPlugin = definePlugin('pageFlow', {
  inject: {
    isBlock: true,
    nodeProps: {
      transformProps: ({ element }) => {
        const flow = normalizePageFlowProps(element);
        return {
          ...(flow.keepWithNext ? { [KEEP_WITH_NEXT_ATTR]: 'true' } : {}),
          ...(flow.keepLinesTogether
            ? { [KEEP_LINES_TOGETHER_ATTR]: 'true' }
            : {}),
          ...(flow.pageBreakBefore ? { [PAGE_BREAK_BEFORE_ATTR]: 'true' } : {}),
          ...(flow.widowControl === undefined
            ? {}
            : { [WIDOW_CONTROL_ATTR]: String(flow.widowControl) }),
        };
      },
    },
  },
  schema: {
    properties: {
      keepLinesTogether: schema.elementProperty(property.boolean(), {
        target: target.group('core:block-content'),
        typeChange: 'preserve-if-allowed',
      }),
      keepWithNext: schema.elementProperty(property.boolean(), {
        target: target.group('core:block-content'),
        typeChange: 'preserve-if-allowed',
      }),
      pageBreakBefore: schema.elementProperty(property.boolean(), {
        split: 'drop',
        target: target.group('core:block-content'),
        typeChange: 'preserve-if-allowed',
      }),
      widowControl: schema.elementProperty(property.boolean(), {
        target: target.group('core:block-content'),
        typeChange: 'preserve-if-allowed',
      }),
    },
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: [
        {
          decode: ({ props }) => (props.keepNext ? true : undefined),
          encode: ({ value }) => (value === true ? { keepNext: true } : null),
          property: 'keepWithNext',
        },
        {
          decode: ({ props }) => (props.keepLines ? true : undefined),
          encode: ({ value }) => (value === true ? { keepLines: true } : null),
          property: 'keepLinesTogether',
        },
        {
          decode: ({ props }) => (props.pageBreakBefore ? true : undefined),
          encode: ({ value }) =>
            value === true ? { pageBreakBefore: true } : null,
          property: 'pageBreakBefore',
        },
        {
          // Word turns widow control on by default; only the opt-out is a fact.
          decode: ({ props }) =>
            props.widowControl === false ? false : undefined,
          encode: ({ value }) =>
            typeof value === 'boolean' ? { widowControl: value } : null,
          property: 'widowControl',
        },
      ],
      html: {
        decode: ({ element, preserve }) => {
          const read = (attr: string) => {
            const value = element.getAttribute(attr);
            if (value !== 'true' && value !== 'false') return undefined;
            preserve(attr);
            return value === 'true';
          };
          const keepWithNext = read(KEEP_WITH_NEXT_ATTR);
          const keepLinesTogether = read(KEEP_LINES_TOGETHER_ATTR);
          const pageBreakBefore = read(PAGE_BREAK_BEFORE_ATTR);
          const widowControl = read(WIDOW_CONTROL_ATTR);
          return {
            ...(keepWithNext ? { keepWithNext } : {}),
            ...(keepLinesTogether ? { keepLinesTogether } : {}),
            ...(pageBreakBefore ? { pageBreakBefore } : {}),
            ...(widowControl === undefined ? {} : { widowControl }),
          };
        },
        encode: ({ values }) => {
          const flow = normalizePageFlowProps(values);
          const attributes = {
            ...(flow.keepWithNext ? { [KEEP_WITH_NEXT_ATTR]: 'true' } : {}),
            ...(flow.keepLinesTogether
              ? { [KEEP_LINES_TOGETHER_ATTR]: 'true' }
              : {}),
            ...(flow.pageBreakBefore
              ? { [PAGE_BREAK_BEFORE_ATTR]: 'true' }
              : {}),
            ...(flow.widowControl === undefined
              ? {}
              : { [WIDOW_CONTROL_ATTR]: String(flow.widowControl) }),
          };
          return Object.keys(attributes).length > 0 ? { attributes } : null;
        },
        match: [
          { attributes: { [KEEP_WITH_NEXT_ATTR]: true } },
          { attributes: { [KEEP_LINES_TOGETHER_ATTR]: true } },
          { attributes: { [PAGE_BREAK_BEFORE_ATTR]: true } },
          { attributes: { [WIDOW_CONTROL_ATTR]: true } },
        ],
      },
    }),
});

/**
 * Named bookmark (Word `CT_Bookmark`) on any block. Dropped on copy and split
 * so a duplicated block never claims an existing cross-reference target.
 */
export const BaseBookmarkPlugin = definePlugin('bookmark', {
  inject: {
    isBlock: true,
    nodeProps: {
      nodeKey: 'bookmark',
      transformProps: ({ element, nodeValue }) =>
        element &&
        !STRUCTURAL_TYPES.has(element.type) &&
        isValidBookmarkSlug(nodeValue)
          ? { 'data-bookmark': nodeValue, id: nodeValue }
          : {},
    },
  },
  render: { readsDocument: true },
  schema: {
    properties: {
      bookmark: schema.elementProperty(
        property.string({
          validate: isValidBookmarkSlug,
          validationVersion: 1,
        }),
        {
          copy: 'drop',
          split: 'drop',
          target: target.group('core:block-content'),
          typeChange: 'preserve-if-allowed',
        }
      ),
    },
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ props }) =>
          isValidBookmarkSlug(props.bookmark) ? props.bookmark : undefined,
        encode: ({ value }) =>
          isValidBookmarkSlug(value) ? { bookmark: value } : null,
      },
      html: {
        decode: ({ element, preserve }) => {
          const value = element.getAttribute(HTML_BOOKMARK_ATTR);
          if (!isValidBookmarkSlug(value)) return undefined;
          preserve(HTML_BOOKMARK_ATTR);
          return value;
        },
        encode: ({ value }) =>
          isValidBookmarkSlug(value)
            ? { attributes: { [HTML_BOOKMARK_ATTR]: value, id: value } }
            : null,
        match: [{ attributes: { [HTML_BOOKMARK_ATTR]: true } }],
      },
    }),
});

/**
 * Auto-numbered caption block (`Figure 3: ...`). Word export writes a native
 * `SEQ` field inside a bookmarked paragraph so Word renumbers and REF fields
 * resolve; import reverses it.
 */
export const BaseInlineCaptionPlugin = definePlugin(
  PAGE_CHROME_INLINE_CAPTION_TYPE,
  {
    render: { readsDocument: true },
    schema: {
      element: {
        ...schema.element.textBlock(),
        properties: {
          captionKind: property.enum(INLINE_CAPTION_KINDS, { required: true }),
        },
      },
    },
    formats: ({ defineFormats, schema: { type } }) =>
      defineFormats({
        docx: {
          decode: ({ decodeInlines, node }) => {
            const parsed = stripCaptionPrefix(node.children);
            if (!parsed) return undefined;
            const bookmark = node.props?.bookmark;
            const children = decodeInlines(parsed.rest);
            return {
              ...(isValidBookmarkSlug(bookmark) ? { bookmark } : {}),
              captionKind: parsed.kind,
              children: children.length > 0 ? children : [{ text: '' }],
              type,
            };
          },
          encode: ({ document, encodeInlines, node, path, root }) => {
            const kind = isInlineCaptionKind(node.captionKind)
              ? node.captionKind
              : 'figure';
            const number = getCaptionNumber(rootChildren(document, root), path);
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
        },
        html: {
          decode: ({ element, preserve }) => {
            const kind = element.getAttribute(HTML_CAPTION_ATTR);
            if (!isInlineCaptionKind(kind)) return undefined;
            preserve(HTML_CAPTION_ATTR);
            return { captionKind: kind };
          },
          encode: ({ content, node }) => ({
            attributes: { [HTML_CAPTION_ATTR]: node.captionKind },
            children: content,
            tag: 'p',
          }),
          match: [{ attributes: { [HTML_CAPTION_ATTR]: true }, tag: 'p' }],
          priority: 32,
        },
        markdown: { tag: PAGE_CHROME_INLINE_CAPTION_TYPE },
      }),
  }
);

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
export const BaseCrossRefPlugin = definePlugin(PAGE_CHROME_CROSS_REF_TYPE, {
  render: { readsDocument: true },
  schema: {
    element: {
      properties: {
        format: property.enum(CROSS_REF_FORMATS),
        label: property.string(),
        targetId: property.string({
          required: true,
          validate: isValidBookmarkSlug,
          validationVersion: 1,
        }),
      },
      void: 'markable-inline',
    },
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ node }) => {
          const parsed = parseCrossRefInstruction(node.instruction);
          if (!parsed) return undefined;
          return {
            children: [{ text: '' }],
            format: parsed.format,
            ...(node.text ? { label: node.text } : {}),
            targetId: parsed.targetId,
            type,
          };
        },
        encode: ({ document, node }): DocxInline => {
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
      },
      html: {
        decode: ({ element, preserve }) => {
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
        encode: ({ content, node }) => ({
          attributes: {
            [HTML_CROSS_REF_ATTR]: node.targetId,
            ...(node.format
              ? { [HTML_CROSS_REF_FORMAT_ATTR]: node.format }
              : {}),
            href: `#${node.targetId}`,
          },
          children: [content, { text: String(node.label ?? node.targetId) }],
          tag: 'a',
        }),
        match: [{ attributes: { [HTML_CROSS_REF_ATTR]: true }, tag: 'a' }],
        priority: 33,
      },
      markdown: { tag: PAGE_CHROME_CROSS_REF_TYPE },
      plainText: {
        encode: ({ node }) => node.label ?? node.targetId,
      },
    }),
});

/**
 * Auto-generated list of figures/tables. A single-kind list exports as a Word
 * `TOC \c "<Category>"` table of figures; an all-kinds list has no Word
 * equivalent and exports as linked paragraphs.
 */
export const BaseTableOfCaptionsPlugin = definePlugin(
  PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
  {
    render: { readsDocument: true },
    schema: {
      element: {
        properties: {
          captionKind: property.enum(TABLE_OF_CAPTIONS_KINDS),
          title: property.string(),
        },
        void: 'block',
      },
    },
    formats: ({ defineFormats, schema: { type } }) =>
      defineFormats({
        docx: {
          decode: ({ node }) => {
            if (!node.captionCategory) return undefined;
            const kind = parseCaptionSeqCategory(node.captionCategory);
            if (!kind) return undefined;
            return { captionKind: kind, children: [{ text: '' }], type };
          },
          encode: ({ document, node, report }): DocxBlock => {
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
        },
        html: {
          decode: ({ element, preserve }) => {
            const kind = pickEnum(
              TABLE_OF_CAPTIONS_KINDS,
              element.getAttribute(HTML_TABLE_OF_CAPTIONS_ATTR)
            );
            if (!kind) return undefined;
            preserve(HTML_TABLE_OF_CAPTIONS_ATTR);
            return { captionKind: kind, children: [{ text: '' }] };
          },
          encode: ({ content, node }) => ({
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
        },
        markdown: { tag: PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE },
      }),
  }
);

export const BasePageChromeKit = [
  BaseSectionBreakPlugin,
  BasePageFlowPlugin,
  BaseBookmarkPlugin,
  BaseInlineCaptionPlugin,
  BaseCrossRefPlugin,
  BaseTableOfCaptionsPlugin,
];

const hasSectionBreak = (nodes: readonly PageChromeNodeLike[]) =>
  nodes.some((node) => node.type === PAGE_CHROME_SECTION_BREAK_TYPE);

/**
 * Run `mutate` and re-derive `layout.page.sections` from the `sectionBreak`
 * blocks in the same transaction. Sections imported from Word survive while
 * the document has no section breaks; removing the last break clears them.
 */
export function applySectionBreakLayout(
  editor: Editor,
  options: Readonly<{
    fallbackPage?: PageSettings;
    mutate?: (tx: EditorUpdateTransaction) => void;
  }> = {}
) {
  editor.update((tx) => {
    const hadBreaks = hasSectionBreak(tx.value().children);
    options.mutate?.(tx);
    const { children } = tx.value();
    const current =
      tx.getField(paginationPageField) ??
      options.fallbackPage ??
      DEFAULT_PAGE_CHROME_SETTINGS;
    const { sections: _sections, ...withoutSections } = current;
    const base =
      hadBreaks && !hasSectionBreak(children) ? withoutSections : current;
    tx.setField(
      paginationPageField,
      pageSettingsCodec.decode(projectPageSettingsFromNodes(children, base))
    );
  });
}

/**
 * Word's "Update all fields": give every caption a stable bookmark, cache each
 * cross-reference label, and re-derive page sections.
 */
export function refreshPageChrome(editor: Editor, fallbackPage?: PageSettings) {
  applySectionBreakLayout(editor, {
    fallbackPage,
    mutate: (tx) => {
      const { children } = tx.value();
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
      const walk = (list: readonly PageChromeNodeLike[], base: Path) => {
        list.forEach((node, offset) => {
          const at = [...base, offset];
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
              tx.nodes.set({ bookmark: slug }, { at });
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
            if (node.label !== label) tx.nodes.set({ label }, { at });
          }
          if (Array.isArray(node.children)) walk(node.children, at);
        });
      };
      walk(children, []);
    },
  });
}

/** Insert a `sectionBreak` after the selected top-level block. */
export function insertSectionBreak(
  editor: Editor,
  props: SectionBreakProps = {},
  fallbackPage?: PageSettings
) {
  applySectionBreakLayout(editor, {
    fallbackPage,
    mutate: (tx) => {
      const selection = tx.selection();
      const at = selection
        ? [(selection.anchor.path[0] ?? 0) + 1]
        : [tx.value().children.length];
      tx.nodes.insert(
        {
          breakType: 'nextPage',
          ...props,
          children: [{ text: '' }],
          type: PAGE_CHROME_SECTION_BREAK_TYPE,
        },
        { at }
      );
    },
  });
}

/** Patch a `sectionBreak` and re-derive page sections in one transaction. */
export function updateSectionBreak(
  editor: Editor,
  at: Path,
  patch: SectionBreakProps,
  fallbackPage?: PageSettings
) {
  applySectionBreakLayout(editor, {
    fallbackPage,
    mutate: (tx) => tx.nodes.set(patch, { at }),
  });
}
