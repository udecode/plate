import { randomUuid } from '../../internal/random-uuid';
import {
  bindOwnersStep,
  bindScopesStep,
  createSqlSyncStorage,
  readRoomStep,
} from '../server/sql-storage';
import {
  decodeComplianceRows,
  entryOf,
  parseJson,
  receiptOf,
  resolveStorageLimits,
  roomFromRow,
  runAsync,
  type SqlDialect,
  type SyncSqlTable,
  toInt,
  validateComplianceAppendEntry,
} from '../server/sql-storage-codecs';
import {
  type Checkpoint,
  complianceEntryTimestamp,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  type StoredRoom,
  type SyncComplianceAppendResult,
  type SyncStorage,
  type SyncStorageInit,
  type SyncStorageLimits,
} from '../server/storage';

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

const PG_TABLE_NAMES: Readonly<Record<SyncSqlTable, string>> = {
  actor_leases: 'sync_actor_leases',
  checkpoints: 'sync_checkpoints',
  compliance_ledger: 'sync_compliance_ledger',
  deleted_ids: 'sync_deleted_ids',
  entries: 'sync_entries',
  marks: 'sync_marks',
  outbox: 'sync_outbox',
  outbox_keys: 'sync_outbox_keys',
  owners: 'sync_owners',
  projection_cursors: 'sync_projection_cursors',
  receipts: 'sync_receipts',
  room: 'sync_rooms',
  scopes: 'sync_scopes',
  turn_receipts: 'sync_turn_receipts',
};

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
  wire_contract TEXT,
  rules INTEGER NOT NULL DEFAULT 0,
  upgrade_version INTEGER NOT NULL DEFAULT 0,
  revision BIGINT NOT NULL DEFAULT 0
)`,
    `ALTER TABLE ${t('sync_rooms')} ADD COLUMN IF NOT EXISTS schema_identity TEXT`,
    `ALTER TABLE ${t('sync_rooms')} ADD COLUMN IF NOT EXISTS schema_boundaries TEXT`,
    `ALTER TABLE ${t('sync_rooms')} ADD COLUMN IF NOT EXISTS wire_contract TEXT`,
    `ALTER TABLE ${t('sync_rooms')} ADD COLUMN IF NOT EXISTS rules INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE ${t('sync_rooms')} ADD COLUMN IF NOT EXISTS upgrade_version INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE ${t('sync_rooms')} ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 0`,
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
  split_right_bias_at TEXT,
  PRIMARY KEY (room, version)
)`,
    `ALTER TABLE ${t('sync_entries')} ADD COLUMN IF NOT EXISTS principal TEXT`,
    `ALTER TABLE ${t('sync_entries')} ADD COLUMN IF NOT EXISTS entry_meta TEXT`,
    `ALTER TABLE ${t('sync_entries')} ADD COLUMN IF NOT EXISTS origin TEXT`,
    `ALTER TABLE ${t('sync_entries')} ADD COLUMN IF NOT EXISTS hop_depth INTEGER`,
    `ALTER TABLE ${t('sync_entries')} ADD COLUMN IF NOT EXISTS split_right_bias_at TEXT`,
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
  tx_id TEXT,
  PRIMARY KEY (room, epoch, writer, seq)
)`,
    `ALTER TABLE ${t('sync_receipts')} ADD COLUMN IF NOT EXISTS tx_id TEXT`,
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
  ttl_ms BIGINT NOT NULL,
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
  const t = (name: string) => qualified(validSchema, name);
  const ddl = schemaStatements(validSchema);
  const migrateLockKey = `editor_sync_schema:${validSchema}`;

  let migrated = !autoMigrate;
  let migrating: Promise<void> | null = null;

  const ensureMigrated = async (): Promise<void> => {
    if (migrated) return;
    if (!migrating) {
      migrating = transaction(async (tx) => {
        await tx.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [migrateLockKey]
        );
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
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `editor_sync_room:${validSchema}:${name}`,
    ]);
  };

  const makeDialect = (tx: PostgresClient): SqlDialect => {
    const writeCheckpoint = async (
      name: string,
      { at, document, version }: Checkpoint
    ) => {
      await tx.query(
        `INSERT INTO ${t('sync_checkpoints')} (room, version, at, document)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (room, version) DO UPDATE SET at = EXCLUDED.at, document = EXCLUDED.document`,
        [name, version, at, JSON.stringify(document)]
      );
    };

    const insertInitialChildren = async (
      name: string,
      create: SyncStorageInit
    ) => {
      await writeCheckpoint(name, create.checkpoint);
      await runAsync(bindOwnersStep(dialect, name, create.owners()));
      await runAsync(bindScopesStep(dialect, name, create.scopes?.() ?? []));
    };

    const resetExistingRoom = async (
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

      const updated = await tx.query(
        `UPDATE ${t('sync_rooms')}
         SET epoch = $2, schema = $3, floor = $4, schema_identity = $5, schema_boundaries = NULL, wire_contract = $8, rules = $6, upgrade_version = $7, revision = 0
         WHERE room = $1
         RETURNING epoch, schema, floor, schema_identity, schema_boundaries, wire_contract, rules, upgrade_version, revision`,
        [
          name,
          randomUuid(),
          create.schema,
          create.checkpoint.version,
          JSON.stringify(create.schemaIdentity),
          create.rules,
          create.checkpoint.version,
          create.wireContract ? JSON.stringify(create.wireContract) : null,
        ]
      );

      await insertInitialChildren(name, create);

      return roomFromRow(updated.rows[0], create.checkpoint.version);
    };

    const insertInitialRoom = async (
      name: string,
      create: SyncStorageInit
    ): Promise<StoredRoom> => {
      const inserted = await tx.query(
        `INSERT INTO ${t('sync_rooms')} (room, epoch, schema, floor, schema_identity, wire_contract, rules, upgrade_version, revision)
         VALUES ($1, $2, $3, $4, $5, $8, $6, $7, 0)
         ON CONFLICT (room) DO NOTHING
         RETURNING epoch, schema, floor, schema_identity, schema_boundaries, wire_contract, rules, upgrade_version, revision`,
        [
          name,
          randomUuid(),
          create.schema,
          create.checkpoint.version,
          JSON.stringify(create.schemaIdentity),
          create.rules,
          create.checkpoint.version,
          create.wireContract ? JSON.stringify(create.wireContract) : null,
        ]
      );

      if (inserted.rows.length === 0) {
        const winner = await runAsync(readRoomStep(dialect, name));

        if (!winner) {
          throw new Error(`Room ${name} vanished during concurrent load.`);
        }

        return winner;
      }

      await insertInitialChildren(name, create);

      return roomFromRow(inserted.rows[0], create.checkpoint.version);
    };

    const dialect: SqlDialect = {
      byteCollation: ' COLLATE "C"',
      exec: async (sql, params) => {
        await tx.query(sql, params);
      },
      greatest: (a, b) => `GREATEST(${a}, ${b})`,
      initRoomRow: insertInitialRoom,
      insertEntry: async (name, entry) => {
        await tx.query(
          `INSERT INTO ${t('sync_entries')} (room, version, at, writer, seq, bytes, change, principal, entry_meta, origin, hop_depth, split_right_bias_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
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
            entry.splitRightBiasAt === undefined
              ? null
              : JSON.stringify(entry.splitRightBiasAt),
          ]
        );
      },
      insertReceipt: async (name, receipt) => {
        await tx.query(
          `INSERT INTO ${t('sync_receipts')} (room, epoch, writer, seq, digest, status, version, published, tx_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            name,
            receipt.key.epoch,
            receipt.key.writer,
            receipt.key.seq,
            receipt.digest,
            receipt.status,
            receipt.version,
            receipt.published ? JSON.stringify(receipt.published) : null,
            receipt.txId ?? null,
          ]
        );
      },
      maxInBatch: 500,
      multiRoom: true,
      nextCounter: async (name, kind) => {
        const initOutbox = kind === 'outbox_seq' ? 1 : 0;
        const initLease = kind === 'lease_generation' ? 1 : 0;
        const res = await tx.query(
          `INSERT INTO ${t('sync_room_counters')} (room, outbox_seq, lease_generation)
           VALUES ($1, ${initOutbox}, ${initLease})
           ON CONFLICT (room)
           DO UPDATE SET ${kind} = ${t('sync_room_counters')}.${kind} + 1
           RETURNING ${kind}`,
          [name]
        );

        return toInt(res.rows[0]?.[kind], kind);
      },
      param: (index) => `$${index}`,
      query: async (sql, params) => {
        const res = await tx.query(sql, params);

        return res.rows;
      },
      readCheckpoint: async (name, version) => {
        const res = await tx.query(
          `SELECT version, at, document FROM ${t('sync_checkpoints')} WHERE room = $1 AND version <= $2 ORDER BY version DESC LIMIT 1`,
          [name, version]
        );
        const row = res.rows[0];

        return row
          ? {
              at: toInt(row.at, 'at'),
              document: parseJson(row.document, 'document'),
              version: toInt(row.version, 'version'),
            }
          : null;
      },
      readEntryRow: entryOf,
      readReceiptRow: receiptOf,
      resetRoomRow: (name, create, existing) =>
        existing
          ? resetExistingRoom(name, create)
          : insertInitialRoom(name, create),
      rowLock: (lock) =>
        lock === 'update'
          ? ' FOR UPDATE'
          : lock === 'share'
            ? ' FOR SHARE'
            : '',
      table: (name) => t(PG_TABLE_NAMES[name]),
      writeCheckpoint,
    };

    return dialect;
  };

  return createSqlSyncStorage({
    appendComplianceEntry: (name, input, options) =>
      inTx(async (tx): Promise<SyncComplianceAppendResult> => {
        await lockRoom(tx, name);
        const res = await tx.query(
          `SELECT payload, recorded_at FROM ${t('sync_compliance_ledger')} WHERE room = $1 ORDER BY sequence ASC`,
          [name]
        );
        const existing = decodeComplianceRows(res.rows);
        const rejected = await validateComplianceAppendEntry(
          existing.entries,
          input,
          options
        );

        if (rejected) return rejected;

        const recordedAt = Math.max(
          existing.persistedHighWater,
          complianceEntryTimestamp(input)
        );
        const sequence = existing.entries.length + 1;

        await tx.query(
          `INSERT INTO ${t('sync_compliance_ledger')} (room, sequence, kind, recorded_at, payload) VALUES ($1, $2, $3, $4, $5)`,
          [name, sequence, input.kind, recordedAt, JSON.stringify(input)]
        );

        return Object.freeze({ entry: input, ok: true, sequence });
      }),
    limits: resolveStorageLimits(limits),
    runRead: (_name, step) => inTx((tx) => runAsync(step(makeDialect(tx)))),
    runWrite: (name, step, options) =>
      inTx(async (tx) => {
        if (options?.lockRoom) {
          await lockRoom(tx, name);
        }

        return runAsync(step(makeDialect(tx)));
      }),
  });
};
