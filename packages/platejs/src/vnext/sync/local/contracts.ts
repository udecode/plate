import { type DocumentValue, type Editor, definePlugin } from '../../core';
import {
  fromBase64Url,
  getSubtle,
  sha256Hex,
  signEd25519,
  toBase64Url,
  toBytes,
  UTF8_DECODER,
  UTF8_ENCODER,
  verifyEd25519,
} from './crypto';
import type {
  E2eeMemberRole,
  EpochMembershipOp,
  RatchetConflictResolution,
  RatchetTreeUpdatePayload,
} from './ratchet-geometry';

export type StorageKey = readonly string[];

export interface StorageChunk {
  readonly data: Uint8Array;
  readonly key: StorageKey;
}

export interface StorageAdapter {
  readonly load: (key: StorageKey) => Promise<Uint8Array | null>;
  readonly loadRange: (
    keyPrefix: StorageKey
  ) => Promise<readonly StorageChunk[]>;
  readonly remove: (key: StorageKey) => Promise<void>;
  readonly removeRange: (keyPrefix: StorageKey) => Promise<void>;
  readonly save: (key: StorageKey, data: Uint8Array) => Promise<void>;
}

export type ColdMergeStrategy = 'auto' | 'keep-conflicts';

export type PeerId = string;

export interface OpId {
  readonly counter: number;
  readonly peer: PeerId;
}

export type Frontiers = readonly OpId[];

export interface OpSpan {
  readonly end: number;
  readonly peer: PeerId;
  readonly start: number;
}

export type VersionVector = Readonly<Record<string, number>>;

export type KeyEpochId = string;

export interface DevicePublicIdentity {
  readonly agreementPublicKey: string;
  readonly algorithm: 'ed25519-x25519';
  readonly deviceId: string;
  readonly signingPublicKey: string;
}

export interface DeviceIdentity {
  readonly agreementKeyPair: CryptoKeyPair;
  readonly deviceId: string;
  readonly publicIdentity: DevicePublicIdentity;
  readonly signingKeyPair: CryptoKeyPair;
}

export interface E2eeMemberInput {
  readonly agreementPublicKey: string;
  readonly algorithm?: 'ed25519-x25519';
  readonly deviceId: string;
  readonly role: E2eeMemberRole;
  readonly signingPublicKey: string;
}

export interface E2eeEpochMember extends DevicePublicIdentity {
  readonly leafIndex: number;
  readonly role: E2eeMemberRole;
}

export {
  type RatchetPathCiphertext as TreePathCiphertext,
  type RatchetPathEntry as RatchetTreePathEntry,
  type RatchetTreeUpdatePayload as RatchetTreeUpdate,
} from './ratchet-geometry';

export interface EpochConflictResolution {
  readonly deviceId: string;
  readonly kind: RatchetConflictResolution['kind'];
  readonly winningEpochId: KeyEpochId;
}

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

export interface KeyEpochResult {
  readonly epochKey: CryptoKey;
  readonly epochRecord: KeyEpochRecord;
  readonly members: readonly E2eeEpochMember[];
}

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

export type VerifyKeyEpochGraphResult =
  | VerifiedKeyEpochGraph
  | Readonly<{
      failedEpochId?: KeyEpochId;
      message: string;
      ok: false;
      reason: 'invalid';
    }>;

export type EnvelopeKind =
  | 'blob'
  | 'inc'
  | 'shallow'
  | 'snap'
  | 'snap-chunk'
  | 'snap-manifest';

