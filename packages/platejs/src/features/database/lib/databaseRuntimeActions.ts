import type { Editor } from '../../../core';
import {
  canRedo,
  hasPlugin,
  historyPending,
  historySnapshot,
} from '../../../core';
import { HistoryPlugin } from '../../../history';
import type { DatabaseEdit, DatabaseWriteStep } from './BaseDatabasePlugin';
import type { DatabaseAutoUpdateController } from './databaseAutoUpdate';
import { writeTooBig } from './databaseCells';
import {
  type DatabaseHistory,
  type DatabaseHistoryActionContext,
  type DatabaseHistoryActionStatus,
  rowArchiveHistoryKeys,
  rowOrderHistoryKey,
  schemaChangeHistoryKeys,
  viewHistoryKeys,
  viewOrderHistoryKey,
} from './databaseHistory';
import type {
  DatabaseRuntimeArchiveResult,
  DatabaseRuntimeEditContext,
  DatabaseRuntimeOptions,
  DatabaseRuntimeWriteInput,
  DatabaseRuntimeWriteResult,
} from './databaseRuntime';
import {
  DatabaseAbortTimeoutError,
  type DatabaseRuntimeQueue,
} from './databaseRuntimeQueue';
import { createDatabaseTemplateActions } from './databaseRuntimeTemplates';
import {
  applySchemaChange,
  invertSchemaChange,
  labelForSchemaChange,
} from './databaseSchema';
import {
  applySnapshotRowWrite,
  computeStepReorder,
} from './databaseSnapshotMutations';
import {
  type Cell,
  createDatabaseKey,
  DatabaseModelError,
  type DatabaseRowValues,
  type DatabaseSnapshot,
  type DatabaseView,
  type SchemaChange,
  type ViewConfigPatch,
} from './databaseTypes';
import {
  addDatabaseSnapshotView,
  archiveDatabaseSnapshotRows,
  type DatabaseViewPatch,
  invertViewPatch,
  labelForViewPatch,
  removeDatabaseSnapshotView,
  reorderDatabaseSnapshotRows,
  reorderDatabaseSnapshotViews,
  updateDatabaseSnapshotView,
  viewConfigToPatch,
  viewPatchMergeKey,
} from './databaseViewConfig';

const DEFAULT_COALESCE_WINDOW_MS = 500;
const COALESCE_SWEEP_GRACE_MS = 50;

export type RuntimeActionInput = {
  forward?: Promise<boolean> | (() => Promise<boolean>);
  keys: readonly string[];
  label: string;
  mergeKey?: string;
  mergeWindowMs?: number;
  redo: (
    signal: AbortSignal,
    context: DatabaseHistoryActionContext
  ) => Promise<DatabaseHistoryActionStatus | undefined> | Promise<void>;
  undo: (
    signal: AbortSignal,
    context: DatabaseHistoryActionContext
  ) => Promise<DatabaseHistoryActionStatus | undefined> | Promise<void>;
};

export type CoalescedBatch = {
  actionId: string;
  expiresAt: number;
  inFlight: number;
  lastAcceptedRedo: RuntimeActionInput['redo'] | null;
  succeeded: number;
  tail: Promise<void>;
};

const deepEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, idx) => deepEqual(item, b[idx]))
    );
  }
  const keysA = Object.keys(a);
  return (
    keysA.length === Object.keys(b).length &&
    keysA.every(
      (key) =>
        Object.hasOwn(b, key) &&
        deepEqual(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key]
        )
    )
  );
};

const redoCount = (editor: Editor) =>
  historySnapshot(editor).redos.slice(historyPending(editor) === 'redo' ? 1 : 0)
    .length;

export type SendDatabaseWriteResult = DatabaseRuntimeWriteResult & {
  reorderFailed?: boolean;
};

export type CreateEditDependencies = {
  abortMs: number;
  autoUpdate: DatabaseAutoUpdateController | null;
  coalescedBatches: Map<string, CoalescedBatch>;
  ensureReplayRegistered: (editor: Editor) => void;
  history: DatabaseHistory;
  options: DatabaseRuntimeOptions;
  queue: DatabaseRuntimeQueue;
  sendWrite: (
    request: DatabaseRuntimeWriteInput & {
      reorder?: { afterRowId: string | null; rowId: string };
    },
    signal: AbortSignal,
    isReplay: boolean
  ) => Promise<SendDatabaseWriteResult>;
};

