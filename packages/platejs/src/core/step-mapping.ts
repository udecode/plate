import { pathEquals, pathIsAncestor, pathStartsWith } from './clone';
import type { Path, Point, Selection, Step } from './types';

function shiftSibling(path: Path, at: Path, delta: -1 | 1): Path {
  if (!at.length) return path;
  const parent = at.slice(0, -1);
  const depth = parent.length;
  if (
    !pathIsAncestor(parent, path) ||
    !(delta < 0 ? path[depth] > at[depth] : path[depth] >= at[depth])
  ) {
    return path;
  }
  const next = path.slice();
  next[depth] += delta;
  return next;
}

/** Maps a node path forward across a canonical Step, or null if removed/invalidated. */
export function mapPath(path: Path, step: Step, root?: string): Path | null {
  switch (step.kind) {
    case 'rootOp': {
      if (
        step.root === root &&
        (step.op === 'delete' || step.op === 'create')
      ) {
        return null;
      }
      return path;
    }

    case 'spliceChildren': {
      if (step.root !== root) return path;
      if (!Number.isSafeInteger(step.index) || step.index < 0) return path;
      const pLen = step.path.length;
      if (!pathIsAncestor(step.path, path)) return path;
      const idx = path[pLen];
      const removedLen = step.removed.length;
      const insertLen = step.insert.length;
      if (idx < step.index) return path;
      if (idx < step.index + removedLen) {
        return null;
      }
      const next = path.slice();
      next[pLen] = idx - removedLen + insertLen;
      return next;
    }

    case 'moveNode': {
      // Moved node or its descendants follow the move directly (including cross-root moves).
      if (step.fromRoot === root && pathStartsWith(path, step.from)) {
        return path.length === step.from.length
          ? step.to.slice()
          : [...step.to, ...path.slice(step.from.length)];
      }

      const afterRemoval =
        step.fromRoot === root ? shiftSibling(path, step.from, -1) : path;
      return step.toRoot === root
        ? shiftSibling(afterRemoval, step.to, 1)
        : afterRemoval;
    }

    case 'splitNode':
    case 'joinNodes': {
      if (step.root !== root) return path;
      if (!Number.isSafeInteger(step.position) || step.position < 0) {
        return path;
      }
      const parentLen = step.path.length - 1;
      if (parentLen < 0 || path.length <= parentLen) return path;
      for (let i = 0; i < parentLen; i += 1) {
        if (path[i] !== step.path[i]) return path;
      }
      const split = step.kind === 'splitNode';
      const index = step.path[parentLen];
      const current = path[parentLen];
      const sameNode = current === index;
      const shifts =
        current > index ||
        (sameNode &&
          (!split ||
            (path.length > step.path.length &&
              path[step.path.length] >= step.position)));
      if (!shifts) return path;
      const next = path.slice();
      next[parentLen] += split ? 1 : -1;
      if (sameNode && next.length > step.path.length) {
        next[step.path.length] += split ? -step.position : step.position;
      }
      return next;
    }

    default: {
      return path;
    }
  }
}

export function normalizeMappedRoot(root: unknown): string | undefined {
  return typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;
}

function withMappedPointRoot(point: Point, root: string | undefined): Point {
  const cur = normalizeMappedRoot(point.root);
  if (root === cur && (root !== undefined || !('root' in point))) {
    return point;
  }
  return root !== undefined
    ? { offset: point.offset, path: point.path, root }
    : { offset: point.offset, path: point.path };
}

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
  const pointRoot = normalizeMappedRoot(point.root);
  const rootProp = pointRoot ? { root: pointRoot } : {};
  if (step.kind === 'spliceText') {
    if (step.root !== root || !pathEquals(point.path, step.path)) return point;
    if (!Number.isSafeInteger(step.offset) || step.offset < 0) return point;
    const nextOffset = mapSpliceOffset(
      point.offset,
      step.offset,
      step.removed.length,
      step.insert.length,
      assoc
    );
    return nextOffset === point.offset
      ? point
      : { offset: nextOffset, path: point.path, ...rootProp };
  }

  if (
    (step.kind === 'splitNode' || step.kind === 'joinNodes') &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return point;
    const split = step.kind === 'splitNode';
    if (
      split &&
      !(
        point.offset > step.position ||
        (assoc === 1 && point.offset === step.position)
      )
    ) {
      return point;
    }
    const nextPath = point.path.slice();
    nextPath[nextPath.length - 1] += split ? 1 : -1;
    return {
      offset: split
        ? point.offset - step.position
        : point.offset + step.position,
      path: nextPath,
      ...rootProp,
    };
  }

  const nextPath = mapPath(point.path, step, root);
  if (!nextPath) return null;
  if (nextPath === point.path) return point;
  return { offset: point.offset, path: nextPath, ...rootProp };
}

export function isCrossRootMovedPath(
  path: Path,
  step: Step,
  root?: string
): boolean {
  return (
    step.kind === 'moveNode' &&
    step.fromRoot === root &&
    step.fromRoot !== step.toRoot &&
    pathStartsWith(path, step.from)
  );
}

