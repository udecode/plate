import type { SectionApprovalRecord } from './approvals-01';

/** Domain separation tag for Ed25519 `did:key`-signed approval records. */
export const APPROVAL_SIGNATURE_DOMAIN = 'approval-signature:v1' as const;

/** W3C `did:key` Ed25519 identifier (`did:key:z6Mk...`). */
export type ApprovalDidKey = `did:key:z${string}`;

/** Cryptographic verification outcome for a signed `SectionApprovalRecord`. */
export type ApprovalSignatureStatus =
  | 'did-mismatch'
  | 'invalid'
  | 'untrusted-did'
  | 'unsigned'
  | 'valid';

/**
 * Structural Ed25519 signing identity satisfied by `SigningIdentity`
 * (`platejs/sync`) and `DeviceIdentity` without adding non-edge dependencies.
 */
export type ApprovalSigningInput =
  | Readonly<{
      did: ApprovalDidKey;
      privateKey: CryptoKey;
    }>
  | Readonly<{
      publicIdentity: Readonly<{ signingPublicKey: string }>;
      signingKeyPair: Readonly<{ privateKey: CryptoKey }>;
    }>;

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

const getSubtle = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;

  if (!subtle) {
    throw new Error(
      'WebCrypto (globalThis.crypto.subtle) is unavailable in this runtime.'
    );
  }

  return subtle;
};

const toCryptoBytes = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const buf = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buf);

  view.set(bytes);

  return view;
};

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = '';

  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};

const fromBase64Url = (encoded: string): Uint8Array | null => {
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

const encodeDidKeyFromRawBytes = (rawPublicKey: Uint8Array): ApprovalDidKey => {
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

  if (toBase58Btc(decoded) !== multibasePayload) {
    return null;
  }

  return decoded.slice(2);
};

/** Returns true when `value` is a canonical W3C Ed25519 `did:key` identifier. */
export function isValidApprovalDidKey(value: unknown): value is ApprovalDidKey {
  return tryDecodeDidKey(value) !== null;
}

const encodeInjectiveFields = (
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

const resolveSigner = (
  signer: ApprovalSigningInput
): Readonly<{ did: ApprovalDidKey; privateKey: CryptoKey }> => {
  if ('did' in signer) {
    const rawDid: string = signer.did;
    if (!isValidApprovalDidKey(rawDid)) {
      throw new RangeError(
        `Signer did must be a valid Ed25519 did:key, received "${rawDid}".`
      );
    }

    return { did: rawDid, privateKey: signer.privateKey };
  }

  const rawKey = fromBase64Url(signer.publicIdentity.signingPublicKey);

  if (!rawKey || rawKey.byteLength !== ED25519_RAW_PUBLIC_KEY_BYTES) {
    throw new RangeError(
      'Device signer publicIdentity.signingPublicKey must decode to a 32-byte Ed25519 public key.'
    );
  }

  return {
    did: encodeDidKeyFromRawBytes(rawKey),
    privateKey: signer.signingKeyPair.privateKey,
  };
};

/**
 * Encodes the canonical length-prefixed payload signed by an approver's `#30` `did:key` Ed25519 key.
 * Self-asserted `approverPrincipals` are intentionally excluded because signed governance
 * resolves role/team ownership solely from trusted verifier inputs.
 */
export function sectionApprovalPayloadBytes(
  record: SectionApprovalRecord
): Uint8Array<ArrayBuffer> {
  if (!isValidApprovalDidKey(record.approverDid)) {
    throw new RangeError(
      'Signed approval requires a valid Ed25519 did:key approverDid.'
    );
  }

  return encodeInjectiveFields([
    APPROVAL_SIGNATURE_DOMAIN,
    record.approvalId,
    record.documentId ?? '',
    record.sectionId,
    record.sectionPath,
    record.matchedPattern ?? '',
    record.contentSha256,
    record.codeownersSha256,
    String(record.hashVersion),
    record.meaning,
    record.approver,
    record.approverDid,
    record.epoch ?? '',
    String(record.signedAt),
  ]);
}

/** Signs a `SectionApprovalRecord` with a `#30` `did:key` Ed25519 signing identity. */
export async function signSectionApproval(
  record: SectionApprovalRecord,
  signer: ApprovalSigningInput
): Promise<SectionApprovalRecord> {
  const { did, privateKey } = resolveSigner(signer);

  if (record.approverDid !== undefined && record.approverDid !== did) {
    throw new RangeError(
      `Approval approverDid (${record.approverDid}) does not match signer DID (${did}).`
    );
  }

  const normalized: SectionApprovalRecord = Object.freeze({
    ...record,
    approverDid: did,
  });
  const payload = sectionApprovalPayloadBytes(normalized);
  const sigBuf = await getSubtle().sign('Ed25519', privateKey, payload);
  const sigBytes = new Uint8Array(sigBuf);

  if (sigBytes.byteLength !== ED25519_SIGNATURE_BYTES) {
    throw new Error(
      `Expected ${ED25519_SIGNATURE_BYTES}-byte Ed25519 signature, received ${sigBytes.byteLength}.`
    );
  }

  return Object.freeze({
    ...normalized,
    signature: toBase64Url(sigBytes),
  });
}

/** Verifies the `#30` `did:key` Ed25519 signature and optional DID/document binding of a `SectionApprovalRecord`. */
export async function verifySectionApproval(
  record: SectionApprovalRecord,
  options?: Readonly<{
    expectedDid?: ApprovalDidKey;
    expectedDocumentId?: string;
    trustedDids?: readonly string[];
  }>
): Promise<ApprovalSignatureStatus> {
  if (!record.signature || !record.approverDid) {
    return 'unsigned';
  }
  const rawPublicKey = tryDecodeDidKey(record.approverDid);
  if (!rawPublicKey) {
    return 'invalid';
  }
  if (
    options?.expectedDocumentId !== undefined &&
    record.documentId !== options.expectedDocumentId
  ) {
    return 'invalid';
  }
  if (
    options?.expectedDid !== undefined &&
    record.approverDid !== options.expectedDid
  ) {
    return 'did-mismatch';
  }
  if (
    options?.trustedDids !== undefined &&
    !options.trustedDids.includes(record.approverDid)
  ) {
    return 'untrusted-did';
  }

  const sigBytes = fromBase64Url(record.signature);
  if (!sigBytes || sigBytes.byteLength !== ED25519_SIGNATURE_BYTES) {
    return 'invalid';
  }

  try {
    const subtle = getSubtle();
    const publicKey = await subtle.importKey(
      'raw',
      toCryptoBytes(rawPublicKey),
      'Ed25519',
      false,
      ['verify']
    );
    const payload = sectionApprovalPayloadBytes(record);
    const valid = await subtle.verify(
      'Ed25519',
      publicKey,
      toCryptoBytes(sigBytes),
      payload
    );

    return valid ? 'valid' : 'invalid';
  } catch {
    return 'invalid';
  }
}
