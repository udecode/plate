import {
  applyStepsToValue,
  cloneValue,
  type Descendant,
  type DocumentValue,
  invertStep,
  invertSteps,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  mapPath,
  mapPoint,
  type Path,
  pathEquals,
  pathIsAncestor,
  sameValue,
  type Step,
  transformSpliceInterval,
  transformTextSplice,
} from '../core';
import {
  applyOp,
  applyOps,
  asNodeId,
  classifyMarkBoundary,
  createOpDoc,
  findNode,
  type NodeId,
  type Op,
  type OpDoc,
  prevGap,
  resolveChildId,
  resolveIdAtPath,
  transformOpLists,
} from '../core/op';
import {
  appendComposedSteps,
  composeMarkModifications,
  composeStepLists,
  diffMarkRecords,
  invertMarkModifications,
  type MarkModification,
  markModificationsToPatch,
  setValuedMarkElementKey,
  transformMarkModifications,
} from './ot-marks';
import type { WireEnvelopeV4 } from './wire';

/** Optional deterministic correction hook applied to committed steps on client and server. */
export type SymmetricCorrectionFn = (
  steps: readonly Step[],
  envelope: WireEnvelopeV4
) => readonly Step[];

export {
  appendComposedSteps,
  composeMarkModifications,
  composeStepLists,
  diffMarkRecords,
  invertMarkModifications,
  type MarkModification,
  markModificationsToPatch,
  transformMarkModifications,
};

type SpliceChildrenStep = Extract<Step, { kind: 'spliceChildren' }>;
type MoveNodeStep = Extract<Step, { kind: 'moveNode' }>;
type SplitNodeStep = Extract<Step, { kind: 'splitNode' }>;
type JoinNodesStep = Extract<Step, { kind: 'joinNodes' }>;
type SpliceTextStep = Extract<Step, { kind: 'spliceText' }>;
type PairOut = { readonly aPrime: Step[]; readonly bPrime: Step[] };
type TieBreak = boolean | 'pending';

/** Peritext boundary attachment classification for a mark key. */
export type PeritextMarkBoundary = 'bounded' | 'expanding';

/** Classifies whether a mark key is bounded or expanding under Peritext boundary rules. */
export function classifyPeritextMarkBoundary(
  key: string,
  affinityMode?: string
): PeritextMarkBoundary {
  if (affinityMode === 'hard' || affinityMode === 'outward') return 'bounded';
  if (affinityMode === 'directional') return 'expanding';
  return classifyMarkBoundary(key);
}

/** Returns the Peritext end-boundary attachment side (`'after'` or `'before'`) for a mark key. */
export const peritextEndAttachment = (
  key: string,
  affinityMode?: string
): 'after' | 'before' =>
  classifyPeritextMarkBoundary(key, affinityMode) === 'bounded'
    ? 'after'
    : 'before';

const parentOf = (p: Path): Path => p.slice(0, -1);
const lastIdx = (p: Path): number => p.at(-1) ?? 0;
const nextSib = (p: Path): Path => [...parentOf(p), lastIdx(p) + 1];
const prevSib = (p: Path): Path => [...parentOf(p), lastIdx(p) - 1];
const flip = (r: PairOut): PairOut => ({ aPrime: r.bPrime, bPrime: r.aPrime });
const optRoot = (r?: string) => (r !== undefined ? { root: r } : {});
const tieFallback = (a: Step, b: Step, aWins: boolean): PairOut =>
  aWins
    ? { aPrime: [invertStep(b), a], bPrime: [] }
    : { aPrime: [], bPrime: [invertStep(a), b] };

function shiftRemoval(
  path: Path,
  pathRoot: string | undefined,
  removed: Path,
  removedRoot: string | undefined,
  dir: 1 | -1
): Path | null {
  if (pathRoot !== removedRoot || !removed.length) return path;
  if (
    dir === -1 &&
    (pathEquals(path, removed) || pathIsAncestor(removed, path))
  ) {
    return null;
  }
  const pLen = removed.length - 1;
  if (path.length <= pLen) return path;
  for (let i = 0; i < pLen; i += 1) if (path[i] !== removed[i]) return path;
  if (dir === 1 ? path[pLen] >= removed[pLen] : path[pLen] > removed[pLen]) {
    const out = path.slice();
    out[pLen] += dir;
    return out;
  }
  return path;
}

