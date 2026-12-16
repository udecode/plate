import { cloneValue, type DocumentValue, sameValue } from '../../core';
import {
  type DocId,
  type DocSummary,
  parseDocId,
  type ShapeSpec,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
} from '../types';
import {
  computeGrantProjectionKey,
  computeShapeHandle,
  hasGrantLens,
  isIdentityLens,
  projectSummaryForGrant,
  resolveGrantLens,
  type WorkspaceGrant,
} from './acl';
import type { WorkspaceServerStorageEntry } from './storage';
import type {
  WorkspaceAuthRequest,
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

export interface OpenDocRecord {
  readonly deliveredDocument?: DocumentValue;
  readonly deliveredSummary: DocSummary;
  readonly rawDoc?: DocumentValue;
  readonly rawSummary: DocSummary;
}

export interface ConnectedPeer {
  authorized: boolean;
  closed: boolean;
  grant: WorkspaceGrant;
  grantGeneration: number;
  readonly onClose: (reason?: string) => void;
  readonly onMessage: (message: WorkspaceWireServerMessage) => void;
  readonly openDocs: Map<DocId, OpenDocRecord>;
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

  const emitShapeSubscribeResult = (
    message: Extract<WorkspaceWireClientMessage, { type: 'shape-subscribe' }>,
    res: WorkspaceShapeSyncResult
  ): void => {
    const usesSpecProtocol =
      message.spec !== undefined && message.shape === undefined;
    if (usesSpecProtocol) {
      if (res.control === 'must-refetch') {
        safeNotifyPeer(handlers.onMessage, {
          grantGeneration: res.grantGeneration,
          handle: res.handle,
          kind: 'must-refetch',
          reason: res.reason,
          subscriptionId: message.subscriptionId,
          type: 'shape-control',
        });
      } else {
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
      }
      return;
    }
    safeNotifyPeer(
      handlers.onMessage,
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
  };

  const send = (message: WorkspaceWireClientMessage): Promise<void> => {
    if (peer.closed) return Promise.resolve();
    if (message.type === 'ping') {
      safeNotifyPeer(handlers.onMessage, { ts: message.ts, type: 'pong' });
      return Promise.resolve();
    }
    // Synchronous fast path for already-authorized peers on synchronous storage (e.g. DO SQLite / collab-do HTTP handlers).
    if (
      peer.authorized &&
      message.type === 'shape-subscribe' &&
      !message.cursor &&
      syncShapeSync
    ) {
      const shape = message.shape ?? message.spec ?? {};
      if (
        !peer.subs.has(message.subscriptionId) &&
        peer.subs.size >= maxPeerSubs
      ) {
        safeNotifyPeer(handlers.onMessage, {
          code: 'subscription-limit',
          message: `Maximum active subscriptions (${maxPeerSubs}) reached`,
          type: 'error',
        });
        return Promise.resolve();
      }
      const syncRes = syncShapeSync({
        cursor: message.cursor,
        grant: liveEffectiveGrant(),
        shape,
      });
      if (syncRes !== null) {
        if (syncRes.control === 'must-refetch') {
          peer.subs.delete(message.subscriptionId);
        } else {
          const visibleIds = new Set<DocId>();
          for (const d of syncRes.docs) visibleIds.add(d.id);
          peer.subs.set(message.subscriptionId, {
            shape,
            subscriptionId: message.subscriptionId,
            visibleIds,
          });
        }
        emitShapeSubscribeResult(message, syncRes);
        return Promise.resolve();
      }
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
      const shape = message.shape ?? message.spec ?? {};
      if (
        !peer.subs.has(message.subscriptionId) &&
        peer.subs.size >= maxPeerSubs
      ) {
        safeNotifyPeer(handlers.onMessage, {
          code: 'subscription-limit',
          message: `Maximum active subscriptions (${maxPeerSubs}) reached`,
          type: 'error',
        });
        return;
      }
      const res = await syncShape({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape,
      });
      if (isStaleOrClosed(startGen)) return;
      if (res.control === 'must-refetch') {
        peer.subs.delete(message.subscriptionId);
        emitShapeSubscribeResult(message, res);
        return;
      }
      let visibleIds: Set<DocId>;
      if (message.cursor) {
        visibleIds = await listVisibleDocIds(shape, effectiveGrant);
        if (isStaleOrClosed(startGen)) return;
      } else {
        visibleIds = new Set<DocId>();
        for (const d of res.docs) visibleIds.add(d.id);
      }
      peer.subs.set(message.subscriptionId, {
        shape,
        subscriptionId: message.subscriptionId,
        visibleIds,
      });
      emitShapeSubscribeResult(message, res);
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
      peer.openDocs.set(opened.entry.summary.id, {
        ...(opened.entry.document !== undefined
          ? { deliveredDocument: opened.entry.document }
          : {}),
        deliveredSummary: opened.entry.summary,
        ...(opened.rawDoc !== undefined ? { rawDoc: opened.rawDoc } : {}),
        rawSummary: opened.rawSummary,
      });
      safeNotifyPeer(handlers.onMessage, {
        docId: opened.entry.summary.id,
        ...(opened.entry.document ? { document: opened.entry.document } : {}),
        ...(message.requestId ? { requestId: message.requestId } : {}),
        summary: opened.entry.summary,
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
      if (message.writes !== undefined && !Array.isArray(message.writes)) {
        safeNotifyPeer(handlers.onMessage, {
          code: 'invalid-request',
          message: 'workspace-submit writes must be an array',
          ...(message.requestId ? { requestId: message.requestId } : {}),
          type: 'error',
        });
        return;
      }
      const accepted: DocId[] = [];
      const rejected: Array<{
        readonly docId: DocId;
        readonly reason: string;
      }> = [];
      const writes = message.writes ?? [];
      for (const item of writes) {
        if (peer.closed || !peer.authorized) return;
        const currentGrant = liveEffectiveGrant();
        if (!item || typeof item !== 'object') {
          rejected.push({
            docId: '' as DocId,
            reason: 'invalid-write-item',
          });
          continue;
        }
        const validDocId = parseDocId(item.docId);
        if (!validDocId) {
          rejected.push({
            docId: String(item.docId ?? '') as DocId,
            reason: 'invalid-doc-id',
          });
          continue;
        }
        if (item.op !== 'put' && item.op !== 'delete') {
          rejected.push({
            docId: validDocId,
            reason: `unsupported-op:${String((item as { op?: unknown }).op)}`,
          });
          continue;
        }
        try {
          if (item.op === 'delete') {
            await deleteDocument(validDocId, currentGrant);
          } else {
            await putDocument(
              {
                docId: validDocId,
                ...(item.document !== undefined
                  ? { document: item.document as DocumentValue }
                  : {}),
                ...(item.properties !== undefined
                  ? { properties: item.properties }
                  : {}),
                ...(item.title !== undefined ? { title: item.title } : {}),
              },
              currentGrant
            );
          }
          accepted.push(validDocId);
        } catch (error) {
          rejected.push({
            docId: validDocId,
            reason: error instanceof Error ? error.message : 'write-denied',
          });
        }
      }
      if (peer.closed) return;
      safeNotifyPeer(handlers.onMessage, {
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
      try {
        handlers.onClose();
      } catch {
        // Ignore close handler failure
      }
    },
    peerId,
    send,
  };
}

export function applyPeerGrantUpdate(
  peers: Map<string, ConnectedPeer>,
  peerId: string,
  nextGrant: WorkspaceGrant | null,
  evaluateOpenDoc?: (
    docId: DocId,
    grant: WorkspaceGrant,
    record: OpenDocRecord
  ) => {
    readonly document?: DocumentValue;
    readonly summary: DocSummary;
  } | null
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
  peer.authorized = true;
  peer.grantGeneration = Math.max(
    peer.grantGeneration + 1,
    nextGrant.grantGeneration ?? peer.grantGeneration + 1
  );
  const projectionKey = computeGrantProjectionKey(nextGrant);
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
  for (const [openId, record] of [...peer.openDocs.entries()]) {
    let revoke = false;
    if (evaluateOpenDoc) {
      const next = evaluateOpenDoc(openId, nextGrant, record);
      if (
        !next ||
        !sameValue(next.summary, record.deliveredSummary) ||
        !sameValue(next.document, record.deliveredDocument)
      ) {
        revoke = true;
      }
    } else {
      const projected = projectSummaryForGrant(nextGrant, record.rawSummary);
      if (!projected || !sameValue(projected, record.deliveredSummary)) {
        revoke = true;
      } else if (hasGrantLens(nextGrant)) {
        try {
          const lens = resolveGrantLens(
            nextGrant,
            openId,
            cloneValue(record.rawSummary)
          );
          if (lens && !isIdentityLens(lens)) {
            if (!record.rawDoc) {
              revoke = true;
            } else {
              const nextDoc = lens.projectValue(cloneValue(record.rawDoc));
              if (!sameValue(nextDoc, record.deliveredDocument)) {
                revoke = true;
              }
            }
          }
        } catch {
          revoke = true;
        }
      }
    }
    if (revoke) {
      peer.openDocs.delete(openId);
      safeNotifyPeer(peer.onMessage, {
        docId: openId,
        reason: 'acl-changed',
        type: 'doc-revoked',
      });
    }
  }
}
