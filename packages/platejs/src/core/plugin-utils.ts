export const isObj = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object');

export const isPlainObj = (value: unknown): value is Record<string, unknown> =>
  isObj(value) && !Array.isArray(value);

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
export const isString = (v: unknown): v is string => typeof v === 'string';
