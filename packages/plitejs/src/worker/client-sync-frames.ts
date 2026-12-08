import {
  DocumentChange,
  documentChangeBetween,
} from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { getDefined } from '../internal/get-defined';
import { documentOf, sameDocument, setValuedIn } from '../sync/wire/protocol';
import {
  enqueueLocalChange,
  planDeltaRebase,
  promoteNextQueued,
  rebuildQueuedTailOnto,
  requestResync,
} from './client-queue';
import {
  advanceContiguousSettledWatermark,
  type ClientRuntimeState,
  emitError,
  getExpectedAttachedLocalDoc,
  hydrateDecorations,
  notifyDecorations,
  notifySnapshot,
  type PendingEntry,
  pushConfirmedHistory,
  recordRejectedTx,
  rejectPrefixWaitersAtOrAfter,
  settlePrefixWaiters,
  settleRevisionWaiters,
  suppressCapture,
  toRejectCode,
} from './client-state';
import {
  applyRemoteChangeToEditor,
  applySessionRecordOpsToEditor,
  convergeEditorToDocument,
  digestOfDocument,
  replaceSessionRecordsOnEditor,
} from './converge';
import { RemoteEditorError, type WorkerHostFrame } from './types';

/** @internal */
export const handleAckFrame = (
  state: ClientRuntimeState<any, any>,
  frame: Extract<WorkerHostFrame, { type: 'ack' }>
) => {
  const { ownerEditor } = state;

  if (!state.inFlight || state.inFlight.txSeq !== frame.txSeq) {
    if (frame.txSeq <= state.lastSettledTxSeq) return;
    void requestResync(state, 'unexpected-ack').catch(() => {});

    return;
  }

  const settled = state.inFlight;
  const runSuppressed = <T>(fn: () => T): T => suppressCapture(state, fn);

  if (frame.noop) {
    state.inFlight = null;
    advanceContiguousSettledWatermark(state, frame.txSeq);

    if (
      ownerEditor &&
      state.confirmedDoc &&
      frame.rewritten &&
      !sameDocument(state.confirmedDoc, settled.after)
    ) {
      const targetLocal = rebuildQueuedTailOnto(
        state,
        settled.after,
        state.confirmedDoc,
        frame.revision
      );

      convergeEditorToDocument(ownerEditor, targetLocal, runSuppressed);
    }

    if (
      state.syncSessionRecords &&
      ownerEditor &&
      frame.sessionRecords &&
      frame.sessionRecords.length > 0
    ) {
      applySessionRecordOpsToEditor(
        ownerEditor,
        frame.sessionRecords,
        runSuppressed
      );
    }

    settled.resolvePromise?.({
      ok: true,
      revision: frame.revision,
      rewritten: frame.rewritten,
      txSeq: frame.txSeq,
    });
    settlePrefixWaiters(state);
    settleRevisionWaiters(state);
    notifySnapshot(state);
    promoteNextQueued(state);

    return;
  }

  if (frame.revision !== state.confirmedRevision + 1) {
    void requestResync(state, 'ack-revision-gap').catch(() => {});

    return;
  }

  if (!ownerEditor) {
    // Headless mode: validate/apply BEFORE clearing inFlight so a bad
    // change triggers clean resync rather than stranding the submit promise.
    let appliedChange: DocumentChange;
    let nextConfirmed: JsonEditorValue | null = state.confirmedDoc;

    try {
      appliedChange = frame.appliedChange
        ? DocumentChange.fromJSON(frame.appliedChange)
        : settled.change;
      if (state.confirmedDoc) {
        nextConfirmed = appliedChange.apply(state.confirmedDoc);
      }
    } catch {
      void requestResync(state, 'headless-ack-apply-failed').catch(() => {});

      return;
    }

    state.inFlight = null;
    advanceContiguousSettledWatermark(state, frame.txSeq);

    if (state.confirmedDoc && nextConfirmed) {
      pushConfirmedHistory(
        state,
        frame.revision,
        state.confirmedDoc,
        nextConfirmed,
        appliedChange
      );
      state.confirmedDoc = nextConfirmed;
    }
    state.confirmedRevision = frame.revision;
    settled.resolvePromise?.({
      ok: true,
      revision: frame.revision,
      rewritten: frame.rewritten,
      txSeq: frame.txSeq,
    });
    settlePrefixWaiters(state);
    settleRevisionWaiters(state);
    notifySnapshot(state);
    promoteNextQueued(state);

    return;
  }

  if (!state.confirmedDoc) {
    void requestResync(state, 'missing-confirmed-doc').catch(() => {});

    return;
  }

  if (!frame.rewritten) {
    state.inFlight = null;
    advanceContiguousSettledWatermark(state, frame.txSeq);

    // Fast path: 0 DOM/editor mutations!
    const nextConfirmed = settled.after;

    pushConfirmedHistory(
      state,
      frame.revision,
      state.confirmedDoc,
      nextConfirmed,
      settled.change
    );
    state.confirmedDoc = nextConfirmed;
    state.confirmedRevision = frame.revision;

    if (
      state.syncSessionRecords &&
      frame.sessionRecords &&
      frame.sessionRecords.length > 0
    ) {
      applySessionRecordOpsToEditor(
        ownerEditor,
        frame.sessionRecords,
        runSuppressed
      );
    }

    settled.resolvePromise?.({
      ok: true,
      revision: frame.revision,
      rewritten: false,
      txSeq: frame.txSeq,
    });

    // Idle digest check verifies live mirror doc against host digest.
    if (
      frame.digest !== undefined &&
      state.queuedTail.length === 0 &&
      digestOfDocument(ownerEditor.read.value()) !== frame.digest
    ) {
      void requestResync(state, 'idle-digest-mismatch').catch(() => {});
    }

    settlePrefixWaiters(state);
    settleRevisionWaiters(state);
    notifySnapshot(state);
    promoteNextQueued(state);

    return;
  }

  // Rewritten ack: validate and apply authoritative appliedChange before
  // clearing inFlight so any failure routes to resync without stranding.
  if (!frame.appliedChange) {
    void requestResync(state, 'missing-applied-change').catch(() => {});

    return;
  }

  let appliedChange: DocumentChange;
  let nextConfirmed: JsonEditorValue;

  try {
    appliedChange = DocumentChange.fromJSON(frame.appliedChange);
    nextConfirmed = appliedChange.apply(state.confirmedDoc);
  } catch {
    void requestResync(state, 'rewritten-ack-apply-failed').catch(() => {});

    return;
  }

  state.inFlight = null;
  advanceContiguousSettledWatermark(state, frame.txSeq);

  pushConfirmedHistory(
    state,
    frame.revision,
    state.confirmedDoc,
    nextConfirmed,
    appliedChange
  );
  state.confirmedDoc = nextConfirmed;
  state.confirmedRevision = frame.revision;

  const alreadyMatched =
    !settled.rolledBack &&
    sameDocument(nextConfirmed, settled.after) &&
    (frame.digest === undefined ||
      digestOfDocument(ownerEditor.read.value()) === frame.digest);

  if (!alreadyMatched) {
    const targetLocal = rebuildQueuedTailOnto(
      state,
      settled.after,
      nextConfirmed,
      frame.revision
    );

    convergeEditorToDocument(ownerEditor, targetLocal, runSuppressed);
  }

  if (
    state.syncSessionRecords &&
    frame.sessionRecords &&
    frame.sessionRecords.length > 0
  ) {
    applySessionRecordOpsToEditor(
      ownerEditor,
      frame.sessionRecords,
      runSuppressed
    );
  }

  settled.resolvePromise?.({
    ok: true,
    revision: frame.revision,
    rewritten: true,
    txSeq: frame.txSeq,
  });
  settlePrefixWaiters(state);
  settleRevisionWaiters(state);
  notifySnapshot(state);
  if (state.decorationOwners.size > 0) {
    notifyDecorations(state);
  }
  promoteNextQueued(state);
};

