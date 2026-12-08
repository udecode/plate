const DEFAULT_IMMUTABLE_MESSAGE = 'Compiled editor schemas are immutable.';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

export const freezeInternal = <T extends object>(value: T): T =>
  IS_PRODUCTION ? value : Object.freeze(value);

export const freezeInternalCopy = <T>(values: readonly T[]): readonly T[] =>
  IS_PRODUCTION ? values : Object.freeze([...values]);

export const freezeInternalPathList = (
  paths: ReadonlyArray<readonly number[]>
): ReadonlyArray<readonly number[]> =>
  IS_PRODUCTION
    ? paths
    : Object.freeze(paths.map((path) => Object.freeze([...path])));

export const freezeInternalRecordList = <T extends object>(
  records: readonly T[]
): readonly T[] =>
  IS_PRODUCTION
    ? records
    : Object.freeze(records.map((record) => Object.freeze({ ...record })));

const FROZEN_MAP_CLASSES = new Map<string, typeof Map>();
const FROZEN_SET_CLASSES = new Map<string, typeof Set>();
const EMPTY_FROZEN_MAPS = new Map<string, ReadonlyMap<never, never>>();
const EMPTY_FROZEN_SETS = new Map<string, ReadonlySet<never>>();

const getFrozenMapClass = (message: string): typeof Map => {
  let FrozenMapClass = FROZEN_MAP_CLASSES.get(message);

  if (!FrozenMapClass) {
    const fail = (): never => {
      throw new Error(message);
    };

    FrozenMapClass = class FrozenMap<K, V> extends Map<K, V> {
      override clear(): void {
        fail();
      }
      override delete(_key: K): boolean {
        return fail();
      }
      override set(_key: K, _value: V): this {
        return fail();
      }
    };
    FROZEN_MAP_CLASSES.set(message, FrozenMapClass);
  }

  return FrozenMapClass;
};

const getFrozenSetClass = (message: string): typeof Set => {
  let FrozenSetClass = FROZEN_SET_CLASSES.get(message);

  if (!FrozenSetClass) {
    const fail = (): never => {
      throw new Error(message);
    };

    FrozenSetClass = class FrozenSet<T> extends Set<T> {
      override add(_value: T): this {
        return fail();
      }
      override clear(): void {
        fail();
      }
      override delete(_value: T): boolean {
        return fail();
      }
    };
    FROZEN_SET_CLASSES.set(message, FrozenSetClass);
  }

  return FrozenSetClass;
};

export const freezeMap = <TKey, TValue>(
  source: ReadonlyMap<TKey, TValue>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlyMap<TKey, TValue> => {
  const FrozenMapClass = getFrozenMapClass(message);

  if (source instanceof FrozenMapClass && Object.isFrozen(source)) {
    return source;
  }
  if (source.size === 0) {
    let empty = EMPTY_FROZEN_MAPS.get(message);

    if (!empty) {
      const map = new Map<never, never>();

      Object.setPrototypeOf(map, FrozenMapClass.prototype);
      empty = Object.freeze(map);
      EMPTY_FROZEN_MAPS.set(message, empty);
    }

    return empty;
  }

  const map = new Map(source);

  Object.setPrototypeOf(map, FrozenMapClass.prototype);

  return Object.freeze(map);
};

export const freezeOwnMap = <TKey, TValue>(
  map: Map<TKey, TValue>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlyMap<TKey, TValue> => {
  const FrozenMapClass = getFrozenMapClass(message);

  Object.setPrototypeOf(map, FrozenMapClass.prototype);
  Object.freeze(map);

  if (map.size === 0) {
    return freezeMap(map, message);
  }

  return map;
};

export const freezeSet = <TValue>(
  source: Iterable<TValue>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlySet<TValue> => {
  const FrozenSetClass = getFrozenSetClass(message);

  if (source instanceof FrozenSetClass && Object.isFrozen(source)) {
    return source as ReadonlySet<TValue>;
  }
  if (
    (source instanceof Set && source.size === 0) ||
    (Array.isArray(source) && source.length === 0)
  ) {
    let empty = EMPTY_FROZEN_SETS.get(message);

    if (!empty) {
      const set = new Set<never>();

      Object.setPrototypeOf(set, FrozenSetClass.prototype);
      empty = Object.freeze(set);
      EMPTY_FROZEN_SETS.set(message, empty);
    }

    return empty;
  }

  const set = new Set(source);

  Object.setPrototypeOf(set, FrozenSetClass.prototype);

  return Object.freeze(set);
};

export const freezeSetMap = (
  source: ReadonlyMap<string, Iterable<string>>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlyMap<string, ReadonlySet<string>> =>
  freezeMap(
    new Map(
      [...source]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, values]) => [
          key,
          freezeSet(
            [...values].sort((left, right) => left.localeCompare(right)),
            message
          ),
        ])
    ),
    message
  );
