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
  /** Tells problems apart that share a code. */
  readonly detail?: string;
  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.name = 'EdgeError';
    this.code = code;
    this.detail = detail;
  }
}
export const isPlainRecord = (x: unknown): x is Record<string, unknown> => {
  const proto: unknown = isRecord(x) ? Object.getPrototypeOf(x) : undefined;
  return proto === null || proto === Object.prototype;
};
/** Orders text by its UTF-16 units, so that no locale changes a digest. */
export const compareStrings = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;
export const utf8ByteLength = (text: string): number =>
  new TextEncoder().encode(text).length;
/** A short name for a text. Two texts can share it, so it proves nothing. */
export function fnv1aHex8(input: string): string {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(i), 0x01_00_01_93);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
/** Copies JSON without the keys that could reach a prototype. */
export function cloneJson<T>(value: T): T;
export function cloneJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => cloneJson(item));
  if (!isRecord(value)) return value;
  const kept = Object.entries(value).filter(([key]) => !isReserved(key));
  return Object.fromEntries(kept.map(([key, item]) => [key, cloneJson(item)]));
}
/** Cleans a path that somebody typed. It can't leave its folder, but it can be empty. */
export const cleanPath = (path: string): string =>
  path
    .split(/[/\\]/)
    .filter((name) => name && name !== '.' && name !== '..')
    .join('/');
/** The text of a node and of everything below it. */
export function readBlockPlainText(
  node: unknown,
  skip?: (node: Record<string, unknown>, nested: boolean) => boolean,
  nested = false
): string {
  if (!isRecord(node) || skip?.(node, nested)) return '';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.children)) return '';
  return node.children
    .map((child) => readBlockPlainText(child, skip, true))
    .join('');
}
/** The level of a `heading` block or of an `h1` to `h6` block. */
export function readHeadingLevel(node: unknown): number | null {
  if (!isRecord(node) || typeof node.type !== 'string') return null;
  const isHeading = node.type === 'heading' && typeof node.level === 'number';
  const level = isHeading
    ? Number(node.level)
    : Number(/^h([1-6])$/.exec(node.type)?.[1]);
  return level >= 1 && level <= 6 ? level : null;
}
export const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
/** Serializes JSON with sorted object keys for deterministic document digests. */
export function canonicalJsonStringify(x: unknown): string {
  if (typeof x === 'bigint' || typeof x === 'function') return 'null';
  return canonicalJson(x, canonicalJsonStringify) ?? 'null';
}
type Encoder = (x: unknown) => string;
/** `"key":value` for every key that stays, in the order of the keys. */
export const canonicalFields = (
  record: Record<string, unknown>,
  encode: Encoder,
  isKept: (key: string) => boolean = () => true
): string[] =>
  Object.keys(record)
    .filter((key) => isKept(key))
    .sort()
    .map((key) => `${JSON.stringify(key)}:${encode(record[key])}`);
/** Serializes JSON with sorted object keys and without undefined fields. */
export function canonicalJson(x: unknown, encode: Encoder = canonicalJson) {
  if (Array.isArray(x)) return `[${x.map((v) => encode(v)).join(',')}]`;
  if (!isRecord(x)) return JSON.stringify(x);
  const isKept = (key: string) => x[key] !== undefined;
  return `{${canonicalFields(x, encode, isKept).join(',')}}`;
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
