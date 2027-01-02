import type { DocumentJSON } from '../../core';
import type {
  DocId,
  DocSummary,
  ShapeSpec,
  WorkspaceWireServerMessage,
} from '../types';
import { sameValue } from '../value-utils.internal';
import {
  type WorkspaceGrant,
  computeGrantProjectionKey,
  computeShapeHandle,
} from './acl';
import {
  type GrantedDoc,
  type WorkspaceProjection,
  authorizeAndRedactForGrant,
} from './projection';
import type { WorkspaceShapeSyncResult } from './types';

export interface PeerSub {
  /** The last write that the client knows from its answer. Infinity until there is an answer. */
  readonly offset: number;
  readonly shape: ShapeSpec;
  readonly subscriptionId: string;
  readonly visibleIds: Set<DocId>;
}

interface OpenDocRecord {
  readonly deliveredDocument?: DocumentJSON;
  readonly deliveredSummary: DocSummary;
  readonly rawDoc?: DocumentJSON;
  readonly rawSummary: DocSummary;
}

export interface ConnectedPeer {
  authorized: boolean;
  closed: boolean;
  /** It always names its generation, so that live cursors and resumed ones get the same key. */
  grant: WorkspaceGrant & Readonly<{ grantGeneration: number }>;
  readonly onClose: (reason?: string) => void;
  readonly onMessage: (message: WorkspaceWireServerMessage) => void;
  readonly openDocs: Map<DocId, OpenDocRecord>;
  readonly peerId: string;
  readonly subs: Map<string, PeerSub>;
}

/** A handler that throws must not stop other peers or a write that the storage already has. */
function callHandler(call: () => void): void {
  try {
    call();
  } catch {
    // The peer owns its handler.
  }
}

export const notifyPeer = (
  peer: ConnectedPeer,
  message: WorkspaceWireServerMessage
): void => {
  callHandler(() => {
    peer.onMessage(message);
  });
};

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
  callHandler(() => {
    peer.onClose(reason);
  });
}

export const notifyShape = (
  peer: ConnectedPeer,
  res: WorkspaceShapeSyncResult,
  ids: Readonly<{ requestId?: string; subscriptionId?: string }>
): void => {
  notifyPeer(
    peer,
    res.control === 'must-refetch'
      ? { ...res, ...ids, type: 'shape-reset' }
      : { ...res, ...ids, type: 'shape-delta' }
  );
};

const isProjectionChanged = (next: GrantedDoc, record: OpenDocRecord) =>
  !sameValue(next.summary, record.deliveredSummary) ||
  !sameValue(next.document, record.deliveredDocument);

function revokePeerOpenDoc(peer: ConnectedPeer, docId: DocId): void {
  peer.openDocs.delete(docId);
  notifyPeer(peer, { docId, reason: 'acl-changed', type: 'doc-revoked' });
}

/** Takes an open document away from a peer that may no longer see it as it was delivered. */
export function refreshPeerOpenDoc(
  peer: ConnectedPeer,
  docId: DocId,
  summary: DocSummary | undefined,
  doc: DocumentJSON | undefined,
  projection?: WorkspaceProjection
): void {
  const record = peer.openDocs.get(docId);
  if (!record) return;
  if (!summary) {
    peer.openDocs.delete(docId);
    return;
  }
  const next = authorizeAndRedactForGrant(
    docId,
    summary,
    doc,
    peer.grant,
    projection
  );
  if (!next || (next.isRedacted && isProjectionChanged(next, record))) {
    revokePeerOpenDoc(peer, docId);
    return;
  }
  peer.openDocs.set(docId, {
    ...record,
    ...(doc ? { rawDoc: doc } : {}),
    rawSummary: summary,
  });
}

export function applyPeerGrantUpdate(
  peers: Map<string, ConnectedPeer>,
  peerId: string,
  nextGrant: WorkspaceGrant | null,
  projection?: WorkspaceProjection
): void {
  const peer = peers.get(peerId);
  if (!peer) return;
  if (!nextGrant) {
    // A write of this peer can still wait for its turn.
    peer.grant = { ...peer.grant, access: 'none' };
    closePeerState(peer, peers, 'grant-revoked');
    return;
  }
  const grantGeneration = Math.max(
    peer.grant.grantGeneration + 1,
    nextGrant.grantGeneration ?? 1
  );
  const grant = { ...nextGrant, grantGeneration };
  peer.grant = grant;
  peer.authorized = true;
  const projectionKey = computeGrantProjectionKey(grant);
  const subs = [...peer.subs.values()];
  peer.subs.clear();
  for (const { shape, subscriptionId } of subs) {
    notifyPeer(peer, {
      control: 'must-refetch',
      grantGeneration,
      handle: computeShapeHandle(shape, projectionKey),
      reason: 'acl-changed',
      subscriptionId,
      type: 'shape-reset',
    });
  }
  for (const [docId, record] of [...peer.openDocs]) {
    const next = authorizeAndRedactForGrant(
      docId,
      record.rawSummary,
      record.rawDoc,
      grant,
      projection
    );
    if (!next || isProjectionChanged(next, record)) {
      revokePeerOpenDoc(peer, docId);
    }
  }
}
