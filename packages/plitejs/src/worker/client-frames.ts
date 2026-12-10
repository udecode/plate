import { DocumentChange } from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import { getOwnerCompositionScope, isOwnerComposing } from '../core/view-state';
import { doesChangeIntersectComposition } from '../sync/wire/composing-scope';
import { documentOf } from '../sync/wire/protocol';
import {
  applyHostSelectionPayload,
  enqueueLocalChange,
  holdCompositionFrame,
  planDeltaRebase,
  promoteNextQueued,
  requestResync,
  resetForHostReconnect,
} from './client-queue';
import {
  type ClientRuntimeState,
  emitError,
  hydrateDecorations,
  isCompositionHolding,
  notifyDecorations,
  notifySnapshot,
  type RevisionWaiter,
  safePost,
  settlePrefixWaiters,
  settleRevisionWaiters,
  suppressCapture,
} from './client-state';
import {
  handleAckFrame,
  handleDeltaFrame,
  handleRejectFrame,
  handleSnapshotFrame,
  type PrePlannedDelta,
} from './client-sync-frames';
import {
  convergeEditorToDocument,
  digestOfDocument,
  replaceSessionRecordsOnEditor,
} from './converge';
import type { RevisionedDecorationItem } from './decorations-map';
import { WORKER_PROTOCOL_CHANNEL, WORKER_PROTOCOL_VERSION } from './protocol';
import { RemoteEditorError, type WorkerHostFrame } from './types';

const MAX_CONSECUTIVE_APPLY_ERRORS = 3;

/** @internal */
export const handleFrameApplyError = (
  state: ClientRuntimeState<any, any>,
  error: unknown
) => {
  const message =
    error instanceof Error
      ? error.message
      : 'Unexpected error processing host frame.';
  const err = new RemoteEditorError('protocol-error', message);

  state.consecutiveApplyErrors += 1;
  emitError(state, err);
  if (
    state.status === 'ready' &&
    state.consecutiveApplyErrors <= MAX_CONSECUTIVE_APPLY_ERRORS
  ) {
    void requestResync(state, 'frame-apply-error', true).catch(() => {});
  } else {
    state.failFatal(err);
  }
};

const isStaleReconnectWelcome = (
  state: ClientRuntimeState<any, any>,
  frame: Extract<WorkerHostFrame, { type: 'welcome' }>
): boolean => {
  const fence = state.reconnectFence;

  if (!fence) return false;

  const sameTargetHost =
    frame.hostId === fence.hostId &&
    (fence.hostInstanceId === null ||
      frame.hostInstanceId === fence.hostInstanceId);

  if (sameTargetHost) {
    return frame.connectionGen < fence.minConnectionGen;
  }

  const prev = state.reconnectPreviousHost;

  if (!prev || prev.hostId === null) return false;

  return (
    frame.hostId === prev.hostId &&
    (prev.hostInstanceId === null ||
      frame.hostInstanceId === prev.hostInstanceId)
  );
};

