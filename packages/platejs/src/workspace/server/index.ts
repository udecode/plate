import type { DocumentValue } from '../../core';
import { WorkspaceStore } from '../store';
import type { WorkspaceAccessLevel, WorkspaceGrant } from './acl';
import {
  type WorkspaceChunkBudget,
  type WorkspaceSocketCodec,
  type WorkspaceSocketCodecOptions,
  createWorkspaceSocketCodec,
} from './codec';
import { createServerMutations } from './mutations';
import { createConnectedPeerHandle } from './peer';
import {
  type ConnectedPeer,
  applyPeerGrantUpdate,
  closePeerState,
} from './peer-grant';
import { authorizeAndRedactForGrant } from './projection';
import { createShapeSyncRuntime } from './shape-sync';
import {
  type WorkspaceServerStorage,
  type WorkspaceServerStorageBatchOp,
  type WorkspaceServerStorageEntry,
  memoryWorkspaceStorage,
} from './storage';
import type {
  CreateWorkspaceSyncServerOptions,
  WorkspaceAuthRequest,
  WorkspacePeerHandle,
  WorkspacePutDocumentInput,
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
  WorkspaceSyncServer,
} from './types';

export * from './loopback';

export type {
  CreateWorkspaceSyncServerOptions,
  WorkspaceAccessLevel,
  WorkspaceAuthRequest,
  WorkspaceChunkBudget,
  WorkspaceGrant,
  WorkspacePeerHandle,
  WorkspacePutDocumentInput,
  WorkspaceServerStorage,
  WorkspaceServerStorageBatchOp,
  WorkspaceServerStorageEntry,
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
  WorkspaceSocketCodec,
  WorkspaceSocketCodecOptions,
  WorkspaceSyncServer,
};

export type { WorkspaceDocSnapshotMessage } from '../types';

export { createWorkspaceSocketCodec, memoryWorkspaceStorage };

let nextServerEpochSeq = 1;

const DEFAULT_MAX_PEER_SUBS = 64;

function parsePositiveOption(
  raw: number | undefined,
  fallback: number,
  name: string
): number {
  if (raw !== undefined && (!Number.isFinite(raw) || raw <= 0)) {
    throw new RangeError(
      `Invalid ${name} "${String(raw)}": expected positive finite number`
    );
  }
  return Math.max(1, Math.floor(raw ?? fallback));
}

/**
 * Creates a multi-document Shape sync server enforcing fail-closed project-before-filter
 * ACLs, monotonic epoch-bound resumable cursors, strict multi-tenant write checks, and live grant updates.
 */
export function createWorkspaceSyncServer<TEditor = unknown>(
  options: CreateWorkspaceSyncServerOptions<TEditor> = {}
): WorkspaceSyncServer<TEditor> {
  const maxLogEntries = parsePositiveOption(
    options.maxLogEntries,
    10_000,
    'maxLogEntries'
  );
  const maxPeerSubs = parsePositiveOption(
    options.maxPeerSubscriptions,
    DEFAULT_MAX_PEER_SUBS,
    'maxPeerSubscriptions'
  );
  const storage = options.storage ?? memoryWorkspaceStorage();
  const epochSeq = nextServerEpochSeq;
  nextServerEpochSeq += 1;
  const serverEpoch = `ep_${epochSeq}_${Date.now().toString(36)}`;

  let nextPeerId = 1;
  let destroyed = false;
  const peers = new Map<string, ConnectedPeer>();

  const assertNotDestroyed = (): void => {
    if (destroyed) throw new Error('WorkspaceSyncServer is destroyed');
  };

  const runtime = createShapeSyncRuntime({
    assertNotDestroyed,
    maxLogEntries,
    peers,
    projection: options.projection,
    serverEpoch,
    storage,
  });

  const mutations = createServerMutations({
    assertNotDestroyed,
    onAdmit: options.onAdmit,
    projection: options.projection,
    runtime,
    storage,
  });

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    for (const peer of [...peers.values()]) {
      closePeerState(peer, peers, 'server-disposed');
    }
    peers.clear();
  };

  return {
    connect: (req, handlers) => {
      assertNotDestroyed();
      const peerId = `peer_${nextPeerId}`;
      nextPeerId += 1;
      return createConnectedPeerHandle({
        authorize: options.authorize,
        deleteDocument: mutations.deleteDocument,
        handlers,
        listVisibleDocIds: runtime.listVisibleDocIds,
        maxPeerSubs,
        openDocument: (docId, grant) => mutations.openDocument(docId, grant),
        peerId,
        peers,
        putDocument: mutations.putDocument,
        req,
        syncShape: runtime.syncShape,
        syncShapeSync: runtime.syncShapeSync,
      });
    },

    createDoc: mutations.createDoc,
    deleteDocument: mutations.deleteDocument,
    destroy,
    dispose: destroy,
    getDocument: mutations.getDocument,
    putDocument: mutations.putDocument,
    syncShape: runtime.syncShape,

    updateGrant: (peerId, nextGrant) => {
      if (destroyed) return;
      applyPeerGrantUpdate(peers, peerId, nextGrant, (openId, grant, record) =>
        authorizeAndRedactForGrant(
          openId,
          record.rawSummary,
          record.rawDoc,
          grant,
          options.projection
        )
      );
    },
  };
}

/**
 * DOM-free & React-free server workspace facade.
 */
export function createServerWorkspace(
  seedDocs?: ReadonlyArray<{
    readonly id: string;
    readonly title?: string;
    readonly value: DocumentValue;
  }>
): WorkspaceStore {
  const store = new WorkspaceStore();
  if (seedDocs) {
    for (const d of seedDocs) {
      store.openDocument(d.id, d.value, d.title ?? d.id);
    }
  }
  return store;
}
