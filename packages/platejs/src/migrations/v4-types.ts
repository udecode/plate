import {
  assertSafeObjectKey,
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  sameValue,
  type Step,
  type TextNode,
} from '../core';

/** Target location descriptor for inserting or moving nodes in v4 changes. */
export type V4Place =
  | Readonly<{ index: number; root: string }>
  | Readonly<{ id: string; index: number }>
  | Readonly<{ id: string; offset: number }>;

/** Property mutation delta supporting set, unset, add, and remove operations. */
export type V4PropDelta = Readonly<{
  add?: Readonly<Record<string, readonly unknown[]>>;
  remove?: Readonly<Record<string, readonly unknown[]>>;
  set?: Readonly<Record<string, unknown>>;
  unset?: readonly string[];
}>;

/** Record property mutation delta extending `V4PropDelta` with numeric increments. */
export type V4RecordPropDelta = V4PropDelta &
  Readonly<{
    increment?: Readonly<Record<string, number>>;
  }>;

/** Union of atomic document mutation operations used in v4 changes. */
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

/** Serialized v4 change payload bundling document steps and record mutations. */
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
const UNSAFE_DELETABLE_ROOT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/** Validates that a v4 root key is a non-empty, deletable string. */
export function assertDeletableRootKey(key: unknown, label: string): string {
  if (typeof key !== 'string' || key.length === 0) {
    throw new Error(`Invalid v4 ${label} "${String(key)}"`);
  }
  if (UNSAFE_DELETABLE_ROOT_KEYS.has(key)) {
    throw new Error(`Unsafe v4 ${label} "${key}"`);
  }
  return key;
}

/** Validates that a v4 key is a non-empty, prototype-safe string. */
export function assertSafeKey(key: unknown, label: string): string {
  if (typeof key !== 'string' || key.length === 0) {
    throw new Error(`Invalid v4 ${label} "${String(key)}"`);
  }
  assertSafeObjectKey(key, `v4 ${label}`);
  return key;
}

/** Validates that a v4 property key is safe and not a reserved node field. */
export function assertSafePropKey(key: unknown, label: string): string {
  const safe = assertSafeKey(key, label);
  if (RESERVED_NODE_KEYS.has(safe)) {
    throw new Error(`Reserved v4 ${label} "${safe}" is not allowed`);
  }
  return safe;
}

/** Validates that a v4 identifier is a non-empty string. */
export function assertNonEmptyId(id: unknown, label: string): string {
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(`Invalid v4 ${label}: expected non-empty string`);
  }
  return id;
}

/** Validates that a v4 index or offset is a non-negative safe integer. */
export function assertNonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `Invalid v4 ${label}: expected non-negative integer, got ${String(value)}`
    );
  }
  return value;
}

/** Checks whether a value is a non-null, non-array plain object record. */
export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** Reads the non-empty string ID of an element node, or null if absent. */
export function elementIdOf(node: ElementNode): string | null {
  const raw = (node as Record<string, unknown>).id;
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** Formats a root key as an optional step argument, omitting the primary root. */
export function rootKeyArg(root: string): { readonly root?: string } {
  return root === 'main' ? {} : { root };
}

/** Returns the top-level children array for a named or primary document root. */
export function getRootChildren(
  doc: DocumentValue,
  root: string
): readonly Descendant[] {
  if (root === 'main') return doc.children;
  if (!doc.roots || !Object.hasOwn(doc.roots, root)) {
    throw new Error(`Missing v4 root "${root}"`);
  }
  return doc.roots[root];
}

/** Element node paired with its document path and owning root key. */
export interface LocatedNode {
  readonly node: ElementNode;
  readonly path: Path;
  readonly root: string;
}

/** Finds an element node by ID across all document roots. */
export function locateElementById(
  doc: DocumentValue,
  id: string
): LocatedNode | null {
  const walk = (
    nodes: readonly Descendant[],
    root: string,
    prefix: Path
  ): LocatedNode | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];
      if (!isElementNode(child)) continue;
      const curPath = [...prefix, i];
      if (elementIdOf(child) === id) {
        return { node: child, path: curPath, root };
      }
      const found = walk(child.children, root, curPath);
      if (found) return found;
    }
    return null;
  };

  const mainHit = walk(doc.children, 'main', []);
  if (mainHit) return mainHit;
  if (doc.roots) {
    for (const rootName of Object.keys(doc.roots)) {
      if (!Object.hasOwn(doc.roots, rootName)) continue;
      const hit = walk(doc.roots[rootName], rootName, []);
      if (hit) return hit;
    }
  }
  return null;
}

