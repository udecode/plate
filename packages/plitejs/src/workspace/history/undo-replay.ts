import {
  deduplicateRestoredSteps,
  evaluateStepLiveness,
} from '../../causal/step-closure';
import { canonicalDocumentDigest } from '../../core/canonical-digest';
import {
  bindV4DocumentChange,
  createV4DocumentChange,
  hasAuthoritativeV4Source,
  DocumentChange,
  getInternalDocumentChangeRecords,
  getV4Steps,
} from '../../core/change/document-change';
import { cloneJson } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import { extractV4Between } from '../../core/change/v4/extract';
import {
  type GridSchemaSpec,
  gridSchemaSpecOf,
} from '../../core/change/v4/grid';
import { rebaseV4Changes } from '../../core/change/v4/rebase';
import type { V4Step } from '../../core/change/v4/types';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import {
  getValueRecords,
  recordOpsBetween,
  transformRecordOps,
} from '../../core/record-store';
import { schemaSetValuedResolver } from '../../core/schema-compiler/properties';
import type {
  Editor,
  EditorDocumentValue,
  HistoryMissingParentPolicy,
  HistoryScopeFilter,
} from '../../interfaces/editor';
import type { DocId, DocSummaryInput, Workspace } from '../types';
import type { WorkspaceRuntimeHost } from '../workspace-host';
import type { WorkspaceUndoEntrySummary } from './undo-types';
import {
  createWorkspaceBranch,
  mergeWorkspaceBranchWithInternalOptions,
} from './workspace-branch';

type MutableDocRecord = {
  afterDoc: EditorDocumentValue;
  beforeDoc: EditorDocumentValue;
  change: DocumentChange;
  docId: DocId;
  incarnation: number;
  inverse: DocumentChange;
};

type MutableCreatedRecord = {
  afterDoc: EditorDocumentValue;
  baseSummaryMeta?: DocSummaryInput;
  docId: DocId;
  incarnation: number;
};

export type MutableDeletedRecord = {
  baseSummaryMeta?: DocSummaryInput;
  beforeDoc: EditorDocumentValue | null;
  beforeDocPromise?: Promise<EditorDocumentValue | null>;
  docId: DocId;
  incarnation: number;
};

export type StoredCohortEntry = {
  author?: string;
  created: MutableCreatedRecord[];
  deleted: MutableDeletedRecord[];
  id: string;
  modified: MutableDocRecord[];
  origin?: string;
  timestamp: number;
  txid: string;
};

