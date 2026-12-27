import {
  cmpStr,
  createAsyncQueue,
  encodeInjectiveFields,
  UTF8_DECODER,
  UTF8_ENCODER,
} from './utf8';

export { cmpStr, createAsyncQueue, encodeInjectiveFields };

interface AsyncE2EECipher {
  readonly decrypt: (ciphertext: string, aad: string) => Promise<string>;
  readonly encrypt: (plaintext: string, aad: string) => Promise<string>;
}

const DOMAIN_AEAD_KEY = 'local-sync-aead-v2';
const DOMAIN_AEAD_SIG = 'local-sync-aead-sig-v2';
const B64URL_RE = /^[A-Za-z0-9_-]*$/;
const B64URL_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const X25519_PKCS8_PREFIX =
  /*#__PURE__*/
  new Uint8Array([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e,
    0x04, 0x22, 0x04, 0x20,
  ]);

let basepointKeyP: Promise<CryptoKey> | null = null;

export function getSubtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('WebCrypto unavailable');
  return s;
}

export function toBytes(input: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(input.byteLength));
  out.set(input);
  return out;
}

export function randomBytes(len: number): Uint8Array<ArrayBuffer> {
  return globalThis.crypto.getRandomValues(
    new Uint8Array(new ArrayBuffer(len))
  );
}

export function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < bytes.byteLength; i += 1) acc |= bytes[i];
  return acc === 0;
}

/** Encodes raw bytes as an unpadded base64url string. */
export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Strictly decodes canonical unpadded base64url (rejects +, /, =, whitespace, and non-zero trailing bits). */
export function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> {
  if (typeof encoded !== 'string' || !B64URL_RE.test(encoded)) {
    throw new Error('Invalid base64url');
  }
  const rem = encoded.length % 4;
  if (rem === 1) throw new Error('Invalid base64url');
  if (rem === 2) {
    const lastVal = B64URL_CHARS.indexOf(encoded.at(-1) ?? '');
    if (lastVal === -1 || (lastVal & 0x0f) !== 0) {
      throw new Error('Invalid base64url');
    }
  } else if (rem === 3) {
    const lastVal = B64URL_CHARS.indexOf(encoded.at(-1) ?? '');
    if (lastVal === -1 || (lastVal & 0x03) !== 0) {
      throw new Error('Invalid base64url');
    }
  }
  const b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - rem) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function decodeX25519PubKey(encoded: string): Uint8Array<ArrayBuffer> {
  const raw = fromBase64Url(encoded);
  if (raw.byteLength !== 32 || isAllZero(raw)) {
    throw new Error('Invalid X25519 key');
  }
  return raw;
}

export function isValidX25519PubKey(encoded: string): boolean {
  try {
    decodeX25519PubKey(encoded);
    return true;
  } catch {
    return false;
  }
}

/** Creates an Ed25519 payload signer adapter for Eg-walker signed oplogs. */
export function createEd25519EgWalkerSigner(
  privateKey: CryptoKey,
  publicKey: string
): Readonly<{
  publicKey: string;
  sign: (payload: Uint8Array) => Promise<string>;
}> {
  return {
    publicKey,
    sign: (payload) => signEd25519(privateKey, toBytes(payload)),
  };
}

/** Creates an Ed25519 payload verifier adapter for Eg-walker signed oplogs. */
export function createEd25519EgWalkerVerifier(): Readonly<{
  verify: (
    publicKey: string,
    signature: string,
    payload: Uint8Array
  ) => Promise<boolean>;
}> {
  return {
    verify: (publicKey, signature, payload) =>
      verifyEd25519(publicKey, signature, toBytes(payload)),
  };
}

export function decodeAeadParams(
  ivB64: string,
  saltB64: string,
  ctB64: string
): readonly [
  Uint8Array<ArrayBuffer>,
  Uint8Array<ArrayBuffer>,
  Uint8Array<ArrayBuffer>,
] {
  if (
    typeof ivB64 !== 'string' ||
    typeof saltB64 !== 'string' ||
    typeof ctB64 !== 'string'
  ) {
    throw new Error('Invalid AEAD');
  }
  const iv = fromBase64Url(ivB64);
  const salt = fromBase64Url(saltB64);
  const ct = fromBase64Url(ctB64);
  if (iv.byteLength !== 12 || salt.byteLength !== 16 || isAllZero(salt)) {
    throw new Error('Invalid AEAD');
  }
  return [iv, salt, ct];
}

