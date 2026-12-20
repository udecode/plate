import type { AsyncE2EECipher } from '../wire';

/** Shared UTF-8 `TextEncoder` instance used by local sync crypto helpers. */
export const UTF8_ENCODER =
  /*#__PURE__*/
  new TextEncoder();
/** Shared UTF-8 `TextDecoder` instance used by local sync crypto helpers. */
export const UTF8_DECODER =
  /*#__PURE__*/
  new TextDecoder();

const DOMAIN_AEAD_KEY = 'local-sync-aead-v2';
const DOMAIN_AEAD_SIG = 'local-sync-aead-sig-v2';
const CANONICAL_B64URL_RE = /^[A-Za-z0-9_-]*$/;

const X25519_PKCS8_PREFIX =
  /*#__PURE__*/
  new Uint8Array([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e,
    0x04, 0x22, 0x04, 0x20,
  ]);

const X25519_BASEPOINT_RAW =
  /*#__PURE__*/
  new Uint8Array([
    9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0,
  ]);

let cachedBasepointKeyPromise: Promise<CryptoKey> | null = null;

/** Returns `globalThis.crypto.subtle` or throws if WebCrypto is unavailable. */
export function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto (globalThis.crypto.subtle) is unavailable');
  }
  return subtle;
}

/** Copies a `Uint8Array` into a fresh `ArrayBuffer`-backed byte array. */
export function toBytes(input: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(input.byteLength));
  out.set(input);
  return out;
}

/** Returns true when every byte in the input buffer is zero. */
export function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < bytes.byteLength; i += 1) acc |= bytes[i];
  return acc === 0;
}

/** Encodes raw bytes as an unpadded base64url string. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Strictly decodes canonical unpadded base64url (rejects +, /, =, whitespace). */
export function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> {
  if (
    typeof encoded !== 'string' ||
    !CANONICAL_B64URL_RE.test(encoded) ||
    encoded.length % 4 === 1
  ) {
    throw new Error('Invalid canonical base64url encoding');
  }
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** Encodes string fields with 32-bit length prefixes into injective bytes. */
export function encodeInjectiveFields(
  fields: readonly string[]
): Uint8Array<ArrayBuffer> {
  const encoded = fields.map((f) => UTF8_ENCODER.encode(f));
  let total = 0;
  for (const part of encoded) total += 4 + part.byteLength;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let offset = 0;
  for (const part of encoded) {
    view.setUint32(offset, part.byteLength, false);
    offset += 4;
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

/** Length-prefixed injective string key immune to delimiter collisions. */
export function encodeInjectiveKey(fields: readonly string[]): string {
  let out = '';
  for (const f of fields) out += `${f.length}:${f}|`;
  return out;
}

/** Computes the lowercase hexadecimal SHA-256 digest of raw bytes. */
export async function sha256Hex(
  bytes: Uint8Array<ArrayBuffer>
): Promise<string> {
  const digest = new Uint8Array(await getSubtle().digest('SHA-256', bytes));
  let out = '';
  for (let i = 0; i < digest.byteLength; i += 1) {
    out += digest[i].toString(16).padStart(2, '0');
  }
  return out;
}

/** Computes the SHA-256 hex digest of length-prefixed string fields. */
export function sha256HexFields(fields: readonly string[]): Promise<string> {
  return sha256Hex(encodeInjectiveFields(fields));
}

function getBasepointKey(): Promise<CryptoKey> {
  if (!cachedBasepointKeyPromise) {
    cachedBasepointKeyPromise = getSubtle()
      .importKey(
        'raw',
        toBytes(X25519_BASEPOINT_RAW),
        { name: 'X25519' },
        false,
        []
      )
      .catch((error: unknown) => {
        cachedBasepointKeyPromise = null;
        throw error;
      });
  }
  return cachedBasepointKeyPromise;
}

/**
 * Derives an X25519 key pair deterministically from a 32-byte secret scalar
 * with explicit RFC 7748 clamping and all-zero rejection.
 */
export async function deriveX25519KeyPairFromSecret(
  secret: Uint8Array
): Promise<{
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly publicKeyRaw: string;
}> {
  if (secret.byteLength !== 32) {
    throw new Error('X25519 secret must be 32 bytes');
  }
  if (isAllZero(secret)) {
    throw new Error('X25519 secret cannot be all-zero');
  }
  const clamped = new Uint8Array(32);
  clamped.set(secret);
  clamped[0] &= 248;
  clamped[31] = (clamped[31] & 127) | 64;

  const pkcs8 = new Uint8Array(
    new ArrayBuffer(X25519_PKCS8_PREFIX.length + 32)
  );
  pkcs8.set(X25519_PKCS8_PREFIX, 0);
  pkcs8.set(clamped, X25519_PKCS8_PREFIX.length);

  const subtle = getSubtle();
  const privateKey = await subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'X25519' },
    false,
    ['deriveBits']
  );
  const pubBits = await subtle.deriveBits(
    { name: 'X25519', public: await getBasepointKey() },
    privateKey,
    256
  );
  const pubBytes = new Uint8Array(pubBits);
  if (isAllZero(pubBytes)) {
    throw new Error('Derived X25519 public key is all-zero');
  }
  const publicKey = await subtle.importKey(
    'raw',
    toBytes(pubBytes),
    { name: 'X25519' },
    true,
    []
  );
  return {
    privateKey,
    publicKey,
    publicKeyRaw: toBase64Url(pubBytes),
  };
}

/** Generates an Ed25519 signing key pair with raw base64url public key export. */
export async function generateEd25519KeyPair(): Promise<{
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly publicKeyRaw: string;
}> {
  const subtle = getSubtle();
  const kp = await subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const pubRaw = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    publicKeyRaw: toBase64Url(pubRaw),
  };
}

