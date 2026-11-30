import type { SyncLocks, SyncRelease } from './claim';
import {
  applyWrite,
  type OutboxRecord,
  type OutboxStore,
  type OutboxWrite,
} from './outbox';

const DB_NAME = 'editor-sync-outbox-v1';
const DB_VERSION = 1;
const STORE_NAME = 'outboxes';
const ROOM_INDEX = 'by-room';

/**
 * In-memory outbox store used in Node/Bun/headless environments and as a
 * private-mode fallback when IndexedDB is unavailable or throws.
 */
export const createMemoryOutboxStore = (): OutboxStore => {
  const records = new Map<string, OutboxRecord>();

  return {
    list: (room) =>
      Promise.resolve(
        [...records.values()]
          .filter((record) => record.head.room === room)
          .map((record) => structuredClone(record))
      ),
    load: (writer) => {
      const record = records.get(writer);

      return Promise.resolve(record ? structuredClone(record) : null);
    },
    prune: (writer) => {
      records.delete(writer);

      return Promise.resolve();
    },
    write: (writer, write) => {
      const cloned = structuredClone(write);
      const next = applyWrite(records.get(writer) ?? null, cloned);

      records.set(writer, next);
      for (const also of cloned.also ?? []) {
        if (also.prune) {
          records.delete(also.writer);
        } else {
          const existing = records.get(also.writer);

          if (existing) {
            records.set(also.writer, applyWrite(existing, { drop: also.drop }));
          }
        }
      }

      return Promise.resolve();
    },
  };
};

/**
 * In-process lock manager matching `SyncLocks` semantics (FIFO wait with
 * `AbortSignal` and non-blocking `holdIfFree`), used outside browsers or when
 * `navigator.locks` is unavailable.
 */
export const createMemoryLocks = (): SyncLocks => {
  const held = new Set<string>();
  const waiting = new Map<string, Array<(release: SyncRelease) => void>>();

  const releaseOf = (name: string): SyncRelease => {
    let released = false;

    return () => {
      if (released) return;
      released = true;

      const queue = waiting.get(name);
      const next = queue?.shift();

      if (next) {
        next(releaseOf(name));
      } else {
        waiting.delete(name);
        held.delete(name);
      }
    };
  };

  return {
    hold: (name, signal) =>
      new Promise((resolve) => {
        if (signal.aborted) {
          resolve(null);

          return;
        }
        if (!held.has(name)) {
          held.add(name);
          resolve(releaseOf(name));

          return;
        }

        const queue = waiting.get(name) ?? [];
        const grant = (release: SyncRelease) => {
          signal.removeEventListener('abort', giveUp);
          resolve(release);
        };
        const giveUp = () => {
          const index = queue.indexOf(grant);

          if (index !== -1) queue.splice(index, 1);
          if (queue.length === 0) waiting.delete(name);
          resolve(null);
        };

        waiting.set(name, queue);
        queue.push(grant);
        signal.addEventListener('abort', giveUp, { once: true });
      }),
    holdIfFree: (name) => {
      if (held.has(name)) return Promise.resolve(null);
      held.add(name);

      return Promise.resolve(releaseOf(name));
    },
  };
};

type BrowserLockManager = Readonly<{
  request: (
    name: string,
    options: Readonly<{ ifAvailable?: boolean; signal?: AbortSignal }>,
    callback: (lock: object | null) => Promise<void>
  ) => Promise<unknown>;
}>;

const getWebLockManager = (): BrowserLockManager | null => {
  if (typeof navigator === 'undefined') return null;

  const { locks } = navigator as unknown as { locks?: BrowserLockManager };

  return locks && typeof locks.request === 'function' ? locks : null;
};

/**
 * Browser lock driver backed by `navigator.locks` (with automatic fallback to
 * in-process memory locks when Web Locks are unavailable).
 */
export const createBrowserLocks = (): SyncLocks => {
  const manager = getWebLockManager();

  if (!manager) return createMemoryLocks();

  const holdViaWebLocks = (
    name: string,
    options: Readonly<{ ifAvailable?: boolean; signal?: AbortSignal }>
  ): Promise<SyncRelease | null> =>
    new Promise((resolve) => {
      let settled = false;
      const done = (value: SyncRelease | null) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      void manager
        .request(
          name,
          options,
          (lock) =>
            new Promise<void>((resolveLock) => {
              if (!lock) {
                done(null);
                resolveLock();

                return;
              }
              done(() => {
                resolveLock();
              });
            })
        )
        .catch(() => {
          done(null);
        });
    });

  return {
    hold: (name, signal) =>
      signal.aborted
        ? Promise.resolve(null)
        : holdViaWebLocks(name, { signal }),
    holdIfFree: (name) => holdViaWebLocks(name, { ifAvailable: true }),
  };
};

const openOutboxDatabase = (
  factory: IDBFactory,
  dbName: string
): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = factory.open(dbName, DB_VERSION);

    request.addEventListener('upgradeneeded', () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, {
          keyPath: 'head.writer',
        });

        store.createIndex(ROOM_INDEX, 'head.room', { unique: false });
      }
    });
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Failed to open IndexedDB outbox.'));
    });
    request.addEventListener('blocked', () => {
      reject(new Error('IndexedDB outbox open was blocked.'));
    });
  });

const requestToPromise = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('IndexedDB request failed.'));
    });
  });

const txDone = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => {
      resolve();
    });
    tx.addEventListener('error', () => {
      reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    });
    tx.addEventListener('abort', () => {
      reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
    });
  });

