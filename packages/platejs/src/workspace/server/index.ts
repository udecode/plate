import type { WorkspaceAccessLevel, WorkspaceGrant } from './acl';
import {
  type WorkspaceChunkBudget,
  type WorkspaceSocketCodec,
  type WorkspaceSocketCodecOptions,
  createWorkspaceSocketCodec,
  readPositive,
} from './codec';
import { createServerMutations } from './mutations';
import { createConnectedPeerHandle } from './peer';
import {
  type ConnectedPeer,
  applyPeerGrantUpdate,
  closePeerState,
} from './peer-grant';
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

/**
 * Creates a multi-document Shape sync server enforcing fail-closed project-before-filter
 * ACLs, monotonic epoch-bound resumable cursors, strict multi-tenant write checks, and live grant updates.
 */
export function createWorkspaceSyncServer<TEditor = unknown>(
  options: CreateWorkspaceSyncServerOptions<TEditor> = {}
): WorkspaceSyncServer<TEditor> {
  const { authorize, onAdmit, projection } = options;
  const maxLogEntries = readPositive(
    options.maxLogEntries,
    10_000,
    'maxLogEntries'
  );
  const maxPeerSubs = readPositive(
    options.maxPeerSubscriptions,
    64,
    'maxPeerSubscriptions'
  );
  const storage = options.storage ?? memoryWorkspaceStorage();
  const serverEpoch = `ep_${nextServerEpochSeq}_${Date.now().toString(36)}`;
  nextServerEpochSeq += 1;

  let nextPeerId = 1;
  let isDestroyed = false;
  const peers = new Map<string, ConnectedPeer>();
  const assertNotDestroyed = (): void => {
    if (isDestroyed) throw new Error('WorkspaceSyncServer is destroyed');
  };

  const runtime = createShapeSyncRuntime({
    assertNotDestroyed,
    maxLogEntries,
    peers,
    projection,
    serverEpoch,
    storage,
  });
  const mutations = createServerMutations({
    assertNotDestroyed,
    onAdmit,
    projection,
    runtime,
    storage,
  });

  const destroy = (): void => {
    isDestroyed = true;
    for (const peer of [...peers.values()]) {
      closePeerState(peer, peers, 'server-disposed');
    }
  };

  return {
    connect: (req, handlers) => {
      assertNotDestroyed();
      const peerId = `peer_${nextPeerId}`;
      nextPeerId += 1;
      return createConnectedPeerHandle({
        authorize,
        handlers,
        maxPeerSubs,
        mutations,
        peerId,
        peers,
        req,
        runtime,
      });
    },
    createDoc: mutations.createDoc,
    deleteDocument: (docId, grant) =>
      mutations.deleteDocument(docId, () => grant),
    destroy,
    dispose: destroy,
    getDocument: mutations.getDocument,
    putDocument: (input, grant) => mutations.putDocument(input, () => grant),
    syncShape: async (request) =>
      runtime.openShape(request, (answer) => answer),
    updateGrant: (peerId, grant) => {
      applyPeerGrantUpdate(peers, peerId, grant, projection);
    },
  };
}
