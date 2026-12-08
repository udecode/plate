import { isPlainObject } from './json';
import { sha256HexSync } from './sha256';

const UTF8_ENCODER = new TextEncoder();
const DID_KEY_PREFIX = 'did:key:z';
const ED25519_MULTICODEC_PREFIX_0 = 0xed;
const ED25519_MULTICODEC_PREFIX_1 = 0x01;
const ED25519_RAW_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
const BASE58_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = (() => {
  const map = new Int16Array(128).fill(-1);

  for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
    map[BASE58_ALPHABET.charCodeAt(i)] = i;
  }

  return map;
})();
const MAX_VERIFIER_KEY_CACHE = 512;

/** W3C `did:key` Ed25519 identifier (`did:key:z6Mk...`). */
export type DidKey = `did:key:z${string}`;

/** Standalone pure-TS WebCrypto Ed25519 signing identity. */
export type SigningIdentity = Readonly<{
  algorithm: 'Ed25519';
  did: DidKey;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  signingPublicKey: string;
}>;

/** Portable JSON JWK serialization of an extractable `SigningIdentity`. */
export type SerializedSigningIdentity = Readonly<{
  algorithm: 'Ed25519';
  did: DidKey;
  privateKeyJwk: JsonWebKey;
  publicKeyJwk: JsonWebKey;
  version: 1;
}>;

/**
 * Structural signing-key shape satisfied by `#7`/`#25` `DeviceIdentity` without
 * introducing a `sync/wire` -> `sync/local` dependency edge.
 */
export type DeviceSigningIdentityLike = Readonly<{
  publicIdentity: Readonly<{
    signingPublicKey: string;
  }>;
  signingKeyPair: CryptoKeyPair;
}>;

/** Accepted signing principal: standalone `SigningIdentity` or `#7`/`#25` `DeviceIdentity`. */
export type SigningInput = DeviceSigningIdentityLike | SigningIdentity;

/** Any identity, public identity, or raw 32-byte Ed25519 public key convertible to a `DidKey`. */
export type DidKeySource =
  | DidKey
  | Readonly<{ signingPublicKey: string }>
  | SigningInput
  | Uint8Array;

const getSubtle = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;

  if (!subtle) {
    throw new Error(
      'WebCrypto (globalThis.crypto.subtle) is unavailable in this runtime.'
    );
  }

  return subtle;
};

/** Copies a byte view into an owned `Uint8Array<ArrayBuffer>` for WebCrypto compatibility. */
export const toCryptoBytes = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const buf = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buf);

  view.set(bytes);

  return view;
};

/** Pure-TS URL-safe base64 encoder (no padding, zero Node `Buffer` dependency). */
export const toBase64Url = (bytes: Uint8Array): string => {
  let binary = '';

  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

/** Strict pure-TS URL-safe base64 decoder; returns `null` on malformed input. */
export const fromBase64Url = (encoded: string): Uint8Array | null => {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]*$/.test(encoded)) {
    return null;
  }
  const mod = encoded.length % 4;

  if (mod === 1) return null;

  const padded =
    encoded.replace(/-/g, '+').replace(/_/g, '/') +
    (mod === 0 ? '' : '='.repeat(4 - mod));

  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }

    return out;
  } catch {
    return null;
  }
};

/** Pure-TS Bitcoin Base58btc encoder. */
const toBase58Btc = (bytes: Uint8Array): string => {
  if (bytes.byteLength === 0) return '';

  let leadingZeros = 0;

  while (leadingZeros < bytes.byteLength && bytes[leadingZeros] === 0) {
    leadingZeros += 1;
  }

  const digits: number[] = [];

  for (let i = leadingZeros; i < bytes.byteLength; i += 1) {
    let carry = bytes[i];

    for (let j = 0; j < digits.length; j += 1) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }

  let out = '1'.repeat(leadingZeros);

  for (let i = digits.length - 1; i >= 0; i -= 1) {
    out += BASE58_ALPHABET[digits[i]];
  }

  return out;
};

