import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
} from '../../../core/sensitivity';
import {
  readDocumentSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from '../../../core/sensitivity-document';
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
  WorkspaceQueryIngestDoc,
} from '../types';
import type { IvmWorkCounter } from './btree';
import {
  createSharedIntervalIndexRegistry,
  getSharedIntervalIndexKey,
} from './host-intervals';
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

type LiveCommitPlan = Readonly<{
  clearAll: boolean;
  effectiveInvalidations: readonly DocSummary[];
  effectiveUpserts: readonly WorkspaceQueryIngestDoc[];
  removes: readonly DocId[];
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
  intervalIndexKey: string | null;
  listeners: Set<() => void>;
  pipeline: CompiledLiveQueryPipeline;
  plan: NormalizedLiveQueryPlan;
  readyWaiters: Set<ReadyWaiter>;
  snapshot: WorkspaceLiveQuerySnapshot<unknown>;
  sourceKeys: ReadonlySet<LiveSourceKey>;
}

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

const cloneJsonValue = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value)) as T;

const parseRecordDataObject = (
  raw: EditorJsonValue | string
): Readonly<Record<string, EditorJsonValue>> => {
  const parsed =
    typeof raw === 'string'
      ? (JSON.parse(raw) as unknown)
      : cloneJsonValue(raw);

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
  ) => Promise<readonly QueryRecordRow[]>;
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
 * shared warm-linger AVL interval indexes, canonical-spec view deduplication,
 * atomic single-guard hydration, post-commit net-effect deltas, and fail-closed rebuild fencing.
 */
