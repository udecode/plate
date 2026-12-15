import { cloneValue, type DocumentValue } from '../../core';
import { SyncServerRoom, type SyncServerRoomOptions } from '../server';
import type { WireEnvelopeV4 } from '../wire';

export {
  CloudflareSyncRoomAdapter,
  type DurableStorageLike,
} from './kv-adapter';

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
    ): {
      toArray(): Array<Record<string, SqlValue>>;
    };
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

/** Persisted step log entry returned by `sqliteStorage.entries()` (compatible with both `SyncStorage` and `SyncServerRoom.initialLog`). */
export interface SqliteStorageLogEntry {
  readonly actorId: string;
  readonly baseRevision: number;
  readonly change: Readonly<{
    actorId: string;
    clientSeq: number;
    encryptedPayload?: string;
    steps: WireEnvelopeV4['steps'];
    timestamp: number;
  }>;
  readonly clientBaseRevision?: number;
  readonly clientSeq: number;
  readonly encryptedPayload?: string;
  readonly entryMeta?: Readonly<Record<string, unknown>>;
  readonly originalSteps?: WireEnvelopeV4['steps'];
  readonly revision: number;
  readonly steps: WireEnvelopeV4['steps'];
  readonly timestamp: number;
  /** Sequential document version (1, 2, 3...) matching SyncStorage audit contract. */
  readonly version: number;
  /** Wire envelope protocol version (4). */
  readonly wireVersion: 4;
}

/** Room-isolated SQLite checkpoint and step log persistence for Cloudflare Durable Objects. */
export interface SqliteRoomStorage {
  readonly appendSteps: (
    roomName: string,
    envelopes: readonly WireEnvelopeV4[]
  ) => Promise<void>;
  readonly clearRoom: (roomName: string) => Promise<void>;
  readonly entries: (
    roomName: string,
    sinceRevision?: number,
    throughRevision?: number
  ) => Promise<readonly SqliteStorageLogEntry[]>;
  readonly loadCheckpoint: (roomName: string) => Promise<RoomCheckpoint | null>;
  readonly loadStepsSince: (
    roomName: string,
    sinceRevision: number
  ) => Promise<readonly WireEnvelopeV4[]>;
  readonly roomName: string;
  readonly saveCheckpoint: (
    roomName: string,
    checkpoint: RoomCheckpoint
  ) => Promise<void>;
}

/** Hibernatable Durable Object room host returned by `syncRoom()`. */
export interface SyncRoomHost {
  readonly attachSocket: (socket: RoomSocket, attachment?: unknown) => void;
  readonly getRoom: () => SyncServerRoom;
  readonly load: () => Promise<SyncServerRoom>;
  readonly roomName: string;
  readonly saveCheckpoint: () => Promise<RoomCheckpoint>;
  readonly storage: SqliteRoomStorage;
}

/** Options accepted by `syncRoom()`. */
export interface SyncRoomOptions extends SyncServerRoomOptions {
  readonly initialValue?: DocumentValue;
  readonly maxCellBytes?: number;
  readonly roomName?: string;
}

const MAX_ROOM_NAME_LEN = 256;
const DO_SQLITE_PART_BYTES = 1_500_000;
const CHUNKED_PAYLOAD_SENTINEL = '__chunked_parts__';
const textEncoder =
  typeof TextEncoder === 'function' ? new TextEncoder() : null;

function utf8ByteLength(text: string): number {
  if (textEncoder) return textEncoder.encode(text).byteLength;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x8_00) bytes += 2;
    else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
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

