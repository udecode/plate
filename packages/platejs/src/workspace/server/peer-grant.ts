import type { DocumentJSON } from '../../core';
import {
  type DocId,
  type DocSummary,
  type ShapeCursor,
  type ShapeSpec,
  type WorkspaceShapeOp,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
  evaluateShapeFilter,
  parseDocId,
} from '../types';
import { sameValue } from '../value-utils.internal';
import {
  type WorkspaceGrant,
  computeGrantProjectionKey,
  computeShapeHandle,
} from './acl';
import {
  type WorkspaceProjection,
  authorizeAndRedactForGrant,
  hasActiveGrantLens,
} from './projection';
import type { WorkspaceServerStorageEntry } from './storage';
import type {
  WorkspacePutDocumentInput,
  WorkspaceShapeSyncResult,
} from './types';

interface PeerSub {
  readonly shape: ShapeSpec;
  readonly subscriptionId: string;
  readonly visibleIds: Set<DocId>;
}

export interface OpenDocRecord {
  readonly deliveredDocument?: DocumentJSON;
  readonly deliveredSummary: DocSummary;
  readonly rawDoc?: DocumentJSON;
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

type WorkspaceSubmitMessage = Extract<
  WorkspaceWireClientMessage,
  { type: 'workspace-submit' }
>;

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

export function closePeerState(
  peer: ConnectedPeer,
  peers: Map<string, ConnectedPeer>,
  reason?: string
): void {
  if (peer.closed) return;
  peer.closed = true;
  peer.authorized = false;
  peer.subs.clear();
  peer.openDocs.clear();
  peers.delete(peer.peerId);
  try {
    peer.onClose(reason);
  } catch {
    // Ignore close handler failure.
  }
}

export function toLegacyShapeMessage(
  res: WorkspaceShapeSyncResult,
  extra: Readonly<{ requestId?: string; subscriptionId?: string }>
): WorkspaceWireServerMessage {
  return res.control === 'must-refetch'
    ? { ...res, ...extra, type: 'shape-reset' }
    : { ...res, ...extra, type: 'shape-delta' };
}

function isOpenDocProjectionChanged(
  next: { readonly document?: DocumentJSON; readonly summary: DocSummary },
  record: OpenDocRecord
): boolean {
  return (
    !sameValue(next.summary, record.deliveredSummary) ||
    !sameValue(next.document, record.deliveredDocument)
  );
}

function revokePeerOpenDoc(peer: ConnectedPeer, docId: DocId): void {
  peer.openDocs.delete(docId);
  safeNotifyPeer(peer.onMessage, {
    docId,
    reason: 'acl-changed',
    type: 'doc-revoked',
  });
}

export function notifyPeersOnMutation(
  ctx: {
    readonly makeCursor: (
      handle: string,
      offset: number,
      grantGeneration: number,
      projectionKey: string
    ) => ShapeCursor;
    readonly peers: ReadonlyMap<string, ConnectedPeer>;
    readonly projection?: WorkspaceProjection;
    readonly recordCursorVisibleIds: (
      handle: string,
      offset: number,
      visible: ReadonlySet<DocId>
    ) => void;
    readonly resolveLimit: (shape: ShapeSpec) => number;
  },
  docId: DocId,
  op: 'delete' | 'upsert',
  summary: DocSummary | undefined,
  entrySeq: number,
  doc?: DocumentJSON
): void {
  for (const peer of ctx.peers.values()) {
    if (peer.closed || !peer.authorized) continue;
    const projectionKey = computeGrantProjectionKey(peer.grant);
    const grantGen = peer.grantGeneration;
    for (const sub of peer.subs.values()) {
      const handle = computeShapeHandle(sub.shape, projectionKey);
      const limit = ctx.resolveLimit(sub.shape);
      const wasVisible = sub.visibleIds.has(docId);
      const projected =
        op === 'upsert' && summary
          ? (authorizeAndRedactForGrant(
              summary.id,
              summary,
              doc,
              peer.grant,
              ctx.projection
            )?.summary ?? null)
          : null;
      const matches =
        projected !== null && evaluateShapeFilter(projected, sub.shape.where);
      let delta:
        | {
            readonly docs: readonly DocSummary[];
            readonly op: WorkspaceShapeOp;
          }
        | undefined;
      if (matches && projected && (wasVisible || sub.visibleIds.size < limit)) {
        sub.visibleIds.add(docId);
        delta = {
          docs: [projected],
          op: {
            docId,
            id: docId,
            op: 'upsert',
            seq: entrySeq,
            summary: projected,
          },
        };
      } else if (wasVisible && (!matches || limit === 0)) {
        sub.visibleIds.delete(docId);
        delta = {
          docs: [],
          op: { docId, id: docId, op: 'delete', seq: entrySeq },
        };
      }
      if (!delta) continue;
      if (Number.isFinite(limit)) {
        ctx.recordCursorVisibleIds(handle, entrySeq, sub.visibleIds);
      }
      safeNotifyPeer(peer.onMessage, {
        control: 'up-to-date',
        cursor: ctx.makeCursor(handle, entrySeq, grantGen, projectionKey),
        docs: delta.docs,
        grantGeneration: grantGen,
        ops: [delta.op],
        subscriptionId: sub.subscriptionId,
        type: 'shape-delta',
      });
    }
    const openRecord = peer.openDocs.get(docId);
    if (op === 'upsert' && summary && openRecord) {
      const stillReadable = authorizeAndRedactForGrant(
        docId,
        summary,
        doc,
        peer.grant,
        ctx.projection
      );
      const lensChanged =
        stillReadable !== null &&
        hasActiveGrantLens(peer.grant, docId, summary) &&
        isOpenDocProjectionChanged(stillReadable, openRecord);
      if (!stillReadable || lensChanged) {
        revokePeerOpenDoc(peer, docId);
      } else {
        peer.openDocs.set(docId, {
          ...openRecord,
          ...(doc !== undefined ? { rawDoc: doc } : {}),
          rawSummary: summary,
        });
      }
    } else if (op === 'delete') {
      peer.openDocs.delete(docId);
    }
  }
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
    readonly document?: DocumentJSON;
    readonly summary: DocSummary;
  } | null
): void {
  const peer = peers.get(peerId);
  if (!peer || peer.closed) return;
  if (!nextGrant) {
    closePeerState(peer, peers, 'grant-revoked');
    return;
  }
  peer.grant = nextGrant;
  peer.authorized = true;
  peer.grantGeneration = Math.max(
    peer.grantGeneration + 1,
    nextGrant.grantGeneration ?? peer.grantGeneration + 1
  );
  const projectionKey = computeGrantProjectionKey(nextGrant);
  const subsToReset = [...peer.subs.values()];
  peer.subs.clear();
  for (const sub of subsToReset) {
    safeNotifyPeer(peer.onMessage, {
      control: 'must-refetch',
      grantGeneration: peer.grantGeneration,
      handle: computeShapeHandle(sub.shape, projectionKey),
      reason: 'acl-changed',
      subscriptionId: sub.subscriptionId,
      type: 'shape-reset',
    });
  }
  for (const [openId, record] of [...peer.openDocs.entries()]) {
    const next = evaluateOpenDoc
      ? evaluateOpenDoc(openId, nextGrant, record)
      : authorizeAndRedactForGrant(
          openId,
          record.rawSummary,
          record.rawDoc,
          nextGrant
        );
    if (!next || isOpenDocProjectionChanged(next, record)) {
      revokePeerOpenDoc(peer, openId);
    }
  }
}

