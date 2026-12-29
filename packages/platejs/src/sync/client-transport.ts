import { cloneValue, type Step } from '../core';
import {
  applyPersistedStorageBytes,
  buildKeptItem,
  clearRemoteCursors,
  getLocalSchemaIdentity,
  handleRemotePresenceFrame,
  hydrateSnapshotValue,
  movePendingEnvelopesToKept,
  persistLocalState,
  pushKeptEntry,
  updateSyncStatus,
} from './client-awareness';
import { applyIncomingSnapshot } from './client-replay';
import {
  collectPendingWireBindings,
  envelopeKey,
  type SyncRuntimeContext,
} from './client-types';
import type { SyncConnectionState, SyncStatus } from './contracts';
import { isEncryptedEnvelope, type WireEnvelopeV4 } from './wire';

function canDrainNow(ctx: SyncRuntimeContext): boolean {
  const { transport } = ctx.options;
  const tStatus = transport?.getStatus?.();
  return Boolean(
    !ctx.destroyed &&
    !ctx.manualOffline &&
    transport?.send &&
    ctx.transportReady &&
    (!tStatus || tStatus.connection === 'connected') &&
    ctx.inFlightSends === 0 &&
    ctx.retryTimer === null
  );
}

function applyTransportStatus(
  ctx: SyncRuntimeContext,
  tStatus: SyncStatus | undefined,
  connection: SyncConnectionState
): void {
  updateSyncStatus(ctx, {
    ...(tStatus?.access !== undefined ? { access: tStatus.access } : {}),
    ...(tStatus?.actor !== undefined ? { actor: tStatus.actor } : {}),
    connection,
    ...(tStatus?.decide !== undefined ? { decide: tStatus.decide } : {}),
    ...(tStatus?.delegatedActors !== undefined
      ? { delegatedActors: tStatus.delegatedActors }
      : {}),
    ...(tStatus?.peer !== undefined ? { peer: tStatus.peer } : {}),
    stalled: tStatus?.stalled ?? false,
    stoppedReason: tStatus?.stoppedReason,
  });
}

function wakeTransportForOutbound(ctx: SyncRuntimeContext): void {
  if (
    ctx.destroyed ||
    ctx.manualOffline ||
    !ctx.transportReady ||
    ctx.state.pendingOutbound.length === 0
  ) {
    return;
  }
  const { transport } = ctx.options;
  const tStatus = transport?.getStatus?.();
  if (tStatus?.connection === 'offline' && tStatus.stoppedReason !== 'manual') {
    transport?.connect?.();
  }
}

export function scheduleOutboundDrain(ctx: SyncRuntimeContext): void {
  if (ctx.state.pendingOutbound.length === 0) return;
  if (!canDrainNow(ctx)) {
    wakeTransportForOutbound(ctx);
    return;
  }
  if (ctx.drainScheduled) {
    return;
  }
  const head = ctx.state.pendingOutbound[0];
  if (
    head &&
    ctx.awaitingHeadKey === envelopeKey(head.actorId, head.clientSeq)
  ) {
    return;
  }
  ctx.drainScheduled = true;
  queueMicrotask(() => {
    ctx.drainScheduled = false;
    drainNextOutbound(ctx);
  });
}

