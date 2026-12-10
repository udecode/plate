import { DocumentChange } from '../../core/change/document-change';
import { cloneJson } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import {
  getMultiTabHostInternal,
  type MultiTabCoordinator,
  MultiTabCoordinatorError,
} from '../../sync/wire/multi-tab-types';
import type { DocId, DocSummary } from '../types';
import type {
  CohortRebaseContext,
  CrossTabCohortAuthoritativeOp,
  MutablePendingCohortDoc,
  WorkspaceCohortBridge,
} from '../workspace-host';
import {
  type CatchupRequest,
  type CatchupResponse,
  type CommitResponse,
  createCohortAuthority,
  type CrossTabCohortCommitPayload,
  type CrossTabCohortDeltaMessage,
  type CrossTabCohortWireCommitDoc,
  MAX_SEEN_COMMIT_IDS,
} from './coordinated-cohort-authority';
import { createSubAuthorityController } from './coordinated-cohort-sub-authority';

const isTransientCohortError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const { code } = error as { code?: unknown };

  return (
    code === 'leader-changed' || code === 'no-leader' || code === 'timeout'
  );
};

/**
 * Coordinates leader-ordered offline cross-tab cohort commits for a `Workspace`
 * without a remote `WorkspaceTransport`:
 * - Serializes commits one-in-flight-at-a-time per tab with exact OT rebasing
 *   over pending local edits so rapid typing and pipelined commits never drift
 *   or undo unacked keystrokes.
 * - Leader serializes commits on one FIFO queue, seeds from durable storage on
 *   promotion so missed deletes never resurrect, persists failover dedup state,
 *   rebases concurrent edits via V4 `rebaseDocumentChange` (`SYNC_REBASE`),
 *   persists once, and broadcasts ordered `(epoch, cohortSeq)` deltas.
 * - In `'shared-worker'` mode where the worker host has no workspace cohort
 *   authority mounted, tabs elect one Web-Lock sub-leader over the SharedWorker
 *   pub/sub bus instead of falling back to last-writer-wins.
 */
