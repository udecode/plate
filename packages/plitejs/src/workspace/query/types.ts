import type { CriticalPathResult } from '../../calc/types';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { EditorJsonValue } from '../../interfaces/json';
import type {
  MessagePortEventLike,
  MessagePortLike,
} from '../../sync/wire/multi-tab-types';
import type {
  DocumentBlockBatch,
  DocumentBlockQuery,
  DocumentSkeleton,
} from '../../sync/wire/skeleton';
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

/** Searchable FTS5 document columns (`['title']` provides native title-only FTS5 matching). */
export type DocSearchField = 'aliases' | 'body' | 'tags' | 'title';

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
  /** Optional store-level default sensitivity clearance enforced across every query and IVM watch (`#41`). */
  clearance?: SensitivityLabel;
  /** Runtime-neutral SQLite driver instance. */
  driver: SqliteQueryDriver;
  /** Enable external-content FTS5 virtual table and sync triggers (default `true`). */
  fts?: boolean;
  /**
   * Optional `properties.<path>` fields (max 32, requires `fts: true` and non-`trigram` tokenizer)
   * hashed into an FTS5 `scope_tokens` column so `searchDocs({ where })` intersects tenant/category
   * filters inside the FTS5 inverted index before joining docs.
   */
  ftsFilterFields?: readonly string[];
  /** Indexed JSON1 generated columns for hot `properties.*` / `data.*` predicates and sorts. */
  generatedColumns?: readonly GeneratedColumnSpec[];
  /** Optional sensitivity property key inspected when extracting document/record sensitivity (default `'sensitivity'`). */
  labelProperty?: string;
  /** Sensitivity lattice governing clearance checks (default `DEFAULT_SENSITIVITY_LATTICE`). */
  sensitivityLattice?: SensitivityLattice;
  /** Opt-in per-block SQLite cache (`doc_blocks` / `doc_skeletons` / `doc_block_heights`) for O(K) lazy hydration (default `false`). */
  storeBlocks?: boolean;
  /** Safe SQLite table prefix (`[A-Za-z_][A-Za-z0-9_]{0,31}`, default `'wq_'`). */
  tablePrefix?: string;
  /** Allowlisted FTS5 tokenizer preset (default `'unicode61'`). */
  tokenizer?: FtsTokenizerSpec;
  /** Optional pluggable vector index adapter for `hybridSearchDocs()` RRF search. */
  vectorIndex?: VectorIndexAdapter;
}>;

/** Structured predicate AST for querying `#1` CRDT records and joined IVM rows. */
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

/** Sort directive for `queryDocs`, `searchDocs`, `queryRecords`, and `watch`. */
export type QuerySortSpec = Readonly<{
  direction?: 'asc' | 'desc';
  field: string;
  nulls?: 'first' | 'last';
}>;

/** Query specification for `WorkspaceQueryStore.queryDocs`. */
export type DocQuerySpec = Readonly<{
  clearance?: SensitivityLabel;
  cursor?: string;
  includeTotal?: boolean;
  limit?: number;
  orderBy?: readonly QuerySortSpec[];
  sensitivityLattice?: SensitivityLattice;
  signal?: AbortSignal;
  where?: ShapeFilter;
}>;

/** Keyset-paginated result returned by `WorkspaceQueryStore.queryDocs`. */
export type DocQueryPage = Readonly<{
  items: readonly DocSummary[];
  nextCursor: string | null;
  totalCount?: number;
}>;

/** BM25 column weights for `searchDocs` (`title`, `body`, `tags`, `aliases`; finite numbers in `0..1_000_000`). */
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
  clearance?: SensitivityLabel;
  cursor?: string;
  /** Optional subset of FTS5 columns to match (e.g. `['title']` for title-only search). Defaults to all four columns. */
  fields?: readonly DocSearchField[];
  includeTotal?: boolean;
  limit?: number;
  /** Optional offset pagination (mutually exclusive with `cursor`); safe across live index updates. */
  offset?: number;
  /** Optional sort order supporting `'score'` (BM25 rank, `asc` = best relevance) and doc fields (`max 4` terms). */
  orderBy?: readonly QuerySortSpec[];
  prefix?: boolean;
  query: string;
  sensitivityLattice?: SensitivityLattice;
  signal?: AbortSignal;
  snippet?: DocSearchSnippetOptions;
  weights?: DocSearchWeights;
  where?: ShapeFilter;
}>;

