import {
  ancestorEpochsOf,
  decryptEnvelope,
  deriveEpochBits,
  type DeviceIdentity,
  encodeInjectiveFields,
  encryptEnvelope,
  type EncryptedEnvelope,
  type KeyEpochId,
  type KeyEpochRecord,
  LocalSyncError,
  unwrapEpochKey,
  type VerifiedKeyEpochGraph,
  verifyKeyEpochGraph,
} from '../../sync/local';
import { isPlainObject } from '../../sync/wire/json';
import { sha256HexSync, sha256Sync } from '../../sync/wire/sha256';
import {
  type BlobE2eeConfig,
  type BlobHash,
  BlobStoreError,
  MAX_BLOB_CHUNK_BYTES,
  MAX_BLOB_CHUNK_INDEX,
  MIN_BLOB_CHUNK_BYTES,
} from './types';
import { isBlobHash } from './uri';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

// RFC 5869 fixed domain salt; variable `blobHash` lives in `info` below.
const SLOT_ID_SALT = sha256Sync('workspace-blob-v1:slot-id-salt');
const DOMAIN_SLOT_ID = 'workspace-blob-v1:slot-id';
const DOMAIN_CHUNK_AAD = 'workspace-blob-v1:chunk-aad';
const OBJECT_ID_RE = /^[0-9a-f]{32}$/;
export const EMPTY_SHA256_HEX =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Authenticated payload sealed inside a `#7` `EncryptedEnvelope` (`kind: 'blob'`). */
export type EncryptedBlobSlotPayload = Readonly<{
  chunkCount: number;
  chunkSize: number;
  /** Base64url 32-byte random per-object AES-256-GCM content key. */
  contentKey: string;
  hash: BlobHash;
  /** Base64url 8-byte random stream IV prefix (`iv = ivPrefix || uint32BE(chunkIndex)`). */
  ivPrefix: string;
  objectId: string;
  size: number;
  version: 1;
}>;

/** Opened encrypted slot with verified epoch metadata and imported content key. */
export type OpenedBlobSlot = Readonly<{
  contentKey: CryptoKey;
  contentKeyRaw: Uint8Array;
  epochId: KeyEpochId;
  ivPrefix: Uint8Array;
  payload: EncryptedBlobSlotPayload;
  writerDeviceId: string;
}>;

const toCryptoBytes = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const buf = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buf);

  view.set(bytes);

  return view;
};

const getSubtle = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;

  if (!subtle) {
    throw new BlobStoreError(
      'unsupported-crypto',
      'WebCrypto (globalThis.crypto.subtle) is unavailable in this runtime.'
    );
  }

  return subtle;
};

const getRandomBytes = (length: number): Uint8Array => {
  const cryptoObj = globalThis.crypto;

  if (!cryptoObj?.getRandomValues) {
    throw new BlobStoreError(
      'unsupported-crypto',
      'WebCrypto getRandomValues is unavailable in this runtime.'
    );
  }

  const out = new Uint8Array(length);

  cryptoObj.getRandomValues(out);

  return out;
};

const bytesToHex = (bytes: Uint8Array): string => {
  let out = '';

  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }

  return out;
};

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

/** Generates a 128-bit random lowercase hex object identifier. */
export const generateObjectId = (): string => bytesToHex(getRandomBytes(16));

/** Validates a 32-char lowercase hex object identifier. */
export const isValidObjectId = (value: unknown): value is string =>
  typeof value === 'string' && OBJECT_ID_RE.test(value);

/** Computes SHA-256 using native WebCrypto when available, falling back to pure-TS SHA-256. */
export const sha256BytesFast = async (
  bytes: Uint8Array
): Promise<Uint8Array> => {
  const subtle = globalThis.crypto?.subtle;

  if (subtle) {
    return new Uint8Array(await subtle.digest('SHA-256', toCryptoBytes(bytes)));
  }

  return sha256Sync(bytes);
};

/** Computes lowercase hex SHA-256 using native WebCrypto when available. */
export const sha256HexFast = async (bytes: Uint8Array): Promise<BlobHash> => {
  const subtle = globalThis.crypto?.subtle;

  if (subtle) {
    return bytesToHex(
      new Uint8Array(await subtle.digest('SHA-256', toCryptoBytes(bytes)))
    ) as BlobHash;
  }

  return sha256HexSync(bytes) as BlobHash;
};