export function encodeInjectiveKey(fields: readonly string[]): string {
  let out = '';
  for (const f of fields) out += `${f.length}:${f}|`;
  return out;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await getSubtle().digest('SHA-256', bytes));
  let out = '';
  for (let i = 0; i < digest.byteLength; i += 1) {
    out += digest[i].toString(16).padStart(2, '0');
  }
  return out;
}

export const sha256HexFields = (fields: readonly string[]): Promise<string> =>
  sha256Hex(encodeInjectiveFields(fields));

function getBasepointKey(): Promise<CryptoKey> {
  if (!basepointKeyP) {
    const bp = new Uint8Array(new ArrayBuffer(32));
    bp[0] = 9;
    basepointKeyP = getSubtle()
      .importKey('raw', bp, { name: 'X25519' }, false, [])
      .catch((error: unknown) => {
        basepointKeyP = null;
        throw error;
      });
  }
  return basepointKeyP;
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
  if (secret.byteLength !== 32 || isAllZero(secret)) {
    throw new Error('Invalid X25519 secret');
  }
  const pLen = X25519_PKCS8_PREFIX.length;
  const pkcs8 = new Uint8Array(new ArrayBuffer(pLen + 32));
  pkcs8.set(X25519_PKCS8_PREFIX);
  pkcs8.set(secret, pLen);
  pkcs8[pLen] &= 248;
  pkcs8[pLen + 31] = (pkcs8[pLen + 31] & 127) | 64;

  const subtle = getSubtle();
  const privateKey = await subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'X25519' },
    false,
    ['deriveBits']
  );
  const pubBytes = new Uint8Array(
    await subtle.deriveBits(
      { name: 'X25519', public: await getBasepointKey() },
      privateKey,
      256
    )
  );
  if (isAllZero(pubBytes)) throw new Error('Zero X25519 pubkey');
  const publicKey = await subtle.importKey(
    'raw',
    toBytes(pubBytes),
    { name: 'X25519' },
    true,
    []
  );
  return { privateKey, publicKey, publicKeyRaw: toBase64Url(pubBytes) };
}

export async function generateKeyPairRaw(
  alg: 'Ed25519' | 'X25519',
  extractable = false
): Promise<readonly [CryptoKeyPair, string]> {
  const subtle = getSubtle();
  const kp = (await subtle.generateKey(
    alg,
    extractable,
    alg === 'Ed25519' ? ['sign', 'verify'] : ['deriveBits']
  )) as CryptoKeyPair;
  return [
    kp,
    toBase64Url(new Uint8Array(await subtle.exportKey('raw', kp.publicKey))),
  ];
}

/** Generates an Ed25519 signing key pair with raw base64url public key export. */
export async function generateEd25519KeyPair(): Promise<{
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly publicKeyRaw: string;
}> {
  const [kp, publicKeyRaw] = await generateKeyPairRaw('Ed25519');
  return { privateKey: kp.privateKey, publicKey: kp.publicKey, publicKeyRaw };
}

export async function signEd25519(
  privateKey: CryptoKey,
  data: Uint8Array<ArrayBuffer>
): Promise<string> {
  return toBase64Url(
    new Uint8Array(await getSubtle().sign('Ed25519', privateKey, data))
  );
}

