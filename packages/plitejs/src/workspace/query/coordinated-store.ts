import {
  getMultiTabHostInternal,
  type MessagePortEventLike,
  type MultiTabCoordinator,
  MultiTabCoordinatorError,
  type MultiTabResourceHost,
} from '../../sync/wire/multi-tab-types';
import type {
  BodyTextExtractor,
  QueryMessagePortLike,
  WorkspaceQueryStore,
} from './types';
import {
  createWorkspaceQueryWorkerClient,
  createWorkspaceQueryWorkerHost,
} from './worker';

/** Options for `mountMultiTabQueryStore`. */
export type MountMultiTabQueryStoreOptions = Readonly<{
  /** Coordinator or `SharedWorker` host owning exclusive SQLite/OPFS writer leadership. */
  host: MultiTabResourceHost;
  /** Optional namespace discriminator if multiple query stores share one host (default `'default'`). */
  namespace?: string;
  /** Lazy factory opening the exclusive SQLite/OPFS `WorkspaceQueryStore` ONLY on the elected leader. */
  openStore: () => Promise<WorkspaceQueryStore> | WorkspaceQueryStore;
}>;

/** Options for `coordinatedWorkspaceQueryStore`. */
export type CoordinatedWorkspaceQueryStoreOptions = Readonly<{
  /** Main-thread plain-text extractor run before sending deltas/rebuilds to the leader store. */
  bodyTextExtractor?: BodyTextExtractor;
  /** Multi-tab coordinator proxying queries and `#20` IVM `watch(spec)` views to the leader or `SharedWorker`. */
  coordinator: MultiTabCoordinator;
  /** Optional namespace discriminator matching `mountMultiTabQueryStore` (default `'default'`). */
  namespace?: string;
  /**
   * Optional lazy store factory auto-mounted on `coordinator` when not already mounted
   * (ignored when connected to a `SharedWorker` host that mounted its own store).
   */
  openStore?: () => Promise<WorkspaceQueryStore> | WorkspaceQueryStore;
  /** Number of docs per streamed chunk during `rebuild()` (default `250`). */
  rebuildChunkSize?: number;
  /** Optional timeout in ms for `rebuild-commit` RPC (default `0` = no timeout). */
  rebuildTimeoutMs?: number;
  /** Opt in to forwarding authorized document snapshots for local SQLite block caching (default `false`). */
  storeBlocks?: boolean;
  /** Timeout in ms for individual query/status RPC calls (default `30_000`). */
  timeoutMs?: number;
}>;

const serviceKeyOf = (namespace: string): string => `query-store:${namespace}`;
const attachMethodOf = (namespace: string): string =>
  `query-store:${namespace}:attach`;
const toHostTopicOf = (namespace: string): string =>
  `query-store:${namespace}:c2h`;
const fromHostTopicOf = (namespace: string): string =>
  `query-store:${namespace}:h2c`;

const LEADER_CHANGED_ERROR_TAG =
  'Query store leader changed while mutation was in flight.';
const MAX_REBUILD_FAILOVER_RETRIES = 3;

let nextQueryClientCounter = 0;

const mintQueryClientId = (): string => {
  nextQueryClientCounter += 1;

  return `qc-${nextQueryClientCounter}-${Math.floor(Math.random() * 0xff_ff_ff_ff).toString(16)}`;
};

type ClientToHostEnvelope =
  | Readonly<{ clientId: string; kind: 'detach' }>
  | Readonly<{ clientId: string; kind: 'msg'; message: unknown }>;

type HostToClientEnvelope = Readonly<{
  clientId: string;
  message: unknown;
}>;

type AttachRpcRequest = Readonly<{ clientId: string }>;
type AttachRpcResponse = Readonly<{
  epoch: number;
  freshHost: boolean;
  termId: string;
}>;

const createLeaderVirtualPort = (
  sendDown: (message: unknown) => void
): Readonly<{
  deliverFromClient: (message: unknown) => void;
  port: QueryMessagePortLike;
}> => {
  const listeners = new Set<(event: MessagePortEventLike) => void>();

  const port: QueryMessagePortLike = Object.freeze({
    addEventListener: (type, listener) => {
      if (type === 'message') {
        listeners.add(listener);
      }
    },
    postMessage: (message) => {
      sendDown(message);
    },
    removeEventListener: (type, listener) => {
      if (type === 'message') {
        listeners.delete(listener);
      }
    },
    start: () => {},
  });

  return {
    deliverFromClient: (message) => {
      for (const listener of [...listeners]) {
        try {
          listener({ data: message });
        } catch {
          // Isolate host listener exceptions.
        }
      }
    },
    port,
  };
};

