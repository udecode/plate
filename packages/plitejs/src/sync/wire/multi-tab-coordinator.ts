import { cloneValue } from '../../core/clone';
import {
  createMemoryLocks,
  createWebLocks,
  hasWebLocksSupport,
  type SyncLocks,
  type SyncRelease,
} from './locks';
import {
  type CreateMultiTabCoordinatorOptions,
  type CreateMultiTabWorkerHostOptions,
  type MemoryMultiTabHub,
  type MessagePortEventLike,
  type MessagePortLike,
  type MultiTabChannel,
  type MultiTabCoordinator,
  MultiTabCoordinatorError,
  type MultiTabCoordinatorErrorCode,
  type MultiTabCoordinatorStatus,
  type MultiTabEpochCounter,
  type MultiTabLeaderContext,
  type MultiTabLeaderLifecycle,
  type MultiTabMessage,
  type MultiTabMode,
  type MultiTabPeerEntry,
  type MultiTabRequestOptions,
  type MultiTabRole,
  type MultiTabRpcContext,
  type MultiTabWorkerHost,
  registerMultiTabHostInternal,
  type SharedWorkerLike,
} from './multi-tab-types';
import { type SyncClock, systemClock } from './transport';

const PROTOCOL_VERSION = 1;
const DEFAULT_TEARDOWN_TIMEOUT_MS = 2000;
const DEFAULT_WORKER_CONNECT_TIMEOUT_MS = 1500;
const DEFAULT_RPC_TIMEOUT_MS = 15_000;
const MAX_SCOPE_LENGTH = 256;
const MAX_RPC_FAILOVER_RETRIES = 4;

const FALLBACK_EPOCH_BY_LOCKS = new WeakMap<SyncLocks, Map<string, number>>();

const nextFallbackEpoch = (
  locks: SyncLocks,
  scope: string,
  minEpoch: number
): number => {
  let byScope = FALLBACK_EPOCH_BY_LOCKS.get(locks);

  if (!byScope) {
    byScope = new Map();
    FALLBACK_EPOCH_BY_LOCKS.set(locks, byScope);
  }
  const prev = byScope.get(scope) ?? 0;
  const next = Math.max(prev + 1, minEpoch);

  byScope.set(scope, next);

  return next;
};

const bumpFallbackEpochFloor = (
  locks: SyncLocks,
  scope: string,
  epoch: number
): void => {
  let byScope = FALLBACK_EPOCH_BY_LOCKS.get(locks);

  if (!byScope) {
    byScope = new Map();
    FALLBACK_EPOCH_BY_LOCKS.set(locks, byScope);
  }
  const prev = byScope.get(scope) ?? 0;

  if (epoch > prev) {
    byScope.set(scope, epoch);
  }
};

type WireEnvelope =
  | Readonly<{
      epoch: number;
      kind: 'leader-hello';
      leaderId: string;
      scope: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'leader-probe';
      scope: string;
      senderId: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'epoch-nack';
      scope: string;
      seenEpoch: number;
      senderId: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      epoch: number;
      kind: 'leader-stepdown';
      leaderId: string;
      scope: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      epoch: number;
      kind: 'leader-broadcast';
      leaderId: string;
      payload: unknown;
      scope: string;
      seq: number;
      topic: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      epoch: number;
      kind: 'leader-unicast';
      leaderId: string;
      payload: unknown;
      scope: string;
      seq: number;
      targetTabId: string;
      topic: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      epoch: number;
      kind: 'peer-publish';
      payload: unknown;
      scope: string;
      senderId: string;
      seq: number;
      topic: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'peer-state';
      scope: string;
      senderId: string;
      state: unknown;
      tabLockReady: boolean;
      updatedAt: number;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'peer-query';
      scope: string;
      senderId: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'peer-leave';
      scope: string;
      senderId: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'tab-message';
      payload: unknown;
      scope: string;
      senderId: string;
      targetEpoch: number;
      targetLeaderId: string;
      topic: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'rpc-request';
      method: string;
      payload: unknown;
      reqId: string;
      scope: string;
      senderId: string;
      tabLockReady: boolean;
      targetEpoch: number;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      epoch: number;
      errorCode?: MultiTabCoordinatorErrorCode;
      errorMessage?: string;
      kind: 'rpc-response';
      leaderId: string;
      ok: boolean;
      reqId: string;
      result?: unknown;
      scope: string;
      targetTabId: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'worker-hello';
      minEpoch?: number;
      scope: string;
      tabId: string;
      tabLockReady: boolean;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      epoch: number;
      kind: 'worker-ready';
      leaderId: string;
      scope: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'worker-close';
      leaderId: string;
      scope: string;
      v: typeof PROTOCOL_VERSION;
    }>
  | Readonly<{
      kind: 'worker-bye';
      scope: string;
      tabId: string;
      v: typeof PROTOCOL_VERSION;
    }>;

const validateScope = (scope: string): string => {
  if (
    typeof scope !== 'string' ||
    scope.length === 0 ||
    scope.length > MAX_SCOPE_LENGTH
  ) {
    throw new MultiTabCoordinatorError(
      'invalid-argument',
      `MultiTabCoordinator scope must be a non-empty string up to ${MAX_SCOPE_LENGTH} UTF-16 units.`
    );
  }
  for (let i = 0; i < scope.length; i += 1) {
    const code = scope.charCodeAt(i);

    if (code === 0) {
      throw new MultiTabCoordinatorError(
        'invalid-argument',
        'MultiTabCoordinator scope must not contain NUL bytes.'
      );
    }
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = scope.charCodeAt(i + 1);

      if (!(next >= 0xdc_00 && next <= 0xdf_ff)) {
        throw new MultiTabCoordinatorError(
          'invalid-argument',
          'MultiTabCoordinator scope must not contain lone UTF-16 surrogates.'
        );
      }
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      throw new MultiTabCoordinatorError(
        'invalid-argument',
        'MultiTabCoordinator scope must not contain lone UTF-16 surrogates.'
      );
    }
  }

  return scope;
};

const validatePositiveMs = (
  value: number | undefined,
  fallback: number,
  name: string
): number => {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    throw new MultiTabCoordinatorError(
      'invalid-argument',
      `${name} must be a positive safe integer.`
    );
  }

  return value;
};

const mintRandomId = (
  prefix: string,
  clock: SyncClock = systemClock
): string => {
  const bytes = new Uint8Array(8);

  if (
    clock === systemClock &&
    globalThis.crypto !== undefined &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(clock.random() * 256) & 0xff;
    }
  }
  let hex = '';

  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return `${prefix}-${hex}`;
};

const leaderLockName = (scope: string): string => `editor-sync-mt:${scope}`;

const tabLockName = (scope: string, tabId: string): string =>
  `editor-sync-mt-tab:${scope}:${tabId}`;

const channelNameOf = (scope: string): string => `editor-sync-mt-ch:${scope}`;

const localStorageEpochKey = (scope: string): string =>
  `editor-sync-mt-epoch:${scope}`;

const readAndBumpLocalStorageEpoch = (
  scope: string,
  minEpoch: number
): number => {
  try {
    const ls = (
      globalThis as Readonly<{
        localStorage?: Readonly<{
          getItem: (key: string) => string | null;
          setItem: (key: string, value: string) => void;
        }>;
      }>
    ).localStorage;

    if (!ls || typeof ls.getItem !== 'function') {
      return minEpoch;
    }

    const raw = ls.getItem(localStorageEpochKey(scope));
    const parsed = raw !== null ? Number(raw) : 0;
    const prev = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
    const next = Math.max(prev + 1, minEpoch);

    ls.setItem(localStorageEpochKey(scope), String(next));

    return next;
  } catch {
    return minEpoch;
  }
};

const writeLocalStorageEpoch = (scope: string, epoch: number): void => {
  try {
    const ls = (
      globalThis as Readonly<{
        localStorage?: Readonly<{
          setItem: (key: string, value: string) => void;
        }>;
      }>
    ).localStorage;

    ls?.setItem(localStorageEpochKey(scope), String(epoch));
  } catch {
    // Ignore storage unavailability in workers or restricted origins.
  }
};

const createBrowserBroadcastChannel = (
  scope: string
): MultiTabChannel | null => {
  const Ctor = (
    globalThis as Readonly<{
      BroadcastChannel?: new (name: string) => Readonly<{
        addEventListener: (
          type: 'message',
          listener: (event: MessagePortEventLike) => void
        ) => void;
        close: () => void;
        postMessage: (data: unknown) => void;
        removeEventListener: (
          type: 'message',
          listener: (event: MessagePortEventLike) => void
        ) => void;
      }>;
    }>
  ).BroadcastChannel;

  if (typeof Ctor !== 'function') return null;

  try {
    const raw = new Ctor(channelNameOf(scope));

    return Object.freeze({
      close: () => {
        try {
          raw.close();
        } catch {
          // Ignore double-close throws.
        }
      },
      postMessage: (data) => {
        try {
          Reflect.apply(raw.postMessage, raw, [data]);
        } catch {
          // Ignore post failures on closed channels.
        }
      },
      subscribe: (listener) => {
        raw.addEventListener('message', listener);

        return () => {
          raw.removeEventListener('message', listener);
        };
      },
    });
  } catch {
    return null;
  }
};

const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

const isNonEmptyStr = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0;

const isWireEnvelope = (data: unknown, scope: string): data is WireEnvelope => {
  if (typeof data !== 'object' || data === null) return false;
  const c = data as Record<string, unknown>;

  if (
    c.v !== PROTOCOL_VERSION ||
    c.scope !== scope ||
    typeof c.kind !== 'string'
  ) {
    return false;
  }

  switch (c.kind) {
    case 'leader-hello':
    case 'leader-stepdown':
    case 'worker-ready': {
      return isPosInt(c.epoch) && isNonEmptyStr(c.leaderId);
    }
    case 'leader-probe':
    case 'peer-query':
    case 'peer-leave': {
      return isNonEmptyStr(c.senderId);
    }
    case 'epoch-nack': {
      return isPosInt(c.seenEpoch) && isNonEmptyStr(c.senderId);
    }
    case 'leader-broadcast': {
      return (
        isPosInt(c.epoch) &&
        isNonEmptyStr(c.leaderId) &&
        isPosInt(c.seq) &&
        isNonEmptyStr(c.topic)
      );
    }
    case 'leader-unicast': {
      return (
        isPosInt(c.epoch) &&
        isNonEmptyStr(c.leaderId) &&
        isPosInt(c.seq) &&
        isNonEmptyStr(c.targetTabId) &&
        isNonEmptyStr(c.topic)
      );
    }
    case 'peer-publish': {
      return (
        isNonNegInt(c.epoch) &&
        isNonEmptyStr(c.senderId) &&
        isPosInt(c.seq) &&
        isNonEmptyStr(c.topic)
      );
    }
    case 'peer-state': {
      return (
        isNonEmptyStr(c.senderId) &&
        typeof c.tabLockReady === 'boolean' &&
        typeof c.updatedAt === 'number' &&
        Number.isFinite(c.updatedAt)
      );
    }
    case 'tab-message': {
      return (
        isNonEmptyStr(c.senderId) &&
        isNonEmptyStr(c.targetLeaderId) &&
        isPosInt(c.targetEpoch) &&
        isNonEmptyStr(c.topic)
      );
    }
    case 'rpc-request': {
      return (
        isNonEmptyStr(c.method) &&
        isNonEmptyStr(c.reqId) &&
        isNonEmptyStr(c.senderId) &&
        typeof c.tabLockReady === 'boolean' &&
        isNonNegInt(c.targetEpoch)
      );
    }
    case 'rpc-response': {
      return (
        isNonNegInt(c.epoch) &&
        isNonEmptyStr(c.leaderId) &&
        typeof c.ok === 'boolean' &&
        isNonEmptyStr(c.reqId) &&
        isNonEmptyStr(c.targetTabId)
      );
    }
    case 'worker-hello': {
      return (
        isNonEmptyStr(c.tabId) &&
        typeof c.tabLockReady === 'boolean' &&
        (c.minEpoch === undefined || isNonNegInt(c.minEpoch))
      );
    }
    case 'worker-close': {
      return isNonEmptyStr(c.leaderId);
    }
    case 'worker-bye': {
      return isNonEmptyStr(c.tabId);
    }
    default: {
      return false;
    }
  }
};

