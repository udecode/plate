import type { DocumentValue } from '../../core';
import { SyncServerRoom } from '../server/runtime';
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

const DEFAULT_DEDUP_LOOKBACK = 1000;

/**
 * DOM-free & React-free Postgres step-log and snapshot persistence adapter.
 * Enforces monotonic snapshot upserts and transactional snapshot + WAL tail recovery.
 */
export class PostgresSyncLogStore {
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

  private async loadSnapshotWith(
    exec: PostgresQueryExecutor,
    roomId: string
  ): Promise<PostgresSnapshotRecord | null> {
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
    const value =
      typeof row.snapshot === 'string'
        ? (JSON.parse(row.snapshot) as DocumentValue)
        : (row.snapshot as DocumentValue);
    return { revision: rev, value };
  }

  private async listSinceWith(
    exec: PostgresQueryExecutor,
    roomId: string,
    sinceRevision: number
  ): Promise<WireEnvelopeV4[]> {
    const res = await exec.query(
      `SELECT payload FROM ${this.table} WHERE room_id = $1 AND revision > $2 ORDER BY revision ASC`,
      [roomId, sinceRevision]
    );
    return res.rows.map((row) =>
      typeof row.payload === 'string'
        ? (JSON.parse(row.payload) as WireEnvelopeV4)
        : (row.payload as WireEnvelopeV4)
    );
  }

  async listSince(
    roomId: string,
    sinceRevision: number
  ): Promise<WireEnvelopeV4[]> {
    return this.listSinceWith(this.db, roomId, sinceRevision);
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

  /**
   * Reconstructs a SyncServerRoom transactionally from the latest snapshot plus
   * its bounded dedup window and WAL tail (never scanning unbounded history).
   */
  async recoverRoom(
    roomId: string,
    fallback: DocumentValue
  ): Promise<SyncServerRoom> {
    const readAll = async (exec: PostgresQueryExecutor) => {
      const snap = await this.loadSnapshotWith(exec, roomId);
      const snapRev = snap ? snap.revision : 0;
      const sinceRev = Math.max(0, snapRev - this.dedupLookback);
      const log = await this.listSinceWith(exec, roomId, sinceRev);
      return new SyncServerRoom(snap ? snap.value : fallback, {
        initialLog: log,
        initialRevision: snapRev,
      });
    };

    if (typeof this.db.withTransaction === 'function') {
      return this.db.withTransaction(readAll);
    }

    let inTx = false;
    try {
      await this.db.query('BEGIN');
      inTx = true;
    } catch {
      inTx = false;
    }

    try {
      const room = await readAll(this.db);
      if (inTx) {
        await this.db.query('COMMIT');
        inTx = false;
      }
      return room;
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

/** Creates a Postgres sync log and snapshot store over a query executor. */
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
