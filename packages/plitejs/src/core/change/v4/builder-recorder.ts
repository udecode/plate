import { getDefined } from '../../../internal/get-defined';
import { mergeNodeProps } from '../atomic-ops';
import { type ChildRun, normalizeChildRuns } from '../child-runs';
import type { DocumentIndex } from '../document-index';
import { cloneJson, jsonEqual, type JsonRecord } from '../json';
import {
  type DocumentSetPropertyResolver,
  getDocumentPropertyContext,
  type RootChange,
} from '../root-change';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  type JsonPoint,
  nodeProps,
} from '../tokens';
import {
  fromV4TextStream,
  isTextBearingElement,
  textOffsetAtChildPath,
  toV4TextStream,
} from './apply';
import { extractV4Between, propDeltaBetween } from './extract';
import { isEmptyPropDelta, type V4Place, type V4Step } from './types';

type PendingNodeId = Readonly<{
  kind: 'insert_node' | 'split_node' | 'wrap_inline';
  path: readonly number[];
  root: string;
  stepIndex: number;
}>;

type PendingPlaceholderId = Readonly<{
  path: readonly number[];
  placeholderId: string;
  root: string;
}>;

type ResolvedPendingId = Readonly<{
  id: string;
  path: readonly number[];
  root: string;
}>;

const idOf = (node: JsonNode | undefined): string | null =>
  node &&
  isElementNode(node) &&
  typeof node.id === 'string' &&
  node.id.length > 0
    ? node.id
    : null;

const hasMissingOrDuplicateElementId = (
  nodes: readonly JsonNode[]
): boolean => {
  const seen = new Set<string>();
  const visit = (list: readonly JsonNode[]): boolean => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      const id = idOf(node);

      if (!id || seen.has(id)) return true;
      seen.add(id);
      if (visit(node.children)) return true;
    }
    return false;
  };

  return visit(nodes);
};

const hasMissingElementId = (node: JsonNode): boolean => {
  if (!isElementNode(node)) return false;
  if (!idOf(node)) return true;

  for (const child of node.children) {
    if (hasMissingElementId(child)) return true;
  }

  return false;
};

const setNodeIdAtRelPath = (
  node: JsonElementNode,
  relPath: readonly number[],
  resolvedId: string
): JsonElementNode | null => {
  if (relPath.length === 0) {
    return idOf(node) ? null : { ...node, id: resolvedId };
  }
  const idx = getDefined(relPath[0]);
  const child = node.children[idx];

  if (!child || !isElementNode(child)) return null;
  const next = setNodeIdAtRelPath(child, relPath.slice(1), resolvedId);

  if (!next) return null;
  const children = node.children.slice();

  children[idx] = next;
  return { ...node, children };
};

const pathsEqual = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((seg, i) => seg === b[i]);

const hydrateMissingIds = (
  recorded: JsonElementNode,
  live: JsonNode,
  root: string,
  path: readonly number[],
  resolved: ResolvedPendingId[]
): JsonElementNode | null => {
  if (!isElementNode(live)) return null;
  if (recorded.type !== live.type) return null;
  const existingId = idOf(recorded);
  const liveId = idOf(live);

  if (!existingId && !liveId) return null;

  let changed = false;
  const nextId = existingId ?? getDefined(liveId);

  if (!existingId) {
    changed = true;
    resolved.push({ id: nextId, path, root });
  }

  let nextChildren: JsonNode[] | null = null;

  for (let i = 0; i < recorded.children.length; i += 1) {
    const child = getDefined(recorded.children[i]);

    if (!isElementNode(child) || !hasMissingElementId(child)) {
      if (nextChildren) nextChildren.push(child);
      continue;
    }

    const liveChild = live.children[i];

    if (!liveChild) return null;
    const hydrated = hydrateMissingIds(
      child,
      liveChild,
      root,
      [...path, i],
      resolved
    );

    if (!hydrated) return null;
    if (!nextChildren) nextChildren = recorded.children.slice(0, i);
    nextChildren.push(hydrated);
    changed = true;
  }

  if (!changed) return recorded;

  return {
    ...recorded,
    ...(nextChildren ? { children: nextChildren } : {}),
    id: nextId,
  };
};

const replacePlaceholderInNode = (
  node: JsonNode,
  map: ReadonlyMap<string, string>
): JsonNode => {
  if (!isElementNode(node)) return node;
  const currentId = idOf(node);
  const mappedId = currentId ? map.get(currentId) : undefined;
  let nextChildren: JsonNode[] | null = null;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = getDefined(node.children[i]);
    const replaced = replacePlaceholderInNode(child, map);

    if (replaced !== child) {
      if (!nextChildren) nextChildren = node.children.slice(0, i);
      nextChildren.push(replaced);
    } else if (nextChildren) {
      nextChildren.push(child);
    }
  }

  if (!mappedId && !nextChildren) return node;

  return {
    ...node,
    ...(mappedId ? { id: mappedId } : {}),
    ...(nextChildren ? { children: nextChildren } : {}),
  };
};

const replacePlaceholderInPlace = (
  place: V4Place,
  map: ReadonlyMap<string, string>
): V4Place => {
  if ('id' in place) {
    const mapped = map.get(place.id);

    if (mapped) return { ...place, id: mapped };
  }

  return place;
};

const replacePlaceholderInStep = (
  step: V4Step,
  map: ReadonlyMap<string, string>
): V4Step => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text': {
      const target = map.get(step.target);

      return target ? { ...step, target } : step;
    }
    case 'insert_node': {
      const node = replacePlaceholderInNode(step.node, map) as JsonElementNode;
      const to = replacePlaceholderInPlace(step.to, map);

      return node === step.node && to === step.to
        ? step
        : { ...step, node, to };
    }
    case 'remove_node':
    case 'set_props': {
      const id = map.get(step.id);

      return id ? { ...step, id } : step;
    }
    case 'move_node': {
      const id = map.get(step.id) ?? step.id;
      const to = replacePlaceholderInPlace(step.to, map);

      return id === step.id && to === step.to ? step : { ...step, id, to };
    }
    case 'split_node': {
      const id = map.get(step.id) ?? step.id;
      const newId = map.get(step.newId) ?? step.newId;

      return id === step.id && newId === step.newId
        ? step
        : { ...step, id, newId };
    }
    case 'join_nodes': {
      const source = map.get(step.source) ?? step.source;
      const target = map.get(step.target) ?? step.target;

      return source === step.source && target === step.target
        ? step
        : { ...step, source, target };
    }
    case 'wrap_inline': {
      const target = map.get(step.target) ?? step.target;
      const node = replacePlaceholderInNode(step.node, map) as JsonElementNode;

      return target === step.target && node === step.node
        ? step
        : { ...step, node, target };
    }
    case 'unwrap_inline': {
      const id = map.get(step.id) ?? step.id;
      const parent = map.get(step.parent) ?? step.parent;

      return id === step.id && parent === step.parent
        ? step
        : { ...step, id, parent };
    }
    default: {
      return step;
    }
  }
};

const canonicalizeElementTextLeaves = (node: JsonNode): JsonNode => {
  if (!isElementNode(node)) return node;

  let nextChildren: JsonNode[] | null = null;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = getDefined(node.children[i]);
    const normalized = canonicalizeElementTextLeaves(child);

    if (normalized !== child) {
      if (!nextChildren) nextChildren = node.children.slice(0, i);
      nextChildren.push(normalized);
    } else if (nextChildren) {
      nextChildren.push(child);
    }
  }

  const baseChildren = nextChildren ?? node.children;

  if (isTextBearingElement(node) && baseChildren.length > 1) {
    let needsMerge = false;

    for (let i = 0; i < baseChildren.length; i += 1) {
      const curr = getDefined(baseChildren[i]);
      const prev = i > 0 ? baseChildren[i - 1] : undefined;

      if (isTextNode(curr) && prev && isTextNode(prev)) {
        needsMerge = true;
        break;
      }
    }

    if (needsMerge) {
      const stream = toV4TextStream(baseChildren);

      return {
        ...node,
        children: fromV4TextStream(stream.units, stream.emptyLeafMarks),
      };
    }
  }

  return nextChildren ? { ...node, children: nextChildren } : node;
};

const shiftRootPlace = (step: V4Step, root: string, offset: number): V4Step => {
  const normalized =
    step.op === 'insert_node'
      ? {
          ...step,
          node: canonicalizeElementTextLeaves(step.node) as JsonElementNode,
        }
      : step;

  if (offset === 0) return normalized;
  if (
    (normalized.op === 'insert_node' || normalized.op === 'move_node') &&
    'root' in normalized.to &&
    normalized.to.root === root
  ) {
    return {
      ...normalized,
      to: { ...normalized.to, index: normalized.to.index + offset },
    };
  }

  return normalized;
};