export const matchesScope = (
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

export const sameEntryScope = (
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

export const summarizeEntry = (
  entry: StoredCohortEntry
): WorkspaceUndoEntrySummary =>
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

const detachChangeForReplay = (change: DocumentChange): DocumentChange => {
  if (change.empty) return DocumentChange.empty;
  const steps = getV4Steps(change);

  if (steps) {
    const records = getInternalDocumentChangeRecords(change);

    return createV4DocumentChange(steps, {
      authoritative: hasAuthoritativeV4Source(change),
      ...(records.size > 0 ? { records } : {}),
    });
  }

  return DocumentChange.fromJSON(change.toJSON());
};

const computeRebasedDocChange = (
  fromDoc: EditorDocumentValue,
  toDoc: EditorDocumentValue,
  targetChange: DocumentChange,
  currentDoc: EditorDocumentValue,
  isSetValued: DocumentSetPropertyResolver,
  mode: HistoryMissingParentPolicy,
  gridSpec?: GridSchemaSpec | null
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
      change: detachChangeForReplay(targetChange),
      ok: true,
    };
  }

  const targetRecords = getInternalDocumentChangeRecords(targetChange);
  const transformedRecords =
    targetRecords.size > 0
      ? transformRecordOps(
          recordOpsBetween(
            getValueRecords(fromDoc),
            getValueRecords(currentDoc)
          ),
          targetRecords
        )
      : null;

  if (transformedRecords && transformedRecords.unequal.length > 0) {
    return { ok: false, reason: 'record-conflict' };
  }

  const survivingRecords =
    transformedRecords && transformedRecords.second.size > 0
      ? transformedRecords.second
      : undefined;

  let concurrentSteps;
  let targetSteps;

  try {
    concurrentSteps = extractV4Between(fromDoc, currentDoc, { isSetValued });
    targetSteps =
      getV4Steps(targetChange) ??
      extractV4Between(fromDoc, toDoc, { isSetValued });
  } catch {
    return { ok: false, reason: 'rebase-extract-failed' };
  }

  const rebased = rebaseV4Changes(fromDoc, concurrentSteps, targetSteps, {
    computeAfter: false,
    deduplicateEqualRestores: true,
    gridSpec,
    insertTieBreak: 'a',
    isSetValued,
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
      if (!survivingRecords) {
        return {
          change: DocumentChange.empty,
          ok: true,
        };
      }

      try {
        return {
          change: bindV4DocumentChange(
            createV4DocumentChange([], {
              authoritative: false,
              records: survivingRecords,
            }),
            currentDoc
          ),
          ok: true,
        };
      } catch {
        return { ok: false, reason: rebased.reason };
      }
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
        gridSpec,
        insertTieBreak: 'a',
        isSetValued,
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
            gridSpec,
            insertTieBreak: 'a',
            isSetValued,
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
    if (deduped.steps.length === 0 && !survivingRecords) {
      return {
        change: DocumentChange.empty,
        ok: true,
      };
    }

    try {
      return {
        change: bindV4DocumentChange(
          createV4DocumentChange(deduped.steps, {
            authoritative: false,
            ...(survivingRecords ? { records: survivingRecords } : {}),
          }),
          currentDoc
        ),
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
  if (deduped.steps.length === 0 && !survivingRecords) {
    return {
      change: DocumentChange.empty,
      ok: true,
    };
  }

  try {
    return {
      change: bindV4DocumentChange(
        createV4DocumentChange(deduped.steps, {
          authoritative: false,
          ...(survivingRecords ? { records: survivingRecords } : {}),
        }),
        currentDoc
      ),
      ok: true,
    };
  } catch {
    return { ok: false, reason: 'apply-failed' };
  }
};

export const executeUndoEntries = async <
  TEditor extends EditorRuntimeCarrier,
>(params: {
  direction: 'redo' | 'undo';
  getClearEpoch: () => number;
  host: WorkspaceRuntimeHost<TEditor>;
  isDestroyed: () => boolean;
  meta: Readonly<{ author?: string; origin: string; txid: string }>;
  mode: HistoryMissingParentPolicy;
  replayToken: symbol;
  sourceStack: readonly StoredCohortEntry[];
  startClearEpoch: number;
  targetEntries: readonly StoredCohortEntry[];
  workspace: Workspace<TEditor>;
}): Promise<
  | Readonly<{
      appliedModDocs: ReadonlyMap<
        string,
        Readonly<{
          afterDoc: EditorDocumentValue;
          beforeDoc: EditorDocumentValue;
          change: DocumentChange;
          inverse: DocumentChange;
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
  const {
    direction,
    getClearEpoch,
    host,
    isDestroyed,
    meta,
    mode,
    replayToken,
    sourceStack,
    startClearEpoch,
    targetEntries,
    workspace,
  } = params;
  const isStale = (): boolean =>
    isDestroyed() ||
    !host.isAlive() ||
    getClearEpoch() !== startClearEpoch ||
    targetEntries.some((entry) => !sourceStack.includes(entry));

  if (direction === 'undo') {
    for (const entry of targetEntries) {
      for (const deleted of entry.deleted) {
        if (deleted.beforeDoc === null && deleted.beforeDocPromise) {
          const loaded = await deleted.beforeDocPromise;

          if (loaded !== null && deleted.beforeDoc === null) {
            deleted.beforeDoc = cloneJson(loaded);
          }
          deleted.beforeDocPromise = undefined;
          if (isStale()) {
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

  const wb = createWorkspaceBranch(workspace);
  const createdLiveSnapshots = new Map<DocId, EditorDocumentValue>();
  const deletedLiveSnapshots = new Map<DocId, EditorDocumentValue>();
  const appliedModDocs = new Map<
    string,
    Readonly<{
      afterDoc: EditorDocumentValue;
      beforeDoc: EditorDocumentValue;
      change: DocumentChange;
      inverse: DocumentChange;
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

        if (isStale()) {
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
        const gridSpec = gridSchemaSpecOf(compiled);
        const fromDoc = direction === 'undo' ? mod.afterDoc : mod.beforeDoc;
        const toDoc = direction === 'undo' ? mod.beforeDoc : mod.afterDoc;
        const targetChange = direction === 'undo' ? mod.inverse : mod.change;
        const rebased = computeRebasedDocChange(
          fromDoc,
          toDoc,
          targetChange,
          currentDoc,
          isSetValued,
          mode,
          gridSpec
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

        let appliedChange: DocumentChange = DocumentChange.empty;
        let appliedInverse: DocumentChange = DocumentChange.empty;

        if (!rebased.change.empty) {
          const unsub = stagedEditor.subscribeCommit((commit) => {
            appliedChange = detachChangeForReplay(commit.changes);
            appliedInverse = detachChangeForReplay(commit.inverseChanges);
          });

          try {
            stagedEditor.update((tx) => {
              tx.changes.apply(rebased.change);
            });
          } finally {
            unsub();
          }
        }
        const nextDoc = cloneJson(stagedEditor.read.value());

        appliedModDocs.set(
          `${entry.id}:${mod.docId}`,
          direction === 'undo'
            ? {
                afterDoc: currentDoc,
                beforeDoc: nextDoc,
                change: appliedInverse,
                inverse: appliedChange,
              }
            : {
                afterDoc: nextDoc,
                beforeDoc: currentDoc,
                change: appliedChange,
                inverse: appliedInverse,
              }
        );
      }

      if (direction === 'undo') {
        for (const created of entry.created) {
          if (!createdInBranch.has(created.docId)) {
            const staged = await wb.open(created.docId);

            if (isStale()) {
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

            if (isStale()) {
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

    if (isStale()) {
      return Object.freeze({ status: 'failed' });
    }
    const preMergeFence = verifyLiveFences();

    if (preMergeFence) return preMergeFence;

    const mergeResult = mergeWorkspaceBranchWithInternalOptions(
      workspace,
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
