import { canonicalJsonString as coreCanonicalJsonString } from '../../core/canonical-digest';
import {
  encodeInjectiveFields,
  fromBase64Url,
  sha256HexBytes,
  toBase64Url,
  toCryptoBytes,
} from '../wire/did-key';
import { isPlainObject } from '../wire/json';
import {
  isValidPeerId,
  normalizeVersionVector,
  parsePeerId,
  type VersionVector,
  versionVectorGet,
} from './coordinates';
import { LocalSyncError } from './errors';
import {
  buildRatchetTreeUpdate,
  computeMembersHash,
  type E2eeMemberRole,
  type EpochMembershipOp,
  type RatchetConflictResolution,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetMemberInput,
  type ReconstructedRatchetTree,
  resolveCausalAuthorityDag,
  sortMembershipOps,
  unwrapRatchetEpochKey,
  verifyAndApplyRatchetTreeUpdate,
} from './ratchet-tree';

const mustMapGet = <K, V>(map: ReadonlyMap<K, V>, key: K, label: string): V => {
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
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const DOMAIN_EPOCH_ID = 'local-sync-e2ee-v2:epoch-id\u0000';
const DOMAIN_EPOCH_SIG = 'local-sync-e2ee-v2:epoch-sig\u0000';
const DOMAIN_ENVELOPE_KEY = 'local-sync-e2ee-v1:envelope-key';
const DOMAIN_ENVELOPE_AAD = 'local-sync-e2ee-v1:envelope-aad';
const DOMAIN_ENVELOPE_SIG = 'local-sync-e2ee-v1:envelope-sig\u0000';
const DOMAIN_ENVELOPE_V2_KEY = 'local-sync-e2ee-v2:envelope-key';
const DOMAIN_ENVELOPE_V2_AAD = 'local-sync-e2ee-v2:envelope-aad';
const DOMAIN_ENVELOPE_V2_SIG = 'local-sync-e2ee-v2:envelope-sig\u0000';
const DOMAIN_DEK_SLOT_KEY = 'local-sync-e2ee-v2:dek-slot-key';
const DOMAIN_DEK_SLOT_AAD = 'local-sync-e2ee-v2:dek-slot-aad';
const DOMAIN_DEK_SLOT_SIG = 'local-sync-e2ee-v2:dek-slot-sig\u0000';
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

export { encodeInjectiveFields, sha256HexBytes };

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
const sha256Hex = (text: string): Promise<string> =>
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

type UnsignedEpochRecord = Omit<KeyEpochRecord, 'epochId' | 'sig'>;

type VerifiedGraphInternals = Readonly<{
  ancestorsByEpochId: ReadonlyMap<string, ReadonlySet<string>>;
  defeatedRevocations: ReadonlyMap<string, ReadonlySet<string>>;
  epochsById: ReadonlyMap<KeyEpochId, KeyEpochRecord>;
  subtreeHashCache: Map<string, string>;
  treesByEpochId: ReadonlyMap<string, ReconstructedRatchetTree>;
}>;

// Automatic internal caches: zero public keyring boilerplate, GC-collected with their owner objects.
const graphInternalsMap = new WeakMap<
  VerifiedKeyEpochGraph,
  VerifiedGraphInternals
>();
const identityNodeKeyCache = new WeakMap<
  DeviceIdentity,
  Map<string, Readonly<{ privateKey: CryptoKey; publicKeyB64: string }>>
>();
const epochKeyRoleCache = new WeakMap<
  CryptoKey,
  Readonly<{ deviceId: string; epochId: KeyEpochId; role: E2eeMemberRole }>
>();

const getIdentityNodeCache = (identity: DeviceIdentity) => {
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

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isValidRole = (value: unknown): value is E2eeMemberRole =>
  value === 'admin' || value === 'edit' || value === 'read';

const normalizeMemberInput = (member: E2eeMemberInput): RatchetMemberInput => {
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

const toPublicEpochMembers = (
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

const isValidMembershipOp = (op: unknown): op is EpochMembershipOp => {
  if (!isPlainObject(op) || typeof op.kind !== 'string') return false;
  if (op.kind === 'add') {
    if (!isPlainObject(op.member)) return false;
    if (
      !isNonEmptyString(op.member.deviceId) ||
      !isValidRole(op.member.role) ||
      !isNonEmptyString(op.member.signingPublicKey) ||
      !isNonEmptyString(op.member.agreementPublicKey)
    ) {
      return false;
    }
    const s = fromBase64Url(op.member.signingPublicKey);
    const a = fromBase64Url(op.member.agreementPublicKey);

    return (
      s !== null && s.byteLength === 32 && a !== null && a.byteLength === 32
    );
  }
  if (op.kind === 'revoke') {
    return isNonEmptyString(op.deviceId);
  }
  if (op.kind === 'set-role') {
    return isNonEmptyString(op.deviceId) && isValidRole(op.role);
  }
  if (op.kind === 'rotate-leaf-key') {
    if (
      !isNonEmptyString(op.deviceId) ||
      !isNonEmptyString(op.agreementPublicKey)
    ) {
      return false;
    }
    const a = fromBase64Url(op.agreementPublicKey);

    return a !== null && a.byteLength === 32;
  }

  return false;
};

const isValidTreeCiphertext = (ct: unknown): ct is TreePathCiphertext => {
  if (!isPlainObject(ct)) return false;
  if (
    !isNonEmptyString(ct.ciphertext) ||
    !isNonEmptyString(ct.ephemeralPublicKey) ||
    !isNonEmptyString(ct.iv) ||
    typeof ct.targetNodeIndex !== 'number' ||
    !Number.isSafeInteger(ct.targetNodeIndex) ||
    ct.targetNodeIndex < 0
  ) {
    return false;
  }
  const targetEpoch = ct.targetNodeEpochId;

  return (
    targetEpoch === 'leaf' ||
    targetEpoch === 'self' ||
    isValidKeyEpochId(targetEpoch)
  );
};

const VALID_CONFLICT_RESOLUTION_KINDS = new Set<string>([
  'compromised-admin-branch-excluded',
  'leaf-slot-relocated',
  'mutual-admin-tiebreak',
  'revoke-beats-add',
  'role-downgrade-wins',
]);

const MAX_VERIFIED_SIG_CACHE = 4096;
const verifiedEpochSigCache = new Map<string, true>();

const verifyCachedEpochEd25519 = async (
  epochId: KeyEpochId,
  signingPublicKey: string,
  sig: string,
  payload: Uint8Array<ArrayBuffer>
): Promise<boolean> => {
  const key = `${epochId}:${signingPublicKey}:${sig}`;

  if (verifiedEpochSigCache.has(key)) return true;
  const ok = await verifyEd25519(signingPublicKey, sig, payload);

  if (ok) {
    if (verifiedEpochSigCache.size >= MAX_VERIFIED_SIG_CACHE) {
      const oldest = verifiedEpochSigCache.keys().next().value;

      if (oldest !== undefined) verifiedEpochSigCache.delete(oldest);
    }
    verifiedEpochSigCache.set(key, true);
  }

  return ok;
};

const isValidRevokedCutoff = (value: unknown): value is VersionVector => {
  if (!isPlainObject(value)) return false;
  for (const [peer, count] of Object.entries(value)) {
    if (
      !isNonEmptyString(peer) ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0
    ) {
      return false;
    }
  }

  return true;
};

const isValidConflictResolutions = (
  value: unknown
): value is readonly EpochConflictResolution[] => {
  if (!Array.isArray(value)) return false;
  for (const entry of value) {
    if (
      !isPlainObject(entry) ||
      !isNonEmptyString(entry.deviceId) ||
      typeof entry.kind !== 'string' ||
      !VALID_CONFLICT_RESOLUTION_KINDS.has(entry.kind) ||
      !isValidKeyEpochId(entry.winningEpochId)
    ) {
      return false;
    }
  }

  return true;
};

const validateOpsWithinEpoch = (
  ops: readonly EpochMembershipOp[]
): string | null => {
  const membershipOpByDevice = new Map<string, 'add' | 'revoke' | 'set-role'>();
  const rotatedKeyDevices = new Set<string>();

  for (const op of ops) {
    if (op.kind === 'add') {
      const id = op.member.deviceId;

      if (membershipOpByDevice.has(id)) {
        return `Duplicate or conflicting membership op for device "${id}" in one epoch.`;
      }
      if (rotatedKeyDevices.has(id)) {
        return `Device "${id}" cannot combine add and rotate-leaf-key in one epoch.`;
      }
      membershipOpByDevice.set(id, 'add');
    } else if (op.kind === 'revoke' || op.kind === 'set-role') {
      const id = op.deviceId;

      if (membershipOpByDevice.has(id)) {
        return `Duplicate or conflicting membership op for device "${id}" in one epoch.`;
      }
      if (op.kind === 'revoke' && rotatedKeyDevices.has(id)) {
        return `Device "${id}" cannot combine revoke and rotate-leaf-key in one epoch.`;
      }
      membershipOpByDevice.set(id, op.kind);
    } else if (op.kind === 'rotate-leaf-key') {
      const id = op.deviceId;

      if (rotatedKeyDevices.has(id)) {
        return `Duplicate rotate-leaf-key op for device "${id}" in one epoch.`;
      }
      const existingKind = membershipOpByDevice.get(id);

      if (existingKind === 'add' || existingKind === 'revoke') {
        return `Device "${id}" cannot combine ${existingKind} and rotate-leaf-key in one epoch.`;
      }
      rotatedKeyDevices.add(id);
    }
  }

  return null;
};

const validateOpsAgainstAuthority = (
  ops: readonly EpochMembershipOp[],
  authorityMembers: readonly RatchetEpochMember[],
  depth: number
): string | null => {
  if (depth === 0) return null;
  const memberIds = new Set(authorityMembers.map((m) => m.deviceId));

  for (const op of ops) {
    if (op.kind === 'add') {
      if (memberIds.has(op.member.deviceId)) {
        return `Cannot add device "${op.member.deviceId}" because it is already an active member.`;
      }
    } else if (!memberIds.has(op.deviceId)) {
      return `Cannot apply ${op.kind} to non-member device "${op.deviceId}".`;
    }
  }

  return null;
};

const computeSetterInvalidationDeviceIds = (
  options: Readonly<{
    epochsById?: ReadonlyMap<string, RatchetEpochLike>;
    excludedEpochIds?: ReadonlySet<string>;
    nextMemberIds: ReadonlySet<string>;
    parentEpochCount: number;
    revokedAtParentConverged?: ReadonlySet<string>;
    revokedDeviceIds: readonly string[];
  }>
): readonly string[] => {
  const set = new Set<string>(options.revokedDeviceIds);

  if (options.parentEpochCount > 1) {
    for (const rev of options.revokedAtParentConverged ?? []) {
      if (!options.nextMemberIds.has(rev)) {
        set.add(rev);
      }
    }
    for (const exId of options.excludedEpochIds ?? []) {
      const ex = options.epochsById?.get(exId);

      if (ex && !options.nextMemberIds.has(ex.signerDeviceId)) {
        set.add(ex.signerDeviceId);
      }
    }
  }

  return [...set].sort();
};

const isValidRatchetTreeUpdateShape = (
  tree: unknown
): tree is RatchetTreeUpdate => {
  if (!isPlainObject(tree)) return false;
  if (
    typeof tree.activeRootIndex !== 'number' ||
    !Number.isSafeInteger(tree.activeRootIndex) ||
    tree.activeRootIndex < 0 ||
    typeof tree.capacity !== 'number' ||
    !Number.isSafeInteger(tree.capacity) ||
    tree.capacity < 1 ||
    typeof tree.senderLeafIndex !== 'number' ||
    !Number.isSafeInteger(tree.senderLeafIndex) ||
    tree.senderLeafIndex < 0 ||
    !isNonEmptyString(tree.treeHash) ||
    !Array.isArray(tree.path)
  ) {
    return false;
  }
  if (
    tree.senderWrap !== undefined &&
    !isValidTreeCiphertext(tree.senderWrap)
  ) {
    return false;
  }
  for (const entry of tree.path) {
    if (
      !isPlainObject(entry) ||
      typeof entry.nodeIndex !== 'number' ||
      !Number.isSafeInteger(entry.nodeIndex) ||
      !isNonEmptyString(entry.publicKey) ||
      !isNonEmptyString(entry.secretCommit) ||
      !Array.isArray(entry.ciphertexts) ||
      (entry.derivedFromChild !== undefined &&
        (typeof entry.derivedFromChild !== 'number' ||
          !Number.isSafeInteger(entry.derivedFromChild) ||
          entry.derivedFromChild < 0))
    ) {
      return false;
    }
    for (const ct of entry.ciphertexts) {
      if (!isValidTreeCiphertext(ct)) return false;
    }
  }

  return true;
};

/**
 * Extracts the minimal causal ancestry subgraph (`Anc([epochId]) U {epochId}`) from `epochs`.
 * Used by `#11` `workspace/blobs` so historical content-addressed blobs remain readable across DAG branches.
 */
export const ancestorEpochsOf = (
  epochs: readonly KeyEpochRecord[],
  epochId: KeyEpochId
): readonly KeyEpochRecord[] => {
  const byId = new Map<KeyEpochId, KeyEpochRecord>();

  for (const ep of epochs) {
    byId.set(ep.epochId, ep);
  }
  const visited = new Set<KeyEpochId>();
  const queue: KeyEpochId[] = [epochId];

  const result: KeyEpochRecord[] = [];

  while (queue.length > 0) {
    const id = queue.shift();

    if (id === undefined || visited.has(id)) continue;
    const ep = byId.get(id);

    if (!ep) continue;
    visited.add(id);
    result.push(ep);
    for (const pid of ep.parentEpochIds) {
      queue.push(pid);
    }
  }

  return Object.freeze(
    result.sort((a, b) =>
      a.depth !== b.depth
        ? a.depth - b.depth
        : a.epochId < b.epochId
          ? -1
          : a.epochId > b.epochId
            ? 1
            : 0
    )
  );
};

/**
 * Verifies a causal DAG of signed v2 BeeKEM `KeyEpochRecord`s anchored at `trustedGenesisEpochId`.
 * Validates schema, parent acyclicity, monotonic depths, content-addressed `epochId`s,
 * deterministic seniority-ordered authority convergence, `membersHash`, Ed25519 admin signatures,
 * revoked-setter blanking, and RFC 9420 §7.8 Merkle `treeHash`es.
 */
export const verifyKeyEpochGraph = async (
  records: readonly KeyEpochRecord[],
  options: Readonly<{
    docId: string;
    spaceId: string;
    trustedGenesisEpochId: KeyEpochId;
  }>
): Promise<VerifyKeyEpochGraphResult> => {
  if (records.length === 0) {
    return Object.freeze({
      message: 'Empty key epoch graph.',
      ok: false,
      reason: 'invalid' as const,
    });
  }

  const dedupedById = new Map<KeyEpochId, KeyEpochRecord>();

  for (const record of records) {
    if (
      !isPlainObject(record) ||
      record.version !== 2 ||
      !isValidKeyEpochId(record.epochId) ||
      !Number.isSafeInteger(record.depth) ||
      record.depth < 0 ||
      record.spaceId !== options.spaceId ||
      record.docId !== options.docId ||
      !Array.isArray(record.parentEpochIds) ||
      !Array.isArray(record.ops) ||
      !Array.isArray(record.revokedDeviceIds) ||
      !isNonEmptyString(record.membersHash) ||
      !isNonEmptyString(record.signerDeviceId) ||
      !isNonEmptyString(record.sig) ||
      typeof record.createdAt !== 'number' ||
      !Number.isFinite(record.createdAt) ||
      (record.revokedCutoff !== undefined &&
        !isValidRevokedCutoff(record.revokedCutoff)) ||
      (record.conflictResolutions !== undefined &&
        !isValidConflictResolutions(record.conflictResolutions)) ||
      (record.checkpointEnvelopeId !== undefined &&
        !isNonEmptyString(record.checkpointEnvelopeId)) ||
      !isValidRatchetTreeUpdateShape(record.tree)
    ) {
      return Object.freeze({
        ...(isPlainObject(record) && isValidKeyEpochId(record.epochId)
          ? { failedEpochId: record.epochId }
          : {}),
        message: 'Malformed v2 KeyEpochRecord.',
        ok: false,
        reason: 'invalid' as const,
      });
    }

    for (const pid of record.parentEpochIds) {
      if (!isValidKeyEpochId(pid)) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `Malformed parentEpochId in epoch ${record.epochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
    }
    for (let i = 1; i < record.parentEpochIds.length; i += 1) {
      if (record.parentEpochIds[i - 1] >= record.parentEpochIds[i]) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `parentEpochIds in epoch ${record.epochId} must be strictly sorted and unique.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
    }
    for (const op of record.ops) {
      if (!isValidMembershipOp(op)) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `Invalid membership op in epoch ${record.epochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
    }
    const intraOpError = validateOpsWithinEpoch(record.ops);

    if (intraOpError !== null) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId}: ${intraOpError}`,
        ok: false,
        reason: 'invalid' as const,
      });
    }
    if (record.depth === 0) {
      if (record.epochId !== options.trustedGenesisEpochId) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `Genesis epoch ${record.epochId} does not match trustedGenesisEpochId ${options.trustedGenesisEpochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
      if (record.ops.some((op) => op.kind !== 'add')) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: 'Genesis epoch ops may only contain add entries.',
          ok: false,
          reason: 'invalid' as const,
        });
      }
    }

    const existing = dedupedById.get(record.epochId);

    if (existing) {
      if (canonicalJsonString(existing) !== canonicalJsonString(record)) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: `Conflicting record contents for epochId ${record.epochId}.`,
          ok: false,
          reason: 'invalid' as const,
        });
      }
      continue;
    }
    dedupedById.set(record.epochId, record);
  }

  const dagResult = await resolveCausalAuthorityDag(
    [...dedupedById.values()],
    options.trustedGenesisEpochId
  );

  if (!dagResult.ok) {
    return Object.freeze({
      ...(dagResult.failedEpochId && isValidKeyEpochId(dagResult.failedEpochId)
        ? { failedEpochId: dagResult.failedEpochId }
        : {}),
      message: dagResult.message,
      ok: false,
      reason: 'invalid' as const,
    });
  }

  const dag = dagResult.state;
  const treesByEpochId = new Map<string, ReconstructedRatchetTree>();
  const subtreeHashCache = new Map<string, string>();
  const orderedRecords: KeyEpochRecord[] = [];
  const publicMembersByEpochId = new Map<
    KeyEpochId,
    readonly E2eeEpochMember[]
  >();

  for (const epochLike of dag.orderedEpochs) {
    const record = mustMapGet(
      dedupedById,
      epochLike.epochId as KeyEpochId,
      'epoch record'
    );
    const expectedMembers = dag.membersByEpochId.get(record.epochId) ?? [];

    if (!expectedMembers.some((m) => m.role === 'admin')) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId} has no remaining admin member.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const expectedMembersHash = await computeMembersHash(expectedMembers);

    if (expectedMembersHash !== record.membersHash) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId} membersHash mismatch.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const memberIds = new Set(expectedMembers.map((m) => m.deviceId));

    // Verify revokedDeviceIds matches devices present in at least one parent that are absent in `record` (sorted).
    const removedDevices = new Set<string>();

    for (const pid of record.parentEpochIds) {
      const parentMembers = dag.membersByEpochId.get(pid) ?? [];

      for (const pm of parentMembers) {
        if (!memberIds.has(pm.deviceId)) {
          removedDevices.add(pm.deviceId);
        }
      }
    }
    for (const op of record.ops) {
      if (op.kind === 'revoke' && !memberIds.has(op.deviceId)) {
        removedDevices.add(op.deviceId);
      }
    }
    const expectedRevoked = [...removedDevices].sort();

    if (
      record.revokedDeviceIds.length !== expectedRevoked.length ||
      record.revokedDeviceIds.some((id, idx) => id !== expectedRevoked[idx])
    ) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId} revokedDeviceIds mismatch.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const { epochId: _id, sig: _sig, ...unsigned } = record;
    const derivedEpochId = await computeEpochId(unsigned);

    if (derivedEpochId !== record.epochId) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId} content-addressed epochId mismatch.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    // Verify signer is an authorized `'admin'` in the causal authority preceding this epoch.
    let authorityMembers: readonly RatchetEpochMember[];
    let revokedOrExcludedSetters: readonly string[];

    if (record.depth === 0) {
      authorityMembers = expectedMembers;
      revokedOrExcludedSetters = computeSetterInvalidationDeviceIds({
        nextMemberIds: memberIds,
        parentEpochCount: 0,
        revokedDeviceIds: expectedRevoked,
      });
    } else if (record.parentEpochIds.length === 1) {
      authorityMembers =
        dag.membersByEpochId.get(record.parentEpochIds[0]) ?? [];
      revokedOrExcludedSetters = computeSetterInvalidationDeviceIds({
        nextMemberIds: memberIds,
        parentEpochCount: 1,
        revokedDeviceIds: expectedRevoked,
      });
    } else {
      const parentSub = new Set<string>();

      for (const pid of record.parentEpochIds) {
        parentSub.add(pid);
        for (const anc of dag.ancestorsByEpochId.get(pid) ?? []) {
          parentSub.add(anc);
        }
      }
      const parentSubRecords = [...parentSub].map((id) =>
        mustMapGet(dedupedById, id as KeyEpochId, 'parent epoch')
      );
      const parentDag = await resolveCausalAuthorityDag(
        parentSubRecords,
        options.trustedGenesisEpochId
      );

      if (!parentDag.ok) {
        return Object.freeze({
          failedEpochId: record.epochId,
          message: parentDag.message,
          ok: false,
          reason: 'invalid' as const,
        });
      }
      authorityMembers = parentDag.state.convergedMembers;
      revokedOrExcludedSetters = computeSetterInvalidationDeviceIds({
        epochsById: dedupedById,
        excludedEpochIds: parentDag.state.excludedEpochIds,
        nextMemberIds: memberIds,
        parentEpochCount: record.parentEpochIds.length,
        revokedAtParentConverged: parentDag.state.revokedAtConverged,
        revokedDeviceIds: expectedRevoked,
      });
    }

    const parentOpError = validateOpsAgainstAuthority(
      record.ops,
      authorityMembers,
      record.depth
    );

    if (parentOpError !== null) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Epoch ${record.epochId}: ${parentOpError}`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const signer = authorityMembers.find(
      (m) => m.deviceId === record.signerDeviceId
    );

    if (!signer || signer.role !== 'admin') {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Signer "${record.signerDeviceId}" is not an authorized admin for epoch ${record.epochId}.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    const validSig = await verifyCachedEpochEd25519(
      record.epochId,
      signer.signingPublicKey,
      record.sig,
      epochSignatureBytes(unsigned, record.epochId)
    );

    if (!validSig) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: `Invalid Ed25519 signature on epoch ${record.epochId}.`,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    // Verify BeeKEM ratchet-tree update + Merkle `treeHash` + revoked-setter blanking.
    const parentTrees = record.parentEpochIds.map((pid) =>
      mustMapGet(treesByEpochId, pid, 'parent tree')
    );
    const treeCheck = await verifyAndApplyRatchetTreeUpdate({
      epoch: record,
      members: expectedMembers,
      parentTrees,
      revokedOrExcludedDeviceIds: revokedOrExcludedSetters,
      subtreeHashCache,
    });

    if (!treeCheck.ok) {
      return Object.freeze({
        failedEpochId: record.epochId,
        message: treeCheck.message,
        ok: false,
        reason: 'invalid' as const,
      });
    }

    treesByEpochId.set(record.epochId, treeCheck.tree);
    orderedRecords.push(record);
    publicMembersByEpochId.set(
      record.epochId,
      toPublicEpochMembers(expectedMembers)
    );
  }

  const heads = Object.freeze(
    dag.heads.map((h) =>
      mustMapGet(dedupedById, h.epochId as KeyEpochId, 'head epoch')
    )
  );
  const latestEpoch = heads[0];

  if (!latestEpoch) {
    return Object.freeze({
      message: 'Verified key epoch graph has no head epoch.',
      ok: false,
      reason: 'invalid' as const,
    });
  }

  const excludedEpochIds = new Set<KeyEpochId>();

  for (const id of dag.excludedEpochIds) {
    excludedEpochIds.add(id as KeyEpochId);
  }

  const safeWriteHead = dag.safeWriteHead
    ? (dedupedById.get(dag.safeWriteHead.epochId as KeyEpochId) ?? null)
    : null;

  const conflictResolutions: readonly EpochConflictResolution[] = Object.freeze(
    dag.conflictResolutions.map((c) =>
      Object.freeze({
        deviceId: c.deviceId,
        kind: c.kind,
        winningEpochId: c.winningEpochId as KeyEpochId,
      })
    )
  );

  const verifiedGraph: VerifiedKeyEpochGraph = Object.freeze({
    conflictResolutions,
    convergedMembers: toPublicEpochMembers(dag.convergedMembers),
    epochs: Object.freeze(orderedRecords),
    excludedEpochIds,
    hasConcurrentHeads: heads.length > 1,
    heads,
    latestEpoch,
    membersByEpochId: publicMembersByEpochId,
    ok: true,
    safeWriteHead,
  });

  graphInternalsMap.set(verifiedGraph, {
    ancestorsByEpochId: dag.ancestorsByEpochId,
    defeatedRevocations: dag.defeatedRevocations,
    epochsById: dedupedById,
    subtreeHashCache,
    treesByEpochId,
  });

  return verifiedGraph;
};

/** Creates a genesis (`depth = 0`, `version = 2`) BeeKEM `KeyEpochRecord` signed by an admin device. */
export const createGenesisKeyEpoch = async (
  options: Readonly<{
    adminIdentity: DeviceIdentity;
    createdAt?: number;
    docId: string;
    members: readonly E2eeMemberInput[];
    spaceId: string;
  }>
): Promise<KeyEpochResult> => {
  if (!isNonEmptyString(options.spaceId) || !isNonEmptyString(options.docId)) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'spaceId and docId must be non-empty strings.'
    );
  }

  const normalizedById = new Map<string, RatchetMemberInput>();

  for (const raw of options.members) {
    const member = normalizeMemberInput(raw);

    if (normalizedById.has(member.deviceId)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Duplicate deviceId "${member.deviceId}" in genesis members.`
      );
    }
    normalizedById.set(member.deviceId, member);
  }

  const signerMember = normalizedById.get(options.adminIdentity.deviceId);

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

  const sortedInputs = [...normalizedById.values()].sort((a, b) =>
    a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0
  );
  const members: RatchetEpochMember[] = sortedInputs.map((m, idx) => ({
    ...m,
    leafIndex: idx,
  }));
  const ops = sortMembershipOps(
    sortedInputs.map((m) => ({ kind: 'add' as const, member: m }))
  );

  try {
    const [membersHash, built] = await Promise.all([
      computeMembersHash(members),
      buildRatchetTreeUpdate({
        depth: 0,
        docId: options.docId,
        members,
        parentEpochIds: [],
        parentTrees: [],
        revokedOrExcludedDeviceIds: [],
        signerDeviceId: options.adminIdentity.deviceId,
        spaceId: options.spaceId,
      }),
    ]);

    const unsigned: UnsignedEpochRecord = Object.freeze({
      createdAt: options.createdAt ?? Date.now(),
      depth: 0,
      docId: options.docId,
      membersHash,
      ops: Object.freeze(ops),
      parentEpochIds: Object.freeze([]),
      revokedDeviceIds: Object.freeze([]),
      signerDeviceId: options.adminIdentity.deviceId,
      spaceId: options.spaceId,
      tree: built.update as RatchetTreeUpdate,
      version: 2 as const,
    });
    const epochId = await computeEpochId(unsigned);
    const sigRaw = new Uint8Array(
      await getSubtle().sign(
        'Ed25519',
        options.adminIdentity.signingKeyPair.privateKey,
        epochSignatureBytes(unsigned, epochId)
      )
    );
    const epochRecord: KeyEpochRecord = Object.freeze({
      ...unsigned,
      epochId,
      sig: toBase64Url(sigRaw),
    });

    epochKeyRoleCache.set(built.epochKey, {
      deviceId: options.adminIdentity.deviceId,
      epochId,
      role: 'admin',
    });

    return Object.freeze({
      epochKey: built.epochKey,
      epochRecord,
      members: toPublicEpochMembers(members),
    });
  } catch (error) {
    return wrapUnsupportedCrypto(error, 'createGenesisKeyEpoch');
  }
};

/**
 * Rotates a key epoch (or merges concurrent offline DAG heads) in O(log N) WebCrypto X25519 operations.
 * Accepts the verified ancestor epochs (`previousEpochs`) and optionally pins `parentEpochIds`
 * (defaulting to all current DAG heads of `previousEpochs`).
 */
export const rotateKeyEpoch = async (
  options: Readonly<{
    addMembers?: readonly E2eeMemberInput[];
    adminIdentity: DeviceIdentity;
    checkpointEnvelopeId?: string;
    createdAt?: number;
    parentEpochIds?: readonly KeyEpochId[];
    previousEpochs: readonly KeyEpochRecord[];
    revokedCutoff?: VersionVector;
    revokeDeviceIds?: readonly string[];
    rotateLeafKeys?: Readonly<Record<string, string>>;
    trustedGenesisEpochId?: KeyEpochId;
    updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
  }>
): Promise<KeyEpochResult> => {
  if (options.previousEpochs.length === 0) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'rotateKeyEpoch requires at least genesis in previousEpochs.'
    );
  }
  const genesis = options.trustedGenesisEpochId
    ? options.previousEpochs.find(
        (e) => e.epochId === options.trustedGenesisEpochId
      )
    : options.previousEpochs.find((e) => e.depth === 0);

  if (!genesis) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'previousEpochs must contain the trusted genesis epoch (depth 0).'
    );
  }

  const verifiedPrev = await verifyKeyEpochGraph(options.previousEpochs, {
    docId: genesis.docId,
    spaceId: genesis.spaceId,
    trustedGenesisEpochId: options.trustedGenesisEpochId ?? genesis.epochId,
  });

  if (!verifiedPrev.ok) {
    throw new LocalSyncError('invalid-epoch-chain', verifiedPrev.message);
  }
  const internals = graphInternalsMap.get(verifiedPrev);

  if (!internals) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'Missing verified epoch graph internals.'
    );
  }

  // Determine parent epoch IDs (defaults to all current DAG heads).
  const rawParents =
    options.parentEpochIds && options.parentEpochIds.length > 0
      ? [...new Set(options.parentEpochIds)]
      : verifiedPrev.heads.map((h) => h.epochId);
  const sortedParents = rawParents.sort();

  for (const pid of sortedParents) {
    if (!internals.epochsById.has(pid)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Parent epoch ${pid} is not present in previousEpochs.`
      );
    }
  }

  // Compute authority over the selected parent closure.
  const parentClosure = new Map<KeyEpochId, KeyEpochRecord>();
  const queue: KeyEpochId[] = [...sortedParents];

  while (queue.length > 0) {
    const id = queue.shift();

    if (id === undefined || parentClosure.has(id)) continue;
    const ep = mustMapGet(internals.epochsById, id, 'parent closure epoch');

    parentClosure.set(id, ep);
    for (const pid of ep.parentEpochIds) queue.push(pid);
  }

  const parentDagRes = await resolveCausalAuthorityDag(
    [...parentClosure.values()],
    genesis.epochId
  );

  if (!parentDagRes.ok) {
    throw new LocalSyncError('invalid-epoch-chain', parentDagRes.message);
  }

  const authorityMembers = parentDagRes.state.convergedMembers;
  const signer = authorityMembers.find(
    (m) => m.deviceId === options.adminIdentity.deviceId
  );

  if (
    !signer ||
    signer.role !== 'admin' ||
    signer.signingPublicKey !==
      options.adminIdentity.publicIdentity.signingPublicKey
  ) {
    throw new LocalSyncError(
      'unauthorized',
      `Device "${options.adminIdentity.deviceId}" is not an authorized admin in parent epoch(s).`
    );
  }

  const ops: EpochMembershipOp[] = [];
  const revokeSet = new Set<string>(options.revokeDeviceIds);

  if (revokeSet.has(options.adminIdentity.deviceId)) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'Committing admin cannot self-revoke in the same epoch.'
    );
  }
  for (const id of revokeSet) {
    if (!isNonEmptyString(id)) {
      throw new LocalSyncError(
        'invalid-key',
        'Invalid deviceId in revokeDeviceIds.'
      );
    }
    ops.push({ deviceId: id, kind: 'revoke' });
  }

  for (const rawAdd of options.addMembers ?? []) {
    const member = normalizeMemberInput(rawAdd);

    if (revokeSet.has(member.deviceId)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Device "${member.deviceId}" cannot be both added and revoked in the same epoch.`
      );
    }
    ops.push({ kind: 'add', member });
  }

  for (const [deviceId, role] of Object.entries(options.updateRoles ?? {})) {
    if (!isNonEmptyString(deviceId) || !isValidRole(role)) {
      throw new LocalSyncError('invalid-key', 'Invalid entry in updateRoles.');
    }
    if (revokeSet.has(deviceId)) {
      throw new LocalSyncError(
        'invalid-epoch-chain',
        `Device "${deviceId}" cannot have role updated and be revoked in the same epoch.`
      );
    }
    ops.push({ deviceId, kind: 'set-role', role });
  }

  for (const [deviceId, agreementPublicKey] of Object.entries(
    options.rotateLeafKeys ?? {}
  )) {
    const raw = fromBase64Url(agreementPublicKey);

    if (!isNonEmptyString(deviceId) || !raw || raw.byteLength !== 32) {
      throw new LocalSyncError(
        'invalid-key',
        `Invalid agreementPublicKey in rotateLeafKeys for "${deviceId}".`
      );
    }
    ops.push({ agreementPublicKey, deviceId, kind: 'rotate-leaf-key' });
  }

  const sortedOps = sortMembershipOps(ops);
  const intraOpErr = validateOpsWithinEpoch(sortedOps);

  if (intraOpErr !== null) {
    throw new LocalSyncError('invalid-epoch-chain', intraOpErr);
  }
  const parentOpErr = validateOpsAgainstAuthority(
    sortedOps,
    authorityMembers,
    1
  );

  if (parentOpErr !== null) {
    throw new LocalSyncError('invalid-epoch-chain', parentOpErr);
  }
  const maxParentDepth = Math.max(
    ...sortedParents.map(
      (pid) => mustMapGet(internals.epochsById, pid, 'parent epoch').depth
    )
  );
  const depth = maxParentDepth + 1;

  // Evaluate provisional child epoch in DAG to get deterministic materialized members & conflicts.
  const provisionalId = `provisional-${depth}`;
  const provisional: RatchetEpochLike = {
    depth,
    docId: genesis.docId,
    epochId: provisionalId,
    membersHash: '',
    ops: sortedOps,
    parentEpochIds: sortedParents,
    revokedDeviceIds: [],
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: genesis.spaceId,
    tree: {
      activeRootIndex: 0,
      capacity: 1,
      path: [],
      senderLeafIndex: 0,
      treeHash: '',
    },
  };
  const nextDagRes = await resolveCausalAuthorityDag(
    [...parentClosure.values(), provisional],
    genesis.epochId
  );

  if (!nextDagRes.ok) {
    throw new LocalSyncError('invalid-epoch-chain', nextDagRes.message);
  }

  const nextMembers = mustMapGet(
    nextDagRes.state.membersByEpochId,
    provisionalId,
    'provisional members'
  );

  if (!nextMembers.some((m) => m.role === 'admin')) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'KeyEpochRecord must retain at least one admin member.'
    );
  }
  const nextMemberIds = new Set(nextMembers.map((m) => m.deviceId));
  const removedDevices = new Set<string>();

  for (const pid of sortedParents) {
    for (const pm of verifiedPrev.membersByEpochId.get(pid) ?? []) {
      if (!nextMemberIds.has(pm.deviceId)) {
        removedDevices.add(pm.deviceId);
      }
    }
  }
  for (const id of revokeSet) {
    if (!nextMemberIds.has(id)) removedDevices.add(id);
  }
  const revokedDeviceIds = Object.freeze([...removedDevices].sort());

  const setterInvalidation = computeSetterInvalidationDeviceIds({
    epochsById: parentClosure,
    excludedEpochIds: parentDagRes.state.excludedEpochIds,
    nextMemberIds,
    parentEpochCount: sortedParents.length,
    revokedAtParentConverged: parentDagRes.state.revokedAtConverged,
    revokedDeviceIds,
  });

  const parentTrees = sortedParents.map((pid) =>
    mustMapGet(internals.treesByEpochId, pid, 'parent tree')
  );

  try {
    const [membersHash, built] = await Promise.all([
      computeMembersHash(nextMembers),
      buildRatchetTreeUpdate({
        depth,
        docId: genesis.docId,
        members: nextMembers,
        parentEpochIds: sortedParents,
        parentTrees,
        revokedOrExcludedDeviceIds: setterInvalidation,
        signerDeviceId: options.adminIdentity.deviceId,
        spaceId: genesis.spaceId,
        subtreeHashCache: internals.subtreeHashCache,
      }),
    ]);

    const conflictResolutions: readonly EpochConflictResolution[] | undefined =
      parentDagRes.state.conflictResolutions.length > 0
        ? Object.freeze(
            parentDagRes.state.conflictResolutions.map((c) =>
              Object.freeze({
                deviceId: c.deviceId,
                kind: c.kind,
                winningEpochId: c.winningEpochId as KeyEpochId,
              })
            )
          )
        : undefined;

    const unsigned: UnsignedEpochRecord = Object.freeze({
      ...(options.checkpointEnvelopeId !== undefined
        ? { checkpointEnvelopeId: options.checkpointEnvelopeId }
        : {}),
      ...(conflictResolutions !== undefined ? { conflictResolutions } : {}),
      createdAt: options.createdAt ?? Date.now(),
      depth,
      docId: genesis.docId,
      membersHash,
      ops: Object.freeze(sortedOps),
      parentEpochIds: Object.freeze(sortedParents),
      ...(options.revokedCutoff !== undefined
        ? { revokedCutoff: normalizeVersionVector(options.revokedCutoff) }
        : {}),
      revokedDeviceIds,
      signerDeviceId: options.adminIdentity.deviceId,
      spaceId: genesis.spaceId,
      tree: built.update as RatchetTreeUpdate,
      version: 2 as const,
    });
    const epochId = await computeEpochId(unsigned);
    const sigRaw = new Uint8Array(
      await getSubtle().sign(
        'Ed25519',
        options.adminIdentity.signingKeyPair.privateKey,
        epochSignatureBytes(unsigned, epochId)
      )
    );
    const epochRecord: KeyEpochRecord = Object.freeze({
      ...unsigned,
      epochId,
      sig: toBase64Url(sigRaw),
    });

    const signerAfter = nextMembers.find(
      (m) => m.deviceId === options.adminIdentity.deviceId
    );

    epochKeyRoleCache.set(built.epochKey, {
      deviceId: options.adminIdentity.deviceId,
      epochId,
      role: signerAfter?.role ?? 'admin',
    });

    return Object.freeze({
      epochKey: built.epochKey,
      epochRecord,
      members: toPublicEpochMembers(nextMembers),
    });
  } catch (error) {
    return wrapUnsupportedCrypto(error, 'rotateKeyEpoch');
  }
};

const ensureVerifiedGraphForEpochs = async (
  epochs: readonly KeyEpochRecord[],
  expectedSpaceId: string,
  expectedDocId: string
): Promise<VerifiedKeyEpochGraph | null> => {
  const genesis = epochs.find((e) => e.depth === 0);

  if (!genesis) return null;
  const res = await verifyKeyEpochGraph(epochs, {
    docId: expectedDocId,
    spaceId: expectedSpaceId,
    trustedGenesisEpochId: genesis.epochId,
  });

  return res.ok ? res : null;
};

/**
 * Unwraps an epoch's non-extractable HKDF `CryptoKey` for `identity` via O(1) warm cache
 * or O(log N) BeeKEM tree traversal.
 */
export const unwrapEpochKey = async (
  epochRecord: KeyEpochRecord,
  identity: DeviceIdentity,
  options: Readonly<{
    epochs?: readonly KeyEpochRecord[];
    verifiedGraph?: VerifiedKeyEpochGraph;
  }> = {}
): Promise<
  | Readonly<{ epochKey: CryptoKey; ok: true; role: E2eeMemberRole }>
  | Readonly<{ ok: false; reason: 'invalid-ciphertext' | 'key-unavailable' }>
> => {
  let graph = options.verifiedGraph ?? null;

  if (!graph) {
    const sourceEpochs = options.epochs ?? [epochRecord];

    graph = await ensureVerifiedGraphForEpochs(
      sourceEpochs,
      epochRecord.spaceId,
      epochRecord.docId
    );
  }
  if (!graph) {
    return Object.freeze({ ok: false, reason: 'key-unavailable' });
  }

  const internals = graphInternalsMap.get(graph);

  if (!internals) {
    return Object.freeze({ ok: false, reason: 'key-unavailable' });
  }

  const verifiedTargetEpoch = internals.epochsById.get(epochRecord.epochId);

  if (!verifiedTargetEpoch) {
    return Object.freeze({ ok: false, reason: 'key-unavailable' });
  }

  const result = await unwrapRatchetEpochKey({
    deviceAgreementPrivateKey: identity.agreementKeyPair.privateKey,
    deviceAgreementPublicKey: identity.publicIdentity.agreementPublicKey,
    deviceId: identity.deviceId,
    epochsById: internals.epochsById,
    nodeKeyCache: getIdentityNodeCache(identity),
    targetEpoch: verifiedTargetEpoch,
    treesByEpochId: internals.treesByEpochId,
  });

  if (!result.ok) {
    return Object.freeze(result);
  }

  epochKeyRoleCache.set(result.epochKey, {
    deviceId: identity.deviceId,
    epochId: epochRecord.epochId,
    role: result.role,
  });

  return Object.freeze({
    epochKey: result.epochKey,
    ok: true,
    role: result.role,
  });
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
export type EnvelopeKind =
  | 'blob'
  | 'inc'
  | 'shallow'
  | 'snap'
  | 'snap-chunk'
  | 'snap-manifest';

/**
 * Pure-TS WebCrypto authenticated envelope (`HKDF-SHA-256` per-envelope key +
 * `AES-256-GCM` + domain-separated `Ed25519` Encrypt-then-Sign).
 * Version 1 derives directly from `epochKey`; version 2 derives from a shreddable
 * per-`(epochId, retentionBucket, dekId)` DEK so cryptographic erasure destroys only
 * the DEK slot while keeping the epoch graph and history hashes intact.
 */
export type EncryptedEnvelopeV1 = Readonly<{
  algorithm: 'aes-256-gcm+hkdf+ed25519';
  ciphertext: string;
  docId: string;
  epochId: KeyEpochId;
  iv: string;
  kind: EnvelopeKind;
  salt: string;
  sig: string;
  spaceId: string;
  version: 1;
  writerDeviceId: string;
}>;

/** Version 2 encrypted oplog or snapshot envelope whose payload uses a shreddable retention DEK. */
export type EncryptedEnvelopeV2 = Readonly<{
  algorithm: 'aes-256-gcm+hkdf+ed25519';
  ciphertext: string;
  dekId: string;
  docId: string;
  epochId: KeyEpochId;
  iv: string;
  kind: EnvelopeKind;
  retentionBucket: string;
  salt: string;
  sig: string;
  spaceId: string;
  version: 2;
  writerDeviceId: string;
}>;

/** Signed and authenticated sync envelope in either v1 epoch-key or v2 shreddable-DEK format. */
export type EncryptedEnvelope = EncryptedEnvelopeV1 | EncryptedEnvelopeV2;

/** In-memory shreddable retention DEK bound to one `(epochId, retentionBucket, dekId)`. */
export type ShreddableRetentionDek = Readonly<{
  dekId: string;
  dekKey: CryptoKey;
  rawKeyDigest: string;
  retentionBucket: string;
}>;

/** Persisted epoch-wrapped write-once DEK slot for NIST SP 800-88 Rev. 2 cryptographic erasure. */
export type ShreddableDekSlot = Readonly<{
  algorithm: 'aes-256-gcm+hkdf+ed25519';
  dekId: string;
  docId: string;
  epochId: KeyEpochId;
  iv: string;
  retentionBucket: string;
  salt: string;
  sig: string;
  spaceId: string;
  version: 1;
  wrappedKey: string;
  writerDeviceId: string;
}>;

/** Resolver callback supplied to `decryptEnvelope` for v2 shreddable-DEK envelopes. */
export type ResolveEnvelopeDek = (
  ref: Readonly<{
    dekId: string;
    epochId: KeyEpochId;
    epochKey: CryptoKey;
    retentionBucket: string;
  }>
) => Promise<CryptoKey | 'shredded' | null> | CryptoKey | 'shredded' | null;

const VALID_DEK_OR_BUCKET_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/;

/** Check whether a value is a valid retention bucket identifier for shreddable DEK scoping. */
export const isValidRetentionBucket = (value: unknown): value is string =>
  typeof value === 'string' && VALID_DEK_OR_BUCKET_PATTERN.test(value);

/** Check whether a value is a valid data encryption key identifier for v2 envelopes and DEK slots. */
export const isValidDekId = (value: unknown): value is string =>
  typeof value === 'string' && VALID_DEK_OR_BUCKET_PATTERN.test(value);

/** Type guard verifying that a value has the signed v1 persisted shreddable DEK slot shape. */
export const isShreddableDekSlot = (
  value: unknown
): value is ShreddableDekSlot =>
  isPlainObject(value) &&
  value.version === 1 &&
  value.algorithm === 'aes-256-gcm+hkdf+ed25519' &&
  isValidDekId(value.dekId) &&
  isNonEmptyString(value.docId) &&
  isValidKeyEpochId(value.epochId) &&
  isNonEmptyString(value.iv) &&
  isValidRetentionBucket(value.retentionBucket) &&
  isNonEmptyString(value.salt) &&
  isNonEmptyString(value.sig) &&
  isNonEmptyString(value.spaceId) &&
  isNonEmptyString(value.wrappedKey) &&
  isNonEmptyString(value.writerDeviceId);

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

const envelopeV2KeyInfo = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string,
  writerDeviceId: string,
  kind: EnvelopeKind
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENVELOPE_V2_KEY,
    spaceId,
    docId,
    epochId,
    retentionBucket,
    dekId,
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

const envelopeV2AadBytes = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string,
  kind: EnvelopeKind,
  writerDeviceId: string,
  salt: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENVELOPE_V2_AAD,
    '2',
    'aes-256-gcm+hkdf+ed25519',
    spaceId,
    docId,
    epochId,
    retentionBucket,
    dekId,
    kind,
    writerDeviceId,
    salt,
  ]);

const envelopeSignatureBytes = (
  envelope: Omit<EncryptedEnvelopeV1, 'sig'> | Omit<EncryptedEnvelopeV2, 'sig'>
): Uint8Array<ArrayBuffer> => {
  if (envelope.version === 2) {
    return toCryptoBytes(
      UTF8_ENCODER.encode(
        `${DOMAIN_ENVELOPE_V2_SIG}${canonicalJsonString({
          algorithm: envelope.algorithm,
          ciphertext: envelope.ciphertext,
          dekId: envelope.dekId,
          docId: envelope.docId,
          epochId: envelope.epochId,
          iv: envelope.iv,
          kind: envelope.kind,
          retentionBucket: envelope.retentionBucket,
          salt: envelope.salt,
          spaceId: envelope.spaceId,
          version: envelope.version,
          writerDeviceId: envelope.writerDeviceId,
        })}`
      )
    );
  }

  return toCryptoBytes(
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
};

const dekSlotKeyInfo = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string,
  writerDeviceId: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_DEK_SLOT_KEY,
    spaceId,
    docId,
    epochId,
    retentionBucket,
    dekId,
    writerDeviceId,
  ]);

const dekSlotAadBytes = (
  spaceId: string,
  docId: string,
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string,
  writerDeviceId: string,
  salt: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_DEK_SLOT_AAD,
    '1',
    'aes-256-gcm+hkdf+ed25519',
    spaceId,
    docId,
    epochId,
    retentionBucket,
    dekId,
    writerDeviceId,
    salt,
  ]);

const dekSlotSignatureBytes = (
  slot: Omit<ShreddableDekSlot, 'sig'>
): Uint8Array<ArrayBuffer> =>
  toCryptoBytes(
    UTF8_ENCODER.encode(
      `${DOMAIN_DEK_SLOT_SIG}${canonicalJsonString({
        algorithm: slot.algorithm,
        dekId: slot.dekId,
        docId: slot.docId,
        epochId: slot.epochId,
        iv: slot.iv,
        retentionBucket: slot.retentionBucket,
        salt: slot.salt,
        spaceId: slot.spaceId,
        version: slot.version,
        wrappedKey: slot.wrappedKey,
        writerDeviceId: slot.writerDeviceId,
      })}`
    )
  );

/**
 * Generates a fresh 256-bit shreddable retention DEK and wraps it under `epochKey` into an
 * authenticated write-once `ShreddableDekSlot` bound to `(spaceId, docId, epochId, retentionBucket, dekId)`.
 */
export const createShreddableDekSlot = async (
  options: Readonly<{
    dekId?: string;
    docId: string;
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    identity: DeviceIdentity;
    members?: readonly E2eeEpochMember[];
    retentionBucket?: string;
    spaceId: string;
  }>
): Promise<
  Readonly<{ dek: ShreddableRetentionDek; slot: ShreddableDekSlot }>
> => {
  const { docId, epochKey, epochRecord, identity, spaceId } = options;
  const retentionBucket = options.retentionBucket ?? 'default';

  if (!isValidRetentionBucket(retentionBucket)) {
    throw new LocalSyncError(
      'invalid-payload',
      `Invalid retentionBucket "${String(retentionBucket)}".`
    );
  }
  if (epochRecord.spaceId !== spaceId || epochRecord.docId !== docId) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'epochRecord does not match DEK slot (spaceId, docId).'
    );
  }

  let writerRole: E2eeMemberRole | null = null;

  if (options.members) {
    writerRole =
      options.members.find((m) => m.deviceId === identity.deviceId)?.role ??
      null;
  } else {
    const cached = epochKeyRoleCache.get(epochKey);

    if (
      cached &&
      cached.deviceId === identity.deviceId &&
      cached.epochId === epochRecord.epochId
    ) {
      writerRole = cached.role;
    } else if (epochRecord.depth === 0) {
      for (const op of epochRecord.ops) {
        if (op.kind === 'add' && op.member.deviceId === identity.deviceId) {
          writerRole = op.member.role;
          break;
        }
      }
    }
  }
  if (writerRole !== null && writerRole !== 'admin' && writerRole !== 'edit') {
    throw new LocalSyncError(
      'unauthorized',
      `Device "${identity.deviceId}" lacks write role in epoch ${epochRecord.epochId}.`
    );
  }

  const randomSuffix = new Uint8Array(12);
  const rawDekBytes = new Uint8Array(32);
  const saltBytes = new Uint8Array(16);
  const ivBytes = new Uint8Array(12);

  crypto.getRandomValues(randomSuffix);
  crypto.getRandomValues(rawDekBytes);
  crypto.getRandomValues(saltBytes);
  crypto.getRandomValues(ivBytes);

  const dekId = options.dekId ?? `dek-${toBase64Url(randomSuffix)}`;

  if (!isValidDekId(dekId)) {
    throw new LocalSyncError(
      'invalid-payload',
      `Invalid dekId "${String(dekId)}".`
    );
  }

  const subtle = getSubtle();
  const [rawKeyDigest, dekKey] = await Promise.all([
    sha256HexBytes(rawDekBytes),
    subtle.importKey('raw', toCryptoBytes(rawDekBytes), 'HKDF', false, [
      'deriveKey',
      'deriveBits',
    ]),
  ]);

  const salt = toBase64Url(saltBytes);
  const iv = toBase64Url(ivBytes);
  const info = dekSlotKeyInfo(
    spaceId,
    docId,
    epochRecord.epochId,
    retentionBucket,
    dekId,
    identity.deviceId
  );
  const aad = dekSlotAadBytes(
    spaceId,
    docId,
    epochRecord.epochId,
    retentionBucket,
    dekId,
    identity.deviceId,
    salt
  );
  const wrapKey = await subtle.deriveKey(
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
  const wrappedRaw = new Uint8Array(
    await subtle.encrypt(
      { additionalData: aad, iv: toCryptoBytes(ivBytes), name: 'AES-GCM' },
      wrapKey,
      toCryptoBytes(rawDekBytes)
    )
  );
  rawDekBytes.fill(0);

  const unsigned: Omit<ShreddableDekSlot, 'sig'> = {
    algorithm: 'aes-256-gcm+hkdf+ed25519',
    dekId,
    docId,
    epochId: epochRecord.epochId,
    iv,
    retentionBucket,
    salt,
    spaceId,
    version: 1,
    wrappedKey: toBase64Url(wrappedRaw),
    writerDeviceId: identity.deviceId,
  };
  const sigRaw = new Uint8Array(
    await subtle.sign(
      'Ed25519',
      identity.signingKeyPair.privateKey,
      dekSlotSignatureBytes(unsigned)
    )
  );

  return Object.freeze({
    dek: Object.freeze({
      dekId,
      dekKey,
      rawKeyDigest,
      retentionBucket,
    }),
    slot: Object.freeze({
      ...unsigned,
      sig: toBase64Url(sigRaw),
    }),
  });
};

/** Verifies Ed25519 signature and writer write-role on a `ShreddableDekSlot` without unwrapping it. */
export const verifyShreddableDekSlotSignature = async (
  slot: ShreddableDekSlot,
  epochRecord: KeyEpochRecord,
  membersOrGraph?: readonly E2eeEpochMember[] | VerifiedKeyEpochGraph
): Promise<
  | Readonly<{ ok: true; role: 'admin' | 'edit' }>
  | Readonly<{
      ok: false;
      reason: 'invalid-signature' | 'unauthorized' | 'unsupported-version';
    }>
> => {
  if (!isShreddableDekSlot(slot)) {
    return Object.freeze({ ok: false, reason: 'unsupported-version' });
  }
  if (
    slot.spaceId !== epochRecord.spaceId ||
    slot.docId !== epochRecord.docId ||
    slot.epochId !== epochRecord.epochId
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }
  const members = resolveEpochMembersForSignature(epochRecord, membersOrGraph);

  if (!members) {
    return Object.freeze({ ok: false, reason: 'unauthorized' });
  }
  const member = members.find((m) => m.deviceId === slot.writerDeviceId);

  if (!member || (member.role !== 'admin' && member.role !== 'edit')) {
    return Object.freeze({ ok: false, reason: 'unauthorized' });
  }
  const saltBytes = fromBase64Url(slot.salt);
  const ivBytes = fromBase64Url(slot.iv);
  const wrappedBytes = fromBase64Url(slot.wrappedKey);

  if (
    !saltBytes ||
    saltBytes.byteLength !== 16 ||
    !ivBytes ||
    ivBytes.byteLength !== 12 ||
    !wrappedBytes ||
    wrappedBytes.byteLength < 16
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }
  const { sig, ...unsigned } = slot;
  const valid = await verifyEd25519(
    member.signingPublicKey,
    sig,
    dekSlotSignatureBytes(unsigned)
  );

  if (!valid) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  return Object.freeze({ ok: true, role: member.role });
};

/** Unwraps an authenticated `ShreddableDekSlot` using `epochKey`. */
export const unwrapShreddableDekSlot = async (
  options: Readonly<{
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    expectedDocId: string;
    expectedSpaceId: string;
    membersOrGraph?: readonly E2eeEpochMember[] | VerifiedKeyEpochGraph;
    slot: ShreddableDekSlot;
  }>
): Promise<
  | Readonly<{ dek: ShreddableRetentionDek; ok: true }>
  | Readonly<{ ok: false; reason: UnreadableEnvelopeReason }>
> => {
  const {
    epochKey,
    epochRecord,
    expectedDocId,
    expectedSpaceId,
    membersOrGraph,
    slot,
  } = options;

  if (slot.spaceId !== expectedSpaceId || slot.docId !== expectedDocId) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }
  const sigCheck = await verifyShreddableDekSlotSignature(
    slot,
    epochRecord,
    membersOrGraph
  );

  if (!sigCheck.ok) return sigCheck;

  const saltBytes = fromBase64Url(slot.salt);
  const ivBytes = fromBase64Url(slot.iv);
  const wrappedBytes = fromBase64Url(slot.wrappedKey);

  if (!saltBytes || !ivBytes || !wrappedBytes) {
    return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
  }

  try {
    const subtle = getSubtle();
    const wrapKey = await subtle.deriveKey(
      {
        hash: 'SHA-256',
        info: dekSlotKeyInfo(
          slot.spaceId,
          slot.docId,
          slot.epochId,
          slot.retentionBucket,
          slot.dekId,
          slot.writerDeviceId
        ),
        name: 'HKDF',
        salt: toCryptoBytes(saltBytes),
      },
      epochKey,
      { length: 256, name: 'AES-GCM' },
      false,
      ['decrypt']
    );
    const rawDekBytes = new Uint8Array(
      await subtle.decrypt(
        {
          additionalData: dekSlotAadBytes(
            slot.spaceId,
            slot.docId,
            slot.epochId,
            slot.retentionBucket,
            slot.dekId,
            slot.writerDeviceId,
            slot.salt
          ),
          iv: toCryptoBytes(ivBytes),
          name: 'AES-GCM',
        },
        wrapKey,
        toCryptoBytes(wrappedBytes)
      )
    );

    if (rawDekBytes.byteLength !== 32) {
      rawDekBytes.fill(0);

      return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
    }
    const rawKeyDigest = await sha256HexBytes(rawDekBytes);
    const dekKey = await subtle.importKey(
      'raw',
      toCryptoBytes(rawDekBytes),
      'HKDF',
      false,
      ['deriveKey', 'deriveBits']
    );
    rawDekBytes.fill(0);

    return Object.freeze({
      dek: Object.freeze({
        dekId: slot.dekId,
        dekKey,
        rawKeyDigest,
        retentionBucket: slot.retentionBucket,
      }),
      ok: true,
    });
  } catch {
    return Object.freeze({ ok: false, reason: 'invalid-ciphertext' });
  }
};

/** Computes deterministic content-addressed hex SHA-256 ID for an `EncryptedEnvelope`. */
export const envelopeIdOf = (envelope: EncryptedEnvelope): Promise<string> =>
  sha256Hex(canonicalJsonString(envelope));

/**
 * Encrypts and signs a plaintext payload under `epochRecord` using a fresh 128-bit
 * HKDF salt + 96-bit IV and Ed25519 Encrypt-then-Sign.
 */
export const encryptEnvelope = async (
  options: Readonly<{
    /** Optional shreddable retention DEK; when supplied emits a `version: 2` envelope. */
    dek?: Readonly<{
      dekId: string;
      dekKey: CryptoKey;
      retentionBucket: string;
    }>;
    docId: string;
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    identity: DeviceIdentity;
    kind: EnvelopeKind;
    members?: readonly E2eeEpochMember[];
    plaintext: Uint8Array;
    spaceId: string;
  }>
): Promise<EncryptedEnvelope> => {
  const {
    dek,
    docId,
    epochKey,
    epochRecord,
    identity,
    kind,
    plaintext,
    spaceId,
  } = options;

  if (epochRecord.spaceId !== spaceId || epochRecord.docId !== docId) {
    throw new LocalSyncError(
      'invalid-epoch-chain',
      'epochRecord does not match envelope (spaceId, docId).'
    );
  }
  if (
    dek &&
    (!isValidDekId(dek.dekId) || !isValidRetentionBucket(dek.retentionBucket))
  ) {
    throw new LocalSyncError(
      'invalid-payload',
      'Shreddable DEK requires valid dekId and retentionBucket.'
    );
  }

  // Fail fast when writer lacks `'admin' | 'edit'` role (via explicit members, cached epochKey role, or genesis ops).
  let writerRole: E2eeMemberRole | null = null;

  if (options.members) {
    writerRole =
      options.members.find((m) => m.deviceId === identity.deviceId)?.role ??
      null;
  } else {
    const cached = epochKeyRoleCache.get(epochKey);

    if (
      cached &&
      cached.deviceId === identity.deviceId &&
      cached.epochId === epochRecord.epochId
    ) {
      writerRole = cached.role;
    } else if (epochRecord.depth === 0) {
      for (const op of epochRecord.ops) {
        if (op.kind === 'add' && op.member.deviceId === identity.deviceId) {
          writerRole = op.member.role;
          break;
        }
      }
    }
  }

  if (writerRole !== null && writerRole !== 'admin' && writerRole !== 'edit') {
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
  const info = dek
    ? envelopeV2KeyInfo(
        spaceId,
        docId,
        epochRecord.epochId,
        dek.retentionBucket,
        dek.dekId,
        identity.deviceId,
        kind
      )
    : envelopeKeyInfo(
        spaceId,
        docId,
        epochRecord.epochId,
        identity.deviceId,
        kind
      );
  const aad = dek
    ? envelopeV2AadBytes(
        spaceId,
        docId,
        epochRecord.epochId,
        dek.retentionBucket,
        dek.dekId,
        kind,
        identity.deviceId,
        salt
      )
    : envelopeAadBytes(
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
    dek ? dek.dekKey : epochKey,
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
  const unsigned:
    | Omit<EncryptedEnvelopeV1, 'sig'>
    | Omit<EncryptedEnvelopeV2, 'sig'> = dek
    ? {
        algorithm: 'aes-256-gcm+hkdf+ed25519',
        ciphertext: toBase64Url(cipherRaw),
        dekId: dek.dekId,
        docId,
        epochId: epochRecord.epochId,
        iv,
        kind,
        retentionBucket: dek.retentionBucket,
        salt,
        spaceId,
        version: 2,
        writerDeviceId: identity.deviceId,
      }
    : {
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

const resolveEpochMembersForSignature = (
  epochRecord: KeyEpochRecord,
  membersOrGraph?: readonly E2eeEpochMember[] | VerifiedKeyEpochGraph
): readonly E2eeEpochMember[] | null => {
  if (Array.isArray(membersOrGraph)) {
    return membersOrGraph;
  }
  if (membersOrGraph && 'membersByEpochId' in membersOrGraph) {
    return membersOrGraph.membersByEpochId.get(epochRecord.epochId) ?? null;
  }
  if (epochRecord.depth === 0) {
    const adds: E2eeEpochMember[] = [];
    let idx = 0;

    for (const op of epochRecord.ops) {
      if (op.kind === 'add') {
        adds.push({
          agreementPublicKey: op.member.agreementPublicKey,
          algorithm: 'ed25519-x25519',
          deviceId: op.member.deviceId,
          leafIndex: idx,
          role: op.member.role,
          signingPublicKey: op.member.signingPublicKey,
        });
        idx += 1;
      }
    }

    return adds;
  }

  return null;
};

/**
 * Verifies envelope version, writer write-role authorization (`'admin' | 'edit'`,
 * rejecting `'read'` writers!), salt/IV lengths, and Ed25519 signature without holding any DEK.
 */
export const verifyEnvelopeSignature = async (
  envelope: EncryptedEnvelope,
  epochRecord: KeyEpochRecord,
  membersOrGraph?: readonly E2eeEpochMember[] | VerifiedKeyEpochGraph
): Promise<
  | Readonly<{ ok: true; role: 'admin' | 'edit' }>
  | Readonly<{
      ok: false;
      reason: 'invalid-signature' | 'unauthorized' | 'unsupported-version';
    }>
> => {
  if (
    !isPlainObject(envelope) ||
    (envelope.version !== 1 && envelope.version !== 2) ||
    envelope.algorithm !== 'aes-256-gcm+hkdf+ed25519'
  ) {
    return Object.freeze({ ok: false, reason: 'unsupported-version' });
  }
  if (
    envelope.version === 2 &&
    (!isValidDekId(envelope.dekId) ||
      !isValidRetentionBucket(envelope.retentionBucket))
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }
  if (
    envelope.spaceId !== epochRecord.spaceId ||
    envelope.docId !== epochRecord.docId ||
    envelope.epochId !== epochRecord.epochId ||
    (envelope.kind !== 'inc' &&
      envelope.kind !== 'snap' &&
      envelope.kind !== 'shallow' &&
      envelope.kind !== 'snap-chunk' &&
      envelope.kind !== 'snap-manifest' &&
      envelope.kind !== 'blob')
  ) {
    return Object.freeze({ ok: false, reason: 'invalid-signature' });
  }

  const members = resolveEpochMembersForSignature(epochRecord, membersOrGraph);

  if (!members) {
    return Object.freeze({ ok: false, reason: 'unauthorized' });
  }

  const member = members.find((m) => m.deviceId === envelope.writerDeviceId);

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

/** Evaluates causal revocation/downgrade and cutoff intersection for `envelope` against `verifiedGraph`. */
export const evaluateEnvelopeCausalAccess = (
  envelope: EncryptedEnvelope,
  verifiedGraph: VerifiedKeyEpochGraph
): Readonly<{
  audit: EnvelopeAuditMetadata;
  cutoffRequired: boolean;
  missingCutoff: boolean;
  revokedCutoff?: VersionVector;
  targetEpochExcluded: boolean;
}> => {
  const internals = graphInternalsMap.get(verifiedGraph);
  const targetEpoch = verifiedGraph.epochs.find(
    (e) => e.epochId === envelope.epochId
  );
  const headEpochIds = Object.freeze(verifiedGraph.heads.map((h) => h.epochId));
  const maxHeadDepth = verifiedGraph.latestEpoch.depth;
  const targetDepth = targetEpoch?.depth ?? 0;
  const epochLag = Math.max(0, maxHeadDepth - targetDepth);

  const convergedWriter = verifiedGraph.convergedMembers.find(
    (m) => m.deviceId === envelope.writerDeviceId
  );
  const writerAuthorizedAtHead =
    convergedWriter !== undefined &&
    (convergedWriter.role === 'admin' || convergedWriter.role === 'edit');

  const targetEpochExcluded = verifiedGraph.excludedEpochIds.has(
    envelope.epochId
  );

  if (!targetEpoch || targetEpochExcluded || !internals) {
    return Object.freeze({
      audit: Object.freeze({
        epochDepth: targetDepth,
        epochId: envelope.epochId,
        epochLag,
        headEpochIds,
        status: 'revoked-cutoff' as const,
        writerAuthorizedAtHead,
        writerDeviceId: envelope.writerDeviceId,
      }),
      cutoffRequired: true,
      missingCutoff: true,
      targetEpochExcluded: true,
    });
  }

  const targetAnc =
    internals.ancestorsByEpochId.get(targetEpoch.epochId) ?? new Set<string>();
  let cutoffRequired = false;
  let missingCutoff = false;
  let intersectedCutoff: VersionVector | undefined;

  // Scan ALL non-excluded epochs outside `Anc(targetEpoch) U {targetEpoch}` (descendants AND concurrent branches).
  // Capture every transition where `writerDeviceId` lost write access (revoked or downgraded to `'read'`).
  for (const other of verifiedGraph.epochs) {
    if (
      other.epochId === targetEpoch.epochId ||
      targetAnc.has(other.epochId) ||
      verifiedGraph.excludedEpochIds.has(other.epochId)
    ) {
      continue;
    }

    const otherMembers =
      verifiedGraph.membersByEpochId.get(other.epochId) ?? [];
    const otherWriter = otherMembers.find(
      (m) => m.deviceId === envelope.writerDeviceId
    );
    const otherHasWrite =
      otherWriter !== undefined &&
      (otherWriter.role === 'admin' || otherWriter.role === 'edit');

    if (otherHasWrite) continue;

    // Skip defeated revocations from cycle tie-breaks where `writerDeviceId` won seniority.
    if (
      internals.defeatedRevocations
        .get(other.epochId)
        ?.has(envelope.writerDeviceId)
    ) {
      continue;
    }

    // Only treat `other` as initiating a write-loss transition when either:
    // (a) `other.ops` explicitly revokes or downgrades `writerDeviceId` to `'read'`, OR
    // (b) every non-excluded parent of `other` still granted write access (not when a merge
    //     simply inherits an already-revoked parent branch).
    const explicitWriteLoss = other.ops.some(
      (op) =>
        (op.kind === 'revoke' && op.deviceId === envelope.writerDeviceId) ||
        (op.kind === 'set-role' &&
          op.deviceId === envelope.writerDeviceId &&
          op.role === 'read')
    );
    const nonExcludedParents = other.parentEpochIds.filter(
      (pid) => !verifiedGraph.excludedEpochIds.has(pid)
    );
    const allParentsHadWrite =
      nonExcludedParents.length > 0 &&
      nonExcludedParents.every((pid) => {
        const pm = (verifiedGraph.membersByEpochId.get(pid) ?? []).find(
          (m) => m.deviceId === envelope.writerDeviceId
        );

        return pm !== undefined && (pm.role === 'admin' || pm.role === 'edit');
      });

    if (!explicitWriteLoss && !allParentsHadWrite) continue;

    cutoffRequired = true;
    if (other.revokedCutoff === undefined) {
      missingCutoff = true;
    } else if (intersectedCutoff === undefined) {
      intersectedCutoff = other.revokedCutoff;
    } else {
      const tightened: Record<string, number> = {};

      for (const [peer, prevLimit] of Object.entries(intersectedCutoff)) {
        const nextLimit = Object.hasOwn(other.revokedCutoff, peer)
          ? other.revokedCutoff[peer]
          : 0;
        const minLimit = Math.min(prevLimit, nextLimit);

        if (minLimit > 0) tightened[peer] = minLimit;
      }
      intersectedCutoff = Object.freeze(tightened);
    }
  }

  if (!writerAuthorizedAtHead && !cutoffRequired) {
    // Fallback guard: writer lost write access at converged state via concurrent conflict.
    cutoffRequired = true;
    missingCutoff = true;
  }

  const isHead = verifiedGraph.heads.some(
    (h) => h.epochId === targetEpoch.epochId
  );
  const status: EnvelopeLagStatus = cutoffRequired
    ? 'revoked-cutoff'
    : isHead
      ? verifiedGraph.hasConcurrentHeads
        ? 'concurrent-branch'
        : 'current'
      : 'lagging';

  return Object.freeze({
    audit: Object.freeze({
      epochDepth: targetEpoch.depth,
      epochId: targetEpoch.epochId,
      epochLag,
      headEpochIds,
      status,
      writerAuthorizedAtHead,
      writerDeviceId: envelope.writerDeviceId,
    }),
    cutoffRequired,
    missingCutoff,
    ...(intersectedCutoff !== undefined
      ? { revokedCutoff: intersectedCutoff }
      : {}),
    targetEpochExcluded: false,
  });
};

/**
 * Pure deterministic envelope verification and decryption against a verified causal epoch DAG.
 * Never rejects based on `maxEpochLag` on the read path (lag is relay admission policy + audit metadata only).
 */
export const decryptEnvelope = async (
  options: Readonly<{
    allowRevokedWithCutoff?: boolean;
    envelope: EncryptedEnvelope;
    epochs?: readonly KeyEpochRecord[];
    expectedDocId: string;
    expectedSpaceId: string;
    identity: DeviceIdentity;
    /** Resolver for v2 shreddable-DEK envelopes. */
    resolveDek?: ResolveEnvelopeDek;
    verifiedGraph?: VerifiedKeyEpochGraph;
  }>
): Promise<
  | Readonly<{
      audit: EnvelopeAuditMetadata;
      ok: true;
      plaintext: Uint8Array;
      revokedCutoff?: VersionVector;
      role: 'admin' | 'edit';
    }>
  | Readonly<{
      audit?: EnvelopeAuditMetadata;
      ok: false;
      reason: UnreadableEnvelopeReason;
    }>
> => {
  const { envelope, expectedDocId, expectedSpaceId, identity } = options;

  if (
    !isPlainObject(envelope) ||
    (envelope.version !== 1 && envelope.version !== 2) ||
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

  let graph = options.verifiedGraph ?? null;

  if (!graph && options.epochs) {
    graph = await ensureVerifiedGraphForEpochs(
      options.epochs,
      expectedSpaceId,
      expectedDocId
    );
  }
  if (!graph) {
    return Object.freeze({ ok: false, reason: 'key-pending' });
  }

  const epochRecord = graph.epochs.find((r) => r.epochId === envelope.epochId);

  if (!epochRecord) {
    return Object.freeze({ ok: false, reason: 'key-pending' });
  }

  const sigCheck = await verifyEnvelopeSignature(envelope, epochRecord, graph);

  if (!sigCheck.ok) {
    return sigCheck;
  }

  const access = evaluateEnvelopeCausalAccess(envelope, graph);

  if (access.targetEpochExcluded) {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: 'stale-epoch',
    });
  }

  if (
    access.cutoffRequired &&
    (!options.allowRevokedWithCutoff ||
      access.missingCutoff ||
      access.revokedCutoff === undefined)
  ) {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: 'stale-epoch',
    });
  }

  const unwrapped = await unwrapEpochKey(epochRecord, identity, {
    verifiedGraph: graph,
  });

  if (!unwrapped.ok) {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: unwrapped.reason,
    });
  }

  const saltBytes = fromBase64Url(envelope.salt);
  const ivBytes = fromBase64Url(envelope.iv);
  const cipherBytes = fromBase64Url(envelope.ciphertext);

  if (!saltBytes || !ivBytes || !cipherBytes) {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: 'invalid-ciphertext',
    });
  }
  let baseKey: CryptoKey = unwrapped.epochKey;

  if (envelope.version === 2) {
    if (!options.resolveDek) {
      return Object.freeze({
        audit: access.audit,
        ok: false,
        reason: 'key-unavailable',
      });
    }
    const resolved = await options.resolveDek({
      dekId: envelope.dekId,
      epochId: envelope.epochId,
      epochKey: unwrapped.epochKey,
      retentionBucket: envelope.retentionBucket,
    });

    if (resolved === 'shredded') {
      return Object.freeze({
        audit: access.audit,
        ok: false,
        reason: 'crypto-shredded',
      });
    }
    if (!resolved) {
      return Object.freeze({
        audit: access.audit,
        ok: false,
        reason: 'key-unavailable',
      });
    }
    baseKey = resolved;
  }

  const info =
    envelope.version === 2
      ? envelopeV2KeyInfo(
          envelope.spaceId,
          envelope.docId,
          envelope.epochId,
          envelope.retentionBucket,
          envelope.dekId,
          envelope.writerDeviceId,
          envelope.kind
        )
      : envelopeKeyInfo(
          envelope.spaceId,
          envelope.docId,
          envelope.epochId,
          envelope.writerDeviceId,
          envelope.kind
        );
  const aad =
    envelope.version === 2
      ? envelopeV2AadBytes(
          envelope.spaceId,
          envelope.docId,
          envelope.epochId,
          envelope.retentionBucket,
          envelope.dekId,
          envelope.kind,
          envelope.writerDeviceId,
          envelope.salt
        )
      : envelopeAadBytes(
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
      baseKey,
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
      audit: access.audit,
      ok: true,
      plaintext: plainRaw,
      ...(access.cutoffRequired && access.revokedCutoff !== undefined
        ? { revokedCutoff: access.revokedCutoff }
        : {}),
      role: sigCheck.role,
    });
  } catch {
    return Object.freeze({
      audit: access.audit,
      ok: false,
      reason: 'invalid-ciphertext',
    });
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
