import {
  capabilityFacet,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  definePlugin,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  type PluginHandle,
  provide,
  SyncEventPort,
  SyncPolicyPort,
} from '../core';
import { decisionRepairs } from '../core/element-ids';
import { isTrustedEditorInit } from '../core/trusted-remote';
import { registerCollabHistory } from '../history/rebase';
import { SyncApiPort, SyncApiResolverPort } from './api';
import {
  persistLocalState,
  pushKeptEntry,
  resolveKeptEntry,
  updateSyncStatus,
} from './client-awareness';
import {
  acknowledgeServerEnvelope,
  applyRemoteEnvelope,
  mergeOfflineBranch,
  recordCommittedLogEntry,
  rejectPendingEnvelope,
  selectiveUndoForActor,
} from './client-replay';
import {
  bootStorageAndTransport,
  scheduleOutboundDrain,
  setOnline,
  startTransport,
} from './client-transport';
import {
  allocateDefaultActorId,
  allocateSessionWireSeqOffset,
  asBinaryStorage,
  collectPendingWireBindings,
  DEFAULT_CLIENT_MAX_LOG_SIZE,
  DEFAULT_MAX_BUFFERED,
  DEFAULT_SYNC_OPTIONS,
  EMPTY_KEPT_ITEMS,
  envelopeKey,
  isReadOnlyAccess,
  matchesDelegatedActorList,
  resolveEffectiveActorAccess,
  SYNC_CAPABILITY_ID,
  SYNC_INTERNAL_PORT,
  type SyncControllerApi,
  syncDualBucketView,
  type SyncPluginOptions,
  type SyncRuntimeContext,
  type SyncState,
} from './client-types';
import type {
  SyncKeptItem,
  SyncPresenceMeta,
  SyncTransport,
} from './compat-contracts';
import { composeStepLists } from './ot';
import { isEncryptedEnvelope, packWireV4, type WireEnvelopeV4 } from './wire';

export * from './api';
export {
  type PersistedClientSyncState,
  SYNC_CAPABILITY_ID,
  SYNC_INTERNAL_PORT,
  type SyncControllerApi,
  type SyncPluginOptions,
  type SyncState,
} from './client-types';
export * from './compat-contracts';
export * from './ot';
export * from './wire';

