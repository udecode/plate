import { isSafeObjectKey } from '../../core';
import {
  type CausalAuthorityResolution,
  resolveCausalAuthorityDag,
} from './authority-dag';
import {
  encodeInjectiveFields,
  fromBase64Url,
  getSubtle,
  isAllZero,
  sha256HexFields,
  signEd25519,
  toBase64Url,
  toBytes,
  verifyEd25519,
} from './crypto';
import {
  computeMembersHash,
  type E2eeMemberRole,
  type EpochMembershipOp,
  type RatchetConflictResolution,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetTreeUpdatePayload,
  type ReconstructedRatchetTree,
  signRatchetEpoch,
} from './ratchet-geometry';
import {
  buildRatchetTreeUpdate,
  unwrapRatchetEpochKey,
  verifyAndApplyRatchetTreeUpdate,
} from './ratchet-tree';

/** Hierarchical tuple key identifying a persisted local sync storage chunk. */
export type StorageKey = readonly string[];

/** Binary chunk paired with its hierarchical storage key. */
export interface StorageChunk {
  readonly data: Uint8Array;
  readonly key: StorageKey;
}

/** Async binary key-value storage adapter supporting prefix range queries. */
export interface StorageAdapter {
  readonly load: (key: StorageKey) => Promise<Uint8Array | null>;
  readonly loadRange: (
    keyPrefix: StorageKey
  ) => Promise<readonly StorageChunk[]>;
  readonly remove: (key: StorageKey) => Promise<void>;
  readonly removeRange: (keyPrefix: StorageKey) => Promise<void>;
  readonly save: (key: StorageKey, data: Uint8Array) => Promise<void>;
}

/** Map of peer identifiers to their highest observed sequence counters. */
export type VersionVector = Readonly<Record<string, number>>;

/** Content-addressed identifier for an end-to-end encrypted key epoch. */
export type KeyEpochId = string;

/** Shareable public signing and key-agreement material for a device. */
export interface DevicePublicIdentity {
  readonly agreementPublicKey: string;
  readonly algorithm: 'ed25519-x25519';
  readonly deviceId: string;
  readonly signingPublicKey: string;
}

/** Local device cryptographic identity with Ed25519 signing and X25519 agreement keys. */
export interface DeviceIdentity {
  readonly agreementKeyPair: CryptoKeyPair;
  readonly deviceId: string;
  readonly publicIdentity: DevicePublicIdentity;
  readonly signingKeyPair: CryptoKeyPair;
}

/** Input descriptor used when adding a device member to an E2EE epoch. */
export interface E2eeMemberInput {
  readonly agreementPublicKey: string;
  readonly algorithm?: 'ed25519-x25519';
  readonly deviceId: string;
  readonly role: E2eeMemberRole;
  readonly signingPublicKey: string;
}

/** Authorized E2EE epoch member with assigned ratchet leaf index and role. */
export interface E2eeEpochMember extends DevicePublicIdentity {
  readonly leafIndex: number;
  readonly role: E2eeMemberRole;
}

export {
  type RatchetPathCiphertext as TreePathCiphertext,
  type RatchetPathEntry as RatchetTreePathEntry,
  type RatchetTreeUpdatePayload as RatchetTreeUpdate,
} from './ratchet-geometry';

/** Recorded conflict resolution decision for a device during epoch convergence. */
export interface EpochConflictResolution {
  readonly deviceId: string;
  readonly kind: RatchetConflictResolution['kind'];
  readonly winningEpochId: KeyEpochId;
}

/** Signed v2 E2EE key epoch record containing membership ops and ratchet update. */
export interface KeyEpochRecord {
  readonly checkpointEnvelopeId?: string;
  readonly conflictResolutions?: readonly EpochConflictResolution[];
  readonly createdAt: number;
  readonly depth: number;
  readonly docId: string;
  readonly epochId: KeyEpochId;
  readonly membersHash: string;
  readonly ops: readonly EpochMembershipOp[];
  readonly parentEpochIds: readonly KeyEpochId[];
  readonly revokedCutoff?: VersionVector;
  readonly revokedDeviceIds: readonly string[];
  readonly sig: string;
  readonly signerDeviceId: string;
  readonly spaceId: string;
  readonly tree: RatchetTreeUpdatePayload;
  readonly version: 2;
}

/** Result of creating or rotating a key epoch with derived epoch key. */
export interface KeyEpochResult {
  readonly epochKey: CryptoKey;
  readonly epochRecord: KeyEpochRecord;
  readonly members: readonly E2eeEpochMember[];
}

/** Verified E2EE epoch DAG with converged membership and active heads. */
export interface VerifiedKeyEpochGraph {
  readonly conflictResolutions: readonly EpochConflictResolution[];
  readonly convergedMembers: readonly E2eeEpochMember[];
  readonly epochs: readonly KeyEpochRecord[];
  readonly excludedEpochIds: ReadonlySet<KeyEpochId>;
  readonly hasConcurrentHeads: boolean;
  readonly heads: readonly KeyEpochRecord[];
  readonly latestEpoch: KeyEpochRecord;
  readonly membersByEpochId: ReadonlyMap<
    KeyEpochId,
    readonly E2eeEpochMember[]
  >;
  readonly ok: true;
  readonly safeWriteHead: KeyEpochRecord | null;
}

/** Outcome returned by `verifyKeyEpochGraph` indicating valid DAG or failure. */
export type VerifyKeyEpochGraphResult =
  | VerifiedKeyEpochGraph
  | Readonly<{
      failedEpochId?: KeyEpochId;
      message: string;
      ok: false;
      reason: 'invalid';
    }>;

/** Payload classification for encrypted envelopes stored on a blind relay. */
export type EnvelopeKind =
  | 'blob'
  | 'inc'
  | 'shallow'
  | 'snap'
  | 'snap-chunk'
  | 'snap-manifest';

/** Base-version anchor metadata linking an E2EE blind-relay envelope to a causal DAG checkpoint. */
export interface RelayBaseVersionAnchor {
  readonly baseFrontiers?: readonly string[];
  readonly dagDigest?: string;
  readonly revision?: number;
}

/** Version 1 AES-256-GCM encrypted envelope bound to a key epoch. */
export interface EncryptedEnvelopeV1 {
  readonly algorithm: 'aes-256-gcm+hkdf+ed25519';
  readonly baseAnchor?: RelayBaseVersionAnchor;
  readonly ciphertext: string;
  readonly docId: string;
  readonly epochId: KeyEpochId;
  readonly iv: string;
  readonly kind: EnvelopeKind;
  readonly salt: string;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 1;
  readonly writerDeviceId: string;
}

/** Version 2 encrypted envelope using a shreddable retention-bucket DEK. */
export interface EncryptedEnvelopeV2 {
  readonly algorithm: 'aes-256-gcm+hkdf+ed25519';
  readonly baseAnchor?: RelayBaseVersionAnchor;
  readonly ciphertext: string;
  readonly dekId: string;
  readonly docId: string;
  readonly epochId: KeyEpochId;
  readonly iv: string;
  readonly kind: EnvelopeKind;
  readonly retentionBucket: string;
  readonly salt: string;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 2;
  readonly writerDeviceId: string;
}

/** Union of supported v1 and v2 encrypted blind-relay envelope formats. */
export type EncryptedEnvelope = EncryptedEnvelopeV1 | EncryptedEnvelopeV2;

/** Reason code explaining why an encrypted envelope could not be decrypted. */
export type UnreadableEnvelopeReason =
  | 'crypto-shredded'
  | 'invalid-ciphertext'
  | 'invalid-signature'
  | 'key-pending'
  | 'key-unavailable'
  | 'stale-epoch'
  | 'unauthorized'
  | 'unsupported-version';

