import {
  definePlugin,
  DocumentChange,
  type Editor,
  type EditorCommit,
  type EditorDocumentValue,
  type EditorEffect,
  type EditorSchemaIdentity,
  type HistoryApi,
  type HistoryMissingParentPolicy,
  type HistoryOutcome,
  type HistoryReplayOptions,
  type HistoryResult,
  type HistoryRevertOptions,
  type HistoryRevertTarget,
  txLocate,
} from '..';
import {
  consumeAnchorHistoryCapture,
  mapAnchorHistoryRecovery,
  mergeAnchorHistoryRecovery,
} from '../core/anchor-state';
import { getAuthoredUpdateView } from '../core/authored-runtime';
import {
  collapseHistoryRegisterSteps,
  documentChangeBetween,
  filterDocumentChangeRegisterKeys,
  getInternalDocumentChangeRecords,
  getV4RecordSteps,
  isInternalDocumentChangeNoop,
  withoutRetainedRecordSets,
} from '../core/change/document-change';
import {
  type ChangeFacts,
  composeFacts,
  flipFacts,
  UNKNOWN_FACTS,
} from '../core/change/record';
import {
  getEditorCommitCarriedRuns,
  getEditorCommitFacts,
  getEditorCommitRest,
  getEditorCommitStartedAt,
  historyReplayClaim,
} from '../core/commit';
import { DOCUMENT_SETTLED_TAG } from '../core/document-admission';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { getViewLensSession } from '../core/lens-host';
import { cloneAuthoredPluginDescriptor } from '../core/plugin-definition';
import {
  getCompiledEditorSchema,
  getPluginRegistry,
} from '../core/plugin-registry';
import {
  applyDocumentChange,
  documentReplacement,
  emitAnyEditorEffect,
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  getEditorDocumentValue,
  getEditorUpdateRoot,
  isBuildingTransactionSpec,
  isInTransaction,
  isSingleStepHistoryReplay,
  readEditorHistoryReplayReceipt,
  recordEditorHistoryReplayReceipt,
  registerEditorHistoryRuntime,
  registerEditorTransactionGuard,
} from '../core/public-state';
import {
  deriveValue,
  getValueRecords,
  withValueRecords,
} from '../core/record-store';
import {
  EditorNoncanonicalChangeError,
  EditorSchemaValidationError,
} from '../core/schema-validation';
import {
  getEffectTypeRuntime,
  getStateFieldRuntime,
} from '../core/state-handles';
import { invertEffect } from '../core/transaction-values';
import { lookupElementId } from '../core/unique-directory';
import {
  HISTORY_ABSORB_DELETED_TAG,
  isForeignHistoryWriterCommit,
  type SpeculativeUpdate,
  updateBreaksAutomaticHistory,
  updateIsolatesHistory,
} from '../core/update-policy';
import { consumeCommitCarets } from '../core/view-carets';
import { refuseWritePolicy } from '../core/view-presentation';
import { countCoreWork } from '../core/work';
import { isProposeOnlyView } from '../editor-runtime-view';
import { getSelection } from '../interfaces/editor';
import { EditorLensError } from '../interfaces/lens';
import { type Batch, History } from './history';
import {
  applyHistoryAction,
  buildOppositeReplayBatch,
  canMergeNativeHistory,
  carriedBack,
  collectSupersededEffectKeys,
  commitChangesHistoryTopStep,
  prepareHistoryBatch,
  runHistoricUpdate,
  settledParts,
  shouldSaveCommit,
  toChangeValue,
} from './history-batch-prep';
import { keyedHistoryCarets, mergeHistoryCarets } from './history-carets';
import { normalizeRestoredHistory } from './history-codec';
import {
  isHistoryChangeConfinedToLens,
  isHistoryEffectsConfinedToLens,
  isHistoryEntryConfinedToLens,
} from './history-confinement';
import { reconcileCoordinatorRestoredHistory } from './history-coordinator-restore';
import {
  endFirstWrite,
  isRedoFrozen,
  joinRedoFreeze,
  releaseFirstWrite,
  resolveFrozenRedo,
  settleFirstWrite,
  startFirstWrite,
} from './history-first-write';
import { forgetHistoryStep } from './history-forget';
import {
  mergeHistoryBatchGroups,
  shouldMergeBatch,
  shouldMergeCompositionBatch,
  shouldMergeExplicitBatch,
} from './history-merge-policy';
import {
  createHistoryReadApi,
  createNamedRecordRefChecker,
} from './history-named-refs';
import {
  clearHistorySessionOwners,
  flushHistorySessionOwners,
  getAdmittedSessionEffect,
  hasHistorySessionFlushOwners,
  isFlushingHistorySessionOwners,
  recordHistorySessionStepScope,
  registerHistorySessionOwner,
  withPreFlushedHistorySession,
} from './history-owners';
import { recordLocalHistoryRecordWriteIds } from './history-record-rebind';
import { checkedCarryProgram, historyReplaySchemaOf } from './history-replay';
import { cloneSelection, readHistoricSelection } from './history-selection';
import {
  hasOrphanedVerdictDrop,
  matchesRevertTarget,
  rebaseSelectiveUnsettleAndRest,
} from './history-selective';
import {
  readHeadRoots,
  readRevertRoots,
  resolveSelectiveEntryChange,
  simulateSelectiveRevert,
} from './history-selective-plan';
import {
  completeSelectiveHistoryAction,
  completeSelectiveHistoryRevert,
  isHistoryDepthEvicted,
  replaceHistoryHead,
  resolveHistoryStackEntries,
  writeHistory,
} from './history-selective-state';
import {
  assertNotHistoryRecord,
  recordHistoryStep,
  runSessionHistoryReplay,
} from './history-session-runner';
import {
  attachKeptHistoryRedo,
  beginHistoryReplay,
  captureHistoryState,
  clearHistoryState,
  completeHistoryAction,
  configureHistoryState,
  crossingDropCount,
  dropHistoryHead,
  dropPendingHistoryReplayEntry,
  historyFactsOf,
  historyStepId,
  knownHistoryStepId,
  markPendingHistoryReplayEdited,
  peekHistoryEntry,
  peekJoinableUndoEntry,
  publish,
  queueHistoryMapping,
  queuePendingHistoryReplayMapping,
  readPendingHistoryReplay,
  replaceHistoryState,
  replaceUndoStep,
  restoreHistoryState,
  settlePendingHistoryReplay,
  takeDroppedHistoryCauses,
  withHistoryFacts,
  withHistoryProgram,
  withHistoryStateDraft,
  withPublishedHistoryState,
} from './history-state';
import {
  historyCarriedOf,
  historyRefusalOf,
  historyRestOf,
  type HistoryStepAttribution,
  historyUnsettleOf,
  matchesHistoryScopeFilter,
  sameHistoryMergeScope,
  stepAttributionOf,
  withHistoryCarried,
  withHistoryRest,
  withHistoryUnsettle,
} from './history-step-id';
import { getHistoryRuntime } from './history-store';
import {
  allocateHistoryReplayRequest,
  allocateHistoryToken,
  BUSY_HISTORY_RESULT,
  blockedOf,
  COMMIT_ENTRIES,
  COMMIT_STEPS,
  COORDINATOR_RESTORES,
  commitStepWith,
  createHistoryControl,
  dropFailedHistoryHead,
  dropHistoryHeadStep,
  EMPTY_HISTORY_RESULT,
  FAILED_HISTORY_RESULT,
  getHistoryMaxDepth,
  getHistoryNewBatchDelay,
  type HistoryAction,
  type HistoryCoordinatorControlAction,
  type HistoryOptions,
  type HistoryPlugin,
  type HistoryPluginTypeProvider,
  type HistoryPluginTypes,
  type HistoryReplayClaim,
  type HistoryReplaySettlement,
  type HistoryStateApi,
  type HistoryTxApi,
  historyAction,
  historyCoordinatorControl,
  historyFirstWrite,
  historyRecord,
  historyReplayDrop,
  historyReplayRequest,
  historyReplaySettlement,
  historyRestore,
  historySelectiveAction,
  historySelectiveRevert,
  isOriginTracked,
  keptHistoryChange,
  ON_COMMIT_PUBLISHED,
  OUTSIDE_SCOPE_HISTORY_RESULT,
  type PreparedHistoryReplay,
  reportFailedHistoryReplay,
  resolveHistoryOptionsForEditor,
  type SelectiveHistoryActionToken,
  type SelectiveHistoryRevertToken,
  SKIPPED_HISTORY_RESULT,
  usesSelectiveReplay,
} from './history-tokens';

