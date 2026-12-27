import { canonicalJson, bytesToHex } from '../../internal/engine-kit';

const SAFE_STARTER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isDisallowedControlCode(code: number): boolean {
  return (
    (code >= 0x00 && code <= 0x08) ||
    code === 0x0b ||
    code === 0x0c ||
    (code >= 0x0e && code <= 0x1f) ||
    code === 0x7f
  );
}

export function hasControlChars(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    if (isDisallowedControlCode(input.charCodeAt(i))) return true;
  }
  return false;
}

export const FORBIDDEN_CLIENT_IDENTITY_KEYS = new Set([
  'actorId',
  'isAdmin',
  'isAgent',
  'ownerPrincipal',
  'principal',
  'role',
  'roles',
  'tenantId',
  'userId',
]);

export function stripControlChars(input: string): string {
  if (!hasControlChars(input)) return input;
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    if (!isDisallowedControlCode(input.charCodeAt(i))) {
      out += input[i];
    }
  }
  return out;
}

/** Strips control characters and bounds thread titles, falling back when empty. */
export function sanitizeStarterThreadTitle(
  value: string,
  fallback = 'New agent thread'
): string {
  const cleaned = stripControlChars(value).replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 96 ? `${cleaned.slice(0, 93)}...` : cleaned;
}

/** Validates tenant, thread, and artifact identifiers against strict path-safe syntax. */
export function validateStarterId(
  value: unknown
):
  | { readonly id: string; readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalid-id' } {
  if (typeof value !== 'string') {
    return { ok: false, reason: 'invalid-id' };
  }
  if (
    value === '.' ||
    value === '..' ||
    value.includes('..') ||
    !SAFE_STARTER_ID_RE.test(value)
  ) {
    return { ok: false, reason: 'invalid-id' };
  }
  return { id: value, ok: true };
}

/** Serializes starter payloads into deterministic key-sorted JSON for digest verification. */
export function canonicalizeStarterJson(value: unknown): string {
  return canonicalJson(value);
}

/** Computes an async Web Crypto SHA-256 hex digest over canonicalized starter payloads. */
export async function computeCanonicalSha256Hex(
  value: unknown
): Promise<string> {
  const bytes = new TextEncoder().encode(
    typeof value === 'string' ? value : canonicalizeStarterJson(value)
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}
