import { assertEditorJsonValue } from '../value-codec';
import { cloneFrozen, isRecord, jsonEqual } from './json';

export type PropertyModification =
  | Readonly<{ key: string; type: 'add'; values: readonly unknown[] }>
  | Readonly<{ key: string; type: 'remove'; values: readonly unknown[] }>
  | Readonly<{ key: string; type: 'set'; value: unknown }>
  | Readonly<{ key: string; type: 'unset' }>;

export type PropertyModificationJson =
  | { key: string; type: 'add' | 'remove'; values: readonly unknown[] }
  | { key: string; type: 'set'; value: unknown }
  | { key: string; type: 'unset' };

export type PropertyDeltaJson = {
  operations: readonly PropertyModificationJson[];
  version: 1;
};

export const unsafeNodePropertyKeys = new Set([
  '__proto__',
  'children',
  'text',
]);

export const assertNodePropertyKey: (key: unknown) => asserts key is string = (
  key
) => {
  if (
    typeof key !== 'string' ||
    key.length === 0 ||
    unsafeNodePropertyKeys.has(key)
  ) {
    throw new Error(`Invalid node property key ${String(key)}.`);
  }
};

export const canonicalJsonKey = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonKey(item)).join(',')}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJsonKey(value[key])}`)
      .join(',')}}`;
  }

  return `${typeof value}:${JSON.stringify(value)}`;
};

export const normalizeSetValues = <T>(values: readonly T[]) => {
  assertEditorJsonValue(values, 'Set-valued node property');
  const unique: T[] = [];

  for (const value of values) {
    if (!unique.some((item) => jsonEqual(item, value))) {
      unique.push(cloneFrozen(value));
    }
  }

  return Object.freeze(
    unique.sort((left, right) => {
      const leftKey = canonicalJsonKey(left);
      const rightKey = canonicalJsonKey(right);

      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    })
  );
};

export const clonePropertyModification = (
  modification: PropertyModification
): PropertyModification => {
  assertNodePropertyKey(modification.key);

  if (modification.type === 'set') {
    assertEditorJsonValue(modification.value, 'Node property value');

    return Object.freeze({
      key: modification.key,
      type: modification.type,
      value: cloneFrozen(modification.value),
    });
  }
  if (modification.type === 'unset') {
    return Object.freeze({ key: modification.key, type: modification.type });
  }

  return Object.freeze({
    key: modification.key,
    type: modification.type,
    values: normalizeSetValues(modification.values),
  });
};

export const transformPathAfterRemove = (
  path: readonly number[],
  removedPath: readonly number[]
) => {
  const removedParent = removedPath.slice(0, -1);
  const removedIndex = removedPath.at(-1);

  if (removedIndex === undefined) {
    throw new Error('Cannot transform a path through root removal.');
  }

  if (
    removedPath.every((part, index) => path[index] === part) &&
    path.length >= removedPath.length
  ) {
    return null;
  }

  if (
    path.length >= removedPath.length &&
    removedParent.every((part, index) => path[index] === part) &&
    path[removedPath.length - 1] > removedIndex
  ) {
    const transformed = [...path];

    transformed[removedPath.length - 1] -= 1;

    return transformed;
  }

  return [...path];
};
