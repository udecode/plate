import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type {
  DocumentBlockBatch,
  DocumentBlockQuery,
  DocumentSkeleton,
} from '../../sync/wire/skeleton';
import { WorkspaceError } from '../errors';
import type {
  DocId,
  DocSummary,
  Workspace,
  WorkspaceDelta,
  WorkspaceDocDelta,
} from '../types';
import { type QueryErrorCode, WorkspaceQueryError } from './errors';
import {
  extractDocumentBodyText,
  extractPublicDocumentRecords,
  serializeSummaryJson,
} from './extract';
import { normalizeLiveQuerySpec } from './ivm/plan-normalize';
import type {
  BodyTextExtractor,
  DocHierarchyResult,
  DocHierarchySpec,
  DocQueryPage,
  DocQuerySpec,
  DocSearchPage,
  DocSearchSpec,
  HybridDocSearchPage,
  HybridDocSearchSpec,
  InferLiveQueryData,
  LiveQuerySpec,
  RecordAggregateResult,
  RecordAggregateSpec,
  RecordQueryPage,
  RecordQuerySpec,
  WorkspaceLiveQuery,
  WorkspaceLiveQuerySnapshot,
  WorkspaceLiveQueryStatus,
  WorkspaceQueryAttachOptions,
  WorkspaceQueryChangeEvent,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
  WorkspaceQueryStore,
  WorkspaceQueryStoreStatus,
  WorkspaceQueryWorkerClientOptions,
  WorkspaceQueryWorkerHostOptions,
} from './types';

const isBenignColdReadError = (error: unknown): boolean =>
  error instanceof WorkspaceError &&
  (error.code === 'destroyed' ||
    error.code === 'doc-not-found' ||
    error.code === 'doc-unavailable');

const RPC_CHANNEL = 'workspace-query-v2';
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_REBUILD_TIMEOUT_MS = 0;
const DEFAULT_REBUILD_CHUNK_SIZE = 250;

type RpcRequestMessage = Readonly<{
  channel: typeof RPC_CHANNEL;
  id: number;
  kind: 'request';
  method:
    | 'aggregateRecords'
    | 'close'
    | 'flush'
    | 'getDocumentSkeleton'
    | 'hybridSearchDocs'
    | 'hydrateBlocks'
    | 'ingest'
    | 'queryDocs'
    | 'queryHierarchy'
    | 'queryRecords'
    | 'rebuild-abort'
    | 'rebuild-begin'
    | 'rebuild-chunk'
    | 'rebuild-commit'
    | 'rebuild-finalize'
    | 'searchDocs'
    | 'status'
    | 'updateBlockHeightHints'
    | 'verifyIntegrity';
  payload?: unknown;
}>;

type RpcResponseMessage =
  | Readonly<{
      channel: typeof RPC_CHANNEL;
      id: number;
      kind: 'response';
      ok: true;
      result: unknown;
    }>
  | Readonly<{
      channel: typeof RPC_CHANNEL;
      errorCode: QueryErrorCode;
      errorMessage: string;
      id: number;
      kind: 'response';
      ok: false;
    }>;

type RpcEventMessage = Readonly<{
  channel: typeof RPC_CHANNEL;
  event: WorkspaceQueryChangeEvent;
  kind: 'event';
}>;

type RpcWatchOpenMessage = Readonly<{
  channel: typeof RPC_CHANNEL;
  kind: 'watch-open';
  spec: LiveQuerySpec;
  viewId: number;
}>;

type RpcWatchCloseMessage = Readonly<{
  channel: typeof RPC_CHANNEL;
  kind: 'watch-close';
  viewId: number;
}>;

type RpcWatchAckMessage = Readonly<{
  channel: typeof RPC_CHANNEL;
  kind: 'watch-ack';
  seq: number;
  viewId: number;
}>;

type RpcWireWatchSnapshot = Readonly<{
  data: unknown;
  errorCode?: QueryErrorCode;
  errorMessage?: string;
  indexGeneration: number;
  status: WorkspaceLiveQueryStatus;
  totalCount: number;
}>;

type RpcWatchSnapshotMessage = Readonly<{
  channel: typeof RPC_CHANNEL;
  kind: 'watch-snapshot';
  seq: number;
  snapshot: RpcWireWatchSnapshot;
  viewId: number;
}>;

const isRpcMessage = (
  value: unknown
): value is
  | RpcEventMessage
  | RpcRequestMessage
  | RpcResponseMessage
  | RpcWatchAckMessage
  | RpcWatchCloseMessage
  | RpcWatchOpenMessage
  | RpcWatchSnapshotMessage =>
  typeof value === 'object' &&
  value !== null &&
  (value as { channel?: unknown }).channel === RPC_CHANNEL;

const toWireError = (
  error: unknown
): Readonly<{ errorCode: QueryErrorCode; errorMessage: string }> => {
  if (error instanceof WorkspaceQueryError) {
    return { errorCode: error.code, errorMessage: error.message };
  }

  return {
    errorCode: 'worker-error',
    errorMessage:
      error instanceof Error ? error.message : 'Worker RPC operation failed.',
  };
};

const stripSignal = <T extends Readonly<{ signal?: AbortSignal }>>(
  spec: T
): Omit<T, 'signal'> => {
  const { signal: _ignored, ...rest } = spec;

  return rest;
};

const awaitWithAbort = <T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      new WorkspaceQueryError('aborted', 'Workspace query aborted.')
    );
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new WorkspaceQueryError('aborted', 'Workspace query aborted.'));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
};

type StagedWorkerDeltaEntry =
  | Readonly<{ kind: 'clear' }>
  | Readonly<{ docId: DocId; kind: 'remove' }>
  | Readonly<{ kind: 'invalidate-content'; summary: DocSummary }>
  | Readonly<{
      bodyChanged: boolean;
      bodyText?: string;
      docId: DocId;
      document?: EditorDocumentValue;
      kind: 'upsert';
      needsColdRead: boolean;
      recordDelta: Extract<
        WorkspaceDocDelta,
        { kind: 'upsert' }
      >['recordDelta'];
      recordsSync?: Readonly<Record<string, Readonly<Record<string, string>>>>;
      summary: DocSummary;
    }>;

type StagedWorkerDeltaPacket = Readonly<{
  deltaSeq: number;
  entries: readonly StagedWorkerDeltaEntry[];
  extractionError?: unknown;
  grantGeneration: number;
}>;

const stageWorkerDelta = (
  workspace: Workspace<EditorRuntimeCarrier>,
  delta: WorkspaceDelta,
  bodyTextExtractor: BodyTextExtractor,
  storeBlocks: boolean
): StagedWorkerDeltaPacket => {
  const entries: StagedWorkerDeltaEntry[] = [];

  try {
    for (const entry of delta.entries) {
      if (entry.kind === 'clear') {
        entries.push({ kind: 'clear' });
        continue;
      }
      if (entry.kind === 'remove') {
        entries.push({ docId: entry.docId, kind: 'remove' });
        continue;
      }
      if (entry.kind === 'invalidate-content') {
        entries.push({ kind: 'invalidate-content', summary: entry.summary });
        continue;
      }

      const editor = workspace.doc(entry.docId).editor();

      if (editor !== null) {
        const value = (editor as unknown as Editor).read.value();

        entries.push({
          bodyChanged: entry.bodyChanged,
          bodyText: entry.bodyChanged
            ? bodyTextExtractor(value, entry.docId)
            : undefined,
          docId: entry.docId,
          ...(storeBlocks && entry.bodyChanged ? { document: value } : {}),
          kind: 'upsert',
          needsColdRead: false,
          recordDelta: entry.recordDelta,
          recordsSync:
            entry.recordDelta.kind === 'replace'
              ? extractPublicDocumentRecords(value)
              : undefined,
          summary: entry.summary,
        });
      } else {
        entries.push({
          bodyChanged: entry.bodyChanged,
          docId: entry.docId,
          kind: 'upsert',
          needsColdRead:
            entry.bodyChanged || entry.recordDelta.kind === 'replace',
          recordDelta: entry.recordDelta,
          summary: entry.summary,
        });
      }
    }

    return {
      deltaSeq: delta.deltaSeq,
      entries,
      grantGeneration: delta.grantGeneration,
    };
  } catch (error) {
    return {
      deltaSeq: delta.deltaSeq,
      entries: [],
      extractionError: error,
      grantGeneration: delta.grantGeneration,
    };
  }
};

