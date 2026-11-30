import type { SyncAccess } from '../../core/authored-runtime';
import type { JsonEditorValue } from '../../core/change/tokens';

export const SYNC_CACHE_DB = 'editor-sync-cache-v1';
const CACHE_DB_VERSION = 1;
const META_STORE = 'meta';
const DOCS_STORE = 'documents';
const CONTROL_STORE = 'control';
const ROOM_INDEX = 'by-room';
const ACTOR_INDEX = 'by-actor';
const USED_INDEX = 'by-used';

const MAX_CACHE_ENTRIES = 64;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;

export type SyncCacheEntry = Readonly<{
  access?: SyncAccess;
  actor: string;
  document: JsonEditorValue;
  epoch: string;
  room: string;
  schema: string;
  version: number;
}>;

type SyncCacheMetaRow = Readonly<{
  access?: SyncAccess;
  actor: string;
  bytes: number;
  epoch: string;
  key: string;
  room: string;
  schema: string;
  usedAt: number;
  version: number;
}>;

type SyncCacheDocRow = Readonly<{
  document: JsonEditorValue;
  key: string;
}>;

type SyncCacheControlRow = Readonly<{
  gen: number;
  key: string;
}>;

export type SyncCacheGeneration = Readonly<{
  actor: number;
  global: number;
  pair: number;
  room: number;
}>;

export type SyncSnapshotCache = Readonly<{
  captureGeneration: (
    room: string,
    actor: string
  ) => Promise<SyncCacheGeneration>;
  clear: (room?: string, actor?: string) => Promise<void>;
  evict: (room: string, actor: string) => Promise<void>;
  freeSpace: () => Promise<void>;
  read: (room: string, actor: string) => Promise<SyncCacheEntry | null>;
  write: (
    entry: SyncCacheEntry,
    generation: SyncCacheGeneration
  ) => Promise<boolean>;
}>;

const pairKeyOf = (room: string, actor: string) =>
  `${JSON.stringify(room)}:${JSON.stringify(actor)}`;

const controlKeysOf = (room: string, actor: string) => ({
  actor: `actor:${JSON.stringify(actor)}`,
  global: 'global',
  pair: `pair:${pairKeyOf(room, actor)}`,
  room: `room:${JSON.stringify(room)}`,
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

const estimateBytes = (value: unknown): number => {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
};

const openCacheDb = (
  factory: IDBFactory,
  dbName: string
): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = factory.open(dbName, CACHE_DB_VERSION);

    request.addEventListener('upgradeneeded', () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(META_STORE)) {
        const meta = db.createObjectStore(META_STORE, { keyPath: 'key' });

        meta.createIndex(ROOM_INDEX, 'room', { unique: false });
        meta.createIndex(ACTOR_INDEX, 'actor', { unique: false });
        meta.createIndex(USED_INDEX, 'usedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(DOCS_STORE)) {
        db.createObjectStore(DOCS_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(CONTROL_STORE)) {
        db.createObjectStore(CONTROL_STORE, { keyPath: 'key' });
      }
    });
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Failed to open sync snapshot cache.'));
    });
    request.addEventListener('blocked', () => {
      reject(new Error('Sync snapshot cache open was blocked.'));
    });
  });

const readGen = async (store: IDBObjectStore, key: string): Promise<number> => {
  const row = (await requestToPromise(store.get(key))) as
    | SyncCacheControlRow
    | undefined;

  return row?.gen ?? 0;
};

const bumpGen = async (store: IDBObjectStore, key: string): Promise<void> => {
  const current = await readGen(store, key);

  store.put({ gen: current + 1, key });
};

/**
 * Creates an IndexedDB-backed LRU confirmed snapshot cache (`editor-sync-cache-v1`)
 * keyed by `(room, actor)` with per-scope invalidation generations so logout
 * clears never allow stale repopulation while clearing another room leaves
 * live tabs unaffected.
 */
