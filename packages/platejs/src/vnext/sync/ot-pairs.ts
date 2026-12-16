import {
  cloneValue,
  invertStep,
  mapPath,
  pathEquals,
  pathIsAncestor,
  type Step,
} from '../core';
import {
  applyRelativeStepToRemovedNode,
  lastIdx,
  mapPathAndRootAcrossMove,
  mapSingleRemoval,
  moveTargetInS,
  parentOf,
  transformSingleStepOverRemote,
  withPathAndRoot,
} from './ot-primitives';

type SpliceChildrenStep = Extract<Step, { kind: 'spliceChildren' }>;
type MoveNodeStep = Extract<Step, { kind: 'moveNode' }>;
type SplitNodeStep = Extract<Step, { kind: 'splitNode' }>;
type JoinNodesStep = Extract<Step, { kind: 'joinNodes' }>;

export function transformMoveOverMove(
  a: MoveNodeStep,
  b: MoveNodeStep,
  aWinsTie: boolean
): MoveNodeStep[] {
  const aInS = moveTargetInS(a);
  const bInS = moveTargetInS(b);

  const aPrimeFromRes = mapPathAndRootAcrossMove(a.from, a.fromRoot, b);
  if (!aPrimeFromRes) return [];
  const aPrimeFrom = aPrimeFromRes.path;
  const aPrimeFromRoot = aPrimeFromRes.root;

  const mappedParentRes = mapPathAndRootAcrossMove(aInS.parent, a.toRoot, b);
  if (!mappedParentRes) return [];
  const mappedParent = mappedParentRes.path;
  const mappedToRoot = mappedParentRes.root;

  let gapIdx = aInS.gapIndex;
  const bFromParent = parentOf(b.from);
  const bFromIdx = lastIdx(b.from);
  if (
    b.fromRoot === a.toRoot &&
    pathEquals(bFromParent, aInS.parent) &&
    bFromIdx < aInS.gapIndex
  ) {
    gapIdx -= 1;
  }
  if (
    b.toRoot === a.toRoot &&
    pathEquals(bInS.parent, aInS.parent) &&
    (bInS.gapIndex < aInS.gapIndex ||
      (bInS.gapIndex === aInS.gapIndex && !aWinsTie))
  ) {
    gapIdx += 1;
  }

  const finalParent = mapSingleRemoval(
    mappedParent,
    mappedToRoot,
    aPrimeFrom,
    aPrimeFromRoot
  );
  if (!finalParent) return [];

  let finalIdx = gapIdx;
  if (
    mappedToRoot === aPrimeFromRoot &&
    pathEquals(mappedParent, parentOf(aPrimeFrom)) &&
    lastIdx(aPrimeFrom) < gapIdx
  ) {
    finalIdx -= 1;
  }

  return [
    {
      from: aPrimeFrom,
      ...(aPrimeFromRoot !== undefined ? { fromRoot: aPrimeFromRoot } : {}),
      kind: 'moveNode',
      to: [...finalParent, Math.max(0, finalIdx)],
      ...(mappedToRoot !== undefined ? { toRoot: mappedToRoot } : {}),
    },
  ];
}

