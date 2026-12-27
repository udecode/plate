import { sha256HexSync } from '../../internal/edge-crypto';

/** Maximum nesting depth allowed when canonicalizing automation payloads. */
export const MAX_AUTOMATION_JSON_DEPTH = 16;

/** Maximum total object keys permitted in a canonicalized automation payload. */
export const MAX_AUTOMATION_JSON_KEYS = 256;

/** Maximum UTF-8 byte size permitted for canonicalized automation payloads. */
export const MAX_AUTOMATION_JSON_BYTES = 65_536;

const IDENTIFIER_RE = /^[a-z][a-z0-9._:-]{0,127}$/;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export const PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function utf8BytesStrict(input: string): Uint8Array {
  if (hasLoneSurrogate(input)) throw new Error('lone-surrogate');
  return new TextEncoder().encode(input);
}

/** Checks whether a string contains unpaired UTF-16 surrogates that fail strict UTF-8 encoding. */
export function hasLoneSurrogate(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      if (i + 1 >= input.length) return true;
      const next = input.charCodeAt(i + 1);
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

/** Deterministic zero-dependency synchronous SHA-256 hex digest (unique name avoids barrel collisions). */
export function automationSha256HexSync(input: string): string {
  return sha256HexSync(utf8BytesStrict(input));
}

/** Validates safe automation entity identifiers while rejecting prototype keys and control characters. */
export function isValidAutomationIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (PROTOTYPE_KEYS.has(value)) return false;
  return IDENTIFIER_RE.test(value);
}

/** Checks whether a value is a lowercase 64-character hexadecimal SHA-256 digest. */
export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

/** Result of strict JSON canonicalization with depth, key, byte, and surrogate checks. */
export type CanonicalJsonResult =
  | Readonly<{ canonicalJson: string; ok: true }>
  | Readonly<{
      code:
        | 'byte-limit-exceeded'
        | 'cycle-detected'
        | 'depth-exceeded'
        | 'invalid-number'
        | 'key-limit-exceeded'
        | 'lone-surrogate'
        | 'prototype-key'
        | 'unsupported-type';
      detail: string;
      ok: false;
    }>;

/** Produces deterministic key-sorted JSON while rejecting lone surrogates, prototype keys, and oversized payloads. */
export function canonicalAutomationJson(
  value: unknown,
  options?: Readonly<{
    maxBytes?: number;
    maxDepth?: number;
    maxKeys?: number;
  }>
): CanonicalJsonResult {
  const maxDepth = options?.maxDepth ?? MAX_AUTOMATION_JSON_DEPTH;
  const maxKeys = options?.maxKeys ?? MAX_AUTOMATION_JSON_KEYS;
  const maxBytes = options?.maxBytes ?? MAX_AUTOMATION_JSON_BYTES;
  let totalKeys = 0;
  const active = new Set<object>();

  const serialize = (node: unknown, depth: number): CanonicalJsonResult => {
    if (depth > maxDepth) {
      return {
        code: 'depth-exceeded',
        detail: `JSON depth exceeded maximum of ${maxDepth}.`,
        ok: false,
      };
    }
    if (node === null) {
      return { canonicalJson: 'null', ok: true };
    }
    if (typeof node === 'boolean') {
      return { canonicalJson: node ? 'true' : 'false', ok: true };
    }
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) {
        return {
          code: 'invalid-number',
          detail: 'Non-finite numbers (NaN/Infinity) are rejected.',
          ok: false,
        };
      }
      return {
        canonicalJson: Object.is(node, -0) ? '0' : JSON.stringify(node),
        ok: true,
      };
    }
    if (typeof node === 'string') {
      if (hasLoneSurrogate(node)) {
        return {
          code: 'lone-surrogate',
          detail: 'Unpaired UTF-16 surrogates are rejected.',
          ok: false,
        };
      }
      return { canonicalJson: JSON.stringify(node), ok: true };
    }
    if (typeof node !== 'object') {
      return {
        code: 'unsupported-type',
        detail: `Unsupported JSON value type: ${typeof node}.`,
        ok: false,
      };
    }
    if (active.has(node)) {
      return {
        code: 'cycle-detected',
        detail: 'Cyclic structures are rejected.',
        ok: false,
      };
    }
    active.add(node);
    try {
      if (Array.isArray(node)) {
        const parts: string[] = [];
        for (const item of node) {
          if (item === undefined) {
            return {
              code: 'unsupported-type',
              detail: 'Undefined array elements are rejected.',
              ok: false,
            };
          }
          const res = serialize(item, depth + 1);
          if (!res.ok) return res;
          parts.push(res.canonicalJson);
        }
        return { canonicalJson: `[${parts.join(',')}]`, ok: true };
      }

      const proto = Object.getPrototypeOf(node);
      if (proto !== Object.prototype && proto !== null) {
        return {
          code: 'unsupported-type',
          detail: 'Only plain JSON objects are permitted.',
          ok: false,
        };
      }

      const keys = Object.keys(node).sort();
      const parts: string[] = [];
      for (const key of keys) {
        if (PROTOTYPE_KEYS.has(key)) {
          return {
            code: 'prototype-key',
            detail: `Forbidden key "${key}" rejected.`,
            ok: false,
          };
        }
        if (hasLoneSurrogate(key)) {
          return {
            code: 'lone-surrogate',
            detail: 'Unpaired UTF-16 surrogate in object key rejected.',
            ok: false,
          };
        }
        const val = (node as Record<string, unknown>)[key];
        if (val === undefined) continue;
        totalKeys += 1;
        if (totalKeys > maxKeys) {
          return {
            code: 'key-limit-exceeded',
            detail: `JSON key count exceeded maximum of ${maxKeys}.`,
            ok: false,
          };
        }
        const res = serialize(val, depth + 1);
        if (!res.ok) return res;
        parts.push(`${JSON.stringify(key)}:${res.canonicalJson}`);
      }
      return { canonicalJson: `{${parts.join(',')}}`, ok: true };
    } finally {
      active.delete(node);
    }
  };

  const result = serialize(value, 0);
  if (!result.ok) return result;
  const byteLength = utf8BytesStrict(result.canonicalJson).length;
  if (byteLength > maxBytes) {
    return {
      code: 'byte-limit-exceeded',
      detail: `Serialized payload (${byteLength} bytes) exceeded maximum of ${maxBytes} bytes.`,
      ok: false,
    };
  }
  return result;
}

/** Hashes canonicalized tool arguments to bind human approvals to exact call inputs. */
export function computeToolArgumentsDigestSha256(
  args: unknown
):
  | Readonly<{ canonicalJson: string; digestSha256: string; ok: true }>
  | Readonly<{ code: string; detail: string; ok: false }> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return {
      code: 'invalid-arguments-root',
      detail: 'Tool arguments must be a plain JSON object.',
      ok: false,
    };
  }
  const canonical = canonicalAutomationJson(args);
  if (!canonical.ok) return canonical;
  return {
    canonicalJson: canonical.canonicalJson,
    digestSha256: automationSha256HexSync(canonical.canonicalJson),
    ok: true,
  };
}
