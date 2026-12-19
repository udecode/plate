import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  isSafeObjectKey,
  mapPath,
  mapPoint,
  type Path,
  pathEquals,
  pathIsAncestor,
  sameValue,
  type Step,
  transformSpliceInterval,
} from '../core';

type SpliceChildrenStep = Extract<Step, { kind: 'spliceChildren' }>;
type MoveNodeStep = Extract<Step, { kind: 'moveNode' }>;

export function parentOf(path: Path): Path {
  return path.slice(0, -1);
}

export function lastIdx(path: Path): number {
  const n = path.at(-1);
  return n ?? 0;
}

function unmapSingleRemoval(
  path: Path,
  pathRoot: string | undefined,
  removed: Path,
  removedRoot: string | undefined
): Path {
  if (pathRoot !== removedRoot || removed.length === 0) return path;
  const pLen = removed.length - 1;
  if (path.length <= pLen) return path;
  for (let i = 0; i < pLen; i += 1) {
    if (path[i] !== removed[i]) return path;
  }
  if (path[pLen] >= removed[pLen]) {
    const out = path.slice();
    out[pLen] += 1;
    return out;
  }
  return path;
}

export function mapSingleRemoval(
  path: Path,
  pathRoot: string | undefined,
  removed: Path,
  removedRoot: string | undefined
): Path | null {
  if (pathRoot !== removedRoot || removed.length === 0) return path;
  if (pathEquals(path, removed) || pathIsAncestor(removed, path)) return null;
  const pLen = removed.length - 1;
  if (path.length <= pLen) return path;
  for (let i = 0; i < pLen; i += 1) {
    if (path[i] !== removed[i]) return path;
  }
  if (path[pLen] > removed[pLen]) {
    const out = path.slice();
    out[pLen] -= 1;
    return out;
  }
  return path;
}

export function moveTargetInS(move: MoveNodeStep): {
  readonly gapIndex: number;
  readonly parent: Path;
} {
  const postParent = parentOf(move.to);
  const postIdx = lastIdx(move.to);
  const parent = unmapSingleRemoval(
    postParent,
    move.toRoot,
    move.from,
    move.fromRoot
  );
  let gapIndex = postIdx;
  if (
    move.toRoot === move.fromRoot &&
    pathEquals(parent, parentOf(move.from)) &&
    lastIdx(move.from) < postIdx
  ) {
    gapIndex = postIdx + 1;
  }
  return { gapIndex, parent };
}

export function mapPathAndRootAcrossMove(
  path: Path,
  root: string | undefined,
  move: MoveNodeStep
): { readonly path: Path; readonly root: string | undefined } | null {
  const mapped = mapPath(path, move, root);
  if (!mapped) return null;
  if (
    root === move.fromRoot &&
    (pathEquals(path, move.from) || pathIsAncestor(move.from, path))
  ) {
    return { path: mapped, root: move.toRoot };
  }
  return { path: mapped, root };
}

export function withPathAndRoot<T extends Step>(
  step: T,
  nextPath: Path,
  nextRoot: string | undefined
): T {
  const copy: Record<string, unknown> = {
    ...(step as Record<string, unknown>),
    path: nextPath,
  };
  if (nextRoot === undefined) delete copy.root;
  else copy.root = nextRoot;
  return copy as T;
}

export function applyRelativeStepToRemovedNode(
  splice: SpliceChildrenStep,
  remote: Step
): SpliceChildrenStep {
  if (
    splice.removed.length === 0 ||
    !('path' in remote) ||
    !Array.isArray(remote.path) ||
    ('root' in remote ? remote.root : undefined) !== splice.root ||
    remote.path.length <= splice.path.length ||
    (splice.path.length > 0 && !pathIsAncestor(splice.path, remote.path))
  ) {
    return splice;
  }
  const childIdx = remote.path[splice.path.length];
  if (
    childIdx < splice.index ||
    childIdx >= splice.index + splice.removed.length
  ) {
    return splice;
  }
  const localIdx = childIdx - splice.index;
  const relPath = [0, ...remote.path.slice(splice.path.length + 1)];
  const relStep = withPathAndRoot(remote, relPath, undefined);
  try {
    const updated = applyStepsToValue(
      { children: [cloneValue(splice.removed[localIdx])] },
      [relStep]
    );
    if (updated.children[0]) {
      return {
        ...splice,
        removed: splice.removed.map((n, idx) =>
          idx === localIdx ? updated.children[0] : n
        ),
      };
    }
  } catch {
    // Keep original removed node if relative replay does not apply cleanly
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
    insert: op.insertCount > 0 ? local.insert : [],
    removed: local.removed.slice(
      op.removedOffset,
      op.removedOffset + op.removeCount
    ),
  }));
}

