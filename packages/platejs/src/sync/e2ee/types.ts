import type {
  E2eeMemberRole,
  EpochMembershipOp,
  RatchetConflictResolution,
  RatchetTreeUpdatePayload,
} from './ratchet-geometry';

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

export type {
  RatchetPathCiphertext as TreePathCiphertext,
  RatchetPathEntry as RatchetTreePathEntry,
  RatchetTreeUpdatePayload as RatchetTreeUpdate,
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