/** Keyset- or offset-paginated BM25 search page returned by `WorkspaceQueryStore.searchDocs`. */
export type DocSearchPage = Readonly<{
  indexGeneration: number;
  items: readonly DocSearchHit[];
  nextCursor: string | null;
  totalCount?: number;
}>;

/** Candidate hit returned by a pluggable `VectorIndexAdapter`. */
export type VectorSearchHit = Readonly<{
  /** Optional content hash bound to the embedding for strict stale-vector filtering. */
  contentHash?: string;
  docId: DocId;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  score: number;
}>;

/** Request payload passed to `VectorIndexAdapter.search`. */
export type VectorSearchRequest = Readonly<{
  limit: number;
  signal?: AbortSignal;
  vector: readonly number[] | Float32Array;
  where?: ShapeFilter;
}>;

/** Embedding entry accepted by `VectorIndexAdapter.upsert`. */
export type VectorUpsertEntry = Readonly<{
  contentHash?: string;
  docId: DocId;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  vector: readonly number[] | Float32Array;
}>;

/**
 * Neutral bring-your-own-embeddings port for `#9`/`#20` `WorkspaceQueryStore`.
 * Mutable adapters that expose `upsert` must also implement `remove` and `clear`
 * so deletions, revocations, and content invalidations purge embeddings fail-closed.
 */
export type VectorIndexAdapter =
  | Readonly<{
      clear: () => Promise<void> | void;
      dimensions?: number;
      remove: (docIds: readonly DocId[]) => Promise<void> | void;
      search: (
        request: VectorSearchRequest
      ) => Promise<readonly VectorSearchHit[]> | readonly VectorSearchHit[];
      upsert: (entries: readonly VectorUpsertEntry[]) => Promise<void> | void;
    }>
  | Readonly<{
      clear?: () => Promise<void> | void;
      dimensions?: number;
      remove?: (docIds: readonly DocId[]) => Promise<void> | void;
      search: (
        request: VectorSearchRequest
      ) => Promise<readonly VectorSearchHit[]> | readonly VectorSearchHit[];
      upsert?: undefined;
    }>;

/** Ranked input list passed to `fuseReciprocalRank`. */
export type ReciprocalRankList<TKey extends string = string> = Readonly<{
  items: readonly TKey[];
  weight?: number;
}>;

/** Single fused entry returned by `fuseReciprocalRank`. */
export type ReciprocalRankEntry<TKey extends string = string> = Readonly<{
  key: TKey;
  ranks: ReadonlyArray<number | null>;
  score: number;
}>;

/** Hybrid FTS5 + Vector Reciprocal Rank Fusion specification for `WorkspaceQueryStore.hybridSearchDocs`. */
export type HybridDocSearchSpec = Readonly<{
  candidateLimit?: number;
  clearance?: SensitivityLabel;
  fields?: readonly DocSearchField[];
  lexicalWeight?: number;
  limit?: number;
  offset?: number;
  prefix?: boolean;
  query?: string;
  rrfK?: number;
  sensitivityLattice?: SensitivityLattice;
  signal?: AbortSignal;
  snippet?: DocSearchSnippetOptions;
  vector?: readonly number[] | Float32Array;
  vectorWeight?: number;
  weights?: DocSearchWeights;
  where?: ShapeFilter;
}>;

/** Single fused hit returned by `WorkspaceQueryStore.hybridSearchDocs`. */
export type HybridDocSearchHit = Readonly<{
  docId: DocId;
  lexicalRank: number | null;
  lexicalScore: number | null;
  rrfScore: number;
  snippet: string;
  snippetSegments: readonly DocSearchSnippetSegment[];
  summary: DocSummary;
  vectorRank: number | null;
  vectorScore: number | null;
}>;

/** Hybrid FTS5 + Vector RRF page returned by `WorkspaceQueryStore.hybridSearchDocs`. */
export type HybridDocSearchPage = Readonly<{
  indexGeneration: number;
  items: readonly HybridDocSearchHit[];
  totalCandidates: number;
}>;

/** Direction for recursive CTE hierarchy traversal. */
export type DocHierarchyDirection = 'ancestors' | 'descendants';

