import {
  cloneFrozen as cloneLiveFrozen,
  containsMutableBuiltin,
  freezeFresh,
  freezeOwnedJsonValue,
  isOwnedJsonValue,
} from '../clone';

export type JsonRecord = Record<string, unknown>;

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPlainRecord = (value: unknown): value is JsonRecord => {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

export const jsonEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonEqual(value, right[index]))
    );
  }

  if (!isRecord(left) || !isRecord(right)) return false;

  const keys = Object.keys(left);

  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key])
    )
  );
};

export const cloneJson = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJson(item)) as T;
  }

  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, cloneJson(item)])
    ) as T;
  }

  return value;
};

export const deepFreeze = <T>(value: T): T => freezeFresh(value);

const cloneFrozenInner = <T>(
  value: T,
  seen: WeakSet<object> | undefined,
  depth: number
): T => {
  if (value === null || typeof value !== 'object') return value;
  const owned: boolean = isOwnedJsonValue(value);

  if (owned) return value;

  const nextSeen = seen ?? (depth > 8 ? new WeakSet<object>() : undefined);

  if (nextSeen) {
    if (nextSeen.has(value)) return cloneLiveFrozen(value);
    nextSeen.add(value);
  }

  try {
    if (Array.isArray(value)) {
      const copy = new Array<unknown>(value.length);
      let hasMutable = false;

      for (let index = 0; index < value.length; index += 1) {
        const cloned = cloneFrozenInner(value[index], nextSeen, depth + 1);

        if (containsMutableBuiltin(cloned)) hasMutable = true;
        copy[index] = cloned;
      }

      return (hasMutable ? freezeFresh(copy) : freezeOwnedJsonValue(copy)) as T;
    }
    if (isPlainRecord(value)) {
      const copy: JsonRecord = {};
      const keys = Object.keys(value);
      let hasMutable = false;

      for (const key of keys) {
        const cloned = cloneFrozenInner(value[key], nextSeen, depth + 1);

        if (containsMutableBuiltin(cloned)) hasMutable = true;
        if (key === '__proto__') {
          Object.defineProperty(copy, key, {
            configurable: true,
            enumerable: true,
            value: cloned,
            writable: true,
          });
        } else {
          copy[key] = cloned;
        }
      }

      return (hasMutable ? freezeFresh(copy) : freezeOwnedJsonValue(copy)) as T;
    }

    return cloneLiveFrozen(value);
  } finally {
    nextSeen?.delete(value);
  }
};

export const cloneFrozen = <T>(value: T): T =>
  cloneFrozenInner(value, undefined, 0);