/**
 * Browser outbox store backed by IndexedDB with empty-outbox pruning and
 * automatic private-mode fallback to an in-memory store if IndexedDB cannot
 * be opened.
 */
export const createIndexedDbOutboxStore = (
  dbName: string = DB_NAME
): OutboxStore => {
  const fallback = createMemoryOutboxStore();
  let dbPromise: Promise<IDBDatabase | null> | null = null;
  let useFallback = false;

  const getDb = async (): Promise<IDBDatabase | null> => {
    if (useFallback) return null;
    if (typeof indexedDB === 'undefined') {
      useFallback = true;

      return null;
    }

    if (!dbPromise) {
      dbPromise = openOutboxDatabase(indexedDB, dbName)
        .then((db) => {
          db.addEventListener('versionchange', () => {
            db.close();
            dbPromise = null;
          });
          db.addEventListener('close', () => {
            dbPromise = null;
          });

          return db;
        })
        .catch(() => {
          useFallback = true;

          return null;
        });
    }

    return dbPromise;
  };

  return {
    list: async (room) => {
      const db = await getDb();

      if (!db) return fallback.list(room);

      const tx = db.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index(ROOM_INDEX);
      const records = (await requestToPromise(
        index.getAll(room)
      )) as OutboxRecord[];

      await txDone(tx);

      return records;
    },
    load: async (writer) => {
      const db = await getDb();

      if (!db) return fallback.load(writer);

      const tx = db.transaction(STORE_NAME, 'readonly');
      const record = (await requestToPromise(
        tx.objectStore(STORE_NAME).get(writer)
      )) as OutboxRecord | undefined;

      await txDone(tx);

      return record ?? null;
    },
    prune: async (writer) => {
      const db = await getDb();

      if (!db) {
        await fallback.prune?.(writer);

        return;
      }

      const tx = db.transaction(STORE_NAME, 'readwrite');

      tx.objectStore(STORE_NAME).delete(writer);
      await txDone(tx);
    },
    write: async (writer, write: OutboxWrite) => {
      const db = await getDb();

      if (!db) {
        await fallback.write(writer, write);

        return;
      }

      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const existing = (await requestToPromise(store.get(writer))) as
        | OutboxRecord
        | undefined;
      const next = applyWrite(existing ?? null, write);

      store.put(next);
      for (const also of write.also ?? []) {
        if (also.prune) {
          store.delete(also.writer);
        } else {
          const other = (await requestToPromise(store.get(also.writer))) as
            | OutboxRecord
            | undefined;

          if (other) {
            store.put(applyWrite(other, { drop: also.drop }));
          }
        }
      }
      await txDone(tx);
    },
  };
};

// Shared process-local persistence + StrictMode reopen registry.
const SHARED_BROWSER_STORE = new WeakMap<object, OutboxStore>();
let cachedDefaultBrowserStore: OutboxStore | null = null;
let cachedDefaultBrowserLocks: SyncLocks | null = null;
const memoryStoresByScope = new Map<string, OutboxStore>();
const memoryLocksByScope = new Map<string, SyncLocks>();
const recentWriterByRoomActor = new Map<string, string>();

const reopenKeyOf = (room: string, actor: string) =>
  `${JSON.stringify(room)}:${JSON.stringify(actor)}`;

/** Records the active writer ID so React StrictMode unmount/remount reclaims it cleanly. */
export const rememberReopenWriter = (
  room: string,
  actor: string,
  writer: string
): void => {
  recentWriterByRoomActor.set(reopenKeyOf(room, actor), writer);
};

/** Reads and consumes the most recently closed writer ID for `(room, actor)` to serialize StrictMode remounts without blocking concurrent tabs. */
export const consumeReopenWriter = (
  room: string,
  actor: string
): string | undefined => {
  const key = reopenKeyOf(room, actor);
  const writer = recentWriterByRoomActor.get(key);

  if (writer !== undefined) {
    recentWriterByRoomActor.delete(key);
  }

  return writer;
};

/** Outbox persistence driver mode for the sync plugin (`'indexeddb'` or `'memory'`). */
export type SyncPersistenceMode = 'indexeddb' | 'memory';

export const resolveSyncPersistence = (
  mode?: SyncPersistenceMode
): SyncPersistenceMode => {
  if (mode) return mode;

  return typeof window !== 'undefined' && typeof indexedDB !== 'undefined'
    ? 'indexeddb'
    : 'memory';
};

/** Resolves the default store and lock driver for a sync plugin activation. */
export const getSyncPersistenceDrivers = (
  persistence: SyncPersistenceMode,
  scopeKey = 'default'
): Readonly<{ locks: SyncLocks; store: OutboxStore }> => {
  if (persistence === 'indexeddb' && typeof window !== 'undefined') {
    if (!cachedDefaultBrowserStore) {
      cachedDefaultBrowserStore = createIndexedDbOutboxStore();
    }
    if (!cachedDefaultBrowserLocks) {
      cachedDefaultBrowserLocks = createBrowserLocks();
    }

    return {
      locks: cachedDefaultBrowserLocks,
      store: cachedDefaultBrowserStore,
    };
  }

  let store = memoryStoresByScope.get(scopeKey);

  if (!store) {
    store = createMemoryOutboxStore();
    memoryStoresByScope.set(scopeKey, store);
  }

  let locks = memoryLocksByScope.get(scopeKey);

  if (!locks) {
    locks = createMemoryLocks();
    memoryLocksByScope.set(scopeKey, locks);
  }

  return { locks, store };
};

export { SHARED_BROWSER_STORE };
