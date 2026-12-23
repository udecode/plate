import type { StorageAdapter, StorageChunk, StorageKey } from './e2ee';

const encodeKeyTuple = (key: StorageKey): string => JSON.stringify([...key]);

const isPrefixOf = (prefix: StorageKey, full: StorageKey): boolean => {
  if (prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== full[i]) return false;
  }
  return true;
};

/** Creates an in-memory `StorageAdapter` for tests and ephemeral local sync. */
export function memoryStorageAdapter(): StorageAdapter {
  const store = new Map<string, { data: Uint8Array; key: StorageKey }>();
  return {
    load: (key) => {
      const entry = store.get(encodeKeyTuple(key));
      return Promise.resolve(entry ? new Uint8Array(entry.data) : null);
    },
    loadRange: (keyPrefix) => {
      const out: StorageChunk[] = [];
      for (const entry of store.values()) {
        if (isPrefixOf(keyPrefix, entry.key)) {
          out.push({ data: new Uint8Array(entry.data), key: entry.key });
        }
      }
      return Promise.resolve(out);
    },
    remove: (key) => {
      store.delete(encodeKeyTuple(key));
      return Promise.resolve();
    },
    removeRange: (keyPrefix) => {
      for (const [k, entry] of store.entries()) {
        if (isPrefixOf(keyPrefix, entry.key)) store.delete(k);
      }
      return Promise.resolve();
    },
    save: (key, data) => {
      store.set(encodeKeyTuple(key), {
        data: new Uint8Array(data),
        key: Object.freeze([...key]),
      });
      return Promise.resolve();
    },
  };
}

interface IndexedDbEventTargetLike {
  readonly addEventListener: (
    type: string,
    listener: () => void,
    options?: { readonly once?: boolean }
  ) => void;
}

interface IndexedDbRequestLike<T = unknown> extends IndexedDbEventTargetLike {
  readonly error: unknown;
  readonly result: T;
}

type IndexedDbOpenRequestLike = IndexedDbRequestLike<IndexedDbDatabaseLike>;

interface IndexedDbCursorLike {
  readonly continue: () => void;
  readonly delete?: () => IndexedDbRequestLike<undefined>;
  readonly key: unknown;
  readonly value: unknown;
}

interface IndexedDbObjectStoreLike {
  readonly delete: (key: string) => IndexedDbRequestLike<undefined>;
  readonly get: (key: string) => IndexedDbRequestLike;
  readonly openCursor: () => IndexedDbRequestLike<IndexedDbCursorLike | null>;
  readonly put: (value: unknown, key: string) => IndexedDbRequestLike;
}

interface IndexedDbTransactionLike extends IndexedDbEventTargetLike {
  readonly error: unknown;
  readonly objectStore: (name: string) => IndexedDbObjectStoreLike;
}

interface IndexedDbDatabaseLike {
  readonly addEventListener?: (
    type: string,
    listener: () => void,
    options?: { readonly once?: boolean }
  ) => void;
  readonly close?: () => void;
  readonly createObjectStore: (name: string) => IndexedDbObjectStoreLike;
  readonly objectStoreNames: { readonly contains: (name: string) => boolean };
  readonly transaction: (
    storeName: string,
    mode: 'readonly' | 'readwrite'
  ) => IndexedDbTransactionLike;
  readonly version?: number;
}

interface IndexedDbFactoryLike {
  readonly open: (name: string, version?: number) => IndexedDbOpenRequestLike;
}

interface StoredIdbRecord {
  readonly data: Uint8Array;
  readonly key: readonly string[];
}

function getIndexedDbFactory(): IndexedDbFactoryLike | null {
  if (typeof indexedDB === 'undefined' || !indexedDB) return null;
  if (typeof indexedDB.open !== 'function') return null;
  return indexedDB;
}

function toIdbError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback);
}

function getIdbErrorName(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const { name } = error as { name?: unknown };
    return typeof name === 'string' ? name : null;
  }
  return null;
}