export function transformSpliceChildrenAgainstMove(
  splice: SpliceChildrenStep,
  move: MoveNodeStep,
  spliceWinsTie: boolean
): { readonly movePrime: Step[]; readonly splicePrime: Step[] } {
  const mInS = moveTargetInS(move);
  const sStart = splice.index;
  const sEnd = splice.index + splice.removed.length;
  const sDelta = splice.insert.length - splice.removed.length;

  // Move source removed by spliceChildren
  if (
    move.fromRoot === splice.root &&
    move.from.length > splice.path.length &&
    (splice.path.length === 0 || pathIsAncestor(splice.path, move.from))
  ) {
    const childIdx = move.from[splice.path.length];
    if (childIdx >= sStart && childIdx < sEnd) {
      if (move.from.length === splice.path.length + 1) {
        const localRemovedIdx = childIdx - sStart;
        const leftRem = splice.removed.slice(0, localRemovedIdx);
        const targetNode = splice.removed[localRemovedIdx];
        const rightRem = splice.removed.slice(localRemovedIdx + 1);
        const splicePrime: Step[] = [
          {
            index: lastIdx(move.to),
            insert: [],
            kind: 'spliceChildren',
            path: parentOf(move.to),
            removed: [cloneValue(targetNode)],
            ...(move.toRoot !== undefined ? { root: move.toRoot } : {}),
          },
        ];
        if (
          leftRem.length > 0 ||
          rightRem.length > 0 ||
          splice.insert.length > 0
        ) {
          // After `move` + Step 1 (which removes the moved node at `move.to`), the net
          // effect on `splice.path` is simply removing `childIdx`, so `leftRem` + `rightRem`
          // sit contiguously at `sStart`.
          splicePrime.push({
            index: sStart,
            insert: splice.insert,
            kind: 'spliceChildren',
            path: splice.path,
            removed: [...leftRem, ...rightRem],
            ...(splice.root !== undefined ? { root: splice.root } : {}),
          });
        }
        return { movePrime: [], splicePrime };
      }
      return spliceWinsTie
        ? { movePrime: [], splicePrime: [invertStep(move), splice] }
        : { movePrime: [invertStep(splice), move], splicePrime: [] };
    }
  }

  // Move destination parent removed by spliceChildren
  if (
    move.toRoot === splice.root &&
    mInS.parent.length > splice.path.length &&
    (splice.path.length === 0 || pathIsAncestor(splice.path, mInS.parent))
  ) {
    const destAncIdx = mInS.parent[splice.path.length];
    if (destAncIdx >= sStart && destAncIdx < sEnd) {
      return spliceWinsTie
        ? { movePrime: [], splicePrime: [invertStep(move), splice] }
        : { movePrime: [invertStep(splice), move], splicePrime: [] };
    }
  }

  const movePrimeFrom = mapPath(move.from, splice, move.fromRoot);
  const movePrimeParent = mapPath(mInS.parent, splice, move.toRoot);
  if (!movePrimeFrom || !movePrimeParent) {
    return spliceWinsTie
      ? { movePrime: [], splicePrime: [invertStep(move), splice] }
      : { movePrime: [invertStep(splice), move], splicePrime: [] };
  }

  // Exact boundary rules for both pure insertion (removed.length === 0) and replacement (removed.length > 0)
  let nextGap = mInS.gapIndex;
  if (move.toRoot === splice.root && pathEquals(mInS.parent, splice.path)) {
    if (splice.removed.length === 0) {
      if (
        mInS.gapIndex > sStart ||
        (mInS.gapIndex === sStart && spliceWinsTie)
      ) {
        nextGap += splice.insert.length;
      }
    } else if (mInS.gapIndex >= sEnd) {
      nextGap += sDelta;
    } else if (mInS.gapIndex > sStart) {
      nextGap = sStart + splice.insert.length;
    }
  }

  const finalMoveParent = mapSingleRemoval(
    movePrimeParent,
    move.toRoot,
    movePrimeFrom,
    move.fromRoot
  );
  if (!finalMoveParent) {
    return spliceWinsTie
      ? { movePrime: [], splicePrime: [invertStep(move), splice] }
      : { movePrime: [invertStep(splice), move], splicePrime: [] };
  }
  let finalMoveIdx = nextGap;
  if (
    move.toRoot === move.fromRoot &&
    pathEquals(movePrimeParent, parentOf(movePrimeFrom)) &&
    lastIdx(movePrimeFrom) < nextGap
  ) {
    finalMoveIdx -= 1;
  }

  const movePrime: MoveNodeStep = {
    from: movePrimeFrom,
    ...(move.fromRoot !== undefined ? { fromRoot: move.fromRoot } : {}),
    kind: 'moveNode',
    to: [...finalMoveParent, Math.max(0, finalMoveIdx)],
    ...(move.toRoot !== undefined ? { toRoot: move.toRoot } : {}),
  };

  const mappedSpliceRes = mapPathAndRootAcrossMove(
    splice.path,
    splice.root,
    move
  );
  if (!mappedSpliceRes) {
    return { movePrime: [movePrime], splicePrime: [] };
  }

  let nextSpliceIdx = splice.index;
  const moveFromParent = parentOf(move.from);
  const moveFromIdx = lastIdx(move.from);
  if (
    move.fromRoot === splice.root &&
    pathEquals(moveFromParent, splice.path) &&
    moveFromIdx < splice.index
  ) {
    nextSpliceIdx -= 1;
  }
  if (
    move.toRoot === splice.root &&
    pathEquals(mInS.parent, splice.path) &&
    (mInS.gapIndex < splice.index ||
      (mInS.gapIndex === splice.index &&
        (splice.removed.length > 0 || !spliceWinsTie)))
  ) {
    nextSpliceIdx += 1;
  }

  // If move inserts strictly inside splice's removed range [sStart, sEnd), split splicePrime around the moved node!
  if (
    move.toRoot === splice.root &&
    pathEquals(mInS.parent, splice.path) &&
    mInS.gapIndex > sStart &&
    mInS.gapIndex < sEnd
  ) {
    const k = mInS.gapIndex - sStart;
    const leftIdx = Math.max(0, nextSpliceIdx);
    const leftStep = withPathAndRoot(
      {
        ...splice,
        index: leftIdx,
        insert: splice.insert,
        removed: splice.removed.slice(0, k),
      },
      mappedSpliceRes.path,
      mappedSpliceRes.root
    );
    const rightStep = withPathAndRoot(
      {
        ...splice,
        index: leftIdx + splice.insert.length + 1,
        insert: [],
        removed: splice.removed.slice(k),
      },
      mappedSpliceRes.path,
      mappedSpliceRes.root
    );
    return {
      movePrime: [movePrime],
      splicePrime: [leftStep, rightStep],
    };
  }

  return {
    movePrime: [movePrime],
    splicePrime: [
      withPathAndRoot(
        { ...splice, index: Math.max(0, nextSpliceIdx) },
        mappedSpliceRes.path,
        mappedSpliceRes.root
      ),
    ],
  };
}