const patchNodeIdAtPath = (
  nodes: readonly JsonNode[],
  relPath: readonly number[],
  id: string
): readonly JsonNode[] => {
  if (relPath.length === 0) return nodes;
  const idx = getDefined(relPath[0]);
  const target = nodes[idx];

  if (!target || !isElementNode(target)) return nodes;
  if (relPath.length === 1) {
    if (idOf(target)) return nodes;
    const copy = [...nodes];

    copy[idx] = { ...target, id };
    return copy;
  }
  const nextChildren = patchNodeIdAtPath(target.children, relPath.slice(1), id);

  if (nextChildren === target.children) return nodes;
  const copy = [...nodes];

  copy[idx] = { ...target, children: nextChildren };
  return copy;
};

const parentElementOf = (
  document: DocumentIndex,
  path: readonly number[]
): Readonly<{
  childIndex: number;
  parent: JsonElementNode;
  parentId: string;
}> | null => {
  if (path.length < 2) return null;
  const parent = document.node(path.slice(0, -1));
  const parentId = idOf(parent);

  if (!parentId || !isElementNode(parent)) return null;

  return {
    childIndex: getDefined(path.at(-1)),
    parent,
    parentId,
  };
};

const deleteSubtreeIds = (node: JsonNode, ids: Set<string>) => {
  if (!isElementNode(node)) return;
  const id = idOf(node);

  if (id !== null) ids.delete(id);
  for (const child of node.children) deleteSubtreeIds(child, ids);
};

const collectRecordedTextStreamIds = (steps: readonly V4Step[]) => {
  const ids = new Set<string>();

  for (const step of steps) {
    if (
      step.op === 'insert_text' ||
      step.op === 'delete_text' ||
      step.op === 'format_text'
    ) {
      ids.add(step.target);
    } else if (step.op === 'wrap_inline') {
      ids.add(step.target);
      const wrapperId = idOf(step.node);

      if (wrapperId !== null) ids.add(wrapperId);
    } else if (step.op === 'unwrap_inline') {
      ids.add(step.parent);
      ids.delete(step.id);
    } else if (step.op === 'insert_node') {
      deleteSubtreeIds(step.node, ids);
      if ('offset' in step.to) ids.add(step.to.id);
    } else if (step.op === 'move_node' && 'offset' in step.to) {
      ids.add(step.to.id);
    } else if (step.op === 'remove_node') {
      ids.delete(step.id);
    } else if (step.op === 'join_nodes') {
      ids.delete(step.source);
    } else if (step.op === 'split_node' && ids.has(step.id) && step.newId) {
      ids.add(step.newId);
    }
  }

  return ids;
};

const normalizeRecordedTextStreams = (
  nodes: readonly JsonNode[],
  ids: ReadonlySet<string>
): readonly JsonNode[] => {
  let changed = false;
  const next = nodes.map((node) => {
    if (!isElementNode(node)) return node;

    const children = normalizeRecordedTextStreams(node.children, ids);
    const id = idOf(node);
    const normalize = id !== null && ids.has(id) && !children.some(isTextNode);

    if (!normalize && children === node.children) return node;
    changed = true;

    return {
      ...node,
      children: normalize
        ? fromV4TextStream(toV4TextStream(children).units)
        : children,
    };
  });

  return changed ? next : nodes;
};

const placeForPath = (
  document: DocumentIndex,
  root: string,
  path: readonly number[]
): V4Place | null => {
  if (path.length === 0) return null;
  if (path.length === 1) {
    return { index: path[0], root };
  }
  const info = parentElementOf(document, path);

  if (!info) return null;
  if (isTextBearingElement(info.parent)) {
    return {
      id: info.parentId,
      offset: textOffsetAtChildPath(info.parent, info.childIndex),
    };
  }

  return { id: info.parentId, index: info.childIndex };
};

type V4RecorderSnapshot = Readonly<{
  deletedRoots: readonly string[];
  nextPlaceholder: number;
  pastMutated: boolean;
  pending: readonly PendingNodeId[];
  pendingPlaceholders: readonly PendingPlaceholderId[];
  resetCount: number;
  steps: readonly V4Step[] | null;
}>;

class V4BuilderRecorder {
  private steps: V4Step[] | null = [];
  private pending: PendingNodeId[] = [];
  private pendingPlaceholders: PendingPlaceholderId[] = [];
  private nextPlaceholder = 0;
  private deletedRoots = new Set<string>();
  private pastMutated = false;
  private resetCount = 0;

  get active(): boolean {
    return this.steps !== null;
  }

  get hasPastMutation(): boolean {
    return this.pastMutated;
  }

  get resetCounter(): number {
    return this.resetCount;
  }

  get stepCount(): number {
    return this.steps?.length ?? 0;
  }

  get hasPending(): boolean {
    return this.pending.length > 0 || this.pendingPlaceholders.length > 0;
  }

  get recorded(): readonly V4Step[] | null {
    if (this.steps === null || this.hasPending) return null;

    return [...this.steps];
  }

  sliceRecorded(
    from: number,
    to = this.steps?.length ?? 0
  ): readonly V4Step[] | null {
    if (
      this.steps === null ||
      this.pendingPlaceholders.length > 0 ||
      this.pending.some(
        (entry) => entry.stepIndex >= from && entry.stepIndex < to
      )
    ) {
      return null;
    }

    return from <= to && to <= this.steps.length
      ? this.steps.slice(from, to)
      : null;
  }

  snapshot(): V4RecorderSnapshot {
    return {
      deletedRoots: [...this.deletedRoots],
      nextPlaceholder: this.nextPlaceholder,
      pastMutated: this.pastMutated,
      pending: [...this.pending],
      pendingPlaceholders: [...this.pendingPlaceholders],
      resetCount: this.resetCount,
      steps: this.steps ? [...this.steps] : null,
    };
  }

  restore(snap: V4RecorderSnapshot) {
    this.steps = snap.steps ? [...snap.steps] : null;
    this.pending = [...snap.pending];
    this.pendingPlaceholders = [...snap.pendingPlaceholders];
    this.nextPlaceholder = snap.nextPlaceholder;
    this.deletedRoots = new Set(snap.deletedRoots);
    this.pastMutated = snap.pastMutated;
    this.resetCount = snap.resetCount;
  }

  invalidate() {
    this.steps = null;
    this.pending = [];
    this.pendingPlaceholders = [];
    this.deletedRoots.clear();
  }

  resetTo(steps: readonly V4Step[]) {
    this.steps = [...steps];
    this.pending = [];
    this.pendingPlaceholders = [];
    this.deletedRoots.clear();
    this.pastMutated = true;
    this.resetCount += 1;
  }

  private resolvePendingIdAt(
    root: string,
    path: readonly number[],
    resolvedId: string
  ): boolean {
    if (this.steps === null || !this.hasPending) return false;
    const { steps } = this;
    let resolved = false;

    this.pending = this.pending.filter((entry) => {
      if (entry.root !== root) return true;
      const step = steps[entry.stepIndex];

      if (!step) return true;
      if (pathsEqual(entry.path, path)) {
        if (entry.kind === 'split_node' && step.op === 'split_node') {
          steps[entry.stepIndex] = { ...step, newId: resolvedId };
          resolved = true;
          return false;
        }
        if (entry.kind === 'wrap_inline' && step.op === 'wrap_inline') {
          steps[entry.stepIndex] = {
            ...step,
            node: { ...step.node, id: resolvedId },
          };
          resolved = true;
          return false;
        }
      }
      if (
        entry.kind === 'insert_node' &&
        step.op === 'insert_node' &&
        entry.path.length <= path.length &&
        entry.path.every((seg, i) => seg === path[i])
      ) {
        const nextNode = setNodeIdAtRelPath(
          step.node,
          path.slice(entry.path.length),
          resolvedId
        );

        if (nextNode) {
          steps[entry.stepIndex] = { ...step, node: nextNode };
          resolved = true;
          return hasMissingElementId(nextNode);
        }
      }
      return true;
    });

    if (this.pendingPlaceholders.length > 0) {
      const placeholderMap = new Map<string, string>();

      this.pendingPlaceholders = this.pendingPlaceholders.filter((entry) => {
        if (entry.root !== root || !pathsEqual(entry.path, path)) return true;
        placeholderMap.set(entry.placeholderId, resolvedId);
        resolved = true;
        return false;
      });
      if (placeholderMap.size > 0) {
        for (let i = 0; i < this.steps.length; i += 1) {
          this.steps[i] = replacePlaceholderInStep(
            getDefined(this.steps[i]),
            placeholderMap
          );
        }
      }
    }

    if (resolved) this.pastMutated = true;
    return resolved;
  }