/**
 * Derives an opaque, epoch-keyed 256-bit remote slot ID using RFC 5869 HKDF-SHA-256.
 * Uses a fixed domain salt and binds `(spaceId, domainId, epochId, hash)` injectively in `info`.
 */
export const deriveBlobSlotId = async (
  epochKey: CryptoKey,
  options: Readonly<{
    domainId: string;
    epochId: KeyEpochId;
    hash: BlobHash;
    spaceId: string;
  }>
): Promise<BlobHash> => {
  const info = encodeInjectiveFields([
    DOMAIN_SLOT_ID,
    options.spaceId,
    options.domainId,
    options.epochId,
    options.hash,
  ]);

  try {
    const bits = await deriveEpochBits(epochKey, {
      bits: 256,
      info,
      salt: SLOT_ID_SALT,
    });

    return bytesToHex(bits) as BlobHash;
  } catch (error) {
    if (
      error instanceof LocalSyncError &&
      error.code === 'unsupported-crypto'
    ) {
      throw new BlobStoreError('unsupported-crypto', error.message, {
        cause: error,
      });
    }
    throw new BlobStoreError(
      'key-unavailable',
      'Failed to derive blob slot ID from epoch key.',
      { cause: error }
    );
  }
};

/** Imports a raw 32-byte per-object AES-256-GCM content key as a non-extractable `CryptoKey`. */
export const importContentKey = async (
  rawBytes: Uint8Array
): Promise<CryptoKey> => {
  if (rawBytes.byteLength !== 32) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Blob content key must be strictly 32 bytes.'
    );
  }

  return getSubtle().importKey(
    'raw',
    toCryptoBytes(rawBytes),
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
};

/** Generates fresh per-object cryptographic material (`objectId`, 256-bit `contentKey`, 8-byte `ivPrefix`). */
export const generateObjectCrypto = async (): Promise<
  Readonly<{
    contentKey: CryptoKey;
    contentKeyRaw: Uint8Array;
    ivPrefix: Uint8Array;
    objectId: string;
  }>
> => {
  const contentKeyRaw = getRandomBytes(32);
  const ivPrefix = getRandomBytes(8);
  const objectId = generateObjectId();
  const contentKey = await importContentKey(contentKeyRaw);

  return Object.freeze({ contentKey, contentKeyRaw, ivPrefix, objectId });
};

const chunkIv = (
  ivPrefix: Uint8Array,
  chunkIndex: number
): Uint8Array<ArrayBuffer> => {
  if (
    !Number.isInteger(chunkIndex) ||
    chunkIndex < 0 ||
    chunkIndex > MAX_BLOB_CHUNK_INDEX
  ) {
    throw new BlobStoreError(
      'invalid-argument',
      `Chunk index ${String(chunkIndex)} exceeds 32-bit IV counter bounds.`
    );
  }

  const buf = new ArrayBuffer(12);
  const view = new Uint8Array(buf);
  const dv = new DataView(buf);

  view.set(ivPrefix, 0);
  dv.setUint32(8, chunkIndex, false);

  return view;
};

const chunkAad = (
  spaceId: string,
  domainId: string,
  objectId: string,
  chunkIndex: number
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_CHUNK_AAD,
    spaceId,
    domainId,
    objectId,
    String(chunkIndex),
  ]);

/** Encrypts one chunk with per-object AES-256-GCM key, unique counter IV, and injective AAD. */
export const encryptBlobChunk = async (
  contentKey: CryptoKey,
  options: Readonly<{
    chunkIndex: number;
    domainId: string;
    ivPrefix: Uint8Array;
    objectId: string;
    plaintext: Uint8Array;
    spaceId: string;
  }>
): Promise<Uint8Array> => {
  const iv = chunkIv(options.ivPrefix, options.chunkIndex);
  const additionalData = chunkAad(
    options.spaceId,
    options.domainId,
    options.objectId,
    options.chunkIndex
  );

  const cipher = await getSubtle().encrypt(
    { additionalData, iv, name: 'AES-GCM' },
    contentKey,
    toCryptoBytes(options.plaintext)
  );

  return new Uint8Array(cipher);
};

