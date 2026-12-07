import { isRecord } from '../../core/change/json';
import { cloneValue } from '../../core/clone';
import { SYNC_DEFAULT_CHUNK_BYTES } from '../wire/chunking';
import { isPlainObject } from '../wire/json';
import { createWebLocks } from '../wire/locks';
import { sha256HexSync } from '../wire/sha256';
import type { StorageAdapter, StorageKey } from '../wire/storage-adapter';
import {
  applyWrite,
  type OutboxRecord,
  type OutboxStore,
  type OutboxWrite,
  type SavedBatch,
} from './outbox';

export { createWebLocks };

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const DEFAULT_OUTBOX_NAMESPACE = 'sync-outbox';

const encodeJson = (value: unknown): Uint8Array =>
  UTF8_ENCODER.encode(JSON.stringify(value));

const hashBytesHex = async (bytes: Uint8Array): Promise<string> => {
  const subtle = globalThis.crypto?.subtle;

  if (typeof subtle?.digest !== 'function') {
    return sha256HexSync(bytes);
  }

  const buf = new ArrayBuffer(bytes.byteLength);

  new Uint8Array(buf).set(bytes);
  const digest = new Uint8Array(await subtle.digest('SHA-256', buf));
  let hex = '';

  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return hex;
};

const decodeJson = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    return null;
  }
};

const CONFIRMED_DOC_INLINE_THRESHOLD_BYTES = SYNC_DEFAULT_CHUNK_BYTES;

type StoredOutboxMeta = Readonly<{
  activeBatches: Readonly<Record<string, string>>;
  confirmed: OutboxRecord['confirmed'];
  confirmedDocChunkCount?: number;
  confirmedDocHash?: string;
  head: OutboxRecord['head'];
  rebuilds: OutboxRecord['rebuilds'];
}>;

/**
 * Adapts any lock-free 5-method `StorageAdapter` into a crash-safe per-batch `OutboxStore`
 * for `plitejs/sync`. Batch payloads live at immutable content-addressed `chunk` keys and
 * `[ns, room, writer, 'meta']` commits `(confirmed, head, rebuilds, activeBatches)` atomically
 * in a single `save()` call after all referenced chunks are durable.
 */
