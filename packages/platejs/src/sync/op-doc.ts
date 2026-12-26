import { cloneValue } from '../core/clone';
import { normalizeInline } from './op-text-core';
import {
  asNodeId,
  type Attrs,
  type BaseOrdinalRun,
  type Gap,
  type NodeId,
  normalizeAttrs,
  type OpContainerNode,
  type OpDoc,
  type OpNode,
  type OpTextNode,
  type Revision,
  ROOT_NODE_ID,
} from './op-types';

/**
 * Wraps raw base nodes into an `OpDoc` in O(1) time and O(1) memory with
 * zero eager scan. Untouched nodes resolve deterministically to
 * `r<baseRev>:<ordinal>[.<childOrdinal>...]` across independent clients.
 */
export function createOpDoc(
  children: readonly OpNode[],
  baseRev: Revision = 0,
  rootAttrs?: Attrs
): OpDoc {
  return {
    baseRev,
    root: {
      ...(rootAttrs ? { attrs: rootAttrs } : {}),
      basePrefix: `r${baseRev}:`,
      children,
      id: ROOT_NODE_ID,
      kind: 'container',
      type: 'root',
    },
    rootId: ROOT_NODE_ID,
  };
}

function childPrefix(container: OpContainerNode, containerId: NodeId): string {
  if (container.basePrefix !== undefined) return container.basePrefix;
  return `${containerId}.`;
}

function implicitIdForChild(
  container: OpContainerNode,
  containerId: NodeId,
  index: number
): NodeId | undefined {
  const child = container.children[index];
  if (!child) return undefined;
  if (child.id !== undefined) return child.id;
  if (container.basePrefix === undefined) return undefined;
  const prefix = childPrefix(container, containerId);
  if (container.runs === undefined) {
    return asNodeId(`${prefix}${index}`);
  }
  const { runs } = container;
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const run = runs[mid];
    if (index < run.start) hi = mid - 1;
    else if (index >= run.start + run.len) lo = mid + 1;
    else return asNodeId(`${prefix}${run.base + (index - run.start)}`);
  }
  return undefined;
}

/** Resolves the deterministic NodeId of any child inside `container` without mutating it. */
export function resolveChildId(
  container: OpContainerNode,
  containerId: NodeId,
  index: number
): NodeId {
  const id = implicitIdForChild(container, containerId, index);
  if (id === undefined) {
    throw new Error(
      `Missing node ID at index ${index} of container ${containerId}`
    );
  }
  return id;
}

/** Resolves the deterministic NodeId at a numeric tree path without scanning siblings. */
export function resolveIdAtPath(
  doc: OpDoc,
  path: readonly number[]
): NodeId | null {
  if (path.length === 0) return doc.rootId;
  let cur: OpContainerNode = doc.root;
  let curId: NodeId = doc.rootId;
  for (let i = 0; i < path.length; i += 1) {
    const idx = path[i];
    const child = cur.children[idx];
    if (!child) return null;
    const id = implicitIdForChild(cur, curId, idx);
    if (id === undefined) return null;
    if (i === path.length - 1) return id;
    if (child.kind !== 'container') return null;
    cur =
      child.basePrefix === undefined && child.id === undefined
        ? { ...child, basePrefix: `${id}.` }
        : child;
    curId = id;
  }
  return curId;
}

function spliceRuns(
  container: OpContainerNode,
  index: number,
  deleteCount: number,
  insertCount: number
): readonly BaseOrdinalRun[] | undefined {
  if (container.basePrefix === undefined) return undefined;
  const current: readonly BaseOrdinalRun[] =
    container.runs ??
    (container.children.length > 0
      ? [{ base: 0, len: container.children.length, start: 0 }]
      : []);
  const delta = insertCount - deleteCount;
  const delEnd = index + deleteCount;
  const next: BaseOrdinalRun[] = [];
  for (const run of current) {
    const runEnd = run.start + run.len;
    if (runEnd <= index) {
      next.push(run);
    } else if (run.start >= delEnd) {
      next.push({ base: run.base, len: run.len, start: run.start + delta });
    } else {
      if (run.start < index) {
        next.push({
          base: run.base,
          len: index - run.start,
          start: run.start,
        });
      }
      if (runEnd > delEnd) {
        const skip = delEnd - run.start;
        next.push({
          base: run.base + skip,
          len: runEnd - delEnd,
          start: delEnd + delta,
        });
      }
    }
  }
  return next;
}

/** Stamps explicit ID and basePrefix onto an untouched node when moving/removing it. */
export function materializeIdentity(node: OpNode, id: NodeId): OpNode {
  if (node.kind === 'text') {
    return node.id === id ? node : { ...node, id };
  }
  const basePrefix =
    node.basePrefix !== undefined
      ? node.basePrefix
      : node.id === undefined
        ? `${id}.`
        : undefined;
  return {
    ...node,
    ...(basePrefix !== undefined ? { basePrefix } : {}),
    id,
  };
}

