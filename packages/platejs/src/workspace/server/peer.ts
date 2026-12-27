import type { DocumentValue } from '../../core';
import type {
  DocId,
  DocSummary,
  ShapeSpec,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';
import type { WorkspaceGrant } from './acl';
import {
  type ConnectedPeer,
  closePeerState,
  handleWorkspaceSubmit,
  safeNotifyPeer,
  toLegacyShapeMessage,
  tryRejectSyncWrite,
} from './peer-grant';
import { ensureSummary } from './projection';
import type { WorkspaceServerStorageEntry } from './storage';
import type {
  WorkspaceAuthRequest,
  WorkspacePeerHandle,
  WorkspacePutDocumentInput,
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
} from './types';

export function createConnectedPeerHandle(params: {
  readonly authorize?: (
    req: WorkspaceAuthRequest
  ) => WorkspaceGrant | null | Promise<WorkspaceGrant | null>;
  readonly deleteDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<boolean>;
  readonly handlers: Readonly<{
    onClose: (reason?: string) => void;
    onMessage: (message: WorkspaceWireServerMessage) => void;
  }>;
  readonly listVisibleDocIds: (
    shape: ShapeSpec,
    grant: WorkspaceGrant
  ) => Promise<Set<DocId>>;
  readonly maxPeerSubs: number;
  readonly openDocument: (
    docId: string,
    grant: WorkspaceGrant
  ) => Promise<{
    readonly entry: WorkspaceServerStorageEntry;
    readonly rawDoc?: DocumentValue;
    readonly rawSummary: DocSummary;
  } | null>;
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
  readonly syncShapeSync?: (
    request: WorkspaceShapeSyncRequest
  ) => WorkspaceShapeSyncResult | null;
}): WorkspacePeerHandle {
  const {
    authorize,
    deleteDocument,
    handlers,
    listVisibleDocIds,
    maxPeerSubs,
    openDocument,
    peerId,
    peers,
    putDocument,
    req,
    syncShape,
    syncShapeSync,
  } = params;

  const initialGrant = req.grant ?? null;
  const peer: ConnectedPeer = {
    authorized: initialGrant !== null,
    closed: false,
    grant: initialGrant ?? { access: 'none', actor: req.actor ?? 'anon' },
    grantGeneration: initialGrant?.grantGeneration ?? 1,
    onClose: handlers.onClose,
    onMessage: handlers.onMessage,
    openDocs: new Map(),
    peerId,
    subs: new Map(),
  };

  // Register immediately so destroy() and updateGrant(peerId, null) cancel pending async auth.
  peers.set(peerId, peer);

  // Invoke authorize synchronously inside connect() so one-time nonces survive finally-cleanup.
  let grantPromise: Promise<WorkspaceGrant | null>;
  if (initialGrant) {
    grantPromise = Promise.resolve(initialGrant);
  } else if (authorize) {
    try {
      const maybe = authorize({
        actor: req.actor ?? 'anon',
        ...(req.token !== undefined ? { token: req.token } : {}),
      });
      if (maybe && typeof (maybe as PromiseLike<unknown>).then === 'function') {
        grantPromise = Promise.resolve(maybe);
      } else {
        const resolved = maybe as WorkspaceGrant | null;
        if (resolved) {
          peer.grant = resolved;
          peer.grantGeneration = resolved.grantGeneration ?? 1;
          peer.authorized = true;
        }
        grantPromise = Promise.resolve(resolved);
      }
    } catch {
      grantPromise = Promise.resolve(null);
    }
  } else {
    grantPromise = Promise.resolve(null);
  }

  const ensureAuthorized = async (): Promise<WorkspaceGrant | null> => {
    if (peer.closed) return null;
    if (peer.authorized) return peer.grant;
    try {
      const resolved = await grantPromise;
      if (!resolved || peer.closed) return null;
      peer.grant = resolved;
      peer.grantGeneration = Math.max(
        peer.grantGeneration,
        resolved.grantGeneration ?? 1
      );
      peer.authorized = true;
      return peer.grant;
    } catch {
      return null;
    }
  };

  const liveEffectiveGrant = (): WorkspaceGrant => ({
    ...peer.grant,
    grantGeneration: peer.grantGeneration,
  });

  const isStaleOrClosed = (startGen: number): boolean =>
    peer.closed || !peer.authorized || peer.grantGeneration !== startGen;

  const checkSubLimit = (subscriptionId: string): boolean => {
    if (!peer.subs.has(subscriptionId) && peer.subs.size >= maxPeerSubs) {
      safeNotifyPeer(handlers.onMessage, {
        code: 'subscription-limit',
        message: `Maximum active subscriptions (${maxPeerSubs}) reached`,
        type: 'error',
      });
      return false;
    }
    return true;
  };

  const commitShapeSubscription = (
    message: Extract<WorkspaceWireClientMessage, { type: 'shape-subscribe' }>,
    shape: ShapeSpec,
    res: WorkspaceShapeSyncResult,
    visibleIds?: Set<DocId>
  ): void => {
    if (res.control === 'must-refetch') {
      peer.subs.delete(message.subscriptionId);
    } else {
      peer.subs.set(message.subscriptionId, {
        shape,
        subscriptionId: message.subscriptionId,
        visibleIds: visibleIds ?? new Set(res.docs.map((d) => d.id)),
      });
    }
    const usesSpecProtocol =
      message.spec !== undefined && message.shape === undefined;
    if (!usesSpecProtocol) {
      safeNotifyPeer(
        handlers.onMessage,
        toLegacyShapeMessage(res, { subscriptionId: message.subscriptionId })
      );
      return;
    }
    if (res.control === 'must-refetch') {
      safeNotifyPeer(handlers.onMessage, {
        grantGeneration: res.grantGeneration,
        handle: res.handle,
        kind: 'must-refetch',
        reason: res.reason,
        subscriptionId: message.subscriptionId,
        type: 'shape-control',
      });
      return;
    }
    if (res.ops.length > 0) {
      safeNotifyPeer(handlers.onMessage, {
        ops: res.ops,
        subscriptionId: message.subscriptionId,
        type: 'shape-data',
      });
    }
    safeNotifyPeer(handlers.onMessage, {
      grantGeneration: res.grantGeneration,
      handle: res.cursor.handle,
      kind: 'up-to-date',
      offset: res.cursor.offset,
      subscriptionId: message.subscriptionId,
      type: 'shape-control',
    });
  };

  const send = (message: WorkspaceWireClientMessage): Promise<void> => {
    if (peer.closed) return Promise.resolve();
    if (message.type === 'ping') {
      safeNotifyPeer(handlers.onMessage, { ts: message.ts, type: 'pong' });
      return Promise.resolve();
    }
    // Synchronous fast path for already-authorized peers on synchronous storage.
    if (
      peer.authorized &&
      message.type === 'shape-subscribe' &&
      syncShapeSync
    ) {
      const shape = message.shape ?? message.spec ?? {};
      if (!checkSubLimit(message.subscriptionId)) return Promise.resolve();
      const effectiveGrant = liveEffectiveGrant();
      const syncRes = syncShapeSync({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape,
      });
      if (syncRes !== null) {
        let visibleIds: Set<DocId> | undefined;
        if (syncRes.control !== 'must-refetch' && message.cursor) {
          const full = syncShapeSync({
            cursor: null,
            grant: effectiveGrant,
            shape,
          });
          if (full && full.control !== 'must-refetch') {
            visibleIds = new Set(full.docs.map((d) => d.id));
          }
        }
        commitShapeSubscription(message, shape, syncRes, visibleIds);
        return Promise.resolve();
      }
    }
    if (
      peer.authorized &&
      message.type === 'workspace-submit' &&
      tryRejectSyncWrite(peer, message, handlers.onMessage)
    ) {
      return Promise.resolve();
    }
    return sendAsync(message);
  };

  const sendAsync = async (
    message: WorkspaceWireClientMessage
  ): Promise<void> => {
    if (peer.closed) return;
    const resolved = await ensureAuthorized();
    if (!resolved) {
      if (!peer.closed) {
        safeNotifyPeer(handlers.onMessage, {
          code: 'unauthorized',
          message: 'Workspace peer authorization failed',
          ...('requestId' in message && message.requestId
            ? { requestId: message.requestId }
            : {}),
          type: 'error',
        });
      }
      return;
    }
    if (peer.closed) return;
    const startGen = peer.grantGeneration;
    const effectiveGrant = liveEffectiveGrant();

    if (message.type === 'shape-sync') {
      const shape = message.shape ?? message.spec ?? {};
      const res = await syncShape({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape,
      });
      if (isStaleOrClosed(startGen)) return;
      safeNotifyPeer(
        handlers.onMessage,
        toLegacyShapeMessage(res, {
          ...(message.requestId ? { requestId: message.requestId } : {}),
        })
      );
      return;
    }

    if (message.type === 'shape-subscribe') {
      const shape = message.shape ?? message.spec ?? {};
      if (!checkSubLimit(message.subscriptionId)) return;
      const res = await syncShape({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape,
      });
      if (isStaleOrClosed(startGen)) return;
      let visibleIds: Set<DocId> | undefined;
      if (res.control !== 'must-refetch' && message.cursor) {
        visibleIds = await listVisibleDocIds(shape, effectiveGrant);
        if (isStaleOrClosed(startGen)) return;
      }
      commitShapeSubscription(message, shape, res, visibleIds);
      return;
    }

    if (message.type === 'shape-unsubscribe') {
      peer.subs.delete(message.subscriptionId);
      return;
    }

    if (message.type === 'doc-open') {
      const opened = await openDocument(message.docId, effectiveGrant);
      if (isStaleOrClosed(startGen)) return;
      if (!opened?.entry.summary) {
        safeNotifyPeer(handlers.onMessage, {
          code: 'not-found',
          message: `Access denied or missing doc "${message.docId}"`,
          ...(message.requestId ? { requestId: message.requestId } : {}),
          type: 'error',
        });
        return;
      }
      const openId =
        opened.entry.docId ?? opened.entry.summary.id ?? opened.rawSummary.id;
      const fullSummary = ensureSummary(openId, opened.entry);
      peer.openDocs.set(openId, {
        ...(opened.entry.document !== undefined
          ? { deliveredDocument: opened.entry.document }
          : {}),
        deliveredSummary: fullSummary,
        ...(opened.rawDoc !== undefined ? { rawDoc: opened.rawDoc } : {}),
        rawSummary: opened.rawSummary,
      });
      safeNotifyPeer(handlers.onMessage, {
        docId: openId,
        ...(opened.entry.document ? { document: opened.entry.document } : {}),
        ...(message.requestId ? { requestId: message.requestId } : {}),
        summary: fullSummary,
        type: 'doc-snapshot',
        version: opened.entry.version,
      });
      return;
    }

    if (message.type === 'doc-close') {
      peer.openDocs.delete(message.docId);
      return;
    }

    if (message.type === 'workspace-submit') {
      await handleWorkspaceSubmit({
        deleteDocument,
        liveEffectiveGrant,
        message,
        onMessage: handlers.onMessage,
        peer,
        putDocument,
      });
    }
  };

  return {
    close: () => {
      closePeerState(peer, peers);
    },
    peerId,
    send,
  };
}