/** Specification for `WorkspaceQueryStore.queryHierarchy`. */
export type DocHierarchySpec = Readonly<{
  clearance?: SensitivityLabel;
  direction: DocHierarchyDirection;
  /** One or more starting document IDs (batched in one recursive CTE). */
  docIds: readonly DocId[];
  /** Include starting documents at `depth: 0` (default `false`). */
  includeSelf?: boolean;
  /** Global row cap for `descendants` (default `200`, max `2_000`). */
  limit?: number;
  /** Maximum traversal depth (default `32`, max `128`). */
  maxDepth?: number;
  /** Required `properties.<path>` field storing parent `DocId` text (e.g. `'properties.parentDocumentId'`). */
  parentField: string;
  sensitivityLattice?: SensitivityLattice;
  signal?: AbortSignal;
  /** Optional `ShapeFilter` enforced on both starting anchors (`depth = 0`) and traversed nodes. */
  where?: ShapeFilter;
}>;

/** Single document node returned by `WorkspaceQueryStore.queryHierarchy`. */
export type DocHierarchyNode = Readonly<{
  depth: number;
  docId: DocId;
  originId: DocId;
  parentId: DocId | null;
  summary: DocSummary;
}>;

/** Result returned by `WorkspaceQueryStore.queryHierarchy`. */
export type DocHierarchyResult = Readonly<{
  /** Ordered nodes keyed by each requested `originId` (`ancestors`: parent -> root; `descendants`: depth -> docId). */
  byOrigin: Readonly<Record<DocId, readonly DocHierarchyNode[]>>;
  /** Store write generation captured atomically with this hierarchy snapshot. */
  indexGeneration: number;
  /** `true` when `limit` capped the traversal before exhausting all descendants. */
  truncated: boolean;
}>;

/** Query specification for `WorkspaceQueryStore.queryRecords`. */
export type RecordQuerySpec = Readonly<{
  clearance?: SensitivityLabel;
  cursor?: string;
  docId?: DocId;
  includeTotal?: boolean;
  limit?: number;
  orderBy?: readonly QuerySortSpec[];
  recordSet?: string;
  sensitivityLattice?: SensitivityLattice;
  signal?: AbortSignal;
  where?: RecordFilter;
}>;

/** Single `#1` CRDT record row returned by `WorkspaceQueryStore.queryRecords`. */
export type QueryRecordRow = Readonly<{
  data: Readonly<Record<string, EditorJsonValue>>;
  docId: DocId;
  recordId: string;
  recordSet: string;
  sensitivity?: SensitivityLabel;
}>;

/** Keyset-paginated result returned by `WorkspaceQueryStore.queryRecords`. */
export type RecordQueryPage = Readonly<{
  items: readonly QueryRecordRow[];
  nextCursor: string | null;
  totalCount?: number;
}>;

/** Supported aggregate functions for `aggregateRecords` and live IVM `watch` rollups. */
export type RecordAggregateFn =
  | 'avg'
  | 'count'
  | 'countDistinct'
  | 'max'
  | 'min'
  | 'sum';

/** Single aggregate metric definition in `RecordAggregateSpec` and `LiveQueryAggregateSpec`. */
export type RecordAggregateMetricSpec = Readonly<{
  /** Safe output key (`[A-Za-z_][A-Za-z0-9_]{0,48}`). */
  as: string;
  /** Target field path (required for `sum`/`avg`/`min`/`max`/`countDistinct`; optional for `count`). */
  field?: string;
  fn: RecordAggregateFn;
}>;

/** Grouping algebra mode for multi-key `aggregateRecords` and live `aggregate` queries. */
export type GroupingSpec =
  | 'cube'
  | 'flat'
  | 'rollup'
  | ReadonlyArray<readonly string[]>;

/** Grouping and aggregation specification for `WorkspaceQueryStore.aggregateRecords`. */
export type RecordAggregateSpec = Readonly<{
  aggregates: readonly RecordAggregateMetricSpec[];
  clearance?: SensitivityLabel;
  docId?: DocId;
  /** Up to 8 unique grouping field paths. */
  groupBy?: readonly string[];
  /** Grouping set algebra (`'flat'` default, `'rollup'`, `'cube'` max 6 dims, or explicit grouping sets max 64). */
  grouping?: GroupingSpec;
  limit?: number;
  orderBy?: ReadonlyArray<
    Readonly<{ direction?: 'asc' | 'desc'; field: string }>
  >;
  recordSet?: string;
  sensitivityLattice?: SensitivityLattice;
  signal?: AbortSignal;
  where?: RecordFilter;
}>;

