import type { DocumentJSON } from '../../core';
import type { DocSource } from '../../internal/doc-source';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../lens/sensitivity';
import type { DocId, DocSummary, ShapeFilter } from '../types';

type Awaitable<T> = Promise<T> | T;

/** Scalar value bound into or returned from `SqliteQueryDriver`. */
export type SqliteValue = Uint8Array | number | string | null;

/** Generic row returned by `SqliteQueryDriver.query`. */
export type SqliteRow = Readonly<Record<string, SqliteValue>>;

/** Single parameterized SQLite statement (never multi-statement SQL). */
export interface SqliteStatement {
  readonly params?: readonly SqliteValue[];
  readonly sql: string;
}

/**
 * Runtime-neutral SQLite driver port supporting Bun (`bun:sqlite`), Electron (`better-sqlite3`),
 * Cloudflare Durable Object SQLite, Cloudflare D1, and mobile SQLite drivers.
 */
export interface SqliteQueryDriver {
  readonly batch: (statements: readonly SqliteStatement[]) => Awaitable<void>;
  readonly close?: () => Awaitable<void>;
  readonly exec: (
    sql: string,
    params?: readonly SqliteValue[]
  ) => Awaitable<void>;
  readonly query: <TRow extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ) => Awaitable<readonly TRow[]>;
}

/** Allowlisted FTS5 tokenizer presets. */
export type FtsTokenizerSpec = 'porter' | 'trigram' | 'unicode61';

/** Searchable FTS5 document columns. */
export type DocSearchField = 'aliases' | 'body' | 'tags' | 'title';

/** Typed JSON1 generated column definition accelerated with a SQLite B-tree index. */
export interface GeneratedColumnSpec {
  readonly name: string;
  readonly path: string;
  readonly storage?: 'stored' | 'virtual';
  readonly table: 'docs' | 'records';
  readonly type: 'boolean' | 'number' | 'text';
}

/** Extracts plain searchable text from a DocumentJSON for FTS5 indexing. */
export type BodyTextExtractor = (doc: DocumentJSON, docId: DocId) => string;

/** Configuration for `createWorkspaceQueryStore`. */
export interface CreateWorkspaceQueryStoreOptions {
  readonly bodyTextExtractor?: BodyTextExtractor;
  readonly bodyTextExtractorVersion?: string;
  readonly clearance?: SensitivityLabel;
  readonly driver: SqliteQueryDriver;
  readonly fts?: boolean;
  readonly ftsFilterFields?: readonly string[];
  readonly generatedColumns?: readonly GeneratedColumnSpec[];
  readonly labelProperty?: string;
  readonly sensitivityLattice?: SensitivityLattice;
  readonly tablePrefix?: string;
  readonly tokenizer?: FtsTokenizerSpec;
}

/** Sort directive for `queryDocs` and `searchDocs`. */
export interface QuerySortSpec {
  readonly direction?: 'asc' | 'desc';
  readonly field: string;
  readonly nulls?: 'first' | 'last';
}

interface ReadSpec {
  readonly clearance?: SensitivityLabel;
  readonly limit?: number;
  readonly orderBy?: readonly QuerySortSpec[];
  readonly sensitivityLattice?: SensitivityLattice;
  readonly signal?: AbortSignal;
}

interface PagedReadSpec extends ReadSpec {
  readonly cursor?: string;
  readonly includeTotal?: boolean;
}

interface RecordSelection {
  readonly docId?: DocId;
  readonly recordSet?: string;
  readonly where?: RecordFilter;
}

interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly totalCount?: number;
}

/** Query specification for `WorkspaceQueryStore.queryDocs`. */
export interface DocQuerySpec extends PagedReadSpec {
  readonly where?: ShapeFilter;
}

/** Paginated result returned by `WorkspaceQueryStore.queryDocs`. */
export interface DocQueryPage extends Page<DocSummary> {
  readonly rows: readonly DocSummary[];
}