/** @internal */
export const processHostFrame = (
  state: ClientRuntimeState<any, any>,
  frame: WorkerHostFrame,
  bytes: number,
  draining = false
) => {
  if (state.closed) return;

  if (frame.type === 'host-ready') {
    if (state.status === 'connecting') {
      state.sendHello();
    } else if (state.status === 'ready') {
      const sameHostInstance =
        frame.hostId === state.acceptedHostId &&
        (frame.hostInstanceId === undefined ||
          state.acceptedHostInstanceId === null ||
          frame.hostInstanceId === state.acceptedHostInstanceId);

      // Ignore delayed host-ready from an older connectionGen on the same host
      // instance; treat a new host instance or >= generation as a reconnect.
      if (
        !sameHostInstance ||
        frame.connectionGen >= state.acceptedConnectionGen
      ) {
        resetForHostReconnect(
          state,
          frame.hostId,
          frame.hostInstanceId ?? null,
          frame.connectionGen
        );
      }
    }

    return;
  }

  if (frame.type === 'error') {
    const err = new RemoteEditorError(frame.code, frame.message);

    emitError(state, err);
    if (frame.fatal) {
      state.failFatal(err);
    }

    return;
  }

  if (frame.type === 'rpc-response') {
    const rpc = state.pendingRpcs.get(frame.id);

    if (!rpc) return;
    state.pendingRpcs.delete(frame.id);

    if (!frame.ok) {
      rpc.cancelTimer?.();
      rpc.cleanupAbort?.();
      rpc.reject(
        new RemoteEditorError(
          frame.errorCode ?? 'handler-error',
          frame.errorMessage ?? 'Remote RPC handler failed.'
        )
      );

      return;
    }

    if (
      state.confirmedRevision >= frame.revision &&
      !isCompositionHolding(state)
    ) {
      rpc.cancelTimer?.();
      rpc.cleanupAbort?.();
      rpc.resolve(frame.result);
    } else {
      const waiter: RevisionWaiter = {
        reject: (error) => {
          rpc.cancelTimer?.();
          rpc.cleanupAbort?.();
          rpc.reject(error);
        },
        resolve: () => {
          rpc.cancelTimer?.();
          rpc.cleanupAbort?.();
          rpc.resolve(frame.result);
        },
        targetRevision: frame.revision,
      };

      state.revisionWaiters.add(waiter);
      rpc.onRevisionWaiter?.(() => {
        state.revisionWaiters.delete(waiter);
      });
    }

    return;
  }

  // #26 Rebased-write IME ComposingGate:
  // While composing on an attached editor, hold welcome, snapshot, ack,
  // reject, selection, and any frame (including decorations) behind an
  // already-held frame. For a standalone delta with empty hold queue, inspect
  // the ACTUAL rebased H' against live ownerEditor before deciding to apply or hold.
  const composing =
    !draining &&
    state.ownerEditor !== null &&
    isOwnerComposing(state.ownerEditor);
  const hasHeldWelcome =
    state.status !== 'ready' &&
    state.heldCompositionFrames.some((item) => item.frame.type === 'welcome');

  if (frame.type !== 'welcome' && state.status !== 'ready' && !hasHeldWelcome) {
    // Ignore stale post-handshake frames before welcome completes.
    return;
  }

  if (frame.type === 'decorations') {
    if (composing && state.ownerEditor && isCompositionHolding(state)) {
      holdCompositionFrame(state, frame, bytes);

      return;
    }

    if (frame.seq > state.lastDecSeq) {
      state.lastDecSeq = frame.seq;
      for (const patch of frame.patches) {
        const patchRev = patch.revision ?? frame.revision;
        let ownerMap = state.decorationOwners.get(patch.owner);

        if (!ownerMap) {
          ownerMap = new Map<string, RevisionedDecorationItem>();
          state.decorationOwners.set(patch.owner, ownerMap);
        }

        if (patch.mode === 'replace') {
          ownerMap.clear();
          for (const dec of patch.decorations) {
            ownerMap.set(dec.key, {
              dec: cloneValue(dec),
              revision: patchRev,
            });
          }
        } else {
          for (const key of patch.removeKeys) {
            ownerMap.delete(key);
          }
          for (const dec of patch.upsert) {
            if (
              !ownerMap.has(dec.key) &&
              ownerMap.size >= state.maxDecorationsPerOwner
            ) {
              const err = new RemoteEditorError(
                'limit-exceeded',
                `Decoration owner "${patch.owner}" exceeds maxDecorationsPerOwner (${state.maxDecorationsPerOwner}).`
              );

              emitError(state, err);
              state.failFatal(err);

              return;
            }
            ownerMap.set(dec.key, {
              dec: cloneValue(dec),
              revision: patchRev,
            });
          }
        }

        if (ownerMap.size === 0) {
          state.decorationOwners.delete(patch.owner);
        }
      }
      notifyDecorations(state);
    }

    safePost(state, {
      channel: WORKER_PROTOCOL_CHANNEL,
      seq: frame.seq,
      type: 'dec-ack',
      version: WORKER_PROTOCOL_VERSION,
    });

    return;
  }

  let prePlannedDelta: PrePlannedDelta | undefined;

  if (composing && state.ownerEditor) {
    if (frame.type === 'welcome' && state.cancelHelloTimer) {
      state.cancelHelloTimer();
      state.cancelHelloTimer = null;
    }
    if (
      isCompositionHolding(state) ||
      frame.type === 'welcome' ||
      frame.type === 'snapshot' ||
      frame.type === 'ack' ||
      frame.type === 'reject' ||
      frame.type === 'selection'
    ) {
      holdCompositionFrame(state, frame, bytes);

      return;
    }

    if (frame.type === 'delta') {
      if (!frame.change) {
        holdCompositionFrame(state, frame, bytes);

        return;
      }
      if (
        frame.revision !== state.confirmedRevision + 1 ||
        !state.confirmedDoc
      ) {
        holdCompositionFrame(state, frame, bytes);

        return;
      }

      let hostChange: DocumentChange;
      let nextConfirmed: JsonEditorValue;

      try {
        hostChange = DocumentChange.fromJSON(frame.change);
        nextConfirmed = hostChange.apply(state.confirmedDoc);
      } catch {
        holdCompositionFrame(state, frame, bytes);

        return;
      }

      const planned = planDeltaRebase(state, hostChange, nextConfirmed);

      if (!planned.ok) {
        holdCompositionFrame(state, frame, bytes);

        return;
      }

      const liveDoc = documentOf(state.ownerEditor.read.value());
      const scope = getOwnerCompositionScope(state.ownerEditor);

      if (doesChangeIntersectComposition(liveDoc, planned.hPrime, scope)) {
        holdCompositionFrame(state, frame, bytes);

        return;
      }
      // Strictly disjoint and conflict-free: reuse the rebase plan directly.
      prePlannedDelta = { hostChange, nextConfirmed, planned };
    }
  }

  switch (frame.type) {
    case 'welcome': {
      if (
        state.status !== 'connecting' ||
        isStaleReconnectWelcome(state, frame)
      ) {
        return;
      }
      if (state.cancelHelloTimer) {
        state.cancelHelloTimer();
        state.cancelHelloTimer = null;
      }

      if (
        state.strictSchema &&
        state.schemaFingerprint !== undefined &&
        frame.schemaFingerprint !== state.schemaFingerprint
      ) {
        state.failFatal(
          new RemoteEditorError(
            'schema-mismatch',
            `Host schema fingerprint "${frame.schemaFingerprint}" does not match client "${state.schemaFingerprint}".`
          )
        );

        return;
      }

      state.clientId = frame.clientId;
      state.acceptedHostId = frame.hostId;
      state.acceptedHostInstanceId = frame.hostInstanceId ?? null;
      state.acceptedConnectionGen = frame.connectionGen;
      state.reconnectFence = null;
      state.reconnectPreviousHost = null;
      state.resyncInFlight = false;
      state.activeResyncId = 0;
      state.consecutiveApplyErrors = 0;
      state.hasCompletedInitialHandshake = true;
      state.confirmedRevision = frame.revision;
      state.confirmedHistory.length = 0;
      state.lastSettledTxSeq = Math.max(
        state.lastSettledTxSeq,
        frame.lastSettledTxSeq
      );

      if (state.ownerEditor) {
        const runSuppressed = <T>(fn: () => T): T => suppressCapture(state, fn);

        if (frame.document === undefined && state.initialDoc !== null) {
          // Host confirmed initialDigest matched: zero-copy cold attach!
          state.confirmedDoc = state.initialDoc;
          if (state.preWelcomeJournal.length > 0) {
            const journal = state.preWelcomeJournal.splice(0);

            for (const entry of journal) {
              enqueueLocalChange(
                state,
                entry.change,
                entry.baseBefore,
                entry.after,
                {
                  author: entry.author,
                  origin: entry.origin,
                  selectionAfter: entry.selectionAfter,
                  skipPromote: true,
                }
              );
            }
          }
        } else if (frame.document !== undefined) {
          state.confirmedDoc = documentOf(frame.document);
          if (state.preWelcomeJournal.length > 0) {
            state.preWelcomeJournal.length = 0;
            try {
              state.options.onConflict?.({
                reason: 'welcome-diverged',
                revision: frame.revision,
              });
            } catch {
              // Ignore observer errors.
            }
          }
          if (
            digestOfDocument(state.ownerEditor.read.value()) !== frame.digest
          ) {
            convergeEditorToDocument(
              state.ownerEditor,
              state.confirmedDoc,
              runSuppressed,
              { snapshot: true }
            );
          }
        }

        if (state.syncSessionRecords && frame.sessionRecords) {
          replaceSessionRecordsOnEditor(
            state.ownerEditor,
            frame.sessionRecords,
            runSuppressed
          );
        }

        if (
          state.applyHostSelection &&
          frame.selection &&
          state.queuedTail.length === 0 &&
          state.inFlight === null &&
          state.ownerEditor.read.selection.value() === null
        ) {
          applyHostSelectionPayload(state, frame.selection, frame.revision);
        }
      } else {
        state.confirmedDoc = frame.document ? documentOf(frame.document) : null;
        if (frame.selection) {
          state.currentSelection = frame.selection.selection
            ? cloneValue(frame.selection.selection)
            : null;
        }
      }

      hydrateDecorations(state, frame.decorations, frame.revision);
      state.status = 'ready';
      state.resolveReady();
      for (const waiter of [...state.handshakeWaiters]) {
        state.handshakeWaiters.delete(waiter);
        waiter.resolve();
      }
      for (const waiter of [...state.resyncWaiters]) {
        state.resyncWaiters.delete(waiter);
        waiter.resolve();
      }
      settlePrefixWaiters(state);
      settleRevisionWaiters(state);
      notifySnapshot(state);
      promoteNextQueued(state);
      break;
    }

    case 'ack': {
      handleAckFrame(state, frame);
      break;
    }

    case 'reject': {
      handleRejectFrame(state, frame);
      break;
    }

    case 'delta': {
      handleDeltaFrame(state, frame, prePlannedDelta);
      break;
    }

    case 'snapshot': {
      handleSnapshotFrame(state, frame);
      break;
    }

    case 'selection': {
      applyHostSelectionPayload(
        state,
        { bookmark: frame.bookmark, selection: frame.selection },
        frame.revision
      );
      break;
    }
  }
};

