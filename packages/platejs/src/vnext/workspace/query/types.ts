import type { DocumentValue } from '../../core';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import type { DocId, DocSummary, ShapeFilter } from '../types';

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
  readonly batch: (
    statements: readonly SqliteStatement[]
  ) => Promise<void> | void;
  readonly close?: () => Promise<void> | void;
  readonly exec: (
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<void> | void;
  readonly query: <TRow extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<readonly TRow[]> | readonly TRow[];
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

/** Extracts plain searchable text from a DocumentValue for FTS5 indexing. */
export type BodyTextExtractor = (doc: DocumentValue, docId: DocId) => string;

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

/** Query specification for `WorkspaceQueryStore.queryDocs`. */
export interface DocQuerySpec {
  readonly clearance?: SensitivityLabel;
  readonly cursor?: string;
  readonly includeTotal?: boolean;
  readonly limit?: number;
  readonly orderBy?: readonly QuerySortSpec[];
  readonly sensitivityLattice?: SensitivityLattice;
  readonly where?: ShapeFilter;
}

/** Paginated result returned by `WorkspaceQueryStore.queryDocs`. */
export interface DocQueryPage {
  readonly items: readonly DocSummary[];
  readonly nextCursor: string | null;
  readonly rows: readonly DocSummary[];
  readonly totalCount?: number;
}

/** BM25 column weights for `searchDocs` (`title`, `body`, `tags`, `aliases`). */
export interface DocSearchWeights {
  readonly aliases?: number;
  readonly body?: number;
  readonly tags?: number;
  readonly title?: number;
}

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
export interface DocSearchSpec {
  readonly clearance?: SensitivityLabel;
  readonly cursor?: string;
  readonly fields?: readonly DocSearchField[];
  readonly includeTotal?: boolean;
  readonly limit?: number;
  readonly offset?: number;
  readonly orderBy?: readonly QuerySortSpec[];
  readonly prefix?: boolean;
  readonly query: string;
  readonly sensitivityLattice?: SensitivityLattice;
  readonly snippet?: DocSearchSnippetOptions;
  readonly weights?: DocSearchWeights;
  readonly where?: ShapeFilter;
}

/** Paginated FTS5 search result returned by `WorkspaceQueryStore.searchDocs`. */
export interface DocSearchPage {
  readonly hits: readonly DocSearchHit[];
  readonly items: readonly DocSearchHit[];
  readonly nextCursor: string | null;
  readonly rows: readonly DocSearchHit[];
  readonly totalCount?: number;
}

/** Document payload accepted by `WorkspaceQueryStore.ingest` and `rebuild`. */
export interface WorkspaceQueryIngestDoc {
  readonly aliases?: readonly string[];
  readonly bodyText?: string;
  readonly docId?: string;
  readonly document?: DocumentValue;
  readonly id?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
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
  readonly removes?: readonly string[];
  readonly upserts?: readonly WorkspaceQueryIngestDoc[];
}

/** Current index readiness snapshot returned by `WorkspaceQueryStore.status`. */
export interface WorkspaceQueryStoreStatus {
  readonly docCount: number;
  readonly fts: boolean;
  readonly needsRebuild: boolean;
  readonly schemaFingerprint: string;
  readonly state: 'closed' | 'needs-rebuild' | 'ready';
}

/** SQLite-backed workspace query and FTS5 search store. */
export interface WorkspaceQueryStore {
  readonly close: () => Promise<void>;
  readonly ingest: (batch: WorkspaceQueryIngestBatch) => Promise<void>;
  readonly queryDocs: (spec?: DocQuerySpec) => Promise<DocQueryPage>;
  readonly rebuild: (docs: readonly WorkspaceQueryIngestDoc[]) => Promise<void>;
  readonly searchDocs: (spec: DocSearchSpec) => Promise<DocSearchPage>;
  readonly status: () => Promise<WorkspaceQueryStoreStatus>;
}