  private allocatePlaceholder(root: string, path: readonly number[]): string {
    const placeholderId = `\0v4-pending:${this.nextPlaceholder}`;

    this.nextPlaceholder += 1;
    this.pendingPlaceholders.push({ path: [...path], placeholderId, root });
    return placeholderId;
  }

  private transformPendingPaths(
    root: string,
    mapPath: (path: readonly number[]) => readonly number[] | null
  ) {
    if (!this.hasPending) return;

    for (let i = 0; i < this.pending.length; i += 1) {
      const entry = getDefined(this.pending[i]);

      if (entry.root !== root) continue;
      const mapped = mapPath(entry.path);

      if (mapped === null) {
        this.invalidate();
        return;
      }
      if (mapped !== entry.path) {
        this.pending[i] = { ...entry, path: [...mapped] };
      }
    }

    for (let i = 0; i < this.pendingPlaceholders.length; i += 1) {
      const entry = getDefined(this.pendingPlaceholders[i]);

      if (entry.root !== root) continue;
      const mapped = mapPath(entry.path);

      if (mapped === null) {
        this.invalidate();
        return;
      }
      if (mapped !== entry.path) {
        this.pendingPlaceholders[i] = { ...entry, path: [...mapped] };
      }
    }
  }

  private shiftPendingForSplice(
    root: string,
    parentPath: readonly number[],
    index: number,
    removeCount: number,
    insertCount: number
  ) {
    if (!this.hasPending || (removeCount === 0 && insertCount === 0)) return;
    const depth = parentPath.length;
    const delta = insertCount - removeCount;

    this.transformPendingPaths(root, (path) => {
      if (path.length <= depth) return path;
      for (let i = 0; i < depth; i += 1) {
        if (path[i] !== parentPath[i]) return path;
      }
      const childIdx = getDefined(path[depth]);

      if (childIdx >= index && childIdx < index + removeCount) {
        return null;
      }
      if (delta !== 0 && childIdx >= index + removeCount) {
        const next = [...path];

        next[depth] = childIdx + delta;
        return next;
      }

      return path;
    });
  }

  private shiftPendingForMove(
    root: string,
    fromPath: readonly number[],
    toPath: readonly number[]
  ) {
    if (!this.hasPending) return;
    const fromParent = fromPath.slice(0, -1);
    const fromIdx = getDefined(fromPath.at(-1));
    const toParent = toPath.slice(0, -1);
    const toIdx = getDefined(toPath.at(-1));

    // moveNodeChange resolves toParent against the pre-removal document;
    // shift toParent into post-removal coordinates before mapping paths.
    let effectiveToParent = toParent;

    if (
      toParent.length > fromParent.length &&
      fromParent.every((seg, i) => seg === toParent[i]) &&
      getDefined(toParent[fromParent.length]) > fromIdx
    ) {
      const shifted = [...toParent];

      shifted[fromParent.length] = getDefined(shifted[fromParent.length]) - 1;
      effectiveToParent = shifted;
    }
    const effectiveToPath = [...effectiveToParent, toIdx];

    this.transformPendingPaths(root, (path) => {
      if (
        path.length >= fromPath.length &&
        fromPath.every((seg, i) => seg === path[i])
      ) {
        return [...effectiveToPath, ...path.slice(fromPath.length)];
      }

      let cur = path;

      if (
        cur.length > fromParent.length &&
        fromParent.every((seg, i) => seg === cur[i]) &&
        getDefined(cur[fromParent.length]) > fromIdx
      ) {
        const next = [...cur];

        next[fromParent.length] = getDefined(next[fromParent.length]) - 1;
        cur = next;
      }
      if (
        cur.length > effectiveToParent.length &&
        effectiveToParent.every((seg, i) => seg === cur[i]) &&
        getDefined(cur[effectiveToParent.length]) >= toIdx
      ) {
        const next = [...cur];

        next[effectiveToParent.length] =
          getDefined(next[effectiveToParent.length]) + 1;
        cur = next;
      }

      return cur;
    });
  }

  private shiftPendingForSplit(
    root: string,
    splitPath: readonly number[],
    position: number
  ) {
    if (!this.hasPending) return;
    const parent = splitPath.slice(0, -1);
    const idx = getDefined(splitPath.at(-1));

    this.transformPendingPaths(root, (path) => {
      if (
        path.length > splitPath.length &&
        splitPath.every((seg, i) => seg === path[i])
      ) {
        const childIdx = getDefined(path[splitPath.length]);

        if (childIdx >= position) {
          return [
            ...parent,
            idx + 1,
            childIdx - position,
            ...path.slice(splitPath.length + 1),
          ];
        }
        return path;
      }
      if (
        path.length > parent.length &&
        parent.every((seg, i) => seg === path[i]) &&
        getDefined(path[parent.length]) > idx
      ) {
        const next = [...path];

        next[parent.length] = getDefined(next[parent.length]) + 1;
        return next;
      }

      return path;
    });
  }

  private shiftPendingForMerge(
    root: string,
    mergePath: readonly number[],
    prevChildCount: number
  ) {
    if (!this.hasPending) return;
    const parent = mergePath.slice(0, -1);
    const idx = getDefined(mergePath.at(-1));

    this.transformPendingPaths(root, (path) => {
      if (
        path.length === mergePath.length &&
        mergePath.every((seg, i) => seg === path[i])
      ) {
        return null;
      }
      if (
        path.length > mergePath.length &&
        mergePath.every((seg, i) => seg === path[i])
      ) {
        return [
          ...parent,
          idx - 1,
          prevChildCount + getDefined(path[mergePath.length]),
          ...path.slice(mergePath.length + 1),
        ];
      }
      if (
        path.length > parent.length &&
        parent.every((seg, i) => seg === path[i]) &&
        getDefined(path[parent.length]) > idx
      ) {
        const next = [...path];

        next[parent.length] = getDefined(next[parent.length]) - 1;
        return next;
      }

      return path;
    });
  }

  private shiftPendingForWrap(
    root: string,
    parentPath: readonly number[],
    index: number,
    count: number
  ) {
    if (!this.hasPending) return;
    const depth = parentPath.length;

    this.transformPendingPaths(root, (path) => {
      if (path.length <= depth) return path;
      for (let i = 0; i < depth; i += 1) {
        if (path[i] !== parentPath[i]) return path;
      }
      const childIdx = getDefined(path[depth]);

      if (childIdx >= index && childIdx < index + count) {
        return [
          ...parentPath,
          index,
          childIdx - index,
          ...path.slice(depth + 1),
        ];
      }
      if (childIdx >= index + count) {
        const next = [...path];

        next[depth] = childIdx - count + 1;
        return next;
      }

      return path;
    });
  }

  private shiftPendingForUnwrap(
    root: string,
    unwrapPath: readonly number[],
    childCount: number
  ) {
    if (!this.hasPending) return;
    const parent = unwrapPath.slice(0, -1);
    const idx = getDefined(unwrapPath.at(-1));

    this.transformPendingPaths(root, (path) => {
      if (
        path.length === unwrapPath.length &&
        unwrapPath.every((seg, i) => seg === path[i])
      ) {
        return null;
      }
      if (
        path.length > unwrapPath.length &&
        unwrapPath.every((seg, i) => seg === path[i])
      ) {
        return [
          ...parent,
          idx + getDefined(path[unwrapPath.length]),
          ...path.slice(unwrapPath.length + 1),
        ];
      }
      if (
        path.length > parent.length &&
        parent.every((seg, i) => seg === path[i]) &&
        getDefined(path[parent.length]) > idx
      ) {
        const next = [...path];

        next[parent.length] = getDefined(next[parent.length]) + childCount - 1;
        return next;
      }

      return path;
    });
  }

  private assignPlaceholders(
    root: string,
    path: readonly number[],
    node: JsonNode
  ): JsonNode {
    if (!isElementNode(node)) return node;

    let nextChildren: JsonNode[] | null = null;

    for (let i = 0; i < node.children.length; i += 1) {
      const child = getDefined(node.children[i]);
      const prepared = this.assignPlaceholders(root, [...path, i], child);

      if (prepared !== child) {
        if (!nextChildren) nextChildren = node.children.slice(0, i);
        nextChildren.push(prepared);
      } else if (nextChildren) {
        nextChildren.push(child);
      }
    }

    const existingId = idOf(node);

    if (existingId && !nextChildren) return node;

    const id = existingId ?? this.allocatePlaceholder(root, path);

    return {
      ...node,
      ...(nextChildren ? { children: nextChildren } : {}),
      id,
    };
  }

  appendRaw(steps: readonly V4Step[]) {
    if (this.steps === null) return;
    if (this.hasPending && steps.some((step) => step.op !== 'patch_record')) {
      this.invalidate();
      return;
    }
    for (const step of steps) {
      if (step.op === 'delete_root') this.deletedRoots.add(step.root);
      else if (step.op === 'create_root') this.deletedRoots.delete(step.root);
    }
    this.steps.push(...steps);
  }