const waitWithTimeout = (
  promise: Promise<unknown>,
  timeoutMs: number,
  clock: SyncClock = systemClock
): Promise<void> =>
  new Promise((resolve) => {
    let settled = false;
    const cancel = clock.wait(timeoutMs, () => {
      if (settled) return;
      settled = true;
      resolve();
    });

    void promise.finally(() => {
      if (settled) return;
      settled = true;
      cancel();
      resolve();
    });
  });

const cloneWire = <T>(value: T): T => cloneValue(value);

/**
 * Creates a deterministic in-process multi-tab hub (`locks`, `BroadcastChannel` bus,
 * monotonic `epochCounter`, and linked `MessagePortLike` pairs) for headless runtimes,
 * unit tests, and formal invariant verification.
 */
export const createMemoryMultiTabHub = (): MemoryMultiTabHub => {
  const locks = createMemoryLocks();
  const epochsByScope = new Map<string, number>();
  const channelsByScope = new Map<
    string,
    Set<(event: MessagePortEventLike) => void>
  >();

  const epochCounter: MultiTabEpochCounter = Object.freeze({
    next: (scope, minEpoch) => {
      const prev = epochsByScope.get(scope) ?? 0;
      const next = Math.max(prev + 1, minEpoch, 1);

      epochsByScope.set(scope, next);

      return next;
    },
  });

  const createChannel = (scope: string): MultiTabChannel => {
    let bucket = channelsByScope.get(scope);

    if (!bucket) {
      bucket = new Set();
      channelsByScope.set(scope, bucket);
    }
    const ownListeners = new Set<(event: MessagePortEventLike) => void>();
    let closed = false;

    return Object.freeze({
      close: () => {
        if (closed) return;
        closed = true;
        for (const listener of ownListeners) {
          bucket.delete(listener);
        }
        ownListeners.clear();
      },
      postMessage: (data) => {
        if (closed) return;
        const cloned = cloneWire(data);
        const targets = [...bucket].filter((fn) => !ownListeners.has(fn));

        queueMicrotask(() => {
          for (const listener of targets) {
            if (!bucket.has(listener)) continue;
            try {
              listener({ data: cloneWire(cloned) });
            } catch {
              // Isolate listener exceptions per BroadcastChannel semantics.
            }
          }
        });
      },
      subscribe: (listener) => {
        if (closed) return () => {};
        ownListeners.add(listener);
        bucket.add(listener);

        return () => {
          ownListeners.delete(listener);
          bucket.delete(listener);
        };
      },
    });
  };

  const createWorkerPortPair = (): Readonly<{
    clientPort: MessagePortLike;
    hostPort: MessagePortLike;
  }> => {
    const createEndpoint = () => {
      const listeners = new Set<(event: MessagePortEventLike) => void>();
      let peerDeliver: ((data: unknown) => void) | null = null;
      let closed = false;

      const deliver = (data: unknown) => {
        if (closed) return;
        const snapshot = cloneWire(data);

        queueMicrotask(() => {
          if (closed) return;
          for (const listener of [...listeners]) {
            try {
              listener({ data: cloneWire(snapshot) });
            } catch {
              // Isolate listener errors per MessagePort semantics.
            }
          }
        });
      };

      const port: MessagePortLike = Object.freeze({
        addEventListener: (type, listener) => {
          if (type === 'message' && !closed) {
            listeners.add(listener);
          }
        },
        close: () => {
          closed = true;
          listeners.clear();
        },
        postMessage: (data) => {
          if (closed || !peerDeliver) return;
          peerDeliver(data);
        },
        removeEventListener: (type, listener) => {
          if (type === 'message') {
            listeners.delete(listener);
          }
        },
        start: () => {},
      });

      return {
        deliver,
        port,
        setPeer: (fn: (data: unknown) => void) => {
          peerDeliver = fn;
        },
      };
    };

    const a = createEndpoint();
    const b = createEndpoint();

    a.setPeer(b.deliver);
    b.setPeer(a.deliver);

    return Object.freeze({
      clientPort: a.port,
      hostPort: b.port,
    });
  };

  return Object.freeze({
    createChannel,
    createWorkerPortPair,
    epochCounter,
    locks,
  });
};

type MountedServiceEntry = {
  lifecycle: MultiTabLeaderLifecycle;
  teardown: (() => Promise<void> | void) | null;
  unmounted: boolean;
};

type LeaderTermState = {
  abortController: AbortController;
  broadcastSeq: number;
  ctx: MultiTabLeaderContext;
  disconnectListeners: Set<(tabId: string) => void>;
  epoch: number;
  handlers: Map<string, (payload: unknown, ctx: MultiTabRpcContext) => unknown>;
  pendingStarts: Set<Promise<void>>;
  readyPromise: Promise<void>;
  readyResolve: () => void;
  servicesReady: boolean;
  steppingDown: boolean;
  teardowns: Set<() => Promise<void> | void>;
  termId: string;
};

const createTabWatcherRegistry = (
  scope: string,
  locks: SyncLocks | null,
  selfTabId: string,
  onDead: (tabId: string) => void
) => {
  const watchers = new Map<string, AbortController>();

  const watch = (remoteTabId: string) => {
    if (!locks || remoteTabId === selfTabId || watchers.has(remoteTabId)) {
      return;
    }
    const controller = new AbortController();

    watchers.set(remoteTabId, controller);
    void locks
      .hold(tabLockName(scope, remoteTabId), controller.signal)
      .then((release) => {
        if (!release) return;
        release();
        if (controller.signal.aborted) return;
        watchers.delete(remoteTabId);
        onDead(remoteTabId);
      })
      .catch(() => {
        watchers.delete(remoteTabId);
      });
  };

  const unwatch = (remoteTabId: string) => {
    const controller = watchers.get(remoteTabId);

    if (!controller) return;
    watchers.delete(remoteTabId);
    controller.abort();
  };

  const clear = () => {
    for (const controller of watchers.values()) {
      controller.abort();
    }
    watchers.clear();
  };

  return { clear, unwatch, watch };
};

/**
 * Creates the `SharedWorker` host side acquiring the same scope Web Lock
 * as tab coordinators and serving all connected tab `MessagePortLike` ports persistently.
 */
