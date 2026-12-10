import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
} from '../../../core/sensitivity';
import { readExplicitSensitivityLabelFailClosed } from '../../../core/sensitivity-document';
import type { EditorJsonValue } from '../../../interfaces/json';
import type { DocId, DocSummary } from '../../types';
import { WorkspaceQueryError } from '../errors';
import { isPublicQueryRecordSet } from '../extract';
import type {
  InferLiveQueryData,
  LiveQuerySpec,
  QueryRecordRow,
  WorkspaceLiveQuery,
  WorkspaceLiveQuerySnapshot,
} from '../types';
import type { IvmWorkCounter } from './btree';
import {
  type CompiledLiveQueryPipeline,
  compileLiveQueryPipeline,
} from './plan';
import {
  encodeSourceKey,
  type LiveQuerySensitivityDefaults,
  type LiveSourceKey,
  type NormalizedLiveQueryPlan,
  normalizeLiveQuerySpec,
  type NormalizedSourceRef,
} from './plan-normalize';
import { encodeRecordPrimaryKey, jsonDeepEqual } from './values';
import {
  coalesceZSetDelta,
  createZSetTable,
  type ZSetChange,
  type ZSetDelta,
  type ZSetTable,
} from './zset';

type SourceRow = DocSummary | QueryRecordRow;

export type LiveCommitUpsert = Readonly<{
  docId: DocId;
  effectiveSummary: DocSummary;
  recordSync:
    | Readonly<{ kind: 'unchanged' }>
    | Readonly<{
        kind: 'ops';
        ops: Readonly<Record<string, Readonly<Record<string, string | null>>>>;
      }>
    | Readonly<{
        kind: 'replace';
        records: Readonly<Record<string, Readonly<Record<string, string>>>>;
      }>;
}>;

export type LiveCommitPlan = Readonly<{
  clearAll: boolean;
  effectiveInvalidations: readonly DocSummary[];
  effectiveUpserts: readonly LiveCommitUpsert[];
  removes: readonly DocId[];
}>;

export type RecordSetSnapshotResult = Readonly<{
  docSensitivities: ReadonlyMap<DocId, SensitivityLabel>;
  rows: readonly QueryRecordRow[];
}>;

interface SourceTableEntry {
  hydratedGen: number | null;
  ref: NormalizedSourceRef;
  refCount: number;
  table: ZSetTable<SourceRow>;
}

interface ReadyWaiter {
  reject: (error: Error) => void;
  resolve: (snapshot: WorkspaceLiveQuerySnapshot<unknown>) => void;
}

interface SharedViewEntry {
  canonicalKey: string;
  closed: boolean;
  handleCount: number;
  hydratedGen: number | null;
  listeners: Set<() => void>;
  pipeline: CompiledLiveQueryPipeline;
  plan: NormalizedLiveQueryPlan;
  readyWaiters: Set<ReadyWaiter>;
  snapshot: WorkspaceLiveQuerySnapshot<unknown>;
  sourceKeys: ReadonlySet<LiveSourceKey>;
}

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

const parseRecordDataJson = (
  raw: string
): Readonly<Record<string, EditorJsonValue>> => {
  const parsed = JSON.parse(raw) as unknown;

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return Object.freeze({});
  }

  return parsed as Readonly<Record<string, EditorJsonValue>>;
};

const appendChanges = (
  target: Array<ZSetChange<SourceRow>>,
  source: ReadonlyArray<ZSetChange<SourceRow>>
): void => {
  for (const item of source) {
    target.push(item);
  }
};

interface LiveViewHostOptions {
  assertOpen: () => void;
  counter?: IvmWorkCounter;
  getCacheState: () => 'ready' | 'rebuilding' | 'uninitialized';
  getIndexGeneration: () => number;
  hasPendingWrites: () => boolean;
  loadDocsSnapshot: () => Promise<readonly DocSummary[]>;
  loadRecordSetSnapshot: (
    recordSet: string
  ) => Promise<RecordSetSnapshotResult>;
  sensitivityDefaults?: LiveQuerySensitivityDefaults;
  withReadGuard: <T>(
    signal: AbortSignal | undefined,
    fn: (snapshotGen: number) => Promise<T>,
    options?: Readonly<{ allowWhileRebuilding?: boolean }>
  ) => Promise<T>;
}