/** Metadata for an encrypted envelope that failed decryption or authorization. */
export interface UnreadableEnvelope {
  readonly docId: string;
  readonly envelopeId: string;
  readonly epochId: KeyEpochId;
  readonly reason: UnreadableEnvelopeReason;
  readonly writerDeviceId: string;
}

/** Freshness classification of an envelope relative to the latest epoch heads. */
export type EnvelopeLagStatus =
  | 'concurrent-branch'
  | 'current'
  | 'lagging'
  | 'revoked-cutoff';

/** Epoch depth, lag, and writer authorization audit metadata for an envelope. */
export interface EnvelopeAuditMetadata {
  readonly epochDepth: number;
  readonly epochId: KeyEpochId;
  readonly epochLag: number;
  readonly headEpochIds: readonly KeyEpochId[];
  readonly status: EnvelopeLagStatus;
  readonly writerAuthorizedAtHead: boolean;
  readonly writerDeviceId: string;
}

/** Aggregated audit summary tracking envelopes written under lagging epochs. */
export interface LaggingWriterSummary extends EnvelopeAuditMetadata {
  readonly count: number;
  readonly docId: string;
  readonly firstRecordedAt: number;
  readonly lastRecordedAt: number;
  readonly latestEnvelopeId: string;
  readonly outcome: 'accepted' | 'rejected';
  readonly reason?:
    | UnreadableEnvelopeReason
    | 'delivery-failed'
    | 'rotation-check-failed';
}

/** Outcome returned when publishing an encrypted envelope to a blind relay. */
export type BlindRelayPublishResult =
  | Readonly<{
      audit: EnvelopeAuditMetadata;
      envelopeId: string;
      ok: true;
    }>
  | Readonly<{
      headEpochIds?: readonly KeyEpochId[];
      message: string;
      ok: false;
      reason:
        | 'crypto-shredded'
        | 'invalid-epoch-chain'
        | 'invalid-signature'
        | 'key-pending'
        | 'size'
        | 'stale-epoch'
        | 'unauthorized'
        | 'unsupported-version';
    }>;

/** Outcome returned when publishing a signed key epoch to a blind relay. */
export type BlindRelayEpochResult =
  | Readonly<{
      hasConcurrentHeads: boolean;
      headEpochIds: readonly KeyEpochId[];
      ok: true;
    }>
  | Readonly<{
      headDepth?: number;
      headEpochIds?: readonly KeyEpochId[];
      message: string;
      ok: false;
      reason:
        | 'epoch-conflict'
        | 'invalid-epoch-chain'
        | 'size'
        | 'stale-heads'
        | 'too-many-heads'
        | 'unauthorized';
    }>;

/** Live relay notification emitted when an envelope or epoch is appended. */
export type BlindRelayEvent =
  | Readonly<{ envelope: EncryptedEnvelope; id: string; type: 'envelope' }>
  | Readonly<{ record: KeyEpochRecord; type: 'epoch' }>;

/** Paginated list of encrypted envelopes returned by a blind relay. */
export interface BlindRelayEnvelopePage {
  readonly envelopes: ReadonlyArray<
    Readonly<{ envelope: EncryptedEnvelope; id: string }>
  >;
  readonly nextCursor: string | null;
}

/** Configuration options and safety limits for creating a blind relay. */
export interface BlindRelayOptions {
  readonly allowBootstrapGenesis?: boolean;
  readonly maxConcurrentHeads?: number;
  readonly maxEnvelopeBytes?: number;
  readonly maxEpochBytes?: number;
  readonly maxStaleEpochLag?: number;
  readonly storage?: StorageAdapter;
  readonly trustedGenesisEpochId?: KeyEpochId;
}

/** Multi-document blind relay storing and serving verified encrypted epochs and envelopes. */
export interface BlindRelay {
  readonly listEnvelopes: (
    spaceId: string,
    docId: string,
    options?: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }>
  ) => Promise<BlindRelayEnvelopePage>;
  readonly listEpochs: (
    spaceId: string,
    docId: string
  ) => Promise<readonly KeyEpochRecord[]>;
  readonly publishEnvelope: (
    envelope: EncryptedEnvelope
  ) => Promise<BlindRelayPublishResult>;
  readonly publishEpoch: (
    record: KeyEpochRecord
  ) => Promise<BlindRelayEpochResult>;
  readonly subscribe: (
    spaceId: string,
    docId: string,
    listener: (event: BlindRelayEvent) => void
  ) => () => void;
}

/** Document-scoped client transport connected to a blind relay backend. */
export interface BlindRelayTransport {
  readonly listEnvelopes: (
    options?: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }>
  ) => Promise<BlindRelayEnvelopePage>;
  readonly listEpochs: () => Promise<readonly KeyEpochRecord[]>;
  readonly publishEnvelope: (
    envelope: EncryptedEnvelope
  ) => Promise<BlindRelayPublishResult>;
  readonly publishEpoch: (
    record: KeyEpochRecord
  ) => Promise<BlindRelayEpochResult>;
  readonly subscribe: (
    listener: (event: BlindRelayEvent) => void
  ) => () => void;
}

const DOMAIN_EPOCH_ID = 'local-sync-epoch-id-v2';
const DOMAIN_ENVELOPE_AAD_V1 = 'local-sync-envelope-v1';
const DOMAIN_ENVELOPE_AAD_V2 = 'local-sync-envelope-v2';
const DOMAIN_ENVELOPE_SIG = 'local-sync-envelope-sig-v2';

const DOMAIN_ENVELOPE_BASE_ANCHOR = 'local-sync-envelope-base-anchor-v1';

/** Validates the structural shape of an optional E2EE `RelayBaseVersionAnchor`. */
export function isValidRelayBaseVersionAnchor(
  value: unknown
): value is RelayBaseVersionAnchor {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (
    rec.revision !== undefined &&
    (typeof rec.revision !== 'number' ||
      !Number.isSafeInteger(rec.revision) ||
      rec.revision < 0)
  ) {
    return false;
  }
  if (
    rec.dagDigest !== undefined &&
    (typeof rec.dagDigest !== 'string' || rec.dagDigest.length === 0)
  ) {
    return false;
  }
  if (
    rec.baseFrontiers !== undefined &&
    (!Array.isArray(rec.baseFrontiers) ||
      !rec.baseFrontiers.every((f) => typeof f === 'string' && f.length > 0))
  ) {
    return false;
  }
  return true;
}

/** Encodes canonical length-prefixed signature input bytes for an encrypted envelope. */
export function buildEnvelopeSigData(params: {
  readonly baseAnchor?: RelayBaseVersionAnchor;
  readonly ciphertext: string;
  readonly dekId?: string;
  readonly docId: string;
  readonly epochId: string;
  readonly iv: string;
  readonly kind: string;
  readonly retentionBucket?: string;
  readonly salt: string;
  readonly spaceId: string;
  readonly version: 1 | 2;
  readonly writerDeviceId: string;
}): Uint8Array<ArrayBuffer> {
  const fields: string[] = [
    DOMAIN_ENVELOPE_SIG,
    String(params.version),
    params.spaceId,
    params.docId,
    params.epochId,
    params.kind,
    params.writerDeviceId,
    params.version === 2 ? (params.retentionBucket ?? '') : '',
    params.version === 2 ? (params.dekId ?? '') : '',
    params.salt,
    params.iv,
    params.ciphertext,
  ];
  if (params.baseAnchor !== undefined) {
    const anchor = params.baseAnchor;
    fields.push(
      DOMAIN_ENVELOPE_BASE_ANCHOR,
      anchor.revision !== undefined ? String(anchor.revision) : '',
      anchor.dagDigest ?? '',
      anchor.baseFrontiers !== undefined
        ? [...anchor.baseFrontiers].sort().join('\0')
        : ''
    );
  }
  return encodeInjectiveFields(fields);
}

