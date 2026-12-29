import {
  docxLossyContent,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type {
  DocxBorder,
  DocxImportBlockProps,
  DocxRunMarks,
  DocxTableCell,
} from '../../internal/docxMappingTypes.internal';
import type { DocxListItem } from '../../internal/numbering';
import type {
  DocxContentTypeIndex,
  PartImageRelationship,
} from '../../internal/packageParts';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type {
  ParsedBorderEdge,
  ParsedCellBorders,
  ParsedTableBorders,
} from '../../internal/tableBorders';
import type { DocxDiagnostic, DocxImportLimits } from '../../internal/types';
import { readWordColor } from '../../internal/wordProperties';
import {
  isMathNamespace,
  isWordElement,
  revisionMode,
  type RevisionWrapperKind,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
  xmlGetAttribute,
} from '../../internal/xmlTree';
import { readBlockContainer } from './readWordBlocks.internal';
import type { WordDroppedFeature, WordStyleIndex } from './wordStyles';

export const MC_NS =
  'http://schemas.openxmlformats.org/markup-compatibility/2006';
export const VML_NS = 'urn:schemas-microsoft-com:vml';
export const OFFICE_VML_NS = 'urn:schemas-microsoft-com:office:office';
export const DRAWING_NS_SET = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/main',
  'http://purl.oclc.org/ooxml/drawingml/main',
]);
export const PIC_NS_SET = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/picture',
  'http://purl.oclc.org/ooxml/drawingml/picture',
]);
export const WP_NS_SET = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing',
]);
const WORD2010_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
const SHAPE_NS =
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const FILLS = new Set(['blipFill', 'gradFill', 'pattFill', 'solidFill']);
const CELL_EDGES = ['top', 'bottom', 'left', 'right'] as const;
const TABLE_EDGES = [...CELL_EDGES, 'insideH', 'insideV'] as const;

export type DocxImportBlobOffload = {
  inlineThresholdBytes: number;
  inlineTotalBytes: number;
  maxInlineTotalBytes: number;
  nonce: string;
  offloadedParts: Map<
    string,
    Readonly<{ bytes: Uint8Array; mimeType: string; placeholder: string }>
  >;
};

export type DocxImportImageBudget = {
  blobOffload?: DocxImportBlobOffload;
  chargedParts: Set<string>;
  dataUrls: Map<string, string>;
  totalBytes: number;
};

export const createDocxImportImageBudget = (
  blobOffload?: DocxImportBlobOffload
): DocxImportImageBudget => ({
  ...(blobOffload ? { blobOffload } : {}),
  chargedParts: new Set(),
  dataUrls: new Map(),
  totalBytes: 0,
});

export type ActiveWordRevision = Readonly<{
  id: string;
  mode: 'delete' | 'insert';
}>;

export type CollectedWordRevision = Readonly<{
  authorId: string;
  createdAt: number;
  id: string;
  kind:
    | 'del'
    | 'ins'
    | 'moveFrom'
    | 'moveTo'
    | 'pPrChange'
    | 'rPrChange'
    | 'tblGridChange'
    | 'tblPrChange'
    | 'tcPrChange'
    | 'trPrChange';
  moveName?: string;
}>;

