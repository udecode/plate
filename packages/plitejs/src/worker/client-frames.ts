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
} from './client-sync-frames';
import {
  convergeEditorToDocument,
  digestOfDocument,
  replaceSessionRecordsOnEditor,
} from './converge';
import type { ClientDecorationItem } from './decorations';
import { WORKER_PROTOCOL_CHANNEL, WORKER_PROTOCOL_VERSION } from './protocol';
import { RemoteEditorError, type WorkerHostFrame } from './types';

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
    } else if (
      state.status === 'ready' &&
      (frame.hostId !== state.acceptedHostId ||
        frame.connectionGen !== state.acceptedConnectionGen)
    ) {
      // Host reconnected on the same transport bridge: settle/cancel old
      // generation work and re-handshake cleanly.
      resetForHostReconnect(state);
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

  if (frame.type === 'decorations') {
    if (frame.seq > state.lastDecSeq) {
      state.lastDecSeq = frame.seq;
      for (const patch of frame.patches) {
        const patchRev = patch.revision ?? frame.revision;
        let ownerMap = state.decorationOwners.get(patch.owner);

        if (!ownerMap) {
          ownerMap = new Map<string, ClientDecorationItem>();
          state.decorationOwners.set(patch.owner, ownerMap);
        }

        if (patch.mode === 'replace') {
          ownerMap.clear();
          for (const dec of patch.decorations) {
            ownerMap.set(dec.key, {
              dec: cloneValue(dec),
              hostRevision: patchRev,
            });
          }
        } else {
          for (const key of patch.removeKeys) {
            ownerMap.delete(key);
          }
          for (const dec of patch.upsert) {
            ownerMap.set(dec.key, {
              dec: cloneValue(dec),
              hostRevision: patchRev,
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

  // #26 Rebased-write IME ComposingGate:
  // While composing on an attached editor, hold welcome, snapshot, ack,
  // reject, selection, and any frame behind an already-held frame. For a
  // standalone delta with empty hold queue, inspect the ACTUAL rebased H'
  // against live ownerEditor before deciding to apply or hold.
  const composing =
    !draining &&
    state.ownerEditor !== null &&
    isOwnerComposing(state.ownerEditor);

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
      // Strictly disjoint and conflict-free: fall through to apply H' immediately!
    }
  }

  switch (frame.type) {
    case 'welcome': {
      if (state.status !== 'connecting') {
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
      state.acceptedConnectionGen = frame.connectionGen;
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
      handleDeltaFrame(state, frame);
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
  for (const item of queued) {
    if (state.closed) break;
    processHostFrame(state, item.frame, item.bytes, true);
  }

  settleRevisionWaiters(state);
  notifySnapshot(state);
  if (state.pendingDecorationNotify || state.decorationOwners.size > 0) {
    notifyDecorations(state, true);
  }
  promoteNextQueued(state);
};
