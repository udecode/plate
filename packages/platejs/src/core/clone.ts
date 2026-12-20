import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';

/** Property names blocked during cloning to prevent prototype pollution. */
export const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'prototype',
  'toLocaleString',
  'toString',
  'valueOf',
]);

/** Returns true when a key is safe to assign on a plain object. */
export function isSafeObjectKey(key: string): boolean {
  return !UNSAFE_OBJECT_KEYS.has(key);
}

/** Throws when a dynamic object key is a prototype pollution vector. */
export function assertSafeObjectKey(key: string, label = 'key'): void {
  if (UNSAFE_OBJECT_KEYS.has(key)) {
    throw new Error(`Unsafe ${label} "${key}" is forbidden`);
  }
}

/** Creates a null-prototype dictionary immune to Object.prototype lookups. */
export function createNullProtoRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype) as object;

function readDescriptorGetter<T>(
  proto: object,
  prop: string,
  target: object,
  fallback: T
): T {
  const desc = Object.getOwnPropertyDescriptor(proto, prop);
  const getter = desc ? Reflect.get(desc, 'get') : undefined;
  if (typeof getter === 'function') {
    return Reflect.apply(getter, target, []) as T;
  }
  return fallback;
}

function objectTag(value: object) {
  return Object.prototype.toString.call(value);
}

function getViewSliceInfo(view: ArrayBufferView): {
  readonly buffer: ArrayBufferLike;
  readonly byteLength: number;
  readonly byteOffset: number;
} {
  const proto =
    objectTag(view) === '[object DataView]'
      ? DataView.prototype
      : TYPED_ARRAY_PROTO;
  const read = <K extends keyof ArrayBufferView>(key: K) =>
    readDescriptorGetter(proto, key, view, view[key]);
  return {
    buffer: read('buffer'),
    byteLength: read('byteLength'),
    byteOffset: read('byteOffset'),
  };
}

const VIEW_CTORS: Record<
  string,
  new (buf: ArrayBufferLike) => ArrayBufferView
> = {
  BigInt64Array,
  BigUint64Array,
  DataView,
  Float32Array,
  Float64Array,
  Int16Array,
  Int32Array,
  Int8Array,
  Uint16Array,
  Uint32Array,
  Uint8Array,
  Uint8ClampedArray,
};

function cloneArrayBufferView(view: ArrayBufferView): ArrayBufferView {
  const { buffer, byteLength, byteOffset } = getViewSliceInfo(view);
  const sliced = buffer.slice(byteOffset, byteOffset + byteLength);
  const NodeBuffer = (
    globalThis as {
      Buffer?: {
        from: (buf: ArrayBufferLike) => ArrayBufferView;
        isBuffer: (v: unknown) => boolean;
      };
    }
  ).Buffer;
  if (NodeBuffer && NodeBuffer.isBuffer(view)) {
    return NodeBuffer.from(sliced);
  }
  const name = objectTag(view).slice('[object '.length, -1);
  const Ctor = Object.hasOwn(VIEW_CTORS, name) ? VIEW_CTORS[name] : Uint8Array;
  return new Ctor(sliced);
}

function cloneInternal<T>(
  value: T,
  seen: WeakMap<object, unknown>,
  state?: 'draft' | 'snapshot'
): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return seen.get(obj) as T;

  if (value instanceof Date) return new Date(value) as unknown as T;
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags) as unknown as T;
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0) as unknown as T;
  }
  if (ArrayBuffer.isView(value)) {
    return cloneArrayBufferView(value) as unknown as T;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(obj, out);
    for (const item of value) out.add(cloneInternal(item, seen, state));
    return out as unknown as T;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(obj, out);
    for (const [k, v] of value) {
      out.set(cloneInternal(k, seen, state), cloneInternal(v, seen, state));
    }
    return out as unknown as T;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    seen.set(obj, out);
    for (let i = 0; i < value.length; i += 1) {
      out[i] = cloneInternal(value[i], seen, state);
    }
    if (state === 'snapshot') Object.freeze(out);
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const isNullProto = Object.getPrototypeOf(src) === null;
  if (
    state &&
    !isNullProto &&
    Object.getPrototypeOf(src) !== Object.prototype
  ) {
    return value;
  }
  const dst: Record<string, unknown> = isNullProto
    ? (Object.create(null) as Record<string, unknown>)
    : {};
  seen.set(obj, dst);
  for (const key of Object.keys(src)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    if (!state && !isNullProto && !isSafeObjectKey(key)) continue;
    dst[key] = cloneInternal(src[key], seen, state);
  }
  return (state === 'snapshot' ? Object.freeze(dst) : dst) as T;
}

// Hermes-safe deep value clone preserving Date, RegExp, Set, Map, ArrayBuffer, typed arrays, null-proto, and cycles.
/** Deeply clones document values and built-in collections without mutating inputs. */
export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  return cloneInternal(value, new WeakMap<object, unknown>());
}

