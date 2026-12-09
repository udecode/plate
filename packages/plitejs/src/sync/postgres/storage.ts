import { cloneValue } from '../../core/clone';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import { randomUuid } from '../../internal/random-uuid';
import {
  type ChangeOwner,
  type Checkpoint,
  type CheckpointMeta,
  type ClaimedOutboxIntent,
  collectLeaseReservationConflicts,
  type ComplianceLedgerEntry,
  complianceEntryTimestamp,
  composeLeasePresence,
  computeOutboxBackoffMs,
  DELETED_IDS_MAX_BYTES,
  DELETED_IDS_MAX_ROWS,
  type DeletedIdRecord,
  deletedIdRecordBytes,
  evaluateActiveLegalHolds,
  hasConflictingReservationForBlocks,
  materializeHoldStates,
  OUTBOX_DEAD_LETTER_MAX_BYTES,
  OUTBOX_DEAD_LETTER_MAX_ROWS,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  OUTBOX_MAX_BYTES,
  OUTBOX_MAX_ROWS,
  type OutboxIntent,
  readLeaseReservation,
  type ScopeRecord,
  type StoredEntry,
  type StoredProjectionRead,
  type StoredReceipt,
  type StoredRoom,
  type StoredSnapshot,
  type StoredTurnReceipt,
  stripPresenceReservation,
  type SyncActorLease,
  type SyncActorLeasePutResult,
  type SyncActorLeaseRemoveResult,
  type SyncComplianceAppendResult,
  type SyncOutboxAckResult,
  type SyncOutboxDiscardResult,
  type SyncOutboxNackEntry,
  type SyncOutboxNackResult,
  type SyncOutboxReplayResult,
  type SyncProjectionCursor,
  type SyncProjectionCursorCommitResult,
  type SyncRoomUpdateResult,
  type SyncSchemaBoundary,
  type SyncSchemaUpdate,
  type SyncSettleResult,
  type SyncStorage,
  type SyncStorageExpected,
  type SyncStorageInit,
  type SyncStorageLimits,
  type SyncLeaseReservation,
  type SyncPresencePeerState,
  validateHoldTransition,
  type WriterMark,
} from '../server/storage';
import {
  assertValidConsumer,
  assertValidTimestamp,
  cloneJsonRecord,
  normalizeOutboxAck,
  normalizeOutboxClaim,
  normalizeOutboxDiscard,
  normalizeOutboxList,
  normalizeOutboxNack,
  normalizeOutboxReplay,
  normalizeProjectionLimit,
  prepareOutboxIntents,
  utf8ByteLength,
} from '../server/storage-helpers';

/** Single row returned by a PostgreSQL driver query. */
export type PostgresRow = Readonly<Record<string, unknown>>;

/** Minimal result shape returned by `PostgresClient.query`. */
export type PostgresQueryResult = Readonly<{
  rows: readonly PostgresRow[];
}>;

/**
 * Dependency-free PostgreSQL query client interface. Non-generic so `pg`,
 * `postgres.js`, `Bun.SQL`, Drizzle, Neon, and custom wrappers adapt directly.
 */
export type PostgresClient = Readonly<{
  query: (
    sql: string,
    params?: readonly unknown[]
  ) => Promise<PostgresQueryResult>;
}>;

/** Options for `postgresStorage`. */
export type PostgresStorageOptions = Readonly<{
  /**
   * Automatically create sync tables on first use under a transaction-scoped
   * advisory lock (default `true`). Pass `false` when applying
   * `postgresSyncSchemaSql()` through your own migration tool.
   */
  autoMigrate?: boolean;
  limits?: SyncStorageLimits;
  /** Target PostgreSQL schema identifier (default `'public'`). */
  schema?: string;
  /** Runs `fn` inside a single PostgreSQL transaction and commits on resolve. */
  transaction: <T>(fn: (tx: PostgresClient) => Promise<T>) => Promise<T>;
}>;

const SCHEMA_IDENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

const validateSchema = (schema: string): string => {
  if (!SCHEMA_IDENT_PATTERN.test(schema)) {
    throw new RangeError(
      `Invalid PostgreSQL schema identifier "${schema}". Expected /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.`
    );
  }

  return schema;
};

const qualified = (schema: string, table: string) => `"${schema}"."${table}"`;

