import type { SyncLocks, SyncRelease } from './locks';
import {
  MultiTabCoordinatorError,
  type MultiTabCoordinatorErrorCode,
  type MultiTabEpochCounter,
  type MultiTabLeaderContext,
  type MultiTabLeaderLifecycle,
  type MultiTabRpcContext,
} from './multi-tab-types';
import type { SyncClock } from './transport';

export type MountedServiceEntry = {
  lifecycle: MultiTabLeaderLifecycle;
  teardown: (() => Promise<void> | void) | null;
  unmounted: boolean;
};

export type LeaderTermState = {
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

export type LeaderRpcRequestEnvelope = Readonly<{
  method: string;
  payload: unknown;
  reqId: string;
  senderId: string;
  tabLockReady?: boolean;
  targetEpoch: number;
}>;

export type LeaderRpcResponsePayload = Readonly<{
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
  v: 1;
}>;

export type TabMessageListenerMap = Map<
  string,
  Set<(msg: Readonly<{ payload: unknown; senderId: string }>) => void>
>;

/**
 * Unified monotonic leader-epoch allocation shared by both the SharedWorker host
 * and the browser tab coordinator. Always floors on `Math.max(currentEpoch, maxSeenEpoch, minFloor)`
 * so neither path can ever mint an epoch at or below a previously observed epoch.
 */
export const allocateNextLeaderEpoch = async (
  options: Readonly<{
    bumpFallbackEpochFloor: (
      locks: SyncLocks,
      scope: string,
      epoch: number
    ) => void;
    currentEpoch: number;
    epochCounter?: MultiTabEpochCounter;
    getEpochFloor?: () => number;
    locks: SyncLocks;
    maxSeenEpoch: number;
    minFloor?: number;
    nextFallbackEpoch: (
      locks: SyncLocks,
      scope: string,
      minEpoch: number
    ) => number;
    readAndBumpLocalStorageEpoch: (scope: string, minEpoch: number) => number;
    scope: string;
    writeLocalStorageEpoch: (scope: string, epoch: number) => void;
  }>
): Promise<number> => {
  const computeMinEpoch = (): number =>
    Math.max(
      options.currentEpoch,
      options.maxSeenEpoch,
      options.minFloor ?? 0,
      options.getEpochFloor?.() ?? 0
    ) + 1;

  const minEpoch = computeMinEpoch();

  if (options.epochCounter) {
    let next = Math.max(
      await options.epochCounter.next(options.scope, minEpoch),
      minEpoch
    );

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const updatedMin = computeMinEpoch();

      if (next >= updatedMin) break;
      next = Math.max(
        await options.epochCounter.next(options.scope, updatedMin),
        updatedMin
      );
    }

    options.bumpFallbackEpochFloor(options.locks, options.scope, next);

    return next;
  }

  const lsNext = options.readAndBumpLocalStorageEpoch(options.scope, minEpoch);
  const next = options.nextFallbackEpoch(options.locks, options.scope, lsNext);

  if (next > lsNext) {
    options.writeLocalStorageEpoch(options.scope, next);
  }

  return next;
};

