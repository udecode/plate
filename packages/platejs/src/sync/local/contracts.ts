import {
  type CapabilitySlot,
  cloneValue,
  createPortToken,
  definePlugin,
  type DocumentValue,
  type Editor,
  HOOK_ON_COMMIT,
  isSafeObjectKey,
  sameValue,
  type SessionHost,
} from '../../core';
import { buildDocumentDiffSteps } from '../ot-primitives';
import {
  BlindRelayCore,
  createMemoryRelayStore,
  createStorageAdapterRelayStore,
  mapRelayErrorToFailure,
} from './blind-relay-core';
import { UTF8_DECODER, UTF8_ENCODER } from './crypto';
import {
  type BlindRelay,
  type BlindRelayEpochResult,
  type BlindRelayEvent,
  type BlindRelayOptions,
  type BlindRelayPublishResult,
  type BlindRelayTransport,
  decryptEnvelope,
  type DeviceIdentity,
  type E2eeMemberInput,
  type EncryptedEnvelope,
  encryptEnvelope,
  type EnvelopeAuditMetadata,
  evaluateEnvelopeRevocationAccess,
  type KeyEpochId,
  type KeyEpochRecord,
  type LaggingWriterSummary,
  rotateKeyEpoch,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  type UnreadableEnvelope,
  unwrapEpochKey,
  type VerifiedKeyEpochGraph,
  verifyKeyEpochGraph,
  type VerifyKeyEpochGraphResult,
  type VersionVector,
} from './e2ee';
import type { E2eeMemberRole } from './ratchet-geometry';

export * from './e2ee';

/** Strategy for handling concurrent edits when importing offline oplog updates. */
export type ColdMergeStrategy = 'auto' | 'keep-conflicts';

/** Unique identifier for a local-first peer writing to an oplog. */
export type PeerId = string;

/** Globally unique operation identifier pairing a peer ID with a counter. */
export interface OpId {
  readonly counter: number;
  readonly peer: PeerId;
}

/** Causal frontier represented as the set of latest operation IDs. */
export type Frontiers = readonly OpId[];

/** Contiguous range of operation counters authored by a single peer. */
export interface OpSpan {
  readonly end: number;
  readonly peer: PeerId;
  readonly start: number;
}

/** Export format selector for serializing local oplog updates or snapshots. */
export type OplogExportMode =
  | Readonly<{ flushedOnly?: boolean; from?: VersionVector; mode: 'update' }>
  | Readonly<{ mode: 'updates-in-range'; spans: readonly OpSpan[] }>
  | Readonly<{ mode: 'snapshot' }>
  | Readonly<{ frontiers?: Frontiers; mode: 'shallow-snapshot' }>;

/** Policy controlling signature verification when importing local oplog payloads. */
export type OplogSignaturePolicy =
  | 'accept-all'
  | 'require-valid'
  | 'verify-if-present';

/** Options controlling merge strategy, conflict resolutions, and verification during oplog import. */
export interface OplogImportOptions {
  readonly markFlushed?: boolean;
  readonly maskRevoked?: boolean;
  readonly resolutions?: Readonly<Record<string, string>>;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly strategy?: ColdMergeStrategy;
}

/** Outcome returned after importing a batch of local oplog payloads. */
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

/** Options controlling full or shallow compaction of a local oplog. */
export interface OplogCompactOptions {
  readonly frontiers?: Frontiers;
  readonly shallow?: boolean;
}

/** Summary of compacted snapshot keys and pruned chunks from oplog compaction. */
export interface OplogCompactResult {
  readonly frontiers: Frontiers;
  readonly removedKeys: readonly StorageKey[];
  readonly shallow: boolean;
  readonly snapshotKey: StorageKey;
}

/** End-to-end encryption configuration for a local-first oplog or plugin. */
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

/** Configuration options for creating a standalone `LocalOplog` instance. */
export interface CreateLocalOplogOptions {
  readonly compactAfterOps?: number;
  readonly createEditor?: (initialValue?: DocumentValue) => Editor;
  readonly docId: string;
  readonly e2ee?: LocalE2eeConfig;
  readonly editor?: Editor;
  readonly initialValue?: DocumentValue;
  readonly maxChunkBytes?: number;
  readonly mergeStrategy?: ColdMergeStrategy;
  readonly namespace?: string;
  readonly peerId?: PeerId;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly storage?: StorageAdapter;
}

/** Local-first document oplog supporting persistence, compaction, export, and import. */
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
  readonly load: () => Promise<
    | { readonly document: DocumentValue; readonly status: 'loaded' }
    | { readonly status: 'empty' }
  >;
  readonly versionVector: () => VersionVector;
}

/** Membership and key rotation options when merging concurrent E2EE epochs. */
export interface MergeEpochsOptions {
  readonly addMembers?: readonly E2eeMemberInput[];
  readonly createdAt?: number;
  readonly revokeDeviceIds?: readonly string[];
  readonly revokedCutoff?: VersionVector;
  readonly rotateLeafKeys?: Readonly<Record<string, string>>;
  readonly updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
}

/** Reactive status snapshot exposed by the local sync plugin. */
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

/** Configuration options for `localSync` and `LocalSyncPlugin`. */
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

/** Unresolved merge conflict recorded during offline local oplog import. */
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

/** Public editor API exposed by `LocalSyncPlugin` for local-first sync operations. */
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

/** Creates an in-memory `StorageAdapter` for tests and ephemeral local sync. */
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

/** Creates an IndexedDB-backed `StorageAdapter` with automatic in-memory fallback. */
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

/** Options for wrapping a lazily opened `StorageAdapter` with serialized access. */
export interface CoordinatedStorageAdapterOptions {
  readonly coordinator?: unknown;
  readonly namespace?: string;
  readonly openStorage: () => Promise<StorageAdapter> | StorageAdapter;
  readonly [key: string]: unknown;
}

