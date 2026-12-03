const BASE62_DIGITS =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE62_ZERO = '0';
const BASE62_LAST = 'z';

const SMALLEST_INTEGER = 'A00000000000000000000000000';
const INTEGER_ZERO = 'a0';

const getIntegerLength = (head: string): number => {
  if (head >= 'a' && head <= 'z') {
    return head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  }
  if (head >= 'A' && head <= 'Z') {
    return 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  }

  throw new TypeError(`Invalid fractional index head "${head}".`);
};

const getIntegerPart = (key: string): string => {
  const integerLength = getIntegerLength(key.charAt(0));

  if (integerLength > key.length) {
    throw new TypeError(`Invalid fractional index "${key}".`);
  }

  return key.slice(0, integerLength);
};

const validateInteger = (integer: string): void => {
  if (integer.length !== getIntegerLength(integer.charAt(0))) {
    throw new TypeError(`Invalid fractional index integer part "${integer}".`);
  }
  for (let index = 1; index < integer.length; index += 1) {
    if (!BASE62_DIGITS.includes(integer.charAt(index))) {
      throw new TypeError(
        `Invalid fractional index digit "${integer.charAt(index)}" in "${integer}".`
      );
    }
  }
};

/**
 * Returns whether `value` is a valid base-62 fractional index key ordered by
 * UTF-16 code units (`'0'-'9' < 'A'-'Z' < 'a'-'z'`).
 */
export const isValidFractionalKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length < 2) return false;
  if (value === SMALLEST_INTEGER) return false;

  const head = value.charAt(0);
  let integerLength: number;

  if (head >= 'a' && head <= 'z') {
    integerLength = head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  } else if (head >= 'A' && head <= 'Z') {
    integerLength = 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  } else {
    return false;
  }

  if (value.length < integerLength) return false;

  for (let index = 1; index < value.length; index += 1) {
    if (!BASE62_DIGITS.includes(value.charAt(index))) return false;
  }

  if (value.length > integerLength && value.endsWith(BASE62_ZERO)) {
    return false;
  }

  return true;
};

const assertValidKey = (key: string): void => {
  if (!isValidFractionalKey(key)) {
    throw new TypeError(`Invalid fractional index key "${String(key)}".`);
  }
};

const incrementInteger = (integer: string): string | null => {
  validateInteger(integer);
  const head = integer.charAt(0);
  const digits = integer.slice(1).split('');
  let carry = true;

  for (let index = digits.length - 1; carry && index >= 0; index -= 1) {
    const next = BASE62_DIGITS.indexOf(digits[index] ?? '') + 1;

    if (next === BASE62_DIGITS.length) {
      digits[index] = BASE62_ZERO;
    } else {
      digits[index] = BASE62_DIGITS.charAt(next);
      carry = false;
    }
  }

  if (!carry) return head + digits.join('');
  if (head === 'Z') return INTEGER_ZERO;
  if (head === 'z') return null;

  const nextHead = String.fromCharCode(head.charCodeAt(0) + 1);

  if (nextHead > 'a') {
    digits.push(BASE62_ZERO);
  } else {
    digits.pop();
  }

  return nextHead + digits.join('');
};

const decrementInteger = (integer: string): string | null => {
  validateInteger(integer);
  const head = integer.charAt(0);
  const digits = integer.slice(1).split('');
  let borrow = true;

  for (let index = digits.length - 1; borrow && index >= 0; index -= 1) {
    const next = BASE62_DIGITS.indexOf(digits[index] ?? '') - 1;

    if (next === -1) {
      digits[index] = BASE62_LAST;
    } else {
      digits[index] = BASE62_DIGITS.charAt(next);
      borrow = false;
    }
  }

  if (!borrow) return head + digits.join('');
  if (head === 'a') return `Z${BASE62_LAST}`;
  if (head === 'A') return null;

  const prevHead = String.fromCharCode(head.charCodeAt(0) - 1);

  if (prevHead < 'Z') {
    digits.push(BASE62_LAST);
  } else {
    digits.pop();
  }

  return prevHead + digits.join('');
};