/**
 * Hosts a `WorkspaceQueryStore` inside a Dedicated Web Worker (or any `MessagePortLike`)
 * so zero-`COOP`/`COEP` OPFS SQLite (`wa-sqlite` `AccessHandlePoolVFS`) stays off the main thread.
 */
export const createWorkspaceQueryWorkerHost = (
  options: WorkspaceQueryWorkerHostOptions
): Readonly<{ close: () => Promise<void> }> => {
  const { ownsStore = false, port, store } = options;
  let closed = false;
  let storeClosePromise: Promise<void> | null = null;
  const activeRebuilds = new Map<string, WorkspaceQueryIngestDoc[]>();
  const deferredRebuildKeys = new Set<string>();
  const DEFAULT_REBUILD_KEY = '__default__';
  let watchPublishDeferred = false;
  const deferredEvents: WorkspaceQueryChangeEvent[] = [];

  interface HostWatchEntry {
    inFlight: boolean;
    pending: RpcWireWatchSnapshot | null;
    seq: number;
    unsub: () => void;
    view: WorkspaceLiveQuery<unknown>;
  }
  const activeWatches = new Map<number, HostWatchEntry>();

  const toWireSnapshot = (
    snap: WorkspaceLiveQuerySnapshot<unknown>
  ): RpcWireWatchSnapshot => {
    if (snap.status === 'error') {
      const { errorCode, errorMessage } = toWireError(snap.error);

      return {
        data: undefined,
        errorCode,
        errorMessage,
        indexGeneration: snap.indexGeneration,
        status: 'error',
        totalCount: 0,
      };
    }

    return {
      data: snap.status === 'ready' ? snap.data : undefined,
      indexGeneration: snap.indexGeneration,
      status: snap.status,
      totalCount: snap.totalCount,
    };
  };

  const safePost = (message: unknown): void => {
    try {
      port.postMessage(message);
    } catch {
      // Ignore post failures on already-closed ports.
    }
  };

  const closeAllHostWatches = (): void => {
    for (const [viewId, entry] of activeWatches) {
      activeWatches.delete(viewId);
      entry.unsub();
      const { indexGeneration } = entry.view.snapshot();

      entry.view.close();
      entry.seq += 1;
      const closedMsg: RpcWatchSnapshotMessage = {
        channel: RPC_CHANNEL,
        kind: 'watch-snapshot',
        seq: entry.seq,
        snapshot: {
          data: undefined,
          indexGeneration,
          status: 'closed',
          totalCount: 0,
        },
        viewId,
      };

      safePost(closedMsg);
    }
  };

  const closeOwnedStoreOnce = async (): Promise<void> => {
    closeAllHostWatches();
    if (!ownsStore) return;
    if (storeClosePromise === null) {
      storeClosePromise = store.close();
    }
    await storeClosePromise;
  };

  const flushHostWatch = (viewId: number, entry: HostWatchEntry): void => {
    if (
      closed ||
      watchPublishDeferred ||
      entry.inFlight ||
      entry.pending === null
    ) {
      return;
    }
    const snapshot = entry.pending;

    entry.pending = null;
    entry.inFlight = true;
    entry.seq += 1;
    const msg: RpcWatchSnapshotMessage = {
      channel: RPC_CHANNEL,
      kind: 'watch-snapshot',
      seq: entry.seq,
      snapshot,
      viewId,
    };

    safePost(msg);
  };

  const releaseDeferredPublishes = (): void => {
    if (!watchPublishDeferred) return;
    watchPublishDeferred = false;
    for (const [viewId, entry] of activeWatches) {
      flushHostWatch(viewId, entry);
    }
    if (deferredEvents.length > 0 && !closed) {
      const pendingEvents = deferredEvents.splice(0);

      for (const event of pendingEvents) {
        const msg: RpcEventMessage = {
          channel: RPC_CHANNEL,
          event,
          kind: 'event',
        };

        safePost(msg);
      }
    }
  };

  const stopStoreSub = store.subscribe((event) => {
    if (closed) return;
    if (watchPublishDeferred) {
      deferredEvents.push(event);

      return;
    }
    const msg: RpcEventMessage = {
      channel: RPC_CHANNEL,
      event,
      kind: 'event',
    };

    safePost(msg);
  });

  const handleMessageError = (): void => {
    // Drop undeserializable messages cleanly without crashing the worker host.
  };

  const handleMessage = (event: Readonly<{ data?: unknown }>): void => {
    if (closed) return;
    const msg = event.data;

    if (!isRpcMessage(msg)) return;

    if (msg.kind === 'watch-open') {
      const existing = activeWatches.get(msg.viewId);

      if (existing !== undefined) {
        activeWatches.delete(msg.viewId);
        existing.unsub();
        existing.view.close();
      }
      try {
        const view = store.watch(msg.spec);
        const entry: HostWatchEntry = {
          inFlight: false,
          pending: null,
          seq: 0,
          unsub: () => {},
          view,
        };

        activeWatches.set(msg.viewId, entry);
        entry.unsub = view.subscribe(() => {
          if (closed || !activeWatches.has(msg.viewId)) return;
          entry.pending = toWireSnapshot(view.snapshot());
          flushHostWatch(msg.viewId, entry);
        });
        const initialSnap = view.snapshot();

        if (initialSnap.status !== 'loading') {
          entry.pending = toWireSnapshot(initialSnap);
          flushHostWatch(msg.viewId, entry);
        }
      } catch (error) {
        const { errorCode, errorMessage } = toWireError(error);
        const errMsg: RpcWatchSnapshotMessage = {
          channel: RPC_CHANNEL,
          kind: 'watch-snapshot',
          seq: 1,
          snapshot: {
            data: undefined,
            errorCode,
            errorMessage,
            indexGeneration: 0,
            status: 'error',
            totalCount: 0,
          },
          viewId: msg.viewId,
        };

        safePost(errMsg);
      }

      return;
    }

    if (msg.kind === 'watch-close') {
      const entry = activeWatches.get(msg.viewId);

      if (entry !== undefined) {
        activeWatches.delete(msg.viewId);
        entry.unsub();
        entry.view.close();
      }

      return;
    }

    if (msg.kind === 'watch-ack') {
      const entry = activeWatches.get(msg.viewId);

      if (entry !== undefined && msg.seq >= entry.seq) {
        entry.inFlight = false;
        flushHostWatch(msg.viewId, entry);
      }

      return;
    }

    if (msg.kind !== 'request') return;

    const replyOk = (result: unknown) => {
      if (closed) return;
      const res: RpcResponseMessage = {
        channel: RPC_CHANNEL,
        id: msg.id,
        kind: 'response',
        ok: true,
        result,
      };

      safePost(res);
    };

    const replyErr = (error: unknown) => {
      if (closed) return;
      const { errorCode, errorMessage } = toWireError(error);
      const res: RpcResponseMessage = {
        channel: RPC_CHANNEL,
        errorCode,
        errorMessage,
        id: msg.id,
        kind: 'response',
        ok: false,
      };

      safePost(res);
    };

    const run = async (): Promise<unknown> => {
      switch (msg.method) {
        case 'queryDocs': {
          return store.queryDocs(msg.payload as DocQuerySpec | undefined);
        }
        case 'queryHierarchy': {
          return store.queryHierarchy(msg.payload as DocHierarchySpec);
        }
        case 'searchDocs': {
          return store.searchDocs(msg.payload as DocSearchSpec);
        }
        case 'hybridSearchDocs': {
          return store.hybridSearchDocs(msg.payload as HybridDocSearchSpec);
        }
        case 'queryRecords': {
          return store.queryRecords(msg.payload as RecordQuerySpec | undefined);
        }
        case 'aggregateRecords': {
          return store.aggregateRecords(msg.payload as RecordAggregateSpec);
        }
        case 'ingest': {
          await store.ingest(msg.payload as WorkspaceQueryIngestBatch);

          return null;
        }
        case 'flush': {
          await store.flush();

          return null;
        }
        case 'getDocumentSkeleton': {
          const req = msg.payload as Readonly<{
            docId: DocId;
            options?: Readonly<{
              expectedRevision?: string;
              layoutKey?: string;
              limit?: number;
              start?: number;
            }>;
          }>;

          return store.getDocumentSkeleton(req.docId, req.options);
        }
        case 'hydrateBlocks': {
          const req = msg.payload as Readonly<{
            docId: DocId;
            query: DocumentBlockQuery;
          }>;

          return store.hydrateBlocks(req.docId, req.query);
        }
        case 'updateBlockHeightHints': {
          const req = msg.payload as Readonly<{
            docId: DocId;
            hints: Readonly<Record<string, number>>;
            layoutKey: string;
          }>;

          return store.updateBlockHeightHints(
            req.docId,
            req.layoutKey,
            req.hints
          );
        }
        case 'status': {
          return store.status();
        }
        case 'verifyIntegrity': {
          return store.verifyIntegrity();
        }
        case 'rebuild-begin': {
          const opts = msg.payload as
            | Readonly<{ deferWatchPublish?: boolean; rebuildId?: string }>
            | undefined;
          const rebuildKey = opts?.rebuildId ?? DEFAULT_REBUILD_KEY;

          activeRebuilds.set(rebuildKey, []);
          if (opts?.deferWatchPublish === true) {
            deferredRebuildKeys.add(rebuildKey);
            watchPublishDeferred = true;
          }

          return null;
        }
        case 'rebuild-chunk': {
          const payload = msg.payload as
            | readonly WorkspaceQueryIngestDoc[]
            | Readonly<{
                docs: readonly WorkspaceQueryIngestDoc[];
                rebuildId?: string;
              }>;
          const rebuildKey =
            !Array.isArray(payload) &&
            typeof payload === 'object' &&
            payload !== null &&
            'rebuildId' in payload &&
            typeof payload.rebuildId === 'string'
              ? payload.rebuildId
              : DEFAULT_REBUILD_KEY;
          const docs = Array.isArray(payload)
            ? payload
            : (
                payload as Readonly<{
                  docs: readonly WorkspaceQueryIngestDoc[];
                }>
              ).docs;
          const chunks = activeRebuilds.get(rebuildKey);

          if (chunks === undefined) {
            throw new WorkspaceQueryError(
              'worker-error',
              'Received rebuild-chunk without active rebuild-begin.'
            );
          }

          for (const doc of docs) {
            chunks.push(doc);
          }

          return null;
        }
        case 'rebuild-abort': {
          const opts = msg.payload as
            | Readonly<{ rebuildId?: string }>
            | undefined;
          const rebuildKey = opts?.rebuildId ?? DEFAULT_REBUILD_KEY;

          activeRebuilds.delete(rebuildKey);
          deferredRebuildKeys.delete(rebuildKey);
          if (deferredRebuildKeys.size === 0) {
            releaseDeferredPublishes();
          }

          return null;
        }
        case 'rebuild-commit': {
          const opts = msg.payload as
            | Readonly<{ rebuildId?: string }>
            | undefined;
          const rebuildKey = opts?.rebuildId ?? DEFAULT_REBUILD_KEY;
          const docs = activeRebuilds.get(rebuildKey);

          if (docs === undefined) {
            throw new WorkspaceQueryError(
              'worker-error',
              'Received rebuild-commit without active rebuild-begin.'
            );
          }

          activeRebuilds.delete(rebuildKey);
          try {
            await store.rebuild(docs);
          } catch (error) {
            deferredRebuildKeys.delete(rebuildKey);
            if (deferredRebuildKeys.size === 0) {
              releaseDeferredPublishes();
            }
            throw error;
          }

          return null;
        }
        case 'rebuild-finalize': {
          const opts = msg.payload as
            | Readonly<{ rebuildId?: string }>
            | undefined;
          const rebuildKey = opts?.rebuildId ?? DEFAULT_REBUILD_KEY;

          deferredRebuildKeys.delete(rebuildKey);
          if (deferredRebuildKeys.size === 0) {
            releaseDeferredPublishes();
          }

          return null;
        }
        case 'close': {
          await closeOwnedStoreOnce();

          return null;
        }
        default: {
          throw new WorkspaceQueryError(
            'worker-error',
            `Unknown Worker RPC method "${String(msg.method)}".`
          );
        }
      }
    };

    run().then(replyOk, replyErr);
  };

  port.addEventListener('message', handleMessage);
  port.addEventListener('messageerror', handleMessageError);
  port.start?.();

  return Object.freeze({
    close: async () => {
      if (!closed) {
        closed = true;
        activeRebuilds.clear();
        stopStoreSub();
        port.removeEventListener('message', handleMessage);
        port.removeEventListener('messageerror', handleMessageError);
      }
      await closeOwnedStoreOnce();
    },
  });
};