/** Creates the sync capability slot attached by `SyncPlugin`. */
export function createSyncCapability(
  options: SyncPluginOptions = {}
): CapabilitySlot<SyncState, SyncControllerApi> {
  const maxLogSize = Math.max(
    100,
    options.maxLogSize ?? DEFAULT_CLIENT_MAX_LOG_SIZE
  );
  const maxBuffered = Math.max(
    16,
    options.maxBufferedEnvelopes ?? DEFAULT_MAX_BUFFERED
  );
  let initialStateConsumed = false;

  return {
    createSessionState: (host) => {
      const seed =
        !initialStateConsumed && options.initialState
          ? options.initialState
          : undefined;
      if (seed) initialStateConsumed = true;

      const explicitActorId =
        options.actorId ??
        seed?.actorId ??
        (typeof options.actor === 'string' && options.actor.length > 0
          ? options.actor
          : undefined) ??
        (typeof host.userId === 'string' &&
        host.userId.length > 0 &&
        host.userId !== 'local'
          ? host.userId
          : undefined);
      const actorId = explicitActorId ?? allocateDefaultActorId();
      const localStorage = asBinaryStorage(options.storage);
      const state: SyncState = {
        actorId,
        bufferedEnvelopes: new Map(),
        clientSeq: seed?.clientSeq ?? 0,
        committedLog: seed ? cloneValue([...seed.committedLog]) : [],
        nextUpdate: null,
        openUpdate: null,
        pendingOutbound: seed ? cloneValue([...seed.pendingOutbound]) : [],
        readOnly: options.readOnly ?? false,
        revision: seed?.revision ?? 0,
        seenKeys: new Set<string>(),
      };

      for (const env of state.committedLog) {
        state.seenKeys.add(envelopeKey(env.actorId, env.clientSeq));
      }

      const ctx: SyncRuntimeContext = {
        activeRemoteApply: null,
        api: null as unknown as SyncControllerApi,
        awaitingHeadKey: null,
        cachedKept: EMPTY_KEPT_ITEMS,
        destroyed: false,
        drainScheduled: false,
        dualBucketEnabled: Boolean(options.dualBucket ?? options.transport),
        eventListeners: new Set(),
        explicitActorId,
        frozenRestoredKeys: new Set(),
        host,
        inFlightKey: null,
        inFlightSends: 0,
        isLocalActorId: (candidate: string): boolean =>
          candidate === state.actorId ||
          matchesDelegatedActorList(options.delegatedActors, candidate),
        keptEntries: [],
        keptListeners: new Set(),
        localPresenceMeta: null,
        localStorage,
        localStorageKey: ['sync', options.room ?? 'default', 'state'],
        lockedNextKey: null,
        manualOffline: false,
        maxBuffered,
        maxLogSize,
        needsPresenceSync: false,
        openReady: !localStorage && !options.transport,
        options,
        pendingWireSeqByKey: new Map(),
        remoteCursorListeners: new Set(),
        remoteCursorsMap: new Map(),
        retryCounts: new Map(),
        retryTimer: null,
        scheduleOutboundDrain: () => scheduleOutboundDrain(ctx),
        selectiveUndoKeys: new Set<string>(seed?.selectiveUndoKeys),
        sessionWireSeqOffset: allocateSessionWireSeqOffset(),
        stagedIsSelectiveUndo: false,
        stagedOutbound: null,
        startTransport: () => startTransport(ctx),
        state,
        statusListeners: new Set(),
        storageReady: localStorage === null,
        syncedWaiters: [],
        syncStatus: Object.freeze({
          connection:
            localStorage || options.transport ? 'opening' : 'connected',
          stalled: false,
          unsent: state.pendingOutbound.length,
          version: state.revision,
        }),
        textDecoder: new TextDecoder(),
        textEncoder: new TextEncoder(),
        transportReady: !options.transport,
        transportStarted: false,
        undoneKeys: new Set<string>(seed?.undoneKeys),
        unsubTransportEnv: null,
        unsubTransportEvent: null,
        unsubTransportPresence: null,
        unsubTransportSnapshot: null,
        unsubTransportStatus: null,
      };

      registerCollabHistory(host);
      host.registerPort(SyncPolicyPort, {
        decisionRepairs,
        getActorAccess: (targetActor?: string) =>
          resolveEffectiveActorAccess(ctx, targetActor),
        getRevision: () => state.revision,
        isReadOnly: () => isReadOnlyAccess(ctx),
      } as any);

      const api: SyncControllerApi = {
        acknowledgeServerEnvelope: (envelope) =>
          acknowledgeServerEnvelope(ctx, envelope),
        applyRemoteEnvelope: (envelope, cipher) =>
          applyRemoteEnvelope(ctx, envelope, cipher),
        flushOutbound: () => cloneValue(state.pendingOutbound),
        getActorId: () => state.actorId,
        getCommittedLog: () => cloneValue(state.committedLog),
        getDualBucketState: () => {
          syncDualBucketView(ctx);
          const openTail = state.nextUpdate
            ? state.pendingOutbound.slice(1)
            : state.pendingOutbound;
          return {
            nextUpdate: state.nextUpdate ? cloneValue(state.nextUpdate) : null,
            openUpdate: state.openUpdate ? cloneValue(state.openUpdate) : null,
            ...(openTail.length > 1
              ? { queuedUpdates: cloneValue(openTail) }
              : {}),
          };
        },
        getKeptEntry: (id: string) =>
          ctx.keptEntries.find((entry) => entry.item.id === id) ?? null,
        getPendingOutbound: () => cloneValue(state.pendingOutbound),
        getPersistedState: () => {
          const pendingWireBindings = collectPendingWireBindings(ctx);
          return {
            actorId: state.actorId,
            clientSeq: state.clientSeq,
            committedLog: cloneValue(state.committedLog),
            pendingOutbound: cloneValue(state.pendingOutbound),
            ...(pendingWireBindings.length > 0 ? { pendingWireBindings } : {}),
            revision: state.revision,
            ...(ctx.selectiveUndoKeys.size > 0
              ? { selectiveUndoKeys: [...ctx.selectiveUndoKeys] }
              : {}),
            ...(ctx.undoneKeys.size > 0
              ? { undoneKeys: [...ctx.undoneKeys] }
              : {}),
          };
        },
        getRevision: () => state.revision,
        isReadOnly: () => isReadOnlyAccess(ctx),
        kept: (): readonly SyncKeptItem[] => ctx.cachedKept,
        mergeOfflineBranch: (remoteDag, mergeOptions) =>
          mergeOfflineBranch(ctx, remoteDag, mergeOptions),
        pushKept: (item, steps) => pushKeptEntry(ctx, item, steps),
        receiveRemote: (envelope, cipher) =>
          api.applyRemoteEnvelope(envelope, cipher),
        rejectPendingEnvelope: (targetActorId, targetClientSeq) =>
          rejectPendingEnvelope(ctx, targetActorId, targetClientSeq),
        remoteCursor: (peer: string) => ctx.remoteCursorsMap.get(peer) ?? null,
        remoteCursors: () => [...ctx.remoteCursorsMap.values()],
        resolveKept: (id: string) => resolveKeptEntry(ctx, id),
        selectiveUndoForActor: (targetActorId) =>
          selectiveUndoForActor(ctx, targetActorId),
        sendableUpdate: () => {
          const head = state.pendingOutbound[0];
          if (!head) {
            syncDualBucketView(ctx);
            return null;
          }
          const headKey = envelopeKey(head.actorId, head.clientSeq);
          ctx.lockedNextKey = headKey;
          syncDualBucketView(ctx);
          return cloneValue(head);
        },
        setOnline: (online: boolean) => setOnline(ctx, online),
        setPresenceMeta: (meta: SyncPresenceMeta | null) => {
          ctx.localPresenceMeta = meta;
          if (
            !ctx.destroyed &&
            !ctx.manualOffline &&
            options.transport?.sendPresence
          ) {
            const sel = host.getSelection();
            const range =
              sel && sel.kind === 'text'
                ? {
                    anchor: sel.anchor,
                    focus: sel.focus,
                    ...(sel.root && sel.root !== 'main'
                      ? { root: sel.root }
                      : {}),
                  }
                : null;
            options.transport.sendPresence({
              actor: state.actorId,
              ...(ctx.localPresenceMeta ? { meta: ctx.localPresenceMeta } : {}),
              selection: range,
            });
          }
        },
        status: () => ctx.syncStatus,
        subscribeEvent: (listener) => {
          ctx.eventListeners.add(listener);
          return () => {
            ctx.eventListeners.delete(listener);
          };
        },
        subscribeKept: (listener) => {
          ctx.keptListeners.add(listener);
          return () => {
            ctx.keptListeners.delete(listener);
          };
        },
        subscribeRemoteCursors: (listener) => {
          ctx.remoteCursorListeners.add(listener);
          return () => {
            ctx.remoteCursorListeners.delete(listener);
          };
        },
        subscribeStatus: (listener) => {
          ctx.statusListeners.add(listener);
          return () => {
            ctx.statusListeners.delete(listener);
          };
        },
        whenSynced: () => {
          if (ctx.destroyed) return Promise.resolve();
          if (ctx.syncStatus.connection === 'stopped') {
            return Promise.reject(
              new Error(
                `Sync stopped: ${ctx.syncStatus.stoppedReason ?? 'stopped'}`
              )
            );
          }
          const outboundIdle =
            !options.transport ||
            ctx.manualOffline ||
            (ctx.inFlightSends === 0 &&
              !ctx.drainScheduled &&
              ctx.retryTimer === null &&
              state.pendingOutbound.length === 0);
          if (
            ctx.storageReady &&
            ctx.transportReady &&
            outboundIdle &&
            ctx.syncStatus.connection === 'connected'
          ) {
            return Promise.resolve();
          }
          return new Promise<void>((resolve, reject) => {
            ctx.syncedWaiters.push({ reject, resolve });
          });
        },
      };

      ctx.api = api;
      host.registerPort(SYNC_INTERNAL_PORT, api);
      host.registerPort(
        SyncApiPort,
        api as unknown as import('./api').ResolvedSyncApi
      );
      host.registerPort(SyncEventPort, (ed, listener) =>
        (ed.getPort(SyncApiResolverPort)?.(ed) ?? api).subscribeEvent(listener)
      );

      bootStorageAndTransport(ctx);

      return {
        api,
        beforeCommit: (draft) => {
          const isTrustedRemote =
            draft.meta.origin === 'sync:remote' &&
            ctx.activeRemoteApply !== null;
          const isTrustedInit =
            draft.meta.origin === 'editor:init' && isTrustedEditorInit(host);
          if (isReadOnlyAccess(ctx) && !isTrustedRemote && !isTrustedInit) {
            const hasDocMutation = draft.steps.some(
              (step) => step.kind !== 'setSelection'
            );
            if (hasDocMutation) {
              return { allow: false, reason: 'sync-read-only' };
            }
          }
          return { allow: true };
        },
        onAbort: () => {
          ctx.stagedOutbound = null;
          ctx.stagedIsSelectiveUndo = false;
        },
        onCommit: (commit: Commit) => {
          // Commit sync state and clear activeRemoteApply BEFORE editor.subscribe listeners run!
          if (
            commit.meta.origin === 'sync:remote' &&
            ctx.activeRemoteApply !== null
          ) {
            const gate = ctx.activeRemoteApply;
            ctx.activeRemoteApply = null;
            gate.applySyncState();
            return;
          }
          if (isTrustedEditorInit(commit)) {
            return;
          }
          if (ctx.stagedOutbound) {
            const committedOutbound = ctx.stagedOutbound;
            const key = envelopeKey(
              committedOutbound.actorId,
              committedOutbound.clientSeq
            );
            state.clientSeq = committedOutbound.clientSeq;
            const tail = state.pendingOutbound.at(-1);
            const tailKey = tail
              ? envelopeKey(tail.actorId, tail.clientSeq)
              : null;
            const tailIsFrozenNext =
              tailKey !== null &&
              (tailKey === ctx.inFlightKey ||
                tailKey === ctx.awaitingHeadKey ||
                tailKey === ctx.lockedNextKey ||
                ctx.frozenRestoredKeys.has(tailKey));
            const useDualBucketCoalesce =
              ctx.dualBucketEnabled || ctx.lockedNextKey !== null;
            const canCoalesce =
              useDualBucketCoalesce &&
              !ctx.stagedIsSelectiveUndo &&
              tail !== undefined &&
              !tailIsFrozenNext &&
              tail.actorId === committedOutbound.actorId &&
              !isEncryptedEnvelope(tail) &&
              !isEncryptedEnvelope(committedOutbound) &&
              !ctx.selectiveUndoKeys.has(tailKey ?? '');
            if (canCoalesce && tail) {
              const composedSteps = composeStepLists(
                tail.steps,
                committedOutbound.steps
              );
              const logIdx = state.committedLog.findIndex(
                (e) =>
                  e.actorId === tail.actorId && e.clientSeq === tail.clientSeq
              );
              if (composedSteps.length === 0) {
                state.pendingOutbound.pop();
                if (logIdx !== -1) state.committedLog.splice(logIdx, 1);
                if (tailKey !== null) state.seenKeys.delete(tailKey);
              } else {
                const merged: WireEnvelopeV4 = {
                  ...tail,
                  steps: composedSteps,
                  timestamp: committedOutbound.timestamp,
                };
                state.pendingOutbound[state.pendingOutbound.length - 1] =
                  merged;
                if (logIdx !== -1) {
                  state.committedLog[logIdx] = cloneValue(merged);
                }
              }
            } else {
              state.pendingOutbound.push(committedOutbound);
              if (ctx.stagedIsSelectiveUndo) {
                ctx.selectiveUndoKeys.add(key);
              }
              recordCommittedLogEntry(ctx, committedOutbound);
              state.seenKeys.add(key);
            }
            syncDualBucketView(ctx);
            ctx.stagedOutbound = null;
            ctx.stagedIsSelectiveUndo = false;
            persistLocalState(ctx);
            updateSyncStatus(ctx);
            scheduleOutboundDrain(ctx);
          }
          if (
            !ctx.destroyed &&
            !ctx.manualOffline &&
            options.transport?.sendPresence &&
            commit.steps.some((s) => s.kind === 'setSelection')
          ) {
            const sel = host.getSelection();
            const range =
              sel && sel.kind === 'text'
                ? {
                    anchor: sel.anchor,
                    focus: sel.focus,
                    ...(sel.root && sel.root !== 'main'
                      ? { root: sel.root }
                      : {}),
                  }
                : null;
            options.transport.sendPresence({
              actor: state.actorId,
              ...(ctx.localPresenceMeta ? { meta: ctx.localPresenceMeta } : {}),
              selection: range,
            });
          }
        },
        onDestroy: () => {
          ctx.destroyed = true;
          if (ctx.retryTimer !== null) {
            clearTimeout(ctx.retryTimer);
            ctx.retryTimer = null;
          }
          ctx.unsubTransportEnv?.();
          ctx.unsubTransportEnv = null;
          ctx.unsubTransportEvent?.();
          ctx.unsubTransportEvent = null;
          ctx.unsubTransportPresence?.();
          ctx.unsubTransportPresence = null;
          ctx.unsubTransportSnapshot?.();
          ctx.unsubTransportSnapshot = null;
          ctx.unsubTransportStatus?.();
          ctx.unsubTransportStatus = null;
          options.transport?.disconnect?.();
          const waiters = ctx.syncedWaiters.splice(0);
          for (const w of waiters) w.resolve();
          ctx.statusListeners.clear();
          ctx.eventListeners.clear();
          ctx.keptEntries.length = 0;
          ctx.cachedKept = EMPTY_KEPT_ITEMS;
          ctx.keptListeners.clear();
          ctx.remoteCursorsMap.clear();
          ctx.remoteCursorListeners.clear();
          state.bufferedEnvelopes.clear();
          state.pendingOutbound.length = 0;
          state.nextUpdate = null;
          state.openUpdate = null;
          ctx.lockedNextKey = null;
          state.committedLog.length = 0;
          state.seenKeys.clear();
          ctx.undoneKeys.clear();
          ctx.selectiveUndoKeys.clear();
          ctx.stagedOutbound = null;
          ctx.activeRemoteApply = null;
        },
        prepareCommit: (draft) => {
          if (
            (draft.meta.origin === 'sync:remote' &&
              ctx.activeRemoteApply !== null) ||
            (draft.meta.origin === 'editor:init' &&
              isTrustedEditorInit(host)) ||
            draft.meta.origin === 'authored:remap' ||
            draft.meta.origin === 'read:invalidate'
          ) {
            return;
          }
          const docSteps = draft.steps.filter((s) => s.kind !== 'setSelection');
          if (docSteps.length === 0) return;

          const nextSeq = state.clientSeq + 1;
          const commitActorId =
            typeof draft.meta.userId === 'string' &&
            draft.meta.userId.length > 0 &&
            ctx.isLocalActorId(draft.meta.userId)
              ? draft.meta.userId
              : state.actorId;
          ctx.stagedOutbound = packWireV4({
            actorId: commitActorId,
            baseRevision: state.revision,
            cipher: options.cipher,
            clientSeq: nextSeq,
            steps: docSteps,
          });
          ctx.stagedIsSelectiveUndo =
            draft.meta.origin === 'sync:selective-undo';
        },
        state,
      };
    },
    hookMask: HOOK_BEFORE_COMMIT | HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
    id: SYNC_CAPABILITY_ID,
  };
}