/**
 * Mounts an exclusive SQLite/OPFS `WorkspaceQueryStore` on a `MultiTabCoordinator`
 * or `MultiTabWorkerHost`, spawning lightweight per-tab `workspace-query-v2`
 * Worker host bridges over the single SQLite store and closing the store BEFORE
 * releasing the exclusive Web Lock.
 */
export const mountMultiTabQueryStore = (
  options: MountMultiTabQueryStoreOptions
): (() => void) => {
  const namespace = options.namespace ?? 'default';
  const internal = getMultiTabHostInternal(options.host);
  const toHostTopic = toHostTopicOf(namespace);
  const fromHostTopic = fromHostTopicOf(namespace);

  return internal.mountService(serviceKeyOf(namespace), async (ctx) => {
    const store = await options.openStore();

    if (ctx.signal.aborted) {
      await store.close().catch(() => {});

      return undefined;
    }

    let steppingDown = false;
    const perClientHosts = new Map<
      string,
      Readonly<{
        close: () => Promise<void>;
        deliverFromClient: (message: unknown) => void;
        ownerTabId: string;
      }>
    >();

    const hostKeyOf = (tabId: string, clientId: string): string =>
      `${tabId}\0${clientId}`;

    const ensureClientHost = (tabId: string, clientId: string) => {
      const key = hostKeyOf(tabId, clientId);
      let existing = perClientHosts.get(key);

      if (existing) return existing;
      const vport = createLeaderVirtualPort((message) => {
        if (
          (steppingDown || ctx.signal.aborted) &&
          typeof message === 'object' &&
          message !== null &&
          (message as { kind?: unknown }).kind === 'watch-snapshot' &&
          (message as { snapshot?: { status?: unknown } }).snapshot?.status ===
            'closed'
        ) {
          // Suppress terminal watch 'closed' frames emitted during leader failover
          // so follower WorkspaceLiveQuery handles survive and resubscribe cleanly.
          return;
        }
        ctx.sendToTab<HostToClientEnvelope>(tabId, fromHostTopic, {
          clientId,
          message,
        });
      });
      const workerHost = createWorkspaceQueryWorkerHost({
        ownsStore: false,
        port: vport.port,
        store,
      });

      existing = {
        close: workerHost.close,
        deliverFromClient: vport.deliverFromClient,
        ownerTabId: tabId,
      };
      perClientHosts.set(key, existing);

      return existing;
    };

    const unregAttach = ctx.registerHandler<
      AttachRpcRequest,
      AttachRpcResponse
    >(attachMethodOf(namespace), (payload, rpcCtx) => {
      const clientId = payload?.clientId ?? 'default';
      const key = hostKeyOf(rpcCtx.senderId, clientId);
      const existed = perClientHosts.has(key);

      ensureClientHost(rpcCtx.senderId, clientId);

      return { epoch: ctx.epoch, freshHost: !existed, termId: ctx.termId };
    });

    const unsubClientMsgs =
      internal.subscribeTabMessages?.<ClientToHostEnvelope>(
        toHostTopic,
        ({ payload, senderId }) => {
          if (steppingDown || ctx.signal.aborted || !payload) return;
          const clientId = payload.clientId ?? 'default';

          if (payload.kind === 'detach') {
            const key = hostKeyOf(senderId, clientId);
            const entry = perClientHosts.get(key);

            if (entry) {
              perClientHosts.delete(key);
              void entry.close().catch(() => {});
            }

            return;
          }
          const hostEntry = ensureClientHost(senderId, clientId);

          hostEntry.deliverFromClient(payload.message);
        }
      ) ?? (() => {});

    const unsubDisconnect = ctx.onTabDisconnect((deadTabId) => {
      for (const [key, entry] of [...perClientHosts.entries()]) {
        if (entry.ownerTabId !== deadTabId) continue;
        perClientHosts.delete(key);
        void entry.close().catch(() => {});
      }
    });

    return async () => {
      steppingDown = true;
      unregAttach();
      unsubClientMsgs();
      unsubDisconnect();
      const hosts = [...perClientHosts.values()];

      perClientHosts.clear();
      await Promise.allSettled(hosts.map((h) => h.close()));
      await store.close().catch(() => {});
    };
  });
};

