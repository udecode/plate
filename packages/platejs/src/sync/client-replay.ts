import {
  applyStepsToValue,
  cloneValue,
  type Commit,
  type DocumentValue,
  invertSteps,
  pathEquals,
  sameValue,
  type Step,
} from '../core';
import { cloneDocument } from '../core/clone';
import { runWithTrustedRemote } from '../core/trusted-remote';
import {
  applyTrustedRemoteSteps,
  hydrateSnapshotValue,
  movePendingEnvelopesToKept,
  persistLocalState,
  pushKeptEntry,
  updateSyncStatus,
} from './client-awareness';
import {
  assertValidRevision,
  type BufferedServerEnvelope,
  envelopeKey,
  normalizeCommittedLogEntry,
  stripNoOpSteps,
  syncDualBucketView,
  type SyncRuntimeContext,
} from './client-types';
import { clipKeptPreview, extractStepsText } from './kept-preview.internal';
import {
  diffDocumentsToSteps,
  EgWalkerBranchSession,
  type EgWalkerMergeOptions,
  type EgWalkerMergeResult,
  type SerializedEgWalkerDag,
} from './local/eg-walker';
import { transformStepLists } from './ot';
import {
  type E2EECipher,
  isEncryptedEnvelope,
  packWireV4,
  unpackWireV4,
  type WireEnvelopeV4,
} from './wire';

function trimLog(ctx: SyncRuntimeContext): void {
  const { state } = ctx;
  while (state.committedLog.length > ctx.maxLogSize) {
    const evicted = state.committedLog.shift();
    if (evicted) {
      const k = envelopeKey(evicted.actorId, evicted.clientSeq);
      ctx.undoneKeys.delete(k);
      ctx.selectiveUndoKeys.delete(k);
    }
  }
  if (state.seenKeys.size > ctx.maxLogSize * 2) {
    const keep = new Set<string>();
    for (const env of state.committedLog) {
      keep.add(envelopeKey(env.actorId, env.clientSeq));
    }
    for (const env of state.pendingOutbound) {
      keep.add(envelopeKey(env.actorId, env.clientSeq));
    }
    state.seenKeys.clear();
    for (const k of keep) state.seenKeys.add(k);
  }
}

function updateCommittedLogPayloads(
  ctx: SyncRuntimeContext,
  updated: readonly WireEnvelopeV4[]
): number {
  const { state } = ctx;
  if (updated.length === 0) return state.committedLog.length;
  const byKey = new Map<string, WireEnvelopeV4>();
  for (const item of updated) {
    byKey.set(envelopeKey(item.actorId, item.clientSeq), item);
  }
  let firstIdx = state.committedLog.length;
  for (let i = 0; i < state.committedLog.length; i += 1) {
    const entry = state.committedLog[i];
    const next = byKey.get(envelopeKey(entry.actorId, entry.clientSeq));
    if (!next) continue;
    if (firstIdx === state.committedLog.length) firstIdx = i;
    if (isEncryptedEnvelope(entry) && isEncryptedEnvelope(next)) {
      state.committedLog[i] = {
        ...entry,
        baseRevision: next.baseRevision,
        encryptedPayload: next.encryptedPayload,
        steps: [],
      };
    } else if (!isEncryptedEnvelope(entry) && !isEncryptedEnvelope(next)) {
      state.committedLog[i] = {
        ...entry,
        baseRevision: next.baseRevision,
        steps: cloneValue(next.steps),
      };
    }
  }
  return firstIdx;
}

export function recordCommittedLogEntry(
  ctx: SyncRuntimeContext,
  entry: WireEnvelopeV4,
  insertAt?: number
): void {
  const stored = normalizeCommittedLogEntry(entry);
  if (
    insertAt !== undefined &&
    insertAt >= 0 &&
    insertAt < ctx.state.committedLog.length
  ) {
    ctx.state.committedLog.splice(insertAt, 0, stored);
  } else {
    ctx.state.committedLog.push(stored);
  }
  trimLog(ctx);
}

