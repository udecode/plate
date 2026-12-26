import { cloneValue, type Step } from '../core';
import { cloneDocument } from '../core/clone';
import {
  applyPersistedStorageBytes,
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
  syncDualBucketView,
  type SyncRuntimeContext,
} from './client-types';
import {
  clipKeptPreview,
  extractStepsText,
  previewKeptStepsDocuments,
} from './kept-preview.internal';
import { isEncryptedEnvelope, type WireEnvelopeV4 } from './wire';

export function scheduleOutboundDrain(ctx: SyncRuntimeContext): void {
  const { transport } = ctx.options;
  const tStatus = transport?.getStatus?.();
  if (
    ctx.destroyed ||
    ctx.manualOffline ||
    !transport?.send ||
    !ctx.transportReady ||
    (tStatus && tStatus.connection !== 'connected') ||
    ctx.inFlightSends > 0 ||
    ctx.retryTimer !== null ||
    ctx.drainScheduled ||
    ctx.state.pendingOutbound.length === 0
  ) {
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
  const tStatus = transport?.getStatus?.();
  if (
    ctx.destroyed ||
    ctx.manualOffline ||
    !transport?.send ||
    !ctx.transportReady ||
    (tStatus && tStatus.connection !== 'connected') ||
    ctx.inFlightSends > 0 ||
    ctx.retryTimer !== null
  ) {
    return;
  }
  const nextEnv = state.pendingOutbound[0];
  if (!nextEnv) {
    ctx.awaitingHeadKey = null;
    updateSyncStatus(ctx);
    return;
  }
  const key = envelopeKey(nextEnv.actorId, nextEnv.clientSeq);
  if (ctx.awaitingHeadKey === key) {
    return;
  }
  const envToSend: WireEnvelopeV4 =
    !isEncryptedEnvelope(nextEnv) && nextEnv.baseRevision < state.revision
      ? { ...nextEnv, baseRevision: state.revision }
      : nextEnv;
  if (envToSend !== nextEnv) {
    state.pendingOutbound[0] = envToSend;
  }
  ctx.inFlightSends += 1;
  ctx.inFlightKey = key;
  ctx.lockedNextKey = key;
  syncDualBucketView(ctx);
  updateSyncStatus(ctx);
  void Promise.resolve(transport.send(envToSend))
    .then((res) => {
      if (ctx.destroyed) return;
      if (res && typeof res === 'object') {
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
            // Already acknowledged via broadcast
          }
        } else {
          const isDisconnected =
            ctx.manualOffline ||
            rec.reason === 'disconnected' ||
            rec.reason === 'offline';
          if (isDisconnected) {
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
            const delayMs = Math.max(
              10,
              Math.min(2000, rec.retryAfterMs ?? 50)
            );
            ctx.retryTimer = setTimeout(() => {
              ctx.retryTimer = null;
              drainNextOutbound(ctx);
            }, delayMs);
          } else {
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
            const stepsCopy = cloneValue(recoveredSteps);
            const text = extractStepsText(stepsCopy);
            const preview = clipKeptPreview(text) || reasonText;
            const exportPayload = cloneValue({
              ...envToSend,
              steps: stepsCopy,
            });
            pushKeptEntry(
              ctx,
              {
                createdAt: Date.now(),
                exportChange: () => cloneValue(exportPayload),
                id: `kept:${key}`,
                preview,
                ...(stepsCopy.length > 0
                  ? {
                      previewDocuments: () =>
                        previewKeptStepsDocuments(
                          () => cloneDocument(ctx.host.getValue()),
                          stepsCopy
                        ),
                    }
                  : {}),
                reason: {
                  ...(typeof rec.code === 'string' && rec.code.length > 0
                    ? { code: rec.code }
                    : {}),
                  kind: 'refused',
                  reason: reasonText,
                },
                text,
              },
              stepsCopy
            );
            persistLocalState(ctx);
          }
        }
      }
    })
    .catch(() => {
      // Transport error handled via transport status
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
      syncDualBucketView(ctx);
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
  if (!options.transport || ctx.destroyed || ctx.transportStarted) return;
  if (ctx.manualOffline) {
    updateSyncStatus(ctx, {
      connection: 'offline',
      stalled: false,
      stoppedReason: undefined,
    });
    return;
  }
  ctx.transportStarted = true;
  const { transport } = options;
  const earlyEnvelopes: WireEnvelopeV4[] = [];
  const flushEarlyEnvelopes = (): void => {
    if (earlyEnvelopes.length === 0) return;
    const queued = earlyEnvelopes.splice(0);
    let appliedAny = false;
    for (const env of queued) {
      if (typeof env.revision === 'number' && env.revision <= state.revision) {
        continue;
      }
      try {
        ctx.api.applyRemoteEnvelope(env);
        appliedAny = true;
      } catch {
        // Ignore malformed remote frames
      }
    }
    if (appliedAny) {
      persistLocalState(ctx);
    }
  };
  ctx.unsubTransportEnv =
    transport.onEnvelope?.((env) => {
      if (ctx.destroyed || ctx.manualOffline) return;
      if (!ctx.transportReady && transport.getInitialSnapshot) {
        earlyEnvelopes.push(env);
        return;
      }
      try {
        ctx.api.applyRemoteEnvelope(env);
        persistLocalState(ctx);
      } catch {
        // Ignore malformed remote frames
      }
      updateSyncStatus(ctx);
    }) ?? null;
  ctx.unsubTransportEvent =
    transport.onEvent?.((event) => {
      if (ctx.destroyed) return;
      for (const listener of [...ctx.eventListeners]) {
        listener(event);
      }
    }) ?? null;
  ctx.unsubTransportPresence =
    transport.onPresence?.((rawFrame) =>
      handleRemotePresenceFrame(ctx, rawFrame)
    ) ?? null;

  let snapshotLoading = false;
  let snapshotLoaded = false;
  let wsSnapshotApplied = false;

  ctx.unsubTransportSnapshot =
    transport.onSnapshot?.((snap) => {
      if (
        ctx.destroyed ||
        ctx.manualOffline ||
        ctx.syncStatus.connection === 'stopped' ||
        !snap?.value
      ) {
        return;
      }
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
        wsSnapshotApplied &&
        state.revision > 0 &&
        snap.revision === state.revision
      ) {
        return;
      }
      if (state.pendingOutbound.length > 0 && snap.revision <= state.revision) {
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
      ctx.destroyed ||
      ctx.manualOffline ||
      ctx.syncStatus.connection === 'stopped'
    ) {
      return;
    }
    snapshotLoading = true;
    void Promise.resolve(transport.getInitialSnapshot())
      .then((snap) => {
        snapshotLoading = false;
        snapshotLoaded = true;
        if (
          ctx.destroyed ||
          ctx.manualOffline ||
          ctx.syncStatus.connection === 'stopped'
        ) {
          return;
        }
        const preStatus = transport.getStatus?.();
        if (preStatus?.connection === 'stopped') {
          ctx.transportReady = true;
          updateSyncStatus(ctx, {
            connection: 'stopped',
            stalled: preStatus.stalled,
            stoppedReason: preStatus.stoppedReason,
          });
          return;
        }
        if (snap && snap.value) {
          applyIncomingSnapshot(ctx, snap);
        }
        ctx.transportReady = true;
        flushEarlyEnvelopes();
        const currentSyncStatus = ctx.api.status();
        const tStatus = transport.getStatus?.();
        if (
          currentSyncStatus.connection === 'stopped' ||
          tStatus?.connection === 'stopped'
        ) {
          updateSyncStatus(ctx, {
            connection: 'stopped',
            stalled: tStatus?.stalled ?? currentSyncStatus.stalled,
            stoppedReason:
              tStatus?.stoppedReason ?? currentSyncStatus.stoppedReason,
          });
          return;
        }
        const nextConnection = tStatus ? tStatus.connection : 'connected';
        updateSyncStatus(ctx, {
          ...(tStatus?.access !== undefined ? { access: tStatus.access } : {}),
          ...(tStatus?.actor !== undefined ? { actor: tStatus.actor } : {}),
          connection: nextConnection,
          ...(tStatus?.decide !== undefined ? { decide: tStatus.decide } : {}),
          ...(tStatus?.delegatedActors !== undefined
            ? { delegatedActors: tStatus.delegatedActors }
            : {}),
          ...(tStatus?.peer !== undefined ? { peer: tStatus.peer } : {}),
          stalled: tStatus?.stalled ?? false,
          stoppedReason: tStatus?.stoppedReason,
        });
        if (nextConnection === 'connected') {
          scheduleOutboundDrain(ctx);
        }
      })
      .catch(() => {
        snapshotLoading = false;
        snapshotLoaded = true;
        if (ctx.destroyed) return;
        ctx.transportReady = true;
        flushEarlyEnvelopes();
        const tStatus = transport.getStatus?.();
        if (
          ctx.syncStatus.connection === 'stopped' ||
          tStatus?.connection === 'stopped'
        ) {
          updateSyncStatus(ctx, {
            connection: 'stopped',
            stalled: tStatus?.stalled ?? ctx.syncStatus.stalled,
            stoppedReason:
              tStatus?.stoppedReason ??
              ctx.syncStatus.stoppedReason ??
              'open-failed',
          });
          return;
        }
        updateSyncStatus(ctx, {
          connection: 'stopped',
          stalled: true,
          stoppedReason: 'open-failed',
        });
      });
  };

  ctx.unsubTransportStatus =
    transport.subscribeStatus?.(() => {
      if (ctx.destroyed || ctx.manualOffline) return;
      const tStatus = transport.getStatus?.();
      if (tStatus) {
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
        const effectiveConnection =
          tStatus.connection === 'connected' &&
          transport.getInitialSnapshot &&
          !ctx.transportReady
            ? 'connecting'
            : tStatus.connection;
        updateSyncStatus(ctx, {
          ...(tStatus.access !== undefined ? { access: tStatus.access } : {}),
          ...(tStatus.actor !== undefined ? { actor: tStatus.actor } : {}),
          connection: effectiveConnection,
          ...(tStatus.decide !== undefined ? { decide: tStatus.decide } : {}),
          ...(tStatus.delegatedActors !== undefined
            ? { delegatedActors: tStatus.delegatedActors }
            : {}),
          ...(tStatus.peer !== undefined ? { peer: tStatus.peer } : {}),
          stalled: tStatus.stalled,
          stoppedReason: tStatus.stoppedReason,
        });
        if (effectiveConnection === 'connected') {
          ctx.awaitingHeadKey = null;
          scheduleOutboundDrain(ctx);
        }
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
    updateSyncStatus(ctx, {
      connection: ctx.manualOffline
        ? 'offline'
        : (tStatus?.connection ?? 'connecting'),
      stalled: tStatus?.stalled ?? false,
      stoppedReason: tStatus?.stoppedReason,
    });
    if (!ctx.manualOffline && tStatus?.connection === 'connected') {
      scheduleOutboundDrain(ctx);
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
  } else {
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
}

export function bootStorageAndTransport(ctx: SyncRuntimeContext): void {
  if (ctx.localStorage) {
    void ctx.localStorage
      .load(ctx.localStorageKey)
      .then((bytes) => {
        if (ctx.destroyed) return;
        if (bytes && bytes.byteLength > 0) {
          try {
            applyPersistedStorageBytes(ctx, bytes);
          } catch {
            // Ignore corrupt local snapshot
          }
        }
        ctx.storageReady = true;
        ctx.openReady = true;
        if (ctx.manualOffline || !ctx.options.transport) {
          updateSyncStatus(ctx, {
            connection: ctx.manualOffline ? 'offline' : 'connected',
            stalled: false,
          });
        } else {
          updateSyncStatus(ctx, {
            connection: 'connecting',
            stalled: false,
          });
          startTransport(ctx);
        }
      })
      .catch(() => {
        if (ctx.destroyed) return;
        ctx.storageReady = true;
        ctx.openReady = true;
        if (ctx.manualOffline) {
          updateSyncStatus(ctx, { connection: 'offline', stalled: false });
        } else {
          startTransport(ctx);
        }
      });
  } else if (ctx.options.transport) {
    void Promise.resolve().then(() => {
      if (ctx.destroyed) return;
      ctx.openReady = true;
      if (ctx.manualOffline) {
        updateSyncStatus(ctx, { connection: 'offline', stalled: false });
      } else {
        startTransport(ctx);
      }
    });
  }
}