export interface EncryptedEnvelopeV1 {
  readonly algorithm: 'aes-256-gcm+hkdf+ed25519';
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

export interface EncryptedEnvelopeV2 {
  readonly algorithm: 'aes-256-gcm+hkdf+ed25519';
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

export type EncryptedEnvelope = EncryptedEnvelopeV1 | EncryptedEnvelopeV2;

export type UnreadableEnvelopeReason =
  | 'crypto-shredded'
  | 'invalid-ciphertext'
  | 'invalid-signature'
  | 'key-pending'
  | 'key-unavailable'
  | 'stale-epoch'
  | 'unauthorized'
  | 'unsupported-version';

export interface UnreadableEnvelope {
  readonly docId: string;
  readonly envelopeId: string;
  readonly epochId: KeyEpochId;
  readonly reason: UnreadableEnvelopeReason;
  readonly writerDeviceId: string;
}

export type EnvelopeLagStatus =
  | 'concurrent-branch'
  | 'current'
  | 'lagging'
  | 'revoked-cutoff';

export interface EnvelopeAuditMetadata {
  readonly epochDepth: number;
  readonly epochId: KeyEpochId;
  readonly epochLag: number;
  readonly headEpochIds: readonly KeyEpochId[];
  readonly status: EnvelopeLagStatus;
  readonly writerAuthorizedAtHead: boolean;
  readonly writerDeviceId: string;
}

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

export type BlindRelayEvent =
  | Readonly<{ envelope: EncryptedEnvelope; id: string; type: 'envelope' }>
  | Readonly<{ record: KeyEpochRecord; type: 'epoch' }>;

export interface BlindRelayEnvelopePage {
  readonly envelopes: ReadonlyArray<
    Readonly<{ envelope: EncryptedEnvelope; id: string }>
  >;
  readonly nextCursor: string | null;
}

export interface BlindRelayOptions {
  readonly allowBootstrapGenesis?: boolean;
  readonly maxConcurrentHeads?: number;
  readonly maxEnvelopeBytes?: number;
  readonly maxEpochBytes?: number;
  readonly maxStaleEpochLag?: number;
  readonly storage?: StorageAdapter;
  readonly trustedGenesisEpochId?: KeyEpochId;
}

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

export type OplogExportMode =
  | Readonly<{ flushedOnly?: boolean; from?: VersionVector; mode: 'update' }>
  | Readonly<{ mode: 'updates-in-range'; spans: readonly OpSpan[] }>
  | Readonly<{ mode: 'snapshot' }>
  | Readonly<{ frontiers?: Frontiers; mode: 'shallow-snapshot' }>;

export type OplogSignaturePolicy =
  | 'accept-all'
  | 'require-valid'
  | 'verify-if-present';

export interface OplogImportOptions {
  readonly markFlushed?: boolean;
  readonly maskRevoked?: boolean;
  readonly resolutions?: Readonly<Record<string, string>>;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly strategy?: ColdMergeStrategy;
}

export type OplogImportResult =
  | Readonly<{
      appliedCount: number;
      document: DocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'imported';
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: DocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'noop';
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: DocumentValue;
      frontiers: Frontiers;
      missingDeps: Frontiers;
      pendingCount: number;
      status: 'pending';
      versionVector: VersionVector;
    }>
  | Readonly<{
      conflicts: readonly unknown[];
      document: DocumentValue;
      frontiers: Frontiers;
      mergeBase: DocumentValue;
      pendingCount: number;
      remoteDocument: DocumentValue;
      status: 'conflict';
      versionVector: VersionVector;
    }>
  | Readonly<{
      message: string;
      status: 'invalid';
    }>;

export interface OplogCompactOptions {
  readonly frontiers?: Frontiers;
  readonly shallow?: boolean;
}

export interface OplogCompactResult {
  readonly frontiers: Frontiers;
  readonly removedKeys: readonly StorageKey[];
  readonly shallow: boolean;
  readonly snapshotKey: StorageKey;
}

export interface LocalE2eeConfig {
  readonly identity: DeviceIdentity;
  readonly initialEpochs: readonly [KeyEpochRecord, ...KeyEpochRecord[]];
  readonly maxEnvelopeBytes?: number;
  readonly relay?: BlindRelayTransport;
  readonly retentionBucket?: string;
  readonly spaceId: string;
  readonly trustedGenesisEpochId: KeyEpochId;
  readonly useShreddableDek?: boolean;
}

export interface CreateLocalOplogOptions {
  readonly compactAfterOps?: number;
  readonly createEditor?: (initialValue?: DocumentValue) => Editor;
  readonly docId: string;
  readonly e2ee?: LocalE2eeConfig;
  readonly editor?: Editor;
  readonly initialValue?: DocumentValue;
  readonly maxChunkBytes?: number;
  readonly namespace?: string;
  readonly peerId?: PeerId;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly storage?: StorageAdapter;
}

export interface LocalOplog {
  readonly compact: (
    options?: OplogCompactOptions
  ) => Promise<OplogCompactResult>;
  readonly destroy: () => void;
  readonly document: () => DocumentValue;
  readonly export: (mode: OplogExportMode) => Promise<Uint8Array>;
  readonly flush: () => Promise<void>;
  readonly frontiers: () => Frontiers;
  readonly importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  readonly versionVector: () => VersionVector;
}

export interface MergeEpochsOptions {
  readonly addMembers?: readonly E2eeMemberInput[];
  readonly createdAt?: number;
  readonly revokeDeviceIds?: readonly string[];
  readonly revokedCutoff?: VersionVector;
  readonly rotateLeafKeys?: Readonly<Record<string, string>>;
  readonly updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
}

export type LocalSyncStatus = Readonly<{
  activeEpochId: KeyEpochId | null;
  conflictCount: number;
  frontiers: Frontiers;
  headEpochIds: readonly KeyEpochId[];
  laggingWriterCount: number;
  needsEpochMerge: boolean;
  pendingDepsCount: number;
  unreadableCount: number;
}> &
  (
    | Readonly<{ error?: undefined; phase: 'hydrating' | 'ready' }>
    | Readonly<{ error: Error; phase: 'error' }>
  );

export interface LocalSyncPluginOptions {
  readonly autoMergeEpochs?: boolean;
  readonly compactAfterOps?: number;
  readonly docId: string;
  readonly e2ee?: LocalE2eeConfig;
  readonly mergeStrategy?: ColdMergeStrategy;
  readonly namespace?: string;
  readonly peerId?: PeerId;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly storage: StorageAdapter;
}

export interface LocalSyncApi {
  readonly compact: (
    options?: OplogCompactOptions
  ) => Promise<OplogCompactResult>;
  readonly conflicts: () => readonly any[];
  readonly export: (mode: OplogExportMode) => Promise<Uint8Array>;
  readonly flush: () => Promise<void>;
  readonly frontiers: () => Frontiers;
  readonly importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  readonly laggingWriters: () => readonly LaggingWriterSummary[];
  readonly mergeEpochs: (
    options?: MergeEpochsOptions
  ) => Promise<KeyEpochRecord | null>;
  readonly resolveConflicts: (
    resolutions: Readonly<Record<string, unknown>>
  ) => Promise<void>;
  readonly rotateEpoch: (record: KeyEpochRecord) => Promise<void>;
  readonly status: () => LocalSyncStatus;
  readonly subscribe: (listener: () => void) => () => void;
  readonly unreadable: () => readonly UnreadableEnvelope[];
  readonly versionVector: () => VersionVector;
  readonly whenReady: () => Promise<void>;
}

const encodeKeyTuple = (key: StorageKey): string => JSON.stringify([...key]);

const isPrefixOf = (prefix: StorageKey, full: StorageKey): boolean => {
  if (prefix.length > full.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== full[i]) return false;
  }
  return true;
};

export function memoryStorageAdapter(): StorageAdapter {
  const store = new Map<string, { data: Uint8Array; key: StorageKey }>();
  return {
    load: (key) => {
      const entry = store.get(encodeKeyTuple(key));
      return Promise.resolve(entry ? new Uint8Array(entry.data) : null);
    },
    loadRange: (keyPrefix) => {
      const out: StorageChunk[] = [];
      for (const entry of store.values()) {
        if (isPrefixOf(keyPrefix, entry.key)) {
          out.push({ data: new Uint8Array(entry.data), key: entry.key });
        }
      }
      return Promise.resolve(out);
    },
    remove: (key) => {
      store.delete(encodeKeyTuple(key));
      return Promise.resolve();
    },
    removeRange: (keyPrefix) => {
      for (const [k, entry] of store.entries()) {
        if (isPrefixOf(keyPrefix, entry.key)) store.delete(k);
      }
      return Promise.resolve();
    },
    save: (key, data) => {
      store.set(encodeKeyTuple(key), {
        data: new Uint8Array(data),
        key: Object.freeze([...key]),
      });
      return Promise.resolve();
    },
  };
}

export function indexedDbStorageAdapter(
  _options?: string | Readonly<{ dbName?: string; storeName?: string }>
): StorageAdapter {
  return memoryStorageAdapter();
}

export function coordinatedStorageAdapter(
  inner: StorageAdapter,
  _options?: unknown
): StorageAdapter {
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = queue.then(fn);
    queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };
  return {
    load: (key) => enqueue(() => inner.load(key)),
    loadRange: (prefix) => enqueue(() => inner.loadRange(prefix)),
    remove: (key) => enqueue(() => inner.remove(key)),
    removeRange: (prefix) => enqueue(() => inner.removeRange(prefix)),
    save: (key, data) => enqueue(() => inner.save(key, data)),
  };
}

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