/** Strict pure-TS Bitcoin Base58btc decoder; returns `null` on invalid characters. */
const fromBase58Btc = (encoded: string): Uint8Array | null => {
  if (typeof encoded !== 'string' || encoded.length === 0) return null;

  let leadingZeros = 0;

  while (leadingZeros < encoded.length && encoded[leadingZeros] === '1') {
    leadingZeros += 1;
  }

  const bytes: number[] = [];

  for (let i = leadingZeros; i < encoded.length; i += 1) {
    const code = encoded.charCodeAt(i);

    if (code >= 128) return null;
    const digit = BASE58_MAP[code];

    if (digit < 0) return null;
    let carry = digit;

    for (let j = 0; j < bytes.length; j += 1) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const out = new Uint8Array(leadingZeros + bytes.length);

  for (let i = 0; i < bytes.length; i += 1) {
    out[leadingZeros + i] = bytes[bytes.length - 1 - i];
  }

  return out;
};

/** Length-prefixed injective UTF-8 encoding preventing cross-field concatenation collisions. */
export const encodeInjectiveFields = (
  fields: readonly string[]
): Uint8Array<ArrayBuffer> => {
  const encoded = fields.map((field) => UTF8_ENCODER.encode(field));
  let total = 0;

  for (const part of encoded) {
    total += 4 + part.byteLength;
  }

  const buf = new ArrayBuffer(total);
  const view = new Uint8Array(buf);
  const dv = new DataView(buf);
  let offset = 0;

  for (const part of encoded) {
    dv.setUint32(offset, part.byteLength, false);
    offset += 4;
    view.set(part, offset);
    offset += part.byteLength;
  }

  return view;
};

/** Computes lowercase hex SHA-256 digest of raw bytes using WebCrypto when available. */
export const sha256HexBytes = async (bytes: Uint8Array): Promise<string> => {
  const subtle = globalThis.crypto?.subtle;

  if (typeof subtle?.digest !== 'function') {
    return sha256HexSync(bytes);
  }

  const digest = new Uint8Array(
    await subtle.digest('SHA-256', toCryptoBytes(bytes))
  );
  let out = '';

  for (let i = 0; i < digest.byteLength; i += 1) {
    out += digest[i].toString(16).padStart(2, '0');
  }

  return out;
};

/** Generates a cryptographically random base64url nonce (default 16 bytes). */
export const randomNonce = (byteLength = 16): string => {
  const bytes = new Uint8Array(byteLength);

  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error(
      'WebCrypto (globalThis.crypto.getRandomValues) is unavailable in this runtime.'
    );
  }

  return toBase64Url(bytes);
};

const encodeDidKeyFromRawBytes = (rawPublicKey: Uint8Array): DidKey => {
  if (rawPublicKey.byteLength !== ED25519_RAW_PUBLIC_KEY_BYTES) {
    throw new TypeError(
      `Ed25519 public key must be ${ED25519_RAW_PUBLIC_KEY_BYTES} bytes, received ${rawPublicKey.byteLength}.`
    );
  }
  const prefixed = new Uint8Array(2 + ED25519_RAW_PUBLIC_KEY_BYTES);

  prefixed[0] = ED25519_MULTICODEC_PREFIX_0;
  prefixed[1] = ED25519_MULTICODEC_PREFIX_1;
  prefixed.set(rawPublicKey, 2);

  return `${DID_KEY_PREFIX}${toBase58Btc(prefixed)}`;
};

/** Decodes a W3C Ed25519 `did:key` into its raw 32-byte public key, or returns `null`. */
const tryDecodeDidKey = (value: unknown): Uint8Array | null => {
  if (typeof value !== 'string' || !value.startsWith(DID_KEY_PREFIX)) {
    return null;
  }
  const multibasePayload = value.slice(DID_KEY_PREFIX.length);
  const decoded = fromBase58Btc(multibasePayload);

  if (
    !decoded ||
    decoded.byteLength !== 2 + ED25519_RAW_PUBLIC_KEY_BYTES ||
    decoded[0] !== ED25519_MULTICODEC_PREFIX_0 ||
    decoded[1] !== ED25519_MULTICODEC_PREFIX_1
  ) {
    return null;
  }

  // Enforce canonical base58btc encoding (no non-canonical padding/representation).
  if (toBase58Btc(decoded) !== multibasePayload) {
    return null;
  }

  return decoded.slice(2);
};

