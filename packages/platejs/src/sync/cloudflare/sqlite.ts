import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  sameValue,
  type SchemaIdentity,
} from '../../core';
import { isStoredSchemaIdentity } from '../../core/persistence';
import {
  getOrInit,
  isFunction,
  isNumber,
  isObj,
  isPlainObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import { isNonNegativeSafeInt } from '../../core/step-validate';
import { utf8ByteLength } from '../local/blind-relay-core';
import { canonicalAuditChange } from '../server/audit';
import type {
  StoredRoom,
  SyncRoomUpdateResult,
  SyncStorage,
} from '../server/runtime';
import { isPosInt, tryOr } from '../server/server-types';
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
const CLEAR_TABLES =
  'checkpoint_parts checkpoints entry_parts entries marks receipt_parts receipts owners scopes deleted_ids room'.split(
    ' '
  );
const AUTHORED_COLLECTIONS = new Set([
  'authored-changes',
  'authored-events',
  'suggestions',
]);
const COLUMN_MIGRATIONS: ReadonlyArray<readonly [string, string, string]> = [
  ['room', 'room_name', "TEXT NOT NULL DEFAULT ''"],
  ['room', 'schema_identity', 'TEXT'],
  ['room', 'schema_boundaries', 'TEXT'],
  ['room', 'wire_contract', 'TEXT'],
  ['room', 'rules', 'INTEGER NOT NULL DEFAULT 0'],
  ['room', 'upgrade_version', 'INTEGER NOT NULL DEFAULT 0'],
  ['room', 'revision', 'INTEGER NOT NULL DEFAULT 0'],
  ['entries', 'principal', 'TEXT'],
  ['entries', 'entry_meta', 'TEXT'],
  ['entries', 'origin', 'TEXT'],
  ['entries', 'hop_depth', 'INTEGER'],
  ['entries', 'split_right_bias_at', 'TEXT'],
  ['projection_cursors', 'schema', 'TEXT'],
  ['receipts', 'tx_id', 'TEXT'],
  ['actor_leases', 'reservation', 'TEXT'],
];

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
    if (isFunction(storage.transactionSync)) return storage.transactionSync(fn);
    const sp = `${savepointPrefix}_${(seq += 1)}`;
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
        // Ignore secondary rollback failure.
      }
      throw error;
    }
  };
}

function encodeToBlobParts(text: string, maxBytes: number): ArrayBuffer[] {
  const bytes = textEncoder.encode(text);
  if (!bytes.byteLength) return [new ArrayBuffer(0)];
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
  let out = '';
  for (const { bytes: raw } of partRows) {
    if (isString(raw)) out += raw;
    else if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
      out += decoder.decode(raw, { stream: true });
    }
  }
  return out + decoder.decode();
}

export function assertValidRoomName(roomName: string): void {
  if (
    !isString(roomName) ||
    !roomName.length ||
    roomName.length > MAX_ROOM_NAME_LEN ||
    roomName.includes('\0')
  ) {
    throw new TypeError(
      `Invalid Durable Object room name "${String(roomName)}"`
    );
  }
}

