import { readNamedRootChildren } from '../../../internal/root-location';
import {
  getValueRecords,
  type RecordStore,
  showValueRecords,
  withValueRecords,
} from '../../record-store';
import { cloneJson, jsonEqual, type JsonRecord } from '../json';
import {
  copyRoot,
  copyRoots,
  hasRootNames,
  visitRootNames,
} from '../lazy-root';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  nodeProps,
} from '../tokens';
import { applyV4RecordStep, applyV4RecordSteps } from './record-steps';
import {
  applyPropDeltaToRecord,
  assertV4Step,
  type V4Place,
  type V4Step,
} from './types';

export type V4TextUnit =
  | Readonly<{ ch: string; kind: 'char'; marks: JsonRecord }>
  | Readonly<{ kind: 'inline'; node: JsonElementNode }>;

export type V4TextStream = Readonly<{
  emptyLeafMarks: JsonRecord | null;
  hasInlines: boolean;
  units: V4TextUnit[];
}>;

export const isTextBearingElement = (node: JsonElementNode): boolean =>
  node.children.some(isTextNode);

export const toV4TextStream = (children: readonly JsonNode[]): V4TextStream => {
  const units: V4TextUnit[] = [];
  let hasInlines = false;
  let emptyLeafMarks: JsonRecord | null = null;

  for (const child of children) {
    if (isElementNode(child)) {
      hasInlines = true;
      units.push({ kind: 'inline', node: cloneJson(child) });
    } else {
      const { text, ...rawMarks } = child;
      const marks = cloneJson(rawMarks);

      if (text.length === 0 && children.length === 1) {
        emptyLeafMarks = marks;
      }
      for (let i = 0; i < text.length; i += 1) {
        units.push({
          ch: text.charAt(i),
          kind: 'char',
          marks: cloneJson(marks),
        });
      }
    }
  }

  return { emptyLeafMarks, hasInlines, units };
};

export const fromV4TextStream = (
  units: readonly V4TextUnit[],
  emptyLeafMarks: JsonRecord | null = null
): JsonNode[] => {
  if (units.length === 0) {
    return [{ ...(emptyLeafMarks ? cloneJson(emptyLeafMarks) : {}), text: '' }];
  }

  const out: JsonNode[] = [];
  let hasInlines = false;

  for (const unit of units) {
    if (unit.kind === 'inline') {
      hasInlines = true;
      const last = out.at(-1);

      if (!last || isElementNode(last)) {
        out.push({ text: '' });
      }
      out.push(cloneJson(unit.node));
    } else {
      const prev = out.at(-1);

      if (prev && isTextNode(prev)) {
        const { text: prevText, ...prevMarks } = prev;

        if (jsonEqual(prevMarks, unit.marks)) {
          (prev as { text: string }).text = prevText + unit.ch;
          continue;
        }
      }
      out.push({ ...cloneJson(unit.marks), text: unit.ch });
    }
  }

  const tail = out.at(-1);

  if (hasInlines && tail && isElementNode(tail)) {
    out.push({ text: '' });
  }

  return out;
};

type V4TextRun =
  | Readonly<{ kind: 'text'; marks: JsonRecord; text: string }>
  | Readonly<{ kind: 'inline'; node: JsonElementNode }>;

const toV4TextRuns = (
  children: readonly JsonNode[]
): Readonly<{
  emptyLeafMarks: JsonRecord | null;
  hasInlines: boolean;
  length: number;
  runs: V4TextRun[];
}> => {
  const runs: V4TextRun[] = [];
  let hasInlines = false;
  let emptyLeafMarks: JsonRecord | null = null;
  let length = 0;

  for (const child of children) {
    if (isElementNode(child)) {
      hasInlines = true;
      length += 1;
      runs.push({ kind: 'inline', node: child });
    } else {
      const { text, ...rawMarks } = child;

      if (text.length === 0) {
        if (children.length === 1) emptyLeafMarks = cloneJson(rawMarks);
        continue;
      }
      length += text.length;
      runs.push({ kind: 'text', marks: cloneJson(rawMarks), text });
    }
  }

  return { emptyLeafMarks, hasInlines, length, runs };
};

const fromV4TextRuns = (
  runs: readonly V4TextRun[],
  emptyLeafMarks: JsonRecord | null = null
): JsonNode[] => {
  if (runs.length === 0) {
    return [{ ...(emptyLeafMarks ? cloneJson(emptyLeafMarks) : {}), text: '' }];
  }

  const out: JsonNode[] = [];
  let hasInlines = false;

  for (const run of runs) {
    if (run.kind === 'inline') {
      hasInlines = true;
      const last = out.at(-1);

      if (!last || isElementNode(last)) out.push({ text: '' });
      out.push(run.node);
    } else {
      if (run.text.length === 0) continue;
      const prev = out.at(-1);

      if (prev && isTextNode(prev)) {
        const { text: prevText, ...prevMarks } = prev;

        if (jsonEqual(prevMarks, run.marks)) {
          (prev as { text: string }).text = prevText + run.text;
          continue;
        }
      }
      out.push({ ...cloneJson(run.marks), text: run.text });
    }
  }

  if (out.length === 0) {
    return [{ ...(emptyLeafMarks ? cloneJson(emptyLeafMarks) : {}), text: '' }];
  }

  const tail = out.at(-1);

  if (hasInlines && tail && isElementNode(tail)) {
    out.push({ text: '' });
  }

  return out;
};

