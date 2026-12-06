import { cloneValue } from '../../core/clone';
import { createMemoryLocks, type SyncLocks } from '../wire/locks';
import { applyWrite, type OutboxRecord, type OutboxStore } from './outbox';

export { createMemoryLocks };

/**
 * In-memory outbox store keeping unconfirmed batches and kept conflict cards
 * across transient disconnects and in-page React remounts.
 */
export const createMemoryOutboxStore = (): OutboxStore => {
  const records = new Map<string, OutboxRecord>();

  return {
    list: (room) =>
      Promise.resolve(
        [...records.values()]
          .filter((record) => record.head.room === room)
          .map((record) => cloneValue(record))
      ),
    load: (writer) => {
      const record = records.get(writer);

      return Promise.resolve(record ? cloneValue(record) : null);
    },
    prune: (writer) => {
      records.delete(writer);

      return Promise.resolve();
    },
    write: (writer, write) => {
      const cloned = cloneValue(write);
      const next = applyWrite(records.get(writer) ?? null, cloned);

      records.set(writer, next);
      for (const also of cloned.also ?? []) {
        if (also.prune) {
          records.delete(also.writer);
        } else {
          const existing = records.get(also.writer);

          if (existing) {
            records.set(also.writer, applyWrite(existing, { drop: also.drop }));
          }
        }
      }

      return Promise.resolve();
    },
  };
};

// Shared process-local memory store + StrictMode reopen registry.
const memoryStoresByScope = new Map<string, OutboxStore>();
const memoryLocksByScope = new Map<string, SyncLocks>();
const recentWriterByRoomActor = new Map<string, string>();

const reopenKeyOf = (room: string, actor: string) =>
  `${JSON.stringify(room)}:${JSON.stringify(actor)}`;

/** Records the active writer ID so React StrictMode unmount/remount reclaims it cleanly. */
export const rememberReopenWriter = (
  room: string,
  actor: string,
  writer: string
): void => {
  recentWriterByRoomActor.set(reopenKeyOf(room, actor), writer);
};

/** Reads and consumes the most recently closed writer ID for `(room, actor)` to serialize StrictMode remounts without blocking concurrent tabs. */
export const consumeReopenWriter = (
  room: string,
  actor: string
): string | undefined => {
  const key = reopenKeyOf(room, actor);
  const writer = recentWriterByRoomActor.get(key);

  if (writer !== undefined) {
    recentWriterByRoomActor.delete(key);
  }

  return writer;
};

/** Resolves the in-memory store and lock driver for a sync plugin activation. */
export const getSyncMemoryDrivers = (
  scopeKey = 'default'
): Readonly<{ locks: SyncLocks; store: OutboxStore }> => {
  let store = memoryStoresByScope.get(scopeKey);

  if (!store) {
    store = createMemoryOutboxStore();
    memoryStoresByScope.set(scopeKey, store);
  }

  let locks = memoryLocksByScope.get(scopeKey);

  if (!locks) {
    locks = createMemoryLocks();
    memoryLocksByScope.set(scopeKey, locks);
  }

  return { locks, store };
};