function drainNextOutbound(ctx: SyncRuntimeContext): void {
  const { options, state } = ctx;
  const { transport } = options;
  if (!canDrainNow(ctx) || !transport?.send) return;
  const nextEnv = state.pendingOutbound[0];
  if (!nextEnv) {
    ctx.awaitingHeadKey = null;
    updateSyncStatus(ctx);
    return;
  }
  const key = envelopeKey(nextEnv.actorId, nextEnv.clientSeq);
  if (ctx.awaitingHeadKey === key) return;
  const envToSend: WireEnvelopeV4 =
    !isEncryptedEnvelope(nextEnv) && nextEnv.baseRevision < state.revision
      ? { ...nextEnv, baseRevision: state.revision }
      : nextEnv;
  if (envToSend !== nextEnv) state.pendingOutbound[0] = envToSend;

  ctx.inFlightSends += 1;
  ctx.inFlightKey = key;
  ctx.lockedNextKey = key;
  updateSyncStatus(ctx);
  void Promise.resolve(transport.send(envToSend))
    .then((res) => {
      if (ctx.destroyed || !res || typeof res !== 'object') return;
      const rec = res as {
        accepted?: boolean;
        code?: string;
        committed?: WireEnvelopeV4;
        reason?: string;
        retryAfterMs?: number;
        retryable?: boolean;
        revision?: number;
      };
      if (rec.accepted) {
        ctx.retryCounts.delete(key);
        const ackEnv: WireEnvelopeV4 = rec.committed ?? {
          ...envToSend,
          ...(typeof rec.revision === 'number' && rec.revision > 0
            ? { revision: rec.revision }
            : {}),
        };
        try {
          ctx.api.acknowledgeServerEnvelope(ackEnv);
          persistLocalState(ctx);
        } catch {
          // Already acknowledged via broadcast.
        }
        return;
      }
      if (
        ctx.manualOffline ||
        rec.reason === 'disconnected' ||
        rec.reason === 'offline'
      ) {
        return;
      }
      const isRetryable =
        rec.retryable === true ||
        rec.retryAfterMs !== undefined ||
        rec.reason === 'rate' ||
        rec.reason === 'busy';
      const attempts = (ctx.retryCounts.get(key) ?? 0) + 1;
      if (isRetryable && attempts <= 5) {
        ctx.retryCounts.set(key, attempts);
        ctx.retryTimer = setTimeout(
          () => {
            ctx.retryTimer = null;
            drainNextOutbound(ctx);
          },
          Math.max(10, Math.min(2000, rec.retryAfterMs ?? 50))
        );
        return;
      }
      ctx.retryCounts.delete(key);
      const rejected = ctx.api.rejectPendingEnvelope(
        envToSend.actorId,
        envToSend.clientSeq
      );
      let recoveredSteps: readonly Step[] = rejected.steps;
      if (!rejected.rejected) {
        const idx = state.pendingOutbound.findIndex(
          (e) =>
            e.actorId === envToSend.actorId &&
            e.clientSeq === envToSend.clientSeq
        );
        if (idx !== -1) {
          const removed = state.pendingOutbound.splice(idx, 1)[0];
          recoveredSteps = isEncryptedEnvelope(removed)
            ? []
            : cloneValue(removed.steps);
        }
      }
      const reasonText =
        typeof rec.reason === 'string' ? rec.reason : 'refused';
      const { item, stepsCopy } = buildKeptItem(ctx, {
        createdAt: true,
        exportPayload: { ...envToSend, steps: recoveredSteps },
        fallbackPreview: reasonText,
        id: `kept:${key}`,
        includePreviewDocs: true,
        reason: {
          ...(typeof rec.code === 'string' && rec.code.length > 0
            ? { code: rec.code }
            : {}),
          kind: 'refused',
          reason: reasonText,
        },
        steps: recoveredSteps,
      });
      pushKeptEntry(ctx, item, stepsCopy);
      persistLocalState(ctx);
    })
    .catch(() => {
      // Transport error handled via transport status.
    })
    .finally(() => {
      ctx.inFlightSends = Math.max(0, ctx.inFlightSends - 1);
      if (ctx.inFlightKey === key) ctx.inFlightKey = null;
      const headAfter = state.pendingOutbound[0];
      const headAfterKey = headAfter
        ? envelopeKey(headAfter.actorId, headAfter.clientSeq)
        : null;
      if (headAfterKey === key && ctx.retryTimer === null) {
        ctx.awaitingHeadKey = key;
      } else if (headAfterKey !== key) {
        ctx.awaitingHeadKey = null;
        if (ctx.lockedNextKey === key) ctx.lockedNextKey = null;
      }
      updateSyncStatus(ctx);
      if (
        !ctx.destroyed &&
        !ctx.manualOffline &&
        ctx.retryTimer === null &&
        headAfterKey !== null &&
        headAfterKey !== ctx.awaitingHeadKey
      ) {
        drainNextOutbound(ctx);
      }
    });
}

