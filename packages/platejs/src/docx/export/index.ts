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
  sameValue,
} from '../../core';
import {
  type DocxExportCommentSpan,
  type DocxExportImageRef,
  type DocxPageSectionOptions,
  escapeXml,
  exportDocxXml,
  projectDocxDocument,
  remapDocxRangeForProposed,
  sanitizeDocxNavigationUrl,
} from '../runtime';
import {
  type DocxComment,
  type DocxCommentAuthor,
  type DocxCommentReaction,
  type DocxDiagnostic,
  type DocxErrorDiagnostic,
  type DocxPageLineNumbersConfig,
  type DocxPageWatermarkConfig,
  type DocxSource,
  type DocxWarningDiagnostic,
  isDocxSourceDisposed,
  readRetainedDocxSource,
  type RetainedDocxSourceData,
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
    plugins?: readonly unknown[] | undefined;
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
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

interface ExportedDocxImage extends DocxExportImageRef {
  readonly bytes: Uint8Array;
}

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
};

function decodeBase64Bytes(b64: string): Uint8Array | null {
  const clean = b64.replace(/\s+/g, '');
  if (typeof atob === 'function') {
    try {
      const bin = atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    } catch {
      return null;
    }
  }
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Int16Array(128).fill(-1);
  for (let i = 0; i < alphabet.length; i += 1) {
    lookup[alphabet.charCodeAt(i)] = i;
  }
  const bytes: number[] = [];
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean.charCodeAt(i);
    if (ch === 61) break;
    if (ch >= 128) return null;
    const val = lookup[ch];
    if (val === -1) return null;
    buf = (buf << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buf >>> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function parseDataImageUrl(rawUrl: string): {
  readonly bytes: Uint8Array;
  readonly ext: string;
  readonly mime: string;
} | null {
  const match = /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,(.+)$/is.exec(
    rawUrl.trim()
  );
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const ext = MIME_TO_EXT[mime];
  if (!ext) return null;
  const bytes = decodeBase64Bytes(match[2]);
  if (!bytes || bytes.byteLength === 0) return null;
  return { bytes, ext, mime };
}

function sniffImageMimeAndExt(bytes: Uint8Array): {
  readonly ext: string;
  readonly mime: string;
} {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (bytes.byteLength >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { ext: 'bmp', mime: 'image/bmp' };
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return { ext: 'png', mime: 'image/png' };
}

async function collectExportedImages(
  nodes: readonly Descendant[],
  blobs?: DocxBlobSource,
  signal?: AbortSignal
): Promise<Map<string, ExportedDocxImage>> {
  const out = new Map<string, ExportedDocxImage>();
  const urls: string[] = [];
  const walk = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      if (node.type === 'image' || node.type === 'img') {
        const rec = node as Record<string, unknown>;
        const rawUrl =
          typeof rec.url === 'string'
            ? rec.url
            : typeof rec.src === 'string'
              ? rec.src
              : '';
        if (rawUrl && !urls.includes(rawUrl)) urls.push(rawUrl);
      }
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);

  for (const url of urls) {
    const parsedData = parseDataImageUrl(url);
    if (parsedData) {
      const idx = out.size + 1;
      out.set(url, {
        bytes: parsedData.bytes,
        ext: parsedData.ext,
        mime: parsedData.mime,
        rId: `rIdImg${idx}`,
        target: `media/image${idx}.${parsedData.ext}`,
      });
      continue;
    }
    if (blobs && url.startsWith('blob:')) {
      const bytes = await blobs.read(url, signal ? { signal } : undefined);
      if (bytes && bytes.byteLength > 0) {
        const { ext, mime } = sniffImageMimeAndExt(bytes);
        const idx = out.size + 1;
        out.set(url, {
          bytes,
          ext,
          mime,
          rId: `rIdImg${idx}`,
          target: `media/image${idx}.${ext}`,
        });
      }
    }
  }
  return out;
}

const DEFAULT_HEADING_SIZE_PT: Readonly<Record<1 | 2 | 3 | 4 | 5 | 6, number>> =
  {
    1: 16,
    2: 13,
    3: 12,
    4: 11,
    5: 11,
    6: 11,
  };

function buildStylesXml(styles?: DocxExportStyles): string {
  const bodySizeHalfPt = Math.round(
    (styles?.body?.run?.fontSizePt ?? styles?.fontSizePt ?? 11) * 2
  );
  const headingStyles = ([1, 2, 3, 4, 5, 6] as const)
    .map((lvl) => {
      const cfg = styles?.headings?.[lvl];
      const sizePt = cfg?.run?.fontSizePt ?? DEFAULT_HEADING_SIZE_PT[lvl];
      const halfPt = Math.round(sizePt * 2);
      const boldXml = cfg?.run?.bold === false ? '' : '<w:b/>';
      return (
        `<w:style w:type="paragraph" w:styleId="Heading${lvl}">` +
        `<w:name w:val="heading ${lvl}"/>` +
        `<w:basedOn w:val="Normal"/>` +
        `<w:pPr><w:outlineLvl w:val="${lvl - 1}"/></w:pPr>` +
        `<w:rPr>${boldXml}<w:sz w:val="${halfPt}"/><w:szCs w:val="${halfPt}"/></w:rPr>` +
        `</w:style>`
      );
    })
    .join('');

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
    `<w:name w:val="Normal"/>` +
    `<w:rPr><w:sz w:val="${bodySizeHalfPt}"/><w:szCs w:val="${bodySizeHalfPt}"/></w:rPr>` +
    `</w:style>` +
    `${headingStyles}</w:styles>`
  );
}

function buildContentTypesXml(
  hasComments: boolean,
  hasCommentsExt: boolean,
  images: ReadonlyMap<string, ExportedDocxImage>
): string {
  const extDefaults = new Map<string, string>();
  for (const img of images.values()) {
    if (!extDefaults.has(img.ext)) extDefaults.set(img.ext, img.mime);
  }
  let mediaDefaultsXml = '';
  for (const [ext, mime] of extDefaults) {
    mediaDefaultsXml += `<Default Extension="${escapeXml(ext)}" ContentType="${escapeXml(mime)}"/>`;
  }
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>${mediaDefaultsXml}` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${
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
  hyperlinks: ReadonlyMap<string, string>,
  images: ReadonlyMap<string, ExportedDocxImage>
): string {
  const rels: string[] = [
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
  ];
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
  for (const img of images.values()) {
    rels.push(
      `<Relationship Id="${escapeXml(img.rId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${escapeXml(img.target)}"/>`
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
  stylesXml: string,
  hyperlinks: ReadonlyMap<string, string>,
  commentsXml: string | null,
  commentsExtXml: string | null,
  images: ReadonlyMap<string, ExportedDocxImage>
): Uint8Array {
  const hasComments = commentsXml !== null;
  const hasCommentsExt = commentsExtXml !== null;
  const entries: Array<{ readonly data: Uint8Array; readonly name: string }> = [
    {
      data: UTF8_ENCODER.encode(
        buildContentTypesXml(hasComments, hasCommentsExt, images)
      ),
      name: '[Content_Types].xml',
    },
    { data: UTF8_ENCODER.encode(OPC_ROOT_RELS_XML), name: '_rels/.rels' },
    {
      data: UTF8_ENCODER.encode(
        buildDocRelsXml(hasComments, hasCommentsExt, hyperlinks, images)
      ),
      name: 'word/_rels/document.xml.rels',
    },
    { data: UTF8_ENCODER.encode(documentXml), name: 'word/document.xml' },
    { data: UTF8_ENCODER.encode(stylesXml), name: 'word/styles.xml' },
  ];
  for (const img of images.values()) {
    entries.push({
      data: img.bytes,
      name: `word/${img.target}`,
    });
  }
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
    const entry = editor.kit?.pluginsByKey?.get('comments');
    if (entry) {
      const resolved = editor.use(entry.handle) as {
        api?: Record<string, unknown>;
      };
      if (resolved?.api && typeof resolved.api.getThreads === 'function') {
        return resolved.api;
      }
    }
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
    (records.comments ? Object.values(records.comments) : []);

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

function stripVolatileNodeIds(nodes: readonly Descendant[]): unknown[] {
  return nodes.map((node) => {
    if (isTextNode(node)) {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(node)) {
        if (val !== undefined) out[key] = val;
      }
      return out;
    }
    if (isElementNode(node)) {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(node)) {
        if (key === 'id' || val === undefined) continue;
        out[key] =
          key === 'children' ? stripVolatileNodeIds(node.children) : val;
      }
      return out;
    }
    return node;
  });
}

function nodesHavePendingAuthored(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    if (Array.isArray(rec.authored) && rec.authored.length > 0) return true;
    for (const key of Object.keys(rec)) {
      if ((key === 'suggestion' || key.startsWith('suggestion_')) && rec[key]) {
        return true;
      }
    }
    if (isElementNode(node) && nodesHavePendingAuthored(node.children)) {
      return true;
    }
  }
  return false;
}

function documentHasPendingAuthoredChanges(
  doc: DocumentValue | readonly Descendant[]
): boolean {
  if (Array.isArray(doc)) return nodesHavePendingAuthored(doc);
  const value = doc as DocumentValue;
  if (nodesHavePendingAuthored(value.children)) return true;
  if (value.roots) {
    for (const rootNodes of Object.values(value.roots)) {
      if (Array.isArray(rootNodes) && nodesHavePendingAuthored(rootNodes)) {
        return true;
      }
    }
  }
  const suggestions = value.records?.suggestions;
  return Boolean(
    suggestions &&
    typeof suggestions === 'object' &&
    Object.keys(suggestions).length > 0
  );
}

function sameRetainedDocumentContent(
  baseline: DocumentValue,
  current: DocumentValue | readonly Descendant[]
): boolean {
  const currentChildren: readonly Descendant[] = Array.isArray(current)
    ? current
    : (current as DocumentValue).children;
  if (
    !sameValue(
      stripVolatileNodeIds(baseline.children),
      stripVolatileNodeIds(currentChildren)
    )
  ) {
    return false;
  }

  const baseRoots = baseline.roots ?? {};
  const curRoots = !Array.isArray(current)
    ? ((current as DocumentValue).roots ?? {})
    : {};
  const allRootKeys = new Set([
    ...Object.keys(baseRoots),
    ...Object.keys(curRoots),
  ]);
  for (const rk of allRootKeys) {
    const bList = Object.hasOwn(baseRoots, rk) ? (baseRoots[rk] ?? []) : [];
    const cList = Object.hasOwn(curRoots, rk) ? (curRoots[rk] ?? []) : [];
    if (!sameValue(stripVolatileNodeIds(bList), stripVolatileNodeIds(cList))) {
      return false;
    }
  }

  const baseSuggestions = baseline.records?.suggestions;
  const curSuggestions = !Array.isArray(current)
    ? (current as DocumentValue).records?.suggestions
    : undefined;
  const hasBaseSug =
    baseSuggestions != null && Object.keys(baseSuggestions).length > 0;
  const hasCurSug =
    curSuggestions != null && Object.keys(curSuggestions).length > 0;
  if (hasBaseSug !== hasCurSug) return false;
  if (hasBaseSug && !sameValue(baseSuggestions, curSuggestions)) return false;

  return true;
}

function normalizeDocxCommentsForComparison(
  comments: readonly DocxComment[],
  children: readonly Descendant[]
): ReadonlyArray<Record<string, unknown>> {
  const idToIndex = new Map<string, number>();
  for (let i = 0; i < comments.length; i += 1) {
    idToIndex.set(comments[i].id, i);
  }
  return comments.map((comment) => {
    let span: Record<string, number> | null = null;
    const rawRange = comment.target?.range;
    if (rawRange) {
      const s = resolvePointToBlockOffset(children, rawRange.anchor);
      const e = resolvePointToBlockOffset(children, rawRange.focus);
      if (s && e) {
        const ordered =
          s.blockIdx !== e.blockIdx
            ? s.blockIdx < e.blockIdx
            : s.offset <= e.offset;
        const start = ordered ? s : e;
        const end = ordered ? e : s;
        span = {
          endBlock: end.blockIdx,
          endOffset: end.offset,
          startBlock: start.blockIdx,
          startOffset: start.offset,
        };
      }
    }
    return {
      authorName: (comment.author?.name ?? '').trim(),
      bodyText: getPlainText(comment.body),
      createdAt: normalizeIsoDate(comment.createdAt),
      parentIndex:
        comment.parentId !== null
          ? (idToIndex.get(comment.parentId) ?? -1)
          : -1,
      resolved: comment.resolved === true,
      span,
    };
  });
}

function hasExplicitOutputOverride(
  options?: DocxDocumentExportOptions | DocxExportOptions
): boolean {
  if (!options) return false;
  return Boolean(
    options.styles !== undefined ||
    options.margins !== undefined ||
    options.orientation !== undefined ||
    options.pageSize !== undefined ||
    options.title !== undefined ||
    options.fontFamily !== undefined ||
    options.lineNumbers !== undefined ||
    options.watermark !== undefined ||
    options.pageNumber !== undefined ||
    options.includeInk === true
  );
}

function preserveSourceSectPr(generatedXml: string, sourceXml: string): string {
  if (/<w:sectPr\b/i.test(generatedXml)) return generatedXml;
  const matches = [
    ...sourceXml.matchAll(
      /<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>|<w:sectPr\b[^>]*\/>/gi
    ),
  ];
  const lastSectPr = matches.at(-1)?.[0];
  if (!lastSectPr) return generatedXml;
  const bodyCloseIdx = generatedXml.lastIndexOf('</w:body>');
  if (bodyCloseIdx === -1) return generatedXml;
  return `${generatedXml.slice(0, bodyCloseIdx)}${lastSectPr}${generatedXml.slice(bodyCloseIdx)}`;
}

const REGENERATED_REL_TYPE_RE =
  /\/(?:comments|commentsExtended|commentsIds|commentsExtensible|hyperlink|image)$/i;

function patchRetainedDocxBytes(
  retained: RetainedDocxSourceData,
  documentXml: string,
  overrideStylesXml: string | null,
  hyperlinks: ReadonlyMap<string, string>,
  commentsXml: string | null,
  commentsExtXml: string | null,
  images: ReadonlyMap<string, ExportedDocxImage>
): Uint8Array {
  const entries = new Map<string, Uint8Array>(retained.entries);
  const hasComments = commentsXml !== null;
  const hasCommentsExt = commentsExtXml !== null;

  entries.set('word/document.xml', UTF8_ENCODER.encode(documentXml));
  if (overrideStylesXml !== null) {
    entries.set('word/styles.xml', UTF8_ENCODER.encode(overrideStylesXml));
  }

  if (commentsXml !== null) {
    entries.set('word/comments.xml', UTF8_ENCODER.encode(commentsXml));
    if (commentsExtXml !== null) {
      entries.set(
        'word/commentsExtended.xml',
        UTF8_ENCODER.encode(commentsExtXml)
      );
    } else {
      entries.delete('word/commentsExtended.xml');
    }
  } else {
    entries.delete('word/comments.xml');
    entries.delete('word/commentsExtended.xml');
  }
  entries.delete('word/commentsIds.xml');
  entries.delete('word/commentsExtensible.xml');

  for (const img of images.values()) {
    entries.set(`word/${img.target}`, img.bytes);
  }

  // Merge word/_rels/document.xml.rels preserving non-regenerated source rels (styles, theme, settings, etc.).
  const existingRelsBytes = entries.get('word/_rels/document.xml.rels');
  if (existingRelsBytes) {
    const existingRelsXml = UTF8_DECODER.decode(existingRelsBytes);
    const preservedRels: string[] = [];
    const usedIds = new Set<string>();
    let hasStylesRel = false;
    for (const match of existingRelsXml.matchAll(
      /<Relationship\b[^>]*\/?>/gi
    )) {
      const tag = match[0];
      const typeMatch = /\bType="([^"]*)"/i.exec(tag);
      const idMatch = /\bId="([^"]*)"/i.exec(tag);
      const relType = typeMatch?.[1] ?? '';
      if (REGENERATED_REL_TYPE_RE.test(relType)) continue;
      if (/\/styles$/i.test(relType)) hasStylesRel = true;
      if (idMatch?.[1]) usedIds.add(idMatch[1]);
      preservedRels.push(tag);
    }
    if (!hasStylesRel && entries.has('word/styles.xml')) {
      const id = usedIds.has('rIdStyles') ? 'rIdEditorStyles' : 'rIdStyles';
      usedIds.add(id);
      preservedRels.push(
        `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
      );
    }
    if (hasComments && !usedIds.has('rIdComments')) {
      usedIds.add('rIdComments');
      preservedRels.push(
        '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
      );
    }
    if (hasCommentsExt && !usedIds.has('rIdCommentsExt')) {
      usedIds.add('rIdCommentsExt');
      preservedRels.push(
        '<Relationship Id="rIdCommentsExt" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>'
      );
    }
    for (const [url, rId] of hyperlinks) {
      const safeUrl = sanitizeDocxNavigationUrl(url);
      if (!safeUrl || usedIds.has(rId)) continue;
      usedIds.add(rId);
      preservedRels.push(
        `<Relationship Id="${escapeXml(rId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(safeUrl)}" TargetMode="External"/>`
      );
    }
    for (const img of images.values()) {
      if (usedIds.has(img.rId)) continue;
      usedIds.add(img.rId);
      preservedRels.push(
        `<Relationship Id="${escapeXml(img.rId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${escapeXml(img.target)}"/>`
      );
    }
    const nextRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${preservedRels.join(
        ''
      )}</Relationships>`;
    entries.set(
      'word/_rels/document.xml.rels',
      UTF8_ENCODER.encode(nextRelsXml)
    );
  } else {
    entries.set(
      'word/_rels/document.xml.rels',
      UTF8_ENCODER.encode(
        buildDocRelsXml(hasComments, hasCommentsExt, hyperlinks, images)
      )
    );
  }

  // Merge [Content_Types].xml preserving existing defaults/overrides while updating comments & image extensions.
  const existingCtBytes = entries.get('[Content_Types].xml');
  if (existingCtBytes) {
    let ctXml = UTF8_DECODER.decode(existingCtBytes);
    ctXml = ctXml.replace(
      /<Override\b[^>]*PartName="\/word\/comments(?:Extended|Ids|Extensible)?\.xml"[^>]*\/?>/gi,
      ''
    );
    const declaredExts = new Set<string>();
    for (const m of ctXml.matchAll(
      /<Default\b[^>]*Extension="([^"]+)"[^>]*\/?>/gi
    )) {
      declaredExts.add(m[1].toLowerCase());
    }
    const insertions: string[] = [];
    for (const img of images.values()) {
      const extLower = img.ext.toLowerCase();
      if (!declaredExts.has(extLower)) {
        declaredExts.add(extLower);
        insertions.push(
          `<Default Extension="${escapeXml(img.ext)}" ContentType="${escapeXml(img.mime)}"/>`
        );
      }
    }
    if (hasComments) {
      insertions.push(
        '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
      );
    }
    if (hasCommentsExt) {
      insertions.push(
        '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>'
      );
    }
    if (insertions.length > 0) {
      const closeIdx = ctXml.lastIndexOf('</Types>');
      if (closeIdx !== -1) {
        ctXml = `${ctXml.slice(0, closeIdx)}${insertions.join('')}${ctXml.slice(closeIdx)}`;
      }
    }
    entries.set('[Content_Types].xml', UTF8_ENCODER.encode(ctXml));
  } else {
    entries.set(
      '[Content_Types].xml',
      UTF8_ENCODER.encode(
        buildContentTypesXml(hasComments, hasCommentsExt, images)
      )
    );
  }

  return createZipArchive(
    [...entries.entries()].map(([name, data]) => ({ data, name }))
  );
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
export async function exportDocx(
  source: DocumentValue | Editor | readonly Descendant[],
  options?: DocxDocumentExportOptions | DocxExportOptions
): Promise<DocxExportResult> {
  if (options?.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('DOCX export aborted.');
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

  let retainedSource: RetainedDocxSourceData | null = null;
  if (options?.source) {
    if (isDocxSourceDisposed(options.source)) {
      warnings.push({
        code: 'source-unavailable',
        message: 'DOCX source has been disposed.',
        reason: 'disposed',
        severity: 'warning',
      });
    } else {
      const resolved = readRetainedDocxSource(options.source);
      if (resolved) {
        retainedSource = resolved;
      } else {
        warnings.push({
          code: 'source-unavailable',
          message: 'DOCX source payload is unavailable.',
          reason: 'invalid',
          severity: 'warning',
        });
      }
    }
  }

  if (retainedSource) {
    const targetChildren: readonly Descendant[] = Array.isArray(target)
      ? target
      : (target as DocumentValue).children;
    const outputOverridden = hasExplicitOutputOverride(options);
    const projectionChanged =
      options?.projection !== 'review' &&
      documentHasPendingAuthoredChanges(target);
    const docUnchanged = sameRetainedDocumentContent(
      retainedSource.document,
      target
    );
    const commentsUnchanged =
      options?.comments !== undefined
        ? sameValue(
            normalizeDocxCommentsForComparison(
              retainedSource.comments,
              retainedSource.document.children
            ),
            normalizeDocxCommentsForComparison(options.comments, targetChildren)
          )
        : retainedSource.comments.length === 0;

    if (
      !outputOverridden &&
      !projectionChanged &&
      docUnchanged &&
      commentsUnchanged
    ) {
      const exactBytes = new Uint8Array(retainedSource.rawBytes.byteLength);
      exactBytes.set(retainedSource.rawBytes);
      const exactBlob = new Blob([exactBytes], { type: DOCX_MIME_TYPE });
      return Object.freeze({
        blob: exactBlob,
        bytes: exactBytes,
        diagnostics: Object.freeze(warnings),
        ok: true,
        xml: retainedSource.documentXml,
      });
    }
  }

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
  const exportedImages = await collectExportedImages(
    projected.children,
    options?.blobs,
    options?.signal
  );
  function parseLengthToTwips(
    value: number | string | undefined
  ): number | undefined {
    if (typeof value === 'number') {
      return Number.isFinite(value) && value >= 0 ? value : undefined;
    }
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim().toLowerCase();
    const match = /^([0-9]+(?:\.[0-9]+)?)\s*(px|pt|in|cm|mm|twip|twips)?$/.exec(
      trimmed
    );
    if (!match) return undefined;
    const num = Number.parseFloat(match[1]);
    if (!Number.isFinite(num) || num < 0) return undefined;
    switch (match[2]) {
      case 'px': {
        return Math.round(num * 15);
      }
      case 'pt': {
        return Math.round(num * 20);
      }
      case 'in': {
        return Math.round(num * 1440);
      }
      case 'cm': {
        return Math.round(num * 566.929);
      }
      case 'mm': {
        return Math.round(num * 56.6929);
      }
      default: {
        return Math.round(num);
      }
    }
  }

  function buildDocxPageSection(
    pageOptions?: DocxDocumentExportOptions | DocxExportOptions
  ): DocxPageSectionOptions | undefined {
    if (
      !pageOptions?.margins &&
      !pageOptions?.orientation &&
      !pageOptions?.pageSize
    ) {
      return undefined;
    }
    const margins = pageOptions.margins
      ? {
          ...(parseLengthToTwips(pageOptions.margins.bottom) !== undefined
            ? { bottom: parseLengthToTwips(pageOptions.margins.bottom) }
            : {}),
          ...(parseLengthToTwips(pageOptions.margins.left) !== undefined
            ? { left: parseLengthToTwips(pageOptions.margins.left) }
            : {}),
          ...(parseLengthToTwips(pageOptions.margins.right) !== undefined
            ? { right: parseLengthToTwips(pageOptions.margins.right) }
            : {}),
          ...(parseLengthToTwips(pageOptions.margins.top) !== undefined
            ? { top: parseLengthToTwips(pageOptions.margins.top) }
            : {}),
        }
      : undefined;
    const pageSize = pageOptions.pageSize
      ? {
          ...(parseLengthToTwips(pageOptions.pageSize.height) !== undefined
            ? { height: parseLengthToTwips(pageOptions.pageSize.height) }
            : {}),
          ...(parseLengthToTwips(pageOptions.pageSize.width) !== undefined
            ? { width: parseLengthToTwips(pageOptions.pageSize.width) }
            : {}),
        }
      : undefined;
    return {
      ...(margins && Object.keys(margins).length > 0 ? { margins } : {}),
      ...(pageOptions.orientation
        ? { orientation: pageOptions.orientation }
        : {}),
      ...(pageSize && Object.keys(pageSize).length > 0 ? { pageSize } : {}),
    };
  }

  const readDatabaseSnapshots = (): Readonly<
    Record<string, unknown>
  > | null => {
    if (!isLiveEditor(source)) return null;
    try {
      const ed = source as unknown as {
        readonly kit?: {
          readonly pluginsByKey?: ReadonlyMap<
            string,
            { readonly handle: unknown }
          >;
        };
        readonly plugin?: (handle: unknown) => {
          readonly installed?: boolean;
          readonly store?: { readonly get?: (k: string) => unknown };
        };
      };
      const dbHandle = ed.kit?.pluginsByKey?.get('database')?.handle;
      if (!dbHandle) return null;
      const dbPlugin = ed.plugin?.(dbHandle);
      if (!dbPlugin?.installed) return null;
      const snaps = dbPlugin.store?.get?.('exportSnapshots');
      return snaps && typeof snaps === 'object'
        ? (snaps as Readonly<Record<string, unknown>>)
        : null;
    } catch {
      return null;
    }
  };

  const readPluginDocxEncoders = (): Map<
    string,
    (node: ElementNode) => unknown
  > | null => {
    if (!isLiveEditor(source)) return null;
    try {
      const ed = source as unknown as {
        readonly kit?: {
          readonly pluginsOrdered?: ReadonlyArray<{
            readonly handle?: Record<string, unknown>;
          }>;
        };
        readonly plugin?: (handle: unknown) => {
          readonly installed?: boolean;
          readonly store?: { readonly get?: () => unknown };
        };
      };
      const entries = ed.kit?.pluginsOrdered;
      if (!Array.isArray(entries) || entries.length === 0) return null;
      const map = new Map<string, (node: ElementNode) => unknown>();
      for (const entry of entries) {
        const handle = entry?.handle;
        const spec =
          handle?.spec && typeof handle.spec === 'object'
            ? (handle.spec as Record<string, unknown>)
            : undefined;
        if (!handle || !spec) continue;
        const nodeType =
          (typeof (spec.node as { readonly type?: unknown } | undefined)
            ?.type === 'string'
            ? (spec.node as { readonly type: string }).type
            : undefined) ??
          (typeof (
            spec.schema as
              | { readonly element?: { readonly type?: unknown } }
              | undefined
          )?.element?.type === 'string'
            ? (spec.schema as { readonly element: { readonly type: string } })
                .element.type
            : undefined) ??
          (typeof handle.key === 'string' ? handle.key : undefined);
        if (!nodeType) continue;
        let resolvedFormats: unknown = spec.formats;
        if (typeof resolvedFormats === 'function') {
          try {
            resolvedFormats = (
              resolvedFormats as (ctx: Record<string, unknown>) => unknown
            )({
              defineFormats: <T>(x: T) => x,
              schema: { type: nodeType },
            });
          } catch {
            resolvedFormats = undefined;
          }
        }
        if (!resolvedFormats || typeof resolvedFormats !== 'object') continue;
        const docxFormat = (resolvedFormats as Record<string, unknown>).docx;
        const encode =
          docxFormat && typeof docxFormat === 'object'
            ? (docxFormat as { readonly encode?: unknown }).encode
            : undefined;
        if (typeof encode !== 'function') continue;
        map.set(nodeType, (node) => {
          const inst = ed.plugin?.(handle);
          const pluginState =
            inst?.installed && typeof inst.store?.get === 'function'
              ? (inst.store.get() ?? {})
              : {};
          return (encode as (ctx: Record<string, unknown>) => unknown)({
            node,
            pluginState,
          });
        });
      }
      return map.size > 0 ? map : null;
    } catch {
      return null;
    }
  };

  const databaseSnapshots = readDatabaseSnapshots();
  const docxEncoders = readPluginDocxEncoders();
  let flattenedFieldCount = 0;
  const countFlattenedFields = (nodes: readonly Descendant[]): void => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (node.type === 'field') {
        const rawInstruction = (node as Record<string, unknown>)
          .wordInstruction;
        if (
          typeof rawInstruction !== 'string' ||
          rawInstruction.trim().length === 0
        ) {
          flattenedFieldCount += 1;
        }
      }
      if (node.children.length > 0) countFlattenedFields(node.children);
    }
  };
  countFlattenedFields(projected.children);
  if (flattenedFieldCount > 0) {
    const fieldMessage =
      'Word keeps each field answer and drops its name and settings.';
    warnings.push({
      code: 'property-dropped',
      count: flattenedFieldCount,
      feature: 'field',
      impact: 'lossy',
      message: fieldMessage,
      severity: 'warning',
    });
    if (lossPolicy === 'reject') {
      errors.push({
        code: 'lossy-content',
        feature: 'field',
        impact: 'lossy',
        message: fieldMessage,
        severity: 'error',
      });
    }
  }

  const pageSection = buildDocxPageSection(options);
  const xml = exportDocxXml(projected, {
    commentSpans,
    ...(databaseSnapshots ? { databaseSnapshots } : {}),
    ...(docxEncoders ? { docxEncoders } : {}),
    ...(options?.getAuthor ? { getAuthor: options.getAuthor } : {}),
    hyperlinks,
    images: exportedImages,
    ...(pageSection ? { pageSection } : {}),
    ...(options?.projection ? { projection: options.projection } : {}),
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
    return Object.freeze({
      diagnostics: Object.freeze([
        errors[0],
        ...errors.slice(1),
        ...warnings,
      ] as const),
      ok: false as const,
    });
  }

  const commentParts =
    exportedCommentEntries.length > 0
      ? buildCommentsXmlParts(exportedCommentEntries)
      : null;
  const finalXml =
    retainedSource && !pageSection
      ? preserveSourceSectPr(xml, retainedSource.documentXml)
      : xml;
  const bytes = retainedSource
    ? patchRetainedDocxBytes(
        retainedSource,
        finalXml,
        options?.styles !== undefined ? buildStylesXml(options.styles) : null,
        hyperlinks,
        commentParts?.commentsXml ?? null,
        commentParts?.commentsExtXml ?? null,
        exportedImages
      )
    : buildOpcDocxBytes(
        finalXml,
        buildStylesXml(options?.styles),
        hyperlinks,
        commentParts?.commentsXml ?? null,
        commentParts?.commentsExtXml ?? null,
        exportedImages
      );
  const blobPart = new Uint8Array(bytes.byteLength);
  blobPart.set(bytes);
  const blob = new Blob([blobPart], { type: DOCX_MIME_TYPE });

  return Object.freeze({
    blob,
    bytes,
    diagnostics: Object.freeze(warnings),
    ok: true,
    xml: finalXml,
  });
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
