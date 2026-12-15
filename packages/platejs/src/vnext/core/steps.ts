import {
  assertSafeObjectKey,
  cloneValue,
  getNodeAt,
  isSafeObjectKey,
  pathEquals,
  pathIsAncestor,
} from './clone';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Point,
  Selection,
  Step,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';

/** Callback invoked when an immutable step replaces a node along a spine. */
export type NodeReplaceObserver = (prev: object, next: object) => void;

/** Returns the exact inverse Step that undoes a given Step. */
export function invertStep(step: Step): Step {
  switch (step.kind) {
    case 'spliceText': {
      return {
        insert: step.removed,
        kind: 'spliceText',
        offset: step.offset,
        path: step.path,
        removed: step.insert,
        ...(step.root !== undefined ? { root: step.root } : {}),
      };
    }
    case 'setLeafMarks': {
      return {
        kind: 'setLeafMarks',
        next: step.prev,
        path: step.path,
        prev: step.next,
        ...(step.root !== undefined ? { root: step.root } : {}),
      };
    }
    case 'spliceChildren': {
      return {
        index: step.index,
        insert: step.removed,
        kind: 'spliceChildren',
        path: step.path,
        removed: step.insert,
        ...(step.root !== undefined ? { root: step.root } : {}),
      };
    }
    case 'moveNode': {
      return {
        from: step.to,
        ...(step.toRoot !== undefined ? { fromRoot: step.toRoot } : {}),
        kind: 'moveNode',
        to: step.from,
        ...(step.fromRoot !== undefined ? { toRoot: step.fromRoot } : {}),
      };
    }
    case 'splitNode': {
      return {
        kind: 'joinNodes',
        path: [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
        position: step.position,
        prevProps: step.props,
        ...(step.root !== undefined ? { root: step.root } : {}),
      };
    }
    case 'joinNodes': {
      return {
        kind: 'splitNode',
        path: [
          ...step.path.slice(0, -1),
          Math.max(0, (step.path.at(-1) ?? 1) - 1),
        ],
        position: step.position,
        props: step.prevProps,
        ...(step.root !== undefined ? { root: step.root } : {}),
      };
    }
    case 'setProps': {
      return {
        kind: 'setProps',
        next: step.prev,
        path: step.path,
        prev: step.next,
        ...(step.root !== undefined ? { root: step.root } : {}),
      };
    }
    case 'rootOp': {
      if (step.op === 'create' && step.prev !== undefined) {
        return {
          kind: 'rootOp',
          next: step.prev,
          op: 'create',
          ...(step.next !== undefined ? { prev: step.next } : {}),
          root: step.root,
        };
      }
      return {
        kind: 'rootOp',
        ...(step.prev !== undefined ? { next: step.prev } : {}),
        op: step.op === 'create' ? 'delete' : 'create',
        ...(step.next !== undefined ? { prev: step.next } : {}),
        root: step.root,
      };
    }
    case 'recordOp': {
      return {
        collection: step.collection,
        id: step.id,
        kind: 'recordOp',
        next: step.prev,
        prev: step.next,
      };
    }
    case 'setMeta': {
      return {
        kind: 'setMeta',
        next: step.prev,
        prev: step.next,
      };
    }
    case 'setSelection': {
      return {
        kind: 'setSelection',
        next: step.prev,
        prev: step.next,
      };
    }
    default: {
      throw new Error('Unsupported step kind');
    }
  }
}

/** Returns the reversed sequence of inverse Steps for a step list. */
export function invertSteps(steps: readonly Step[]): Step[] {
  const out = new Array<Step>(steps.length);
  for (let i = 0; i < steps.length; i += 1) {
    out[i] = invertStep(steps[steps.length - 1 - i]);
  }
  return out;
}

function replaceAtPath(
  children: readonly Descendant[],
  path: Path,
  updater: (target: Descendant) => Descendant,
  onReplaceNode?: NodeReplaceObserver
): Descendant[] {
  const depth = path.length;
  if (depth === 0) throw new Error('Invalid empty node path');
  const stack = new Array<readonly Descendant[]>(depth);
  stack[0] = children;
  for (let i = 0; i < depth - 1; i += 1) {
    const parent = stack[i][path[i]];
    if (!parent || !isElementNode(parent)) {
      throw new Error(`Expected element at depth ${i}`);
    }
    stack[i + 1] = parent.children;
  }
  const target = stack[depth - 1][path[depth - 1]];
  if (!target) throw new Error(`Missing node at path [${path.join(',')}]`);
  let updated = updater(target);
  onReplaceNode?.(target, updated);
  for (let i = depth - 1; i >= 1; i -= 1) {
    const nextList = stack[i].slice();
    nextList[path[i]] = updated;
    const parent = stack[i - 1][path[i - 1]] as ElementNode;
    const nextParent: ElementNode = { ...parent, children: nextList };
    onReplaceNode?.(parent, nextParent);
    updated = nextParent;
  }
  const nextRoot = children.slice();
  nextRoot[path[0]] = updated;
  return nextRoot;
}

function spliceList(
  list: readonly Descendant[],
  index: number,
  deleteCount: number,
  insert: readonly Descendant[]
): Descendant[] {
  if (index < 0 || deleteCount < 0 || index + deleteCount > list.length) {
    throw new Error(
      `Invalid splice range index=${index} delete=${deleteCount} len=${list.length}`
    );
  }
  const next = new Array<Descendant>(list.length - deleteCount + insert.length);
  let w = 0;
  for (let i = 0; i < index; i += 1) {
    next[w] = list[i];
    w += 1;
  }
  for (const item of insert) {
    next[w] = item;
    w += 1;
  }
  for (let i = index + deleteCount; i < list.length; i += 1) {
    next[w] = list[i];
    w += 1;
  }
  return next;
}

function spliceAtPath(
  children: readonly Descendant[],
  path: Path,
  index: number,
  deleteCount: number,
  insert: readonly Descendant[],
  onReplaceNode?: NodeReplaceObserver
): Descendant[] {
  if (path.length === 0) {
    return spliceList(children, index, deleteCount, insert);
  }
  return replaceAtPath(
    children,
    path,
    (node) => {
      if (!isElementNode(node)) {
        throw new Error(`Expected element at [${path.join(',')}]`);
      }
      return {
        ...node,
        children: spliceList(node.children, index, deleteCount, insert),
      };
    },
    onReplaceNode
  );
}

function applyPropsPatch<T extends ElementNode | TextNode>(
  node: T,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): T {
  const out: Record<string, unknown> = { ...node };
  for (const key of Object.keys(prev)) {
    if (!isSafeObjectKey(key)) continue;
    if (!Object.hasOwn(next, key) || next[key] === undefined) {
      delete out[key];
    }
  }
  for (const key of Object.keys(next)) {
    if (!isSafeObjectKey(key)) continue;
    const val = next[key];
    if (val === undefined) {
      delete out[key];
    } else {
      out[key] = cloneValue(val);
    }
  }
  return out as T;
}

function getRootChildren(
  value: DocumentValue,
  root?: string
): readonly Descendant[] {
  if (root === undefined) return value.children;
  assertSafeObjectKey(root, 'root name');
  const list =
    value.roots && Object.hasOwn(value.roots, root)
      ? value.roots[root]
      : undefined;
  if (!list) throw new Error(`Unknown named root "${root}"`);
  return list;
}

function withRootChildren(
  value: DocumentValue,
  root: string | undefined,
  nextChildren: readonly Descendant[]
): DocumentValue {
  if (root === undefined) {
    return { ...value, children: nextChildren };
  }
  assertSafeObjectKey(root, 'root name');
  return {
    ...value,
    roots: { ...value.roots, [root]: nextChildren },
  };
}

/** Applies a single canonical Step immutably onto a DocumentValue. */
export function applyStep(
  value: DocumentValue,
  step: Step,
  onReplaceNode?: NodeReplaceObserver
): DocumentValue {
  switch (step.kind) {
    case 'spliceText': {
      const targetChildren = getRootChildren(value, step.root);
      const nextChildren = replaceAtPath(
        targetChildren,
        step.path,
        (node) => {
          if (!isTextNode(node)) {
            throw new Error(`Expected text node at [${step.path.join(',')}]`);
          }
          const remLen = step.removed.length;
          if (
            step.offset < 0 ||
            step.offset + remLen > node.text.length ||
            (remLen > 0 &&
              node.text.slice(step.offset, step.offset + remLen) !==
                step.removed)
          ) {
            throw new Error(`Stale spliceText at [${step.path.join(',')}]`);
          }
          return {
            ...node,
            text:
              node.text.slice(0, step.offset) +
              step.insert +
              node.text.slice(step.offset + remLen),
          };
        },
        onReplaceNode
      );
      return withRootChildren(value, step.root, nextChildren);
    }

    case 'setLeafMarks': {
      const targetChildren = getRootChildren(value, step.root);
      const nextChildren = replaceAtPath(
        targetChildren,
        step.path,
        (node) => {
          if (!isTextNode(node)) {
            throw new Error(`Expected text node at [${step.path.join(',')}]`);
          }
          return applyPropsPatch(node, step.prev, step.next);
        },
        onReplaceNode
      );
      return withRootChildren(value, step.root, nextChildren);
    }

    case 'spliceChildren': {
      const targetChildren = getRootChildren(value, step.root);
      const nextChildren = spliceAtPath(
        targetChildren,
        step.path,
        step.index,
        step.removed.length,
        step.insert,
        onReplaceNode
      );
      return withRootChildren(value, step.root, nextChildren);
    }

    case 'moveNode': {
      if (step.from.length === 0 || step.to.length === 0) {
        throw new Error('moveNode requires non-empty from and to paths');
      }
      const srcChildren = getRootChildren(value, step.fromRoot);
      const node = getNodeAt(srcChildren, step.from);
      if (!node) {
        throw new Error(`Missing node to move at [${step.from.join(',')}]`);
      }
      const fromParent = step.from.slice(0, -1);
      const fromIndex = step.from.at(-1) ?? 0;
      const afterRemove = spliceAtPath(
        srcChildren,
        fromParent,
        fromIndex,
        1,
        [],
        onReplaceNode
      );
      let intermediate = withRootChildren(value, step.fromRoot, afterRemove);
      const dstChildren = getRootChildren(intermediate, step.toRoot);
      const toParent = step.to.slice(0, -1);
      const toIndex = step.to.at(-1) ?? 0;
      const afterInsert = spliceAtPath(
        dstChildren,
        toParent,
        toIndex,
        0,
        [node],
        onReplaceNode
      );
      intermediate = withRootChildren(intermediate, step.toRoot, afterInsert);
      return intermediate;
    }

    case 'splitNode': {
      const targetChildren = getRootChildren(value, step.root);
      const parentPath = step.path.slice(0, -1);
      const idx = step.path.at(-1) ?? 0;
      const node = getNodeAt(targetChildren, step.path);
      if (!node) {
        throw new Error(`Missing node to split at [${step.path.join(',')}]`);
      }
      if (isTextNode(node)) {
        if (step.position < 0 || step.position > node.text.length) {
          throw new Error(
            `splitNode text position ${step.position} out of bounds [0, ${node.text.length}]`
          );
        }
        const left: TextNode = {
          ...node,
          text: node.text.slice(0, step.position),
        };
        const rightProps = cloneValue(step.props);
        const right: TextNode = {
          ...rightProps,
          text: node.text.slice(step.position),
        };
        onReplaceNode?.(node, left);
        const nextChildren = spliceAtPath(
          targetChildren,
          parentPath,
          idx,
          1,
          [left, right],
          onReplaceNode
        );
        return withRootChildren(value, step.root, nextChildren);
      }
      if (step.position < 0 || step.position > node.children.length) {
        throw new Error(
          `splitNode element position ${step.position} out of bounds [0, ${node.children.length}]`
        );
      }
      const left: ElementNode = {
        ...node,
        children: node.children.slice(0, step.position),
      };
      const rightProps = cloneValue(step.props);
      const rightType =
        typeof rightProps.type === 'string' ? rightProps.type : node.type;
      const right: ElementNode = {
        ...rightProps,
        children: node.children.slice(step.position),
        type: rightType,
      };
      onReplaceNode?.(node, left);
      const nextChildren = spliceAtPath(
        targetChildren,
        parentPath,
        idx,
        1,
        [left, right],
        onReplaceNode
      );
      return withRootChildren(value, step.root, nextChildren);
    }

    case 'joinNodes': {
      const targetChildren = getRootChildren(value, step.root);
      const parentPath = step.path.slice(0, -1);
      const idx = step.path.at(-1) ?? 0;
      if (idx <= 0) {
        throw new Error('Cannot join node at index 0');
      }
      const prevPath = [...parentPath, idx - 1];
      const prevNode = getNodeAt(targetChildren, prevPath);
      const curNode = getNodeAt(targetChildren, step.path);
      if (!prevNode || !curNode) {
        throw new Error(`Missing nodes to join at [${step.path.join(',')}]`);
      }
      if (isTextNode(prevNode) && isTextNode(curNode)) {
        const merged: TextNode = {
          ...prevNode,
          text: prevNode.text + curNode.text,
        };
        onReplaceNode?.(prevNode, merged);
        const nextChildren = spliceAtPath(
          targetChildren,
          parentPath,
          idx - 1,
          2,
          [merged],
          onReplaceNode
        );
        return withRootChildren(value, step.root, nextChildren);
      }
      if (isElementNode(prevNode) && isElementNode(curNode)) {
        const merged: ElementNode = {
          ...prevNode,
          children: [...prevNode.children, ...curNode.children],
        };
        onReplaceNode?.(prevNode, merged);
        const nextChildren = spliceAtPath(
          targetChildren,
          parentPath,
          idx - 1,
          2,
          [merged],
          onReplaceNode
        );
        return withRootChildren(value, step.root, nextChildren);
      }
      throw new Error('Cannot join mismatched element/text nodes');
    }

    case 'setProps': {
      const targetChildren = getRootChildren(value, step.root);
      const nextChildren = replaceAtPath(
        targetChildren,
        step.path,
        (node) => applyPropsPatch(node, step.prev, step.next),
        onReplaceNode
      );
      return withRootChildren(value, step.root, nextChildren);
    }

    case 'rootOp': {
      assertSafeObjectKey(step.root, 'root name');
      const nextRoots: Record<string, readonly Descendant[]> = {
        ...value.roots,
      };
      if (step.op === 'create') {
        nextRoots[step.root] = cloneValue(step.next ?? []);
      } else {
        delete nextRoots[step.root];
      }
      return { ...value, roots: nextRoots };
    }

    case 'recordOp': {
      assertSafeObjectKey(step.collection, 'record collection');
      assertSafeObjectKey(step.id, 'record id');
      const prevCols = value.records ?? {};
      const existingCol = Object.hasOwn(prevCols, step.collection)
        ? prevCols[step.collection]
        : undefined;
      const nextCol: Record<string, unknown> = { ...existingCol };
      if (step.next === undefined) {
        delete nextCol[step.id];
      } else {
        nextCol[step.id] = cloneValue(step.next);
      }
      return {
        ...value,
        records: { ...prevCols, [step.collection]: nextCol },
      };
    }

    case 'setMeta': {
      const nextMeta: Record<string, unknown> = { ...value.meta };
      for (const k of Object.keys(step.prev)) {
        if (!isSafeObjectKey(k)) continue;
        if (!Object.hasOwn(step.next, k) || step.next[k] === undefined) {
          delete nextMeta[k];
        }
      }
      for (const k of Object.keys(step.next)) {
        if (!isSafeObjectKey(k)) continue;
        const v = step.next[k];
        if (v === undefined) delete nextMeta[k];
        else nextMeta[k] = cloneValue(v);
      }
      return { ...value, meta: nextMeta };
    }

    case 'setSelection': {
      return value;
    }
    default: {
      return value;
    }
  }
}

/** Applies a sequence of canonical Steps immutably onto a DocumentValue. */
export function applyStepsToValue(
  value: DocumentValue,
  steps: readonly Step[],
  onReplaceNode?: NodeReplaceObserver
): DocumentValue {
  let cur = value;
  for (const step of steps) {
    cur = applyStep(cur, step, onReplaceNode);
  }
  return cur;
}

function hasPathPrefix(path: Path, prefix: Path): boolean {
  if (path.length <= prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
}

/** Maps a node path forward across a canonical Step, or null if removed. */
export function mapPath(path: Path, step: Step, root?: string): Path | null {
  switch (step.kind) {
    case 'rootOp': {
      if (step.op === 'delete' && step.root === root) {
        return null;
      }
      return path;
    }

    case 'spliceChildren': {
      if (step.root !== root) return path;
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
      // Moved node or its descendants follow the move directly.
      if (step.fromRoot === root) {
        if (pathEquals(path, step.from)) {
          return step.toRoot === root ? step.to.slice() : null;
        }
        if (pathIsAncestor(step.from, path)) {
          return step.toRoot === root
            ? [...step.to, ...path.slice(step.from.length)]
            : null;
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
      const parentLen = step.path.length - 1;
      if (path.length <= parentLen) return path;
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
      const parentLen = step.path.length - 1;
      if (path.length <= parentLen) return path;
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
export function mapPoint(
  point: Point,
  step: Step,
  root?: string
): Point | null {
  if (step.kind === 'spliceText') {
    if (step.root !== root || !pathEquals(point.path, step.path)) return point;
    const remLen = step.removed.length;
    const insLen = step.insert.length;
    if (point.offset < step.offset) return point;
    if (point.offset >= step.offset + remLen) {
      return {
        offset: point.offset - remLen + insLen,
        path: point.path,
      };
    }
    return { offset: step.offset + insLen, path: point.path };
  }

  if (
    step.kind === 'splitNode' &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (point.offset > step.position) {
      const nextPath = point.path.slice();
      nextPath[nextPath.length - 1] += 1;
      return { offset: point.offset - step.position, path: nextPath };
    }
    return point;
  }

  if (
    step.kind === 'joinNodes' &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    const nextPath = point.path.slice();
    nextPath[nextPath.length - 1] -= 1;
    return { offset: point.offset + step.position, path: nextPath };
  }

  const nextPath = mapPath(point.path, step, root);
  if (!nextPath) return null;
  if (nextPath === point.path) return point;
  return { offset: point.offset, path: nextPath };
}

/** Maps a structured Selection forward across a canonical Step. */
export function mapSelection(
  selection: Selection | null,
  step: Step
): Selection | null {
  if (!selection) return null;
  if (
    step.kind === 'rootOp' &&
    step.op === 'delete' &&
    selection.kind !== 'record' &&
    selection.root === step.root
  ) {
    return null;
  }
  if (selection.kind === 'text') {
    const anchor = mapPoint(selection.anchor, step, selection.root);
    const focus = mapPoint(selection.focus, step, selection.root);
    if (!anchor || !focus) return null;
    return { ...selection, anchor, focus };
  }
  if (selection.kind === 'multi-range') {
    const ranges = [];
    for (const r of selection.ranges) {
      const anchor = mapPoint(r.anchor, step, selection.root);
      const focus = mapPoint(r.focus, step, selection.root);
      if (anchor && focus) ranges.push({ anchor, focus });
    }
    return ranges.length > 0 ? { ...selection, ranges } : null;
  }
  if (selection.kind === 'grid') {
    const tablePath = mapPath(selection.tablePath, step, selection.root);
    return tablePath ? { ...selection, tablePath } : null;
  }
  return selection;
}

/** Text splice operation tuple used by TP-1 operational transformation. */
export interface TextSpliceOp {
  readonly insert: string;
  readonly offset: number;
  readonly remove: number;
}

// Complete TP-1 OT transform for concurrent text splices across all 6 overlap geometries.
/** Transforms a concurrent text splice against another preserving TP-1 convergence. */
export function transformTextSplice(
  a: TextSpliceOp,
  b: TextSpliceOp,
  aWinsTie: boolean
): TextSpliceOp[] {
  const aStart = a.offset;
  const aEnd = a.offset + a.remove;
  const bStart = b.offset;
  const bEnd = b.offset + b.remove;

  // 1. b strictly before a (or touching at boundary with b first)
  if (
    bEnd < aStart ||
    (bEnd === aStart &&
      (b.remove > 0 || a.remove > 0 || (b.remove === 0 && !aWinsTie)))
  ) {
    return [
      {
        insert: a.insert,
        offset: aStart - b.remove + b.insert.length,
        remove: a.remove,
      },
    ];
  }

  // 2. a strictly before b (or touching at boundary with a first)
  if (
    aEnd < bStart ||
    (aEnd === bStart &&
      (a.remove > 0 || b.remove > 0 || (a.remove === 0 && aWinsTie)))
  ) {
    return [a];
  }

  // 3. a contained within b (bStart <= aStart && aEnd <= bEnd)
  if (aStart >= bStart && aEnd <= bEnd) {
    if (a.insert.length === 0) return [];
    return [
      {
        insert: a.insert,
        offset: aWinsTie ? bStart : bStart + b.insert.length,
        remove: 0,
      },
    ];
  }

  // 4. a strictly contains b (aStart <= bStart && aEnd >= bEnd, strictly wider)
  if (aStart <= bStart && aEnd >= bEnd) {
    const leftLen = bStart - aStart;
    const rightLen = aEnd - bEnd;
    const ops: TextSpliceOp[] = [];
    if (aWinsTie) {
      if (leftLen > 0 || a.insert.length > 0) {
        ops.push({ insert: a.insert, offset: aStart, remove: leftLen });
      }
      if (rightLen > 0) {
        ops.push({
          insert: '',
          offset: aStart + a.insert.length + b.insert.length,
          remove: rightLen,
        });
      }
    } else {
      if (leftLen > 0) {
        ops.push({ insert: '', offset: aStart, remove: leftLen });
      }
      if (rightLen > 0 || a.insert.length > 0) {
        ops.push({
          insert: a.insert,
          offset: aStart + b.insert.length,
          remove: rightLen,
        });
      }
    }
    return ops;
  }

  // 5. Partial overlap: a starts left of b (aStart < bStart < aEnd < bEnd)
  if (aStart < bStart) {
    return [
      {
        insert: a.insert,
        offset: aStart,
        remove: bStart - aStart,
      },
    ];
  }

  // 6. Partial overlap: a starts inside b (bStart < aStart < bEnd < aEnd)
  return [
    {
      insert: a.insert,
      offset: bStart + b.insert.length,
      remove: aEnd - bEnd,
    },
  ];
}
