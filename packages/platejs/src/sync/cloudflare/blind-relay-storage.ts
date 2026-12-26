import { cloneValue } from '../../core';
import {
  type BlindRelayStore,
  pad12,
  parseTailIndex,
} from '../e2ee/blind-relay-core';
import type {
  EncryptedEnvelope,
  KeyEpochRecord,
  StorageAdapter,
  StorageChunk,
  StorageKey,
} from '../e2ee/e2ee';
import { decodeUtf8, UTF8_ENCODER } from '../e2ee/utf8';
import {
  asAsync,
  createSqlAtomicRunner,
  type RoomStorage,
} from './sqlite-schema';

/** Minimal Durable Object key-value storage interface used by sync adapters. */
export interface DurableStorageLike {
  readonly delete?: (key: string) => Promise<boolean | void>;
  readonly get: <T>(key: string) => Promise<T | undefined>;
  readonly put: (key: string, value: unknown) => Promise<void>;
}

/** Options for `appendOnlySqliteStorage(storage, options)`. */
export type AppendOnlySqliteStorageOptions = Readonly<{ tableName?: string }>;

export const DEFAULT_TABLE = '_blind_relay_chunks';
const TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const PART_BYTES = 1_500_000;
const NS = 'blind-relay';

export const checkTable = (t: string) => {
  if (!TABLE_RE.test(t)) throw new Error(`Invalid SQLite tableName "${t}"`);
};

const checkKey = (k: StorageKey, allowEmpty: boolean) => {
  if (
    !Array.isArray(k) ||
    (!allowEmpty && !k.length) ||
    k.some((s) => typeof s !== 'string' || s.includes('\0'))
  ) {
    throw new TypeError('Invalid StorageKey');
  }
};

const encKey = (k: StorageKey): string =>
  k.map(encodeURIComponent).join('\u001F');
const decKey = (s: string): StorageKey =>
  s ? s.split('\u001F').map(decodeURIComponent) : [];
