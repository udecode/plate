import type { DocumentValue } from '../../core';
import type { WireEnvelopeV4 } from '../protocol';
import { SyncServerRoom } from '../server';

const SAFE_SQL_IDENT_RE =
  /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)?$/;

export interface PostgresQueryExecutor {
  readonly query: (
    sql: string,
    params?: readonly unknown[]
  ) => Promise<{ readonly rows: ReadonlyArray<Record<string, unknown>> }>;
}

export interface PostgresSnapshotRecord {
  readonly revision: number;
  readonly value: DocumentValue;
}

/**
 * DOM-free & React-free Postgres step-log and snapshot persistence adapter.
 * Supports crash-safe recovery by combining the latest durable snapshot with
 * all WAL envelopes whose revision exceeds the snapshot revision.
 */
export class PostgresSyncLogStore {
  private readonly db: PostgresQueryExecutor;
  private readonly snapshotTable: string;
  private readonly table: string;

  constructor(
    db: PostgresQueryExecutor,
    table = 'editor_sync_envelopes',
    snapshotTable = 'editor_sync_snapshots'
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
  }

  async append(roomId: string, envelope: WireEnvelopeV4): Promise<void> {
    await this.db.query(
      `INSERT INTO ${this.table} (room_id, revision, actor_id, payload) VALUES ($1, $2, $3, $4)`,
      [
        roomId,
        envelope.revision ?? 0,
        envelope.actorId,
        JSON.stringify(envelope),
      ]
    );
  }

  async listSince(
    roomId: string,
    sinceRevision: number
  ): Promise<WireEnvelopeV4[]> {
    const res = await this.db.query(
      `SELECT payload FROM ${this.table} WHERE room_id = $1 AND revision > $2 ORDER BY revision ASC`,
      [roomId, sinceRevision]
    );
    return res.rows.map((row) =>
      typeof row.payload === 'string'
        ? (JSON.parse(row.payload) as WireEnvelopeV4)
        : (row.payload as WireEnvelopeV4)
    );
  }

  async saveSnapshot(
    roomId: string,
    snapshot: PostgresSnapshotRecord
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO ${this.snapshotTable} (room_id, revision, snapshot) VALUES ($1, $2, $3) ON CONFLICT (room_id) DO UPDATE SET revision = EXCLUDED.revision, snapshot = EXCLUDED.snapshot`,
      [roomId, snapshot.revision, JSON.stringify(snapshot.value)]
    );
  }

  async loadSnapshot(roomId: string): Promise<PostgresSnapshotRecord | null> {
    const res = await this.db.query(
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

  /**
   * Reconstructs a SyncServerRoom from durable snapshot + full log (replaying
   * any WAL tail envelopes admitted after the last snapshot checkpoint and
   * restoring deduplication history for all persisted envelopes).
   */
  async recoverRoom(
    roomId: string,
    fallback: DocumentValue
  ): Promise<SyncServerRoom> {
    const [snap, log] = await Promise.all([
      this.loadSnapshot(roomId),
      this.listSince(roomId, 0),
    ]);
    return new SyncServerRoom(snap ? snap.value : fallback, {
      initialLog: log,
      initialRevision: snap ? snap.revision : 0,
    });
  }
}
