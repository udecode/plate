import { isPlainObject } from '../wire/json';
import {
  formatOpId,
  isValidPeerId,
  normalizeVersionVector,
  parsePeerId,
  type VersionVector,
  versionVectorGet,
} from './coordinates';
import { LocalSyncError } from './errors';

declare const keyEpochIdBrand: unique symbol;

/** Content-addressed SHA-256 hex digest identifying one signed `KeyEpochRecord`. */
export type KeyEpochId = string & { readonly [keyEpochIdBrand]: true };

const KEY_EPOCH_ID_PATTERN = /^[0-9a-f]{64}$/;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const DOMAIN_EPOCH_ID = 'local-sync-e2ee-v1:epoch-id\u0000';
const DOMAIN_EPOCH_SIG = 'local-sync-e2ee-v1:epoch-sig\u0000';
const DOMAIN_ENVELOPE_KEY = 'local-sync-e2ee-v1:envelope-key';
const DOMAIN_ENVELOPE_AAD = 'local-sync-e2ee-v1:envelope-aad';
const DOMAIN_ENVELOPE_SIG = 'local-sync-e2ee-v1:envelope-sig\u0000';
const DOMAIN_WRAP_KEY = 'local-sync-e2ee-v1:wrap-key';
const DOMAIN_SUBKEY = 'local-sync-e2ee-v1:subkey\u0000';

/** Runtime type guard for branded content-addressed `KeyEpochId`. */
export const isValidKeyEpochId = (value: unknown): value is KeyEpochId =>
  typeof value === 'string' && KEY_EPOCH_ID_PATTERN.test(value);

/** Parses and validates a 64-char lowercase hex `KeyEpochId`, or returns `null`. */
export const parseKeyEpochId = (value: string): KeyEpochId | null =>
  isValidKeyEpochId(value) ? value : null;

const getSubtle = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;

  if (!subtle) {
    throw new LocalSyncError(
      'unsupported-crypto',
      'WebCrypto (globalThis.crypto.subtle) is unavailable in this runtime.'
    );
  }

  return subtle;
};

const wrapUnsupportedCrypto = (error: unknown, operation: string): never => {
  if (error instanceof LocalSyncError) throw error;
  if (
    error instanceof Error &&
    (error.name === 'NotSupportedError' ||
      error.message.toLowerCase().includes('unrecognized algorithm') ||
      error.message.toLowerCase().includes('not supported'))
  ) {
    throw new LocalSyncError(
      'unsupported-crypto',
      `WebCrypto ${operation} (Ed25519/X25519/HKDF/AES-GCM) is unsupported in this runtime: ${error.message}`
    );
  }
  throw error;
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

/** Copy into an owned `ArrayBuffer`-backed `Uint8Array` for WebCrypto strictness. */
const toCryptoBytes = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const buf = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buf);

  view.set(bytes);

  return view;
};