/** Runtime type guard for a canonical W3C Ed25519 `did:key` (`did:key:z6Mk...`). */
export const isValidDidKey = (value: unknown): value is DidKey =>
  tryDecodeDidKey(value) !== null;

/** Extracts the raw 32-byte Ed25519 public key from a W3C `did:key`. */
export const publicKeyFromDidKey = (did: DidKey): Uint8Array => {
  const raw = tryDecodeDidKey(did);

  if (!raw) {
    throw new TypeError(`Invalid Ed25519 did:key: "${String(did)}".`);
  }

  return raw;
};

/**
 * Derives the canonical W3C Ed25519 `did:key` from a `SigningIdentity`,
 * `#7`/`#25` `DeviceIdentity`, `DevicePublicIdentity`, raw 32-byte public key,
 * or validated `DidKey`.
 */
export const didKeyOf = (input: DidKeySource): DidKey => {
  if (typeof input === 'string') {
    const rawStr: string = input;

    if (!isValidDidKey(rawStr)) {
      throw new TypeError(`Invalid Ed25519 did:key: "${rawStr}".`);
    }

    return rawStr;
  }
  if (input instanceof Uint8Array) {
    return encodeDidKeyFromRawBytes(input);
  }
  if (isPlainObject(input)) {
    if (
      'did' in input &&
      typeof input.did === 'string' &&
      isValidDidKey(input.did)
    ) {
      return input.did;
    }
    if (
      'publicIdentity' in input &&
      isPlainObject(input.publicIdentity) &&
      typeof input.publicIdentity.signingPublicKey === 'string'
    ) {
      const raw = fromBase64Url(input.publicIdentity.signingPublicKey);

      if (!raw || raw.byteLength !== ED25519_RAW_PUBLIC_KEY_BYTES) {
        throw new TypeError('Invalid DeviceIdentity signingPublicKey.');
      }

      return encodeDidKeyFromRawBytes(raw);
    }
    if (
      'signingPublicKey' in input &&
      typeof input.signingPublicKey === 'string'
    ) {
      const raw = fromBase64Url(input.signingPublicKey);

      if (!raw || raw.byteLength !== ED25519_RAW_PUBLIC_KEY_BYTES) {
        throw new TypeError('Invalid signingPublicKey.');
      }

      return encodeDidKeyFromRawBytes(raw);
    }
  }
  throw new TypeError('Unsupported input for didKeyOf().');
};

/** Extracts the WebCrypto Ed25519 private `CryptoKey` from any `SigningInput`. */
const signerPrivateKeyOf = (signer: SigningInput): CryptoKey => {
  if ('privateKey' in signer) {
    return signer.privateKey;
  }

  return signer.signingKeyPair.privateKey;
};

/**
 * Generates a standalone pure-TS WebCrypto Ed25519 `SigningIdentity`.
 * Defaults to `extractable: false` for browser IndexedDB key-pair storage;
 * pass `extractable: true` when serializing with `exportSigningIdentity`.
 */
export const generateSigningIdentity = async (
  options: Readonly<{ extractable?: boolean }> = {}
): Promise<SigningIdentity> => {
  const subtle = getSubtle();
  const extractable = options.extractable ?? false;
  const keyPair = await subtle.generateKey('Ed25519', extractable, [
    'sign',
    'verify',
  ]);
  const raw = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey));
  const did = encodeDidKeyFromRawBytes(raw);

  return Object.freeze({
    algorithm: 'Ed25519' as const,
    did,
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    signingPublicKey: toBase64Url(raw),
  });
};

/** Exports an extractable `SigningIdentity` to portable JSON JWK form. */
export const exportSigningIdentity = async (
  identity: SigningIdentity
): Promise<SerializedSigningIdentity> => {
  const subtle = getSubtle();

  if (!identity.privateKey.extractable) {
    throw new Error(
      'Cannot export a non-extractable SigningIdentity; generate with extractable: true.'
    );
  }
  const [privateKeyJwk, publicKeyJwk] = await Promise.all([
    subtle.exportKey('jwk', identity.privateKey),
    subtle.exportKey('jwk', identity.publicKey),
  ]);

  return Object.freeze({
    algorithm: 'Ed25519' as const,
    did: identity.did,
    privateKeyJwk,
    publicKeyJwk,
    version: 1 as const,
  });
};

