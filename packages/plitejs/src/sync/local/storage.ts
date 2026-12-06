import {
  decodeOpfsSegment,
  decodeStorageKey,
  encodeOpfsSegment,
  encodeStorageKey,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  storageKeyPrefixBounds,
  validateStorageKey,
} from '../wire/storage-adapter';
import { LocalSyncError } from './errors';

const OPFS_LEAF_FILE = '_v';
const SQLITE_TABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const copyBytes = (bytes: Uint8Array): Uint8Array => {
  const copy = new Uint8Array(bytes.byteLength);

  copy.set(bytes);

  return copy;
};

const toUint8Array = (value: unknown): Uint8Array => {
  if (value instanceof Uint8Array) {
    return copyBytes(value);
  }
  if (value instanceof ArrayBuffer) {
    return copyBytes(new Uint8Array(value));
  }
  if (ArrayBuffer.isView(value)) {
    return copyBytes(
      new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    );
  }

  throw new LocalSyncError(
    'storage-error',
    'Storage backend returned non-binary payload.'
  );
};

const assertValidKey = (key: StorageKey, allowEmpty = false): void => {
  try {
    validateStorageKey(key, allowEmpty);
  } catch (error) {
    throw new LocalSyncError(
      'invalid-storage-key',
      error instanceof Error ? error.message : 'Invalid StorageKey.'
    );
  }
};

/**
 * Creates a lock-free in-memory `StorageAdapter` with exact binary prefix ordering
 * and defensive byte cloning for headless hosts, SSR, and tests.
 */
export const memoryStorageAdapter = (): StorageAdapter => {
  const entries = new Map<string, Uint8Array>();

  return Object.freeze({
    load: (key) => {
      assertValidKey(key, false);
      const found = entries.get(encodeStorageKey(key));

      return Promise.resolve(found ? copyBytes(found) : null);
    },
    loadRange: (keyPrefix) => {
      assertValidKey(keyPrefix, true);
      const bounds = storageKeyPrefixBounds(keyPrefix);
      const matched: Array<Readonly<{ encoded: string; value: Uint8Array }>> =
        [];

      for (const [encoded, value] of entries) {
        if (
          bounds === null ||
          (encoded >= bounds.start && encoded < bounds.end)
        ) {
          matched.push({ encoded, value });
        }
      }
      matched.sort((a, b) =>
        a.encoded < b.encoded ? -1 : a.encoded > b.encoded ? 1 : 0
      );

      return Promise.resolve(
        Object.freeze(
          matched.map((item) =>
            Object.freeze({
              data: copyBytes(item.value),
              key: decodeStorageKey(item.encoded),
            })
          )
        )
      );
    },
    remove: (key) => {
      assertValidKey(key, false);
      entries.delete(encodeStorageKey(key));

      return Promise.resolve();
    },
    removeRange: (keyPrefix) => {
      assertValidKey(keyPrefix, true);
      const bounds = storageKeyPrefixBounds(keyPrefix);

      if (bounds === null) {
        entries.clear();

        return Promise.resolve();
      }
      for (const encoded of [...entries.keys()]) {
        if (encoded >= bounds.start && encoded < bounds.end) {
          entries.delete(encoded);
        }
      }

      return Promise.resolve();
    },
    save: (key, data) => {
      assertValidKey(key, false);
      entries.set(encodeStorageKey(key), copyBytes(data));

      return Promise.resolve();
    },
  });
};

/** Minimal structural IndexedDB factory interface keeping headless declarations DOM-free. */
export type IndexedDbFactoryLike = Readonly<{
  open: (name: string, version?: number) => unknown;
}>;

/** Options for `indexedDbStorageAdapter`. */
export type IndexedDbStorageOptions = Readonly<{
  dbName?: string;
  indexedDB?: IndexedDbFactoryLike;
  storeName?: string;
}>;

type IdbRequestLike<T = unknown> = {
  addEventListener: (type: string, listener: (event?: unknown) => void) => void;
  error: unknown;
  result: T;
};

type IdbCursorLike = {
  continue: () => void;
  key: unknown;
  value: unknown;
};

