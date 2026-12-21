import type { Step } from '../../core';
import { composeStepLists, transformStepLists } from '../ot';
import type { WireEnvelopeV4 } from '../wire';

/** Result returned when rebasing an incoming plaintext update onto the room head. */
export type RebasePipelinedResult =
  | { readonly ok: false; readonly reason: 'base-revision-compacted' }
  | { readonly ok: true; readonly steps: readonly Step[] };

/** Deterministic symmetric correction callback shared by server and client OT. */
export type SymmetricCorrectionFn = (
  steps: readonly Step[],
  envelope: WireEnvelopeV4
) => readonly Step[];

/** Server-side committed update slice used for single-pass dual-bucket OT transforms. */
export interface ServerCommittedUpdate {
  readonly actorId: string;
  readonly clientSeq?: number;
  readonly revision?: number;
  readonly steps: readonly Step[];
}

function applySymmetricCorrections(
  steps: readonly Step[],
  envelope: WireEnvelopeV4,
  correct?: SymmetricCorrectionFn
): readonly Step[] {
  if (!correct || steps.length === 0) return steps;
  return correct(steps, envelope);
}

/**
 * Wordgard-style single-pass server update transform (`collab.transformUpdate`).
 *
 * Transforms an incoming dual-bucket `nextUpdate` linearly over intervening
 * server commits, avoiding O(N^2) diamond transforms and slow-client starvation.
 * Returns `null` when `over` already contains an update from the same actor and
 * sequence (duplicate delivery) or conflicting same-actor in-flight update.
 */
export function transformServerUpdate(
  envelope: WireEnvelopeV4,
  incomingSteps: readonly Step[],
  over: readonly ServerCommittedUpdate[],
  options?: { readonly correct?: SymmetricCorrectionFn }
): { readonly steps: readonly Step[]; readonly version: number } | null {
  let version = envelope.baseRevision;
  if (over.length === 0) {
    return {
      steps: applySymmetricCorrections(
        incomingSteps,
        envelope,
        options?.correct
      ),
      version,
    };
  }

  let curSteps = incomingSteps;
  for (const other of over) {
    if (
      other.actorId === envelope.actorId &&
      (other.clientSeq === undefined || other.clientSeq === envelope.clientSeq)
    ) {
      return null;
    }
    if (other.steps.length > 0 && curSteps.length > 0) {
      curSteps = transformStepLists(curSteps, other.steps, 'pending').aPrime;
    }
    version =
      typeof other.revision === 'number' && other.revision > version
        ? other.revision
        : version + 1;
  }

  return {
    steps: applySymmetricCorrections(curSteps, envelope, options?.correct),
    version,
  };
}

/**
 * Rebases an incoming plaintext update onto `currentRevision`.
 *
 * Dual-bucket clients (`nextUpdate` frozen in-flight + `openUpdate` accumulating)
 * have zero prior unacked same-actor envelopes in `intervening` and take the
 * O(K) single-pass linear `transformServerUpdate` fast path. Legacy multi-frame
 * pipelined clients remain supported via bounded own-queue reconstruction and
 * fail closed when any required base fell below `logFloor`.
 */
export function rebasePipelinedPlaintextSteps(
  activeLog: readonly WireEnvelopeV4[],
  envelope: WireEnvelopeV4,
  incomingSteps: readonly Step[],
  currentRevision: number,
  logFloor: number,
  options?: { readonly correct?: SymmetricCorrectionFn }
): RebasePipelinedResult {
  const finish = (steps: readonly Step[]): RebasePipelinedResult => ({
    ok: true,
    steps: applySymmetricCorrections(steps, envelope, options?.correct),
  });
  const baseRev = envelope.baseRevision;
  if (baseRev === currentRevision) {
    return finish(incomingSteps);
  }
  const intervening = activeLog.filter((e) => (e.revision ?? 0) > baseRev);
  if (intervening.length === 0) {
    return finish(incomingSteps);
  }

  let hasPriorOwnInIntervening = false;
  let minOrigBase = baseRev;
  for (const entry of intervening) {
    if (
      entry.actorId === envelope.actorId &&
      entry.clientSeq < envelope.clientSeq
    ) {
      hasPriorOwnInIntervening = true;
      const origBase = entry.clientBaseRevision ?? baseRev;
      if (origBase < minOrigBase) minOrigBase = origBase;
    }
  }

  // Dual-bucket fast path: single in-flight nextUpdate transforms linearly over
  // intervening remote commits with zero nested ownQueue loops.
  if (!hasPriorOwnInIntervening) {
    if (baseRev < logFloor) {
      return { ok: false, reason: 'base-revision-compacted' };
    }
    const transformed = transformServerUpdate(
      envelope,
      incomingSteps,
      intervening,
      options
    );
    if (!transformed) {
      return finish([]);
    }
    return { ok: true, steps: transformed.steps };
  }

  if (minOrigBase < logFloor) {
    return { ok: false, reason: 'base-revision-compacted' };
  }

  const activeOwn: Array<{
    readonly clientSeq: number;
    readonly origBase: number;
    readonly revision: number;
    steps: readonly Step[];
  }> = [];

  for (const entry of activeLog) {
    const rev = entry.revision ?? 0;
    if (
      entry.actorId === envelope.actorId &&
      entry.clientSeq < envelope.clientSeq &&
      rev > minOrigBase
    ) {
      activeOwn.push({
        clientSeq: entry.clientSeq,
        origBase: entry.clientBaseRevision ?? baseRev,
        revision: rev,
        steps: entry.originalSteps ?? entry.steps,
      });
    }
  }
  activeOwn.sort((a, b) => a.clientSeq - b.clientSeq);

  if (minOrigBase < baseRev && activeOwn.length > 0) {
    for (const prev of activeLog) {
      const pr = prev.revision ?? 0;
      if (pr <= minOrigBase || pr > baseRev) continue;
      if (prev.actorId === envelope.actorId) {
        const ackIdx = activeOwn.findIndex(
          (o) => o.clientSeq === prev.clientSeq
        );
        if (ackIdx !== -1) activeOwn.splice(ackIdx, 1);
        continue;
      }
      let remoteDelta: readonly Step[] = prev.steps;
      for (const own of activeOwn) {
        if (own.origBase >= pr) continue;
        const pair = transformStepLists(own.steps, remoteDelta, 'pending');
        own.steps = pair.aPrime;
        remoteDelta = pair.bPrime;
      }
    }
  }

  const ownQueue = activeOwn.filter((o) => o.revision > baseRev);

  let curSteps = incomingSteps;
  for (const entry of intervening) {
    if (
      entry.actorId === envelope.actorId &&
      entry.clientSeq < envelope.clientSeq
    ) {
      const idx = ownQueue.findIndex((o) => o.clientSeq === entry.clientSeq);
      if (idx !== -1) ownQueue.splice(idx, 1);
      continue;
    }
    let remoteDelta: readonly Step[] = entry.steps;
    for (const own of ownQueue) {
      const pair = transformStepLists(own.steps, remoteDelta, 'pending');
      own.steps = pair.aPrime;
      remoteDelta = pair.bPrime;
    }
    if (remoteDelta.length > 0) {
      curSteps = transformStepLists(curSteps, remoteDelta, 'pending').aPrime;
    }
  }
  return finish(composeStepLists([], curSteps));
}
