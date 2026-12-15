import type { DocumentValue } from '../../core';
import type { WireEnvelopeV4 } from '../protocol';
import {
  type PersistedSyncRoomState,
  type ServerAdmissionResult,
  SyncServerRoom,
} from '../server';

export interface DurableStorageLike {
  readonly get: <T>(key: string) => Promise<T | undefined>;
  readonly put: (key: string, value: unknown) => Promise<void>;
}

/**
 * DOM-free & React-free Cloudflare Durable Object sync adapter over SyncServerRoom.
 * Persists full revision + log state and serializes concurrent load/admit calls.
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

  async load(fallback: DocumentValue): Promise<SyncServerRoom> {
    if (this.room) return this.room;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const saved = await this.storage.get<PersistedSyncRoomState>(
          this.storageKey
        );
        this.room = new SyncServerRoom(saved?.value ?? fallback, {
          initialLog: saved?.log,
          initialRevision: saved?.revision,
        });
        return this.room;
      })();
    }
    return this.loadPromise;
  }

  async admit(
    fallback: DocumentValue,
    envelope: WireEnvelopeV4
  ): Promise<ServerAdmissionResult> {
    const task = this.queue.then(async () => {
      const room = await this.load(fallback);
      const result = room.admit(envelope);
      if (result.accepted) {
        await this.storage.put(this.storageKey, room.getPersistedState());
      }
      return result;
    });
    this.queue = task.catch(() => {});
    return task;
  }
}