export type WordInlineNode =
  | Readonly<{
      formatRevision?: Readonly<{ id: string; previousMarks: DocxRunMarks }>;
      kind: 'text';
      marks: DocxRunMarks;
      revisions: readonly ActiveWordRevision[];
      text: string;
    }>
  | Readonly<{
      children: readonly WordInlineNode[];
      kind: 'link';
      revisions: readonly ActiveWordRevision[];
      url: string;
    }>
  | Readonly<{
      kind: 'inlineEquation';
      latex: string;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      kind: 'footnoteReference';
      ref: string;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      checked: boolean;
      kind: 'checkbox';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      instruction: string;
      inventoryStarts?: readonly number[];
      kind: 'wordField';
      revisions: readonly ActiveWordRevision[];
      text: string;
    }>
  | Readonly<{
      kind: 'mention';
      label?: string;
      ref: string;
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{ kind: 'pageBreak'; revisions: readonly ActiveWordRevision[] }>
  | Readonly<{
      id: string;
      kind: 'commentEnd' | 'commentRef' | 'commentStart';
      revisions: readonly ActiveWordRevision[];
    }>
  | Readonly<{
      alt?: string;
      heightPx?: number;
      kind: 'inlineImageBlock';
      revisions: readonly ActiveWordRevision[];
      url: string;
      widthPx?: number;
    }>;

export type WordCellPropertyRevision = Readonly<{
  id: string;
  previousBackgroundColor?: string;
  previousBorders?: DocxTableCell['borders'];
  previousVerticalAlign?: 'bottom' | 'center' | 'top';
}>;
export type WordRowPropertyRevision = Readonly<{
  id: string;
  previousMinHeightPx?: number;
}>;
export type WordTablePropertyRevision = Readonly<{
  hasColumnWidthsChange?: boolean;
  hasMarginLeftChange?: boolean;
  id: string;
  previousColumnWidthsPx?: readonly number[];
  previousMarginLeftPx?: number;
}>;
export type WordTableCell = Readonly<{
  backgroundColor?: string;
  borders?: DocxTableCell['borders'];
  children: readonly WordBlockNode[];
  colSpan?: number;
  header?: boolean;
  propertyRevision?: WordCellPropertyRevision;
  revision?: ActiveWordRevision;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
}>;
type WordTableRow = Readonly<{
  cantSplit?: boolean;
  cells: readonly WordTableCell[];
  header?: boolean;
  minHeightPx?: number;
  propertyRevision?: WordRowPropertyRevision;
  revision?: ActiveWordRevision;
}>;
type WordBlockFormatRevision = Readonly<{
  id: string;
  previousKind: 'heading' | 'paragraph';
  previousLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  previousProps?: DocxImportBlockProps;
}>;
type BlockBase = Readonly<{
  bindingIds?: readonly string[];
  revisions: readonly ActiveWordRevision[];
}>;
type CommentedBlock = BlockBase &
  Readonly<{
    commentEnds?: readonly string[];
    commentStarts?: readonly string[];
  }>;

export type WordBlockNode =
  | (BlockBase &
      Readonly<{
        children: readonly WordInlineNode[];
        formatRevision?: WordBlockFormatRevision;
        kind: 'paragraph';
        paragraphBreak?: Readonly<{
          mode: 'delete' | 'insert';
          revision: ActiveWordRevision;
        }>;
        props?: DocxImportBlockProps;
      }>)
  | (BlockBase &
      Readonly<{
        children: readonly WordInlineNode[];
        formatRevision?: WordBlockFormatRevision;
        kind: 'heading';
        level: 1 | 2 | 3 | 4 | 5 | 6;
        paragraphBreak?: Readonly<{
          mode: 'delete' | 'insert';
          revision: ActiveWordRevision;
        }>;
        props?: DocxImportBlockProps;
      }>)
  | (BlockBase &
      Readonly<{
        children: readonly WordBlockNode[];
        kind: 'blockquote';
        props?: DocxImportBlockProps;
      }>)
  | (CommentedBlock & Readonly<{ kind: 'horizontalRule' | 'pageBreak' }>)
  | (BlockBase &
      Readonly<{
        columnWidthsPx?: readonly number[];
        kind: 'table';
        marginLeftPx?: number;
        propertyRevision?: WordTablePropertyRevision;
        rows: readonly WordTableRow[];
      }>)
  | (CommentedBlock &
      Readonly<{
        kind: 'blockEquation';
        latex: string;
        props?: DocxImportBlockProps;
      }>)
  | (BlockBase &
      Readonly<{
        captionCategory?: string;
        children: readonly WordBlockNode[];
        kind: 'toc';
      }>)
  | (CommentedBlock &
      Readonly<{
        alt?: string;
        heightPx?: number;
        kind: 'blockImage';
        props?: DocxImportBlockProps;
        url: string;
        widthPx?: number;
      }>)
  | (BlockBase &
      Readonly<{
        children: readonly WordInlineNode[];
        kind: 'codeBlock';
        props?: DocxImportBlockProps;
      }>);

export type ReadWordStoryOptions = Readonly<{
  allowImages?: boolean;
  bindingBookmarks?: ReadonlyMap<string, string>;
  contentTypes?: DocxContentTypeIndex;
  entries?: ReadonlyMap<string, Uint8Array>;
  footnoteIds?: ReadonlySet<string>;
  hyperlinks: ReadonlyMap<string, string>;
  imageBudget?: DocxImportImageBudget;
  images?: ReadonlyMap<string, PartImageRelationship>;
  limits: DocxImportLimits;
  numbering: ReadonlyMap<XmlElement, DocxListItem>;
  part: string;
  preserveMentions?: boolean;
  preservePageBreaks?: boolean;
  preserveTableStyles?: boolean;
  preserveToc?: boolean;
  preserveWordFields?: boolean;
  resolveListItem?: (
    properties: XmlElement | undefined
  ) => DocxListItem | undefined;
  revisionBudget?: { count: number; limitHit: boolean };
  rootDocument?: XmlElement;
  styles: WordStyleIndex;
  suppressMissingEndnoteRefDiagnostic?: boolean;
  suppressMissingFootnoteRefDiagnostic?: boolean;
}>;

export type ReadWordStoryResult = Readonly<{
  blocks: readonly WordBlockNode[];
  bodySpans: readonly DocxRawBodySpan[];
  consumedInventoryStarts: ReadonlySet<number>;
  diagnostics: readonly DocxDiagnostic[];
  droppedProperties: ReadonlyMap<WordDroppedFeature, number>;
  referencedComments: ReadonlySet<string>;
  referencedFootnotes: ReadonlySet<string>;
  revisions: readonly CollectedWordRevision[];
}>;

export interface ReadWordStoryContext {
  activeBookmarks: Map<string, string>;
  activeMoveFromRanges: Map<string, string>;
  activeMoveToRanges: Map<string, string>;
  activeRevisions: ActiveWordRevision[];
  readonly allowImages: boolean;
  readonly bindingBookmarks: ReadonlyMap<string, string> | undefined;
  blockBindingsStack: Array<Set<string>>;
  consumedInventoryStarts: Set<number>;
  readonly container: XmlElement;
  readonly contentTypes: DocxContentTypeIndex | undefined;
  currentCellBackgroundHex: string | undefined;
  diagnostics: DocxDiagnostic[];
  droppedProperties: Map<WordDroppedFeature, number>;
  readonly entries: ReadonlyMap<string, Uint8Array> | undefined;
  readonly footnoteIds: ReadonlySet<string> | undefined;
  readonly hyperlinks: ReadonlyMap<string, string>;
  readonly imageBudget: DocxImportImageBudget;
  readonly images: ReadonlyMap<string, PartImageRelationship> | undefined;
  inFormatChangeDeletePass: number;
  inTableCellDepth: number;
  readonly limits: DocxImportLimits;
  readonly numbering: ReadonlyMap<XmlElement, DocxListItem>;
  readonly part: string;
  readonly preserveMentions: boolean;
  readonly preservePageBreaks: boolean;
  readonly preserveTableStyles: boolean;
  readonly preserveToc: boolean;
  readonly preserveWordFields: boolean;
  referencedComments: Set<string>;
  referencedFootnotes: Set<string>;
  reportedLostBreakRevIds: Set<string>;
  readonly resolveListItem:
    | ((p: XmlElement | undefined) => DocxListItem | undefined)
    | undefined;
  readonly revisionBudget: { count: number; limitHit: boolean };
  revisionsById: Map<string, CollectedWordRevision>;
  rootBodySpans: readonly DocxRawBodySpan[];
  sawDroppedSymbol: boolean;
  sawEquationSimplified: boolean;
  sawHiddenText: boolean;
  sawImage: boolean;
  sawLinkedImage: boolean;
  sawNameValPrefix: boolean;
  sawUnresolvedEndnote: boolean;
  sawUnresolvedFootnote: boolean;
  sawUnsupportedDrawing: boolean;
  readonly styles: WordStyleIndex;
  readonly suppressMissingEndnoteRefDiagnostic: boolean;
  readonly suppressMissingFootnoteRefDiagnostic: boolean;
  suppressTocCachedPropertyDrops: number;
}

export const isMathEl = (el: XmlElement, local?: string) =>
  isMathNamespace(el.uri) && (local === undefined || el.local === local);

export const normalizeSemanticAlign = (align: string | undefined) =>
  align === 'right' || align === 'end'
    ? 'right'
    : align === 'center' || align === 'justify'
      ? align
      : '';

const sameBorder = (
  a: ParsedBorderEdge | undefined,
  b: ParsedBorderEdge | undefined
) =>
  a?.isNativeSingle === b?.isNativeSingle &&
  a?.border.style === b?.border.style &&
  a?.border.sizePt === b?.border.sizePt &&
  a?.border.color === b?.border.color;

const isThinSingle = (e: ParsedBorderEdge | undefined) =>
  Boolean(
    e?.isNativeSingle &&
    e.border.style === 'single' &&
    e.border.sizePt &&
    e.border.sizePt > 0 &&
    e.border.sizePt <= 0.75
  );

export const isUniformDefaultTableBorders = (
  b: ParsedTableBorders | undefined
) =>
  Boolean(
    b &&
    isThinSingle(b.top) &&
    TABLE_EDGES.every((e) => sameBorder(b.top, b[e]))
  );

export const isUniformDefaultCellBorders = (
  cells: ReadonlyArray<{ borders?: ParsedCellBorders }>
) => {
  const firstTop = cells[0]?.borders?.top;
  return Boolean(
    isThinSingle(firstTop) &&
    cells.every(
      ({ borders }) =>
        borders && CELL_EDGES.every((e) => sameBorder(firstTop, borders[e]))
    )
  );
};

export const toDocxCellBorders = (
  b: ParsedCellBorders | undefined
): DocxTableCell['borders'] | undefined => {
  if (!b) return undefined;
  const out: {
    bottom?: DocxBorder;
    left?: DocxBorder;
    right?: DocxBorder;
    top?: DocxBorder;
  } = {};
  for (const e of CELL_EDGES) if (b[e]) out[e] = b[e].border;
  return out;
};

const isVisBorder = (edge: XmlElement | undefined) => {
  if (!edge) return false;
  const v = wordAttr(edge, 'val')?.toLowerCase();
  if (v === undefined || v === 'none' || v === 'nil') return false;
  const sz = wordAttr(edge, 'sz');
  return sz === undefined || Number(sz) > 0;
};

export const hasParagraphBottomRule = (pPr: XmlElement | undefined) => {
  const pBdr = wordChild(pPr, 'pBdr');
  return (
    isVisBorder(wordChild(pBdr, 'bottom')) &&
    !(['top', 'left', 'right'] as const).every((e) =>
      isVisBorder(wordChild(pBdr, e))
    )
  );
};

export const isFilledVmlShape = (el: XmlElement) => {
  if (el.uri !== VML_NS) return false;
  const filled = xmlGetAttribute(el, 'filled')?.toLowerCase();
  if (filled === 'f' || filled === 'false') return false;
  const fc = xmlGetAttribute(el, 'fillcolor')?.trim().toLowerCase();
  if (fc && fc !== 'none' && fc !== 'transparent') return true;
  return xmlChildElements(el).some(
    (c) =>
      c.uri === VML_NS &&
      c.local === 'fill' &&
      xmlGetAttribute(c, 'on')?.toLowerCase() !== 'f' &&
      xmlGetAttribute(c, 'on')?.toLowerCase() !== 'false'
  );
};

export const isFilledDrawingShape = (el: XmlElement) => {
  if (el.uri !== SHAPE_NS || el.local !== 'wsp') return false;
  const spPr = xmlChildElements(el).find((c) => c.local === 'spPr');
  return Boolean(
    spPr &&
    xmlChildElements(spPr).some(
      (c) => DRAWING_NS_SET.has(c.uri) && FILLS.has(c.local)
    )
  );
};

export const findCheckboxInSdtPr = (
  sdtPr: XmlElement | undefined
): boolean | undefined => {
  const cb =
    sdtPr &&
    xmlChildElements(sdtPr).find(
      (c) => c.uri === WORD2010_NS && c.local === 'checkbox'
    );
  if (!cb) return undefined;
  const checkedEl = xmlChildElements(cb).find(
    (c) => c.uri === WORD2010_NS && c.local === 'checked'
  );
  const val =
    xmlGetAttribute(checkedEl, 'val', WORD2010_NS) ??
    xmlGetAttribute(checkedEl, 'val');
  return val === '1' || val?.toLowerCase() === 'true';
};

export const parseHyperlinkFieldInstruction = (
  instr: string
): string | undefined => {
  const trimmed = instr.trim();
  if (!/^HYPERLINK\b/i.test(trimmed)) return undefined;
  const rest = trimmed.slice(9).trim();
  const tm = /^(?:"([^"]+)"|(\S+))/.exec(rest);
  let target = tm?.[1] ?? tm?.[2] ?? '';
  if (target.startsWith('\\')) target = '';
  const am = /\\l\s+(?:"([^"]+)"|(\S+))/i.exec(rest);
  const anchor = am?.[1] ?? am?.[2];
  return target && anchor
    ? `${target}#${anchor}`
    : target || (anchor ? `#${anchor}` : undefined);
};

