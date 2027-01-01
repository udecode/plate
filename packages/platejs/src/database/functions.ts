import type { DecimalValue, ScalarValue } from './data';
import {
  add,
  compare,
  decimalOf,
  format,
  fromNumber,
  isZero,
  modulo,
  negate,
  parseDecimal,
  quotient,
  roundTiesToAway,
  toNumber,
  towards,
  ZERO,
} from './decimal';
import {
  BUDGET,
  type Budget,
  charge,
  compareLookup,
  failure,
  flatten,
  isDecimal,
  isError,
  isList,
  joinText,
  ONE,
  textOf,
  toDecimal,
  VALUE,
} from './values';

type Run = (args: readonly ScalarValue[], budget: Budget) => ScalarValue;
const DIV = failure('#DIV/0!');
/** A lookup found nothing. Compare by identity, because a cell can hold the same error. */
export const MISSING = failure('#N/A');
const REF = failure('#REF!');
const MAX_LIST = 2000;
const count = (value: number): DecimalValue => ({ m: value, s: 0 });

/** A function of numbers. Anything else in its arguments is an error. It gives null when the digits do not fit. */
const numeric =
  (run: (...args: DecimalValue[]) => ScalarValue): Run =>
  (args) => {
    const numbers = args.map(toDecimal);
    return numbers.includes(null)
      ? VALUE
      : (run(...(numbers as DecimalValue[])) ?? BUDGET);
  };
const fromDouble = (value: number): ScalarValue =>
  Number.isFinite(value) ? (fromNumber(value) ?? BUDGET) : VALUE;
/** A function that has no exact answer. It runs on doubles and keeps 12 digits. */
const inexact = (run: (value: number) => number): Run =>
  numeric((a) => fromDouble(run(toNumber(a))));
/** Exact for a whole exponent, as long as the digits fit. */
export function power(a: DecimalValue, b: DecimalValue): ScalarValue {
  const exp = toNumber(b);
  if (!Number.isInteger(exp)) return fromDouble(toNumber(a) ** exp);
  if (isZero(a)) return exp > 0 ? ZERO : exp ? DIV : ONE;
  const times = Math.abs(exp);
  if (String(a.m).length * times > 4096) return BUDGET;
  const [top, s] = [BigInt(a.m) ** BigInt(times), a.s * times];
  if (exp >= 0) return decimalOf(top, s) ?? BUDGET;
  // 1 / (top / 10^s), with the digits that rounding needs.
  return quotient({ m: 10n ** BigInt(s), s: 0 }, { m: top, s: 0 }) ?? BUDGET;
}
type Summary = 'avg' | 'count' | 'max' | 'min' | 'sum';
function reduce(op: Summary, values: Iterable<ScalarValue>): ScalarValue {
  let filled = 0;
  let numbers = 0;
  let best: DecimalValue = ZERO;
  for (const value of values) {
    if (isError(value)) return value;
    if (value === null || value === '') continue;
    filled += 1;
    const number = op === 'count' ? null : toDecimal(value);
    if (!number) continue;
    numbers += 1;
    if (op === 'min' || op === 'max') {
      const side = compare(number, best) * (op === 'min' ? -1 : 1);
      if (numbers === 1 || side > 0) best = number;
    } else {
      const sum = add(best, number);
      if (!sum) return BUDGET;
      best = sum;
    }
  }
  if (op === 'count') return count(filled);
  if (!numbers) return op === 'sum' ? ZERO : null;
  return op === 'avg' ? (quotient(best, count(numbers)) ?? BUDGET) : best;
}
const aggregate =
  (op: Summary): Run =>
  (args, budget) =>
    reduce(op, flatten(budget, args));