function bufferEnvelope(
  ctx: SyncRuntimeContext,
  rev: number,
  entry: BufferedServerEnvelope
): void {
  const { state } = ctx;
  const existing = state.bufferedEnvelopes.get(rev);
  if (existing) {
    if (
      existing.envelope.actorId !== entry.envelope.actorId ||
      existing.envelope.clientSeq !== entry.envelope.clientSeq
    ) {
      throw new Error(`Conflicting envelope buffered at revision ${rev}`);
    }
    const prevEnv = existing.envelope;
    const nextEnv = entry.envelope;
    const useNextPayload = isEncryptedEnvelope(nextEnv)
      ? !isEncryptedEnvelope(prevEnv) ||
        nextEnv.baseRevision >= prevEnv.baseRevision
      : Array.isArray(nextEnv.steps) &&
        nextEnv.steps.length > 0 &&
        (prevEnv.steps.length === 0 ||
          nextEnv.baseRevision >= prevEnv.baseRevision);
    const mergedEnvelope: WireEnvelopeV4 = {
      ...prevEnv,
      ...(useNextPayload
        ? isEncryptedEnvelope(nextEnv)
          ? {
              baseRevision: nextEnv.baseRevision,
              encryptedPayload: nextEnv.encryptedPayload,
              steps: [],
            }
          : {
              baseRevision: nextEnv.baseRevision,
              steps: cloneValue(nextEnv.steps),
            }
        : {}),
      ...(nextEnv.entryMeta !== undefined
        ? { entryMeta: cloneValue(nextEnv.entryMeta) }
        : {}),
      ...(nextEnv.revision !== undefined ? { revision: nextEnv.revision } : {}),
    };
    state.bufferedEnvelopes.set(rev, {
      decodedSteps: useNextPayload
        ? (entry.decodedSteps ?? existing.decodedSteps)
        : existing.decodedSteps,
      envelope: mergedEnvelope,
      kind: mergedEnvelope.actorId === state.actorId ? 'ack' : existing.kind,
    });
    return;
  }
  if (state.bufferedEnvelopes.size >= ctx.maxBuffered) {
    throw new Error(
      `Sync envelope buffer exceeded limit (${ctx.maxBuffered}); resync required`
    );
  }
  state.bufferedEnvelopes.set(rev, entry);
}