export const collectWordInlinePlainText = (
  inlines: readonly WordInlineNode[]
): string => {
  let out = '';
  for (const item of inlines) {
    if (item.kind === 'text' || item.kind === 'wordField') out += item.text;
    else if (item.kind === 'link') {
      out += collectWordInlinePlainText(item.children);
    } else if (item.kind === 'mention') out += `@${item.label ?? item.ref}`;
  }
  return out;
};

export const sameRevisions = (
  a: readonly ActiveWordRevision[],
  b: readonly ActiveWordRevision[]
) =>
  a.length === b.length &&
  a.every((x, i) => x.id === b[i]?.id && x.mode === b[i]?.mode);

export const recordConsumedElement = (
  ctx: ReadWordStoryContext,
  el: XmlElement
) => {
  if (el.startCodeUnit !== undefined) {
    ctx.consumedInventoryStarts.add(el.startCodeUnit);
  }
};

export const dropProperty = (
  ctx: ReadWordStoryContext,
  feature: WordDroppedFeature,
  count = 1
) => {
  if (ctx.suppressTocCachedPropertyDrops > 0) return;
  ctx.droppedProperties.set(
    feature,
    (ctx.droppedProperties.get(feature) ?? 0) + count
  );
};

export const currentRevisions = (
  ctx: ReadWordStoryContext
): readonly ActiveWordRevision[] =>
  ctx.activeRevisions.length > 0 ? [...ctx.activeRevisions] : [];