/** Signs bytes with an Ed25519 private key and returns base64url. */
export async function signEd25519(
  privateKey: CryptoKey,
  data: Uint8Array<ArrayBuffer>
): Promise<string> {
  const sig = await getSubtle().sign('Ed25519', privateKey, data);
  return toBase64Url(new Uint8Array(sig));
}

/** Verifies a base64url Ed25519 signature against raw public key bytes. */
export async function verifyEd25519(
  publicKeyRawB64: string,
  signatureB64: string,
  data: Uint8Array<ArrayBuffer>
): Promise<boolean> {
  try {
    const rawPub = fromBase64Url(publicKeyRawB64);
    const sig = fromBase64Url(signatureB64);
    if (rawPub.byteLength !== 32 || sig.byteLength !== 64) return false;
    const pubKey = await getSubtle().importKey(
      'raw',
      rawPub,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    return await getSubtle().verify('Ed25519', pubKey, sig, data);
  } catch {
    return false;
  }
}

/** Derives key material of requested length using HKDF-SHA-256. */
export async function hkdfExpandBytes(
  secret: Uint8Array,
  info: Uint8Array<ArrayBuffer>,
  byteLength: number,
  salt: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    toBytes(secret),
    'HKDF',
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    { hash: 'SHA-256', info, name: 'HKDF', salt },
    baseKey,
    byteLength * 8
  );
  return new Uint8Array(bits);
}

/** Encrypted AES-GCM envelope payload with salt, IV, and optional signature. */
export interface AeadEnvelopePayload {
  readonly ciphertext: string;
  readonly iv: string;
  readonly salt: string;
  readonly signature?: string;
}

/**
 * Encrypts plaintext with AES-256-GCM using a fresh 128-bit random HKDF salt,
 * strict 96-bit IV, injective AAD, and optional Ed25519 Encrypt-then-Sign.
 */
