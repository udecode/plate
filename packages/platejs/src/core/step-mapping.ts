import { pathEquals, pathIsAncestor, pathStartsWith } from './clone';
import { isNonNegativeSafeInt } from './step-validate';
import type { Path, Point, Selection, Step } from './types';

function shiftSibling(path: Path, at: Path, delta: -1 | 1): Path {
  const d = at.length - 1;
  if (
    d < 0 ||
    !pathIsAncestor(at.slice(0, d), path) ||
    !(delta < 0 ? path[d] > at[d] : path[d] >= at[d])
  ) {
    return path;
  }
  const next = path.slice();
  next[d] += delta;
  return next;
}

/** Maps a node path forward across a canonical Step, or null if removed/invalidated. */
export function mapPath(path: Path, step: Step, root?: string): Path | null {
  switch (step.kind) {
    case 'rootOp': {
      return step.root === root &&
        (step.op === 'delete' || step.op === 'create')
        ? null
        : path;
    }
    case 'spliceChildren': {
      const pLen = step.path.length;
      if (
        step.root !== root ||
        !isNonNegativeSafeInt(step.index) ||
        !pathIsAncestor(step.path, path)
      ) {
        return path;
      }
      const idx = path[pLen];
      if (idx < step.index) return path;
      if (idx < step.index + step.removed.length) return null;
      const next = path.slice();
      next[pLen] = idx - step.removed.length + step.insert.length;
      return next;
    }
    case 'moveNode': {
      if (step.fromRoot === root && pathStartsWith(path, step.from)) {
        return path.length === step.from.length
          ? step.to.slice()
          : [...step.to, ...path.slice(step.from.length)];
      }
      const mid =
        step.fromRoot === root ? shiftSibling(path, step.from, -1) : path;
      return step.toRoot === root ? shiftSibling(mid, step.to, 1) : mid;
    }
    case 'splitNode':
    case 'joinNodes': {
      const pLen = step.path.length - 1;
      if (
        step.root !== root ||
        !isNonNegativeSafeInt(step.position) ||
        pLen < 0 ||
        !pathIsAncestor(step.path.slice(0, pLen), path)
      ) {
        return path;
      }
      const sp = step.kind === 'splitNode';
      const idx = step.path[pLen];
      const cur = path[pLen];
      const same = cur === idx;
      if (
        !(
          cur > idx ||
          (same &&
            (!sp ||
              (path.length > step.path.length &&
                path[step.path.length] >= step.position)))
        )
      ) {
        return path;
      }
      const next = path.slice();
      next[pLen] += sp ? 1 : -1;
      if (same && next.length > step.path.length) {
        next[step.path.length] += sp ? -step.position : step.position;
      }
      return next;
    }
    default: {
      return path;
    }
  }
}

export const normalizeMappedRoot = (root: unknown): string | undefined =>
  typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;

const withMappedPointRoot = (point: Point, root?: string): Point =>
  root === normalizeMappedRoot(point.root) &&
  (root !== undefined || !('root' in point))
    ? point
    : root !== undefined
      ? { offset: point.offset, path: point.path, root }
      : { offset: point.offset, path: point.path };

export function mapSpliceOffset(
  offset: number,
  at: number,
  removed: number,
  inserted: number,
  assoc: -1 | 1 = 1
): number {
  if (assoc === -1 ? offset <= at : offset < at) return offset;
  if (offset >= at + removed) return offset - removed + inserted;
  return assoc === -1 ? at : at + inserted;
}

/** Maps a document point across a single transformation step. */
export function mapPoint(
  point: Point,
  step: Step,
  root?: string,
  assoc: -1 | 1 = 1
): Point | null {
  const pr = normalizeMappedRoot(point.root);
  const rp = pr ? { root: pr } : {};
  if (step.kind === 'spliceText') {
    if (
      step.root !== root ||
      !pathEquals(point.path, step.path) ||
      !isNonNegativeSafeInt(step.offset)
    ) {
      return point;
    }
    const nx = mapSpliceOffset(
      point.offset,
      step.offset,
      step.removed.length,
      step.insert.length,
      assoc
    );
    return nx === point.offset
      ? point
      : { offset: nx, path: point.path, ...rp };
  }
  if (
    (step.kind === 'splitNode' || step.kind === 'joinNodes') &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (!isNonNegativeSafeInt(step.position)) return point;
    const sp = step.kind === 'splitNode';
    if (
      sp &&
      !(
        point.offset > step.position ||
        (assoc === 1 && point.offset === step.position)
      )
    ) {
      return point;
    }
    const nextPath = point.path.slice();
    nextPath[nextPath.length - 1] += sp ? 1 : -1;
    return {
      offset: sp ? point.offset - step.position : point.offset + step.position,
      path: nextPath,
      ...rp,
    };
  }
  const nextPath = mapPath(point.path, step, root);
  return !nextPath
    ? null
    : nextPath === point.path
      ? point
      : { offset: point.offset, path: nextPath, ...rp };
}

export const isCrossRootMovedPath = (
  path: Path,
  step: Step,
  root?: string
): boolean =>
  step.kind === 'moveNode' &&
  step.fromRoot === root &&
  step.fromRoot !== step.toRoot &&
  pathStartsWith(path, step.from);

