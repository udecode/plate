import type { Descendant, ElementNode, Path, TextNode } from './types';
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

function getViewSliceInfo(view: ArrayBufferView): {
  readonly buffer: ArrayBufferLike;
  readonly byteLength: number;
  readonly byteOffset: number;
} {
  const proto =
    Object.prototype.toString.call(view) === '[object DataView]'
      ? DataView.prototype
      : TYPED_ARRAY_PROTO;
  return {
    buffer: readDescriptorGetter<ArrayBufferLike>(
      proto,
      'buffer',
      view,
      view.buffer
    ),
    byteLength: readDescriptorGetter<number>(
      proto,
      'byteLength',
      view,
      view.byteLength
    ),
    byteOffset: readDescriptorGetter<number>(
      proto,
      'byteOffset',
      view,
      view.byteOffset
    ),
  };
}

const VIEW_CTORS: Record<
  string,
  new (buf: ArrayBufferLike) => ArrayBufferView
> = {
  '[object BigInt64Array]': BigInt64Array,
  '[object BigUint64Array]': BigUint64Array,
  '[object DataView]': DataView,
  '[object Float32Array]': Float32Array,
  '[object Float64Array]': Float64Array,
  '[object Int16Array]': Int16Array,
  '[object Int32Array]': Int32Array,
  '[object Int8Array]': Int8Array,
  '[object Uint16Array]': Uint16Array,
  '[object Uint32Array]': Uint32Array,
  '[object Uint8Array]': Uint8Array,
  '[object Uint8ClampedArray]': Uint8ClampedArray,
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
  const Ctor = VIEW_CTORS[Object.prototype.toString.call(view)] ?? Uint8Array;
  return new Ctor(sliced);
}

function cloneInternal<T>(value: T, seen: WeakMap<object, unknown>): T {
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
    for (const item of value) out.add(cloneInternal(item, seen));
    return out as unknown as T;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(obj, out);
    for (const [k, v] of value) {
      out.set(cloneInternal(k, seen), cloneInternal(v, seen));
    }
    return out as unknown as T;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    seen.set(obj, out);
    for (let i = 0; i < value.length; i += 1) {
      out[i] = cloneInternal(value[i], seen);
    }
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const isNullProto = Object.getPrototypeOf(src) === null;
  const dst: Record<string, unknown> = isNullProto
    ? (Object.create(null) as Record<string, unknown>)
    : {};
  seen.set(obj, dst);
  for (const key of Object.keys(src)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    if (!isNullProto && !isSafeObjectKey(key)) continue;
    dst[key] = cloneInternal(src[key], seen);
  }
  return dst as T;
}

// Hermes-safe deep value clone preserving Date, RegExp, Set, Map, ArrayBuffer, typed arrays, null-proto, and cycles.
/** Deeply clones document values and built-in collections without mutating inputs. */
export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  return cloneInternal(value, new WeakMap<object, unknown>());
}

function sameBytes(a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.byteLength !== b.byteLength) return false;
  if (Object.prototype.toString.call(a) !== Object.prototype.toString.call(b)) {
    return false;
  }
  const ua = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const ub = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < ua.length; i += 1) {
    if (ua[i] !== ub[i]) return false;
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
    const bItems = [...b];
    const matched = new Array<boolean>(bItems.length).fill(false);
    for (const item of a) {
      let found = false;
      for (let i = 0; i < bItems.length; i += 1) {
        if (!matched[i] && sameInternal(item, bItems[i], seen)) {
          matched[i] = true;
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  }
  const aMap = a instanceof Map;
  const bMap = b instanceof Map;
  if (aMap || bMap) {
    if (!aMap || !bMap || a.size !== b.size) return false;
    const bEntries = [...b.entries()];
    const matched = new Array<boolean>(bEntries.length).fill(false);
    for (const [k, v] of a) {
      let found = false;
      for (let i = 0; i < bEntries.length; i += 1) {
        if (
          !matched[i] &&
          sameInternal(k, bEntries[i][0], seen) &&
          sameInternal(v, bEntries[i][1], seen)
        ) {
          matched[i] = true;
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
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
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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
  if (ancestor.length >= descendant.length) return false;
  for (let i = 0; i < ancestor.length; i += 1) {
    if (ancestor[i] !== descendant[i]) return false;
  }
  return true;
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
  if (path.length === 0) return null;
  const idx0 = path[0];
  if (!Number.isInteger(idx0) || idx0 < 0 || idx0 >= children.length) {
    return null;
  }
  let cur: Descendant | undefined = children[idx0];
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