const SUMMARIES: Readonly<Record<string, Summary>> = {
  AVERAGE: 'avg',
  AVG: 'avg',
  COUNT: 'count',
  MAX: 'max',
  MEAN: 'avg',
  MIN: 'min',
  SUM: 'sum',
};
/** The summary with this name. It answers as the function does, and reads any number of rows, because it runs no formula. */
export function summaryNamed(name: string) {
  const key = name.trim().toUpperCase();
  const op = Object.hasOwn(SUMMARIES, key) ? SUMMARIES[key] : undefined;
  const free = { steps: Infinity, maxText: 0 };
  return op
    ? (values: readonly ScalarValue[]) =>
        reduce(op, values.some(isList) ? flatten(free, values) : values)
    : null;
}
const text =
  (run: (text: string, other: string) => ScalarValue): Run =>
  ([value = '', other = ''], budget) =>
    run(textOf(budget, value), textOf(budget, other));

/** `*`, `?` and `~` as in a spreadsheet. It goes back to the last star only, so its time stays bounded. */
function matcher(pattern: string, budget: Budget) {
  const lower = pattern
    .toLowerCase()
    .replaceAll(/~[^]|\*+/g, (part) => (part.startsWith('*') ? '*' : part));
  const parts = lower.match(/~?[^]/g) ?? [];
  const fits = (part: string | undefined, char: string | undefined) =>
    part === '?' || (part !== '*' && part?.at(-1) === char);
  return (value: ScalarValue): boolean => {
    if (typeof value !== 'string') return false;
    const words = value.toLowerCase();
    let [p, w, star, from] = [0, 0, -1, 0];
    while (w < words.length) {
      charge(budget);
      if (p < parts.length && fits(parts[p], words[w])) [p, w] = [p + 1, w + 1];
      else if (parts[p] === '*') [star, from, p] = [p, w, p + 1];
      else if (star >= 0) [p, from, w] = [star + 1, from + 1, from + 1];
      else return false;
    }
    return p + Number(parts[p] === '*') === parts.length;
  };
}
/** What `COUNTIF` and `SUMIF` look for, such as `">=10"` or `"a*"`. */
function criterion(raw: ScalarValue, budget: Budget) {
  if (typeof raw !== 'string') {
    return (value: ScalarValue) => compareLookup(value, raw) === 0;
  }
  const [, op = '=', rest = ''] =
    /^(>=|<=|<>|!=|>|<|=)?([^]*)$/.exec(raw) ?? [];
  const word = rest.trim().toLowerCase();
  const number = /^0\d+$|[$,]/.test(word) ? null : parseDecimal(word);
  const matches = /[*?~]/.test(rest) && matcher(rest, budget);
  const equals = (value: ScalarValue): boolean => {
    if (rest === '') return value === null || value === '';
    if (matches) return matches(value);
    if (isDecimal(value)) return !!number && compare(value, number) === 0;
    if (typeof value === 'boolean') return word === String(value);
    return (
      typeof value === 'string' && value.toLowerCase() === rest.toLowerCase()
    );
  };
  return (value: ScalarValue): boolean => {
    if (isError(value)) return false;
    if (op === '=') return equals(value);
    if (op === '<>' || op === '!=') return !equals(value);
    const side = number
      ? isDecimal(value) && compare(value, number)
      : typeof value === 'string' && compareLookup(value, rest);
    if (side === false || side === null) return false;
    return (
      (side < 0 && op.startsWith('<')) ||
      (side > 0 && op.startsWith('>')) ||
      (side === 0 && op.length === 2)
    );
  };
}
/** The values of a range in one line. Null when it has both rows and columns. */
function line(value: ScalarValue): readonly ScalarValue[] | null {
  if (!isList(value)) return [value];
  if (value.length === 1 && isList(value[0])) {
    return value[0];
  }
  const cells = value.map((row) => (isList(row) ? row : [row]));
  return cells.every((row) => row.length === 1) ? cells.flat() : null;
}
const whole = (value: ScalarValue | undefined, preset: number) => {
  if (value === undefined || value === null) return preset;
  const number = toDecimal(value);
  const near = number ? toNumber(number) : Number.NaN;
  return Number.isInteger(near) ? near : Number.NaN;
};
/** The place of the first match, or of the nearest value on one side. */
function find(
  list: readonly ScalarValue[],
  isMatch: (value: ScalarValue) => number | null,
  side: number,
  budget: Budget,
  isBackwards = false
): number {
  let best = -1;
  for (let step = 0; step < list.length; step += 1) {
    charge(budget);
    const at = isBackwards ? list.length - 1 - step : step;
    const value = list[at];
    const order = isError(value) ? null : isMatch(value);
    if (order === 0) return at;
    if (order === null || !side || order * side < 0) continue;
    const nearer = best < 0 ? 0 : compareLookup(value, list[best]);
    if (best < 0 || (nearer !== null && nearer * side < 0)) best = at;
  }
  return best;
}
const wanted = (target: ScalarValue, hasPattern: boolean, budget: Budget) => {
  const matches =
    hasPattern && typeof target === 'string' && matcher(target, budget);
  return (value: ScalarValue) => {
    if (matches) return matches(value) ? 0 : null;
    return compareLookup(value, target);
  };
};

