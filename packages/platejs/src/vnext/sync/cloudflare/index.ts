import { cloneValue, type DocumentValue } from '../../core';
import {
  type PersistedSyncRoomState,
  type ServerAdmissionResult,
  SyncServerRoom,
} from '../server';
import type { WireEnvelopeV4 } from '../wire';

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

/** Room-isolated SQLite checkpoint and step log persistence for Cloudflare Durable Objects. */
export interface SqliteRoomStorage {
  readonly appendSteps: (
    roomName: string,
    envelopes: readonly WireEnvelopeV4[]
  ) => Promise<void>;
  readonly clearRoom: (roomName: string) => Promise<void>;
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

const MAX_ROOM_NAME_LEN = 256;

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
 * persisting document checkpoints and ordered WireEnvelopeV4 step logs across
 * cold restarts and hibernation while failing closed on foreign room names.
 */
export function sqliteStorage(
  roomName: string,
  storage: RoomStorage
): SqliteRoomStorage {
  assertValidRoomName(roomName);
  const { sql } = storage;

  sql.exec(
    'CREATE TABLE IF NOT EXISTS room_meta (id INTEGER PRIMARY KEY CHECK (id = 0), room_name TEXT NOT NULL)'
  );
  sql.exec(
    'CREATE TABLE IF NOT EXISTS room_checkpoints (room_name TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_name, version))'
  );
  sql.exec(
    'CREATE TABLE IF NOT EXISTS room_steps (room_name TEXT NOT NULL, revision INTEGER NOT NULL, actor_id TEXT NOT NULL, client_seq INTEGER NOT NULL, timestamp INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_name, revision))'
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

  const assertRoomMatch = (targetRoom: string): void => {
    if (targetRoom !== roomName) {
      throw new Error(
        `Room isolation violation: storage bound to "${roomName}", refused "${String(targetRoom)}"`
      );
    }
  };

  const runAtomic = <T>(fn: () => T): T =>
    typeof storage.transactionSync === 'function'
      ? storage.transactionSync(fn)
      : fn();

  const asAsync = <T>(fn: () => T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      try {
        resolve(fn());
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });

  return {
    appendSteps: (targetRoom, envelopes) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        if (envelopes.length === 0) return;
        runAtomic(() => {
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
            sql.exec(
              'INSERT OR REPLACE INTO room_steps (room_name, revision, actor_id, client_seq, timestamp, payload) VALUES (?, ?, ?, ?, ?, ?)',
              roomName,
              rev,
              env.actorId,
              env.clientSeq,
              env.timestamp,
              JSON.stringify(env)
            );
          }
        });
      }),

    clearRoom: (targetRoom) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        runAtomic(() => {
          sql.exec(
            'DELETE FROM room_checkpoints WHERE room_name = ?',
            roomName
          );
          sql.exec('DELETE FROM room_steps WHERE room_name = ?', roomName);
        });
      }),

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
        if (!row || typeof row.payload !== 'string') return null;
        const parsedDoc = JSON.parse(row.payload) as DocumentValue;
        return {
          at: typeof row.at === 'number' ? row.at : 0,
          document: cloneValue(parsedDoc),
          version: typeof row.version === 'number' ? row.version : 0,
        };
      }),

    loadStepsSince: (targetRoom, sinceRevision) =>
      asAsync(() => {
        assertRoomMatch(targetRoom);
        const floor = Number.isSafeInteger(sinceRevision) ? sinceRevision : 0;
        const rows = sql
          .exec(
            'SELECT payload FROM room_steps WHERE room_name = ? AND revision > ? ORDER BY revision ASC',
            roomName,
            floor
          )
          .toArray();
        const out: WireEnvelopeV4[] = [];
        for (const row of rows) {
          if (typeof row.payload === 'string') {
            out.push(JSON.parse(row.payload) as WireEnvelopeV4);
          }
        }
        return out;
      }),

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
        runAtomic(() => {
          sql.exec(
            'INSERT OR REPLACE INTO room_checkpoints (room_name, version, at, payload) VALUES (?, ?, ?, ?)',
            roomName,
            checkpoint.version,
            at,
            serialized
          );
        });
      }),
  };
}

export interface DurableStorageLike {
  readonly delete?: (key: string) => Promise<boolean | void>;
  readonly get: <T>(key: string) => Promise<T | undefined>;
  readonly put: (key: string, value: unknown) => Promise<void>;
}

interface ChunkedRoomMetaV2 {
  readonly chunkCount: number;
  readonly revision: number;
  readonly version: 2;
}

interface ChunkedRoomMetaV3 {
  readonly chunkCount: number;
  readonly generation: number;
  readonly revision: number;
  readonly version: 3;
}

type ChunkedRoomMeta = ChunkedRoomMetaV2 | ChunkedRoomMetaV3;

const MAX_CHUNK_JSON_BYTES = 48 * 1024;

/**
 * DOM-free & React-free Cloudflare Durable Object sync adapter over SyncServerRoom.
 * Serializes ALL reads and writes through a single promise queue so reads never
 * observe uncommitted phantom state while storage.put is in-flight, and commits
 * generation-keyed snapshots and bounded KV log chunks (< 48 KiB) atomically via metaKey.
 */
export class CloudflareSyncRoomAdapter {
  private generation = 0;
  private lastChunkCount = 0;
  private loadPromise: Promise<SyncServerRoom> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private room: SyncServerRoom | null = null;
  private readonly storage: DurableStorageLike;
  private readonly storageKey: string;