export function withImplicitPrefix(
  node: OpContainerNode,
  id: NodeId
): OpContainerNode {
  if (node.basePrefix !== undefined || node.id !== undefined) return node;
  return { ...node, basePrefix: `${id}.` };
}

interface NodeLocation {
  readonly id: NodeId;
  readonly index: number;
  readonly node: OpNode;
  readonly parent: OpContainerNode | null;
  readonly parentId: NodeId | null;
  readonly path: readonly number[];
}

function findIndexByImplicitOrdinal(
  container: OpContainerNode,
  baseOrd: number
): number {
  if (container.runs === undefined) {
    const child = container.children[baseOrd];
    return child && child.id === undefined ? baseOrd : -1;
  }
  const { runs } = container;
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const run = runs[mid];
    if (baseOrd < run.base) hi = mid - 1;
    else if (baseOrd >= run.base + run.len) lo = mid + 1;
    else {
      const idx = run.start + (baseOrd - run.base);
      return container.children[idx]?.id === undefined ? idx : -1;
    }
  }
  return -1;
}

/**
 * Finds a node by explicit or implicit `NodeId`.
 * Uses O(depth * log R) fast path for untouched implicit IDs before falling
 * back to explicit DFS when a node was moved or inserted.
 */
export function findNode(doc: OpDoc, targetId: NodeId): NodeLocation | null {
  if (targetId === doc.rootId) {
    return {
      id: doc.rootId,
      index: 0,
      node: doc.root,
      parent: null,
      parentId: null,
      path: [],
    };
  }

  const rootPrefix = `r${doc.baseRev}:`;
  if (targetId.startsWith(rootPrefix)) {
    const rest = targetId.slice(rootPrefix.length);
    const parts = rest.split('.');
    let validInts = parts.length > 0;
    const ordinals: number[] = [];
    for (const part of parts) {
      if (!/^\d+$/.test(part)) {
        validInts = false;
        break;
      }
      ordinals.push(Number(part));
    }
    if (validInts) {
      let cur: OpContainerNode = doc.root;
      let curId: NodeId = doc.rootId;
      const path: number[] = [];
      let matched = true;
      for (let depth = 0; depth < ordinals.length; depth += 1) {
        const ord = ordinals[depth];
        let idx = findIndexByImplicitOrdinal(cur, ord);
        if (idx === -1) {
          const expectedId = asNodeId(
            `${rootPrefix}${ordinals.slice(0, depth + 1).join('.')}`
          );
          if (cur.children[ord]?.id === expectedId) {
            idx = ord;
          } else {
            matched = false;
            break;
          }
        }
        const child = cur.children[idx];
        const childId = resolveChildId(cur, curId, idx);
        path.push(idx);
        if (depth === ordinals.length - 1) {
          if (childId === targetId) {
            return {
              id: childId,
              index: idx,
              node:
                child.kind === 'container'
                  ? withImplicitPrefix(child, childId)
                  : child,
              parent: cur,
              parentId: curId,
              path,
            };
          }
          matched = false;
          break;
        }
        if (child.kind !== 'container') {
          matched = false;
          break;
        }
        cur = withImplicitPrefix(child, childId);
        curId = childId;
      }
      if (matched) return null;
    }
  }

  const walk = (
    parent: OpContainerNode,
    parentId: NodeId,
    parentPath: readonly number[]
  ): NodeLocation | null => {
    for (let i = 0; i < parent.children.length; i += 1) {
      const child = parent.children[i];
      const id = resolveChildId(parent, parentId, i);
      const path = [...parentPath, i];
      if (id === targetId) {
        return {
          id,
          index: i,
          node:
            child.kind === 'container' ? withImplicitPrefix(child, id) : child,
          parent,
          parentId,
          path,
        };
      }
      if (child.kind === 'container') {
        const found = walk(withImplicitPrefix(child, id), id, path);
        if (found) return found;
      }
    }
    return null;
  };

  return walk(doc.root, doc.rootId, []);
}

export function isInside(doc: OpDoc, id: NodeId, ancestorId: NodeId): boolean {
  if (id === ancestorId) return false;
  const loc = findNode(doc, id);
  const anc = findNode(doc, ancestorId);
  if (!loc || !anc) return false;
  if (anc.path.length >= loc.path.length) return false;
  for (let i = 0; i < anc.path.length; i += 1) {
    if (loc.path[i] !== anc.path[i]) return false;
  }
  return true;
}

export function prevGap(doc: OpDoc, id: NodeId): Gap {
  const loc = findNode(doc, id);
  if (!loc || !loc.parent || !loc.parentId) {
    throw new Error(`Cannot compute prevGap for ${id}`);
  }
  return {
    after:
      loc.index > 0
        ? resolveChildId(loc.parent, loc.parentId, loc.index - 1)
        : null,
    parent: loc.parentId,
  };
}