/** BM25 column weights for `searchDocs` (`title`, `body`, `tags`, `aliases`). */
export type DocSearchWeights = Readonly<
  Partial<Record<DocSearchField, number>>
>;

/** Snippet extraction options for `searchDocs`. */
export interface DocSearchSnippetOptions {
  readonly ellipsis?: string;
  readonly highlightEnd?: string;
  readonly highlightStart?: string;
  readonly maxTokens?: number;
}

/** Structured XSS-safe snippet segment returned alongside plain `snippet`. */
export interface DocSearchSnippetSegment {
  readonly highlight: boolean;
  readonly text: string;
}

/** Single ranked BM25 hit returned by `WorkspaceQueryStore.searchDocs`. */
export interface DocSearchHit {
  readonly docId: DocId;
  readonly id: DocId;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly score: number;
  readonly sensitivity?: SensitivityLabel;
  readonly snippet: string;
  readonly snippetSegments: readonly DocSearchSnippetSegment[];
  readonly summary: DocSummary;
  readonly title: string;
}

/** Full-text BM25 search specification for `WorkspaceQueryStore.searchDocs`. */
export interface DocSearchSpec extends PagedReadSpec {
  readonly fields?: readonly DocSearchField[];
  readonly offset?: number;
  readonly prefix?: boolean;
  readonly query: string;
  readonly snippet?: DocSearchSnippetOptions;
  readonly weights?: DocSearchWeights;
  readonly where?: ShapeFilter;
}

/** Paginated FTS5 search result returned by `WorkspaceQueryStore.searchDocs`. */
export interface DocSearchPage extends Page<DocSearchHit> {
  readonly hits: readonly DocSearchHit[];
  readonly indexGeneration?: number;
  readonly rows: readonly DocSearchHit[];
}

/** Document payload accepted by `WorkspaceQueryStore.ingest` and `rebuild`. */
export interface WorkspaceQueryIngestDoc {
  readonly aliases?: readonly string[];
  readonly bodyText?: string;
  readonly docId?: string;
  readonly document?: DocumentJSON;
  readonly id?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly recordSync?:
    | boolean
    | Readonly<{
        kind: string;
        records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
      }>;
  readonly sensitivity?: SensitivityLabel | string;
  readonly summary?: DocSummary;
  readonly tags?: readonly string[];
  readonly title?: string;
  readonly updatedAt?: number;
  readonly version?: number;
}

/** Atomic batch accepted by `WorkspaceQueryStore.ingest`. */
export interface WorkspaceQueryIngestBatch {
  readonly deletes?: readonly string[];
  readonly docs?: readonly WorkspaceQueryIngestDoc[];
  readonly grantGeneration?: number;
  readonly removes?: readonly string[];
  readonly upserts?: readonly WorkspaceQueryIngestDoc[];
}

/** Structured predicate AST for querying CRDT records. */
export type RecordFilter =
  | Readonly<{
      field: string;
      op: 'contains' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: unknown;
    }>
  | Readonly<{ field: string; op: 'in'; values: readonly unknown[] }>
  | Readonly<{ field: string; op: 'exists'; value?: boolean }>
  | Readonly<{ filters: readonly RecordFilter[]; op: 'and' | 'or' }>
  | Readonly<{ filter: RecordFilter; op: 'not' }>;

/** Filter, sort, pagination, and clearance specification for querying workspace records. */
export interface RecordQuerySpec extends PagedReadSpec, RecordSelection {}

/** Single structured record row returned by a workspace record query. */
export interface QueryRecordRow {
  readonly data: Readonly<Record<string, unknown>>;
  readonly docId: DocId;
  readonly recordId: string;
  readonly recordSet: string;
  readonly sensitivity?: SensitivityLabel;
}

/** Paginated result page of workspace record rows with continuation cursor. */
export interface RecordQueryPage extends Page<QueryRecordRow> {}

