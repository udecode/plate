import {
  type CapabilitySlot,
  cloneValue,
  definePlugin,
  type DocumentValue,
  type Editor,
  getCapabilityInstance,
  HOOK_ON_COMMIT,
  isSafeObjectKey,
  sameValue,
  type SessionHost,
} from '../../core';
import {
  type CausalAuthorityResolution,
  resolveCausalAuthorityDag,
} from './authority-dag';
import {
  BlindRelayCore,
  buildDocumentDiffSteps,
  buildEnvelopeSigData,
  createMemoryRelayStore,
  createStorageAdapterRelayStore,
  mapRelayErrorToFailure,
} from './blind-relay-core';
import {
  encodeInjectiveFields,
  fromBase64Url,
  getSubtle,
  isAllZero,
  sha256HexFields,
  signEd25519,
  toBase64Url,
  toBytes,
  UTF8_DECODER,
  UTF8_ENCODER,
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

export interface LocalSyncConflict {
  readonly base?: unknown;
  readonly id: string;
  readonly kind: 'property' | 'record' | 'root' | 'structure' | 'text-overlap';
  readonly local?: unknown;
  readonly path: readonly number[];
  readonly remote?: unknown;
  readonly summary?: string;
  readonly [key: string]: unknown;
}

export interface LocalSyncApi {
  readonly compact: (
    options?: OplogCompactOptions
  ) => Promise<OplogCompactResult>;
  readonly conflicts: () => readonly LocalSyncConflict[];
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

interface IndexedDbEventTargetLike {
  readonly addEventListener: (
    type: string,
    listener: () => void,
    options?: { readonly once?: boolean }
  ) => void;
}

interface IndexedDbRequestLike<T = unknown> extends IndexedDbEventTargetLike {
  readonly error: unknown;
  readonly result: T;
}

type IndexedDbOpenRequestLike = IndexedDbRequestLike<IndexedDbDatabaseLike>;

interface IndexedDbCursorLike {
  readonly continue: () => void;
  readonly delete?: () => IndexedDbRequestLike<undefined>;
  readonly key: unknown;
  readonly value: unknown;
}

interface IndexedDbObjectStoreLike {
  readonly delete: (key: string) => IndexedDbRequestLike<undefined>;
  readonly get: (key: string) => IndexedDbRequestLike;
  readonly openCursor: () => IndexedDbRequestLike<IndexedDbCursorLike | null>;
  readonly put: (value: unknown, key: string) => IndexedDbRequestLike;
}

interface IndexedDbTransactionLike extends IndexedDbEventTargetLike {
  readonly error: unknown;
  readonly objectStore: (name: string) => IndexedDbObjectStoreLike;
}

interface IndexedDbDatabaseLike {
  readonly createObjectStore: (name: string) => IndexedDbObjectStoreLike;
  readonly objectStoreNames: { readonly contains: (name: string) => boolean };
  readonly transaction: (
    storeName: string,
    mode: 'readonly' | 'readwrite'
  ) => IndexedDbTransactionLike;
}

interface IndexedDbFactoryLike {
  readonly open: (name: string, version?: number) => IndexedDbOpenRequestLike;
}

interface StoredIdbRecord {
  readonly data: Uint8Array;
  readonly key: readonly string[];
}

function getIndexedDbFactory(): IndexedDbFactoryLike | null {
  if (typeof indexedDB === 'undefined' || !indexedDB) return null;
  if (typeof indexedDB.open !== 'function') return null;
  return indexedDB;
}

function toIdbError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback);
}

function extractStoredRecord(value: unknown): StoredIdbRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as { data?: unknown; key?: unknown };
  if (
    !Array.isArray(candidate.key) ||
    !candidate.key.every((part) => typeof part === 'string')
  ) {
    return null;
  }
  let data: Uint8Array | null = null;
  if (candidate.data instanceof Uint8Array) {
    data = new Uint8Array(candidate.data);
  } else if (ArrayBuffer.isView(candidate.data)) {
    data = new Uint8Array(
      candidate.data.buffer.slice(
        candidate.data.byteOffset,
        candidate.data.byteOffset + candidate.data.byteLength
      )
    );
  } else if (candidate.data instanceof ArrayBuffer) {
    data = new Uint8Array(candidate.data.slice(0));
  }
  return data ? { data, key: Object.freeze([...candidate.key]) } : null;
}

