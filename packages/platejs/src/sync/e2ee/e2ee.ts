import {
  type CausalAuthorityResolution,
  resolveCausalAuthorityDag,
} from './authority-dag';
import {
  aesGcmHkdf,
  cmpStr,
  decodeAeadParams,
  encodeInjectiveFields,
  generateKeyPairRaw,
  isAllZero,
  randomBytes,
  sha256HexFields,
  signEd25519,
  toBase64Url,
  toBytes,
  verifyEd25519,
} from './crypto';
import {
  collectAncestorEpochIds,
  compareEpochsByDepth,
  computeMembersHash,
  type E2eeMemberRole,
  type EpochMembershipOp,
  type RatchetConflictResolution,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetTreeUpdatePayload,
  type ReconstructedRatchetTree,
  signRatchetEpoch,
  validateEpochDag,
} from './ratchet-geometry';
import {
  buildRatchetTreeUpdate,
  unwrapRatchetEpochKey,
  verifyAndApplyRatchetTreeUpdate,
} from './ratchet-tree';
import {
  attachE2eeRuntimeOps,
  isSafeObjectKey,
  type LocalE2eeRuntimeOps,
  sameValue,
} from './utf8';

let cachedE2eeOps: LocalE2eeRuntimeOps | undefined;
const getE2eeOps = (): LocalE2eeRuntimeOps =>
  (cachedE2eeOps ??= Object.freeze({
    compareEpochsByDepth,
    decryptEnvelope,
    encryptEnvelope,
    rotateKeyEpoch,
    unwrapEpochKey,
    verifyKeyEpochGraph,
  }));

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

interface EncryptedEnvelopeBase {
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
  readonly writerDeviceId: string;
}

/** Version 1 AES-256-GCM encrypted envelope bound to a key epoch. */
export interface EncryptedEnvelopeV1 extends EncryptedEnvelopeBase {
  readonly version: 1;
}