export const createLiveViewHost = (
  options: LiveViewHostOptions
): LiveViewHost => {
  const sourceTables = new Map<LiveSourceKey, SourceTableEntry>();
  const viewsByKey = new Map<string, SharedViewEntry>();
  let hostClosed = false;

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
    }
  };

  const intervalRegistry = createSharedIntervalIndexRegistry({
    acquireSource,
    getSourceSnapshotDelta: (sourceKey) =>
      sourceTables.get(sourceKey)?.table.snapshotDelta(),
    isHostClosed: () => hostClosed,
    releaseSource,
  });

  const buildInitialDeltasForView = (
    entry: SharedViewEntry,
    snapshotGen: number
  ): Map<LiveSourceKey, ZSetDelta<SourceRow>> => {
    const initialDeltas = new Map<LiveSourceKey, ZSetDelta<SourceRow>>();

    if (entry.intervalIndexKey !== null && entry.plan.interval !== undefined) {
      const { mode, range } = entry.plan.interval;
      const overlap = intervalRegistry.queryInitialOverlapDelta(
        entry.intervalIndexKey,
        snapshotGen,
        range.start,
        range.end,
        mode,
        options.counter
      );

      if (overlap !== null) {
        initialDeltas.set(overlap.sourceKey, overlap.delta);

        return initialDeltas;
      }
    }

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
      const initialDeltas = buildInitialDeltasForView(entry, snapshotGen);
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

        if (toLoad.length > 0) {
          const loaded = await Promise.all(
            toLoad.map(async (tableEntry) => {
              if (tableEntry.ref.kind === 'docs') {
                const docs = await options.loadDocsSnapshot();

                return { docs, tableEntry };
              }
              const records = await options.loadRecordSetSnapshot(
                tableEntry.ref.recordSet
              );

              return { records, tableEntry };
            })
          );

          if (!hostClosed && !entry.closed) {
            for (const item of loaded) {
              if (item.tableEntry.hydratedGen !== null) continue;
              if ('docs' in item && item.docs !== undefined) {
                item.tableEntry.table.reset(
                  item.docs.map((doc) => [doc.id, doc] as const)
                );
              } else if ('records' in item && item.records !== undefined) {
                item.tableEntry.table.reset(
                  item.records.map(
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
        }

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

  const labelProperty =
    options.sensitivityDefaults?.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const hostLattice =
    options.sensitivityDefaults?.lattice ?? DEFAULT_SENSITIVITY_LATTICE;

  const enrichLiveDocSummary = (doc: WorkspaceQueryIngestDoc): DocSummary => {
    const cloned = cloneJsonValue(doc.summary);
    let docSens = cloned.sensitivity
      ? hostLattice.normalize(cloned.sensitivity)
      : undefined;

    if (doc.document !== undefined) {
      const summarySens = readDocumentSensitivity(doc.document, {
        labelProperty,
        lattice: hostLattice,
      });

      if (!hostLattice.equals(summarySens.maxLabel, hostLattice.bottom)) {
        docSens = docSens
          ? hostLattice.join(docSens, summarySens.maxLabel)
          : summarySens.maxLabel;
      }
    }

    return docSens
      ? Object.freeze({ ...cloned, sensitivity: docSens })
      : cloned;
  };

  const applyBatchToSourceTable = (
    tableEntry: SourceTableEntry,
    plan: LiveCommitPlan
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
        appendChanges(raw, table.set(summary.id, cloneJsonValue(summary)));
      }
      for (const doc of plan.effectiveUpserts) {
        appendChanges(
          raw,
          table.set(doc.summary.id, enrichLiveDocSummary(doc))
        );
      }
    } else {
      const targetSet = tableEntry.ref.recordSet;

      if (!isPublicQueryRecordSet(targetSet)) {
        return coalesceZSetDelta(raw);
      }

      for (const docId of plan.removes) {
        appendChanges(raw, table.deleteByDocId(docId));
      }
      for (const summary of plan.effectiveInvalidations) {
        appendChanges(raw, table.deleteByDocId(summary.id));
      }
      for (const doc of plan.effectiveUpserts) {
        const recordSync =
          doc.recordSync ??
          (doc.records !== undefined
            ? { kind: 'replace' as const, records: doc.records }
            : { kind: 'unchanged' as const });

        if (recordSync.kind === 'unchanged') continue;
        if (recordSync.kind === 'replace') {
          const setRecords = recordSync.records[targetSet];
          const nextEntries: Array<readonly [string, QueryRecordRow]> = [];

          if (setRecords !== undefined) {
            for (const [recordId, rawVal] of Object.entries(setRecords)) {
              const data = parseRecordDataObject(rawVal);
              const sens = readExplicitSensitivityLabelFailClosed(
                data,
                hostLattice,
                labelProperty
              );
              const row: QueryRecordRow = Object.freeze({
                data,
                docId: doc.summary.id,
                recordId,
                recordSet: targetSet,
                ...(sens ? { sensitivity: sens } : {}),
              });

              nextEntries.push([
                encodeRecordPrimaryKey(doc.summary.id, targetSet, recordId),
                row,
              ]);
            }
          }
          appendChanges(raw, table.replaceDocRows(doc.summary.id, nextEntries));
        } else {
          const ops = recordSync.ops[targetSet];

          if (ops === undefined) continue;
          for (const [recordId, rawVal] of Object.entries(ops)) {
            const pk = encodeRecordPrimaryKey(
              doc.summary.id,
              targetSet,
              recordId
            );

            if (rawVal === null) {
              appendChanges(raw, table.delete(pk));
            } else {
              const data = parseRecordDataObject(rawVal);
              const sens = readExplicitSensitivityLabelFailClosed(
                data,
                hostLattice,
                labelProperty
              );
              const row: QueryRecordRow = Object.freeze({
                data,
                docId: doc.summary.id,
                recordId,
                recordSet: targetSet,
                ...(sens ? { sensitivity: sens } : {}),
              });

              appendChanges(raw, table.set(pk, row));
            }
          }
        }
      }
    }

    return coalesceZSetDelta(raw);
  };

  const hydrateRebuildSources = async (nextGen: number): Promise<void> => {
    if (hostClosed) return;
    intervalRegistry.evictWarmLinger();
    if (sourceTables.size === 0) return;

    const entries = [...sourceTables.values()];
    const loaded = await Promise.all(
      entries.map(async (tableEntry) => {
        if (tableEntry.ref.kind === 'docs') {
          const docs = await options.loadDocsSnapshot();

          return { docs, tableEntry };
        }
        const records = await options.loadRecordSetSnapshot(
          tableEntry.ref.recordSet
        );

        return { records, tableEntry };
      })
    );

    if (!hostClosed) {
      for (const item of loaded) {
        if ('docs' in item && item.docs !== undefined) {
          item.tableEntry.table.reset(
            item.docs.map((doc) => [doc.id, doc] as const)
          );
        } else if ('records' in item && item.records !== undefined) {
          item.tableEntry.table.reset(
            item.records.map(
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
        item.tableEntry.hydratedGen = nextGen;
      }
      intervalRegistry.resetAll();
    }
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
        const initialDeltas = buildInitialDeltasForView(entry, nextGen);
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
      if (hostClosed) return;
      if (plan.clearAll) {
        intervalRegistry.evictWarmLinger();
      }
      if (sourceTables.size === 0) return;

      const deltasBySource = new Map<LiveSourceKey, ZSetDelta<SourceRow>>();

      for (const [srcKey, tableEntry] of sourceTables) {
        if (
          tableEntry.hydratedGen === null ||
          nextGen <= tableEntry.hydratedGen
        ) {
          continue;
        }
        const delta = applyBatchToSourceTable(tableEntry, plan);

        tableEntry.hydratedGen = nextGen;
        if (delta.length > 0) {
          deltasBySource.set(srcKey, delta);
        }
      }
      intervalRegistry.syncWithDeltas(deltasBySource, nextGen);
    },

    hasActiveViews: () => viewsByKey.size > 0,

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
      intervalRegistry.clearAll();
      for (const tableEntry of sourceTables.values()) {
        tableEntry.table.clear();
      }
      sourceTables.clear();
    },

    onCommit: (plan, nextGen) => {
      if (hostClosed) return;
      if (plan.clearAll) {
        intervalRegistry.evictWarmLinger();
      }
      if (sourceTables.size === 0) return;

      const deltasBySource = new Map<LiveSourceKey, ZSetDelta<SourceRow>>();

      for (const [srcKey, tableEntry] of sourceTables) {
        if (
          tableEntry.hydratedGen === null ||
          nextGen <= tableEntry.hydratedGen
        ) {
          continue;
        }
        const delta = applyBatchToSourceTable(tableEntry, plan);

        tableEntry.hydratedGen = nextGen;
        if (delta.length > 0) {
          deltasBySource.set(srcKey, delta);
        }
      }

      intervalRegistry.syncWithDeltas(deltasBySource, nextGen);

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
      intervalRegistry.evictWarmLinger();
      if (viewsByKey.size === 0) return;

      intervalRegistry.resetAll();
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

        const intervalIndexKey = getSharedIntervalIndexKey(plan);

        if (intervalIndexKey !== null && plan.interval !== undefined) {
          intervalRegistry.acquire(
            intervalIndexKey,
            plan.requiredSources[0],
            plan.interval.startField,
            plan.interval.endField
          );
        }

        const pipeline = compileLiveQueryPipeline(plan, options.counter);

        entry = {
          canonicalKey: plan.canonicalKey,
          closed: false,
          handleCount: 1,
          hydratedGen: null,
          intervalIndexKey,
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
            if (shared.intervalIndexKey !== null) {
              intervalRegistry.release(shared.intervalIndexKey);
            }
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