export function transformSpliceChildrenAgainstSplit(
  splice: SpliceChildrenStep,
  split: SplitNodeStep,
  spliceWinsTie = true
): { readonly splicePrime: Step[]; readonly splitPrime: Step[] } {
  if (splice.root !== split.root) {
    return { splicePrime: [splice], splitPrime: [split] };
  }
  const sStart = splice.index;
  const sEnd = splice.index + splice.removed.length;
  const sDelta = splice.insert.length - splice.removed.length;

  if (pathEquals(splice.path, split.path)) {
    const pos = split.position;
    const rightPath = [...parentOf(split.path), lastIdx(split.path) + 1];
    if (sEnd <= pos) {
      return {
        splicePrime: [splice],
        splitPrime: [{ ...split, position: Math.max(0, pos + sDelta) }],
      };
    }
    if (sStart >= pos) {
      return {
        splicePrime: [{ ...splice, index: sStart - pos, path: rightPath }],
        splitPrime: [split],
      };
    }
    const leftRemCount = pos - sStart;
    return {
      splicePrime: [
        {
          ...splice,
          index: sStart,
          insert: splice.insert,
          removed: splice.removed.slice(0, leftRemCount),
        },
        {
          ...splice,
          index: 0,
          insert: [],
          path: rightPath,
          removed: splice.removed.slice(leftRemCount),
        },
      ],
      splitPrime: [{ ...split, position: sStart + splice.insert.length }],
    };
  }

  const splitParent = parentOf(split.path);
  const splitIdx = lastIdx(split.path);
  if (pathEquals(splice.path, splitParent)) {
    if (splitIdx >= sStart && splitIdx < sEnd) {
      return spliceWinsTie
        ? { splicePrime: [invertStep(split), splice], splitPrime: [] }
        : { splicePrime: [], splitPrime: [invertStep(splice), split] };
    }
    if (sEnd <= splitIdx) {
      return {
        splicePrime: [splice],
        splitPrime: [
          { ...split, path: [...splitParent, Math.max(0, splitIdx + sDelta)] },
        ],
      };
    }
    return {
      splicePrime: [{ ...splice, index: splice.index + 1 }],
      splitPrime: [split],
    };
  }

  if (
    splice.removed.length > 0 &&
    split.path.length > splice.path.length &&
    (splice.path.length === 0 || pathIsAncestor(splice.path, split.path))
  ) {
    const ancIdx = split.path[splice.path.length];
    if (ancIdx >= sStart && ancIdx < sEnd) {
      return {
        splicePrime: [applyRelativeStepToRemovedNode(splice, split)],
        splitPrime: [],
      };
    }
  }

  return {
    splicePrime: transformSingleStepOverRemote(splice, split),
    splitPrime: transformSingleStepOverRemote(split, splice),
  };
}