export function transformSingleStepOverRemote(
  step: Step,
  remote: Step
): Step[] {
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
          if (curRoot === remote.root) {
            return step.prev === undefined
              ? []
              : [{ ...step, next: undefined }];
          }
          return [step];
        }
        const movedCrossRoot =
          remote.kind === 'moveNode' &&
          remote.fromRoot === curRoot &&
          remote.fromRoot !== remote.toRoot &&
          (pathEquals(curPath, remote.from) ||
            pathIsAncestor(remote.from, curPath));
        const mapped = mapPoint(
          { offset: rec.offset, path: curPath },
          remote,
          curRoot
        );
        if (!mapped) {
          return step.prev === undefined ? [] : [{ ...step, next: undefined }];
        }
        const nextRoot =
          movedCrossRoot && remote.kind === 'moveNode'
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
          if (nextRoot === undefined) {
            delete nextRec.root;
          } else {
            nextRec.root = nextRoot;
          }
          return [{ ...step, next: nextRec }];
        }
      }
    }
    return [step];
  }

  if (remote.kind === 'rootOp') {
    if (step.kind === 'moveNode') {
      if (step.fromRoot === remote.root || step.toRoot === remote.root) {
        return [];
      }
      return [step];
    }
    const stepRoot = 'root' in step ? step.root : undefined;
    if (stepRoot === remote.root) return [];
    return [step];
  }

  if (remote.kind === 'moveNode') {
    switch (step.kind) {
      case 'spliceText':
      case 'setLeafMarks':
      case 'setProps':
      case 'splitNode':
      case 'joinNodes':
      case 'spliceChildren': {
        const mapped = mapPathAndRootAcrossMove(step.path, step.root, remote);
        return mapped ? [withPathAndRoot(step, mapped.path, mapped.root)] : [];
      }
      default: {
        return [step];
      }
    }
  }

  switch (step.kind) {
    case 'spliceText': {
      const mapped = mapPath(step.path, remote, step.root);
      if (!mapped) return [];
      if (
        remote.kind === 'splitNode' &&
        remote.root === step.root &&
        pathEquals(remote.path, step.path)
      ) {
        const sPos = remote.position;
        const start = step.offset;
        const end = step.offset + step.removed.length;
        const rightPath = [...parentOf(step.path), lastIdx(step.path) + 1];
        if (end <= sPos) return [step];
        if (start >= sPos) {
          return [{ ...step, offset: start - sPos, path: rightPath }];
        }
        const leftRemLen = sPos - start;
        const out: Step[] = [
          {
            ...step,
            insert: step.insert,
            offset: start,
            removed: step.removed.slice(0, leftRemLen),
          },
        ];
        if (end > sPos) {
          out.push({
            ...step,
            insert: '',
            offset: 0,
            path: rightPath,
            removed: step.removed.slice(leftRemLen),
          });
        }
        return out;
      }
      if (
        remote.kind === 'joinNodes' &&
        remote.root === step.root &&
        pathEquals(remote.path, step.path)
      ) {
        const prevPath = [...parentOf(step.path), lastIdx(step.path) - 1];
        return [
          { ...step, offset: step.offset + remote.position, path: prevPath },
        ];
      }
      return [{ ...step, path: mapped }];
    }
    case 'setLeafMarks':
    case 'setProps': {
      if (
        remote.kind === 'joinNodes' &&
        remote.root === step.root &&
        pathEquals(remote.path, step.path)
      ) {
        return [];
      }
      const mapped = mapPath(step.path, remote, step.root);
      return mapped ? [{ ...step, path: mapped }] : [];
    }
    case 'splitNode': {
      const mapped = mapPath(step.path, remote, step.root);
      if (!mapped) return [];
      if (
        remote.kind === 'spliceText' &&
        remote.root === step.root &&
        pathEquals(remote.path, step.path)
      ) {
        const start = remote.offset;
        const end = remote.offset + remote.removed.length;
        const ins = remote.insert.length;
        let nextPos = step.position;
        if (step.position >= end) {
          nextPos = step.position + ins - remote.removed.length;
        } else if (step.position > start) {
          nextPos = start + ins;
        }
        return [{ ...step, path: mapped, position: Math.max(0, nextPos) }];
      }
      return [{ ...step, path: mapped }];
    }
    case 'joinNodes': {
      const mapped = mapPath(step.path, remote, step.root);
      if (!mapped) return [];
      if (
        remote.kind === 'spliceText' &&
        remote.root === step.root &&
        pathEquals(remote.path, [
          ...parentOf(step.path),
          lastIdx(step.path) - 1,
        ])
      ) {
        const delta = remote.insert.length - remote.removed.length;
        return [
          {
            ...step,
            path: mapped,
            position: Math.max(0, step.position + delta),
          },
        ];
      }
      return [{ ...step, path: mapped }];
    }
    case 'spliceChildren': {
      const mapped = mapPath(step.path, remote, step.root);
      if (!mapped) return [];
      const updated = applyRelativeStepToRemovedNode(step, remote);
      return [{ ...updated, path: mapped }];
    }
    case 'moveNode': {
      const nextFrom = mapPath(step.from, remote, step.fromRoot);
      const nextTo = mapPath(step.to, remote, step.toRoot);
      if (!nextFrom || !nextTo) return [];
      return [{ ...step, from: nextFrom, to: nextTo }];
    }
    default: {
      return [step];
    }
  }
}

