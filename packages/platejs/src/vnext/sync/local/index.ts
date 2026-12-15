import { cloneValue, type DocumentValue } from '../../core';
import type { PersistedClientSyncState } from '../index';
import type { WireEnvelopeV4 } from '../protocol';

export {
  buildRatchetTreeUpdate,
  type CausalAuthorityResolution,
  computeMembersHash,
  decryptAeadPayload,
  deriveX25519KeyPairFromSecret,
  type E2eeMemberRole,
  encryptAeadPayload,
  type EpochMembershipOp,
  fromBase64Url,
  type RatchetConflictResolution,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetInternalNode,
  type RatchetMemberInput,
  type RatchetPathCiphertext,
  type RatchetPathEntry,
  type RatchetTreeUpdatePayload,
  type ReconstructedRatchetTree,
  resolveCausalAuthorityDag,
  sortMembershipOps,
  toBase64Url,
  unwrapRatchetEpochKey,
  verifyAndApplyRatchetTreeUpdate,
} from './causal-e2ee';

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

export interface PersistedLocalDocRecord {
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
    syncState: PersistedClientSyncState
  ): Promise<void> {
    const record: PersistedLocalDocRecord = {
      syncState: cloneValue(syncState),
      value: cloneValue(value),
      version: 1,
    };
    await this.storage.put(`${this.prefix}${docId}`, JSON.stringify(record));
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
