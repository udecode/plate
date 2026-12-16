import { cloneValue, type DocumentValue, sameValue } from '../../core';
import {
  parseSyncUpgradeProtocol,
  type ServerAdmissionResult,
  type StoredRoom,
  type SyncAdmitCallOptions,
  type SyncGrant,
  type SyncServer,
  type SyncServerCallOptions,
  SyncServerRoom,
  type SyncServerRoomOptions,
  type SyncStorage,
} from '../server';
import { validateWireSteps, type WireEnvelopeV4 } from '../wire';

export {
  CloudflareSyncRoomAdapter,
  type DurableStorageLike,
} from './kv-adapter';
export * from './blind-relay';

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
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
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
    env.clientSeq < 0
  ) {
    throw new TypeError(
      'WireEnvelopeV4 requires a non-negative integer clientSeq'
    );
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
  if (typeof env.timestamp !== 'number' || !Number.isFinite(env.timestamp)) {
    throw new TypeError('WireEnvelopeV4 requires a finite timestamp');
  }
  if (env.encryptedPayload === undefined) {
    if (!Array.isArray(env.steps)) {
      throw new TypeError('Plaintext WireEnvelopeV4 requires a steps array');
    }
    validateWireSteps(env.steps);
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

  let savepointSeq = 0;
  const runAtomic = <T>(fn: () => T): T => {
    if (typeof storage.transactionSync === 'function') {
      return storage.transactionSync(fn);
    }
    savepointSeq += 1;
    const sp = `sp_room_${savepointSeq}`;
    sql.exec(`SAVEPOINT ${sp}`);
    try {
      const result = fn();
      sql.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (error) {
      try {
        sql.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        sql.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        // Ignore secondary rollback failure
      }
      throw error;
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
    if (partRows.length === 0) {
      throw new Error(
        `Corrupted chunked step payload for room "${roomName}" revision ${revision}`
      );
    }
    return partRows
      .map((p) => (typeof p.data === 'string' ? p.data : ''))
      .join('');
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
    const rows = sql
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

  const appendStepsImpl = (
    targetRoom: string,
    envelopes: readonly WireEnvelopeV4[]
  ): Promise<void> =>
    asAsync(() => {
      assertRoomMatch(targetRoom);
      if (envelopes.length === 0) return;
      runAtomic(() => {
        const maxRows = sql
          .exec(
            'SELECT COALESCE(MAX(revision), 0) AS max_rev FROM room_steps WHERE room_name = ?',
            roomName
          )
          .toArray();
        let expectedNextRev =
          (typeof maxRows[0]?.max_rev === 'number' ? maxRows[0].max_rev : 0) +
          1;

        for (const env of envelopes) {
          assertValidStoredEnvelope(env);
          const rev = env.revision as number;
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
            let existingObj: unknown;
            try {
              existingObj = JSON.parse(existingPayload);
            } catch {
              existingObj = null;
            }
            if (
              existing.actor_id === env.actorId &&
              existing.client_seq === env.clientSeq &&
              sameValue(existingObj, env)
            ) {
              continue;
            }
            throw new Error(
              `Revision conflict: immutable revision ${rev} already committed in room "${roomName}"`
            );
          }
          if (rev !== expectedNextRev) {
            throw new Error(
              `Non-monotonic revision ${rev} in room "${roomName}": expected ${expectedNextRev}`
            );
          }
          expectedNextRev += 1;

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
        }
      });
    });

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
      });
    });

  const loadCheckpointImpl = (
    targetRoom: string
  ): Promise<RoomCheckpoint | null> =>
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
        if (partRows.length === 0) {
          throw new Error(
            `Corrupted chunked checkpoint payload for room "${roomName}" version ${row.version}`
          );
        }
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
    });

  const saveCheckpointImpl = (
    targetRoom: string,
    checkpoint: RoomCheckpoint
  ): Promise<void> =>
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
        const sameRows = sql
          .exec(
            'SELECT payload FROM room_checkpoints WHERE room_name = ? AND version = ? LIMIT 1',
            roomName,
            checkpoint.version
          )
          .toArray();
        const existingSame = sameRows[0];
        if (existingSame && typeof existingSame.payload === 'string') {
          let existingRaw = existingSame.payload;
          if (existingRaw === CHUNKED_PAYLOAD_SENTINEL) {
            const partRows = sql
              .exec(
                'SELECT data FROM room_checkpoint_parts WHERE room_name = ? AND version = ? ORDER BY part_idx ASC',
                roomName,
                checkpoint.version
              )
              .toArray();
            existingRaw = partRows
              .map((p) => (typeof p.data === 'string' ? p.data : ''))
              .join('');
          }
          let existingDoc: unknown;
          try {
            existingDoc = JSON.parse(existingRaw);
          } catch {
            existingDoc = null;
          }
          if (sameValue(existingDoc, checkpoint.document)) {
            return;
          }
          throw new Error(
            `Checkpoint conflict: version ${checkpoint.version} already persisted in room "${roomName}"`
          );
        }

        const latestRows = sql
          .exec(
            'SELECT MAX(version) AS max_ver FROM room_checkpoints WHERE room_name = ?',
            roomName
          )
          .toArray();
        const maxVer = latestRows[0]?.max_ver;
        if (typeof maxVer === 'number' && maxVer > checkpoint.version) {
          return;
        }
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
        if (byteLength <= maxCellBytes) {
          sql.exec(
            'INSERT OR REPLACE INTO room_checkpoints (room_name, version, at, payload) VALUES (?, ?, ?, ?)',
            roomName,
            checkpoint.version,
            at,
            serialized
          );
        } else {
          sql.exec(
            'INSERT OR REPLACE INTO room_checkpoints (room_name, version, at, payload) VALUES (?, ?, ?, ?)',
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
    });

  return {
    appendSteps: appendStepsImpl,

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

    loadRoom: async (targetRoom) => {
      assertRoomMatch(targetRoom);
      const cp = await loadCheckpointImpl(targetRoom);
      const steps = readStepsSinceSync(targetRoom, cp?.version ?? 0);
      if (!cp && steps.length === 0) return null;
      const revision = steps.at(-1)?.revision ?? cp?.version ?? 0;
      return {
        document: cp?.document ?? { children: [] },
        log: steps,
        revision,
        room: targetRoom,
      };
    },

    loadStepsSince: (targetRoom, sinceRevision) =>
      asAsync(() => readStepsSinceSync(targetRoom, sinceRevision)),

    peek: loadCheckpointImpl,

    roomName,

    saveCheckpoint: saveCheckpointImpl,

    saveRoom: async (stored) => {
      assertRoomMatch(stored.room);
      const maxRows = sql
        .exec(
          'SELECT COALESCE(MAX(revision), 0) AS max_rev FROM room_steps WHERE room_name = ?',
          roomName
        )
        .toArray();
      const maxRev =
        typeof maxRows[0]?.max_rev === 'number' ? maxRows[0].max_rev : 0;
      const pendingSteps = stored.log.filter(
        (env) => typeof env.revision === 'number' && env.revision > maxRev
      );
      if (pendingSteps.length > 0) {
        await appendStepsImpl(stored.room, pendingSteps);
      }
      await saveCheckpointImpl(stored.room, {
        at: Date.now(),
        document: stored.document,
        version: stored.revision,
      });
    },
  };
}

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;
declare const WebSocketRequestResponsePair:
  | (new (
      request: string,
      response: string
    ) => Readonly<{ request: string; response: string }>)
  | undefined;

