import { cloneValue } from '../../core';
import {
  type BlindRelayEnvelopePage,
  type BlindRelayEpochResult,
  type BlindRelayPublishResult,
  type EncryptedEnvelope,
  type KeyEpochId,
  type KeyEpochRecord,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  verifyKeyEpochGraph,
} from '../local';
import {
  type RoomSocket,
  type RoomState,
  type RoomStorage,
  type SqliteRoomStorage,
  sqliteStorage,
} from './index';
import type { DurableStorageLike } from './kv-adapter';

export const BLIND_RELAY_PROTOCOL = 'blind-relay.2';

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;

const DEFAULT_TABLE_NAME = '_blind_relay_chunks';
const SQLITE_TABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const APPEND_ONLY_PART_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_ENVELOPE_BYTES = 1024 * 1024;
const DEFAULT_MAX_EPOCH_BYTES = 1024 * 1024;
const DEFAULT_MAX_REQUEST_BYTES = 1024 * 1024 + 64 * 1024;
const DEFAULT_MAX_PAGE_LIMIT = 500;
const DEFAULT_PAGE_LIMIT = 100;
const RELAY_NAMESPACE = 'blind-relay';

const textEncoder =
  typeof TextEncoder === 'function' ? new TextEncoder() : null;

function utf8ByteLength(text: string): number {
  if (textEncoder) return textEncoder.encode(text).byteLength;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x8_00) bytes += 2;
    else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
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

function encodeStorageKey(key: StorageKey): string {
  return key.map((seg) => encodeURIComponent(seg)).join('\u001F');
}

function decodeStorageKey(encoded: string): StorageKey {
  if (encoded.length === 0) return [];
  return encoded.split('\u001F').map((seg) => decodeURIComponent(seg));
}