export const createMultiTabWorkerHost = (
  options: CreateMultiTabWorkerHostOptions
): MultiTabWorkerHost => {
  const scope = validateScope(options.scope);
  const teardownTimeoutMs = validatePositiveMs(
    options.teardownTimeoutMs,
    DEFAULT_TEARDOWN_TIMEOUT_MS,
    'teardownTimeoutMs'
  );
  const clock = options.clock ?? systemClock;
  const locks =
    options.locks ?? (hasWebLocksSupport() ? createWebLocks() : null);
  const effectiveLocks = locks ?? createMemoryLocks();
  const hostId = mintRandomId('worker', clock);

  let closed = false;
  let currentEpoch = 0;
  let minEpochFloor = 0;
  let role: MultiTabRole = 'electing';
  let leaderRelease: SyncRelease | null = null;
  let electionAbort = new AbortController();
  let activeTerm: LeaderTermState | null = null;
  let inFlightTeardown: Promise<void> | null = null;
  let closingPromise: Promise<void> | null = null;

  const mountedServices = new Map<string, MountedServiceEntry>();
  const ports = new Map<MessagePortLike, { tabId: string | null }>();
  const portByTabId = new Map<string, MessagePortLike>();
  const peerEntries = new Map<string, MultiTabPeerEntry>();
  const tabMessageListeners = new Map<
    string,
    Set<(msg: Readonly<{ payload: unknown; senderId: string }>) => void>
  >();

  const postToPort = (port: MessagePortLike, envelope: WireEnvelope): void => {
    try {
      port.postMessage(envelope);
    } catch {
      // Ignore closed port writes.
    }
  };

  const broadcastToPorts = (
    envelope: WireEnvelope,
    excludeTabId?: string
  ): void => {
    for (const [port, info] of ports) {
      if (excludeTabId !== undefined && info.tabId === excludeTabId) continue;
      postToPort(port, envelope);
    }
  };

  const handleDeadTab = (deadTabId: string): void => {
    const port = portByTabId.get(deadTabId);

    if (port) {
      portByTabId.delete(deadTabId);
      ports.delete(port);
      try {
        port.close?.();
      } catch {
        // Ignore close errors.
      }
    }
    if (peerEntries.delete(deadTabId)) {
      broadcastToPorts({
        kind: 'peer-leave',
        scope,
        senderId: deadTabId,
        v: PROTOCOL_VERSION,
      });
    }
    if (activeTerm) {
      for (const listener of [...activeTerm.disconnectListeners]) {
        try {
          listener(deadTabId);
        } catch {
          // Isolate disconnect listener failures.
        }
      }
    }
  };

  const tabWatchers = createTabWatcherRegistry(
    scope,
    locks,
    hostId,
    handleDeadTab
  );

  const computeEpoch = async (minFloor = 0): Promise<number> => {
    const minEpoch = Math.max(currentEpoch, minFloor) + 1;

    if (options.epochCounter) {
      const next = Math.max(
        await options.epochCounter.next(scope, minEpoch),
        minEpoch
      );

      bumpFallbackEpochFloor(effectiveLocks, scope, next);

      return next;
    }

    const lsNext = readAndBumpLocalStorageEpoch(scope, minEpoch);
    const next = nextFallbackEpoch(effectiveLocks, scope, lsNext);

    if (next > lsNext) {
      writeLocalStorageEpoch(scope, next);
    }

    return next;
  };

  const startServiceOnTerm = (
    term: LeaderTermState,
    entry: MountedServiceEntry
  ): Promise<void> => {
    if (
      entry.unmounted ||
      term.steppingDown ||
      term.abortController.signal.aborted
    ) {
      return Promise.resolve();
    }
    const startPromise = (async () => {
      try {
        const teardown = await entry.lifecycle(term.ctx);

        if (typeof teardown === 'function') {
          if (
            entry.unmounted ||
            term.steppingDown ||
            term.abortController.signal.aborted
          ) {
            await Promise.resolve(teardown()).catch(() => {});
          } else {
            entry.teardown = teardown;
            term.teardowns.add(teardown);
          }
        }
      } catch {
        // Surface handler absence via RPC instead of crashing election.
      }
    })();

    term.pendingStarts.add(startPromise);
    void startPromise.finally(() => {
      term.pendingStarts.delete(startPromise);
    });

    return startPromise;
  };

  const beginLeadership = async (
    expectedRelease: SyncRelease
  ): Promise<void> => {
    let epoch = 0;

    try {
      epoch = await computeEpoch(minEpochFloor);
    } catch {
      if (leaderRelease === expectedRelease) {
        leaderRelease = null;
        expectedRelease();
      }

      return;
    }

    if (closed || epoch <= 0 || leaderRelease !== expectedRelease) {
      if (leaderRelease === expectedRelease) {
        leaderRelease = null;
        expectedRelease();
      }

      return;
    }
    currentEpoch = epoch;
    role = 'leader';

    const abortController = new AbortController();
    let readyResolve = () => {};
    const readyPromise = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    const termId = mintRandomId('wterm', clock);

    const term: LeaderTermState = {
      abortController,
      broadcastSeq: 0,
      ctx: {
        broadcast: (topic, payload) => {
          if (term.abortController.signal.aborted) return;
          term.broadcastSeq += 1;
          broadcastToPorts({
            epoch: term.epoch,
            kind: 'leader-broadcast',
            leaderId: hostId,
            payload,
            scope,
            seq: term.broadcastSeq,
            topic,
            v: PROTOCOL_VERSION,
          });
        },
        get epoch() {
          return term.epoch;
        },
        onTabDisconnect: (listener) => {
          term.disconnectListeners.add(listener);

          return () => {
            term.disconnectListeners.delete(listener);
          };
        },
        registerHandler: (method, handler) => {
          term.handlers.set(
            method,
            handler as (payload: unknown, ctx: MultiTabRpcContext) => unknown
          );

          return () => {
            if (term.handlers.get(method) === handler) {
              term.handlers.delete(method);
            }
          };
        },
        sendToTab: (targetTabId, topic, payload) => {
          if (term.abortController.signal.aborted) return;
          const targetPort = portByTabId.get(targetTabId);

          if (!targetPort) return;
          term.broadcastSeq += 1;
          postToPort(targetPort, {
            epoch: term.epoch,
            kind: 'leader-unicast',
            leaderId: hostId,
            payload,
            scope,
            seq: term.broadcastSeq,
            targetTabId,
            topic,
            v: PROTOCOL_VERSION,
          });
        },
        signal: abortController.signal,
        teardownTimeoutMs,
        termId,
      },
      disconnectListeners: new Set(),
      epoch,
      handlers: new Map(),
      pendingStarts: new Set(),
      readyPromise,
      readyResolve,
      servicesReady: false,
      steppingDown: false,
      teardowns: new Set(),
      termId,
    };

    activeTerm = term;

    const entries = [...mountedServices.values()];

    await Promise.all(entries.map((entry) => startServiceOnTerm(term, entry)));
    if (term.steppingDown || term.abortController.signal.aborted || closed) {
      term.readyResolve();

      return;
    }
    term.servicesReady = true;
    term.readyResolve();

    broadcastToPorts({
      epoch: term.epoch,
      kind: 'worker-ready',
      leaderId: hostId,
      scope,
      v: PROTOCOL_VERSION,
    });
  };

  const tearDownLeadership = (): Promise<void> => {
    if (inFlightTeardown) return inFlightTeardown;
    const teardownPromise = (async () => {
      const term = activeTerm;

      if (term) {
        term.steppingDown = true;
        term.readyResolve();
        const deadline = clock.now() + teardownTimeoutMs;

        if (term.pendingStarts.size > 0) {
          await waitWithTimeout(
            Promise.allSettled([...term.pendingStarts]),
            Math.max(10, deadline - clock.now()),
            clock
          );
        }
        const teardowns = [...term.teardowns];

        term.teardowns.clear();
        for (const entry of mountedServices.values()) {
          entry.teardown = null;
        }
        if (teardowns.length > 0) {
          await waitWithTimeout(
            Promise.allSettled(
              teardowns.map((fn) => Promise.resolve().then(() => fn()))
            ),
            Math.max(10, deadline - clock.now()),
            clock
          );
        }
        term.abortController.abort();
        if (activeTerm === term) {
          activeTerm = null;
        }
      }
      const release = leaderRelease;

      leaderRelease = null;
      release?.();
    })().finally(() => {
      if (inFlightTeardown === teardownPromise) {
        inFlightTeardown = null;
      }
    });

    inFlightTeardown = teardownPromise;

    return teardownPromise;
  };

  const runElection = async (): Promise<void> => {
    if (closed) return;
    electionAbort = new AbortController();
    const release = await effectiveLocks.hold(
      leaderLockName(scope),
      electionAbort.signal
    );

    if (!release) return;
    if (closed) {
      release();

      return;
    }
    leaderRelease = release;
    await beginLeadership(release);
  };

  void runElection();

  const handlePortMessage = (port: MessagePortLike, raw: unknown): void => {
    if (closed || !isWireEnvelope(raw, scope)) return;

    const info = ports.get(port);

    if (!info) return;

    switch (raw.kind) {
      case 'worker-hello': {
        info.tabId = raw.tabId;
        portByTabId.set(raw.tabId, port);
        if (raw.tabLockReady) {
          tabWatchers.watch(raw.tabId);
        }
        if (raw.minEpoch !== undefined && raw.minEpoch > minEpochFloor) {
          minEpochFloor = raw.minEpoch;
          bumpFallbackEpochFloor(effectiveLocks, scope, raw.minEpoch);
        }
        if (
          activeTerm &&
          !activeTerm.steppingDown &&
          raw.minEpoch !== undefined &&
          raw.minEpoch >= activeTerm.epoch
        ) {
          const bumped =
            Math.max(raw.minEpoch, currentEpoch, minEpochFloor) + 1;

          activeTerm.epoch = bumped;
          currentEpoch = bumped;
          minEpochFloor = bumped;
          bumpFallbackEpochFloor(effectiveLocks, scope, bumped);
          if (options.epochCounter) {
            void Promise.resolve(options.epochCounter.next(scope, bumped));
          } else {
            writeLocalStorageEpoch(scope, bumped);
          }
          if (activeTerm.servicesReady) {
            broadcastToPorts({
              epoch: bumped,
              kind: 'worker-ready',
              leaderId: hostId,
              scope,
              v: PROTOCOL_VERSION,
            });
          }
        } else if (activeTerm && activeTerm.servicesReady) {
          postToPort(port, {
            epoch: activeTerm.epoch,
            kind: 'worker-ready',
            leaderId: hostId,
            scope,
            v: PROTOCOL_VERSION,
          });
        } else if (activeTerm) {
          void activeTerm.readyPromise.then(() => {
            if (
              !closed &&
              activeTerm &&
              !activeTerm.steppingDown &&
              ports.has(port)
            ) {
              postToPort(port, {
                epoch: activeTerm.epoch,
                kind: 'worker-ready',
                leaderId: hostId,
                scope,
                v: PROTOCOL_VERSION,
              });
            }
          });
        }
        for (const peer of peerEntries.values()) {
          if (peer.tabId === raw.tabId) continue;
          postToPort(port, {
            kind: 'peer-state',
            scope,
            senderId: peer.tabId,
            state: peer.state,
            tabLockReady: false,
            updatedAt: peer.updatedAt,
            v: PROTOCOL_VERSION,
          });
        }

        return;
      }
      case 'epoch-nack': {
        if (raw.seenEpoch > minEpochFloor) {
          minEpochFloor = raw.seenEpoch;
          bumpFallbackEpochFloor(effectiveLocks, scope, raw.seenEpoch);
        }
        if (
          activeTerm &&
          !activeTerm.steppingDown &&
          raw.seenEpoch >= activeTerm.epoch
        ) {
          const bumped =
            Math.max(raw.seenEpoch, currentEpoch, minEpochFloor) + 1;

          activeTerm.epoch = bumped;
          currentEpoch = bumped;
          minEpochFloor = bumped;
          bumpFallbackEpochFloor(effectiveLocks, scope, bumped);
          if (options.epochCounter) {
            void Promise.resolve(options.epochCounter.next(scope, bumped));
          } else {
            writeLocalStorageEpoch(scope, bumped);
          }
          if (activeTerm.servicesReady) {
            broadcastToPorts({
              epoch: bumped,
              kind: 'worker-ready',
              leaderId: hostId,
              scope,
              v: PROTOCOL_VERSION,
            });
          }
        }

        return;
      }
      case 'worker-bye': {
        tabWatchers.unwatch(raw.tabId);
        handleDeadTab(raw.tabId);

        return;
      }
      case 'peer-state': {
        if (raw.tabLockReady) {
          tabWatchers.watch(raw.senderId);
        }
        if (raw.state === null) {
          peerEntries.delete(raw.senderId);
        } else {
          peerEntries.set(raw.senderId, {
            state: raw.state,
            tabId: raw.senderId,
            updatedAt: raw.updatedAt,
          });
        }
        broadcastToPorts(raw, raw.senderId);

        return;
      }
      case 'peer-leave': {
        tabWatchers.unwatch(raw.senderId);
        peerEntries.delete(raw.senderId);
        broadcastToPorts(raw, raw.senderId);

        return;
      }
      case 'peer-query': {
        for (const peer of peerEntries.values()) {
          if (peer.tabId === raw.senderId) continue;
          postToPort(port, {
            kind: 'peer-state',
            scope,
            senderId: peer.tabId,
            state: peer.state,
            tabLockReady: false,
            updatedAt: peer.updatedAt,
            v: PROTOCOL_VERSION,
          });
        }

        return;
      }
      case 'peer-publish': {
        broadcastToPorts(raw, raw.senderId);

        return;
      }
      case 'tab-message': {
        if (!activeTerm || raw.targetEpoch !== activeTerm.epoch) return;
        const listeners = tabMessageListeners.get(raw.topic);

        if (!listeners) return;
        for (const listener of [...listeners]) {
          try {
            listener({ payload: raw.payload, senderId: raw.senderId });
          } catch {
            // Isolate listener errors.
          }
        }

        return;
      }
      case 'rpc-request': {
        const term = activeTerm;

        if (
          !term ||
          term.steppingDown ||
          term.abortController.signal.aborted ||
          (raw.targetEpoch !== 0 && raw.targetEpoch !== term.epoch)
        ) {
          postToPort(port, {
            epoch: term?.epoch ?? currentEpoch,
            errorCode: 'leader-changed',
            errorMessage: 'Worker host is not active for requested epoch.',
            kind: 'rpc-response',
            leaderId: hostId,
            ok: false,
            reqId: raw.reqId,
            scope,
            targetTabId: raw.senderId,
            v: PROTOCOL_VERSION,
          });

          return;
        }

        if (raw.tabLockReady) {
          tabWatchers.watch(raw.senderId);
        }

        void term.readyPromise.then(async () => {
          if (
            term.steppingDown ||
            term.abortController.signal.aborted ||
            activeTerm !== term
          ) {
            postToPort(port, {
              epoch: term.epoch,
              errorCode: 'leader-changed',
              errorMessage: 'Worker host stepped down during RPC.',
              kind: 'rpc-response',
              leaderId: hostId,
              ok: false,
              reqId: raw.reqId,
              scope,
              targetTabId: raw.senderId,
              v: PROTOCOL_VERSION,
            });

            return;
          }

          const handler = term.handlers.get(raw.method);

          if (!handler) {
            postToPort(port, {
              epoch: term.epoch,
              errorCode: 'method-not-found',
              errorMessage: `No handler registered for "${raw.method}".`,
              kind: 'rpc-response',
              leaderId: hostId,
              ok: false,
              reqId: raw.reqId,
              scope,
              targetTabId: raw.senderId,
              v: PROTOCOL_VERSION,
            });

            return;
          }

          try {
            const result = await handler(raw.payload, {
              epoch: term.epoch,
              senderId: raw.senderId,
              signal: term.abortController.signal,
              termId: term.termId,
            });

            if (
              term.steppingDown ||
              term.abortController.signal.aborted ||
              activeTerm !== term
            ) {
              postToPort(port, {
                epoch: term.epoch,
                errorCode: 'leader-changed',
                errorMessage: 'Worker host stepped down before RPC completed.',
                kind: 'rpc-response',
                leaderId: hostId,
                ok: false,
                reqId: raw.reqId,
                scope,
                targetTabId: raw.senderId,
                v: PROTOCOL_VERSION,
              });

              return;
            }

            postToPort(port, {
              epoch: term.epoch,
              kind: 'rpc-response',
              leaderId: hostId,
              ok: true,
              reqId: raw.reqId,
              result,
              scope,
              targetTabId: raw.senderId,
              v: PROTOCOL_VERSION,
            });
          } catch (error) {
            const errorCode =
              error instanceof MultiTabCoordinatorError
                ? error.code
                : 'rpc-error';
            const errorMessage =
              error instanceof Error ? error.message : String(error);

            postToPort(port, {
              epoch: term.epoch,
              errorCode,
              errorMessage,
              kind: 'rpc-response',
              leaderId: hostId,
              ok: false,
              reqId: raw.reqId,
              scope,
              targetTabId: raw.senderId,
              v: PROTOCOL_VERSION,
            });
          }
        });

        break;
      }
      default: {
        break;
      }
    }
  };

  const connectPort = (port: MessagePortLike): (() => void) => {
    if (closed) return () => {};
    ports.set(port, { tabId: null });
    const onMessage = (event: MessagePortEventLike) => {
      handlePortMessage(port, event.data);
    };

    port.addEventListener('message', onMessage);
    port.start?.();

    let detached = false;

    return () => {
      if (detached) return;
      detached = true;
      port.removeEventListener('message', onMessage);
      const info = ports.get(port);

      ports.delete(port);
      if (info?.tabId && portByTabId.get(info.tabId) === port) {
        tabWatchers.unwatch(info.tabId);
        portByTabId.delete(info.tabId);
        handleDeadTab(info.tabId);
      }
    };
  };

  const close = (): Promise<void> => {
    if (closingPromise) return closingPromise;
    closed = true;
    role = 'closed';
    electionAbort.abort();
    tabWatchers.clear();
    broadcastToPorts({
      kind: 'worker-close',
      leaderId: hostId,
      scope,
      v: PROTOCOL_VERSION,
    });
    closingPromise = (async () => {
      await tearDownLeadership();
      for (const port of [...ports.keys()]) {
        try {
          port.close?.();
        } catch {
          // Ignore close errors.
        }
      }
      ports.clear();
      portByTabId.clear();
      peerEntries.clear();
    })();

    return closingPromise;
  };

  const host: MultiTabWorkerHost = Object.freeze({
    close,
    connectPort,
    portCount: () => ports.size,
    scope,
    status: () =>
      Object.freeze({
        epoch: currentEpoch,
        leaderId: role === 'leader' ? hostId : null,
        mode: 'shared-worker' as const,
        role,
        scope,
        tabId: hostId,
      }),
    tabId: hostId,
  });

  registerMultiTabHostInternal(host, {
    clock,
    hasService: (serviceKey) => mountedServices.has(serviceKey),
    locks: effectiveLocks,
    mountService: (serviceKey, lifecycle) => {
      const prev = mountedServices.get(serviceKey);

      if (prev) {
        prev.unmounted = true;
        const prevTd = prev.teardown;

        prev.teardown = null;
        if (prevTd) {
          activeTerm?.teardowns.delete(prevTd);
          void Promise.resolve(prevTd()).catch(() => {});
        }
      }
      const entry: MountedServiceEntry = {
        lifecycle,
        teardown: null,
        unmounted: false,
      };

      mountedServices.set(serviceKey, entry);
      if (
        activeTerm &&
        !activeTerm.steppingDown &&
        !activeTerm.abortController.signal.aborted
      ) {
        const term = activeTerm;
        const startPromise = startServiceOnTerm(term, entry);

        term.readyPromise = term.readyPromise.then(() => startPromise);
      }

      return () => {
        entry.unmounted = true;
        if (mountedServices.get(serviceKey) === entry) {
          mountedServices.delete(serviceKey);
        }
        const td = entry.teardown;

        entry.teardown = null;
        if (td) {
          activeTerm?.teardowns.delete(td);
          void Promise.resolve(td()).catch(() => {});
        }
      };
    },
    subscribeTabMessages: (topic, listener) => {
      let set = tabMessageListeners.get(topic);

      if (!set) {
        set = new Set();
        tabMessageListeners.set(topic, set);
      }
      const wrapped = listener as (
        msg: Readonly<{ payload: unknown; senderId: string }>
      ) => void;

      set.add(wrapped);

      return () => {
        set.delete(wrapped);
        if (set.size === 0) tabMessageListeners.delete(topic);
      };
    },
  });

  return host;
};