type IdbObjectStoreLike = {
  clear?: () => IdbRequestLike<void>;
  delete: (key: unknown) => IdbRequestLike<void>;
  get: (key: unknown) => IdbRequestLike;
  openCursor: (range?: unknown) => IdbRequestLike<IdbCursorLike | null>;
  put: (value: unknown, key?: unknown) => IdbRequestLike;
};

type IdbTransactionLike = {
  addEventListener: (type: string, listener: (event?: unknown) => void) => void;
  error: unknown;
  objectStore: (name: string) => IdbObjectStoreLike;
};

type IdbDatabaseLike = {
  createObjectStore: (name: string) => unknown;
  objectStoreNames: Readonly<{ contains: (name: string) => boolean }>;
  transaction: (
    storeNames: string | readonly string[],
    mode: 'readonly' | 'readwrite'
  ) => IdbTransactionLike;
};

type IdbKeyRangeStatic = Readonly<{
  bound: (
    lower: unknown,
    upper: unknown,
    lowerOpen?: boolean,
    upperOpen?: boolean
  ) => unknown;
}>;

const makeStringKeyRange = (
  bounds: Readonly<{ end: string; start: string }> | null
): unknown => {
  if (bounds === null) return undefined;

  const keyRangeCtor = (
    globalThis as Readonly<{ IDBKeyRange?: IdbKeyRangeStatic }>
  ).IDBKeyRange;

  if (keyRangeCtor && typeof keyRangeCtor.bound === 'function') {
    return keyRangeCtor.bound(bounds.start, bounds.end, false, true);
  }

  return undefined;
};

const awaitIdbRequest = <T>(request: IdbRequestLike<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () =>
      reject(
        request.error instanceof Error
          ? request.error
          : new LocalSyncError('storage-error', 'IndexedDB request failed.')
      )
    );
  });

const awaitIdbTransaction = (tx: IdbTransactionLike): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => resolve());
    tx.addEventListener('error', () =>
      reject(
        tx.error instanceof Error
          ? tx.error
          : new LocalSyncError('storage-error', 'IndexedDB transaction failed.')
      )
    );
    tx.addEventListener('abort', () =>
      reject(
        tx.error instanceof Error
          ? tx.error
          : new LocalSyncError(
              'storage-error',
              'IndexedDB transaction aborted.'
            )
      )
    );
  });

/**
 * Creates a lock-free IndexedDB `StorageAdapter` (zero WebLocks) using canonical
 * binary-ordered string keys and resolving mutations strictly on transaction completion.
 */
