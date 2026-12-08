import type { SyncLocks } from './locks';
import type { SyncClock } from './transport';

/** Transport and election topology active on a `MultiTabCoordinator`. */
export type MultiTabMode = 'broadcast-locks' | 'shared-worker' | 'single-tab';

/** Lifecycle leadership role reported by a `MultiTabCoordinator` or `MultiTabWorkerHost`. */
export type MultiTabRole = 'closed' | 'electing' | 'follower' | 'leader';

/** Current leadership, epoch, topology, and identity snapshot for a multi-tab coordinator. */
export type MultiTabCoordinatorStatus = Readonly<{
  epoch: number;
  leaderId: string | null;
  mode: MultiTabMode;
  role: MultiTabRole;
  scope: string;
  tabId: string;
}>;

/** DOM-free message event accepted by `MessagePortLike` and `MultiTabChannel`. */
export type MessagePortEventLike = Readonly<{
  data?: unknown;
}>;

/**
 * Runtime-neutral `MessagePort` / `Worker` structural port shared across
 * `SharedWorker` coordination and `WorkspaceQueryStore` Worker RPC.
 */
export type MessagePortLike = Readonly<{
  addEventListener: (
    type: 'message' | 'messageerror',
    listener: (event: MessagePortEventLike) => void
  ) => void;
  close?: () => void;
  postMessage: (data: unknown) => void;
  removeEventListener: (
    type: 'message' | 'messageerror',
    listener: (event: MessagePortEventLike) => void
  ) => void;
  start?: () => void;
}>;

/** Runtime-neutral `SharedWorker` structural handle exposing both worker errors and its `MessagePort`. */
export type SharedWorkerLike = Readonly<{
  addEventListener?: (
    type: 'error',
    listener: (event: unknown) => void
  ) => void;
  port: MessagePortLike;
  removeEventListener?: (
    type: 'error',
    listener: (event: unknown) => void
  ) => void;
}>;

/** Minimal `BroadcastChannel`-compatible bus for browser runtimes and deterministic tests. */
export type MultiTabChannel = Readonly<{
  close: () => void;
  postMessage: (data: unknown) => void;
  subscribe: (listener: (event: MessagePortEventLike) => void) => () => void;
}>;

/** Message delivered to `MultiTabCoordinator.subscribe(topic, listener)`. */
export type MultiTabMessage<TPayload = unknown> = Readonly<{
  epoch: number;
  leaderId: string | null;
  payload: TPayload;
  senderId: string;
  seq: number;
  source: 'leader' | 'peer';
  topic: string;
}>;

/** Live ephemeral peer-tab entry managed by `setPeerState` / `peers` / `subscribePeers`. */
export type MultiTabPeerEntry<TState = unknown> = Readonly<{
  state: TState;
  tabId: string;
  updatedAt: number;
}>;

/** Monotonic epoch counter invoked strictly while holding the exclusive scope lock. */
export type MultiTabEpochCounter = Readonly<{
  next: (scope: string, minEpoch: number) => Promise<number> | number;
}>;

/** Common host contract implemented by both `MultiTabCoordinator` and `MultiTabWorkerHost`. */
export type MultiTabResourceHost = Readonly<{
  readonly scope: string;
  readonly tabId: string;
}>;

/** Error codes thrown by multi-tab coordination RPC and validation boundaries. */
export type MultiTabCoordinatorErrorCode =
  | 'aborted'
  | 'closed'
  | 'invalid-argument'
  | 'leader-changed'
  | 'method-not-found'
  | 'rpc-error'
  | 'timeout';

/** Typed error raised by multi-tab coordinator operations. */
export class MultiTabCoordinatorError extends Error {
  readonly code: MultiTabCoordinatorErrorCode;

  constructor(code: MultiTabCoordinatorErrorCode, message: string) {
    super(message);
    this.name = 'MultiTabCoordinatorError';
    this.code = code;
  }
}

