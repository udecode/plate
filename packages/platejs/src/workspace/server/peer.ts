import type { DocumentJSON } from '../../core';
import {
  type DocId,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
  parseDocId,
} from '../types';
import { type WorkspaceGrant, resolveGrantAccess } from './acl';
import type { ServerMutations } from './mutations';
import {
  type ConnectedPeer,
  type PeerSub,
  closePeerState,
  notifyPeer,
  toLegacyShapeMessage,
} from './peer-grant';
import { ensureSummary } from './projection';
import type { ShapeSyncRuntime } from './shape-sync';
import { type Awaitable, isThenable } from './storage';
import type {
  CreateWorkspaceSyncServerOptions,
  WorkspacePeerHandle,
  WorkspaceShapeSyncResult,
  WorkspaceSyncServer,
} from './types';

type ClientMessage<T extends WorkspaceWireClientMessage['type']> = Extract<
  WorkspaceWireClientMessage,
  { type: T }
>;
type ConnectArguments = Parameters<WorkspaceSyncServer['connect']>;

const requestIdOf = (
  message: WorkspaceWireClientMessage
): Readonly<{ requestId?: string }> =>
  'requestId' in message && message.requestId
    ? { requestId: message.requestId }
    : {};

/** Whether a submit names a document that the peer can't write at all. */
function isSubmitRefused(
  { grant }: ConnectedPeer,
  message: ClientMessage<'workspace-submit'>
): boolean {
  const lists = [message.creates, message.docs, message.writes];
  const ids: unknown[] = lists.flatMap((items) =>
    Array.isArray(items) ? items.map((item) => item?.docId) : []
  );
  if (Array.isArray(message.deletes)) ids.push(...message.deletes);
  const named = ids.filter((id) => typeof id === 'string');
  return (named.length > 0 ? named : ['__workspace__']).some((id) => {
    const level = resolveGrantAccess(grant, id as DocId, null);
    return level === 'none' || level === 'read';
  });
}

