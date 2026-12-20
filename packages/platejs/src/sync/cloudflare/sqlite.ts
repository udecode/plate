import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  sameValue,
  type SchemaIdentity,
} from '../../core';
import { isStoredSchemaIdentity } from '../../core/persistence';
import {
  applyV4ChangeJsonToDocument,
  lowerV4ChangeJson,
  type V4ChangeJson,
} from '../../migrations/v4-lowering';
import { utf8ByteLength } from '../local/blind-relay-core';
import type {
  StoredRoom,
  SyncRoomUpdateResult,
  SyncStorage,
} from '../server/runtime';
import {
  isEncryptedEnvelope,
  isValidWireSteps,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../wire';

export { utf8ByteLength };

/** Primitive value accepted by Cloudflare Durable Object SQLite bindings. */
export type SqlValue = ArrayBuffer | Uint8Array | number | string | null;

/** Minimal SQLite storage interface of a Cloudflare Durable Object state. */
export interface RoomStorage {
  readonly deleteAlarm?: () => Promise<void>;
  readonly getAlarm?: () => Promise<number | null>;
  readonly setAlarm?: (scheduledTime: Date | number) => Promise<void>;
  readonly sql: {
    exec(
      query: string,
      ...bindings: SqlValue[]
    ): {
      [Symbol.iterator](): Iterator<Record<string, SqlValue>>;
      toArray(): Array<Record<string, SqlValue>>;
    };
  };
  readonly transactionSync: <T>(write: () => T) => T;
}

/** Hibernatable WebSocket interface accepted by a Cloudflare Durable Object room. */
export interface RoomSocket {
  close(code?: number, reason?: string): void;
  deserializeAttachment(): unknown;
  send(message: string): void;
  serializeAttachment(value: unknown): void;
}

/** Minimal Durable Object state interface required by Cloudflare sync rooms. */
export interface RoomState {
  acceptWebSocket(socket: RoomSocket): void;
  blockConcurrencyWhile?<T>(callback: () => Promise<T>): Promise<T>;
  getWebSockets(): RoomSocket[];
  readonly id: Readonly<{ name?: string }>;
  setWebSocketAutoResponse?(
    pair?: Readonly<{ request: string; response: string }>
  ): void;
  readonly storage: RoomStorage;
  waitUntil?(promise: Promise<unknown>): void;
}

/** Persisted room snapshot checkpoint stored in Durable Object SQLite. */
export interface RoomCheckpoint {
  readonly at: number;
  readonly document: DocumentValue;
  readonly version: number;
}

/** Audit log entry returned by `SqliteRoomStorage.entries` (matches SyncStorage contract). */
export interface SqliteRoomLogEntry {
  readonly at: number;
  readonly change: WireEnvelopeV4;
  readonly entryMeta?: Readonly<Record<string, unknown>>;
  readonly version: number;
  readonly writer: string;
}

/** Room-isolated SQLite checkpoint and step log persistence for Cloudflare Durable Objects. */
export interface SqliteRoomStorage extends SyncStorage {
  readonly appendSteps: (
    roomName: string,
    envelopes: readonly WireEnvelopeV4[]
  ) => Promise<void>;
  readonly clearRoom: (roomName: string) => Promise<void>;
  readonly deleteRoom: (roomName: string) => Promise<void>;
  readonly entries: (
    roomName: string,
    sinceRevision?: number,
    throughVersion?: number
  ) => Promise<readonly SqliteRoomLogEntry[]>;
  readonly loadCheckpoint: (roomName: string) => Promise<RoomCheckpoint | null>;
  readonly loadRoom: (roomName: string) => Promise<StoredRoom | null>;
  readonly loadStepsSince: (
    roomName: string,
    sinceRevision: number
  ) => Promise<readonly WireEnvelopeV4[]>;
  readonly peek: (roomName: string) => Promise<StoredRoom | null>;
  readonly roomName: string;
  readonly saveCheckpoint: (
    roomName: string,
    checkpoint: RoomCheckpoint
  ) => Promise<void>;
  readonly saveRoom: (stored: StoredRoom) => Promise<void>;
}

const MAX_ROOM_NAME_LEN = 256;
const DO_SQLITE_PART_BYTES = 1_500_000;
const DEFAULT_LOAD_LOG_WINDOW = 10_000;
const CHUNKED_PAYLOAD_SENTINEL = '__chunked_parts__';
const OUTBOX_DEFAULT_MAX_ATTEMPTS = 8;

const textEncoder = new TextEncoder();

const CANONICAL_TABLES = `
CREATE TABLE IF NOT EXISTS room_binding (id INTEGER PRIMARY KEY CHECK (id = 0), room_name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY CHECK (id = 0), room_name TEXT NOT NULL DEFAULT '', epoch TEXT NOT NULL DEFAULT 'epoch-1', schema TEXT NOT NULL DEFAULT 'vnext', floor INTEGER NOT NULL DEFAULT 0, schema_identity TEXT, schema_boundaries TEXT, wire_contract TEXT, rules INTEGER NOT NULL DEFAULT 0, upgrade_version INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS entries (version INTEGER PRIMARY KEY, at INTEGER NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, bytes INTEGER NOT NULL, change TEXT NOT NULL, principal TEXT, entry_meta TEXT, origin TEXT, hop_depth INTEGER, split_right_bias_at TEXT);
CREATE TABLE IF NOT EXISTS entry_parts (version INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (version, part));
CREATE TABLE IF NOT EXISTS checkpoints (version INTEGER PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS checkpoint_parts (version INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (version, part));
CREATE TABLE IF NOT EXISTS marks (writer TEXT PRIMARY KEY, actor TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS receipts (epoch TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, published TEXT, tx_id TEXT, PRIMARY KEY (epoch, writer, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS receipt_parts (epoch TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (epoch, writer, seq, part));
CREATE TABLE IF NOT EXISTS owners (change TEXT PRIMARY KEY, author TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS scopes (scope TEXT PRIMARY KEY, writer TEXT, max_counter INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deleted_ids (id TEXT PRIMARY KEY, kind TEXT NOT NULL, node_hash TEXT, target_id TEXT, deleted_by TEXT NOT NULL, version INTEGER NOT NULL, bytes INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS deleted_ids_version_id ON deleted_ids (version, id);
CREATE TABLE IF NOT EXISTS room_counters (id INTEGER PRIMARY KEY CHECK (id = 0), outbox_seq INTEGER NOT NULL DEFAULT 0, lease_generation INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY, epoch TEXT NOT NULL, version INTEGER NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL, topic TEXT NOT NULL, idempotency_key TEXT NOT NULL, origin TEXT NOT NULL, hop_depth INTEGER NOT NULL, actor TEXT NOT NULL, principal TEXT NOT NULL, trigger_id TEXT, tx_id TEXT, payload TEXT NOT NULL, bytes INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT ${OUTBOX_DEFAULT_MAX_ATTEMPTS}, consumer TEXT, claim_token TEXT, claim_expires_at INTEGER, next_attempt_at INTEGER, dead_lettered_at INTEGER, dead_letter_generation INTEGER NOT NULL DEFAULT 0, last_error TEXT, replayed_count INTEGER NOT NULL DEFAULT 0, acked_at INTEGER);
CREATE TABLE IF NOT EXISTS outbox_keys (epoch TEXT NOT NULL, idempotency_key TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (epoch, idempotency_key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS projection_cursors (consumer TEXT PRIMARY KEY, epoch TEXT NOT NULL, version INTEGER NOT NULL, meta TEXT, schema TEXT, updated_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS actor_leases (peer TEXT PRIMARY KEY, actor TEXT NOT NULL, lease_id TEXT NOT NULL, epoch TEXT, generation INTEGER NOT NULL, acquired_at INTEGER NOT NULL, renewed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ttl_ms INTEGER NOT NULL, presence TEXT NOT NULL, reservation TEXT) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS actor_leases_expires ON actor_leases (expires_at);
CREATE TABLE IF NOT EXISTS turn_receipts (epoch TEXT NOT NULL, actor TEXT NOT NULL, idempotency_key TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, revision INTEGER NOT NULL, outbox_seqs TEXT NOT NULL, PRIMARY KEY (epoch, actor, idempotency_key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS compliance_ledger (sequence INTEGER PRIMARY KEY, kind TEXT NOT NULL, recorded_at INTEGER NOT NULL, payload TEXT NOT NULL);
`;

export function createSqlAtomicRunner(
  storage: Pick<RoomStorage, 'sql' | 'transactionSync'>,
  savepointPrefix: string
): <T>(fn: () => T) => T {
  let seq = 0;
  return <T>(fn: () => T): T => {
    if (typeof storage.transactionSync === 'function') {
      return storage.transactionSync(fn);
    }
    seq += 1;
    const sp = `${savepointPrefix}_${seq}`;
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
        // Ignore secondary rollback failure
      }
      throw error;
    }
  };
}

