import type { DocumentValue } from '../../core';
import {
  type DocId,
  type DocSummary,
  type ShapeCursor,
  type ShapeSpec,
  type WorkspaceShapeOp,
  evaluateShapeFilter,
} from '../types';
import {
  type WorkspaceGrant,
  computeGrantProjectionKey,
  computeShapeHandle,
} from './acl';
import { type ConnectedPeer, notifyPeersOnMutation } from './peer-grant';
import {
  type WorkspaceProjection,
  authorizeAndRedactForGrant,
  ensureSummary,
} from './projection';
import type {
  WorkspaceServerStorage,
  WorkspaceServerStorageEntry,
} from './storage';
import type {
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
} from './types';

export interface ShapeLogRecord {
  readonly doc?: DocumentValue;
  readonly docId: DocId;
  readonly op: 'delete' | 'upsert';
  readonly prevDoc?: DocumentValue;
  readonly prevSummary?: DocSummary;
  readonly seq: number;
  readonly summary?: DocSummary;
}

interface StorageEntryRecord {
  readonly docId: DocId;
  readonly entry: WorkspaceServerStorageEntry;
  readonly summary: DocSummary;
}

export type ShapeSyncRuntime = ReturnType<typeof createShapeSyncRuntime>;

const MAX_CURSOR_VISIBLE_SNAPSHOTS = 1024;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  );
}

function resolveShapeLimit(shape: ShapeSpec): number {
  if (shape.limit === undefined) return Number.POSITIVE_INFINITY;
  if (typeof shape.limit !== 'number' || !Number.isFinite(shape.limit)) {
    return 0;
  }
  return Math.max(0, Math.floor(shape.limit));
}

function makeMustRefetch(
  grantGeneration: number,
  handle: string,
  reason: 'acl-changed' | 'compacted' | 'shape-changed'
): WorkspaceShapeSyncResult {
  return {
    control: 'must-refetch',
    grantGeneration,
    handle,
    reason,
    reset: true,
  } as WorkspaceShapeSyncResult;
}