/** Verifies that all element IDs across a document are unique and returns them. */
export function assertUniqueDocumentIds(doc: DocumentValue): Set<string> {
  if (doc.roots && Object.hasOwn(doc.roots, 'main')) {
    throw new Error('Invalid v4 document: roots cannot contain "main"');
  }
  const ids = new Set<string>();
  const walk = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      const id = elementIdOf(n);
      if (id !== null) {
        if (ids.has(id)) {
          throw new Error(`Duplicate v4 element id "${id}" in document`);
        }
        ids.add(id);
      }
      walk(n.children);
    }
  };
  walk(doc.children);
  if (doc.roots) {
    for (const k of Object.keys(doc.roots)) {
      if (Object.hasOwn(doc.roots, k)) walk(doc.roots[k]);
    }
  }
  return ids;
}

/** Collects the set of all non-empty element IDs across a document. */
export function collectAllElementIds(doc: DocumentValue): Set<string> {
  const ids = new Set<string>();
  const walk = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      const id = elementIdOf(n);
      if (id !== null) ids.add(id);
      walk(n.children);
    }
  };
  walk(doc.children);
  if (doc.roots) {
    for (const k of Object.keys(doc.roots)) {
      if (Object.hasOwn(doc.roots, k)) walk(doc.roots[k]);
    }
  }
  return ids;
}

/** Collects all element IDs within a subtree while rejecting duplicate IDs. */
export function collectSubtreeIds(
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

/** Clones all mark properties from a text node, excluding its `text` field. */
export function textMarksOf(node: TextNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (key === 'text') continue;
    out[key] = cloneValue(node[key]);
  }
  return out;
}

/** Clones all properties from an element node, excluding its `children` field. */
export function elementPropsOf(node: ElementNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (key === 'children') continue;
    out[key] = cloneValue(node[key]);
  }
  return out;
}

function canonicalValueKey(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalValueKey(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalValueKey(obj[k])}`)
    .join(',')}}`;
}

