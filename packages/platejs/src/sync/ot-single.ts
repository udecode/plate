import {
  cloneValue,
  type Descendant,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Step,
} from '../core';
import { invertStep } from '../core/step-invert';
import {
  mapPath,
  mapPoint,
  transformSpliceInterval,
} from '../core/step-mapping';
import { applyStepsToValue } from '../core/steps';

interface BoxNode {
  readonly children: readonly BoxNode[];
  readonly id: string;
}

interface BoxGap {
  readonly after: string | null;
  readonly parent: string;
}

type BoxOp =
  | Readonly<{
      readonly nodes: readonly BoxNode[];
      readonly to: BoxGap;
      readonly type: 'insert';
    }>
  | Readonly<{ readonly id: string; readonly type: 'remove' }>
  | Readonly<{
      readonly from: BoxGap;
      readonly id: string;
      readonly to: BoxGap;
      readonly type: 'move';
    }>;

interface BoxLoc {
  readonly index: number;
  readonly node: BoxNode;
  readonly parent: BoxNode | null;
  readonly path: readonly number[];
}

const sameGap = (a: BoxGap, b: BoxGap) =>
  a.parent === b.parent && a.after === b.after;

function findBox(root: BoxNode, id: string): BoxLoc | null {
  if (root.id === id) return { index: -1, node: root, parent: null, path: [] };
  const path: number[] = [];
  const walk = (cur: BoxNode): BoxLoc | null => {
    for (let i = 0; i < cur.children.length; i += 1) {
      const c = cur.children[i];
      path.push(i);
      if (c.id === id) {
        return { index: i, node: c, parent: cur, path: [...path] };
      }
      const hit = walk(c);
      if (hit) return hit;
      path.pop();
    }
    return null;
  };
  return walk(root);
}

function resolveBoxIdAtPath(
  root: BoxNode,
  path: readonly number[]
): string | null {
  let cur: BoxNode = root;
  for (const i of path) {
    const next = cur.children[i];
    if (!next) return null;
    cur = next;
  }
  return cur.id;
}

function prevBoxGap(root: BoxNode, id: string): BoxGap {
  const loc = findBox(root, id);
  if (!loc?.parent) throw new Error(`Missing box ${id}`);
  return {
    after: loc.index > 0 ? loc.parent.children[loc.index - 1].id : null,
    parent: loc.parent.id,
  };
}

function isInsideBox(root: BoxNode, target: string, ancestor: string): boolean {
  if (target === ancestor) return false;
  const a = findBox(root, ancestor);
  return a ? findBox(a.node, target) !== null : false;
}

function spliceAtPath(
  cur: BoxNode,
  path: readonly number[],
  depth: number,
  index: number,
  del: number,
  ins: readonly BoxNode[]
): BoxNode {
  if (depth === path.length) {
    return {
      ...cur,
      children: [
        ...cur.children.slice(0, index),
        ...ins,
        ...cur.children.slice(index + del),
      ],
    };
  }
  const idx = path[depth];
  const next = cur.children.slice();
  next[idx] = spliceAtPath(cur.children[idx], path, depth + 1, index, del, ins);
  return { ...cur, children: next };
}

function boxGapIndex(
  root: BoxNode,
  gap: BoxGap
): { index: number; loc: BoxLoc } {
  const loc = findBox(root, gap.parent);
  if (!loc) throw new Error(`Missing parent ${gap.parent}`);
  if (gap.after === null) return { index: 0, loc };
  const idx = loc.node.children.findIndex((c) => c.id === gap.after);
  if (idx === -1) throw new Error(`Missing anchor ${gap.after}`);
  return { index: idx + 1, loc };
}

function applyBoxOp(root: BoxNode, op: BoxOp): BoxNode {
  if (op.type === 'insert') {
    if (!op.nodes.length) return root;
    const { index, loc } = boxGapIndex(root, op.to);
    return spliceAtPath(root, loc.path, 0, index, 0, op.nodes);
  }
  if (op.type === 'remove') {
    const loc = findBox(root, op.id);
    if (!loc?.parent) throw new Error(`Missing box ${op.id}`);
    return spliceAtPath(root, loc.path.slice(0, -1), 0, loc.index, 1, []);
  }
  if (op.to.after === op.id) return root;
  const loc = findBox(root, op.id);
  if (!loc?.parent) throw new Error(`Missing box ${op.id}`);
  if (op.to.parent === op.id || isInsideBox(root, op.to.parent, op.id)) {
    throw new Error(`Cycle move ${op.id}`);
  }
  if (sameGap(op.to, prevBoxGap(root, op.id))) return root;
  const removed = spliceAtPath(
    root,
    loc.path.slice(0, -1),
    0,
    loc.index,
    1,
    []
  );
  const { index, loc: pl } = boxGapIndex(removed, op.to);
  return spliceAtPath(removed, pl.path, 0, index, 0, [loc.node]);
}