function moveTargetInS(move: MoveNodeStep) {
  const postIdx = lastIdx(move.to);
  const parent =
    shiftRemoval(parentOf(move.to), move.toRoot, move.from, move.fromRoot, 1) ??
    parentOf(move.to);
  const gapIndex =
    move.toRoot === move.fromRoot &&
    pathEquals(parent, parentOf(move.from)) &&
    lastIdx(move.from) < postIdx
      ? postIdx + 1
      : postIdx;
  return { gapIndex, parent };
}

function mapAcrossMove(
  path: Path,
  root: string | undefined,
  move: MoveNodeStep
): { readonly path: Path; readonly root: string | undefined } | null {
  const mapped = mapPath(path, move, root);
  if (!mapped) return null;
  const moved =
    root === move.fromRoot &&
    (pathEquals(path, move.from) || pathIsAncestor(move.from, path));
  return { path: mapped, root: moved ? move.toRoot : root };
}

function withPathRoot<T extends Step>(
  step: T,
  path: Path,
  root: string | undefined
): T {
  const copy: Record<string, unknown> = {
    ...(step as Record<string, unknown>),
    path,
  };
  if (root === undefined) delete copy.root;
  else copy.root = root;
  return copy as T;
}

const isInsideRemovedChild = (
  s: SpliceChildrenStep,
  root: string | undefined,
  path: Path,
  minExtraDepth = 1
): boolean =>
  Boolean(
    s.removed.length &&
    root === s.root &&
    path.length >= s.path.length + minExtraDepth &&
    (!s.path.length || pathIsAncestor(s.path, path)) &&
    path[s.path.length] >= s.index &&
    path[s.path.length] < s.index + s.removed.length
  );

function applyRelativeStepToRemoved(
  splice: SpliceChildrenStep,
  remote: Step
): SpliceChildrenStep {
  if (
    !('path' in remote) ||
    !Array.isArray(remote.path) ||
    !isInsideRemovedChild(splice, remote.root, remote.path)
  ) {
    return splice;
  }
  const localIdx = remote.path[splice.path.length] - splice.index;
  try {
    const updated = applyStepsToValue(
      { children: [cloneValue(splice.removed[localIdx])] },
      [
        withPathRoot(
          remote,
          [0, ...remote.path.slice(splice.path.length + 1)],
          undefined
        ),
      ]
    ).children[0];
    if (updated) {
      return {
        ...splice,
        removed: splice.removed.map((n, i) => (i === localIdx ? updated : n)),
      };
    }
  } catch {
    // Keep original removed node when speculative apply fails.
  }
  return splice;
}

/** Transforms two concurrent spliceChildren steps targeting the same parent path. */
export function transformChildrenSplice(
  local: SpliceChildrenStep,
  remote: SpliceChildrenStep,
  localWinsTie: boolean
): SpliceChildrenStep[] {
  return transformSpliceInterval(
    local.index,
    local.removed.length,
    local.insert.length,
    remote.index,
    remote.removed.length,
    remote.insert.length,
    localWinsTie
  ).map((op) => ({
    ...local,
    index: op.offset,
    insert: op.insertCount ? local.insert : [],
    removed: local.removed.slice(
      op.removedOffset,
      op.removedOffset + op.removeCount
    ),
  }));
}

