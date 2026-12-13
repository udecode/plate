import {
  DocumentChange,
  type DocumentChangeJson,
  documentChangeBetween,
  rebaseDocumentChange,
} from '../../core/change/document-change';
import { cloneJson, jsonEqual } from '../../core/change/json';
import { gridSchemaSpecOf } from '../../core/change/v4/grid';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { schemaSetValuedResolver } from '../../core/schema-compiler';
import { applyDocumentChange } from '../../core/transaction-step';
import { REMOTE_UPDATE } from '../../core/update-policy';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import { SYNC_REBASE } from '../../sync/wire/protocol';
import type { DocId, DocSummary } from '../types';
import type {
  CohortRebaseContext,
  CrossTabCohortAuthoritativeOp,
} from '../workspace-host';

const COHORT_RING_LIMIT = 256;
export const MAX_SEEN_COMMIT_IDS = 2048;

export type CrossTabCohortWireCommitDoc = Readonly<{
  baseDoc?: EditorDocumentValue;
  baseVersion: number;
  change?: DocumentChangeJson;
  docId: DocId;
  document: EditorDocumentValue;
  isCreate?: boolean;
  summary: DocSummary;
}>;

export type CrossTabCohortCommitPayload = Readonly<{
  commitId: string;
  deletes: readonly DocId[];
  docs: readonly CrossTabCohortWireCommitDoc[];
  originTabId: string;
}>;

export type CrossTabCohortDeltaMessage = Readonly<{
  cohortSeq: number;
  commitId: string;
  ops: readonly CrossTabCohortAuthoritativeOp[];
  originTabId: string;
}>;

export type CommitResponse = Readonly<{
  cohortSeq: number;
  epoch: number;
  ops: readonly CrossTabCohortAuthoritativeOp[];
}>;

export type CatchupRequest = Readonly<{
  sinceEpoch: number;
  sinceSeq: number;
}>;

export type CatchupResponse =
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

export interface CohortAuthorityInstance {
  handleCatchup: (req: CatchupRequest) => Promise<CatchupResponse>;
  handleCommit: (
    payload: CrossTabCohortCommitPayload
  ) => Promise<CommitResponse>;
  teardown: () => Promise<void>;
}

export const createCohortAuthority = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(params: {
  appliedCommitIds: ReadonlyMap<
    string,
    readonly CrossTabCohortAuthoritativeOp[]
  >;
  applyAuthoritativeOps: (
    ops: readonly CrossTabCohortAuthoritativeOp[],
    persistOnThisTab: boolean,
    rebaseContext?: CohortRebaseContext
  ) => void;
  applyOrderedBatch: (epoch: number, batch: CrossTabCohortDeltaMessage) => void;
  broadcastDelta: (msg: CrossTabCohortDeltaMessage) => void;
  computeSummary: (
    docId: DocId,
    document: EditorDocumentValue,
    fallback: DocSummary
  ) => DocSummary;
  createScratchEditor: (
    docId: DocId,
    initialValue: EditorDocumentValue
  ) => TEditor;
  docVersions: Map<DocId, number>;
  epoch: number;
  flushLocalPersistence?: () => Promise<void>;
  getAuthoritativeDoc: (docId: DocId) => EditorDocumentValue | undefined;
  hasPendingCreateId: (docId: DocId) => boolean;
  isDestroyed: () => boolean;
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
  readLocalDoc: (docId: DocId) => Promise<Readonly<{
    document: EditorDocumentValue;
    summary: DocSummary;
  }> | null>;
}): Promise<CohortAuthorityInstance> => {
  const {
    appliedCommitIds,
    applyAuthoritativeOps,
    applyOrderedBatch,
    broadcastDelta,
    computeSummary,
    createScratchEditor,
    docVersions,
    epoch,
    flushLocalPersistence,
    getAuthoritativeDoc,
    hasPendingCreateId,
    isDestroyed,
    listLocalDocIds,
    listLocalDocs,
    loadPersistedBaseline,
    readLocalDoc,
  } = params;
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
  if (loadPersistedBaseline) {
    const persisted = await loadPersistedBaseline().catch(() => null);

    if (persisted !== null && !isDestroyed()) {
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
        const localAuth = getAuthoritativeDoc(item.docId);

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
      for (const localId of listLocalDocIds()) {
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
        applyAuthoritativeOps(reconcileOps, false);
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
    const scratch = createScratchEditor(docId, cloneJson(authoritativeDoc));
    const ed = scratch as unknown as Editor;

    try {
      const compiled = getCompiledEditorSchema(ed);
      const isSetValued = schemaSetValuedResolver(compiled);
      const gridSpec = gridSchemaSpecOf(compiled);
      const accepted = documentChangeBetween(baseDoc, authoritativeDoc, {
        isSetValued,
      });
      const incoming = DocumentChange.fromJSON(incomingChangeJson);
      const rebased = rebaseDocumentChange(accepted, incoming, baseDoc, {
        ...SYNC_REBASE,
        gridSpec,
        isSetValued,
      });

      if (rebased.kind === 'pair' && !rebased.b.empty) {
        ed.update(REMOTE_UPDATE, () => {
          applyDocumentChange(ed, rebased.b);
        });
      }
      const mergedDoc = cloneJson(ed.read.value());
      const mergedSummary = computeSummary(docId, mergedDoc, fallbackSummary);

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
            applyAuthoritativeOps(existing.ops, true);
          }
          await flushLocalPersistence?.();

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
          const local = await readLocalDoc(docId);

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
        await flushLocalPersistence?.();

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

    const localDocs = await listLocalDocs();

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
      await flushLocalPersistence?.();
    },
  };
};
