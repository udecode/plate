import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { EditorJsonValue } from '../../interfaces/json';
import type { DocId, DocSummary, ShapeFilter, Workspace } from '../types';

/** Scalar value bound into or returned from `SqliteQueryDriver`. */
export type SqliteValue = Uint8Array | number | string | null;

/** Generic row returned by `SqliteQueryDriver.query`. */
export type SqliteRow = Readonly<Record<string, SqliteValue>>;

/** Single parameterized SQLite statement (never multi-statement SQL). */
export type SqliteStatement = Readonly<{
  params?: readonly SqliteValue[];
  sql: string;
}>;

/**
 * Runtime-neutral SQLite driver port supporting Electron (`better-sqlite3`), Bun (`bun:sqlite`),
 * Web OPFS (`wa-sqlite` AccessHandlePoolVFS), mobile (`expo-sqlite` / `op-sqlite`),
 * Cloudflare Durable Object SQLite, and Cloudflare D1.
 */
export type SqliteQueryDriver = Readonly<{
  /**
   * Optional atomic batch executor.
   * Implement this for runtimes that forbid SQL `BEGIN`/`COMMIT` (Cloudflare D1, DO SQLite)
   * or expose native transaction helpers (`better-sqlite3`, `bun:sqlite`, `expo-sqlite`).
   * When omitted, the store serializes batches behind an internal write queue with `BEGIN IMMEDIATE`.
   */
  batch?: (statements: readonly SqliteStatement[]) => Promise<void> | void;
  /** Optional driver teardown called when `WorkspaceQueryStore.close()` finishes. */
  close?: () => Promise<void> | void;
  /** Executes a single parameterized DDL or write statement. */
  exec: (sql: string, params?: readonly SqliteValue[]) => Promise<void> | void;
  /** Executes a single parameterized SELECT query and returns all rows. */
  query: <TRow extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<readonly TRow[]> | readonly TRow[];
}>;

/** Allowlisted FTS5 tokenizer presets. */
export type FtsTokenizerSpec = 'porter' | 'trigram' | 'unicode61';

/** Typed JSON1 generated column definition accelerated with a SQLite B-tree index. */
export type GeneratedColumnSpec = Readonly<{
  /** Safe SQL identifier suffix (`[A-Za-z_][A-Za-z0-9_]{0,48}` -> column `gc_<name>`). */
  name: string;
  /** Field path: `'properties.<key>[.<nested>]'` (`docs`) or `'data.<key>[.<nested>]'` (`records`). */
  path: string;
  /** Optional `'virtual'` (default) or `'stored'` generated column storage mode. */
  storage?: 'stored' | 'virtual';
  /** Target derived table. */
  table: 'docs' | 'records';
  /** Strict JSON type projection; mismatched JSON types evaluate to `NULL`. */
  type: 'boolean' | 'number' | 'text';
}>;

/** Extracts plain searchable text from a document for external-content FTS5 indexing. */
export type BodyTextExtractor = (
  document: EditorDocumentValue,
  docId: DocId
) => string;

/** Configuration for `createWorkspaceQueryStore`. */
export type CreateWorkspaceQueryStoreOptions = Readonly<{
  /** Custom plain-text extractor for FTS5 indexing (defaults to walking `.children` and `.roots` text leaves). */
  bodyTextExtractor?: BodyTextExtractor;
  /** Optional version stamp included in `schema_fingerprint` so extractor logic changes trigger clean rebuilds. */
  bodyTextExtractorVersion?: string;
  /** Runtime-neutral SQLite driver instance. */
  driver: SqliteQueryDriver;
  /** Enable external-content FTS5 virtual table and sync triggers (default `true`). */
  fts?: boolean;
  /** Indexed JSON1 generated columns for hot `properties.*` / `data.*` predicates and sorts. */
  generatedColumns?: readonly GeneratedColumnSpec[];
  /** Safe SQLite table prefix (`[A-Za-z_][A-Za-z0-9_]{0,31}`, default `'wq_'`). */
  tablePrefix?: string;
  /** Allowlisted FTS5 tokenizer preset (default `'unicode61'`). */
  tokenizer?: FtsTokenizerSpec;
}>;

