import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Point,
  type Range,
} from '../../core';
import {
  type DocxExportCommentSpan,
  escapeXml,
  exportDocxXml,
  projectDocxDocument,
  remapDocxRangeForProposed,
  sanitizeDocxNavigationUrl,
} from '../runtime';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxCommentReaction,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxPageLineNumbersConfig,
  DocxPageWatermarkConfig,
  DocxSource,
  DocxWarningDiagnostic,
} from '../types';
import { createZipArchive } from '../zip';

export type {
  DocxComment,
  DocxCommentAuthor,
  DocxCommentReaction,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxSource,
  DocxWarningDiagnostic,
};

/** Optional content-addressed blob reader resolving `blob:<sha256>` images during export. */
export type DocxBlobSource = Readonly<{
  read(
    uri: string,
    options?: Readonly<{ signal?: AbortSignal }>
  ): Promise<Uint8Array | null>;
}>;

/** Page margins in twips or CSS unit strings (`px`, `pt`, `in`, `cm`, `mm`). */
export type Margins = {
  bottom?: number | string;
  footer?: number | string;
  gutter?: number | string;
  header?: number | string;
  left?: number | string;
  right?: number | string;
  top?: number | string;
};

/** Page width and height in twips or CSS unit strings (`px`, `pt`, `in`, `cm`, `mm`). */
export type PageSize = {
  height?: number | string;
  width?: number | string;
};

/** Character-level visual styling for Word runs in `DocxExportStyles`. */
export type DocxRunStyle = Readonly<{
  backgroundColor?: string;
  bold?: boolean;
  color?: string;
  fontFamily?: string;
  fontSizePt?: number;
  italic?: boolean;
  underline?: boolean;
}>;

/** Paragraph-level visual styling for Word paragraphs in `DocxExportStyles`. */
export type DocxParagraphStyle = Readonly<{
  align?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
  lineHeight?: number;
  marginBottomPt?: number;
  marginRightPt?: number;
  marginTopPt?: number;
  run?: DocxRunStyle;
  textIndentPt?: number;
}>;

/** Per-variant visual styling for callout blocks in `DocxExportStyles`. */
export type DocxCalloutVariantStyle = Readonly<{
  backgroundColor?: string;
  borderColor?: string;
}>;

/** Optional visual style preset passed to `exportDocx`. */
export type DocxExportStyles = Readonly<{
  blockquote?: DocxParagraphStyle &
    Readonly<{
      borderColor?: string;
    }>;
  body?: DocxParagraphStyle;
  callout?: Readonly<{
    backgroundColor?: string;
    iconFontFamily?: string;
    iconFontSizePt?: number;
    variants?: Readonly<Record<string, DocxCalloutVariantStyle>>;
  }>;
  code?: DocxRunStyle;
  codeBlock?: DocxParagraphStyle &
    Readonly<{
      backgroundColor?: string;
      syntax?: Readonly<Record<string, DocxRunStyle>>;
    }>;
  fontFamily?: string;
  fontSizePt?: number;
  headings?: Readonly<
    Partial<Record<1 | 2 | 3 | 4 | 5 | 6, DocxParagraphStyle>>
  >;
  highlight?: Readonly<{
    backgroundColor?: string;
  }>;
  hr?: Readonly<{
    borderColor?: string;
    marginBottomPt?: number;
    marginTopPt?: number;
  }>;
  keyboard?: DocxRunStyle;
  link?: DocxRunStyle;
  placeholder?: DocxRunStyle &
    Readonly<{
      equation?: DocxRunStyle;
      toc?: DocxRunStyle;
    }>;
  script?: Readonly<{
    fontSizePt?: number;
  }>;
  table?: Readonly<{
    borderColor?: string;
    cell?: DocxParagraphStyle;
    cellPaddingPt?: number;
    header?: DocxRunStyle &
      Readonly<{
        backgroundColor?: string;
      }>;
  }>;
  taskChecked?: DocxParagraphStyle;
}>;

/** Options for converting one captured editor document to DOCX. */
export type DocxExportOptions = Readonly<{
  allowRemoteImages?: boolean;
  blobs?: DocxBlobSource;
  comments?: readonly DocxComment[];
  fontFamily?: string;
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
  includeInk?: boolean;
  lineNumbers?: DocxPageLineNumbersConfig;
  lossPolicy?: 'allow' | 'reject';
  margins?: Margins;
  orientation?: 'landscape' | 'portrait';
  pageNumber?: boolean;
  pageSize?: PageSize;
  projection: 'accepted' | 'proposed' | 'review';
  signal?: AbortSignal;
  source?: DocxSource | null;
  styles?: DocxExportStyles;
  title?: string;
  watermark?: DocxPageWatermarkConfig;
}>;

