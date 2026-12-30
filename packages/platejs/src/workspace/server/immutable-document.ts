import type { DocumentJSON } from '../../core';
import { cloneValue } from '../value-utils.internal';

const deeplyFrozen = new WeakSet<object>();

export function deepFreezeDocValue<T>(
  value: T,
  seen = new WeakSet<object>()
): T {
  if (value === null || typeof value !== 'object') return value;
  if (deeplyFrozen.has(value) || seen.has(value)) return value;
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    value instanceof Map ||
    value instanceof Set
  ) {
    return value;
  }
  seen.add(value);
  let allImmutable = true;
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeDocValue(item, seen);
      if (
        item !== null &&
        typeof item === 'object' &&
        !deeplyFrozen.has(item)
      ) {
        allImmutable = false;
      }
    }
    if (!Object.isFrozen(value)) Object.freeze(value);
    if (allImmutable) deeplyFrozen.add(value);
    return value;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  if (proto === Object.prototype || proto === null) {
    const rec = value as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      const child = rec[key];
      deepFreezeDocValue(child, seen);
      if (
        child !== null &&
        typeof child === 'object' &&
        !deeplyFrozen.has(child)
      ) {
        allImmutable = false;
      }
    }
    if (!Object.isFrozen(value)) Object.freeze(value);
    if (allImmutable) deeplyFrozen.add(value);
    return value;
  }
  return value;
}

export function shareImmutableDocRef(
  doc: DocumentJSON | undefined
): DocumentJSON | undefined {
  if (!doc) return undefined;
  return deeplyFrozen.has(doc) ? doc : deepFreezeDocValue(cloneValue(doc));
}
