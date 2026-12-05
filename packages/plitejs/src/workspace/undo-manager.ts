import { canonicalDocumentDigest } from '../core/canonical-digest';
import {
  deduplicateRestoredSteps,
  evaluateStepLiveness,
} from '../core/causal/step-closure';
import {
  type DocumentChange,
  documentChangeBetween,
} from '../core/change/document-change';
import { cloneJson } from '../core/change/json';
import type { DocumentSetPropertyResolver } from '../core/change/root-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { applyV4Steps } from '../core/change/v4/apply';
import { extractV4Between } from '../core/change/v4/extract';
import { rebaseV4Changes } from '../core/change/v4/rebase';
import type { V4Step } from '../core/change/v4/types';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from '../core/editor-runtime';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { schemaSetValuedResolver } from '../core/schema-compiler/properties';
import type {
  AnyEditor,
  Editor,
  EditorDocumentValue,
  HistoryMissingParentPolicy,
  HistoryReplayOptions,
  HistoryRevertOptions,
  HistoryScopeFilter,
} from '../interfaces/editor';
import type {
  DocId,
  DocSummaryInput,
  Workspace,
  WorkspaceUndoEntrySummary,
  WorkspaceUndoManager,
  WorkspaceUndoManagerOptions,
  WorkspaceUndoResult,
  WorkspaceUndoRevertTarget,
} from './types';
import {
  getWorkspaceUndoHost,
  type WorkspaceRecordedCohort,
} from './undo-host';

type MutableDocRecord = {
  afterDoc: EditorDocumentValue;
  beforeDoc: EditorDocumentValue;
  docId: DocId;
  incarnation: number;
};

type MutableCreatedRecord = {
  afterDoc: EditorDocumentValue;
  baseSummaryMeta?: DocSummaryInput;
  docId: DocId;
  incarnation: number;
};

type MutableDeletedRecord = {
  baseSummaryMeta?: DocSummaryInput;
  beforeDoc: EditorDocumentValue | null;
  beforeDocPromise?: Promise<EditorDocumentValue | null>;
  docId: DocId;
  incarnation: number;
};

type StoredCohortEntry = {
  author?: string;
  created: MutableCreatedRecord[];
  deleted: MutableDeletedRecord[];
  id: string;
  modified: MutableDocRecord[];
  origin?: string;
  timestamp: number;
  txid: string;
};

const DEFAULT_MAX_DEPTH = 100;

const matchesScope = (
  entry: Readonly<{ author?: string; origin?: string }>,
  filter: HistoryScopeFilter | undefined
): boolean => {
  if (!filter) return true;
  if (
    filter.authors !== undefined &&
    (entry.author === undefined || !filter.authors.includes(entry.author))
  ) {
    return false;
  }
  if (
    filter.origins !== undefined &&
    (entry.origin === undefined || !filter.origins.includes(entry.origin))
  ) {
    return false;
  }
  if (
    filter.ignoredOrigins !== undefined &&
    entry.origin !== undefined &&
    filter.ignoredOrigins.includes(entry.origin)
  ) {
    return false;
  }

  return true;
};

const sameEntryScope = (
  a: Readonly<{ author?: string; origin?: string }>,
  b: Readonly<{ author?: string; origin?: string }>
): boolean => a.author === b.author && a.origin === b.origin;

const entryDocIds = (entry: StoredCohortEntry): readonly DocId[] => {
  const seen = new Set<DocId>();

  for (const mod of entry.modified) seen.add(mod.docId);
  for (const created of entry.created) seen.add(created.docId);
  for (const deleted of entry.deleted) seen.add(deleted.docId);

  return Object.freeze([...seen]);
};

const summarizeEntry = (entry: StoredCohortEntry): WorkspaceUndoEntrySummary =>
  Object.freeze({
    ...(entry.author !== undefined ? { author: entry.author } : {}),
    createdDocs: Object.freeze(entry.created.map((item) => item.docId)),
    deletedDocs: Object.freeze(entry.deleted.map((item) => item.docId)),
    docIds: entryDocIds(entry),
    id: entry.id,
    ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
    timestamp: entry.timestamp,
    txid: entry.txid,
  });