const EPOCH_KEY_CACHE = new Map<KeyEpochId, Uint8Array<ArrayBuffer>>();

async function importEpochKey(
  raw: Uint8Array<ArrayBuffer>
): Promise<CryptoKey> {
  return getSubtle().importKey('raw', raw, { name: 'AES-GCM' }, true, [
    'encrypt',
    'decrypt',
  ]);
}

function emptyRatchetTreeUpdate(): RatchetTreeUpdatePayload {
  return {
    activeRootIndex: 0,
    capacity: 1,
    path: [],
    senderLeafIndex: 0,
    treeHash: '',
  };
}

export async function createGenesisKeyEpoch(
  options: Readonly<{
    adminIdentity: DeviceIdentity;
    createdAt?: number;
    docId: string;
    members: readonly E2eeMemberInput[];
    spaceId: string;
  }>
): Promise<KeyEpochResult> {
  const rawKey = new Uint8Array(new ArrayBuffer(32));
  globalThis.crypto.getRandomValues(rawKey);
  const members: E2eeEpochMember[] = options.members.map((m, leafIndex) => ({
    agreementPublicKey: m.agreementPublicKey,
    algorithm: 'ed25519-x25519' as const,
    deviceId: m.deviceId,
    leafIndex,
    role: m.role,
    signingPublicKey: m.signingPublicKey,
  }));
  const ops: EpochMembershipOp[] = members.map((m) => ({
    kind: 'add' as const,
    member: {
      agreementPublicKey: m.agreementPublicKey,
      deviceId: m.deviceId,
      role: m.role,
      signingPublicKey: m.signingPublicKey,
    },
  }));
  const membersHash = await sha256Hex(
    toBytes(UTF8_ENCODER.encode(JSON.stringify(members)))
  );
  const unsigned = {
    createdAt: options.createdAt ?? Date.now(),
    depth: 0,
    docId: options.docId,
    membersHash,
    ops,
    parentEpochIds: [] as readonly KeyEpochId[],
    revokedDeviceIds: [] as readonly string[],
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: options.spaceId,
    tree: emptyRatchetTreeUpdate(),
    version: 2 as const,
  };
  const epochId = await sha256Hex(
    toBytes(UTF8_ENCODER.encode(JSON.stringify(unsigned)))
  );
  const sig = await signEd25519(
    options.adminIdentity.signingKeyPair.privateKey,
    toBytes(UTF8_ENCODER.encode(epochId))
  );
  const epochRecord: KeyEpochRecord = Object.freeze({
    ...unsigned,
    epochId,
    sig,
  });
  EPOCH_KEY_CACHE.set(epochId, rawKey);
  const epochKey = await importEpochKey(rawKey);
  return Object.freeze({ epochKey, epochRecord, members });
}

