import { IS_PRODUCTION } from './is-production';

const DEFAULT_IMMUTABLE_MESSAGE = 'Compiled editor schemas are immutable.';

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

type FrozenMapCtor = new <K, V>(
  source?: Iterable<readonly [K, V]>
) => Map<K, V>;
type FrozenSetCtor = new <T>(source?: Iterable<T>) => Set<T>;

const FROZEN_MAP_CLASSES = new Map<string, FrozenMapCtor>();
const FROZEN_SET_CLASSES = new Map<string, FrozenSetCtor>();
const EMPTY_FROZEN_MAPS = new Map<string, ReadonlyMap<never, never>>();
const EMPTY_FROZEN_SETS = new Map<string, ReadonlySet<never>>();

const EMPTY_PROD_MAP: ReadonlyMap<never, never> = new Map<never, never>();
const EMPTY_PROD_SET: ReadonlySet<never> = new Set<never>();

const getFrozenMapClass = (message: string): FrozenMapCtor => {
  let FrozenMapClass = FROZEN_MAP_CLASSES.get(message);

  if (!FrozenMapClass) {
    const fail = (): never => {
      throw new Error(message);
    };

    FrozenMapClass = class FrozenMap<K, V> extends Map<K, V> {
      constructor(source?: Iterable<readonly [K, V]>) {
        super();
        if (source) {
          for (const [key, value] of source) {
            Map.prototype.set.call(this, key, value);
          }
        }
        Object.freeze(this);
      }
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

const getFrozenSetClass = (message: string): FrozenSetCtor => {
  let FrozenSetClass = FROZEN_SET_CLASSES.get(message);

  if (!FrozenSetClass) {
    const fail = (): never => {
      throw new Error(message);
    };

    FrozenSetClass = class FrozenSet<T> extends Set<T> {
      constructor(source?: Iterable<T>) {
        super();
        if (source) {
          for (const value of source) {
            Set.prototype.add.call(this, value);
          }
        }
        Object.freeze(this);
      }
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
  if (IS_PRODUCTION) {
    return source.size === 0 ? EMPTY_PROD_MAP : source;
  }

  const FrozenMapClass = getFrozenMapClass(message);

  if (source instanceof FrozenMapClass && Object.isFrozen(source)) {
    return source;
  }
  if (source.size === 0) {
    let empty = EMPTY_FROZEN_MAPS.get(message);

    if (!empty) {
      empty = new FrozenMapClass<never, never>();
      EMPTY_FROZEN_MAPS.set(message, empty);
    }

    return empty;
  }

  return new FrozenMapClass(source);
};

export const freezeSet = <TValue>(
  source: Iterable<TValue>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlySet<TValue> => {
  if (IS_PRODUCTION) {
    if (source instanceof Set) {
      return source.size === 0 ? EMPTY_PROD_SET : source;
    }
    if (Array.isArray(source) && source.length === 0) {
      return EMPTY_PROD_SET;
    }

    return new Set(source);
  }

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
      empty = new FrozenSetClass<never>();
      EMPTY_FROZEN_SETS.set(message, empty);
    }

    return empty;
  }

  return new FrozenSetClass(source);
};

export const freezeSetMap = (
  source: ReadonlyMap<string, Iterable<string>>,
  message = DEFAULT_IMMUTABLE_MESSAGE
): ReadonlyMap<string, ReadonlySet<string>> => {
  if (source.size === 0) {
    return freezeMap<string, ReadonlySet<string>>(EMPTY_PROD_MAP, message);
  }

  const next = new Map<string, ReadonlySet<string>>();

  for (const [key, values] of source) {
    next.set(key, freezeSet(values, message));
  }

  return freezeMap(next, message);
};