/** Reconstructs a `SigningIdentity` from JWK form and verifies keypair agreement. */
export const importSigningIdentity = async (
  serialized: SerializedSigningIdentity,
  options: Readonly<{ extractable?: boolean }> = {}
): Promise<SigningIdentity> => {
  if (
    !isPlainObject(serialized) ||
    serialized.version !== 1 ||
    serialized.algorithm !== 'Ed25519' ||
    !isValidDidKey(serialized.did)
  ) {
    throw new TypeError('Invalid SerializedSigningIdentity payload.');
  }

  const subtle = getSubtle();
  const extractable = options.extractable ?? false;
  const [privateKey, publicKey] = await Promise.all([
    subtle.importKey('jwk', serialized.privateKeyJwk, 'Ed25519', extractable, [
      'sign',
    ]),
    subtle.importKey('jwk', serialized.publicKeyJwk, 'Ed25519', true, [
      'verify',
    ]),
  ]);

  const raw = new Uint8Array(await subtle.exportKey('raw', publicKey));
  const derivedDid = encodeDidKeyFromRawBytes(raw);

  if (derivedDid !== serialized.did) {
    throw new Error(
      'SerializedSigningIdentity did does not match its publicKeyJwk.'
    );
  }

  // Verify private/public keypair agreement before trusting the imported identity.
  const probe = toCryptoBytes(
    UTF8_ENCODER.encode(`did-key-probe\0${derivedDid}`)
  );
  const sig = await subtle.sign('Ed25519', privateKey, probe);
  const ok = await subtle.verify('Ed25519', publicKey, sig, probe);

  if (!ok) {
    throw new Error(
      'SerializedSigningIdentity privateKeyJwk does not match its publicKeyJwk.'
    );
  }

  return Object.freeze({
    algorithm: 'Ed25519' as const,
    did: derivedDid,
    privateKey,
    publicKey,
    signingPublicKey: toBase64Url(raw),
  });
};

const verifierKeyCache = new Map<string, Promise<CryptoKey>>();

const getCachedVerifyKey = (
  cacheKey: string,
  rawBytes: Uint8Array
): Promise<CryptoKey> => {
  const existing = verifierKeyCache.get(cacheKey);

  if (existing) return existing;

  const promise = getSubtle()
    .importKey('raw', toCryptoBytes(rawBytes), 'Ed25519', true, ['verify'])
    .catch((error: unknown) => {
      verifierKeyCache.delete(cacheKey);
      throw error;
    });

  if (verifierKeyCache.size >= MAX_VERIFIER_KEY_CACHE) {
    const oldest = verifierKeyCache.keys().next().value;

    if (oldest !== undefined) verifierKeyCache.delete(oldest);
  }
  verifierKeyCache.set(cacheKey, promise);

  return promise;
};

/** Signs raw bytes with Ed25519 and returns a base64url 64-byte signature. */
export const signEd25519Bytes = async (
  signer: SigningInput,
  payload: Uint8Array<ArrayBuffer>
): Promise<string> => {
  const sig = await getSubtle().sign(
    'Ed25519',
    signerPrivateKeyOf(signer),
    payload
  );

  return toBase64Url(new Uint8Array(sig));
};

/** Verifies a base64url Ed25519 signature against a W3C `did:key`. */
export const verifyEd25519ByDid = async (
  did: DidKey,
  signatureB64: string,
  payload: Uint8Array<ArrayBuffer>
): Promise<boolean> => {
  const pubBytes = tryDecodeDidKey(did);
  const sigBytes = fromBase64Url(signatureB64);

  if (
    !pubBytes ||
    !sigBytes ||
    sigBytes.byteLength !== ED25519_SIGNATURE_BYTES
  ) {
    return false;
  }

  try {
    const key = await getCachedVerifyKey(`did:${did}`, pubBytes);

    return await getSubtle().verify(
      'Ed25519',
      key,
      toCryptoBytes(sigBytes),
      payload
    );
  } catch {
    return false;
  }
};