/** Structured predicate AST for querying `#1` CRDT records in SQLite. */
export type RecordFilter =
  | Readonly<{
      field: string;
      op: 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: EditorJsonValue;
    }>
  | Readonly<{ field: string; op: 'in'; values: readonly EditorJsonValue[] }>
  | Readonly<{ field: string; op: 'contains'; value: EditorJsonValue }>
  | Readonly<{ field: string; op: 'exists'; value?: boolean }>
  | Readonly<{ filters: readonly RecordFilter[]; op: 'and' | 'or' }>
  | Readonly<{ filter: RecordFilter; op: 'not' }>;

/** Sort directive for `queryDocs` and `queryRecords`. */
export type QuerySortSpec = Readonly<{
  direction?: 'asc' | 'desc';
  field: string;
  nulls?: 'first' | 'last';
}>;

/** Query specification for `WorkspaceQueryStore.queryDocs`. */
export type DocQuerySpec = Readonly<{
  cursor?: string;
  includeTotal?: boolean;
  limit?: number;
  orderBy?: readonly QuerySortSpec[];
  signal?: AbortSignal;
  where?: ShapeFilter;
}>;

/** Keyset-paginated result returned by `WorkspaceQueryStore.queryDocs`. */
export type DocQueryPage = Readonly<{
  items: readonly DocSummary[];
  nextCursor: string | null;
  totalCount?: number;
}>;

/** BM25 column weights for `searchDocs` (`title`, `body`, `tags`, `aliases`). */
export type DocSearchWeights = Readonly<{
  aliases?: number;
  body?: number;
  tags?: number;
  title?: number;
}>;

/** Snippet extraction options for `searchDocs`. */
export type DocSearchSnippetOptions = Readonly<{
  ellipsis?: string;
  highlightEnd?: string;
  highlightStart?: string;
  maxTokens?: number;
}>;

/** Structured XSS-safe snippet segment returned alongside plain `snippet`. */
export type DocSearchSnippetSegment = Readonly<{
  highlight: boolean;
  text: string;
}>;

/** Single ranked BM25 hit returned by `WorkspaceQueryStore.searchDocs`. */
export type DocSearchHit = Readonly<{
  docId: DocId;
  score: number;
  snippet: string;
  snippetSegments: readonly DocSearchSnippetSegment[];
  summary: DocSummary;
}>;

/** Full-text BM25 search specification for `WorkspaceQueryStore.searchDocs`. */
export type DocSearchSpec = Readonly<{
  cursor?: string;
  includeTotal?: boolean;
  limit?: number;
  prefix?: boolean;
  query: string;
  signal?: AbortSignal;
  snippet?: DocSearchSnippetOptions;
  weights?: DocSearchWeights;
  where?: ShapeFilter;
}>;

/** Keyset-paginated BM25 search page returned by `WorkspaceQueryStore.searchDocs`. */
export type DocSearchPage = Readonly<{
  indexGeneration: number;
  items: readonly DocSearchHit[];
  nextCursor: string | null;
  totalCount?: number;
}>;

/** Query specification for `WorkspaceQueryStore.queryRecords`. */
export type RecordQuerySpec = Readonly<{
  cursor?: string;
  docId?: DocId;
  includeTotal?: boolean;
  limit?: number;
  orderBy?: readonly QuerySortSpec[];
  recordSet?: string;
  signal?: AbortSignal;
  where?: RecordFilter;
}>;

/** Single `#1` CRDT record row returned by `WorkspaceQueryStore.queryRecords`. */
export type QueryRecordRow = Readonly<{
  data: Readonly<Record<string, EditorJsonValue>>;
  docId: DocId;
  recordId: string;
  recordSet: string;
}>;

/** Keyset-paginated result returned by `WorkspaceQueryStore.queryRecords`. */
export type RecordQueryPage = Readonly<{
  items: readonly QueryRecordRow[];
  nextCursor: string | null;
  totalCount?: number;
}>;

/** Supported SQL aggregate functions for `aggregateRecords`. */
export type RecordAggregateFn = 'avg' | 'count' | 'max' | 'min' | 'sum';

