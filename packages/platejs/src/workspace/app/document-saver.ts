import { createLocalWriteQueue } from '../local-store';

/** Page save handle interface compatible with workspace settle gates and save indicators. */
export type WorkspacePageSaveHandle = Readonly<{
  flush: () => void;
  isSaving: () => boolean;
  subscribe: (listener: () => void) => () => void;
}>;

/** Options configuring `createLocalDocumentSaver`. */
export type LocalDocumentSaverOptions<TSnapshot, TResult> = Readonly<{
  debounceMs?: number;
  onAfterSave?: (result: TResult, snapshot: TSnapshot) => void;
  onError?: (error: unknown) => void;
  readSnapshot: () => TSnapshot | null;
  save: (snapshot: TSnapshot) => Promise<TResult | null | undefined>;
}>;

/** Serialized debounced local/guest document content saver. */
export type LocalDocumentSaver<
  TSnapshot = unknown,
  TResult = unknown,
> = Readonly<{
  dispose: () => void;
  flush: () => void;
  handle: WorkspacePageSaveHandle;
  isSaving: () => boolean;
  persistNow: () => Promise<void>;
  schedule: () => void;
  subscribe: (listener: () => void) => () => void;
  updateCallbacks: (
    callbacks: Pick<
      LocalDocumentSaverOptions<TSnapshot, TResult>,
      'onAfterSave' | 'onError' | 'readSnapshot' | 'save'
    >
  ) => void;
  whenSettled: () => Promise<void>;
}>;

/**
 * Creates a debounced, serialized local/guest document content saver backed by
 * `createLocalWriteQueue`, safely absorbing background rejections and always
 * notifying listeners on save-state transitions.
 */
export const createLocalDocumentSaver = <TSnapshot, TResult>({
  debounceMs = 350,
  onAfterSave,
  onError,
  readSnapshot,
  save,
}: LocalDocumentSaverOptions<TSnapshot, TResult>): LocalDocumentSaver<
  TSnapshot,
  TResult
> => {
  let callbacks: Pick<
    LocalDocumentSaverOptions<TSnapshot, TResult>,
    'onAfterSave' | 'onError' | 'readSnapshot' | 'save'
  > = { onAfterSave, onError, readSnapshot, save };
  const queue = createLocalWriteQueue();
  const listeners = new Set<() => void>();
  let lastQueued: Promise<void> = Promise.resolve();
  let pendingSaves = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const isSaving = () => timer !== null || pendingSaves > 0;

  const persistNow = (): Promise<void> => {
    let snapshot: TSnapshot | null;
    try {
      snapshot = callbacks.readSnapshot();
    } catch (error) {
      notify();
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }
    if (snapshot === null) {
      notify();
      return Promise.resolve();
    }

    pendingSaves += 1;
    notify();

    const captured = snapshot;
    const next = queue
      .enqueue(async () => {
        const result = await callbacks.save(captured);
        if (result != null) {
          callbacks.onAfterSave?.(result, captured);
        }
      })
      .finally(() => {
        pendingSaves = Math.max(0, pendingSaves - 1);
        notify();
      });

    lastQueued = next.catch(() => {});

    return next;
  };

  const persistBackground = () => {
    void persistNow().catch((error: unknown) => {
      callbacks.onError?.(error);
    });
  };

  const schedule = () => {
    const hadTimer = timer !== null;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      persistBackground();
    }, debounceMs);
    if (!hadTimer) notify();
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
      persistBackground();
    }
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const whenSettled = async () => {
    flush();
    await lastQueued;
  };

  return {
    dispose: flush,
    flush,
    handle: {
      flush,
      isSaving,
      subscribe,
    },
    isSaving,
    persistNow,
    schedule,
    subscribe,
    updateCallbacks: (nextCallbacks) => {
      callbacks = nextCallbacks;
    },
    whenSettled,
  };
};