const xlookup: Run = (args, budget) => {
  const [target = null, among = null, results = null, other = null] = args;
  const [mode, direction] = [whole(args[4], 0), whole(args[5], 1)];
  const list = line(among);
  const isAcross = isList(among) && isList(among[0]) && among[0].length > 1;
  const grid = (isList(results) ? results : []) as ReadonlyArray<
    readonly ScalarValue[]
  >;
  const rows =
    line(results) ??
    (isAcross ? grid[0].map((_, at) => grid.map((row) => row[at])) : grid);
  if (!list?.length || rows.length !== list.length) return VALUE;
  if (![-1, 0, 1, 2].includes(mode) || Math.abs(direction) !== 1) return VALUE;
  const at = find(
    list,
    wanted(target, mode === 2, budget),
    mode === 2 ? 0 : mode,
    budget,
    direction < 0
  );
  return at < 0 ? (other ?? MISSING) : (rows[at] ?? null);
};
const match: Run = ([target = null, among = null, kind], budget) => {
  const [list, mode] = [line(among), whole(kind, 1)];
  if (![-1, 0, 1].includes(mode)) return VALUE;
  if (!list) return MISSING;
  const isMatch = wanted(
    target,
    mode === 0 && typeof target === 'string' && /[*?~]/.test(target),
    budget
  );
  if (mode === 0) {
    const at = find(list, isMatch, 0, budget);
    return at < 0 ? MISSING : count(at + 1);
  }
  // The list is in order, so the last value before the target is the answer.
  let best = 0;
  for (const [at, value] of list.entries()) {
    charge(budget);
    const order = isError(value) ? null : isMatch(value);
    if (order === null) continue;
    if (order * mode > 0) break;
    best = at + 1;
  }
  return best ? count(best) : MISSING;
};
const index: Run = ([source = null, row, column]) => {
  const [r, c] = [whole(row, 0), column == null ? 0 : whole(column, 0) || -1];
  if (!isList(source) || !(r > 0 && c >= 0)) return VALUE;
  const rows = source.map((cells) => (isList(cells) ? cells : [cells]));
  const width = rows[0]?.length ?? 1;
  if (!c && rows.length === 1) {
    return rows[0][r - 1] ?? (r > width ? REF : null);
  }
  if (!c && width > 1) return VALUE;
  const at = (c || 1) - 1;
  return r > rows.length || at >= width ? REF : (rows[r - 1][at] ?? null);
};
const unique: Run = (args, budget) => {
  const found = new Map<string, ScalarValue>();
  for (const value of flatten(budget, args)) {
    if (isError(value)) return value;
    if (value === null || value === '') continue;
    const key = isDecimal(value)
      ? `d${format(value)}`
      : `${typeof value}${value}`;
    if (!found.has(key)) found.set(key, value);
    if (found.size > MAX_LIST) return BUDGET;
  }
  return [...found.values()];
};
/** The cells of a range, row by row. A cell that holds a list stays one cell. */
function cellsOf(range: ScalarValue, budget: Budget): readonly ScalarValue[] {
  const cells = isList(range) ? range.flat() : [range];
  charge(budget, cells.length);
  return cells;
}
const sumIf: Run = ([among = null, wantedRaw = null, sums], budget) => {
  const list = cellsOf(among, budget);
  const from = sums == null ? list : cellsOf(sums, budget);
  if (from.length !== list.length) return VALUE;
  const fits = criterion(wantedRaw, budget);
  let total = ZERO;
  for (const [at, value] of list.entries()) {
    if (!fits(value)) continue;
    const item = from[at];
    if (isError(item)) return item;
    const number = item === '' ? null : toDecimal(item);
    const sum = number ? add(total, number) : total;
    if (!sum) return BUDGET;
    total = sum;
  }
  return total;
};
const countIf: Run = ([among = null, wantedRaw = null], budget) => {
  const fits = criterion(wantedRaw, budget);
  return count(cellsOf(among, budget).filter(fits).length);
};
/** The payment of a loan. Powers of the rate keep 48 digits, so that 1,200 periods still round right. */
const payment = numeric((rate, periods, present, future, due) => {
  const times = toNumber(periods);
  if (!Number.isInteger(times) || compare(rate, { m: -1, s: 0 }) <= 0) {
    return VALUE;
  }
  if (!times) return DIV;
  if (Math.abs(times) > 1200) return BUDGET;
  if (!isZero(due) && compare(due, ONE) !== 0) return VALUE;
  const scaled = ({ m, s }: DecimalValue) => BigInt(m) * 10n ** BigInt(12 - s);
  const [r, p, f] = [scaled(rate), scaled(present), scaled(future)];
  if (!r) {
    const total = add(present, future);
    return total && quotient(negate(total), periods);
  }
  const guard = 10n ** 48n;
  const near = (value: bigint, by: bigint) =>
    (value * 2n + (value < 0n ? -by : by)) / (by * 2n);
  let factor = guard;
  for (let left = Math.abs(times), base = guard + r * 10n ** 36n; left;) {
    if (left % 2) factor = near(factor * base, guard);
    base = near(base * base, guard);
    left = Math.floor(left / 2);
  }
  const [now, later] = times > 0 ? [factor, guard] : [guard, factor];
  const over = -(p * now + f * later) * r;
  const under = (now - later) * (10n ** 12n + (isZero(due) ? 0n : r));
  if (!under) return DIV;
  return quotient({ m: over, s: 12 }, { m: under, s: 0 });
});
const join: Run = ([list = null, by], budget) =>
  joinText(budget, isList(list) ? list : [list], textOf(budget, by ?? ', '));
