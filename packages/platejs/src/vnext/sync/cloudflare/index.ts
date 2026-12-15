import type { DocumentValue } from '../../core';
import type { WireEnvelopeV4 } from '../protocol';
import { type ServerAdmissionResult, SyncServerRoom } from '../server';

export interface DurableStorageLike {
  readonly get: <T>(key: string) => Promise<T | undefined>;
  readonly put: (key: string, value: unknown) => Promise<void>;
}

/**
 * DOM-free & React-free Cloudflare Durable Object sync adapter over SyncServerRoom.
 */
export class CloudflareSyncRoomAdapter {
  private room: SyncServerRoom | null = null;
  private readonly storage: DurableStorageLike;
  private readonly storageKey: string;

  constructor(storage: DurableStorageLike, storageKey = 'editor:sync:room') {
    this.storage = storage;
    this.storageKey = storageKey;
  }

  async load(fallback: DocumentValue): Promise<SyncServerRoom> {
    if (this.room) return this.room;
    const saved = await this.storage.get<{
      readonly revision: number;
      readonly value: DocumentValue;
    }>(this.storageKey);
    this.room = new SyncServerRoom(saved?.value ?? fallback);
    return this.room;
  }

  async admit(
    fallback: DocumentValue,
    envelope: WireEnvelopeV4
  ): Promise<ServerAdmissionResult> {
    const room = await this.load(fallback);
    const result = room.admit(envelope);
    if (result.accepted) {
      await this.storage.put(this.storageKey, room.getSnapshot());
    }
    return result;
  }
}