/** Decrypts and authenticates one chunk with per-object AES-256-GCM key and injective AAD. */
export const decryptBlobChunk = async (
  contentKey: CryptoKey,
  options: Readonly<{
    chunkIndex: number;
    ciphertext: Uint8Array;
    domainId: string;
    ivPrefix: Uint8Array;
    objectId: string;
    spaceId: string;
  }>
): Promise<Uint8Array> => {
  const iv = chunkIv(options.ivPrefix, options.chunkIndex);
  const additionalData = chunkAad(
    options.spaceId,
    options.domainId,
    options.objectId,
    options.chunkIndex
  );

  try {
    const plain = await getSubtle().decrypt(
      { additionalData, iv, name: 'AES-GCM' },
      contentKey,
      toCryptoBytes(options.ciphertext)
    );

    return new Uint8Array(plain);
  } catch (error) {
    throw new BlobStoreError(
      'corrupt-chunk',
      `Failed to decrypt or authenticate chunk ${options.chunkIndex} of object ${options.objectId}.`,
      { cause: error }
    );
  }
};

/** Validates and verifies the E2EE `KeyEpochRecord` causal DAG for `(spaceId, domainId)`. */
export const verifyBlobEpochGraph = async (
  e2ee: BlobE2eeConfig
): Promise<VerifiedKeyEpochGraph> => {
  const records = e2ee.epochs();
  const result = await verifyKeyEpochGraph(records, {
    docId: e2ee.domainId,
    spaceId: e2ee.spaceId,
    trustedGenesisEpochId: e2ee.trustedGenesisEpochId,
  });

  if (!result.ok) {
    throw new BlobStoreError(
      'unauthorized-writer',
      `Blob E2EE key epoch graph verification failed (${result.reason}): ${result.message}`
    );
  }

  return result;
};

/** Resolves the verified causal ancestor subgraph ending at `epochId`. */
export const verifyBlobAncestorGraph = async (
  verifiedGraph: VerifiedKeyEpochGraph,
  epochId: KeyEpochId,
  spaceId: string,
  domainId: string
): Promise<VerifiedKeyEpochGraph> => {
  const ancestors = ancestorEpochsOf(verifiedGraph.epochs, epochId);

  if (ancestors.length === verifiedGraph.epochs.length) {
    return verifiedGraph;
  }
  const genesis = verifiedGraph.epochs.find((e) => e.depth === 0);

  if (!genesis || ancestors.length === 0) {
    return verifiedGraph;
  }
  const verified = await verifyKeyEpochGraph(ancestors, {
    docId: domainId,
    spaceId,
    trustedGenesisEpochId: genesis.epochId,
  });

  return verified.ok ? verified : verifiedGraph;
};

/** Resolves the non-extractable HKDF epoch key via `e2ee.resolveEpochKey` or `unwrapEpochKey`. */
export const resolveBlobEpochKey = async (
  e2ee: BlobE2eeConfig,
  epochRecord: KeyEpochRecord,
  verifiedGraph?: VerifiedKeyEpochGraph
): Promise<CryptoKey | null> => {
  if (e2ee.resolveEpochKey) {
    return e2ee.resolveEpochKey(epochRecord.epochId);
  }
  const unwrapped = await unwrapEpochKey(
    epochRecord,
    e2ee.identity,
    verifiedGraph ? { verifiedGraph } : undefined
  );

  return unwrapped.ok ? unwrapped.epochKey : null;
};