function deepEqualRecords(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== 'object' ||
    a === null ||
    typeof b !== 'object' ||
    b === null
  ) {
    return false;
  }
  const aArr = Array.isArray(a);
  if (aArr !== Array.isArray(b)) return false;
  if (aArr) {
    const la = a as readonly unknown[];
    const lb = b as readonly unknown[];
    if (la.length !== lb.length) return false;
    for (let i = 0; i < la.length; i += 1) {
      if (!deepEqualRecords(la[i], lb[i])) return false;
    }
    return true;
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra);
  const kb = Object.keys(rb);
  if (ka.length !== kb.length) return false;
  for (const key of ka) {
    if (!Object.hasOwn(rb, key) || !deepEqualRecords(ra[key], rb[key])) {
      return false;
    }
  }
  return true;
}

/** Generates a new device identity with Ed25519 signing and X25519 agreement keys. */
export async function generateDeviceIdentity(
  options?: string | Readonly<{ deviceId?: string; extractable?: boolean }>
): Promise<DeviceIdentity> {
  const subtle = getSubtle();
  const deviceId =
    typeof options === 'string'
      ? options
      : (options?.deviceId ?? `dev-${Math.random().toString(36).slice(2, 10)}`);
  const extractable =
    typeof options === 'object' && options !== null
      ? (options.extractable ?? false)
      : false;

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
    algorithm: 'ed25519-x25519' as const,
    deviceId,
    signingPublicKey: toBase64Url(new Uint8Array(signingRaw)),
  });
  return Object.freeze({
    agreementKeyPair,
    deviceId,
    publicIdentity,
    signingKeyPair,
  });
}

interface VerifiedGraphInternals {
  readonly docId: string;
  readonly genesisEpochId: KeyEpochId;
  readonly ratchetById: ReadonlyMap<KeyEpochId, RatchetEpochLike>;
  readonly spaceId: string;
  readonly treesByEpochId: ReadonlyMap<KeyEpochId, ReconstructedRatchetTree>;
}

/** Public-only ratchet tree cache keyed by VerifiedKeyEpochGraph (zero secret material). */
const VERIFIED_GRAPH_INTERNALS = new WeakMap<
  VerifiedKeyEpochGraph,
  VerifiedGraphInternals
>();

function compareEpochIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toE2eeEpochMember(member: RatchetEpochMember): E2eeEpochMember {
  return Object.freeze({
    agreementPublicKey: member.agreementPublicKey,
    algorithm: 'ed25519-x25519' as const,
    deviceId: member.deviceId,
    leafIndex: member.leafIndex,
    role: member.role,
    signingPublicKey: member.signingPublicKey,
  });
}

function toRatchetEpochLike(record: KeyEpochRecord): RatchetEpochLike {
  return {
    ...(record.checkpointEnvelopeId !== undefined
      ? { checkpointEnvelopeId: record.checkpointEnvelopeId }
      : {}),
    ...(record.conflictResolutions !== undefined
      ? { conflictResolutions: record.conflictResolutions }
      : {}),
    createdAt: record.createdAt,
    depth: record.depth,
    docId: record.docId,
    epochId: record.epochId,
    membersHash: record.membersHash,
    ops: record.ops,
    parentEpochIds: record.parentEpochIds,
    ...(record.revokedCutoff !== undefined
      ? { revokedCutoff: record.revokedCutoff }
      : {}),
    revokedDeviceIds: record.revokedDeviceIds,
    signature: record.sig,
    signerDeviceId: record.signerDeviceId,
    spaceId: record.spaceId,
    tree: record.tree,
  };
}

function computeRevokedOrExcludedDeviceIds(
  epochRevokedDeviceIds: readonly string[],
  resolution: CausalAuthorityResolution,
  epochsById: ReadonlyMap<string, RatchetEpochLike>
): readonly string[] {
  const out = new Set<string>(epochRevokedDeviceIds);
  for (const id of resolution.revokedDeviceIds) out.add(id);
  for (const excludedId of resolution.excludedEpochIds) {
    const ep = epochsById.get(excludedId);
    if (ep) out.add(ep.signerDeviceId);
  }
  return [...out].sort(compareEpochIds);
}

function buildSyntheticTreePlaceholder(): RatchetTreeUpdatePayload {
  return {
    activeRootIndex: 0,
    capacity: 1,
    path: [],
    senderLeafIndex: 0,
    treeHash: '',
  };
}

function computeKeyEpochId(
  ep: Readonly<{
    createdAt: number;
    depth: number;
    docId: string;
    membersHash: string;
    parentEpochIds: readonly KeyEpochId[];
    signerDeviceId: string;
    spaceId: string;
    tree: Readonly<{ treeHash: string }>;
  }>
): Promise<KeyEpochId> {
  return sha256HexFields([
    DOMAIN_EPOCH_ID,
    ep.spaceId,
    ep.docId,
    String(ep.depth),
    ep.signerDeviceId,
    ep.membersHash,
    ep.tree.treeHash,
    String(ep.createdAt),
    ...ep.parentEpochIds.slice().sort(compareEpochIds),
  ]);
}

function isValidRevokedCutoffMap(value: unknown): value is VersionVector {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  for (const [peer, counter] of Object.entries(value)) {
    if (
      !isSafeObjectKey(peer) ||
      typeof counter !== 'number' ||
      !Number.isSafeInteger(counter) ||
      counter < 0
    ) {
      return false;
    }
  }
  return true;
}

/** Creates and signs the genesis v2 E2EE key epoch for a document. */
export async function createGenesisKeyEpoch(
  options: Readonly<{
    adminIdentity: DeviceIdentity;
    createdAt?: number;
    docId: string;
    members: readonly E2eeMemberInput[];
    spaceId: string;
  }>
): Promise<KeyEpochResult> {
  if (options.members.length === 0) {
    throw new Error('createGenesisKeyEpoch requires at least one member.');
  }
  const ops: EpochMembershipOp[] = options.members.map((m) => ({
    kind: 'add' as const,
    member: {
      agreementPublicKey: m.agreementPublicKey,
      deviceId: m.deviceId,
      role: m.role,
      signingPublicKey: m.signingPublicKey,
    },
  }));
  const syntheticId = '__genesis_candidate__';
  const syntheticGenesis: RatchetEpochLike = {
    depth: 0,
    docId: options.docId,
    epochId: syntheticId,
    membersHash: '',
    ops,
    parentEpochIds: [],
    revokedDeviceIds: [],
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: options.spaceId,
    tree: buildSyntheticTreePlaceholder(),
  };
  const resolution = await resolveCausalAuthorityDag({
    epochsById: new Map([[syntheticId, syntheticGenesis]]),
    tipEpochIds: [syntheticId],
    trustedGenesisEpochId: syntheticId,
  });
  const members: readonly E2eeEpochMember[] =
    resolution.members.map(toE2eeEpochMember);
  const [membersHash, built] = await Promise.all([
    computeMembersHash(resolution.members),
    buildRatchetTreeUpdate({
      depth: 0,
      docId: options.docId,
      members: resolution.members,
      parentEpochIds: [],
      parentTrees: [],
      revokedOrExcludedDeviceIds: [],
      signerDeviceId: options.adminIdentity.deviceId,
      spaceId: options.spaceId,
    }),
  ]);
  const createdAt = options.createdAt ?? Date.now();
  const epochId = await computeKeyEpochId({
    createdAt,
    depth: 0,
    docId: options.docId,
    membersHash,
    parentEpochIds: [],
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: options.spaceId,
    tree: built.update,
  });
  const baseFields = {
    createdAt,
    depth: 0,
    docId: options.docId,
    epochId,
    membersHash,
    ops,
    parentEpochIds: Object.freeze([] as KeyEpochId[]),
    revokedDeviceIds: Object.freeze([] as string[]),
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: options.spaceId,
    tree: built.update,
  };
  const sig = await signRatchetEpoch(
    baseFields,
    options.adminIdentity.signingKeyPair.privateKey
  );
  return Object.freeze({
    epochKey: built.epochKey,
    epochRecord: Object.freeze({ ...baseFields, sig, version: 2 as const }),
    members,
  });
}