export function transformSpliceChildrenAgainstJoin(
  splice: SpliceChildrenStep,
  join: JoinNodesStep,
  spliceWinsTie = true
): { readonly joinPrime: Step[]; readonly splicePrime: Step[] } {
  if (splice.root !== join.root) {
    return { joinPrime: [join], splicePrime: [splice] };
  }
  const joinParent = parentOf(join.path);
  const joinIdx = lastIdx(join.path);
  const prevPath = [...joinParent, joinIdx - 1];
  const sStart = splice.index;
  const sEnd = splice.index + splice.removed.length;
  const sDelta = splice.insert.length - splice.removed.length;

  if (pathEquals(splice.path, prevPath)) {
    return {
      joinPrime: [{ ...join, position: Math.max(0, join.position + sDelta) }],
      splicePrime: [splice],
    };
  }
  if (pathEquals(splice.path, join.path)) {
    return {
      joinPrime: [join],
      splicePrime: [
        { ...splice, index: splice.index + join.position, path: prevPath },
      ],
    };
  }
  if (pathEquals(splice.path, joinParent)) {
    if (
      sStart === joinIdx &&
      splice.removed.length === 0 &&
      splice.insert.length > 0
    ) {
      const insertCount = splice.insert.length;
      return {
        joinPrime: [
          {
            from: [...joinParent, joinIdx + insertCount],
            ...(join.root !== undefined ? { fromRoot: join.root } : {}),
            kind: 'moveNode',
            to: [...joinParent, joinIdx],
            ...(join.root !== undefined ? { toRoot: join.root } : {}),
          },
          join,
        ],
        splicePrime: [splice],
      };
    }
    if (sEnd <= joinIdx - 1) {
      return {
        joinPrime: [
          { ...join, path: [...joinParent, Math.max(1, joinIdx + sDelta)] },
        ],
        splicePrime: [splice],
      };
    }
    if (sStart > joinIdx) {
      return {
        joinPrime: [join],
        splicePrime: [{ ...splice, index: splice.index - 1 }],
      };
    }
    return spliceWinsTie
      ? { joinPrime: [], splicePrime: [invertStep(join), splice] }
      : { joinPrime: [invertStep(splice), join], splicePrime: [] };
  }

  if (
    splice.removed.length > 0 &&
    join.path.length > splice.path.length &&
    (splice.path.length === 0 || pathIsAncestor(splice.path, join.path))
  ) {
    const ancIdx = join.path[splice.path.length];
    if (ancIdx >= sStart && ancIdx < sEnd) {
      return {
        joinPrime: [],
        splicePrime: [applyRelativeStepToRemovedNode(splice, join)],
      };
    }
  }

  return {
    joinPrime: transformSingleStepOverRemote(join, splice),
    splicePrime: transformSingleStepOverRemote(splice, join),
  };
}