export function startTransport(ctx: SyncRuntimeContext): void {
  const { options, state } = ctx;
  const { transport } = options;
  if (!transport || ctx.destroyed || ctx.transportStarted) return;
  if (ctx.manualOffline) {
    updateSyncStatus(ctx, {
      connection: 'offline',
      stalled: false,
      stoppedReason: undefined,
    });
    return;
  }
  ctx.transportStarted = true;
  const earlyEnvelopes: WireEnvelopeV4[] = [];
  const tryApplyRemote = (env: WireEnvelopeV4): boolean => {
    try {
      ctx.api.applyRemoteEnvelope(env);
      return true;
    } catch {
      return false;
    }
  };
  const flushEarlyEnvelopes = (): void => {
    if (earlyEnvelopes.length === 0) return;
    let appliedAny = false;
    for (const env of earlyEnvelopes.splice(0)) {
      if (
        (typeof env.revision !== 'number' || env.revision > state.revision) &&
        tryApplyRemote(env)
      ) {
        appliedAny = true;
      }
    }
    if (appliedAny) persistLocalState(ctx);
  };
  ctx.unsubTransportEnv =
    transport.onEnvelope?.((env) => {
      if (ctx.destroyed || ctx.manualOffline) return;
      if (!ctx.transportReady && transport.getInitialSnapshot) {
        earlyEnvelopes.push(env);
        return;
      }
      if (tryApplyRemote(env)) persistLocalState(ctx);
      updateSyncStatus(ctx);
    }) ?? null;
  ctx.unsubTransportEvent =
    transport.onEvent?.((event) => {
      if (ctx.destroyed) return;
      for (const listener of [...ctx.eventListeners]) listener(event);
    }) ?? null;
  ctx.unsubTransportPresence =
    transport.onPresence?.((rawFrame) =>
      handleRemotePresenceFrame(ctx, rawFrame)
    ) ?? null;

  let snapshotLoading = false;
  let snapshotLoaded = false;
  let wsSnapshotApplied = false;

  const isStoppedOrOff = () =>
    ctx.destroyed ||
    ctx.manualOffline ||
    ctx.syncStatus.connection === 'stopped';
  const stopFromStatus = (
    tStatus: SyncStatus | undefined,
    fallback: SyncStatus,
    defaultReason?: SyncStatus['stoppedReason'],
    defaultStalled?: boolean
  ) => {
    updateSyncStatus(ctx, {
      connection: 'stopped',
      stalled: tStatus?.stalled ?? defaultStalled ?? fallback.stalled,
      stoppedReason:
        tStatus?.stoppedReason ?? fallback.stoppedReason ?? defaultReason,
    });
  };
  const setStatusFromTransport = (
    fallbackConn: SyncConnectionState,
    tStatus = transport.getStatus?.()
  ) => {
    updateSyncStatus(ctx, {
      connection: tStatus?.connection ?? fallbackConn,
      stalled: tStatus?.stalled ?? false,
      stoppedReason: tStatus?.stoppedReason,
    });
  };

  ctx.unsubTransportSnapshot =
    transport.onSnapshot?.((snap) => {
      if (isStoppedOrOff() || !snap?.value) return;
      if (snap.revision < state.revision) {
        const dropped = state.pendingOutbound.splice(0);
        if (dropped.length > 0) {
          movePendingEnvelopesToKept(ctx, dropped, 'room-reset');
        }
        ctx.pendingWireSeqByKey.clear();
        ctx.frozenRestoredKeys.clear();
        ctx.awaitingHeadKey = null;
        ctx.inFlightKey = null;
        ctx.lockedNextKey = null;
        state.nextUpdate = null;
        state.openUpdate = null;
        state.bufferedEnvelopes.clear();
        state.committedLog.length = 0;
        state.seenKeys.clear();
        wsSnapshotApplied = true;
        hydrateSnapshotValue(ctx, snap.value, snap.revision, { reset: true });
        persistLocalState(ctx);
        updateSyncStatus(ctx);
        return;
      }
      if (
        (wsSnapshotApplied &&
          state.revision > 0 &&
          snap.revision === state.revision) ||
        (state.pendingOutbound.length > 0 && snap.revision <= state.revision)
      ) {
        return;
      }
      wsSnapshotApplied = true;
      applyIncomingSnapshot(ctx, snap);
    }) ?? null;

  const loadInitialSnapshot = () => {
    if (
      !transport.getInitialSnapshot ||
      snapshotLoading ||
      snapshotLoaded ||
      isStoppedOrOff()
    ) {
      return;
    }
    snapshotLoading = true;
    void Promise.resolve(transport.getInitialSnapshot())
      .then((snap) => {
        snapshotLoading = false;
        snapshotLoaded = true;
        if (isStoppedOrOff()) return;
        const preStatus = transport.getStatus?.();
        if (preStatus?.connection === 'stopped') {
          ctx.transportReady = true;
          stopFromStatus(preStatus, preStatus);
          return;
        }
        if (snap?.value) applyIncomingSnapshot(ctx, snap);
        ctx.transportReady = true;
        flushEarlyEnvelopes();
        const curStatus = ctx.api.status();
        const tStatus = transport.getStatus?.();
        if (
          curStatus.connection === 'stopped' ||
          tStatus?.connection === 'stopped'
        ) {
          stopFromStatus(tStatus, curStatus);
          return;
        }
        const nextConn = tStatus ? tStatus.connection : 'connected';
        applyTransportStatus(ctx, tStatus, nextConn);
        if (nextConn === 'connected') scheduleOutboundDrain(ctx);
      })
      .catch(() => {
        snapshotLoading = false;
        snapshotLoaded = true;
        if (ctx.destroyed) return;
        ctx.transportReady = true;
        flushEarlyEnvelopes();
        const tStatus = transport.getStatus?.();
        const alreadyStopped =
          ctx.syncStatus.connection === 'stopped' ||
          tStatus?.connection === 'stopped';
        stopFromStatus(
          tStatus,
          ctx.syncStatus,
          'open-failed',
          alreadyStopped ? undefined : true
        );
      });
  };

  let wakingOutbound = false;
  ctx.unsubTransportStatus =
    transport.subscribeStatus?.(() => {
      if (ctx.destroyed || ctx.manualOffline) return;
      const tStatus = transport.getStatus?.();
      if (!tStatus) return;
      if (
        tStatus.connection === 'offline' ||
        tStatus.connection === 'stopped'
      ) {
        ctx.needsPresenceSync = true;
        clearRemoteCursors(ctx);
      } else if (tStatus.connection === 'connecting') {
        ctx.needsPresenceSync = true;
      }
      if (
        transport.getInitialSnapshot &&
        !snapshotLoaded &&
        (tStatus.connection === 'connecting' ||
          tStatus.connection === 'connected')
      ) {
        loadInitialSnapshot();
      }
      const effectiveConn =
        tStatus.connection === 'connected' &&
        transport.getInitialSnapshot &&
        !ctx.transportReady
          ? 'connecting'
          : tStatus.connection;
      applyTransportStatus(ctx, tStatus, effectiveConn);
      if (effectiveConn === 'connected') {
        ctx.awaitingHeadKey = null;
        scheduleOutboundDrain(ctx);
      } else if (
        effectiveConn === 'offline' &&
        !wakingOutbound &&
        ctx.state.pendingOutbound.length > 0
      ) {
        wakingOutbound = true;
        queueMicrotask(() => {
          wakingOutbound = false;
          wakeTransportForOutbound(ctx);
        });
      }
    }) ?? null;

  const pendingWireBindings = collectPendingWireBindings(ctx);
  transport.connect?.({
    ...(pendingWireBindings.length > 0 ? { pendingWireBindings } : {}),
    schemaIdentity: getLocalSchemaIdentity(ctx),
    seqOffset: ctx.sessionWireSeqOffset,
    ...(state.revision > 0 ? { version: state.revision } : {}),
  });

  if (!transport.getInitialSnapshot) {
    ctx.transportReady = true;
    const tStatus = transport.getStatus?.();
    if (ctx.manualOffline) {
      updateSyncStatus(ctx, {
        connection: 'offline',
        stalled: tStatus?.stalled ?? false,
        stoppedReason: tStatus?.stoppedReason,
      });
    } else {
      setStatusFromTransport('connecting', tStatus);
      if (tStatus?.connection === 'connected') scheduleOutboundDrain(ctx);
    }
    return;
  }

  const postConnectStatus = transport.getStatus?.();
  if (postConnectStatus?.connection === 'offline') {
    updateSyncStatus(ctx, {
      connection: 'connecting',
      stalled: postConnectStatus.stalled,
      stoppedReason: postConnectStatus.stoppedReason,
    });
    return;
  }

  loadInitialSnapshot();
}