/** Rotates membership or keys to produce a signed successor key epoch. */
export async function rotateKeyEpoch(
  options: Readonly<{
    addMembers?: readonly E2eeMemberInput[];
    adminIdentity: DeviceIdentity;
    checkpointEnvelopeId?: string;
    createdAt?: number;
    currentMembers?: readonly E2eeEpochMember[];
    parentEpochIds?: readonly KeyEpochId[];
    previousEpoch?: KeyEpochRecord;
    previousEpochs?: readonly KeyEpochRecord[];
    revokeDeviceIds?: readonly string[];
    revokedCutoff?: VersionVector;
    rotateLeafKeys?: Readonly<Record<string, string>>;
    trustedGenesisEpochId?: KeyEpochId;
    updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
  }>
): Promise<KeyEpochResult> {
  const prevRecords =
    options.previousEpochs && options.previousEpochs.length > 0
      ? options.previousEpochs
      : options.previousEpoch
        ? [options.previousEpoch]
        : [];
  const samplePrev = prevRecords.at(-1);
  if (!samplePrev) {
    throw new Error('rotateKeyEpoch requires at least one previous epoch.');
  }

  if (
    options.revokedCutoff !== undefined &&
    !isValidRevokedCutoffMap(options.revokedCutoff)
  ) {
    throw new TypeError('Invalid revokedCutoff map in rotateKeyEpoch.');
  }
  if (
    options.trustedGenesisEpochId !== undefined &&
    (typeof options.trustedGenesisEpochId !== 'string' ||
      options.trustedGenesisEpochId.length === 0)
  ) {
    throw new TypeError('Invalid trustedGenesisEpochId in rotateKeyEpoch.');
  }

  const verifiedPrev = await verifyKeyEpochGraph(
    prevRecords,
    options.trustedGenesisEpochId !== undefined
      ? {
          docId: samplePrev.docId,
          spaceId: samplePrev.spaceId,
          trustedGenesisEpochId: options.trustedGenesisEpochId,
        }
      : undefined
  );
  if (!verifiedPrev.ok) {
    throw new Error(
      `Cannot rotate invalid epoch graph: ${verifiedPrev.message}`
    );
  }
  const prevInternals = VERIFIED_GRAPH_INTERNALS.get(verifiedPrev);
  if (!prevInternals) {
    throw new Error('Missing verified ratchet trees for previous epochs.');
  }

  const parentEpochIds: readonly KeyEpochId[] =
    options.parentEpochIds && options.parentEpochIds.length > 0
      ? [...new Set(options.parentEpochIds)]
      : verifiedPrev.heads.map((h) => h.epochId);

  const parentTrees: ReconstructedRatchetTree[] = [];
  let maxParentDepth = -1;
  for (const pid of parentEpochIds) {
    const parentEpoch = prevInternals.ratchetById.get(pid);
    const parentTree = prevInternals.treesByEpochId.get(pid);
    if (!parentEpoch || !parentTree) {
      throw new Error(`Unknown parent epoch "${pid}" in rotateKeyEpoch.`);
    }
    if (parentEpoch.depth > maxParentDepth) maxParentDepth = parentEpoch.depth;
    parentTrees.push(parentTree);
  }
  const depth = maxParentDepth + 1;

  const ops: EpochMembershipOp[] = [];
  for (const added of options.addMembers ?? []) {
    ops.push({
      kind: 'add',
      member: {
        agreementPublicKey: added.agreementPublicKey,
        deviceId: added.deviceId,
        role: added.role,
        signingPublicKey: added.signingPublicKey,
      },
    });
  }
  for (const [deviceId, role] of Object.entries(options.updateRoles ?? {})) {
    ops.push({ deviceId, kind: 'set-role', role });
  }
  for (const [deviceId, agreementPublicKey] of Object.entries(
    options.rotateLeafKeys ?? {}
  )) {
    ops.push({ agreementPublicKey, deviceId, kind: 'rotate-leaf-key' });
  }
  const revokedDeviceIds = [...(options.revokeDeviceIds ?? [])];
  for (const deviceId of revokedDeviceIds) {
    ops.push({ deviceId, kind: 'revoke' });
  }

  const candidateId = '__rotate_candidate__';
  const candidateEpoch: RatchetEpochLike = {
    depth,
    docId: samplePrev.docId,
    epochId: candidateId,
    membersHash: '',
    ops,
    parentEpochIds,
    revokedDeviceIds,
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: samplePrev.spaceId,
    tree: buildSyntheticTreePlaceholder(),
  };
  const candidateEpochsById = new Map<string, RatchetEpochLike>(
    prevInternals.ratchetById
  );
  candidateEpochsById.set(candidateId, candidateEpoch);

  const resolution = await resolveCausalAuthorityDag({
    epochsById: candidateEpochsById,
    tipEpochIds: [candidateId],
    trustedGenesisEpochId: prevInternals.genesisEpochId,
  });
  if (resolution.excludedEpochIds.has(candidateId)) {
    throw new Error(
      `Signer "${options.adminIdentity.deviceId}" is not authorized to rotate epoch.`
    );
  }

  const members: readonly E2eeEpochMember[] =
    resolution.members.map(toE2eeEpochMember);
  const revokedOrExcludedDeviceIds = computeRevokedOrExcludedDeviceIds(
    revokedDeviceIds,
    resolution,
    candidateEpochsById
  );

  const [membersHash, built] = await Promise.all([
    computeMembersHash(resolution.members),
    buildRatchetTreeUpdate({
      depth,
      docId: samplePrev.docId,
      members: resolution.members,
      parentEpochIds,
      parentTrees,
      revokedOrExcludedDeviceIds,
      signerDeviceId: options.adminIdentity.deviceId,
      spaceId: samplePrev.spaceId,
    }),
  ]);

  const createdAt = options.createdAt ?? Date.now();
  const epochId = await computeKeyEpochId({
    createdAt,
    depth,
    docId: samplePrev.docId,
    membersHash,
    parentEpochIds,
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: samplePrev.spaceId,
    tree: built.update,
  });

  const conflictResolutions: readonly EpochConflictResolution[] =
    resolution.conflictResolutions.map((c) => ({
      deviceId: c.deviceId,
      kind: c.kind,
      winningEpochId: c.winningEpochId,
    }));

  const frozenCutoff = options.revokedCutoff
    ? Object.freeze({ ...options.revokedCutoff })
    : undefined;

  const baseFields = {
    ...(options.checkpointEnvelopeId !== undefined
      ? { checkpointEnvelopeId: options.checkpointEnvelopeId }
      : {}),
    ...(conflictResolutions.length > 0 ? { conflictResolutions } : {}),
    createdAt,
    depth,
    docId: samplePrev.docId,
    epochId,
    membersHash,
    ops,
    parentEpochIds: Object.freeze([...parentEpochIds]),
    ...(frozenCutoff !== undefined ? { revokedCutoff: frozenCutoff } : {}),
    revokedDeviceIds: Object.freeze(revokedDeviceIds),
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: samplePrev.spaceId,
    tree: built.update,
  };
  const sig = await signRatchetEpoch(
    baseFields,
    options.adminIdentity.signingKeyPair.privateKey
  );
  return Object.freeze({
    epochKey: built.epochKey,
    epochRecord: Object.freeze({ ...baseFields, sig, version: 2 as const }),
    members,
  });
}