  private ensureRootExists(root: string) {
    if (this.steps === null || root === 'main') return;
    if (this.deletedRoots.has(root)) {
      this.deletedRoots.delete(root);
      this.steps.push({ op: 'create_root', root });
    }
  }

  recordCreateRoot(root: string, children: readonly JsonNode[]) {
    if (this.steps === null) return;
    this.deletedRoots.delete(root);
    this.steps.push({ op: 'create_root', root });
    for (const [index, child] of children.entries()) {
      if (this.steps === null) return;
      if (!isElementNode(child)) {
        this.invalidate();
        return;
      }
      const stepIndex = this.steps.length;
      const cloned = cloneJson(child);

      this.steps.push({
        node: cloned,
        op: 'insert_node',
        to: { index, root },
      });
      if (hasMissingElementId(cloned)) {
        this.pending.push({
          kind: 'insert_node',
          path: [index],
          root,
          stepIndex,
        });
      }
    }
  }

  recordDeleteRoot(
    root: string,
    deletedChildren?: readonly JsonNode[] | (() => readonly JsonNode[])
  ) {
    if (this.steps === null) return;
    if (
      this.pending.some((entry) => entry.root === root) ||
      this.pendingPlaceholders.some((entry) => entry.root === root)
    ) {
      this.invalidate();
      return;
    }
    if (
      this.steps.some((step) => step.op === 'create_root' && step.root === root)
    ) {
      this.invalidate();
      return;
    }
    if (
      deletedChildren &&
      this.steps.some((step) => step.op === 'insert_node')
    ) {
      const resolvedChildren =
        typeof deletedChildren === 'function'
          ? deletedChildren()
          : deletedChildren;

      if (resolvedChildren.length > 0) {
        const deletedIds = new Map<string, JsonElementNode>();
        const collect = (nodes: readonly JsonNode[]) => {
          for (const node of nodes) {
            if (!isElementNode(node)) continue;
            const id = idOf(node);

            if (id) deletedIds.set(id, node);
            collect(node.children);
          }
        };

        collect(resolvedChildren);
        for (let i = 0; i < this.steps.length; i += 1) {
          const step = this.steps[i];

          if (step.op !== 'insert_node') continue;
          if ('root' in step.to && step.to.root === root) continue;
          const insertedId = idOf(step.node);

          if (!insertedId || !deletedIds.has(insertedId)) continue;
          const deletedNode = deletedIds.get(insertedId);

          if (deletedNode && jsonEqual(deletedNode, step.node)) {
            this.steps[i] = { id: insertedId, op: 'move_node', to: step.to };
            this.pastMutated = true;
          } else {
            this.invalidate();
            return;
          }
        }
      }
    }
    this.deletedRoots.add(root);
    this.steps.push({ op: 'delete_root', root });
  }

  recordInsertText(
    document: DocumentIndex,
    path: readonly number[],
    offset: number,
    text: string
  ) {
    if (this.steps === null || text.length === 0) return;
    const info = parentElementOf(document, path);
    const leaf = document.node(path);

    if (!info || !isTextNode(leaf)) {
      this.invalidate();
      return;
    }

    const { text: _t, ...marks } = leaf;
    const streamOffset = textOffsetAtChildPath(
      info.parent,
      info.childIndex,
      offset
    );

    this.steps.push({
      ...(Object.keys(marks).length > 0 ? { marks: cloneJson(marks) } : {}),
      offset: streamOffset,
      op: 'insert_text',
      target: info.parentId,
      text,
    });
  }

  recordRemoveText(
    document: DocumentIndex,
    path: readonly number[],
    offset: number,
    text: string
  ) {
    if (this.steps === null || text.length === 0) return;
    const info = parentElementOf(document, path);

    if (!info) {
      this.invalidate();
      return;
    }

    this.steps.push({
      length: text.length,
      offset: textOffsetAtChildPath(info.parent, info.childIndex, offset),
      op: 'delete_text',
      target: info.parentId,
    });
    const leaf = document.node(path);

    if (
      info.parent.children.length === 1 &&
      isTextNode(leaf) &&
      text.length === leaf.text.length
    ) {
      const marks = nodeProps(leaf);

      if (Object.keys(marks).length > 0) {
        this.steps.push({
          length: 0,
          offset: 0,
          op: 'format_text',
          set: cloneJson(marks),
          target: info.parentId,
        });
      }
    }
  }

  recordInsertNode(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    node: JsonNode
  ) {
    if (this.steps === null) return;
    if (path.length === 1) this.ensureRootExists(root);
    if (isTextNode(node)) {
      this.shiftPendingForSplice(
        root,
        path.slice(0, -1),
        getDefined(path.at(-1)),
        0,
        1
      );
      if (this.steps === null || node.text.length === 0) return;
      const info = parentElementOf(document, path);

      if (!info) {
        this.invalidate();
        return;
      }

      const { text, ...marks } = node;

      this.steps.push({
        ...(Object.keys(marks).length > 0 ? { marks: cloneJson(marks) } : {}),
        offset: textOffsetAtChildPath(info.parent, info.childIndex),
        op: 'insert_text',
        target: info.parentId,
        text,
      });
      return;
    }

    const to = placeForPath(document, root, path);

    if (!to) {
      this.invalidate();
      return;
    }

    this.shiftPendingForSplice(
      root,
      path.slice(0, -1),
      getDefined(path.at(-1)),
      0,
      1
    );
    if (this.steps === null) return;

    const cloned = cloneJson(node);
    const stepIndex = this.steps.length;

    this.steps.push({ node: cloned, op: 'insert_node', to });
    if (hasMissingElementId(cloned)) {
      this.pending.push({
        kind: 'insert_node',
        path: [...path],
        root,
        stepIndex,
      });
    }
  }

  recordRemoveNode(
    document: DocumentIndex,
    root: string,
    path: readonly number[]
  ) {
    if (this.steps === null) return;
    const target = document.node(path);

    this.shiftPendingForSplice(
      root,
      path.slice(0, -1),
      getDefined(path.at(-1)),
      1,
      0
    );
    if (this.steps === null) return;

    if (isTextNode(target)) {
      if (target.text.length === 0) return;
      const info = parentElementOf(document, path);

      if (!info) {
        this.invalidate();
        return;
      }
      this.steps.push({
        length: target.text.length,
        offset: textOffsetAtChildPath(info.parent, info.childIndex),
        op: 'delete_text',
        target: info.parentId,
      });
      return;
    }

    const targetId = idOf(target);

    if (!targetId) {
      this.invalidate();
      return;
    }
    this.steps.push({ id: targetId, op: 'remove_node' });
  }

  recordMoveNode(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    newPath: readonly number[]
  ) {
    if (this.steps === null) return;
    if (
      path.length === newPath.length &&
      path.every((segment, index) => segment === newPath[index])
    ) {
      return;
    }

    const moved = document.node(path);
    const movedId = idOf(moved);

    if (!movedId) {
      this.invalidate();
      return;
    }

    const targetIndex = newPath.at(-1);

    if (targetIndex === undefined) {
      this.invalidate();
      return;
    }

    let to: V4Place;

    if (newPath.length === 1) {
      to = { index: targetIndex, root };
    } else {
      const targetParentPath = newPath.slice(0, -1);
      const targetParent = document.node(targetParentPath);
      const targetParentId = idOf(targetParent);

      if (!targetParentId || !isElementNode(targetParent)) {
        this.invalidate();
        return;
      }

      if (isTextBearingElement(targetParent)) {
        const sourceParentPath = path.slice(0, -1);
        const sameParent =
          sourceParentPath.length === targetParentPath.length &&
          sourceParentPath.every(
            (segment, index) => segment === targetParentPath[index]
          );
        const sourceIndex = path.at(-1);
        const childrenAfterRemove =
          sameParent && sourceIndex !== undefined
            ? targetParent.children.filter((_, idx) => idx !== sourceIndex)
            : targetParent.children;
        const parentAfterRemove: JsonElementNode = {
          ...targetParent,
          children: childrenAfterRemove,
        };

        to = {
          id: targetParentId,
          offset: textOffsetAtChildPath(parentAfterRemove, targetIndex),
        };
      } else {
        to = { id: targetParentId, index: targetIndex };
      }
    }

    this.shiftPendingForMove(root, path, newPath);
    if (this.steps === null) return;
    this.steps.push({ id: movedId, op: 'move_node', to });
  }