/** Delegates concurrent container `moveNode` / `spliceChildren` pairs to `core/op.ts`. */
function transformContainerPairViaOp(
  a: MoveNodeStep | SpliceChildrenStep,
  b: MoveNodeStep | SpliceChildrenStep,
  aWinsTie: boolean
): PairOut {
  const isNested = (s: SpliceChildrenStep, m: MoveNodeStep) =>
    isInsideRemovedChild(s, m.fromRoot, m.from, 2) ||
    isInsideRemovedChild(s, m.toRoot, moveTargetInS(m).parent, 1);
  if (
    (a.kind === 'spliceChildren' && b.kind === 'moveNode' && isNested(a, b)) ||
    (a.kind === 'moveNode' && b.kind === 'spliceChildren' && isNested(b, a))
  ) {
    return tieFallback(a, b, aWinsTie);
  }

  const roots = [
    ...new Set(
      [a, b].flatMap((s) =>
        s.kind === 'spliceChildren'
          ? [s.root ?? '']
          : [s.fromRoot ?? '', s.toRoot ?? '']
      )
    ),
  ].sort();
  const rIdx = (r?: string) => roots.indexOf(r ?? '');
  const rName = (i: number) => (roots[i] === '' ? undefined : roots[i]);

  type Box = { children: Box[]; id: NodeId; kind: 'container'; type: string };
  let nid = 0;
  const mkBox = (): Box => ({
    children: [],
    id: asNodeId(`n${(nid += 1)}`),
    kind: 'container',
    type: 'box',
  });
  const rootNodes: Box[] = roots.map((_, i) => ({
    children: [],
    id: asNodeId(`r${i}`),
    kind: 'container',
    type: 'root',
  }));
  const ensure = (root: string | undefined, path: Path, minLen: number) => {
    let cur = rootNodes[rIdx(root)];
    for (const i of path) {
      while (cur.children.length <= i) cur.children.push(mkBox());
      cur = cur.children[i];
    }
    while (cur.children.length < minLen) cur.children.push(mkBox());
    return cur;
  };

  const payloads = new Map<NodeId, Descendant>();
  for (const s of [a, b]) {
    if (s.kind === 'spliceChildren') {
      const p = ensure(s.root, s.path, s.index + s.removed.length);
      for (let i = 0; i < s.removed.length; i += 1) {
        payloads.set(p.children[s.index + i].id, s.removed[i]);
      }
    } else {
      ensure(s.fromRoot, parentOf(s.from), lastIdx(s.from) + 1);
      const t = moveTargetInS(s);
      ensure(s.toRoot, t.parent, t.gapIndex);
    }
  }

  const baseDoc: OpDoc = createOpDoc(rootNodes, 0);
  const toOps = (s: MoveNodeStep | SpliceChildrenStep): Op[] => {
    if (s.kind === 'spliceChildren') {
      const ops: Op[] = [];
      let cur = baseDoc;
      const pid = resolveIdAtPath(cur, [rIdx(s.root), ...s.path]);
      if (!pid) return [];
      for (let i = s.removed.length - 1; i >= 0; i -= 1) {
        const pl = findNode(cur, pid);
        if (pl?.node.kind !== 'container') break;
        const rid = resolveChildId(pl.node, pid, s.index + i);
        const rl = findNode(cur, rid);
        if (!rl) break;
        const op: Op = {
          id: rid,
          type: 'remove',
          was: { gap: prevGap(cur, rid), node: rl.node },
        };
        ops.push(op);
        cur = applyOp(cur, op);
      }
      if (s.insert.length) {
        const pl = findNode(cur, pid);
        if (pl?.node.kind === 'container') {
          ops.push({
            nodes: s.insert.map((d) => {
              const box = mkBox();
              payloads.set(box.id, d);
              return box;
            }),
            to: {
              after:
                s.index > 0 ? resolveChildId(pl.node, pid, s.index - 1) : null,
              parent: pid,
            },
            type: 'insert',
          });
        }
      }
      return ops;
    }
    const id = resolveIdAtPath(baseDoc, [rIdx(s.fromRoot), ...s.from]);
    const loc = id ? findNode(baseDoc, id) : null;
    if (!id || !loc) return [];
    const from = prevGap(baseDoc, id);
    const afterRem = applyOp(baseDoc, {
      id,
      type: 'remove',
      was: { gap: from, node: loc.node },
    });
    const tpid = resolveIdAtPath(afterRem, [rIdx(s.toRoot), ...parentOf(s.to)]);
    const tpl = tpid ? findNode(afterRem, tpid) : null;
    if (!tpid || tpl?.node.kind !== 'container') return [];
    const tIdx = lastIdx(s.to);
    const after = tIdx > 0 ? resolveChildId(tpl.node, tpid, tIdx - 1) : null;
    return tpid === from.parent && after === from.after
      ? []
      : [{ from, id, to: { after, parent: tpid }, type: 'move' }];
  };

  const aOps = toOps(a);
  const bOps = toOps(b);
  const [aOpsP, bOpsP] = transformOpLists(aOps, bOps, baseDoc, aWinsTie);

  const toSteps = (start: OpDoc, ops: readonly Op[]): Step[] => {
    let cur = start;
    const out: Step[] = [];
    for (const op of ops) {
      const next = applyOp(cur, op);
      if (op.type === 'move') {
        const bLoc = findNode(cur, op.id);
        const aLoc = findNode(next, op.id);
        if (bLoc && aLoc && !pathEquals(bLoc.path, aLoc.path)) {
          const fr = rName(bLoc.path[0]);
          const tr = rName(aLoc.path[0]);
          out.push({
            from: bLoc.path.slice(1),
            ...(fr !== undefined ? { fromRoot: fr } : {}),
            kind: 'moveNode',
            to: aLoc.path.slice(1),
            ...(tr !== undefined ? { toRoot: tr } : {}),
          });
        }
      } else if (op.type === 'remove') {
        const loc = findNode(cur, op.id);
        const desc = payloads.get(op.id);
        if (loc && desc !== undefined) {
          const root = rName(loc.path[0]);
          const path = loc.path.slice(1, -1);
          const prev = out.at(-1);
          if (
            prev?.kind === 'spliceChildren' &&
            !prev.insert.length &&
            prev.root === root &&
            pathEquals(prev.path, path) &&
            loc.index + 1 === prev.index
          ) {
            out[out.length - 1] = {
              ...prev,
              index: loc.index,
              removed: [cloneValue(desc), ...prev.removed],
            };
          } else {
            out.push({
              index: loc.index,
              insert: [],
              kind: 'spliceChildren',
              path,
              removed: [cloneValue(desc)],
              ...optRoot(root),
            });
          }
        }
      } else if (op.type === 'insert' && op.nodes.length) {
        const pl = findNode(cur, op.to.parent);
        if (pl?.node.kind === 'container') {
          let index = 0;
          if (op.to.after !== null) {
            for (let i = 0; i < pl.node.children.length; i += 1) {
              if (resolveChildId(pl.node, pl.id, i) === op.to.after) {
                index = i + 1;
                break;
              }
            }
          }
          const root = rName(pl.path[0]);
          const path = pl.path.slice(1);
          const ins = op.nodes
            .map((n) => (n.id ? payloads.get(n.id) : undefined))
            .filter((d): d is Descendant => d !== undefined)
            .map((d) => cloneValue(d));
          const prev = out.at(-1);
          if (
            prev?.kind === 'spliceChildren' &&
            !prev.insert.length &&
            prev.root === root &&
            pathEquals(prev.path, path) &&
            prev.index === index
          ) {
            out[out.length - 1] = { ...prev, insert: ins };
          } else if (ins.length) {
            out.push({
              index,
              insert: ins,
              kind: 'spliceChildren',
              path,
              removed: [],
              ...optRoot(root),
            });
          }
        }
      }
      cur = next;
    }
    return out;
  };

  return {
    aPrime: toSteps(applyOps(baseDoc, bOps), aOpsP),
    bPrime: toSteps(applyOps(baseDoc, aOps), bOpsP),
  };
}

