import { cloneValue, type DocumentValue, sameValue } from '../../core';
import { cloneDocument } from '../../core/clone';
import type { PersistedClientSyncState } from '../index';
import { isEncryptedEnvelope, type WireEnvelopeV4 } from '../wire';
import {
  diffDocumentsToSteps,
  type EgWalkerBaseAnchor,
  EgWalkerBranchSession,
  type EgWalkerMergeOptions,
  type EgWalkerMergeResult,
  type SerializedEgWalkerDag,
} from './eg-walker';

export {
  type CausalAuthorityResolution,
  resolveCausalAuthorityDag,
} from './authority-dag';
export {
  type ColdMergeStrategy,
  createBlindRelay,
  createLocalOplog,
  type CreateLocalOplogOptions,
  type Frontiers,
  LOCAL_SYNC_INTERNAL_PORT,
  type LocalE2eeConfig,
  type LocalOplog,
  type LocalSyncApi,
  type LocalSyncConflict,
  LocalSyncError,
  LocalSyncPlugin,
  type LocalSyncPluginOptions,
  type LocalSyncStatus,
  loopbackBlindRelayTransport,
  type MergeEpochsOptions,
  type OpId,
  type OplogCompactOptions,
  type OplogCompactResult,
  type OplogExportMode,
  type OplogImportOptions,
  type OplogImportResult,
  type OplogSignaturePolicy,
  type OpSpan,
  type PeerId,
} from './contracts';
export {
  type AeadEnvelopePayload,
  createEpochAeadCipher,
  decryptAeadPayload,
  deriveX25519KeyPairFromSecret,
  encryptAeadPayload,
  fromBase64Url,
  generateEd25519KeyPair,
  toBase64Url,
} from './crypto';
export {
  type BlindRelay,
  type BlindRelayEnvelopePage,
  type BlindRelayEpochResult,
  type BlindRelayEvent,
  type BlindRelayOptions,
  type BlindRelayPublishResult,
  type BlindRelayTransport,
  createGenesisKeyEpoch,
  decryptEnvelope,
  type DeviceIdentity,
  type DevicePublicIdentity,
  type E2eeEpochMember,
  type E2eeMemberInput,
  type EncryptedEnvelope,
  type EncryptedEnvelopeV1,
  type EncryptedEnvelopeV2,
  encryptEnvelope,
  type EnvelopeAuditMetadata,
  type EnvelopeKind,
  type EnvelopeLagStatus,
  type EpochConflictResolution,
  generateDeviceIdentity,
  type KeyEpochId,
  type KeyEpochRecord,
  type KeyEpochResult,
  type LaggingWriterSummary,
  type RatchetTreePathEntry,
  type RatchetTreeUpdate,
  type RelayBaseVersionAnchor,
  rotateKeyEpoch,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  type TreePathCiphertext,
  type UnreadableEnvelope,
  type UnreadableEnvelopeReason,
  unwrapEpochKey,
  type VerifiedKeyEpochGraph,
  verifyKeyEpochGraph,
  type VerifyKeyEpochGraphResult,
  type VersionVector,
} from './e2ee';
export {
  createEd25519EgWalkerSigner,
  createEd25519EgWalkerVerifier,
  type EgWalkerBaseAnchor,
  type EgWalkerBranchOptions,
  EgWalkerBranchSession,
  type EgWalkerEventId,
  type EgWalkerEventSpan,
  type EgWalkerMemoryStats,
  type EgWalkerMergeOptions,
  type EgWalkerMergeResult,
  type EgWalkerSigner,
  type EgWalkerSpanOpMeta,
  type EgWalkerUndoProvenanceRemap,
  type EgWalkerVerifier,
  replayEgWalkerDag,
  type SerializedEgWalkerDag,
} from './eg-walker';
export {
  computeMembersHash,
  type E2eeMemberRole,
  type EpochMembershipOp,
  isPowerOfTwo,
  nextPowerOfTwo,
  type RatchetConflictResolution,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetInternalNode,
  type RatchetMemberInput,
  type RatchetPathCiphertext,
  type RatchetPathEntry,
  type RatchetTreeUpdatePayload,
  type ReconstructedRatchetTree,
  signRatchetEpoch,
  sortMembershipOps,
} from './ratchet-geometry';
export {
  buildRatchetTreeUpdate,
  verifyAndApplyRatchetTreeUpdate,
} from './ratchet-tree';
export { unwrapRatchetEpochKey } from './ratchet-unwrap';
export {
  coordinatedStorageAdapter,
  type CoordinatedStorageAdapterOptions,
  indexedDbStorageAdapter,
  memoryStorageAdapter,
} from './storage-adapters';

/** In-process publish-subscribe channel for exchanging wire envelopes within a room. */
export interface LocalSyncChannel {
  readonly close: () => void;
  readonly post: (envelope: WireEnvelopeV4) => void;
  readonly subscribe: (
    listener: (envelope: WireEnvelopeV4) => void
  ) => () => void;
}

/** Storage adapter contract compatible with IndexedDB, SQLite, OPFS, and memory KV backends. */
export interface LocalSyncStorageAdapter {
  readonly delete: (key: string) => Promise<void>;
  readonly get: (key: string) => Promise<string | null>;
  readonly put: (key: string, value: string) => Promise<void>;
}

/** Versioned snapshot record combining document value and persisted client sync state. */
export interface PersistedLocalDocRecord {
  readonly baseAnchor?: EgWalkerBaseAnchor;
  readonly eventDag?: SerializedEgWalkerDag;
  readonly syncState: PersistedClientSyncState;
  readonly value: DocumentValue;
  readonly version: 1;
}