export function indexedDbStorageAdapter(
  options?: string | Readonly<{ dbName?: string; storeName?: string }>
): StorageAdapter {
  const factory = getIndexedDbFactory();
  if (!factory) {
    return memoryStorageAdapter();
  }

  const dbName =
    typeof options === 'string' ? options : (options?.dbName ?? 'local-sync');
  const storeName =
    typeof options === 'object' && options !== null
      ? (options.storeName ?? 'kv')
      : 'kv';

  let dbPromise: Promise<IndexedDbDatabaseLike> | null = null;
  const openDb = (): Promise<IndexedDbDatabaseLike> => {
    if (!dbPromise) {
      dbPromise = new Promise<IndexedDbDatabaseLike>((resolve, reject) => {
        const req = factory.open(dbName, 1);
        req.addEventListener(
          'upgradeneeded',
          () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName);
            }
          },
          { once: true }
        );
        req.addEventListener(
          'success',
          () => {
            resolve(req.result);
          },
          { once: true }
        );
        req.addEventListener(
          'error',
          () => {
            dbPromise = null;
            reject(
              toIdbError(req.error, `Failed to open IndexedDB "${dbName}".`)
            );
          },
          { once: true }
        );
      });
    }
    return dbPromise;
  };

  const runIdbTx = async <T>(
    mode: 'readonly' | 'readwrite',
    label: string,
    exec: (
      store: IndexedDbObjectStoreLike,
      tx: IndexedDbTransactionLike,
      resolve: (value: T) => void,
      reject: (err: Error) => void
    ) => IndexedDbRequestLike
  ): Promise<T> => {
    const db = await openDb();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const req = exec(tx.objectStore(storeName), tx, resolve, reject);
      const fail = (err: unknown, suffix: string) =>
        reject(toIdbError(err, `IndexedDB ${label} ${suffix}.`));
      tx.addEventListener('abort', () => fail(tx.error, 'aborted'), {
        once: true,
      });
      if (mode === 'readwrite') {
        tx.addEventListener('error', () => fail(tx.error, 'failed'), {
          once: true,
        });
      }
      req.addEventListener('error', () => fail(req.error, 'failed'), {
        once: true,
      });
    });
  };

  return {
    load: (key) =>
      runIdbTx<Uint8Array | null>('readonly', 'load', (store, _tx, resolve) => {
        const req = store.get(encodeKeyTuple(key));
        req.addEventListener(
          'success',
          () => resolve(extractStoredRecord(req.result)?.data ?? null),
          { once: true }
        );
        return req;
      }),
    loadRange: (keyPrefix) =>
      runIdbTx<readonly StorageChunk[]>(
        'readonly',
        'loadRange',
        (store, _tx, resolve) => {
          const req = store.openCursor();
          const out: StorageChunk[] = [];
          req.addEventListener('success', () => {
            const cursor = req.result;
            if (!cursor) {
              resolve(out);
              return;
            }
            const rec = extractStoredRecord(cursor.value);
            if (rec && isPrefixOf(keyPrefix, rec.key)) {
              out.push({ data: rec.data, key: rec.key });
            }
            cursor.continue();
          });
          return req;
        }
      ),
    remove: (key) =>
      runIdbTx<void>('readwrite', 'remove', (store, tx, resolve) => {
        tx.addEventListener('complete', () => resolve(), { once: true });
        return store.delete(encodeKeyTuple(key));
      }),
    removeRange: (keyPrefix) =>
      runIdbTx<void>('readwrite', 'removeRange', (store, tx, resolve) => {
        const req = store.openCursor();
        req.addEventListener('success', () => {
          const cursor = req.result;
          if (!cursor) return;
          const rec = extractStoredRecord(cursor.value);
          if (rec && isPrefixOf(keyPrefix, rec.key)) {
            if (typeof cursor.delete === 'function') cursor.delete();
            else if (typeof cursor.key === 'string') store.delete(cursor.key);
          }
          cursor.continue();
        });
        tx.addEventListener('complete', () => resolve(), { once: true });
        return req;
      }),
    save: (key, data) =>
      runIdbTx<void>('readwrite', 'save', (store, tx, resolve) => {
        tx.addEventListener('complete', () => resolve(), { once: true });
        return store.put(
          { data: new Uint8Array(data), key: [...key] },
          encodeKeyTuple(key)
        );
      }),
  };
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

