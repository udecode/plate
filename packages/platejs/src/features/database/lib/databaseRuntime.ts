import type { Editor } from '../../../core';
import { historyRegister } from '../../../core/queries/editor';
import { CollabHistoryPlugin } from '../../../history';
import { type DatabaseEdit, databaseWriteEffect } from './BaseDatabasePlugin';
import {
  createDatabaseAutoUpdateController,
  type DatabaseAutoUpdateController,
} from './databaseAutoUpdate';
import type { DatabaseAutofillAdapter } from './databaseCalc';
import {
  createDatabaseHistory,
  type DatabaseHistory,
  type DatabaseHistoryError,
  type DatabaseReplayRequest,
  REPLAY_ABORT_MS,
  REPLAY_TIMEOUT_MS,
} from './databaseHistory';
import {
  type CoalescedBatch,
  createDatabaseRuntimeEdit,
  type SendDatabaseWriteResult,
} from './databaseRuntimeActions';
import {
  createDatabaseRuntimeQueue,
  DatabaseAbortTimeoutError,
  EMPTY_AUTO_UPDATING,
} from './databaseRuntimeQueue';
import { applySchemaChange } from './databaseSchema';
import { applySnapshotRowWrite } from './databaseSnapshotMutations';
import type {
  Cell,
  DatabaseLayout,
  DatabaseRowTemplate,
  DatabaseRowValues,
  DatabaseSnapshot,
  DatabaseView,
  SchemaChange,
  ViewConfigPatch,
} from './databaseTypes';
import type { DatabaseViewPatch } from './databaseViewConfig';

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

type CommitSubscriptionEntry = {
  count: number;
  unsubscribe: () => void;
};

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

  const queue = createDatabaseRuntimeQueue({
    isDisposed: () => disposed,
    isOnline,
    notifySubscribers,
    options,
    timeoutMs,
  });

  const sendWrite = async (
    request: DatabaseRuntimeWriteInput & {
      reorder?: { afterRowId: string | null; rowId: string };
    },
    signal: AbortSignal,
    isReplay: boolean
  ): Promise<SendDatabaseWriteResult> => {
    const { reorder, ...input } = request;
    const touchesTrash = Boolean(input.trash?.length || input.restore?.length);
    if (touchesTrash) {
      queue.markDrainReload(input.databaseId, { includeTrash: true });
    }

    let result: DatabaseRuntimeWriteResult;
    try {
      await options.transport.beforeRequest?.(input.databaseId);
      result = await options.transport.write(input, signal);
    } catch (error) {
      if (signal.aborted) {
        queue.armAbortReconcile(input.databaseId, touchesTrash);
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
        if (signal.aborted) {
          queue.armAbortReconcile(input.databaseId, touchesTrash);
          queue.notifyWriteError(new DatabaseAbortTimeoutError(error));
        } else {
          queue.notifyWriteError(error);
        }
        return { ...result, reorderFailed: true };
      }
    }

    return result;
  };

  const history = createDatabaseHistory({
    abortMs,
    apply: (request) => {
      if (disposed || queue.getQueuePending(request.databaseId) > 0) return;

      queue.patchSnapshot(
        request.databaseId,
        (database) =>
          applySnapshotRowWrite(database, {
            reorder: request.reorder,
            restore: request.restore,
            rows: request.rows,
            trash: request.trash,
          }),
        false
      );

      if (request.rows?.length) {
        options.onRowsPatched?.(request.databaseId, request.rows);
      }
    },
    classifyError: queue.classifyError,
    isOnline,
    notify: queue.notifyUser,
    queue: queue.enqueueInternal,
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
          await queue.enqueueInternal(databaseId, async () => {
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
            queue.patchSnapshot(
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
                return applySnapshotRowWrite(
                  { ...database, properties },
                  { rows: fresh.rows },
                  now
                );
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
    const historyPlugin = editor.plugin(CollabHistoryPlugin);
    if (!historyPlugin.installed) return;

    const unregister = historyRegister(editor, databaseWriteEffect, {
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

  const editDeps = {
    abortMs,
    autoUpdate,
    coalescedBatches,
    ensureReplayRegistered,
    history,
    options,
    queue,
    sendWrite,
  };

  return {
    bindEditor,
    createEdit: (databaseId, context) =>
      createDatabaseRuntimeEdit(editDeps, databaseId, context),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      queue.dispose();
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
      queue.getQueuePending(databaseId) > 0 || history.isReplaying(databaseId),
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
