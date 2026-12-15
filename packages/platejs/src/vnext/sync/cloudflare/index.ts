import type { DocumentValue } from '../../core';
import type { WireEnvelopeV4 } from '../protocol';
import {
  type PersistedSyncRoomState,
  type ServerAdmissionResult,
  SyncServerRoom,
} from '../server';

export interface DurableStorageLike {
  readonly delete?: (key: string) => Promise<boolean | void>;
  readonly get: <T>(key: string) => Promise<T | undefined>;
  readonly put: (key: string, value: unknown) => Promise<void>;
}

/**
 * DOM-free & React-free Cloudflare Durable Object sync adapter over SyncServerRoom.
 * Persists full revision + log state, serializes concurrent load/admit calls, and
 * invalidates in-memory cache if durable storage put fails so crashes never leak phantom state.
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

  /** Drops the in-memory room cache (simulates DO hibernation or crash recovery). */
  resetCache(): void {
    this.room = null;
    this.loadPromise = null;
  }

  async load(fallback: DocumentValue): Promise<SyncServerRoom> {
    if (this.room) return this.room;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        try {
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

  async getSnapshot(
    fallback: DocumentValue
  ): Promise<{ readonly revision: number; readonly value: DocumentValue }> {
    const room = await this.load(fallback);
    return room.getSnapshot();
  }

  async getEnvelopesSince(
    fallback: DocumentValue,
    sinceRevision: number
  ): Promise<readonly WireEnvelopeV4[]> {
    const room = await this.load(fallback);
    return room.getEnvelopesSince(sinceRevision);
  }

  async admit(
    fallback: DocumentValue,
    envelope: WireEnvelopeV4
  ): Promise<ServerAdmissionResult> {
    const task = this.queue.then(async () => {
      const room = await this.load(fallback);
      const prevRevision = room.getRevision();
      const result = room.admit(envelope);
      if (result.accepted && room.getRevision() !== prevRevision) {
        try {
          await this.storage.put(this.storageKey, room.getPersistedState());
        } catch (error) {
          // Drop in-memory room so subsequent requests reload from durable storage.
          this.resetCache();
          throw error;
        }
      }
      return result;
    });
    this.queue = task.catch(() => {});
    return task;
  }
}
