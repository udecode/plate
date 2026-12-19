import {
  cloneValue,
  type DocumentValue,
  getPlainText,
  isSafeObjectKey,
  sameValue,
} from '../../core';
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
  CreateWorkspaceSyncServerOptions,
  WorkspaceAuthRequest,
  WorkspacePeerHandle,
  WorkspacePutDocumentInput,
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
} from './types';

type WorkspaceProjection = CreateWorkspaceSyncServerOptions['projection'];

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as object | null;
  return proto === Object.prototype || proto === null;
}

function projectDocSummaryFields(
  doc: DocumentValue,
  docId: DocId,
  projection?: WorkspaceProjection
): {
  readonly aliases: readonly string[];
  readonly bodyText?: string;
  readonly collection?: string;
  readonly links?: DocSummary['links'];
  readonly properties: Readonly<Record<string, unknown>>;
  readonly sensitivity?: DocSummary['sensitivity'];
  readonly tags: readonly string[];
  readonly title: string;
} {
  const projected = projection?.project
    ? projection.project(doc, docId)
    : projection?.compute
      ? projection.compute({ value: () => doc }, docId)
      : undefined;
  const plainBody = Array.isArray(doc.children)
    ? getPlainText(doc.children)
    : '';
  const bodyText =
    projected?.bodyText ?? (plainBody.length > 0 ? plainBody : undefined);
  const { meta } = doc;
  let title: string;
  if (typeof projected?.title === 'string') {
    ({ title } = projected);
  } else if (meta && typeof meta.title === 'string') {
    ({ title } = meta);
  } else if (Array.isArray(doc.children) && doc.children.length > 0) {
    title = getPlainText([doc.children[0]]).trim().slice(0, 120);
  } else {
    title = '';
  }
  let properties: Readonly<Record<string, unknown>>;
  if (projected?.properties) {
    properties = cloneValue(projected.properties);
  } else {
    const copied: Record<string, unknown> = {};
    if (meta && typeof meta === 'object') {
      for (const key of Object.keys(meta)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(meta, key)) continue;
        copied[key] = cloneValue(meta[key]);
      }
    }
    properties = copied;
  }
  const tags = projected?.tags
    ? [...projected.tags]
    : Array.isArray(meta?.tags)
      ? meta.tags.filter((v): v is string => typeof v === 'string')
      : [];
  const aliases = projected?.aliases
    ? [...projected.aliases]
    : Array.isArray(meta?.aliases)
      ? meta.aliases.filter((v): v is string => typeof v === 'string')
      : [];
  const collection =
    typeof projected?.collection === 'string'
      ? projected.collection
      : typeof meta?.collection === 'string'
        ? meta.collection
        : undefined;
  const links = projected?.links ? cloneValue(projected.links) : undefined;
  const sensitivity =
    projected?.sensitivity !== undefined
      ? cloneValue(projected.sensitivity)
      : undefined;
  return {
    aliases,
    ...(bodyText !== undefined && bodyText.length > 0 ? { bodyText } : {}),
    ...(collection !== undefined ? { collection } : {}),
    ...(links !== undefined ? { links } : {}),
    properties,
    ...(sensitivity !== undefined ? { sensitivity } : {}),
    tags,
    title,
  };
}

function redactSummaryWithLens(
  docId: DocId,
  rawSummary: DocSummary,
  doc: DocumentValue | undefined,
  grant: WorkspaceGrant,
  projection?: WorkspaceProjection
): {
  readonly document?: DocumentValue;
  readonly summary: DocSummary;
} | null {
  if (!hasGrantLens(grant)) {
    return {
      ...(doc ? { document: cloneValue(doc) } : {}),
      summary: { ...cloneValue(rawSummary), docId, id: docId },
    };
  }
  try {
    const lens = resolveGrantLens(grant, docId, cloneValue(rawSummary));
    if (!lens || isIdentityLens(lens)) {
      return {
        ...(doc ? { document: cloneValue(doc) } : {}),
        summary: { ...cloneValue(rawSummary), docId, id: docId },
      };
    }
    const metaSuffix = {
      ...(rawSummary.summaryRevision !== undefined
        ? { summaryRevision: rawSummary.summaryRevision }
        : {}),
      ...(rawSummary.updatedAt !== undefined
        ? { updatedAt: rawSummary.updatedAt }
        : {}),
      ...(rawSummary.version !== undefined
        ? { version: rawSummary.version }
        : {}),
    };
    if (doc) {
      const nextDoc = lens.projectValue(cloneValue(doc));
      const reprojected = projectDocSummaryFields(nextDoc, docId, projection);
      return {
        document: nextDoc,
        summary: {
          ...reprojected,
          aliases: [...reprojected.aliases],
          docId,
          id: docId,
          tags: [...reprojected.tags],
          ...metaSuffix,
        },
      };
    }
    // Without the document tree, a non-identity lens cannot safely verify
    // block-derived fields or properties; fail closed to an empty allowlist.
    return {
      summary: {
        aliases: [],
        docId,
        id: docId,
        properties: {},
        tags: [],
        title: '',
        ...metaSuffix,
      },
    };
  } catch {
    return null;
  }
}

