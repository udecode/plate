import { cloneValue, type DocumentValue, getPlainText } from '../../core';
import { WorkspaceStore } from '../store';
import {
  type DocId,
  type DocSummary,
  evaluateShapeFilter,
  parseDocId,
  type ShapeCursor,
  type ShapeSpec,
  type WorkspaceShapeOp,
} from '../types';
import {
  canWriteEntry,
  computeShapeHandle,
  projectSummaryForGrant,
  resolveProjectionKey,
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

function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

interface ShapeLogRecord {
  readonly docId: DocId;
  readonly document?: DocumentValue;
  readonly op: 'delete' | 'upsert';
  readonly prevDocument?: DocumentValue;
  readonly prevSummary?: DocSummary;
  readonly seq: number;
  readonly summary?: DocSummary;
}

interface ListedStorageEntry {
  readonly docId: DocId;
  readonly entry: WorkspaceServerStorageEntry;
  readonly summary: DocSummary;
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
  const docQueues = new Map<DocId, Promise<unknown>>();

  const runDocSerialized = <T>(
    docId: DocId,
    op: () => T | Promise<T>
  ): T | Promise<T> => {
    const pending = docQueues.get(docId);
    if (!pending) {
      const res = op();
      if (!isThenable(res)) return res;
      const settled = Promise.resolve(res).finally(() => {
        if (docQueues.get(docId) === settled) {
          docQueues.delete(docId);
        }
      });
      docQueues.set(docId, settled);
      return res;
    }
    const chained = pending.then(
      () => op(),
      () => op()
    );
    const settled = chained
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        if (docQueues.get(docId) === settled) {
          docQueues.delete(docId);
        }
      });
    docQueues.set(docId, settled);
    return chained;
  };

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
      ...(bodyText !== undefined ? { bodyText } : {}),
      docId,
      id: docId,
      properties: projected?.properties ?? {},
      title: projected?.title ?? '',
      updatedAt: entry.updatedAt ?? 0,
      version: entry.version,
    };
  };

  const listAllEntriesMaybeSync = ():
    | ListedStorageEntry[]
    | Promise<ListedStorageEntry[]> => {
    if (typeof storage.listIds === 'function') {
      const idsOrP = storage.listIds();
      const loadFromIds = (
        ids: readonly DocId[]
      ): ListedStorageEntry[] | Promise<ListedStorageEntry[]> => {
        const out: ListedStorageEntry[] = [];
        const step = (
          idx: number
        ): ListedStorageEntry[] | Promise<ListedStorageEntry[]> => {
          for (let i = idx; i < ids.length; i += 1) {
            const docId = ids[i];
            const entryOrP = storage.get(docId);
            if (isThenable(entryOrP)) {
              return Promise.resolve(entryOrP).then((entry) => {
                if (entry) {
                  out.push({
                    docId,
                    entry,
                    summary: ensureSummary(docId, entry),
                  });
                }
                return step(i + 1);
              });
            }
            if (entryOrP) {
              out.push({
                docId,
                entry: entryOrP,
                summary: ensureSummary(docId, entryOrP),
              });
            }
          }
          return out;
        };
        return step(0);
      };
      return isThenable(idsOrP)
        ? Promise.resolve(idsOrP).then(loadFromIds)
        : loadFromIds(idsOrP);
    }
    if (typeof storage.list === 'function') {
      const rowsOrP = storage.list();
      const mapRows = (
        rows: readonly WorkspaceServerStorageEntry[]
      ): ListedStorageEntry[] => {
        const out: ListedStorageEntry[] = [];
        for (const entry of rows) {
          const docId = entry.docId ?? entry.summary?.id;
          if (!docId) continue;
          out.push({ docId, entry, summary: ensureSummary(docId, entry) });
        }
        return out;
      };
      return isThenable(rowsOrP)
        ? Promise.resolve(rowsOrP).then(mapRows)
        : mapRows(rowsOrP);
    }
    return [];
  };

  const putStorageEntryMaybeSync = (
    docId: DocId,
    entry: WorkspaceServerStorageEntry
  ): void | Promise<void> => {
    if (storage.put.length <= 1) {
      return (
        storage.put as (e: WorkspaceServerStorageEntry) => Promise<void> | void
      )({
        ...entry,
        docId,
      });
    }
    return storage.put(docId, { ...entry, docId });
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
    document: DocumentValue | undefined,
    entrySeq: number
  ): void => {
    for (const peer of peers.values()) {
      if (peer.closed || !peer.authorized) continue;
      const projectionKey = resolveProjectionKey(peer.grant);
      const grantGen = peer.grantGeneration;
      for (const sub of peer.subs.values()) {
        const handle = computeShapeHandle(sub.shape, projectionKey);
        const wasVisible = sub.visibleIds.has(docId);
        const projected =
          op === 'upsert' && summary
            ? projectSummaryForGrant(peer.grant, summary, document)
            : null;
        const nowVisible =
          projected !== null && evaluateShapeFilter(projected, sub.shape.where);

        if (nowVisible && projected) {
          sub.visibleIds.add(docId);
          const shapeOp: WorkspaceShapeOp = {
            docId,
            id: docId,
            op: 'upsert',
            seq: entrySeq,
            summary: projected,
          };
          if (sub.protocol === 'split') {
            safeNotifyPeer(peer.onMessage, {
              grantGeneration: grantGen,
              ops: [shapeOp],
              subscriptionId: sub.subscriptionId,
              type: 'shape-data',
            });
            safeNotifyPeer(peer.onMessage, {
              grantGeneration: grantGen,
              handle,
              kind: 'up-to-date',
              offset: entrySeq,
              subscriptionId: sub.subscriptionId,
              type: 'shape-control',
            });
          } else {
            safeNotifyPeer(peer.onMessage, {
              control: 'up-to-date',
              cursor: makeCursor(handle, entrySeq, grantGen, projectionKey),
              docs: [projected],
              grantGeneration: grantGen,
              ops: [shapeOp],
              subscriptionId: sub.subscriptionId,
              type: 'shape-delta',
            });
          }
        } else if (wasVisible) {
          sub.visibleIds.delete(docId);
          const delOp: WorkspaceShapeOp = {
            docId,
            id: docId,
            op: 'delete',
            seq: entrySeq,
          };
          if (sub.protocol === 'split') {
            safeNotifyPeer(peer.onMessage, {
              grantGeneration: grantGen,
              ops: [delOp],
              subscriptionId: sub.subscriptionId,
              type: 'shape-data',
            });
            safeNotifyPeer(peer.onMessage, {
              grantGeneration: grantGen,
              handle,
              kind: 'up-to-date',
              offset: entrySeq,
              subscriptionId: sub.subscriptionId,
              type: 'shape-control',
            });
          } else {
            safeNotifyPeer(peer.onMessage, {
              control: 'up-to-date',
              cursor: makeCursor(handle, entrySeq, grantGen, projectionKey),
              docs: [],
              grantGeneration: grantGen,
              ops: [delOp],
              subscriptionId: sub.subscriptionId,
              type: 'shape-delta',
            });
          }
        }
      }
    }
  };

  const listVisibleDocIdsMaybeSync = (
    grant: WorkspaceGrant,
    shape: ShapeSpec
  ): Set<DocId> | Promise<Set<DocId>> => {
    const entriesOrP = listAllEntriesMaybeSync();
    const collect = (items: ListedStorageEntry[]): Set<DocId> => {
      const visible = new Set<DocId>();
      for (const item of items) {
        const projected = projectSummaryForGrant(
          grant,
          item.summary,
          item.entry.document
        );
        if (projected && evaluateShapeFilter(projected, shape.where)) {
          visible.add(projected.id);
        }
      }
      return visible;
    };
    return isThenable(entriesOrP)
      ? entriesOrP.then(collect)
      : collect(entriesOrP);
  };

  const syncShapeMaybeSync = (
    request: WorkspaceShapeSyncRequest
  ): WorkspaceShapeSyncResult | Promise<WorkspaceShapeSyncResult> => {
    const { cursor, grant, shape } = request;
    const projectionKey = resolveProjectionKey(grant);
    const grantGen = grant.grantGeneration ?? 1;
    const handle = computeShapeHandle(shape, projectionKey);

    if (cursor) {
      if (
        (cursor.projectionKey !== undefined &&
          cursor.projectionKey !== projectionKey) ||
        (cursor.grantGeneration !== undefined
          ? cursor.grantGeneration !== grantGen
          : grantGen !== 1)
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
        (cursor.epoch !== undefined && cursor.epoch !== serverEpoch) ||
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
          ? projectSummaryForGrant(grant, entry.prevSummary, entry.prevDocument)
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
        const projected = projectSummaryForGrant(
          grant,
          entry.summary,
          entry.document
        );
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
    const entriesOrP = listAllEntriesMaybeSync();
    const buildSnapshot = (
      allEntries: ListedStorageEntry[]
    ): WorkspaceShapeSyncResult => {
      const docs: DocSummary[] = [];
      const ops: WorkspaceShapeOp[] = [];
      const limit =
        shape.limit !== undefined && Number.isFinite(shape.limit)
          ? Math.max(0, Math.floor(shape.limit))
          : Number.POSITIVE_INFINITY;

      for (const item of allEntries) {
        if (docs.length >= limit) break;
        const projected = projectSummaryForGrant(
          grant,
          item.summary,
          item.entry.document
        );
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

    return isThenable(entriesOrP)
      ? entriesOrP.then(buildSnapshot)
      : buildSnapshot(entriesOrP);
  };

  const getDocumentMaybeSync = (
    rawDocId: string,
    grant?: WorkspaceGrant
  ):
    | WorkspaceServerStorageEntry
    | null
    | Promise<WorkspaceServerStorageEntry | null> => {
    const docId = parseDocId(rawDocId);
    if (!docId) return null;
    const existingOrP = storage.get(docId);
    const build = (
      existing: WorkspaceServerStorageEntry | null | undefined
    ): WorkspaceServerStorageEntry | null => {
      if (!existing) return null;
      const summary = ensureSummary(docId, existing);
      if (!grant) return cloneValue({ ...existing, docId, summary });
      const projectedSummary = projectSummaryForGrant(
        grant,
        summary,
        existing.document
      );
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
    return isThenable(existingOrP)
      ? Promise.resolve(existingOrP).then(build)
      : build(existingOrP);
  };

  const putDocumentMaybeSync = (
    input: WorkspacePutDocumentInput,
    grant?: WorkspaceGrant
  ): WorkspaceServerStorageEntry | Promise<WorkspaceServerStorageEntry> => {
    const rawId = input.docId ?? input.id;
    const docId = parseDocId(rawId);
    if (!docId) throw new TypeError(`Invalid docId "${String(rawId)}"`);

    return runDocSerialized(docId, () => {
      const existingOrP = storage.get(docId);
      const afterGet = (
        existing: WorkspaceServerStorageEntry | null | undefined
      ): WorkspaceServerStorageEntry | Promise<WorkspaceServerStorageEntry> => {
        const prevSummary = existing ? ensureSummary(docId, existing) : null;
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
          input.aliases !== undefined
            ? [...input.aliases]
            : prevSummary?.aliases;
        const tags =
          input.tags !== undefined ? [...input.tags] : prevSummary?.tags;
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

        if (
          grant &&
          prevSummary &&
          !canWriteEntry(grant, docId, prevSummary, existing?.document, docVal)
        ) {
          throw new Error(`Write denied for doc "${docId}"`);
        }
        if (
          grant &&
          !canWriteEntry(grant, docId, summary, existing?.document, docVal)
        ) {
          throw new Error(`Write denied for doc "${docId}"`);
        }

        const commitAfterAdmit = ():
          | WorkspaceServerStorageEntry
          | Promise<WorkspaceServerStorageEntry> => {
          const entry: WorkspaceServerStorageEntry = {
            docId,
            ...(docVal ? { document: docVal } : {}),
            summary,
            updatedAt: now,
            version,
          };
          const putOrP = putStorageEntryMaybeSync(docId, entry);
          const finish = (): WorkspaceServerStorageEntry => {
            const entrySeq = appendLog({
              docId,
              ...(docVal ? { document: docVal } : {}),
              op: 'upsert',
              ...(existing?.document
                ? { prevDocument: existing.document }
                : {}),
              ...(prevSummary ? { prevSummary } : {}),
              summary,
            });
            broadcastMutation(docId, 'upsert', summary, docVal, entrySeq);
            return cloneValue(entry);
          };
          return isThenable(putOrP) ? putOrP.then(finish) : finish();
        };

        if (grant && options.onAdmit) {
          const decisionOrP = options.onAdmit({
            docId,
            grant,
            op: 'put',
            summary,
          });
          const checkDecision = (decision: {
            readonly allow: boolean;
            readonly reason?: string;
          }) => {
            if (!decision.allow) {
              throw new Error(
                decision.reason ?? `Write denied for doc "${docId}"`
              );
            }
            return commitAfterAdmit();
          };
          return isThenable(decisionOrP)
            ? decisionOrP.then(checkDecision)
            : checkDecision(decisionOrP);
        }

        return commitAfterAdmit();
      };

      return isThenable(existingOrP)
        ? Promise.resolve(existingOrP).then(afterGet)
        : afterGet(existingOrP);
    });
  };

  const deleteDocumentMaybeSync = (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): boolean | Promise<boolean> => {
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

    return runDocSerialized(docId, () => {
      const existingOrP = storage.get(docId);
      const afterGet = (
        existing: WorkspaceServerStorageEntry | null | undefined
      ): boolean | Promise<boolean> => {
        if (!existing) {
          if (grant && !canWriteEntry(grant, docId, null)) {
            throw new Error(`Write denied for doc "${docId}"`);
          }
          return false;
        }
        const prevSummary = ensureSummary(docId, existing);
        if (
          grant &&
          !canWriteEntry(grant, docId, prevSummary, existing.document, {
            children: [],
          })
        ) {
          throw new Error(`Write denied for doc "${docId}"`);
        }

        const commitDelete = (): boolean | Promise<boolean> => {
          const delOrP = storage.delete(docId);
          const finish = (): boolean => {
            const entrySeq = appendLog({
              docId,
              op: 'delete',
              ...(existing.document ? { prevDocument: existing.document } : {}),
              prevSummary,
            });
            broadcastMutation(docId, 'delete', undefined, undefined, entrySeq);
            return true;
          };
          return isThenable(delOrP) ? delOrP.then(finish) : finish();
        };

        if (grant && options.onAdmit) {
          const decisionOrP = options.onAdmit({
            docId,
            grant,
            op: 'delete',
            summary: prevSummary,
          });
          const checkDecision = (decision: {
            readonly allow: boolean;
            readonly reason?: string;
          }) => {
            if (!decision.allow) {
              throw new Error(
                decision.reason ?? `Delete denied for doc "${docId}"`
              );
            }
            return commitDelete();
          };
          return isThenable(decisionOrP)
            ? decisionOrP.then(checkDecision)
            : checkDecision(decisionOrP);
        }

        return commitDelete();
      };

      return isThenable(existingOrP)
        ? Promise.resolve(existingOrP).then(afterGet)
        : afterGet(existingOrP);
    });
  };

  const syncShape = (
    request: WorkspaceShapeSyncRequest
  ): Promise<WorkspaceShapeSyncResult> =>
    Promise.resolve(syncShapeMaybeSync(request));

  const getDocument = (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry | null> =>
    Promise.resolve(getDocumentMaybeSync(rawDocId, grant));

  const putDocument = (
    input: WorkspacePutDocumentInput,
    grant?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry> => {
    try {
      return Promise.resolve(putDocumentMaybeSync(input, grant));
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }
  };

  const deleteDocument = (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<boolean> => {
    try {
      return Promise.resolve(deleteDocumentMaybeSync(rawDocId, grant));
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }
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
        createId: options.createId,
        deleteDocument: deleteDocumentMaybeSync,
        getDocument: getDocumentMaybeSync,
        handlers,
        listVisibleDocIds: listVisibleDocIdsMaybeSync,
        maxPeerSubs,
        peerId,
        peers,
        putDocument: putDocumentMaybeSync,
        req,
        syncShape: syncShapeMaybeSync,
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