export const indexedDbStorageAdapter = (
  options: IndexedDbStorageOptions = {}
): StorageAdapter => {
  const dbName = options.dbName ?? 'editor-local-storage';
  const storeName = options.storeName ?? 'chunks';
  let dbPromise: Promise<IdbDatabaseLike> | null = null;

  const openDb = (): Promise<IdbDatabaseLike> => {
    if (dbPromise) return dbPromise;

    const factory =
      options.indexedDB ??
      (globalThis as Readonly<{ indexedDB?: IndexedDbFactoryLike }>).indexedDB;

    if (!factory || typeof factory.open !== 'function') {
      return Promise.reject(
        new LocalSyncError(
          'storage-error',
          'IndexedDB is unavailable in this runtime.'
        )
      );
    }

    dbPromise = new Promise<IdbDatabaseLike>((resolve, reject) => {
      const request = factory.open(
        dbName,
        1
      ) as IdbRequestLike<IdbDatabaseLike>;

      request.addEventListener('upgradeneeded', () => {
        const db = request.result;

        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName);
        }
      });
      request.addEventListener('success', () => resolve(request.result));
      request.addEventListener('error', () => {
        dbPromise = null;
        reject(
          request.error instanceof Error
            ? request.error
            : new LocalSyncError('storage-error', 'Failed to open IndexedDB.')
        );
      });
    });

    return dbPromise;
  };

  return Object.freeze({
    load: async (key) => {
      assertValidKey(key, false);
      const db = await openDb();
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const value = await awaitIdbRequest(store.get(encodeStorageKey(key)));

      if (value === undefined || value === null) return null;

      return toUint8Array(value);
    },
    loadRange: async (keyPrefix) => {
      assertValidKey(keyPrefix, true);
      const bounds = storageKeyPrefixBounds(keyPrefix);
      const db = await openDb();
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const range = makeStringKeyRange(bounds);
      const matched: Array<Readonly<{ encoded: string; value: Uint8Array }>> =
        [];

      await new Promise<void>((resolve, reject) => {
        const request = store.openCursor(range);

        request.addEventListener('success', () => {
          try {
            const cursor = request.result;

            if (!cursor) {
              resolve();

              return;
            }
            if (typeof cursor.key === 'string') {
              const k = cursor.key;

              if (bounds === null || (k >= bounds.start && k < bounds.end)) {
                matched.push({ encoded: k, value: toUint8Array(cursor.value) });
              }
            }
            cursor.continue();
          } catch (error) {
            reject(
              error instanceof Error
                ? error
                : new LocalSyncError('storage-error', String(error))
            );
          }
        });
        request.addEventListener('error', () =>
          reject(
            request.error instanceof Error
              ? request.error
              : new LocalSyncError(
                  'storage-error',
                  'IndexedDB range scan failed.'
                )
          )
        );
      });

      matched.sort((a, b) =>
        a.encoded < b.encoded ? -1 : a.encoded > b.encoded ? 1 : 0
      );

      return Object.freeze(
        matched.map((item) =>
          Object.freeze({
            data: item.value,
            key: decodeStorageKey(item.encoded),
          })
        )
      );
    },
    remove: async (key) => {
      assertValidKey(key, false);
      const db = await openDb();
      const tx = db.transaction(storeName, 'readwrite');
      const done = awaitIdbTransaction(tx);

      tx.objectStore(storeName).delete(encodeStorageKey(key));
      await done;
    },
    removeRange: async (keyPrefix) => {
      assertValidKey(keyPrefix, true);
      const bounds = storageKeyPrefixBounds(keyPrefix);
      const db = await openDb();
      const tx = db.transaction(storeName, 'readwrite');
      const done = awaitIdbTransaction(tx);

      // Prevent unhandled rejection if the cursor promise rejects before `await done`.
      void done.catch(() => {});
      const store = tx.objectStore(storeName);
      const range = makeStringKeyRange(bounds);

      if (bounds === null && typeof store.clear === 'function') {
        store.clear();
        await done;

        return;
      }

      if (bounds !== null && range !== undefined) {
        store.delete(range);
        await done;

        return;
      }

      await new Promise<void>((resolve, reject) => {
        const request = store.openCursor(range);

        request.addEventListener('success', () => {
          try {
            const cursor = request.result;

            if (!cursor) {
              resolve();

              return;
            }
            if (
              typeof cursor.key === 'string' &&
              (bounds === null ||
                (cursor.key >= bounds.start && cursor.key < bounds.end))
            ) {
              store.delete(cursor.key);
            }
            cursor.continue();
          } catch (error) {
            reject(
              error instanceof Error
                ? error
                : new LocalSyncError('storage-error', String(error))
            );
          }
        });
        request.addEventListener('error', () =>
          reject(
            request.error instanceof Error
              ? request.error
              : new LocalSyncError(
                  'storage-error',
                  'IndexedDB range delete failed.'
                )
          )
        );
      });

      await done;
    },
    save: async (key, data) => {
      assertValidKey(key, false);
      const db = await openDb();
      const tx = db.transaction(storeName, 'readwrite');
      const done = awaitIdbTransaction(tx);

      tx.objectStore(storeName).put(copyBytes(data), encodeStorageKey(key));
      await done;
    },
  });
};

/** Structural subset of `FileSystemWritableFileStream` for OPFS writes. */
export type OpfsFileWritableLike = Readonly<{
  abort?: () => Promise<void>;
  close: () => Promise<void>;
  write: (data: Uint8Array) => Promise<void>;
}>;

/** Structural subset of `FileSystemFileHandle` for OPFS reads and writes. */
export type OpfsFileHandleLike = Readonly<{
  createWritable: () => Promise<OpfsFileWritableLike>;
  getFile: () => Promise<Readonly<{ arrayBuffer: () => Promise<ArrayBuffer> }>>;
  readonly kind: 'file';
  readonly name: string;
}>;