/** Version 2 encrypted envelope using a shreddable retention-bucket DEK. */
export interface EncryptedEnvelopeV2 extends EncryptedEnvelopeBase {
  readonly dekId: string;
  readonly retentionBucket: string;
  readonly version: 2;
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
  | Readonly<{ audit: EnvelopeAuditMetadata; envelopeId: string; ok: true }>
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

type BlindRelayListOptions = Readonly<{
  cursor?: string;
  limit?: number;
  maxResponseBytes?: number;
}>;

/** Multi-document blind relay storing and serving verified encrypted epochs and envelopes. */
export interface BlindRelay {
  readonly listEnvelopes: (
    spaceId: string,
    docId: string,
    options?: BlindRelayListOptions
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
    options?: BlindRelayListOptions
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
const DOMAIN_ENV_V1 = 'local-sync-envelope-v1';
const DOMAIN_ENV_V2 = 'local-sync-envelope-v2';
const DOMAIN_ENV_SIG = 'local-sync-envelope-sig-v2';
const DOMAIN_ENV_ANCHOR = 'local-sync-envelope-base-anchor-v1';

const EPOCH_NE = ['epochId', 'sig', 'signerDeviceId'] as const;
const EPOCH_S = ['docId', 'spaceId', 'membersHash'] as const;
const EPOCH_SA = ['parentEpochIds', 'revokedDeviceIds'] as const;
const ALG = 'ed25519-x25519' as const;
const ENV_ALG = 'aes-256-gcm+hkdf+ed25519' as const;

const SYNTHETIC_TREE: RatchetTreeUpdatePayload = {
  activeRootIndex: 0,
  capacity: 1,
  path: [],
  senderLeafIndex: 0,
  treeHash: '',
};

type GraphInternals = readonly [
  string,
  string,
  KeyEpochId,
  ReadonlyMap<KeyEpochId, KeyEpochRecord>,
  ReadonlyMap<KeyEpochId, ReconstructedRatchetTree>,
];

// Public-only ratchet tree cache keyed by VerifiedKeyEpochGraph (zero secret material).
const GRAPH_CACHE = new WeakMap<VerifiedKeyEpochGraph, GraphInternals>();

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

const toMember = (m: RatchetEpochMember): E2eeEpochMember => ({
  ...m,
  algorithm: ALG,
});

const toAddOp = (m: E2eeMemberInput): EpochMembershipOp => ({
  kind: 'add',
  member: {
    agreementPublicKey: m.agreementPublicKey,
    deviceId: m.deviceId,
    role: m.role,
    signingPublicKey: m.signingPublicKey,
  },
});

export function isValidRelayBaseVersionAnchor(
  v: unknown
): v is RelayBaseVersionAnchor {
  if (!isObj(v)) return false;
  const { baseFrontiers: bf, dagDigest: dd, revision: rev } = v;
  return (
    (rev === undefined || isNonNegInt(rev)) &&
    (dd === undefined || (typeof dd === 'string' && dd.length > 0)) &&
    (bf === undefined ||
      (Array.isArray(bf) &&
        bf.every((f) => typeof f === 'string' && f.length > 0)))
  );
}

type EnvelopeCore = Readonly<{
  baseAnchor?: RelayBaseVersionAnchor;
  ciphertext: string;
  dekId?: string;
  docId: string;
  epochId: string;
  iv: string;
  kind: string;
  retentionBucket?: string;
  salt: string;
  spaceId: string;
  version: 1 | 2;
  writerDeviceId: string;
}>;

const buildEnvelopeAad = (e: EnvelopeCore): Uint8Array<ArrayBuffer> => {
  const f = [
    e.version === 2 ? DOMAIN_ENV_V2 : DOMAIN_ENV_V1,
    e.spaceId,
    e.docId,
    e.epochId,
    e.kind,
    e.writerDeviceId,
  ];
  if (e.version === 2) f.push(e.retentionBucket ?? '', e.dekId ?? '');
  return encodeInjectiveFields(f);
};

function buildEnvelopeSigData(e: EnvelopeCore): Uint8Array<ArrayBuffer> {
  const f: string[] = [
    DOMAIN_ENV_SIG,
    String(e.version),
    e.spaceId,
    e.docId,
    e.epochId,
    e.kind,
    e.writerDeviceId,
    e.version === 2 ? (e.retentionBucket ?? '') : '',
    e.version === 2 ? (e.dekId ?? '') : '',
    e.salt,
    e.iv,
    e.ciphertext,
  ];
  const a = e.baseAnchor;
  if (a !== undefined) {
    f.push(
      DOMAIN_ENV_ANCHOR,
      a.revision !== undefined ? String(a.revision) : '',
      a.dagDigest ?? '',
      a.baseFrontiers !== undefined
        ? [...a.baseFrontiers].sort().join('\0')
        : ''
    );
  }
  return encodeInjectiveFields(f);
}

/** Generates a new device identity with Ed25519 signing and X25519 agreement keys. */
export async function generateDeviceIdentity(
  options?: string | Readonly<{ deviceId?: string; extractable?: boolean }>
): Promise<DeviceIdentity> {
  const deviceId =
    typeof options === 'string'
      ? options
      : (options?.deviceId ?? `dev-${Math.random().toString(36).slice(2, 10)}`);
  const ext = isObj(options) ? Boolean(options.extractable) : false;
  const [
    [signingKeyPair, signingPublicKey],
    [agreementKeyPair, agreementPublicKey],
  ] = await Promise.all([
    generateKeyPairRaw('Ed25519', ext),
    generateKeyPairRaw('X25519', ext),
  ]);
  return attachE2eeRuntimeOps(
    {
      agreementKeyPair,
      deviceId,
      publicIdentity: {
        agreementPublicKey,
        algorithm: ALG,
        deviceId,
        signingPublicKey,
      },
      signingKeyPair,
    },
    getE2eeOps()
  );
}

function excludedAndRevoked(
  revoked: readonly string[],
  res: CausalAuthorityResolution,
  byId: ReadonlyMap<string, RatchetEpochLike>
): string[] {
  const out = new Set<string>([...revoked, ...res.revokedDeviceIds]);
  for (const id of res.excludedEpochIds) {
    const ep = byId.get(id);
    if (ep) out.add(ep.signerDeviceId);
  }
  return [...out].sort(cmpStr);
}

const computeEpochId = (
  spaceId: string,
  docId: string,
  depth: number,
  signer: string,
  membersHash: string,
  treeHash: string,
  createdAt: number,
  parents: readonly string[]
): Promise<KeyEpochId> =>
  sha256HexFields([
    DOMAIN_EPOCH_ID,
    spaceId,
    docId,
    String(depth),
    signer,
    membersHash,
    treeHash,
    String(createdAt),
    ...parents.slice().sort(cmpStr),
  ]);

const isValidCutoff = (v: unknown): v is VersionVector =>
  isObj(v) &&
  Object.entries(v).every(([k, n]) => isSafeObjectKey(k) && isNonNegInt(n));

function isValidEpochShape(ep: unknown): ep is KeyEpochRecord {
  if (!isObj(ep)) return false;
  return (
    ep.version === 2 &&
    EPOCH_NE.every((k) => typeof ep[k] === 'string' && Boolean(ep[k])) &&
    EPOCH_S.every((k) => typeof ep[k] === 'string') &&
    isNonNegInt(ep.depth) &&
    typeof ep.createdAt === 'number' &&
    Number.isFinite(ep.createdAt) &&
    isObj(ep.tree) &&
    typeof ep.tree.treeHash === 'string' &&
    EPOCH_SA.every(
      (k) =>
        Array.isArray(ep[k]) &&
        (ep[k] as unknown[]).every((id) => typeof id === 'string')
    ) &&
    Array.isArray(ep.ops) &&
    (ep.checkpointEnvelopeId === undefined ||
      typeof ep.checkpointEnvelopeId === 'string') &&
    (ep.revokedCutoff === undefined || isValidCutoff(ep.revokedCutoff)) &&
    (ep.conflictResolutions === undefined ||
      (Array.isArray(ep.conflictResolutions) &&
        ep.conflictResolutions.every(
          (c) =>
            isObj(c) &&
            typeof c.kind === 'string' &&
            typeof c.deviceId === 'string' &&
            typeof c.winningEpochId === 'string'
        )))
  );
}

async function finalizeEpoch(
  admin: DeviceIdentity,
  spaceId: string,
  docId: string,
  depth: number,
  ops: readonly EpochMembershipOp[],
  parents: readonly KeyEpochId[],
  parentTrees: readonly ReconstructedRatchetTree[],
  res: CausalAuthorityResolution,
  revoked: readonly string[],
  revOrExcl: readonly string[],
  createdAt?: number,
  checkpointEnvelopeId?: string,
  revokedCutoff?: VersionVector,
  conflictResolutions?: readonly EpochConflictResolution[]
): Promise<KeyEpochResult> {
  const signer = admin.deviceId;
  const [membersHash, built] = await Promise.all([
    computeMembersHash(res.members),
    buildRatchetTreeUpdate({
      depth,
      docId,
      members: res.members,
      parentEpochIds: parents,
      parentTrees,
      revokedOrExcludedDeviceIds: revOrExcl,
      signerDeviceId: signer,
      spaceId,
    }),
  ]);
  const ts = createdAt ?? Date.now();
  const epochId = await computeEpochId(
    spaceId,
    docId,
    depth,
    signer,
    membersHash,
    built.update.treeHash,
    ts,
    parents
  );
  const base = {
    ...(checkpointEnvelopeId !== undefined ? { checkpointEnvelopeId } : {}),
    ...(conflictResolutions?.length ? { conflictResolutions } : {}),
    createdAt: ts,
    depth,
    docId,
    epochId,
    membersHash,
    ops,
    parentEpochIds: [...parents],
    ...(revokedCutoff ? { revokedCutoff: { ...revokedCutoff } } : {}),
    revokedDeviceIds: [...revoked],
    signerDeviceId: signer,
    spaceId,
    tree: built.update,
  };
  const sig = await signRatchetEpoch(base, admin.signingKeyPair.privateKey);
  return {
    epochKey: built.epochKey,
    epochRecord: attachE2eeRuntimeOps(
      { ...base, sig, version: 2 },
      getE2eeOps()
    ),
    members: res.members.map(toMember),
  };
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
  const { adminIdentity, createdAt, docId, members, spaceId } = options;
  if (!members.length) throw new Error('Genesis requires members');
  const ops = members.map(toAddOp);
  const id = '__g__';
  const res = await resolveCausalAuthorityDag({
    epochsById: new Map([
      [
        id,
        {
          depth: 0,
          docId,
          epochId: id,
          membersHash: '',
          ops,
          parentEpochIds: [],
          revokedDeviceIds: [],
          signerDeviceId: adminIdentity.deviceId,
          spaceId,
          tree: SYNTHETIC_TREE,
        },
      ],
    ]),
    tipEpochIds: [id],
    trustedGenesisEpochId: id,
  });
  return finalizeEpoch(
    adminIdentity,
    spaceId,
    docId,
    0,
    ops,
    [],
    [],
    res,
    [],
    [],
    createdAt
  );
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
  const {
    adminIdentity,
    checkpointEnvelopeId,
    createdAt,
    revokedCutoff,
    trustedGenesisEpochId: tGen,
  } = options;
  const prev = options.previousEpochs?.length
    ? options.previousEpochs
    : options.previousEpoch
      ? [options.previousEpoch]
      : [];
  const sample = prev.at(-1);
  if (!sample) throw new Error('Missing previous epoch');
  if (revokedCutoff !== undefined && !isValidCutoff(revokedCutoff)) {
    throw new TypeError('Invalid revokedCutoff');
  }
  if (tGen !== undefined && (typeof tGen !== 'string' || !tGen)) {
    throw new TypeError('Invalid trustedGenesisEpochId');
  }

  const { docId, spaceId } = sample;
  const verified = await verifyKeyEpochGraph(
    prev,
    tGen !== undefined
      ? { docId, spaceId, trustedGenesisEpochId: tGen }
      : undefined
  );
  if (!verified.ok) throw new Error(verified.message);
  const internals = GRAPH_CACHE.get(verified);
  if (!internals) throw new Error('Missing ratchet trees');
  const genesisId = internals[2];
  const byId = internals[3];
  const trees = internals[4];

  const parents = options.parentEpochIds?.length
    ? [...new Set(options.parentEpochIds)]
    : verified.heads.map((h) => h.epochId);
  const parentTrees: ReconstructedRatchetTree[] = [];
  let maxD = -1;
  for (const pid of parents) {
    const pe = byId.get(pid);
    const pt = trees.get(pid);
    if (!pe || !pt) throw new Error('Unknown parent epoch');
    if (pe.depth > maxD) maxD = pe.depth;
    parentTrees.push(pt);
  }
  const depth = maxD + 1;
  const rev = [...(options.revokeDeviceIds ?? [])];
  const ops: EpochMembershipOp[] = [
    ...(options.addMembers ?? []).map(toAddOp),
    ...Object.entries(options.updateRoles ?? {}).map(([deviceId, role]) => ({
      deviceId,
      kind: 'set-role' as const,
      role,
    })),
    ...Object.entries(options.rotateLeafKeys ?? {}).map(
      ([deviceId, agreementPublicKey]) => ({
        agreementPublicKey,
        deviceId,
        kind: 'rotate-leaf-key' as const,
      })
    ),
    ...rev.map((deviceId) => ({ deviceId, kind: 'revoke' as const })),
  ];

  const cid = '__r__';
  const cand = new Map<string, RatchetEpochLike>(byId);
  cand.set(cid, {
    depth,
    docId,
    epochId: cid,
    membersHash: '',
    ops,
    parentEpochIds: parents,
    revokedDeviceIds: rev,
    signerDeviceId: adminIdentity.deviceId,
    spaceId,
    tree: SYNTHETIC_TREE,
  });

  const res = await resolveCausalAuthorityDag({
    epochsById: cand,
    tipEpochIds: [cid],
    trustedGenesisEpochId: genesisId,
  });
  if (res.excludedEpochIds.has(cid)) throw new Error('Signer unauthorized');

  return finalizeEpoch(
    adminIdentity,
    spaceId,
    docId,
    depth,
    ops,
    parents,
    parentTrees,
    res,
    rev,
    excludedAndRevoked(rev, res, cand),
    createdAt,
    checkpointEnvelopeId,
    revokedCutoff,
    res.conflictResolutions
  );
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
  const bad = (
    message: string,
    failedEpochId?: KeyEpochId
  ): VerifyKeyEpochGraphResult => ({
    ...(failedEpochId !== undefined ? { failedEpochId } : {}),
    message,
    ok: false,
    reason: 'invalid',
  });
  if (!records.length) return bad('Empty epoch graph');

  const byId = new Map<KeyEpochId, KeyEpochRecord>();
  const spaceId = options?.spaceId ?? records[0]?.spaceId;
  const docId = options?.docId ?? records[0]?.docId;

  for (const ep of records) {
    if (!isValidEpochShape(ep)) {
      return bad('Malformed key epoch', (ep as KeyEpochRecord)?.epochId);
    }
    const id = ep.epochId;
    if (ep.docId !== docId || ep.spaceId !== spaceId) {
      return bad('Scope mismatch', id);
    }
    if (byId.has(id)) return bad('Duplicate epochId', id);
    byId.set(id, ep);
  }

  const dag = validateEpochDag(
    byId,
    undefined,
    options?.trustedGenesisEpochId,
    false,
    true
  );
  if (!dag[0]) return bad(dag[1], dag[2]);
  const [, sorted, genesis] = dag;
  if (!genesis) return bad('Empty epoch graph');
  const genId = genesis.epochId;

  const hashCache = new Map<string, string>();
  const trees = new Map<KeyEpochId, ReconstructedRatchetTree>();
  const membersByEp = new Map<KeyEpochId, readonly E2eeEpochMember[]>();

  const runDag = async (
    tips: readonly string[],
    failedId?: KeyEpochId
  ): Promise<CausalAuthorityResolution | VerifyKeyEpochGraphResult> => {
    try {
      return await resolveCausalAuthorityDag({
        epochsById: byId,
        tipEpochIds: tips,
        trustedGenesisEpochId: genId,
      });
    } catch (error) {
      return bad(
        error instanceof Error ? error.message : 'DAG failed',
        failedId
      );
    }
  };

  let lastRes: CausalAuthorityResolution | undefined;
  let lastEpId: KeyEpochId | undefined;
  for (const ep of sorted) {
    const id = ep.epochId;
    const expId = await computeEpochId(
      ep.spaceId,
      ep.docId,
      ep.depth,
      ep.signerDeviceId,
      ep.membersHash,
      ep.tree.treeHash,
      ep.createdAt,
      ep.parentEpochIds
    );
    if (id !== expId) return bad('epochId mismatch', id);
    const epRes = await runDag([id], id);
    if ('ok' in epRes) return epRes;
    if (epRes.excludedEpochIds.has(id)) return bad('Signer unauthorized', id);
    lastRes = epRes;
    lastEpId = id;

    const pTrees: ReconstructedRatchetTree[] = [];
    for (const pid of ep.parentEpochIds) {
      const pt = trees.get(pid);
      if (!pt) return bad('Missing parent tree', id);
      pTrees.push(pt);
    }

    let tr: Awaited<ReturnType<typeof verifyAndApplyRatchetTreeUpdate>>;
    try {
      tr = await verifyAndApplyRatchetTreeUpdate({
        epoch: ep,
        hashCache,
        members: epRes.members,
        parentTrees: pTrees,
        requireSignature: true,
        revokedOrExcludedDeviceIds: excludedAndRevoked(
          ep.revokedDeviceIds,
          epRes,
          byId
        ),
      });
    } catch (error) {
      return bad(error instanceof Error ? error.message : 'Ratchet failed', id);
    }
    if (!tr.ok) return bad(tr.message, id);
    trees.set(id, tr.tree);
    membersByEp.set(id, epRes.members.map(toMember));
  }

  const pSet = new Set<KeyEpochId>();
  for (const ep of sorted) for (const p of ep.parentEpochIds) pSet.add(p);
  const heads = sorted.filter((ep) => !pSet.has(ep.epochId));
  if (!heads.length) return bad('No epoch heads');

  const fullRes =
    heads.length === 1 && heads[0].epochId === lastEpId && lastRes
      ? lastRes
      : await runDag(heads.map((h) => h.epochId));
  if ('ok' in fullRes) return fullRes;

  const excl = fullRes.excludedEpochIds;
  const activeHeads = heads.filter((h) => !excl.has(h.epochId));
  const effHeads = activeHeads.length ? activeHeads : heads;
  const latestEpoch = effHeads.at(-1) ?? sorted.at(-1);
  if (!latestEpoch) return bad('Empty epoch graph');

  const graph: VerifiedKeyEpochGraph = {
    conflictResolutions: fullRes.conflictResolutions,
    convergedMembers: fullRes.members.map(toMember),
    epochs: sorted,
    excludedEpochIds: excl,
    hasConcurrentHeads: effHeads.length > 1,
    heads: effHeads,
    latestEpoch,
    membersByEpochId: membersByEp,
    ok: true,
    safeWriteHead: effHeads.length === 1 ? latestEpoch : null,
  };
  GRAPH_CACHE.set(graph, [genesis.spaceId, genesis.docId, genId, byId, trees]);
  return graph;
}

async function resolveScopeGraph(
  spaceId: string,
  docId: string,
  verifiedGraph?: VerifiedKeyEpochGraph,
  epochs?: readonly KeyEpochRecord[],
  trustedGenesis?: KeyEpochId,
  includeEp?: KeyEpochRecord
): Promise<
  | readonly [true, VerifiedKeyEpochGraph, GraphInternals]
  | readonly [false, 'key-pending' | 'unauthorized']
> {
  const cached = verifiedGraph ? GRAPH_CACHE.get(verifiedGraph) : undefined;
  if (verifiedGraph && cached) {
    return (trustedGenesis !== undefined && cached[2] !== trustedGenesis) ||
      cached[0] !== spaceId ||
      cached[1] !== docId
      ? [false, 'unauthorized']
      : [true, verifiedGraph, cached];
  }
  const base = verifiedGraph?.epochs ?? epochs ?? [];
  const src =
    includeEp && !base.some((e) => e.epochId === includeEp.epochId)
      ? [...base, includeEp]
      : base;
  if (!src.length) return [false, 'key-pending'];
  if (typeof trustedGenesis !== 'string' || !trustedGenesis) {
    return [false, 'unauthorized'];
  }
  const v = await verifyKeyEpochGraph(src, {
    docId,
    spaceId,
    trustedGenesisEpochId: trustedGenesis,
  });
  const intern = v.ok ? GRAPH_CACHE.get(v) : undefined;
  return v.ok && intern ? [true, v, intern] : [false, 'unauthorized'];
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
  ) => ({ ok: false as const, reason });
  const spaceId = options.expectedSpaceId ?? epochRecord.spaceId;
  const docId = options.expectedDocId ?? epochRecord.docId;
  const eid = epochRecord.epochId;
  const devId = identity?.deviceId;
  if (
    typeof devId !== 'string' ||
    !identity.agreementKeyPair?.privateKey ||
    epochRecord.spaceId !== spaceId ||
    epochRecord.docId !== docId
  ) {
    return fail();
  }
  const res = await resolveScopeGraph(
    spaceId,
    docId,
    options.verifiedGraph,
    options.epochs,
    options.trustedGenesisEpochId,
    epochRecord
  );
  if (!res[0]) return fail();
  const graph = res[1];
  const byId = res[2][3];
  const trees = res[2][4];
  if (graph.excludedEpochIds.has(eid)) return fail();
  const ep = byId.get(eid);
  if (!ep || !sameValue(ep, epochRecord)) return fail();

  const mem = graph.membersByEpochId
    .get(eid)
    ?.find((m) => m.deviceId === devId);
  const tree = trees.get(eid);
  if (!mem || !tree) return fail();

  try {
    const epochKey = await unwrapRatchetEpochKey({
      agreementPrivateKey: identity.agreementKeyPair.privateKey,
      deviceId: devId,
      epoch: ep,
      epochsById: byId,
      tree,
      treesByEpochId: trees,
    });
    return { epochKey, ok: true, role: mem.role };
  } catch {
    return fail('invalid-ciphertext');
  }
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
  const { baseAnchor: a, dek, docId, identity, kind, spaceId } = options;
  if (a !== undefined && !isValidRelayBaseVersionAnchor(a)) {
    throw new TypeError('Invalid baseAnchor');
  }
  const iv = randomBytes(12);
  const salt = randomBytes(16);
  if (isAllZero(salt)) salt[0] = 1;

  const baseAnchor: RelayBaseVersionAnchor | undefined = a
    ? {
        ...(a.baseFrontiers !== undefined
          ? { baseFrontiers: [...a.baseFrontiers] }
          : {}),
        ...(a.dagDigest !== undefined ? { dagDigest: a.dagDigest } : {}),
        ...(a.revision !== undefined ? { revision: a.revision } : {}),
      }
    : undefined;

  const meta = {
    algorithm: ENV_ALG,
    ...(baseAnchor ? { baseAnchor } : {}),
    docId,
    epochId: options.epochRecord.epochId,
    iv: toBase64Url(iv),
    kind,
    salt: toBase64Url(salt),
    spaceId,
    writerDeviceId: identity.deviceId,
    ...(dek
      ? {
          dekId: dek.dekId,
          retentionBucket: dek.retentionBucket,
          version: 2 as const,
        }
      : { version: 1 as const }),
  };

  const ct = await aesGcmHkdf(
    'encrypt',
    dek?.dekKey ?? options.epochKey,
    buildEnvelopeAad({ ...meta, ciphertext: '' }),
    salt,
    iv,
    toBytes(options.plaintext)
  );
  const unsigned = { ...meta, ciphertext: toBase64Url(ct) };
  const sig = await signEd25519(
    identity.signingKeyPair.privateKey,
    buildEnvelopeSigData(unsigned)
  );
  return { ...unsigned, sig };
}

export function evaluateEnvelopeRevocationAccess(
  env: EncryptedEnvelope,
  targetEp: KeyEpochRecord,
  graph: VerifiedKeyEpochGraph
): Readonly<{
  audit: EnvelopeAuditMetadata;
  cutoffRequired: boolean;
  missingCutoff: boolean;
  revokedCutoff?: VersionVector;
}> {
  const {
    convergedMembers,
    epochs,
    excludedEpochIds: excl,
    hasConcurrentHeads,
    heads,
    latestEpoch,
    membersByEpochId: memByEp,
  } = graph;
  const tid = targetEp.epochId;
  const byId = new Map(epochs.map((e) => [e.epochId, e]));
  const ancs = collectAncestorEpochIds([tid], byId);
  const wid = env.writerDeviceId;
  const canWrite = (ms?: readonly E2eeEpochMember[]) =>
    (ms ?? []).some((m) => m.deviceId === wid && m.role !== 'read');
  const writerAuthorizedAtHead = canWrite(convergedMembers);

  let cutoffReq = false;
  let missing = false;
  let cutoff: VersionVector | undefined;

  for (const ep of epochs) {
    const eid = ep.epochId;
    if (ancs.has(eid) || excl.has(eid) || canWrite(memByEp.get(eid))) continue;
    const explicit = ep.ops.some(
      (o) =>
        (o.kind === 'revoke' && o.deviceId === wid) ||
        (o.kind === 'set-role' && o.deviceId === wid && o.role === 'read')
    );
    const liveP = ep.parentEpochIds.filter((p) => !excl.has(p));
    if (
      !explicit &&
      (!liveP.length || !liveP.every((p) => canWrite(memByEp.get(p))))
    ) {
      continue;
    }
    cutoffReq = true;
    const rc = ep.revokedCutoff;
    if (!rc || !isValidCutoff(rc) || !Object.hasOwn(rc, wid)) {
      missing = true;
    } else if (!cutoff) {
      cutoff = { ...rc };
    } else {
      const next: Record<string, number> = {};
      for (const [k, v] of Object.entries(cutoff)) {
        if (isSafeObjectKey(k) && Object.hasOwn(rc, k)) {
          next[k] = Math.min(v, rc[k]);
        }
      }
      cutoff = next;
    }
  }

  if (
    (cutoffReq && (!cutoff || !Object.hasOwn(cutoff, wid))) ||
    (!writerAuthorizedAtHead && !cutoffReq)
  ) {
    cutoffReq = true;
    missing = true;
  }

  const headIds = heads.map((h) => h.epochId);
  const isHead = headIds.includes(tid);
  return {
    audit: {
      epochDepth: targetEp.depth,
      epochId: tid,
      epochLag: Math.max(0, latestEpoch.depth - targetEp.depth),
      headEpochIds: headIds,
      status: cutoffReq
        ? 'revoked-cutoff'
        : isHead
          ? hasConcurrentHeads
            ? 'concurrent-branch'
            : 'current'
          : 'lagging',
      writerAuthorizedAtHead,
      writerDeviceId: wid,
    },
    cutoffRequired: cutoffReq,
    missingCutoff: missing,
    ...(cutoff ? { revokedCutoff: cutoff } : {}),
  };
}

export async function verifyEnvelopeAuthAndAccess<
  TMalformed extends 'invalid-ciphertext' | 'invalid-signature',
>(
  env: EncryptedEnvelope,
  graph: VerifiedKeyEpochGraph,
  malformedReason: TMalformed
): Promise<
  | readonly [
      true,
      ReturnType<typeof evaluateEnvelopeRevocationAccess>,
      KeyEpochRecord,
      'admin' | 'edit',
      Uint8Array<ArrayBuffer>,
      Uint8Array<ArrayBuffer>,
      Uint8Array<ArrayBuffer>,
    ]
  | readonly [
      false,
      (
        | TMalformed
        | 'invalid-signature'
        | 'key-pending'
        | 'unauthorized'
        | 'unsupported-version'
      ),
      string,
      readonly KeyEpochId[],
    ]
> {
  const heads = graph.heads.map((h) => h.epochId);
  if (env.version !== 1 && env.version !== 2) {
    return [false, 'unsupported-version', 'Unsupported version', heads];
  }
  const ep = graph.epochs.find((e) => e.epochId === env.epochId);
  if (!ep) return [false, 'key-pending', 'Unknown key epoch', heads];
  const eid = ep.epochId;
  if (graph.excludedEpochIds.has(eid)) {
    return [false, 'unauthorized', 'Excluded epoch', heads];
  }
  const writer = graph.membersByEpochId
    .get(eid)
    ?.find((m) => m.deviceId === env.writerDeviceId);
  if (!writer || writer.role === 'read') {
    return [false, 'unauthorized', 'Writer unauthorized', heads];
  }
  let iv: Uint8Array<ArrayBuffer>;
  let salt: Uint8Array<ArrayBuffer>;
  let ct: Uint8Array<ArrayBuffer>;
  try {
    [iv, salt, ct] = decodeAeadParams(env.iv, env.salt, env.ciphertext);
  } catch {
    return [false, malformedReason, 'Invalid envelope encoding', heads];
  }
  if (
    !(await verifyEd25519(
      writer.signingPublicKey,
      env.sig,
      buildEnvelopeSigData(env)
    ))
  ) {
    return [
      false,
      'invalid-signature',
      'Envelope signature verification failed',
      heads,
    ];
  }
  return [
    true,
    evaluateEnvelopeRevocationAccess(env, ep, graph),
    ep,
    writer.role,
    iv,
    salt,
    ct,
  ];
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
  const {
    allowRevokedWithCutoff,
    envelope: env,
    epochs,
    expectedDocId: docId,
    expectedSpaceId: spaceId,
    identity,
    resolveDek,
    trustedGenesisEpochId: tGen,
    verifiedGraph: vg,
  } = options;
  const fail = (
    reason: UnreadableEnvelopeReason,
    audit?: EnvelopeAuditMetadata
  ) => ({ ...(audit ? { audit } : {}), ok: false as const, reason });
  if (env.docId !== docId || env.spaceId !== spaceId) {
    return fail('unauthorized');
  }
  if (env.version !== 1 && env.version !== 2) {
    return fail('unsupported-version');
  }

  const sg = await resolveScopeGraph(spaceId, docId, vg, epochs, tGen);
  if (!sg[0]) return fail(sg[1]);
  const graph = sg[1];

  const auth = await verifyEnvelopeAuthAndAccess(
    env,
    graph,
    'invalid-ciphertext'
  );
  if (!auth[0]) return fail(auth[1]);
  const [, access, ep, role, iv, salt, ct] = auth;
  const { audit, cutoffRequired, missingCutoff, revokedCutoff } = access;

  if (
    cutoffRequired &&
    (!allowRevokedWithCutoff ||
      missingCutoff ||
      !revokedCutoff ||
      !Object.hasOwn(revokedCutoff, env.writerDeviceId) ||
      revokedCutoff[env.writerDeviceId] <= 0)
  ) {
    return fail('stale-epoch', audit);
  }

  const unwrapped = await unwrapEpochKey(ep, identity, {
    expectedDocId: docId,
    expectedSpaceId: spaceId,
    ...(tGen !== undefined ? { trustedGenesisEpochId: tGen } : {}),
    verifiedGraph: graph,
  });
  if (!unwrapped.ok) return fail(unwrapped.reason, audit);

  let baseKey = unwrapped.epochKey;
  if (env.version === 2) {
    if (!resolveDek) return fail('unauthorized', audit);
    const dek = await resolveDek(env.epochId, env.retentionBucket, env.dekId);
    if (!dek) return fail('crypto-shredded', audit);
    baseKey = dek;
  }

  try {
    const plaintext = await aesGcmHkdf(
      'decrypt',
      baseKey,
      buildEnvelopeAad(env),
      salt,
      iv,
      ct
    );
    return {
      audit,
      ok: true,
      plaintext,
      ...(cutoffRequired && revokedCutoff ? { revokedCutoff } : {}),
      role,
    };
  } catch {
    return fail('invalid-ciphertext', audit);
  }
}