export const applyInsertTextToChildren = (
  children: readonly JsonNode[],
  offset: number,
  text: string,
  rawMarks: JsonRecord | undefined,
  target: string
): Readonly<{ children: JsonNode[]; hasInlines: boolean }> => {
  const { emptyLeafMarks, hasInlines, length, runs } = toV4TextRuns(children);

  if (offset > length) {
    throw new RangeError(
      `v4 insert_text offset ${offset} exceeds length ${length} in "${target}".`
    );
  }
  if (text.length === 0) return { children: [...children], hasInlines };

  const marks = rawMarks ? cloneJson(rawMarks) : {};
  const insertedRun: V4TextRun = { kind: 'text', marks, text };
  const nextRuns: V4TextRun[] = [];
  let cursor = 0;
  let placed = false;

  for (const run of runs) {
    const runLen = run.kind === 'inline' ? 1 : run.text.length;

    if (!placed && offset <= cursor) {
      nextRuns.push(insertedRun);
      placed = true;
    }
    if (
      !placed &&
      run.kind === 'text' &&
      offset > cursor &&
      offset < cursor + runLen
    ) {
      const splitAt = offset - cursor;

      nextRuns.push(
        { kind: 'text', marks: run.marks, text: run.text.slice(0, splitAt) },
        insertedRun,
        { kind: 'text', marks: run.marks, text: run.text.slice(splitAt) }
      );
      placed = true;
    } else {
      nextRuns.push(run);
    }
    cursor += runLen;
  }
  if (!placed) nextRuns.push(insertedRun);

  return { children: fromV4TextRuns(nextRuns, emptyLeafMarks), hasInlines };
};

export const applyDeleteTextToChildren = (
  children: readonly JsonNode[],
  offset: number,
  deleteLength: number,
  target: string
): Readonly<{
  children: JsonNode[];
  hasInlines: boolean;
  removedInline: boolean;
}> => {
  const { emptyLeafMarks, hasInlines, length, runs } = toV4TextRuns(children);

  if (offset + deleteLength > length) {
    throw new RangeError(
      `v4 delete_text range [${offset}, ${offset + deleteLength}] exceeds length ${length} in "${target}".`
    );
  }
  if (deleteLength === 0) {
    return { children: [...children], hasInlines, removedInline: false };
  }

  const start = offset;
  const end = offset + deleteLength;
  const nextRuns: V4TextRun[] = [];
  let cursor = 0;
  let removedInline = false;

  for (const run of runs) {
    const runLen = run.kind === 'inline' ? 1 : run.text.length;
    const runEnd = cursor + runLen;

    if (runEnd <= start || cursor >= end) {
      nextRuns.push(run);
    } else if (run.kind === 'inline') {
      removedInline = true;
    } else {
      if (cursor < start) {
        nextRuns.push({
          kind: 'text',
          marks: run.marks,
          text: run.text.slice(0, start - cursor),
        });
      }
      if (runEnd > end) {
        nextRuns.push({
          kind: 'text',
          marks: run.marks,
          text: run.text.slice(end - cursor),
        });
      }
    }
    cursor = runEnd;
  }

  return {
    children: fromV4TextRuns(
      nextRuns,
      nextRuns.length === 0 ? null : emptyLeafMarks
    ),
    hasInlines,
    removedInline,
  };
};

export const applyFormatTextToChildren = (
  children: readonly JsonNode[],
  offset: number,
  formatLength: number,
  delta: Extract<V4Step, { op: 'format_text' }>,
  target: string
): Readonly<{ children: JsonNode[]; hasInlines: boolean; noop: boolean }> => {
  const { emptyLeafMarks, hasInlines, length, runs } = toV4TextRuns(children);

  if (formatLength === 0) {
    if (offset > length) {
      throw new RangeError(
        `v4 format_text offset ${offset} exceeds length ${length} in "${target}".`
      );
    }
    if (length === 0) {
      const nextMarks = applyPropDeltaToRecord(emptyLeafMarks ?? {}, delta);

      return {
        children: [{ ...nextMarks, text: '' }],
        hasInlines,
        noop: false,
      };
    }

    let cursor = 0;

    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];

      if (!child) continue;
      if (!isElementNode(child) && child.text.length === 0) {
        if (cursor === offset) {
          const { text: _t, ...rest } = child;
          const nextMarks = applyPropDeltaToRecord(rest, delta);
          const nextChildren = [...children];

          nextChildren[i] = { ...nextMarks, text: '' };

          return {
            children: nextChildren,
            hasInlines,
            noop: false,
          };
        }
        continue;
      }
      cursor += isElementNode(child) ? 1 : child.text.length;
    }

    return { children: [...children], hasInlines, noop: true };
  }

  if (offset + formatLength > length) {
    throw new RangeError(
      `v4 format_text range [${offset}, ${offset + formatLength}] exceeds length ${length} in "${target}".`
    );
  }

  const start = offset;
  const end = offset + formatLength;
  const nextRuns: V4TextRun[] = [];
  let cursor = 0;

  for (const run of runs) {
    const runLen = run.kind === 'inline' ? 1 : run.text.length;
    const runEnd = cursor + runLen;

    if (run.kind === 'inline' || runEnd <= start || cursor >= end) {
      nextRuns.push(run);
    } else {
      const cutStart = Math.max(0, start - cursor);
      const cutEnd = Math.min(runLen, end - cursor);

      if (cutStart > 0) {
        nextRuns.push({
          kind: 'text',
          marks: run.marks,
          text: run.text.slice(0, cutStart),
        });
      }
      nextRuns.push({
        kind: 'text',
        marks: applyPropDeltaToRecord(run.marks, delta),
        text: run.text.slice(cutStart, cutEnd),
      });
      if (cutEnd < runLen) {
        nextRuns.push({
          kind: 'text',
          marks: run.marks,
          text: run.text.slice(cutEnd),
        });
      }
    }
    cursor = runEnd;
  }

  return {
    children: fromV4TextRuns(nextRuns, emptyLeafMarks),
    hasInlines,
    noop: false,
  };
};