/** @internal */
export const handleRejectFrame = (
  state: ClientRuntimeState<any, any>,
  frame: Extract<WorkerHostFrame, { type: 'reject' }>
) => {
  const { ownerEditor } = state;

  if (!state.inFlight || state.inFlight.txSeq !== frame.txSeq) {
    if (frame.txSeq <= state.lastSettledTxSeq) return;
    void requestResync(state, 'unexpected-reject').catch(() => {});

    return;
  }

  const rejected = state.inFlight;
  const rejectErr = new RemoteEditorError(frame.code, frame.message);

  state.inFlight = null;
  recordRejectedTx(state, frame.txSeq, rejectErr);
  advanceContiguousSettledWatermark(state, frame.txSeq);

  try {
    state.options.onReject?.({
      code: frame.code,
      message: frame.message,
      revision: frame.revision,
      txSeq: frame.txSeq,
    });
  } catch {
    // Ignore observer error.
  }

  rejected.resolvePromise?.({
    code: frame.code,
    message: frame.message,
    ok: false,
    revision: frame.revision,
    txSeq: frame.txSeq,
  });

  rejectPrefixWaitersAtOrAfter(state, frame.txSeq, rejectErr);

  if (ownerEditor && state.confirmedDoc) {
    // Rebuild from exact confirmedDoc (never CRDT invert()!) so
    // V4_RECORD_META_SET, PN-Counter, OR-Set, and history:'retain' converge identically.
    const targetLocal = rebuildQueuedTailOnto(
      state,
      rejected.after,
      state.confirmedDoc,
      frame.revision
    );

    convergeEditorToDocument(ownerEditor, targetLocal, (fn) =>
      suppressCapture(state, fn)
    );
  }

  if (frame.code === 'stale-base') {
    void requestResync(state, 'stale-base').catch(() => {});
  } else {
    settlePrefixWaiters(state);
    settleRevisionWaiters(state);
    notifySnapshot(state);
    if (state.decorationOwners.size > 0) {
      notifyDecorations(state);
    }
    promoteNextQueued(state);
  }
};

