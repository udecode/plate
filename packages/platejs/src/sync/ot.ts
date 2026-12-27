import { pathEquals, pathIsAncestor, sameValue, type Step } from '../core';
import { invertStep, invertSteps } from '../core/step-invert';
import { transformTextSplice } from '../core/step-mapping';
import {
  transformJoinJoin,
  transformJoinSplit,
  transformMoveBoundary,
  transformSpliceBoundary,
  transformSplitSplit,
} from './ot-boundary';
import { buildDocumentDiffSteps } from './ot-diff';
import {
  appendComposedSteps,
  composeMarkModifications,
  composeStepLists,
  diffMarkRecords,
  type MarkModification,
  markModificationsToPatch,
  setValuedMarkElementKey,
  transformMarkModifications,
} from './ot-marks';
import { mergePropMaps, patchPrevProps, toAuthoredEntries } from './ot-props';
import {
  flip,
  type MoveNodeStep,
  optRoot,
  type PairOut,
  singleOverRemote,
  transformChildrenSplice,
  transformContainerPairViaOp,
} from './ot-single';
import type { WireEnvelopeV4 } from './wire';

/** Optional deterministic correction hook applied to committed steps on client and server. */
export type SymmetricCorrectionFn = (
  steps: readonly Step[],
  envelope: WireEnvelopeV4
) => readonly Step[];

export {
  appendComposedSteps,
  buildDocumentDiffSteps,
  composeMarkModifications,
  composeStepLists,
  diffMarkRecords,
  type MarkModification,
  markModificationsToPatch,
  transformMarkModifications,
};

type SpliceTextStep = Extract<Step, { kind: 'spliceText' }>;
type TieBreak = boolean | 'pending';

function transformSameLeafText(
  a: SpliceTextStep,
  b: SpliceTextStep,
  aWins: boolean
): PairOut {
  const aRem = a.removed.length;
  const bRem = b.removed.length;
  if (
    a.offset + aRem <= b.offset &&
    (a.offset + aRem < b.offset || (aRem > 0 && bRem > 0) || aRem > 0 || aWins)
  ) {
    const d = a.insert.length - aRem;
    return { aPrime: [a], bPrime: [d ? { ...b, offset: b.offset + d } : b] };
  }
  if (
    b.offset + bRem <= a.offset &&
    (b.offset + bRem < a.offset || bRem > 0 || !aWins)
  ) {
    const d = b.insert.length - bRem;
    return { aPrime: [d ? { ...a, offset: a.offset + d } : a], bPrime: [b] };
  }
  const aOp = { insert: a.insert, offset: a.offset, remove: aRem };
  const bOp = { insert: b.insert, offset: b.offset, remove: bRem };
  const mapSplice = (
    src: SpliceTextStep,
    list: ReturnType<typeof transformTextSplice>
  ): Step[] =>
    list.map((t) => ({
      insert: t.insert,
      kind: 'spliceText',
      offset: t.offset,
      path: src.path,
      removed: src.removed.slice(
        t.removedOffset ?? 0,
        (t.removedOffset ?? 0) + t.remove
      ),
      ...optRoot(src.root),
    }));
  return {
    aPrime: mapSplice(a, transformTextSplice(aOp, bOp, aWins)),
    bPrime: mapSplice(b, transformTextSplice(bOp, aOp, !aWins)),
  };
}