/** Supported aggregation function names for workspace record queries. */
export type RecordAggregateFn =
  | 'avg'
  | 'count'
  | 'countDistinct'
  | 'max'
  | 'min'
  | 'sum';

/** Metric definition specifying an aggregation function, optional field, and alias. */
export interface RecordAggregateMetricSpec {
  readonly as: string;
  readonly field?: string;
  readonly fn: RecordAggregateFn;
}

/** Grouping mode controlling flat, rollup, cube, or explicit grouping sets. */
export type GroupingSpec =
  | 'cube'
  | 'flat'
  | 'rollup'
  | ReadonlyArray<readonly string[]>;

/** Specification for grouped metric aggregation over workspace records. */
export interface RecordAggregateSpec extends ReadSpec, RecordSelection {
  readonly aggregates: readonly RecordAggregateMetricSpec[];
  readonly groupBy?: readonly string[];
  readonly grouping?: GroupingSpec;
}

/** Aggregated metric bucket containing group keys, counts, and computed values. */
export interface RecordAggregateGroup {
  readonly count: number;
  readonly groupKeys: readonly unknown[];
  readonly groupingMask: number;
  readonly key: string;
  readonly metrics: Readonly<Record<string, unknown>>;
  readonly missingMask: number;
  readonly sensitivity?: SensitivityLabel;
}

/** Result container holding grouped metrics returned by record aggregation. */
export interface RecordAggregateResult {
  readonly groups: readonly RecordAggregateGroup[];
}

/** Change notification listing mutated document IDs and record sets after indexing. */
export interface WorkspaceQueryChangeEvent {
  readonly changedDocIds: readonly DocId[];
  readonly changedRecordSets: readonly string[];
  readonly indexGeneration: number;
  readonly rebuilt: boolean;
}

/** Documents that `WorkspaceQueryStore.rebuild` reads one by one. */
export interface WorkspaceQuerySource {
  readonly list: () => readonly DocSummary[];
  readonly readDocument: (id: DocId) => Promise<DocumentJSON | null>;
}

/** Current index readiness snapshot returned by `WorkspaceQueryStore.status`. */
export interface WorkspaceQueryStoreStatus {
  readonly docCount: number;
  readonly fts: boolean;
  readonly ftsEnabled: boolean;
  readonly indexGeneration: number;
  readonly needsRebuild: boolean;
  readonly recordCount: number;
  readonly schemaFingerprint: string;
  readonly schemaVersion: number;
  readonly state:
    | 'closed'
    | 'needs-rebuild'
    | 'ready'
    | 'rebuilding'
    | 'uninitialized';
}

/** SQLite-backed workspace query and FTS5 search store. */
export interface WorkspaceQueryStore {
  readonly aggregateRecords: (
    spec: RecordAggregateSpec
  ) => Promise<RecordAggregateResult>;
  /** Reports a change of the store whenever a document changes. It does not ingest the document. */
  readonly attach: (source: Pick<DocSource, 'subscribe'>) => () => void;
  readonly close: () => Promise<void>;
  readonly flush: () => Promise<void>;
  readonly ingest: (batch: WorkspaceQueryIngestBatch) => Promise<void>;
  readonly queryDocs: (spec?: DocQuerySpec) => Promise<DocQueryPage>;
  readonly queryRecords: (spec?: RecordQuerySpec) => Promise<RecordQueryPage>;
  readonly rebuild: (
    source: WorkspaceQuerySource | readonly WorkspaceQueryIngestDoc[]
  ) => Promise<void>;
  readonly searchDocs: (spec: DocSearchSpec) => Promise<DocSearchPage>;
  readonly status: () => Promise<WorkspaceQueryStoreStatus>;
  readonly subscribe: (
    listener: (event: WorkspaceQueryChangeEvent) => void
  ) => () => void;
  readonly verifyIntegrity: () => Promise<
    Readonly<{ ok: boolean; reason?: string }>
  >;
}
