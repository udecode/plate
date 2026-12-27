import {
  AuthoredPolicyPort,
  type AuthoredPolicyPortApi,
  capabilityFacet,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  definePlugin,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  pathEquals,
  type PluginHandle,
  provide,
  type Step,
  SyncEventPort,
  SyncPolicyPort,
} from '../core';
import { findEdgeTextPointIn } from '../core/node-query';
import { isTrustedEditorInit } from '../core/trusted-remote';
import { SyncApiPort, SyncApiResolverPort } from './api';
import {
  persistLocalState,
  publishCurrentPresence,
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
  isSyncIdle,
  resolveEffectiveActorAccess,
  SYNC_CAPABILITY_ID,
  SYNC_INTERNAL_PORT,
  type SyncControllerApi,
  syncDualBucketView,
  type SyncPluginOptions,
  type SyncRuntimeContext,
  type SyncState,
} from './client-types';
import {
  matchesDelegatedActorList,
  type SyncKeptAction,
  type SyncKeptItem,
  type SyncKeptResult,
  type SyncPresenceMeta,
} from './contracts';
import { UTF8_DECODER, UTF8_ENCODER } from './e2ee/utf8';
import {
  appendComposedSteps,
  buildDocumentDiffSteps,
  transformStepLists,
} from './ot';
import { isEncryptedEnvelope, packWireV4, type WireEnvelopeV4 } from './wire';

function rebaseSyncHistorySteps(
  entrySteps: Step[],
  remoteSteps: readonly Step[]
): Step[] {
  if (!entrySteps.length) return entrySteps;
  let cur = entrySteps;
  for (const r of remoteSteps) {
    if (r.kind === 'setSelection') continue;
    const filtered = cur.filter((l) => {
      if (
        l.kind === 'joinNodes' &&
        r.kind === 'spliceChildren' &&
        l.root === r.root
      ) {
        const idx = l.path.at(-1) ?? 0;
        if (
          idx > 0 &&
          pathEquals(r.path, l.path.slice(0, -1)) &&
          ((r.index <= idx - 1 && r.index + r.removed.length > idx - 1) ||
            (r.index === idx && r.insert.length > 0))
        ) {
          return false;
        }
      }
      return true;
    });
    if (
      r.kind === 'spliceText' &&
      !r.removed &&
      filtered.some(
        (l) =>
          l.kind === 'splitNode' &&
          l.root === r.root &&
          pathEquals(l.path, r.path) &&
          r.offset === l.position
      )
    ) {
      continue;
    }
    cur = transformStepLists(filtered, [r], false).aPrime.filter(
      (s) =>
        !(
          s.kind === 'moveNode' &&
          s.fromRoot === s.toRoot &&
          pathEquals(s.from, s.to)
        )
    );
    if (!cur.length) break;
  }
  return cur;
}