function assertValidRoomName(roomName: string): void {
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

/**
 * Creates a room-isolated Cloudflare Durable Object SQLite storage adapter
 * persisting chunked document checkpoints and immutable ordered WireEnvelopeV4
 * step logs across cold restarts while failing closed on foreign room names.
 */
export function sqliteStorage(
  roomName: string,
  storage: RoomStorage,
  options?: { readonly maxCellBytes?: number }
): SqliteRoomStorage {
  assertValidRoomName(roomName);
  const { sql } = storage;
  const maxCellBytes = Math.max(
    1024,
    Math.min(
      DO_SQLITE_PART_BYTES,
      options?.maxCellBytes ?? DO_SQLITE_PART_BYTES
    )
  );

  let manualTxDepth = 0;
  const runAtomic = <T>(fn: () => T): T => {
    if (typeof storage.transactionSync === 'function') {
      return storage.transactionSync(fn);
    }
    if (manualTxDepth > 0) {
      return fn();
    }
    manualTxDepth += 1;
    sql.exec('BEGIN');
    try {
      const result = fn();
      sql.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        sql.exec('ROLLBACK');
      } catch {
        // Ignore secondary rollback failure
      }
      throw error;
    } finally {
      manualTxDepth -= 1;
    }
  };

  runAtomic(() => {
    sql.exec(
      'CREATE TABLE IF NOT EXISTS room_meta (id INTEGER PRIMARY KEY CHECK (id = 0), room_name TEXT NOT NULL)'
    );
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

  const asAsync = <T>(fn: () => T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      try {
        resolve(fn());
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });

  const readStepPayload = (revision: number, rawPayload: string): string => {
    if (rawPayload !== CHUNKED_PAYLOAD_SENTINEL) return rawPayload;
    const partRows = sql
      .exec(
        'SELECT data FROM room_step_parts WHERE room_name = ? AND revision = ? ORDER BY part_idx ASC',
        roomName,
        revision
      )
      .toArray();
    return partRows
      .map((p) => (typeof p.data === 'string' ? p.data : ''))
      .join('');
  };

  const readStepsSinceSync = (
    targetRoom: string,
    sinceRevision: number,
    throughRevision?: number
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
    if (
      throughRevision !== undefined &&
      (typeof throughRevision !== 'number' ||
        !Number.isSafeInteger(throughRevision) ||
        throughRevision < 0)
    ) {
      throw new TypeError(
        `Invalid throughRevision "${String(throughRevision)}": expected non-negative integer`
      );
    }
    const rows =
      throughRevision !== undefined
        ? sql
            .exec(
              'SELECT revision, payload FROM room_steps WHERE room_name = ? AND revision > ? AND revision <= ? ORDER BY revision ASC',
              roomName,
              sinceRevision,
              throughRevision
            )
            .toArray()
        : sql
            .exec(
              'SELECT revision, payload FROM room_steps WHERE room_name = ? AND revision > ? ORDER BY revision ASC',
              roomName,
              sinceRevision
            )
            .toArray();
    const out: WireEnvelopeV4[] = [];
    for (const row of rows) {
      if (typeof row.payload === 'string' && typeof row.revision === 'number') {
        const full = readStepPayload(row.revision, row.payload);
        out.push(JSON.parse(full) as WireEnvelopeV4);
      }
    }
    return out;
  };

  const toStorageLogEntry = (env: WireEnvelopeV4): SqliteStorageLogEntry => {
    const rev = env.revision ?? 0;
    return {
      actorId: env.actorId,
      baseRevision: env.baseRevision,
      change: {
        actorId: env.actorId,
        clientSeq: env.clientSeq,
        ...(env.encryptedPayload !== undefined
          ? { encryptedPayload: env.encryptedPayload }
          : {}),
        steps: env.steps,
        timestamp: env.timestamp,
      },
      ...(env.clientBaseRevision !== undefined
        ? { clientBaseRevision: env.clientBaseRevision }
        : {}),
      clientSeq: env.clientSeq,
      ...(env.encryptedPayload !== undefined
        ? { encryptedPayload: env.encryptedPayload }
        : {}),
      ...(env.entryMeta !== undefined ? { entryMeta: env.entryMeta } : {}),
      ...(env.originalSteps !== undefined
        ? { originalSteps: env.originalSteps }
        : {}),
      revision: rev,
      steps: env.steps,
      timestamp: env.timestamp,
      version: rev,
      wireVersion: 4,
    };
  };

  return {
    appendSteps: (targetRoom, envelopes) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        if (envelopes.length === 0) return;
        runAtomic(() => {
          const maxRows = sql
            .exec(
              'SELECT MAX(revision) AS max_rev FROM room_steps WHERE room_name = ?',
              roomName
            )
            .toArray();
          let maxRev =
            typeof maxRows[0]?.max_rev === 'number' ? maxRows[0].max_rev : 0;

          for (const env of envelopes) {
            const rev = env.revision;
            if (
              typeof rev !== 'number' ||
              !Number.isSafeInteger(rev) ||
              rev <= 0
            ) {
              throw new TypeError(
                `WireEnvelopeV4 requires a positive integer revision, got ${String(rev)}`
              );
            }
            const serialized = JSON.stringify(env);
            const existingRows = sql
              .exec(
                'SELECT actor_id, client_seq, payload FROM room_steps WHERE room_name = ? AND revision = ? LIMIT 1',
                roomName,
                rev
              )
              .toArray();
            const existing = existingRows[0];
            if (existing && typeof existing.payload === 'string') {
              const existingPayload = readStepPayload(rev, existing.payload);
              if (
                existing.actor_id === env.actorId &&
                existing.client_seq === env.clientSeq &&
                existingPayload === serialized
              ) {
                continue;
              }
              throw new Error(
                `Revision conflict: immutable revision ${rev} already committed in room "${roomName}"`
              );
            }

            if (maxRev > 0 && rev !== maxRev + 1) {
              throw new Error(
                `Non-monotonic revision ${rev}: expected ${maxRev + 1} in room "${roomName}"`
              );
            }

            const byteLength = utf8ByteLength(serialized);
            if (byteLength <= maxCellBytes) {
              sql.exec(
                'INSERT INTO room_steps (room_name, revision, actor_id, client_seq, timestamp, payload) VALUES (?, ?, ?, ?, ?, ?)',
                roomName,
                rev,
                env.actorId,
                env.clientSeq,
                env.timestamp,
                serialized
              );
            } else {
              sql.exec(
                'INSERT INTO room_steps (room_name, revision, actor_id, client_seq, timestamp, payload) VALUES (?, ?, ?, ?, ?, ?)',
                roomName,
                rev,
                env.actorId,
                env.clientSeq,
                env.timestamp,
                CHUNKED_PAYLOAD_SENTINEL
              );
              const parts = splitUtf8SafeParts(serialized, maxCellBytes);
              for (let i = 0; i < parts.length; i += 1) {
                sql.exec(
                  'INSERT INTO room_step_parts (room_name, revision, part_idx, data) VALUES (?, ?, ?, ?)',
                  roomName,
                  rev,
                  i,
                  parts[i]
                );
              }
            }
            maxRev = rev;
          }
        });
      }),

    clearRoom: (targetRoom) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        runAtomic(() => {
          sql.exec(
            'DELETE FROM room_checkpoint_parts WHERE room_name = ?',
            roomName
          );
          sql.exec(
            'DELETE FROM room_checkpoints WHERE room_name = ?',
            roomName
          );
          sql.exec('DELETE FROM room_step_parts WHERE room_name = ?', roomName);
          sql.exec('DELETE FROM room_steps WHERE room_name = ?', roomName);
        });
      }),

    entries: (targetRoom, sinceRevision, throughRevision) =>
      asAsync(() =>
        readStepsSinceSync(targetRoom, sinceRevision ?? 0, throughRevision).map(
          toStorageLogEntry
        )
      ),

    loadCheckpoint: (targetRoom) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        const rows = sql
          .exec(
            'SELECT version, at, payload FROM room_checkpoints WHERE room_name = ? ORDER BY version DESC LIMIT 1',
            roomName
          )
          .toArray();
        const row = rows[0];
        if (
          !row ||
          typeof row.payload !== 'string' ||
          typeof row.version !== 'number'
        ) {
          return null;
        }
        let rawPayload = row.payload;
        if (rawPayload === CHUNKED_PAYLOAD_SENTINEL) {
          const partRows = sql
            .exec(
              'SELECT data FROM room_checkpoint_parts WHERE room_name = ? AND version = ? ORDER BY part_idx ASC',
              roomName,
              row.version
            )
            .toArray();
          if (partRows.length === 0) return null;
          rawPayload = partRows
            .map((p) => (typeof p.data === 'string' ? p.data : ''))
            .join('');
        }
        const parsedDoc = JSON.parse(rawPayload) as DocumentValue;
        return {
          at: typeof row.at === 'number' ? row.at : 0,
          document: cloneValue(parsedDoc),
          version: row.version,
        };
      }),

    loadStepsSince: (targetRoom, sinceRevision) =>
      asAsync(() => readStepsSinceSync(targetRoom, sinceRevision)),

    roomName,

    saveCheckpoint: (targetRoom, checkpoint) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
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
        const byteLength = utf8ByteLength(serialized);
        runAtomic(() => {
          const existingRows = sql
            .exec(
              'SELECT payload FROM room_checkpoints WHERE room_name = ? AND version = ? LIMIT 1',
              roomName,
              checkpoint.version
            )
            .toArray();
          const existingRow = existingRows[0];
          if (existingRow && typeof existingRow.payload === 'string') {
            let existingPayload = existingRow.payload;
            if (existingPayload === CHUNKED_PAYLOAD_SENTINEL) {
              const partRows = sql
                .exec(
                  'SELECT data FROM room_checkpoint_parts WHERE room_name = ? AND version = ? ORDER BY part_idx ASC',
                  roomName,
                  checkpoint.version
                )
                .toArray();
              existingPayload = partRows
                .map((p) => (typeof p.data === 'string' ? p.data : ''))
                .join('');
            }
            if (existingPayload === serialized) {
              return;
            }
            throw new Error(
              `Checkpoint conflict: version ${checkpoint.version} already exists in room "${roomName}"`
            );
          }

          sql.exec(
            'DELETE FROM room_checkpoint_parts WHERE room_name = ? AND version < ?',
            roomName,
            checkpoint.version
          );
          sql.exec(
            'DELETE FROM room_checkpoints WHERE room_name = ? AND version < ?',
            roomName,
            checkpoint.version
          );
          if (byteLength <= maxCellBytes) {
            sql.exec(
              'INSERT INTO room_checkpoints (room_name, version, at, payload) VALUES (?, ?, ?, ?)',
              roomName,
              checkpoint.version,
              at,
              serialized
            );
          } else {
            sql.exec(
              'INSERT INTO room_checkpoints (room_name, version, at, payload) VALUES (?, ?, ?, ?)',
              roomName,
              checkpoint.version,
              at,
              CHUNKED_PAYLOAD_SENTINEL
            );
            const parts = splitUtf8SafeParts(serialized, maxCellBytes);
            for (let i = 0; i < parts.length; i += 1) {
              sql.exec(
                'INSERT INTO room_checkpoint_parts (room_name, version, part_idx, data) VALUES (?, ?, ?, ?)',
                roomName,
                checkpoint.version,
                i,
                parts[i]
              );
            }
          }
        });
      }),
  };
}

