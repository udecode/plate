import { pathEquals, pathIsAncestor } from '../clone';
import { mapPath } from '../step-mapping';
import type { Step } from '../types';
import { diffRecord } from './props';
import {
  applyRelativeStepToRemoved,
  finishMove,
  flip,
  isInsideRemovedChild,
  type JoinNodesStep,
  lastIdx,
  mapAcrossMove,
  type MoveNodeStep,
  moveTargetInS,
  nextSib,
  optRoot,
  type PairOut,
  parentOf,
  prevSib,
  singleOverRemote,
  type SpliceChildrenStep,
  type SplitNodeStep,
  tieFallback,
  withPathRoot,
} from './single';

export function transformSpliceBoundary(
  s: SpliceChildrenStep,
  b: JoinNodesStep | SplitNodeStep,
  sWins: boolean
): PairOut {
  if (s.root !== b.root) return { aPrime: [s], bPrime: [b] };
  const sEnd = s.index + s.removed.length;
  const delta = s.insert.length - s.removed.length;
  const bPar = parentOf(b.path);
  const bIdx = lastIdx(b.path);

  if (b.kind === 'splitNode') {
    if (pathEquals(s.path, b.path)) {
      const pos = b.position;
      const right = nextSib(b.path);
      if (sEnd <= pos) {
        return {
          aPrime: [s],
          bPrime: [{ ...b, position: Math.max(0, pos + delta) }],
        };
      }
      if (s.index >= pos) {
        return {
          aPrime: [{ ...s, index: s.index - pos, path: right }],
          bPrime: [b],
        };
      }
      const left = pos - s.index;
      return {
        aPrime: [
          { ...s, removed: s.removed.slice(0, left) },
          {
            ...s,
            index: 0,
            insert: [],
            path: right,
            removed: s.removed.slice(left),
          },
        ],
        bPrime: [{ ...b, position: s.index + s.insert.length }],
      };
    }
    if (pathEquals(s.path, bPar)) {
      if (bIdx >= s.index && bIdx < sEnd) return tieFallback(s, b, sWins);
      return sEnd <= bIdx
        ? {
            aPrime: [s],
            bPrime: [{ ...b, path: [...bPar, Math.max(0, bIdx + delta)] }],
          }
        : { aPrime: [{ ...s, index: s.index + 1 }], bPrime: [b] };
    }
  } else {
    const prev = prevSib(b.path);
    if (pathEquals(s.path, prev)) {
      return {
        aPrime: [s],
        bPrime: [{ ...b, position: Math.max(0, b.position + delta) }],
      };
    }
    if (pathEquals(s.path, b.path)) {
      return {
        aPrime: [{ ...s, index: s.index + b.position, path: prev }],
        bPrime: [b],
      };
    }
    if (pathEquals(s.path, bPar)) {
      if (s.index === bIdx && !s.removed.length && s.insert.length) {
        return {
          aPrime: [s],
          bPrime: [
            {
              from: [...bPar, bIdx + s.insert.length],
              ...(b.root !== undefined ? { fromRoot: b.root } : {}),
              kind: 'moveNode',
              to: [...bPar, bIdx],
              ...(b.root !== undefined ? { toRoot: b.root } : {}),
            },
            b,
          ],
        };
      }
      if (sEnd <= bIdx - 1) {
        return {
          aPrime: [s],
          bPrime: [{ ...b, path: [...bPar, Math.max(1, bIdx + delta)] }],
        };
      }
      if (s.index > bIdx) {
        return { aPrime: [{ ...s, index: s.index - 1 }], bPrime: [b] };
      }
      return tieFallback(s, b, sWins);
    }
  }
  if (isInsideRemovedChild(s, b.root, b.path)) {
    return { aPrime: [applyRelativeStepToRemoved(s, b)], bPrime: [] };
  }
  return { aPrime: singleOverRemote(s, b), bPrime: singleOverRemote(b, s) };
}

