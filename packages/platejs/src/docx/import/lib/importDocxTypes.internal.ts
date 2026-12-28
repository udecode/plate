import type {
  Descendant,
  Plugin,
  Point,
  Range,
  SchemaIdentity,
} from '../../../core';
import type {
  DocxFormatDiagnosticInput,
  DocxImportBlock,
  DocxImportInline,
  DocxImportNodeKind,
  DocxMarkDecodeContext,
  DocxPropertyDecodeContext,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import type {
  PageLineNumbersConfig,
  PageWatermarkConfig,
} from '../../internal/pageLayout';
import type {
  CompiledEditorSchema,
  createPluginFormatOperationContext,
  EditorApplicationSchema,
  EditorDocumentValue,
  EditorStateSchemaApi,
  Value,
} from '../../internal/plateAdapter.internal';
import type { DocxSource } from '../../internal/source';
import type { DocxSourceEnvelope } from '../../internal/sourceEnvelope';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxWarningDiagnostic,
} from '../../internal/types';
import type { CollectedWordRevision, WordBlockNode } from './readWordTypes';
import type { DecodedStoryResult } from './reviewRestore';
import type { ElementDecoderEntry } from './verifyRestoredReview';

/** Structural content-addressed blob sink satisfied by `BlobStore` (`platejs/workspace`). */
export type DocxBlobSink = Readonly<{
  put: (
    bytes: Uint8Array,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<Readonly<{ uri: string }>>;
}>;

/** Options controlling strict DOCX import, loss policy, limits, and source retention. */
export type DocxImportOptions<TRetainSource extends boolean = false> =
  Readonly<{
    /**
     * Byte threshold above which admitted raster images offload to `blobs` instead of inlining as `data:` URLs.
     * Defaults to `0` when `blobs` is provided so all admitted images stay off-doc (with a 1 MiB aggregate inline cap when > 0).
     */
    blobInlineThresholdBytes?: number;
    /** Optional content-addressed blob store sink offloading imported raster images to `blob:<sha256>` URIs. */
    blobs?: DocxBlobSink;
    /**
     * Resolve display name and optional initials for a Plate `userId` when
     * verifying tracked-change author bindings in `customXml/item1.xml` against
     * visible Word `w:author` names. Falls back to raw `userId` when omitted or
     * when the callback returns `null`, `undefined`, or a blank name.
     */
    getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
    limits?: Partial<DocxImportLimits>;
    lossPolicy?: 'allow' | 'reject';
    plugins: readonly Plugin[];
    schema?: EditorApplicationSchema;
    signal?: AbortSignal;
  }> &
    ([TRetainSource] extends [true]
      ? Readonly<{
          /**
           * Retain the admitted package and import correspondence for later
           * export. `source` is null when a part falls outside the passive
           * vocabulary exact reuse admits; a `source-unavailable` warning
           * names it.
           */
          retainSource: true;
        }>
      : Readonly<{
          /**
           * Retain the admitted package and import correspondence for later
           * export. `source` is null when a part falls outside the passive
           * vocabulary exact reuse admits; a `source-unavailable` warning
           * names it.
           */
          retainSource?: TRetainSource;
        }>);

export type DocxImportFailure = Readonly<{
  diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
  ok: false;
}>;

/** View-level page chrome read from Word section and header markup. */
export type DocxImportPageChrome = Readonly<{
  /** Section line numbering (`w:lnNumType`). */
  lineNumbers?: PageLineNumbersConfig;
  /** Word text watermark (`PowerPlusWaterMarkObject` header shape). */
  watermark?: PageWatermarkConfig;
}>;

type DocxImportSuccess<
  TRetainSource extends boolean,
  V extends Value,
> = Readonly<{
  comments: readonly DocxComment[];
  diagnostics: readonly DocxWarningDiagnostic[];
  document: EditorDocumentValue<V>;
  ok: true;
  /** Present when page layout import found line numbering or a watermark. */
  pageChrome?: DocxImportPageChrome;
}> &
  (TRetainSource extends true ? Readonly<{ source: DocxSource | null }> : {});

export type DocxImportOutcome<TRetainSource extends boolean, V extends Value> =
  | DocxImportFailure
  | DocxImportSuccess<TRetainSource, V>;

/** Discriminated result returned by `importDocx` with document, comments, and diagnostics. */
export type DocxImportResult<TRetainSource extends boolean = false> =
  DocxImportOutcome<TRetainSource, Value>;

export type DocxSchemaRepairDiagnostic = Extract<
  DocxDiagnostic,
  { code: 'schema-repair' }
>;

export type BoundedDocxImportOutcome<V extends Value> =
  | DocxImportFailure
  | (DocxImportSuccess<false, V> & Readonly<{ envelope?: DocxSourceEnvelope }>);

export type MarkDecoderEntry = Readonly<{
  decode: (context: DocxMarkDecodeContext) => unknown;
  key: string;
  mark: keyof DocxRunMarks;
  owner: string;
}>;

export type PropertyDecoderEntry = Readonly<{
  decode: (context: DocxPropertyDecodeContext) => unknown;
  key: string;
  owner: string;
}>;

export type FormatOperationContext = ReturnType<
  ReturnType<typeof createPluginFormatOperationContext>
>;

export type DroppedPropertiesMap = Map<
  string,
  { count: number; message: string }
>;

export type DocxFormatReporter = Readonly<{
  makeReport: () => (input: DocxFormatDiagnosticInput) => void;
  recordDroppedProp: (feature: string, message?: string) => void;
}>;

export type TryDecodeElement = (
  kind: DocxImportNodeKind,
  run: (
    decoder: ElementDecoderEntry
  ) => Descendant | readonly Descendant[] | null | undefined,
  predicate?: (decoder: ElementDecoderEntry) => boolean
) =>
  | Readonly<{
      decoded: Descendant | readonly Descendant[] | null;
      decoder: ElementDecoderEntry;
    }>
  | undefined;

export type DecodeDocxNode = (
  node: DocxImportBlock | DocxImportInline,
  options?: Readonly<{
    decodeBlocks?: (items: readonly DocxImportBlock[]) => Descendant[];
    decodeInlines?: (items: readonly DocxImportInline[]) => Descendant[];
    predicate?: (decoder: ElementDecoderEntry) => boolean;
    report?: (input: DocxFormatDiagnosticInput) => void;
  }>
) =>
  | Readonly<{
      decoded: Descendant | readonly Descendant[] | null;
      decoder: ElementDecoderEntry;
    }>
  | undefined;

export type DocxStoryDecodeOptions = Readonly<{
  consumedInventoryStarts?: Set<number>;
  diagnostics: DocxDiagnostic[];
  droppedProperties: DroppedPropertiesMap;
  isCommentsStory?: boolean;
  mode: 'proposed' | 'review';
  part: string;
  revisions: readonly CollectedWordRevision[];
  selectedRevisionIds: ReadonlySet<string>;
}>;

export type DocxStoryTargetContext = Readonly<{
  compiled: CompiledEditorSchema;
  defaultBlockType: string;
  editorSchema: EditorStateSchemaApi;
  elementDecoders: ReadonlyMap<DocxImportNodeKind, ElementDecoderEntry[]>;
  markDecoders: ReadonlyMap<keyof DocxRunMarks, MarkDecoderEntry[]>;
  propertyDecoders: readonly PropertyDecoderEntry[];
  readFormatContext: (ownerName: string) => FormatOperationContext;
  tryDecodeElement: TryDecodeElement;
}>;

export type DocxImportTarget<V extends Value> = Readonly<{
  abortError: () => Error;
  assertDocument: (document: EditorDocumentValue) => void;
  decidesTo: (
    review: EditorDocumentValue,
    proposed: EditorDocumentValue
  ) => boolean;
  verifyRestoredReview: (
    review: EditorDocumentValue,
    proposed: EditorDocumentValue,
    nativeReview: EditorDocumentValue,
    nativeRawReview: EditorDocumentValue,
    wordRevisionAuthors: ReadonlySet<string>,
    hasUnbackedPendingMarks: boolean,
    hasReviewBindings: boolean,
    resolveAuthorName?: (userId: string) => string
  ) => boolean;
  decodeStory: (
    blocks: readonly WordBlockNode[],
    options: DocxStoryDecodeOptions
  ) => DecodedStoryResult;
  decodeFootnoteDefinition: (
    ref: string,
    children: readonly Descendant[],
    diagnostics: DocxDiagnostic[],
    droppedProperties: DroppedPropertiesMap,
    part: string
  ) => readonly Descendant[];
  defaultBlockType: string;
  fitReportedDocument: (
    document: EditorDocumentValue,
    endpoints?: ReadonlyMap<string, Readonly<{ end?: Point; start?: Point }>>,
    forceMintIds?: boolean
  ) => Readonly<{
    commentRanges: ReadonlyMap<string, Range>;
    document: EditorDocumentValue<V>;
    repairs: readonly DocxSchemaRepairDiagnostic[];
  }>;
  hasAuthored: boolean;
  hasFootnotes: boolean;
  hasMention: boolean;
  hasPageBreak: boolean;
  hasPageLayout: boolean;
  hasTable: boolean;
  hasToc: boolean;
  hasWordField: boolean;
  repairDocument: <D extends EditorDocumentValue>(
    document: D,
    commentRanges?: ReadonlyMap<string, Range>
  ) => Readonly<{
    commentRanges: ReadonlyMap<string, Range>;
    document: D;
  }>;
  schemaIdentity: SchemaIdentity;
}>;