/** Options for `SyncRoomHost` alarm-driven outbox draining. */
export interface SyncRoomHostOptions<TServer = SyncServer> {
  readonly onOutboxPending?: (
    context: Readonly<{ room: string; server: TServer }>
  ) => Promise<void> | void;
}

type SyncRoomServerFactory<TServer> = (
  hooks: Readonly<Record<string, unknown>>
) => Readonly<{ server: TServer; storage?: SyncStorage }>;

interface SyncSocketAttachment {
  readonly actorId?: string;
  readonly grant?: SyncGrant;
  readonly peer: string;
  readonly token?: string;
  readonly version: 2;
}

interface SocketAuthState {
  actorId?: string;
  grant?: SyncGrant;
  readonly peerId: string;
  token?: string;
}

function isSyncGrantShape(value: unknown): value is SyncGrant {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.actor === 'string' &&
    rec.actor.length > 0 &&
    (rec.access === 'edit' || rec.access === 'read' || rec.access === 'suggest')
  );
}

/**
 * Runtime Durable Object base host for collaborative sync rooms.
 * Subclassed directly by Space/Paper (`class DocumentRoom extends SyncRoomHost<SyncServer<...>>`).
 */
export class SyncRoomHost<
  TServer extends Readonly<{
    admit?: SyncServer['admit'];
    connect?: SyncServer['connect'];
    disconnect?: SyncServer['disconnect'];
    getRoom?: SyncServer['getRoom'];
    listPeers?: SyncServer['listPeers'];
  }> = SyncServer,
