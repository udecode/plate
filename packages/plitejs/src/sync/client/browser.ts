import type { SyncLocks, SyncRelease } from './claim';
import {
  importLegacyOutboxes,
  LEGACY_OUTBOX_DB,
  type LegacyOutboxTarget,
} from './legacy-outbox';
import {
  applyWrite,
  type Confirmed,
  type OutboxHead,
  type OutboxRecord,
  type OutboxStore,
  type OutboxWrite,
  type SavedBatch,
  type StepRebuild,
} from './outbox';

export const OUTBOX_V2_DB = 'editor-sync-outbox-v2';
const DB_VERSION = 1;
const HEADS_STORE = 'heads';
const CONFIRMED_STORE = 'confirmed';
const BATCHES_STORE = 'batches';
const IMPORTS_STORE = 'imports';
const ROOM_INDEX = 'by-room';
const WRITER_INDEX = 'by-writer';

type HeadRow = OutboxHead & Readonly<{ rebuilds: readonly StepRebuild[] }>;
type ConfirmedRow = Readonly<{ confirmed: Confirmed; writer: string }>;
type BatchRow = Readonly<{ batch: SavedBatch; seq: number; writer: string }>;
type ImportMarkerRow = Readonly<{ writer: string }>;

/**
 * In-memory outbox store used in Node/Bun/headless environments and as a
 * private-mode fallback when IndexedDB is unavailable or throws.
 */