export function sameGap(a: Gap, b: Gap): boolean {
  return a.parent === b.parent && a.after === b.after;
}

export function requireNode(doc: OpDoc, targetId: NodeId): NodeLocation {
  const loc = findNode(doc, targetId);
  if (!loc) throw new Error(`Missing node ${targetId}`);
  return loc;
}

export function requireTextNode(doc: OpDoc, targetId: NodeId): OpTextNode {
  const loc = requireNode(doc, targetId);
  if (loc.node.kind !== 'text') {
    throw new Error(`Expected text node ${targetId}`);
  }
  return loc.node;
}

export function requireExplicitId(node: OpNode): NodeId {
  if (node.id === undefined) {
    throw new Error('Expected explicit node id');
  }
  return node.id;
}

export function updateAtPath(
  root: OpContainerNode,
  rootId: NodeId,
  path: readonly number[],
  updater: (node: OpNode, id: NodeId) => OpNode
): OpContainerNode {
  if (path.length === 0) {
    const res = updater(root, rootId);
    if (res.kind !== 'container') throw new Error('Root must remain container');
    return res;
  }
  const idx = path[0];
  const child = root.children[idx];
  if (!child) throw new Error(`Missing child at index ${idx}`);
  const childId = resolveChildId(root, rootId, idx);
  let nextChild: OpNode;
  if (path.length === 1) {
    nextChild = updater(
      child.kind === 'container' ? withImplicitPrefix(child, childId) : child,
      childId
    );
  } else {
    if (child.kind !== 'container') {
      throw new Error(`Expected container at ${childId}`);
    }
    nextChild = updateAtPath(
      withImplicitPrefix(child, childId),
      childId,
      path.slice(1),
      updater
    );
  }
  const nextChildren = root.children.slice();
  nextChildren[idx] = nextChild;
  return { ...root, children: nextChildren };
}

export function spliceContainerAtPath(
  doc: OpDoc,
  containerPath: readonly number[],
  index: number,
  deleteCount: number,
  insertNodes: readonly OpNode[]
): OpDoc {
  const nextRoot = updateAtPath(
    doc.root,
    doc.rootId,
    containerPath,
    (node, id) => {
      if (node.kind !== 'container') {
        throw new Error(`Target ${id} is not a container`);
      }
      const nextChildren = node.children.slice();
      nextChildren.splice(index, deleteCount, ...insertNodes);
      const nextRuns = spliceRuns(node, index, deleteCount, insertNodes.length);
      return {
        ...node,
        children: nextChildren,
        ...(nextRuns !== undefined ? { runs: nextRuns } : {}),
      };
    }
  );
  return { ...doc, root: nextRoot };
}

export function resolveGapIndex(
  doc: OpDoc,
  gap: Gap
): {
  readonly index: number;
  readonly parentLoc: NodeLocation;
} {
  const parentLoc = findNode(doc, gap.parent);
  if (!parentLoc || parentLoc.node.kind !== 'container') {
    throw new Error(`Missing container parent ${gap.parent}`);
  }
  if (gap.after === null) return { index: 0, parentLoc };
  const parent = parentLoc.node;
  for (let i = 0; i < parent.children.length; i += 1) {
    if (resolveChildId(parent, parentLoc.id, i) === gap.after) {
      return { index: i + 1, parentLoc };
    }
  }
  throw new Error(`Missing sibling ${gap.after} in parent ${gap.parent}`);
}

export function cloneNodeWithExplicitIds(node: OpNode, id: NodeId): OpNode {
  if (node.kind === 'text') {
    return {
      ...(node.attrs ? { attrs: cloneValue(node.attrs) } : {}),
      content: normalizeInline(node.content),
      id,
      kind: 'text',
      type: node.type,
    };
  }
  const withPref = withImplicitPrefix(node, id);
  return {
    ...(withPref.attrs ? { attrs: cloneValue(withPref.attrs) } : {}),
    ...(withPref.basePrefix !== undefined
      ? { basePrefix: withPref.basePrefix }
      : {}),
    children: withPref.children.map((c, idx) =>
      cloneNodeWithExplicitIds(c, resolveChildId(withPref, id, idx))
    ),
    id,
    kind: 'container',
    type: withPref.type,
  };
}

export function applyAttrsPatch(
  existing: Attrs | undefined,
  set: Attrs
): Attrs | undefined {
  const next: Record<string, unknown> = existing ? { ...existing } : {};
  for (const [k, v] of Object.entries(set)) {
    if (v === undefined) delete next[k];
    else next[k] = cloneValue(v);
  }
  return normalizeAttrs(next);
}

export function captureWasAttrs(
  existing: Attrs | undefined,
  set: Attrs
): Attrs {
  const was: Record<string, unknown> = {};
  for (const k of Object.keys(set)) {
    was[k] =
      existing && Object.hasOwn(existing, k)
        ? cloneValue(existing[k])
        : undefined;
  }
  return was;
}