function finishMove(
  from: Path,
  toParent: Path,
  gap: number,
  fromRoot: string | undefined,
  toRoot: string | undefined
): MoveNodeStep | null {
  const finalParent = shiftRemoval(toParent, toRoot, from, fromRoot, -1);
  if (!finalParent) return null;
  const idx =
    toRoot === fromRoot &&
    pathEquals(toParent, parentOf(from)) &&
    lastIdx(from) < gap
      ? gap - 1
      : gap;
  return {
    from,
    ...(fromRoot !== undefined ? { fromRoot } : {}),
    kind: 'moveNode',
    to: [...finalParent, Math.max(0, idx)],
    ...(toRoot !== undefined ? { toRoot } : {}),
  };
}

function transformSpliceBoundary(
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

function transformMoveBoundary(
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

function transformSplitSplit(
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

function transformJoinJoin(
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

function transformJoinSplit(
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

function singleOverRemote(step: Step, remote: Step): Step[] {
  if (
    remote.kind === 'setSelection' ||
    remote.kind === 'setMeta' ||
    remote.kind === 'recordOp'
  ) {
    return [step];
  }
  if (step.kind === 'recordOp') {
    if (
      step.collection === 'suggestions' &&
      step.next &&
      typeof step.next === 'object' &&
      !Array.isArray(step.next)
    ) {
      const rec = step.next as Record<string, unknown>;
      if (Array.isArray(rec.path) && typeof rec.offset === 'number') {
        const curRoot = typeof rec.root === 'string' ? rec.root : undefined;
        const curPath = rec.path as Path;
        if (remote.kind === 'rootOp') {
          return curRoot !== remote.root
            ? [step]
            : step.prev === undefined
              ? []
              : [{ ...step, next: undefined }];
        }
        const mapped = mapPoint(
          { offset: rec.offset, path: curPath },
          remote,
          curRoot
        );
        if (!mapped) {
          return step.prev === undefined ? [] : [{ ...step, next: undefined }];
        }
        const nextRoot =
          remote.kind === 'moveNode' &&
          remote.fromRoot === curRoot &&
          remote.fromRoot !== remote.toRoot &&
          (pathEquals(curPath, remote.from) ||
            pathIsAncestor(remote.from, curPath))
            ? remote.toRoot
            : curRoot;
        if (
          !pathEquals(mapped.path, curPath) ||
          mapped.offset !== rec.offset ||
          nextRoot !== curRoot
        ) {
          const nextRec: Record<string, unknown> = {
            ...rec,
            offset: mapped.offset,
            path: mapped.path,
          };
          if (nextRoot === undefined) delete nextRec.root;
          else nextRec.root = nextRoot;
          return [{ ...step, next: nextRec }];
        }
      }
    }
    return [step];
  }
  if (remote.kind === 'rootOp') {
    return step.kind === 'moveNode'
      ? step.fromRoot === remote.root || step.toRoot === remote.root
        ? []
        : [step]
      : ('root' in step ? step.root : undefined) === remote.root
        ? []
        : [step];
  }
  if (remote.kind === 'moveNode') {
    if (!('path' in step)) return [step];
    const m = mapAcrossMove(step.path, step.root, remote);
    return m ? [withPathRoot(step, m.path, m.root)] : [];
  }
  if (step.kind === 'moveNode') {
    const nf = mapPath(step.from, remote, step.fromRoot);
    const nt = mapPath(step.to, remote, step.toRoot);
    return nf && nt ? [{ ...step, from: nf, to: nt }] : [];
  }
  if (!('path' in step)) return [step];
  if (
    (step.kind === 'setLeafMarks' || step.kind === 'setProps') &&
    remote.kind === 'joinNodes' &&
    remote.root === step.root &&
    pathEquals(remote.path, step.path)
  ) {
    return [];
  }
  const mapped = mapPath(step.path, remote, step.root);
  if (!mapped) return [];

  if (step.kind === 'spliceText') {
    if (
      remote.kind === 'splitNode' &&
      remote.root === step.root &&
      pathEquals(remote.path, step.path)
    ) {
      const sPos = remote.position;
      const start = step.offset;
      const right = nextSib(step.path);
      if (start + step.removed.length <= sPos) return [step];
      if (start >= sPos) {
        return [{ ...step, offset: start - sPos, path: right }];
      }
      const left = sPos - start;
      return [
        { ...step, removed: step.removed.slice(0, left) },
        {
          ...step,
          insert: '',
          offset: 0,
          path: right,
          removed: step.removed.slice(left),
        },
      ];
    }
    if (
      remote.kind === 'joinNodes' &&
      remote.root === step.root &&
      pathEquals(remote.path, step.path)
    ) {
      return [
        {
          ...step,
          offset: step.offset + remote.position,
          path: prevSib(step.path),
        },
      ];
    }
    return pathEquals(mapped, step.path) ? [step] : [{ ...step, path: mapped }];
  }
  if (
    step.kind === 'splitNode' &&
    remote.kind === 'spliceText' &&
    remote.root === step.root &&
    pathEquals(remote.path, step.path)
  ) {
    const end = remote.offset + remote.removed.length;
    const pos =
      step.position >= end
        ? step.position + remote.insert.length - remote.removed.length
        : step.position > remote.offset
          ? remote.offset + remote.insert.length
          : step.position;
    return [{ ...step, path: mapped, position: Math.max(0, pos) }];
  }
  if (
    step.kind === 'joinNodes' &&
    remote.kind === 'spliceText' &&
    remote.root === step.root &&
    pathEquals(remote.path, prevSib(step.path))
  ) {
    return [
      {
        ...step,
        path: mapped,
        position: Math.max(
          0,
          step.position + remote.insert.length - remote.removed.length
        ),
      },
    ];
  }
  if (step.kind === 'spliceChildren') {
    return [{ ...applyRelativeStepToRemoved(step, remote), path: mapped }];
  }
  return [{ ...step, path: mapped }];
}

const isPrimArr = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) &&
  v.every(
    (x) =>
      x === null ||
      x === undefined ||
      typeof x === 'number' ||
      typeof x === 'string' ||
      typeof x === 'boolean'
  );
const primArrEq = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

function toAuthoredEntries(value: unknown) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const out: Array<{
    readonly id: string;
    readonly mark: Readonly<Record<string, unknown>>;
  }> = [];
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      typeof (item as Record<string, unknown>).kind !== 'string'
    ) {
      return null;
    }
    const r = item as Readonly<Record<string, unknown>>;
    const id =
      typeof r.change === 'string' && r.change
        ? r.change
        : typeof r.id === 'string' && r.id
          ? r.id
          : null;
    if (!id) return null;
    out.push({ id, mark: r });
  }
  return out;
}

function mergeAuthoredPropLists(
  aBaseRaw: unknown,
  aValRaw: unknown,
  bBaseRaw: unknown,
  bValRaw: unknown,
  aWins: boolean
) {
  const aB = toAuthoredEntries(aBaseRaw);
  const aV = toAuthoredEntries(aValRaw);
  const bB = toAuthoredEntries(bBaseRaw);
  const bV = toAuthoredEntries(bValRaw);
  if (!aB || !aV || !bB || !bV) return null;
  const aBIds = new Set(aB.map((e) => e.id));
  const bBIds = new Set(bB.map((e) => e.id));
  const aById = new Map(aV.map((e) => [e.id, e.mark]));
  const bById = new Map(bV.map((e) => [e.id, e.mark]));
  const remA = aB.filter((e) => !aById.has(e.id));
  const remB = bB.filter((e) => !bById.has(e.id));
  const remIds = new Set([...remA, ...remB].map((e) => e.id));
  const addA = aV.filter((e) => !aBIds.has(e.id));
  const addB = bV.filter((e) => !bBIds.has(e.id));
  const merged: Array<Readonly<Record<string, unknown>>> = [];
  const seen = new Set<string>();
  const push = (id: string, m: Readonly<Record<string, unknown>>) => {
    if (!seen.has(id) && !remIds.has(id)) {
      seen.add(id);
      merged.push(m);
    }
  };
  for (const list of aWins ? [aB, bB] : [bB, aB]) {
    for (const e of list) {
      push(
        e.id,
        aWins
          ? (aById.get(e.id) ?? bById.get(e.id) ?? e.mark)
          : (bById.get(e.id) ?? aById.get(e.id) ?? e.mark)
      );
    }
  }
  for (const list of aWins ? [addA, addB] : [addB, addA]) {
    for (const e of list) push(e.id, e.mark);
  }
  return {
    addA: addA.map((e) => e.mark),
    addB: addB.map((e) => e.mark),
    merged: merged.length ? merged : undefined,
    remA: remA.map((e) => e.mark),
    remB: remB.map((e) => e.mark),
  };
}

function mergePropMaps(
  aPrev: Readonly<Record<string, unknown>>,
  aNext: Readonly<Record<string, unknown>>,
  bPrev: Readonly<Record<string, unknown>>,
  bNext: Readonly<Record<string, unknown>>,
  aWins: boolean,
  pendingProps: boolean
) {
  const aNextOut: Record<string, unknown> = {};
  const aPrevOut: Record<string, unknown> = {};
  const bNextOut: Record<string, unknown> = {};
  const bPrevOut: Record<string, unknown> = {};
  let aChg = false;
  let bChg = false;
  const keys = new Set([
    ...Object.keys(aPrev),
    ...Object.keys(aNext),
    ...Object.keys(bPrev),
    ...Object.keys(bNext),
  ]);
  const auth =
    keys.has('authored') &&
    (Object.hasOwn(aNext, 'authored') || Object.hasOwn(aPrev, 'authored')) &&
    (Object.hasOwn(bNext, 'authored') || Object.hasOwn(bPrev, 'authored'))
      ? mergeAuthoredPropLists(
          aPrev.authored,
          aNext.authored,
          bPrev.authored,
          bNext.authored,
          aWins
        )
      : null;

  const setOut = (k: string, bVal: unknown, aVal: unknown, merged: unknown) => {
    if (!sameValue(merged, bVal)) {
      aPrevOut[k] = bVal;
      aNextOut[k] = merged;
      aChg = true;
    }
    if (!sameValue(merged, aVal)) {
      bPrevOut[k] = aVal;
      bNextOut[k] = merged;
      bChg = true;
    }
  };

  for (const k of keys) {
    const inA = Object.hasOwn(aNext, k) || Object.hasOwn(aPrev, k);
    const inB = Object.hasOwn(bNext, k) || Object.hasOwn(bPrev, k);
    const aVal = Object.hasOwn(aNext, k) ? aNext[k] : undefined;
    const bVal = Object.hasOwn(bNext, k) ? bNext[k] : undefined;
    if (inA && inB) {
      if (k === 'authored' && auth) {
        setOut(k, bVal, aVal, auth.merged);
        continue;
      }
      if (Object.is(aVal, bVal)) continue;
      if (auth) {
        const isFmt = (m: Readonly<Record<string, unknown>>) =>
          (m.kind === 'format' || m.kind === 'update') && m.key === k;
        const aa = auth.addA.filter(isFmt);
        const ba = auth.addB.filter(isFmt);
        const win =
          aa.length && !ba.length && auth.remB.some(isFmt)
            ? aa.at(-1)
            : ba.length && !aa.length && auth.remA.some(isFmt)
              ? ba.at(-1)
              : undefined;
        if (win && typeof win.write === 'object' && win.write !== null) {
          const w = win.write as Readonly<Record<string, unknown>>;
          setOut(k, bVal, aVal, w.kind === 'unset' ? undefined : w.value);
          continue;
        }
      }
      const later = pendingProps && k === 'value' && !keys.has('authored');
      if (
        !later &&
        isPrimArr(aVal) &&
        isPrimArr(bVal) &&
        aVal.length === bVal.length
      ) {
        if (primArrEq(aVal, bVal)) continue;
        const aBase = Object.hasOwn(aPrev, k) ? aPrev[k] : undefined;
        const bBase = Object.hasOwn(bPrev, k) ? bPrev[k] : undefined;
        if (
          isPrimArr(aBase) &&
          isPrimArr(bBase) &&
          aBase.length === aVal.length &&
          primArrEq(aBase, bBase)
        ) {
          const merged = aVal.map((av, i) => {
            const ac = !Object.is(av, aBase[i]);
            const bc = !Object.is(bVal[i], aBase[i]);
            return ac && !bc
              ? av
              : !ac && bc
                ? bVal[i]
                : ac && bc
                  ? Object.is(av, bVal[i]) || aWins
                    ? av
                    : bVal[i]
                  : aBase[i];
          });
          setOut(k, bVal, aVal, merged);
          continue;
        }
      }
      setOut(k, bVal, aVal, aWins || later ? aVal : bVal);
    } else if (inA) {
      aPrevOut[k] = aPrev[k];
      aNextOut[k] = aVal;
      aChg = true;
    } else if (inB) {
      bPrevOut[k] = bPrev[k];
      bNextOut[k] = bVal;
      bChg = true;
    }
  }
  return { aChg, aNextOut, aPrevOut, bChg, bNextOut, bPrevOut };
}

function patchPrevProps(
  base: Readonly<Record<string, unknown>> | undefined,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const k of Object.keys(prev)) {
    if (!Object.hasOwn(next, k) || next[k] === undefined) delete out[k];
  }
  for (const k of Object.keys(next)) {
    if (next[k] === undefined) delete out[k];
    else out[k] = next[k];
  }
  return out;
}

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

