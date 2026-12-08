import {
  DocumentChange,
  documentChangeBetween,
  rebaseDocumentChange,
} from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import {
  createSelectionBookmark,
  resolveSelectionBookmark,
} from '../core/selection-bookmark';
import { REMOTE_UPDATE } from '../core/update-policy';
import type { EditorSelection } from '../interfaces/selection';
import { documentOf, sameDocument, setValuedIn } from '../sync/wire/protocol';
import {
  advanceContiguousSettledWatermark,
  type ClientRuntimeState,
  emitError,
  getForwardStepsSince,
  isCompositionHolding,
  notifyDecorations,
  notifySnapshot,
  pendingBytesTotal,
  pendingCountTotal,
  type PendingEntry,
  recordRejectedTx,
  rejectPrefixWaitersAtOrAfter,
  safePost,
  settlePrefixWaiters,
  suppressCapture,
} from './client-state';
import {
  convergeEditorToDocument,
  mapBookmarkForward,
  rebaseOptionsFor,
  remapChangeElementIds,
  remapDocumentElementIds,
  remapSelectionBookmarkIds,
  remintRepairIds,
  setSelectionOnOwner,
} from './converge';
import { WORKER_PROTOCOL_CHANNEL, WORKER_PROTOCOL_VERSION } from './protocol';
import {
  RemoteEditorError,
  type RemoteSelectionPayload,
  type RemoteSubmitResult,
  type WorkerHostFrame,
} from './types';

/** @internal */
export const sendSelectionMirror = (state: ClientRuntimeState<any, any>) => {
  if (
    state.closed ||
    state.status !== 'ready' ||
    !state.mirrorSelection ||
    state.inFlight !== null ||
    state.queuedTail.length > 0 ||
    isCompositionHolding(state)
  ) {
    return;
  }

  state.deferredSelectionPending = false;
  const sel = state.ownerEditor
    ? state.ownerEditor.read.selection.value()
    : state.currentSelection;
  const bookmark =
    sel && state.ownerEditor
      ? createSelectionBookmark(state.ownerEditor, sel)
      : null;

  state.currentSelection = sel ? cloneValue(sel) : null;
  safePost(state, {
    bookmark,
    channel: WORKER_PROTOCOL_CHANNEL,
    revision: state.confirmedRevision,
    selection: state.currentSelection,
    type: 'selection',
    version: WORKER_PROTOCOL_VERSION,
  });
};

