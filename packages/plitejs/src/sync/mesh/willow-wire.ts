import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import type { CapabilityRevocation, CapabilityScope } from '../wire/capability';
import {
  type DidKey,
  encodeInjectiveFields,
  type SigningInput,
} from '../wire/did-key';
import type { SpoliationConflict } from '../wire/ediscovery';
import { sha256Sync } from '../wire/sha256';
import type { StorageAdapter, StorageKey } from '../wire/storage-adapter';
import { type FramedMeshChannel, MeshWireMsgType } from './transport';

/** Current Willow-over-Negentropy mesh wire protocol version. */
export const MESH_PROTOCOL_VERSION = 1;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const STAGING_NAMESPACE = 'pmesh-stage-v1';

/** Classification of a mesh-reconcilable entry; control kinds reconcile strictly before data kinds. */
export type MeshEntryKind =
  | 'blob'
  | 'capability'
  | 'dek-slot'
  | 'envelope'
  | 'erasure'
  | 'key-epoch'
  | 'legal-hold'
  | 'oplog-entry'
  | 'revocation';

/** Willow-shaped metadata-before-payload descriptor reconciled before streaming payload bytes. */
export type LengthyAuthorisedEntry = Readonly<{
  /** Consecutive verified payload bytes from offset 0 held by the advertiser (`0 <= available <= payloadLength`). */
  available: number;
  capabilityCid?: string;
  dekId?: string;
  docId: string;
  entryId: string;
  epochId?: string;
  kind: MeshEntryKind;
  /** 64-char lowercase hex SHA-256 of the complete canonical payload bytes. */
  payloadDigest: string;
  payloadLength: number;
  retentionBucket?: string;
  sensitivity?: SensitivityLabel;
  signer?: DidKey;
  /** Deterministic content-derived integer timestamp (ms or lamport) used for Negentropy V1 ordering. */
  timestamp: number;
}>;

/** Verified remote peer context established by the mutual challenge-bound handshake. */
export type MeshRemotePeerContext = Readonly<{
  authenticated: boolean;
  capabilityCid?: string;
  clearance?: SensitivityLabel;
  didKey?: DidKey;
  peerId: string;
  scope?: CapabilityScope;
}>;

/** Policy decision returned by `MeshSource.authorizeEntry` BEFORE payload bytes move. */
export type MeshEntryGateDecision =
  | Readonly<{ allow: true }>
  | Readonly<{
      allow: false;
      reason:
        | 'clearance-exceeded'
        | 'erased'
        | 'legal-hold-conflict'
        | 'revoked'
        | 'size-limit'
        | 'unauthorized';
    }>;

/** Outcome returned by `MeshSource.commitEntry` after SHA-256 verification. */
export type MeshCommitOutcome =
  | Readonly<{ status: 'already-present' }>
  | Readonly<{ status: 'committed' }>
  | Readonly<{ reason: string; status: 'rejected' }>
  | Readonly<{
      conflict: SpoliationConflict;
      status: 'spoliation-conflict';
    }>;

/**
 * Storage-neutral source bound to `syncMeshPeer` (implemented for `LocalOplog`,
 * `BlobStore`, and multi-region `SyncServer` federation).
 */
export type MeshSource = Readonly<{
  /** Gate checked BEFORE advertising, requesting, or serving payload bytes. */
  authorizeEntry: (
    entry: LengthyAuthorisedEntry,
    direction: 'inbound' | 'outbound',
    remotePeer: MeshRemotePeerContext
  ) => MeshEntryGateDecision | Promise<MeshEntryGateDecision>;
  /** Apply one complete, SHA-256-verified control or data payload. */
  commitEntry: (
    entry: LengthyAuthorisedEntry,
    payload: Uint8Array
  ) => Promise<MeshCommitOutcome>;
  readonly docId: string;
  /**
   * Lists complete, verified entries (`available === payloadLength`) for `phase`.
   * Outbound data entries MUST already satisfy `authorizeEntry(entry, 'outbound', remotePeer)`
   * so unauthorized or high-sensitivity entries never enter RBSR.
   */
  listEntries: (
    phase: 'control' | 'data',
    remotePeer: MeshRemotePeerContext
  ) =>
    | Promise<readonly LengthyAuthorisedEntry[]>
    | readonly LengthyAuthorisedEntry[];
  readonly peerId: string;
  /** Optional policy generation string scoping resumable partial staging (bumped on erasure/revocation). */
  policyGeneration?: () => Promise<string> | string;
  /** Read a byte slice `[offset, offset + length)` of an authorized entry's payload. */
  readPayloadSlice: (
    entry: LengthyAuthorisedEntry,
    offset: number,
    length: number
  ) => Promise<Uint8Array | null> | Uint8Array | null;
}>;