/** Canonical deterministic JSON serialization with sorted keys. */
export const canonicalJsonString = (value: unknown): string => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new LocalSyncError(
        'invalid-payload',
        'Canonical JSON cannot encode non-finite numbers.'
      );
    }

    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonString(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Readonly<Record<string, unknown>>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];

    for (const key of keys) {
      const v = record[key];

      if (v === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJsonString(v)}`);
    }

    return `{${parts.join(',')}}`;
  }

  throw new LocalSyncError(
    'invalid-payload',
    `Unsupported canonical JSON value type: ${typeof value}`
  );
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

/** Computes lowercase hex SHA-256 digest of raw bytes. */
export const sha256HexBytes = async (bytes: Uint8Array): Promise<string> => {
  const digest = new Uint8Array(
    await getSubtle().digest('SHA-256', toCryptoBytes(bytes))
  );
  let out = '';

  for (let i = 0; i < digest.byteLength; i += 1) {
    out += digest[i].toString(16).padStart(2, '0');
  }

  return out;
};

/** Computes lowercase hex SHA-256 digest of a UTF-8 string. */
export const sha256Hex = (text: string): Promise<string> =>
  sha256HexBytes(UTF8_ENCODER.encode(text));

/** Member role inside an E2EE `KeyEpochRecord`. */
export type E2eeMemberRole = 'admin' | 'edit' | 'read';

/** Portable public cryptographic identity for one device. */
export type DevicePublicIdentity = Readonly<{
  agreementPublicKey: string;
  algorithm: 'ed25519-x25519';
  deviceId: string;
  signingPublicKey: string;
}>;

/** Live device cryptographic identity holding WebCrypto Ed25519 and X25519 key pairs. */
export type DeviceIdentity = Readonly<{
  agreementKeyPair: CryptoKeyPair;
  readonly deviceId: string;
  readonly publicIdentity: DevicePublicIdentity;
  signingKeyPair: CryptoKeyPair;
}>;

/** Portable JSON-serializable snapshot of an extractable `DeviceIdentity`. */
export type SerializedDeviceIdentity = Readonly<{
  agreementPrivateKeyJwk: JsonWebKey;
  agreementPublicKeyJwk: JsonWebKey;
  algorithm: 'ed25519-x25519';
  deviceId: string;
  signingPrivateKeyJwk: JsonWebKey;
  signingPublicKeyJwk: JsonWebKey;
  version: 1;
}>;

const randomDeviceId = (): string => {
  const bytes = new Uint8Array(12);

  crypto.getRandomValues(bytes);

  return `dev-${toBase64Url(bytes)}`;
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/**
 * Generates a pure-TS WebCrypto Ed25519 + X25519 `DeviceIdentity`.
 * Defaults to `extractable: false` (non-extractable private keys suitable for browser
 * IndexedDB structured-clone storage); pass `extractable: true` when using `exportDeviceIdentity`.
 */
export const generateDeviceIdentity = async (
  options: Readonly<{ deviceId?: string; extractable?: boolean }> = {}
): Promise<DeviceIdentity> => {
  const subtle = getSubtle();
  const deviceId = options.deviceId ?? randomDeviceId();

  if (!isNonEmptyString(deviceId)) {
    throw new LocalSyncError(
      'invalid-key',
      'deviceId must be a non-empty string.'
    );
  }
  const extractable = options.extractable ?? false;

  try {
    const [signingKeyPair, agreementKeyPair] = await Promise.all([
      subtle.generateKey('Ed25519', extractable, ['sign', 'verify']),
      subtle.generateKey('X25519', extractable, ['deriveBits']),
    ]);

    const [signingRaw, agreementRaw] = await Promise.all([
      subtle.exportKey('raw', signingKeyPair.publicKey),
      subtle.exportKey('raw', agreementKeyPair.publicKey),
    ]);

    const publicIdentity: DevicePublicIdentity = Object.freeze({
      agreementPublicKey: toBase64Url(new Uint8Array(agreementRaw)),
      algorithm: 'ed25519-x25519',
      deviceId,
      signingPublicKey: toBase64Url(new Uint8Array(signingRaw)),
    });

    return Object.freeze({
      agreementKeyPair,
      deviceId,
      publicIdentity,
      signingKeyPair,
    });
  } catch (error) {
    return wrapUnsupportedCrypto(error, 'generateDeviceIdentity');
  }
};

/** Exports an extractable `DeviceIdentity` to portable JSON JWK form for vault persistence. */
export const exportDeviceIdentity = async (
  identity: DeviceIdentity
): Promise<SerializedDeviceIdentity> => {
  const subtle = getSubtle();

  if (
    !identity.signingKeyPair.privateKey.extractable ||
    !identity.agreementKeyPair.privateKey.extractable
  ) {
    throw new LocalSyncError(
      'invalid-key',
      'Cannot export a non-extractable DeviceIdentity; store the CryptoKeyPair directly in IndexedDB or generate with extractable: true.'
    );
  }

  try {
    const [
      signingPrivateKeyJwk,
      signingPublicKeyJwk,
      agreementPrivateKeyJwk,
      agreementPublicKeyJwk,
    ] = await Promise.all([
      subtle.exportKey('jwk', identity.signingKeyPair.privateKey),
      subtle.exportKey('jwk', identity.signingKeyPair.publicKey),
      subtle.exportKey('jwk', identity.agreementKeyPair.privateKey),
      subtle.exportKey('jwk', identity.agreementKeyPair.publicKey),
    ]);

    return Object.freeze({
      agreementPrivateKeyJwk,
      agreementPublicKeyJwk,
      algorithm: 'ed25519-x25519',
      deviceId: identity.deviceId,
      signingPrivateKeyJwk,
      signingPublicKeyJwk,
      version: 1,
    });
  } catch (error) {
    return wrapUnsupportedCrypto(error, 'exportDeviceIdentity');
  }
};

/** Reconstructs a `DeviceIdentity` from a `SerializedDeviceIdentity` JSON payload. */
export const importDeviceIdentity = async (
  serialized: SerializedDeviceIdentity,
  options: Readonly<{ extractable?: boolean }> = {}
): Promise<DeviceIdentity> => {
  const subtle = getSubtle();

  if (
    !isPlainObject(serialized) ||
    serialized.version !== 1 ||
    serialized.algorithm !== 'ed25519-x25519' ||
    !isNonEmptyString(serialized.deviceId)
  ) {
    throw new LocalSyncError(
      'invalid-key',
      'Invalid SerializedDeviceIdentity payload.'
    );
  }

  const extractable = options.extractable ?? false;

  try {
    const [signingPrivate, signingPublic, agreementPrivate, agreementPublic] =
      await Promise.all([
        subtle.importKey(
          'jwk',
          serialized.signingPrivateKeyJwk,
          'Ed25519',
          extractable,
          ['sign']
        ),
        subtle.importKey(
          'jwk',
          serialized.signingPublicKeyJwk,
          'Ed25519',
          true,
          ['verify']
        ),
        subtle.importKey(
          'jwk',
          serialized.agreementPrivateKeyJwk,
          'X25519',
          extractable,
          ['deriveBits']
        ),
        subtle.importKey(
          'jwk',
          serialized.agreementPublicKeyJwk,
          'X25519',
          true,
          []
        ),
      ]);

    const [signingRaw, agreementRaw] = await Promise.all([
      subtle.exportKey('raw', signingPublic),
      subtle.exportKey('raw', agreementPublic),
    ]);

    const publicIdentity: DevicePublicIdentity = Object.freeze({
      agreementPublicKey: toBase64Url(new Uint8Array(agreementRaw)),
      algorithm: 'ed25519-x25519',
      deviceId: serialized.deviceId,
      signingPublicKey: toBase64Url(new Uint8Array(signingRaw)),
    });

    return Object.freeze({
      agreementKeyPair: {
        privateKey: agreementPrivate,
        publicKey: agreementPublic,
      },
      deviceId: serialized.deviceId,
      publicIdentity,
      signingKeyPair: {
        privateKey: signingPrivate,
        publicKey: signingPublic,
      },
    });
  } catch (error) {
    return wrapUnsupportedCrypto(error, 'importDeviceIdentity');
  }
};

/** Authorized member entry inside a `KeyEpochRecord`. */
export type E2eeEpochMember = DevicePublicIdentity &
  Readonly<{
    role: E2eeMemberRole;
  }>;

/** Per-device wrapped 32-byte epoch root secret using ephemeral X25519 + HKDF-SHA-256 + AES-256-GCM. */
export type WrappedEpochKey = Readonly<{
  deviceId: string;
  ephemeralPublicKey: string;
  iv: string;
  wrappedKey: string;
}>;

/** Side-channel signed membership and key-rotation record stored outside document ASTs. */
export type KeyEpochRecord = Readonly<{
  checkpointEnvelopeId?: string;
  createdAt: number;
  docId: string;
  /** Content-addressed SHA-256 hex digest of the canonical unsigned epoch record. */
  epochId: KeyEpochId;
  members: readonly E2eeEpochMember[];
  prevEpochId: KeyEpochId | null;
  revokedCutoff?: VersionVector;
  revokedDeviceIds: readonly string[];
  seq: number;
  sig: string;
  signerDeviceId: string;
  spaceId: string;
  wrappedKeys: readonly WrappedEpochKey[];
}>;

/** Result of creating or rotating a key epoch. */
export type KeyEpochResult = Readonly<{
  /** Non-extractable HKDF `CryptoKey` (`['deriveKey', 'deriveBits']`) for envelope and `#11` blob subkeys. */
  epochKey: CryptoKey;
  epochRecord: KeyEpochRecord;
}>;

type UnsignedEpochRecord = Omit<KeyEpochRecord, 'epochId' | 'sig'>;

const isValidRole = (value: unknown): value is E2eeMemberRole =>
  value === 'admin' || value === 'edit' || value === 'read';

