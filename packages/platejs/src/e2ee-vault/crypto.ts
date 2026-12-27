import { bytesToHex } from '../internal/engine-kit';

export const TEXT_ENCODER = new TextEncoder();
export const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

// RFC 8410 PKCS#8 prefix for 32-byte X25519 private key seed (OID 1.3.101.110)
const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04,
  0x22, 0x04, 0x20,
]);

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Encodes an ordered sequence of strings or byte arrays with big-endian length
 * prefixes so distinct field tuples never collide in domain-separated hashes or AAD.
 */
export function encodeInjectiveFields(
  fields: ReadonlyArray<string | Uint8Array>
): Uint8Array {
  const encoded = fields.map((field) =>
    typeof field === 'string' ? TEXT_ENCODER.encode(field) : field
  );
  let total = 4;
  for (const part of encoded) {
    total += 4 + part.byteLength;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, encoded.length, false);
  let offset = 4;
  for (const part of encoded) {
    view.setUint32(offset, part.byteLength, false);
    offset += 4;
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x80_00;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

const BASE64URL_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlToBytes(input: string): Uint8Array | null {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]*$/.test(input)) {
    return null;
  }
  const rem = input.length % 4;
  if (rem === 1) return null;
  // Reject non-canonical trailing bits in O(1) without re-encoding the full buffer
  if (rem === 2) {
    const lastVal = BASE64URL_CHARS.indexOf(input.at(-1) ?? '');
    if (lastVal === -1 || (lastVal & 0x0f) !== 0) return null;
  } else if (rem === 3) {
    const lastVal = BASE64URL_CHARS.indexOf(input.at(-1) ?? '');
    if (lastVal === -1 || (lastVal & 0x03) !== 0) return null;
  }
  const padded = input + '='.repeat((4 - rem) % 4);
  const b64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function containsBytes(
  haystack: Uint8Array,
  needle: Uint8Array
): boolean {
  const nLen = needle.byteLength;
  if (nLen === 0 || nLen > haystack.byteLength) return false;
  const first = needle[0];
  const limit = haystack.byteLength - nLen;
  for (let i = 0; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    let match = true;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

export function containsBytesAsciiCaseInsensitive(
  haystack: Uint8Array,
  lowerNeedle: Uint8Array
): boolean {
  const nLen = lowerNeedle.byteLength;
  if (nLen === 0 || nLen > haystack.byteLength) return false;
  const limit = haystack.byteLength - nLen;
  for (let i = 0; i <= limit; i++) {
    let match = true;
    for (let j = 0; j < nLen; j++) {
      const b = haystack[i + j];
      const lowerB = b >= 0x41 && b <= 0x5a ? b + 32 : b;
      if (lowerB !== lowerNeedle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  return timingSafeEqualBytes(TEXT_ENCODER.encode(a), TEXT_ENCODER.encode(b));
}

export function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (const byte of bytes) {
    acc |= byte;
  }
  return acc === 0;
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(data));
  return new Uint8Array(digest);
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(data));
}

export async function hkdfDeriveAesGcmKey(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(ikm),
    'HKDF',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      hash: 'SHA-256',
      info: toArrayBuffer(info),
      name: 'HKDF',
      salt: toArrayBuffer(salt),
    },
    baseKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function hkdfDeriveBits(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  bitLength: number
): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(ikm),
    'HKDF',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      hash: 'SHA-256',
      info: toArrayBuffer(info),
      name: 'HKDF',
      salt: toArrayBuffer(salt),
    },
    baseKey,
    bitLength
  );
  return new Uint8Array(bits);
}

export async function importX25519PrivateKeyFromSeed(
  seed: Uint8Array,
  extractable = false
): Promise<CryptoKey> {
  if (seed.byteLength !== 32) {
    throw new Error('X25519 seed must be exactly 32 bytes');
  }
  const pkcs8 = new Uint8Array(X25519_PKCS8_PREFIX.length + 32);
  pkcs8.set(X25519_PKCS8_PREFIX, 0);
  pkcs8.set(seed, X25519_PKCS8_PREFIX.length);
  return crypto.subtle.importKey(
    'pkcs8',
    toArrayBuffer(pkcs8),
    'X25519',
    extractable,
    ['deriveBits']
  );
}

export async function deriveX25519PublicKeyFromSeed(
  seed: Uint8Array
): Promise<string> {
  const extractablePriv = await importX25519PrivateKeyFromSeed(seed, true);
  const jwk = await crypto.subtle.exportKey('jwk', extractablePriv);
  if (typeof jwk.x !== 'string' || base64UrlToBytes(jwk.x)?.byteLength !== 32) {
    throw new Error('Failed to derive X25519 public key');
  }
  return jwk.x;
}

export async function importX25519PublicKey(
  publicKeyB64Url: string
): Promise<CryptoKey | null> {
  const raw = base64UrlToBytes(publicKeyB64Url);
  if (!raw || raw.byteLength !== 32 || isAllZero(raw)) return null;
  try {
    return await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(raw),
      'X25519',
      false,
      []
    );
  } catch {
    return null;
  }
}

async function importEd25519PublicKey(
  publicKeyB64Url: string
): Promise<CryptoKey | null> {
  const raw = base64UrlToBytes(publicKeyB64Url);
  if (!raw || raw.byteLength !== 32) return null;
  try {
    return await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(raw),
      'Ed25519',
      false,
      ['verify']
    );
  } catch {
    return null;
  }
}

export async function signEd25519(
  privateKey: CryptoKey,
  payload: Uint8Array
): Promise<string> {
  const sig = await crypto.subtle.sign(
    'Ed25519',
    privateKey,
    toArrayBuffer(payload)
  );
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function verifyEd25519(
  publicKeyB64Url: string,
  payload: Uint8Array,
  sigB64Url: string
): Promise<boolean> {
  const key = await importEd25519PublicKey(publicKeyB64Url);
  const sig = base64UrlToBytes(sigB64Url);
  if (!key || !sig || sig.byteLength !== 64) return false;
  try {
    return await crypto.subtle.verify(
      'Ed25519',
      key,
      toArrayBuffer(sig),
      toArrayBuffer(payload)
    );
  } catch {
    return false;
  }
}
