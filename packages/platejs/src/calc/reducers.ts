import type {
  CalcCompareArithmetic,
  CalcRangeReducer,
  CalcSumArithmetic,
} from './types';

/**
 * Standard finite JavaScript number arithmetic (`exact: false` so `createSumReducer`
 * uses chunked monoid trees and avoids IEEE-754 incremental subtraction drift).
 */
export const createNumberArithmetic = (): CalcSumArithmetic<number> &
  CalcCompareArithmetic<number> =>
  Object.freeze({
    add: (left: number, right: number) =>
      Number.isFinite(left) && Number.isFinite(right)
        ? left + right
        : undefined,
    compare: (left: number, right: number) =>
      Number.isFinite(left) && Number.isFinite(right)
        ? left < right
          ? -1
          : left > right
            ? 1
            : 0
        : undefined,
    exact: false,
    isError: (value: number) => Number.isNaN(value),
    isNumeric: (value: number) =>
      typeof value === 'number' && Number.isFinite(value),
    sub: (left: number, right: number) =>
      Number.isFinite(left) && Number.isFinite(right)
        ? left - right
        : undefined,
    zero: 0,
  });

/** Monoid accumulator state for incremental `SUM` range reducers. */
export type CalcSumAcc<TValue> = Readonly<{
  error?: TValue;
  hasError: boolean;
  value: TValue;
}>;

/**
 * Create an incremental `SUM` reducer backed by `arithmetic`.
 * - Propagates any cell satisfying `arithmetic.isError(v)` deterministically.
 * - Uses `O(1)` invertible `update` ONLY when `arithmetic.exact === true && arithmetic.sub`.
 * - Always supports `combine` so non-exact arithmetic (like IEEE-754 numbers) runs in
 *   `O(chunk + log chunks)` via chunked binary segment trees with zero float-cancellation drift.
 */
export const createSumReducer = <TValue>(
  arithmetic: CalcSumArithmetic<TValue>
): CalcRangeReducer<TValue, CalcSumAcc<TValue>> => {
  const isError = arithmetic.isError ?? (() => false);
  const isNumeric = arithmetic.isNumeric ?? (() => true);
  const canExactUpdate =
    arithmetic.exact === true && typeof arithmetic.sub === 'function';

  const empty = (): CalcSumAcc<TValue> =>
    Object.freeze({ hasError: false, value: arithmetic.zero });

  const fold = (acc: CalcSumAcc<TValue>, value: TValue): CalcSumAcc<TValue> => {
    if (acc.hasError) return acc;
    if (isError(value)) {
      return Object.freeze({
        error: value,
        hasError: true,
        value: arithmetic.zero,
      });
    }
    if (!isNumeric(value)) return acc;

    const next = arithmetic.add(acc.value, value);

    if (next === undefined) {
      return Object.freeze({
        error: value,
        hasError: true,
        value: arithmetic.zero,
      });
    }

    return Object.freeze({ hasError: false, value: next });
  };

  const combine = (
    left: CalcSumAcc<TValue>,
    right: CalcSumAcc<TValue>
  ): CalcSumAcc<TValue> => {
    if (left.hasError) return left;
    if (right.hasError) return right;

    const next = arithmetic.add(left.value, right.value);

    if (next === undefined) {
      return Object.freeze({ hasError: true, value: arithmetic.zero });
    }

    return Object.freeze({ hasError: false, value: next });
  };

  const finalize = (acc: CalcSumAcc<TValue>): TValue =>
    acc.hasError && acc.error !== undefined ? acc.error : acc.value;

  if (!canExactUpdate || !arithmetic.sub) {
    return Object.freeze({
      combine,
      empty,
      exactUpdate: false,
      finalize,
      fold,
    });
  }

  const subFn = arithmetic.sub;

  const update = (
    acc: CalcSumAcc<TValue>,
    prev: TValue | undefined,
    next: TValue | undefined
  ): CalcSumAcc<TValue> | undefined => {
    // Error entry or exit falls back to chunk/full fold to preserve first-error semantics.
    if (acc.hasError) return undefined;
    if (prev !== undefined && isError(prev)) return undefined;
    if (next !== undefined && isError(next)) return undefined;

    let current = acc.value;

    if (prev !== undefined && isNumeric(prev)) {
      const subtracted = subFn(current, prev);

      if (subtracted === undefined) return undefined;
      current = subtracted;
    }
    if (next !== undefined && isNumeric(next)) {
      const added = arithmetic.add(current, next);

      if (added === undefined) return undefined;
      current = added;
    }

    return Object.freeze({ hasError: false, value: current });
  };

  return Object.freeze({
    combine,
    empty,
    exactUpdate: true,
    finalize,
    fold,
    update,
  });
};

