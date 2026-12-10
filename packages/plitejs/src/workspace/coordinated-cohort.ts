import {
  DocumentChange,
  type DocumentChangeJson,
  documentChangeBetween,
  rebaseDocumentChange,
} from '../core/change/document-change';
import { cloneJson, jsonEqual } from '../core/change/json';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { applyDocumentChange } from '../core/public-state';
import { schemaSetValuedResolver } from '../core/schema-compiler';
import { REMOTE_UPDATE } from '../core/update-policy';
import type { Editor, EditorDocumentValue } from '../interfaces/editor';
import {
  getMultiTabHostInternal,
  type MultiTabCoordinator,
  MultiTabCoordinatorError,
} from '../sync/wire/multi-tab-types';
import { SYNC_REBASE } from '../sync/wire/protocol';
import type { DocId, DocSummary } from './types';

const COHORT_RING_LIMIT = 256;
const MAX_SEEN_COMMIT_IDS = 2048;
const SUB_RPC_TIMEOUT_MS = 5000;

export type CrossTabCohortCommitDoc = Readonly<{
  baseDoc?: EditorDocumentValue;
  baseVersion?: number;
  change?: DocumentChangeJson;
  docId: DocId;
  document: EditorDocumentValue;
  isCreate?: boolean;
  summary: DocSummary;
}>;

type MutablePendingCohortDoc = {
  change?: DocumentChange;
  docId: DocId;
  document: EditorDocumentValue;
  isCreate: boolean;
  summary: DocSummary;
};

export type CohortRebaseContext = Readonly<{
  inFlightDocById: ReadonlyMap<DocId, MutablePendingCohortDoc>;
  isOwnEcho: boolean;
  queuedDocsById: ReadonlyMap<DocId, MutablePendingCohortDoc[]>;
}>;

type CrossTabCohortWireCommitDoc = Readonly<{
  baseDoc?: EditorDocumentValue;
  baseVersion: number;
  change?: DocumentChangeJson;
  docId: DocId;
  document: EditorDocumentValue;
  isCreate?: boolean;
  summary: DocSummary;
}>;

type CrossTabCohortCommitPayload = Readonly<{
  commitId: string;
  deletes: readonly DocId[];
  docs: readonly CrossTabCohortWireCommitDoc[];
  originTabId: string;
}>;

export type CrossTabCohortAuthoritativeOp =
  | Readonly<{
      docId: DocId;
      document: EditorDocumentValue;
      kind: 'upsert';
      summary: DocSummary;
      version: number;
    }>
  | Readonly<{
      docId: DocId;
      kind: 'delete';
      version: number;
    }>;

type CrossTabCohortDeltaMessage = Readonly<{
  cohortSeq: number;
  commitId: string;
  ops: readonly CrossTabCohortAuthoritativeOp[];
  originTabId: string;
}>;

type CommitResponse = Readonly<{
  cohortSeq: number;
  epoch: number;
  ops: readonly CrossTabCohortAuthoritativeOp[];
}>;

type CatchupRequest = Readonly<{
  sinceEpoch: number;
  sinceSeq: number;
}>;

type CatchupResponse =
  | Readonly<{
      cohortSeq: number;
      deltas: readonly CrossTabCohortDeltaMessage[];
      epoch: number;
      kind: 'deltas';
    }>
  | Readonly<{
      cohortSeq: number;
      docs: ReadonlyArray<
        Readonly<{
          docId: DocId;
          document: EditorDocumentValue;
          summary: DocSummary;
          version: number;
        }>
      >;
      epoch: number;
      kind: 'full';
      liveDocIds: readonly DocId[];
    }>;

type SubAuthorityEnvelope =
  | Readonly<{
      kind: 'sub-probe';
      senderId: string;
    }>
  | Readonly<{
      epoch: number;
      kind: 'sub-ready';
      leaderId: string;
    }>
  | Readonly<{
      epoch: number;
      kind: 'sub-delta';
      leaderId: string;
      message: CrossTabCohortDeltaMessage;
    }>
  | Readonly<{
      epoch: number;
      kind: 'sub-rpc-req';
      method: 'catchup' | 'commit';
      payload: unknown;
      reqId: string;
      senderId: string;
    }>
  | Readonly<{
      epoch: number;
      errorCode?: string;
      errorMessage?: string;
      kind: 'sub-rpc-res';
      ok: boolean;
      reqId: string;
      result?: unknown;
      targetTabId: string;
    }>;

