import { cloneValue } from './value-utils.internal';

/** Hierarchical tuple key identifying one stored entry in a `LocalWorkspaceStorageAdapter`. */
export type LocalWorkspaceStorageKey = readonly string[];

/**
 * Minimal async binary storage contract compatible with `platejs/sync`
 * (`StorageAdapter`, IndexedDB, OPFS, SQLite, memory) and custom backends.
 */
export type LocalWorkspaceStorageAdapter = Readonly<{
  load: (key: LocalWorkspaceStorageKey) => Promise<Uint8Array | null>;
  remove: (key: LocalWorkspaceStorageKey) => Promise<void>;
  save: (key: LocalWorkspaceStorageKey, data: Uint8Array) => Promise<void>;
}>;

/** Options configuring `createLocalWriteQueue`. */
export type LocalWriteQueueOptions = Readonly<{
  /**
   * Optional Web Locks API name used to coordinate exclusive access across
   * browser tabs when `navigator.locks.request` is available.
   */
  lockName?: string;
}>;

/** Transport-agnostic serialized async write queue with optional cross-tab Web Locks. */
export type LocalWriteQueue = Readonly<{
  /** Executes `fn` after all previously queued tasks settle (and under `lockName` when configured). */
  enqueue: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Resets the in-process promise chain (for test or storage adapter resets). */
  reset: () => void;
  /** Executes `fn` under the cross-tab Web Lock (if configured and available) without entering the write queue. */
  withLock: <T>(fn: () => Promise<T>) => Promise<T>;
}>;

/** Keyed per-document serialized FIFO async write queue that never leaks rejections. */
export type KeyedWriteQueue = Readonly<{
  /** Drops idle tracking entries (does not cancel already-running tasks). */
  clear: () => void;
  /** Runs `task` after all prior tasks for `key` settle, continuing on rejection. */
  enqueue: <T>(key: string, task: () => Promise<T>) => Promise<T>;
  /** Returns `true` while at least one task for `key` is queued or in flight. */
  hasPending: (key: string) => boolean;
}>;

/** Options configuring `createLocalWorkspaceStore`. */
export type LocalWorkspaceStoreOptions<
  TState,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
> = Readonly<{
  /** Lazily creates the default storage adapter (for example IndexedDB in browsers, memory in SSR). */
  createDefaultAdapter: () => TAdapter;
  /** Produces a fresh initial state snapshot when storage is empty or reset. */
  createInitialState: () => TState;
  /** Runtime guard validating decoded JSON before returning persisted state. */
  isState: (value: unknown) => value is TState;
  /** Storage key where the JSON-encoded state snapshot is persisted. */
  key: LocalWorkspaceStorageKey;
  /** Optional Web Locks API name for cross-tab serialization. */
  lockName?: string;
  /**
   * Reconciles unpersisted in-memory edits (when storage previously failed to
   * write) with freshly read persisted state against the last known persisted base.
   * Defaults to returning a clone of `unpersisted`.
   */
  mergeUnpersisted?: (
    stored: TState | null,
    unpersisted: TState,
    base: TState | null
  ) => TState;
}>;

/** Resilient local-first snapshot store with serialized writes and in-memory persistence fallback. */
export type LocalWorkspaceStore<
  TState,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
> = Readonly<{
  /** Removes stored state and clears all in-memory caches. */
  clear: () => Promise<void>;
  /** Returns the active storage adapter, lazily creating the default on first access. */
  getAdapter: () => TAdapter;
  /** Loads cached or stored state, seeding and persisting initial state when storage is empty. */
  load: () => Promise<TState>;
  /** Runs a serialized read-modify-write transaction with in-memory fallback on persistence errors. */
  mutate: <TResult>(
    mutator: (state: TState) => Promise<TResult> | TResult
  ) => Promise<TResult>;
  /**
   * Runs a serialized read-modify-write transaction and reports whether the
   * updated snapshot actually persisted to the backing storage adapter.
   */
  mutateWithStatus: <TResult>(
    mutator: (state: TState) => Promise<TResult> | TResult
  ) => Promise<Readonly<{ persisted: boolean; result: TResult }>>;
  /** Reads persisted state (reconciled with any unpersisted cache) without seeding when empty. */
  peek: () => Promise<TState | null>;
  /**
   * Prunes stored state in place; removes the storage key and clears caches
   * when `mutator` returns `<= 0`.
   */
  prune: (mutator: (state: TState) => number) => Promise<number>;
  /** Clears stored state and writes a freshly seeded initial state. */
  reset: () => Promise<TState>;
  /** Replaces or clears the active storage adapter and resets cached state and queue state. */
  setAdapter: (adapter: TAdapter | null) => void;
}>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Creates a transport-agnostic serialized async write queue with optional
 * cross-tab Web Locks (`navigator.locks`) coordination.
 */