function rebaseLinearStacks(
  u: any[],
  r: any[],
  steps: readonly Step[],
  stepOps: {
    invertSteps: (steps: readonly Step[]) => Step[];
    mapSelection: (sel: any, step: Step) => any;
  }
) {
  for (let si = 0; si < 2; si += 1) {
    const st = si ? r : u;
    for (let i = st.length - 1; i >= 0; i -= 1) {
      const e = st[i];
      const prevInv = stepOps.invertSteps(e.steps);
      const rebased = rebaseSyncHistorySteps(si ? e.steps : prevInv, steps);
      const adjusted = e.replayGuard
        ? e.replayGuard.rebase(
            steps,
            si ? stepOps.invertSteps(rebased) : rebased
          )
        : si
          ? stepOps.invertSteps(rebased)
          : rebased;
      if (adjusted) e.steps = stepOps.invertSteps(adjusted);
      for (const c of steps) {
        e.selectionBefore = stepOps.mapSelection(e.selectionBefore, c);
        e.selectionAfter = stepOps.mapSelection(e.selectionAfter, c);
      }
      if (!e.steps.length) st.splice(i, 1);
    }
  }
}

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
        textDecoder: UTF8_DECODER,
        textEncoder: UTF8_ENCODER,
        transportReady: !options.transport,
        transportStarted: false,
        undoneKeys: new Set<string>(seed?.undoneKeys),
        unsubTransportEnv: null,
        unsubTransportEvent: null,
        unsubTransportPresence: null,
        unsubTransportSnapshot: null,
        unsubTransportStatus: null,
      };

      host.registerPort(SyncPolicyPort, {
        getActorAccess: (targetActor?: string) =>
          resolveEffectiveActorAccess(ctx, targetActor),
        getRevision: () => state.revision,
        isReadOnly: () => isReadOnlyAccess(ctx),
        rebaseLinearStacks,
        recoverRemoteReplay: (
          schema: any,
          bv: any,
          cv: any,
          bs: any,
          cs: any,
          _steps: any,
          _prep: any,
          _st: any,
          _ids: any,
          stepOps: any
        ) => {
          let nextSel = cs;
          const pr = !nextSel && bs && 'root' in bs ? bs.root : undefined;
          if (pr) {
            const owns = (n: any) =>
              n &&
              typeof n === 'object' &&
              'children' in n &&
              Object.values(n.childRoots ?? {}).includes(pr);
            const oi = bv.children.findIndex(owns);
            const ow = bv.children[oi];
            if (ow && 'type' in ow && schema.isVoid(ow.type)) {
              const idx = cv.children.findIndex(owns);
              if (idx !== -1) {
                nextSel = { kind: 'node', mode: 'block', paths: [[idx]] };
              } else {
                const pt = findEdgeTextPointIn(
                  (p, r) => stepOps.getNodeAtDoc(cv, p, r),
                  () => cv.children,
                  [oi],
                  false
                );
                if (pt) nextSel = { anchor: pt, focus: pt, kind: 'text' };
              }
            }
          }
          return [cv, nextSel];
        },
      } as any);

      const sub =
        <T>(set: Set<T>) =>
        (listener: T) => {
          set.add(listener);
          return () => {
            set.delete(listener);
          };
        };

      const api: SyncControllerApi = {
        acknowledgeServerEnvelope: (envelope) =>
          acknowledgeServerEnvelope(ctx, envelope),
        applyRemoteEnvelope: (envelope, cipher) =>
          applyRemoteEnvelope(ctx, envelope, cipher),
        decide: (
          id: string,
          action: SyncKeptAction
        ): Promise<SyncKeptResult> => {
          const refuse = (
            reason: Extract<
              SyncKeptResult,
              { readonly status: 'refused' }
            >['reason']
          ): Promise<SyncKeptResult> =>
            Promise.resolve({ reason, status: 'refused' });
          if (ctx.syncStatus.connection === 'stopped') return refuse('stopped');
          if (
            isReadOnlyAccess(ctx) ||
            ctx.syncStatus.access === 'read' ||
            ctx.syncStatus.access === 'none'
          ) {
            return refuse('blocked');
          }
          const entry = ctx.keptEntries.find((e) => e.item.id === id) ?? null;
          if (!entry) return refuse('missing');
          if (action === 'discard') {
            resolveKeptEntry(ctx, id);
            return Promise.resolve({ status: 'discarded' });
          }
          if (action === 'apply' && ctx.syncStatus.access === 'suggest') {
            return refuse('blocked');
          }
          const authoredPort:
            | (AuthoredPolicyPortApi & {
                readonly withViewAuthored?: <T>(
                  view: { readonly intent: 'direct' | 'edit' | 'propose' },
                  fn: () => T
                ) => T;
              })
            | undefined = host.getPort(AuthoredPolicyPort);
          if (action === 'apply' && authoredPort?.getMode() === 'suggesting') {
            return refuse('suggesting');
          }
          const withViewAuthored =
            typeof authoredPort?.withViewAuthored === 'function'
              ? authoredPort.withViewAuthored.bind(authoredPort)
              : null;
          if (action === 'suggest' && !withViewAuthored) {
            return refuse('suggesting');
          }
          const runForAction = (fn: () => boolean): boolean =>
            action === 'suggest'
              ? Boolean(withViewAuthored?.({ intent: 'propose' }, fn))
              : fn();
          const origin =
            action === 'suggest' ? 'sync:kept:suggest' : 'sync:kept:apply';
          const preview = entry.item.previewDocuments?.();
          let committed = false;
          try {
            const entrySteps = entry.steps;
            if (entrySteps && entrySteps.length > 0) {
              committed = runForAction(
                () => host.applySteps(entrySteps, { origin }) !== null
              );
            } else if (action !== 'suggest' && preview?.after) {
              const diffSteps = buildDocumentDiffSteps(
                host.getValue(),
                preview.after
              );
              committed =
                diffSteps.length === 0 ||
                runForAction(
                  () => host.applySteps(diffSteps, { origin }) !== null
                );
            } else if (entry.item.text) {
              const val = host.getValue();
              committed = runForAction(
                () =>
                  host.applySteps(
                    [
                      {
                        index: val.children.length,
                        insert: [
                          {
                            children: [{ text: entry.item.text }],
                            type: 'paragraph',
                          },
                        ],
                        kind: 'spliceChildren',
                        path: [],
                        removed: [],
                      },
                    ],
                    { origin }
                  ) !== null
              );
            } else {
              committed = action !== 'suggest';
            }
          } catch {
            return refuse('stale');
          }
          if (!committed) return refuse('failed');
          resolveKeptEntry(ctx, id);
          scheduleOutboundDrain(ctx);
          return Promise.resolve({
            seq: state.revision + 1,
            status: action === 'suggest' ? 'suggested' : 'applied',
          });
        },
        disconnect: () => setOnline(ctx, false),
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
        recover: () => {
          setOnline(ctx, false);
          setOnline(ctx, true);
          return Promise.resolve();
        },
        rejectPendingEnvelope: (targetActorId, targetClientSeq) =>
          rejectPendingEnvelope(ctx, targetActorId, targetClientSeq),
        remoteCursor: (peer: string) => ctx.remoteCursorsMap.get(peer) ?? null,
        remoteCursors: () => [...ctx.remoteCursorsMap.values()],
        resolveKept: (id: string) => resolveKeptEntry(ctx, id),
        restart: () => {
          setOnline(ctx, false);
          setOnline(ctx, true);
        },
        selectiveUndoForActor: (targetActorId) =>
          selectiveUndoForActor(ctx, targetActorId),
        sendableUpdate: () => {
          const head = state.pendingOutbound[0];
          if (!head) return null;
          ctx.lockedNextKey = envelopeKey(head.actorId, head.clientSeq);
          return cloneValue(head);
        },
        setOnline: (online: boolean) => setOnline(ctx, online),
        setPresenceMeta: (meta: SyncPresenceMeta | null) => {
          ctx.localPresenceMeta = meta;
          publishCurrentPresence(ctx, true);
        },
        status: () => ctx.syncStatus,
        subscribeEvent: sub(ctx.eventListeners),
        subscribeKept: sub(ctx.keptListeners),
        subscribeRemoteCursors: sub(ctx.remoteCursorListeners),
        subscribeStatus: sub(ctx.statusListeners),
        whenSynced: () => {
          if (ctx.destroyed) return Promise.resolve();
          if (ctx.syncStatus.connection === 'stopped') {
            return Promise.reject(
              new Error(
                `Sync stopped: ${ctx.syncStatus.stoppedReason ?? 'stopped'}`
              )
            );
          }
          if (isSyncIdle(ctx)) return Promise.resolve();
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
              const composedSteps = appendComposedSteps(
                [...tail.steps],
                committedOutbound.steps,
                false
              );
              let logIdx = -1;
              for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
                const e = state.committedLog[i];
                if (
                  e.actorId === tail.actorId &&
                  e.clientSeq === tail.clientSeq
                ) {
                  logIdx = i;
                  break;
                }
              }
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
                if (logIdx !== -1) state.committedLog[logIdx] = merged;
              }
            } else {
              state.pendingOutbound.push(committedOutbound);
              if (ctx.stagedIsSelectiveUndo) {
                ctx.selectiveUndoKeys.add(key);
              }
              recordCommittedLogEntry(ctx, committedOutbound);
              state.seenKeys.add(key);
            }
            ctx.stagedOutbound = null;
            ctx.stagedIsSelectiveUndo = false;
            persistLocalState(ctx);
            updateSyncStatus(ctx);
            scheduleOutboundDrain(ctx);
          }
          if (commit.steps.some((s) => s.kind === 'setSelection')) {
            publishCurrentPresence(ctx, true);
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

const BaseSyncPlugin =
  /*#__PURE__*/
  definePlugin<SyncPluginOptions>({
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