export function authorizeAndRedactForGrant(
  docId: DocId,
  rawSummary: DocSummary,
  doc: DocumentValue | undefined,
  grant: WorkspaceGrant,
  projection?: WorkspaceProjection
): {
  readonly document?: DocumentValue;
  readonly summary: DocSummary;
} | null {
  const readCheck = projectSummaryForGrant(
    { ...grant, projectSummary: undefined },
    rawSummary
  );
  if (!readCheck) return null;
  const redacted = redactSummaryWithLens(
    docId,
    rawSummary,
    doc,
    grant,
    projection
  );
  if (!redacted) return null;
  if (typeof grant.projectSummary !== 'function') {
    return redacted;
  }
  try {
    const projected: unknown = grant.projectSummary(
      cloneValue(redacted.summary)
    );
    if (!isPlainRecord(projected)) return null;
    const cloned = cloneValue(projected) as unknown as DocSummary;
    return {
      ...(redacted.document !== undefined
        ? { document: redacted.document }
        : {}),
      summary: { ...cloned, docId, id: docId },
    };
  } catch {
    return null;
  }
}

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
      const effectiveGrant = liveEffectiveGrant();
      const syncRes = syncShapeSync({
        cursor: message.cursor,
        grant: effectiveGrant,
        shape,
      });
      if (syncRes !== null) {
        if (syncRes.control === 'must-refetch') {
          peer.subs.delete(message.subscriptionId);
        } else {
          const visibleIds = new Set<DocId>();
          const visibilityRes = message.cursor
            ? syncShapeSync({
                cursor: null,
                grant: effectiveGrant,
                shape,
              })
            : syncRes;
          if (visibilityRes && visibilityRes.control !== 'must-refetch') {
            for (const d of visibilityRes.docs) visibleIds.add(d.id);
          } else {
            for (const d of syncRes.docs) visibleIds.add(d.id);
          }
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
    if (peer.authorized && message.type === 'workspace-submit') {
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
        for (const c of msgRec.creates ?? []) {
          if (typeof c?.docId === 'string') targetIds.push(c.docId);
        }
        for (const d of msgRec.docs ?? []) {
          if (typeof d?.docId === 'string') targetIds.push(d.docId);
        }
        for (const d of msgRec.deletes ?? []) {
          if (typeof d === 'string') targetIds.push(d);
        }
        for (const w of msgRec.writes ?? []) {
          if (typeof w?.docId === 'string') targetIds.push(w.docId);
        }
        if (targetIds.length === 0) {
          targetIds.push('__workspace__');
        }
        for (const id of targetIds) {
          const level = grantAccess(id as DocId, null);
          if (level !== 'edit' && level !== 'suggest') {
            writeDenied = true;
            break;
          }
        }
      }
      if (writeDenied) {
        const txid = typeof msgRec.txid === 'string' ? msgRec.txid : '';
        safeNotifyPeer(handlers.onMessage, {
          receipt: {
            ok: false,
            reason: 'write-denied',
            status: 'refused',
            txid,
          },
          ...(message.requestId ? { requestId: message.requestId } : {}),
          type: 'workspace-receipt',
        } as unknown as WorkspaceWireServerMessage);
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
      const openId =
        opened.entry.docId ?? opened.entry.summary.id ?? opened.rawSummary.id;
      const fullSummary: DocSummary = {
        aliases: [],
        properties: {},
        tags: [],
        title: '',
        ...opened.entry.summary,
        docId: openId,
        id: openId,
      };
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
      const txid = message.txid ?? message.requestId ?? `tx_${Date.now()}`;
      safeNotifyPeer(handlers.onMessage, {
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
  const subsToReset = [...peer.subs.values()];
  peer.subs.clear();
  for (const sub of subsToReset) {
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
    const next = evaluateOpenDoc
      ? evaluateOpenDoc(openId, nextGrant, record)
      : authorizeAndRedactForGrant(
          openId,
          record.rawSummary,
          record.rawDoc,
          nextGrant
        );
    if (
      !next ||
      !sameValue(next.summary, record.deliveredSummary) ||
      !sameValue(next.document, record.deliveredDocument)
    ) {
      peer.openDocs.delete(openId);
      safeNotifyPeer(peer.onMessage, {
        docId: openId,
        reason: 'acl-changed',
        type: 'doc-revoked',
      });
    }
  }
}
