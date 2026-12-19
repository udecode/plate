import {
  assertSafeValueGraph,
  cloneValue,
  type DocumentValue,
  getPlainText,
  sameValue,
} from '../../core';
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
  computeGrantProjectionKey,
  computeShapeHandle,
  hasGrantLens,
  isIdentityLens,
  resolveGrantLens,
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
  authorizeAndRedactForGrant,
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
  WorkspaceAuthRequest,
  WorkspacePeerHandle,
  WorkspacePutDocumentInput,
  WorkspaceShapeSyncRequest,
  WorkspaceShapeSyncResult,
  WorkspaceSyncServer,
} from './types';

export type {
  CreateWorkspaceSyncServerOptions,
  WorkspaceAccessLevel,
  WorkspaceAuthRequest,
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
export type { WorkspaceDocSnapshotMessage } from '../types';
export { createWorkspaceSocketCodec, memoryWorkspaceStorage };

/** Creates an in-process `WorkspaceTransport` wired directly to a `WorkspaceSyncServer`. */
export function loopbackWorkspaceTransport<TEditor = unknown>(
  server: WorkspaceSyncServer<TEditor>,
  request: WorkspaceAuthRequest & { readonly grant?: WorkspaceGrant } = {
    actor: 'local',
  }
): import('../client').WorkspaceTransport {
  return {
    close: () => {},
    connect: (handlers) => {
      const peer = server.connect(request, handlers);
      return {
        close: () => {
          peer.close();
        },
        send: (message) => {
          void peer.send(message);
        },
      };
    },
    fetchDoc: async (docId) => {
      if (request.grant) {
        const entry = await server.getDocument(docId, request.grant);
        return entry?.document ?? null;
      }
      let result: DocumentValue | null = null;
      const reqId = `loopback_fetch_${docId}_${Date.now()}`;
      const peer = server.connect(request, {
        onClose: () => {},
        onMessage: (msg) => {
          if (msg.type === 'doc-snapshot' && msg.requestId === reqId) {
            result = (msg.document as DocumentValue | undefined) ?? null;
          }
        },
      });
      try {
        await peer.send({ docId, requestId: reqId, type: 'doc-open' });
      } finally {
        peer.close();
      }
      return result;
    },
  };
}

interface ShapeLogRecord {
  readonly doc?: DocumentValue;
  readonly docId: DocId;
  readonly op: 'delete' | 'upsert';
  readonly prevDoc?: DocumentValue;
  readonly prevSummary?: DocSummary;
  readonly seq: number;
  readonly summary?: DocSummary;
}

let nextServerEpochSeq = 1;
const DEFAULT_MAX_PEER_SUBS = 64;
const MAX_CURSOR_VISIBLE_SNAPSHOTS = 1024;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const deeplyFrozen = new WeakSet<object>();

function deepFreezeDocValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (deeplyFrozen.has(value) || seen.has(value)) return value;
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    value instanceof Map ||
    value instanceof Set
  ) {
    return value;
  }
  seen.add(value);
  let allImmutable = true;
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeDocValue(item, seen);
      if (
        item !== null &&
        typeof item === 'object' &&
        !deeplyFrozen.has(item)
      ) {
        allImmutable = false;
      }
    }
    if (!Object.isFrozen(value)) Object.freeze(value);
    if (allImmutable) deeplyFrozen.add(value);
    return value;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  if (proto === Object.prototype || proto === null) {
    const rec = value as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      const child = rec[key];
      deepFreezeDocValue(child, seen);
      if (
        child !== null &&
        typeof child === 'object' &&
        !deeplyFrozen.has(child)
      ) {
        allImmutable = false;
      }
    }
    if (!Object.isFrozen(value)) Object.freeze(value);
    if (allImmutable) deeplyFrozen.add(value);
    return value;
  }
  return value;
}

function shareImmutableDocRef(
  doc: DocumentValue | undefined
): DocumentValue | undefined {
  if (!doc) return undefined;
  return deeplyFrozen.has(doc) ? doc : deepFreezeDocValue(cloneValue(doc));
}