function processAckNow(
  ctx: SyncRuntimeContext,
  envelope: WireEnvelopeV4
): void {
  const { options, state } = ctx;
  if (!ctx.isLocalActorId(envelope.actorId)) {
    throw new Error(
      `Cannot acknowledge envelope from foreign actor "${envelope.actorId}"`
    );
  }
  const key = envelopeKey(envelope.actorId, envelope.clientSeq);
  const idx = state.pendingOutbound.findIndex(
    (e) => e.actorId === envelope.actorId && e.clientSeq === envelope.clientSeq
  );
  if (idx === -1 && !state.seenKeys.has(key)) {
    throw new Error(`Ack for unknown local envelope "${key}"`);
  }
  const currentPending = idx !== -1 ? state.pendingOutbound[idx] : undefined;

  const nextRevision =
    typeof envelope.revision === 'number' && envelope.revision > state.revision
      ? envelope.revision
      : state.revision;

  // Detect server-side or client-configured symmetric corrections on the
  // acknowledged envelope (Wordgard collab.ts ack reconciliation) and
  // rebase remaining pending outbound frames across the correction delta.
  let ackCorrectionDelta: Step[] = [];
  if (
    currentPending !== undefined &&
    !isEncryptedEnvelope(currentPending) &&
    !isEncryptedEnvelope(envelope)
  ) {
    const targetSteps: readonly Step[] | null =
      Array.isArray(envelope.steps) && envelope.steps.length > 0
        ? envelope.steps
        : options.correct && currentPending.steps.length > 0
          ? options.correct(currentPending.steps, envelope)
          : null;
    if (targetSteps !== null && !sameValue(currentPending.steps, targetSteps)) {
      const pendingLen = currentPending.steps.length;
      if (
        targetSteps.length > pendingLen &&
        sameValue(targetSteps.slice(0, pendingLen), currentPending.steps)
      ) {
        ackCorrectionDelta = cloneValue(targetSteps.slice(pendingLen));
      } else if (options.correct) {
        const expectedCorrected = options.correct(
          currentPending.steps,
          envelope
        );
        if (sameValue(expectedCorrected, targetSteps)) {
          ackCorrectionDelta = [
            ...invertSteps(currentPending.steps),
            ...cloneValue([...targetSteps]),
          ];
        }
      }
    }
  }

  // Re-pack remaining pending envelopes atomically BEFORE mutating state so
  // encrypted pending envelopes always carry AAD matching their updated baseRevision.
  const nextPending: WireEnvelopeV4[] = [];
  let curCorrectionSteps: Step[] = ackCorrectionDelta.slice();
  for (let i = 0; i < state.pendingOutbound.length; i += 1) {
    if (i === idx) continue;
    const pending = state.pendingOutbound[i];
    const nextBase =
      nextRevision > state.revision && pending.clientSeq > envelope.clientSeq
        ? Math.max(pending.baseRevision, nextRevision)
        : pending.baseRevision;
    if (curCorrectionSteps.length > 0) {
      const pendingSteps = isEncryptedEnvelope(pending)
        ? unpackWireV4(pending, options.cipher)
        : pending.steps;
      const { aPrime, bPrime } = transformStepLists(
        pendingSteps,
        curCorrectionSteps,
        'pending'
      );
      curCorrectionSteps = bPrime;
      nextPending.push(
        packWireV4({
          actorId: pending.actorId,
          baseRevision: nextBase,
          cipher: isEncryptedEnvelope(pending) ? options.cipher : undefined,
          clientSeq: pending.clientSeq,
          steps: aPrime,
          timestamp: pending.timestamp,
        })
      );
      continue;
    }
    if (nextBase !== pending.baseRevision) {
      if (isEncryptedEnvelope(pending)) {
        const pendingSteps = unpackWireV4(pending, options.cipher);
        nextPending.push(
          packWireV4({
            actorId: pending.actorId,
            baseRevision: nextBase,
            cipher: options.cipher,
            clientSeq: pending.clientSeq,
            steps: pendingSteps,
            timestamp: pending.timestamp,
          })
        );
      } else {
        nextPending.push({ ...pending, baseRevision: nextBase });
      }
      continue;
    }
    nextPending.push(pending);
  }

  const effectiveAckCorrections = stripNoOpSteps(curCorrectionSteps);

  const applyAckState = () => {
    state.seenKeys.add(key);
    state.pendingOutbound.length = 0;
    state.pendingOutbound.push(...nextPending);
    if (ctx.lockedNextKey === key) ctx.lockedNextKey = null;
    syncDualBucketView(ctx);
    state.revision = nextRevision;

    if (envelope.revision !== undefined) {
      for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
        const item = state.committedLog[i];
        if (
          item.actorId === 'redacted' &&
          item.clientSeq === 0 &&
          item.revision === envelope.revision &&
          item.steps.length === 0
        ) {
          state.committedLog.splice(i, 1);
        }
      }
    }

    const existingIdx = state.committedLog.findIndex(
      (e) =>
        e.actorId === envelope.actorId && e.clientSeq === envelope.clientSeq
    );
    if (existingIdx !== -1) {
      const prev = state.committedLog[existingIdx];
      const minBaseRevision = Math.max(
        prev.baseRevision,
        currentPending?.baseRevision ?? -1
      );
      const incomingFresh = envelope.baseRevision >= minBaseRevision;
      const pendingFresh =
        currentPending !== undefined &&
        currentPending.baseRevision >= prev.baseRevision;
      let payloadPatch: Partial<WireEnvelopeV4> = {};
      if (isEncryptedEnvelope(prev)) {
        if (isEncryptedEnvelope(envelope) && incomingFresh) {
          payloadPatch = {
            baseRevision: envelope.baseRevision,
            encryptedPayload: envelope.encryptedPayload,
            steps: [],
          };
        } else if (pendingFresh && isEncryptedEnvelope(currentPending)) {
          payloadPatch = {
            baseRevision: currentPending.baseRevision,
            encryptedPayload: currentPending.encryptedPayload,
            steps: [],
          };
        }
      } else if (
        !isEncryptedEnvelope(envelope) &&
        Array.isArray(envelope.steps) &&
        envelope.steps.length > 0 &&
        incomingFresh
      ) {
        payloadPatch = {
          baseRevision: envelope.baseRevision,
          steps: cloneValue(envelope.steps),
        };
      } else if (
        pendingFresh &&
        !isEncryptedEnvelope(currentPending) &&
        currentPending.steps.length > 0
      ) {
        payloadPatch = {
          baseRevision: currentPending.baseRevision,
          steps: cloneValue(currentPending.steps),
        };
      }

      state.committedLog[existingIdx] = {
        ...prev,
        ...payloadPatch,
        ...(envelope.entryMeta !== undefined
          ? { entryMeta: cloneValue(envelope.entryMeta) }
          : {}),
        ...(envelope.revision !== undefined
          ? { revision: envelope.revision }
          : {}),
      };
    } else if (!ctx.selectiveUndoKeys.has(key) && !ctx.undoneKeys.has(key)) {
      recordCommittedLogEntry(ctx, envelope);
    }
  };

  if (effectiveAckCorrections.length > 0) {
    applyTrustedRemoteSteps(ctx, effectiveAckCorrections, applyAckState);
  } else {
    applyAckState();
  }
}