export type {
  HistoryBatchEntry,
  HistoryEntrySummary,
  HistoryMissingParentPolicy,
  HistoryReplayOptions,
  HistoryRevertOptions,
  HistoryRevertTarget,
  HistoryScopeFilter,
  HistorySessionOwner,
  HistorySessionReplay,
} from '..';
export type {
  HistoryOptions,
  HistoryPlugin,
  HistoryPluginTypeProvider,
  HistoryPluginTypes,
  HistoryStateApi,
  HistoryTxApi,
};

const createHistoryPlugin = <
  const TEnabled extends boolean | undefined = undefined,
>(
  options: HistoryOptions<TEnabled> = {}
): HistoryPlugin<TEnabled> => {
  const reduceHistory = ({
    after,
    before,
    commit,
    editor,
    schema,
  }: {
    after: EditorDocumentValue;
    before: EditorDocumentValue;
    commit: EditorCommit;
    editor: Editor;
    schema: EditorSchemaIdentity;
  }): PreparedHistoryReplay | undefined => {
    const runtime = getHistoryRuntime(editor);
    const anchorCapture = consumeAnchorHistoryCapture(commit);
    const commitCarets = consumeCommitCarets(commit);
    const carets = commitCarets
      ? keyedHistoryCarets(commitCarets, before, after)
      : null;

    const restoreTokenId = commit.annotations[historyRestore.key] as
      | number
      | undefined;
    const coordinatorControl = commit.annotations[
      historyCoordinatorControl.key
    ] as HistoryCoordinatorControlAction | undefined;
    const isCoordinatorRestore = typeof coordinatorControl === 'number';
    const schemaChanged = configureHistoryState(
      editor,
      getHistoryMaxDepth(resolveHistoryOptionsForEditor(options, editor)),
      schema
    );

    if (schemaChanged) dropPendingHistoryReplayEntry(editor);
    if (
      restoreTokenId === undefined &&
      !isCoordinatorRestore &&
      (schemaChanged || runtime.pendingSchemaActivation !== undefined)
    ) {
      runtime.lastAutomaticGroupTime = undefined;
      return undefined;
    }

    const firstWrite = historyFirstWrite.of(commit);

    // A first write's answer can land while the user types, so its commit
    // keeps the typing clock and the typing stays one step.
    if (firstWrite?.write.identity) {
      const endsUndo = settleFirstWrite(
        editor,
        firstWrite.write.identity,
        firstWrite.end
      );

      ON_COMMIT_PUBLISHED.set(commit, () => {
        firstWrite.published = true;
        endFirstWrite(
          firstWrite.write,
          firstWrite.end,
          endsUndo ? firstWrite.undo : null
        );
      });
      return undefined;
    }

    const { recordSets } = getCompiledEditorSchema(editor);
    const { stateFields } = getPluginRegistry(editor);
    const keepSharedRegisterKey = (key: string) => {
      const registration = stateFields.get(key);

      return registration
        ? getStateFieldRuntime(registration.field).history !== 'skip'
        : true;
    };
    const kept = (change: DocumentChange) =>
      filterDocumentChangeRegisterKeys(
        withoutRetainedRecordSets(change, recordSets),
        keepSharedRegisterKey
      );
    const changes = kept(commit.changes);
    let cachedInverse: DocumentChange | undefined;
    const getInverse = (): DocumentChange => {
      if (cachedInverse === undefined) {
        cachedInverse = kept(commit.inverseChanges);
      }

      return cachedInverse;
    };
    const facts = getEditorCommitFacts(commit);
    const inverseFacts = (change: DocumentChange) =>
      cachedInverse !== undefined && change === cachedInverse
        ? flipFacts(facts)
        : undefined;
    const effects = commit.effects.filter(
      (effect) => getEffectTypeRuntime(effect.type).history !== 'skip'
    );
    const action = commit.annotations[historyAction.key] as
      | HistoryAction
      | undefined;
    const dropped = commit.annotations[historyReplayDrop.key] as
      | HistoryAction
      | undefined;
    const replayRequest = commit.annotations[historyReplayRequest.key] as
      | number
      | undefined;
    const replayClaimRequest = commit.annotations[historyReplayClaim.key] as
      | number
      | undefined;
    const replaySettlement = commit.annotations[historyReplaySettlement.key] as
      | HistoryReplaySettlement
      | undefined;

    if (replayClaimRequest !== undefined) {
      const replayClaim = runtime.pendingReplayClaims.get(
        replayClaimRequest
      ) as HistoryReplayClaim | undefined;
      if (!replayClaim) {
        throw new Error('History replay claim is missing its owning request.');
      }
      beginHistoryReplay(editor, {
        ...replayClaim,
        claimVersion: commit.version,
      });
      runtime.lastAutomaticGroupTime = undefined;
      return undefined;
    }

    if (replaySettlement) {
      if (replaySettlement.status === 'applied' && !changes.empty) {
        recordLocalHistoryRecordWriteIds(editor, changes);
      }
      const claim = readPendingHistoryReplay(editor);
      const identity = settlePendingHistoryReplay(editor, {
        ...(replaySettlement.status === 'applied'
          ? { after, change: getInverse(), effects, forward: changes }
          : {}),
        request: replaySettlement.request,
        status: replaySettlement.status,
      });

      runtime.lastAutomaticGroupTime = undefined;
      // An applied undo confirms its step and lets its first write go, even
      // when a mapping removed the step meanwhile, so a redo the step froze
      // clears and a late answer of that write changes nothing.
      if (
        (replaySettlement.status === 'applied' ||
          replaySettlement.status === 'skipped') &&
        claim?.direction === 'undo'
      ) {
        const step = claim.identity;

        if (!identity) settleFirstWrite(editor, step, 'confirmed');
        ON_COMMIT_PUBLISHED.set(commit, () => releaseFirstWrite(step));
      }
      if (identity && claim) {
        COMMIT_STEPS.set(commit, { how: claim.direction, identity });
      }
      return identity && claim
        ? Object.freeze({
            receipt: Object.freeze({
              claimVersion: claim.claimVersion,
              group: identity,
              kind: 'session' as const,
              selection: null,
              version: commit.version,
            }),
            request: replaySettlement.request,
          })
        : undefined;
    }

    if (restoreTokenId !== undefined) {
      assertNotHistoryRecord(commit);
      let restoredHistory: History | undefined;

      for (const updateId of getActiveEditorUpdateIds(editor)) {
        restoredHistory = runtime.stagedRestores
          .get(updateId)
          ?.get(restoreTokenId);
        if (restoredHistory) break;
      }

      if (!restoredHistory) {
        throw new Error('History restore is missing its staged value.');
      }

      dropPendingHistoryReplayEntry(editor);
      replaceHistoryState(
        editor,
        normalizeRestoredHistory(editor, restoredHistory, after, schema),
        after
      );
      runtime.lastAutomaticGroupTime = undefined;
      return undefined;
    }

    if (isCoordinatorRestore) {
      const staged = COORDINATOR_RESTORES.get(coordinatorControl);

      if (!staged) {
        throw new Error(
          'Coordinator history restore is missing its staged value.'
        );
      }

      dropPendingHistoryReplayEntry(editor);
      const savedDoc = staged.savedDocument;
      const normalized = normalizeRestoredHistory(
        editor,
        staged.history,
        savedDoc,
        schema
      );

      replaceHistoryState(editor, normalized, savedDoc);
      const diff = kept(
        documentChangeBetween(savedDoc, after, {
          isSetValued: historyReplaySchemaOf(editor).isSetValued,
        })
      );

      if (!diff.empty) {
        reconcileCoordinatorRestoredHistory({
          after,
          diff,
          editor,
          kept,
          savedDoc,
          savedRecords: staged.savedRecords,
        });
      }
      staged.applied = true;
      runtime.lastAutomaticGroupTime = undefined;
      return undefined;
    }

    if (coordinatorControl === 'all') {
      const pending = readPendingHistoryReplay(editor);

      if (pending?.direction === 'undo') {
        const step = pending.identity;

        settleFirstWrite(editor, step, 'confirmed');
        ON_COMMIT_PUBLISHED.set(commit, () => releaseFirstWrite(step));
      }
      dropPendingHistoryReplayEntry(editor);
      const latest = captureHistoryState(editor);

      if (latest) {
        publish(editor, latest, {
          evictedDepth: false,
          pendingReplay: null,
          redoFreeze: null,
          redos: null,
          undos: null,
        });
      }
      runtime.lastAutomaticGroupTime = undefined;
      return undefined;
    }

    if (coordinatorControl === 'redos') {
      const store = captureHistoryState(editor);

      if (store?.pendingReplay) {
        markPendingHistoryReplayEdited(editor);
      }
      const latest = captureHistoryState(editor);

      if (latest && (latest.redos !== null || latest.redoFreeze !== null)) {
        publish(editor, latest, { redoFreeze: null, redos: null });
      }
      runtime.lastAutomaticGroupTime = undefined;
      return undefined;
    }

    if (commit.annotations[documentReplacement.key]) {
      assertNotHistoryRecord(commit);
      dropPendingHistoryReplayEntry(editor);
      replaceHistoryState(
        editor,
        {
          redos: [],
          schema: captureHistoryState(editor)?.schema ?? schema,
          undos: [],
        },
        after
      );
      runtime.lastAutomaticGroupTime = undefined;
      return undefined;
    }

    if (dropped) {
      runtime.lastAutomaticGroupTime = undefined;
      dropHistoryHead(editor, dropped === 'undo' ? 'undos' : 'redos', after);
      return undefined;
    }

    const selectiveAction = historySelectiveAction.of(commit);

    if (selectiveAction) {
      runtime.lastAutomaticGroupTime = undefined;
      const source = selectiveAction.direction === 'undo' ? 'undos' : 'redos';
      const destination =
        selectiveAction.direction === 'undo' ? 'redos' : 'undos';
      const { oppositeBatch: builtOpposite, oppositeChange } =
        buildOppositeReplayBatch({
          after,
          base: selectiveAction.base,
          batch: selectiveAction.batch,
          before,
          commit,
          direction: selectiveAction.direction,
          editor,
          effects,
          getInverse,
          inverseFacts,
          kept,
          rest: selectiveAction.rest,
          unsettle: selectiveAction.unsettle,
        });
      const oppositeBatch: Batch | null =
        oppositeChange.empty && effects.length === 0 ? null : builtOpposite;

      recordLocalHistoryRecordWriteIds(editor, changes);
      completeSelectiveHistoryAction(
        editor,
        source,
        destination,
        selectiveAction.index,
        selectiveAction.identity,
        oppositeBatch,
        after,
        { after, before, change: changes }
      );
      COMMIT_STEPS.set(commit, {
        how: selectiveAction.direction,
        identity: selectiveAction.identity,
      });

      return Object.freeze({
        receipt: Object.freeze({
          group: selectiveAction.identity,
          kind: 'document' as const,
          selection: readHistoricSelection(
            editor,
            selectiveAction.batch,
            selectiveAction.direction === 'undo' ? 'before' : 'after'
          ),
          version: commit.version,
        }),
        request: selectiveAction.request,
      });
    }

    const selectiveRevert = historySelectiveRevert.of(commit);

    if (selectiveRevert) {
      runtime.lastAutomaticGroupTime = undefined;
      const inverse = getInverse();
      const oppositeBatch: Batch | null =
        inverse.empty && effects.length === 0
          ? null
          : {
              change: inverse,
              effects: effects.toReversed().map(invertEffect),
              selectionAfter: selectiveRevert.selectionAfter,
              ...(selectiveRevert.selectionAfterRoot
                ? { selectionAfterRoot: selectiveRevert.selectionAfterRoot }
                : {}),
              selectionBefore: selectiveRevert.selectionBefore,
              ...(selectiveRevert.selectionBeforeRoot
                ? { selectionBeforeRoot: selectiveRevert.selectionBeforeRoot }
                : {}),
            };

      recordLocalHistoryRecordWriteIds(editor, changes);
      completeSelectiveHistoryRevert(
        editor,
        selectiveRevert.indices,
        oppositeBatch,
        selectiveRevert.revertAttribution,
        after,
        { after, before, change: changes }
      );

      return Object.freeze({
        receipt: Object.freeze({
          group: {},
          kind: 'document' as const,
          selection: null,
          version: commit.version,
        }),
        request: selectiveRevert.request,
      });
    }

    if (action) {
      runtime.lastAutomaticGroupTime = undefined;
      if (!replayRequest) {
        throw new Error('History replay requires its owning service request.');
      }
      const source = action === 'undo' ? 'undos' : 'redos';
      const destination = action === 'undo' ? 'redos' : 'undos';
      const entry = peekHistoryEntry(editor, source, replayRequest);
      const batch = entry?.batch;

      if (!batch) {
        throw new Error(`Missing history batch for ${action}.`);
      }

      const { oppositeBatch, unsettled } = buildOppositeReplayBatch({
        after,
        base: entry.base,
        batch,
        before,
        commit,
        direction: action,
        editor,
        effects,
        getInverse,
        inverseFacts,
        kept,
        rest: historyRestOf(batch),
        unsettle: historyUnsettleOf(batch),
      });

      recordLocalHistoryRecordWriteIds(editor, changes);
      completeHistoryAction(
        editor,
        source,
        destination,
        oppositeBatch,
        after,
        unsettled,
        replayRequest,
        { after, before, change: changes }
      );
      COMMIT_STEPS.set(commit, { how: action, identity: entry.identity });
      return Object.freeze({
        receipt: Object.freeze({
          group: entry.identity,
          kind: 'document' as const,
          selection: readHistoricSelection(
            editor,
            batch,
            action === 'undo' ? 'before' : 'after'
          ),
          version: commit.version,
        }),
        request: replayRequest,
      });
    }

    const originTracked = isOriginTracked(
      commit.origin,
      resolveHistoryOptionsForEditor(options, editor)
    );

    if (
      !originTracked ||
      !shouldSaveCommit(
        editor,
        before,
        commit,
        effects,
        Boolean(anchorCapture?.recovery)
      )
    ) {
      assertNotHistoryRecord(commit);
      if (commit.changed.hasAny('snapshot')) {
        runtime.lastAutomaticGroupTime = undefined;
      }

      if (!commit.tags.includes('historic')) {
        const supersededEffectKeys = collectSupersededEffectKeys(
          editor,
          commit
        );

        if (!changes.empty) {
          queuePendingHistoryReplayMapping(editor, before, changes, after);
        }
        if (!changes.empty || supersededEffectKeys) {
          const otherWriter = isForeignHistoryWriterCommit(commit);
          const isRestore =
            commit.origin === 'history-undo' ||
            commit.origin === 'history-revert' ||
            commit.tags.includes('history-restore');

          queueHistoryMapping(editor, changes, after, {
            absorbDeleted:
              !otherWriter && commit.tags.includes(HISTORY_ABSORB_DELETED_TAG),
            before,
            facts,
            isRestore,
            otherWriter,
            supersededEffectKeys,
          });
        }
      }
      return undefined;
    }

    if (
      effects.length === 0 &&
      !anchorCapture?.recovery &&
      isInternalDocumentChangeNoop(changes, before)
    ) {
      if (
        commit.changed.hasAny('selection') ||
        commit.changed.hasAny('marks')
      ) {
        runtime.lastAutomaticGroupTime = undefined;
      }

      if (!commit.tags.includes('historic')) {
        const supersededEffectKeys = collectSupersededEffectKeys(
          editor,
          commit
        );

        if (supersededEffectKeys) {
          queueHistoryMapping(editor, DocumentChange.empty, after, {
            before,
            facts,
            otherWriter: isForeignHistoryWriterCommit(commit),
            supersededEffectKeys,
          });
        }
      }
      return undefined;
    }

    const sessionEffects = effects.filter(
      (effect) => getEffectTypeRuntime(effect.type).history === 'session'
    );

    if (sessionEffects.length > 1) {
      throw new Error(
        'A history batch can contain at most one session history effect.'
      );
    }

    const inverse = getInverse();
    const prepared = prepareHistoryBatch(inverse, commit, effects);

    if (!prepared) return undefined;

    const pendingReplayEdited = markPendingHistoryReplayEdited(editor);
    if (pendingReplayEdited && !changes.empty) {
      queuePendingHistoryReplayMapping(editor, before, changes, after, false);
    }
    const parts = settledParts(commit, kept);
    const partedBatch = parts?.change
      ? { ...prepared.batch, change: parts.change }
      : prepared.batch;
    const carried = carriedBack(
      getEditorCommitCarriedRuns(commit),
      partedBatch.change,
      after
    );
    const checked =
      !parts && carried?.carried.length === 1
        ? checkedCarryProgram(
            historyReplaySchemaOf(editor),
            after,
            partedBatch.change,
            carried.carried[0]
          )
        : undefined;
    const preparedBatch = withHistoryCarried(
      withHistoryRest(
        withHistoryUnsettle(
          withHistoryFacts(
            withHistoryProgram(partedBatch, checked?.program),
            inverseFacts(partedBatch.change)
          ),
          parts?.unsettle
        ),
        parts?.rest
      ),
      checked ? [checked.run] : carried?.carried
    );
    const takesBackCommit =
      preparedBatch.change === inverse &&
      getInternalDocumentChangeRecords(inverse).size === 0 &&
      getV4RecordSteps(inverse).length === 0;
    const withRetainedRecords = (target: typeof after) =>
      getValueRecords(target) === getValueRecords(after)
        ? target
        : withValueRecords(deriveValue(target, {}), getValueRecords(after));
    const currentTime = globalThis.performance.now();
    const currentStartedAt = getEditorCommitStartedAt(commit);
    const previousAutomaticGroupTime = runtime.lastAutomaticGroupTime;
    const explicitMerge = commit.tags.includes('history-merge');
    // A settling commit stands alone, so redo works its settlement out again
    // from the change that settled and from nothing merged with it.
    const settles =
      commit.tags.includes(DOCUMENT_SETTLED_TAG) ||
      getEditorCommitRest(commit) !== null;
    // A step that carries a run stands alone too, so the runs stay in the
    // coordinates of the one change they describe.
    const activeUpdateIds = getActiveEditorUpdateIds(editor);
    const isolate =
      commit.tags.includes('history-isolate') ||
      activeUpdateIds.some(updateIsolatesHistory);
    const explicitPush =
      commit.tags.includes('history-push') ||
      settles ||
      isolate ||
      carried !== null;
    const textInput =
      commit.tags.includes('native-text-input') ||
      commit.tags.includes('dom-text-input');
    const composition = commit.tags.includes('composition');
    const effectsCompatible = false;
    const withinAutomaticWindow =
      previousAutomaticGroupTime !== undefined &&
      Math.max(0, currentStartedAt - previousAutomaticGroupTime) <=
        getHistoryNewBatchDelay(
          resolveHistoryOptionsForEditor(options, editor)
        );
    // Resolving the top undo entry maps it through every change queued since
    // it was made, so only a commit that can still merge pays for that.
    const canMerge =
      !pendingReplayEdited &&
      sessionEffects.length === 0 &&
      !explicitPush &&
      (explicitMerge ||
        withinAutomaticWindow ||
        prepared.group?.native?.composition !== undefined);
    const lastEntry = canMerge ? peekJoinableUndoEntry(editor) : undefined;

    for (const cause of takeDroppedHistoryCauses(editor)) {
      reportFailedHistoryReplay(editor, 'undo', cause);
    }
    const lastEntryHasSessionEffect = lastEntry?.batch.effects.some(
      (effect) => getEffectTypeRuntime(effect.type).history === 'session'
    );
    const nativeMerge = canMergeNativeHistory(
      prepared.group?.native,
      lastEntry?.group?.native,
      withinAutomaticWindow
    );
    const compositionMerge = Boolean(
      prepared.group?.native?.composition !== undefined &&
      prepared.group.native.origin === lastEntry?.group?.native?.origin &&
      prepared.group.native.composition ===
        lastEntry?.group?.native?.composition
    );
    const commitTxId =
      typeof commit.annotations.txId === 'string'
        ? commit.annotations.txId
        : typeof commit.annotations.txid === 'string'
          ? commit.annotations.txid
          : undefined;
    const commitAttribution: HistoryStepAttribution = Object.freeze({
      ...(commit.author !== undefined ? { author: commit.author } : {}),
      ...(commit.origin !== undefined ? { origin: commit.origin } : {}),
      timestamp: Date.now(),
      ...(commitTxId !== undefined ? { txId: commitTxId } : {}),
    });
    const merge =
      !pendingReplayEdited &&
      lastEntry != null &&
      sameHistoryMergeScope(
        commitAttribution,
        stepAttributionOf(lastEntry.identity)
      ) &&
      !lastEntry.group?.closed &&
      !historyUnsettleOf(lastEntry.batch) &&
      !historyCarriedOf(lastEntry.batch) &&
      !lastEntryHasSessionEffect &&
      sessionEffects.length === 0 &&
      !explicitPush &&
      (explicitMerge
        ? shouldMergeExplicitBatch(
            preparedBatch,
            prepared.group,
            lastEntry.batch,
            lastEntry.group,
            textInput && !composition,
            effectsCompatible
          )
        : nativeMerge &&
          (compositionMerge
            ? shouldMergeCompositionBatch(prepared.group, lastEntry.group)
            : preparedBatch.effects.length === 0 &&
              shouldMergeBatch(
                preparedBatch,
                prepared.group,
                lastEntry.batch,
                lastEntry.group,
                effectsCompatible
              )));

    const savedEdges = {
      after: {
        root: preparedBatch.selectionAfterRoot,
        selection: preparedBatch.selectionAfter,
      },
      before: {
        root: preparedBatch.selectionBeforeRoot,
        selection: preparedBatch.selectionBefore,
      },
    };

    if (lastEntry && merge) {
      COMMIT_ENTRIES.set(commit, {
        after: savedEdges.after,
        before: {
          root: lastEntry.batch.selectionBeforeRoot,
          selection: lastEntry.batch.selectionBefore,
        },
        entry: lastEntry.identity,
        how: 'merge',
        made: getAuthoredUpdateView(editor),
      });
      if (knownHistoryStepId(lastEntry.identity)) {
        COMMIT_STEPS.set(commit, {
          how: 'merge',
          identity: lastEntry.identity,
        });
      }

      const { selectionAfterRoot: _selectionAfterRoot, ...previousBatch } =
        lastEntry.batch;
      const factsOf = (batch: Batch): ChangeFacts =>
        historyFactsOf(batch) ?? UNKNOWN_FACTS;
      const mergedBatch = {
        ...previousBatch,
        change: collapseHistoryRegisterSteps(
          preparedBatch.change.compose(
            lastEntry.batch.change,
            toChangeValue(after)
          )
        ),
        effects: [...preparedBatch.effects, ...lastEntry.batch.effects],
        selectionAfter: preparedBatch.selectionAfter,
        ...(preparedBatch.selectionAfterRoot
          ? { selectionAfterRoot: preparedBatch.selectionAfterRoot }
          : {}),
      };
      const mergedGroup = mergeHistoryBatchGroups(
        lastEntry.group,
        prepared.group
      );
      const previousRecovery = mapAnchorHistoryRecovery(
        lastEntry.recovery,
        'after',
        { after, before: lastEntry.base, change: changes, facts: null }
      );
      const currentRecovery = anchorCapture?.recovery
        ? mapAnchorHistoryRecovery(anchorCapture.recovery, 'before', {
            after: lastEntry.batch.change.apply(toChangeValue(lastEntry.base)),
            before: lastEntry.base,
            change: lastEntry.batch.change,
            facts: null,
          })
        : null;
      const mergedRecovery = mergeAnchorHistoryRecovery(
        previousRecovery,
        currentRecovery,
        lastEntry.anchorCeiling
      );

      const mergedFacts = composeFacts(
        preparedBatch.change,
        factsOf(preparedBatch),
        lastEntry.batch.change,
        factsOf(lastEntry.batch)
      );

      const joined = withHistoryFacts(mergedBatch, mergedFacts);

      replaceHistoryHead(editor, joined, after, {
        anchorCeiling: lastEntry.anchorCeiling,
        attribution: commitAttribution,
        carets: mergeHistoryCarets(
          editor,
          {
            batch: lastEntry.batch,
            carets: lastEntry.carets,
            undo: () => ({
              after: lastEntry.batch.change.apply(
                toChangeValue(lastEntry.base)
              ) as EditorDocumentValue,
              before: lastEntry.base,
              change: lastEntry.batch.change,
            }),
          },
          {
            batch: preparedBatch,
            carets,
            redo: () => ({ after, before: lastEntry.base, change: changes }),
          }
        ),
        clearRedos: true,
        commit: { after, before, change: changes },
        group: mergedGroup,
        recovery: mergedRecovery,
        ...(takesBackCommit && lastEntry.restores
          ? { restores: withRetainedRecords(lastEntry.restores) }
          : {}),
      });
    } else {
      const recordToken = historyRecord.of(commit);
      const freezes =
        !!recordToken?.write &&
        !pendingReplayEdited &&
        !!captureHistoryState(editor)?.redos;
      const identity = writeHistory(editor, preparedBatch, after, {
        anchorCeiling: anchorCapture?.anchorCeiling ?? 0,
        attribution: commitAttribution,
        carets,
        clearRedos: !freezes,
        commit: { after, before, change: changes },
        group: isolate
          ? Object.freeze({
              ...(prepared.group ?? { kind: 'document', roots: [] }),
              closed: true,
            })
          : settles && prepared.group
            ? Object.freeze({ ...prepared.group, closed: true })
            : prepared.group,
        recovery: anchorCapture?.recovery ?? null,
        ...(takesBackCommit ? { restores: withRetainedRecords(before) } : {}),
      });

      if (freezes) joinRedoFreeze(editor, identity);
      if (recordToken) {
        recordHistorySessionStepScope(
          identity,
          recordToken.scope,
          recordToken.fallbackToRoot
        );
        ON_COMMIT_PUBLISHED.set(commit, () => {
          recordToken.published = true;
          if (recordToken.write) startFirstWrite(recordToken.write, identity);
        });
      }
      COMMIT_STEPS.set(commit, { how: 'push', identity });
      COMMIT_ENTRIES.set(commit, {
        ...savedEdges,
        entry: identity,
        how: 'push',
        made: getAuthoredUpdateView(editor),
      });
    }
    if (
      isolate ||
      settles ||
      carried !== null ||
      preparedBatch.effects.length > 0 ||
      activeUpdateIds.some(updateBreaksAutomaticHistory)
    ) {
      runtime.lastAutomaticGroupTime = undefined;
    } else {
      runtime.lastAutomaticGroupTime = currentTime;
    }

    return undefined;
  };
  return definePlugin('history', {
    api({ editor }) {
      const runtime = getHistoryRuntime(editor);
      const applyReplay = (direction: HistoryAction): HistoryOutcome => {
        const request = allocateHistoryReplayRequest();
        let hasEntry = false;
        let failedAt: 'commit' | 'replay' | null = null;
        let blocked: HistoryOutcome | null = null;
        const attempt = (canonical: boolean, trial?: SpeculativeUpdate) => {
          failedAt = null;
          return blockedOf(
            editor,
            (tx) => {
              try {
                hasEntry = applyHistoryAction(
                  editor,
                  tx,
                  direction,
                  getEditorUpdateRoot(editor),
                  request,
                  canonical
                );
              } catch (error) {
                failedAt = 'replay';
                throw error;
              }
              failedAt = 'commit';
            },
            {
              origin: direction === 'undo' ? 'history-undo' : 'history-redo',
              speculative: trial,
            }
          );
        };

        const replayEntry = () => {
          try {
            return attempt(false);
          } catch (error) {
            if (
              !failedAt ||
              !(error instanceof EditorNoncanonicalChangeError)
            ) {
              throw error;
            }
            runtime.preparedReplays.delete(request);
            return attempt(true);
          }
        };

        const trial: SpeculativeUpdate = { committed: false };
        let keptError: Readonly<{ value: unknown }> | null = null;

        try {
          const kept =
            direction === 'redo'
              ? attachKeptHistoryRedo(editor, request)
              : null;

          if (kept) {
            try {
              attempt(false, trial);
            } catch (error) {
              if (runtime.preparedReplays.has(request) || trial.committed) {
                throw error;
              }
              if (failedAt && !(error instanceof EditorSchemaValidationError)) {
                keptError = { value: error };
              }
            } finally {
              kept.detach();
            }
            if (!runtime.preparedReplays.has(request)) {
              const release = kept.fallBack();

              countCoreWork('keptRedoFallbacks');
              try {
                blocked = replayEntry();
              } finally {
                if (!runtime.preparedReplays.has(request)) release();
              }
            }
          } else {
            blocked = replayEntry();
          }
        } catch (error) {
          runtime.preparedReplays.delete(request);
          if (!failedAt) throw error;
          if (failedAt === 'replay') {
            dropFailedHistoryHead(editor, direction, error);
          } else {
            reportFailedHistoryReplay(editor, direction, error);
          }
          return FAILED_HISTORY_RESULT;
        }
        if (keptError) {
          reportFailedHistoryReplay(editor, direction, keptError.value);
        }
        if (blocked) return blocked;
        if (!hasEntry) return EMPTY_HISTORY_RESULT;

        const receipt = runtime.preparedReplays.get(request);
        runtime.preparedReplays.delete(request);
        if (!receipt) {
          throw new Error('History replay completed without a receipt.');
        }
        const result = Object.freeze({
          status: 'applied',
        }) satisfies HistoryOutcome;

        recordEditorHistoryReplayReceipt(result, receipt);
        return result;
      };
      const replaySession = (
        direction: HistoryAction,
        entry: NonNullable<ReturnType<typeof peekHistoryEntry>>,
        sessionEffect: EditorEffect,
        scopedReplayOptions?: HistoryReplayOptions,
        singleStep = false
      ): HistoryResult =>
        runSessionHistoryReplay({
          direction,
          editor,
          entry,
          replayHead,
          replaySelective,
          runtime,
          scopedReplayOptions,
          sessionEffect,
          singleStep,
        });
      const prepareHistoryReplay = (
        direction: HistoryAction,
        label: 'replay' | 'revert',
        shouldFlush: boolean
      ): HistoryOutcome | null => {
        const owner = getEditorRuntimeOwner(editor);

        if (editor !== owner && editor.read.view.isReadOnly()) {
          return Object.freeze({ reason: 'read-only', status: 'blocked' });
        }
        if (isProposeOnlyView(editor)) {
          return Object.freeze({ reason: 'propose-only', status: 'blocked' });
        }
        if (isInTransaction(owner) || isBuildingTransactionSpec(owner)) {
          throw new Error(
            `History ${label} cannot run inside editor.update or a transaction spec.`
          );
        }
        if (
          readPendingHistoryReplay(editor) ||
          isFlushingHistorySessionOwners(editor)
        ) {
          return BUSY_HISTORY_RESULT;
        }
        if (shouldFlush) {
          flushHistorySessionOwners(editor, direction);
          if (editor !== owner && editor.read.view.isReadOnly()) {
            return Object.freeze({ reason: 'read-only', status: 'blocked' });
          }
          if (isProposeOnlyView(editor)) {
            return Object.freeze({ reason: 'propose-only', status: 'blocked' });
          }
          if (readPendingHistoryReplay(editor)) return BUSY_HISTORY_RESULT;
        }

        return null;
      };
      const checkMatchEntry = (
        direction: HistoryAction,
        batch: Batch,
        matchEntry: HistoryReplayOptions['matchEntry']
      ): HistoryOutcome | null => {
        if (!matchEntry) return null;
        try {
          return matchEntry(batch, direction)
            ? null
            : OUTSIDE_SCOPE_HISTORY_RESULT;
        } catch (error) {
          reportFailedHistoryReplay(editor, direction, error);
          return FAILED_HISTORY_RESULT;
        }
      };
      const replayHead = (
        direction: HistoryAction,
        shouldFlush = true,
        scopedReplayOptions?: HistoryReplayOptions
      ): HistoryResult => {
        const singleStep = isSingleStepHistoryReplay(editor);
        const blockedPreFlight = prepareHistoryReplay(
          direction,
          'replay',
          shouldFlush
        );

        if (blockedPreFlight) return blockedPreFlight;

        const owner = getEditorRuntimeOwner(editor);
        const lensSession = getViewLensSession(editor);

        let entry: ReturnType<typeof peekHistoryEntry>;
        const drops = crossingDropCount(editor);
        const frozenRedo = () => {
          if (direction !== 'redo' || !isRedoFrozen(editor)) return null;

          return resolveFrozenRedo(editor)
            ? BUSY_HISTORY_RESULT
            : EMPTY_HISTORY_RESULT;
        };

        try {
          const stack = direction === 'undo' ? 'undos' : 'redos';
          const frozen = frozenRedo();

          if (frozen) return frozen;
          entry = peekHistoryEntry(editor, stack);
          while (
            entry &&
            entry.batch.effects.length === 0 &&
            !entry.batch.change.empty &&
            keptHistoryChange(editor, entry.batch.change).empty
          ) {
            dropHistoryHeadStep(editor, direction, {
              ignoreGuardRefusals: true,
            });
            if (singleStep) return SKIPPED_HISTORY_RESULT;
            // A commit listener can record during the drop.
            if (readPendingHistoryReplay(editor)) return BUSY_HISTORY_RESULT;
            const frozenAfterDrop = frozenRedo();

            if (frozenAfterDrop) return frozenAfterDrop;
            const head = peekHistoryEntry(editor, stack);

            if (head?.identity === entry.identity) return FAILED_HISTORY_RESULT;
            entry = head;
          }
        } catch (error) {
          dropFailedHistoryHead(editor, direction, error);
          return FAILED_HISTORY_RESULT;
        }
        if (crossingDropCount(editor) !== drops) return FAILED_HISTORY_RESULT;

        if (!entry) return EMPTY_HISTORY_RESULT;

        const preservedRefusal = historyRefusalOf(entry.batch);

        if (
          lensSession &&
          !isHistoryEntryConfinedToLens(editor, lensSession, entry)
        ) {
          return Object.freeze({ reason: 'read-only', status: 'blocked' });
        }

        const matchBlocked = checkMatchEntry(
          direction,
          entry.batch,
          scopedReplayOptions?.matchEntry
        );

        if (matchBlocked) return matchBlocked;

        if (preservedRefusal) {
          if (preservedRefusal.reason === 'root-content-diverged') {
            return Object.freeze({
              reason: preservedRefusal.reason,
              status: 'blocked',
            });
          }
          const stillMissing = preservedRefusal.missingParents.filter(
            (id) => lookupElementId(owner, id) === null
          );

          if (stillMissing.length > 0) {
            return Object.freeze({
              missingParents: Object.freeze(stillMissing),
              reason: preservedRefusal.reason,
              status: 'blocked',
            });
          }

          return replaySelective(
            direction,
            { onMissingParent: 'block' },
            false
          );
        }

        const sessionEffect = entry.batch.effects.find(
          (effect) => getEffectTypeRuntime(effect.type).history === 'session'
        );

        return sessionEffect
          ? replaySession(
              direction,
              entry,
              sessionEffect,
              scopedReplayOptions,
              singleStep
            )
          : applyReplay(direction);
      };
      const replay = (
        direction: HistoryAction,
        shouldFlush = true,
        scopedReplayOptions?: HistoryReplayOptions
      ): HistoryResult => {
        try {
          return replayHead(direction, shouldFlush, scopedReplayOptions);
        } finally {
          for (const cause of takeDroppedHistoryCauses(editor)) {
            reportFailedHistoryReplay(editor, direction, cause);
          }
        }
      };

      const replayEntryAtIndex = (
        direction: HistoryAction,
        entries: ReturnType<typeof resolveHistoryStackEntries>['entries'],
        targetIndex: number,
        onMissingParent?: HistoryMissingParentPolicy,
        replayOptions?: HistoryReplayOptions
      ): HistoryResult => {
        const owner = getEditorRuntimeOwner(editor);
        const targetEntry = entries[targetIndex];
        const hasSessionEffect = targetEntry.batch.effects.some(
          (effect) => getEffectTypeRuntime(effect.type).history === 'session'
        );

        const preservedRefusal = historyRefusalOf(targetEntry.batch);

        const orphanedVerdict =
          targetIndex === 0 &&
          hasOrphanedVerdictDrop(
            targetEntry.base,
            targetEntry.batch.change,
            historyReplaySchemaOf(editor).isSetValued
          );

        if (targetIndex === 0) {
          if (
            hasSessionEffect ||
            (!preservedRefusal &&
              !orphanedVerdict &&
              (onMissingParent === undefined || onMissingParent === 'block'))
          ) {
            return replay(
              direction,
              false,
              usesSelectiveReplay(replayOptions) ||
                replayOptions?.matchEntry !== undefined
                ? replayOptions
                : undefined
            );
          }
        } else if (hasSessionEffect) {
          return Object.freeze({
            reason: 'session-effect-unsupported',
            status: 'blocked',
          });
        }

        const mode = onMissingParent ?? 'block';
        const currentDoc = getEditorDocumentValue(owner);
        const schema = historyReplaySchemaOf(editor);
        const rebased = resolveSelectiveEntryChange({
          entries,
          index: targetIndex,
          isSetValued: schema.isSetValued,
          mode,
          owner,
          simDoc: currentDoc,
        });

        if (!rebased.ok) {
          return Object.freeze({
            ...(rebased.missingParents.length > 0 &&
            rebased.reason !== 'root-content-diverged'
              ? { missingParents: Object.freeze([...rebased.missingParents]) }
              : {}),
            reason: rebased.reason,
            status: 'blocked',
          });
        }

        const appliedChange = keptHistoryChange(editor, rebased.change);
        let candidateDoc: EditorDocumentValue;

        try {
          candidateDoc = appliedChange.empty
            ? currentDoc
            : appliedChange.apply(currentDoc);
          const schemaRead: typeof editor.read.schema = editor.read.schema;

          schemaRead.assertDocument(candidateDoc);
        } catch {
          if (mode === 'skip' && rebased.missingParents.length > 0) {
            return Object.freeze({
              missingParents: Object.freeze([...rebased.missingParents]),
              reason: 'invalid-after-skip',
              status: 'blocked',
            });
          }

          return FAILED_HISTORY_RESULT;
        }

        const lensSession = getViewLensSession(editor);

        if (
          lensSession &&
          (!isHistoryEffectsConfinedToLens(
            editor,
            lensSession,
            targetEntry.batch.effects,
            targetEntry.identity
          ) ||
            !isHistoryChangeConfinedToLens(
              owner,
              lensSession,
              currentDoc,
              candidateDoc,
              appliedChange
            ))
        ) {
          return Object.freeze({ reason: 'read-only', status: 'blocked' });
        }

        const matchBlocked = checkMatchEntry(
          direction,
          targetEntry.batch,
          replayOptions?.matchEntry
        );

        if (matchBlocked) return matchBlocked;

        const request = allocateHistoryReplayRequest();
        const root = getEditorUpdateRoot(editor);
        const rebasedBatch: Batch = {
          ...targetEntry.batch,
          change: appliedChange,
        };
        const rawUnsettle =
          direction === 'undo'
            ? historyUnsettleOf(targetEntry.batch)
            : undefined;
        const rawRest =
          direction === 'undo' ? historyRestOf(targetEntry.batch) : undefined;
        let rebasedUnsettle: DocumentChange | undefined;
        let rebasedRest: DocumentChange | undefined;

        if (rawUnsettle) {
          const rebasedParts = rebaseSelectiveUnsettleAndRest(
            entries,
            targetIndex,
            rawUnsettle,
            rawRest,
            currentDoc,
            schema.isSetValued,
            mode
          );

          if (rebasedParts.unsettle) {
            rebasedUnsettle = keptHistoryChange(editor, rebasedParts.unsettle);
          }
          if (rebasedParts.rest) {
            rebasedRest = keptHistoryChange(editor, rebasedParts.rest);
          }
        }

        const token: SelectiveHistoryActionToken = {
          base: targetEntry.base,
          batch: rebasedBatch,
          direction,
          identity: targetEntry.identity,
          index: targetIndex,
          request,
          ...(rebasedRest ? { rest: rebasedRest } : {}),
          ...(rebasedUnsettle ? { unsettle: rebasedUnsettle } : {}),
        };

        let blocked: HistoryOutcome | null;

        try {
          blocked = historySelectiveAction.with(token, (id) =>
            blockedOf(
              editor,
              (tx) => {
                runHistoricUpdate(editor, root, tx, rebasedBatch, () => {
                  if (!appliedChange.empty) {
                    applyDocumentChange(owner, appliedChange);
                  }
                  for (const effect of rebasedBatch.effects) {
                    emitAnyEditorEffect(owner, effect.type, effect.value);
                  }
                });
                tx.annotations.set(historySelectiveAction.annotation, id);
              },
              {
                origin: direction === 'undo' ? 'history-undo' : 'history-redo',
              }
            )
          );
        } catch (error) {
          runtime.preparedReplays.delete(request);
          reportFailedHistoryReplay(editor, direction, error);
          return FAILED_HISTORY_RESULT;
        }

        if (blocked) {
          runtime.preparedReplays.delete(request);
          return blocked;
        }

        const receipt = runtime.preparedReplays.get(request);

        runtime.preparedReplays.delete(request);
        const result = Object.freeze({
          status: 'applied',
        }) satisfies HistoryOutcome;

        if (receipt) recordEditorHistoryReplayReceipt(result, receipt);

        return result;
      };

      const replaySelective = (
        direction: HistoryAction,
        replayOptions: HistoryReplayOptions,
        shouldFlush = true
      ): HistoryResult => {
        const blockedPreFlight = prepareHistoryReplay(
          direction,
          'replay',
          shouldFlush
        );

        if (blockedPreFlight) return blockedPreFlight;
        if (direction === 'redo' && isRedoFrozen(editor)) {
          return resolveFrozenRedo(editor)
            ? BUSY_HISTORY_RESULT
            : EMPTY_HISTORY_RESULT;
        }

        const stack = direction === 'undo' ? 'undos' : 'redos';
        const lensSession = getViewLensSession(editor);
        let entries: ReturnType<typeof resolveHistoryStackEntries>['entries'];

        try {
          ({ entries } = resolveHistoryStackEntries(editor, stack));
        } catch (error) {
          reportFailedHistoryReplay(editor, direction, error);
          return FAILED_HISTORY_RESULT;
        }

        const targetIndex = entries.findIndex(
          (entry) =>
            matchesHistoryScopeFilter(
              stepAttributionOf(entry.identity),
              replayOptions
            ) &&
            (!lensSession ||
              isHistoryEntryConfinedToLens(editor, lensSession, entry))
        );

        if (targetIndex === -1) return EMPTY_HISTORY_RESULT;

        return replayEntryAtIndex(
          direction,
          entries,
          targetIndex,
          replayOptions.onMissingParent,
          replayOptions
        );
      };

      const revertEntries = (
        target: HistoryRevertTarget,
        revertOptions: HistoryRevertOptions = {}
      ): HistoryResult => {
        const blockedPreFlight = prepareHistoryReplay('undo', 'revert', true);

        if (blockedPreFlight) return blockedPreFlight;

        const owner = getEditorRuntimeOwner(editor);
        let entries: ReturnType<typeof resolveHistoryStackEntries>['entries'];

        try {
          ({ entries } = resolveHistoryStackEntries(editor, 'undos'));
        } catch (error) {
          reportFailedHistoryReplay(editor, 'undo', error);
          return FAILED_HISTORY_RESULT;
        }
        const matchedIndices: number[] = [];

        for (let i = 0; i < entries.length; i += 1) {
          if (matchesRevertTarget(entries[i], target)) {
            matchedIndices.push(i);
          }
        }

        if (matchedIndices.length === 0) return EMPTY_HISTORY_RESULT;

        const lensSession = getViewLensSession(editor);

        if (lensSession) {
          for (const index of matchedIndices) {
            if (
              !isHistoryEntryConfinedToLens(editor, lensSession, entries[index])
            ) {
              return Object.freeze({ reason: 'read-only', status: 'blocked' });
            }
          }
        }

        for (const index of matchedIndices) {
          if (
            entries[index].batch.effects.some(
              (effect) =>
                getEffectTypeRuntime(effect.type).history === 'session'
            )
          ) {
            return Object.freeze({
              reason: 'session-effect-unsupported',
              status: 'blocked',
            });
          }
        }

        if (
          matchedIndices.length === 1 &&
          revertOptions.revertAuthor === undefined &&
          revertOptions.revertOrigin === undefined
        ) {
          const singleResult = replayEntryAtIndex(
            'undo',
            entries,
            matchedIndices[0],
            revertOptions.onMissingParent
          );

          if (
            singleResult.status === 'applied' &&
            isHistoryDepthEvicted(editor)
          ) {
            const receipt = readEditorHistoryReplayReceipt(singleResult);
            const truncatedResult = Object.freeze({
              status: 'applied' as const,
              truncated: true,
            }) satisfies HistoryOutcome;

            if (receipt) {
              recordEditorHistoryReplayReceipt(truncatedResult, receipt);
            }

            return truncatedResult;
          }

          return singleResult;
        }

        const mode = revertOptions.onMissingParent ?? 'block';
        const currentDoc = getEditorDocumentValue(owner);
        const schema = historyReplaySchemaOf(editor);
        const simulated = simulateSelectiveRevert({
          currentDoc,
          editor,
          entries,
          isSetValued: schema.isSetValued,
          matchedIndices,
          mode,
          owner,
          useDirectV4Extract: true,
        });

        if (!simulated.ok) {
          return Object.freeze({
            ...(simulated.missingParents.length > 0 &&
            simulated.reason !== 'root-content-diverged'
              ? { missingParents: Object.freeze([...simulated.missingParents]) }
              : {}),
            reason: simulated.reason,
            status: 'blocked',
          });
        }

        const { allMissing, collectedEffects, netChange, simDoc } = simulated;

        try {
          const schemaRead: typeof editor.read.schema = editor.read.schema;

          schemaRead.assertDocument(simDoc);
        } catch {
          if (mode === 'skip' && allMissing.size > 0) {
            return Object.freeze({
              missingParents: Object.freeze([...allMissing]),
              reason: 'invalid-after-skip',
              status: 'blocked',
            });
          }

          return FAILED_HISTORY_RESULT;
        }

        if (
          lensSession &&
          (!isHistoryEffectsConfinedToLens(
            editor,
            lensSession,
            collectedEffects
          ) ||
            !isHistoryChangeConfinedToLens(
              owner,
              lensSession,
              currentDoc,
              simDoc,
              netChange
            ))
        ) {
          return Object.freeze({ reason: 'read-only', status: 'blocked' });
        }

        const request = allocateHistoryReplayRequest();
        const root = getEditorUpdateRoot(editor);
        const revertOrigin = revertOptions.revertOrigin ?? 'history-revert';
        const revertAttribution: HistoryStepAttribution = Object.freeze({
          ...(revertOptions.revertAuthor !== undefined
            ? { author: revertOptions.revertAuthor }
            : {}),
          origin: revertOrigin,
          timestamp: Date.now(),
        });
        const selBefore = cloneSelection(getSelection(owner));
        const token: SelectiveHistoryRevertToken = {
          indices: new Set(matchedIndices),
          request,
          revertAttribution,
          selectionAfter: selBefore,
          selectionBefore: selBefore,
        };
        const truncated = isHistoryDepthEvicted(editor);

        let blocked: HistoryOutcome | null;

        try {
          blocked = historySelectiveRevert.with(token, (id) =>
            blockedOf(
              editor,
              (tx) => {
                runHistoricUpdate(
                  editor,
                  root,
                  tx,
                  {
                    change: netChange,
                    effects: collectedEffects,
                    selectionAfter: selBefore,
                    selectionAfterRoot: root,
                    selectionBefore: selBefore,
                    selectionBeforeRoot: root,
                  },
                  () => {
                    if (!netChange.empty) {
                      applyDocumentChange(owner, netChange);
                    }
                    for (const effect of collectedEffects) {
                      emitAnyEditorEffect(owner, effect.type, effect.value);
                    }
                  }
                );
                tx.annotations.set(historySelectiveRevert.annotation, id);
              },
              {
                ...(revertOptions.revertAuthor !== undefined
                  ? { author: revertOptions.revertAuthor }
                  : {}),
                origin: revertOrigin,
              }
            )
          );
        } catch (error) {
          runtime.preparedReplays.delete(request);
          reportFailedHistoryReplay(editor, 'undo', error);
          return FAILED_HISTORY_RESULT;
        }

        if (blocked) {
          runtime.preparedReplays.delete(request);
          return blocked;
        }

        const receipt = runtime.preparedReplays.get(request);

        runtime.preparedReplays.delete(request);
        const result = Object.freeze({
          status: 'applied',
          ...(truncated ? { truncated: true } : {}),
        }) satisfies HistoryOutcome;

        if (receipt) recordEditorHistoryReplayReceipt(result, receipt);

        return result;
      };

      return {
        record: (effect, value, recordOptions) =>
          recordHistoryStep(editor, effect, value, recordOptions),
        redo: (replayOptions) =>
          usesSelectiveReplay(replayOptions)
            ? replaySelective('redo', replayOptions ?? {})
            : replay('redo', true, replayOptions),
        register: (effect, owner) =>
          registerHistorySessionOwner(editor, effect, owner),
        revert: (target, revertOptions) => revertEntries(target, revertOptions),
        undo: (replayOptions) =>
          usesSelectiveReplay(replayOptions)
            ? replaySelective('undo', replayOptions ?? {})
            : replay('undo', true, replayOptions),
      } satisfies HistoryApi;
    },
    enabled: options.enabled as TEnabled,
    read({ editor }) {
      return createHistoryReadApi(editor);
    },
    update({ editor, tx }) {
      return {
        isolate: createHistoryControl(tx, 'isolate'),
        merge: createHistoryControl(tx, 'merge'),
        newBatch: createHistoryControl(tx, 'push'),
        restore: txLocate(false, (value) => {
          if (getViewLensSession(editor)) {
            throw new EditorLensError(
              'write-denied',
              'Cannot restore editor history through a lens view.'
            );
          }
          if (isProposeOnlyView(getAuthoredUpdateView(editor))) {
            refuseWritePolicy('history.restore');
          }
          if (!History.isHistory(value)) {
            throw new Error('tx.history.restore requires decoded history.');
          }

          const updateId = getActiveEditorUpdateId(editor);

          if (!updateId) {
            throw new Error(
              'tx.history.restore requires an active editor update.'
            );
          }

          const runtime = getHistoryRuntime(editor);
          const id = allocateHistoryToken();
          let staged = runtime.stagedRestores.get(updateId);

          if (!staged) {
            staged = new Map();
            runtime.stagedRestores.set(updateId, staged);
          }
          staged.set(id, value);
          tx.tags.add('history-skip');
          tx.tags.add('history-restore');
          tx.annotations.set(historyRestore, id);
        }),
        skip: createHistoryControl(tx, 'skip'),
      } satisfies HistoryTxApi;
    },
    activate(context) {
      const { editor } = context;
      const runtime = getHistoryRuntime(editor);
      const previousActivation = runtime.activation;
      const previousPendingSchemaActivation = runtime.pendingSchemaActivation;
      const previousAutomaticGroupTime = runtime.lastAutomaticGroupTime;
      const previousState = captureHistoryState(editor);
      const activation = {};
      const configured = withHistoryStateDraft(editor, previousState, () => {
        const schemaChanged = configureHistoryState(
          editor,
          getHistoryMaxDepth(resolveHistoryOptionsForEditor(options, editor)),
          context.schema.identity()
        );

        if (schemaChanged) dropPendingHistoryReplayEntry(editor);
        return schemaChanged;
      });
      const activationState = configured.state;
      let activationPublished = false;
      const referencesNamedRecord = createNamedRecordRefChecker(editor);

      runtime.activation = activation;
      runtime.lastAutomaticGroupTime = undefined;
      context.onCleanup(
        registerEditorHistoryRuntime(editor, {
          admittedSessionEffect: (key) => getAdmittedSessionEffect(editor, key),
          changesTopStep: (before, commit, effects) =>
            commitChangesHistoryTopStep(editor, before, commit, effects),
          entryOf: (commit) => COMMIT_ENTRIES.get(commit) ?? null,
          findUndoStepIds: (predicate) =>
            withPublishedHistoryState(editor, () => {
              const { entries } = resolveHistoryStackEntries(editor, 'undos');
              const matched: string[] = [];

              for (const entry of entries) {
                const attribution = stepAttributionOf(entry.identity);
                const id = historyStepId(entry.identity);

                if (
                  predicate({
                    ...(attribution?.author !== undefined
                      ? { author: attribution.author }
                      : {}),
                    change: entry.batch.change,
                    id,
                    ...(attribution?.origin !== undefined
                      ? { origin: attribution.origin }
                      : {}),
                  })
                ) {
                  matched.push(id);
                }
              }

              return matched;
            }),
          forgetStep: (step) => forgetHistoryStep(editor, step),
          hasPendingReplay: () =>
            withPublishedHistoryState(
              editor,
              () => readPendingHistoryReplay(editor) !== null
            ),
          hasSessionFlushOwners: (callerEditor) =>
            hasHistorySessionFlushOwners(callerEditor),
          withPreFlushedSession: (callerEditor, direction, fn) => {
            if (
              (callerEditor !== editor &&
                callerEditor.read.view.isReadOnly()) ||
              isProposeOnlyView(callerEditor) ||
              isInTransaction(editor) ||
              isBuildingTransactionSpec(editor) ||
              readPendingHistoryReplay(callerEditor) ||
              isFlushingHistorySessionOwners(callerEditor)
            ) {
              return fn();
            }

            return withPreFlushedHistorySession(callerEditor, direction, fn);
          },
          headRoots: (direction, filter, onMissingParent) =>
            readHeadRoots(editor, direction, filter, onMissingParent),
          mintStepOf: (commit) => commitStepWith(commit, historyStepId),
          referencesNamedRecord,
          replaceUndoStep: (step, change, matches) =>
            replaceUndoStep(editor, step, change, matches),
          restores: (commit) =>
            commit.annotations[historyRestore.key] !== undefined ||
            typeof commit.annotations[historyCoordinatorControl.key] ===
              'number',
          revertRoots: (target, onMissingParent) =>
            readRevertRoots(editor, target, onMissingParent),
          stepOf: (commit) => commitStepWith(commit, knownHistoryStepId),
          undoStepById: (caller, stepId, onMissingParent) =>
            caller.api.history.revert(
              { kind: 'stepIds', stepIds: [stepId] },
              onMissingParent !== undefined ? { onMissingParent } : undefined
            ),
        })
      );
      context.onCleanup(
        registerEditorTransactionGuard(editor, (guarded) => {
          if (runtime.activation !== activation) return undefined;
          const beforeTime = runtime.lastAutomaticGroupTime;
          const restoreTime = (time: number | undefined) => {
            runtime.lastAutomaticGroupTime = time;
          };
          let next;
          let nextReplay: PreparedHistoryReplay | undefined;
          let nextTime;
          let published: (() => void) | undefined;
          try {
            const prepared = withHistoryStateDraft(
              editor,
              activationPublished
                ? captureHistoryState(editor)
                : activationState,
              () => reduceHistory({ ...guarded, editor })
            );
            nextReplay = prepared.result;
            next = prepared.state;
            nextTime = runtime.lastAutomaticGroupTime;
            published = ON_COMMIT_PUBLISHED.get(guarded.commit);
            ON_COMMIT_PUBLISHED.delete(guarded.commit);
          } finally {
            restoreTime(beforeTime);
          }
          return () => {
            restoreHistoryState(editor, next);
            restoreTime(nextTime);
            activationPublished = true;
            if (nextReplay) {
              runtime.preparedReplays.set(
                nextReplay.request,
                nextReplay.receipt
              );
            }
            published?.();
          };
        })
      );
      context.onCleanup(({ reason }) => {
        if (runtime.pendingSchemaActivation === activation) {
          runtime.pendingSchemaActivation = undefined;
        }
        if (runtime.activation !== activation) return;

        if (reason === 'rollback') {
          restoreHistoryState(editor, previousState);
          runtime.activation = previousActivation;
          if (previousPendingSchemaActivation) {
            runtime.pendingSchemaActivation = previousPendingSchemaActivation;
          }
          runtime.lastAutomaticGroupTime = previousAutomaticGroupTime;
          return;
        }

        clearHistoryState(editor);
        clearHistorySessionOwners(editor);
        runtime.lastAutomaticGroupTime = undefined;
        runtime.activation = undefined;
      });
      if (configured.result) {
        runtime.pendingSchemaActivation = activation;
      }
      context.afterPublish(() => {
        if (!activationPublished && runtime.activation === activation) {
          restoreHistoryState(editor, activationState);
          activationPublished = true;
        }
        if (runtime.pendingSchemaActivation === activation) {
          runtime.pendingSchemaActivation = undefined;
        }
      });
    },
    on: {},
    validate({ editor }) {
      const resolved = resolveHistoryOptionsForEditor(options, editor);

      getHistoryMaxDepth(resolved);
      getHistoryNewBatchDelay(resolved);
    },
  }) as HistoryPlugin<TEnabled>;
};

let defaultHistoryPlugin: HistoryPlugin | null = null;

/** Create the inverse-change history plugin. */
export const history = <const TEnabled extends boolean | undefined = undefined>(
  options: HistoryOptions<TEnabled> = {}
): HistoryPlugin<TEnabled> => {
  if (Reflect.ownKeys(options).length === 0) {
    defaultHistoryPlugin ??= createHistoryPlugin({});

    return cloneAuthoredPluginDescriptor(
      defaultHistoryPlugin
    ) as unknown as HistoryPlugin<TEnabled>;
  }

  return createHistoryPlugin(options);
};