export const createLocalWriteQueue = (
  options?: LocalWriteQueueOptions
): LocalWriteQueue => {
  const lockName = options?.lockName;
  let chain: Promise<unknown> = Promise.resolve();

  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    if (
      lockName &&
      typeof navigator !== 'undefined' &&
      typeof navigator.locks?.request === 'function'
    ) {
      return navigator.locks.request(lockName, () => fn());
    }
    return fn();
  };

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(() => withLock(fn));
    chain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const reset = (): void => {
    chain = Promise.resolve();
  };

  return { enqueue, reset, withLock };
};

/**
 * Serializes writes per key and releases each idle queue on settlement.
 * A rejection reaches the caller without blocking subsequent writes.
 */
export const createKeyedWriteQueue = (): KeyedWriteQueue => {
  const tails = new Map<string, Promise<unknown>>();

  const enqueue = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const previous = tails.get(key) ?? Promise.resolve();
    const run = previous.then(() => task());
    const settle = () => {
      if (tails.get(key) === tail) tails.delete(key);
    };
    const tail = run.then(settle, settle);
    tails.set(key, tail);
    return run;
  };

  return {
    clear: () => {
      // Settled tails are evicted immediately. Only active writes remain.
    },
    enqueue,
    hasPending: (key) => tails.has(key),
  };
};

/**
 * Creates a transport-agnostic local-first workspace snapshot store with
 * serialized writes, optional cross-tab locking, and resilient in-memory
 * fallback + 3-way reconciliation when persistence fails or lags.
 */
export const createLocalWorkspaceStore = <
  TState,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
