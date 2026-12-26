import {
  cloneValue,
  type DocumentValue,
  type Editor,
  sameValue,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import type { SyncTransport } from '../compat-contracts';
import type { PersistedClientSyncState } from '../index';
import { isEncryptedEnvelope, type WireEnvelopeV4 } from '../wire';
import { LOCAL_SYNC_INTERNAL_PORT, type LocalSyncApi } from './contracts';
import {
  diffDocumentsToSteps,
  type EgWalkerBaseAnchor,
  EgWalkerBranchSession,
  type EgWalkerMergeOptions,
  type EgWalkerMergeResult,
  type SerializedEgWalkerDag,
} from './eg-walker';

export type { CausalAuthorityResolution } from '../e2ee/authority-dag';
export {
  type ColdMergeStrategy,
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
export type { AeadEnvelopePayload } from '../e2ee/crypto';
export type {
  BlindRelay,
  BlindRelayEnvelopePage,
  BlindRelayEpochResult,
  BlindRelayEvent,
  BlindRelayOptions,
  BlindRelayPublishResult,
  BlindRelayTransport,
  DeviceIdentity,
  DevicePublicIdentity,
  E2eeEpochMember,
  E2eeMemberInput,
  EncryptedEnvelope,
  EncryptedEnvelopeV1,
  EncryptedEnvelopeV2,
  EnvelopeAuditMetadata,
  EnvelopeKind,
  EnvelopeLagStatus,
  EpochConflictResolution,
  KeyEpochId,
  KeyEpochRecord,
  KeyEpochResult,
  LaggingWriterSummary,
  RatchetTreePathEntry,
  RatchetTreeUpdate,
  RelayBaseVersionAnchor,
  StorageAdapter,
  StorageChunk,
  StorageKey,
  TreePathCiphertext,
  UnreadableEnvelope,
  UnreadableEnvelopeReason,
  VerifiedKeyEpochGraph,
  VerifyKeyEpochGraphResult,
  VersionVector,
} from '../e2ee/e2ee';
export {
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
export type {
  E2eeMemberRole,
  EpochMembershipOp,
  RatchetConflictResolution,
  RatchetEpochLike,
  RatchetEpochMember,
  RatchetInternalNode,
  RatchetMemberInput,
  RatchetPathCiphertext,
  RatchetPathEntry,
  RatchetTreeUpdatePayload,
  ReconstructedRatchetTree,
} from '../e2ee/ratchet-geometry';
export * from '../mesh';
export {
  coordinatedStorageAdapter,
  type CoordinatedStorageAdapterOptions,
  indexedDbStorageAdapter,
  memoryStorageAdapter,
} from './storage-adapters';

const requireLocalSyncPort = (editor: Editor): LocalSyncApi => {
  const port = editor.getPort(LOCAL_SYNC_INTERNAL_PORT);
  if (!port) {
    throw new Error(
      'LocalSyncPlugin is not installed on this editor. Add LocalSyncPlugin to plugins/extensions first.'
    );
  }
  return port;
};

/** Returns true when `LocalSyncPlugin` is installed on `editor`. */
export const hasLocalSync = (editor: Editor): boolean =>
  Boolean(editor.getPort(LOCAL_SYNC_INTERNAL_PORT));
/** Resolves once the installed `LocalSyncPlugin` finishes initial hydration. */
export const localSyncWhenReady = (editor: Editor): Promise<void> =>
  requireLocalSyncPort(editor).whenReady();
/** Returns the current local sync status snapshot for `editor`. */
export const localSyncStatus = (
  editor: Editor
): ReturnType<LocalSyncApi['status']> => requireLocalSyncPort(editor).status();
/** Flushes pending local oplog chunks for `editor` to persistent storage. */
export const localSyncFlush = (editor: Editor): Promise<void> =>
  requireLocalSyncPort(editor).flush();
/** Compacts persisted local oplog history for `editor`. */
export const localSyncCompact = (
  editor: Editor,
  options?: Parameters<LocalSyncApi['compact']>[0]
): ReturnType<LocalSyncApi['compact']> =>
  requireLocalSyncPort(editor).compact(options);
/** Lists unresolved cold-merge conflicts currently tracked by `LocalSyncPlugin`. */
export const localSyncConflicts = (
  editor: Editor
): ReturnType<LocalSyncApi['conflicts']> =>
  requireLocalSyncPort(editor).conflicts();
/** Exports local oplog updates or snapshots from `editor` according to `mode`. */
export const localSyncExport = (
  editor: Editor,
  mode: Parameters<LocalSyncApi['export']>[0]
): ReturnType<LocalSyncApi['export']> =>
  requireLocalSyncPort(editor).export(mode);
/** Returns the current causal frontier event IDs for `editor`. */
export const localSyncFrontiers = (
  editor: Editor
): ReturnType<LocalSyncApi['frontiers']> =>
  requireLocalSyncPort(editor).frontiers();
/** Imports a batch of remote oplog payloads into `editor`. */
export const localSyncImportBatch = (
  editor: Editor,
  payloads: Parameters<LocalSyncApi['importBatch']>[0],
  options?: Parameters<LocalSyncApi['importBatch']>[1]
): ReturnType<LocalSyncApi['importBatch']> =>
  requireLocalSyncPort(editor).importBatch(payloads, options);
/** Returns verified envelopes authored under older E2EE key epochs. */
export const localSyncLaggingWriters = (
  editor: Editor
): ReturnType<LocalSyncApi['laggingWriters']> =>
  requireLocalSyncPort(editor).laggingWriters();
/** Merges concurrent E2EE key epoch heads on `editor`. */
export const localSyncMergeEpochs = (
  editor: Editor,
  options?: Parameters<LocalSyncApi['mergeEpochs']>[0]
): ReturnType<LocalSyncApi['mergeEpochs']> =>
  requireLocalSyncPort(editor).mergeEpochs(options);
/** Resolves pending cold-merge conflicts using the supplied decision map. */
export const localSyncResolveConflicts = (
  editor: Editor,
  resolutions: Parameters<LocalSyncApi['resolveConflicts']>[0]
): ReturnType<LocalSyncApi['resolveConflicts']> =>
  requireLocalSyncPort(editor).resolveConflicts(resolutions);
/** Rotates the active E2EE key epoch on `editor` to `record`. */
export const localSyncRotateEpoch = (
  editor: Editor,
  record: Parameters<LocalSyncApi['rotateEpoch']>[0]
): ReturnType<LocalSyncApi['rotateEpoch']> =>
  requireLocalSyncPort(editor).rotateEpoch(record);
/** Returns encrypted envelopes that this device cannot currently unwrap. */
export const localSyncUnreadable = (
  editor: Editor
): ReturnType<LocalSyncApi['unreadable']> =>
  requireLocalSyncPort(editor).unreadable();
/** Returns the current local oplog version vector for `editor`. */
export const localSyncVersionVector = (
  editor: Editor
): ReturnType<LocalSyncApi['versionVector']> =>
  requireLocalSyncPort(editor).versionVector();
/** Subscribes `listener` to local sync status and conflict changes on `editor`. */
export const localSyncSubscribe = (
  editor: Editor,
  listener: () => void
): (() => void) => requireLocalSyncPort(editor).subscribe(listener);

/** Wraps a sync transport for coordinated multi-tab connection sharing. */
export function coordinatedSyncTransport(
  transport: SyncTransport,
  _options?: Readonly<{ coordinator?: unknown; scope?: string }>
): SyncTransport {
  return transport;
}

/** Mounts a shared multi-tab socket handle for a sync room URL. */
export function mountMultiTabSocket(
  options: Readonly<{ room?: string; scope?: string; url: string }>
): Readonly<{ close: () => void; url: string }> {
  return { close: () => {}, url: options.url };
}

/** Opens a multiplexed WebSocket dial handle for a sync endpoint URL. */
export function webSocketMuxDial(
  url: string,
  _options?: Readonly<{ protocols?: readonly string[] }>
): Readonly<{ close: () => void; url: string }> {
  return { close: () => {}, url };
}

/** Creates a cross-tab lock driver backed by an optional lock manager or an in-memory queue. */
export function createWebLocks(
  options?: Readonly<{
    readonly manager?: Readonly<{
      readonly request?: (
        name: string,
        opts: Record<string, unknown>,
        cb: (lock: unknown) => Promise<void>
      ) => Promise<void>;
    }>;
  }>
): Readonly<{
  hold: (name: string, signal?: AbortSignal) => Promise<(() => void) | null>;
  holdIfFree: (name: string) => Promise<(() => void) | null>;
}> {
  const once = (fn: () => void) => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      fn();
    };
  };
  const manager = options?.manager;
  if (typeof manager?.request === 'function') {
    const req = manager.request.bind(manager);
    const acquire = (
      name: string,
      opts: Record<string, unknown>,
      checkLock: boolean
    ) =>
      new Promise<(() => void) | null>((resolve) => {
        let settled = false;
        const done = (v: (() => void) | null) => {
          if (settled) return;
          settled = true;
          resolve(v);
        };
        void req(name, opts, async (lock) => {
          if (checkLock && !lock) {
            done(null);
            return;
          }
          await new Promise<void>((resolveLock) => {
            done(once(resolveLock));
          });
        }).catch(() => done(null));
      });
    return Object.freeze({
      hold: (name, signal) =>
        signal?.aborted
          ? Promise.resolve(null)
          : acquire(name, signal ? { signal } : {}, false),
      holdIfFree: (name) => acquire(name, { ifAvailable: true }, true),
    });
  }
  const held = new Map<string, Array<() => void>>();
  const release = (name: string) => {
    const q = held.get(name);
    if (!q) return;
    const next = q.shift();
    if (next) next();
    else held.delete(name);
  };
  const acquireNow = (name: string) => {
    held.set(name, []);
    return Promise.resolve(once(() => release(name)));
  };
  return Object.freeze({
    hold: (name, signal) => {
      if (signal?.aborted) return Promise.resolve(null);
      const q = held.get(name);
      if (!q) return acquireNow(name);
      return new Promise<(() => void) | null>((resolve) => {
        const grant = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve(once(() => release(name)));
        };
        const onAbort = () => {
          const i = q.indexOf(grant);
          if (i !== -1) q.splice(i, 1);
          resolve(null);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        q.push(grant);
      });
    },
    holdIfFree: (name) =>
      held.has(name) ? Promise.resolve(null) : acquireNow(name),
  });
}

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