export const elementStreamLength = (node: JsonElementNode): number => {
  let length = 0;

  for (const child of node.children) {
    length += isElementNode(child) ? 1 : child.text.length;
  }

  return length;
};

export const textOffsetAtChildPath = (
  parent: JsonElementNode,
  childIndex: number,
  innerOffset = 0
): number => {
  let offset = 0;

  for (let i = 0; i < childIndex; i += 1) {
    const child = parent.children[i];

    if (!child) break;
    offset += isElementNode(child) ? 1 : child.text.length;
  }

  return offset + innerOffset;
};

export type LocatedElement = {
  index: number;
  node: JsonElementNode;
  parent: JsonElementNode | null;
  parentId: string | null;
  root: string;
};

export type MutableV4State = {
  children: JsonNode[];
  dirtyRoots: Set<string>;
  idMap: Map<string, LocatedElement>;
  meta?: unknown;
  records: RecordStore;
  roots: Record<string, JsonNode[]>;
  rootsTopologyChanged: boolean;
  sourceRecords: RecordStore;
};

const elementIdOf = (node: JsonElementNode): string | null =>
  typeof node.id === 'string' && node.id.length > 0 ? node.id : null;

const indexNode = (
  idMap: Map<string, LocatedElement>,
  root: string,
  parent: JsonElementNode | null,
  parentId: string | null,
  node: JsonElementNode,
  index: number
) => {
  const id = elementIdOf(node);

  if (id !== null) {
    if (idMap.has(id)) {
      throw new Error(`Duplicate element id "${id}" in v4 state.`);
    }
    idMap.set(id, {
      index,
      node,
      parent,
      parentId,
      root,
    });
  }

  const nextParentId = id ?? parentId;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];

    if (isElementNode(child)) {
      indexNode(idMap, root, node, nextParentId, child, i);
    }
  }
};

export const indexSubtree = (
  idMap: Map<string, LocatedElement>,
  root: string,
  parent: JsonElementNode | null,
  nodes: readonly JsonNode[],
  parentId: string | null = null
) => {
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];

    if (isElementNode(child)) {
      indexNode(idMap, root, parent, parentId, child, i);
    }
  }
};

const unindexNode = (
  idMap: Map<string, LocatedElement>,
  node: JsonElementNode
) => {
  const id = elementIdOf(node);

  if (id !== null) idMap.delete(id);
  for (const child of node.children) {
    if (isElementNode(child)) unindexNode(idMap, child);
  }
};

const unindexSubtree = (
  idMap: Map<string, LocatedElement>,
  nodes: readonly JsonNode[]
) => {
  for (const child of nodes) {
    if (isElementNode(child)) unindexNode(idMap, child);
  }
};

const reindexChildren = (
  idMap: Map<string, LocatedElement>,
  root: string,
  parent: JsonElementNode,
  parentId: string | null,
  prevChildren: readonly JsonNode[],
  nextChildren: readonly JsonNode[]
) => {
  unindexSubtree(idMap, prevChildren);
  indexSubtree(idMap, root, parent, nextChildren, parentId);
};

const syncSiblingIndices = (
  idMap: Map<string, LocatedElement>,
  list: readonly JsonNode[],
  fromIndex: number
) => {
  for (let i = fromIndex; i < list.length; i += 1) {
    const child = list[i];

    if (!isElementNode(child)) continue;

    const id = elementIdOf(child);

    if (id !== null) {
      const loc = idMap.get(id);

      if (loc) loc.index = i;
    }
  }
};

const hasAncestorId = (
  idMap: Map<string, LocatedElement>,
  loc: LocatedElement,
  ancestorId: string
): boolean => {
  let cursor = loc.parentId;

  while (cursor !== null) {
    if (cursor === ancestorId) return true;
    cursor = idMap.get(cursor)?.parentId ?? null;
  }

  return false;
};

const collectSubtreeIds = (
  node: JsonElementNode,
  out = new Set<string>()
): Set<string> => {
  if (typeof node.id === 'string' && node.id.length > 0) {
    if (out.has(node.id)) {
      throw new Error(
        `Duplicate element id "${node.id}" inside inserted subtree.`
      );
    }
    out.add(node.id);
  }
  for (const child of node.children) {
    if (isElementNode(child)) collectSubtreeIds(child, out);
  }

  return out;
};

const cloneMutableNodes = (
  nodes: readonly JsonNode[],
  idMap: Map<string, LocatedElement>,
  root: string,
  parent: JsonElementNode | null,
  parentId: string | null
): JsonNode[] => {
  const out = new Array<JsonNode>(nodes.length);

  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];

    if (!isElementNode(child)) {
      out[i] = child;
      continue;
    }

    const id = elementIdOf(child);
    const nextParentId = id ?? parentId;
    const copy: JsonElementNode = { ...child, children: [] };

    (copy as { children: JsonNode[] }).children = cloneMutableNodes(
      child.children,
      idMap,
      root,
      copy,
      nextParentId
    );
    if (id !== null) {
      idMap.set(id, {
        index: i,
        node: copy,
        parent,
        parentId,
        root,
      });
    }
    out[i] = copy;
  }

  return out;
};