function storageKeyPrefixBounds(
  prefix: StorageKey
): { readonly end: string; readonly start: string } | null {
  if (prefix.length === 0) return null;
  const base = encodeStorageKey(prefix);
  return { end: `${base}\u001F\uFFFF`, start: base };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

function toUint8Array(value: unknown): Uint8Array {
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
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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
  const opts =
    (optionsOrStorage as AppendOnlySqliteStorageOptions | undefined) ?? {};
  const tableName = opts.tableName ?? DEFAULT_TABLE_NAME;
  const partsTableName = `${tableName}_parts`;
  validateSqliteTableName(tableName);

  let initialized = false;
  let savepointSeq = 0;

  const runAtomic = <T>(fn: () => T): T => {
    if (typeof storage.transactionSync === 'function') {
      return storage.transactionSync(fn);
    }
    savepointSeq += 1;
    const sp = `sp_append_${savepointSeq}`;
    storage.sql.exec(`SAVEPOINT ${sp}`);
    try {
      const res = fn();
      storage.sql.exec(`RELEASE SAVEPOINT ${sp}`);
      return res;
    } catch (error) {
      try {
        storage.sql.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        storage.sql.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        // Ignore rollback errors
      }
      throw error;
    }
  };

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
    const rows = storage.sql
      .exec(
        `SELECT data, is_chunked FROM "${tableName}" WHERE storage_key = ? LIMIT 1`,
        encodedKey
      )
      .toArray();
    const row = rows[0];
    if (!row) return null;
    const inline = toUint8Array(row.data);
    if (row.is_chunked !== 1) return inline;

    const partRows = storage.sql
      .exec(
        `SELECT data FROM "${partsTableName}" WHERE storage_key = ? ORDER BY part ASC`,
        encodedKey
      )
      .toArray();
    const parts = partRows.map((part) => toUint8Array(part.data));
    let total = 0;
    for (const part of parts) total += part.byteLength;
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
    new Promise<T>((resolve, reject) => {
      try {
        resolve(fn());
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });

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
          const decoded = decodeStorageKey(storageKey);
          if (
            keyPrefix.length > 0 &&
            (decoded.length < keyPrefix.length ||
              keyPrefix.some(
                (seg: string, idx: number) => decoded[idx] !== seg
              ))
          ) {
            continue;
          }
          const data =
            row.is_chunked === 1
              ? (readEncodedSync(storageKey) ?? toUint8Array(row.data))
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
        const needsParts = incoming.byteLength > APPEND_ONLY_PART_BYTES;

        const mismatch = runAtomic(() => {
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

interface StoredRelayEnvelope {
  readonly envelope: EncryptedEnvelope;
  readonly seq: number;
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

function isRoomState(value: unknown): value is RoomState {
  return (
    typeof value === 'object' &&
    value !== null &&
    'storage' in value &&
    'id' in value &&
    typeof (value as { acceptWebSocket?: unknown }).acceptWebSocket ===
      'function'
  );
}

function hasSqlStorage(storage: unknown): storage is {
  readonly sql: RoomStorage['sql'];
  readonly transactionSync?: RoomStorage['transactionSync'];
} {
  return (
    typeof storage === 'object' &&
    storage !== null &&
    'sql' in storage &&
    typeof (storage as { sql?: { exec?: unknown } }).sql?.exec === 'function'
  );
}

function hasKvStorage(storage: unknown): storage is DurableStorageLike {
  return (
    typeof storage === 'object' &&
    storage !== null &&
    typeof (storage as { get?: unknown }).get === 'function' &&
    typeof (storage as { put?: unknown }).put === 'function'
  );
}

function isWriteAuthorizedSession(
  session: BlindRelayAuthorizedSession
): boolean {
  if (session.role !== undefined) {
    return (
      session.role === 'admin' ||
      session.role === 'member' ||
      session.role === 'edit'
    );
  }
  if (session.access !== undefined) {
    return session.access === 'edit' || session.access === 'suggest';
  }
  return false;
}

function normalizeRole(
  session: BlindRelayAuthorizedSession
): 'admin' | 'member' | 'viewer' {
  if (session.role === 'admin') return 'admin';
  if (
    session.role === 'member' ||
    session.role === 'edit' ||
    session.access === 'edit' ||
    session.access === 'suggest'
  ) {
    return 'member';
  }
  return 'viewer';
}

function isValidEnvelopeShape(value: unknown): value is EncryptedEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    (rec.version === 1 || rec.version === 2) &&
    rec.algorithm === 'aes-256-gcm+hkdf+ed25519' &&
    typeof rec.ciphertext === 'string' &&
    rec.ciphertext.length > 0 &&
    typeof rec.iv === 'string' &&
    rec.iv.length > 0 &&
    typeof rec.salt === 'string' &&
    rec.salt.length > 0 &&
    typeof rec.sig === 'string' &&
    rec.sig.length > 0 &&
    typeof rec.epochId === 'string' &&
    rec.epochId.length > 0 &&
    typeof rec.writerDeviceId === 'string' &&
    rec.writerDeviceId.length > 0 &&
    typeof rec.spaceId === 'string' &&
    rec.spaceId.length > 0 &&
    typeof rec.docId === 'string' &&
    rec.docId.length > 0
  );
}

function isOriginAllowed(
  origin: string,
  request: Request,
  allowedOrigins: BlindRelayRoomHostOptions['allowedOrigins']
): boolean {
  if (!allowedOrigins) return false;
  if (typeof allowedOrigins === 'function') {
    return Boolean(allowedOrigins(origin, request));
  }
  return allowedOrigins.includes(origin);
}

/**
 * Runtime Cloudflare Durable Object host for zero-knowledge E2EE blind relay rooms.
 * Enforces room binding, fail-closed authorization, viewer read-only isolation,
 * payload size caps, and cryptographic key-epoch graph verification.
 */
export class BlindRelayRoomHost {
  readonly docId: string;
  readonly documentId: string;
  readonly roomId: string;
  readonly spaceId: string;

  readonly #allowBootstrapGenesis: boolean;
  readonly #allowedOrigins?: BlindRelayRoomHostOptions['allowedOrigins'];
  readonly #authorize?: BlindRelayRoomHostOptions['authorize'];
  readonly #isRevoked?: BlindRelayRoomHostOptions['isRevoked'];
  readonly #maxEnvelopeBytes: number;
  readonly #maxEpochBytes: number;
  readonly #maxPageLimit: number;
  readonly #maxRequestBytes: number;
  readonly #memEnvelopes: StoredRelayEnvelope[] = [];
  readonly #memEpochs: KeyEpochRecord[] = [];
  #memNextSeq = 0;
  #queue: Promise<unknown> = Promise.resolve();
  readonly #rawStorage: unknown;
  readonly #socketSessions = new Map<
    BlindRelaySocketLike,
    NormalizedSocketSession
  >();
  readonly #sockets = new Set<BlindRelaySocketLike>();
  #sqlInitialized = false;
  readonly #state?: RoomState;
  readonly #trustedGenesisEpochId?: KeyEpochId;

  constructor(options?: BlindRelayRoomHostOptions);
  constructor(state: RoomState, options?: BlindRelayRoomHostOptions);
  constructor(
    stateOrOptions?: BlindRelayRoomHostOptions | RoomState,
    maybeOptions?: BlindRelayRoomHostOptions
  ) {
    let state: RoomState | undefined;
    let options: BlindRelayRoomHostOptions;

    if (isRoomState(stateOrOptions)) {
      state = stateOrOptions;
      options = maybeOptions ?? {};
    } else {
      options = stateOrOptions ?? {};
      ({ state } = options);
    }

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
    this.#rawStorage = options.storage ?? state?.storage;
    this.#authorize = options.authorize;
    this.#allowedOrigins = options.allowedOrigins;
    this.#isRevoked = options.isRevoked;
    this.#trustedGenesisEpochId = options.trustedGenesisEpochId;
    this.#allowBootstrapGenesis =
      options.allowBootstrapGenesis ??
      options.trustedGenesisEpochId === undefined;
    this.#maxEnvelopeBytes = Math.max(
      128,
      Math.floor(options.maxEnvelopeBytes ?? DEFAULT_MAX_ENVELOPE_BYTES)
    );
    this.#maxEpochBytes = Math.max(
      128,
      Math.floor(options.maxEpochBytes ?? DEFAULT_MAX_EPOCH_BYTES)
    );
    this.#maxRequestBytes = Math.max(
      this.#maxEnvelopeBytes,
      Math.floor(options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES)
    );
    this.#maxPageLimit = Math.max(
      1,
      Math.floor(options.maxPageLimit ?? DEFAULT_MAX_PAGE_LIMIT)
    );
  }

  #enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.#queue.then(fn);
    this.#queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  #kvMetaKey(): string {
    return `blind-relay:${this.roomId}:meta`;
  }

  #kvEnvKey(seq: number): string {
    return `blind-relay:${this.roomId}:env:${seq}`;
  }

  #kvEpochKey(idx: number): string {
    return `blind-relay:${this.roomId}:epoch:${idx}`;
  }

  #ensureSqlSchema(storage: {
    readonly sql: RoomStorage['sql'];
    readonly transactionSync?: RoomStorage['transactionSync'];
  }): void {
    if (this.#sqlInitialized) return;
    const init = () => {
      storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS blind_relay_meta (room_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL, epoch_count INTEGER NOT NULL)'
      );
      storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS blind_relay_envelopes (room_id TEXT NOT NULL, seq INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_id, seq))'
      );
      storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS blind_relay_epochs (room_id TEXT NOT NULL, idx INTEGER NOT NULL, epoch_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_id, idx))'
      );
    };
    if (typeof storage.transactionSync === 'function') {
      storage.transactionSync(init);
    } else {
      init();
    }
    this.#sqlInitialized = true;
  }

  async #validateSession(
    session: BlindRelayAuthorizedSession,
    requireWrite: boolean
  ): Promise<NormalizedSocketSession> {
    if (!session || typeof session !== 'object') {
      throw new Error('BlindRelayRoomHost requires an authorized session.');
    }
    if (session.roomId !== undefined && session.roomId !== this.roomId) {
      throw new Error(
        `BlindRelayRoomHost room mismatch: expected "${this.roomId}", got "${session.roomId}".`
      );
    }
    if (
      session.exp !== undefined &&
      (typeof session.exp !== 'number' ||
        !Number.isFinite(session.exp) ||
        session.exp * 1000 <= Date.now())
    ) {
      throw new Error('BlindRelayRoomHost session expired.');
    }
    if (this.#isRevoked) {
      if (typeof session.jti !== 'string' || session.jti.length === 0) {
        throw new Error(
          'BlindRelayRoomHost requires a non-empty jti when isRevoked is configured.'
        );
      }
      if (await this.#isRevoked(session.jti)) {
        throw new Error('BlindRelayRoomHost session token is revoked.');
      }
    }

    const canWrite = isWriteAuthorizedSession(session);
    if (requireWrite && !canWrite) {
      throw new Error(
        'BlindRelayRoomHost write denied: viewer/read session cannot submit envelopes or epochs.'
      );
    }

    const actor = session.actor ?? session.actorId ?? session.deviceId ?? '';
    const deviceId = session.deviceId ?? session.actorId ?? session.actor ?? '';
    return {
      actor,
      canWrite,
      deviceId,
      ...(session.exp !== undefined ? { exp: session.exp } : {}),
      ...(session.jti !== undefined ? { jti: session.jti } : {}),
      role: normalizeRole(session),
      roomId: this.roomId,
    };
  }

  #readSocketSession(
    socket: BlindRelaySocketLike
  ): NormalizedSocketSession | null {
    const cached = this.#socketSessions.get(socket);
    if (cached) return cached;
    const raw = socket.deserializeAttachment?.() as
      | Partial<BlindRelaySocketAttachment>
      | null
      | undefined;
    if (!raw || typeof raw !== 'object' || raw.roomId !== this.roomId) {
      return null;
    }
    const role: 'admin' | 'member' | 'viewer' =
      raw.role === 'admin'
        ? 'admin'
        : raw.role === 'member'
          ? 'member'
          : 'viewer';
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

  #broadcastMessage(msg: string): void {
    const targets = new Set<BlindRelaySocketLike>(this.#sockets);
    if (typeof this.#state?.getWebSockets === 'function') {
      for (const s of this.#state.getWebSockets()) {
        const meta = this.#readSocketSession(s);
        if (meta && meta.roomId === this.roomId) {
          targets.add(s);
        }
      }
    }
    for (const s of targets) {
      const meta = this.#readSocketSession(s);
      if (!meta || meta.roomId !== this.roomId) {
        this.#sockets.delete(s);
        continue;
      }
      if (meta.exp !== undefined && meta.exp * 1000 <= Date.now()) {
        this.#sockets.delete(s);
        this.#socketSessions.delete(s);
        try {
          s.close(4401, 'Session expired.');
        } catch {
          // Ignore close errors.
        }
        continue;
      }
      try {
        s.send(msg);
      } catch {
        this.#sockets.delete(s);
        this.#socketSessions.delete(s);
      }
    }
  }

  async #readStoredEpochs(): Promise<KeyEpochRecord[]> {
    if (hasSqlStorage(this.#rawStorage)) {
      this.#ensureSqlSchema(this.#rawStorage);
      const rows = this.#rawStorage.sql
        .exec(
          'SELECT payload FROM blind_relay_epochs WHERE room_id = ? ORDER BY idx ASC',
          this.roomId
        )
        .toArray();
      const out: KeyEpochRecord[] = [];
      for (const row of rows) {
        if (typeof row.payload === 'string') {
          out.push(JSON.parse(row.payload) as KeyEpochRecord);
        }
      }
      return out;
    }
    if (hasKvStorage(this.#rawStorage)) {
      const meta = await this.#rawStorage.get<KvRelayMeta>(this.#kvMetaKey());
      if (!meta || meta.epochCount <= 0) return [];
      const out: KeyEpochRecord[] = [];
      for (let i = 1; i <= meta.epochCount; i += 1) {
        const record = await this.#rawStorage.get<KeyEpochRecord>(
          this.#kvEpochKey(i)
        );
        if (record) out.push(cloneValue(record));
      }
      return out;
    }
    return this.#memEpochs.map((e) => cloneValue(e));
  }

  async accept(
    socket: BlindRelaySocketLike,
    session: BlindRelayAuthorizedSession,
    authContext?: Readonly<{
      request?: Request;
      token?: string | null;
    }>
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
      ...(effectiveSession.access ? { access: effectiveSession.access } : {}),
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
    return true;
  }

  appendEnvelope(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<number> {
    return this.#enqueue(async () => {
      if (session !== undefined) {
        await this.#validateSession(session, true);
      }
      if (!isValidEnvelopeShape(envelope)) {
        throw new TypeError('Malformed EncryptedEnvelope payload.');
      }
      const serialized = JSON.stringify(envelope);
      const byteLength = utf8ByteLength(serialized);
      if (byteLength > this.#maxEnvelopeBytes) {
        throw new RangeError(
          `Envelope size ${byteLength} bytes exceeds maxEnvelopeBytes (${this.#maxEnvelopeBytes}).`
        );
      }

      const existingEpochs = await this.#readStoredEpochs();
      if (existingEpochs.length > 0) {
        const genesis =
          this.#trustedGenesisEpochId ??
          existingEpochs.find((e) => e.parentEpochIds.length === 0)?.epochId;
        if (!genesis) {
          throw new Error('BlindRelayRoomHost missing trusted genesis epoch.');
        }
        const verified = await verifyKeyEpochGraph(existingEpochs, {
          docId: envelope.docId,
          spaceId: envelope.spaceId,
          trustedGenesisEpochId: genesis,
        });
        if (!verified.ok) {
          throw new Error(`Invalid key epoch graph: ${verified.message}`);
        }
        const members = verified.membersByEpochId.get(envelope.epochId);
        if (!members) {
          throw new Error(
            `Envelope references unknown key epoch "${envelope.epochId}".`
          );
        }
        const writer = members.find(
          (m) => m.deviceId === envelope.writerDeviceId
        );
        if (!writer || writer.role === 'read') {
          throw new Error(
            `Envelope writer "${envelope.writerDeviceId}" is not authorized in epoch "${envelope.epochId}".`
          );
        }
      }

      const storedEnvelope = cloneValue(envelope);
      let assignedSeq: number;

      if (hasSqlStorage(this.#rawStorage)) {
        this.#ensureSqlSchema(this.#rawStorage);
        const sqlStorage = this.#rawStorage;
        const write = (): number => {
          const metaRows = sqlStorage.sql
            .exec(
              'SELECT last_seq, epoch_count FROM blind_relay_meta WHERE room_id = ?',
              this.roomId
            )
            .toArray();
          const maxRows = sqlStorage.sql
            .exec(
              'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM blind_relay_envelopes WHERE room_id = ?',
              this.roomId
            )
            .toArray();
          const metaLast =
            typeof metaRows[0]?.last_seq === 'number'
              ? metaRows[0].last_seq
              : 0;
          const epochCount =
            typeof metaRows[0]?.epoch_count === 'number'
              ? metaRows[0].epoch_count
              : 0;
          const maxEnv =
            typeof maxRows[0]?.max_seq === 'number' ? maxRows[0].max_seq : 0;
          const nextSeq = Math.max(metaLast, maxEnv) + 1;
          sqlStorage.sql.exec(
            'INSERT INTO blind_relay_envelopes (room_id, seq, payload) VALUES (?, ?, ?)',
            this.roomId,
            nextSeq,
            serialized
          );
          sqlStorage.sql.exec(
            'INSERT OR REPLACE INTO blind_relay_meta (room_id, last_seq, epoch_count) VALUES (?, ?, ?)',
            this.roomId,
            nextSeq,
            epochCount
          );
          return nextSeq;
        };
        assignedSeq =
          typeof sqlStorage.transactionSync === 'function'
            ? sqlStorage.transactionSync(write)
            : write();
      } else if (hasKvStorage(this.#rawStorage)) {
        const meta = (await this.#rawStorage.get<KvRelayMeta>(
          this.#kvMetaKey()
        )) ?? { epochCount: 0, lastSeq: 0 };
        assignedSeq = meta.lastSeq + 1;
        await this.#rawStorage.put(this.#kvEnvKey(assignedSeq), {
          envelope: storedEnvelope,
          seq: assignedSeq,
        } satisfies StoredRelayEnvelope);
        await this.#rawStorage.put(this.#kvMetaKey(), {
          epochCount: meta.epochCount,
          lastSeq: assignedSeq,
        } satisfies KvRelayMeta);
      } else {
        this.#memNextSeq += 1;
        assignedSeq = this.#memNextSeq;
        this.#memEnvelopes.push({
          envelope: storedEnvelope,
          seq: assignedSeq,
        });
      }

      this.#broadcastMessage(
        JSON.stringify({
          envelope: storedEnvelope,
          seq: assignedSeq,
          type: 'envelope',
        })
      );
      return assignedSeq;
    });
  }

  appendEpoch(
    epoch: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<void> {
    return this.#enqueue(async () => {
      if (session !== undefined) {
        await this.#validateSession(session, true);
      }
      if (!epoch || typeof epoch !== 'object') {
        throw new TypeError('Malformed KeyEpochRecord payload.');
      }
      const serialized = JSON.stringify(epoch);
      const byteLength = utf8ByteLength(serialized);
      if (byteLength > this.#maxEpochBytes) {
        throw new RangeError(
          `Key epoch size ${byteLength} bytes exceeds maxEpochBytes (${this.#maxEpochBytes}).`
        );
      }

      const existingEpochs = await this.#readStoredEpochs();
      if (existingEpochs.some((e) => e.epochId === epoch.epochId)) {
        return;
      }

      const existingGenesis = existingEpochs.find(
        (e) => e.parentEpochIds.length === 0
      )?.epochId;
      const expectedGenesis =
        this.#trustedGenesisEpochId ??
        existingGenesis ??
        (this.#allowBootstrapGenesis &&
        existingEpochs.length === 0 &&
        epoch.depth === 0 &&
        Array.isArray(epoch.parentEpochIds) &&
        epoch.parentEpochIds.length === 0
          ? epoch.epochId
          : undefined);
      if (!expectedGenesis) {
        throw new Error(
          'BlindRelayRoomHost refused unanchored genesis key epoch.'
        );
      }

      const verified = await verifyKeyEpochGraph([...existingEpochs, epoch], {
        docId: epoch.docId,
        spaceId: epoch.spaceId,
        trustedGenesisEpochId: expectedGenesis,
      });
      if (!verified.ok) {
        throw new Error(
          `BlindRelayRoomHost rejected invalid key epoch: ${verified.message}`
        );
      }

      const storedEpoch = cloneValue(epoch);

      if (hasSqlStorage(this.#rawStorage)) {
        this.#ensureSqlSchema(this.#rawStorage);
        const sqlStorage = this.#rawStorage;
        const write = (): void => {
          const metaRows = sqlStorage.sql
            .exec(
              'SELECT last_seq, epoch_count FROM blind_relay_meta WHERE room_id = ?',
              this.roomId
            )
            .toArray();
          const maxRows = sqlStorage.sql
            .exec(
              'SELECT COALESCE(MAX(idx), 0) AS max_idx FROM blind_relay_epochs WHERE room_id = ?',
              this.roomId
            )
            .toArray();
          const lastSeq =
            typeof metaRows[0]?.last_seq === 'number'
              ? metaRows[0].last_seq
              : 0;
          const metaEpochCount =
            typeof metaRows[0]?.epoch_count === 'number'
              ? metaRows[0].epoch_count
              : 0;
          const maxIdx =
            typeof maxRows[0]?.max_idx === 'number' ? maxRows[0].max_idx : 0;
          const nextIdx = Math.max(metaEpochCount, maxIdx) + 1;
          sqlStorage.sql.exec(
            'INSERT INTO blind_relay_epochs (room_id, idx, epoch_id, payload) VALUES (?, ?, ?, ?)',
            this.roomId,
            nextIdx,
            storedEpoch.epochId,
            serialized
          );
          sqlStorage.sql.exec(
            'INSERT OR REPLACE INTO blind_relay_meta (room_id, last_seq, epoch_count) VALUES (?, ?, ?)',
            this.roomId,
            lastSeq,
            nextIdx
          );
        };
        if (typeof sqlStorage.transactionSync === 'function') {
          sqlStorage.transactionSync(write);
        } else {
          write();
        }
      } else if (hasKvStorage(this.#rawStorage)) {
        const meta = (await this.#rawStorage.get<KvRelayMeta>(
          this.#kvMetaKey()
        )) ?? { epochCount: 0, lastSeq: 0 };
        const nextIdx = meta.epochCount + 1;
        await this.#rawStorage.put(this.#kvEpochKey(nextIdx), storedEpoch);
        await this.#rawStorage.put(this.#kvMetaKey(), {
          epochCount: nextIdx,
          lastSeq: meta.lastSeq,
        } satisfies KvRelayMeta);
      } else {
        this.#memEpochs.push(storedEpoch);
      }

      this.#broadcastMessage(
        JSON.stringify({ epoch: storedEpoch, type: 'epoch' })
      );
    });
  }

  fetchEnvelopes(sinceSeq = 0): Promise<readonly EncryptedEnvelope[]> {
    return this.#enqueue(async () => {
      const floor =
        typeof sinceSeq === 'number' && Number.isFinite(sinceSeq)
          ? Math.max(0, Math.floor(sinceSeq))
          : 0;

      if (hasSqlStorage(this.#rawStorage)) {
        this.#ensureSqlSchema(this.#rawStorage);
        const rows = this.#rawStorage.sql
          .exec(
            'SELECT payload FROM blind_relay_envelopes WHERE room_id = ? AND seq > ? ORDER BY seq ASC',
            this.roomId,
            floor
          )
          .toArray();
        const out: EncryptedEnvelope[] = [];
        for (const row of rows) {
          if (typeof row.payload === 'string') {
            out.push(JSON.parse(row.payload) as EncryptedEnvelope);
          }
        }
        return out;
      }
      if (hasKvStorage(this.#rawStorage)) {
        const meta = await this.#rawStorage.get<KvRelayMeta>(this.#kvMetaKey());
        if (!meta || meta.lastSeq <= floor) return [];
        const out: EncryptedEnvelope[] = [];
        for (let s = floor + 1; s <= meta.lastSeq; s += 1) {
          const record = await this.#rawStorage.get<StoredRelayEnvelope>(
            this.#kvEnvKey(s)
          );
          if (record?.envelope) {
            out.push(cloneValue(record.envelope));
          }
        }
        return out;
      }
      return this.#memEnvelopes
        .filter((item) => item.seq > floor)
        .map((item) => cloneValue(item.envelope));
    });
  }

  getEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.#enqueue(() => this.#readStoredEpochs());
  }

  listEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.getEpochs();
  }

  async listEnvelopes(
    options: Readonly<{ cursor?: string; limit?: number }> = {}
  ): Promise<BlindRelayEnvelopePage> {
    const start = options.cursor ? Number.parseInt(options.cursor, 10) || 0 : 0;
    const limit = Math.max(
      1,
      Math.min(
        this.#maxPageLimit,
        Math.floor(options.limit ?? DEFAULT_PAGE_LIMIT)
      )
    );
    const all = await this.fetchEnvelopes(start);
    const slice = all.slice(0, limit);
    const envelopes = slice.map((envelope, i) => ({
      envelope,
      id: `env-${start + i + 1}`,
    }));
    const nextCursor = all.length > limit ? String(start + slice.length) : null;
    return { envelopes, nextCursor };
  }

  async publishEnvelope(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<BlindRelayPublishResult> {
    try {
      const seq = await this.appendEnvelope(envelope, session);
      return {
        audit: {
          epochDepth: 0,
          epochId: envelope.epochId,
          epochLag: 0,
          headEpochIds: [envelope.epochId],
          status: 'current',
          writerAuthorizedAtHead: true,
          writerDeviceId: envelope.writerDeviceId,
        },
        envelopeId: `env-${seq}`,
        ok: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason =
        error instanceof RangeError
          ? ('size' as const)
          : message.includes('unauthorized') || message.includes('denied')
            ? ('unauthorized' as const)
            : ('invalid-epoch-chain' as const);
      return { message, ok: false, reason };
    }
  }

  async publishEpoch(
    record: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<BlindRelayEpochResult> {
    try {
      await this.appendEpoch(record, session);
      return {
        hasConcurrentHeads: false,
        headEpochIds: [record.epochId],
        ok: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const reason =
        error instanceof RangeError
          ? ('size' as const)
          : message.includes('unauthorized') || message.includes('denied')
            ? ('unauthorized' as const)
            : ('invalid-epoch-chain' as const);
      return { message, ok: false, reason };
    }
  }

  async fetch(request: Request): Promise<Response> {
    const origin = request.headers.get('origin');
    if (origin && !isOriginAllowed(origin, request, this.#allowedOrigins)) {
      return Response.json({ error: 'Origin forbidden' }, { status: 403 });
    }

    if (!this.#authorize) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const isUpgrade =
      request.headers.get('upgrade')?.toLowerCase() === 'websocket';
    const authHeader = request.headers.get('authorization');
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : null;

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

    if (isUpgrade) {
      if (typeof WebSocketPair !== 'function') {
        return new Response('WebSocketPair unavailable', { status: 501 });
      }
      const pair = new WebSocketPair();
      await this.accept(pair[1], session);
      const init: ResponseInit & { webSocket: unknown } = {
        headers: { 'Sec-WebSocket-Protocol': BLIND_RELAY_PROTOCOL },
        status: 101,
        webSocket: pair[0],
      };
      return new Response(null, init);
    }

    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname.endsWith('/epochs')) {
      const epochs = await this.getEpochs();
      return Response.json({ epochs });
    }
    if (request.method === 'GET' && url.pathname.endsWith('/envelopes')) {
      const page = await this.listEnvelopes({
        cursor: url.searchParams.get('cursor') ?? undefined,
      });
      return Response.json(page);
    }
    return Response.json({ error: 'Not found' }, { status: 404 });
  }

  alarm(): Promise<void> {
    const now = Date.now();
    for (const [socket, meta] of [...this.#socketSessions.entries()]) {
      if (meta.exp !== undefined && meta.exp * 1000 <= now) {
        this.#sockets.delete(socket);
        this.#socketSessions.delete(socket);
        try {
          socket.close(4401, 'Session expired.');
        } catch {
          // Ignore close errors.
        }
      }
    }
    return Promise.resolve();
  }

  async webSocketMessage(
    socket: BlindRelaySocketLike,
    data: ArrayBuffer | string
  ): Promise<void> {
    if (typeof data !== 'string') return;
    const meta = this.#readSocketSession(socket);
    if (!meta || meta.roomId !== this.roomId) {
      socket.close(4401, 'Unauthorized socket.');
      return;
    }
    if (utf8ByteLength(data) > this.#maxRequestBytes) {
      socket.send(
        JSON.stringify({
          message: 'Frame exceeds maxRequestBytes.',
          ok: false,
          reason: 'size',
          type: 'error',
        })
      );
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      socket.send(
        JSON.stringify({
          message: 'Invalid JSON frame.',
          ok: false,
          reason: 'protocol',
          type: 'error',
        })
      );
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const msg = parsed as Record<string, unknown>;
    const requestId =
      typeof msg.requestId === 'string' ? msg.requestId : undefined;

    if (msg.type === 'ping') {
      socket.send(
        JSON.stringify({
          ...(requestId ? { requestId } : {}),
          type: 'pong',
        })
      );
      return;
    }
    if (msg.type === 'list-epochs') {
      const epochs = await this.getEpochs();
      socket.send(
        JSON.stringify({
          epochs,
          ...(requestId ? { requestId } : {}),
          type: 'epochs',
        })
      );
      return;
    }
    if (msg.type === 'list-envelopes') {
      const page = await this.listEnvelopes({
        cursor: typeof msg.cursor === 'string' ? msg.cursor : undefined,
        limit: typeof msg.limit === 'number' ? msg.limit : undefined,
      });
      socket.send(
        JSON.stringify({
          ...page,
          ...(requestId ? { requestId } : {}),
          type: 'envelopes',
        })
      );
      return;
    }
    if (msg.type === 'publish-envelope' || msg.type === 'envelope') {
      if (!meta.canWrite) {
        socket.send(
          JSON.stringify({
            message: 'Viewer session cannot publish envelopes.',
            ok: false,
            reason: 'unauthorized',
            ...(requestId ? { requestId } : {}),
            type: 'error',
          })
        );
        return;
      }
      const res = await this.publishEnvelope(
        msg.envelope as EncryptedEnvelope,
        meta
      );
      socket.send(
        JSON.stringify({
          ...res,
          ...(requestId ? { requestId } : {}),
          type: 'publish-envelope-result',
        })
      );
      return;
    }
    if (msg.type === 'publish-epoch' || msg.type === 'epoch') {
      if (!meta.canWrite) {
        socket.send(
          JSON.stringify({
            message: 'Viewer session cannot publish key epochs.',
            ok: false,
            reason: 'unauthorized',
            ...(requestId ? { requestId } : {}),
            type: 'error',
          })
        );
        return;
      }
      const res = await this.publishEpoch(
        (msg.record ?? msg.epoch) as KeyEpochRecord,
        meta
      );
      socket.send(
        JSON.stringify({
          ...res,
          ...(requestId ? { requestId } : {}),
          type: 'publish-epoch-result',
        })
      );
    }
  }

  webSocketClose(socket: BlindRelaySocketLike): void {
    this.#sockets.delete(socket);
    this.#socketSessions.delete(socket);
  }

  webSocketError(socket: BlindRelaySocketLike): void {
    this.#sockets.delete(socket);
    this.#socketSessions.delete(socket);
  }
}

export function createBlindRelayRoomHost(
  options: BlindRelayRoomHostOptions
): BlindRelayRoomHost {
  return new BlindRelayRoomHost(options);
}