function processRemoteNow(
  ctx: SyncRuntimeContext,
  envelope: WireEnvelopeV4,
  cipher?: E2EECipher,
  preDecodedSteps?: readonly Step[]
): Commit | null {
  const { options, state } = ctx;
  const key = envelopeKey(envelope.actorId, envelope.clientSeq);

  if (ctx.isLocalActorId(envelope.actorId)) {
    const pendingIdx = state.pendingOutbound.findIndex(
      (e) =>
        e.actorId === envelope.actorId && e.clientSeq === envelope.clientSeq
    );
    if (pendingIdx !== -1 || state.seenKeys.has(key)) {
      processAckNow(ctx, envelope);
      return null;
    }
  }

  if (state.seenKeys.has(key)) {
    if (
      typeof envelope.revision === 'number' &&
      envelope.revision > state.revision
    ) {
      state.revision = envelope.revision;
    }
    return null;
  }

  // Reject stale envelopes whose revision has already passed without being seen
  if (
    typeof envelope.revision === 'number' &&
    envelope.revision <= state.revision
  ) {
    return null;
  }

  const remoteCipher = cipher ?? options.cipher;
  const remoteSteps = preDecodedSteps ?? unpackWireV4(envelope, remoteCipher);

  let curRemoteSteps: Step[] = remoteSteps.slice();
  const rebasedPending: WireEnvelopeV4[] = [];
  const conflicts: WireEnvelopeV4[] = [];
  const staleDecisions = new Set<string>();
  for (const pending of state.pendingOutbound) {
    // Always decrypt/re-encrypt local pendingOutbound with options.cipher, never remote cipher override.
    const pendingSteps = isEncryptedEnvelope(pending)
      ? unpackWireV4(pending, options.cipher)
      : pending.steps;
    // A verdict only covers the content the reviewer saw. Roll it back
    // before replaying a peer's edit inside that content.
    if (
      pendingSteps.some(
        (step) =>
          step.kind === 'recordOp' && step.collection === 'authored-verdicts'
      ) &&
      curRemoteSteps.some(
        (edit) =>
          edit.kind === 'spliceText' &&
          pendingSteps.some((step) => {
            if (step.kind !== 'setProps' && step.kind !== 'spliceChildren') {
              return false;
            }
            if (
              step.root !== edit.root ||
              !step.path.every((part, i) => edit.path[i] === part)
            ) {
              return false;
            }
            if (step.kind === 'setProps') {
              return Array.isArray(step.prev.authored);
            }
            const index = edit.path[step.path.length] - step.index;
            return index >= 0 && index < step.removed.length;
          })
      )
    ) {
      staleDecisions.add(envelopeKey(pending.actorId, pending.clientSeq));
      conflicts.push({ ...pending, steps: pendingSteps });
      curRemoteSteps = invertSteps(pendingSteps).concat(curRemoteSteps);
      continue;
    }
    const { aPrime, bPrime } = transformStepLists(
      pendingSteps,
      curRemoteSteps,
      'pending'
    );
    if (
      !aPrime.length &&
      pendingSteps.some(
        (s) => s.kind === 'recordOp' && s.collection === 'authored-verdicts'
      )
    ) {
      const edits = pendingSteps.filter(
        (s) =>
          s.kind === 'spliceText' &&
          s.insert.length &&
          bPrime.some(
            (undo) =>
              undo.kind === 'spliceText' &&
              undo.root === s.root &&
              undo.offset === s.offset &&
              pathEquals(undo.path, s.path) &&
              undo.removed === s.insert
          )
      );
      if (edits.length) conflicts.push({ ...pending, steps: edits });
    }
    if (
      !aPrime.length &&
      pendingSteps.some(
        (edit) =>
          edit.kind === 'setProps' &&
          curRemoteSteps.some(
            (step) =>
              step.kind === 'spliceChildren' &&
              step.root === edit.root &&
              step.path.length < edit.path.length &&
              step.path.every((part, index) => part === edit.path[index]) &&
              edit.path[step.path.length] >= step.index &&
              edit.path[step.path.length] < step.index + step.removed.length
          )
      )
    ) {
      conflicts.push({ ...pending, steps: pendingSteps });
    }
    curRemoteSteps = bPrime;
    const nextBase =
      typeof envelope.revision === 'number'
        ? Math.max(pending.baseRevision, envelope.revision)
        : pending.baseRevision;
    rebasedPending.push(
      packWireV4({
        actorId: pending.actorId,
        baseRevision: nextBase,
        cipher: isEncryptedEnvelope(pending) ? options.cipher : undefined,
        clientSeq: pending.clientSeq,
        steps: aPrime,
        timestamp: pending.timestamp,
      })
    );
  }

  const effectiveSteps = stripNoOpSteps(curRemoteSteps);

  const applySyncState = () => {
    state.seenKeys.add(key);
    state.pendingOutbound.length = 0;
    state.pendingOutbound.push(...rebasedPending);
    syncDualBucketView(ctx);
    for (const conflict of conflicts) {
      const conflictKey = envelopeKey(conflict.actorId, conflict.clientSeq);
      const stale = staleDecisions.has(conflictKey);
      if (stale) {
        const index = state.committedLog.findIndex(
          (entry) => envelopeKey(entry.actorId, entry.clientSeq) === conflictKey
        );
        if (index !== -1) state.committedLog.splice(index, 1);
        state.seenKeys.delete(conflictKey);
      }
      const text = extractStepsText(conflict.steps);
      pushKeptEntry(
        ctx,
        {
          id: `kept:${envelopeKey(conflict.actorId, conflict.clientSeq)}`,
          preview: clipKeptPreview(text),
          text,
          reason: stale
            ? { kind: 'decision', check: 'stale' }
            : { kind: 'conflict' },
          exportChange: () => cloneValue({ ...conflict }),
        },
        conflict.steps
      );
    }
    if (
      typeof envelope.revision === 'number' &&
      envelope.revision > state.revision
    ) {
      state.revision = envelope.revision;
    }
    const insertIdx = updateCommittedLogPayloads(ctx, rebasedPending);
    const logEntry: WireEnvelopeV4 = isEncryptedEnvelope(envelope)
      ? normalizeCommittedLogEntry(envelope)
      : {
          ...cloneValue(envelope),
          steps: cloneValue(stripNoOpSteps(remoteSteps)),
        };
    recordCommittedLogEntry(ctx, logEntry, insertIdx);
  };

  return applyTrustedRemoteSteps(
    ctx,
    effectiveSteps,
    applySyncState,
    undefined,
    ['collaboration', 'remote']
  ).commit;
}