/** Seals a `BlobSlotPayload` inside a mandatory Ed25519-signed `#7` `EncryptedEnvelope` (`kind: 'blob'`). */
export const sealBlobSlotEnvelope = async (
  options: Readonly<{
    domainId: string;
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    identity: DeviceIdentity;
    payload: EncryptedBlobSlotPayload;
    spaceId: string;
  }>
): Promise<Uint8Array> => {
  try {
    const plaintext = UTF8_ENCODER.encode(JSON.stringify(options.payload));
    const envelope = await encryptEnvelope({
      docId: options.domainId,
      epochKey: options.epochKey,
      epochRecord: options.epochRecord,
      identity: options.identity,
      kind: 'blob',
      plaintext,
      spaceId: options.spaceId,
    });

    return UTF8_ENCODER.encode(JSON.stringify(envelope));
  } catch (error) {
    if (error instanceof BlobStoreError) throw error;
    if (
      error instanceof LocalSyncError &&
      error.code === 'unsupported-crypto'
    ) {
      throw new BlobStoreError('unsupported-crypto', error.message, {
        cause: error,
      });
    }
    throw new BlobStoreError(
      'unauthorized-writer',
      'Failed to seal encrypted blob slot envelope.',
      { cause: error }
    );
  }
};

const validateSlotPayload = (
  raw: unknown,
  expectedHash: BlobHash
): EncryptedBlobSlotPayload => {
  if (
    !isPlainObject(raw) ||
    raw.version !== 1 ||
    !isBlobHash(raw.hash) ||
    raw.hash !== expectedHash ||
    !isValidObjectId(raw.objectId) ||
    typeof raw.size !== 'number' ||
    !Number.isSafeInteger(raw.size) ||
    raw.size < 0 ||
    typeof raw.chunkSize !== 'number' ||
    !Number.isInteger(raw.chunkSize) ||
    raw.chunkSize < MIN_BLOB_CHUNK_BYTES ||
    raw.chunkSize > MAX_BLOB_CHUNK_BYTES ||
    typeof raw.chunkCount !== 'number' ||
    !Number.isInteger(raw.chunkCount) ||
    raw.chunkCount < 0 ||
    typeof raw.contentKey !== 'string' ||
    typeof raw.ivPrefix !== 'string'
  ) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Decrypted blob slot payload failed schema or hash validation.'
    );
  }

  const expectedChunks =
    raw.size === 0 ? 0 : Math.ceil(raw.size / raw.chunkSize);

  if (
    raw.chunkCount !== expectedChunks ||
    (raw.size === 0 && raw.hash !== EMPTY_SHA256_HEX) ||
    (raw.size > 0 && raw.hash === EMPTY_SHA256_HEX)
  ) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Decrypted blob slot size, hash, and chunkCount are inconsistent.'
    );
  }

  return Object.freeze({
    chunkCount: raw.chunkCount,
    chunkSize: raw.chunkSize,
    contentKey: raw.contentKey,
    hash: raw.hash,
    ivPrefix: raw.ivPrefix,
    objectId: raw.objectId,
    size: raw.size,
    version: 1,
  });
};

/**
 * Verifies Ed25519 signature, write role, epoch chain, and decrypts a `#7` `EncryptedEnvelope` (`kind: 'blob'`).
 * Fails closed on unsigned envelopes, `'read'` writers, revoked writers, or hash mismatch.
 */