export function setOnline(ctx: SyncRuntimeContext, online: boolean): void {
  ctx.manualOffline = !online;
  if (!online) {
    ctx.needsPresenceSync = true;
    clearRemoteCursors(ctx);
    ctx.options.transport?.disconnect?.();
    if (ctx.storageReady) {
      updateSyncStatus(ctx, {
        connection: 'offline',
        stalled: false,
        stoppedReason: undefined,
      });
    }
    return;
  }
  ctx.awaitingHeadKey = null;
  if (ctx.storageReady && ctx.openReady) {
    if (ctx.options.transport && !ctx.transportStarted) {
      startTransport(ctx);
    } else {
      ctx.options.transport?.connect?.({
        schemaIdentity: getLocalSchemaIdentity(ctx),
      });
      const tStatus = ctx.options.transport?.getStatus?.();
      updateSyncStatus(ctx, {
        connection: ctx.options.transport
          ? (tStatus?.connection ?? 'connecting')
          : 'connected',
        stalled: tStatus?.stalled ?? false,
        stoppedReason: tStatus?.stoppedReason,
      });
    }
  }
  scheduleOutboundDrain(ctx);
}

export function bootStorageAndTransport(ctx: SyncRuntimeContext): void {
  const finishBoot = (setConnecting: boolean) => {
    if (ctx.destroyed) return;
    ctx.storageReady = true;
    ctx.openReady = true;
    if (ctx.manualOffline || !ctx.options.transport) {
      updateSyncStatus(ctx, {
        connection: ctx.manualOffline ? 'offline' : 'connected',
        stalled: false,
      });
      return;
    }
    if (setConnecting) {
      updateSyncStatus(ctx, { connection: 'connecting', stalled: false });
    }
    startTransport(ctx);
  };
  if (ctx.localStorage) {
    void ctx.localStorage
      .load(ctx.localStorageKey)
      .then((bytes) => {
        if (ctx.destroyed) return;
        if (bytes && bytes.byteLength > 0) {
          try {
            applyPersistedStorageBytes(ctx, bytes);
          } catch {
            // Ignore corrupt local snapshot.
          }
        }
        finishBoot(true);
      })
      .catch(() => finishBoot(false));
  } else if (ctx.options.transport) {
    void Promise.resolve().then(() => finishBoot(false));
  }
}
