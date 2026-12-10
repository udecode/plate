import {
  getAuthoredSyncCapability,
  withAuthoredPreLiftedProposal,
} from '../../core/authored-runtime';
import {
  createBranch,
  runWithInternalBranchMergePolicy,
} from '../../core/branch';
import {
  type DocumentChange,
  documentChangeBetween,
  isInternalDocumentChangeNoop,
  isInternalRecordsOnlyChange,
} from '../../core/change/document-change';
import { cloneJson } from '../../core/change/json';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import { getOwnerStore } from '../../core/owner-store';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { getValueRecords } from '../../core/record-store';
import { schemaSetValuedResolver } from '../../core/schema-compiler/properties';
import { runWithCohortObserverGuard } from '../../core/transaction-runner';
import { HISTORY_FOREIGN_WRITER_TAG } from '../../core/update-policy';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import { assertClosedWorkspaceOptions, WorkspaceError } from '../errors';
import { createDocSummaryIndex, normalizeDocSummary } from '../projection';
import type {
  DocId,
  DocSummary,
  DocSummaryInput,
  WorkspaceDelta,
  WorkspaceDocDelta,
  WorkspaceSubmitCreateEntry,
  WorkspaceSubmitReceipt,
} from '../types';
import {
  extractPublicRecordDelta,
  type InternalHandle,
  MERGE_ALLOWED_KEYS,
  mergeSummaryMeta,
  type PreparedWorkspaceDispatch,
  REPLACE_RECORD_DELTA,
} from '../workspace-helpers';
import type {
  CrossTabCohortCommitDoc,
  WorkspaceRecordedCohort,
  WorkspaceRecordedCreatedDoc,
  WorkspaceRecordedDeletedDoc,
  WorkspaceRecordedModifiedDoc,
} from '../workspace-host';
import type {
  WorkspaceBranch,
  WorkspaceBranchConflict,
  WorkspaceBranchMergeResult,
} from './branch-types';
import type {
  WorkspaceBranchCreatedRecord,
  WorkspaceBranchForkRecord,
  WorkspaceBranchMergeContext,
} from './workspace-branch';

export const executeWorkspaceBranchMerge = <
  TEditor extends EditorRuntimeCarrier,