export interface LiveViewHost {
  applySilentCommit: (plan: LiveCommitPlan, nextGen: number) => void;
  hasActiveViews: () => boolean;
  hydrateRebuildSources: (nextGen: number) => Promise<void>;
  onClose: () => void;
  onCommit: (plan: LiveCommitPlan, nextGen: number) => void;
  onNeedsRebuild: (error: unknown) => void;
  onRebuildComplete: (nextGen: number) => Promise<void>;
  publishRebuildViews: (nextGen: number) => void;
  watch: <const TSpec extends LiveQuerySpec>(
    spec: TSpec
  ) => WorkspaceLiveQuery<InferLiveQueryData<TSpec>>;
}

/**
 * Store-resident IVM host managing refcounted shared source tables,
 * canonical-spec view deduplication, atomic single-guard hydration,
 * post-commit net-effect deltas, and fail-closed rebuild fencing.
 */
export const createLiveViewHost = (
  options: LiveViewHostOptions
): LiveViewHost => {
  const sourceTables = new Map<LiveSourceKey, SourceTableEntry>();
  const viewsByKey = new Map<string, SharedViewEntry>();
  const docSensitivityById = new Map<DocId, SensitivityLabel>();
  let hostClosed = false;

  const labelProperty =
    options.sensitivityDefaults?.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const hostLattice =
    options.sensitivityDefaults?.lattice ?? DEFAULT_SENSITIVITY_LATTICE;

  const optionalLabelEquals = (
    a: SensitivityLabel | undefined,
    b: SensitivityLabel | undefined
  ): boolean => {
    if (a === undefined && b === undefined) return true;
    if (a === undefined || b === undefined) return false;

    return hostLattice.equals(a, b);
  };

  const joinOptionalLabels = (
    a: SensitivityLabel | undefined,
    b: SensitivityLabel | undefined
  ): SensitivityLabel | undefined => {
    if (a === undefined) return b;
    if (b === undefined) return a;

    return hostLattice.join(a, b);
  };

  const hasRecordSourceTables = (): boolean => {
    for (const entry of sourceTables.values()) {
      if (entry.ref.kind === 'records') return true;
    }

    return false;
  };

  const buildRecordRow = (
    docId: DocId,
    recordSet: string,
    recordId: string,
    data: Readonly<Record<string, EditorJsonValue>>,
    docSens: SensitivityLabel | undefined
  ): QueryRecordRow => {
    const recSens = readExplicitSensitivityLabelFailClosed(
      data,
      hostLattice,
      labelProperty
    );
    const effectiveSens = joinOptionalLabels(recSens, docSens);

    return Object.freeze({
      data,
      docId,
      recordId,
      recordSet,
      ...(effectiveSens ? { sensitivity: effectiveSens } : {}),
    });
  };

  const notifyView = (entry: SharedViewEntry): void => {
    for (const listener of [...entry.listeners]) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const settleReadyWaiters = (
    entry: SharedViewEntry,
    mode: 'reject' | 'resolve',
    value: unknown
  ): void => {
    if (entry.readyWaiters.size === 0) return;
    const waiters = [...entry.readyWaiters];

    entry.readyWaiters.clear();
    for (const waiter of waiters) {
      if (mode === 'resolve') {
        waiter.resolve(value as WorkspaceLiveQuerySnapshot<unknown>);
      } else {
        waiter.reject(toError(value));
      }
    }
  };

  const failView = (entry: SharedViewEntry, error: unknown): void => {
    const nextSnap: WorkspaceLiveQuerySnapshot<unknown> = Object.freeze({
      data: undefined,
      error,
      indexGeneration: options.getIndexGeneration(),
      status: 'error',
      totalCount: 0,
    });

    entry.snapshot = nextSnap;
    settleReadyWaiters(entry, 'reject', error);
    notifyView(entry);
  };

  const acquireSource = (ref: NormalizedSourceRef): SourceTableEntry => {
    const key = encodeSourceKey(ref);
    let existing = sourceTables.get(key);

    if (existing !== undefined) {
      existing.refCount += 1;

      return existing;
    }

    existing = {
      hydratedGen: null,
      ref,
      refCount: 1,
      table: createZSetTable<SourceRow>({
        getDocId: (row) =>
          ref.kind === 'docs'
            ? (row as DocSummary).id
            : (row as QueryRecordRow).docId,
      }),
    };
    sourceTables.set(key, existing);

    return existing;
  };

  const releaseSource = (key: LiveSourceKey): void => {
    const existing = sourceTables.get(key);

    if (existing === undefined) return;
    existing.refCount -= 1;
    if (existing.refCount <= 0) {
      existing.table.clear();
      sourceTables.delete(key);
      if (existing.ref.kind === 'records' && !hasRecordSourceTables()) {
        docSensitivityById.clear();
      }
    }
  };

  const buildInitialDeltasForView = (
    entry: SharedViewEntry
  ): Map<LiveSourceKey, ZSetDelta<SourceRow>> => {
    const initialDeltas = new Map<LiveSourceKey, ZSetDelta<SourceRow>>();

    for (const srcKey of entry.sourceKeys) {
      const tableEntry = sourceTables.get(srcKey);

      if (tableEntry !== undefined) {
        initialDeltas.set(srcKey, tableEntry.table.snapshotDelta());
      }
    }

    return initialDeltas;
  };

  const seedViewFromTables = (
    entry: SharedViewEntry,
    snapshotGen: number
  ): void => {
    try {
      entry.pipeline.reset();
      const initialDeltas = buildInitialDeltasForView(entry);
      const result = entry.pipeline.step(initialDeltas);

      entry.hydratedGen = snapshotGen;
      const nextSnap: WorkspaceLiveQuerySnapshot<unknown> = Object.freeze({
        data: result.data,
        error: null,
        indexGeneration: snapshotGen,
        status: 'ready',
        totalCount: result.totalCount,
      });

      entry.snapshot = nextSnap;
      settleReadyWaiters(entry, 'resolve', nextSnap);
      notifyView(entry);
    } catch (error) {
      failView(entry, error);
    }
  };

  const loadSourcesIntoTables = async (
    entries: readonly SourceTableEntry[],
    snapshotGen: number,
    optionsLoad: Readonly<{
      clearDocSensFirst: boolean;
      onlyUnhydrated: boolean;
    }>
  ): Promise<void> => {
    if (hostClosed || entries.length === 0) return;

    const loaded = await Promise.all(
      entries.map(async (tableEntry) => {
        if (tableEntry.ref.kind === 'docs') {
          const docs = await options.loadDocsSnapshot();

          return { docs, tableEntry };
        }
        const snapshot = await options.loadRecordSetSnapshot(
          tableEntry.ref.recordSet
        );

        return { snapshot, tableEntry };
      })
    );

    if (!hostClosed) {
      if (optionsLoad.clearDocSensFirst) {
        docSensitivityById.clear();
      }

      for (const item of loaded) {
        if (
          optionsLoad.onlyUnhydrated &&
          item.tableEntry.hydratedGen !== null
        ) {
          continue;
        }
        if ('docs' in item && item.docs !== undefined) {
          item.tableEntry.table.reset(
            item.docs.map((doc) => [doc.id, doc] as const)
          );
        } else if ('snapshot' in item && item.snapshot !== undefined) {
          for (const [docId, sens] of item.snapshot.docSensitivities) {
            docSensitivityById.set(docId, sens);
          }
          item.tableEntry.table.reset(
            item.snapshot.rows.map(
              (rec) =>
                [
                  encodeRecordPrimaryKey(
                    rec.docId,
                    rec.recordSet,
                    rec.recordId
                  ),
                  rec,
                ] as const
            )
          );
        }
        item.tableEntry.hydratedGen = snapshotGen;
      }
    }
  };

  const hydrateViewAsync = (entry: SharedViewEntry): void => {
    void options
      .withReadGuard(undefined, async (snapshotGen) => {
        if (hostClosed || entry.closed) return;

        const toLoad: SourceTableEntry[] = [];

        for (const srcKey of entry.sourceKeys) {
          const tableEntry = sourceTables.get(srcKey);

          if (tableEntry !== undefined && tableEntry.hydratedGen === null) {
            toLoad.push(tableEntry);
          }
        }

        await loadSourcesIntoTables(toLoad, snapshotGen, {
          clearDocSensFirst: false,
          onlyUnhydrated: true,
        });

        if (
          !hostClosed &&
          !entry.closed &&
          !(
            entry.hydratedGen === snapshotGen &&
            entry.snapshot.status === 'ready'
          )
        ) {
          seedViewFromTables(entry, snapshotGen);
        }
      })
      .catch((error: unknown) => {
        if (hostClosed || entry.closed) return;
        failView(entry, error);
      });
  };

  const applyBatchToSourceTable = (
    tableEntry: SourceTableEntry,
    plan: LiveCommitPlan,
    initialDocSens: ReadonlyMap<DocId, SensitivityLabel>
  ): ZSetDelta<SourceRow> => {
    const raw: Array<ZSetChange<SourceRow>> = [];
    const { table } = tableEntry;

    if (plan.clearAll) {
      appendChanges(raw, table.clear());
    }

    if (tableEntry.ref.kind === 'docs') {
      for (const docId of plan.removes) {
        appendChanges(raw, table.delete(docId));
      }
      for (const summary of plan.effectiveInvalidations) {
        appendChanges(raw, table.set(summary.id, summary));
      }
      for (const doc of plan.effectiveUpserts) {
        appendChanges(raw, table.set(doc.docId, doc.effectiveSummary));
      }

      return coalesceZSetDelta(raw);
    }

    const targetSet = tableEntry.ref.recordSet;

    if (!isPublicQueryRecordSet(targetSet)) {
      return coalesceZSetDelta(raw);
    }

    const sensOverrides = new Map<DocId, SensitivityLabel | undefined>();
    const readDocSens = (docId: DocId): SensitivityLabel | undefined => {
      if (sensOverrides.has(docId)) return sensOverrides.get(docId);

      return plan.clearAll ? undefined : initialDocSens.get(docId);
    };

    for (const docId of plan.removes) {
      sensOverrides.set(docId, undefined);
      appendChanges(raw, table.deleteByDocId(docId));
    }
    for (const summary of plan.effectiveInvalidations) {
      sensOverrides.set(summary.id, summary.sensitivity);
      appendChanges(raw, table.deleteByDocId(summary.id));
    }
    for (const doc of plan.effectiveUpserts) {
      const prevDocSens = readDocSens(doc.docId);
      const nextDocSens = doc.effectiveSummary.sensitivity;
      const docSensChanged = !optionalLabelEquals(prevDocSens, nextDocSens);

      sensOverrides.set(doc.docId, nextDocSens);

      if (doc.recordSync.kind === 'replace') {
        const setRecords = doc.recordSync.records[targetSet];
        const nextEntries: Array<readonly [string, QueryRecordRow]> = [];

        if (setRecords !== undefined) {
          for (const [recordId, rawJson] of Object.entries(setRecords)) {
            const data = parseRecordDataJson(rawJson);
            const row = buildRecordRow(
              doc.docId,
              targetSet,
              recordId,
              data,
              nextDocSens
            );

            nextEntries.push([
              encodeRecordPrimaryKey(doc.docId, targetSet, recordId),
              row,
            ]);
          }
        }
        appendChanges(raw, table.replaceDocRows(doc.docId, nextEntries));
        continue;
      }

      const touchedKeys = new Set<string>();

      if (doc.recordSync.kind === 'ops') {
        const ops = doc.recordSync.ops[targetSet];

        if (ops !== undefined) {
          for (const [recordId, rawJson] of Object.entries(ops)) {
            const pk = encodeRecordPrimaryKey(doc.docId, targetSet, recordId);

            touchedKeys.add(pk);
            if (rawJson === null) {
              appendChanges(raw, table.delete(pk));
            } else {
              const data = parseRecordDataJson(rawJson);
              const row = buildRecordRow(
                doc.docId,
                targetSet,
                recordId,
                data,
                nextDocSens
              );

              appendChanges(raw, table.set(pk, row));
            }
          }
        }
      }

      if (docSensChanged) {
        for (const [pk, existing] of table.entriesByDocId(doc.docId)) {
          if (touchedKeys.has(pk)) continue;
          const rec = existing as QueryRecordRow;
          const updated = buildRecordRow(
            rec.docId,
            rec.recordSet,
            rec.recordId,
            rec.data,
            nextDocSens
          );

          appendChanges(raw, table.set(pk, updated));
        }
      }
    }

    return coalesceZSetDelta(raw);
  };

  const applyCommitToSources = (
    plan: LiveCommitPlan,
    nextGen: number
  ): Map<LiveSourceKey, ZSetDelta<SourceRow>> => {
    const deltasBySource = new Map<LiveSourceKey, ZSetDelta<SourceRow>>();

    for (const [srcKey, tableEntry] of sourceTables) {
      if (
        tableEntry.hydratedGen === null ||
        nextGen <= tableEntry.hydratedGen
      ) {
        continue;
      }
      const delta = applyBatchToSourceTable(
        tableEntry,
        plan,
        docSensitivityById
      );

      tableEntry.hydratedGen = nextGen;
      if (delta.length > 0) {
        deltasBySource.set(srcKey, delta);
      }
    }

    if (hasRecordSourceTables()) {
      if (plan.clearAll) {
        docSensitivityById.clear();
      }
      for (const docId of plan.removes) {
        docSensitivityById.delete(docId);
      }
      for (const summary of plan.effectiveInvalidations) {
        if (summary.sensitivity) {
          docSensitivityById.set(summary.id, summary.sensitivity);
        } else {
          docSensitivityById.delete(summary.id);
        }
      }
      for (const doc of plan.effectiveUpserts) {
        if (doc.effectiveSummary.sensitivity) {
          docSensitivityById.set(doc.docId, doc.effectiveSummary.sensitivity);
        } else {
          docSensitivityById.delete(doc.docId);
        }
      }
    }

    return deltasBySource;
  };

  const hydrateRebuildSources = async (nextGen: number): Promise<void> => {
    if (hostClosed) return;
    if (sourceTables.size === 0) {
      docSensitivityById.clear();

      return;
    }

    await loadSourcesIntoTables([...sourceTables.values()], nextGen, {
      clearDocSensFirst: true,
      onlyUnhydrated: false,
    });
  };

  const publishRebuildViews = (nextGen: number): void => {
    if (hostClosed) return;
    for (const entry of viewsByKey.values()) {
      if (entry.closed) continue;

      let allSourcesReady = true;

      for (const srcKey of entry.sourceKeys) {
        const tableEntry = sourceTables.get(srcKey);

        if (tableEntry === undefined || tableEntry.hydratedGen !== nextGen) {
          allSourcesReady = false;
          break;
        }
      }
      if (!allSourcesReady) continue;

      const prevSnap = entry.snapshot;
      const prevStatus = prevSnap.status;

      try {
        entry.pipeline.reset();
        const initialDeltas = buildInitialDeltasForView(entry);
        const stepResult = entry.pipeline.step(initialDeltas);

        entry.hydratedGen = nextGen;
        const unchanged =
          prevStatus === 'ready' &&
          prevSnap.totalCount === stepResult.totalCount &&
          jsonDeepEqual(prevSnap.data, stepResult.data);

        if (unchanged) continue;

        const nextSnap: WorkspaceLiveQuerySnapshot<unknown> = Object.freeze({
          data: stepResult.data,
          error: null,
          indexGeneration: nextGen,
          status: 'ready',
          totalCount: stepResult.totalCount,
        });

        entry.snapshot = nextSnap;
        settleReadyWaiters(entry, 'resolve', nextSnap);
        notifyView(entry);
      } catch (error) {
        failView(entry, error);
      }
    }
  };

  return {
    applySilentCommit: (plan, nextGen) => {
      if (hostClosed || sourceTables.size === 0) return;
      applyCommitToSources(plan, nextGen);
    },

    hasActiveViews: () => viewsByKey.size > 0 || sourceTables.size > 0,

    hydrateRebuildSources,

    onClose: () => {
      hostClosed = true;
      const closedErr = new WorkspaceQueryError(
        'closed',
        'WorkspaceQueryStore is closed.'
      );

      for (const entry of [...viewsByKey.values()]) {
        entry.closed = true;
        entry.snapshot = Object.freeze({
          data: undefined,
          error: null,
          indexGeneration: entry.snapshot.indexGeneration,
          status: 'closed',
          totalCount: 0,
        });
        settleReadyWaiters(entry, 'reject', closedErr);
        notifyView(entry);
        entry.listeners.clear();
      }
      viewsByKey.clear();
      docSensitivityById.clear();
      for (const tableEntry of sourceTables.values()) {
        tableEntry.table.clear();
      }
      sourceTables.clear();
    },

    onCommit: (plan, nextGen) => {
      if (hostClosed || sourceTables.size === 0) return;
      const deltasBySource = applyCommitToSources(plan, nextGen);

      if (deltasBySource.size === 0) return;

      for (const entry of viewsByKey.values()) {
        if (
          entry.closed ||
          entry.snapshot.status !== 'ready' ||
          entry.hydratedGen === null ||
          nextGen <= entry.hydratedGen
        ) {
          continue;
        }

        let relevant = false;

        for (const srcKey of entry.sourceKeys) {
          if (deltasBySource.has(srcKey)) {
            relevant = true;
            break;
          }
        }
        if (!relevant) continue;

        try {
          const stepResult = entry.pipeline.step(deltasBySource);

          entry.hydratedGen = nextGen;
          if (!stepResult.changed) continue;

          entry.snapshot = Object.freeze({
            data: stepResult.data,
            error: null,
            indexGeneration: nextGen,
            status: 'ready',
            totalCount: stepResult.totalCount,
          });
          notifyView(entry);
        } catch (error) {
          failView(entry, error);
        }
      }
    },

    onNeedsRebuild: (error) => {
      if (hostClosed) return;
      docSensitivityById.clear();
      if (viewsByKey.size === 0) return;

      for (const tableEntry of sourceTables.values()) {
        tableEntry.table.clear();
        tableEntry.hydratedGen = null;
      }

      const err =
        error instanceof WorkspaceQueryError
          ? error
          : new WorkspaceQueryError(
              'rebuilding',
              'WorkspaceQueryStore requires rebuild() after a write failure.',
              { cause: error }
            );

      for (const entry of viewsByKey.values()) {
        if (entry.closed) continue;
        entry.hydratedGen = null;
        entry.pipeline.reset();
        failView(entry, err);
      }
    },

    onRebuildComplete: async (nextGen) => {
      await hydrateRebuildSources(nextGen);
      publishRebuildViews(nextGen);
    },

    publishRebuildViews,

    watch: <const TSpec extends LiveQuerySpec>(
      spec: TSpec
    ): WorkspaceLiveQuery<InferLiveQueryData<TSpec>> => {
      options.assertOpen();
      const plan = normalizeLiveQuerySpec(spec, options.sensitivityDefaults);

      let entry = viewsByKey.get(plan.canonicalKey);

      if (entry !== undefined) {
        entry.handleCount += 1;
      } else {
        const sourceKeys = new Set<LiveSourceKey>();
        let allHydrated = true;
        const currentGen = options.getIndexGeneration();

        for (const ref of plan.requiredSources) {
          const srcEntry = acquireSource(ref);

          sourceKeys.add(encodeSourceKey(ref));
          if (
            srcEntry.hydratedGen === null ||
            srcEntry.hydratedGen !== currentGen
          ) {
            allHydrated = false;
          }
        }

        const pipeline = compileLiveQueryPipeline(plan, options.counter);

        entry = {
          canonicalKey: plan.canonicalKey,
          closed: false,
          handleCount: 1,
          hydratedGen: null,
          listeners: new Set(),
          pipeline,
          plan,
          readyWaiters: new Set(),
          snapshot: Object.freeze({
            data: undefined,
            error: null,
            indexGeneration: 0,
            status: 'loading',
            totalCount: 0,
          }),
          sourceKeys,
        };
        viewsByKey.set(plan.canonicalKey, entry);

        if (
          allHydrated &&
          options.getCacheState() !== 'rebuilding' &&
          !options.hasPendingWrites()
        ) {
          seedViewFromTables(entry, currentGen);
        } else {
          hydrateViewAsync(entry);
        }
      }

      const shared = entry;
      let handleClosed = false;
      let closedSnapshot: WorkspaceLiveQuerySnapshot<
        InferLiveQueryData<TSpec>
      > | null = null;
      const handleListeners = new Set<() => void>();
      const handleWaiters = new Set<ReadyWaiter>();

      return Object.freeze({
        close: () => {
          if (handleClosed) return;
          handleClosed = true;
          closedSnapshot = Object.freeze({
            data: undefined,
            error: null,
            indexGeneration: shared.snapshot.indexGeneration,
            status: 'closed',
            totalCount: 0,
          });
          for (const wrapped of handleListeners) {
            shared.listeners.delete(wrapped);
          }
          handleListeners.clear();
          const closeErr = new WorkspaceQueryError(
            'closed',
            'WorkspaceLiveQuery closed before becoming ready.'
          );

          for (const waiter of handleWaiters) {
            shared.readyWaiters.delete(waiter);
            waiter.reject(closeErr);
          }
          handleWaiters.clear();
          shared.handleCount -= 1;
          if (shared.handleCount <= 0 && !shared.closed) {
            shared.closed = true;
            viewsByKey.delete(shared.canonicalKey);
            settleReadyWaiters(shared, 'reject', closeErr);
            shared.listeners.clear();
            for (const srcKey of shared.sourceKeys) {
              releaseSource(srcKey);
            }
          }
        },

        ready: () => {
          if (handleClosed || shared.closed) {
            return Promise.reject(
              new WorkspaceQueryError('closed', 'WorkspaceLiveQuery is closed.')
            );
          }
          if (shared.snapshot.status === 'ready') {
            return Promise.resolve(
              shared.snapshot as WorkspaceLiveQuerySnapshot<
                InferLiveQueryData<TSpec>
              >
            );
          }
          if (shared.snapshot.status === 'error') {
            return Promise.reject(toError(shared.snapshot.error));
          }

          return new Promise<
            WorkspaceLiveQuerySnapshot<InferLiveQueryData<TSpec>>
          >((resolve, reject) => {
            const waiter: ReadyWaiter = {
              reject: (err) => {
                handleWaiters.delete(waiter);
                reject(toError(err));
              },
              resolve: (snap) => {
                handleWaiters.delete(waiter);
                resolve(
                  snap as WorkspaceLiveQuerySnapshot<InferLiveQueryData<TSpec>>
                );
              },
            };

            handleWaiters.add(waiter);
            shared.readyWaiters.add(waiter);
          });
        },

        snapshot: () => {
          if (handleClosed && closedSnapshot !== null) {
            return closedSnapshot;
          }

          return shared.snapshot as WorkspaceLiveQuerySnapshot<
            InferLiveQueryData<TSpec>
          >;
        },

        subscribe: (listener) => {
          if (handleClosed || shared.closed) return () => {};
          const wrapped = () => {
            listener();
          };

          handleListeners.add(wrapped);
          shared.listeners.add(wrapped);

          return () => {
            handleListeners.delete(wrapped);
            shared.listeners.delete(wrapped);
          };
        },
      });
    },
  };
};