function drainBuffered(ctx: SyncRuntimeContext): Commit | null {
  const { state } = ctx;
  const prevRev = state.revision;
  let lastCommit: Commit | null = null;
  while (true) {
    const nextRev = state.revision + 1;
    const buffered = state.bufferedEnvelopes.get(nextRev);
    if (!buffered) break;
    if (buffered.kind === 'ack') {
      processAckNow(ctx, buffered.envelope);
    } else {
      const c = processRemoteNow(
        ctx,
        buffered.envelope,
        undefined,
        buffered.decodedSteps
      );
      if (c !== null) lastCommit = c;
    }
    if (state.revision >= nextRev) {
      state.bufferedEnvelopes.delete(nextRev);
    } else {
      break;
    }
  }
  if (ctx.awaitingHeadKey !== null && state.revision > prevRev) {
    ctx.awaitingHeadKey = null;
    ctx.scheduleOutboundDrain();
  }
  return lastCommit;
}

export function acknowledgeServerEnvelope(
  ctx: SyncRuntimeContext,
  envelope: WireEnvelopeV4
): void {
  const { state } = ctx;
  if (!ctx.isLocalActorId(envelope.actorId)) {
    throw new Error(
      `Cannot acknowledge envelope from foreign actor "${envelope.actorId}"`
    );
  }
  const envRev =
    envelope.revision !== undefined
      ? assertValidRevision(envelope.revision, 'ack')
      : undefined;
  const key = envelopeKey(envelope.actorId, envelope.clientSeq);
  const isKnown =
    state.pendingOutbound.some(
      (e) =>
        e.actorId === envelope.actorId && e.clientSeq === envelope.clientSeq
    ) || state.seenKeys.has(key);
  if (!isKnown) {
    throw new Error(`Ack for unknown local envelope "${key}"`);
  }
  if (envRev !== undefined && envRev > state.revision + 1) {
    bufferEnvelope(ctx, envRev, {
      envelope: cloneValue(envelope),
      kind: 'ack',
    });
    return;
  }
  processAckNow(ctx, envelope);
  drainBuffered(ctx);
}