/** Rebases a local step list over concurrent remote steps using symmetric OT. */
export const rebaseStepsOverRemote = (
  localSteps: readonly Step[],
  remoteSteps: readonly Step[],
  localWinsTie: boolean
): Step[] => transformStepLists(localSteps, remoteSteps, localWinsTie).aPrime;

function diffRecord(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
  skipKey?: string
): {
  readonly next: Record<string, unknown>;
  readonly prev: Record<string, unknown>;
} | null {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let diff = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === skipKey || sameValue(a[k], b[k])) continue;
    prev[k] = Object.hasOwn(a, k) ? cloneValue(a[k]) : undefined;
    next[k] = Object.hasOwn(b, k) ? cloneValue(b[k]) : undefined;
    diff = true;
  }
  return diff ? { next, prev } : null;
}

function diffChildLists(
  from: readonly Descendant[],
  to: readonly Descendant[],
  path: readonly number[],
  root: string | undefined,
  out: Step[]
): void {
  if (sameValue(from, to)) return;
  const rOpt = optRoot(root);
  if (from.length !== to.length) {
    out.push({
      index: 0,
      insert: cloneValue([...to]),
      kind: 'spliceChildren',
      path: [...path],
      removed: cloneValue([...from]),
      ...rOpt,
    });
    return;
  }
  for (let i = 0; i < from.length; i += 1) {
    const a = from[i];
    const b = to[i];
    if (sameValue(a, b)) continue;
    const cp = [...path, i];
    if (isTextNode(a) && isTextNode(b)) {
      if (a.text !== b.text) {
        let p = 0;
        const maxP = Math.min(a.text.length, b.text.length);
        while (p < maxP && a.text[p] === b.text[p]) p += 1;
        let s = 0;
        const maxS = Math.min(a.text.length - p, b.text.length - p);
        while (
          s < maxS &&
          a.text[a.text.length - 1 - s] === b.text[b.text.length - 1 - s]
        ) {
          s += 1;
        }
        out.push({
          insert: b.text.slice(p, b.text.length - s),
          kind: 'spliceText',
          offset: p,
          path: cp,
          removed: a.text.slice(p, a.text.length - s),
          ...rOpt,
        });
      }
      const md = diffRecord(a, b, 'text');
      if (md) {
        out.push({
          kind: 'setLeafMarks',
          next: md.next,
          path: cp,
          prev: md.prev,
          ...rOpt,
        });
      }
    } else if (isElementNode(a) && isElementNode(b) && a.type === b.type) {
      const pd = diffRecord(a, b, 'children');
      if (pd) {
        out.push({
          kind: 'setProps',
          next: pd.next,
          path: cp,
          prev: pd.prev,
          ...rOpt,
        });
      }
      diffChildLists(a.children, b.children, cp, root, out);
    } else {
      out.push({
        index: i,
        insert: [cloneValue(b)],
        kind: 'spliceChildren',
        path: [...path],
        removed: [cloneValue(a)],
        ...rOpt,
      });
    }
  }
}

