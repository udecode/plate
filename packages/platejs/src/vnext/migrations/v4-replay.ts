import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  sameValue,
  type TextNode,
} from '../core';

export type V4Place =
  | Readonly<{ index: number; root: string }>
  | Readonly<{ id: string; index: number }>
  | Readonly<{ id: string; offset: number }>;

export type V4PropDelta = Readonly<{
  add?: Readonly<Record<string, readonly unknown[]>>;
  remove?: Readonly<Record<string, readonly unknown[]>>;
  set?: Readonly<Record<string, unknown>>;
  unset?: readonly string[];
}>;

export type V4RecordPropDelta = V4PropDelta &
  Readonly<{
    increment?: Readonly<Record<string, number>>;
  }>;

export type V4Step =
  | Readonly<{
      marks?: Readonly<Record<string, unknown>>;
      offset: number;
      op: 'insert_text';
      target: string;
      text: string;
    }>
  | Readonly<{
      length: number;
      offset: number;
      op: 'delete_text';
      target: string;
    }>
  | (V4PropDelta &
      Readonly<{
        length: number;
        offset: number;
        op: 'format_text';
        target: string;
      }>)
  | Readonly<{ node: ElementNode; op: 'insert_node'; to: V4Place }>
  | Readonly<{ id: string; op: 'remove_node' }>
  | Readonly<{ id: string; op: 'move_node'; to: V4Place }>
  | Readonly<{
      at: number;
      id: string;
      newId: string;
      op: 'split_node';
      props?: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{ op: 'join_nodes'; source: string; target: string }>
  | (V4PropDelta & Readonly<{ id: string; op: 'set_props' }>)
  | Readonly<{
      length: number;
      node: ElementNode;
      offset: number;
      op: 'wrap_inline';
      target: string;
    }>
  | Readonly<{ id: string; op: 'unwrap_inline'; parent: string }>
  | Readonly<{ op: 'create_root'; root: string }>
  | Readonly<{ op: 'delete_root'; root: string }>
  | Readonly<{
      action: 'put';
      expectedWriteId?: string | null;
      fieldWriteIds?: Readonly<Record<string, string>>;
      id: string;
      op: 'patch_record';
      record: Readonly<Record<string, unknown>>;
      recordSet: string;
      writeId: string;
    }>
  | Readonly<{
      action: 'patch';
      delta: V4RecordPropDelta;
      expectedWriteIds?: Readonly<Record<string, string | null>>;
      id: string;
      op: 'patch_record';
      recordSet: string;
      writeId: string;
    }>
  | Readonly<{
      action: 'drop';
      expectedWriteId?: string | null;
      id: string;
      op: 'patch_record';
      recordSet: string;
      writeId: string;
    }>;

export interface V4ChangeJson {
  readonly records?: Readonly<
    Record<
      string,
      Readonly<{
        drop?: readonly string[];
        patch?: Readonly<Record<string, V4RecordPropDelta>>;
        put?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
      }>
    >
  >;
  readonly steps?: readonly V4Step[];
  readonly version: 4;
}

const RESERVED_NODE_KEYS = new Set(['children', 'text']);

function assertSafeKey(key: unknown, label: string): string {
  if (typeof key !== 'string' || key.length === 0 || !isSafeObjectKey(key)) {
    throw new Error(`Invalid v4 ${label} "${String(key)}"`);
  }
  return key;
}

function assertSafePropKey(key: unknown, label: string): string {
  const safe = assertSafeKey(key, label);
  if (RESERVED_NODE_KEYS.has(safe)) {
    throw new Error(`Reserved v4 ${label} "${safe}" is not allowed`);
  }
  return safe;
}

function assertNonEmptyId(id: unknown, label: string): string {
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(`Invalid v4 ${label}: expected non-empty string`);
  }
  return id;
}

function assertNonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid v4 ${label}: expected non-negative integer`);
  }
  return value;
}

function stableValueKey(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableValueKey).join(',')}]`;
  }
  const rec = value as Record<string, unknown>;
  const entries = Object.keys(rec)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableValueKey(rec[k])}`);
  return `{${entries.join(',')}}`;
}

function normalizeSetValues(values: readonly unknown[]): unknown[] {
  const keyed: Array<readonly [string, unknown]> = [];
  const seen = new Set<string>();
  for (const v of values) {
    const k = stableValueKey(v);
    if (seen.has(k)) continue;
    seen.add(k);
    keyed.push([k, cloneValue(v)] as const);
  }
  keyed.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return keyed.map(([, v]) => v);
}

function subtractSetValues(
  values: readonly unknown[],
  removed: readonly unknown[]
): unknown[] {
  return normalizeSetValues(
    values.filter((v) => !removed.some((r) => sameValue(v, r)))
  );
}

function applyPropDelta(
  base: Readonly<Record<string, unknown>>,
  delta: V4RecordPropDelta,
  options: Readonly<{
    allowReservedNodeKeys?: boolean;
    forbidIdMutation?: boolean;
  }> = {}
): Record<string, unknown> {
  const checkKey = options.allowReservedNodeKeys
    ? assertSafeKey
    : assertSafePropKey;
  const next: Record<string, unknown> = { ...cloneValue(base) };

  if (delta.unset) {
    for (const key of delta.unset) {
      checkKey(key, 'property key');
      if (
        options.forbidIdMutation &&
        key === 'id' &&
        Object.hasOwn(base, 'id')
      ) {
        throw new Error('Element property "id" cannot be changed');
      }
      delete next[key];
    }
  }

  if (delta.set) {
    for (const [key, value] of Object.entries(delta.set)) {
      checkKey(key, 'property key');
      if (
        options.forbidIdMutation &&
        key === 'id' &&
        Object.hasOwn(base, 'id') &&
        !sameValue(value, base.id)
      ) {
        throw new Error('Element property "id" cannot be changed');
      }
      next[key] = cloneValue(value);
    }
  }

  if (delta.add) {
    for (const [key, values] of Object.entries(delta.add)) {
      checkKey(key, 'set-valued property key');
      if (options.forbidIdMutation && key === 'id') {
        throw new Error('Element property "id" cannot be changed');
      }
      const existing = next[key];
      if (existing !== undefined && !Array.isArray(existing)) {
        throw new Error(`Cannot apply v4 add to non-array property "${key}"`);
      }
      const merged = normalizeSetValues([
        ...(Array.isArray(existing) ? existing : []),
        ...values,
      ]);
      if (merged.length > 0) next[key] = merged;
      else delete next[key];
    }
  }

  if (delta.remove) {
    for (const [key, values] of Object.entries(delta.remove)) {
      checkKey(key, 'set-valued property key');
      if (options.forbidIdMutation && key === 'id') {
        throw new Error('Element property "id" cannot be changed');
      }
      const existing = next[key];
      if (existing === undefined) continue;
      if (!Array.isArray(existing)) {
        throw new Error(
          `Cannot apply v4 remove to non-array property "${key}"`
        );
      }
      const remaining = subtractSetValues(existing, values);
      if (remaining.length > 0) next[key] = remaining;
      else delete next[key];
    }
  }

  if (delta.increment) {
    for (const [key, amount] of Object.entries(delta.increment)) {
      checkKey(key, 'increment property key');
      const cur = typeof next[key] === 'number' ? next[key] : 0;
      next[key] = cur + amount;
    }
  }

  return next;
}

type TextUnit =
  | Readonly<{ ch: string; kind: 'char'; marks: Record<string, unknown> }>
  | Readonly<{ kind: 'inline'; node: ElementNode }>;

type TextStream = Readonly<{
  emptyLeafMarks: Record<string, unknown> | null;
  units: TextUnit[];
}>;

function textMarksOf(node: TextNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (key === 'text') continue;
    out[key] = cloneValue(node[key]);
  }
  return out;
}

function elementPropsOf(node: ElementNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (key === 'children') continue;
    out[key] = cloneValue(node[key]);
  }
  return out;
}

function isTextBearingElement(node: ElementNode): boolean {
  return node.children.some(isTextNode);
}

function toTextStream(children: readonly Descendant[]): TextStream {
  const units: TextUnit[] = [];
  let emptyLeafMarks: Record<string, unknown> | null = null;
  for (const child of children) {
    if (isElementNode(child)) {
      units.push({ kind: 'inline', node: cloneValue(child) });
    } else {
      const marks = textMarksOf(child);
      if (child.text.length === 0 && children.length === 1) {
        emptyLeafMarks = marks;
      }
      for (let i = 0; i < child.text.length; i += 1) {
        units.push({
          ch: child.text.charAt(i),
          kind: 'char',
          marks: cloneValue(marks),
        });
      }
    }
  }
  return { emptyLeafMarks, units };
}

function fromTextStream(
  units: readonly TextUnit[],
  emptyLeafMarks: Record<string, unknown> | null = null
): Descendant[] {
  if (units.length === 0) {
    return [
      { ...(emptyLeafMarks ? cloneValue(emptyLeafMarks) : {}), text: '' },
    ];
  }
  const out: Descendant[] = [];
  let hasInlines = false;
  for (const unit of units) {
    if (unit.kind === 'inline') {
      hasInlines = true;
      const last = out.at(-1);
      if (!last || isElementNode(last)) {
        out.push({ text: '' });
      }
      out.push(cloneValue(unit.node));
    } else {
      const prev = out.at(-1);
      if (prev && isTextNode(prev)) {
        const prevMarks = textMarksOf(prev);
        if (sameValue(prevMarks, unit.marks)) {
          (prev as { text: string }).text += unit.ch;
          continue;
        }
      }
      out.push({ ...cloneValue(unit.marks), text: unit.ch });
    }
  }
  const tail = out.at(-1);
  if (hasInlines && tail && isElementNode(tail)) {
    out.push({ text: '' });
  }
  return out;
}

interface LocatedElement {
  index: number;
  node: ElementNode;
  parent: ElementNode | null;
  parentId: string | null;
  root: string;
}

interface MutableV4Doc {
  children: Descendant[];
  idMap: Map<string, LocatedElement>;
  meta?: Record<string, unknown>;
  records: Record<string, Record<string, unknown>>;
  roots: Record<string, Descendant[]>;
}

function elementIdOf(node: ElementNode): string | null {
  return typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
}

function indexNode(
  idMap: Map<string, LocatedElement>,
  root: string,
  parent: ElementNode | null,
  parentId: string | null,
  node: ElementNode,
  index: number
): void {
  const id = elementIdOf(node);
  if (id !== null) {
    idMap.set(id, { index, node, parent, parentId, root });
  }
  const nextParentId = id ?? parentId;
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    if (isElementNode(child)) {
      indexNode(idMap, root, node, nextParentId, child, i);
    }
  }
}

function indexList(
  idMap: Map<string, LocatedElement>,
  root: string,
  parent: ElementNode | null,
  parentId: string | null,
  list: readonly Descendant[]
): void {
  for (let i = 0; i < list.length; i += 1) {
    const child = list[i];
    if (isElementNode(child)) {
      indexNode(idMap, root, parent, parentId, child, i);
    }
  }
}

function unindexNode(
  idMap: Map<string, LocatedElement>,
  node: ElementNode
): void {
  const id = elementIdOf(node);
  if (id !== null) idMap.delete(id);
  for (const child of node.children) {
    if (isElementNode(child)) unindexNode(idMap, child);
  }
}

function unindexList(
  idMap: Map<string, LocatedElement>,
  list: readonly Descendant[]
): void {
  for (const child of list) {
    if (isElementNode(child)) unindexNode(idMap, child);
  }
}

function reindexChildren(
  idMap: Map<string, LocatedElement>,
  root: string,
  parent: ElementNode,
  parentId: string | null,
  prevChildren: readonly Descendant[],
  nextChildren: readonly Descendant[]
): void {
  unindexList(idMap, prevChildren);
  indexList(idMap, root, parent, parentId, nextChildren);
}

function syncSiblingIndices(
  idMap: Map<string, LocatedElement>,
  list: readonly Descendant[],
  fromIndex: number
): void {
  for (let i = fromIndex; i < list.length; i += 1) {
    const child = list[i];
    if (!isElementNode(child)) continue;
    const id = elementIdOf(child);
    if (id !== null) {
      const loc = idMap.get(id);
      if (loc) loc.index = i;
    }
  }
}

function collectSubtreeIds(
  node: ElementNode,
  out = new Set<string>()
): Set<string> {
  const id = elementIdOf(node);
  if (id !== null) {
    if (out.has(id)) {
      throw new Error(`Duplicate element id "${id}" inside inserted subtree`);
    }
    out.add(id);
  }
  for (const child of node.children) {
    if (isElementNode(child)) collectSubtreeIds(child, out);
  }
  return out;
}

function hasAncestorId(
  idMap: Map<string, LocatedElement>,
  loc: LocatedElement,
  ancestorId: string
): boolean {
  let cur = loc.parentId;
  while (cur !== null) {
    if (cur === ancestorId) return true;
    cur = idMap.get(cur)?.parentId ?? null;
  }
  return false;
}

function getRootList(state: MutableV4Doc, root: string): Descendant[] {
  if (root === 'main') return state.children;
  if (!Object.hasOwn(state.roots, root)) {
    throw new Error(`Missing v4 root "${root}"`);
  }
  return state.roots[root];
}

function setElementChildren(node: ElementNode, children: Descendant[]): void {
  (
    node as {
      -readonly [K in keyof ElementNode]: K extends 'children'
        ? Descendant[]
        : ElementNode[K];
    }
  ).children = children;
}

function getMutableChildren(node: ElementNode): Descendant[] {
  return node.children as Descendant[];
}

function insertAtPlace(
  state: MutableV4Doc,
  place: V4Place,
  node: ElementNode
): void {
  if ('root' in place) {
    assertSafeKey(place.root, 'root');
    const idx = assertNonNegativeInt(place.index, 'place index');
    const list = getRootList(state, place.root);
    if (idx > list.length) {
      throw new RangeError(
        `Invalid v4 insert index ${idx} in root "${place.root}" (length ${list.length})`
      );
    }
    list.splice(idx, 0, node);
    indexNode(state.idMap, place.root, null, null, node, idx);
    syncSiblingIndices(state.idMap, list, idx + 1);
    return;
  }

  const parentId = assertNonEmptyId(place.id, 'place id');
  const parentLoc = state.idMap.get(parentId);
  if (!parentLoc) {
    throw new Error(`Missing v4 destination element "${parentId}"`);
  }

  if ('offset' in place) {
    const offset = assertNonNegativeInt(place.offset, 'place offset');
    const prevChildren = parentLoc.node.children;
    const stream = toTextStream(prevChildren);
    if (offset > stream.units.length) {
      throw new RangeError(
        `Invalid v4 inline insert offset ${offset} in "${parentId}" (length ${stream.units.length})`
      );
    }
    stream.units.splice(offset, 0, { kind: 'inline', node });
    setElementChildren(
      parentLoc.node,
      fromTextStream(stream.units, stream.emptyLeafMarks)
    );
    reindexChildren(
      state.idMap,
      parentLoc.root,
      parentLoc.node,
      parentId,
      prevChildren,
      parentLoc.node.children
    );
    return;
  }

  const idx = assertNonNegativeInt(place.index, 'place index');
  const list = getMutableChildren(parentLoc.node);
  if (idx > list.length) {
    throw new RangeError(
      `Invalid v4 insert index ${idx} in element "${parentId}" (length ${list.length})`
    );
  }
  list.splice(idx, 0, node);
  indexNode(state.idMap, parentLoc.root, parentLoc.node, parentId, node, idx);
  syncSiblingIndices(state.idMap, list, idx + 1);
}

function removeLocated(state: MutableV4Doc, loc: LocatedElement): void {
  if (loc.parent === null) {
    const list = getRootList(state, loc.root);
    list.splice(loc.index, 1);
    unindexNode(state.idMap, loc.node);
    syncSiblingIndices(state.idMap, list, loc.index);
    return;
  }

  if (isTextBearingElement(loc.parent)) {
    const prevChildren = loc.parent.children;
    const stream = toTextStream(prevChildren);
    const unitIndex = stream.units.findIndex(
      (unit) => unit.kind === 'inline' && unit.node.id === loc.node.id
    );
    if (unitIndex !== -1) {
      stream.units.splice(unitIndex, 1);
      setElementChildren(
        loc.parent,
        fromTextStream(stream.units, stream.emptyLeafMarks)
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

  const list = getMutableChildren(loc.parent);
  list.splice(loc.index, 1);
  unindexNode(state.idMap, loc.node);
  syncSiblingIndices(state.idMap, list, loc.index);
}

function applySingleV4Step(state: MutableV4Doc, step: V4Step): void {
  if (!step || typeof step !== 'object' || typeof step.op !== 'string') {
    throw new Error('Invalid v4 step: expected object with op');
  }

  switch (step.op) {
    case 'insert_text': {
      const target = assertNonEmptyId(step.target, 'target');
      const offset = assertNonNegativeInt(step.offset, 'offset');
      if (typeof step.text !== 'string') {
        throw new Error('Invalid v4 insert_text: text must be a string');
      }
      const loc = state.idMap.get(target);
      if (!loc) throw new Error(`Missing v4 insert_text target "${target}"`);
      const prevChildren = loc.node.children;
      const stream = toTextStream(prevChildren);
      if (offset > stream.units.length) {
        throw new RangeError(
          `v4 insert_text offset ${offset} exceeds length ${stream.units.length} in "${target}"`
        );
      }
      if (step.text.length === 0) return;
      const marks: Record<string, unknown> = {};
      if (step.marks !== undefined) {
        if (
          !step.marks ||
          typeof step.marks !== 'object' ||
          Array.isArray(step.marks)
        ) {
          throw new Error('Invalid v4 insert_text: marks must be an object');
        }
        for (const [key, value] of Object.entries(step.marks)) {
          const safeKey = assertSafePropKey(key, 'mark key');
          if (value !== undefined) {
            marks[safeKey] = cloneValue(value);
          }
        }
      }
      const inserted: TextUnit[] = [];
      for (let i = 0; i < step.text.length; i += 1) {
        inserted.push({
          ch: step.text.charAt(i),
          kind: 'char',
          marks: cloneValue(marks),
        });
      }
      stream.units.splice(offset, 0, ...inserted);
      setElementChildren(
        loc.node,
        fromTextStream(stream.units, stream.emptyLeafMarks)
      );
      reindexChildren(
        state.idMap,
        loc.root,
        loc.node,
        target,
        prevChildren,
        loc.node.children
      );
      return;
    }

    case 'delete_text': {
      const target = assertNonEmptyId(step.target, 'target');
      const offset = assertNonNegativeInt(step.offset, 'offset');
      const length = assertNonNegativeInt(step.length, 'length');
      const loc = state.idMap.get(target);
      if (!loc) throw new Error(`Missing v4 delete_text target "${target}"`);
      const prevChildren = loc.node.children;
      const stream = toTextStream(prevChildren);
      if (offset + length > stream.units.length) {
        throw new RangeError(
          `v4 delete_text range [${offset}, ${offset + length}] exceeds length ${stream.units.length} in "${target}"`
        );
      }
      if (length === 0) return;
      stream.units.splice(offset, length);
      setElementChildren(
        loc.node,
        fromTextStream(
          stream.units,
          stream.units.length === 0 ? null : stream.emptyLeafMarks
        )
      );
      reindexChildren(
        state.idMap,
        loc.root,
        loc.node,
        target,
        prevChildren,
        loc.node.children
      );
      return;
    }

    case 'format_text': {
      const target = assertNonEmptyId(step.target, 'target');
      const offset = assertNonNegativeInt(step.offset, 'offset');
      const length = assertNonNegativeInt(step.length, 'length');
      const loc = state.idMap.get(target);
      if (!loc) throw new Error(`Missing v4 format_text target "${target}"`);
      const prevChildren = loc.node.children;
      const stream = toTextStream(prevChildren);
      if (offset + length > stream.units.length) {
        throw new RangeError(
          `v4 format_text range [${offset}, ${offset + length}] exceeds length ${stream.units.length} in "${target}"`
        );
      }
      if (length === 0) {
        if (stream.units.length === 0) {
          const nextMarks = applyPropDelta(stream.emptyLeafMarks ?? {}, step);
          setElementChildren(loc.node, [{ ...nextMarks, text: '' }]);
        }
        return;
      }
      for (let i = offset; i < offset + length; i += 1) {
        const unit = stream.units[i];
        if (unit.kind === 'char') {
          stream.units[i] = {
            ch: unit.ch,
            kind: 'char',
            marks: applyPropDelta(unit.marks, step),
          };
        }
      }
      setElementChildren(
        loc.node,
        fromTextStream(stream.units, stream.emptyLeafMarks)
      );
      reindexChildren(
        state.idMap,
        loc.root,
        loc.node,
        target,
        prevChildren,
        loc.node.children
      );
      return;
    }

    case 'insert_node': {
      if (!isElementNode(step.node)) {
        throw new Error('Invalid v4 insert_node: expected element node');
      }
      const node = cloneValue(step.node);
      const ids = collectSubtreeIds(node);
      for (const id of ids) {
        if (state.idMap.has(id)) {
          throw new Error(
            `Cannot insert v4 node with existing live element id "${id}"`
          );
        }
      }
      insertAtPlace(state, step.to, node);
      return;
    }

    case 'remove_node': {
      const id = assertNonEmptyId(step.id, 'id');
      const loc = state.idMap.get(id);
      if (!loc) throw new Error(`Missing v4 remove_node target "${id}"`);
      removeLocated(state, loc);
      return;
    }

    case 'move_node': {
      const id = assertNonEmptyId(step.id, 'id');
      const loc = state.idMap.get(id);
      if (!loc) throw new Error(`Missing v4 move_node target "${id}"`);
      if ('id' in step.to) {
        if (step.to.id === id) {
          throw new Error(`Cycle: cannot move element "${id}" into itself`);
        }
        const dest = state.idMap.get(step.to.id);
        if (!dest) {
          throw new Error(`Missing v4 move_node destination "${step.to.id}"`);
        }
        if (hasAncestorId(state.idMap, dest, id)) {
          throw new Error(
            `Cycle: cannot move element "${id}" into descendant "${step.to.id}"`
          );
        }
      }
      const moved = loc.node;
      removeLocated(state, loc);
      insertAtPlace(state, step.to, moved);
      return;
    }

    case 'split_node': {
      const id = assertNonEmptyId(step.id, 'id');
      const newId = assertNonEmptyId(step.newId, 'newId');
      const at = assertNonNegativeInt(step.at, 'at');
      const loc = state.idMap.get(id);
      if (!loc) throw new Error(`Missing v4 split_node target "${id}"`);
      if (state.idMap.has(newId)) {
        throw new Error(
          `Cannot split v4 node with existing live id "${newId}"`
        );
      }
      const baseProps = elementPropsOf(loc.node);
      delete baseProps.id;
      const nextProps: Record<string, unknown> = { ...baseProps };
      if (step.props) {
        for (const [k, v] of Object.entries(step.props)) {
          if (k === 'id') continue;
          assertSafePropKey(k, 'split prop key');
          if (v === undefined) delete nextProps[k];
          else nextProps[k] = cloneValue(v);
        }
      }

      let rightChildren: Descendant[];
      if (isTextBearingElement(loc.node)) {
        const prevChildren = loc.node.children;
        const stream = toTextStream(prevChildren);
        if (at > stream.units.length) {
          throw new RangeError(
            `v4 split_node offset ${at} exceeds length ${stream.units.length} in "${id}"`
          );
        }
        const leftUnits = stream.units.slice(0, at);
        const rightUnits = stream.units.slice(at);
        setElementChildren(
          loc.node,
          fromTextStream(
            leftUnits,
            leftUnits.length === 0 ? stream.emptyLeafMarks : null
          )
        );
        rightChildren = fromTextStream(
          rightUnits,
          rightUnits.length === 0 ? stream.emptyLeafMarks : null
        );
        reindexChildren(
          state.idMap,
          loc.root,
          loc.node,
          id,
          prevChildren,
          loc.node.children
        );
      } else {
        const children = getMutableChildren(loc.node);
        if (at > children.length) {
          throw new RangeError(
            `v4 split_node child index ${at} exceeds length ${children.length} in "${id}"`
          );
        }
        rightChildren = children.splice(at);
        unindexList(state.idMap, rightChildren);
      }

      const sibling = {
        ...nextProps,
        children: rightChildren,
        id: newId,
      } as unknown as ElementNode;

      const parentList =
        loc.parent === null
          ? getRootList(state, loc.root)
          : getMutableChildren(loc.parent);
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
      const targetId = assertNonEmptyId(step.target, 'target');
      const sourceId = assertNonEmptyId(step.source, 'source');
      const targetLoc = state.idMap.get(targetId);
      const sourceLoc = state.idMap.get(sourceId);
      if (!targetLoc || !sourceLoc) {
        throw new Error(
          `Missing v4 join_nodes target "${targetId}" or source "${sourceId}"`
        );
      }
      const midNode =
        targetLoc.parent !== null &&
        isTextBearingElement(targetLoc.parent) &&
        sourceLoc.index === targetLoc.index + 2
          ? targetLoc.parent.children[targetLoc.index + 1]
          : undefined;
      const hasEmptyInlineSpacer =
        midNode !== undefined &&
        isTextNode(midNode) &&
        midNode.text.length === 0;
      if (
        targetLoc.root !== sourceLoc.root ||
        targetLoc.parent !== sourceLoc.parent ||
        (sourceLoc.index !== targetLoc.index + 1 && !hasEmptyInlineSpacer)
      ) {
        throw new Error(
          `v4 join_nodes requires "${sourceId}" to immediately follow "${targetId}"`
        );
      }

      const sourceNode = sourceLoc.node;
      const rightChildren = sourceNode.children;
      removeLocated(state, sourceLoc);

      const liveTarget = state.idMap.get(targetId);
      if (!liveTarget) {
        throw new Error(`Missing v4 join_nodes target "${targetId}"`);
      }

      if (
        isTextBearingElement(liveTarget.node) &&
        isTextBearingElement(sourceNode)
      ) {
        const prevChildren = liveTarget.node.children;
        const leftStream = toTextStream(prevChildren);
        const rightStream = toTextStream(rightChildren);
        const mergedUnits = [...leftStream.units, ...rightStream.units];
        setElementChildren(
          liveTarget.node,
          fromTextStream(
            mergedUnits,
            mergedUnits.length === 0
              ? (leftStream.emptyLeafMarks ?? rightStream.emptyLeafMarks)
              : null
          )
        );
        reindexChildren(
          state.idMap,
          liveTarget.root,
          liveTarget.node,
          targetId,
          prevChildren,
          liveTarget.node.children
        );
      } else {
        const oldLen = liveTarget.node.children.length;
        const combined = [...liveTarget.node.children, ...rightChildren];
        setElementChildren(liveTarget.node, combined);
        for (let i = 0; i < rightChildren.length; i += 1) {
          const child = rightChildren[i];
          if (isElementNode(child)) {
            indexNode(
              state.idMap,
              liveTarget.root,
              liveTarget.node,
              targetId,
              child,
              oldLen + i
            );
          }
        }
      }
      return;
    }

    case 'set_props': {
      const id = assertNonEmptyId(step.id, 'id');
      const loc = state.idMap.get(id);
      if (!loc) throw new Error(`Missing v4 set_props target "${id}"`);
      const nextProps = applyPropDelta(elementPropsOf(loc.node), step, {
        forbidIdMutation: true,
      });
      const rec = loc.node as Record<string, unknown>;
      for (const k of Object.keys(rec)) {
        if (k === 'children') continue;
        if (!Object.hasOwn(nextProps, k)) delete rec[k];
      }
      for (const [k, v] of Object.entries(nextProps)) {
        rec[k] = v;
      }
      return;
    }

    case 'wrap_inline': {
      const target = assertNonEmptyId(step.target, 'target');
      const offset = assertNonNegativeInt(step.offset, 'offset');
      const length = assertNonNegativeInt(step.length, 'length');
      if (!isElementNode(step.node)) {
        throw new Error('Invalid v4 wrap_inline: expected element node');
      }
      const loc = state.idMap.get(target);
      if (!loc) throw new Error(`Missing v4 wrap_inline target "${target}"`);
      const shell = cloneValue(step.node);
      const wrapperId = elementIdOf(shell);
      if (wrapperId !== null && state.idMap.has(wrapperId)) {
        throw new Error(
          `Cannot wrap_inline with existing live element id "${wrapperId}"`
        );
      }
      const prevChildren = loc.node.children;
      const stream = toTextStream(prevChildren);
      if (offset + length > stream.units.length) {
        throw new RangeError(
          `v4 wrap_inline range [${offset}, ${offset + length}] exceeds length ${stream.units.length} in "${target}"`
        );
      }
      const wrappedUnits = stream.units.splice(offset, length);
      const wrappedNode: ElementNode = {
        ...shell,
        children: fromTextStream(wrappedUnits),
      };
      stream.units.splice(offset, 0, { kind: 'inline', node: wrappedNode });
      setElementChildren(
        loc.node,
        fromTextStream(stream.units, stream.emptyLeafMarks)
      );
      reindexChildren(
        state.idMap,
        loc.root,
        loc.node,
        target,
        prevChildren,
        loc.node.children
      );
      return;
    }

    case 'unwrap_inline': {
      const id = assertNonEmptyId(step.id, 'id');
      const parentId = assertNonEmptyId(step.parent, 'parent');
      const loc = state.idMap.get(id);
      const parentLoc = state.idMap.get(parentId);
      if (!loc || !parentLoc || loc.parent !== parentLoc.node) {
        throw new Error(
          `Invalid v4 unwrap_inline: "${id}" is not a direct child of "${parentId}"`
        );
      }
      const prevChildren = parentLoc.node.children;
      const parentStream = toTextStream(prevChildren);
      const inlineIndex = parentStream.units.findIndex(
        (unit) => unit.kind === 'inline' && unit.node.id === id
      );
      if (inlineIndex === -1) {
        throw new Error(`Missing inline child "${id}" in parent "${parentId}"`);
      }
      const innerStream = toTextStream(loc.node.children);
      parentStream.units.splice(inlineIndex, 1, ...innerStream.units);
      setElementChildren(
        parentLoc.node,
        fromTextStream(
          parentStream.units,
          parentStream.units.length === 0
            ? (innerStream.emptyLeafMarks ?? parentStream.emptyLeafMarks)
            : null
        )
      );
      reindexChildren(
        state.idMap,
        parentLoc.root,
        parentLoc.node,
        parentId,
        prevChildren,
        parentLoc.node.children
      );
      return;
    }

    case 'create_root': {
      const root = assertSafeKey(step.root, 'root');
      if (root === 'main') {
        throw new Error('Cannot create primary root "main"');
      }
      if (Object.hasOwn(state.roots, root)) {
        throw new Error(`Root "${root}" already exists`);
      }
      state.roots[root] = [];
      return;
    }

    case 'delete_root': {
      const root = assertSafeKey(step.root, 'root');
      if (root === 'main') {
        throw new Error('Cannot delete primary root "main"');
      }
      if (!Object.hasOwn(state.roots, root)) {
        throw new Error(`Missing v4 root "${root}"`);
      }
      const removed = state.roots[root];
      delete state.roots[root];
      unindexList(state.idMap, removed);
      return;
    }

    case 'patch_record': {
      const recordSet = assertSafeKey(step.recordSet, 'recordSet');
      if (recordSet === 'record-meta' || recordSet.startsWith('authored-')) {
        throw new Error(
          `Invalid v4 patch_record: recordSet "${recordSet}" is reserved`
        );
      }
      const id = assertNonEmptyId(step.id, 'record id');
      const writeId = assertNonEmptyId(step.writeId, 'writeId');
      if (writeId.includes('\u0000')) {
        throw new Error(
          'Invalid v4 patch_record: writeId cannot contain NUL characters'
        );
      }
      if (step.action === 'put') {
        if (
          !step.record ||
          typeof step.record !== 'object' ||
          Array.isArray(step.record)
        ) {
          throw new Error(
            'Invalid v4 patch_record put: record must be an object'
          );
        }
        const recordKeys = Object.keys(step.record);
        for (const key of recordKeys) {
          assertSafeKey(key, 'record field key');
        }
        if (
          recordSet === 'shared-state' &&
          (recordKeys.length !== 1 ||
            recordKeys[0] !== 'value' ||
            step.record.value === undefined)
        ) {
          throw new Error(
            'Invalid v4 patch_record put on shared-state: record must contain only { value }'
          );
        }
        if (step.fieldWriteIds !== undefined) {
          if (
            !step.fieldWriteIds ||
            typeof step.fieldWriteIds !== 'object' ||
            Array.isArray(step.fieldWriteIds)
          ) {
            throw new Error(
              'Invalid v4 patch_record put: fieldWriteIds must be an object'
            );
          }
          for (const [key, value] of Object.entries(step.fieldWriteIds)) {
            assertSafeKey(key, 'fieldWriteIds key');
            const fw = assertNonEmptyId(value, `fieldWriteIds.${key}`);
            if (fw.includes('\u0000')) {
              throw new Error(
                `Invalid v4 patch_record put: fieldWriteIds.${key} cannot contain NUL characters`
              );
            }
          }
        }
        if (!state.records[recordSet]) state.records[recordSet] = {};
        state.records[recordSet][id] = cloneValue(step.record);
      } else if (step.action === 'patch') {
        if (recordSet === 'shared-state') {
          throw new Error(
            'Invalid v4 patch_record: shared-state does not allow action "patch"; use "put" or "drop"'
          );
        }
        if (
          !step.delta ||
          typeof step.delta !== 'object' ||
          Array.isArray(step.delta)
        ) {
          throw new Error(
            'Invalid v4 patch_record patch: delta must be an object'
          );
        }
        if (step.delta.increment !== undefined) {
          if (
            !step.delta.increment ||
            typeof step.delta.increment !== 'object' ||
            Array.isArray(step.delta.increment)
          ) {
            throw new Error(
              'Invalid v4 patch_record delta: increment must be an object'
            );
          }
          for (const [key, value] of Object.entries(step.delta.increment)) {
            assertSafeKey(key, 'patch_record.delta.increment key');
            if (
              typeof value !== 'number' ||
              !Number.isSafeInteger(value) ||
              value === 0
            ) {
              throw new Error(
                `Invalid v4 patch_record delta increment.${key}: expected non-zero safe integer`
              );
            }
          }
        }
        const seenDeltaKeys = new Set<string>();
        const registerDeltaKey = (key: string) => {
          if (seenDeltaKeys.has(key)) {
            throw new Error(
              `Invalid v4 patch_record delta: key "${key}" appears in multiple clauses`
            );
          }
          seenDeltaKeys.add(key);
        };
        for (const key of Object.keys(step.delta.set ?? {})) {
          registerDeltaKey(key);
        }
        for (const key of step.delta.unset ?? []) {
          registerDeltaKey(key);
        }
        for (const key of Object.keys(step.delta.add ?? {})) {
          registerDeltaKey(key);
        }
        for (const key of Object.keys(step.delta.remove ?? {})) {
          registerDeltaKey(key);
        }
        for (const key of Object.keys(step.delta.increment ?? {})) {
          registerDeltaKey(key);
        }
        if (!state.records[recordSet]) state.records[recordSet] = {};
        const cur = state.records[recordSet][id];
        const base =
          cur && typeof cur === 'object' && !Array.isArray(cur)
            ? (cur as Record<string, unknown>)
            : {};
        state.records[recordSet][id] = applyPropDelta(base, step.delta, {
          allowReservedNodeKeys: true,
        });
      } else if (step.action === 'drop') {
        if (state.records[recordSet]) {
          delete state.records[recordSet][id];
          if (Object.keys(state.records[recordSet]).length === 0) {
            delete state.records[recordSet];
          }
        }
      } else {
        throw new Error(
          `Unsupported v4 patch_record action "${String((step as { action?: unknown }).action)}"`
        );
      }
      return;
    }

    default: {
      throw new Error(
        `Unsupported v4 step op "${String((step as { op?: unknown }).op)}"`
      );
    }
  }
}

/**
 * Replays serialized v4 document-change steps accurately by node ID / V4Place
 * onto a DocumentValue without dropping ops or guessing [0,0].
 */
export function applyV4StepsToDocument(
  value: DocumentValue,
  steps: readonly V4Step[]
): DocumentValue {
  if (steps.length === 0) return value;

  const children: Descendant[] = [...cloneValue(value.children)];
  const roots: Record<string, Descendant[]> = {};
  if (value.roots) {
    for (const rootName of Object.keys(value.roots)) {
      if (!isSafeObjectKey(rootName) || !Object.hasOwn(value.roots, rootName)) {
        continue;
      }
      roots[rootName] = [...cloneValue(value.roots[rootName])];
    }
  }
  const records: Record<string, Record<string, unknown>> = {};
  if (value.records) {
    for (const setKey of Object.keys(value.records)) {
      if (!isSafeObjectKey(setKey) || !Object.hasOwn(value.records, setKey)) {
        continue;
      }
      records[setKey] = cloneValue(value.records[setKey]);
    }
  }

  const idMap = new Map<string, LocatedElement>();
  indexList(idMap, 'main', null, null, children);
  for (const [rootName, rootNodes] of Object.entries(roots)) {
    indexList(idMap, rootName, null, null, rootNodes);
  }

  const state: MutableV4Doc = {
    children,
    idMap,
    ...(value.meta ? { meta: cloneValue(value.meta) } : {}),
    records,
    roots,
  };

  for (const step of steps) {
    applySingleV4Step(state, step);
  }

  const hasRoots = Object.keys(state.roots).length > 0;
  const hasRecords = Object.keys(state.records).length > 0;
  return {
    children: state.children,
    ...(state.meta ? { meta: state.meta } : {}),
    ...(hasRecords ? { records: state.records } : {}),
    ...(hasRoots ? { roots: state.roots } : {}),
  };
}

/**
 * Replays an array of serialized v4 changes (DocumentChangeJson or raw V4Step[]) onto a DocumentValue.
 */
export function replayV4ChangesOnDocument(
  value: DocumentValue,
  changes: ReadonlyArray<V4ChangeJson | V4Step>
): DocumentValue {
  let cur = value;
  for (const entry of changes) {
    if (!entry || typeof entry !== 'object') continue;
    if ('op' in entry && typeof entry.op === 'string') {
      cur = applyV4StepsToDocument(cur, [entry]);
      continue;
    }
    const change = entry;
    if (Array.isArray(change.steps) && change.steps.length > 0) {
      cur = applyV4StepsToDocument(cur, change.steps);
    }
    if (change.records && typeof change.records === 'object') {
      const syntheticSteps: V4Step[] = [];
      for (const [recordSet, ops] of Object.entries(change.records)) {
        if (!ops || typeof ops !== 'object') continue;
        if (ops.put) {
          for (const [id, rec] of Object.entries(ops.put)) {
            syntheticSteps.push({
              action: 'put',
              id,
              op: 'patch_record',
              record: rec,
              recordSet,
              writeId: 'v4-replay',
            });
          }
        }
        if (ops.patch) {
          for (const [id, delta] of Object.entries(ops.patch)) {
            syntheticSteps.push({
              action: 'patch',
              delta,
              id,
              op: 'patch_record',
              recordSet,
              writeId: 'v4-replay',
            });
          }
        }
        if (ops.drop) {
          for (const id of ops.drop) {
            syntheticSteps.push({
              action: 'drop',
              id,
              op: 'patch_record',
              recordSet,
              writeId: 'v4-replay',
            });
          }
        }
      }
      if (syntheticSteps.length > 0) {
        cur = applyV4StepsToDocument(cur, syntheticSteps);
      }
    }
  }
  return cur;
}
