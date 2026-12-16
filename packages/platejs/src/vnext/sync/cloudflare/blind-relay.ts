import { cloneValue } from '../../core';
import {
  type BlindRelayEnvelopePage,
  type BlindRelayEpochResult,
  type BlindRelayPublishResult,
  type EncryptedEnvelope,
  type EnvelopeAuditMetadata,
  evaluateEnvelopeRevocationAccess,
  type KeyEpochId,
  type KeyEpochRecord,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  type VerifiedKeyEpochGraph,
  verifyKeyEpochGraph,
} from '../local';
import {
  BlindRelayCore,
  type BlindRelayStore,
  createMemoryRelayStore,
  createStorageAdapterRelayStore,
  isRelayStorageAdapter,
  mapRelayErrorToFailure,
  utf8ByteLength,
} from '../local/blind-relay-core';
import type { DurableStorageLike } from './kv-adapter';
import {
  createSqlAtomicRunner,
  type RoomSocket,
  type RoomState,
  type RoomStorage,
  type SqliteRoomStorage,
  sqliteStorage,
} from './sqlite';

export const BLIND_RELAY_PROTOCOL = 'blind-relay.2';

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;

const DEFAULT_TABLE_NAME = '_blind_relay_chunks';
const DEFAULT_SQL_PREFIX = 'blind_relay';
const SQLITE_TABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const APPEND_ONLY_PART_BYTES = 1_500_000;
const DEFAULT_MAX_REQUEST_BYTES = 1024 * 1024 + 64 * 1024;
const RELAY_NAMESPACE = 'blind-relay';

type PublishRejectReason = Extract<
  BlindRelayPublishResult,
  { readonly ok: false }
>['reason'];
type EpochRejectReason = Extract<
  BlindRelayEpochResult,
  { readonly ok: false }
>['reason'];

class BlindRelaySessionError extends Error {
  readonly closeCode: 4001 | 4003;
  readonly httpStatus: 401 | 403;

  constructor(message: string, httpStatus: 401 | 403, closeCode: 4001 | 4003) {
    super(message);
    this.name = 'BlindRelaySessionError';
    this.httpStatus = httpStatus;
    this.closeCode = closeCode;
  }
}

function validateSqliteTableName(tableName: string): void {
  if (!SQLITE_TABLE_PATTERN.test(tableName)) {
    throw new Error(
      `Invalid SQLite tableName "${tableName}": expected ${SQLITE_TABLE_PATTERN.source}.`
    );
  }
}

function validateKeySegments(key: StorageKey, allowEmpty: boolean): void {
  if (!Array.isArray(key) || (!allowEmpty && key.length === 0)) {
    throw new TypeError('Invalid StorageKey.');
  }
  for (const seg of key) {
    if (typeof seg !== 'string' || seg.includes('\0')) {
      throw new TypeError('Invalid StorageKey segment.');
    }
  }
}

const encodeStorageKey = (key: StorageKey): string =>
  key.map((seg) => encodeURIComponent(seg)).join('\u001F');
const decodeStorageKey = (encoded: string): StorageKey =>
  encoded.length === 0 ? [] : encoded.split('\u001F').map(decodeURIComponent);
const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
};
const toUint8Array = (value: unknown): Uint8Array => {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(
      new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    );
  }
  throw new Error('Durable Object SQLite returned a non-binary BLOB payload.');
};
const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean =>
  a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