export function createConnectedPeerHandle({
  authorize,
  handlers,
  maxPeerSubs,
  mutations,
  peerId,
  peers,
  req,
  runtime,
}: Pick<CreateWorkspaceSyncServerOptions, 'authorize'> & {
  readonly handlers: ConnectArguments[1];
  readonly maxPeerSubs: number;
  readonly mutations: ServerMutations;
  readonly peerId: string;
  readonly peers: Map<string, ConnectedPeer>;
  readonly req: ConnectArguments[0];
  readonly runtime: ShapeSyncRuntime;
}): WorkspacePeerHandle {
  const actor = req.actor ?? 'anon';
  const peer: ConnectedPeer = {
    authorized: false,
    closed: false,
    grant: { access: 'none', actor, grantGeneration: 1 },
    onClose: handlers.onClose,
    onMessage: handlers.onMessage,
    openDocs: new Map(),
    peerId,
    subs: new Map(),
  };
  const notify = (message: WorkspaceWireServerMessage): void => {
    notifyPeer(peer, message);
  };
  // The peer is there before its grant, so that `destroy` and `updateGrant` reach it while `authorize` still runs.
  peers.set(peerId, peer);

  const admit = (grant: WorkspaceGrant | null): void => {
    if (!grant || peer.closed || peer.authorized) return;
    const { grantGeneration = 1 } = grant;
    peer.grant = { ...grant, grantGeneration };
    peer.authorized = true;
  };
  // `authorize` runs inside `connect`, because the caller may drop a one-time token right after that.
  const requestGrant = (): Awaitable<WorkspaceGrant | null> => {
    if (req.grant) return req.grant;
    const { token } = req;
    try {
      return (
        authorize?.({ actor, ...(token === undefined ? {} : { token }) }) ??
        null
      );
    } catch {
      return null;
    }
  };
  const answer = requestGrant();
  if (!isThenable(answer)) admit(answer);
  // A refusal is handled here already, because the peer may never send anything that waits for it.
  const pendingGrant = Promise.resolve(answer).catch(() => null);

  /** Whether the peer got another grant during a wait, so that the answer for this one can't go out. */
  const isStale = (grant: WorkspaceGrant): boolean =>
    peer.closed || peer.grant !== grant;

  const sendSubscribed = (
    message: ClientMessage<'shape-subscribe'>,
    res: WorkspaceShapeSyncResult
  ): void => {
    const { subscriptionId } = message;
    if (message.spec === undefined || message.shape !== undefined) {
      notify(toLegacyShapeMessage(res, { subscriptionId }));
      return;
    }
    if (res.control === 'up-to-date' && res.ops.length > 0) {
      notify({ ops: res.ops, subscriptionId, type: 'shape-data' });
    }
    notify({
      grantGeneration: res.grantGeneration,
      ...(res.control === 'up-to-date'
        ? {
            handle: res.cursor.handle,
            kind: 'up-to-date',
            offset: res.cursor.offset,
          }
        : { handle: res.handle, kind: 'must-refetch', reason: res.reason }),
      subscriptionId,
      type: 'shape-control',
    });
  };

  const subscribe = async (
    message: ClientMessage<'shape-subscribe'>
  ): Promise<void> => {
    const { cursor, subscriptionId } = message;
    const { grant, subs } = peer;
    const live = subs.get(subscriptionId);
    if (!live && subs.size >= maxPeerSubs) {
      notify({
        code: 'subscription-limit',
        message: `Maximum active subscriptions (${maxPeerSubs}) reached`,
        type: 'error',
      });
      return;
    }
    const shape = message.shape ?? message.spec ?? {};
    // It counts for the limit before the storage answers. Another request, a cancel or a new grant takes the place away.
    const place: PeerSub = {
      offset: Infinity,
      shape,
      subscriptionId,
      visibleIds: new Set(),
      ...live,
    };
    subs.set(subscriptionId, place);
    const hasPlace = () => subs.get(subscriptionId) === place;
    try {
      await runtime.openShape({ cursor, grant, shape }, (res, visibleIds) => {
        if (!hasPlace()) return;
        if (res.control === 'up-to-date') {
          const { offset } = res.cursor;
          subs.set(subscriptionId, { ...place, offset, shape, visibleIds });
        } else subs.delete(subscriptionId);
        sendSubscribed(message, res);
      });
    } finally {
      if (hasPlace() && place.offset === Infinity) subs.delete(subscriptionId);
    }
  };

  const openDoc = async (message: ClientMessage<'doc-open'>): Promise<void> => {
    const { grant } = peer;
    const opened = await mutations.openDocument(message.docId, grant);
    if (isStale(grant)) return;
    const docId = opened?.entry.docId;
    if (!opened || !docId) {
      notify({
        code: 'not-found',
        message: `Access denied or missing doc "${message.docId}"`,
        ...requestIdOf(message),
        type: 'error',
      });
      return;
    }
    const { entry, rawDoc, rawSummary } = opened;
    const summary = ensureSummary(docId, entry);
    peer.openDocs.set(docId, {
      deliveredDocument: entry.document,
      deliveredSummary: summary,
      rawDoc,
      rawSummary,
    });
    notify({
      docId,
      ...(entry.document ? { document: entry.document } : {}),
      ...requestIdOf(message),
      summary,
      type: 'doc-snapshot',
      version: entry.version,
    });
  };

  const submit = async (
    message: ClientMessage<'workspace-submit'>
  ): Promise<void> => {
    if (message.writes !== undefined && !Array.isArray(message.writes)) {
      notify({
        code: 'invalid-request',
        message: 'workspace-submit writes must be an array',
        ...requestIdOf(message),
        type: 'error',
      });
      return;
    }
    const readGrant = () => peer.grant;
    const accepted: DocId[] = [];
    const rejected: Array<Readonly<{ docId: DocId; reason: string }>> = [];
    for (const item of message.writes ?? []) {
      if (peer.closed || !peer.authorized) return;
      const docId = parseDocId(item?.docId);
      const reject = (reason: string) => {
        const sentId = String(item?.docId ?? '') as DocId;
        rejected.push({ docId: docId ?? sentId, reason });
      };
      if (!item || typeof item !== 'object') reject('invalid-write-item');
      else if (!docId) reject('invalid-doc-id');
      else if (item.op === 'put' || item.op === 'delete') {
        try {
          if (item.op === 'delete') {
            await mutations.deleteDocument(docId, readGrant);
          } else {
            const { properties, title } = item;
            const document = item.document as DocumentJSON | undefined;
            await mutations.putDocument(
              { docId, document, properties, title },
              readGrant
            );
          }
          accepted.push(docId);
        } catch (error) {
          reject(error instanceof Error ? error.message : 'write-denied');
        }
      } else reject(`unsupported-op:${String((item as { op?: unknown }).op)}`);
    }
    if (peer.closed) return;
    const { grantGeneration } = peer.grant;
    const txid = message.txid ?? message.requestId ?? `tx_${Date.now()}`;
    const [first] = rejected;
    notify({
      ok: !first,
      receipt: first
        ? {
            accepted,
            ...(first.docId ? { docId: first.docId } : {}),
            grantGeneration,
            message: first.reason,
            reason: 'write-denied',
            rejected,
            status: 'refused',
            txid,
          }
        : {
            accepted,
            created: {},
            docVersions: {},
            grantGeneration,
            status: 'accepted',
            txid,
          },
      ...requestIdOf(message),
      type: 'workspace-receipt',
    });
  };

  const syncOnce = async (
    message: ClientMessage<'shape-sync'>
  ): Promise<void> => {
    const { grant } = peer;
    const shape = message.shape ?? message.spec ?? {};
    const { cursor } = message;
    await runtime.openShape({ cursor, grant, shape }, (res) => {
      if (isStale(grant)) return;
      notify(toLegacyShapeMessage(res, requestIdOf(message)));
    });
  };

  const handle = (message: WorkspaceWireClientMessage): Awaitable<void> => {
    switch (message.type) {
      case 'doc-close': {
        peer.openDocs.delete(message.docId);
        return;
      }
      case 'doc-open': {
        return openDoc(message);
      }
      case 'shape-subscribe': {
        return subscribe(message);
      }
      case 'shape-sync': {
        return syncOnce(message);
      }
      case 'shape-unsubscribe': {
        peer.subs.delete(message.subscriptionId);
        return;
      }
      case 'workspace-submit': {
        if (!isSubmitRefused(peer, message)) return submit(message);
        notify({
          receipt: {
            ok: false,
            reason: 'write-denied',
            status: 'refused',
            txid: typeof message.txid === 'string' ? message.txid : '',
          },
          ...requestIdOf(message),
          type: 'workspace-receipt',
        } as unknown as WorkspaceWireServerMessage);
        break;
      }
      default:
    }
  };

  return {
    close: () => {
      closePeerState(peer, peers);
    },
    peerId,
    send: async (message) => {
      if (peer.closed) return;
      if (message.type === 'ping') {
        notify({ ts: message.ts, type: 'pong' });
        return;
      }
      if (!peer.authorized) admit(await pendingGrant);
      if (peer.closed) return;
      if (peer.authorized) {
        await handle(message);
        return;
      }
      notify({
        code: 'unauthorized',
        message: 'Workspace peer authorization failed',
        ...requestIdOf(message),
        type: 'error',
      });
    },
  };
}
