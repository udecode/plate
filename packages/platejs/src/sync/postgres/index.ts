import {
  cloneValue,
  type DocumentValue,
  type SchemaIdentity,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { canonicalAuditChange } from '../server/audit';
import { SyncServerRoom } from '../server/runtime';
import type {
  StoredEntry,
  StoredRoom,
  SyncCheckpointRecord,
  SyncRoomUpdateResult,
  SyncStorage,
} from '../server/server-types';
import type { WireEnvelopeV4 } from '../wire';

const SAFE_SQL_IDENT_RE =
  /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)?$/;

/** Minimal Postgres SQL query and optional transaction executor contract. */
export interface PostgresQueryExecutor {
  readonly query: (
    sql: string,
    params?: readonly unknown[]
  ) => Promise<{ readonly rows: ReadonlyArray<Record<string, unknown>> }>;
  readonly withTransaction?: <T>(
    fn: (tx: PostgresQueryExecutor) => Promise<T>
  ) => Promise<T>;
}

/** Persisted document snapshot paired with its authoritative sync revision. */
export interface PostgresSnapshotRecord {
  readonly revision: number;
  readonly value: DocumentValue;
}

type PersistedSnapshotEnvelope = Readonly<{
  __plateSyncRoom: 1;
  at: number;
  document: DocumentValue;
  epoch: string;
  schema: string;
  schemaIdentity: SchemaIdentity | null;
}>;

const DEFAULT_DEDUP_LOOKBACK = 1000;

function isPersistedSnapshotEnvelope(
  value: unknown
): value is PersistedSnapshotEnvelope {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { __plateSyncRoom?: unknown }).__plateSyncRoom === 1 &&
    typeof (value as { document?: unknown }).document === 'object' &&
    (value as { document?: unknown }).document !== null
  );
}

function encodeRoomSnapshot(
  stored: Readonly<{
    at?: number;
    document: DocumentValue;
    epoch?: string;
    schema?: string;
    schemaIdentity?: SchemaIdentity | null;
  }>
): PersistedSnapshotEnvelope {
  return {
    __plateSyncRoom: 1,
    at: typeof stored.at === 'number' ? stored.at : Date.now(),
    document: cloneDocument(stored.document),
    epoch: typeof stored.epoch === 'string' ? stored.epoch : 'epoch-1',
    schema: typeof stored.schema === 'string' ? stored.schema : 'vnext',
    schemaIdentity:
      stored.schemaIdentity !== undefined
        ? cloneValue(stored.schemaIdentity)
        : null,
  };
}

function makeDefaultRoom(room: string, create?: any): StoredRoom {
  const raw = create && typeof create === 'object' ? create : undefined;
  const revision = typeof raw?.revision === 'number' ? raw.revision : 0;
  return {
    at: Date.now(),
    document: cloneDocument(raw?.document ?? { children: [] }),
    epoch: typeof raw?.epoch === 'string' ? raw.epoch : 'epoch-1',
    log: Array.isArray(raw?.log) ? cloneValue(raw.log) : [],
    revision,
    room,
    schema: typeof raw?.schema === 'string' ? raw.schema : 'vnext',
    schemaIdentity:
      raw?.schemaIdentity !== undefined ? cloneValue(raw.schemaIdentity) : null,
    version: typeof raw?.version === 'number' ? raw.version : revision,
  };
}

/**
 * DOM-free & React-free Postgres step-log and snapshot `SyncStorage` adapter.
 * Enforces monotonic snapshot upserts and transactional snapshot + WAL tail recovery.
 */
export class PostgresSyncLogStore implements SyncStorage {
  private readonly db: PostgresQueryExecutor;
  private readonly dedupLookback: number;
  private readonly snapshotTable: string;
  private readonly table: string;

  constructor(
    db: PostgresQueryExecutor,
    table = 'editor_sync_envelopes',
    snapshotTable = 'editor_sync_snapshots',
    dedupLookback = DEFAULT_DEDUP_LOOKBACK
  ) {
    if (!SAFE_SQL_IDENT_RE.test(table)) {
      throw new Error(`Invalid Postgres table identifier "${table}"`);
    }
    if (!SAFE_SQL_IDENT_RE.test(snapshotTable)) {
      throw new Error(
        `Invalid Postgres snapshot table identifier "${snapshotTable}"`
      );
    }
    this.db = db;
    this.table = table;
    this.snapshotTable = snapshotTable;
    this.dedupLookback = Math.max(0, Math.floor(dedupLookback));
  }

