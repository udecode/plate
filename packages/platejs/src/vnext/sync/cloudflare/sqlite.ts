import { cloneValue, type DocumentValue, sameValue } from '../../core';
import { utf8ByteLength } from '../local/blind-relay-core';
import type { StoredRoom, SyncStorage } from '../server';
import { validateWireSteps, type WireEnvelopeV4 } from '../wire';

export { utf8ByteLength };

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
    ): { toArray(): Array<Record<string, SqlValue>> };
  };
  readonly transactionSync?: <T>(write: () => T) => T;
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
  readonly peek: (roomName: string) => Promise<RoomCheckpoint | null>;
  readonly roomName: string;
  readonly saveCheckpoint: (
    roomName: string,
    checkpoint: RoomCheckpoint
  ) => Promise<void>;
  readonly saveRoom: (stored: StoredRoom) => Promise<void>;
}

const MAX_ROOM_NAME_LEN = 256;
const DO_SQLITE_PART_BYTES = 1_500_000;
const DEFAULT_LOAD_LOG_WINDOW = 10_000;
const CHUNKED_PAYLOAD_SENTINEL = '__chunked_parts__';

export function createSqlAtomicRunner(
  storage: Pick<RoomStorage, 'sql' | 'transactionSync'>,
  savepointPrefix: string
): <T>(fn: () => T) => T {
  let seq = 0;
  return <T>(fn: () => T): T => {
    if (typeof storage.transactionSync === 'function') {
      return storage.transactionSync(fn);
    }
    seq += 1;
    const sp = `${savepointPrefix}_${seq}`;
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
        // Ignore secondary rollback failure
      }
      throw error;
    }
  };
}

function splitUtf8SafeParts(
  text: string,
  maxBytes = DO_SQLITE_PART_BYTES
): string[] {
  const maxChars = Math.max(64, Math.floor(maxBytes / 3));
  const parts: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(text.length, offset + maxChars);
    if (end < text.length) {
      const prev = text.charCodeAt(end - 1);
      if (prev >= 0xd8_00 && prev <= 0xdb_ff) end -= 1;
    }
    parts.push(text.slice(offset, end));
    offset = end;
  }
  return parts;
}

export function assertValidRoomName(roomName: string): void {
  if (
    typeof roomName !== 'string' ||
    roomName.length === 0 ||
    roomName.length > MAX_ROOM_NAME_LEN ||
    roomName.includes('\0')
  ) {
    throw new TypeError(
      `Invalid Durable Object room name "${String(roomName)}"`
    );
  }
}

function assertValidStoredEnvelope(env: WireEnvelopeV4): void {
  if (!env || typeof env !== 'object') {
    throw new TypeError('Invalid WireEnvelopeV4 object');
  }
  if (env.version !== 4) {
    throw new TypeError(
      `Expected WireEnvelopeV4 version 4, got ${String(env.version)}`
    );
  }
  if (typeof env.actorId !== 'string' || env.actorId.length === 0) {
    throw new TypeError('WireEnvelopeV4 requires a non-empty actorId');
  }
  if (
    typeof env.revision !== 'number' ||
    !Number.isSafeInteger(env.revision) ||
    env.revision <= 0
  ) {
    throw new TypeError(
      `WireEnvelopeV4 requires a positive integer revision, got ${String(env.revision)}`
    );
  }
  if (
    typeof env.clientSeq !== 'number' ||
    !Number.isSafeInteger(env.clientSeq) ||
    env.clientSeq < 1
  ) {
    throw new TypeError('WireEnvelopeV4 requires a positive integer clientSeq');
  }
  if (
    typeof env.baseRevision !== 'number' ||
    !Number.isSafeInteger(env.baseRevision) ||
    env.baseRevision < 0
  ) {
    throw new TypeError(
      'WireEnvelopeV4 requires a non-negative integer baseRevision'
    );
  }
  if (
    typeof env.timestamp !== 'number' ||
    !Number.isFinite(env.timestamp) ||
    env.timestamp < 0
  ) {
    throw new TypeError(
      'WireEnvelopeV4 requires a non-negative finite timestamp'
    );
  }
  if (env.encryptedPayload !== undefined) {
    if (
      typeof env.encryptedPayload !== 'string' ||
      env.encryptedPayload.length === 0
    ) {
      throw new TypeError(
        'Encrypted WireEnvelopeV4 requires a non-empty string encryptedPayload'
      );
    }
  } else {
    if (!Array.isArray(env.steps)) {
      throw new TypeError('Plaintext WireEnvelopeV4 requires a steps array');
    }
    validateWireSteps(env.steps);
  }
}

