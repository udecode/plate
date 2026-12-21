import { cloneValue } from '../../core';
import {
  BlindRelayCore,
  type BlindRelayStore,
  createMemoryRelayStore,
  createStorageAdapterRelayStore,
  decodeUtf8,
  encodeUtf8,
  isRelayStorageAdapter,
  mapRelayErrorToFailure,
  pad12,
  parseTailIndex,
  utf8ByteLength,
} from '../local/blind-relay-core';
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
} from '../local/e2ee';
import type { DurableStorageLike } from './kv-adapter';
import {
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

const DEFAULT_TABLE_NAME = '_blind_relay_chunks';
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

function ensureChunkTables(
  storage: Pick<RoomStorage, 'sql'>,
  tableName: string,
  partsTableName: string
): void {
  storage.sql.exec(
    `CREATE TABLE IF NOT EXISTS "${tableName}" (storage_key TEXT PRIMARY KEY COLLATE BINARY, data BLOB NOT NULL, is_chunked INTEGER NOT NULL DEFAULT 0)`
  );
  const cols = storage.sql.exec(`PRAGMA table_info("${tableName}")`).toArray();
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
}

function readChunkedBlobSync(
  storage: Pick<RoomStorage, 'sql'>,
  tableName: string,
  partsTableName: string,
  encodedKey: string
): Uint8Array | null {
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
}

function writeChunkedBlobSync(
  storage: Pick<RoomStorage, 'sql'>,
  tableName: string,
  partsTableName: string,
  encodedKey: string,
  incoming: Uint8Array
): void {
  if (incoming.byteLength <= APPEND_ONLY_PART_BYTES) {
    storage.sql.exec(
      `INSERT INTO "${tableName}" (storage_key, data, is_chunked) VALUES (?, ?, 0)`,
      encodedKey,
      toArrayBuffer(incoming)
    );
    return;
  }
  storage.sql.exec(
    `INSERT INTO "${tableName}" (storage_key, data, is_chunked) VALUES (?, ?, 1)`,
    encodedKey,
    new ArrayBuffer(0)
  );
  for (
    let offset = 0, partIdx = 0;
    offset < incoming.byteLength;
    offset += APPEND_ONLY_PART_BYTES, partIdx += 1
  ) {
    storage.sql.exec(
      `INSERT INTO "${partsTableName}" (storage_key, part, data) VALUES (?, ?, ?)`,
      encodedKey,
      partIdx,
      toArrayBuffer(
        incoming.subarray(
          offset,
          Math.min(incoming.byteLength, offset + APPEND_ONLY_PART_BYTES)
        )
      )
    );
  }
}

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
    ensureChunkTables(storage, tableName, partsTableName);
    initialized = true;
  };
  const readEncodedSync = (encodedKey: string): Uint8Array | null =>
    readChunkedBlobSync(storage, tableName, partsTableName, encodedKey);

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
          writeChunkedBlobSync(
            storage,
            tableName,
            partsTableName,
            encoded,
            incoming
          );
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