const schemaStatements = (schema: string): readonly string[] => {
  const valid = validateSchema(schema);
  const t = (name: string) => qualified(valid, name);
  const statements: string[] = [];

  if (valid !== 'public') {
    statements.push(`CREATE SCHEMA IF NOT EXISTS "${valid}"`);
  }

  statements.push(
    `CREATE TABLE IF NOT EXISTS ${t('sync_rooms')} (
  room TEXT PRIMARY KEY,
  epoch TEXT NOT NULL,
  schema TEXT NOT NULL,
  floor INTEGER NOT NULL,
  schema_identity TEXT,
  schema_boundaries TEXT,
  rules INTEGER NOT NULL DEFAULT 0,
  upgrade_version INTEGER NOT NULL DEFAULT 0,
  revision BIGINT NOT NULL DEFAULT 0
)`,
    `ALTER TABLE ${t('sync_rooms')} ADD COLUMN IF NOT EXISTS schema_boundaries TEXT`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_entries')} (
  room TEXT NOT NULL,
  version INTEGER NOT NULL,
  at BIGINT NOT NULL,
  writer TEXT NOT NULL,
  seq INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  change TEXT NOT NULL,
  principal TEXT,
  entry_meta TEXT,
  origin TEXT,
  hop_depth INTEGER,
  PRIMARY KEY (room, version)
)`,
    `ALTER TABLE ${t('sync_entries')} ADD COLUMN IF NOT EXISTS origin TEXT`,
    `ALTER TABLE ${t('sync_entries')} ADD COLUMN IF NOT EXISTS hop_depth INTEGER`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_checkpoints')} (
  room TEXT NOT NULL,
  version INTEGER NOT NULL,
  at BIGINT NOT NULL,
  document TEXT NOT NULL,
  PRIMARY KEY (room, version)
)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_marks')} (
  room TEXT NOT NULL,
  writer TEXT NOT NULL,
  actor TEXT NOT NULL,
  PRIMARY KEY (room, writer)
)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_receipts')} (
  room TEXT NOT NULL,
  epoch TEXT NOT NULL,
  writer TEXT NOT NULL,
  seq INTEGER NOT NULL,
  digest TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL,
  published TEXT,
  PRIMARY KEY (room, epoch, writer, seq)
)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_owners')} (
  room TEXT NOT NULL,
  change TEXT NOT NULL,
  author TEXT,
  PRIMARY KEY (room, change)
)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_scopes')} (
  room TEXT NOT NULL,
  scope TEXT NOT NULL,
  writer TEXT,
  max_counter INTEGER NOT NULL,
  PRIMARY KEY (room, scope)
)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_deleted_ids')} (
  room TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  node_hash TEXT,
  target_id TEXT,
  deleted_by TEXT NOT NULL,
  version INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (room, id)
)`,
    `CREATE INDEX IF NOT EXISTS sync_deleted_ids_room_version_id ON ${t('sync_deleted_ids')} (room, version ASC, id COLLATE "C" ASC)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_room_counters')} (
  room TEXT PRIMARY KEY,
  outbox_seq BIGINT NOT NULL DEFAULT 0,
  lease_generation BIGINT NOT NULL DEFAULT 0
)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_outbox')} (
  room TEXT NOT NULL,
  seq BIGINT NOT NULL,
  epoch TEXT NOT NULL,
  version INTEGER NOT NULL,
  revision BIGINT NOT NULL,
  at BIGINT NOT NULL,
  topic TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  origin TEXT NOT NULL,
  hop_depth INTEGER NOT NULL,
  actor TEXT NOT NULL,
  principal TEXT NOT NULL,
  trigger_id TEXT,
  tx_id TEXT,
  payload TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT ${OUTBOX_DEFAULT_MAX_ATTEMPTS},
  consumer TEXT,
  claim_token TEXT,
  claim_expires_at BIGINT,
  next_attempt_at BIGINT,
  dead_lettered_at BIGINT,
  dead_letter_generation INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  replayed_count INTEGER NOT NULL DEFAULT 0,
  acked_at BIGINT,
  PRIMARY KEY (room, seq)
)`,
    `ALTER TABLE ${t('sync_outbox')} ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT ${OUTBOX_DEFAULT_MAX_ATTEMPTS}`,
    `ALTER TABLE ${t('sync_outbox')} ADD COLUMN IF NOT EXISTS next_attempt_at BIGINT`,
    `ALTER TABLE ${t('sync_outbox')} ADD COLUMN IF NOT EXISTS dead_lettered_at BIGINT`,
    `ALTER TABLE ${t('sync_outbox')} ADD COLUMN IF NOT EXISTS dead_letter_generation INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE ${t('sync_outbox')} ADD COLUMN IF NOT EXISTS last_error TEXT`,
    `ALTER TABLE ${t('sync_outbox')} ADD COLUMN IF NOT EXISTS replayed_count INTEGER NOT NULL DEFAULT 0`,
    `CREATE INDEX IF NOT EXISTS sync_outbox_room_claim_idx ON ${t('sync_outbox')} (room, acked_at, claim_expires_at, seq ASC)`,
    `CREATE INDEX IF NOT EXISTS sync_outbox_pending_rooms_idx ON ${t('sync_outbox')} (acked_at, claim_expires_at, seq ASC, room)`,
    `CREATE INDEX IF NOT EXISTS sync_outbox_room_live_idx ON ${t('sync_outbox')} (room, next_attempt_at, claim_expires_at, seq ASC) WHERE acked_at IS NULL AND dead_lettered_at IS NULL`,
    `CREATE INDEX IF NOT EXISTS sync_outbox_pending_live_rooms_idx ON ${t('sync_outbox')} (next_attempt_at, claim_expires_at, seq ASC, room) WHERE acked_at IS NULL AND dead_lettered_at IS NULL`,
    `CREATE INDEX IF NOT EXISTS sync_outbox_room_dlq_idx ON ${t('sync_outbox')} (room, dead_lettered_at ASC, seq ASC) WHERE dead_lettered_at IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_outbox_keys')} (
  room TEXT NOT NULL,
  epoch TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  seq BIGINT NOT NULL,
  PRIMARY KEY (room, epoch, idempotency_key)
)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_projection_cursors')} (
  room TEXT NOT NULL,
  consumer TEXT NOT NULL,
  epoch TEXT NOT NULL,
  version INTEGER NOT NULL,
  meta TEXT,
  schema TEXT,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (room, consumer)
)`,
    `ALTER TABLE ${t('sync_projection_cursors')} ADD COLUMN IF NOT EXISTS schema TEXT`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_actor_leases')} (
  room TEXT NOT NULL,
  peer TEXT NOT NULL,
  actor TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  epoch TEXT,
  generation BIGINT NOT NULL,
  acquired_at BIGINT NOT NULL,
  renewed_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  ttl_ms INTEGER NOT NULL,
  presence TEXT NOT NULL,
  reservation TEXT,
  PRIMARY KEY (room, peer)
)`,
    `ALTER TABLE ${t('sync_actor_leases')} ADD COLUMN IF NOT EXISTS reservation TEXT`,
    `CREATE INDEX IF NOT EXISTS sync_actor_leases_room_expires_idx ON ${t('sync_actor_leases')} (room, expires_at ASC)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_turn_receipts')} (
  room TEXT NOT NULL,
  epoch TEXT NOT NULL,
  actor TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  writer TEXT NOT NULL,
  seq INTEGER NOT NULL,
  revision BIGINT NOT NULL,
  outbox_seqs TEXT NOT NULL,
  PRIMARY KEY (room, epoch, actor, idempotency_key)
)`,
    `CREATE TABLE IF NOT EXISTS ${t('sync_compliance_ledger')} (
  room TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  kind TEXT NOT NULL,
  recorded_at BIGINT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (room, sequence)
)`
  );

  return statements;
};

/**
 * Returns the idempotent PostgreSQL DDL statements for collaborative sync
 * storage in `schema` (default `'public'`). JSON payloads use `TEXT` columns to
 * avoid `JSONB` NUL-escape incompatibilities and driver parse variance.
 */
export const postgresSyncSchemaSql = (schema = 'public'): string =>
  `${schemaStatements(schema).join(';\n\n')};\n`;

const toInt = (value: unknown, label: string): number => {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'bigint') {
    const num = Number(value);

    if (Number.isSafeInteger(num)) return num;
  }
  if (typeof value === 'string' && value.length > 0) {
    const num = Number(value);

    if (Number.isSafeInteger(num)) return num;
  }

  throw new TypeError(
    `Expected safe integer for PostgreSQL column "${label}".`
  );
};

const toNullableInt = (value: unknown, label: string): number | null => {
  if (value === null || value === undefined) return null;

  return toInt(value, label);
};

const toStr = (value: unknown, label: string): string => {
  if (typeof value === 'string') return value;

  throw new TypeError(`Expected string for PostgreSQL column "${label}".`);
};

const toNullableStr = (value: unknown, label: string): string | null => {
  if (value === null || value === undefined) return null;

  return toStr(value, label);
};

const parseJson = <T>(value: unknown, label: string): T =>
  JSON.parse(toStr(value, label)) as T;

const entryOf = (row: PostgresRow): StoredEntry => ({
  at: toInt(row.at, 'at'),
  change: parseJson(row.change, 'change'),
  ...(row.entry_meta === null || row.entry_meta === undefined
    ? {}
    : {
        entryMeta: parseJson<Readonly<Record<string, unknown>>>(
          row.entry_meta,
          'entry_meta'
        ),
      }),
  ...(row.hop_depth === null || row.hop_depth === undefined
    ? {}
    : { hopDepth: toInt(row.hop_depth, 'hop_depth') }),
  ...(row.origin === null || row.origin === undefined
    ? {}
    : { origin: toStr(row.origin, 'origin') }),
  ...(row.principal === null || row.principal === undefined
    ? {}
    : { principal: toStr(row.principal, 'principal') }),
  seq: toInt(row.seq, 'seq'),
  version: toInt(row.version, 'version'),
  writer: toStr(row.writer, 'writer'),
});

const receiptOf = (row: PostgresRow): StoredReceipt => ({
  digest: toStr(row.digest, 'digest'),
  key: {
    epoch: toStr(row.epoch, 'epoch'),
    seq: toInt(row.seq, 'seq'),
    writer: toStr(row.writer, 'writer'),
  },
  ...(row.published === null || row.published === undefined
    ? {}
    : { published: parseJson(row.published, 'published') }),
  status: toStr(row.status, 'status') as StoredReceipt['status'],
  version: toInt(row.version, 'version'),
});

const deletedIdOf = (row: PostgresRow): DeletedIdRecord => ({
  deletedBy: toStr(row.deleted_by, 'deleted_by'),
  id: toStr(row.id, 'id'),
  kind: toStr(row.kind, 'kind') as DeletedIdRecord['kind'],
  nodeHash: toNullableStr(row.node_hash, 'node_hash'),
  targetId: toNullableStr(row.target_id, 'target_id'),
  version: toInt(row.version, 'version'),
});

const scopeOf = (row: PostgresRow): ScopeRecord => ({
  maxCounter: toInt(row.max_counter, 'max_counter'),
  scope: toStr(row.scope, 'scope'),
  writer: toNullableStr(row.writer, 'writer'),
});

const outboxOf = (room: string, row: PostgresRow): OutboxIntent => ({
  ackedAt: toNullableInt(row.acked_at, 'acked_at'),
  actor: toStr(row.actor, 'actor'),
  at: toInt(row.at, 'at'),
  attemptCount: toInt(row.attempts, 'attempts'),
  claimExpiresAt: toNullableInt(row.claim_expires_at, 'claim_expires_at'),
  deadLetteredAt: toNullableInt(row.dead_lettered_at, 'dead_lettered_at'),
  deadLetterGeneration:
    row.dead_letter_generation === null ||
    row.dead_letter_generation === undefined
      ? 0
      : toInt(row.dead_letter_generation, 'dead_letter_generation'),
  epoch: toStr(row.epoch, 'epoch'),
  hopDepth: toInt(row.hop_depth, 'hop_depth'),
  idempotencyKey: toStr(row.idempotency_key, 'idempotency_key'),
  lastError: toNullableStr(row.last_error, 'last_error'),
  maxAttempts:
    row.max_attempts === null || row.max_attempts === undefined
      ? OUTBOX_DEFAULT_MAX_ATTEMPTS
      : toInt(row.max_attempts, 'max_attempts'),
  nextAttemptAt: toNullableInt(row.next_attempt_at, 'next_attempt_at'),
  origin: toStr(row.origin, 'origin'),
  payload: parseJson(row.payload, 'payload'),
  principal: toStr(row.principal, 'principal'),
  replayedCount:
    row.replayed_count === null || row.replayed_count === undefined
      ? 0
      : toInt(row.replayed_count, 'replayed_count'),
  revision: toInt(row.revision, 'revision'),
  room,
  seq: toInt(row.seq, 'seq'),
  topic: toStr(row.topic, 'topic'),
  ...(row.trigger_id === null || row.trigger_id === undefined
    ? {}
    : { trigger: toStr(row.trigger_id, 'trigger_id') }),
  ...(row.tx_id === null || row.tx_id === undefined
    ? {}
    : { txId: toStr(row.tx_id, 'tx_id') }),
  version: toInt(row.version, 'version'),
});

const claimedOutboxOf = (
  room: string,
  row: PostgresRow
): ClaimedOutboxIntent => ({
  ...outboxOf(room, row),
  claimExpiresAt: toInt(row.claim_expires_at, 'claim_expires_at'),
  claimToken: toStr(row.claim_token, 'claim_token'),
  consumer: toStr(row.consumer, 'consumer'),
});

const cursorOf = (room: string, row: PostgresRow): SyncProjectionCursor => ({
  consumer: toStr(row.consumer, 'consumer'),
  epoch: toStr(row.epoch, 'epoch'),
  ...(row.meta === null || row.meta === undefined
    ? {}
    : { meta: parseJson<Readonly<Record<string, unknown>>>(row.meta, 'meta') }),
  room,
  ...(row.schema === null || row.schema === undefined
    ? {}
    : { schema: toStr(row.schema, 'schema') }),
  updatedAt: toInt(row.updated_at, 'updated_at'),
  version: toInt(row.version, 'version'),
});

const leaseOf = (row: PostgresRow): SyncActorLease => {
  const reservation =
    row.reservation === null || row.reservation === undefined
      ? undefined
      : parseJson<SyncLeaseReservation>(row.reservation, 'reservation');
  const presence = composeLeasePresence(
    parseJson<SyncPresencePeerState>(row.presence, 'presence'),
    reservation
  );

  return {
    acquiredAt: toInt(row.acquired_at, 'acquired_at'),
    actor: toStr(row.actor, 'actor'),
    epoch: toNullableStr(row.epoch, 'epoch'),
    expiresAt: toInt(row.expires_at, 'expires_at'),
    generation: toInt(row.generation, 'generation'),
    leaseId: toStr(row.lease_id, 'lease_id'),
    peer: toStr(row.peer, 'peer'),
    presence,
    renewedAt: toInt(row.renewed_at, 'renewed_at'),
    ...(reservation === undefined ? {} : { reservation }),
    ttlMs: toInt(row.ttl_ms, 'ttl_ms'),
  };
};

const roomFromRow = (row: PostgresRow, head: number): StoredRoom => {
  const boundaries =
    row.schema_boundaries === null || row.schema_boundaries === undefined
      ? undefined
      : parseJson<SyncSchemaBoundary[]>(
          row.schema_boundaries,
          'schema_boundaries'
        );

  return {
    epoch: toStr(row.epoch, 'epoch'),
    floor: toInt(row.floor, 'floor'),
    head,
    revision: toInt(row.revision, 'revision'),
    rules: toInt(row.rules, 'rules'),
    schema: toStr(row.schema, 'schema'),
    ...(boundaries && boundaries.length > 0
      ? { schemaBoundaries: boundaries }
      : {}),
    schemaIdentity:
      row.schema_identity === null || row.schema_identity === undefined
        ? null
        : parseJson<EditorSchemaIdentity>(
            row.schema_identity,
            'schema_identity'
          ),
    upgradeVersion: toInt(row.upgrade_version, 'upgrade_version'),
  };
};

const matchesExpected = (
  current: StoredRoom | null,
  expected: SyncStorageExpected
): current is StoredRoom =>
  current !== null &&
  current.epoch === expected.epoch &&
  current.head === expected.head &&
  current.revision === expected.revision;

const placeholders = (start: number, count: number): string =>
  Array.from({ length: count }, (_, idx) => `$${start + idx}`).join(', ');

/**
 * Dependency-free PostgreSQL `SyncStorage` adapter supporting unlimited rooms,
 * per-room advisory-locked atomic settlement, transactional outbox, projection
 * cursors, durable actor leases with monotonic generation, and auto-migration.
 */
export const postgresStorage = ({
  autoMigrate = true,
  limits = {},
  schema = 'public',
  transaction,
}: PostgresStorageOptions): SyncStorage => {
  const validSchema = validateSchema(schema);
  const maxDeletedIdRows = limits.maxDeletedIdRows ?? DELETED_IDS_MAX_ROWS;
  const maxDeletedIdBytes = limits.maxDeletedIdBytes ?? DELETED_IDS_MAX_BYTES;
  const maxOutboxRows = limits.maxOutboxRows ?? OUTBOX_MAX_ROWS;
  const maxOutboxBytes = limits.maxOutboxBytes ?? OUTBOX_MAX_BYTES;
  const maxDeadLetterRows =
    limits.maxDeadLetterRows ?? OUTBOX_DEAD_LETTER_MAX_ROWS;
  const maxDeadLetterBytes =
    limits.maxDeadLetterBytes ?? OUTBOX_DEAD_LETTER_MAX_BYTES;
  const t = (name: string) => qualified(validSchema, name);
  const ddl = schemaStatements(validSchema);
  const migrateLockKey = `editor_sync_schema:${validSchema}`;

  let migrated = !autoMigrate;
  let migrating: Promise<void> | null = null;

  const ensureMigrated = async (): Promise<void> => {
    if (migrated) return;
    if (!migrating) {
      migrating = transaction(async (tx) => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          migrateLockKey,
        ]);
        for (const statement of ddl) {
          await tx.query(statement);
        }
      })
        .then(() => {
          migrated = true;
        })
        .catch((error: unknown) => {
          migrating = null;
          throw error;
        });
    }
    await migrating;
  };

  const inTx = async <T>(
    fn: (tx: PostgresClient) => Promise<T>
  ): Promise<T> => {
    await ensureMigrated();

    return transaction(fn);
  };

  const lockRoom = async (tx: PostgresClient, name: string): Promise<void> => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `editor_sync_room:${validSchema}:${name}`,
    ]);
  };

  const nextLeaseGeneration = async (
    tx: PostgresClient,
    name: string
  ): Promise<number> => {
    const res = await tx.query(
      `INSERT INTO ${t('sync_room_counters')} (room, outbox_seq, lease_generation)
       VALUES ($1, 0, 1)
       ON CONFLICT (room)
       DO UPDATE SET lease_generation = ${t('sync_room_counters')}.lease_generation + 1
       RETURNING lease_generation`,
      [name]
    );

    return toInt(res.rows[0]?.lease_generation, 'lease_generation');
  };

  const nextOutboxSeq = async (
    tx: PostgresClient,
    name: string
  ): Promise<number> => {
    const res = await tx.query(
      `INSERT INTO ${t('sync_room_counters')} (room, outbox_seq, lease_generation)
       VALUES ($1, 1, 0)
       ON CONFLICT (room)
       DO UPDATE SET outbox_seq = ${t('sync_room_counters')}.outbox_seq + 1
       RETURNING outbox_seq`,
      [name]
    );

    return toInt(res.rows[0]?.outbox_seq, 'outbox_seq');
  };

  const pruneAckedOutbox = async (tx: PostgresClient, name: string) => {
    const totalsRes = await tx.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes
       FROM ${t('sync_outbox')}
       WHERE room = $1 AND dead_lettered_at IS NULL`,
      [name]
    );
    let count = toInt(totalsRes.rows[0]?.count ?? 0, 'count');
    let totalBytes = toInt(totalsRes.rows[0]?.total_bytes ?? 0, 'total_bytes');

    if (count <= maxOutboxRows && totalBytes <= maxOutboxBytes) return;

    const ordered = await tx.query(
      `SELECT seq, bytes
       FROM ${t('sync_outbox')}
       WHERE room = $1 AND acked_at IS NOT NULL AND dead_lettered_at IS NULL
       ORDER BY seq ASC`,
      [name]
    );
    const toEvict: number[] = [];

    for (const row of ordered.rows) {
      if (count <= maxOutboxRows && totalBytes <= maxOutboxBytes) break;
      toEvict.push(toInt(row.seq, 'seq'));
      count -= 1;
      totalBytes -= toInt(row.bytes, 'bytes');
    }

    if (toEvict.length > 0) {
      await tx.query(
        `DELETE FROM ${t('sync_outbox')}
         WHERE room = $1 AND seq IN (${placeholders(2, toEvict.length)})`,
        [name, ...toEvict]
      );
    }
  };

  const pruneDeadLetterOutbox = async (tx: PostgresClient, name: string) => {
    const totalsRes = await tx.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes
       FROM ${t('sync_outbox')}
       WHERE room = $1 AND dead_lettered_at IS NOT NULL`,
      [name]
    );
    let count = toInt(totalsRes.rows[0]?.count ?? 0, 'count');
    let totalBytes = toInt(totalsRes.rows[0]?.total_bytes ?? 0, 'total_bytes');

    if (count <= maxDeadLetterRows && totalBytes <= maxDeadLetterBytes) return;

    const ordered = await tx.query(
      `SELECT seq, bytes
       FROM ${t('sync_outbox')}
       WHERE room = $1 AND dead_lettered_at IS NOT NULL
       ORDER BY dead_lettered_at ASC, seq ASC`,
      [name]
    );
    const toEvict: number[] = [];

    for (const row of ordered.rows) {
      if (count <= maxDeadLetterRows && totalBytes <= maxDeadLetterBytes) {
        break;
      }
      toEvict.push(toInt(row.seq, 'seq'));
      count -= 1;
      totalBytes -= toInt(row.bytes, 'bytes');
    }

    if (toEvict.length > 0) {
      await tx.query(
        `DELETE FROM ${t('sync_outbox')}
         WHERE room = $1 AND seq IN (${placeholders(2, toEvict.length)})`,
        [name, ...toEvict]
      );
    }
  };

  const quarantineExpiredOutbox = async (
    tx: PostgresClient,
    name: string,
    now: number
  ) => {
    const expired = await tx.query(
      `SELECT seq, bytes, last_error, dead_letter_generation
       FROM ${t('sync_outbox')}
       WHERE room = $1 AND acked_at IS NULL AND dead_lettered_at IS NULL
         AND claim_expires_at IS NOT NULL AND claim_expires_at <= $2
         AND attempts >= max_attempts
       ORDER BY seq ASC`,
      [name, now]
    );

    if (expired.rows.length === 0) return;

    for (const row of expired.rows) {
      const seq = toInt(row.seq, 'seq');
      const prevError = toNullableStr(row.last_error, 'last_error');
      const nextError = prevError ?? 'claim-lease-expired';
      const bytesDelta = prevError === null ? utf8ByteLength(nextError) : 0;
      const nextBytes = Math.max(0, toInt(row.bytes, 'bytes') + bytesDelta);
      const nextGen =
        (row.dead_letter_generation === null ||
        row.dead_letter_generation === undefined
          ? 0
          : toInt(row.dead_letter_generation, 'dead_letter_generation')) + 1;

      await tx.query(
        `UPDATE ${t('sync_outbox')}
         SET dead_lettered_at = $3, dead_letter_generation = $4,
             claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL,
             last_error = $5, bytes = $6
         WHERE room = $1 AND seq = $2`,
        [name, seq, now, nextGen, nextError, nextBytes]
      );
    }

    await pruneDeadLetterOutbox(tx, name);
  };

  const readTurnReceiptTx = async (
    tx: PostgresClient,
    name: string,
    epoch: string,
    actor: string,
    idempotencyKey: string
  ): Promise<StoredTurnReceipt | null> => {
    const turnRes = await tx.query(
      `SELECT writer, seq, revision, outbox_seqs
       FROM ${t('sync_turn_receipts')}
       WHERE room = $1 AND epoch = $2 AND actor = $3 AND idempotency_key = $4`,
      [name, epoch, actor, idempotencyKey]
    );

    if (turnRes.rows.length === 0) return null;
    const turnRow = turnRes.rows[0];
    const receiptRes = await tx.query(
      `SELECT epoch, writer, seq, digest, status, version, published
       FROM ${t('sync_receipts')}
       WHERE room = $1 AND epoch = $2 AND writer = $3 AND seq = $4`,
      [name, epoch, toStr(turnRow.writer, 'writer'), toInt(turnRow.seq, 'seq')]
    );

    if (receiptRes.rows.length === 0) return null;

    const seqs = parseJson<number[]>(turnRow.outbox_seqs, 'outbox_seqs');
    let outbox: OutboxIntent[] = [];

    if (seqs.length > 0) {
      const outRes = await tx.query(
        `SELECT * FROM ${t('sync_outbox')}
         WHERE room = $1 AND seq IN (${placeholders(2, seqs.length)})
         ORDER BY seq ASC`,
        [name, ...seqs]
      );

      outbox = outRes.rows.map((row) => outboxOf(name, row));
    }

    return {
      outbox,
      receipt: receiptOf(receiptRes.rows[0]),
      revision: toInt(turnRow.revision, 'revision'),
    };
  };

  const readRoom = async (
    tx: PostgresClient,
    name: string,
    lock: 'share' | 'update' = 'share'
  ): Promise<StoredRoom | null> => {
    const { rows } = await tx.query(
      `SELECT epoch, floor, revision, rules, schema, schema_identity, schema_boundaries, upgrade_version
       FROM ${t('sync_rooms')}
       WHERE room = $1${lock === 'update' ? ' FOR UPDATE' : ' FOR SHARE'}`,
      [name]
    );

    if (rows.length === 0) return null;

    const row = rows[0];
    const floor = toInt(row.floor, 'floor');
    const headRes = await tx.query(
      `SELECT MAX(version) AS head FROM ${t('sync_entries')} WHERE room = $1`,
      [name]
    );
    const rawHead = headRes.rows[0]?.head;
    const head =
      rawHead === null || rawHead === undefined
        ? floor
        : toInt(rawHead, 'head');

    return roomFromRow(row, head);
  };

  const bindOwners = async (
    tx: PostgresClient,
    name: string,
    owners: readonly ChangeOwner[]
  ) => {
    for (const { author, change } of owners) {
      await tx.query(
        `INSERT INTO ${t('sync_owners')} (room, change, author)
         VALUES ($1, $2, $3)
         ON CONFLICT (room, change) DO NOTHING`,
        [name, change, author]
      );
    }
  };

  const bindScopes = async (
    tx: PostgresClient,
    name: string,
    scopes: readonly ScopeRecord[]
  ) => {
    for (const { maxCounter, scope, writer } of scopes) {
      await tx.query(
        `INSERT INTO ${t('sync_scopes')} (room, scope, writer, max_counter)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (room, scope)
         DO UPDATE SET max_counter = GREATEST(${t('sync_scopes')}.max_counter, EXCLUDED.max_counter)`,
        [name, scope, writer, maxCounter]
      );
    }
  };

  const applyDeletedIds = async (
    tx: PostgresClient,
    name: string,
    deletedIds: readonly DeletedIdRecord[] | undefined,
    restoredIds: readonly string[] | undefined
  ) => {
    if (restoredIds && restoredIds.length > 0) {
      await tx.query(
        `DELETE FROM ${t('sync_deleted_ids')}
         WHERE room = $1 AND id IN (${placeholders(2, restoredIds.length)})`,
        [name, ...restoredIds]
      );
    }
    if (!deletedIds || deletedIds.length === 0) return;

    for (const record of deletedIds) {
      await tx.query(
        `INSERT INTO ${t('sync_deleted_ids')}
           (room, id, kind, node_hash, target_id, deleted_by, version, bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (room, id)
         DO UPDATE SET
           kind = EXCLUDED.kind,
           node_hash = EXCLUDED.node_hash,
           target_id = EXCLUDED.target_id,
           deleted_by = EXCLUDED.deleted_by,
           version = EXCLUDED.version,
           bytes = EXCLUDED.bytes`,
        [
          name,
          record.id,
          record.kind,
          record.nodeHash,
          record.targetId,
          record.deletedBy,
          record.version,
          deletedIdRecordBytes(record),
        ]
      );
    }

    const totalsRes = await tx.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes
       FROM ${t('sync_deleted_ids')}
       WHERE room = $1`,
      [name]
    );
    let count = toInt(totalsRes.rows[0]?.count ?? 0, 'count');
    let totalBytes = toInt(totalsRes.rows[0]?.total_bytes ?? 0, 'total_bytes');

    if (count <= maxDeletedIdRows && totalBytes <= maxDeletedIdBytes) return;

    const ordered = await tx.query(
      `SELECT id, bytes
       FROM ${t('sync_deleted_ids')}
       WHERE room = $1
       ORDER BY version ASC, id COLLATE "C" ASC`,
      [name]
    );
    const toEvict: string[] = [];

    for (const row of ordered.rows) {
      if (count <= maxDeletedIdRows && totalBytes <= maxDeletedIdBytes) break;
      toEvict.push(toStr(row.id, 'id'));
      count -= 1;
      totalBytes -= toInt(row.bytes, 'bytes');
    }

    if (toEvict.length > 0) {
      await tx.query(
        `DELETE FROM ${t('sync_deleted_ids')}
         WHERE room = $1 AND id IN (${placeholders(2, toEvict.length)})`,
        [name, ...toEvict]
      );
    }
  };

  const insertInitialChildren = async (
    tx: PostgresClient,
    name: string,
    create: SyncStorageInit
  ) => {
    await tx.query(
      `INSERT INTO ${t('sync_checkpoints')} (room, version, at, document)
       VALUES ($1, $2, $3, $4)`,
      [
        name,
        create.checkpoint.version,
        create.checkpoint.at,
        JSON.stringify(create.checkpoint.document),
      ]
    );
    await bindOwners(tx, name, create.owners());
    if (create.scopes) {
      await bindScopes(tx, name, create.scopes());
    }
  };

  const insertInitialRoom = async (
    tx: PostgresClient,
    name: string,
    create: SyncStorageInit
  ): Promise<StoredRoom | null> => {
    const epoch = randomUuid();
    const identityJson = JSON.stringify(create.schemaIdentity);
    const inserted = await tx.query(
      `INSERT INTO ${t('sync_rooms')}
         (room, epoch, schema, floor, schema_identity, schema_boundaries, rules, upgrade_version, revision)
       VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, 0)
       ON CONFLICT (room) DO NOTHING
       RETURNING epoch, floor, revision, rules, schema, schema_identity, schema_boundaries, upgrade_version`,
      [
        name,
        epoch,
        create.schema,
        create.checkpoint.version,
        identityJson,
        create.rules,
        create.checkpoint.version,
      ]
    );

    if (inserted.rows.length === 0) return null;

    await insertInitialChildren(tx, name, create);

    return roomFromRow(inserted.rows[0], create.checkpoint.version);
  };

  const resetExistingRoom = async (
    tx: PostgresClient,
    name: string,
    create: SyncStorageInit
  ): Promise<StoredRoom> => {
    for (const table of [
      'sync_entries',
      'sync_checkpoints',
      'sync_marks',
      'sync_receipts',
      'sync_owners',
      'sync_scopes',
      'sync_deleted_ids',
      'sync_turn_receipts',
      'sync_actor_leases',
    ]) {
      await tx.query(`DELETE FROM ${t(table)} WHERE room = $1`, [name]);
    }
    // Preserve sync_room_counters, sync_outbox, sync_outbox_keys, and sync_projection_cursors.

    const epoch = randomUuid();
    const identityJson = JSON.stringify(create.schemaIdentity);
    const updated = await tx.query(
      `UPDATE ${t('sync_rooms')}
       SET epoch = $2,
           schema = $3,
           floor = $4,
           schema_identity = $5,
           schema_boundaries = NULL,
           rules = $6,
           upgrade_version = $7,
           revision = 0
       WHERE room = $1
       RETURNING epoch, floor, revision, rules, schema, schema_identity, schema_boundaries, upgrade_version`,
      [
        name,
        epoch,
        create.schema,
        create.checkpoint.version,
        identityJson,
        create.rules,
        create.checkpoint.version,
      ]
    );

    if (updated.rows.length === 0) {
      throw new Error(`Room ${name} reset failed unexpectedly.`);
    }

    await insertInitialChildren(tx, name, create);

    return roomFromRow(updated.rows[0], create.checkpoint.version);
  };

  return {
    ackOutbox: async (name, options) => {
      const { claimToken, consumer, now, seqs } = normalizeOutboxAck(options);

      if (seqs.length === 0) {
        return { acked: [], rejected: [] };
      }

      return inTx(async (tx): Promise<SyncOutboxAckResult> => {
        await lockRoom(tx, name);
        const acked: number[] = [];
        const rejected: number[] = [];

        for (const seq of seqs) {
          const res = await tx.query(
            `UPDATE ${t('sync_outbox')}
             SET acked_at = $2, claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL
             WHERE room = $1 AND seq = $3 AND acked_at IS NULL AND dead_lettered_at IS NULL
               AND consumer = $4 AND claim_token = $5
               AND claim_expires_at IS NOT NULL AND claim_expires_at > $2
             RETURNING seq`,
            [name, now, seq, consumer, claimToken]
          );

          if (res.rows.length > 0) {
            acked.push(seq);
          } else {
            rejected.push(seq);
          }
        }
        if (acked.length > 0) {
          await pruneAckedOutbox(tx, name);
        }

        return { acked, rejected };
      });
    },

    checkpoint: (name, version) =>
      inTx(async (tx): Promise<Checkpoint | null> => {
        const { rows } = await tx.query(
          `SELECT version, at, document
           FROM ${t('sync_checkpoints')}
           WHERE room = $1 AND version <= $2
           ORDER BY version DESC
           LIMIT 1`,
          [name, version]
        );

        if (rows.length === 0) return null;
        const row = rows[0];

        return {
          at: toInt(row.at, 'at'),
          document: parseJson(row.document, 'document'),
          version: toInt(row.version, 'version'),
        };
      }),

    checkpoints: (name, version) =>
      inTx(async (tx): Promise<readonly CheckpointMeta[]> => {
        const { rows } = await tx.query(
          `SELECT version, at
           FROM ${t('sync_checkpoints')}
           WHERE room = $1
           ORDER BY version ASC`,
          [name]
        );
        const list = rows.map((row) => ({
          at: toInt(row.at, 'at'),
          version: toInt(row.version, 'version'),
        }));
        const newest = list.findLastIndex((cp) => cp.version <= version);

        return list.slice(Math.max(newest, 0));
      }),

    claimOutbox: async (name, options) => {
      const { consumer, leaseMs, limit, now, topics } =
        normalizeOutboxClaim(options);

      return inTx(async (tx): Promise<readonly ClaimedOutboxIntent[]> => {
        await lockRoom(tx, name);
        await quarantineExpiredOutbox(tx, name, now);

        if (topics !== null && topics.length === 0) {
          return [];
        }

        const params: unknown[] = [name, now];
        let topicClause = '';

        if (topics !== null) {
          topicClause = ` AND topic IN (${placeholders(3, topics.length)})`;
          params.push(...topics);
        }
        params.push(limit);

        const selected = await tx.query(
          `SELECT * FROM ${t('sync_outbox')}
           WHERE room = $1 AND acked_at IS NULL AND dead_lettered_at IS NULL
             AND (claim_expires_at IS NULL OR claim_expires_at <= $2)
             AND (next_attempt_at IS NULL OR next_attempt_at <= $2)
             AND attempts < max_attempts${topicClause}
           ORDER BY seq ASC
           LIMIT $${params.length}`,
          params
        );

        if (selected.rows.length === 0) return [];

        const claimToken = randomUuid();
        const claimExpiresAt = now + leaseMs;
        const claimed: ClaimedOutboxIntent[] = [];

        for (const row of selected.rows) {
          const seq = toInt(row.seq, 'seq');
          const nextAttempts = toInt(row.attempts, 'attempts') + 1;

          await tx.query(
            `UPDATE ${t('sync_outbox')}
             SET consumer = $3, claim_token = $4, claim_expires_at = $5, next_attempt_at = NULL, attempts = $6
             WHERE room = $1 AND seq = $2`,
            [name, seq, consumer, claimToken, claimExpiresAt, nextAttempts]
          );
          claimed.push(
            claimedOutboxOf(name, {
              ...row,
              attempts: nextAttempts,
              claim_expires_at: claimExpiresAt,
              claim_token: claimToken,
              consumer,
              next_attempt_at: null,
            })
          );
        }

        return claimed;
      });
    },

    commitProjectionCursor: async (name, consumer, update) => {
      const validConsumer = assertValidConsumer(consumer);
      const clonedMeta = cloneJsonRecord(update.meta);

      return inTx(async (tx): Promise<SyncProjectionCursorCommitResult> => {
        await lockRoom(tx, name);
        const current = await readRoom(tx, name, 'share');
        const existingRes = await tx.query(
          `SELECT consumer, epoch, version, meta, schema, updated_at
           FROM ${t('sync_projection_cursors')}
           WHERE room = $1 AND consumer = $2`,
          [name, validConsumer]
        );
        const existing =
          existingRes.rows.length === 0
            ? null
            : cursorOf(name, existingRes.rows[0]);

        if (!current || current.epoch !== update.epoch) {
          return { actual: existing, ok: false, reason: 'epoch' };
        }
        if (
          !Number.isSafeInteger(update.version) ||
          update.version < 0 ||
          update.version > current.head
        ) {
          return { actual: existing, ok: false, reason: 'ahead' };
        }
        if (
          update.expectedEpoch !== undefined &&
          (existing?.epoch ?? null) !== update.expectedEpoch
        ) {
          return { actual: existing, ok: false, reason: 'stale' };
        }
        if (
          update.expectedVersion !== undefined &&
          (existing?.version ?? null) !== update.expectedVersion
        ) {
          return { actual: existing, ok: false, reason: 'stale' };
        }
        if (
          update.expectedSchema !== undefined &&
          current.schema !== update.expectedSchema
        ) {
          return { actual: existing, ok: false, reason: 'stale' };
        }
        const nextSchema = update.schema ?? update.expectedSchema;

        if (
          existing &&
          existing.epoch === update.epoch &&
          (existing.schema === undefined ||
            existing.schema === (nextSchema ?? current.schema)) &&
          update.version < existing.version
        ) {
          return { actual: existing, ok: false, reason: 'regressed' };
        }

        const updatedAt = Date.now();

        await tx.query(
          `INSERT INTO ${t('sync_projection_cursors')} (room, consumer, epoch, version, meta, schema, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (room, consumer)
           DO UPDATE SET
             epoch = EXCLUDED.epoch,
             version = EXCLUDED.version,
             meta = EXCLUDED.meta,
             schema = EXCLUDED.schema,
             updated_at = EXCLUDED.updated_at`,
          [
            name,
            validConsumer,
            update.epoch,
            update.version,
            clonedMeta === undefined ? null : JSON.stringify(clonedMeta),
            nextSchema ?? null,
            updatedAt,
          ]
        );

        return {
          cursor: {
            consumer: validConsumer,
            epoch: update.epoch,
            ...(clonedMeta === undefined ? {} : { meta: clonedMeta }),
            room: name,
            ...(nextSchema === undefined ? {} : { schema: nextSchema }),
            updatedAt,
            version: update.version,
          },
          ok: true,
        };
      });
    },

    deletedIds: (name, ids) =>
      inTx(async (tx): Promise<readonly DeletedIdRecord[]> => {
        if (ids.length === 0) return [];
        const { rows } = await tx.query(
          `SELECT id, kind, node_hash, target_id, deleted_by, version
           FROM ${t('sync_deleted_ids')}
           WHERE room = $1 AND id IN (${placeholders(2, ids.length)})`,
          [name, ...ids]
        );
        const byId = new Map<string, DeletedIdRecord>();

        for (const row of rows) {
          const item = deletedIdOf(row);

          byId.set(item.id, item);
        }

        return ids.flatMap((id) => {
          const item = byId.get(id);

          return item ? [item] : [];
        });
      }),

    entries: (name, version, throughVersion) =>
      inTx(async (tx): Promise<readonly StoredEntry[]> => {
        const { rows } =
          throughVersion === undefined
            ? await tx.query(
                `SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth
                 FROM ${t('sync_entries')}
                 WHERE room = $1 AND version > $2
                 ORDER BY version ASC`,
                [name, version]
              )
            : await tx.query(
                `SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth
                 FROM ${t('sync_entries')}
                 WHERE room = $1 AND version > $2 AND version <= $3
                 ORDER BY version ASC`,
                [name, version, throughVersion]
              );

        return rows.map(entryOf);
      }),

    getProjectionCursor: async (name, consumer) => {
      const validConsumer = assertValidConsumer(consumer);

      return inTx(async (tx): Promise<SyncProjectionCursor | null> => {
        const { rows } = await tx.query(
          `SELECT consumer, epoch, version, meta, schema, updated_at
           FROM ${t('sync_projection_cursors')}
           WHERE room = $1 AND consumer = $2`,
          [name, validConsumer]
        );

        return rows.length === 0 ? null : cursorOf(name, rows[0]);
      });
    },

    lastSeq: (name, writer) =>
      inTx(async (tx): Promise<number> => {
        const room = await readRoom(tx, name);

        if (!room) return 0;

        const { rows } = await tx.query(
          `SELECT COALESCE(MAX(seq), 0) AS max_seq
           FROM ${t('sync_receipts')}
           WHERE room = $1 AND epoch = $2 AND writer = $3`,
          [name, room.epoch, writer]
        );

        return toInt(rows[0]?.max_seq ?? 0, 'max_seq');
      }),

    listActorLeases: (name, now = Date.now()) =>
      inTx(async (tx): Promise<readonly SyncActorLease[]> => {
        const { rows } = await tx.query(
          `SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation
           FROM ${t('sync_actor_leases')}
           WHERE room = $1 AND expires_at > $2
           ORDER BY peer COLLATE "C" ASC`,
          [name, now]
        );

        return rows.map(leaseOf);
      }),

    discardDeadLetter: async (name, options) => {
      const { epoch, items, limit, now, topics } =
        normalizeOutboxDiscard(options);

      return inTx(async (tx): Promise<SyncOutboxDiscardResult> => {
        await lockRoom(tx, name);
        await quarantineExpiredOutbox(tx, name, now);

        if (topics !== null && topics.length === 0) {
          return {
            discarded: [],
            rejected: items ? items.map((item) => item.seq) : [],
          };
        }

        const topicSet = topics ? new Set(topics) : null;
        const discarded: number[] = [];
        const rejected: number[] = [];

        if (items !== null) {
          for (const item of items) {
            const res = await tx.query(
              `SELECT seq, epoch, topic, dead_lettered_at, dead_letter_generation
               FROM ${t('sync_outbox')}
               WHERE room = $1 AND seq = $2`,
              [name, item.seq]
            );
            const row = res.rows[0];
            const rowGen =
              row?.dead_letter_generation === null ||
              row?.dead_letter_generation === undefined
                ? 0
                : toInt(row.dead_letter_generation, 'dead_letter_generation');

            if (
              discarded.length < limit &&
              row &&
              row.dead_lettered_at !== null &&
              (item.deadLetterGeneration === undefined ||
                rowGen === item.deadLetterGeneration) &&
              (epoch === null || toStr(row.epoch, 'epoch') === epoch) &&
              (!topicSet || topicSet.has(toStr(row.topic, 'topic')))
            ) {
              await tx.query(
                `DELETE FROM ${t('sync_outbox')} WHERE room = $1 AND seq = $2`,
                [name, item.seq]
              );
              discarded.push(item.seq);
            } else {
              rejected.push(item.seq);
            }
          }
        } else {
          const params: unknown[] = [name];
          let clause = 'room = $1 AND dead_lettered_at IS NOT NULL';

          if (epoch !== null) {
            params.push(epoch);
            clause += ` AND epoch = $${params.length}`;
          }
          if (topics !== null) {
            const start = params.length + 1;

            params.push(...topics);
            clause += ` AND topic IN (${placeholders(start, topics.length)})`;
          }
          params.push(limit);

          const selected = await tx.query(
            `SELECT seq FROM ${t('sync_outbox')}
             WHERE ${clause}
             ORDER BY seq ASC
             LIMIT $${params.length}`,
            params
          );

          for (const row of selected.rows) {
            const seq = toInt(row.seq, 'seq');

            await tx.query(
              `DELETE FROM ${t('sync_outbox')} WHERE room = $1 AND seq = $2`,
              [name, seq]
            );
            discarded.push(seq);
          }
        }

        return { discarded, rejected };
      });
    },

    listOutbox: async (name, options) => {
      const { afterSeq, epoch, limit, now, statuses, topics } =
        normalizeOutboxList(options);

      if (topics !== null && topics.length === 0) {
        return [];
      }
      if (statuses.length === 0) {
        return [];
      }

      return inTx(async (tx): Promise<readonly OutboxIntent[]> => {
        await lockRoom(tx, name);
        await quarantineExpiredOutbox(tx, name, now);

        const params: unknown[] = [name, afterSeq];
        let clause = 'room = $1 AND seq > $2';

        if (epoch !== null) {
          params.push(epoch);
          clause += ` AND epoch = $${params.length}`;
        }
        if (topics !== null) {
          const start = params.length + 1;

          params.push(...topics);
          clause += ` AND topic IN (${placeholders(start, topics.length)})`;
        }

        const statusSet = new Set(statuses);
        const statusClauses: string[] = [];

        if (statusSet.has('acked')) {
          statusClauses.push('acked_at IS NOT NULL');
        }
        if (statusSet.has('dead-letter')) {
          statusClauses.push(
            '(acked_at IS NULL AND dead_lettered_at IS NOT NULL)'
          );
        }
        if (statusSet.has('processing')) {
          params.push(now);
          statusClauses.push(
            `(acked_at IS NULL AND dead_lettered_at IS NULL AND claim_expires_at IS NOT NULL AND claim_expires_at > $${params.length})`
          );
        }
        if (statusSet.has('retry-wait')) {
          params.push(now);
          statusClauses.push(
            `(acked_at IS NULL AND dead_lettered_at IS NULL AND claim_expires_at IS NULL AND next_attempt_at IS NOT NULL AND next_attempt_at > $${params.length})`
          );
        }
        if (statusSet.has('pending')) {
          params.push(now);
          const pNow = `$${params.length}`;

          statusClauses.push(
            `(acked_at IS NULL AND dead_lettered_at IS NULL AND ((claim_expires_at IS NOT NULL AND claim_expires_at <= ${pNow}) OR (claim_expires_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ${pNow}))))`
          );
        }

        clause += ` AND (${statusClauses.join(' OR ')})`;
        params.push(limit);

        const { rows } = await tx.query(
          `SELECT * FROM ${t('sync_outbox')}
           WHERE ${clause}
           ORDER BY seq ASC
           LIMIT $${params.length}`,
          params
        );

        return rows.map((row) => outboxOf(name, row));
      });
    },

    listOutboxRooms: async (now = Date.now(), limit = 100) => {
      const validNow = assertValidTimestamp(now, 'Outbox rooms now');
      const validLimit = normalizeOutboxList({ limit }, validNow).limit;

      return inTx(async (tx): Promise<readonly string[]> => {
        const { rows } = await tx.query(
          `SELECT room, MIN(seq) AS earliest_seq
           FROM ${t('sync_outbox')}
           WHERE acked_at IS NULL AND dead_lettered_at IS NULL
             AND ((claim_expires_at IS NOT NULL AND claim_expires_at <= $1)
                  OR (claim_expires_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= $1)))
           GROUP BY room
           ORDER BY earliest_seq ASC, room COLLATE "C" ASC
           LIMIT $2`,
          [validNow, validLimit]
        );

        return rows.map((row) => toStr(row.room, 'room'));
      });
    },

    nackOutbox: async (name, options) => {
      const { backoff, claimToken, consumer, items, now } =
        normalizeOutboxNack(options);

      if (items.length === 0) {
        return { entries: [], nextAttemptAt: null };
      }

      return inTx(async (tx): Promise<SyncOutboxNackResult> => {
        await lockRoom(tx, name);
        const entries: SyncOutboxNackEntry[] = [];
        let minNextAttemptAt: number | null = null;
        let deadLetteredAny = false;

        for (const item of items) {
          const res = await tx.query(
            `SELECT seq, acked_at, dead_lettered_at, dead_letter_generation,
                    consumer, claim_token, claim_expires_at, attempts, max_attempts,
                    last_error, bytes
             FROM ${t('sync_outbox')}
             WHERE room = $1 AND seq = $2`,
            [name, item.seq]
          );
          const row = res.rows[0];
          const claimExpiresAt = row
            ? toNullableInt(row.claim_expires_at, 'claim_expires_at')
            : null;

          if (
            !row ||
            row.acked_at !== null ||
            row.dead_lettered_at !== null ||
            toNullableStr(row.consumer, 'consumer') !== consumer ||
            toNullableStr(row.claim_token, 'claim_token') !== claimToken ||
            claimExpiresAt === null ||
            claimExpiresAt <= now
          ) {
            entries.push({ outcome: 'rejected', seq: item.seq });
            continue;
          }

          const prevError = toNullableStr(row.last_error, 'last_error');
          const prevErrBytes = prevError ? utf8ByteLength(prevError) : 0;
          const nextErrBytes = item.error ? utf8ByteLength(item.error) : 0;
          const nextBytes = Math.max(
            0,
            toInt(row.bytes, 'bytes') + (nextErrBytes - prevErrBytes)
          );
          const currentAttempts = toInt(row.attempts, 'attempts');
          const maxAttempts =
            row.max_attempts === null || row.max_attempts === undefined
              ? OUTBOX_DEFAULT_MAX_ATTEMPTS
              : toInt(row.max_attempts, 'max_attempts');
          const currentGen =
            row.dead_letter_generation === null ||
            row.dead_letter_generation === undefined
              ? 0
              : toInt(row.dead_letter_generation, 'dead_letter_generation');

          if (item.kind === 'dead-letter') {
            const nextGen = currentGen + 1;

            await tx.query(
              `UPDATE ${t('sync_outbox')}
               SET dead_lettered_at = $3, dead_letter_generation = $4,
                   claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL,
                   last_error = $5, bytes = $6
               WHERE room = $1 AND seq = $2`,
              [name, item.seq, now, nextGen, item.error, nextBytes]
            );
            deadLetteredAny = true;
            entries.push({
              attemptCount: currentAttempts,
              deadLetterGeneration: nextGen,
              maxAttempts,
              outcome: 'dead-lettered',
              seq: item.seq,
            });
            continue;
          }

          const effectiveAttempts = item.countAttempt
            ? currentAttempts
            : Math.max(0, currentAttempts - 1);

          if (item.countAttempt && effectiveAttempts >= maxAttempts) {
            const nextGen = currentGen + 1;

            await tx.query(
              `UPDATE ${t('sync_outbox')}
               SET attempts = $3, dead_lettered_at = $4, dead_letter_generation = $5,
                   claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL,
                   last_error = $6, bytes = $7
               WHERE room = $1 AND seq = $2`,
              [
                name,
                item.seq,
                effectiveAttempts,
                now,
                nextGen,
                item.error,
                nextBytes,
              ]
            );
            deadLetteredAny = true;
            entries.push({
              attemptCount: effectiveAttempts,
              deadLetterGeneration: nextGen,
              maxAttempts,
              outcome: 'dead-lettered',
              seq: item.seq,
            });
            continue;
          }

          const delayMs =
            item.retryAfterMs ??
            computeOutboxBackoffMs(Math.max(1, effectiveAttempts), backoff);
          const nextAttemptAt = now + delayMs;

          await tx.query(
            `UPDATE ${t('sync_outbox')}
             SET attempts = $3, claim_token = NULL, claim_expires_at = NULL,
                 next_attempt_at = $4, last_error = $5, bytes = $6
             WHERE room = $1 AND seq = $2`,
            [
              name,
              item.seq,
              effectiveAttempts,
              nextAttemptAt,
              item.error,
              nextBytes,
            ]
          );
          if (minNextAttemptAt === null || nextAttemptAt < minNextAttemptAt) {
            minNextAttemptAt = nextAttemptAt;
          }
          entries.push({
            attemptCount: effectiveAttempts,
            maxAttempts,
            nextAttemptAt,
            outcome: 'retried',
            seq: item.seq,
          });
        }

        if (deadLetteredAny) {
          await pruneDeadLetterOutbox(tx, name);
        }

        return { entries, nextAttemptAt: minNextAttemptAt };
      });
    },

    nextOutboxDeadline: async (name, now = Date.now()) => {
      const validNow = assertValidTimestamp(now, 'Outbox deadline now');

      return inTx(async (tx): Promise<number | null> => {
        const dueRes = await tx.query(
          `SELECT seq FROM ${t('sync_outbox')}
           WHERE room = $1 AND acked_at IS NULL AND dead_lettered_at IS NULL
             AND ((claim_expires_at IS NOT NULL AND claim_expires_at <= $2)
                  OR (claim_expires_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= $2)))
           LIMIT 1`,
          [name, validNow]
        );

        if (dueRes.rows.length > 0) return validNow;

        const futureRes = await tx.query(
          `SELECT
             MIN(CASE WHEN claim_expires_at IS NOT NULL AND claim_expires_at > $2 THEN claim_expires_at END) AS min_claim,
             MIN(CASE WHEN claim_expires_at IS NULL AND next_attempt_at IS NOT NULL AND next_attempt_at > $2 THEN next_attempt_at END) AS min_retry
           FROM ${t('sync_outbox')}
           WHERE room = $1 AND acked_at IS NULL AND dead_lettered_at IS NULL`,
          [name, validNow]
        );
        const row = futureRes.rows[0];
        const minClaim = row ? toNullableInt(row.min_claim, 'min_claim') : null;
        const minRetry = row ? toNullableInt(row.min_retry, 'min_retry') : null;

        if (minClaim === null) return minRetry;
        if (minRetry === null) return minClaim;

        return Math.min(minClaim, minRetry);
      });
    },

    replayDeadLetter: async (name, options) => {
      const { epoch, items, limit, maxAttempts, now, topics } =
        normalizeOutboxReplay(options);

      return inTx(async (tx): Promise<SyncOutboxReplayResult> => {
        await lockRoom(tx, name);
        await quarantineExpiredOutbox(tx, name, now);

        if (topics !== null && topics.length === 0) {
          return {
            rejected: items ? items.map((item) => item.seq) : [],
            replayed: [],
          };
        }

        const topicSet = topics ? new Set(topics) : null;
        const replayed: number[] = [];
        const rejected: number[] = [];
        const liveTotalsRes = await tx.query(
          `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes
           FROM ${t('sync_outbox')}
           WHERE room = $1 AND acked_at IS NULL AND dead_lettered_at IS NULL`,
          [name]
        );
        let liveRows = toInt(liveTotalsRes.rows[0]?.count ?? 0, 'count');
        let liveBytes = toInt(
          liveTotalsRes.rows[0]?.total_bytes ?? 0,
          'total_bytes'
        );

        const tryReviveRow = async (row: PostgresRow): Promise<boolean> => {
          const seq = toInt(row.seq, 'seq');
          const prevError = toNullableStr(row.last_error, 'last_error');
          const errBytes = prevError ? utf8ByteLength(prevError) : 0;
          const nextBytes = Math.max(0, toInt(row.bytes, 'bytes') - errBytes);

          if (
            liveRows + 1 > maxOutboxRows ||
            liveBytes + nextBytes > maxOutboxBytes
          ) {
            return false;
          }

          const nextMaxAttempts =
            maxAttempts ??
            (row.max_attempts === null || row.max_attempts === undefined
              ? OUTBOX_DEFAULT_MAX_ATTEMPTS
              : toInt(row.max_attempts, 'max_attempts'));
          const nextReplayed =
            (row.replayed_count === null || row.replayed_count === undefined
              ? 0
              : toInt(row.replayed_count, 'replayed_count')) + 1;

          await tx.query(
            `UPDATE ${t('sync_outbox')}
             SET dead_lettered_at = NULL, next_attempt_at = NULL,
                 claim_token = NULL, claim_expires_at = NULL, consumer = NULL,
                 attempts = 0, max_attempts = $3, replayed_count = $4,
                 last_error = NULL, bytes = $5
             WHERE room = $1 AND seq = $2`,
            [name, seq, nextMaxAttempts, nextReplayed, nextBytes]
          );
          liveRows += 1;
          liveBytes += nextBytes;
          replayed.push(seq);

          return true;
        };

        if (items !== null) {
          for (const item of items) {
            const res = await tx.query(
              `SELECT seq, epoch, topic, dead_lettered_at, dead_letter_generation,
                      max_attempts, replayed_count, last_error, bytes
               FROM ${t('sync_outbox')}
               WHERE room = $1 AND seq = $2`,
              [name, item.seq]
            );
            const row = res.rows[0];
            const rowGen =
              row?.dead_letter_generation === null ||
              row?.dead_letter_generation === undefined
                ? 0
                : toInt(row.dead_letter_generation, 'dead_letter_generation');

            if (
              replayed.length < limit &&
              row &&
              row.dead_lettered_at !== null &&
              (item.deadLetterGeneration === undefined ||
                rowGen === item.deadLetterGeneration) &&
              (epoch === null || toStr(row.epoch, 'epoch') === epoch) &&
              (!topicSet || topicSet.has(toStr(row.topic, 'topic'))) &&
              (await tryReviveRow(row))
            ) {
              continue;
            }
            rejected.push(item.seq);
          }
        } else {
          const params: unknown[] = [name];
          let clause = 'room = $1 AND dead_lettered_at IS NOT NULL';

          if (epoch !== null) {
            params.push(epoch);
            clause += ` AND epoch = $${params.length}`;
          }
          if (topics !== null) {
            const start = params.length + 1;

            params.push(...topics);
            clause += ` AND topic IN (${placeholders(start, topics.length)})`;
          }
          params.push(limit);

          const selected = await tx.query(
            `SELECT seq, max_attempts, replayed_count, last_error, bytes
             FROM ${t('sync_outbox')}
             WHERE ${clause}
             ORDER BY seq ASC
             LIMIT $${params.length}`,
            params
          );

          for (const row of selected.rows) {
            if (!(await tryReviveRow(row))) break;
          }
        }

        return { rejected, replayed };
      });
    },

    load: (name, create) =>
      inTx(async (tx): Promise<StoredRoom> => {
        const existing = await readRoom(tx, name);

        if (existing) return existing;

        const created = await insertInitialRoom(tx, name, create);

        if (created) return created;

        const winner = await readRoom(tx, name);

        if (!winner) {
          throw new Error(`Room ${name} vanished during concurrent load.`);
        }

        return winner;
      }),

    logged: (name, version) =>
      inTx(async (tx): Promise<number> => {
        const { rows } = await tx.query(
          `SELECT COALESCE(SUM(bytes), 0) AS total
           FROM ${t('sync_entries')}
           WHERE room = $1 AND version > $2`,
          [name, version]
        );

        return toInt(rows[0]?.total ?? 0, 'total');
      }),

    mark: (name, writer) =>
      inTx(async (tx): Promise<WriterMark | null> => {
        const { rows } = await tx.query(
          `SELECT actor, writer
           FROM ${t('sync_marks')}
           WHERE room = $1 AND writer = $2`,
          [name, writer]
        );

        if (rows.length === 0) return null;

        return {
          actor: toStr(rows[0].actor, 'actor'),
          writer: toStr(rows[0].writer, 'writer'),
        };
      }),

    nextLeaseDeadline: (name) =>
      inTx(async (tx): Promise<number | null> => {
        const { rows } = await tx.query(
          `SELECT MIN(expires_at) AS next_deadline
           FROM ${t('sync_actor_leases')}
           WHERE room = $1`,
          [name]
        );

        return toNullableInt(rows[0]?.next_deadline, 'next_deadline');
      }),

    owners: (name, changes) =>
      inTx(async (tx): Promise<readonly ChangeOwner[]> => {
        if (changes.length === 0) return [];
        const { rows } = await tx.query(
          `SELECT change, author
           FROM ${t('sync_owners')}
           WHERE room = $1 AND change IN (${placeholders(2, changes.length)})`,
          [name, ...changes]
        );
        const byChange = new Map<string, ChangeOwner>();

        for (const row of rows) {
          const item: ChangeOwner = {
            author: toNullableStr(row.author, 'author'),
            change: toStr(row.change, 'change'),
          };

          byChange.set(item.change, item);
        }

        return changes.flatMap((change) => {
          const item = byChange.get(change);

          return item ? [item] : [];
        });
      }),

    peek: (name) => inTx((tx) => readRoom(tx, name)),

    pruneActorLeases: (name, now) =>
      inTx(async (tx): Promise<readonly string[]> => {
        await lockRoom(tx, name);
        const { rows } = await tx.query(
          `DELETE FROM ${t('sync_actor_leases')}
           WHERE room = $1 AND expires_at <= $2
           RETURNING peer`,
          [name, now]
        );

        return rows.map((row) => toStr(row.peer, 'peer')).sort();
      }),

    putActorLease: (name, input) =>
      inTx(async (tx): Promise<SyncActorLeasePutResult> => {
        await lockRoom(tx, name);

        const activeRes = await tx.query(
          `SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation
           FROM ${t('sync_actor_leases')}
           WHERE room = $1 AND expires_at > $2
           ORDER BY peer COLLATE "C" ASC`,
          [name, input.now]
        );
        const activeLeases = activeRes.rows.map(leaseOf);
        const existing =
          activeLeases.find((lease) => lease.peer === input.peer) ?? null;

        if (
          input.expectedEpoch !== undefined ||
          input.expectedRevision !== undefined
        ) {
          const currentRoom = await readRoom(tx, name);

          if (input.expectedRevision !== undefined) {
            if (
              !currentRoom ||
              currentRoom.epoch !== input.expectedEpoch ||
              currentRoom.revision !== input.expectedRevision
            ) {
              return {
                actualGeneration: existing?.generation ?? null,
                ok: false,
                reason: 'epoch',
              };
            }
          } else if (currentRoom && currentRoom.epoch !== input.expectedEpoch) {
            return {
              actualGeneration: existing?.generation ?? null,
              ok: false,
              reason: 'epoch',
            };
          }
        }

        if (input.expectedGeneration !== undefined) {
          if (input.expectedGeneration === 0) {
            if (existing !== null) {
              return {
                actualGeneration: existing.generation,
                ok: false,
                reason: 'generation',
              };
            }
          } else if (
            existing === null ||
            existing.generation !== input.expectedGeneration
          ) {
            return {
              actualGeneration: existing?.generation ?? null,
              ok: false,
              reason: 'generation',
            };
          }
        }

        if (input.reservation !== undefined) {
          const conflicts = collectLeaseReservationConflicts(activeLeases, {
            epoch: input.epoch,
            now: input.now,
            peer: input.peer,
            reservation: input.reservation,
          });

          if (conflicts.length > 0) {
            return {
              actualGeneration: existing?.generation ?? null,
              conflicts,
              ok: false,
              reason: 'conflict',
            };
          }
        }

        if (!existing && activeLeases.length >= input.maxLeases) {
          return { actualGeneration: null, ok: false, reason: 'limit' };
        }

        await tx.query(
          `DELETE FROM ${t('sync_actor_leases')}
           WHERE room = $1 AND expires_at <= $2`,
          [name, input.now]
        );

        const isRenewal =
          existing !== null && input.expectedGeneration !== undefined;
        const generation = isRenewal
          ? existing.generation
          : await nextLeaseGeneration(tx, name);
        const acquiredAt = isRenewal ? existing.acquiredAt : input.now;
        const ttlMs = Math.max(0, input.expiresAt - input.now);
        const storedPresence = stripPresenceReservation(input.presence);
        const storedReservation =
          input.reservation === undefined
            ? undefined
            : cloneValue(input.reservation);

        await tx.query(
          `INSERT INTO ${t('sync_actor_leases')}
             (room, peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (room, peer)
           DO UPDATE SET
             actor = EXCLUDED.actor,
             lease_id = EXCLUDED.lease_id,
             epoch = EXCLUDED.epoch,
             generation = EXCLUDED.generation,
             acquired_at = EXCLUDED.acquired_at,
             renewed_at = EXCLUDED.renewed_at,
             expires_at = EXCLUDED.expires_at,
             ttl_ms = EXCLUDED.ttl_ms,
             presence = EXCLUDED.presence,
             reservation = EXCLUDED.reservation`,
          [
            name,
            input.peer,
            input.actor,
            input.leaseId,
            input.epoch,
            generation,
            acquiredAt,
            input.now,
            input.expiresAt,
            ttlMs,
            JSON.stringify(storedPresence),
            storedReservation === undefined
              ? null
              : JSON.stringify(storedReservation),
          ]
        );

        return {
          lease: {
            acquiredAt,
            actor: input.actor,
            epoch: input.epoch,
            expiresAt: input.expiresAt,
            generation,
            leaseId: input.leaseId,
            peer: input.peer,
            presence: composeLeasePresence(
              cloneValue(storedPresence),
              storedReservation
            ),
            renewedAt: input.now,
            ...(storedReservation === undefined
              ? {}
              : { reservation: storedReservation }),
            ttlMs,
          },
          ok: true,
        };
      }),

    reach: (name, limit) =>
      inTx(async (tx): Promise<number> => {
        const room = await readRoom(tx, name);

        if (!room) return 0;

        const { rows } = await tx.query(
          `SELECT version, bytes
           FROM ${t('sync_entries')}
           WHERE room = $1
           ORDER BY version DESC`,
          [name]
        );
        let total = 0;

        for (const row of rows) {
          total += toInt(row.bytes, 'bytes');
          if (total > limit) return toInt(row.version, 'version');
        }

        return room.floor;
      }),

    readProjectionDelta: async (name, consumer, options) => {
      const validConsumer = assertValidConsumer(consumer);
      const limit = normalizeProjectionLimit(options?.limit);

      return inTx(async (tx): Promise<StoredProjectionRead | null> => {
        const current = await readRoom(tx, name, 'share');

        if (!current) return null;

        const cursorRes = await tx.query(
          `SELECT consumer, epoch, version, meta, schema, updated_at
           FROM ${t('sync_projection_cursors')}
           WHERE room = $1 AND consumer = $2`,
          [name, validConsumer]
        );
        const cursor =
          cursorRes.rows.length === 0
            ? null
            : cursorOf(name, cursorRes.rows[0]);
        const crossedSchemaBoundary =
          cursor !== null &&
          (cursor.schema === undefined
            ? (current.schemaBoundaries?.some(
                (boundary) => boundary.version >= cursor.version
              ) ?? false)
            : cursor.schema !== current.schema ||
              (current.schemaBoundaries?.some(
                (boundary) => boundary.version > cursor.version
              ) ??
                false));

        if (
          !cursor ||
          cursor.epoch !== current.epoch ||
          cursor.version < current.floor ||
          crossedSchemaBoundary
        ) {
          const cpRes = await tx.query(
            `SELECT version, at, document
             FROM ${t('sync_checkpoints')}
             WHERE room = $1 AND version <= $2
             ORDER BY version DESC
             LIMIT 1`,
            [name, current.head]
          );

          if (cpRes.rows.length === 0) return null;

          const cpRow = cpRes.rows[0];
          const checkpoint: Checkpoint = {
            at: toInt(cpRow.at, 'at'),
            document: parseJson(cpRow.document, 'document'),
            version: toInt(cpRow.version, 'version'),
          };
          const tailRes = await tx.query(
            `SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth
             FROM ${t('sync_entries')}
             WHERE room = $1 AND version > $2 AND version <= $3
             ORDER BY version ASC`,
            [name, checkpoint.version, current.head]
          );

          return {
            checkpoint,
            cursor,
            entries: tailRes.rows.map(entryOf),
            epoch: current.epoch,
            floor: current.floor,
            kind: 'snapshot',
            room: name,
            schema: current.schema,
            version: current.head,
          };
        }

        if (cursor.version >= current.head) {
          return {
            cursor,
            epoch: current.epoch,
            kind: 'up-to-date',
            room: name,
            schema: current.schema,
            version: current.head,
          };
        }

        const entryRes = await tx.query(
          `SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth
           FROM ${t('sync_entries')}
           WHERE room = $1 AND version > $2 AND version <= $3
           ORDER BY version ASC
           LIMIT $4`,
          [name, cursor.version, current.head, limit + 1]
        );
        const hasMore = entryRes.rows.length > limit;
        const page = (
          hasMore ? entryRes.rows.slice(0, limit) : entryRes.rows
        ).map(entryOf);
        const toVersion = page.at(-1)?.version ?? cursor.version;

        return {
          cursor,
          entries: page,
          epoch: current.epoch,
          fromVersion: cursor.version,
          hasMore,
          kind: 'delta',
          room: name,
          schema: current.schema,
          toVersion,
        };
      });
    },

    readSnapshot: (name, version) =>
      inTx(async (tx): Promise<StoredSnapshot | null> => {
        if (version !== undefined && !Number.isSafeInteger(version)) {
          return null;
        }

        const room = await readRoom(tx, name, 'share');

        if (!room) return null;

        const targetVersion = version ?? room.head;

        if (targetVersion < room.floor || targetVersion > room.head) {
          return null;
        }

        const cpRes = await tx.query(
          `SELECT version, at, document
           FROM ${t('sync_checkpoints')}
           WHERE room = $1 AND version <= $2
           ORDER BY version DESC
           LIMIT 1`,
          [name, targetVersion]
        );

        if (cpRes.rows.length === 0) return null;

        const cpRow = cpRes.rows[0];
        const checkpoint: Checkpoint = {
          at: toInt(cpRow.at, 'at'),
          document: parseJson(cpRow.document, 'document'),
          version: toInt(cpRow.version, 'version'),
        };
        const entriesRes = await tx.query(
          `SELECT version, at, writer, seq, bytes, change, principal, entry_meta, origin, hop_depth
           FROM ${t('sync_entries')}
           WHERE room = $1 AND version > $2 AND version <= $3
           ORDER BY version ASC`,
          [name, checkpoint.version, targetVersion]
        );
        let logged = 0;

        for (const row of entriesRes.rows) {
          logged += toInt(row.bytes, 'bytes');
        }

        return {
          checkpoint,
          entries: entriesRes.rows.map(entryOf),
          logged,
          room,
        };
      }),

    receipt: (name, key) =>
      inTx(async (tx): Promise<StoredReceipt | null> => {
        const { rows } = await tx.query(
          `SELECT epoch, writer, seq, digest, status, version, published
           FROM ${t('sync_receipts')}
           WHERE room = $1 AND epoch = $2 AND writer = $3 AND seq = $4`,
          [name, key.epoch, key.writer, key.seq]
        );

        return rows.length === 0 ? null : receiptOf(rows[0]);
      }),

    removeActorLease: (name, peer, expectedGeneration) =>
      inTx(async (tx): Promise<SyncActorLeaseRemoveResult> => {
        await lockRoom(tx, name);
        const existingRes = await tx.query(
          `SELECT generation FROM ${t('sync_actor_leases')} WHERE room = $1 AND peer = $2`,
          [name, peer]
        );
        const existingGen =
          existingRes.rows.length === 0
            ? null
            : toInt(existingRes.rows[0].generation, 'generation');

        if (
          expectedGeneration !== undefined &&
          existingGen !== expectedGeneration
        ) {
          return {
            actualGeneration: existingGen,
            ok: false,
            reason: 'generation',
          };
        }
        if (existingGen === null) {
          return { ok: true, removed: false };
        }
        await tx.query(
          `DELETE FROM ${t('sync_actor_leases')} WHERE room = $1 AND peer = $2`,
          [name, peer]
        );

        return { ok: true, removed: true };
      }),

    appendComplianceEntry: (name, input, options) =>
      inTx(async (tx): Promise<SyncComplianceAppendResult> => {
        await lockRoom(tx, name);
        const existingRes = await tx.query(
          `SELECT payload FROM ${t('sync_compliance_ledger')} WHERE room = $1 ORDER BY sequence ASC`,
          [name]
        );
        const existing = existingRes.rows.map(
          (row) =>
            JSON.parse(toStr(row.payload, 'payload')) as ComplianceLedgerEntry
        );
        const highWater = existing.reduce(
          (max, e) => Math.max(max, complianceEntryTimestamp(e)),
          0
        );
        const recordedAt = Math.max(highWater, complianceEntryTimestamp(input));

        if (input.kind !== 'erasure-certificate') {
          const holds = materializeHoldStates(existing);
          const checked = await validateHoldTransition(
            holds.get(input.holdId),
            input,
            {
              ...(options?.trustRoots
                ? { trustRoots: options.trustRoots }
                : {}),
            }
          );

          if (!checked.ok) {
            return Object.freeze({
              message: checked.reason,
              ok: false,
              reason: 'worm-violation' as const,
            });
          }
        }
        const sequence = existing.length + 1;

        await tx.query(
          `INSERT INTO ${t('sync_compliance_ledger')} (room, sequence, kind, recorded_at, payload)
           VALUES ($1, $2, $3, $4, $5)`,
          [name, sequence, input.kind, recordedAt, JSON.stringify(input)]
        );

        return Object.freeze({ entry: input, ok: true, sequence });
      }),

    listComplianceEntries: (name) =>
      inTx(async (tx): Promise<readonly ComplianceLedgerEntry[]> => {
        const res = await tx.query(
          `SELECT payload FROM ${t('sync_compliance_ledger')} WHERE room = $1 ORDER BY sequence ASC`,
          [name]
        );

        return Object.freeze(
          res.rows.map(
            (row) =>
              JSON.parse(toStr(row.payload, 'payload')) as ComplianceLedgerEntry
          )
        );
      }),

    reset: (name, create, expected) =>
      inTx(async (tx): Promise<SyncRoomUpdateResult> => {
        await lockRoom(tx, name);
        const current = await readRoom(tx, name, 'update');
        const complianceRes = await tx.query(
          `SELECT payload FROM ${t('sync_compliance_ledger')} WHERE room = $1 ORDER BY sequence ASC`,
          [name]
        );

        if (complianceRes.rows.length > 0) {
          const entries = complianceRes.rows.map(
            (row) =>
              JSON.parse(toStr(row.payload, 'payload')) as ComplianceLedgerEntry
          );
          const highWater = entries.reduce(
            (max, e) => Math.max(max, complianceEntryTimestamp(e)),
            0
          );
          const effectiveNow = Math.max(highWater, create.checkpoint.at);
          const holdCheck = evaluateActiveLegalHolds(
            materializeHoldStates(entries).values(),
            {
              docId: name,
              ...(current ? { epochId: current.epoch } : {}),
              room: name,
            },
            { highWaterAt: effectiveNow, now: effectiveNow }
          );

          if (holdCheck.held) {
            return Object.freeze({
              blockingHoldIds: holdCheck.blockingHoldIds,
              ok: false,
              reason: 'legal-hold' as const,
            });
          }
        }

        if (expected && !matchesExpected(current, expected)) {
          return { actual: current, ok: false };
        }
        if (current) {
          return { ok: true, room: await resetExistingRoom(tx, name, create) };
        }

        const fresh = await insertInitialRoom(tx, name, create);

        if (fresh) {
          await tx.query(
            `DELETE FROM ${t('sync_actor_leases')} WHERE room = $1`,
            [name]
          );

          return { ok: true, room: fresh };
        }

        const winner = await readRoom(tx, name, 'update');

        if (expected && !matchesExpected(winner, expected)) {
          return { actual: winner, ok: false };
        }
        if (!winner) {
          throw new Error(`Room ${name} reset failed unexpectedly.`);
        }

        return { ok: true, room: await resetExistingRoom(tx, name, create) };
      }),

    scopes: (name, scopeNames) =>
      inTx(async (tx): Promise<readonly ScopeRecord[]> => {
        if (scopeNames.length === 0) return [];
        const { rows } = await tx.query(
          `SELECT scope, writer, max_counter
           FROM ${t('sync_scopes')}
           WHERE room = $1 AND scope IN (${placeholders(2, scopeNames.length)})`,
          [name, ...scopeNames]
        );
        const byScope = new Map<string, ScopeRecord>();

        for (const row of rows) {
          const item = scopeOf(row);

          byScope.set(item.scope, item);
        }

        return scopeNames.flatMap((scope) => {
          const item = byScope.get(scope);

          return item ? [item] : [];
        });
      }),

    settle: async (name, settlement) => {
      const preparedOutbox = prepareOutboxIntents(settlement.outbox);

      return inTx(async (tx): Promise<SyncSettleResult> => {
        await lockRoom(tx, name);
        const current = await readRoom(tx, name, 'update');

        if (!current || current.epoch !== settlement.expected.epoch) {
          return { actual: current, ok: false, reason: 'conflict' };
        }

        if (settlement.turnIdempotencyKey) {
          const existingTurn = await readTurnReceiptTx(
            tx,
            name,
            current.epoch,
            settlement.turnIdempotencyKey.actor,
            settlement.turnIdempotencyKey.key
          );

          if (existingTurn) {
            return {
              ok: false,
              outbox: existingTurn.outbox,
              reason: 'duplicate',
              receipt: existingTurn.receipt,
              revision: existingTurn.revision,
            };
          }
        }

        if (settlement.expectedLease) {
          const leaseRes = await tx.query(
            `SELECT generation, expires_at
             FROM ${t('sync_actor_leases')}
             WHERE room = $1 AND peer = $2`,
            [name, settlement.expectedLease.peer]
          );
          const checkNow = settlement.expectedLease.now;
          const row = leaseRes.rows[0];
          const activeGen =
            row && toInt(row.expires_at, 'expires_at') > checkNow
              ? toInt(row.generation, 'generation')
              : null;

          if (activeGen !== settlement.expectedLease.generation) {
            return {
              actualGeneration: activeGen,
              ok: false,
              reason: 'lease',
            };
          }
        }

        if (!matchesExpected(current, settlement.expected)) {
          return { actual: current, ok: false, reason: 'conflict' };
        }
        if (
          settlement.reservationCheck &&
          settlement.reservationCheck.blocks.length > 0
        ) {
          const reservedRes = await tx.query(
            `SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation
             FROM ${t('sync_actor_leases')}
             WHERE room = $1 AND expires_at > $2 AND reservation IS NOT NULL`,
            [name, settlement.reservationCheck.now]
          );

          if (
            hasConflictingReservationForBlocks(reservedRes.rows.map(leaseOf), {
              blocks: settlement.reservationCheck.blocks,
              epoch: settlement.expected.epoch,
              ...(settlement.reservationCheck.excludePeer === undefined
                ? {}
                : { excludePeer: settlement.reservationCheck.excludePeer }),
              now: settlement.reservationCheck.now,
            })
          ) {
            return { ok: false, reason: 'reservation' };
          }
        }
        if (settlement.entry && settlement.entry.version !== current.head + 1) {
          return { actual: current, ok: false, reason: 'conflict' };
        }

        if (settlement.mark) {
          const existingMark = await tx.query(
            `SELECT actor FROM ${t('sync_marks')} WHERE room = $1 AND writer = $2`,
            [name, settlement.mark.writer]
          );

          if (
            existingMark.rows.length > 0 &&
            toStr(existingMark.rows[0].actor, 'actor') !== settlement.mark.actor
          ) {
            return { actual: current, ok: false, reason: 'conflict' };
          }
        }

        const { receipt } = settlement;
        const existingReceipt = await tx.query(
          `SELECT seq FROM ${t('sync_receipts')}
           WHERE room = $1 AND epoch = $2 AND writer = $3 AND seq = $4`,
          [name, receipt.key.epoch, receipt.key.writer, receipt.key.seq]
        );

        if (existingReceipt.rows.length > 0) {
          return { actual: current, ok: false, reason: 'conflict' };
        }

        // Pre-check outbox dedup and unacked capacity before any write.
        const toInsert: Array<(typeof preparedOutbox)[number]> = [];

        for (const item of preparedOutbox) {
          const existingKey = await tx.query(
            `SELECT seq FROM ${t('sync_outbox_keys')}
             WHERE room = $1 AND epoch = $2 AND idempotency_key = $3`,
            [name, item.intent.epoch, item.intent.idempotencyKey]
          );

          if (existingKey.rows.length === 0) {
            toInsert.push(item);
          }
        }

        if (toInsert.length > 0) {
          let settleNow = settlement.entry?.at ?? 0;

          for (const item of toInsert) {
            if (item.intent.at > settleNow) settleNow = item.intent.at;
          }
          if (settleNow > 0) {
            await quarantineExpiredOutbox(tx, name, settleNow);
          }

          const totalsRes = await tx.query(
            `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes
             FROM ${t('sync_outbox')}
             WHERE room = $1 AND acked_at IS NULL AND dead_lettered_at IS NULL`,
            [name]
          );
          const unackedCount = toInt(totalsRes.rows[0]?.count ?? 0, 'count');
          const unackedBytes = toInt(
            totalsRes.rows[0]?.total_bytes ?? 0,
            'total_bytes'
          );
          let addedBytes = 0;

          for (const item of toInsert) addedBytes += item.bytes;

          if (
            unackedCount + toInsert.length > maxOutboxRows ||
            unackedBytes + addedBytes > maxOutboxBytes
          ) {
            return { ok: false, reason: 'outbox-limit' };
          }
        }

        if (settlement.mark) {
          await tx.query(
            `INSERT INTO ${t('sync_marks')} (room, writer, actor)
             VALUES ($1, $2, $3)
             ON CONFLICT (room, writer) DO NOTHING`,
            [name, settlement.mark.writer, settlement.mark.actor]
          );
        }

        await tx.query(
          `INSERT INTO ${t('sync_receipts')}
             (room, epoch, writer, seq, digest, status, version, published)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            name,
            receipt.key.epoch,
            receipt.key.writer,
            receipt.key.seq,
            receipt.digest,
            receipt.status,
            receipt.version,
            receipt.published === undefined
              ? null
              : JSON.stringify(receipt.published),
          ]
        );

        if (settlement.entry) {
          const { entry } = settlement;

          await tx.query(
            `INSERT INTO ${t('sync_entries')}
               (room, version, at, writer, seq, bytes, change, principal, entry_meta, origin, hop_depth)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              name,
              entry.version,
              entry.at,
              entry.writer,
              entry.seq,
              entry.bytes,
              JSON.stringify(entry.change),
              entry.principal ?? null,
              entry.entryMeta === undefined
                ? null
                : JSON.stringify(entry.entryMeta),
              entry.origin ?? null,
              entry.hopDepth ?? null,
            ]
          );
        }

        if (settlement.owners && settlement.owners.length > 0) {
          await bindOwners(tx, name, settlement.owners);
        }
        if (settlement.scopes && settlement.scopes.length > 0) {
          await bindScopes(tx, name, settlement.scopes);
        }
        await applyDeletedIds(
          tx,
          name,
          settlement.deletedIds,
          settlement.restoredIds
        );

        let nextFloor = current.floor;

        let compactionSkipped: 'legal-hold' | undefined;

        if (settlement.checkpoint) {
          const checkpointVersion = settlement.entry?.version ?? current.head;
          const checkpointAt = settlement.entry?.at ?? Date.now();

          await tx.query(
            `INSERT INTO ${t('sync_checkpoints')} (room, version, at, document)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (room, version) DO UPDATE SET
               at = EXCLUDED.at,
               document = EXCLUDED.document`,
            [
              name,
              checkpointVersion,
              checkpointAt,
              JSON.stringify(settlement.checkpoint.document),
            ]
          );

          if (settlement.checkpoint.compactThrough !== undefined) {
            const complianceRes = await tx.query(
              `SELECT payload FROM ${t('sync_compliance_ledger')} WHERE room = $1 ORDER BY sequence ASC`,
              [name]
            );
            let held = false;

            if (complianceRes.rows.length > 0) {
              const entries = complianceRes.rows.map(
                (row) =>
                  JSON.parse(
                    toStr(row.payload, 'payload')
                  ) as ComplianceLedgerEntry
              );
              const highWater = entries.reduce(
                (max, e) => Math.max(max, complianceEntryTimestamp(e)),
                0
              );
              const effectiveNow = Math.max(highWater, checkpointAt);

              ({ held } = evaluateActiveLegalHolds(
                materializeHoldStates(entries).values(),
                { docId: name, epochId: current.epoch, room: name },
                { highWaterAt: effectiveNow, now: effectiveNow }
              ));
            }
            if (held) {
              compactionSkipped = 'legal-hold';
            } else {
              const floorRes = await tx.query(
                `SELECT MAX(version) AS floor
                 FROM ${t('sync_checkpoints')}
                 WHERE room = $1 AND version <= $2`,
                [name, settlement.checkpoint.compactThrough]
              );
              const rawFloor = floorRes.rows[0]?.floor;
              const candidate =
                rawFloor === null || rawFloor === undefined
                  ? current.floor
                  : toInt(rawFloor, 'floor');

              if (candidate > current.floor) {
                nextFloor = candidate;
                await tx.query(
                  `DELETE FROM ${t('sync_entries')}
                   WHERE room = $1 AND version <= $2`,
                  [name, nextFloor]
                );
                await tx.query(
                  `DELETE FROM ${t('sync_checkpoints')}
                   WHERE room = $1 AND version < $2`,
                  [name, nextFloor]
                );
                await tx.query(
                  `DELETE FROM ${t('sync_deleted_ids')}
                   WHERE room = $1 AND version <= $2`,
                  [name, nextFloor]
                );
                await tx.query(
                  `UPDATE ${t('sync_receipts')}
                   SET published = NULL
                   WHERE room = $1 AND epoch = $2 AND version <= $3 AND published IS NOT NULL`,
                  [name, current.epoch, nextFloor]
                );
                if (current.schemaBoundaries?.length) {
                  const retained = current.schemaBoundaries.filter(
                    (b) => b.version >= nextFloor
                  );

                  await tx.query(
                    `UPDATE ${t('sync_rooms')}
                     SET schema_boundaries = $2
                     WHERE room = $1`,
                    [
                      name,
                      retained.length > 0 ? JSON.stringify(retained) : null,
                    ]
                  );
                }
              }
            }
          }
        }

        const revRes = await tx.query(
          `UPDATE ${t('sync_rooms')}
           SET floor = $2, revision = revision + 1
           WHERE room = $1
           RETURNING revision`,
          [name, nextFloor]
        );
        const nextRevision = toInt(revRes.rows[0]?.revision, 'revision');

        const committedOutbox: OutboxIntent[] = [];
        const insertedSeqs: number[] = [];

        for (const item of toInsert) {
          const seq = await nextOutboxSeq(tx, name);

          await tx.query(
            `INSERT INTO ${t('sync_outbox')}
               (room, seq, epoch, version, revision, at, topic, idempotency_key, origin, hop_depth, actor, principal, trigger_id, tx_id, payload, bytes, attempts, max_attempts, dead_letter_generation, replayed_count)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 0, $17, 0, 0)`,
            [
              name,
              seq,
              item.intent.epoch,
              item.intent.version,
              nextRevision,
              item.intent.at,
              item.intent.topic,
              item.intent.idempotencyKey,
              item.intent.origin,
              item.intent.hopDepth,
              item.intent.actor,
              item.intent.principal,
              item.intent.trigger ?? null,
              item.intent.txId ?? null,
              item.json,
              item.bytes,
              item.maxAttempts,
            ]
          );
          await tx.query(
            `INSERT INTO ${t('sync_outbox_keys')} (room, epoch, idempotency_key, seq)
             VALUES ($1, $2, $3, $4)`,
            [name, item.intent.epoch, item.intent.idempotencyKey, seq]
          );
          insertedSeqs.push(seq);
          committedOutbox.push({
            ackedAt: null,
            actor: item.intent.actor,
            at: item.intent.at,
            attemptCount: 0,
            claimExpiresAt: null,
            deadLetteredAt: null,
            deadLetterGeneration: 0,
            epoch: item.intent.epoch,
            hopDepth: item.intent.hopDepth,
            idempotencyKey: item.intent.idempotencyKey,
            lastError: null,
            maxAttempts: item.maxAttempts,
            nextAttemptAt: null,
            origin: item.intent.origin,
            payload: cloneValue(item.payload),
            principal: item.intent.principal,
            replayedCount: 0,
            revision: nextRevision,
            room: name,
            seq,
            topic: item.intent.topic,
            ...(item.intent.trigger === undefined
              ? {}
              : { trigger: item.intent.trigger }),
            ...(item.intent.txId === undefined
              ? {}
              : { txId: item.intent.txId }),
            version: item.intent.version,
          });
        }

        if (toInsert.length > 0) {
          await pruneAckedOutbox(tx, name);
        }

        if (settlement.turnIdempotencyKey) {
          await tx.query(
            `INSERT INTO ${t('sync_turn_receipts')}
               (room, epoch, actor, idempotency_key, writer, seq, revision, outbox_seqs)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              name,
              current.epoch,
              settlement.turnIdempotencyKey.actor,
              settlement.turnIdempotencyKey.key,
              receipt.key.writer,
              receipt.key.seq,
              nextRevision,
              JSON.stringify(insertedSeqs),
            ]
          );
        }

        if (
          settlement.remappedReservations &&
          settlement.remappedReservations.length > 0
        ) {
          for (const remap of settlement.remappedReservations) {
            const encoded =
              remap.reservation === null
                ? null
                : JSON.stringify(
                    readLeaseReservation(remap.reservation) ?? null
                  );

            await tx.query(
              `UPDATE ${t('sync_actor_leases')}
               SET reservation = $3
               WHERE room = $1 AND peer = $2 AND generation = $4`,
              [
                name,
                remap.peer,
                encoded === 'null' ? null : encoded,
                remap.generation,
              ]
            );
          }
        }

        return {
          ...(compactionSkipped !== undefined ? { compactionSkipped } : {}),
          floor: nextFloor,
          ok: true,
          outbox: committedOutbox,
          revision: nextRevision,
        };
      });
    },

    turnReceipt: (name, epoch, actor, idempotencyKey) =>
      inTx((tx) => readTurnReceiptTx(tx, name, epoch, actor, idempotencyKey)),

    updateSchema: (name, update: SyncSchemaUpdate) =>
      inTx(async (tx): Promise<SyncRoomUpdateResult> => {
        await lockRoom(tx, name);
        const current = await readRoom(tx, name, 'update');

        if (
          !matchesExpected(current, update.expected) ||
          current.schema !== update.expectedSchema
        ) {
          return { actual: current, ok: false };
        }

        const nextBoundaries = current.schemaBoundaries
          ? [...current.schemaBoundaries]
          : [];

        if (update.boundary) {
          if (
            update.boundary.version !== current.head ||
            update.boundary.checkpoint.version !== current.head ||
            (update.rules === current.rules &&
              update.boundary.fromSchema !== update.expectedSchema)
          ) {
            return { actual: current, ok: false };
          }
          await tx.query(
            `INSERT INTO ${t('sync_checkpoints')} (room, version, at, document)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (room, version) DO UPDATE SET
               at = EXCLUDED.at,
               document = EXCLUDED.document`,
            [
              name,
              update.boundary.checkpoint.version,
              update.boundary.checkpoint.at,
              JSON.stringify(update.boundary.checkpoint.document),
            ]
          );
          if (update.boundary.owners) {
            await bindOwners(tx, name, update.boundary.owners);
          }
          if (update.boundary.scopes) {
            await bindScopes(tx, name, update.boundary.scopes);
          }
          if (update.boundary.version >= current.floor) {
            nextBoundaries.push({
              fromSchema: update.boundary.fromSchema,
              toSchema: update.schema,
              version: update.boundary.version,
            });
          }
        }

        const res = await tx.query(
          `UPDATE ${t('sync_rooms')}
           SET schema = $2,
               schema_identity = $3,
               schema_boundaries = $4,
               rules = $5,
               upgrade_version = GREATEST(upgrade_version, $6),
               revision = revision + 1
           WHERE room = $1
           RETURNING epoch, floor, revision, rules, schema, schema_identity, schema_boundaries, upgrade_version`,
          [
            name,
            update.schema,
            JSON.stringify(update.schemaIdentity),
            nextBoundaries.length > 0 ? JSON.stringify(nextBoundaries) : null,
            update.rules,
            update.upgradeVersion,
          ]
        );

        return { ok: true, room: roomFromRow(res.rows[0], current.head) };
      }),
  };
};