export const registerRevision = (
  ctx: ReadWordStoryContext,
  el: XmlElement,
  kind: CollectedWordRevision['kind']
): string | null => {
  const id = wordAttr(el, 'id')?.trim() || `auto-${ctx.revisionsById.size + 1}`;
  if (ctx.revisionsById.has(id)) return id;
  if (ctx.revisionBudget.count >= ctx.limits.maxRevisions) {
    if (!ctx.revisionBudget.limitHit) {
      ctx.revisionBudget.limitHit = true;
      ctx.diagnostics.push(
        Object.freeze({
          actual: ctx.revisionBudget.count + 1,
          code: 'limit-exceeded' as const,
          limit: 'maxRevisions' as const,
          maximum: ctx.limits.maxRevisions,
          message: 'DOCX exceeds maxRevisions.',
          severity: 'error' as const,
        })
      );
    }
    return null;
  }
  ctx.revisionBudget.count += 1;
  const rawAuthor = wordAttr(el, 'author')?.trim();
  if (!rawAuthor) {
    ctx.diagnostics.push(
      docxLossyContent({
        feature: 'tracked-revision',
        message: `Word revision ${id} is missing an author.`,
        part: ctx.part,
      })
    );
  }
  const rawDate =
    xmlGetAttribute(
      el,
      'dateUtc',
      'http://schemas.microsoft.com/office/word/2023/wordml/word16du'
    ) ?? wordAttr(el, 'date');
  const parsedDate = rawDate ? Date.parse(rawDate) : Number.NaN;
  if (rawDate !== undefined && Number.isNaN(parsedDate)) {
    ctx.diagnostics.push(
      docxLossyContent({
        feature: 'tracked-revision',
        message: `Word revision ${id} has an invalid date.`,
        part: ctx.part,
      })
    );
  }
  const moveName =
    kind === 'moveFrom'
      ? [...ctx.activeMoveFromRanges.values()].at(-1)
      : kind === 'moveTo'
        ? [...ctx.activeMoveToRanges.values()].at(-1)
        : undefined;
  ctx.revisionsById.set(id, {
    authorId: rawAuthor || 'Unknown',
    createdAt: Number.isNaN(parsedDate) ? 0 : parsedDate,
    id,
    kind,
    ...(moveName ? { moveName } : {}),
  });
  return id;
};

