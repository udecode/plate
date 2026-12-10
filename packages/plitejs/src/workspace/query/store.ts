import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import type { DocId, DocSummary } from '../types';
import { WorkspaceQueryError } from './errors';
import { extractDocumentBodyText } from './extract';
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
  compileBulkRebuildDocs,
  compileIngestBatch,
  MAX_BATCH_PARAMS,
} from './store-ingest';
import { createStoreQueryMethods } from './store-query';
import { createStoreSearchMethods } from './store-search';
import { createStoreWorkspaceSync } from './store-workspace-sync';
import type {
  BodyTextExtractor,
  CreateWorkspaceQueryStoreOptions,
  InferLiveQueryData,
  LiveQuerySpec,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  WorkspaceLiveQuery,
  WorkspaceQueryCacheState,
  WorkspaceQueryChangeEvent,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryStore,
  WorkspaceQueryStoreStatus,
} from './types';
import {
  awaitWithAbort,
  type InternalIngestBatch,
  type InternalIngestDoc,
  parseStoredSensitivityJson,
} from './workspace-delta-staging';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 1000;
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
  if (typeof options.driver.batch !== 'function') {
    throw new WorkspaceQueryError(
      'invalid-config',
      'SqliteQueryDriver.batch is required for atomic transactional writes.'
    );
  }

  const { driver } = options;
  const defaultSensitivityLattice: SensitivityLattice =
    options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const sensitivityLabelProperty =
    options.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  let storeDefaultClearance: SensitivityLabel | undefined;

  if (options.clearance !== undefined) {
    try {
      storeDefaultClearance = defaultSensitivityLattice.normalize(
        options.clearance
      );
    } catch (error) {
      throw new WorkspaceQueryError(
        'invalid-query',
        error instanceof Error ? error.message : 'Invalid clearance label.'
      );
    }
  }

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
      try {
        clearances.push(lattice.normalize(storeDefaultClearance));
      } catch (error) {
        throw new WorkspaceQueryError(
          'invalid-query',
          error instanceof Error ? error.message : 'Invalid clearance label.'
        );
      }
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

  const config = normalizeSchemaConfig(options);
  const p = config.tablePrefix;
  const hasScopeTokens = config.ftsFilterFields.length > 0;
  const ftsFilterFieldSet = new Set(config.ftsFilterFields);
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
        error instanceof Error ? error.message : 'SQLite driver batch failed.',
        { cause: error }
      );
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

  const queryExistingDocMeta = async (
    docIds: readonly DocId[]
  ): Promise<
    Readonly<{
      docSensitivities: Map<DocId, SensitivityLabel | undefined>;
      grantGens: Map<DocId, number>;
    }>
  > => {
    const docSensitivities = new Map<DocId, SensitivityLabel | undefined>();
    const grantGens = new Map<DocId, number>();

    for (let i = 0; i < docIds.length; i += MAX_BATCH_PARAMS) {
      const slice = docIds.slice(i, i + MAX_BATCH_PARAMS);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = await runDriverQuery<{
        doc_id: SqliteValue;
        doc_sensitivity_json: SqliteValue;
        grant_generation: SqliteValue;
      }>(
        `SELECT doc_id, grant_generation, doc_sensitivity_json FROM "${p}docs" WHERE doc_id IN (${placeholders})`,
        slice
      );

      for (const row of rows) {
        if (typeof row.doc_id !== 'string') continue;
        const docId = row.doc_id as DocId;

        grantGens.set(docId, Number(row.grant_generation ?? 0));
        docSensitivities.set(
          docId,
          parseStoredSensitivityJson(
            typeof row.doc_sensitivity_json === 'string'
              ? row.doc_sensitivity_json
              : null,
            defaultSensitivityLattice
          )
        );
      }
    }

    return { docSensitivities, grantGens };
  };

  const applyIngestInternal = async (
    batch: InternalIngestBatch,
    ingestOptions?: Readonly<{
      silentLiveCommit?: boolean;
      suppressNotifications?: boolean;
    }>
  ): Promise<void> => {
    const clearAll = batch.clear === true;
    const upserts = batch.upserts ?? [];
    const removes = batch.removes ?? [];
    const invalidations = batch.invalidateContent ?? [];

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

    const extraChangedDocIds = new Set<DocId>();
    const extraChangedRecordSets = new Set<string>();
    let existingDocSensitivities = new Map<
      DocId,
      SensitivityLabel | undefined
    >();
    let existingGrantGens = new Map<DocId, number>();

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
          extraChangedDocIds.add(row.doc_id as DocId);
        }
      }
      for (const row of existingSets) {
        if (typeof row.record_set === 'string') {
          extraChangedRecordSets.add(row.record_set);
        }
      }
    } else {
      const preloadMetaIds = new Set<DocId>();
      const docsDroppingRecords = new Set<DocId>(removes);

      for (const summary of invalidations) {
        preloadMetaIds.add(summary.id);
        docsDroppingRecords.add(summary.id);
      }
      for (const doc of upserts) {
        const needsGrantCheck =
          (doc.grantGeneration ?? batch.grantGeneration ?? 0) > 0 &&
          doc.bodyText === undefined &&
          doc.records === undefined &&
          (doc.recordSync === undefined || doc.recordSync.kind === 'unchanged');
        const needsDocSens =
          doc.docSensitivityKnown !== true && doc.document === undefined;

        if (needsGrantCheck || needsDocSens) {
          preloadMetaIds.add(doc.summary.id);
        }
        const recordSync =
          doc.recordSync ??
          (doc.records !== undefined
            ? { kind: 'replace' as const, records: doc.records }
            : { kind: 'unchanged' as const });

        if (recordSync.kind === 'replace' || needsGrantCheck) {
          docsDroppingRecords.add(doc.summary.id);
        }
      }

      const [loadedMeta, previousSets] = await Promise.all([
        preloadMetaIds.size > 0
          ? queryExistingDocMeta([...preloadMetaIds])
          : Promise.resolve({
              docSensitivities: new Map<DocId, SensitivityLabel | undefined>(),
              grantGens: new Map<DocId, number>(),
            }),
        docsDroppingRecords.size > 0
          ? queryExistingRecordSetsForDocs([...docsDroppingRecords])
          : Promise.resolve([]),
      ]);

      existingDocSensitivities = loadedMeta.docSensitivities;
      existingGrantGens = loadedMeta.grantGens;
      for (const setName of previousSets) {
        extraChangedRecordSets.add(setName);
      }
    }

    const compiled = compileIngestBatch({
      batch,
      config,
      existingDocSensitivities,
      existingGrantGens,
      hasScopeTokens,
      labelProperty: sensitivityLabelProperty,
      lattice: defaultSensitivityLattice,
    });

    const nextGen = indexGeneration + 1;
    const statements: SqliteStatement[] = [
      ...compiled.statements,
      {
        params: ['index_generation', String(nextGen)],
        sql: `INSERT OR REPLACE INTO "${p}meta" (key, value) VALUES (?, ?)`,
      },
    ];

    const liveCommitPlan =
      liveViewHost?.hasActiveViews() &&
      (!ingestOptions?.suppressNotifications || ingestOptions?.silentLiveCommit)
        ? compiled.liveCommitPlan
        : null;

    await executeStatements(statements, false);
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
      for (const id of compiled.changedDocIds) extraChangedDocIds.add(id);
      for (const setName of compiled.changedRecordSets) {
        extraChangedRecordSets.add(setName);
      }
      notifyListeners(
        Object.freeze({
          changedDocIds: Object.freeze([...extraChangedDocIds]),
          changedRecordSets: Object.freeze([...extraChangedRecordSets]),
          indexGeneration,
          rebuilt: false,
        })
      );
    }
  };

  const performRebuildDocs = async (
    docs: readonly InternalIngestDoc[],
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

      const compiled = compileBulkRebuildDocs({
        config,
        docs,
        hasScopeTokens,
        labelProperty: sensitivityLabelProperty,
        lattice: defaultSensitivityLattice,
      });

      const stmts: SqliteStatement[] = [...compiled.statements];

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

      if (!rebuildOptions?.deferPublish) {
        await liveViewHost?.onRebuildComplete(indexGeneration);
        notifyListeners(
          Object.freeze({
            changedDocIds: compiled.changedDocIds,
            changedRecordSets: compiled.changedRecordSets,
            indexGeneration,
            rebuilt: true,
          })
        );
      }

      return {
        changedDocIds: compiled.changedDocIds,
        changedRecordSets: compiled.changedRecordSets,
      };
    } catch (error) {
      await markNeedsRebuildBestEffort(error);
      throw error;
    }
  };

  const { loadRecordSetSnapshot, ...queryMethods } = createStoreQueryMethods({
    assertOpen,
    buildSensitivitySqlPredicate,
    clampLimit,
    config,
    defaultSensitivityLattice,
    p,
    resolveEffectiveClearances,
    runDriverQuery,
    withReadGuard,
  });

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
    loadRecordSetSnapshot,
    sensitivityDefaults: {
      clearance: storeDefaultClearance,
      labelProperty: sensitivityLabelProperty,
      lattice: defaultSensitivityLattice,
    },
    withReadGuard,
  });

  const searchMethods = createStoreSearchMethods({
    assertOpen,
    buildSensitivitySqlPredicate,
    clampLimit,
    config,
    ftsFilterFieldSet,
    hasScopeTokens,
    p,
    resolveEffectiveClearances,
    runDriverQuery,
    withReadGuard,
  });

  const workspaceSync = createStoreWorkspaceSync({
    applyIngestInternal,
    assertOpen,
    bodyTextExtractor,
    enqueueWrite,
    getCacheState: () => cacheState,
    getIndexGeneration: () => indexGeneration,
    getLiveViewHost: () => liveViewHost,
    isClosed: () => closed,
    isClosing: () => closing,
    labelProperty: sensitivityLabelProperty,
    lattice: defaultSensitivityLattice,
    markNeedsRebuildBestEffort,
    notifyListeners,
    p,
    performRebuildDocs,
    runDriverQuery,
  });

  const store: WorkspaceQueryStore = Object.freeze({
    attach: workspaceSync.attach,

    close: async (): Promise<void> => {
      if (closePromise !== null) {
        return closePromise;
      }
      if (closed) return;
      closing = true;
      closePromise = (async () => {
        workspaceSync.detachActive();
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

    ...queryMethods,

    rebuild: workspaceSync.rebuild,

    ...searchMethods,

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

      return liveViewHost.watch(spec);
    },
  });

  return store;
};