export function transformSplitOverSplit(
  a: SplitNodeStep,
  b: SplitNodeStep,
  aWinsTie: boolean
): { readonly aPrime: Step[]; readonly bPrime: Step[] } {
  if (a.root !== b.root) return { aPrime: [a], bPrime: [b] };

  if (pathEquals(a.path, b.path)) {
    const rightPath = [...parentOf(a.path), lastIdx(a.path) + 1];
    if (a.position === b.position) {
      const aProps = a.props ?? {};
      const bProps = b.props ?? {};
      const propKeys = new Set([
        ...Object.keys(aProps),
        ...Object.keys(bProps),
      ]);
      const prevOut: Record<string, unknown> = {};
      const nextOut: Record<string, unknown> = {};
      let diff = false;
      for (const k of propKeys) {
        const av = Object.hasOwn(aProps, k) ? aProps[k] : undefined;
        const bv = Object.hasOwn(bProps, k) ? bProps[k] : undefined;
        if (JSON.stringify(av) !== JSON.stringify(bv)) {
          diff = true;
          if (aWinsTie) {
            prevOut[k] = bv;
            nextOut[k] = av;
          } else {
            prevOut[k] = av;
            nextOut[k] = bv;
          }
        }
      }
      if (!diff) return { aPrime: [], bPrime: [] };
      const reconcile: Step = {
        kind: 'setProps',
        next: nextOut,
        path: rightPath,
        prev: prevOut,
        ...(a.root !== undefined ? { root: a.root } : {}),
      };
      return aWinsTie
        ? { aPrime: [reconcile], bPrime: [] }
        : { aPrime: [], bPrime: [reconcile] };
    }
    if (a.position < b.position) {
      return {
        aPrime: [a],
        bPrime: [{ ...b, path: rightPath, position: b.position - a.position }],
      };
    }
    return {
      aPrime: [{ ...a, path: rightPath, position: a.position - b.position }],
      bPrime: [b],
    };
  }

  if (pathIsAncestor(b.path, a.path)) {
    const childIdx = a.path[b.path.length];
    const isDirectChild = a.path.length === b.path.length + 1;
    if (childIdx < b.position) {
      return {
        aPrime: [a],
        bPrime: [isDirectChild ? { ...b, position: b.position + 1 } : b],
      };
    }
    const rightParent = [...parentOf(b.path), lastIdx(b.path) + 1];
    return {
      aPrime: [
        {
          ...a,
          path: [
            ...rightParent,
            childIdx - b.position,
            ...a.path.slice(b.path.length + 1),
          ],
        },
      ],
      bPrime: [b],
    };
  }

  if (pathIsAncestor(a.path, b.path)) {
    const flipped = transformSplitOverSplit(b, a, !aWinsTie);
    return { aPrime: flipped.bPrime, bPrime: flipped.aPrime };
  }

  return {
    aPrime: transformSingleStepOverRemote(a, b),
    bPrime: transformSingleStepOverRemote(b, a),
  };
}