export const attachWorkspaceCohortCoordinator = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  options: Readonly<{
    applyAuthoritativeOps: (
      ops: readonly CrossTabCohortAuthoritativeOp[],
      persistOnThisTab: boolean,
      rebaseContext?: CohortRebaseContext
    ) => void;
    computeSummary: (
      docId: DocId,
      document: EditorDocumentValue,
      fallback: DocSummary
    ) => DocSummary;
    coordinator: MultiTabCoordinator;
    createScratchEditor: (
      docId: DocId,
      initialValue: EditorDocumentValue
    ) => TEditor;
    flushLocalPersistence?: () => Promise<void>;
    getAuthoritativeDoc: (docId: DocId) => EditorDocumentValue | undefined;
    listLocalDocIds: () => readonly DocId[];
    listLocalDocs: () => Promise<
      ReadonlyArray<
        Readonly<{
          docId: DocId;
          document: EditorDocumentValue;
          summary: DocSummary;
        }>
      >
    >;
    loadPersistedBaseline?: () => Promise<
      ReadonlyArray<
        Readonly<{
          docId: DocId;
          document: EditorDocumentValue;
          summary: DocSummary;
        }>
      >
    >;
    namespace: string;
    readLocalDoc: (docId: DocId) => Promise<Readonly<{
      document: EditorDocumentValue;
      summary: DocSummary;
    }> | null>;
  }>
): WorkspaceCohortBridge => {
  const { coordinator, namespace } = options;
  const internal = getMultiTabHostInternal(coordinator);
  const serviceKey = `ws-cohort:${namespace}`;

  if (internal.hasService(serviceKey)) {
    throw new MultiTabCoordinatorError(
      'invalid-argument',
      `A workspace cohort service is already mounted on this coordinator for namespace "${namespace}". Pass a distinct namespace or separate coordinator per workspace.`
    );
  }

  const commitMethod = `ws-cohort:${namespace}:commit`;
  const catchupMethod = `ws-cohort:${namespace}:catchup`;
  const deltaTopic = `ws-cohort:${namespace}:delta`;
  const subBusTopic = `ws-cohort:${namespace}:sub-bus`;
  const subLockName = `ws-cohort-sub:${namespace}`;

  let destroyed = false;
  let lastAppliedEpoch = 0;
  let lastAppliedSeq = 0;
  let catchupInFlight = false;
  let catchupPending = false;
  let commitCounter = 0;
  const instanceToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let drainingOutbox = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelayMs = 25;

  const docVersions = new Map<DocId, number>();
  const appliedCommitIds = new Map<
    string,
    readonly CrossTabCohortAuthoritativeOp[]
  >();

  interface PendingOutboxCommit {
    commitId: string;
    deletes: readonly DocId[];
    docs: MutablePendingCohortDoc[];
    done: Promise<void>;
    reject: (error: unknown) => void;
    resolve: () => void;
  }

  const pendingOutbox: PendingOutboxCommit[] = [];
  let inFlightCommit: PendingOutboxCommit | null = null;

  const recordAppliedCommit = (
    commitId: string,
    ops: readonly CrossTabCohortAuthoritativeOp[]
  ): void => {
    appliedCommitIds.set(commitId, ops);
    while (appliedCommitIds.size > MAX_SEEN_COMMIT_IDS) {
      const oldest = appliedCommitIds.keys().next().value;

      if (oldest === undefined) break;
      appliedCommitIds.delete(oldest);
    }
  };

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  let terminalOutboxError: Error | null = null;
  const getTerminalOutboxError = (): Error | null => terminalOutboxError;

  const rejectAllPending = (error: unknown): void => {
    clearRetryTimer();
    inFlightCommit = null;
    if (pendingOutbox.length > 0 && terminalOutboxError === null) {
      terminalOutboxError =
        error instanceof Error ? error : new Error(String(error));
    }
    while (pendingOutbox.length > 0) {
      pendingOutbox.shift()?.reject(error);
    }
  };

  const hasPendingDocId = (docId: DocId): boolean =>
    pendingOutbox.some(
      (item) =>
        item.docs.some((d) => d.docId === docId) || item.deletes.includes(docId)
    );

  const hasPendingCreateId = (docId: DocId): boolean =>
    pendingOutbox.some((item) =>
      item.docs.some((d) => d.docId === docId && d.isCreate)
    );

  const isEffectiveLeader = (): boolean =>
    subController.isActive()
      ? subController.isLeader()
      : coordinator.status().role === 'leader';

  const buildRebaseContext = (
    commitId: string
  ): CohortRebaseContext | undefined => {
    if (pendingOutbox.length === 0) return undefined;
    const isOwnEcho =
      inFlightCommit !== null && inFlightCommit.commitId === commitId;
    const inFlightDocById = new Map<DocId, MutablePendingCohortDoc>();
    const queuedDocsById = new Map<DocId, MutablePendingCohortDoc[]>();

    if (inFlightCommit) {
      for (const d of inFlightCommit.docs) {
        inFlightDocById.set(d.docId, d);
      }
    }
    const startIdx =
      inFlightCommit && pendingOutbox[0] === inFlightCommit ? 1 : 0;

    for (let i = startIdx; i < pendingOutbox.length; i += 1) {
      const entry = pendingOutbox[i];

      if (!entry) continue;
      for (const d of entry.docs) {
        const list = queuedDocsById.get(d.docId) ?? [];

        list.push(d);
        queuedDocsById.set(d.docId, list);
      }
    }

    return {
      inFlightDocById,
      isOwnEcho,
      queuedDocsById,
    };
  };

  const applyOrderedBatch = (
    epoch: number,
    batch: CrossTabCohortDeltaMessage
  ): void => {
    if (destroyed) return;
    if (appliedCommitIds.has(batch.commitId)) {
      if (epoch > lastAppliedEpoch) {
        lastAppliedEpoch = epoch;
        lastAppliedSeq = batch.cohortSeq;
      } else if (
        epoch === lastAppliedEpoch &&
        batch.cohortSeq > lastAppliedSeq
      ) {
        lastAppliedSeq = batch.cohortSeq;
      }

      return;
    }
    if (epoch < lastAppliedEpoch) return;
    if (epoch === lastAppliedEpoch && batch.cohortSeq <= lastAppliedSeq) return;
    if (
      (epoch === lastAppliedEpoch && batch.cohortSeq > lastAppliedSeq + 1) ||
      (epoch > lastAppliedEpoch && batch.cohortSeq > 1)
    ) {
      void runCatchup();

      return;
    }
    lastAppliedEpoch = epoch;
    lastAppliedSeq = batch.cohortSeq;
    recordAppliedCommit(batch.commitId, batch.ops);
    for (const op of batch.ops) {
      docVersions.set(op.docId, op.version);
    }
    const persistHere = isEffectiveLeader();
    const rebaseCtx = buildRebaseContext(batch.commitId);

    options.applyAuthoritativeOps(batch.ops, persistHere, rebaseCtx);
  };

  const createAuthorityForCoordinator = (
    epoch: number,
    broadcastDelta: (msg: CrossTabCohortDeltaMessage) => void
  ) =>
    createCohortAuthority({
      appliedCommitIds,
      applyAuthoritativeOps: options.applyAuthoritativeOps,
      applyOrderedBatch,
      broadcastDelta,
      computeSummary: options.computeSummary,
      createScratchEditor: options.createScratchEditor,
      docVersions,
      epoch,
      flushLocalPersistence: options.flushLocalPersistence,
      getAuthoritativeDoc: options.getAuthoritativeDoc,
      hasPendingCreateId,
      isDestroyed: () => destroyed,
      listLocalDocIds: options.listLocalDocIds,
      listLocalDocs: options.listLocalDocs,
      loadPersistedBaseline: options.loadPersistedBaseline,
      readLocalDoc: options.readLocalDoc,
    });

  const subController = createSubAuthorityController({
    applyOrderedBatch,
    coordinator,
    createAuthority: createAuthorityForCoordinator,
    getLastAppliedEpoch: () => lastAppliedEpoch,
    internal,
    isDestroyed: () => destroyed,
    onLeaderElected: () => {
      if (pendingOutbox.length > 0) {
        void drainOutbox();
      }
    },
    onPeerReady: () => {
      if (pendingOutbox.length > 0) {
        clearRetryTimer();
        retryDelayMs = 25;
        void drainOutbox();
      }
      void runCatchup();
    },
    subBusTopic,
    subLockName,
  });

  const runCatchup = async (): Promise<void> => {
    if (destroyed) return;
    if (catchupInFlight) {
      catchupPending = true;

      return;
    }
    catchupInFlight = true;
    try {
      const req: CatchupRequest = {
        sinceEpoch: lastAppliedEpoch,
        sinceSeq: lastAppliedSeq,
      };
      const res = subController.isActive()
        ? await subController.sendRpc<CatchupResponse>('catchup', req)
        : await internal.request?.<CatchupRequest, CatchupResponse>(
            catchupMethod,
            req,
            { retryOnFailover: true }
          );

      if (destroyed || !res) return;
      if (res.kind === 'deltas') {
        for (const delta of res.deltas) {
          applyOrderedBatch(res.epoch, delta);
        }
      } else {
        if (
          res.epoch < lastAppliedEpoch ||
          (res.epoch === lastAppliedEpoch && res.cohortSeq < lastAppliedSeq)
        ) {
          return;
        }
        lastAppliedEpoch = res.epoch;
        lastAppliedSeq = res.cohortSeq;
        const ops: CrossTabCohortAuthoritativeOp[] = [];
        const liveSet = new Set<DocId>(res.liveDocIds);

        for (const item of res.docs) {
          docVersions.set(item.docId, item.version);
          ops.push({
            docId: item.docId,
            document: item.document,
            kind: 'upsert',
            summary: item.summary,
            version: item.version,
          });
        }
        for (const localId of options.listLocalDocIds()) {
          if (!liveSet.has(localId) && !hasPendingDocId(localId)) {
            ops.push({
              docId: localId,
              kind: 'delete',
              version:
                Math.max(docVersions.get(localId) ?? 0, res.cohortSeq) + 1,
            });
          }
        }
        if (ops.length > 0) {
          const persistHere = isEffectiveLeader();
          const rebaseCtx = buildRebaseContext('');

          options.applyAuthoritativeOps(ops, persistHere, rebaseCtx);
        }
      }
    } catch {
      // Ignore catchup cancellation on close/failover; status change will retry.
    } finally {
      catchupInFlight = false;
      if (catchupPending && !destroyed) {
        catchupPending = false;
        void runCatchup();
      }
    }
  };

  const buildWirePayload = (
    item: PendingOutboxCommit
  ): CrossTabCohortCommitPayload => {
    const wireDocs: CrossTabCohortWireCommitDoc[] = item.docs.map((docItem) => {
      const authDoc = options.getAuthoritativeDoc(docItem.docId);
      const baseVersion = docVersions.get(docItem.docId) ?? 0;

      if (docItem.change !== undefined && authDoc !== undefined) {
        try {
          const applied = docItem.change.apply(authDoc);
          const nextDoc = cloneJson(applied);

          return {
            baseDoc: cloneJson(authDoc),
            baseVersion,
            change: docItem.change.toJSON(),
            docId: docItem.docId,
            document: nextDoc,
            isCreate: docItem.isCreate,
            summary: docItem.summary,
          };
        } catch {
          // Fall back to whole-doc snapshot if base diverged unexpectedly.
        }
      }

      return {
        ...(authDoc !== undefined ? { baseDoc: cloneJson(authDoc) } : {}),
        baseVersion,
        ...(docItem.change !== undefined
          ? { change: docItem.change.toJSON() }
          : {}),
        docId: docItem.docId,
        document: cloneJson(docItem.document),
        isCreate: docItem.isCreate,
        summary: docItem.summary,
      };
    });

    return {
      commitId: item.commitId,
      deletes: item.deletes,
      docs: wireDocs,
      originTabId: coordinator.tabId,
    };
  };

  const scheduleDrainRetry = (): void => {
    if (destroyed || pendingOutbox.length === 0 || retryTimer !== null) return;
    const delayMs = retryDelayMs;

    retryDelayMs = Math.min(500, retryDelayMs * 2);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!destroyed && pendingOutbox.length > 0) {
        void drainOutbox();
      }
    }, delayMs);
  };

  const drainOutbox = async (): Promise<void> => {
    if (destroyed || drainingOutbox) return;
    drainingOutbox = true;
    try {
      while (pendingOutbox.length > 0) {
        if (destroyed) break;
        const next = pendingOutbox[0];

        if (!next) break;
        inFlightCommit = next;
        const wirePayload = buildWirePayload(next);

        try {
          const res = subController.isActive()
            ? await subController.sendRpc<CommitResponse>('commit', wirePayload)
            : await internal.request?.<
                CrossTabCohortCommitPayload,
                CommitResponse
              >(commitMethod, wirePayload, { retryOnFailover: true });

          if (destroyed) break;
          retryDelayMs = 25;
          clearRetryTimer();
          if (res && res.ops.length > 0) {
            applyOrderedBatch(res.epoch, {
              cohortSeq: res.cohortSeq,
              commitId: next.commitId,
              ops: res.ops,
              originTabId: coordinator.tabId,
            });
          }
          inFlightCommit = null;
          if (pendingOutbox[0] === next) {
            pendingOutbox.shift();
          }
          next.resolve();
        } catch (error) {
          inFlightCommit = null;
          if (
            error instanceof Error &&
            'code' in error &&
            (error as { code?: unknown }).code === 'method-not-found' &&
            coordinator.status().mode === 'shared-worker'
          ) {
            // SharedWorker host has no workspace cohort authority mounted:
            // elect a Web-Lock sub-leader among tabs and retry cleanly through it.
            subController.start();
            scheduleDrainRetry();
            break;
          }
          if (
            destroyed ||
            coordinator.status().role === 'closed' ||
            (error instanceof Error &&
              'code' in error &&
              (error as { code?: unknown }).code === 'closed')
          ) {
            rejectAllPending(
              new MultiTabCoordinatorError(
                'closed',
                'Coordinator closed before workspace commit persisted.'
              )
            );
            break;
          }
          if (isTransientCohortError(error)) {
            scheduleDrainRetry();
            break;
          }
          // Non-transient RPC/rebase error: do not wedge pendingOutbox or flush() forever.
          if (pendingOutbox[0] === next) {
            pendingOutbox.shift();
          }
          next.reject(error);
          void runCatchup();
        }
      }
    } finally {
      drainingOutbox = false;
    }
  };

  const unmountService = internal.mountService(serviceKey, async (ctx) => {
    const authority = await createAuthorityForCoordinator(ctx.epoch, (msg) => {
      ctx.broadcast<CrossTabCohortDeltaMessage>(deltaTopic, msg);
    });
    const unregCommit = ctx.registerHandler<
      CrossTabCohortCommitPayload,
      CommitResponse
    >(commitMethod, (payload) => authority.handleCommit(payload));
    const unregCatchup = ctx.registerHandler<CatchupRequest, CatchupResponse>(
      catchupMethod,
      (req) => authority.handleCatchup(req)
    );

    return async () => {
      unregCommit();
      unregCatchup();
      await authority.teardown();
    };
  });

  const unsubDelta =
    internal.subscribeLeaderTopic?.<CrossTabCohortDeltaMessage>(
      deltaTopic,
      (message) => {
        applyOrderedBatch(message.epoch, message.payload);
      }
    ) ?? (() => {});

  const unsubStatus = coordinator.subscribeStatus((status) => {
    if (destroyed) return;
    if (status.role === 'closed') {
      void subController.stop();
      rejectAllPending(
        new MultiTabCoordinatorError(
          'closed',
          'Coordinator closed before workspace commit persisted.'
        )
      );

      return;
    }
    if (status.mode === 'shared-worker' && !subController.isActive()) {
      subController.start();
    } else if (status.mode !== 'shared-worker' && subController.isActive()) {
      void subController.stop();
    }
    if (
      !subController.isActive() &&
      status.role === 'follower' &&
      status.epoch > 0 &&
      status.epoch !== lastAppliedEpoch
    ) {
      void runCatchup();
    }
    if (
      (status.role === 'leader' || status.role === 'follower') &&
      pendingOutbox.length > 0
    ) {
      clearRetryTimer();
      retryDelayMs = 25;
      void drainOutbox();
    }
  });

  const initialStatus = coordinator.status();

  if (initialStatus.mode === 'shared-worker') {
    subController.start();
  } else if (initialStatus.role === 'follower' && initialStatus.epoch > 0) {
    void runCatchup();
  }

  const unsubResume =
    internal.onResume?.(() => {
      if (!destroyed) {
        void runCatchup();
        if (pendingOutbox.length > 0) {
          clearRetryTimer();
          retryDelayMs = 25;
          void drainOutbox();
        }
      }
    }) ?? (() => {});

  return Object.freeze({
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      void subController.stop();
      rejectAllPending(
        new MultiTabCoordinatorError(
          'closed',
          'Workspace destroyed before commit persisted.'
        )
      );
      unsubDelta();
      subController.unsubscribe();
      unsubStatus();
      unsubResume();
      unmountService();
    },
    flush: async () => {
      if (terminalOutboxError !== null) {
        throw terminalOutboxError;
      }
      if (destroyed) {
        if (pendingOutbox.length > 0) {
          throw new MultiTabCoordinatorError(
            'closed',
            'Workspace destroyed before commit persisted.'
          );
        }

        return;
      }
      while (pendingOutbox.length > 0) {
        if (destroyed || coordinator.status().role === 'closed') {
          throw new MultiTabCoordinatorError(
            'closed',
            'Coordinator closed before workspace commit persisted.'
          );
        }
        clearRetryTimer();
        void drainOutbox();
        const snapshot = pendingOutbox.map((item) => item.done);

        await Promise.all(snapshot);
      }
      const postWaitError = getTerminalOutboxError();

      if (postWaitError !== null) {
        throw postWaitError;
      }
      await options.flushLocalPersistence?.();
    },
    getAuthoritativeVersion: (docId) => docVersions.get(docId) ?? 0,
    isLeader: () => !destroyed && isEffectiveLeader(),
    submitCommit: (payload) => {
      const docs = payload.docs ?? [];
      const deletes = payload.deletes ?? [];

      if (docs.length === 0 && deletes.length === 0) return;
      if (destroyed || coordinator.status().role === 'closed') {
        if (terminalOutboxError === null) {
          terminalOutboxError = new MultiTabCoordinatorError(
            'closed',
            destroyed
              ? 'Workspace destroyed before commit persisted.'
              : 'Coordinator closed before workspace commit persisted.'
          );
        }

        return;
      }
      commitCounter += 1;
      const commitId = `${coordinator.tabId}:${instanceToken}:c:${commitCounter}`;
      let resolveDone = () => {};
      let rejectDone: (error: unknown) => void = () => {};
      const done = new Promise<void>((resolve, reject) => {
        resolveDone = resolve;
        rejectDone = reject;
      });

      // Prevent unhandledRejection noise when callers never await flush();
      // awaiting flush() observes the rejection directly via `done`.
      void done.catch(() => {});

      const mutableDocs: MutablePendingCohortDoc[] = docs.map((d) => ({
        ...(d.change !== undefined
          ? { change: DocumentChange.fromJSON(d.change) }
          : {}),
        docId: d.docId,
        document: cloneJson(d.document),
        isCreate: Boolean(d.isCreate),
        summary: d.summary,
      }));

      pendingOutbox.push({
        commitId,
        deletes,
        docs: mutableDocs,
        done,
        reject: rejectDone,
        resolve: resolveDone,
      });
      void drainOutbox();
    },
  });
};