function applyBoxOps(root: BoxNode, ops: readonly BoxOp[]): BoxNode {
  let cur = root;
  for (const op of ops) cur = applyBoxOp(cur, op);
  return cur;
}

function isNoOpBoxMove(root: BoxNode, op: BoxOp): boolean {
  if (op.type !== 'move') return false;
  return op.to.after === op.id || sameGap(op.to, prevBoxGap(root, op.id));
}

function xfBoxOp(a: BoxOp, b: BoxOp, s: BoxNode, first: boolean): BoxOp[] {
  if (isNoOpBoxMove(s, a)) return [];
  if (isNoOpBoxMove(s, b)) return [a];
  const xfGap = (g: BoxGap): BoxGap | null => {
    if (b.type === 'remove') {
      if (g.parent === b.id || isInsideBox(s, g.parent, b.id)) return null;
      if (g.after === b.id) return prevBoxGap(s, b.id);
    }
    if (b.type === 'move' && g.after === b.id) return prevBoxGap(s, b.id);
    if (b.type === 'insert' && b.nodes.length && sameGap(b.to, g) && !first) {
      const last = b.nodes.at(-1);
      if (last) return { after: last.id, parent: g.parent };
    }
    if (
      b.type === 'move' &&
      sameGap(b.to, g) &&
      !first &&
      b.to.after !== b.id
    ) {
      return { after: b.id, parent: g.parent };
    }
    return g;
  };
  if (a.type === 'insert') {
    const to = xfGap(a.to);
    return to ? [{ ...a, to }] : [];
  }
  if (b.type === 'remove' && (a.id === b.id || isInsideBox(s, a.id, b.id))) {
    return [];
  }
  if (a.type === 'remove') {
    if (b.type === 'move') {
      const sb = applyBoxOp(s, b);
      if (isInsideBox(s, b.id, a.id) && !isInsideBox(sb, b.id, a.id)) {
        return [a, { id: b.id, type: 'remove' }];
      }
      if (
        b.id !== a.id &&
        !isInsideBox(s, b.id, a.id) &&
        isInsideBox(sb, b.id, a.id)
      ) {
        return [
          { from: b.to, id: b.id, to: prevBoxGap(sb, a.id), type: 'move' },
          a,
        ];
      }
    }
    return [a];
  }
  if (b.type === 'move' && b.id === a.id) {
    if (!first) return [];
    const to = xfGap(a.to);
    return to ? [{ from: b.to, id: a.id, to, type: 'move' }] : [];
  }
  if (b.type === 'move') {
    const t = applyBoxOp(s, b);
    if (a.to.parent === a.id || isInsideBox(t, a.to.parent, a.id)) {
      return first
        ? [{ from: b.to, id: b.id, to: prevBoxGap(s, b.id), type: 'move' }, a]
        : [];
    }
  }
  if (
    b.type === 'remove' &&
    (a.to.parent === b.id || isInsideBox(s, a.to.parent, b.id))
  ) {
    return [
      {
        from: a.from,
        id: a.id,
        to: prevBoxGap(applyBoxOp(s, a), b.id),
        type: 'move',
      },
    ];
  }
  const to = xfGap(a.to);
  return to ? [{ ...a, to }] : [];
}

/** Transforms two concurrent BoxOp sequences symmetrically over `base` so apply(A, B') === apply(B, A'). */
function transformBoxOpLists(
  aOps: readonly BoxOp[],
  bOps: readonly BoxOp[],
  base: BoxNode,
  aFirst: boolean
): readonly [BoxOp[], BoxOp[]] {
  if (!aOps.length) return [[], [...bOps]];
  if (!bOps.length) return [[...aOps], []];
  if (aOps.length === 1 && bOps.length === 1) {
    return [
      xfBoxOp(aOps[0], bOps[0], base, aFirst),
      xfBoxOp(bOps[0], aOps[0], base, !aFirst),
    ];
  }
  if (bOps.length > 1) {
    const [b0, ...bRest] = bOps;
    const [a1, b0Prime] = transformBoxOpLists(aOps, [b0], base, aFirst);
    const [aFinal, bRestPrime] = transformBoxOpLists(
      a1,
      bRest,
      applyBoxOp(base, b0),
      aFirst
    );
    return [aFinal, [...b0Prime, ...bRestPrime]];
  }
  const [a0, ...aRest] = aOps;
  const [a0Prime, b1] = transformBoxOpLists([a0], bOps, base, aFirst);
  const [aRestPrime, bFinal] = transformBoxOpLists(
    aRest,
    b1,
    applyBoxOp(base, a0),
    aFirst
  );
  return [[...a0Prime, ...aRestPrime], bFinal];
}

export type SpliceChildrenStep = Extract<Step, { kind: 'spliceChildren' }>;
export type MoveNodeStep = Extract<Step, { kind: 'moveNode' }>;
export type SplitNodeStep = Extract<Step, { kind: 'splitNode' }>;
export type JoinNodesStep = Extract<Step, { kind: 'joinNodes' }>;
export type PairOut = { readonly aPrime: Step[]; readonly bPrime: Step[] };