const normalizeEpochMember = (member: E2eeEpochMember): E2eeEpochMember => {
  if (
    !isNonEmptyString(member.deviceId) ||
    member.algorithm !== 'ed25519-x25519' ||
    !isValidRole(member.role)
  ) {
    throw new LocalSyncError('invalid-key', 'Invalid E2eeEpochMember.');
  }

  const signBytes = fromBase64Url(member.signingPublicKey);
  const agreeBytes = fromBase64Url(member.agreementPublicKey);

  if (
    !signBytes ||
    signBytes.byteLength !== 32 ||
    !agreeBytes ||
    agreeBytes.byteLength !== 32
  ) {
    throw new LocalSyncError(
      'invalid-key',
      `Member "${member.deviceId}" must provide 32-byte raw Ed25519 and X25519 public keys.`
    );
  }

  return Object.freeze({
    agreementPublicKey: member.agreementPublicKey,
    algorithm: 'ed25519-x25519',
    deviceId: member.deviceId,
    role: member.role,
    signingPublicKey: member.signingPublicKey,
  });
};

const wrapInfoBytes = (
  spaceId: string,
  docId: string,
  seq: number,
  prevEpochId: KeyEpochId | null,
  deviceId: string,
  recipientAgreementPublicKey: string,
  ephemeralPublicKey: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_WRAP_KEY,
    spaceId,
    docId,
    String(seq),
    prevEpochId ?? '',
    deviceId,
    recipientAgreementPublicKey,
    ephemeralPublicKey,
  ]);

const importHkdfEpochKey = async (rawSecret: Uint8Array): Promise<CryptoKey> =>
  getSubtle().importKey('raw', toCryptoBytes(rawSecret), 'HKDF', false, [
    'deriveKey',
    'deriveBits',
  ]);

const wrapEpochSecretForMember = async (
  secret: Uint8Array,
  member: E2eeEpochMember,
  context: Readonly<{
    docId: string;
    prevEpochId: KeyEpochId | null;
    seq: number;
    spaceId: string;
  }>
): Promise<WrappedEpochKey> => {
  const subtle = getSubtle();
  const recipientRaw = fromBase64Url(member.agreementPublicKey);

  if (!recipientRaw || recipientRaw.byteLength !== 32) {
    throw new LocalSyncError(
      'invalid-key',
      `Invalid agreementPublicKey for device "${member.deviceId}".`
    );
  }

  const [recipientPub, ephemeral] = await Promise.all([
    subtle.importKey('raw', toCryptoBytes(recipientRaw), 'X25519', true, []),
    subtle.generateKey('X25519', false, ['deriveBits']),
  ]);
  const ephemeralRaw = new Uint8Array(
    await subtle.exportKey('raw', ephemeral.publicKey)
  );
  const ephemeralPublicKey = toBase64Url(ephemeralRaw);
  const sharedBits = new Uint8Array(
    await subtle.deriveBits(
      { name: 'X25519', public: recipientPub },
      ephemeral.privateKey,
      256
    )
  );

  const info = wrapInfoBytes(
    context.spaceId,
    context.docId,
    context.seq,
    context.prevEpochId,
    member.deviceId,
    member.agreementPublicKey,
    ephemeralPublicKey
  );
  const hkdfKey = await subtle.importKey(
    'raw',
    toCryptoBytes(sharedBits),
    'HKDF',
    false,
    ['deriveKey']
  );

  sharedBits.fill(0);

  const wrapKey = await subtle.deriveKey(
    {
      hash: 'SHA-256',
      info,
      name: 'HKDF',
      salt: toCryptoBytes(ephemeralRaw),
    },
    hkdfKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const iv = new Uint8Array(12);

  crypto.getRandomValues(iv);

  const ciphertext = new Uint8Array(
    await subtle.encrypt(
      { additionalData: info, iv: toCryptoBytes(iv), name: 'AES-GCM' },
      wrapKey,
      toCryptoBytes(secret)
    )
  );

  return Object.freeze({
    deviceId: member.deviceId,
    ephemeralPublicKey,
    iv: toBase64Url(iv),
    wrappedKey: toBase64Url(ciphertext),
  });
};

const computeEpochId = async (
  unsigned: UnsignedEpochRecord
): Promise<KeyEpochId> => {
  const hash = await sha256Hex(
    `${DOMAIN_EPOCH_ID}${canonicalJsonString(unsigned)}`
  );
  const id = parseKeyEpochId(hash);

  if (!id) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'Failed to derive content-addressed KeyEpochId.'
    );
  }

  return id;
};

const epochSignatureBytes = (
  unsigned: UnsignedEpochRecord,
  epochId: KeyEpochId
): Uint8Array<ArrayBuffer> =>
  toCryptoBytes(
    UTF8_ENCODER.encode(
      `${DOMAIN_EPOCH_SIG}${canonicalJsonString({ ...unsigned, epochId })}`
    )
  );

const buildSignedEpoch = async (
  input: Readonly<{
    adminIdentity: DeviceIdentity;
    checkpointEnvelopeId?: string;
    createdAt: number;
    docId: string;
    members: readonly E2eeEpochMember[];
    prevEpochId: KeyEpochId | null;
    revokedCutoff?: VersionVector;
    revokedDeviceIds: readonly string[];
    seq: number;
    spaceId: string;
  }>
): Promise<KeyEpochResult> => {
  const subtle = getSubtle();

  if (!isNonEmptyString(input.spaceId) || !isNonEmptyString(input.docId)) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'spaceId and docId must be non-empty strings.'
    );
  }

  const membersById = new Map<string, E2eeEpochMember>();

  for (const raw of input.members) {
    const member = normalizeEpochMember(raw);

    if (membersById.has(member.deviceId)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Duplicate deviceId "${member.deviceId}" in epoch members.`
      );
    }
    membersById.set(member.deviceId, member);
  }

  const members = Object.freeze(
    [...membersById.values()].sort((a, b) =>
      a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0
    )
  );

  if (!members.some((m) => m.role === 'admin')) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'KeyEpochRecord must retain at least one admin member.'
    );
  }

  const revokedSet = new Set(input.revokedDeviceIds);

  for (const revoked of revokedSet) {
    if (membersById.has(revoked)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Revoked device "${revoked}" cannot remain in epoch members.`
      );
    }
  }

  const revokedDeviceIds = Object.freeze([...revokedSet].sort());
  const rawSecret = new Uint8Array(32);

  crypto.getRandomValues(rawSecret);

  try {
    const wrappedKeys = Object.freeze(
      await Promise.all(
        members.map((member) =>
          wrapEpochSecretForMember(rawSecret, member, {
            docId: input.docId,
            prevEpochId: input.prevEpochId,
            seq: input.seq,
            spaceId: input.spaceId,
          })
        )
      )
    );
    const epochKey = await importHkdfEpochKey(rawSecret);
    const unsigned: UnsignedEpochRecord = Object.freeze({
      ...(input.checkpointEnvelopeId !== undefined
        ? { checkpointEnvelopeId: input.checkpointEnvelopeId }
        : {}),
      createdAt: input.createdAt,
      docId: input.docId,
      members,
      prevEpochId: input.prevEpochId,
      ...(input.revokedCutoff !== undefined
        ? { revokedCutoff: normalizeVersionVector(input.revokedCutoff) }
        : {}),
      revokedDeviceIds,
      seq: input.seq,
      signerDeviceId: input.adminIdentity.deviceId,
      spaceId: input.spaceId,
      wrappedKeys,
    });
    const epochId = await computeEpochId(unsigned);
    const sigRaw = new Uint8Array(
      await subtle.sign(
        'Ed25519',
        input.adminIdentity.signingKeyPair.privateKey,
        epochSignatureBytes(unsigned, epochId)
      )
    );

    const epochRecord: KeyEpochRecord = Object.freeze({
      ...unsigned,
      epochId,
      sig: toBase64Url(sigRaw),
    });

    return Object.freeze({ epochKey, epochRecord });
  } catch (error) {
    return wrapUnsupportedCrypto(error, 'buildSignedEpoch');
  } finally {
    rawSecret.fill(0);
  }
};