export function transformMoveBoundary(
  m: MoveNodeStep,
  b: JoinNodesStep | SplitNodeStep,
  mWins: boolean
): PairOut {
  const mInS = moveTargetInS(m);
  const bParent = parentOf(b.path);
  const bIdx = lastIdx(b.path);
  const isSplit = b.kind === 'splitNode';
  const prev = isSplit ? b.path : prevSib(b.path);
  if (
    (m.fromRoot === b.root &&
      (pathEquals(m.from, b.path) || (!isSplit && pathEquals(m.from, prev)))) ||
    (!isSplit &&
      m.toRoot === b.root &&
      pathEquals(mInS.parent, bParent) &&
      mInS.gapIndex === bIdx)
  ) {
    return tieFallback(m, b, mWins);
  }
  if (m.fromRoot === b.root && pathIsAncestor(m.from, b.path)) {
    const mapped = mapAcrossMove(b.path, b.root, m);
    return {
      aPrime: [m],
      bPrime: mapped ? [withPathRoot(b, mapped.path, mapped.root)] : [],
    };
  }
  const fromIn = m.fromRoot === b.root && pathEquals(parentOf(m.from), prev);
  const toIn = m.toRoot === b.root && pathEquals(mInS.parent, prev);
  let nextPos = b.position;
  if (fromIn && (!isSplit || lastIdx(m.from) < b.position)) nextPos -= 1;
  if (toIn && (!isSplit || mInS.gapIndex < b.position)) nextPos += 1;
  const nf = mapPath(m.from, b, m.fromRoot);
  let np = mapPath(mInS.parent, b, m.toRoot);
  if (!nf || !np) {
    return isSplit && (fromIn || toIn)
      ? { aPrime: [], bPrime: [b] }
      : tieFallback(m, b, mWins);
  }
  let gap = mInS.gapIndex;
  if (isSplit && toIn && gap >= b.position) {
    np = nextSib(b.path);
    gap -= b.position;
  } else if (
    !isSplit &&
    m.toRoot === b.root &&
    pathEquals(mInS.parent, b.path)
  ) {
    gap += b.position;
  } else if (
    m.toRoot === b.root &&
    pathEquals(mInS.parent, bParent) &&
    gap > bIdx
  ) {
    gap += isSplit ? 1 : -1;
  }
  const mp = finishMove(nf, np, gap, m.fromRoot, m.toRoot);
  if (!mp) return tieFallback(m, b, mWins);
  const mapped = mapAcrossMove(b.path, b.root, m);
  return {
    aPrime: [mp],
    bPrime: mapped
      ? [
          withPathRoot(
            { ...b, position: Math.max(0, nextPos) },
            mapped.path,
            mapped.root
          ),
        ]
      : [],
  };
}

export function transformSplitSplit(
  a: SplitNodeStep,
  b: SplitNodeStep,
  aWins: boolean
): PairOut {
  if (a.root !== b.root) return { aPrime: [a], bPrime: [b] };
  if (pathEquals(a.path, b.path)) {
    const right = nextSib(a.path);
    if (a.position === b.position) {
      const d = diffRecord(
        aWins ? (b.props ?? {}) : (a.props ?? {}),
        aWins ? (a.props ?? {}) : (b.props ?? {})
      );
      if (!d) return { aPrime: [], bPrime: [] };
      const rec: Step = {
        kind: 'setProps',
        next: d.next,
        path: right,
        prev: d.prev,
        ...optRoot(a.root),
      };
      return aWins
        ? { aPrime: [rec], bPrime: [] }
        : { aPrime: [], bPrime: [rec] };
    }
    return a.position < b.position
      ? {
          aPrime: [a],
          bPrime: [{ ...b, path: right, position: b.position - a.position }],
        }
      : {
          aPrime: [{ ...a, path: right, position: a.position - b.position }],
          bPrime: [b],
        };
  }
  if (pathIsAncestor(b.path, a.path)) {
    const ci = a.path[b.path.length];
    return ci < b.position
      ? {
          aPrime: [a],
          bPrime: [
            a.path.length === b.path.length + 1
              ? { ...b, position: b.position + 1 }
              : b,
          ],
        }
      : {
          aPrime: [
            {
              ...a,
              path: [
                ...nextSib(b.path),
                ci - b.position,
                ...a.path.slice(b.path.length + 1),
              ],
            },
          ],
          bPrime: [b],
        };
  }
  if (pathIsAncestor(a.path, b.path)) {
    return flip(transformSplitSplit(b, a, !aWins));
  }
  return { aPrime: singleOverRemote(a, b), bPrime: singleOverRemote(b, a) };
}

