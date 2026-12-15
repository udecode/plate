import type { DatabaseHistoryError } from './databaseHistory';
import type {
  DatabaseRuntimeOptions,
  DatabaseRuntimeReloadOptions,
} from './databaseRuntime';
import { DatabaseModelError, type DatabaseSnapshot } from './databaseTypes';

const UNANSWERED_MESSAGE = 'The save did not answer, so it was not kept.';

export const EMPTY_AUTO_UPDATING: Readonly<Record<string, readonly string[]>> =
  Object.freeze({});

export class DatabaseAbortTimeoutError extends Error {
  constructor(cause?: unknown) {
    super(UNANSWERED_MESSAGE, cause !== undefined ? { cause } : undefined);
    this.name = 'DatabaseAbortTimeoutError';
  }
}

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

const defaultClassifyError = (error: unknown): DatabaseHistoryError =>
  error instanceof DatabaseModelError
    ? { kind: 'blocked', reason: error.message }
    : { kind: 'unanswered' };

export type DatabaseRuntimeQueue = ReturnType<
  typeof createDatabaseRuntimeQueue
>;

export function createDatabaseRuntimeQueue(config: {
  isDisposed: () => boolean;
  isOnline: () => boolean;
  notifySubscribers: () => void;
  options: DatabaseRuntimeOptions;
  timeoutMs: number;
}) {
  const { isDisposed, isOnline, notifySubscribers, options, timeoutMs } =
    config;
  const queues = new Map<string, QueueState>();
  const abortReconciles = new Map<string, AbortReconcileState>();

  const notifyUser = (message: string) => {
    if (isDisposed()) return;
    options.notify?.(message);
  };

  const classifyError = (error: unknown): DatabaseHistoryError => {
    if (error instanceof DatabaseAbortTimeoutError) {
      return { kind: 'unanswered' };
    }
    return (options.classifyError ?? defaultClassifyError)(error);
  };

  const notifyWriteError = (error: unknown) => {
    if (isDisposed()) return;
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
    if (isDisposed()) return;
    try {
      options.reload(databaseId, reloadOptions);
    } catch {
      // Reload failures must never reject settled mutations.
    }
  };

  const armAbortReconcile = (databaseId: string, includeTrash: boolean) => {
    if (isDisposed()) return;
    const existing = abortReconciles.get(databaseId);
    const mergedTrash = Boolean(existing?.includeTrash || includeTrash);
    if (existing) clearTimeout(existing.timer);

    const timer = setTimeout(() => {
      abortReconciles.delete(databaseId);
      if (isDisposed()) return;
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
    if (isDisposed()) return;
    options.patchSnapshot(databaseId, update, { cancelRefetch });
  };

  const dispose = () => {
    for (const { timer } of abortReconciles.values()) clearTimeout(timer);
    abortReconciles.clear();
  };

  return {
    armAbortReconcile,
    checkOfflineWithNotice,
    classifyError,
    dispose,
    enqueueInternal,
    getQueuePending,
    markDrainReload,
    notifyUser,
    notifyWriteError,
    patchSnapshot,
    safeReload,
  };
}