/** @internal */
export const promoteNextQueued = (state: ClientRuntimeState<any, any>) => {
  if (
    state.closed ||
    state.status !== 'ready' ||
    state.inFlight !== null ||
    state.resyncInFlight ||
    isCompositionHolding(state)
  ) {
    if (
      !state.closed &&
      state.status === 'ready' &&
      state.inFlight === null &&
      state.queuedTail.length === 0 &&
      state.deferredSelectionPending &&
      !isCompositionHolding(state)
    ) {
      sendSelectionMirror(state);
    }

    return;
  }

  if (state.queuedTail.length === 0) {
    if (state.deferredSelectionPending) {
      sendSelectionMirror(state);
    }

    return;
  }

  const next = state.queuedTail.shift();

  if (!next) return;

  // Remint any canonicalizer repair.* IDs before leaving the client and
  // propagate the exact same ID map through ownerEditor, queuedTail, and
  // bookmarks so host and mirror element IDs never diverge.
  const { change: reminted, idMap } = remintRepairIds(
    next.change,
    state.repairMint.next
  );

  if (idMap.size > 0) {
    next.change = reminted;
    next.changeJson = reminted.toJSON();
    next.after = reminted.apply(next.baseBefore);
    if (next.selectionAfter?.bookmark) {
      next.selectionAfter = {
        bookmark: remapSelectionBookmarkIds(
          next.selectionAfter.bookmark,
          idMap
        ),
        selection: next.selectionAfter.selection,
      };
    }
    for (const tailEntry of state.queuedTail) {
      tailEntry.baseBefore = remapDocumentElementIds(
        tailEntry.baseBefore,
        idMap
      );
      tailEntry.change = remapChangeElementIds(tailEntry.change, idMap);
      tailEntry.changeJson = tailEntry.change.toJSON();
      tailEntry.after = remapDocumentElementIds(tailEntry.after, idMap);
      tailEntry.bytes = JSON.stringify(tailEntry.changeJson).length * 2;
      if (tailEntry.selectionAfter?.bookmark) {
        tailEntry.selectionAfter = {
          bookmark: remapSelectionBookmarkIds(
            tailEntry.selectionAfter.bookmark,
            idMap
          ),
          selection: tailEntry.selectionAfter.selection,
        };
      }
    }
    if (state.ownerEditor) {
      const remappedMirror = remapDocumentElementIds(
        documentOf(state.ownerEditor.read.value()),
        idMap
      );

      convergeEditorToDocument(state.ownerEditor, remappedMirror, (fn) =>
        suppressCapture(state, fn)
      );
    }
  }

  state.inFlight = next;

  safePost(state, {
    ...(next.author === undefined ? {} : { author: next.author }),
    baseRevision: state.ownerEditor
      ? state.confirmedRevision
      : next.baseRevision,
    change: next.changeJson,
    channel: WORKER_PROTOCOL_CHANNEL,
    ...(next.origin === undefined ? {} : { origin: next.origin }),
    ...(next.selectionAfter === undefined
      ? {}
      : { selectionAfter: next.selectionAfter }),
    txSeq: next.txSeq,
    type: 'submit',
    version: WORKER_PROTOCOL_VERSION,
  });
  notifySnapshot(state);
};

/** @internal */
export const requestResync = (
  state: ClientRuntimeState<any, any>,
  reason: string,
  forceNew = false
): Promise<void> => {
  if (state.closed) {
    return Promise.reject(
      new RemoteEditorError('closed', 'RemoteEditorClient is closed.')
    );
  }

  return new Promise<void>((resolve, reject) => {
    state.resyncWaiters.add({ reject, resolve });
    if (forceNew || !state.resyncInFlight) {
      state.nextResyncId += 1;
      state.activeResyncId = state.nextResyncId;
      state.resyncInFlight = true;
      safePost(state, {
        channel: WORKER_PROTOCOL_CHANNEL,
        reason,
        resyncId: state.activeResyncId,
        type: 'resync',
        version: WORKER_PROTOCOL_VERSION,
      });
    }
  });
};

/** @internal */
export const applyHostSelectionPayload = (
  state: ClientRuntimeState<any, any>,
  payload: RemoteSelectionPayload,
  fromRevision: number
) => {
  if (!state.applyHostSelection) return;
  if (!state.ownerEditor) {
    state.currentSelection = payload.selection
      ? cloneValue(payload.selection)
      : null;
    notifySnapshot(state);

    return;
  }

  let resolved: EditorSelection | null = null;

  if (payload.selection === null) {
    resolved = null;
  } else {
    const steps = getForwardStepsSince(state, fromRevision);

    if (steps && steps.length === 0) {
      resolved = payload.selection;
    } else if (steps && payload.bookmark) {
      const mapped = mapBookmarkForward(payload.bookmark, steps);

      if (mapped) {
        resolved = resolveSelectionBookmark(state.ownerEditor, mapped);
      }
    } else {
      resolved = payload.selection;
    }
  }

  state.currentSelection = resolved ? cloneValue(resolved) : null;
  const { ownerEditor } = state;

  suppressCapture(state, () => {
    try {
      setSelectionOnOwner(ownerEditor, resolved, REMOTE_UPDATE);
    } catch {
      // Ignore selection that cannot resolve on current mirror state.
    }
  });
  notifySnapshot(state);
};

