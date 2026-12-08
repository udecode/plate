import { bindStorageLocks } from '../wire/locks';
import {
  getMultiTabHostInternal,
  type MultiTabCoordinator,
  MultiTabCoordinatorError,
  type MultiTabResourceHost,
} from '../wire/multi-tab-types';
import {
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  validateStorageKey,
} from '../wire/storage-adapter';

/** Closeable `StorageAdapter` accepted by `mountMultiTabStorage` and `coordinatedStorageAdapter`. */
export type CloseableStorageAdapter = StorageAdapter &
  Readonly<{
    close?: () => Promise<void> | void;
  }>;

/** Options for `mountMultiTabStorage`. */
export type MountMultiTabStorageOptions = Readonly<{
  /** Coordinator or `SharedWorker` host owning exclusive writer leadership. */
  host: MultiTabResourceHost;
  /** Optional namespace discriminator when mounting multiple stores on one host (default `'default'`). */
  namespace?: string;
  /** Lazy factory opening the exclusive OPFS/SQLite/IDB storage backend ONLY on the elected leader. */
  openStorage: () => Promise<CloseableStorageAdapter> | CloseableStorageAdapter;
}>;

/** Options for `coordinatedStorageAdapter`. */
export type CoordinatedStorageAdapterOptions = Readonly<{
  /** Multi-tab coordinator proxying storage calls to the elected leader or `SharedWorker`. */
  coordinator: MultiTabCoordinator;
  /** Optional namespace discriminator matching `mountMultiTabStorage` (default `'default'`). */
  namespace?: string;
  /**
   * Optional lazy storage factory auto-mounted on `coordinator` when not already mounted
   * (ignored when connected to a `SharedWorker` host that mounted its own storage).
   */
  openStorage?: () =>
    | Promise<CloseableStorageAdapter>
    | CloseableStorageAdapter;
  /** Optional RPC timeout in ms (default `15_000`). */
  timeoutMs?: number;
}>;

const serviceKeyOf = (namespace: string): string => `storage:${namespace}`;
const rpcMethodOf = (namespace: string, op: string): string =>
  `storage:${namespace}:${op}`;

const copyBytes = (bytes: Uint8Array): Uint8Array => {
  const copy = new Uint8Array(bytes.byteLength);

  copy.set(bytes);

  return copy;
};

const COORDINATED_STORAGE_IDENTITY = new WeakMap<StorageAdapter, string>();

/** Returns the shared storage identity (`scope\0namespace`) if `storage` is a `coordinatedStorageAdapter`. */
export const getCoordinatedStorageIdentity = (
  storage: StorageAdapter | undefined
): string | null =>
  storage ? (COORDINATED_STORAGE_IDENTITY.get(storage) ?? null) : null;

const waitBounded = (
  promise: Promise<unknown>,
  ms: number,
  clock: Readonly<{ wait: (ms: number, fire: () => void) => () => void }>
): Promise<void> =>
  new Promise((resolve) => {
    let done = false;
    const cancel = clock.wait(ms, () => {
      if (done) return;
      done = true;
      resolve();
    });

    void promise.finally(() => {
      if (done) return;
      done = true;
      cancel();
      resolve();
    });
  });

/**
 * Mounts an exclusive leader-owned `StorageAdapter` (e.g. `opfsStorageAdapter` or
 * `sqliteStorageAdapter`) on a `MultiTabCoordinator` or `MultiTabWorkerHost`.
 * All mutations serialize on a single FIFO queue and drain + close BEFORE the
 * exclusive Web Lock releases.
 */