/** Options passed to `createMultiTabCoordinator`. */
export type CreateMultiTabCoordinatorOptions = Readonly<{
  /** Optional custom channel override (defaults to browser `BroadcastChannel` when locks are available). */
  channel?: MultiTabChannel;
  /** Optional deterministic clock for virtual-time simulation and testing. */
  clock?: SyncClock;
  /** Optional monotonic epoch counter invoked strictly under the exclusive leader lock. */
  epochCounter?: MultiTabEpochCounter;
  /** Optional custom `SyncLocks` driver (defaults to `navigator.locks` when supported). */
  locks?: SyncLocks;
  /** Non-empty coordination scope identifier (`1..256` UTF-16 units). */
  scope: string;
  /**
   * Optional lazy `SharedWorker` factory. Falls back silently to `'broadcast-locks'`
   * when `SharedWorker` is unsupported, returns nullish, throws, emits `'error'`,
   * or misses `workerConnectTimeoutMs`.
   */
  sharedWorker?: () => SharedWorkerLike | null | undefined;
  /** Optional explicit tab identifier (defaults to cryptographically random ID). */
  tabId?: string;
  /** Bounded deadline in ms for leader teardowns before releasing the exclusive lock (default `2_000`). */
  teardownTimeoutMs?: number;
  /** Bounded handshake deadline in ms for `SharedWorker` startup before fallback (default `1_500`). */
  workerConnectTimeoutMs?: number;
}>;

/** Browser multi-tab coordinator owning leader election, epoch fencing, and cross-tab messaging. */
export type MultiTabCoordinator = MultiTabResourceHost &
  Readonly<{
    /** Runs leader teardowns (bounded by `teardownTimeoutMs`), releases locks, and closes channels. */
    close: () => Promise<void>;
    /** Returns current known live peer tabs (excluding self). */
    peers: <TState = unknown>() => ReadonlyArray<MultiTabPeerEntry<TState>>;
    /** Publishes an unfenced peer message (`source: 'peer'`) to all other tabs on `topic`. */
    publish: <TPayload>(topic: string, payload: TPayload) => void;
    /** Advertises or clears (`null`) this tab's ephemeral peer state. */
    setPeerState: <TState>(state: TState | null) => void;
    /** Returns the current coordinator status snapshot. */
    status: () => MultiTabCoordinatorStatus;
    /** Subscribes to epoch-fenced leader broadcasts (`source: 'leader'`) and peer publishes (`source: 'peer'`) on `topic`. */
    subscribe: <TPayload = unknown>(
      topic: string,
      listener: (message: MultiTabMessage<TPayload>) => void
    ) => () => void;
    /** Subscribes to peer-tab join, update, and leave/eviction changes. */
    subscribePeers: <TState = unknown>(
      listener: (peers: ReadonlyArray<MultiTabPeerEntry<TState>>) => void
    ) => () => void;
    /** Subscribes to coordinator status transitions (`role`, `epoch`, `leaderId`, `mode`). */
    subscribeStatus: (
      listener: (status: MultiTabCoordinatorStatus) => void
    ) => () => void;
  }>;

/** Options passed to `createMultiTabWorkerHost`. */
export type CreateMultiTabWorkerHostOptions = Readonly<{
  /** Optional deterministic clock for virtual-time simulation and testing. */
  clock?: SyncClock;
  epochCounter?: MultiTabEpochCounter;
  locks?: SyncLocks;
  scope: string;
  teardownTimeoutMs?: number;
}>;

/** `SharedWorker` host acquiring the same scope Web Lock and serving connected tab ports. */
export type MultiTabWorkerHost = MultiTabResourceHost &
  Readonly<{
    close: () => Promise<void>;
    connectPort: (port: MessagePortLike) => () => void;
    portCount: () => number;
    status: () => MultiTabCoordinatorStatus;
  }>;

/** Text-frame physical socket returned by a `MultiTabMuxDial`. */
export type MultiTabMuxSocket = Readonly<{
  close: () => void;
  send: (data: string) => void;
}>;