/** Options for detached `exportDocx(document, options)` without a live editor. */
export type DocxDocumentExportOptions = DocxExportOptions &
  Readonly<{
    plugins: readonly unknown[];
    schema?: unknown;
  }>;

type DocxFallbackPageMargins =
  | number
  | Readonly<{
      bottom: number;
      left: number;
      right: number;
      top: number;
    }>;

type DocxFallbackPageColumns = Readonly<{
  count: number;
  fill?: 'auto' | 'balance';
  separator?: boolean;
  spacePx?: number;
}>;

type DocxFallbackPageNumbering = Readonly<{
  position?: 'footer' | 'header';
  showOnFirstPage?: boolean;
  startAt?: number;
}>;

type DocxFallbackPageStoryRoots = Readonly<{
  default?: string;
  even?: string;
  first?: string;
}>;

type DocxFallbackPageSizePx = Readonly<{
  heightPx: number;
  widthPx: number;
}>;

type DocxFallbackPageSectionSettings = Readonly<{
  afterBlockIndex?: number;
  breakType?: 'continuous' | 'evenPage' | 'nextPage' | 'oddPage';
  columns?: DocxFallbackPageColumns;
  differentFirstPage?: boolean;
  footerRoots?: DocxFallbackPageStoryRoots;
  headerRoots?: DocxFallbackPageStoryRoots;
  margins?: DocxFallbackPageMargins;
  orientation?: 'landscape' | 'portrait';
  pageNumbering?: DocxFallbackPageNumbering;
  preset?: 'a4' | 'letter';
  size?: DocxFallbackPageSizePx;
}>;

type DocxFallbackPageSettings = Readonly<{
  columns?: DocxFallbackPageColumns;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
  footerRoots?: DocxFallbackPageStoryRoots;
  headerRoots?: DocxFallbackPageStoryRoots;
  margins: DocxFallbackPageMargins;
  orientation?: 'landscape' | 'portrait';
  pageNumbering?: DocxFallbackPageNumbering;
  preset: 'a4' | 'letter';
  sections?: readonly DocxFallbackPageSectionSettings[];
  size?: DocxFallbackPageSizePx;
}>;

/** Options for `exportPagedDocx`. */
export type PagedDocxExportOptions = Omit<DocxExportOptions, 'projection'> &
  Readonly<{
    fallbackPage?: DocxFallbackPageSettings;
    plugins?: never;
    projection?: DocxExportOptions['projection'];
    root?: string;
    schema?: never;
  }>;

/** Result returned by `exportDocx` and `exportPagedDocx`. */
export type DocxExportResult =
  | Readonly<{
      blob: Blob;
      bytes: Uint8Array;
      diagnostics: readonly DocxWarningDiagnostic[];
      ok: true;
      xml: string;
    }>
  | Readonly<{
      diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
      ok: false;
    }>;

/** Options for converting editor comments into `DocxComment[]` for `exportDocx`. */
export type ToDocxCommentsOptions = Readonly<{
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
  originals?: ReadonlyMap<string, DocxComment> | null;
  projection: DocxExportOptions['projection'];
}>;

/** Result of adapting editor comment threads into `DocxComment[]`. */
export type ExportedDocxComments = Readonly<{
  comments: readonly DocxComment[];
  omittedCount: number;
}>;

const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const OPC_ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

const UTF8_ENCODER = new TextEncoder();

function buildContentTypesXml(
  hasComments: boolean,
  hasCommentsExt: boolean
): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${
      hasComments
        ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
        : ''
    }${
      hasCommentsExt
        ? '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>'
        : ''
    }</Types>`
  );
}

function buildDocRelsXml(
  hasComments: boolean,
  hasCommentsExt: boolean,
  hyperlinks: ReadonlyMap<string, string>
): string {
  const rels: string[] = [];
  if (hasComments) {
    rels.push(
      '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
    );
  }
  if (hasCommentsExt) {
    rels.push(
      '<Relationship Id="rIdCommentsExt" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>'
    );
  }
  for (const [url, rId] of hyperlinks) {
    const safeUrl = sanitizeDocxNavigationUrl(url);
    if (!safeUrl) continue;
    rels.push(
      `<Relationship Id="${escapeXml(rId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(safeUrl)}" TargetMode="External"/>`
    );
  }
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join(
      ''
    )}</Relationships>`
  );
}