export const parentOf = (p: Path): Path => p.slice(0, -1);
export const lastIdx = (p: Path): number => p.at(-1) ?? 0;
export const nextSib = (p: Path): Path => [...parentOf(p), lastIdx(p) + 1];
export const prevSib = (p: Path): Path => [...parentOf(p), lastIdx(p) - 1];
export const flip = (r: PairOut): PairOut => ({
  aPrime: r.bPrime,
  bPrime: r.aPrime,
});
export const optRoot = (r?: string) => (r !== undefined ? { root: r } : {});
export const tieFallback = (a: Step, b: Step, aWins: boolean): PairOut =>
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

export function moveTargetInS(move: MoveNodeStep) {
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

export function mapAcrossMove(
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

export function withPathRoot<T extends Step>(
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

export const isInsideRemovedChild = (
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

export function applyRelativeStepToRemoved(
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

/** Transforms concurrent container `moveNode` / `spliceChildren` pairs via structural box OT. */
export function transformContainerPairViaOp(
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

  type MutBox = { children: MutBox[]; id: string };
  let nid = 0;
  const mkBox = (): MutBox => ({ children: [], id: `n${(nid += 1)}` });
  const rootNodes: MutBox[] = roots.map((_, i) => ({
    children: [],
    id: `r${i}`,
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

  const payloads = new Map<string, Descendant>();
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

  const baseDoc: BoxNode = { children: rootNodes, id: 'root' };
  const toOps = (s: MoveNodeStep | SpliceChildrenStep): BoxOp[] => {
    if (s.kind === 'spliceChildren') {
      const ops: BoxOp[] = [];
      let cur = baseDoc;
      const pid = resolveBoxIdAtPath(cur, [rIdx(s.root), ...s.path]);
      if (!pid) return [];
      for (let i = s.removed.length - 1; i >= 0; i -= 1) {
        const pl = findBox(cur, pid);
        const rid = pl?.node.children[s.index + i]?.id;
        if (!rid) break;
        const op: BoxOp = { id: rid, type: 'remove' };
        ops.push(op);
        cur = applyBoxOp(cur, op);
      }
      if (s.insert.length) {
        const pl = findBox(cur, pid);
        if (pl) {
          ops.push({
            nodes: s.insert.map((d) => {
              const box = mkBox();
              payloads.set(box.id, d);
              return box;
            }),
            to: {
              after:
                s.index > 0
                  ? (pl.node.children[s.index - 1]?.id ?? null)
                  : null,
              parent: pid,
            },
            type: 'insert',
          });
        }
      }
      return ops;
    }
    const id = resolveBoxIdAtPath(baseDoc, [rIdx(s.fromRoot), ...s.from]);
    if (!id || !findBox(baseDoc, id)) return [];
    const from = prevBoxGap(baseDoc, id);
    const afterRem = applyBoxOp(baseDoc, { id, type: 'remove' });
    const tpid = resolveBoxIdAtPath(afterRem, [
      rIdx(s.toRoot),
      ...parentOf(s.to),
    ]);
    const tpl = tpid ? findBox(afterRem, tpid) : null;
    if (!tpid || !tpl) return [];
    const tIdx = lastIdx(s.to);
    const after = tIdx > 0 ? (tpl.node.children[tIdx - 1]?.id ?? null) : null;
    return tpid === from.parent && after === from.after
      ? []
      : [{ from, id, to: { after, parent: tpid }, type: 'move' }];
  };

  const aOps = toOps(a);
  const bOps = toOps(b);
  const [aOpsP, bOpsP] = transformBoxOpLists(aOps, bOps, baseDoc, aWinsTie);

  const toSteps = (start: BoxNode, ops: readonly BoxOp[]): Step[] => {
    let cur = start;
    const out: Step[] = [];
    for (const op of ops) {
      const next = applyBoxOp(cur, op);
      if (op.type === 'move') {
        const bLoc = findBox(cur, op.id);
        const aLoc = findBox(next, op.id);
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
        const loc = findBox(cur, op.id);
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
        const pl = findBox(cur, op.to.parent);
        if (pl) {
          let index = 0;
          if (op.to.after !== null) {
            const found = pl.node.children.findIndex(
              (c) => c.id === op.to.after
            );
            if (found !== -1) index = found + 1;
          }
          const root = rName(pl.path[0]);
          const path = pl.path.slice(1);
          const ins = op.nodes
            .map((n) => payloads.get(n.id))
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
    aPrime: toSteps(applyBoxOps(baseDoc, bOps), aOpsP),
    bPrime: toSteps(applyBoxOps(baseDoc, aOps), bOpsP),
  };
}

export function finishMove(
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

export function singleOverRemote(step: Step, remote: Step): Step[] {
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
