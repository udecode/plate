import type { StorageAdapter } from './storage-adapter';

export type SyncRelease = () => void;

/**
 * A lock per writer or resource scope, matching Web Locks semantics: it frees
 * when its holder releases it or when the page holding it terminates.
 */
export type SyncLocks = Readonly<{
  hold: (name: string, signal: AbortSignal) => Promise<SyncRelease | null>;
  holdIfFree: (name: string) => Promise<SyncRelease | null>;
}>;

type WebLockManagerLike = Readonly<{
  request: (
    name: string,
    options: Readonly<{ ifAvailable?: boolean; signal?: AbortSignal }>,
    callback: (lock: unknown) => Promise<void>
  ) => Promise<unknown>;
}>;

const BOUND_STORAGE_LOCKS = new WeakMap<StorageAdapter, SyncLocks>();

/** Associates a shared `SyncLocks` driver with a coordinated `StorageAdapter`. */
export const bindStorageLocks = (
  storage: StorageAdapter,
  locks: SyncLocks
): void => {
  BOUND_STORAGE_LOCKS.set(storage, locks);
};

/** Returns a bound `SyncLocks` driver for `storage`, if one was registered. */
export const getBoundStorageLocks = (
  storage: StorageAdapter
): SyncLocks | undefined => BOUND_STORAGE_LOCKS.get(storage);

const readNavigatorLocks = (): WebLockManagerLike | null => {
  const manager = (
    globalThis as Readonly<{
      navigator?: Readonly<{ locks?: WebLockManagerLike }>;
    }>
  ).navigator?.locks;

  return manager && typeof manager.request === 'function' ? manager : null;
};

/** Returns `true` when the runtime exposes the browser Web Locks API (`navigator.locks`). */
export const hasWebLocksSupport = (): boolean => readNavigatorLocks() !== null;

/**
 * In-process lock manager matching `SyncLocks` semantics (FIFO wait with
 * `AbortSignal` and non-blocking `holdIfFree`).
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

  return Object.freeze({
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
  });
};

/**
 * Creates a cross-tab `SyncLocks` driver backed by the browser Web Locks API
 * (`navigator.locks`), falling back to `createMemoryLocks()` in headless runtimes.
 */
export const createWebLocks = (): SyncLocks => {
  const manager = readNavigatorLocks();

  if (!manager) {
    return createMemoryLocks();
  }

  return Object.freeze({
    hold: (name, signal) =>
      new Promise<SyncRelease | null>((resolve) => {
        if (signal.aborted) {
          resolve(null);

          return;
        }
        let settled = false;

        void manager
          .request(
            name,
            { signal },
            () =>
              new Promise<void>((resolveLock) => {
                settled = true;
                let released = false;

                resolve(() => {
                  if (released) return;
                  released = true;
                  resolveLock();
                });
              })
          )
          .catch(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          });
      }),
    holdIfFree: (name) =>
      new Promise<SyncRelease | null>((resolve) => {
        let settled = false;

        void manager
          .request(name, { ifAvailable: true }, async (lock) => {
            if (!lock) {
              settled = true;
              resolve(null);

              return;
            }

            await new Promise<void>((resolveLock) => {
              settled = true;
              let released = false;

              resolve(() => {
                if (released) return;
                released = true;
                resolveLock();
              });
            });
          })
          .catch(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          });
      }),
  });
};