/** @internal */
export const enqueueLocalChange = (
  state: ClientRuntimeState<any, any>,
  change: DocumentChange,
  before: JsonEditorValue,
  after: JsonEditorValue,
  meta: Readonly<{
    author?: string;
    origin?: string;
    rejectPromise?: (error: RemoteEditorError) => void;
    resolvePromise?: (result: RemoteSubmitResult) => void;
    selectionAfter?: RemoteSelectionPayload | null;
    skipPromote?: boolean;
  }>
): number => {
  const changeJson = change.toJSON();
  const bytes = JSON.stringify(changeJson).length * 2;

  if (
    pendingCountTotal(state) >= state.maxPendingChanges ||
    pendingBytesTotal(state) + bytes > state.maxPendingBytes
  ) {
    const err = new RemoteEditorError(
      'limit-exceeded',
      'Optimistic local-echo queue exceeded configured limits.'
    );

    meta.rejectPromise?.(err);
    emitError(state, err);
    void requestResync(state, 'pending-limit-exceeded').catch(() => {});

    return -1;
  }

  // Coalesce consecutive unsent local typing entries in queuedTail ONLY when
  // neither has an explicit submit() caller waiting on its individual txSeq
  // and author/origin match. Never compact across the inFlight/queuedTail boundary.
  const tailLast = state.queuedTail.at(-1);

  if (
    state.ownerEditor &&
    tailLast &&
    !tailLast.resolvePromise &&
    !meta.resolvePromise &&
    tailLast.author === meta.author &&
    tailLast.origin === meta.origin &&
    tailLast.bytes + bytes <= state.maxPendingBytes
  ) {
    try {
      const composed = tailLast.change.compose(change, tailLast.baseBefore);
      const composedJson = composed.toJSON();

      if (sameDocument(composed.apply(tailLast.baseBefore), after)) {
        tailLast.change = composed;
        tailLast.changeJson = composedJson;
        tailLast.after = after;
        tailLast.bytes = JSON.stringify(composedJson).length * 2;
        tailLast.selectionAfter = meta.selectionAfter;
        notifySnapshot(state);
        if (state.decorationOwners.size > 0) {
          notifyDecorations(state);
        }

        return tailLast.txSeq;
      }
    } catch {
      // Fall through to append a distinct segment when compose cannot compact.
    }
  }

  const txSeq = state.nextTxSeq;

  state.nextTxSeq += 1;
  state.queuedTail.push({
    after,
    author: meta.author,
    baseBefore: before,
    baseRevision: state.confirmedRevision,
    bytes,
    change,
    changeJson,
    origin: meta.origin,
    rejectPromise: meta.rejectPromise,
    resolvePromise: meta.resolvePromise,
    selectionAfter: meta.selectionAfter,
    txSeq,
  });
  notifySnapshot(state);
  if (state.decorationOwners.size > 0) {
    notifyDecorations(state);
  }
  if (!meta.skipPromote) {
    promoteNextQueued(state);
  }

  return txSeq;
};

/**
 * Rebase surviving `queuedTail` entries from `oldTailBase` onto `newTailBase`
 * after a `rewritten: true` ack, `reject`, or `snapshot`, dropping conflicting
 * tail items cleanly and returning the final target document.
 *
 * @internal
 */