export function createDatabaseRuntimeEdit(
  deps: CreateEditDependencies,
  databaseId: string,
  context: DatabaseRuntimeEditContext
): DatabaseEdit {
  const {
    abortMs,
    autoUpdate,
    coalescedBatches,
    ensureReplayRegistered,
    history,
    options,
    queue,
    sendWrite,
  } = deps;
  const { editor } = context;
  ensureReplayRegistered(editor);

  const getDb = () => options.getSnapshot(databaseId);
  const patch = (update: (database: DatabaseSnapshot) => DatabaseSnapshot) =>
    queue.patchSnapshot(databaseId, update, true);

  const rpc = async <T>(
    fn: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
    includeTrash = false
  ): Promise<T> => {
    const activeSignal = signal ?? AbortSignal.timeout(abortMs);
    try {
      await options.transport.beforeRequest?.(databaseId);
      return await fn(activeSignal);
    } catch (error) {
      if (activeSignal.aborted) {
        queue.armAbortReconcile(databaseId, includeTrash);
        throw new DatabaseAbortTimeoutError(error);
      }
      throw error;
    }
  };

  const enqueue = <T>(
    fn: (signal: AbortSignal) => Promise<T>,
    enqueueOptions?: { includeTrash?: boolean }
  ): Promise<T> =>
    queue
      .enqueueInternal(databaseId, () =>
        rpc(fn, undefined, enqueueOptions?.includeTrash ?? false)
      )
      .catch((error: unknown) => {
        queue.notifyWriteError(error);
        throw error;
      });

  const runOnline = async <T>(
    fallback: T,
    fn: () => Promise<T>
  ): Promise<T> => {
    if (queue.checkOfflineWithNotice()) return fallback;
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };

  const replayPatch = async (
    applyLocal: () => void,
    send: (signal: AbortSignal) => Promise<unknown>,
    signal: AbortSignal
  ) => {
    applyLocal();
    await rpc(send, signal);
  };

  const recordDbAction = (input: RuntimeActionInput): string | null =>
    options.history
      ? options.history.record(
          history.createAction({
            ...input,
            databaseId,
            scopeKey: context.scopeKey?.(),
          })
        )
      : null;

  const sweepExpiredCoalescedBatches = (now: number) => {
    for (const [key, entry] of coalescedBatches) {
      if (entry.inFlight === 0 && now >= entry.expiresAt) {
        coalescedBatches.delete(key);
      }
    }
  };

  const trackOptimistic = (
    run: Promise<unknown>,
    action?: Omit<RuntimeActionInput, 'forward'>
  ) => {
    if (!action || !options.history) {
      void run.catch(() => {});
      return;
    }

    const now = Date.now();
    sweepExpiredCoalescedBatches(now);

    const { mergeKey } = action;
    const windowMs =
      (action.mergeWindowMs ?? DEFAULT_COALESCE_WINDOW_MS) +
      COALESCE_SWEEP_GRACE_MS;
    const prev = mergeKey ? coalescedBatches.get(mergeKey) : undefined;
    let batch!: CoalescedBatch;
    const redoFn = action.redo;
    const waitForward = async () => {
      while (batch.inFlight > 0) {
        await batch.tail;
      }
      return batch.succeeded > 0;
    };
    const recordedId = recordDbAction({
      ...action,
      forward: waitForward,
      redo: (signal, actionContext) =>
        batch.lastAcceptedRedo
          ? batch.lastAcceptedRedo(signal, actionContext)
          : Promise.resolve('skipped' as const),
    });
    if (!recordedId) {
      void run.catch(() => {});
      return;
    }

    if (prev && prev.actionId === recordedId) {
      batch = prev;
      batch.inFlight += 1;
      batch.expiresAt = Math.max(batch.expiresAt, now + windowMs);
    } else {
      batch = {
        actionId: recordedId,
        expiresAt: now + windowMs,
        inFlight: 1,
        lastAcceptedRedo: null,
        succeeded: 0,
        tail: Promise.resolve(),
      };
      if (mergeKey) coalescedBatches.set(mergeKey, batch);
    }

    const step = run
      .then(
        () => {
          batch.succeeded += 1;
          batch.lastAcceptedRedo = redoFn;
        },
        () => {}
      )
      .finally(() => {
        batch.inFlight -= 1;
        if (batch.inFlight > 0) return;
        batch.tail = Promise.resolve();
        batch.expiresAt = Math.max(batch.expiresAt, Date.now() + windowMs);
        if (batch.succeeded === 0) {
          if (mergeKey && coalescedBatches.get(mergeKey) === batch) {
            coalescedBatches.delete(mergeKey);
          }
          options.history?.remove(batch.actionId);
        }
      });
    batch.tail = batch.tail.then(
      () => step,
      () => step
    );
  };

  const replayArchiveRows = async (
    rowIds: readonly string[],
    signal: AbortSignal
  ): Promise<DatabaseRuntimeArchiveResult | 'blocked' | 'skipped'> => {
    if (rowIds.length === 0 || signal.aborted) return 'skipped';

    patch((db) => archiveDatabaseSnapshotRows(db, rowIds));
    const result = await rpc(
      (s) =>
        options.transport.archiveRows({ databaseId, rowIds: [...rowIds] }, s),
      signal,
      true
    );
    queue.markDrainReload(databaseId, {
      includeTrash: true,
      rowIds: result.rowIds,
    });
    return result;
  };

  const replayRestoreRows = async (
    rowIds: readonly string[],
    batchId: string | null | undefined,
    signal: AbortSignal
  ): Promise<DatabaseHistoryActionStatus> => {
    if (rowIds.length === 0 || signal.aborted) return 'skipped';

    const restored = await rpc(
      (s) =>
        options.transport.restoreRows(
          {
            ...(batchId ? { batchId } : {}),
            databaseId,
            rowIds: [...rowIds],
          },
          s
        ),
      signal,
      true
    );
    if (restored.rowIds.length === 0) return 'skipped';
    queue.markDrainReload(databaseId, {
      includeTrash: true,
      rowIds: restored.rowIds,
    });
    return 'applied';
  };

  const recordCreatedRows = (label: string, rowIds: readonly string[]) => {
    let archivedBatchId: string | null | undefined;
    recordDbAction({
      keys: rowArchiveHistoryKeys(databaseId, rowIds),
      label,
      redo: (signal) => replayRestoreRows(rowIds, archivedBatchId, signal),
      undo: async (signal) => {
        const archived = await replayArchiveRows(rowIds, signal);
        if (archived === 'blocked' || archived === 'skipped') return archived;
        archivedBatchId = archived.batchId;
        return 'applied';
      },
    });
  };

  const applySchemaSingle = (change: SchemaChange, recordHistory: boolean) => {
    if (queue.checkOfflineWithNotice()) return false;
    const current = getDb();
    if (!current) return false;

    const inverseChanges = recordHistory
      ? invertSchemaChange(current.properties, change)
      : [];
    let savedDeletedCells: Array<{ rowId: string; value: Cell }> =
      recordHistory && change.type === 'deleteProperty'
        ? current.rows
            .filter((row) => Object.hasOwn(row.cells, change.propertyId))
            .map((row) => ({
              rowId: row.id,
              value: row.cells[change.propertyId],
            }))
        : [];
    let properties: DatabaseSnapshot['properties'];

    try {
      properties = applySchemaChange(current.properties, change);
    } catch (error) {
      if (!(error instanceof DatabaseModelError)) throw error;
      queue.notifyUser(error.message);
      return false;
    }

    patch((db) => ({ ...db, properties }));
    if (
      change.type === 'deleteProperty' ||
      (change.type === 'setPropertyAI' && !change.ai?.autoUpdate)
    ) {
      autoUpdate?.cancel(databaseId, change.propertyId);
    }

    const replayChanges = async (
      changes: readonly SchemaChange[],
      restoreOnFirstAdd: boolean,
      signal: AbortSignal,
      actionContext: DatabaseHistoryActionContext
    ): Promise<DatabaseHistoryActionStatus> => {
      for (let i = 0; i < changes.length; i += 1) {
        if (actionContext.isTimedOut() || signal.aborted) return 'skipped';
        const step = changes[i];
        const snap = getDb();
        if (!snap) return 'skipped';
        try {
          const nextProps = applySchemaChange(snap.properties, step);
          patch((db) => ({ ...db, properties: nextProps }));
        } catch {
          return 'skipped';
        }
        const restoreCells =
          restoreOnFirstAdd &&
          i === 0 &&
          step.type === 'addProperty' &&
          savedDeletedCells.length > 0
            ? savedDeletedCells
            : undefined;
        const res = await rpc(
          (s) =>
            options.transport.changeSchema(
              {
                change: step,
                databaseId,
                ...(restoreCells ? { restoreCells } : {}),
              },
              s
            ),
          signal
        );
        if (step.type === 'deleteProperty' && res.deletedCells) {
          savedDeletedCells = res.deletedCells;
        }
      }
      return 'applied';
    };

    trackOptimistic(
      enqueue((s) =>
        options.transport.changeSchema({ change, databaseId }, s)
      ).then((res) => {
        if (res.deletedCells) savedDeletedCells = res.deletedCells;
      }),
      recordHistory && inverseChanges.length > 0
        ? {
            keys: schemaChangeHistoryKeys(databaseId, change),
            label: labelForSchemaChange(change),
            ...(change.type === 'moveProperty'
              ? {
                  mergeKey: `db:schema:move:${databaseId}\0${change.propertyId}`,
                }
              : {}),
            redo: (signal, actionContext) =>
              replayChanges([change], false, signal, actionContext),
            undo: (signal, actionContext) =>
              replayChanges(
                inverseChanges,
                change.type === 'deleteProperty',
                signal,
                actionContext
              ),
          }
        : undefined
    );

    return true;
  };

  const viewActionKeys = (viewId: string) => [
    ...viewHistoryKeys(databaseId, viewId),
    viewOrderHistoryKey(databaseId),
  ];

  const recreateView = (
    view: DatabaseView,
    configPatch: ViewConfigPatch,
    signal: AbortSignal
  ) =>
    rpc(
      (s) =>
        options.transport.createView(
          {
            configPatch,
            databaseId,
            groupBy: view.groupBy,
            id: view.id,
            layout: view.layout,
            name: view.name ?? undefined,
          },
          s
        ),
      signal
    );

  const removeViewStep = async (
    viewId: string,
    signal: AbortSignal
  ): Promise<DatabaseHistoryActionStatus | undefined> => {
    const snap = getDb();
    if (!snap || snap.views.length <= 1 || signal.aborted) return 'skipped';
    await replayPatch(
      () => patch((db) => removeDatabaseSnapshotView(db, viewId)),
      (s) => options.transport.deleteView({ databaseId, viewId }, s),
      signal
    );
    return 'applied';
  };

  const addCreatedView = (
    label: string,
    create: () => Promise<{ view: DatabaseView }>
  ) =>
    runOnline(null, async () => {
      const { view } = await create();
      patch((db) => addDatabaseSnapshotView(db, view));
      const savedConfigPatch = viewConfigToPatch(view.config);
      recordDbAction({
        keys: viewActionKeys(view.id),
        label,
        redo: async (signal) => {
          const recreated = await recreateView(view, savedConfigPatch, signal);
          patch((db) => addDatabaseSnapshotView(db, recreated.view));
        },
        undo: (signal) => removeViewStep(view.id, signal),
      });
      return view;
    });

  const recordWrite = (
    after: DatabaseWriteStep['after'],
    added: DatabaseWriteStep['added'] = [],
    reorder?: DatabaseWriteStep['reorder']
  ) => {
    const runSave = () =>
      queue.enqueueInternal(databaseId, () =>
        sendWrite(
          {
            databaseId,
            ...(after.length ? { rows: after } : {}),
            ...(added.length ? { newRows: added } : {}),
            ...(reorder
              ? {
                  reorder: {
                    afterRowId: reorder.afterRowId,
                    rowId: reorder.rowId,
                  },
                }
              : {}),
          },
          AbortSignal.timeout(abortMs),
          false
        )
      );

    if (!hasPlugin(editor, HistoryPlugin)) {
      void runSave().catch((error: unknown) => {
        queue.notifyWriteError(error);
      });
      return;
    }

    const beforeRedo = redoCount(editor);
    let redoCleared = false;

    history.record({
      editor,
      save: () =>
        runSave().catch((error: unknown) => {
          queue.notifyWriteError(error);
          const classified = queue.classifyError(error);
          const clearsRedo =
            classified.kind === 'error' || classified.kind === 'unanswered';
          if (
            clearsRedo &&
            (redoCleared ||
              (beforeRedo > 0 &&
                historySnapshot(editor).redos.length > 0 &&
                !canRedo(editor)))
          ) {
            queue.notifyUser(
              'The page redo was cleared by a change that did not save.'
            );
          }
          throw error;
        }),
      step: {
        added,
        after,
        before: null,
        databaseId,
        target: 'after',
        writeId: createDatabaseKey(),
        ...(reorder ? { reorder } : {}),
      },
    });
    redoCleared = redoCount(editor) < beforeRedo;
  };

  const runDatabaseWrite = (
    rows: DatabaseRowValues[],
    {
      added = [],
      options: schemaOptions = [],
      source,
    }: Parameters<DatabaseEdit['write']>[1] = {},
    reorder?: { afterRowId: string | null; rowId: string }
  ): boolean => {
    const current = getDb();
    if (
      rows.length + added.length === 0 ||
      !current ||
      queue.checkOfflineWithNotice()
    ) {
      return false;
    }
    if (writeTooBig(databaseId, current.rows, rows, added)) {
      queue.notifyUser('Too much to change at once, so nothing changed.');
      return false;
    }

    // Validate all option schema changes against a scratch copy before dispatching any RPC.
    if (schemaOptions.length > 0) {
      let scratch = current.properties;
      try {
        for (const change of schemaOptions) {
          scratch = applySchemaChange(scratch, change);
        }
      } catch (error) {
        if (!(error instanceof DatabaseModelError)) throw error;
        queue.notifyUser(error.message);
        return false;
      }
      if (!schemaOptions.every((change) => applySchemaSingle(change, false))) {
        return false;
      }
    }

    const stepReorder = computeStepReorder(current.rows, added, reorder);
    const now = new Date();
    patch((db) =>
      applySnapshotRowWrite(
        db,
        {
          added,
          reorder: stepReorder
            ? { afterRowId: stepReorder.afterRowId, rowId: stepReorder.rowId }
            : undefined,
          rows,
        },
        now
      )
    );
    options.onRowsPatched?.(databaseId, rows);
    recordWrite(rows, added, stepReorder);

    if (source !== 'autofill' && autoUpdate) {
      const changedRows = [
        ...rows,
        ...added.filter(
          (row) =>
            Boolean(row.title?.trim()) ||
            Object.keys(row.cells ?? {}).length > 0
        ),
      ];
      if (changedRows.length > 0) {
        autoUpdate.scheduleRowEdits(databaseId, changedRows, { source });
      }
    }

    return true;
  };

  const templateTransport = options.transport.templates;
  const templateActions = templateTransport
    ? createDatabaseTemplateActions({
        databaseId,
        enqueue,
        getDb,
        patch,
        recordCreatedRows,
        recordDbAction,
        replayPatch,
        rpc,
        runOnline,
        templateTransport,
      })
    : {};

  return {
    ...templateActions,
    archiveRows: (rowIds) => {
      const uniqueIds = [...new Set(rowIds)];
      if (uniqueIds.length === 0) return Promise.resolve(false);
      return runOnline(false, async () => {
        patch((db) => archiveDatabaseSnapshotRows(db, uniqueIds));
        const result = await enqueue(
          async (signal) => {
            queue.markDrainReload(databaseId, {
              includeTrash: true,
              rowIds: uniqueIds,
            });
            const archived = await options.transport.archiveRows(
              { databaseId, rowIds: uniqueIds },
              signal
            );
            queue.markDrainReload(databaseId, {
              includeTrash: true,
              rowIds: archived.rowIds,
            });
            return archived;
          },
          { includeTrash: true }
        );

        const count = result.rowIds.length;
        if (count > 0) {
          let activeBatchId: string | null | undefined = result.batchId;
          const archiveActionId = recordDbAction({
            keys: rowArchiveHistoryKeys(databaseId, result.rowIds),
            label: count === 1 ? 'Archive row' : `Archive ${count} rows`,
            redo: async (signal) => {
              const rearchived = await replayArchiveRows(result.rowIds, signal);
              if (rearchived === 'blocked' || rearchived === 'skipped') {
                return rearchived;
              }
              activeBatchId = rearchived.batchId;
              return 'applied';
            },
            undo: (signal) =>
              replayRestoreRows(result.rowIds, activeBatchId, signal),
          });

          options.onArchived?.({
            actionId: archiveActionId,
            databaseId,
            rowIds: result.rowIds,
          });
        }

        return true;
      });
    },
    changeSchema: (change) => applySchemaSingle(change, true),
    createView: (input) =>
      addCreatedView('Create view', () =>
        enqueue((s) =>
          options.transport.createView({ databaseId, ...input }, s)
        )
      ),
    deleteView: (viewId) => {
      const current = getDb();
      if (!current || current.views.length <= 1) {
        return Promise.resolve(false);
      }
      return runOnline(false, async () => {
        const deletedIndex = current.views.findIndex((v) => v.id === viewId);
        const deletedView =
          deletedIndex !== -1 ? current.views[deletedIndex] : null;
        const fallbackViewIds = current.views
          .filter((v) => v.id !== viewId)
          .map((v) => v.id);

        patch((db) => removeDatabaseSnapshotView(db, viewId));
        await enqueue((s) =>
          options.transport.deleteView({ databaseId, viewId }, s)
        );
        if (deletedView) {
          const savedConfigPatch = viewConfigToPatch(deletedView.config);
          recordDbAction({
            keys: viewActionKeys(deletedView.id),
            label: 'Delete view',
            redo: (signal) => removeViewStep(deletedView.id, signal),
            undo: async (signal, actionContext) => {
              const { view: created } = await recreateView(
                deletedView,
                savedConfigPatch,
                signal
              );
              patch((db) => addDatabaseSnapshotView(db, created));
              if (actionContext.isTimedOut() || signal.aborted) {
                return 'skipped';
              }
              const liveIds = (getDb()?.views ?? [])
                .map((v) => v.id)
                .filter((id) => id !== created.id);
              const targetOrder =
                liveIds.length > 0 ? [...liveIds] : [...fallbackViewIds];
              targetOrder.splice(
                Math.min(deletedIndex, targetOrder.length),
                0,
                created.id
              );
              patch((db) => reorderDatabaseSnapshotViews(db, targetOrder));
              await rpc(
                (s) =>
                  options.transport.reorderViews(
                    { databaseId, viewIds: targetOrder },
                    s
                  ),
                signal
              );
              return 'applied';
            },
          });
        }
        return true;
      });
    },
    duplicateRows: (rowIds) => {
      const uniqueIds = [...new Set(rowIds)];
      if (uniqueIds.length === 0) return Promise.resolve([]);
      return runOnline([], async () => {
        const result = await enqueue((s) =>
          options.transport.duplicateRows({ databaseId, rowIds: uniqueIds }, s)
        );
        if (result.createdIds.length > 0) {
          recordCreatedRows(
            result.createdIds.length === 1
              ? 'Duplicate row'
              : `Duplicate ${result.createdIds.length} rows`,
            result.createdIds
          );
        }
        return result.createdIds;
      });
    },
    duplicateView: (viewId) =>
      addCreatedView('Duplicate view', () =>
        enqueue((s) =>
          options.transport.duplicateView({ databaseId, viewId }, s)
        )
      ),
    reorderRows: (rowId, afterRowId) => {
      if (queue.checkOfflineWithNotice() || rowId === afterRowId) return;

      const current = getDb();
      const prevIdx = current?.rows.findIndex((r) => r.id === rowId) ?? -1;
      const beforeAfterRowId =
        prevIdx > 0 ? (current?.rows[prevIdx - 1]?.id ?? null) : null;
      const replayReorder = (targetAfter: string | null, signal: AbortSignal) =>
        replayPatch(
          () =>
            patch((db) => reorderDatabaseSnapshotRows(db, rowId, targetAfter)),
          (s) =>
            options.transport.reorderRows(
              { afterRowId: targetAfter, databaseId, rowId },
              s
            ),
          signal
        );

      patch((db) => reorderDatabaseSnapshotRows(db, rowId, afterRowId));
      trackOptimistic(
        enqueue((s) =>
          options.transport.reorderRows({ afterRowId, databaseId, rowId }, s)
        ),
        prevIdx >= 0 && beforeAfterRowId !== afterRowId
          ? {
              keys: [
                rowOrderHistoryKey(databaseId),
                `r:${databaseId}\0${rowId}`,
              ],
              label: 'Reorder row',
              mergeKey: `db:row-order:${databaseId}\0${rowId}`,
              redo: (signal) => replayReorder(afterRowId, signal),
              undo: (signal) => replayReorder(beforeAfterRowId, signal),
            }
          : undefined
      );
    },
    reorderViews: (viewIds) => {
      if (queue.checkOfflineWithNotice()) return;
      const beforeViewIds = getDb()?.views.map((v) => v.id) ?? [];
      const nextViewIds = [...viewIds];
      const replayOrder = (order: string[], signal: AbortSignal) =>
        replayPatch(
          () => patch((db) => reorderDatabaseSnapshotViews(db, order)),
          (s) =>
            options.transport.reorderViews({ databaseId, viewIds: order }, s),
          signal
        );

      patch((db) => reorderDatabaseSnapshotViews(db, nextViewIds));
      trackOptimistic(
        enqueue((s) =>
          options.transport.reorderViews(
            { databaseId, viewIds: nextViewIds },
            s
          )
        ),
        beforeViewIds.length === nextViewIds.length &&
          beforeViewIds.some((id, i) => id !== nextViewIds[i])
          ? {
              keys: [viewOrderHistoryKey(databaseId)],
              label: 'Reorder views',
              mergeKey: `db:view-order:${databaseId}`,
              redo: (signal) => replayOrder(nextViewIds, signal),
              undo: (signal) => replayOrder(beforeViewIds, signal),
            }
          : undefined
      );
    },
    setView: (viewId, viewPatch) => {
      if (queue.checkOfflineWithNotice()) return;
      const current = getDb();
      const target = current?.views.find((view) => view.id === viewId);
      if (!current || !target) return;

      const beforePatch = invertViewPatch(target, viewPatch);
      const replayView = (nextPatch: DatabaseViewPatch, signal: AbortSignal) =>
        replayPatch(
          () =>
            patch((db) => updateDatabaseSnapshotView(db, viewId, nextPatch)),
          (s) =>
            options.transport.updateView(
              { databaseId, viewId, ...nextPatch },
              s
            ),
          signal
        );

      patch((db) => updateDatabaseSnapshotView(db, viewId, viewPatch));
      trackOptimistic(
        enqueue((s) =>
          options.transport.updateView({ databaseId, viewId, ...viewPatch }, s)
        ),
        deepEqual(beforePatch, viewPatch)
          ? undefined
          : {
              keys: viewHistoryKeys(databaseId, viewId),
              label: labelForViewPatch(viewPatch),
              mergeKey: viewPatchMergeKey(databaseId, viewId, viewPatch),
              redo: (signal) => replayView(viewPatch, signal),
              undo: (signal) => replayView(beforePatch, signal),
            }
      );
    },
    write: (rows, additions) => runDatabaseWrite(rows, additions),
    writeAndReorder: (rows, reorder, additions) =>
      runDatabaseWrite(rows, additions, reorder),
  };
}
