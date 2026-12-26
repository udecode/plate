import {
  type ChunkedList,
  chunkedGet,
  chunkedSet,
  chunkedSplice,
  chunkedToArray,
  createChunkedDocValue,
  getDocMainChunks,
  getRootChunks,
  readChunkedRoot,
} from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  createNullProtoRecord,
  getNodeAt,
  getOwn,
  isSafeObjectKey,
  pathEquals,
  sameValue,
} from './clone';
import type { BatchSpliceGroup, BatchSpliceOp } from './contracts';
import {
  failErr as fail,
  failType,
  isFunction,
  isObj,
  isString,
} from './plugin-utils';
import { countWork } from './ports';
import { mapPath, mapPoint, mapSelection } from './step-mapping';
import {
  applyBatchSpliceGroup as applyBatchSpliceGroupImpl,
  applyStepGroup,
} from './storage/batch-splice';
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

const { hasOwn, keys: objKeys } = Object;
const nonEmpty = <T extends Record<string, unknown>>(obj: T): T | undefined =>
  objKeys(obj).length ? obj : undefined;
const isTracker = (o?: StepNodeObserver): o is NodeLiveTracker => isObj(o);
const getReplaceFn = (o?: StepNodeObserver): NodeReplaceObserver | undefined =>
  isFunction(o) ? o : o?.preserveNodeKey;
const copyNullProto = <T>(
  src?: Readonly<Record<string, T>>
): Record<string, T> => Object.assign(createNullProtoRecord<T>(), src);

function assertIdx(v: number, min: number, max: number, label: string): void {
  if (!Number.isSafeInteger(v) || v < min || v > max) {
    fail(`Invalid ${label} ${String(v)}`);
  }
}

function assertPath(path: Path, allowEmpty = false): void {
  if (!Array.isArray(path) || (!allowEmpty && !path.length)) {
    fail('Invalid path');
  }
  for (const idx of path) {
    if (!Number.isSafeInteger(idx) || idx < 0) {
      fail(`Invalid path segment ${String(idx)}`);
    }
  }
}

const splitPath = (path: Path): readonly [Path, number] => {
  assertPath(path);
  return [path.slice(0, -1), path.at(-1) ?? 0];
};

function cloneDedup(
  node: Descendant,
  tracker: NodeLiveTracker | undefined,
  onReplace: NodeReplaceObserver | undefined,
  seen: Set<object>
): Descendant {
  countWork('canonicalNodes');
  countWork('allocatedNodes');
  const dup = seen.has(node) || Boolean(tracker?.isLiveNode(node));
  seen.add(node);
  const cloned: Descendant = isTextNode(node)
    ? cloneValue(node)
    : {
        ...cloneValue({ ...node, children: undefined }),
        children: node.children.map((c) =>
          cloneDedup(c, tracker, onReplace, seen)
        ),
      };
  if (!dup && onReplace && (!tracker || tracker.hasNodeKey(node))) {
    onReplace(node, cloned);
  }
  return cloned;
}

function collectRefs(nodes: readonly Descendant[], out: Set<object>): void {
  for (const n of nodes) {
    out.add(n);
    if (isElementNode(n)) collectRefs(n.children, out);
  }
}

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
  countWork('pathComponents', path.length);
  if (!path.length) return null;
  if (root !== undefined) {
    const list = isSafeObjectKey(root) ? getOwn(value.roots, root) : undefined;
    return list ? getNodeAt(list, path) : null;
  }
  const top = chunkedGet(getDocMainChunks(value), path[0]);
  return !top
    ? null
    : path.length === 1
      ? top
      : isElementNode(top)
        ? getNodeAt(top.children, path.slice(1))
        : null;
}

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
      return {
        from: step.to,
        kind: 'moveNode',
        to: step.from,
        ...(step.toRoot !== undefined && { fromRoot: step.toRoot }),
        ...(step.fromRoot !== undefined && { toRoot: step.fromRoot }),
      };
    }
    case 'splitNode':
    case 'joinNodes': {
      const sp = step.kind === 'splitNode';
      const last = step.path.at(-1);
      return {
        ...(step.root !== undefined && { root: step.root }),
        kind: sp ? 'joinNodes' : 'splitNode',
        path: [
          ...step.path.slice(0, -1),
          sp ? (last ?? 0) + 1 : Math.max(0, (last ?? 1) - 1),
        ],
        position: step.position,
        ...(sp ? { prevProps: step.props } : { props: step.prevProps }),
      } as Step;
    }
    case 'rootOp': {
      return {
        kind: 'rootOp',
        op:
          step.op === 'create' && step.prev === undefined ? 'delete' : 'create',
        root: step.root,
        ...(step.prev !== undefined && { next: step.prev }),
        ...(step.next !== undefined && { prev: step.next }),
      };
    }
    default: {
      return fail('Unsupported step');
    }
  }
}

