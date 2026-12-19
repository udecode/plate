import { pathEquals, pathIsAncestor } from './clone';
import type { Path, Point, Selection, Step } from './types';

function hasPathPrefix(path: Path, prefix: Path): boolean {
  if (path.length <= prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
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
      if (!hasPathPrefix(path, step.path)) return path;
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
      if (step.fromRoot === root) {
        if (pathEquals(path, step.from)) {
          return step.to.slice();
        }
        if (pathIsAncestor(step.from, path)) {
          return [...step.to, ...path.slice(step.from.length)];
        }
      }

      // Decompose remaining paths into (1) removal at fromRoot/from then (2) insertion at toRoot/to.
      let cur: Path = path;
      if (step.fromRoot === root && step.from.length > 0) {
        const fp = step.from.slice(0, -1);
        const fromIdx = step.from[fp.length];
        if (hasPathPrefix(cur, fp) && cur[fp.length] > fromIdx) {
          const next = cur.slice();
          next[fp.length] -= 1;
          cur = next;
        }
      }
      if (step.toRoot === root && step.to.length > 0) {
        const tp = step.to.slice(0, -1);
        const toIdx = step.to[tp.length];
        if (hasPathPrefix(cur, tp) && cur[tp.length] >= toIdx) {
          const next = cur.slice();
          next[tp.length] += 1;
          cur = next;
        }
      }
      return cur;
    }

    case 'splitNode': {
      if (step.root !== root) return path;
      if (!Number.isSafeInteger(step.position) || step.position < 0) {
        return path;
      }
      const parentLen = step.path.length - 1;
      if (parentLen < 0 || path.length <= parentLen) return path;
      for (let i = 0; i < parentLen; i += 1) {
        if (path[i] !== step.path[i]) return path;
      }
      const splitIdx = step.path[parentLen];
      const curIdx = path[parentLen];
      if (curIdx > splitIdx) {
        const next = path.slice();
        next[parentLen] = curIdx + 1;
        return next;
      }
      if (curIdx === splitIdx && path.length > step.path.length) {
        const childIdx = path[step.path.length];
        if (childIdx >= step.position) {
          const next = path.slice();
          next[parentLen] = splitIdx + 1;
          next[step.path.length] = childIdx - step.position;
          return next;
        }
      }
      return path;
    }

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
      const joinIdx = step.path[parentLen];
      const curIdx = path[parentLen];
      if (curIdx > joinIdx) {
        const next = path.slice();
        next[parentLen] = curIdx - 1;
        return next;
      }
      if (curIdx === joinIdx) {
        const next = path.slice();
        next[parentLen] = joinIdx - 1;
        if (next.length > step.path.length) {
          next[step.path.length] += step.position;
        }
        return next;
      }
      return path;
    }

    default: {
      return path;
    }
  }
}

/** Maps a document Point forward across a canonical Step, or null if removed. */
function normalizeMappedRoot(root: unknown): string | undefined {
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
    const remLen = step.removed.length;
    const insLen = step.insert.length;
    if (
      assoc === -1 ? point.offset <= step.offset : point.offset < step.offset
    ) {
      return point;
    }
    if (point.offset >= step.offset + remLen) {
      const nextOffset = point.offset - remLen + insLen;
      return nextOffset === point.offset
        ? point
        : { offset: nextOffset, path: point.path, ...rootProp };
    }
    const nextOffset = assoc === -1 ? step.offset : step.offset + insLen;
    return nextOffset === point.offset
      ? point
      : { offset: nextOffset, path: point.path, ...rootProp };
  }

  if (
    step.kind === 'splitNode' &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return point;
    if (point.offset > step.position) {
      const nextPath = point.path.slice();
      nextPath[nextPath.length - 1] += 1;
      return {
        offset: point.offset - step.position,
        path: nextPath,
        ...rootProp,
      };
    }
    return point;
  }

  if (
    step.kind === 'joinNodes' &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return point;
    const nextPath = point.path.slice();
    nextPath[nextPath.length - 1] -= 1;
    return {
      offset: point.offset + step.position,
      path: nextPath,
      ...rootProp,
    };
  }

  const nextPath = mapPath(point.path, step, root);
  if (!nextPath) return null;
  if (nextPath === point.path) return point;
  return { offset: point.offset, path: nextPath, ...rootProp };
}