/** Maps a structured Selection forward across a canonical Step, preserving identity when unchanged. */
export function mapSelection(
  sel: Selection | null,
  step: Step,
  assoc: -1 | 1 = 1
): Selection | null {
  if (
    !sel ||
    step.kind === 'setSelection' ||
    step.kind === 'setMeta' ||
    step.kind === 'recordOp' ||
    step.kind === 'setProps' ||
    step.kind === 'setLeafMarks'
  ) {
    return sel;
  }
  if (
    step.kind === 'rootOp' &&
    (step.op === 'delete' || step.op === 'create') &&
    sel.kind !== 'record' &&
    sel.root === step.root
  ) {
    return null;
  }
  if (sel.kind === 'text') {
    const aCross = isCrossRootMovedPath(sel.anchor.path, step, sel.root);
    const fCross = isCrossRootMovedPath(sel.focus.path, step, sel.root);
    const a = mapPoint(sel.anchor, step, sel.root, assoc);
    const f = mapPoint(sel.focus, step, sel.root, assoc);
    if (!a || !f || aCross !== fCross) return null;
    const nr = normalizeMappedRoot(
      aCross && step.kind === 'moveNode' ? step.toRoot : sel.root
    );
    const sa = withMappedPointRoot(a, nr);
    const sf = withMappedPointRoot(f, nr);
    return sa === sel.anchor && sf === sel.focus && nr === sel.root
      ? sel
      : {
          anchor: sa,
          focus: sf,
          kind: 'text',
          ...(nr !== undefined && { root: nr }),
        };
  }
  if (sel.kind === 'multi-range' || sel.kind === 'node') {
    let ch = false;
    const mapList = <T>(items: readonly T[], fn: (x: T) => T | null) => {
      const out: T[] = [];
      for (const x of items) {
        const nx = fn(x);
        if (nx !== x) ch = true;
        if (nx) out.push(nx);
      }
      return out.length ? out : null;
    };
    if (sel.kind === 'node') {
      const paths = mapList(sel.paths, (p) =>
        mapPath(p, step, sel.root ?? undefined)
      );
      return !paths ? null : ch ? { ...sel, paths } : sel;
    }
    const ranges = mapList(sel.ranges, (r) => {
      const a = mapPoint(r.anchor, step, sel.root, assoc);
      const f = mapPoint(r.focus, step, sel.root, assoc);
      return !a || !f
        ? null
        : a === r.anchor && f === r.focus
          ? r
          : { anchor: a, focus: f };
    });
    return !ranges ? null : ch ? { ...sel, ranges } : sel;
  }
  if (sel.kind === 'grid') {
    const tp = mapPath(sel.tablePath, step, sel.root);
    return !tp ? null : tp === sel.tablePath ? sel : { ...sel, tablePath: tp };
  }
  return sel;
}

/** Text splice operation tuple used by TP-1 operational transformation. */
export interface TextSpliceOp {
  readonly insert: string;
  readonly offset: number;
  readonly remove: number;
  readonly removedOffset?: number;
}

/** Interval splice operation describing removed and inserted item counts at an offset. */
export interface SpliceIntervalOp {
  readonly insertCount: number;
  readonly offset: number;
  readonly removeCount: number;
  readonly removedOffset: number;
}

/** Complete TP-1 OT transform for concurrent 1D interval splices across all 6 overlap geometries. */
export function transformSpliceInterval(
  aStart: number,
  aRem: number,
  aIns: number,
  bStart: number,
  bRem: number,
  bIns: number,
  aWins: boolean,
  baseOff = 0
): SpliceIntervalOp[] {
  const aEnd = aStart + aRem;
  const bEnd = bStart + bRem;
  const mk = (
    offset: number,
    removeCount: number,
    insertCount = aIns,
    removedOffset = baseOff
  ): SpliceIntervalOp => ({ insertCount, offset, removeCount, removedOffset });
  if (bEnd < aStart || (bEnd === aStart && (bRem > 0 || aRem > 0 || !aWins))) {
    return [mk(aStart - bRem + bIns, aRem)];
  }
  if (aEnd < bStart || (aEnd === bStart && (aRem > 0 || bRem > 0 || aWins))) {
    return [mk(aStart, aRem)];
  }
  if (aStart >= bStart && aEnd <= bEnd) {
    return aIns ? [mk(aWins ? bStart : bStart + bIns, 0)] : [];
  }
  const rOff = baseOff + (bEnd - aStart);
  if (aStart <= bStart && aEnd >= bEnd) {
    const ops: SpliceIntervalOp[] = [];
    const lIns = aWins ? aIns : 0;
    const rIns = aWins ? 0 : aIns;
    if (bStart - aStart > 0 || lIns > 0) {
      ops.push(mk(aStart, bStart - aStart, lIns));
    }
    if (aEnd - bEnd > 0 || rIns > 0) {
      ops.push(mk(aStart + lIns + bIns, aEnd - bEnd, rIns, rOff));
    }
    return ops;
  }
  return aStart < bStart
    ? [mk(aStart, bStart - aStart)]
    : [mk(bStart + bIns, aEnd - bEnd, aIns, rOff)];
}

/** Transforms a concurrent text splice against another preserving TP-1 convergence. */
export const transformTextSplice = (
  a: TextSpliceOp,
  b: TextSpliceOp,
  aWins: boolean
): TextSpliceOp[] =>
  transformSpliceInterval(
    a.offset,
    a.remove,
    a.insert.length,
    b.offset,
    b.remove,
    b.insert.length,
    aWins,
    a.removedOffset ?? 0
  ).map((op) => ({
    insert: op.insertCount > 0 ? a.insert : '',
    offset: op.offset,
    remove: op.removeCount,
    removedOffset: op.removedOffset,
  }));

/** Advance a queued repair or correction target in place. A removed target cannot be visited. */
export function advanceTarget(
  target: [path: Path, root: string | undefined, subtree?: boolean],
  step: Step
): boolean {
  const [path, root] = target;
  const next = mapPath(path, step, root);
  if (!next) return false;
  if (next !== path) {
    if (step.kind === 'moveNode' && isCrossRootMovedPath(path, step, root)) {
      target[1] = step.toRoot;
    }
    target[0] = next;
  }
  return true;
}