const requireLocated = (
  state: MutableV4State,
  id: string,
  op: string
): LocatedElement => {
  const loc = state.idMap.get(id);

  if (!loc) {
    throw new Error(`Missing v4 ${op} target "${id}".`);
  }

  return loc;
};

const ensureRootMutable = (state: MutableV4State, root: string): void => {
  if (state.dirtyRoots.has(root)) return;

  if (root === 'main') {
    const prev = state.children;
    const cloned = cloneJson(prev);

    unindexSubtree(state.idMap, prev);
    state.children = cloned;
    indexSubtree(state.idMap, 'main', null, cloned);
    state.dirtyRoots.add('main');

    return;
  }

  const nodes = readNamedRootChildren(state.roots, root);

  if (!nodes) {
    throw new Error(`Missing v4 root "${root}".`);
  }

  const cloned = cloneJson(nodes);

  unindexSubtree(state.idMap, nodes);
  state.roots[root] = cloned;
  indexSubtree(state.idMap, root, null, cloned);
  state.dirtyRoots.add(root);
};

export const cloneMutableV4State = (state: MutableV4State): MutableV4State => {
  const idMap = new Map<string, LocatedElement>();
  const dirtyRoots = new Set<string>();
  let children: JsonNode[];

  if (state.dirtyRoots.has('main')) {
    children = cloneMutableNodes(state.children, idMap, 'main', null, null);
    dirtyRoots.add('main');
  } else {
    ({ children } = state);
    indexSubtree(idMap, 'main', null, children);
  }

  const roots: Record<string, JsonNode[]> = {};

  for (const root of Object.keys(state.roots)) {
    const nodes = readNamedRootChildren(state.roots, root);

    if (!nodes) continue;
    if (state.dirtyRoots.has(root)) {
      roots[root] = cloneMutableNodes(nodes, idMap, root, null, null);
      dirtyRoots.add(root);
    } else {
      roots[root] = nodes;
      indexSubtree(idMap, root, null, nodes);
    }
  }

  return {
    children,
    dirtyRoots,
    idMap,
    ...(Object.hasOwn(state, 'meta') ? { meta: state.meta } : {}),
    records: state.records,
    roots,
    rootsTopologyChanged: state.rootsTopologyChanged,
    sourceRecords: state.sourceRecords,
  };
};

export const createMutableV4State = (
  value: JsonEditorValue
): MutableV4State => {
  const children = value.children as JsonNode[];
  const roots: Record<string, JsonNode[]> = {};

  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const nodes = readNamedRootChildren(value.roots, root);

      if (nodes) roots[root] = nodes as JsonNode[];
    }
  }

  const sourceRecords = getValueRecords(value);
  const idMap = new Map<string, LocatedElement>();

  indexSubtree(idMap, 'main', null, children);
  for (const [root, nodes] of Object.entries(roots)) {
    indexSubtree(idMap, root, null, nodes);
  }

  return {
    children,
    dirtyRoots: new Set(),
    idMap,
    ...(Object.hasOwn(value, 'meta') ? { meta: value.meta } : {}),
    records: sourceRecords,
    roots,
    rootsTopologyChanged: false,
    sourceRecords,
  };
};

export const finalizeMutableV4State = (
  state: MutableV4State,
  source: JsonEditorValue
): JsonEditorValue => {
  const out: Record<string, unknown> = {
    ...(Object.hasOwn(state, 'meta') ? { meta: state.meta } : {}),
  };

  if (state.dirtyRoots.has('main')) {
    out.children = state.children;
  } else {
    copyRoot(out, 'children', source, 'children');
  }

  let namedRootDirty = state.rootsTopologyChanged;

  if (!namedRootDirty) {
    for (const root of state.dirtyRoots) {
      if (root !== 'main') {
        namedRootDirty = true;
        break;
      }
    }
  }

  if (!namedRootDirty) {
    if (source.roots !== undefined && hasRootNames(source.roots)) {
      out.roots = Object.isFrozen(source.roots)
        ? source.roots
        : copyRoots({}, source.roots);
    }
  } else {
    const rootNames = Object.keys(state.roots);

    if (rootNames.length > 0) {
      const outRoots: Record<string, unknown> = {};

      for (const root of rootNames) {
        if (
          !state.dirtyRoots.has(root) &&
          source.roots &&
          Object.hasOwn(source.roots, root)
        ) {
          copyRoot(outRoots, root, source.roots, root);
        } else {
          const nextNodes = readNamedRootChildren(state.roots, root);

          if (nextNodes) outRoots[root] = nextNodes;
        }
      }
      out.roots = outRoots;
    }
  }

  if (state.records === state.sourceRecords) {
    withValueRecords(out, state.sourceRecords);
    if (Object.hasOwn(source, 'records') && source.records !== undefined) {
      out.records = source.records;
    }
  } else {
    withValueRecords(out, state.records);
    showValueRecords(out, state.records);
  }

  return out as JsonEditorValue;
};

const getRootChildren = (state: MutableV4State, root: string): JsonNode[] => {
  if (root === 'main') return state.children;
  const nodes = readNamedRootChildren(state.roots, root);

  if (!nodes) {
    throw new Error(`Missing v4 root "${root}".`);
  }

  return nodes;
};

