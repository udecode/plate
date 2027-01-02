import { isRecord } from '../../../internal/engine-kit';

/** Whether a value that came from outside has the right shape. */
export type Check = (value: unknown) => boolean;

export const isText = (value: unknown): value is string =>
  typeof value === 'string';
export const isFlag: Check = (value) => typeof value === 'boolean';
export const isOneOf =
  (words: readonly string[]): Check =>
  (value) =>
    words.some((word) => word === value);
export const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
export const listOf =
  (check: Check, max = Number.POSITIVE_INFINITY, min = 0): Check =>
  (value) =>
    Array.isArray(value) &&
    value.length >= min &&
    value.length <= max &&
    // A copy, because `every` passes over the holes of a sparse list.
    [...value].every(check);
/** An object with these fields. It may have others. */
export const shapeOf =
  (fields: Readonly<Record<string, Check>>): Check =>
  (value) =>
    isRecord(value) &&
    Object.entries(fields).every(([key, check]) => check(value[key]));
/** An object that maps any names to values. */
export const mapOf =
  (isName: Check, check: Check): Check =>
  (value) =>
    isRecord(value) &&
    Object.entries(value).every(([name, item]) => isName(name) && check(item));
/** Whether no two items of a list have the same value in `key`. */
export const isDistinct = <T>(items: readonly T[], key: keyof T): boolean =>
  new Set(items.map((item) => item[key])).size === items.length;