export const createStorageOutboxStore = (
  storage: StorageAdapter,
  options: Readonly<{ namespace?: string; room?: string }> = {}
): OutboxStore => {
  const namespace = options.namespace ?? DEFAULT_OUTBOX_NAMESPACE;
  const writerRooms = new Map<string, string>();
  const roomQueues = new Map<string, Promise<void>>();

  const serializeRoom = <T>(room: string, fn: () => Promise<T>): Promise<T> => {
    const prev = roomQueues.get(room) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.then(
      () => undefined,
      () => undefined
    );

    roomQueues.set(room, tail);
    void tail.finally(() => {
      if (roomQueues.get(room) === tail) {
        roomQueues.delete(room);
      }
    });

    return next;
  };

  const metaKey = (room: string, writer: string): StorageKey => [
    namespace,
    room,
    writer,
    'meta',
  ];
  const chunkKey = (room: string, writer: string, hash: string): StorageKey => [
    namespace,
    room,
    writer,
    'chunk',
    hash,
  ];
  const confirmedPartKey = (
    room: string,
    writer: string,
    hash: string,
    part: number
  ): StorageKey => [namespace, room, writer, 'confirmed', hash, String(part)];

  const decodeConfirmedDocument = async (
    meta: StoredOutboxMeta,
    confirmedParts: ReadonlyMap<string, Map<number, Uint8Array>>
  ): Promise<OutboxRecord['confirmed'] | null> => {
    if (
      !meta.confirmedDocHash ||
      typeof meta.confirmedDocChunkCount !== 'number' ||
      meta.confirmedDocChunkCount < 1
    ) {
      return meta.confirmed;
    }
    const parts = confirmedParts.get(meta.confirmedDocHash);

    if (!parts || parts.size !== meta.confirmedDocChunkCount) {
      return null;
    }
    let totalBytes = 0;

    for (let i = 0; i < meta.confirmedDocChunkCount; i += 1) {
      const part = parts.get(i);

      if (!part) return null;
      totalBytes += part.byteLength;
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;

    for (let i = 0; i < meta.confirmedDocChunkCount; i += 1) {
      const part = parts.get(i);

      if (!part) return null;
      merged.set(part, offset);
      offset += part.byteLength;
    }
    const actualHash = await hashBytesHex(merged);

    if (actualHash !== meta.confirmedDocHash) {
      return null;
    }
    const decoded = decodeJson(merged);

    return isRecord(decoded)
      ? {
          document: decoded as OutboxRecord['confirmed']['document'],
          version: meta.confirmed.version,
        }
      : null;
  };

  const isStoredMeta = (value: unknown): value is StoredOutboxMeta =>
    isPlainObject(value) &&
    isRecord(value.head) &&
    isRecord(value.confirmed) &&
    isPlainObject(value.activeBatches);

  const assembleRecord = async (
    meta: StoredOutboxMeta,
    chunksByHash: ReadonlyMap<string, SavedBatch>,
    confirmedParts: ReadonlyMap<string, Map<number, Uint8Array>> = new Map()
  ): Promise<OutboxRecord | null> => {
    const confirmed = await decodeConfirmedDocument(meta, confirmedParts);

    if (!confirmed) return null;
    const batches: SavedBatch[] = [];

    for (const hash of Object.values(meta.activeBatches)) {
      const batch = chunksByHash.get(hash);

      if (batch) batches.push(batch);
    }

    return {
      batches: batches.sort((a, b) => a.seq - b.seq),
      confirmed,
      head: meta.head,
      rebuilds: meta.rebuilds,
    };
  };

  const loadWriterStateInRoom = async (
    room: string,
    writer: string
  ): Promise<Readonly<{
    chunkHashesOnDisk: Set<string>;
    confirmedHashesOnDisk: Set<string>;
    meta: StoredOutboxMeta;
    record: OutboxRecord;
  }> | null> => {
    const chunks = await storage.loadRange([namespace, room, writer]);
    let meta: StoredOutboxMeta | null = null;
    const chunksByHash = new Map<string, SavedBatch>();
    const chunkHashesOnDisk = new Set<string>();
    const confirmedParts = new Map<string, Map<number, Uint8Array>>();
    const confirmedHashesOnDisk = new Set<string>();

    for (const chunk of chunks) {
      const kind = chunk.key[3];

      if (kind === 'meta') {
        const parsed = decodeJson(chunk.data);

        if (isStoredMeta(parsed)) {
          meta = parsed;
        }
      } else if (kind === 'chunk') {
        const hash = chunk.key[4];

        if (!hash) continue;
        chunkHashesOnDisk.add(hash);
        const parsed = decodeJson(chunk.data);

        if (isPlainObject(parsed) && typeof parsed.seq === 'number') {
          chunksByHash.set(hash, parsed as unknown as SavedBatch);
        }
      } else if (kind === 'confirmed') {
        const hash = chunk.key[4];
        const partIdx = Number(chunk.key[5]);

        if (!hash || !Number.isSafeInteger(partIdx) || partIdx < 0) continue;
        confirmedHashesOnDisk.add(hash);
        let map = confirmedParts.get(hash);

        if (!map) {
          map = new Map();
          confirmedParts.set(hash, map);
        }
        map.set(partIdx, chunk.data);
      }
    }

    if (!meta) return null;
    const record = await assembleRecord(meta, chunksByHash, confirmedParts);

    if (!record) return null;
    writerRooms.set(writer, room);

    return {
      chunkHashesOnDisk,
      confirmedHashesOnDisk,
      meta,
      record,
    };
  };

  const loadWriterInRoom = async (
    room: string,
    writer: string
  ): Promise<OutboxRecord | null> => {
    const state = await loadWriterStateInRoom(room, writer);

    return state ? state.record : null;
  };

  const findRoomForWriter = async (writer: string): Promise<string | null> => {
    const cached = writerRooms.get(writer);

    if (cached !== undefined) return cached;
    if (options.room !== undefined) return options.room;

    const all = await storage.loadRange([namespace]);

    for (const chunk of all) {
      if (chunk.key[2] === writer && chunk.key[1]) {
        writerRooms.set(writer, chunk.key[1]);

        return chunk.key[1];
      }
    }

    return null;
  };

  return Object.freeze({
    list: async (room) => {
      const chunks = await storage.loadRange([namespace, room]);
      const metas = new Map<string, StoredOutboxMeta>();
      const chunksByWriter = new Map<string, Map<string, SavedBatch>>();
      const confirmedByWriter = new Map<
        string,
        Map<string, Map<number, Uint8Array>>
      >();

      for (const chunk of chunks) {
        const writer = chunk.key[2];
        const kind = chunk.key[3];

        if (!writer || !kind) continue;
        if (kind === 'meta') {
          const parsed = decodeJson(chunk.data);

          if (isStoredMeta(parsed)) {
            metas.set(writer, parsed);
            writerRooms.set(writer, room);
          }
        } else if (kind === 'chunk') {
          const hash = chunk.key[4];

          if (!hash) continue;
          const parsed = decodeJson(chunk.data);

          if (isPlainObject(parsed) && typeof parsed.seq === 'number') {
            let map = chunksByWriter.get(writer);

            if (!map) {
              map = new Map();
              chunksByWriter.set(writer, map);
            }
            map.set(hash, parsed as unknown as SavedBatch);
          }
        } else if (kind === 'confirmed') {
          const hash = chunk.key[4];
          const partIdx = Number(chunk.key[5]);

          if (!hash || !Number.isSafeInteger(partIdx) || partIdx < 0) continue;
          let byHash = confirmedByWriter.get(writer);

          if (!byHash) {
            byHash = new Map();
            confirmedByWriter.set(writer, byHash);
          }
          let parts = byHash.get(hash);

          if (!parts) {
            parts = new Map();
            byHash.set(hash, parts);
          }
          parts.set(partIdx, chunk.data);
        }
      }

      const records: OutboxRecord[] = [];

      for (const [writer, meta] of metas) {
        const assembled = await assembleRecord(
          meta,
          chunksByWriter.get(writer) ?? new Map(),
          confirmedByWriter.get(writer) ?? new Map()
        );

        if (assembled) {
          records.push(cloneValue(assembled));
        }
      }

      return records;
    },
    load: async (writer) => {
      const room = await findRoomForWriter(writer);

      if (!room) return null;

      const record = await loadWriterInRoom(room, writer);

      return record ? cloneValue(record) : null;
    },
    prune: async (writer) => {
      const room = await findRoomForWriter(writer);

      if (!room) return;

      await serializeRoom(room, async () => {
        await storage.removeRange([namespace, room, writer]);
        writerRooms.delete(writer);
      });
    },
    write: async (writer, write: OutboxWrite) => {
      const cloned = cloneValue(write);
      const room =
        cloned.head?.room ?? (await findRoomForWriter(writer)) ?? options.room;

      if (!room) {
        throw new Error(
          'An outbox starts with its head and confirmed document.'
        );
      }
      writerRooms.set(writer, room);

      await serializeRoom(room, async () => {
        const currentState = await loadWriterStateInRoom(room, writer);
        const current = currentState ? currentState.record : null;
        const next = applyWrite(current, cloned);
        const nextActiveBatches: Record<string, string> = {
          ...currentState?.meta.activeBatches,
        };

        for (const seq of cloned.drop ?? []) {
          delete nextActiveBatches[String(seq)];
        }

        // 1. Persist immutable content-addressed batch chunks FIRST (never mutating active chunks in place).
        for (const batch of cloned.put ?? []) {
          const bytes = encodeJson(batch);
          const hash = await hashBytesHex(bytes);

          if (!currentState?.chunkHashesOnDisk.has(hash)) {
            await storage.save(chunkKey(room, writer, hash), bytes);
          }
          nextActiveBatches[String(batch.seq)] = hash;
        }

        // 2. Persist oversized confirmed.document in bounded content-addressed parts before meta commit.
        const confirmedBytes = encodeJson(next.confirmed.document);
        let metaConfirmed: OutboxRecord['confirmed'] = next.confirmed;
        let confirmedDocHash: string | undefined;
        let confirmedDocChunkCount: number | undefined;

        if (confirmedBytes.byteLength > CONFIRMED_DOC_INLINE_THRESHOLD_BYTES) {
          confirmedDocHash = await hashBytesHex(confirmedBytes);
          confirmedDocChunkCount = Math.ceil(
            confirmedBytes.byteLength / CONFIRMED_DOC_INLINE_THRESHOLD_BYTES
          );
          const alreadyVerified =
            currentState?.meta.confirmedDocHash === confirmedDocHash &&
            currentState.meta.confirmedDocChunkCount === confirmedDocChunkCount;

          if (!alreadyVerified) {
            for (let part = 0; part < confirmedDocChunkCount; part += 1) {
              const start = part * CONFIRMED_DOC_INLINE_THRESHOLD_BYTES;
              const slice = confirmedBytes.slice(
                start,
                start + CONFIRMED_DOC_INLINE_THRESHOLD_BYTES
              );

              await storage.save(
                confirmedPartKey(room, writer, confirmedDocHash, part),
                slice
              );
            }
          }
          metaConfirmed = {
            document: { children: [] },
            version: next.confirmed.version,
          };
        }

        // 3. Commit (confirmed, head, rebuilds, activeBatches) atomically in ONE meta write.
        const meta: StoredOutboxMeta = {
          activeBatches: nextActiveBatches,
          confirmed: metaConfirmed,
          ...(confirmedDocHash === undefined
            ? {}
            : { confirmedDocChunkCount, confirmedDocHash }),
          head: next.head,
          rebuilds: next.rebuilds,
        };

        await storage.save(metaKey(room, writer), encodeJson(meta));

        for (const oldConfirmedHash of currentState?.confirmedHashesOnDisk ??
          []) {
          if (oldConfirmedHash !== confirmedDocHash) {
            try {
              await storage.removeRange([
                namespace,
                room,
                writer,
                'confirmed',
                oldConfirmedHash,
              ]);
            } catch {
              // Best-effort GC of superseded confirmed document parts.
            }
          }
        }

        // 3. Best-effort cleanup of superseded chunk keys no longer referenced by committed meta.
        const liveHashes = new Set(Object.values(nextActiveBatches));

        for (const oldHash of currentState?.chunkHashesOnDisk ?? []) {
          if (!liveHashes.has(oldHash)) {
            try {
              await storage.remove(chunkKey(room, writer, oldHash));
            } catch {
              // Best-effort GC never fails a committed meta write or skips also[].
            }
          }
        }

        // 4. Apply adopted-writer `also[]` drops/prunes atomically AFTER destination meta is durable.
        for (const also of cloned.also ?? []) {
          if (also.prune) {
            await storage.removeRange([namespace, room, also.writer]);
            writerRooms.delete(also.writer);
          } else {
            const sourceState = await loadWriterStateInRoom(room, also.writer);

            if (!sourceState) continue;
            const sourceActive: Record<string, string> = {
              ...sourceState.meta.activeBatches,
            };

            for (const seq of also.drop) {
              delete sourceActive[String(seq)];
            }
            const nextSourceMeta: StoredOutboxMeta = {
              ...sourceState.meta,
              activeBatches: sourceActive,
            };

            await storage.save(
              metaKey(room, also.writer),
              encodeJson(nextSourceMeta)
            );
            const liveSourceHashes = new Set(Object.values(sourceActive));

            for (const oldHash of sourceState.chunkHashesOnDisk) {
              if (!liveSourceHashes.has(oldHash)) {
                try {
                  await storage.remove(chunkKey(room, also.writer, oldHash));
                } catch {
                  // Best-effort GC never fails a committed adopted-writer meta write.
                }
              }
            }
          }
        }
      });
    },
  });
};
