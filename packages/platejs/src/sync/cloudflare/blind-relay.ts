import { cloneValue } from '../../core';
import {
  BlindRelayCore,
  BlindRelayError,
  type BlindRelayStore,
  createMemoryRelayStore,
  createStorageAdapterRelayStore,
  decodeUtf8,
  mapRelayErrorToFailure,
  pad12,
  parseTailIndex,
  utf8ByteLength,
} from '../local/blind-relay-core';
import { UTF8_ENCODER } from '../local/crypto';
import {
  type BlindRelayEnvelopePage,
  type BlindRelayEpochResult,
  type BlindRelayPublishResult,
  type EncryptedEnvelope,
  type EnvelopeAuditMetadata,
  type KeyEpochId,
  type KeyEpochRecord,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  verifyKeyEpochGraph,
} from '../local/e2ee';
import type { DurableStorageLike } from './kv-adapter';
import {
  asAsync,
  createSqlAtomicRunner,
  type RoomSocket,
  type RoomState,
  type RoomStorage,
  type SqliteRoomStorage,
  sqliteStorage,
} from './sqlite';

/** WebSocket subprotocol identifier for the Cloudflare blind relay. */
export const BLIND_RELAY_PROTOCOL = 'blind-relay.2';

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;

const DEFAULT_TABLE = '_blind_relay_chunks';
const TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const PART_BYTES = 1_500_000;
const DEFAULT_MAX_REQ = 1024 * 1024 + 64 * 1024;
const NS = 'blind-relay';

type PublishReject = Extract<
  BlindRelayPublishResult,
  { readonly ok: false }
>['reason'];
type EpochReject = Extract<
  BlindRelayEpochResult,
  { readonly ok: false }
>['reason'];

class SessionError extends Error {
  readonly closeCode: 4001 | 4003;
  readonly httpStatus: 401 | 403;

  constructor(msg: string, forbidden = false) {
    super(msg);
    this.name = 'SessionError';
    this.httpStatus = forbidden ? 403 : 401;
    this.closeCode = forbidden ? 4003 : 4001;
  }
}

const isSessionErr = (e: unknown) => e instanceof SessionError;
const checkTable = (t: string) => {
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

function normalizeRoots(roots?: readonly string[]): readonly string[] {
  if (roots === undefined) return [];
  if (!Array.isArray(roots)) throw new TypeError('Invalid holdTrustRoots');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of roots) {
    if (typeof r !== 'string' || !r.trim()) {
      throw new TypeError('Invalid holdTrustRoots entry');
    }
    if (!seen.has(r)) {
      seen.add(r);
      out.push(r);
    }
  }
  return out;
}

const isAdapter = (v: unknown): v is StorageAdapter =>
  Boolean(v) &&
  typeof v === 'object' &&
  ['load', 'loadRange', 'remove', 'removeRange', 'save'].every(
    (m) => typeof (v as Record<string, unknown>)[m] === 'function'
  );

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

/** Options for 2-arg `appendOnlySqliteStorage(storage, options)`. */
export type AppendOnlySqliteStorageOptions = Readonly<{ tableName?: string }>;

/**
 * Creates a strictly append-only `StorageAdapter` backed by Cloudflare Durable Object SQLite
 * (2-arg form), or delegates to `sqliteStorage` when called with `(roomName, storage, options)`.
 */
