import type { JsonEditorValue, JsonNode } from '../../core/change/tokens';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import {
  readDocumentSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../../core/sensitivity-document';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { EditorJsonValue } from '../../interfaces/json';
import {
  buildIndexedDocumentBlocks,
  DEFAULT_BLOCK_BATCH_MAX_BYTES,
  DEFAULT_SKELETON_PAGE_LIMIT,
  type DocumentBlockBatch,
  type DocumentBlockQuery,
  type DocumentSkeleton,
  type DocumentSkeletonBlock,
  type HydratedDocumentBlock,
  MAX_SKELETON_PAGE_LIMIT,
} from '../../sync/wire/skeleton';
import { WorkspaceError } from '../errors';
import type {
  DocId,
  DocSummary,
  Workspace,
  WorkspaceDelta,
  WorkspaceDocDelta,
} from '../types';
import { WorkspaceQueryError } from './errors';
import {
  canonicalizeJsonText,
  computeDocContentHash,
  computeRecordsFingerprint,
  extractDocumentBodyText,
  extractPublicDocumentRecords,
  isPublicQueryRecordSet,
  serializeSummaryJson,
} from './extract';
import {
  buildScopeTokensForSummary,
  compileShapeFilterToFtsScope,
  segmentFtsText,
  stripSyntheticCjkBreaks,
} from './fts-text';
import {
  type AuthorizedLexicalRow,
  computeAuthorizedBm25Scores,
  fuseReciprocalRank,
  MAX_HYBRID_CANDIDATES,
  validateHybridSearchSpec,
} from './hybrid';
import { createLiveViewHost, type LiveViewHost } from './ivm/host';
import {
  assertSupportedSqliteVersion,
  assertUtf8SqliteEncoding,
  buildCreateSchemaStatements,
  buildDropOwnedStatements,
  buildFtsTriggerStatements,
  normalizeSchemaConfig,
  WORKSPACE_QUERY_SCHEMA_VERSION,
} from './schema';
import {
  buildKeysetCursorPredicate,
  buildOrderBySql,
  buildSearchSortPlan,
  buildSortTerms,
  compileRecordFilterToSql,
  compileShapeFilterToSql,
  compileStoreFts5Query,
  computeQueryFingerprint,
  createSnippetSentinels,
  decodeQueryCursor,
  encodeQueryCursor,
  normalizeFtsSearchFields,
  parseSnippetSegments,
} from './sql-compiler';
import { compileAggregateRecordsQuery } from './store-aggregate';
import { compileHierarchyQuery, decodeHierarchyRows } from './store-hierarchy';
import type {
  BodyTextExtractor,
  CreateWorkspaceQueryStoreOptions,
  DocHierarchyResult,
  DocHierarchySpec,
  DocQueryPage,
  DocQuerySpec,
  DocSearchField,
  DocSearchHit,
  DocSearchPage,
  DocSearchSpec,
  HybridDocSearchHit,
  HybridDocSearchPage,
  HybridDocSearchSpec,
  InferLiveQueryData,
  LiveQuerySpec,
  QueryRecordRow,
  RecordAggregateResult,
  RecordAggregateSpec,
  RecordQueryPage,
  RecordQuerySpec,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  VectorSearchHit,
  WorkspaceLiveQuery,
  WorkspaceQueryAttachOptions,
  WorkspaceQueryCacheState,
  WorkspaceQueryChangeEvent,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
  WorkspaceQueryStore,
  WorkspaceQueryStoreStatus,
} from './types';

const isBenignColdReadError = (error: unknown): boolean =>
  error instanceof WorkspaceError &&
  (error.code === 'destroyed' ||
    error.code === 'doc-not-found' ||
    error.code === 'doc-unavailable');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 1000;
const MAX_BATCH_PARAMS = 80;
const MAX_DRIVER_BATCH_STMTS = 250;

const clampLimit = (limit: number | undefined): number => {
  if (limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Query limit must be an integer between 1 and ${MAX_LIMIT}, got ${String(limit)}.`
    );
  }

  return limit;
};

const checkAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) {
    throw new WorkspaceQueryError('aborted', 'Workspace query aborted.');
  }
};

const awaitWithAbort = <T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      new WorkspaceQueryError('aborted', 'Workspace query aborted.')
    );
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new WorkspaceQueryError('aborted', 'Workspace query aborted.'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
};

const normalizeRecordValueText = (value: EditorJsonValue | string): string => {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;

      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'Record value must be a JSON object.'
        );
      }

      return canonicalizeJsonText(parsed);
    } catch (error) {
      if (error instanceof WorkspaceQueryError) throw error;
      throw new WorkspaceQueryError(
        'invalid-query',
        'Record value string must be valid JSON.',
        { cause: error }
      );
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'Record value must be a JSON object.'
    );
  }

  return canonicalizeJsonText(value);
};

const appendChunkedInserts = (
  stmts: SqliteStatement[],
  tableSql: string,
  columnsSql: string,
  colsPerRow: number,
  rows: ReadonlyArray<readonly SqliteValue[]>,
  conflictSql = ''
): void => {
  if (rows.length === 0) return;
  const maxRowsPerStmt = Math.max(1, Math.floor(MAX_BATCH_PARAMS / colsPerRow));
  const rowPlaceholders = `(${Array.from({ length: colsPerRow }, () => '?').join(', ')})`;

  for (let i = 0; i < rows.length; i += maxRowsPerStmt) {
    const slice = rows.slice(i, i + maxRowsPerStmt);
    const params: SqliteValue[] = [];

    for (const row of slice) {
      params.push(...row);
    }
    const valuesSql = slice.map(() => rowPlaceholders).join(', ');

    stmts.push({
      params,
      sql: `INSERT INTO ${tableSql} (${columnsSql}) VALUES ${valuesSql}${conflictSql}`,
    });
  }
};

const isWorkspaceSource = <TEditor extends EditorRuntimeCarrier>(
  source: Workspace<TEditor> | readonly WorkspaceQueryIngestDoc[]
): source is Workspace<TEditor> => !Array.isArray(source);

const readSyncWorkspaceDoc = <TEditor extends EditorRuntimeCarrier>(
  workspace: Workspace<TEditor>,
  docId: DocId,
  bodyTextExtractor: BodyTextExtractor,
  includeDocument = false
): Readonly<{
  bodyText: string;
  document?: EditorDocumentValue;
  records: Readonly<Record<string, Readonly<Record<string, string>>>>;
}> | null => {
  const handle = workspace.doc(docId);
  const editor = handle.editor();

  if (editor === null) return null;
  const value = (editor as unknown as Editor).read.value();

  return {
    bodyText: bodyTextExtractor(value, docId),
    ...(includeDocument ? { document: value } : {}),
    records: extractPublicDocumentRecords(value),
  };
};

type StagedDeltaEntry =
  | Readonly<{ kind: 'clear' }>
  | Readonly<{ docId: DocId; kind: 'remove' }>
  | Readonly<{ kind: 'invalidate-content'; summary: DocSummary }>
  | Readonly<{
      bodyChanged: boolean;
      bodyText?: string;
      docId: DocId;
      document?: EditorDocumentValue;
      kind: 'upsert';
      needsColdRead: boolean;
      recordDelta: Extract<
        WorkspaceDocDelta,
        { kind: 'upsert' }
      >['recordDelta'];
      recordsSync?: Readonly<Record<string, Readonly<Record<string, string>>>>;
      summary: DocSummary;
    }>;

type StagedDeltaPacket = Readonly<{
  deltaSeq: number;
  entries: readonly StagedDeltaEntry[];
  extractionError?: unknown;
  grantGeneration: number;
}>;

const stageWorkspaceDelta = (
  workspace: Workspace<EditorRuntimeCarrier>,
  delta: WorkspaceDelta,
  bodyTextExtractor: BodyTextExtractor,
  storeBlocks = false
): StagedDeltaPacket => {
  const entries: StagedDeltaEntry[] = [];

  try {
    for (const entry of delta.entries) {
      if (entry.kind === 'clear') {
        entries.push({ kind: 'clear' });
        continue;
      }
      if (entry.kind === 'remove') {
        entries.push({ docId: entry.docId, kind: 'remove' });
        continue;
      }
      if (entry.kind === 'invalidate-content') {
        entries.push({ kind: 'invalidate-content', summary: entry.summary });
        continue;
      }

      const editor = workspace.doc(entry.docId).editor();

      if (editor !== null) {
        const value = (editor as unknown as Editor).read.value();

        entries.push({
          bodyChanged: entry.bodyChanged,
          bodyText: entry.bodyChanged
            ? bodyTextExtractor(value, entry.docId)
            : undefined,
          docId: entry.docId,
          ...(storeBlocks && entry.bodyChanged ? { document: value } : {}),
          kind: 'upsert',
          needsColdRead: false,
          recordDelta: entry.recordDelta,
          recordsSync:
            entry.recordDelta.kind === 'replace'
              ? extractPublicDocumentRecords(value)
              : undefined,
          summary: entry.summary,
        });
      } else {
        entries.push({
          bodyChanged: entry.bodyChanged,
          docId: entry.docId,
          kind: 'upsert',
          needsColdRead:
            entry.bodyChanged || entry.recordDelta.kind === 'replace',
          recordDelta: entry.recordDelta,
          summary: entry.summary,
        });
      }
    }

    return {
      deltaSeq: delta.deltaSeq,
      entries,
      grantGeneration: delta.grantGeneration,
    };
  } catch (error) {
    return {
      deltaSeq: delta.deltaSeq,
      entries: [],
      extractionError: error,
      grantGeneration: delta.grantGeneration,
    };
  }
};

/**
 * Creates a strictly disposable, runtime-neutral SQLite query store for workspaces
 * supporting external-content FTS5 BM25 search, JSON1 generated columns, keyset pagination,
 * large-scale CRDT record queries and aggregations, and O(delta) `Workspace` ingestion.
 */
export const createWorkspaceQueryStore = async (
  options: CreateWorkspaceQueryStoreOptions
): Promise<WorkspaceQueryStore> => {
  if (
    !options ||
    typeof options.driver !== 'object' ||
    options.driver === null
  ) {
    throw new WorkspaceQueryError(
      'invalid-config',
      'createWorkspaceQueryStore requires a SqliteQueryDriver.'
    );
  }

  const { driver } = options;
  const { vectorIndex } = options;
  const defaultSensitivityLattice: SensitivityLattice =
    options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const sensitivityLabelProperty =
    options.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const storeDefaultClearance: SensitivityLabel | undefined =
    options.clearance !== undefined
      ? defaultSensitivityLattice.normalize(options.clearance)
      : undefined;

  const resolveEffectiveClearances = (
    callClearance: SensitivityLabel | undefined,
    callLattice: SensitivityLattice | undefined
  ): Readonly<{
    clearances: readonly SensitivityLabel[];
    lattice: SensitivityLattice;
  }> => {
    const lattice = callLattice ?? defaultSensitivityLattice;
    const clearances: SensitivityLabel[] = [];

    if (storeDefaultClearance !== undefined) {
      clearances.push(lattice.normalize(storeDefaultClearance));
    }
    if (callClearance !== undefined) {
      try {
        clearances.push(lattice.normalize(callClearance));
      } catch (error) {
        throw new WorkspaceQueryError(
          'invalid-query',
          error instanceof Error ? error.message : 'Invalid clearance label.'
        );
      }
    }

    return { clearances, lattice };
  };

  const buildSensitivitySqlPredicate = async (
    table: 'docs' | 'records',
    alias: string,
    clearances: readonly SensitivityLabel[],
    lattice: SensitivityLattice
  ): Promise<Readonly<{
    params: readonly SqliteValue[];
    sql: string;
  }> | null> => {
    if (clearances.length === 0) return null;
    const distinctRows = await runDriverQuery<{
      sensitivity_json: SqliteValue;
    }>(
      `SELECT DISTINCT sensitivity_json FROM "${p}${table}" WHERE sensitivity_json IS NOT NULL`
    );
    const allowed: string[] = [];

    for (const row of distinctRows) {
      if (typeof row.sensitivity_json !== 'string') continue;
      try {
        const parsed = lattice.normalize(JSON.parse(row.sensitivity_json));

        if (clearances.every((c) => lattice.dominates(c, parsed))) {
          allowed.push(row.sensitivity_json);
        }
      } catch {
        // Malformed or unknown labels fail closed (excluded).
      }
    }

    if (allowed.length === 0) {
      return { params: [], sql: `${alias}.sensitivity_json IS NULL` };
    }

    return {
      params: [JSON.stringify(allowed)],
      sql: `(${alias}.sensitivity_json IS NULL OR ${alias}.sensitivity_json IN (SELECT value FROM json_each(?)))`,
    };
  };

  const parseStoredSensitivity = (
    raw: SqliteValue | undefined
  ): SensitivityLabel | undefined => {
    if (typeof raw !== 'string' || raw.length === 0) return undefined;
    try {
      return defaultSensitivityLattice.normalize(JSON.parse(raw));
    } catch {
      return defaultSensitivityLattice.top;
    }
  };

  const extractRecordSensitivityJson = (
    rawRecordJson: string
  ): string | null => {
    try {
      const parsed = JSON.parse(rawRecordJson) as unknown;
      const label = readExplicitSensitivityLabelFailClosed(
        parsed,
        defaultSensitivityLattice,
        sensitivityLabelProperty
      );

      if (!label) return null;

      return canonicalizeJsonText(label);
    } catch {
      return null;
    }
  };

  const config = normalizeSchemaConfig(options);
  const p = config.tablePrefix;
  const hasScopeTokens = config.ftsFilterFields.length > 0;
  const ftsFilterFieldSet = new Set(config.ftsFilterFields);
  const bodyTextExtractor: BodyTextExtractor =
    options.bodyTextExtractor ?? ((doc) => extractDocumentBodyText(doc));
  let clearEpoch = 0;
  const invalidatedContentDocs = new Set<DocId>();
  const revocationEpochByDoc = new Map<DocId, number>();
  const bumpDocRevocation = (docId: DocId): void => {
    revocationEpochByDoc.set(docId, (revocationEpochByDoc.get(docId) ?? 0) + 1);
  };
  const docRevocationFence = (
    docId: DocId
  ): Readonly<{ clear: number; doc: number }> => ({
    clear: clearEpoch,
    doc: revocationEpochByDoc.get(docId) ?? 0,
  });

  const runDriverExec = async (
    sql: string,
    params?: readonly SqliteValue[]
  ): Promise<void> => {
    try {
      await driver.exec(sql, params);
    } catch (error) {
      throw new WorkspaceQueryError(
        'driver-error',
        error instanceof Error ? error.message : 'SQLite driver exec failed.',
        { cause: error }
      );
    }
  };

  const runDriverQuery = async <TRow extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ): Promise<readonly TRow[]> => {
    try {
      return await driver.query<TRow>(sql, params);
    } catch (error) {
      throw new WorkspaceQueryError(
        'driver-error',
        error instanceof Error ? error.message : 'SQLite driver query failed.',
        { cause: error }
      );
    }
  };

  let cacheState: WorkspaceQueryCacheState = 'uninitialized';
  let indexGeneration = 0;
  let closed = false;
  let closing = false;
  let closePromise: Promise<void> | null = null;
  let liveViewHost: LiveViewHost | null = null;

  const markNeedsRebuildBestEffort = async (cause?: unknown): Promise<void> => {
    cacheState = 'rebuilding';
    liveViewHost?.onNeedsRebuild(cause);
    if (closed) return;
    try {
      await driver.exec(
        `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
        ['state', 'rebuilding']
      );
    } catch {
      // Best-effort persistence; in-memory cacheState is already 'rebuilding'.
    }
  };

  const executeStatements = async (
    statements: readonly SqliteStatement[],
    allowChunkedBatch: boolean
  ): Promise<void> => {
    if (statements.length === 0) return;
    if (typeof driver.batch === 'function') {
      try {
        if (!allowChunkedBatch || statements.length <= MAX_DRIVER_BATCH_STMTS) {
          await driver.batch(statements);
        } else {
          for (let i = 0; i < statements.length; i += MAX_DRIVER_BATCH_STMTS) {
            await driver.batch(statements.slice(i, i + MAX_DRIVER_BATCH_STMTS));
          }
        }
      } catch (error) {
        throw new WorkspaceQueryError(
          'driver-error',
          error instanceof Error
            ? error.message
            : 'SQLite driver batch failed.',
          { cause: error }
        );
      }

      return;
    }

    // Exec-only drivers may share a connection with authoritative storage (e.g. sqliteStorageAdapter),
    // so never hold a connection-wide BEGIN/ROLLBACK across async awaits; mark the disposable cache
    // rebuilding on mid-batch failure instead of risking rollback of co-located writes.
    try {
      for (const stmt of statements) {
        await runDriverExec(stmt.sql, stmt.params);
      }
    } catch (error) {
      await markNeedsRebuildBestEffort(error);
      throw error;
    }
  };

  const versionRows = await runDriverQuery<{ v: SqliteValue }>(
    'SELECT sqlite_version() AS v'
  );

  assertSupportedSqliteVersion(versionRows[0]?.v, config.tokenizer);

  try {
    const encodingRows = await runDriverQuery('PRAGMA encoding');
    const firstRow = encodingRows[0];
    const encodingVal =
      firstRow?.encoding ?? (firstRow ? Object.values(firstRow)[0] : undefined);

    assertUtf8SqliteEncoding(encodingVal);
  } catch (error) {
    if (
      error instanceof WorkspaceQueryError &&
      error.code === 'unsupported-sqlite'
    ) {
      throw error;
    }
    // Drivers that do not expose PRAGMA encoding default to SQLite UTF-8.
  }

  const assertOpen = (): void => {
    if (closed || closing) {
      throw new WorkspaceQueryError(
        'closed',
        'WorkspaceQueryStore has been closed.'
      );
    }
  };

  const resetSchema = async (
    initialState: 'rebuilding' | 'uninitialized',
    includeFtsTriggers: boolean,
    preservedGeneration: number
  ): Promise<void> => {
    const stmts = [
      ...buildDropOwnedStatements(p),
      ...buildCreateSchemaStatements(config, {
        includeFtsTriggers,
        initialIndexGeneration: preservedGeneration,
        initialState,
      }),
    ];

    try {
      await executeStatements(stmts, false);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);

      if (
        config.fts &&
        (/no such module:\s*fts5/i.test(msg) || /no such tokenizer/i.test(msg))
      ) {
        throw new WorkspaceQueryError(
          'unsupported-sqlite',
          `SQLite build lacks FTS5${config.tokenizer === 'trigram' ? ' trigram' : ''} support; pass { fts: false } or enable SQLITE_ENABLE_FTS5.`,
          { cause: error }
        );
      }
      throw error;
    }
    cacheState = initialState;
    indexGeneration = preservedGeneration;
  };

  const tryLoadMeta = async (): Promise<boolean> => {
    try {
      const rows = await runDriverQuery<{
        key: SqliteValue;
        value: SqliteValue;
      }>(`SELECT key, value FROM "${p}meta"`);
      const map = new Map<string, string>();

      for (const row of rows) {
        if (typeof row.key === 'string' && typeof row.value === 'string') {
          map.set(row.key, row.value);
        }
      }
      const genVal = Number.parseInt(map.get('index_generation') ?? '0', 10);

      if (Number.isSafeInteger(genVal) && genVal > indexGeneration) {
        indexGeneration = genVal;
      }
      if (
        map.get('schema_version') !== String(WORKSPACE_QUERY_SCHEMA_VERSION) ||
        map.get('schema_fingerprint') !== config.schemaFingerprint
      ) {
        return false;
      }
      const stateVal = map.get('state');

      if (stateVal !== 'ready' && stateVal !== 'uninitialized') {
        return false;
      }

      cacheState = stateVal;

      return true;
    } catch {
      return false;
    }
  };

  if (!(await tryLoadMeta())) {
    await resetSchema('uninitialized', true, indexGeneration);
  }

  let writeTail: Promise<void> = Promise.resolve();
  let pendingWriteCount = 0;
  let activeReadCount = 0;
  const readDrainWaiters: Array<() => void> = [];
  const listeners = new Set<(event: WorkspaceQueryChangeEvent) => void>();

  const enqueueWrite = <T>(fn: () => Promise<T>): Promise<T> => {
    pendingWriteCount += 1;
    const run = writeTail.then(
      async () => {
        await awaitActiveReads();

        return fn();
      },
      async () => {
        await awaitActiveReads();

        return fn();
      }
    );

    writeTail = run.then(
      () => {
        pendingWriteCount -= 1;
      },
      () => {
        pendingWriteCount -= 1;
      }
    );

    return run;
  };

  const awaitWriteBarrier = async (signal?: AbortSignal): Promise<void> => {
    checkAborted(signal);
    for (;;) {
      const tail = writeTail;

      if (pendingWriteCount <= 0) break;
      await awaitWithAbort(tail, signal);
      checkAborted(signal);
    }
  };

  const awaitActiveReads = async (): Promise<void> => {
    if (activeReadCount <= 0) return;

    await new Promise<void>((resolve) => {
      readDrainWaiters.push(resolve);
    });
  };

  const withReadGuard = async <T>(
    signal: AbortSignal | undefined,
    fn: (snapshotGen: number) => Promise<T>,
    readOptions: Readonly<{ allowWhileRebuilding?: boolean }> = {}
  ): Promise<T> => {
    assertOpen();
    await awaitWriteBarrier(signal);
    assertOpen();
    checkAborted(signal);
    if (!readOptions.allowWhileRebuilding && cacheState === 'rebuilding') {
      throw new WorkspaceQueryError(
        'rebuilding',
        'WorkspaceQueryStore requires rebuild() before serving queries.'
      );
    }
    activeReadCount += 1;
    const snapshotGen = indexGeneration;

    try {
      const result = await fn(snapshotGen);

      checkAborted(signal);

      return result;
    } finally {
      activeReadCount -= 1;
      if (activeReadCount === 0 && readDrainWaiters.length > 0) {
        const waiters = readDrainWaiters.splice(0);

        for (const wake of waiters) wake();
      }
    }
  };

  const notifyListeners = (event: WorkspaceQueryChangeEvent): void => {
    if (listeners.size === 0) return;
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures so committed writes stay intact.
      }
    }
  };

  const queryExistingRecordSetsForDocs = async (
    docIds: readonly DocId[]
  ): Promise<string[]> => {
    if (docIds.length === 0) return [];
    const found = new Set<string>();

    for (let i = 0; i < docIds.length; i += MAX_BATCH_PARAMS) {
      const slice = docIds.slice(i, i + MAX_BATCH_PARAMS);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = await runDriverQuery<{ record_set: SqliteValue }>(
        `SELECT DISTINCT record_set FROM "${p}records" WHERE doc_id IN (${placeholders})`,
        slice
      );

      for (const row of rows) {
        if (typeof row.record_set === 'string') {
          found.add(row.record_set);
        }
      }
    }

    return [...found];
  };

  const queryExistingGrantGenerations = async (
    docIds: readonly DocId[]
  ): Promise<Map<DocId, number>> => {
    const map = new Map<DocId, number>();

    for (let i = 0; i < docIds.length; i += MAX_BATCH_PARAMS) {
      const slice = docIds.slice(i, i + MAX_BATCH_PARAMS);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = await runDriverQuery<{
        doc_id: SqliteValue;
        grant_generation: SqliteValue;
      }>(
        `SELECT doc_id, grant_generation FROM "${p}docs" WHERE doc_id IN (${placeholders})`,
        slice
      );

      for (const row of rows) {
        if (typeof row.doc_id === 'string') {
          map.set(row.doc_id as DocId, Number(row.grant_generation ?? 0));
        }
      }
    }

    return map;
  };

  const buildIncrementalBlockUpsertStatements = async (
    docId: DocId,
    document: JsonEditorValue,
    grantGen: number,
    isBulk: boolean
  ): Promise<readonly SqliteStatement[]> => {
    const indexed = buildIndexedDocumentBlocks(document, {
      revisionContext: `${docId}\0${grantGen}`,
    });
    const stmts: SqliteStatement[] = [];
    const existingByIndex = new Map<
      number,
      Readonly<{ hash: string; id: string; type: string }>
    >();
    let existingCount = 0;

    if (!isBulk) {
      const existingRows = await runDriverQuery<{
        block_hash: SqliteValue;
        block_id: SqliteValue;
        block_index: SqliteValue;
        block_type: SqliteValue;
      }>(
        `SELECT block_index, block_id, block_type, block_hash FROM "${p}doc_blocks" WHERE doc_id = ? ORDER BY block_index ASC`,
        [docId]
      );

      existingCount = existingRows.length;
      for (const row of existingRows) {
        const idx = Number(row.block_index);

        existingByIndex.set(idx, {
          hash: String(row.block_hash ?? ''),
          id: String(row.block_id ?? ''),
          type: String(row.block_type ?? ''),
        });
      }
    }

    if (!isBulk && existingCount > indexed.blockCount) {
      stmts.push({
        params: [docId, indexed.blockCount],
        sql: `DELETE FROM "${p}doc_blocks" WHERE doc_id = ? AND block_index >= ?`,
      });
    }

    const changedRows: Array<readonly SqliteValue[]> = [];

    for (let i = 0; i < indexed.blockCount; i += 1) {
      const meta = indexed.blocks[i];
      const prev = existingByIndex.get(i);

      if (
        prev !== undefined &&
        prev.id === meta.id &&
        prev.hash === meta.hash &&
        prev.type === meta.type
      ) {
        continue;
      }
      changedRows.push([
        docId,
        i,
        meta.id,
        meta.type,
        meta.hash,
        meta.byteLength,
        JSON.stringify(indexed.nodes[i]),
      ]);
    }

    if (changedRows.length > 0) {
      appendChunkedInserts(
        stmts,
        `"${p}doc_blocks"`,
        'doc_id, block_index, block_id, block_type, block_hash, byte_length, block_json',
        7,
        changedRows,
        ' ON CONFLICT(doc_id, block_index) DO UPDATE SET block_id = excluded.block_id, block_type = excluded.block_type, block_hash = excluded.block_hash, byte_length = excluded.byte_length, block_json = excluded.block_json'
      );
    }

    stmts.push({
      params: [
        docId,
        indexed.viewRevision,
        indexed.blockCount,
        indexed.schema ?? null,
        Date.now(),
      ],
      sql: `INSERT OR REPLACE INTO "${p}doc_skeletons" (doc_id, view_revision, block_count, schema, updated_at) VALUES (?, ?, ?, ?, ?)`,
    });

    return stmts;
  };

  const buildDocUpsertStatements = (
    doc: WorkspaceQueryIngestDoc,
    isBulkInsert: boolean,
    fallbackGrantGen: number
  ): Readonly<{
    recordSets: readonly string[];
    statements: readonly SqliteStatement[];
  }> => {
    const { summary } = doc;
    const docId = summary.id;
    const { title } = summary;
    const titleFts = config.fts ? segmentFtsText(title, config.tokenizer) : '';
    const collection = summary.collection ?? null;
    const uniqueTags = [...new Set(summary.tags)];
    const uniqueAliases = [...new Set(summary.aliases)];
    const tagsText = config.fts
      ? segmentFtsText(uniqueTags.join(' '), config.tokenizer)
      : uniqueTags.join(' ');
    const aliasesText = config.fts
      ? segmentFtsText(uniqueAliases.join(' '), config.tokenizer)
      : uniqueAliases.join(' ');
    const scopeTokens = hasScopeTokens
      ? buildScopeTokensForSummary(summary, config.ftsFilterFields)
      : '';
    const tagsJson = canonicalizeJsonText(summary.tags);
    const aliasesJson = canonicalizeJsonText(summary.aliases);
    const propertiesJson = canonicalizeJsonText(summary.properties);
    let effectiveSummary = summary;
    let docSensitivity: SensitivityLabel | undefined = summary.sensitivity
      ? defaultSensitivityLattice.normalize(summary.sensitivity)
      : undefined;

    if (doc.document !== undefined) {
      const docSummarySens = readDocumentSensitivity(doc.document, {
        labelProperty: sensitivityLabelProperty,
        lattice: defaultSensitivityLattice,
      });

      if (
        !defaultSensitivityLattice.equals(
          docSummarySens.maxLabel,
          defaultSensitivityLattice.bottom
        )
      ) {
        docSensitivity = docSensitivity
          ? defaultSensitivityLattice.join(
              docSensitivity,
              docSummarySens.maxLabel
            )
          : docSummarySens.maxLabel;
      }
    }

    if (docSensitivity !== undefined) {
      effectiveSummary = Object.freeze({
        ...summary,
        sensitivity: docSensitivity,
      });
    }

    const docSensitivityJson =
      docSensitivity !== undefined
        ? canonicalizeJsonText(docSensitivity)
        : null;
    const summaryJson = serializeSummaryJson(effectiveSummary);
    const grantGen = doc.grantGeneration ?? fallbackGrantGen;
    const stmts: SqliteStatement[] = [];
    const touchedSets = new Set<string>();

    const recordSync =
      doc.recordSync ??
      (doc.records !== undefined
        ? { kind: 'replace' as const, records: doc.records }
        : { kind: 'unchanged' as const });

    let normalizedReplaceRecords:
      | Record<string, Record<string, string>>
      | undefined;

    if (recordSync.kind === 'replace') {
      normalizedReplaceRecords = Object.create(null) as Record<
        string,
        Record<string, string>
      >;
      for (const [setName, setEntries] of Object.entries(recordSync.records)) {
        if (!isPublicQueryRecordSet(setName)) continue;
        touchedSets.add(setName);
        const setOut = Object.create(null) as Record<string, string>;

        for (const [recordId, rawVal] of Object.entries(setEntries)) {
          setOut[recordId] = normalizeRecordValueText(rawVal);
        }
        normalizedReplaceRecords[setName] = setOut;
      }
    }

    const hasFullContent =
      isBulkInsert ||
      (doc.bodyText !== undefined && normalizedReplaceRecords !== undefined);
    const recordsFp =
      normalizedReplaceRecords !== undefined
        ? computeRecordsFingerprint(normalizedReplaceRecords)
        : '';

    const docInsertCols = hasScopeTokens
      ? 'doc_id, title, title_fts, collection, body_text, tags_text, aliases_text, scope_tokens, tags_json, aliases_json, properties_json, summary_json, summary_revision, grant_generation, content_hash, sensitivity_json'
      : 'doc_id, title, title_fts, collection, body_text, tags_text, aliases_text, tags_json, aliases_json, properties_json, summary_json, summary_revision, grant_generation, content_hash, sensitivity_json';
    const docInsertPlaceholders = hasScopeTokens
      ? '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?'
      : '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?';
    const scopeUpdateSql = hasScopeTokens
      ? ', scope_tokens = excluded.scope_tokens'
      : '';

    if (isBulkInsert || doc.bodyText !== undefined) {
      const rawBodyText = doc.bodyText ?? '';
      const bodyText = config.fts
        ? segmentFtsText(rawBodyText, config.tokenizer)
        : rawBodyText;
      const contentHash = hasFullContent
        ? computeDocContentHash(summaryJson, rawBodyText, recordsFp)
        : '';

      stmts.push({
        params: [
          docId,
          title,
          titleFts,
          collection,
          bodyText,
          tagsText,
          aliasesText,
          ...(hasScopeTokens ? [scopeTokens] : []),
          tagsJson,
          aliasesJson,
          propertiesJson,
          summaryJson,
          summary.summaryRevision,
          grantGen,
          contentHash,
          docSensitivityJson,
        ],
        sql: isBulkInsert
          ? `INSERT INTO "${p}docs" (${docInsertCols}) VALUES (${docInsertPlaceholders})`
          : `INSERT INTO "${p}docs" (${docInsertCols}) VALUES (${docInsertPlaceholders}) ON CONFLICT(doc_id) DO UPDATE SET title = excluded.title, title_fts = excluded.title_fts, collection = excluded.collection, body_text = excluded.body_text, tags_text = excluded.tags_text, aliases_text = excluded.aliases_text${scopeUpdateSql}, tags_json = excluded.tags_json, aliases_json = excluded.aliases_json, properties_json = excluded.properties_json, summary_json = excluded.summary_json, summary_revision = excluded.summary_revision, grant_generation = CASE WHEN excluded.grant_generation > 0 THEN excluded.grant_generation ELSE "${p}docs".grant_generation END, content_hash = excluded.content_hash, sensitivity_json = excluded.sensitivity_json`,
      });
    } else {
      stmts.push({
        params: [
          docId,
          title,
          titleFts,
          collection,
          '',
          tagsText,
          aliasesText,
          ...(hasScopeTokens ? [scopeTokens] : []),
          tagsJson,
          aliasesJson,
          propertiesJson,
          summaryJson,
          summary.summaryRevision,
          grantGen,
          '',
          docSensitivityJson,
        ],
        sql: `INSERT INTO "${p}docs" (${docInsertCols}) VALUES (${docInsertPlaceholders}) ON CONFLICT(doc_id) DO UPDATE SET title = excluded.title, title_fts = excluded.title_fts, collection = excluded.collection, tags_text = excluded.tags_text, aliases_text = excluded.aliases_text${scopeUpdateSql}, tags_json = excluded.tags_json, aliases_json = excluded.aliases_json, properties_json = excluded.properties_json, summary_json = excluded.summary_json, summary_revision = excluded.summary_revision, grant_generation = CASE WHEN excluded.grant_generation > 0 THEN excluded.grant_generation ELSE "${p}docs".grant_generation END, content_hash = '', sensitivity_json = excluded.sensitivity_json`,
      });
    }

    if (!isBulkInsert) {
      stmts.push(
        { params: [docId], sql: `DELETE FROM "${p}doc_tags" WHERE doc_id = ?` },
        {
          params: [docId],
          sql: `DELETE FROM "${p}doc_aliases" WHERE doc_id = ?`,
        },
        {
          params: [docId],
          sql: `DELETE FROM "${p}doc_links" WHERE source_id = ?`,
        }
      );
    }

    appendChunkedInserts(
      stmts,
      `"${p}doc_tags"`,
      'doc_id, tag',
      2,
      uniqueTags.map((tag) => [docId, tag])
    );
    appendChunkedInserts(
      stmts,
      `"${p}doc_aliases"`,
      'doc_id, alias',
      2,
      uniqueAliases.map((alias) => [docId, alias])
    );

    const resolvedLinks: Array<readonly SqliteValue[]> = [];
    let ordinal = 0;

    for (const link of summary.links) {
      if (link.resolved) {
        resolvedLinks.push([docId, ordinal, link.kind, link.targetId]);
        ordinal += 1;
      }
    }
    appendChunkedInserts(
      stmts,
      `"${p}doc_links"`,
      'source_id, ordinal, kind, target_id',
      4,
      resolvedLinks
    );

    if (
      recordSync.kind === 'replace' &&
      normalizedReplaceRecords !== undefined
    ) {
      if (!isBulkInsert) {
        stmts.push({
          params: [docId],
          sql: `DELETE FROM "${p}records" WHERE doc_id = ?`,
        });
      }
      const rows: Array<readonly SqliteValue[]> = [];

      for (const [setName, setEntries] of Object.entries(
        normalizedReplaceRecords
      )) {
        for (const [recordId, canonicalText] of Object.entries(setEntries)) {
          rows.push([
            docId,
            setName,
            recordId,
            canonicalText,
            extractRecordSensitivityJson(canonicalText),
          ]);
        }
      }
      appendChunkedInserts(
        stmts,
        `"${p}records"`,
        'doc_id, record_set, record_id, data_json, sensitivity_json',
        5,
        rows
      );
    } else if (recordSync.kind === 'ops') {
      const upsertRows: Array<readonly SqliteValue[]> = [];

      for (const [setName, writes] of Object.entries(recordSync.ops)) {
        if (!isPublicQueryRecordSet(setName)) continue;
        touchedSets.add(setName);
        for (const [recordId, rawVal] of Object.entries(writes)) {
          if (rawVal === null) {
            stmts.push({
              params: [docId, setName, recordId],
              sql: `DELETE FROM "${p}records" WHERE doc_id = ? AND record_set = ? AND record_id = ?`,
            });
          } else {
            const canonicalText = normalizeRecordValueText(rawVal);

            upsertRows.push([
              docId,
              setName,
              recordId,
              canonicalText,
              extractRecordSensitivityJson(canonicalText),
            ]);
          }
        }
      }
      appendChunkedInserts(
        stmts,
        `"${p}records"`,
        'doc_id, record_set, record_id, data_json, sensitivity_json',
        5,
        upsertRows,
        ' ON CONFLICT(doc_id, record_set, record_id) DO UPDATE SET data_json = excluded.data_json, sensitivity_json = excluded.sensitivity_json'
      );
    }

    return { recordSets: [...touchedSets], statements: stmts };
  };

  const applyIngestInternal = async (
    batch: WorkspaceQueryIngestBatch,
    ingestOptions?: Readonly<{
      silentLiveCommit?: boolean;
      suppressNotifications?: boolean;
    }>
  ): Promise<void> => {
    const clearAll = batch.clear === true;
    const upserts = batch.upserts ?? [];
    const removes = batch.removes ?? [];
    const invalidations = batch.invalidateContent ?? [];
    const batchGrantGen = batch.grantGeneration ?? 0;

    if (cacheState === 'rebuilding') {
      const isPurePurge =
        upserts.length === 0 &&
        (clearAll || removes.length > 0 || invalidations.length > 0);

      if (!isPurePurge) {
        throw new WorkspaceQueryError(
          'rebuilding',
          'WorkspaceQueryStore requires rebuild() before accepting incremental writes.'
        );
      }
    }

    if (
      !clearAll &&
      upserts.length === 0 &&
      removes.length === 0 &&
      invalidations.length === 0
    ) {
      return;
    }

    const stmts: SqliteStatement[] = [];
    const changedDocIds = new Set<DocId>();
    const changedRecordSets = new Set<string>();

    if (clearAll) {
      const [existingDocs, existingSets] = await Promise.all([
        runDriverQuery<{ doc_id: SqliteValue }>(
          `SELECT doc_id FROM "${p}docs"`
        ),
        runDriverQuery<{ record_set: SqliteValue }>(
          `SELECT DISTINCT record_set FROM "${p}records"`
        ),
      ]);

      for (const row of existingDocs) {
        if (typeof row.doc_id === 'string') {
          changedDocIds.add(row.doc_id as DocId);
        }
      }
      for (const row of existingSets) {
        if (typeof row.record_set === 'string') {
          changedRecordSets.add(row.record_set);
        }
      }

      if (clearAll) {
        clearEpoch += 1;
      }
      stmts.push(
        { sql: `DELETE FROM "${p}doc_tags"` },
        { sql: `DELETE FROM "${p}doc_aliases"` },
        { sql: `DELETE FROM "${p}doc_links"` },
        { sql: `DELETE FROM "${p}records"` },
        ...(config.storeBlocks
          ? [
              { sql: `DELETE FROM "${p}doc_block_heights"` },
              { sql: `DELETE FROM "${p}doc_blocks"` },
              { sql: `DELETE FROM "${p}doc_skeletons"` },
            ]
          : []),
        { sql: `DELETE FROM "${p}docs"` }
      );
    }

    // Detect cross-session grant bumps on summary-only upserts so cached body/records are cleared fail-closed.
    const summaryOnlyGrantCheckIds: DocId[] = [];

    if (!clearAll) {
      for (const doc of upserts) {
        const effectiveGrant = doc.grantGeneration ?? batchGrantGen;
        const hasBody = doc.bodyText !== undefined;
        const hasRecChange =
          doc.records !== undefined ||
          (doc.recordSync !== undefined && doc.recordSync.kind !== 'unchanged');

        if (effectiveGrant > 0 && !hasBody && !hasRecChange) {
          summaryOnlyGrantCheckIds.push(doc.summary.id);
        }
      }
    }

    const existingGrantGens =
      summaryOnlyGrantCheckIds.length > 0
        ? await queryExistingGrantGenerations(summaryOnlyGrantCheckIds)
        : new Map<DocId, number>();

    const effectiveInvalidations: DocSummary[] = [...invalidations];
    const effectiveUpserts: WorkspaceQueryIngestDoc[] = [];

    for (const doc of upserts) {
      const effectiveGrant = doc.grantGeneration ?? batchGrantGen;
      const prevGrant = existingGrantGens.get(doc.summary.id) ?? 0;

      if (
        !clearAll &&
        effectiveGrant > 0 &&
        prevGrant !== effectiveGrant &&
        doc.bodyText === undefined &&
        doc.records === undefined &&
        (doc.recordSync === undefined || doc.recordSync.kind === 'unchanged')
      ) {
        effectiveInvalidations.push(doc.summary);
      } else {
        effectiveUpserts.push(doc);
      }
    }

    if (!clearAll) {
      const docsDroppingRecords = new Set<DocId>();

      for (const id of removes) docsDroppingRecords.add(id);
      for (const summary of effectiveInvalidations) {
        docsDroppingRecords.add(summary.id);
      }
      for (const doc of effectiveUpserts) {
        const recordSync =
          doc.recordSync ??
          (doc.records !== undefined
            ? { kind: 'replace' as const, records: doc.records }
            : { kind: 'unchanged' as const });

        if (recordSync.kind === 'replace') {
          docsDroppingRecords.add(doc.summary.id);
        }
      }

      if (docsDroppingRecords.size > 0) {
        const previousSets = await queryExistingRecordSetsForDocs([
          ...docsDroppingRecords,
        ]);

        for (const s of previousSets) changedRecordSets.add(s);
      }
    }

    for (const docId of removes) {
      bumpDocRevocation(docId);
      changedDocIds.add(docId);
      stmts.push(
        { params: [docId], sql: `DELETE FROM "${p}doc_tags" WHERE doc_id = ?` },
        {
          params: [docId],
          sql: `DELETE FROM "${p}doc_aliases" WHERE doc_id = ?`,
        },
        {
          params: [docId],
          sql: `DELETE FROM "${p}doc_links" WHERE source_id = ?`,
        },
        { params: [docId], sql: `DELETE FROM "${p}records" WHERE doc_id = ?` },
        ...(config.storeBlocks
          ? [
              {
                params: [docId],
                sql: `DELETE FROM "${p}doc_block_heights" WHERE doc_id = ?`,
              },
              {
                params: [docId],
                sql: `DELETE FROM "${p}doc_blocks" WHERE doc_id = ?`,
              },
              {
                params: [docId],
                sql: `DELETE FROM "${p}doc_skeletons" WHERE doc_id = ?`,
              },
            ]
          : []),
        { params: [docId], sql: `DELETE FROM "${p}docs" WHERE doc_id = ?` }
      );
    }

    for (const summary of effectiveInvalidations) {
      bumpDocRevocation(summary.id);
      changedDocIds.add(summary.id);
      const built = buildDocUpsertStatements(
        {
          bodyText: '',
          grantGeneration: batchGrantGen,
          recordSync: { kind: 'replace', records: {} },
          summary,
        },
        false,
        batchGrantGen
      );

      stmts.push(...built.statements);
      if (config.storeBlocks) {
        stmts.push(
          {
            params: [summary.id],
            sql: `DELETE FROM "${p}doc_block_heights" WHERE doc_id = ?`,
          },
          {
            params: [summary.id],
            sql: `DELETE FROM "${p}doc_blocks" WHERE doc_id = ?`,
          },
          {
            params: [summary.id],
            sql: `DELETE FROM "${p}doc_skeletons" WHERE doc_id = ?`,
          }
        );
      }
    }

    for (const doc of effectiveUpserts) {
      changedDocIds.add(doc.summary.id);
      const built = buildDocUpsertStatements(doc, false, batchGrantGen);

      stmts.push(...built.statements);
      for (const s of built.recordSets) changedRecordSets.add(s);
      if (config.storeBlocks && doc.document !== undefined) {
        const blockStmts = await buildIncrementalBlockUpsertStatements(
          doc.summary.id,
          doc.document,
          doc.grantGeneration ?? batchGrantGen,
          clearAll
        );

        stmts.push(...blockStmts);
      }
    }

    const nextGen = indexGeneration + 1;

    stmts.push({
      params: ['index_generation', String(nextGen)],
      sql: `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
    });

    const liveCommitPlan =
      liveViewHost?.hasActiveViews() &&
      (!ingestOptions?.suppressNotifications || ingestOptions?.silentLiveCommit)
        ? {
            clearAll,
            effectiveInvalidations: JSON.parse(
              JSON.stringify(effectiveInvalidations)
            ) as readonly DocSummary[],
            effectiveUpserts: JSON.parse(
              JSON.stringify(effectiveUpserts)
            ) as readonly WorkspaceQueryIngestDoc[],
            removes: [...removes],
          }
        : null;

    await executeStatements(stmts, false);
    indexGeneration = nextGen;

    if (clearAll) {
      invalidatedContentDocs.clear();
    }
    for (const docId of removes) {
      invalidatedContentDocs.delete(docId);
    }
    for (const summary of effectiveInvalidations) {
      invalidatedContentDocs.add(summary.id);
    }
    for (const doc of effectiveUpserts) {
      if (doc.bodyText !== undefined || doc.document !== undefined) {
        invalidatedContentDocs.delete(doc.summary.id);
      }
    }

    if (vectorIndex) {
      if (clearAll) {
        await vectorIndex.clear?.();
      } else {
        const vectorDropIds = [
          ...new Set([
            ...removes,
            ...effectiveInvalidations.map((summary) => summary.id),
          ]),
        ];

        if (vectorDropIds.length > 0) {
          await vectorIndex.remove?.(vectorDropIds);
        }
      }
    }

    if (ingestOptions?.silentLiveCommit && liveCommitPlan !== null) {
      try {
        liveViewHost?.applySilentCommit(liveCommitPlan, indexGeneration);
      } catch (error) {
        await markNeedsRebuildBestEffort(error);
        throw error;
      }
    } else if (!ingestOptions?.suppressNotifications) {
      if (liveCommitPlan !== null) {
        try {
          liveViewHost?.onCommit(liveCommitPlan, indexGeneration);
        } catch (error) {
          await markNeedsRebuildBestEffort(error);
          throw error;
        }
      }
      notifyListeners(
        Object.freeze({
          changedDocIds: Object.freeze([...changedDocIds]),
          changedRecordSets: Object.freeze([...changedRecordSets]),
          indexGeneration,
          rebuilt: false,
        })
      );
    }
  };

  const applyStagedPacket = async (
    workspace: Workspace<EditorRuntimeCarrier>,
    packet: StagedDeltaPacket,
    ingestOptions?: Readonly<{
      silentLiveCommit?: boolean;
      suppressNotifications?: boolean;
    }>
  ): Promise<void> => {
    if (closed) return;
    if (packet.extractionError !== undefined) {
      await markNeedsRebuildBestEffort(packet.extractionError);
      throw packet.extractionError instanceof Error
        ? packet.extractionError
        : new WorkspaceQueryError(
            'driver-error',
            'Workspace bodyTextExtractor threw a non-Error value.',
            { cause: packet.extractionError }
          );
    }
    if (packet.entries.length === 0) return;

    let clear = false;
    let upserts: WorkspaceQueryIngestDoc[] = [];
    let removes: DocId[] = [];
    let invalidateContent: DocSummary[] = [];
    const touchedInSubBatch = new Set<DocId>();

    const flushSubBatch = async (): Promise<void> => {
      if (
        !clear &&
        upserts.length === 0 &&
        removes.length === 0 &&
        invalidateContent.length === 0
      ) {
        return;
      }
      await applyIngestInternal(
        {
          clear,
          grantGeneration: packet.grantGeneration,
          invalidateContent,
          removes,
          upserts,
        },
        ingestOptions
      );
      clear = false;
      upserts = [];
      removes = [];
      invalidateContent = [];
      touchedInSubBatch.clear();
    };

    for (const item of packet.entries) {
      if (item.kind === 'clear') {
        clear = true;
        upserts = [];
        removes = [];
        invalidateContent = [];
        touchedInSubBatch.clear();
        continue;
      }
      const itemDocId =
        item.kind === 'invalidate-content' ? item.summary.id : item.docId;

      if (touchedInSubBatch.has(itemDocId)) {
        await flushSubBatch();
      }
      touchedInSubBatch.add(itemDocId);

      if (item.kind === 'remove') {
        removes.push(item.docId);
        continue;
      }
      if (item.kind === 'invalidate-content') {
        invalidateContent.push(item.summary);
        continue;
      }

      let { bodyText } = item;
      let docValue = item.document;
      let recordsReplace = item.recordsSync;

      if (item.needsColdRead) {
        let coldDoc: EditorDocumentValue | null = null;

        try {
          coldDoc = await workspace.readDocument(item.docId);
        } catch (error) {
          if (!isBenignColdReadError(error)) {
            throw error;
          }
          coldDoc = null;
        }
        if (coldDoc !== null) {
          bodyText = bodyTextExtractor(coldDoc, item.docId);
          if (config.storeBlocks && item.bodyChanged) {
            docValue = coldDoc;
          }
          if (item.recordDelta.kind === 'replace') {
            recordsReplace = extractPublicDocumentRecords(coldDoc);
          }
        } else {
          if (item.bodyChanged) {
            bodyText = '';
          }
          if (item.recordDelta.kind === 'replace') {
            recordsReplace = {};
          }
        }
      }

      const recordSync =
        item.recordDelta.kind === 'ops'
          ? { kind: 'ops' as const, ops: item.recordDelta.ops }
          : item.recordDelta.kind === 'replace' && recordsReplace !== undefined
            ? { kind: 'replace' as const, records: recordsReplace }
            : { kind: 'unchanged' as const };

      upserts.push({
        ...(bodyText !== undefined ? { bodyText } : {}),
        ...(docValue !== undefined ? { document: docValue } : {}),
        grantGeneration: packet.grantGeneration,
        recordSync,
        summary: item.summary,
      });
    }

    await flushSubBatch();
  };

  let activeAttachment: {
    detach: () => void;
    onError?: (error: unknown) => void;
    workspace: Workspace<EditorRuntimeCarrier>;
  } | null = null;
  let activeRebuildWorkspace: Workspace<EditorRuntimeCarrier> | null = null;
  let lastRebuiltDeltaSeq = -1;

  const enqueueStagedDelta = (
    workspace: Workspace<EditorRuntimeCarrier>,
    packet: StagedDeltaPacket,
    onError?: (error: unknown) => void
  ): void => {
    if (closed || closing) return;
    if (packet.extractionError === undefined && packet.entries.length === 0) {
      return;
    }

    enqueueWrite(async () => {
      if (closed) return;
      if (packet.deltaSeq <= lastRebuiltDeltaSeq) return;
      try {
        await applyStagedPacket(workspace, packet);
      } catch (error) {
        if (
          error instanceof WorkspaceQueryError &&
          error.code === 'rebuilding'
        ) {
          return;
        }
        await markNeedsRebuildBestEffort();
        throw error;
      }
    }).catch((error: unknown) => {
      onError?.(error);
    });
  };

  const performRebuildDocs = async (
    docs: readonly WorkspaceQueryIngestDoc[],
    rebuildOptions?: Readonly<{ deferPublish?: boolean }>
  ): Promise<
    Readonly<{
      changedDocIds: readonly DocId[];
      changedRecordSets: readonly string[];
    }>
  > => {
    await awaitActiveReads();
    const nextGen = indexGeneration + 1;
    const previousDocIds = new Set<DocId>();

    if (vectorIndex) {
      try {
        const prevRows = await runDriverQuery<{ doc_id: SqliteValue }>(
          `SELECT doc_id FROM "${p}docs"`
        );

        for (const row of prevRows) {
          if (typeof row.doc_id === 'string') {
            previousDocIds.add(row.doc_id as DocId);
          }
        }
      } catch {
        // Table may not exist yet on initial uninitialized rebuild.
      }
    }

    try {
      await resetSchema('rebuilding', false, indexGeneration);

      const stmts: SqliteStatement[] = [];
      const changedDocIds: DocId[] = [];
      const changedRecordSets = new Set<string>();

      for (const doc of docs) {
        changedDocIds.push(doc.summary.id);
        const built = buildDocUpsertStatements(doc, true, 0);

        stmts.push(...built.statements);
        for (const s of built.recordSets) changedRecordSets.add(s);
        if (config.storeBlocks && doc.document !== undefined) {
          const blockStmts = await buildIncrementalBlockUpsertStatements(
            doc.summary.id,
            doc.document,
            doc.grantGeneration ?? 0,
            true
          );

          stmts.push(...blockStmts);
        }
      }

      if (config.fts) {
        stmts.push({
          sql: `INSERT INTO "${p}docs_fts"("${p}docs_fts") VALUES ('rebuild')`,
        });
        stmts.push(...buildFtsTriggerStatements(p, hasScopeTokens));
      }

      stmts.push(
        {
          params: ['index_generation', String(nextGen)],
          sql: `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
        },
        {
          params: ['state', 'ready'],
          sql: `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
        }
      );

      await executeStatements(stmts, true);
      indexGeneration = nextGen;
      cacheState = 'ready';
      invalidatedContentDocs.clear();

      if (vectorIndex) {
        if (docs.length === 0) {
          await vectorIndex.clear?.();
        } else if (previousDocIds.size > 0) {
          const surviving = new Set(changedDocIds);
          const droppedIds = [...previousDocIds].filter(
            (id) => !surviving.has(id)
          );

          if (droppedIds.length > 0) {
            await vectorIndex.remove?.(droppedIds);
          }
        }
      }

      const frozenDocIds = Object.freeze(changedDocIds);
      const frozenRecordSets = Object.freeze([...changedRecordSets]);

      if (!rebuildOptions?.deferPublish) {
        await liveViewHost?.onRebuildComplete(indexGeneration);
        notifyListeners(
          Object.freeze({
            changedDocIds: frozenDocIds,
            changedRecordSets: frozenRecordSets,
            indexGeneration,
            rebuilt: true,
          })
        );
      }

      return {
        changedDocIds: frozenDocIds,
        changedRecordSets: frozenRecordSets,
      };
    } catch (error) {
      await markNeedsRebuildBestEffort(error);
      throw error;
    }
  };

  liveViewHost = createLiveViewHost({
    assertOpen,
    getCacheState: () => cacheState,
    getIndexGeneration: () => indexGeneration,
    hasPendingWrites: () => pendingWriteCount > 0,
    loadDocsSnapshot: async () => {
      const rows = await runDriverQuery<{ summary_json: SqliteValue }>(
        `SELECT summary_json FROM "${p}docs"`
      );

      return rows.map(
        (row) => JSON.parse(String(row.summary_json)) as DocSummary
      );
    },
    loadRecordSetSnapshot: async (recordSet: string) => {
      const rows = await runDriverQuery<{
        data_json: SqliteValue;
        doc_id: SqliteValue;
        record_id: SqliteValue;
        record_set: SqliteValue;
        sensitivity_json: SqliteValue;
      }>(
        `SELECT doc_id, record_set, record_id, data_json, sensitivity_json FROM "${p}records" WHERE record_set = ? COLLATE BINARY`,
        [recordSet]
      );

      return rows.map((row) => {
        const sens = parseStoredSensitivity(row.sensitivity_json);

        return Object.freeze({
          data: JSON.parse(String(row.data_json)) as Readonly<
            Record<string, EditorJsonValue>
          >,
          docId: String(row.doc_id) as DocId,
          recordId: String(row.record_id),
          recordSet: String(row.record_set),
          ...(sens ? { sensitivity: sens } : {}),
        });
      });
    },
    sensitivityDefaults: {
      clearance: storeDefaultClearance,
      lattice: defaultSensitivityLattice,
    },
    withReadGuard,
  });

  const store: WorkspaceQueryStore = Object.freeze({
    aggregateRecords: async (
      spec: RecordAggregateSpec
    ): Promise<RecordAggregateResult> => {
      assertOpen();
      const { clearances, lattice } = resolveEffectiveClearances(
        spec.clearance,
        spec.sensitivityLattice
      );

      return withReadGuard(spec.signal, async () => {
        const extraWhere =
          (await buildSensitivitySqlPredicate(
            'records',
            'r',
            clearances,
            lattice
          )) ?? undefined;
        const compiled = compileAggregateRecordsQuery(spec, {
          clampLimit,
          extraWhere,
          generatedColumns: config.generatedColumns,
          sensitivityLattice: lattice,
          tablePrefix: p,
        });
        const rows = await runDriverQuery(compiled.sql, compiled.params);

        if (compiled.needsExactNumericFallback(rows)) {
          const rawRows = await runDriverQuery(
            compiled.filteredRowsSql,
            compiled.filteredRowsParams
          );

          return compiled.computeExactFromFilteredRows(rawRows);
        }

        return compiled.decodeRows(rows);
      });
    },

    attach: <TEditor extends EditorRuntimeCarrier = Editor>(
      workspace: Workspace<TEditor>,
      attachOptions: WorkspaceQueryAttachOptions = {}
    ): (() => void) => {
      assertOpen();
      if (activeAttachment !== null) {
        throw new WorkspaceQueryError(
          'already-attached',
          'WorkspaceQueryStore is already attached to a Workspace; detach first.'
        );
      }

      const { onError, reconcile = true } = attachOptions;
      const untypedWorkspace =
        workspace as unknown as Workspace<EditorRuntimeCarrier>;

      const stopDelta = untypedWorkspace.subscribeDeltas((delta) => {
        if (activeRebuildWorkspace === untypedWorkspace) {
          return;
        }
        const packet = stageWorkspaceDelta(
          untypedWorkspace,
          delta,
          bodyTextExtractor,
          config.storeBlocks
        );

        enqueueStagedDelta(untypedWorkspace, packet, onError);
      });

      const detach = (): void => {
        if (activeAttachment?.workspace !== untypedWorkspace) return;
        activeAttachment = null;
        stopDelta();
      };

      activeAttachment = {
        detach,
        onError,
        workspace: untypedWorkspace,
      };
      lastRebuiltDeltaSeq = -1;

      if (reconcile) {
        const initialSummaries = untypedWorkspace.list();
        const initialHydrated = new Map<
          DocId,
          Readonly<{
            bodyText: string;
            document?: EditorDocumentValue;
            records: Readonly<Record<string, Readonly<Record<string, string>>>>;
          }>
        >();
        let reconcileExtractionError: unknown;

        try {
          for (const summary of initialSummaries) {
            const syncRead = readSyncWorkspaceDoc(
              untypedWorkspace,
              summary.id,
              bodyTextExtractor,
              config.storeBlocks
            );

            if (syncRead !== null) {
              initialHydrated.set(summary.id, syncRead);
            }
          }
        } catch (error) {
          reconcileExtractionError = error;
        }

        enqueueWrite(async () => {
          if (closed || cacheState !== 'ready') return;
          try {
            if (reconcileExtractionError !== undefined) {
              throw reconcileExtractionError instanceof Error
                ? reconcileExtractionError
                : new WorkspaceQueryError(
                    'driver-error',
                    'Workspace bodyTextExtractor threw a non-Error value during reconcile.',
                    { cause: reconcileExtractionError }
                  );
            }

            const existingRows = await runDriverQuery<{
              content_hash: SqliteValue;
              doc_id: SqliteValue;
              has_content: SqliteValue;
              summary_json: SqliteValue;
            }>(
              `SELECT d.doc_id, d.summary_json, d.content_hash, (CASE WHEN d.body_text != '' OR EXISTS (SELECT 1 FROM "${p}records" r WHERE r.doc_id = d.doc_id) THEN 1 ELSE 0 END) AS has_content FROM "${p}docs" d`
            );
            const existingById = new Map<
              DocId,
              Readonly<{
                contentHash: string;
                hasContent: boolean;
                summaryJson: string;
              }>
            >();

            for (const row of existingRows) {
              if (typeof row.doc_id === 'string') {
                existingById.set(row.doc_id as DocId, {
                  contentHash: String(row.content_hash ?? ''),
                  hasContent: Number(row.has_content ?? 0) === 1,
                  summaryJson: String(row.summary_json ?? ''),
                });
              }
            }

            const currentIds = new Set<DocId>();
            const upserts: WorkspaceQueryIngestDoc[] = [];
            const invalidateContent: DocSummary[] = [];

            for (const summary of initialSummaries) {
              currentIds.add(summary.id);
              const summaryJson = serializeSummaryJson(summary);
              const existing = existingById.get(summary.id);
              const hydrated = initialHydrated.get(summary.id);

              if (hydrated !== undefined) {
                const nextHash = computeDocContentHash(
                  summaryJson,
                  hydrated.bodyText,
                  computeRecordsFingerprint(hydrated.records)
                );

                if (
                  existing === undefined ||
                  existing.summaryJson !== summaryJson ||
                  existing.contentHash !== nextHash
                ) {
                  upserts.push({
                    bodyText: hydrated.bodyText,
                    ...(hydrated.document !== undefined
                      ? { document: hydrated.document }
                      : {}),
                    recordSync: { kind: 'replace', records: hydrated.records },
                    summary,
                  });
                }
                continue;
              }

              let coldDoc: EditorDocumentValue | null = null;

              try {
                coldDoc = await untypedWorkspace.readDocument(summary.id);
              } catch (error) {
                if (!isBenignColdReadError(error)) {
                  throw error;
                }
                coldDoc = null;
              }
              if (coldDoc !== null) {
                const bodyText = bodyTextExtractor(coldDoc, summary.id);
                const records = extractPublicDocumentRecords(coldDoc);
                const nextHash = computeDocContentHash(
                  summaryJson,
                  bodyText,
                  computeRecordsFingerprint(records)
                );

                if (
                  existing === undefined ||
                  existing.summaryJson !== summaryJson ||
                  existing.contentHash !== nextHash
                ) {
                  upserts.push({
                    bodyText,
                    ...(config.storeBlocks ? { document: coldDoc } : {}),
                    recordSync: { kind: 'replace', records },
                    summary,
                  });
                }
              } else if (existing?.hasContent) {
                invalidateContent.push(summary);
              } else if (
                existing === undefined ||
                existing.summaryJson !== summaryJson
              ) {
                upserts.push({ summary });
              }
            }

            const removes: DocId[] = [];

            for (const docId of existingById.keys()) {
              if (!currentIds.has(docId)) {
                removes.push(docId);
              }
            }

            if (
              removes.length > 0 ||
              invalidateContent.length > 0 ||
              upserts.length > 0
            ) {
              await applyIngestInternal({
                invalidateContent,
                removes,
                upserts,
              });
            }
          } catch (error) {
            await markNeedsRebuildBestEffort();
            throw error;
          }
        }).catch((error: unknown) => {
          onError?.(error);
        });
      }

      return detach;
    },

    close: async (): Promise<void> => {
      if (closePromise !== null) {
        return closePromise;
      }
      if (closed) return;
      closing = true;
      closePromise = (async () => {
        activeAttachment?.detach();
        activeAttachment = null;
        await awaitWriteBarrier();
        await awaitActiveReads();
        closed = true;
        liveViewHost?.onClose();
        listeners.clear();
        if (typeof driver.close === 'function') {
          await driver.close();
        }
      })();

      return closePromise;
    },

    flush: async (): Promise<void> => {
      assertOpen();
      await awaitWriteBarrier();
    },

    getDocumentSkeleton: async (
      docId: DocId,
      skeletonOptions?: Readonly<{
        expectedRevision?: string;
        layoutKey?: string;
        limit?: number;
        signal?: AbortSignal;
        start?: number;
      }>
    ): Promise<DocumentSkeleton | null> => {
      assertOpen();
      if (!config.storeBlocks) return null;

      return withReadGuard(skeletonOptions?.signal, async () => {
        const fenceBefore = docRevocationFence(docId);
        const [skelRow] = await runDriverQuery<{
          block_count: SqliteValue;
          schema: SqliteValue;
          view_revision: SqliteValue;
        }>(
          `SELECT view_revision, block_count, schema FROM "${p}doc_skeletons" WHERE doc_id = ? LIMIT 1`,
          [docId]
        );

        if (!skelRow) return null;
        const blockCount = Number(skelRow.block_count ?? 0);
        const viewRevision = String(skelRow.view_revision ?? '');
        const schema =
          typeof skelRow.schema === 'string' ? skelRow.schema : undefined;
        const start =
          skeletonOptions?.start !== undefined &&
          Number.isSafeInteger(skeletonOptions.start) &&
          skeletonOptions.start >= 0
            ? Math.min(skeletonOptions.start, blockCount)
            : 0;
        const limit =
          skeletonOptions?.limit !== undefined &&
          Number.isSafeInteger(skeletonOptions.limit) &&
          skeletonOptions.limit > 0
            ? Math.min(skeletonOptions.limit, MAX_SKELETON_PAGE_LIMIT)
            : DEFAULT_SKELETON_PAGE_LIMIT;
        const layoutKey = skeletonOptions?.layoutKey;

        const blockRows =
          layoutKey !== undefined
            ? await runDriverQuery<{
                block_hash: SqliteValue;
                block_id: SqliteValue;
                block_index: SqliteValue;
                block_type: SqliteValue;
                byte_length: SqliteValue;
                height_hint: SqliteValue;
              }>(
                `SELECT b.block_index, b.block_id, b.block_type, b.block_hash, b.byte_length, h.height_hint FROM "${p}doc_blocks" b LEFT JOIN "${p}doc_block_heights" h ON h.doc_id = b.doc_id AND h.layout_key = ? AND h.block_id = b.block_id AND h.block_hash = b.block_hash WHERE b.doc_id = ? AND b.block_index >= ? ORDER BY b.block_index ASC LIMIT ?`,
                [layoutKey, docId, start, limit]
              )
            : await runDriverQuery<{
                block_hash: SqliteValue;
                block_id: SqliteValue;
                block_index: SqliteValue;
                block_type: SqliteValue;
                byte_length: SqliteValue;
                height_hint?: SqliteValue;
              }>(
                `SELECT block_index, block_id, block_type, block_hash, byte_length FROM "${p}doc_blocks" WHERE doc_id = ? AND block_index >= ? ORDER BY block_index ASC LIMIT ?`,
                [docId, start, limit]
              );

        const fenceAfter = docRevocationFence(docId);

        if (
          fenceAfter.clear !== fenceBefore.clear ||
          fenceAfter.doc !== fenceBefore.doc
        ) {
          return null;
        }

        const blocks: DocumentSkeletonBlock[] = blockRows.map((row) => {
          const hint =
            typeof row.height_hint === 'number' &&
            Number.isFinite(row.height_hint) &&
            row.height_hint > 0
              ? row.height_hint
              : undefined;

          return Object.freeze({
            byteLength: Number(row.byte_length ?? 0),
            hash: String(row.block_hash ?? ''),
            ...(hint === undefined ? {} : { heightHint: hint }),
            id: String(row.block_id ?? ''),
            type: String(row.block_type ?? 'paragraph'),
          });
        });
        const nextStart =
          start + blocks.length < blockCount
            ? start + blocks.length
            : undefined;

        return Object.freeze({
          blockCount,
          blocks: Object.freeze(blocks),
          ...(nextStart === undefined ? {} : { nextStart }),
          ...(schema === undefined ? {} : { schema }),
          start,
          viewRevision,
        });
      });
    },

    hybridSearchDocs: async (
      spec: HybridDocSearchSpec
    ): Promise<HybridDocSearchPage> => {
      assertOpen();
      const validated = validateHybridSearchSpec(spec, {
        fts: config.fts,
        vectorIndex,
      });

      const { clearances: hybridClearances, lattice: hybridLattice } =
        resolveEffectiveClearances(spec.clearance, spec.sensitivityLattice);
      const emptySegments = Object.freeze([]);
      const compiledWhere =
        spec.where !== undefined
          ? compileShapeFilterToSql(spec.where, {
              alias: 'd',
              generatedColumns: config.generatedColumns,
              tablePrefix: p,
            })
          : null;

      type ValidatedVectorRow = Readonly<{
        docId: DocId;
        score: number;
        summary: DocSummary;
      }>;

      const validateVectorHitsInGuard = async (
        rawHits: readonly VectorSearchHit[]
      ): Promise<readonly ValidatedVectorRow[]> => {
        if (rawHits.length === 0) return [];

        const deduped: VectorSearchHit[] = [];
        const seen = new Set<DocId>();

        for (const hit of rawHits) {
          if (
            !hit ||
            typeof hit.docId !== 'string' ||
            typeof hit.score !== 'number' ||
            !Number.isFinite(hit.score) ||
            seen.has(hit.docId) ||
            invalidatedContentDocs.has(hit.docId)
          ) {
            continue;
          }
          seen.add(hit.docId);
          deduped.push(hit);
        }

        if (deduped.length === 0) return [];

        const docIdsJson = JSON.stringify(deduped.map((h) => h.docId));
        const whereParts = ['d.doc_id IN (SELECT value FROM json_each(?))'];
        const whereParams: SqliteValue[] = [docIdsJson];

        if (compiledWhere) {
          whereParts.push(compiledWhere.sql);
          whereParams.push(...compiledWhere.params);
        }
        const sensPred = await buildSensitivitySqlPredicate(
          'docs',
          'd',
          hybridClearances,
          hybridLattice
        );

        if (sensPred) {
          whereParts.push(sensPred.sql);
          whereParams.push(...sensPred.params);
        }

        const rows = await runDriverQuery<{
          content_hash: SqliteValue;
          doc_id: SqliteValue;
          summary_json: SqliteValue;
        }>(
          `SELECT d.doc_id, d.content_hash, d.summary_json FROM "${p}docs" d WHERE ${whereParts.join(' AND ')}`,
          whereParams
        );

        const rowById = new Map<
          DocId,
          Readonly<{ contentHash: string; summary: DocSummary }>
        >();

        for (const row of rows) {
          if (typeof row.doc_id !== 'string') continue;
          rowById.set(row.doc_id as DocId, {
            contentHash: String(row.content_hash ?? ''),
            summary: JSON.parse(String(row.summary_json)) as DocSummary,
          });
        }

        const authorized: ValidatedVectorRow[] = [];

        for (const hit of deduped) {
          const row = rowById.get(hit.docId);

          if (!row) continue;
          if (
            hit.contentHash !== undefined &&
            hit.contentHash !== row.contentHash
          ) {
            continue;
          }
          authorized.push({
            docId: hit.docId,
            score: hit.score,
            summary: row.summary,
          });
          if (authorized.length >= validated.candidateLimit) break;
        }

        return authorized;
      };

      // Step 1: Collect raw vector candidates OUTSIDE withReadGuard so external I/O never starves writes/revocations.
      let rawVectorHits: readonly VectorSearchHit[] = [];

      if (validated.hasVector && vectorIndex && validated.vector) {
        const maxOverfetch = Math.min(
          MAX_HYBRID_CANDIDATES,
          Math.max(validated.candidateLimit, validated.candidateLimit * 8)
        );
        let fetchLimit = validated.candidateLimit;

        for (let attempt = 0; attempt < 4; attempt += 1) {
          await awaitWriteBarrier(spec.signal);
          assertOpen();
          const epochBefore = clearEpoch;
          const adapterHits = await vectorIndex.search({
            limit: fetchLimit,
            ...(spec.signal ? { signal: spec.signal } : {}),
            vector: validated.vector,
            ...(spec.where !== undefined ? { where: spec.where } : {}),
          });

          checkAborted(spec.signal);
          if (clearEpoch !== epochBefore) {
            rawVectorHits = [];
            continue;
          }

          rawVectorHits = adapterHits;

          if (
            !compiledWhere ||
            adapterHits.length < fetchLimit ||
            fetchLimit >= maxOverfetch
          ) {
            break;
          }

          const checkedCount = await withReadGuard(spec.signal, async () => {
            const valid = await validateVectorHitsInGuard(adapterHits);

            return valid.length;
          });

          if (checkedCount >= validated.candidateLimit) break;
          fetchLimit = Math.min(maxOverfetch, fetchLimit * 2);
        }
      }

      // Step 2: Run lexical candidates (if requested) + validate vector candidates inside one fenced read snapshot.
      const lexicalHits = validated.hasLexical
        ? await store.searchDocs({
            ...(spec.clearance !== undefined
              ? { clearance: spec.clearance }
              : {}),
            ...(spec.fields !== undefined ? { fields: spec.fields } : {}),
            limit: validated.candidateLimit,
            ...(spec.prefix !== undefined ? { prefix: spec.prefix } : {}),
            query: validated.query,
            ...(spec.sensitivityLattice !== undefined
              ? { sensitivityLattice: spec.sensitivityLattice }
              : {}),
            ...(spec.signal ? { signal: spec.signal } : {}),
            ...(spec.snippet !== undefined ? { snippet: spec.snippet } : {}),
            ...(spec.weights !== undefined ? { weights: spec.weights } : {}),
            ...(spec.where !== undefined ? { where: spec.where } : {}),
          })
        : null;

      return withReadGuard(spec.signal, async (snapshotGen) => {
        const authorizedVectorRows =
          validated.hasVector && rawVectorHits.length > 0
            ? await validateVectorHitsInGuard(rawVectorHits)
            : [];

        let orderedLexicalItems: readonly DocSearchHit[] =
          lexicalHits?.items ?? [];
        const lexicalScoreOverride = new Map<DocId, number>();

        if (
          validated.hasLexical &&
          spec.where !== undefined &&
          orderedLexicalItems.length > 0
        ) {
          const lexIdsJson = JSON.stringify(
            orderedLexicalItems.map((item) => item.docId)
          );
          const lexRows = await runDriverQuery<{
            aliases_text: SqliteValue;
            body_text: SqliteValue;
            doc_id: SqliteValue;
            tags_text: SqliteValue;
            title_fts: SqliteValue;
          }>(
            `SELECT d.doc_id, d.title_fts, d.body_text, d.tags_text, d.aliases_text FROM "${p}docs" d WHERE d.doc_id IN (SELECT value FROM json_each(?))${compiledWhere ? ` AND ${compiledWhere.sql}` : ''}`,
            compiledWhere ? [lexIdsJson, ...compiledWhere.params] : [lexIdsJson]
          );

          const bm25Rows: AuthorizedLexicalRow[] = [];
          const allowedLexIds = new Set<DocId>();

          for (const row of lexRows) {
            if (typeof row.doc_id !== 'string') continue;
            const docId = row.doc_id as DocId;

            allowedLexIds.add(docId);
            bm25Rows.push({
              aliasesText: String(row.aliases_text ?? ''),
              bodyText: String(row.body_text ?? ''),
              docId,
              tagsText: String(row.tags_text ?? ''),
              titleText: String(row.title_fts ?? ''),
            });
          }

          const authorizedScores = computeAuthorizedBm25Scores(
            validated.query,
            bm25Rows,
            spec.fields,
            spec.weights
          );

          for (const [id, score] of authorizedScores.entries()) {
            lexicalScoreOverride.set(id as DocId, score);
          }

          orderedLexicalItems = orderedLexicalItems
            .filter((item) => allowedLexIds.has(item.docId))
            .slice()
            .sort((a, b) => {
              const sa = lexicalScoreOverride.get(a.docId) ?? a.score;
              const sb = lexicalScoreOverride.get(b.docId) ?? b.score;

              if (sa !== sb) return sa - sb;

              return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
            });
        }

        const lexicalByDoc = new Map<DocId, DocSearchHit>();

        for (const item of orderedLexicalItems) {
          if (!lexicalByDoc.has(item.docId)) {
            lexicalByDoc.set(item.docId, item);
          }
        }

        const vectorByDoc = new Map<DocId, ValidatedVectorRow>();

        for (const row of authorizedVectorRows) {
          if (!vectorByDoc.has(row.docId)) {
            vectorByDoc.set(row.docId, row);
          }
        }

        const rrfLists: Array<
          Readonly<{ items: readonly DocId[]; weight: number }>
        > = [];
        const lexicalListIdx = validated.hasLexical ? 0 : -1;

        if (validated.hasLexical) {
          rrfLists.push({
            items: orderedLexicalItems.map((item) => item.docId),
            weight: validated.lexicalWeight,
          });
        }
        const vectorListIdx = validated.hasVector ? rrfLists.length : -1;

        if (validated.hasVector) {
          rrfLists.push({
            items: authorizedVectorRows.map((row) => row.docId),
            weight: validated.vectorWeight,
          });
        }

        const fused = fuseReciprocalRank(rrfLists, { k: validated.rrfK });
        const totalCandidates = fused.length;
        const pageSlice = fused.slice(
          validated.offset,
          validated.offset + validated.limit
        );

        const items: HybridDocSearchHit[] = [];

        for (const entry of pageSlice) {
          const lex = lexicalByDoc.get(entry.key);
          const vec = vectorByDoc.get(entry.key);
          const summary = lex?.summary ?? vec?.summary;

          if (!summary) continue;

          items.push(
            Object.freeze({
              docId: entry.key,
              lexicalRank:
                lexicalListIdx >= 0
                  ? (entry.ranks[lexicalListIdx] ?? null)
                  : null,
              lexicalScore: lex
                ? (lexicalScoreOverride.get(entry.key) ?? lex.score)
                : null,
              rrfScore: entry.score,
              snippet: lex?.snippet ?? '',
              snippetSegments: lex?.snippetSegments ?? emptySegments,
              summary,
              vectorRank:
                vectorListIdx >= 0
                  ? (entry.ranks[vectorListIdx] ?? null)
                  : null,
              vectorScore: vec?.score ?? null,
            })
          );
        }

        return Object.freeze({
          indexGeneration: snapshotGen,
          items: Object.freeze(items),
          totalCandidates,
        });
      });
    },

    hydrateBlocks: async (
      docId: DocId,
      query: DocumentBlockQuery,
      hydrateOptions?: Readonly<{ signal?: AbortSignal }>
    ): Promise<DocumentBlockBatch | null> => {
      assertOpen();
      if (!config.storeBlocks) return null;

      return withReadGuard(hydrateOptions?.signal, async () => {
        const fenceBefore = docRevocationFence(docId);
        const [skelRow] = await runDriverQuery<{
          block_count: SqliteValue;
          view_revision: SqliteValue;
        }>(
          `SELECT view_revision, block_count FROM "${p}doc_skeletons" WHERE doc_id = ? LIMIT 1`,
          [docId]
        );

        if (!skelRow) return null;
        const viewRevision = String(skelRow.view_revision ?? '');
        const blockCount = Number(skelRow.block_count ?? 0);

        if (
          query.expectedRevision !== undefined &&
          query.expectedRevision !== viewRevision
        ) {
          return Object.freeze({
            blocks: Object.freeze([]),
            missingIds: Object.freeze([]),
            revisionMismatch: true as const,
            unchangedIds: Object.freeze([]),
            viewRevision,
          });
        }

        const maxBytes =
          query.maxBytes !== undefined &&
          Number.isSafeInteger(query.maxBytes) &&
          query.maxBytes > 0
            ? query.maxBytes
            : DEFAULT_BLOCK_BATCH_MAX_BYTES;
        const known = query.knownHashes;
        const blocks: HydratedDocumentBlock[] = [];
        const unchangedIds: string[] = [];
        const missingIds: string[] = [];
        let bytesUsed = 0;
        let nextIndex: number | undefined;

        if ('range' in query) {
          const start = Math.max(
            0,
            Math.min(blockCount, Math.floor(query.range.start))
          );
          const end = Math.max(
            start,
            Math.min(blockCount, Math.floor(query.range.end))
          );
          const rows =
            end > start
              ? await runDriverQuery<{
                  block_hash: SqliteValue;
                  block_id: SqliteValue;
                  block_index: SqliteValue;
                  block_json: SqliteValue;
                  byte_length: SqliteValue;
                }>(
                  `SELECT block_index, block_id, block_hash, byte_length, block_json FROM "${p}doc_blocks" WHERE doc_id = ? AND block_index >= ? AND block_index < ? ORDER BY block_index ASC`,
                  [docId, start, end]
                )
              : [];

          for (const row of rows) {
            const id = String(row.block_id ?? '');
            const hash = String(row.block_hash ?? '');
            const index = Number(row.block_index ?? 0);
            const byteLength = Number(row.byte_length ?? 0);

            if (known && known[id] === hash) {
              unchangedIds.push(id);
              continue;
            }
            if (blocks.length > 0 && bytesUsed + byteLength > maxBytes) {
              nextIndex = index;
              break;
            }
            blocks.push(
              Object.freeze({
                hash,
                id,
                index,
                node: JSON.parse(String(row.block_json)) as JsonNode,
              })
            );
            bytesUsed += byteLength;
          }
        } else {
          const uniqueIds = [...new Set(query.blockIds)];
          const foundById = new Map<
            string,
            Readonly<{
              byteLength: number;
              hash: string;
              index: number;
              json: string;
            }>
          >();

          for (let i = 0; i < uniqueIds.length; i += MAX_BATCH_PARAMS - 1) {
            const slice = uniqueIds.slice(i, i + MAX_BATCH_PARAMS - 1);
            const placeholders = slice.map(() => '?').join(', ');
            const rows = await runDriverQuery<{
              block_hash: SqliteValue;
              block_id: SqliteValue;
              block_index: SqliteValue;
              block_json: SqliteValue;
              byte_length: SqliteValue;
            }>(
              `SELECT block_index, block_id, block_hash, byte_length, block_json FROM "${p}doc_blocks" WHERE doc_id = ? AND block_id IN (${placeholders})`,
              [docId, ...slice]
            );

            for (const row of rows) {
              const id = String(row.block_id ?? '');

              foundById.set(id, {
                byteLength: Number(row.byte_length ?? 0),
                hash: String(row.block_hash ?? ''),
                index: Number(row.block_index ?? 0),
                json: String(row.block_json ?? '{}'),
              });
            }
          }

          for (const id of uniqueIds) {
            const entry = foundById.get(id);

            if (!entry) {
              missingIds.push(id);
              continue;
            }
            if (known && known[id] === entry.hash) {
              unchangedIds.push(id);
              continue;
            }
            if (blocks.length > 0 && bytesUsed + entry.byteLength > maxBytes) {
              break;
            }
            blocks.push(
              Object.freeze({
                hash: entry.hash,
                id,
                index: entry.index,
                node: JSON.parse(entry.json) as JsonNode,
              })
            );
            bytesUsed += entry.byteLength;
          }
        }

        const fenceAfter = docRevocationFence(docId);

        if (
          fenceAfter.clear !== fenceBefore.clear ||
          fenceAfter.doc !== fenceBefore.doc
        ) {
          return null;
        }

        return Object.freeze({
          blocks: Object.freeze(blocks),
          missingIds: Object.freeze(missingIds),
          ...(nextIndex === undefined ? {} : { nextIndex }),
          unchangedIds: Object.freeze(unchangedIds),
          viewRevision,
        });
      });
    },

    ingest: async (batch: WorkspaceQueryIngestBatch): Promise<void> => {
      assertOpen();
      await enqueueWrite(() => applyIngestInternal(batch));
    },

    queryDocs: async (spec: DocQuerySpec = {}): Promise<DocQueryPage> => {
      assertOpen();
      const limit = clampLimit(spec.limit);
      const { clearances, lattice } = resolveEffectiveClearances(
        spec.clearance,
        spec.sensitivityLattice
      );

      const sortTerms = buildSortTerms({
        alias: 'd',
        generatedColumns: config.generatedColumns,
        orderBy: spec.orderBy,
        table: 'docs',
        where: spec.where,
      });
      const queryFp = computeQueryFingerprint({
        clearances: clearances.length > 0 ? clearances : null,
        kind: 'docs',
        lattice: clearances.length > 0 ? lattice.fingerprint : null,
        orderBy: spec.orderBy ?? [],
        where: spec.where ?? null,
      });

      return withReadGuard(spec.signal, async () => {
        const whereParts: string[] = [];
        const whereParams: SqliteValue[] = [];

        if (spec.where !== undefined) {
          const compiled = compileShapeFilterToSql(spec.where, {
            alias: 'd',
            generatedColumns: config.generatedColumns,
            tablePrefix: p,
          });

          whereParts.push(compiled.sql);
          whereParams.push(...compiled.params);
        }
        const sensPred = await buildSensitivitySqlPredicate(
          'docs',
          'd',
          clearances,
          lattice
        );

        if (sensPred) {
          whereParts.push(sensPred.sql);
          whereParams.push(...sensPred.params);
        }

        const cursorParts: string[] = [...whereParts];
        const cursorParams: SqliteValue[] = [...whereParams];

        if (spec.cursor !== undefined) {
          const cursorVals = decodeQueryCursor(spec.cursor, queryFp);

          cursorParts.push(
            buildKeysetCursorPredicate(sortTerms, cursorVals, cursorParams)
          );
        }

        const selectSortCols: string[] = [];
        const selectParams: SqliteValue[] = [];

        for (const term of sortTerms) {
          selectParams.push(...term.params);
          selectSortCols.push(`${term.exprSql} AS "${term.alias}"`);
        }

        const orderParams: SqliteValue[] = [];
        const orderBySql = buildOrderBySql(sortTerms, orderParams);
        const whereClause =
          cursorParts.length > 0 ? ` WHERE ${cursorParts.join(' AND ')}` : '';
        const sql = `SELECT d.summary_json, ${selectSortCols.join(', ')} FROM "${p}docs" d${whereClause} ORDER BY ${orderBySql} LIMIT ?`;

        const rows = await runDriverQuery(sql, [
          ...selectParams,
          ...cursorParams,
          ...orderParams,
          limit + 1,
        ]);

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const items = Object.freeze(
          pageRows.map(
            (row) => JSON.parse(String(row.summary_json)) as DocSummary
          )
        );

        let nextCursor: string | null = null;

        if (hasMore && pageRows.length > 0) {
          const lastRow = pageRows.at(-1);

          if (lastRow !== undefined) {
            const keyVals = sortTerms.map((term) => {
              const val = lastRow[term.alias];

              return typeof val === 'number' || typeof val === 'string'
                ? val
                : null;
            });

            nextCursor = encodeQueryCursor({ fp: queryFp, v: keyVals });
          }
        }

        let totalCount: number | undefined;

        if (spec.includeTotal) {
          const baseWhere =
            whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';
          const countRows = await runDriverQuery<{ c: SqliteValue }>(
            `SELECT COUNT(*) AS c FROM "${p}docs" d${baseWhere}`,
            whereParams
          );

          totalCount = Number(countRows[0]?.c ?? 0);
        }

        return Object.freeze({
          items,
          nextCursor,
          ...(totalCount !== undefined ? { totalCount } : {}),
        });
      });
    },

    queryRecords: async (
      spec: RecordQuerySpec = {}
    ): Promise<RecordQueryPage> => {
      assertOpen();
      const limit = clampLimit(spec.limit);
      const { clearances, lattice } = resolveEffectiveClearances(
        spec.clearance,
        spec.sensitivityLattice
      );

      const sortTerms = buildSortTerms({
        alias: 'r',
        generatedColumns: config.generatedColumns,
        orderBy: spec.orderBy,
        table: 'records',
        where: spec.where,
      });
      const queryFp = computeQueryFingerprint({
        clearances: clearances.length > 0 ? clearances : null,
        docId: spec.docId ?? null,
        kind: 'records',
        lattice: clearances.length > 0 ? lattice.fingerprint : null,
        orderBy: spec.orderBy ?? [],
        recordSet: spec.recordSet ?? null,
        where: spec.where ?? null,
      });

      return withReadGuard(spec.signal, async () => {
        const whereParts: string[] = [];
        const whereParams: SqliteValue[] = [];

        if (spec.recordSet !== undefined) {
          whereParams.push(spec.recordSet);
          whereParts.push('(r.record_set = ? COLLATE BINARY)');
        }
        if (spec.docId !== undefined) {
          whereParams.push(spec.docId);
          whereParts.push('(r.doc_id = ? COLLATE BINARY)');
        }
        if (spec.where !== undefined) {
          const compiled = compileRecordFilterToSql(spec.where, {
            alias: 'r',
            generatedColumns: config.generatedColumns,
            tablePrefix: p,
          });

          whereParts.push(compiled.sql);
          whereParams.push(...compiled.params);
        }
        const sensPred = await buildSensitivitySqlPredicate(
          'records',
          'r',
          clearances,
          lattice
        );

        if (sensPred) {
          whereParts.push(sensPred.sql);
          whereParams.push(...sensPred.params);
        }

        const cursorParts: string[] = [...whereParts];
        const cursorParams: SqliteValue[] = [...whereParams];

        if (spec.cursor !== undefined) {
          const cursorVals = decodeQueryCursor(spec.cursor, queryFp);

          cursorParts.push(
            buildKeysetCursorPredicate(sortTerms, cursorVals, cursorParams)
          );
        }

        const selectSortCols: string[] = [];
        const selectParams: SqliteValue[] = [];

        for (const term of sortTerms) {
          selectParams.push(...term.params);
          selectSortCols.push(`${term.exprSql} AS "${term.alias}"`);
        }

        const orderParams: SqliteValue[] = [];
        const orderBySql = buildOrderBySql(sortTerms, orderParams);
        const whereClause =
          cursorParts.length > 0 ? ` WHERE ${cursorParts.join(' AND ')}` : '';
        const sql = `SELECT r.doc_id, r.record_set, r.record_id, r.data_json, r.sensitivity_json, ${selectSortCols.join(', ')} FROM "${p}records" r${whereClause} ORDER BY ${orderBySql} LIMIT ?`;

        const rows = await runDriverQuery(sql, [
          ...selectParams,
          ...cursorParams,
          ...orderParams,
          limit + 1,
        ]);

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const items: readonly QueryRecordRow[] = Object.freeze(
          pageRows.map((row) => {
            const sens = parseStoredSensitivity(row.sensitivity_json);

            return Object.freeze({
              data: JSON.parse(String(row.data_json)) as Readonly<
                Record<string, EditorJsonValue>
              >,
              docId: String(row.doc_id) as DocId,
              recordId: String(row.record_id),
              recordSet: String(row.record_set),
              ...(sens ? { sensitivity: sens } : {}),
            });
          })
        );

        let nextCursor: string | null = null;

        if (hasMore && pageRows.length > 0) {
          const lastRow = pageRows.at(-1);

          if (lastRow !== undefined) {
            const keyVals = sortTerms.map((term) => {
              const val = lastRow[term.alias];

              return typeof val === 'number' || typeof val === 'string'
                ? val
                : null;
            });

            nextCursor = encodeQueryCursor({ fp: queryFp, v: keyVals });
          }
        }

        let totalCount: number | undefined;

        if (spec.includeTotal) {
          const baseWhere =
            whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';
          const countRows = await runDriverQuery<{ c: SqliteValue }>(
            `SELECT COUNT(*) AS c FROM "${p}records" r${baseWhere}`,
            whereParams
          );

          totalCount = Number(countRows[0]?.c ?? 0);
        }

        return Object.freeze({
          items,
          nextCursor,
          ...(totalCount !== undefined ? { totalCount } : {}),
        });
      });
    },

    rebuild: async <TEditor extends EditorRuntimeCarrier = Editor>(
      source: Workspace<TEditor> | readonly WorkspaceQueryIngestDoc[]
    ): Promise<void> => {
      assertOpen();

      await enqueueWrite(async () => {
        if (!isWorkspaceSource(source)) {
          await performRebuildDocs(source);

          return;
        }

        const untypedWs = source as unknown as Workspace<EditorRuntimeCarrier>;
        const bufferedPackets: StagedDeltaPacket[] = [];
        const rebuildSnapshotSeq = untypedWs.deltaSeq();

        activeRebuildWorkspace = untypedWs;
        const stopRebuildDelta = untypedWs.subscribeDeltas((delta) => {
          bufferedPackets.push(
            stageWorkspaceDelta(
              untypedWs,
              delta,
              bodyTextExtractor,
              config.storeBlocks
            )
          );
        });

        try {
          const summaries = untypedWs.list();
          const hydratedByDocId = new Map<
            DocId,
            Readonly<{
              bodyText: string;
              document?: EditorDocumentValue;
              records: Readonly<
                Record<string, Readonly<Record<string, string>>>
              >;
            }>
          >();

          for (const summary of summaries) {
            const syncRead = readSyncWorkspaceDoc(
              untypedWs,
              summary.id,
              bodyTextExtractor,
              config.storeBlocks
            );

            if (syncRead !== null) {
              hydratedByDocId.set(summary.id, syncRead);
            }
          }

          const docs: WorkspaceQueryIngestDoc[] = [];

          for (const summary of summaries) {
            const syncRead = hydratedByDocId.get(summary.id);

            if (syncRead !== undefined) {
              docs.push({
                bodyText: syncRead.bodyText,
                ...(syncRead.document !== undefined
                  ? { document: syncRead.document }
                  : {}),
                recordSync: { kind: 'replace', records: syncRead.records },
                summary,
              });
              continue;
            }

            let coldDoc: EditorDocumentValue | null = null;

            try {
              coldDoc = await untypedWs.readDocument(summary.id);
            } catch (error) {
              if (!isBenignColdReadError(error)) {
                throw error;
              }
              coldDoc = null;
            }

            docs.push({
              bodyText:
                coldDoc !== null ? bodyTextExtractor(coldDoc, summary.id) : '',
              ...(config.storeBlocks && coldDoc !== null
                ? { document: coldDoc }
                : {}),
              recordSync: {
                kind: 'replace',
                records:
                  coldDoc !== null ? extractPublicDocumentRecords(coldDoc) : {},
              },
              summary,
            });
          }

          const rebuildMeta = await performRebuildDocs(docs, {
            deferPublish: true,
          });

          let maxSeq = rebuildSnapshotSeq;

          try {
            while (bufferedPackets.length > 0) {
              const batch = bufferedPackets.splice(0);

              for (const packet of batch) {
                if (packet.deltaSeq > maxSeq) maxSeq = packet.deltaSeq;
                await applyStagedPacket(untypedWs, packet, {
                  suppressNotifications: true,
                });
              }
            }
            if (maxSeq > lastRebuiltDeltaSeq) {
              lastRebuiltDeltaSeq = maxSeq;
            }

            await liveViewHost?.hydrateRebuildSources(indexGeneration);

            // Drain any workspace deltas that arrived while hydrateRebuildSources awaited SQLite,
            // updating SQLite + hydrated source tables silently before publishing any view snapshots.
            while (bufferedPackets.length > 0) {
              const lateBatch = bufferedPackets.splice(0);

              for (const packet of lateBatch) {
                if (packet.deltaSeq > maxSeq) maxSeq = packet.deltaSeq;
                await applyStagedPacket(untypedWs, packet, {
                  silentLiveCommit: true,
                  suppressNotifications: true,
                });
              }
              if (maxSeq > lastRebuiltDeltaSeq) {
                lastRebuiltDeltaSeq = maxSeq;
              }
            }
          } catch (error) {
            await markNeedsRebuildBestEffort(error);
            throw error;
          }

          stopRebuildDelta();
          activeRebuildWorkspace = null;
          liveViewHost?.publishRebuildViews(indexGeneration);

          notifyListeners(
            Object.freeze({
              changedDocIds: rebuildMeta.changedDocIds,
              changedRecordSets: rebuildMeta.changedRecordSets,
              indexGeneration,
              rebuilt: true,
            })
          );
        } catch (error) {
          if (bufferedPackets.length > 0) {
            await markNeedsRebuildBestEffort(error);
          }
          throw error;
        } finally {
          stopRebuildDelta();
          activeRebuildWorkspace = null;
        }
      });
    },

    queryHierarchy: async (
      spec: DocHierarchySpec
    ): Promise<DocHierarchyResult> => {
      assertOpen();
      const { clearances, lattice } = resolveEffectiveClearances(
        spec.clearance,
        spec.sensitivityLattice
      );

      return withReadGuard(spec.signal, async (snapshotGen) => {
        const extraAnchorWhere =
          (await buildSensitivitySqlPredicate(
            'docs',
            'd',
            clearances,
            lattice
          )) ?? undefined;
        const extraStepWhere =
          (await buildSensitivitySqlPredicate(
            'docs',
            'n',
            clearances,
            lattice
          )) ?? undefined;
        const plan = compileHierarchyQuery(spec, {
          extraAnchorWhere,
          extraStepWhere,
          generatedColumns: config.generatedColumns,
          tablePrefix: p,
        });

        if (plan.chunks.length === 0) {
          return Object.freeze({
            byOrigin: Object.freeze({}) as Readonly<
              Record<DocId, readonly never[]>
            >,
            indexGeneration: snapshotGen,
            truncated: false,
          });
        }

        const allRows: SqliteRow[] = [];

        for (const chunk of plan.chunks) {
          const rows = await runDriverQuery(chunk.sql, chunk.params);

          for (const row of rows) {
            allRows.push(row);
          }
          if (plan.direction === 'descendants' && allRows.length > plan.limit) {
            break;
          }
        }

        return decodeHierarchyRows(plan, allRows, snapshotGen);
      });
    },

    searchDocs: async (spec: DocSearchSpec): Promise<DocSearchPage> => {
      assertOpen();
      if (!config.fts) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'Full-text search is disabled on this WorkspaceQueryStore (fts: false).'
        );
      }
      const limit = clampLimit(spec.limit);

      if (spec.cursor !== undefined && spec.offset !== undefined) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'searchDocs cannot specify both cursor and offset.'
        );
      }
      const { offset } = spec;

      if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `searchDocs offset must be a non-negative integer, got ${String(offset)}.`
        );
      }

      const MAX_BM25_WEIGHT = 1_000_000;
      const weights = {
        aliases: spec.weights?.aliases ?? 4,
        body: spec.weights?.body ?? 1,
        tags: spec.weights?.tags ?? 4,
        title: spec.weights?.title ?? 10,
      };

      for (const [label, weight] of Object.entries(weights)) {
        if (
          typeof weight !== 'number' ||
          !Number.isFinite(weight) ||
          weight < 0 ||
          weight > MAX_BM25_WEIGHT
        ) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `BM25 weight "${label}" must be a finite number between 0 and ${MAX_BM25_WEIGHT}.`
          );
        }
      }

      const maxTokens = spec.snippet?.maxTokens ?? 16;

      if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 64) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'snippet.maxTokens must be an integer between 1 and 64.'
        );
      }
      const highlightStart = spec.snippet?.highlightStart ?? '[';
      const highlightEnd = spec.snippet?.highlightEnd ?? ']';
      const ellipsis = spec.snippet?.ellipsis ?? '...';

      const normalizedFields = normalizeFtsSearchFields(spec.fields);
      const sortPlan = buildSearchSortPlan({
        alias: 'd',
        generatedColumns: config.generatedColumns,
        orderBy: spec.orderBy,
        where: spec.where,
      });

      const scopeExpr =
        hasScopeTokens && spec.where !== undefined
          ? compileShapeFilterToFtsScope(spec.where, ftsFilterFieldSet)
          : null;
      const ftsMatch = compileStoreFts5Query(spec.query, {
        fields: spec.fields,
        hasScopeTokens,
        prefix: spec.prefix ?? true,
        scopeExpr,
        tokenizer: config.tokenizer,
      });

      const SNIPPET_COL_INDEX: Readonly<Record<DocSearchField, number>> = {
        aliases: 3,
        body: 1,
        tags: 2,
        title: 0,
      };
      const SNIPPET_TIE_ORDER: readonly DocSearchField[] = [
        'body',
        'title',
        'tags',
        'aliases',
      ];
      const snippetColIdx =
        normalizedFields !== null && normalizedFields.length === 1
          ? SNIPPET_COL_INDEX[normalizedFields[0]]
          : -1;
      const useMultiColCfgSnippet =
        snippetColIdx === -1 && (hasScopeTokens || normalizedFields !== null);
      const multiSnippetFields: readonly DocSearchField[] =
        useMultiColCfgSnippet
          ? SNIPPET_TIE_ORDER.filter(
              (field) =>
                normalizedFields === null || normalizedFields.includes(field)
            )
          : [];

      const { clearances: searchClearances, lattice: searchLattice } =
        resolveEffectiveClearances(spec.clearance, spec.sensitivityLattice);

      return withReadGuard(spec.signal, async (queryGen) => {
        if (ftsMatch === null) {
          return Object.freeze({
            indexGeneration: queryGen,
            items: Object.freeze([]),
            nextCursor: null,
            ...(spec.includeTotal ? { totalCount: 0 } : {}),
          });
        }

        const whereParts: string[] = [`"${p}docs_fts" MATCH ?`];
        const whereParams: SqliteValue[] = [ftsMatch];

        if (spec.where !== undefined) {
          const compiled = compileShapeFilterToSql(spec.where, {
            alias: 'd',
            generatedColumns: config.generatedColumns,
            tablePrefix: p,
          });

          whereParts.push(compiled.sql);
          whereParams.push(...compiled.params);
        }
        const sensPred = await buildSensitivitySqlPredicate(
          'docs',
          'd',
          searchClearances,
          searchLattice
        );

        if (sensPred) {
          whereParts.push(sensPred.sql);
          whereParams.push(...sensPred.params);
        }

        const queryFp = computeQueryFingerprint({
          clearances: searchClearances.length > 0 ? searchClearances : null,
          fields: normalizedFields ?? 'all',
          kind: 'search',
          lattice:
            searchClearances.length > 0 ? searchLattice.fingerprint : null,
          orderBy: sortPlan.normalizedOrderBy,
          prefix: spec.prefix ?? true,
          query: ftsMatch,
          weights,
          where: spec.where ?? null,
        });

        let cursorWhereSql = '';
        const cursorParams: SqliteValue[] = [];

        if (spec.cursor !== undefined) {
          const cursorVals = decodeQueryCursor(spec.cursor, queryFp, queryGen);
          const pred = buildKeysetCursorPredicate(
            sortPlan.outerTerms,
            cursorVals,
            cursorParams
          );

          cursorWhereSql = ` WHERE ${pred}`;
        }

        const orderParams: SqliteValue[] = [];
        const orderBySql = buildOrderBySql(sortPlan.outerTerms, orderParams);

        const sentinels = createSnippetSentinels(ellipsis);
        const bm25Sql = hasScopeTokens
          ? `bm25("${p}docs_fts", ?, ?, ?, ?, 0)`
          : `bm25("${p}docs_fts", ?, ?, ?, ?)`;
        const cteParams: SqliteValue[] = useMultiColCfgSnippet
          ? [
              sentinels.open,
              sentinels.close,
              ellipsis,
              maxTokens,
              weights.title,
              weights.body,
              weights.tags,
              weights.aliases,
              ...whereParams,
            ]
          : [
              weights.title,
              weights.body,
              weights.tags,
              weights.aliases,
              sentinels.open,
              sentinels.close,
              ellipsis,
              maxTokens,
              ...whereParams,
            ];
        const cteExtraCols =
          sortPlan.cteSelectCols.length > 0
            ? `, ${sortPlan.cteSelectCols.join(', ')}`
            : '';
        const outerKeyCols = sortPlan.outerTerms
          .filter((t) => t.alias !== 'score' && t.alias !== 'doc_id')
          .map((t) => `, "${t.alias}"`)
          .join('');
        const offsetSql = offset !== undefined ? ' OFFSET ?' : '';
        const queryParams: SqliteValue[] = [
          ...cteParams,
          ...cursorParams,
          ...orderParams,
          limit + 1,
          ...(offset !== undefined ? [offset] : []),
        ];

        if (queryParams.length > 90) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `searchDocs compiled query exceeds SQLite/D1 90-parameter budget (${queryParams.length} params); simplify where or orderBy.`
          );
        }

        let sql: string;

        if (useMultiColCfgSnippet) {
          const snSelectCols = multiSnippetFields
            .map(
              (field) =>
                `snippet("${p}docs_fts", ${SNIPPET_COL_INDEX[field]}, cfg.o, cfg.c, cfg.e, cfg.m) AS sn_${field}`
            )
            .join(', ');
          const snOuterCols = multiSnippetFields
            .map((field) => `sn_${field}`)
            .join(', ');

          sql = `WITH cfg(o, c, e, m) AS (VALUES (?, ?, ?, ?)), hits AS (SELECT d.doc_id, d.summary_json, ${bm25Sql} AS score, ${snSelectCols}${cteExtraCols} FROM cfg, "${p}docs_fts" JOIN "${p}docs" d ON d.rowid = "${p}docs_fts".rowid WHERE ${whereParts.join(' AND ')}) SELECT doc_id, summary_json, score, ${snOuterCols}${outerKeyCols} FROM hits${cursorWhereSql} ORDER BY ${orderBySql} LIMIT ?${offsetSql}`;
        } else {
          sql = `WITH hits AS (SELECT d.doc_id, d.summary_json, ${bm25Sql} AS score, snippet("${p}docs_fts", ${snippetColIdx}, ?, ?, ?, ?) AS raw_snippet${cteExtraCols} FROM "${p}docs_fts" JOIN "${p}docs" d ON d.rowid = "${p}docs_fts".rowid WHERE ${whereParts.join(' AND ')}) SELECT doc_id, summary_json, score, raw_snippet${outerKeyCols} FROM hits${cursorWhereSql} ORDER BY ${orderBySql} LIMIT ?${offsetSql}`;
        }
        const rows = await runDriverQuery(sql, queryParams);

        const pickBestMultiSnippet = (row: SqliteRow): string => {
          let bestText = '';
          let bestCount = -1;
          let firstNonEmpty = '';

          for (const field of multiSnippetFields) {
            const candidate = String(row[`sn_${field}`] ?? '');

            if (firstNonEmpty.length === 0 && candidate.length > 0) {
              firstNonEmpty = candidate;
            }
            let count = 0;
            let pos = 0;

            for (;;) {
              const idx = candidate.indexOf(sentinels.open, pos);

              if (idx === -1) break;
              count += 1;
              pos = idx + sentinels.open.length;
            }
            if (count > bestCount) {
              bestCount = count;
              bestText = candidate;
            }
          }

          return bestCount > 0 ? bestText : firstNonEmpty;
        };

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const items: readonly DocSearchHit[] = Object.freeze(
          pageRows.map((row) => {
            const rawSnippet = useMultiColCfgSnippet
              ? pickBestMultiSnippet(row)
              : String(row.raw_snippet ?? '');
            const cleanSnippet =
              config.tokenizer === 'trigram'
                ? rawSnippet
                : stripSyntheticCjkBreaks(rawSnippet);
            const parsedSnippet = parseSnippetSegments(
              cleanSnippet,
              highlightStart,
              highlightEnd,
              sentinels.open,
              sentinels.close
            );
            const rawScore = Number(row.score ?? 0);
            const score = Number.isFinite(rawScore)
              ? rawScore === 0
                ? 0
                : rawScore
              : 0;

            return Object.freeze({
              docId: String(row.doc_id) as DocId,
              score,
              snippet: parsedSnippet.text,
              snippetSegments: parsedSnippet.segments,
              summary: JSON.parse(String(row.summary_json)) as DocSummary,
            });
          })
        );

        let nextCursor: string | null = null;

        if (offset === undefined && hasMore && pageRows.length > 0) {
          const last = pageRows.at(-1);

          if (last !== undefined) {
            nextCursor = encodeQueryCursor({
              fp: queryFp,
              gen: queryGen,
              v: sortPlan.outerTerms.map((term) => {
                const val = last[term.alias] ?? null;

                if (typeof val === 'number') {
                  return Number.isFinite(val) ? (val === 0 ? 0 : val) : 0;
                }
                if (typeof val === 'string') return val;

                return null;
              }),
            });
          }
        }

        let totalCount: number | undefined;

        if (spec.includeTotal) {
          const countRows = await runDriverQuery<{ c: SqliteValue }>(
            `SELECT COUNT(*) AS c FROM "${p}docs_fts" JOIN "${p}docs" d ON d.rowid = "${p}docs_fts".rowid WHERE ${whereParts.join(' AND ')}`,
            whereParams
          );

          totalCount = Number(countRows[0]?.c ?? 0);
        }

        return Object.freeze({
          indexGeneration: queryGen,
          items,
          nextCursor,
          ...(totalCount !== undefined ? { totalCount } : {}),
        });
      });
    },

    status: async (): Promise<WorkspaceQueryStoreStatus> =>
      withReadGuard(
        undefined,
        async (snapshotGen) => {
          const [docCountRows, recCountRows] = await Promise.all([
            runDriverQuery<{ c: SqliteValue }>(
              `SELECT COUNT(*) AS c FROM "${p}docs"`
            ),
            runDriverQuery<{ c: SqliteValue }>(
              `SELECT COUNT(*) AS c FROM "${p}records"`
            ),
          ]);

          return Object.freeze({
            blocksEnabled: config.storeBlocks,
            docCount: Number(docCountRows[0]?.c ?? 0),
            ftsEnabled: config.fts,
            indexGeneration: snapshotGen,
            needsRebuild: cacheState !== 'ready',
            recordCount: Number(recCountRows[0]?.c ?? 0),
            schemaFingerprint: config.schemaFingerprint,
            schemaVersion: WORKSPACE_QUERY_SCHEMA_VERSION,
            state: cacheState,
            vectorReady: vectorIndex !== undefined,
          });
        },
        { allowWhileRebuilding: true }
      ),

    subscribe: (listener) => {
      assertOpen();
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    updateBlockHeightHints: async (
      docId: DocId,
      layoutKey: string,
      hints: Readonly<Record<string, number>>
    ): Promise<number> => {
      assertOpen();
      if (!config.storeBlocks) return 0;
      if (typeof layoutKey !== 'string' || layoutKey.length === 0) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'layoutKey must be a non-empty string.'
        );
      }
      const entries = Object.entries(hints).filter(
        ([id, h]) =>
          id.length > 0 && typeof h === 'number' && Number.isFinite(h) && h > 0
      );

      if (entries.length === 0) return 0;
      const fenceBefore = docRevocationFence(docId);

      return enqueueWrite(async () => {
        if (closed || cacheState === 'rebuilding') return 0;
        const fenceNow = docRevocationFence(docId);

        if (
          fenceNow.clear !== fenceBefore.clear ||
          fenceNow.doc !== fenceBefore.doc
        ) {
          return 0;
        }
        const [skel] = await runDriverQuery<{ doc_id: SqliteValue }>(
          `SELECT doc_id FROM "${p}doc_skeletons" WHERE doc_id = ? LIMIT 1`,
          [docId]
        );

        if (!skel) return 0;

        const hashById = new Map<string, string>();
        const ids = entries.map(([id]) => id);

        for (let i = 0; i < ids.length; i += MAX_BATCH_PARAMS - 1) {
          const slice = ids.slice(i, i + MAX_BATCH_PARAMS - 1);
          const placeholders = slice.map(() => '?').join(', ');
          const rows = await runDriverQuery<{
            block_hash: SqliteValue;
            block_id: SqliteValue;
          }>(
            `SELECT block_id, block_hash FROM "${p}doc_blocks" WHERE doc_id = ? AND block_id IN (${placeholders})`,
            [docId, ...slice]
          );

          for (const row of rows) {
            hashById.set(String(row.block_id), String(row.block_hash));
          }
        }

        const heightRows: Array<readonly SqliteValue[]> = [];

        for (const [id, height] of entries) {
          const hash = hashById.get(id);

          if (hash !== undefined) {
            heightRows.push([docId, layoutKey, id, hash, height]);
          }
        }
        if (heightRows.length === 0) return 0;

        const stmts: SqliteStatement[] = [];

        appendChunkedInserts(
          stmts,
          `"${p}doc_block_heights"`,
          'doc_id, layout_key, block_id, block_hash, height_hint',
          5,
          heightRows,
          ' ON CONFLICT(doc_id, layout_key, block_id) DO UPDATE SET block_hash = excluded.block_hash, height_hint = excluded.height_hint'
        );
        // Never bump index_generation or notify live IVM views on viewport height writes.
        await executeStatements(stmts, false);

        return heightRows.length;
      });
    },

    verifyIntegrity: async (): Promise<
      Readonly<{ ok: boolean; reason?: string }>
    > =>
      withReadGuard(
        undefined,
        async () => {
          if (cacheState === 'rebuilding') {
            return Object.freeze({
              ok: false,
              reason: 'Cache state is still rebuilding.',
            });
          }
          try {
            if (config.fts) {
              await runDriverExec(
                `INSERT INTO "${p}docs_fts"("${p}docs_fts", rank) VALUES ('integrity-check', 1)`
              );
            }
            if (config.storeBlocks) {
              const mismatchRows = await runDriverQuery<{ c: SqliteValue }>(
                `SELECT COUNT(*) AS c FROM "${p}doc_skeletons" s WHERE s.block_count != (SELECT COUNT(*) FROM "${p}doc_blocks" b WHERE b.doc_id = s.doc_id)`
              );

              if (Number(mismatchRows[0]?.c ?? 0) > 0) {
                return Object.freeze({
                  ok: false,
                  reason:
                    'doc_skeletons block_count does not match doc_blocks row count.',
                });
              }
              const orphanRows = await runDriverQuery<{ c: SqliteValue }>(
                `SELECT COUNT(*) AS c FROM "${p}doc_blocks" b WHERE NOT EXISTS (SELECT 1 FROM "${p}docs" d WHERE d.doc_id = b.doc_id)`
              );

              if (Number(orphanRows[0]?.c ?? 0) > 0) {
                return Object.freeze({
                  ok: false,
                  reason:
                    'Orphaned doc_blocks rows found without parent docs row.',
                });
              }
            }

            return Object.freeze({ ok: true });
          } catch (error) {
            return Object.freeze({
              ok: false,
              reason:
                error instanceof Error
                  ? error.message
                  : 'SQLite FTS5 integrity-check failed.',
            });
          }
        },
        { allowWhileRebuilding: true }
      ),

    watch: <const TSpec extends LiveQuerySpec>(
      spec: TSpec
    ): WorkspaceLiveQuery<InferLiveQueryData<TSpec>> => {
      assertOpen();
      if (liveViewHost === null) {
        throw new WorkspaceQueryError(
          'closed',
          'WorkspaceQueryStore live view host is unavailable.'
        );
      }

      return liveViewHost.watch(spec);
    },
  });

  return store;
};
