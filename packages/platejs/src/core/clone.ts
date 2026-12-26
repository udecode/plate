import { failErr, getOrInit, isObj } from './plugin-utils';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';

export {
  getPlainText,
  getProjectedCoalescedLeaves,
  getProjectedLeafSources,
  getProjectedMaskLayers,
  getProjectedMaskSegments,
  getProjectedNodeOrigin,
  type ProjectedMaskSegment,
  recordProjectedCoalescedLeaves,
  recordProjectedMaskSegments,
  recordProjectedNodeOrigin,
  walkProjectedOriginChain,
} from './clone-extra';

const {
  entries: objEntries,
  freeze,
  fromEntries,
  getPrototypeOf: protoOf,
  hasOwn,
  keys: objKeys,
} = Object;

/** Property names blocked during cloning to prevent prototype pollution. */
export const UNSAFE_OBJECT_KEYS: ReadonlySet<string> =
  /*#__PURE__*/
  new Set(
    '__defineGetter__ __defineSetter__ __lookupGetter__ __lookupSetter__ __proto__ constructor hasOwnProperty isPrototypeOf propertyIsEnumerable prototype toLocaleString toString valueOf'.split(
      ' '
    )
  );

/** Returns true when `k` is not a prototype-polluting object property name. */
export const isSafeObjectKey = (k: string) => !UNSAFE_OBJECT_KEYS.has(k);
/** Throws when `k` is a prototype-polluting property name. */
export function assertSafeObjectKey(k: string, label = 'key'): void {
  if (UNSAFE_OBJECT_KEYS.has(k)) failErr(`Unsafe ${label} "${k}" is forbidden`);
}
/** Creates an empty null-prototype record object. */
export const createNullProtoRecord = <T>(): Record<string, T> =>
  Object.create(null);
export const getOwn = <T>(
  rec: Readonly<Record<string, T>> | undefined,
  k: string
): T | undefined => (rec && hasOwn(rec, k) ? rec[k] : undefined);

const tagOf = (v: object) => Object.prototype.toString.call(v);

function cloneRec<T>(
  v: T,
  seen: WeakMap<object, unknown>,
  st?: 'draft' | 'snapshot'
): T {
  if (!isObj(v)) return v;
  const o = v as object;
  if (seen.has(o)) return seen.get(o) as T;
  if (v instanceof Date) return new Date(v) as any;
  if (v instanceof RegExp) return new RegExp(v.source, v.flags) as any;
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
    const B = (globalThis as any).Buffer;
    const view = v as ArrayBufferView;
    if (B?.isBuffer(v)) {
      return B.from(
        view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)
      );
    }
    if (v instanceof ArrayBuffer) return v.slice(0) as unknown as T;
    const buf = view.buffer.slice(
      view.byteOffset,
      view.byteOffset + view.byteLength
    );
    return new (view.constructor as new (b: ArrayBufferLike) => T)(buf);
  }
  if (v instanceof Set || v instanceof Map) {
    const out = v instanceof Set ? new Set() : new Map();
    seen.set(o, out);
    if (v instanceof Set) {
      for (const x of v) (out as Set<unknown>).add(cloneRec(x, seen, st));
    } else {
      for (const [k, x] of v) {
        (out as Map<unknown, unknown>).set(
          cloneRec(k, seen, st),
          cloneRec(x, seen, st)
        );
      }
    }
    return out as any;
  }
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    seen.set(o, out);
    for (let i = 0; i < v.length; i += 1) out[i] = cloneRec(v[i], seen, st);
    return (st === 'snapshot' ? freeze(out) : out) as any;
  }
  const src = v as Record<string, unknown>;
  const pr = protoOf(src);
  const np = pr === null;
  if (st && !np && pr !== Object.prototype) return v;
  const dst: Record<string, unknown> = np ? createNullProtoRecord() : {};
  seen.set(o, dst);
  for (const k of objKeys(src)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (!st && !np && !isSafeObjectKey(k)) continue;
    dst[k] = cloneRec(src[k], seen, st);
  }
  return (st === 'snapshot' ? freeze(dst) : dst) as T;
}

/** Deeply clones a plain JSON or typed document value without sharing mutable references. */
export const cloneValue = <T>(v: T): T =>
  isObj(v) ? cloneRec(v, new WeakMap()) : v;

type Records = NonNullable<DocumentValue['records']>;
export const cloneRecordSet = (rows: Records[string]): Records[string] =>
  rows && fromEntries(objEntries(rows).map(([id, r]) => [id, cloneValue(r)]));
export function cloneRecords(records: Records) {
  const copy = createNullProtoRecord<Records[string]>();
  for (const [n, r] of objEntries(records)) {
    if (isSafeObjectKey(n)) copy[n] = cloneRecordSet(r);
  }
  return copy;
}
export function cloneDocument(doc: DocumentValue): DocumentValue {
  if (!doc.records) return cloneValue(doc);
  const { records, ...body } = doc;
  return { ...cloneValue(body), records: cloneRecords(records) };
}
export const cloneStateValue = <T>(v: T, mode: 'draft' | 'snapshot'): T =>
  cloneRec(v, new WeakMap(), mode);

function sameBag<T>(
  l: Iterable<T>,
  r: T[],
  eq: (a: T, b: T) => boolean
): boolean {
  const m = new Uint8Array(r.length);
  for (const x of l) {
    const i = r.findIndex((y, j) => !m[j] && eq(x, y));
    if (i === -1) return false;
    m[i] = 1;
  }
  return true;
}

