import type { DecimalValue } from './contract';

/** DECIMAL(38, 12): results keep 12 digits after the point and 26 before it. A tie rounds away from zero. */
const SCALE = 12;
const MAX_WHOLE = 26;
/** 10 ** 22 is the last power of ten that a double holds exactly. */
const POW = Array.from({ length: 23 }, (_, i) => Number(`1e${i}`));
const big = (exp: number): bigint => 10n ** BigInt(exp);
export const ZERO: DecimalValue = { m: 0, s: 0 };

/** Null when the number needs more than 26 digits before the point. */
function fromBig(m: bigint, s: number): DecimalValue | null {
  const abs = m < 0n ? -m : m;
  if (abs >= big(MAX_WHOLE + s)) return null;
  return abs <= 9_007_199_254_740_991n ? { m: Number(m), s } : { m, s };
}
/** `m / 10 ** drop`, rounded to an integer. A tie goes away from zero. */
function shrink(m: number | bigint, drop: number): number | bigint {
  if (typeof m === 'number' && drop < POW.length) {
    const unit = POW[drop];
    const rest = m % unit;
    const whole = (m - rest) / unit;
    if (Math.abs(rest) * 2 < unit) return whole + 0;
    return m < 0 ? whole - 1 : whole + 1;
  }
  return divide(BigInt(m), big(drop));
}
/** Rounds the quotient of two integers. A tie goes away from zero. */
function divide(a: bigint, b: bigint): bigint {
  const isNegative = a < 0n !== b < 0n;
  const [over, under] = [a < 0n ? -a : a, b < 0n ? -b : b];
  const whole = over / under + ((over % under) * 2n >= under ? 1n : 0n);
  return isNegative ? -whole : whole;
}
/** Keeps at most 12 digits after the point. */
function settle(m: number | bigint, s: number): DecimalValue | null {
  const [kept, scale] = s > SCALE ? [shrink(m, s - SCALE), SCALE] : [m, s];
  return typeof kept === 'number' && Number.isSafeInteger(kept)
    ? { m: kept + 0, s: scale }
    : fromBig(BigInt(kept), scale);
}

/**
 * Both numbers at one scale. A product past 2^53 - 1 rounds to 2^53 or more, so the check on the result is enough.
 * Undefined when they need BigInt.
 */
const lift = (a: DecimalValue, s: number): number | undefined => {
  if (typeof a.m !== 'number') return undefined;
  const m = s === a.s ? a.m : a.m * POW[s - a.s];
  return Number.isSafeInteger(m) ? m : undefined;
};
const liftBig = (a: DecimalValue, s: number) => BigInt(a.m) * big(s - a.s);

export function add(a: DecimalValue, b: DecimalValue): DecimalValue | null {
  const s = a.s > b.s ? a.s : b.s;
  const [x, y] = [lift(a, s), lift(b, s)];
  if (x !== undefined && y !== undefined) {
    const m = x + y;
    if (Number.isSafeInteger(m)) return { m, s };
  }
  return fromBig(liftBig(a, s) + liftBig(b, s), s);
}
export const negate = (a: DecimalValue): DecimalValue =>
  typeof a.m === 'number' ? { m: 0 - a.m, s: a.s } : { m: -a.m, s: a.s };
export const subtract = (a: DecimalValue, b: DecimalValue) => add(a, negate(b));
export function multiply(
  a: DecimalValue,
  b: DecimalValue
): DecimalValue | null {
  const s = a.s + b.s;
  if (typeof a.m === 'number' && typeof b.m === 'number') {
    const m = a.m * b.m;
    if (Number.isSafeInteger(m)) return settle(m, s);
  }
  return settle(BigInt(a.m) * BigInt(b.m), s);
}
export const isZero = (a: DecimalValue): boolean => a.m === 0 || a.m === 0n;
/** Null for a division by zero as well. Check `isZero` first to tell the two apart. */
export function quotient(
  a: DecimalValue,
  b: DecimalValue
): DecimalValue | null {
  if (isZero(b)) return null;
  if (typeof a.m === 'number' && typeof b.m === 'number') {
    const s = a.s - b.s;
    if (a.m % b.m === 0 && s >= 0) return settle(a.m / b.m, s);
    const over = s <= SCALE ? a.m * (POW[SCALE - s] ?? Infinity) : Infinity;
    if (Number.isSafeInteger(over)) {
      const rest = over % b.m;
      const whole = (over - rest) / b.m;
      const isTie = Math.abs(rest) * 2 >= Math.abs(b.m);
      const away = over < 0 === b.m < 0 ? 1 : -1;
      return trim({ m: isTie ? whole + away : whole, s: SCALE });
    }
  }
  // The digits of `a / b` at 12 after the point.
  const up = SCALE + b.s - a.s;
  const over = BigInt(a.m) * (up > 0 ? big(up) : 1n);
  const under = BigInt(b.m) * (up < 0 ? big(-up) : 1n);
  return trim(fromBig(divide(over, under), SCALE));
}
/** The remainder has the sign of the divisor, as in a spreadsheet. */
export function modulo(a: DecimalValue, b: DecimalValue): DecimalValue | null {
  if (isZero(b)) return null;
  const s = a.s > b.s ? a.s : b.s;
  const [x, y] = [liftBig(a, s), liftBig(b, s)];
  const rest = x % y;
  return fromBig(rest !== 0n && rest < 0n !== y < 0n ? rest + y : rest, s);
}
export function compare(a: DecimalValue, b: DecimalValue): number {
  const s = a.s > b.s ? a.s : b.s;
  const [x, y] = [lift(a, s), lift(b, s)];
  if (x !== undefined && y !== undefined) return x < y ? -1 : x > y ? 1 : 0;
  const [p, q] = [liftBig(a, s), liftBig(b, s)];
  return p < q ? -1 : p > q ? 1 : 0;
}
/** Rounds to `digits` after the point, or before it when negative. A tie goes away from zero: -2.5 gives -3. */
export function roundTiesToAway(
  a: DecimalValue,
  digits = 0
): DecimalValue | null {
  const to = Math.max(-MAX_WHOLE, Math.min(SCALE, Math.trunc(digits)));
  if (to >= a.s) return a;
  const m = shrink(a.m, a.s - to);
  return to >= 0 ? settle(m, to) : settle(BigInt(m) * big(-to), 0);
}
/** The nearest integer on one side. */
export function towards(a: DecimalValue, side: 'ceil' | 'floor') {
  if (a.s === 0) return a;
  const unit = big(a.s);
  const m = BigInt(a.m);
  const whole = m / unit;
  if (m % unit === 0n) return fromBig(whole, 0);
  if (side === 'floor') return fromBig(m < 0n ? whole - 1n : whole, 0);
  return fromBig(m < 0n ? whole : whole + 1n, 0);
}
function trim(a: DecimalValue | null): DecimalValue | null {
  if (!a) return a;
  let { m, s } = a;
  if (typeof m === 'number') {
    for (; s > 0 && m % 10 === 0; s -= 1) m /= 10;
    return { m: m + 0, s };
  }
  for (; s > 0 && m % 10n === 0n; s -= 1) m /= 10n;
  return fromBig(m, s);
}