function createSqliteRelayStore(
  storage: Pick<RoomStorage, 'sql' | 'transactionSync'>,
  tableName: string,
  initialRoomId: string
): BlindRelayStore<KeyEpochRecord, EncryptedEnvelope> {
  const partsTableName = `${tableName}_parts`;
  const runAtomic = createSqlAtomicRunner(storage, 'sp_relay');
  const readyRooms = new Set<string>();
  let tablesReady = false;

  const ensureRoomReady = (roomId: string): void => {
    if (!tablesReady) {
      ensureChunkTables(storage, tableName, partsTableName);
      tablesReady = true;
    }
    if (readyRooms.has(roomId)) return;
    const roomBase = encodeStorageKey([RELAY_NAMESPACE, roomId]);
    const hasRows =
      storage.sql
        .exec(
          `SELECT 1 FROM "${tableName}" WHERE storage_key >= ? AND storage_key < ? LIMIT 1`,
          `${roomBase}\u001F`,
          `${roomBase}\u001F\uFFFF`
        )
        .toArray().length > 0;
    if (!hasRows) {
      const legacy = new Set(
        storage.sql
          .exec(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('blind_relay_epochs', 'blind_relay_envelopes')"
          )
          .toArray()
          .map((row) => (typeof row.name === 'string' ? row.name : ''))
      );
      if (legacy.size > 0) {
        const legacySources: ReadonlyArray<
          readonly [string, string, 'envelopes' | 'epochs']
        > = [
          ['blind_relay_epochs', 'idx', 'epochs'],
          ['blind_relay_envelopes', 'seq', 'envelopes'],
        ];
        runAtomic(() => {
          for (const [srcTable, idCol, kind] of legacySources) {
            if (!legacy.has(srcTable)) continue;
            const rows = storage.sql
              .exec(
                `SELECT ${idCol} AS num, payload FROM ${srcTable} WHERE room_id = ? ORDER BY ${idCol} ASC`,
                roomId
              )
              .toArray();
            for (const row of rows) {
              if (
                typeof row.num !== 'number' ||
                !Number.isSafeInteger(row.num) ||
                row.num <= 0 ||
                typeof row.payload !== 'string'
              ) {
                continue;
              }
              const encoded = encodeStorageKey([
                RELAY_NAMESPACE,
                roomId,
                kind,
                pad12(row.num),
              ]);
              if (
                readChunkedBlobSync(
                  storage,
                  tableName,
                  partsTableName,
                  encoded
                ) === null
              ) {
                writeChunkedBlobSync(
                  storage,
                  tableName,
                  partsTableName,
                  encoded,
                  encodeUtf8(row.payload)
                );
              }
            }
          }
        });
      }
    }
    readyRooms.add(roomId);
  };

  ensureRoomReady(initialRoomId);

  const decodeRowData = (row: Record<string, unknown>): Uint8Array => {
    const key = typeof row.storage_key === 'string' ? row.storage_key : '';
    return row.is_chunked === 1
      ? (readChunkedBlobSync(storage, tableName, partsTableName, key) ??
          toUint8Array(row.data))
      : toUint8Array(row.data);
  };

  const appendKindAtomic = (
    roomId: string,
    kind: 'envelopes' | 'epochs',
    serialized: string
  ): number => {
    ensureRoomReady(roomId);
    const base = encodeStorageKey([RELAY_NAMESPACE, roomId, kind]);
    const incoming = encodeUtf8(serialized);
    return runAtomic(() => {
      const lastRow = storage.sql
        .exec(
          `SELECT storage_key FROM "${tableName}" WHERE storage_key >= ? AND storage_key < ? ORDER BY storage_key DESC LIMIT 1`,
          `${base}\u001F`,
          `${base}\u001F\uFFFF`
        )
        .toArray()[0];
      const lastIdx =
        typeof lastRow?.storage_key === 'string'
          ? parseTailIndex(decodeStorageKey(lastRow.storage_key))
          : 0;
      const nextIdx = lastIdx + 1;
      const encoded = encodeStorageKey([
        RELAY_NAMESPACE,
        roomId,
        kind,
        pad12(nextIdx),
      ]);
      writeChunkedBlobSync(
        storage,
        tableName,
        partsTableName,
        encoded,
        incoming
      );
      return nextIdx;
    });
  };

  return {
    appendEnvelope: (roomId, _envelope, serialized) =>
      asAsync(() => appendKindAtomic(roomId, 'envelopes', serialized)),
    appendEpoch: (roomId, _record, serialized) =>
      asAsync(() => {
        appendKindAtomic(roomId, 'epochs', serialized);
      }),
    readEnvelopes: (roomId, afterSeq, limit) =>
      asAsync(() => {
        ensureRoomReady(roomId);
        const base = encodeStorageKey([RELAY_NAMESPACE, roomId, 'envelopes']);
        const lowerExclusive =
          afterSeq > 0
            ? encodeStorageKey([
                RELAY_NAMESPACE,
                roomId,
                'envelopes',
                pad12(afterSeq),
              ])
            : `${base}\u001F`;
        const upperExclusive = `${base}\u001F\uFFFF`;
        const rows =
          limit !== undefined
            ? storage.sql
                .exec(
                  `SELECT storage_key, data, is_chunked FROM "${tableName}" WHERE storage_key > ? AND storage_key < ? ORDER BY storage_key ASC LIMIT ?`,
                  lowerExclusive,
                  upperExclusive,
                  limit + 1
                )
                .toArray()
            : storage.sql
                .exec(
                  `SELECT storage_key, data, is_chunked FROM "${tableName}" WHERE storage_key > ? AND storage_key < ? ORDER BY storage_key ASC`,
                  lowerExclusive,
                  upperExclusive
                )
                .toArray();
        const hasMore = limit !== undefined && rows.length > limit;
        const count =
          limit !== undefined ? Math.min(rows.length, limit) : rows.length;
        const envelopes: Array<
          Readonly<{ envelope: EncryptedEnvelope; seq: number }>
        > = [];
        for (let i = 0; i < count; i += 1) {
          const row = rows[i];
          if (typeof row.storage_key !== 'string') continue;
          const seq = parseTailIndex(decodeStorageKey(row.storage_key));
          envelopes.push({
            envelope: JSON.parse(
              decodeUtf8(decodeRowData(row))
            ) as EncryptedEnvelope,
            seq,
          });
        }
        return { envelopes, hasMore };
      }),
    readEpochs: (roomId) =>
      asAsync(() => {
        ensureRoomReady(roomId);
        const base = encodeStorageKey([RELAY_NAMESPACE, roomId, 'epochs']);
        const rows = storage.sql
          .exec(
            `SELECT storage_key, data, is_chunked FROM "${tableName}" WHERE storage_key > ? AND storage_key < ? ORDER BY storage_key ASC`,
            `${base}\u001F`,
            `${base}\u001F\uFFFF`
          )
          .toArray();
        const out: KeyEpochRecord[] = [];
        for (const row of rows) {
          if (typeof row.storage_key !== 'string') continue;
          out.push(
            JSON.parse(decodeUtf8(decodeRowData(row))) as KeyEpochRecord
          );
        }
        return out;
      }),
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
  readonly #boundDocId?: string;
  readonly #boundSpaceId?: string;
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
  readonly #trustedGenesisEpochId?: KeyEpochId;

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

    const tableName = options.tableName ?? DEFAULT_TABLE_NAME;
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
    this.#boundDocId = options.docId ?? options.documentId;
    this.#boundSpaceId = options.spaceId;
    this.#isRevoked = options.isRevoked;
    this.#trustedGenesisEpochId = options.trustedGenesisEpochId;

    const rawStorage = options.storage ?? state?.storage;
    const store: BlindRelayStore<KeyEpochRecord, EncryptedEnvelope> =
      hasSqlStorage(rawStorage)
        ? createSqliteRelayStore(rawStorage, tableName, resolvedRoomId)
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
          401,
          4001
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

  #broadcastMessage(msg: string): Promise<void> {
    return (async () => {
      const now = Date.now();
      for (const s of this.#collectRoomSockets()) {
        const meta = this.#readSocketSession(s);
        if (!meta || meta.roomId !== this.roomId) {
          this.#evictSocket(s);
        } else if (
          meta.exp !== undefined &&
          (!Number.isFinite(meta.exp) || meta.exp * 1000 <= now)
        ) {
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
    })();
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
    try {
      socket.serializeAttachment?.(attachment);
    } catch (error) {
      this.#evictSocket(socket, 1011, 'Attachment persistence failed.');
      throw error;
    }
    this.#socketSessions.set(socket, normalized);
    this.#sockets.add(socket);
    if (normalized.exp !== undefined) await this.#scheduleNextExpiryAlarm();
    return true;
  }

  async #appendEnvelopeChecked(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<Readonly<{ audit: EnvelopeAuditMetadata; seq: number }>> {
    const res = await this.#core.appendEnvelopeWithAudit(
      this.roomId,
      envelope,
      {
        afterAppend: async (appended) => {
          await this.#broadcastMessage(
            JSON.stringify({
              envelope: appended.envelope,
              seq: appended.seq,
              type: 'envelope',
            })
          );
        },
        beforeAppend:
          session !== undefined
            ? async () => {
                await this.#validateSession(session, true);
              }
            : undefined,
      }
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
    const res = await this.#core.appendEpochWithResult(this.roomId, epoch, {
      afterAppend: async (appended) => {
        if (appended.inserted) {
          await this.#broadcastMessage(
            JSON.stringify({ epoch: appended.epoch, type: 'epoch' })
          );
        }
      },
      beforeAppend:
        session !== undefined
          ? async () => {
              await this.#validateSession(session, true);
            }
          : undefined,
    });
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

  async verifyEpochIntegrity(): ReturnType<typeof verifyKeyEpochGraph> {
    const epochs = await this.getEpochs();
    if (epochs.length === 0) {
      return Object.freeze({
        message: 'No key epochs recorded in BlindRelayRoomHost.',
        ok: false,
        reason: 'invalid',
      });
    }
    const genesis =
      this.#trustedGenesisEpochId ??
      epochs.find((e) => e.parentEpochIds.length === 0)?.epochId;
    if (!genesis) {
      return Object.freeze({
        message: 'BlindRelayRoomHost has no genesis epoch.',
        ok: false,
        reason: 'invalid',
      });
    }
    return verifyKeyEpochGraph(epochs, {
      docId: this.#boundDocId ?? epochs[0].docId,
      spaceId: this.#boundSpaceId ?? epochs[0].spaceId,
      trustedGenesisEpochId: genesis,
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

    const url = new URL(request.url);
    if (url.searchParams.has('token')) {
      return Response.json(
        { error: 'Query-string token is forbidden' },
        { status: 400 }
      );
    }
    if (request.method === 'GET' && url.pathname.endsWith('/health')) {
      return Response.json({
        ok: true,
        protocol: BLIND_RELAY_PROTOCOL,
        zeroKnowledge: true,
      });
    }

    if (!this.#authorize) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isUpgrade =
      request.headers.get('upgrade')?.toLowerCase() === 'websocket';
    const authHeader = request.headers.get('authorization');
    let token =
      authHeader && /^bearer\s+/i.test(authHeader)
        ? authHeader.replace(/^bearer\s+/i, '').trim() || null
        : null;
    if (isUpgrade) {
      const wsProtoHeader = request.headers.get('sec-websocket-protocol');
      if (wsProtoHeader) {
        const parts = wsProtoHeader
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean);
        if (!parts.includes(BLIND_RELAY_PROTOCOL)) {
          return Response.json(
            { error: 'Unsupported WebSocket protocol' },
            { status: 400 }
          );
        }
        if (!token) {
          for (const part of parts) {
            if (
              part.startsWith('relay-auth.') &&
              part.length > 'relay-auth.'.length
            ) {
              token = part.slice('relay-auth.'.length).trim() || null;
              break;
            }
            if (part.toLowerCase().startsWith('bearer.')) {
              const candidate = part.slice('bearer.'.length).trim();
              if (candidate.length > 0) {
                token = candidate;
                break;
              }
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

    if (request.method === 'GET' && url.pathname.endsWith('/epochs')) {
      return Response.json({ epochs: await this.getEpochs() });
    }
    if (request.method === 'POST' && url.pathname.endsWith('/epochs')) {
      if (!isWriteAuthorizedSession(session)) {
        return Response.json(
          {
            message: 'Viewer session cannot publish key epochs.',
            ok: false,
            reason: 'unauthorized',
          },
          { status: 403 }
        );
      }
      const rawBody = await request.text();
      if (utf8ByteLength(rawBody) > this.#maxRequestBytes) {
        return Response.json(
          {
            message: 'Request exceeds maxRequestBytes.',
            ok: false,
            reason: 'size',
          },
          { status: 413 }
        );
      }
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return Response.json(
          {
            message: 'Invalid JSON body.',
            ok: false,
            reason: 'invalid-epoch-chain',
          },
          { status: 400 }
        );
      }
      const record =
        parsedBody &&
        typeof parsedBody === 'object' &&
        ('record' in parsedBody || 'epoch' in parsedBody)
          ? ((parsedBody as { epoch?: unknown; record?: unknown }).record ??
            (parsedBody as { epoch?: unknown }).epoch)
          : parsedBody;
      const result = await this.publishEpoch(record as KeyEpochRecord, session);
      if (result.ok) {
        return Response.json(result, { status: 200 });
      }
      const status =
        result.reason === 'unauthorized'
          ? 403
          : result.reason === 'size'
            ? 413
            : result.reason === 'epoch-conflict' ||
                result.reason === 'stale-heads' ||
                result.reason === 'too-many-heads'
              ? 409
              : 400;
      return Response.json(result, { status });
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
    if (request.method === 'POST' && url.pathname.endsWith('/envelopes')) {
      if (!isWriteAuthorizedSession(session)) {
        return Response.json(
          {
            message: 'Viewer session cannot publish envelopes.',
            ok: false,
            reason: 'unauthorized',
          },
          { status: 403 }
        );
      }
      const rawBody = await request.text();
      if (utf8ByteLength(rawBody) > this.#maxRequestBytes) {
        return Response.json(
          {
            message: 'Request exceeds maxRequestBytes.',
            ok: false,
            reason: 'size',
          },
          { status: 413 }
        );
      }
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return Response.json(
          {
            message: 'Invalid JSON body.',
            ok: false,
            reason: 'invalid-epoch-chain',
          },
          { status: 400 }
        );
      }
      const envelope =
        parsedBody && typeof parsedBody === 'object' && 'envelope' in parsedBody
          ? (parsedBody as { envelope?: unknown }).envelope
          : parsedBody;
      const result = await this.publishEnvelope(
        envelope as EncryptedEnvelope,
        session
      );
      if (result.ok) {
        return Response.json(result, { status: 200 });
      }
      const status =
        result.reason === 'unauthorized'
          ? 403
          : result.reason === 'size'
            ? 413
            : result.reason === 'stale-epoch' || result.reason === 'key-pending'
              ? 409
              : 400;
      return Response.json(result, { status });
    }
    return Response.json({ error: 'Not found' }, { status: 404 });
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const candidates = new Set<BlindRelaySocketLike>();
    for (const s of this.#sockets) {
      if (!this.#closedSockets.has(s)) candidates.add(s);
    }
    if (typeof this.#state?.getWebSockets === 'function') {
      for (const s of this.#state.getWebSockets()) {
        if (!this.#closedSockets.has(s)) candidates.add(s);
      }
    }
    for (const socket of candidates) {
      const meta = this.#readSocketSession(socket);
      if (!meta || meta.roomId !== this.roomId) {
        this.#evictSocket(socket, 4001, 'Unauthorized socket.');
        continue;
      }
      if (
        meta.exp !== undefined &&
        (!Number.isFinite(meta.exp) || meta.exp * 1000 <= now)
      ) {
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

  dispose(): void {
    for (const socket of [...this.#sockets]) {
      try {
        socket.close(1000, 'disposed');
      } catch {
        // Ignore close errors during disposal
      }
    }
    this.#sockets.clear();
    this.#socketSessions.clear();
  }
}

/** Creates a Cloudflare blind-relay room host for encrypted sync traffic. */
export function createBlindRelayRoomHost(
  options: BlindRelayRoomHostOptions
): BlindRelayRoomHost {
  return new BlindRelayRoomHost(options);
}
