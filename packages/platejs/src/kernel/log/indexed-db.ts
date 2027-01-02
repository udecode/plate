import { must } from '../engine/model/loom-helpers';
import { type Batch, type Image, type Store, StoreError } from './store';

const NAMES = ['head', 'parts', 'log'];
const VERSION = 3;
/** A copy that owns its memory. IndexedDB would store the whole message that a page came in. */
const own = (bytes: Uint8Array): Uint8Array =>
  bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
const result = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => reject(must(request.error)));
  });
function opened(name: string): Promise<IDBDatabase> {
  const request = indexedDB.open(name, VERSION);
  request.addEventListener('upgradeneeded', () => {
    const db = request.result;
    for (const old of db.objectStoreNames) db.deleteObjectStore(old);
    for (const each of NAMES) db.createObjectStore(each);
  });
  return result(request);
}
export interface IndexedDBOptions {
  /** `strict` asks the browser to reach the disk before a write counts, which costs battery. */
  readonly durability?: IDBTransactionDurability;
}
/** A store in the browser. One copy of a document at a time may use it. */
export function indexedDBStore(
  name: string,
  { durability = 'strict' }: IndexedDBOptions = {}
): Store {
  /** The numbers of the oldest record and of the next one. */
  let first = 0;
  let next = 0;
  let lost: StoreError | null = null;
  let isClosed = false;
  const db = opened(name).then(async (open) => {
    open.addEventListener('versionchange', () => open.close());
    const keys = await result(
      open.transaction('log').objectStore('log').getAllKeys()
    );
    if (keys.length) [first, next] = [Number(keys[0]), Number(keys.at(-1)) + 1];
    return open;
  });
  const fail = (cause: unknown): never => {
    lost ??= cause instanceof StoreError ? cause : new StoreError(cause);
    throw lost;
  };
  const stores = (tx: IDBTransaction) =>
    NAMES.map((each) => tx.objectStore(each)) as [
      IDBObjectStore,
      IDBObjectStore,
      IDBObjectStore,
    ];
  function put(tx: IDBTransaction, batch: Batch): void {
    const { isFresh, head, added = [], dropped = [], trimmed = 0 } = batch;
    const [heads, parts, records] = stores(tx);
    if (isFresh) {
      for (const each of [heads, parts, records]) each.clear();
      first = next;
    }
    for (const id of dropped) parts.delete(id);
    for (const [id, bytes] of added) parts.put(own(bytes), id);
    if (trimmed && !isFresh) {
      records.delete(IDBKeyRange.bound(first, first + trimmed - 1));
      first += trimmed;
    }
    for (const record of batch.log ?? []) {
      records.put(own(record), next);
      next += 1;
    }
    if (head) heads.put(own(head), 'head');
    if (batch.history !== undefined) heads.put(batch.history, 'history');
  }
  // Writes of one task share a transaction. The browser runs transactions in the order they were opened.
  let queue: Batch[] = [];
  let last: Promise<void> = db.then(() => {}, fail);
  last.catch(() => {});
  let current: IDBTransaction | null = null;
  async function commit(before: Promise<void>): Promise<void> {
    const open = await db;
    if (lost) throw lost;
    const batches = queue;
    queue = [];
    const tx = open.transaction(NAMES, 'readwrite', { durability });
    let isOver = false;
    const done = new Promise<void>((resolve, reject) => {
      tx.addEventListener('complete', () => resolve());
      tx.addEventListener('abort', () => {
        isOver = true;
        reject(tx.error ?? new DOMException('Aborted', 'AbortError'));
      });
    });
    // The next transaction is open before this one ends. It must not count when this one is lost.
    current?.addEventListener('abort', () => isOver || tx.abort());
    current = tx;
    try {
      for (const batch of batches) put(tx, batch);
    } catch (error) {
      tx.abort();
      done.catch(() => {});
      throw error;
    }
    await Promise.all([before, done]);
  }
  return {
    async load(): Promise<Image | null> {
      const open = await db;
      const [heads, parts, records] = stores(open.transaction(NAMES));
      const [head, history, ids, bytes, log] = (await Promise.all(
        [
          heads.get('head'),
          heads.get('history'),
          parts.getAllKeys(),
          parts.getAll(),
          records.getAll(),
        ].map((req) => result(req as IDBRequest<unknown>))
      )) as [
        Uint8Array | undefined,
        string | undefined,
        IDBValidKey[],
        Uint8Array[],
        Uint8Array[],
      ];
      if (!head) return null;
      const pages = ids.map((id, i) => [Number(id), must(bytes[i])] as const);
      return { head, history, log, parts: new Map(pages) };
    },
    write(batch) {
      if (lost) return;
      if (isClosed) {
        lost = new StoreError('The store is closed');
        return;
      }
      if (queue.push(batch) > 1) return;
      last = commit(last).catch(fail);
      last.catch(() => {});
    },
    saved: () => (lost ? Promise.reject(lost) : last),
    async close() {
      isClosed = true;
      try {
        await last;
      } finally {
        const open = await db.catch(() => null);
        open?.close();
      }
    },
  };
}