function mergeSetValues(
  base: readonly unknown[],
  toAdd: readonly unknown[]
): unknown[] {
  const out = base.map((v) => cloneValue(v));
  for (const item of toAdd) {
    if (!out.some((existing) => sameValue(existing, item))) {
      out.push(cloneValue(item));
    }
  }
  out.sort((a, b) => {
    const ka = canonicalValueKey(a);
    const kb = canonicalValueKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return out;
}

function subtractSetValues(
  base: readonly unknown[],
  toRemove: readonly unknown[]
): unknown[] {
  return base
    .filter((existing) => !toRemove.some((rem) => sameValue(existing, rem)))
    .map((v) => cloneValue(v));
}

/** Applies a v4 property delta to a cloned property map with key validation. */
export function applyPropDelta(
  current: Record<string, unknown>,
  delta: V4RecordPropDelta,
  options: {
    readonly allowReservedNodeKeys: boolean;
    readonly forbidIdAndType?: boolean;
    readonly keepEmptySet?: boolean;
  }
): Record<string, unknown> {
  const next: Record<string, unknown> = cloneValue(current);
  const checkKey = options.allowReservedNodeKeys
    ? assertSafeKey
    : assertSafePropKey;
  const checkTargetKey = (key: unknown, label: string): string => {
    const safe = checkKey(key, label);
    if (options.forbidIdAndType && safe === 'id') {
      throw new Error(
        `Cannot mutate reserved element property "id" in ${label}`
      );
    }
    return safe;
  };

  if (delta.unset !== undefined) {
    if (!Array.isArray(delta.unset)) {
      throw new Error('Invalid v4 delta: unset must be an array');
    }
    for (const key of delta.unset) {
      const safe = checkTargetKey(key, 'unset property key');
      if (options.forbidIdAndType && safe === 'type') {
        throw new Error('Cannot unset required element property "type"');
      }
      delete next[safe];
    }
  }
  if (delta.set !== undefined) {
    if (!isPlainObject(delta.set)) {
      throw new Error('Invalid v4 delta: set must be an object');
    }
    for (const [key, value] of Object.entries(delta.set)) {
      const safe = checkTargetKey(key, 'set property key');
      if (
        options.forbidIdAndType &&
        safe === 'type' &&
        (typeof value !== 'string' || value.length === 0)
      ) {
        throw new Error(
          'Cannot set element "type" to an empty or non-string value'
        );
      }
      if (value === undefined) delete next[safe];
      else next[safe] = cloneValue(value);
    }
  }
  if (delta.add !== undefined) {
    if (!isPlainObject(delta.add)) {
      throw new Error('Invalid v4 delta: add must be an object');
    }
    for (const [key, values] of Object.entries(delta.add)) {
      const safe = checkTargetKey(key, 'add property key');
      if (options.forbidIdAndType && safe === 'type') {
        throw new Error('Cannot apply v4 add to element "type"');
      }
      if (!Array.isArray(values)) {
        throw new Error(`Invalid v4 add for "${safe}": expected array`);
      }
      const existing = next[safe];
      if (existing !== undefined && !Array.isArray(existing)) {
        throw new Error(`Cannot apply v4 add to non-array property "${safe}"`);
      }
      const merged = mergeSetValues(existing ?? [], values);
      if (merged.length === 0 && !options.keepEmptySet) {
        delete next[safe];
      } else {
        next[safe] = merged;
      }
    }
  }
  if (delta.remove !== undefined) {
    if (!isPlainObject(delta.remove)) {
      throw new Error('Invalid v4 delta: remove must be an object');
    }
    for (const [key, values] of Object.entries(delta.remove)) {
      const safe = checkTargetKey(key, 'remove property key');
      if (options.forbidIdAndType && safe === 'type') {
        throw new Error('Cannot apply v4 remove to element "type"');
      }
      if (!Array.isArray(values)) {
        throw new Error(`Invalid v4 remove for "${safe}": expected array`);
      }
      const existing = next[safe];
      if (existing === undefined) continue;
      if (!Array.isArray(existing)) {
        throw new Error(
          `Cannot apply v4 remove to non-array property "${safe}"`
        );
      }
      const remaining = subtractSetValues(existing, values);
      if (remaining.length === 0 && !options.keepEmptySet) {
        delete next[safe];
      } else {
        next[safe] = remaining;
      }
    }
  }
  if (delta.increment !== undefined) {
    if (!isPlainObject(delta.increment)) {
      throw new Error('Invalid v4 delta: increment must be an object');
    }
    for (const [key, amount] of Object.entries(delta.increment)) {
      const safe = checkTargetKey(key, 'increment property key');
      const cur =
        typeof next[safe] === 'number' && Number.isSafeInteger(next[safe])
          ? next[safe]
          : 0;
      const sum = cur + amount;
      next[safe] = Math.max(
        Number.MIN_SAFE_INTEGER,
        Math.min(Number.MAX_SAFE_INTEGER, sum)
      );
    }
  }
  return next;
}

/** Flattened inline element or marked text segment used during v4 text lowering. */
export type TextRun =
  | Readonly<{ kind: 'inline'; node: ElementNode }>
  | Readonly<{ kind: 'text'; marks: Record<string, unknown>; text: string }>;

/** Flattens element children into a linear sequence of text and inline runs. */
export function toRuns(children: readonly Descendant[]): {
  readonly emptyLeafMarks: Record<string, unknown> | null;
  readonly length: number;
  readonly runs: TextRun[];
} {
  const runs: TextRun[] = [];
  let length = 0;
  let emptyLeafMarks: Record<string, unknown> | null = null;
  for (const child of children) {
    if (isElementNode(child)) {
      runs.push({ kind: 'inline', node: cloneValue(child) });
      length += 1;
    } else {
      const marks = textMarksOf(child);
      if (child.text.length === 0 && children.length === 1) {
        emptyLeafMarks = marks;
      }
      if (child.text.length > 0) {
        runs.push({ kind: 'text', marks, text: child.text });
        length += child.text.length;
      }
    }
  }
  return { emptyLeafMarks, length, runs };
}

/** Rebuilds normalized Plate children nodes from a sequence of text runs. */
export function fromRuns(
  runs: readonly TextRun[],
  emptyLeafMarks: Record<string, unknown> | null = null
): Descendant[] {
  if (runs.length === 0) {
    return [
      { ...(emptyLeafMarks ? cloneValue(emptyLeafMarks) : {}), text: '' },
    ];
  }
  const out: Descendant[] = [];
  let hasInline = false;
  for (const run of runs) {
    if (run.kind === 'inline') {
      hasInline = true;
      const last = out.at(-1);
      if (!last || isElementNode(last)) out.push({ text: '' });
      out.push(cloneValue(run.node));
    } else if (run.text.length > 0) {
      const prev = out.at(-1);
      if (prev && isTextNode(prev) && sameValue(textMarksOf(prev), run.marks)) {
        out[out.length - 1] = { ...prev, text: prev.text + run.text };
      } else {
        out.push({ ...cloneValue(run.marks), text: run.text });
      }
    }
  }
  if (hasInline) {
    const last = out.at(-1);
    if (!last || isElementNode(last)) out.push({ text: '' });
  }
  return out.length > 0 ? out : [{ text: '' }];
}

/** Splits a list of text runs into left and right halves at a character offset. */
export function splitRunsAt(
  runs: readonly TextRun[],
  offset: number
): { readonly left: TextRun[]; readonly right: TextRun[] } {
  const left: TextRun[] = [];
  const right: TextRun[] = [];
  let pos = 0;
  for (const run of runs) {
    const len = run.kind === 'inline' ? 1 : run.text.length;
    if (pos + len <= offset) {
      left.push(run);
    } else if (pos >= offset) {
      right.push(run);
    } else if (run.kind === 'text') {
      const cut = offset - pos;
      left.push({
        kind: 'text',
        marks: cloneValue(run.marks),
        text: run.text.slice(0, cut),
      });
      right.push({
        kind: 'text',
        marks: cloneValue(run.marks),
        text: run.text.slice(cut),
      });
    }
    pos += len;
  }
  return { left, right };
}

/** Builds a `spliceChildren` core step replacing a node's child list. */
export function spliceChildrenStep(
  path: Path,
  root: string,
  prevChildren: readonly Descendant[],
  nextChildren: readonly Descendant[]
): Step {
  return {
    index: 0,
    insert: cloneValue(nextChildren),
    kind: 'spliceChildren',
    path,
    removed: cloneValue(prevChildren),
    ...rootKeyArg(root),
  };
}

/** Lowers a v4 element insertion at a `V4Place` into a core `Step`. */
export function lowerInsertAtPlace(
  doc: DocumentValue,
  place: V4Place,
  node: ElementNode
): Step {
  if ('root' in place) {
    const root = assertSafeKey(place.root, 'root');
    const idx = assertNonNegativeInt(place.index, 'place index');
    const list = getRootChildren(doc, root);
    if (idx > list.length) {
      throw new RangeError(
        `Invalid v4 insert index ${idx} in root "${root}" (length ${list.length})`
      );
    }
    return {
      index: idx,
      insert: [cloneValue(node)],
      kind: 'spliceChildren',
      path: [],
      removed: [],
      ...rootKeyArg(root),
    };
  }

  const parentId = assertNonEmptyId(place.id, 'place id');
  const parentLoc = locateElementById(doc, parentId);
  if (!parentLoc) {
    throw new Error(`Missing v4 destination element "${parentId}"`);
  }
  if ('offset' in place) {
    const offset = assertNonNegativeInt(place.offset, 'place offset');
    const stream = toRuns(parentLoc.node.children);
    if (offset > stream.length) {
      throw new RangeError(
        `Invalid v4 inline insert offset ${offset} in "${parentId}" (length ${stream.length})`
      );
    }
    const { left, right } = splitRunsAt(stream.runs, offset);
    const nextChildren = fromRuns(
      [...left, { kind: 'inline', node: cloneValue(node) }, ...right],
      stream.emptyLeafMarks
    );
    return spliceChildrenStep(
      parentLoc.path,
      parentLoc.root,
      parentLoc.node.children,
      nextChildren
    );
  }

  const idx = assertNonNegativeInt(place.index, 'place index');
  if (idx > parentLoc.node.children.length) {
    throw new RangeError(
      `Invalid v4 insert index ${idx} in "${parentId}" (length ${parentLoc.node.children.length})`
    );
  }
  return {
    index: idx,
    insert: [cloneValue(node)],
    kind: 'spliceChildren',
    path: parentLoc.path,
    removed: [],
    ...rootKeyArg(parentLoc.root),
  };
}
