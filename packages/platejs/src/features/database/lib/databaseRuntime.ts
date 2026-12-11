import { type Editor, HistoryPlugin } from '../../../core';
import {
  type DatabaseEdit,
  type DatabaseWriteStep,
  databaseWriteEffect,
} from './BaseDatabasePlugin';
import {
  createDatabaseAutoUpdateController,
  type DatabaseAutoUpdateController,
} from './databaseAutoUpdate';
import type { DatabaseAutofillAdapter } from './databaseCalc';
import { appendRows, applyRowValues, writeTooBig } from './databaseCells';
import {
  createDatabaseHistory,
  type DatabaseHistory,
  type DatabaseHistoryActionContext,
  type DatabaseHistoryActionStatus,
  type DatabaseHistoryError,
  type DatabaseReplayRequest,
  REPLAY_ABORT_MS,
  REPLAY_TIMEOUT_MS,
  rowArchiveHistoryKeys,
  rowOrderHistoryKey,
  schemaChangeHistoryKeys,
  templateHistoryKey,
  viewHistoryKeys,
  viewOrderHistoryKey,
} from './databaseHistory';
import {
  applySchemaChange,
  invertSchemaChange,
  labelForSchemaChange,
} from './databaseSchema';
import {
  type Cell,
  createDatabaseKey,
  type DatabaseLayout,
  DatabaseModelError,
  type DatabaseRowTemplate,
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

const UNANSWERED_MESSAGE = 'The save did not answer, so it was not kept.';
const EMPTY_AUTO_UPDATING: Readonly<Record<string, readonly string[]>> =
  Object.freeze({});

class DatabaseAbortTimeoutError extends Error {
  constructor(cause?: unknown) {
    super(UNANSWERED_MESSAGE, cause !== undefined ? { cause } : undefined);
    this.name = 'DatabaseAbortTimeoutError';
  }
}

/** Row/cell persistence request passed to `DatabaseRuntimeTransport.write`. */
export type DatabaseRuntimeWriteInput = Omit<
  DatabaseReplayRequest,
  'reorder'
> & {
  newRows?: DatabaseRowValues[];
};

/** Previous cell values returned by `DatabaseRuntimeTransport.write` for undo. */
export type DatabaseRuntimeWriteResult = {
  old: DatabaseRowValues[];
};

/** Receipt returned by `DatabaseRuntimeTransport.changeSchema`. */
export type DatabaseRuntimeSchemaChangeResult = {
  deletedCells?: Array<{ rowId: string; value: Cell }>;
};

/** Receipt returned by `DatabaseRuntimeTransport.archiveRows`. */
export type DatabaseRuntimeArchiveResult = {
  batchId?: string | null;
  rowIds: string[];
};

/** Receipt returned by `DatabaseRuntimeTransport.restoreRows`. */
export type DatabaseRuntimeRestoreResult = {
  rowIds: string[];
};

/** Optional row-template persistence capability for `DatabaseRuntimeTransport`. */
export type DatabaseRuntimeTemplateTransport = {
  create: (
    input: {
      databaseId: string;
      name: string;
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
    },
    signal: AbortSignal
  ) => Promise<{ template: DatabaseRowTemplate }>;
  createRow: (
    input: {
      databaseId: string;
      templateId: string;
      cells?: Record<string, Cell | null>;
      title?: string | null;
    },
    signal: AbortSignal
  ) => Promise<{ rowId: string }>;
  delete: (
    input: { databaseId: string; templateId: string },
    signal: AbortSignal
  ) => Promise<unknown>;
  restore: (
    input: { databaseId: string; isDefault: boolean; templateId: string },
    signal: AbortSignal
  ) => Promise<{ template: DatabaseRowTemplate }>;
  update: (
    input: {
      databaseId: string;
      templateId: string;
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
      name?: string;
    },
    signal: AbortSignal
  ) => Promise<{ template: DatabaseRowTemplate }>;
};

/**
 * Persistence transport for `createDatabaseRuntime`.
 * Every method must reject promptly when `signal` aborts so a stalled request
 * cannot block the per-database FIFO queue.
 */
export type DatabaseRuntimeTransport = {
  archiveRows: (
    input: { databaseId: string; rowIds: string[] },
    signal: AbortSignal
  ) => Promise<DatabaseRuntimeArchiveResult>;
  changeSchema: (
    input: {
      change: SchemaChange;
      databaseId: string;
      restoreCells?: Array<{ rowId: string; value: Cell }>;
    },
    signal: AbortSignal
  ) => Promise<DatabaseRuntimeSchemaChangeResult>;
  createView: (
    input: {
      databaseId: string;
      layout: DatabaseLayout;
      configPatch?: ViewConfigPatch;
      groupBy?: string | null;
      id?: string;
      name?: string | null;
    },
    signal: AbortSignal
  ) => Promise<{ view: DatabaseView }>;
  deleteView: (
    input: { databaseId: string; viewId: string },
    signal: AbortSignal
  ) => Promise<unknown>;
  duplicateRows: (
    input: { databaseId: string; rowIds: string[] },
    signal: AbortSignal
  ) => Promise<{ createdIds: string[] }>;
  duplicateView: (
    input: { databaseId: string; viewId: string },
    signal: AbortSignal
  ) => Promise<{ view: DatabaseView }>;
  reorderRows: (
    input: { afterRowId: string | null; databaseId: string; rowId: string },
    signal: AbortSignal
  ) => Promise<unknown>;
  reorderViews: (
    input: { databaseId: string; viewIds: string[] },
    signal: AbortSignal
  ) => Promise<unknown>;
  restoreRows: (
    input: { batchId?: string; databaseId: string; rowIds: string[] },
    signal: AbortSignal
  ) => Promise<DatabaseRuntimeRestoreResult>;
  updateView: (
    input: DatabaseViewPatch & { databaseId: string; viewId: string },
    signal: AbortSignal
  ) => Promise<unknown>;
  write: (
    input: DatabaseRuntimeWriteInput,
    signal: AbortSignal
  ) => Promise<DatabaseRuntimeWriteResult>;
  beforeRequest?: (databaseId: string) => Promise<void> | void;
  templates?: DatabaseRuntimeTemplateTransport;
};

/** Metadata describing secondary caches affected by a database reload. */
export type DatabaseRuntimeReloadOptions = {
  includeTrash?: boolean;
  rowIds?: readonly string[];
};

/** Structural coordinator contract compatible with `platejs/history`'s `HistoryCoordinator`. */
export type DatabaseRuntimeHistory = {
  record: (action: ReturnType<DatabaseHistory['createAction']>) => string;
  remove: (id: string) => unknown;
};

/** Configuration for `createDatabaseRuntime`. */
export type DatabaseRuntimeOptions = {
  getSnapshot: (databaseId: string) => DatabaseSnapshot | null | undefined;
  patchSnapshot: (
    databaseId: string,
    update: (database: DatabaseSnapshot) => DatabaseSnapshot,
    options?: { cancelRefetch?: boolean }
  ) => void;
  reload: (databaseId: string, options?: DatabaseRuntimeReloadOptions) => void;
  transport: DatabaseRuntimeTransport;
  abortMs?: number;
  autofill?: {
    adapter: DatabaseAutofillAdapter;
    debounceMs?: number;
    getModel?: () => string | undefined;
    maxBurstReruns?: number;
    onError?: (
      error: unknown,
      context: { databaseId: string; propertyId: string }
    ) => void;
    prepareRows?: (
      databaseId: string,
      rowIds: readonly string[]
    ) => Promise<void>;
  };
  classifyError?: (error: unknown) => DatabaseHistoryError;
  history?: DatabaseRuntimeHistory;
  isOnline?: () => boolean;
  notify?: (message: string) => void;
  onArchived?: (event: {
    actionId: string | null;
    databaseId: string;
    rowIds: readonly string[];
  }) => void;
  onRowsPatched?: (
    databaseId: string,
    rows: readonly DatabaseRowValues[]
  ) => void;
  timeoutMs?: number;
};

/** Editor and optional history scope bound to a `DatabaseEdit` instance. */
export type DatabaseRuntimeEditContext = {
  editor: Editor;
  scopeKey?: () => string | undefined;
};

/** Optional row-page auto-update binding for `DatabaseRuntime.bindEditor`. */
export type DatabaseRuntimeBindEditorOptions = {
  databaseId?: string;
  pageId?: string | null;
};

/** Headless per-store controller coordinating database persistence, undo/redo, and auto-update. */
export type DatabaseRuntime = {
  bindEditor: (
    editor: Editor,
    options?: DatabaseRuntimeBindEditorOptions
  ) => () => void;
  createEdit: (
    databaseId: string,
    context: DatabaseRuntimeEditContext
  ) => DatabaseEdit;
  dispose: () => void;
  getAutoUpdating: (
    databaseId: string
  ) => Readonly<Record<string, readonly string[]>>;
  isSaving: (databaseId: string) => boolean;
  schedulePageEdit: (databaseId: string, rowId: string) => void;
  subscribe: (listener: () => void) => () => void;
};

type QueueState = {
  includeTrash: boolean;
  pending: number;
  rowIds: Set<string>;
  tail: Promise<void>;
};

type AbortReconcileState = {
  includeTrash: boolean;
  timer: ReturnType<typeof setTimeout>;
};

type RuntimeActionInput = {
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

type CoalescedBatch = {
  actionId: string;
  inFlight: number;
  lastAcceptedRedo: RuntimeActionInput['redo'] | null;
  succeeded: number;
  tail: Promise<void>;
};

type CommitSubscriptionEntry = {
  count: number;
  unsubscribe: () => void;
};

const defaultClassifyError = (error: unknown): DatabaseHistoryError =>
  error instanceof DatabaseModelError
    ? { kind: 'blocked', reason: error.message }
    : { kind: 'unanswered' };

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

const upsertTemplateInList = (
  existing: readonly DatabaseRowTemplate[] | undefined,
  template: DatabaseRowTemplate
): DatabaseRowTemplate[] => {
  const rest = (existing ?? []).filter((tpl) => tpl.id !== template.id);
  return template.isDefault
    ? [...rest.map((tpl) => ({ ...tpl, isDefault: false })), template]
    : [...rest, template];
};

const redoCount = (editor: Editor) =>
  editor.read
    .history()
    .redos.slice(editor.read.history.pending() === 'redo' ? 1 : 0).length;

/**
 * Create a headless database runtime controller owning per-database FIFO
 * mutation serialization, optimistic snapshot patching, cell and structural
 * undo/redo replay, abort reconciliation, and debounced AI auto-update.
 */
export function createDatabaseRuntime(
  options: DatabaseRuntimeOptions
): DatabaseRuntime {
  const abortMs = options.abortMs ?? REPLAY_ABORT_MS;
  const timeoutMs = options.timeoutMs ?? REPLAY_TIMEOUT_MS;
  const isOnline = options.isOnline ?? (() => true);
  const queues = new Map<string, QueueState>();
  const abortReconciles = new Map<string, AbortReconcileState>();
  const coalescedBatches = new Map<string, CoalescedBatch>();
  const listeners = new Set<() => void>();
  const registeredEditors = new WeakMap<Editor, () => void>();
  const editorUnregisters = new Set<() => void>();
  const commitBindings = new WeakMap<
    Editor,
    Map<string, CommitSubscriptionEntry>
  >();
  const commitCleanups = new Set<() => void>();
  let disposed = false;

  const notifySubscribers = () => {
    if (disposed) return;
    for (const listener of listeners) listener();
  };

  const notifyUser = (message: string) => {
    if (disposed) return;
    options.notify?.(message);
  };

  const classifyError = (error: unknown): DatabaseHistoryError => {
    if (error instanceof DatabaseAbortTimeoutError) {
      return { kind: 'unanswered' };
    }
    return (options.classifyError ?? defaultClassifyError)(error);
  };

  const notifyWriteError = (error: unknown) => {
    if (disposed) return;
    if (error instanceof DatabaseAbortTimeoutError) {
      notifyUser(UNANSWERED_MESSAGE);
      return;
    }
    const classified = classifyError(error);
    const reason =
      classified.kind !== 'unanswered' &&
      classified.kind !== 'error' &&
      'reason' in classified
        ? classified.reason?.trim()
        : '';
    notifyUser(reason || 'Could not save the database.');
  };

  const checkOfflineWithNotice = () => {
    if (isOnline()) return false;
    notifyUser('Change not saved because the browser is offline.');
    return true;
  };

  const getQueuePending = (databaseId: string) =>
    queues.get(databaseId)?.pending ?? 0;

  const markDrainReload = (
    databaseId: string,
    reloadOptions?: DatabaseRuntimeReloadOptions
  ) => {
    const state = queues.get(databaseId);
    if (!state || !reloadOptions) return;
    if (reloadOptions.includeTrash) state.includeTrash = true;
    if (reloadOptions.rowIds) {
      for (const rowId of reloadOptions.rowIds) state.rowIds.add(rowId);
    }
  };

  const safeReload = (
    databaseId: string,
    reloadOptions?: DatabaseRuntimeReloadOptions
  ) => {
    if (disposed) return;
    try {
      options.reload(databaseId, reloadOptions);
    } catch {
      // Reload failures must never reject settled mutations.
    }
  };

  const armAbortReconcile = (databaseId: string, includeTrash: boolean) => {
    if (disposed) return;
    const existing = abortReconciles.get(databaseId);
    const mergedTrash = Boolean(existing?.includeTrash || includeTrash);
    if (existing) clearTimeout(existing.timer);

    const timer = setTimeout(() => {
      abortReconciles.delete(databaseId);
      if (disposed) return;
      if (getQueuePending(databaseId) > 0) {
        if (mergedTrash) markDrainReload(databaseId, { includeTrash: true });
        return;
      }
      safeReload(databaseId, mergedTrash ? { includeTrash: true } : undefined);
    }, timeoutMs);

    abortReconciles.set(databaseId, { includeTrash: mergedTrash, timer });
  };

  const enqueueInternal = <T>(
    databaseId: string,
    task: () => Promise<T>
  ): Promise<T> => {
    let state = queues.get(databaseId);
    if (!state) {
      state = {
        includeTrash: false,
        pending: 0,
        rowIds: new Set(),
        tail: Promise.resolve(),
      };
      queues.set(databaseId, state);
    }

    state.pending += 1;
    notifySubscribers();

    const run = state.tail.then(
      () => task(),
      () => task()
    );
    const settled = run.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ error, ok: false as const })
    );
    const finalize = settled.then((outcome) => {
      state.pending -= 1;

      let shouldReload = false;
      let reloadOpts: DatabaseRuntimeReloadOptions | undefined;

      if (state.pending === 0) {
        shouldReload = true;
        if (state.includeTrash || state.rowIds.size > 0) {
          reloadOpts = {
            ...(state.includeTrash ? { includeTrash: true } : {}),
            ...(state.rowIds.size > 0 ? { rowIds: [...state.rowIds] } : {}),
          };
        }
        queues.delete(databaseId);
      }

      notifySubscribers();
      if (shouldReload) safeReload(databaseId, reloadOpts);

      if (!outcome.ok) throw outcome.error;
      return outcome.value;
    });

    state.tail = finalize.then(
      () => undefined,
      () => undefined
    );

    return finalize;
  };

  const patchSnapshot = (
    databaseId: string,
    update: (database: DatabaseSnapshot) => DatabaseSnapshot,
    cancelRefetch: boolean
  ) => {
    if (disposed) return;
    options.patchSnapshot(databaseId, update, { cancelRefetch });
  };

  const sendWrite = async (
    request: DatabaseRuntimeWriteInput & {
      reorder?: { afterRowId: string | null; rowId: string };
    },
    signal: AbortSignal,
    isReplay: boolean
  ): Promise<DatabaseRuntimeWriteResult> => {
    const { reorder, ...input } = request;
    const touchesTrash = Boolean(input.trash?.length || input.restore?.length);
    if (touchesTrash) markDrainReload(input.databaseId, { includeTrash: true });

    let result: DatabaseRuntimeWriteResult;
    try {
      await options.transport.beforeRequest?.(input.databaseId);
      result = await options.transport.write(input, signal);
    } catch (error) {
      if (signal.aborted) {
        armAbortReconcile(input.databaseId, touchesTrash);
        throw new DatabaseAbortTimeoutError(error);
      }
      throw error;
    }

    if (reorder) {
      try {
        await options.transport.reorderRows(
          {
            afterRowId: reorder.afterRowId,
            databaseId: input.databaseId,
            rowId: reorder.rowId,
          },
          signal
        );
      } catch (error) {
        if (isReplay) throw error;
      }
    }

    return result;
  };

  const history = createDatabaseHistory({
    abortMs,
    apply: (request) => {
      if (disposed || getQueuePending(request.databaseId) > 0) return;

      patchSnapshot(
        request.databaseId,
        (database) => {
          const { properties } = database;
          const trashed = new Set(request.trash?.map((row) => row.rowId));
          const now = new Date();
          const rows = appendRows(
            properties,
            applyRowValues(
              properties,
              database.rows.filter((row) => !trashed.has(row.id)),
              request.rows ?? [],
              now
            ),
            request.restore ?? [],
            now
          );
          const updated = { ...database, rows };

          return request.reorder
            ? reorderDatabaseSnapshotRows(
                updated,
                request.reorder.rowId,
                request.reorder.afterRowId
              )
            : updated;
        },
        false
      );

      if (request.rows?.length) {
        options.onRowsPatched?.(request.databaseId, request.rows);
      }
    },
    classifyError,
    isOnline,
    notify: notifyUser,
    queue: enqueueInternal,
    send: async (request, signal) => {
      await sendWrite(request, signal, true);
    },
    timeoutMs,
  });

  const unsubscribeHistory = history.subscribe(notifySubscribers);

  const autoUpdate: DatabaseAutoUpdateController | null = options.autofill
    ? createDatabaseAutoUpdateController({
        adapter: options.autofill.adapter,
        commit: async (databaseId, rows, additions) => {
          await enqueueInternal(databaseId, async () => {
            const fresh = additions.revalidate
              ? additions.revalidate()
              : { options: additions.options, rows };
            if (!fresh || fresh.rows.length === 0) return;

            await options.transport.beforeRequest?.(databaseId);

            for (const option of fresh.options) {
              await options.transport.changeSchema(
                { change: option, databaseId },
                AbortSignal.timeout(abortMs)
              );
            }

            const now = new Date();
            patchSnapshot(
              databaseId,
              (database) => {
                let { properties } = database;
                for (const option of fresh.options) {
                  try {
                    properties = applySchemaChange(properties, option);
                  } catch {
                    // Option already exists in snapshot.
                  }
                }
                return {
                  ...database,
                  properties,
                  rows: applyRowValues(
                    properties,
                    database.rows,
                    fresh.rows,
                    now
                  ),
                };
              },
              true
            );
            options.onRowsPatched?.(databaseId, fresh.rows);

            await sendWrite(
              { databaseId, rows: fresh.rows },
              AbortSignal.timeout(abortMs),
              false
            );
          });

          return true;
        },
        debounceMs: options.autofill.debounceMs,
        getModel: options.autofill.getModel,
        getSnapshot: (databaseId) => options.getSnapshot(databaseId) ?? null,
        isOnline,
        maxBurstReruns: options.autofill.maxBurstReruns,
        onError: options.autofill.onError,
        prepareRows: options.autofill.prepareRows,
      })
    : null;

  const unsubscribeAutoUpdate = autoUpdate?.subscribe(notifySubscribers);

  const ensureReplayRegistered = (editor: Editor) => {
    if (disposed || registeredEditors.has(editor)) return;
    const historyPlugin = editor.plugin(HistoryPlugin);
    if (!historyPlugin.installed) return;

    const unregister = historyPlugin.api.register(databaseWriteEffect, {
      replay: history.replayWrite,
    });
    registeredEditors.set(editor, unregister);
    editorUnregisters.add(unregister);
  };

  const bindEditor = (
    editor: Editor,
    bindOptions?: DatabaseRuntimeBindEditorOptions
  ): (() => void) => {
    ensureReplayRegistered(editor);

    const databaseId = bindOptions?.databaseId;
    const pageId = bindOptions?.pageId;
    if (!databaseId || !pageId || !autoUpdate) {
      return () => {};
    }

    const key = `${databaseId}\u0000${pageId}`;
    let perEditor = commitBindings.get(editor);
    if (!perEditor) {
      perEditor = new Map();
      commitBindings.set(editor, perEditor);
    }

    let entry = perEditor.get(key);
    if (!entry) {
      const unsubscribe = editor.subscribeCommit((commit) => {
        if (
          disposed ||
          commit.changes.empty ||
          !commit.changed.has('document')
        ) {
          return;
        }
        if (
          commit.tags.includes('collaboration') ||
          commit.tags.includes('collaboration-snapshot') ||
          commit.tags.includes('sync-admit')
        ) {
          return;
        }
        const snapshot = options.getSnapshot(databaseId);
        if (
          !snapshot ||
          snapshot.role === 'reader' ||
          !snapshot.rows.some((row) => row.id === pageId) ||
          !snapshot.properties.some(
            (prop) => prop.type !== 'title' && prop.ai?.autoUpdate
          )
        ) {
          return;
        }
        autoUpdate.schedulePageEdit(databaseId, pageId);
      });
      entry = { count: 0, unsubscribe };
      perEditor.set(key, entry);
      commitCleanups.add(unsubscribe);
    }

    entry.count += 1;
    let released = false;

    return () => {
      if (released) return;
      released = true;
      entry.count -= 1;
      if (entry.count <= 0) {
        entry.unsubscribe();
        commitCleanups.delete(entry.unsubscribe);
        perEditor.delete(key);
      }
    };
  };

  const createEdit = (
    databaseId: string,
    context: DatabaseRuntimeEditContext
  ): DatabaseEdit => {
    const { editor } = context;
    ensureReplayRegistered(editor);

    const getDb = () => options.getSnapshot(databaseId);
    const patch = (update: (database: DatabaseSnapshot) => DatabaseSnapshot) =>
      patchSnapshot(databaseId, update, true);
    const rpc = async <T>(
      fn: (signal: AbortSignal) => Promise<T>,
      signal?: AbortSignal
    ): Promise<T> => {
      await options.transport.beforeRequest?.(databaseId);
      return fn(signal ?? AbortSignal.timeout(abortMs));
    };
    const enqueue = <T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> =>
      enqueueInternal(databaseId, () => rpc(fn)).catch((error: unknown) => {
        notifyWriteError(error);
        throw error;
      });
    const runOnline = async <T>(
      fallback: T,
      fn: () => Promise<T>
    ): Promise<T> => {
      if (checkOfflineWithNotice()) return fallback;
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

    const trackOptimistic = (
      run: Promise<unknown>,
      action?: Omit<RuntimeActionInput, 'forward'>
    ) => {
      if (!action || !options.history) {
        void run.catch(() => {});
        return;
      }

      const { mergeKey } = action;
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
      } else {
        batch = {
          actionId: recordedId,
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
        signal
      );
      markDrainReload(databaseId, {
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
        signal
      );
      if (restored.rowIds.length === 0) return 'skipped';
      markDrainReload(databaseId, {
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

    const applySchemaSingle = (
      change: SchemaChange,
      recordHistory: boolean
    ) => {
      if (checkOfflineWithNotice()) return false;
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
        notifyUser(error.message);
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
            const recreated = await recreateView(
              view,
              savedConfigPatch,
              signal
            );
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
        enqueueInternal(databaseId, () =>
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

      if (!editor.plugin(HistoryPlugin).installed) {
        void runSave().catch((error: unknown) => {
          notifyWriteError(error);
        });
        return;
      }

      const beforeRedo = redoCount(editor);
      let redoCleared = false;

      history.record({
        editor,
        save: () =>
          runSave().catch((error: unknown) => {
            notifyWriteError(error);
            const classified = classifyError(error);
            const clearsRedo =
              classified.kind === 'error' || classified.kind === 'unanswered';
            if (
              clearsRedo &&
              (redoCleared ||
                (beforeRedo > 0 &&
                  editor.read.history().redos.length > 0 &&
                  !editor.read.history.hasRedo()))
            ) {
              notifyUser(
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
        checkOfflineWithNotice()
      ) {
        return false;
      }
      if (writeTooBig(databaseId, current.rows, rows, added)) {
        notifyUser('Too much to change at once, so nothing changed.');
        return false;
      }
      if (!schemaOptions.every((change) => applySchemaSingle(change, false))) {
        return false;
      }

      const prevIdx = reorder
        ? current.rows.findIndex((r) => r.id === reorder.rowId)
        : -1;
      const beforeAfterRowId =
        prevIdx > 0 ? (current.rows[prevIdx - 1]?.id ?? null) : null;
      const stepReorder =
        reorder &&
        prevIdx >= 0 &&
        reorder.rowId !== reorder.afterRowId &&
        beforeAfterRowId !== reorder.afterRowId
          ? {
              afterRowId: reorder.afterRowId,
              beforeAfterRowId,
              rowId: reorder.rowId,
            }
          : undefined;

      const now = new Date();
      patch((db) => {
        const updated = {
          ...db,
          rows: appendRows(
            db.properties,
            applyRowValues(db.properties, db.rows, rows, now),
            added,
            now
          ),
        };
        return stepReorder
          ? reorderDatabaseSnapshotRows(
              updated,
              stepReorder.rowId,
              stepReorder.afterRowId
            )
          : updated;
      });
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
    const templateActions: Pick<
      DatabaseEdit,
      | 'createRowFromTemplate'
      | 'createTemplate'
      | 'deleteTemplate'
      | 'updateTemplate'
    > = templateTransport
      ? (() => {
          const upsertTemplate = (template: DatabaseRowTemplate) => {
            patch((db) => ({
              ...db,
              templates: upsertTemplateInList(db.templates, template),
            }));
          };

          const dropTemplate = (templateId: string) => {
            patch((db) => ({
              ...db,
              templates: (db.templates ?? []).filter(
                (tpl) => tpl.id !== templateId
              ),
            }));
          };

          const runTemplateRpc = async (
            fn: (
              signal: AbortSignal
            ) => Promise<{ template: DatabaseRowTemplate }>,
            signal?: AbortSignal
          ) => {
            const { template } = await (signal ? rpc(fn, signal) : enqueue(fn));
            upsertTemplate(template);
            return template;
          };

          const removeTemplateReplay = (
            templateId: string,
            signal: AbortSignal
          ) =>
            replayPatch(
              () => dropTemplate(templateId),
              (s) => templateTransport.delete({ databaseId, templateId }, s),
              signal
            );

          const restoreDefaultTemplate = async (
            templateId: string | null,
            signal: AbortSignal,
            actionContext: DatabaseHistoryActionContext
          ) => {
            if (
              !templateId ||
              actionContext.isTimedOut() ||
              signal.aborted ||
              !(getDb()?.templates ?? []).some((tpl) => tpl.id === templateId)
            ) {
              return null;
            }
            return runTemplateRpc(
              (s) =>
                templateTransport.update(
                  { databaseId, isDefault: true, templateId },
                  s
                ),
              signal
            );
          };

          return {
            createRowFromTemplate: (templateId, overrides) =>
              runOnline(null, async () => {
                const { rowId } = await enqueue((s) =>
                  templateTransport.createRow(
                    { databaseId, templateId, ...overrides },
                    s
                  )
                );
                recordCreatedRows('Create row from template', [rowId]);
                return rowId;
              }),
            createTemplate: (input) =>
              runOnline(null, async () => {
                const previousDefaultId =
                  (getDb()?.templates ?? []).find((tpl) => tpl.isDefault)?.id ??
                  null;
                const template = await runTemplateRpc((s) =>
                  templateTransport.create({ databaseId, ...input }, s)
                );
                const templateId = template.id;
                recordDbAction({
                  keys: [templateHistoryKey(databaseId, templateId)],
                  label: 'Create template',
                  redo: async (signal) => {
                    await runTemplateRpc(
                      (s) =>
                        templateTransport.restore(
                          {
                            databaseId,
                            isDefault: template.isDefault === true,
                            templateId,
                          },
                          s
                        ),
                      signal
                    );
                  },
                  undo: async (signal, actionContext) => {
                    await removeTemplateReplay(templateId, signal);
                    if (template.isDefault) {
                      await restoreDefaultTemplate(
                        previousDefaultId,
                        signal,
                        actionContext
                      );
                    }
                  },
                });
                return template;
              }),
            deleteTemplate: (templateId) =>
              runOnline(false, async () => {
                const deleted =
                  (getDb()?.templates ?? []).find(
                    (tpl) => tpl.id === templateId
                  ) ?? null;
                dropTemplate(templateId);
                await enqueue((s) =>
                  templateTransport.delete({ databaseId, templateId }, s)
                );
                if (deleted) {
                  recordDbAction({
                    keys: [templateHistoryKey(databaseId, templateId)],
                    label: 'Delete template',
                    redo: (signal) => removeTemplateReplay(templateId, signal),
                    undo: async (signal) => {
                      await runTemplateRpc(
                        (s) =>
                          templateTransport.restore(
                            {
                              databaseId,
                              isDefault: deleted.isDefault === true,
                              templateId,
                            },
                            s
                          ),
                        signal
                      );
                    },
                  });
                }
                return true;
              }),
            updateTemplate: (templateId, templatePatch) =>
              runOnline(null, async () => {
                const existing = getDb()?.templates ?? [];
                const before =
                  existing.find((tpl) => tpl.id === templateId) ?? null;
                const previousDefaultId =
                  templatePatch.isDefault === true
                    ? (existing.find(
                        (tpl) => tpl.isDefault && tpl.id !== templateId
                      )?.id ?? null)
                    : null;
                const template = await runTemplateRpc((s) =>
                  templateTransport.update(
                    { databaseId, templateId, ...templatePatch },
                    s
                  )
                );
                if (before) {
                  const undoPatch = {
                    ...(templatePatch.cells !== undefined
                      ? {
                          cells: Object.fromEntries(
                            Object.keys(templatePatch.cells).map((cellKey) => [
                              cellKey,
                              before.cells[cellKey] ?? null,
                            ])
                          ),
                        }
                      : {}),
                    ...(templatePatch.icon !== undefined
                      ? { icon: before.icon }
                      : {}),
                    ...(templatePatch.isDefault !== undefined
                      ? { isDefault: before.isDefault === true }
                      : {}),
                    ...(templatePatch.name !== undefined
                      ? { name: before.name }
                      : {}),
                  };
                  const onlyDefault =
                    templatePatch.isDefault !== undefined &&
                    templatePatch.cells === undefined &&
                    templatePatch.icon === undefined &&
                    templatePatch.name === undefined;

                  recordDbAction({
                    keys: [templateHistoryKey(databaseId, templateId)],
                    label: onlyDefault
                      ? templatePatch.isDefault
                        ? 'Set default template'
                        : 'Unset default template'
                      : 'Update template',
                    redo: async (signal) => {
                      await runTemplateRpc(
                        (s) =>
                          templateTransport.update(
                            { databaseId, templateId, ...templatePatch },
                            s
                          ),
                        signal
                      );
                    },
                    undo: async (signal, actionContext) => {
                      await runTemplateRpc(
                        (s) =>
                          templateTransport.update(
                            { databaseId, templateId, ...undoPatch },
                            s
                          ),
                        signal
                      );
                      await restoreDefaultTemplate(
                        previousDefaultId,
                        signal,
                        actionContext
                      );
                    },
                  });
                }
                return template;
              }),
          };
        })()
      : {};

    return {
      ...templateActions,
      archiveRows: (rowIds) => {
        const uniqueIds = [...new Set(rowIds)];
        if (uniqueIds.length === 0) return Promise.resolve(false);
        return runOnline(false, async () => {
          patch((db) => archiveDatabaseSnapshotRows(db, uniqueIds));
          const result = await enqueue(async (signal) => {
            markDrainReload(databaseId, {
              includeTrash: true,
              rowIds: uniqueIds,
            });
            const archived = await options.transport.archiveRows(
              { databaseId, rowIds: uniqueIds },
              signal
            );
            markDrainReload(databaseId, {
              includeTrash: true,
              rowIds: archived.rowIds,
            });
            return archived;
          });

          const count = result.rowIds.length;
          if (count > 0) {
            let activeBatchId: string | null | undefined = result.batchId;
            const archiveActionId = recordDbAction({
              keys: rowArchiveHistoryKeys(databaseId, result.rowIds),
              label: count === 1 ? 'Archive row' : `Archive ${count} rows`,
              redo: async (signal) => {
                const rearchived = await replayArchiveRows(
                  result.rowIds,
                  signal
                );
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
          const remainingViewIds = current.views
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
                if (actionContext.isTimedOut() || signal.aborted) {
                  return 'skipped';
                }
                const targetOrder = [...remainingViewIds];
                targetOrder.splice(
                  Math.min(deletedIndex, targetOrder.length),
                  0,
                  created.id
                );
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
            options.transport.duplicateRows(
              { databaseId, rowIds: uniqueIds },
              s
            )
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
        if (checkOfflineWithNotice() || rowId === afterRowId) return;

        const current = getDb();
        const prevIdx = current?.rows.findIndex((r) => r.id === rowId) ?? -1;
        const beforeAfterRowId =
          prevIdx > 0 ? (current?.rows[prevIdx - 1]?.id ?? null) : null;
        const replayReorder = (
          targetAfter: string | null,
          signal: AbortSignal
        ) =>
          replayPatch(
            () =>
              patch((db) =>
                reorderDatabaseSnapshotRows(db, rowId, targetAfter)
              ),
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
        if (checkOfflineWithNotice()) return;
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
        if (checkOfflineWithNotice()) return;
        const current = getDb();
        const target = current?.views.find((view) => view.id === viewId);
        if (!current || !target) return;

        const beforePatch = invertViewPatch(target, viewPatch);
        const replayView = (
          nextPatch: DatabaseViewPatch,
          signal: AbortSignal
        ) =>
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
            options.transport.updateView(
              { databaseId, viewId, ...viewPatch },
              s
            )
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
  };

  return {
    bindEditor,
    createEdit,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const { timer } of abortReconciles.values()) clearTimeout(timer);
      abortReconciles.clear();
      coalescedBatches.clear();
      for (const unregister of editorUnregisters) unregister();
      editorUnregisters.clear();
      for (const unsubscribe of commitCleanups) unsubscribe();
      commitCleanups.clear();
      unsubscribeHistory();
      unsubscribeAutoUpdate?.();
      autoUpdate?.dispose();
      listeners.clear();
    },
    getAutoUpdating: (databaseId) =>
      autoUpdate?.getRunning(databaseId) ?? EMPTY_AUTO_UPDATING,
    isSaving: (databaseId) =>
      getQueuePending(databaseId) > 0 || history.isReplaying(databaseId),
    schedulePageEdit: (databaseId, rowId) => {
      if (disposed) return;
      autoUpdate?.schedulePageEdit(databaseId, rowId);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