export type WorkspaceCohortBridge = Readonly<{
  destroy: () => void;
  flush: () => Promise<void>;
  getAuthoritativeVersion: (docId: DocId) => number;
  isLeader: () => boolean;
  submitCommit: (
    payload: Readonly<{
      deletes?: readonly DocId[];
      docs?: readonly CrossTabCohortCommitDoc[];
    }>
  ) => void;
}>;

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

  const rejectAllPending = (error: unknown): void => {
    clearRetryTimer();
    inFlightCommit = null;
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

  // Shared-worker sub-leader election state (activated only when coordinator runs in 'shared-worker' mode).
  let subModeActive = false;
  let subIsLeader = false;
  let subLeaderPeerId: string | null = null;
  let subEpoch = 0;
  let subLeaderAbort: AbortController | null = null;
  let subLockRelease: (() => void) | null = null;
  let subAuthority: CohortAuthorityInstance | null = null;
  let subReqCounter = 0;
  const pendingSubRpcs = new Map<
    string,
    {
      epoch: number;
      reject: (err: unknown) => void;
      resolve: (val: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const isEffectiveLeader = (): boolean =>
    subModeActive ? subIsLeader : coordinator.status().role === 'leader';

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

  interface CohortAuthorityInstance {
    handleCatchup: (req: CatchupRequest) => Promise<CatchupResponse>;
    handleCommit: (
      payload: CrossTabCohortCommitPayload
    ) => Promise<CommitResponse>;
    teardown: () => Promise<void>;
  }

  const createCohortAuthority = async (
    epoch: number,
    broadcastDelta: (msg: CrossTabCohortDeltaMessage) => void
  ): Promise<CohortAuthorityInstance> => {
    let cohortSeq = 0;
    let commitQueue: Promise<void> = Promise.resolve();
    const authoritativeDocs = new Map<
      DocId,
      {
        deleted: boolean;
        document?: EditorDocumentValue;
        summary?: DocSummary;
        version: number;
      }
    >();
    const seenCommitIds = new Map<
      string,
      Readonly<{
        cohortSeq: number;
        ops: readonly CrossTabCohortAuthoritativeOp[];
      }>
    >();

    for (const [cid, ops] of appliedCommitIds) {
      seenCommitIds.set(cid, { cohortSeq: 0, ops });
    }
    const ring: CrossTabCohortDeltaMessage[] = [];

    // Seed baseline from durable storage on leader startup so a tab that was frozen
    // and missed deletes or edits reconciles BEFORE accepting or serving any traffic.
    if (options.loadPersistedBaseline) {
      const persisted = await options.loadPersistedBaseline().catch(() => null);

      if (persisted !== null && !destroyed) {
        const persistedSet = new Set<DocId>();
        const reconcileOps: CrossTabCohortAuthoritativeOp[] = [];

        for (const item of persisted) {
          persistedSet.add(item.docId);
          const version = Math.max(docVersions.get(item.docId) ?? 0, 1);

          docVersions.set(item.docId, version);
          authoritativeDocs.set(item.docId, {
            deleted: false,
            document: cloneJson(item.document),
            summary: item.summary,
            version,
          });
          const localAuth = options.getAuthoritativeDoc(item.docId);

          if (localAuth === undefined || !jsonEqual(localAuth, item.document)) {
            reconcileOps.push({
              docId: item.docId,
              document: cloneJson(item.document),
              kind: 'upsert',
              summary: item.summary,
              version,
            });
          }
        }
        for (const localId of options.listLocalDocIds()) {
          if (!persistedSet.has(localId) && !hasPendingCreateId(localId)) {
            const nextVer = (docVersions.get(localId) ?? 0) + 1;

            docVersions.set(localId, nextVer);
            authoritativeDocs.set(localId, {
              deleted: true,
              version: nextVer,
            });
            reconcileOps.push({
              docId: localId,
              kind: 'delete',
              version: nextVer,
            });
          }
        }
        if (reconcileOps.length > 0) {
          options.applyAuthoritativeOps(reconcileOps, false);
        }
      }
    }

    const rebaseOntoAuthoritative = (
      docId: DocId,
      baseDoc: EditorDocumentValue,
      authoritativeDoc: EditorDocumentValue,
      incomingChangeJson: DocumentChangeJson,
      fallbackSummary: DocSummary
    ): Readonly<{ document: EditorDocumentValue; summary: DocSummary }> => {
      const scratch = options.createScratchEditor(
        docId,
        cloneJson(authoritativeDoc)
      );
      const ed = scratch as unknown as Editor;

      try {
        const isSetValued = schemaSetValuedResolver(
          getCompiledEditorSchema(ed)
        );
        const accepted = documentChangeBetween(baseDoc, authoritativeDoc, {
          isSetValued,
        });
        const incoming = DocumentChange.fromJSON(incomingChangeJson);
        const rebased = rebaseDocumentChange(
          accepted,
          incoming,
          baseDoc,
          SYNC_REBASE
        );

        if (rebased.kind === 'pair' && !rebased.b.empty) {
          ed.update(REMOTE_UPDATE, () => {
            applyDocumentChange(ed, rebased.b);
          });
        }
        const mergedDoc = cloneJson(ed.read.value());
        const mergedSummary = options.computeSummary(
          docId,
          mergedDoc,
          fallbackSummary
        );

        return { document: mergedDoc, summary: mergedSummary };
      } finally {
        try {
          ed.destroy();
        } catch {
          // Ignore scratch teardown errors.
        }
      }
    };

    const handleCommit = (
      payload: CrossTabCohortCommitPayload
    ): Promise<CommitResponse> => {
      const run = commitQueue
        .catch(() => {})
        .then(async (): Promise<CommitResponse> => {
          const existing = seenCommitIds.get(payload.commitId);

          if (existing !== undefined) {
            // Re-persist the already-applied ops on this new leader in case the previous
            // leader crashed after broadcasting and before finishing durable storage flush.
            if (existing.ops.length > 0) {
              options.applyAuthoritativeOps(existing.ops, true);
            }
            await options.flushLocalPersistence?.();

            return {
              cohortSeq: existing.cohortSeq,
              epoch,
              ops: existing.ops,
            };
          }

          const ops: CrossTabCohortAuthoritativeOp[] = [];
          const stagedAuthoritative = new Map<
            DocId,
            {
              deleted: boolean;
              document?: EditorDocumentValue;
              summary?: DocSummary;
              version: number;
            }
          >();
          const readEffectiveDoc = async (docId: DocId) => {
            const staged = stagedAuthoritative.get(docId);

            if (staged !== undefined) return staged;
            const existingDoc = authoritativeDocs.get(docId);

            if (existingDoc !== undefined) return existingDoc;
            const local = await options.readLocalDoc(docId);

            if (local) {
              const seeded = {
                deleted: false,
                document: cloneJson(local.document),
                summary: local.summary,
                version: docVersions.get(docId) ?? 1,
              };

              stagedAuthoritative.set(docId, seeded);

              return seeded;
            }

            return null;
          };

          for (const docOp of payload.docs) {
            const current = await readEffectiveDoc(docOp.docId);

            // Never resurrect a doc that was deleted on an edit commit from a stale tab.
            if (current?.deleted && !docOp.isCreate) {
              ops.push({
                docId: docOp.docId,
                kind: 'delete',
                version: current.version,
              });
              continue;
            }

            let nextDoc = cloneJson(docOp.document);
            let nextSummary = docOp.summary;

            if (
              current &&
              !current.deleted &&
              current.document !== undefined &&
              current.version > docOp.baseVersion &&
              docOp.baseDoc !== undefined &&
              docOp.change !== undefined
            ) {
              const merged = rebaseOntoAuthoritative(
                docOp.docId,
                docOp.baseDoc,
                current.document,
                docOp.change,
                docOp.summary
              );

              nextDoc = merged.document;
              nextSummary = merged.summary;
            }
            const nextVersion = (current?.version ?? 0) + 1;

            stagedAuthoritative.set(docOp.docId, {
              deleted: false,
              document: nextDoc,
              summary: nextSummary,
              version: nextVersion,
            });
            ops.push({
              docId: docOp.docId,
              document: nextDoc,
              kind: 'upsert',
              summary: nextSummary,
              version: nextVersion,
            });
          }

          for (const delId of payload.deletes) {
            const current =
              stagedAuthoritative.get(delId) ?? authoritativeDocs.get(delId);
            const nextVersion = (current?.version ?? 0) + 1;

            stagedAuthoritative.set(delId, {
              deleted: true,
              version: nextVersion,
            });
            ops.push({
              docId: delId,
              kind: 'delete',
              version: nextVersion,
            });
          }

          for (const [docId, entry] of stagedAuthoritative) {
            authoritativeDocs.set(docId, entry);
          }

          cohortSeq += 1;
          seenCommitIds.set(payload.commitId, { cohortSeq, ops });
          while (seenCommitIds.size > MAX_SEEN_COMMIT_IDS) {
            const oldest = seenCommitIds.keys().next().value;

            if (oldest === undefined) break;
            seenCommitIds.delete(oldest);
          }

          const msg: CrossTabCohortDeltaMessage = {
            cohortSeq,
            commitId: payload.commitId,
            ops,
            originTabId: payload.originTabId,
          };

          ring.push(msg);
          if (ring.length > COHORT_RING_LIMIT) {
            ring.splice(0, ring.length - COHORT_RING_LIMIT);
          }
          // Apply locally on the leader first (marking persistence dirty) before broadcast + flush.
          applyOrderedBatch(epoch, msg);
          broadcastDelta(msg);
          await options.flushLocalPersistence?.();

          return { cohortSeq, epoch, ops };
        });

      commitQueue = run.then(
        () => undefined,
        () => undefined
      );

      return run;
    };

    const handleCatchup = async (
      req: CatchupRequest
    ): Promise<CatchupResponse> => {
      await commitQueue.catch(() => {});
      const firstRingSeq = ring[0]?.cohortSeq ?? cohortSeq + 1;

      if (
        req.sinceEpoch === epoch &&
        req.sinceSeq >= firstRingSeq - 1 &&
        req.sinceSeq <= cohortSeq
      ) {
        return {
          cohortSeq,
          deltas: ring.filter((entry) => entry.cohortSeq > req.sinceSeq),
          epoch,
          kind: 'deltas',
        };
      }

      const localDocs = await options.listLocalDocs();

      for (const item of localDocs) {
        if (!authoritativeDocs.has(item.docId)) {
          authoritativeDocs.set(item.docId, {
            deleted: false,
            document: cloneJson(item.document),
            summary: item.summary,
            version: docVersions.get(item.docId) ?? 1,
          });
        }
      }

      const docs: Array<
        Readonly<{
          docId: DocId;
          document: EditorDocumentValue;
          summary: DocSummary;
          version: number;
        }>
      > = [];
      const liveDocIds: DocId[] = [];

      for (const [docId, state] of authoritativeDocs) {
        if (state.deleted || !state.document || !state.summary) continue;
        liveDocIds.push(docId);
        docs.push({
          docId,
          document: cloneJson(state.document),
          summary: state.summary,
          version: state.version,
        });
      }

      return {
        cohortSeq,
        docs,
        epoch,
        kind: 'full',
        liveDocIds,
      };
    };

    return {
      handleCatchup,
      handleCommit,
      teardown: async () => {
        await commitQueue.catch(() => {});
        await options.flushLocalPersistence?.();
      },
    };
  };

  const failPendingSubRpcs = (
    code: 'closed' | 'leader-changed',
    msg: string
  ) => {
    for (const [reqId, pending] of [...pendingSubRpcs]) {
      pendingSubRpcs.delete(reqId);
      clearTimeout(pending.timer);
      pending.reject(new MultiTabCoordinatorError(code, msg));
    }
  };

  const sendSubRpc = <TRes>(
    method: 'catchup' | 'commit',
    payload: unknown
  ): Promise<TRes> => {
    if (destroyed) {
      return Promise.reject(
        new MultiTabCoordinatorError('closed', 'Workspace cohort closed.')
      );
    }
    if (subIsLeader && subAuthority) {
      return (
        method === 'commit'
          ? subAuthority.handleCommit(payload as CrossTabCohortCommitPayload)
          : subAuthority.handleCatchup(payload as CatchupRequest)
      ) as Promise<TRes>;
    }
    if (subIsLeader || subLeaderPeerId === null) {
      return Promise.reject(
        new MultiTabCoordinatorError(
          'leader-changed',
          'SharedWorker cohort sub-leader is electing.'
        )
      );
    }
    subReqCounter += 1;
    const reqId = `${coordinator.tabId}:sr:${subReqCounter}`;

    return new Promise<TRes>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingSubRpcs.delete(reqId);
        reject(
          new MultiTabCoordinatorError(
            'timeout',
            `SharedWorker cohort sub-RPC "${method}" timed out.`
          )
        );
      }, SUB_RPC_TIMEOUT_MS);

      const reqEpoch = subEpoch;

      pendingSubRpcs.set(reqId, {
        epoch: reqEpoch,
        reject,
        resolve: resolve as (v: unknown) => void,
        timer,
      });
      coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
        epoch: reqEpoch,
        kind: 'sub-rpc-req',
        method,
        payload,
        reqId,
        senderId: coordinator.tabId,
      });
    });
  };

  const stopSubAuthority = async (): Promise<void> => {
    subModeActive = false;
    subLeaderAbort?.abort();
    subLeaderAbort = null;
    const auth = subAuthority;

    subAuthority = null;
    subIsLeader = false;
    subLeaderPeerId = null;
    failPendingSubRpcs('leader-changed', 'Sub-authority stopped.');
    if (auth) {
      await auth.teardown().catch(() => {});
    }
    const rel = subLockRelease;

    subLockRelease = null;
    rel?.();
  };

  const startSubAuthorityElection = (): void => {
    if (destroyed || subModeActive) return;
    subModeActive = true;
    coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
      kind: 'sub-probe',
      senderId: coordinator.tabId,
    });
    const ac = new AbortController();

    subLeaderAbort = ac;
    void (async () => {
      const release = await internal.locks.hold(subLockName, ac.signal);

      if (!release) return;
      if (destroyed || !subModeActive || ac.signal.aborted) {
        release();

        return;
      }
      subLockRelease = release;
      subEpoch =
        Math.max(subEpoch, lastAppliedEpoch, coordinator.status().epoch) + 1;
      subIsLeader = true;
      const authority = await createCohortAuthority(subEpoch, (msg) => {
        if (!destroyed && subIsLeader) {
          coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
            epoch: subEpoch,
            kind: 'sub-delta',
            leaderId: coordinator.tabId,
            message: msg,
          });
        }
      });

      if (destroyed || !subModeActive || ac.signal.aborted) {
        await authority.teardown().catch(() => {});
        subIsLeader = false;
        if (subLockRelease === release) {
          subLockRelease = null;
          release();
        }

        return;
      }
      subAuthority = authority;
      coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
        epoch: subEpoch,
        kind: 'sub-ready',
        leaderId: coordinator.tabId,
      });
      if (pendingOutbox.length > 0) {
        void drainOutbox();
      }
    })();
  };

  const unsubSubBus = coordinator.subscribe<SubAuthorityEnvelope>(
    subBusTopic,
    (msg) => {
      if (destroyed || msg.source !== 'peer') return;
      const env = msg.payload;

      if (!env || typeof env !== 'object') return;
      if (env.kind === 'sub-probe') {
        if (subIsLeader && subAuthority) {
          coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
            epoch: subEpoch,
            kind: 'sub-ready',
            leaderId: coordinator.tabId,
          });
        }

        return;
      }
      if (env.kind === 'sub-ready') {
        subLeaderPeerId = env.leaderId;
        if (env.epoch > subEpoch) {
          subEpoch = env.epoch;
        }
        if (pendingOutbox.length > 0) {
          clearRetryTimer();
          retryDelayMs = 25;
          void drainOutbox();
        }
        void runCatchup();

        return;
      }
      if (env.kind === 'sub-delta') {
        subLeaderPeerId = env.leaderId;
        if (env.epoch > subEpoch) {
          subEpoch = env.epoch;
        }
        applyOrderedBatch(env.epoch, env.message);

        return;
      }
      if (env.kind === 'sub-rpc-req') {
        if (!subIsLeader || !subAuthority) return;
        const reqEpoch = subEpoch;

        if (env.epoch > 0 && env.epoch !== reqEpoch) {
          coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
            epoch: reqEpoch,
            errorCode: 'leader-changed',
            errorMessage: 'Cohort sub-RPC epoch mismatch.',
            kind: 'sub-rpc-res',
            ok: false,
            reqId: env.reqId,
            targetTabId: env.senderId,
          });

          return;
        }
        const handler =
          env.method === 'commit'
            ? subAuthority.handleCommit(
                env.payload as CrossTabCohortCommitPayload
              )
            : subAuthority.handleCatchup(env.payload as CatchupRequest);

        void handler.then(
          (result) => {
            if (destroyed) return;
            coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
              epoch: reqEpoch,
              kind: 'sub-rpc-res',
              ok: true,
              reqId: env.reqId,
              result,
              targetTabId: env.senderId,
            });
          },
          (error: unknown) => {
            if (destroyed) return;
            coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
              epoch: reqEpoch,
              errorCode:
                error instanceof MultiTabCoordinatorError
                  ? error.code
                  : 'rpc-error',
              errorMessage:
                error instanceof Error ? error.message : String(error),
              kind: 'sub-rpc-res',
              ok: false,
              reqId: env.reqId,
              targetTabId: env.senderId,
            });
          }
        );

        return;
      }
      if (env.kind === 'sub-rpc-res') {
        if (env.targetTabId !== coordinator.tabId) return;
        const pending = pendingSubRpcs.get(env.reqId);

        if (!pending) return;
        if (env.epoch < pending.epoch || env.epoch < subEpoch) {
          return;
        }
        pendingSubRpcs.delete(env.reqId);
        clearTimeout(pending.timer);
        if (env.ok) {
          pending.resolve(env.result);
        } else {
          pending.reject(
            new MultiTabCoordinatorError(
              (env.errorCode as MultiTabCoordinatorError['code']) ??
                'rpc-error',
              env.errorMessage ?? 'Cohort sub-RPC failed.'
            )
          );
        }
      }
    }
  );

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
      const res = subModeActive
        ? await sendSubRpc<CatchupResponse>('catchup', req)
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
          const res = subModeActive
            ? await sendSubRpc<CommitResponse>('commit', wirePayload)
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
            startSubAuthorityElection();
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
    const authority = await createCohortAuthority(ctx.epoch, (msg) => {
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
      void stopSubAuthority();
      rejectAllPending(
        new MultiTabCoordinatorError(
          'closed',
          'Coordinator closed before workspace commit persisted.'
        )
      );

      return;
    }
    if (status.mode === 'shared-worker' && !subModeActive) {
      startSubAuthorityElection();
    } else if (status.mode !== 'shared-worker' && subModeActive) {
      void stopSubAuthority();
    }
    if (
      !subModeActive &&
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
    startSubAuthorityElection();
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
      void stopSubAuthority();
      rejectAllPending(
        new MultiTabCoordinatorError(
          'closed',
          'Workspace destroyed before commit persisted.'
        )
      );
      unsubDelta();
      unsubSubBus();
      unsubStatus();
      unsubResume();
      unmountService();
    },
    flush: async () => {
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
      await options.flushLocalPersistence?.();
    },
    getAuthoritativeVersion: (docId) => docVersions.get(docId) ?? 0,
    isLeader: () => isEffectiveLeader(),
    submitCommit: (payload) => {
      if (destroyed) return;
      const docs = payload.docs ?? [];
      const deletes = payload.deletes ?? [];

      if (docs.length === 0 && deletes.length === 0) return;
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
