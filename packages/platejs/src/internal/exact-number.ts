/**
 * A number with digits that a double would change, as its shortest text. It crosses JSON, SQLite and a document as it is.
 * Every other number stays a plain `number`, so each value has one form only.
 */
export interface DecimalWire {
  readonly kind: 'decimal';
  readonly value: string;
}
/** Numbers as data holds them. A double stands for its shortest text, and any other number is a `DecimalWire`. */
export type ExactNumber = DecimalWire | number;
/** More than a double of any size needs. */
const MAX_DIGITS = 400;

/** Reads a decimal that comes from JSON. A value with another key is no decimal. */
export const isWire = (value: unknown): value is DecimalWire =>
  typeof value === 'object' &&
  value !== null &&
  (value as DecimalWire).kind === 'decimal' &&
  typeof (value as DecimalWire).value === 'string' &&
  Object.keys(value).length === 2;
export const makeWire = (value: string): DecimalWire =>
  Object.freeze({ kind: 'decimal', value });

/** The one text of a number, without an exponent and without zeros that say nothing. Null when it is no number. */
function plainOf(raw: string): string | null {
  const match = /^([-+]?)(\d*)(?:\.(\d*))?(?:e([-+]?\d{1,4}))?$/i.exec(raw);
  const [, sign, whole = '', rest = '', exp = '0'] = match ?? [];
  const point = whole.length + Number(exp);
  const size = Math.max(point, 0) + Math.max(rest.length - Number(exp), 0);
  if (!(whole || rest) || size > MAX_DIGITS) return null;
  const digits = '0'.repeat(Math.max(-point, 0)) + whole + rest;
  const at = Math.max(point, 0);
  const left = digits.slice(0, at).padEnd(at, '0').replace(/^0+/, '') || '0';
  const right = digits.slice(at).replace(/0+$/, '');
  const text = right ? `${left}.${right}` : left;
  return sign === '-' && text !== '0' ? `-${text}` : text;
}
/** A plain `number` when that keeps every digit. Null when the text is no number, or has too many digits. */
export function exactNumber(raw: string): ExactNumber | null {
  const text = plainOf(raw);
  if (text === null) return null;
  const value = Number(text);
  return plainOf(String(value)) === text ? value : makeWire(text);
}
/** Formats an exact number as a plain decimal string without exponent notation. */
export const textOfNumber = (value: ExactNumber): string =>
  typeof value === 'number' ? (plainOf(String(value)) as string) : value.value;

/** Orders two plain texts by their value. */
function comparePlain(a: string, b: string): number {
  const [isLow, isLower] = [a.startsWith('-'), b.startsWith('-')];
  if (isLow !== isLower) return isLow ? -1 : 1;
  const [x, y] = isLow ? [b.slice(1), a.slice(1)] : [a, b];
  const whole = (text: string) => `${text}.`.indexOf('.');
  return whole(x) - whole(y) || (x < y ? -1 : x > y ? 1 : 0);
}
/** Compares every digit. Two doubles take the fast way. */
export function compareExact(a: ExactNumber, b: ExactNumber): number {
  if (typeof a === 'number' && typeof b === 'number') {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return comparePlain(textOfNumber(a), textOfNumber(b));
}