/**
 * Creates a hibernatable Cloudflare Durable Object sync room host combining
 * `sqliteStorage` and `SyncServerRoom`.
 */
export function syncRoom(
  state: RoomState,
  options: SyncRoomOptions = {}
): SyncRoomHost {
  const roomName = options.roomName ?? options.room ?? state.id.name ?? 'room';
  const storage = sqliteStorage(roomName, state.storage, {
    maxCellBytes: options.maxCellBytes,
  });
  let room = new SyncServerRoom(options.initialValue ?? { children: [] }, {
    ...options,
    room: roomName,
  });

  return {
    attachSocket: (socket, attachment) => {
      state.acceptWebSocket(socket);
      if (attachment !== undefined) {
        socket.serializeAttachment(attachment);
      }
    },
    getRoom: () => room,
    load: async () => {
      const cp = await storage.loadCheckpoint(roomName);
      const baseRev = cp?.version ?? 0;
      const tail = await storage.loadStepsSince(roomName, baseRev);
      room = new SyncServerRoom(
        cp?.document ?? options.initialValue ?? { children: [] },
        {
          ...options,
          initialLog: tail,
          initialRevision: baseRev,
          room: roomName,
        }
      );
      return room;
    },
    roomName,
    saveCheckpoint: async () => {
      const persisted = room.getPersistedState();
      const cp: RoomCheckpoint = {
        at: Date.now(),
        document: persisted.value,
        version: persisted.revision,
      };
      await storage.saveCheckpoint(roomName, cp);
      return cp;
    },
    storage,
  };
}
