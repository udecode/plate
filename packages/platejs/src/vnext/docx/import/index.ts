import type { Descendant, DocumentValue, Editor } from '../../core';
import { importDocxHtml } from '../runtime';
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

async function decodeDocxSourceText(
  source: ArrayBuffer | Blob | string | Uint8Array
): Promise<string> {
  if (typeof source === 'string') return source;
  if (source instanceof Uint8Array) return new TextDecoder().decode(source);
  if (source instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(source));
  }
  return source.text();
}

/** Import a bounded DOCX source into a Plate document value. */
export async function importDocx<const TRetainSource extends boolean = false>(
  source: ArrayBuffer | Blob | string | Uint8Array,
  options?: DocxImportOptions<TRetainSource>
): Promise<DocxImportResult<TRetainSource>> {
  if (options?.signal?.aborted) {
    throw options.signal.reason ?? new Error('DOCX import aborted.');
  }
  const text = await decodeDocxSourceText(source);
  const value = importDocxHtml(text);
  const base = {
    comments: Object.freeze([] as DocxComment[]),
    diagnostics: Object.freeze([] as DocxWarningDiagnostic[]),
    document: { children: value },
    ok: true as const,
    value,
    ...(options?.retainSource ? { source: new DocxSource() } : {}),
  };

  return Object.freeze(base);
}