function sameRec(
  a: unknown,
  b: unknown,
  seen: WeakMap<object, Set<object>>
): boolean {
  if (Object.is(a, b)) return true;
  if (!isObj(a) || !isObj(b)) return false;
  const ps = getOrInit(seen, a, () => new Set());
  if (ps.has(b)) return true;
  ps.add(b);
  if (tagOf(a) !== tagOf(b)) return false;
  if (a instanceof Date) {
    return Object.is(a.getTime(), (b as unknown as Date).getTime());
  }
  if (a instanceof RegExp) {
    return (
      a.source === (b as unknown as RegExp).source &&
      a.flags === (b as unknown as RegExp).flags
    );
  }
  if (a instanceof ArrayBuffer || ArrayBuffer.isView(a)) {
    const ua =
      a instanceof ArrayBuffer
        ? new Uint8Array(a)
        : new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const bv = b as unknown as ArrayBuffer | ArrayBufferView;
    const ub =
      bv instanceof ArrayBuffer
        ? new Uint8Array(bv)
        : new Uint8Array(bv.buffer, bv.byteOffset, bv.byteLength);
    return ua.length === ub.length && ua.every((v, i) => v === ub[i]);
  }
  if (a instanceof Set) {
    const sb = b as unknown as Set<unknown>;
    return (
      a.size === sb.size && sameBag(a, [...sb], (x, y) => sameRec(x, y, seen))
    );
  }
  if (a instanceof Map) {
    const mb = b as unknown as Map<unknown, unknown>;
    return (
      a.size === mb.size &&
      sameBag(
        a,
        [...mb],
        ([k, v], o) => sameRec(k, o[0], seen) && sameRec(v, o[1], seen)
      )
    );
  }
  if (Array.isArray(a)) {
    const ab = b as unknown as unknown[];
    return a.length === ab.length && a.every((x, i) => sameRec(x, ab[i], seen));
  }
  const ak = objKeys(a);
  return (
    ak.length === objKeys(b).length &&
    ak.every((k) => hasOwn(b, k) && sameRec((a as any)[k], (b as any)[k], seen))
  );
}

/** Returns true when `a` and `b` are structurally equal values. */
export const sameValue = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || sameRec(a, b, new WeakMap());

/** Returns true when `p` starts with the path prefix `pre`. */
export const pathStartsWith = (p: Path, pre: Path): boolean =>
  pre.length <= p.length && pre.every((v, i) => p[i] === v);
/** Returns true when paths `a` and `b` have identical segments. */
export const pathEquals = (a: Path, b: Path): boolean =>
  a.length === b.length && pathStartsWith(a, b);
const cmp = (a: number, b: number): -1 | 0 | 1 => (a < b ? -1 : a > b ? 1 : 0);
/** Compares two document paths in lexicographical document order. */
export function pathCompare(a: Path, b: Path): -1 | 0 | 1 {
  for (let i = 0, n = Math.min(a.length, b.length); i < n; i += 1) {
    if (a[i] !== b[i]) return cmp(a[i], b[i]);
  }
  return cmp(a.length, b.length);
}
export const comparePoints = (
  a: { readonly offset: number; readonly path: Path },
  b: { readonly offset: number; readonly path: Path }
): -1 | 0 | 1 => pathCompare(a.path, b.path) || cmp(a.offset, b.offset);
/** Returns true when `anc` is a strict ancestor of `desc`. */
export const pathIsAncestor = (anc: Path, desc: Path): boolean =>
  anc.length < desc.length && pathStartsWith(desc, anc);

/** Returns the node at `path` inside `children`, or `null` if out of bounds. */
export function getNodeAt(
  children: readonly Descendant[],
  path: Path
): Descendant | null {
  let cur: Descendant | undefined;
  let list = children;
  for (let i = 0; i < path.length; i += 1) {
    const idx = path[i];
    if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) return null;
    cur = list[idx];
    if (i + 1 < path.length) {
      if (!isElementNode(cur)) return null;
      list = cur.children;
    }
  }
  return cur ?? null;
}
/** Returns the element node at `path` inside `children`, or `null` when absent or text. */
export const getElementAt = (
  c: readonly Descendant[],
  p: Path
): ElementNode | null => {
  const n = getNodeAt(c, p);
  return n && isElementNode(n) ? n : null;
};
/** Returns the text node at `path` inside `children`, or `null` when absent or element. */
export const getTextAt = (
  c: readonly Descendant[],
  p: Path
): TextNode | null => {
  const n = getNodeAt(c, p);
  return n && isTextNode(n) ? n : null;
};

/** Throws when `value` exceeds `maxDepth`, contains non-plain objects, or uses unsafe keys. */
export function assertSafeValueGraph(
  value: unknown,
  maxDepth = 32,
  label = 'value'
): void {
  const walk = (cur: unknown, d: number): void => {
    if (d > maxDepth) {
      failErr(`Invalid ${label}: nesting depth exceeds ${maxDepth}`);
    }
    if (!isObj(cur)) return;
    if (Array.isArray(cur)) {
      for (const x of cur) walk(x, d + 1);
      return;
    }
    const p = protoOf(cur) as unknown;
    if (p !== Object.prototype && p !== null) {
      failErr(`Invalid ${label}: non-plain object value is forbidden`);
    }
    for (const k of objKeys(cur)) {
      if (!isSafeObjectKey(k)) {
        failErr(`Forbidden unsafe key "${k}" in ${label}`);
      }
      walk(cur[k], d + 1);
    }
  };
  walk(value, 0);
}

export function hasSameLeafMarks(a: Descendant, b: Descendant): boolean {
  if (!isTextNode(a) || !isTextNode(b)) return false;
  let n = 0;
  for (const k of objKeys(a)) {
    if (k === 'text' || a[k] === undefined) continue;
    n += 1;
    if (!hasOwn(b, k) || !Object.is(a[k], b[k])) return false;
  }
  for (const k of objKeys(b)) {
    if (k !== 'text' && b[k] !== undefined) n -= 1;
  }
  return n === 0;
}