function resolveShapeLimit(shape: ShapeSpec): number {
  if (shape.limit === undefined) return Number.POSITIVE_INFINITY;
  if (typeof shape.limit !== 'number' || !Number.isFinite(shape.limit)) {
    return 0;
  }
  return Math.max(0, Math.floor(shape.limit));
}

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
  if (
    options.maxPeerSubscriptions !== undefined &&
    (!Number.isFinite(options.maxPeerSubscriptions) ||
      options.maxPeerSubscriptions <= 0)
  ) {
    throw new RangeError(
      `Invalid maxPeerSubscriptions "${String(options.maxPeerSubscriptions)}": expected positive finite number`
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

  let log: Array<ShapeLogRecord | undefined> = [];
  let logHead = 0;
  let seq = 0;
  let compactedFloor = 0;
  let nextPeerId = 1;
  let destroyed = false;
  let mutationQueue: Promise<unknown> = Promise.resolve();

  const peers = new Map<string, ConnectedPeer>();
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

  const assertNotDestroyed = (): void => {
    if (destroyed) throw new Error('WorkspaceSyncServer is destroyed');
  };

  const enqueueMutation = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = mutationQueue.then(fn);
    mutationQueue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

  const ensureSummary = (
    docId: DocId,
    entry: WorkspaceServerStorageEntry
  ): DocSummary => {
    if (entry.summary) {
      return {
        aliases: [],
        properties: {},
        tags: [],
        title: '',
        ...entry.summary,
        docId,
        id: docId,
      };
    }
    const doc = entry.document;
    const projected = doc
      ? options.projection?.project
        ? options.projection.project(doc, docId)
        : options.projection?.compute
          ? options.projection.compute({ value: () => doc }, docId)
          : undefined
      : undefined;
    const bodyText =
      projected?.bodyText ??
      (entry.document && Array.isArray(entry.document.children)
        ? getPlainText(entry.document.children)
        : undefined);
    return {
      aliases: [...(projected?.aliases ?? [])],
      ...(bodyText ? { bodyText } : {}),
      docId,
      id: docId,
      properties: projected?.properties ?? {},
      tags: [...(projected?.tags ?? [])],
      title: projected?.title ?? '',
      updatedAt: entry.updatedAt ?? 0,
      version: entry.version,
    };
  };

  const authorizeAndRedact = (
    docId: DocId,
    rawSummary: DocSummary,
    doc: DocumentValue | undefined,
    grant: WorkspaceGrant
  ) =>
    authorizeAndRedactForGrant(
      docId,
      rawSummary,
      doc,
      grant,
      options.projection
    );

  const hasActiveGrantLens = (
    grant: WorkspaceGrant,
    docId: DocId,
    rawSummary: DocSummary
  ): boolean => {
    if (!hasGrantLens(grant)) return false;
    try {
      const lens = resolveGrantLens(grant, docId, cloneValue(rawSummary));
      return lens !== null && !isIdentityLens(lens);
    } catch {
      return true;
    }
  };

  const listAllEntriesSync = (): Array<{
    readonly docId: DocId;
    readonly entry: WorkspaceServerStorageEntry;
    readonly summary: DocSummary;
  }> | null => {
    if (typeof storage.listIds === 'function') {
      const maybeIds = storage.listIds();
      if (
        maybeIds &&
        typeof (maybeIds as PromiseLike<unknown>).then === 'function'
      ) {
        return null;
      }
      const out: Array<{
        readonly docId: DocId;
        readonly entry: WorkspaceServerStorageEntry;
        readonly summary: DocSummary;
      }> = [];
      for (const docId of maybeIds as readonly DocId[]) {
        const maybeEntry = storage.get(docId);
        if (
          maybeEntry &&
          typeof (maybeEntry as PromiseLike<unknown>).then === 'function'
        ) {
          return null;
        }
        const entry = maybeEntry as
          | WorkspaceServerStorageEntry
          | null
          | undefined;
        if (!entry) continue;
        out.push({ docId, entry, summary: ensureSummary(docId, entry) });
      }
      return out;
    }
    if (typeof storage.list === 'function') {
      const maybeRows = storage.list();
      if (
        maybeRows &&
        typeof (maybeRows as PromiseLike<unknown>).then === 'function'
      ) {
        return null;
      }
      const out: Array<{
        readonly docId: DocId;
        readonly entry: WorkspaceServerStorageEntry;
        readonly summary: DocSummary;
      }> = [];
      for (const entry of maybeRows as readonly WorkspaceServerStorageEntry[]) {
        const docId = entry.docId ?? entry.summary?.id;
        if (!docId) continue;
        out.push({ docId, entry, summary: ensureSummary(docId, entry) });
      }
      return out;
    }
    return [];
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
    const withId = { ...entry, docId };
    if (storage.put.length === 1) {
      await (
        storage.put as unknown as (
          e: WorkspaceServerStorageEntry
        ) => Promise<void> | void
      )(withId);
    } else {
      await storage.put(docId, withId);
    }
  };

  const appendLog = (record: Omit<ShapeLogRecord, 'seq'>): number => {
    seq += 1;
    log.push({ ...record, seq });
    while (log.length - logHead > maxLogEntries) {
      const evicted = log[logHead];
      log[logHead] = undefined;
      logHead += 1;
      if (evicted && evicted.seq > compactedFloor) {
        compactedFloor = evicted.seq;
      }
    }
    if (logHead > 512 && logHead * 2 >= log.length) {
      log = log.slice(logHead);
      logHead = 0;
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

  const projectSummaryForGrantAndLens = (
    grant: WorkspaceGrant,
    rawSummary: DocSummary,
    doc?: DocumentValue
  ): DocSummary | null => {
    const redacted = authorizeAndRedact(rawSummary.id, rawSummary, doc, grant);
    return redacted ? redacted.summary : null;
  };

  const broadcastMutation = (
    docId: DocId,
    op: 'delete' | 'upsert',
    summary: DocSummary | undefined,
    entrySeq: number,
    doc?: DocumentValue
  ): void => {
    for (const peer of peers.values()) {
      if (peer.closed || !peer.authorized) continue;
      const projectionKey = computeGrantProjectionKey(peer.grant);
      const grantGen = peer.grantGeneration;
      for (const sub of peer.subs.values()) {
        const handle = computeShapeHandle(sub.shape, projectionKey);
        const limit = resolveShapeLimit(sub.shape);
        const wasVisible = sub.visibleIds.has(docId);
        const projected =
          op === 'upsert' && summary
            ? projectSummaryForGrantAndLens(peer.grant, summary, doc)
            : null;
        const matches =
          projected !== null && evaluateShapeFilter(projected, sub.shape.where);
        const canAdd = wasVisible || sub.visibleIds.size < limit;

        if (matches && projected && canAdd) {
          sub.visibleIds.add(docId);
          if (Number.isFinite(limit)) {
            recordCursorVisibleIds(handle, entrySeq, sub.visibleIds);
          }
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
        } else if (wasVisible && (!matches || limit === 0)) {
          sub.visibleIds.delete(docId);
          if (Number.isFinite(limit)) {
            recordCursorVisibleIds(handle, entrySeq, sub.visibleIds);
          }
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
      const openRecord = peer.openDocs.get(docId);
      if (op === 'upsert' && summary && openRecord) {
        const stillReadable = authorizeAndRedact(
          docId,
          summary,
          doc,
          peer.grant
        );
        const lensProjectionChanged =
          stillReadable !== null &&
          hasActiveGrantLens(peer.grant, docId, summary) &&
          (!sameValue(stillReadable.document, openRecord.deliveredDocument) ||
            !sameValue(stillReadable.summary, openRecord.deliveredSummary));
        if (!stillReadable || lensProjectionChanged) {
          peer.openDocs.delete(docId);
          safeNotifyPeer(peer.onMessage, {
            docId,
            reason: 'acl-changed',
            type: 'doc-revoked',
          });
        } else {
          peer.openDocs.set(docId, {
            ...(openRecord.deliveredDocument !== undefined
              ? { deliveredDocument: openRecord.deliveredDocument }
              : {}),
            deliveredSummary: openRecord.deliveredSummary,
            ...(doc !== undefined ? { rawDoc: doc } : {}),
            rawSummary: summary,
          });
        }
      } else if (op === 'delete') {
        peer.openDocs.delete(docId);
      }
    }
  };

  const listVisibleDocIds = async (
    shape: ShapeSpec,
    grant: WorkspaceGrant
  ): Promise<Set<DocId>> => {
    const visible = new Set<DocId>();
    const limit = resolveShapeLimit(shape);
    if (limit === 0) return visible;
    const allEntries = await listAllEntries();
    for (const item of allEntries) {
      if (visible.size >= limit) break;
      const projected = projectSummaryForGrantAndLens(
        grant,
        item.summary,
        item.entry.document
      );
      if (!projected) continue;
      if (!evaluateShapeFilter(projected, shape.where)) continue;
      visible.add(item.docId);
    }
    return visible;
  };

  const computeSyncShapeFromEntries = (
    request: WorkspaceShapeSyncRequest,
    allEntries: ReadonlyArray<{
      readonly docId: DocId;
      readonly entry: WorkspaceServerStorageEntry;
      readonly summary: DocSummary;
    }>,
    snapSeq: number
  ): WorkspaceShapeSyncResult => {
    const { grant, shape } = request;
    const projectionKey = computeGrantProjectionKey(grant);
    const grantGen = grant.grantGeneration ?? 1;
    const handle = computeShapeHandle(shape, projectionKey);
    const limit = resolveShapeLimit(shape);
    const docs: DocSummary[] = [];
    const ops: WorkspaceShapeOp[] = [];

    for (const item of allEntries) {
      if (docs.length >= limit) break;
      const projected = projectSummaryForGrantAndLens(
        grant,
        item.summary,
        item.entry.document
      );
      if (!projected) continue;
      if (!evaluateShapeFilter(projected, shape.where)) continue;
      docs.push(projected);
      ops.push({
        docId: item.docId,
        id: item.docId,
        op: 'upsert',
        seq: snapSeq,
        summary: projected,
      });
    }

    if (Number.isFinite(limit)) {
      recordCursorVisibleIds(handle, snapSeq, new Set(docs.map((d) => d.id)));
    }

    return {
      control: 'up-to-date',
      cursor: makeCursor(handle, snapSeq, grantGen, projectionKey),
      docs,
      grantGeneration: grantGen,
      ops,
    };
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
        return {
          control: 'must-refetch',
          grantGeneration: grantGen,
          handle,
          reason: 'acl-changed',
          reset: true,
        } as WorkspaceShapeSyncResult;
      }
      if (cursor.handle !== handle) {
        return {
          control: 'must-refetch',
          grantGeneration: grantGen,
          handle,
          reason: 'shape-changed',
          reset: true,
        } as WorkspaceShapeSyncResult;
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
          reset: true,
        } as WorkspaceShapeSyncResult;
      }

      const isFiniteLimit = Number.isFinite(limit);
      let visibleIds: Set<DocId> | null = null;
      if (isFiniteLimit) {
        if (limit === 0) {
          return {
            control: 'up-to-date',
            cursor: makeCursor(handle, seq, grantGen, projectionKey),
            docs: [],
            grantGeneration: grantGen,
            ops: [],
          };
        }
        const priorVisible = cursorVisibleIds.get(`${handle}:${cursor.offset}`);
        if (!priorVisible) {
          return {
            control: 'must-refetch',
            grantGeneration: grantGen,
            handle,
            reason: 'compacted',
            reset: true,
          } as WorkspaceShapeSyncResult;
        }
        visibleIds = new Set(priorVisible);
      }

      const ops: WorkspaceShapeOp[] = [];
      const docsById = new Map<DocId, DocSummary>();
      for (let i = logHead; i < log.length; i += 1) {
        const entry = log[i];
        if (!entry || entry.seq <= cursor.offset) continue;
        const prevProjected = entry.prevSummary
          ? projectSummaryForGrantAndLens(
              grant,
              entry.prevSummary,
              entry.prevDoc
            )
          : null;
        const wasVisible = visibleIds
          ? visibleIds.has(entry.docId)
          : prevProjected !== null &&
            evaluateShapeFilter(prevProjected, shape.where);

        if (entry.op === 'delete' || !entry.summary) {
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
          continue;
        }
        const projected = projectSummaryForGrantAndLens(
          grant,
          entry.summary,
          entry.doc
        );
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
          docsById.delete(entry.docId);
          visibleIds?.delete(entry.docId);
          if (limit > 0) {
            ops.push({
              docId: entry.docId,
              id: entry.docId,
              op: 'delete',
              seq: entry.seq,
            });
          }
        }
      }
      if (visibleIds) {
        recordCursorVisibleIds(handle, seq, visibleIds);
      }
      return {
        control: 'up-to-date',
        cursor: makeCursor(handle, seq, grantGen, projectionKey),
        docs: [...docsById.values()],
        grantGeneration: grantGen,
        ops,
      };
    }

    const snapSeq = seq;
    const syncEntries = listAllEntriesSync();
    if (syncEntries === null) return null;
    return computeSyncShapeFromEntries(request, syncEntries, snapSeq);
  };

  const syncShape = async (
    request: WorkspaceShapeSyncRequest
  ): Promise<WorkspaceShapeSyncResult> => {
    const fast = syncShapeSync(request);
    if (fast !== null) return fast;
    const snapSeq = seq;
    const allEntries = await listAllEntries();
    return computeSyncShapeFromEntries(request, allEntries, snapSeq);
  };

  const openDocument = async (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<{
    readonly entry: WorkspaceServerStorageEntry;
    readonly rawDoc?: DocumentValue;
    readonly rawSummary: DocSummary;
  } | null> => {
    assertNotDestroyed();
    const docId = parseDocId(rawDocId);
    if (!docId) return null;
    const existing = await storage.get(docId);
    if (!existing) return null;
    const rawSummary = ensureSummary(docId, existing);
    const rawDoc = shareImmutableDocRef(existing.document);
    if (!grant) {
      return {
        entry: cloneValue({ ...existing, docId, summary: rawSummary }),
        ...(rawDoc !== undefined ? { rawDoc } : {}),
        rawSummary,
      };
    }
    const redacted = authorizeAndRedact(
      docId,
      rawSummary,
      existing.document,
      grant
    );
    if (!redacted) return null;

    return {
      entry: {
        docId,
        ...(redacted.document ? { document: redacted.document } : {}),
        summary: redacted.summary,
        updatedAt: existing.updatedAt ?? rawSummary.updatedAt ?? 0,
        version: existing.version,
      },
      ...(rawDoc !== undefined ? { rawDoc } : {}),
      rawSummary,
    };
  };

  const getDocument = async (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry | null> => {
    const opened = await openDocument(rawDocId, grant);
    return opened ? opened.entry : null;
  };

  const putDocument = (
    input: WorkspacePutDocumentInput & {
      readonly grant?: WorkspaceGrant;
      readonly value?: DocumentValue;
    },
    grantArg?: WorkspaceGrant
  ): Promise<WorkspaceServerStorageEntry> =>
    enqueueMutation(async () => {
      assertNotDestroyed();
      const { grant: embeddedGrant, value: valueAlias, ...restInput } = input;
      const grant = grantArg ?? embeddedGrant;
      const inputDoc = restInput.document ?? valueAlias;
      const rawId = restInput.docId ?? restInput.id;
      const docId = parseDocId(rawId);
      if (!docId) throw new TypeError(`Invalid docId "${String(rawId)}"`);

      if (
        restInput.properties !== undefined &&
        !isPlainObject(restInput.properties)
      ) {
        throw new TypeError('putDocument properties must be a plain object');
      }
      if (
        inputDoc !== undefined &&
        (!isPlainObject(inputDoc) || !Array.isArray(inputDoc.children))
      ) {
        throw new TypeError(
          'putDocument document must be a DocumentValue with a children array'
        );
      }
      assertSafeValueGraph(
        {
          ...restInput,
          ...(inputDoc !== undefined ? { document: inputDoc } : {}),
        },
        32,
        'putDocument input'
      );

      if (
        grant &&
        (grant.access === undefined ||
          (typeof grant.access === 'string' &&
            grant.access !== 'edit' &&
            grant.access !== 'admin'))
      ) {
        throw new Error(`Write denied for doc "${docId}"`);
      }

      const existing = await storage.get(docId);
      const prevSummary = existing ? ensureSummary(docId, existing) : null;

      if (grant && prevSummary && !canWriteEntry(grant, docId, prevSummary)) {
        throw new Error(`Write denied for doc "${docId}"`);
      }

      const now =
        restInput.updatedAt !== undefined &&
        Number.isFinite(restInput.updatedAt)
          ? Math.floor(restInput.updatedAt)
          : Date.now();
      const version = (existing?.version ?? 0) + 1;
      const docVal = inputDoc
        ? deepFreezeDocValue(cloneValue(inputDoc))
        : shareImmutableDocRef(existing?.document);
      const projectedFromDoc = inputDoc
        ? options.projection?.project
          ? options.projection.project(docVal as DocumentValue, docId)
          : options.projection?.compute
            ? options.projection.compute(
                { value: () => docVal as DocumentValue },
                docId
              )
            : undefined
        : undefined;
      const bodyText =
        restInput.bodyText !== undefined
          ? restInput.bodyText
          : inputDoc !== undefined
            ? (projectedFromDoc?.bodyText ?? getPlainText(inputDoc.children))
            : prevSummary?.bodyText;
      const props = restInput.properties
        ? cloneValue(restInput.properties)
        : projectedFromDoc?.properties
          ? cloneValue(projectedFromDoc.properties)
          : (prevSummary?.properties ?? {});
      const aliases =
        restInput.aliases !== undefined
          ? [...restInput.aliases]
          : (projectedFromDoc?.aliases ?? prevSummary?.aliases);
      const tags =
        restInput.tags !== undefined
          ? [...restInput.tags]
          : (projectedFromDoc?.tags ?? prevSummary?.tags);
      const sensitivity =
        restInput.sensitivity !== undefined
          ? cloneValue(restInput.sensitivity)
          : projectedFromDoc?.sensitivity !== undefined
            ? cloneValue(projectedFromDoc.sensitivity)
            : prevSummary?.sensitivity !== undefined
              ? cloneValue(prevSummary.sensitivity)
              : undefined;

      const summary: DocSummary = {
        aliases: aliases ?? [],
        ...(bodyText !== undefined ? { bodyText } : {}),
        docId,
        id: docId,
        properties: props,
        ...(sensitivity !== undefined ? { sensitivity } : {}),
        tags: tags ?? [],
        title:
          restInput.title ??
          projectedFromDoc?.title ??
          prevSummary?.title ??
          '',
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
      const prevDocRef = shareImmutableDocRef(existing?.document);
      const entrySeq = appendLog({
        ...(docVal ? { doc: docVal } : {}),
        docId,
        op: 'upsert',
        ...(prevDocRef ? { prevDoc: prevDocRef } : {}),
        ...(prevSummary ? { prevSummary } : {}),
        summary,
      });
      broadcastMutation(docId, 'upsert', summary, entrySeq, docVal);
      return cloneValue(entry);
    });

  const deleteDocument = (
    rawDocId: string,
    grant?: WorkspaceGrant
  ): Promise<boolean> =>
    enqueueMutation(async () => {
      assertNotDestroyed();
      const docId = parseDocId(rawDocId);
      if (!docId) throw new TypeError(`Invalid docId "${String(rawDocId)}"`);
      if (
        grant &&
        (grant.access === undefined ||
          (typeof grant.access === 'string' &&
            grant.access !== 'edit' &&
            grant.access !== 'admin'))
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
          throw new Error(decision.reason ?? `Write denied for doc "${docId}"`);
        }
      }
      await storage.delete(docId);
      const prevDocRef = shareImmutableDocRef(existing.document);
      const entrySeq = appendLog({
        docId,
        op: 'delete',
        ...(prevDocRef ? { prevDoc: prevDocRef } : {}),
        prevSummary,
      });
      broadcastMutation(docId, 'delete', undefined, entrySeq);
      return true;
    });

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    for (const peer of [...peers.values()]) {
      if (!peer.closed) {
        peer.closed = true;
        peer.authorized = false;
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
      assertNotDestroyed();
      const peerId = `peer_${nextPeerId}`;
      nextPeerId += 1;
      return createConnectedPeerHandle({
        authorize: options.authorize,
        deleteDocument,
        handlers,
        listVisibleDocIds,
        maxPeerSubs,
        openDocument: (docId, grant) => openDocument(docId, grant),
        peerId,
        peers,
        putDocument,
        req,
        syncShape,
        syncShapeSync,
      });
    },

    createDoc: (input, grant) => {
      const normalized = {
        ...input.summary,
        ...(input.initialValue !== undefined
          ? { document: input.initialValue }
          : input.document !== undefined
            ? { document: input.document }
            : {}),
        id: input.id,
      } as WorkspacePutDocumentInput;
      if (!grant) {
        const docId = parseDocId(normalized.docId ?? normalized.id);
        if (docId) {
          const existingMaybe = storage.get(docId);
          if (!(existingMaybe instanceof Promise)) {
            const existing = existingMaybe;
            const prevSummary = existing
              ? ensureSummary(docId, existing)
              : null;
            const now =
              normalized.updatedAt !== undefined &&
              Number.isFinite(normalized.updatedAt)
                ? Math.floor(normalized.updatedAt)
                : Date.now();
            const version = (existing?.version ?? 0) + 1;
            const docVal = normalized.document
              ? cloneValue(normalized.document)
              : existing?.document;
            const bodyText =
              normalized.bodyText ??
              (docVal ? getPlainText(docVal.children) : prevSummary?.bodyText);
            const summary: DocSummary = {
              aliases: normalized.aliases
                ? [...normalized.aliases]
                : (prevSummary?.aliases ?? []),
              ...(bodyText !== undefined ? { bodyText } : {}),
              docId,
              id: docId,
              properties: normalized.properties
                ? cloneValue(normalized.properties)
                : (prevSummary?.properties ?? {}),
              tags: normalized.tags
                ? [...normalized.tags]
                : (prevSummary?.tags ?? []),
              title: normalized.title ?? prevSummary?.title ?? '',
              updatedAt: now,
              version,
            };
            const entry: WorkspaceServerStorageEntry = {
              docId,
              ...(docVal ? { document: docVal } : {}),
              summary,
              updatedAt: now,
              version,
            };
            const putRes = storage.put(docId, entry);
            const entrySeq = appendLog({
              docId,
              op: 'upsert',
              ...(prevSummary ? { prevSummary } : {}),
              summary,
            });
            broadcastMutation(docId, 'upsert', summary, entrySeq, docVal);
            return putRes instanceof Promise
              ? putRes.then(() => cloneValue(entry))
              : Promise.resolve(cloneValue(entry));
          }
        }
      }
      return putDocument(normalized, grant);
    },
    deleteDocument,
    destroy,
    dispose: destroy,
    getDocument,
    putDocument,
    syncShape,

    updateGrant: (peerId, nextGrant) => {
      if (destroyed) return;
      applyPeerGrantUpdate(peers, peerId, nextGrant, (openId, grant, record) =>
        authorizeAndRedact(openId, record.rawSummary, record.rawDoc, grant)
      );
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
