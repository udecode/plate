import type { JsonEditorValue } from '../../core/change/tokens';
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
import { buildIndexedDocumentBlocks } from '../../sync/wire/skeleton';
import type { DocId, DocSummary, Workspace } from '../types';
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
import { buildScopeTokensForSummary, segmentFtsText } from './fts-text';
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
  buildSortTerms,
  compileRecordFilterToSql,
  compileShapeFilterToSql,
  computeQueryFingerprint,
  decodeQueryCursor,
  encodeQueryCursor,
} from './sql-compiler';
import { compileAggregateRecordsQuery } from './store-aggregate';
import { createStoreBlockMethods } from './store-blocks';
import { compileHierarchyQuery, decodeHierarchyRows } from './store-hierarchy';
import { createStoreSearchMethods } from './store-search';
import type {
  BodyTextExtractor,
  CreateWorkspaceQueryStoreOptions,
  DocHierarchyResult,
  DocHierarchySpec,
  DocQueryPage,
  DocQuerySpec,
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
import {
  awaitWithAbort,
  buildWorkspaceReconcileBatch,
  isBenignColdReadError,
  readSyncWorkspaceDoc,
  registerStoreReconcileMetaReader,
  type StagedDeltaPacket,
  stageWorkspaceDelta,
} from './workspace-delta-staging';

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
        sql: `INSERT INTO "${p}docs" (${docInsertCols}) VALUES (${docInsertPlaceholders}) ON CONFLICT(doc_id) DO UPDATE SET title = excluded.title, title_fts = excluded.title_fts, collection = excluded.collection, tags_text = excluded.tags_text, aliases_text = excluded.aliases_text${scopeUpdateSql}, tags_json = excluded.tags_json, aliases_json = excluded.aliases_json, properties_json = excluded.properties_json, summary_json = excluded.summary_json, summary_revision = excluded.summary_revision, grant_generation = CASE WHEN excluded.grant_generation > 0 THEN excluded.grant_generation ELSE "${p}docs".grant_generation END, content_hash = '', sensitivity_json = COALESCE(excluded.sensitivity_json, "${p}docs".sensitivity_json)`,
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
      labelProperty: sensitivityLabelProperty,
      lattice: defaultSensitivityLattice,
    },
    withReadGuard,
  });

  const blockMethods = createStoreBlockMethods({
    appendChunkedInserts,
    assertOpen,
    buildSensitivitySqlPredicate,
    config,
    docRevocationFence,
    enqueueWrite,
    executeStatements,
    isClosedOrRebuilding: () => closed || cacheState === 'rebuilding',
    maxBatchParams: MAX_BATCH_PARAMS,
    p,
    resolveEffectiveClearances,
    runDriverQuery,
    withReadGuard,
  });

  const searchMethods = createStoreSearchMethods({
    assertOpen,
    awaitWriteBarrier,
    buildSensitivitySqlPredicate,
    checkAborted,
    clampLimit,
    config,
    ftsFilterFieldSet,
    getClearEpoch: () => clearEpoch,
    hasScopeTokens,
    invalidatedContentDocs,
    p,
    resolveEffectiveClearances,
    runDriverQuery,
    vectorIndex,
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

            const { invalidateContent, removes, upserts } =
              await buildWorkspaceReconcileBatch({
                bodyTextExtractor,
                existingById,
                initialHydrated,
                initialSummaries,
                storeBlocks: config.storeBlocks,
                workspace: untypedWorkspace,
              });

            if (
              (removes?.length ?? 0) > 0 ||
              (invalidateContent?.length ?? 0) > 0 ||
              (upserts?.length ?? 0) > 0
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

    ...blockMethods,
    ...searchMethods,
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

  registerStoreReconcileMetaReader(store, async () =>
    withReadGuard(undefined, async () => {
      const existingRows = await runDriverQuery<{
        content_hash: SqliteValue;
        doc_id: SqliteValue;
        has_content: SqliteValue;
        summary_json: SqliteValue;
      }>(
        `SELECT d.doc_id, d.summary_json, d.content_hash, (CASE WHEN d.body_text != '' OR EXISTS (SELECT 1 FROM "${p}records" r WHERE r.doc_id = d.doc_id) THEN 1 ELSE 0 END) AS has_content FROM "${p}docs" d`
      );
      const result: Array<
        Readonly<{
          contentHash: string | null;
          docId: DocId;
          hasContent: boolean;
          summaryJson: string;
        }>
      > = [];

      for (const row of existingRows) {
        if (typeof row.doc_id === 'string') {
          result.push({
            contentHash:
              row.content_hash === null ? null : String(row.content_hash),
            docId: row.doc_id as DocId,
            hasContent: Number(row.has_content ?? 0) === 1,
            summaryJson: String(row.summary_json ?? ''),
          });
        }
      }

      return result;
    })
  );

  return store;
};