// Record IDs are opaque data, including names inherited from Object.prototype.
// Keep property filtering for collection names and for fields inside each record.
type Records = NonNullable<DocumentValue['records']>;
export function cloneRecordSet(rows: Records[string]): Records[string] {
  return (
    rows &&
    Object.fromEntries(
      Object.entries(rows).map(([id, row]) => [id, cloneValue(row)])
    )
  );
}

export function cloneRecords(records: Records) {
  const copy = createNullProtoRecord<(typeof records)[string]>();
  for (const [name, rows] of Object.entries(records)) {
    if (!isSafeObjectKey(name)) continue;
    copy[name] = cloneRecordSet(rows);
  }
  return copy;
}

export function cloneDocument(doc: DocumentValue): DocumentValue {
  if (!doc.records) return cloneValue(doc);
  const { records, ...body } = doc;
  return { ...cloneValue(body), records: cloneRecords(records) };
}

/** Preserve opaque plugin handles while copying mutable state containers. */
export function cloneStateValue<T>(value: T, mode: 'draft' | 'snapshot'): T {
  return cloneInternal(value, new WeakMap(), mode);
}

function sameBytes(a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.byteLength !== b.byteLength) return false;
  if (objectTag(a) !== objectTag(b)) {
    return false;
  }
  const ua = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const ub = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < ua.length; i += 1) {
    if (ua[i] !== ub[i]) return false;
  }
  return true;
}

function sameUnordered<T>(
  left: Iterable<T>,
  right: T[],
  equal: (item: T, other: T) => boolean
): boolean {
  const matched = new Array<boolean>(right.length).fill(false);
  for (const item of left) {
    let i = 0;
    while (i < right.length && (matched[i] || !equal(item, right[i]))) i += 1;
    if (i === right.length) return false;
    matched[i] = true;
  }
  return true;
}

function sameInternal(
  a: unknown,
  b: unknown,
  seen: WeakMap<object, Set<object>>
): boolean {
  if (Object.is(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return false;
  }
  const aObj = a;
  const bObj = b;
  let pairSet = seen.get(aObj);
  if (pairSet?.has(bObj)) return true;
  if (!pairSet) {
    pairSet = new Set<object>();
    seen.set(aObj, pairSet);
  }
  pairSet.add(bObj);

  const aDate = a instanceof Date;
  const bDate = b instanceof Date;
  if (aDate || bDate) {
    return aDate && bDate && Object.is(a.getTime(), b.getTime());
  }
  const aReg = a instanceof RegExp;
  const bReg = b instanceof RegExp;
  if (aReg || bReg) {
    return aReg && bReg && a.source === b.source && a.flags === b.flags;
  }
  const aBuf = a instanceof ArrayBuffer;
  const bBuf = b instanceof ArrayBuffer;
  if (aBuf || bBuf) {
    if (!aBuf || !bBuf || a.byteLength !== b.byteLength) return false;
    return sameBytes(new Uint8Array(a), new Uint8Array(b));
  }
  const aView = ArrayBuffer.isView(a);
  const bView = ArrayBuffer.isView(b);
  if (aView || bView) {
    return aView && bView && sameBytes(a, b);
  }
  const aSet = a instanceof Set;
  const bSet = b instanceof Set;
  if (aSet || bSet) {
    if (!aSet || !bSet || a.size !== b.size) return false;
    return sameUnordered(a, [...b], (item, other) =>
      sameInternal(item, other, seen)
    );
  }
  const aMap = a instanceof Map;
  const bMap = b instanceof Map;
  if (aMap || bMap) {
    if (!aMap || !bMap || a.size !== b.size) return false;
    return sameUnordered(
      a,
      [...b.entries()],
      ([k, v], other) =>
        sameInternal(k, other[0], seen) && sameInternal(v, other[1], seen)
    );
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!sameInternal(a[i], b[i], seen)) return false;
    }
    return true;
  }
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(bRec, k) || !sameInternal(aRec[k], bRec[k], seen)) {
      return false;
    }
  }
  return true;
}

/** Performs deep structural value equality across document nodes and collections. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  return sameInternal(a, b, new WeakMap<object, Set<object>>());
}

/** Returns true when two node paths have identical indices. */
export function pathEquals(a: Path, b: Path): boolean {
  return a.length === b.length && pathStartsWith(a, b);
}

/** Compares two node paths lexicographically (-1, 0, or 1). */
export function pathCompare(a: Path, b: Path): -1 | 0 | 1 {
  const min = Math.min(a.length, b.length);
  for (let i = 0; i < min; i += 1) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  if (a.length < b.length) return -1;
  if (a.length > b.length) return 1;
  return 0;
}

/** Returns true when the first path is a strict ancestor of the second. */
export function pathIsAncestor(ancestor: Path, descendant: Path): boolean {
  return (
    ancestor.length < descendant.length && pathStartsWith(descendant, ancestor)
  );
}

