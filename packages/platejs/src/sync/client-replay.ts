import {
  cloneValue,
  type Commit,
  type DocumentValue,
  HistoryReplayPort,
  pathEquals,
  sameValue,
  type Step,
} from '../core';
import { cloneDocument } from '../core/clone';
import { transformStepLists } from '../core/ot';
import { buildDocumentDiffSteps } from '../core/ot/diff';
import { invertSteps } from '../core/step-invert';
import { applyStep } from '../core/steps';
import { runWithTrustedRemote } from '../core/trusted-remote';
import {
  applyTrustedRemoteSteps,
  buildKeptItem,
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
  type SyncRuntimeContext,
} from './client-types';
import {
  type E2EECipher,
  isEncryptedEnvelope,
  packWireV4,
  unpackWireV4,
  type WireEnvelopeV4,
} from './wire';

const envKey = (e: Pick<WireEnvelopeV4, 'actorId' | 'clientSeq'>) =>
  envelopeKey(e.actorId, e.clientSeq);

const findEnvIdx = (
  list: readonly WireEnvelopeV4[],
  actorId: string,
  clientSeq: number
) => list.findIndex((e) => e.actorId === actorId && e.clientSeq === clientSeq);

const payloadPatch = (env: WireEnvelopeV4) =>
  isEncryptedEnvelope(env)
    ? {
        baseRevision: env.baseRevision,
        encryptedPayload: env.encryptedPayload,
        steps: [] as Step[],
      }
    : { baseRevision: env.baseRevision, steps: cloneValue(env.steps) };

const hasVerdictOp = (steps: readonly Step[]) =>
  steps.some(
    (s) => s.kind === 'recordOp' && s.collection === 'authored-verdicts'
  );

const pathHasPrefix = (prefix: readonly number[], full: readonly number[]) =>
  prefix.every((part, i) => full[i] === part);

const bumpRev = (state: SyncRuntimeContext['state'], rev?: number) => {
  if (typeof rev === 'number' && rev > state.revision) state.revision = rev;
};

const maybeResumeDrain = (ctx: SyncRuntimeContext, prevRev: number) => {
  if (ctx.awaitingHeadKey !== null && ctx.state.revision > prevRev) {
    ctx.awaitingHeadKey = null;
    ctx.scheduleOutboundDrain();
  }
};

function assertKnownLocalAck(
  ctx: SyncRuntimeContext,
  envelope: WireEnvelopeV4
): { readonly idx: number; readonly key: string } {
  if (!ctx.isLocalActorId(envelope.actorId)) {
    throw new Error(
      `Cannot acknowledge envelope from foreign actor "${envelope.actorId}"`
    );
  }
  const key = envKey(envelope);
  const idx = findEnvIdx(
    ctx.state.pendingOutbound,
    envelope.actorId,
    envelope.clientSeq
  );
  if (idx === -1 && !ctx.state.seenKeys.has(key)) {
    throw new Error(`Ack for unknown local envelope "${key}"`);
  }
  return { idx, key };
}

