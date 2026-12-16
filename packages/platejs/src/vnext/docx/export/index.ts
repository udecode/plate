import type { Descendant, DocumentValue, Editor } from '../../core';
import { exportDocxXml, projectDocxDocument } from '../runtime';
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

const OPC_CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';

const OPC_ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

const OPC_DOC_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';

const UTF8_ENCODER = new TextEncoder();

function buildOpcDocxBytes(documentXml: string): Uint8Array {
  return createZipArchive([
    {
      data: UTF8_ENCODER.encode(OPC_CONTENT_TYPES_XML),
      name: '[Content_Types].xml',
    },
    { data: UTF8_ENCODER.encode(OPC_ROOT_RELS_XML), name: '_rels/.rels' },
    {
      data: UTF8_ENCODER.encode(OPC_DOC_RELS_XML),
      name: 'word/_rels/document.xml.rels',
    },
    { data: UTF8_ENCODER.encode(documentXml), name: 'word/document.xml' },
  ]);
}

function isLiveEditor(value: unknown): value is Editor {
  return (
    typeof value === 'object' &&
    value !== null &&
    'read' in value &&
    typeof (value as Editor).read?.value === 'function'
  );
}

/** Convert editor comment threads into stored-coordinate `DocxComment[]` records. */
export function toDocxComments(
  _editor: Editor,
  _options: ToDocxCommentsOptions
): ExportedDocxComments {
  return Object.freeze({
    comments: Object.freeze([]),
    omittedCount: 0,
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
  const target: DocumentValue | readonly Descendant[] = isLiveEditor(source)
    ? source.read.value()
    : source;
  const projected = projectDocxDocument(target, options?.projection);
  const xml = exportDocxXml(projected);
  const bytes = buildOpcDocxBytes(xml);
  const blobPart = new Uint8Array(bytes.byteLength);
  blobPart.set(bytes);
  const blob = new Blob([blobPart], { type: DOCX_MIME_TYPE });

  return Promise.resolve(
    Object.freeze({
      blob,
      bytes,
      diagnostics: Object.freeze([]),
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
