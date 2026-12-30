import { type IndexedDBOptions, indexedDBStore } from '../kernel/log';
import type { Store } from './log';

/** Whose copy of which document a store is for. */
export interface StoreKey {
  readonly room: string;
  readonly user: string;
}
/** Opened durable local sync store plus an optional stream of orphaned sibling-tab stores. */
export interface OpenStore {
  readonly store: Store;
  /** Stores with edits that closed tabs could not send any more, one at a time. */
  readonly left?: () => AsyncIterable<
    Readonly<{ store: Store; drop: () => Promise<void> }>
  >;
}
/** Async factory that opens a persistent local sync store for a room and user key. */
export type StoreOpener = (key: StoreKey) => Promise<OpenStore>;

/** Holds a name until it is released. Null when another tab holds it. The browser gives it back when a tab crashes. */
const claim = (name: string): Promise<(() => void) | null> =>
  new Promise((resolve, reject) => {
    navigator.locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null);
          return undefined;
        }
        const held = Promise.withResolvers<void>();
        resolve(held.resolve);
        return held.promise;
      })
      .catch(reject);
  });

/**
 * Keeps the document in the browser, with undo and with edits that wait for a connection. Each tab has a store of its
 * own. A new tab takes over the first one that nobody holds, and sends what the others left.
 */
export const browserStore =
  (options?: IndexedDBOptions): StoreOpener =>
  async ({ room, user }) => {
    const prefix = `sync/${room}/${user}/`;
    const open = (name: string, release: () => void): Store => {
      const store = indexedDBStore(name, options);
      const close = () => store.close().finally(release);
      return { ...store, close };
    };
    let slot = -1;
    let release: (() => void) | null = null;
    while (!release) {
      slot += 1;
      release = await claim(`${prefix}${slot}`);
    }
    const own = `${prefix}${slot}`;
    return {
      store: open(own, release),
      async *left() {
        for (const { name = '' } of await indexedDB.databases()) {
          if (!name.startsWith(prefix) || name === own) continue;
          const free = await claim(name);
          if (!free) continue;
          const store = open(name, free);
          try {
            yield {
              store,
              async drop() {
                await store.close();
                indexedDB.deleteDatabase(name);
              },
            };
          } finally {
            await store.close().catch(() => {});
          }
        }
      },
    };
  };