export const openBlobSlotEnvelope = async (
  options: Readonly<{
    bytes: Uint8Array;
    domainId: string;
    epochRecord: KeyEpochRecord;
    expectedHash: BlobHash;
    identity: DeviceIdentity;
    spaceId: string;
    verifiedGraph: VerifiedKeyEpochGraph;
  }>
): Promise<OpenedBlobSlot> => {
  let parsedEnvelope: unknown;

  try {
    parsedEnvelope = JSON.parse(UTF8_DECODER.decode(options.bytes));
  } catch (error) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Encrypted blob slot envelope is not valid UTF-8 JSON.',
      { cause: error }
    );
  }

  if (
    !isPlainObject(parsedEnvelope) ||
    parsedEnvelope.kind !== 'blob' ||
    parsedEnvelope.spaceId !== options.spaceId ||
    parsedEnvelope.docId !== options.domainId ||
    parsedEnvelope.epochId !== options.epochRecord.epochId
  ) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Encrypted blob slot envelope header does not match expected domain or epoch.'
    );
  }

  if (options.verifiedGraph.excludedEpochIds.has(options.epochRecord.epochId)) {
    throw new BlobStoreError(
      'unauthorized-writer',
      `Blob manifest epoch ${options.epochRecord.epochId} is excluded by causal authority.`
    );
  }

  // Verify the writer was actually added and granted write access by a NON-EXCLUDED epoch
  // in `Anc(epochRecord)` of the full verified graph (preventing a writer added on an excluded
  // compromised-admin branch from sealing blobs under a downstream non-excluded child epoch).
  const fullAncestors = ancestorEpochsOf(
    options.verifiedGraph.epochs,
    options.epochRecord.epochId
  );
  const nonExcludedAncestors = fullAncestors.filter(
    (ep) => !options.verifiedGraph.excludedEpochIds.has(ep.epochId)
  );
  const writerHasNonExcludedAdd = nonExcludedAncestors.some((ep) =>
    ep.ops.some(
      (op) =>
        op.kind === 'add' &&
        op.member.deviceId === parsedEnvelope.writerDeviceId
    )
  );
  const writerHasNonExcludedWriteGrant = nonExcludedAncestors.some((ep) =>
    ep.ops.some(
      (op) =>
        (op.kind === 'add' &&
          op.member.deviceId === parsedEnvelope.writerDeviceId &&
          (op.member.role === 'admin' || op.member.role === 'edit')) ||
        (op.kind === 'set-role' &&
          op.deviceId === parsedEnvelope.writerDeviceId &&
          (op.role === 'admin' || op.role === 'edit'))
    )
  );

  if (!writerHasNonExcludedAdd || !writerHasNonExcludedWriteGrant) {
    throw new BlobStoreError(
      'unauthorized-writer',
      `Blob manifest writer "${String(parsedEnvelope.writerDeviceId)}" lacks non-excluded authorization in epoch ${options.epochRecord.epochId}.`
    );
  }

  // Historical immutable content-addressed blobs verified under an earlier epoch remain
  // readable/rewrappable/reencryptable even if their original editor is later revoked in a
  // newer epoch (the writer's role in `epochRecord` is still enforced fail-closed, and the
  // decrypted slot must bind `payload.hash === expectedHash`).
  const ancestorGraph = await verifyBlobAncestorGraph(
    options.verifiedGraph,
    options.epochRecord.epochId,
    options.spaceId,
    options.domainId
  );

  const envelope = parsedEnvelope as EncryptedEnvelope;
  const result = await decryptEnvelope({
    envelope,
    expectedDocId: options.domainId,
    expectedSpaceId: options.spaceId,
    identity: options.identity,
    verifiedGraph: ancestorGraph,
  });

  if (!result.ok) {
    if (result.reason === 'unauthorized' || result.reason === 'stale-epoch') {
      throw new BlobStoreError(
        'unauthorized-writer',
        `Blob manifest writer is unauthorized or revoked in this key epoch (${result.reason}).`
      );
    }
    if (
      result.reason === 'key-unavailable' ||
      result.reason === 'key-pending'
    ) {
      throw new BlobStoreError(
        'key-unavailable',
        'Epoch key is unavailable to decrypt blob manifest.'
      );
    }
    throw new BlobStoreError(
      'corrupt-manifest',
      `Encrypted blob slot failed verification (${result.reason}).`
    );
  }

  let parsedPayload: unknown;

  try {
    parsedPayload = JSON.parse(UTF8_DECODER.decode(result.plaintext));
  } catch (error) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Decrypted blob slot payload is not valid UTF-8 JSON.',
      { cause: error }
    );
  }

  const payload = validateSlotPayload(parsedPayload, options.expectedHash);
  const contentKeyRaw = fromBase64Url(payload.contentKey);
  const ivPrefix = fromBase64Url(payload.ivPrefix);

  if (
    !contentKeyRaw ||
    contentKeyRaw.byteLength !== 32 ||
    !ivPrefix ||
    ivPrefix.byteLength !== 8
  ) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Decrypted blob slot carries malformed contentKey or ivPrefix.'
    );
  }

  const contentKey = await importContentKey(contentKeyRaw);

  return Object.freeze({
    contentKey,
    contentKeyRaw,
    epochId: options.epochRecord.epochId,
    ivPrefix,
    payload,
    writerDeviceId: envelope.writerDeviceId,
  });
};
