import type { StorageAdapter, StorageChunk, StorageKey } from '../e2ee/e2ee';

const keyStr = (k: StorageKey): string => JSON.stringify([...k]);
const isPrefix = (p: StorageKey, full: StorageKey): boolean =>
  p.length <= full.length && p.every((seg, i) => seg === full[i]);

/** Creates an in-memory `StorageAdapter` for tests and ephemeral local sync. */
export function memoryStorageAdapter(): StorageAdapter {
  const m = new Map<string, StorageChunk>();
  return {
    load: (k) => {
      const e = m.get(keyStr(k));
      return Promise.resolve(e ? new Uint8Array(e.data) : null);
    },
    loadRange: (p) => {
      const out: StorageChunk[] = [];
      for (const e of m.values()) {
        if (isPrefix(p, e.key)) {
          out.push({ data: new Uint8Array(e.data), key: e.key });
        }
      }
      return Promise.resolve(out);
    },
    remove: (k) => {
      m.delete(keyStr(k));
      return Promise.resolve();
    },
    removeRange: (p) => {
      for (const [k, e] of m) if (isPrefix(p, e.key)) m.delete(k);
      return Promise.resolve();
    },
    save: (k, d) => {
      m.set(keyStr(k), { data: new Uint8Array(d), key: [...k] });
      return Promise.resolve();
    },
  };
}

type EvTarget = {
  addEventListener: (t: string, fn: () => void, o?: { once?: boolean }) => void;
};
type IdbReq<T = unknown> = EvTarget & { error: unknown; result: T };
type IdbCur = {
  continue: () => void;
  delete?: () => IdbReq<undefined>;
  key: unknown;
  value: unknown;
};
type IdbStore = {
  delete: (k: string) => IdbReq<undefined>;
  get: (k: string) => IdbReq;
  openCursor: () => IdbReq<IdbCur | null>;
  put: (v: unknown, k: string) => IdbReq;
};
type IdbTx = EvTarget & {
  error: unknown;
  objectStore: (n: string) => IdbStore;
};
type IdbDb = {
  addEventListener?: EvTarget['addEventListener'];
  close?: () => void;
  createObjectStore: (n: string) => IdbStore;
  objectStoreNames: { contains: (n: string) => boolean };
  transaction: (n: string, m: 'readonly' | 'readwrite') => IdbTx;
  version?: number;
};

const toErr = (e: unknown, fb: string) =>
  e instanceof Error ? e : new Error(fb);
const errName = (e: unknown) =>
  typeof e === 'object' &&
  e !== null &&
  'name' in e &&
  typeof e.name === 'string'
    ? e.name
    : null;

function readRec(v: unknown): StorageChunk | null {
  if (typeof v !== 'object' || v === null) return null;
  const { data: r, key } = v as { data?: unknown; key?: unknown };
  if (!Array.isArray(key) || !key.every((p) => typeof p === 'string')) {
    return null;
  }
  const data =
    r instanceof Uint8Array
      ? new Uint8Array(r)
      : ArrayBuffer.isView(r)
        ? new Uint8Array(
            r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength)
          )
        : r instanceof ArrayBuffer
          ? new Uint8Array(r.slice(0))
          : null;
  return data ? { data, key: [...key] } : null;
}

