import { isNominalPluginDescriptor } from './mergePlugins';

const FROZEN_API_SNAPSHOTS = new WeakSet<object>();

export const snapshotApiValue = <T>(
  value: T,
  snapshots = new WeakMap<object, unknown>()
): T => {
  if (!value || typeof value !== 'object') return value;
  if (FROZEN_API_SNAPSHOTS.has(value) || isNominalPluginDescriptor(value)) {
    return value;
  }

  const existing = snapshots.get(value);

  if (existing !== undefined) return existing as T;
  if (Array.isArray(value)) {
    const isFrozen = Object.isFrozen(value);
    const snapshot: unknown[] = new Array(value.length);
    let unchanged = isFrozen;

    snapshots.set(value, snapshot);
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      const next = snapshotApiValue(item, snapshots);

      snapshot[i] = next;
      if (unchanged && next !== item) unchanged = false;
    }

    if (unchanged) {
      FROZEN_API_SNAPSHOTS.add(value);
      snapshots.set(value, value);

      return value;
    }

    Object.freeze(snapshot);
    FROZEN_API_SNAPSHOTS.add(snapshot);

    return snapshot as T;
  }
  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return value;

  const isFrozen = Object.isFrozen(value);
  const snapshot: Record<PropertyKey, unknown> = Object.create(prototype);
  let unchanged = isFrozen;

  snapshots.set(value, snapshot);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
      unchanged = false;
      continue;
    }
    const next = snapshotApiValue(descriptor.value, snapshots);

    if (unchanged && next !== descriptor.value) unchanged = false;
    if (descriptor.enumerable && key !== '__proto__') {
      snapshot[key] = next;
    } else {
      Object.defineProperty(snapshot, key, {
        enumerable: descriptor.enumerable,
        value: next,
      });
    }
  }

  if (unchanged) {
    FROZEN_API_SNAPSHOTS.add(value);
    snapshots.set(value, value);

    return value;
  }

  Object.freeze(snapshot);
  FROZEN_API_SNAPSHOTS.add(snapshot);

  return snapshot as T;
};
