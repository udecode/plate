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

function fail(msg: string): never {
  throw new Error(msg);
}

const getOwn = <T>(
  rec: Readonly<Record<string, T>> | undefined,
  key: string
): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

const nonEmpty = <T extends Record<string, unknown>>(obj: T): T | undefined =>
  Object.keys(obj).length > 0 ? obj : undefined;

const isTracker = (
  observer: StepNodeObserver | undefined
): observer is NodeLiveTracker =>
  typeof observer === 'object' && observer !== null;

const getReplaceFn = (
  observer: StepNodeObserver | undefined
): NodeReplaceObserver | undefined =>
  !observer
    ? undefined
    : typeof observer === 'function'
      ? observer
      : observer.preserveNodeKey;

const isSafeInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);

function assertValidIndex(
  value: number,
  min: number,
  max: number,
  label: string
): void {
  if (!isSafeInt(value) || value < min || value > max) {
    fail(`Invalid ${label} ${String(value)}`);
  }
}

function assertValidPath(path: Path, allowEmpty = false): void {
  if (!Array.isArray(path) || (!allowEmpty && path.length === 0)) {
    fail('Invalid path');
  }
  for (const idx of path) {
    if (!isSafeInt(idx) || idx < 0) {
      fail(`Invalid path segment ${String(idx)}`);
    }
  }
}

const splitPath = (path: Path): readonly [Path, number] => {
  assertValidPath(path);
  return [path.slice(0, -1), path.at(-1) ?? 0];
};