/** Create an `O(1)` exact invertible `COUNT` reducer. */
export function createCountReducer(
  options?: Readonly<{ isCounted?: (value: number) => boolean }>
): CalcRangeReducer<number, number>;
export function createCountReducer<TValue>(
  options: Readonly<{
    fromNumber: (count: number) => TValue;
    isCounted?: (value: TValue) => boolean;
  }>
): CalcRangeReducer<TValue, number>;
export function createCountReducer<TValue = number>(
  options?: Readonly<{
    fromNumber?: (count: number) => TValue;
    isCounted?: (value: TValue) => boolean;
  }>
): CalcRangeReducer<TValue, number> {
  const isCounted =
    options?.isCounted ?? ((value: TValue) => value !== undefined);
  const fromNumber =
    options?.fromNumber ?? ((count: number) => count as unknown as TValue);

  return Object.freeze({
    combine: (left: number, right: number) => left + right,
    empty: () => 0,
    exactUpdate: true,
    finalize: (acc: number) => fromNumber(acc),
    fold: (acc: number, value: TValue) => (isCounted(value) ? acc + 1 : acc),
    update: (
      acc: number,
      prev: TValue | undefined,
      next: TValue | undefined
    ): number => {
      const hadPrev = prev !== undefined && isCounted(prev) ? 1 : 0;
      const hasNext = next !== undefined && isCounted(next) ? 1 : 0;

      return acc - hadPrev + hasNext;
    },
  });
}

/** Monoid accumulator state for incremental `MIN` and `MAX` range reducers. */
export type CalcExtremumAcc<TValue> = Readonly<{
  error?: TValue;
  hasError: boolean;
  hasValue: boolean;
  value: TValue;
}>;

const createExtremumReducer = <TValue>(
  arithmetic: CalcCompareArithmetic<TValue>,
  emptyValue: TValue,
  direction: -1 | 1
): CalcRangeReducer<TValue, CalcExtremumAcc<TValue>> => {
  const isError = arithmetic.isError ?? (() => false);
  const isNumeric = arithmetic.isNumeric ?? (() => true);

  const empty = (): CalcExtremumAcc<TValue> =>
    Object.freeze({ hasError: false, hasValue: false, value: emptyValue });

  const pickBetter = (
    current: CalcExtremumAcc<TValue>,
    candidate: TValue
  ): CalcExtremumAcc<TValue> => {
    if (current.hasError) return current;
    if (isError(candidate)) {
      return Object.freeze({
        error: candidate,
        hasError: true,
        hasValue: false,
        value: emptyValue,
      });
    }
    if (!isNumeric(candidate)) return current;
    if (!current.hasValue) {
      return Object.freeze({
        hasError: false,
        hasValue: true,
        value: candidate,
      });
    }

    const cmp = arithmetic.compare(candidate, current.value);

    if (cmp === undefined) return current;

    return cmp * direction > 0
      ? Object.freeze({ hasError: false, hasValue: true, value: candidate })
      : current;
  };

  const combine = (
    left: CalcExtremumAcc<TValue>,
    right: CalcExtremumAcc<TValue>
  ): CalcExtremumAcc<TValue> => {
    if (left.hasError) return left;
    if (right.hasError) return right;
    if (!left.hasValue) return right;
    if (!right.hasValue) return left;

    return pickBetter(left, right.value);
  };

  return Object.freeze({
    combine,
    empty,
    exactUpdate: false,
    finalize: (acc: CalcExtremumAcc<TValue>) =>
      acc.hasError && acc.error !== undefined
        ? acc.error
        : acc.hasValue
          ? acc.value
          : emptyValue,
    fold: pickBetter,
  });
};

/** Create an incremental chunked-monoid `MIN` reducer backed by `arithmetic`. */
export const createMinReducer = <TValue>(
  arithmetic: CalcCompareArithmetic<TValue>,
  emptyValue: TValue
): CalcRangeReducer<TValue, CalcExtremumAcc<TValue>> =>
  createExtremumReducer(arithmetic, emptyValue, -1);

/** Create an incremental chunked-monoid `MAX` reducer backed by `arithmetic`. */
export const createMaxReducer = <TValue>(
  arithmetic: CalcCompareArithmetic<TValue>,
  emptyValue: TValue
): CalcRangeReducer<TValue, CalcExtremumAcc<TValue>> =>
  createExtremumReducer(arithmetic, emptyValue, 1);
