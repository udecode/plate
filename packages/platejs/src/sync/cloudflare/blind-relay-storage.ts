import type { RelayList, RelayStore } from '../e2ee/blind-relay-core';
import type { RoomStorage, SqlValue } from './durable-object';

const tableName = '_blind_relay_chunks';
const partsTableName = `${tableName}_parts`;
/** A cell can have 2 MB at most. */
const CELL = 1_500_000;
/** Logs of an older format have another name, and stay where they are. */
const NAME = 'blind-relay.3';
/** Rows that one look at the table can bring. */
const ROWS = 256;

const prefixOf = (list: RelayList) => `${NAME}\u001F${list}\u001F`;
const keyOf = (list: RelayList, number: number) =>
  prefixOf(list) + String(number).padStart(12, '0');
const nameKeyOf = (list: RelayList, name: string) =>
  `${NAME}\u001F${list}-names\u001F${name}`;
const keyIn = (value: SqlValue | undefined): string => {
  if (typeof value === 'string') return value;
  throw new TypeError('Not a key of a relay');
};
const numberOf = (key: string) => Number(key.split('\u001F').at(-1));
const textOf = (cells: ReadonlyArray<SqlValue | undefined>) => {
  const decoder = new TextDecoder();
  const parts = cells.map((cell) => {
    if (!(cell instanceof ArrayBuffer || cell instanceof Uint8Array)) {
      throw new TypeError('Not a cell of a relay');
    }
    return decoder.decode(cell, { stream: true });
  });
  return parts.join('') + decoder.decode();
};

function openTables({ sql }: RoomStorage): void {
  const columnsOf = (query: string) =>
    new Set(
      sql
        .exec(query)
        .toArray()
        .map(({ name }) => name)
    );
  sql.exec(
    `CREATE TABLE IF NOT EXISTS "${tableName}" (storage_key TEXT PRIMARY KEY COLLATE BINARY, data BLOB NOT NULL, is_chunked INTEGER NOT NULL DEFAULT 0)`
  );
  if (!columnsOf(`PRAGMA table_info("${tableName}")`).has('is_chunked')) {
    sql.exec(
      `ALTER TABLE "${tableName}" ADD COLUMN is_chunked INTEGER NOT NULL DEFAULT 0`
    );
  }
  sql.exec(
    `CREATE TABLE IF NOT EXISTS "${partsTableName}" (storage_key TEXT NOT NULL COLLATE BINARY, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (storage_key, part))`
  );
  if (columnsOf(`PRAGMA table_info("${partsTableName}")`).has('part_idx')) {
    sql.exec(`ALTER TABLE "${partsTableName}" RENAME COLUMN part_idx TO part`);
  }
}

/** Keeps the sealed log of one document in the database of its Durable Object. */
export function sqliteRelayStore(storage: RoomStorage): RelayStore {
  const { sql } = storage;
  openTables(storage);
  const edge = (list: RelayList, order: 'ASC' | 'DESC') => {
    const [row] = sql
      .exec(
        `SELECT storage_key FROM "${tableName}" WHERE storage_key > ? AND storage_key < ? ORDER BY storage_key ${order} LIMIT 1`,
        prefixOf(list),
        `${prefixOf(list)}\uFFFF`
      )
      .toArray();
    return row ? numberOf(keyIn(row.storage_key)) : null;
  };
  const textAt = (key: string, isChunked: boolean) => {
    const query = isChunked
      ? `SELECT data FROM "${partsTableName}" WHERE storage_key = ? ORDER BY part ASC`
      : `SELECT data FROM "${tableName}" WHERE storage_key = ?`;
    return textOf(
      sql
        .exec(query, key)
        .toArray()
        .map(({ data }) => data)
    );
  };
  return {
    ends: (list) => {
      const last = edge(list, 'DESC') ?? 0;
      return [edge(list, 'ASC') ?? last + 1, last];
    },
    read: (list, after, bytes) => {
      const found: Array<readonly [number, string]> = [];
      let size = 0;
      for (;;) {
        const from = found.at(-1)?.[0] ?? after;
        const rows = sql
          .exec(
            `SELECT storage_key, is_chunked, LENGTH(data) AS size FROM "${tableName}" WHERE storage_key > ? AND storage_key <= ? ORDER BY storage_key ASC LIMIT ${ROWS}`,
            keyOf(list, from),
            keyOf(list, from + ROWS)
          )
          .toArray();
        for (const row of rows) {
          const isChunked = Boolean(row.is_chunked);
          size += isChunked ? CELL : Number(row.size);
          if (found.length && size > bytes) return found;
          const key = keyIn(row.storage_key);
          found.push([numberOf(key), textAt(key, isChunked)]);
        }
        if (rows.length < ROWS) return found;
      }
    },
    find: (list, name) => {
      const [row] = sql
        .exec(
          `SELECT data FROM "${tableName}" WHERE storage_key = ?`,
          nameKeyOf(list, name)
        )
        .toArray();
      return row ? Number(textOf([row.data])) : null;
    },
    append: (list, number, text, name) => {
      const key = keyOf(list, number);
      const encoder = new TextEncoder();
      const data = encoder.encode(text);
      const parts = data.length > CELL ? Math.ceil(data.length / CELL) : 0;
      storage.transactionSync(() => {
        const add = (at: string, bytes: Uint8Array, isChunked = false) =>
          sql.exec(
            `INSERT INTO "${tableName}" (storage_key, data, is_chunked) VALUES (?, ?, ?)`,
            at,
            bytes,
            Number(isChunked)
          );
        add(key, parts ? new Uint8Array() : data, parts > 0);
        if (name !== undefined) {
          add(nameKeyOf(list, name), encoder.encode(String(number)));
        }
        for (let part = 0; part < parts; part += 1) {
          sql.exec(
            `INSERT INTO "${partsTableName}" (storage_key, part, data) VALUES (?, ?, ?)`,
            key,
            part,
            data.slice(part * CELL, (part + 1) * CELL)
          );
        }
      });
    },
    drop: (list, to) => {
      storage.transactionSync(() => {
        for (const table of [tableName, partsTableName]) {
          sql.exec(
            `DELETE FROM "${table}" WHERE storage_key > ? AND storage_key <= ?`,
            keyOf(list, 0),
            keyOf(list, to)
          );
        }
      });
    },
  };
}