/** Returns true when a path begins with the given prefix. */
export function pathStartsWith(path: Path, prefix: Path): boolean {
  if (prefix.length > path.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
}

/** Returns the Descendant node at a path within a node list, or null if absent. */
export function getNodeAt(
  children: readonly Descendant[],
  path: Path
): Descendant | null {
  let current: Descendant | undefined;
  let nodes = children;
  for (let i = 0; i < path.length; i += 1) {
    const index = path[i];
    if (!Number.isInteger(index) || index < 0 || index >= nodes.length) {
      return null;
    }
    current = nodes[index];
    if (i + 1 < path.length) {
      if (!isElementNode(current)) return null;
      nodes = current.children;
    }
  }
  return current ?? null;
}

/** Returns the ElementNode at a path, or null when missing or not an element. */
export function getElementAt(
  children: readonly Descendant[],
  path: Path
): ElementNode | null {
  const node = getNodeAt(children, path);
  return node && isElementNode(node) ? node : null;
}

/** Returns the TextNode at a path, or null when missing or not a text leaf. */
export function getTextAt(
  children: readonly Descendant[],
  path: Path
): TextNode | null {
  const node = getNodeAt(children, path);
  return node && isTextNode(node) ? node : null;
}

/** Validates a JSON-like value graph has only safe keys and bounded nesting depth. */
export function assertSafeValueGraph(
  value: unknown,
  maxDepth = 32,
  label = 'value'
): void {
  const walk = (cur: unknown, depth: number): void => {
    if (depth > maxDepth) {
      throw new Error(`Invalid ${label}: nesting depth exceeds ${maxDepth}`);
    }
    if (cur === null || typeof cur !== 'object') return;
    if (Array.isArray(cur)) {
      for (const item of cur) walk(item, depth + 1);
      return;
    }
    const proto = Object.getPrototypeOf(cur) as unknown;
    if (proto !== Object.prototype && proto !== null) {
      throw new Error(`Invalid ${label}: non-plain object value is forbidden`);
    }
    for (const key of Object.keys(cur)) {
      if (!isSafeObjectKey(key)) {
        throw new Error(`Forbidden unsafe key "${key}" in ${label}`);
      }
      walk((cur as Record<string, unknown>)[key], depth + 1);
    }
  };
  walk(value, 0);
}

const projectedNodeOrigins = new WeakMap<object, object>();

/** Records that a projected node clone originated from `rawNode` so NodeKeys stay stable. */
export function recordProjectedNodeOrigin(
  projectedNode: object,
  rawNode: object
): void {
  if (projectedNode === rawNode) return;
  const rootOrigin = projectedNodeOrigins.get(rawNode) ?? rawNode;
  projectedNodeOrigins.set(projectedNode, rootOrigin);
}

/** Returns the original raw node recorded for a projected node clone, if any. */
export function getProjectedNodeOrigin(
  projectedNode: object
): object | undefined {
  return projectedNodeOrigins.get(projectedNode);
}

const projectedCoalescedLeaves = new WeakMap<TextNode, readonly TextNode[]>();

/** Records the ordered raw TextNode sources coalesced into a projected TextNode. */
export function recordProjectedCoalescedLeaves(
  projected: TextNode,
  sources: readonly TextNode[]
): void {
  if (sources.length === 0) return;
  projectedCoalescedLeaves.set(projected, sources);
}

/** Returns the ordered raw TextNode sources coalesced into a projected TextNode, if any. */
export function getProjectedCoalescedLeaves(
  projected: TextNode
): readonly TextNode[] | undefined {
  return projectedCoalescedLeaves.get(projected);
}

const INLINE_TEXT_ELEMENT_TYPES = new Set([
  'a',
  'abbr',
  'badge',
  'cite',
  'code',
  'comment',
  'comment_anchor',
  'date',
  'em',
  'footnote',
  'inline_equation',
  'kbd',
  'link',
  'mark',
  'mention',
  'span',
  'strong',
  'sub',
  'sup',
  'tag',
]);

function getPlainTextInternal(
  nodes: readonly Descendant[],
  seen: WeakSet<object>
): string {
  const hasInlineSibling = nodes.some(isTextNode);
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (isTextNode(n)) {
      out += n.text;
    } else if (isElementNode(n)) {
      if (seen.has(n)) continue;
      seen.add(n);
      const isInlineEl =
        hasInlineSibling || INLINE_TEXT_ELEMENT_TYPES.has(n.type);
      if (!isInlineEl && i > 0 && out.length > 0 && !out.endsWith('\n')) {
        out += '\n';
      }
      out += getPlainTextInternal(n.children, seen);
      seen.delete(n);
    }
  }
  return out;
}

/** Extracts newline-delimited plain text from a list of descendant nodes. */
export function getPlainText(nodes: readonly Descendant[]): string {
  return getPlainTextInternal(nodes, new WeakSet<object>());
}

/** Returns true when two text leaves have identical non-undefined mark entries. */
export function hasSameLeafMarks(a: Descendant, b: Descendant): boolean {
  if (!isTextNode(a) || !isTextNode(b)) return false;
  let aCount = 0;
  for (const k of Object.keys(a)) {
    if (k === 'text' || a[k] === undefined) continue;
    aCount += 1;
    if (!Object.hasOwn(b, k) || !Object.is(a[k], b[k])) return false;
  }
  for (const k of Object.keys(b)) {
    if (k !== 'text' && b[k] !== undefined) aCount -= 1;
  }
  return aCount === 0;
}