const computeRebasedDocChange = (
  fromDoc: EditorDocumentValue,
  toDoc: EditorDocumentValue,
  currentDoc: EditorDocumentValue,
  isSetValued: DocumentSetPropertyResolver,
  mode: HistoryMissingParentPolicy
):
  | Readonly<{ change: DocumentChange; ok: true }>
  | Readonly<{
      missingParents?: readonly string[];
      ok: false;
      reason: string;
    }> => {
  if (
    canonicalDocumentDigest(currentDoc) === canonicalDocumentDigest(fromDoc)
  ) {
    return {
      change: documentChangeBetween(currentDoc, toDoc, { isSetValued }),
      ok: true,
    };
  }

  let concurrentSteps;
  let targetSteps;

  try {
    concurrentSteps = extractV4Between(fromDoc, currentDoc, { isSetValued });
    targetSteps = extractV4Between(fromDoc, toDoc, { isSetValued });
  } catch {
    return { ok: false, reason: 'rebase-extract-failed' };
  }

  const rebased = rebaseV4Changes(fromDoc, concurrentSteps, targetSteps, {
    computeAfter: false,
    deduplicateEqualRestores: true,
    insertTieBreak: 'a',
  });

  if (!rebased.ok) {
    const liveness = evaluateStepLiveness(currentDoc, targetSteps, mode);

    if (mode === 'block' || !liveness.ok) {
      return {
        ...(liveness.missingParents.length > 0
          ? { missingParents: liveness.missingParents }
          : {}),
        ok: false,
        reason:
          liveness.missingParents.length > 0
            ? 'missing-parent'
            : rebased.reason,
      };
    }

    if (liveness.appliedSteps.length === 0) {
      return {
        change: documentChangeBetween(currentDoc, currentDoc, { isSetValued }),
        ok: true,
      };
    }

    // Re-rebase surviving live steps across `concurrentSteps` so text offsets
    // and sibling positions stay exact after concurrent edits.
    const survivingRebase = rebaseV4Changes(
      fromDoc,
      concurrentSteps,
      liveness.appliedSteps,
      {
        computeAfter: false,
        deduplicateEqualRestores: true,
        insertTieBreak: 'a',
      }
    );
    let rebasedSurviving: V4Step[];

    if (survivingRebase.ok) {
      rebasedSurviving = [...survivingRebase.bPrime];
    } else {
      rebasedSurviving = [];
      for (const singleStep of liveness.appliedSteps) {
        const singleRes = rebaseV4Changes(
          fromDoc,
          concurrentSteps,
          [singleStep],
          {
            computeAfter: false,
            deduplicateEqualRestores: true,
            insertTieBreak: 'a',
          }
        );

        if (singleRes.ok) {
          rebasedSurviving.push(...singleRes.bPrime);
        } else {
          return { ok: false, reason: singleRes.reason };
        }
      }
    }

    const deduped = deduplicateRestoredSteps(currentDoc, rebasedSurviving);

    if (!deduped.ok) {
      return { ok: false, reason: deduped.reason };
    }
    if (deduped.steps.length === 0) {
      return {
        change: documentChangeBetween(currentDoc, currentDoc, { isSetValued }),
        ok: true,
      };
    }

    try {
      const nextDoc = applyV4Steps(currentDoc, deduped.steps);

      return {
        change: documentChangeBetween(currentDoc, nextDoc, { isSetValued }),
        ok: true,
      };
    } catch {
      return { ok: false, reason: rebased.reason };
    }
  }

  const liveness = evaluateStepLiveness(currentDoc, rebased.bPrime, mode);

  if (
    !liveness.ok ||
    (mode === 'block' && liveness.missingParents.length > 0)
  ) {
    return {
      missingParents: liveness.missingParents,
      ok: false,
      reason: 'missing-parent',
    };
  }

  const deduped = deduplicateRestoredSteps(currentDoc, liveness.appliedSteps);

  if (!deduped.ok) {
    return { ok: false, reason: deduped.reason };
  }
  if (deduped.steps.length === 0) {
    return {
      change: documentChangeBetween(currentDoc, currentDoc, { isSetValued }),
      ok: true,
    };
  }

  try {
    const nextDoc = applyV4Steps(
      currentDoc as JsonEditorValue,
      deduped.steps
    ) as EditorDocumentValue;

    return {
      change: documentChangeBetween(currentDoc, nextDoc, { isSetValued }),
      ok: true,
    };
  } catch {
    return { ok: false, reason: 'apply-failed' };
  }
};

/**
 * Creates a cross-document atomic undo, redo, and selective revert manager
 * over a `#6 Workspace`. Captures multi-document `WorkspaceBranch.merge()` and
 * `workspace.transaction()` cohorts, suppresses duplicate per-document
 * `HistoryPlugin` recording for tracked cohorts, fences doc IDs by monotonic
 * incarnation, hydrates evicted docs during replay, and settles every replay
 * atomically via `WorkspaceBranch`.
 */
export const createWorkspaceUndoManager = <
  TEditor extends EditorRuntimeCarrier = AnyEditor,