/** @internal */
export const drainHeldCompositionFrames = (
  state: ClientRuntimeState<any, any>
) => {
  if (
    state.closed ||
    !state.ownerEditor ||
    isOwnerComposing(state.ownerEditor)
  ) {
    return;
  }

  if (state.heldOverflow) {
    state.heldOverflow = false;
    state.heldCompositionFrames.length = 0;
    state.heldCompositionBytes = 0;
    if (state.status === 'connecting') {
      state.helloRetryCount = 0;
      state.sendHello();
      state.scheduleHelloRetry();
    } else {
      // Force a fresh resyncId so any older snapshot still in flight from
      // before overflow is ignored instead of superseding later edits.
      void requestResync(state, 'composition-overflow', true).catch(() => {});
    }
    notifySnapshot(state);
    notifyDecorations(state, true);

    return;
  }

  const queued = state.heldCompositionFrames.splice(0);

  state.heldCompositionBytes = 0;
  state.drainingComposition = true;
  try {
    for (const item of queued) {
      if (state.closed) break;
      try {
        processHostFrame(state, item.frame, item.bytes, true);
      } catch (error) {
        handleFrameApplyError(state, error);
        break;
      }
    }
  } finally {
    state.drainingComposition = false;
  }

  if (state.closed) return;

  settleRevisionWaiters(state);
  notifySnapshot(state);
  if (state.pendingDecorationNotify || state.decorationOwners.size > 0) {
    notifyDecorations(state, true);
  }
  promoteNextQueued(state);
};