function isCrossRootMovedPath(path: Path, step: Step, root?: string): boolean {
  return (
    step.kind === 'moveNode' &&
    step.fromRoot === root &&
    step.fromRoot !== step.toRoot &&
    (pathEquals(path, step.from) || pathIsAncestor(step.from, path))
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
    const nextRoot =
      anchorMovedCross && focusMovedCross && step.kind === 'moveNode'
        ? normalizeMappedRoot(step.toRoot)
        : anchorMovedCross !== focusMovedCross
          ? null
          : normalizeMappedRoot(selection.root);
    if (nextRoot === null) return null;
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
  if (selection.kind === 'multi-range') {
    let changed = false;
    const ranges = [];
    for (const r of selection.ranges) {
      const anchor = mapPoint(r.anchor, step, selection.root, assoc);
      const focus = mapPoint(r.focus, step, selection.root, assoc);
      if (anchor && focus) {
        if (anchor !== r.anchor || focus !== r.focus) changed = true;
        ranges.push(
          anchor === r.anchor && focus === r.focus ? r : { anchor, focus }
        );
      } else {
        changed = true;
      }
    }
    if (ranges.length === 0) return null;
    return changed ? { ...selection, ranges } : selection;
  }
  if (selection.kind === 'grid') {
    const tablePath = mapPath(selection.tablePath, step, selection.root);
    if (!tablePath) return null;
    if (tablePath === selection.tablePath) return selection;
    return { ...selection, tablePath };
  }
  if (selection.kind === 'node') {
    let changed = false;
    const mappedPaths: Path[] = [];
    for (const p of selection.paths) {
      const nextP = mapPath(p, step, selection.root ?? undefined);
      if (nextP) {
        if (nextP !== p) changed = true;
        mappedPaths.push(nextP);
      } else {
        changed = true;
      }
    }
    if (mappedPaths.length === 0) return null;
    return changed ? { ...selection, paths: mappedPaths } : selection;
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

  // 1. b strictly before a (or touching at boundary with b first)
  if (
    bEnd < aStart ||
    (bEnd === aStart &&
      (bRemove > 0 || aRemove > 0 || (bRemove === 0 && !aWinsTie)))
  ) {
    return [
      {
        insertCount: aInsert,
        offset: aStart - bRemove + bInsert,
        removeCount: aRemove,
        removedOffset: baseRemovedOffset,
      },
    ];
  }

  // 2. a strictly before b (or touching at boundary with a first)
  if (
    aEnd < bStart ||
    (aEnd === bStart &&
      (aRemove > 0 || bRemove > 0 || (aRemove === 0 && aWinsTie)))
  ) {
    return [
      {
        insertCount: aInsert,
        offset: aStart,
        removeCount: aRemove,
        removedOffset: baseRemovedOffset,
      },
    ];
  }

  // 3. a contained within b (bStart <= aStart && aEnd <= bEnd)
  if (aStart >= bStart && aEnd <= bEnd) {
    if (aInsert === 0) return [];
    return [
      {
        insertCount: aInsert,
        offset: aWinsTie ? bStart : bStart + bInsert,
        removeCount: 0,
        removedOffset: baseRemovedOffset,
      },
    ];
  }

  // 4. a strictly contains b (aStart <= bStart && aEnd >= bEnd, strictly wider)
  if (aStart <= bStart && aEnd >= bEnd) {
    const leftLen = bStart - aStart;
    const rightLen = aEnd - bEnd;
    const rightRemovedOffset = baseRemovedOffset + (bEnd - aStart);
    const ops: SpliceIntervalOp[] = [];
    if (aWinsTie) {
      if (leftLen > 0 || aInsert > 0) {
        ops.push({
          insertCount: aInsert,
          offset: aStart,
          removeCount: leftLen,
          removedOffset: baseRemovedOffset,
        });
      }
      if (rightLen > 0) {
        ops.push({
          insertCount: 0,
          offset: aStart + aInsert + bInsert,
          removeCount: rightLen,
          removedOffset: rightRemovedOffset,
        });
      }
    } else {
      if (leftLen > 0) {
        ops.push({
          insertCount: 0,
          offset: aStart,
          removeCount: leftLen,
          removedOffset: baseRemovedOffset,
        });
      }
      if (rightLen > 0 || aInsert > 0) {
        ops.push({
          insertCount: aInsert,
          offset: aStart + bInsert,
          removeCount: rightLen,
          removedOffset: rightRemovedOffset,
        });
      }
    }
    return ops;
  }

  // 5. Partial overlap: a starts left of b (aStart < bStart < aEnd < bEnd)
  if (aStart < bStart) {
    return [
      {
        insertCount: aInsert,
        offset: aStart,
        removeCount: bStart - aStart,
        removedOffset: baseRemovedOffset,
      },
    ];
  }

  // 6. Partial overlap: a starts inside b (bStart < aStart < bEnd < aEnd)
  return [
    {
      insertCount: aInsert,
      offset: bStart + bInsert,
      removeCount: aEnd - bEnd,
      removedOffset: baseRemovedOffset + (bEnd - aStart),
    },
  ];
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