export const rebuildQueuedTailOnto = (
  state: ClientRuntimeState<any, any>,
  oldTailBase: JsonEditorValue,
  newTailBase: JsonEditorValue,
  rev: number
): JsonEditorValue => {
  const { ownerEditor } = state;

  if (!ownerEditor || state.queuedTail.length === 0) return newTailBase;

  const correction = documentChangeBetween(oldTailBase, newTailBase, {
    isSetValued: setValuedIn(ownerEditor),
  });

  if (correction.empty) {
    const surviving: PendingEntry[] = [];
    let cur = newTailBase;

    for (const entry of state.queuedTail) {
      try {
        const nextAfter = entry.change.apply(cur);

        entry.baseBefore = cur;
        entry.baseRevision = rev;
        entry.after = nextAfter;
        surviving.push(entry);
        cur = nextAfter;
      } catch {
        const applyErr = new RemoteEditorError(
          'conflict',
          'Rebased optimistic edit could not apply cleanly.'
        );

        recordRejectedTx(state, entry.txSeq, applyErr);
        entry.resolvePromise?.({
          code: 'conflict',
          message: applyErr.message,
          ok: false,
          revision: rev,
          txSeq: entry.txSeq,
        });
        rejectPrefixWaitersAtOrAfter(state, entry.txSeq, applyErr);
      }
    }

    if (surviving.length !== state.queuedTail.length) {
      state.queuedTail.length = 0;
      state.queuedTail.push(...surviving);
      advanceContiguousSettledWatermark(state);
    }

    return cur;
  }

  const rebaseOpts = rebaseOptionsFor(ownerEditor);
  const surviving: PendingEntry[] = [];
  let curCorrection = correction;
  let curOldBase = oldTailBase;
  let curNewBase = newTailBase;

  for (const entry of state.queuedTail) {
    const prevAfter = entry.after;
    const rebased = rebaseDocumentChange(
      curCorrection,
      entry.change,
      curOldBase,
      rebaseOpts
    );

    if (rebased.kind !== 'pair') {
      const conflictErr = new RemoteEditorError(
        'conflict',
        `Dependent optimistic edit conflicted (${rebased.kind}).`
      );

      recordRejectedTx(state, entry.txSeq, conflictErr);
      try {
        state.options.onConflict?.({
          reason: `tail-rebase-${rebased.kind}`,
          revision: rev,
          txSeq: entry.txSeq,
        });
      } catch {
        // Ignore conflict listener errors.
      }
      entry.resolvePromise?.({
        code: 'conflict',
        message: conflictErr.message,
        ok: false,
        revision: rev,
        txSeq: entry.txSeq,
      });
      rejectPrefixWaitersAtOrAfter(state, entry.txSeq, conflictErr);
      // Any remaining entries after a dropped segment depend on an altered base;
      // update correction against the dropped entry's original after state.
      curOldBase = prevAfter;
      curCorrection = documentChangeBetween(curOldBase, curNewBase, {
        isSetValued: setValuedIn(ownerEditor),
      });
      continue;
    }

    const nextChange = rebased.b;

    if (nextChange.empty) {
      entry.resolvePromise?.({
        ok: true,
        revision: rev,
        rewritten: true,
        txSeq: entry.txSeq,
      });
      curOldBase = prevAfter;
      curCorrection = rebased.a;
      continue;
    }

    try {
      const nextAfter = nextChange.apply(curNewBase);

      entry.baseBefore = curNewBase;
      entry.baseRevision = rev;
      entry.change = nextChange;
      entry.changeJson = nextChange.toJSON();
      entry.after = nextAfter;
      entry.bytes = JSON.stringify(entry.changeJson).length * 2;
      surviving.push(entry);

      curOldBase = prevAfter;
      curNewBase = nextAfter;
      curCorrection = rebased.a;
    } catch {
      const applyErr = new RemoteEditorError(
        'conflict',
        'Rebased optimistic edit could not apply cleanly.'
      );

      recordRejectedTx(state, entry.txSeq, applyErr);
      entry.resolvePromise?.({
        code: 'conflict',
        message: applyErr.message,
        ok: false,
        revision: rev,
        txSeq: entry.txSeq,
      });
      rejectPrefixWaitersAtOrAfter(state, entry.txSeq, applyErr);
      curOldBase = prevAfter;
      curCorrection = documentChangeBetween(curOldBase, curNewBase, {
        isSetValued: setValuedIn(ownerEditor),
      });
    }
  }

  state.queuedTail.length = 0;
  state.queuedTail.push(...surviving);
  advanceContiguousSettledWatermark(state);

  return curNewBase;
};

/**
 * Compute `(H', rebasedInFlight, rebasedTail)` for an incoming host `delta`
 * without mutating live client state (used both for `#26` rebased-write IME
 * intersection classification and clean zero-flicker `H'` application).
 *
 * @internal
 */