/**
 * Main-thread `WorkspaceQueryStore` client proxy talking to a Worker-hosted store over
 * a zero-`COOP`/`COEP` `MessagePortLike` (handling main-thread `attach()` extraction,
 * chunked `rebuild()`, `AbortSignal` cancellation, and strict read-after-write ordering).
 */
export const createWorkspaceQueryWorkerClient = (
  options: WorkspaceQueryWorkerClientOptions
): WorkspaceQueryStore => {
  const {
    port,
    rebuildChunkSize = DEFAULT_REBUILD_CHUNK_SIZE,
    rebuildTimeoutMs = DEFAULT_REBUILD_TIMEOUT_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    storeBlocks = false,
  } = options;
  let clientClearEpoch = 0;
  const clientDocRevocationEpoch = new Map<DocId, number>();

  const bumpDocRevocation = (docId: DocId): void => {
    clientDocRevocationEpoch.set(
      docId,
      (clientDocRevocationEpoch.get(docId) ?? 0) + 1
    );
  };

  const docRevocationFence = (
    docId: DocId
  ): Readonly<{ clear: number; doc: number }> => ({
    clear: clientClearEpoch,
    doc: clientDocRevocationEpoch.get(docId) ?? 0,
  });

  const isDocFenceChanged = (
    docId: DocId,
    before: Readonly<{ clear: number; doc: number }>
  ): boolean => {
    const after = docRevocationFence(docId);

    return after.clear !== before.clear || after.doc !== before.doc;
  };

  const bumpPacketRevocations = (packet: StagedWorkerDeltaPacket): void => {
    for (const entry of packet.entries) {
      if (entry.kind === 'clear') {
        clientClearEpoch += 1;
      } else if (entry.kind === 'remove') {
        bumpDocRevocation(entry.docId);
      } else if (entry.kind === 'invalidate-content') {
        bumpDocRevocation(entry.summary.id);
      }
    }
  };

  if (!Number.isInteger(rebuildChunkSize) || rebuildChunkSize < 1) {
    throw new WorkspaceQueryError(
      'invalid-config',
      `rebuildChunkSize must be an integer >= 1, got ${String(rebuildChunkSize)}.`
    );
  }
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs < 0) {
    throw new WorkspaceQueryError(
      'invalid-config',
      `requestTimeoutMs must be a finite number >= 0, got ${String(requestTimeoutMs)}.`
    );
  }
  if (!Number.isFinite(rebuildTimeoutMs) || rebuildTimeoutMs < 0) {
    throw new WorkspaceQueryError(
      'invalid-config',
      `rebuildTimeoutMs must be a finite number >= 0, got ${String(rebuildTimeoutMs)}.`
    );
  }

  const bodyTextExtractor: BodyTextExtractor =
    options.bodyTextExtractor ?? ((doc) => extractDocumentBodyText(doc));

  let closed = false;
  let closing = false;
  let closePromise: Promise<void> | null = null;
  let fatalPortError: WorkspaceQueryError | null = null;
  let nextReqId = 0;
  let nextViewId = 0;

  type PendingRequest = {
    reject: (error: Error) => void;
    resolve: (value: unknown) => void;
    timer: ReturnType<typeof setTimeout> | null;
  };
  const pending = new Map<number, PendingRequest>();
  const listeners = new Set<(event: WorkspaceQueryChangeEvent) => void>();

  interface ClientWatchWaiter {
    reject: (error: Error) => void;
    resolve: (snapshot: WorkspaceLiveQuerySnapshot<unknown>) => void;
  }
  interface ClientWatchEntry {
    canonicalKey: string;
    closed: boolean;
    deferredWireSnapshot?: RpcWireWatchSnapshot;
    handleCount: number;
    lastSeq: number;
    listeners: Set<() => void>;
    openedOnHost: boolean;
    readyWaiters: Set<ClientWatchWaiter>;
    snapshot: WorkspaceLiveQuerySnapshot<unknown>;
    spec: LiveQuerySpec;
    viewId: number;
  }
  const watchesById = new Map<number, ClientWatchEntry>();
  const watchesByKey = new Map<string, ClientWatchEntry>();
  let clientDeferWatchSnapshots = false;

  const notifyClientWatch = (entry: ClientWatchEntry): void => {
    for (const listener of [...entry.listeners]) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const settleClientWatchWaiters = (
    entry: ClientWatchEntry,
    mode: 'reject' | 'resolve',
    value: unknown
  ): void => {
    if (entry.readyWaiters.size === 0) return;
    const waiters = [...entry.readyWaiters];

    entry.readyWaiters.clear();
    for (const waiter of waiters) {
      if (mode === 'resolve') {
        waiter.resolve(value as WorkspaceLiveQuerySnapshot<unknown>);
      } else {
        waiter.reject(
          value instanceof Error ? value : new Error(String(value))
        );
      }
    }
  };

  const failAllClientWatches = (
    status: 'closed' | 'error',
    error: WorkspaceQueryError
  ): void => {
    for (const entry of [...watchesById.values()]) {
      entry.closed = true;
      watchesById.delete(entry.viewId);
      watchesByKey.delete(entry.canonicalKey);
      entry.snapshot = Object.freeze({
        data: undefined,
        error: status === 'error' ? error : null,
        indexGeneration: entry.snapshot.indexGeneration,
        status,
        totalCount: 0,
      });
      settleClientWatchWaiters(entry, 'reject', error);
      notifyClientWatch(entry);
      entry.listeners.clear();
    }
  };

  // Main-thread serialized posting queue so `flush()` and reads wait for local `attach()` extractions.
  let localPostTail: Promise<void> = Promise.resolve();
  let pendingLocalPosts = 0;

  const enqueueLocalPost = <T>(fn: () => Promise<T>): Promise<T> => {
    pendingLocalPosts += 1;
    const run = localPostTail.then(
      () => fn(),
      () => fn()
    );

    localPostTail = run.then(
      () => {
        pendingLocalPosts -= 1;
      },
      () => {
        pendingLocalPosts -= 1;
      }
    );

    return run;
  };

  const awaitLocalPostBarrier = async (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) {
      throw new WorkspaceQueryError('aborted', 'Workspace query aborted.');
    }
    for (;;) {
      const tail = localPostTail;

      if (pendingLocalPosts <= 0) break;
      await awaitWithAbort(tail, signal);
      if (signal?.aborted) {
        throw new WorkspaceQueryError('aborted', 'Workspace query aborted.');
      }
    }
  };

  const rejectAllPending = (error: WorkspaceQueryError): void => {
    for (const [id, req] of pending) {
      if (req.timer !== null) clearTimeout(req.timer);
      pending.delete(id);
      req.reject(error);
    }
  };

  const applyWireWatchSnapshot = (
    entry: ClientWatchEntry,
    wire: RpcWireWatchSnapshot
  ): void => {
    if (entry.closed) return;
    const err =
      wire.status === 'error'
        ? new WorkspaceQueryError(
            wire.errorCode ?? 'worker-error',
            wire.errorMessage ?? 'Worker live query failed.'
          )
        : null;
    const nextSnap: WorkspaceLiveQuerySnapshot<unknown> = Object.freeze({
      data: wire.status === 'ready' ? wire.data : undefined,
      error: err,
      indexGeneration: wire.indexGeneration,
      status: wire.status,
      totalCount: wire.totalCount,
    });

    entry.snapshot = nextSnap;
    if (wire.status === 'ready') {
      settleClientWatchWaiters(entry, 'resolve', nextSnap);
    } else if (wire.status === 'error') {
      settleClientWatchWaiters(entry, 'reject', err);
    } else if (wire.status === 'closed') {
      entry.closed = true;
      watchesById.delete(entry.viewId);
      watchesByKey.delete(entry.canonicalKey);
      settleClientWatchWaiters(
        entry,
        'reject',
        new WorkspaceQueryError('closed', 'Worker live query closed.')
      );
      notifyClientWatch(entry);
      entry.listeners.clear();

      return;
    }
    notifyClientWatch(entry);
  };

  const flushDeferredClientWatchSnapshots = (): void => {
    for (const entry of [...watchesById.values()]) {
      const deferred = entry.deferredWireSnapshot;

      if (deferred === undefined) continue;
      entry.deferredWireSnapshot = undefined;
      if (!clientNeedsRebuild || deferred.status === 'closed') {
        applyWireWatchSnapshot(entry, deferred);
      }
    }
  };

  const handleMessage = (event: Readonly<{ data?: unknown }>): void => {
    if (closed) return;
    const msg = event.data;

    if (!isRpcMessage(msg)) return;
    if (msg.kind === 'watch-snapshot') {
      const entry = watchesById.get(msg.viewId);

      if (entry === undefined || entry.closed) return;
      if (msg.seq <= entry.lastSeq) return;
      entry.lastSeq = msg.seq;

      try {
        const ack: RpcWatchAckMessage = {
          channel: RPC_CHANNEL,
          kind: 'watch-ack',
          seq: msg.seq,
          viewId: msg.viewId,
        };

        port.postMessage(ack);
      } catch {
        // Ignore post errors if port closed.
      }

      const wire = msg.snapshot;

      // Hold the client rebuild fence: ack for host flow control, but drop non-closed snapshots.
      if (clientNeedsRebuild && wire.status !== 'closed') {
        return;
      }
      if (clientDeferWatchSnapshots && wire.status !== 'closed') {
        entry.deferredWireSnapshot = wire;

        return;
      }
      applyWireWatchSnapshot(entry, wire);

      return;
    }
    if (msg.kind === 'event') {
      for (const listener of [...listeners]) {
        try {
          listener(msg.event);
        } catch {
          // Isolate client subscriber errors.
        }
      }

      return;
    }
    if (msg.kind === 'response') {
      const req = pending.get(msg.id);

      if (!req) return;
      pending.delete(msg.id);
      if (req.timer !== null) clearTimeout(req.timer);
      if (msg.ok) {
        req.resolve(msg.result);
      } else {
        req.reject(new WorkspaceQueryError(msg.errorCode, msg.errorMessage));
      }
    }
  };

  const handlePortError = (
    event: Readonly<{ error?: unknown; message?: string }>
  ): void => {
    const err = new WorkspaceQueryError(
      'worker-error',
      event.message ?? 'Worker query port encountered an error.',
      { cause: event.error }
    );

    fatalPortError = err;
    rejectAllPending(err);
    failAllClientWatches('error', err);
  };

  const handleMessageError = (
    event: Readonly<{ error?: unknown; message?: string }>
  ): void => {
    const err = new WorkspaceQueryError(
      'worker-error',
      event.message ?? 'Worker query port failed to deserialize message.',
      { cause: event.error }
    );

    rejectAllPending(err);
    for (const entry of [...watchesById.values()]) {
      if (entry.openedOnHost && !closed) {
        try {
          const closeMsg: RpcWatchCloseMessage = {
            channel: RPC_CHANNEL,
            kind: 'watch-close',
            viewId: entry.viewId,
          };

          port.postMessage(closeMsg);
        } catch {
          // Ignore post failure on closed port.
        }
      }
    }
    failAllClientWatches('error', err);
  };

  port.addEventListener('message', handleMessage);
  port.addEventListener('error', handlePortError);
  port.addEventListener('messageerror', handleMessageError);
  port.start?.();

  const assertOpen = (): void => {
    if (closed || closing) {
      throw new WorkspaceQueryError(
        'closed',
        'WorkspaceQueryStore worker client has been closed.'
      );
    }
    if (fatalPortError !== null) {
      throw fatalPortError;
    }
  };

  const callRpc = <TResult>(
    method: RpcRequestMessage['method'],
    payload?: unknown,
    signal?: AbortSignal,
    timeoutOverrideMs?: number
  ): Promise<TResult> => {
    if (closed) {
      return Promise.reject(
        new WorkspaceQueryError(
          'closed',
          'WorkspaceQueryStore worker client has been closed.'
        )
      );
    }
    if (fatalPortError !== null) {
      return Promise.reject(fatalPortError);
    }
    if (signal?.aborted) {
      return Promise.reject(
        new WorkspaceQueryError('aborted', 'Workspace query aborted.')
      );
    }

    const effectiveTimeoutMs = timeoutOverrideMs ?? requestTimeoutMs;

    nextReqId += 1;
    const id = nextReqId;

    return new Promise<TResult>((resolve, reject) => {
      let onAbort: (() => void) | null = null;
      const cleanup = () => {
        if (onAbort && signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const timer =
        effectiveTimeoutMs > 0
          ? setTimeout(() => {
              pending.delete(id);
              cleanup();
              reject(
                new WorkspaceQueryError(
                  'worker-error',
                  `Worker RPC "${method}" timed out after ${effectiveTimeoutMs}ms.`
                )
              );
            }, effectiveTimeoutMs)
          : null;

      pending.set(id, {
        reject: (err) => {
          cleanup();
          reject(err);
        },
        resolve: (val) => {
          cleanup();
          resolve(val as TResult);
        },
        timer,
      });

      if (signal) {
        onAbort = () => {
          const req = pending.get(id);

          if (!req) return;
          pending.delete(id);
          if (req.timer !== null) clearTimeout(req.timer);
          cleanup();
          reject(
            new WorkspaceQueryError('aborted', 'Workspace query aborted.')
          );
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const msg: RpcRequestMessage = {
        channel: RPC_CHANNEL,
        id,
        kind: 'request',
        method,
        ...(payload !== undefined ? { payload } : {}),
      };

      try {
        port.postMessage(msg);
      } catch (error) {
        pending.delete(id);
        if (timer !== null) clearTimeout(timer);
        cleanup();
        reject(
          new WorkspaceQueryError(
            'worker-error',
            error instanceof Error
              ? error.message
              : 'Failed to post RPC message to Worker.',
            { cause: error }
          )
        );
      }
    });
  };

  const sendStagedPacket = async (
    workspace: Workspace<EditorRuntimeCarrier>,
    packet: StagedWorkerDeltaPacket
  ): Promise<void> => {
    if (closed) return;
    if (packet.extractionError !== undefined) {
      throw packet.extractionError instanceof Error
        ? packet.extractionError
        : new WorkspaceQueryError(
            'worker-error',
            'Workspace bodyTextExtractor threw a non-Error value.',
            { cause: packet.extractionError }
          );
    }
    if (packet.entries.length === 0) return;

    let clear = false;
    let upserts: WorkspaceQueryIngestDoc[] = [];
    let removes: DocId[] = [];
    let invalidateContent: DocSummary[] = [];
    const touchedInSubBatch = new Set<DocId>();

    const flushSubBatch = async (): Promise<void> => {
      if (
        !clear &&
        upserts.length === 0 &&
        removes.length === 0 &&
        invalidateContent.length === 0
      ) {
        return;
      }
      if (clear) {
        clientClearEpoch += 1;
      }
      for (const docId of removes) {
        bumpDocRevocation(docId);
      }
      for (const summary of invalidateContent) {
        bumpDocRevocation(summary.id);
      }
      await callRpc('ingest', {
        clear,
        grantGeneration: packet.grantGeneration,
        invalidateContent,
        removes,
        upserts,
      });
      clear = false;
      upserts = [];
      removes = [];
      invalidateContent = [];
      touchedInSubBatch.clear();
    };

    for (const item of packet.entries) {
      if (item.kind === 'clear') {
        clear = true;
        upserts = [];
        removes = [];
        invalidateContent = [];
        touchedInSubBatch.clear();
        continue;
      }
      const itemDocId =
        item.kind === 'invalidate-content' ? item.summary.id : item.docId;

      if (touchedInSubBatch.has(itemDocId)) {
        await flushSubBatch();
      }
      touchedInSubBatch.add(itemDocId);

      if (item.kind === 'remove') {
        removes.push(item.docId);
        continue;
      }
      if (item.kind === 'invalidate-content') {
        invalidateContent.push(item.summary);
        continue;
      }

      let { bodyText } = item;
      let docSnapshot = item.document;
      let recordsReplace = item.recordsSync;

      if (item.needsColdRead) {
        let coldDoc: EditorDocumentValue | null = null;

        try {
          coldDoc = await workspace.readDocument(item.docId);
        } catch (error) {
          if (!isBenignColdReadError(error)) {
            throw error;
          }
          coldDoc = null;
        }
        if (coldDoc !== null) {
          bodyText = bodyTextExtractor(coldDoc, item.docId);
          if (storeBlocks && item.bodyChanged) {
            docSnapshot = coldDoc;
          }
          if (item.recordDelta.kind === 'replace') {
            recordsReplace = extractPublicDocumentRecords(coldDoc);
          }
        } else {
          if (item.bodyChanged) {
            bodyText = '';
          }
          if (item.recordDelta.kind === 'replace') {
            recordsReplace = {};
          }
        }
      }

      const recordSync =
        item.recordDelta.kind === 'ops'
          ? { kind: 'ops' as const, ops: item.recordDelta.ops }
          : item.recordDelta.kind === 'replace' && recordsReplace !== undefined
            ? { kind: 'replace' as const, records: recordsReplace }
            : { kind: 'unchanged' as const };

      upserts.push({
        ...(bodyText !== undefined ? { bodyText } : {}),
        ...(storeBlocks && docSnapshot !== undefined
          ? { document: docSnapshot }
          : {}),
        grantGeneration: packet.grantGeneration,
        recordSync,
        summary: item.summary,
      });
    }

    await flushSubBatch();
  };

  let activeAttachment: {
    detach: () => void;
    onError?: (error: unknown) => void;
    workspace: Workspace<EditorRuntimeCarrier>;
  } | null = null;
  let activeRebuildWorkspace: Workspace<EditorRuntimeCarrier> | null = null;
  let lastRebuiltDeltaSeq = -1;
  let clientNeedsRebuild = false;

  const markClientNeedsRebuild = (error?: unknown): void => {
    clientNeedsRebuild = true;
    const err =
      error instanceof WorkspaceQueryError
        ? error
        : new WorkspaceQueryError(
            'rebuilding',
            'WorkspaceQueryStore worker client requires rebuild() after an ingestion or reconciliation error.',
            error !== undefined ? { cause: error } : undefined
          );

    for (const entry of watchesById.values()) {
      if (entry.closed) continue;
      entry.deferredWireSnapshot = undefined;
      entry.snapshot = Object.freeze({
        data: undefined,
        error: err,
        indexGeneration: entry.snapshot.indexGeneration,
        status: 'error',
        totalCount: 0,
      });
      settleClientWatchWaiters(entry, 'reject', err);
      notifyClientWatch(entry);
    }
  };

  const reopenFencedClientWatches = (): void => {
    if (closed || closing || fatalPortError !== null) return;
    for (const entry of [...watchesById.values()]) {
      if (entry.closed) continue;
      if (entry.snapshot.status !== 'error') continue;

      const prevViewId = entry.viewId;

      if (entry.openedOnHost) {
        try {
          const closeMsg: RpcWatchCloseMessage = {
            channel: RPC_CHANNEL,
            kind: 'watch-close',
            viewId: prevViewId,
          };

          port.postMessage(closeMsg);
        } catch {
          // Ignore close failure on dead port.
        }
      }

      watchesById.delete(prevViewId);
      nextViewId += 1;
      const newViewId = nextViewId;

      entry.viewId = newViewId;
      entry.openedOnHost = true;
      entry.lastSeq = 0;
      entry.deferredWireSnapshot = undefined;
      watchesById.set(newViewId, entry);

      entry.snapshot = Object.freeze({
        data: undefined,
        error: null,
        indexGeneration: entry.snapshot.indexGeneration,
        status: 'loading',
        totalCount: 0,
      });
      notifyClientWatch(entry);

      const openMsg: RpcWatchOpenMessage = {
        channel: RPC_CHANNEL,
        kind: 'watch-open',
        spec: entry.spec,
        viewId: newViewId,
      };

      try {
        port.postMessage(openMsg);
      } catch (error) {
        const err = new WorkspaceQueryError(
          'worker-error',
          error instanceof Error
            ? error.message
            : 'Failed to reopen Worker live query after rebuild.',
          { cause: error }
        );

        entry.snapshot = Object.freeze({
          data: undefined,
          error: err,
          indexGeneration: entry.snapshot.indexGeneration,
          status: 'error',
          totalCount: 0,
        });
        settleClientWatchWaiters(entry, 'reject', err);
        notifyClientWatch(entry);
      }
    }
  };

  const assertClientReadyForQuery = (): void => {
    if (clientNeedsRebuild) {
      throw new WorkspaceQueryError(
        'rebuilding',
        'WorkspaceQueryStore requires rebuild() after an ingestion or reconciliation error.'
      );
    }
  };

  const forwardStagedPacket = (
    workspace: Workspace<EditorRuntimeCarrier>,
    packet: StagedWorkerDeltaPacket,
    onError?: (error: unknown) => void
  ): void => {
    if (closed || closing) return;
    if (packet.extractionError === undefined && packet.entries.length === 0) {
      return;
    }
    // Advance per-doc revocation fences synchronously before queuing async ingest work so
    // any in-flight getDocumentSkeleton/hydrateBlocks RPC for that doc cannot return revoked
    // data while leaving unrelated documents unaffected.
    bumpPacketRevocations(packet);

    enqueueLocalPost(async () => {
      if (closed || clientNeedsRebuild) return;
      if (packet.deltaSeq <= lastRebuiltDeltaSeq) return;
      await sendStagedPacket(workspace, packet);
    }).catch((error: unknown) => {
      markClientNeedsRebuild(error);
      onError?.(error);
    });
  };

  return Object.freeze({
    aggregateRecords: async (spec: RecordAggregateSpec) => {
      assertOpen();
      await awaitLocalPostBarrier(spec.signal);
      assertOpen();
      assertClientReadyForQuery();

      return callRpc<RecordAggregateResult>(
        'aggregateRecords',
        stripSignal(spec),
        spec.signal
      );
    },

    attach: <TEditor extends EditorRuntimeCarrier = Editor>(
      workspace: Workspace<TEditor>,
      attachOptions: WorkspaceQueryAttachOptions = {}
    ) => {
      assertOpen();
      if (activeAttachment !== null) {
        throw new WorkspaceQueryError(
          'already-attached',
          'WorkspaceQueryStore worker client is already attached to a Workspace.'
        );
      }

      const { onError, reconcile = true } = attachOptions;
      const untypedWorkspace =
        workspace as unknown as Workspace<EditorRuntimeCarrier>;

      const stop = untypedWorkspace.subscribeDeltas((delta) => {
        if (activeRebuildWorkspace === untypedWorkspace) {
          return;
        }
        const packet = stageWorkerDelta(
          untypedWorkspace,
          delta,
          bodyTextExtractor,
          storeBlocks
        );

        forwardStagedPacket(untypedWorkspace, packet, onError);
      });

      const detach = () => {
        if (activeAttachment?.workspace !== untypedWorkspace) return;
        activeAttachment = null;
        stop();
      };

      activeAttachment = {
        detach,
        onError,
        workspace: untypedWorkspace,
      };
      lastRebuiltDeltaSeq = -1;

      if (reconcile) {
        const initialSummaries = untypedWorkspace.list();
        const initialHydrated = new Map<
          DocId,
          Readonly<{
            bodyText: string;
            document?: EditorDocumentValue;
            records: Readonly<Record<string, Readonly<Record<string, string>>>>;
          }>
        >();
        let reconcileExtractionError: unknown;

        try {
          for (const summary of initialSummaries) {
            const editor = untypedWorkspace.doc(summary.id).editor();

            if (editor !== null) {
              const value = (editor as unknown as Editor).read.value();

              initialHydrated.set(summary.id, {
                bodyText: bodyTextExtractor(value, summary.id),
                ...(storeBlocks ? { document: value } : {}),
                records: extractPublicDocumentRecords(value),
              });
            }
          }
        } catch (error) {
          reconcileExtractionError = error;
        }

        enqueueLocalPost(async () => {
          if (closed) return;
          if (reconcileExtractionError !== undefined) {
            throw reconcileExtractionError instanceof Error
              ? reconcileExtractionError
              : new WorkspaceQueryError(
                  'worker-error',
                  'Workspace bodyTextExtractor threw a non-Error value during reconcile.',
                  { cause: reconcileExtractionError }
                );
          }

          const currentStatus =
            await callRpc<WorkspaceQueryStoreStatus>('status');

          if (currentStatus.state !== 'ready') return;

          const existingById = new Map<DocId, string>();
          let cursor: string | undefined;

          for (;;) {
            const page = await callRpc<DocQueryPage>('queryDocs', {
              ...(cursor !== undefined ? { cursor } : {}),
              limit: 1000,
            });

            for (const item of page.items) {
              existingById.set(item.id, serializeSummaryJson(item));
            }
            if (page.nextCursor === null) break;
            cursor = page.nextCursor;
          }

          const currentIds = new Set<DocId>();
          const upserts: WorkspaceQueryIngestDoc[] = [];
          const invalidateContent: DocSummary[] = [];

          for (const summary of initialSummaries) {
            currentIds.add(summary.id);
            const hydrated = initialHydrated.get(summary.id);
            const existingJson = existingById.get(summary.id);

            if (hydrated !== undefined) {
              upserts.push({
                bodyText: hydrated.bodyText,
                ...(storeBlocks && hydrated.document !== undefined
                  ? { document: hydrated.document }
                  : {}),
                recordSync: { kind: 'replace', records: hydrated.records },
                summary,
              });
            } else {
              let coldDoc: EditorDocumentValue | null = null;

              try {
                coldDoc = await untypedWorkspace.readDocument(summary.id);
              } catch (error) {
                if (!isBenignColdReadError(error)) {
                  throw error;
                }
                coldDoc = null;
              }
              if (coldDoc !== null) {
                upserts.push({
                  bodyText: bodyTextExtractor(coldDoc, summary.id),
                  ...(storeBlocks ? { document: coldDoc } : {}),
                  recordSync: {
                    kind: 'replace',
                    records: extractPublicDocumentRecords(coldDoc),
                  },
                  summary,
                });
              } else if (existingJson !== undefined) {
                invalidateContent.push(summary);
              } else {
                upserts.push({ summary });
              }
            }
          }

          const removes: DocId[] = [];

          for (const docId of existingById.keys()) {
            if (!currentIds.has(docId)) {
              removes.push(docId);
            }
          }

          if (
            removes.length > 0 ||
            invalidateContent.length > 0 ||
            upserts.length > 0
          ) {
            for (const docId of removes) {
              bumpDocRevocation(docId);
            }
            for (const summary of invalidateContent) {
              bumpDocRevocation(summary.id);
            }
            await callRpc('ingest', { invalidateContent, removes, upserts });
          }
        }).catch((error: unknown) => {
          markClientNeedsRebuild(error);
          onError?.(error);
        });
      }

      return detach;
    },

    close: async () => {
      if (closePromise !== null) {
        return closePromise;
      }
      if (closed) return;
      closing = true;
      closePromise = (async () => {
        activeAttachment?.detach();
        activeAttachment = null;
        await awaitLocalPostBarrier();
        if (fatalPortError === null) {
          try {
            await callRpc('close');
          } catch {
            // Ignore worker close error if worker already exited.
          }
        }
        closed = true;
        const closeErr = new WorkspaceQueryError(
          'closed',
          'WorkspaceQueryStore worker client closed.'
        );

        rejectAllPending(closeErr);
        failAllClientWatches('closed', closeErr);
        listeners.clear();
        port.removeEventListener('message', handleMessage);
        port.removeEventListener('error', handlePortError);
        port.removeEventListener('messageerror', handleMessageError);
      })();

      return closePromise;
    },

    flush: async () => {
      assertOpen();
      await awaitLocalPostBarrier();
      assertOpen();
      await callRpc('flush', undefined, undefined, rebuildTimeoutMs);
    },

    getDocumentSkeleton: async (docId, skeletonOptions) => {
      assertOpen();
      await awaitLocalPostBarrier(skeletonOptions?.signal);
      assertOpen();
      assertClientReadyForQuery();
      const fenceBefore = docRevocationFence(docId);
      const result = await callRpc<DocumentSkeleton | null>(
        'getDocumentSkeleton',
        {
          docId,
          ...(skeletonOptions ? { options: stripSignal(skeletonOptions) } : {}),
        },
        skeletonOptions?.signal
      );

      // Fence late worker replies against mid-flight revocations / clears for this doc.
      if (isDocFenceChanged(docId, fenceBefore)) return null;

      return result;
    },

    hydrateBlocks: async (docId, query, hydrateOptions) => {
      assertOpen();
      await awaitLocalPostBarrier(hydrateOptions?.signal);
      assertOpen();
      assertClientReadyForQuery();
      const fenceBefore = docRevocationFence(docId);
      const result = await callRpc<DocumentBlockBatch | null>(
        'hydrateBlocks',
        { docId, query },
        hydrateOptions?.signal
      );

      if (isDocFenceChanged(docId, fenceBefore)) return null;

      return result;
    },

    ingest: async (batch: WorkspaceQueryIngestBatch) => {
      assertOpen();
      if (batch.clear === true) {
        clientClearEpoch += 1;
      }
      if (batch.removes !== undefined) {
        for (const docId of batch.removes) {
          bumpDocRevocation(docId);
        }
      }
      if (batch.invalidateContent !== undefined) {
        for (const summary of batch.invalidateContent) {
          bumpDocRevocation(summary.id);
        }
      }
      const hasNonPurgeWrites =
        (batch.upserts !== undefined && batch.upserts.length > 0) ||
        (batch.invalidateContent !== undefined &&
          batch.invalidateContent.length > 0);

      if (hasNonPurgeWrites) {
        assertClientReadyForQuery();
      }
      await enqueueLocalPost(() => callRpc<void>('ingest', batch));
    },

    queryDocs: async (spec: DocQuerySpec = {}) => {
      assertOpen();
      await awaitLocalPostBarrier(spec.signal);
      assertOpen();
      assertClientReadyForQuery();

      return callRpc<DocQueryPage>('queryDocs', stripSignal(spec), spec.signal);
    },

    queryHierarchy: async (spec: DocHierarchySpec) => {
      assertOpen();
      await awaitLocalPostBarrier(spec.signal);
      assertOpen();
      assertClientReadyForQuery();

      return callRpc<DocHierarchyResult>(
        'queryHierarchy',
        stripSignal(spec),
        spec.signal
      );
    },

    queryRecords: async (spec: RecordQuerySpec = {}) => {
      assertOpen();
      await awaitLocalPostBarrier(spec.signal);
      assertOpen();
      assertClientReadyForQuery();

      return callRpc<RecordQueryPage>(
        'queryRecords',
        stripSignal(spec),
        spec.signal
      );
    },

    rebuild: async <TEditor extends EditorRuntimeCarrier = Editor>(
      source: Workspace<TEditor> | readonly WorkspaceQueryIngestDoc[]
    ) => {
      assertOpen();
      await enqueueLocalPost(async () => {
        const isWs = !Array.isArray(source);
        const untypedWs = isWs
          ? (source as unknown as Workspace<EditorRuntimeCarrier>)
          : null;
        const bufferedPackets: StagedWorkerDeltaPacket[] = [];
        let stopRebuildDelta: (() => void) | null = null;
        const rebuildSnapshotSeq =
          untypedWs !== null ? untypedWs.deltaSeq() : -1;

        if (untypedWs !== null) {
          activeRebuildWorkspace = untypedWs;
          stopRebuildDelta = untypedWs.subscribeDeltas((delta) => {
            const staged = stageWorkerDelta(
              untypedWs,
              delta,
              bodyTextExtractor,
              storeBlocks
            );

            bumpPacketRevocations(staged);
            bufferedPackets.push(staged);
          });
        }

        let commitSent = false;
        let beginSent = false;

        nextReqId += 1;
        const rebuildId = `rb-${nextReqId}`;

        try {
          try {
            await callRpc('rebuild-begin', {
              deferWatchPublish: untypedWs !== null,
              rebuildId,
            });
            beginSent = true;
            if (untypedWs === null) {
              const docs = source as readonly WorkspaceQueryIngestDoc[];

              for (let i = 0; i < docs.length; i += rebuildChunkSize) {
                await callRpc('rebuild-chunk', {
                  docs: docs.slice(i, i + rebuildChunkSize),
                  rebuildId,
                });
              }
            } else {
              const summaries = untypedWs.list();
              const hydratedByDocId = new Map<
                DocId,
                Readonly<{
                  bodyText: string;
                  document?: EditorDocumentValue;
                  records: Readonly<
                    Record<string, Readonly<Record<string, string>>>
                  >;
                }>
              >();

              for (const summary of summaries) {
                const editor = untypedWs.doc(summary.id).editor();

                if (editor !== null) {
                  const value = (editor as unknown as Editor).read.value();

                  hydratedByDocId.set(summary.id, {
                    bodyText: bodyTextExtractor(value, summary.id),
                    ...(storeBlocks ? { document: value } : {}),
                    records: extractPublicDocumentRecords(value),
                  });
                }
              }

              let chunk: WorkspaceQueryIngestDoc[] = [];

              for (const summary of summaries) {
                const hydrated = hydratedByDocId.get(summary.id);

                if (hydrated !== undefined) {
                  chunk.push({
                    bodyText: hydrated.bodyText,
                    ...(hydrated.document !== undefined
                      ? { document: hydrated.document }
                      : {}),
                    recordSync: {
                      kind: 'replace',
                      records: hydrated.records,
                    },
                    summary,
                  });
                } else {
                  let coldDoc: EditorDocumentValue | null = null;

                  try {
                    coldDoc = await untypedWs.readDocument(summary.id);
                  } catch (error) {
                    if (!isBenignColdReadError(error)) {
                      throw error;
                    }
                    coldDoc = null;
                  }
                  chunk.push({
                    bodyText:
                      coldDoc !== null
                        ? bodyTextExtractor(coldDoc, summary.id)
                        : '',
                    ...(storeBlocks && coldDoc !== null
                      ? { document: coldDoc }
                      : {}),
                    recordSync: {
                      kind: 'replace',
                      records:
                        coldDoc !== null
                          ? extractPublicDocumentRecords(coldDoc)
                          : {},
                    },
                    summary,
                  });
                }
                if (chunk.length >= rebuildChunkSize) {
                  await callRpc('rebuild-chunk', { docs: chunk, rebuildId });
                  chunk = [];
                }
              }
              if (chunk.length > 0) {
                await callRpc('rebuild-chunk', { docs: chunk, rebuildId });
              }
            }
            commitSent = true;
            await callRpc(
              'rebuild-commit',
              { rebuildId },
              undefined,
              rebuildTimeoutMs
            );
          } catch (error) {
            if (beginSent && !commitSent) {
              try {
                await callRpc('rebuild-abort', { rebuildId });
              } catch {
                // Ignore abort failure if port died.
              }
            }
            markClientNeedsRebuild(error);
            throw error;
          }

          if (untypedWs !== null) {
            let maxSeq = rebuildSnapshotSeq;

            try {
              while (bufferedPackets.length > 0) {
                const batch = bufferedPackets.splice(0);

                for (const packet of batch) {
                  if (packet.deltaSeq > maxSeq) maxSeq = packet.deltaSeq;
                  await sendStagedPacket(untypedWs, packet);
                }
              }
              if (maxSeq > lastRebuiltDeltaSeq) {
                lastRebuiltDeltaSeq = maxSeq;
              }
              clientDeferWatchSnapshots = true;
              await callRpc('rebuild-finalize', { rebuildId });

              // Drain any deltas that arrived while rebuild-finalize was in flight,
              // keeping client snapshots deferred so pre-replay rows never flash.
              while (bufferedPackets.length > 0) {
                const lateBatch = bufferedPackets.splice(0);

                for (const packet of lateBatch) {
                  if (packet.deltaSeq > maxSeq) maxSeq = packet.deltaSeq;
                  await sendStagedPacket(untypedWs, packet);
                }
                if (maxSeq > lastRebuiltDeltaSeq) {
                  lastRebuiltDeltaSeq = maxSeq;
                }
                await callRpc('flush');
              }
            } catch (error) {
              clientDeferWatchSnapshots = false;
              markClientNeedsRebuild(error);
              try {
                await callRpc('rebuild-finalize', { rebuildId });
              } catch {
                // Ignore finalize failure if port died.
              }
              throw error;
            }
          }
          stopRebuildDelta?.();
          activeRebuildWorkspace = null;
          clientNeedsRebuild = false;
          clientDeferWatchSnapshots = false;
          flushDeferredClientWatchSnapshots();
          reopenFencedClientWatches();
        } finally {
          clientDeferWatchSnapshots = false;
          stopRebuildDelta?.();
          activeRebuildWorkspace = null;
        }
      });
    },

    hybridSearchDocs: async (spec: HybridDocSearchSpec) => {
      assertOpen();
      await awaitLocalPostBarrier(spec.signal);
      assertOpen();
      assertClientReadyForQuery();

      const stripped = stripSignal(spec);
      const payload =
        stripped.vector !== undefined
          ? {
              ...stripped,
              vector: Array.from(stripped.vector),
            }
          : stripped;

      return callRpc<HybridDocSearchPage>(
        'hybridSearchDocs',
        payload,
        spec.signal
      );
    },

    searchDocs: async (spec: DocSearchSpec) => {
      assertOpen();
      await awaitLocalPostBarrier(spec.signal);
      assertOpen();
      assertClientReadyForQuery();

      return callRpc<DocSearchPage>(
        'searchDocs',
        stripSignal(spec),
        spec.signal
      );
    },

    status: async () => {
      assertOpen();
      await awaitLocalPostBarrier();
      assertOpen();

      const hostStatus = await callRpc<WorkspaceQueryStoreStatus>('status');

      return clientNeedsRebuild
        ? Object.freeze({
            ...hostStatus,
            needsRebuild: true,
            state: 'rebuilding' as const,
          })
        : hostStatus;
    },

    subscribe: (listener) => {
      assertOpen();
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    updateBlockHeightHints: async (docId, layoutKey, hints) => {
      assertOpen();
      const fenceBefore = docRevocationFence(docId);

      return enqueueLocalPost(async () => {
        if (isDocFenceChanged(docId, fenceBefore)) return 0;

        return callRpc<number>('updateBlockHeightHints', {
          docId,
          hints,
          layoutKey,
        });
      });
    },

    verifyIntegrity: async () => {
      assertOpen();
      await awaitLocalPostBarrier();
      assertOpen();
      if (clientNeedsRebuild) {
        return Object.freeze({ ok: false, reason: 'rebuilding' });
      }

      return callRpc<Readonly<{ ok: boolean; reason?: string }>>(
        'verifyIntegrity'
      );
    },

    watch: <const TSpec extends LiveQuerySpec>(
      spec: TSpec
    ): WorkspaceLiveQuery<InferLiveQueryData<TSpec>> => {
      assertOpen();
      const plan = normalizeLiveQuerySpec(spec);

      let entry = watchesByKey.get(plan.canonicalKey);

      if (entry !== undefined) {
        entry.handleCount += 1;
      } else {
        nextViewId += 1;
        const viewId = nextViewId;

        entry = {
          canonicalKey: plan.canonicalKey,
          closed: false,
          handleCount: 1,
          lastSeq: 0,
          listeners: new Set(),
          openedOnHost: false,
          readyWaiters: new Set(),
          snapshot: Object.freeze({
            data: undefined,
            error: null,
            indexGeneration: 0,
            status: 'loading',
            totalCount: 0,
          }),
          spec,
          viewId,
        };
        watchesById.set(viewId, entry);
        watchesByKey.set(plan.canonicalKey, entry);

        const targetEntry = entry;

        void awaitLocalPostBarrier()
          .then(() => {
            if (closed || closing || targetEntry.closed) return;
            if (fatalPortError !== null) {
              throw fatalPortError;
            }
            if (clientNeedsRebuild) {
              throw new WorkspaceQueryError(
                'rebuilding',
                'WorkspaceQueryStore worker client requires rebuild() before watching.'
              );
            }
            targetEntry.openedOnHost = true;
            const openMsg: RpcWatchOpenMessage = {
              channel: RPC_CHANNEL,
              kind: 'watch-open',
              spec,
              viewId,
            };

            port.postMessage(openMsg);
          })
          .catch((error: unknown) => {
            if (closed || targetEntry.closed) return;
            const err =
              error instanceof WorkspaceQueryError
                ? error
                : new WorkspaceQueryError(
                    'worker-error',
                    error instanceof Error
                      ? error.message
                      : 'Failed to open Worker live query.',
                    { cause: error }
                  );

            targetEntry.snapshot = Object.freeze({
              data: undefined,
              error: err,
              indexGeneration: 0,
              status: 'error',
              totalCount: 0,
            });
            settleClientWatchWaiters(targetEntry, 'reject', err);
            notifyClientWatch(targetEntry);
          });
      }

      const shared = entry;
      let handleClosed = false;
      let closedSnapshot: WorkspaceLiveQuerySnapshot<
        InferLiveQueryData<TSpec>
      > | null = null;
      const handleListeners = new Set<() => void>();
      const handleWaiters = new Set<ClientWatchWaiter>();

      return Object.freeze({
        close: () => {
          if (handleClosed) return;
          handleClosed = true;
          closedSnapshot = Object.freeze({
            data: undefined,
            error: null,
            indexGeneration: shared.snapshot.indexGeneration,
            status: 'closed',
            totalCount: 0,
          });
          for (const wrapped of handleListeners) {
            shared.listeners.delete(wrapped);
          }
          handleListeners.clear();
          const closeErr = new WorkspaceQueryError(
            'closed',
            'WorkspaceLiveQuery closed before becoming ready.'
          );

          for (const waiter of handleWaiters) {
            shared.readyWaiters.delete(waiter);
            waiter.reject(closeErr);
          }
          handleWaiters.clear();
          shared.handleCount -= 1;
          if (shared.handleCount <= 0 && !shared.closed) {
            shared.closed = true;
            watchesById.delete(shared.viewId);
            watchesByKey.delete(shared.canonicalKey);
            settleClientWatchWaiters(shared, 'reject', closeErr);
            shared.listeners.clear();
            if (shared.openedOnHost && !closed) {
              try {
                const closeMsg: RpcWatchCloseMessage = {
                  channel: RPC_CHANNEL,
                  kind: 'watch-close',
                  viewId: shared.viewId,
                };

                port.postMessage(closeMsg);
              } catch {
                // Ignore post failure on closed port.
              }
            }
          }
        },

        ready: () => {
          if (handleClosed) {
            return Promise.reject(
              new WorkspaceQueryError('closed', 'WorkspaceLiveQuery is closed.')
            );
          }
          if (shared.snapshot.status === 'error') {
            return Promise.reject(
              shared.snapshot.error instanceof Error
                ? shared.snapshot.error
                : new Error(String(shared.snapshot.error))
            );
          }
          if (shared.closed) {
            return Promise.reject(
              new WorkspaceQueryError('closed', 'WorkspaceLiveQuery is closed.')
            );
          }
          if (shared.snapshot.status === 'ready') {
            return Promise.resolve(
              shared.snapshot as WorkspaceLiveQuerySnapshot<
                InferLiveQueryData<TSpec>
              >
            );
          }

          return new Promise<
            WorkspaceLiveQuerySnapshot<InferLiveQueryData<TSpec>>
          >((resolve, reject) => {
            const waiter: ClientWatchWaiter = {
              reject: (err) => {
                handleWaiters.delete(waiter);
                reject(err);
              },
              resolve: (snap) => {
                handleWaiters.delete(waiter);
                resolve(
                  snap as WorkspaceLiveQuerySnapshot<InferLiveQueryData<TSpec>>
                );
              },
            };

            handleWaiters.add(waiter);
            shared.readyWaiters.add(waiter);
          });
        },

        snapshot: () => {
          if (handleClosed && closedSnapshot !== null) {
            return closedSnapshot;
          }

          return shared.snapshot as WorkspaceLiveQuerySnapshot<
            InferLiveQueryData<TSpec>
          >;
        },

        subscribe: (listener) => {
          if (handleClosed || shared.closed) return () => {};
          const wrapped = () => {
            listener();
          };

          handleListeners.add(wrapped);
          shared.listeners.add(wrapped);

          return () => {
            handleListeners.delete(wrapped);
            shared.listeners.delete(wrapped);
          };
        },
      });
    },
  });
};