function transformStepPair(a: Step, b: Step, tie: TieBreak): PairOut {
  const aWins = tie === true;
  if (a.kind === 'spliceText' && b.kind === 'spliceText') {
    return a.root !== b.root || !pathEquals(a.path, b.path)
      ? { aPrime: [a], bPrime: [b] }
      : transformSameLeafText(a, b, aWins);
  }
  if (
    a.kind === 'spliceChildren' &&
    b.kind === 'spliceChildren' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    if (
      !a.removed.length &&
      !b.removed.length &&
      a.index === b.index &&
      a.insert.length &&
      a.insert.every((n) => n.id && n.childRoots) &&
      sameValue(a.insert, b.insert)
    ) {
      return { aPrime: [], bPrime: [] };
    }
    return {
      aPrime: transformChildrenSplice(a, b, aWins),
      bPrime: transformChildrenSplice(b, a, !aWins),
    };
  }
  if (
    (a.kind === 'moveNode' || a.kind === 'spliceChildren') &&
    (b.kind === 'moveNode' || b.kind === 'spliceChildren') &&
    (a.kind === 'moveNode' || b.kind === 'moveNode')
  ) {
    return transformContainerPairViaOp(a, b, aWins);
  }
  if (
    a.kind === 'spliceChildren' &&
    (b.kind === 'splitNode' || b.kind === 'joinNodes')
  ) {
    return transformSpliceBoundary(a, b, aWins);
  }
  if (
    (a.kind === 'splitNode' || a.kind === 'joinNodes') &&
    b.kind === 'spliceChildren'
  ) {
    return flip(transformSpliceBoundary(b, a, !aWins));
  }
  if (
    a.kind === 'moveNode' &&
    (b.kind === 'splitNode' || b.kind === 'joinNodes')
  ) {
    return transformMoveBoundary(a, b, aWins);
  }
  if (
    (a.kind === 'splitNode' || a.kind === 'joinNodes') &&
    b.kind === 'moveNode'
  ) {
    return flip(transformMoveBoundary(b, a, !aWins));
  }
  if (a.kind === 'splitNode' && b.kind === 'splitNode') {
    return transformSplitSplit(a, b, aWins);
  }
  if (a.kind === 'joinNodes' && b.kind === 'joinNodes') {
    return transformJoinJoin(a, b, aWins);
  }
  if (a.kind === 'joinNodes' && b.kind === 'splitNode') {
    return transformJoinSplit(a, b, aWins);
  }
  if (a.kind === 'splitNode' && b.kind === 'joinNodes') {
    return flip(transformJoinSplit(b, a, !aWins));
  }

  const crossRootMove = (
    r: Extract<Step, { kind: 'rootOp' }>,
    m: MoveNodeStep
  ) =>
    (m.fromRoot === r.root && m.toRoot !== r.root) ||
    (m.toRoot === r.root && m.fromRoot !== r.root);
  if (a.kind === 'rootOp' && b.kind === 'moveNode' && crossRootMove(a, b)) {
    return { aPrime: [invertStep(b), a], bPrime: [] };
  }
  if (a.kind === 'moveNode' && b.kind === 'rootOp' && crossRootMove(b, a)) {
    return { aPrime: [], bPrime: [invertStep(a), b] };
  }
  if (
    (a.kind === 'setLeafMarks' || a.kind === 'setProps') &&
    b.kind === 'joinNodes' &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    return {
      aPrime: [],
      bPrime: [
        { ...b, prevProps: patchPrevProps(b.prevProps, a.prev, a.next) },
      ],
    };
  }
  if (
    a.kind === 'joinNodes' &&
    (b.kind === 'setLeafMarks' || b.kind === 'setProps') &&
    a.root === b.root &&
    pathEquals(a.path, b.path)
  ) {
    return {
      aPrime: [
        { ...a, prevProps: patchPrevProps(a.prevProps, b.prev, b.next) },
      ],
      bPrime: [],
    };
  }

  if (
    a.kind === b.kind &&
    (a.kind === 'setMeta' ||
      ((a.kind === 'setProps' || a.kind === 'setLeafMarks') &&
        'path' in b &&
        a.root === b.root &&
        pathEquals(a.path, b.path)))
  ) {
    const bp = b as Extract<
      Step,
      { kind: 'setLeafMarks' | 'setMeta' | 'setProps' }
    >;
    if (a.kind === 'setLeafMarks') {
      const aMods = diffMarkRecords(a.prev, a.next);
      const bMods = diffMarkRecords(bp.prev, bp.next);
      const mkBase = (
        ownP: Record<string, unknown>,
        othP: Record<string, unknown>,
        othN: Record<string, unknown>
      ) => {
        const base: Record<string, unknown> = { ...ownP, ...othN };
        for (const k of Object.keys(othP)) {
          if (!Object.hasOwn(othN, k)) base[k] = undefined;
        }
        return base;
      };
      const aAuth = Array.isArray(a.prev.authored) ? a.prev.authored : [];
      const bAuth = Array.isArray(bp.prev.authored) ? bp.prev.authored : [];
      let opts:
        | {
            readonly baseOrderByKey: ReadonlyMap<
              string,
              ReadonlyMap<string, number>
            >;
          }
        | undefined;
      if (aAuth.length || bAuth.length) {
        const order = new Map<string, number>();
        for (const list of aWins ? [aAuth, bAuth] : [bAuth, aAuth]) {
          for (const it of list) {
            const k = setValuedMarkElementKey(it);
            if (!order.has(k)) order.set(k, order.size);
          }
        }
        opts = { baseOrderByKey: new Map([['authored', order]]) };
      }
      const ap = markModificationsToPatch(
        mkBase(a.prev, bp.prev, bp.next),
        transformMarkModifications(aMods, bMods, !aWins),
        opts
      );
      const bpt = markModificationsToPatch(
        mkBase(bp.prev, a.prev, a.next),
        transformMarkModifications(bMods, aMods, aWins),
        opts
      );
      return {
        aPrime: ap.hasChanges ? [{ ...a, next: ap.next, prev: ap.prev }] : [],
        bPrime: bpt.hasChanges
          ? [{ ...bp, next: bpt.next, prev: bpt.prev }]
          : [],
      };
    }
    const m = mergePropMaps(
      a.prev,
      a.next,
      bp.prev,
      bp.next,
      aWins,
      tie === 'pending' && a.kind === 'setProps'
    );
    return {
      aPrime: m.aChg ? [{ ...a, next: m.aNextOut, prev: m.aPrevOut }] : [],
      bPrime: m.bChg ? [{ ...bp, next: m.bNextOut, prev: m.bPrevOut }] : [],
    };
  }

  if (
    a.kind === 'recordOp' &&
    b.kind === 'recordOp' &&
    a.collection === b.collection &&
    a.id === b.id
  ) {
    const reanchor =
      tie === 'pending' &&
      a.collection === 'ink-marks' &&
      a.prev !== undefined &&
      a.next !== undefined &&
      b.next !== undefined;
    return aWins || reanchor
      ? { aPrime: [{ ...a, prev: b.next }], bPrime: [] }
      : { aPrime: [], bPrime: [{ ...b, prev: a.next }] };
  }
  if (a.kind === 'rootOp' && b.kind === 'rootOp' && a.root === b.root) {
    if (a.op === b.op && sameValue(a.next, b.next)) {
      return { aPrime: [], bPrime: [] };
    }
    return aWins ? { aPrime: [a], bPrime: [] } : { aPrime: [], bPrime: [b] };
  }

  return { aPrime: singleOverRemote(a, b), bPrime: singleOverRemote(b, a) };
}