const DOMAIN_EPOCH_ID = 'local-sync-epoch-id-v2';
const DOMAIN_ENVELOPE_AAD_V1 = 'local-sync-envelope-v1';
const DOMAIN_ENVELOPE_AAD_V2 = 'local-sync-envelope-v2';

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
  if (!graphEpoch || !sameValue(graphEpoch, epochRecord)) return fail();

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

  const common = {
    algorithm: 'aes-256-gcm+hkdf+ed25519' as const,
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

function isValidRevokedCutoffMap(value: unknown): value is VersionVector {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  for (const counter of Object.values(value)) {
    if (
      typeof counter !== 'number' ||
      !Number.isSafeInteger(counter) ||
      counter < 0
    ) {
      return false;
    }
  }
  return true;
}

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
        if (!Object.hasOwn(other.revokedCutoff, peer)) continue;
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

export function createBlindRelay(options: BlindRelayOptions = {}): BlindRelay {
  const store = options.storage
    ? createStorageAdapterRelayStore<KeyEpochRecord, EncryptedEnvelope>(
        options.storage
      )
    : createMemoryRelayStore<KeyEpochRecord, EncryptedEnvelope>();
  const core = new BlindRelayCore<
    KeyEpochRecord,
    EncryptedEnvelope,
    EnvelopeAuditMetadata,
    VerifiedKeyEpochGraph
  >({
    allowBootstrapGenesis: options.allowBootstrapGenesis,
    maxConcurrentHeads: options.maxConcurrentHeads,
    maxEnvelopeBytes: options.maxEnvelopeBytes,
    maxEpochBytes: options.maxEpochBytes,
    maxStaleEpochLag: options.maxStaleEpochLag,
    store,
    trustedGenesisEpochId: options.trustedGenesisEpochId,
    verifier: {
      evaluateEnvelopeRevocationAccess: (env, targetEpoch, verified) =>
        evaluateEnvelopeRevocationAccess(env, targetEpoch, verified),
      verifyKeyEpochGraph: (records, opts) =>
        verifyKeyEpochGraph(records, opts),
    },
  });
  const listenersByScope = new Map<
    string,
    Set<(ev: BlindRelayEvent) => void>
  >();
  const scopeKey = (spaceId: string, docId: string) =>
    `${JSON.stringify(spaceId)}:${JSON.stringify(docId)}`;

  return {
    listEnvelopes: (spaceId, docId, listOptions) =>
      core.listEnvelopes(scopeKey(spaceId, docId), listOptions),
    listEpochs: (spaceId, docId) => core.getEpochs(scopeKey(spaceId, docId)),
    publishEnvelope: async (envelope) => {
      const key = scopeKey(envelope?.spaceId ?? '', envelope?.docId ?? '');
      try {
        const res = await core.appendEnvelopeWithAudit(key, envelope);
        const id = `env-${res.seq}`;
        for (const l of listenersByScope.get(key) ?? []) {
          l({ envelope: res.envelope, id, type: 'envelope' });
        }
        return { audit: res.audit, envelopeId: id, ok: true as const };
      } catch (error) {
        return mapRelayErrorToFailure<
          Extract<BlindRelayPublishResult, { readonly ok: false }>['reason']
        >(error);
      }
    },
    publishEpoch: async (record) => {
      const key = scopeKey(record?.spaceId ?? '', record?.docId ?? '');
      try {
        const res = await core.appendEpochWithResult(key, record);
        if (res.inserted) {
          for (const l of listenersByScope.get(key) ?? []) {
            l({ record: res.epoch, type: 'epoch' });
          }
        }
        return {
          hasConcurrentHeads: res.hasConcurrentHeads,
          headEpochIds: res.headEpochIds,
          ok: true as const,
        };
      } catch (error) {
        return mapRelayErrorToFailure<
          Extract<BlindRelayEpochResult, { readonly ok: false }>['reason']
        >(error);
      }
    },
    subscribe: (spaceId, docId, listener) => {
      const key = scopeKey(spaceId, docId);
      let set = listenersByScope.get(key);
      if (!set) {
        set = new Set();
        listenersByScope.set(key, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) listenersByScope.delete(key);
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

interface StoredOplogFrame {
  readonly doc: DocumentValue;
  readonly frontiers: Frontiers;
  readonly kind: 'snapshot' | 'update';
  readonly peer: PeerId;
  readonly seq: number;
  readonly versionVector: VersionVector;
}

function isEncryptedEnvelopeLike(value: unknown): value is EncryptedEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.algorithm === 'aes-256-gcm+hkdf+ed25519' &&
    typeof rec.ciphertext === 'string' &&
    typeof rec.docId === 'string' &&
    typeof rec.epochId === 'string' &&
    typeof rec.iv === 'string' &&
    typeof rec.sig === 'string' &&
    typeof rec.spaceId === 'string'
  );
}

function isDocumentValueLike(value: unknown): value is DocumentValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { children?: unknown }).children)
  );
}

function isStoredOplogFrame(value: unknown): value is StoredOplogFrame {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    (rec.kind === 'snapshot' || rec.kind === 'update') &&
    isDocumentValueLike(rec.doc)
  );
}

function mergeVersionVectors(
  target: Record<string, number>,
  incoming?: VersionVector
): void {
  if (!incoming) return;
  for (const [peerKey, seq] of Object.entries(incoming)) {
    if (typeof seq === 'number' && Number.isFinite(seq)) {
      const prev = target[peerKey] ?? 0;
      if (seq > prev) target[peerKey] = seq;
    }
  }
}

function formatOpKeySegment(peer: PeerId, seq: number): string {
  return `${peer}:${String(seq).padStart(12, '0')}`;
}

function extractOpChunkSeq(chunk: StorageChunk): number {
  const last = chunk.key.at(-1) ?? '';
  const colonIdx = last.lastIndexOf(':');
  if (colonIdx === -1) return 0;
  const parsed = Number.parseInt(last.slice(colonIdx + 1), 10);
  return Number.isSafeInteger(parsed) ? parsed : 0;
}