/** Single grouped metric row returned by `WorkspaceQueryStore.aggregateRecords` and live aggregates. */
export type RecordAggregateGroup = Readonly<{
  count: number;
  /** JSON-safe ordered tuple aligned with `groupBy` (`null` for rolled-up dims and absent dims; see `groupingMask`/`missingMask`). */
  groupKeys: ReadonlyArray<EditorJsonValue | null>;
  /** Bitmask: bit `i === 1` means dimension `i` is rolled up (subtotal). `0` for leaf groups. */
  groupingMask: number;
  /** Stable injective key encoding `(groupingMask, typedValues)`. */
  key: string;
  metrics: Readonly<Record<string, EditorJsonValue | null>>;
  /** Bitmask: bit `i === 1` means concrete dimension `i` was `undefined` (absent) rather than JSON `null`. */
  missingMask: number;
  sensitivity?: SensitivityLabel;
}>;

/** Result returned by `WorkspaceQueryStore.aggregateRecords`. */
export type RecordAggregateResult = Readonly<{
  groups: readonly RecordAggregateGroup[];
}>;

/** Source relation for a declarative live IVM query or join leg. */
export type LiveQuerySourceSpec =
  | Readonly<{ kind: 'docs'; where?: ShapeFilter }>
  | Readonly<{
      docId?: DocId;
      kind: 'records';
      recordSet: string;
      where?: RecordFilter;
    }>;

/** Declarative equijoin stage (inner or left outer; supports chained multi-way joins and array FKs). */
export type LiveQueryJoinSpec = Readonly<{
  /** Safe output alias (`[A-Za-z_][A-Za-z0-9_]{0,31}`, never `'base'`). */
  as: string;
  kind?: 'inner' | 'left';
  /** Join key field on the left side (`base.<path>` or `<priorAlias>.<path>`). */
  leftField: string;
  /** When `true`, an array at `leftField` fans out across unique scalar IDs (Airtable linked-record relations). */
  leftMulti?: boolean;
  right: LiveQuerySourceSpec;
  /** Join key field on the right source (`id`/`properties.*` for docs; `docId`/`recordId`/`data.*` for records). */
  rightField: string;
}>;

/** Declarative incremental grouping and rollup stage inside `LiveQuerySpec`. */
export type LiveQueryAggregateSpec = Readonly<{
  aggregates: readonly RecordAggregateMetricSpec[];
  /** Up to 8 unique grouping field paths. */
  groupBy?: readonly string[];
  /** Grouping set algebra (`'flat'` default, `'rollup'`, `'cube'` max 6 dims, or explicit grouping sets max 64). */
  grouping?: GroupingSpec;
}>;

/** Declarative 2D hierarchical pivot cross-tab stage inside `LiveQuerySpec`. */
export type LiveQueryPivotSpec = Readonly<{
  aggregates: readonly RecordAggregateMetricSpec[];
  /** Maximum visible column axis nodes returned (default `50`, max `500`). */
  columnLimit?: number;
  /** Offset into visible column axis nodes (default `0`). */
  columnOffset?: number;
  /** Per-parent sibling ordering for column axis nodes (`'key'`, `'count'`, or metric `as`). */
  columnOrderBy?: readonly QuerySortSpec[];
  /** Column dimension field paths (`0..4`, no duplicates). */
  columns: readonly string[];
  /** Include column parent subtotals and column grand total (default `true`). */
  columnSubtotals?: boolean;
  /** Maximum active `(rowNode, colNode)` cells maintained before failing closed (default `100_000`). */
  maxCells?: number;
  /** Maximum visible row axis nodes returned (default `200`, max `5_000`). */
  rowLimit?: number;
  /** Offset into visible row axis nodes (default `0`). */
  rowOffset?: number;
  /** Per-parent sibling ordering for row axis nodes (`'key'`, `'count'`, or metric `as`). */
  rowOrderBy?: readonly QuerySortSpec[];
  /** Row dimension field paths (`0..4`, no duplicates). */
  rows: readonly string[];
  /** Include row parent subtotals and row grand total (default `true`). */
  rowSubtotals?: boolean;
}>;

/** Single hierarchical axis node (row or column) returned by a `pivot` live query. */
export type PivotAxisNode = Readonly<{
  depth: number;
  isGrandTotal: boolean;
  isSubtotal: boolean;
  /** Stable key always prefixed `'p:'` (never `__proto__`). */
  key: string;
  /** Bitmask: bit `i === 1` means dimension `i` in `path` was absent (`undefined`) rather than JSON `null`. */
  missingMask: number;
  parentKey: string | null;
  /** Ordered JSON-safe dimension values from depth 1 down to this node (`[]` for grand total). */
  path: ReadonlyArray<EditorJsonValue | null>;
}>;