  private recordTextLeafMarkDelta(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    node: JsonNode,
    afterProps: JsonRecord,
    offsetInLeaf: number,
    length: number,
    isSetValued: DocumentSetPropertyResolver
  ) {
    const context = getDocumentPropertyContext(
      document,
      path,
      root === 'main' ? null : root
    );
    const delta = propDeltaBetween(nodeProps(node), afterProps, (key) =>
      isSetValued(node, key, context)
    );

    if (isEmptyPropDelta(delta)) return;

    const info = parentElementOf(document, path);

    if (!info || !isTextBearingElement(info.parent) || length === 0) {
      this.invalidate();
      return;
    }

    this.steps?.push({
      ...delta,
      length,
      offset:
        textOffsetAtChildPath(info.parent, info.childIndex) + offsetInLeaf,
      op: 'format_text',
      target: info.parentId,
    });
  }

  recordSplitNode(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    position: number,
    properties: JsonRecord,
    isSetValued: DocumentSetPropertyResolver,
    textSplit?: Readonly<{
      leafIndex: number;
      leftMarks: JsonRecord;
      offset: number;
      rightMarks: JsonRecord;
    }>
  ) {
    if (this.steps === null) return;
    const node = document.node(path);

    if (isTextNode(node)) {
      const beforeProps = nodeProps(node);
      const afterProps = nodeProps({ ...properties, text: '' });
      const marksChanged = !jsonEqual(beforeProps, afterProps);

      if (marksChanged && position >= node.text.length) {
        this.invalidate();
        return;
      }
      this.shiftPendingForSplice(
        root,
        path.slice(0, -1),
        getDefined(path.at(-1)) + 1,
        0,
        1
      );
      if (this.steps !== null && marksChanged) {
        this.recordTextLeafMarkDelta(
          document,
          root,
          path,
          node,
          afterProps,
          position,
          node.text.length - position,
          isSetValued
        );
      }
      return;
    }

    const nodeId = idOf(node);

    if (!nodeId || !isElementNode(node)) {
      this.invalidate();
      return;
    }

    const textBearing = isTextBearingElement(node);
    const stream = textBearing ? toV4TextStream(node.children) : null;
    const at = textBearing
      ? textSplit
        ? textOffsetAtChildPath(node, textSplit.leafIndex) + textSplit.offset
        : textOffsetAtChildPath(node, position)
      : position;
    const baseProps = nodeProps(node);
    const propsDiff: JsonRecord = {};
    const droppedKeys: string[] = [];

    for (const key of Object.keys(baseProps)) {
      if (key === 'id' || key === 'children' || key === 'type') continue;
      if (properties[key] === undefined) droppedKeys.push(key);
    }
    for (const [key, value] of Object.entries(properties)) {
      if (key === 'id' || key === 'children' || value === undefined) continue;
      if (!jsonEqual(baseProps[key], value)) {
        propsDiff[key] = cloneJson(value);
      }
    }

    const leftEmptyFormatDelta =
      stream && textSplit && at === 0
        ? propDeltaBetween(
            stream.units.length === 0 ? (stream.emptyLeafMarks ?? {}) : {},
            textSplit.leftMarks,
            () => false
          )
        : null;
    const rightEmptyFormatDelta =
      stream && textSplit && at === stream.units.length
        ? propDeltaBetween(
            stream.units.length === 0 ? (stream.emptyLeafMarks ?? {}) : {},
            textSplit.rightMarks,
            () => false
          )
        : null;
    const needsRightEmptyFormat =
      rightEmptyFormatDelta !== null &&
      !isEmptyPropDelta(rightEmptyFormatDelta);
    const needsLeftEmptyFormat =
      leftEmptyFormatDelta !== null && !isEmptyPropDelta(leftEmptyFormatDelta);

    this.shiftPendingForSplit(root, path, position);
    if (this.steps === null) return;

    const explicitNewId =
      typeof properties.id === 'string' && properties.id.length > 0
        ? properties.id
        : '';
    const siblingPath = [...path.slice(0, -1), getDefined(path.at(-1)) + 1];
    const needsNewIdRef = droppedKeys.length > 0 || needsRightEmptyFormat;
    const newId =
      explicitNewId.length > 0
        ? explicitNewId
        : needsNewIdRef
          ? this.allocatePlaceholder(root, siblingPath)
          : '';
    const stepIndex = this.steps.length;

    this.steps.push({
      at,
      id: nodeId,
      newId,
      op: 'split_node',
      ...(Object.keys(propsDiff).length > 0 ? { props: propsDiff } : {}),
    });

    if (droppedKeys.length > 0) {
      this.steps.push({ id: newId, op: 'set_props', unset: droppedKeys });
    }
    if (needsLeftEmptyFormat && leftEmptyFormatDelta) {
      this.steps.push({
        ...leftEmptyFormatDelta,
        length: 0,
        offset: 0,
        op: 'format_text',
        target: nodeId,
      });
    }
    if (needsRightEmptyFormat && rightEmptyFormatDelta) {
      this.steps.push({
        ...rightEmptyFormatDelta,
        length: 0,
        offset: 0,
        op: 'format_text',
        target: newId,
      });
    }
    if (!needsNewIdRef && newId.length === 0) {
      this.pending.push({
        kind: 'split_node',
        path: siblingPath,
        root,
        stepIndex,
      });
    }
  }

  recordSplitChain(
    document: DocumentIndex,
    root: string,
    splits: ReadonlyArray<
      Readonly<{
        path: readonly number[];
        position: number;
        properties: JsonRecord;
      }>
    >,
    isSetValued: DocumentSetPropertyResolver
  ) {
    let textSplit:
      | Readonly<{
          leafIndex: number;
          leftMarks: JsonRecord;
          offset: number;
          rightMarks: JsonRecord;
        }>
      | undefined;

    for (let i = 0; i < splits.length; i += 1) {
      if (this.steps === null) return;
      const { path, position, properties } = getDefined(splits[i]);
      const targetNode = document.node(path);

      if (i === 0 && isTextNode(targetNode)) {
        const leftMarks = nodeProps(targetNode);
        const rightMarks = nodeProps({ ...properties, text: '' });

        if (
          splits.length >= 2 &&
          position === 0 &&
          !jsonEqual(leftMarks, rightMarks)
        ) {
          this.invalidate();
          return;
        }
        textSplit = {
          leafIndex: getDefined(path.at(-1)),
          leftMarks,
          offset: position,
          rightMarks,
        };
      }
      this.recordSplitNode(
        document,
        root,
        path,
        position,
        properties,
        isSetValued,
        i === 1 ? textSplit : undefined
      );
    }
  }

  recordMergeNode(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    isSetValued: DocumentSetPropertyResolver
  ) {
    if (this.steps === null) return;
    const node = document.node(path);

    if (isTextNode(node)) {
      const prevIndex = getDefined(path.at(-1)) - 1;

      if (prevIndex < 0) {
        this.invalidate();
        return;
      }

      const prevNode = document.node([...path.slice(0, -1), prevIndex]);

      if (!isTextNode(prevNode)) {
        this.invalidate();
        return;
      }

      this.shiftPendingForSplice(
        root,
        path.slice(0, -1),
        getDefined(path.at(-1)),
        1,
        0
      );
      if (this.steps !== null) {
        this.recordTextLeafMarkDelta(
          document,
          root,
          path,
          node,
          nodeProps(prevNode),
          0,
          node.text.length,
          isSetValued
        );
      }
      return;
    }

    const prevPath = [...path.slice(0, -1), getDefined(path.at(-1)) - 1];
    const prevNode = document.node(prevPath);
    const targetId = idOf(prevNode);
    const sourceId = idOf(node);

    if (!targetId || !sourceId || !isElementNode(prevNode)) {
      this.invalidate();
      return;
    }
    this.shiftPendingForMerge(root, path, prevNode.children.length);
    if (this.steps === null) return;
    this.steps.push({ op: 'join_nodes', source: sourceId, target: targetId });
  }

