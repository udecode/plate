import { canonicalJsonString as coreCanonicalJsonString } from '../../core/canonical-digest';
import {
  fromBase64Url,
  sha256HexBytes,
  toBase64Url,
  toCryptoBytes,
} from '../wire/did-key';
import { isPlainObject } from '../wire/json';
import type { VersionVector } from './coordinates';
import { LocalSyncError } from './errors';
import type {
  E2eeMemberRole,
  EpochMembershipOp,
  RatchetConflictResolution,
  RatchetEpochMember,
  RatchetMemberInput,
  ReconstructedRatchetTree,
} from './ratchet-tree';

export const mustMapGet = <K, V>(
  map: ReadonlyMap<K, V>,
  key: K,
  label: string
): V => {
  const value = map.get(key);

  if (value === undefined) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      `Missing ${label} for key "${String(key)}".`
    );
  }

  return value;
};

declare const keyEpochIdBrand: unique symbol;

/** Content-addressed SHA-256 hex digest identifying one signed `KeyEpochRecord`. */
export type KeyEpochId = string & { readonly [keyEpochIdBrand]: true };

const KEY_EPOCH_ID_PATTERN = /^[0-9a-f]{64}$/;
export const UTF8_ENCODER = new TextEncoder();
export const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const DOMAIN_EPOCH_ID = 'local-sync-e2ee-v2:epoch-id\u0000';
const DOMAIN_EPOCH_SIG = 'local-sync-e2ee-v2:epoch-sig\u0000';
export const DOMAIN_ENVELOPE_KEY = 'local-sync-e2ee-v1:envelope-key';
export const DOMAIN_ENVELOPE_AAD = 'local-sync-e2ee-v1:envelope-aad';
export const DOMAIN_ENVELOPE_SIG = 'local-sync-e2ee-v1:envelope-sig\u0000';
export const DOMAIN_ENVELOPE_V2_KEY = 'local-sync-e2ee-v2:envelope-key';
export const DOMAIN_ENVELOPE_V2_AAD = 'local-sync-e2ee-v2:envelope-aad';
export const DOMAIN_ENVELOPE_V2_SIG = 'local-sync-e2ee-v2:envelope-sig\u0000';
export const DOMAIN_DEK_SLOT_KEY = 'local-sync-e2ee-v2:dek-slot-key';
export const DOMAIN_DEK_SLOT_AAD = 'local-sync-e2ee-v2:dek-slot-aad';
export const DOMAIN_DEK_SLOT_SIG = 'local-sync-e2ee-v2:dek-slot-sig\u0000';
export const DOMAIN_SUBKEY = 'local-sync-e2ee-v1:subkey\u0000';

/** Runtime type guard for branded content-addressed `KeyEpochId`. */
export const isValidKeyEpochId = (value: unknown): value is KeyEpochId =>
  typeof value === 'string' && KEY_EPOCH_ID_PATTERN.test(value);

/** Parses and validates a 64-char lowercase hex `KeyEpochId`, or returns `null`. */
export const parseKeyEpochId = (value: string): KeyEpochId | null =>
  isValidKeyEpochId(value) ? value : null;

export const getSubtle = (): SubtleCrypto => {
  const subtle = globalThis.crypto?.subtle;

  if (!subtle) {
    throw new LocalSyncError(
      'unsupported-crypto',
      'WebCrypto (globalThis.crypto.subtle) is unavailable in this runtime.'
    );
  }

  return subtle;
};

