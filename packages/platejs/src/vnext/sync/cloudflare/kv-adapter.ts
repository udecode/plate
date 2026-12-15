import type { DocumentValue } from '../../core';
import {
  type PersistedSyncRoomState,
  type ServerAdmissionResult,
  type SyncAdmitCallOptions,
  SyncServerRoom,
} from '../server';
import type { WireEnvelopeV4 } from '../wire';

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
 * Serializes ALL reads, writes, and cache resets through a single promise queue
 * and commits generation-keyed snapshots and bounded KV log chunks atomically.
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

  private clearCacheImmediate(): void {
    this.room = null;
    this.loadPromise = null;
  }

  /** Drops the in-memory room cache in queue order (simulates DO hibernation or crash recovery). */
  resetCache(): Promise<void> {
    return this.enqueue(() => {
      this.clearCacheImmediate();
      return Promise.resolve();
    });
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
    fallback: DocumentValue,
    options?: SyncAdmitCallOptions
  ): Promise<{ readonly revision: number; readonly value: DocumentValue }> {
    return this.enqueue(async () => {
      const room = await this.loadInternal(fallback);
      return room.getSnapshot(options);
    });
  }

  getEnvelopesSince(
    fallback: DocumentValue,
    sinceRevision: number,
    options?: SyncAdmitCallOptions
  ): Promise<readonly WireEnvelopeV4[]> {
    return this.enqueue(async () => {
      const room = await this.loadInternal(fallback);
      return room.getEnvelopesSince(sinceRevision, options);
    });
  }

  admit(
    fallback: DocumentValue,
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): Promise<ServerAdmissionResult> {
    return this.enqueue(async () => {
      const room = await this.loadInternal(fallback);
      const prevRevision = room.getRevision();
      const result = room.admit(envelope, options);
      if (result.accepted && room.getRevision() !== prevRevision) {
        try {
          await this.persistChunked(room.getPersistedState());
        } catch (error) {
          this.clearCacheImmediate();
          throw error;
        }
      }
      return result;
    });
  }
}