/** Options for `syncMeshPeer`. */
export type MeshSyncOptions = Readonly<{
  /**
   * Explicitly permits unauthenticated peering when `trustRoots` is omitted.
   * Fail-closed by default: omitting both `trustRoots` and `allowUnauthenticated: true` throws `auth-failed`.
   */
  allowUnauthenticated?: boolean;
  /** Optional `#30` `pcapi1.*` proof-of-possession capability invocation presented to remote peer. */
  capabilityInvocation?: string;
  /** Maximum total control bytes accepted in Phase 1 (default `4 MiB`). */
  maxControlBytes?: number;
  /** Maximum entries reconciled per phase (default `100_000`). */
  maxEntries?: number;
  /** Maximum byte size of any single entry payload (default `16 MiB`). */
  maxEntryBytes?: number;
  /** Maximum aggregate payload bytes received across the session (default `64 MiB`). */
  maxPayloadBytes?: number;
  /** Maximum Negentropy V1 rounds per phase (defaults to adaptive `max(64, ceil(log2(n+2)) * 12)`). */
  maxRbsrRounds?: number;
  /** Optional resource name verified against `#30` `CapabilityScope.resource` (defaults to `source.docId`). */
  resource?: string;
  /** Optional revocation getter checked during mutual handshake authentication. */
  revocations?: () =>
    | Iterable<CapabilityRevocation>
    | Promise<Iterable<CapabilityRevocation>>;
  /** Role in Negentropy V1 reconciliation (`'initiator'` sends first RBSR query). */
  role: 'initiator' | 'responder';
  sensitivityLattice?: SensitivityLattice;
  signal?: AbortSignal;
  /** Optional Ed25519 signer matching `capabilityInvocation` audience to sign the peer's handshake challenge nonce. */
  signer?: SigningInput;
  /** Optional durable `StorageAdapter` for peer-bound resumable payload staging. */
  staging?: StorageAdapter;
  /** Inactivity timeout per message in milliseconds (default `30_000`). */
  timeoutMs?: number;
  /** When provided, requires remote peer to present a valid challenge-bound `#30` `CapabilityInvocation`. */
  trustRoots?: readonly DidKey[];
}>;

/** Summary metrics and compliance conflicts recorded during one `syncMeshPeer` run. */
export type MeshSyncStats = Readonly<{
  bytesReceived: number;
  bytesSent: number;
  controlCommitted: number;
  dataCommitted: number;
  erasedSkipped: number;
  framesReceived: number;
  framesSent: number;
  negotiatedFrameSizeLimit: number;
  partialResumedBytes: number;
  rbsrRounds: number;
  revokedSkipped: number;
  spoliationConflicts: readonly SpoliationConflict[];
  unauthorizedSkipped: number;
}>;

/** Machine-readable failure codes surfaced by `MeshSyncError`. */
export type MeshSyncErrorCode =
  | 'auth-failed'
  | 'doc-mismatch'
  | 'federation-snapshot-gap'
  | 'limit-exceeded'
  | 'payload-digest-mismatch'
  | 'protocol-error'
  | 'remote-error';

/** Typed error thrown when mesh authentication, framing, integrity, or federation invariants fail. */
export class MeshSyncError extends Error {
  readonly code: MeshSyncErrorCode;

  constructor(code: MeshSyncErrorCode, message: string) {
    super(message);
    this.name = 'MeshSyncError';
    this.code = code;
  }
}

const CONTROL_KIND_ORDER: Readonly<Record<MeshEntryKind, number>> = {
  blob: 99,
  capability: 2,
  'dek-slot': 5,
  envelope: 98,
  erasure: 6,
  'key-epoch': 4,
  'legal-hold': 1,
  'oplog-entry': 97,
  revocation: 3,
};

