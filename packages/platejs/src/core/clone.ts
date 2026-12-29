import { failErr, getOrInit, isObj } from './plugin-utils';
import { words } from './render-values';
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
  words(
    '__defineGetter__ __defineSetter__ __lookupGetter__ __lookupSetter__ __proto__ constructor hasOwnProperty isPrototypeOf propertyIsEnumerable prototype toLocaleString toString valueOf'
  );

/** Returns true when a key is safe to assign on a plain object. */
export const isSafeObjectKey = (k: string) => !UNSAFE_OBJECT_KEYS.has(k);
/** Throws when a dynamic object key is a prototype pollution vector. */
export function assertSafeObjectKey(k: string, label = 'key'): void {
  if (UNSAFE_OBJECT_KEYS.has(k)) failErr(`Unsafe ${label} "${k}" is forbidden`);
}
/** Creates a null-prototype dictionary immune to Object.prototype lookups. */
export const createNullProtoRecord = <T>(): Record<string, T> =>
  Object.create(null);
export const getOwn = <T>(
  rec: Readonly<Record<string, T>> | undefined,
  k: string
): T | undefined => (rec && hasOwn(rec, k) ? rec[k] : undefined);

const LONE_SURROGATE = /\p{Surrogate}/gu;
/** Puts U+FFFD in place of each half of a surrogate pair, as UTF-8 does. */
export const toWellFormed = (text: string): string =>
  text.replace(LONE_SURROGATE, '\uFFFD');

const tagOf = (v: object) => Object.prototype.toString.call(v);

function cloneView(v: ArrayBufferView): ArrayBufferView {
  const name = tagOf(v).slice(8, -1);
  const p =
    name === 'DataView'
      ? DataView.prototype
      : (protoOf(Uint8Array.prototype) as object);
  const r = <K extends keyof ArrayBufferView>(k: K): ArrayBufferView[K] =>
    Object.getOwnPropertyDescriptor(p, k)?.get?.call(v) ?? v[k];
  const off = r('byteOffset');
  const buf = r('buffer').slice(off, off + r('byteLength'));
  const B = (globalThis as any).Buffer;
  if (B?.isBuffer(v)) return B.from(buf);
  if (name === 'DataView') return new DataView(buf);
  const C = (protoOf(v) as { constructor?: unknown } | null)?.constructor;
  return new (
    typeof C === 'function' && C.name === name
      ? (C as new (b: ArrayBufferLike) => ArrayBufferView)
      : Uint8Array
  )(buf);
}

function cloneRec<T>(
  v: T,
  seen: WeakMap<object, unknown>,
  st?: 'draft' | 'snapshot'
): T {
  if (v === null || typeof v !== 'object') return v;
  const o = v as object;
  if (seen.has(o)) return seen.get(o) as T;
  if (v instanceof Date) return new Date(v) as unknown as T;
  if (v instanceof RegExp) return new RegExp(v.source, v.flags) as unknown as T;
  if (v instanceof ArrayBuffer) return v.slice(0) as unknown as T;
  if (ArrayBuffer.isView(v)) return cloneView(v) as unknown as T;
  if (v instanceof Set) {
    const out = new Set<unknown>();
    seen.set(o, out);
    for (const x of v) out.add(cloneRec(x, seen, st));
    return out as unknown as T;
  }
  if (v instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(o, out);
    for (const [k, x] of v) {
      out.set(cloneRec(k, seen, st), cloneRec(x, seen, st));
    }
    return out as unknown as T;
  }
  if (Array.isArray(v)) {
    const out = new Array<unknown>(v.length);
    seen.set(o, out);
    for (let i = 0; i < v.length; i += 1) out[i] = cloneRec(v[i], seen, st);
    return (st === 'snapshot' ? freeze(out) : out) as unknown as T;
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

/** Deeply clones document values and built-in collections without mutating inputs. */
export const cloneValue = <T>(v: T): T =>
  v === null || typeof v !== 'object' ? v : cloneRec(v, new WeakMap());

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

function sameBytes(a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.byteLength !== b.byteLength || tagOf(a) !== tagOf(b)) return false;
  const ua = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const ub = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  return ua.every((v, i) => v === ub[i]);
}

function sameBag<T>(
  l: Iterable<T>,
  r: T[],
  eq: (a: T, b: T) => boolean
): boolean {
  const m = new Array<boolean>(r.length).fill(false);
  for (const x of l) {
    let i = 0;
    while (i < r.length && (m[i] || !eq(x, r[i]))) i += 1;
    if (i === r.length) return false;
    m[i] = true;
  }
  return true;
}

function sameRec(
  a: unknown,
  b: unknown,
  seen: WeakMap<object, Set<object>>
): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ps = getOrInit(seen, a, () => new Set());
  if (ps.has(b)) return true;
  ps.add(b);
  if (tagOf(a) !== tagOf(b)) return false;
  if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
  if (a instanceof RegExp) {
    return a.source === (b as RegExp).source && a.flags === (b as RegExp).flags;
  }
  if (a instanceof ArrayBuffer) {
    return sameBytes(new Uint8Array(a), new Uint8Array(b as ArrayBuffer));
  }
  if (ArrayBuffer.isView(a)) return sameBytes(a, b as ArrayBufferView);
  if (a instanceof Set) {
    const sb = b as Set<unknown>;
    return (
      a.size === sb.size && sameBag(a, [...sb], (x, y) => sameRec(x, y, seen))
    );
  }
  if (a instanceof Map) {
    const mb = b as Map<unknown, unknown>;
    return (
      a.size === mb.size &&
      sameBag(
        a,
        [...mb.entries()],
        ([k, v], o) => sameRec(k, o[0], seen) && sameRec(v, o[1], seen)
      )
    );
  }
  if (Array.isArray(a)) {
    const ab = b as unknown[];
    return a.length === ab.length && a.every((x, i) => sameRec(x, ab[i], seen));
  }
  const ar = a as Record<string, unknown>;
  const br = b as Record<string, unknown>;
  const ak = objKeys(ar);
  return (
    ak.length === objKeys(br).length &&
    ak.every((k) => hasOwn(br, k) && sameRec(ar[k], br[k], seen))
  );
}

