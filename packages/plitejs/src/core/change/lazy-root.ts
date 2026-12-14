import { isStructurallyImmutable } from '../clone';
import {
  registerLazyJsonField,
  unregisterLazyJsonField,
} from '../json-record-inspect';
import { countCoreWork } from '../work';
import type { DocumentIndex } from './document-index';

/** @internal */
export const visitRootNames = (
  roots:
    | ReadonlyMap<string, unknown>
    | Readonly<Record<string, unknown>>
    | undefined
): string[] => {
  if (!roots) return [];

  const names = roots instanceof Map ? [...roots.keys()] : Object.keys(roots);

  countCoreWork('rootVisits', names.length);

  return names;
};

/** @internal */
export const isFrozenWithRoots = (value: Readonly<{ roots?: object }>) =>
  isStructurallyImmutable(value) &&
  (value.roots === undefined || isStructurallyImmutable(value.roots));

/** @internal */
export const hasRootNames = (
  roots: Readonly<Record<string, unknown>> | undefined
) => {
  for (const name in roots) {
    if (Object.hasOwn(roots, name)) return true;
  }

  return false;
};

export type Roots<K extends string> = Readonly<
  Partial<Record<K, readonly unknown[]>>
>;

// A root a change left indexed builds its node array on the first read. This
// keeps each such root's index by the object and key that hold it, so core
// can pass the root along and read nodes by path without building the array.
const LAZY_ROOTS = new WeakMap<object, Map<string, DocumentIndex>>();

/** @internal */
export const setLazyRoot = (
  target: object,
  key: string,
  index: DocumentIndex
) => {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    get: () => index.value,
    set: (value: unknown) => {
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        value,
        writable: true,
      });
      LAZY_ROOTS.get(target)?.delete(key);
      unregisterLazyJsonField(target, key);
    },
  });

  const keys = LAZY_ROOTS.get(target) ?? new Map<string, DocumentIndex>();

  keys.set(key, index);
  LAZY_ROOTS.set(target, keys);
  registerLazyJsonField(target, key, index);
};

/** @internal */
export const lazyRootOf = (source: object | undefined, key: string) =>
  source && Object.hasOwn(source, key)
    ? LAZY_ROOTS.get(source)?.get(key)
    : undefined;

/**
 * Copy the own enumerable keys of `source` but `omit` onto `target`, keeping
 * lazy roots lazy where a spread would build them.
 *
 * @internal
 */
export const copyFields = (
  target: Record<string, unknown>,
  source: Readonly<Record<string, unknown>>,
  omit: readonly string[] = []
) => {
  const lazy = LAZY_ROOTS.get(source);

  for (const key of Object.keys(source)) {
    if (omit.includes(key)) continue;

    const index = lazy?.get(key);

    if (index) setLazyRoot(target, key, index);
    else target[key] = source[key];
  }

  return target;
};

/** @internal */
export const copyRoots = (
  target: Record<string, unknown>,
  source: Readonly<Record<string, unknown>>
) => {
  const lazy = LAZY_ROOTS.get(source);

  for (const key of visitRootNames(source)) {
    const index = lazy?.get(key);

    if (index) setLazyRoot(target, key, index);
    else target[key] = source[key];
  }

  return target;
};

/** @internal */
export const copyRoot = <K extends string>(
  target: Record<string, unknown>,
  key: string,
  source: Roots<K>,
  sourceKey: K
) => {
  const index = lazyRootOf(source, sourceKey);

  if (index) {
    setLazyRoot(target, key, index);
  } else if (Object.hasOwn(source, sourceKey)) {
    target[key] = source[sourceKey];
  } else {
    target[key] = undefined;
  }
};
