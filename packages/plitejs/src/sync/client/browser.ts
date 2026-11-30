import type { SyncLocks, SyncRelease } from './claim';
import { applyWrite, type OutboxRecord, type OutboxStore } from './outbox';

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
          .map((record) => structuredClone(record))
      ),
    load: (writer) => {
      const record = records.get(writer);

      return Promise.resolve(record ? structuredClone(record) : null);
    },
    prune: (writer) => {
      records.delete(writer);

      return Promise.resolve();
    },
    write: (writer, write) => {
      const cloned = structuredClone(write);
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

/**
 * In-process lock manager matching `SyncLocks` semantics (FIFO wait with
 * `AbortSignal` and non-blocking `holdIfFree`) for in-memory writer handoff.
 */
export const createMemoryLocks = (): SyncLocks => {
  const held = new Set<string>();
  const waiting = new Map<string, Array<(release: SyncRelease) => void>>();

  const releaseOf = (name: string): SyncRelease => {
    let released = false;

    return () => {
      if (released) return;
      released = true;

      const queue = waiting.get(name);
      const next = queue?.shift();

      if (next) {
        next(releaseOf(name));
      } else {
        waiting.delete(name);
        held.delete(name);
      }
    };
  };

  return {
    hold: (name, signal) =>
      new Promise((resolve) => {
        if (signal.aborted) {
          resolve(null);

          return;
        }
        if (!held.has(name)) {
          held.add(name);
          resolve(releaseOf(name));

          return;
        }

        const queue = waiting.get(name) ?? [];
        const grant = (release: SyncRelease) => {
          signal.removeEventListener('abort', giveUp);
          resolve(release);
        };
        const giveUp = () => {
          const index = queue.indexOf(grant);

          if (index !== -1) queue.splice(index, 1);
          if (queue.length === 0) waiting.delete(name);
          resolve(null);
        };

        waiting.set(name, queue);
        queue.push(grant);
        signal.addEventListener('abort', giveUp, { once: true });
      }),
    holdIfFree: (name) => {
      if (held.has(name)) return Promise.resolve(null);
      held.add(name);

      return Promise.resolve(releaseOf(name));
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