  recordSetNode(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    newProperties: JsonRecord,
    properties: JsonRecord,
    isSetValued: DocumentSetPropertyResolver,
    textRange?: Readonly<{ end: number; start: number }>
  ) {
    if (this.steps === null) return;
    const node = document.node(path);

    if (textRange && !isTextNode(node)) {
      this.invalidate();
      return;
    }

    let beforeProps = nodeProps(node);
    const afterProps = mergeNodeProps(node, properties, newProperties, false);

    const context = getDocumentPropertyContext(
      document,
      path,
      root === 'main' ? null : root
    );

    if (isElementNode(node)) {
      let targetId = idOf(node);

      if (!jsonEqual(beforeProps.id, afterProps.id)) {
        const filledId =
          beforeProps.id === undefined &&
          typeof afterProps.id === 'string' &&
          afterProps.id.length > 0
            ? afterProps.id
            : null;

        if (!filledId || !this.resolvePendingIdAt(root, path, filledId)) {
          this.invalidate();
          return;
        }
        targetId = filledId;
        beforeProps = { ...beforeProps, id: filledId };
      }

      const delta = propDeltaBetween(beforeProps, afterProps, (key) =>
        isSetValued(node, key, context)
      );

      if (isEmptyPropDelta(delta)) return;
      if (!targetId) {
        this.invalidate();
        return;
      }
      this.steps.push({ ...delta, id: targetId, op: 'set_props' });
      return;
    }

    const delta = propDeltaBetween(beforeProps, afterProps, (key) =>
      isSetValued(node, key, context)
    );

    const info = parentElementOf(document, path);

    if (!info || (textRange && !isTextBearingElement(info.parent))) {
      this.invalidate();
      return;
    }

    if (isEmptyPropDelta(delta)) return;

    if (textRange) {
      const addedLeaves =
        (textRange.start > 0 ? 1 : 0) +
        (textRange.end < node.text.length ? 1 : 0);

      if (addedLeaves > 0) {
        this.shiftPendingForSplice(
          root,
          path.slice(0, -1),
          info.childIndex + 1,
          0,
          addedLeaves
        );
        if (this.steps === null) return;
      }
    }

    if (!textRange && node.text.length === 0) {
      if (info.parent.children.length === 1) {
        this.steps.push({
          ...delta,
          length: 0,
          offset: 0,
          op: 'format_text',
          target: info.parentId,
        });
      } else {
        this.invalidate();
      }
      return;
    }

    this.steps.push({
      ...delta,
      length: textRange ? textRange.end - textRange.start : node.text.length,
      offset:
        textOffsetAtChildPath(info.parent, info.childIndex) +
        (textRange?.start ?? 0),
      op: 'format_text',
      target: info.parentId,
    });
  }

  recordReplaceChildren(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    index: number,
    removeCount: number,
    children: readonly JsonNode[]
  ) {
    if (this.steps === null) return;
    if (removeCount === 0 && children.length === 0) return;
    if (path.length === 0 && children.length > 0) this.ensureRootExists(root);

    if (path.length > 0) {
      const parent = document.node(path);
      const parentId = idOf(parent);

      if (!parentId || !isElementNode(parent)) {
        this.invalidate();
        return;
      }

      if (isTextBearingElement(parent)) {
        this.shiftPendingForSplice(
          root,
          path,
          index,
          removeCount,
          children.length
        );
        if (this.steps === null) return;

        const offset = textOffsetAtChildPath(parent, index);
        let removeLength = 0;

        for (let i = index; i < index + removeCount; i += 1) {
          const child = parent.children[i];

          if (!child) continue;
          removeLength += isElementNode(child) ? 1 : child.text.length;
        }
        if (removeLength > 0) {
          this.steps.push({
            length: removeLength,
            offset,
            op: 'delete_text',
            target: parentId,
          });
        }

        let cursor = offset;

        for (let k = 0; k < children.length; k += 1) {
          const child = getDefined(children[k]);

          if (isElementNode(child)) {
            const prepared = this.assignPlaceholders(
              root,
              [...path, index + k],
              cloneJson(child)
            ) as JsonElementNode;

            this.steps.push({
              node: prepared,
              op: 'insert_node',
              to: { id: parentId, offset: cursor },
            });
            cursor += 1;
          } else if (child.text.length > 0) {
            const { text, ...marks } = child;

            this.steps.push({
              ...(Object.keys(marks).length > 0
                ? { marks: cloneJson(marks) }
                : {}),
              offset: cursor,
              op: 'insert_text',
              target: parentId,
              text,
            });
            cursor += text.length;
          } else if (
            children.length === 1 &&
            index === 0 &&
            removeCount === parent.children.length
          ) {
            const { text: _t, ...nextMarks } = child;
            const prevMarks: JsonRecord =
              removeLength === 0 &&
              parent.children.length === 1 &&
              parent.children[0] &&
              isTextNode(parent.children[0])
                ? (() => {
                    const { text: _pt, ...rest } = parent.children[0];

                    return rest;
                  })()
                : {};
            const delta = propDeltaBetween(prevMarks, nextMarks, () => false);

            if (!isEmptyPropDelta(delta)) {
              this.steps.push({
                ...delta,
                length: 0,
                offset: 0,
                op: 'format_text',
                target: parentId,
              });
            }
          }
        }
        return;
      }
    }

    const parentNode = path.length === 0 ? null : document.node(path);
    const parentId = parentNode === null ? null : idOf(parentNode);

    if (
      path.length > 0 &&
      (!parentId || !parentNode || !isElementNode(parentNode))
    ) {
      this.invalidate();
      return;
    }

    this.shiftPendingForSplice(root, path, index, removeCount, children.length);
    if (this.steps === null) return;

    const removedTopNodes =
      parentNode === null &&
      removeCount > 1 &&
      removeCount < document.nodes.length
        ? document.nodes.slice(index, index + removeCount)
        : null;

    for (let i = 0; i < removeCount; i += 1) {
      const removed =
        parentNode === null
          ? removedTopNodes
            ? removedTopNodes[i]
            : document.node([index + i])
          : isElementNode(parentNode)
            ? parentNode.children[index + i]
            : undefined;
      const removedId = idOf(removed);

      if (!removedId) {
        this.invalidate();
        return;
      }
      this.steps.push({ id: removedId, op: 'remove_node' });
    }

    for (let k = 0; k < children.length; k += 1) {
      const child = getDefined(children[k]);

      if (!isElementNode(child)) {
        this.invalidate();
        return;
      }

      const to: V4Place =
        parentId === null
          ? { index: index + k, root }
          : { id: parentId, index: index + k };
      const stepIndex = this.steps.length;

      this.steps.push({ node: cloneJson(child), op: 'insert_node', to });
      if (hasMissingElementId(child)) {
        this.pending.push({
          kind: 'insert_node',
          path: [...path, index + k],
          root,
          stepIndex,
        });
      }
    }
  }

  recordWrapChildren(
    document: DocumentIndex,
    root: string,
    path: readonly number[],
    index: number,
    count: number,
    wrapper: JsonRecord
  ) {
    if (this.steps === null) return;
    const shell: JsonElementNode = { ...cloneJson(wrapper), children: [] };

    if (path.length > 0) {
      const parent = document.node(path);
      const parentId = idOf(parent);

      if (!parentId || !isElementNode(parent)) {
        this.invalidate();
        return;
      }
      if (isTextBearingElement(parent)) {
        this.shiftPendingForWrap(root, path, index, count);
        if (this.steps === null) return;

        const offset = textOffsetAtChildPath(parent, index);
        let length = 0;

        for (let i = index; i < index + count; i += 1) {
          const child = parent.children[i];

          if (!child) continue;
          length += isElementNode(child) ? 1 : child.text.length;
        }

        const stepIndex = this.steps.length;

        this.steps.push({
          length,
          node: shell,
          offset,
          op: 'wrap_inline',
          target: parentId,
        });
        if (!idOf(shell)) {
          this.pending.push({
            kind: 'wrap_inline',
            path: [...path, index],
            root,
            stepIndex,
          });
        }
        return;
      }
    }

    this.shiftPendingForWrap(root, path, index, count);
    if (this.steps === null) return;

    // Block-level wrap: insert wrapper then move children into it.
    let wrapperId = idOf(shell);

    if (!wrapperId) {
      wrapperId = this.allocatePlaceholder(root, [...path, index]);
      shell.id = wrapperId;
    }

    const parentNode = path.length === 0 ? null : document.node(path);
    const to: V4Place =
      parentNode === null
        ? { index, root }
        : { id: getDefined(idOf(parentNode)), index };

    this.steps.push({ node: shell, op: 'insert_node', to });
    for (let k = 0; k < count; k += 1) {
      const child =
        parentNode === null
          ? document.node([index + k])
          : isElementNode(parentNode)
            ? parentNode.children[index + k]
            : undefined;
      const childId = idOf(child);

      if (!childId) {
        this.invalidate();
        return;
      }
      this.steps.push({
        id: childId,
        op: 'move_node',
        to: { id: wrapperId, index: k },
      });
    }
  }

  recordUnwrapNode(
    document: DocumentIndex,
    root: string,
    path: readonly number[]
  ) {
    if (this.steps === null) return;
    const node = document.node(path);
    const nodeId = idOf(node);

    if (!nodeId || !isElementNode(node)) {
      this.invalidate();
      return;
    }

    this.shiftPendingForUnwrap(root, path, node.children.length);
    if (this.steps === null) return;

    if (path.length > 1) {
      const info = parentElementOf(document, path);

      if (!info) {
        this.invalidate();
        return;
      }
      if (isTextBearingElement(info.parent)) {
        this.steps.push({
          id: nodeId,
          op: 'unwrap_inline',
          parent: info.parentId,
        });
        return;
      }
      for (let k = 0; k < node.children.length; k += 1) {
        const childId = idOf(node.children[k]);

        if (!childId) {
          this.invalidate();
          return;
        }
        this.steps.push({
          id: childId,
          op: 'move_node',
          to: { id: info.parentId, index: info.childIndex + 1 + k },
        });
      }
      this.steps.push({ id: nodeId, op: 'remove_node' });
      return;
    }

    const index = path[0];

    for (let k = 0; k < node.children.length; k += 1) {
      const childId = idOf(node.children[k]);

      if (!childId) {
        this.invalidate();
        return;
      }
      this.steps.push({
        id: childId,
        op: 'move_node',
        to: { index: index + 1 + k, root },
      });
    }
    this.steps.push({ id: nodeId, op: 'remove_node' });
  }

