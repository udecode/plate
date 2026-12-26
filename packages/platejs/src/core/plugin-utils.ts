export const isObj = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object');

export const isPlainObj = (value: unknown): value is Record<string, unknown> =>
  isObj(value) && !Array.isArray(value);

/** Returns true only for plain object literals or null-prototype records. */
export const isPlainRecord = (v: unknown): v is Record<string, unknown> => {
  if (!isPlainObj(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
};

export const asObject = (value: unknown) => (isObj(value) ? value : undefined);
export const asString = (value: unknown) =>
  typeof value === 'string' ? value : undefined;
export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined;
}

export const asArr = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

export function getOrInit<K, V>(
  map: { get(key: K): V | undefined; set(key: K, value: V): unknown },
  key: K,
  init: () => V
): V {
  let value = map.get(key);
  if (value === undefined) {
    value = init();
    map.set(key, value);
  }
  return value;
}

export function isFunction(value: unknown): value is (...args: any[]) => any {
  return typeof value === 'function';
}
export const isString = (v: unknown): v is string => typeof v === 'string';

export const isNumber = (value: unknown): value is number =>
  typeof value === 'number';

export function failType(msg: string): never {
  throw new TypeError(msg);
}

export function failErr(msg: string): never {
  throw new Error(msg);
}

export const parsePairs = (raw: string, sep = ' '): Record<string, string> =>
  Object.fromEntries(raw.split(sep).map((p) => p.split(':')));

export const isPromiseLike = (v: unknown): boolean =>
  Boolean(
    (isObj(v) || isFunction(v)) &&
    isFunction((v as { readonly then?: unknown }).then)
  );

export const makeSub =
  <T>(set: Set<T>) =>
  (fn: T) => {
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  };