/** Single sparse cell in `PivotQueryResult.cells[rowKey][colKey]`. */
export type PivotCell = Readonly<{
  count: number;
  metrics: Readonly<Record<string, EditorJsonValue | null>>;
}>;

/** Materialized 2D cross-tab result returned by a `pivot` live query. */
export type PivotQueryResult = Readonly<{
  cells: Readonly<Record<string, Readonly<Record<string, PivotCell>>>>;
  columns: readonly PivotAxisNode[];
  rows: readonly PivotAxisNode[];
  totalColumns: number;
  totalRows: number;
}>;

/** Declarative Kanban per-group top-K stage inside `LiveQuerySpec`. */
export type LiveQueryGroupedTopKSpec = Readonly<{
  /** Field path defining the lane/group key. */
  groupBy: string;
  /** Ordering for lanes (`'groupKey'` or `'count'`; default `'groupKey'` ASC). */
  groupOrderBy?: readonly QuerySortSpec[];
  /** Maximum number of lanes emitted (default `100`, max `1_000`). */
  maxGroups?: number;
  /** Per-lane row ordering. */
  orderBy?: readonly QuerySortSpec[];
  /** Maximum rows per lane (`0..1_000`). */
  perGroupLimit: number;
  /** Per-lane row offset (default `0`). */
  perGroupOffset?: number;
}>;

/** Single lane returned by a `groupedTopK` live query. */
export type GroupedTopKGroup<TRow> = Readonly<{
  groupKey: EditorJsonValue | null;
  items: readonly TRow[];
  /** Stable injective lane key (prefixed `'k:'`, never `__proto__`). */
  key: string;
  /** `true` when `groupBy` was absent (`undefined`) rather than JSON `null`. */
  missing: boolean;
  totalCount: number;
}>;

/** Overlap semantics for `LiveQueryIntervalSpec`. */
export type IntervalQueryMode = 'half-open' | 'inclusive';

/** Declarative Calendar/Timeline interval overlap filter stage inside `LiveQuerySpec`. */
export type LiveQueryIntervalSpec = Readonly<{
  /** Optional end-point field path; when omitted, rows are treated as point intervals `[start, start]`. */
  endField?: string;
  /** Overlap semantics (default `'half-open'`). */
  mode?: IntervalQueryMode;
  /** Query viewport window (`start` and `end` must both be finite numbers or both strings, with `end >= start`). */
  range: Readonly<{
    end: number | string;
    start: number | string;
  }>;
  /** Start-point field path. */
  startField: string;
}>;

/** Declarative Gantt Critical Path Method (CPM) stage inside `LiveQuerySpec`. */
export type LiveQueryScheduleSpec = Readonly<{
  /** Field path storing predecessor list (`string[]` or `ScheduleDependency[]`). */
  dependenciesField?: string;
  /** Field path storing non-negative finite task duration (required unless both `startField` and `endField` are provided). */
  durationField?: string;
  /** Optional end field path used with `startField` when `durationField` is omitted (`duration = end - start`). */
  endField?: string;
  /** Float threshold for `isCritical` (`totalFloat <= epsilon`, finite `>= 0`, default `1e-9`). */
  epsilon?: number;
  /** Optional field path for task ID (defaults to `recordId` for single-doc records, `docId:recordId` for multi-doc records, or `id` for docs). */
  idField?: string;
  /** Optional field path storing upper bound on late finish (`maxFinish`). */
  maxFinishField?: string;
  /** Optional field path storing lower bound on early start (`minStart`). */
  minStartField?: string;
  /** Optional global project deadline passed to `computeCriticalPath`. */
  projectDeadline?: number;
  /** Optional start field path used with `endField` when `durationField` is omitted. */
  startField?: string;
}>;

/** Joined output row with an injective stable `key` for React lists. */
export type JoinedQueryRow<
  TBase = DocSummary | QueryRecordRow,
  TJoined extends Readonly<Record<string, DocSummary | QueryRecordRow | null>> =
    Readonly<Record<string, DocSummary | QueryRecordRow | null>>,
> = Readonly<{
  base: TBase;
  joined: TJoined;
  key: string;
  sensitivity?: SensitivityLabel;
}>;

