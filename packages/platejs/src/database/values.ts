import type {
  CellValue,
  DecimalValue,
  ErrorCode,
  ErrorValue,
  ScalarValue,
} from './data';
import {
  compare,
  format,
  fromNumber,
  isZero,
  parseDecimal,
  ZERO,
} from './decimal';
import { isWire } from './exact';

export const failure = (code: ErrorCode): ErrorValue =>
  Object.freeze({ error: code });
export const VALUE = failure('#VALUE!');
export const BUDGET = failure('#BUDGET!');
export const ONE: DecimalValue = { m: 1, s: 0 };

export const isDecimal = (value: ScalarValue): value is DecimalValue =>
  typeof value === 'object' &&
  value !== null &&
  (value as DecimalValue).s !== undefined;
export const isError = (value: ScalarValue): value is ErrorValue =>
  typeof value === 'object' &&
  value !== null &&
  (value as ErrorValue).error !== undefined;
export const isList = (value: ScalarValue): value is readonly ScalarValue[] =>
  Array.isArray(value);

/** What a formula sees of a cell. */
export function scalarOf(cell: CellValue | null | undefined): ScalarValue {
  if (typeof cell === 'number') return fromNumber(cell) ?? VALUE;
  if (isWire(cell)) return parseDecimal(cell.value) ?? VALUE;
  return cell ?? null;
}
export function truthy(value: ScalarValue): boolean {
  if (typeof value === 'boolean') return value;
  if (value === null || isError(value)) return false;
  return isDecimal(value) ? !isZero(value) : value.length > 0;
}
/** The number that a value reads as. Null when it reads as none. */
export function toDecimal(value: ScalarValue): DecimalValue | null {
  if (typeof value === 'string') {
    // Most text starts with a letter, and no number does.
    const first = value.charCodeAt(0);
    if (first > 57 && first < 127) return null;
    return parseDecimal(value);
  }
  if (typeof value === 'boolean') return value ? ONE : ZERO;
  return isDecimal(value) ? value : null;
}
/** The text of an answer. An empty one is `''`. */
export function display(value: ScalarValue): string {
  if (typeof value === 'string') return value;
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (isError(value)) return value.error;
  return isDecimal(value) ? format(value) : value.map(display).join(', ');
}
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Null sorts first. It compares numbers when a side is one and the other reads as one, and text otherwise. */
export function compareValues(a: ScalarValue, b: ScalarValue): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? -1 : 1;
  if (isDecimal(a) || isDecimal(b)) {
    const [x, y] = [toDecimal(a), toDecimal(b)];
    if (x && y) return compare(x, y);
  }
  return order(display(a), display(b));
}
/** Compares what a lookup looks for. Null when the types differ. Text compares without case. */
export function compareLookup(a: ScalarValue, b: ScalarValue): number | null {
  if (a === null && b === null) return 0;
  if (a === null || b === null) return null;
  if (isDecimal(a) && isDecimal(b)) return compare(a, b);
  if (typeof a === 'string' && typeof b === 'string') {
    return order(a.toLowerCase(), b.toLowerCase());
  }
  return typeof a === 'boolean' && typeof b === 'boolean'
    ? Number(a) - Number(b)
    : null;
}

/** What one run may still use. */
export interface Budget {
  steps: number;
  readonly maxText: number;
  /** Compares without conversions: values of two types are unequal, and neither comes first. */
  readonly isStrict?: boolean;
}
export class BudgetError extends Error {
  override readonly name = 'BudgetError';
}
export function charge(budget: Budget, steps = 1): void {
  budget.steps -= steps;
  if (budget.steps < 0) throw new BudgetError();
}
/** Joins the text of values, and stops before the result gets too long. */
export function joinText(
  budget: Budget,
  values: Iterable<ScalarValue>,
  separator = ''
): string {
  let text = '';
  let isFirst = true;
  for (const value of values) {
    charge(budget);
    const next = isList(value) ? joinText(budget, value, ', ') : display(value);
    text += isFirst ? next : separator + next;
    if (text.length > budget.maxText) throw new BudgetError();
    isFirst = false;
  }
  return text;
}
export const textOf = (budget: Budget, value: ScalarValue): string =>
  isList(value) ? joinText(budget, value, ', ') : display(value);
export function* flatten(
  budget: Budget,
  values: readonly ScalarValue[]
): Generator<Exclude<ScalarValue, readonly ScalarValue[]>> {
  for (const value of values) {
    charge(budget);
    if (isList(value)) yield* flatten(budget, value);
    else yield value;
  }
}