function extractStoredRecord(value: unknown): StoredIdbRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { data?: unknown; key?: unknown };
  if (
    !Array.isArray(candidate.key) ||
    !candidate.key.every((part) => typeof part === 'string')
  ) {
    return null;
  }
  let data: Uint8Array | null = null;
  if (candidate.data instanceof Uint8Array) {
    data = new Uint8Array(candidate.data);
  } else if (ArrayBuffer.isView(candidate.data)) {
    data = new Uint8Array(
      candidate.data.buffer.slice(
        candidate.data.byteOffset,
        candidate.data.byteOffset + candidate.data.byteLength
      )
    );
  } else if (candidate.data instanceof ArrayBuffer) {
    data = new Uint8Array(candidate.data.slice(0));
  }
  return data ? { data, key: Object.freeze([...candidate.key]) } : null;
}

/** Creates an IndexedDB-backed `StorageAdapter` with automatic in-memory fallback. */
export function indexedDbStorageAdapter(
  options?: string | Readonly<{ dbName?: string; storeName?: string }>
): StorageAdapter {
  const factory = getIndexedDbFactory();
  if (!factory) {
    return memoryStorageAdapter();
  }

  const dbName =
    typeof options === 'string' ? options : (options?.dbName ?? 'local-sync');
  const storeName =
    typeof options === 'object' && options !== null
      ? (options.storeName ?? 'kv')
      : 'kv';

  const openRaw = (version?: number): Promise<IndexedDbDatabaseLike> =>
    new Promise<IndexedDbDatabaseLike>((resolve, reject) => {
      const req =
        version === undefined
          ? factory.open(dbName)
          : factory.open(dbName, version);
      req.addEventListener(
        'upgradeneeded',
        () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName);
          }
        },
        { once: true }
      );
      req.addEventListener(
        'success',
        () => {
          resolve(req.result);
        },
        { once: true }
      );
      req.addEventListener(
        'error',
        () => {
          reject(
            toIdbError(req.error, `Failed to open IndexedDB "${dbName}".`)
          );
        },
        { once: true }
      );
    });

  let dbPromise: Promise<IndexedDbDatabaseLike> | null = null;
  const openDb = (): Promise<IndexedDbDatabaseLike> => {
    if (!dbPromise) {
      const pending = (async (): Promise<IndexedDbDatabaseLike> => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          let db = await openRaw();
          if (!db.objectStoreNames.contains(storeName)) {
            const currentVersion =
              typeof db.version === 'number' &&
              Number.isFinite(db.version) &&
              db.version >= 1
                ? Math.floor(db.version)
                : 1;
            db.close?.();
            try {
              db = await openRaw(currentVersion + 1);
            } catch (error) {
              if (attempt === 0 && getIdbErrorName(error) === 'VersionError') {
                continue;
              }
              throw error;
            }
            if (!db.objectStoreNames.contains(storeName)) {
              db.close?.();
              throw new Error(
                `IndexedDB "${dbName}" is missing object store "${storeName}".`
              );
            }
          }

          const clearIfCurrent = () => {
            if (dbPromise === pending) dbPromise = null;
          };
          db.addEventListener?.(
            'versionchange',
            () => {
              clearIfCurrent();
              db.close?.();
            },
            { once: true }
          );
          db.addEventListener?.('close', clearIfCurrent, { once: true });
          return db;
        }

        throw new Error(`Failed to open IndexedDB "${dbName}".`);
      })().catch((error: unknown) => {
        if (dbPromise === pending) dbPromise = null;
        throw error;
      });
      dbPromise = pending;
    }
    return dbPromise;
  };

  const runIdbTx = async <T>(
    mode: 'readonly' | 'readwrite',
    label: string,
    exec: (
      store: IndexedDbObjectStoreLike,
      tx: IndexedDbTransactionLike,
      resolve: (value: T) => void,
      reject: (err: Error) => void
    ) => IndexedDbRequestLike
  ): Promise<T> => {
    const runOnce = async (allowRetry: boolean): Promise<T> => {
      const currentPromise = openDb();
      const db = await currentPromise;
      let tx: IndexedDbTransactionLike;
      try {
        tx = db.transaction(storeName, mode);
      } catch (error) {
        const name = getIdbErrorName(error);
        if (
          allowRetry &&
          (name === 'InvalidStateError' || name === 'NotFoundError')
        ) {
          if (dbPromise === currentPromise) dbPromise = null;
          db.close?.();
          return runOnce(false);
        }
        throw toIdbError(error, `IndexedDB ${label} failed.`);
      }

      return new Promise<T>((resolve, reject) => {
        const req = exec(tx.objectStore(storeName), tx, resolve, reject);
        const fail = (err: unknown, suffix: string) =>
          reject(toIdbError(err, `IndexedDB ${label} ${suffix}.`));
        tx.addEventListener('abort', () => fail(tx.error, 'aborted'), {
          once: true,
        });
        if (mode === 'readwrite') {
          tx.addEventListener('error', () => fail(tx.error, 'failed'), {
            once: true,
          });
        }
        req.addEventListener('error', () => fail(req.error, 'failed'), {
          once: true,
        });
      });
    };

    return runOnce(true);
  };

  return {
    load: (key) =>
      runIdbTx<Uint8Array | null>('readonly', 'load', (store, _tx, resolve) => {
        const req = store.get(encodeKeyTuple(key));
        req.addEventListener(
          'success',
          () => resolve(extractStoredRecord(req.result)?.data ?? null),
          { once: true }
        );
        return req;
      }),
    loadRange: (keyPrefix) =>
      runIdbTx<readonly StorageChunk[]>(
        'readonly',
        'loadRange',
        (store, _tx, resolve) => {
          const req = store.openCursor();
          const out: StorageChunk[] = [];
          req.addEventListener('success', () => {
            const cursor = req.result;
            if (!cursor) {
              resolve(out);
              return;
            }
            const rec = extractStoredRecord(cursor.value);
            if (rec && isPrefixOf(keyPrefix, rec.key)) {
              out.push({ data: rec.data, key: rec.key });
            }
            cursor.continue();
          });
          return req;
        }
      ),
    remove: (key) =>
      runIdbTx<void>('readwrite', 'remove', (store, tx, resolve) => {
        tx.addEventListener('complete', () => resolve(), { once: true });
        return store.delete(encodeKeyTuple(key));
      }),
    removeRange: (keyPrefix) =>
      runIdbTx<void>('readwrite', 'removeRange', (store, tx, resolve) => {
        const req = store.openCursor();
        req.addEventListener('success', () => {
          const cursor = req.result;
          if (!cursor) return;
          const rec = extractStoredRecord(cursor.value);
          if (rec && isPrefixOf(keyPrefix, rec.key)) {
            if (typeof cursor.delete === 'function') cursor.delete();
            else if (typeof cursor.key === 'string') store.delete(cursor.key);
          }
          cursor.continue();
        });
        tx.addEventListener('complete', () => resolve(), { once: true });
        return req;
      }),
    save: (key, data) =>
      runIdbTx<void>('readwrite', 'save', (store, tx, resolve) => {
        tx.addEventListener('complete', () => resolve(), { once: true });
        return store.put(
          { data: new Uint8Array(data), key: [...key] },
          encodeKeyTuple(key)
        );
      }),
  };
}