/** @internal */
export const handleDeltaFrame = (
  state: ClientRuntimeState<any, any>,
  frame: Extract<WorkerHostFrame, { type: 'delta' }>
) => {
  const { ownerEditor } = state;
  const runSuppressed = <T>(fn: () => T): T => suppressCapture(state, fn);

  if (!frame.change) {
    // Session-record-only update at current revision.
    if (
      state.syncSessionRecords &&
      ownerEditor &&
      frame.sessionRecords &&
      frame.sessionRecords.length > 0
    ) {
      applySessionRecordOpsToEditor(
        ownerEditor,
        frame.sessionRecords,
        runSuppressed
      );
    }
    notifySnapshot(state);

    return;
  }

  if (frame.revision !== state.confirmedRevision + 1 || !state.confirmedDoc) {
    void requestResync(state, 'delta-revision-gap').catch(() => {});

    return;
  }

  let hostChange: DocumentChange;
  let nextConfirmed: JsonEditorValue;

  try {
    hostChange = DocumentChange.fromJSON(frame.change);
    nextConfirmed = hostChange.apply(state.confirmedDoc);
  } catch {
    void requestResync(state, 'delta-apply-failed').catch(() => {});

    return;
  }

  if (!ownerEditor) {
    pushConfirmedHistory(
      state,
      frame.revision,
      state.confirmedDoc,
      nextConfirmed,
      hostChange
    );
    state.confirmedDoc = nextConfirmed;
    state.confirmedRevision = frame.revision;
    settleRevisionWaiters(state);
    notifySnapshot(state);

    return;
  }

  const planned = planDeltaRebase(state, hostChange, nextConfirmed);

  if (planned.ok) {
    pushConfirmedHistory(
      state,
      frame.revision,
      state.confirmedDoc,
      nextConfirmed,
      hostChange
    );
    state.confirmedDoc = nextConfirmed;
    state.confirmedRevision = frame.revision;

    if (state.inFlight && planned.rebasedInFlight) {
      state.inFlight.baseBefore = planned.rebasedInFlight.baseBefore;
      state.inFlight.baseRevision = frame.revision;
      state.inFlight.change = planned.rebasedInFlight.change;
      state.inFlight.changeJson = planned.rebasedInFlight.change.toJSON();
      state.inFlight.after = planned.rebasedInFlight.after;
    }
    for (let i = 0; i < state.queuedTail.length; i += 1) {
      const entry = getDefined(state.queuedTail[i]);
      const nextEntry = getDefined(planned.rebasedTail[i]);

      entry.baseBefore = nextEntry.baseBefore;
      entry.baseRevision = frame.revision;
      entry.change = nextEntry.change;
      entry.changeJson = nextEntry.change.toJSON();
      entry.after = nextEntry.after;
    }

    // Zero-flicker H' apply: never rolls back local typing!
    const outcome = applyRemoteChangeToEditor(
      ownerEditor,
      planned.hPrime,
      runSuppressed
    );

    if (outcome === 'rewritten') {
      const expectedLocal = getExpectedAttachedLocalDoc(state);
      const actualLocal = documentOf(ownerEditor.read.value());

      if (expectedLocal && !sameDocument(actualLocal, expectedLocal)) {
        const residue = documentChangeBetween(expectedLocal, actualLocal, {
          isSetValued: setValuedIn(ownerEditor),
        });

        if (!residue.empty) {
          enqueueLocalChange(state, residue, expectedLocal, actualLocal, {});
        }
      }
    }
  } else {
    // Conflict fallback: advance confirmedDoc, preserve/rebase tail when
    // no inFlight is active, or drop dependent tail while resetting
    // inFlight to an empty change until the host settles it.
    try {
      state.options.onConflict?.({
        reason: planned.reason,
        revision: frame.revision,
        txSeq: state.inFlight?.txSeq,
      });
    } catch {
      // Ignore observer error.
    }

    const oldConfirmedDoc = state.confirmedDoc;

    pushConfirmedHistory(
      state,
      frame.revision,
      state.confirmedDoc,
      nextConfirmed,
      hostChange
    );
    state.confirmedDoc = nextConfirmed;
    state.confirmedRevision = frame.revision;

    const survivingTailTarget = state.inFlight
      ? nextConfirmed
      : rebuildQueuedTailOnto(
          state,
          oldConfirmedDoc,
          nextConfirmed,
          frame.revision
        );

    if (state.inFlight) {
      // Drop tail entries that depended on a conflicted inFlight; host will
      // settle inFlight with ack/reject shortly. Do NOT advance
      // lastSettledTxSeq past the unsettled inFlight!
      const dropped = state.queuedTail.splice(0);

      for (const entry of dropped) {
        const dropErr = new RemoteEditorError(
          'conflict',
          `Optimistic tail dropped on rebase conflict (${planned.reason}).`
        );

        recordRejectedTx(state, entry.txSeq, dropErr);
        entry.resolvePromise?.({
          code: 'conflict',
          message: dropErr.message,
          ok: false,
          revision: frame.revision,
          txSeq: entry.txSeq,
        });
        rejectPrefixWaitersAtOrAfter(state, entry.txSeq, dropErr);
      }
      state.inFlight.baseBefore = nextConfirmed;
      state.inFlight.baseRevision = frame.revision;
      state.inFlight.change = DocumentChange.empty;
      state.inFlight.changeJson = DocumentChange.empty.toJSON();
      state.inFlight.after = nextConfirmed;
      state.inFlight.rolledBack = true;
    }

    convergeEditorToDocument(ownerEditor, survivingTailTarget, runSuppressed);
    if (!state.inFlight) {
      settlePrefixWaiters(state);
    }
  }

  if (
    state.syncSessionRecords &&
    frame.sessionRecords &&
    frame.sessionRecords.length > 0
  ) {
    applySessionRecordOpsToEditor(
      ownerEditor,
      frame.sessionRecords,
      runSuppressed
    );
  }

  settleRevisionWaiters(state);
  notifySnapshot(state);
  if (state.decorationOwners.size > 0) {
    notifyDecorations(state);
  }
};