export function transformJoinJoin(
  a: JoinNodesStep,
  b: JoinNodesStep,
  aWins: boolean
): PairOut {
  if (a.root !== b.root) return { aPrime: [a], bPrime: [b] };
  if (pathEquals(a.path, b.path)) return { aPrime: [], bPrime: [] };
  const aIdx = lastIdx(a.path);
  const bIdx = lastIdx(b.path);
  const aPrev = prevSib(a.path);
  const bPrev = prevSib(b.path);
  if (pathEquals(parentOf(a.path), parentOf(b.path))) {
    if (bIdx === aIdx + 1) {
      return {
        aPrime: [a],
        bPrime: [{ ...b, path: a.path, position: b.position + a.position }],
      };
    }
    if (aIdx === bIdx + 1) {
      return {
        aPrime: [{ ...a, path: b.path, position: a.position + b.position }],
        bPrime: [b],
      };
    }
  }
  if (pathIsAncestor(bPrev, a.path)) {
    return {
      aPrime: [a],
      bPrime: [
        a.path.length === bPrev.length + 1
          ? { ...b, position: Math.max(0, b.position - 1) }
          : b,
      ],
    };
  }
  if (pathIsAncestor(aPrev, b.path)) {
    return flip(transformJoinJoin(b, a, !aWins));
  }
  if (pathEquals(a.path, bPrev) || pathEquals(b.path, aPrev)) {
    return tieFallback(a, b, aWins);
  }
  return { aPrime: singleOverRemote(a, b), bPrime: singleOverRemote(b, a) };
}

export function transformJoinSplit(
  j: JoinNodesStep,
  sp: SplitNodeStep,
  jWins: boolean
): PairOut {
  if (j.root !== sp.root) return { aPrime: [j], bPrime: [sp] };
  const prev = prevSib(j.path);
  if (pathEquals(sp.path, j.path) || pathEquals(sp.path, prev)) {
    return tieFallback(j, sp, jWins);
  }
  if (pathIsAncestor(prev, sp.path)) {
    return {
      aPrime: [
        sp.path.length === prev.length + 1
          ? { ...j, position: j.position + 1 }
          : j,
      ],
      bPrime: [sp],
    };
  }
  if (pathIsAncestor(j.path, sp.path)) {
    return { aPrime: [j], bPrime: singleOverRemote(sp, j) };
  }
  if (pathIsAncestor(sp.path, j.path)) {
    if (j.path.length === sp.path.length + 1) {
      const ci = j.path[sp.path.length];
      if (ci === sp.position) return tieFallback(j, sp, jWins);
      return ci < sp.position
        ? {
            aPrime: [j],
            bPrime: [{ ...sp, position: Math.max(0, sp.position - 1) }],
          }
        : {
            aPrime: [{ ...j, path: [...nextSib(sp.path), ci - sp.position] }],
            bPrime: [sp],
          };
    }
    return { aPrime: singleOverRemote(j, sp), bPrime: [sp] };
  }
  return { aPrime: singleOverRemote(j, sp), bPrime: singleOverRemote(sp, j) };
}
