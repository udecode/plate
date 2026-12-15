import type { DocumentValue } from '../../core';
import {
  type DocId,
  type DocSummary,
  parseDocId,
  type ShapeSpec,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
} from '../types';
import {
  canReadEntry,
  computeShapeHandle,
  resolveGrantAccess,
  resolveProjectionKey,
  type WorkspaceGrant,
} from './acl';
import type { WorkspaceServerStorageEntry } from './storage';
import type {
  WorkspacePeerHandle,
  WorkspacePutDocumentInput,
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
} from './types';

function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

interface PeerSub {
  readonly protocol: 'delta' | 'split';
  readonly shape: ShapeSpec;
  readonly subscriptionId: string;
  readonly visibleIds: Set<DocId>;
}

export interface ConnectedPeer {
  authorized: boolean;
  closed: boolean;
  grant: WorkspaceGrant;
  grantGeneration: number;
  grantOverridden: boolean;
  readonly onClose: (reason?: string) => void;
  readonly onMessage: (message: WorkspaceWireServerMessage) => void;
  readonly openDocs: Map<DocId, DocSummary>;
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
  readonly createId?: () => DocId;
  readonly deleteDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<boolean> | boolean;
  readonly getDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) =>
    | Promise<WorkspaceServerStorageEntry | null>
    | WorkspaceServerStorageEntry
    | null;
  readonly handlers: Readonly<{
    onClose: (reason?: string) => void;
    onMessage: (message: WorkspaceWireServerMessage) => void;
  }>;
  readonly listVisibleDocIds: (
    grant: WorkspaceGrant,
    shape: ShapeSpec
  ) => Promise<Set<DocId>> | Set<DocId>;
  readonly maxPeerSubs: number;
  readonly peerId: string;
  readonly peers: Map<string, ConnectedPeer>;
  readonly putDocument: (
    input: WorkspacePutDocumentInput,
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry> | WorkspaceServerStorageEntry;
  readonly req: {
    readonly actor?: string;
    readonly grant?: WorkspaceGrant;
    readonly token?: string;
  };
  readonly syncShape: (
    request: WorkspaceShapeSyncRequest
  ) => Promise<WorkspaceShapeSyncResult> | WorkspaceShapeSyncResult;
}): WorkspacePeerHandle {
  const {
    authorize,
    createId,
    deleteDocument,
    getDocument,
    handlers,
    listVisibleDocIds,
    maxPeerSubs,
    peerId,
    peers,
    putDocument,
    req,
    syncShape,
  } = params;

  let syncGrant: WorkspaceGrant | null = req.grant ?? null;
  let grantPromise: Promise<WorkspaceGrant | null> | null = null;

  if (!syncGrant && authorize) {
    // Invoke authorize(req) synchronously inside connect() so one-time nonce grants
    // deleted in caller finally blocks are read before connect() returns.
    try {
      const raw = authorize(req);
      if (isThenable(raw)) {
        grantPromise = Promise.resolve(raw).catch(() => null);
      } else {
        syncGrant = raw ?? null;
      }
    } catch {
      syncGrant = null;
    }
  }

  const peer: ConnectedPeer = {
    authorized: syncGrant !== null,
    closed: false,
    grant: syncGrant ?? { access: 'none', actor: req.actor ?? 'anon' },
    grantGeneration: syncGrant?.grantGeneration ?? 1,
    grantOverridden: false,
    onClose: handlers.onClose,
    onMessage: handlers.onMessage,
    openDocs: new Map(),
    peerId,
    subs: new Map(),
  };
  // Register peer immediately so updateGrant(peerId, null) revokes pending async peers too.
  peers.set(peerId, peer);

  const ensureAuthorizedMaybeSync = ():
    | WorkspaceGrant
    | null
    | Promise<WorkspaceGrant | null> => {
    if (peer.closed) return null;
    if (peer.authorized) return peer.grant;
    if (!grantPromise) return null;
    return grantPromise.then((resolved) => {
      if (peer.closed) return null;
      if (peer.grantOverridden) {
        return peer.authorized ? peer.grant : null;
      }
      if (!resolved) return null;
      peer.grant = resolved;
      peer.grantGeneration = resolved.grantGeneration ?? 1;
      peer.authorized = true;
      return resolved;
    });
  };

  let createdDocSeq = 1;
  const mintDocId = (): DocId => {
    if (createId) return createId();
    const id = `doc_${Date.now().toString(36)}_${createdDocSeq}`;
    createdDocSeq += 1;
    const parsed = parseDocId(id);
    if (!parsed) throw new TypeError(`Invalid minted docId "${id}"`);
    return parsed;
  };

  const isPeerClosed = (): boolean => peer.closed;

  const emitSubscribeResponse = (
    message: Extract<
      WorkspaceWireClientMessage,
      { readonly type: 'shape-subscribe' }
    >,
    shapeSpec: ShapeSpec,
    useSplitProtocol: boolean,
    res: WorkspaceShapeSyncResult,
    visibleIds: Set<DocId> | null
  ): void => {
    if (isPeerClosed()) return;
    if (res.control === 'must-refetch') {
      peer.subs.delete(message.subscriptionId);
      if (useSplitProtocol) {
        handlers.onMessage({
          grantGeneration: res.grantGeneration,
          handle: res.handle,
          kind: 'must-refetch',
          reason: res.reason,
          subscriptionId: message.subscriptionId,
          type: 'shape-control',
        });
      } else {
        handlers.onMessage({
          ...res,
          subscriptionId: message.subscriptionId,
          type: 'shape-reset',
        });
      }
      return;
    }

    const tracked = visibleIds ?? new Set<DocId>();
    if (!visibleIds) {
      for (const d of res.docs) tracked.add(d.id);
    }
    peer.subs.set(message.subscriptionId, {
      protocol: useSplitProtocol ? 'split' : 'delta',
      shape: shapeSpec,
      subscriptionId: message.subscriptionId,
      visibleIds: tracked,
    });

    if (useSplitProtocol) {
      if (res.ops.length > 0) {
        handlers.onMessage({
          grantGeneration: res.grantGeneration,
          ops: res.ops,
          subscriptionId: message.subscriptionId,
          type: 'shape-data',
        });
      }
      handlers.onMessage({
        grantGeneration: res.grantGeneration,
        handle: res.cursor.handle,
        kind: 'up-to-date',
        offset: res.cursor.offset,
        subscriptionId: message.subscriptionId,
        type: 'shape-control',
      });
    } else {
      handlers.onMessage({
        ...res,
        subscriptionId: message.subscriptionId,
        type: 'shape-delta',
      });
    }
  };

  const handleAuthorizedMessage = (
    message: Exclude<WorkspaceWireClientMessage, { readonly type: 'ping' }>,
    resolved: WorkspaceGrant
  ): void | Promise<void> => {
    if (isPeerClosed()) return;
    const effectiveGrant: WorkspaceGrant = {
      ...resolved,
      grantGeneration: peer.grantGeneration,
    };

    if (message.type === 'shape-sync') {
      const shapeSpec = message.shape ?? message.spec ?? {};
      const resOrP = syncShape({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape: shapeSpec,
      });
      const finish = (res: WorkspaceShapeSyncResult): void => {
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
      };
      if (isThenable(resOrP)) return resOrP.then(finish);
      finish(resOrP);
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
      const useSplitProtocol =
        message.spec !== undefined && message.shape === undefined;
      const shapeSpec = message.shape ?? message.spec ?? {};
      const resOrP = syncShape({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape: shapeSpec,
      });
      const afterSync = (
        res: WorkspaceShapeSyncResult
      ): void | Promise<void> => {
        if (isPeerClosed()) return;
        if (res.control === 'up-to-date' && message.cursor) {
          // Resumed subscriptions must track the full currently visible set so
          // subsequent deletes/move-outs of unchanged docs broadcast cleanly.
          const visOrP = listVisibleDocIds(effectiveGrant, shapeSpec);
          if (isThenable(visOrP)) {
            return visOrP.then((vis) =>
              emitSubscribeResponse(
                message,
                shapeSpec,
                useSplitProtocol,
                res,
                vis
              )
            );
          }
          emitSubscribeResponse(
            message,
            shapeSpec,
            useSplitProtocol,
            res,
            visOrP
          );
          return;
        }
        emitSubscribeResponse(message, shapeSpec, useSplitProtocol, res, null);
      };
      return isThenable(resOrP) ? resOrP.then(afterSync) : afterSync(resOrP);
    }

    if (message.type === 'shape-unsubscribe') {
      peer.subs.delete(message.subscriptionId);
      return;
    }

    if (message.type === 'doc-open') {
      const entryOrP = getDocument(message.docId, effectiveGrant);
      const finish = (entry: WorkspaceServerStorageEntry | null): void => {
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
        peer.openDocs.set(entry.summary.id, entry.summary);
        const access = resolveGrantAccess(
          effectiveGrant,
          entry.summary.id,
          entry.summary
        );
        const projected = Boolean(
          effectiveGrant.lens?.(entry.summary.id, entry.summary)
        );
        handlers.onMessage({
          access,
          docId: entry.summary.id,
          ...(entry.document ? { document: entry.document } : {}),
          projected,
          ...(message.requestId ? { requestId: message.requestId } : {}),
          summary: entry.summary,
          type: 'doc-snapshot',
          version: entry.version,
        });
      };
      if (isThenable(entryOrP)) return entryOrP.then(finish);
      finish(entryOrP);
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

      interface NormalizedWrite {
        readonly docId: DocId;
        readonly document?: DocumentValue;
        readonly op: 'delete' | 'put';
        readonly properties?: Readonly<Record<string, unknown>>;
        readonly title?: string;
      }

      const normalizedWrites: NormalizedWrite[] = [];
      if (message.writes) {
        for (const item of message.writes) {
          if (item.op === 'delete') {
            normalizedWrites.push({ docId: item.docId, op: 'delete' });
          } else {
            normalizedWrites.push({
              docId: item.docId,
              ...(item.document
                ? { document: item.document as DocumentValue }
                : {}),
              op: 'put',
              ...(item.properties ? { properties: item.properties } : {}),
              ...(item.title !== undefined ? { title: item.title } : {}),
            });
          }
        }
      }
      if (message.creates) {
        for (const item of message.creates) {
          const id = item.docId ?? mintDocId();
          const doc = item.document ?? item.initialValue;
          normalizedWrites.push({
            docId: id,
            ...(doc ? { document: doc } : {}),
            op: 'put',
            ...(item.properties ? { properties: item.properties } : {}),
            ...(item.title !== undefined ? { title: item.title } : {}),
          });
        }
      }
      if (message.docs) {
        for (const item of message.docs) {
          const doc = item.document ?? item.value;
          normalizedWrites.push({
            docId: item.docId,
            ...(doc ? { document: doc } : {}),
            op: 'put',
            ...(item.properties ? { properties: item.properties } : {}),
            ...(item.title !== undefined ? { title: item.title } : {}),
          });
        }
      }
      if (message.deletes) {
        for (const id of message.deletes) {
          normalizedWrites.push({ docId: id, op: 'delete' });
        }
      }

      const emitReceipt = (): void => {
        if (peer.closed) return;
        const ok = rejected.length === 0;
        const firstReason = rejected[0]?.reason;
        const statusReason = firstReason
          ? firstReason.toLowerCase().includes('denied')
            ? 'write-denied'
            : firstReason
          : undefined;
        handlers.onMessage({
          ok,
          receipt: {
            accepted,
            grantGeneration: peer.grantGeneration,
            ...(statusReason ? { reason: statusReason } : {}),
            ...(rejected.length > 0 ? { rejected } : {}),
            status: ok ? 'committed' : 'refused',
            ...(message.txid !== undefined ? { txid: message.txid } : {}),
          },
          ...(message.requestId ? { requestId: message.requestId } : {}),
          type: 'workspace-receipt',
        });
      };

      const runNext = (index: number): void | Promise<void> => {
        for (let i = index; i < normalizedWrites.length; i += 1) {
          const item = normalizedWrites[i];
          try {
            const opRes =
              item.op === 'delete'
                ? deleteDocument(item.docId, effectiveGrant)
                : putDocument(
                    {
                      docId: item.docId,
                      ...(item.document ? { document: item.document } : {}),
                      ...(item.properties
                        ? { properties: item.properties }
                        : {}),
                      ...(item.title !== undefined
                        ? { title: item.title }
                        : {}),
                    },
                    effectiveGrant
                  );
            if (isThenable(opRes)) {
              return Promise.resolve(opRes)
                .then(
                  () => {
                    accepted.push(item.docId);
                  },
                  (error: unknown) => {
                    rejected.push({
                      docId: item.docId,
                      reason:
                        error instanceof Error ? error.message : 'write-denied',
                    });
                  }
                )
                .then(() => runNext(i + 1));
            }
            accepted.push(item.docId);
          } catch (error) {
            rejected.push({
              docId: item.docId,
              reason: error instanceof Error ? error.message : 'write-denied',
            });
          }
        }
        emitReceipt();
      };

      return runNext(0);
    }
  };

  const send = (message: WorkspaceWireClientMessage): Promise<void> => {
    if (isPeerClosed()) return Promise.resolve();
    if (message.type === 'ping') {
      handlers.onMessage({ ts: message.ts, type: 'pong' });
      return Promise.resolve();
    }
    const authOrP = ensureAuthorizedMaybeSync();
    const afterAuth = (
      resolved: WorkspaceGrant | null
    ): void | Promise<void> => {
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
      return handleAuthorizedMessage(message, resolved);
    };

    if (isThenable(authOrP)) {
      return authOrP.then(afterAuth);
    }
    const res = afterAuth(authOrP);
    return isThenable(res) ? Promise.resolve(res) : Promise.resolve();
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
    peer.grantOverridden = true;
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
  peer.grantOverridden = true;
  peer.grantGeneration = nextGrant.grantGeneration ?? peer.grantGeneration + 1;
  const projectionKey = resolveProjectionKey(nextGrant);
  for (const sub of peer.subs.values()) {
    sub.visibleIds.clear();
    const handle = computeShapeHandle(sub.shape, projectionKey);
    if (sub.protocol === 'split') {
      safeNotifyPeer(peer.onMessage, {
        grantGeneration: peer.grantGeneration,
        handle,
        kind: 'must-refetch',
        reason: 'acl-changed',
        subscriptionId: sub.subscriptionId,
        type: 'shape-control',
      });
    } else {
      safeNotifyPeer(peer.onMessage, {
        control: 'must-refetch',
        grantGeneration: peer.grantGeneration,
        handle,
        reason: 'acl-changed',
        subscriptionId: sub.subscriptionId,
        type: 'shape-reset',
      });
    }
  }
  for (const [openId, openSummary] of [...peer.openDocs.entries()]) {
    if (!canReadEntry(nextGrant, openSummary)) {
      peer.openDocs.delete(openId);
      safeNotifyPeer(peer.onMessage, {
        docId: openId,
        reason: 'acl-changed',
        type: 'doc-revoked',
      });
    }
  }
}