/** Creates an in-memory LocalSyncStorageAdapter for tests and headless sessions. */
export function createMemoryLocalSyncStorage(): LocalSyncStorageAdapter {
  const m = new Map<string, string>();
  return {
    delete: (k) => {
      m.delete(k);
      return Promise.resolve();
    },
    get: (k) => Promise.resolve(m.get(k) ?? null),
    put: (k, v) => {
      m.set(k, v);
      return Promise.resolve();
    },
  };
}

/** Crash-safe local persistence store for offline-first client sync sessions. */
export class LocalSyncStore {
  readonly #p: string;
  readonly #s: LocalSyncStorageAdapter;

  constructor(storage: LocalSyncStorageAdapter, prefix = 'editor:sync:local:') {
    this.#s = storage;
    this.#p = prefix;
  }

  save(
    docId: string,
    value: DocumentValue,
    syncState: PersistedClientSyncState,
    options?: Readonly<{
      baseAnchor?: EgWalkerBaseAnchor;
      eventDag?: SerializedEgWalkerDag;
    }>
  ): Promise<void> {
    const rec: PersistedLocalDocRecord = {
      ...(options?.baseAnchor !== undefined
        ? { baseAnchor: cloneValue(options.baseAnchor) }
        : {}),
      ...(options?.eventDag !== undefined
        ? { eventDag: cloneValue(options.eventDag) }
        : {}),
      syncState: cloneValue(syncState),
      value: cloneDocument(value),
      version: 1,
    };
    return this.#s.put(this.#p + docId, JSON.stringify(rec));
  }

  async mergeOfflineBranch(
    docId: string,
    remoteDag: SerializedEgWalkerDag,
    options?: EgWalkerMergeOptions & Readonly<{ actorId?: string }>
  ): Promise<EgWalkerMergeResult> {
    const ex = await this.load(docId);
    const actorId = options?.actorId ?? ex?.syncState.actorId ?? 'local';
    const session = ex?.eventDag
      ? EgWalkerBranchSession.fromSerialized(ex.eventDag, {
          actorId,
          verifier: options?.verifier,
        })
      : new EgWalkerBranchSession({
          actorId,
          baseAnchor: remoteDag.baseAnchor,
          baseDocument: remoteDag.baseDocument,
          verifier: options?.verifier,
        });
    if (ex && !ex.eventDag) {
      const pKeys = new Set(
        ex.syncState.pendingOutbound.map((e) => `${e.actorId}:${e.clientSeq}`)
      );
      const after = ex.syncState.committedLog
        .filter(
          (e) =>
            (e.revision ?? 0) > remoteDag.baseAnchor.revision &&
            !pKeys.has(`${e.actorId}:${e.clientSeq}`) &&
            !isEncryptedEnvelope(e) &&
            e.steps.length > 0
        )
        .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
      for (const e of [...after, ...ex.syncState.pendingOutbound]) {
        if (!isEncryptedEnvelope(e) && e.steps.length > 0) {
          session.appendLocal(e.steps, e.timestamp);
        }
      }
      const cur = session.getDocument();
      if (!sameValue(cur, ex.value)) {
        const diff = diffDocumentsToSteps(cur, ex.value);
        if (diff.length) session.appendLocal(diff);
      }
    }
    const merged = await session.mergeBranch(remoteDag, options);
    const ser = session.serialize();
    await this.save(
      docId,
      merged.document,
      ex?.syncState ?? {
        actorId,
        clientSeq: 0,
        committedLog: [],
        pendingOutbound: [],
        revision: ser.baseAnchor.revision,
      },
      { baseAnchor: ser.baseAnchor, eventDag: ser }
    );
    return merged;
  }

  async load(docId: string): Promise<PersistedLocalDocRecord | null> {
    const raw = await this.#s.get(this.#p + docId);
    if (raw === null) return null;
    const p = JSON.parse(raw) as PersistedLocalDocRecord;
    if (
      !p ||
      typeof p !== 'object' ||
      p.version !== 1 ||
      !p.value ||
      !p.syncState
    ) {
      throw new Error(`Corrupt local sync record "${docId}"`);
    }
    return p;
  }

  remove(docId: string): Promise<void> {
    return this.#s.delete(this.#p + docId);
  }
}

/** Generates a placeholder local signing identity with DID and key bytes. */
export function generateSigningIdentity(): Promise<
  Readonly<{ did: string; privateKey: Uint8Array; publicKey: Uint8Array }>
> {
  const pub = new Uint8Array(32);
  const priv = new Uint8Array(32);
  const hex = Array.from(pub, (b) => b.toString(16).padStart(2, '0')).join('');
  return Promise.resolve(
    Object.freeze({
      did: `did:key:z${hex.slice(0, 32)}`,
      privateKey: priv,
      publicKey: pub,
    })
  );
}

/** Wraps a specification object as a frozen local capability token. */
export function issueCapability(spec: Readonly<Record<string, unknown>>) {
  return Promise.resolve(
    Object.freeze({ ...spec, kind: 'capability' as const })
  );
}

/** Verifies that consecutive oplog audit entries link matching digest hashes. */
export function verifyOplogAuditChain(
  entries: ReadonlyArray<
    Readonly<{ digest?: string; prevDigest?: string | null }>
  >
): Readonly<{ ok: boolean }> {
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i]?.prevDigest !== entries[i - 1]?.digest) {
      return { ok: false };
    }
  }
  return { ok: true };
}

/** Returns a storage adapter mounted for multi-tab local sync access. */
export function mountMultiTabStorage<TStorage>(
  storage: TStorage,
  _options?: Readonly<{ scope?: string }>
): TStorage {
  return storage;
}