export const registerRevisionWrapper = (
  ctx: ReadWordStoryContext,
  el: XmlElement,
  kind: RevisionWrapperKind
): ActiveWordRevision | null => {
  const revId = registerRevision(ctx, el, kind);
  return revId ? { id: revId, mode: revisionMode(kind) } : null;
};

export const handleMoveRangeElement = (
  ctx: ReadWordStoryContext,
  el: XmlElement
): boolean => {
  if (!isWordElement(el)) return false;
  const isFrom =
    el.local === 'moveFromRangeStart' || el.local === 'moveFromRangeEnd';
  const isTo = el.local === 'moveToRangeStart' || el.local === 'moveToRangeEnd';
  if (!isFrom && !isTo) return false;
  const ranges = isFrom ? ctx.activeMoveFromRanges : ctx.activeMoveToRanges;
  const id = wordAttr(el, 'id');
  if (id) {
    if (el.local.endsWith('Start')) {
      const name = wordAttr(el, 'name');
      if (name) ranges.set(id, name);
    } else ranges.delete(id);
  }
  return true;
};

export const handleBookmarkElement = (
  ctx: ReadWordStoryContext,
  el: XmlElement
) => {
  if (!ctx.bindingBookmarks?.size) return;
  const id = wordAttr(el, 'id');
  if (!id) return;
  if (isWordElement(el, 'bookmarkStart')) {
    const name = wordAttr(el, 'name');
    const bindingId = name ? ctx.bindingBookmarks.get(name) : undefined;
    if (bindingId) {
      ctx.activeBookmarks.set(id, bindingId);
      for (const target of ctx.blockBindingsStack) target.add(bindingId);
    }
  } else if (isWordElement(el, 'bookmarkEnd')) ctx.activeBookmarks.delete(id);
};