/** Verifies signatures, authority DAG, and ratchet transitions across key epochs. */
export async function verifyKeyEpochGraph(
  records: readonly KeyEpochRecord[],
  options?: Readonly<{
    docId: string;
    spaceId: string;
    trustedGenesisEpochId: KeyEpochId;
  }>
): Promise<VerifyKeyEpochGraphResult> {
  if (records.length === 0) {
    return Object.freeze({
      message: 'Empty key epoch graph.',
      ok: false as const,
      reason: 'invalid' as const,
    });
  }

  const invalid = (
    message: string,
    failedEpochId?: KeyEpochId
  ): VerifyKeyEpochGraphResult =>
    Object.freeze({
      ...(failedEpochId !== undefined ? { failedEpochId } : {}),
      message,
      ok: false as const,
      reason: 'invalid' as const,
    });

  const byId = new Map<KeyEpochId, KeyEpochRecord>();
  const expectedSpaceId = options?.spaceId ?? records[0]?.spaceId;
  const expectedDocId = options?.docId ?? records[0]?.docId;

  for (const ep of records) {
    if (
      !ep ||
      typeof ep.epochId !== 'string' ||
      ep.epochId.length === 0 ||
      typeof ep.sig !== 'string' ||
      ep.sig.length === 0 ||
      typeof ep.signerDeviceId !== 'string' ||
      ep.signerDeviceId.length === 0 ||
      typeof ep.docId !== 'string' ||
      typeof ep.spaceId !== 'string' ||
      typeof ep.membersHash !== 'string' ||
      typeof ep.depth !== 'number' ||
      !Number.isSafeInteger(ep.depth) ||
      ep.depth < 0 ||
      typeof ep.createdAt !== 'number' ||
      !Number.isFinite(ep.createdAt) ||
      ep.version !== 2 ||
      !ep.tree ||
      typeof ep.tree !== 'object' ||
      typeof ep.tree.treeHash !== 'string' ||
      !Array.isArray(ep.parentEpochIds) ||
      ep.parentEpochIds.some((id) => typeof id !== 'string') ||
      !Array.isArray(ep.revokedDeviceIds) ||
      ep.revokedDeviceIds.some((id) => typeof id !== 'string') ||
      !Array.isArray(ep.ops) ||
      (ep.checkpointEnvelopeId !== undefined &&
        typeof ep.checkpointEnvelopeId !== 'string') ||
      (ep.revokedCutoff !== undefined &&
        !isValidRevokedCutoffMap(ep.revokedCutoff)) ||
      (ep.conflictResolutions !== undefined &&
        (!Array.isArray(ep.conflictResolutions) ||
          ep.conflictResolutions.some(
            (c) =>
              !c ||
              typeof c !== 'object' ||
              typeof c.kind !== 'string' ||
              typeof c.deviceId !== 'string' ||
              typeof c.winningEpochId !== 'string'
          )))
    ) {
      return invalid('Malformed key epoch record.', ep?.epochId);
    }
    if (ep.docId !== expectedDocId || ep.spaceId !== expectedSpaceId) {
      return invalid(
        `Epoch ${ep.epochId} does not match expected space/doc.`,
        ep.epochId
      );
    }
    if (byId.has(ep.epochId)) {
      return invalid(`Duplicate epochId "${ep.epochId}" in graph.`, ep.epochId);
    }
    byId.set(ep.epochId, ep);
  }

  const genesisCandidates = [...byId.values()].filter(
    (ep) => ep.parentEpochIds.length === 0
  );
  if (genesisCandidates.length !== 1 || genesisCandidates[0].depth !== 0) {
    return invalid(
      'Key epoch graph must have exactly one depth-0 genesis epoch.',
      genesisCandidates[0]?.epochId
    );
  }
  const genesis = genesisCandidates[0];
  if (
    options?.trustedGenesisEpochId !== undefined &&
    genesis.epochId !== options.trustedGenesisEpochId
  ) {
    return invalid(
      `Missing or untrusted genesis epoch "${options.trustedGenesisEpochId}".`,
      genesis.epochId
    );
  }

  const sorted = [...byId.values()].sort((a, b) =>
    a.depth !== b.depth
      ? a.depth - b.depth
      : compareEpochIds(a.epochId, b.epochId)
  );

  for (const ep of sorted) {
    if (ep.epochId === genesis.epochId) continue;
    const seenParents = new Set<string>();
    let maxParentDepth = -1;
    for (const pid of ep.parentEpochIds) {
      if (seenParents.has(pid)) {
        return invalid(
          `Duplicate parent epoch "${pid}" on "${ep.epochId}".`,
          ep.epochId
        );
      }
      seenParents.add(pid);
      const parent = byId.get(pid);
      if (!parent) {
        return invalid(
          `Epoch "${ep.epochId}" references missing parent "${pid}".`,
          ep.epochId
        );
      }
      if (parent.depth >= ep.depth) {
        return invalid(
          `Epoch "${ep.epochId}" depth ${ep.depth} must exceed parent "${pid}" depth ${parent.depth}.`,
          ep.epochId
        );
      }
      if (parent.depth > maxParentDepth) maxParentDepth = parent.depth;
    }
    if (ep.depth !== maxParentDepth + 1) {
      return invalid(
        `Epoch "${ep.epochId}" has invalid depth ${ep.depth}; expected ${maxParentDepth + 1}.`,
        ep.epochId
      );
    }
  }

  const ratchetById = new Map<KeyEpochId, RatchetEpochLike>();
  for (const ep of sorted) {
    ratchetById.set(ep.epochId, toRatchetEpochLike(ep));
  }

  const hashCache = new Map<string, string>();
  const treesByEpochId = new Map<KeyEpochId, ReconstructedRatchetTree>();
  const membersByEpochId = new Map<KeyEpochId, readonly E2eeEpochMember[]>();

  for (const ep of sorted) {
    const expectedEpochId = await computeKeyEpochId(ep);
    if (ep.epochId !== expectedEpochId) {
      return invalid(
        `Epoch "${ep.epochId}" failed content-hash epochId verification.`,
        ep.epochId
      );
    }
    const ratchetEp = ratchetById.get(ep.epochId);
    if (!ratchetEp) {
      return invalid(`Missing epoch "${ep.epochId}".`, ep.epochId);
    }
    let epResolution: CausalAuthorityResolution;
    try {
      epResolution = await resolveCausalAuthorityDag({
        epochsById: ratchetById,
        tipEpochIds: [ep.epochId],
        trustedGenesisEpochId: genesis.epochId,
      });
    } catch (error) {
      return invalid(
        error instanceof Error
          ? error.message
          : 'Causal authority DAG resolution failed.',
        ep.epochId
      );
    }

    if (epResolution.excludedEpochIds.has(ep.epochId)) {
      return invalid(
        `Epoch "${ep.epochId}" signer "${ep.signerDeviceId}" is not authorized.`,
        ep.epochId
      );
    }

    const parentTrees: ReconstructedRatchetTree[] = [];
    for (const pid of ep.parentEpochIds) {
      const parentTree = treesByEpochId.get(pid);
      if (!parentTree) {
        return invalid(
          `Missing verified parent tree "${pid}" for "${ep.epochId}".`,
          ep.epochId
        );
      }
      parentTrees.push(parentTree);
    }

    const revokedOrExcludedDeviceIds = computeRevokedOrExcludedDeviceIds(
      ep.revokedDeviceIds,
      epResolution,
      ratchetById
    );
    let treeResult: Awaited<ReturnType<typeof verifyAndApplyRatchetTreeUpdate>>;
    try {
      treeResult = await verifyAndApplyRatchetTreeUpdate({
        epoch: ratchetEp,
        hashCache,
        members: epResolution.members,
        parentTrees,
        requireSignature: true,
        revokedOrExcludedDeviceIds,
      });
    } catch (error) {
      return invalid(
        error instanceof Error
          ? error.message
          : 'Ratchet tree verification failed.',
        ep.epochId
      );
    }

    if (!treeResult.ok) {
      return invalid(treeResult.message, ep.epochId);
    }
    treesByEpochId.set(ep.epochId, treeResult.tree);
    membersByEpochId.set(
      ep.epochId,
      Object.freeze(epResolution.members.map(toE2eeEpochMember))
    );
  }

  const parentSet = new Set<KeyEpochId>();
  for (const ep of sorted) {
    for (const p of ep.parentEpochIds) parentSet.add(p);
  }
  const heads = sorted.filter((ep) => !parentSet.has(ep.epochId));
  if (heads.length === 0) {
    return invalid('Key epoch graph contains no valid heads.');
  }

  let fullResolution: CausalAuthorityResolution;
  try {
    fullResolution = await resolveCausalAuthorityDag({
      epochsById: ratchetById,
      tipEpochIds: heads.map((h) => h.epochId),
      trustedGenesisEpochId: genesis.epochId,
    });
  } catch (error) {
    return invalid(
      error instanceof Error
        ? error.message
        : 'Causal authority DAG resolution failed.'
    );
  }

  const activeHeads = heads.filter(
    (h) => !fullResolution.excludedEpochIds.has(h.epochId)
  );
  const effectiveHeads = activeHeads.length > 0 ? activeHeads : heads;
  const latestEpoch = effectiveHeads.at(-1) ?? sorted.at(-1);
  if (!latestEpoch) {
    return invalid('Empty key epoch graph.');
  }

  const conflictResolutions: readonly EpochConflictResolution[] = Object.freeze(
    fullResolution.conflictResolutions.map((c) =>
      Object.freeze({
        deviceId: c.deviceId,
        kind: c.kind,
        winningEpochId: c.winningEpochId,
      })
    )
  );

  const verifiedGraph: VerifiedKeyEpochGraph = Object.freeze({
    conflictResolutions,
    convergedMembers: Object.freeze(
      fullResolution.members.map(toE2eeEpochMember)
    ),
    epochs: Object.freeze(sorted),
    excludedEpochIds: fullResolution.excludedEpochIds,
    hasConcurrentHeads: effectiveHeads.length > 1,
    heads: Object.freeze(effectiveHeads),
    latestEpoch,
    membersByEpochId,
    ok: true as const,
    safeWriteHead: effectiveHeads.length === 1 ? latestEpoch : null,
  });

  VERIFIED_GRAPH_INTERNALS.set(verifiedGraph, {
    docId: genesis.docId,
    genesisEpochId: genesis.epochId,
    ratchetById,
    spaceId: genesis.spaceId,
    treesByEpochId,
  });

  return verifiedGraph;
}