/** Returns the reversed sequence of inverse Steps for a step list. */
export const invertSteps = (steps: readonly Step[]): Step[] =>
  steps.slice().reverse().map(invertStep);

function replaceAtArray(
  children: readonly Descendant[],
  path: Path,
  updater: (target: Descendant) => Descendant,
  onReplace?: NodeReplaceObserver
): Descendant[] {
  assertPath(path);
  const depth = path.length;
  countWork('allocatedNodes', depth);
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
  onReplace?.(target, updated);
  for (let i = depth - 1; ; i -= 1) {
    countWork('sequence.copy', stack[i].length);
    const nextList = stack[i].slice();
    nextList[path[i]] = updated;
    if (i === 0) return nextList;
    const parent = stack[i - 1][path[i - 1]] as ElementNode;
    updated = { ...parent, children: nextList };
    onReplace?.(parent, updated);
  }
}

function replaceAtChunked(
  chunks: ChunkedList<Descendant>,
  path: Path,
  updater: (target: Descendant) => Descendant,
  onReplace?: NodeReplaceObserver
): ChunkedList<Descendant> {
  assertPath(path);
  countWork('allocatedNodes');
  const idx0 = path[0];
  const top = idx0 < chunks.length ? chunkedGet(chunks, idx0) : undefined;
  if (!top) fail(`Missing node [${path}]`);
  let updated: Descendant;
  if (path.length === 1) updated = updater(top);
  else {
    if (!isElementNode(top)) fail('Expected element at depth 0');
    updated = {
      ...top,
      children: replaceAtArray(top.children, path.slice(1), updater, onReplace),
    };
  }
  onReplace?.(top, updated);
  return chunkedSet(chunks, idx0, updated);
}

function prepareSpliceInsert(
  insert: readonly Descendant[],
  removed: readonly Descendant[],
  observer: StepNodeObserver | undefined,
  dedupRefs: boolean,
  fallbackList?: readonly Descendant[]
): readonly Descendant[] {
  const tracker = isTracker(observer) ? observer : undefined;
  if (tracker) for (const item of removed) tracker.unmarkLiveTree(item);
  let out = insert;
  if (dedupRefs && insert.length) {
    const seen = new Set<object>();
    if (!tracker && fallbackList) collectRefs(fallbackList, seen);
    const onReplace = getReplaceFn(observer);
    out = insert.map((item) => cloneDedup(item, tracker, onReplace, seen));
  }
  if (tracker) for (const item of out) tracker.markLiveTree(item);
  return out;
}

function checkRemovedAndPrepare(
  list: readonly Descendant[] | ChunkedList<Descendant>,
  index: number,
  deleteCount: number,
  insert: readonly Descendant[],
  observer: StepNodeObserver | undefined,
  expectedRemoved: readonly Descendant[] | undefined,
  dedupRefs: boolean
): readonly Descendant[] {
  const { length } = list;
  assertIdx(index, 0, length, 'splice index');
  assertIdx(deleteCount, 0, length - index, 'splice deleteCount');
  const flat = Array.isArray(list);
  const removed: Descendant[] = [];
  for (let i = 0; i < deleteCount; i += 1) {
    const cur = flat
      ? list[index + i]
      : chunkedGet(list as ChunkedList<Descendant>, index + i);
    if (cur) removed.push(cur);
    if (
      expectedRemoved &&
      i < expectedRemoved.length &&
      !sameValue(cur, expectedRemoved[i])
    ) {
      fail(`Stale spliceChildren at ${index + i}`);
    }
  }
  return prepareSpliceInsert(
    insert,
    removed,
    observer,
    dedupRefs,
    flat
      ? list
      : isTracker(observer)
        ? undefined
        : chunkedToArray(list as ChunkedList<Descendant>)
  );
}