  constructor(storage: DurableStorageLike, storageKey = 'editor:sync:room') {
    this.storage = storage;
    this.storageKey = storageKey;
  }

  private metaKey(): string {
    return `${this.storageKey}:meta`;
  }

  private snapKey(generation?: number): string {
    return generation === undefined
      ? `${this.storageKey}:snap`
      : `${this.storageKey}:g${generation}:snap`;
  }

  private logChunkKey(index: number, generation?: number): string {
    return generation === undefined
      ? `${this.storageKey}:log:${index}`
      : `${this.storageKey}:log:g${generation}:${index}`;
  }

  /** Drops the in-memory room cache (simulates DO hibernation or crash recovery). */
  resetCache(): void {
    this.room = null;
    this.loadPromise = null;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.queue.then(fn);
    this.queue = task.then(
      () => {},
      () => {}
    );
    return task;
  }

  private async loadInternal(fallback: DocumentValue): Promise<SyncServerRoom> {
    if (this.room) return this.room;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        try {
          const meta = await this.storage.get<ChunkedRoomMeta>(this.metaKey());
          if (meta && (meta.version === 2 || meta.version === 3)) {
            const gen = meta.version === 3 ? meta.generation : undefined;
            const snap = await this.storage.get<DocumentValue>(
              this.snapKey(gen)
            );
            const chunkIndices: number[] = [];
            for (let i = 0; i < meta.chunkCount; i += 1) chunkIndices.push(i);
            const chunks = await Promise.all(
              chunkIndices.map((idx) =>
                this.storage.get<readonly WireEnvelopeV4[]>(
                  this.logChunkKey(idx, gen)
                )
              )
            );
            const log: WireEnvelopeV4[] = [];
            for (const chunk of chunks) {
              if (Array.isArray(chunk)) log.push(...chunk);
            }
            const room = new SyncServerRoom(snap ?? fallback, {
              initialLog: log,
              initialRevision: meta.revision,
            });
            this.generation = meta.version === 3 ? meta.generation : 0;
            this.lastChunkCount = meta.chunkCount;
            this.room = room;
            return room;
          }

          // Back-compat read of legacy single-key room state
          const saved = await this.storage.get<PersistedSyncRoomState>(
            this.storageKey
          );
          const room = new SyncServerRoom(saved?.value ?? fallback, {
            initialLog: saved?.log,
            initialRevision: saved?.revision,
          });
          this.generation = 0;
          this.lastChunkCount = 0;
          this.room = room;
          return room;
        } catch (error) {
          this.loadPromise = null;
          throw error;
        }
      })();
    }
    return this.loadPromise;
  }

  private async persistChunked(state: PersistedSyncRoomState): Promise<void> {
    const chunks: WireEnvelopeV4[][] = [];
    let current: WireEnvelopeV4[] = [];
    let currentBytes = 2;

    for (const env of state.log) {
      const size = JSON.stringify(env).length + 1;
      if (current.length > 0 && currentBytes + size > MAX_CHUNK_JSON_BYTES) {
        chunks.push(current);
        current = [env];
        currentBytes = 2 + size;
      } else {
        current.push(env);
        currentBytes += size;
      }
    }
    if (current.length > 0) chunks.push(current);

    const nextGen = this.generation + 1;
    await this.storage.put(this.snapKey(nextGen), state.value);
    for (let i = 0; i < chunks.length; i += 1) {
      await this.storage.put(this.logChunkKey(i, nextGen), chunks[i]);
    }
    const meta: ChunkedRoomMetaV3 = {
      chunkCount: chunks.length,
      generation: nextGen,
      revision: state.revision,
      version: 3,
    };
    await this.storage.put(this.metaKey(), meta);

    const prevGen = this.generation;
    const prevChunkCount = this.lastChunkCount;
    this.generation = nextGen;
    this.lastChunkCount = chunks.length;

    if (prevGen > 0 && typeof this.storage.delete === 'function') {
      try {
        await this.storage.delete(this.snapKey(prevGen));
        for (let i = 0; i < prevChunkCount; i += 1) {
          await this.storage.delete(this.logChunkKey(i, prevGen));
        }
      } catch {
        // Best-effort cleanup of superseded generation keys
      }
    }
  }

  load(fallback: DocumentValue): Promise<SyncServerRoom> {
    return this.enqueue(() => this.loadInternal(fallback));
  }

  getSnapshot(
    fallback: DocumentValue
  ): Promise<{ readonly revision: number; readonly value: DocumentValue }> {
    return this.enqueue(async () => {
      const room = await this.loadInternal(fallback);
      return room.getSnapshot();
    });
  }

  getEnvelopesSince(
    fallback: DocumentValue,
    sinceRevision: number
  ): Promise<readonly WireEnvelopeV4[]> {
    return this.enqueue(async () => {
      const room = await this.loadInternal(fallback);
      return room.getEnvelopesSince(sinceRevision);
    });
  }

  admit(
    fallback: DocumentValue,
    envelope: WireEnvelopeV4
  ): Promise<ServerAdmissionResult> {
    return this.enqueue(async () => {
      const room = await this.loadInternal(fallback);
      const prevRevision = room.getRevision();
      const result = room.admit(envelope);
      if (result.accepted && room.getRevision() !== prevRevision) {
        try {
          await this.persistChunked(room.getPersistedState());
        } catch (error) {
          this.resetCache();
          throw error;
        }
      }
      return result;
    });
  }
}