/** Single aggregate metric definition in `RecordAggregateSpec`. */
export type RecordAggregateMetricSpec = Readonly<{
  /** Safe output key (`[A-Za-z_][A-Za-z0-9_]{0,48}`). */
  as: string;
  /** Target field path (required for `sum`/`avg`/`min`/`max`; optional for `count`). */
  field?: string;
  fn: RecordAggregateFn;
}>;

/** Grouping and aggregation specification for `WorkspaceQueryStore.aggregateRecords`. */
export type RecordAggregateSpec = Readonly<{
  aggregates: readonly RecordAggregateMetricSpec[];
  docId?: DocId;
  groupBy?: string;
  limit?: number;
  orderBy?: ReadonlyArray<
    Readonly<{ direction?: 'asc' | 'desc'; field: string }>
  >;
  recordSet?: string;
  signal?: AbortSignal;
  where?: RecordFilter;
}>;

/** Single grouped metric row returned by `WorkspaceQueryStore.aggregateRecords`. */
export type RecordAggregateGroup = Readonly<{
  count: number;
  /** Reconstructed JS value of `groupBy` (`undefined` when missing or ungrouped). */
  groupKey: EditorJsonValue | undefined;
  metrics: Readonly<Record<string, EditorJsonValue | null>>;
}>;

/** Result returned by `WorkspaceQueryStore.aggregateRecords`. */
export type RecordAggregateResult = Readonly<{
  groups: readonly RecordAggregateGroup[];
}>;

/** Explicit `#1` record ingestion mode for one document in `WorkspaceQueryIngestBatch`. */
export type WorkspaceQueryIngestRecordSync =
  | Readonly<{ kind: 'unchanged' }>
  | Readonly<{
      kind: 'ops';
      ops: Readonly<
        Record<
          string,
          Readonly<Record<string, EditorJsonValue | string | null>>
        >
      >;
    }>
  | Readonly<{
      kind: 'replace';
      records: Readonly<
        Record<string, Readonly<Record<string, EditorJsonValue | string>>>
      >;
    }>;

/** Single document upsert payload for `WorkspaceQueryStore.ingest` and `rebuild`. */
export type WorkspaceQueryIngestDoc = Readonly<{
  /** Optional plain body text (omitted when `bodyChanged === false` on summary/record-only updates). */
  bodyText?: string;
  /** Optional workspace grant generation associated with this document snapshot. */
  grantGeneration?: number;
  /** Explicit record sync directive (defaults to `{ kind: 'unchanged' }` on `ingest`, or full replace when `records` is provided). */
  recordSync?: WorkspaceQueryIngestRecordSync;
  /** Shorthand full record replacement map (`recordSet -> recordId -> object | canonical JSON`). */
  records?: Readonly<
    Record<string, Readonly<Record<string, EditorJsonValue | string>>>
  >;
  /** Authoritative normalized `DocSummary`. */
  summary: DocSummary;
}>;

/** Atomic batch passed to `WorkspaceQueryStore.ingest`. */
export type WorkspaceQueryIngestBatch = Readonly<{
  /** When true, purges all cached documents, FTS entries, and records before applying any upserts (e.g. session grant revocation). */
  clear?: boolean;
  /** Optional workspace grant generation associated with this batch. */
  grantGeneration?: number;
  /** Docs whose cached body & records must be cleared while updating their projected summary (e.g. grant change). */
  invalidateContent?: readonly DocSummary[];
  /** Doc IDs to remove from all derived tables (docs, FTS5, tags, aliases, links, records). */
  removes?: readonly DocId[];
  /** Document upserts to apply atomically. */
  upserts?: readonly WorkspaceQueryIngestDoc[];
}>;

/** Change notification emitted to `WorkspaceQueryStore.subscribe` listeners after commit. */
export type WorkspaceQueryChangeEvent = Readonly<{
  changedDocIds: readonly DocId[];
  changedRecordSets: readonly string[];
  indexGeneration: number;
  rebuilt: boolean;
}>;

/** Lifecycle state persisted in `${tablePrefix}meta`. */
export type WorkspaceQueryCacheState = 'ready' | 'rebuilding' | 'uninitialized';

/** Runtime health and metadata snapshot returned by `WorkspaceQueryStore.status()`. */
export type WorkspaceQueryStoreStatus = Readonly<{
  docCount: number;
  ftsEnabled: boolean;
  indexGeneration: number;
  needsRebuild: boolean;
  recordCount: number;
  schemaFingerprint: string;
  schemaVersion: number;
  state: WorkspaceQueryCacheState;
}>;