function applyRecordPatch<T extends Record<string, unknown>>(
  base: T,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  nodeMode?: 'element' | 'text'
): T {
  const out: Record<string, unknown> = { ...base };
  const skip = (k: string) =>
    !isSafeObjectKey(k) ||
    (nodeMode !== undefined && (k === 'children' || k === 'text'));
  for (const k of objKeys(prev)) {
    if (skip(k) || (nodeMode !== undefined && k === 'type')) continue;
    if (!hasOwn(next, k) || next[k] === undefined) delete out[k];
  }
  for (const k of objKeys(next)) {
    if (skip(k)) continue;
    const val = next[k];
    if (nodeMode !== undefined && k === 'type') {
      if (nodeMode === 'element' && isString(val) && val) out.type = val;
      continue;
    }
    if (val === undefined) delete out[k];
    else out[k] = cloneValue(val);
  }
  return out as T;
}

function namedRoot(value: DocumentValue, root: string): readonly Descendant[] {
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
  const chunks = replaceAtChunked(
    root === undefined
      ? getDocMainChunks(value)
      : getRootChunks(namedRoot(value, root)),
    path,
    updater,
    getReplaceFn(observer)
  );
  return withDoc(
    value,
    root === undefined
      ? { chunks }
      : { roots: { ...value.roots, [root]: readChunkedRoot(chunks) } }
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
  assertPath(path, true);
  const spliceList = (list: readonly Descendant[]) => {
    const prep = checkRemovedAndPrepare(
      list,
      index,
      deleteCount,
      insert,
      observer,
      expectedRemoved,
      dedupRefs
    );
    countWork('sequence.copy', list.length - deleteCount + prep.length);
    return list.slice(0, index).concat(prep, list.slice(index + deleteCount));
  };
  if (path.length) {
    return replaceInRoot(
      value,
      root,
      path,
      (node) =>
        isElementNode(node)
          ? { ...node, children: spliceList(node.children) }
          : fail(`Expected element [${path}]`),
      observer
    );
  }
  if (root === undefined) {
    const chunks = getDocMainChunks(value);
    const prep = checkRemovedAndPrepare(
      chunks,
      index,
      deleteCount,
      insert,
      observer,
      expectedRemoved,
      dedupRefs
    );
    return withDoc(value, {
      chunks: chunkedSplice(chunks, index, deleteCount, prep),
    });
  }
  return withDoc(value, {
    roots: { ...value.roots, [root]: spliceList(namedRoot(value, root)) },
  });
}

function applyPointStepToNode(
  node: Descendant,
  step: Extract<
    Step,
    { readonly kind: 'setLeafMarks' | 'setProps' | 'spliceText' }
  >
): Descendant {
  if (step.kind !== 'spliceText') {
    if (step.kind === 'setLeafMarks' && !isTextNode(node)) {
      fail(`Expected text [${step.path}]`);
    }
    return applyRecordPatch(
      node,
      step.prev,
      step.next,
      step.kind === 'setProps' && isElementNode(node) ? 'element' : 'text'
    );
  }
  if (!isTextNode(node)) fail(`Expected text [${step.path}]`);
  const remLen = step.removed.length;
  assertIdx(step.offset, 0, node.text.length - remLen, 'spliceText');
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
}

/** Applies a single canonical Step immutably onto a DocumentValue. */
export function applyStep(
  value: DocumentValue,
  step: Step,
  observer?: StepNodeObserver
): DocumentValue {
  const onReplace = getReplaceFn(observer);
  const tracker = isTracker(observer) ? observer : undefined;
  switch (step.kind) {
    case 'setProps':
    case 'setLeafMarks':
    case 'spliceText': {
      return replaceInRoot(
        value,
        step.root,
        step.path,
        (node) => applyPointStepToNode(node, step),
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
      const [fp, fi] = splitPath(step.from);
      const [tp, ti] = splitPath(step.to);
      const node = getNodeAtDoc(value, step.from, step.fromRoot);
      if (!node) fail(`Missing move node [${step.from}]`);
      if (step.fromRoot === step.toRoot && pathEquals(step.from, step.to)) {
        return value;
      }
      const mid = spliceInRoot(value, step.fromRoot, fp, fi, 1, [], onReplace);
      return spliceInRoot(mid, step.toRoot, tp, ti, 0, [node], onReplace);
    }
    case 'splitNode': {
      const [pp, idx] = splitPath(step.path);
      const node = getNodeAtDoc(value, step.path, step.root);
      if (!node) fail(`Missing split node [${step.path}]`);
      const rp = (step.props ? cloneValue(step.props) : {}) as Record<
        string,
        unknown
      >;
      let left: Descendant;
      let right: Descendant;
      if (isTextNode(node)) {
        assertIdx(step.position, 0, node.text.length, 'splitNode');
        if (hasOwn(rp, 'type') || hasOwn(rp, 'children')) {
          fail('Invalid splitNode TextNode props');
        }
        left = { ...node, text: node.text.slice(0, step.position) };
        right = { ...rp, text: node.text.slice(step.position) };
      } else {
        assertIdx(step.position, 0, node.children.length, 'splitNode');
        left = { ...node, children: node.children.slice(0, step.position) };
        right = {
          ...rp,
          children: node.children.slice(step.position),
          type: isString(rp.type) ? rp.type : node.type,
        };
      }
      onReplace?.(node, left);
      tracker?.markLiveTree(right);
      return spliceInRoot(
        value,
        step.root,
        pp,
        idx,
        1,
        [left, right],
        onReplace
      );
    }
    case 'joinNodes': {
      const [pp, idx] = splitPath(step.path);
      if (idx <= 0) fail('Cannot join at 0');
      const prevNode = getNodeAtDoc(value, [...pp, idx - 1], step.root);
      const curNode = getNodeAtDoc(value, step.path, step.root);
      if (!prevNode || !curNode) fail(`Missing join nodes [${step.path}]`);
      const textPair = isTextNode(prevNode) && isTextNode(curNode);
      if (!textPair && !(isElementNode(prevNode) && isElementNode(curNode))) {
        fail('Cannot join mismatched nodes');
      }
      const prevLen = textPair
        ? prevNode.text.length
        : (prevNode as ElementNode).children.length;
      assertIdx(step.position, prevLen, prevLen, 'joinNodes');
      const merged: Descendant = textPair
        ? { ...prevNode, text: prevNode.text + curNode.text }
        : {
            ...prevNode,
            children: [
              ...(prevNode as ElementNode).children,
              ...(curNode as ElementNode).children,
            ],
          };
      if (textPair) tracker?.unmarkLiveTree(curNode);
      else tracker?.unmarkNode?.(curNode);
      onReplace?.(prevNode, merged);
      return spliceInRoot(
        value,
        step.root,
        pp,
        idx - 1,
        2,
        [merged],
        onReplace
      );
    }
    case 'rootOp': {
      if (step.root === 'main') fail('Reserved root "main"');
      assertSafeObjectKey(step.root, 'root name');
      const nextRoots = copyNullProto(value.roots);
      const prep = prepareSpliceInsert(
        step.op === 'create' ? (step.next ?? []) : [],
        getOwn(value.roots, step.root) ?? [],
        observer,
        true
      );
      if (step.op === 'create') nextRoots[step.root] = prep;
      else delete nextRoots[step.root];
      return withDoc(value, { roots: nonEmpty(nextRoots) });
    }
    case 'recordOp': {
      assertSafeObjectKey(step.collection, 'record collection');
      if (!isString(step.id)) failType('Expected record id');
      const col = getOwn(value.records, step.collection);
      if (step.next === undefined && (!col || !hasOwn(col, step.id))) {
        return value;
      }
      const nextCol = copyNullProto(col);
      if (step.next === undefined) delete nextCol[step.id];
      else {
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

const prepareBatch = (
  list: readonly Descendant[],
  op: BatchSpliceOp,
  observer: StepNodeObserver | undefined,
  expected?: readonly Descendant[]
) =>
  checkRemovedAndPrepare(
    list,
    op.index,
    op.deleteCount,
    op.inserted,
    observer,
    expected,
    true
  );

/** Applies an atomic `BatchSpliceGroup` in a single CoW spine copy pass. */
export const batchSplice = (
  value: DocumentValue,
  group: BatchSpliceGroup,
  observer?: StepNodeObserver
): DocumentValue =>
  applyBatchSpliceGroupImpl(value, group, observer, (list, op) =>
    prepareBatch(list, op, observer)
  );

/** Applies a sequence of canonical Steps with single-pass CoW ancestor spine sharing. */
export const applyGroup = (
  value: DocumentValue,
  steps: readonly Step[],
  observer?: StepNodeObserver
): DocumentValue =>
  applyStepGroup(
    value,
    steps,
    observer,
    applyStep,
    applyPointStepToNode,
    (list, op, expected) => prepareBatch(list, op, observer, expected)
  );

/** Applies a sequence of canonical Steps immutably onto a DocumentValue. */
export function applyStepsToValue(
  value: DocumentValue,
  steps: readonly Step[],
  observer?: StepNodeObserver
): DocumentValue {
  return applyGroup(value, steps, observer);
}

/** Step application, inversion, and position-mapping helpers exposed on session hosts. */
export const sessionSteps = {
  applyStep,
  invertSteps,
  mapPath,
  mapPoint,
  mapSelection,
};

export { getNodeAt };