function encodeToBlobParts(text: string, maxBytes: number): ArrayBuffer[] {
  const bytes = textEncoder.encode(text);
  if (bytes.byteLength === 0) {
    return [new ArrayBuffer(0)];
  }
  const chunkSize = Math.max(256, maxBytes);
  const parts: ArrayBuffer[] = [];
  for (let start = 0; start < bytes.byteLength; start += chunkSize) {
    parts.push(bytes.slice(start, start + chunkSize).buffer);
  }
  return parts;
}

function decodeBlobParts(
  partRows: ReadonlyArray<Record<string, SqlValue>>
): string {
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  for (const row of partRows) {
    const raw = row.bytes;
    if (typeof raw === 'string') {
      chunks.push(raw);
    } else if (raw instanceof Uint8Array) {
      chunks.push(decoder.decode(raw, { stream: true }));
    } else if (raw instanceof ArrayBuffer) {
      chunks.push(decoder.decode(new Uint8Array(raw), { stream: true }));
    } else if (ArrayBuffer.isView(raw)) {
      const view = raw as ArrayBufferView;
      chunks.push(
        decoder.decode(
          new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
          { stream: true }
        )
      );
    }
  }
  const tail = decoder.decode();
  if (tail.length > 0) chunks.push(tail);
  return chunks.join('');
}

export function assertValidRoomName(roomName: string): void {
  if (
    typeof roomName !== 'string' ||
    roomName.length === 0 ||
    roomName.length > MAX_ROOM_NAME_LEN ||
    roomName.includes('\0')
  ) {
    throw new TypeError(
      `Invalid Durable Object room name "${String(roomName)}"`
    );
  }
}

function assertValidStoredEnvelope(env: WireEnvelopeV4): void {
  if (!env || typeof env !== 'object') {
    throw new TypeError('Invalid WireEnvelopeV4 object');
  }
  if (env.version !== 4) {
    throw new TypeError(
      `Expected WireEnvelopeV4 version 4, got ${String(env.version)}`
    );
  }
  if (typeof env.actorId !== 'string' || env.actorId.length === 0) {
    throw new TypeError('WireEnvelopeV4 requires a non-empty actorId');
  }
  if (
    typeof env.revision !== 'number' ||
    !Number.isSafeInteger(env.revision) ||
    env.revision <= 0
  ) {
    throw new TypeError(
      `WireEnvelopeV4 requires a positive integer revision, got ${String(env.revision)}`
    );
  }
  if (
    typeof env.clientSeq !== 'number' ||
    !Number.isSafeInteger(env.clientSeq) ||
    env.clientSeq < 1
  ) {
    throw new TypeError('WireEnvelopeV4 requires a positive integer clientSeq');
  }
  if (
    typeof env.baseRevision !== 'number' ||
    !Number.isSafeInteger(env.baseRevision) ||
    env.baseRevision < 0
  ) {
    throw new TypeError(
      'WireEnvelopeV4 requires a non-negative integer baseRevision'
    );
  }
  if (
    typeof env.timestamp !== 'number' ||
    !Number.isFinite(env.timestamp) ||
    env.timestamp < 0
  ) {
    throw new TypeError(
      'WireEnvelopeV4 requires a non-negative finite timestamp'
    );
  }
  if (env.encryptedPayload !== undefined) {
    if (
      typeof env.encryptedPayload !== 'string' ||
      env.encryptedPayload.length === 0
    ) {
      throw new TypeError(
        'Encrypted WireEnvelopeV4 requires a non-empty string encryptedPayload'
      );
    }
  } else {
    if (!Array.isArray(env.steps)) {
      throw new TypeError('Plaintext WireEnvelopeV4 requires a steps array');
    }
    validateWireSteps(env.steps);
  }
}

