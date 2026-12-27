import { sha256HexSync } from '../../internal/edge-crypto';

export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readBlockPlainText(
  node: unknown,
  skip?: (node: Record<string, unknown>, nested: boolean) => boolean,
  nested = false
): string {
  if (!isRecord(node) || skip?.(node, nested)) return '';
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.children)) {
    return node.children
      .map((child) => readBlockPlainText(child, skip, true))
      .join('');
  }

  return '';
}

export function readHeadingLevel(node: unknown): number | null {
  if (!isRecord(node) || typeof node.type !== 'string') return null;
  if (node.type === 'heading' && typeof node.level === 'number') {
    return node.level >= 1 && node.level <= 6 ? node.level : null;
  }
  const match = /^h([1-6])$/.exec(node.type);

  return match ? Number(match[1]) : null;
}

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * UTF-8 safe standard Base64 encoder that never throws InvalidCharacterError on CJK/emoji
 * and never overflows call stacks on large files.
 */
export function encodeUtf8Base64(input: string | Uint8Array): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_CHARS[(triplet >>> 18) & 63],
      BASE64_CHARS[(triplet >>> 12) & 63],
      has1 ? BASE64_CHARS[(triplet >>> 6) & 63] : '=',
      has2 ? BASE64_CHARS[triplet & 63] : '='
    );
  }
  return parts.join('');
}

/**
 * Strict Base64-to-UTF-8 decoder preserving leading BOM and refusing invalid UTF-8 sequences.
 */
export function decodeUtf8Base64Strict(base64: string): string {
  const bytes = decodeBase64ToBytes(base64);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    bytes
  );
}

/** Decodes standard Base64 and rejects malformed lengths, padding and characters. */
export function decodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/[\r\n\t ]+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0) {
    throw new Error('Invalid Base64 length');
  }
  const firstPad = cleaned.indexOf('=');
  if (
    firstPad !== -1 &&
    (firstPad < cleaned.length - 2 ||
      (firstPad === cleaned.length - 2 && cleaned.at(-1) !== '='))
  ) {
    throw new Error('Invalid Base64 padding');
  }
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((cleaned.length / 4) * 3 - padding);
  let outIdx = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(cleaned[i]);
    const c1 = BASE64_CHARS.indexOf(cleaned[i + 1]);
    const ch2 = cleaned[i + 2];
    const ch3 = cleaned[i + 3];
    const c2 = ch2 === '=' ? 0 : BASE64_CHARS.indexOf(ch2);
    const c3 = ch3 === '=' ? 0 : BASE64_CHARS.indexOf(ch3);
    if (
      c0 === -1 ||
      c1 === -1 ||
      (ch2 !== '=' && c2 < 0) ||
      (ch3 !== '=' && c3 < 0)
    ) {
      throw new Error('Invalid Base64 character');
    }
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[outIdx] = (n >>> 16) & 0xff;
    outIdx += 1;
    if (ch2 !== '=') {
      out[outIdx] = (n >>> 8) & 0xff;
      outIdx += 1;
    }
    if (ch3 !== '=') {
      out[outIdx] = n & 0xff;
      outIdx += 1;
    }
  }
  return out;
}

export function isPrototypeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

export function canonicalFields(
  record: Record<string, unknown>,
  encode: (item: unknown) => string,
  include?: (key: string) => boolean
): string[] {
  const keys = Object.keys(record);
  return (include ? keys.filter(include) : keys)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${encode(record[key])}`);
}

/** Serializes migration data with sorted object keys and omitted undefined fields. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  return `{${canonicalFields(obj, canonicalJson, (key) => obj[key] !== undefined).join(',')}}`;
}

export const utf8ByteLength = (text: string): number => {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x8_00) bytes += 2;
    else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
};

export const fnv1aHex8 = (input: string): string => {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

export function digestJson(value: unknown): string {
  return sha256HexSync(canonicalJson(value));
}

export function isTruthyPolicyValue(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return (
      lower === 'true' || lower === 'yes' || lower === 'on' || lower === '1'
    );
  }
  return false;
}

export function isFalsyPolicyValue(value: unknown): boolean {
  if (value === false || value === 0) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return (
      lower === 'false' || lower === 'no' || lower === 'off' || lower === '0'
    );
  }
  return false;
}

export function stripInlineFrontmatterComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (
      ch === '#' &&
      !inSingle &&
      !inDouble &&
      (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')
    ) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

export function unquoteStrictScalar(
  raw: string
): Readonly<{ ok: true; value: string }> | Readonly<{ ok: false }> {
  if (raw.startsWith('"')) {
    if (!raw.endsWith('"') || raw.length < 2) return { ok: false };
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'string'
        ? { ok: true, value: parsed }
        : { ok: false };
    } catch {
      return { ok: false };
    }
  }
  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) return { ok: false };
    return { ok: true, value: raw.slice(1, -1).replaceAll("''", "'") };
  }
  return { ok: true, value: raw };
}