>(
  options: LocalWorkspaceStoreOptions<TState, TAdapter>
): LocalWorkspaceStore<TState, TAdapter> => {
  const {
    createDefaultAdapter,
    createInitialState,
    isState,
    key,
    lockName,
    mergeUnpersisted,
  } = options;
  const queue = createLocalWriteQueue(lockName ? { lockName } : undefined);

  let activeAdapter: TAdapter | null = null;
  let cachedState: TState | null = null;
  let hasUnpersistedCache = false;
  let lastPersistedBase: TState | null = null;
  let epoch = 0;

  const getAdapter = (): TAdapter => {
    activeAdapter ??= createDefaultAdapter();
    return activeAdapter;
  };

  const setAdapter = (adapter: TAdapter | null): void => {
    epoch += 1;
    activeAdapter = adapter;
    cachedState = null;
    hasUnpersistedCache = false;
    lastPersistedBase = null;
    queue.reset();
  };

  const readStoredState = async (adapter: TAdapter): Promise<TState | null> => {
    const raw = await adapter.load(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(textDecoder.decode(raw));
    if (!isState(parsed)) throw new Error('Invalid stored workspace state.');
    return parsed;
  };

  const persistState = async (
    adapter: TAdapter,
    state: TState
  ): Promise<boolean> => {
    try {
      await adapter.save(key, textEncoder.encode(JSON.stringify(state)));
      return true;
    } catch {
      return false;
    }
  };

  const reconcile = (
    stored: TState | null,
    unpersisted: TState,
    base: TState | null
  ): TState =>
    mergeUnpersisted
      ? mergeUnpersisted(stored, unpersisted, base)
      : cloneValue(unpersisted);

  const resetCache = (): void => {
    cachedState = null;
    hasUnpersistedCache = false;
    lastPersistedBase = null;
  };

  const peek = (): Promise<TState | null> =>
    queue.withLock(async () => {
      const stored = await readStoredState(getAdapter());
      if (hasUnpersistedCache && cachedState !== null) {
        return reconcile(stored, cachedState, lastPersistedBase);
      }
      return stored !== null ? cloneValue(stored) : null;
    });

  const prune = (mutator: (state: TState) => number): Promise<number> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      const stored = await readStoredState(adapter);
      const fresh =
        hasUnpersistedCache && cachedState !== null
          ? reconcile(stored, cachedState, lastPersistedBase)
          : stored;
      if (fresh === null) {
        if (epoch === runEpoch) resetCache();
        return 0;
      }

      const remaining = mutator(fresh);
      if (remaining <= 0) {
        try {
          await adapter.remove(key);
        } catch {
          // Ignore storage removal errors in restricted environments.
        }
        if (epoch === runEpoch) resetCache();
        return 0;
      }

      if (epoch === runEpoch) cachedState = fresh;
      const saved = await persistState(adapter, fresh);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(fresh);
      }
      return remaining;
    });

  const clear = (): Promise<void> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      try {
        await getAdapter().remove(key);
      } catch {
        // Ignore storage removal errors in restricted environments.
      }
      if (epoch === runEpoch) resetCache();
    });

  const load = async (): Promise<TState> => {
    if (cachedState !== null) {
      return cloneValue(cachedState);
    }

    const runEpoch = epoch;
    const adapter = getAdapter();
    const stored = await readStoredState(adapter);
    if (stored !== null) {
      if (epoch === runEpoch) {
        cachedState = stored;
        lastPersistedBase = cloneValue(stored);
      }
      return cloneValue(stored);
    }

    return queue.enqueue(async () => {
      const queuedEpoch = epoch;
      if (hasUnpersistedCache && cachedState !== null) {
        return cloneValue(cachedState);
      }
      const latestAdapter = getAdapter();
      const latest = await readStoredState(latestAdapter);
      if (latest !== null) {
        if (epoch === queuedEpoch) {
          cachedState = latest;
          lastPersistedBase = cloneValue(latest);
        }
        return cloneValue(latest);
      }

      const seeded = createInitialState();
      if (epoch === queuedEpoch) cachedState = seeded;
      const saved = await persistState(latestAdapter, seeded);
      if (epoch === queuedEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(seeded);
      }
      return cloneValue(seeded);
    });
  };

  const mutateWithStatus = <TResult>(
    mutator: (state: TState) => Promise<TResult> | TResult
  ): Promise<Readonly<{ persisted: boolean; result: TResult }>> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      const stored = await readStoredState(adapter);
      if (epoch === runEpoch && !hasUnpersistedCache && stored !== null) {
        lastPersistedBase = cloneValue(stored);
      }
      const fresh =
        hasUnpersistedCache && cachedState !== null
          ? reconcile(stored, cachedState, lastPersistedBase)
          : (stored ?? createInitialState());
      const result = await mutator(fresh);
      if (epoch === runEpoch) cachedState = fresh;
      const saved = await persistState(adapter, fresh);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(fresh);
      }
      return { persisted: saved, result };
    });

  const mutate = <TResult>(
    mutator: (state: TState) => Promise<TResult> | TResult
  ): Promise<TResult> =>
    mutateWithStatus(mutator).then((entry) => entry.result);

  const reset = (): Promise<TState> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      try {
        await adapter.remove(key);
      } catch {
        // Ignore storage removal errors in restricted environments.
      }
      const seeded = createInitialState();
      if (epoch === runEpoch) cachedState = seeded;
      const saved = await persistState(adapter, seeded);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        lastPersistedBase = saved ? cloneValue(seeded) : null;
      }
      return cloneValue(seeded);
    });

  return {
    clear,
    getAdapter,
    load,
    mutate,
    mutateWithStatus,
    peek,
    prune,
    reset,
    setAdapter,
  };
};
