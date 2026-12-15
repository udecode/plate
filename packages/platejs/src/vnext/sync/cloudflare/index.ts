import type { DocumentValue } from '../../core';
import {
  type PersistedSyncRoomState,
  type ServerAdmissionResult,
  SyncServerRoom,
} from '../server';
import type { WireEnvelopeV4 } from '../wire';

export interface DurableStorageLike {
  readonly delete?: (key: string) => Promise<boolean | void>;
  readonly get: <T>(key: string) => Promise<T | undefined>;
  readonly put: (key: string, value: unknown) => Promise<void>;
}

interface ChunkedRoomMeta {
  readonly chunkCount: number;
  readonly revision: number;
  readonly version: 2;
}

const MAX_CHUNK_JSON_BYTES = 48 * 1024;

/**
 * DOM-free & React-free Cloudflare Durable Object sync adapter over SyncServerRoom.
 * Serializes ALL reads and writes through a single promise queue so reads never
 * observe uncommitted phantom state while storage.put is in-flight, and stores
 * snapshots and log chunks across bounded KV keys (< 48 KiB per log chunk).
 */
export class CloudflareSyncRoomAdapter {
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

  private snapKey(): string {
    return `${this.storageKey}:snap`;
  }

  private logChunkKey(index: number): string {
    return `${this.storageKey}:log:${index}`;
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
          if (meta && meta.version === 2) {
            const snap = await this.storage.get<DocumentValue>(this.snapKey());
            const chunkIndices: number[] = [];
            for (let i = 0; i < meta.chunkCount; i += 1) chunkIndices.push(i);
            const chunks = await Promise.all(
              chunkIndices.map((idx) =>
                this.storage.get<readonly WireEnvelopeV4[]>(
                  this.logChunkKey(idx)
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

    await this.storage.put(this.snapKey(), state.value);
    for (let i = 0; i < chunks.length; i += 1) {
      await this.storage.put(this.logChunkKey(i), chunks[i]);
    }
    const meta: ChunkedRoomMeta = {
      chunkCount: chunks.length,
      revision: state.revision,
      version: 2,
    };
    await this.storage.put(this.metaKey(), meta);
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