function cloneTreeWithDedup(
  node: Descendant,
  observer: StepNodeObserver | undefined,
  seenRefs: Set<object>
): Descendant {
  const tracker = isTracker(observer) ? observer : undefined;
  const onReplace = getReplaceFn(observer);
  const isDuplicate = seenRefs.has(node) || Boolean(tracker?.isLiveNode(node));
  seenRefs.add(node);
  const cloned = isTextNode(node)
    ? cloneValue(node)
    : {
        ...cloneValue(node),
        children: node.children.map((c) =>
          cloneTreeWithDedup(c, observer, seenRefs)
        ),
      };
  if (!isDuplicate && onReplace && (!tracker || tracker.hasNodeKey(node))) {
    onReplace(node, cloned);
  }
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

const copyNullProto = <T>(
  src?: Readonly<Record<string, T>>
): Record<string, T> => {
  const out = createNullProtoRecord<T>();
  if (src) {
    for (const k of Object.keys(src)) out[k] = src[k];
  }
  return out;
};

const withDoc = (
  value: DocumentValue,
  patch: {
    readonly chunks?: ChunkedList<Descendant>;
    readonly meta?: DocumentValue['meta'];
    readonly records?: DocumentValue['records'];
    readonly roots?: DocumentValue['roots'];
  }
): DocumentValue =>
  createChunkedDocValue(
    patch.chunks ?? getDocMainChunks(value),
    'roots' in patch ? patch.roots : value.roots,
    'records' in patch ? patch.records : value.records,
    'meta' in patch ? patch.meta : value.meta
  );

/** Reads a node at `path` from a DocumentValue without flattening chunked main children. */
export function getNodeAtDoc(
  value: DocumentValue,
  path: Path,
  root?: string
): Descendant | null {
  if (path.length === 0) return null;
  if (root !== undefined) {
    if (!isSafeObjectKey(root)) return null;
    const list = getOwn(value.roots, root);
    return list ? getNodeAt(list, path) : null;
  }
  const top = chunkedGet(getDocMainChunks(value), path[0]);
  if (!top) return null;
  if (path.length === 1) return top;
  return isElementNode(top) ? getNodeAt(top.children, path.slice(1)) : null;
}

const withRoot = <T extends object>(obj: T, root?: string): T =>
  root !== undefined ? { ...obj, root } : obj;

/** Returns the exact inverse Step that undoes a given Step. */
export function invertStep(step: Step): Step {
  switch (step.kind) {
    case 'spliceText':
    case 'spliceChildren': {
      return { ...step, insert: step.removed, removed: step.insert } as Step;
    }
    case 'setLeafMarks':
    case 'setProps':
    case 'recordOp':
    case 'setMeta':
    case 'setSelection': {
      return { ...step, next: step.prev, prev: step.next } as Step;
    }
    case 'moveNode': {
      const out: Record<string, unknown> = {
        from: step.to,
        kind: 'moveNode',
        to: step.from,
      };
      if (step.toRoot !== undefined) out.fromRoot = step.toRoot;
      if (step.fromRoot !== undefined) out.toRoot = step.fromRoot;
      return out as unknown as Step;
    }
    case 'splitNode':
    case 'joinNodes': {
      const isSplit = step.kind === 'splitNode';
      const last = step.path.at(-1);
      return withRoot(
        {
          kind: isSplit ? 'joinNodes' : 'splitNode',
          path: [
            ...step.path.slice(0, -1),
            isSplit ? (last ?? 0) + 1 : Math.max(0, (last ?? 1) - 1),
          ],
          position: step.position,
          ...(isSplit ? { prevProps: step.props } : { props: step.prevProps }),
        },
        step.root
      ) as Step;
    }
    case 'rootOp': {
      const out: Record<string, unknown> = {
        kind: 'rootOp',
        op:
          step.op === 'create' && step.prev === undefined ? 'delete' : 'create',
        root: step.root,
      };
      if (step.prev !== undefined) out.next = step.prev;
      if (step.next !== undefined) out.prev = step.next;
      return out as unknown as Step;
    }
    default: {
      return fail('Unsupported step');
    }
  }
}

/** Returns the reversed sequence of inverse Steps for a step list. */
export function invertSteps(steps: readonly Step[]): Step[] {
  return steps.slice().reverse().map(invertStep);
}

function replaceAtPathArray(
  children: readonly Descendant[],
  path: Path,
  updater: (target: Descendant) => Descendant,
  onReplaceNode?: NodeReplaceObserver
): Descendant[] {
  assertValidPath(path);
  const depth = path.length;
  const stack = new Array<readonly Descendant[]>(depth);
  stack[0] = children;
  for (let i = 0; i < depth - 1; i += 1) {
    const parent = stack[i][path[i]];
    if (!parent || !isElementNode(parent)) {
      fail(`Expected element at depth ${i}`);
    }
    stack[i + 1] = parent.children;
  }
  const target = stack[depth - 1][path[depth - 1]];
  if (!target) fail(`Missing node [${path}]`);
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
  assertValidPath(path);
  const idx0 = path[0];
  const top = idx0 < chunks.length ? chunkedGet(chunks, idx0) : undefined;
  if (!top) fail(`Missing node [${path}]`);
  if (path.length === 1) {
    const updated = updater(top);
    onReplaceNode?.(top, updated);
    return chunkedSet(chunks, idx0, updated);
  }
  if (!isElementNode(top)) fail('Expected element at depth 0');
  const nextTop: ElementNode = {
    ...top,
    children: replaceAtPathArray(
      top.children,
      path.slice(1),
      updater,
      onReplaceNode
    ),
  };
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
    for (const item of removed) tracker.unmarkLiveTree(item);
  }
  let out: readonly Descendant[] = insert;
  if (dedupRefs && insert.length > 0) {
    const seen = new Set<object>();
    if (!tracker && fallbackList) collectObjectRefs(fallbackList, seen);
    out = insert.map((item) => cloneTreeWithDedup(item, observer, seen));
  }
  if (tracker) {
    for (const item of out) tracker.markLiveTree(item);
  }
  return out;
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
      fail(`Stale spliceChildren at ${index + i}`);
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
  return list
    .slice(0, index)
    .concat(preparedInsert, list.slice(index + deleteCount));
}

