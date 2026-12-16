import {
  type ChunkedList,
  chunkedGet,
  chunkedSet,
  chunkedSplice,
  chunkedToArray,
  createChunkedDocValue,
  getDocMainChunks,
} from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  createNullProtoRecord,
  getNodeAt,
  isSafeObjectKey,
  pathEquals,
  sameValue,
} from './clone';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Step,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';

export {
  mapPath,
  mapPoint,
  mapSelection,
  type SpliceIntervalOp,
  type TextSpliceOp,
  transformSpliceInterval,
  transformTextSplice,
} from './step-mapping';

/** Callback invoked when an immutable step replaces a node along a spine. */
export type NodeReplaceObserver = (prev: object, next: object) => void;

/** Session-backed live node tracker for O(1) NodeKey deduplication across arbitrary document sizes. */
export interface NodeLiveTracker {
  readonly hasNodeKey: (node: object) => boolean;
  readonly isLiveNode: (node: object) => boolean;
  readonly markLiveTree: (node: Descendant) => void;
  readonly preserveNodeKey: (prev: object, next: object) => void;
  readonly unmarkLiveTree: (node: Descendant) => void;
  readonly unmarkNode?: (node: object) => void;
}

/** Observer accepted by step application to preserve NodeKeys and track live nodes. */
export type StepNodeObserver = NodeReplaceObserver | NodeLiveTracker;

const STRUCTURAL_NODE_KEYS = new Set(['children', 'text']);

function isTracker(
  observer: StepNodeObserver | undefined
): observer is NodeLiveTracker {
  return typeof observer === 'object' && observer !== null;
}

function getReplaceFn(
  observer: StepNodeObserver | undefined
): NodeReplaceObserver | undefined {
  if (!observer) return undefined;
  return typeof observer === 'function' ? observer : observer.preserveNodeKey;
}

function assertValidIndex(
  value: number,
  min: number,
  max: number,
  label: string
): void {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(
      `Invalid ${label} ${String(value)} (expected integer in [${min}, ${max}])`
    );
  }
}

function assertValidPath(path: Path, allowEmpty = false): void {
  if (!Array.isArray(path) || (!allowEmpty && path.length === 0)) {
    throw new Error('Invalid node path');
  }
  for (const idx of path) {
    if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0) {
      throw new Error(`Invalid path segment "${String(idx)}"`);
    }
  }
}

function cloneTreeWithDedup(
  node: Descendant,
  observer: StepNodeObserver | undefined,
  seenRefs: Set<object>
): Descendant {
  const tracker = isTracker(observer) ? observer : undefined;
  const onReplace = getReplaceFn(observer);
  const isDuplicate =
    seenRefs.has(node) || (tracker !== undefined && tracker.isLiveNode(node));
  seenRefs.add(node);
  const shouldPreserve =
    !isDuplicate &&
    onReplace !== undefined &&
    (tracker === undefined || tracker.hasNodeKey(node));
  if (isTextNode(node)) {
    const cloned = cloneValue(node);
    if (shouldPreserve) onReplace(node, cloned);
    return cloned;
  }
  const nextChildren = node.children.map((c) =>
    cloneTreeWithDedup(c, observer, seenRefs)
  );
  const cloned = { ...cloneValue(node), children: nextChildren };
  if (shouldPreserve) onReplace(node, cloned);
  return cloned;
}

function collectObjectRefs(
  nodes: readonly Descendant[],
  out: Set<object>
): void {
  for (const n of nodes) {
    out.add(n);
    if (isElementNode(n)) collectObjectRefs(n.children, out);
  }
}

