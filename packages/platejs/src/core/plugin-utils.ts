export const isObj = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object');

export const isPlainObj = (value: unknown): value is Record<string, unknown> =>
  isObj(value) && !Array.isArray(value);

export const asArr = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

export const isString = (v: unknown): v is string => typeof v === 'string';