export function applyRemoteEnvelope(
  ctx: SyncRuntimeContext,
  envelope: WireEnvelopeV4,
  cipher?: E2EECipher
): Commit | null {
  const { state } = ctx;
  const envRev =
    envelope.revision !== undefined
      ? assertValidRevision(envelope.revision, 'remote')
      : undefined;
  if (envRev !== undefined && envRev > state.revision + 1) {
    const decodedSteps = !ctx.isLocalActorId(envelope.actorId)
      ? unpackWireV4(envelope, cipher ?? ctx.options.cipher)
      : undefined;
    bufferEnvelope(ctx, envRev, {
      decodedSteps,
      envelope: cloneValue(envelope),
      kind: 'remote',
    });
    return null;
  }
  const prevRev = state.revision;
  const commit = processRemoteNow(ctx, envelope, cipher);
  const drained = envRev !== undefined ? drainBuffered(ctx) : null;
  if (ctx.awaitingHeadKey !== null && state.revision > prevRev) {
    ctx.awaitingHeadKey = null;
    ctx.scheduleOutboundDrain();
  }
  return drained ?? commit;
}

export function rejectPendingEnvelope(
  ctx: SyncRuntimeContext,
  targetActorId: string,
  targetClientSeq: number
): Readonly<{ readonly rejected: boolean; readonly steps: readonly Step[] }> {
  const { options, state } = ctx;
  const idx = state.pendingOutbound.findIndex(
    (item) =>
      item.actorId === targetActorId && item.clientSeq === targetClientSeq
  );
  if (idx === -1) {
    return { rejected: false, steps: [] };
  }
  const currentPending = state.pendingOutbound[idx];
  let refusedSteps: readonly Step[];
  let curUndo: Step[];
  const transformedSubsequent: WireEnvelopeV4[] = [];
  try {
    refusedSteps = isEncryptedEnvelope(currentPending)
      ? unpackWireV4(currentPending, options.cipher)
      : Array.isArray(currentPending.steps)
        ? currentPending.steps
        : [];
    const subsequent = state.pendingOutbound.slice(idx + 1);
    curUndo = refusedSteps.length > 0 ? invertSteps(refusedSteps) : [];
    for (const later of subsequent) {
      if (curUndo.length === 0) {
        transformedSubsequent.push(later);
        continue;
      }
      const laterEncrypted = isEncryptedEnvelope(later);
      const laterSteps = laterEncrypted
        ? unpackWireV4(later, options.cipher)
        : later.steps;
      const { aPrime, bPrime } = transformStepLists(laterSteps, curUndo, false);
      curUndo = bPrime;
      transformedSubsequent.push(
        packWireV4({
          actorId: later.actorId,
          baseRevision: later.baseRevision,
          cipher: laterEncrypted ? options.cipher : undefined,
          clientSeq: later.clientSeq,
          steps: aPrime,
          timestamp: later.timestamp,
        })
      );
    }
  } catch {
    return { rejected: false, steps: [] };
  }

  const commitRejectionState = () => {
    const key = envelopeKey(targetActorId, targetClientSeq);
    state.pendingOutbound.splice(
      idx,
      state.pendingOutbound.length - idx,
      ...transformedSubsequent
    );
    if (ctx.lockedNextKey === key) ctx.lockedNextKey = null;
    syncDualBucketView(ctx);
    ctx.undoneKeys.delete(key);
    ctx.selectiveUndoKeys.delete(key);
    state.seenKeys.delete(key);

    const committedIdx = state.committedLog.findIndex(
      (item) =>
        item.actorId === targetActorId && item.clientSeq === targetClientSeq
    );
    if (committedIdx !== -1) {
      state.committedLog.splice(committedIdx, 1);
    }
    updateCommittedLogPayloads(ctx, transformedSubsequent);
  };

  const effectiveUndo = stripNoOpSteps(curUndo);
  try {
    const outcome = applyTrustedRemoteSteps(
      ctx,
      effectiveUndo,
      commitRejectionState,
      false
    );
    if (!outcome.applied) {
      return { rejected: false, steps: [] };
    }
  } catch {
    return { rejected: false, steps: [] };
  }
  return { rejected: true, steps: cloneValue(refusedSteps) };
}