/** Reads a node at `path` from a DocumentValue without flattening chunked main children. */
export function getNodeAtDoc(
  value: DocumentValue,
  path: Path,
  root?: string
): Descendant | null {
  if (path.length === 0) return null;
  let cur: Descendant | undefined;
  if (root === undefined) {
    cur = chunkedGet(getDocMainChunks(value), path[0]);
  } else {
    if (!isSafeObjectKey(root)) return null;
    const list =
      value.roots && Object.hasOwn(value.roots, root)
        ? value.roots[root]
        : undefined;
    if (!list) return null;
    const idx0 = path[0];
    if (!Number.isInteger(idx0) || idx0 < 0 || idx0 >= list.length) return null;
    cur = list[idx0];
  }
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isElementNode(cur)) return null;
    const idx = path[i];
    if (!Number.isInteger(idx) || idx < 0 || idx >= cur.children.length) {
      return null;
    }
    cur = cur.children[idx];
  }
  return cur ?? null;
}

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

function replaceAtPathArray(
  children: readonly Descendant[],
  path: Path,
  updater: (target: Descendant) => Descendant,
  onReplaceNode?: NodeReplaceObserver
): Descendant[] {
  assertValidPath(path, false);
  const depth = path.length;
  const stack = new Array<readonly Descendant[]>(depth);
  stack[0] = children;
  for (let i = 0; i < depth - 1; i += 1) {
    const idx = path[i];
    if (idx >= stack[i].length) {
      throw new Error(`Missing parent at depth ${i}`);
    }
    const parent = stack[i][idx];
    if (!parent || !isElementNode(parent)) {
      throw new Error(`Expected element at depth ${i}`);
    }
    stack[i + 1] = parent.children;
  }
  const leafIdx = path[depth - 1];
  if (leafIdx >= stack[depth - 1].length) {
    throw new Error(`Missing node at path [${path.join(',')}]`);
  }
  const target = stack[depth - 1][leafIdx];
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

function replaceAtPathChunked(
  chunks: ChunkedList<Descendant>,
  path: Path,
  updater: (target: Descendant) => Descendant,
  onReplaceNode?: NodeReplaceObserver
): ChunkedList<Descendant> {
  assertValidPath(path, false);
  const idx0 = path[0];
  if (idx0 >= chunks.length) {
    throw new Error(`Missing node at path [${path.join(',')}]`);
  }
  const top = chunkedGet(chunks, idx0);
  if (!top) throw new Error(`Missing node at path [${path.join(',')}]`);
  if (path.length === 1) {
    const updated = updater(top);
    onReplaceNode?.(top, updated);
    return chunkedSet(chunks, idx0, updated);
  }
  if (!isElementNode(top)) {
    throw new Error('Expected element at depth 0');
  }
  const nextChildren = replaceAtPathArray(
    top.children,
    path.slice(1),
    updater,
    onReplaceNode
  );
  const nextTop: ElementNode = { ...top, children: nextChildren };
  onReplaceNode?.(top, nextTop);
  return chunkedSet(chunks, idx0, nextTop);
}

function prepareSpliceInsert(
  insert: readonly Descendant[],
  removed: readonly Descendant[],
  observer: StepNodeObserver | undefined,
  dedupRefs: boolean,
  fallbackList?: readonly Descendant[]
): readonly Descendant[] {
  const tracker = isTracker(observer) ? observer : undefined;
  if (tracker) {
    for (const item of removed) {
      tracker.unmarkLiveTree(item);
    }
  }
  if (!dedupRefs || insert.length === 0) {
    if (tracker) {
      for (const item of insert) {
        tracker.markLiveTree(item);
      }
    }
    return insert;
  }
  const seen = new Set<object>();
  if (!tracker && fallbackList) {
    collectObjectRefs(fallbackList, seen);
  }
  const prepared = insert.map((item) =>
    cloneTreeWithDedup(item, observer, seen)
  );
  if (tracker) {
    for (const item of prepared) {
      tracker.markLiveTree(item);
    }
  }
  return prepared;
}

function collectValidatedRemovals(
  length: number,
  getAt: (i: number) => Descendant | undefined,
  index: number,
  deleteCount: number,
  expectedRemoved?: readonly Descendant[]
): Descendant[] {
  assertValidIndex(index, 0, length, 'splice index');
  assertValidIndex(deleteCount, 0, length - index, 'splice deleteCount');
  const actualRemoved: Descendant[] = [];
  for (let i = 0; i < deleteCount; i += 1) {
    const cur = getAt(index + i);
    if (cur) actualRemoved.push(cur);
    if (
      expectedRemoved &&
      i < expectedRemoved.length &&
      !sameValue(cur, expectedRemoved[i])
    ) {
      throw new Error(
        `Stale spliceChildren removed node mismatch at index ${index + i}`
      );
    }
  }
  return actualRemoved;
}

function spliceList(
  list: readonly Descendant[],
  index: number,
  deleteCount: number,
  insert: readonly Descendant[],
  expectedRemoved?: readonly Descendant[],
  observer?: StepNodeObserver,
  dedupRefs = false
): Descendant[] {
  const actualRemoved = collectValidatedRemovals(
    list.length,
    (i) => list[i],
    index,
    deleteCount,
    expectedRemoved
  );
  const preparedInsert = prepareSpliceInsert(
    insert,
    actualRemoved,
    observer,
    dedupRefs,
    list
  );
  const next = list.slice(0, index);
  next.push(...preparedInsert, ...list.slice(index + deleteCount));
  return next;
}

function makeNestedSpliceUpdater(
  path: Path,
  index: number,
  deleteCount: number,
  insert: readonly Descendant[],
  observer?: StepNodeObserver,
  expectedRemoved?: readonly Descendant[],
  dedupRefs = false
): (node: Descendant) => Descendant {
  return (node) => {
    if (!isElementNode(node)) {
      throw new Error(`Expected element at [${path.join(',')}]`);
    }
    return {
      ...node,
      children: spliceList(
        node.children,
        index,
        deleteCount,
        insert,
        expectedRemoved,
        observer,
        dedupRefs
      ),
    };
  };
}

function spliceAtPathArray(
  children: readonly Descendant[],
  path: Path,
  index: number,
  deleteCount: number,
  insert: readonly Descendant[],
  observer?: StepNodeObserver,
  expectedRemoved?: readonly Descendant[],
  dedupRefs = false
): Descendant[] {
  assertValidPath(path, true);
  if (path.length === 0) {
    return spliceList(
      children,
      index,
      deleteCount,
      insert,
      expectedRemoved,
      observer,
      dedupRefs
    );
  }
  return replaceAtPathArray(
    children,
    path,
    makeNestedSpliceUpdater(
      path,
      index,
      deleteCount,
      insert,
      observer,
      expectedRemoved,
      dedupRefs
    ),
    getReplaceFn(observer)
  );
}

function spliceAtPathChunked(
  chunks: ChunkedList<Descendant>,
  path: Path,
  index: number,
  deleteCount: number,
  insert: readonly Descendant[],
  observer?: StepNodeObserver,
  expectedRemoved?: readonly Descendant[],
  dedupRefs = false
): ChunkedList<Descendant> {
  assertValidPath(path, true);
  if (path.length === 0) {
    const actualRemoved = collectValidatedRemovals(
      chunks.length,
      (i) => chunkedGet(chunks, i),
      index,
      deleteCount,
      expectedRemoved
    );
    const preparedInsert = prepareSpliceInsert(
      insert,
      actualRemoved,
      observer,
      dedupRefs,
      isTracker(observer) ? undefined : chunkedToArray(chunks)
    );
    return chunkedSplice(chunks, index, deleteCount, preparedInsert);
  }
  return replaceAtPathChunked(
    chunks,
    path,
    makeNestedSpliceUpdater(
      path,
      index,
      deleteCount,
      insert,
      observer,
      expectedRemoved,
      dedupRefs
    ),
    getReplaceFn(observer)
  );
}

function applyPropsPatch<T extends ElementNode | TextNode>(
  node: T,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): T {
  const out: Record<string, unknown> = { ...node };
  const isEl = isElementNode(node);
  for (const key of Object.keys(prev)) {
    if (!isSafeObjectKey(key) || STRUCTURAL_NODE_KEYS.has(key)) continue;
    if (key === 'type') continue;
    if (!Object.hasOwn(next, key) || next[key] === undefined) {
      delete out[key];
    }
  }
  for (const key of Object.keys(next)) {
    if (!isSafeObjectKey(key) || STRUCTURAL_NODE_KEYS.has(key)) continue;
    const val = next[key];
    if (key === 'type') {
      if (isEl && typeof val === 'string' && val.length > 0) {
        out.type = val;
      }
      continue;
    }
    if (val === undefined) {
      delete out[key];
    } else {
      out[key] = cloneValue(val);
    }
  }
  return out as T;
}

function getNamedRootChildren(
  value: DocumentValue,
  root: string
): readonly Descendant[] {
  assertSafeObjectKey(root, 'root name');
  const list =
    value.roots && Object.hasOwn(value.roots, root)
      ? value.roots[root]
      : undefined;
  if (!list) throw new Error(`Unknown named root "${root}"`);
  return list;
}

function replaceInRoot(
  value: DocumentValue,
  root: string | undefined,
  path: Path,
  updater: (target: Descendant) => Descendant,
  observer?: StepNodeObserver
): DocumentValue {
  const onReplace = getReplaceFn(observer);
  if (root === undefined) {
    const nextChunks = replaceAtPathChunked(
      getDocMainChunks(value),
      path,
      updater,
      onReplace
    );
    return createChunkedDocValue(
      nextChunks,
      value.roots,
      value.records,
      value.meta
    );
  }
  const nextList = replaceAtPathArray(
    getNamedRootChildren(value, root),
    path,
    updater,
    onReplace
  );
  return createChunkedDocValue(
    getDocMainChunks(value),
    { ...value.roots, [root]: nextList },
    value.records,
    value.meta
  );
}

function spliceInRoot(
  value: DocumentValue,
  root: string | undefined,
  path: Path,
  index: number,
  deleteCount: number,
  insert: readonly Descendant[],
  observer?: StepNodeObserver,
  expectedRemoved?: readonly Descendant[],
  dedupRefs = false
): DocumentValue {
  if (root === undefined) {
    const nextChunks = spliceAtPathChunked(
      getDocMainChunks(value),
      path,
      index,
      deleteCount,
      insert,
      observer,
      expectedRemoved,
      dedupRefs
    );
    return createChunkedDocValue(
      nextChunks,
      value.roots,
      value.records,
      value.meta
    );
  }
  const nextList = spliceAtPathArray(
    getNamedRootChildren(value, root),
    path,
    index,
    deleteCount,
    insert,
    observer,
    expectedRemoved,
    dedupRefs
  );
  return createChunkedDocValue(
    getDocMainChunks(value),
    { ...value.roots, [root]: nextList },
    value.records,
    value.meta
  );
}

/** Applies a single canonical Step immutably onto a DocumentValue. */
export function applyStep(
  value: DocumentValue,
  step: Step,
  observer?: StepNodeObserver
): DocumentValue {
  const onReplaceNode = getReplaceFn(observer);
  const tracker = isTracker(observer) ? observer : undefined;

  switch (step.kind) {
    case 'spliceText': {
      return replaceInRoot(
        value,
        step.root,
        step.path,
        (node) => {
          if (!isTextNode(node)) {
            throw new Error(`Expected text node at [${step.path.join(',')}]`);
          }
          const remLen = step.removed.length;
          if (
            typeof step.offset !== 'number' ||
            !Number.isSafeInteger(step.offset) ||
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
        observer
      );
    }

    case 'setLeafMarks': {
      return replaceInRoot(
        value,
        step.root,
        step.path,
        (node) => {
          if (!isTextNode(node)) {
            throw new Error(`Expected text node at [${step.path.join(',')}]`);
          }
          return applyPropsPatch(node, step.prev, step.next);
        },
        observer
      );
    }

    case 'spliceChildren': {
      return spliceInRoot(
        value,
        step.root,
        step.path,
        step.index,
        step.removed.length,
        step.insert,
        observer,
        step.removed,
        true
      );
    }

    case 'moveNode': {
      assertValidPath(step.from, false);
      assertValidPath(step.to, false);
      const node = getNodeAtDoc(value, step.from, step.fromRoot);
      if (!node) {
        throw new Error(`Missing node to move at [${step.from.join(',')}]`);
      }
      if (step.fromRoot === step.toRoot && pathEquals(step.from, step.to)) {
        return value;
      }
      const fromParent = step.from.slice(0, -1);
      const fromIndex = step.from[fromParent.length];
      // Do not unmark live on move removal; the same node is reinserted immediately below.
      const intermediate = spliceInRoot(
        value,
        step.fromRoot,
        fromParent,
        fromIndex,
        1,
        [],
        onReplaceNode
      );
      const toParent = step.to.slice(0, -1);
      const toIndex = step.to[toParent.length];
      return spliceInRoot(
        intermediate,
        step.toRoot,
        toParent,
        toIndex,
        0,
        [node],
        onReplaceNode
      );
    }

    case 'splitNode': {
      assertValidPath(step.path, false);
      const parentPath = step.path.slice(0, -1);
      const idx = step.path[parentPath.length];
      const node = getNodeAtDoc(value, step.path, step.root);
      if (!node) {
        throw new Error(`Missing node to split at [${step.path.join(',')}]`);
      }
      if (isTextNode(node)) {
        assertValidIndex(
          step.position,
          0,
          node.text.length,
          'splitNode text position'
        );
        const left: TextNode = {
          ...node,
          text: node.text.slice(0, step.position),
        };
        const rightProps = (step.props ? cloneValue(step.props) : {}) as Record<
          string,
          unknown
        >;
        if (
          Object.hasOwn(rightProps, 'type') ||
          Object.hasOwn(rightProps, 'children')
        ) {
          throw new Error(
            'Invalid splitNode props on TextNode: "type" and "children" are forbidden'
          );
        }
        const right: TextNode = {
          ...rightProps,
          text: node.text.slice(step.position),
        };
        onReplaceNode?.(node, left);
        tracker?.markLiveTree(right);
        return spliceInRoot(
          value,
          step.root,
          parentPath,
          idx,
          1,
          [left, right],
          onReplaceNode
        );
      }
      assertValidIndex(
        step.position,
        0,
        node.children.length,
        'splitNode element position'
      );
      const left: ElementNode = {
        ...node,
        children: node.children.slice(0, step.position),
      };
      const rightProps = step.props ? cloneValue(step.props) : {};
      const rightType =
        typeof rightProps.type === 'string' ? rightProps.type : node.type;
      const right: ElementNode = {
        ...rightProps,
        children: node.children.slice(step.position),
        type: rightType,
      };
      onReplaceNode?.(node, left);
      tracker?.markLiveTree(right);
      return spliceInRoot(
        value,
        step.root,
        parentPath,
        idx,
        1,
        [left, right],
        onReplaceNode
      );
    }

    case 'joinNodes': {
      assertValidPath(step.path, false);
      const parentPath = step.path.slice(0, -1);
      const idx = step.path[parentPath.length];
      if (idx <= 0) {
        throw new Error('Cannot join node at index 0');
      }
      const prevNode = getNodeAtDoc(value, [...parentPath, idx - 1], step.root);
      const curNode = getNodeAtDoc(value, step.path, step.root);
      if (!prevNode || !curNode) {
        throw new Error(`Missing nodes to join at [${step.path.join(',')}]`);
      }
      if (isTextNode(prevNode) && isTextNode(curNode)) {
        assertValidIndex(
          step.position,
          prevNode.text.length,
          prevNode.text.length,
          'joinNodes text position'
        );
        const merged: TextNode = {
          ...prevNode,
          text: prevNode.text + curNode.text,
        };
        onReplaceNode?.(prevNode, merged);
        tracker?.unmarkLiveTree(curNode);
        return spliceInRoot(
          value,
          step.root,
          parentPath,
          idx - 1,
          2,
          [merged],
          onReplaceNode
        );
      }
      if (isElementNode(prevNode) && isElementNode(curNode)) {
        assertValidIndex(
          step.position,
          prevNode.children.length,
          prevNode.children.length,
          'joinNodes element position'
        );
        const merged: ElementNode = {
          ...prevNode,
          children: [...prevNode.children, ...curNode.children],
        };
        onReplaceNode?.(prevNode, merged);
        tracker?.unmarkNode?.(curNode);
        return spliceInRoot(
          value,
          step.root,
          parentPath,
          idx - 1,
          2,
          [merged],
          onReplaceNode
        );
      }
      throw new Error('Cannot join mismatched element/text nodes');
    }

    case 'setProps': {
      return replaceInRoot(
        value,
        step.root,
        step.path,
        (node) => applyPropsPatch(node, step.prev, step.next),
        observer
      );
    }

    case 'rootOp': {
      if (step.root === 'main') {
        throw new Error('Reserved root name "main" is forbidden in rootOp');
      }
      if (step.op === 'delete') {
        if (
          step.root === '__proto__' ||
          step.root === 'constructor' ||
          step.root === 'prototype'
        ) {
          throw new Error(`Unsafe root name "${step.root}" is forbidden`);
        }
      } else {
        assertSafeObjectKey(step.root, 'root name');
      }
      const nextRoots = createNullProtoRecord<readonly Descendant[]>();
      if (value.roots) {
        for (const k of Object.keys(value.roots)) {
          if (Object.hasOwn(value.roots, k)) nextRoots[k] = value.roots[k];
        }
      }
      const prevRoot =
        value.roots && Object.hasOwn(value.roots, step.root)
          ? value.roots[step.root]
          : undefined;
      if (prevRoot && tracker) {
        for (const n of prevRoot) tracker.unmarkLiveTree(n);
      }
      if (step.op === 'create') {
        const src = step.next ?? [];
        const seen = new Set<object>();
        const cloned = src.map((item) =>
          cloneTreeWithDedup(item, observer, seen)
        );
        if (tracker) {
          for (const n of cloned) tracker.markLiveTree(n);
        }
        nextRoots[step.root] = cloned;
      } else {
        delete nextRoots[step.root];
      }
      return createChunkedDocValue(
        getDocMainChunks(value),
        Object.keys(nextRoots).length > 0 ? nextRoots : undefined,
        value.records,
        value.meta
      );
    }

    case 'recordOp': {
      assertSafeObjectKey(step.collection, 'record collection');
      assertSafeObjectKey(step.id, 'record id');
      const prevCols = value.records;
      const existingCol =
        prevCols && Object.hasOwn(prevCols, step.collection)
          ? prevCols[step.collection]
          : undefined;
      if (
        step.next === undefined &&
        (!existingCol || !Object.hasOwn(existingCol, step.id))
      ) {
        return value;
      }
      const nextCol = createNullProtoRecord<unknown>();
      if (existingCol) {
        for (const k of Object.keys(existingCol)) {
          if (Object.hasOwn(existingCol, k)) nextCol[k] = existingCol[k];
        }
      }
      if (step.next === undefined) {
        delete nextCol[step.id];
      } else {
        nextCol[step.id] = cloneValue(step.next);
      }
      const nextRecords =
        createNullProtoRecord<Readonly<Record<string, unknown>>>();
      if (prevCols) {
        for (const k of Object.keys(prevCols)) {
          if (Object.hasOwn(prevCols, k)) nextRecords[k] = prevCols[k];
        }
      }
      if (Object.keys(nextCol).length === 0) {
        delete nextRecords[step.collection];
      } else {
        nextRecords[step.collection] = nextCol;
      }
      return createChunkedDocValue(
        getDocMainChunks(value),
        value.roots,
        Object.keys(nextRecords).length > 0 ? nextRecords : undefined,
        value.meta
      );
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
      return createChunkedDocValue(
        getDocMainChunks(value),
        value.roots,
        value.records,
        Object.keys(nextMeta).length > 0 ? nextMeta : undefined
      );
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
  observer?: StepNodeObserver
): DocumentValue {
  let cur = value;
  for (const step of steps) {
    cur = applyStep(cur, step, observer);
  }
  return cur;
}

export { getNodeAt };
