import type { Descendant, ElementNode, Path, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Returns true when a key is safe to assign on a plain object. */
export function isSafeObjectKey(key: string): boolean {
  return !FORBIDDEN_KEYS.has(key);
}

/** Throws when a dynamic object key is a prototype pollution vector. */
export function assertSafeObjectKey(key: string, label = 'key'): void {
  if (FORBIDDEN_KEYS.has(key)) {
    throw new Error(`Unsafe ${label} "${key}" is forbidden`);
  }
}

/** Creates a null-prototype dictionary immune to Object.prototype lookups. */
export function createNullProtoRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

// Hermes-safe deep value clone preserving Date, RegExp, Set, Map, and typed arrays while blocking prototype pollution.
/** Deeply clones document values and built-in collections without mutating inputs. */
export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value) as unknown as T;
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags) as unknown as T;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    for (const item of value) out.add(cloneValue(item));
    return out as unknown as T;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    for (const [k, v] of value) out.set(cloneValue(k), cloneValue(v));
    return out as unknown as T;
  }
  if (ArrayBuffer.isView(value)) {
    const Ctor = (value as { constructor: new (v: ArrayBufferView) => unknown })
      .constructor;
    return new Ctor(value) as T;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i += 1) {
      out[i] = cloneValue(value[i]);
    }
    return out as unknown as T;
  }
  const src = value as Record<string, unknown>;
  const dst: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    if (!isSafeObjectKey(key)) continue;
    dst[key] = cloneValue(src[key]);
  }
  return dst as T;
}

/** Performs deep structural value equality across document nodes and collections. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return false;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (a instanceof RegExp && b instanceof RegExp) {
    return a.source === b.source && a.flags === b.flags;
  }
  if (a instanceof Set && b instanceof Set) {
    if (a.size !== b.size) return false;
    for (const item of a) {
      if (!b.has(item)) return false;
    }
    return true;
  }
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (!b.has(k) || !sameValue(v, b.get(k))) return false;
    }
    return true;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(bRec, k) || !sameValue(aRec[k], bRec[k])) return false;
  }
  return true;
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
  let cur: Descendant | undefined = children[path[0]];
  for (let i = 1; i < path.length; i += 1) {
    if (!cur || !isElementNode(cur)) return null;
    cur = cur.children[path[i]];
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

/** Extracts newline-delimited plain text from a list of descendant nodes. */
export function getPlainText(nodes: readonly Descendant[]): string {
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (isTextNode(n)) {
      out += n.text;
    } else if (isElementNode(n)) {
      if (i > 0 && out.length > 0 && !out.endsWith('\n')) out += '\n';
      out += getPlainText(n.children);
    }
  }
  return out;
}