/** Structural subset of `FileSystemDirectoryHandle` for OPFS directory traversal. */
export type OpfsDirectoryHandleLike = Readonly<{
  entries: () => AsyncIterable<
    readonly [string, OpfsDirectoryHandleLike | OpfsFileHandleLike]
  >;
  getDirectoryHandle: (
    name: string,
    options?: Readonly<{ create?: boolean }>
  ) => Promise<OpfsDirectoryHandleLike>;
  getFileHandle: (
    name: string,
    options?: Readonly<{ create?: boolean }>
  ) => Promise<OpfsFileHandleLike>;
  readonly kind: 'directory';
  readonly name: string;
  removeEntry: (
    name: string,
    options?: Readonly<{ recursive?: boolean }>
  ) => Promise<void>;
}>;

/** Options for `opfsStorageAdapter`. */
export type OpfsStorageOptions = Readonly<{
  directory?:
    | OpfsDirectoryHandleLike
    | (() => Promise<OpfsDirectoryHandleLike>);
  rootName?: string;
}>;

const isNotFoundError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'NotFoundError' ||
    (error as Readonly<{ code?: unknown }>).code === 'ENOENT');

/**
 * Creates a lock-free OPFS `StorageAdapter` (zero `COOP`/`COEP` headers).
 * Each key segment is hex-encoded (`s_<hex>`) as nested directories and leaf values
 * live in a reserved `_v` file so `['x']` and `['x', 'y']` coexist without collisions
 * or case-sensitivity bugs on macOS/Windows filesystems.
 */
