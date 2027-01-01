import { summaryNamed } from '../../functions';
import { toDecimal } from '../../values';
import {
  formatFormulaScalar,
  toScalar,
  toValue,
  type FormulaScalar,
  type LedgerSummaryKind,
} from './scalars';

/** Structured payload carrying `count`, `display`, `numericCount`, `value` for the records formula and workbook engine. */
export type PivotCell = Readonly<{
  count: number;
  display: string;
  numericCount: number;
  value: FormulaScalar;
}>;

/** A count counts every value. The rest reads the numbers among them. */
export function aggregateCells(
  values: readonly FormulaScalar[],
  agg: LedgerSummaryKind
): PivotCell {
  const count = values.length;
  const numbers = values.flatMap((value) => toDecimal(toValue(value)) ?? []);
  const isCount = agg === 'count';
  const answer = isCount
    ? { m: count, s: 0 }
    : numbers.length > 0 && summaryNamed(agg)?.(numbers);
  const value = toScalar(answer || null);
  return {
    count,
    display: formatFormulaScalar(value),
    numericCount: isCount ? count : numbers.length,
    value,
  };
}

/** Adds `item` to the list of `key`. */
export function pushTo<K, V>(lists: Map<K, V[]>, key: K, item: V): void {
  const list = lists.get(key);
  if (list) list.push(item);
  else lists.set(key, [item]);
}
export const compareCodeUnits = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;
/** A whole number from `least` to `most`. Without one it is `other`. */
export const clampCount = (
  value: number | undefined,
  least: number,
  most: number,
  other = most
): number =>
  Math.max(
    least,
    Math.min(most, Number.isFinite(value) ? Math.trunc(value as number) : other)
  );
