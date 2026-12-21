import type { Step } from '../../core';
import { transformStepLists } from '../ot';
import type { WireEnvelopeV4 } from '../wire';

export type RebasePipelinedResult =
  | { readonly ok: false; readonly reason: 'base-revision-compacted' }
  | { readonly ok: true; readonly steps: readonly Step[] };

export type SymmetricCorrectionFn = (
  steps: readonly Step[],
  envelope: WireEnvelopeV4
) => readonly Step[];

function applySymmetricCorrections(
  steps: readonly Step[],
  envelope: WireEnvelopeV4,
  correct?: SymmetricCorrectionFn
): readonly Step[] {
  if (!correct || steps.length === 0) return steps;
  return correct(steps, envelope);
}

/**
 * Reconstructs the sender's pendingOutbound queue at `envelope.baseRevision`
 * from committed room log history and rebases incoming pipelined steps onto
 * the current server revision, failing closed if any required pipelined base
 * fell below `logFloor`.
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

  let minOrigBase = baseRev;
  for (const entry of intervening) {
    if (
      entry.actorId === envelope.actorId &&
      entry.clientSeq < envelope.clientSeq
    ) {
      const origBase = entry.clientBaseRevision ?? baseRev;
      if (origBase < minOrigBase) minOrigBase = origBase;
    }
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
  return finish(curSteps);
}