export const createIndexedDbSyncCache = (
  dbName: string = SYNC_CACHE_DB,
  factory?: IDBFactory,
  options?: Readonly<{
    maxBytes?: number;
    maxEntries?: number;
    now?: () => number;
  }>
): SyncSnapshotCache => {
  const maxEntries = options?.maxEntries ?? MAX_CACHE_ENTRIES;
  const maxBytes = options?.maxBytes ?? MAX_CACHE_BYTES;
  const now = options?.now ?? (() => Date.now());
  let dbPromise: Promise<IDBDatabase | null> | null = null;
  let unavailable = false;

  const getDb = async (): Promise<IDBDatabase | null> => {
    if (unavailable) return null;

    const idb =
      factory ?? (typeof indexedDB === 'undefined' ? undefined : indexedDB);

    if (!idb) {
      unavailable = true;

      return null;
    }

    if (!dbPromise) {
      dbPromise = openCacheDb(idb, dbName)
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
          unavailable = true;

          return null;
        });
    }

    return dbPromise;
  };

  return {
    captureGeneration: async (room, actor) => {
      const db = await getDb();

      if (!db) return { actor: 0, global: 0, pair: 0, room: 0 };

      const keys = controlKeysOf(room, actor);
      const tx = db.transaction(CONTROL_STORE, 'readonly');
      const done = txDone(tx);
      const control = tx.objectStore(CONTROL_STORE);
      const [globalGen, roomGen, actorGen, pairGen] = await Promise.all([
        readGen(control, keys.global),
        readGen(control, keys.room),
        readGen(control, keys.actor),
        readGen(control, keys.pair),
      ]);

      await done;

      return {
        actor: actorGen,
        global: globalGen,
        pair: pairGen,
        room: roomGen,
      };
    },
    clear: async (room, actor) => {
      const db = await getDb();

      if (!db) return;

      const tx = db.transaction(
        [META_STORE, DOCS_STORE, CONTROL_STORE],
        'readwrite'
      );
      const done = txDone(tx);
      const meta = tx.objectStore(META_STORE);
      const docs = tx.objectStore(DOCS_STORE);
      const control = tx.objectStore(CONTROL_STORE);

      if (room === undefined && actor === undefined) {
        meta.clear();
        docs.clear();
        await bumpGen(control, 'global');
      } else if (room !== undefined && actor !== undefined) {
        const key = pairKeyOf(room, actor);

        meta.delete(key);
        docs.delete(key);
        await bumpGen(control, controlKeysOf(room, actor).pair);
      } else if (room !== undefined) {
        const rows = (await requestToPromise(
          meta.index(ROOM_INDEX).getAll(room)
        )) as SyncCacheMetaRow[];

        for (const row of rows) {
          meta.delete(row.key);
          docs.delete(row.key);
        }
        await bumpGen(control, `room:${JSON.stringify(room)}`);
      } else if (actor !== undefined) {
        const rows = (await requestToPromise(
          meta.index(ACTOR_INDEX).getAll(actor)
        )) as SyncCacheMetaRow[];

        for (const row of rows) {
          meta.delete(row.key);
          docs.delete(row.key);
        }
        await bumpGen(control, `actor:${JSON.stringify(actor)}`);
      }

      await done;
    },
    evict: async (room, actor) => {
      const db = await getDb();

      if (!db) return;

      const key = pairKeyOf(room, actor);
      const tx = db.transaction([META_STORE, DOCS_STORE], 'readwrite');
      const done = txDone(tx);

      tx.objectStore(META_STORE).delete(key);
      tx.objectStore(DOCS_STORE).delete(key);
      await done;
    },
    freeSpace: async () => {
      const db = await getDb();

      if (!db) return;

      const tx = db.transaction([META_STORE, DOCS_STORE], 'readwrite');
      const done = txDone(tx);

      tx.objectStore(META_STORE).clear();
      tx.objectStore(DOCS_STORE).clear();
      await done;
    },
    read: async (room, actor) => {
      const db = await getDb();

      if (!db) return null;

      const key = pairKeyOf(room, actor);
      const tx = db.transaction([META_STORE, DOCS_STORE], 'readwrite');
      const done = txDone(tx);
      const metaStore = tx.objectStore(META_STORE);
      const docsStore = tx.objectStore(DOCS_STORE);
      const [metaRow, docRow] = (await Promise.all([
        requestToPromise(metaStore.get(key)),
        requestToPromise(docsStore.get(key)),
      ])) as [SyncCacheMetaRow | undefined, SyncCacheDocRow | undefined];

      if (!metaRow || !docRow) {
        await done;

        return null;
      }

      metaStore.put({ ...metaRow, usedAt: now() });
      await done;

      return {
        ...(metaRow.access === undefined ? {} : { access: metaRow.access }),
        actor: metaRow.actor,
        document: docRow.document,
        epoch: metaRow.epoch,
        room: metaRow.room,
        schema: metaRow.schema,
        version: metaRow.version,
      };
    },
    write: async (entry, generation) => {
      const db = await getDb();

      if (!db) return false;

      const key = pairKeyOf(entry.room, entry.actor);
      const keys = controlKeysOf(entry.room, entry.actor);
      const bytes = estimateBytes(entry.document);

      if (bytes > maxBytes) {
        // Remove any older cached snapshot for this pair so an oversized document
        // never keeps serving a stale pre-growth snapshot offline, without evicting other rooms.
        const dropTx = db.transaction([META_STORE, DOCS_STORE], 'readwrite');
        const dropDone = txDone(dropTx);

        dropTx.objectStore(META_STORE).delete(key);
        dropTx.objectStore(DOCS_STORE).delete(key);
        await dropDone;

        return false;
      }

      const tx = db.transaction(
        [META_STORE, DOCS_STORE, CONTROL_STORE],
        'readwrite'
      );
      const done = txDone(tx);
      const metaStore = tx.objectStore(META_STORE);
      const docsStore = tx.objectStore(DOCS_STORE);
      const controlStore = tx.objectStore(CONTROL_STORE);
      const [globalGen, roomGen, actorGen, pairGen] = await Promise.all([
        readGen(controlStore, keys.global),
        readGen(controlStore, keys.room),
        readGen(controlStore, keys.actor),
        readGen(controlStore, keys.pair),
      ]);

      if (
        globalGen > generation.global ||
        roomGen > generation.room ||
        actorGen > generation.actor ||
        pairGen > generation.pair
      ) {
        await done;

        return false;
      }

      const nextMeta: SyncCacheMetaRow = {
        ...(entry.access === undefined ? {} : { access: entry.access }),
        actor: entry.actor,
        bytes,
        epoch: entry.epoch,
        key,
        room: entry.room,
        schema: entry.schema,
        usedAt: now(),
        version: entry.version,
      };

      metaStore.put(nextMeta);
      docsStore.put({
        document: entry.document,
        key,
      } satisfies SyncCacheDocRow);

      // Enforce LRU entry count and byte budget.
      const allMeta = (await requestToPromise(
        metaStore.getAll()
      )) as SyncCacheMetaRow[];
      const ordered = [...allMeta].sort((a, b) => a.usedAt - b.usedAt);
      let totalBytes = ordered.reduce((sum, row) => sum + row.bytes, 0);
      let remaining = ordered.length;

      for (const row of ordered) {
        if (remaining <= maxEntries && totalBytes <= maxBytes) break;
        if (row.key === key) continue;
        metaStore.delete(row.key);
        docsStore.delete(row.key);
        totalBytes -= row.bytes;
        remaining -= 1;
      }

      await done;

      return true;
    },
  };
};

let defaultBrowserCache: SyncSnapshotCache | null = null;
let defaultBrowserIdb: IDBFactory | null = null;

/** @internal */
export const getDefaultSyncCache = (): SyncSnapshotCache | null => {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return null;
  }
  if (!defaultBrowserCache || defaultBrowserIdb !== indexedDB) {
    defaultBrowserIdb = indexedDB;
    defaultBrowserCache = createIndexedDbSyncCache(SYNC_CACHE_DB, indexedDB);
  }

  return defaultBrowserCache;
};

/**
 * Clears persisted confirmed snapshots from `editor-sync-cache-v1`
 * (by `room`, `actor`, both, or all when both are omitted).
 */
export const clearSyncCache = async (
  room?: string,
  actor?: string
): Promise<void> => {
  const cache = getDefaultSyncCache();

  if (!cache) return;
  await cache.clear(room, actor);
};