/** Creates an IndexedDB-backed `StorageAdapter` with automatic in-memory fallback. */
export function indexedDbStorageAdapter(
  options?: string | Readonly<{ dbName?: string; storeName?: string }>
): StorageAdapter {
  const idb: { open: (n: string, v?: number) => IdbReq<IdbDb> } | null =
    typeof indexedDB !== 'undefined' && typeof indexedDB?.open === 'function'
      ? indexedDB
      : null;
  if (!idb) return memoryStorageAdapter();

  const dbName =
    typeof options === 'string' ? options : (options?.dbName ?? 'local-sync');
  const storeName =
    typeof options === 'object' && options !== null
      ? (options.storeName ?? 'kv')
      : 'kv';
  const once = { once: true };
  const on = (t: EvTarget, ev: string, fn: () => void) =>
    t.addEventListener(ev, fn, once);

  const openRaw = (ver?: number) =>
    new Promise<IdbDb>((resolve, reject) => {
      const req = ver === undefined ? idb.open(dbName) : idb.open(dbName, ver);
      on(req, 'upgradeneeded', () => {
        if (!req.result.objectStoreNames.contains(storeName)) {
          req.result.createObjectStore(storeName);
        }
      });
      on(req, 'success', () => resolve(req.result));
      on(req, 'error', () =>
        reject(toErr(req.error, `Open "${dbName}" failed`))
      );
    });

  let dbP: Promise<IdbDb> | null = null;
  const openDb = () => {
    if (!dbP) {
      const p = (async () => {
        for (let i = 0; i < 2; i += 1) {
          let db = await openRaw();
          if (!db.objectStoreNames.contains(storeName)) {
            const v =
              typeof db.version === 'number' &&
              Number.isFinite(db.version) &&
              db.version >= 1
                ? Math.floor(db.version)
                : 1;
            db.close?.();
            try {
              db = await openRaw(v + 1);
            } catch (error) {
              if (i === 0 && errName(error) === 'VersionError') continue;
              throw error;
            }
            if (!db.objectStoreNames.contains(storeName)) {
              db.close?.();
              throw new Error(`Missing store "${storeName}"`);
            }
          }
          const clr = () => {
            if (dbP === p) dbP = null;
          };
          if (db.addEventListener) {
            on(db as EvTarget, 'versionchange', () => {
              clr();
              db.close?.();
            });
            on(db as EvTarget, 'close', clr);
          }
          return db;
        }
        throw new Error(`Open "${dbName}" failed`);
      })().catch((error: unknown) => {
        if (dbP === p) dbP = null;
        throw error;
      });
      dbP = p;
    }
    return dbP;
  };

  const txRun = <T>(
    mode: 'readonly' | 'readwrite',
    exec: (s: IdbStore, tx: IdbTx, res: (v: T) => void) => IdbReq
  ): Promise<T> => {
    const attempt = async (retry: boolean): Promise<T> => {
      const cur = openDb();
      const db = await cur;
      let tx: IdbTx;
      try {
        tx = db.transaction(storeName, mode);
      } catch (error) {
        const n = errName(error);
        if (retry && (n === 'InvalidStateError' || n === 'NotFoundError')) {
          if (dbP === cur) dbP = null;
          db.close?.();
          return attempt(false);
        }
        throw toErr(error, 'IndexedDB tx failed');
      }
      return new Promise<T>((resolve, reject) => {
        const req = exec(tx.objectStore(storeName), tx, resolve);
        const fail = (e: unknown) => reject(toErr(e, 'IndexedDB failed'));
        on(tx, 'abort', () => fail(tx.error));
        if (mode === 'readwrite') on(tx, 'error', () => fail(tx.error));
        on(req, 'error', () => fail(req.error));
      });
    };
    return attempt(true);
  };

  const walk = (
    s: IdbStore,
    prefix: StorageKey,
    onMatch: (cur: IdbCur, rec: StorageChunk) => void,
    onEnd?: () => void
  ) => {
    const req = s.openCursor();
    req.addEventListener('success', () => {
      const c = req.result;
      if (!c) {
        onEnd?.();
        return;
      }
      const r = readRec(c.value);
      if (r && isPrefix(prefix, r.key)) onMatch(c, r);
      c.continue();
    });
    return req;
  };

  const rw = (fn: (s: IdbStore) => IdbReq) =>
    txRun<void>('readwrite', (s, t, res) => {
      on(t, 'complete', () => res());
      return fn(s);
    });

  return {
    load: (k) =>
      txRun<Uint8Array | null>('readonly', (s, _t, res) => {
        const req = s.get(keyStr(k));
        on(req, 'success', () => res(readRec(req.result)?.data ?? null));
        return req;
      }),
    loadRange: (p) =>
      txRun<readonly StorageChunk[]>('readonly', (s, _t, res) => {
        const out: StorageChunk[] = [];
        return walk(
          s,
          p,
          (_c, r) => out.push(r),
          () => res(out)
        );
      }),
    remove: (k) => rw((s) => s.delete(keyStr(k))),
    removeRange: (p) =>
      rw((s) =>
        walk(s, p, (c) => {
          if (typeof c.delete === 'function') c.delete();
          else if (typeof c.key === 'string') s.delete(c.key);
        })
      ),
    save: (k, d) =>
      rw((s) => s.put({ data: new Uint8Array(d), key: [...k] }, keyStr(k))),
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
  const opener =
    'openStorage' in innerOrOptions &&
    typeof innerOrOptions.openStorage === 'function'
      ? innerOrOptions.openStorage
      : null;
  let inner: Promise<StorageAdapter> | StorageAdapter | null = opener
    ? null
    : (innerOrOptions as StorageAdapter);
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = tail.then(fn);
    tail = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };
  const run = <R>(fn: (s: StorageAdapter) => Promise<R>): Promise<R> =>
    enqueue(() => {
      if (inner === null) {
        if (!opener) throw new Error('Missing storage adapter');
        inner = Promise.resolve(opener());
      }
      return Promise.resolve(inner).then(fn);
    });

  return {
    load: (k) => run((s) => s.load(k)),
    loadRange: (p) => run((s) => s.loadRange(p)),
    remove: (k) => run((s) => s.remove(k)),
    removeRange: (p) => run((s) => s.removeRange(p)),
    save: (k, d) => run((s) => s.save(k, d)),
  };
}