export function appendOnlySqliteStorage(
  storage: RoomStorage,
  options?: AppendOnlySqliteStorageOptions
): StorageAdapter;
export function appendOnlySqliteStorage(
  roomName: string,
  storage: RoomStorage,
  options?: { readonly maxCellBytes?: number }
): SqliteRoomStorage;
export function appendOnlySqliteStorage(
  storageOrRoom: RoomStorage | string,
  optOrStorage?: AppendOnlySqliteStorageOptions | RoomStorage,
  third?: { readonly maxCellBytes?: number }
): SqliteRoomStorage | StorageAdapter {
  if (typeof storageOrRoom === 'string') {
    return sqliteStorage(storageOrRoom, optOrStorage as RoomStorage, third);
  }
  const storage = storageOrRoom;
  const tbl =
    (optOrStorage as AppendOnlySqliteStorageOptions | undefined)?.tableName ??
    DEFAULT_TABLE;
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

  const adapter: StorageAdapter = {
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
            'appendOnlySqliteStorage refuses deleting non-DEK keys'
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
  return adapter;
}

/** Request context supplied to `BlindRelayRoomHostOptions.authorize`. */
export interface BlindRelayAuthorizeContext {
  readonly docId: string;
  readonly documentId: string;
  readonly isWebSocketUpgrade: boolean;
  readonly request: Request;
  readonly spaceId: string;
  readonly token: string | null;
}

/** Session returned by `authorize` or passed to `BlindRelayRoomHost.accept`. */
export interface BlindRelayAuthorizedSession {
  readonly access?: 'edit' | 'read' | 'suggest';
  readonly actor?: string;
  readonly actorId?: string;
  readonly deviceId?: string;
  readonly exp?: number;
  readonly jti?: string;
  readonly role?: 'admin' | 'edit' | 'member' | 'read' | 'viewer';
  readonly roomId?: string;
}

/** Serialized session metadata attached to a hibernatable blind-relay socket. */
export interface BlindRelaySocketAttachment {
  readonly access?: 'edit' | 'read' | 'suggest';
  readonly actor?: string;
  readonly deviceId: string;
  readonly exp?: number;
  readonly jti?: string;
  readonly role: 'admin' | 'member' | 'viewer';
  readonly roomId: string;
}

/** Minimal socket accepted by `BlindRelayRoomHost.accept`. */
export interface BlindRelaySocketLike {
  close(code?: number, reason?: string): void;
  deserializeAttachment?(): unknown;
  send(message: string): void;
  serializeAttachment?(value: unknown): void;
}

/** Configuration options for creating a Cloudflare blind-relay room host. */
export interface BlindRelayRoomHostOptions {
  readonly allowBootstrapGenesis?: boolean;
  readonly allowedOrigins?:
    | readonly string[]
    | ((origin: string, request: Request) => boolean);
  readonly authorize?: (
    context: BlindRelayAuthorizeContext
  ) =>
    | BlindRelayAuthorizedSession
    | null
    | Promise<BlindRelayAuthorizedSession | null>;
  readonly docId?: string;
  readonly documentId?: string;
  readonly holdTrustRoots?: readonly string[];
  readonly isRevoked?: (jti: string) => boolean | Promise<boolean>;
  readonly maxConcurrentHeads?: number;
  readonly maxEnvelopeBytes?: number;
  readonly maxEpochBytes?: number;
  readonly maxPageLimit?: number;
  readonly maxRequestBytes?: number;
  readonly maxStaleEpochLag?: number;
  readonly roomId?: string;
  readonly spaceId?: string;
  readonly state?: RoomState;
  readonly storage?: DurableStorageLike | RoomStorage | StorageAdapter;
  readonly tableName?: string;
  readonly trustedGenesisEpochId?: KeyEpochId;
}

interface NormalizedSession {
  readonly actor: string;
  readonly canWrite: boolean;
  readonly deviceId: string;
  readonly exp?: number;
  readonly jti?: string;
  readonly role: 'admin' | 'member' | 'viewer';
  readonly roomId: string;
}

const isRoomState = (v: unknown): v is RoomState =>
  typeof v === 'object' &&
  v !== null &&
  'storage' in v &&
  'id' in v &&
  typeof (v as { acceptWebSocket?: unknown }).acceptWebSocket === 'function';
const hasSql = (
  s: unknown
): s is Pick<RoomStorage, 'sql' | 'transactionSync'> =>
  typeof s === 'object' &&
  s !== null &&
  typeof (s as { sql?: { exec?: unknown } }).sql?.exec === 'function';
const hasKv = (s: unknown): s is DurableStorageLike =>
  typeof s === 'object' &&
  s !== null &&
  typeof (s as { get?: unknown }).get === 'function' &&
  typeof (s as { put?: unknown }).put === 'function';

const canWriteSession = (s: BlindRelayAuthorizedSession): boolean =>
  (s.role !== undefined || s.access !== undefined) &&
  (s.role === undefined ||
    s.role === 'admin' ||
    s.role === 'member' ||
    s.role === 'edit') &&
  (s.access === undefined || s.access === 'edit' || s.access === 'suggest');

const normRole = (
  s: BlindRelayAuthorizedSession
): 'admin' | 'member' | 'viewer' =>
  !canWriteSession(s) ? 'viewer' : s.role === 'admin' ? 'admin' : 'member';

function createSqliteRelayStore(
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

function createKvRelayStore(storage: DurableStorageLike): BlindRelayStore {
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

const sendJson = (
  s: BlindRelaySocketLike,
  p: Readonly<Record<string, unknown>>
) => s.send(JSON.stringify(p));
const jsonRes = (body: unknown, status = 200) =>
  Response.json(body, { status });

/** Runtime Cloudflare Durable Object host for zero-knowledge E2EE blind relay rooms. */
export class BlindRelayRoomHost {
  readonly docId: string;
  readonly documentId: string;
  readonly holdTrustRoots: readonly string[];
  readonly roomId: string;
  readonly spaceId: string;

  readonly #allowedOrigins?: BlindRelayRoomHostOptions['allowedOrigins'];
  readonly #authorize?: BlindRelayRoomHostOptions['authorize'];
  readonly #boundDoc?: string;
  readonly #boundSpace?: string;
  readonly #closed = new WeakSet<BlindRelaySocketLike>();
  readonly #core: BlindRelayCore;
  readonly #isRevoked?: BlindRelayRoomHostOptions['isRevoked'];
  readonly #maxReq: number;
  readonly #sessions = new Map<BlindRelaySocketLike, NormalizedSession>();
  readonly #sockets = new Set<BlindRelaySocketLike>();
  readonly #state?: RoomState;
  readonly #store: BlindRelayStore;
  readonly #trustedGen?: KeyEpochId;

  constructor(options?: BlindRelayRoomHostOptions);
  constructor(state: RoomState, options?: BlindRelayRoomHostOptions);
  constructor(
    stateOrOpts?: BlindRelayRoomHostOptions | RoomState,
    maybeOpts?: BlindRelayRoomHostOptions
  ) {
    const state = isRoomState(stateOrOpts) ? stateOrOpts : stateOrOpts?.state;
    const opts = isRoomState(stateOrOpts)
      ? (maybeOpts ?? {})
      : (stateOrOpts ?? {});
    const tbl = opts.tableName ?? DEFAULT_TABLE;
    if (opts.tableName !== undefined) checkTable(opts.tableName);

    const room =
      opts.roomId ??
      opts.documentId ??
      state?.id?.name ??
      opts.docId ??
      'default';
    this.roomId = room;
    this.documentId = opts.documentId ?? room;
    this.docId = opts.docId ?? room;
    this.spaceId = opts.spaceId ?? 'default';
    this.holdTrustRoots = normalizeRoots(opts.holdTrustRoots);
    this.#state = state;
    this.#authorize = opts.authorize;
    this.#allowedOrigins = opts.allowedOrigins;
    this.#boundDoc = opts.docId ?? opts.documentId;
    this.#boundSpace = opts.spaceId;
    this.#isRevoked = opts.isRevoked;
    this.#trustedGen = opts.trustedGenesisEpochId;

    const raw = opts.storage ?? state?.storage;
    this.#store = hasSql(raw)
      ? createSqliteRelayStore(raw, tbl, room)
      : isAdapter(raw)
        ? createStorageAdapterRelayStore(raw)
        : hasKv(raw)
          ? createKvRelayStore(raw)
          : createMemoryRelayStore();

    this.#core = new BlindRelayCore({
      allowBootstrapGenesis: opts.allowBootstrapGenesis,
      maxConcurrentHeads: opts.maxConcurrentHeads,
      maxEnvelopeBytes: opts.maxEnvelopeBytes,
      maxEpochBytes: opts.maxEpochBytes,
      maxPageLimit: opts.maxPageLimit,
      maxStaleEpochLag: opts.maxStaleEpochLag,
      store: this.#store,
      trustedGenesisEpochId: opts.trustedGenesisEpochId,
    });
    this.#maxReq = Math.max(
      this.#core.maxEnvelopeBytes,
      opts.maxRequestBytes !== undefined &&
        Number.isFinite(opts.maxRequestBytes)
        ? Math.max(1, Math.floor(opts.maxRequestBytes))
        : DEFAULT_MAX_REQ
    );
  }

  #checkScope(spaceId: unknown, docId: unknown): void {
    if (
      (this.#boundSpace !== undefined && spaceId !== this.#boundSpace) ||
      (this.#boundDoc !== undefined && docId !== this.#boundDoc)
    ) {
      throw new BlindRelayError('Scope unauthorized', 'unauthorized');
    }
  }

  #evict(s: BlindRelaySocketLike, code?: number, reason?: string): void {
    this.#closed.add(s);
    this.#sockets.delete(s);
    this.#sessions.delete(s);
    try {
      s.serializeAttachment?.(null);
    } catch {
      // Ignore attachment clear errors.
    }
    if (code !== undefined) {
      try {
        s.close(code, reason);
      } catch {
        // Ignore close errors.
      }
    }
  }

  async #validateSession(
    session: BlindRelayAuthorizedSession,
    requireWrite: boolean
  ): Promise<NormalizedSession> {
    if (!session || typeof session !== 'object') {
      throw new SessionError('Authorized session required');
    }
    if (session.roomId !== undefined && session.roomId !== this.roomId) {
      throw new SessionError('Room mismatch', true);
    }
    if (
      session.exp !== undefined &&
      (typeof session.exp !== 'number' ||
        !Number.isFinite(session.exp) ||
        session.exp * 1000 <= Date.now())
    ) {
      throw new SessionError('Session expired');
    }
    if (this.#isRevoked) {
      if (typeof session.jti !== 'string' || !session.jti) {
        throw new SessionError('Missing jti');
      }
      let rev = false;
      try {
        rev = Boolean(await this.#isRevoked(session.jti));
      } catch {
        throw new SessionError('Revocation check failed');
      }
      if (rev) throw new SessionError('Token revoked');
    }
    const canWrite = canWriteSession(session);
    if (requireWrite && !canWrite) throw new SessionError('Write denied', true);
    return {
      actor: session.actor ?? session.actorId ?? session.deviceId ?? '',
      canWrite,
      deviceId: session.deviceId ?? session.actorId ?? session.actor ?? '',
      ...(session.exp !== undefined ? { exp: session.exp } : {}),
      ...(session.jti !== undefined ? { jti: session.jti } : {}),
      role: normRole(session),
      roomId: this.roomId,
    };
  }

  #readSession(s: BlindRelaySocketLike): NormalizedSession | null {
    if (this.#closed.has(s)) return null;
    const cached = this.#sessions.get(s);
    if (cached) return cached;
    const raw = s.deserializeAttachment?.() as
      | Partial<BlindRelaySocketAttachment>
      | null
      | undefined;
    if (!raw || typeof raw !== 'object' || raw.roomId !== this.roomId) {
      return null;
    }
    const role = normRole({
      ...(raw.access === 'edit' ||
      raw.access === 'read' ||
      raw.access === 'suggest'
        ? { access: raw.access }
        : {}),
      role: raw.role === 'admin' || raw.role === 'member' ? raw.role : 'viewer',
    });
    const meta: NormalizedSession = {
      actor: typeof raw.actor === 'string' ? raw.actor : (raw.deviceId ?? ''),
      canWrite: role !== 'viewer',
      deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
      ...(typeof raw.exp === 'number' ? { exp: raw.exp } : {}),
      ...(typeof raw.jti === 'string' ? { jti: raw.jti } : {}),
      role,
      roomId: this.roomId,
    };
    this.#sessions.set(s, meta);
    return meta;
  }

  #collectSockets(includeUnattached: boolean): Set<BlindRelaySocketLike> {
    const out = new Set<BlindRelaySocketLike>();
    const add = (s: BlindRelaySocketLike) => {
      if (
        !this.#closed.has(s) &&
        (includeUnattached || this.#sockets.has(s) || this.#readSession(s))
      ) {
        out.add(s);
      }
    };
    for (const s of this.#sockets) add(s);
    for (const s of this.#state?.getWebSockets?.() ?? []) add(s);
    return out;
  }

  async #scheduleAlarm(): Promise<void> {
    const st = this.#state?.storage;
    if (!st || typeof st.setAlarm !== 'function') return;
    const now = Date.now();
    let earliest = Number.POSITIVE_INFINITY;
    for (const s of this.#collectSockets(false)) {
      const exp = this.#readSession(s)?.exp;
      if (exp !== undefined && Number.isFinite(exp)) {
        const ms = exp * 1000;
        if (ms > now && ms < earliest) earliest = ms;
      }
    }
    if (!Number.isFinite(earliest)) return;
    const cur = typeof st.getAlarm === 'function' ? await st.getAlarm() : null;
    if (cur !== null && cur > now && cur <= earliest) return;
    await st.setAlarm(earliest);
  }

  async #visitSockets(
    includeUnattached: boolean,
    expiredCode: number,
    onValid?: (s: BlindRelaySocketLike) => void
  ): Promise<void> {
    const now = Date.now();
    for (const s of this.#collectSockets(includeUnattached)) {
      const m = this.#readSession(s);
      if (!m || m.roomId !== this.roomId) {
        this.#evict(
          s,
          includeUnattached ? 4001 : undefined,
          includeUnattached ? 'Unauthorized socket.' : undefined
        );
      } else if (
        m.exp !== undefined &&
        (!Number.isFinite(m.exp) || m.exp * 1000 <= now)
      ) {
        this.#evict(s, expiredCode, 'Session expired.');
      } else if (this.#isRevoked) {
        let rev = !m.jti;
        if (!rev && m.jti) {
          try {
            rev = Boolean(await this.#isRevoked(m.jti));
          } catch {
            rev = true;
          }
        }
        if (rev) {
          this.#evict(s, 4003, 'Session token is revoked.');
          continue;
        }
        if (onValid) {
          try {
            onValid(s);
          } catch {
            this.#evict(s);
          }
        }
      } else if (onValid) {
        try {
          onValid(s);
        } catch {
          this.#evict(s);
        }
      }
    }
  }

  #broadcast(msg: string) {
    return this.#visitSockets(false, 4401, (s) => s.send(msg));
  }

  async accept(
    socket: BlindRelaySocketLike,
    session: BlindRelayAuthorizedSession,
    authContext?: Readonly<{ request?: Request; token?: string | null }>
  ): Promise<boolean> {
    let eff: BlindRelayAuthorizedSession | null = session;
    if (this.#authorize && authContext?.request) {
      eff = await this.#authorize({
        docId: this.docId,
        documentId: this.documentId,
        isWebSocketUpgrade: true,
        request: authContext.request,
        spaceId: this.spaceId,
        token: authContext.token ?? null,
      });
      if (!eff) throw new Error('Authorization denied');
    }
    const norm = await this.#validateSession(eff, false);
    this.#state?.acceptWebSocket?.(socket as RoomSocket);
    try {
      socket.serializeAttachment?.({
        ...(!norm.canWrite
          ? { access: 'read' as const }
          : eff.access
            ? { access: eff.access }
            : {}),
        actor: norm.actor,
        deviceId: norm.deviceId,
        ...(norm.exp !== undefined ? { exp: norm.exp } : {}),
        ...(norm.jti !== undefined ? { jti: norm.jti } : {}),
        role: norm.role,
        roomId: this.roomId,
      } satisfies BlindRelaySocketAttachment);
    } catch (error) {
      this.#evict(socket, 1011, 'Attachment persistence failed.');
      throw error;
    }
    this.#sessions.set(socket, norm);
    this.#sockets.add(socket);
    if (norm.exp !== undefined) await this.#scheduleAlarm();
    return true;
  }

  #queuedWrite<T>(
    payload: unknown,
    session: BlindRelayAuthorizedSession | undefined,
    fn: () => Promise<T>
  ): Promise<T> {
    return this.#core.enqueue(this.roomId, async () => {
      if (session !== undefined) await this.#validateSession(session, true);
      if (payload && typeof payload === 'object') {
        const p = payload as { docId?: unknown; spaceId?: unknown };
        this.#checkScope(p.spaceId, p.docId);
      }
      return fn();
    });
  }

  #appendEnv(
    env: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<Readonly<{ audit: EnvelopeAuditMetadata; seq: number }>> {
    return this.#queuedWrite(env, session, async () => {
      const res = await this.#core.appendEnvelopeUnqueued(this.roomId, env);
      await this.#broadcast(
        JSON.stringify({
          envelope: res.envelope,
          seq: res.seq,
          type: 'envelope',
        })
      );
      return { audit: res.audit, seq: res.seq };
    });
  }

  #appendEp(epoch: KeyEpochRecord, session?: BlindRelayAuthorizedSession) {
    return this.#queuedWrite(epoch, session, async () => {
      const res = await this.#core.appendEpochUnqueued(this.roomId, epoch);
      if (res.inserted) {
        await this.#broadcast(
          JSON.stringify({ epoch: res.epoch, type: 'epoch' })
        );
      }
      return {
        hasConcurrentHeads: res.hasConcurrentHeads,
        headEpochIds: res.headEpochIds,
      };
    });
  }

  appendEnvelope(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<number> {
    return this.#appendEnv(envelope, session).then((r) => r.seq);
  }

  appendEpoch(
    epoch: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<void> {
    return this.#appendEp(epoch, session).then(() => undefined);
  }

  fetchEnvelopes(sinceSeq = 0): Promise<readonly EncryptedEnvelope[]> {
    const floor =
      typeof sinceSeq === 'number' && Number.isFinite(sinceSeq)
        ? Math.max(0, Math.floor(sinceSeq))
        : 0;
    return this.#core.enqueue(this.roomId, async () => {
      const page = await this.#store.readEnvelopes(this.roomId, floor);
      return page.envelopes.map((i) => i.envelope);
    });
  }

  getEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.#core.getEpochs(this.roomId);
  }

  listEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.getEpochs();
  }

  async verifyEpochIntegrity(): ReturnType<typeof verifyKeyEpochGraph> {
    const epochs = await this.getEpochs();
    const gen =
      this.#trustedGen ?? epochs.find((e) => !e.parentEpochIds.length)?.epochId;
    if (!epochs.length || !gen) {
      return { message: 'Missing key epochs', ok: false, reason: 'invalid' };
    }
    return verifyKeyEpochGraph(epochs, {
      docId: this.#boundDoc ?? epochs[0].docId,
      spaceId: this.#boundSpace ?? epochs[0].spaceId,
      trustedGenesisEpochId: gen,
    });
  }

  listEnvelopes(
    options: Readonly<{ cursor?: string; limit?: number }> = {}
  ): Promise<BlindRelayEnvelopePage> {
    return this.#core.listEnvelopes(this.roomId, options);
  }

  async publishEnvelope(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<BlindRelayPublishResult> {
    try {
      const { audit, seq } = await this.#appendEnv(envelope, session);
      return { audit, envelopeId: `env-${seq}`, ok: true };
    } catch (error) {
      return mapRelayErrorToFailure<PublishReject>(error, isSessionErr);
    }
  }

  async publishEpoch(
    record: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<BlindRelayEpochResult> {
    try {
      return { ...(await this.#appendEp(record, session)), ok: true };
    } catch (error) {
      return mapRelayErrorToFailure<EpochReject>(error, isSessionErr);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const origin = request.headers.get('origin');
    if (
      origin &&
      (!this.#allowedOrigins ||
        !(typeof this.#allowedOrigins === 'function'
          ? this.#allowedOrigins(origin, request)
          : this.#allowedOrigins.includes(origin)))
    ) {
      return jsonRes({ error: 'Origin forbidden' }, 403);
    }

    const url = new URL(request.url);
    if (url.searchParams.has('token')) {
      return jsonRes({ error: 'Query-string token is forbidden' }, 400);
    }
    if (request.method === 'GET' && url.pathname.endsWith('/health')) {
      return jsonRes({
        ok: true,
        protocol: BLIND_RELAY_PROTOCOL,
        zeroKnowledge: true,
      });
    }
    if (!this.#authorize) return jsonRes({ error: 'Unauthorized' }, 401);

    const isUpgrade =
      request.headers.get('upgrade')?.toLowerCase() === 'websocket';
    const authHdr = request.headers.get('authorization');
    let token =
      authHdr && /^bearer\s+/i.test(authHdr)
        ? authHdr.replace(/^bearer\s+/i, '').trim() || null
        : null;
    if (isUpgrade) {
      const wsProto = request.headers.get('sec-websocket-protocol');
      if (wsProto) {
        const parts = wsProto
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean);
        if (!parts.includes(BLIND_RELAY_PROTOCOL)) {
          return jsonRes({ error: 'Unsupported WebSocket protocol' }, 400);
        }
        if (!token) {
          for (const part of parts) {
            const m = /^(?:relay-auth\.|bearer\.)(.+)$/i.exec(part);
            if (m?.[1]?.trim()) {
              token = m[1].trim();
              break;
            }
          }
        }
      }
    }

    let session: BlindRelayAuthorizedSession | null = null;
    try {
      session = await this.#authorize({
        docId: this.docId,
        documentId: this.documentId,
        isWebSocketUpgrade: isUpgrade,
        request,
        spaceId: this.spaceId,
        token,
      });
    } catch {
      session = null;
    }
    if (!session) return jsonRes({ error: 'Unauthorized' }, 401);

    const authErr = (e: unknown) =>
      jsonRes(
        { error: e instanceof Error ? e.message : 'Unauthorized' },
        isSessionErr(e) ? e.httpStatus : 401
      );
    try {
      await this.#validateSession(session, false);
    } catch (error) {
      return authErr(error);
    }

    if (isUpgrade) {
      if (typeof WebSocketPair !== 'function') {
        return new Response('WebSocketPair unavailable', { status: 501 });
      }
      const pair = new WebSocketPair();
      try {
        await this.accept(pair[1], session);
      } catch (error) {
        return authErr(error);
      }
      return new Response(null, {
        headers: { 'Sec-WebSocket-Protocol': BLIND_RELAY_PROTOCOL },
        status: 101,
        webSocket: pair[0],
      } as ResponseInit);
    }

    const post = async <
      TRes extends { readonly ok: boolean; readonly reason?: string },
    >(
      conflicts: readonly string[],
      publish: (body: unknown) => Promise<TRes>
    ) => {
      if (!canWriteSession(session)) {
        return jsonRes(
          { message: 'Write denied', ok: false, reason: 'unauthorized' },
          403
        );
      }
      const raw = await request.text();
      if (utf8ByteLength(raw) > this.#maxReq) {
        return jsonRes(
          { message: 'Request too large', ok: false, reason: 'size' },
          413
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return jsonRes(
          { message: 'Invalid JSON', ok: false, reason: 'invalid-epoch-chain' },
          400
        );
      }
      const res = await publish(body);
      if (res.ok) return jsonRes(res, 200);
      const st =
        res.reason === 'unauthorized'
          ? 403
          : res.reason === 'size'
            ? 413
            : res.reason && conflicts.includes(res.reason)
              ? 409
              : 400;
      return jsonRes(res, st);
    };

    const p = url.pathname;
    if (request.method === 'GET' && p.endsWith('/epochs')) {
      return jsonRes({ epochs: await this.getEpochs() });
    }
    if (request.method === 'POST' && p.endsWith('/epochs')) {
      return post(['epoch-conflict', 'stale-heads', 'too-many-heads'], (b) => {
        const rec =
          b && typeof b === 'object' && ('record' in b || 'epoch' in b)
            ? ((b as { epoch?: unknown; record?: unknown }).record ??
              (b as { epoch?: unknown }).epoch)
            : b;
        return this.publishEpoch(rec as KeyEpochRecord, session);
      });
    }
    if (request.method === 'GET' && p.endsWith('/envelopes')) {
      const lim = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
      return jsonRes(
        await this.listEnvelopes({
          cursor: url.searchParams.get('cursor') ?? undefined,
          ...(Number.isFinite(lim) ? { limit: lim } : {}),
        })
      );
    }
    if (request.method === 'POST' && p.endsWith('/envelopes')) {
      return post(['stale-epoch', 'key-pending'], (b) =>
        this.publishEnvelope(
          (b && typeof b === 'object' && 'envelope' in b
            ? (b as { envelope?: unknown }).envelope
            : b) as EncryptedEnvelope,
          session
        )
      );
    }
    return jsonRes({ error: 'Not found' }, 404);
  }

  async alarm(): Promise<void> {
    await this.#visitSockets(true, 4001);
    await this.#scheduleAlarm();
  }

  async webSocketMessage(
    socket: BlindRelaySocketLike,
    data: ArrayBuffer | string
  ): Promise<void> {
    if (this.#closed.has(socket) || typeof data !== 'string') return;
    const meta = this.#readSession(socket);
    if (!meta || meta.roomId !== this.roomId) {
      this.#evict(socket, 4003, 'Unauthorized socket.');
      return;
    }
    try {
      await this.#validateSession(meta, false);
    } catch (error) {
      this.#evict(
        socket,
        isSessionErr(error) ? error.closeCode : 4001,
        error instanceof Error ? error.message : 'Session unauthorized.'
      );
      return;
    }
    const err = (
      message: string,
      reason: string,
      extra?: Record<string, unknown>
    ) =>
      sendJson(socket, { message, ok: false, reason, ...extra, type: 'error' });
    if (utf8ByteLength(data) > this.#maxReq) {
      err('Frame too large', 'size');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      err('Invalid JSON', 'protocol');
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const msg = parsed as Record<string, unknown>;
    const tag =
      typeof msg.requestId === 'string' ? { requestId: msg.requestId } : {};

    const pub = async (
      type: string,
      fn: () => Promise<Record<string, unknown>>
    ) => {
      if (!meta.canWrite) err('Write denied', 'unauthorized', tag);
      else sendJson(socket, { ...(await fn()), ...tag, type });
    };

    if (msg.type === 'ping') sendJson(socket, { ...tag, type: 'pong' });
    else if (msg.type === 'list-epochs') {
      sendJson(socket, {
        epochs: await this.getEpochs(),
        ...tag,
        type: 'epochs',
      });
    } else if (msg.type === 'list-envelopes') {
      const page = await this.listEnvelopes({
        cursor: typeof msg.cursor === 'string' ? msg.cursor : undefined,
        limit: typeof msg.limit === 'number' ? msg.limit : undefined,
      });
      sendJson(socket, { ...page, ...tag, type: 'envelopes' });
    } else if (msg.type === 'publish-envelope' || msg.type === 'envelope') {
      await pub('publish-envelope-result', () =>
        this.publishEnvelope(msg.envelope as EncryptedEnvelope, meta)
      );
    } else if (msg.type === 'publish-epoch' || msg.type === 'epoch') {
      await pub('publish-epoch-result', () =>
        this.publishEpoch((msg.record ?? msg.epoch) as KeyEpochRecord, meta)
      );
    }
  }

  webSocketClose(socket: BlindRelaySocketLike): void {
    this.#evict(socket);
  }

  webSocketError(socket: BlindRelaySocketLike): void {
    this.#evict(socket);
  }

  dispose(): void {
    for (const s of [...this.#sockets]) {
      try {
        s.close(1000, 'disposed');
      } catch {
        // Ignore close errors.
      }
    }
    this.#sockets.clear();
    this.#sessions.clear();
  }
}