/** Computes minimal structural replacement steps transforming `before` into `after`. */
export function buildDocumentDiffSteps(
  before: DocumentValue,
  after: DocumentValue
): Step[] {
  if (sameValue(before, after)) return [];
  const steps: Step[] = [];

  if (!sameValue(before.children, after.children)) {
    steps.push({
      index: 0,
      insert: cloneValue(after.children),
      kind: 'spliceChildren',
      path: [],
      removed: cloneValue(before.children),
    });
  }

  const prevRoots = before.roots ?? {};
  const nextRoots = after.roots ?? {};
  for (const rKey of new Set([
    ...Object.keys(prevRoots),
    ...Object.keys(nextRoots),
  ])) {
    if (!isSafeObjectKey(rKey) || rKey === 'main') continue;
    const prevNodes = Object.hasOwn(prevRoots, rKey)
      ? prevRoots[rKey]
      : undefined;
    const nextNodes = Object.hasOwn(nextRoots, rKey)
      ? nextRoots[rKey]
      : undefined;
    if (prevNodes && !nextNodes) {
      steps.push({
        kind: 'rootOp',
        op: 'delete',
        prev: cloneValue(prevNodes),
        root: rKey,
      });
    } else if (!prevNodes && nextNodes) {
      steps.push({
        kind: 'rootOp',
        next: cloneValue(nextNodes),
        op: 'create',
        root: rKey,
      });
    } else if (prevNodes && nextNodes && !sameValue(prevNodes, nextNodes)) {
      steps.push({
        index: 0,
        insert: cloneValue(nextNodes),
        kind: 'spliceChildren',
        path: [],
        removed: cloneValue(prevNodes),
        root: rKey,
      });
    }
  }

  const prevRecords = before.records ?? {};
  const nextRecords = after.records ?? {};
  for (const col of new Set([
    ...Object.keys(prevRecords),
    ...Object.keys(nextRecords),
  ])) {
    if (!isSafeObjectKey(col)) continue;
    const prevCol = Object.hasOwn(prevRecords, col) ? prevRecords[col] : {};
    const nextCol = Object.hasOwn(nextRecords, col) ? nextRecords[col] : {};
    for (const id of new Set([
      ...Object.keys(prevCol ?? {}),
      ...Object.keys(nextCol ?? {}),
    ])) {
      if (!isSafeObjectKey(id)) continue;
      const prevVal =
        prevCol && Object.hasOwn(prevCol, id) ? prevCol[id] : undefined;
      const nextVal =
        nextCol && Object.hasOwn(nextCol, id) ? nextCol[id] : undefined;
      if (!sameValue(prevVal, nextVal)) {
        steps.push({
          collection: col,
          id,
          kind: 'recordOp',
          next: nextVal !== undefined ? cloneValue(nextVal) : undefined,
          prev: prevVal !== undefined ? cloneValue(prevVal) : undefined,
        });
      }
    }
  }

  const prevMeta = before.meta ?? {};
  const nextMeta = after.meta ?? {};
  if (!sameValue(prevMeta, nextMeta)) {
    steps.push({
      kind: 'setMeta',
      next: cloneValue(nextMeta),
      prev: cloneValue(prevMeta),
    });
  }

  return steps;
}
