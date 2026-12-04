import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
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
import type {
  BodyTextExtractor,
  DocQueryPage,
  DocQuerySpec,
  DocSearchPage,
  DocSearchSpec,
  RecordAggregateResult,
  RecordAggregateSpec,
  RecordQueryPage,
  RecordQuerySpec,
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

const RPC_CHANNEL = 'workspace-query-v1';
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
    | 'ingest'
    | 'queryDocs'
    | 'queryRecords'
    | 'rebuild-abort'
    | 'rebuild-begin'
    | 'rebuild-chunk'
    | 'rebuild-commit'
    | 'searchDocs'
    | 'status'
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

const isRpcMessage = (
  value: unknown
): value is RpcEventMessage | RpcRequestMessage | RpcResponseMessage =>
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
  bodyTextExtractor: BodyTextExtractor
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
  let activeRebuildChunks: WorkspaceQueryIngestDoc[] | null = null;

  const closeOwnedStoreOnce = async (): Promise<void> => {
    if (!ownsStore) return;
    if (storeClosePromise === null) {
      storeClosePromise = store.close();
    }
    await storeClosePromise;
  };

  const safePost = (message: unknown): void => {
    try {
      port.postMessage(message);
    } catch {
      // Ignore post failures on already-closed ports.
    }
  };

  const stopStoreSub = store.subscribe((event) => {
    if (closed) return;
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

    if (!isRpcMessage(msg) || msg.kind !== 'request') return;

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
        case 'searchDocs': {
          return store.searchDocs(msg.payload as DocSearchSpec);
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
        case 'status': {
          return store.status();
        }
        case 'verifyIntegrity': {
          return store.verifyIntegrity();
        }
        case 'rebuild-begin': {
          activeRebuildChunks = [];

          return null;
        }
        case 'rebuild-chunk': {
          if (activeRebuildChunks === null) {
            throw new WorkspaceQueryError(
              'worker-error',
              'Received rebuild-chunk without active rebuild-begin.'
            );
          }
          const docs = msg.payload as readonly WorkspaceQueryIngestDoc[];

          activeRebuildChunks.push(...docs);

          return null;
        }
        case 'rebuild-abort': {
          activeRebuildChunks = null;

          return null;
        }
        case 'rebuild-commit': {
          if (activeRebuildChunks === null) {
            throw new WorkspaceQueryError(
              'worker-error',
              'Received rebuild-commit without active rebuild-begin.'
            );
          }
          const docs = activeRebuildChunks;

          activeRebuildChunks = null;
          await store.rebuild(docs);

          return null;
        }
        default: {
          await closeOwnedStoreOnce();

          return null;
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
        activeRebuildChunks = null;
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
  } = options;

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

  type PendingRequest = {
    reject: (error: Error) => void;
    resolve: (value: unknown) => void;
    timer: ReturnType<typeof setTimeout> | null;
  };
  const pending = new Map<number, PendingRequest>();
  const listeners = new Set<(event: WorkspaceQueryChangeEvent) => void>();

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

  const handleMessage = (event: Readonly<{ data?: unknown }>): void => {
    if (closed) return;
    const msg = event.data;

    if (!isRpcMessage(msg)) return;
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
  };

  const handleMessageError = (
    event: Readonly<{ error?: unknown; message?: string }>
  ): void => {
    rejectAllPending(
      new WorkspaceQueryError(
        'worker-error',
        event.message ?? 'Worker query port failed to deserialize message.',
        { cause: event.error }
      )
    );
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

    enqueueLocalPost(async () => {
      if (closed || clientNeedsRebuild) return;
      if (packet.deltaSeq <= lastRebuiltDeltaSeq) return;
      await sendStagedPacket(workspace, packet);
    }).catch((error: unknown) => {
      clientNeedsRebuild = true;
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
          bodyTextExtractor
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
            await callRpc('ingest', { invalidateContent, removes, upserts });
          }
        }).catch((error: unknown) => {
          clientNeedsRebuild = true;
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
        rejectAllPending(
          new WorkspaceQueryError(
            'closed',
            'WorkspaceQueryStore worker client closed.'
          )
        );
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

    ingest: async (batch: WorkspaceQueryIngestBatch) => {
      assertOpen();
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
            bufferedPackets.push(
              stageWorkerDelta(untypedWs, delta, bodyTextExtractor)
            );
          });
        }

        let commitSent = false;
        let beginSent = false;

        try {
          try {
            await callRpc('rebuild-begin');
            beginSent = true;
            if (untypedWs === null) {
              const docs = source as readonly WorkspaceQueryIngestDoc[];

              for (let i = 0; i < docs.length; i += rebuildChunkSize) {
                await callRpc(
                  'rebuild-chunk',
                  docs.slice(i, i + rebuildChunkSize)
                );
              }
            } else {
              const summaries = untypedWs.list();
              const hydratedByDocId = new Map<
                DocId,
                Readonly<{
                  bodyText: string;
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
                  await callRpc('rebuild-chunk', chunk);
                  chunk = [];
                }
              }
              if (chunk.length > 0) {
                await callRpc('rebuild-chunk', chunk);
              }
            }
            commitSent = true;
            await callRpc(
              'rebuild-commit',
              undefined,
              undefined,
              rebuildTimeoutMs
            );
          } catch (error) {
            if (beginSent && !commitSent) {
              try {
                await callRpc('rebuild-abort');
              } catch {
                // Ignore abort failure if port died.
              }
            }
            clientNeedsRebuild = true;
            throw error;
          }

          if (untypedWs !== null) {
            let maxSeq = rebuildSnapshotSeq;

            try {
              for (const packet of bufferedPackets) {
                if (packet.deltaSeq > maxSeq) maxSeq = packet.deltaSeq;
                await sendStagedPacket(untypedWs, packet);
              }
            } catch (error) {
              clientNeedsRebuild = true;
              throw error;
            }
            if (maxSeq > lastRebuiltDeltaSeq) {
              lastRebuiltDeltaSeq = maxSeq;
            }
          }
          clientNeedsRebuild = false;
        } finally {
          stopRebuildDelta?.();
          activeRebuildWorkspace = null;
        }
      });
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
  });
};