/** Options for wrapping a lazily opened `StorageAdapter` with serialized access. */
export interface CoordinatedStorageAdapterOptions {
  readonly coordinator?: unknown;
  readonly namespace?: string;
  readonly openStorage: () => Promise<StorageAdapter> | StorageAdapter;
  readonly [key: string]: unknown;
}

/** Wraps a storage adapter to serialize concurrent read and write operations. */
export function coordinatedStorageAdapter(
  innerOrOptions: CoordinatedStorageAdapterOptions | StorageAdapter,
  _options?: unknown
): StorageAdapter {
  let resolvedInner: Promise<StorageAdapter> | StorageAdapter | null =
    'openStorage' in innerOrOptions &&
    typeof innerOrOptions.openStorage === 'function'
      ? null
      : (innerOrOptions as StorageAdapter);
  const openStorageFn =
    'openStorage' in innerOrOptions &&
    typeof innerOrOptions.openStorage === 'function'
      ? innerOrOptions.openStorage
      : null;

  const getInner = async (): Promise<StorageAdapter> => {
    if (resolvedInner === null) {
      if (!openStorageFn) {
        throw new Error(
          'coordinatedStorageAdapter requires a StorageAdapter or openStorage'
        );
      }
      resolvedInner = Promise.resolve(openStorageFn());
    }
    return resolvedInner;
  };

  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = queue.then(fn);
    queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };
  return {
    load: (key) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.load(key);
      }),
    loadRange: (prefix) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.loadRange(prefix);
      }),
    remove: (key) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.remove(key);
      }),
    removeRange: (prefix) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.removeRange(prefix);
      }),
    save: (key, data) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.save(key, data);
      }),
  };
}