function transformSingleOverList(
  aStep: Step,
  bList: readonly Step[],
  tie: TieBreak
): PairOut {
  let curA: Step[] = [aStep];
  const finalB: Step[] = [];
  for (const bStep of bList) {
    if (
      curA.length === 1 &&
      curA[0].kind === 'spliceText' &&
      bStep.kind === 'spliceText' &&
      (curA[0].root !== bStep.root || !pathEquals(curA[0].path, bStep.path))
    ) {
      finalB.push(bStep);
      continue;
    }
    let curB: Step[] = [bStep];
    const nextA: Step[] = [];
    for (const aPiece of curA) {
      if (!curB.length) {
        nextA.push(aPiece);
        continue;
      }
      if (
        curB.length === 1 &&
        aPiece.kind === 'spliceText' &&
        curB[0].kind === 'spliceText' &&
        (aPiece.root !== curB[0].root || !pathEquals(aPiece.path, curB[0].path))
      ) {
        nextA.push(aPiece);
        continue;
      }
      const res =
        curB.length === 1
          ? transformStepPair(aPiece, curB[0], tie)
          : transformSingleOverList(aPiece, curB, tie);
      nextA.push(...res.aPrime);
      curB = res.bPrime;
    }
    curA = nextA;
    finalB.push(...curB);
  }
  return { aPrime: curA, bPrime: finalB };
}

/** Transforms two concurrent step lists symmetrically so apply(A, B') === apply(B, A'). */
export function transformStepLists(
  aSteps: readonly Step[],
  bSteps: readonly Step[],
  tie: TieBreak
): PairOut {
  if (!aSteps.length || !bSteps.length) {
    return { aPrime: aSteps.slice(), bPrime: bSteps.slice() };
  }
  const v = aSteps.findIndex(
    (s) => s.kind === 'recordOp' && s.collection === 'authored-verdicts'
  );
  if (v > 0 && v < bSteps.length) {
    const loc = aSteps[v];
    const rem = bSteps[v];
    const pre = aSteps.slice(0, v);
    if (
      loc.kind === 'recordOp' &&
      rem.kind === 'recordOp' &&
      loc.collection === rem.collection &&
      loc.id === rem.id &&
      sameValue(loc.next, rem.next) &&
      pre.every((s) => s.kind === 'spliceChildren') &&
      sameValue(pre, bSteps.slice(0, v))
    ) {
      const aTail = aSteps.slice(v + 1);
      const bTail = bSteps.slice(v + 1);
      const losing = tie === true ? bTail : aTail;
      const rebuilt = pre.filter((ins, i) => {
        const rm = pre[i - 1];
        return (
          rm &&
          !rm.insert.length &&
          !ins.removed.length &&
          ins.insert.length === 1 &&
          rm.root === ins.root &&
          rm.index === ins.index &&
          pathEquals(rm.path, ins.path) &&
          rm.removed.some((n) =>
            toAuthoredEntries(n.authored)?.some(
              ({ id, mark }) =>
                mark.kind === 'delete' && loc.id === `${id}:accepted`
            )
          )
        );
      });
      if (
        losing.length &&
        losing.every(
          (s) =>
            s.kind === 'spliceText' &&
            rebuilt.some(
              (ins) =>
                ins.root === s.root &&
                pathIsAncestor([...ins.path, ins.index], s.path)
            )
        )
      ) {
        const restore = invertSteps(losing);
        return tie === true
          ? { aPrime: [...restore, ...aTail], bPrime: [] }
          : { aPrime: [], bPrime: [...restore, ...bTail] };
      }
      return transformStepLists(aTail, bTail, tie);
    }
  }
  let curB = bSteps.slice();
  const finalA: Step[] = [];
  for (const aStep of aSteps) {
    const r = transformSingleOverList(aStep, curB, tie);
    finalA.push(...r.aPrime);
    curB = r.bPrime;
  }
  return { aPrime: finalA, bPrime: curB };
}
