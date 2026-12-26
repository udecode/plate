import type { DocumentValue, SchemaIdentity } from '../../core';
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
import { UTF8_ENCODER } from '../e2ee/utf8';
import type { StoredRoom, SyncStorage } from '../server/runtime';
import { tryOr } from '../server/server-types';
import { isPosInt } from '../server/types';
import {
  isValidWireSteps,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../wire';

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
export const DO_SQLITE_PART_BYTES = 1_500_000;
export const DEFAULT_LOAD_LOG_WINDOW = 10_000;
export const CHUNKED_PAYLOAD_SENTINEL = '__chunked_parts__';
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
  const bytes = UTF8_ENCODER.encode(text);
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

export function writeBlobParts(
  sql: RoomStorage['sql'],
  table: 'checkpoint_parts' | 'entry_parts',
  version: number,
  serialized: string,
  maxCellBytes: number
): void {
  const parts = encodeToBlobParts(serialized, maxCellBytes);
  for (let i = 0; i < parts.length; i += 1) {
    sql.exec(
      `INSERT INTO ${table} (version, part, bytes) VALUES (?, ?, ?)`,
      version,
      i,
      parts[i]
    );
  }
}

export function readBlobParts(
  sql: RoomStorage['sql'],
  table: 'checkpoint_parts' | 'entry_parts',
  roomName: string,
  version: number
): string {
  const partRows = sql
    .exec(
      `SELECT bytes FROM ${table} WHERE version = ? ORDER BY part ASC`,
      version
    )
    .toArray();
  if (!partRows.length) {
    const label =
      table === 'entry_parts'
        ? `step payload for room "${roomName}" revision`
        : `checkpoint payload for room "${roomName}" version`;
    throw new Error(`Corrupted chunked ${label} ${version}`);
  }
  return decodeBlobParts(partRows);
}

export function initRoomSchema(
  sql: RoomStorage['sql'],
  roomName: string
): void {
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
        new Set(
          sql
            .exec(`PRAGMA table_info(${table})`)
            .toArray()
            .map((c) => c.name)
        )
    );
    if (!cols.has(column)) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      cols.add(column);
    }
  }
  const persistedRoom =
    nonEmptyString(
      sql.exec('SELECT room_name FROM room_binding WHERE id = 0').toArray()[0]
        ?.room_name
    ) ??
    nonEmptyString(
      sql.exec('SELECT room_name FROM room WHERE id = 0').toArray()[0]
        ?.room_name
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
}

export function assertRoomMatch(roomName: string, targetRoom: string): void {
  if (targetRoom !== roomName) {
    throw new Error(
      `Room isolation violation: storage bound to "${roomName}", refused "${String(targetRoom)}"`
    );
  }
}

export function clearRoomTables(
  sql: RoomStorage['sql'],
  roomName: string
): void {
  for (const table of CLEAR_TABLES) sql.exec(`DELETE FROM ${table}`);
  if (
    sql
      .exec(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_sync_host_peer_grants' LIMIT 1"
      )
      .toArray()[0]
  ) {
    sql.exec(
      'DELETE FROM "_sync_host_peer_grants" WHERE room_name = ?',
      roomName
    );
  }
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

export const assertType = (ok: boolean, message: string): void => {
  if (!ok) throw new TypeError(message);
};

export function assertValidStoredEnvelope(env: WireEnvelopeV4): void {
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

export function decodeEntryRow(
  roomName: string,
  row: Record<string, SqlValue>,
  readEntryPayload: (rawChange: string, version: number) => string
): WireEnvelopeV4 {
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
        isNumber(row.at) && Number.isFinite(row.at) && row.at >= 0 ? row.at : 0,
      version: 4,
    };
    assertValidStoredEnvelope(envelope);
    return envelope;
  }
  throw new TypeError(
    `Unsupported or legacy entry payload for room "${roomName}" revision ${ver}: expected WireEnvelopeV4 or valid vNext wire steps`
  );
}

const nodeHasAuthored = (node: unknown): boolean =>
  isObj(node) &&
  (('authored' in node && node.authored !== undefined) ||
    (Array.isArray(node.children) && node.children.some(nodeHasAuthored)));

export const envelopeTouchesAuthored = (env: WireEnvelopeV4): boolean =>
  env.steps.some(
    (step) =>
      (step.kind === 'recordOp' && AUTHORED_COLLECTIONS.has(step.collection)) ||
      (step.kind === 'setProps' &&
        Boolean(step.next) &&
        'authored' in step.next) ||
      (step.kind === 'spliceChildren' &&
        Array.isArray(step.insert) &&
        step.insert.some(nodeHasAuthored))
  );

export const serializeWireContract = (raw: unknown): string | null =>
  nonEmptyString(raw) ??
  (isObj(raw) ? tryOr(() => JSON.stringify(raw), null) : null);

export const synthesizeWireContract = (
  identity: SchemaIdentity | null,
  schema: string
): string =>
  JSON.stringify(identity ? { schema, schemaIdentity: identity } : { schema });
