import type { EditorSchemaIdentity } from '../../interfaces/schema';
import { randomUuid } from '../../internal/random-uuid';
import {
  type ChangeOwner,
  type Checkpoint,
  type CheckpointMeta,
  DELETED_IDS_MAX_BYTES,
  DELETED_IDS_MAX_ROWS,
  type DeletedIdRecord,
  deletedIdRecordBytes,
  type ScopeRecord,
  type StoredEntry,
  type StoredReceipt,
  type StoredRoom,
  type StoredSnapshot,
  type SyncRoomUpdateResult,
  type SyncSchemaUpdate,
  type SyncSettleResult,
  type SyncStorage,
  type SyncStorageExpected,
  type SyncStorageInit,
  type SyncStorageLimits,
  type WriterMark,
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
  rules INTEGER NOT NULL DEFAULT 0,
  upgrade_version INTEGER NOT NULL DEFAULT 0,
  revision BIGINT NOT NULL DEFAULT 0
)`,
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
  PRIMARY KEY (room, version)
)`,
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
    `CREATE INDEX IF NOT EXISTS sync_deleted_ids_room_version_id ON ${t('sync_deleted_ids')} (room, version ASC, id COLLATE "C" ASC)`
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

const roomFromRow = (row: PostgresRow, head: number): StoredRoom => ({
  epoch: toStr(row.epoch, 'epoch'),
  floor: toInt(row.floor, 'floor'),
  head,
  revision: toInt(row.revision, 'revision'),
  rules: toInt(row.rules, 'rules'),
  schema: toStr(row.schema, 'schema'),
  schemaIdentity:
    row.schema_identity === null || row.schema_identity === undefined
      ? null
      : parseJson<EditorSchemaIdentity>(row.schema_identity, 'schema_identity'),
  upgradeVersion: toInt(row.upgrade_version, 'upgrade_version'),
});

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
 * `SELECT ... FOR UPDATE` monotonic-revision CAS fencing, immutable writer
 * marks and receipts, atomic `readSnapshot`, and advisory-locked auto-migration.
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

  const readRoom = async (
    tx: PostgresClient,
    name: string,
    lock: 'share' | 'update' = 'share'
  ): Promise<StoredRoom | null> => {
    const { rows } = await tx.query(
      `SELECT epoch, floor, revision, rules, schema, schema_identity, upgrade_version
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
         (room, epoch, schema, floor, schema_identity, rules, upgrade_version, revision)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0)
       ON CONFLICT (room) DO NOTHING
       RETURNING epoch, floor, revision, rules, schema, schema_identity, upgrade_version`,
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
    ]) {
      await tx.query(`DELETE FROM ${t(table)} WHERE room = $1`, [name]);
    }

    const epoch = randomUuid();
    const identityJson = JSON.stringify(create.schemaIdentity);
    const updated = await tx.query(
      `UPDATE ${t('sync_rooms')}
       SET epoch = $2,
           schema = $3,
           floor = $4,
           schema_identity = $5,
           rules = $6,
           upgrade_version = $7,
           revision = 0
       WHERE room = $1
       RETURNING epoch, floor, revision, rules, schema, schema_identity, upgrade_version`,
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
                `SELECT version, at, writer, seq, change, principal, entry_meta
                 FROM ${t('sync_entries')}
                 WHERE room = $1 AND version > $2
                 ORDER BY version ASC`,
                [name, version]
              )
            : await tx.query(
                `SELECT version, at, writer, seq, change, principal, entry_meta
                 FROM ${t('sync_entries')}
                 WHERE room = $1 AND version > $2 AND version <= $3
                 ORDER BY version ASC`,
                [name, version, throughVersion]
              );

        return rows.map(entryOf);
      }),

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
          `SELECT version, at, writer, seq, bytes, change, principal, entry_meta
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

    reset: (name, create, expected) =>
      inTx(async (tx): Promise<SyncRoomUpdateResult> => {
        const current = await readRoom(tx, name, 'update');

        if (expected && !matchesExpected(current, expected)) {
          return { actual: current, ok: false };
        }
        if (current) {
          return { ok: true, room: await resetExistingRoom(tx, name, create) };
        }

        const fresh = await insertInitialRoom(tx, name, create);

        if (fresh) {
          return { ok: true, room: fresh };
        }

        // Concurrent cold room creation beat our insert; lock and re-check CAS or reset in place.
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

    settle: (name, settlement) =>
      inTx(async (tx): Promise<SyncSettleResult> => {
        const current = await readRoom(tx, name, 'update');

        if (!matchesExpected(current, settlement.expected)) {
          return { actual: current, ok: false };
        }
        if (settlement.entry && settlement.entry.version !== current.head + 1) {
          return { actual: current, ok: false };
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
            return { actual: current, ok: false };
          }
        }

        const { receipt } = settlement;
        const existingReceipt = await tx.query(
          `SELECT seq FROM ${t('sync_receipts')}
           WHERE room = $1 AND epoch = $2 AND writer = $3 AND seq = $4`,
          [name, receipt.key.epoch, receipt.key.writer, receipt.key.seq]
        );

        if (existingReceipt.rows.length > 0) {
          return { actual: current, ok: false };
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
               (room, version, at, writer, seq, bytes, change, principal, entry_meta)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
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

        return { floor: nextFloor, ok: true, revision: nextRevision };
      }),

    updateSchema: (name, update: SyncSchemaUpdate) =>
      inTx(async (tx): Promise<SyncRoomUpdateResult> => {
        const current = await readRoom(tx, name, 'update');

        if (
          !matchesExpected(current, update.expected) ||
          current.schema !== update.expectedSchema
        ) {
          return { actual: current, ok: false };
        }

        const res = await tx.query(
          `UPDATE ${t('sync_rooms')}
           SET schema = $2,
               schema_identity = $3,
               rules = $4,
               upgrade_version = GREATEST(upgrade_version, $5),
               revision = revision + 1
           WHERE room = $1
           RETURNING epoch, floor, revision, rules, schema, schema_identity, upgrade_version`,
          [
            name,
            update.schema,
            JSON.stringify(update.schemaIdentity),
            update.rules,
            update.upgradeVersion,
          ]
        );

        return { ok: true, room: roomFromRow(res.rows[0], current.head) };
      }),
  };
};