export function transformMoveAgainstSplit(
  move: MoveNodeStep,
  split: SplitNodeStep,
  moveWinsTie: boolean
): { readonly movePrime: Step[]; readonly splitPrime: Step[] } {
  const mInS = moveTargetInS(move);
  const splitParent = parentOf(split.path);
  const splitIdx = lastIdx(split.path);

  if (move.fromRoot === split.root && pathEquals(move.from, split.path)) {
    return moveWinsTie
      ? { movePrime: [invertStep(split), move], splitPrime: [] }
      : { movePrime: [], splitPrime: [invertStep(move), split] };
  }

  if (move.fromRoot === split.root && pathIsAncestor(move.from, split.path)) {
    const mapped = mapPathAndRootAcrossMove(split.path, split.root, move);
    return {
      movePrime: [move],
      splitPrime: mapped
        ? [withPathAndRoot(split, mapped.path, mapped.root)]
        : [],
    };
  }

  const fromInSplit =
    move.fromRoot === split.root && pathEquals(parentOf(move.from), split.path);
  const toInSplit =
    move.toRoot === split.root && pathEquals(mInS.parent, split.path);

  if (fromInSplit || toInSplit) {
    let nextSplitPos = split.position;
    if (fromInSplit && lastIdx(move.from) < split.position) nextSplitPos -= 1;
    if (toInSplit && mInS.gapIndex < split.position) nextSplitPos += 1;

    const splitRightPath = [...splitParent, splitIdx + 1];
    const nextFrom = mapPath(move.from, split, move.fromRoot);
    if (!nextFrom) return { movePrime: [], splitPrime: [split] };

    let nextToParent = mapPath(mInS.parent, split, move.toRoot);
    let nextToIdx = mInS.gapIndex;
    if (toInSplit && mInS.gapIndex >= split.position) {
      nextToParent = splitRightPath;
      nextToIdx = mInS.gapIndex - split.position;
    } else if (
      move.toRoot === split.root &&
      pathEquals(mInS.parent, splitParent) &&
      mInS.gapIndex > splitIdx
    ) {
      nextToIdx += 1;
    }
    if (!nextToParent) return { movePrime: [], splitPrime: [split] };

    const finalParent = mapSingleRemoval(
      nextToParent,
      move.toRoot,
      nextFrom,
      move.fromRoot
    );
    if (!finalParent) {
      return moveWinsTie
        ? { movePrime: [invertStep(split), move], splitPrime: [] }
        : { movePrime: [], splitPrime: [invertStep(move), split] };
    }
    if (
      move.toRoot === move.fromRoot &&
      pathEquals(nextToParent, parentOf(nextFrom)) &&
      lastIdx(nextFrom) < nextToIdx
    ) {
      nextToIdx -= 1;
    }
    const splitMappedInBranch = mapPathAndRootAcrossMove(
      split.path,
      split.root,
      move
    );
    return {
      movePrime: [
        {
          from: nextFrom,
          ...(move.fromRoot !== undefined ? { fromRoot: move.fromRoot } : {}),
          kind: 'moveNode',
          to: [...finalParent, Math.max(0, nextToIdx)],
          ...(move.toRoot !== undefined ? { toRoot: move.toRoot } : {}),
        },
      ],
      splitPrime: splitMappedInBranch
        ? [
            withPathAndRoot(
              { ...split, position: Math.max(0, nextSplitPos) },
              splitMappedInBranch.path,
              splitMappedInBranch.root
            ),
          ]
        : [],
    };
  }

  const splitMapped = mapPathAndRootAcrossMove(split.path, split.root, move);
  const moveFromMapped = mapPath(move.from, split, move.fromRoot);
  const moveParentMapped = mapPath(mInS.parent, split, move.toRoot);
  if (!moveFromMapped || !moveParentMapped) {
    return moveWinsTie
      ? { movePrime: [invertStep(split), move], splitPrime: [] }
      : { movePrime: [], splitPrime: [invertStep(move), split] };
  }
  let gap = mInS.gapIndex;
  if (
    move.toRoot === split.root &&
    pathEquals(mInS.parent, splitParent) &&
    mInS.gapIndex > splitIdx
  ) {
    gap += 1;
  }
  const finalParent = mapSingleRemoval(
    moveParentMapped,
    move.toRoot,
    moveFromMapped,
    move.fromRoot
  );
  if (!finalParent) {
    return moveWinsTie
      ? { movePrime: [invertStep(split), move], splitPrime: [] }
      : { movePrime: [], splitPrime: [invertStep(move), split] };
  }
  if (
    move.toRoot === move.fromRoot &&
    pathEquals(moveParentMapped, parentOf(moveFromMapped)) &&
    lastIdx(moveFromMapped) < gap
  ) {
    gap -= 1;
  }
  return {
    movePrime: [
      {
        from: moveFromMapped,
        ...(move.fromRoot !== undefined ? { fromRoot: move.fromRoot } : {}),
        kind: 'moveNode',
        to: [...finalParent, Math.max(0, gap)],
        ...(move.toRoot !== undefined ? { toRoot: move.toRoot } : {}),
      },
    ],
    splitPrime: splitMapped
      ? [withPathAndRoot(split, splitMapped.path, splitMapped.root)]
      : [],
  };
}

