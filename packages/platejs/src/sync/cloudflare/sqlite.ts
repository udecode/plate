import { isUnwritten } from '../../kernel/log/store';
import { type Image, labelOf, type RoomStore, StoreError } from '../log';
import type { RoomStorage, SqlValue } from './durable-object';

/** Sync log store backed by a Durable Object SQLite database with synchronous image reads. */
export interface SqliteStore extends RoomStore {
  /** What it holds, at once. */
  read(): Image | null;
}
/** A cell can have 2 MB at most, and a page or a record can be larger. */
const CELL = 1_500_000;
/** The head begins with names, and they take less than this. */
const LABEL = 65_536;
type Kind = 'head' | 'part' | 'log' | 'history';

const bytesIn = (value: SqlValue | undefined): Uint8Array => {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new TypeError('Not a cell of a document');
};
function joined(cells: readonly Uint8Array[]): Uint8Array {
  const [first] = cells;
  if (first && cells.length === 1) return first;
  const all = new Uint8Array(
    cells.reduce((size, { length }) => size + length, 0)
  );
  let at = 0;
  for (const cell of cells) {
    all.set(cell, at);
    at += cell.length;
  }
  return all;
}

/**
 * Keeps a room in the database of its Durable Object. The platform holds messages back until what was written before
 * them is safe, so `saved` has nothing to wait for.
 */
export function sqliteStore(storage: RoomStorage): SqliteStore {
  const { sql } = storage;
  sql.exec(
    'CREATE TABLE IF NOT EXISTS sync_room (kind TEXT NOT NULL, id INTEGER NOT NULL, cell INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (kind, id, cell)) WITHOUT ROWID'
  );
  const edge = (order: 'ASC' | 'DESC') => {
    const [row] = sql
      .exec(
        `SELECT id FROM sync_room WHERE kind = 'log' ORDER BY id ${order} LIMIT 1`
      )
      .toArray();
    return row ? Number(row.id) : null;
  };
  /** The numbers of the oldest record and of the next one. */
  let first = edge('ASC') ?? 0;
  let next = (edge('DESC') ?? -1) + 1;
  let lost: StoreError | null = null;
  const remove = (kind: Kind, id: number) =>
    sql.exec('DELETE FROM sync_room WHERE kind = ? AND id = ?', kind, id);
  const put = (kind: Kind, id: number, bytes: Uint8Array) => {
    for (let cell = 0; cell === 0 || cell * CELL < bytes.length; cell += 1) {
      sql.exec(
        'INSERT INTO sync_room (kind, id, cell, bytes) VALUES (?, ?, ?, ?)',
        kind,
        id,
        cell,
        // A view on a larger buffer would bring all of it along.
        bytes.slice(cell * CELL, (cell + 1) * CELL)
      );
    }
  };
  const replace = (kind: Kind, id: number, bytes: Uint8Array) => {
    remove(kind, id);
    put(kind, id, bytes);
  };
  function read(): Image | null {
    const found: Record<Kind, Map<number, Uint8Array[]>> = {
      head: new Map(),
      part: new Map(),
      log: new Map(),
      history: new Map(),
    };
    const rows = sql.exec(
      'SELECT kind, id, bytes FROM sync_room ORDER BY kind, id, cell'
    );
    for (const { kind, id, bytes } of rows) {
      const items = found[kind as Kind];
      const cells = items.get(Number(id));
      if (cells) cells.push(bytesIn(bytes));
      else items.set(Number(id), [bytesIn(bytes)]);
    }
    const all = (kind: Kind) =>
      [...found[kind]].map(([id, cells]) => [id, joined(cells)] as const);
    const [head] = all('head');
    if (!head) return null;
    const [history] = all('history');
    return {
      head: head[1],
      parts: new Map(all('part')),
      log: all('log').map(([, record]) => record),
      history: history && new TextDecoder().decode(history[1]),
    };
  }
  const schemaNow = (): string | null => {
    const [row] = sql
      .exec(
        "SELECT substr(bytes, 1, ?) AS bytes FROM sync_room WHERE kind = 'head' AND id = 0 AND cell = 0",
        LABEL
      )
      .toArray();
    return row ? labelOf({ head: bytesIn(row.bytes) }).schema : null;
  };
  const store: SqliteStore = {
    read,
    load: () => Promise.resolve(read()),
    // Nothing else runs in the object between the look and the write.
    async swap(was, { parts, ...room }, schema) {
      if (!isUnwritten(read(), was)) return false;
      store.write({ ...room, added: [...parts], isFresh: true, schema });
      await store.saved();
      return true;
    },
    write({ isFresh, head, added = [], dropped = [], trimmed = 0, ...rest }) {
      if (lost) return;
      if (rest.schema && !isFresh) {
        const now = schemaNow();
        if (now && now !== rest.schema) {
          throw new StoreError('Another document is here now');
        }
      }
      const before = [first, next] as const;
      try {
        storage.transactionSync(() => {
          if (isFresh) {
            sql.exec('DELETE FROM sync_room');
            first = next;
          } else if (trimmed) {
            sql.exec(
              "DELETE FROM sync_room WHERE kind = 'log' AND id < ?",
              first + trimmed
            );
            first += trimmed;
          }
          for (const id of dropped) remove('part', id);
          for (const [id, bytes] of added) replace('part', id, bytes);
          for (const record of rest.log ?? []) {
            put('log', next, record);
            next += 1;
          }
          if (head) replace('head', 0, head);
          if (rest.history !== undefined) {
            replace('history', 0, new TextEncoder().encode(rest.history));
          }
        });
      } catch (error) {
        [first, next] = before;
        lost = new StoreError(error);
      }
    },
    saved: () => (lost ? Promise.reject(lost) : Promise.resolve()),
    close: () => (lost ? Promise.reject(lost) : Promise.resolve()),
  };
  return store;
}