const toBuf = (b: Uint8Array): ArrayBuffer => {
  const out = new ArrayBuffer(b.byteLength);
  new Uint8Array(out).set(b);
  return out;
};
const toU8 = (v: unknown): Uint8Array => {
  if (v instanceof Uint8Array) return new Uint8Array(v);
  if (v instanceof ArrayBuffer) return new Uint8Array(v.slice(0));
  if (ArrayBuffer.isView(v)) {
    return new Uint8Array(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  }
  throw new Error('Non-binary BLOB');
};
const bytesEq = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

function ensureTables(
  sql: RoomStorage['sql'],
  tableName: string,
  partsTableName: string
): void {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS "${tableName}" (storage_key TEXT PRIMARY KEY COLLATE BINARY, data BLOB NOT NULL, is_chunked INTEGER NOT NULL DEFAULT 0)`
  );
  if (
    !sql
      .exec(`PRAGMA table_info("${tableName}")`)
      .toArray()
      .some((c) => c.name === 'is_chunked')
  ) {
    sql.exec(
      `ALTER TABLE "${tableName}" ADD COLUMN is_chunked INTEGER NOT NULL DEFAULT 0`
    );
  }
  sql.exec(
    `CREATE TABLE IF NOT EXISTS "${partsTableName}" (storage_key TEXT NOT NULL COLLATE BINARY, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (storage_key, part))`
  );
  const cols = sql.exec(`PRAGMA table_info("${partsTableName}")`).toArray();
  if (
    !cols.some((c) => c.name === 'part') &&
    cols.some((c) => c.name === 'part_idx')
  ) {
    sql.exec(`ALTER TABLE "${partsTableName}" RENAME COLUMN part_idx TO part`);
  }
}

function readRowBlob(
  sql: RoomStorage['sql'],
  partsTableName: string,
  key: string,
  row: Record<string, unknown>
): Uint8Array {
  if (row.is_chunked !== 1) return toU8(row.data);
  const pRows = sql
    .exec(
      `SELECT data FROM "${partsTableName}" WHERE storage_key = ? ORDER BY part ASC`,
      key
    )
    .toArray();
  if (!pRows.length) throw new Error(`Corrupted chunked "${key}"`);
  const parts = pRows.map((p) => toU8(p.data));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  for (let i = 0, off = 0; i < parts.length; i += 1) {
    out.set(parts[i], off);
    off += parts[i].byteLength;
  }
  return out;
}

function readBlob(
  sql: RoomStorage['sql'],
  tableName: string,
  partsTableName: string,
  key: string
): Uint8Array | null {
  const row = sql
    .exec(
      `SELECT data, is_chunked FROM "${tableName}" WHERE storage_key = ? LIMIT 1`,
      key
    )
    .toArray()[0];
  if (!row) return null;
  return readRowBlob(sql, partsTableName, key, row);
}

function writeBlob(
  sql: RoomStorage['sql'],
  tableName: string,
  partsTableName: string,
  key: string,
  data: Uint8Array
): void {
  if (data.byteLength <= PART_BYTES) {
    sql.exec(
      `INSERT INTO "${tableName}" (storage_key, data, is_chunked) VALUES (?, ?, 0)`,
      key,
      toBuf(data)
    );
    return;
  }
  sql.exec(
    `INSERT INTO "${tableName}" (storage_key, data, is_chunked) VALUES (?, ?, 1)`,
    key,
    new ArrayBuffer(0)
  );
  for (
    let off = 0, idx = 0;
    off < data.byteLength;
    off += PART_BYTES, idx += 1
  ) {
    sql.exec(
      `INSERT INTO "${partsTableName}" (storage_key, part, data) VALUES (?, ?, ?)`,
      key,
      idx,
      toBuf(data.subarray(off, Math.min(data.byteLength, off + PART_BYTES)))
    );
  }
}

/**
 * Creates a strictly append-only `StorageAdapter` backed by Cloudflare Durable Object SQLite.
 */
export function appendOnlySqliteStorage(
  storage: RoomStorage,
  options?: AppendOnlySqliteStorageOptions
): StorageAdapter {
  const tbl = options?.tableName ?? DEFAULT_TABLE;
  const partsTbl = `${tbl}_parts`;
  checkTable(tbl);

  let ready = false;
  const atomic = createSqlAtomicRunner(storage, 'sp_append');
  const init = () => {
    if (!ready) {
      ensureTables(storage.sql, tbl, partsTbl);
      ready = true;
    }
  };
  const isDek = (k: StorageKey) =>
    k.length === 7 &&
    k[0] === NS &&
    k[3] === 'deks' &&
    Boolean(k[4] && k[5] && k[6]);

  return {
    load: (k) =>
      asAsync(() => {
        checkKey(k, false);
        init();
        return readBlob(storage.sql, tbl, partsTbl, encKey(k));
      }),
    loadRange: (prefix) =>
      asAsync(() => {
        checkKey(prefix, true);
        init();
        const base = prefix.length ? encKey(prefix) : null;
        const rows = (
          base === null
            ? storage.sql.exec(
                `SELECT storage_key, data, is_chunked FROM "${tbl}" ORDER BY storage_key ASC`
              )
            : storage.sql.exec(
                `SELECT storage_key, data, is_chunked FROM "${tbl}" WHERE storage_key >= ? AND storage_key < ? ORDER BY storage_key ASC`,
                base,
                `${base}\u001F\uFFFF`
              )
        ).toArray();
        const out: StorageChunk[] = [];
        for (const r of rows) {
          if (typeof r.storage_key !== 'string') continue;
          const key = decKey(r.storage_key);
          if (
            prefix.length &&
            (key.length < prefix.length || prefix.some((s, i) => key[i] !== s))
          ) {
            continue;
          }
          out.push({
            data: readRowBlob(storage.sql, partsTbl, r.storage_key, r),
            key,
          });
        }
        return out;
      }),
    remove: (k) =>
      asAsync(() => {
        checkKey(k, false);
        if (!isDek(k)) {
          throw new Error(
            'appendOnlySqliteStorage refuses deleting keys outside blind-relay DEK slots.'
          );
        }
        init();
        const ek = encKey(k);
        atomic(() => {
          storage.sql.exec(
            `DELETE FROM "${partsTbl}" WHERE storage_key = ?`,
            ek
          );
          storage.sql.exec(`DELETE FROM "${tbl}" WHERE storage_key = ?`, ek);
        });
      }),
    removeRange: (p) =>
      asAsync(() => {
        checkKey(p, true);
        throw new Error('appendOnlySqliteStorage refuses range deletions');
      }),
    save: (k, d) =>
      asAsync(() => {
        checkKey(k, false);
        init();
        const ek = encKey(k);
        const incoming = toU8(d);
        const mismatch = atomic(() => {
          const ex = readBlob(storage.sql, tbl, partsTbl, ek);
          if (ex !== null) return !bytesEq(ex, incoming);
          writeBlob(storage.sql, tbl, partsTbl, ek, incoming);
          return false;
        });
        if (mismatch) {
          throw new Error(
            'appendOnlySqliteStorage refuses overwriting existing key'
          );
        }
      }),
  };
}

export function createSqliteRelayStore(
  storage: Pick<RoomStorage, 'sql' | 'transactionSync'>,
  tbl: string,
  initRoom: string
): BlindRelayStore {
  const partsTbl = `${tbl}_parts`;
  const atomic = createSqlAtomicRunner(storage, 'sp_relay');
  const ready = new Set<string>();
  let tablesOk = false;

  const ensureRoom = (room: string) => {
    if (!tablesOk) {
      ensureTables(storage.sql, tbl, partsTbl);
      tablesOk = true;
    }
    if (ready.has(room)) return;
    const base = encKey([NS, room]);
    const hasRows =
      storage.sql
        .exec(
          `SELECT 1 FROM "${tbl}" WHERE storage_key >= ? AND storage_key < ? LIMIT 1`,
          `${base}\u001F`,
          `${base}\u001F\uFFFF`
        )
        .toArray().length > 0;
    if (!hasRows) {
      const legacy = new Set(
        storage.sql
          .exec(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('blind_relay_epochs', 'blind_relay_envelopes')"
          )
          .toArray()
          .map((r) => (typeof r.name === 'string' ? r.name : ''))
      );
      if (legacy.size) {
        atomic(() => {
          for (const [src, col, kind] of [
            ['blind_relay_epochs', 'idx', 'epochs'],
            ['blind_relay_envelopes', 'seq', 'envelopes'],
          ] as const) {
            if (!legacy.has(src)) continue;
            for (const r of storage.sql
              .exec(
                `SELECT ${col} AS num, payload FROM ${src} WHERE room_id = ? ORDER BY ${col} ASC`,
                room
              )
              .toArray()) {
              if (
                typeof r.num !== 'number' ||
                !Number.isSafeInteger(r.num) ||
                r.num <= 0 ||
                typeof r.payload !== 'string'
              ) {
                continue;
              }
              const ek = encKey([NS, room, kind, pad12(r.num)]);
              if (readBlob(storage.sql, tbl, partsTbl, ek) === null) {
                writeBlob(
                  storage.sql,
                  tbl,
                  partsTbl,
                  ek,
                  UTF8_ENCODER.encode(r.payload)
                );
              }
            }
          }
        });
      }
    }
    ready.add(room);
  };
  ensureRoom(initRoom);

  const queryRows = (
    room: string,
    kind: 'envelopes' | 'epochs',
    lower: string,
    lim?: number
  ) => {
    const upper = `${encKey([NS, room, kind])}\u001F\uFFFF`;
    return (
      lim !== undefined
        ? storage.sql.exec(
            `SELECT storage_key, data, is_chunked FROM "${tbl}" WHERE storage_key > ? AND storage_key < ? ORDER BY storage_key ASC LIMIT ?`,
            lower,
            upper,
            lim
          )
        : storage.sql.exec(
            `SELECT storage_key, data, is_chunked FROM "${tbl}" WHERE storage_key > ? AND storage_key < ? ORDER BY storage_key ASC`,
            lower,
            upper
          )
    ).toArray();
  };

  const appendKind = (
    room: string,
    kind: 'envelopes' | 'epochs',
    raw: string
  ) => {
    ensureRoom(room);
    const base = encKey([NS, room, kind]);
    const bytes = UTF8_ENCODER.encode(raw);
    return atomic(() => {
      const last = storage.sql
        .exec(
          `SELECT storage_key FROM "${tbl}" WHERE storage_key >= ? AND storage_key < ? ORDER BY storage_key DESC LIMIT 1`,
          `${base}\u001F`,
          `${base}\u001F\uFFFF`
        )
        .toArray()[0];
      const next =
        (typeof last?.storage_key === 'string'
          ? parseTailIndex(decKey(last.storage_key))
          : 0) + 1;
      writeBlob(
        storage.sql,
        tbl,
        partsTbl,
        encKey([NS, room, kind, pad12(next)]),
        bytes
      );
      return next;
    });
  };

  return {
    appendEnvelope: (r, _e, raw) =>
      asAsync(() => appendKind(r, 'envelopes', raw)),
    appendEpoch: (r, _e, raw) =>
      asAsync(() => {
        appendKind(r, 'epochs', raw);
      }),
    readEnvelopes: (r, after, lim) =>
      asAsync(() => {
        ensureRoom(r);
        const lower = after
          ? encKey([NS, r, 'envelopes', pad12(after)])
          : `${encKey([NS, r, 'envelopes'])}\u001F`;
        const rows = queryRows(
          r,
          'envelopes',
          lower,
          lim !== undefined ? lim + 1 : undefined
        );
        const hasMore = lim !== undefined && rows.length > lim;
        const n = lim !== undefined ? Math.min(rows.length, lim) : rows.length;
        const envelopes: Array<
          Readonly<{ envelope: EncryptedEnvelope; seq: number }>
        > = [];
        for (let i = 0; i < n; i += 1) {
          const row = rows[i];
          if (typeof row.storage_key === 'string') {
            envelopes.push({
              envelope: JSON.parse(
                decodeUtf8(
                  readRowBlob(storage.sql, partsTbl, row.storage_key, row)
                )
              ) as EncryptedEnvelope,
              seq: parseTailIndex(decKey(row.storage_key)),
            });
          }
        }
        return { envelopes, hasMore };
      }),
    readEpochs: (r) =>
      asAsync(() => {
        ensureRoom(r);
        return queryRows(r, 'epochs', `${encKey([NS, r, 'epochs'])}\u001F`)
          .filter((row) => typeof row.storage_key === 'string')
          .map(
            (row) =>
              JSON.parse(
                decodeUtf8(
                  readRowBlob(
                    storage.sql,
                    partsTbl,
                    row.storage_key as string,
                    row
                  )
                )
              ) as KeyEpochRecord
          );
      }),
  };
}

export const hasSqlRelayStorage = (
  s: unknown
): s is Pick<RoomStorage, 'sql' | 'transactionSync'> =>
  typeof s === 'object' &&
  s !== null &&
  typeof (s as { sql?: { exec?: unknown } }).sql?.exec === 'function';

export const hasKvRelayStorage = (s: unknown): s is DurableStorageLike =>
  typeof s === 'object' &&
  s !== null &&
  typeof (s as { get?: unknown }).get === 'function' &&
  typeof (s as { put?: unknown }).put === 'function';

export const isStorageAdapter = (v: unknown): v is StorageAdapter =>
  Boolean(v) &&
  typeof v === 'object' &&
  ['load', 'loadRange', 'remove', 'removeRange', 'save'].every(
    (m) => typeof (v as Record<string, unknown>)[m] === 'function'
  );

export function createKvRelayStore(
  storage: DurableStorageLike
): BlindRelayStore {
  type Meta = { epochCount: number; lastSeq: number };
  const k = (r: string, s: string) => `blind-relay:${r}:${s}`;
  const getMeta = async (r: string): Promise<Meta> =>
    (await storage.get<Meta>(k(r, 'meta'))) ?? { epochCount: 0, lastSeq: 0 };

  return {
    appendEnvelope: async (r, env) => {
      const m = await getMeta(r);
      const seq = m.lastSeq + 1;
      await storage.put(k(r, `env:${seq}`), { envelope: env, seq });
      await storage.put(k(r, 'meta'), {
        epochCount: m.epochCount,
        lastSeq: seq,
      });
      return seq;
    },
    appendEpoch: async (r, rec) => {
      const m = await getMeta(r);
      const idx = m.epochCount + 1;
      await storage.put(k(r, `epoch:${idx}`), rec);
      await storage.put(k(r, 'meta'), { epochCount: idx, lastSeq: m.lastSeq });
    },
    readEnvelopes: async (r, after, lim) => {
      const m = await getMeta(r);
      const out: Array<Readonly<{ envelope: EncryptedEnvelope; seq: number }>> =
        [];
      for (let s = after + 1; s <= m.lastSeq; s += 1) {
        const rec = await storage.get<{ envelope?: EncryptedEnvelope }>(
          k(r, `env:${s}`)
        );
        if (!rec?.envelope) continue;
        if (lim !== undefined && out.length >= lim) {
          return { envelopes: out, hasMore: true };
        }
        out.push({ envelope: cloneValue(rec.envelope), seq: s });
      }
      return { envelopes: out, hasMore: false };
    },
    readEpochs: async (r) => {
      const m = await getMeta(r);
      const out: KeyEpochRecord[] = [];
      for (let i = 1; i <= m.epochCount; i += 1) {
        const rec = await storage.get<KeyEpochRecord>(k(r, `epoch:${i}`));
        if (rec) out.push(cloneValue(rec));
      }
      return out;
    },
  };
}