  recordReplaceChildRuns(
    document: DocumentIndex,
    root: string,
    runs: readonly ChildRun[]
  ) {
    if (this.steps === null || runs.length === 0) return;

    const normalized = normalizeChildRuns(document, runs);

    if (normalized.length === 0) return;

    const ordered =
      normalized.length > 1
        ? normalized
            .map((run) => ({
              pos: document.childPosition(run.path, run.index),
              run,
            }))
            .sort((left, right) => right.pos - left.pos)
            .map((entry) => entry.run)
        : normalized;

    for (const run of ordered) {
      if (this.steps === null) return;
      this.recordReplaceChildren(
        document,
        root,
        run.path,
        run.index,
        run.removeCount,
        run.children
      );
    }
  }

  hasInsertedElementId(id: string): boolean {
    if (this.steps === null) return false;
    for (const step of this.steps) {
      if (step.op === 'insert_node' || step.op === 'wrap_inline') {
        const stack: JsonNode[] = [step.node];

        while (stack.length > 0) {
          const cur = stack.pop();

          if (!cur || !isElementNode(cur)) continue;
          if (idOf(cur) === id) return true;
          for (const child of cur.children) stack.push(child);
        }
      } else if (step.op === 'split_node' && step.newId === id) {
        return true;
      }
    }

    return false;
  }

  recordScopedSliceDiff(
    beforeDoc: DocumentIndex,
    afterDoc: DocumentIndex,
    root: string,
    startBlock: number,
    beforeEnd: number,
    afterEnd: number,
    isSetValued: DocumentSetPropertyResolver,
    preIdPatches?: readonly ResolvedPendingId[],
    rejectRemovedInsertedIds = false
  ): boolean {
    if (this.steps === null) return false;

    const clampedStart = Math.max(0, startBlock);
    const clampedBeforeEnd = Math.max(
      clampedStart,
      Math.min(beforeDoc.size, beforeEnd)
    );
    const clampedAfterEnd = Math.max(
      clampedStart,
      Math.min(afterDoc.size, afterEnd)
    );
    const beforeSlice = beforeDoc.nodes.slice(clampedStart, clampedBeforeEnd);
    const afterSlice = afterDoc.nodes.slice(clampedStart, clampedAfterEnd);

    let prefix = 0;
    const shorter = Math.min(beforeSlice.length, afterSlice.length);

    while (
      prefix < shorter &&
      (beforeSlice[prefix] === afterSlice[prefix] ||
        jsonEqual(beforeSlice[prefix], afterSlice[prefix]))
    ) {
      prefix += 1;
    }

    let suffix = 0;

    while (
      suffix < shorter - prefix &&
      (beforeSlice[beforeSlice.length - 1 - suffix] ===
        afterSlice[afterSlice.length - 1 - suffix] ||
        jsonEqual(
          beforeSlice[beforeSlice.length - 1 - suffix],
          afterSlice[afterSlice.length - 1 - suffix]
        ))
    ) {
      suffix += 1;
    }

    const offset = clampedStart + prefix;
    let trimmedBefore: readonly JsonNode[] = beforeSlice.slice(
      prefix,
      beforeSlice.length - suffix
    );
    const trimmedAfter = afterSlice.slice(prefix, afterSlice.length - suffix);

    if (trimmedBefore.length === 0 && trimmedAfter.length === 0) return true;

    if (preIdPatches && preIdPatches.length > 0) {
      for (const patch of preIdPatches) {
        if (patch.root !== root || patch.path.length === 0) continue;
        const relTop = getDefined(patch.path[0]) - offset;

        if (relTop < 0 || relTop >= trimmedBefore.length) continue;
        trimmedBefore = patchNodeIdAtPath(
          trimmedBefore,
          [relTop, ...patch.path.slice(1)],
          patch.id
        );
      }
    }

    if (hasMissingOrDuplicateElementId(trimmedBefore)) {
      this.invalidate();
      return false;
    }

    // Recorded text-stream steps already maintain bookend text leaves via
    // `fromV4TextStream`, whereas the pre-normalization draft tree can leave
    // inline-only or emptied text blocks with no text leaves.
    if (this.steps.length > 0) {
      const textStreamIds = collectRecordedTextStreamIds(this.steps);

      if (textStreamIds.size > 0) {
        trimmedBefore = normalizeRecordedTextStreams(
          trimmedBefore,
          textStreamIds
        );
        if (jsonEqual(trimmedBefore, trimmedAfter)) return true;
      }
    }

    const preparedAfter = trimmedAfter.map((node, index) =>
      this.assignPlaceholders(root, [offset + index], node)
    );
    const beforeValue: JsonEditorValue =
      root === 'main'
        ? { children: trimmedBefore }
        : { children: [], roots: { [root]: trimmedBefore } };
    const afterValue: JsonEditorValue =
      root === 'main'
        ? { children: preparedAfter }
        : { children: [], roots: { [root]: preparedAfter } };
    const scopedIsSetValued: DocumentSetPropertyResolver = (
      node,
      key,
      context
    ) => {
      if (offset === 0 || !context.path || context.path.length === 0) {
        return isSetValued(node, key, context);
      }

      return isSetValued(node, key, {
        ...context,
        path: [getDefined(context.path[0]) + offset, ...context.path.slice(1)],
      });
    };

    try {
      const extracted = extractV4Between(beforeValue, afterValue, {
        isSetValued: scopedIsSetValued,
      });

      if (
        rejectRemovedInsertedIds &&
        extracted.some(
          (step) =>
            step.op === 'remove_node' && this.hasInsertedElementId(step.id)
        )
      ) {
        return false;
      }

      if (extracted.length > 0) {
        if (root !== 'main' && preparedAfter.length > 0) {
          this.ensureRootExists(root);
        }
        for (const step of extracted) {
          this.steps.push(shiftRootPlace(step, root, offset));
        }
      }
      return true;
    } catch {
      this.invalidate();
      return false;
    }
  }

  recordReplaceRoot(
    beforeDoc: DocumentIndex,
    afterDoc: DocumentIndex,
    root: string,
    isSetValued: DocumentSetPropertyResolver
  ) {
    if (this.steps === null) return;
    if (
      this.pending.some((entry) => entry.root === root) ||
      this.pendingPlaceholders.some((entry) => entry.root === root)
    ) {
      this.invalidate();
      return;
    }
    this.recordScopedSliceDiff(
      beforeDoc,
      afterDoc,
      root,
      0,
      beforeDoc.size,
      afterDoc.size,
      isSetValued
    );
  }

  recordReplaceSlice(
    beforeDoc: DocumentIndex,
    afterDoc: DocumentIndex,
    root: string,
    from: JsonPoint,
    to: JsonPoint,
    isSetValued: DocumentSetPropertyResolver
  ) {
    if (this.steps === null) return;
    const startBlock = Math.max(0, from.path[0] ?? 0);
    const beforeEnd = Math.min(
      beforeDoc.size,
      (to.path[0] ?? Math.max(0, beforeDoc.size - 1)) + 1
    );
    const unchangedSuffix = Math.max(0, beforeDoc.size - beforeEnd);
    const afterEnd = Math.max(startBlock, afterDoc.size - unchangedSuffix);

    this.shiftPendingForSplice(
      root,
      [],
      startBlock,
      beforeEnd - startBlock,
      afterEnd - startBlock
    );
    if (this.steps === null) return;

    this.recordScopedSliceDiff(
      beforeDoc,
      afterDoc,
      root,
      startBlock,
      beforeEnd,
      afterEnd,
      isSetValued
    );
  }