const asAsync = <T>(fn: () => T): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    try {
      resolve(fn());
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

/**
 * Creates a room-isolated Cloudflare Durable Object SQLite storage adapter
 * persisting chunked document checkpoints, epoch metadata, and immutable
 * ordered step logs in the canonical Durable Object SQLite schema across
 * cold restarts while failing closed on foreign room names.
 */
export function sqliteStorage(
  roomName: string,
  storage: RoomStorage,
  options?: { readonly maxCellBytes?: number }
): SqliteRoomStorage {
  assertValidRoomName(roomName);
  if (
    options?.maxCellBytes !== undefined &&
    (typeof options.maxCellBytes !== 'number' ||
      !Number.isFinite(options.maxCellBytes) ||
      options.maxCellBytes <= 0)
  ) {
    throw new RangeError(
      `Invalid maxCellBytes "${String(options.maxCellBytes)}": expected positive finite number`
    );
  }
  const { sql } = storage;
  const maxCellBytes = Math.max(
    1024,
    Math.min(
      DO_SQLITE_PART_BYTES,
      Math.floor(options?.maxCellBytes ?? DO_SQLITE_PART_BYTES)
    )
  );
  const runAtomic = createSqlAtomicRunner(storage, 'sp_room');

  const ensureColumn = (table: string, column: string, definition: string) => {
    const cols = sql
      .exec(`PRAGMA table_info(${table})`)
      .toArray()
      .map((c) => c.name);
    if (!cols.includes(column)) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };

  runAtomic(() => {
    for (const stmt of CANONICAL_TABLES.split(';')) {
      const trimmed = stmt.trim();
      if (trimmed.length > 0) {
        sql.exec(trimmed);
      }
    }
    ensureColumn('room', 'room_name', "TEXT NOT NULL DEFAULT ''");
    ensureColumn('room', 'schema_identity', 'TEXT');
    ensureColumn('room', 'schema_boundaries', 'TEXT');
    ensureColumn('room', 'wire_contract', 'TEXT');
    ensureColumn('room', 'rules', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('room', 'upgrade_version', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('room', 'revision', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('entries', 'principal', 'TEXT');
    ensureColumn('entries', 'entry_meta', 'TEXT');
    ensureColumn('entries', 'origin', 'TEXT');
    ensureColumn('entries', 'hop_depth', 'INTEGER');
    ensureColumn('entries', 'split_right_bias_at', 'TEXT');
    ensureColumn('projection_cursors', 'schema', 'TEXT');
    ensureColumn('receipts', 'tx_id', 'TEXT');
    ensureColumn('actor_leases', 'reservation', 'TEXT');

    const bindingRows = sql
      .exec('SELECT room_name FROM room_binding WHERE id = 0')
      .toArray();
    const roomRows = sql
      .exec('SELECT room_name FROM room WHERE id = 0')
      .toArray();
    const persistedRoom =
      (typeof bindingRows[0]?.room_name === 'string' &&
      bindingRows[0].room_name.length > 0
        ? bindingRows[0].room_name
        : undefined) ??
      (typeof roomRows[0]?.room_name === 'string' &&
      roomRows[0].room_name.length > 0
        ? roomRows[0].room_name
        : undefined);
    if (persistedRoom !== undefined && persistedRoom !== roomName) {
      throw new Error(
        `Durable Object SQLite storage is bound to room "${persistedRoom}", refusing access for "${roomName}"`
      );
    }
    sql.exec(
      'INSERT OR IGNORE INTO room_binding (id, room_name) VALUES (0, ?)',
      roomName
    );
  });

  const assertRoomMatch = (targetRoom: string): void => {
    if (targetRoom !== roomName) {
      throw new Error(
        `Room isolation violation: storage bound to "${roomName}", refused "${String(targetRoom)}"`
      );
    }
  };

  const ensureCountersSync = (): void => {
    sql.exec(
      'INSERT OR IGNORE INTO room_counters (id, outbox_seq, lease_generation) VALUES (0, 0, 0)'
    );
  };

  const readEntryPayload = (rawChange: string, version: number): string => {
    if (rawChange !== CHUNKED_PAYLOAD_SENTINEL) return rawChange;
    const partRows = sql
      .exec(
        'SELECT bytes FROM entry_parts WHERE version = ? ORDER BY part ASC',
        version
      )
      .toArray();
    if (partRows.length === 0) {
      throw new Error(
        `Corrupted chunked step payload for room "${roomName}" revision ${version}`
      );
    }
    return decodeBlobParts(partRows);
  };

  type DecodedEntry =
    | { readonly envelope: WireEnvelopeV4; readonly kind: 'vnext' }
    | {
        readonly at: number;
        readonly change: V4ChangeJson;
        readonly envelope: WireEnvelopeV4;
        readonly kind: 'legacy-v4';
        readonly version: number;
      };

  const decodeEntryRowDetailed = (
    row: Record<string, SqlValue>
  ): DecodedEntry | null => {
    if (typeof row.change !== 'string' || typeof row.version !== 'number') {
      return null;
    }
    const rawJson = readEntryPayload(row.change, row.version);
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.version === 4 &&
      typeof parsed.actorId === 'string' &&
      typeof parsed.clientSeq === 'number'
    ) {
      return {
        envelope: parsed as unknown as WireEnvelopeV4,
        kind: 'vnext',
      };
    }
    const writer =
      typeof row.writer === 'string' && row.writer.length > 0
        ? row.writer
        : 'legacy';
    const seq =
      typeof row.seq === 'number' &&
      Number.isSafeInteger(row.seq) &&
      row.seq > 0
        ? row.seq
        : row.version;
    const at =
      typeof row.at === 'number' && Number.isFinite(row.at) && row.at >= 0
        ? row.at
        : 0;
    let entryMeta: Readonly<Record<string, unknown>> | undefined;
    if (typeof row.entry_meta === 'string' && row.entry_meta.length > 0) {
      try {
        entryMeta = JSON.parse(row.entry_meta) as Readonly<
          Record<string, unknown>
        >;
      } catch {
        entryMeta = undefined;
      }
    }
    const rawSteps = parsed && Array.isArray(parsed.steps) ? parsed.steps : [];
    const hasLegacyRecords = Boolean(
      parsed &&
      typeof parsed === 'object' &&
      parsed.records !== undefined &&
      parsed.records !== null
    );
    const envelope: WireEnvelopeV4 = {
      actorId: writer,
      baseRevision: Math.max(0, row.version - 1),
      clientSeq: seq,
      ...(entryMeta ? { entryMeta } : {}),
      revision: row.version,
      steps: rawSteps as WireEnvelopeV4['steps'],
      timestamp: at,
      version: 4,
    };
    if (!hasLegacyRecords && isValidWireSteps(rawSteps)) {
      return { envelope, kind: 'vnext' };
    }
    return {
      at,
      change: (parsed ?? {}) as unknown as V4ChangeJson,
      envelope,
      kind: 'legacy-v4',
      version: row.version,
    };
  };

  const decodeEntryRowsDetailed = (
    rows: Array<Record<string, SqlValue>>
  ): DecodedEntry[] => {
    const out: DecodedEntry[] = [];
    for (const row of rows) {
      const entry = decodeEntryRowDetailed(row);
      if (entry) out.push(entry);
    }
    return out;
  };

  const readStepsSinceSync = (
    targetRoom: string,
    sinceRevision: number
  ): readonly WireEnvelopeV4[] => {
    assertRoomMatch(targetRoom);
    if (
      typeof sinceRevision !== 'number' ||
      !Number.isSafeInteger(sinceRevision) ||
      sinceRevision < 0
    ) {
      throw new TypeError(
        `Invalid sinceRevision "${String(sinceRevision)}": expected non-negative integer`
      );
    }
    const decoded = decodeEntryRowsDetailed(
      sql
        .exec(
          'SELECT version, at, writer, seq, change, entry_meta FROM entries WHERE version > ? ORDER BY version ASC',
          sinceRevision
        )
        .toArray()
    );
    const cp = loadCheckpointSync();
    let prevRev: number | undefined =
      cp !== null && sinceRevision >= cp.version ? sinceRevision : undefined;
    for (const item of decoded) {
      const itemRev =
        item.kind === 'legacy-v4'
          ? item.version
          : (item.envelope.revision ?? 0);
      if (prevRev !== undefined && itemRev !== prevRev + 1) {
        throw new TypeError(
          `Non-contiguous log revision ${itemRev}: expected ${prevRev + 1}`
        );
      }
      prevRev = itemRev;
    }
    if (decoded.every((entry) => entry.kind === 'vnext')) {
      return decoded.map((entry) => entry.envelope);
    }
    if (!cp) {
      return decoded.map((entry) => entry.envelope);
    }
    const prefix =
      sinceRevision > cp.version
        ? decodeEntryRowsDetailed(
            sql
              .exec(
                'SELECT version, at, writer, seq, change, entry_meta FROM entries WHERE version > ? AND version <= ? ORDER BY version ASC',
                cp.version,
                sinceRevision
              )
              .toArray()
          )
        : [];
    let curDoc = cloneValue(cp.document);
    let curRev = cp.version;
    for (const item of prefix) {
      const itemRev =
        item.kind === 'legacy-v4'
          ? item.version
          : (item.envelope.revision ?? 0);
      if (itemRev !== curRev + 1) {
        throw new TypeError(
          `Non-contiguous log revision ${itemRev}: expected ${curRev + 1}`
        );
      }
      if (item.kind === 'legacy-v4') {
        curDoc = applyV4ChangeJsonToDocument(curDoc, item.change);
      } else if (
        !isEncryptedEnvelope(item.envelope) &&
        item.envelope.steps.length > 0
      ) {
        curDoc = applyStepsToValue(curDoc, item.envelope.steps);
      }
      curRev = itemRev;
    }
    const out: WireEnvelopeV4[] = [];
    for (const item of decoded) {
      const itemRev =
        item.kind === 'legacy-v4'
          ? item.version
          : (item.envelope.revision ?? 0);
      if (itemRev <= cp.version) {
        out.push(item.envelope);
        continue;
      }
      if (itemRev !== curRev + 1) {
        throw new TypeError(
          `Non-contiguous log revision ${itemRev}: expected ${curRev + 1}`
        );
      }
      if (item.kind === 'legacy-v4') {
        const lowered = lowerV4ChangeJson(curDoc, item.change);
        curDoc = lowered.document;
        out.push({ ...item.envelope, steps: lowered.steps });
      } else {
        if (
          !isEncryptedEnvelope(item.envelope) &&
          item.envelope.steps.length > 0
        ) {
          curDoc = applyStepsToValue(curDoc, item.envelope.steps);
        }
        out.push(item.envelope);
      }
      curRev = itemRev;
    }
    return out;
  };

  let cachedSchema = 'vnext';
  let cachedSchemaIdentity: SchemaIdentity | null = null;
  let cachedWireContract: string | null = null;
  let cachedEpoch = 'epoch-1';
  let cachedRevision = 0;

  const serializeWireContract = (raw: unknown): string | null => {
    if (typeof raw === 'string' && raw.length > 0) return raw;
    if (raw && typeof raw === 'object') {
      try {
        return JSON.stringify(raw);
      } catch {
        return null;
      }
    }
    return null;
  };

  const synthesizeWireContract = (
    identity: SchemaIdentity | null,
    schema: string
  ): string =>
    JSON.stringify(
      identity
        ? {
            schema,
            schemaIdentity: identity,
          }
        : {
            schema,
          }
    );

  const readRoomMetaSync = (): {
    readonly epoch: string;
    readonly exists: boolean;
    readonly revision: number;
    readonly schema: string;
    readonly schemaIdentity: SchemaIdentity | null;
    readonly schemaIdentityState?: 'corrupt';
    readonly wireContract: string | null;
  } => {
    const row = sql
      .exec(
        'SELECT epoch, schema, schema_identity, wire_contract, revision FROM room WHERE id = 0'
      )
      .toArray()[0];
    if (!row) {
      return {
        epoch: cachedEpoch,
        exists: false,
        revision: cachedRevision,
        schema: cachedSchema,
        schemaIdentity: cachedSchemaIdentity,
        wireContract: cachedWireContract,
      };
    }
    let parsedIdentity: SchemaIdentity | null = null;
    if (typeof row.schema_identity === 'string') {
      try {
        const identity: unknown = JSON.parse(row.schema_identity);
        if (isStoredSchemaIdentity(identity)) parsedIdentity = identity;
      } catch {
        parsedIdentity = null;
      }
    }
    const wireContract =
      typeof row.wire_contract === 'string' && row.wire_contract.length > 0
        ? row.wire_contract
        : row.wire_contract === null
          ? null
          : cachedWireContract;
    const epoch =
      typeof row.epoch === 'string' && row.epoch.length > 0
        ? row.epoch
        : cachedEpoch;
    const schema =
      typeof row.schema === 'string' && row.schema.length > 0
        ? row.schema
        : cachedSchema;
    const revision =
      typeof row.revision === 'number' && Number.isSafeInteger(row.revision)
        ? row.revision
        : cachedRevision;
    cachedEpoch = epoch;
    cachedSchema = schema;
    cachedSchemaIdentity = parsedIdentity;
    cachedWireContract = wireContract;
    cachedRevision = revision;
    return {
      epoch,
      exists: true,
      revision,
      schema,
      schemaIdentity: parsedIdentity,
      ...(row.schema_identity != null && !parsedIdentity
        ? { schemaIdentityState: 'corrupt' as const }
        : {}),
      wireContract,
    };
  };

  const writeRoomMetaSync = (revision?: number): void => {
    if (revision !== undefined) cachedRevision = revision;
    ensureCountersSync();
    sql.exec(
      'INSERT INTO room (id, room_name, epoch, schema, floor, schema_identity, wire_contract, revision) VALUES (0, ?, ?, ?, 0, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET room_name = excluded.room_name, epoch = excluded.epoch, schema = excluded.schema, schema_identity = excluded.schema_identity, wire_contract = excluded.wire_contract, revision = excluded.revision',
      roomName,
      cachedEpoch,
      cachedSchema,
      cachedSchemaIdentity ? JSON.stringify(cachedSchemaIdentity) : null,
      cachedWireContract,
      cachedRevision
    );
  };

  const appendStepsSync = (
    envelopes: readonly WireEnvelopeV4[],
    allowInitialCompactedOffset: boolean,
    targetCheckpointVersion?: number
  ): void => {
    if (envelopes.length === 0) return;
    const maxVal = sql
      .exec('SELECT COALESCE(MAX(version), 0) AS max_rev FROM entries')
      .toArray()[0]?.max_rev;
    const maxCpVal = sql
      .exec('SELECT COALESCE(MAX(version), 0) AS max_ver FROM checkpoints')
      .toArray()[0]?.max_ver;
    const currentMaxStepRev = typeof maxVal === 'number' ? maxVal : 0;
    const currentMaxCpVer = typeof maxCpVal === 'number' ? maxCpVal : 0;
    const currentMaxRev = Math.max(currentMaxStepRev, currentMaxCpVer);
    let expectedNextRev = currentMaxRev + 1;
    let seededInitialOffset = false;

    for (const env of envelopes) {
      assertValidStoredEnvelope(env);
      const rev = env.revision as number;
      const serialized = JSON.stringify(env);
      const byteLength = utf8ByteLength(serialized);
      const existing = sql
        .exec(
          'SELECT writer, seq, change FROM entries WHERE version = ? LIMIT 1',
          rev
        )
        .toArray()[0];
      if (existing && typeof existing.change === 'string') {
        let existingObj: unknown = null;
        try {
          existingObj = JSON.parse(readEntryPayload(existing.change, rev));
        } catch {
          existingObj = null;
        }
        if (
          existing.writer === env.actorId &&
          existing.seq === env.clientSeq &&
          sameValue(existingObj, JSON.parse(serialized))
        ) {
          continue;
        }
        throw new Error(
          `Revision conflict: immutable revision ${rev} already committed in room "${roomName}"`
        );
      }
      if (
        allowInitialCompactedOffset &&
        currentMaxStepRev === 0 &&
        !seededInitialOffset
      ) {
        const lastRaw = envelopes.at(-1)?.revision;
        const lastRev =
          typeof lastRaw === 'number' && Number.isSafeInteger(lastRaw)
            ? lastRaw
            : rev;
        const canSeedOffset =
          currentMaxCpVer === 0
            ? rev >= 1
            : lastRev >= currentMaxCpVer &&
              (rev <= currentMaxCpVer + 1 ||
                (targetCheckpointVersion !== undefined &&
                  lastRev === targetCheckpointVersion));
        if (canSeedOffset) {
          expectedNextRev = rev;
          seededInitialOffset = true;
        }
      }
      if (rev !== expectedNextRev) {
        throw new Error(
          `Non-monotonic revision ${rev} in room "${roomName}": expected ${expectedNextRev}`
        );
      }
      expectedNextRev += 1;

      const chunked = byteLength > maxCellBytes;
      sql.exec(
        'INSERT INTO entries (version, at, writer, seq, bytes, change, entry_meta) VALUES (?, ?, ?, ?, ?, ?, ?)',
        rev,
        env.timestamp,
        env.actorId,
        env.clientSeq,
        byteLength,
        chunked ? CHUNKED_PAYLOAD_SENTINEL : serialized,
        env.entryMeta ? JSON.stringify(env.entryMeta) : null
      );
      if (chunked) {
        const parts = encodeToBlobParts(serialized, maxCellBytes);
        for (let i = 0; i < parts.length; i += 1) {
          sql.exec(
            'INSERT INTO entry_parts (version, part, bytes) VALUES (?, ?, ?)',
            rev,
            i,
            parts[i]
          );
        }
      }
      const nodeHasAuthored = (node: unknown): boolean => {
        if (!node || typeof node !== 'object') return false;
        const rec = node as Record<string, unknown>;
        if ('authored' in rec && rec.authored !== undefined) return true;
        if (Array.isArray(rec.children)) {
          return rec.children.some(nodeHasAuthored);
        }
        return false;
      };
      const touchesAuthored = env.steps.some((step) => {
        if (
          step.kind === 'recordOp' &&
          (step.collection === 'suggestions' ||
            step.collection === 'authored-changes' ||
            step.collection === 'authored-events')
        ) {
          return true;
        }
        if (step.kind === 'setProps' && step.next && 'authored' in step.next) {
          return true;
        }
        if (step.kind === 'spliceChildren' && Array.isArray(step.insert)) {
          return step.insert.some(nodeHasAuthored);
        }
        return false;
      });
      if (touchesAuthored && env.actorId.length > 0) {
        const writer = env.actorId.startsWith('server:')
          ? env.actorId
          : `server:${env.actorId}`;
        const scope = `ev:${writer}`;
        const counter = Math.max(1, env.clientSeq);
        sql.exec(
          'INSERT INTO scopes (scope, writer, max_counter) VALUES (?, ?, ?) ON CONFLICT (scope) DO UPDATE SET writer = COALESCE(scopes.writer, excluded.writer), max_counter = MAX(scopes.max_counter, excluded.max_counter)',
          scope,
          writer,
          counter
        );
      }
      if (rev > cachedRevision) cachedRevision = rev;
    }
    writeRoomMetaSync(cachedRevision);
  };

  const loadCheckpointSync = (): RoomCheckpoint | null => {
    const row = sql
      .exec('SELECT version, at FROM checkpoints ORDER BY version DESC LIMIT 1')
      .toArray()[0];
    if (!row || typeof row.version !== 'number') {
      return null;
    }
    const partRows = sql
      .exec(
        'SELECT bytes FROM checkpoint_parts WHERE version = ? ORDER BY part ASC',
        row.version
      )
      .toArray();
    if (partRows.length === 0) {
      throw new Error(
        `Corrupted chunked checkpoint payload for room "${roomName}" version ${row.version}`
      );
    }
    const rawPayload = decodeBlobParts(partRows);
    return {
      at: typeof row.at === 'number' ? row.at : 0,
      document: cloneValue(JSON.parse(rawPayload) as DocumentValue),
      version: row.version,
    };
  };

  const writeCheckpointPartsSync = (
    version: number,
    at: number,
    serialized: string
  ): void => {
    sql.exec(
      'INSERT OR REPLACE INTO checkpoints (version, at) VALUES (?, ?)',
      version,
      at
    );
    sql.exec('DELETE FROM checkpoint_parts WHERE version = ?', version);
    const parts = encodeToBlobParts(serialized, maxCellBytes);
    for (let i = 0; i < parts.length; i += 1) {
      sql.exec(
        'INSERT INTO checkpoint_parts (version, part, bytes) VALUES (?, ?, ?)',
        version,
        i,
        parts[i]
      );
    }
  };

  const saveCheckpointSync = (checkpoint: RoomCheckpoint): void => {
    if (
      typeof checkpoint.version !== 'number' ||
      !Number.isSafeInteger(checkpoint.version) ||
      checkpoint.version < 0
    ) {
      throw new TypeError(
        `Invalid checkpoint version ${String(checkpoint.version)}`
      );
    }
    const serialized = JSON.stringify(checkpoint.document);
    const at = Number.isFinite(checkpoint.at)
      ? Math.floor(checkpoint.at)
      : Date.now();
    const existingSame = sql
      .exec(
        'SELECT version FROM checkpoints WHERE version = ? LIMIT 1',
        checkpoint.version
      )
      .toArray()[0];
    if (existingSame) {
      let existingDoc: unknown = null;
      try {
        const partRows = sql
          .exec(
            'SELECT bytes FROM checkpoint_parts WHERE version = ? ORDER BY part ASC',
            checkpoint.version
          )
          .toArray();
        if (partRows.length > 0) {
          existingDoc = JSON.parse(decodeBlobParts(partRows));
        }
      } catch {
        existingDoc = null;
      }
      if (sameValue(existingDoc, JSON.parse(serialized))) return;
      throw new Error(
        `Checkpoint conflict: version ${checkpoint.version} already persisted in room "${roomName}"`
      );
    }

    const maxVer = sql
      .exec('SELECT MAX(version) AS max_ver FROM checkpoints')
      .toArray()[0]?.max_ver;
    if (typeof maxVer === 'number' && maxVer > checkpoint.version) return;

    sql.exec(
      'DELETE FROM checkpoint_parts WHERE version <= ?',
      checkpoint.version
    );
    sql.exec('DELETE FROM checkpoints WHERE version < ?', checkpoint.version);
    writeCheckpointPartsSync(checkpoint.version, at, serialized);
    if (checkpoint.version > cachedRevision) {
      cachedRevision = checkpoint.version;
    }
    writeRoomMetaSync(cachedRevision);
  };

  const clearRoomImpl = (targetRoom: string): Promise<void> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      runAtomic(() => {
        sql.exec('DELETE FROM checkpoint_parts');
        sql.exec('DELETE FROM checkpoints');
        sql.exec('DELETE FROM entry_parts');
        sql.exec('DELETE FROM entries');
        sql.exec('DELETE FROM marks');
        sql.exec('DELETE FROM receipt_parts');
        sql.exec('DELETE FROM receipts');
        sql.exec('DELETE FROM owners');
        sql.exec('DELETE FROM scopes');
        sql.exec('DELETE FROM deleted_ids');
        sql.exec('DELETE FROM room');
        if (
          sql
            .exec(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_sync_host_peer_grants' LIMIT 1"
            )
            .toArray().length > 0
        ) {
          sql.exec(
            'DELETE FROM "_sync_host_peer_grants" WHERE room_name = ?',
            roomName
          );
        }
        cachedWireContract = null;
        cachedRevision = 0;
      });
    });

  const loadCheckpointImpl = (
    targetRoom: string
  ): Promise<RoomCheckpoint | null> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      return loadCheckpointSync();
    });

  const saveCheckpointImpl = (
    targetRoom: string,
    checkpoint: RoomCheckpoint
  ): Promise<void> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      runAtomic(() => saveCheckpointSync(checkpoint));
    });

  const loadRoomImpl = (targetRoom: string): Promise<StoredRoom | null> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      const cp = loadCheckpointSync();
      const recentDesc = sql
        .exec(
          'SELECT version, at, writer, seq, change, entry_meta FROM entries ORDER BY version DESC LIMIT ?',
          DEFAULT_LOAD_LOG_WINDOW
        )
        .toArray();
      let decoded = decodeEntryRowsDetailed(recentDesc.reverse());
      const cpVer = cp?.version ?? 0;
      const firstEntry = decoded[0];
      const firstRev =
        firstEntry === undefined
          ? undefined
          : firstEntry.kind === 'legacy-v4'
            ? firstEntry.version
            : firstEntry.envelope.revision;
      if (firstRev !== undefined && firstRev > cpVer + 1) {
        const tail = decodeEntryRowsDetailed(
          sql
            .exec(
              'SELECT version, at, writer, seq, change, entry_meta FROM entries WHERE version > ? AND version < ? ORDER BY version ASC',
              cpVer,
              firstRev
            )
            .toArray()
        );
        decoded = [...tail, ...decoded];
      }
      const meta = readRoomMetaSync();
      if (!meta.exists && !cp && decoded.length === 0) return null;

      let document = cloneValue(cp?.document ?? { children: [] });
      let docRevision = cpVer;
      let expectedTailRev = cpVer;
      let effectiveAt = cp?.at ?? 0;
      let lastDecodedRev: number | undefined;
      let steps: WireEnvelopeV4[] = [];

      for (const item of decoded) {
        const itemRev =
          item.kind === 'legacy-v4'
            ? item.version
            : (item.envelope.revision ?? 0);
        if (itemRev > 0) lastDecodedRev = itemRev;

        if (item.kind === 'legacy-v4') {
          if (item.version > docRevision) {
            if (item.version !== expectedTailRev + 1) {
              throw new TypeError(
                `Non-contiguous legacy log revision ${item.version}: expected ${expectedTailRev + 1}`
              );
            }
            document = applyV4ChangeJsonToDocument(document, item.change);
            docRevision = item.version;
            expectedTailRev = item.version;
            if (item.at > 0) effectiveAt = item.at;
          }
          steps = [];
          continue;
        }

        if (itemRev > expectedTailRev) {
          if (itemRev !== expectedTailRev + 1) {
            throw new TypeError(
              `Non-contiguous log revision ${itemRev}: expected ${expectedTailRev + 1}`
            );
          }
          expectedTailRev = itemRev;
          if (cp !== null && !isEncryptedEnvelope(item.envelope)) {
            if (item.envelope.steps.length > 0) {
              document = applyStepsToValue(document, item.envelope.steps);
            }
            docRevision = itemRev;
          }
          if (item.envelope.timestamp > 0) {
            effectiveAt = item.envelope.timestamp;
          }
        }
        steps.push(item.envelope);
      }

      const durableHead =
        cp !== null || lastDecodedRev !== undefined
          ? Math.max(cpVer, lastDecodedRev ?? 0)
          : meta.revision;
      const revision =
        cp === null && steps.length > 0 ? docRevision : durableHead;
      return {
        at: effectiveAt || steps.at(-1)?.timestamp || 0,
        document,
        epoch: meta.epoch,
        log: steps,
        revision,
        room: targetRoom,
        schema: meta.schema,
        schemaIdentity: meta.schemaIdentity,
        ...(meta.schemaIdentityState
          ? { schemaIdentityState: meta.schemaIdentityState }
          : {}),
        version: durableHead,
      };
    });

  return {
    appendSteps: (targetRoom, envelopes) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        runAtomic(() => appendStepsSync(envelopes, false));
      }),
    clearRoom: clearRoomImpl,
    deleteRoom: clearRoomImpl,
    entries: (targetRoom, sinceRevision, throughVersion) =>
      asAsync(() => {
        const steps = readStepsSinceSync(targetRoom, sinceRevision ?? 0);
        const filtered =
          throughVersion !== undefined && Number.isFinite(throughVersion)
            ? steps.filter((env) => (env.revision ?? 0) <= throughVersion)
            : steps;
        return filtered.map((env) => ({
          at: env.timestamp,
          change: env,
          ...(env.entryMeta ? { entryMeta: cloneValue(env.entryMeta) } : {}),
          version: env.revision ?? 0,
          writer: env.actorId,
        }));
      }),
    load: async (targetRoom, create) => {
      const existing = await loadRoomImpl(targetRoom);
      if (existing) return existing;
      const raw = typeof create === 'function' ? await create() : create;
      const doc: DocumentValue = cloneValue(raw?.document ?? { children: [] });
      const ver = typeof raw?.version === 'number' ? raw.version : 0;
      if (typeof raw?.schema === 'string') cachedSchema = raw.schema;
      if (raw?.schemaIdentity !== undefined) {
        cachedSchemaIdentity = raw.schemaIdentity;
      }
      if (typeof raw?.epoch === 'string') cachedEpoch = raw.epoch;
      cachedWireContract =
        serializeWireContract(raw?.wireContract) ??
        cachedWireContract ??
        synthesizeWireContract(cachedSchemaIdentity, cachedSchema);
      cachedRevision = ver;
      await asAsync(() => {
        runAtomic(() => {
          saveCheckpointSync({ at: Date.now(), document: doc, version: ver });
          writeRoomMetaSync(ver);
        });
      });
      return {
        at: Date.now(),
        document: doc,
        epoch: cachedEpoch,
        log: [],
        revision: ver,
        room: targetRoom,
        schema: cachedSchema,
        schemaIdentity: cachedSchemaIdentity,
        version: ver,
      };
    },
    loadCheckpoint: loadCheckpointImpl,
    loadRoom: loadRoomImpl,
    loadStepsSince: (targetRoom, sinceRevision) =>
      asAsync(() => readStepsSinceSync(targetRoom, sinceRevision)),
    peek: loadRoomImpl,
    readSnapshot: async (targetRoom) => {
      const loaded = await loadRoomImpl(targetRoom);
      if (!loaded) return null;
      return {
        document: cloneValue(loaded.document),
        room: loaded,
        version: loaded.version ?? loaded.revision,
      };
    },
    reset: async (targetRoom, create): Promise<SyncRoomUpdateResult> => {
      await clearRoomImpl(targetRoom);
      const raw = typeof create === 'function' ? await create() : create;
      const doc: DocumentValue = cloneValue(raw?.document ?? { children: [] });
      const ver = typeof raw?.version === 'number' ? raw.version : 0;
      if (typeof raw?.schema === 'string') cachedSchema = raw.schema;
      if (raw?.schemaIdentity !== undefined) {
        cachedSchemaIdentity = raw.schemaIdentity;
      }
      if (typeof raw?.epoch === 'string') cachedEpoch = raw.epoch;
      cachedWireContract =
        serializeWireContract(raw?.wireContract) ??
        synthesizeWireContract(cachedSchemaIdentity, cachedSchema);
      cachedRevision = ver;
      await asAsync(() => {
        runAtomic(() => {
          saveCheckpointSync({ at: Date.now(), document: doc, version: ver });
          writeRoomMetaSync(ver);
        });
      });
      const stored: StoredRoom = {
        at: Date.now(),
        document: doc,
        epoch: cachedEpoch,
        log: [],
        revision: ver,
        room: targetRoom,
        schema: cachedSchema,
        schemaIdentity: cachedSchemaIdentity,
        version: ver,
      };
      return { ok: true, revision: ver, room: stored };
    },
    roomName,
    saveCheckpoint: saveCheckpointImpl,
    saveRoom: (stored) =>
      asAsync(() => {
        assertRoomMatch(stored.room);
        runAtomic(() => {
          if (typeof stored.epoch === 'string' && stored.epoch.length > 0) {
            cachedEpoch = stored.epoch;
          }
          if (typeof stored.schema === 'string' && stored.schema.length > 0) {
            cachedSchema = stored.schema;
          }
          if (stored.schemaIdentity !== undefined) {
            cachedSchemaIdentity = stored.schemaIdentity;
          }
          const storedContract = serializeWireContract(
            (stored as StoredRoom & { readonly wireContract?: unknown })
              .wireContract
          );
          if (storedContract !== null) {
            cachedWireContract = storedContract;
          } else if (cachedWireContract === null) {
            cachedWireContract = synthesizeWireContract(
              cachedSchemaIdentity,
              cachedSchema
            );
          }
          const maxRev = sql
            .exec('SELECT COALESCE(MAX(version), 0) AS max_rev FROM entries')
            .toArray()[0]?.max_rev;
          const currentMax = typeof maxRev === 'number' ? maxRev : 0;
          appendStepsSync(
            stored.log.filter(
              (env) =>
                typeof env.revision === 'number' && env.revision > currentMax
            ),
            true,
            stored.document !== undefined ? stored.revision : undefined
          );
          if (stored.document !== undefined) {
            saveCheckpointSync({
              at: Date.now(),
              document: stored.document,
              version: stored.revision,
            });
          }
          writeRoomMetaSync(Math.max(cachedRevision, stored.revision));
        });
      }),
    updateSchema: async (targetRoom, update): Promise<SyncRoomUpdateResult> => {
      const existing = await loadRoomImpl(targetRoom);
      if (!existing) {
        return { actual: null, ok: false, reason: 'missing' };
      }
      if (typeof update?.schema === 'string') cachedSchema = update.schema;
      if (update?.schemaIdentity !== undefined) {
        cachedSchemaIdentity = update.schemaIdentity;
      }
      cachedWireContract =
        serializeWireContract(update?.wireContract) ??
        synthesizeWireContract(cachedSchemaIdentity, cachedSchema);
      const nextDoc = update?.document
        ? cloneValue(update.document)
        : existing.document;
      await asAsync(() => {
        runAtomic(() => {
          if (update?.document) {
            writeCheckpointPartsSync(
              existing.revision,
              Date.now(),
              JSON.stringify(nextDoc)
            );
          }
          writeRoomMetaSync(existing.revision);
        });
      });
      const updated = await loadRoomImpl(targetRoom);
      return updated
        ? { ok: true, revision: updated.revision, room: updated }
        : { actual: null, ok: false, reason: 'missing' };
    },
  };
}