export function createShapeSyncRuntime(params: {
  readonly assertNotDestroyed: () => void;
  readonly maxLogEntries: number;
  readonly peers: Map<string, ConnectedPeer>;
  readonly projection?: WorkspaceProjection;
  readonly serverEpoch: string;
  readonly storage: WorkspaceServerStorage;
}) {
  const {
    assertNotDestroyed,
    maxLogEntries,
    peers,
    projection,
    serverEpoch,
    storage,
  } = params;

  let log: Array<ShapeLogRecord | undefined> = [];
  let logHead = 0;
  let seq = 0;
  let compactedFloor = 0;
  const cursorVisibleIds = new Map<string, ReadonlySet<DocId>>();

  const recordCursorVisibleIds = (
    handle: string,
    offset: number,
    visible: ReadonlySet<DocId>
  ): void => {
    const key = `${handle}:${offset}`;
    cursorVisibleIds.delete(key);
    cursorVisibleIds.set(key, new Set(visible));
    while (cursorVisibleIds.size > MAX_CURSOR_VISIBLE_SNAPSHOTS) {
      const oldest = cursorVisibleIds.keys().next().value;
      if (oldest === undefined) break;
      cursorVisibleIds.delete(oldest);
    }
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

  const makeUpToDate = (
    handle: string,
    offset: number,
    grantGeneration: number,
    projectionKey: string,
    docs: readonly DocSummary[],
    ops: readonly WorkspaceShapeOp[]
  ): WorkspaceShapeSyncResult => ({
    control: 'up-to-date',
    cursor: makeCursor(handle, offset, grantGeneration, projectionKey),
    docs,
    grantGeneration,
    ops,
  });

  const projectForGrant = (
    grant: WorkspaceGrant,
    rawSummary: DocSummary,
    doc?: DocumentValue
  ): DocSummary | null =>
    authorizeAndRedactForGrant(
      rawSummary.id,
      rawSummary,
      doc,
      grant,
      projection
    )?.summary ?? null;

  const toRecord = (
    docId: DocId,
    entry: WorkspaceServerStorageEntry
  ): StorageEntryRecord => ({
    docId,
    entry,
    summary: ensureSummary(docId, entry, projection),
  });

  const mapRowList = (
    rows: readonly WorkspaceServerStorageEntry[]
  ): StorageEntryRecord[] => {
    const out: StorageEntryRecord[] = [];
    for (const entry of rows) {
      const docId = entry.docId ?? entry.summary?.id;
      if (docId) out.push(toRecord(docId, entry));
    }
    return out;
  };

  const listAllEntriesSync = (): StorageEntryRecord[] | null => {
    if (typeof storage.listIds === 'function') {
      const maybeIds = storage.listIds();
      if (isThenable(maybeIds)) return null;
      const out: StorageEntryRecord[] = [];
      for (const docId of maybeIds) {
        const maybeEntry = storage.get(docId);
        if (isThenable(maybeEntry)) return null;
        if (maybeEntry) out.push(toRecord(docId, maybeEntry));
      }
      return out;
    }
    if (typeof storage.list === 'function') {
      const maybeRows = storage.list();
      return isThenable(maybeRows) ? null : mapRowList(maybeRows);
    }
    return [];
  };

  const listAllEntries = async (): Promise<StorageEntryRecord[]> => {
    const sync = listAllEntriesSync();
    if (sync !== null) return sync;
    if (typeof storage.listIds === 'function') {
      const out: StorageEntryRecord[] = [];
      for (const docId of await storage.listIds()) {
        const entry = await storage.get(docId);
        if (entry) out.push(toRecord(docId, entry));
      }
      return out;
    }
    return typeof storage.list === 'function'
      ? mapRowList(await storage.list())
      : [];
  };

  const collectMatching = (
    allEntries: readonly StorageEntryRecord[],
    shape: ShapeSpec,
    grant: WorkspaceGrant
  ): DocSummary[] => {
    const limit = resolveShapeLimit(shape);
    const docs: DocSummary[] = [];
    for (const item of allEntries) {
      if (docs.length >= limit) break;
      const projected = projectForGrant(
        grant,
        item.summary,
        item.entry.document
      );
      if (projected && evaluateShapeFilter(projected, shape.where)) {
        docs.push(projected);
      }
    }
    return docs;
  };

  const appendLog = (record: Omit<ShapeLogRecord, 'seq'>): number => {
    seq += 1;
    log.push({ ...record, seq });
    while (log.length - logHead > maxLogEntries) {
      const evicted = log[logHead];
      log[logHead] = undefined;
      logHead += 1;
      if (evicted && evicted.seq > compactedFloor) compactedFloor = evicted.seq;
    }
    if (logHead > 512 && logHead * 2 >= log.length) {
      log = log.slice(logHead);
      logHead = 0;
    }
    return seq;
  };

  const broadcastMutation = (
    docId: DocId,
    op: 'delete' | 'upsert',
    summary: DocSummary | undefined,
    entrySeq: number,
    doc?: DocumentValue
  ): void => {
    notifyPeersOnMutation(
      {
        makeCursor,
        peers,
        projection,
        recordCursorVisibleIds,
        resolveLimit: resolveShapeLimit,
      },
      docId,
      op,
      summary,
      entrySeq,
      doc
    );
  };

  const listVisibleDocIds = async (
    shape: ShapeSpec,
    grant: WorkspaceGrant
  ): Promise<Set<DocId>> => {
    if (resolveShapeLimit(shape) === 0) return new Set();
    const docs = collectMatching(await listAllEntries(), shape, grant);
    return new Set(docs.map((d) => d.id));
  };

  const computeSyncShapeFromEntries = (
    request: WorkspaceShapeSyncRequest,
    allEntries: readonly StorageEntryRecord[],
    snapSeq: number
  ): WorkspaceShapeSyncResult => {
    const { grant, shape } = request;
    const projectionKey = computeGrantProjectionKey(grant);
    const grantGen = grant.grantGeneration ?? 1;
    const handle = computeShapeHandle(shape, projectionKey);
    const docs = collectMatching(allEntries, shape, grant);
    const ops: WorkspaceShapeOp[] = docs.map((summary) => ({
      docId: summary.id,
      id: summary.id,
      op: 'upsert',
      seq: snapSeq,
      summary,
    }));
    if (Number.isFinite(resolveShapeLimit(shape))) {
      recordCursorVisibleIds(handle, snapSeq, new Set(docs.map((d) => d.id)));
    }
    return makeUpToDate(handle, snapSeq, grantGen, projectionKey, docs, ops);
  };

  const syncShapeSync = (
    request: WorkspaceShapeSyncRequest
  ): WorkspaceShapeSyncResult | null => {
    assertNotDestroyed();
    const { cursor, grant, shape } = request;
    const projectionKey = computeGrantProjectionKey(grant);
    const grantGen = grant.grantGeneration ?? 1;
    const handle = computeShapeHandle(shape, projectionKey);
    const limit = resolveShapeLimit(shape);

    if (cursor) {
      if (
        cursor.projectionKey !== projectionKey ||
        cursor.grantGeneration !== grantGen
      ) {
        return makeMustRefetch(grantGen, handle, 'acl-changed');
      }
      if (cursor.handle !== handle) {
        return makeMustRefetch(grantGen, handle, 'shape-changed');
      }
      if (
        cursor.epoch !== serverEpoch ||
        !Number.isSafeInteger(cursor.offset) ||
        cursor.offset < compactedFloor ||
        cursor.offset > seq
      ) {
        return makeMustRefetch(grantGen, handle, 'compacted');
      }

      let visibleIds: Set<DocId> | null = null;
      if (Number.isFinite(limit)) {
        if (limit === 0) {
          return makeUpToDate(handle, seq, grantGen, projectionKey, [], []);
        }
        const priorVisible = cursorVisibleIds.get(`${handle}:${cursor.offset}`);
        if (!priorVisible) {
          return makeMustRefetch(grantGen, handle, 'compacted');
        }
        visibleIds = new Set(priorVisible);
      }

      const ops: WorkspaceShapeOp[] = [];
      const docsById = new Map<DocId, DocSummary>();
      const removeFromDelta = (entry: ShapeLogRecord, wasVisible: boolean) => {
        docsById.delete(entry.docId);
        visibleIds?.delete(entry.docId);
        if (wasVisible && limit > 0) {
          ops.push({
            docId: entry.docId,
            id: entry.docId,
            op: 'delete',
            seq: entry.seq,
          });
        }
      };

      for (let i = logHead; i < log.length; i += 1) {
        const entry = log[i];
        if (!entry || entry.seq <= cursor.offset) continue;
        const prevProjected = entry.prevSummary
          ? projectForGrant(grant, entry.prevSummary, entry.prevDoc)
          : null;
        const wasVisible = visibleIds
          ? visibleIds.has(entry.docId)
          : prevProjected !== null &&
            evaluateShapeFilter(prevProjected, shape.where);

        if (entry.op === 'delete' || !entry.summary) {
          removeFromDelta(entry, wasVisible);
          continue;
        }
        const projected = projectForGrant(grant, entry.summary, entry.doc);
        if (projected && evaluateShapeFilter(projected, shape.where)) {
          const canEmit = visibleIds
            ? visibleIds.has(entry.docId) || visibleIds.size < limit
            : limit > 0 && (docsById.has(entry.docId) || docsById.size < limit);
          if (canEmit) {
            visibleIds?.add(entry.docId);
            ops.push({
              docId: entry.docId,
              id: entry.docId,
              op: 'upsert',
              seq: entry.seq,
              summary: projected,
            });
            docsById.set(entry.docId, projected);
          }
        } else if (wasVisible) {
          removeFromDelta(entry, true);
        }
      }
      if (visibleIds) recordCursorVisibleIds(handle, seq, visibleIds);
      return makeUpToDate(
        handle,
        seq,
        grantGen,
        projectionKey,
        [...docsById.values()],
        ops
      );
    }

    const snapSeq = seq;
    const syncEntries = listAllEntriesSync();
    return syncEntries === null
      ? null
      : computeSyncShapeFromEntries(request, syncEntries, snapSeq);
  };

  const syncShape = async (
    request: WorkspaceShapeSyncRequest
  ): Promise<WorkspaceShapeSyncResult> => {
    const fast = syncShapeSync(request);
    if (fast !== null) return fast;
    const snapSeq = seq;
    return computeSyncShapeFromEntries(
      request,
      await listAllEntries(),
      snapSeq
    );
  };

  return {
    appendLog,
    broadcastMutation,
    listVisibleDocIds,
    syncShape,
    syncShapeSync,
  };
}