/** Options for `WorkspaceQueryStore.attach`. */
export type WorkspaceQueryAttachOptions = Readonly<{
  /** Called if a background delta ingestion or reconciliation batch fails (e.g. storage quota error). */
  onError?: (error: unknown) => void;
  /** Whether to immediately reconcile existing cached docs against `workspace.list()` on attach (default `true`). */
  reconcile?: boolean;
}>;

/** Disposable, runtime-neutral SQLite query store for workspaces. */
export type WorkspaceQueryStore = Readonly<{
  aggregateRecords: (
    spec: RecordAggregateSpec
  ) => Promise<RecordAggregateResult>;
  /**
   * Attaches to a live `Workspace` via `subscribeDeltas()`.
   * At most one workspace may be attached per store at a time.
   * Returns a synchronous `detach()` callback.
   */
  attach: <TEditor extends EditorRuntimeCarrier = Editor>(
    workspace: Workspace<TEditor>,
    options?: WorkspaceQueryAttachOptions
  ) => () => void;
  close: () => Promise<void>;
  /** Awaits completion of all queued ingestion and rebuild writes. */
  flush: () => Promise<void>;
  /** Applies an atomic batch of upserts, removals, and content invalidations directly. */
  ingest: (batch: WorkspaceQueryIngestBatch) => Promise<void>;
  queryDocs: (spec?: DocQuerySpec) => Promise<DocQueryPage>;
  queryRecords: (spec?: RecordQuerySpec) => Promise<RecordQueryPage>;
  /**
   * Drops and rebuilds all derived tables atomically from an authoritative `Workspace`
   * or explicit list of `WorkspaceQueryIngestDoc` snapshots.
   */
  rebuild: <TEditor extends EditorRuntimeCarrier = Editor>(
    source: Workspace<TEditor> | readonly WorkspaceQueryIngestDoc[]
  ) => Promise<void>;
  searchDocs: (spec: DocSearchSpec) => Promise<DocSearchPage>;
  status: () => Promise<WorkspaceQueryStoreStatus>;
  /** Subscribes to committed mutations for reactive UI / Worker invalidation. */
  subscribe: (
    listener: (event: WorkspaceQueryChangeEvent) => void
  ) => () => void;
  /** Runs strict SQLite FTS5 `integrity-check` (`rank = 1`) and metadata validation. */
  verifyIntegrity: () => Promise<Readonly<{ ok: boolean; reason?: string }>>;
}>;

/** Structural `MessagePort` / `Worker` interface (DOM-free for headless bundles). */
export type QueryMessagePortLike = Readonly<{
  addEventListener: (
    type: 'error' | 'message' | 'messageerror',
    listener: (
      event: Readonly<{ data?: unknown; error?: unknown; message?: string }>
    ) => void
  ) => void;
  postMessage: (message: unknown) => void;
  removeEventListener: (
    type: 'error' | 'message' | 'messageerror',
    listener: (
      event: Readonly<{ data?: unknown; error?: unknown; message?: string }>
    ) => void
  ) => void;
  start?: () => void;
}>;

/** Options for `createWorkspaceQueryWorkerHost`. */
export type WorkspaceQueryWorkerHostOptions = Readonly<{
  /** Whether closing the host also closes the underlying `store` (default `false`). */
  ownsStore?: boolean;
  port: QueryMessagePortLike;
  store: WorkspaceQueryStore;
}>;

/** Options for `createWorkspaceQueryWorkerClient`. */
export type WorkspaceQueryWorkerClientOptions = Readonly<{
  /** Main-thread plain-text extractor run before posting delta payloads to the Worker. */
  bodyTextExtractor?: BodyTextExtractor;
  port: QueryMessagePortLike;
  /** Number of docs per streamed chunk during `client.rebuild()` (default `250`). */
  rebuildChunkSize?: number;
  /** Optional timeout in milliseconds for `rebuild-commit` RPC (default `0` = no timeout). */
  rebuildTimeoutMs?: number;
  /** Timeout in milliseconds for individual query/status RPC calls (default `30_000`). */
  requestTimeoutMs?: number;
}>;