  recordRootChangeRepair(
    root: string,
    rootChange: RootChange,
    beforeDoc: DocumentIndex,
    afterDoc: DocumentIndex,
    isSetValued: DocumentSetPropertyResolver,
    preIdPatches?: readonly ResolvedPendingId[],
    rejectRemovedInsertedIds = false
  ): boolean {
    if (this.steps === null) return false;
    if (rootChange.empty) return true;
    if (beforeDoc.size === 0 || afterDoc.size === 0) {
      return this.recordScopedSliceDiff(
        beforeDoc,
        afterDoc,
        root,
        0,
        beforeDoc.size,
        afterDoc.size,
        isSetValued,
        preIdPatches,
        rejectRemovedInsertedIds
      );
    }

    let minBefore = beforeDoc.size;
    let maxBefore = -1;
    let minAfter = afterDoc.size;
    let maxAfter = -1;

    const recordRange = (
      doc: DocumentIndex,
      from: number,
      to: number,
      onIndex: (idx: number) => void
    ) => {
      for (const { path } of doc.nodeRangesTouching(from, to)) {
        if (path.length > 0) onIndex(getDefined(path[0]));
      }
      for (const pos of [from, to]) {
        const boundary = doc.childBoundaryAt(pos);

        if (!boundary) continue;
        if (boundary.parentPath.length > 0) {
          onIndex(getDefined(boundary.parentPath[0]));
        } else {
          if (boundary.index < doc.size) onIndex(boundary.index);
          if (boundary.index > 0) onIndex(boundary.index - 1);
        }
      }
    };

    rootChange.iterChangedRanges((fromA, toA, fromB, toB) => {
      recordRange(beforeDoc, fromA, toA, (idx) => {
        if (idx < minBefore) minBefore = idx;
        if (idx > maxBefore) maxBefore = idx;
      });
      recordRange(afterDoc, fromB, toB, (idx) => {
        if (idx < minAfter) minAfter = idx;
        if (idx > maxAfter) maxAfter = idx;
      });
    });

    if (maxBefore < 0 && maxAfter < 0) return true;

    const startBlock = Math.max(
      0,
      Math.min(
        maxBefore >= 0 ? minBefore : minAfter,
        maxAfter >= 0 ? minAfter : minBefore
      )
    );
    const rawBeforeEnd =
      maxBefore >= 0 ? Math.min(beforeDoc.size, maxBefore + 1) : startBlock;
    const rawAfterEnd =
      maxAfter >= 0 ? Math.min(afterDoc.size, maxAfter + 1) : startBlock;
    const unchangedSuffix = Math.max(
      0,
      Math.min(beforeDoc.size - rawBeforeEnd, afterDoc.size - rawAfterEnd)
    );

    return this.recordScopedSliceDiff(
      beforeDoc,
      afterDoc,
      root,
      startBlock,
      beforeDoc.size - unchangedSuffix,
      afterDoc.size - unchangedSuffix,
      isSetValued,
      preIdPatches,
      rejectRemovedInsertedIds
    );
  }

  /**
   * Resolve element IDs minted during `finalize` (e.g. `splitNode` /
   * `insertNode` / `wrapChildren` / `replaceSlice` without explicit `id`).
   * Returns the resolved `(root, path, id)` records, or `null` on failure.
   */
  resolvePendingIdsWithInfo(
    getIndex: (root: string) => DocumentIndex
  ): readonly ResolvedPendingId[] | null {
    if (this.steps === null) return null;
    if (!this.hasPending) return [];

    const resolved: ResolvedPendingId[] = [];

    for (const entry of this.pending) {
      const step = this.steps[entry.stepIndex];

      if (!step) {
        this.invalidate();
        return null;
      }

      let liveNode: JsonNode | undefined;

      try {
        liveNode = getIndex(entry.root).node(entry.path);
      } catch {
        liveNode = undefined;
      }

      const resolvedId = idOf(liveNode);

      if (!resolvedId || !liveNode) {
        this.invalidate();
        return null;
      }

      if (entry.kind === 'split_node' && step.op === 'split_node') {
        this.steps[entry.stepIndex] = { ...step, newId: resolvedId };
        resolved.push({ id: resolvedId, path: entry.path, root: entry.root });
      } else if (entry.kind === 'insert_node' && step.op === 'insert_node') {
        const hydrated = hydrateMissingIds(
          step.node,
          liveNode,
          entry.root,
          entry.path,
          resolved
        );

        if (!hydrated) {
          this.invalidate();
          return null;
        }
        this.steps[entry.stepIndex] = { ...step, node: hydrated };
      } else if (entry.kind === 'wrap_inline' && step.op === 'wrap_inline') {
        this.steps[entry.stepIndex] = {
          ...step,
          node: { ...step.node, id: resolvedId },
        };
        resolved.push({ id: resolvedId, path: entry.path, root: entry.root });
      }
    }

    if (this.pendingPlaceholders.length > 0) {
      const placeholderMap = new Map<string, string>();

      for (const entry of this.pendingPlaceholders) {
        let liveId: string | null = null;

        try {
          liveId = idOf(getIndex(entry.root).node(entry.path));
        } catch {
          liveId = null;
        }

        if (!liveId) {
          this.invalidate();
          return null;
        }
        placeholderMap.set(entry.placeholderId, liveId);
        resolved.push({ id: liveId, path: entry.path, root: entry.root });
      }

      for (let i = 0; i < this.steps.length; i += 1) {
        this.steps[i] = replacePlaceholderInStep(
          getDefined(this.steps[i]),
          placeholderMap
        );
      }
    }

    this.pending = [];
    this.pendingPlaceholders = [];
    if (resolved.length > 0) this.pastMutated = true;
    return resolved;
  }

  /**
   * Resolve element IDs minted during `finalize`. Returns `true` if every
   * pending ID resolved cleanly without needing a fallback diff.
   */
  resolvePendingIds(getIndex: (root: string) => DocumentIndex): boolean {
    return this.resolvePendingIdsWithInfo(getIndex) !== null;
  }
}

export type { V4BuilderRecorder };
export type DeferredV4Op = (recorder: V4BuilderRecorder) => void;

type ReplaySliceCache = {
  invalidated: boolean;
  lastResetOp: number;
  nextOp: number;
  recorder: V4BuilderRecorder;
  stepOffsets: number[];
};

const REPLAY_SLICE_CACHE = new WeakMap<
  readonly DeferredV4Op[],
  ReplaySliceCache
>();

export const replayDeferredV4Ops = (
  ops: readonly DeferredV4Op[],
  fromOp = 0,
  toOp = ops.length,
  getIndex?: (root: string) => DocumentIndex
): readonly V4Step[] | null => {
  if (fromOp > toOp || toOp > ops.length) return null;

  let cache = REPLAY_SLICE_CACHE.get(ops);

  if (!cache) {
    cache = {
      invalidated: false,
      lastResetOp: -1,
      nextOp: 0,
      recorder: new V4BuilderRecorder(),
      stepOffsets: [0],
    };
    REPLAY_SLICE_CACHE.set(ops, cache);
  }

  let recorder: V4BuilderRecorder;
  let fromSteps: number;
  let toSteps: number;

  if (
    (cache.invalidated && toOp < cache.nextOp) ||
    (toOp < cache.nextOp &&
      (cache.recorder.hasPastMutation || cache.recorder.hasPending))
  ) {
    recorder = new V4BuilderRecorder();
    fromSteps = 0;
    let resetsAtFrom = 0;

    for (let i = 0; i < toOp; i += 1) {
      if (i === fromOp) {
        fromSteps = recorder.stepCount;
        resetsAtFrom = recorder.resetCounter;
      }
      getDefined(ops[i])(recorder);
      if (!recorder.active) return null;
    }
    if (fromOp > 0 && recorder.resetCounter !== resetsAtFrom) return null;
    toSteps = recorder.stepCount;
  } else {
    if (cache.invalidated) return null;
    while (cache.nextOp < toOp) {
      const resetsBefore = cache.recorder.resetCounter;

      getDefined(ops[cache.nextOp])(cache.recorder);
      if (cache.recorder.resetCounter !== resetsBefore) {
        cache.lastResetOp = cache.nextOp;
      }
      cache.nextOp += 1;
      if (!cache.recorder.active) {
        cache.invalidated = true;
        return null;
      }
      cache.stepOffsets[cache.nextOp] = cache.recorder.stepCount;
    }
    if (fromOp > 0 && cache.lastResetOp >= fromOp && cache.lastResetOp < toOp) {
      return null;
    }
    fromSteps = cache.stepOffsets[fromOp] ?? 0;
    toSteps = cache.stepOffsets[toOp] ?? cache.recorder.stepCount;
    if (cache.recorder.hasPending) {
      recorder = new V4BuilderRecorder();
      recorder.restore(cache.recorder.snapshot());
    } else {
      ({ recorder } = cache);
    }
  }

  const readSlice = () =>
    fromOp === 0 && toSteps === recorder.stepCount
      ? recorder.recorded
      : recorder.sliceRecorded(fromSteps, toSteps);
  const direct = readSlice();

  if (direct !== null) return direct;
  if (
    !recorder.hasPending ||
    !getIndex ||
    !recorder.resolvePendingIds(getIndex)
  ) {
    return null;
  }

  return readSlice();
};