function applyRecordPatch<T extends Record<string, unknown>>(
  base: T,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  nodeMode?: 'element' | 'text'
): T {
  const out: Record<string, unknown> = { ...base };
  const skip = (key: string) =>
    !isSafeObjectKey(key) ||
    (nodeMode !== undefined && STRUCTURAL_NODE_KEYS.has(key));
  for (const key of Object.keys(prev)) {
    if (skip(key) || (nodeMode !== undefined && key === 'type')) continue;
    if (!Object.hasOwn(next, key) || next[key] === undefined) delete out[key];
  }
  for (const key of Object.keys(next)) {
    if (skip(key)) continue;
    const val = next[key];
    if (nodeMode !== undefined && key === 'type') {
      if (nodeMode === 'element' && typeof val === 'string' && val.length > 0) {
        out.type = val;
      }
      continue;
    }
    if (val === undefined) delete out[key];
    else out[key] = cloneValue(val);
  }
  return out as T;
}

function getNamedRootChildren(
  value: DocumentValue,
  root: string
): readonly Descendant[] {
  assertSafeObjectKey(root, 'root name');
  return getOwn(value.roots, root) ?? fail(`Unknown root "${root}"`);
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
    return withDoc(value, {
      chunks: replaceAtPathChunked(
        getDocMainChunks(value),
        path,
        updater,
        onReplace
      ),
    });
  }
  return withDoc(value, {
    roots: {
      ...value.roots,
      [root]: replaceAtPathArray(
        getNamedRootChildren(value, root),
        path,
        updater,
        onReplace
      ),
    },
  });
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
  assertValidPath(path, true);
  if (path.length > 0) {
    return replaceInRoot(
      value,
      root,
      path,
      (node) => {
        if (!isElementNode(node)) fail(`Expected element [${path}]`);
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
      },
      observer
    );
  }
  if (root === undefined) {
    const chunks = getDocMainChunks(value);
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
    return withDoc(value, {
      chunks: chunkedSplice(chunks, index, deleteCount, preparedInsert),
    });
  }
  return withDoc(value, {
    roots: {
      ...value.roots,
      [root]: spliceList(
        getNamedRootChildren(value, root),
        index,
        deleteCount,
        insert,
        expectedRemoved,
        observer,
        dedupRefs
      ),
    },
  });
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
          if (!isTextNode(node)) fail(`Expected text [${step.path}]`);
          const remLen = step.removed.length;
          assertValidIndex(
            step.offset,
            0,
            node.text.length - remLen,
            'spliceText'
          );
          if (
            remLen > 0 &&
            node.text.slice(step.offset, step.offset + remLen) !== step.removed
          ) {
            fail(`Stale spliceText [${step.path}]`);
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
          if (!isTextNode(node)) fail(`Expected text [${step.path}]`);
          return applyRecordPatch(node, step.prev, step.next, 'text');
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
      const [fromParent, fromIdx] = splitPath(step.from);
      const [toParent, toIdx] = splitPath(step.to);
      const node = getNodeAtDoc(value, step.from, step.fromRoot);
      if (!node) fail(`Missing move node [${step.from}]`);
      if (step.fromRoot === step.toRoot && pathEquals(step.from, step.to)) {
        return value;
      }
      // Do not unmark live on move removal; the same node is reinserted immediately below.
      const intermediate = spliceInRoot(
        value,
        step.fromRoot,
        fromParent,
        fromIdx,
        1,
        [],
        onReplaceNode
      );
      return spliceInRoot(
        intermediate,
        step.toRoot,
        toParent,
        toIdx,
        0,
        [node],
        onReplaceNode
      );
    }

    case 'splitNode': {
      const [parentPath, idx] = splitPath(step.path);
      const node = getNodeAtDoc(value, step.path, step.root);
      if (!node) fail(`Missing split node [${step.path}]`);
      const rightProps = (step.props ? cloneValue(step.props) : {}) as Record<
        string,
        unknown
      >;
      let left: Descendant;
      let right: Descendant;
      if (isTextNode(node)) {
        assertValidIndex(step.position, 0, node.text.length, 'splitNode');
        if (
          Object.hasOwn(rightProps, 'type') ||
          Object.hasOwn(rightProps, 'children')
        ) {
          fail('Invalid splitNode TextNode props');
        }
        left = { ...node, text: node.text.slice(0, step.position) };
        right = { ...rightProps, text: node.text.slice(step.position) };
      } else {
        assertValidIndex(step.position, 0, node.children.length, 'splitNode');
        left = { ...node, children: node.children.slice(0, step.position) };
        right = {
          ...rightProps,
          children: node.children.slice(step.position),
          type:
            typeof rightProps.type === 'string' ? rightProps.type : node.type,
        };
      }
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
      const [parentPath, idx] = splitPath(step.path);
      if (idx <= 0) fail('Cannot join at 0');
      const prevNode = getNodeAtDoc(value, [...parentPath, idx - 1], step.root);
      const curNode = getNodeAtDoc(value, step.path, step.root);
      if (!prevNode || !curNode) fail(`Missing join nodes [${step.path}]`);
      let merged: Descendant;
      if (isTextNode(prevNode) && isTextNode(curNode)) {
        assertValidIndex(
          step.position,
          prevNode.text.length,
          prevNode.text.length,
          'joinNodes'
        );
        merged = { ...prevNode, text: prevNode.text + curNode.text };
        tracker?.unmarkLiveTree(curNode);
      } else if (isElementNode(prevNode) && isElementNode(curNode)) {
        assertValidIndex(
          step.position,
          prevNode.children.length,
          prevNode.children.length,
          'joinNodes'
        );
        merged = {
          ...prevNode,
          children: [...prevNode.children, ...curNode.children],
        };
        tracker?.unmarkNode?.(curNode);
      } else {
        fail('Cannot join mismatched nodes');
      }
      onReplaceNode?.(prevNode, merged);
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

    case 'setProps': {
      return replaceInRoot(
        value,
        step.root,
        step.path,
        (node) =>
          applyRecordPatch(
            node,
            step.prev,
            step.next,
            isElementNode(node) ? 'element' : 'text'
          ),
        observer
      );
    }

    case 'rootOp': {
      if (step.root === 'main') fail('Reserved root "main"');
      if (step.op === 'delete') {
        if (
          step.root === '__proto__' ||
          step.root === 'constructor' ||
          step.root === 'prototype'
        ) {
          fail(`Unsafe root "${step.root}"`);
        }
      } else {
        assertSafeObjectKey(step.root, 'root name');
      }
      const nextRoots = copyNullProto(value.roots);
      const prevRoot = getOwn(value.roots, step.root);
      if (prevRoot && tracker) {
        for (const n of prevRoot) tracker.unmarkLiveTree(n);
      }
      if (step.op === 'create') {
        const seen = new Set<object>();
        const cloned = (step.next ?? []).map((item) =>
          cloneTreeWithDedup(item, observer, seen)
        );
        if (tracker) {
          for (const n of cloned) tracker.markLiveTree(n);
        }
        nextRoots[step.root] = cloned;
      } else {
        delete nextRoots[step.root];
      }
      return withDoc(value, { roots: nonEmpty(nextRoots) });
    }

    case 'recordOp': {
      assertSafeObjectKey(step.collection, 'record collection');
      assertSafeObjectKey(step.id, 'record id');
      const existingCol = getOwn(value.records, step.collection);
      if (
        step.next === undefined &&
        (!existingCol || !Object.hasOwn(existingCol, step.id))
      ) {
        return value;
      }
      const nextCol = copyNullProto(existingCol);
      if (step.next === undefined) {
        delete nextCol[step.id];
      } else {
        nextCol[step.id] = cloneValue(step.next) as Readonly<
          Record<string, unknown>
        >;
      }
      const nextRecords = copyNullProto(value.records);
      if (nonEmpty(nextCol)) nextRecords[step.collection] = nextCol;
      else delete nextRecords[step.collection];
      return withDoc(value, { records: nonEmpty(nextRecords) });
    }

    case 'setMeta': {
      return withDoc(value, {
        meta: nonEmpty(
          applyRecordPatch({ ...value.meta }, step.prev, step.next)
        ),
      });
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
  for (const step of steps) cur = applyStep(cur, step, observer);
  return cur;
}

export { getNodeAt };