/** Creates genesis (`seq = 0`) content-addressed `KeyEpochRecord` signed by an admin device. */
export const createGenesisKeyEpoch = async (
  options: Readonly<{
    adminIdentity: DeviceIdentity;
    createdAt?: number;
    docId: string;
    members: readonly E2eeEpochMember[];
    spaceId: string;
  }>
): Promise<KeyEpochResult> => {
  const signerMember = options.members.find(
    (m) => m.deviceId === options.adminIdentity.deviceId
  );

  if (
    !signerMember ||
    signerMember.role !== 'admin' ||
    signerMember.signingPublicKey !==
      options.adminIdentity.publicIdentity.signingPublicKey
  ) {
    throw new LocalSyncError(
      'unauthorized',
      'Genesis adminIdentity must appear as an admin member with matching signingPublicKey.'
    );
  }

  return buildSignedEpoch({
    adminIdentity: options.adminIdentity,
    createdAt: options.createdAt ?? Date.now(),
    docId: options.docId,
    members: options.members,
    prevEpochId: null,
    revokedDeviceIds: [],
    seq: 0,
    spaceId: options.spaceId,
  });
};

/**
 * Rotates a key epoch to `seq + 1` with a brand-new 256-bit root secret wrapped only
 * for surviving and newly added members, signed by an `'admin'` from `previousEpoch`.
 */
