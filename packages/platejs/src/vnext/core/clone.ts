import type { Descendant, ElementNode, Path, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

// Hermes-safe deep value clone (avoids raw structuredClone).
export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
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
    dst[key] = cloneValue(src[key]);
  }
  return dst as T;
}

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

export function pathEquals(a: Path, b: Path): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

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

export function pathIsAncestor(ancestor: Path, descendant: Path): boolean {
  if (ancestor.length >= descendant.length) return false;
  for (let i = 0; i < ancestor.length; i += 1) {
    if (ancestor[i] !== descendant[i]) return false;
  }
  return true;
}

export function pathStartsWith(path: Path, prefix: Path): boolean {
  if (prefix.length > path.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (path[i] !== prefix[i]) return false;
  }
  return true;
}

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

export function getElementAt(
  children: readonly Descendant[],
  path: Path
): ElementNode | null {
  const node = getNodeAt(children, path);
  return node && isElementNode(node) ? node : null;
}

export function getTextAt(
  children: readonly Descendant[],
  path: Path
): TextNode | null {
  const node = getNodeAt(children, path);
  return node && isTextNode(node) ? node : null;
}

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
