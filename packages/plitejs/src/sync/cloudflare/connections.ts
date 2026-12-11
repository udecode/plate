import type { SyncGrant } from '../server/grant';
import type { SyncConnectionSnapshot } from '../server/server';
import { isPlainObject } from '../wire/json';
import {
  readPresencePeerState,
  type SyncPresencePeerState,
} from '../wire/presence';
import type { RoomStorage, SqlValue } from './platform';

/** Pre-hello connection deadline (30 s), enforced via DO `alarm()` (`4408`). */
const PENDING_HELLO_TIMEOUT_MS = 30_000;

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
DROP TABLE IF EXISTS sync_presence_leases;
CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
) WITHOUT ROWID;
`;

type CoreStateJson =
  | Readonly<{
      capabilitiesRequested?: true;
      kind: 'pending';
      peer: string;
      since: number;
    }>
  | Readonly<{
      admittedForSchema?: string;
      epoch: string;
      grant: SyncGrant;
      installing?: true;
      kind: 'joined';
      lensCursor?: Extract<
        SyncConnectionSnapshot,
        { kind: 'joined' }
      >['lensCursor'];
      peer: string;
      protocol?: number;
      refused: number;
      schema: string;
    }>;

type DueConnection = Readonly<{
  deadline: number;
  kind: 'joined' | 'pending';
  peer: string;
}>;

export type ConnectionStore = Readonly<{
  clearAll: () => void;
  due: (now: number) => readonly DueConnection[];
  getMeta: (key: string) => number | null;
  load: (peer: string) => SyncConnectionSnapshot | null;
  loadAll: () => Map<string, SyncConnectionSnapshot>;
  nextDeadline: () => number | null;
  putPresenceBatch: (
    updates: ReadonlyMap<string, SyncPresencePeerState | null>
  ) => void;
  putState: (
    snapshot: Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
  ) => number | null;
  remove: (peer: string) => void;
  removeMany: (peers: readonly string[]) => void;
  setMeta: (key: string, value: number | null) => void;
}>;

const coreStateOf = (
  snapshot: Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
): CoreStateJson =>
  snapshot.kind === 'pending'
    ? {
        ...(snapshot.capabilitiesRequested
          ? { capabilitiesRequested: true as const }
          : {}),
        kind: 'pending',
        peer: snapshot.peer,
        since: snapshot.since,
      }
    : {
        ...(snapshot.admittedForSchema !== undefined
          ? { admittedForSchema: snapshot.admittedForSchema }
          : {}),
        epoch: snapshot.epoch,
        grant: snapshot.grant,
        ...(snapshot.installing ? { installing: true as const } : {}),
        kind: 'joined',
        ...(snapshot.lensCursor !== undefined
          ? { lensCursor: snapshot.lensCursor }
          : {}),
        peer: snapshot.peer,
        protocol: snapshot.protocol,
        refused: snapshot.refused,
        schema: snapshot.schema,
      };

export const coreStateJsonOf = (
  snapshot: Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
): string => JSON.stringify(coreStateOf(snapshot));

const deadlineOf = (
  snapshot: Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
): number | null =>
  snapshot.kind === 'pending'
    ? snapshot.since + PENDING_HELLO_TIMEOUT_MS
    : (snapshot.grant.expiresAt ?? null);

const snapshotFromRow = (
  row: Record<string, SqlValue>
): SyncConnectionSnapshot | null => {
  if (typeof row.state !== 'string') return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(row.state);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;

  if (parsed.kind === 'pending') {
    if (
      typeof parsed.peer !== 'string' ||
      parsed.peer.length === 0 ||
      typeof parsed.since !== 'number' ||
      !Number.isFinite(parsed.since)
    ) {
      return null;
    }

    return {
      ...(parsed.capabilitiesRequested === true
        ? { capabilitiesRequested: true as const }
        : {}),
      kind: 'pending',
      peer: parsed.peer,
      since: parsed.since,
    };
  }

  if (
    parsed.kind !== 'joined' ||
    typeof parsed.peer !== 'string' ||
    parsed.peer.length === 0 ||
    typeof parsed.epoch !== 'string' ||
    typeof parsed.schema !== 'string' ||
    typeof parsed.refused !== 'number' ||
    !Number.isFinite(parsed.refused) ||
    !isPlainObject(parsed.grant)
  ) {
    return null;
  }

  const core = parsed as unknown as Extract<CoreStateJson, { kind: 'joined' }>;

  let presence: SyncPresencePeerState | null = null;

  if (typeof row.presence === 'string') {
    try {
      presence = readPresencePeerState(JSON.parse(row.presence));
    } catch {
      presence = null;
    }
  }

  return {
    ...(typeof core.admittedForSchema === 'string'
      ? { admittedForSchema: core.admittedForSchema }
      : {}),
    epoch: core.epoch,
    grant: core.grant,
    ...(core.installing ? { installing: true as const } : {}),
    kind: 'joined',
    ...(core.lensCursor !== undefined ? { lensCursor: core.lensCursor } : {}),
    peer: core.peer,
    presence,
    protocol: typeof core.protocol === 'number' ? core.protocol : 2,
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