export const isControlKind = (kind: MeshEntryKind): boolean =>
  CONTROL_KIND_ORDER[kind] < 90;

export const bytesToHex = (bytes: Uint8Array): string => {
  let out = '';

  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }

  return out;
};

export const randomChallengeNonce = (): string => {
  const bytes = new Uint8Array(16);

  if (
    typeof crypto === 'undefined' ||
    typeof crypto.getRandomValues !== 'function'
  ) {
    throw new MeshSyncError(
      'protocol-error',
      'crypto.getRandomValues is required for mesh challenge nonces.'
    );
  }
  crypto.getRandomValues(bytes);

  return bytesToHex(bytes);
};

export const encodeJson = (value: unknown): Uint8Array =>
  textEncoder.encode(JSON.stringify(value));

export const decodeJson = <T>(bytes: Uint8Array): T =>
  JSON.parse(textDecoder.decode(bytes)) as T;

/**
 * Computes the deterministic 32-byte Negentropy V1 RBSR ID for one complete entry.
 * Intentionally excludes partial `available` so unverified partial prefixes never enter RBSR.
 */
export const computeMeshRbsrId = (entry: LengthyAuthorisedEntry): Uint8Array =>
  sha256Sync(
    encodeInjectiveFields([
      'pmesh-rbsr-v1',
      entry.kind,
      entry.docId,
      entry.entryId,
      entry.payloadDigest,
    ])
  );

export const entryMapKey = (
  entry: Pick<LengthyAuthorisedEntry, 'entryId' | 'kind' | 'payloadDigest'>
): string => `${entry.kind}\u0000${entry.entryId}\u0000${entry.payloadDigest}`;

const stagingKeyOf = (
  docId: string,
  remotePeerId: string,
  policyGen: string,
  entry: Pick<LengthyAuthorisedEntry, 'entryId' | 'kind' | 'payloadDigest'>
): StorageKey => [
  STAGING_NAMESPACE,
  docId,
  remotePeerId,
  policyGen,
  entry.kind,
  entry.entryId,
  entry.payloadDigest,
];

export const readStagedPrefix = async (
  staging: StorageAdapter | undefined,
  docId: string,
  remotePeerId: string,
  policyGen: string,
  entry: LengthyAuthorisedEntry
): Promise<Uint8Array> => {
  if (!staging) return new Uint8Array(0);
  const loaded = await staging.load(
    stagingKeyOf(docId, remotePeerId, policyGen, entry)
  );

  if (!loaded || loaded.byteLength >= entry.payloadLength) {
    return new Uint8Array(0);
  }

  return loaded;
};

export const writeStagedPrefix = async (
  staging: StorageAdapter | undefined,
  docId: string,
  remotePeerId: string,
  policyGen: string,
  entry: LengthyAuthorisedEntry,
  bytes: Uint8Array
): Promise<void> => {
  if (!staging) return;
  await staging.save(
    stagingKeyOf(docId, remotePeerId, policyGen, entry),
    bytes
  );
};

export const purgeStagedEntry = async (
  staging: StorageAdapter | undefined,
  docId: string,
  remotePeerId: string,
  policyGen: string,
  entry: LengthyAuthorisedEntry
): Promise<void> => {
  if (!staging) return;
  await staging.remove(stagingKeyOf(docId, remotePeerId, policyGen, entry));
};

export const purgeAllStagedForDoc = async (
  staging: StorageAdapter | undefined,
  docId: string
): Promise<void> => {
  if (!staging) return;
  await staging.removeRange([STAGING_NAMESPACE, docId]);
};

export type HelloPayload = Readonly<{
  challengeNonce: string;
  docId: string;
  frameSizeLimit: number;
  peerId: string;
  requireAuth: boolean;
  version: number;
}>;

export type AuthPayload = Readonly<{
  capabilityInvocation?: string;
  challengeProof?: string;
  signerDid?: DidKey;
}>;

export type PayloadRequestPayload = Readonly<{
  entryId: string;
  kind: MeshEntryKind;
  offset: number;
  payloadDigest: string;
}>;

export type PayloadChunkHeader = Readonly<{
  done: boolean;
  entryId: string;
  kind: MeshEntryKind;
  offset: number;
  payloadDigest: string;
}>;