const insertAtPlace = (
  state: MutableV4State,
  place: V4Place,
  node: JsonElementNode
) => {
  if ('root' in place) {
    const list = getRootChildren(state, place.root);

    if (place.index < 0 || place.index > list.length) {
      throw new RangeError(
        `Invalid v4 insert index ${place.index} in root "${place.root}" (length ${list.length}).`
      );
    }
    list.splice(place.index, 0, node);
    indexNode(state.idMap, place.root, null, null, node, place.index);
    syncSiblingIndices(state.idMap, list, place.index + 1);
    return;
  }

  const parentLoc = state.idMap.get(place.id);

  if (!parentLoc) {
    throw new Error(`Missing v4 destination element "${place.id}".`);
  }

  if ('offset' in place) {
    const prevChildren = parentLoc.node.children;
    const stream = toV4TextStream(prevChildren);

    if (place.offset < 0 || place.offset > stream.units.length) {
      throw new RangeError(
        `Invalid v4 inline insert offset ${place.offset} in "${place.id}" (length ${stream.units.length}).`
      );
    }
    stream.units.splice(place.offset, 0, { kind: 'inline', node });
    (parentLoc.node as { children: JsonNode[] }).children = fromV4TextStream(
      stream.units,
      stream.emptyLeafMarks
    );
    reindexChildren(
      state.idMap,
      parentLoc.root,
      parentLoc.node,
      place.id,
      prevChildren,
      parentLoc.node.children
    );
    return;
  }

  const list = parentLoc.node.children as JsonNode[];

  if (place.index < 0 || place.index > list.length) {
    throw new RangeError(
      `Invalid v4 insert index ${place.index} in element "${place.id}" (length ${list.length}).`
    );
  }
  list.splice(place.index, 0, node);
  indexNode(
    state.idMap,
    parentLoc.root,
    parentLoc.node,
    place.id,
    node,
    place.index
  );
  syncSiblingIndices(state.idMap, list, place.index + 1);
};

const removeLocated = (state: MutableV4State, loc: LocatedElement) => {
  if (loc.parent === null) {
    const list = getRootChildren(state, loc.root);

    list.splice(loc.index, 1);
    unindexNode(state.idMap, loc.node);
    syncSiblingIndices(state.idMap, list, loc.index);
    return;
  }

  if (isTextBearingElement(loc.parent)) {
    const prevChildren = loc.parent.children;
    const stream = toV4TextStream(prevChildren);
    const unitIndex = stream.units.findIndex(
      (unit) => unit.kind === 'inline' && unit.node.id === loc.node.id
    );

    if (unitIndex !== -1) {
      stream.units.splice(unitIndex, 1);
      (loc.parent as { children: JsonNode[] }).children = fromV4TextStream(
        stream.units,
        stream.emptyLeafMarks
      );
      reindexChildren(
        state.idMap,
        loc.root,
        loc.parent,
        elementIdOf(loc.parent) ?? loc.parentId,
        prevChildren,
        loc.parent.children
      );
      return;
    }
  }

  const list = loc.parent.children as JsonNode[];

  list.splice(loc.index, 1);
  unindexNode(state.idMap, loc.node);
  syncSiblingIndices(state.idMap, list, loc.index);
};