/** Starts a mounted service on `term`, tearing down immediately if aborted during startup. */
export const startServiceOnTerm = (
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

/** Registers or replaces a leader-mounted service and returns its unmount callback. */
export const mountLeaderService = (
  mountedServices: Map<string, MountedServiceEntry>,
  getActiveTerm: () => LeaderTermState | null,
  serviceKey: string,
  lifecycle: MultiTabLeaderLifecycle
): (() => void) => {
  const prev = mountedServices.get(serviceKey);

  if (prev) {
    prev.unmounted = true;
    const prevTd = prev.teardown;

    prev.teardown = null;
    if (prevTd) {
      getActiveTerm()?.teardowns.delete(prevTd);
      void Promise.resolve(prevTd()).catch(() => {});
    }
  }
  const entry: MountedServiceEntry = {
    lifecycle,
    teardown: null,
    unmounted: false,
  };

  mountedServices.set(serviceKey, entry);
  const currentTerm = getActiveTerm();

  if (
    currentTerm &&
    !currentTerm.steppingDown &&
    !currentTerm.abortController.signal.aborted
  ) {
    const startPromise = startServiceOnTerm(currentTerm, entry);

    currentTerm.readyPromise = currentTerm.readyPromise.then(
      () => startPromise
    );
  }

  return () => {
    entry.unmounted = true;
    if (mountedServices.get(serviceKey) === entry) {
      mountedServices.delete(serviceKey);
    }
    const td = entry.teardown;

    entry.teardown = null;
    if (td) {
      getActiveTerm()?.teardowns.delete(td);
      void Promise.resolve(td()).catch(() => {});
    }
  };
};

/** Subscribes a listener to leader-bound tab messages for `topic`. */
export const subscribeTabMessageTopic = <TPayload = unknown>(
  tabMessageListeners: TabMessageListenerMap,
  topic: string,
  listener: (message: Readonly<{ payload: TPayload; senderId: string }>) => void
): (() => void) => {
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
};

/** Delivers a tab message to all listeners for `topic`, isolating thrown errors. */
export const deliverTabMessages = (
  tabMessageListeners: TabMessageListenerMap,
  topic: string,
  senderId: string,
  payload: unknown
): void => {
  const listeners = tabMessageListeners.get(topic);

  if (!listeners) return;
  for (const listener of [...listeners]) {
    try {
      listener({ payload, senderId });
    } catch {
      // Isolate listener errors.
    }
  }
};

/**
 * Awaits pending service starts and runs registered teardowns within `teardownTimeoutMs`,
 * aborts the term signal, clears the active term slot, and releases the leader lock.
 */
export const tearDownLeaderTerm = async (
  options: Readonly<{
    clearActiveTermIf: (term: LeaderTermState) => void;
    clock: SyncClock;
    getActiveTerm: () => LeaderTermState | null;
    mountedServices: Map<string, MountedServiceEntry>;
    onBeforeWait?: (term: LeaderTermState) => void;
    releaseLeaderLock: () => SyncRelease | null;
    teardownTimeoutMs: number;
    waitWithTimeout: (
      promise: Promise<unknown>,
      timeoutMs: number,
      clock?: SyncClock
    ) => Promise<void>;
  }>
): Promise<void> => {
  const term = options.getActiveTerm();

  if (term) {
    term.steppingDown = true;
    term.readyResolve();
    options.onBeforeWait?.(term);

    const deadline = options.clock.now() + options.teardownTimeoutMs;

    if (term.pendingStarts.size > 0) {
      await options.waitWithTimeout(
        Promise.allSettled([...term.pendingStarts]),
        Math.max(10, deadline - options.clock.now()),
        options.clock
      );
    }
    const teardowns = [...term.teardowns];

    term.teardowns.clear();
    for (const entry of options.mountedServices.values()) {
      entry.teardown = null;
    }
    if (teardowns.length > 0) {
      await options.waitWithTimeout(
        Promise.allSettled(
          teardowns.map((fn) => Promise.resolve().then(() => fn()))
        ),
        Math.max(10, deadline - options.clock.now()),
        options.clock
      );
    }
    term.abortController.abort();
    options.clearActiveTermIf(term);
  }
  const release = options.releaseLeaderLock();

  release?.();
};

/**
 * Single RPC request dispatcher shared by the SharedWorker host and tab coordinator.
 * Enforces epoch fencing before and after awaiting `term.readyPromise` and handler completion.
 */
export const dispatchLeaderRpcRequest = (
  options: Readonly<{
    currentEpoch: number;
    getActiveTerm: () => LeaderTermState | null;
    leaderId: string;
    onWatchTab?: (tabId: string) => void;
    raw: LeaderRpcRequestEnvelope;
    reply: (response: LeaderRpcResponsePayload) => void;
    replyWhenNoTerm: boolean;
    roleLabel: 'Leader' | 'Worker host';
    scope: string;
  }>
): void => {
  const { leaderId, raw, reply, roleLabel, scope } = options;
  const term = options.getActiveTerm();

  if (!term) {
    if (!options.replyWhenNoTerm) return;
    reply({
      epoch: options.currentEpoch,
      errorCode: 'leader-changed',
      errorMessage: `${roleLabel} is not active for requested epoch.`,
      kind: 'rpc-response',
      leaderId,
      ok: false,
      reqId: raw.reqId,
      scope,
      targetTabId: raw.senderId,
      v: 1,
    });

    return;
  }

  if (
    term.steppingDown ||
    term.abortController.signal.aborted ||
    (raw.targetEpoch !== 0 && raw.targetEpoch !== term.epoch)
  ) {
    reply({
      epoch: term.epoch,
      errorCode: 'leader-changed',
      errorMessage: `${roleLabel} epoch no longer active.`,
      kind: 'rpc-response',
      leaderId,
      ok: false,
      reqId: raw.reqId,
      scope,
      targetTabId: raw.senderId,
      v: 1,
    });

    return;
  }

  if (raw.tabLockReady) {
    options.onWatchTab?.(raw.senderId);
  }

  void term.readyPromise.then(async () => {
    if (
      term.steppingDown ||
      term.abortController.signal.aborted ||
      options.getActiveTerm() !== term
    ) {
      reply({
        epoch: term.epoch,
        errorCode: 'leader-changed',
        errorMessage: `${roleLabel} stepped down during RPC.`,
        kind: 'rpc-response',
        leaderId,
        ok: false,
        reqId: raw.reqId,
        scope,
        targetTabId: raw.senderId,
        v: 1,
      });

      return;
    }

    const handler = term.handlers.get(raw.method);

    if (!handler) {
      reply({
        epoch: term.epoch,
        errorCode: 'method-not-found',
        errorMessage: `No handler registered for "${raw.method}".`,
        kind: 'rpc-response',
        leaderId,
        ok: false,
        reqId: raw.reqId,
        scope,
        targetTabId: raw.senderId,
        v: 1,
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
        options.getActiveTerm() !== term
      ) {
        reply({
          epoch: term.epoch,
          errorCode: 'leader-changed',
          errorMessage: `${roleLabel} stepped down before RPC completed.`,
          kind: 'rpc-response',
          leaderId,
          ok: false,
          reqId: raw.reqId,
          scope,
          targetTabId: raw.senderId,
          v: 1,
        });

        return;
      }

      reply({
        epoch: term.epoch,
        kind: 'rpc-response',
        leaderId,
        ok: true,
        reqId: raw.reqId,
        result,
        scope,
        targetTabId: raw.senderId,
        v: 1,
      });
    } catch (error) {
      const errorCode =
        error instanceof MultiTabCoordinatorError ? error.code : 'rpc-error';
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      reply({
        epoch: term.epoch,
        errorCode,
        errorMessage,
        kind: 'rpc-response',
        leaderId,
        ok: false,
        reqId: raw.reqId,
        scope,
        targetTabId: raw.senderId,
        v: 1,
      });
    }
  });
};