export const encodeChunkMessage = (
  header: PayloadChunkHeader,
  data: Uint8Array
): Uint8Array => {
  const headBytes = encodeJson(header);
  const out = new Uint8Array(4 + headBytes.byteLength + data.byteLength);
  const view = new DataView(out.buffer);

  view.setUint32(0, headBytes.byteLength, false);
  out.set(headBytes, 4);
  out.set(data, 4 + headBytes.byteLength);

  return out;
};

export const decodeChunkMessage = (
  bytes: Uint8Array
): Readonly<{ data: Uint8Array; header: PayloadChunkHeader }> => {
  if (bytes.byteLength < 4) {
    throw new MeshSyncError('protocol-error', 'Truncated payload chunk frame.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headLen = view.getUint32(0, false);

  if (4 + headLen > bytes.byteLength) {
    throw new MeshSyncError(
      'protocol-error',
      'Invalid payload chunk header length.'
    );
  }
  const header = decodeJson<PayloadChunkHeader>(bytes.subarray(4, 4 + headLen));
  const data = bytes.subarray(4 + headLen);

  return { data, header };
};

export const isValidEntryMeta = (
  raw: unknown
): raw is LengthyAuthorisedEntry => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const e = raw as Record<string, unknown>;

  return (
    typeof e.kind === 'string' &&
    typeof e.docId === 'string' &&
    typeof e.entryId === 'string' &&
    typeof e.payloadDigest === 'string' &&
    /^[0-9a-f]{64}$/.test(e.payloadDigest) &&
    typeof e.payloadLength === 'number' &&
    Number.isSafeInteger(e.payloadLength) &&
    e.payloadLength >= 0 &&
    typeof e.available === 'number' &&
    Number.isSafeInteger(e.available) &&
    e.available >= 0 &&
    e.available <= e.payloadLength &&
    typeof e.timestamp === 'number' &&
    Number.isSafeInteger(e.timestamp) &&
    e.timestamp >= 0
  );
};

export const controlSortOrder = (
  a: Readonly<{ entry: LengthyAuthorisedEntry; payload: Uint8Array }>,
  b: Readonly<{ entry: LengthyAuthorisedEntry; payload: Uint8Array }>
): number => {
  const rankDiff =
    CONTROL_KIND_ORDER[a.entry.kind] - CONTROL_KIND_ORDER[b.entry.kind];

  if (rankDiff !== 0) return rankDiff;
  if (a.entry.kind === 'legal-hold' && b.entry.kind === 'legal-hold') {
    try {
      const pa = decodeJson<{
        holdId?: string;
        kind?: string;
        sequence?: number;
      }>(a.payload);
      const pb = decodeJson<{
        holdId?: string;
        kind?: string;
        sequence?: number;
      }>(b.payload);
      const holdCmp = (pa.holdId ?? '').localeCompare(pb.holdId ?? '');

      if (holdCmp !== 0) return holdCmp;
      const seqDiff = (pa.sequence ?? 0) - (pb.sequence ?? 0);

      if (seqDiff !== 0) return seqDiff;
      const kindRank = (k?: string) =>
        k === 'legal-hold' ? 0 : k === 'legal-hold-extension' ? 1 : 2;

      return kindRank(pa.kind) - kindRank(pb.kind);
    } catch {
      // Fallback to timestamp/entryId ordering below.
    }
  }
  if (a.entry.timestamp !== b.entry.timestamp) {
    return a.entry.timestamp - b.entry.timestamp;
  }

  return a.entry.entryId.localeCompare(b.entry.entryId);
};

export const expectMsg = async (
  channel: FramedMeshChannel,
  expectedType: number,
  timeoutMs: number
): Promise<Uint8Array> => {
  const msg = await channel.receive(timeoutMs);

  if (msg.type === MeshWireMsgType.Error) {
    let reason = 'remote-error';

    try {
      const parsed = decodeJson<{ message?: string }>(msg.payload);

      if (typeof parsed.message === 'string') reason = parsed.message;
    } catch {
      // ignore
    }
    throw new MeshSyncError('remote-error', reason);
  }
  if (msg.type !== expectedType) {
    throw new MeshSyncError(
      'protocol-error',
      `Unexpected mesh frame type ${msg.type}; expected ${expectedType}.`
    );
  }

  return msg.payload;
};
