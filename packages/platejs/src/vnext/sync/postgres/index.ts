import type { WireEnvelopeV4 } from '../protocol';

const SAFE_SQL_IDENT_RE =
  /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)?$/;

export interface PostgresQueryExecutor {
  readonly query: (
    sql: string,
    params?: readonly unknown[]
  ) => Promise<{ readonly rows: ReadonlyArray<Record<string, unknown>> }>;
}

/**
 * DOM-free & React-free Postgres step-log persistence adapter.
 */
export class PostgresSyncLogStore {
  private readonly db: PostgresQueryExecutor;
  private readonly table: string;

  constructor(db: PostgresQueryExecutor, table = 'editor_sync_envelopes') {
    if (!SAFE_SQL_IDENT_RE.test(table)) {
      throw new Error(`Invalid Postgres table identifier "${table}"`);
    }
    this.db = db;
    this.table = table;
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
}