/** Factory opening ONE physical text-frame multiplexed socket on the elected leader or `SharedWorker`. */
export type MultiTabMuxDial = (
  events: Readonly<{
    closed: (code?: number) => void;
    open: () => void;
    text: (data: string) => void;
  }>
) => MultiTabMuxSocket;

/** Deterministic in-process multi-tab hub for headless runtimes, unit tests, and formal checks. */
export type MemoryMultiTabHub = Readonly<{
  createChannel: (scope: string) => MultiTabChannel;
  createWorkerPortPair: () => Readonly<{
    clientPort: MessagePortLike;
    hostPort: MessagePortLike;
  }>;
  readonly epochCounter: MultiTabEpochCounter;
  readonly locks: SyncLocks;
}>;

/** Internal RPC context provided to leader handlers mounted on a `MultiTabResourceHost`. */
export type MultiTabRpcContext = Readonly<{
  epoch: number;
  senderId: string;
  signal: AbortSignal;
  termId: string;
}>;

/** Internal leader lifecycle context used by first-party adapters. */
export type MultiTabLeaderContext = Readonly<{
  broadcast: <TPayload>(topic: string, payload: TPayload) => void;
  readonly epoch: number;
  onTabDisconnect: (listener: (tabId: string) => void) => () => void;
  registerHandler: <TReq = unknown, TRes = unknown>(
    method: string,
    handler: (payload: TReq, ctx: MultiTabRpcContext) => Promise<TRes> | TRes
  ) => () => void;
  sendToTab: <TPayload>(
    tabId: string,
    topic: string,
    payload: TPayload
  ) => void;
  readonly signal: AbortSignal;
  readonly teardownTimeoutMs: number;
  readonly termId: string;
}>;

/** Internal leader lifecycle hook returning an optional async teardown callback. */
export type MultiTabLeaderLifecycle = (
  ctx: MultiTabLeaderContext
) =>
  | Promise<(() => Promise<void> | void) | void>
  | (() => Promise<void> | void)
  | void;

/** Internal RPC options used by first-party adapters. */
export type MultiTabRequestOptions = Readonly<{
  retryOnFailover?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}>;

/** Internal first-party capability bridge attached to `MultiTabCoordinator` and `MultiTabWorkerHost`. */
export type MultiTabHostInternal = Readonly<{
  attachmentGeneration?: () => number;
  readonly clock: SyncClock;
  hasService: (serviceKey: string) => boolean;
  readonly locks: SyncLocks;
  mountService: (
    serviceKey: string,
    lifecycle: MultiTabLeaderLifecycle
  ) => () => void;
  onResume?: (listener: () => void) => () => void;
  request?: <TReq = unknown, TRes = unknown>(
    method: string,
    payload: TReq,
    options?: MultiTabRequestOptions
  ) => Promise<TRes>;
  sendToLeader?: <TPayload>(topic: string, payload: TPayload) => void;
  subscribeLeaderTopic?: <TPayload = unknown>(
    topic: string,
    listener: (message: MultiTabMessage<TPayload>) => void
  ) => () => void;
  subscribeTabMessages?: <TPayload = unknown>(
    topic: string,
    listener: (
      message: Readonly<{ payload: TPayload; senderId: string }>
    ) => void
  ) => () => void;
}>;

const HOST_INTERNALS = new WeakMap<
  MultiTabResourceHost,
  MultiTabHostInternal
>();

export const registerMultiTabHostInternal = (
  host: MultiTabResourceHost,
  internal: MultiTabHostInternal
): void => {
  HOST_INTERNALS.set(host, internal);
};

export const getMultiTabHostInternal = (
  host: MultiTabResourceHost
): MultiTabHostInternal => {
  const internal = HOST_INTERNALS.get(host);

  if (!internal) {
    throw new MultiTabCoordinatorError(
      'invalid-argument',
      'Expected a MultiTabCoordinator or MultiTabWorkerHost created by createMultiTabCoordinator or createMultiTabWorkerHost.'
    );
  }

  return internal;
};
