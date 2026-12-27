import type { Plugin } from '../../../core';
import type {
  PageLineNumbersConfig,
  PageWatermarkConfig,
} from '../../internal/pageLayout';
import {
  cloneEditorJsonValue,
  type CompiledEditorSchema,
  type DocxAuthoredProjectionDiagnostic as AuthoredProjectionDiagnostic,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  type NativeAuthoredDocumentCapability,
} from '../../internal/plateAdapter.internal';
import type { DocxSource } from '../../internal/source';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxWarningDiagnostic,
} from '../../internal/types';
import type { Margins, PageSize } from './ooxmlPageContext.internal';
import type { DocxBlobSource } from './outputSafety';
import type { createReviewProjection } from './reviewProjection';
import type {
  DocxCalloutVariantStyle,
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './styles';

export type {
  DocxBlobSource,
  DocxCalloutVariantStyle,
  DocxComment,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
  DocxWarningDiagnostic,
  Margins,
  PageSize,
};

/** Options for converting one captured editor document to DOCX. */
export type DocxExportOptions = Readonly<{
  /**
   * Fetch public HTTP(S) images on standard ports (80/443) during export,
   * rejecting private, loopback, link-local, or invalid redirect destinations
   * and capping each image at 5 MiB. Node runtimes resolve DNS and pin
   * connections to validated public IPs; browser exports omit redirecting
   * image URLs because `redirect: 'manual'` hides cross-origin redirect
   * targets, and non-Node server runtimes cannot perform in-process DNS
   * pinning.
   *
   * @default false
   */
  allowRemoteImages?: boolean;
  /** Optional content-addressed blob store reader resolving `blob:<sha256>` images during export. */
  blobs?: DocxBlobSource;
  /** Word comments whose ranges address the editor's stored document. */
  comments?: readonly DocxComment[];
  /**
   * Font family for the document body. Passing it rebuilds an unchanged
   * `source` instead of returning its original file. Overridden by
   * `styles.body.run.fontFamily` when both are provided.
   */
  fontFamily?: string;
  /**
   * Resolve display name and optional initials for a tracked-change author
   * `userId`. Used for `w:author` attributes and `word/people.xml`. Falls back
   * to raw `userId` when omitted or when the callback returns `null`,
   * `undefined`, or a blank name.
   */
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
  /**
   * Embed live ink annotations as passive PNG drawings after their anchored
   * paragraphs when `BaseInkPlugin` is installed. Setting it to `true`
   * rebuilds an unchanged `source`.
   *
   * @default false
   */
  includeInk?: boolean;
  /**
   * `reject` fails the export when content would be dropped, such as an image
   * DOCX cannot embed, an unmapped element or mark, or a comment without a
   * representable range; `allow` returns the file with warnings. A removed link
   * destination keeps its text, and named roots, metadata and other properties
   * DOCX cannot represent are warnings under both policies.
   *
   * @default 'reject'
   */
  lossPolicy?: 'allow' | 'reject';
  /**
   * Legal line numbering written as `w:lnNumType` on every section when
   * `enabled`. Setting it rebuilds an unchanged `source`.
   */
  lineNumbers?: PageLineNumbersConfig;
  /** Page margins in twips (twentieths of a point) or CSS unit strings (`px`, `pt`, `in`, `cm`, `mm`). */
  margins?: Margins;
  /** Page orientation. @default 'portrait' */
  orientation?: 'landscape' | 'portrait';
  /**
   * Number the pages in a footer, left-aligned in the document font. Setting
   * it to `true` rebuilds an unchanged `source`. The page-number footer
   * replaces the source's default footer and fills its empty first-page and
   * even-page footers.
   *
   * @default false
   */
  pageNumber?: boolean;
  /** Page dimensions in twips (twentieths of a point) or CSS unit strings (`px`, `pt`, `in`, `cm`, `mm`). */
  pageSize?: PageSize;
  /** Visible document projection to export. */
  projection: 'accepted' | 'proposed' | 'review';
  /** Convert TeX to MathML for native Word equations. Pass KaTeX's renderToString or omit to preserve TeX as text. */
  renderMathML?: (
    latex: string,
    options: {
      displayMode: boolean;
      output: 'mathml';
      strict: false;
      throwOnError: true;
    }
  ) => string | Promise<string>;
  /** Cooperative cancellation signal. */
  signal?: AbortSignal;
  /**
   * Retained import source used for exact or source-aware export. `null`, as
   * returned for a package exact reuse does not admit, generates the document
   * from editor content.
   */
  source?: DocxSource | null;
  /**
   * Optional typed visual style preset applied over neutral Word defaults.
   * Passing it rebuilds an unchanged `source` instead of returning its
   * original file.
   */
  styles?: DocxExportStyles;
  /** Document metadata title. */
  title?: string;
  /**
   * Text watermark written as Word's VML watermark shape into every header
   * part when `enabled` with non-blank `text`, adding a default header where
   * a section has none. Setting it rebuilds an unchanged `source`.
   */
  watermark?: PageWatermarkConfig;
}>;

/** Options for detached `exportDocx(document, options)` without a live editor. */
export type DocxDocumentExportOptions = DocxExportOptions &
  Readonly<{
    /** Plugins whose schema and `formats.docx` mappings compile this export. */
    plugins: readonly Plugin[];
    /** Optional application schema override matching the stored document. */
    schema?: EditorApplicationSchema;
  }>;

/** Result returned by `exportDocx`. */
export type DocxExportResult =
  | Readonly<{
      blob: Blob;
      diagnostics: readonly DocxWarningDiagnostic[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
      ok: false;
    }>;

export type DocxExportFailure = Extract<DocxExportResult, { ok: false }>;

export type CapturedOutputOptions = Readonly<{
  allowRemoteImages: boolean;
  blobs: DocxBlobSource | undefined;
  fontFamily: string | undefined;
  getAuthor:
    | ((userId: string) => DocxCommentAuthor | null | undefined)
    | undefined;
  includeInk: boolean;
  lineNumbers: PageLineNumbersConfig | undefined;
  lossPolicy: 'allow' | 'reject';
  margins: Margins | undefined;
  orientation: 'landscape' | 'portrait' | undefined;
  pageNumber: boolean;
  pageSize: PageSize | undefined;
  projection: DocxExportOptions['projection'];
  renderMathML: DocxExportOptions['renderMathML'];
  signal: AbortSignal | undefined;
  source: DocxSource | null | undefined;
  styles: DocxExportStyles | undefined;
  title: string | undefined;
  watermark: PageWatermarkConfig | undefined;
}>;

export type CapturedExportSnapshot = Readonly<{
  diagnostics: readonly AuthoredProjectionDiagnostic[];
  /** The document the export renders. */
  document: EditorDocumentValue;
  /** The editor's document, review marks included. */
  stored: EditorDocumentValue;
}>;

export type ExportCapture = Readonly<{
  comments: readonly DocxComment[];
  diagnostics: readonly DocxDiagnostic[];
  document: EditorDocumentValue;
  locationMapForRoot?: ReturnType<
    NativeAuthoredDocumentCapability['projectLocationMap']
  > | null;
  review: ReturnType<typeof createReviewProjection> | undefined;
  snapshot: CapturedExportSnapshot;
}>;

export type ExportCaptureContext = Readonly<{
  authored: NativeAuthoredDocumentCapability | undefined;
  compiledSchema: CompiledEditorSchema;
  detached: boolean;
  schema: EditorStateSchemaApi;
}>;

export const snapshotOutputOptions = (
  options: DocxExportOptions
): CapturedOutputOptions =>
  Object.freeze({
    allowRemoteImages: options.allowRemoteImages === true,
    blobs: options.blobs,
    fontFamily: options.fontFamily,
    getAuthor: options.getAuthor,
    includeInk: options.includeInk === true,
    lineNumbers: options.lineNumbers?.enabled
      ? Object.freeze({ ...options.lineNumbers })
      : undefined,
    lossPolicy: options.lossPolicy ?? 'reject',
    margins:
      options.margins === undefined
        ? undefined
        : Object.freeze({ ...options.margins }),
    orientation: options.orientation,
    pageNumber: options.pageNumber === true,
    pageSize:
      options.pageSize === undefined
        ? undefined
        : Object.freeze({ ...options.pageSize }),
    projection: options.projection,
    renderMathML: options.renderMathML,
    signal: options.signal,
    source: options.source,
    styles:
      options.styles === undefined
        ? undefined
        : cloneEditorJsonValue(options.styles),
    title: options.title,
    watermark:
      options.watermark?.enabled && options.watermark.text.trim()
        ? Object.freeze({ ...options.watermark })
        : undefined,
  });