export const mountMultiTabStorage = (
  options: MountMultiTabStorageOptions
): (() => void) => {
  const namespace = options.namespace ?? 'default';
  const internal = getMultiTabHostInternal(options.host);

  return internal.mountService(serviceKeyOf(namespace), async (ctx) => {
    const backend = await options.openStorage();

    if (ctx.signal.aborted) {
      await Promise.resolve(backend.close?.()).catch(() => {});

      return undefined;
    }

    let closed = false;
    let writeQueue: Promise<void> = Promise.resolve();
    const inFlight = new Set<Promise<unknown>>();

    const track = <T>(promise: Promise<T>): Promise<T> => {
      inFlight.add(promise);

      return promise.finally(() => {
        inFlight.delete(promise);
      });
    };

    const serializeWrite = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = writeQueue.catch(() => {}).then(fn);

      writeQueue = next.then(
        () => undefined,
        () => undefined
      );

      return track(next);
    };

    const assertActive = (): void => {
      if (closed || ctx.signal.aborted) {
        throw new MultiTabCoordinatorError(
          'leader-changed',
          'Storage leader is stepping down.'
        );
      }
    };

    const unregs = [
      ctx.registerHandler<Readonly<{ key: StorageKey }>, Uint8Array | null>(
        rpcMethodOf(namespace, 'load'),
        async ({ key }) => {
          assertActive();
          validateStorageKey(key);

          const result = await track(backend.load(key));

          assertActive();

          return result;
        }
      ),
      ctx.registerHandler<
        Readonly<{ keyPrefix: StorageKey }>,
        readonly StorageChunk[]
      >(rpcMethodOf(namespace, 'loadRange'), async ({ keyPrefix }) => {
        assertActive();
        if (keyPrefix.length > 0) {
          validateStorageKey(keyPrefix);
        }

        const result = await track(backend.loadRange(keyPrefix));

        assertActive();

        return result;
      }),
      ctx.registerHandler<
        Readonly<{ data: Uint8Array; key: StorageKey }>,
        null
      >(rpcMethodOf(namespace, 'save'), async ({ data, key }) => {
        assertActive();
        validateStorageKey(key);
        const bytes = copyBytes(data);

        await serializeWrite(async () => {
          assertActive();
          await backend.save(key, bytes);
          assertActive();
        });

        return null;
      }),
      ctx.registerHandler<Readonly<{ key: StorageKey }>, null>(
        rpcMethodOf(namespace, 'remove'),
        async ({ key }) => {
          assertActive();
          validateStorageKey(key);
          await serializeWrite(async () => {
            assertActive();
            await backend.remove(key);
            assertActive();
          });

          return null;
        }
      ),
      ctx.registerHandler<Readonly<{ keyPrefix: StorageKey }>, null>(
        rpcMethodOf(namespace, 'removeRange'),
        async ({ keyPrefix }) => {
          assertActive();
          if (keyPrefix.length > 0) {
            validateStorageKey(keyPrefix);
          }
          await serializeWrite(async () => {
            assertActive();
            await backend.removeRange(keyPrefix);
            assertActive();
          });

          return null;
        }
      ),
    ];

    return async () => {
      closed = true;
      for (const unreg of unregs) unreg();
      const drainBudgetMs = Math.max(
        10,
        Math.floor(ctx.teardownTimeoutMs * 0.6)
      );
      const drainDeadline = internal.clock.now() + drainBudgetMs;

      await waitBounded(
        writeQueue.catch(() => {}),
        drainBudgetMs,
        internal.clock
      );
      const remainingMs = drainDeadline - internal.clock.now();

      if (inFlight.size > 0 && remainingMs > 0) {
        await waitBounded(
          Promise.allSettled([...inFlight]),
          remainingMs,
          internal.clock
        );
      }
      await Promise.resolve(backend.close?.()).catch(() => {});
    };
  });
};

/**
 * Creates an opt-in multi-tab `StorageAdapter` proxying all five `StorageAdapter`
 * methods to the single elected leader (or `SharedWorker` host).
 *
 * Pure reads (`load`, `loadRange`) transparently retry on leader failover;
 * mutations (`save`, `remove`, `removeRange`) reject with
 * `MultiTabCoordinatorError('leader-changed')` rather than blindly retrying to
 * avoid ABA stale overwrites.
 */
export const coordinatedStorageAdapter = (
  options: CoordinatedStorageAdapterOptions
): StorageAdapter => {
  const namespace = options.namespace ?? 'default';
  const internal = getMultiTabHostInternal(options.coordinator);
  const { timeoutMs } = options;

  if (options.openStorage && !internal.hasService(serviceKeyOf(namespace))) {
    mountMultiTabStorage({
      host: options.coordinator,
      namespace,
      openStorage: options.openStorage,
    });
  }

  const requireRequest = () => {
    if (!internal.request) {
      throw new MultiTabCoordinatorError(
        'invalid-argument',
        'coordinatedStorageAdapter requires a MultiTabCoordinator.'
      );
    }

    return internal.request;
  };

  const adapter: StorageAdapter = Object.freeze({
    load: async (key) => {
      validateStorageKey(key);

      return await requireRequest()<
        Readonly<{ key: StorageKey }>,
        Uint8Array | null
      >(
        rpcMethodOf(namespace, 'load'),
        { key },
        { retryOnFailover: true, timeoutMs }
      );
    },
    loadRange: async (keyPrefix) => {
      if (keyPrefix.length > 0) {
        validateStorageKey(keyPrefix);
      }

      return await requireRequest()<
        Readonly<{ keyPrefix: StorageKey }>,
        readonly StorageChunk[]
      >(
        rpcMethodOf(namespace, 'loadRange'),
        { keyPrefix },
        { retryOnFailover: true, timeoutMs }
      );
    },
    remove: async (key) => {
      validateStorageKey(key);
      await requireRequest()<Readonly<{ key: StorageKey }>, null>(
        rpcMethodOf(namespace, 'remove'),
        { key },
        { retryOnFailover: false, timeoutMs }
      );
    },
    removeRange: async (keyPrefix) => {
      if (keyPrefix.length > 0) {
        validateStorageKey(keyPrefix);
      }
      await requireRequest()<Readonly<{ keyPrefix: StorageKey }>, null>(
        rpcMethodOf(namespace, 'removeRange'),
        { keyPrefix },
        { retryOnFailover: false, timeoutMs }
      );
    },
    save: async (key, data) => {
      validateStorageKey(key);
      await requireRequest()<
        Readonly<{ data: Uint8Array; key: StorageKey }>,
        null
      >(
        rpcMethodOf(namespace, 'save'),
        { data: copyBytes(data), key },
        { retryOnFailover: false, timeoutMs }
      );
    },
  });

  bindStorageLocks(adapter, internal.locks);
  COORDINATED_STORAGE_IDENTITY.set(
    adapter,
    `${options.coordinator.scope}\0${namespace}`
  );

  return adapter;
};