const length: Run = ([value = ''], budget) =>
  count(isList(value) ? value.length : textOf(budget, value).length);
const toFixed = (a: DecimalValue, digits = ZERO): ScalarValue => {
  const rounded = roundTiesToAway(a, Math.max(0, toNumber(digits)));
  return rounded && format(rounded, toNumber(digits));
};
/** Whether a list has the name, after both went through `clean`. */
const hasOne =
  (clean: (name: string) => string): Run =>
  ([list = null, name = ''], budget) => {
    const same = clean(textOf(budget, name));
    const isWanted = (item: ScalarValue) =>
      clean(textOf(budget, item)) === same;
    return isList(list) && list.some(isWanted);
  };
const contains: Run = (args, budget) => {
  const [value = '', part = ''] = args;
  const lower = (raw: ScalarValue) => textOf(budget, raw).toLowerCase();
  return isList(value)
    ? value.some((item) => lower(item) === lower(part))
    : lower(value).includes(lower(part));
};
const inFolder = text((path, name) => {
  const [here, there] = [path, name].map((v) => v.replaceAll(/^\/|\/$/g, ''));
  return !there || here === there || !!here?.startsWith(`${there}/`);
});
const ANY = 255;
const TABLE: Readonly<Record<string, readonly [number, number, Run]>> = {
  SUM: [0, ANY, aggregate('sum')],
  AVG: [0, ANY, aggregate('avg')],
  MIN: [0, ANY, aggregate('min')],
  MAX: [0, ANY, aggregate('max')],
  COUNT: [0, ANY, aggregate('count')],
  ROUND: [1, 2, numeric((a, b) => roundTiesToAway(a, b && toNumber(b)))],
  ABS: [1, 1, numeric((a) => (a.m < 0 ? negate(a) : a))],
  FLOOR: [1, 1, numeric((a) => towards(a, 'floor'))],
  CEIL: [1, 1, numeric((a) => towards(a, 'ceil'))],
  MOD: [2, 2, numeric((a, b) => (isZero(b) ? DIV : modulo(a, b)))],
  POWER: [2, 2, numeric(power)],
  SQRT: [1, 1, inexact(Math.sqrt)],
  EXP: [1, 1, inexact(Math.exp)],
  LN: [1, 1, inexact(Math.log)],
  LOG10: [1, 1, inexact(Math.log10)],
  SIN: [1, 1, inexact(Math.sin)],
  COS: [1, 1, inexact(Math.cos)],
  TAN: [1, 1, inexact(Math.tan)],
  CONCAT: [0, ANY, (args, budget) => joinText(budget, flatten(budget, args))],
  JOIN: [1, 2, join],
  LEN: [1, 1, length],
  LOWER: [1, 1, text((a) => a.toLowerCase())],
  UPPER: [1, 1, text((a) => a.toUpperCase())],
  TRIM: [1, 1, text((a) => a.trim())],
  STRING: [1, 1, text((a) => a)],
  NUMBER: [1, 1, numeric((a) => a)],
  TOFIXED: [1, 2, numeric(toFixed)],
  CONTAINS: [2, 2, contains],
  STARTSWITH: [2, 2, text((a, b) => a.startsWith(b))],
  ENDSWITH: [2, 2, text((a, b) => a.endsWith(b))],
  INDEX: [2, 3, index],
  MATCH: [2, 3, match],
  XLOOKUP: [3, 6, xlookup],
  UNIQUE: [1, 1, unique],
  COUNTIF: [2, 2, countIf],
  SUMIF: [2, 3, sumIf],
  PMT: [
    3,
    5,
    ([rate, periods, present, future, due], budget) =>
      payment([rate, periods, present, future ?? ZERO, due ?? ZERO], budget),
  ],
  HASTAG: [2, 2, hasOne((name) => name.replace(/^#/, '').toLowerCase())],
  HASLINK: [2, 2, hasOne((name) => name.toLowerCase())],
  INFOLDER: [2, 2, inFolder],
};
const ALIASES: Readonly<Record<string, string>> = {
  AVERAGE: 'AVG',
  CEILING: 'CEIL',
  LENGTH: 'LEN',
  MEAN: 'AVG',
  POW: 'POWER',
  TOSTRING: 'STRING',
};
export const FUNCTIONS = Object.values(TABLE);
const PLACES = new Map(Object.keys(TABLE).map((name, at) => [name, at]));
for (const [alias, name] of Object.entries(ALIASES)) {
  PLACES.set(alias, PLACES.get(name) as number);
}
/** Where a function is in the table. -1 when there is none with that name. */
export const functionNamed = (name: string) => PLACES.get(name) ?? -1;
export function callFunction(
  at: number,
  args: readonly ScalarValue[],
  budget: Budget
): ScalarValue {
  // An error in an argument is the answer. One inside of a list is up to the function.
  for (const arg of args) if (isError(arg)) return arg;
  return FUNCTIONS[at][2](args, budget);
}