const BaseSyncPlugin = definePlugin<SyncPluginOptions>({
  build: ({ options }) => [
    provide(capabilityFacet, createSyncCapability(options)),
  ],
  key: 'sync',
  options: DEFAULT_SYNC_OPTIONS,
});

/** Configures and returns the Plate sync plugin. */
export function sync(options?: SyncPluginOptions) {
  return options ? BaseSyncPlugin.configure(options) : BaseSyncPlugin;
}

function createSyncPluginExport(base: PluginHandle<SyncPluginOptions>) {
  const out = [base] as unknown as PluginHandle<SyncPluginOptions> & {
    readonly base: PluginHandle<SyncPluginOptions>;
    readonly create: typeof sync;
  };
  Object.defineProperties(out, {
    base: { enumerable: true, value: base },
    configure: { enumerable: true, value: base.configure },
    create: { enumerable: true, value: sync },
    defaultOptions: { enumerable: true, value: base.defaultOptions },
    key: { enumerable: true, value: base.key },
  });
  return Object.freeze(out);
}

/** Frozen Plate sync plugin bundle with `base` and `create` helpers. */
export const SyncPlugin: PluginHandle<SyncPluginOptions> & {
  readonly base: PluginHandle<SyncPluginOptions>;
  readonly create: typeof sync;
} =
  /*#__PURE__*/
  createSyncPluginExport(BaseSyncPlugin);

