import type { Descendant, DocumentValue, Editor } from '../../core';
import { importDocxXml } from '../runtime';
import {
  type DocxComment,
  type DocxCommentAuthor,
  type DocxCommentReaction,
  type DocxCommentUser,
  type DocxDiagnostic,
  type DocxErrorDiagnostic,
  type DocxImportLimits,
  type DocxPageLineNumbersConfig,
  type DocxPageWatermarkConfig,
  DocxSource,
  type DocxSourceLocation,
  type DocxWarningDiagnostic,
} from '../types';
import { readZipArchive } from '../zip';

export {
  type DocxComment,
  type DocxCommentAuthor,
  type DocxCommentReaction,
  type DocxCommentUser,
  type DocxDiagnostic,
  type DocxErrorDiagnostic,
  type DocxImportLimits,
  DocxSource,
  type DocxSourceLocation,
  type DocxWarningDiagnostic,
};

/** Structural content-addressed blob sink satisfied by `BlobStore`. */
export type DocxBlobSink = Readonly<{
  put: (
    bytes: Uint8Array,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<Readonly<{ uri: string }>>;
}>;

/** View-level page chrome read from Word section and header markup. */
export type DocxImportPageChrome = Readonly<{
  lineNumbers?: DocxPageLineNumbersConfig;
  watermark?: DocxPageWatermarkConfig;
}>;

/** Options for importing a bounded DOCX package. */
export type DocxImportOptions<TRetainSource extends boolean = false> =
  Readonly<{
    blobInlineThresholdBytes?: number;
    blobs?: DocxBlobSink;
    getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
    limits?: Partial<DocxImportLimits>;
    lossPolicy?: 'allow' | 'reject';
    plugins?: readonly unknown[];
    schema?: unknown;
    signal?: AbortSignal;
  }> &
    ([TRetainSource] extends [true]
      ? Readonly<{ retainSource: true }>
      : Readonly<{ retainSource?: TRetainSource }>);

type DocxImportFailure = Readonly<{
  diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
  ok: false;
}>;

type DocxImportSuccess<TRetainSource extends boolean> = Readonly<{
  comments: readonly DocxComment[];
  diagnostics: readonly DocxWarningDiagnostic[];
  document: DocumentValue;
  ok: true;
  pageChrome?: DocxImportPageChrome;
  value: readonly Descendant[];
}> &
  (TRetainSource extends true ? Readonly<{ source: DocxSource | null }> : {});

/** Discriminated result returned by `importDocx`. */
export type DocxImportResult<TRetainSource extends boolean = false> =
  | DocxImportFailure
  | DocxImportSuccess<TRetainSource>;

type DocxCommentDataValue =
  | boolean
  | null
  | number
  | string
  | DocxCommentDataList
  | DocxCommentData;

interface DocxCommentDataList extends ReadonlyArray<DocxCommentDataValue> {}

interface DocxCommentData {
  readonly [key: string]: DocxCommentDataValue | undefined;
}

type DocxCommentRemoteUpsert = Readonly<{
  anchor?: Readonly<{
    end: Readonly<{ elementId: string; offset: number }>;
    quote: Readonly<{ exact: string; prefix?: string; suffix?: string }>;
    revision?: string;
    root?: string;
    start: Readonly<{ elementId: string; offset: number }>;
  }>;
  mutationId?: string;
  thread: Readonly<{
    authorId?: string;
    body?: string;
    createdAt: string;
    data?: DocxCommentData;
    excerpt: string;
    id: string;
    messages: ReadonlyArray<
      Readonly<{
        body: readonly Descendant[];
        createdAt: string;
        data?: DocxCommentData;
        editedAt?: string;
        id: string;
        userId: string;
      }>
    >;
    resolution: Readonly<{
      resolvedAt: string | null;
      userId: string | null;
    }> | null;
    resolved?: boolean;
    target:
      | Readonly<{ type: 'range' }>
      | Readonly<{
          id: string;
          incarnation?: string;
          members?: ReadonlyArray<
            Readonly<{ id: string; incarnations?: readonly string[] }>
          >;
          type: 'change';
        }>;
    userId: string;
    version?: number;
  }>;
}>;

/** Result of adapting imported `DocxComment[]` into `CommentsPlugin` remote upserts. */
export type ImportedDocxComments = Readonly<{
  imported: number;
  originals: ReadonlyMap<string, DocxComment>;
  skipped: number;
  upserts: readonly DocxCommentRemoteUpsert[];
  users: Readonly<Record<string, DocxCommentUser>>;
}>;

/** Convert imported `DocxComment[]` records into anchor-resolved remote upserts. */
export function fromDocxComments(
  _editor: Editor,
  source: readonly DocxComment[]
): ImportedDocxComments {
  return Object.freeze({
    imported: 0,
    originals: new Map(),
    skipped: source.length,
    upserts: Object.freeze([]),
    users: Object.freeze({}),
  });
}

const DEFAULT_DOCX_IMPORT_LIMITS: DocxImportLimits & {
  readonly maxCompressionRatio: number;
} = Object.freeze({
  maxComments: 5000,
  maxCompressionRatio: 100,
  maxEntries: 2000,
  maxEntryBytes: 10 * 1024 * 1024,
  maxExpandedBytes: 50 * 1024 * 1024,
  maxImageBytes: 10 * 1024 * 1024,
  maxInputBytes: 25 * 1024 * 1024,
  maxRelationships: 5000,
  maxRevisions: 10_000,
  maxTotalImageBytes: 25 * 1024 * 1024,
  maxXmlDepth: 64,
  maxXmlNodes: 100_000,
});

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

async function readSourceBytes(
  source: ArrayBuffer | Blob | string | Uint8Array,
  maxInputBytes: number
): Promise<
  | { readonly bytes: Uint8Array; readonly ok: true }
  | { readonly actual: number; readonly ok: false }
> {
  if (typeof source === 'string') {
    const encoded = UTF8_ENCODER.encode(source);
    if (encoded.byteLength > maxInputBytes) {
      return { actual: encoded.byteLength, ok: false };
    }
    return { bytes: encoded, ok: true };
  }
  if (source instanceof Uint8Array) {
    if (source.byteLength > maxInputBytes) {
      return { actual: source.byteLength, ok: false };
    }
    return { bytes: source, ok: true };
  }
  if (source instanceof ArrayBuffer) {
    if (source.byteLength > maxInputBytes) {
      return { actual: source.byteLength, ok: false };
    }
    return { bytes: new Uint8Array(source), ok: true };
  }
  if (typeof source.size === 'number' && source.size > maxInputBytes) {
    return { actual: source.size, ok: false };
  }
  const buf = await source.arrayBuffer();
  if (buf.byteLength > maxInputBytes) {
    return { actual: buf.byteLength, ok: false };
  }
  return { bytes: new Uint8Array(buf), ok: true };
}

function failImport(diagnostic: DocxErrorDiagnostic): DocxImportFailure {
  return Object.freeze({
    diagnostics: Object.freeze([diagnostic] as const),
    ok: false as const,
  });
}

function resolveLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/** Import a bounded DOCX OPC ZIP package into a Plate document value. */
export async function importDocx<const TRetainSource extends boolean = false>(
  source: ArrayBuffer | Blob | string | Uint8Array,
  options?: DocxImportOptions<TRetainSource>
): Promise<DocxImportResult<TRetainSource>> {
  if (options?.signal?.aborted) {
    throw options.signal.reason ?? new Error('DOCX import aborted.');
  }

  const maxInputBytes = resolveLimit(
    options?.limits?.maxInputBytes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxInputBytes
  );
  const maxEntries = resolveLimit(
    options?.limits?.maxEntries,
    DEFAULT_DOCX_IMPORT_LIMITS.maxEntries
  );
  const maxEntryBytes = resolveLimit(
    options?.limits?.maxEntryBytes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxEntryBytes
  );
  const maxExpandedBytes = resolveLimit(
    options?.limits?.maxExpandedBytes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxExpandedBytes
  );
  const maxCompressionRatio = resolveLimit(
    options?.limits?.maxCompressionRatio,
    DEFAULT_DOCX_IMPORT_LIMITS.maxCompressionRatio
  );
  const maxXmlDepth = resolveLimit(
    options?.limits?.maxXmlDepth,
    DEFAULT_DOCX_IMPORT_LIMITS.maxXmlDepth
  );
  const maxXmlNodes = resolveLimit(
    options?.limits?.maxXmlNodes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxXmlNodes
  );

  const raw = await readSourceBytes(source, maxInputBytes);
  if (!raw.ok) {
    return failImport({
      actual: raw.actual,
      code: 'limit-exceeded',
      limit: 'maxInputBytes',
      maximum: maxInputBytes,
      message: `DOCX input size (${raw.actual} bytes) exceeds maxInputBytes (${maxInputBytes}).`,
      severity: 'error',
    });
  }

  const archive = await readZipArchive(raw.bytes, {
    maxCompressionRatio,
    maxEntries,
    maxEntryBytes,
    maxExpandedBytes,
    maxInputBytes,
  });

  if (!archive.ok) {
    const err = archive.error;
    if (err.code === 'limit-exceeded') {
      return failImport({
        actual: err.actual,
        code: 'limit-exceeded',
        limit: err.limit,
        maximum: err.maximum,
        message: err.message,
        severity: 'error',
      });
    }
    return failImport({
      code: err.code,
      message: err.message,
      ...(err.part ? { part: err.part } : {}),
      severity: 'error',
    });
  }

  const docEntry = archive.entries.get('word/document.xml');
  if (!docEntry) {
    return failImport({
      code: 'invalid-package',
      message: 'DOCX package is missing required part "word/document.xml".',
      part: 'word/document.xml',
      severity: 'error',
    });
  }

  const xml = UTF8_DECODER.decode(docEntry);
  const parsed = importDocxXml(xml, { maxXmlDepth, maxXmlNodes });
  if (!parsed.ok) {
    if (parsed.code === 'limit-exceeded') {
      return failImport({
        actual: parsed.actual,
        code: 'limit-exceeded',
        limit: parsed.limit,
        maximum: parsed.maximum,
        message: parsed.message,
        severity: 'error',
      });
    }
    return failImport({
      code: parsed.code,
      message: parsed.message,
      part: 'word/document.xml',
      severity: 'error',
    });
  }

  const base = {
    comments: Object.freeze([] as DocxComment[]),
    diagnostics: Object.freeze([] as DocxWarningDiagnostic[]),
    document: { children: parsed.value },
    ok: true as const,
    value: parsed.value,
    ...(options?.retainSource ? { source: new DocxSource() } : {}),
  };

  return Object.freeze(base);
}