export function transformMoveAgainstJoin(
  move: MoveNodeStep,
  join: JoinNodesStep,
  moveWinsTie: boolean
): { readonly joinPrime: Step[]; readonly movePrime: Step[] } {
  const mInS = moveTargetInS(move);
  const joinParent = parentOf(join.path);
  const joinIdx = lastIdx(join.path);
  const prevPath = [...joinParent, joinIdx - 1];

  const touchesJoinedNode =
    move.fromRoot === join.root &&
    (pathEquals(move.from, join.path) || pathEquals(move.from, prevPath));
  const insertsBetween =
    move.toRoot === join.root &&
    pathEquals(mInS.parent, joinParent) &&
    mInS.gapIndex === joinIdx;
  if (touchesJoinedNode || insertsBetween) {
    return moveWinsTie
      ? { joinPrime: [], movePrime: [invertStep(join), move] }
      : { joinPrime: [invertStep(move), join], movePrime: [] };
  }

  if (move.fromRoot === join.root && pathIsAncestor(move.from, join.path)) {
    const mapped = mapPathAndRootAcrossMove(join.path, join.root, move);
    return {
      joinPrime: mapped
        ? [withPathAndRoot(join, mapped.path, mapped.root)]
        : [],
      movePrime: [move],
    };
  }

  let nextJoinPos = join.position;
  if (
    move.fromRoot === join.root &&
    pathEquals(parentOf(move.from), prevPath)
  ) {
    nextJoinPos -= 1;
  }
  if (move.toRoot === join.root && pathEquals(mInS.parent, prevPath)) {
    nextJoinPos += 1;
  }

  const joinMapped = mapPathAndRootAcrossMove(join.path, join.root, move);
  const moveFromMapped = mapPath(move.from, join, move.fromRoot);
  const moveParentMapped = mapPath(mInS.parent, join, move.toRoot);
  if (!moveFromMapped || !moveParentMapped) {
    return moveWinsTie
      ? { joinPrime: [], movePrime: [invertStep(join), move] }
      : { joinPrime: [invertStep(move), join], movePrime: [] };
  }
  let gap = mInS.gapIndex;
  if (move.toRoot === join.root && pathEquals(mInS.parent, join.path)) {
    gap += join.position;
  } else if (
    move.toRoot === join.root &&
    pathEquals(mInS.parent, joinParent) &&
    mInS.gapIndex > joinIdx
  ) {
    gap -= 1;
  }
  const finalParent = mapSingleRemoval(
    moveParentMapped,
    move.toRoot,
    moveFromMapped,
    move.fromRoot
  );
  if (!finalParent) {
    return moveWinsTie
      ? { joinPrime: [], movePrime: [invertStep(join), move] }
      : { joinPrime: [invertStep(move), join], movePrime: [] };
  }
  if (
    move.toRoot === move.fromRoot &&
    pathEquals(moveParentMapped, parentOf(moveFromMapped)) &&
    lastIdx(moveFromMapped) < gap
  ) {
    gap -= 1;
  }
  return {
    joinPrime: joinMapped
      ? [
          withPathAndRoot(
            { ...join, position: Math.max(0, nextJoinPos) },
            joinMapped.path,
            joinMapped.root
          ),
        ]
      : [],
    movePrime: [
      {
        from: moveFromMapped,
        ...(move.fromRoot !== undefined ? { fromRoot: move.fromRoot } : {}),
        kind: 'moveNode',
        to: [...finalParent, Math.max(0, gap)],
        ...(move.toRoot !== undefined ? { toRoot: move.toRoot } : {}),
      },
    ],
  };
}
