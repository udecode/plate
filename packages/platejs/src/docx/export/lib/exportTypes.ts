import type { Plugin } from '../../../core';
import type {
  Margins,
  PageLineNumbersConfig,
  PageSize,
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
import type { DocxBlobSource } from './outputSafety';
import type { createReviewProjection } from './reviewProjection';
import type {
  DocxCalloutVariantStyle,
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './wordStyles';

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

/** Options for exporting a Plate editor or document to DOCX. */
export type DocxExportOptions = Readonly<{
  allowRemoteImages?: boolean;
  blobs?: DocxBlobSource;
  comments?: readonly DocxComment[];
  fontFamily?: string;
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
  includeInk?: boolean;
  lineNumbers?: PageLineNumbersConfig;
  lossPolicy?: 'allow' | 'reject';
  margins?: Margins;
  orientation?: 'landscape' | 'portrait';
  pageNumber?: boolean;
  pageSize?: PageSize;
  projection: 'accepted' | 'proposed' | 'review';
  renderMathML?: (
    latex: string,
    options: {
      displayMode: boolean;
      output: 'mathml';
      strict: false;
      throwOnError: true;
    }
  ) => string | Promise<string>;
  signal?: AbortSignal;
  source?: DocxSource | null;
  styles?: DocxExportStyles;
  title?: string;
  watermark?: PageWatermarkConfig;
}>;

/** Options for exporting a standalone Plate document value to DOCX. */
export type DocxDocumentExportOptions = DocxExportOptions &
  Readonly<{ plugins: readonly Plugin[]; schema?: EditorApplicationSchema }>;

/** Result of exporting a Plate editor or document to DOCX. */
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
  document: EditorDocumentValue;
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
