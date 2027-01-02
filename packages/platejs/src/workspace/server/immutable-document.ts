import type { DocumentJSON } from '../../core';
import { cloneValue, isPlainRecord } from '../value-utils.internal';

const immutable = new WeakSet<object>();

/** Freezes JSON in place and tells whether nothing in it can change. A `Date` or a `Map` still can. */
function freezeDeep(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (immutable.has(value)) return true;
  if (!Array.isArray(value) && !isPlainRecord(value)) return false;
  let isImmutable = true;
  for (const child of Object.values(value)) {
    if (!freezeDeep(child)) isImmutable = false;
  }
  Object.freeze(value);
  if (isImmutable) immutable.add(value);
  return isImmutable;
}

/** A document that nobody can change. It copies the document unless it made that one itself. */
export function shareImmutableDoc(
  doc: DocumentJSON | undefined
): DocumentJSON | undefined {
  if (!doc) return undefined;
  if (immutable.has(doc)) return doc;
  const copy = cloneValue(doc);
  freezeDeep(copy);
  return copy;
}