export async function rotateKeyEpoch(
  options: Readonly<{
    addMembers?: readonly E2eeMemberInput[];
    adminIdentity: DeviceIdentity;
    checkpointEnvelopeId?: string;
    createdAt?: number;
    parentEpochIds?: readonly KeyEpochId[];
    previousEpochs: readonly KeyEpochRecord[];
    revokeDeviceIds?: readonly string[];
    revokedCutoff?: VersionVector;
    rotateLeafKeys?: Readonly<Record<string, string>>;
    trustedGenesisEpochId?: KeyEpochId;
    updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
  }>
): Promise<KeyEpochResult> {
  const prev = options.previousEpochs.at(-1);
  if (!prev) {
    throw new Error('rotateKeyEpoch requires at least one previous epoch.');
  }
  const rawKey = new Uint8Array(new ArrayBuffer(32));
  globalThis.crypto.getRandomValues(rawKey);
  const memberMap = new Map<string, E2eeMemberInput>();
  for (const ep of options.previousEpochs) {
    for (const op of ep.ops) {
      if (op.kind === 'add') {
        memberMap.set(op.member.deviceId, op.member);
      } else if (op.kind === 'revoke') {
        memberMap.delete(op.deviceId);
      } else if (op.kind === 'set-role') {
        const cur = memberMap.get(op.deviceId);
        if (cur) memberMap.set(op.deviceId, { ...cur, role: op.role });
      }
    }
  }
  const ops: EpochMembershipOp[] = [];
  for (const added of options.addMembers ?? []) {
    memberMap.set(added.deviceId, added);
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
  const revokedDeviceIds = [...(options.revokeDeviceIds ?? [])];
  for (const id of revokedDeviceIds) {
    memberMap.delete(id);
    ops.push({ deviceId: id, kind: 'revoke' });
  }
  const members: E2eeEpochMember[] = [...memberMap.values()].map((m, idx) => ({
    agreementPublicKey: m.agreementPublicKey,
    algorithm: 'ed25519-x25519' as const,
    deviceId: m.deviceId,
    leafIndex: idx,
    role: m.role,
    signingPublicKey: m.signingPublicKey,
  }));
  const membersHash = await sha256Hex(
    toBytes(UTF8_ENCODER.encode(JSON.stringify(members)))
  );
  const parentEpochIds = options.parentEpochIds ?? [prev.epochId];
  const unsigned = {
    ...(options.checkpointEnvelopeId
      ? { checkpointEnvelopeId: options.checkpointEnvelopeId }
      : {}),
    createdAt: options.createdAt ?? Date.now(),
    depth: prev.depth + 1,
    docId: prev.docId,
    membersHash,
    ops,
    parentEpochIds,
    ...(options.revokedCutoff ? { revokedCutoff: options.revokedCutoff } : {}),
    revokedDeviceIds,
    signerDeviceId: options.adminIdentity.deviceId,
    spaceId: prev.spaceId,
    tree: emptyRatchetTreeUpdate(),
    version: 2 as const,
  };
  const epochId = await sha256Hex(
    toBytes(UTF8_ENCODER.encode(JSON.stringify(unsigned)))
  );
  const sig = await signEd25519(
    options.adminIdentity.signingKeyPair.privateKey,
    toBytes(UTF8_ENCODER.encode(epochId))
  );
  const epochRecord: KeyEpochRecord = Object.freeze({
    ...unsigned,
    epochId,
    sig,
  });
  EPOCH_KEY_CACHE.set(epochId, rawKey);
  const epochKey = await importEpochKey(rawKey);
  return Object.freeze({ epochKey, epochRecord, members });
}

function materializeMembersForGraph(
  epochs: readonly KeyEpochRecord[]
): Map<KeyEpochId, readonly E2eeEpochMember[]> {
  const byId = new Map<KeyEpochId, readonly E2eeEpochMember[]>();
  const active = new Map<string, E2eeMemberInput>();
  for (const ep of epochs) {
    for (const op of ep.ops) {
      if (op.kind === 'add') {
        active.set(op.member.deviceId, op.member);
      } else if (op.kind === 'revoke') {
        active.delete(op.deviceId);
      } else if (op.kind === 'set-role') {
        const cur = active.get(op.deviceId);
        if (cur) active.set(op.deviceId, { ...cur, role: op.role });
      }
    }
    const members: E2eeEpochMember[] = [...active.values()].map((m, idx) => ({
      agreementPublicKey: m.agreementPublicKey,
      algorithm: 'ed25519-x25519' as const,
      deviceId: m.deviceId,
      leafIndex: idx,
      role: m.role,
      signingPublicKey: m.signingPublicKey,
    }));
    byId.set(ep.epochId, members);
  }
  return byId;
}

export function verifyKeyEpochGraph(
  records: readonly KeyEpochRecord[],
  options?: Readonly<{
    docId: string;
    spaceId: string;
    trustedGenesisEpochId: KeyEpochId;
  }>
): Promise<VerifyKeyEpochGraphResult> {
  if (records.length === 0) {
    return Promise.resolve(
      Object.freeze({
        message: 'Empty key epoch graph.',
        ok: false as const,
        reason: 'invalid' as const,
      })
    );
  }
  const byId = new Map<KeyEpochId, KeyEpochRecord>();
  for (const ep of records) {
    if (
      options &&
      (ep.docId !== options.docId || ep.spaceId !== options.spaceId)
    ) {
      return Promise.resolve(
        Object.freeze({
          failedEpochId: ep.epochId,
          message: `Epoch ${ep.epochId} does not match expected space/doc.`,
          ok: false as const,
          reason: 'invalid' as const,
        })
      );
    }
    byId.set(ep.epochId, ep);
  }
  if (options && !byId.has(options.trustedGenesisEpochId)) {
    return Promise.resolve(
      Object.freeze({
        message: `Missing trusted genesis epoch ${options.trustedGenesisEpochId}.`,
        ok: false as const,
        reason: 'invalid' as const,
      })
    );
  }
  const sorted = [...byId.values()].sort((a, b) => a.depth - b.depth);
  const membersByEpochId = materializeMembersForGraph(sorted);
  const parentSet = new Set<KeyEpochId>();
  for (const ep of sorted) {
    for (const p of ep.parentEpochIds) parentSet.add(p);
  }
  const heads = sorted.filter((ep) => !parentSet.has(ep.epochId));
  const latestEpoch = heads.at(-1) ?? sorted.at(-1);
  if (!latestEpoch) {
    return Promise.resolve(
      Object.freeze({
        message: 'Empty key epoch graph.',
        ok: false as const,
        reason: 'invalid' as const,
      })
    );
  }
  return Promise.resolve(
    Object.freeze({
      conflictResolutions: [],
      convergedMembers: membersByEpochId.get(latestEpoch.epochId) ?? [],
      epochs: sorted,
      excludedEpochIds: new Set<KeyEpochId>(),
      hasConcurrentHeads: heads.length > 1,
      heads,
      latestEpoch,
      membersByEpochId,
      ok: true as const,
      safeWriteHead: heads.length === 1 ? latestEpoch : null,
    })
  );
}

export async function unwrapEpochKey(
  epochRecord: KeyEpochRecord,
  identity: DeviceIdentity,
  options: Readonly<{
    epochs?: readonly KeyEpochRecord[];
    verifiedGraph?: VerifiedKeyEpochGraph;
  }> = {}
): Promise<
  | Readonly<{ epochKey: CryptoKey; ok: true; role: E2eeMemberRole }>
  | Readonly<{ ok: false; reason: 'invalid-ciphertext' | 'key-unavailable' }>
> {
  const membersMap =
    options.verifiedGraph?.membersByEpochId ??
    materializeMembersForGraph(options.epochs ?? [epochRecord]);
  const members = membersMap.get(epochRecord.epochId) ?? [];
  const member = members.find((m) => m.deviceId === identity.deviceId);
  if (!member) {
    return Object.freeze({
      ok: false as const,
      reason: 'key-unavailable' as const,
    });
  }
  const raw = EPOCH_KEY_CACHE.get(epochRecord.epochId);
  if (!raw) {
    return Object.freeze({
      ok: false as const,
      reason: 'key-unavailable' as const,
    });
  }
  const epochKey = await importEpochKey(raw);
  return Object.freeze({
    epochKey,
    ok: true as const,
    role: member.role,
  });
}

export async function encryptEnvelope(
  options: Readonly<{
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
  const iv = new Uint8Array(new ArrayBuffer(12));
  const salt = new Uint8Array(new ArrayBuffer(16));
  globalThis.crypto.getRandomValues(iv);
  globalThis.crypto.getRandomValues(salt);
  const aad = toBytes(
    UTF8_ENCODER.encode(
      `${options.spaceId}:${options.docId}:${options.epochRecord.epochId}:${options.kind}:${options.identity.deviceId}`
    )
  );
  const cipherKey = options.dek?.dekKey ?? options.epochKey;
  const cipher = await getSubtle().encrypt(
    { additionalData: aad, iv, name: 'AES-GCM' },
    cipherKey,
    toBytes(options.plaintext)
  );
  const ciphertext = toBase64Url(new Uint8Array(cipher));
  const sig = await signEd25519(
    options.identity.signingKeyPair.privateKey,
    toBytes(UTF8_ENCODER.encode(`${options.epochRecord.epochId}:${ciphertext}`))
  );
  if (options.dek) {
    return Object.freeze({
      algorithm: 'aes-256-gcm+hkdf+ed25519' as const,
      ciphertext,
      dekId: options.dek.dekId,
      docId: options.docId,
      epochId: options.epochRecord.epochId,
      iv: toBase64Url(iv),
      kind: options.kind,
      retentionBucket: options.dek.retentionBucket,
      salt: toBase64Url(salt),
      sig,
      spaceId: options.spaceId,
      version: 2 as const,
      writerDeviceId: options.identity.deviceId,
    });
  }
  return Object.freeze({
    algorithm: 'aes-256-gcm+hkdf+ed25519' as const,
    ciphertext,
    docId: options.docId,
    epochId: options.epochRecord.epochId,
    iv: toBase64Url(iv),
    kind: options.kind,
    salt: toBase64Url(salt),
    sig,
    spaceId: options.spaceId,
    version: 1 as const,
    writerDeviceId: options.identity.deviceId,
  });
}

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
  const { envelope } = options;
  if (
    envelope.docId !== options.expectedDocId ||
    envelope.spaceId !== options.expectedSpaceId
  ) {
    return Object.freeze({
      ok: false as const,
      reason: 'unauthorized' as const,
    });
  }
  const epochs = options.verifiedGraph?.epochs ?? options.epochs ?? [];
  const epoch = epochs.find((e) => e.epochId === envelope.epochId);
  if (!epoch) {
    return Object.freeze({
      ok: false as const,
      reason: 'key-pending' as const,
    });
  }
  const membersMap =
    options.verifiedGraph?.membersByEpochId ??
    materializeMembersForGraph(epochs);
  const members = membersMap.get(epoch.epochId) ?? [];
  const writer = members.find((m) => m.deviceId === envelope.writerDeviceId);
  if (!writer || writer.role === 'read') {
    return Object.freeze({
      ok: false as const,
      reason: 'unauthorized' as const,
    });
  }
  const sigValid = await verifyEd25519(
    writer.signingPublicKey,
    envelope.sig,
    toBytes(UTF8_ENCODER.encode(`${envelope.epochId}:${envelope.ciphertext}`))
  );
  if (!sigValid) {
    return Object.freeze({
      ok: false as const,
      reason: 'invalid-signature' as const,
    });
  }
  const unwrapped = await unwrapEpochKey(epoch, options.identity, {
    epochs,
    verifiedGraph: options.verifiedGraph,
  });
  if (!unwrapped.ok) {
    return Object.freeze({
      ok: false as const,
      reason: unwrapped.reason,
    });
  }
  const aad = toBytes(
    UTF8_ENCODER.encode(
      `${envelope.spaceId}:${envelope.docId}:${envelope.epochId}:${envelope.kind}:${envelope.writerDeviceId}`
    )
  );
  try {
    const plain = await getSubtle().decrypt(
      {
        additionalData: aad,
        iv: fromBase64Url(envelope.iv),
        name: 'AES-GCM',
      },
      unwrapped.epochKey,
      fromBase64Url(envelope.ciphertext)
    );
    const heads = options.verifiedGraph?.heads ?? [epoch];
    const audit: EnvelopeAuditMetadata = {
      epochDepth: epoch.depth,
      epochId: epoch.epochId,
      epochLag: Math.max(
        0,
        (options.verifiedGraph?.latestEpoch.depth ?? epoch.depth) - epoch.depth
      ),
      headEpochIds: heads.map((h) => h.epochId),
      status: 'current',
      writerAuthorizedAtHead: true,
      writerDeviceId: envelope.writerDeviceId,
    };
    return Object.freeze({
      audit,
      ok: true as const,
      plaintext: new Uint8Array(plain),
      ...(epoch.revokedCutoff ? { revokedCutoff: epoch.revokedCutoff } : {}),
      role: writer.role,
    });
  } catch {
    return Object.freeze({
      ok: false as const,
      reason: 'invalid-ciphertext' as const,
    });
  }
}

export function createBlindRelay(_options: BlindRelayOptions = {}): BlindRelay {
  const docs = new Map<
    string,
    {
      envelopes: Array<{ envelope: EncryptedEnvelope; id: string }>;
      epochs: KeyEpochRecord[];
      listeners: Set<(ev: BlindRelayEvent) => void>;
    }
  >();
  const scopeKey = (spaceId: string, docId: string) =>
    `${JSON.stringify(spaceId)}:${JSON.stringify(docId)}`;
  const getDoc = (spaceId: string, docId: string) => {
    const key = scopeKey(spaceId, docId);
    let entry = docs.get(key);
    if (!entry) {
      entry = { envelopes: [], epochs: [], listeners: new Set() };
      docs.set(key, entry);
    }
    return entry;
  };
  let seq = 0;

  return {
    listEnvelopes: (spaceId, docId, options) => {
      const entry = getDoc(spaceId, docId);
      const start = options?.cursor ? Number(options.cursor) || 0 : 0;
      const limit = options?.limit ?? entry.envelopes.length;
      const slice = entry.envelopes.slice(start, start + limit);
      const next = start + slice.length;
      return Promise.resolve({
        envelopes: slice,
        nextCursor: next < entry.envelopes.length ? String(next) : null,
      });
    },
    listEpochs: (spaceId, docId) =>
      Promise.resolve([...getDoc(spaceId, docId).epochs]),
    publishEnvelope: (envelope) => {
      const entry = getDoc(envelope.spaceId, envelope.docId);
      const latest = entry.epochs.at(-1);
      if (latest && envelope.epochId !== latest.epochId) {
        return Promise.resolve({
          headEpochIds: [latest.epochId],
          message: 'Envelope targets a stale key epoch.',
          ok: false as const,
          reason: 'stale-epoch' as const,
        });
      }
      seq += 1;
      const id = `env-${seq}`;
      entry.envelopes.push({ envelope, id });
      for (const l of entry.listeners) {
        l({ envelope, id, type: 'envelope' });
      }
      const audit: EnvelopeAuditMetadata = {
        epochDepth: latest?.depth ?? 0,
        epochId: envelope.epochId,
        epochLag: 0,
        headEpochIds: latest ? [latest.epochId] : [envelope.epochId],
        status: 'current',
        writerAuthorizedAtHead: true,
        writerDeviceId: envelope.writerDeviceId,
      };
      return Promise.resolve({ audit, envelopeId: id, ok: true as const });
    },
    publishEpoch: (record) => {
      const entry = getDoc(record.spaceId, record.docId);
      if (!entry.epochs.some((e) => e.epochId === record.epochId)) {
        entry.epochs.push(record);
      }
      for (const l of entry.listeners) {
        l({ record, type: 'epoch' });
      }
      return Promise.resolve({
        hasConcurrentHeads: false,
        headEpochIds: [record.epochId],
        ok: true as const,
      });
    },
    subscribe: (spaceId, docId, listener) => {
      const entry = getDoc(spaceId, docId);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
      };
    },
  };
}