export const planDeltaRebase = (
  state: ClientRuntimeState<any, any>,
  hostChange: DocumentChange,
  nextConfirmedDoc: JsonEditorValue
):
  | Readonly<{
      hPrime: DocumentChange;
      ok: true;
      rebasedInFlight: Readonly<{
        after: JsonEditorValue;
        baseBefore: JsonEditorValue;
        change: DocumentChange;
      }> | null;
      rebasedTail: ReadonlyArray<
        Readonly<{
          after: JsonEditorValue;
          baseBefore: JsonEditorValue;
          change: DocumentChange;
        }>
      >;
    }>
  | Readonly<{ ok: false; reason: string }> => {
  if (!state.ownerEditor || !state.confirmedDoc) {
    return {
      hPrime: hostChange,
      ok: true,
      rebasedInFlight: null,
      rebasedTail: [],
    };
  }

  const rebaseOpts = rebaseOptionsFor(state.ownerEditor);
  let curH = hostChange;
  let curBase = state.confirmedDoc;
  let curConfirmed = nextConfirmedDoc;

  let rebasedInFlight: Readonly<{
    after: JsonEditorValue;
    baseBefore: JsonEditorValue;
    change: DocumentChange;
  }> | null = null;

  if (state.inFlight) {
    if (state.inFlight.rolledBack || state.inFlight.change.empty) {
      rebasedInFlight = {
        after: curConfirmed,
        baseBefore: curConfirmed,
        change: DocumentChange.empty,
      };
    } else {
      const res = rebaseDocumentChange(
        curH,
        state.inFlight.change,
        curBase,
        rebaseOpts
      );

      if (res.kind !== 'pair') {
        return { ok: false, reason: `inflight-rebase-${res.kind}` };
      }

      let nextAfter: JsonEditorValue;

      try {
        nextAfter = res.b.apply(curConfirmed);
      } catch {
        return { ok: false, reason: 'inflight-apply-failed' };
      }

      rebasedInFlight = {
        after: nextAfter,
        baseBefore: curConfirmed,
        change: res.b,
      };
      curH = res.a;
      curBase = state.inFlight.after;
      curConfirmed = nextAfter;
    }
  }

  const rebasedTail: Array<
    Readonly<{
      after: JsonEditorValue;
      baseBefore: JsonEditorValue;
      change: DocumentChange;
    }>
  > = [];

  for (const entry of state.queuedTail) {
    const res = rebaseDocumentChange(curH, entry.change, curBase, rebaseOpts);

    if (res.kind !== 'pair') {
      return { ok: false, reason: `tail-rebase-${res.kind}` };
    }

    let nextAfter: JsonEditorValue;

    try {
      nextAfter = res.b.apply(curConfirmed);
    } catch {
      return { ok: false, reason: 'tail-apply-failed' };
    }

    rebasedTail.push({
      after: nextAfter,
      baseBefore: curConfirmed,
      change: res.b,
    });
    curH = res.a;
    curBase = entry.after;
    curConfirmed = nextAfter;
  }

  return {
    hPrime: curH,
    ok: true,
    rebasedInFlight,
    rebasedTail,
  };
};

const settleHeldFrameBookkeeping = (
  state: ClientRuntimeState<any, any>,
  frame: WorkerHostFrame
) => {
  if (frame.type === 'ack' && state.inFlight?.txSeq === frame.txSeq) {
    const settled = state.inFlight;

    state.inFlight = null;
    advanceContiguousSettledWatermark(state, frame.txSeq);
    settled.resolvePromise?.({
      ok: true,
      revision: frame.revision,
      rewritten: frame.rewritten,
      txSeq: frame.txSeq,
    });
    settlePrefixWaiters(state);
  } else if (frame.type === 'reject' && state.inFlight?.txSeq === frame.txSeq) {
    const settled = state.inFlight;
    const err = new RemoteEditorError(frame.code, frame.message);

    state.inFlight = null;
    recordRejectedTx(state, frame.txSeq, err);
    advanceContiguousSettledWatermark(state, frame.txSeq);
    try {
      state.options.onReject?.({
        code: frame.code,
        message: frame.message,
        revision: frame.revision,
        txSeq: frame.txSeq,
      });
    } catch {
      // Ignore observer errors.
    }
    settled.resolvePromise?.({
      code: frame.code,
      message: frame.message,
      ok: false,
      revision: frame.revision,
      txSeq: frame.txSeq,
    });
    rejectPrefixWaitersAtOrAfter(state, frame.txSeq, err);
  }
};