export async function encryptAeadPayload(
  epochKey: CryptoKey,
  aad: string,
  plaintext: string,
  signingPrivateKey?: CryptoKey
): Promise<AeadEnvelopePayload> {
  const subtle = getSubtle();
  const salt = new Uint8Array(new ArrayBuffer(16));
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const info = encodeInjectiveFields([DOMAIN_AEAD_KEY, aad]);
  const aesKey = await subtle.deriveKey(
    { hash: 'SHA-256', info, name: 'HKDF', salt },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const ct = new Uint8Array(
    await subtle.encrypt(
      { additionalData: info, iv, name: 'AES-GCM' },
      aesKey,
      UTF8_ENCODER.encode(plaintext)
    )
  );
  const ciphertext = toBase64Url(ct);
  const ivB64 = toBase64Url(iv);
  const saltB64 = toBase64Url(salt);
  if (signingPrivateKey) {
    const sigData = encodeInjectiveFields([
      DOMAIN_AEAD_SIG,
      aad,
      saltB64,
      ivB64,
      ciphertext,
    ]);
    const signature = await signEd25519(signingPrivateKey, sigData);
    return { ciphertext, iv: ivB64, salt: saltB64, signature };
  }
  return { ciphertext, iv: ivB64, salt: saltB64 };
}

/**
 * Decrypts AES-256-GCM payload enforcing strict 12-byte IV, 16-byte non-zero salt,
 * and optional Ed25519 Encrypt-then-Sign verification before decryption.
 */
export async function decryptAeadPayload(
  epochKey: CryptoKey,
  aad: string,
  payload: AeadEnvelopePayload,
  expectedSignerPublicKey?: string
): Promise<string> {
  if (
    typeof payload.iv !== 'string' ||
    typeof payload.salt !== 'string' ||
    typeof payload.ciphertext !== 'string'
  ) {
    throw new Error('Invalid AEAD payload fields');
  }
  const iv = fromBase64Url(payload.iv);
  if (iv.byteLength !== 12) {
    throw new Error(`Invalid AES-GCM IV length ${iv.byteLength}; expected 12`);
  }
  const salt = fromBase64Url(payload.salt);
  if (salt.byteLength !== 16 || isAllZero(salt)) {
    throw new Error(
      `Invalid AEAD HKDF salt (length=${salt.byteLength}); expected 16 random bytes`
    );
  }
  if (expectedSignerPublicKey) {
    if (!payload.signature) {
      throw new Error(
        'Missing Ed25519 Encrypt-then-Sign signature on AEAD payload'
      );
    }
    const sigData = encodeInjectiveFields([
      DOMAIN_AEAD_SIG,
      aad,
      payload.salt,
      payload.iv,
      payload.ciphertext,
    ]);
    const ok = await verifyEd25519(
      expectedSignerPublicKey,
      payload.signature,
      sigData
    );
    if (!ok) {
      throw new Error('Invalid Ed25519 signature on AEAD payload');
    }
  }
  const subtle = getSubtle();
  const info = encodeInjectiveFields([DOMAIN_AEAD_KEY, aad]);
  const aesKey = await subtle.deriveKey(
    { hash: 'SHA-256', info, name: 'HKDF', salt },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  const pt = await subtle.decrypt(
    { additionalData: info, iv, name: 'AES-GCM' },
    aesKey,
    fromBase64Url(payload.ciphertext)
  );
  return UTF8_DECODER.decode(pt);
}

/**
 * Wires an epoch CryptoKey (+ optional Ed25519 signing keys) directly to
 * AsyncE2EECipher for transport/outbox wire encryption (`packWireV4Async` / `unpackWireV4Async`).
 */
export function createEpochAeadCipher(
  epochKey: CryptoKey,
  signing?: {
    readonly expectedSignerPublicKey?: string;
    readonly signingPrivateKey?: CryptoKey;
  }
): AsyncE2EECipher {
  return {
    decrypt: async (ciphertext: string, aad: string) => {
      const parsed = JSON.parse(ciphertext) as AeadEnvelopePayload;
      return decryptAeadPayload(
        epochKey,
        aad,
        parsed,
        signing?.expectedSignerPublicKey
      );
    },
    encrypt: async (plaintext: string, aad: string) => {
      const env = await encryptAeadPayload(
        epochKey,
        aad,
        plaintext,
        signing?.signingPrivateKey
      );
      return JSON.stringify(env);
    },
  };
}