>(
  workspace: Workspace<TEditor>,
  options: WorkspaceUndoManagerOptions = {}
): WorkspaceUndoManager => {
  const host = getWorkspaceUndoHost(workspace);

  if (!host) {
    throw new Error(
      'createWorkspaceUndoManager requires a Workspace created by createWorkspace or openWorkspace.'
    );
  }

  const maxDepth =
    options.maxDepth === undefined
      ? DEFAULT_MAX_DEPTH
      : Math.max(1, Math.floor(options.maxDepth));
  const mergeWindowMs = options.mergeWindowMs ?? 0;

  if (
    typeof mergeWindowMs !== 'number' ||
    !Number.isFinite(mergeWindowMs) ||
    mergeWindowMs < 0
  ) {
    throw new RangeError(
      `Expected non-negative finite mergeWindowMs, received ${String(mergeWindowMs)}.`
    );
  }
  const defaultMissingParent: HistoryMissingParentPolicy =
    options.onMissingParent ?? 'block';
  const trackedDocsSet = options.trackedDocs
    ? new Set<DocId>(options.trackedDocs)
    : null;
  const trackedAuthorsSet = options.trackedAuthors
    ? new Set<string>(options.trackedAuthors)
    : null;
  const trackedOriginsSet = options.trackedOrigins
    ? new Set<string>(options.trackedOrigins)
    : null;
  const ignoredOriginsSet = options.ignoredOrigins
    ? new Set<string>(options.ignoredOrigins)
    : null;

  const isTrackedCohort = (
    meta: Readonly<{
      author?: string;
      docIds: readonly DocId[];
      origin?: string;
    }>
  ): boolean => {
    if (
      trackedDocsSet !== null &&
      !meta.docIds.some((docId) => trackedDocsSet.has(docId))
    ) {
      return false;
    }
    if (
      trackedAuthorsSet !== null &&
      (meta.author === undefined || !trackedAuthorsSet.has(meta.author))
    ) {
      return false;
    }
    if (
      trackedOriginsSet !== null &&
      (meta.origin === undefined || !trackedOriginsSet.has(meta.origin))
    ) {
      return false;
    }
    if (
      ignoredOriginsSet !== null &&
      meta.origin !== undefined &&
      ignoredOriginsSet.has(meta.origin)
    ) {
      return false;
    }

    return true;
  };

  const replayToken = Symbol('workspace-undo-replay');
  const listeners = new Set<() => void>();
  const undoStack: StoredCohortEntry[] = [];
  const redoStack: StoredCohortEntry[] = [];
  let entrySeq = 0;
  let replaySeq = 0;
  let clearEpoch = 0;
  let inFlight = false;
  let destroyed = false;

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors from undo state transitions.
      }
    }
  };

  const mintEntryId = (): string => {
    entrySeq += 1;

    return `wundo-${entrySeq}`;
  };

  const mintReplayTxId = (prefix: string): string => {
    replaySeq += 1;

    return `${prefix}-${replaySeq}`;
  };

  const onCohort = (cohort: WorkspaceRecordedCohort): void => {
    if (destroyed || cohort.replayToken === replayToken) return;

    const allDocIds: DocId[] = [
      ...cohort.modified.map((item) => item.docId),
      ...cohort.created.map((item) => item.docId),
      ...cohort.deleted.map((item) => item.docId),
    ];

    if (
      allDocIds.length === 0 ||
      !isTrackedCohort({
        author: cohort.author,
        docIds: allDocIds,
        origin: cohort.origin,
      })
    ) {
      return;
    }

    const entry: StoredCohortEntry = {
      ...(cohort.author !== undefined ? { author: cohort.author } : {}),
      created: cohort.created.map((item) => ({
        afterDoc: cloneJson(item.afterDoc),
        ...(item.baseSummaryMeta !== undefined
          ? { baseSummaryMeta: item.baseSummaryMeta }
          : {}),
        docId: item.docId,
        incarnation: item.incarnation,
      })),
      deleted: cohort.deleted.map((item) => {
        const record: MutableDeletedRecord = {
          ...(item.baseSummaryMeta !== undefined
            ? { baseSummaryMeta: item.baseSummaryMeta }
            : {}),
          beforeDoc: item.beforeDoc ? cloneJson(item.beforeDoc) : null,
          ...(item.beforeDoc === null && item.beforeDocPromise !== undefined
            ? { beforeDocPromise: item.beforeDocPromise }
            : {}),
          docId: item.docId,
          incarnation: item.incarnation,
        };

        if (record.beforeDoc === null && record.beforeDocPromise) {
          void record.beforeDocPromise.then((doc) => {
            if (doc !== null && record.beforeDoc === null) {
              record.beforeDoc = cloneJson(doc);
            }
            record.beforeDocPromise = undefined;
          });
        }

        return record;
      }),
      id: mintEntryId(),
      modified: cohort.modified.map((item) => ({
        afterDoc: cloneJson(item.afterDoc),
        beforeDoc: cloneJson(item.beforeDoc),
        docId: item.docId,
        incarnation: item.incarnation,
      })),
      ...(cohort.origin !== undefined ? { origin: cohort.origin } : {}),
      timestamp: cohort.timestamp,
      txid: cohort.txid,
    };

    const top = undoStack.at(-1);
    const topModifiedByDocId =
      top && mergeWindowMs > 0
        ? new Map(top.modified.map((item) => [item.docId, item]))
        : null;
    const canCoalesce =
      topModifiedByDocId !== null &&
      top !== undefined &&
      top.created.length === 0 &&
      top.deleted.length === 0 &&
      entry.created.length === 0 &&
      entry.deleted.length === 0 &&
      entry.modified.length > 0 &&
      top.modified.length === entry.modified.length &&
      sameEntryScope(top, entry) &&
      entry.timestamp - top.timestamp >= 0 &&
      entry.timestamp - top.timestamp <= mergeWindowMs &&
      entry.modified.every((nextDoc) => {
        const prevDoc = topModifiedByDocId.get(nextDoc.docId);

        return (
          prevDoc !== undefined &&
          prevDoc.incarnation === nextDoc.incarnation &&
          canonicalDocumentDigest(prevDoc.afterDoc) ===
            canonicalDocumentDigest(nextDoc.beforeDoc)
        );
      });

    if (canCoalesce && top && topModifiedByDocId) {
      for (const nextDoc of entry.modified) {
        const prevDoc = topModifiedByDocId.get(nextDoc.docId);

        if (prevDoc) {
          prevDoc.afterDoc = nextDoc.afterDoc;
        }
      }
      top.timestamp = entry.timestamp;
      top.txid = entry.txid;
    } else {
      undoStack.push(entry);
      while (undoStack.length > maxDepth) {
        undoStack.shift();
      }
    }

    // Clear only redos sharing the same attribution scope so foreign redos survive.
    for (let i = redoStack.length - 1; i >= 0; i -= 1) {
      if (sameEntryScope(redoStack[i], entry)) {
        redoStack.splice(i, 1);
      }
    }

    notify();
  };

  const stopTracker = host.registerTracker(isTrackedCohort);
  const stopCohortSub = host.subscribeCohorts(onCohort);

  const listEntries = (
    branch: 'redo' | 'undo' = 'undo',
    filter?: HistoryScopeFilter
  ): readonly WorkspaceUndoEntrySummary[] => {
    const stack = branch === 'redo' ? redoStack : undoStack;
    const out: WorkspaceUndoEntrySummary[] = [];

    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const entry = stack[i];

      if (matchesScope(entry, filter)) {
        out.push(summarizeEntry(entry));
      }
    }

    return Object.freeze(out);
  };

  const remapIncarnationAcrossStacks = (
    docId: DocId,
    oldIncarnation: number,
    newIncarnation: number
  ): void => {
    if (oldIncarnation === newIncarnation) return;
    for (const stack of [undoStack, redoStack]) {
      for (const stackEntry of stack) {
        for (const mod of stackEntry.modified) {
          if (mod.docId === docId && mod.incarnation === oldIncarnation) {
            (mod as { incarnation: number }).incarnation = newIncarnation;
          }
        }
        for (const created of stackEntry.created) {
          if (
            created.docId === docId &&
            created.incarnation === oldIncarnation
          ) {
            created.incarnation = newIncarnation;
          }
        }
        for (const deleted of stackEntry.deleted) {
          if (
            deleted.docId === docId &&
            deleted.incarnation === oldIncarnation
          ) {
            deleted.incarnation = newIncarnation;
          }
        }
      }
    }
  };

  const executeEntries = async (
    direction: 'redo' | 'undo',
    targetEntries: readonly StoredCohortEntry[],
    mode: HistoryMissingParentPolicy,
    meta: Readonly<{ author?: string; origin: string; txid: string }>,
    startClearEpoch: number
  ): Promise<
    | Readonly<{
        appliedModDocs: ReadonlyMap<
          string,
          Readonly<{
            afterDoc: EditorDocumentValue;
            beforeDoc: EditorDocumentValue;
          }>
        >;
        createdLiveSnapshots: ReadonlyMap<DocId, EditorDocumentValue>;
        deletedLiveSnapshots: ReadonlyMap<DocId, EditorDocumentValue>;
        docIds: readonly DocId[];
        status: 'applied';
      }>
    | Readonly<{
        blockedDocs: ReadonlyArray<
          Readonly<{
            docId: DocId;
            missingParents?: readonly string[];
            reason: string;
          }>
        >;
        status: 'blocked';
      }>
    | Readonly<{ status: 'failed' }>
  > => {
    if (direction === 'undo') {
      for (const entry of targetEntries) {
        for (const deleted of entry.deleted) {
          if (deleted.beforeDoc === null && deleted.beforeDocPromise) {
            const loaded = await deleted.beforeDocPromise;

            if (loaded !== null && deleted.beforeDoc === null) {
              deleted.beforeDoc = cloneJson(loaded);
            }
            deleted.beforeDocPromise = undefined;
            if (
              destroyed ||
              !host.isAlive() ||
              clearEpoch !== startClearEpoch
            ) {
              return Object.freeze({ status: 'failed' });
            }
          }
        }
      }
    }

    const blockedDocs: Array<
      Readonly<{
        docId: DocId;
        missingParents?: readonly string[];
        reason: string;
      }>
    > = [];
    const affectedDocs = new Set<DocId>();
    const expectedLiveIncarnations = new Map<DocId, number>();
    const expectedAbsentDocs = new Set<DocId>();

    // Simulate doc existence & incarnation lineage across `targetEntries` in
    // execution order so a batch that restores a doc and then undoes earlier
    // edits on it passes preflight cleanly.
    const simState = new Map<DocId, { exists: boolean; incarnation: number }>();
    const getSim = (docId: DocId) => {
      let st = simState.get(docId);

      if (!st) {
        const exists = host.hasDoc(docId);

        st = { exists, incarnation: exists ? host.getIncarnation(docId) : -1 };
        simState.set(docId, st);
      }

      return st;
    };

    for (const entry of targetEntries) {
      if (direction === 'undo') {
        for (const deleted of entry.deleted) {
          affectedDocs.add(deleted.docId);
          const st = getSim(deleted.docId);

          if (st.exists) {
            blockedDocs.push(
              Object.freeze({ docId: deleted.docId, reason: 'doc-exists' })
            );
          } else if (deleted.beforeDoc === null) {
            blockedDocs.push(
              Object.freeze({
                docId: deleted.docId,
                reason: 'missing-snapshot',
              })
            );
          } else {
            if (!expectedLiveIncarnations.has(deleted.docId)) {
              expectedAbsentDocs.add(deleted.docId);
            }
            st.exists = true;
            st.incarnation = deleted.incarnation;
          }
        }
      }

      for (const mod of entry.modified) {
        affectedDocs.add(mod.docId);
        const st = getSim(mod.docId);

        if (!st.exists) {
          blockedDocs.push(
            Object.freeze({ docId: mod.docId, reason: 'doc-deleted' })
          );
        } else if (st.incarnation !== mod.incarnation) {
          blockedDocs.push(
            Object.freeze({
              docId: mod.docId,
              reason: 'incarnation-mismatch',
            })
          );
        } else if (
          !expectedAbsentDocs.has(mod.docId) &&
          !expectedLiveIncarnations.has(mod.docId)
        ) {
          expectedLiveIncarnations.set(mod.docId, mod.incarnation);
        }
      }

      if (direction === 'undo') {
        for (const created of entry.created) {
          affectedDocs.add(created.docId);
          const st = getSim(created.docId);

          if (!st.exists) {
            blockedDocs.push(
              Object.freeze({ docId: created.docId, reason: 'doc-deleted' })
            );
          } else if (st.incarnation !== created.incarnation) {
            blockedDocs.push(
              Object.freeze({
                docId: created.docId,
                reason: 'incarnation-mismatch',
              })
            );
          } else {
            if (
              !expectedAbsentDocs.has(created.docId) &&
              !expectedLiveIncarnations.has(created.docId)
            ) {
              expectedLiveIncarnations.set(created.docId, created.incarnation);
            }
            st.exists = false;
          }
        }
      } else {
        for (const created of entry.created) {
          affectedDocs.add(created.docId);
          const st = getSim(created.docId);

          if (st.exists) {
            blockedDocs.push(
              Object.freeze({ docId: created.docId, reason: 'doc-exists' })
            );
          } else {
            if (!expectedLiveIncarnations.has(created.docId)) {
              expectedAbsentDocs.add(created.docId);
            }
            st.exists = true;
            st.incarnation = created.incarnation;
          }
        }
        for (const deleted of entry.deleted) {
          affectedDocs.add(deleted.docId);
          const st = getSim(deleted.docId);

          if (!st.exists) {
            blockedDocs.push(
              Object.freeze({ docId: deleted.docId, reason: 'doc-deleted' })
            );
          } else if (st.incarnation !== deleted.incarnation) {
            blockedDocs.push(
              Object.freeze({
                docId: deleted.docId,
                reason: 'incarnation-mismatch',
              })
            );
          } else {
            if (
              !expectedAbsentDocs.has(deleted.docId) &&
              !expectedLiveIncarnations.has(deleted.docId)
            ) {
              expectedLiveIncarnations.set(deleted.docId, deleted.incarnation);
            }
            st.exists = false;
          }
        }
      }
    }

    if (blockedDocs.length > 0) {
      return Object.freeze({
        blockedDocs: Object.freeze(blockedDocs),
        status: 'blocked',
      });
    }

    const verifyLiveFences = (): Readonly<{
      blockedDocs: ReadonlyArray<Readonly<{ docId: DocId; reason: string }>>;
      status: 'blocked';
    }> | null => {
      const fenceBlocks: Array<Readonly<{ docId: DocId; reason: string }>> = [];

      for (const [docId, expectedInc] of expectedLiveIncarnations) {
        if (!host.hasDoc(docId)) {
          fenceBlocks.push(Object.freeze({ docId, reason: 'doc-deleted' }));
        } else if (host.getIncarnation(docId) !== expectedInc) {
          fenceBlocks.push(
            Object.freeze({ docId, reason: 'incarnation-mismatch' })
          );
        }
      }
      for (const docId of expectedAbsentDocs) {
        if (host.hasDoc(docId)) {
          fenceBlocks.push(Object.freeze({ docId, reason: 'doc-exists' }));
        }
      }

      return fenceBlocks.length > 0
        ? Object.freeze({
            blockedDocs: Object.freeze(fenceBlocks),
            status: 'blocked',
          })
        : null;
    };

    const wb = workspace.branch();
    const createdLiveSnapshots = new Map<DocId, EditorDocumentValue>();
    const deletedLiveSnapshots = new Map<DocId, EditorDocumentValue>();
    const appliedModDocs = new Map<
      string,
      Readonly<{
        afterDoc: EditorDocumentValue;
        beforeDoc: EditorDocumentValue;
      }>
    >();
    const createdInBranch = new Set<DocId>();

    try {
      for (const entry of targetEntries) {
        if (direction === 'undo') {
          for (const deleted of entry.deleted) {
            if (deleted.beforeDoc !== null) {
              wb.create({
                id: deleted.docId,
                initialValue: cloneJson(deleted.beforeDoc),
                ...(deleted.baseSummaryMeta !== undefined
                  ? { summary: deleted.baseSummaryMeta }
                  : {}),
              });
              createdInBranch.add(deleted.docId);
            }
          }
        }

        for (const mod of entry.modified) {
          const staged = createdInBranch.has(mod.docId)
            ? wb.doc(mod.docId)
            : await wb.open(mod.docId);

          if (destroyed || !host.isAlive() || clearEpoch !== startClearEpoch) {
            return Object.freeze({ status: 'failed' });
          }
          const postAwaitFence = verifyLiveFences();

          if (postAwaitFence) return postAwaitFence;

          const stagedEditor = staged as unknown as Editor;
          const currentDoc = cloneJson(stagedEditor.read.value());
          const compiled = getCompiledEditorSchema(
            getEditorRuntimeOwner(stagedEditor)
          );
          const isSetValued = schemaSetValuedResolver(compiled);
          const fromDoc = direction === 'undo' ? mod.afterDoc : mod.beforeDoc;
          const toDoc = direction === 'undo' ? mod.beforeDoc : mod.afterDoc;
          const rebased = computeRebasedDocChange(
            fromDoc,
            toDoc,
            currentDoc,
            isSetValued,
            mode
          );

          if (!rebased.ok) {
            blockedDocs.push(
              Object.freeze({
                docId: mod.docId,
                ...(rebased.missingParents !== undefined
                  ? { missingParents: rebased.missingParents }
                  : {}),
                reason: rebased.reason,
              })
            );
            continue;
          }

          if (!rebased.change.empty) {
            stagedEditor.update((tx) => {
              tx.changes.apply(rebased.change);
            });
          }
          const nextDoc = cloneJson(stagedEditor.read.value());

          appliedModDocs.set(
            `${entry.id}:${mod.docId}`,
            direction === 'undo'
              ? { afterDoc: currentDoc, beforeDoc: nextDoc }
              : { afterDoc: nextDoc, beforeDoc: currentDoc }
          );
        }

        if (direction === 'undo') {
          for (const created of entry.created) {
            if (!createdInBranch.has(created.docId)) {
              const staged = await wb.open(created.docId);

              if (
                destroyed ||
                !host.isAlive() ||
                clearEpoch !== startClearEpoch
              ) {
                return Object.freeze({ status: 'failed' });
              }
              const postAwaitFence = verifyLiveFences();

              if (postAwaitFence) return postAwaitFence;
              createdLiveSnapshots.set(
                created.docId,
                cloneJson((staged as unknown as Editor).read.value())
              );
            } else {
              createdLiveSnapshots.set(
                created.docId,
                cloneJson(
                  (wb.doc(created.docId) as unknown as Editor).read.value()
                )
              );
            }
            wb.delete(created.docId);
            createdInBranch.delete(created.docId);
          }
        } else {
          for (const created of entry.created) {
            wb.create({
              id: created.docId,
              initialValue: cloneJson(created.afterDoc),
              ...(created.baseSummaryMeta !== undefined
                ? { summary: created.baseSummaryMeta }
                : {}),
            });
            createdInBranch.add(created.docId);
          }
          for (const deleted of entry.deleted) {
            if (!createdInBranch.has(deleted.docId)) {
              const staged = await wb.open(deleted.docId);

              if (
                destroyed ||
                !host.isAlive() ||
                clearEpoch !== startClearEpoch
              ) {
                return Object.freeze({ status: 'failed' });
              }
              const postAwaitFence = verifyLiveFences();

              if (postAwaitFence) return postAwaitFence;
              deletedLiveSnapshots.set(
                deleted.docId,
                cloneJson((staged as unknown as Editor).read.value())
              );
            } else {
              deletedLiveSnapshots.set(
                deleted.docId,
                cloneJson(
                  (wb.doc(deleted.docId) as unknown as Editor).read.value()
                )
              );
            }
            wb.delete(deleted.docId);
            createdInBranch.delete(deleted.docId);
          }
        }
      }

      if (blockedDocs.length > 0) {
        return Object.freeze({
          blockedDocs: Object.freeze(blockedDocs),
          status: 'blocked',
        });
      }

      if (destroyed || !host.isAlive() || clearEpoch !== startClearEpoch) {
        return Object.freeze({ status: 'failed' });
      }
      const preMergeFence = verifyLiveFences();

      if (preMergeFence) return preMergeFence;

      const mergeResult = host.mergeWithInternalOptions(
        wb,
        {
          ...(meta.author !== undefined ? { author: meta.author } : {}),
          origin: meta.origin,
          txid: meta.txid,
        },
        {
          replayToken,
          skipPerDocHistory: true,
        }
      );

      if (mergeResult.status === 'conflict') {
        return Object.freeze({
          blockedDocs: Object.freeze(
            mergeResult.conflicts.map((conflict) =>
              Object.freeze({
                docId: conflict.docId,
                reason: conflict.kind,
              })
            )
          ),
          status: 'blocked',
        });
      }
      if (mergeResult.status === 'blocked') {
        const blockedDocId = mergeResult.docId ?? [...affectedDocs][0];

        return Object.freeze({
          blockedDocs: Object.freeze(
            blockedDocId
              ? [
                  Object.freeze({
                    docId: blockedDocId,
                    reason: mergeResult.reason,
                  }),
                ]
              : []
          ),
          status: 'blocked',
        });
      }

      return Object.freeze({
        appliedModDocs,
        createdLiveSnapshots,
        deletedLiveSnapshots,
        docIds: Object.freeze([...affectedDocs]),
        status: 'applied',
      });
    } catch {
      return Object.freeze({ status: 'failed' });
    } finally {
      wb.destroy();
    }
  };

  const replaySingle = async (
    direction: 'redo' | 'undo',
    replayOptions?: HistoryReplayOptions
  ): Promise<WorkspaceUndoResult> => {
    if (destroyed || !host.isAlive()) {
      return Object.freeze({ status: 'failed' });
    }
    if (inFlight) {
      return Object.freeze({ status: 'busy' });
    }

    const sourceStack = direction === 'undo' ? undoStack : redoStack;
    const destStack = direction === 'undo' ? redoStack : undoStack;
    let targetIndex = -1;

    for (let i = sourceStack.length - 1; i >= 0; i -= 1) {
      if (matchesScope(sourceStack[i], replayOptions)) {
        targetIndex = i;
        break;
      }
    }

    if (targetIndex === -1) {
      return Object.freeze({ status: 'empty' });
    }

    const entry = sourceStack[targetIndex];
    const entryId = entry.id;
    const startClearEpoch = clearEpoch;
    const mode = replayOptions?.onMissingParent ?? defaultMissingParent;
    const txid = mintReplayTxId(
      direction === 'undo' ? 'wundo-replay' : 'wredo-replay'
    );

    inFlight = true;
    try {
      const outcome = await executeEntries(
        direction,
        [entry],
        mode,
        {
          ...(entry.author !== undefined ? { author: entry.author } : {}),
          origin: direction === 'undo' ? 'workspace-undo' : 'workspace-redo',
          txid,
        },
        startClearEpoch
      );

      if (outcome.status !== 'applied') {
        return outcome;
      }

      if (destroyed || clearEpoch !== startClearEpoch) {
        return Object.freeze({
          docIds: outcome.docIds,
          entryId,
          status: 'applied',
          txid,
        });
      }

      const liveIndex = sourceStack.findIndex((item) => item.id === entryId);

      if (liveIndex !== -1) {
        sourceStack.splice(liveIndex, 1);
      }

      for (const mod of entry.modified) {
        const appliedPair = outcome.appliedModDocs.get(
          `${entry.id}:${mod.docId}`
        );

        if (appliedPair) {
          (mod as { afterDoc: EditorDocumentValue }).afterDoc =
            appliedPair.afterDoc;
          (mod as { beforeDoc: EditorDocumentValue }).beforeDoc =
            appliedPair.beforeDoc;
        }
      }

      if (direction === 'undo') {
        for (const created of entry.created) {
          const liveSnap = outcome.createdLiveSnapshots.get(created.docId);

          if (liveSnap) {
            (created as { afterDoc: EditorDocumentValue }).afterDoc = liveSnap;
          }
        }
        for (const deleted of entry.deleted) {
          const oldInc = deleted.incarnation;
          const newInc = host.getIncarnation(deleted.docId);

          deleted.incarnation = newInc;
          remapIncarnationAcrossStacks(deleted.docId, oldInc, newInc);
        }
      } else {
        for (const created of entry.created) {
          const oldInc = created.incarnation;
          const newInc = host.getIncarnation(created.docId);

          created.incarnation = newInc;
          remapIncarnationAcrossStacks(created.docId, oldInc, newInc);
        }
        for (const deleted of entry.deleted) {
          const liveSnap = outcome.deletedLiveSnapshots.get(deleted.docId);

          if (liveSnap) {
            deleted.beforeDoc = liveSnap;
            deleted.beforeDocPromise = undefined;
          }
        }
      }

      destStack.push(entry);
      while (destStack.length > maxDepth) {
        destStack.shift();
      }
      notify();

      return Object.freeze({
        docIds: outcome.docIds,
        entryId,
        status: 'applied',
        txid,
      });
    } finally {
      inFlight = false;
    }
  };

  const revert = async (
    target: WorkspaceUndoRevertTarget,
    revertOptions?: HistoryRevertOptions
  ): Promise<WorkspaceUndoResult> => {
    if (destroyed || !host.isAlive()) {
      return Object.freeze({ status: 'failed' });
    }
    if (inFlight) {
      return Object.freeze({ status: 'busy' });
    }

    const matchedEntries: StoredCohortEntry[] = [];

    for (let i = undoStack.length - 1; i >= 0; i -= 1) {
      const entry = undoStack[i];
      const hit =
        (target.kind === 'author' && entry.author === target.author) ||
        (target.kind === 'origin' && entry.origin === target.origin) ||
        (target.kind === 'txid' && entry.txid === target.txid) ||
        (target.kind === 'entryIds' && target.entryIds.includes(entry.id));

      if (hit) matchedEntries.push(entry);
    }

    if (matchedEntries.length === 0) {
      return Object.freeze({ status: 'empty' });
    }

    const matchedIdSet = new Set(matchedEntries.map((entry) => entry.id));
    const startClearEpoch = clearEpoch;
    const mode = revertOptions?.onMissingParent ?? defaultMissingParent;
    const txid = mintReplayTxId('wrevert');
    const revertOrigin = revertOptions?.revertOrigin ?? 'workspace-revert';

    inFlight = true;
    try {
      const outcome = await executeEntries(
        'undo',
        matchedEntries,
        mode,
        {
          ...(revertOptions?.revertAuthor !== undefined
            ? { author: revertOptions.revertAuthor }
            : {}),
          origin: revertOrigin,
          txid,
        },
        startClearEpoch
      );

      if (outcome.status !== 'applied') {
        return outcome;
      }

      if (destroyed || clearEpoch !== startClearEpoch) {
        return Object.freeze({
          docIds: outcome.docIds,
          entryId: matchedEntries[0].id,
          status: 'applied',
          txid,
        });
      }

      for (let i = undoStack.length - 1; i >= 0; i -= 1) {
        if (matchedIdSet.has(undoStack[i].id)) {
          undoStack.splice(i, 1);
        }
      }

      // `matchedEntries` is newest-first (`[t2, t1]`). Push in forward order
      // first so every matched entry is already on `redoStack` before
      // incarnation remapping runs (so older edit entries sharing a restored
      // doc receive the new incarnation too).
      for (const entry of matchedEntries) {
        for (const mod of entry.modified) {
          const appliedPair = outcome.appliedModDocs.get(
            `${entry.id}:${mod.docId}`
          );

          if (appliedPair) {
            (mod as { afterDoc: EditorDocumentValue }).afterDoc =
              appliedPair.afterDoc;
            (mod as { beforeDoc: EditorDocumentValue }).beforeDoc =
              appliedPair.beforeDoc;
          }
        }
        for (const created of entry.created) {
          const liveSnap = outcome.createdLiveSnapshots.get(created.docId);

          if (liveSnap) {
            (created as { afterDoc: EditorDocumentValue }).afterDoc = liveSnap;
          }
        }
        redoStack.push(entry);
      }
      for (const entry of matchedEntries) {
        for (const deleted of entry.deleted) {
          const oldInc = deleted.incarnation;
          const newInc = host.getIncarnation(deleted.docId);

          deleted.incarnation = newInc;
          remapIncarnationAcrossStacks(deleted.docId, oldInc, newInc);
        }
      }
      while (redoStack.length > maxDepth) {
        redoStack.shift();
      }
      notify();

      return Object.freeze({
        docIds: outcome.docIds,
        entryId: matchedEntries[0].id,
        status: 'applied',
        txid,
      });
    } finally {
      inFlight = false;
    }
  };

  return Object.freeze({
    canRedo: (filter) => listEntries('redo', filter).length > 0,
    canUndo: (filter) => listEntries('undo', filter).length > 0,
    clear: () => {
      if (destroyed) return;
      clearEpoch += 1;
      if (undoStack.length === 0 && redoStack.length === 0) return;
      undoStack.length = 0;
      redoStack.length = 0;
      notify();
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      clearEpoch += 1;
      stopTracker();
      stopCohortSub();
      undoStack.length = 0;
      redoStack.length = 0;
      listeners.clear();
    },
    entries: listEntries,
    redo: (replayOptions) => replaySingle('redo', replayOptions),
    revert,
    subscribe: (listener) => {
      if (destroyed) return () => {};
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    undo: (replayOptions) => replaySingle('undo', replayOptions),
  });
};