/** @internal */
export const holdCompositionFrame = (
  state: ClientRuntimeState<any, any>,
  frame: WorkerHostFrame,
  bytes: number
) => {
  if (
    state.heldOverflow ||
    state.heldCompositionFrames.length >= state.maxHeldCompositionEvents ||
    state.heldCompositionBytes + bytes > state.maxHeldCompositionBytes
  ) {
    // Transitioning to overflow: preserve ack/reject bookkeeping for every
    // previously held frame before discarding them, then settle the incoming frame.
    if (!state.heldOverflow) {
      for (const item of state.heldCompositionFrames) {
        settleHeldFrameBookkeeping(state, item.frame);
      }
      state.heldCompositionFrames.length = 0;
      state.heldCompositionBytes = 0;
      state.heldOverflow = true;
    }
    settleHeldFrameBookkeeping(state, frame);
    notifySnapshot(state);

    return;
  }

  state.heldCompositionFrames.push({ bytes, frame });
  state.heldCompositionBytes += bytes;
  notifySnapshot(state);
};

/** @internal */
export const resetForHostReconnect = (state: ClientRuntimeState<any, any>) => {
  const reconnectErr = new RemoteEditorError(
    'conflict',
    'Remote editor host reconnected; pending operations were cancelled.'
  );

  if (state.inFlight) {
    const dropped = state.inFlight;

    state.inFlight = null;
    recordRejectedTx(state, dropped.txSeq, reconnectErr);
    dropped.resolvePromise?.({
      code: 'conflict',
      message: reconnectErr.message,
      ok: false,
      revision: state.confirmedRevision,
      txSeq: dropped.txSeq,
    });
    rejectPrefixWaitersAtOrAfter(state, dropped.txSeq, reconnectErr);
  }

  for (const entry of state.queuedTail.splice(0)) {
    recordRejectedTx(state, entry.txSeq, reconnectErr);
    entry.resolvePromise?.({
      code: 'conflict',
      message: reconnectErr.message,
      ok: false,
      revision: state.confirmedRevision,
      txSeq: entry.txSeq,
    });
    rejectPrefixWaitersAtOrAfter(state, entry.txSeq, reconnectErr);
  }

  advanceContiguousSettledWatermark(state);
  state.preWelcomeJournal.length = 0;
  state.heldCompositionFrames.length = 0;
  state.heldCompositionBytes = 0;
  state.heldOverflow = false;
  state.resyncInFlight = false;
  state.activeResyncId = 0;

  for (const waiter of [...state.revisionWaiters]) {
    state.revisionWaiters.delete(waiter);
    waiter.reject(reconnectErr);
  }
  for (const waiter of [...state.resyncWaiters]) {
    state.resyncWaiters.delete(waiter);
    waiter.reject(reconnectErr);
  }
  for (const [id, rpc] of [...state.pendingRpcs]) {
    state.pendingRpcs.delete(id);
    rpc.cancelTimer?.();
    rpc.cleanupAbort?.();
    rpc.reject(reconnectErr);
  }

  if (state.cancelHelloTimer) {
    state.cancelHelloTimer();
    state.cancelHelloTimer = null;
  }
  state.status = 'connecting';
  state.helloRetryCount = 0;
  state.sendHello();
  state.scheduleHelloRetry();
  notifySnapshot(state);
};
