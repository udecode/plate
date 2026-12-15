import {
  mapPoint,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Step,
} from '../../core';
import { transformStepLists } from '../ot';
import type { WireEnvelopeV4 } from '../wire';

function isSuggestionRecordLike(value: unknown): value is Readonly<
  Record<string, unknown> & {
    readonly kind?: unknown;
    readonly offset: number;
    readonly path: Path;
    readonly root?: string;
    readonly text?: unknown;
  }
> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as { path?: unknown }).path) &&
    typeof (value as { offset?: unknown }).offset === 'number'
  );
}

function remapSuggestionStepsOverRemote(
  steps: readonly Step[],
  remoteSteps: readonly Step[]
): readonly Step[] {
  if (remoteSteps.length === 0) return steps;
  let changed = false;
  const out: Step[] = [];

  for (const step of steps) {
    if (
      step.kind !== 'recordOp' ||
      (step.collection !== 'suggestions' &&
        step.collection !== 'authored-events') ||
      !isSuggestionRecordLike(step.next)
    ) {
      out.push(step);
      continue;
    }

    let startPoint = { offset: step.next.offset, path: step.next.path };
    let root = typeof step.next.root === 'string' ? step.next.root : undefined;
    let valid = true;

    for (const remote of remoteSteps) {
      if (
        remote.kind !== 'spliceChildren' &&
        remote.kind !== 'spliceText' &&
        remote.kind !== 'moveNode' &&
        remote.kind !== 'splitNode' &&
        remote.kind !== 'joinNodes' &&
        remote.kind !== 'rootOp'
      ) {
        continue;
      }

      const movedCrossRoot =
        remote.kind === 'moveNode' &&
        remote.fromRoot === root &&
        remote.fromRoot !== remote.toRoot &&
        (pathEquals(startPoint.path, remote.from) ||
          pathIsAncestor(remote.from, startPoint.path));

      const mapped = mapPoint(startPoint, remote, root);
      if (!mapped) {
        valid = false;
        break;
      }
      startPoint = mapped;
      if (movedCrossRoot && remote.kind === 'moveNode') {
        root = remote.toRoot;
      }
    }

    if (!valid) {
      changed = true;
      continue;
    }

    if (
      pathEquals(startPoint.path, step.next.path) &&
      startPoint.offset === step.next.offset &&
      root === step.next.root
    ) {
      out.push(step);
      continue;
    }

    changed = true;
    const nextRecord: Record<string, unknown> = {
      ...step.next,
      offset: startPoint.offset,
      path: startPoint.path.slice(),
    };
    if (root !== undefined) nextRecord.root = root;
    else delete nextRecord.root;

    out.push({
      ...step,
      next: nextRecord,
    });
  }

  return changed ? out : steps;
}

/**
 * Reconstructs the sender's pendingOutbound queue at `envelope.baseRevision`
 * from committed room log history and rebases incoming pipelined steps onto
 * the current server revision.
 */
export function rebasePipelinedPlaintextSteps(
  activeLog: readonly WireEnvelopeV4[],
  envelope: WireEnvelopeV4,
  incomingSteps: readonly Step[]
): readonly Step[] {
  const baseRev = envelope.baseRevision;
  const intervening = activeLog.filter((e) => (e.revision ?? 0) > baseRev);
  if (intervening.length === 0) return incomingSteps;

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
        const pair = transformStepLists(own.steps, remoteDelta, false);
        own.steps = remapSuggestionStepsOverRemote(pair.aPrime, remoteDelta);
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
      const pair = transformStepLists(own.steps, remoteDelta, false);
      own.steps = remapSuggestionStepsOverRemote(pair.aPrime, remoteDelta);
      remoteDelta = pair.bPrime;
    }
    if (remoteDelta.length > 0) {
      const transformed = transformStepLists(
        curSteps,
        remoteDelta,
        false
      ).aPrime;
      curSteps = remapSuggestionStepsOverRemote(transformed, remoteDelta);
    }
  }
  return curSteps;
}
