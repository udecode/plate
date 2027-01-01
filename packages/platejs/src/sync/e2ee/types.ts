import type {
  E2eeMemberRole,
  EpochMembershipOp,
  RatchetConflictResolution,
  RatchetTreeUpdate,
} from './ratchet-geometry';

/** The last number in the log that counts for a device, by device. */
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
  RatchetTreePathEntry,
  RatchetTreeUpdate,
  TreePathCiphertext,
} from './ratchet-geometry';

/** Recorded conflict resolution decision for a device during epoch convergence. */
export interface EpochConflictResolution {
  readonly deviceId: string;
  readonly kind: RatchetConflictResolution['kind'];
  readonly winningEpochId: KeyEpochId;
}

/** Signed v2 E2EE key epoch record containing membership ops and ratchet update. */
export interface KeyEpochRecord {
  readonly conflictResolutions?: readonly EpochConflictResolution[];
  readonly createdAt: number;
  readonly depth: number;
  readonly docId: string;
  readonly epochId: KeyEpochId;
  /** Stands for all that was in the log when somebody made this epoch, for a log that the relay can cut off. */
  readonly logDigest?: string;
  readonly membersHash: string;
  readonly ops: readonly EpochMembershipOp[];
  readonly parentEpochIds: readonly KeyEpochId[];
  readonly revokedCutoff?: VersionVector;
  readonly revokedDeviceIds: readonly string[];
  readonly sig: string;
  readonly signerDeviceId: string;
  readonly spaceId: string;
  readonly tree: RatchetTreeUpdate;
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

/**
 * `inc` has edits. A `snap` closes a snapshot that `snap-chunk` envelopes before it have. A relay passes a `signal` on
 * and does not keep it.
 */
export type EnvelopeKind = 'inc' | 'signal' | 'snap' | 'snap-chunk';

/** What the writer of an envelope had read of the log. A relay that shows two devices two logs gives itself away. */
export interface EnvelopeBase {
  /** Stands for every envelope up to `revision`. */
  readonly digest: string;
  /** The number of the last envelope. */
  readonly revision: number;
}

/** A sealed and signed message. A relay sees who wrote it, for which document, and how large it is. */
export interface EncryptedEnvelope {
  readonly base?: EnvelopeBase;
  readonly ciphertext: string;
  readonly docId: string;
  readonly epochId: KeyEpochId;
  readonly iv: string;
  readonly kind: EnvelopeKind;
  readonly salt: string;
  readonly sig: string;
  readonly spaceId: string;
  /** 3 is AES-256-GCM with a key for each envelope from HKDF, signed with Ed25519. */
  readonly version: 3;
  readonly writerDeviceId: string;
}

/** Why an envelope does not count. */
export type UnreadableEnvelopeReason =
  | 'invalid-ciphertext'
  | 'invalid-signature'
  | 'key-pending'
  | 'key-unavailable'
  | 'stale-epoch'
  | 'unauthorized'
  | 'unsupported-version';

/** One envelope with its number in the log. Numbers start at 1 and have no gaps. */
export interface RelayRecord {
  readonly envelope: EncryptedEnvelope;
  readonly seq: number;
}
/** Page of sealed envelopes returned by a blind relay log read. */
export interface RelayPage {
  /** The number before the first of these. It differs from the one asked for when the relay dropped what was there. */
  readonly after: number;
  /** The newest number in the log. */
  readonly last: number;
  readonly records: readonly RelayRecord[];
}
type Refused<Reason extends string> = Readonly<{
  message: string;
  ok: false;
  reason: Reason;
}>;
/** Result of publishing an encrypted envelope to a blind relay log. */
export type BlindRelayPublishResult =
  | Readonly<{ ok: true; seq: number }>
  | Refused<
      | 'invalid-signature'
      | 'key-pending'
      | 'malformed'
      | 'size'
      | 'stale-epoch'
      | 'unauthorized'
      | 'unsupported-version'
    >;
/** Result of publishing a signed key epoch record to a blind relay log. */
export type BlindRelayEpochResult =
  /** `last` is the newest number in the log. Everything up to it has an older key. */
  | Readonly<{ last: number; ok: true }>
  | Refused<
      | 'epoch-conflict'
      | 'invalid-epoch-chain'
      | 'size'
      /** Somebody else was faster. Read the log and the epochs again. */
      | 'stale-heads'
      | 'unauthorized'
    >;
/** Real-time envelope, ephemeral signal, or key epoch event pushed by a blind relay. */
export type BlindRelayEvent =
  | Readonly<{ record: RelayRecord; type: 'envelope' }>
  | Readonly<{ envelope: EncryptedEnvelope; type: 'signal' }>
  | Readonly<{ record: KeyEpochRecord; type: 'epoch' }>;

/** Space and document identifiers scoping a blind relay connection. */
export interface BlindRelayScope {
  readonly docId: string;
  readonly spaceId: string;
}
/** The sealed log of one document, and the epochs of its key. */
export interface BlindRelayLog {
  /** The log after a number, one page at a time. Without a number it starts with the newest snapshot. */
  readonly envelopes: (after?: number) => Promise<RelayPage>;
  readonly epochs: () => Promise<readonly KeyEpochRecord[]>;
  readonly publish: (
    envelope: EncryptedEnvelope
  ) => Promise<BlindRelayPublishResult>;
  readonly publishEpoch: (
    record: KeyEpochRecord
  ) => Promise<BlindRelayEpochResult>;
}
/** What a device asks for over a connection: the name of a method, and its argument. */
export type RelayCall = {
  [Name in keyof BlindRelayLog]: readonly [
    Name,
    ...Parameters<BlindRelayLog[Name]>,
  ];
}[keyof BlindRelayLog];
/** Connection lifecycle and event callbacks registered with a blind relay transport. */
export interface BlindRelayHandlers {
  readonly close: (code?: number, reason?: string) => void;
  readonly event: (event: BlindRelayEvent) => void;
  readonly open: () => void;
}
/** Opens one connection to the log of a document. */
export type BlindRelayTransport = (
  scope: BlindRelayScope,
  handlers: BlindRelayHandlers
) => BlindRelayLog & Readonly<{ close: () => void }>;