/**
 * Creates a browser multi-tab coordinator providing `navigator.locks` leader election,
 * monotonic epoch fencing, optional `SharedWorker` transport with automatic fallback to
 * `'broadcast-locks'`, bfcache `pagehide`/`freeze` step-down, and ephemeral peer state.
 */
export const createMultiTabCoordinator = (
  options: CreateMultiTabCoordinatorOptions
): MultiTabCoordinator => {
  const scope = validateScope(options.scope);
  const teardownTimeoutMs = validatePositiveMs(
    options.teardownTimeoutMs,
    DEFAULT_TEARDOWN_TIMEOUT_MS,
    'teardownTimeoutMs'
  );
  const workerConnectTimeoutMs = validatePositiveMs(
    options.workerConnectTimeoutMs,
    DEFAULT_WORKER_CONNECT_TIMEOUT_MS,
    'workerConnectTimeoutMs'
  );
  const clock = options.clock ?? systemClock;
  const tabId = options.tabId ?? mintRandomId('tab', clock);
  const hasCustomLocks = options.locks !== undefined;
  const nativeWebLocks = hasWebLocksSupport();
  const canUseCrossTabLocks = hasCustomLocks || nativeWebLocks;
  const locks: SyncLocks =
    options.locks ?? (nativeWebLocks ? createWebLocks() : createMemoryLocks());

  let closed = false;
  let suspended = false;
  let closingPromise: Promise<void> | null = null;
  let inFlightTeardown: Promise<void> | null = null;
  let mode: MultiTabMode = 'single-tab';
  let role: MultiTabRole = 'electing';
  let currentEpoch = 0;
  let maxSeenEpoch = 0;
  let attachmentGen = 0;
  let currentLeaderId: string | null = null;
  let lastAcceptedLeader: Readonly<{ epoch: number; leaderId: string }> | null =
    null;
  let localPeerState: unknown = null;
  let peerPublishSeq = 0;
  let rpcSeq = 0;
  let tabLockRelease: SyncRelease | null = null;
  let tabLockReady = false;
  let tabLockPromise: Promise<void> | null = null;
  let leaderLockRelease: SyncRelease | null = null;
  let electionAbort: AbortController | null = null;
  let activeTerm: LeaderTermState | null = null;
  let channel: MultiTabChannel | null = null;
  let channelOwnedByUs = false;
  let channelUnsub: (() => void) | null = null;
  let workerPort: MessagePortLike | null = null;
  let workerPortUnsub: (() => void) | null = null;
  let pendingWorkerPort: Readonly<{
    cleanup: () => void;
    port: MessagePortLike;
  }> | null = null;
  let browserCleanup: (() => void) | null = null;

  const mountedServices = new Map<string, MountedServiceEntry>();
  const statusListeners = new Set<
    (status: MultiTabCoordinatorStatus) => void
  >();
  const peerListeners = new Set<
    (peers: readonly MultiTabPeerEntry[]) => void
  >();
  const topicListeners = new Map<string, Set<(msg: MultiTabMessage) => void>>();
  const leaderTopicListeners = new Map<
    string,
    Set<(msg: MultiTabMessage) => void>
  >();
  const tabMessageListeners = new Map<
    string,
    Set<(msg: Readonly<{ payload: unknown; senderId: string }>) => void>
  >();
  const resumeListeners = new Set<() => void>();
  const peerEntries = new Map<string, MultiTabPeerEntry>();
  const lastLeaderSeqByKey = new Map<string, number>();

  interface PendingRpc {
    cancelTimer: () => void;
    reject: (error: Error) => void;
    resolve: (value: unknown) => void;
    targetEpoch: number;
    targetLeaderId: string;
  }
  const pendingRpcs = new Map<string, PendingRpc>();
  const leaderWaiters = new Set<() => void>();

  const snapshotStatus = (): MultiTabCoordinatorStatus =>
    Object.freeze({
      epoch: currentEpoch,
      leaderId: currentLeaderId,
      mode,
      role,
      scope,
      tabId,
    });

  const notifyStatus = (): void => {
    const snap = snapshotStatus();

    for (const listener of [...statusListeners]) {
      try {
        listener(snap);
      } catch {
        // Isolate status subscriber errors.
      }
    }
    if (
      role === 'leader' ||
      (role === 'follower' && currentLeaderId !== null && currentEpoch > 0) ||
      role === 'closed'
    ) {
      for (const wake of [...leaderWaiters]) {
        leaderWaiters.delete(wake);
        wake();
      }
    }
  };

  const snapshotPeers = <TState = unknown>(): ReadonlyArray<
    MultiTabPeerEntry<TState>
  > =>
    [...peerEntries.values()]
      .sort((a, b) => (a.tabId < b.tabId ? -1 : a.tabId > b.tabId ? 1 : 0))
      .map((entry) =>
        Object.freeze({
          state: entry.state as TState,
          tabId: entry.tabId,
          updatedAt: entry.updatedAt,
        })
      );

  const deliverPeerSnapshot = (
    listener: (peers: readonly MultiTabPeerEntry[]) => void,
    snap: readonly MultiTabPeerEntry[]
  ): void => {
    try {
      listener(snap);
    } catch {
      // Isolate peer subscriber errors.
    }
  };

  const notifyPeers = (): void => {
    const snap = snapshotPeers();

    for (const listener of [...peerListeners]) {
      deliverPeerSnapshot(listener, snap);
    }
  };

  const failPendingRpcs = (
    code: MultiTabCoordinatorErrorCode,
    message: string
  ): void => {
    for (const [reqId, pending] of [...pendingRpcs]) {
      pendingRpcs.delete(reqId);
      pending.cancelTimer();
      pending.reject(new MultiTabCoordinatorError(code, message));
    }
  };

  const postWire = (envelope: WireEnvelope): void => {
    if (workerPort) {
      try {
        Reflect.apply(workerPort.postMessage, workerPort, [envelope]);
      } catch {
        // Ignore closed port writes.
      }

      return;
    }
    if (channel) {
      Reflect.apply(channel.postMessage, channel, [envelope]);
    }
  };

  const handleDeadTab = (deadTabId: string): void => {
    if (peerEntries.delete(deadTabId)) {
      notifyPeers();
    }
    if (activeTerm) {
      for (const listener of [...activeTerm.disconnectListeners]) {
        try {
          listener(deadTabId);
        } catch {
          // Isolate disconnect listener failures.
        }
      }
    }
  };

  const tabWatchers = createTabWatcherRegistry(
    scope,
    canUseCrossTabLocks ? locks : null,
    tabId,
    handleDeadTab
  );

  const acquireTabLock = (): Promise<void> => {
    if (!canUseCrossTabLocks || tabLockReady || closed || suspended) {
      return Promise.resolve();
    }
    if (tabLockPromise) return tabLockPromise;
    const ac = new AbortController();

    tabLockPromise = locks
      .hold(tabLockName(scope, tabId), ac.signal)
      .then((release) => {
        if (!release) return;
        if (closed || suspended) {
          release();

          return;
        }
        tabLockRelease = release;
        tabLockReady = true;
      })
      .catch(() => {})
      .finally(() => {
        tabLockPromise = null;
      });

    return tabLockPromise;
  };

  const releaseTabLock = (expected?: SyncRelease | null): void => {
    if (expected !== undefined && tabLockRelease !== expected) {
      return;
    }
    tabLockReady = false;
    const release = tabLockRelease;

    tabLockRelease = null;
    release?.();
  };

  const cleanupPendingWorkerPort = (sendBye: boolean): void => {
    const pending = pendingWorkerPort;

    if (!pending) return;
    pendingWorkerPort = null;
    pending.cleanup();
    if (sendBye) {
      try {
        Reflect.apply(pending.port.postMessage, pending.port, [
          {
            kind: 'worker-bye',
            scope,
            tabId,
            v: PROTOCOL_VERSION,
          } satisfies WireEnvelope,
        ]);
      } catch {
        // Ignore closed port errors.
      }
    }
    try {
      pending.port.close?.();
    } catch {
      // Ignore close errors.
    }
  };

  const deliverTopic = (
    map: Map<string, Set<(msg: MultiTabMessage) => void>>,
    message: MultiTabMessage
  ): void => {
    const set = map.get(message.topic);

    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(message);
      } catch {
        // Isolate topic subscriber errors.
      }
    }
  };

  const computeLeaderEpoch = async (): Promise<number> => {
    const minEpoch = Math.max(maxSeenEpoch, currentEpoch) + 1;

    if (options.epochCounter) {
      const next = Math.max(
        await options.epochCounter.next(scope, minEpoch),
        minEpoch
      );

      maxSeenEpoch = Math.max(maxSeenEpoch, next);
      bumpFallbackEpochFloor(locks, scope, next);

      return next;
    }

    const lsNext = readAndBumpLocalStorageEpoch(scope, minEpoch);
    const next = nextFallbackEpoch(locks, scope, lsNext);

    if (next > lsNext) {
      writeLocalStorageEpoch(scope, next);
    }
    maxSeenEpoch = Math.max(maxSeenEpoch, next);

    return next;
  };

  const startServiceOnTerm = (
    term: LeaderTermState,
    entry: MountedServiceEntry
  ): Promise<void> => {
    if (
      entry.unmounted ||
      term.steppingDown ||
      term.abortController.signal.aborted
    ) {
      return Promise.resolve();
    }
    const startPromise = (async () => {
      try {
        const teardown = await entry.lifecycle(term.ctx);

        if (typeof teardown === 'function') {
          if (
            entry.unmounted ||
            term.steppingDown ||
            term.abortController.signal.aborted
          ) {
            await Promise.resolve(teardown()).catch(() => {});
          } else {
            entry.teardown = teardown;
            term.teardowns.add(teardown);
          }
        }
      } catch {
        // Surface missing handlers via RPC errors rather than aborting election.
      }
    })();

    term.pendingStarts.add(startPromise);
    void startPromise.finally(() => {
      term.pendingStarts.delete(startPromise);
    });

    return startPromise;
  };

  const beginLeadership = async (
    expectedRelease: SyncRelease | null
  ): Promise<void> => {
    let epoch = 0;

    try {
      epoch = await computeLeaderEpoch();
    } catch {
      if (expectedRelease && leaderLockRelease === expectedRelease) {
        leaderLockRelease = null;
        expectedRelease();
      }

      return;
    }

    if (
      closed ||
      suspended ||
      epoch <= 0 ||
      (expectedRelease !== null && leaderLockRelease !== expectedRelease)
    ) {
      if (expectedRelease && leaderLockRelease === expectedRelease) {
        leaderLockRelease = null;
        expectedRelease();
      }

      return;
    }

    cleanupPendingWorkerPort(true);
    currentEpoch = epoch;
    maxSeenEpoch = Math.max(maxSeenEpoch, epoch);
    currentLeaderId = tabId;
    lastAcceptedLeader = { epoch, leaderId: tabId };
    lastLeaderSeqByKey.clear();
    attachmentGen += 1;
    role = 'leader';

    const abortController = new AbortController();
    let readyResolve = () => {};
    const readyPromise = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    const termId = mintRandomId('term', clock);

    const term: LeaderTermState = {
      abortController,
      broadcastSeq: 0,
      ctx: {
        broadcast: (topic, payload) => {
          if (term.abortController.signal.aborted) return;
          term.broadcastSeq += 1;
          const seq = term.broadcastSeq;

          if (mode === 'broadcast-locks') {
            postWire({
              epoch: term.epoch,
              kind: 'leader-broadcast',
              leaderId: tabId,
              payload,
              scope,
              seq,
              topic,
              v: PROTOCOL_VERSION,
            });
          }
          const localMsg: MultiTabMessage = Object.freeze({
            epoch: term.epoch,
            leaderId: tabId,
            payload,
            senderId: tabId,
            seq,
            source: 'leader',
            topic,
          });

          deliverTopic(leaderTopicListeners, localMsg);
          deliverTopic(topicListeners, localMsg);
        },
        get epoch() {
          return term.epoch;
        },
        onTabDisconnect: (listener) => {
          term.disconnectListeners.add(listener);

          return () => {
            term.disconnectListeners.delete(listener);
          };
        },
        registerHandler: (method, handler) => {
          term.handlers.set(
            method,
            handler as (payload: unknown, ctx: MultiTabRpcContext) => unknown
          );

          return () => {
            if (term.handlers.get(method) === handler) {
              term.handlers.delete(method);
            }
          };
        },
        sendToTab: (targetTabId, topic, payload) => {
          if (term.abortController.signal.aborted) return;
          term.broadcastSeq += 1;
          const seq = term.broadcastSeq;

          if (targetTabId === tabId) {
            const localMsg: MultiTabMessage = Object.freeze({
              epoch: term.epoch,
              leaderId: tabId,
              payload,
              senderId: tabId,
              seq,
              source: 'leader',
              topic,
            });

            deliverTopic(leaderTopicListeners, localMsg);
            deliverTopic(topicListeners, localMsg);

            return;
          }
          if (mode === 'broadcast-locks') {
            postWire({
              epoch: term.epoch,
              kind: 'leader-unicast',
              leaderId: tabId,
              payload,
              scope,
              seq,
              targetTabId,
              topic,
              v: PROTOCOL_VERSION,
            });
          }
        },
        signal: abortController.signal,
        teardownTimeoutMs,
        termId,
      },
      disconnectListeners: new Set(),
      epoch,
      handlers: new Map(),
      pendingStarts: new Set(),
      readyPromise,
      readyResolve,
      servicesReady: false,
      steppingDown: false,
      teardowns: new Set(),
      termId,
    };

    activeTerm = term;
    // Fail any follower RPCs awaiting a crashed prior leader so reads retry locally and writes fail fast.
    failPendingRpcs(
      'leader-changed',
      'Promoted to leader while RPC was in flight.'
    );
    notifyStatus();

    const entries = [...mountedServices.values()];

    await Promise.all(entries.map((entry) => startServiceOnTerm(term, entry)));
    if (
      term.steppingDown ||
      term.abortController.signal.aborted ||
      closed ||
      suspended
    ) {
      term.readyResolve();

      return;
    }
    term.servicesReady = true;
    term.readyResolve();

    if (mode === 'broadcast-locks' && !term.abortController.signal.aborted) {
      postWire({
        epoch: term.epoch,
        kind: 'leader-hello',
        leaderId: tabId,
        scope,
        v: PROTOCOL_VERSION,
      });
    }
  };

  const tearDownLeadership = (broadcastStepdown: boolean): Promise<void> => {
    if (inFlightTeardown) return inFlightTeardown;
    const teardownPromise = (async () => {
      const term = activeTerm;

      if (term) {
        term.steppingDown = true;
        term.readyResolve();
        if (broadcastStepdown && mode === 'broadcast-locks') {
          postWire({
            epoch: term.epoch,
            kind: 'leader-stepdown',
            leaderId: tabId,
            scope,
            v: PROTOCOL_VERSION,
          });
        }
        const deadline = clock.now() + teardownTimeoutMs;

        if (term.pendingStarts.size > 0) {
          await waitWithTimeout(
            Promise.allSettled([...term.pendingStarts]),
            Math.max(10, deadline - clock.now()),
            clock
          );
        }
        const teardowns = [...term.teardowns];

        term.teardowns.clear();
        for (const entry of mountedServices.values()) {
          entry.teardown = null;
        }
        if (teardowns.length > 0) {
          await waitWithTimeout(
            Promise.allSettled(
              teardowns.map((fn) => Promise.resolve().then(() => fn()))
            ),
            Math.max(10, deadline - clock.now()),
            clock
          );
        }
        term.abortController.abort();
        if (activeTerm === term) {
          activeTerm = null;
        }
      }
      const release = leaderLockRelease;

      leaderLockRelease = null;
      release?.();
    })().finally(() => {
      if (inFlightTeardown === teardownPromise) {
        inFlightTeardown = null;
      }
    });

    inFlightTeardown = teardownPromise;

    return teardownPromise;
  };

  const acceptLeaderAnnouncement = (epoch: number, leaderId: string): void => {
    if (leaderId === tabId) return;
    if (epoch < currentEpoch) {
      // Drop stale zombie leader announcements.
      return;
    }
    if (
      epoch === currentEpoch &&
      currentLeaderId !== null &&
      currentLeaderId !== leaderId
    ) {
      // Surviving peer saw an equal epoch from a prior leader; prompt true lock holder to bump.
      if (mode === 'broadcast-locks') {
        postWire({
          kind: 'epoch-nack',
          scope,
          seenEpoch: currentEpoch,
          senderId: tabId,
          v: PROTOCOL_VERSION,
        });
      }

      return;
    }
    if (activeTerm) {
      // Should never overlap under valid Web Locks; ignore foreign announcement while lock held.
      return;
    }
    const changed =
      epoch !== currentEpoch ||
      currentLeaderId !== leaderId ||
      role !== 'follower';

    if (epoch !== currentEpoch || currentLeaderId !== leaderId) {
      lastLeaderSeqByKey.clear();
    }
    currentEpoch = epoch;
    maxSeenEpoch = Math.max(maxSeenEpoch, epoch);
    currentLeaderId = leaderId;
    lastAcceptedLeader = { epoch, leaderId };
    role = 'follower';
    if (changed) {
      attachmentGen += 1;
      failPendingRpcs('leader-changed', 'Multi-tab leader changed.');
      notifyStatus();
    }
  };

  const isAuthoritativeLeaderFrame = (
    epoch: number,
    leaderId: string
  ): boolean => {
    if (epoch < currentEpoch) return false;
    if (epoch > currentEpoch) {
      acceptLeaderAnnouncement(epoch, leaderId);
    }

    return epoch === currentEpoch && currentLeaderId === leaderId;
  };

  const handleIncomingEnvelope = (raw: unknown): void => {
    if (closed || suspended || !isWireEnvelope(raw, scope)) return;

    switch (raw.kind) {
      case 'leader-hello': {
        if (raw.leaderId === tabId) return;
        const matchesPreviousLeader =
          lastAcceptedLeader !== null &&
          raw.epoch === lastAcceptedLeader.epoch &&
          raw.leaderId === lastAcceptedLeader.leaderId;

        if (
          !matchesPreviousLeader &&
          raw.epoch <= maxSeenEpoch &&
          (raw.epoch < currentEpoch ||
            (raw.epoch === currentEpoch && currentLeaderId !== raw.leaderId))
        ) {
          // Prompt newly elected leader to advance past our seen epoch if it missed earlier traffic.
          if (mode === 'broadcast-locks') {
            postWire({
              kind: 'epoch-nack',
              scope,
              seenEpoch: maxSeenEpoch,
              senderId: tabId,
              v: PROTOCOL_VERSION,
            });
          }

          return;
        }
        acceptLeaderAnnouncement(raw.epoch, raw.leaderId);

        return;
      }
      case 'epoch-nack': {
        if (
          !activeTerm ||
          activeTerm.abortController.signal.aborted ||
          raw.seenEpoch < activeTerm.epoch
        ) {
          return;
        }
        const bumped = raw.seenEpoch + 1;

        activeTerm.epoch = bumped;
        currentEpoch = bumped;
        maxSeenEpoch = Math.max(maxSeenEpoch, bumped);
        if (options.epochCounter) {
          void Promise.resolve(options.epochCounter.next(scope, bumped));
        } else {
          writeLocalStorageEpoch(scope, bumped);
        }
        notifyStatus();
        postWire({
          epoch: bumped,
          kind: 'leader-hello',
          leaderId: tabId,
          scope,
          v: PROTOCOL_VERSION,
        });

        return;
      }
      case 'leader-probe': {
        if (raw.senderId === tabId) return;
        if (activeTerm && activeTerm.servicesReady) {
          postWire({
            epoch: activeTerm.epoch,
            kind: 'leader-hello',
            leaderId: tabId,
            scope,
            v: PROTOCOL_VERSION,
          });
        }

        return;
      }
      case 'leader-stepdown': {
        if (raw.leaderId === tabId) return;
        if (raw.epoch === currentEpoch && raw.leaderId === currentLeaderId) {
          currentLeaderId = null;
          role = 'electing';
          failPendingRpcs('leader-changed', 'Multi-tab leader stepped down.');
          notifyStatus();
        }

        return;
      }
      case 'leader-broadcast': {
        if (raw.leaderId === tabId) return;
        if (!isAuthoritativeLeaderFrame(raw.epoch, raw.leaderId)) return;
        const seqKey = `b:${raw.epoch}:${raw.leaderId}:${raw.topic}`;
        const prevSeq = lastLeaderSeqByKey.get(seqKey) ?? 0;

        if (raw.seq <= prevSeq) return;
        lastLeaderSeqByKey.set(seqKey, raw.seq);
        const msg: MultiTabMessage = Object.freeze({
          epoch: raw.epoch,
          leaderId: raw.leaderId,
          payload: raw.payload,
          senderId: raw.leaderId,
          seq: raw.seq,
          source: 'leader',
          topic: raw.topic,
        });

        deliverTopic(leaderTopicListeners, msg);
        deliverTopic(topicListeners, msg);

        return;
      }
      case 'leader-unicast': {
        if (raw.targetTabId !== tabId) return;
        if (!isAuthoritativeLeaderFrame(raw.epoch, raw.leaderId)) return;
        const seqKey = `u:${raw.epoch}:${raw.leaderId}:${raw.topic}`;
        const prevSeq = lastLeaderSeqByKey.get(seqKey) ?? 0;

        if (raw.seq <= prevSeq) return;
        lastLeaderSeqByKey.set(seqKey, raw.seq);
        const msg: MultiTabMessage = Object.freeze({
          epoch: raw.epoch,
          leaderId: raw.leaderId,
          payload: raw.payload,
          senderId: raw.leaderId,
          seq: raw.seq,
          source: 'leader',
          topic: raw.topic,
        });

        deliverTopic(leaderTopicListeners, msg);
        deliverTopic(topicListeners, msg);

        return;
      }
      case 'peer-publish': {
        if (raw.senderId === tabId) return;
        // Peer pub/sub is intentionally NOT fenced by leader epoch transitions.
        const msg: MultiTabMessage = Object.freeze({
          epoch: raw.epoch,
          leaderId: currentLeaderId,
          payload: raw.payload,
          senderId: raw.senderId,
          seq: raw.seq,
          source: 'peer',
          topic: raw.topic,
        });

        deliverTopic(topicListeners, msg);

        return;
      }
      case 'peer-state': {
        if (raw.senderId === tabId) return;
        if (raw.tabLockReady) {
          tabWatchers.watch(raw.senderId);
        }
        if (raw.state === null) {
          if (peerEntries.delete(raw.senderId)) {
            notifyPeers();
          }
        } else {
          peerEntries.set(raw.senderId, {
            state: raw.state,
            tabId: raw.senderId,
            updatedAt: raw.updatedAt,
          });
          notifyPeers();
        }

        return;
      }
      case 'peer-query': {
        if (raw.senderId === tabId) return;
        if (localPeerState !== null) {
          postWire({
            kind: 'peer-state',
            scope,
            senderId: tabId,
            state: localPeerState,
            tabLockReady,
            updatedAt: clock.now(),
            v: PROTOCOL_VERSION,
          });
        }

        return;
      }
      case 'peer-leave': {
        if (raw.senderId === tabId) return;
        tabWatchers.unwatch(raw.senderId);
        handleDeadTab(raw.senderId);

        return;
      }
      case 'tab-message': {
        if (
          !activeTerm ||
          raw.targetLeaderId !== tabId ||
          raw.targetEpoch !== activeTerm.epoch
        ) {
          return;
        }
        const listeners = tabMessageListeners.get(raw.topic);

        if (!listeners) return;
        for (const listener of [...listeners]) {
          try {
            listener({ payload: raw.payload, senderId: raw.senderId });
          } catch {
            // Isolate listener errors.
          }
        }

        return;
      }
      case 'rpc-request': {
        if (raw.senderId === tabId) return;
        const term = activeTerm;

        if (!term) return;
        if (
          term.steppingDown ||
          term.abortController.signal.aborted ||
          (raw.targetEpoch !== 0 && raw.targetEpoch !== term.epoch)
        ) {
          postWire({
            epoch: term.epoch,
            errorCode: 'leader-changed',
            errorMessage: 'Leader epoch no longer active.',
            kind: 'rpc-response',
            leaderId: tabId,
            ok: false,
            reqId: raw.reqId,
            scope,
            targetTabId: raw.senderId,
            v: PROTOCOL_VERSION,
          });

          return;
        }
        if (raw.tabLockReady) {
          tabWatchers.watch(raw.senderId);
        }

        void term.readyPromise.then(async () => {
          if (
            term.steppingDown ||
            term.abortController.signal.aborted ||
            activeTerm !== term
          ) {
            postWire({
              epoch: term.epoch,
              errorCode: 'leader-changed',
              errorMessage: 'Leader stepped down during RPC.',
              kind: 'rpc-response',
              leaderId: tabId,
              ok: false,
              reqId: raw.reqId,
              scope,
              targetTabId: raw.senderId,
              v: PROTOCOL_VERSION,
            });

            return;
          }

          const handler = term.handlers.get(raw.method);

          if (!handler) {
            postWire({
              epoch: term.epoch,
              errorCode: 'method-not-found',
              errorMessage: `No handler registered for "${raw.method}".`,
              kind: 'rpc-response',
              leaderId: tabId,
              ok: false,
              reqId: raw.reqId,
              scope,
              targetTabId: raw.senderId,
              v: PROTOCOL_VERSION,
            });

            return;
          }

          try {
            const result = await handler(raw.payload, {
              epoch: term.epoch,
              senderId: raw.senderId,
              signal: term.abortController.signal,
              termId: term.termId,
            });

            if (
              term.steppingDown ||
              term.abortController.signal.aborted ||
              activeTerm !== term
            ) {
              postWire({
                epoch: term.epoch,
                errorCode: 'leader-changed',
                errorMessage: 'Leader stepped down before RPC completed.',
                kind: 'rpc-response',
                leaderId: tabId,
                ok: false,
                reqId: raw.reqId,
                scope,
                targetTabId: raw.senderId,
                v: PROTOCOL_VERSION,
              });

              return;
            }

            postWire({
              epoch: term.epoch,
              kind: 'rpc-response',
              leaderId: tabId,
              ok: true,
              reqId: raw.reqId,
              result,
              scope,
              targetTabId: raw.senderId,
              v: PROTOCOL_VERSION,
            });
          } catch (error) {
            const errorCode =
              error instanceof MultiTabCoordinatorError
                ? error.code
                : 'rpc-error';
            const errorMessage =
              error instanceof Error ? error.message : String(error);

            postWire({
              epoch: term.epoch,
              errorCode,
              errorMessage,
              kind: 'rpc-response',
              leaderId: tabId,
              ok: false,
              reqId: raw.reqId,
              scope,
              targetTabId: raw.senderId,
              v: PROTOCOL_VERSION,
            });
          }
        });

        return;
      }
      case 'rpc-response': {
        if (raw.targetTabId !== tabId) return;
        const pending = pendingRpcs.get(raw.reqId);

        if (!pending) return;
        if (
          raw.epoch !== pending.targetEpoch ||
          raw.leaderId !== pending.targetLeaderId
        ) {
          return;
        }
        pendingRpcs.delete(raw.reqId);
        pending.cancelTimer();
        if (raw.ok) {
          pending.resolve(raw.result);
        } else {
          pending.reject(
            new MultiTabCoordinatorError(
              raw.errorCode ?? 'rpc-error',
              raw.errorMessage ?? 'Multi-tab RPC failed.'
            )
          );
        }

        break;
      }
      default: {
        break;
      }
    }
  };

  const detachBroadcastChannel = (): void => {
    channelUnsub?.();
    channelUnsub = null;
    if (channel && channelOwnedByUs) {
      channel.close();
    }
    channel = null;
    channelOwnedByUs = false;
  };

  const attachEstablishedWorkerPort = (
    worker: SharedWorkerLike,
    port: MessagePortLike,
    readyData: Readonly<{ epoch: number; leaderId: string }>
  ): void => {
    electionAbort?.abort();
    electionAbort = null;
    detachBroadcastChannel();
    if (pendingWorkerPort?.port === port) {
      pendingWorkerPort.cleanup();
      pendingWorkerPort = null;
    }

    mode = 'shared-worker';
    workerPort = port;
    failPendingRpcs('leader-changed', 'Adopted SharedWorker host.');
    const nextEpoch = Math.max(readyData.epoch, currentEpoch);

    if (nextEpoch !== currentEpoch || currentLeaderId !== readyData.leaderId) {
      lastLeaderSeqByKey.clear();
    }
    currentEpoch = nextEpoch;
    maxSeenEpoch = Math.max(maxSeenEpoch, nextEpoch);
    currentLeaderId = readyData.leaderId;
    lastAcceptedLeader = { epoch: nextEpoch, leaderId: readyData.leaderId };
    attachmentGen += 1;
    role = 'follower';
    if (readyData.epoch < nextEpoch) {
      postWire({
        kind: 'epoch-nack',
        scope,
        seenEpoch: nextEpoch,
        senderId: tabId,
        v: PROTOCOL_VERSION,
      });
    }

    const handleWorkerLoss = () => {
      if (workerPort !== port || closed || suspended) return;
      workerPortUnsub?.();
      workerPortUnsub = null;
      workerPort = null;
      try {
        port.close?.();
      } catch {
        // Ignore close errors.
      }
      currentLeaderId = null;
      attachmentGen += 1;
      role = 'electing';
      failPendingRpcs('leader-changed', 'SharedWorker host closed.');
      notifyStatus();
      void startBroadcastLocksMode();
    };

    const onMessage = (ev: MessagePortEventLike) => {
      if (isWireEnvelope(ev.data, scope)) {
        if (ev.data.kind === 'worker-ready') {
          acceptLeaderAnnouncement(ev.data.epoch, ev.data.leaderId);

          return;
        }
        if (ev.data.kind === 'worker-close') {
          handleWorkerLoss();

          return;
        }
      }
      handleIncomingEnvelope(ev.data);
    };

    const onPortError = () => {
      handleWorkerLoss();
    };

    port.addEventListener('message', onMessage);
    port.addEventListener('messageerror', onPortError);
    worker.addEventListener?.('error', onPortError);
    workerPortUnsub = () => {
      port.removeEventListener('message', onMessage);
      port.removeEventListener('messageerror', onPortError);
      worker.removeEventListener?.('error', onPortError);
    };
    notifyStatus();
    if (localPeerState !== null) {
      postWire({
        kind: 'peer-state',
        scope,
        senderId: tabId,
        state: localPeerState,
        tabLockReady,
        updatedAt: clock.now(),
        v: PROTOCOL_VERSION,
      });
    }
  };

  const startBroadcastLocksMode = async (): Promise<void> => {
    if (closed || suspended || workerPort) return;
    if (!canUseCrossTabLocks) {
      // Never open a shared BroadcastChannel with private process-local locks.
      mode = 'single-tab';
      await beginLeadership(null);

      return;
    }

    const ch = options.channel ?? createBrowserBroadcastChannel(scope);

    if (!ch) {
      // Even without BroadcastChannel, still acquire the shared scope lock so we never split-brain with a SharedWorker.
      mode = 'single-tab';
      const ac = new AbortController();

      electionAbort = ac;
      const release = await locks.hold(leaderLockName(scope), ac.signal);

      if (!release) return;
      if (closed || suspended || ac.signal.aborted || workerPort) {
        release();

        return;
      }
      leaderLockRelease = release;
      await beginLeadership(release);

      return;
    }

    mode = 'broadcast-locks';
    channel = ch;
    channelOwnedByUs = options.channel === undefined;
    channelUnsub = ch.subscribe((event) => {
      handleIncomingEnvelope(event.data);
    });

    await acquireTabLock();
    if (closed || suspended || workerPort) return;

    postWire({
      kind: 'leader-probe',
      scope,
      senderId: tabId,
      v: PROTOCOL_VERSION,
    });
    postWire({
      kind: 'peer-query',
      scope,
      senderId: tabId,
      v: PROTOCOL_VERSION,
    });
    if (localPeerState !== null) {
      postWire({
        kind: 'peer-state',
        scope,
        senderId: tabId,
        state: localPeerState,
        tabLockReady,
        updatedAt: clock.now(),
        v: PROTOCOL_VERSION,
      });
    }

    const ac = new AbortController();

    electionAbort = ac;
    const release = await locks.hold(leaderLockName(scope), ac.signal);

    if (!release) return;
    if (closed || suspended || ac.signal.aborted || workerPort) {
      release();

      return;
    }
    leaderLockRelease = release;
    await beginLeadership(release);
  };

  const trySharedWorkerMode = async (): Promise<boolean> => {
    if (!options.sharedWorker || closed || suspended) return false;

    let worker: SharedWorkerLike | null | undefined;

    try {
      worker = options.sharedWorker();
    } catch {
      return false;
    }
    if (!worker || !worker.port) return false;

    await acquireTabLock();
    if (closed || suspended) return false;

    const { port } = worker;
    const activeWorker = worker;

    return await new Promise<boolean>((resolve) => {
      let settled = false;

      const detachInit = () => {
        activeWorker.removeEventListener?.('error', onError);
        port.removeEventListener('message', onInitMessage);
      };

      const finish = (ok: boolean, keepPendingForLateReady: boolean) => {
        if (settled) return;
        settled = true;
        cancelTimer();
        if (!ok && !keepPendingForLateReady) {
          detachInit();
          try {
            port.close?.();
          } catch {
            // Ignore close errors.
          }
        }
        resolve(ok);
      };

      const onError = () => {
        if (pendingWorkerPort?.port === port) {
          cleanupPendingWorkerPort(false);
        }
        finish(false, false);
      };

      const onInitMessage = (event: MessagePortEventLike) => {
        const { data } = event;

        if (!isWireEnvelope(data, scope)) return;
        if (data.kind === 'worker-ready') {
          if (closed || suspended || activeTerm || leaderLockRelease) {
            detachInit();
            if (pendingWorkerPort?.port === port) {
              pendingWorkerPort = null;
            }
            try {
              Reflect.apply(port.postMessage, port, [
                {
                  kind: 'worker-bye',
                  scope,
                  tabId,
                  v: PROTOCOL_VERSION,
                } satisfies WireEnvelope,
              ]);
              port.close?.();
            } catch {
              // Ignore close errors.
            }
            finish(false, false);

            return;
          }
          const requiredFloor = Math.max(maxSeenEpoch, currentEpoch);

          if (data.epoch < requiredFloor) {
            // Worker booted in an isolated realm at a lower epoch than our fallback history:
            // ask it to bump above our floor before adopting it.
            try {
              Reflect.apply(port.postMessage, port, [
                {
                  kind: 'worker-hello',
                  minEpoch: requiredFloor,
                  scope,
                  tabId,
                  tabLockReady,
                  v: PROTOCOL_VERSION,
                } satisfies WireEnvelope,
              ]);
            } catch {
              detachInit();
              finish(false, false);
            }

            return;
          }
          detachInit();
          attachEstablishedWorkerPort(activeWorker, port, data);
          finish(true, false);
        }
      };

      const cancelTimer = clock.wait(workerConnectTimeoutMs, () => {
        if (settled) return;
        // Keep port listening for late worker-ready while falling back so slow worker init never strands this tab.
        pendingWorkerPort = {
          cleanup: detachInit,
          port,
        };
        finish(false, true);
      });

      activeWorker.addEventListener?.('error', onError);
      port.addEventListener('message', onInitMessage);
      port.start?.();
      try {
        Reflect.apply(port.postMessage, port, [
          {
            kind: 'worker-hello',
            minEpoch: maxSeenEpoch,
            scope,
            tabId,
            tabLockReady,
            v: PROTOCOL_VERSION,
          } satisfies WireEnvelope,
        ]);
      } catch {
        finish(false, false);
      }
    });
  };

  const boot = async (): Promise<void> => {
    const connectedWorker = await trySharedWorkerMode();

    if (connectedWorker || closed || suspended) return;
    await startBroadcastLocksMode();
  };

  const suspendForLifecycle = (): void => {
    if (closed || suspended) return;
    suspended = true;
    electionAbort?.abort();
    electionAbort = null;
    cleanupPendingWorkerPort(true);
    if (localPeerState !== null) {
      postWire({
        kind: 'peer-leave',
        scope,
        senderId: tabId,
        v: PROTOCOL_VERSION,
      });
    }
    if (workerPort) {
      postWire({
        kind: 'worker-bye',
        scope,
        tabId,
        v: PROTOCOL_VERSION,
      });
      workerPortUnsub?.();
      workerPortUnsub = null;
      try {
        workerPort.close?.();
      } catch {
        // Ignore close errors.
      }
      workerPort = null;
    }
    failPendingRpcs('leader-changed', 'Tab suspended for pagehide/freeze.');
    tabWatchers.clear();
    const capturedTabLock = tabLockRelease;

    void tearDownLeadership(true).finally(() => {
      releaseTabLock(capturedTabLock);
      detachBroadcastChannel();
    });
    currentLeaderId = null;
    attachmentGen += 1;
    role = 'electing';
    notifyStatus();
  };

  const resumeFromLifecycle = (): void => {
    if (closed || !suspended) return;
    suspended = false;
    void (async () => {
      if (inFlightTeardown) {
        await inFlightTeardown;
      }
      if (closed || suspended) return;
      await boot();
      if (closed || suspended) return;
      for (const listener of [...resumeListeners]) {
        try {
          listener();
        } catch {
          // Isolate resume listeners.
        }
      }
    })();
  };

  if (
    globalThis.window !== undefined &&
    typeof globalThis.window.addEventListener === 'function'
  ) {
    const win = globalThis.window;
    const doc = (
      globalThis as Readonly<{
        document?: Readonly<{
          addEventListener?: (type: string, listener: () => void) => void;
          removeEventListener?: (type: string, listener: () => void) => void;
        }>;
      }>
    ).document;

    const onPageHide = () => {
      suspendForLifecycle();
    };
    const onPageShow = (event: unknown) => {
      if (
        typeof event === 'object' &&
        event !== null &&
        'persisted' in event &&
        (event as { persisted?: unknown }).persisted === true
      ) {
        resumeFromLifecycle();
      }
    };
    const onFreeze = () => {
      suspendForLifecycle();
    };
    const onResume = () => {
      resumeFromLifecycle();
    };

    win.addEventListener('pagehide', onPageHide);
    win.addEventListener('pageshow', onPageShow);
    doc?.addEventListener?.('freeze', onFreeze);
    doc?.addEventListener?.('resume', onResume);
    browserCleanup = () => {
      win.removeEventListener('pagehide', onPageHide);
      win.removeEventListener('pageshow', onPageShow);
      doc?.removeEventListener?.('freeze', onFreeze);
      doc?.removeEventListener?.('resume', onResume);
    };
  }

  void boot();

  const waitForLeader = (
    remainingMs: number,
    method: string,
    signal?: AbortSignal
  ): Promise<void> => {
    if (closed) {
      return Promise.reject(
        new MultiTabCoordinatorError('closed', 'Coordinator is closed.')
      );
    }
    if (
      role === 'leader' ||
      (role === 'follower' && currentLeaderId !== null && currentEpoch > 0)
    ) {
      return Promise.resolve();
    }
    if (signal?.aborted) {
      return Promise.reject(
        new MultiTabCoordinatorError('aborted', 'Request was aborted.')
      );
    }
    if (remainingMs <= 0) {
      return Promise.reject(
        new MultiTabCoordinatorError(
          'timeout',
          `Multi-tab RPC "${method}" timed out waiting for leader.`
        )
      );
    }

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        cancelTimer();
        signal?.removeEventListener('abort', onAbort);
        leaderWaiters.delete(wake);
      };
      const onAbort = () => {
        cleanup();
        reject(new MultiTabCoordinatorError('aborted', 'Request was aborted.'));
      };
      const cancelTimer = clock.wait(Math.max(1, remainingMs), () => {
        cleanup();
        reject(
          new MultiTabCoordinatorError(
            'timeout',
            `Multi-tab RPC "${method}" timed out waiting for leader.`
          )
        );
      });
      const wake = () => {
        cleanup();
        if (closed) {
          reject(
            new MultiTabCoordinatorError('closed', 'Coordinator is closed.')
          );
        } else {
          resolve();
        }
      };

      leaderWaiters.add(wake);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  };

  const requestOnce = async <TReq, TRes>(
    method: string,
    payload: TReq,
    deadline: number,
    signal?: AbortSignal
  ): Promise<TRes> => {
    await waitForLeader(deadline - clock.now(), method, signal);
    if (closed) {
      throw new MultiTabCoordinatorError('closed', 'Coordinator is closed.');
    }

    if (
      activeTerm &&
      !activeTerm.steppingDown &&
      !activeTerm.abortController.signal.aborted
    ) {
      const term = activeTerm;

      await term.readyPromise;
      if (
        term.steppingDown ||
        term.abortController.signal.aborted ||
        activeTerm !== term
      ) {
        throw new MultiTabCoordinatorError(
          'leader-changed',
          'Leader stepped down.'
        );
      }
      const handler = term.handlers.get(method);

      if (!handler) {
        throw new MultiTabCoordinatorError(
          'method-not-found',
          `No handler registered for "${method}".`
        );
      }

      const result = (await handler(payload, {
        epoch: term.epoch,
        senderId: tabId,
        signal: signal ?? term.abortController.signal,
        termId: term.termId,
      })) as TRes;

      if (
        term.steppingDown ||
        term.abortController.signal.aborted ||
        activeTerm !== term
      ) {
        throw new MultiTabCoordinatorError(
          'leader-changed',
          'Leader stepped down before RPC completed.'
        );
      }

      return result;
    }

    const targetEpoch = currentEpoch;
    const targetLeaderId = currentLeaderId;

    if (!targetLeaderId || targetEpoch <= 0) {
      throw new MultiTabCoordinatorError(
        'leader-changed',
        'Multi-tab leader is unavailable.'
      );
    }

    const remainingMs = deadline - clock.now();

    if (remainingMs <= 0) {
      throw new MultiTabCoordinatorError(
        'timeout',
        `Multi-tab RPC "${method}" timed out.`
      );
    }

    rpcSeq += 1;
    const reqId = `${tabId}:r:${rpcSeq}`;

    return await new Promise<TRes>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new MultiTabCoordinatorError('aborted', 'Request was aborted.'));

        return;
      }

      const onAbort = () => {
        const entry = pendingRpcs.get(reqId);

        if (!entry) return;
        pendingRpcs.delete(reqId);
        entry.cancelTimer();
        reject(new MultiTabCoordinatorError('aborted', 'Request was aborted.'));
      };

      const cancelTimer = clock.wait(Math.max(1, remainingMs), () => {
        signal?.removeEventListener('abort', onAbort);
        if (!pendingRpcs.delete(reqId)) return;
        reject(
          new MultiTabCoordinatorError(
            'timeout',
            `Multi-tab RPC "${method}" timed out.`
          )
        );
      });

      pendingRpcs.set(reqId, {
        cancelTimer,
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
        resolve: (value) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(value as TRes);
        },
        targetEpoch,
        targetLeaderId,
      });

      signal?.addEventListener('abort', onAbort, { once: true });

      postWire({
        kind: 'rpc-request',
        method,
        payload,
        reqId,
        scope,
        senderId: tabId,
        tabLockReady,
        targetEpoch,
        v: PROTOCOL_VERSION,
      });
    });
  };

  const request = async <TReq = unknown, TRes = unknown>(
    method: string,
    payload: TReq,
    reqOptions: MultiTabRequestOptions = {}
  ): Promise<TRes> => {
    const retryOnFailover = reqOptions.retryOnFailover ?? true;
    const timeoutMs = validatePositiveMs(
      reqOptions.timeoutMs,
      DEFAULT_RPC_TIMEOUT_MS,
      'timeoutMs'
    );
    const deadline = clock.now() + timeoutMs;
    let attempts = 0;

    while (true) {
      try {
        return await requestOnce<TReq, TRes>(
          method,
          payload,
          deadline,
          reqOptions.signal
        );
      } catch (error) {
        if (
          !retryOnFailover ||
          closed ||
          reqOptions.signal?.aborted ||
          !(error instanceof MultiTabCoordinatorError) ||
          error.code !== 'leader-changed' ||
          attempts >= MAX_RPC_FAILOVER_RETRIES ||
          clock.now() >= deadline
        ) {
          throw error;
        }
        attempts += 1;
      }
    }
  };

  const sendToLeader = <TPayload>(topic: string, payload: TPayload): void => {
    if (closed || suspended) return;
    if (activeTerm && !activeTerm.abortController.signal.aborted) {
      const listeners = tabMessageListeners.get(topic);

      if (!listeners) return;
      for (const listener of [...listeners]) {
        try {
          listener({ payload, senderId: tabId });
        } catch {
          // Isolate listener errors.
        }
      }

      return;
    }
    if (!currentLeaderId || currentEpoch <= 0) return;
    postWire({
      kind: 'tab-message',
      payload,
      scope,
      senderId: tabId,
      targetEpoch: currentEpoch,
      targetLeaderId: currentLeaderId,
      topic,
      v: PROTOCOL_VERSION,
    });
  };

  const publish = <TPayload>(topic: string, payload: TPayload): void => {
    if (closed || suspended) return;
    peerPublishSeq += 1;
    postWire({
      epoch: currentEpoch,
      kind: 'peer-publish',
      payload,
      scope,
      senderId: tabId,
      seq: peerPublishSeq,
      topic,
      v: PROTOCOL_VERSION,
    });
  };

  const setPeerState = <TState>(state: TState | null): void => {
    if (closed) return;
    localPeerState = state;
    if (suspended) return;
    postWire({
      kind: 'peer-state',
      scope,
      senderId: tabId,
      state,
      tabLockReady,
      updatedAt: clock.now(),
      v: PROTOCOL_VERSION,
    });
  };

  const subscribe = <TPayload = unknown>(
    topic: string,
    listener: (message: MultiTabMessage<TPayload>) => void
  ): (() => void) => {
    let set = topicListeners.get(topic);

    if (!set) {
      set = new Set();
      topicListeners.set(topic, set);
    }
    const wrapped = listener as (msg: MultiTabMessage) => void;

    set.add(wrapped);

    return () => {
      set.delete(wrapped);
      if (set.size === 0) topicListeners.delete(topic);
    };
  };

  const close = (): Promise<void> => {
    if (closingPromise) return closingPromise;
    closed = true;
    browserCleanup?.();
    browserCleanup = null;
    electionAbort?.abort();
    electionAbort = null;
    cleanupPendingWorkerPort(true);

    // Post leave/bye synchronously before awaiting teardown so React StrictMode
    // remounts never interleave an old tab's leave after a new mount's join.
    postWire({
      kind: 'peer-leave',
      scope,
      senderId: tabId,
      v: PROTOCOL_VERSION,
    });
    if (workerPort) {
      postWire({
        kind: 'worker-bye',
        scope,
        tabId,
        v: PROTOCOL_VERSION,
      });
    }

    role = 'closed';
    currentLeaderId = null;
    failPendingRpcs('closed', 'Coordinator was closed.');
    tabWatchers.clear();
    notifyStatus();

    closingPromise = (async () => {
      await tearDownLeadership(true);
      releaseTabLock();
      workerPortUnsub?.();
      workerPortUnsub = null;
      if (workerPort) {
        try {
          workerPort.close?.();
        } catch {
          // Ignore close errors.
        }
        workerPort = null;
      }
      detachBroadcastChannel();
      peerEntries.clear();
      statusListeners.clear();
      peerListeners.clear();
      topicListeners.clear();
      leaderTopicListeners.clear();
      tabMessageListeners.clear();
      resumeListeners.clear();
    })();

    return closingPromise;
  };

  const coordinator: MultiTabCoordinator = Object.freeze({
    close,
    peers: snapshotPeers,
    publish,
    scope,
    setPeerState,
    status: snapshotStatus,
    subscribe,
    subscribePeers: <TState = unknown>(
      listener: (peers: ReadonlyArray<MultiTabPeerEntry<TState>>) => void
    ) => {
      const wrapped = listener as (peers: readonly MultiTabPeerEntry[]) => void;

      peerListeners.add(wrapped);

      return () => {
        peerListeners.delete(wrapped);
      };
    },
    subscribeStatus: (listener) => {
      statusListeners.add(listener);

      return () => {
        statusListeners.delete(listener);
      };
    },
    tabId,
  });

  registerMultiTabHostInternal(coordinator, {
    attachmentGeneration: () => attachmentGen,
    clock,
    hasService: (serviceKey) => mountedServices.has(serviceKey),
    locks,
    mountService: (serviceKey, lifecycle) => {
      const prev = mountedServices.get(serviceKey);

      if (prev) {
        prev.unmounted = true;
        const prevTd = prev.teardown;

        prev.teardown = null;
        if (prevTd) {
          activeTerm?.teardowns.delete(prevTd);
          void Promise.resolve(prevTd()).catch(() => {});
        }
      }
      const entry: MountedServiceEntry = {
        lifecycle,
        teardown: null,
        unmounted: false,
      };

      mountedServices.set(serviceKey, entry);
      if (
        activeTerm &&
        !activeTerm.steppingDown &&
        !activeTerm.abortController.signal.aborted
      ) {
        const term = activeTerm;
        const startPromise = startServiceOnTerm(term, entry);

        term.readyPromise = term.readyPromise.then(() => startPromise);
      }

      return () => {
        entry.unmounted = true;
        if (mountedServices.get(serviceKey) === entry) {
          mountedServices.delete(serviceKey);
        }
        const td = entry.teardown;

        entry.teardown = null;
        if (td) {
          activeTerm?.teardowns.delete(td);
          void Promise.resolve(td()).catch(() => {});
        }
      };
    },
    onResume: (listener) => {
      resumeListeners.add(listener);

      return () => {
        resumeListeners.delete(listener);
      };
    },
    request,
    sendToLeader,
    subscribeLeaderTopic: <TPayload = unknown>(
      topic: string,
      listener: (message: MultiTabMessage<TPayload>) => void
    ) => {
      let set = leaderTopicListeners.get(topic);

      if (!set) {
        set = new Set();
        leaderTopicListeners.set(topic, set);
      }
      const wrapped = listener as (msg: MultiTabMessage) => void;

      set.add(wrapped);

      return () => {
        set.delete(wrapped);
        if (set.size === 0) leaderTopicListeners.delete(topic);
      };
    },
    subscribeTabMessages: (topic, listener) => {
      let set = tabMessageListeners.get(topic);

      if (!set) {
        set = new Set();
        tabMessageListeners.set(topic, set);
      }
      const wrapped = listener as (
        msg: Readonly<{ payload: unknown; senderId: string }>
      ) => void;

      set.add(wrapped);

      return () => {
        set.delete(wrapped);
        if (set.size === 0) tabMessageListeners.delete(topic);
      };
    },
  });

  return coordinator;
};