export function selectiveUndoForActor(
  ctx: SyncRuntimeContext,
  targetActorId: string
): boolean {
  const { state } = ctx;
  for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
    const entry = state.committedLog[i];
    if (entry.actorId !== targetActorId) continue;
    const entryKey = envelopeKey(entry.actorId, entry.clientSeq);
    if (ctx.undoneKeys.has(entryKey) || ctx.selectiveUndoKeys.has(entryKey)) {
      continue;
    }
    if (isEncryptedEnvelope(entry)) return false;
    const entrySteps = entry.steps;
    if (entrySteps.length === 0) continue;

    // Invert first on the post-entry state, then transform the inverse
    // forward across each subsequent committed entry (genuinely concurrent).
    let inverseSteps: Step[] = invertSteps(entrySteps);
    for (let j = i + 1; j < state.committedLog.length; j += 1) {
      const later = state.committedLog[j];
      if (isEncryptedEnvelope(later)) return false;
      if (later.steps.length === 0) continue;
      inverseSteps = transformStepLists(
        inverseSteps,
        later.steps,
        false
      ).aPrime;
      if (inverseSteps.length === 0) break;
    }
    const effectiveInverse = stripNoOpSteps(inverseSteps);
    if (effectiveInverse.length === 0) {
      ctx.undoneKeys.add(entryKey);
      continue;
    }
    const committed = runWithTrustedRemote(ctx.host, () =>
      ctx.host.applySteps(effectiveInverse, {
        origin: 'sync:selective-undo',
        save: false,
      })
    );
    if (committed !== null) {
      ctx.undoneKeys.add(entryKey);
      return true;
    }
    return false;
  }
  return false;
}

export async function mergeOfflineBranch(
  ctx: SyncRuntimeContext,
  remoteDag: SerializedEgWalkerDag,
  mergeOptions?: EgWalkerMergeOptions
): Promise<EgWalkerMergeResult> {
  const { options, state } = ctx;
  const currentDoc = ctx.host.getValue();
  const session = new EgWalkerBranchSession({
    actorId: state.actorId,
    baseAnchor: remoteDag.baseAnchor,
    baseDocument: remoteDag.baseDocument,
    verifier: mergeOptions?.verifier,
  });
  const pendingKeys = new Set(
    state.pendingOutbound.map((p) => envelopeKey(p.actorId, p.clientSeq))
  );
  const committedAfterAnchor = [...state.committedLog]
    .filter(
      (env) =>
        (env.revision ?? 0) > remoteDag.baseAnchor.revision &&
        !pendingKeys.has(envelopeKey(env.actorId, env.clientSeq))
    )
    .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
  for (const env of committedAfterAnchor) {
    const envSteps = isEncryptedEnvelope(env)
      ? unpackWireV4(env, options.cipher)
      : env.steps;
    if (envSteps.length > 0) {
      session.appendLocal(envSteps, env.timestamp);
    }
  }
  for (const pending of state.pendingOutbound) {
    const pendingSteps = isEncryptedEnvelope(pending)
      ? unpackWireV4(pending, options.cipher)
      : pending.steps;
    if (pendingSteps.length > 0) {
      session.appendLocal(pendingSteps, pending.timestamp);
    }
  }
  const replayedLocal = session.getDocument();
  if (!sameValue(replayedLocal, currentDoc)) {
    const localDiff = diffDocumentsToSteps(replayedLocal, currentDoc);
    if (localDiff.length > 0) {
      session.appendLocal(localDiff);
    }
  }
  const result = await session.mergeBranch(remoteDag, mergeOptions);
  const deltaSteps = diffDocumentsToSteps(currentDoc, result.document);
  if (deltaSteps.length > 0) {
    ctx.host.applySteps(deltaSteps, { origin: 'sync:offline-merge' });
  }
  persistLocalState(ctx);
  updateSyncStatus(ctx);
  return result;
}

