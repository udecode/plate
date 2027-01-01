import {
  type DocumentJSON,
  isElementNode,
  isTextNode,
  type NodeJSON,
} from '../core';

export interface WorkspaceLensLike {
  readonly definition?: object;
  readonly isIdentity?: boolean;
  readonly project?: (
    nodes: readonly NodeJSON[]
  ) => readonly NodeJSON[] | DocumentJSON;
  readonly projectValue: (doc: DocumentJSON) => DocumentJSON;
  readonly readOnly?: boolean;
  readonly scopeTags?: readonly string[];
}

export function isSafeObjectKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneTypedArray(view: ArrayBufferView): ArrayBufferView {
  const copy = view.buffer.slice(
    view.byteOffset,
    view.byteOffset + view.byteLength
  );
  if (view instanceof DataView) return new DataView(copy);
  const Ctor = view.constructor as new (
    buffer: ArrayBufferLike,
    byteOffset: number,
    length: number
  ) => ArrayBufferView;
  const bpe =
    (view as { readonly BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
  return new Ctor(copy, 0, view.byteLength / bpe);
}

export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value) as T;
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags) as T;
  }
  if (value instanceof ArrayBuffer) return value.slice(0) as T;
  if (ArrayBuffer.isView(value)) return cloneTypedArray(value) as T;
  if (value instanceof Set) {
    return new Set([...value].map((item) => cloneValue(item))) as T;
  }
  if (value instanceof Map) {
    return new Map(
      [...value].map(([k, v]) => [cloneValue(k), cloneValue(v)] as const)
    ) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneValue(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  const rec = value as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (isSafeObjectKey(key)) out[key] = cloneValue(rec[key]);
  }
  return out as T;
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
  if (a instanceof Date && b instanceof Date) {
    return Object.is(a.getTime(), b.getTime());
  }
  if (a instanceof RegExp && b instanceof RegExp) {
    return a.source === b.source && a.flags === b.flags;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameValue(item, b[i]))
    );
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  return (
    keysA.length === Object.keys(recB).length &&
    keysA.every(
      (key) => Object.hasOwn(recB, key) && sameValue(recA[key], recB[key])
    )
  );
}

export function assertSafeValueGraph(
  value: unknown,
  maxDepth = 64,
  label = 'value'
): void {
  const active = new WeakSet<object>();
  const walk = (cur: unknown, depth: number): void => {
    if (cur === null || cur === undefined || typeof cur !== 'object') return;
    if (depth > maxDepth) {
      throw new RangeError(`${label} exceeds maximum depth of ${maxDepth}`);
    }
    if (active.has(cur)) {
      throw new TypeError(`${label} contains a circular reference`);
    }
    if (
      cur instanceof Date ||
      cur instanceof RegExp ||
      cur instanceof ArrayBuffer ||
      ArrayBuffer.isView(cur)
    ) {
      return;
    }
    active.add(cur);
    try {
      if (Array.isArray(cur) || cur instanceof Set) {
        for (const item of cur) walk(item, depth + 1);
      } else if (cur instanceof Map) {
        for (const [k, v] of cur) {
          walk(k, depth + 1);
          walk(v, depth + 1);
        }
      } else {
        for (const key of Object.keys(cur)) {
          if (!isSafeObjectKey(key)) {
            throw new TypeError(`${label} contains unsafe key "${key}"`);
          }
          walk((cur as Record<string, unknown>)[key], depth + 1);
        }
      }
    } finally {
      active.delete(cur);
    }
  };
  walk(value, 0);
}

function nodeText(node: NodeJSON): string {
  if (isTextNode(node)) return node.text;
  return isElementNode(node) ? node.children.map(nodeText).join('') : '';
}

export function getPlainText(nodes: readonly NodeJSON[]): string {
  return nodes.map(nodeText).join('\n');
}