/** Projected output row with an injective stable `key` for React lists. */
export type ProjectedQueryRow = Readonly<{
  key: string;
  sensitivity?: SensitivityLabel;
  values: Readonly<Record<string, EditorJsonValue | null>>;
}>;

/** Single unified JSON-serializable specification for `WorkspaceQueryStore.watch`. */
export type LiveQuerySpec = Readonly<{
  aggregate?: LiveQueryAggregateSpec;
  /** Optional sensitivity clearance ceiling (`clearance ⊒ row.sensitivity`), pre-filtering all source legs before join/aggregate/sort. */
  clearance?: SensitivityLabel;
  from: LiveQuerySourceSpec;
  groupedTopK?: LiveQueryGroupedTopKSpec;
  interval?: LiveQueryIntervalSpec;
  joins?: readonly LiveQueryJoinSpec[];
  /** Window size (default `200`, max `10_000`; `0` allowed for count-only views). */
  limit?: number;
  /** Window offset (default `0`). */
  offset?: number;
  orderBy?: readonly QuerySortSpec[];
  pivot?: LiveQueryPivotSpec;
  /** Post-sort field projection (`outputKey -> fieldPath`), allowing sorting on unprojected fields. */
  project?: Readonly<Record<string, string>>;
  schedule?: LiveQueryScheduleSpec;
  sensitivityLattice?: SensitivityLattice;
  /** Optional post-join filter (`base.*` / `<alias>.*` when `joins` is present; source paths otherwise). */
  where?: RecordFilter;
}>;

/** Inferred element row type for a `LiveQuerySpec`. */
export type InferLiveQueryRow<TSpec extends LiveQuerySpec> =
  TSpec extends Readonly<{ aggregate: LiveQueryAggregateSpec }>
    ? RecordAggregateGroup
    : TSpec extends Readonly<{ project: Readonly<Record<string, string>> }>
      ? ProjectedQueryRow
      : TSpec extends Readonly<{
            joins: readonly [LiveQueryJoinSpec, ...LiveQueryJoinSpec[]];
          }>
        ? JoinedQueryRow<
            TSpec['from'] extends Readonly<{ kind: 'docs' }>
              ? DocSummary
              : QueryRecordRow
          >
        : TSpec extends Readonly<{ joins: readonly [] }>
          ? TSpec['from'] extends Readonly<{ kind: 'docs' }>
            ? DocSummary
            : QueryRecordRow
          : TSpec extends Readonly<{ joins: readonly LiveQueryJoinSpec[] }>
            ?
                | JoinedQueryRow<
                    TSpec['from'] extends Readonly<{ kind: 'docs' }>
                      ? DocSummary
                      : QueryRecordRow
                  >
                | (TSpec['from'] extends Readonly<{ kind: 'docs' }>
                    ? DocSummary
                    : QueryRecordRow)
            : TSpec['from'] extends Readonly<{ kind: 'docs' }>
              ? DocSummary
              : QueryRecordRow;

/** Inferred materialized data payload for a `LiveQuerySpec`. */
export type InferLiveQueryData<TSpec extends LiveQuerySpec> =
  TSpec extends Readonly<{ pivot: LiveQueryPivotSpec }>
    ? PivotQueryResult
    : TSpec extends Readonly<{ schedule: LiveQueryScheduleSpec }>
      ? CriticalPathResult
      : TSpec extends Readonly<{ groupedTopK: LiveQueryGroupedTopKSpec }>
        ? ReadonlyArray<GroupedTopKGroup<InferLiveQueryRow<TSpec>>>
        : ReadonlyArray<InferLiveQueryRow<TSpec>>;

/** Lifecycle status of a `WorkspaceLiveQuery` or `useWorkspaceQuery` result. */
export type WorkspaceLiveQueryStatus =
  | 'closed'
  | 'error'
  | 'idle'
  | 'loading'
  | 'ready';

/** Immutable snapshot exposed by `WorkspaceLiveQuery.snapshot()`. */
export type WorkspaceLiveQuerySnapshot<TData> = Readonly<{
  data: TData | undefined;
  error: unknown;
  /** Generation of the last published change to this view (unchanged on irrelevant commits). */
  indexGeneration: number;
  status: WorkspaceLiveQueryStatus;
  totalCount: number;
}>;