function renderCommentParagraphsXml(
  body: readonly Descendant[],
  paraId?: string
): string {
  const blocks =
    body.length > 0 ? body : [{ children: [{ text: '' }], type: 'paragraph' }];
  let out = '';
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const pAttrs =
      i === blocks.length - 1 && paraId
        ? ` w14:paraId="${escapeXml(paraId)}"`
        : '';
    const text = getPlainText([block]);
    out += `<w:p${pAttrs}><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
  }
  return out;
}

function makeWordParaId(index: number): string {
  return (0x10_00_00_01 + index).toString(16).toUpperCase().padStart(8, '0');
}

function buildCommentsXmlParts(
  comments: ReadonlyArray<{
    readonly comment: DocxComment;
    readonly wordId: string;
  }>
): {
  readonly commentsExtXml: string | null;
  readonly commentsXml: string;
} {
  const paraIdByCommentId = new Map<string, string>();
  const entriesXml: string[] = [];
  const extEntriesXml: string[] = [];

  for (let i = 0; i < comments.length; i += 1) {
    const { comment, wordId } = comments[i];
    const paraId = makeWordParaId(i);
    paraIdByCommentId.set(comment.id, paraId);
    const author = comment.author?.name ?? 'Unknown';
    const initials = comment.author?.initials ?? deriveInitials(author);
    const safeDate = normalizeIsoDate(comment.createdAt);
    const attrs = [
      `w:id="${escapeXml(wordId)}"`,
      `w:author="${escapeXml(author)}"`,
      ...(initials ? [`w:initials="${escapeXml(initials)}"`] : []),
      ...(safeDate ? [`w:date="${escapeXml(safeDate)}"`] : []),
    ];
    entriesXml.push(
      `<w:comment ${attrs.join(' ')}>${renderCommentParagraphsXml(comment.body, paraId)}</w:comment>`
    );
  }

  for (const { comment } of comments) {
    const paraId = paraIdByCommentId.get(comment.id);
    if (!paraId) continue;
    const parentParaId = comment.parentId
      ? paraIdByCommentId.get(comment.parentId)
      : undefined;
    const done = comment.resolved === true ? '1' : '0';
    if (parentParaId || comment.resolved !== null) {
      extEntriesXml.push(
        `<w15:commentEx w15:paraId="${paraId}"${parentParaId ? ` w15:paraIdParent="${parentParaId}"` : ''} w15:done="${done}"/>`
      );
    }
  }

  const commentsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">${entriesXml.join(
      ''
    )}</w:comments>`;

  const commentsExtXml =
    extEntriesXml.length > 0
      ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">${extEntriesXml.join(
          ''
        )}</w15:commentsEx>`
      : null;

  return { commentsExtXml, commentsXml };
}

function buildOpcDocxBytes(
  documentXml: string,
  hyperlinks: ReadonlyMap<string, string>,
  commentsXml: string | null,
  commentsExtXml: string | null
): Uint8Array {
  const hasComments = commentsXml !== null;
  const hasCommentsExt = commentsExtXml !== null;
  const entries: Array<{ readonly data: Uint8Array; readonly name: string }> = [
    {
      data: UTF8_ENCODER.encode(
        buildContentTypesXml(hasComments, hasCommentsExt)
      ),
      name: '[Content_Types].xml',
    },
    { data: UTF8_ENCODER.encode(OPC_ROOT_RELS_XML), name: '_rels/.rels' },
    {
      data: UTF8_ENCODER.encode(
        buildDocRelsXml(hasComments, hasCommentsExt, hyperlinks)
      ),
      name: 'word/_rels/document.xml.rels',
    },
    { data: UTF8_ENCODER.encode(documentXml), name: 'word/document.xml' },
  ];
  if (commentsXml !== null) {
    entries.push({
      data: UTF8_ENCODER.encode(commentsXml),
      name: 'word/comments.xml',
    });
  }
  if (commentsExtXml !== null) {
    entries.push({
      data: UTF8_ENCODER.encode(commentsExtXml),
      name: 'word/commentsExtended.xml',
    });
  }
  return createZipArchive(entries);
}

function isLiveEditor(value: unknown): value is Editor {
  return (
    typeof value === 'object' &&
    value !== null &&
    'read' in value &&
    typeof (value as Editor).read?.value === 'function'
  );
}

function deriveInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 4);
}

const STRICT_ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2}))$/;
const ISO_DATE_LIKE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:$|T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))?$)/;

const DAYS_IN_MONTH = [
  0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
] as const;

function isValidCalendarDate(
  year: number,
  month: number,
  day: number
): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay = month === 2 && isLeap ? 29 : DAYS_IN_MONTH[month];
  return day <= maxDay;
}

function isValidIsoComponents(
  year: number,
  month: number,
  day: number,
  hour?: number,
  minute?: number,
  second?: number,
  tzHour?: number,
  tzMin?: number
): boolean {
  if (!isValidCalendarDate(year, month, day)) return false;
  if (hour !== undefined && hour > 23) return false;
  if (minute !== undefined && minute > 59) return false;
  if (second !== undefined && second > 59) return false;
  if (
    tzHour !== undefined &&
    tzMin !== undefined &&
    (tzHour > 14 || tzMin > 59 || (tzHour === 14 && tzMin > 0))
  ) {
    return false;
  }
  return true;
}

function normalizeIsoDate(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    const isoLike = ISO_DATE_LIKE_RE.exec(trimmed);
    if (!isoLike) return null;
    if (
      !isValidIsoComponents(
        Number(isoLike[1]),
        Number(isoLike[2]),
        Number(isoLike[3]),
        isoLike[4] !== undefined ? Number(isoLike[4]) : undefined,
        isoLike[5] !== undefined ? Number(isoLike[5]) : undefined,
        isoLike[6] !== undefined ? Number(isoLike[6]) : undefined,
        isoLike[7] !== undefined ? Number(isoLike[7]) : undefined,
        isoLike[8] !== undefined ? Number(isoLike[8]) : undefined
      )
    ) {
      return null;
    }
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime())) return null;
    return STRICT_ISO_DATETIME_RE.test(trimmed) ? trimmed : d.toISOString();
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const d = new Date(raw);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  return null;
}

function comparePoints(a: Point, b: Point): number {
  const minLen = Math.min(a.path.length, b.path.length);
  for (let i = 0; i < minLen; i += 1) {
    if (a.path[i] !== b.path[i]) return a.path[i] - b.path[i];
  }
  if (a.path.length !== b.path.length) return a.path.length - b.path.length;
  return a.offset - b.offset;
}

function normalizeCommentBody(raw: unknown): readonly Descendant[] {
  if (Array.isArray(raw)) return raw as readonly Descendant[];
  if (typeof raw === 'string') {
    return [{ children: [{ text: raw }], type: 'paragraph' }];
  }
  return [];
}

function commentBodyHasText(body: readonly Descendant[]): boolean {
  return getPlainText(body).trim().length > 0;
}

function resolveAuthorProfile(
  userId: string | undefined,
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined,
  explicitAuthor?: DocxCommentAuthor | null
): DocxCommentAuthor {
  if (explicitAuthor?.name?.trim()) {
    const name = explicitAuthor.name.trim();
    const initials = explicitAuthor.initials?.trim() || deriveInitials(name);
    return Object.freeze({ ...(initials ? { initials } : {}), name });
  }
  const resolved = userId ? getAuthor?.(userId) : undefined;
  const name = resolved?.name?.trim() || userId?.trim() || 'Unknown';
  const initials = resolved?.initials?.trim() || deriveInitials(name);
  return Object.freeze({ ...(initials ? { initials } : {}), name });
}

function resolvePointToBlockOffset(
  children: readonly Descendant[],
  point: Point
): { readonly blockIdx: number; readonly offset: number } | null {
  if (!Array.isArray(point.path) || point.path.length === 0) return null;
  const blockIdx = point.path[0];
  if (
    !Number.isSafeInteger(blockIdx) ||
    blockIdx < 0 ||
    blockIdx >= children.length
  ) {
    return null;
  }
  const block = children[blockIdx];
  if (!isElementNode(block)) {
    const text = isTextNode(block) ? block.text : '';
    if (
      !Number.isSafeInteger(point.offset) ||
      point.offset < 0 ||
      point.offset > text.length
    ) {
      return null;
    }
    return { blockIdx, offset: point.offset };
  }
  let offsetSum = 0;
  let found = false;
  const walk = (
    nodes: readonly Descendant[],
    targetRest: readonly number[]
  ): boolean => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (targetRest.length === 1 && i === targetRest[0]) {
        if (isTextNode(node)) {
          if (
            !Number.isSafeInteger(point.offset) ||
            point.offset < 0 ||
            point.offset > node.text.length
          ) {
            return false;
          }
          offsetSum += point.offset;
          found = true;
          return true;
        }
        if (isElementNode(node)) {
          const textLen = getPlainText(node.children).length;
          if (
            !Number.isSafeInteger(point.offset) ||
            point.offset < 0 ||
            point.offset > textLen
          ) {
            return false;
          }
          offsetSum += point.offset;
          found = true;
          return true;
        }
      }
      if (targetRest.length > 1 && i === targetRest[0] && isElementNode(node)) {
        return walk(node.children, targetRest.slice(1));
      }
      offsetSum += getPlainText([node]).length;
    }
    return false;
  };
  const rest = point.path.slice(1);
  if (rest.length === 0) {
    const textLen = getPlainText(block.children).length;
    if (
      !Number.isSafeInteger(point.offset) ||
      point.offset < 0 ||
      point.offset > textLen
    ) {
      return null;
    }
    return {
      blockIdx,
      offset: point.offset,
    };
  }
  walk(block.children, rest);
  return found ? { blockIdx, offset: offsetSum } : null;
}

function findLeafCommentRange(
  children: readonly Descendant[],
  threadId: string
): Range | null {
  const key = `comment_${threadId}`;
  let start: Point | null = null;
  let end: Point | null = null;
  const walk = (nodes: readonly Descendant[], prefix: readonly number[]) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        if ((node as Record<string, unknown>)[key]) {
          if (!start) start = { offset: 0, path };
          end = { offset: node.text.length, path };
        }
      } else if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };
  walk(children, []);
  return start && end ? { anchor: start, focus: end } : null;
}

function resolveAnchorToRange(
  children: readonly Descendant[],
  anchor: unknown
): Range | null {
  if (!anchor || typeof anchor !== 'object') return null;
  const rec = anchor as Record<string, unknown>;
  const start = rec.start as
    | { elementId?: unknown; offset?: unknown }
    | undefined;
  const end = rec.end as { elementId?: unknown; offset?: unknown } | undefined;
  if (
    typeof start?.elementId !== 'string' ||
    typeof end?.elementId !== 'string' ||
    typeof start.offset !== 'number' ||
    typeof end.offset !== 'number'
  ) {
    return null;
  }

  const locate = (elementId: string, blockOffset: number): Point | null => {
    const blockIdx = children.findIndex(
      (n, idx) =>
        isElementNode(n) && (n.id === elementId || `block-${idx}` === elementId)
    );
    if (blockIdx === -1) return null;
    const block = children[blockIdx] as ElementNode;
    let remaining = Math.max(0, Math.floor(blockOffset));
    let lastPath: number[] = [blockIdx, 0];
    let lastLen = 0;
    const walk = (
      nodes: readonly Descendant[],
      prefix: readonly number[]
    ): Point | null => {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const path = [...prefix, i];
        if (isTextNode(node)) {
          lastPath = path;
          lastLen = node.text.length;
          if (remaining <= node.text.length) {
            return { offset: remaining, path };
          }
          remaining -= node.text.length;
        } else if (isElementNode(node)) {
          const hit = walk(node.children, path);
          if (hit) return hit;
        }
      }
      return null;
    };
    return (
      walk(block.children, [blockIdx]) ?? { offset: lastLen, path: lastPath }
    );
  };

  const sPt = locate(start.elementId, start.offset);
  const ePt = locate(end.elementId, end.offset);
  return sPt && ePt ? { anchor: sPt, focus: ePt } : null;
}

function readEditorCommentApi(editor: Editor): {
  readonly anchors?: () => Record<string, unknown>;
  readonly attachment?: (id: string) => unknown;
  readonly getThreads?: () => ReadonlyArray<Record<string, unknown>>;
} | null {
  try {
    const resolved = (
      editor as unknown as {
        _resolvePlugin?: (key: string) => { api?: Record<string, unknown> };
      }
    )._resolvePlugin?.('comments');
    if (resolved?.api && typeof resolved.api.getThreads === 'function') {
      return resolved.api;
    }
  } catch {
    // CommentsPlugin not installed on this editor; fall back to stored records.
  }
  return null;
}

function adaptRawCommentItem(
  item: Record<string, unknown>,
  index: number,
  options?: Partial<ToDocxCommentsOptions>
): DocxComment[] | null {
  const id =
    typeof item.id === 'string' && item.id.trim().length > 0
      ? item.id.trim()
      : `comment-${index}`;
  const rawMessages = Array.isArray(item.messages)
    ? (item.messages as ReadonlyArray<Record<string, unknown>>)
    : null;
  const rawTarget =
    item.target && typeof item.target === 'object'
      ? (item.target as Record<string, unknown>)
      : null;
  const rawRange =
    rawTarget && 'range' in rawTarget && rawTarget.range
      ? (rawTarget.range as Range)
      : item.range && typeof item.range === 'object'
        ? (item.range as Range)
        : null;
  const target = rawRange ? Object.freeze({ range: rawRange }) : null;
  const resolved =
    item.resolved === true ||
    (item.resolution !== null && item.resolution !== undefined)
      ? true
      : item.resolved === false
        ? false
        : null;

  if (rawMessages && rawMessages.length > 0) {
    const out: DocxComment[] = [];
    let emittedRootId: string | null = null;
    for (let mIdx = 0; mIdx < rawMessages.length; mIdx += 1) {
      const msg = rawMessages[mIdx];
      const body = normalizeCommentBody(msg.body);
      if (!commentBodyHasText(body)) continue;
      const msgKey = `${id}:${typeof msg.id === 'string' ? msg.id : `msg-${mIdx}`}`;
      const original = options?.originals?.get(msgKey);
      const commentId = original?.id ?? msgKey;
      const isRoot = out.length === 0;
      if (isRoot) emittedRootId = commentId;
      const userId =
        typeof msg.userId === 'string'
          ? msg.userId
          : typeof item.userId === 'string'
            ? item.userId
            : typeof item.authorId === 'string'
              ? item.authorId
              : undefined;
      out.push(
        Object.freeze({
          author:
            original?.author ??
            resolveAuthorProfile(
              userId,
              options?.getAuthor,
              msg.author as DocxCommentAuthor | null | undefined
            ),
          body,
          createdAt:
            original?.createdAt ??
            normalizeIsoDate(msg.createdAt ?? item.createdAt),
          durableId: original?.durableId ?? null,
          id: commentId,
          parentId: isRoot ? null : emittedRootId,
          resolved: isRoot ? resolved : null,
          target,
        })
      );
    }
    return out.length > 0 ? out : null;
  }

  const body = normalizeCommentBody(item.body);
  if (!commentBodyHasText(body)) return null;
  const original = options?.originals?.get(id);
  const userId =
    typeof item.userId === 'string'
      ? item.userId
      : typeof item.authorId === 'string'
        ? item.authorId
        : undefined;
  return [
    Object.freeze({
      author:
        original?.author ??
        resolveAuthorProfile(
          userId,
          options?.getAuthor,
          item.author as DocxCommentAuthor | null | undefined
        ),
      body,
      createdAt: original?.createdAt ?? normalizeIsoDate(item.createdAt),
      durableId:
        original?.durableId ??
        (typeof item.durableId === 'string' ? item.durableId : null),
      id: original?.id ?? id,
      parentId: typeof item.parentId === 'string' ? item.parentId : null,
      resolved,
      target,
    }),
  ];
}

/** Convert editor comment threads or raw thread records into stored-coordinate `DocxComment[]` records. */
export function toDocxComments(
  editor: Editor,
  options?: ToDocxCommentsOptions
): ExportedDocxComments;
export function toDocxComments(
  threads: ReadonlyArray<Record<string, unknown>>,
  options?: Partial<ToDocxCommentsOptions>
): ExportedDocxComments;
export function toDocxComments(
  editorOrThreads: Editor | ReadonlyArray<Record<string, unknown>>,
  options?: Partial<ToDocxCommentsOptions>
): ExportedDocxComments {
  if (Array.isArray(editorOrThreads)) {
    const comments: DocxComment[] = [];
    let omittedCount = 0;
    for (let i = 0; i < editorOrThreads.length; i += 1) {
      const entry = editorOrThreads[i];
      if (!entry || typeof entry !== 'object') {
        omittedCount += 1;
        continue;
      }
      const adapted = adaptRawCommentItem(
        entry as Record<string, unknown>,
        i,
        options
      );
      if (!adapted) {
        omittedCount += 1;
      } else {
        comments.push(...adapted);
      }
    }
    return Object.freeze({
      comments: Object.freeze(comments),
      omittedCount,
    });
  }

  if (!isLiveEditor(editorOrThreads)) {
    return Object.freeze({
      comments: Object.freeze([]),
      omittedCount: 0,
    });
  }

  const editor = editorOrThreads;
  const storedDoc = editor.read.value();
  const records = editor.read.records();
  const commentsApi = readEditorCommentApi(editor);
  const rawThreads =
    commentsApi?.getThreads?.() ??
    (records.comments
      ? (Object.values(records.comments) as Array<Record<string, unknown>>)
      : []);

  if (rawThreads.length === 0) {
    return Object.freeze({
      comments: Object.freeze([]),
      omittedCount: 0,
    });
  }

  const projection = options?.projection ?? 'accepted';
  const anchorsMap = {
    ...records['comment-anchors'],
    ...records.commentAnchors,
    ...commentsApi?.anchors?.(),
  } as Record<string, unknown>;

  const originalOrder = new Map<string, number>();
  if (options?.originals) {
    let idx = 0;
    options.originals.forEach((_comment, key) => {
      originalOrder.set(key, idx);
      idx += 1;
    });
  }

  const emitted: Array<{
    readonly comment: DocxComment;
    readonly emitIndex: number;
    readonly originalIndex: number;
  }> = [];
  let omittedCount = 0;

  for (let tIdx = 0; tIdx < rawThreads.length; tIdx += 1) {
    const thread = rawThreads[tIdx];
    if (!thread || typeof thread !== 'object') {
      omittedCount += 1;
      continue;
    }
    const threadId =
      typeof thread.id === 'string' && thread.id.length > 0
        ? thread.id
        : `comment-${tIdx}`;
    let targetRange: Range | null = null;

    const attachment = commentsApi?.attachment?.(threadId) as
      | {
          readonly range?: Range;
          readonly ranges?: readonly Range[];
          readonly status?: string;
          readonly type?: string;
        }
      | null
      | undefined;

    if (
      attachment?.type === 'range' &&
      attachment.status === 'attached' &&
      attachment.range
    ) {
      targetRange = attachment.range;
    } else if (
      attachment?.type === 'change' &&
      projection === 'review' &&
      attachment.status === 'pending' &&
      attachment.ranges &&
      attachment.ranges.length > 0
    ) {
      targetRange = attachment.ranges[0];
    }

    if (!targetRange) {
      const anchor = anchorsMap[threadId];
      if (anchor) {
        targetRange = resolveAnchorToRange(storedDoc.children, anchor);
      }
    }
    if (!targetRange) {
      targetRange = findLeafCommentRange(storedDoc.children, threadId);
    }
    if (!targetRange) {
      const tTarget = thread.target as
        | { range?: Range; type?: string }
        | undefined;
      if (tTarget?.type === 'change' && projection !== 'review') {
        omittedCount += 1;
        continue;
      }
      if (tTarget?.range) {
        targetRange = tTarget.range;
      }
    }

    if (!targetRange) {
      omittedCount += 1;
      continue;
    }

    const adapted = adaptRawCommentItem(
      { ...thread, target: { range: targetRange } },
      tIdx,
      options
    );
    if (!adapted || adapted.length === 0) {
      omittedCount += 1;
      continue;
    }
    for (const comment of adapted) {
      emitted.push({
        comment,
        emitIndex: emitted.length,
        originalIndex: originalOrder.get(comment.id) ?? Number.MAX_SAFE_INTEGER,
      });
    }
  }

  if (originalOrder.size > 0) {
    emitted.sort((a, b) =>
      a.originalIndex !== b.originalIndex
        ? a.originalIndex - b.originalIndex
        : a.emitIndex - b.emitIndex
    );
  }

  return Object.freeze({
    comments: Object.freeze(emitted.map((e) => e.comment)),
    omittedCount,
  });
}

/** Convert a detached document value to a DOCX result. */
export function exportDocx(
  document: DocumentValue | readonly Descendant[],
  options?: DocxDocumentExportOptions
): Promise<DocxExportResult>;
/** Convert one immutable editor snapshot to a deliberate DOCX projection. */
export function exportDocx(
  editor: Editor,
  options: DocxExportOptions & Readonly<{ plugins?: never; schema?: never }>
): Promise<DocxExportResult>;
export function exportDocx(
  source: DocumentValue | Editor | readonly Descendant[],
  options?: DocxDocumentExportOptions | DocxExportOptions
): Promise<DocxExportResult> {
  if (options?.signal?.aborted) {
    return Promise.reject(
      options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('DOCX export aborted.')
    );
  }
  const lossPolicy = options?.lossPolicy ?? 'allow';
  const severity =
    lossPolicy === 'reject' ? ('error' as const) : ('warning' as const);
  const warnings: DocxWarningDiagnostic[] = [];
  const errors: DocxErrorDiagnostic[] = [];
  const pushLossy = (
    diag:
      | Readonly<{
          code: 'lossy-content';
          feature?: string;
          impact: 'lossy';
          message: string;
          sourceId?: string;
        }>
      | Readonly<{
          action: 'dropped' | 'replaced' | 'unwrapped';
          code: 'unsupported-content';
          feature?: string;
          impact: 'lossy';
          message: string;
          path?: readonly number[];
        }>
  ) => {
    const full = { ...diag, severity };
    if (full.severity === 'error') {
      errors.push(full as DocxErrorDiagnostic);
    } else {
      warnings.push(full as DocxWarningDiagnostic);
    }
  };

  const target: DocumentValue | readonly Descendant[] = isLiveEditor(source)
    ? source.read.value()
    : source;
  const projected = projectDocxDocument(target, options?.projection);

  const suppliedComments = options?.comments;
  const exportedCommentEntries: Array<{
    readonly comment: DocxComment;
    readonly wordId: string;
  }> = [];
  const commentSpans: DocxExportCommentSpan[] = [];

  if (suppliedComments !== undefined) {
    for (const comment of suppliedComments) {
      if (!commentBodyHasText(comment.body)) {
        pushLossy({
          code: 'lossy-content',
          feature: 'comments',
          impact: 'lossy',
          message: `Comment "${comment.id}" has an empty body and was omitted from DOCX export.`,
          sourceId: comment.id,
        });
        continue;
      }
      const wordId = String(exportedCommentEntries.length);
      const rawRange = comment.target?.range;
      if (rawRange) {
        const range =
          options?.projection === 'proposed'
            ? remapDocxRangeForProposed(target, rawRange)
            : rawRange;
        const s = resolvePointToBlockOffset(projected.children, range.anchor);
        const e = resolvePointToBlockOffset(projected.children, range.focus);
        if (s && e) {
          const ordered =
            s.blockIdx !== e.blockIdx
              ? s.blockIdx < e.blockIdx
              : s.offset !== e.offset
                ? s.offset < e.offset
                : comparePoints(range.anchor, range.focus) <= 0;
          const start = ordered ? s : e;
          const end = ordered ? e : s;
          const startPoint = ordered ? range.anchor : range.focus;
          const endPoint = ordered ? range.focus : range.anchor;
          commentSpans.push({
            endBlock: end.blockIdx,
            endOffset: end.offset,
            endPoint,
            id: wordId,
            startBlock: start.blockIdx,
            startOffset: start.offset,
            startPoint,
          });
          exportedCommentEntries.push({ comment, wordId });
        } else {
          pushLossy({
            code: 'lossy-content',
            feature: 'comments',
            impact: 'lossy',
            message: `Comment "${comment.id}" target range is out of bounds for the projected document.`,
            sourceId: comment.id,
          });
        }
      } else {
        pushLossy({
          code: 'lossy-content',
          feature: 'comments',
          impact: 'lossy',
          message: `Comment "${comment.id}" has no document anchor range.`,
          sourceId: comment.id,
        });
      }
    }
  } else {
    const rawRecords = !Array.isArray(target)
      ? (target as DocumentValue).records
      : undefined;
    const rawCommentCount = rawRecords?.comments
      ? Object.keys(rawRecords.comments).length
      : 0;
    if (rawCommentCount > 0) {
      pushLossy({
        code: 'lossy-content',
        feature: 'comments',
        impact: 'lossy',
        message: `${rawCommentCount} comment thread(s) exist on the document but were not supplied in options.comments.`,
      });
    }
  }

  const hyperlinks = new Map<string, string>();
  const xml = exportDocxXml(projected, {
    commentSpans,
    hyperlinks,
    onUnsupportedBlock: (type, blockIndex) => {
      pushLossy({
        action: 'replaced',
        code: 'unsupported-content',
        feature: type,
        impact: 'lossy',
        message: `Unsupported block type "${type}" exported as plain paragraph.`,
        path: [blockIndex],
      });
    },
  });

  if (errors.length > 0) {
    return Promise.resolve(
      Object.freeze({
        diagnostics: Object.freeze([
          errors[0],
          ...errors.slice(1),
          ...warnings,
        ] as const),
        ok: false as const,
      })
    );
  }

  const commentParts =
    exportedCommentEntries.length > 0
      ? buildCommentsXmlParts(exportedCommentEntries)
      : null;
  const bytes = buildOpcDocxBytes(
    xml,
    hyperlinks,
    commentParts?.commentsXml ?? null,
    commentParts?.commentsExtXml ?? null
  );
  const blobPart = new Uint8Array(bytes.byteLength);
  blobPart.set(bytes);
  const blob = new Blob([blobPart], { type: DOCX_MIME_TYPE });

  return Promise.resolve(
    Object.freeze({
      blob,
      bytes,
      diagnostics: Object.freeze(warnings),
      ok: true,
      xml,
    })
  );
}

/** Refresh paged document chrome on a live editor and export a `.docx` Blob via `exportDocx`. */
export function exportPagedDocx(
  editor: Editor,
  options?: PagedDocxExportOptions
): Promise<DocxExportResult> {
  const {
    fallbackPage: _fallbackPage,
    projection,
    root: _root,
    ...docxOptions
  } = options ?? {};

  return exportDocx(editor, {
    lossPolicy: 'allow',
    ...docxOptions,
    projection: projection ?? 'accepted',
  });
}