/** Wraps a storage adapter to serialize concurrent read and write operations. */
export function coordinatedStorageAdapter(
  innerOrOptions: CoordinatedStorageAdapterOptions | StorageAdapter,
  _options?: unknown
): StorageAdapter {
  let resolvedInner: Promise<StorageAdapter> | StorageAdapter | null =
    'openStorage' in innerOrOptions &&
    typeof innerOrOptions.openStorage === 'function'
      ? null
      : (innerOrOptions as StorageAdapter);
  const openStorageFn =
    'openStorage' in innerOrOptions &&
    typeof innerOrOptions.openStorage === 'function'
      ? innerOrOptions.openStorage
      : null;

  const getInner = async (): Promise<StorageAdapter> => {
    if (resolvedInner === null) {
      if (!openStorageFn) {
        throw new Error(
          'coordinatedStorageAdapter requires a StorageAdapter or openStorage'
        );
      }
      resolvedInner = Promise.resolve(openStorageFn());
    }
    return resolvedInner;
  };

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
    load: (key) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.load(key);
      }),
    loadRange: (prefix) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.loadRange(prefix);
      }),
    remove: (key) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.remove(key);
      }),
    removeRange: (prefix) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.removeRange(prefix);
      }),
    save: (key, data) =>
      enqueue(async () => {
        const inner = await getInner();
        return inner.save(key, data);
      }),
  };
}

/** Creates an in-process blind relay storing and validating encrypted epochs and envelopes. */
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

/** Creates a scoped in-memory `BlindRelayTransport` backed by a `BlindRelay`. */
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
    if (
      !isSafeObjectKey(peerKey) ||
      typeof seq !== 'number' ||
      !Number.isSafeInteger(seq) ||
      seq < 0
    ) {
      continue;
    }
    const prev = Object.hasOwn(target, peerKey) ? target[peerKey] : 0;
    if (seq > prev) target[peerKey] = seq;
  }
}