  private async runInTransaction<T>(
    fn: (exec: PostgresQueryExecutor) => Promise<T>
  ): Promise<T> {
    if (typeof this.db.withTransaction === 'function') {
      return this.db.withTransaction(fn);
    }

    let inTx = false;
    try {
      await this.db.query('BEGIN');
      inTx = true;
    } catch {
      inTx = false;
    }

    try {
      const result = await fn(this.db);
      if (inTx) {
        await this.db.query('COMMIT');
        inTx = false;
      }
      return result;
    } catch (error) {
      if (inTx) {
        try {
          await this.db.query('ROLLBACK');
        } catch {
          // Ignore rollback failure on already-aborted connection
        }
      }
      throw error;
    }
  }

  private async readSnapshotRow(
    exec: PostgresQueryExecutor,
    roomId: string
  ): Promise<Readonly<{
    at: number;
    document: DocumentValue;
    epoch: string;
    revision: number;
    schema: string;
    schemaIdentity: SchemaIdentity | null;
  }> | null> {
    const res = await exec.query(
      `SELECT revision, snapshot FROM ${this.snapshotTable} WHERE room_id = $1`,
      [roomId]
    );
    const row = res.rows[0];
    if (!row) return null;
    const rev = Number(row.revision);
    if (!Number.isSafeInteger(rev) || rev < 0) {
      throw new Error(
        `Invalid persisted snapshot revision "${String(row.revision)}"`
      );
    }
    const parsed =
      typeof row.snapshot === 'string'
        ? (JSON.parse(row.snapshot) as unknown)
        : row.snapshot;
    if (isPersistedSnapshotEnvelope(parsed)) {
      return {
        at: parsed.at,
        document: cloneDocument(parsed.document),
        epoch: parsed.epoch,
        revision: rev,
        schema: parsed.schema,
        schemaIdentity: parsed.schemaIdentity
          ? cloneValue(parsed.schemaIdentity)
          : null,
      };
    }
    return {
      at: 0,
      document: cloneDocument(parsed as DocumentValue),
      epoch: 'epoch-1',
      revision: rev,
      schema: 'vnext',
      schemaIdentity: null,
    };
  }

  private async loadSnapshotWith(
    exec: PostgresQueryExecutor,
    roomId: string
  ): Promise<PostgresSnapshotRecord | null> {
    const row = await this.readSnapshotRow(exec, roomId);
    if (!row) return null;
    return { revision: row.revision, value: row.document };
  }

  private async listSinceWith(
    exec: PostgresQueryExecutor,
    roomId: string,
    sinceRevision: number,
    throughRevision?: number
  ): Promise<WireEnvelopeV4[]> {
    const res =
      throughRevision !== undefined
        ? await exec.query(
            `SELECT payload FROM ${this.table} WHERE room_id = $1 AND revision > $2 AND revision <= $3 ORDER BY revision ASC`,
            [roomId, sinceRevision, throughRevision]
          )
        : await exec.query(
            `SELECT payload FROM ${this.table} WHERE room_id = $1 AND revision > $2 ORDER BY revision ASC`,
            [roomId, sinceRevision]
          );
    return res.rows.map((row) =>
      typeof row.payload === 'string'
        ? (JSON.parse(row.payload) as WireEnvelopeV4)
        : (row.payload as WireEnvelopeV4)
    );
  }