export const opfsStorageAdapter = (
  options: OpfsStorageOptions = {}
): StorageAdapter => {
  const { rootName } = options;
  let rootPromise: Promise<OpfsDirectoryHandleLike> | null = null;
  const keyWriteQueues = new Map<string, Promise<void>>();

  const serializeKey = <T>(
    encodedKey: string,
    fn: () => Promise<T>
  ): Promise<T> => {
    const prev = keyWriteQueues.get(encodedKey) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.then(
      () => undefined,
      () => undefined
    );

    keyWriteQueues.set(encodedKey, tail);
    void tail.finally(() => {
      if (keyWriteQueues.get(encodedKey) === tail) {
        keyWriteQueues.delete(encodedKey);
      }
    });

    return next;
  };

  const getRoot = (): Promise<OpfsDirectoryHandleLike> => {
    if (rootPromise) return rootPromise;

    rootPromise = (async () => {
      let base: OpfsDirectoryHandleLike;

      if (typeof options.directory === 'function') {
        base = await options.directory();
      } else if (options.directory) {
        base = options.directory;
      } else {
        const nav = (
          globalThis as Readonly<{
            navigator?: Readonly<{
              storage?: Readonly<{
                getDirectory?: () => Promise<OpfsDirectoryHandleLike>;
              }>;
            }>;
          }>
        ).navigator;

        if (!nav?.storage?.getDirectory) {
          throw new LocalSyncError(
            'storage-error',
            'Origin Private File System (OPFS) is unavailable in this runtime.'
          );
        }
        base = await nav.storage.getDirectory();
      }

      if (rootName !== undefined && rootName.length > 0) {
        return base.getDirectoryHandle(encodeOpfsSegment(rootName), {
          create: true,
        });
      }

      return base;
    })().catch((error: unknown) => {
      rootPromise = null;
      throw error;
    });

    return rootPromise;
  };

  const navigateDirectory = async (
    segments: StorageKey,
    create: boolean
  ): Promise<OpfsDirectoryHandleLike | null> => {
    let dir = await getRoot();

    for (const segment of segments) {
      try {
        dir = await dir.getDirectoryHandle(encodeOpfsSegment(segment), {
          create,
        });
      } catch (error) {
        if (!create && isNotFoundError(error)) return null;
        throw error;
      }
    }

    return dir;
  };

  const walkRange = async (
    dir: OpfsDirectoryHandleLike,
    prefix: readonly string[],
    out: Array<Readonly<{ encoded: string; chunk: StorageChunk }>>
  ): Promise<void> => {
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'file' && name === OPFS_LEAF_FILE) {
        if (prefix.length === 0) continue;
        try {
          const file = await handle.getFile();
          const buf = await file.arrayBuffer();
          const key = Object.freeze([...prefix]);

          out.push({
            chunk: Object.freeze({ data: copyBytes(new Uint8Array(buf)), key }),
            encoded: encodeStorageKey(key),
          });
        } catch (error) {
          if (isNotFoundError(error)) continue;
          throw error;
        }
      } else if (handle.kind === 'directory') {
        const decoded = decodeOpfsSegment(name);

        if (decoded === null) continue;
        await walkRange(handle, [...prefix, decoded], out);
      }
    }
  };

  return Object.freeze({
    load: async (key) => {
      assertValidKey(key, false);
      const dir = await navigateDirectory(key, false);

      if (!dir) return null;
      try {
        const fileHandle = await dir.getFileHandle(OPFS_LEAF_FILE, {
          create: false,
        });
        const file = await fileHandle.getFile();
        const buf = await file.arrayBuffer();

        return copyBytes(new Uint8Array(buf));
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },
    loadRange: async (keyPrefix) => {
      assertValidKey(keyPrefix, true);
      const dir = await navigateDirectory(keyPrefix, false);

      if (!dir) return Object.freeze([]);
      const collected: Array<
        Readonly<{ encoded: string; chunk: StorageChunk }>
      > = [];

      await walkRange(dir, keyPrefix, collected);
      collected.sort((a, b) =>
        a.encoded < b.encoded ? -1 : a.encoded > b.encoded ? 1 : 0
      );

      return Object.freeze(collected.map((item) => item.chunk));
    },
    remove: async (key) => {
      assertValidKey(key, false);
      const encodedKey = encodeStorageKey(key);

      await serializeKey(encodedKey, async () => {
        const dir = await navigateDirectory(key, false);

        if (!dir) return;
        try {
          await dir.removeEntry(OPFS_LEAF_FILE, { recursive: false });
        } catch (error) {
          if (isNotFoundError(error)) return;
          throw error;
        }
      });
    },
    removeRange: async (keyPrefix) => {
      assertValidKey(keyPrefix, true);
      if (keyPrefix.length === 0) {
        const root = await getRoot();
        const names: string[] = [];

        for await (const [name] of root.entries()) {
          names.push(name);
        }
        for (const name of names) {
          try {
            await root.removeEntry(name, { recursive: true });
          } catch (error) {
            if (!isNotFoundError(error)) throw error;
          }
        }

        return;
      }

      const parentDir = await navigateDirectory(keyPrefix.slice(0, -1), false);

      if (!parentDir) return;
      const lastSegment = keyPrefix.at(-1);

      if (lastSegment === undefined) return;
      const lastEncoded = encodeOpfsSegment(lastSegment);

      try {
        await parentDir.removeEntry(lastEncoded, { recursive: true });
      } catch (error) {
        if (isNotFoundError(error)) return;
        throw error;
      }
    },
    save: async (key, data) => {
      assertValidKey(key, false);
      const encodedKey = encodeStorageKey(key);
      const payload = copyBytes(data);

      await serializeKey(encodedKey, async () => {
        const dir = await navigateDirectory(key, true);

        if (!dir) {
          throw new LocalSyncError(
            'storage-error',
            'Failed to create OPFS directory.'
          );
        }
        const fileHandle = await dir.getFileHandle(OPFS_LEAF_FILE, {
          create: true,
        });
        const writable = await fileHandle.createWritable();

        let wroteOk = false;

        try {
          await writable.write(payload);
          wroteOk = true;
        } catch (error) {
          if (typeof writable.abort === 'function') {
            try {
              await writable.abort();
            } catch {
              // Preserve original write failure.
            }
          }
          throw error;
        } finally {
          if (wroteOk) {
            await writable.close();
          }
        }
      });
    },
  });
};

/** Parameter value bound into `SqliteStorageDriver` statements. */
export type SqliteStorageParam = Uint8Array | number | string | null;

/** Row returned by `SqliteStorageDriver.query`. */
export type SqliteStorageRow = Readonly<{
  data: Uint8Array;
  storage_key: string;
}>;