export const rotateKeyEpoch = async (
  options: Readonly<{
    addMembers?: readonly E2eeEpochMember[];
    adminIdentity: DeviceIdentity;
    checkpointEnvelopeId?: string;
    createdAt?: number;
    previousEpoch: KeyEpochRecord;
    revokedCutoff?: VersionVector;
    revokeDeviceIds?: readonly string[];
  }>
): Promise<KeyEpochResult> => {
  const prev = options.previousEpoch;
  const signerInPrev = prev.members.find(
    (m) => m.deviceId === options.adminIdentity.deviceId
  );

  if (
    !signerInPrev ||
    signerInPrev.role !== 'admin' ||
    signerInPrev.signingPublicKey !==
      options.adminIdentity.publicIdentity.signingPublicKey
  ) {
    throw new LocalSyncError(
      'unauthorized',
      `Device "${options.adminIdentity.deviceId}" is not an authorized admin in previous epoch ${prev.epochId}.`
    );
  }

  const revokeSet = new Set(options.revokeDeviceIds);
  const nextMembers = new Map<string, E2eeEpochMember>();

  for (const member of prev.members) {
    if (!revokeSet.has(member.deviceId)) {
      nextMembers.set(member.deviceId, member);
    }
  }
  for (const added of options.addMembers ?? []) {
    if (revokeSet.has(added.deviceId)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Device "${added.deviceId}" cannot be both added and revoked in the same epoch.`
      );
    }
    nextMembers.set(added.deviceId, added);
  }

  return buildSignedEpoch({
    adminIdentity: options.adminIdentity,
    ...(options.checkpointEnvelopeId !== undefined
      ? { checkpointEnvelopeId: options.checkpointEnvelopeId }
      : {}),
    createdAt: options.createdAt ?? Date.now(),
    docId: prev.docId,
    members: [...nextMembers.values()],
    prevEpochId: prev.epochId,
    ...(options.revokedCutoff !== undefined
      ? { revokedCutoff: options.revokedCutoff }
      : {}),
    revokedDeviceIds: [...revokeSet],
    seq: prev.seq + 1,
    spaceId: prev.spaceId,
  });
};

/** Discriminated verification outcome for `verifyKeyEpochChain`. */
export type VerifyKeyEpochChainResult =
  | Readonly<{
      latestEpoch: KeyEpochRecord;
      ok: true;
      ordered: readonly KeyEpochRecord[];
    }>
  | Readonly<{
      conflictingEpochIds: readonly KeyEpochId[];
      ok: false;
      reason: 'epoch-fork';
      seq: number;
    }>
  | Readonly<{
      failedSeq: number;
      message: string;
      ok: false;
      reason: 'invalid';
    }>;

const verifyEd25519 = async (
  publicKeyB64: string,
  signatureB64: string,
  payload: Uint8Array<ArrayBuffer>
): Promise<boolean> => {
  const pubBytes = fromBase64Url(publicKeyB64);
  const sigBytes = fromBase64Url(signatureB64);

  if (
    !pubBytes ||
    pubBytes.byteLength !== 32 ||
    !sigBytes ||
    sigBytes.byteLength !== 64
  ) {
    return false;
  }

  try {
    const key = await getSubtle().importKey(
      'raw',
      toCryptoBytes(pubBytes),
      'Ed25519',
      true,
      ['verify']
    );

    return await getSubtle().verify(
      'Ed25519',
      key,
      toCryptoBytes(sigBytes),
      payload
    );
  } catch (error) {
    if (error instanceof LocalSyncError) throw error;

    return false;
  }
};

/**
 * Verifies a signed `KeyEpochRecord` chain against a pinned `trustedGenesisEpochId`,
 * enforcing contiguous `seq`, admin continuity, unique identities, content-addressed
 * `epochId`, Ed25519 signatures, and explicit fork detection.
 */
export const verifyKeyEpochChain = async (
  records: readonly KeyEpochRecord[],
  options: Readonly<{
    docId: string;
    spaceId: string;
    trustedGenesisEpochId: KeyEpochId;
  }>
): Promise<VerifyKeyEpochChainResult> => {
  if (records.length === 0) {
    return Object.freeze({
      failedSeq: 0,
      message: 'Empty key epoch chain.',
      ok: false,
      reason: 'invalid' as const,
    });
  }

  const bySeq = new Map<number, Map<KeyEpochId, KeyEpochRecord>>();

  for (const record of records) {
    if (
      !Number.isSafeInteger(record.seq) ||
      record.seq < 0 ||
      !isValidKeyEpochId(record.epochId)
    ) {
      return Object.freeze({
        failedSeq: typeof record.seq === 'number' ? record.seq : 0,
        message: 'Malformed KeyEpochRecord seq or epochId.',
        ok: false,
        reason: 'invalid' as const,
      });
    }
    let bucket = bySeq.get(record.seq);

    if (!bucket) {
      bucket = new Map();
      bySeq.set(record.seq, bucket);
    }
    const existing = bucket.get(record.epochId);

    if (existing) {
      if (canonicalJsonString(existing) !== canonicalJsonString(record)) {
        return Object.freeze({
          failedSeq: record.seq,
          message: `Conflicting record contents for epochId ${record.epochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
      continue;
    }
    bucket.set(record.epochId, record);
  }

  const seqs = [...bySeq.keys()].sort((a, b) => a - b);
  const ordered: KeyEpochRecord[] = [];
  const seenEpochIds = new Set<KeyEpochId>();

  const validateSingleEpoch = async (
    record: KeyEpochRecord,
    seqIndex: number,
    prev: KeyEpochRecord | null
  ): Promise<string | null> => {
    if (record.spaceId !== options.spaceId || record.docId !== options.docId) {
      return `Epoch ${record.epochId} does not match expected (${options.spaceId}, ${options.docId}).`;
    }
    if (seenEpochIds.has(record.epochId)) {
      return `Duplicate epochId ${record.epochId}.`;
    }
    if (
      !Array.isArray(record.members) ||
      !Array.isArray(record.revokedDeviceIds) ||
      !Array.isArray(record.wrappedKeys)
    ) {
      return `Malformed array field in epoch seq ${seqIndex}.`;
    }
    if (seqIndex === 0) {
      if (record.prevEpochId !== null) {
        return 'Genesis epoch must have prevEpochId === null.';
      }
      if (record.epochId !== options.trustedGenesisEpochId) {
        return `Genesis epoch ${record.epochId} does not match trustedGenesisEpochId ${options.trustedGenesisEpochId}.`;
      }
    } else if (!prev || record.prevEpochId !== prev.epochId) {
      return `Epoch seq ${seqIndex} prevEpochId does not match prior epoch ${prev?.epochId ?? 'none'}.`;
    }

    const memberIds = new Set<string>();
    let hasAdmin = false;

    for (const member of record.members) {
      if (
        !isPlainObject(member) ||
        !isNonEmptyString(member.deviceId) ||
        member.algorithm !== 'ed25519-x25519' ||
        !isValidRole(member.role) ||
        memberIds.has(member.deviceId)
      ) {
        return `Invalid or duplicate member in epoch seq ${seqIndex}.`;
      }
      memberIds.add(member.deviceId);
      if (member.role === 'admin') hasAdmin = true;
    }

    if (!hasAdmin) {
      return `Epoch seq ${seqIndex} has no remaining admin member.`;
    }

    for (const revoked of record.revokedDeviceIds) {
      if (!isNonEmptyString(revoked) || memberIds.has(revoked)) {
        return `Invalid or active revoked device "${String(revoked)}" in epoch seq ${seqIndex}.`;
      }
    }

    const wrappedIds = new Set<string>();

    for (const wrapped of record.wrappedKeys) {
      if (
        !isPlainObject(wrapped) ||
        !isNonEmptyString(wrapped.deviceId) ||
        !memberIds.has(wrapped.deviceId) ||
        wrappedIds.has(wrapped.deviceId)
      ) {
        return `Invalid or duplicate wrappedKey in epoch seq ${seqIndex}.`;
      }
      wrappedIds.add(wrapped.deviceId);
    }

    const { epochId: _id, sig: _sig, ...unsigned } = record;
    const derivedEpochId = await computeEpochId(unsigned);

    if (derivedEpochId !== record.epochId) {
      return `Epoch seq ${seqIndex} epochId hash mismatch.`;
    }

    const authorityMembers =
      seqIndex === 0 ? record.members : (prev?.members ?? []);
    const signer = authorityMembers.find(
      (m) => m.deviceId === record.signerDeviceId
    );

    if (!signer || signer.role !== 'admin') {
      return `Signer "${record.signerDeviceId}" is not an authorized admin for epoch seq ${seqIndex}.`;
    }

    const validSig = await verifyEd25519(
      signer.signingPublicKey,
      record.sig,
      epochSignatureBytes(unsigned, record.epochId)
    );

    if (!validSig) {
      return `Invalid Ed25519 signature on epoch seq ${seqIndex}.`;
    }

    return null;
  };

  for (let expectedSeq = 0; expectedSeq < seqs.length; expectedSeq += 1) {
    const seq = seqs[expectedSeq];

    if (seq !== expectedSeq) {
      return Object.freeze({
        failedSeq: expectedSeq,
        message: `Missing epoch seq ${expectedSeq} in chain.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }
    const bucket = bySeq.get(seq);

    if (!bucket || bucket.size === 0) {
      return Object.freeze({
        failedSeq: expectedSeq,
        message: `Missing epoch seq ${expectedSeq} in chain.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const prev = expectedSeq === 0 ? null : (ordered[expectedSeq - 1] ?? null);
    const validCandidates: KeyEpochRecord[] = [];
    let firstInvalidMessage: string | null = null;

    for (const candidate of bucket.values()) {
      const err = await validateSingleEpoch(candidate, expectedSeq, prev);

      if (err === null) {
        validCandidates.push(candidate);
      } else if (firstInvalidMessage === null) {
        firstInvalidMessage = err;
      }
    }

    if (validCandidates.length > 1) {
      return Object.freeze({
        conflictingEpochIds: Object.freeze(
          validCandidates.map((c) => c.epochId).sort()
        ),
        ok: false,
        reason: 'epoch-fork' as const,
        seq,
      });
    }
    if (firstInvalidMessage !== null || validCandidates.length === 0) {
      return Object.freeze({
        failedSeq: expectedSeq,
        message:
          firstInvalidMessage ?? `No valid epoch record at seq ${expectedSeq}.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const accepted = validCandidates[0];

    seenEpochIds.add(accepted.epochId);
    ordered.push(accepted);
  }

  const latestEpoch = ordered.at(-1);

  if (!latestEpoch) {
    return Object.freeze({
      failedSeq: 0,
      message: 'Key epoch chain is empty.',
      ok: false,
      reason: 'invalid' as const,
    });
  }

  return Object.freeze({
    latestEpoch,
    ok: true,
    ordered: Object.freeze(ordered),
  });
};

/** Typed unreadable reasons for E2EE envelope processing (Jazz 2-inspired). */
export type UnreadableEnvelopeReason =
  | 'invalid-ciphertext'
  | 'invalid-signature'
  | 'key-pending'
  | 'key-unavailable'
  | 'stale-epoch'
  | 'unauthorized'
  | 'unsupported-version';

/** Unwraps an epoch's 32-byte root secret for `identity` into a non-extractable HKDF `CryptoKey`. */
export const unwrapEpochKey = async (
  epochRecord: KeyEpochRecord,
  identity: DeviceIdentity
): Promise<
  | Readonly<{ epochKey: CryptoKey; ok: true; role: E2eeMemberRole }>
  | Readonly<{ ok: false; reason: 'invalid-ciphertext' | 'key-unavailable' }>
> => {
  const member = epochRecord.members.find(
    (m) => m.deviceId === identity.deviceId
  );
  const wrapped = epochRecord.wrappedKeys.find(
    (w) => w.deviceId === identity.deviceId
  );

  if (!member || !wrapped) {
    return Object.freeze({ ok: false, reason: 'key-unavailable' });
  }

  const ephemeralRaw = fromBase64Url(wrapped.ephemeralPublicKey);
  const iv = fromBase64Url(wrapped.iv);
  const ciphertext = fromBase64Url(wrapped.wrappedKey);

  if (
    !ephemeralRaw ||
    ephemeralRaw.byteLength !== 32 ||
    !iv ||
    iv.byteLength !== 12 ||
    !ciphertext ||
    ciphertext.byteLength < 16
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
  }

  const subtle = getSubtle();

  try {
    const ephemeralPub = await subtle.importKey(
      'raw',
      toCryptoBytes(ephemeralRaw),
      'X25519',
      true,
      []
    );
    const sharedBits = new Uint8Array(
      await subtle.deriveBits(
        { name: 'X25519', public: ephemeralPub },
        identity.agreementKeyPair.privateKey,
        256
      )
    );
    const info = wrapInfoBytes(
      epochRecord.spaceId,
      epochRecord.docId,
      epochRecord.seq,
      epochRecord.prevEpochId,
      identity.deviceId,
      member.agreementPublicKey,
      wrapped.ephemeralPublicKey
    );
    const hkdfKey = await subtle.importKey(
      'raw',
      toCryptoBytes(sharedBits),
      'HKDF',
      false,
      ['deriveKey']
    );

    sharedBits.fill(0);

    const unwrapKey = await subtle.deriveKey(
      {
        hash: 'SHA-256',
        info,
        name: 'HKDF',
        salt: toCryptoBytes(ephemeralRaw),
      },
      hkdfKey,
      { length: 256, name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    const decrypted = new Uint8Array(
      await subtle.decrypt(
        { additionalData: info, iv: toCryptoBytes(iv), name: 'AES-GCM' },
        unwrapKey,
        toCryptoBytes(ciphertext)
      )
    );

    try {
      if (decrypted.byteLength !== 32) {
        return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
      }
      const epochKey = await importHkdfEpochKey(decrypted);

      return Object.freeze({ epochKey, ok: true, role: member.role });
    } finally {
      decrypted.fill(0);
    }
  } catch (error) {
    if (error instanceof LocalSyncError) throw error;

    return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
  }
};

/**
 * Derives a domain-separated non-extractable AES-256-GCM subkey from an HKDF `epochKey`.
 * Reused by Wave 2 `#11` (`content-addressed-blob-store`) for encrypted blob chunks.
 */
export const deriveEpochSubkey = async (
  epochKey: CryptoKey,
  options: Readonly<{ context: string; salt: Uint8Array }>
): Promise<CryptoKey> => {
  if (!isNonEmptyString(options.context)) {
    throw new LocalSyncError(
      'invalid-key',
      'context must be a non-empty string.'
    );
  }
  if (options.salt.byteLength < 16) {
    throw new LocalSyncError(
      'invalid-key',
      'HKDF salt must be at least 16 bytes.'
    );
  }

  return getSubtle().deriveKey(
    {
      hash: 'SHA-256',
      info: toCryptoBytes(
        UTF8_ENCODER.encode(`${DOMAIN_SUBKEY}${options.context}`)
      ),
      name: 'HKDF',
      salt: toCryptoBytes(options.salt),
    },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
};

/**
 * Derives domain-separated HKDF-SHA-256 pseudorandom bits from an HKDF `epochKey`.
 * Reused by Wave 2 `#11` (`content-addressed-blob-store`) for keyed remote slot IDs.
 */
export const deriveEpochBits = async (
  epochKey: CryptoKey,
  options: Readonly<{
    bits?: number;
    info: Uint8Array;
    salt: Uint8Array;
  }>
): Promise<Uint8Array> => {
  const bits = options.bits ?? 256;

  if (!Number.isInteger(bits) || bits <= 0 || bits % 8 !== 0) {
    throw new LocalSyncError(
      'invalid-key',
      'bits must be a positive multiple of 8.'
    );
  }
  if (options.salt.byteLength < 16) {
    throw new LocalSyncError(
      'invalid-key',
      'HKDF salt must be at least 16 bytes.'
    );
  }
  const domainPrefix = UTF8_ENCODER.encode(DOMAIN_SUBKEY);
  const fullInfo = new Uint8Array(
    domainPrefix.byteLength + options.info.byteLength
  );

  fullInfo.set(domainPrefix, 0);
  fullInfo.set(options.info, domainPrefix.byteLength);

  const raw = await getSubtle().deriveBits(
    {
      hash: 'SHA-256',
      info: toCryptoBytes(fullInfo),
      name: 'HKDF',
      salt: toCryptoBytes(options.salt),
    },
    epochKey,
    bits
  );

  return new Uint8Array(raw);
};

/** Storage chunk kind carried by an `EncryptedEnvelope`. */
export type EnvelopeKind = 'blob' | 'inc' | 'shallow' | 'snap';

/**
 * Pure-TS WebCrypto authenticated envelope (`HKDF-SHA-256` per-envelope key +
 * `AES-256-GCM` + domain-separated `Ed25519` Encrypt-then-Sign).
 * Causal frontiers stay encrypted inside `ciphertext` so blind relays never observe
 * per-peer op counters or document content.
 */
export type EncryptedEnvelope = Readonly<{
  algorithm: 'aes-256-gcm+hkdf+ed25519';
  ciphertext: string;
  docId: string;
  epochId: KeyEpochId;
  /** Strictly 12-byte random IV encoded as base64url. */
  iv: string;
  kind: EnvelopeKind;
  /** Strictly 16-byte random HKDF salt encoded as base64url (unique key per envelope). */
  salt: string;
  sig: string;
  spaceId: string;
  version: 1;
  writerDeviceId: string;
}>;

/** Diagnostics entry surfaced whenever an encrypted envelope cannot be opened. */
export type UnreadableEnvelope = Readonly<{
  docId: string;
  envelopeId: string;
  epochId: KeyEpochId;
  reason: UnreadableEnvelopeReason;
  writerDeviceId: string;
}>;

const envelopeKeyInfo = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  writerDeviceId: string,
  kind: EnvelopeKind
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENVELOPE_KEY,
    spaceId,
    docId,
    epochId,
    writerDeviceId,
    kind,
  ]);

const envelopeAadBytes = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  kind: EnvelopeKind,
  writerDeviceId: string,
  salt: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENVELOPE_AAD,
    '1',
    'aes-256-gcm+hkdf+ed25519',
    spaceId,
    docId,
    epochId,
    kind,
    writerDeviceId,
    salt,
  ]);

const envelopeSignatureBytes = (
  envelope: Omit<EncryptedEnvelope, 'sig'>
): Uint8Array<ArrayBuffer> =>
  toCryptoBytes(
    UTF8_ENCODER.encode(
      `${DOMAIN_ENVELOPE_SIG}${canonicalJsonString({
        algorithm: envelope.algorithm,
        ciphertext: envelope.ciphertext,
        docId: envelope.docId,
        epochId: envelope.epochId,
        iv: envelope.iv,
        kind: envelope.kind,
        salt: envelope.salt,
        spaceId: envelope.spaceId,
        version: envelope.version,
        writerDeviceId: envelope.writerDeviceId,
      })}`
    )
  );

/** Computes deterministic content-addressed hex SHA-256 ID for an `EncryptedEnvelope`. */
export const envelopeIdOf = (envelope: EncryptedEnvelope): Promise<string> =>
  sha256Hex(canonicalJsonString(envelope));

/**
 * Encrypts and signs a plaintext payload under `epochRecord` using a fresh 128-bit
 * HKDF salt + 96-bit IV (eliminating cross-tab GCM nonce reuse) and Ed25519 Encrypt-then-Sign.
 */
export const encryptEnvelope = async (
  options: Readonly<{
    docId: string;
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    identity: DeviceIdentity;
    kind: EnvelopeKind;
    plaintext: Uint8Array;
    spaceId: string;
  }>
): Promise<EncryptedEnvelope> => {
  const { docId, epochKey, epochRecord, identity, kind, plaintext, spaceId } =
    options;

  if (epochRecord.spaceId !== spaceId || epochRecord.docId !== docId) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'epochRecord does not match envelope (spaceId, docId).'
    );
  }

  const member = epochRecord.members.find(
    (m) => m.deviceId === identity.deviceId
  );

  if (!member || (member.role !== 'admin' && member.role !== 'edit')) {
    throw new LocalSyncError(
      'unauthorized',
      `Device "${identity.deviceId}" lacks write role in epoch ${epochRecord.epochId}.`
    );
  }

  const subtle = getSubtle();
  const saltBytes = new Uint8Array(16);
  const ivBytes = new Uint8Array(12);

  crypto.getRandomValues(saltBytes);
  crypto.getRandomValues(ivBytes);

  const salt = toBase64Url(saltBytes);
  const iv = toBase64Url(ivBytes);
  const info = envelopeKeyInfo(
    spaceId,
    docId,
    epochRecord.epochId,
    identity.deviceId,
    kind
  );
  const aad = envelopeAadBytes(
    spaceId,
    docId,
    epochRecord.epochId,
    kind,
    identity.deviceId,
    salt
  );
  const perEnvelopeKey = await subtle.deriveKey(
    {
      hash: 'SHA-256',
      info,
      name: 'HKDF',
      salt: toCryptoBytes(saltBytes),
    },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const cipherRaw = new Uint8Array(
    await subtle.encrypt(
      { additionalData: aad, iv: toCryptoBytes(ivBytes), name: 'AES-GCM' },
      perEnvelopeKey,
      toCryptoBytes(plaintext)
    )
  );
  const unsigned: Omit<EncryptedEnvelope, 'sig'> = {
    algorithm: 'aes-256-gcm+hkdf+ed25519',
    ciphertext: toBase64Url(cipherRaw),
    docId,
    epochId: epochRecord.epochId,
    iv,
    kind,
    salt,
    spaceId,
    version: 1,
    writerDeviceId: identity.deviceId,
  };
  const sigRaw = new Uint8Array(
    await subtle.sign(
      'Ed25519',
      identity.signingKeyPair.privateKey,
      envelopeSignatureBytes(unsigned)
    )
  );

  return Object.freeze({
    ...unsigned,
    sig: toBase64Url(sigRaw),
  });
};

/**
 * Verifies envelope version, writer write-role authorization (`'admin' | 'edit'`,
 * rejecting `'read'` writers!), salt/IV lengths, and Ed25519 signature without holding any DEK.
 */
export const verifyEnvelopeSignature = async (
  envelope: EncryptedEnvelope,
  epochRecord: KeyEpochRecord
): Promise<
  | Readonly<{ ok: true; role: 'admin' | 'edit' }>
  | Readonly<{
      ok: false;
      reason: 'invalid-signature' | 'unauthorized' | 'unsupported-version';
    }>
> => {
  if (
    !isPlainObject(envelope) ||
    envelope.version !== 1 ||
    envelope.algorithm !== 'aes-256-gcm+hkdf+ed25519'
  ) {
    return Object.freeze({ ok: false, reason: 'unsupported-version' });
  }
  if (
    envelope.spaceId !== epochRecord.spaceId ||
    envelope.docId !== epochRecord.docId ||
    envelope.epochId !== epochRecord.epochId ||
    (envelope.kind !== 'inc' &&
      envelope.kind !== 'snap' &&
      envelope.kind !== 'shallow' &&
      envelope.kind !== 'blob')
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  const member = epochRecord.members.find(
    (m) => m.deviceId === envelope.writerDeviceId
  );

  if (!member || (member.role !== 'admin' && member.role !== 'edit')) {
    return Object.freeze({ ok: false, reason: 'unauthorized' });
  }

  const saltBytes = fromBase64Url(envelope.salt);
  const ivBytes = fromBase64Url(envelope.iv);
  const cipherBytes = fromBase64Url(envelope.ciphertext);

  if (
    !saltBytes ||
    saltBytes.byteLength !== 16 ||
    !ivBytes ||
    ivBytes.byteLength !== 12 ||
    !cipherBytes ||
    cipherBytes.byteLength < 16
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  const { sig, ...unsigned } = envelope;
  const valid = await verifyEd25519(
    member.signingPublicKey,
    sig,
    envelopeSignatureBytes(unsigned)
  );

  if (!valid) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  return Object.freeze({ ok: true, role: member.role });
};

/**
 * Verifies Ed25519 signature and writer authorization (including post-revocation epoch rules)
 * BEFORE deriving the per-envelope AES-256-GCM key and decrypting `ciphertext`.
 */
export const decryptEnvelope = async (
  options: Readonly<{
    allowRevokedWithCutoff?: boolean;
    envelope: EncryptedEnvelope;
    expectedDocId: string;
    expectedSpaceId: string;
    identity: DeviceIdentity;
    verifiedChain: readonly KeyEpochRecord[];
  }>
): Promise<
  | Readonly<{
      plaintext: Uint8Array;
      revokedCutoff?: VersionVector;
      role: 'admin' | 'edit';
      ok: true;
    }>
  | Readonly<{ ok: false; reason: UnreadableEnvelopeReason }>
> => {
  const { envelope, expectedDocId, expectedSpaceId, identity, verifiedChain } =
    options;

  if (
    !isPlainObject(envelope) ||
    envelope.version !== 1 ||
    envelope.algorithm !== 'aes-256-gcm+hkdf+ed25519'
  ) {
    return Object.freeze({ ok: false, reason: 'unsupported-version' });
  }
  if (
    envelope.spaceId !== expectedSpaceId ||
    envelope.docId !== expectedDocId
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  const epochRecord = verifiedChain.find((r) => r.epochId === envelope.epochId);

  if (!epochRecord) {
    return Object.freeze({ ok: false, reason: 'key-pending' });
  }

  const sigCheck = await verifyEnvelopeSignature(envelope, epochRecord);

  if (!sigCheck.ok) {
    return sigCheck;
  }

  // Enforce revocation AND downgrade-to-'read' across later verified epochs:
  // - If writerDeviceId still holds 'admin' | 'edit' in every later epoch, honest offline writes survive rotation.
  // - Capture the cutoff at the exact epoch where write access transitions from authorized -> revoked/downgraded;
  //   subsequent unrelated rotations while the writer remains absent do not discard or overwrite that cutoff.
  let appliedRevokedCutoff: VersionVector | undefined;
  let wasAuthorized = true;

  for (const later of verifiedChain) {
    if (later.seq <= epochRecord.seq) continue;
    const laterMember = later.members.find(
      (m) => m.deviceId === envelope.writerDeviceId
    );
    const hasWriteAccess =
      !later.revokedDeviceIds.includes(envelope.writerDeviceId) &&
      laterMember !== undefined &&
      (laterMember.role === 'admin' || laterMember.role === 'edit');

    if (wasAuthorized && !hasWriteAccess) {
      if (options.allowRevokedWithCutoff && later.revokedCutoff !== undefined) {
        if (appliedRevokedCutoff === undefined) {
          appliedRevokedCutoff = later.revokedCutoff;
        } else {
          // Tighten cutoff if writer was re-added and later revoked again.
          const tightened: Record<string, number> = {};

          for (const [peer, prevLimit] of Object.entries(
            appliedRevokedCutoff
          )) {
            const nextLimit = Object.hasOwn(later.revokedCutoff, peer)
              ? later.revokedCutoff[peer]
              : 0;
            const minLimit = Math.min(prevLimit, nextLimit);

            if (minLimit > 0) tightened[peer] = minLimit;
          }
          appliedRevokedCutoff = Object.freeze(tightened);
        }
      } else {
        return Object.freeze({ ok: false, reason: 'stale-epoch' });
      }
    }
    wasAuthorized = hasWriteAccess;
  }

  const unwrapped = await unwrapEpochKey(epochRecord, identity);

  if (!unwrapped.ok) {
    return unwrapped;
  }

  const saltBytes = fromBase64Url(envelope.salt);
  const ivBytes = fromBase64Url(envelope.iv);
  const cipherBytes = fromBase64Url(envelope.ciphertext);

  if (!saltBytes || !ivBytes || !cipherBytes) {
    return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
  }
  const info = envelopeKeyInfo(
    envelope.spaceId,
    envelope.docId,
    envelope.epochId,
    envelope.writerDeviceId,
    envelope.kind
  );
  const aad = envelopeAadBytes(
    envelope.spaceId,
    envelope.docId,
    envelope.epochId,
    envelope.kind,
    envelope.writerDeviceId,
    envelope.salt
  );

  try {
    const perEnvelopeKey = await getSubtle().deriveKey(
      {
        hash: 'SHA-256',
        info,
        name: 'HKDF',
        salt: toCryptoBytes(saltBytes),
      },
      unwrapped.epochKey,
      { length: 256, name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    const plainRaw = new Uint8Array(
      await getSubtle().decrypt(
        { additionalData: aad, iv: toCryptoBytes(ivBytes), name: 'AES-GCM' },
        perEnvelopeKey,
        toCryptoBytes(cipherBytes)
      )
    );

    return Object.freeze({
      ok: true,
      plaintext: plainRaw,
      ...(appliedRevokedCutoff !== undefined
        ? { revokedCutoff: appliedRevokedCutoff }
        : {}),
      role: sigCheck.role,
    });
  } catch {
    return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
  }
};

/** Checks whether an op `(peer, counter)` falls at or below a signed `revokedCutoff`. */
export const isWithinRevokedCutoff = (
  cutoff: VersionVector,
  peer: string,
  counter: number
): boolean => {
  const parsed = parsePeerId(peer);

  if (!parsed || !isValidPeerId(parsed)) return false;

  return counter <= versionVectorGet(cutoff, parsed);
};

/** Encodes a `KeyEpochRecord` or `EncryptedEnvelope` as UTF-8 bytes for `StorageAdapter`. */
export const encodeJsonBytes = (value: unknown): Uint8Array =>
  UTF8_ENCODER.encode(canonicalJsonString(value));

/** Decodes UTF-8 JSON bytes safely, returning `null` on malformed input. */
export const decodeJsonBytes = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    return null;
  }
};

export { formatOpId };