/** Computes minimal steps transforming `before` into `after`. */
export function buildDocumentDiffSteps(
  before: DocumentValue,
  after: DocumentValue,
  options?: Readonly<{ readonly fineGrained?: boolean }>
): Step[] {
  if (sameValue(before, after)) return [];
  const steps: Step[] = [];
  const fine = options?.fineGrained ?? false;
  const pushChildren = (
    a: readonly Descendant[],
    b: readonly Descendant[],
    root?: string
  ) => {
    if (fine) diffChildLists(a, b, [], root, steps);
    else if (!sameValue(a, b)) {
      steps.push({
        index: 0,
        insert: cloneValue([...b]),
        kind: 'spliceChildren',
        path: [],
        removed: cloneValue([...a]),
        ...optRoot(root),
      });
    }
  };
  pushChildren(before.children, after.children);

  const pRoots = before.roots ?? {};
  const nRoots = after.roots ?? {};
  for (const rKey of new Set([
    ...Object.keys(pRoots),
    ...Object.keys(nRoots),
  ])) {
    if (!isSafeObjectKey(rKey) || rKey === 'main') continue;
    const pn = Object.hasOwn(pRoots, rKey) ? pRoots[rKey] : undefined;
    const nn = Object.hasOwn(nRoots, rKey) ? nRoots[rKey] : undefined;
    if (pn && !nn) {
      steps.push({
        kind: 'rootOp',
        op: 'delete',
        prev: cloneValue([...pn]),
        root: rKey,
      });
    } else if (!pn && nn) {
      steps.push({
        kind: 'rootOp',
        next: cloneValue([...nn]),
        op: 'create',
        root: rKey,
      });
    } else if (pn && nn) pushChildren(pn, nn, rKey);
  }

  const pRecs = before.records ?? {};
  const nRecs = after.records ?? {};
  for (const col of new Set([...Object.keys(pRecs), ...Object.keys(nRecs)])) {
    if (!isSafeObjectKey(col)) continue;
    const pc = (Object.hasOwn(pRecs, col) ? pRecs[col] : {}) ?? {};
    const nc = (Object.hasOwn(nRecs, col) ? nRecs[col] : {}) ?? {};
    for (const id of new Set([...Object.keys(pc), ...Object.keys(nc)])) {
      if (!isSafeObjectKey(id)) continue;
      const pv = Object.hasOwn(pc, id) ? pc[id] : undefined;
      const nv = Object.hasOwn(nc, id) ? nc[id] : undefined;
      if (!sameValue(pv, nv)) {
        steps.push({
          collection: col,
          id,
          kind: 'recordOp',
          next: nv !== undefined ? cloneValue(nv) : undefined,
          prev: pv !== undefined ? cloneValue(pv) : undefined,
        });
      }
    }
  }

  const pMeta = before.meta ?? {};
  const nMeta = after.meta ?? {};
  if (!sameValue(pMeta, nMeta)) {
    steps.push({
      kind: 'setMeta',
      next: cloneValue(nMeta),
      prev: cloneValue(pMeta),
    });
  }
  return steps;
}