/** Maps a structured Selection forward across a canonical Step, preserving object identity when unchanged. */
export function mapSelection(
  selection: Selection | null,
  step: Step,
  assoc: -1 | 1 = 1
): Selection | null {
  if (!selection) return null;
  if (
    step.kind === 'setSelection' ||
    step.kind === 'setMeta' ||
    step.kind === 'recordOp' ||
    step.kind === 'setProps' ||
    step.kind === 'setLeafMarks'
  ) {
    return selection;
  }
  if (
    step.kind === 'rootOp' &&
    (step.op === 'delete' || step.op === 'create') &&
    selection.kind !== 'record' &&
    selection.root === step.root
  ) {
    return null;
  }
  if (selection.kind === 'text') {
    const anchorMovedCross = isCrossRootMovedPath(
      selection.anchor.path,
      step,
      selection.root
    );
    const focusMovedCross = isCrossRootMovedPath(
      selection.focus.path,
      step,
      selection.root
    );
    const anchor = mapPoint(selection.anchor, step, selection.root, assoc);
    const focus = mapPoint(selection.focus, step, selection.root, assoc);
    if (!anchor || !focus) return null;
    if (anchorMovedCross !== focusMovedCross) return null;
    const nextRoot = normalizeMappedRoot(
      anchorMovedCross && step.kind === 'moveNode'
        ? step.toRoot
        : selection.root
    );
    const syncedAnchor = withMappedPointRoot(anchor, nextRoot);
    const syncedFocus = withMappedPointRoot(focus, nextRoot);
    if (
      syncedAnchor === selection.anchor &&
      syncedFocus === selection.focus &&
      nextRoot === selection.root
    ) {
      return selection;
    }
    return {
      anchor: syncedAnchor,
      focus: syncedFocus,
      kind: 'text',
      ...(nextRoot !== undefined ? { root: nextRoot } : {}),
    };
  }
  if (selection.kind === 'multi-range' || selection.kind === 'node') {
    let changed = false;
    const mapList = <T>(
      items: readonly T[],
      fn: (item: T) => T | null
    ): T[] | null => {
      const out: T[] = [];
      for (const item of items) {
        const next = fn(item);
        if (next !== item) changed = true;
        if (next) out.push(next);
      }
      return out.length ? out : null;
    };
    if (selection.kind === 'node') {
      const paths = mapList(selection.paths, (p) =>
        mapPath(p, step, selection.root ?? undefined)
      );
      return !paths ? null : changed ? { ...selection, paths } : selection;
    }
    const ranges = mapList(selection.ranges, (r) => {
      const anchor = mapPoint(r.anchor, step, selection.root, assoc);
      const focus = mapPoint(r.focus, step, selection.root, assoc);
      return !anchor || !focus
        ? null
        : anchor === r.anchor && focus === r.focus
          ? r
          : { anchor, focus };
    });
    return !ranges ? null : changed ? { ...selection, ranges } : selection;
  }
  if (selection.kind === 'grid') {
    const tablePath = mapPath(selection.tablePath, step, selection.root);
    return !tablePath
      ? null
      : tablePath === selection.tablePath
        ? selection
        : { ...selection, tablePath };
  }
  return selection;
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
  aOffset: number,
  aRemove: number,
  aInsert: number,
  bOffset: number,
  bRemove: number,
  bInsert: number,
  aWinsTie: boolean,
  baseRemovedOffset = 0
): SpliceIntervalOp[] {
  const aStart = aOffset;
  const aEnd = aOffset + aRemove;
  const bStart = bOffset;
  const bEnd = bOffset + bRemove;

  const splice = (
    offset: number,
    removeCount: number,
    insertCount = aInsert,
    removedOffset = baseRemovedOffset
  ): SpliceIntervalOp => ({ insertCount, offset, removeCount, removedOffset });

  if (
    bEnd < aStart ||
    (bEnd === aStart &&
      (bRemove > 0 || aRemove > 0 || (bRemove === 0 && !aWinsTie)))
  ) {
    return [splice(aStart - bRemove + bInsert, aRemove)];
  }
  if (
    aEnd < bStart ||
    (aEnd === bStart &&
      (aRemove > 0 || bRemove > 0 || (aRemove === 0 && aWinsTie)))
  ) {
    return [splice(aStart, aRemove)];
  }

  if (aStart >= bStart && aEnd <= bEnd) {
    return aInsert === 0
      ? []
      : [splice(aWinsTie ? bStart : bStart + bInsert, 0)];
  }

  const rightRemovedOffset = baseRemovedOffset + (bEnd - aStart);
  if (aStart <= bStart && aEnd >= bEnd) {
    const leftLen = bStart - aStart;
    const rightLen = aEnd - bEnd;
    const ops: SpliceIntervalOp[] = [];
    const leftInsert = aWinsTie ? aInsert : 0;
    const rightInsert = aWinsTie ? 0 : aInsert;
    if (leftLen > 0 || leftInsert > 0) {
      ops.push(splice(aStart, leftLen, leftInsert));
    }
    if (rightLen > 0 || rightInsert > 0) {
      ops.push(
        splice(
          aStart + leftInsert + bInsert,
          rightLen,
          rightInsert,
          rightRemovedOffset
        )
      );
    }
    return ops;
  }
  return aStart < bStart
    ? [splice(aStart, bStart - aStart)]
    : [splice(bStart + bInsert, aEnd - bEnd, aInsert, rightRemovedOffset)];
}

/** Transforms a concurrent text splice against another preserving TP-1 convergence. */
export function transformTextSplice(
  a: TextSpliceOp,
  b: TextSpliceOp,
  aWinsTie: boolean
): TextSpliceOp[] {
  return transformSpliceInterval(
    a.offset,
    a.remove,
    a.insert.length,
    b.offset,
    b.remove,
    b.insert.length,
    aWinsTie,
    a.removedOffset ?? 0
  ).map((op) => ({
    insert: op.insertCount > 0 ? a.insert : '',
    offset: op.offset,
    remove: op.removeCount,
    removedOffset: op.removedOffset,
  }));
}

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