/** @internal */
export const handleSnapshotFrame = (
  state: ClientRuntimeState<any, any>,
  frame: Extract<WorkerHostFrame, { type: 'snapshot' }>
) => {
  if (
    state.acceptedConnectionGen > 0 &&
    frame.connectionGen < state.acceptedConnectionGen
  ) {
    return;
  }
  if (
    frame.resyncId !== undefined &&
    state.activeResyncId > 0 &&
    frame.resyncId < state.activeResyncId
  ) {
    return;
  }
  if (digestOfDocument(frame.document) !== frame.digest) {
    const err = new RemoteEditorError(
      'protocol-error',
      'Snapshot digest mismatch.'
    );

    emitError(state, err);
    state.failFatal(err);

    return;
  }

  state.acceptedConnectionGen = Math.max(
    state.acceptedConnectionGen,
    frame.connectionGen
  );
  state.resyncInFlight = false;
  state.activeResyncId = 0;
  state.confirmedRevision = frame.revision;
  state.confirmedDoc = documentOf(frame.document);
  state.confirmedHistory.length = 0;

  // Watermark settlement: any txSeq <= frame.lastSettledTxSeq is already
  // accounted for on the host (preventing duplicate replay!).
  if (state.inFlight && state.inFlight.txSeq <= frame.lastSettledTxSeq) {
    const settled = state.inFlight;

    state.inFlight = null;
    const priorReject = state.rejectedTxErrors.get(settled.txSeq);

    if (priorReject) {
      settled.resolvePromise?.({
        code: toRejectCode(priorReject.code),
        message: priorReject.message,
        ok: false,
        revision: frame.revision,
        txSeq: settled.txSeq,
      });
    } else {
      settled.resolvePromise?.({
        ok: true,
        revision: frame.revision,
        rewritten: true,
        txSeq: settled.txSeq,
      });
    }
  } else if (state.inFlight) {
    // Unsettled inFlight across snapshot reset: reject cleanly so no stale replay occurs.
    const dropped = state.inFlight;
    const dropErr = new RemoteEditorError(
      'conflict',
      'Snapshot resync superseded unsettled submission.'
    );

    state.inFlight = null;
    recordRejectedTx(state, dropped.txSeq, dropErr);
    try {
      state.options.onConflict?.({
        reason: 'snapshot-superseded-inflight',
        revision: frame.revision,
        txSeq: dropped.txSeq,
      });
    } catch {
      // Ignore observer error.
    }
    dropped.resolvePromise?.({
      code: 'conflict',
      message: dropErr.message,
      ok: false,
      revision: frame.revision,
      txSeq: dropped.txSeq,
    });
    rejectPrefixWaitersAtOrAfter(state, dropped.txSeq, dropErr);
  }

  // Settle any tail entries already covered by host watermark, while
  // preserving unsent local edits above the watermark so composed text
  // and queued user typing survive snapshot recovery!
  const unsettledTail: PendingEntry[] = [];

  for (const entry of state.queuedTail.splice(0)) {
    if (entry.txSeq <= frame.lastSettledTxSeq) {
      const priorReject = state.rejectedTxErrors.get(entry.txSeq);

      if (priorReject) {
        entry.resolvePromise?.({
          code: toRejectCode(priorReject.code),
          message: priorReject.message,
          ok: false,
          revision: frame.revision,
          txSeq: entry.txSeq,
        });
      } else {
        entry.resolvePromise?.({
          ok: true,
          revision: frame.revision,
          rewritten: true,
          txSeq: entry.txSeq,
        });
      }
    } else {
      unsettledTail.push(entry);
    }
  }
  state.queuedTail.push(...unsettledTail);
  advanceContiguousSettledWatermark(state, frame.lastSettledTxSeq);

  if (state.ownerEditor) {
    const runSuppressed = <T>(fn: () => T): T => suppressCapture(state, fn);
    let targetLocal = state.confirmedDoc;

    if (state.queuedTail.length > 0) {
      const firstTailBase = getDefined(state.queuedTail[0]).baseBefore;

      targetLocal = rebuildQueuedTailOnto(
        state,
        firstTailBase,
        state.confirmedDoc,
        frame.revision
      );
    }

    convergeEditorToDocument(state.ownerEditor, targetLocal, runSuppressed, {
      snapshot: true,
    });
    if (state.syncSessionRecords && frame.sessionRecords) {
      replaceSessionRecordsOnEditor(
        state.ownerEditor,
        frame.sessionRecords,
        runSuppressed
      );
    }
  }

  hydrateDecorations(state, frame.decorations, frame.revision);

  for (const waiter of [...state.resyncWaiters]) {
    state.resyncWaiters.delete(waiter);
    waiter.resolve();
  }
  settlePrefixWaiters(state);
  settleRevisionWaiters(state);
  notifySnapshot(state);
  promoteNextQueued(state);
};