>(
  ctx: WorkspaceBranchMergeContext<TEditor>,
  mergeOpts: Parameters<WorkspaceBranch<TEditor>['merge']>[0]
): WorkspaceBranchMergeResult => {
  const {
    branchApi,
    bumpBranchVersion,
    created,
    deleted,
    deps,
    destroyBranchEditor,
    forks,
    isBranchClosed,
  } = ctx;
  type ForkRecord = WorkspaceBranchForkRecord<TEditor>;
  type CreatedRecord = WorkspaceBranchCreatedRecord<TEditor>;
  const {
    bindHydratedEditor,
    cohortDocIdListeners,
    cohortListeners,
    commitWorkspaceState,
    computeSummaryFromEditor,
    dispatchWorkspaceCommit,
    dispatchWorkspaceDelta,
    enqueuePersistenceCohort,
    enqueueSubmit,
    ensureHandleEntry,
    flushHandleNotifications,
    getActiveInternalMerge,
    getCohortBridge,
    getTransportConn,
    graph,
    handles,
    invalidateSkeletonViewsForDoc,
    isCommitting,
    isTrackedByUndoManager,
    mintCohortTxId,
    mintDocIncarnation,
    options,
    persistence,
    prepareWorkspaceDelta,
    projection,
    setCommitting,
    teardownDeletedHandle,
    updateHandleSnapshotOnly,
  } = deps;

  assertClosedWorkspaceOptions(
    mergeOpts,
    MERGE_ALLOWED_KEYS,
    'WorkspaceBranch.merge'
  );
  if (isBranchClosed()) {
    return Object.freeze({
      message: 'WorkspaceBranch has been destroyed.',
      reason: 'branch-closed',
      status: 'blocked',
    });
  }
  if (isCommitting()) {
    return Object.freeze({
      message: 'Cannot merge while another workspace commit is active.',
      reason: 'reentrant-commit',
      status: 'blocked',
    });
  }

  const strategy = mergeOpts?.strategy ?? 'abort';

  const runPhase1Prepare = ():
    | Readonly<{
        dirtyForks: Array<
          Readonly<{ change: DocumentChange; fork: ForkRecord }>
        >;
        preCommitRevisions: Map<DocId, string>;
        status: 'ready';
      }>
    | Readonly<{
        result: WorkspaceBranchMergeResult;
        status: 'early';
      }> => {
    const conflicts: WorkspaceBranchConflict[] = [];

    for (const docId of created.keys()) {
      const existing = handles.get(docId);

      if (
        existing &&
        (graph.hasSummary(docId) || existing.status === 'ready')
      ) {
        conflicts.push(
          Object.freeze({
            docId,
            kind: 'doc-exists',
            reason: `Document "${docId}" already exists in the live workspace.`,
          })
        );
      }
    }

    for (const [docId, baseRev] of deleted) {
      const entry = handles.get(docId);

      if (!entry || (!graph.hasSummary(docId) && entry.status !== 'ready')) {
        conflicts.push(
          Object.freeze({
            docId,
            kind: 'doc-deleted-conflict',
            reason: `Document "${docId}" was already deleted concurrently.`,
          })
        );
        continue;
      }
      const currentRev =
        entry.status === 'ready' && entry.editor !== null
          ? (entry.editor as unknown as Editor).read.revision()
          : `summary:${entry.summary?.summaryRevision ?? 0}`;

      if (currentRev !== baseRev && strategy === 'abort') {
        conflicts.push(
          Object.freeze({
            docId,
            kind: 'doc-deleted-conflict',
            reason: `Document "${docId}" was modified concurrently before deletion.`,
          })
        );
      }
    }

    const dirtyForks: Array<
      Readonly<{ change: DocumentChange; fork: ForkRecord }>
    > = [];
    const preCommitRevisions = new Map<DocId, string>();

    for (const [docId, fork] of forks) {
      if (deleted.has(docId)) continue;
      const d = fork.branch.diff();

      if (d.empty) continue;

      if (
        fork.handleEntry.status !== 'ready' ||
        fork.handleEntry.editor !== fork.baseEditorRef
      ) {
        return {
          result: Object.freeze({
            docId,
            message: `Parent handle for "${docId}" is no longer available.`,
            reason: 'doc-unavailable',
            status: 'blocked',
          }),
          status: 'early',
        };
      }

      preCommitRevisions.set(
        docId,
        (fork.baseEditorRef as unknown as Editor).read.revision()
      );

      const dryResult = fork.branch.merge({
        dryRun: true,
        resolutions: mergeOpts?.resolutions?.[docId],
        strategy,
      });

      if (dryResult.status === 'conflict') {
        conflicts.push(
          Object.freeze({
            conflicts: dryResult.conflicts,
            docId,
            kind: 'doc-conflict',
          })
        );
      } else if (dryResult.status === 'blocked') {
        return {
          result: Object.freeze({
            docId,
            message: dryResult.message,
            reason: dryResult.reason,
            status: 'blocked',
          }),
          status: 'early',
        };
      } else if (dryResult.status === 'merged') {
        dirtyForks.push({ change: dryResult.change, fork });
      }
    }

    if (conflicts.length > 0) {
      return {
        result: Object.freeze({
          conflicts: Object.freeze(conflicts) as readonly [
            WorkspaceBranchConflict,
            ...WorkspaceBranchConflict[],
          ],
          status: 'conflict',
        }),
        status: 'early',
      };
    }

    if (created.size === 0 && deleted.size === 0 && dirtyForks.length === 0) {
      return {
        result: Object.freeze({ status: 'unchanged' }),
        status: 'early',
      };
    }

    return { dirtyForks, preCommitRevisions, status: 'ready' };
  };

  let prepared = runPhase1Prepare();

  if (prepared.status === 'early') return prepared.result;

  if (mergeOpts?.validate) {
    const verdict = mergeOpts.validate(branchApi);

    if (!verdict.ok) {
      return Object.freeze({
        message:
          verdict.message ??
          'Workspace branch validation predicate declined commit.',
        reason: 'validation-failed',
        status: 'blocked',
      });
    }
    // Re-verify after `validate()` in case the callback mutated staged or live docs.
    prepared = runPhase1Prepare();
    if (prepared.status === 'early') return prepared.result;
  }

  const { dirtyForks, preCommitRevisions } = prepared;
  const createdIds = Object.freeze([...created.keys()]);
  const deletedIds = Object.freeze([...deleted.keys()]);
  const modifiedIds = Object.freeze(
    dirtyForks.map(({ fork }) => fork.handleEntry.id)
  );

  if (mergeOpts?.dryRun) {
    return Object.freeze({
      created: createdIds,
      deleted: deletedIds,
      modified: modifiedIds,
      status: 'merged',
    });
  }

  // Pre-build EVERY live created editor BEFORE mutating any live doc so factory throws leave zero torn state.
  const preparedCreates: Array<
    Readonly<{
      baseSummaryMeta?: DocSummaryInput;
      docId: DocId;
      liveEditor: TEditor;
      overrideSummary: DocSummary;
      rec: CreatedRecord;
      stagedValue: EditorDocumentValue;
    }>
  > = [];

  try {
    for (const [docId, rec] of created) {
      const stagedValue = cloneJson(
        (rec.editor as unknown as Editor).read.value()
      );
      const liveEditor = options.createEditor({
        docId,
        initialValue: cloneJson(stagedValue),
      });

      try {
        const summaryIndex = createDocSummaryIndex(docId, projection);
        const projected = (liveEditor as unknown as Editor).read.index(
          summaryIndex
        );
        const mergedMeta = mergeSummaryMeta(projected, rec.baseSummaryMeta);
        const overrideSummary = normalizeDocSummary(docId, mergedMeta, 1);

        preparedCreates.push({
          baseSummaryMeta: rec.baseSummaryMeta,
          docId,
          liveEditor,
          overrideSummary,
          rec,
          stagedValue,
        });
      } catch (summaryError) {
        try {
          (liveEditor as unknown as Editor).destroy();
        } catch {
          // Ignore teardown error during rollback.
        }
        throw summaryError;
      }
    }
  } catch (error) {
    for (const item of preparedCreates) {
      try {
        (item.liveEditor as unknown as Editor).destroy();
      } catch {
        // Ignore teardown error during rollback.
      }
    }
    throw error;
  }

  // Re-verify revisions immediately prior to entering commit lock.
  for (const { fork } of dirtyForks) {
    const { id } = fork.handleEntry;

    if (
      fork.handleEntry.status !== 'ready' ||
      fork.handleEntry.editor !== fork.baseEditorRef ||
      (fork.baseEditorRef as unknown as Editor).read.revision() !==
        preCommitRevisions.get(id)
    ) {
      for (const item of preparedCreates) {
        try {
          (item.liveEditor as unknown as Editor).destroy();
        } catch {
          // Ignore teardown error during rollback.
        }
      }

      return Object.freeze({
        docId: id,
        message: `Document "${id}" changed between prepare and commit.`,
        reason: 'reentrant-commit',
        status: 'blocked',
      });
    }
  }

  // Preflight every dirty fork on a detached branch clone using the
  // live-rebased dry-run change before mutating ANY live editor so a
  // later doc's guard/correction refusal emits zero speculative commits
  // or deltas and leaves all staged work intact for retry.
  if (dirtyForks.length > 1) {
    for (const { change: rebasedChange, fork } of dirtyForks) {
      const docId = fork.handleEntry.id;
      const liveEditor = fork.baseEditorRef as unknown as Editor;

      if (rebasedChange.empty) continue;
      const probe = createBranch(liveEditor);
      let probeError: unknown = null;
      let probeBlockedMessage: string | null = null;

      try {
        const revBefore = probe.read.revision();
        const noopBefore = isInternalDocumentChangeNoop(
          rebasedChange,
          probe.read.value()
        );

        const applyPreflight = () => {
          probe.update((tx) => {
            tx.changes.apply(rebasedChange);
          });
        };

        if (
          getAuthoredSyncCapability(liveEditor)?.writesAuthored(rebasedChange)
        ) {
          withAuthoredPreLiftedProposal(probe, applyPreflight);
        } else {
          applyPreflight();
        }
        if (!noopBefore && probe.read.revision() === revBefore) {
          probeBlockedMessage = `Live merge preflight for "${docId}" was blocked.`;
        }
      } catch (error) {
        probeError = error;
      } finally {
        probe.destroy();
      }
      if (probeError !== null || probeBlockedMessage !== null) {
        for (const item of preparedCreates) {
          try {
            (item.liveEditor as unknown as Editor).destroy();
          } catch {
            // Ignore teardown errors during preflight abort.
          }
        }

        return Object.freeze({
          docId,
          message:
            probeBlockedMessage ??
            (probeError instanceof Error
              ? probeError.message
              : `Live merge preflight for "${docId}" failed.`),
          reason: 'refused',
          status: 'blocked',
        });
      }
    }
  }

  const mergeAuthor = mergeOpts?.author;
  const mergeOrigin = mergeOpts?.origin;
  const mergeTxId = mergeOpts?.txid ?? mintCohortTxId();
  const internalMerge = getActiveInternalMerge();
  const hasCohortListeners = cohortListeners.size > 0;
  const allTouchedDocIds = [...modifiedIds, ...createdIds, ...deletedIds];
  const skipPerDocHistory =
    internalMerge?.skipPerDocHistory === true ||
    isTrackedByUndoManager(mergeAuthor, mergeOrigin, allTouchedDocIds);
  const targetEditors = dirtyForks.map(
    ({ fork }) => fork.baseEditorRef as unknown as Editor
  );
  const wireDocs: Array<{ change: DocumentChange; docId: DocId }> = [];
  const wireCreates: WorkspaceSubmitCreateEntry[] = [];
  const wireDeletes: DocId[] = [];
  const deleteWasReady = new Map<DocId, boolean>();
  const addedSummaries: DocId[] = [];
  const updatedSummaries: DocId[] = [];
  const removedSummaries: DocId[] = [];
  const touchedHandles: Array<InternalHandle<TEditor>> = [];
  const recordedModified: WorkspaceRecordedModifiedDoc[] = [];
  const recordedCreated: WorkspaceRecordedCreatedDoc[] = [];
  const recordedDeleted: WorkspaceRecordedDeletedDoc[] = [];
  const appliedForks: Array<{
    beforeDoc: EditorDocumentValue;
    entry: InternalHandle<TEditor>;
    liveEditor: Editor;
    prevBranchTail: ReturnType<typeof getOwnerStore>['branchTail'];
    prevBranchTailNext:
      | NonNullable<ReturnType<typeof getOwnerStore>['branchTail']>['next']
      | undefined;
    prevSkipNextCommitCount: number;
    prevSummary: DocSummary | null;
  }> = [];
  const deferredBranchFinalizers: Array<() => void> = [];
  const captureDeletes = new Map<
    DocId,
    (doc: EditorDocumentValue | null) => void
  >();
  let forkBlockedResult: WorkspaceBranchMergeResult | null = null;
  let preparedDispatch: PreparedWorkspaceDispatch | null = null;
  let preparedDelta: WorkspaceDelta | null = null;
  let syncRefusal: Extract<
    WorkspaceSubmitReceipt,
    { status: 'refused' }
  > | null = null;

  let dispatched = false;
  const dispatchOnce = (): void => {
    if (dispatched) return;
    dispatched = true;
    dispatchWorkspaceDelta(preparedDelta);
    flushHandleNotifications(touchedHandles);
    dispatchWorkspaceCommit(preparedDispatch);
  };

  try {
    runWithCohortObserverGuard(targetEditors, (cancelCohortObservers) => {
      setCommitting(true);
      try {
        const branchDeltaEntries: WorkspaceDocDelta[] = [];

        for (const { fork } of dirtyForks) {
          const docId = fork.handleEntry.id;
          const liveEditor = fork.baseEditorRef as unknown as Editor;
          const liveOwner = getEditorRuntimeOwner(liveEditor);
          const liveStore = getOwnerStore(liveOwner);
          const prevBranchTail = liveStore.branchTail;
          const prevBranchTailNext = prevBranchTail?.next;
          const prevSkipNextCommitCount = fork.handleEntry.skipNextCommitCount;
          const revBefore = liveEditor.read.revision();
          const liveBeforeValue = liveEditor.read.value();
          const beforeDoc = hasCohortListeners
            ? cloneJson(liveBeforeValue)
            : liveBeforeValue;
          const beforeRecords = getValueRecords(liveBeforeValue);
          const prevSummary = fork.handleEntry.summary;
          const res = runWithInternalBranchMergePolicy(
            liveOwner,
            {
              author: mergeAuthor,
              deferredFinalizers: deferredBranchFinalizers,
              historySkip: skipPerDocHistory,
              origin: mergeOrigin,
            },
            () =>
              fork.branch.merge({
                resolutions: mergeOpts?.resolutions?.[docId],
                strategy,
              })
          );

          if (res.status !== 'merged') {
            forkBlockedResult = Object.freeze({
              docId,
              message:
                res.status === 'blocked'
                  ? res.message
                  : `Prepared branch merge for "${docId}" unexpectedly returned "${res.status}".`,
              reason: res.status === 'blocked' ? res.reason : 'refused',
              status: 'blocked',
            });
            throw new WorkspaceError(
              'committing',
              `Prepared branch merge for "${docId}" unexpectedly returned "${res.status}".`,
              { docId }
            );
          }
          appliedForks.push({
            beforeDoc,
            entry: fork.handleEntry,
            liveEditor,
            prevBranchTail,
            prevBranchTailNext,
            prevSkipNextCommitCount,
            prevSummary,
          });
          if (liveEditor.read.revision() !== revBefore) {
            fork.handleEntry.skipNextCommitCount += 1;
          }
          const liveAfterValue = liveEditor.read.value();

          if (hasCohortListeners && !res.change.empty) {
            const afterDoc = cloneJson(liveAfterValue);

            recordedModified.push(
              Object.freeze({
                afterDoc,
                beforeDoc,
                change: res.change,
                docId,
                incarnation: fork.handleEntry.incarnation,
                inverse: res.change.invert(beforeDoc),
              })
            );
          }
          const updatedSummary = computeSummaryFromEditor(
            fork.handleEntry,
            fork.baseEditorRef
          );
          const summaryChanged = updatedSummary !== fork.handleEntry.summary;

          if (summaryChanged) {
            fork.handleEntry.summary = updatedSummary;
            updateHandleSnapshotOnly(fork.handleEntry);
            touchedHandles.push(fork.handleEntry);
            updatedSummaries.push(docId);
          }
          const bodyChanged =
            !res.change.empty && !isInternalRecordsOnlyChange(res.change);
          if (bodyChanged) {
            invalidateSkeletonViewsForDoc(docId);
          }
          const recordDelta = extractPublicRecordDelta(
            beforeRecords,
            getValueRecords(liveAfterValue)
          );

          if (
            summaryChanged ||
            bodyChanged ||
            recordDelta.kind !== 'unchanged'
          ) {
            branchDeltaEntries.push(
              Object.freeze({
                bodyChanged,
                docId,
                kind: 'upsert' as const,
                recordDelta,
                summary: fork.handleEntry.summary ?? updatedSummary,
                summaryChanged,
              })
            );
          }
          if ((getTransportConn() || getCohortBridge()) && !res.change.empty) {
            wireDocs.push({ change: res.change, docId });
          }
        }

        // All dirty forks committed cleanly; now advance their branch bases.
        for (const finalize of deferredBranchFinalizers) {
          finalize();
        }

        for (const item of preparedCreates) {
          const entry = ensureHandleEntry(item.docId);

          entry.incarnation = mintDocIncarnation();
          entry.baseSummaryMeta = item.baseSummaryMeta;
          bindHydratedEditor(entry, item.liveEditor, {
            emitCommit: false,
            notify: false,
            overrideSummary: item.overrideSummary,
          });
          recordedCreated.push(
            Object.freeze({
              afterDoc: cloneJson(item.stagedValue),
              ...(item.baseSummaryMeta !== undefined
                ? { baseSummaryMeta: item.baseSummaryMeta }
                : {}),
              docId: item.docId,
              incarnation: entry.incarnation,
            })
          );
          touchedHandles.push(entry);
          addedSummaries.push(item.docId);
          if (entry.summary) {
            branchDeltaEntries.push(
              Object.freeze({
                bodyChanged: true,
                docId: item.docId,
                kind: 'upsert' as const,
                recordDelta: REPLACE_RECORD_DELTA,
                summary: entry.summary,
                summaryChanged: true,
              })
            );
          }
          if (getTransportConn()) {
            wireCreates.push({
              docId: item.docId,
              initialValue: cloneJson(item.stagedValue),
              summary: item.baseSummaryMeta,
            });
          }
          item.rec.stopBranchSub();
          destroyBranchEditor(item.rec.editor);
        }
        created.clear();

        for (const docId of deletedIds) {
          const entry = handles.get(docId);

          if (entry) {
            const deletedBeforeDoc =
              entry.editor !== null
                ? cloneJson((entry.editor as unknown as Editor).read.value())
                : entry.evictedDocument
                  ? cloneJson(entry.evictedDocument.document)
                  : null;
            let beforeDocPromise:
              | Promise<EditorDocumentValue | null>
              | undefined;

            if (
              deletedBeforeDoc === null &&
              hasCohortListeners &&
              persistence &&
              getTransportConn() === null
            ) {
              beforeDocPromise = new Promise<EditorDocumentValue | null>(
                (resolve) => {
                  captureDeletes.set(docId, resolve);
                }
              );
            }

            recordedDeleted.push(
              Object.freeze({
                ...(entry.baseSummaryMeta !== undefined
                  ? { baseSummaryMeta: entry.baseSummaryMeta }
                  : {}),
                beforeDoc: deletedBeforeDoc,
                ...(beforeDocPromise !== undefined ? { beforeDocPromise } : {}),
                docId,
                incarnation: entry.incarnation,
              })
            );
            deleteWasReady.set(docId, entry.status === 'ready');
            if (!entry.transportBlocked) {
              wireDeletes.push(docId);
            }
            teardownDeletedHandle(entry, {
              notify: false,
              sendDocClose: true,
            });
            touchedHandles.push(entry);
          }
          removedSummaries.push(docId);
          branchDeltaEntries.push(
            Object.freeze({
              docId,
              kind: 'remove' as const,
              reason: 'deleted' as const,
            })
          );
        }
        deleted.clear();
        bumpBranchVersion();

        // Publish graph, indexes, and revision BEFORE per-editor commit observers drain.
        preparedDispatch = commitWorkspaceState({
          added: addedSummaries,
          author: mergeAuthor,
          ...(captureDeletes.size > 0 ? { captureDeletes } : {}),
          origin: mergeOrigin,
          persistDocs: [...createdIds, ...modifiedIds],
          removed: removedSummaries,
          skipPersistence: getTransportConn() !== null,
          txid: mergeTxId,
          updated: updatedSummaries,
        });
        preparedDelta = prepareWorkspaceDelta(branchDeltaEntries, {
          author: mergeAuthor,
          origin: mergeOrigin,
          txid: mergeTxId,
        });
      } catch (commitError) {
        // Roll back any live editors already mutated earlier in this cohort,
        // restore their branch lineage tails, and cancel queued commit observers
        // so zero speculative commits or deltas leak and staged work stays intact.
        for (let i = appliedForks.length - 1; i >= 0; i -= 1) {
          const applied = appliedForks[i];
          const appliedOwner = getEditorRuntimeOwner(applied.liveEditor);

          try {
            const rollbackIsSetValued = schemaSetValuedResolver(
              getCompiledEditorSchema(appliedOwner)
            );
            const rollbackChange = documentChangeBetween(
              applied.liveEditor.read.value(),
              applied.beforeDoc,
              { isSetValued: rollbackIsSetValued }
            );

            if (!rollbackChange.empty) {
              getEditorRuntime(applied.liveEditor).update(
                (tx) => {
                  tx.changes.apply(rollbackChange);
                },
                {
                  ignoreGuardRefusals: true,
                  skipCorrections: true,
                  tags: ['history-skip', HISTORY_FOREIGN_WRITER_TAG],
                }
              );
            }
          } catch {
            // Best-effort rollback on catastrophic failure.
          }
          const appliedStore = getOwnerStore(appliedOwner);

          if (applied.prevBranchTail) {
            applied.prevBranchTail.next = applied.prevBranchTailNext ?? null;
          }
          appliedStore.branchTail = applied.prevBranchTail;
          applied.entry.skipNextCommitCount = applied.prevSkipNextCommitCount;
          applied.entry.summary = applied.prevSummary;
          updateHandleSnapshotOnly(applied.entry);
        }
        cancelCohortObservers();
        for (const item of preparedCreates) {
          try {
            (item.liveEditor as unknown as Editor).destroy();
          } catch {
            // Ignore teardown errors during rollback.
          }
        }
        dispatched = true;
        if (forkBlockedResult !== null) return;
        throw commitError;
      } finally {
        setCommitting(false);
      }

      // Dispatch optimistic revision BEFORE synchronous transport refusal so commit revisions stay monotonic.
      dispatchOnce();

      // Enqueue cohort submit BEFORE per-editor commit observers run so any observer edit queues after it.
      if (
        getTransportConn() &&
        (wireDocs.length > 0 ||
          wireCreates.length > 0 ||
          wireDeletes.length > 0)
      ) {
        enqueueSubmit({
          creates: wireCreates,
          deleteWasReady,
          deletes: wireDeletes,
          docs: wireDocs,
          onRefused: (receipt) => {
            syncRefusal = receipt;
          },
        });
        if (syncRefusal === null) {
          enqueuePersistenceCohort(
            [
              ...addedSummaries,
              ...updatedSummaries,
              ...createdIds,
              ...modifiedIds,
            ],
            removedSummaries
          );
        }
      } else {
        const activeCohortBridge = getCohortBridge();

        if (activeCohortBridge) {
          const cohortDocs: CrossTabCohortCommitDoc[] = [];
          const wireDocsById = new Map(
            wireDocs.map((item) => [item.docId, item] as const)
          );
          const touchedIds = new Set<DocId>([
            ...addedSummaries,
            ...updatedSummaries,
            ...createdIds,
            ...modifiedIds,
          ]);

          for (const docId of touchedIds) {
            const entry = handles.get(docId);

            if (!entry?.summary) continue;
            const docVal =
              entry.editor !== null
                ? cloneJson((entry.editor as unknown as Editor).read.value())
                : entry.evictedDocument?.document
                  ? cloneJson(entry.evictedDocument.document)
                  : undefined;

            if (!docVal) continue;
            const wireDoc = wireDocsById.get(docId);

            cohortDocs.push({
              ...(wireDoc ? { change: wireDoc.change.toJSON() } : {}),
              docId,
              document: docVal,
              isCreate: createdIds.includes(docId),
              summary: entry.summary,
            });
          }
          activeCohortBridge.submitCommit({
            deletes: removedSummaries,
            docs: cohortDocs,
          });
        }
      }
    });
  } finally {
    dispatchOnce();
  }

  if (forkBlockedResult !== null) {
    return forkBlockedResult;
  }

  if (syncRefusal !== null) {
    const refused: Extract<WorkspaceSubmitReceipt, { status: 'refused' }> =
      syncRefusal;

    return Object.freeze({
      ...(refused.docId !== undefined ? { docId: refused.docId } : {}),
      message: refused.message,
      reason: 'remote-refused',
      status: 'blocked',
    });
  }

  if (
    cohortListeners.size > 0 &&
    (recordedModified.length > 0 ||
      recordedCreated.length > 0 ||
      recordedDeleted.length > 0)
  ) {
    const recordedCohort: WorkspaceRecordedCohort = Object.freeze({
      ...(mergeAuthor !== undefined ? { author: mergeAuthor } : {}),
      created: Object.freeze(recordedCreated),
      deleted: Object.freeze(recordedDeleted),
      modified: Object.freeze(recordedModified),
      ...(mergeOrigin !== undefined ? { origin: mergeOrigin } : {}),
      ...(internalMerge?.replayToken !== undefined
        ? { replayToken: internalMerge.replayToken }
        : {}),
      timestamp: Date.now(),
      txid: mergeTxId,
    });

    for (const listener of [...cohortListeners]) {
      try {
        listener(recordedCohort);
      } catch {
        // Isolate post-commit listener errors from committed merge results.
      }
    }
  }

  if (
    cohortDocIdListeners.size > 0 &&
    (createdIds.length > 0 || modifiedIds.length > 0 || deletedIds.length > 0)
  ) {
    const docIdEvent = Object.freeze({
      created: createdIds,
      deleted: deletedIds,
      modified: modifiedIds,
    });

    for (const listener of [...cohortDocIdListeners]) {
      try {
        listener(docIdEvent);
      } catch {
        // Isolate post-commit listener errors from committed merge results.
      }
    }
  }

  return Object.freeze({
    created: createdIds,
    deleted: deletedIds,
    modified: modifiedIds,
    status: 'merged',
  });
};