> {
  readonly server: TServer;

  readonly #authBySocket = new Map<RoomSocket, SocketAuthState>();
  readonly #disconnectBySocket = new Map<RoomSocket, () => void>();
  readonly #onOutboxPending?: SyncRoomHostOptions<TServer>['onOutboxPending'];
  readonly #peerIdBySocket = new Map<RoomSocket, string>();
  #socketSeq = 0;
  readonly #state: RoomState;

  constructor(
    state: RoomState,
    serverOrFactory: TServer | SyncRoomServerFactory<TServer>,
    hostOptions?: SyncRoomHostOptions<TServer>
  ) {
    this.#state = state;
    this.#onOutboxPending = hostOptions?.onOutboxPending;

    if (typeof serverOrFactory === 'function') {
      const created = serverOrFactory({});
      this.server = created.server;
    } else {
      this.server = serverOrFactory;
    }

    if (
      typeof state?.setWebSocketAutoResponse === 'function' &&
      typeof WebSocketRequestResponsePair === 'function'
    ) {
      state.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair('ping', 'pong')
      );
    }

    const room = state?.id?.name ?? '';
    const existingSockets =
      typeof state?.getWebSockets === 'function' ? state.getWebSockets() : [];
    for (const socket of existingSockets) {
      const restored = this.#readSocketAuth(socket);
      if (room && restored) {
        this.#attachSocket(
          socket,
          room,
          restored.peerId,
          restored.token ?? null,
          restored.grant
        );
      }
    }
  }

  #persistAttachment(socket: RoomSocket, auth: SocketAuthState): void {
    try {
      const payload: SyncSocketAttachment = {
        ...(auth.actorId !== undefined ? { actorId: auth.actorId } : {}),
        ...(auth.grant !== undefined ? { grant: auth.grant } : {}),
        peer: auth.peerId,
        ...(auth.token !== undefined ? { token: auth.token } : {}),
        version: 2,
      };
      socket.serializeAttachment(payload);
    } catch {
      // Ignore attachment failures in minimal mock sockets.
    }
  }

  #readSocketAuth(socket: RoomSocket): SocketAuthState | null {
    const cached = this.#authBySocket.get(socket);
    if (cached) return cached;
    const raw = socket.deserializeAttachment?.() as
      | Partial<SyncSocketAttachment>
      | null
      | undefined;
    if (!raw || typeof raw !== 'object' || typeof raw.peer !== 'string') {
      return null;
    }
    const grant = isSyncGrantShape(raw.grant) ? raw.grant : undefined;
    const actorId =
      typeof raw.actorId === 'string' && raw.actorId.length > 0
        ? raw.actorId
        : grant?.actor;
    const restored: SocketAuthState = {
      ...(actorId !== undefined ? { actorId } : {}),
      ...(grant !== undefined ? { grant } : {}),
      peerId: raw.peer,
      ...(typeof raw.token === 'string' && raw.token.length > 0
        ? { token: raw.token }
        : {}),
    };
    this.#authBySocket.set(socket, restored);
    return restored;
  }

  #syncSocketGrant(socket: RoomSocket, room: string): SocketAuthState | null {
    const auth = this.#readSocketAuth(socket);
    if (!auth) return null;
    if (typeof this.server?.listPeers === 'function') {
      const peer = this.server
        .listPeers(room)
        .find((p) => p.peerId === auth.peerId || p.id === auth.peerId);
      if (peer && isSyncGrantShape(peer.grant)) {
        const nextActorId = peer.grant.actor || peer.actor;
        const changed =
          auth.actorId !== nextActorId || !sameValue(auth.grant, peer.grant);
        auth.grant = peer.grant;
        auth.actorId = nextActorId;
        if (changed) {
          this.#persistAttachment(socket, auth);
        }
      }
    }
    return auth;
  }

  #attachSocket(
    socket: RoomSocket,
    room: string,
    peerId: string,
    token?: string | null,
    grant?: SyncGrant
  ): void {
    this.#peerIdBySocket.set(socket, peerId);
    const existing = this.#authBySocket.get(socket);
    const auth: SocketAuthState = existing ?? {
      ...(grant?.actor ? { actorId: grant.actor } : {}),
      ...(grant ? { grant } : {}),
      peerId,
      ...(token ? { token } : {}),
    };
    if (token && !auth.token) auth.token = token;
    if (grant && !auth.grant) {
      auth.grant = grant;
      auth.actorId ??= grant.actor;
    }
    this.#authBySocket.set(socket, auth);
    if (typeof this.server?.connect !== 'function') return;
    const disconnect = this.server.connect({
      close: () => {
        this.#authBySocket.delete(socket);
        this.#disconnectBySocket.delete(socket);
        this.#peerIdBySocket.delete(socket);
        try {
          socket.close();
        } catch {
          // Ignore already-closed sockets.
        }
      },
      ...(auth.grant ? { grant: auth.grant } : {}),
      id: peerId,
      room,
      send: (msg) => {
        try {
          socket.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
        } catch {
          this.#dropSocket(socket);
        }
      },
      ...(auth.token ? { token: auth.token } : {}),
    });
    this.#disconnectBySocket.set(socket, disconnect);
    this.#syncSocketGrant(socket, room);
  }

  #dropSocket(socket: RoomSocket): void {
    const disconnect = this.#disconnectBySocket.get(socket);
    this.#authBySocket.delete(socket);
    this.#disconnectBySocket.delete(socket);
    this.#peerIdBySocket.delete(socket);
    if (disconnect) {
      try {
        disconnect();
      } catch {
        // Ignore disconnect callback errors.
      }
    }
  }

  async alarm(): Promise<void> {
    const room = this.#state?.id?.name;
    if (room && this.#onOutboxPending) {
      await this.#onOutboxPending({ room, server: this.server });
    }
  }

  fetch(request: Request): Response | Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 426 });
    }
    const room = this.#state?.id?.name;
    if (!room) {
      return new Response(null, { status: 400 });
    }

    const parsed = parseSyncUpgradeProtocol(
      request.headers.get('sec-websocket-protocol')
    );
    const authHeader = request.headers.get('authorization');
    const token =
      parsed.token ??
      (authHeader?.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim() || null
        : null);
    if (typeof WebSocketPair !== 'function') {
      return new Response('WebSocketPair unavailable', { status: 501 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const socket = pair[1];
    this.#socketSeq += 1;
    const peerId = `peer_${this.#socketSeq}`;

    this.#state.acceptWebSocket(socket);
    const auth: SocketAuthState = {
      peerId,
      ...(token ? { token } : {}),
    };
    this.#authBySocket.set(socket, auth);
    this.#persistAttachment(socket, auth);
    this.#attachSocket(socket, room, peerId, token);

    const headers: Record<string, string> = {};
    if (parsed.protocol) {
      headers['Sec-WebSocket-Protocol'] = parsed.protocol;
    }
    const init: ResponseInit & { webSocket: unknown } = {
      headers,
      status: 101,
      webSocket: client,
    };
    return new Response(null, init);
  }

  async webSocketMessage(
    socket: RoomSocket,
    data: ArrayBuffer | string
  ): Promise<void> {
    if (typeof data !== 'string') return;
    if (data === 'ping') {
      socket.send('pong');
      return;
    }
    const room = this.#state?.id?.name;
    if (!room || typeof this.server?.admit !== 'function') return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const msg = parsed as Record<string, unknown>;
    if (msg.version === 4 && typeof msg.actorId === 'string') {
      const auth = this.#syncSocketGrant(socket, room);
      const boundActorId = auth?.actorId ?? auth?.grant?.actor;
      if (boundActorId !== undefined && msg.actorId !== boundActorId) {
        const currentRev =
          typeof this.server.getRoom === 'function'
            ? this.server.getRoom(room).getRevision()
            : 0;
        socket.send(
          JSON.stringify({
            result: {
              accepted: false,
              reason: 'actor-mismatch',
              revision: currentRev,
            },
            type: 'ack',
          })
        );
        return;
      }

      const callOpts: SyncServerCallOptions = {
        ...(boundActorId !== undefined ? { actorId: boundActorId } : {}),
        ...(auth?.grant !== undefined ? { grant: auth.grant } : {}),
        room,
        ...(auth?.token !== undefined ? { token: auth.token } : {}),
      };
      const res = await this.server.admit(
        room,
        msg as unknown as WireEnvelopeV4,
        callOpts
      );
      this.#syncSocketGrant(socket, room);
      socket.send(JSON.stringify({ result: res, type: 'ack' }));
    }
  }

  webSocketClose(socket: RoomSocket): void {
    try {
      socket.close();
    } catch {
      // Ignore already-closed sockets.
    }
    this.#dropSocket(socket);
  }

  webSocketError(socket: RoomSocket): void {
    this.#dropSocket(socket);
  }
}

/** Options accepted by `syncRoom` for a Cloudflare Durable Object room controller. */
export interface SyncRoomOptions extends SyncServerRoomOptions {
  readonly initialDocument?: DocumentValue;
  readonly roomName?: string;
  readonly state: RoomState;
  readonly storage?: SqliteRoomStorage;
}

/** Durable Object room facade binding `SyncServerRoom` to `sqliteStorage`. */
export interface SyncRoomHandle {
  readonly admit: (
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ) => Promise<ServerAdmissionResult>;
  readonly getSnapshot: (
    options?: SyncAdmitCallOptions
  ) => Promise<{ readonly revision: number; readonly value: DocumentValue }>;
  readonly roomName: string;
  readonly saveCheckpoint: () => Promise<void>;
  readonly storage: SqliteRoomStorage;
}

/** Creates a Cloudflare Durable Object sync room backed by `SyncServerRoom` and `sqliteStorage`. */
export function syncRoom(options: SyncRoomOptions): SyncRoomHandle {
  const roomName = options.roomName ?? options.state.id.name ?? '';
  assertValidRoomName(roomName);
  const store =
    options.storage ?? sqliteStorage(roomName, options.state.storage);
  const fallback: DocumentValue = options.initialDocument ?? { children: [] };
  let room: SyncServerRoom | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = queue.then(fn);
    queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

  const ensureLoaded = async (): Promise<SyncServerRoom> => {
    if (room) return room;
    const cp = await store.loadCheckpoint(roomName);
    const tail = await store.loadStepsSince(roomName, cp?.version ?? 0);
    room = new SyncServerRoom(cp?.document ?? fallback, {
      ...options,
      initialLog: tail,
      initialRevision: cp?.version ?? 0,
      room: roomName,
    });
    return room;
  };

  return {
    admit: (envelope, callOptions) =>
      enqueue(async () => {
        const active = await ensureLoaded();
        const prevRev = active.getRevision();
        const res = await active.admitAsync(envelope, callOptions);
        if (res.accepted && res.committed && active.getRevision() !== prevRev) {
          try {
            await store.appendSteps(roomName, [res.committed]);
          } catch (error) {
            room = null;
            throw error;
          }
        }
        return res;
      }),
    getSnapshot: (callOptions) =>
      enqueue(async () => {
        const active = await ensureLoaded();
        return active.getSnapshot(callOptions);
      }),
    roomName,
    saveCheckpoint: () =>
      enqueue(async () => {
        const active = await ensureLoaded();
        const persisted = active.getPersistedState();
        await store.saveCheckpoint(roomName, {
          at: Date.now(),
          document: persisted.value,
          version: persisted.revision,
        });
      }),
    storage: store,
  };
}