function trimLog(ctx: SyncRuntimeContext): void {
  const { state } = ctx;
  const excess = state.committedLog.length - ctx.maxLogSize;
  if (excess > 0) {
    for (const evicted of state.committedLog.splice(0, excess)) {
      const k = envKey(evicted);
      ctx.undoneKeys.delete(k);
      ctx.selectiveUndoKeys.delete(k);
    }
  }
  if (state.seenKeys.size > ctx.maxLogSize * 2) {
    const keep = new Set(
      [...state.committedLog, ...state.pendingOutbound].map(envKey)
    );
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
  const byKey = new Map(updated.map((item) => [envKey(item), item]));
  let firstIdx = state.committedLog.length;
  for (let i = 0; i < state.committedLog.length; i += 1) {
    const entry = state.committedLog[i];
    const next = byKey.get(envKey(entry));
    if (!next) continue;
    if (firstIdx === state.committedLog.length) firstIdx = i;
    if (isEncryptedEnvelope(entry) === isEncryptedEnvelope(next)) {
      state.committedLog[i] = { ...entry, ...payloadPatch(next) };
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
    const prevEnv = existing.envelope;
    const nextEnv = entry.envelope;
    if (
      prevEnv.actorId !== nextEnv.actorId ||
      prevEnv.clientSeq !== nextEnv.clientSeq
    ) {
      throw new Error(`Conflicting envelope buffered at revision ${rev}`);
    }
    const useNextPayload = isEncryptedEnvelope(nextEnv)
      ? !isEncryptedEnvelope(prevEnv) ||
        nextEnv.baseRevision >= prevEnv.baseRevision
      : Array.isArray(nextEnv.steps) &&
        nextEnv.steps.length > 0 &&
        (prevEnv.steps.length === 0 ||
          nextEnv.baseRevision >= prevEnv.baseRevision);
    const mergedEnvelope: WireEnvelopeV4 = {
      ...prevEnv,
      ...(useNextPayload ? payloadPatch(nextEnv) : {}),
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

const readEnvSteps = (
  env: WireEnvelopeV4,
  cipher?: E2EECipher
): readonly Step[] =>
  isEncryptedEnvelope(env) ? unpackWireV4(env, cipher) : env.steps;

function repackPending(
  env: WireEnvelopeV4,
  baseRevision: number,
  steps: readonly Step[],
  cipher?: E2EECipher
): WireEnvelopeV4 {
  if (!isEncryptedEnvelope(env)) {
    return {
      ...env,
      baseRevision,
      steps: [...steps],
      version: 4,
    };
  }
  return packWireV4({
    actorId: env.actorId,
    baseRevision,
    cipher,
    clientSeq: env.clientSeq,
    steps,
    timestamp: env.timestamp,
  });
}

function rebasePendingList(
  list: readonly WireEnvelopeV4[],
  initialOther: readonly Step[],
  tie: boolean | 'pending',
  cipher: E2EECipher | undefined,
  nextBaseFor: (env: WireEnvelopeV4) => number
): { readonly other: Step[]; readonly pending: WireEnvelopeV4[] } {
  const pending: WireEnvelopeV4[] = [];
  let other = initialOther.slice();
  for (const env of list) {
    const nextBase = nextBaseFor(env);
    if (other.length > 0) {
      const { aPrime, bPrime } = transformStepLists(
        readEnvSteps(env, cipher),
        other,
        tie
      );
      other = bPrime;
      pending.push(repackPending(env, nextBase, aPrime, cipher));
    } else if (nextBase !== env.baseRevision) {
      pending.push(
        isEncryptedEnvelope(env)
          ? repackPending(env, nextBase, readEnvSteps(env, cipher), cipher)
          : { ...env, baseRevision: nextBase }
      );
    } else {
      pending.push(env);
    }
  }
  return { other, pending };
}

function processAckNow(
  ctx: SyncRuntimeContext,
  envelope: WireEnvelopeV4
): void {
  const { options, state } = ctx;
  const { idx, key } = assertKnownLocalAck(ctx, envelope);
  const currentPending = idx !== -1 ? state.pendingOutbound[idx] : undefined;

  const nextRevision =
    typeof envelope.revision === 'number' && envelope.revision > state.revision
      ? envelope.revision
      : state.revision;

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
      } else if (
        options.correct &&
        sameValue(options.correct(currentPending.steps, envelope), targetSteps)
      ) {
        ackCorrectionDelta = [
          ...invertSteps(currentPending.steps),
          ...cloneValue([...targetSteps]),
        ];
      }
    }
  }

  const remaining =
    idx === -1
      ? state.pendingOutbound
      : state.pendingOutbound.filter((_, i) => i !== idx);
  const { other: curCorrectionSteps, pending: nextPending } = rebasePendingList(
    remaining,
    ackCorrectionDelta,
    'pending',
    options.cipher,
    (pending) =>
      nextRevision > state.revision && pending.clientSeq > envelope.clientSeq
        ? Math.max(pending.baseRevision, nextRevision)
        : pending.baseRevision
  );

  const effectiveAckCorrections = stripNoOpSteps(curCorrectionSteps);

  const applyAckState = () => {
    state.seenKeys.add(key);
    state.pendingOutbound.length = 0;
    state.pendingOutbound.push(...nextPending);
    if (ctx.lockedNextKey === key) ctx.lockedNextKey = null;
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

    const existingIdx = findEnvIdx(
      state.committedLog,
      envelope.actorId,
      envelope.clientSeq
    );
    if (existingIdx !== -1) {
      const prev = state.committedLog[existingIdx];
      const minBaseRevision = Math.max(
        prev.baseRevision,
        currentPending?.baseRevision ?? -1
      );
      const pickPayload = (
        candidate: WireEnvelopeV4 | undefined,
        fresh: boolean
      ) => {
        if (!candidate || !fresh) return null;
        if (isEncryptedEnvelope(prev) !== isEncryptedEnvelope(candidate)) {
          return null;
        }
        return isEncryptedEnvelope(prev) || candidate.steps.length > 0
          ? payloadPatch(candidate)
          : null;
      };
      const patch =
        pickPayload(envelope, envelope.baseRevision >= minBaseRevision) ??
        pickPayload(
          currentPending,
          currentPending !== undefined &&
            currentPending.baseRevision >= prev.baseRevision
        ) ??
        {};

      state.committedLog[existingIdx] = {
        ...prev,
        ...patch,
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
  const key = envKey(envelope);

  if (
    ctx.isLocalActorId(envelope.actorId) &&
    (findEnvIdx(state.pendingOutbound, envelope.actorId, envelope.clientSeq) !==
      -1 ||
      state.seenKeys.has(key))
  ) {
    processAckNow(ctx, envelope);
    return null;
  }

  if (state.seenKeys.has(key)) {
    bumpRev(state, envelope.revision);
    return null;
  }

  if (
    typeof envelope.revision === 'number' &&
    envelope.revision <= state.revision
  ) {
    return null;
  }

  const remoteSteps =
    preDecodedSteps ?? unpackWireV4(envelope, cipher ?? options.cipher);

  let curRemoteSteps: Step[] = remoteSteps.slice();
  const rebasedPending: WireEnvelopeV4[] = [];
  const pendingPairs: Array<{
    readonly nextSteps: readonly Step[];
    readonly prevSteps: readonly Step[];
  }> = [];
  const conflicts: WireEnvelopeV4[] = [];
  const staleDecisions = new Set<string>();
  for (const pending of state.pendingOutbound) {
    const pendingSteps = readEnvSteps(pending, options.cipher);
    const hasVerdict = hasVerdictOp(pendingSteps);
    if (
      hasVerdict &&
      curRemoteSteps.some(
        (edit) =>
          edit.kind === 'spliceText' &&
          pendingSteps.some((step) => {
            if (
              (step.kind !== 'setProps' && step.kind !== 'spliceChildren') ||
              step.root !== edit.root ||
              !pathHasPrefix(step.path, edit.path)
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
      staleDecisions.add(envKey(pending));
      conflicts.push({ ...pending, steps: pendingSteps });
      pendingPairs.push({ nextSteps: [], prevSteps: pendingSteps });
      curRemoteSteps = invertSteps(pendingSteps).concat(curRemoteSteps);
      continue;
    }
    const { aPrime, bPrime } = transformStepLists(
      pendingSteps,
      curRemoteSteps,
      'pending'
    );
    pendingPairs.push({ nextSteps: aPrime, prevSteps: pendingSteps });
    if (!aPrime.length && hasVerdict) {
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
              pathHasPrefix(step.path, edit.path) &&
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
      repackPending(pending, nextBase, aPrime, options.cipher)
    );
  }

  const effectiveSteps = stripNoOpSteps(curRemoteSteps);

  const applySyncState = () => {
    state.seenKeys.add(key);
    state.pendingOutbound.length = 0;
    state.pendingOutbound.push(...rebasedPending);
    for (const conflict of conflicts) {
      const conflictKey = envKey(conflict);
      const stale = staleDecisions.has(conflictKey);
      if (stale) {
        const index = findEnvIdx(
          state.committedLog,
          conflict.actorId,
          conflict.clientSeq
        );
        if (index !== -1) state.committedLog.splice(index, 1);
        state.seenKeys.delete(conflictKey);
      }
      const { item, stepsCopy } = buildKeptItem(ctx, {
        exportPayload: conflict,
        id: `kept:${conflictKey}`,
        reason: stale
          ? { check: 'stale', kind: 'decision' }
          : { kind: 'conflict' },
        steps: conflict.steps,
      });
      pushKeptEntry(ctx, item, stepsCopy);
    }
    bumpRev(state, envelope.revision);
    const insertIdx = updateCommittedLogPayloads(ctx, rebasedPending);
    const storedEntry: WireEnvelopeV4 = isEncryptedEnvelope(envelope)
      ? normalizeCommittedLogEntry(envelope)
      : {
          ...envelope,
          ...(envelope.entryMeta !== undefined
            ? { entryMeta: cloneValue(envelope.entryMeta) }
            : {}),
          steps: stripNoOpSteps(remoteSteps),
        };
    if (insertIdx >= 0 && insertIdx < state.committedLog.length) {
      state.committedLog.splice(insertIdx, 0, storedEntry);
    } else {
      state.committedLog.push(storedEntry);
    }
    trimLog(ctx);
    if (pendingPairs.length > 0) {
      ctx.host
        .getPort(HistoryReplayPort)
        ?.rebasePendingRemote?.(remoteSteps, effectiveSteps, pendingPairs);
    }
  };

  return applyTrustedRemoteSteps(
    ctx,
    effectiveSteps,
    applySyncState,
    undefined,
    pendingPairs.length > 0
      ? ['collaboration', 'remote', 'history:rebased']
      : ['collaboration', 'remote']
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
    if (state.revision >= nextRev) state.bufferedEnvelopes.delete(nextRev);
    else break;
  }
  maybeResumeDrain(ctx, prevRev);
  return lastCommit;
}

export function acknowledgeServerEnvelope(
  ctx: SyncRuntimeContext,
  envelope: WireEnvelopeV4
): void {
  const { state } = ctx;
  assertKnownLocalAck(ctx, envelope);
  const envRev =
    envelope.revision !== undefined
      ? assertValidRevision(envelope.revision, 'ack')
      : undefined;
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
  maybeResumeDrain(ctx, prevRev);
  return drained ?? commit;
}

export function rejectPendingEnvelope(
  ctx: SyncRuntimeContext,
  targetActorId: string,
  targetClientSeq: number
): Readonly<{ readonly rejected: boolean; readonly steps: readonly Step[] }> {
  const { options, state } = ctx;
  const idx = findEnvIdx(state.pendingOutbound, targetActorId, targetClientSeq);
  if (idx === -1) return { rejected: false, steps: [] };
  const currentPending = state.pendingOutbound[idx];
  let refusedSteps: readonly Step[];
  let curUndo: Step[];
  let transformedSubsequent: WireEnvelopeV4[];
  try {
    refusedSteps = readEnvSteps(currentPending, options.cipher);
    const rebased = rebasePendingList(
      state.pendingOutbound.slice(idx + 1),
      refusedSteps.length > 0 ? invertSteps(refusedSteps) : [],
      false,
      options.cipher,
      (later) => later.baseRevision
    );
    curUndo = rebased.other;
    transformedSubsequent = rebased.pending;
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
    ctx.undoneKeys.delete(key);
    ctx.selectiveUndoKeys.delete(key);
    state.seenKeys.delete(key);

    const committedIdx = findEnvIdx(
      state.committedLog,
      targetActorId,
      targetClientSeq
    );
    if (committedIdx !== -1) state.committedLog.splice(committedIdx, 1);
    updateCommittedLogPayloads(ctx, transformedSubsequent);
  };

  try {
    const outcome = applyTrustedRemoteSteps(
      ctx,
      stripNoOpSteps(curUndo),
      commitRejectionState,
      false
    );
    if (!outcome.applied) return { rejected: false, steps: [] };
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
    const entryKey = envKey(entry);
    if (ctx.undoneKeys.has(entryKey) || ctx.selectiveUndoKeys.has(entryKey)) {
      continue;
    }
    if (isEncryptedEnvelope(entry)) return false;
    if (entry.steps.length === 0) continue;

    let inverseSteps: Step[] = invertSteps(entry.steps);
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

export function applyIncomingSnapshot(
  ctx: SyncRuntimeContext,
  snap: { readonly revision: number; readonly value: DocumentValue }
): void {
  const { state } = ctx;
  const finishHydrate = (
    value: DocumentValue,
    options?: Readonly<{
      readonly historyRebase?: Readonly<{
        readonly pendingPairs: ReadonlyArray<{
          readonly nextSteps: readonly Step[];
          readonly prevSteps: readonly Step[];
        }>;
        readonly rawRemoteSteps: readonly Step[];
      }>;
      readonly steps?: readonly Step[];
    }>
  ) => {
    hydrateSnapshotValue(ctx, value, snap.revision, options);
    persistLocalState(ctx);
    updateSyncStatus(ctx);
  };
  if (state.pendingOutbound.length === 0) {
    finishHydrate(snap.value);
    return;
  }
  if (typeof snap.revision !== 'number' || snap.revision <= state.revision) {
    return;
  }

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
      for (const inv of invertSteps(pending.steps)) {
        baseDoc = applyStep(baseDoc, inv);
      }
    } catch {
      canRebase = false;
      break;
    }
  }

  const dropPending = (list: readonly WireEnvelopeV4[]) => {
    const droppedKeys = new Set<string>();
    for (const env of list) {
      const k = envKey(env);
      droppedKeys.add(k);
      ctx.pendingWireSeqByKey.delete(k);
    }
    if (droppedKeys.size > 0) {
      for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
        if (droppedKeys.has(envKey(state.committedLog[i]))) {
          state.committedLog.splice(i, 1);
        }
      }
    }
    movePendingEnvelopesToKept(ctx, list, 'snapshot-conflict');
  };

  if (!canRebase) {
    dropPending(state.pendingOutbound.splice(0));
    ctx.awaitingHeadKey = null;
    ctx.inFlightKey = null;
    ctx.lockedNextKey = null;
    finishHydrate(snap.value);
    return;
  }

  const rawRemoteDelta: readonly Step[] = buildDocumentDiffSteps(
    baseDoc,
    snap.value,
    { fineGrained: true }
  );
  let curDelta: readonly Step[] = rawRemoteDelta;
  let merged = cloneDocument(snap.value);
  let rebaseErrored = false;
  const rebasedPending: WireEnvelopeV4[] = [];
  const failedPending: WireEnvelopeV4[] = [];
  const pendingPairs: Array<{
    readonly nextSteps: readonly Step[];
    readonly prevSteps: readonly Step[];
  }> = [];
  const partialKept: Array<{
    readonly env: WireEnvelopeV4;
    readonly steps: Step[];
  }> = [];

  for (let i = 0; i < state.pendingOutbound.length; i += 1) {
    const pending = state.pendingOutbound[i];
    const origSteps = pending.steps.filter((s) => s.kind !== 'setSelection');
    if (origSteps.length === 0) continue;
    try {
      let stepDelta: readonly Step[] = curDelta;
      const surviving: Step[] = [];
      const dropped: Step[] = [];
      for (const s of origSteps) {
        const { aPrime, bPrime } = transformStepLists(
          [s],
          stepDelta,
          'pending'
        );
        stepDelta = bPrime;
        if (aPrime.length > 0) {
          surviving.push(...aPrime);
        } else {
          dropped.push(s);
        }
      }
      curDelta = stepDelta;
      pendingPairs.push({ nextSteps: surviving, prevSteps: origSteps });
      if (surviving.length > 0) {
        for (const sv of surviving) merged = applyStep(merged, sv);
        rebasedPending.push({
          ...pending,
          baseRevision: snap.revision,
          steps: surviving,
        });
        if (dropped.length > 0) {
          partialKept.push({ env: pending, steps: dropped });
        }
      } else {
        failedPending.push({ ...pending, steps: dropped });
      }
    } catch {
      rebaseErrored = true;
      failedPending.push(...state.pendingOutbound.slice(i));
      break;
    }
  }

  state.pendingOutbound.length = 0;
  state.pendingOutbound.push(...rebasedPending);
  if (failedPending.length > 0) dropPending(failedPending);
  const rebasedByKey = new Map(
    rebasedPending.map((env) => [envKey(env), env] as const)
  );
  for (let i = 0; i < state.committedLog.length; i += 1) {
    const entry = state.committedLog[i];
    const next = rebasedByKey.get(envKey(entry));
    if (next) {
      state.committedLog[i] = {
        ...entry,
        baseRevision: next.baseRevision,
        steps: next.steps,
      };
    }
  }
  if (ctx.awaitingHeadKey && !rebasedByKey.has(ctx.awaitingHeadKey)) {
    ctx.awaitingHeadKey = null;
  }
  if (ctx.inFlightKey && !rebasedByKey.has(ctx.inFlightKey)) {
    ctx.inFlightKey = null;
  }
  if (ctx.lockedNextKey && !rebasedByKey.has(ctx.lockedNextKey)) {
    ctx.lockedNextKey = null;
  }
  for (const { env, steps } of partialKept) {
    const { item, stepsCopy } = buildKeptItem(ctx, {
      createdAt: true,
      exportPayload: { ...env, steps },
      fallbackPreview: 'snapshot-conflict',
      id: `kept:${envKey(env)}:partial`,
      includeRecover: true,
      reason: { kind: 'conflict' },
      steps,
    });
    pushKeptEntry(ctx, item, stepsCopy);
  }
  const effectiveRemoteDelta = !rebaseErrored ? curDelta : undefined;
  finishHydrate(merged, {
    ...(effectiveRemoteDelta ? { steps: effectiveRemoteDelta } : {}),
    ...(!rebaseErrored && pendingPairs.length > 0
      ? {
          historyRebase: {
            pendingPairs,
            rawRemoteSteps: rawRemoteDelta,
          },
        }
      : {}),
  });
}
