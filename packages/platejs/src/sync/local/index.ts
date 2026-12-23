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

export * from './authority-dag';
export type { RelayBaseVersionAnchor } from './blind-relay-core';
export * from './contracts';
export * from './crypto';
export * from './eg-walker';
export * from './ratchet-tree';
export * from './storage-adapters';

/** In-process publish-subscribe channel for exchanging wire envelopes within a room. */
export interface LocalSyncChannel {
  readonly close: () => void;
  readonly post: (envelope: WireEnvelopeV4) => void;
  readonly subscribe: (
    listener: (envelope: WireEnvelopeV4) => void
  ) => () => void;
}

const IN_MEMORY_CHANNELS = new Map<
  string,
  Set<(envelope: WireEnvelopeV4) => void>
>();

function getOrCreateChannelSet(
  roomId: string
): Set<(envelope: WireEnvelopeV4) => void> {
  let set = IN_MEMORY_CHANNELS.get(roomId);
  if (!set) {
    set = new Set();
    IN_MEMORY_CHANNELS.set(roomId, set);
  }
  return set;
}

/** Creates an in-memory local sync channel scoped to a room ID. */
export function createLocalSyncChannel(roomId: string): LocalSyncChannel {
  const ownListeners = new Set<(envelope: WireEnvelopeV4) => void>();

  return {
    close: () => {
      const listeners = IN_MEMORY_CHANNELS.get(roomId);
      if (listeners) {
        for (const l of ownListeners) listeners.delete(l);
        if (listeners.size === 0) IN_MEMORY_CHANNELS.delete(roomId);
      }
      ownListeners.clear();
    },
    post: (envelope) => {
      const listeners = IN_MEMORY_CHANNELS.get(roomId);
      if (!listeners) return;
      for (const l of [...listeners]) {
        if (!ownListeners.has(l)) l(envelope);
      }
    },
    subscribe: (listener) => {
      const listeners = getOrCreateChannelSet(roomId);
      listeners.add(listener);
      ownListeners.add(listener);
      return () => {
        const cur = IN_MEMORY_CHANNELS.get(roomId);
        if (cur) {
          cur.delete(listener);
          if (cur.size === 0) IN_MEMORY_CHANNELS.delete(roomId);
        }
        ownListeners.delete(listener);
      };
    },
  };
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
  const map = new Map<string, string>();
  return {
    delete: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
    get: (key) => Promise.resolve(map.get(key) ?? null),
    put: (key, value) => {
      map.set(key, value);
      return Promise.resolve();
    },
  };
}

/**
 * Crash-safe local persistence store for offline-first client sync sessions.
 * Atomically checkpoints document value + revision + dedup history + pending outbound queue.
 */
export class LocalSyncStore {
  private readonly prefix: string;
  private readonly storage: LocalSyncStorageAdapter;

  constructor(storage: LocalSyncStorageAdapter, prefix = 'editor:sync:local:') {
    this.storage = storage;
    this.prefix = prefix;
  }

  async save(
    docId: string,
    value: DocumentValue,
    syncState: PersistedClientSyncState,
    options?: Readonly<{
      readonly baseAnchor?: EgWalkerBaseAnchor;
      readonly eventDag?: SerializedEgWalkerDag;
    }>
  ): Promise<void> {
    const record: PersistedLocalDocRecord = {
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
    await this.storage.put(`${this.prefix}${docId}`, JSON.stringify(record));
  }

  /**
   * Merges a remote offline/E2EE Eg-walker event DAG into the persisted local
   * document record via transient CRDT replay, discarding merge tombstones once
   * converged and checkpointing the merged document and DAG atomically.
   */
  async mergeOfflineBranch(
    docId: string,
    remoteDag: SerializedEgWalkerDag,
    options?: EgWalkerMergeOptions & Readonly<{ readonly actorId?: string }>
  ): Promise<EgWalkerMergeResult> {
    const existing = await this.load(docId);
    const actorId = options?.actorId ?? existing?.syncState.actorId ?? 'local';
    let session: EgWalkerBranchSession;
    if (existing?.eventDag) {
      session = EgWalkerBranchSession.fromSerialized(existing.eventDag, {
        actorId,
        verifier: options?.verifier,
      });
    } else {
      session = new EgWalkerBranchSession({
        actorId,
        baseAnchor: remoteDag.baseAnchor,
        baseDocument: remoteDag.baseDocument,
        verifier: options?.verifier,
      });
      if (existing) {
        const pendingKeys = new Set(
          existing.syncState.pendingOutbound.map(
            (env) => `${env.actorId}:${env.clientSeq}`
          )
        );
        const committedAfterAnchor = [...existing.syncState.committedLog]
          .filter(
            (env) =>
              (env.revision ?? 0) > remoteDag.baseAnchor.revision &&
              !pendingKeys.has(`${env.actorId}:${env.clientSeq}`) &&
              !isEncryptedEnvelope(env) &&
              env.steps.length > 0
          )
          .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
        for (const env of committedAfterAnchor) {
          session.appendLocal(env.steps, env.timestamp);
        }
        for (const pending of existing.syncState.pendingOutbound) {
          if (!isEncryptedEnvelope(pending) && pending.steps.length > 0) {
            session.appendLocal(pending.steps, pending.timestamp);
          }
        }
        const replayedLocal = session.getDocument();
        if (!sameValue(replayedLocal, existing.value)) {
          const diffSteps = diffDocumentsToSteps(replayedLocal, existing.value);
          if (diffSteps.length > 0) {
            session.appendLocal(diffSteps);
          }
        }
      }
    }
    const merged = await session.mergeBranch(remoteDag, options);
    const serialized = session.serialize();
    const nextSyncState: PersistedClientSyncState = existing?.syncState ?? {
      actorId,
      clientSeq: 0,
      committedLog: [],
      pendingOutbound: [],
      revision: serialized.baseAnchor.revision,
    };
    await this.save(docId, merged.document, nextSyncState, {
      baseAnchor: serialized.baseAnchor,
      eventDag: serialized,
    });
    return merged;
  }

  async load(docId: string): Promise<PersistedLocalDocRecord | null> {
    const raw = await this.storage.get(`${this.prefix}${docId}`);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as PersistedLocalDocRecord;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      !parsed.value ||
      !parsed.syncState
    ) {
      throw new Error(`Corrupt local sync record for "${docId}"`);
    }
    return parsed;
  }

  async remove(docId: string): Promise<void> {
    await this.storage.delete(`${this.prefix}${docId}`);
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