const READ_METHODS = new Set([
  'aggregateRecords',
  'flush',
  'hybridSearchDocs',
  'queryDocs',
  'queryHierarchy',
  'queryRecords',
  'searchDocs',
  'status',
  'verifyIntegrity',
]);

/**
 * Creates a multi-tab `WorkspaceQueryStore` backed by the single leader-owned
 * (or `SharedWorker`-owned) SQLite/OPFS `WorkspaceQueryStore` using the
 * `workspace-query-v2` Worker protocol over a term-scoped failover-resilient
 * virtual port.
 *
 * Follower `#20` `watch(spec)` handles (and `useWorkspaceQuery`) stay live
 * across leader failovers by remapping per-term watch sequences onto a
 * client-monotonic counter and automatically re-opening watches on promotion.
 */
export const coordinatedWorkspaceQueryStore = (
  options: CoordinatedWorkspaceQueryStoreOptions
): WorkspaceQueryStore => {
  const namespace = options.namespace ?? 'default';
  const internal = getMultiTabHostInternal(options.coordinator);
  const toHostTopic = toHostTopicOf(namespace);
  const fromHostTopic = fromHostTopicOf(namespace);
  const clientId = mintQueryClientId();

  if (options.openStore && !internal.hasService(serviceKeyOf(namespace))) {
    mountMultiTabQueryStore({
      host: options.coordinator,
      namespace,
      openStore: options.openStore,
    });
  }

  let closed = false;
  let attachedEpoch = 0;
  let attachedTermId: string | null = null;
  let attachedTargetKey = '';
  let attachGeneration = 0;
  let activeRebuildAttachGen: number | null = null;
  let attachInFlight: Promise<void> | null = null;
  let nextHostViewId = 0;
  const clientListeners = new Set<(event: MessagePortEventLike) => void>();

  // Track active watches and in-flight/queued RPCs under one ownership record.
  const activeWatches = new Map<
    number,
    {
      clientSeq: number;
      hostEpoch: number;
      hostViewId: number;
      lastHostSeq: number;
      spec: unknown;
    }
  >();
  const hostToClientViewId = new Map<number, number>();
  const pendingRequests = new Map<
    number,
    {
      message: Record<string, unknown>;
      method: string;
      sentTermId: string | null;
    }
  >();

  const currentTargetKey = (): string => {
    const s = options.coordinator.status();
    const gen = internal.attachmentGeneration?.() ?? 0;

    return `${s.leaderId ?? ''}:${s.epoch}:${gen}`;
  };

  const deliverToClientListener = (
    listener: (event: MessagePortEventLike) => void,
    data: unknown
  ): void => {
    try {
      listener({ data });
    } catch {
      // Isolate client listener exceptions.
    }
  };

  const emitToClient = (data: unknown): void => {
    for (const listener of [...clientListeners]) {
      deliverToClientListener(listener, data);
    }
  };

  const postToHost = (message: unknown): void => {
    internal.sendToLeader?.<ClientToHostEnvelope>(toHostTopic, {
      clientId,
      kind: 'msg',
      message,
    });
  };

  const failAllPending = (
    errorCode: 'closed' | 'worker-error',
    errorMessage: string
  ): void => {
    for (const [id] of [...pendingRequests]) {
      pendingRequests.delete(id);
      emitToClient({
        channel: 'workspace-query-v2',
        errorCode,
        errorMessage,
        id,
        kind: 'response',
        ok: false,
      });
    }
  };

  const emitClosedWatches = (): void => {
    for (const [clientViewId, watch] of [...activeWatches]) {
      watch.clientSeq += 1;
      emitToClient({
        channel: 'workspace-query-v2',
        kind: 'watch-snapshot',
        seq: watch.clientSeq,
        snapshot: {
          data: undefined,
          indexGeneration: 0,
          status: 'closed',
          totalCount: 0,
        },
        viewId: clientViewId,
      });
    }
    activeWatches.clear();
    hostToClientViewId.clear();
  };

  const replayOnLeader = (
    newEpoch: number,
    newTermId: string,
    targetKey: string,
    freshHost: boolean
  ): void => {
    const sameTerm =
      !freshHost && attachedTermId !== null && attachedTermId === newTermId;

    if (!sameTerm) {
      attachGeneration += 1;
    }
    attachedEpoch = newEpoch;
    attachedTermId = newTermId;
    attachedTargetKey = targetKey;

    if (!sameTerm) {
      // Fresh host term: re-open every active watch ONCE with a fresh hostViewId.
      hostToClientViewId.clear();
      for (const [clientViewId, watch] of activeWatches) {
        nextHostViewId += 1;
        const hostViewId = nextHostViewId;

        watch.hostViewId = hostViewId;
        watch.hostEpoch = newEpoch;
        watch.lastHostSeq = 0;
        hostToClientViewId.set(hostViewId, clientViewId);
        postToHost({
          channel: 'workspace-query-v2',
          kind: 'watch-open',
          spec: watch.spec,
          viewId: hostViewId,
        });
      }
    }

    // Dispatch unsent queued requests, replay idempotent reads from prior terms/hosts,
    // and fail mutations that were already sent to a different leader term or closed host.
    for (const [id, req] of [...pendingRequests]) {
      if (req.sentTermId === null) {
        if (
          (req.method === 'rebuild-chunk' ||
            req.method === 'rebuild-finalize') &&
          activeRebuildAttachGen !== null &&
          activeRebuildAttachGen !== attachGeneration
        ) {
          pendingRequests.delete(id);
          emitToClient({
            channel: 'workspace-query-v2',
            errorCode: 'worker-error',
            errorMessage: LEADER_CHANGED_ERROR_TAG,
            id,
            kind: 'response',
            ok: false,
          });
          continue;
        }
        if (req.method === 'rebuild-begin') {
          activeRebuildAttachGen = attachGeneration;
        }
        req.sentTermId = newTermId;
        postToHost(req.message);
        continue;
      }
      if (!freshHost && req.sentTermId === newTermId) {
        continue;
      }
      if (READ_METHODS.has(req.method)) {
        req.sentTermId = newTermId;
        postToHost(req.message);
      } else {
        pendingRequests.delete(id);
        emitToClient({
          channel: 'workspace-query-v2',
          errorCode: 'worker-error',
          errorMessage: LEADER_CHANGED_ERROR_TAG,
          id,
          kind: 'response',
          ok: false,
        });
      }
    }
  };

  const ensureAttached = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (attachInFlight) return attachInFlight;
    const run = (async () => {
      try {
        while (true) {
          if (closed) return;
          const targetBefore = currentTargetKey();
          const res = await internal.request?.<
            AttachRpcRequest,
            AttachRpcResponse
          >(
            attachMethodOf(namespace),
            { clientId },
            { retryOnFailover: true, timeoutMs: options.timeoutMs }
          );

          if (closed || !res || res.epoch <= 0) return;
          const targetAfter = currentTargetKey();

          replayOnLeader(res.epoch, res.termId, targetBefore, res.freshHost);
          if (targetAfter === targetBefore) {
            return;
          }
          // Coordinator moved while attach RPC was in flight; re-attach immediately.
          attachedEpoch = 0;
          attachedTargetKey = '';
        }
      } catch (error) {
        if (closed) return;
        const message =
          error instanceof MultiTabCoordinatorError
            ? error.message
            : String(error);

        failAllPending('worker-error', message);
      }
    })().finally(() => {
      if (attachInFlight === run) {
        attachInFlight = null;
      }
    });

    attachInFlight = run;

    return run;
  };

  const unsubDownlink =
    internal.subscribeLeaderTopic?.<HostToClientEnvelope>(
      fromHostTopic,
      (msg) => {
        if (closed) return;
        const envelope = msg.payload;

        if (
          typeof envelope !== 'object' ||
          envelope === null ||
          envelope.clientId !== clientId
        ) {
          return;
        }
        const data = envelope.message;

        if (typeof data !== 'object' || data === null) return;
        const rec = data as Record<string, unknown>;

        if (rec.kind === 'response' && typeof rec.id === 'number') {
          pendingRequests.delete(rec.id);
          emitToClient(data);

          return;
        }

        if (
          rec.kind === 'watch-snapshot' &&
          typeof rec.viewId === 'number' &&
          typeof rec.seq === 'number'
        ) {
          const clientViewId = hostToClientViewId.get(rec.viewId);

          if (clientViewId === undefined) return;
          const watch = activeWatches.get(clientViewId);

          if (!watch || watch.hostViewId !== rec.viewId) return;
          const snapshot = rec.snapshot as { status?: unknown } | undefined;

          if (snapshot?.status === 'closed') {
            // Drop transient closed notifications; client closes its own watches explicitly.
            return;
          }
          if (msg.epoch < watch.hostEpoch) return;
          if (msg.epoch === watch.hostEpoch && rec.seq <= watch.lastHostSeq) {
            return;
          }
          watch.hostEpoch = msg.epoch;
          watch.lastHostSeq = rec.seq;
          watch.clientSeq += 1;
          emitToClient({
            ...rec,
            seq: watch.clientSeq,
            viewId: clientViewId,
          });

          return;
        }

        emitToClient(data);
      }
    ) ?? (() => {});

  const unsubStatus = options.coordinator.subscribeStatus((status) => {
    if (closed) return;
    if (status.role === 'closed') {
      closed = true;
      unsubDownlink();
      unsubStatus();
      unsubResume();
      failAllPending('closed', 'Coordinator closed.');
      emitClosedWatches();

      return;
    }
    if (status.role === 'electing') {
      attachGeneration += 1;
      attachedEpoch = 0;
      attachedTermId = null;
      attachedTargetKey = '';

      return;
    }
    const targetKey = currentTargetKey();

    if (
      (status.role === 'leader' ||
        (status.role === 'follower' && status.leaderId !== null)) &&
      status.epoch > 0 &&
      targetKey !== attachedTargetKey
    ) {
      attachedEpoch = 0;
      attachedTargetKey = '';
      void ensureAttached();
    }
  });

  const unsubResume =
    internal.onResume?.(() => {
      if (closed) return;
      if (attachedTargetKey === currentTargetKey() && attachedEpoch > 0) {
        return;
      }
      attachedEpoch = 0;
      attachedTermId = null;
      attachedTargetKey = '';
      void ensureAttached();
    }) ?? (() => {});

  const clientPort: QueryMessagePortLike = Object.freeze({
    addEventListener: (type, listener) => {
      if (type === 'message' && !closed) {
        clientListeners.add(listener);
      }
    },
    postMessage: (message) => {
      if (typeof message !== 'object' || message === null) return;
      const rec = message as Record<string, unknown>;

      if (closed) {
        if (rec.kind === 'watch-open' && typeof rec.viewId === 'number') {
          emitToClient({
            channel: 'workspace-query-v2',
            kind: 'watch-snapshot',
            seq: 1,
            snapshot: {
              data: undefined,
              indexGeneration: 0,
              status: 'closed',
              totalCount: 0,
            },
            viewId: rec.viewId,
          });

          return;
        }
        if (
          rec.kind === 'request' &&
          typeof rec.id === 'number' &&
          typeof rec.method === 'string'
        ) {
          if (rec.method === 'close') {
            emitToClient({
              channel: 'workspace-query-v2',
              id: rec.id,
              kind: 'response',
              ok: true,
              result: null,
            });
          } else {
            emitToClient({
              channel: 'workspace-query-v2',
              errorCode: 'closed',
              errorMessage: 'Coordinator closed.',
              id: rec.id,
              kind: 'response',
              ok: false,
            });
          }
        }

        return;
      }

      if (rec.kind === 'watch-open' && typeof rec.viewId === 'number') {
        const clientViewId = rec.viewId;
        const existing = activeWatches.get(clientViewId);

        if (attachedEpoch > 0 && attachedTermId !== null) {
          nextHostViewId += 1;
          const hostViewId = nextHostViewId;

          activeWatches.set(clientViewId, {
            clientSeq: existing?.clientSeq ?? 0,
            hostEpoch: attachedEpoch,
            hostViewId,
            lastHostSeq: 0,
            spec: rec.spec,
          });
          hostToClientViewId.set(hostViewId, clientViewId);
          postToHost({
            ...rec,
            viewId: hostViewId,
          });
        } else {
          // Do not queue duplicate watch-open; replayOnLeader opens activeWatches once upon attach.
          activeWatches.set(clientViewId, {
            clientSeq: existing?.clientSeq ?? 0,
            hostEpoch: 0,
            hostViewId: 0,
            lastHostSeq: 0,
            spec: rec.spec,
          });
          void ensureAttached();
        }

        return;
      }

      if (rec.kind === 'watch-close' && typeof rec.viewId === 'number') {
        const watch = activeWatches.get(rec.viewId);

        activeWatches.delete(rec.viewId);
        if (watch && watch.hostViewId > 0) {
          hostToClientViewId.delete(watch.hostViewId);
          if (attachedEpoch > 0) {
            postToHost({
              ...rec,
              viewId: watch.hostViewId,
            });
          }
        }

        return;
      }

      if (rec.kind === 'watch-ack' && typeof rec.viewId === 'number') {
        const watch = activeWatches.get(rec.viewId);

        if (!watch || watch.hostViewId <= 0 || watch.lastHostSeq <= 0) return;
        postToHost({
          ...rec,
          seq: watch.lastHostSeq,
          viewId: watch.hostViewId,
        });

        return;
      }

      if (
        rec.kind === 'request' &&
        typeof rec.id === 'number' &&
        typeof rec.method === 'string'
      ) {
        if (rec.method === 'close') {
          // Notify leader to detach this proxy's host and watches, without closing the shared SQLite DB
          // or unmounting the coordinator-owned service that other tabs may still depend on.
          internal.sendToLeader?.<ClientToHostEnvelope>(toHostTopic, {
            clientId,
            kind: 'detach',
          });
          closed = true;
          unsubDownlink();
          unsubStatus();
          unsubResume();
          emitClosedWatches();
          pendingRequests.clear();
          emitToClient({
            channel: 'workspace-query-v2',
            id: rec.id,
            kind: 'response',
            ok: true,
            result: null,
          });

          return;
        }
        if (
          (rec.method === 'rebuild-chunk' ||
            rec.method === 'rebuild-finalize') &&
          activeRebuildAttachGen !== null &&
          activeRebuildAttachGen !== attachGeneration
        ) {
          emitToClient({
            channel: 'workspace-query-v2',
            errorCode: 'worker-error',
            errorMessage: LEADER_CHANGED_ERROR_TAG,
            id: rec.id,
            kind: 'response',
            ok: false,
          });

          return;
        }
        const canSendNow = attachedEpoch > 0 && attachedTermId !== null;

        if (canSendNow && rec.method === 'rebuild-begin') {
          activeRebuildAttachGen = attachGeneration;
        } else if (
          rec.method === 'rebuild-finalize' ||
          rec.method === 'rebuild-abort'
        ) {
          activeRebuildAttachGen = null;
        }

        pendingRequests.set(rec.id, {
          message: rec,
          method: rec.method,
          sentTermId: canSendNow ? attachedTermId : null,
        });
        if (canSendNow) {
          postToHost(message);
        } else {
          void ensureAttached();
        }

        return;
      }

      if (attachedEpoch > 0) {
        postToHost(message);
      }
    },
    removeEventListener: (type, listener) => {
      if (type === 'message') {
        clientListeners.delete(listener);
      }
    },
    start: () => {},
  });

  void ensureAttached();

  const client = createWorkspaceQueryWorkerClient({
    bodyTextExtractor: options.bodyTextExtractor,
    port: clientPort,
    rebuildChunkSize: options.rebuildChunkSize,
    rebuildTimeoutMs: options.rebuildTimeoutMs,
    requestTimeoutMs: options.timeoutMs,
    storeBlocks: options.storeBlocks,
  });

  const rebuildWithFailover: WorkspaceQueryStore['rebuild'] = async (
    source
  ) => {
    let attempts = 0;

    while (true) {
      const startGen = attachGeneration;

      activeRebuildAttachGen = null;
      try {
        await client.rebuild(source);

        return;
      } catch (error) {
        const isFailover =
          attachGeneration !== startGen ||
          (error instanceof Error &&
            (error.message.includes(LEADER_CHANGED_ERROR_TAG) ||
              error.message.includes('without active rebuild-begin')));

        if (closed || !isFailover || attempts >= MAX_REBUILD_FAILOVER_RETRIES) {
          throw error;
        }
        attempts += 1;
        await ensureAttached();
      }
    }
  };

  // Wrap rebuild so a failover mid-rebuild cleanly restarts from rebuild-begin on the new leader.
  const store: WorkspaceQueryStore = Object.freeze({
    ...client,
    rebuild: rebuildWithFailover,
  });

  return store;
};
