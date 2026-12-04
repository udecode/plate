import type { SyncGrant } from '../server/grant';
import type {
  SyncConnectionSnapshot,
  SyncPresenceLeaseSnapshot,
} from '../server/server';
import {
  readPresencePeerState,
  type SyncPresencePeerState,
} from '../wire/presence';
import type { RoomStorage, SqlValue } from './platform';

/** Pre-hello connection deadline (30 s), enforced via DO `alarm()` (`4408`). */
export const PENDING_HELLO_TIMEOUT_MS = 30_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sync_connections (
  peer TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  presence TEXT,
  deadline INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sync_connections_deadline
  ON sync_connections (deadline)
  WHERE deadline IS NOT NULL;
CREATE TABLE IF NOT EXISTS sync_presence_leases (
  peer TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  epoch TEXT,
  presence TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  generation INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sync_presence_leases_expires
  ON sync_presence_leases (expires_at);
CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
) WITHOUT ROWID;
`;

type CoreStateJson =
  | Readonly<{ kind: 'pending'; peer: string; since: number }>
  | Readonly<{
      epoch: string;
      grant: SyncGrant;
      kind: 'joined';
      lensCursor?: Extract<
        SyncConnectionSnapshot,
        { kind: 'joined' }
      >['lensCursor'];
      peer: string;
      refused: number;
      schema: string;
    }>;

export type DueConnection = Readonly<{
  deadline: number;
  kind: 'joined' | 'pending';
  peer: string;
}>;

export type ConnectionStore = Readonly<{
  clearAll: () => void;
  clearLeases: () => void;
  due: (now: number) => readonly DueConnection[];
  getMeta: (key: string) => number | null;
  load: (peer: string) => SyncConnectionSnapshot | null;
  loadAll: () => Map<string, SyncConnectionSnapshot>;
  loadLeases: () => readonly SyncPresenceLeaseSnapshot[];
  nextDeadline: () => number | null;
  nextLeaseDeadline: () => number | null;
  pruneExpiredLeases: (now: number) => readonly string[];
  putLease: (lease: SyncPresenceLeaseSnapshot) => void;
  putPresenceBatch: (
    updates: ReadonlyMap<string, SyncPresencePeerState | null>
  ) => void;
  putState: (
    snapshot: Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
  ) => number | null;
  remove: (peer: string) => void;
  removeLease: (peer: string) => void;
  removeMany: (peers: readonly string[]) => void;
  setMeta: (key: string, value: number | null) => void;
}>;

export const coreStateOf = (
  snapshot: Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
): CoreStateJson =>
  snapshot.kind === 'pending'
    ? { kind: 'pending', peer: snapshot.peer, since: snapshot.since }
    : {
        epoch: snapshot.epoch,
        grant: snapshot.grant,
        kind: 'joined',
        ...(snapshot.lensCursor !== undefined
          ? { lensCursor: snapshot.lensCursor }
          : {}),
        peer: snapshot.peer,
        refused: snapshot.refused,
        schema: snapshot.schema,
      };

export const coreStateJsonOf = (
  snapshot: Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
): string => JSON.stringify(coreStateOf(snapshot));

export const deadlineOf = (
  snapshot: Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
): number | null =>
  snapshot.kind === 'pending'
    ? snapshot.since + PENDING_HELLO_TIMEOUT_MS
    : (snapshot.grant.expiresAt ?? null);

const snapshotFromRow = (
  row: Record<string, SqlValue>
): SyncConnectionSnapshot | null => {
  if (typeof row.state !== 'string') return null;

  let core: CoreStateJson;

  try {
    core = JSON.parse(row.state) as CoreStateJson;
  } catch {
    return null;
  }

  if (core.kind === 'pending') {
    return { kind: 'pending', peer: core.peer, since: core.since };
  }

  let presence: SyncPresencePeerState | null = null;

  if (typeof row.presence === 'string') {
    try {
      presence = readPresencePeerState(JSON.parse(row.presence));
    } catch {
      presence = null;
    }
  }

  return {
    epoch: core.epoch,
    grant: core.grant,
    kind: 'joined',
    ...(core.lensCursor !== undefined ? { lensCursor: core.lensCursor } : {}),
    peer: core.peer,
    presence,
    refused: core.refused,
    schema: core.schema,
  };
};

/**
 * Private Durable Object SQLite store for per-connection hibernation state
 * (`sync_connections`), keeping WebSocket attachments tiny (`< 128 B`) and
 * supporting indexed deadline scans for `alarm()`.
 */
export const createConnectionStore = (
  storage: RoomStorage
): ConnectionStore => {
  const { sql } = storage;
  let ready = false;
  const ensure = () => {
    if (ready) return;
    sql.exec(SCHEMA);
    ready = true;
  };

  return {
    clearAll: () => {
      ensure();
      sql.exec('DELETE FROM sync_connections');
    },
    clearLeases: () => {
      ensure();
      sql.exec('DELETE FROM sync_presence_leases');
    },
    due: (now) => {
      ensure();
      const rows = sql
        .exec(
          'SELECT peer, state, deadline FROM sync_connections WHERE deadline IS NOT NULL AND deadline <= ? ORDER BY deadline ASC',
          now
        )
        .toArray();
      const result: DueConnection[] = [];

      for (const row of rows) {
        if (typeof row.peer !== 'string' || typeof row.deadline !== 'number') {
          continue;
        }
        let kind: 'joined' | 'pending' = 'joined';

        if (typeof row.state === 'string') {
          try {
            const parsed = JSON.parse(row.state) as { kind?: unknown };

            if (parsed.kind === 'pending') kind = 'pending';
          } catch {
            // Keep default kind for corrupted rows so alarm still cleans them up.
          }
        }
        result.push({ deadline: row.deadline, kind, peer: row.peer });
      }

      return result;
    },
    getMeta: (key) => {
      ensure();
      const rows = sql
        .exec('SELECT value FROM sync_meta WHERE key = ?', key)
        .toArray();
      const value = rows[0]?.value;

      return typeof value === 'number' ? value : null;
    },
    load: (peer) => {
      ensure();
      const rows = sql
        .exec(
          'SELECT state, presence FROM sync_connections WHERE peer = ?',
          peer
        )
        .toArray();
      const row = rows[0];

      return row ? snapshotFromRow(row) : null;
    },
    loadAll: () => {
      ensure();
      const map = new Map<string, SyncConnectionSnapshot>();
      const rows = sql
        .exec('SELECT peer, state, presence FROM sync_connections')
        .toArray();

      for (const row of rows) {
        if (typeof row.peer !== 'string') continue;
        const snapshot = snapshotFromRow(row);

        if (snapshot) map.set(row.peer, snapshot);
      }

      return map;
    },
    loadLeases: () => {
      ensure();
      const rows = sql
        .exec(
          'SELECT peer, actor, epoch, presence, expires_at, generation FROM sync_presence_leases'
        )
        .toArray();
      const result: SyncPresenceLeaseSnapshot[] = [];

      for (const row of rows) {
        if (
          typeof row.peer !== 'string' ||
          typeof row.actor !== 'string' ||
          typeof row.presence !== 'string' ||
          typeof row.expires_at !== 'number' ||
          typeof row.generation !== 'number'
        ) {
          continue;
        }

        let presence: SyncPresencePeerState | null = null;

        try {
          presence = readPresencePeerState(JSON.parse(row.presence));
        } catch {
          presence = null;
        }
        if (!presence) continue;

        result.push({
          actor: row.actor,
          epoch: typeof row.epoch === 'string' ? row.epoch : null,
          expiresAt: row.expires_at,
          generation: row.generation,
          peer: row.peer,
          presence,
        });
      }

      return result;
    },
    nextDeadline: () => {
      ensure();
      const rows = sql
        .exec(
          'SELECT MIN(deadline) AS next_deadline FROM sync_connections WHERE deadline IS NOT NULL'
        )
        .toArray();
      const next = rows[0]?.next_deadline;

      return typeof next === 'number' ? next : null;
    },
    nextLeaseDeadline: () => {
      ensure();
      const rows = sql
        .exec(
          'SELECT MIN(expires_at) AS next_deadline FROM sync_presence_leases'
        )
        .toArray();
      const next = rows[0]?.next_deadline;

      return typeof next === 'number' ? next : null;
    },
    pruneExpiredLeases: (now) => {
      ensure();
      const rows = sql
        .exec(
          'SELECT peer FROM sync_presence_leases WHERE expires_at <= ?',
          now
        )
        .toArray();
      const expired: string[] = [];

      for (const row of rows) {
        if (typeof row.peer === 'string') expired.push(row.peer);
      }
      if (expired.length > 0) {
        sql.exec('DELETE FROM sync_presence_leases WHERE expires_at <= ?', now);
      }

      return expired;
    },
    putLease: (lease) => {
      ensure();
      sql.exec(
        'INSERT INTO sync_presence_leases (peer, actor, epoch, presence, expires_at, generation) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(peer) DO UPDATE SET actor = excluded.actor, epoch = excluded.epoch, presence = excluded.presence, expires_at = excluded.expires_at, generation = excluded.generation',
        lease.peer,
        lease.actor,
        lease.epoch,
        JSON.stringify(lease.presence),
        lease.expiresAt,
        lease.generation
      );
    },
    putPresenceBatch: (updates) => {
      if (updates.size === 0) return;
      ensure();
      storage.transactionSync(() => {
        for (const [peer, presence] of updates) {
          sql.exec(
            'UPDATE sync_connections SET presence = ? WHERE peer = ?',
            presence === null ? null : JSON.stringify(presence),
            peer
          );
        }
      });
    },
    putState: (snapshot) => {
      ensure();
      const stateJson = coreStateJsonOf(snapshot);
      const presenceJson =
        snapshot.kind === 'joined' && snapshot.presence !== null
          ? JSON.stringify(snapshot.presence)
          : null;
      const deadline = deadlineOf(snapshot);

      sql.exec(
        'INSERT INTO sync_connections (peer, state, presence, deadline) VALUES (?, ?, ?, ?) ON CONFLICT(peer) DO UPDATE SET state = excluded.state, presence = excluded.presence, deadline = excluded.deadline',
        snapshot.peer,
        stateJson,
        presenceJson,
        deadline
      );

      return deadline;
    },
    remove: (peer) => {
      ensure();
      sql.exec('DELETE FROM sync_connections WHERE peer = ?', peer);
    },
    removeLease: (peer) => {
      ensure();
      sql.exec('DELETE FROM sync_presence_leases WHERE peer = ?', peer);
    },
    removeMany: (peers) => {
      if (peers.length === 0) return;
      ensure();
      storage.transactionSync(() => {
        for (const peer of peers) {
          sql.exec('DELETE FROM sync_connections WHERE peer = ?', peer);
        }
      });
    },
    setMeta: (key, value) => {
      ensure();
      if (value === null) {
        sql.exec('DELETE FROM sync_meta WHERE key = ?', key);
      } else {
        sql.exec(
          'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          key,
          value
        );
      }
    },
  };
};
