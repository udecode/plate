import { RELAY_NAMESPACE } from '../local/relay-compliance';
import {
  decodeStorageKey,
  encodeStorageKey,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  storageKeyPrefixBounds,
  validateStorageKey,
} from '../wire/storage-adapter';
import type { RoomStorage } from './platform';

const DEFAULT_TABLE_NAME = '_blind_relay_chunks';
const SQLITE_TABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const APPEND_ONLY_PART_BYTES = 2 * 1024 * 1024;
const LEGACY_CHUNKED_MAGIC = new Uint8Array([
  0x50, 0x4c, 0x43, 0x48, 0x4b, 0x31, 0x00, 0xff,
]);

/** Options for `appendOnlySqliteStorage`. */
export type AppendOnlySqliteStorageOptions = Readonly<{
  tableName?: string;
}>;

export const validateSqliteTableName = (tableName: string): void => {
  if (!SQLITE_TABLE_PATTERN.test(tableName)) {
    throw new Error(
      `Invalid SQLite tableName "${tableName}": expected ${SQLITE_TABLE_PATTERN.source}.`
    );
  }
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buf = new ArrayBuffer(bytes.byteLength);

  new Uint8Array(buf).set(bytes);

  return buf;
};

const toUint8Array = (value: unknown): Uint8Array => {
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value.byteLength);

    copy.set(value);

    return copy;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  if (ArrayBuffer.isView(value)) {
    const view = new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength
    );
    const copy = new Uint8Array(view.byteLength);

    copy.set(view);

    return copy;
  }
  throw new Error('Durable Object SQLite returned a non-binary BLOB payload.');
};

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
};

const isLegacyChunkedMarker = (data: Uint8Array): boolean =>
  data.byteLength === LEGACY_CHUNKED_MAGIC.byteLength &&
  bytesEqual(data, LEGACY_CHUNKED_MAGIC);

/**
 * Creates a Cloudflare Durable Object SQLite `StorageAdapter` for append-only
 * blind-relay epochs and chunked multi-part encrypted envelopes.
 */
