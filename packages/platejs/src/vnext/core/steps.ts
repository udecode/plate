import {
  assertSafeObjectKey,
  cloneValue,
  getNodeAt,
  isSafeObjectKey,
  pathEquals,
  pathIsAncestor,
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
  type TextSpliceOp,
  transformTextSplice,
} from './step-mapping';

/** Callback invoked when an immutable step replaces a node along a spine. */
export type NodeReplaceObserver = (prev: object, next: object) => void;

const STRUCTURAL_NODE_KEYS = new Set(['children', 'text']);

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

function cloneTreePreservingKeys(
  node: Descendant,
  onReplaceNode?: NodeReplaceObserver,
  seenRefs?: Set<object>
): Descendant {
  const isDuplicate = seenRefs !== undefined && seenRefs.has(node);
  seenRefs?.add(node);
  if (isTextNode(node)) {
    const cloned = cloneValue(node);
    if (!isDuplicate) onReplaceNode?.(node, cloned);
    return cloned;
  }
  const nextChildren = node.children.map((c) =>
    cloneTreePreservingKeys(c, onReplaceNode, seenRefs)
  );
  const cloned = { ...cloneValue(node), children: nextChildren };
  if (!isDuplicate) onReplaceNode?.(node, cloned);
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

function spliceList(
  list: readonly Descendant[],
  index: number,
  deleteCount: number,
  insert: readonly Descendant[],
  expectedRemoved?: readonly Descendant[],
  onReplaceNode?: NodeReplaceObserver,
  dedupRefs = false
): Descendant[] {
  assertValidIndex(index, 0, list.length, 'splice index');
  assertValidIndex(deleteCount, 0, list.length - index, 'splice deleteCount');
  if (expectedRemoved && expectedRemoved.length > 0) {
    for (let i = 0; i < expectedRemoved.length; i += 1) {
      if (!sameValue(list[index + i], expectedRemoved[i])) {
        throw new Error(
          `Stale spliceChildren removed node mismatch at index ${index + i}`
        );
      }
    }
  }

  let preparedInsert: readonly Descendant[] = insert;
  if (dedupRefs && insert.length > 0) {
    const seen = new Set<object>();
    if (list.length <= 256) {
      collectObjectRefs(list, seen);
    } else {
      const winStart = Math.max(0, index - 4);
      const winEnd = Math.min(list.length, index + deleteCount + 4);
      for (let i = winStart; i < winEnd; i += 1) {
        const n = list[i];
        seen.add(n);
        if (isElementNode(n)) collectObjectRefs(n.children, seen);
      }
    }
    preparedInsert = insert.map((item) =>
      cloneTreePreservingKeys(item, onReplaceNode, seen)
    );
  }

  const next = new Array<Descendant>(
    list.length - deleteCount + preparedInsert.length
  );
  let w = 0;
  for (let i = 0; i < index; i += 1) {
    next[w] = list[i];
    w += 1;
  }
  for (const item of preparedInsert) {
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
  onReplaceNode?: NodeReplaceObserver,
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
      onReplaceNode,
      dedupRefs
    );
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
        children: spliceList(
          node.children,
          index,
          deleteCount,
          insert,
          expectedRemoved,
          onReplaceNode,
          dedupRefs
        ),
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
        onReplaceNode,
        step.removed,
        true
      );
      return withRootChildren(value, step.root, nextChildren);
    }

    case 'moveNode': {
      assertValidPath(step.from, false);
      assertValidPath(step.to, false);
      if (
        step.fromRoot === step.toRoot &&
        (pathEquals(step.from, step.to) || pathIsAncestor(step.from, step.to))
      ) {
        throw new Error(
          `Cannot move node [${step.from.join(',')}] into itself or its descendant [${step.to.join(',')}]`
        );
      }
      const srcChildren = getRootChildren(value, step.fromRoot);
      const node = getNodeAt(srcChildren, step.from);
      if (!node) {
        throw new Error(`Missing node to move at [${step.from.join(',')}]`);
      }
      const fromParent = step.from.slice(0, -1);
      const fromIndex = step.from[fromParent.length];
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
      const toIndex = step.to[toParent.length];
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
      assertValidPath(step.path, false);
      const targetChildren = getRootChildren(value, step.root);
      const parentPath = step.path.slice(0, -1);
      const idx = step.path[parentPath.length];
      const node = getNodeAt(targetChildren, step.path);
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
      assertValidPath(step.path, false);
      const targetChildren = getRootChildren(value, step.root);
      const parentPath = step.path.slice(0, -1);
      const idx = step.path[parentPath.length];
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
        const src = step.next ?? [];
        const seen = new Set<object>();
        nextRoots[step.root] = src.map((item) =>
          cloneTreePreservingKeys(item, onReplaceNode, seen)
        );
      } else {
        delete nextRoots[step.root];
      }
      if (Object.keys(nextRoots).length === 0) {
        const { roots: _omitted, ...rest } = value;
        return rest;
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
      if (
        step.next === undefined &&
        (!existingCol || !Object.hasOwn(existingCol, step.id))
      ) {
        return value;
      }
      const nextCol: Record<string, unknown> = { ...existingCol };
      if (step.next === undefined) {
        delete nextCol[step.id];
      } else {
        nextCol[step.id] = cloneValue(step.next);
      }
      const nextRecords: Record<string, Readonly<Record<string, unknown>>> = {
        ...prevCols,
      };
      if (Object.keys(nextCol).length === 0) {
        delete nextRecords[step.collection];
      } else {
        nextRecords[step.collection] = nextCol;
      }
      if (Object.keys(nextRecords).length === 0) {
        const { records: _omitted, ...rest } = value;
        return rest;
      }
      return { ...value, records: nextRecords };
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
      if (Object.keys(nextMeta).length === 0) {
        const { meta: _omitted, ...rest } = value;
        return rest;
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
