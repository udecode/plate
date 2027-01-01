import { childrenJson } from '../kernel/model/json';
import { valueOf } from './read';
import { type Reader, hostOf, stateOf } from './reader';

/**
 * Writes what `valueOf` returns as JSON, or only its `children`. The text is the same as from `JSON.stringify`. After an
 * edit only the blocks around that edit are written again, unless a plugin changes what is exported.
 */
export function serializeJson(
  reader: Reader,
  part: 'document' | 'children' = 'document'
): string {
  const { doc } = stateOf(reader);
  const host = hostOf(reader);
  const value = valueOf(reader);
  const isPart = part === 'children';
  let last = host.serialized;
  if (last?.value !== value) {
    const children = value === doc.toJSON() ? childrenJson(doc) : undefined;
    if (children === undefined) {
      return JSON.stringify(isPart ? value.children : value);
    }
    last = { children, value };
    host.serialized = last;
  }
  if (isPart) return last.children;
  if (last.document === undefined) {
    const { children: _, ...others } = value;
    const rest = JSON.stringify(others).slice(1, -1);
    last.document = `{"children":${last.children}${rest && `,${rest}`}}`;
  }
  return last.document;
}
