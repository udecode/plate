import { cloneValue, type DocumentValue, getPlainText } from '../../core';
import { WorkspaceStore } from '../store';
import {
  type DocId,
  type DocSummary,
  evaluateShapeFilter,
  parseDocId,
  type ShapeCursor,
  type WorkspaceShapeOp,
} from '../types';
import {
  canWriteEntry,
  computeShapeHandle,
  projectSummaryForGrant,
  type WorkspaceAccessLevel,
  type WorkspaceGrant,
} from './acl';
import {
  createWorkspaceSocketCodec,
  type WorkspaceChunkBudget,
  type WorkspaceSocketCodec,
  type WorkspaceSocketCodecOptions,
} from './codec';
import {
  applyPeerGrantUpdate,
  type ConnectedPeer,
  createConnectedPeerHandle,
  safeNotifyPeer,
} from './peer';
import {
  memoryWorkspaceStorage,
  type WorkspaceServerStorage,
  type WorkspaceServerStorageBatchOp,
  type WorkspaceServerStorageEntry,
} from './storage';
import type {
  CreateWorkspaceSyncServerOptions,
  WorkspacePeerHandle,
  WorkspacePutDocumentInput,
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
  WorkspaceSyncServer,
} from './types';

export type {
  CreateWorkspaceSyncServerOptions,
  WorkspaceAccessLevel,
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
export { createWorkspaceSocketCodec, memoryWorkspaceStorage };

interface ShapeLogRecord {
  readonly docId: DocId;
  readonly op: 'delete' | 'upsert';
  readonly prevSummary?: DocSummary;
  readonly seq: number;
  readonly summary?: DocSummary;
}

let nextServerEpochSeq = 1;
const DEFAULT_MAX_PEER_SUBS = 64;

/**
 * Creates a multi-document Shape sync server enforcing fail-closed project-before-filter
 * ACLs, monotonic epoch-bound resumable cursors, strict multi-tenant write checks, and live grant updates.
 */
export function createWorkspaceSyncServer<TEditor = unknown>(
  options: CreateWorkspaceSyncServerOptions<TEditor> = {}
): WorkspaceSyncServer<TEditor> {
  if (
    options.maxLogEntries !== undefined &&
    (!Number.isFinite(options.maxLogEntries) || options.maxLogEntries <= 0)
  ) {
    throw new RangeError(
      `Invalid maxLogEntries "${String(options.maxLogEntries)}": expected positive finite number`
    );
  }
  const storage = options.storage ?? memoryWorkspaceStorage();
  const maxLogEntries = Math.max(
    1,
    Math.floor(options.maxLogEntries ?? 10_000)
  );
  const maxPeerSubs = Math.max(
    1,
    Math.floor(options.maxPeerSubscriptions ?? DEFAULT_MAX_PEER_SUBS)
  );
  const epochSeq = nextServerEpochSeq;
  nextServerEpochSeq += 1;
  const serverEpoch = `ep_${epochSeq}_${Date.now().toString(36)}`;
  const log: ShapeLogRecord[] = [];
  let seq = 0;
  let compactedFloor = 0;
  let nextPeerId = 1;

  const peers = new Map<string, ConnectedPeer>();

  const ensureSummary = (
    docId: DocId,
    entry: WorkspaceServerStorageEntry
  ): DocSummary => {
    if (entry.summary) {
      return {
        ...entry.summary,
        docId,
        id: docId,
      };
    }
    const projected =
      entry.document && options.projection?.project
        ? options.projection.project(entry.document, docId)
        : undefined;
    const bodyText =
      projected?.bodyText ??
      (entry.document ? getPlainText(entry.document.children) : undefined);
    return {
      ...(bodyText ? { bodyText } : {}),
      docId,
      id: docId,
      properties: projected?.properties ?? {},
      title: projected?.title ?? '',
      updatedAt: entry.updatedAt ?? 0,
      version: entry.version,
    };
  };

  const listAllEntries = async (): Promise<
    Array<{
      readonly docId: DocId;
      readonly entry: WorkspaceServerStorageEntry;
      readonly summary: DocSummary;
    }>
  > => {
    if (typeof storage.listIds === 'function') {
      const ids = await storage.listIds();
      const out: Array<{
        readonly docId: DocId;
        readonly entry: WorkspaceServerStorageEntry;
        readonly summary: DocSummary;
      }> = [];
      for (const docId of ids) {
        const entry = await storage.get(docId);
        if (!entry) continue;
        out.push({ docId, entry, summary: ensureSummary(docId, entry) });
      }
      return out;
    }
    if (typeof storage.list === 'function') {
      const rows = await storage.list();
      const out: Array<{
        readonly docId: DocId;
        readonly entry: WorkspaceServerStorageEntry;
        readonly summary: DocSummary;
      }> = [];
      for (const entry of rows) {
        const docId = entry.docId ?? entry.summary?.id;
        if (!docId) continue;
        out.push({ docId, entry, summary: ensureSummary(docId, entry) });
      }
      return out;
    }
    return [];
  };

  const putStorageEntry = async (
    docId: DocId,
    entry: WorkspaceServerStorageEntry
  ): Promise<void> => {
    if (storage.put.length <= 1) {
      await (
        storage.put as (e: WorkspaceServerStorageEntry) => Promise<void> | void
      )({
        ...entry,
        docId,
      });
    } else {
      await storage.put(docId, { ...entry, docId });
    }
  };

  const appendLog = (record: Omit<ShapeLogRecord, 'seq'>): number => {
    seq += 1;
    log.push({ ...record, seq });
    while (log.length > maxLogEntries) {
      const evicted = log.shift();
      if (evicted && evicted.seq > compactedFloor) {
        compactedFloor = evicted.seq;
      }
    }
    return seq;
  };

  const makeCursor = (
    handle: string,
    offset: number,
    grantGeneration: number,
    projectionKey: string
  ): ShapeCursor => ({
    epoch: serverEpoch,
    grantGeneration,
    handle,
    offset,
    projectionKey,
  });

  const broadcastMutation = (
    docId: DocId,
    op: 'delete' | 'upsert',
    summary: DocSummary | undefined,
    entrySeq: number
  ): void => {
    for (const peer of peers.values()) {
      if (peer.closed || !peer.authorized) continue;
      const projectionKey = peer.grant.projectionKey ?? peer.grant.actor;
      const grantGen = peer.grantGeneration;
      for (const sub of peer.subs.values()) {
        const handle = computeShapeHandle(sub.shape, projectionKey);
        const wasVisible = sub.visibleIds.has(docId);
        const projected =
          op === 'upsert' && summary
            ? projectSummaryForGrant(peer.grant, summary)
            : null;
        const nowVisible =
          projected !== null && evaluateShapeFilter(projected, sub.shape.where);

        if (nowVisible && projected) {
          sub.visibleIds.add(docId);
          safeNotifyPeer(peer.onMessage, {
            control: 'up-to-date',
            cursor: makeCursor(handle, entrySeq, grantGen, projectionKey),
            docs: [projected],
            grantGeneration: grantGen,
            ops: [
              {
                docId,
                id: docId,
                op: 'upsert',
                seq: entrySeq,
                summary: projected,
              },
            ],
            subscriptionId: sub.subscriptionId,
            type: 'shape-delta',
          });
        } else if (wasVisible) {
          sub.visibleIds.delete(docId);
          safeNotifyPeer(peer.onMessage, {
            control: 'up-to-date',
            cursor: makeCursor(handle, entrySeq, grantGen, projectionKey),
            docs: [],
            grantGeneration: grantGen,
            ops: [{ docId, id: docId, op: 'delete', seq: entrySeq }],
            subscriptionId: sub.subscriptionId,
            type: 'shape-delta',
          });
        }
      }
    }
  };

  const syncShape = async (
    request: WorkspaceShapeSyncRequest
  ): Promise<WorkspaceShapeSyncResult> => {
    const { cursor, grant, shape } = request;
    const projectionKey = grant.projectionKey ?? grant.actor;
    const grantGen = grant.grantGeneration ?? 1;
    const handle = computeShapeHandle(shape, projectionKey);

    if (cursor) {
      if (
        cursor.projectionKey !== projectionKey ||
        cursor.grantGeneration !== grantGen
      ) {
        return {
          control: 'must-refetch',
          grantGeneration: grantGen,
          handle,
          reason: 'acl-changed',
        };
      }
      if (cursor.handle !== handle) {
        return {
          control: 'must-refetch',
          grantGeneration: grantGen,
          handle,
          reason: 'shape-changed',
        };
      }
      if (
        cursor.epoch !== serverEpoch ||
        !Number.isSafeInteger(cursor.offset) ||
        cursor.offset < compactedFloor ||
        cursor.offset > seq
      ) {
        return {
          control: 'must-refetch',
          grantGeneration: grantGen,
          handle,
          reason: 'compacted',
        };
      }

      const deltaEntries = log.filter((entry) => entry.seq > cursor.offset);
      const ops: WorkspaceShapeOp[] = [];
      const docs: DocSummary[] = [];
      for (const entry of deltaEntries) {
        const prevProjected = entry.prevSummary
          ? projectSummaryForGrant(grant, entry.prevSummary)
          : null;
        const wasVisible =
          prevProjected !== null &&
          evaluateShapeFilter(prevProjected, shape.where);

        if (entry.op === 'delete' || !entry.summary) {
          if (wasVisible) {
            ops.push({
              docId: entry.docId,
              id: entry.docId,
              op: 'delete',
              seq: entry.seq,
            });
          }
          continue;
        }
        const projected = projectSummaryForGrant(grant, entry.summary);
        if (projected && evaluateShapeFilter(projected, shape.where)) {
          ops.push({
            docId: entry.docId,
            id: entry.docId,
            op: 'upsert',
            seq: entry.seq,
            summary: projected,
          });
          docs.push(projected);
        } else if (wasVisible) {
          ops.push({
            docId: entry.docId,
            id: entry.docId,
            op: 'delete',
            seq: entry.seq,
          });
        }
      }
      return {
        control: 'up-to-date',
        cursor: makeCursor(handle, seq, grantGen, projectionKey),
        docs,
        grantGeneration: grantGen,
        ops,
      };
    }

    // Capture seq BEFORE async listing so concurrent writes during list are caught by next delta.
    const snapSeq = seq;
    const allEntries = await listAllEntries();
    const docs: DocSummary[] = [];
    const ops: WorkspaceShapeOp[] = [];
    const limit =
      shape.limit !== undefined && Number.isFinite(shape.limit)
        ? Math.max(0, Math.floor(shape.limit))
        : Number.POSITIVE_INFINITY;

    for (const item of allEntries) {
      if (docs.length >= limit) break;
      const projected = projectSummaryForGrant(grant, item.summary);
      if (!projected) continue;
      if (!evaluateShapeFilter(projected, shape.where)) continue;
      docs.push(projected);
      ops.push({
        docId: projected.id,
        id: projected.id,
        op: 'upsert',
        seq: snapSeq,
        summary: projected,
      });
    }

    return {
      control: 'up-to-date',
      cursor: makeCursor(handle, snapSeq, grantGen, projectionKey),
      docs,
      grantGeneration: grantGen,
      ops,
    };
  };

  const getDocument = async (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry | null> => {
    const docId = parseDocId(rawDocId);
    if (!docId) return null;
    const existing = await storage.get(docId);
    if (!existing) return null;
    const summary = ensureSummary(docId, existing);
    if (!grant) return cloneValue({ ...existing, docId, summary });
    const projectedSummary = projectSummaryForGrant(grant, summary);
    if (!projectedSummary) return null;
    const lens = grant.lens?.(docId, projectedSummary) ?? null;
    const nextDoc =
      existing.document && lens
        ? lens.projectValue(cloneValue(existing.document))
        : existing.document
          ? cloneValue(existing.document)
          : undefined;
    return {
      docId,
      ...(nextDoc ? { document: nextDoc } : {}),
      summary: projectedSummary,
      updatedAt: existing.updatedAt ?? summary.updatedAt ?? 0,
      version: existing.version,
    };
  };

  const putDocument = async (
    input: WorkspacePutDocumentInput,
    grant?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry> => {
    const rawId = input.docId ?? input.id;
    const docId = parseDocId(rawId);
    if (!docId) throw new TypeError(`Invalid docId "${String(rawId)}"`);
    const existing = await storage.get(docId);
    const prevSummary = existing ? ensureSummary(docId, existing) : null;

    if (grant && prevSummary && !canWriteEntry(grant, docId, prevSummary)) {
      throw new Error(`Write denied for existing doc "${docId}"`);
    }

    const now = input.updatedAt ?? Date.now();
    const version = (existing?.version ?? 0) + 1;
    const docVal = input.document
      ? cloneValue(input.document)
      : existing?.document;
    const bodyText =
      input.bodyText !== undefined
        ? input.bodyText
        : input.document !== undefined
          ? getPlainText(input.document.children)
          : prevSummary?.bodyText;
    const props = input.properties
      ? cloneValue(input.properties)
      : (prevSummary?.properties ?? {});
    const aliases =
      input.aliases !== undefined ? [...input.aliases] : prevSummary?.aliases;
    const tags = input.tags !== undefined ? [...input.tags] : prevSummary?.tags;
    const sensitivity =
      input.sensitivity !== undefined
        ? input.sensitivity
        : prevSummary?.sensitivity;

    const summary: DocSummary = {
      ...(aliases !== undefined ? { aliases } : {}),
      ...(bodyText !== undefined ? { bodyText } : {}),
      docId,
      id: docId,
      properties: props,
      ...(sensitivity !== undefined ? { sensitivity } : {}),
      ...(tags !== undefined ? { tags } : {}),
      title: input.title ?? prevSummary?.title ?? '',
      updatedAt: now,
      version,
    };
    if (grant && !canWriteEntry(grant, docId, summary)) {
      throw new Error(`Write denied for doc "${docId}"`);
    }
    if (grant && options.onAdmit) {
      const decision = await options.onAdmit({
        docId,
        grant,
        op: 'put',
        summary,
      });
      if (!decision.allow) {
        throw new Error(decision.reason ?? `Write denied for doc "${docId}"`);
      }
    }
    const entry: WorkspaceServerStorageEntry = {
      docId,
      ...(docVal ? { document: docVal } : {}),
      summary,
      updatedAt: now,
      version,
    };
    await putStorageEntry(docId, entry);
    const entrySeq = appendLog({
      docId,
      op: 'upsert',
      ...(prevSummary ? { prevSummary } : {}),
      summary,
    });
    broadcastMutation(docId, 'upsert', summary, entrySeq);
    return cloneValue(entry);
  };

  const deleteDocument = async (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<boolean> => {
    const docId = parseDocId(rawDocId);
    if (!docId) throw new TypeError(`Invalid docId "${String(rawDocId)}"`);
    // Fail closed on non-edit grants BEFORE checking storage existence (prevents existence oracle).
    if (
      grant &&
      (grant.access === undefined ||
        (typeof grant.access === 'string' && grant.access !== 'edit'))
    ) {
      throw new Error(`Write denied for doc "${docId}"`);
    }
    const existing = await storage.get(docId);
    if (!existing) {
      if (grant && !canWriteEntry(grant, docId, null)) {
        throw new Error(`Write denied for doc "${docId}"`);
      }
      return false;
    }
    const prevSummary = ensureSummary(docId, existing);
    if (grant && !canWriteEntry(grant, docId, prevSummary)) {
      throw new Error(`Write denied for doc "${docId}"`);
    }
    if (grant && options.onAdmit) {
      const decision = await options.onAdmit({
        docId,
        grant,
        op: 'delete',
        summary: prevSummary,
      });
      if (!decision.allow) {
        throw new Error(decision.reason ?? `Delete denied for doc "${docId}"`);
      }
    }
    await storage.delete(docId);
    const entrySeq = appendLog({ docId, op: 'delete', prevSummary });
    broadcastMutation(docId, 'delete', undefined, entrySeq);
    return true;
  };

  const dispose = (): void => {
    for (const peer of [...peers.values()]) {
      if (!peer.closed) {
        peer.closed = true;
        peer.subs.clear();
        peer.openDocs.clear();
        try {
          peer.onClose('server-disposed');
        } catch {
          // Ignore close callback errors
        }
      }
    }
    peers.clear();
  };

  return {
    connect: (req, handlers) => {
      const peerId = `peer_${nextPeerId}`;
      nextPeerId += 1;
      return createConnectedPeerHandle({
        authorize: options.authorize,
        deleteDocument,
        getDocument,
        handlers,
        maxPeerSubs,
        peerId,
        peers,
        putDocument,
        req,
        syncShape,
      });
    },

    deleteDocument,
    destroy: dispose,
    dispose,
    getDocument,
    putDocument,
    syncShape,

    updateGrant: (peerId, nextGrant) => {
      applyPeerGrantUpdate(peers, peerId, nextGrant);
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