const asAsync = <T>(fn: () => T): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    try {
      resolve(fn());
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });

/**
 * Creates a room-isolated Cloudflare Durable Object SQLite storage adapter
 * persisting chunked document checkpoints, epoch metadata, and immutable
 * ordered WireEnvelopeV4 step logs across cold restarts while failing closed
 * on foreign room names.
 */
export function sqliteStorage(
  roomName: string,
  storage: RoomStorage,
  options?: { readonly maxCellBytes?: number }
): SqliteRoomStorage {
  assertValidRoomName(roomName);
  if (
    options?.maxCellBytes !== undefined &&
    (typeof options.maxCellBytes !== 'number' ||
      !Number.isFinite(options.maxCellBytes) ||
      options.maxCellBytes <= 0)
  ) {
    throw new RangeError(
      `Invalid maxCellBytes "${String(options.maxCellBytes)}": expected positive finite number`
    );
  }
  const { sql } = storage;
  const maxCellBytes = Math.max(
    1024,
    Math.min(
      DO_SQLITE_PART_BYTES,
      Math.floor(options?.maxCellBytes ?? DO_SQLITE_PART_BYTES)
    )
  );
  const runAtomic = createSqlAtomicRunner(storage, 'sp_room');

  runAtomic(() => {
    sql.exec(
      'CREATE TABLE IF NOT EXISTS room_meta (id INTEGER PRIMARY KEY CHECK (id = 0), room_name TEXT NOT NULL, epoch TEXT)'
    );
    if (
      !sql
        .exec('PRAGMA table_info(room_meta)')
        .toArray()
        .some((c) => c.name === 'epoch')
    ) {
      sql.exec('ALTER TABLE room_meta ADD COLUMN epoch TEXT');
    }
    sql.exec(
      'CREATE TABLE IF NOT EXISTS room_checkpoints (room_name TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_name, version))'
    );
    sql.exec(
      'CREATE TABLE IF NOT EXISTS room_checkpoint_parts (room_name TEXT NOT NULL, version INTEGER NOT NULL, part_idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (room_name, version, part_idx))'
    );
    sql.exec(
      'CREATE TABLE IF NOT EXISTS room_steps (room_name TEXT NOT NULL, revision INTEGER NOT NULL, actor_id TEXT NOT NULL, client_seq INTEGER NOT NULL, timestamp INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_name, revision))'
    );
    sql.exec(
      'CREATE TABLE IF NOT EXISTS room_step_parts (room_name TEXT NOT NULL, revision INTEGER NOT NULL, part_idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (room_name, revision, part_idx))'
    );

    const metaRows = sql
      .exec('SELECT room_name FROM room_meta WHERE id = 0')
      .toArray();
    const persistedRoom = metaRows[0]?.room_name;
    if (typeof persistedRoom === 'string' && persistedRoom !== roomName) {
      throw new Error(
        `Durable Object SQLite storage is bound to room "${persistedRoom}", refusing access for "${roomName}"`
      );
    }
    if (metaRows.length === 0) {
      sql.exec('INSERT INTO room_meta (id, room_name) VALUES (0, ?)', roomName);
    }
  });

  const assertRoomMatch = (targetRoom: string): void => {
    if (targetRoom !== roomName) {
      throw new Error(
        `Room isolation violation: storage bound to "${roomName}", refused "${String(targetRoom)}"`
      );
    }
  };

  const readChunked = (
    rawPayload: string,
    partsTable: 'room_checkpoint_parts' | 'room_step_parts',
    keyCol: 'revision' | 'version',
    keyVal: number,
    label: string
  ): string => {
    if (rawPayload !== CHUNKED_PAYLOAD_SENTINEL) return rawPayload;
    const partRows = sql
      .exec(
        `SELECT data FROM ${partsTable} WHERE room_name = ? AND ${keyCol} = ? ORDER BY part_idx ASC`,
        roomName,
        keyVal
      )
      .toArray();
    if (partRows.length === 0) {
      throw new Error(
        `Corrupted chunked ${label} payload for room "${roomName}" ${keyCol} ${keyVal}`
      );
    }
    return partRows
      .map((p) => (typeof p.data === 'string' ? p.data : ''))
      .join('');
  };

  const writeParts = (
    partsTable: 'room_checkpoint_parts' | 'room_step_parts',
    keyCol: 'revision' | 'version',
    keyVal: number,
    serialized: string
  ): void => {
    const parts = splitUtf8SafeParts(serialized, maxCellBytes);
    for (let i = 0; i < parts.length; i += 1) {
      sql.exec(
        `INSERT INTO ${partsTable} (room_name, ${keyCol}, part_idx, data) VALUES (?, ?, ?, ?)`,
        roomName,
        keyVal,
        i,
        parts[i]
      );
    }
  };

  const decodeStepRows = (
    rows: Array<Record<string, SqlValue>>
  ): WireEnvelopeV4[] => {
    const out: WireEnvelopeV4[] = [];
    for (const row of rows) {
      if (typeof row.payload === 'string' && typeof row.revision === 'number') {
        out.push(
          JSON.parse(
            readChunked(
              row.payload,
              'room_step_parts',
              'revision',
              row.revision,
              'step'
            )
          ) as WireEnvelopeV4
        );
      }
    }
    return out;
  };

  const readStepsSinceSync = (
    targetRoom: string,
    sinceRevision: number
  ): readonly WireEnvelopeV4[] => {
    assertRoomMatch(targetRoom);
    if (
      typeof sinceRevision !== 'number' ||
      !Number.isSafeInteger(sinceRevision) ||
      sinceRevision < 0
    ) {
      throw new TypeError(
        `Invalid sinceRevision "${String(sinceRevision)}": expected non-negative integer`
      );
    }
    return decodeStepRows(
      sql
        .exec(
          'SELECT revision, payload FROM room_steps WHERE room_name = ? AND revision > ? ORDER BY revision ASC',
          roomName,
          sinceRevision
        )
        .toArray()
    );
  };

  const appendStepsSync = (
    envelopes: readonly WireEnvelopeV4[],
    allowInitialCompactedOffset: boolean,
    targetCheckpointVersion?: number
  ): void => {
    if (envelopes.length === 0) return;
    const maxVal = sql
      .exec(
        'SELECT COALESCE(MAX(revision), 0) AS max_rev FROM room_steps WHERE room_name = ?',
        roomName
      )
      .toArray()[0]?.max_rev;
    const maxCpVal = sql
      .exec(
        'SELECT COALESCE(MAX(version), 0) AS max_ver FROM room_checkpoints WHERE room_name = ?',
        roomName
      )
      .toArray()[0]?.max_ver;
    const currentMaxStepRev = typeof maxVal === 'number' ? maxVal : 0;
    const currentMaxCpVer = typeof maxCpVal === 'number' ? maxCpVal : 0;
    const currentMaxRev = Math.max(currentMaxStepRev, currentMaxCpVer);
    let expectedNextRev = currentMaxRev + 1;
    let seededInitialOffset = false;

    for (const env of envelopes) {
      assertValidStoredEnvelope(env);
      const rev = env.revision as number;
      const serialized = JSON.stringify(env);
      const existing = sql
        .exec(
          'SELECT actor_id, client_seq, payload FROM room_steps WHERE room_name = ? AND revision = ? LIMIT 1',
          roomName,
          rev
        )
        .toArray()[0];
      if (existing && typeof existing.payload === 'string') {
        let existingObj: unknown = null;
        try {
          existingObj = JSON.parse(
            readChunked(
              existing.payload,
              'room_step_parts',
              'revision',
              rev,
              'step'
            )
          );
        } catch {
          existingObj = null;
        }
        if (
          existing.actor_id === env.actorId &&
          existing.client_seq === env.clientSeq &&
          sameValue(existingObj, JSON.parse(serialized))
        ) {
          continue;
        }
        throw new Error(
          `Revision conflict: immutable revision ${rev} already committed in room "${roomName}"`
        );
      }
      if (
        allowInitialCompactedOffset &&
        currentMaxStepRev === 0 &&
        !seededInitialOffset
      ) {
        const lastRaw = envelopes.at(-1)?.revision;
        const lastRev =
          typeof lastRaw === 'number' && Number.isSafeInteger(lastRaw)
            ? lastRaw
            : rev;
        const canSeedOffset =
          currentMaxCpVer === 0
            ? rev >= 1
            : lastRev >= currentMaxCpVer &&
              (rev <= currentMaxCpVer + 1 ||
                (targetCheckpointVersion !== undefined &&
                  lastRev === targetCheckpointVersion));
        if (canSeedOffset) {
          expectedNextRev = rev;
          seededInitialOffset = true;
        }
      }
      if (rev !== expectedNextRev) {
        throw new Error(
          `Non-monotonic revision ${rev} in room "${roomName}": expected ${expectedNextRev}`
        );
      }
      expectedNextRev += 1;

      const chunked = utf8ByteLength(serialized) > maxCellBytes;
      sql.exec(
        'INSERT INTO room_steps (room_name, revision, actor_id, client_seq, timestamp, payload) VALUES (?, ?, ?, ?, ?, ?)',
        roomName,
        rev,
        env.actorId,
        env.clientSeq,
        env.timestamp,
        chunked ? CHUNKED_PAYLOAD_SENTINEL : serialized
      );
      if (chunked) writeParts('room_step_parts', 'revision', rev, serialized);
    }
  };

  const loadCheckpointSync = (): RoomCheckpoint | null => {
    const row = sql
      .exec(
        'SELECT version, at, payload FROM room_checkpoints WHERE room_name = ? ORDER BY version DESC LIMIT 1',
        roomName
      )
      .toArray()[0];
    if (
      !row ||
      typeof row.payload !== 'string' ||
      typeof row.version !== 'number'
    ) {
      return null;
    }
    const rawPayload = readChunked(
      row.payload,
      'room_checkpoint_parts',
      'version',
      row.version,
      'checkpoint'
    );
    return {
      at: typeof row.at === 'number' ? row.at : 0,
      document: cloneValue(JSON.parse(rawPayload) as DocumentValue),
      version: row.version,
    };
  };

  const saveCheckpointSync = (checkpoint: RoomCheckpoint): void => {
    if (
      typeof checkpoint.version !== 'number' ||
      !Number.isSafeInteger(checkpoint.version) ||
      checkpoint.version < 0
    ) {
      throw new TypeError(
        `Invalid checkpoint version ${String(checkpoint.version)}`
      );
    }
    const serialized = JSON.stringify(checkpoint.document);
    const at = Number.isFinite(checkpoint.at)
      ? Math.floor(checkpoint.at)
      : Date.now();
    const existingSame = sql
      .exec(
        'SELECT payload FROM room_checkpoints WHERE room_name = ? AND version = ? LIMIT 1',
        roomName,
        checkpoint.version
      )
      .toArray()[0];
    if (existingSame && typeof existingSame.payload === 'string') {
      let existingDoc: unknown = null;
      try {
        existingDoc = JSON.parse(
          readChunked(
            existingSame.payload,
            'room_checkpoint_parts',
            'version',
            checkpoint.version,
            'checkpoint'
          )
        );
      } catch {
        existingDoc = null;
      }
      if (sameValue(existingDoc, JSON.parse(serialized))) return;
      throw new Error(
        `Checkpoint conflict: version ${checkpoint.version} already persisted in room "${roomName}"`
      );
    }

    const maxVer = sql
      .exec(
        'SELECT MAX(version) AS max_ver FROM room_checkpoints WHERE room_name = ?',
        roomName
      )
      .toArray()[0]?.max_ver;
    if (typeof maxVer === 'number' && maxVer > checkpoint.version) return;

    sql.exec(
      'DELETE FROM room_checkpoint_parts WHERE room_name = ? AND version <= ?',
      roomName,
      checkpoint.version
    );
    sql.exec(
      'DELETE FROM room_checkpoints WHERE room_name = ? AND version < ?',
      roomName,
      checkpoint.version
    );
    const chunked = utf8ByteLength(serialized) > maxCellBytes;
    sql.exec(
      'INSERT OR REPLACE INTO room_checkpoints (room_name, version, at, payload) VALUES (?, ?, ?, ?)',
      roomName,
      checkpoint.version,
      at,
      chunked ? CHUNKED_PAYLOAD_SENTINEL : serialized
    );
    if (chunked) {
      writeParts(
        'room_checkpoint_parts',
        'version',
        checkpoint.version,
        serialized
      );
    }
  };

  const clearRoomImpl = (targetRoom: string): Promise<void> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      runAtomic(() => {
        sql.exec(
          'DELETE FROM room_checkpoint_parts WHERE room_name = ?',
          roomName
        );
        sql.exec('DELETE FROM room_checkpoints WHERE room_name = ?', roomName);
        sql.exec('DELETE FROM room_step_parts WHERE room_name = ?', roomName);
        sql.exec('DELETE FROM room_steps WHERE room_name = ?', roomName);
        if (
          sql
            .exec(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_sync_host_peer_grants' LIMIT 1"
            )
            .toArray().length > 0
        ) {
          sql.exec(
            'DELETE FROM "_sync_host_peer_grants" WHERE room_name = ?',
            roomName
          );
        }
        sql.exec('UPDATE room_meta SET epoch = NULL WHERE id = 0');
      });
    });

  const loadCheckpointImpl = (
    targetRoom: string
  ): Promise<RoomCheckpoint | null> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      return loadCheckpointSync();
    });

  const saveCheckpointImpl = (
    targetRoom: string,
    checkpoint: RoomCheckpoint
  ): Promise<void> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      runAtomic(() => saveCheckpointSync(checkpoint));
    });

  return {
    appendSteps: (targetRoom, envelopes) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        runAtomic(() => appendStepsSync(envelopes, false));
      }),
    clearRoom: clearRoomImpl,
    deleteRoom: clearRoomImpl,
    entries: (targetRoom, sinceRevision, throughVersion) =>
      asAsync(() => {
        const steps = readStepsSinceSync(targetRoom, sinceRevision ?? 0);
        const filtered =
          throughVersion !== undefined && Number.isFinite(throughVersion)
            ? steps.filter((env) => (env.revision ?? 0) <= throughVersion)
            : steps;
        return filtered.map((env) => ({
          at: env.timestamp,
          change: env,
          ...(env.entryMeta ? { entryMeta: cloneValue(env.entryMeta) } : {}),
          version: env.revision ?? 0,
          writer: env.actorId,
        }));
      }),
    loadCheckpoint: loadCheckpointImpl,
    loadRoom: (targetRoom) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        const cp = loadCheckpointSync();
        const recentDesc = sql
          .exec(
            'SELECT revision, payload FROM room_steps WHERE room_name = ? ORDER BY revision DESC LIMIT ?',
            roomName,
            DEFAULT_LOAD_LOG_WINDOW
          )
          .toArray();
        let steps = decodeStepRows(recentDesc.reverse());
        const cpVer = cp?.version ?? 0;
        const firstRev = steps[0]?.revision;
        if (firstRev !== undefined && firstRev > cpVer + 1) {
          const tail = decodeStepRows(
            sql
              .exec(
                'SELECT revision, payload FROM room_steps WHERE room_name = ? AND revision > ? AND revision < ? ORDER BY revision ASC',
                roomName,
                cpVer,
                firstRev
              )
              .toArray()
          );
          steps = [...tail, ...steps];
        }
        if (!cp && steps.length === 0) return null;
        const epochVal = sql
          .exec('SELECT epoch FROM room_meta WHERE id = 0')
          .toArray()[0]?.epoch;
        return {
          ...(cp ? { document: cp.document } : {}),
          ...(typeof epochVal === 'string' && epochVal.length > 0
            ? { epoch: epochVal }
            : {}),
          log: steps,
          revision: cpVer,
          room: targetRoom,
        };
      }),
    loadStepsSince: (targetRoom, sinceRevision) =>
      asAsync(() => readStepsSinceSync(targetRoom, sinceRevision)),
    peek: loadCheckpointImpl,
    roomName,
    saveCheckpoint: saveCheckpointImpl,
    saveRoom: (stored) =>
      asAsync(() => {
        assertRoomMatch(stored.room);
        runAtomic(() => {
          const maxRev = sql
            .exec(
              'SELECT COALESCE(MAX(revision), 0) AS max_rev FROM room_steps WHERE room_name = ?',
              roomName
            )
            .toArray()[0]?.max_rev;
          const currentMax = typeof maxRev === 'number' ? maxRev : 0;
          appendStepsSync(
            stored.log.filter(
              (env) =>
                typeof env.revision === 'number' && env.revision > currentMax
            ),
            true,
            stored.document !== undefined ? stored.revision : undefined
          );
          if (stored.document !== undefined) {
            saveCheckpointSync({
              at: Date.now(),
              document: stored.document,
              version: stored.revision,
            });
          }
          if (typeof stored.epoch === 'string' && stored.epoch.length > 0) {
            sql.exec(
              'UPDATE room_meta SET epoch = ? WHERE id = 0',
              stored.epoch
            );
          }
        });
      }),
  };
}
