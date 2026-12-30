import type { Part } from './pages';

/** What a store holds: a checkpoint in pages, and one record for each thing that happened after it. */
export interface Image {
  readonly head: Uint8Array;
  readonly parts: ReadonlyMap<number, Uint8Array>;
  readonly log: readonly Uint8Array[];
  /** Undo history, as the kernel wrote it. */
  readonly history?: string | undefined;
}
/** What one write changes. All of it takes effect together, or none of it. */
export interface Batch {
  /** Starts from nothing: pages, records and history of before go away. */
  readonly isFresh?: boolean;
  readonly head?: Uint8Array;
  readonly added?: readonly Part[];
  readonly dropped?: readonly number[];
  /** How many of the oldest records go. */
  readonly trimmed?: number;
  /** Records that go to the end of the log. */
  readonly log?: readonly Uint8Array[];
  readonly history?: string;
}
/**
 * Where a copy keeps its document between visits. Writes take effect in the order of the calls. After a lost write the
 * store takes no more of them, because they would build on something that is not there. The last whole image stays.
 */
export interface Store {
  /** What earlier visits left, or null. */
  load(): Promise<Image | null>;
  write(batch: Batch): void;
  /** Settles once every write so far is on disk. Rejects with a `StoreError` when one of them is lost, now or before. */
  saved(): Promise<void>;
  /** Waits for every write and lets go of the store. Rejects as `saved` does. */
  close(): Promise<void>;
}
/** A write did not reach the disk. `cause` says why. */
export class StoreError extends Error {
  override name = 'StoreError';
  constructor(cause: unknown) {
    super('A write to the store was lost', { cause });
  }
}

export interface MemoryStore extends Store {
  /** A copy of what it holds. */
  readonly image: Image | null;
  /** Bytes given to it so far. */
  readonly written: number;
}
/** A store for tests, and for a room whose host already holds messages back until its own storage is safe. */
export function memoryStore(from: Image | null = null): MemoryStore {
  let head = from?.head;
  let parts = new Map(from?.parts);
  let log = [...(from?.log ?? [])];
  let history = from?.history;
  let written = 0;
  const done = Promise.resolve();
  const image = (): Image | null =>
    head ? { head, parts: new Map(parts), log: [...log], history } : null;
  return {
    get image() {
      return image();
    },
    get written() {
      return written;
    },
    load: () => Promise.resolve(image()),
    write(batch) {
      const { isFresh, added = [], dropped = [], trimmed = 0 } = batch;
      if (isFresh) {
        [head, parts, log, history] = [undefined, new Map(), [], undefined];
      }
      head = batch.head ?? head;
      for (const id of dropped) parts.delete(id);
      for (const [id, bytes] of added) parts.set(id, bytes);
      if (trimmed) log.splice(0, trimmed);
      log.push(...(batch.log ?? []));
      history = batch.history ?? history;
      written += sizeOf(batch);
    },
    saved: () => done,
    close: () => done,
  };
}
const sizeOf = ({ head, added = [], log = [], history = '' }: Batch): number =>
  (head?.length ?? 0) +
  added.reduce((size, [, bytes]) => size + bytes.length, 0) +
  log.reduce((size, record) => size + record.length, 0) +
  history.length;