export async function verifyEd25519(
  publicKeyRawB64: string,
  signatureB64: string,
  data: Uint8Array<ArrayBuffer>
): Promise<boolean> {
  try {
    const rawPub = fromBase64Url(publicKeyRawB64);
    const sig = fromBase64Url(signatureB64);
    if (rawPub.byteLength !== 32 || sig.byteLength !== 64) return false;
    const subtle = getSubtle();
    const pub = await subtle.importKey(
      'raw',
      rawPub,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    return await subtle.verify('Ed25519', pub, sig, data);
  } catch {
    return false;
  }
}

export async function hkdfExpandBytes(
  secret: Uint8Array,
  info: Uint8Array<ArrayBuffer>,
  byteLength: number,
  salt: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = getSubtle();
  const key = await subtle.importKey('raw', toBytes(secret), 'HKDF', false, [
    'deriveBits',
  ]);
  return new Uint8Array(
    await subtle.deriveBits(
      { hash: 'SHA-256', info, name: 'HKDF', salt },
      key,
      byteLength * 8
    )
  );
}

export async function aesGcmHkdf(
  mode: 'decrypt' | 'encrypt',
  baseKey: CryptoKey,
  info: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
  data: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = getSubtle();
  const aesKey =
    baseKey.algorithm.name === 'HKDF'
      ? await subtle.deriveKey(
          { hash: 'SHA-256', info, name: 'HKDF', salt },
          baseKey,
          { length: 256, name: 'AES-GCM' },
          false,
          [mode]
        )
      : baseKey;
  const p = { additionalData: info, iv, name: 'AES-GCM' };
  return new Uint8Array(
    mode === 'encrypt'
      ? await subtle.encrypt(p, aesKey, data)
      : await subtle.decrypt(p, aesKey, data)
  );
}

/** Encrypted AES-GCM envelope payload with salt, IV, and optional signature. */
export interface AeadEnvelopePayload {
  readonly ciphertext: string;
  readonly iv: string;
  readonly salt: string;
  readonly signature?: string;
}

/** Encrypts plaintext with AES-256-GCM, random salt/IV, injective AAD, and optional Ed25519 signature. */
export async function encryptAeadPayload(
  epochKey: CryptoKey,
  aad: string,
  plaintext: string,
  signingPrivateKey?: CryptoKey
): Promise<AeadEnvelopePayload> {
  const salt = randomBytes(16);
  if (isAllZero(salt)) salt[0] = 1;
  const iv = randomBytes(12);
  const ciphertext = toBase64Url(
    await aesGcmHkdf(
      'encrypt',
      epochKey,
      encodeInjectiveFields([DOMAIN_AEAD_KEY, aad]),
      salt,
      iv,
      toBytes(UTF8_ENCODER.encode(plaintext))
    )
  );
  const ivB64 = toBase64Url(iv);
  const saltB64 = toBase64Url(salt);
  if (!signingPrivateKey) return { ciphertext, iv: ivB64, salt: saltB64 };
  const signature = await signEd25519(
    signingPrivateKey,
    encodeInjectiveFields([DOMAIN_AEAD_SIG, aad, saltB64, ivB64, ciphertext])
  );
  return { ciphertext, iv: ivB64, salt: saltB64, signature };
}

/** Decrypts an AES-256-GCM payload enforcing 12-byte IV, 16-byte non-zero salt, and optional Ed25519 signature. */
export async function decryptAeadPayload(
  epochKey: CryptoKey,
  aad: string,
  payload: AeadEnvelopePayload,
  expectedSignerPublicKey?: string
): Promise<string> {
  const [iv, salt, ct] = decodeAeadParams(
    payload.iv,
    payload.salt,
    payload.ciphertext
  );
  if (
    expectedSignerPublicKey &&
    (!payload.signature ||
      !(await verifyEd25519(
        expectedSignerPublicKey,
        payload.signature,
        encodeInjectiveFields([
          DOMAIN_AEAD_SIG,
          aad,
          payload.salt,
          payload.iv,
          payload.ciphertext,
        ])
      )))
  ) {
    throw new Error('Invalid AEAD signature');
  }
  return UTF8_DECODER.decode(
    await aesGcmHkdf(
      'decrypt',
      epochKey,
      encodeInjectiveFields([DOMAIN_AEAD_KEY, aad]),
      salt,
      iv,
      ct
    )
  );
}

/** Wires an epoch CryptoKey and optional Ed25519 signing keys to `AsyncE2EECipher`. */
export function createEpochAeadCipher(
  epochKey: CryptoKey,
  signing?: {
    readonly expectedSignerPublicKey?: string;
    readonly signingPrivateKey?: CryptoKey;
  }
): AsyncE2EECipher {
  return {
    decrypt: (ct, aad) =>
      decryptAeadPayload(
        epochKey,
        aad,
        JSON.parse(ct) as AeadEnvelopePayload,
        signing?.expectedSignerPublicKey
      ),
    encrypt: async (pt, aad) =>
      JSON.stringify(
        await encryptAeadPayload(epochKey, aad, pt, signing?.signingPrivateKey)
      ),
  };
}