/** Live incrementally maintained query handle backed by pure-TS Z-set IVM inside `WorkspaceQueryStore`. */
export type WorkspaceLiveQuery<TData> = Readonly<{
  close: () => void;
  /** Resolves with the first `'ready'` snapshot, or rejects if the view errors or closes first. */
  ready: () => Promise<WorkspaceLiveQuerySnapshot<TData>>;
  snapshot: () => WorkspaceLiveQuerySnapshot<TData>;
  subscribe: (listener: () => void) => () => void;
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
  /** Optional authorized document snapshot used to incrementally update per-block cache when `storeBlocks: true`. */
  document?: EditorDocumentValue;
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
  blocksEnabled: boolean;
  docCount: number;
  ftsEnabled: boolean;
  indexGeneration: number;
  needsRebuild: boolean;
  recordCount: number;
  schemaFingerprint: string;
  schemaVersion: number;
  state: WorkspaceQueryCacheState;
  vectorReady: boolean;
}>;

/** Options for `WorkspaceQueryStore.attach`. */
export type WorkspaceQueryAttachOptions = Readonly<{
  /** Called if a background delta ingestion or reconciliation batch fails (e.g. storage quota error). */
  onError?: (error: unknown) => void;
  /** Whether to immediately reconcile existing cached docs against `workspace.list()` on attach (default `true`). */
  reconcile?: boolean;
}>;

/** Disposable, runtime-neutral SQLite and reactive IVM query store for workspaces. */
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
  /** Reads a paged `DocumentSkeleton` from the opt-in SQLite block cache (returns `null` when absent or `storeBlocks: false`). */
  getDocumentSkeleton: (
    docId: DocId,
    options?: Readonly<{
      expectedRevision?: string;
      layoutKey?: string;
      limit?: number;
      signal?: AbortSignal;
      start?: number;
    }>
  ) => Promise<DocumentSkeleton | null>;
  /** Runs lexical FTS5, vector-only, or Reciprocal Rank Fusion hybrid search with strict ACL confinement. */
  hybridSearchDocs: (spec: HybridDocSearchSpec) => Promise<HybridDocSearchPage>;
  /** Hydrates a requested range or set of block IDs O(K) from the opt-in SQLite block cache. */
  hydrateBlocks: (
    docId: DocId,
    query: DocumentBlockQuery,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<DocumentBlockBatch | null>;
  /** Applies an atomic batch of upserts, removals, and content invalidations directly. */
  ingest: (batch: WorkspaceQueryIngestBatch) => Promise<void>;
  queryDocs: (spec?: DocQuerySpec) => Promise<DocQueryPage>;
  /** Traverses parent-child document hierarchies (`ancestors` breadcrumbs or `descendants` subtrees) via recursive CTE. */
  queryHierarchy: (spec: DocHierarchySpec) => Promise<DocHierarchyResult>;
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
  /** Persists layout-scoped measured height hints (`#17`) without bumping `indexGeneration` or notifying live queries. */
  updateBlockHeightHints: (
    docId: DocId,
    layoutKey: string,
    hints: Readonly<Record<string, number>>
  ) => Promise<number>;
  /** Runs strict SQLite FTS5 `integrity-check` (`rank = 1`) and metadata validation. */
  verifyIntegrity: () => Promise<Readonly<{ ok: boolean; reason?: string }>>;
  /**
   * Opens a refcounted, incrementally maintained Z-set IVM view over this store.
   * Assumes a single writer owns mutations to the backing SQLite database.
   */
  watch: <const TSpec extends LiveQuerySpec>(
    spec: TSpec
  ) => WorkspaceLiveQuery<InferLiveQueryData<TSpec>>;
}>;

/** Structural `MessagePort` / `Worker` interface (DOM-free for headless bundles). */
export type QueryMessagePortLike = Readonly<{
  addEventListener: (
    type: 'error' | 'message' | 'messageerror',
    listener: (
      event: MessagePortEventLike &
        Readonly<{ error?: unknown; message?: string }>
    ) => void
  ) => void;
  close?: MessagePortLike['close'];
  postMessage: MessagePortLike['postMessage'];
  removeEventListener: (
    type: 'error' | 'message' | 'messageerror',
    listener: (
      event: MessagePortEventLike &
        Readonly<{ error?: unknown; message?: string }>
    ) => void
  ) => void;
  start?: MessagePortLike['start'];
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
  /** When `true`, forwards document snapshots for opt-in block caching across Worker RPC (default `false`). */
  storeBlocks?: boolean;
}>;