  private async loadRoomWith(
    exec: PostgresQueryExecutor,
    roomId: string
  ): Promise<StoredRoom | null> {
    const snap = await this.readSnapshotRow(exec, roomId);
    const snapRev = snap ? snap.revision : 0;
    const sinceRev = Math.max(0, snapRev - this.dedupLookback);
    const log = await this.listSinceWith(exec, roomId, sinceRev);
    if (!snap && log.length === 0) return null;

    const latestLogRev = log.at(-1)?.revision ?? 0;
    const revision = Math.max(snapRev, latestLogRev);
    let document = snap ? snap.document : { children: [] };

    if (latestLogRev > snapRev) {
      const recovered = new SyncServerRoom(document, {
        initialLog: log,
        initialRevision: snapRev,
      });
      document = cloneDocument(recovered.getPersistedState().value);
    }

    return {
      at: snap?.at || log.at(-1)?.timestamp || 0,
      document,
      epoch: snap?.epoch ?? 'epoch-1',
      log,
      revision,
      room: roomId,
      schema: snap?.schema ?? 'vnext',
      schemaIdentity: snap?.schemaIdentity ?? null,
      version: revision,
    };
  }

  private async appendEnvelopesWith(
    exec: PostgresQueryExecutor,
    roomId: string,
    envelopes: readonly WireEnvelopeV4[]
  ): Promise<void> {
    if (envelopes.length === 0) return;
    const maxRes = await exec.query(
      `SELECT COALESCE(MAX(revision), 0) AS max_rev FROM ${this.table} WHERE room_id = $1`,
      [roomId]
    );
    const maxRev = Number(maxRes.rows[0]?.max_rev ?? 0);
    for (const env of envelopes) {
      const rev = env.revision;
      if (
        typeof rev !== 'number' ||
        !Number.isSafeInteger(rev) ||
        rev <= 0 ||
        rev <= maxRev
      ) {
        continue;
      }
      await exec.query(
        `INSERT INTO ${this.table} (room_id, revision, actor_id, payload) VALUES ($1, $2, $3, $4) ON CONFLICT (room_id, revision) DO NOTHING`,
        [roomId, rev, env.actorId, JSON.stringify(env)]
      );
    }
  }

  async append(
    roomId: string,
    envelope: WireEnvelopeV4 & { readonly revision: number }
  ): Promise<void> {
    if (!Number.isSafeInteger(envelope.revision) || envelope.revision <= 0) {
      throw new Error(
        'Expected a positive safe integer revision for a committed envelope.'
      );
    }
    await this.db.query(
      `INSERT INTO ${this.table} (room_id, revision, actor_id, payload) VALUES ($1, $2, $3, $4)`,
      [roomId, envelope.revision, envelope.actorId, JSON.stringify(envelope)]
    );
  }

  async appendSteps(
    room: string,
    envelopes: readonly WireEnvelopeV4[]
  ): Promise<void> {
    await this.runInTransaction((exec) =>
      this.appendEnvelopesWith(exec, room, envelopes)
    );
  }

  async listSince(
    roomId: string,
    sinceRevision: number
  ): Promise<WireEnvelopeV4[]> {
    return this.listSinceWith(this.db, roomId, sinceRevision);
  }

  async loadStepsSince(
    room: string,
    sinceRevision: number
  ): Promise<readonly WireEnvelopeV4[]> {
    return this.listSince(room, sinceRevision);
  }