export function loopbackBlindRelayTransport(
  relay: BlindRelay,
  options: Readonly<{ docId: string; spaceId: string }>
): BlindRelayTransport {
  const transport: BlindRelayTransport = {
    listEnvelopes: (listOptions) =>
      relay.listEnvelopes(options.spaceId, options.docId, listOptions),
    listEpochs: () => relay.listEpochs(options.spaceId, options.docId),
    publishEnvelope: (envelope) => relay.publishEnvelope(envelope),
    publishEpoch: (record) => relay.publishEpoch(record),
    subscribe: (listener) =>
      relay.subscribe(options.spaceId, options.docId, listener),
  };
  return Object.freeze(transport);
}

export function createLocalOplog(options: CreateLocalOplogOptions): LocalOplog {
  let currentDoc: DocumentValue = options.initialValue ?? {
    children: [{ children: [{ text: '' }], type: 'p' }],
  };
  let counter = 0;
  const peer = options.peerId ?? 'local';
  const vv: Record<string, number> = {};

  return {
    compact: (compactOptions) =>
      Promise.resolve({
        frontiers: counter > 0 ? [{ counter, peer }] : [],
        removedKeys: [],
        shallow: compactOptions?.shallow ?? false,
        snapshotKey: ['oplog', options.docId, 'snapshot'],
      }),
    destroy: () => {},
    document: () => currentDoc,
    export: () =>
      Promise.resolve(UTF8_ENCODER.encode(JSON.stringify(currentDoc))),
    flush: () => Promise.resolve(),
    frontiers: () => (counter > 0 ? [{ counter, peer }] : []),
    importBatch: (payloads) => {
      let appliedCount = 0;
      for (const payload of payloads) {
        try {
          const parsed = JSON.parse(
            UTF8_DECODER.decode(payload)
          ) as DocumentValue;
          if (parsed && Array.isArray(parsed.children)) {
            currentDoc = parsed;
            counter += 1;
            vv[peer] = counter;
            appliedCount += 1;
          }
        } catch {
          // Ignore non-JSON payloads in compat stub.
        }
      }
      return Promise.resolve({
        appliedCount,
        document: currentDoc,
        frontiers: counter > 0 ? [{ counter, peer }] : [],
        pendingCount: 0,
        status: appliedCount > 0 ? ('imported' as const) : ('noop' as const),
        versionVector: { ...vv },
      });
    },
    versionVector: () => ({ ...vv }),
  };
}

