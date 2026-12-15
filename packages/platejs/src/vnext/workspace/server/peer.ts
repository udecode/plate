import type { DocumentValue } from '../../core';
import type {
  DocId,
  ShapeSpec,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';
import {
  computeShapeHandle,
  resolveGrantAccess,
  type WorkspaceGrant,
} from './acl';
import type { WorkspaceServerStorageEntry } from './storage';
import type {
  WorkspacePeerHandle,
  WorkspacePutDocumentInput,
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
} from './types';

interface PeerSub {
  readonly shape: ShapeSpec;
  readonly subscriptionId: string;
  readonly visibleIds: Set<DocId>;
}

export interface ConnectedPeer {
  authorized: boolean;
  closed: boolean;
  grant: WorkspaceGrant;
  grantGeneration: number;
  readonly onClose: (reason?: string) => void;
  readonly onMessage: (message: WorkspaceWireServerMessage) => void;
  readonly openDocs: Set<DocId>;
  readonly peerId: string;
  readonly subs: Map<string, PeerSub>;
}

export function safeNotifyPeer(
  fn: (msg: WorkspaceWireServerMessage) => void,
  msg: WorkspaceWireServerMessage
): void {
  try {
    fn(msg);
  } catch {
    // Isolate a throwing peer handler from other peers and committed storage.
  }
}

export function createConnectedPeerHandle(params: {
  readonly authorize?: (req: {
    readonly actor?: string;
    readonly token?: string;
  }) => WorkspaceGrant | null | Promise<WorkspaceGrant | null>;
  readonly deleteDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<boolean>;
  readonly getDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry | null>;
  readonly handlers: Readonly<{
    onClose: (reason?: string) => void;
    onMessage: (message: WorkspaceWireServerMessage) => void;
  }>;
  readonly maxPeerSubs: number;
  readonly peerId: string;
  readonly peers: Map<string, ConnectedPeer>;
  readonly putDocument: (
    input: WorkspacePutDocumentInput,
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry>;
  readonly req: {
    readonly actor?: string;
    readonly grant?: WorkspaceGrant;
    readonly token?: string;
  };
  readonly syncShape: (
    request: WorkspaceShapeSyncRequest
  ) => Promise<WorkspaceShapeSyncResult>;
}): WorkspacePeerHandle {
  const {
    authorize,
    deleteDocument,
    getDocument,
    handlers,
    maxPeerSubs,
    peerId,
    peers,
    putDocument,
    req,
    syncShape,
  } = params;

  const initialGrant = req.grant ?? null;
  const peer: ConnectedPeer = {
    authorized: initialGrant !== null,
    closed: false,
    grant: initialGrant ?? { access: 'none', actor: req.actor ?? 'anon' },
    grantGeneration: initialGrant?.grantGeneration ?? 1,
    onClose: handlers.onClose,
    onMessage: handlers.onMessage,
    openDocs: new Set(),
    peerId,
    subs: new Map(),
  };
  if (peer.authorized) {
    peers.set(peerId, peer);
  }

  const grantPromise: Promise<WorkspaceGrant | null> = initialGrant
    ? Promise.resolve(initialGrant)
    : authorize
      ? Promise.resolve().then(() => authorize(req))
      : Promise.resolve(null);

  const ensureAuthorized = async (): Promise<WorkspaceGrant | null> => {
    if (peer.closed) return null;
    if (peer.authorized) return peer.grant;
    try {
      const resolved = await grantPromise;
      if (!resolved || peer.closed) return null;
      peer.grant = resolved;
      peer.grantGeneration = resolved.grantGeneration ?? 1;
      peer.authorized = true;
      peers.set(peerId, peer);
      return resolved;
    } catch {
      return null;
    }
  };

  const isPeerClosed = (): boolean => peer.closed;

  const send = async (message: WorkspaceWireClientMessage): Promise<void> => {
    if (isPeerClosed()) return;
    if (message.type === 'ping') {
      handlers.onMessage({ ts: message.ts, type: 'pong' });
      return;
    }
    const resolved = await ensureAuthorized();
    if (isPeerClosed()) return;
    if (!resolved) {
      handlers.onMessage({
        code: 'unauthorized',
        message: 'Workspace peer authorization failed',
        ...('requestId' in message && message.requestId
          ? { requestId: message.requestId }
          : {}),
        type: 'error',
      });
      return;
    }
    const effectiveGrant: WorkspaceGrant = {
      ...resolved,
      grantGeneration: peer.grantGeneration,
    };

    if (message.type === 'shape-sync') {
      const res = await syncShape({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape: message.shape,
      });
      if (isPeerClosed()) return;
      handlers.onMessage(
        res.control === 'must-refetch'
          ? {
              ...res,
              ...(message.requestId ? { requestId: message.requestId } : {}),
              type: 'shape-reset',
            }
          : {
              ...res,
              ...(message.requestId ? { requestId: message.requestId } : {}),
              type: 'shape-delta',
            }
      );
      return;
    }

    if (message.type === 'shape-subscribe') {
      if (
        !peer.subs.has(message.subscriptionId) &&
        peer.subs.size >= maxPeerSubs
      ) {
        handlers.onMessage({
          code: 'subscription-limit',
          message: `Maximum active subscriptions (${maxPeerSubs}) reached`,
          type: 'error',
        });
        return;
      }
      const res = await syncShape({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape: message.shape,
      });
      if (isPeerClosed()) return;
      const visibleIds = new Set<DocId>();
      if (res.control === 'up-to-date') {
        for (const d of res.docs) visibleIds.add(d.id);
      }
      peer.subs.set(message.subscriptionId, {
        shape: message.shape,
        subscriptionId: message.subscriptionId,
        visibleIds,
      });
      handlers.onMessage(
        res.control === 'must-refetch'
          ? {
              ...res,
              subscriptionId: message.subscriptionId,
              type: 'shape-reset',
            }
          : {
              ...res,
              subscriptionId: message.subscriptionId,
              type: 'shape-delta',
            }
      );
      return;
    }

    if (message.type === 'shape-unsubscribe') {
      peer.subs.delete(message.subscriptionId);
      return;
    }

    if (message.type === 'doc-open') {
      const entry = await getDocument(message.docId, effectiveGrant);
      if (isPeerClosed()) return;
      if (!entry?.summary) {
        handlers.onMessage({
          code: 'not-found',
          message: `Access denied or missing doc "${message.docId}"`,
          ...(message.requestId ? { requestId: message.requestId } : {}),
          type: 'error',
        });
        return;
      }
      peer.openDocs.add(entry.summary.id);
      handlers.onMessage({
        docId: entry.summary.id,
        ...(entry.document ? { document: entry.document } : {}),
        ...(message.requestId ? { requestId: message.requestId } : {}),
        summary: entry.summary,
        type: 'doc-snapshot',
        version: entry.version,
      });
      return;
    }

    if (message.type === 'doc-close') {
      peer.openDocs.delete(message.docId);
      return;
    }

    if (message.type === 'workspace-submit') {
      const accepted: DocId[] = [];
      const rejected: Array<{
        readonly docId: DocId;
        readonly reason: string;
      }> = [];
      const writes = message.writes ?? [];
      for (const item of writes) {
        try {
          if (item.op === 'delete') {
            await deleteDocument(item.docId, effectiveGrant);
          } else {
            await putDocument(
              {
                docId: item.docId,
                ...(item.document
                  ? { document: item.document as DocumentValue }
                  : {}),
                ...(item.properties ? { properties: item.properties } : {}),
                ...(item.title !== undefined ? { title: item.title } : {}),
              },
              effectiveGrant
            );
          }
          accepted.push(item.docId);
        } catch (error) {
          rejected.push({
            docId: item.docId,
            reason: error instanceof Error ? error.message : 'write-denied',
          });
        }
      }
      if (peer.closed) return;
      handlers.onMessage({
        ok: rejected.length === 0,
        receipt: {
          accepted,
          grantGeneration: peer.grantGeneration,
          ...(rejected.length > 0 ? { rejected } : {}),
        },
        ...(message.requestId ? { requestId: message.requestId } : {}),
        type: 'workspace-receipt',
      });
    }
  };

  return {
    close: () => {
      if (peer.closed) return;
      peer.closed = true;
      peer.authorized = false;
      peer.subs.clear();
      peer.openDocs.clear();
      peers.delete(peerId);
      handlers.onClose();
    },
    peerId,
    send,
  };
}

export function applyPeerGrantUpdate(
  peers: Map<string, ConnectedPeer>,
  peerId: string,
  nextGrant: WorkspaceGrant | null
): void {
  const peer = peers.get(peerId);
  if (!peer || peer.closed) return;
  if (!nextGrant) {
    peer.closed = true;
    peer.authorized = false;
    peer.subs.clear();
    peer.openDocs.clear();
    peers.delete(peerId);
    try {
      peer.onClose('grant-revoked');
    } catch {
      // Ignore close handler failure
    }
    return;
  }
  peer.grant = nextGrant;
  peer.grantGeneration = nextGrant.grantGeneration ?? peer.grantGeneration + 1;
  const projectionKey = nextGrant.projectionKey ?? nextGrant.actor;
  for (const sub of peer.subs.values()) {
    sub.visibleIds.clear();
    const handle = computeShapeHandle(sub.shape, projectionKey);
    safeNotifyPeer(peer.onMessage, {
      control: 'must-refetch',
      grantGeneration: peer.grantGeneration,
      handle,
      reason: 'acl-changed',
      subscriptionId: sub.subscriptionId,
      type: 'shape-reset',
    });
  }
  for (const openId of [...peer.openDocs]) {
    const level = resolveGrantAccess(nextGrant, openId, null);
    if (level === 'none') {
      peer.openDocs.delete(openId);
      safeNotifyPeer(peer.onMessage, {
        docId: openId,
        reason: 'acl-changed',
        type: 'doc-revoked',
      });
    }
  }
}