  async saveSnapshot(
    roomId: string,
    snapshot: PostgresSnapshotRecord
  ): Promise<void> {
    if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) {
      throw new Error(
        `Invalid snapshot revision "${String(snapshot.revision)}"`
      );
    }
    await this.db.query(
      `INSERT INTO ${this.snapshotTable} (room_id, revision, snapshot) VALUES ($1, $2, $3) ON CONFLICT (room_id) DO UPDATE SET revision = EXCLUDED.revision, snapshot = EXCLUDED.snapshot WHERE ${this.snapshotTable}.revision <= EXCLUDED.revision`,
      [roomId, snapshot.revision, JSON.stringify(snapshot.value)]
    );
  }

  async loadSnapshot(roomId: string): Promise<PostgresSnapshotRecord | null> {
    return this.loadSnapshotWith(this.db, roomId);
  }

  async loadCheckpoint(room: string): Promise<SyncCheckpointRecord | null> {
    const row = await this.readSnapshotRow(this.db, room);
    if (!row) return null;
    return {
      at: row.at,
      document: row.document,
      version: row.revision,
    };
  }

  async saveCheckpoint(
    room: string,
    checkpoint: SyncCheckpointRecord
  ): Promise<void> {
    if (!Number.isSafeInteger(checkpoint.version) || checkpoint.version < 0) {
      throw new Error(
        `Invalid checkpoint version "${String(checkpoint.version)}"`
      );
    }
    await this.runInTransaction(async (exec) => {
      const existing = await this.readSnapshotRow(exec, room);
      const payload = encodeRoomSnapshot({
        at: checkpoint.at,
        document: checkpoint.document,
        epoch: existing?.epoch,
        schema: existing?.schema,
        schemaIdentity: existing?.schemaIdentity,
      });
      await exec.query(
        `INSERT INTO ${this.snapshotTable} (room_id, revision, snapshot) VALUES ($1, $2, $3) ON CONFLICT (room_id) DO UPDATE SET revision = EXCLUDED.revision, snapshot = EXCLUDED.snapshot WHERE ${this.snapshotTable}.revision <= EXCLUDED.revision`,
        [room, checkpoint.version, JSON.stringify(payload)]
      );
    });
  }

  async loadRoom(room: string): Promise<StoredRoom | null> {
    return this.runInTransaction((exec) => this.loadRoomWith(exec, room));
  }

  async peek(room: string): Promise<StoredRoom | null> {
    return this.loadRoom(room);
  }

  async load(room: string, create?: any): Promise<StoredRoom> {
    const existing = await this.loadRoom(room);
    if (existing) return existing;

    const raw = typeof create === 'function' ? await create() : create;
    const created = makeDefaultRoom(room, raw);

    return this.runInTransaction(async (exec) => {
      const raced = await this.loadRoomWith(exec, room);
      if (raced) return raced;
      const payload = encodeRoomSnapshot(created);
      await exec.query(
        `INSERT INTO ${this.snapshotTable} (room_id, revision, snapshot) VALUES ($1, $2, $3) ON CONFLICT (room_id) DO NOTHING`,
        [room, created.revision, JSON.stringify(payload)]
      );
      await this.appendEnvelopesWith(exec, room, created.log);
      return (await this.loadRoomWith(exec, room)) ?? created;
    });
  }

  async saveRoom(stored: StoredRoom): Promise<void> {
    if (!Number.isSafeInteger(stored.revision) || stored.revision < 0) {
      throw new Error(`Invalid room revision "${String(stored.revision)}"`);
    }
    const payload = encodeRoomSnapshot(stored);
    await this.runInTransaction(async (exec) => {
      await this.appendEnvelopesWith(exec, stored.room, stored.log);
      await exec.query(
        `INSERT INTO ${this.snapshotTable} (room_id, revision, snapshot) VALUES ($1, $2, $3) ON CONFLICT (room_id) DO UPDATE SET revision = EXCLUDED.revision, snapshot = EXCLUDED.snapshot WHERE ${this.snapshotTable}.revision <= EXCLUDED.revision`,
        [stored.room, stored.revision, JSON.stringify(payload)]
      );
    });
  }

  async entries(
    room: string,
    sinceVersion?: number,
    throughVersion?: number
  ): Promise<readonly StoredEntry[]> {
    const floor =
      typeof sinceVersion === 'number' && Number.isFinite(sinceVersion)
        ? Math.max(0, Math.floor(sinceVersion))
        : 0;
    const ceiling =
      throughVersion !== undefined && Number.isFinite(throughVersion)
        ? Math.floor(throughVersion)
        : undefined;
    const envs = await this.listSinceWith(this.db, room, floor, ceiling);
    return envs.map((env) => ({
      at: env.timestamp,
      change: canonicalAuditChange(env),
      ...(env.entryMeta ? { entryMeta: cloneValue(env.entryMeta) } : {}),
      version: env.revision ?? 0,
      writer: env.actorId,
    }));
  }

  async readSnapshot(room: string): Promise<Readonly<{
    readonly document: DocumentValue;
    readonly room: StoredRoom;
    readonly version: number;
  }> | null> {
    const stored = await this.loadRoom(room);
    if (!stored) return null;
    return {
      document: cloneDocument(stored.document ?? { children: [] }),
      room: stored,
      version: stored.version ?? stored.revision,
    };
  }

  async reset(room: string, create?: any): Promise<SyncRoomUpdateResult> {
    const raw = typeof create === 'function' ? await create() : create;
    const created = makeDefaultRoom(room, raw);
    const payload = encodeRoomSnapshot(created);

    await this.runInTransaction(async (exec) => {
      await exec.query(`DELETE FROM ${this.table} WHERE room_id = $1`, [room]);
      await exec.query(`DELETE FROM ${this.snapshotTable} WHERE room_id = $1`, [
        room,
      ]);
      await exec.query(
        `INSERT INTO ${this.snapshotTable} (room_id, revision, snapshot) VALUES ($1, $2, $3)`,
        [room, created.revision, JSON.stringify(payload)]
      );
      await this.appendEnvelopesWith(exec, room, created.log);
    });

    return {
      ok: true,
      revision: created.revision,
      room: created,
    };
  }

  async deleteRoom(room: string): Promise<void> {
    await this.runInTransaction(async (exec) => {
      await exec.query(`DELETE FROM ${this.table} WHERE room_id = $1`, [room]);
      await exec.query(`DELETE FROM ${this.snapshotTable} WHERE room_id = $1`, [
        room,
      ]);
    });
  }

  async clearRoom(room: string): Promise<void> {
    await this.deleteRoom(room);
  }

  async updateSchema(
    room: string,
    update?: any
  ): Promise<SyncRoomUpdateResult> {
    return this.runInTransaction(async (exec) => {
      const existing = await this.loadRoomWith(exec, room);
      if (!existing) {
        return { actual: null, ok: false, reason: 'missing' };
      }
      const next: StoredRoom = {
        ...existing,
        ...(update?.document
          ? { document: cloneDocument(update.document) }
          : {}),
        ...(typeof update?.schema === 'string'
          ? { schema: update.schema }
          : {}),
        ...(update?.schemaIdentity !== undefined
          ? { schemaIdentity: cloneValue(update.schemaIdentity) }
          : {}),
      };
      const payload = encodeRoomSnapshot(next);
      await exec.query(
        `INSERT INTO ${this.snapshotTable} (room_id, revision, snapshot) VALUES ($1, $2, $3) ON CONFLICT (room_id) DO UPDATE SET revision = EXCLUDED.revision, snapshot = EXCLUDED.snapshot WHERE ${this.snapshotTable}.revision <= EXCLUDED.revision`,
        [room, next.revision, JSON.stringify(payload)]
      );
      return {
        ok: true,
        revision: next.revision,
        room: next,
      };
    });
  }

  /**
   * Reconstructs a SyncServerRoom transactionally from the latest snapshot plus
   * its bounded dedup window and WAL tail (never scanning unbounded history).
   */
  async recoverRoom(
    roomId: string,
    fallback: DocumentValue
  ): Promise<SyncServerRoom> {
    return this.runInTransaction(async (exec) => {
      const snap = await this.loadSnapshotWith(exec, roomId);
      const snapRev = snap ? snap.revision : 0;
      const sinceRev = Math.max(0, snapRev - this.dedupLookback);
      const log = await this.listSinceWith(exec, roomId, sinceRev);
      return new SyncServerRoom(snap ? snap.value : fallback, {
        initialLog: log,
        initialRevision: snapRev,
      });
    });
  }
}

/** Builds DDL SQL statements creating the sync envelope and snapshot tables. */
export function postgresSyncSchemaSql(
  table = 'editor_sync_envelopes',
  snapshotTable = 'editor_sync_snapshots'
): string {
  return [
    `CREATE TABLE IF NOT EXISTS ${snapshotTable} (room_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, snapshot JSONB NOT NULL);`,
    `CREATE TABLE IF NOT EXISTS ${table} (room_id TEXT NOT NULL, revision INTEGER NOT NULL, actor_id TEXT NOT NULL, payload JSONB NOT NULL, PRIMARY KEY (room_id, revision));`,
  ].join('\n');
}

/** Creates a Postgres `SyncStorage` adapter over a query executor. */
export function postgresStorage(
  db: PostgresQueryExecutor,
  options?: Readonly<{
    dedupLookback?: number;
    snapshotTable?: string;
    table?: string;
  }>
): PostgresSyncLogStore {
  return new PostgresSyncLogStore(
    db,
    options?.table,
    options?.snapshotTable,
    options?.dedupLookback
  );
}
