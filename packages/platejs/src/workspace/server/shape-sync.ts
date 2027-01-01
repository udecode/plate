import type { DocumentJSON } from '../../core';
import {
  type DocId,
  type DocSummary,
  type ShapeSpec,
  type WorkspaceShapeOp,
  evaluateShapeFilter,
} from '../types';
import {
  type WorkspaceGrant,
  computeGrantProjectionKey,
  computeShapeHandle,
} from './acl';
import {
  type ConnectedPeer,
  notifyPeer,
  refreshPeerOpenDoc,
  toLegacyShapeMessage,
} from './peer-grant';
import {
  type WorkspaceProjection,
  authorizeAndRedactForGrant,
  ensureSummary,
} from './projection';
import {
  type Awaitable,
  type WorkspaceServerStorage,
  type WorkspaceServerStorageEntry,
  isThenable,
  whenReady,
} from './storage';
import type {
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
} from './types';

/** One write. It deletes the document when it has no `summary`. */
interface ShapeLogRecord {
  readonly doc?: DocumentJSON;
  readonly docId: DocId;
  readonly prevDoc?: DocumentJSON;
  readonly prevSummary?: DocSummary;
  readonly seq: number;
  readonly summary?: DocSummary;
}

interface StoredDoc {
  readonly doc?: DocumentJSON;
  readonly summary: DocSummary;
}

/** One shape as one grant sees it. Its cursors are good for nothing else. */
interface ShapeView {
  readonly grant: WorkspaceGrant;
  readonly grantGeneration: number;
  readonly handle: string;
  readonly limit: number;
  readonly projectionKey: string;
  readonly where: ShapeSpec['where'];
}

export type ShapeSyncRuntime = ReturnType<typeof createShapeSyncRuntime>;

const MAX_CURSOR_VISIBLE_SNAPSHOTS = 1024;
const LOG_TRIM_BATCH = 512;

function resolveShapeLimit({ limit }: ShapeSpec): number {
  if (limit === undefined) return Infinity;
  return Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
}

const viewShape = (
  shape: ShapeSpec,
  grant: WorkspaceGrant,
  projectionKey: string
): ShapeView => ({
  grant,
  grantGeneration: grant.grantGeneration ?? 1,
  handle: computeShapeHandle(shape, projectionKey),
  limit: resolveShapeLimit(shape),
  projectionKey,
  where: shape.where,
});

const shapeOp = (
  docId: DocId,
  seq: number,
  summary: DocSummary | null
): WorkspaceShapeOp =>
  summary
    ? { docId, id: docId, op: 'upsert', seq, summary }
    : { docId, id: docId, op: 'delete', seq };