/** Runtime-neutral SQLite port compatible with `better-sqlite3`, `bun:sqlite`, `expo-sqlite`, DO SQLite, and `wa-sqlite`. */
export type SqliteStorageDriver = Readonly<{
  /** Optional driver teardown invoked when closing a leader-owned `sqliteStorageAdapter`. */
  close?: () => Promise<void> | void;
  exec: (
    sql: string,
    params?: readonly SqliteStorageParam[]
  ) => Promise<void> | void;
  query: (
    sql: string,
    params?: readonly SqliteStorageParam[]
  ) => Promise<readonly SqliteStorageRow[]> | readonly SqliteStorageRow[];
}>;

/** Options for `sqliteStorageAdapter`. */
export type SqliteStorageOptions = Readonly<{
  tableName?: string;
}>;

/**
 * Creates a runtime-neutral lock-free SQLite `StorageAdapter` using `COLLATE BINARY`
 * range comparisons (`>= ? AND < ?`, never `LIKE`) and strict identifier validation.
 */
export const sqliteStorageAdapter = (
  driver: SqliteStorageDriver,
  options: SqliteStorageOptions = {}
): StorageAdapter & Readonly<{ close: () => Promise<void> }> => {
  const tableName = options.tableName ?? 'local_sync_chunks';

  if (!SQLITE_TABLE_PATTERN.test(tableName)) {
    throw new LocalSyncError(
      'invalid-storage-key',
      `Invalid SQLite tableName "${tableName}": expected identifier matching ${SQLITE_TABLE_PATTERN.source}.`
    );
  }

  let initPromise: Promise<void> | null = null;
  const ensureTable = (): Promise<void> => {
    if (!initPromise) {
      initPromise = Promise.resolve(
        driver.exec(
          `CREATE TABLE IF NOT EXISTS "${tableName}" (storage_key TEXT PRIMARY KEY COLLATE BINARY, data BLOB NOT NULL)`
        )
      ).catch((error: unknown) => {
        initPromise = null;
        throw error;
      });
    }

    return initPromise;
  };

  return Object.freeze({
    close: async () => {
      await driver.close?.();
    },
    load: async (key) => {
      assertValidKey(key, false);
      await ensureTable();
      const rows = await driver.query(
        `SELECT storage_key, data FROM "${tableName}" WHERE storage_key = ? LIMIT 1`,
        [encodeStorageKey(key)]
      );
      const row = rows[0];

      return row ? toUint8Array(row.data) : null;
    },
    loadRange: async (keyPrefix) => {
      assertValidKey(keyPrefix, true);
      await ensureTable();
      const bounds = storageKeyPrefixBounds(keyPrefix);
      const rows =
        bounds === null
          ? await driver.query(
              `SELECT storage_key, data FROM "${tableName}" ORDER BY storage_key ASC`
            )
          : await driver.query(
              `SELECT storage_key, data FROM "${tableName}" WHERE storage_key >= ? AND storage_key < ? ORDER BY storage_key ASC`,
              [bounds.start, bounds.end]
            );

      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            data: toUint8Array(row.data),
            key: decodeStorageKey(row.storage_key),
          })
        )
      );
    },
    remove: async (key) => {
      assertValidKey(key, false);
      await ensureTable();
      await driver.exec(`DELETE FROM "${tableName}" WHERE storage_key = ?`, [
        encodeStorageKey(key),
      ]);
    },
    removeRange: async (keyPrefix) => {
      assertValidKey(keyPrefix, true);
      await ensureTable();
      const bounds = storageKeyPrefixBounds(keyPrefix);

      if (bounds === null) {
        await driver.exec(`DELETE FROM "${tableName}"`);

        return;
      }
      await driver.exec(
        `DELETE FROM "${tableName}" WHERE storage_key >= ? AND storage_key < ?`,
        [bounds.start, bounds.end]
      );
    },
    save: async (key, data) => {
      assertValidKey(key, false);
      await ensureTable();
      await driver.exec(
        `INSERT INTO "${tableName}" (storage_key, data) VALUES (?, ?) ON CONFLICT(storage_key) DO UPDATE SET data = excluded.data`,
        [encodeStorageKey(key), copyBytes(data)]
      );
    },
  });
};