export function applyIncomingSnapshot(
  ctx: SyncRuntimeContext,
  snap: { readonly revision: number; readonly value: DocumentValue }
): void {
  const { state } = ctx;
  if (state.pendingOutbound.length === 0) {
    hydrateSnapshotValue(ctx, snap.value, snap.revision);
    persistLocalState(ctx);
    updateSyncStatus(ctx);
    return;
  }
  if (typeof snap.revision !== 'number' || snap.revision <= state.revision) {
    return;
  }

  // Recover pre-pending base by inverting local pending steps, diff
  // against the incoming snapshot, and OT-rebase pending steps so they
  // never apply at stale offsets or skip server OT.
  let baseDoc = cloneDocument(ctx.host.getValue());
  let canRebase = true;
  for (let i = state.pendingOutbound.length - 1; i >= 0; i -= 1) {
    const pending = state.pendingOutbound[i];
    if (isEncryptedEnvelope(pending) || !Array.isArray(pending.steps)) {
      canRebase = false;
      break;
    }
    if (pending.steps.length === 0) continue;
    try {
      baseDoc = applyStepsToValue(baseDoc, invertSteps(pending.steps));
    } catch {
      canRebase = false;
      break;
    }
  }

  if (!canRebase) {
    const dropped = state.pendingOutbound.splice(0);
    for (const env of dropped) {
      ctx.pendingWireSeqByKey.delete(envelopeKey(env.actorId, env.clientSeq));
    }
    movePendingEnvelopesToKept(ctx, dropped, 'snapshot-conflict');
    ctx.awaitingHeadKey = null;
    ctx.inFlightKey = null;
    ctx.lockedNextKey = null;
    syncDualBucketView(ctx);
    hydrateSnapshotValue(ctx, snap.value, snap.revision);
    persistLocalState(ctx);
    updateSyncStatus(ctx);
    return;
  }

  let curDelta: readonly Step[] = diffDocumentsToSteps(baseDoc, snap.value);
  let merged = cloneDocument(snap.value);
  const rebasedPending: WireEnvelopeV4[] = [];
  const failedPending: WireEnvelopeV4[] = [];

  for (let i = 0; i < state.pendingOutbound.length; i += 1) {
    const pending = state.pendingOutbound[i];
    if (isEncryptedEnvelope(pending) || !Array.isArray(pending.steps)) {
      failedPending.push(...state.pendingOutbound.slice(i));
      break;
    }
    try {
      const { aPrime, bPrime } = transformStepLists(
        pending.steps,
        curDelta,
        'pending'
      );
      merged = aPrime.length > 0 ? applyStepsToValue(merged, aPrime) : merged;
      curDelta = bPrime;
      rebasedPending.push({
        ...pending,
        baseRevision: snap.revision,
        steps: aPrime,
      });
    } catch {
      failedPending.push(...state.pendingOutbound.slice(i));
      break;
    }
  }

  state.pendingOutbound.length = 0;
  state.pendingOutbound.push(...rebasedPending);
  if (failedPending.length > 0) {
    for (const env of failedPending) {
      ctx.pendingWireSeqByKey.delete(envelopeKey(env.actorId, env.clientSeq));
    }
    movePendingEnvelopesToKept(ctx, failedPending, 'snapshot-conflict');
  }
  syncDualBucketView(ctx);
  hydrateSnapshotValue(ctx, merged, snap.revision);
  persistLocalState(ctx);
  updateSyncStatus(ctx);
}