export const wrapUnsupportedCrypto = (
  error: unknown,
  operation: string
): never => {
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

/** Canonical deterministic JSON serialization with sorted keys. */
export const canonicalJsonString = (value: unknown): string => {
  try {
    return coreCanonicalJsonString(value);
  } catch (error) {
    throw new LocalSyncError(
      'invalid-payload',
      error instanceof Error ? error.message : String(error)
    );
  }
};

/** Computes lowercase hex SHA-256 digest of a UTF-8 string. */
export const sha256Hex = (text: string): Promise<string> =>
  sha256HexBytes(UTF8_ENCODER.encode(text));

export type { E2eeMemberRole, EpochMembershipOp };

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

/** Member input accepted by `createGenesisKeyEpoch` and `rotateKeyEpoch` (`addMembers`). */
export type E2eeMemberInput = Readonly<{
  agreementPublicKey: string;
  algorithm?: 'ed25519-x25519';
  deviceId: string;
  role: E2eeMemberRole;
  signingPublicKey: string;
}>;

/** Materialized authorized member entry with assigned BeeKEM `leafIndex`. */
export type E2eeEpochMember = DevicePublicIdentity &
  Readonly<{
    leafIndex: number;
    role: E2eeMemberRole;
  }>;

/** One encrypted 32-byte path/node secret targeting a BeeKEM tree node. */
export type TreePathCiphertext = Readonly<{
  ciphertext: string;
  ephemeralPublicKey: string;
  iv: string;
  targetNodeEpochId: KeyEpochId | 'leaf' | 'self';
  targetNodeIndex: number;
}>;

/** One internal path update entry inside a BeeKEM `RatchetTreeUpdate`. */
export type RatchetTreePathEntry = Readonly<{
  ciphertexts: readonly TreePathCiphertext[];
  derivedFromChild?: number;
  nodeIndex: number;
  publicKey: string;
  secretCommit: string;
}>;

/** Compact O(log N) BeeKEM ratchet-tree update committed by one `KeyEpochRecord`. */
export type RatchetTreeUpdate = Readonly<{
  activeRootIndex: number;
  capacity: number;
  path: readonly RatchetTreePathEntry[];
  senderLeafIndex: number;
  senderWrap?: TreePathCiphertext;
  treeHash: string;
}>;

/** Deterministic conflict-resolution audit entry produced by causal DAG convergence. */
export type EpochConflictResolution = Readonly<{
  deviceId: string;
  kind: RatchetConflictResolution['kind'];
  winningEpochId: KeyEpochId;
}>;

/** Side-channel signed causal DAG membership and BeeKEM key-rotation record (version 2). */
export type KeyEpochRecord = Readonly<{
  checkpointEnvelopeId?: string;
  conflictResolutions?: readonly EpochConflictResolution[];
  createdAt: number;
  /** Causal DAG depth (`0` for genesis, `max(parent.depth) + 1` for rotations/merges). */
  depth: number;
  docId: string;
  /** Content-addressed SHA-256 hex digest of the canonical unsigned epoch record. */
  epochId: KeyEpochId;
  /** SHA-256 digest of the canonical materialized member table after applying this epoch. */
  membersHash: string;
  /** Explicit signed membership deltas applied by this epoch. */
  ops: readonly EpochMembershipOp[];
  /** Causal parent epoch IDs (`[]` for genesis, `[p]` for rotation, sorted `[p1, p2, ...]` for merge). */
  parentEpochIds: readonly KeyEpochId[];
  revokedCutoff?: VersionVector;
  revokedDeviceIds: readonly string[];
  sig: string;
  signerDeviceId: string;
  spaceId: string;
  tree: RatchetTreeUpdate;
  version: 2;
}>;

/** Result of creating or rotating a key epoch. */
export type KeyEpochResult = Readonly<{
  /** Non-extractable HKDF `CryptoKey` (`['deriveKey', 'deriveBits']`) for envelope and `#11` blob subkeys. */
  epochKey: CryptoKey;
  epochRecord: KeyEpochRecord;
  members: readonly E2eeEpochMember[];
}>;

/** Verified causal epoch DAG state returned by `verifyKeyEpochGraph`. */
export type VerifiedKeyEpochGraph = Readonly<{
  conflictResolutions: readonly EpochConflictResolution[];
  convergedMembers: readonly E2eeEpochMember[];
  epochs: readonly KeyEpochRecord[];
  excludedEpochIds: ReadonlySet<KeyEpochId>;
  hasConcurrentHeads: boolean;
  heads: readonly KeyEpochRecord[];
  latestEpoch: KeyEpochRecord;
  membersByEpochId: ReadonlyMap<KeyEpochId, readonly E2eeEpochMember[]>;
  ok: true;
  /** Highest-depth non-excluded head whose member set contains zero concurrently revoked devices, or `null` when merge is required before writing. */
  safeWriteHead: KeyEpochRecord | null;
}>;

/** Discriminated verification outcome for `verifyKeyEpochGraph`. */
export type VerifyKeyEpochGraphResult =
  | VerifiedKeyEpochGraph
  | Readonly<{
      failedEpochId?: KeyEpochId;
      message: string;
      ok: false;
      reason: 'invalid';
    }>;

/** Typed unreadable reasons for E2EE envelope processing. */
export type UnreadableEnvelopeReason =
  | 'crypto-shredded'
  | 'invalid-ciphertext'
  | 'invalid-signature'
  | 'key-pending'
  | 'key-unavailable'
  | 'stale-epoch'
  | 'unauthorized'
  | 'unsupported-version';

/** Jazz-style lagging-writer / concurrent-branch delivery classification. */
export type EnvelopeLagStatus =
  | 'concurrent-branch'
  | 'current'
  | 'lagging'
  | 'revoked-cutoff';

/** Audit metadata attached to verified/decrypted envelopes. */
export type EnvelopeAuditMetadata = Readonly<{
  epochDepth: number;
  epochId: KeyEpochId;
  epochLag: number;
  headEpochIds: readonly KeyEpochId[];
  status: EnvelopeLagStatus;
  writerAuthorizedAtHead: boolean;
  writerDeviceId: string;
}>;

/** Aggregated lagging-writer audit record exposed by `localSync.laggingWriters()`. */
export type LaggingWriterSummary = EnvelopeAuditMetadata &
  Readonly<{
    count: number;
    docId: string;
    firstRecordedAt: number;
    lastRecordedAt: number;
    latestEnvelopeId: string;
    outcome: 'accepted' | 'rejected';
    reason?:
      | UnreadableEnvelopeReason
      | 'delivery-failed'
      | 'rotation-check-failed';
  }>;

export type UnsignedEpochRecord = Omit<KeyEpochRecord, 'epochId' | 'sig'>;

export type VerifiedGraphInternals = Readonly<{
  ancestorsByEpochId: ReadonlyMap<string, ReadonlySet<string>>;
  defeatedRevocations: ReadonlyMap<string, ReadonlySet<string>>;
  epochsById: ReadonlyMap<KeyEpochId, KeyEpochRecord>;
  subtreeHashCache: Map<string, string>;
  treesByEpochId: ReadonlyMap<string, ReconstructedRatchetTree>;
}>;

// Automatic internal caches: zero public keyring boilerplate, GC-collected with their owner objects.
export const graphInternalsMap = new WeakMap<
  VerifiedKeyEpochGraph,
  VerifiedGraphInternals
>();
const identityNodeKeyCache = new WeakMap<
  DeviceIdentity,
  Map<string, Readonly<{ privateKey: CryptoKey; publicKeyB64: string }>>
>();
export const epochKeyRoleCache = new WeakMap<
  CryptoKey,
  Readonly<{ deviceId: string; epochId: KeyEpochId; role: E2eeMemberRole }>
>();

export const getIdentityNodeCache = (identity: DeviceIdentity) => {
  let cache = identityNodeKeyCache.get(identity);

  if (!cache) {
    cache = new Map();
    identityNodeKeyCache.set(identity, cache);
  }

  return cache;
};

const randomDeviceId = (): string => {
  const bytes = new Uint8Array(12);

  crypto.getRandomValues(bytes);

  return `dev-${toBase64Url(bytes)}`;
};

export const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

export const isValidRole = (value: unknown): value is E2eeMemberRole =>
  value === 'admin' || value === 'edit' || value === 'read';

export const normalizeMemberInput = (
  member: E2eeMemberInput
): RatchetMemberInput => {
  if (
    !isPlainObject(member) ||
    !isNonEmptyString(member.deviceId) ||
    (member.algorithm !== undefined && member.algorithm !== 'ed25519-x25519') ||
    !isValidRole(member.role)
  ) {
    throw new LocalSyncError('invalid-key', 'Invalid E2eeMemberInput.');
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
    deviceId: member.deviceId,
    role: member.role,
    signingPublicKey: member.signingPublicKey,
  });
};

export const toPublicEpochMembers = (
  members: readonly RatchetEpochMember[]
): readonly E2eeEpochMember[] =>
  Object.freeze(
    members.map((m) =>
      Object.freeze({
        agreementPublicKey: m.agreementPublicKey,
        algorithm: 'ed25519-x25519' as const,
        deviceId: m.deviceId,
        leafIndex: m.leafIndex,
        role: m.role,
        signingPublicKey: m.signingPublicKey,
      })
    )
  );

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

export const computeEpochId = async (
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

export const epochSignatureBytes = (
  unsigned: UnsignedEpochRecord,
  epochId: KeyEpochId
): Uint8Array<ArrayBuffer> =>
  toCryptoBytes(
    UTF8_ENCODER.encode(
      `${DOMAIN_EPOCH_SIG}${canonicalJsonString({ ...unsigned, epochId })}`
    )
  );

export const verifyEd25519 = async (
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