async function resolveVerifiedGraphForScope(params: {
  readonly epochs?: readonly KeyEpochRecord[];
  readonly expectedDocId: string;
  readonly expectedSpaceId: string;
  readonly includeEpoch?: KeyEpochRecord;
  readonly trustedGenesisEpochId?: KeyEpochId;
  readonly verifiedGraph?: VerifiedKeyEpochGraph;
}): Promise<
  | Readonly<{
      internals: VerifiedGraphInternals;
      ok: true;
      verifiedGraph: VerifiedKeyEpochGraph;
    }>
  | Readonly<{ ok: false; reason: 'key-pending' | 'unauthorized' }>
> {
  const { verifiedGraph } = params;
  const cachedInternals = verifiedGraph
    ? VERIFIED_GRAPH_INTERNALS.get(verifiedGraph)
    : undefined;
  if (verifiedGraph && cachedInternals) {
    if (
      (params.trustedGenesisEpochId !== undefined &&
        cachedInternals.genesisEpochId !== params.trustedGenesisEpochId) ||
      cachedInternals.docId !== params.expectedDocId ||
      cachedInternals.spaceId !== params.expectedSpaceId
    ) {
      return { ok: false, reason: 'unauthorized' };
    }
    return { internals: cachedInternals, ok: true, verifiedGraph };
  }

  const baseEpochs = verifiedGraph?.epochs ?? params.epochs ?? [];
  const { includeEpoch } = params;
  const sourceEpochs =
    includeEpoch && !baseEpochs.some((e) => e.epochId === includeEpoch.epochId)
      ? [...baseEpochs, includeEpoch]
      : baseEpochs;
  if (sourceEpochs.length === 0) return { ok: false, reason: 'key-pending' };
  if (
    typeof params.trustedGenesisEpochId !== 'string' ||
    params.trustedGenesisEpochId.length === 0
  ) {
    return { ok: false, reason: 'unauthorized' };
  }
  const verified = await verifyKeyEpochGraph(sourceEpochs, {
    docId: params.expectedDocId,
    spaceId: params.expectedSpaceId,
    trustedGenesisEpochId: params.trustedGenesisEpochId,
  });
  const internals = verified.ok
    ? VERIFIED_GRAPH_INTERNALS.get(verified)
    : undefined;
  if (!verified.ok || !internals) return { ok: false, reason: 'unauthorized' };
  return { internals, ok: true, verifiedGraph: verified };
}

/** Unwraps the symmetric epoch key for a device from a key epoch record. */
export async function unwrapEpochKey(
  epochRecord: KeyEpochRecord,
  identity: DeviceIdentity,
  options: Readonly<{
    epochs?: readonly KeyEpochRecord[];
    expectedDocId?: string;
    expectedSpaceId?: string;
    trustedGenesisEpochId?: KeyEpochId;
    verifiedGraph?: VerifiedKeyEpochGraph;
  }> = {}
): Promise<
  | Readonly<{ epochKey: CryptoKey; ok: true; role: E2eeMemberRole }>
  | Readonly<{ ok: false; reason: 'invalid-ciphertext' | 'key-unavailable' }>
> {
  const fail = (
    reason: 'invalid-ciphertext' | 'key-unavailable' = 'key-unavailable'
  ) => Object.freeze({ ok: false as const, reason });

  if (
    !identity ||
    typeof identity.deviceId !== 'string' ||
    !identity.agreementKeyPair?.privateKey
  ) {
    return fail();
  }
  const expectedSpaceId = options.expectedSpaceId ?? epochRecord.spaceId;
  const expectedDocId = options.expectedDocId ?? epochRecord.docId;
  if (
    epochRecord.spaceId !== expectedSpaceId ||
    epochRecord.docId !== expectedDocId
  ) {
    return fail();
  }

  const resolved = await resolveVerifiedGraphForScope({
    epochs: options.epochs,
    expectedDocId,
    expectedSpaceId,
    includeEpoch: epochRecord,
    trustedGenesisEpochId: options.trustedGenesisEpochId,
    verifiedGraph: options.verifiedGraph,
  });
  if (!resolved.ok) return fail();
  const { internals, verifiedGraph } = resolved;
  if (verifiedGraph.excludedEpochIds.has(epochRecord.epochId)) return fail();
  const graphEpoch = verifiedGraph.epochs.find(
    (e) => e.epochId === epochRecord.epochId
  );
  if (!graphEpoch || !deepEqualRecords(graphEpoch, epochRecord)) return fail();

  const member = (
    verifiedGraph.membersByEpochId.get(epochRecord.epochId) ?? []
  ).find((m) => m.deviceId === identity.deviceId);
  const tree = internals.treesByEpochId.get(epochRecord.epochId);
  const ratchetEpoch = internals.ratchetById.get(epochRecord.epochId);
  if (!member || !tree || !ratchetEpoch) return fail();

  try {
    const epochKey = await unwrapRatchetEpochKey({
      agreementPrivateKey: identity.agreementKeyPair.privateKey,
      deviceId: identity.deviceId,
      epoch: ratchetEpoch,
      epochsById: internals.ratchetById,
      tree,
      treesByEpochId: internals.treesByEpochId,
    });
    return Object.freeze({ epochKey, ok: true as const, role: member.role });
  } catch {
    return fail('invalid-ciphertext');
  }
}