export const pushHyperlinkInlines = (
  ctx: ReadWordStoryContext,
  target: WordInlineNode[],
  linkChildren: WordInlineNode[],
  url: string
) => {
  const revisions = currentRevisions(ctx);
  if (!linkChildren.some((i) => i.kind === 'inlineImageBlock')) {
    target.push({ children: linkChildren, kind: 'link', revisions, url });
    return;
  }
  let pending: WordInlineNode[] = [];
  const flush = () => {
    if (!pending.length) return;
    target.push({ children: pending, kind: 'link', revisions, url });
    pending = [];
  };
  for (const item of linkChildren) {
    if (item.kind === 'inlineImageBlock') {
      flush();
      target.push(item);
    } else pending.push(item);
  }
  flush();
};

const STORY_UNSUPPORTED_FLAGS: ReadonlyArray<
  readonly [
    keyof ReadWordStoryContext,
    'dropped' | 'replaced' | 'unwrapped',
    string,
    string,
  ]
> = [
  ['sawHiddenText', 'dropped', 'hidden-text', 'DOCX hidden text was omitted.'],
  [
    'sawDroppedSymbol',
    'dropped',
    'symbol',
    'DOCX symbol glyph could not be mapped to Unicode text.',
  ],
  [
    'sawUnsupportedDrawing',
    'dropped',
    'drawing',
    'DOCX contains a drawing, chart, or shape that was omitted.',
  ],
  [
    'sawLinkedImage',
    'unwrapped',
    'link',
    'A hyperlink wrapping an imported DOCX image was dropped.',
  ],
  [
    'sawEquationSimplified',
    'replaced',
    'equation',
    'An equation used Word math that imports as its text only.',
  ],
  [
    'sawUnresolvedEndnote',
    'dropped',
    'endnote',
    'DOCX contains an unresolved endnote reference that was omitted.',
  ],
  [
    'sawUnresolvedFootnote',
    'dropped',
    'footnote',
    'DOCX contains an unresolved footnote reference that was omitted.',
  ],
  [
    'sawNameValPrefix',
    'unwrapped',
    'style-name',
    'A Word style name used a conflicting namespace prefix and imported as plain text.',
  ],
];