function sortOpChunks(chunks: readonly StorageChunk[]): StorageChunk[] {
  return [...chunks].sort((a, b) => {
    const sa = extractOpChunkSeq(a);
    const sb = extractOpChunkSeq(b);
    if (sa !== sb) return sa - sb;
    const ka = a.key.join('\0');
    const kb = b.key.join('\0');
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

interface InternalLocalOplog extends LocalOplog {
  readonly addEpoch: (record: KeyEpochRecord) => Promise<VerifiedKeyEpochGraph>;
  readonly getEpochs: () => readonly KeyEpochRecord[];
  readonly hydrateFromStorage: () => Promise<boolean>;
  readonly recordSessionCommit: (nextDoc: DocumentValue) => void;
}

function createInternalLocalOplog(
  options: CreateLocalOplogOptions,
  host?: SessionHost
): InternalLocalOplog {
  const storage = options.storage ?? memoryStorageAdapter();
  const ns = options.namespace ?? 'oplog';
  const { docId } = options;
  const peer = options.peerId ?? options.e2ee?.identity.deviceId ?? 'local';
  const readLiveDoc = (): DocumentValue | undefined =>
    host ? host.getValue() : options.editor?.read.value();
  let currentDoc: DocumentValue = cloneValue(
    options.initialValue ??
      readLiveDoc() ?? {
        children: [{ children: [{ text: '' }], type: 'p' }],
      }
  );
  let counter = 0;
  let localCommitCount = 0;
  let destroyed = false;
  let isAdopting = false;
  const vv: Record<string, number> = {};
  const epochs: KeyEpochRecord[] = options.e2ee
    ? [...options.e2ee.initialEpochs]
    : [];

  const snapshotKey: StorageKey = [ns, docId, 'snapshot'];
  const opsPrefix: StorageKey = [ns, docId, 'ops'];

  const adoptIntoMountedSession = (targetDoc: DocumentValue): void => {
    const liveBefore = readLiveDoc();
    if (!liveBefore) return;
    const steps = buildDocumentDiffSteps(liveBefore, targetDoc);
    if (steps.length === 0) return;
    isAdopting = true;
    try {
      const meta = { merge: false, origin: 'local-sync:hydrate', save: false };
      if (host) {
        host.applySteps(steps, meta);
      } else if (options.editor) {
        options.editor.applySteps(steps, meta);
      }
    } finally {
      isAdopting = false;
    }
  };

  const buildFrontiers = (
    vector: Readonly<Record<string, number>> = vv
  ): Frontiers =>
    Object.entries(vector)
      .filter(([, seq]) => seq > 0)
      .map(([p, seq]) => ({ counter: seq, peer: p }));

  const isStrictlyDominatedBy = (
    incomingVv: VersionVector | undefined,
    localVv: Readonly<Record<string, number>>
  ): boolean =>
    incomingVv !== undefined &&
    Object.entries(localVv).length > 0 &&
    Object.entries(incomingVv).every(
      ([p, c]) => typeof c === 'number' && c <= (localVv[p] ?? 0)
    ) &&
    Object.entries(localVv).some(([p, c]) => c > (incomingVv[p] ?? 0));

  const verifyCurrentEpochs = async (
    candidateEpochs: readonly KeyEpochRecord[]
  ): Promise<VerifyKeyEpochGraphResult> => {
    if (!options.e2ee) {
      return Object.freeze({
        message: 'E2EE is not configured.',
        ok: false as const,
        reason: 'invalid' as const,
      });
    }
    return verifyKeyEpochGraph(candidateEpochs, {
      docId,
      spaceId: options.e2ee.spaceId,
      trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
    });
  };

  const encodeFrameBytes = async (
    kind: 'snapshot' | 'update',
    override?: Readonly<{
      counter: number;
      doc: DocumentValue;
      vv: Readonly<Record<string, number>>;
    }>
  ): Promise<Uint8Array> => {
    const frameDoc = override?.doc ?? currentDoc;
    const frameCounter = override?.counter ?? counter;
    const frameVv = override?.vv ?? vv;
    const frame: StoredOplogFrame = {
      doc: frameDoc,
      frontiers: buildFrontiers(frameVv),
      kind,
      peer,
      seq: frameCounter,
      versionVector: { ...frameVv },
    };
    const plainBytes = UTF8_ENCODER.encode(JSON.stringify(frame));
    if (!options.e2ee) {
      return plainBytes;
    }
    if (epochs.length === 0) {
      throw new Error('Cannot encode E2EE oplog frame without key epochs.');
    }
    const verified = await verifyCurrentEpochs(epochs);
    if (!verified.ok) {
      throw new Error(`Cannot encode E2EE oplog frame: ${verified.message}`);
    }
    const targetEpoch = verified.safeWriteHead;
    if (!targetEpoch) {
      throw new Error(
        'Cannot encode E2EE oplog frame while concurrent key epoch heads exist.'
      );
    }
    const unwrapped = await unwrapEpochKey(targetEpoch, options.e2ee.identity, {
      epochs,
      expectedDocId: docId,
      expectedSpaceId: options.e2ee.spaceId,
      trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      verifiedGraph: verified,
    });
    if (!unwrapped.ok) {
      throw new Error(`Cannot encode E2EE oplog frame: ${unwrapped.reason}`);
    }
    if (unwrapped.role === 'read') {
      throw new Error(
        'Cannot encode E2EE oplog frame with read-only device role.'
      );
    }
    const envelope = await encryptEnvelope({
      docId,
      epochKey: unwrapped.epochKey,
      epochRecord: targetEpoch,
      identity: options.e2ee.identity,
      kind: kind === 'snapshot' ? 'snap' : 'inc',
      plaintext: plainBytes,
      spaceId: options.e2ee.spaceId,
    });
    return UTF8_ENCODER.encode(JSON.stringify(envelope));
  };

  type DecodedPayloadResult =
    | Readonly<{
        doc: DocumentValue;
        isRevokedCutoff?: true;
        ok: true;
        peer?: string;
        seq?: number;
        versionVector?: VersionVector;
        writerDeviceId?: string;
      }>
    | Readonly<{ message: string; ok: false }>;

  const decodePlaintextObject = (
    parsed: unknown,
    revokedCheck?: Readonly<{
      readonly cutoff: VersionVector;
      readonly writerDeviceId: string;
    }>
  ): DecodedPayloadResult => {
    if (isEncryptedEnvelopeLike(parsed)) {
      return {
        message: 'Nested encrypted oplog envelopes are forbidden.',
        ok: false,
      };
    }

    if (isStoredOplogFrame(parsed)) {
      if (revokedCheck) {
        const { cutoff, writerDeviceId } = revokedCheck;
        const limit = Object.hasOwn(cutoff, writerDeviceId)
          ? cutoff[writerDeviceId]
          : undefined;
        if (limit === undefined || limit <= 0) {
          return {
            message: 'Rejected revoked writer payload exceeding signed cutoff.',
            ok: false,
          };
        }
        const seenSeq = vv[writerDeviceId] ?? 0;
        if (
          parsed.peer !== writerDeviceId ||
          typeof parsed.seq !== 'number' ||
          !Number.isSafeInteger(parsed.seq) ||
          parsed.seq < 1 ||
          parsed.seq > limit ||
          parsed.seq <= seenSeq
        ) {
          return {
            message:
              'Rejected revoked writer payload with replayed or out-of-cutoff seq.',
            ok: false,
          };
        }
        if (parsed.versionVector !== undefined) {
          if (
            typeof parsed.versionVector !== 'object' ||
            parsed.versionVector === null ||
            Array.isArray(parsed.versionVector)
          ) {
            return {
              message:
                'Rejected revoked writer payload with invalid versionVector.',
              ok: false,
            };
          }
          for (const [vvPeer, vvSeq] of Object.entries(parsed.versionVector)) {
            if (
              !isSafeObjectKey(vvPeer) ||
              typeof vvSeq !== 'number' ||
              !Number.isSafeInteger(vvSeq) ||
              vvSeq < 0
            ) {
              return {
                message:
                  'Rejected revoked writer payload with malformed versionVector entry.',
                ok: false,
              };
            }
            if (vvPeer === writerDeviceId) {
              if (vvSeq > limit) {
                return {
                  message:
                    'Rejected revoked writer payload exceeding signed cutoff.',
                  ok: false,
                };
              }
            } else if (vvSeq > (vv[vvPeer] ?? 0)) {
              return {
                message:
                  'Rejected revoked writer payload advancing another peer versionVector.',
                ok: false,
              };
            }
            if (Object.hasOwn(cutoff, vvPeer) && vvSeq > cutoff[vvPeer]) {
              return {
                message:
                  'Rejected revoked writer payload exceeding signed cutoff.',
                ok: false,
              };
            }
          }
        }
        if (parsed.frontiers !== undefined) {
          if (!Array.isArray(parsed.frontiers)) {
            return {
              message:
                'Rejected revoked writer payload with invalid frontiers.',
              ok: false,
            };
          }
          for (const f of parsed.frontiers) {
            if (
              typeof f !== 'object' ||
              f === null ||
              typeof f.peer !== 'string' ||
              !isSafeObjectKey(f.peer) ||
              typeof f.counter !== 'number' ||
              !Number.isSafeInteger(f.counter) ||
              f.counter < 0
            ) {
              return {
                message:
                  'Rejected revoked writer payload with malformed frontier entry.',
                ok: false,
              };
            }
            if (
              f.peer === writerDeviceId
                ? f.counter > limit
                : f.counter > (vv[f.peer] ?? 0)
            ) {
              return {
                message:
                  'Rejected revoked writer payload exceeding signed cutoff.',
                ok: false,
              };
            }
          }
        }
        return {
          doc: cloneValue(parsed.doc),
          isRevokedCutoff: true,
          ok: true,
          peer: parsed.peer,
          seq: parsed.seq,
          versionVector: parsed.versionVector,
          writerDeviceId,
        };
      }
      return {
        doc: cloneValue(parsed.doc),
        ok: true,
        peer: typeof parsed.peer === 'string' ? parsed.peer : undefined,
        seq:
          typeof parsed.seq === 'number' && Number.isSafeInteger(parsed.seq)
            ? parsed.seq
            : undefined,
        versionVector: parsed.versionVector,
      };
    }

    if (revokedCheck) {
      return {
        message:
          'Rejected revoked writer payload missing counters for cutoff check.',
        ok: false,
      };
    }

    if (isDocumentValueLike(parsed)) {
      return { doc: cloneValue(parsed), ok: true };
    }

    return { message: 'Unsupported oplog payload structure.', ok: false };
  };

  const decodePayloadBytes = async (
    payload: Uint8Array
  ): Promise<DecodedPayloadResult> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(UTF8_DECODER.decode(payload));
    } catch {
      return { message: 'Malformed oplog payload encoding.', ok: false };
    }

    if (options.e2ee) {
      if (!isEncryptedEnvelopeLike(parsed)) {
        return {
          message: 'Refused unencrypted oplog payload while E2EE is enabled.',
          ok: false,
        };
      }
      const verified = await verifyCurrentEpochs(epochs);
      const decrypted = await decryptEnvelope({
        allowRevokedWithCutoff: true,
        envelope: parsed,
        epochs,
        expectedDocId: docId,
        expectedSpaceId: options.e2ee.spaceId,
        identity: options.e2ee.identity,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
        ...(verified.ok ? { verifiedGraph: verified } : {}),
      });
      if (!decrypted.ok) {
        return {
          message: `Failed to decrypt oplog envelope: ${decrypted.reason}`,
          ok: false,
        };
      }
      let innerParsed: unknown;
      try {
        innerParsed = JSON.parse(UTF8_DECODER.decode(decrypted.plaintext));
      } catch {
        return { message: 'Malformed decrypted oplog payload.', ok: false };
      }
      const decoded = decodePlaintextObject(
        innerParsed,
        decrypted.revokedCutoff
          ? {
              cutoff: decrypted.revokedCutoff,
              writerDeviceId: parsed.writerDeviceId,
            }
          : undefined
      );
      if (!decoded.ok) return decoded;
      return {
        ...decoded,
        writerDeviceId: parsed.writerDeviceId,
      };
    }

    if (isEncryptedEnvelopeLike(parsed)) {
      return {
        message: 'Received encrypted oplog envelope without E2EE config.',
        ok: false,
      };
    }

    return decodePlaintextObject(parsed);
  };

  const unsubscribeEditor =
    !host && options.editor
      ? options.editor.subscribe((commit) => {
          if (
            destroyed ||
            isAdopting ||
            !options.editor ||
            commit?.meta?.origin === 'local-sync:hydrate'
          ) {
            return;
          }
          currentDoc = cloneValue(options.editor.read.value());
          counter += 1;
          localCommitCount += 1;
          vv[peer] = counter;
        })
      : null;

  return {
    addEpoch: async (record) => {
      if (!options.e2ee) {
        throw new Error('Cannot add key epoch without E2EE config.');
      }
      const existing = epochs.find((e) => e.epochId === record.epochId);
      if (existing) {
        if (!sameValue(existing, record)) {
          throw new Error(
            `Key epoch "${record.epochId}" conflicts with existing epoch.`
          );
        }
        const verifiedExisting = await verifyCurrentEpochs(epochs);
        if (!verifiedExisting.ok) {
          throw new Error(
            `Invalid key epoch graph: ${verifiedExisting.message}`
          );
        }
        return verifiedExisting;
      }
      const nextEpochs = [...epochs, record];
      const verified = await verifyCurrentEpochs(nextEpochs);
      if (!verified.ok) {
        throw new Error(`Refused invalid key epoch: ${verified.message}`);
      }
      epochs.push(record);
      return verified;
    },
    compact: async (compactOptions) => {
      const live = readLiveDoc();
      if (live) currentDoc = cloneValue(live);
      const [existingOps, snapBytes] = await Promise.all([
        storage.loadRange(opsPrefix),
        encodeFrameBytes('snapshot'),
      ]);
      await storage.save(snapshotKey, snapBytes);
      const removedKeys: StorageKey[] = [];
      for (const chunk of existingOps) {
        await storage.remove(chunk.key);
        removedKeys.push(chunk.key);
      }
      return {
        frontiers: buildFrontiers(),
        removedKeys,
        shallow: compactOptions?.shallow ?? false,
        snapshotKey,
      };
    },
    destroy: () => {
      destroyed = true;
      unsubscribeEditor?.();
    },
    document: () => currentDoc,
    export: async (mode) => {
      const live = readLiveDoc();
      if (live) currentDoc = cloneValue(live);
      const kind =
        mode.mode === 'snapshot' || mode.mode === 'shallow-snapshot'
          ? 'snapshot'
          : 'update';
      return encodeFrameBytes(kind);
    },
    flush: async () => {
      if (destroyed) return;
      const live = readLiveDoc();
      const nextDoc = live ? cloneValue(live) : currentDoc;
      const nextCounter = counter + 1;
      const nextVv: Record<string, number> = {
        ...vv,
        [peer]: Math.max(vv[peer] ?? 0, nextCounter),
      };
      const bytes = await encodeFrameBytes('update', {
        counter: nextCounter,
        doc: nextDoc,
        vv: nextVv,
      });
      await storage.save(
        [...opsPrefix, formatOpKeySegment(peer, nextCounter)],
        bytes
      );
      currentDoc = nextDoc;
      counter = nextCounter;
      vv[peer] = nextVv[peer];
      if (options.e2ee?.relay) {
        const parsed: unknown = JSON.parse(UTF8_DECODER.decode(bytes));
        if (isEncryptedEnvelopeLike(parsed)) {
          await options.e2ee.relay.publishEnvelope(parsed);
        }
      }
    },
    frontiers: () => buildFrontiers(),
    getEpochs: () => [...epochs],
    hydrateFromStorage: async () => {
      const commitsAtStart = localCommitCount;
      const [snap, opChunks] = await Promise.all([
        storage.load(snapshotKey),
        storage.loadRange(opsPrefix),
      ]);
      const sortedOps = sortOpChunks(opChunks);
      const payloads: Uint8Array[] = [];
      if (snap) payloads.push(snap);
      for (const chunk of sortedOps) payloads.push(chunk.data);
      if (payloads.length === 0) return false;

      let hydrated = false;
      let loadedDoc: DocumentValue | null = null;
      for (const payload of payloads) {
        const decoded = await decodePayloadBytes(payload);
        if (!decoded.ok) continue;
        if (!isStrictlyDominatedBy(decoded.versionVector, vv)) {
          loadedDoc = decoded.doc;
        }
        if (decoded.seq !== undefined && decoded.seq > counter) {
          counter = decoded.seq;
        }
        mergeVersionVectors(vv, decoded.versionVector);
        const peerSeq = vv[peer] ?? 0;
        if (peerSeq > counter) counter = peerSeq;
        hydrated = true;
      }
      if (hydrated && loadedDoc && !destroyed) {
        if (localCommitCount === commitsAtStart) {
          currentDoc = loadedDoc;
          adoptIntoMountedSession(currentDoc);
        } else {
          const live = readLiveDoc();
          if (live) currentDoc = cloneValue(live);
        }
      }
      return hydrated;
    },
    importBatch: async (payloads) => {
      let appliedCount = 0;
      let docUpdated = false;
      let firstError: string | null = null;
      for (const payload of payloads) {
        const decoded = await decodePayloadBytes(payload);
        if (!decoded.ok) {
          firstError ??= decoded.message;
          continue;
        }
        if (decoded.isRevokedCutoff && decoded.writerDeviceId) {
          const writer = decoded.writerDeviceId;
          const seq = decoded.seq ?? 0;
          if (seq <= (vv[writer] ?? 0)) {
            firstError ??=
              'Rejected replayed revoked writer payload in importBatch.';
            continue;
          }
          const hasOtherCommits =
            localCommitCount > 0 ||
            Object.entries(vv).some(([p, c]) => p !== writer && c > 0);
          await storage.save(
            [...opsPrefix, formatOpKeySegment(writer, seq)],
            payload
          );
          vv[writer] = seq;
          if (!hasOtherCommits) {
            currentDoc = decoded.doc;
            docUpdated = true;
          }
          appliedCount += 1;
          continue;
        }

        const incomingVv = decoded.versionVector;
        const localStrictlyDominates = isStrictlyDominatedBy(incomingVv, vv);
        const nextDoc = localStrictlyDominates ? currentDoc : decoded.doc;
        const nextCounter = Math.max(counter + 1, decoded.seq ?? 0);
        const nextVv: Record<string, number> = { ...vv };
        if (options.e2ee) {
          mergeVersionVectors(nextVv, incomingVv);
          if (
            decoded.peer !== undefined &&
            decoded.seq !== undefined &&
            decoded.seq > (nextVv[decoded.peer] ?? 0)
          ) {
            nextVv[decoded.peer] = decoded.seq;
          }
        } else {
          nextVv[peer] = Math.max(nextVv[peer] ?? 0, nextCounter);
          mergeVersionVectors(nextVv, incomingVv);
        }

        const bytesToSave = options.e2ee
          ? payload
          : await encodeFrameBytes('update', {
              counter: nextCounter,
              doc: nextDoc,
              vv: nextVv,
            });
        const storagePeer = options.e2ee
          ? (decoded.peer ?? decoded.writerDeviceId ?? peer)
          : peer;
        await storage.save(
          [...opsPrefix, formatOpKeySegment(storagePeer, nextCounter)],
          bytesToSave
        );

        if (!localStrictlyDominates) {
          currentDoc = nextDoc;
          docUpdated = true;
        }
        counter = nextCounter;
        for (const k of Object.keys(vv)) delete vv[k];
        Object.assign(vv, nextVv);
        appliedCount += 1;
      }
      if (docUpdated && !destroyed) {
        adoptIntoMountedSession(currentDoc);
      }
      if (appliedCount === 0 && firstError !== null) {
        return {
          message: firstError,
          status: 'invalid' as const,
        };
      }
      return {
        appliedCount,
        document: currentDoc,
        frontiers: buildFrontiers(),
        pendingCount: 0,
        status: appliedCount > 0 ? ('imported' as const) : ('noop' as const),
        versionVector: { ...vv },
      };
    },
    recordSessionCommit: (nextDoc) => {
      if (destroyed || isAdopting) return;
      currentDoc = cloneValue(nextDoc);
      counter += 1;
      localCommitCount += 1;
      vv[peer] = Math.max(vv[peer] ?? 0, counter);
    },
    versionVector: () => ({ ...vv }),
  };
}

export function createLocalOplog(options: CreateLocalOplogOptions): LocalOplog {
  return createInternalLocalOplog(options);
}

export const LOCAL_SYNC_CAPABILITY_ID = Symbol.for('platejs.vnext.localSync');

function createDefaultLocalSyncApi(
  options?: LocalSyncPluginOptions,
  editor?: Editor,
  host?: SessionHost
): { readonly api: LocalSyncApi; readonly oplog: InternalLocalOplog } {
  const storage = options?.storage ?? memoryStorageAdapter();
  const docId = options?.docId ?? 'doc';
  const ns = options?.namespace ?? 'oplog';
  const oplog = createInternalLocalOplog(
    {
      compactAfterOps: options?.compactAfterOps,
      docId,
      e2ee: options?.e2ee,
      editor,
      namespace: ns,
      peerId: options?.peerId,
      signaturePolicy: options?.signaturePolicy,
      storage,
    },
    host
  );

  const listeners = new Set<() => void>();
  const conflictItems: LocalSyncConflict[] = [];
  const unreadableItems: UnreadableEnvelope[] = [];
  const laggingWriterItems: LaggingWriterSummary[] = [];

  let activeEpochId: KeyEpochId | null =
    oplog.getEpochs().at(-1)?.epochId ?? null;
  let headEpochIds: readonly KeyEpochId[] = activeEpochId
    ? Object.freeze([activeEpochId])
    : Object.freeze([]);
  let needsEpochMerge = false;
  let phase: 'error' | 'hydrating' | 'ready' = 'hydrating';
  let phaseError: Error | undefined;

  const buildStatus = (): LocalSyncStatus => {
    const base = {
      activeEpochId,
      conflictCount: conflictItems.length,
      frontiers: oplog.frontiers(),
      headEpochIds,
      laggingWriterCount: laggingWriterItems.length,
      needsEpochMerge,
      pendingDepsCount: 0,
      unreadableCount: unreadableItems.length,
    };
    return phase === 'error'
      ? Object.freeze({
          ...base,
          error: phaseError ?? new Error('LocalSync hydration failed.'),
          phase: 'error' as const,
        })
      : Object.freeze({ ...base, phase });
  };

  let statusSnapshot: LocalSyncStatus = buildStatus();

  const notify = () => {
    statusSnapshot = buildStatus();
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const applyVerifiedHeads = (verified: VerifiedKeyEpochGraph) => {
    activeEpochId = verified.latestEpoch.epochId;
    headEpochIds = Object.freeze(verified.heads.map((h) => h.epochId));
    needsEpochMerge = verified.hasConcurrentHeads;
  };

  const refreshEpochHeads = async () => {
    const currentEpochs = oplog.getEpochs();
    if (currentEpochs.length === 0) return;
    const verified = await verifyKeyEpochGraph(
      currentEpochs,
      options?.e2ee
        ? {
            docId,
            spaceId: options.e2ee.spaceId,
            trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
          }
        : undefined
    );
    if (verified.ok) {
      applyVerifiedHeads(verified);
    }
  };

  const readyPromise = (async () => {
    try {
      await oplog.hydrateFromStorage();
      await refreshEpochHeads();
      phase = 'ready';
      phaseError = undefined;
      notify();
    } catch (error) {
      phase = 'error';
      phaseError = error instanceof Error ? error : new Error(String(error));
      notify();
      throw phaseError;
    }
  })();
  // Prevent unhandled rejection when caller observes phase === 'error' via status() instead of whenReady().
  void readyPromise.catch(() => {});

  const api: LocalSyncApi = {
    compact: async (compactOptions) => {
      await readyPromise;
      const result = await oplog.compact(compactOptions);
      notify();
      return result;
    },
    conflicts: () => [...conflictItems],
    export: async (mode) => {
      await readyPromise;
      return oplog.export(mode);
    },
    flush: async () => {
      await readyPromise;
      await oplog.flush();
      notify();
    },
    frontiers: () => oplog.frontiers(),
    importBatch: async (payloads, importOptions) => {
      await readyPromise;
      const result = await oplog.importBatch(payloads, importOptions);
      if (result.status === 'conflict') {
        conflictItems.push(
          ...(result.conflicts as readonly LocalSyncConflict[])
        );
      }
      notify();
      return result;
    },
    laggingWriters: () => [...laggingWriterItems],
    mergeEpochs: async (mergeOptions) => {
      await readyPromise;
      const currentEpochs = oplog.getEpochs();
      if (!options?.e2ee || currentEpochs.length === 0) return null;
      const verified = await verifyKeyEpochGraph(currentEpochs, {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      });
      if (!verified.ok) return null;
      const parentEpochIds = verified.heads.map((h) => h.epochId);
      const rotated = await rotateKeyEpoch({
        addMembers: mergeOptions?.addMembers,
        adminIdentity: options.e2ee.identity,
        createdAt: mergeOptions?.createdAt,
        parentEpochIds,
        previousEpochs: currentEpochs,
        revokeDeviceIds: mergeOptions?.revokeDeviceIds,
        revokedCutoff: mergeOptions?.revokedCutoff,
        rotateLeafKeys: mergeOptions?.rotateLeafKeys,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
        updateRoles: mergeOptions?.updateRoles,
      });
      const verifiedNext = await oplog.addEpoch(rotated.epochRecord);
      await options.e2ee.relay?.publishEpoch(rotated.epochRecord);
      applyVerifiedHeads(verifiedNext);
      notify();
      return rotated.epochRecord;
    },
    resolveConflicts: (resolutions) => {
      const resolvedKeys = new Set(Object.keys(resolutions));
      for (let i = conflictItems.length - 1; i >= 0; i -= 1) {
        const item = conflictItems[i];
        const id =
          typeof item === 'object' &&
          item !== null &&
          'id' in item &&
          typeof (item as { id?: unknown }).id === 'string'
            ? (item as { id: string }).id
            : String(i);
        if (resolvedKeys.size === 0 || resolvedKeys.has(id)) {
          conflictItems.splice(i, 1);
        }
      }
      notify();
      return Promise.resolve();
    },
    rotateEpoch: async (record) => {
      await readyPromise;
      const verifiedNext = await oplog.addEpoch(record);
      await options?.e2ee?.relay?.publishEpoch(record);
      applyVerifiedHeads(verifiedNext);
      notify();
    },
    status: () => statusSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    unreadable: () => [...unreadableItems],
    versionVector: () => oplog.versionVector(),
    whenReady: () => readyPromise,
  };

  return { api, oplog };
}

function createLocalSyncCapability(
  options?: LocalSyncPluginOptions
): CapabilitySlot<{ readonly oplog: InternalLocalOplog }, LocalSyncApi> {
  return {
    createSessionState: (host) => {
      const { api, oplog } = createDefaultLocalSyncApi(
        options,
        undefined,
        host
      );
      return {
        api,
        onCommit: (commit) => {
          if (commit.meta.origin === 'local-sync:hydrate') return;
          if (commit.docChanged) {
            oplog.recordSessionCommit(host.getValue());
          }
        },
        onDestroy: () => {
          oplog.destroy();
        },
        state: { oplog },
      };
    },
    hookMask: HOOK_ON_COMMIT,
    id: LOCAL_SYNC_CAPABILITY_ID,
    priority: 40,
  };
}

function resolveMountedLocalSyncApi(
  editor: Editor,
  options?: LocalSyncPluginOptions
): LocalSyncApi {
  const mounted = getCapabilityInstance<unknown, LocalSyncApi>(
    editor,
    LOCAL_SYNC_CAPABILITY_ID
  )?.api;
  return mounted ?? createDefaultLocalSyncApi(options, editor).api;
}

const baseLocalSyncPlugin = definePlugin({
  api: ({ editor, options }) =>
    resolveMountedLocalSyncApi(editor, options) as unknown as Record<
      string,
      unknown
    >,
  capabilities: (options) => [createLocalSyncCapability(options)],
  key: 'localSync',
  options: {} as LocalSyncPluginOptions,
});

export function localSync(options: LocalSyncPluginOptions) {
  return baseLocalSyncPlugin.extend({ options });
}

export const LocalSyncPlugin = Object.assign({}, baseLocalSyncPlugin, {
  create: (options: LocalSyncPluginOptions) => localSync(options),
});