function buildEnvelopeAad(params: {
  readonly dekId?: string;
  readonly docId: string;
  readonly epochId: KeyEpochId;
  readonly kind: EnvelopeKind;
  readonly retentionBucket?: string;
  readonly spaceId: string;
  readonly version: 1 | 2;
  readonly writerDeviceId: string;
}): Uint8Array<ArrayBuffer> {
  if (params.version === 2) {
    return encodeInjectiveFields([
      DOMAIN_ENVELOPE_AAD_V2,
      params.spaceId,
      params.docId,
      params.epochId,
      params.kind,
      params.writerDeviceId,
      params.retentionBucket ?? '',
      params.dekId ?? '',
    ]);
  }
  return encodeInjectiveFields([
    DOMAIN_ENVELOPE_AAD_V1,
    params.spaceId,
    params.docId,
    params.epochId,
    params.kind,
    params.writerDeviceId,
  ]);
}

async function resolveEnvelopeAesKey(
  key: CryptoKey,
  info: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  usage: 'decrypt' | 'encrypt'
): Promise<CryptoKey> {
  if (key.algorithm.name === 'HKDF') {
    return getSubtle().deriveKey(
      { hash: 'SHA-256', info, name: 'HKDF', salt },
      key,
      { length: 256, name: 'AES-GCM' },
      false,
      [usage]
    );
  }
  return key;
}

/** Encrypts and signs plaintext into a v1 or v2 encrypted envelope. */
export async function encryptEnvelope(
  options: Readonly<{
    baseAnchor?: RelayBaseVersionAnchor;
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
): Promise<EncryptedEnvelope> {
  if (
    options.baseAnchor !== undefined &&
    !isValidRelayBaseVersionAnchor(options.baseAnchor)
  ) {
    throw new TypeError('Invalid baseAnchor payload on encrypted envelope.');
  }
  const iv = new Uint8Array(new ArrayBuffer(12));
  const salt = new Uint8Array(new ArrayBuffer(16));
  globalThis.crypto.getRandomValues(iv);
  globalThis.crypto.getRandomValues(salt);
  if (isAllZero(salt)) salt[0] = 1;

  const version = options.dek ? 2 : 1;
  const aad = buildEnvelopeAad({
    dekId: options.dek?.dekId,
    docId: options.docId,
    epochId: options.epochRecord.epochId,
    kind: options.kind,
    retentionBucket: options.dek?.retentionBucket,
    spaceId: options.spaceId,
    version,
    writerDeviceId: options.identity.deviceId,
  });

  const baseKey = options.dek?.dekKey ?? options.epochKey;
  const aesKey = await resolveEnvelopeAesKey(baseKey, aad, salt, 'encrypt');
  const cipher = await getSubtle().encrypt(
    { additionalData: aad, iv, name: 'AES-GCM' },
    aesKey,
    toBytes(options.plaintext)
  );
  const ciphertext = toBase64Url(new Uint8Array(cipher));
  const ivB64 = toBase64Url(iv);
  const saltB64 = toBase64Url(salt);

  const sig = await signEd25519(
    options.identity.signingKeyPair.privateKey,
    buildEnvelopeSigData({
      ...(options.baseAnchor !== undefined
        ? { baseAnchor: options.baseAnchor }
        : {}),
      ciphertext,
      dekId: options.dek?.dekId,
      docId: options.docId,
      epochId: options.epochRecord.epochId,
      iv: ivB64,
      kind: options.kind,
      retentionBucket: options.dek?.retentionBucket,
      salt: saltB64,
      spaceId: options.spaceId,
      version,
      writerDeviceId: options.identity.deviceId,
    })
  );

  const normalizedAnchor: RelayBaseVersionAnchor | undefined =
    options.baseAnchor !== undefined
      ? Object.freeze({
          ...(options.baseAnchor.baseFrontiers !== undefined
            ? {
                baseFrontiers: Object.freeze([
                  ...options.baseAnchor.baseFrontiers,
                ]),
              }
            : {}),
          ...(options.baseAnchor.dagDigest !== undefined
            ? { dagDigest: options.baseAnchor.dagDigest }
            : {}),
          ...(options.baseAnchor.revision !== undefined
            ? { revision: options.baseAnchor.revision }
            : {}),
        })
      : undefined;

  const common = {
    algorithm: 'aes-256-gcm+hkdf+ed25519' as const,
    ...(normalizedAnchor !== undefined ? { baseAnchor: normalizedAnchor } : {}),
    ciphertext,
    docId: options.docId,
    epochId: options.epochRecord.epochId,
    iv: ivB64,
    kind: options.kind,
    salt: saltB64,
    sig,
    spaceId: options.spaceId,
    writerDeviceId: options.identity.deviceId,
  };
  return options.dek
    ? Object.freeze({
        ...common,
        dekId: options.dek.dekId,
        retentionBucket: options.dek.retentionBucket,
        version: 2 as const,
      })
    : Object.freeze({ ...common, version: 1 as const });
}

/** Evaluates writer authorization, epoch lag, and revocation cutoff for an envelope. */
export function evaluateEnvelopeRevocationAccess(
  envelope: EncryptedEnvelope,
  targetEpoch: KeyEpochRecord,
  verifiedGraph: VerifiedKeyEpochGraph
): Readonly<{
  audit: EnvelopeAuditMetadata;
  cutoffRequired: boolean;
  missingCutoff: boolean;
  revokedCutoff?: VersionVector;
}> {
  const byId = new Map<KeyEpochId, KeyEpochRecord>();
  for (const ep of verifiedGraph.epochs) {
    byId.set(ep.epochId, ep);
  }

  const ancestors = new Set<KeyEpochId>([targetEpoch.epochId]);
  const queue: KeyEpochId[] = [...targetEpoch.parentEpochIds];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (pid === undefined || ancestors.has(pid)) continue;
    ancestors.add(pid);
    const parent = byId.get(pid);
    if (parent) {
      for (const grand of parent.parentEpochIds) {
        if (!ancestors.has(grand)) queue.push(grand);
      }
    }
  }

  const writerAuthorizedAtHead = verifiedGraph.convergedMembers.some(
    (m) => m.deviceId === envelope.writerDeviceId && m.role !== 'read'
  );

  let cutoffRequired = false;
  let missingCutoff = false;
  let intersectedCutoff: VersionVector | undefined;

  for (const other of verifiedGraph.epochs) {
    if (
      ancestors.has(other.epochId) ||
      verifiedGraph.excludedEpochIds.has(other.epochId)
    ) {
      continue;
    }

    const otherMembers =
      verifiedGraph.membersByEpochId.get(other.epochId) ?? [];
    const otherWriter = otherMembers.find(
      (m) => m.deviceId === envelope.writerDeviceId
    );
    const hasWriteInOther =
      otherWriter !== undefined && otherWriter.role !== 'read';
    if (hasWriteInOther) continue;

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
        return pm !== undefined && pm.role !== 'read';
      });

    if (!explicitWriteLoss && !allParentsHadWrite) continue;

    cutoffRequired = true;
    if (
      other.revokedCutoff === undefined ||
      !isValidRevokedCutoffMap(other.revokedCutoff) ||
      !Object.hasOwn(other.revokedCutoff, envelope.writerDeviceId)
    ) {
      missingCutoff = true;
    } else if (intersectedCutoff === undefined) {
      intersectedCutoff = Object.freeze({ ...other.revokedCutoff });
    } else {
      const tightened: Record<string, number> = {};
      for (const [peer, prevLimit] of Object.entries(intersectedCutoff)) {
        if (
          !isSafeObjectKey(peer) ||
          !Object.hasOwn(other.revokedCutoff, peer)
        ) {
          continue;
        }
        tightened[peer] = Math.min(prevLimit, other.revokedCutoff[peer]);
      }
      intersectedCutoff = Object.freeze(tightened);
    }
  }

  if (
    cutoffRequired &&
    (intersectedCutoff === undefined ||
      !Object.hasOwn(intersectedCutoff, envelope.writerDeviceId))
  ) {
    missingCutoff = true;
  }

  if (!writerAuthorizedAtHead && !cutoffRequired) {
    cutoffRequired = true;
    missingCutoff = true;
  }

  const epochLag = Math.max(
    0,
    verifiedGraph.latestEpoch.depth - targetEpoch.depth
  );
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

  const audit: EnvelopeAuditMetadata = Object.freeze({
    epochDepth: targetEpoch.depth,
    epochId: targetEpoch.epochId,
    epochLag,
    headEpochIds: Object.freeze(verifiedGraph.heads.map((h) => h.epochId)),
    status,
    writerAuthorizedAtHead,
    writerDeviceId: envelope.writerDeviceId,
  });

  return Object.freeze({
    audit,
    cutoffRequired,
    missingCutoff,
    ...(intersectedCutoff !== undefined
      ? { revokedCutoff: intersectedCutoff }
      : {}),
  });
}