export const readWordStory = (
  container: XmlElement,
  options: ReadWordStoryOptions
): ReadWordStoryResult => {
  const ctx: ReadWordStoryContext = {
    activeBookmarks: new Map(),
    activeMoveFromRanges: new Map(),
    activeMoveToRanges: new Map(),
    activeRevisions: [],
    allowImages: options.allowImages ?? false,
    bindingBookmarks: options.bindingBookmarks,
    blockBindingsStack: [],
    consumedInventoryStarts: new Set(),
    container,
    contentTypes: options.contentTypes,
    currentCellBackgroundHex: undefined,
    diagnostics: [],
    droppedProperties: new Map(),
    entries: options.entries,
    footnoteIds: options.footnoteIds,
    hyperlinks: options.hyperlinks,
    imageBudget: options.imageBudget ?? createDocxImportImageBudget(),
    images: options.images,
    inFormatChangeDeletePass: 0,
    inTableCellDepth: 0,
    limits: options.limits,
    numbering: options.numbering,
    part: options.part,
    preserveMentions: options.preserveMentions ?? false,
    preservePageBreaks: options.preservePageBreaks ?? false,
    preserveTableStyles: options.preserveTableStyles ?? false,
    preserveToc: options.preserveToc ?? false,
    preserveWordFields: options.preserveWordFields ?? false,
    referencedComments: new Set(),
    referencedFootnotes: new Set(),
    reportedLostBreakRevIds: new Set(),
    resolveListItem: options.resolveListItem,
    revisionBudget: options.revisionBudget ?? { count: 0, limitHit: false },
    revisionsById: new Map(),
    rootBodySpans: Object.freeze([]),
    sawDroppedSymbol: false,
    sawEquationSimplified: false,
    sawHiddenText: false,
    sawImage: false,
    sawLinkedImage: false,
    sawNameValPrefix: false,
    sawUnresolvedEndnote: false,
    sawUnresolvedFootnote: false,
    sawUnsupportedDrawing: false,
    styles: options.styles,
    suppressMissingEndnoteRefDiagnostic:
      options.suppressMissingEndnoteRefDiagnostic ?? false,
    suppressMissingFootnoteRefDiagnostic:
      options.suppressMissingFootnoteRefDiagnostic ?? false,
    suppressTocCachedPropertyDrops: 0,
  };

  if (options.rootDocument && isWordElement(options.rootDocument, 'document')) {
    for (const c of xmlChildElements(options.rootDocument)) {
      if (
        isWordElement(c, 'background') &&
        (readWordColor(c, 'color').kind !== 'unset' ||
          xmlChildElements(c).length > 0)
      ) {
        dropProperty(ctx, 'background-color');
      }
    }
  }

  const blocks = readBlockContainer(ctx, container);
  if (ctx.sawImage) {
    ctx.diagnostics.push(
      docxResourceOmitted({
        feature: 'image',
        impact: 'lossy',
        message: 'One or more DOCX embedded images could not be imported.',
        part: ctx.part,
      })
    );
  }
  for (const [flag, action, feature, message] of STORY_UNSUPPORTED_FLAGS) {
    if (ctx[flag]) {
      ctx.diagnostics.push(
        docxUnsupportedContent({
          action,
          feature,
          impact: 'lossy',
          message,
          part: ctx.part,
        })
      );
    }
  }

  return Object.freeze({
    blocks,
    bodySpans: ctx.rootBodySpans,
    consumedInventoryStarts: ctx.consumedInventoryStarts,
    diagnostics: ctx.diagnostics,
    droppedProperties: ctx.droppedProperties,
    referencedComments: ctx.referencedComments,
    referencedFootnotes: ctx.referencedFootnotes,
    revisions: Object.freeze([...ctx.revisionsById.values()]),
  });
};