export const applyV4StepToState = (state: MutableV4State, step: V4Step) => {
  assertV4Step(step);

  switch (step.op) {
    case 'insert_text': {
      const initialLoc = state.idMap.get(step.target);

      if (!initialLoc) {
        throw new Error(`Missing v4 insert_text target "${step.target}".`);
      }

      if (step.text.length === 0) {
        applyInsertTextToChildren(
          initialLoc.node.children,
          step.offset,
          step.text,
          step.marks,
          step.target
        );

        return;
      }

      ensureRootMutable(state, initialLoc.root);
      const loc = requireLocated(state, step.target, 'insert_text');
      const prevChildren = loc.node.children;
      const inserted = applyInsertTextToChildren(
        prevChildren,
        step.offset,
        step.text,
        step.marks,
        step.target
      );

      (loc.node as { children: JsonNode[] }).children = inserted.children;
      if (inserted.hasInlines) {
        reindexChildren(
          state.idMap,
          loc.root,
          loc.node,
          step.target,
          prevChildren,
          loc.node.children
        );
      }
      return;
    }

    case 'delete_text': {
      const initialLoc = state.idMap.get(step.target);

      if (!initialLoc) {
        throw new Error(`Missing v4 delete_text target "${step.target}".`);
      }

      if (step.length === 0) {
        applyDeleteTextToChildren(
          initialLoc.node.children,
          step.offset,
          step.length,
          step.target
        );

        return;
      }

      ensureRootMutable(state, initialLoc.root);
      const loc = requireLocated(state, step.target, 'delete_text');
      const prevChildren = loc.node.children;
      const deleted = applyDeleteTextToChildren(
        prevChildren,
        step.offset,
        step.length,
        step.target
      );

      (loc.node as { children: JsonNode[] }).children = deleted.children;
      if (deleted.hasInlines || deleted.removedInline) {
        reindexChildren(
          state.idMap,
          loc.root,
          loc.node,
          step.target,
          prevChildren,
          loc.node.children
        );
      }
      return;
    }

    case 'format_text': {
      const initialLoc = state.idMap.get(step.target);

      if (!initialLoc) {
        throw new Error(`Missing v4 format_text target "${step.target}".`);
      }

      if (step.length === 0) {
        const preview = applyFormatTextToChildren(
          initialLoc.node.children,
          step.offset,
          step.length,
          step,
          step.target
        );

        if (preview.noop) return;
      }

      ensureRootMutable(state, initialLoc.root);
      const loc = requireLocated(state, step.target, 'format_text');
      const prevChildren = loc.node.children;
      const formatted = applyFormatTextToChildren(
        prevChildren,
        step.offset,
        step.length,
        step,
        step.target
      );

      if (formatted.noop) return;

      (loc.node as { children: JsonNode[] }).children = formatted.children;
      if (formatted.hasInlines) {
        reindexChildren(
          state.idMap,
          loc.root,
          loc.node,
          step.target,
          prevChildren,
          loc.node.children
        );
      }
      return;
    }

    case 'insert_node': {
      const node = cloneJson(step.node);
      const ids = collectSubtreeIds(node);

      for (const id of ids) {
        if (state.idMap.has(id)) {
          throw new Error(
            `Cannot insert v4 node with existing live element id "${id}".`
          );
        }
      }

      if ('root' in step.to) {
        ensureRootMutable(state, step.to.root);
      } else {
        const dest = state.idMap.get(step.to.id);

        if (!dest) {
          throw new Error(`Missing v4 destination element "${step.to.id}".`);
        }
        ensureRootMutable(state, dest.root);
      }

      insertAtPlace(state, step.to, node);
      return;
    }

    case 'remove_node': {
      const initialLoc = state.idMap.get(step.id);

      if (!initialLoc) {
        throw new Error(`Missing v4 remove_node target "${step.id}".`);
      }
      ensureRootMutable(state, initialLoc.root);
      const loc = requireLocated(state, step.id, 'remove_node');

      removeLocated(state, loc);
      return;
    }

    case 'move_node': {
      const initialLoc = state.idMap.get(step.id);

      if (!initialLoc) {
        throw new Error(`Missing v4 move_node target "${step.id}".`);
      }

      let destRoot: string;

      if ('id' in step.to) {
        if (step.to.id === step.id) {
          throw new Error(
            `Cycle: cannot move element "${step.id}" into itself.`
          );
        }
        const dest = state.idMap.get(step.to.id);

        if (!dest) {
          throw new Error(`Missing v4 move_node destination "${step.to.id}".`);
        }
        if (hasAncestorId(state.idMap, dest, step.id)) {
          throw new Error(
            `Cycle: cannot move element "${step.id}" into its descendant "${step.to.id}".`
          );
        }
        destRoot = dest.root;
      } else {
        destRoot = step.to.root;
      }

      ensureRootMutable(state, initialLoc.root);
      ensureRootMutable(state, destRoot);
      const loc = requireLocated(state, step.id, 'move_node');
      const moved = loc.node;

      removeLocated(state, loc);
      insertAtPlace(state, step.to, moved);
      return;
    }

    case 'split_node': {
      const initialLoc = state.idMap.get(step.id);

      if (!initialLoc) {
        throw new Error(`Missing v4 split_node target "${step.id}".`);
      }
      if (state.idMap.has(step.newId)) {
        throw new Error(
          `Cannot split v4 node with existing live id "${step.newId}".`
        );
      }

      ensureRootMutable(state, initialLoc.root);
      const loc = requireLocated(state, step.id, 'split_node');

      const baseProps = nodeProps(loc.node);
      const { id: _oldId, ...inherited } = cloneJson(baseProps);
      const nextProps: JsonRecord = { ...inherited };

      if (step.props) {
        for (const [key, value] of Object.entries(step.props)) {
          if (key === 'id') continue;
          if (value === undefined) delete nextProps[key];
          else nextProps[key] = cloneJson(value);
        }
      }

      let rightChildren: JsonNode[];

      if (isTextBearingElement(loc.node)) {
        const prevChildren = loc.node.children;
        const stream = toV4TextStream(prevChildren);

        if (step.at > stream.units.length) {
          throw new RangeError(
            `v4 split_node offset ${step.at} exceeds length ${stream.units.length} in "${step.id}".`
          );
        }

        const leftUnits = stream.units.slice(0, step.at);
        const rightUnits = stream.units.slice(step.at);

        (loc.node as { children: JsonNode[] }).children = fromV4TextStream(
          leftUnits,
          leftUnits.length === 0 ? stream.emptyLeafMarks : null
        );
        rightChildren = fromV4TextStream(
          rightUnits,
          rightUnits.length === 0 ? stream.emptyLeafMarks : null
        );
        reindexChildren(
          state.idMap,
          loc.root,
          loc.node,
          step.id,
          prevChildren,
          loc.node.children
        );
      } else {
        const children = loc.node.children as JsonNode[];

        if (step.at > children.length) {
          throw new RangeError(
            `v4 split_node child index ${step.at} exceeds length ${children.length} in "${step.id}".`
          );
        }
        rightChildren = children.splice(step.at);
        unindexSubtree(state.idMap, rightChildren);
      }

      const sibling: JsonElementNode = {
        ...nextProps,
        children: rightChildren,
        id: step.newId,
      };
      const parentList =
        loc.parent === null
          ? getRootChildren(state, loc.root)
          : (loc.parent.children as JsonNode[]);
      const isInlineSplit =
        loc.parent !== null && isTextBearingElement(loc.parent);

      if (isInlineSplit) {
        parentList.splice(loc.index + 1, 0, { text: '' }, sibling);
        indexNode(
          state.idMap,
          loc.root,
          loc.parent,
          loc.parentId,
          sibling,
          loc.index + 2
        );
        syncSiblingIndices(state.idMap, parentList, loc.index + 3);
      } else {
        parentList.splice(loc.index + 1, 0, sibling);
        indexNode(
          state.idMap,
          loc.root,
          loc.parent,
          loc.parentId,
          sibling,
          loc.index + 1
        );
        syncSiblingIndices(state.idMap, parentList, loc.index + 2);
      }
      return;
    }

    case 'join_nodes': {
      const initialTargetLoc = state.idMap.get(step.target);
      const initialSourceLoc = state.idMap.get(step.source);

      if (!initialTargetLoc || !initialSourceLoc) {
        throw new Error(
          `Missing v4 join_nodes target "${step.target}" or source "${step.source}".`
        );
      }
      const midNode =
        initialTargetLoc.parent !== null &&
        isTextBearingElement(initialTargetLoc.parent) &&
        initialSourceLoc.index === initialTargetLoc.index + 2
          ? initialTargetLoc.parent.children[initialTargetLoc.index + 1]
          : undefined;
      const hasEmptyInlineSpacer =
        midNode !== undefined &&
        !isElementNode(midNode) &&
        midNode.text.length === 0;

      if (
        initialTargetLoc.root !== initialSourceLoc.root ||
        initialTargetLoc.parent !== initialSourceLoc.parent ||
        (initialSourceLoc.index !== initialTargetLoc.index + 1 &&
          !hasEmptyInlineSpacer)
      ) {
        throw new Error(
          `v4 join_nodes requires "${step.source}" to immediately follow "${step.target}".`
        );
      }

      ensureRootMutable(state, initialTargetLoc.root);
      const sourceLoc = requireLocated(state, step.source, 'join_nodes');
      const sourceNode = sourceLoc.node;
      const rightChildren = sourceNode.children;
      const parentIsTextBearing =
        sourceLoc.parent !== null && isTextBearingElement(sourceLoc.parent);

      removeLocated(state, sourceLoc);
      if (hasEmptyInlineSpacer && !parentIsTextBearing) {
        const liveTarget = requireLocated(state, step.target, 'join_nodes');

        if (liveTarget.parent !== null) {
          const parentList = liveTarget.parent.children as JsonNode[];

          parentList.splice(liveTarget.index + 1, 1);
          syncSiblingIndices(state.idMap, parentList, liveTarget.index + 1);
        }
      }

      const targetLoc = requireLocated(state, step.target, 'join_nodes');

      if (
        isTextBearingElement(targetLoc.node) &&
        isTextBearingElement(sourceNode)
      ) {
        const leftChildren = targetLoc.node.children as JsonNode[];
        const leftLast = leftChildren.at(-1);
        const rightFirst = rightChildren[0];
        let rightStartIndex = leftChildren.length;
        const appendRight = (from: number) => {
          rightStartIndex = leftChildren.length;
          for (let i = from; i < rightChildren.length; i += 1) {
            leftChildren.push(rightChildren[i]);
          }
        };

        if (
          leftLast &&
          rightFirst &&
          !isElementNode(leftLast) &&
          !isElementNode(rightFirst)
        ) {
          const { text: lText, ...lMarks } = leftLast;
          const { text: rText, ...rMarks } = rightFirst;

          if (
            lText.length === 0 &&
            leftChildren.length === 1 &&
            (rightChildren.length > 1 || rText.length > 0)
          ) {
            (targetLoc.node as { children: JsonNode[] }).children = [
              ...rightChildren,
            ];
            rightStartIndex = 0;
          } else if (rText.length === 0 && rightChildren.length === 1) {
            rightStartIndex = leftChildren.length;
          } else if (rText.length === 0 && rightChildren.length > 1) {
            appendRight(1);
          } else if (
            lText.length === 0 &&
            leftChildren.length > 1 &&
            rText.length > 0
          ) {
            leftChildren.pop();
            appendRight(0);
          } else if (jsonEqual(lMarks, rMarks)) {
            leftChildren[leftChildren.length - 1] = {
              ...lMarks,
              text: lText + rText,
            };
            appendRight(1);
          } else {
            appendRight(0);
          }
        } else {
          appendRight(0);
        }

        const joinedChildren = targetLoc.node.children;

        for (let i = rightStartIndex; i < joinedChildren.length; i += 1) {
          const child = joinedChildren[i];

          if (child && isElementNode(child)) {
            indexNode(
              state.idMap,
              targetLoc.root,
              targetLoc.node,
              step.target,
              child,
              i
            );
          }
        }
      } else {
        const oldTargetLen = targetLoc.node.children.length;

        (targetLoc.node as { children: JsonNode[] }).children = [
          ...targetLoc.node.children,
          ...rightChildren,
        ];
        for (let i = 0; i < rightChildren.length; i += 1) {
          const child = rightChildren[i];

          if (isElementNode(child)) {
            indexNode(
              state.idMap,
              targetLoc.root,
              targetLoc.node,
              step.target,
              child,
              oldTargetLen + i
            );
          }
        }
      }
      return;
    }

    case 'set_props': {
      const initialLoc = state.idMap.get(step.id);

      if (!initialLoc) {
        throw new Error(`Missing v4 set_props target "${step.id}".`);
      }

      ensureRootMutable(state, initialLoc.root);
      const loc = requireLocated(state, step.id, 'set_props');
      const currentProps = nodeProps(loc.node);
      const nextProps = applyPropDeltaToRecord(currentProps, step, {
        forbidIdMutation: true,
      });
      const target = loc.node as Record<string, unknown>;

      for (const key of Object.keys(target)) {
        if (key === 'children') continue;
        if (!Object.hasOwn(nextProps, key)) delete target[key];
      }
      for (const [key, value] of Object.entries(nextProps)) {
        target[key] = value;
      }
      return;
    }

    case 'wrap_inline': {
      const initialLoc = state.idMap.get(step.target);

      if (!initialLoc) {
        throw new Error(`Missing v4 wrap_inline target "${step.target}".`);
      }

      const wrapperShell = cloneJson(step.node);
      const wrapperId = wrapperShell.id as string;

      if (state.idMap.has(wrapperId)) {
        throw new Error(
          `Cannot wrap_inline with existing live element id "${wrapperId}".`
        );
      }

      ensureRootMutable(state, initialLoc.root);
      const loc = requireLocated(state, step.target, 'wrap_inline');

      const prevChildren = loc.node.children;
      const stream = toV4TextStream(prevChildren);

      if (step.offset + step.length > stream.units.length) {
        throw new RangeError(
          `v4 wrap_inline range [${step.offset}, ${step.offset + step.length}] exceeds length ${stream.units.length} in "${step.target}".`
        );
      }

      const wrappedUnits = stream.units.splice(step.offset, step.length);
      const wrappedNode: JsonElementNode = {
        ...wrapperShell,
        children: fromV4TextStream(wrappedUnits),
      };

      stream.units.splice(step.offset, 0, {
        kind: 'inline',
        node: wrappedNode,
      });
      (loc.node as { children: JsonNode[] }).children = fromV4TextStream(
        stream.units,
        stream.emptyLeafMarks
      );
      reindexChildren(
        state.idMap,
        loc.root,
        loc.node,
        step.target,
        prevChildren,
        loc.node.children
      );
      return;
    }

    case 'unwrap_inline': {
      const initialLoc = state.idMap.get(step.id);
      const initialParentLoc = state.idMap.get(step.parent);

      if (
        !initialLoc ||
        !initialParentLoc ||
        initialLoc.parent !== initialParentLoc.node
      ) {
        throw new Error(
          `Invalid v4 unwrap_inline: "${step.id}" is not a direct child of "${step.parent}".`
        );
      }

      ensureRootMutable(state, initialParentLoc.root);
      const loc = requireLocated(state, step.id, 'unwrap_inline');
      const parentLoc = requireLocated(state, step.parent, 'unwrap_inline');

      const prevChildren = parentLoc.node.children;
      const parentStream = toV4TextStream(prevChildren);
      const inlineIndex = parentStream.units.findIndex(
        (unit) => unit.kind === 'inline' && unit.node.id === step.id
      );

      if (inlineIndex === -1) {
        throw new Error(
          `Missing inline child "${step.id}" in parent "${step.parent}".`
        );
      }

      const innerStream = toV4TextStream(loc.node.children);

      parentStream.units.splice(inlineIndex, 1, ...innerStream.units);
      (parentLoc.node as { children: JsonNode[] }).children = fromV4TextStream(
        parentStream.units,
        parentStream.units.length === 0
          ? (innerStream.emptyLeafMarks ?? parentStream.emptyLeafMarks)
          : null
      );
      reindexChildren(
        state.idMap,
        parentLoc.root,
        parentLoc.node,
        step.parent,
        prevChildren,
        parentLoc.node.children
      );
      return;
    }

    case 'create_root': {
      if (Object.hasOwn(state.roots, step.root)) {
        throw new Error(`Root "${step.root}" already exists.`);
      }
      state.roots[step.root] = [];
      state.dirtyRoots.add(step.root);
      state.rootsTopologyChanged = true;
      return;
    }

    case 'delete_root': {
      const removed = readNamedRootChildren(state.roots, step.root);

      if (!removed) {
        throw new Error(`Missing v4 root "${step.root}".`);
      }

      delete state.roots[step.root];
      state.dirtyRoots.delete(step.root);
      state.rootsTopologyChanged = true;
      unindexSubtree(state.idMap, removed);
      return;
    }

    case 'patch_record': {
      state.records = applyV4RecordStep(state.records, step);
    }
  }
};

export { applyV4RecordSteps };

export const applyV4Steps = <T extends JsonEditorValue>(
  value: T,
  steps: readonly V4Step[]
): T => {
  if (steps.length === 0) return value;

  if (steps.every((step) => step.op === 'patch_record')) {
    const sourceRecords = getValueRecords(value);
    const nextRecords = applyV4RecordSteps(sourceRecords, steps);

    if (nextRecords === sourceRecords) return value;

    const out: Record<string, unknown> = {
      ...(Object.hasOwn(value, 'meta') ? { meta: value.meta } : {}),
    };

    copyRoot(out, 'children', value, 'children');
    if (value.roots !== undefined) {
      out.roots = Object.isFrozen(value.roots)
        ? value.roots
        : copyRoots({}, value.roots);
    }

    withValueRecords(out, nextRecords);
    showValueRecords(out, nextRecords);

    return out as T;
  }

  const state = createMutableV4State(value);

  for (const step of steps) {
    applyV4StepToState(state, step);
  }

  return finalizeMutableV4State(state, value) as T;
};
