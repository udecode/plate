import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { EditorJsonValue } from '../../interfaces/json';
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
  compileFts5Query,
  compileRecordFilterToSql,
  compileShapeFilterToSql,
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
  bodyTextExtractor: BodyTextExtractor
): Readonly<{
  bodyText: string;
  records: Readonly<Record<string, Readonly<Record<string, string>>>>;
}> | null => {
  const handle = workspace.doc(docId);
  const editor = handle.editor();

  if (editor === null) return null;
  const value = (editor as unknown as Editor).read.value();

  return {
    bodyText: bodyTextExtractor(value, docId),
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
  bodyTextExtractor: BodyTextExtractor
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
  const config = normalizeSchemaConfig(options);
  const p = config.tablePrefix;
  const bodyTextExtractor: BodyTextExtractor =
    options.bodyTextExtractor ?? ((doc) => extractDocumentBodyText(doc));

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
    const collection = summary.collection ?? null;
    const uniqueTags = [...new Set(summary.tags)];
    const uniqueAliases = [...new Set(summary.aliases)];
    const tagsText = uniqueTags.join(' ');
    const aliasesText = uniqueAliases.join(' ');
    const tagsJson = canonicalizeJsonText(summary.tags);
    const aliasesJson = canonicalizeJsonText(summary.aliases);
    const propertiesJson = canonicalizeJsonText(summary.properties);
    const summaryJson = serializeSummaryJson(summary);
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

    if (isBulkInsert || doc.bodyText !== undefined) {
      const bodyText = doc.bodyText ?? '';
      const contentHash = hasFullContent
        ? computeDocContentHash(summaryJson, bodyText, recordsFp)
        : '';

      stmts.push({
        params: [
          docId,
          title,
          collection,
          bodyText,
          tagsText,
          aliasesText,
          tagsJson,
          aliasesJson,
          propertiesJson,
          summaryJson,
          summary.summaryRevision,
          grantGen,
          contentHash,
        ],
        sql: isBulkInsert
          ? `INSERT INTO "${p}docs" (doc_id, title, collection, body_text, tags_text, aliases_text, tags_json, aliases_json, properties_json, summary_json, summary_revision, grant_generation, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          : `INSERT INTO "${p}docs" (doc_id, title, collection, body_text, tags_text, aliases_text, tags_json, aliases_json, properties_json, summary_json, summary_revision, grant_generation, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(doc_id) DO UPDATE SET title = excluded.title, collection = excluded.collection, body_text = excluded.body_text, tags_text = excluded.tags_text, aliases_text = excluded.aliases_text, tags_json = excluded.tags_json, aliases_json = excluded.aliases_json, properties_json = excluded.properties_json, summary_json = excluded.summary_json, summary_revision = excluded.summary_revision, grant_generation = CASE WHEN excluded.grant_generation > 0 THEN excluded.grant_generation ELSE "${p}docs".grant_generation END, content_hash = excluded.content_hash`,
      });
    } else {
      stmts.push({
        params: [
          docId,
          title,
          collection,
          '',
          tagsText,
          aliasesText,
          tagsJson,
          aliasesJson,
          propertiesJson,
          summaryJson,
          summary.summaryRevision,
          grantGen,
          '',
        ],
        sql: `INSERT INTO "${p}docs" (doc_id, title, collection, body_text, tags_text, aliases_text, tags_json, aliases_json, properties_json, summary_json, summary_revision, grant_generation, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(doc_id) DO UPDATE SET title = excluded.title, collection = excluded.collection, tags_text = excluded.tags_text, aliases_text = excluded.aliases_text, tags_json = excluded.tags_json, aliases_json = excluded.aliases_json, properties_json = excluded.properties_json, summary_json = excluded.summary_json, summary_revision = excluded.summary_revision, grant_generation = CASE WHEN excluded.grant_generation > 0 THEN excluded.grant_generation ELSE "${p}docs".grant_generation END, content_hash = ''`,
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
          rows.push([docId, setName, recordId, canonicalText]);
        }
      }
      appendChunkedInserts(
        stmts,
        `"${p}records"`,
        'doc_id, record_set, record_id, data_json',
        4,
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
            upsertRows.push([
              docId,
              setName,
              recordId,
              normalizeRecordValueText(rawVal),
            ]);
          }
        }
      }
      appendChunkedInserts(
        stmts,
        `"${p}records"`,
        'doc_id, record_set, record_id, data_json',
        4,
        upsertRows,
        ' ON CONFLICT(doc_id, record_set, record_id) DO UPDATE SET data_json = excluded.data_json'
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

      stmts.push(
        { sql: `DELETE FROM "${p}doc_tags"` },
        { sql: `DELETE FROM "${p}doc_aliases"` },
        { sql: `DELETE FROM "${p}doc_links"` },
        { sql: `DELETE FROM "${p}records"` },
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
        { params: [docId], sql: `DELETE FROM "${p}docs" WHERE doc_id = ?` }
      );
    }

    for (const summary of effectiveInvalidations) {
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
    }

    for (const doc of effectiveUpserts) {
      changedDocIds.add(doc.summary.id);
      const built = buildDocUpsertStatements(doc, false, batchGrantGen);

      stmts.push(...built.statements);
      for (const s of built.recordSets) changedRecordSets.add(s);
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
      }

      if (config.fts) {
        stmts.push({
          sql: `INSERT INTO "${p}docs_fts"("${p}docs_fts") VALUES ('rebuild')`,
        });
        stmts.push(...buildFtsTriggerStatements(p));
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
      }>(
        `SELECT doc_id, record_set, record_id, data_json FROM "${p}records" WHERE record_set = ? COLLATE BINARY`,
        [recordSet]
      );

      return rows.map((row) =>
        Object.freeze({
          data: JSON.parse(String(row.data_json)) as Readonly<
            Record<string, EditorJsonValue>
          >,
          docId: String(row.doc_id) as DocId,
          recordId: String(row.record_id),
          recordSet: String(row.record_set),
        })
      );
    },
    withReadGuard,
  });

  return Object.freeze({
    aggregateRecords: async (
      spec: RecordAggregateSpec
    ): Promise<RecordAggregateResult> => {
      assertOpen();
      const compiled = compileAggregateRecordsQuery(spec, {
        clampLimit,
        generatedColumns: config.generatedColumns,
        tablePrefix: p,
      });

      return withReadGuard(spec.signal, async () => {
        const rows = await runDriverQuery(compiled.sql, compiled.params);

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
          bodyTextExtractor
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
            records: Readonly<Record<string, Readonly<Record<string, string>>>>;
          }>
        >();
        let reconcileExtractionError: unknown;

        try {
          for (const summary of initialSummaries) {
            const syncRead = readSyncWorkspaceDoc(
              untypedWorkspace,
              summary.id,
              bodyTextExtractor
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

    ingest: async (batch: WorkspaceQueryIngestBatch): Promise<void> => {
      assertOpen();
      await enqueueWrite(() => applyIngestInternal(batch));
    },

    queryDocs: async (spec: DocQuerySpec = {}): Promise<DocQueryPage> => {
      assertOpen();
      const limit = clampLimit(spec.limit);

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

      const sortTerms = buildSortTerms({
        alias: 'd',
        generatedColumns: config.generatedColumns,
        orderBy: spec.orderBy,
        table: 'docs',
        where: spec.where,
      });
      const queryFp = computeQueryFingerprint({
        kind: 'docs',
        orderBy: spec.orderBy ?? [],
        where: spec.where ?? null,
      });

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

      return withReadGuard(spec.signal, async () => {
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

      const sortTerms = buildSortTerms({
        alias: 'r',
        generatedColumns: config.generatedColumns,
        orderBy: spec.orderBy,
        table: 'records',
        where: spec.where,
      });
      const queryFp = computeQueryFingerprint({
        docId: spec.docId ?? null,
        kind: 'records',
        orderBy: spec.orderBy ?? [],
        recordSet: spec.recordSet ?? null,
        where: spec.where ?? null,
      });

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
      const sql = `SELECT r.doc_id, r.record_set, r.record_id, r.data_json, ${selectSortCols.join(', ')} FROM "${p}records" r${whereClause} ORDER BY ${orderBySql} LIMIT ?`;

      return withReadGuard(spec.signal, async () => {
        const rows = await runDriverQuery(sql, [
          ...selectParams,
          ...cursorParams,
          ...orderParams,
          limit + 1,
        ]);

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const items: readonly QueryRecordRow[] = Object.freeze(
          pageRows.map((row) =>
            Object.freeze({
              data: JSON.parse(String(row.data_json)) as Readonly<
                Record<string, EditorJsonValue>
              >,
              docId: String(row.doc_id) as DocId,
              recordId: String(row.record_id),
              recordSet: String(row.record_set),
            })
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
            stageWorkspaceDelta(untypedWs, delta, bodyTextExtractor)
          );
        });

        try {
          const summaries = untypedWs.list();
          const hydratedByDocId = new Map<
            DocId,
            Readonly<{
              bodyText: string;
              records: Readonly<
                Record<string, Readonly<Record<string, string>>>
              >;
            }>
          >();

          for (const summary of summaries) {
            const syncRead = readSyncWorkspaceDoc(
              untypedWs,
              summary.id,
              bodyTextExtractor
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
      const plan = compileHierarchyQuery(spec, {
        generatedColumns: config.generatedColumns,
        tablePrefix: p,
      });

      return withReadGuard(spec.signal, async (snapshotGen) => {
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

      const ftsMatch = compileFts5Query(spec.query, {
        fields: spec.fields,
        prefix: spec.prefix ?? true,
        tokenizer: config.tokenizer,
      });

      const SNIPPET_COL_INDEX: Readonly<Record<DocSearchField, number>> = {
        aliases: 3,
        body: 1,
        tags: 2,
        title: 0,
      };
      const snippetColIdx =
        normalizedFields !== null && normalizedFields.length === 1
          ? SNIPPET_COL_INDEX[normalizedFields[0]]
          : -1;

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

        const queryFp = computeQueryFingerprint({
          fields: normalizedFields ?? 'all',
          kind: 'search',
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
        const cteParams: SqliteValue[] = [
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

        const sql = `WITH hits AS (SELECT d.doc_id, d.summary_json, bm25("${p}docs_fts", ?, ?, ?, ?) AS score, snippet("${p}docs_fts", ${snippetColIdx}, ?, ?, ?, ?) AS raw_snippet${cteExtraCols} FROM "${p}docs_fts" JOIN "${p}docs" d ON d.rowid = "${p}docs_fts".rowid WHERE ${whereParts.join(' AND ')}) SELECT doc_id, summary_json, score, raw_snippet${outerKeyCols} FROM hits${cursorWhereSql} ORDER BY ${orderBySql} LIMIT ?${offsetSql}`;
        const rows = await runDriverQuery(sql, queryParams);

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const items: readonly DocSearchHit[] = Object.freeze(
          pageRows.map((row) => {
            const parsedSnippet = parseSnippetSegments(
              String(row.raw_snippet ?? ''),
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
            docCount: Number(docCountRows[0]?.c ?? 0),
            ftsEnabled: config.fts,
            indexGeneration: snapshotGen,
            needsRebuild: cacheState !== 'ready',
            recordCount: Number(recCountRows[0]?.c ?? 0),
            schemaFingerprint: config.schemaFingerprint,
            schemaVersion: WORKSPACE_QUERY_SCHEMA_VERSION,
            state: cacheState,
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
};