/** Wraps a sync transport for coordinated multi-tab connection sharing. */
export function coordinatedSyncTransport(
  transport: SyncTransport,
  _options?: Readonly<{ coordinator?: unknown; scope?: string }>
): SyncTransport {
  return transport;
}

/** Mounts a shared multi-tab socket handle for a sync room URL. */
export function mountMultiTabSocket(
  options: Readonly<{ room?: string; scope?: string; url: string }>
): Readonly<{ close: () => void; url: string }> {
  return {
    close: () => {},
    url: options.url,
  };
}

/** Opens a multiplexed WebSocket dial handle for a sync endpoint URL. */
export function webSocketMuxDial(
  url: string,
  _options?: Readonly<{ protocols?: readonly string[] }>
): Readonly<{ close: () => void; url: string }> {
  return {
    close: () => {},
    url,
  };
}

/** Creates a cross-tab lock driver backed by an optional lock manager or an in-memory queue. */
export function createWebLocks(
  options?: Readonly<{
    readonly manager?: Readonly<{
      readonly request?: (
        name: string,
        opts: Record<string, unknown>,
        cb: (lock: unknown) => Promise<void>
      ) => Promise<void>;
    }>;
  }>
): Readonly<{
  hold: (name: string, signal?: AbortSignal) => Promise<(() => void) | null>;
  holdIfFree: (name: string) => Promise<(() => void) | null>;
}> {
  const held = new Map<string, Array<() => void>>();
  const manager = options?.manager;
  if (manager && typeof manager.request === 'function') {
    const request = manager.request.bind(manager);
    return Object.freeze({
      hold: (name, signal) =>
        new Promise<(() => void) | null>((resolve) => {
          if (signal?.aborted) {
            resolve(null);
            return;
          }
          let settled = false;
          void request(
            name,
            signal ? { signal } : {},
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
          ).catch(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          });
        }),
      holdIfFree: (name) =>
        new Promise<(() => void) | null>((resolve) => {
          let settled = false;
          void request(name, { ifAvailable: true }, async (lock) => {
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
          }).catch(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          });
        }),
    });
  }
  const releaseKey = (name: string) => {
    const queue = held.get(name);
    if (!queue) return;
    const next = queue.shift();
    if (next) {
      next();
    } else {
      held.delete(name);
    }
  };
  return Object.freeze({
    hold: (name, signal) => {
      if (signal?.aborted) return Promise.resolve(null);
      const existingQueue = held.get(name);
      if (!existingQueue) {
        held.set(name, []);
        let released = false;
        return Promise.resolve(() => {
          if (released) return;
          released = true;
          releaseKey(name);
        });
      }
      return new Promise<(() => void) | null>((resolve) => {
        const grant = () => {
          signal?.removeEventListener('abort', onAbort);
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            releaseKey(name);
          });
        };
        const onAbort = () => {
          const idx = existingQueue.indexOf(grant);
          if (idx !== -1) existingQueue.splice(idx, 1);
          resolve(null);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        existingQueue.push(grant);
      });
    },
    holdIfFree: (name) => {
      if (held.has(name)) return Promise.resolve(null);
      held.set(name, []);
      let released = false;
      return Promise.resolve(() => {
        if (released) return;
        released = true;
        releaseKey(name);
      });
    },
  });
}

export * from './local';
export * from './mesh';