function getSafeVvSeq(
  vector: Readonly<Record<string, number>> | undefined,
  peerKey: string
): number {
  if (!vector || !isSafeObjectKey(peerKey) || !Object.hasOwn(vector, peerKey)) {
    return 0;
  }
  const value = vector[peerKey];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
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
  readonly applyResolvedDocument: (nextDoc: DocumentValue) => void;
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
  let baseDoc: DocumentValue = cloneValue(currentDoc);
  let counter = 0;
  let storageSeq = 0;
  let localCommitCount = 0;
  let destroyed = false;
  let isAdopting = false;
  const pendingRelayEnvelopes: EncryptedEnvelope[] = [];
  const drainPendingRelayEnvelopes = async (): Promise<void> => {
    const relay = options.e2ee?.relay;
    if (!relay || pendingRelayEnvelopes.length === 0) return;
    while (pendingRelayEnvelopes.length > 0) {
      if (destroyed) break;
      const next = pendingRelayEnvelopes[0];
      try {
        const res = await relay.publishEnvelope(next);
        if (res && typeof res === 'object' && 'ok' in res && !res.ok) {
          break;
        }
        pendingRelayEnvelopes.shift();
      } catch {
        break;
      }
    }
  };
  const vv: Record<string, number> = {};
  const epochs: KeyEpochRecord[] = options.e2ee
    ? [...options.e2ee.initialEpochs]
    : [];
  const createQueue = () => {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(fn: () => Promise<T>): Promise<T> => {
      const task = tail.then(fn);
      tail = task.then(
        () => undefined,
        () => undefined
      );
      return task;
    };
  };
  const enqueueOp = createQueue();
  const enqueueFlush = createQueue();
  const allocStorageSeq = (): number => {
    storageSeq += 1;
    return storageSeq;
  };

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

  const hasPositiveVvEntry = (
    vector: Readonly<Record<string, number>>
  ): boolean =>
    Object.entries(vector).some(
      ([p, c]) => isSafeObjectKey(p) && typeof c === 'number' && c > 0
    );

  const isConcurrentVv = (
    incomingVv: VersionVector | undefined,
    localVv: Readonly<Record<string, number>>,
    writer?: string,
    writerSeq?: number
  ): boolean => {
    const effectiveIncoming: Record<string, number> = {
      ...incomingVv,
    };
    if (
      writer &&
      isSafeObjectKey(writer) &&
      typeof writerSeq === 'number' &&
      writerSeq > 0
    ) {
      effectiveIncoming[writer] = Math.max(
        getSafeVvSeq(effectiveIncoming, writer),
        writerSeq
      );
    }
    let incomingHasNewer = false;
    let localHasNewer = false;
    for (const [p, c] of Object.entries(effectiveIncoming)) {
      if (!isSafeObjectKey(p) || typeof c !== 'number' || c <= 0) continue;
      if (c > getSafeVvSeq(localVv, p)) {
        incomingHasNewer = true;
        break;
      }
    }
    for (const [p, c] of Object.entries(localVv)) {
      if (!isSafeObjectKey(p) || typeof c !== 'number' || c <= 0) continue;
      if (c > getSafeVvSeq(effectiveIncoming, p)) {
        localHasNewer = true;
        break;
      }
    }
    return incomingHasNewer && localHasNewer;
  };

  const detectConcurrentBlockConflicts = (
    mergeBase: DocumentValue,
    localDoc: DocumentValue,
    remoteDoc: DocumentValue
  ): {
    readonly conflicts: LocalSyncConflict[];
    readonly mergedDoc: DocumentValue;
  } => {
    const baseChildren = mergeBase.children ?? [];
    const localChildren = localDoc.children ?? [];
    const remoteChildren = remoteDoc.children ?? [];
    const getNodeId = (n: unknown): string | null =>
      n &&
      typeof n === 'object' &&
      'id' in n &&
      typeof (n as { readonly id?: unknown }).id === 'string' &&
      (n as { readonly id: string }).id.length > 0
        ? (n as { readonly id: string }).id
        : null;

    const baseById = new Map<string, unknown>();
    for (const b of baseChildren) {
      const id = getNodeId(b);
      if (id) baseById.set(id, b);
    }
    const remoteById = new Map<string, unknown>();
    for (const r of remoteChildren) {
      const id = getNodeId(r);
      if (id) remoteById.set(id, r);
    }

    const conflicts: LocalSyncConflict[] = [];
    const maxLen = Math.max(localChildren.length, remoteChildren.length);
    const mergedChildren: unknown[] = [];

    for (let i = 0; i < maxLen; i += 1) {
      const localNode = localChildren[i];
      const localId = getNodeId(localNode);
      const remoteNode =
        localId && remoteById.has(localId)
          ? remoteById.get(localId)
          : remoteChildren[i];
      const baseNode =
        localId && baseById.has(localId)
          ? baseById.get(localId)
          : baseChildren[i];

      if (sameValue(localNode, remoteNode)) {
        if (localNode !== undefined) mergedChildren.push(cloneValue(localNode));
        continue;
      }
      const localChanged = !sameValue(localNode, baseNode);
      const remoteChanged = !sameValue(remoteNode, baseNode);
      if (localChanged && remoteChanged) {
        const conflictId = `conflict:${i}:${localId ?? i}`;
        conflicts.push({
          base: cloneValue(baseNode),
          branchValue: cloneValue(remoteNode),
          id: conflictId,
          kind: 'text-overlap',
          local: cloneValue(localNode),
          parentValue: cloneValue(localNode),
          path: [i],
          reason: 'Concurrent edits to the same block',
          remote: cloneValue(remoteNode),
        });
        if (localNode !== undefined) mergedChildren.push(cloneValue(localNode));
      } else if (remoteChanged) {
        if (remoteNode !== undefined) {
          mergedChildren.push(cloneValue(remoteNode));
        }
      } else if (localNode !== undefined) {
        mergedChildren.push(cloneValue(localNode));
      }
    }

    return {
      conflicts,
      mergedDoc: {
        ...localDoc,
        children:
          mergedChildren.length > 0
            ? (mergedChildren as DocumentValue['children'])
            : localDoc.children,
      },
    };
  };

  const isStrictlyDominatedBy = (
    incomingVv: VersionVector | undefined,
    localVv: Readonly<Record<string, number>>
  ): boolean => {
    if (!incomingVv) return false;
    const localEntries = Object.entries(localVv).filter(
      ([p, c]) => isSafeObjectKey(p) && typeof c === 'number' && c > 0
    );
    if (localEntries.length === 0) return false;
    for (const [p, c] of Object.entries(incomingVv)) {
      if (!isSafeObjectKey(p)) continue;
      if (typeof c !== 'number' || !Number.isFinite(c) || c < 0) return false;
      if (c > getSafeVvSeq(localVv, p)) return false;
    }
    return localEntries.some(([p, c]) => c > getSafeVvSeq(incomingVv, p));
  };

  const isDominatedOrEqualBy = (
    incomingVv: VersionVector | undefined,
    localVv: Readonly<Record<string, number>>
  ): boolean => {
    if (!incomingVv) return false;
    let hasIncoming = false;
    for (const [p, c] of Object.entries(incomingVv)) {
      if (!isSafeObjectKey(p)) continue;
      if (typeof c !== 'number' || !Number.isFinite(c) || c < 0) return false;
      if (c > 0) hasIncoming = true;
      if (c > getSafeVvSeq(localVv, p)) return false;
    }
    return hasIncoming || hasPositiveVvEntry(localVv);
  };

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
        frameKind?: 'snapshot' | 'update';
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
    activeVv: Readonly<Record<string, number>>,
    e2eeWriterDeviceId?: string,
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
      if (e2eeWriterDeviceId !== undefined) {
        if (parsed.peer !== e2eeWriterDeviceId) {
          return {
            message:
              'E2EE oplog frame peer does not match verified writerDeviceId.',
            ok: false,
          };
        }
        if (
          typeof parsed.seq !== 'number' ||
          !Number.isSafeInteger(parsed.seq) ||
          parsed.seq < 0
        ) {
          return {
            message: 'E2EE oplog frame has invalid seq counter.',
            ok: false,
          };
        }
      }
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
        const seenSeq = getSafeVvSeq(activeVv, writerDeviceId);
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
            } else if (vvSeq > getSafeVvSeq(activeVv, vvPeer)) {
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
                : f.counter > getSafeVvSeq(activeVv, f.peer)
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
          frameKind: parsed.kind,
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
        frameKind: parsed.kind,
        ok: true,
        peer: typeof parsed.peer === 'string' ? parsed.peer : undefined,
        seq:
          typeof parsed.seq === 'number' &&
          Number.isSafeInteger(parsed.seq) &&
          parsed.seq >= 0
            ? parsed.seq
            : undefined,
        versionVector: parsed.versionVector,
        ...(e2eeWriterDeviceId !== undefined
          ? { writerDeviceId: e2eeWriterDeviceId }
          : {}),
      };
    }

    if (e2eeWriterDeviceId !== undefined) {
      return {
        message: 'E2EE oplog payload must be a structured oplog frame.',
        ok: false,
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
    payload: Uint8Array,
    activeVv: Readonly<Record<string, number>> = vv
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
      return decodePlaintextObject(
        innerParsed,
        activeVv,
        parsed.writerDeviceId,
        decrypted.revokedCutoff
          ? {
              cutoff: decrypted.revokedCutoff,
              writerDeviceId: parsed.writerDeviceId,
            }
          : undefined
      );
    }

    if (isEncryptedEnvelopeLike(parsed)) {
      return {
        message: 'Received encrypted oplog envelope without E2EE config.',
        ok: false,
      };
    }

    return decodePlaintextObject(parsed, activeVv);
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

  const rollbackWrittenKeys = async (
    writtenKeys: readonly StorageKey[]
  ): Promise<void> => {
    for (let i = writtenKeys.length - 1; i >= 0; i -= 1) {
      try {
        await storage.remove(writtenKeys[i]);
      } catch {
        // Best-effort rollback of keys written before failure or destroy.
      }
    }
  };

  const commitStagedDoc = (
    targetDoc: DocumentValue,
    commitsAtStart: number
  ): void => {
    if (localCommitCount === commitsAtStart) {
      currentDoc = targetDoc;
      adoptIntoMountedSession(currentDoc);
    } else {
      const live = readLiveDoc();
      if (live) currentDoc = cloneValue(live);
    }
  };

  const makeNoopImportResult = (): OplogImportResult => ({
    document: currentDoc,
    frontiers: buildFrontiers(),
    pendingCount: 0,
    status: 'noop',
    versionVector: { ...vv },
  });

  type DecodedFrameSuccess = Extract<
    DecodedPayloadResult,
    { readonly ok: true }
  >;

  const reduceDecodedFrame = (
    decoded: DecodedFrameSuccess,
    mode: 'hydrate' | 'import',
    stagedVv: Record<string, number>,
    deltaVv: Record<string, number>,
    getCounter: () => number,
    setCounter: (next: number) => void
  ):
    | Readonly<{ readonly kind: 'reject'; readonly message: string }>
    | Readonly<{ readonly kind: 'skip' }>
    | Readonly<{
        readonly doc?: DocumentValue;
        readonly kind: 'apply';
        readonly reencodePlaintext?: boolean;
        readonly writePeer: string;
      }> => {
    const bumpVv = (key: string, nextSeq: number) => {
      if (!isSafeObjectKey(key) || nextSeq <= 0) return;
      const merged = Math.max(getSafeVvSeq(stagedVv, key), nextSeq);
      stagedVv[key] = merged;
      deltaVv[key] = Math.max(getSafeVvSeq(deltaVv, key), merged);
    };
    const mergeIncomingVv = (incoming?: VersionVector) => {
      mergeVersionVectors(stagedVv, incoming);
      mergeVersionVectors(deltaVv, incoming);
    };

    const writer = decoded.writerDeviceId ?? decoded.peer;
    if (decoded.isRevokedCutoff && writer) {
      const seq = decoded.seq ?? 0;
      if (seq <= getSafeVvSeq(stagedVv, writer)) {
        return mode === 'import'
          ? {
              kind: 'reject',
              message:
                'Rejected replayed revoked writer payload in importBatch.',
            }
          : { kind: 'skip' };
      }
      const hasOtherCommits =
        localCommitCount > 0 ||
        Object.entries(stagedVv).some(([p, c]) => p !== writer && c > 0);
      bumpVv(writer, seq);
      if (writer === peer && seq > getCounter()) setCounter(seq);
      return {
        ...(hasOtherCommits ? {} : { doc: decoded.doc }),
        kind: 'apply',
        writePeer: writer,
      };
    }

    const incomingVv = decoded.versionVector;
    if (options.e2ee && decoded.writerDeviceId) {
      const verifiedWriter = decoded.writerDeviceId;
      const writerSeq = Math.max(
        decoded.seq ?? 0,
        getSafeVvSeq(incomingVv, verifiedWriter)
      );
      const localWriterSeq = getSafeVvSeq(stagedVv, verifiedWriter);
      const zeroDominated =
        writerSeq === 0 && (localWriterSeq > 0 || hasPositiveVvEntry(stagedVv));

      if (mode === 'import') {
        if (
          (writerSeq > 0 && writerSeq <= localWriterSeq) ||
          zeroDominated ||
          (writerSeq === 0 && isDominatedOrEqualBy(incomingVv, stagedVv))
        ) {
          return { kind: 'skip' };
        }
        bumpVv(verifiedWriter, writerSeq > 0 ? writerSeq : 1);
        if (verifiedWriter === peer && writerSeq > getCounter()) {
          setCounter(writerSeq);
        }
        return { doc: decoded.doc, kind: 'apply', writePeer: verifiedWriter };
      }

      if (verifiedWriter === peer) {
        const updateDoc =
          !zeroDominated && !isStrictlyDominatedBy(incomingVv, stagedVv);
        if (decoded.frameKind === 'snapshot') mergeIncomingVv(incomingVv);
        bumpVv(peer, writerSeq);
        const peerSeq = getSafeVvSeq(stagedVv, peer);
        if (peerSeq > getCounter()) setCounter(peerSeq);
        return {
          ...(updateDoc ? { doc: decoded.doc } : {}),
          kind: 'apply',
          writePeer: verifiedWriter,
        };
      }
      const dominated =
        (writerSeq > 0 && writerSeq <= localWriterSeq) || zeroDominated;
      bumpVv(verifiedWriter, writerSeq > 0 ? writerSeq : 1);
      return {
        ...(dominated ? {} : { doc: decoded.doc }),
        kind: 'apply',
        writePeer: verifiedWriter,
      };
    }

    if (mode === 'import') {
      if (
        isDominatedOrEqualBy(incomingVv, stagedVv) ||
        (decoded.seq === 0 && hasPositiveVvEntry(stagedVv))
      ) {
        return { kind: 'skip' };
      }
      const nextCounter = Math.max(getCounter() + 1, decoded.seq ?? 0);
      setCounter(nextCounter);
      bumpVv(peer, nextCounter);
      mergeIncomingVv(incomingVv);
      return {
        doc: decoded.doc,
        kind: 'apply',
        reencodePlaintext: true,
        writePeer: peer,
      };
    }

    const dominated =
      isStrictlyDominatedBy(incomingVv, stagedVv) ||
      (decoded.seq === 0 && hasPositiveVvEntry(stagedVv));
    if (writer !== undefined && decoded.seq !== undefined) {
      bumpVv(writer, decoded.seq);
    }
    if (
      decoded.seq !== undefined &&
      (writer === undefined || writer === peer) &&
      decoded.seq > getCounter()
    ) {
      setCounter(decoded.seq);
    }
    mergeIncomingVv(incomingVv);
    const peerSeq = getSafeVvSeq(stagedVv, peer);
    if (peerSeq > getCounter()) setCounter(peerSeq);
    return {
      ...(dominated ? {} : { doc: decoded.doc }),
      kind: 'apply',
      writePeer: peer,
    };
  };

  const hydrateFromStorageCore = (): Promise<
    | { readonly document: DocumentValue; readonly hydrated: true }
    | { readonly hydrated: false }
  > =>
    enqueueOp(async () => {
      if (destroyed) return { hydrated: false as const };
      const commitsAtStart = localCommitCount;
      const [snap, opChunks] = await Promise.all([
        storage.load(snapshotKey),
        storage.loadRange(opsPrefix),
      ]);
      if (destroyed) return { hydrated: false as const };
      const sortedOps = sortOpChunks(opChunks);
      for (const chunk of sortedOps) {
        const chunkSeq = extractOpChunkSeq(chunk);
        if (chunkSeq > storageSeq) storageSeq = chunkSeq;
      }
      const payloads: Uint8Array[] = [];
      if (snap) payloads.push(snap);
      for (const chunk of sortedOps) payloads.push(chunk.data);
      if (payloads.length === 0) return { hydrated: false as const };

      const stagedVv: Record<string, number> = { ...vv };
      const deltaVv: Record<string, number> = {};
      let stagedCounter = counter;
      let hydrated = false;
      let loadedDoc: DocumentValue | null = null;
      for (const payload of payloads) {
        const decoded = await decodePayloadBytes(payload, stagedVv);
        if (destroyed) return { hydrated: false as const };
        if (!decoded.ok) continue;
        const outcome = reduceDecodedFrame(
          decoded,
          'hydrate',
          stagedVv,
          deltaVv,
          () => stagedCounter,
          (next) => {
            stagedCounter = next;
          }
        );
        if (outcome.kind !== 'apply') continue;
        if (outcome.doc) loadedDoc = outcome.doc;
        hydrated = true;
      }
      if (destroyed) return { hydrated: false as const };
      mergeVersionVectors(vv, deltaVv);
      counter = Math.max(counter, stagedCounter);
      if (hydrated && loadedDoc) {
        commitStagedDoc(loadedDoc, commitsAtStart);
        baseDoc = cloneValue(currentDoc);
      }
      return hydrated
        ? { document: cloneValue(currentDoc), hydrated: true as const }
        : { hydrated: false as const };
    });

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
    applyResolvedDocument: (nextDoc) => {
      if (destroyed) return;
      const cloned = cloneValue(nextDoc);
      currentDoc = cloned;
      baseDoc = cloneValue(cloned);
      adoptIntoMountedSession(cloned);
      counter = Math.max(counter, getSafeVvSeq(vv, peer)) + 1;
      localCommitCount += 1;
      vv[peer] = Math.max(getSafeVvSeq(vv, peer), counter);
    },
    compact: (compactOptions) =>
      enqueueOp(async () => {
        const result = (removedKeys: StorageKey[] = []) => ({
          frontiers: buildFrontiers(),
          removedKeys,
          shallow: compactOptions?.shallow ?? false,
          snapshotKey,
        });
        if (destroyed) return result();
        const live = readLiveDoc();
        if (live) currentDoc = cloneValue(live);
        const [existingOps, snapBytes] = await Promise.all([
          storage.loadRange(opsPrefix),
          encodeFrameBytes('snapshot'),
        ]);
        if (destroyed) return result();
        await storage.save(snapshotKey, snapBytes);
        if (destroyed) return result();
        const removedKeys: StorageKey[] = [];
        for (const chunk of existingOps) {
          if (destroyed) break;
          await storage.remove(chunk.key);
          removedKeys.push(chunk.key);
        }
        return result(removedKeys);
      }),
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
    flush: () =>
      enqueueFlush(async () => {
        if (destroyed) return;
        const commitsAtStart = localCommitCount;
        const live = readLiveDoc();
        const nextDoc = live ? cloneValue(live) : currentDoc;
        const nextCounter = Math.max(counter, getSafeVvSeq(vv, peer)) + 1;
        const nextVv: Record<string, number> = {
          ...vv,
          [peer]: nextCounter,
        };
        const bytes = await encodeFrameBytes('update', {
          counter: nextCounter,
          doc: nextDoc,
          vv: nextVv,
        });
        if (destroyed) return;
        const nextStorageSeq = allocStorageSeq();
        await storage.save(
          [...opsPrefix, formatOpKeySegment(peer, nextStorageSeq)],
          bytes
        );
        if (destroyed) return;
        if (localCommitCount === commitsAtStart) {
          currentDoc = nextDoc;
        }
        counter = Math.max(counter, nextCounter);
        vv[peer] = Math.max(getSafeVvSeq(vv, peer), nextCounter);
        if (options.e2ee?.relay) {
          try {
            const parsed: unknown = JSON.parse(UTF8_DECODER.decode(bytes));
            if (isEncryptedEnvelopeLike(parsed)) {
              pendingRelayEnvelopes.push(parsed);
            }
          } catch {
            // Non-JSON payload; nothing to publish to blind relay.
          }
          await drainPendingRelayEnvelopes();
        }
      }),
    frontiers: () => buildFrontiers(),
    getEpochs: () => [...epochs],
    hydrateFromStorage: async () => {
      const res = await hydrateFromStorageCore();
      return res.hydrated;
    },
    importBatch: (payloads, importOptions) =>
      enqueueOp(async () => {
        if (destroyed) return makeNoopImportResult();
        const strategy: ColdMergeStrategy =
          importOptions?.strategy ?? options.mergeStrategy ?? 'auto';
        const commitsAtStart = localCommitCount;
        const liveAtStart = readLiveDoc();
        const localDocSnapshot = liveAtStart
          ? cloneValue(liveAtStart)
          : cloneValue(currentDoc);
        const stagedVv: Record<string, number> = { ...vv };
        const deltaVv: Record<string, number> = {};
        let stagedDoc = localDocSnapshot;
        let stagedCounter = counter;
        let stagedDocUpdated = false;
        let sawConcurrentFrame = false;
        let appliedCount = 0;
        const plannedWrites: Array<{
          readonly bytes: Uint8Array;
          readonly writePeer: string;
        }> = [];

        // Validate and decode the entire batch before touching storage or live state.
        for (const payload of payloads) {
          const decoded = await decodePayloadBytes(payload, stagedVv);
          if (destroyed) return makeNoopImportResult();
          if (!decoded.ok) {
            return {
              message: decoded.message,
              status: 'invalid' as const,
            };
          }
          const preFrameVv: Record<string, number> = { ...stagedVv };
          const frameWriter = decoded.writerDeviceId ?? decoded.peer;
          const frameSeq = Math.max(
            decoded.seq ?? 0,
            frameWriter ? getSafeVvSeq(decoded.versionVector, frameWriter) : 0
          );
          const outcome = reduceDecodedFrame(
            decoded,
            'import',
            stagedVv,
            deltaVv,
            () => stagedCounter,
            (next) => {
              stagedCounter = next;
            }
          );
          if (outcome.kind === 'reject') {
            return {
              message: outcome.message,
              status: 'invalid' as const,
            };
          }
          if (outcome.kind === 'skip') continue;

          if (
            isConcurrentVv(
              decoded.versionVector,
              preFrameVv,
              frameWriter,
              frameSeq
            )
          ) {
            sawConcurrentFrame = true;
          }

          const bytesToSave = outcome.reencodePlaintext
            ? await encodeFrameBytes('update', {
                counter: stagedCounter,
                doc: decoded.doc,
                vv: stagedVv,
              })
            : payload;
          if (destroyed) return makeNoopImportResult();
          plannedWrites.push({
            bytes: bytesToSave,
            writePeer: outcome.writePeer,
          });
          if (outcome.doc) {
            stagedDoc = outcome.doc;
            stagedDocUpdated = true;
          }
          appliedCount += 1;
        }

        if (destroyed) return makeNoopImportResult();

        if (plannedWrites.length > 0) {
          const writtenKeys: StorageKey[] = [];
          try {
            for (const write of plannedWrites) {
              if (destroyed) {
                await rollbackWrittenKeys(writtenKeys);
                return makeNoopImportResult();
              }
              const key: StorageKey = [
                ...opsPrefix,
                formatOpKeySegment(write.writePeer, allocStorageSeq()),
              ];
              await storage.save(key, write.bytes);
              writtenKeys.push(key);
            }
          } catch (error) {
            await rollbackWrittenKeys(writtenKeys);
            throw error;
          }
          if (destroyed) {
            await rollbackWrittenKeys(writtenKeys);
            return makeNoopImportResult();
          }
        }

        mergeVersionVectors(vv, deltaVv);
        counter = Math.max(counter, stagedCounter);

        if (
          stagedDocUpdated &&
          sawConcurrentFrame &&
          strategy === 'keep-conflicts'
        ) {
          const { conflicts, mergedDoc } = detectConcurrentBlockConflicts(
            baseDoc,
            localDocSnapshot,
            stagedDoc
          );
          if (conflicts.length > 0) {
            currentDoc = localDocSnapshot;
            return {
              conflicts,
              document: currentDoc,
              frontiers: buildFrontiers(),
              mergeBase: cloneValue(baseDoc),
              pendingCount: 0,
              remoteDocument: cloneValue(stagedDoc),
              status: 'conflict' as const,
              versionVector: { ...vv },
            };
          }
          commitStagedDoc(mergedDoc, commitsAtStart);
          baseDoc = cloneValue(currentDoc);
        } else if (stagedDocUpdated) {
          commitStagedDoc(stagedDoc, commitsAtStart);
          baseDoc = cloneValue(currentDoc);
        }

        if (appliedCount === 0) {
          return makeNoopImportResult();
        }
        return {
          appliedCount,
          document: currentDoc,
          frontiers: buildFrontiers(),
          pendingCount: 0,
          status: 'imported' as const,
          versionVector: { ...vv },
        };
      }),
    load: async () => {
      const res = await hydrateFromStorageCore();
      return res.hydrated
        ? { document: res.document, status: 'loaded' as const }
        : { status: 'empty' as const };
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

/** Creates a standalone `LocalOplog` instance for a document. */
export function createLocalOplog(options: CreateLocalOplogOptions): LocalOplog {
  return createInternalLocalOplog(options);
}

/** Unique symbol identifying the local-sync capability on an editor. */
export const LOCAL_SYNC_CAPABILITY_ID = Symbol.for('platejs.vnext.localSync');
/** Internal editor port token exposing the local-sync API. */
export const LOCAL_SYNC_INTERNAL_PORT = createPortToken<LocalSyncApi>(
  'LocalSyncInternalPort'
);

function createDefaultLocalSyncApi(
  options?: LocalSyncPluginOptions,
  editor?: Editor,
  host?: SessionHost
): {
  readonly api: LocalSyncApi;
  readonly destroy: () => void;
  readonly oplog: InternalLocalOplog;
} {
  const storage = options?.storage ?? memoryStorageAdapter();
  const docId = options?.docId ?? 'doc';
  const ns = options?.namespace ?? 'oplog';
  const oplog = createInternalLocalOplog(
    {
      compactAfterOps: options?.compactAfterOps,
      docId,
      e2ee: options?.e2ee,
      editor,
      mergeStrategy: options?.mergeStrategy,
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

  let destroyed = false;
  let activeEpochId: KeyEpochId | null =
    oplog.getEpochs().at(-1)?.epochId ?? null;
  let headEpochIds: readonly KeyEpochId[] = activeEpochId
    ? Object.freeze([activeEpochId])
    : Object.freeze([]);
  let needsEpochMerge = false;
  let phase: 'error' | 'hydrating' | 'ready' = 'hydrating';
  let phaseError: Error | undefined;
  const seenRelayEnvelopeIds = new Set<string>();
  let relayQueueTail: Promise<unknown> = Promise.resolve();
  const enqueueRelay = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = relayQueueTail.then(fn);
    relayQueueTail = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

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
    if (destroyed) return;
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

  const importBatchCore = async (
    payloads: readonly Uint8Array[],
    importOptions?: OplogImportOptions
  ): Promise<OplogImportResult> => {
    const result = await oplog.importBatch(payloads, importOptions);
    if (destroyed) return result;
    if (result.status === 'conflict') {
      for (const incoming of result.conflicts as readonly LocalSyncConflict[]) {
        const existingIdx = conflictItems.findIndex(
          (c) => c.id === incoming.id
        );
        if (existingIdx !== -1) {
          conflictItems[existingIdx] = incoming;
        } else {
          conflictItems.push(incoming);
        }
      }
    }
    notify();
    return result;
  };

  const ingestRelayEpochs = async (
    remoteEpochs: readonly KeyEpochRecord[]
  ): Promise<boolean> => {
    if (destroyed || remoteEpochs.length === 0) return false;
    const known = new Set(oplog.getEpochs().map((e) => e.epochId));
    const pending = remoteEpochs.filter((record) => !known.has(record.epochId));
    let addedAny = false;
    while (pending.length > 0) {
      if (destroyed) break;
      let progressed = false;
      for (let i = 0; i < pending.length; i += 1) {
        const record = pending[i];
        try {
          const verified = await oplog.addEpoch(record);
          if (destroyed) return addedAny;
          applyVerifiedHeads(verified);
          known.add(record.epochId);
          pending.splice(i, 1);
          i -= 1;
          progressed = true;
          addedAny = true;
        } catch {
          // Parent epoch may appear later in the list; retry on next pass.
        }
      }
      if (!progressed) break;
    }
    if (addedAny) notify();
    return addedAny;
  };

  const ingestRelayEnvelope = async (
    envelope: EncryptedEnvelope,
    id: string
  ): Promise<void> => {
    if (destroyed || seenRelayEnvelopeIds.has(id)) return;
    const bytes = UTF8_ENCODER.encode(JSON.stringify(envelope));
    const result = await importBatchCore([bytes]);
    if (destroyed) return;
    if (result.status !== 'invalid') {
      seenRelayEnvelopeIds.add(id);
    }
  };

  const pullFromRelayCore = async (): Promise<void> => {
    const relay = options?.e2ee?.relay;
    if (!relay || destroyed) return;
    try {
      const remoteEpochs = await relay.listEpochs();
      if (destroyed) return;
      await ingestRelayEpochs(remoteEpochs);
      if (destroyed) return;
      let cursor: string | undefined;
      do {
        const page = await relay.listEnvelopes(cursor ? { cursor } : undefined);
        if (destroyed) return;
        for (const item of page.envelopes) {
          if (destroyed) return;
          if (seenRelayEnvelopeIds.has(item.id)) continue;
          await ingestRelayEnvelope(item.envelope, item.id);
        }
        cursor = page.nextCursor ?? undefined;
        if (destroyed) break;
      } while (cursor);
    } catch {
      // Relay transport may be temporarily offline; next flush or live event will catch up.
    }
  };

  const pullFromRelay = (): Promise<void> => enqueueRelay(pullFromRelayCore);

  const relayUnsub = options?.e2ee?.relay?.subscribe((event) => {
    if (destroyed) return;
    if (event.type === 'epoch') {
      void enqueueRelay(async () => {
        await readyPromise.catch(() => {});
        if (destroyed) return;
        const added = await ingestRelayEpochs([event.record]);
        if (!added && !destroyed) {
          await pullFromRelayCore();
        }
      });
    } else if (event.type === 'envelope') {
      const ownDeviceId = options.e2ee?.identity.deviceId;
      if (
        ownDeviceId !== undefined &&
        event.envelope.writerDeviceId === ownDeviceId
      ) {
        seenRelayEnvelopeIds.add(event.id);
        return;
      }
      void enqueueRelay(async () => {
        await readyPromise.catch(() => {});
        if (destroyed) return;
        await ingestRelayEnvelope(event.envelope, event.id);
      });
    }
  });

  const readyPromise = (async () => {
    try {
      await oplog.hydrateFromStorage();
      await refreshEpochHeads();
      await pullFromRelayCore();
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
      await pullFromRelay();
      notify();
    },
    frontiers: () => oplog.frontiers(),
    importBatch: async (payloads, importOptions) => {
      await readyPromise;
      return importBatchCore(payloads, importOptions);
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
    resolveConflicts: async (resolutions) => {
      await readyPromise;
      const resolvedKeys = new Set(Object.keys(resolutions));
      const baseValue = cloneValue(
        host ? host.getValue() : (editor?.read.value() ?? oplog.document())
      );
      const nextChildren = [...baseValue.children];
      let touched = false;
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
          const choice = resolutions[id];
          const chosenValue =
            choice === 'branch' || choice === 'remote'
              ? (item.branchValue ?? item.remote)
              : (item.parentValue ?? item.local);
          const blockIdx = item.path?.[0];
          if (typeof blockIdx === 'number' && blockIdx >= 0) {
            if (chosenValue === undefined) {
              if (blockIdx < nextChildren.length) {
                nextChildren.splice(blockIdx, 1);
                touched = true;
              }
            } else {
              nextChildren[blockIdx] = cloneValue(
                chosenValue as DocumentValue['children'][number]
              );
              touched = true;
            }
          }
          conflictItems.splice(i, 1);
        }
      }
      const nextDoc: DocumentValue = {
        ...baseValue,
        children:
          nextChildren.length > 0
            ? nextChildren
            : [{ children: [{ text: '' }], type: 'paragraph' }],
      };
      if (touched || resolvedKeys.size > 0) {
        oplog.applyResolvedDocument(nextDoc);
        await oplog.flush();
      }
      notify();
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

  const destroy = () => {
    destroyed = true;
    relayUnsub?.();
    oplog.destroy();
  };

  return { api, destroy, oplog };
}

function createLocalSyncCapability(
  options?: LocalSyncPluginOptions
): CapabilitySlot<{ readonly oplog: InternalLocalOplog }, LocalSyncApi> {
  return {
    createSessionState: (host) => {
      const { api, destroy, oplog } = createDefaultLocalSyncApi(
        options,
        undefined,
        host
      );
      host.registerPort(LOCAL_SYNC_INTERNAL_PORT, api);
      return {
        api,
        onCommit: (commit) => {
          if (commit.meta.origin === 'local-sync:hydrate') return;
          if (commit.docChanged) {
            oplog.recordSessionCommit(host.getValue());
          }
        },
        onDestroy: () => {
          destroy();
        },
        state: { oplog },
      };
    },
    hookMask: HOOK_ON_COMMIT,
    id: LOCAL_SYNC_CAPABILITY_ID,
    priority: 40,
  };
}

function createDynamicLocalSyncApi(
  editor: Editor,
  options?: LocalSyncPluginOptions
): LocalSyncApi {
  let fallback: LocalSyncApi | null = null;
  const listeners = new Set<() => void>();
  let boundApi: LocalSyncApi | null = null;
  let boundUnsub: (() => void) | null = null;
  let editorSwapUnsub: (() => void) | null = null;

  const notifyAll = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const rebindSubscription = (active: LocalSyncApi) => {
    if (listeners.size === 0) {
      boundUnsub?.();
      boundUnsub = null;
      boundApi = null;
      editorSwapUnsub?.();
      editorSwapUnsub = null;
      return;
    }
    if (active !== boundApi) {
      boundUnsub?.();
      boundApi = active;
      boundUnsub = active.subscribe(notifyAll);
    }
  };

  const getActive = (): LocalSyncApi => {
    const mounted = editor.getPort(LOCAL_SYNC_INTERNAL_PORT);
    const active =
      mounted ?? (fallback ??= createDefaultLocalSyncApi(options, editor).api);
    if (listeners.size > 0 && active !== boundApi) {
      rebindSubscription(active);
    }
    return active;
  };
  return {
    compact: (compactOptions) => getActive().compact(compactOptions),
    conflicts: () => getActive().conflicts(),
    export: (mode) => getActive().export(mode),
    flush: () => getActive().flush(),
    frontiers: () => getActive().frontiers(),
    importBatch: (payloads, importOptions) =>
      getActive().importBatch(payloads, importOptions),
    laggingWriters: () => getActive().laggingWriters(),
    mergeEpochs: (mergeOptions) => getActive().mergeEpochs(mergeOptions),
    resolveConflicts: (resolutions) =>
      getActive().resolveConflicts(resolutions),
    rotateEpoch: (record) => getActive().rotateEpoch(record),
    status: () => getActive().status(),
    subscribe: (listener) => {
      listeners.add(listener);
      rebindSubscription(getActive());
      if (!editorSwapUnsub) {
        editorSwapUnsub = editor.subscribe((commit) => {
          if (commit.sessionSwapped) {
            rebindSubscription(getActive());
          }
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          boundUnsub?.();
          boundUnsub = null;
          boundApi = null;
          editorSwapUnsub?.();
          editorSwapUnsub = null;
        }
      };
    },
    unreadable: () => getActive().unreadable(),
    versionVector: () => getActive().versionVector(),
    whenReady: () => getActive().whenReady(),
  };
}

const baseLocalSyncPlugin = definePlugin({
  api: ({ editor, options }) =>
    createDynamicLocalSyncApi(editor, options) as unknown as Record<
      string,
      unknown
    >,
  capabilities: (options) => [createLocalSyncCapability(options)],
  key: 'localSync',
  options: {} as LocalSyncPluginOptions,
});

/** Configures and returns the Plate local-first sync plugin. */
export function localSync(options: LocalSyncPluginOptions) {
  return baseLocalSyncPlugin.extend({ options });
}

/** Frozen Plate local-sync plugin bundle with `base` and `create` helpers. */
export const LocalSyncPlugin = Object.freeze({
  ...baseLocalSyncPlugin,
  base: baseLocalSyncPlugin,
  create: (options: LocalSyncPluginOptions) => localSync(options),
});