export const asAsync = <T>(fn: () => T): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    try {
      resolve(fn());
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

const assertType = (ok: boolean, message: string): void => {
  if (!ok) throw new TypeError(message);
};

function assertValidStoredEnvelope(env: WireEnvelopeV4): void {
  assertType(isObj(env), 'Invalid WireEnvelopeV4 object');
  assertType(
    env.version === 4,
    `Expected WireEnvelopeV4 version 4, got ${String(env.version)}`
  );
  assertType(
    Boolean(nonEmptyString(env.actorId)),
    'WireEnvelopeV4 requires a non-empty actorId'
  );
  assertType(
    isPosInt(env.revision),
    `WireEnvelopeV4 requires a positive integer revision, got ${String(env.revision)}`
  );
  assertType(
    isPosInt(env.clientSeq),
    'WireEnvelopeV4 requires a positive integer clientSeq'
  );
  assertType(
    isNonNegativeSafeInt(env.baseRevision),
    'WireEnvelopeV4 requires a non-negative integer baseRevision'
  );
  assertType(
    isNumber(env.timestamp) &&
      Number.isFinite(env.timestamp) &&
      env.timestamp >= 0,
    'WireEnvelopeV4 requires a non-negative finite timestamp'
  );
  if (env.encryptedPayload !== undefined) {
    assertType(
      Boolean(nonEmptyString(env.encryptedPayload)),
      'Encrypted WireEnvelopeV4 requires a non-empty string encryptedPayload'
    );
  } else {
    assertType(
      Array.isArray(env.steps),
      'Plaintext WireEnvelopeV4 requires a steps array'
    );
    validateWireSteps(env.steps);
  }
}

const nodeHasAuthored = (node: unknown): boolean =>
  isObj(node) &&
  (('authored' in node && node.authored !== undefined) ||
    (Array.isArray(node.children) && node.children.some(nodeHasAuthored)));

const serializeWireContract = (raw: unknown): string | null =>
  nonEmptyString(raw) ??
  (isObj(raw) ? tryOr(() => JSON.stringify(raw), null) : null);

const synthesizeWireContract = (
  identity: SchemaIdentity | null,
  schema: string
): string =>
  JSON.stringify(identity ? { schema, schemaIdentity: identity } : { schema });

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
    (!isNumber(options.maxCellBytes) ||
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
  const queryAll = (query: string, ...bindings: SqlValue[]) =>
    sql.exec(query, ...bindings).toArray();
  const queryOne = (query: string, ...bindings: SqlValue[]) =>
    queryAll(query, ...bindings)[0];
  const queryNum = (query: string, ...bindings: SqlValue[]): number => {
    const row = queryOne(query, ...bindings);
    const val = row ? Object.values(row)[0] : 0;
    return isNumber(val) ? val : 0;
  };
  const writeParts = (
    table: 'checkpoint_parts' | 'entry_parts',
    version: number,
    serialized: string
  ) => {
    const parts = encodeToBlobParts(serialized, maxCellBytes);
    for (let i = 0; i < parts.length; i += 1) {
      sql.exec(
        `INSERT INTO ${table} (version, part, bytes) VALUES (?, ?, ?)`,
        version,
        i,
        parts[i]
      );
    }
  };
  const readParts = (
    table: 'checkpoint_parts' | 'entry_parts',
    version: number
  ): string => {
    const partRows = queryAll(
      `SELECT bytes FROM ${table} WHERE version = ? ORDER BY part ASC`,
      version
    );
    if (!partRows.length) {
      const label =
        table === 'entry_parts'
          ? `step payload for room "${roomName}" revision`
          : `checkpoint payload for room "${roomName}" version`;
      throw new Error(`Corrupted chunked ${label} ${version}`);
    }
    return decodeBlobParts(partRows);
  };

  runAtomic(() => {
    for (const stmt of CANONICAL_TABLES.split(';')) {
      const trimmed = stmt.trim();
      if (trimmed) sql.exec(trimmed);
    }
    const colsByTable = new Map<string, Set<unknown>>();
    for (const [table, column, definition] of COLUMN_MIGRATIONS) {
      const cols = getOrInit(
        colsByTable,
        table,
        () =>
          new Set(queryAll(`PRAGMA table_info(${table})`).map((c) => c.name))
      );
      if (!cols.has(column)) {
        sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        cols.add(column);
      }
    }

    const persistedRoom =
      nonEmptyString(
        queryOne('SELECT room_name FROM room_binding WHERE id = 0')?.room_name
      ) ??
      nonEmptyString(
        queryOne('SELECT room_name FROM room WHERE id = 0')?.room_name
      );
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

  const readEntryPayload = (rawChange: string, version: number): string =>
    rawChange === CHUNKED_PAYLOAD_SENTINEL
      ? readParts('entry_parts', version)
      : rawChange;

  const decodeEntryRow = (row: Record<string, SqlValue>): WireEnvelopeV4 => {
    assertType(
      isString(row.change) && isPosInt(row.version),
      `Corrupted entry row for room "${roomName}": expected valid version and JSON change payload`
    );
    const ver = row.version as number;
    const rawJson = readEntryPayload(row.change as string, ver);
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new TypeError(
        `Corrupted entry JSON for room "${roomName}" revision ${ver}`
      );
    }
    assertType(
      isPlainObj(parsed),
      `Unsupported or corrupted entry payload for room "${roomName}" revision ${ver}: expected WireEnvelopeV4 or valid vNext wire steps`
    );
    const record = parsed as Record<string, unknown>;
    if (
      record.version === 4 &&
      isString(record.actorId) &&
      isNumber(record.clientSeq)
    ) {
      const envelope = record as unknown as WireEnvelopeV4;
      assertValidStoredEnvelope(envelope);
      assertType(
        envelope.revision === ver,
        `Corrupted entry payload for room "${roomName}" revision ${ver}: envelope revision ${String(envelope.revision)} does not match row version`
      );
      return envelope;
    }
    const entryMeta = nonEmptyString(row.entry_meta)
      ? tryOr(
          () =>
            JSON.parse(row.entry_meta as string) as Readonly<
              Record<string, unknown>
            >,
          undefined
        )
      : undefined;
    if (
      record.records == null &&
      Array.isArray(record.steps) &&
      isValidWireSteps(record.steps)
    ) {
      const envelope: WireEnvelopeV4 = {
        actorId: nonEmptyString(row.writer) ?? 'legacy',
        baseRevision: Math.max(0, ver - 1),
        clientSeq: isPosInt(row.seq) ? row.seq : ver,
        ...(entryMeta && { entryMeta }),
        revision: ver,
        steps: record.steps,
        timestamp:
          isNumber(row.at) && Number.isFinite(row.at) && row.at >= 0
            ? row.at
            : 0,
        version: 4,
      };
      assertValidStoredEnvelope(envelope);
      return envelope;
    }
    throw new TypeError(
      `Unsupported or legacy entry payload for room "${roomName}" revision ${ver}: expected WireEnvelopeV4 or valid vNext wire steps`
    );
  };

  let cachedSchema = 'vnext';
  let cachedSchemaIdentity: SchemaIdentity | null = null;
  let cachedWireContract: string | null = null;
  let cachedEpoch = 'epoch-1';
  let cachedRevision = 0;

  const readRoomMetaSync = () => {
    const row = queryOne(
      'SELECT epoch, schema, schema_identity, wire_contract, revision FROM room WHERE id = 0'
    );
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
    const parsedIdentity = isString(row.schema_identity)
      ? tryOr(() => {
          const id: unknown = JSON.parse(row.schema_identity as string);
          return isStoredSchemaIdentity(id) ? id : null;
        }, null)
      : null;
    cachedWireContract =
      nonEmptyString(row.wire_contract) ??
      (row.wire_contract === null ? null : cachedWireContract);
    cachedEpoch = nonEmptyString(row.epoch) ?? cachedEpoch;
    cachedSchema = nonEmptyString(row.schema) ?? cachedSchema;
    cachedRevision = Number.isSafeInteger(row.revision)
      ? (row.revision as number)
      : cachedRevision;
    cachedSchemaIdentity = parsedIdentity;
    return {
      epoch: cachedEpoch,
      exists: true,
      revision: cachedRevision,
      schema: cachedSchema,
      schemaIdentity: parsedIdentity,
      ...(row.schema_identity != null && !parsedIdentity
        ? { schemaIdentityState: 'corrupt' as const }
        : {}),
      wireContract: cachedWireContract,
    };
  };

  const writeRoomMetaSync = (revision?: number): void => {
    if (revision !== undefined) cachedRevision = revision;
    sql.exec(
      'INSERT OR IGNORE INTO room_counters (id, outbox_seq, lease_generation) VALUES (0, 0, 0)'
    );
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

  const loadCheckpointSync = (): RoomCheckpoint | null => {
    const row = queryOne(
      'SELECT version, at FROM checkpoints ORDER BY version DESC LIMIT 1'
    );
    if (!row || !isNumber(row.version)) return null;
    return {
      at: isNumber(row.at) ? row.at : 0,
      document: cloneValue(
        JSON.parse(readParts('checkpoint_parts', row.version)) as DocumentValue
      ),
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
    writeParts('checkpoint_parts', version, serialized);
  };

  const saveCheckpointSync = (checkpoint: RoomCheckpoint): void => {
    assertType(
      isNonNegativeSafeInt(checkpoint.version),
      `Invalid checkpoint version ${String(checkpoint.version)}`
    );
    const serialized = JSON.stringify(checkpoint.document);
    const at = Number.isFinite(checkpoint.at)
      ? Math.floor(checkpoint.at)
      : Date.now();
    if (
      queryOne(
        'SELECT version FROM checkpoints WHERE version = ? LIMIT 1',
        checkpoint.version
      )
    ) {
      const existingDoc = tryOr(
        () => JSON.parse(readParts('checkpoint_parts', checkpoint.version)),
        null
      );
      if (sameValue(existingDoc, JSON.parse(serialized))) return;
      throw new Error(
        `Checkpoint conflict: version ${checkpoint.version} already persisted in room "${roomName}"`
      );
    }

    if (
      queryNum(
        'SELECT COALESCE(MAX(version), -1) AS max_ver FROM checkpoints'
      ) > checkpoint.version
    ) {
      return;
    }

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

  const readStepsSinceSync = (
    targetRoom: string,
    sinceRevision: number
  ): readonly WireEnvelopeV4[] => {
    assertRoomMatch(targetRoom);
    assertType(
      isNonNegativeSafeInt(sinceRevision),
      `Invalid sinceRevision "${String(sinceRevision)}": expected non-negative integer`
    );
    const decoded = queryAll(
      'SELECT version, at, writer, seq, change, entry_meta FROM entries WHERE version > ? ORDER BY version ASC',
      sinceRevision
    ).map(decodeEntryRow);
    const cp = loadCheckpointSync();
    let prevRev: number | undefined =
      cp !== null && sinceRevision >= cp.version ? sinceRevision : undefined;
    for (const envelope of decoded) {
      const itemRev = envelope.revision ?? 0;
      assertType(
        prevRev === undefined || itemRev === prevRev + 1,
        `Non-contiguous log revision ${itemRev}: expected ${(prevRev ?? 0) + 1}`
      );
      prevRev = itemRev;
    }
    return decoded;
  };

  const appendStepsSync = (
    envelopes: readonly WireEnvelopeV4[],
    allowInitialCompactedOffset: boolean,
    targetCheckpointVersion?: number
  ): void => {
    if (!envelopes.length) return;
    const currentMaxStepRev = queryNum(
      'SELECT COALESCE(MAX(version), 0) AS max_rev FROM entries'
    );
    const currentMaxCpVer = queryNum(
      'SELECT COALESCE(MAX(version), 0) AS max_ver FROM checkpoints'
    );
    let expectedNextRev = Math.max(currentMaxStepRev, currentMaxCpVer) + 1;
    let seededInitialOffset = false;

    for (const env of envelopes) {
      assertValidStoredEnvelope(env);
      const rev = env.revision as number;
      const serialized = JSON.stringify(env);
      const byteLength = utf8ByteLength(serialized);
      const existing = queryOne(
        'SELECT writer, seq, change FROM entries WHERE version = ? LIMIT 1',
        rev
      );
      if (existing && isString(existing.change)) {
        const existingObj = tryOr(
          () => JSON.parse(readEntryPayload(existing.change as string, rev)),
          null
        );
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
        const lastRev = Number.isSafeInteger(lastRaw)
          ? (lastRaw as number)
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
      if (chunked) writeParts('entry_parts', rev, serialized);
      const touchesAuthored = env.steps.some(
        (step) =>
          (step.kind === 'recordOp' &&
            AUTHORED_COLLECTIONS.has(step.collection)) ||
          (step.kind === 'setProps' &&
            Boolean(step.next) &&
            'authored' in step.next) ||
          (step.kind === 'spliceChildren' &&
            Array.isArray(step.insert) &&
            step.insert.some(nodeHasAuthored))
      );
      if (touchesAuthored && env.actorId.length > 0) {
        const writer = env.actorId.startsWith('server:')
          ? env.actorId
          : `server:${env.actorId}`;
        sql.exec(
          'INSERT INTO scopes (scope, writer, max_counter) VALUES (?, ?, ?) ON CONFLICT (scope) DO UPDATE SET writer = COALESCE(scopes.writer, excluded.writer), max_counter = MAX(scopes.max_counter, excluded.max_counter)',
          `ev:${writer}`,
          writer,
          Math.max(1, env.clientSeq)
        );
      }
      if (rev > cachedRevision) cachedRevision = rev;
    }
    writeRoomMetaSync(cachedRevision);
  };

  const clearRoomImpl = (targetRoom: string): Promise<void> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      runAtomic(() => {
        for (const table of CLEAR_TABLES) sql.exec(`DELETE FROM ${table}`);
        if (
          queryOne(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_sync_host_peer_grants' LIMIT 1"
          )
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

  const loadRoomImpl = (targetRoom: string): Promise<StoredRoom | null> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      const cp = loadCheckpointSync();
      const cpVer = cp?.version ?? 0;
      const recentDesc = queryAll(
        'SELECT version, at, writer, seq, change, entry_meta FROM entries ORDER BY version DESC LIMIT ?',
        DEFAULT_LOAD_LOG_WINDOW
      );
      let decoded: WireEnvelopeV4[] = [];
      for (const row of recentDesc.reverse()) {
        const rowVer = isNumber(row.version) ? row.version : 0;
        if (cp !== null && rowVer > 0 && rowVer <= cpVer) {
          try {
            decoded.push(decodeEntryRow(row));
          } catch {
            // Drop pre-vNext rows already covered by the checkpoint so stored.log stays contiguous.
            decoded = [];
          }
        } else {
          decoded.push(decodeEntryRow(row));
        }
      }
      const firstRev = decoded[0]?.revision;
      if (firstRev !== undefined && firstRev > cpVer + 1) {
        const tail = queryAll(
          'SELECT version, at, writer, seq, change, entry_meta FROM entries WHERE version > ? AND version < ? ORDER BY version ASC',
          cpVer,
          firstRev
        ).map(decodeEntryRow);
        decoded = [...tail, ...decoded];
      }
      const meta = readRoomMetaSync();
      if (!meta.exists && !cp && !decoded.length) return null;

      let document = cloneValue(cp?.document ?? { children: [] });
      let docRevision = cpVer;
      let expectedTailRev = cpVer;
      let effectiveAt = cp?.at ?? 0;
      let lastDecodedRev: number | undefined;
      const steps: WireEnvelopeV4[] = [];

      for (const envelope of decoded) {
        const itemRev = envelope.revision ?? 0;
        if (itemRev > 0) lastDecodedRev = itemRev;
        if (itemRev > expectedTailRev) {
          assertType(
            itemRev === expectedTailRev + 1,
            `Non-contiguous log revision ${itemRev}: expected ${expectedTailRev + 1}`
          );
          expectedTailRev = itemRev;
          if (cp !== null && !isEncryptedEnvelope(envelope)) {
            if (envelope.steps.length > 0) {
              document = applyStepsToValue(document, envelope.steps);
            }
            docRevision = itemRev;
          }
          if (envelope.timestamp > 0) effectiveAt = envelope.timestamp;
        }
        steps.push(envelope);
      }

      const durableHead =
        cp !== null || lastDecodedRev !== undefined
          ? Math.max(cpVer, lastDecodedRev ?? 0)
          : meta.revision;
      return {
        at: effectiveAt || steps.at(-1)?.timestamp || 0,
        document,
        epoch: meta.epoch,
        log: steps,
        revision: cp === null && steps.length > 0 ? docRevision : durableHead,
        room: targetRoom,
        schema: meta.schema,
        schemaIdentity: meta.schemaIdentity,
        ...(meta.schemaIdentityState && {
          schemaIdentityState: meta.schemaIdentityState,
        }),
        version: durableHead,
      };
    });

  const seedRoomAsync = async (
    targetRoom: string,
    create: unknown,
    preserveExistingContract: boolean
  ): Promise<StoredRoom> => {
    const raw = isFunction(create) ? await create() : create;
    const rec = isObj(raw) ? raw : null;
    const doc: DocumentValue = cloneValue(
      (rec?.document as DocumentValue | undefined) ?? { children: [] }
    );
    const ver = isNumber(rec?.version) ? rec.version : 0;
    if (isString(rec?.schema)) cachedSchema = rec.schema;
    if (rec?.schemaIdentity !== undefined) {
      cachedSchemaIdentity = rec.schemaIdentity as SchemaIdentity | null;
    }
    if (isString(rec?.epoch)) cachedEpoch = rec.epoch;
    cachedWireContract =
      serializeWireContract(rec?.wireContract) ??
      (preserveExistingContract ? cachedWireContract : null) ??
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
  };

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
          change: canonicalAuditChange(env),
          ...(env.entryMeta && { entryMeta: cloneValue(env.entryMeta) }),
          version: env.revision ?? 0,
          writer: env.actorId,
        }));
      }),
    load: async (targetRoom, create) =>
      (await loadRoomImpl(targetRoom)) ??
      seedRoomAsync(targetRoom, create, true),
    loadCheckpoint: (targetRoom) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        return loadCheckpointSync();
      }),
    loadRoom: loadRoomImpl,
    loadStepsSince: (targetRoom, sinceRevision) =>
      asAsync(() => readStepsSinceSync(targetRoom, sinceRevision)),
    peek: loadRoomImpl,
    readSnapshot: async (targetRoom) => {
      const loaded = await loadRoomImpl(targetRoom);
      return loaded
        ? {
            document: cloneValue(loaded.document),
            room: loaded,
            version: loaded.version ?? loaded.revision,
          }
        : null;
    },
    reset: async (targetRoom, create): Promise<SyncRoomUpdateResult> => {
      await clearRoomImpl(targetRoom);
      const stored = await seedRoomAsync(targetRoom, create, false);
      return { ok: true, revision: stored.revision, room: stored };
    },
    roomName,
    saveCheckpoint: (targetRoom, checkpoint) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        runAtomic(() => saveCheckpointSync(checkpoint));
      }),
    saveRoom: (stored) =>
      asAsync(() => {
        assertRoomMatch(stored.room);
        runAtomic(() => {
          cachedEpoch = nonEmptyString(stored.epoch) ?? cachedEpoch;
          cachedSchema = nonEmptyString(stored.schema) ?? cachedSchema;
          if (stored.schemaIdentity !== undefined) {
            cachedSchemaIdentity = stored.schemaIdentity;
          }
          cachedWireContract =
            serializeWireContract(
              (stored as StoredRoom & { readonly wireContract?: unknown })
                .wireContract
            ) ??
            cachedWireContract ??
            synthesizeWireContract(cachedSchemaIdentity, cachedSchema);
          const currentMax = queryNum(
            'SELECT COALESCE(MAX(version), 0) AS max_rev FROM entries'
          );
          appendStepsSync(
            stored.log.filter(
              (env) => isNumber(env.revision) && env.revision > currentMax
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
      if (!existing) return { actual: null, ok: false, reason: 'missing' };
      if (isString(update?.schema)) cachedSchema = update.schema;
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