/** Verifies, authorizes, and decrypts an encrypted envelope for a device identity. */
export async function decryptEnvelope(
  options: Readonly<{
    allowRevokedWithCutoff?: boolean;
    envelope: EncryptedEnvelope;
    epochs?: readonly KeyEpochRecord[];
    expectedDocId: string;
    expectedSpaceId: string;
    identity: DeviceIdentity;
    resolveDek?: (
      epochId: KeyEpochId,
      retentionBucket: string,
      dekId: string
    ) => Promise<CryptoKey | null> | CryptoKey | null;
    trustedGenesisEpochId?: KeyEpochId;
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
> {
  const fail = (
    reason: UnreadableEnvelopeReason,
    audit?: EnvelopeAuditMetadata
  ) =>
    Object.freeze({
      ...(audit ? { audit } : {}),
      ok: false as const,
      reason,
    });

  const { envelope } = options;
  if (
    envelope.docId !== options.expectedDocId ||
    envelope.spaceId !== options.expectedSpaceId
  ) {
    return fail('unauthorized');
  }
  if (envelope.version !== 1 && envelope.version !== 2) {
    return fail('unsupported-version');
  }

  const resolvedGraph = await resolveVerifiedGraphForScope({
    epochs: options.epochs,
    expectedDocId: options.expectedDocId,
    expectedSpaceId: options.expectedSpaceId,
    trustedGenesisEpochId: options.trustedGenesisEpochId,
    verifiedGraph: options.verifiedGraph,
  });
  if (!resolvedGraph.ok) return fail(resolvedGraph.reason);
  const { verifiedGraph } = resolvedGraph;

  const epoch = verifiedGraph.epochs.find(
    (e) => e.epochId === envelope.epochId
  );
  if (!epoch) return fail('key-pending');
  if (verifiedGraph.excludedEpochIds.has(epoch.epochId)) {
    return fail('unauthorized');
  }

  const writer = (verifiedGraph.membersByEpochId.get(epoch.epochId) ?? []).find(
    (m) => m.deviceId === envelope.writerDeviceId
  );
  if (!writer || writer.role === 'read') return fail('unauthorized');

  let iv: Uint8Array<ArrayBuffer>;
  let salt: Uint8Array<ArrayBuffer>;
  let rawCiphertext: Uint8Array<ArrayBuffer>;
  try {
    iv = fromBase64Url(envelope.iv);
    salt = fromBase64Url(envelope.salt);
    rawCiphertext = fromBase64Url(envelope.ciphertext);
  } catch {
    return fail('invalid-ciphertext');
  }
  if (iv.byteLength !== 12 || salt.byteLength !== 16 || isAllZero(salt)) {
    return fail('invalid-ciphertext');
  }

  const sigValid = await verifyEd25519(
    writer.signingPublicKey,
    envelope.sig,
    buildEnvelopeSigData(envelope)
  );
  if (!sigValid) return fail('invalid-signature');

  const access = evaluateEnvelopeRevocationAccess(
    envelope,
    epoch,
    verifiedGraph
  );
  if (
    access.cutoffRequired &&
    (options.allowRevokedWithCutoff !== true ||
      access.missingCutoff ||
      access.revokedCutoff === undefined ||
      !Object.hasOwn(access.revokedCutoff, envelope.writerDeviceId) ||
      access.revokedCutoff[envelope.writerDeviceId] <= 0)
  ) {
    return fail('stale-epoch', access.audit);
  }

  const unwrapped = await unwrapEpochKey(epoch, options.identity, {
    expectedDocId: options.expectedDocId,
    expectedSpaceId: options.expectedSpaceId,
    ...(options.trustedGenesisEpochId !== undefined
      ? { trustedGenesisEpochId: options.trustedGenesisEpochId }
      : {}),
    verifiedGraph,
  });
  if (!unwrapped.ok) return fail(unwrapped.reason, access.audit);

  let baseKey: CryptoKey;
  if (envelope.version === 2) {
    if (!options.resolveDek) return fail('unauthorized', access.audit);
    const resolvedDek = await options.resolveDek(
      envelope.epochId,
      envelope.retentionBucket,
      envelope.dekId
    );
    if (!resolvedDek) return fail('crypto-shredded', access.audit);
    baseKey = resolvedDek;
  } else {
    baseKey = unwrapped.epochKey;
  }

  const aad = buildEnvelopeAad({
    dekId: envelope.version === 2 ? envelope.dekId : undefined,
    docId: envelope.docId,
    epochId: envelope.epochId,
    kind: envelope.kind,
    retentionBucket:
      envelope.version === 2 ? envelope.retentionBucket : undefined,
    spaceId: envelope.spaceId,
    version: envelope.version,
    writerDeviceId: envelope.writerDeviceId,
  });

  try {
    const aesKey = await resolveEnvelopeAesKey(baseKey, aad, salt, 'decrypt');
    const plain = await getSubtle().decrypt(
      { additionalData: aad, iv, name: 'AES-GCM' },
      aesKey,
      rawCiphertext
    );
    return Object.freeze({
      audit: access.audit,
      ok: true as const,
      plaintext: new Uint8Array(plain),
      ...(access.cutoffRequired && access.revokedCutoff !== undefined
        ? { revokedCutoff: access.revokedCutoff }
        : {}),
      role: writer.role,
    });
  } catch {
    return fail('invalid-ciphertext', access.audit);
  }
}