const asAsync = <T>(fn: () => T): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    try {
      resolve(fn());
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

/** Options for 2-arg `appendOnlySqliteStorage(storage, options)`. */
export type AppendOnlySqliteStorageOptions = Readonly<{
  tableName?: string;
}>;

/**
 * Creates a strictly append-only `StorageAdapter` backed by Cloudflare Durable Object SQLite
 * (2-arg form), or delegates to room-isolated `sqliteStorage` when called with `(roomName, storage, options)`.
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
  storageOrRoomName: RoomStorage | string,
  optionsOrStorage?: AppendOnlySqliteStorageOptions | RoomStorage,
  thirdOptions?: { readonly maxCellBytes?: number }
): SqliteRoomStorage | StorageAdapter {
  if (typeof storageOrRoomName === 'string') {
    return sqliteStorage(
      storageOrRoomName,
      optionsOrStorage as RoomStorage,
      thirdOptions
    );
  }

  const storage = storageOrRoomName;
  const tableName =
    (optionsOrStorage as AppendOnlySqliteStorageOptions | undefined)
      ?.tableName ?? DEFAULT_TABLE_NAME;
  const partsTableName = `${tableName}_parts`;
  validateSqliteTableName(tableName);

  let initialized = false;
  const runAtomic = createSqlAtomicRunner(storage, 'sp_append');
  const ensureTable = (): void => {
    if (initialized) return;
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${tableName}" (storage_key TEXT PRIMARY KEY COLLATE BINARY, data BLOB NOT NULL, is_chunked INTEGER NOT NULL DEFAULT 0)`
    );
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${partsTableName}" (storage_key TEXT NOT NULL COLLATE BINARY, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (storage_key, part))`
    );
    initialized = true;
  };

  const readEncodedSync = (encodedKey: string): Uint8Array | null => {
    const row = storage.sql
      .exec(
        `SELECT data, is_chunked FROM "${tableName}" WHERE storage_key = ? LIMIT 1`,
        encodedKey
      )
      .toArray()[0];
    if (!row) return null;
    if (row.is_chunked !== 1) return toUint8Array(row.data);
    const partRows = storage.sql
      .exec(
        `SELECT data FROM "${partsTableName}" WHERE storage_key = ? ORDER BY part ASC`,
        encodedKey
      )
      .toArray();
    if (partRows.length === 0) {
      throw new Error(
        `Corrupted chunked blind-relay record for key "${encodedKey}".`
      );
    }
    const parts = partRows.map((part) => toUint8Array(part.data));
    const combined = new Uint8Array(
      parts.reduce((sum, p) => sum + p.byteLength, 0)
    );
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

  return Object.freeze({
    load: (key: StorageKey) =>
      asAsync(() => {
        validateKeySegments(key, false);
        ensureTable();
        return readEncodedSync(encodeStorageKey(key));
      }),
    loadRange: (keyPrefix: StorageKey) =>
      asAsync(() => {
        validateKeySegments(keyPrefix, true);
        ensureTable();
        const base = keyPrefix.length > 0 ? encodeStorageKey(keyPrefix) : null;
        const rows =
          base === null
            ? storage.sql
                .exec(
                  `SELECT storage_key, data, is_chunked FROM "${tableName}" ORDER BY storage_key ASC`
                )
                .toArray()
            : storage.sql
                .exec(
                  `SELECT storage_key, data, is_chunked FROM "${tableName}" WHERE storage_key >= ? AND storage_key < ? ORDER BY storage_key ASC`,
                  base,
                  `${base}\u001F\uFFFF`
                )
                .toArray();

        const result: StorageChunk[] = [];
        for (const row of rows) {
          if (typeof row.storage_key !== 'string') continue;
          const decoded = decodeStorageKey(row.storage_key);
          if (
            keyPrefix.length > 0 &&
            (decoded.length < keyPrefix.length ||
              keyPrefix.some((seg, idx) => decoded[idx] !== seg))
          ) {
            continue;
          }
          const data =
            row.is_chunked === 1
              ? (readEncodedSync(row.storage_key) ?? toUint8Array(row.data))
              : toUint8Array(row.data);
          result.push(Object.freeze({ data, key: decoded }));
        }
        return Object.freeze(result);
      }),
    remove: (key: StorageKey) =>
      asAsync(() => {
        validateKeySegments(key, false);
        if (!isShreddableDekKey(key)) {
          throw new Error(
            'appendOnlySqliteStorage refuses deleting keys outside blind-relay DEK slots.'
          );
        }
        ensureTable();
        const encoded = encodeStorageKey(key);
        runAtomic(() => {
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
    removeRange: (keyPrefix: StorageKey) =>
      asAsync(() => {
        validateKeySegments(keyPrefix, true);
        throw new Error(
          'appendOnlySqliteStorage refuses range deletions to preserve blind-relay immutability.'
        );
      }),
    save: (key: StorageKey, data: Uint8Array) =>
      asAsync(() => {
        validateKeySegments(key, false);
        ensureTable();
        const encoded = encodeStorageKey(key);
        const incoming = toUint8Array(data);
        const mismatch = runAtomic(() => {
          const existing = readEncodedSync(encoded);
          if (existing !== null) return !bytesEqual(existing, incoming);
          if (incoming.byteLength <= APPEND_ONLY_PART_BYTES) {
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
            storage.sql.exec(
              `INSERT INTO "${partsTableName}" (storage_key, part, data) VALUES (?, ?, ?)`,
              encoded,
              partIdx,
              toArrayBuffer(
                incoming.subarray(
                  offset,
                  Math.min(incoming.byteLength, offset + APPEND_ONLY_PART_BYTES)
                )
              )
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

interface KvRelayMeta {
  readonly epochCount: number;
  readonly lastSeq: number;
}

interface NormalizedSocketSession {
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

const hasSqlStorage = (
  s: unknown
): s is Pick<RoomStorage, 'sql' | 'transactionSync'> =>
  typeof s === 'object' &&
  s !== null &&
  'sql' in s &&
  typeof (s as { sql?: { exec?: unknown } }).sql?.exec === 'function';

const hasKvStorage = (s: unknown): s is DurableStorageLike =>
  typeof s === 'object' &&
  s !== null &&
  typeof (s as { get?: unknown }).get === 'function' &&
  typeof (s as { put?: unknown }).put === 'function';

function isWriteAuthorizedSession(
  session: BlindRelayAuthorizedSession
): boolean {
  const hasRole = session.role !== undefined;
  const hasAccess = session.access !== undefined;
  if (!hasRole && !hasAccess) return false;
  if (
    hasRole &&
    session.role !== 'admin' &&
    session.role !== 'member' &&
    session.role !== 'edit'
  ) {
    return false;
  }
  if (hasAccess && session.access !== 'edit' && session.access !== 'suggest') {
    return false;
  }
  return true;
}

const normalizeRole = (
  session: BlindRelayAuthorizedSession
): 'admin' | 'member' | 'viewer' =>
  !isWriteAuthorizedSession(session)
    ? 'viewer'
    : session.role === 'admin'
      ? 'admin'
      : 'member';

function createSqlRelayStore(
  storage: Pick<RoomStorage, 'sql' | 'transactionSync'>,
  tablePrefix: string
): BlindRelayStore<KeyEpochRecord, EncryptedEnvelope> {
  const metaT = `${tablePrefix}_meta`;
  const envT = `${tablePrefix}_envelopes`;
  const epochT = `${tablePrefix}_epochs`;
  let initialized = false;
  const runTx = <T>(fn: () => T): T =>
    typeof storage.transactionSync === 'function'
      ? storage.transactionSync(fn)
      : fn();

  const ensureSchema = () => {
    if (initialized) return;
    runTx(() => {
      storage.sql.exec(
        `CREATE TABLE IF NOT EXISTS "${metaT}" (room_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL, epoch_count INTEGER NOT NULL)`
      );
      storage.sql.exec(
        `CREATE TABLE IF NOT EXISTS "${envT}" (room_id TEXT NOT NULL, seq INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_id, seq))`
      );
      storage.sql.exec(
        `CREATE TABLE IF NOT EXISTS "${epochT}" (room_id TEXT NOT NULL, idx INTEGER NOT NULL, epoch_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_id, idx))`
      );
    });
    initialized = true;
  };

  const readMeta = (roomId: string) => {
    const row = storage.sql
      .exec(
        `SELECT last_seq, epoch_count FROM "${metaT}" WHERE room_id = ?`,
        roomId
      )
      .toArray()[0];
    return {
      epochCount: typeof row?.epoch_count === 'number' ? row.epoch_count : 0,
      lastSeq: typeof row?.last_seq === 'number' ? row.last_seq : 0,
    };
  };

  return {
    appendEnvelope: (roomId, _env, serialized) => {
      ensureSchema();
      return Promise.resolve(
        runTx(() => {
          const meta = readMeta(roomId);
          const maxEnv = storage.sql
            .exec(
              `SELECT COALESCE(MAX(seq), 0) AS m FROM "${envT}" WHERE room_id = ?`,
              roomId
            )
            .toArray()[0]?.m;
          const nextSeq =
            Math.max(meta.lastSeq, typeof maxEnv === 'number' ? maxEnv : 0) + 1;
          storage.sql.exec(
            `INSERT INTO "${envT}" (room_id, seq, payload) VALUES (?, ?, ?)`,
            roomId,
            nextSeq,
            serialized
          );
          storage.sql.exec(
            `INSERT OR REPLACE INTO "${metaT}" (room_id, last_seq, epoch_count) VALUES (?, ?, ?)`,
            roomId,
            nextSeq,
            meta.epochCount
          );
          return nextSeq;
        })
      );
    },
    appendEpoch: (roomId, record, serialized) => {
      ensureSchema();
      runTx(() => {
        const meta = readMeta(roomId);
        const maxIdx = storage.sql
          .exec(
            `SELECT COALESCE(MAX(idx), 0) AS m FROM "${epochT}" WHERE room_id = ?`,
            roomId
          )
          .toArray()[0]?.m;
        const nextIdx =
          Math.max(meta.epochCount, typeof maxIdx === 'number' ? maxIdx : 0) +
          1;
        storage.sql.exec(
          `INSERT INTO "${epochT}" (room_id, idx, epoch_id, payload) VALUES (?, ?, ?, ?)`,
          roomId,
          nextIdx,
          record.epochId,
          serialized
        );
        storage.sql.exec(
          `INSERT OR REPLACE INTO "${metaT}" (room_id, last_seq, epoch_count) VALUES (?, ?, ?)`,
          roomId,
          meta.lastSeq,
          nextIdx
        );
      });
      return Promise.resolve();
    },
    readEnvelopes: (roomId, afterSeq, limit) => {
      ensureSchema();
      const rows =
        limit !== undefined
          ? storage.sql
              .exec(
                `SELECT seq, payload FROM "${envT}" WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
                roomId,
                afterSeq,
                limit + 1
              )
              .toArray()
          : storage.sql
              .exec(
                `SELECT seq, payload FROM "${envT}" WHERE room_id = ? AND seq > ? ORDER BY seq ASC`,
                roomId,
                afterSeq
              )
              .toArray();
      const hasMore = limit !== undefined && rows.length > limit;
      const slice = hasMore ? rows.slice(0, limit) : rows;
      return Promise.resolve({
        envelopes: slice
          .filter(
            (r): r is { payload: string; seq: number } =>
              typeof r.payload === 'string' && typeof r.seq === 'number'
          )
          .map((r) => ({
            envelope: JSON.parse(r.payload) as EncryptedEnvelope,
            seq: r.seq,
          })),
        hasMore,
      });
    },
    readEpochs: (roomId) => {
      ensureSchema();
      return Promise.resolve(
        storage.sql
          .exec(
            `SELECT payload FROM "${epochT}" WHERE room_id = ? ORDER BY idx ASC`,
            roomId
          )
          .toArray()
          .filter(
            (r): r is { payload: string } => typeof r.payload === 'string'
          )
          .map((r) => JSON.parse(r.payload) as KeyEpochRecord)
      );
    },
  };
}

function createKvRelayStore(
  storage: DurableStorageLike
): BlindRelayStore<KeyEpochRecord, EncryptedEnvelope> {
  const k = (roomId: string, suffix: string) =>
    `blind-relay:${roomId}:${suffix}`;
  const getMeta = async (roomId: string): Promise<KvRelayMeta> =>
    (await storage.get<KvRelayMeta>(k(roomId, 'meta'))) ?? {
      epochCount: 0,
      lastSeq: 0,
    };

  return {
    appendEnvelope: async (roomId, envelope) => {
      const meta = await getMeta(roomId);
      const nextSeq = meta.lastSeq + 1;
      await storage.put(k(roomId, `env:${nextSeq}`), {
        envelope,
        seq: nextSeq,
      });
      await storage.put(k(roomId, 'meta'), {
        epochCount: meta.epochCount,
        lastSeq: nextSeq,
      } satisfies KvRelayMeta);
      return nextSeq;
    },
    appendEpoch: async (roomId, record) => {
      const meta = await getMeta(roomId);
      const nextIdx = meta.epochCount + 1;
      await storage.put(k(roomId, `epoch:${nextIdx}`), record);
      await storage.put(k(roomId, 'meta'), {
        epochCount: nextIdx,
        lastSeq: meta.lastSeq,
      } satisfies KvRelayMeta);
    },
    readEnvelopes: async (roomId, afterSeq, limit) => {
      const meta = await getMeta(roomId);
      const out: Array<Readonly<{ envelope: EncryptedEnvelope; seq: number }>> =
        [];
      let hasMore = false;
      for (let s = afterSeq + 1; s <= meta.lastSeq; s += 1) {
        const rec = await storage.get<{ envelope?: EncryptedEnvelope }>(
          k(roomId, `env:${s}`)
        );
        if (!rec?.envelope) continue;
        if (limit !== undefined && out.length >= limit) {
          hasMore = true;
          break;
        }
        out.push({ envelope: cloneValue(rec.envelope), seq: s });
      }
      return { envelopes: out, hasMore };
    },
    readEpochs: async (roomId) => {
      const meta = await getMeta(roomId);
      const out: KeyEpochRecord[] = [];
      for (let i = 1; i <= meta.epochCount; i += 1) {
        const rec = await storage.get<KeyEpochRecord>(k(roomId, `epoch:${i}`));
        if (rec) out.push(cloneValue(rec));
      }
      return out;
    },
  };
}

const sendJson = (
  socket: BlindRelaySocketLike,
  payload: Readonly<Record<string, unknown>>
) => socket.send(JSON.stringify(payload));

/**
 * Runtime Cloudflare Durable Object host for zero-knowledge E2EE blind relay rooms.
 * Delegates cryptographic epoch/envelope verification and storage to `BlindRelayCore`.
 */
export class BlindRelayRoomHost {
  readonly docId: string;
  readonly documentId: string;
  readonly holdTrustRoots: readonly string[];
  readonly roomId: string;
  readonly spaceId: string;

  readonly #allowedOrigins?: BlindRelayRoomHostOptions['allowedOrigins'];
  readonly #authorize?: BlindRelayRoomHostOptions['authorize'];
  readonly #closedSockets = new WeakSet<BlindRelaySocketLike>();
  readonly #core: BlindRelayCore<
    KeyEpochRecord,
    EncryptedEnvelope,
    EnvelopeAuditMetadata,
    VerifiedKeyEpochGraph
  >;
  readonly #isRevoked?: BlindRelayRoomHostOptions['isRevoked'];
  readonly #maxRequestBytes: number;
  readonly #socketSessions = new Map<
    BlindRelaySocketLike,
    NormalizedSocketSession
  >();
  readonly #sockets = new Set<BlindRelaySocketLike>();
  readonly #state?: RoomState;

  constructor(options?: BlindRelayRoomHostOptions);
  constructor(state: RoomState, options?: BlindRelayRoomHostOptions);
  constructor(
    stateOrOptions?: BlindRelayRoomHostOptions | RoomState,
    maybeOptions?: BlindRelayRoomHostOptions
  ) {
    const state = isRoomState(stateOrOptions)
      ? stateOrOptions
      : stateOrOptions?.state;
    const options = isRoomState(stateOrOptions)
      ? (maybeOptions ?? {})
      : (stateOrOptions ?? {});

    const tablePrefix = options.tableName ?? DEFAULT_SQL_PREFIX;
    if (options.tableName !== undefined) {
      validateSqliteTableName(options.tableName);
    }

    const resolvedRoomId =
      options.roomId ??
      options.documentId ??
      state?.id?.name ??
      options.docId ??
      'default';

    this.roomId = resolvedRoomId;
    this.documentId = options.documentId ?? resolvedRoomId;
    this.docId = options.docId ?? resolvedRoomId;
    this.spaceId = options.spaceId ?? 'default';
    this.#state = state;
    this.#authorize = options.authorize;
    this.#allowedOrigins = options.allowedOrigins;
    this.#isRevoked = options.isRevoked;

    const rawStorage = options.storage ?? state?.storage;
    const store: BlindRelayStore<KeyEpochRecord, EncryptedEnvelope> =
      hasSqlStorage(rawStorage)
        ? createSqlRelayStore(rawStorage, tablePrefix)
        : isRelayStorageAdapter(rawStorage)
          ? createStorageAdapterRelayStore(rawStorage)
          : hasKvStorage(rawStorage)
            ? createKvRelayStore(rawStorage)
            : createMemoryRelayStore();

    this.#core = new BlindRelayCore<
      KeyEpochRecord,
      EncryptedEnvelope,
      EnvelopeAuditMetadata,
      VerifiedKeyEpochGraph
    >({
      allowBootstrapGenesis: options.allowBootstrapGenesis,
      boundDocId: options.docId ?? options.documentId,
      boundSpaceId: options.spaceId,
      holdTrustRoots: options.holdTrustRoots,
      maxConcurrentHeads: options.maxConcurrentHeads,
      maxEnvelopeBytes: options.maxEnvelopeBytes,
      maxEpochBytes: options.maxEpochBytes,
      maxPageLimit: options.maxPageLimit,
      maxStaleEpochLag: options.maxStaleEpochLag,
      store,
      trustedGenesisEpochId: options.trustedGenesisEpochId,
      verifier: {
        evaluateEnvelopeRevocationAccess: (env, targetEpoch, verified) =>
          evaluateEnvelopeRevocationAccess(env, targetEpoch, verified),
        verifyKeyEpochGraph: (records, opts) =>
          verifyKeyEpochGraph(records, opts),
      },
    });

    this.holdTrustRoots = this.#core.holdTrustRoots;
    this.#maxRequestBytes = Math.max(
      this.#core.maxEnvelopeBytes,
      options.maxRequestBytes !== undefined &&
        Number.isFinite(options.maxRequestBytes)
        ? Math.max(1, Math.floor(options.maxRequestBytes))
        : DEFAULT_MAX_REQUEST_BYTES
    );
  }

  #evictSocket(
    socket: BlindRelaySocketLike,
    closeCode?: number,
    closeReason?: string
  ): void {
    this.#closedSockets.add(socket);
    this.#sockets.delete(socket);
    this.#socketSessions.delete(socket);
    try {
      socket.serializeAttachment?.(null);
    } catch {
      // Ignore attachment clear errors.
    }
    if (closeCode !== undefined) {
      try {
        socket.close(closeCode, closeReason);
      } catch {
        // Ignore close errors.
      }
    }
  }

  async #validateSession(
    session: BlindRelayAuthorizedSession,
    requireWrite: boolean
  ): Promise<NormalizedSocketSession> {
    if (!session || typeof session !== 'object') {
      throw new BlindRelaySessionError(
        'BlindRelayRoomHost requires an authorized session.',
        401,
        4001
      );
    }
    if (session.roomId !== undefined && session.roomId !== this.roomId) {
      throw new BlindRelaySessionError(
        `BlindRelayRoomHost room mismatch: expected "${this.roomId}", got "${session.roomId}".`,
        403,
        4003
      );
    }
    if (
      session.exp !== undefined &&
      (typeof session.exp !== 'number' ||
        !Number.isFinite(session.exp) ||
        session.exp * 1000 <= Date.now())
    ) {
      throw new BlindRelaySessionError(
        'BlindRelayRoomHost session expired.',
        401,
        4001
      );
    }
    if (this.#isRevoked) {
      if (typeof session.jti !== 'string' || session.jti.length === 0) {
        throw new BlindRelaySessionError(
          'BlindRelayRoomHost requires a non-empty jti when isRevoked is configured.',
          401,
          4001
        );
      }
      let revoked = false;
      try {
        revoked = Boolean(await this.#isRevoked(session.jti));
      } catch {
        throw new BlindRelaySessionError(
          'BlindRelayRoomHost session revocation check failed.',
          401,
          4001
        );
      }
      if (revoked) {
        throw new BlindRelaySessionError(
          'BlindRelayRoomHost session token is revoked.',
          403,
          4003
        );
      }
    }

    const canWrite = isWriteAuthorizedSession(session);
    if (requireWrite && !canWrite) {
      throw new BlindRelaySessionError(
        'BlindRelayRoomHost write denied: viewer/read session cannot submit envelopes or epochs.',
        403,
        4003
      );
    }

    return {
      actor: session.actor ?? session.actorId ?? session.deviceId ?? '',
      canWrite,
      deviceId: session.deviceId ?? session.actorId ?? session.actor ?? '',
      ...(session.exp !== undefined ? { exp: session.exp } : {}),
      ...(session.jti !== undefined ? { jti: session.jti } : {}),
      role: normalizeRole(session),
      roomId: this.roomId,
    };
  }

  #readSocketSession(
    socket: BlindRelaySocketLike
  ): NormalizedSocketSession | null {
    if (this.#closedSockets.has(socket)) return null;
    const cached = this.#socketSessions.get(socket);
    if (cached) return cached;
    const raw = socket.deserializeAttachment?.() as
      | Partial<BlindRelaySocketAttachment>
      | null
      | undefined;
    if (!raw || typeof raw !== 'object' || raw.roomId !== this.roomId) {
      return null;
    }
    const rawRole =
      raw.role === 'admin'
        ? 'admin'
        : raw.role === 'member'
          ? 'member'
          : 'viewer';
    const rawAccess =
      raw.access === 'edit' || raw.access === 'read' || raw.access === 'suggest'
        ? raw.access
        : undefined;
    const role = normalizeRole({
      ...(rawAccess !== undefined ? { access: rawAccess } : {}),
      role: rawRole,
    });
    const restored: NormalizedSocketSession = {
      actor: typeof raw.actor === 'string' ? raw.actor : (raw.deviceId ?? ''),
      canWrite: role === 'admin' || role === 'member',
      deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
      ...(typeof raw.exp === 'number' ? { exp: raw.exp } : {}),
      ...(typeof raw.jti === 'string' ? { jti: raw.jti } : {}),
      role,
      roomId: this.roomId,
    };
    this.#socketSessions.set(socket, restored);
    return restored;
  }

  #collectRoomSockets(): Set<BlindRelaySocketLike> {
    const targets = new Set<BlindRelaySocketLike>();
    for (const s of this.#sockets) {
      if (!this.#closedSockets.has(s)) targets.add(s);
    }
    if (typeof this.#state?.getWebSockets === 'function') {
      for (const s of this.#state.getWebSockets()) {
        if (!this.#closedSockets.has(s) && this.#readSocketSession(s)) {
          targets.add(s);
        }
      }
    }
    return targets;
  }

  async #scheduleNextExpiryAlarm(): Promise<void> {
    const storage = this.#state?.storage;
    if (!storage || typeof storage.setAlarm !== 'function') return;
    const now = Date.now();
    let earliestMs = Number.POSITIVE_INFINITY;
    for (const s of this.#collectRoomSockets()) {
      const meta = this.#readSocketSession(s);
      if (meta?.exp !== undefined && Number.isFinite(meta.exp)) {
        const expMs = meta.exp * 1000;
        if (expMs > now && expMs < earliestMs) earliestMs = expMs;
      }
    }
    if (!Number.isFinite(earliestMs)) return;
    if (typeof storage.getAlarm === 'function') {
      const existing = await storage.getAlarm();
      if (existing !== null && existing > now && existing <= earliestMs) return;
    }
    await storage.setAlarm(earliestMs);
  }

  async #isSessionRevoked(meta: NormalizedSocketSession): Promise<boolean> {
    if (!this.#isRevoked) return false;
    if (typeof meta.jti !== 'string' || meta.jti.length === 0) return true;
    try {
      return Boolean(await this.#isRevoked(meta.jti));
    } catch {
      return true;
    }
  }

  async #broadcastMessage(msg: string): Promise<void> {
    const now = Date.now();
    for (const s of this.#collectRoomSockets()) {
      const meta = this.#readSocketSession(s);
      if (!meta || meta.roomId !== this.roomId) {
        this.#evictSocket(s);
      } else if (meta.exp !== undefined && meta.exp * 1000 <= now) {
        this.#evictSocket(s, 4401, 'Session expired.');
      } else if (await this.#isSessionRevoked(meta)) {
        this.#evictSocket(s, 4003, 'Session token is revoked.');
      } else {
        try {
          s.send(msg);
        } catch {
          this.#evictSocket(s);
        }
      }
    }
  }

  async accept(
    socket: BlindRelaySocketLike,
    session: BlindRelayAuthorizedSession,
    authContext?: Readonly<{ request?: Request; token?: string | null }>
  ): Promise<boolean> {
    let effectiveSession: BlindRelayAuthorizedSession | null = session;
    if (this.#authorize && authContext?.request) {
      effectiveSession = await this.#authorize({
        docId: this.docId,
        documentId: this.documentId,
        isWebSocketUpgrade: true,
        request: authContext.request,
        spaceId: this.spaceId,
        token: authContext.token ?? null,
      });
      if (!effectiveSession) {
        throw new Error('BlindRelayRoomHost authorization denied.');
      }
    }

    const normalized = await this.#validateSession(effectiveSession, false);
    this.#state?.acceptWebSocket?.(socket as RoomSocket);
    const attachment: BlindRelaySocketAttachment = {
      ...(!normalized.canWrite
        ? { access: 'read' as const }
        : effectiveSession.access
          ? { access: effectiveSession.access }
          : {}),
      actor: normalized.actor,
      deviceId: normalized.deviceId,
      ...(normalized.exp !== undefined ? { exp: normalized.exp } : {}),
      ...(normalized.jti !== undefined ? { jti: normalized.jti } : {}),
      role: normalized.role,
      roomId: this.roomId,
    };
    socket.serializeAttachment?.(attachment);
    this.#socketSessions.set(socket, normalized);
    this.#sockets.add(socket);
    if (normalized.exp !== undefined) await this.#scheduleNextExpiryAlarm();
    return true;
  }

  async #appendEnvelopeChecked(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<Readonly<{ audit: EnvelopeAuditMetadata; seq: number }>> {
    if (session !== undefined) await this.#validateSession(session, true);
    const res = await this.#core.appendEnvelopeWithAudit(this.roomId, envelope);
    await this.#broadcastMessage(
      JSON.stringify({ envelope: res.envelope, seq: res.seq, type: 'envelope' })
    );
    return { audit: res.audit, seq: res.seq };
  }

  appendEnvelope(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<number> {
    return this.#appendEnvelopeChecked(envelope, session).then((r) => r.seq);
  }

  async #appendEpochChecked(
    epoch: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<
    Readonly<{
      hasConcurrentHeads: boolean;
      headEpochIds: readonly KeyEpochId[];
    }>
  > {
    if (session !== undefined) await this.#validateSession(session, true);
    const res = await this.#core.appendEpochWithResult(this.roomId, epoch);
    if (res.inserted) {
      await this.#broadcastMessage(
        JSON.stringify({ epoch: res.epoch, type: 'epoch' })
      );
    }
    return {
      hasConcurrentHeads: res.hasConcurrentHeads,
      headEpochIds: res.headEpochIds,
    };
  }

  appendEpoch(
    epoch: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<void> {
    return this.#appendEpochChecked(epoch, session).then(() => undefined);
  }

  fetchEnvelopes(sinceSeq = 0): Promise<readonly EncryptedEnvelope[]> {
    return this.#core.fetchEnvelopes(this.roomId, sinceSeq);
  }

  getEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.#core.getEpochs(this.roomId);
  }

  listEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.getEpochs();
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
      const { audit, seq } = await this.#appendEnvelopeChecked(
        envelope,
        session
      );
      return { audit, envelopeId: `env-${seq}`, ok: true };
    } catch (error) {
      return mapRelayErrorToFailure<PublishRejectReason>(
        error,
        (e) => e instanceof BlindRelaySessionError
      );
    }
  }

  async publishEpoch(
    record: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<BlindRelayEpochResult> {
    try {
      const result = await this.#appendEpochChecked(record, session);
      return { ...result, ok: true };
    } catch (error) {
      return mapRelayErrorToFailure<EpochRejectReason>(
        error,
        (e) => e instanceof BlindRelaySessionError
      );
    }
  }

  async fetch(request: Request): Promise<Response> {
    const origin = request.headers.get('origin');
    const originOk =
      !origin ||
      (this.#allowedOrigins !== undefined &&
        (typeof this.#allowedOrigins === 'function'
          ? Boolean(this.#allowedOrigins(origin, request))
          : this.#allowedOrigins.includes(origin)));
    if (!originOk) {
      return Response.json({ error: 'Origin forbidden' }, { status: 403 });
    }
    if (!this.#authorize) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isUpgrade =
      request.headers.get('upgrade')?.toLowerCase() === 'websocket';
    const authHeader = request.headers.get('authorization');
    let token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim() || null
      : null;
    if (isUpgrade && !token) {
      const bearerPart = request.headers
        .get('sec-websocket-protocol')
        ?.split(',')
        .map((p) => p.trim())
        .find((p) => p.startsWith('bearer.'));
      if (bearerPart) token = bearerPart.slice('bearer.'.length).trim() || null;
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
    if (!session) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
      await this.#validateSession(session, false);
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : 'Unauthorized' },
        {
          status:
            error instanceof BlindRelaySessionError ? error.httpStatus : 401,
        }
      );
    }

    if (isUpgrade) {
      if (typeof WebSocketPair !== 'function') {
        return new Response('WebSocketPair unavailable', { status: 501 });
      }
      const pair = new WebSocketPair();
      try {
        await this.accept(pair[1], session);
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : 'Unauthorized' },
          {
            status:
              error instanceof BlindRelaySessionError ? error.httpStatus : 401,
          }
        );
      }
      const init: ResponseInit & { webSocket: unknown } = {
        headers: { 'Sec-WebSocket-Protocol': BLIND_RELAY_PROTOCOL },
        status: 101,
        webSocket: pair[0],
      };
      return new Response(null, init);
    }

    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname.endsWith('/epochs')) {
      return Response.json({ epochs: await this.getEpochs() });
    }
    if (request.method === 'GET' && url.pathname.endsWith('/envelopes')) {
      const parsedLimit = Number.parseInt(
        url.searchParams.get('limit') ?? '',
        10
      );
      return Response.json(
        await this.listEnvelopes({
          cursor: url.searchParams.get('cursor') ?? undefined,
          ...(Number.isFinite(parsedLimit) ? { limit: parsedLimit } : {}),
        })
      );
    }
    return Response.json({ error: 'Not found' }, { status: 404 });
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    for (const socket of this.#collectRoomSockets()) {
      const meta = this.#readSocketSession(socket);
      if (!meta) continue;
      if (meta.exp !== undefined && meta.exp * 1000 <= now) {
        this.#evictSocket(socket, 4001, 'Session expired.');
      } else if (await this.#isSessionRevoked(meta)) {
        this.#evictSocket(socket, 4003, 'Session token is revoked.');
      }
    }
    await this.#scheduleNextExpiryAlarm();
  }

  async webSocketMessage(
    socket: BlindRelaySocketLike,
    data: ArrayBuffer | string
  ): Promise<void> {
    if (this.#closedSockets.has(socket) || typeof data !== 'string') return;
    const meta = this.#readSocketSession(socket);
    if (!meta || meta.roomId !== this.roomId) {
      this.#evictSocket(socket, 4003, 'Unauthorized socket.');
      return;
    }
    try {
      await this.#validateSession(meta, false);
    } catch (error) {
      this.#evictSocket(
        socket,
        error instanceof BlindRelaySessionError ? error.closeCode : 4001,
        error instanceof Error ? error.message : 'Session unauthorized.'
      );
      return;
    }
    const sendErr = (
      message: string,
      reason: string,
      extra?: Record<string, unknown>
    ) =>
      sendJson(socket, { message, ok: false, reason, ...extra, type: 'error' });

    if (utf8ByteLength(data) > this.#maxRequestBytes) {
      sendErr('Frame exceeds maxRequestBytes.', 'size');
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      sendErr('Invalid JSON frame.', 'protocol');
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const msg = parsed as Record<string, unknown>;
    const reqTag =
      typeof msg.requestId === 'string' ? { requestId: msg.requestId } : {};

    if (msg.type === 'ping') {
      sendJson(socket, { ...reqTag, type: 'pong' });
    } else if (msg.type === 'list-epochs') {
      sendJson(socket, {
        epochs: await this.getEpochs(),
        ...reqTag,
        type: 'epochs',
      });
    } else if (msg.type === 'list-envelopes') {
      const page = await this.listEnvelopes({
        cursor: typeof msg.cursor === 'string' ? msg.cursor : undefined,
        limit: typeof msg.limit === 'number' ? msg.limit : undefined,
      });
      sendJson(socket, { ...page, ...reqTag, type: 'envelopes' });
    } else if (msg.type === 'publish-envelope' || msg.type === 'envelope') {
      if (!meta.canWrite) {
        sendErr(
          'Viewer session cannot publish envelopes.',
          'unauthorized',
          reqTag
        );
        return;
      }
      const res = await this.publishEnvelope(
        msg.envelope as EncryptedEnvelope,
        meta
      );
      sendJson(socket, { ...res, ...reqTag, type: 'publish-envelope-result' });
    } else if (msg.type === 'publish-epoch' || msg.type === 'epoch') {
      if (!meta.canWrite) {
        sendErr(
          'Viewer session cannot publish key epochs.',
          'unauthorized',
          reqTag
        );
        return;
      }
      const res = await this.publishEpoch(
        (msg.record ?? msg.epoch) as KeyEpochRecord,
        meta
      );
      sendJson(socket, { ...res, ...reqTag, type: 'publish-epoch-result' });
    }
  }

  webSocketClose(socket: BlindRelaySocketLike): void {
    this.#evictSocket(socket);
  }

  webSocketError(socket: BlindRelaySocketLike): void {
    this.#evictSocket(socket);
  }
}

export function createBlindRelayRoomHost(
  options: BlindRelayRoomHostOptions
): BlindRelayRoomHost {
  return new BlindRelayRoomHost(options);
}