/** The shortest text, or one with exactly `digits` after the point. */
export function format(a: DecimalValue, digits?: number): string {
  if (digits === undefined && a.s === 0) return String(a.m);
  const fixed =
    digits === undefined
      ? undefined
      : Math.max(0, Math.min(SCALE, Math.trunc(digits)));
  const kept = fixed === undefined ? a : roundTiesToAway(a, fixed);
  if (!kept) throw new RangeError('Over 26 digits');
  const { m, s } = kept;
  const raw = String(m);
  const isNegative = raw.startsWith('-');
  const text = (isNegative ? raw.slice(1) : raw).padStart(s + 1, '0');
  const whole = text.slice(0, text.length - s);
  let rest = text.slice(text.length - s);
  if (fixed === undefined) {
    let end = rest.length;
    while (end > 0 && rest.charCodeAt(end - 1) === 48) end -= 1;
    rest = rest.slice(0, end);
  } else rest = rest.padEnd(fixed, '0');
  return `${isNegative ? '-' : ''}${whole}${rest && `.${rest}`}`;
}

const NUMBER =
  /^([+-]?)\s*\$?\s*([+-]?)\s*(\d*|\d{1,3}(?:,\d{3})+(?!.*e))(?:\.(\d*))?(?:e([+-]?\d{1,3}))?$/i;
/** Reads a number as people write it, such as `1e5` or `-$1,250.50`. Null when it is none, or too large. */
export function parseDecimal(raw: string): DecimalValue | null {
  const text = raw.trim();
  const match = text.length > 64 ? null : NUMBER.exec(text);
  if (!match) return null;
  const [, outer, inner, whole = '', rest = '', exp = '0'] = match;
  const digits = whole.replaceAll(',', '') + rest;
  const power = Number(exp);
  if (!digits || (outer && inner) || Math.abs(power) > 30) return null;
  const s = rest.length - power;
  const signed = BigInt(outer === '-' || inner === '-' ? `-${digits}` : digits);
  if (s < 0) return fromBig(signed * big(-s), 0);
  if (s <= SCALE) return trim(fromBig(signed, s));
  return trim(fromBig(divide(signed, big(s - SCALE)), SCALE));
}
/** Null for NaN, for an infinity, and past 26 digits. What is too small for 12 digits is zero. */
export function fromNumber(value: number): DecimalValue | null {
  if (Number.isSafeInteger(value)) return { m: value + 0, s: 0 };
  if (!Number.isFinite(value)) return null;
  if (Math.abs(value) < 1e-13) return ZERO;
  // With 15 digits or fewer, the decimal that gives the double back is the one that people wrote.
  for (let s = 1; s <= 6; s += 1) {
    const m = Math.round(value * POW[s]);
    if (Math.abs(m) > 1e15) break;
    if (m / POW[s] === value) return { m, s };
  }
  return parseDecimal(String(value));
}
/** The nearest double. */
export const toNumber = ({ m, s }: DecimalValue): number =>
  typeof m === 'number' ? m / POW[s] : Number(format({ m, s }));
/** `m / 10 ** s` with at most 12 digits after the point, for a caller that did its own arithmetic. */
export const decimalOf = (m: bigint, s: number): DecimalValue | null =>
  trim(settle(m, s));