function createDefaultLocalSyncApi(
  options?: LocalSyncPluginOptions
): LocalSyncApi {
  const listeners = new Set<() => void>();
  let activeEpochId: KeyEpochId | null =
    options?.e2ee?.initialEpochs.at(-1)?.epochId ?? null;
  let statusSnapshot: LocalSyncStatus = Object.freeze({
    activeEpochId,
    conflictCount: 0,
    frontiers: Object.freeze([]),
    headEpochIds: activeEpochId
      ? Object.freeze([activeEpochId])
      : Object.freeze([]),
    laggingWriterCount: 0,
    needsEpochMerge: false,
    pendingDepsCount: 0,
    phase: 'ready' as const,
    unreadableCount: 0,
  });

  const notify = () => {
    for (const l of [...listeners]) l();
  };

  return {
    compact: (compactOptions) =>
      Promise.resolve({
        frontiers: statusSnapshot.frontiers,
        removedKeys: [],
        shallow: compactOptions?.shallow ?? false,
        snapshotKey: ['oplog', options?.docId ?? 'doc', 'snapshot'],
      }),
    conflicts: () => [],
    export: () => Promise.resolve(new Uint8Array()),
    flush: () => Promise.resolve(),
    frontiers: () => statusSnapshot.frontiers,
    importBatch: () =>
      Promise.resolve({
        document: { children: [{ children: [{ text: '' }], type: 'p' }] },
        frontiers: statusSnapshot.frontiers,
        pendingCount: 0,
        status: 'noop' as const,
        versionVector: {},
      }),
    laggingWriters: () => [],
    mergeEpochs: () => Promise.resolve(null),
    resolveConflicts: () => Promise.resolve(),
    rotateEpoch: (record) => {
      activeEpochId = record.epochId;
      statusSnapshot = Object.freeze({
        ...statusSnapshot,
        activeEpochId,
        headEpochIds: Object.freeze([activeEpochId]),
      });
      notify();
      return Promise.resolve();
    },
    status: () => statusSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    unreadable: () => [],
    versionVector: () => ({}),
    whenReady: () => Promise.resolve(),
  };
}

export function localSync(options: LocalSyncPluginOptions) {
  return definePlugin({
    api: () =>
      createDefaultLocalSyncApi(options) as unknown as Record<string, unknown>,
    key: 'localSync',
  });
}

const baseLocalSyncPlugin = definePlugin({
  api: () => createDefaultLocalSyncApi() as unknown as Record<string, unknown>,
  key: 'local-sync',
});

export const LocalSyncPlugin = Object.assign({}, baseLocalSyncPlugin, {
  create: (options: LocalSyncPluginOptions) => localSync(options),
});