export const appendOnlySqliteStorage = (
  storage: RoomStorage,
  options: AppendOnlySqliteStorageOptions = {}
): StorageAdapter => {
  const tableName = options.tableName ?? DEFAULT_TABLE_NAME;
  const partsTableName = `${tableName}_parts`;

  validateSqliteTableName(tableName);

  let initialized = false;
  const ensureTable = (): void => {
    if (initialized) return;
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${tableName}" (storage_key TEXT PRIMARY KEY COLLATE BINARY, data BLOB NOT NULL, is_chunked INTEGER NOT NULL DEFAULT 0)`
    );
    const cols = storage.sql
      .exec(`PRAGMA table_info("${tableName}")`)
      .toArray();

    if (!cols.some((col) => col.name === 'is_chunked')) {
      storage.sql.exec(
        `ALTER TABLE "${tableName}" ADD COLUMN is_chunked INTEGER NOT NULL DEFAULT 0`
      );
    }
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${partsTableName}" (storage_key TEXT NOT NULL COLLATE BINARY, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (storage_key, part))`
    );
    const partCols = storage.sql
      .exec(`PRAGMA table_info("${partsTableName}")`)
      .toArray();

    if (
      !partCols.some((col) => col.name === 'part') &&
      partCols.some((col) => col.name === 'part_idx')
    ) {
      storage.sql.exec(
        `ALTER TABLE "${partsTableName}" RENAME COLUMN part_idx TO part`
      );
    }
    initialized = true;
  };

  const assertKey = (key: StorageKey, allowEmpty: boolean): void => {
    validateStorageKey(key, allowEmpty);
  };

  const readEncodedSync = (encodedKey: string): Uint8Array | null => {
    const rows = storage.sql
      .exec(
        `SELECT data, is_chunked FROM "${tableName}" WHERE storage_key = ? LIMIT 1`,
        encodedKey
      )
      .toArray();
    const row = rows[0];

    if (!row) return null;
    const inline = toUint8Array(row.data);
    const flaggedChunked = row.is_chunked === 1;

    if (!flaggedChunked && !isLegacyChunkedMarker(inline)) {
      return inline;
    }

    const partRows = storage.sql
      .exec(
        `SELECT data FROM "${partsTableName}" WHERE storage_key = ? ORDER BY part ASC`,
        encodedKey
      )
      .toArray();

    // If not explicitly flagged chunked and no parts exist, this is a literal 8-byte payload.
    if (!flaggedChunked && partRows.length === 0) {
      return inline;
    }

    const parts = partRows.map((part) => toUint8Array(part.data));
    let total = 0;

    for (const part of parts) {
      total += part.byteLength;
    }

    const combined = new Uint8Array(total);
    let offset = 0;

    for (const part of parts) {
      combined.set(part, offset);
      offset += part.byteLength;
    }

    return combined;
  };

  const isShreddableDekKey = (key: StorageKey): boolean =>
    key.length === 7 &&
    key[0] === RELAY_NAMESPACE &&
    key[3] === 'deks' &&
    key[4].length > 0 &&
    key[5].length > 0 &&
    key[6].length > 0;

  const asAsync = <T>(fn: () => T): Promise<T> =>
    new Promise<T>((resolve) => {
      resolve(fn());
    });

  return Object.freeze({
    load: (key) =>
      asAsync(() => {
        assertKey(key, false);
        ensureTable();

        return readEncodedSync(encodeStorageKey(key));
      }),
    loadRange: (keyPrefix) =>
      asAsync(() => {
        assertKey(keyPrefix, true);
        ensureTable();
        const bounds = storageKeyPrefixBounds(keyPrefix);
        const rows =
          bounds === null
            ? storage.sql
                .exec(
                  `SELECT storage_key, data, is_chunked FROM "${tableName}" ORDER BY storage_key ASC`
                )
                .toArray()
            : storage.sql
                .exec(
                  `SELECT storage_key, data, is_chunked FROM "${tableName}" WHERE storage_key >= ? AND storage_key < ? ORDER BY storage_key ASC`,
                  bounds.start,
                  bounds.end
                )
                .toArray();

        const result: StorageChunk[] = [];

        for (const row of rows) {
          if (typeof row.storage_key !== 'string') continue;
          const storageKey = row.storage_key;
          const inline = toUint8Array(row.data);
          const data =
            row.is_chunked === 1 || isLegacyChunkedMarker(inline)
              ? (readEncodedSync(storageKey) ?? inline)
              : inline;

          result.push(
            Object.freeze({
              data,
              key: decodeStorageKey(storageKey),
            })
          );
        }

        return Object.freeze(result);
      }),
    remove: (key) =>
      asAsync(() => {
        assertKey(key, false);
        if (!isShreddableDekKey(key)) {
          throw new Error(
            'appendOnlySqliteStorage refuses deleting keys outside blind-relay DEK slots.'
          );
        }
        ensureTable();
        const encoded = encodeStorageKey(key);

        storage.transactionSync(() => {
          storage.sql.exec(
            `DELETE FROM "${partsTableName}" WHERE storage_key = ?`,
            encoded
          );
          storage.sql.exec(
            `DELETE FROM "${tableName}" WHERE storage_key = ?`,
            encoded
          );
        });
      }),
    removeRange: (keyPrefix) =>
      asAsync(() => {
        assertKey(keyPrefix, true);
        throw new Error(
          'appendOnlySqliteStorage refuses range deletions to preserve blind-relay immutability.'
        );
      }),
    save: (key, data) =>
      asAsync(() => {
        assertKey(key, false);
        ensureTable();
        const encoded = encodeStorageKey(key);
        const incoming = toUint8Array(data);
        const needsParts = incoming.byteLength > APPEND_ONLY_PART_BYTES;

        const mismatch = storage.transactionSync(() => {
          const existing = readEncodedSync(encoded);

          if (existing !== null) {
            return !bytesEqual(existing, incoming);
          }

          if (!needsParts) {
            storage.sql.exec(
              `INSERT INTO "${tableName}" (storage_key, data, is_chunked) VALUES (?, ?, 0)`,
              encoded,
              toArrayBuffer(incoming)
            );

            return false;
          }

          storage.sql.exec(
            `INSERT INTO "${tableName}" (storage_key, data, is_chunked) VALUES (?, ?, 1)`,
            encoded,
            new ArrayBuffer(0)
          );
          for (
            let offset = 0, partIdx = 0;
            offset < incoming.byteLength;
            offset += APPEND_ONLY_PART_BYTES, partIdx += 1
          ) {
            const end = Math.min(
              incoming.byteLength,
              offset + APPEND_ONLY_PART_BYTES
            );

            storage.sql.exec(
              `INSERT INTO "${partsTableName}" (storage_key, part, data) VALUES (?, ?, ?)`,
              encoded,
              partIdx,
              toArrayBuffer(incoming.subarray(offset, end))
            );
          }

          return false;
        });

        if (mismatch) {
          throw new Error(
            'appendOnlySqliteStorage refuses overwriting an existing key with different bytes.'
          );
        }
      }),
  });
};