export const createMemoryOutboxStore = (): OutboxStore => {
  const records = new Map<string, OutboxRecord>();

  return {
    isPersistent: () => false,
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

      if (!db.objectStoreNames.contains(HEADS_STORE)) {
        const heads = db.createObjectStore(HEADS_STORE, {
          keyPath: 'writer',
        });

        heads.createIndex(ROOM_INDEX, 'room', { unique: false });
      }
      if (!db.objectStoreNames.contains(CONFIRMED_STORE)) {
        db.createObjectStore(CONFIRMED_STORE, { keyPath: 'writer' });
      }
      if (!db.objectStoreNames.contains(BATCHES_STORE)) {
        const batches = db.createObjectStore(BATCHES_STORE, {
          keyPath: ['writer', 'seq'],
        });

        batches.createIndex(WRITER_INDEX, 'writer', { unique: false });
      }
      if (!db.objectStoreNames.contains(IMPORTS_STORE)) {
        db.createObjectStore(IMPORTS_STORE, { keyPath: 'writer' });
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

const assembleRecord = (
  headRow: HeadRow,
  confirmedRow: ConfirmedRow,
  batchRows: readonly BatchRow[]
): OutboxRecord => {
  const { rebuilds, ...head } = headRow;

  return {
    batches: batchRows.map((row) => row.batch).sort((a, b) => a.seq - b.seq),
    confirmed: confirmedRow.confirmed,
    head,
    rebuilds: rebuilds ?? [],
  };
};

const deleteWriterRows = async (
  headsStore: IDBObjectStore,
  confirmedStore: IDBObjectStore,
  batchesStore: IDBObjectStore,
  writer: string
): Promise<void> => {
  headsStore.delete(writer);
  confirmedStore.delete(writer);

  const keys = await requestToPromise(
    batchesStore.index(WRITER_INDEX).getAllKeys(writer)
  );

  for (const key of keys) {
    batchesStore.delete(key);
  }
};

/**
 * Row-per-batch browser outbox store backed by IndexedDB (`editor-sync-outbox-v2`)
 * with four object stores (`heads`, `confirmed`, `batches`, `imports`),
 * fenced legacy `v1` import, empty-outbox pruning, and automatic private-mode
 * fallback when IndexedDB cannot be opened.
 */
export const createIndexedDbOutboxStore = (
  dbName: string = OUTBOX_V2_DB,
  factory?: IDBFactory,
  legacyDbName: string | null = LEGACY_OUTBOX_DB
): OutboxStore => {
  const fallback = createMemoryOutboxStore();
  let dbPromise: Promise<IDBDatabase | null> | null = null;
  let useFallback = false;

  const resolveFactory = (): IDBFactory | undefined =>
    factory ?? (typeof indexedDB === 'undefined' ? undefined : indexedDB);

  const getDb = async (): Promise<IDBDatabase | null> => {
    if (useFallback) return null;

    const idb = resolveFactory();

    if (!idb) {
      useFallback = true;

      return null;
    }

    if (!dbPromise) {
      dbPromise = openOutboxDatabase(idb, dbName)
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
    importLegacy: async (room, actor, locks) => {
      if (legacyDbName === null) return;

      const idb = resolveFactory();
      const db = await getDb();

      if (!idb || !db) return;

      const target: LegacyOutboxTarget = {
        clearImportMarker: async (writer) => {
          const currentDb = await getDb();

          if (!currentDb) return;

          const tx = currentDb.transaction(IMPORTS_STORE, 'readwrite');
          const done = txDone(tx);

          tx.objectStore(IMPORTS_STORE).delete(writer);
          await done;
        },
        hasWriter: async (writer) => {
          const currentDb = await getDb();

          if (!currentDb) return false;

          const tx = currentDb.transaction(HEADS_STORE, 'readonly');
          const done = txDone(tx);
          const row = await requestToPromise(
            tx.objectStore(HEADS_STORE).get(writer)
          );

          await done;

          return row !== undefined;
        },
        listImportMarkers: async () => {
          const currentDb = await getDb();

          if (!currentDb) return [];

          const tx = currentDb.transaction(IMPORTS_STORE, 'readonly');
          const done = txDone(tx);
          const keys = (await requestToPromise(
            tx.objectStore(IMPORTS_STORE).getAllKeys()
          )) as string[];

          await done;

          return keys;
        },
        writeImported: async (record) => {
          const currentDb = await getDb();

          if (!currentDb) {
            throw new Error('IndexedDB v2 outbox unavailable for import.');
          }

          const tx = currentDb.transaction(
            [HEADS_STORE, CONFIRMED_STORE, BATCHES_STORE, IMPORTS_STORE],
            'readwrite'
          );
          const done = txDone(tx);
          const headsStore = tx.objectStore(HEADS_STORE);
          const confirmedStore = tx.objectStore(CONFIRMED_STORE);
          const batchesStore = tx.objectStore(BATCHES_STORE);
          const importsStore = tx.objectStore(IMPORTS_STORE);
          const { writer } = record.head;

          headsStore.put({
            ...record.head,
            rebuilds: record.rebuilds,
          } satisfies HeadRow);
          confirmedStore.put({
            confirmed: record.confirmed,
            writer,
          } satisfies ConfirmedRow);
          for (const batch of record.batches) {
            batchesStore.put({
              batch,
              seq: batch.seq,
              writer,
            } satisfies BatchRow);
          }
          importsStore.put({ writer } satisfies ImportMarkerRow);
          await done;
        },
      };

      await importLegacyOutboxes({
        actor,
        dbName: legacyDbName,
        factory: idb,
        locks,
        room,
        target,
      });
    },
    isPersistent: () => !useFallback && resolveFactory() !== undefined,
    list: async (room) => {
      const db = await getDb();

      if (!db) return fallback.list(room);

      const tx = db.transaction(
        [HEADS_STORE, CONFIRMED_STORE, BATCHES_STORE],
        'readonly'
      );
      const done = txDone(tx);
      const headsStore = tx.objectStore(HEADS_STORE);
      const confirmedStore = tx.objectStore(CONFIRMED_STORE);
      const batchesStore = tx.objectStore(BATCHES_STORE);
      const headRows = (await requestToPromise(
        headsStore.index(ROOM_INDEX).getAll(room)
      )) as HeadRow[];

      const records: OutboxRecord[] = [];
      const loaded = await Promise.all(
        headRows.map(async (headRow) => {
          const [confirmedRow, batchRows] = (await Promise.all([
            requestToPromise(confirmedStore.get(headRow.writer)),
            requestToPromise(
              batchesStore.index(WRITER_INDEX).getAll(headRow.writer)
            ),
          ])) as [ConfirmedRow | undefined, BatchRow[]];

          return { batchRows, confirmedRow, headRow };
        })
      );

      await done;
      for (const { batchRows, confirmedRow, headRow } of loaded) {
        if (!confirmedRow) continue;
        records.push(assembleRecord(headRow, confirmedRow, batchRows));
      }

      return records;
    },
    load: async (writer) => {
      const db = await getDb();

      if (!db) return fallback.load(writer);

      const tx = db.transaction(
        [HEADS_STORE, CONFIRMED_STORE, BATCHES_STORE],
        'readonly'
      );
      const done = txDone(tx);
      const headsStore = tx.objectStore(HEADS_STORE);
      const confirmedStore = tx.objectStore(CONFIRMED_STORE);
      const batchesStore = tx.objectStore(BATCHES_STORE);
      const [headRow, confirmedRow, batchRows] = (await Promise.all([
        requestToPromise(headsStore.get(writer)),
        requestToPromise(confirmedStore.get(writer)),
        requestToPromise(batchesStore.index(WRITER_INDEX).getAll(writer)),
      ])) as [HeadRow | undefined, ConfirmedRow | undefined, BatchRow[]];

      await done;
      if (!headRow || !confirmedRow) return null;

      return assembleRecord(headRow, confirmedRow, batchRows);
    },
    prune: async (writer) => {
      const db = await getDb();

      if (!db) {
        await fallback.prune?.(writer);

        return;
      }

      const tx = db.transaction(
        [HEADS_STORE, CONFIRMED_STORE, BATCHES_STORE],
        'readwrite'
      );
      const done = txDone(tx);

      await deleteWriterRows(
        tx.objectStore(HEADS_STORE),
        tx.objectStore(CONFIRMED_STORE),
        tx.objectStore(BATCHES_STORE),
        writer
      );
      await done;
    },
    write: async (writer, write: OutboxWrite) => {
      const db = await getDb();

      if (!db) {
        await fallback.write(writer, write);

        return;
      }

      const tx = db.transaction(
        [HEADS_STORE, CONFIRMED_STORE, BATCHES_STORE],
        'readwrite'
      );
      const done = txDone(tx);
      const headsStore = tx.objectStore(HEADS_STORE);
      const confirmedStore = tx.objectStore(CONFIRMED_STORE);
      const batchesStore = tx.objectStore(BATCHES_STORE);

      if (write.head !== undefined && write.rebuilds !== undefined) {
        headsStore.put({
          ...write.head,
          rebuilds: write.rebuilds,
        } satisfies HeadRow);
      } else if (write.head !== undefined) {
        const existingHead = (await requestToPromise(
          headsStore.get(writer)
        )) as HeadRow | undefined;

        headsStore.put({
          ...write.head,
          rebuilds: existingHead?.rebuilds ?? [],
        } satisfies HeadRow);
      } else if (write.rebuilds !== undefined) {
        const existingHead = (await requestToPromise(
          headsStore.get(writer)
        )) as HeadRow | undefined;

        if (existingHead) {
          headsStore.put({
            ...existingHead,
            rebuilds: write.rebuilds,
          } satisfies HeadRow);
        }
      }

      if (write.confirmed !== undefined) {
        confirmedStore.put({
          confirmed: write.confirmed,
          writer,
        } satisfies ConfirmedRow);
      }

      for (const seq of write.drop ?? []) {
        batchesStore.delete([writer, seq]);
      }

      for (const batch of write.put ?? []) {
        batchesStore.put({
          batch,
          seq: batch.seq,
          writer,
        } satisfies BatchRow);
      }

      for (const also of write.also ?? []) {
        if (also.prune) {
          await deleteWriterRows(
            headsStore,
            confirmedStore,
            batchesStore,
            also.writer
          );
        } else {
          for (const seq of also.drop) {
            batchesStore.delete([also.writer, seq]);
          }
        }
      }

      await done;
    },
  };
};

// Shared process-local persistence + StrictMode reopen registry.
let cachedDefaultBrowserStore: OutboxStore | null = null;
let cachedDefaultBrowserIdb: IDBFactory | null = null;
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
    const idb = typeof indexedDB === 'undefined' ? null : indexedDB;

    if (!cachedDefaultBrowserStore || cachedDefaultBrowserIdb !== idb) {
      cachedDefaultBrowserIdb = idb;
      cachedDefaultBrowserStore = createIndexedDbOutboxStore(
        OUTBOX_V2_DB,
        idb ?? undefined
      );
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
