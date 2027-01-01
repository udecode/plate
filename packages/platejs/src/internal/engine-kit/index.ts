export const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
/** Whether a name could reach `Object.prototype` when somebody uses it as a key. */
export const isReserved = (name: string): boolean => RESERVED.has(name);
/** Whether a name is a member of every object, so that a path which names it leaves the data. */
export const isPrototypeKey = (name: string): boolean =>
  name === 'prototype' || name in Object.prototype;
/** Whether text has an ASCII control character, which a reader doesn't see and a browser may drop. */
export const hasControlCharacter = (text: string): boolean =>
  // oxlint-disable-next-line no-control-regex -- these are what it looks for.
  /[\u0000-\u001F\u007F]/.test(text);
/** An edge codec refuses its input. Each caller puts its own prefix in front of `code`. */
export class EdgeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'EdgeError';
    this.code = code;
  }
}
const plainPrototypes = new Set([null, Object.prototype]);
export const isPlainRecord = (x: unknown): x is Record<string, unknown> =>
  isRecord(x) && plainPrototypes.has(Object.getPrototypeOf(x));
export const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
/** Serializes JSON with sorted object keys for deterministic document digests. */
export function canonicalJsonStringify(x: unknown): string {
  if (typeof x === 'bigint' || typeof x === 'function') return 'null';
  return canonicalJson(x, canonicalJsonStringify) ?? 'null';
}
type Encoder = (x: unknown) => string;
export function canonicalJson(x: unknown, encode: Encoder = canonicalJson) {
  if (Array.isArray(x)) return `[${x.map((v) => encode(v)).join(',')}]`;
  if (!isRecord(x)) return JSON.stringify(x);
  const keys = Object.keys(x).filter((key) => x[key] !== undefined);
  const field = (k: string) => `${JSON.stringify(k)}:${encode(x[k])}`;
  return `{${keys.sort().map(field).join(',')}}`;
}
export function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number.parseInt(digits[i], 10);
    if ((digits.length - i) % 2 === 0) digit *= 2;
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}
export function ibanMod97Valid(iban: string): boolean {
  let remainder = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    const value = Number.parseInt(char, 36);
    remainder = (remainder * (value < 10 ? 10 : 100) + value) % 97;
  }
  return remainder === 1;
}
export const SSN_DIGITS = /^(?!000|666|9)\d{3}(?!00)\d{2}(?!0000)\d{4}$/;