/** Performs deep structural value equality across document nodes and collections. */
export const sameValue = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || sameRec(a, b, new WeakMap());

/** Returns true when a path begins with the given prefix. */
export const pathStartsWith = (p: Path, pre: Path): boolean =>
  pre.length <= p.length && pre.every((v, i) => p[i] === v);
/** Returns true when two node paths have identical indices. */
export const pathEquals = (a: Path, b: Path): boolean =>
  a.length === b.length && pathStartsWith(a, b);
const cmp = (a: number, b: number): -1 | 0 | 1 => (a < b ? -1 : a > b ? 1 : 0);
/** Compares two node paths lexicographically (-1, 0, or 1). */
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
/** Returns true when the first path is a strict ancestor of the second. */
export const pathIsAncestor = (anc: Path, desc: Path): boolean =>
  anc.length < desc.length && pathStartsWith(desc, anc);

/** Returns the Descendant node at a path within a node list, or null if absent. */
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
/** Returns the ElementNode at a path, or null when missing or not an element. */
export const getElementAt = (
  c: readonly Descendant[],
  p: Path
): ElementNode | null => {
  const n = getNodeAt(c, p);
  return n && isElementNode(n) ? n : null;
};
/** Returns the TextNode at a path, or null when missing or not a text leaf. */
export const getTextAt = (
  c: readonly Descendant[],
  p: Path
): TextNode | null => {
  const n = getNodeAt(c, p);
  return n && isTextNode(n) ? n : null;
};

/** Validates a JSON-like value graph has only safe keys and bounded nesting depth. */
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
  for (const k of objKeys(b)) if (k !== 'text' && b[k] !== undefined) n -= 1;
  return n === 0;
}

type RootRefVisitor = (
  root: string,
  owner: ElementNode,
  slot: string,
  ownerRoot: string | undefined,
  path: Path
) => boolean | undefined;

function visitRootRefs(
  nodes: readonly Descendant[],
  visit: RootRefVisitor,
  owner?: string,
  incContent = false,
  pre: Path = []
): boolean {
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!isElementNode(n)) continue;
    const p = [...pre, i];
    for (const refs of incContent
      ? [n.childRoots, n.contentRoots]
      : [n.childRoots]) {
      if (!refs || typeof refs !== 'object') continue;
      for (const [sl, ref] of objEntries(refs)) {
        if (typeof ref === 'string' && visit(ref, n, sl, owner, p)) return true;
      }
    }
    if (
      n.children.length &&
      visitRootRefs(n.children, visit, owner, incContent, p)
    ) {
      return true;
    }
  }
  return false;
}

export const visitAllRootRefs = (
  nodes: readonly Descendant[],
  roots: Readonly<Record<string, unknown>> | undefined,
  visit: RootRefVisitor,
  incContent = false
): boolean =>
  visitRootRefs(nodes, visit, undefined, incContent) ||
  Boolean(
    roots &&
    objEntries(roots).some(
      ([nm, l]) => Array.isArray(l) && visitRootRefs(l, visit, nm, incContent)
    )
  );