export function tryRejectSyncWrite(
  peer: ConnectedPeer,
  message: WorkspaceSubmitMessage,
  onMessage: (message: WorkspaceWireServerMessage) => void
): boolean {
  const msgRec = message as {
    readonly creates?: ReadonlyArray<{ readonly docId?: string }>;
    readonly deletes?: readonly string[];
    readonly docs?: ReadonlyArray<{ readonly docId?: string }>;
    readonly txid?: unknown;
    readonly writes?: ReadonlyArray<{ readonly docId?: string }>;
  };
  const grantAccess = peer.grant.access as
    | string
    | ((docId: DocId, summary: null) => string)
    | undefined;
  let writeDenied =
    !grantAccess || grantAccess === 'read' || grantAccess === 'none';
  if (!writeDenied && typeof grantAccess === 'function') {
    const targetIds: string[] = [];
    for (const list of [msgRec.creates, msgRec.docs, msgRec.writes]) {
      for (const item of list ?? []) {
        if (typeof item?.docId === 'string') targetIds.push(item.docId);
      }
    }
    for (const d of msgRec.deletes ?? []) {
      if (typeof d === 'string') targetIds.push(d);
    }
    if (targetIds.length === 0) targetIds.push('__workspace__');
    writeDenied = targetIds.some((id) => {
      const level = grantAccess(id as DocId, null);
      return level !== 'edit' && level !== 'suggest';
    });
  }
  if (!writeDenied) return false;
  safeNotifyPeer(onMessage, {
    receipt: {
      ok: false,
      reason: 'write-denied',
      status: 'refused',
      txid: typeof msgRec.txid === 'string' ? msgRec.txid : '',
    },
    ...(message.requestId ? { requestId: message.requestId } : {}),
    type: 'workspace-receipt',
  } as unknown as WorkspaceWireServerMessage);
  return true;
}

export async function handleWorkspaceSubmit(params: {
  readonly deleteDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<boolean>;
  readonly liveEffectiveGrant: () => WorkspaceGrant;
  readonly message: WorkspaceSubmitMessage;
  readonly onMessage: (message: WorkspaceWireServerMessage) => void;
  readonly peer: ConnectedPeer;
  readonly putDocument: (
    input: WorkspacePutDocumentInput,
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry>;
}): Promise<void> {
  const {
    deleteDocument,
    liveEffectiveGrant,
    message,
    onMessage,
    peer,
    putDocument,
  } = params;
  if (message.writes !== undefined && !Array.isArray(message.writes)) {
    safeNotifyPeer(onMessage, {
      code: 'invalid-request',
      message: 'workspace-submit writes must be an array',
      ...(message.requestId ? { requestId: message.requestId } : {}),
      type: 'error',
    });
    return;
  }
  const accepted: DocId[] = [];
  const rejected: Array<{ readonly docId: DocId; readonly reason: string }> =
    [];
  for (const item of message.writes ?? []) {
    if (peer.closed || !peer.authorized) return;
    const currentGrant = liveEffectiveGrant();
    if (!item || typeof item !== 'object') {
      rejected.push({ docId: '' as DocId, reason: 'invalid-write-item' });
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
              ? { document: item.document as DocumentJSON }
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
  const txid = message.txid ?? message.requestId ?? `tx_${Date.now()}`;
  safeNotifyPeer(onMessage, {
    ok: rejected.length === 0,
    receipt:
      rejected.length === 0
        ? {
            accepted,
            created: {},
            docVersions: {},
            grantGeneration: peer.grantGeneration,
            status: 'accepted',
            txid,
          }
        : {
            accepted,
            ...(rejected[0]?.docId ? { docId: rejected[0].docId } : {}),
            grantGeneration: peer.grantGeneration,
            message: rejected[0]?.reason ?? 'write-denied',
            reason: 'write-denied',
            rejected,
            status: 'refused',
            txid,
          },
    ...(message.requestId ? { requestId: message.requestId } : {}),
    type: 'workspace-receipt',
  });
}