export function createShapeSyncRuntime({
  assertNotDestroyed,
  maxLogEntries,
  peers,
  projection,
  serverEpoch,
  storage,
}: {
  readonly assertNotDestroyed: () => void;
  readonly maxLogEntries: number;
  readonly peers: ReadonlyMap<string, ConnectedPeer>;
  readonly projection?: WorkspaceProjection;
  readonly serverEpoch: string;
  readonly storage: WorkspaceServerStorage;
}) {
  // The records of the last writes, whose numbers have no gaps. `seq` is the number of the last one.
  let log: ShapeLogRecord[] = [];
  let seq = 0;
  const cursorVisibleIds = new Map<string, ReadonlySet<DocId>>();

  /** An answer that brings a client up to `offset`. */
  const upToDate = (
    { grantGeneration, handle, limit, projectionKey }: ShapeView,
    offset: number,
    visibleIds: ReadonlySet<DocId>,
    docs: readonly DocSummary[],
    ops: readonly WorkspaceShapeOp[]
  ): WorkspaceShapeSyncResult => {
    // A limited shape can't tell from the log alone which documents its client has.
    if (Number.isFinite(limit)) {
      const key = `${handle}:${offset}`;
      cursorVisibleIds.delete(key);
      cursorVisibleIds.set(key, new Set(visibleIds));
      if (cursorVisibleIds.size > MAX_CURSOR_VISIBLE_SNAPSHOTS) {
        const [oldest] = cursorVisibleIds.keys();
        cursorVisibleIds.delete(oldest);
      }
    }
    return {
      control: 'up-to-date',
      cursor: {
        epoch: serverEpoch,
        grantGeneration,
        handle,
        offset,
        projectionKey,
      },
      docs,
      grantGeneration,
      ops,
    };
  };

  /** What the grant may see of a document when the shape has it. The filter only reads what the grant left. */
  const matchShape = (
    { grant, where }: ShapeView,
    summary: DocSummary | undefined,
    doc: DocumentJSON | undefined
  ): DocSummary | null => {
    const projected =
      summary &&
      authorizeAndRedactForGrant(summary.id, summary, doc, grant, projection)
        ?.summary;
    return projected && evaluateShapeFilter(projected, where)
      ? projected
      : null;
  };

  const toStoredDoc = (
    docId: DocId,
    entry: WorkspaceServerStorageEntry
  ): StoredDoc => ({
    doc: entry.document,
    summary: ensureSummary(docId, entry, projection),
  });

  const readStoredDocs = (): Awaitable<readonly StoredDoc[]> => {
    if (typeof storage.listIds !== 'function') {
      return whenReady(storage.list?.() ?? [], (entries) =>
        entries.flatMap((entry) => {
          const docId = entry.docId ?? entry.summary?.id;
          return docId ? [toStoredDoc(docId, entry)] : [];
        })
      );
    }
    return whenReady(storage.listIds(), (ids) => {
      const docs: StoredDoc[] = [];
      const readFrom = (start: number): Awaitable<readonly StoredDoc[]> => {
        for (let index = start; index < ids.length; index += 1) {
          const docId = ids[index];
          const add = (
            entry: WorkspaceServerStorageEntry | null | undefined
          ) => {
            if (entry) docs.push(toStoredDoc(docId, entry));
          };
          const entry = storage.get(docId);
          if (isThenable(entry)) {
            return entry.then((value) => {
              add(value);
              return readFrom(index + 1);
            });
          }
          add(entry);
        }
        return docs;
      };
      return readFrom(0);
    });
  };

  const readMatches = (view: ShapeView): Awaitable<readonly DocSummary[]> =>
    whenReady(readStoredDocs(), (stored) => {
      const matches: DocSummary[] = [];
      for (const { doc, summary } of stored) {
        if (matches.length >= view.limit) break;
        const match = matchShape(view, summary, doc);
        if (match) matches.push(match);
      }
      return matches;
    });

  /** What a write changes for a client that has `visibleIds`. Null when that is nothing. */
  const applyRecord = (
    view: ShapeView,
    visibleIds: Set<DocId>,
    { doc, docId, prevDoc, prevSummary, seq: offset, summary }: ShapeLogRecord
  ): WorkspaceShapeOp | null => {
    const match = matchShape(view, summary, doc);
    if (match) {
      if (!visibleIds.has(docId) && visibleIds.size >= view.limit) return null;
      visibleIds.add(docId);
    } else if (!visibleIds.delete(docId)) {
      // After a resume without a limit, the client can have more than `visibleIds`.
      const isKnown =
        !Number.isFinite(view.limit) && matchShape(view, prevSummary, prevDoc);
      if (!isKnown) return null;
    }
    return shapeOp(docId, offset, match);
  };

  /**
   * Gives `take` the answer and the documents that the client then has. No write comes in between, and it runs in the same
   * tick when the storage answers at once.
   */
  const openShape = <T>(
    { cursor, grant, shape }: WorkspaceShapeSyncRequest,
    take: (answer: WorkspaceShapeSyncResult, visibleIds: Set<DocId>) => T
  ): Awaitable<T> => {
    assertNotDestroyed();
    const view = viewShape(shape, grant, computeGrantProjectionKey(grant));
    const { grantGeneration, handle, limit, projectionKey } = view;
    const offset = cursor ? cursor.offset : seq;
    return whenReady(cursor ? [] : readMatches(view), (found) => {
      const known = cursor
        ? cursorVisibleIds.get(`${handle}:${offset}`)
        : found.map(({ id }) => id);
      const visibleIds = new Set(known);
      const refuse = (reason: 'acl-changed' | 'compacted' | 'shape-changed') =>
        take(
          {
            control: 'must-refetch',
            grantGeneration,
            handle,
            reason,
            reset: true,
          } as WorkspaceShapeSyncResult,
          visibleIds
        );
      if (
        cursor &&
        (cursor.projectionKey !== projectionKey ||
          cursor.grantGeneration !== grantGeneration)
      ) {
        return refuse('acl-changed');
      }
      if (cursor && cursor.handle !== handle) return refuse('shape-changed');
      const isInLog =
        (!cursor || cursor.epoch === serverEpoch) &&
        Number.isSafeInteger(offset) &&
        offset >= Math.max(0, seq - maxLogEntries) &&
        offset <= seq &&
        (known || !Number.isFinite(limit));
      if (!isInLog) return refuse('compacted');

      const docs = new Map(found.map((summary) => [summary.id, summary]));
      const ops = found.map((summary) => shapeOp(summary.id, offset, summary));
      for (const record of log.slice(log.length - seq + offset)) {
        const op = applyRecord(view, visibleIds, record);
        if (!op) continue;
        if (op.op === 'upsert') docs.set(op.docId, op.summary);
        else docs.delete(op.docId);
        ops.push(op);
      }
      return take(
        upToDate(view, seq, visibleIds, [...docs.values()], ops),
        visibleIds
      );
    });
  };

  const notifySubscribers = (
    peer: ConnectedPeer,
    record: ShapeLogRecord
  ): void => {
    const { grant } = peer;
    const projectionKey = computeGrantProjectionKey(grant);
    for (const sub of peer.subs.values()) {
      const { offset, shape, subscriptionId, visibleIds } = sub;
      if (record.seq <= offset) continue;
      const view = viewShape(shape, grant, projectionKey);
      const op = applyRecord(view, visibleIds, record);
      if (!op) continue;
      const docs = op.op === 'upsert' ? [op.summary] : [];
      const delta = upToDate(view, record.seq, visibleIds, docs, [op]);
      notifyPeer(peer, toLegacyShapeMessage(delta, { subscriptionId }));
    }
  };

  /** The writes that not every peer knows about yet. */
  const queue: ShapeLogRecord[] = [];
  /** Adds a write to the log and tells every peer that may know about it. */
  const publish = (write: Omit<ShapeLogRecord, 'seq'>): void => {
    seq += 1;
    const record = { ...write, seq };
    log.push(record);
    if (log.length > maxLogEntries + LOG_TRIM_BATCH) {
      log = log.slice(-maxLogEntries);
    }
    // A handler can write too. Its write waits here until all peers have this one.
    if (queue.push(record) > 1) return;
    try {
      for (const next of queue) {
        const { doc, docId, summary } = next;
        for (const peer of peers.values()) {
          if (peer.closed || !peer.authorized) continue;
          notifySubscribers(peer, next);
          refreshPeerOpenDoc(peer, docId, summary, doc, projection);
        }
      }
    } finally {
      queue.length = 0;
    }
  };

  return { openShape, publish };
}