const midpoint = (a: string, b: string | null): string => {
  if (b !== null && a >= b) {
    throw new RangeError(`Fractional index midpoint requires "${a}" < "${b}".`);
  }

  if (b !== null) {
    let prefixLength = 0;

    while ((a[prefixLength] ?? BASE62_ZERO) === b[prefixLength]) {
      prefixLength += 1;
    }
    if (prefixLength > 0) {
      return (
        b.slice(0, prefixLength) +
        midpoint(a.slice(prefixLength), b.slice(prefixLength))
      );
    }
  }

  const digitA = a.length > 0 ? BASE62_DIGITS.indexOf(a.charAt(0)) : 0;
  const digitB =
    b !== null && b.length > 0
      ? BASE62_DIGITS.indexOf(b.charAt(0))
      : BASE62_DIGITS.length;

  if (digitB - digitA > 1) {
    const midDigit = Math.round(0.5 * (digitA + digitB));

    return BASE62_DIGITS.charAt(midDigit);
  }

  if (b !== null && b.length > 1) {
    return b.slice(0, 1);
  }

  return BASE62_DIGITS.charAt(digitA) + midpoint(a.slice(1), null);
};

/**
 * Compare two fractional index keys by exact UTF-16 code-unit order
 * (never locale-sensitive `localeCompare`).
 */
export const compareFractionalKeys = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * Generate a canonical base-62 fractional index key strictly between `before`
 * and `after` (`before < key < after` in UTF-16 code-unit order).
 *
 * Pass `null` for an unbounded side. Throws `RangeError` when `before >= after`
 * (including equal collision keys `before === after`).
 */
export const fractionalKeyBetween = (
  before: string | null,
  after: string | null
): string => {
  if (before !== null) assertValidKey(before);
  if (after !== null) assertValidKey(after);
  if (before !== null && after !== null && before >= after) {
    throw new RangeError(
      `Cannot generate fractional key between "${before}" and "${after}": before must be strictly less than after.`
    );
  }

  if (before === null) {
    if (after === null) return INTEGER_ZERO;

    const afterInt = getIntegerPart(after);
    const afterFrac = after.slice(afterInt.length);

    if (afterInt === SMALLEST_INTEGER) {
      return afterInt + midpoint('', afterFrac);
    }
    if (afterInt < after) {
      return afterInt;
    }

    const prev = decrementInteger(afterInt);

    if (prev === null || prev === SMALLEST_INTEGER) {
      return SMALLEST_INTEGER + midpoint('', null);
    }

    return prev;
  }

  if (after === null) {
    const beforeInt = getIntegerPart(before);
    const beforeFrac = before.slice(beforeInt.length);
    const next = incrementInteger(beforeInt);

    return next ?? beforeInt + midpoint(beforeFrac, null);
  }

  const beforeInt = getIntegerPart(before);
  const beforeFrac = before.slice(beforeInt.length);
  const afterInt = getIntegerPart(after);
  const afterFrac = after.slice(afterInt.length);

  if (beforeInt === afterInt) {
    return beforeInt + midpoint(beforeFrac, afterFrac);
  }

  const next = incrementInteger(beforeInt);

  if (next === null) {
    throw new RangeError(`Cannot increment fractional key "${before}".`);
  }
  if (next < after) return next;

  return beforeInt + midpoint(beforeFrac, null);
};

/**
 * Generate `count` balanced fractional index keys strictly ordered between
 * `before` and `after`.
 */
export const fractionalKeysBetween = (
  before: string | null,
  after: string | null,
  count: number
): readonly string[] => {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(
      `Expected non-negative integer count for fractionalKeysBetween, received ${String(count)}.`
    );
  }
  if (count === 0) return [];
  if (count === 1) return [fractionalKeyBetween(before, after)];

  if (after === null) {
    let cursor = fractionalKeyBetween(before, null);
    const keys = [cursor];

    for (let index = 1; index < count; index += 1) {
      cursor = fractionalKeyBetween(cursor, null);
      keys.push(cursor);
    }

    return keys;
  }

  if (before === null) {
    let cursor = fractionalKeyBetween(null, after);
    const keys = [cursor];

    for (let index = 1; index < count; index += 1) {
      cursor = fractionalKeyBetween(null, cursor);
      keys.push(cursor);
    }

    return keys.reverse();
  }

  const mid = Math.floor(count / 2);
  const pivot = fractionalKeyBetween(before, after);

  return [
    ...fractionalKeysBetween(before, pivot, mid),
    pivot,
    ...fractionalKeysBetween(pivot, after, count - mid - 1),
  ];
};
