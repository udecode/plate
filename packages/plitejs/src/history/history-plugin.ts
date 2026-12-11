import {
  definePlugin,
  defineUpdateAnnotation,
  DocumentChange,
  type Editor,
  type EditorCommit,
  type EditorDocumentValue,
  type EditorEffect,
  type EditorEffectHistoryReplayResult,
  type EditorEffectType,
  type EditorSchemaIdentity,
  type Plugin,
  type PluginTypeProvider,
  type RootKey,
  type EditorUpdateTransaction,
  type HistoryApi,
  type HistoryEntrySummary,
  type HistoryMissingParentPolicy,
  type HistoryOutcome,
  type HistoryRecordOptions,
  type HistoryRecordResult,
  type HistoryReplayOptions,
  type HistoryResult,
  type HistoryRevertOptions,
  type HistoryRevertTarget,
  type HistoryScopeFilter,
  type HistorySettlement,
  type Selection,
  SelectionApi,
  type SnapshotInput,
  type TextSelection,
  type TxDeclaredMethod,
  txLocate,
  txOnly,
  type TxOnlyMethod,
  type Value,
} from '..';
import {
  consumeAnchorHistoryCapture,
  hasAnchorHistoryRecovery,
  mapAnchorHistoryRecovery,
  mergeAnchorHistoryRecovery,
  stageAnchorHistoryRecovery,
} from '../core/anchor-state';
import { getAuthoredUpdateView } from '../core/authored-runtime';
import {
  type CarriedRun,
  carriesRun,
  invertCarriedRun,
} from '../core/change/carried-run';
import {
  collapseDocumentElementPropertyWrites,
  collapseHistoryRegisterSteps,
  documentChangeBetween,
  filterDocumentChangeRegisterKeys,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  getV4Steps,
  hasV4RecordSteps,
  isInternalDocumentChangeNoop,
  valueRootIndex,
  withoutRetainedRecordSets,
} from '../core/change/document-change';
import { copyRoot } from '../core/change/lazy-root';
import {
  type ChangeFacts,
  composeFacts,
  flipFacts,
  UNKNOWN_FACTS,
} from '../core/change/record';
import { extractV4Between } from '../core/change/v4/extract';
import {
  getEditorCommitAdmission,
  getEditorCommitCarriedRuns,
  getEditorCommitFacts,
  getEditorCommitRest,
  getEditorCommitStartedAt,
  getEditorCommitUnsettle,
  historyReplayClaim,
} from '../core/commit';
import { DOCUMENT_SETTLED_TAG } from '../core/document-admission';
import { setActiveHistoryReplayOrigin } from '../core/document-recorder';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../core/editor-runtime';
import { shouldSkipHistoryForOnlyProperties } from '../core/history-skip';
import { getViewLensSession } from '../core/lens-host';
import { reportEditorLifecycleError } from '../core/lifecycle-error';
import {
  type NativeGroupingInput,
  nativeGroupingInput,
} from '../core/native-grouping-input';
import { cloneAuthoredPluginDescriptor } from '../core/plugin-definition';
import {
  getCompiledEditorSchema,
  getPluginRegistry,
  isStateFieldEffect,
} from '../core/plugin-registry';
import { MAIN_ROOT_KEY } from '../core/public-root';
import {
  afterActiveTransactionEnds,
  applyDocumentChange,
  documentReplacement,
  emitAnyEditorEffect,
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  getCurrentSelectionRoot,
  getEditorDocumentValue,
  getEditorUpdateRoot,
  hasEditorHistoryRuntime,
  isBuildingTransactionSpec,
  isInTransaction,
  isSingleStepHistoryReplay,
  normalizeSnapshotDocumentValue,
  withSingleStepHistoryReplay,
  type EditorHistoryEntry,
  type EditorHistoryHeadRoots,
  type EditorHistoryReplayReceipt,
  type EditorHistoryStep,
  readEditorHistoryReplayReceipt,
  recordEditorHistoryReplayReceipt,
  registerEditorHistoryRuntime,
  registerEditorTransactionGuard,
  setTypedMarks,
} from '../core/public-state';
import {
  deriveValue,
  getValueRecords,
  type RecordStore,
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
import { invertEffect, createEditorEffect } from '../core/transaction-values';
import { lookupElementId } from '../core/unique-directory';
import {
  HISTORY_ABSORB_DELETED_TAG,
  type InternalEditorUpdateOptions,
  isForeignHistoryWriterCommit,
  type SpeculativeUpdate,
  updateBreaksAutomaticHistory,
  updateIsolatesHistory,
} from '../core/update-policy';
import { consumeCommitCarets, restoreHistoryCarets } from '../core/view-carets';
import { refuseWritePolicy } from '../core/view-presentation';
import { countCoreWork } from '../core/work';
import { isProposeOnlyView } from '../editor-runtime-view';
import { getSelection } from '../interfaces/editor';
import { EditorLensError } from '../interfaces/lens';
import { type Batch, History, type HistoryJSON } from './history';
import {
  historyCaretViews,
  keyedHistoryCarets,
  mergeHistoryCarets,
} from './history-carets';
import { decodeHistoryValue, normalizeRestoredHistory } from './history-codec';
import {
  createEmptyLensHistory,
  isHistoryChangeConfinedToLens,
  isHistoryEffectsConfinedToLens,
  isHistoryEntryConfinedToLens,
  readVisiblePendingDirection,
} from './history-confinement';
import { reconcileCoordinatorRestoredHistory } from './history-coordinator-restore';
import {
  dropFrozenRedos,
  endFirstWrite,
  type FirstWrite,
  type FirstWriteOutcome,
  type FirstWriteWithdrawal,
  firstWriteChanges,
  firstWriteOf,
  resolveFrozenRedo,
  isRedoFrozen,
  joinRedoFreeze,
  observeFirstWrite,
  parseSessionReplayResult,
  readHistory,
  releaseFirstWrite,
  settleFirstWrite,
  startFirstWrite,
} from './history-first-write';
import { forgetHistoryStep } from './history-forget';
import {
  createHistoryBatchGroup,
  type HistoryBatchGroup,
  isSameHistoryPath,
  mergeHistoryBatchGroups,
  shouldMergeBatch,
  shouldMergeCompositionBatch,
  shouldMergeExplicitBatch,
} from './history-merge-policy';
import {
  clearHistorySessionOwners,
  flushHistorySessionOwners,
  getAdmittedSessionEffect,
  hasHistorySessionFlushOwners,
  isFlushingHistorySessionOwners,
  recordHistorySessionStepScope,
  registerHistorySessionOwner,
  resolveHistorySessionRecordScope,
  resolveHistorySessionReplay,
  retainAdmittedSessionEffect,
  withPreFlushedHistorySession,
} from './history-owners';
import { recordLocalHistoryRecordWriteIds } from './history-record-rebind';
import {
  checkedCarryProgram,
  historyReplaySchemaOf,
  invertedCarryProgram,
  mapHistorySelection,
} from './history-replay';
import {
  cloneSelection,
  readHistoricSelection,
  restoreHistoricSelection,
  shouldPreserveHistoricDOMSelection,
  shouldRestoreHistoricSelection,
} from './history-selection';
import {
  buildInitialSelectiveForwards,
  cancelSelectiveForwardDiamond,
  filterRebasedImmutableRecords,
  stepsOfChange,
  hasOrphanedVerdictDrop,
  matchesRevertTarget,
  rebaseSalvagedRefusalChange,
  rebaseSelectiveEntryToHead,
  rebaseSelectiveUnsettleAndRest,
  type SelectiveForwardStep,
} from './history-selective';
import {
  completeSelectiveHistoryAction,
  completeSelectiveHistoryRevert,
  isHistoryDepthEvicted,
  listHistoryEntries,
  replaceHistoryHead,
  resolveHistoryStackEntries,
  writeHistory,
} from './history-selective-state';
import {
  listPendingReplayChanges,
  mapEffectsOverChanges,
} from './history-session-replay';
import {
  beginHistoryReplay,
  captureHistoryState,
  clearHistoryState,
  completeHistoryAction,
  configureHistoryState,
  crossingDropCount,
  dropHistoryHead,
  attachKeptHistoryRedo,
  dropPendingHistoryReplayEntry,
  getStore,
  historyFactsOf,
  historyProgramOf,
  historyStepId,
  type HistoryBranch,
  knownHistoryStepId,
  markPendingHistoryReplayEdited,
  peekHistoryEntry,
  peekHistoryReplayEntry,
  peekJoinableUndoEntry,
  publish,
  type ResolvedHistoryEntry,
  takeDroppedHistoryCauses,
  queuePendingHistoryReplayMapping,
  queueHistoryMapping,
  readPendingHistoryReplay,
  replaceHistoryState,
  replaceUndoStep,
  restoreHistoryState,
  settlePendingHistoryReplay,
  withHistoryStateDraft,
  withPublishedHistoryState,
  withHistoryFacts,
  withHistoryProgram,
} from './history-state';
import {
  historyCarriedOf,
  historyFallbackOf,
  historyRefusalOf,
  historyRestOf,
  type HistoryStepAttribution,
  historyUnsettleOf,
  matchesHistoryScopeFilter,
  sameHistoryMergeScope,
  stepAttributionOf,
  stepFirstWriteOf,
  withHistoryCarried,
  withHistoryRest,
  withHistoryUnsettle,
} from './history-step-id';
import { getHistoryRuntime, peekHistoryRuntime } from './history-store';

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

const HEAD_ROOTS = new WeakMap<object, readonly RootKey[]>();

const rootsOfChange = (change: DocumentChange): readonly RootKey[] =>
  Object.freeze(
    [
      ...new Set([
        ...getInternalDocumentChangeRootKeys(change),
        ...change.deleteRoots,
      ]),
    ].filter((root) => !change.createRoots.has(root))
  );

const readHeadRoots = <V extends Value>(
  editor: Editor<V>,
  direction: HistoryAction,
  filter?: HistoryScopeFilter,
  onMissingParent?: HistoryMissingParentPolicy
): EditorHistoryHeadRoots =>
  withPublishedHistoryState(editor, () => {
    if (direction === 'redo' && isRedoFrozen(editor)) return null;

    const lensSession = getViewLensSession(editor);

    if (!hasScopeFilter(filter) && onMissingParent === undefined) {
      let entry: ReturnType<typeof peekHistoryEntry>;

      try {
        entry = peekHistoryEntry(
          editor,
          direction === 'undo' ? 'undos' : 'redos'
        );
      } catch {
        return 'broken';
      }
      if (!entry) return null;
      if (
        lensSession &&
        !isHistoryEntryConfinedToLens(editor, lensSession, entry)
      ) {
        return null;
      }

      const known = HEAD_ROOTS.get(entry.batch);

      if (known) return known;
      countCoreWork('historyHeadRootReads');
      const roots = rootsOfChange(entry.batch.change);

      HEAD_ROOTS.set(entry.batch, roots);

      return roots;
    }

    const owner = getEditorRuntimeOwner(editor);
    const stack = direction === 'undo' ? 'undos' : 'redos';

    let entries: ReturnType<typeof resolveHistoryStackEntries>['entries'];

    try {
      ({ entries } = resolveHistoryStackEntries(owner, stack));
    } catch {
      return 'broken';
    }

    const targetIndex = entries.findIndex(
      (entry) =>
        matchesHistoryScopeFilter(stepAttributionOf(entry.identity), filter) &&
        (!lensSession ||
          isHistoryEntryConfinedToLens(editor, lensSession, entry))
    );

    if (targetIndex === -1) return null;

    const targetEntry = entries[targetIndex];
    const preservedRefusal = historyRefusalOf(targetEntry.batch);
    const mode = onMissingParent ?? 'block';
    const schema = historyReplaySchemaOf(owner);
    const orphanedHeadVerdict =
      targetIndex === 0 &&
      hasOrphanedVerdictDrop(
        targetEntry.base,
        targetEntry.batch.change,
        schema.isSetValued
      );

    if (
      targetIndex === 0 &&
      !preservedRefusal &&
      !orphanedHeadVerdict &&
      onMissingParent === undefined
    ) {
      const known = HEAD_ROOTS.get(targetEntry.batch);

      if (known) return known;
      countCoreWork('historyHeadRootReads');
      const roots = rootsOfChange(targetEntry.batch.change);

      HEAD_ROOTS.set(targetEntry.batch, roots);

      return roots;
    }

    const currentDoc = getEditorDocumentValue(owner);
    const stillMissing = preservedRefusal
      ? preservedRefusal.missingParents.filter(
          (id) => lookupElementId(owner, id) === null
        )
      : [];

    if (preservedRefusal?.reason === 'root-content-diverged') return null;
    if (preservedRefusal && stillMissing.length > 0 && mode === 'block') {
      return null;
    }

    try {
      const rebased =
        preservedRefusal && stillMissing.length > 0
          ? targetEntry.batch.change.empty
            ? { change: DocumentChange.empty, ok: true as const }
            : rebaseSelectiveEntryToHead(
                entries,
                targetIndex,
                currentDoc,
                schema.isSetValued,
                mode,
                [],
                undefined,
                true
              )
          : preservedRefusal &&
              stillMissing.length === 0 &&
              preservedRefusal.salvagedBase &&
              preservedRefusal.salvagedChange
            ? rebaseSalvagedRefusalChange(
                preservedRefusal.salvagedBase,
                preservedRefusal.salvagedChange,
                currentDoc,
                schema.isSetValued,
                mode
              )
            : rebaseSelectiveEntryToHead(
                entries,
                targetIndex,
                currentDoc,
                schema.isSetValued,
                mode
              );

      if (!rebased.ok) return null;

      return rootsOfChange(keptHistoryChange(owner, rebased.change));
    } catch {
      return 'broken';
    }
  });

const readRevertRoots = (
  editor: Editor,
  target: HistoryRevertTarget,
  onMissingParent?: HistoryMissingParentPolicy
): EditorHistoryHeadRoots =>
  withPublishedHistoryState(editor, () => {
    const owner = getEditorRuntimeOwner(editor);

    let entries: ReturnType<typeof resolveHistoryStackEntries>['entries'];

    try {
      ({ entries } = resolveHistoryStackEntries(owner, 'undos'));
    } catch {
      return 'broken';
    }

    const matchedIndices: number[] = [];

    for (let i = 0; i < entries.length; i += 1) {
      if (matchesRevertTarget(entries[i], target)) {
        matchedIndices.push(i);
      }
    }

    if (matchedIndices.length === 0) return null;

    const lensSession = getViewLensSession(editor);

    for (const index of matchedIndices) {
      if (
        entries[index].batch.effects.some(
          (effect) => getEffectTypeRuntime(effect.type).history === 'session'
        )
      ) {
        return 'blocked';
      }
      if (
        lensSession &&
        !isHistoryEntryConfinedToLens(editor, lensSession, entries[index])
      ) {
        return 'blocked';
      }
    }

    const mode = onMissingParent ?? 'block';
    const currentDoc = getEditorDocumentValue(owner);
    const schema = historyReplaySchemaOf(owner);
    const roots = new Set<RootKey>();

    try {
      let simDoc = currentDoc;
      const maxMatchedIndex = matchedIndices.at(-1) ?? 0;
      const effectiveForwards =
        matchedIndices.length > 1
          ? buildInitialSelectiveForwards(
              entries,
              maxMatchedIndex,
              schema.isSetValued
            )
          : undefined;

      if (effectiveForwards === null) return 'blocked';

      const extraForward: SelectiveForwardStep[] = [];

      for (const index of matchedIndices) {
        const entry = entries[index];
        const preservedRefusal = historyRefusalOf(entry.batch);
        const stillMissing = preservedRefusal
          ? preservedRefusal.missingParents.filter(
              (id) => lookupElementId(owner, id) === null
            )
          : [];

        if (preservedRefusal?.reason === 'root-content-diverged') {
          return 'blocked';
        }
        if (preservedRefusal && stillMissing.length > 0 && mode === 'block') {
          return 'blocked';
        }
        if (
          preservedRefusal &&
          stillMissing.length > 0 &&
          entry.batch.change.empty
        ) {
          continue;
        }

        const rebased =
          preservedRefusal &&
          stillMissing.length === 0 &&
          preservedRefusal.salvagedBase &&
          preservedRefusal.salvagedChange
            ? rebaseSalvagedRefusalChange(
                preservedRefusal.salvagedBase,
                preservedRefusal.salvagedChange,
                simDoc,
                schema.isSetValued,
                mode
              )
            : rebaseSelectiveEntryToHead(
                entries,
                index,
                simDoc,
                schema.isSetValued,
                mode,
                extraForward,
                effectiveForwards,
                Boolean(preservedRefusal && stillMissing.length > 0)
              );

        if (!rebased.ok) return 'blocked';

        const keptChange = keptHistoryChange(owner, rebased.change);

        for (const root of rootsOfChange(keptChange)) {
          roots.add(root);
        }

        if (matchedIndices.length > 1 && !keptChange.empty) {
          const nextSim = keptChange.apply(simDoc);
          const diamondCancelled =
            effectiveForwards &&
            rebased.missingParents.length === 0 &&
            stillMissing.length === 0 &&
            cancelSelectiveForwardDiamond(
              effectiveForwards,
              extraForward,
              index,
              entry,
              nextSim,
              schema.isSetValued,
              keptHistoryChange(owner, entry.batch.change),
              getInternalDocumentChangeRecords(keptChange)
            );

          if (!diamondCancelled) {
            const stepSteps =
              stepsOfChange(simDoc, keptChange, schema.isSetValued) ?? [];
            const stepRecords = getInternalDocumentChangeRecords(keptChange);

            extraForward.push({
              after: nextSim,
              base: simDoc,
              ...(stepRecords.size > 0 ? { records: stepRecords } : {}),
              steps: stepSteps,
            });
          }
          simDoc = nextSim;
        }
      }

      return [...roots];
    } catch {
      return 'broken';
    }
  });

const failInvariant = (message: string): never => {
  throw new Error(message);
};

export type HistoryStateApi<V extends Value = Value> = (() => History<V>) & {
  /** Return newest-first metadata summaries for the requested branch and scope filter. */
  entries: (
    branch?: 'redo' | 'undo',
    filter?: HistoryScopeFilter
  ) => readonly HistoryEntrySummary[];
  /** Return whether the redo branch has a surviving mapped batch matching `filter`. */
  hasRedo: (filter?: HistoryScopeFilter) => boolean;
  /** Return whether the undo branch has a surviving mapped batch matching `filter`. */
  hasUndo: (filter?: HistoryScopeFilter) => boolean;
  /** Return the replay currently waiting for its session owner. */
  pending: () => HistoryAction | null;
};

type HistoryControlTx = TxOnlyMethod<() => void>;

export type HistoryTxApi<V extends Value = Value> = {
  /** Put this transaction in its own isolated undo batch (blocks both automatic and explicit merges). */
  isolate: TxOnlyMethod<() => void>;
  /**
   * Merge this transaction into the previous compatible undo batch. Two
   * batches whose commits change no root, such as ones that write only
   * records, are compatible.
   */
  merge: TxOnlyMethod<() => void>;
  /** Start a fresh undo batch here (breaks merge with prior batch; compatible subsequent edits may group). */
  newBatch: TxOnlyMethod<() => void>;
  /** Replace both history branches when the surrounding transaction commits. */
  restore: TxDeclaredMethod<(history: History<V>) => void>;
  /** Do not save this transaction to history. */
  skip: TxOnlyMethod<() => void>;
};

export type HistoryOptions<TEnabled extends boolean | undefined = undefined> = {
  /** Disable history for an editor that installs history through a preset. */
  enabled?: TEnabled;
  /** Origins excluded from recording (still mapped through surviving entries). */
  ignoredOrigins?: readonly string[];
  /** Maximum number of undo and redo batches retained per branch. */
  maxDepth?: number;
  /** Idle time in milliseconds before an automatic edit starts a new batch. */
  newBatchDelay?: number;
  /** When set, only commits whose `origin` is listed are recorded into history. */
  trackedOrigins?: readonly string[];
};

export type HistoryPluginTypes<V extends Value = Value> = {
  api: {
    history: HistoryApi;
  };
  read: {
    history: HistoryStateApi<V>;
  };
  update: {
    history: HistoryTxApi<V>;
  };
};

type HistoryPluginDefinition<TEnabled extends boolean | undefined> = {
  activate: true;
  api: HistoryApi;
  enabled: TEnabled;
  name: 'history';
  on: true;
  read: HistoryStateApi;
  update: HistoryTxApi;
  validate: true;
};

/** Value-sensitive history capability provider for plugin composition. */
export type HistoryPluginTypeProvider =
  PluginTypeProvider<HistoryPluginTypeProvider.Contract>;

// declaration merging keeps the HKT contract nameable through package declarations without exporting a second root symbol.
export declare namespace HistoryPluginTypeProvider {
  interface Contract {
    readonly input: Value;
    readonly output: HistoryPluginTypes<this['input']>;
  }
}

export type HistoryPlugin<TEnabled extends boolean | undefined = undefined> =
  Plugin<HistoryPluginDefinition<TEnabled>> & HistoryPluginTypeProvider;

type HistoryMode = 'isolate' | 'merge' | 'push' | 'skip';
type HistoryAction = 'redo' | 'undo';

const COMMIT_STEPS = new WeakMap<
  EditorCommit,
  Readonly<{ how: EditorHistoryStep['how']; identity: object }>
>();
// Keys every saved commit. COMMIT_STEPS keys a merge only into a step sync
// already knows, because any other merge there would mint an id sync never reads.
const COMMIT_ENTRIES = new WeakMap<EditorCommit, EditorHistoryEntry>();
const commitStepWith = (
  commit: EditorCommit,
  idOf: (identity: object) => string | undefined
) => {
  const step = COMMIT_STEPS.get(commit);
  const id = step && idOf(step.identity);

  return step && id ? { how: step.how, id } : null;
};

const HISTORY_OPTIONS_RESOLVER = Symbol.for('editor.history.optionsResolver');

type DynamicHistoryOptions<TEnabled extends boolean | undefined> =
  HistoryOptions<TEnabled> & {
    readonly [HISTORY_OPTIONS_RESOLVER]?: (
      editor: Editor
    ) => HistoryOptions<TEnabled>;
  };

const resolveHistoryOptionsForEditor = <TEnabled extends boolean | undefined>(
  options: DynamicHistoryOptions<TEnabled>,
  editor: Editor
): HistoryOptions<TEnabled> => {
  const resolver = options[HISTORY_OPTIONS_RESOLVER];

  return resolver ? resolver(editor) : options;
};

const getHistoryMaxDepth = (options: Pick<HistoryOptions, 'maxDepth'>) => {
  const maxDepth = options.maxDepth ?? 100;

  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new Error('history maxDepth must be a positive integer.');
  }

  return maxDepth;
};

const getHistoryNewBatchDelay = (
  options: Pick<HistoryOptions, 'newBatchDelay'>
) => {
  const newBatchDelay = options.newBatchDelay ?? 500;

  if (!Number.isFinite(newBatchDelay) || newBatchDelay < 0) {
    throw new Error('history newBatchDelay must be a non-negative number.');
  }

  return newBatchDelay;
};

const historyAction = defineUpdateAnnotation<HistoryAction>({
  combine: (_previous, next) => next,
  key: 'history.action',
});

const historyReplayDrop = defineUpdateAnnotation<HistoryAction>({
  combine: (_previous, next) => next,
  key: 'history.replay-drop',
});

const reportFailedHistoryReplay = <V extends Value>(
  editor: Editor<V>,
  direction: HistoryAction,
  cause: unknown
) => {
  reportEditorLifecycleError({
    cause,
    direction,
    editor,
    phase: 'replay',
    source: 'history',
  });
};

const dropHistoryHeadStep = <V extends Value>(
  editor: Editor<V>,
  direction: HistoryAction,
  options: InternalEditorUpdateOptions = {}
) => {
  getEditorRuntime(editor).update((tx) => {
    tx.tags.add('history-skip');
    tx.annotations.set(historyReplayDrop, direction);
  }, options);
};

const keptHistoryChange = <V extends Value>(
  editor: Editor<V>,
  change: DocumentChange
) =>
  withoutRetainedRecordSets(change, getCompiledEditorSchema(editor).recordSets);

const dropFailedHistoryHead = <V extends Value>(
  editor: Editor<V>,
  direction: HistoryAction,
  cause: unknown
) => {
  countCoreWork('carriedFallbacks');
  try {
    dropHistoryHeadStep(editor, direction);
  } finally {
    reportFailedHistoryReplay(editor, direction, cause);
  }
};

const historyReplayRequest = defineUpdateAnnotation<number>({
  combine: (_previous, next) => next,
  key: 'history.replay-request',
});

const resolveUndoHead = (editor: Editor) => {
  peekHistoryEntry(editor, 'undos');

  return captureHistoryState(editor)?.undos ?? null;
};

type HistoryReplayClaim = Readonly<{
  activation: object;
  direction: HistoryAction;
  entry: ResolvedHistoryEntry<Value> | null;
  identity: object;
  request: number;
  undosAtClaim: HistoryBranch<Value> | null;
}>;

type HistoryReplaySettlement = Readonly<{
  request: number;
  status: 'applied' | 'blocked' | 'skipped';
}>;

const historyReplaySettlement = defineUpdateAnnotation<HistoryReplaySettlement>(
  {
    combine: (_previous, next) => next,
    key: 'history.replay-settlement',
  }
);

type HistoryRecordToken = {
  readonly fallbackToRoot: boolean;
  published: boolean;
  readonly scope: object;
  readonly write: FirstWrite | null;
};

type FirstWriteSettlement = {
  readonly end: 'confirmed' | 'withdrawn';
  published: boolean;
  readonly undo: FirstWriteWithdrawal | null;
  readonly write: FirstWrite;
};

let nextHistoryToken = 1;

/**
 * An annotation that hands a commit's reducer one live token. Annotations
 * clone their values, so the commit carries the token's number.
 */
const defineHistoryToken = <TToken>(key: string) => {
  const annotation = defineUpdateAnnotation<number>({
    combine: (_previous, next) => next,
    key,
  });
  const tokens = new Map<number, TToken>();

  return {
    annotation,
    of: (commit: EditorCommit) => {
      const id = commit.annotations[key];

      return typeof id === 'number' ? tokens.get(id) : undefined;
    },
    with: <T>(token: TToken, fn: (id: number) => T) => {
      const id = nextHistoryToken;

      nextHistoryToken += 1;
      tokens.set(id, token);
      try {
        return fn(id);
      } finally {
        tokens.delete(id);
      }
    },
  };
};

type SelectiveHistoryActionToken = Readonly<{
  batch: Batch;
  direction: HistoryAction;
  identity: object;
  index: number;
  request: number;
  rest?: DocumentChange;
  unsettle?: DocumentChange;
}>;

type SelectiveHistoryRevertToken = Readonly<{
  indices: ReadonlySet<number>;
  request: number;
  revertAttribution?: HistoryStepAttribution;
  selectionAfter: Selection;
  selectionAfterRoot?: string;
  selectionBefore: Selection;
  selectionBeforeRoot?: string;
}>;

const historyRecord = defineHistoryToken<HistoryRecordToken>('history.record');
const historyFirstWrite = defineHistoryToken<FirstWriteSettlement>(
  'history.first-write'
);
const historySelectiveAction = defineHistoryToken<SelectiveHistoryActionToken>(
  'history.selective-action'
);
const historySelectiveRevert = defineHistoryToken<SelectiveHistoryRevertToken>(
  'history.selective-revert'
);

const isOriginTracked = (
  origin: string | undefined,
  options: Pick<HistoryOptions, 'ignoredOrigins' | 'trackedOrigins'>
): boolean => {
  if (
    options.trackedOrigins !== undefined &&
    (origin === undefined || !options.trackedOrigins.includes(origin))
  ) {
    return false;
  }
  if (
    options.ignoredOrigins !== undefined &&
    origin !== undefined &&
    options.ignoredOrigins.includes(origin)
  ) {
    return false;
  }

  return true;
};

const hasScopeFilter = (filter: HistoryScopeFilter | undefined): boolean =>
  Boolean(
    filter &&
    (filter.authors !== undefined ||
      filter.origins !== undefined ||
      filter.ignoredOrigins !== undefined)
  );

const ON_COMMIT_PUBLISHED = new WeakMap<EditorCommit, () => void>();

type PreparedHistoryReplay = Readonly<{
  receipt: EditorHistoryReplayReceipt;
  request: number;
}>;

let nextHistoryReplayRequest = 1;
const EMPTY_HISTORY_RESULT = Object.freeze({
  status: 'empty',
}) satisfies HistoryOutcome;
const BUSY_HISTORY_RESULT = Object.freeze({
  status: 'busy',
}) satisfies HistoryOutcome;
const FAILED_HISTORY_RESULT = Object.freeze({
  status: 'failed',
}) satisfies HistorySettlement;
const OUTSIDE_SCOPE_HISTORY_RESULT = Object.freeze({
  reason: 'outside-scope',
  status: 'blocked',
}) satisfies HistorySettlement;
const RECORDED_HISTORY_RESULT = Object.freeze({
  status: 'recorded',
}) satisfies HistoryRecordResult;
const SKIPPED_HISTORY_RESULT = Object.freeze({
  status: 'skipped',
}) as unknown as HistorySettlement;
const SKIPPED_NO_CASCADE_HISTORY_RESULT = Object.freeze({
  cascade: false,
  status: 'skipped',
}) as unknown as HistorySettlement;
type CoordinatorRestorePayload = {
  applied: boolean;
  readonly history: History;
  readonly savedDocument: EditorDocumentValue;
  readonly savedRecords: RecordStore;
};
type HistoryCoordinatorControlAction = 'all' | 'redos' | number;
const COORDINATOR_RESTORES = new Map<number, CoordinatorRestorePayload>();
const PENDING_COORDINATOR_CLEARS = new WeakMap<object, 'all' | 'redos'>();
const historyCoordinatorControl =
  defineUpdateAnnotation<HistoryCoordinatorControlAction>({
    combine: (_previous, next) => next,
    key: 'history.coordinator-control',
  });
const usesSelectiveReplay = (options?: HistoryReplayOptions): boolean =>
  hasScopeFilter(options) || options?.onMissingParent !== undefined;

const reportFirstWrite = (editor: Editor, cause: unknown) => {
  reportEditorLifecycleError({
    cause,
    editor,
    phase: 'apply',
    source: 'history',
  });
};

const refusalReason = (refusal: unknown) => {
  if (typeof refusal !== 'object' || refusal === null) return 'refused';
  if (
    'reason' in refusal &&
    typeof refusal.reason === 'string' &&
    refusal.reason !== ''
  ) {
    return refusal.reason;
  }
  if (
    'code' in refusal &&
    typeof refusal.code === 'string' &&
    refusal.code !== ''
  ) {
    return refusal.code;
  }
  return 'refused';
};

const blockedOf = <V extends Value>(
  editor: Editor<V>,
  fn: (tx: EditorUpdateTransaction<V>) => void,
  options: InternalEditorUpdateOptions = {}
): HistoryOutcome | null => {
  let blocked: HistoryOutcome | null = null;

  getEditorRuntime(editor).update(fn, {
    ...options,
    onRefusal: (refusal) => {
      blocked = Object.freeze({
        reason: refusalReason(refusal),
        status: 'blocked',
      });
    },
  });
  return blocked;
};

const historyRestore = defineUpdateAnnotation<number>({
  combine: (_previous, next) => next,
  key: 'history.restore',
});

type HistoryTransaction<V extends Value = Value> = Pick<
  EditorUpdateTransaction<V>,
  'annotations' | 'changes' | 'effects' | 'selection' | 'tags'
>;

const HISTORY_MODE_TAGS: Readonly<Record<HistoryMode, string>> = {
  isolate: 'history-isolate',
  merge: 'history-merge',
  push: 'history-push',
  skip: 'history-skip',
};

const createHistoryControl = <V extends Value>(
  tx: HistoryTransaction<V>,
  mode: HistoryMode
): HistoryControlTx =>
  txOnly(() => {
    tx.tags.add(HISTORY_MODE_TAGS[mode]);
  });

const isRecordOnlyChange = (change: DocumentChange) =>
  change.createRoots.size === 0 &&
  change.deleteRoots.size === 0 &&
  getInternalDocumentChangeRootKeys(change).length === 0;

const hasDroppedImmutableRecord = (
  change: DocumentChange,
  base: EditorDocumentValue,
  current: EditorDocumentValue,
  outside: DocumentChange | null
): boolean => {
  const raw = getInternalDocumentChangeRecords(change);

  if (raw.size === 0) return false;

  const kept = filterRebasedImmutableRecords(raw, current, [], base, outside);
  let rawCount = 0;
  let keptCount = 0;

  for (const ops of raw.values()) rawCount += ops.size;
  for (const ops of kept.values()) keptCount += ops.size;

  return keptCount !== rawCount;
};

const runHistoricUpdate = <V extends Value>(
  editor: Editor<V>,
  root: string,
  tx: HistoryTransaction<V>,
  batch: Batch<V>,
  fn: () => void
) => {
  const stateOnly =
    isRecordOnlyChange(batch.change) &&
    (batch.effects.length > 0 || hasV4RecordSteps(batch.change));
  const preserveSelection =
    stateOnly || shouldPreserveHistoricDOMSelection(root, batch);

  tx.tags.add('semantic-command');
  tx.tags.add('history-skip');
  tx.tags.add('historic');

  if (preserveSelection) {
    tx.tags.add('skip-dom-selection');
    tx.tags.add('skip-selection-focus');
    tx.tags.add('skip-scroll-into-view');
  } else {
    tx.tags.add('skip-selection-focus');
  }

  fn();
  setTypedMarks(editor, null);
};

const toChangeValue = <V extends Value>(
  value: EditorDocumentValue<V>
): { children: V; roots?: Record<string, V> } => {
  const changeValue: Record<string, unknown> = value.roots
    ? { roots: value.roots }
    : {};

  copyRoot(changeValue, 'children', value, 'children');

  return changeValue as { children: V; roots?: Record<string, V> };
};

const consumeHistoryBatch = <V extends Value>(
  editor: Editor<V>,
  tx: HistoryTransaction<V>,
  batch: Batch<V>,
  direction: 'redo' | 'undo',
  root: string
) => {
  const target = direction === 'undo' ? 'before' : 'after';
  const caretRoot = getSelection(getEditorRuntimeOwner(editor))
    ? getCurrentSelectionRoot(editor)
    : undefined;
  const facts = historyFactsOf(batch);

  applyDocumentChange(
    getEditorRuntimeOwner(editor),
    keptHistoryChange(editor, batch.change),
    {},
    facts
  );
  if (facts?.kind === 'recorded') countCoreWork('factedReplays');
  for (const effect of batch.effects) {
    emitAnyEditorEffect(
      getEditorRuntimeOwner(editor),
      effect.type,
      effect.value
    );
  }
  if (shouldRestoreHistoricSelection(root, caretRoot, batch, target)) {
    restoreHistoricSelection(editor, tx, batch, root, target);
  }
};

const applyHistoryAction = <V extends Value>(
  editor: Editor<V>,
  tx: HistoryTransaction<V>,
  direction: HistoryAction,
  root: string,
  request: number,
  canonical: boolean
) => {
  const entry = (canonical ? peekHistoryReplayEntry : peekHistoryEntry)(
    editor,
    direction === 'undo' ? 'undos' : 'redos',
    request
  );

  if (!entry) return false;

  stageAnchorHistoryRecovery(
    getEditorRuntimeOwner(editor),
    entry.recovery,
    direction === 'undo' ? 'before' : 'after'
  );

  setActiveHistoryReplayOrigin(editor, entry.origin);
  runHistoricUpdate(editor, root, tx, entry.batch, () => {
    consumeHistoryBatch(editor, tx, entry.batch, direction, root);
    if (entry.carets) {
      restoreHistoryCarets(
        editor,
        historyCaretViews(editor, entry.carets, entry.batch),
        direction === 'undo' ? 'before' : 'after'
      );
    }
  });
  tx.annotations.set(historyAction, direction);
  tx.annotations.set(historyReplayRequest, request);

  return true;
};

const createCollapsedRangeAtTextInsert = (
  group: Extract<HistoryBatchGroup, { kind: 'text' }>,
  offset: number,
  template: Selection
): TextSelection => {
  const afterPoint =
    group.afterPoint ?? failInvariant('Expected value to be defined');
  const point = {
    offset,
    path: [...afterPoint.path],
    ...(group.root === 'main' ? {} : { root: group.root }),
  };

  return SelectionApi.isText(template)
    ? { ...template, anchor: point, focus: point }
    : { anchor: point, focus: point, kind: 'text' };
};

const getTextBurstSelectionBefore = ({
  group,
  isNativeTextInput,
  selectionBefore,
}: {
  group: HistoryBatchGroup | null;
  isNativeTextInput: boolean;
  selectionBefore: Selection;
}): { root: string | undefined; selection: TextSelection } | null => {
  if (
    !isNativeTextInput ||
    group?.kind !== 'text' ||
    group.mode !== 'insert' ||
    !group.afterPoint
  ) {
    return null;
  }

  const insertedLength = group.toAfter - group.fromAfter;
  const insertEnd = group.afterPoint.offset;
  const insertStart = insertEnd - insertedLength;

  if (
    insertedLength <= 1 ||
    insertStart < 0 ||
    group.target.path !== group.afterPoint.path.join('.') ||
    (group.beforePoint !== null &&
      (!isSameHistoryPath(group.beforePoint.path, group.afterPoint.path) ||
        group.beforePoint.offset < insertStart ||
        group.beforePoint.offset > insertEnd))
  ) {
    return null;
  }

  return {
    root: group.root,
    selection: createCollapsedRangeAtTextInsert(
      group,
      insertStart,
      selectionBefore
    ),
  };
};

const canMergeNativeHistory = (
  current: NativeGroupingInput | undefined,
  previous: NativeGroupingInput | undefined,
  withinAutomaticWindow: boolean
) => {
  if (!current && !previous) return withinAutomaticWindow;
  if (!current || !previous || current.origin !== previous.origin) {
    return false;
  }
  if (current.composition !== undefined || previous.composition !== undefined) {
    return (
      current.composition !== undefined &&
      current.composition === previous.composition
    );
  }

  return withinAutomaticWindow;
};

const prepareHistoryBatch = <V extends Value>(
  action: DocumentChange,
  commit: EditorCommit<V>,
  effects: readonly EditorEffect[]
): Readonly<{
  batch: Batch<V>;
  group: HistoryBatchGroup | null;
}> | null => {
  const baseGroup = createHistoryBatchGroup(commit);
  const native = commit.annotations[nativeGroupingInput.key] as
    | NativeGroupingInput
    | undefined;
  const group: HistoryBatchGroup | null = baseGroup
    ? Object.freeze({ ...baseGroup, ...(native ? { native } : {}) })
    : native?.composition === undefined
      ? null
      : Object.freeze({ kind: 'effects', native });
  const resolveSelectionRoot = (
    selection: Selection,
    fallback?: string
  ): string | undefined => {
    if (!selection) return undefined;

    const root = SelectionApi.root(selection) ?? fallback;

    return root === MAIN_ROOT_KEY ? undefined : root;
  };
  let batchSelectionBefore = cloneSelection(commit.selectionBefore);
  let batchSelectionBeforeRoot = resolveSelectionRoot(
    batchSelectionBefore,
    commit.selectionBeforeRoot
  );
  const batchSelectionAfterRoot = resolveSelectionRoot(
    commit.selectionAfter,
    commit.selectionAfterRoot
  );
  const textBurstSelectionBefore = getTextBurstSelectionBefore({
    group,
    isNativeTextInput: commit.tags.includes('native-text-input'),
    selectionBefore: commit.selectionBefore,
  });

  if (textBurstSelectionBefore) {
    batchSelectionBefore = textBurstSelectionBefore.selection;
    batchSelectionBeforeRoot =
      textBurstSelectionBefore.root === MAIN_ROOT_KEY
        ? undefined
        : textBurstSelectionBefore.root;
  }

  if (action.empty && effects.length === 0) {
    return null;
  }

  return Object.freeze({
    batch: {
      change: action,
      effects: effects.toReversed().map(invertEffect),
      selectionAfter: cloneSelection(commit.selectionAfter),
      selectionBefore: batchSelectionBefore,
      ...(batchSelectionAfterRoot !== undefined
        ? { selectionAfterRoot: batchSelectionAfterRoot }
        : {}),
      ...(batchSelectionBeforeRoot !== undefined
        ? { selectionBeforeRoot: batchSelectionBeforeRoot }
        : {}),
    },
    group,
  });
};

/**
 * What the commit settled, as an undo step keeps it: its take-back, and its
 * rest when the commit settled a decision's text, so the step's change is the
 * take-back then the rest.
 */
const settledParts = (
  commit: EditorCommit,
  kept: (change: DocumentChange) => DocumentChange
) => {
  const unsettle = getEditorCommitUnsettle(commit);

  if (!unsettle) return null;

  const rest = getEditorCommitRest(commit);

  return rest
    ? {
        change: kept(unsettle).compose(kept(rest)),
        rest: kept(rest),
        unsettle: kept(unsettle),
      }
    : { unsettle };
};

const carriedBack = (
  runs: readonly CarriedRun[],
  takeBack: DocumentChange,
  after: EditorDocumentValue
) => {
  const carried = runs.flatMap((run) => {
    const inverse = invertCarriedRun(run);
    const change = getInternalDocumentRootChange(takeBack, run.root);
    const base = valueRootIndex(after, run.root);

    return change && carriesRun(change, base, change.apply(base), inverse)
      ? [inverse]
      : [];
  });

  return carried.length > 0 ? { carried } : null;
};

/** The change from the commit's document that takes back its admission. */
const admissionTakeBack = (commit: EditorCommit) => {
  const admitted = getEditorCommitAdmission(commit);

  return admitted
    ? admitted.repair.invert(admitted.base)
    : DocumentChange.empty;
};

const redoWithoutSettlement = (
  editor: Editor,
  inverse: DocumentChange,
  unsettle: DocumentChange,
  undone: EditorDocumentValue
) =>
  collapseDocumentElementPropertyWrites(
    inverse.compose(unsettle, undone),
    undone,
    historyReplaySchemaOf(editor).isSetValued
  );

/**
 * Settle a recorded step by its first write's answer: `blocked` withdraws the
 * step, anything else confirms it, and a rejection or a malformed answer also
 * reports once. A settlement whose commit cannot publish falls back to the
 * base outcome, the step kept and a redo it froze dropped. The settlement runs
 * on the owner, so a view that turns read-only meanwhile does not stop it.
 */
const answerFirstWrite = (
  editor: Editor,
  write: FirstWrite,
  outcome: FirstWriteOutcome
) => {
  if (write.state === 'running' && write.identity) {
    const end =
      outcome.kind === 'blocked' || outcome.kind === 'skipped'
        ? 'withdrawn'
        : 'confirmed';

    if (firstWriteChanges(editor, write.identity, end)) {
      const settlement: FirstWriteSettlement = {
        end,
        published: false,
        undo:
          outcome.kind === 'blocked'
            ? Object.freeze({ reason: outcome.reason, status: 'blocked' })
            : outcome.kind === 'skipped'
              ? Object.freeze({
                  cascade: outcome.cascade,
                  reason: outcome.reason,
                  status: 'skipped',
                })
              : null,
        write,
      };

      try {
        historyFirstWrite.with(settlement, (id) =>
          getEditorRuntime(getEditorRuntimeOwner(editor)).update(
            (tx) => {
              tx.annotations.set(historyFirstWrite.annotation, id);
            },
            { ignoreGuardRefusals: true }
          )
        );
      } catch (error) {
        reportFirstWrite(editor, error);
      }
      if (!settlement.published) {
        dropFrozenRedos(editor, write.identity);
        endFirstWrite(write, 'confirmed');
      }
    } else {
      endFirstWrite(write, end);
    }
  }
  if (outcome.kind === 'failed') reportFirstWrite(editor, outcome.cause);
};

/**
 * Record one session step in its own update. A first write is observed before
 * anything can throw, and the step counts as recorded once History publishes
 * it, whatever faults after.
 */
const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null | undefined)?.then === 'function';

const assertNotHistoryRecord = (commit: EditorCommit) => {
  if (historyRecord.of(commit)) {
    throw new Error('History did not record the session step.');
  }
};

const recordHistoryStep = (
  editor: Editor,
  effect: EditorEffectType,
  value: unknown,
  options: HistoryRecordOptions | undefined
): HistoryRecordResult => {
  const owner = getEditorRuntimeOwner(editor);

  if (editor !== owner && editor.read.view.isReadOnly()) {
    return Object.freeze({ reason: 'read-only', status: 'blocked' });
  }
  if (isProposeOnlyView(editor)) {
    return Object.freeze({ reason: 'propose-only', status: 'blocked' });
  }

  const update = options?.update;

  if (update !== undefined && typeof update !== 'function') {
    throw new Error('History record takes an update callback as a function.');
  }

  const firstWrite = options?.firstWrite;

  if (firstWrite !== undefined && !isThenable(firstWrite)) {
    throw new Error('History record takes a first write as a promise.');
  }
  if (firstWrite !== undefined && update !== undefined) {
    void Promise.resolve(firstWrite).catch(() => {});
    throw new Error(
      'History record cannot combine firstWrite with a companion update.'
    );
  }
  const write = firstWrite
    ? observeFirstWrite(firstWrite, (observed, outcome) =>
        answerFirstWrite(editor, observed, outcome)
      )
    : null;

  if (isInTransaction(owner) || isBuildingTransactionSpec(owner)) {
    throw new Error(
      'History record cannot run inside editor.update or a transaction spec.'
    );
  }
  if (getEffectTypeRuntime(effect).history !== 'session') {
    throw new Error(
      `History records only session effects; "${effect.key}" is not a session effect.`
    );
  }
  const recordScope = resolveHistorySessionRecordScope(editor, effect);

  if (!recordScope) {
    throw new Error(
      `History records only registered session effects; "${effect.key}" has no active replay owner.`
    );
  }

  const lensSession = getViewLensSession(editor);

  if (lensSession && lensSession.getStateFieldsPolicy() !== 'passthrough') {
    return Object.freeze({ reason: 'read-only', status: 'blocked' });
  }

  const token: HistoryRecordToken = {
    fallbackToRoot: recordScope.fallbackToRoot,
    published: false,
    scope: recordScope.scope,
    write,
  };
  let blocked: HistoryOutcome | null;

  try {
    blocked = historyRecord.with(token, (id) =>
      blockedOf(editor, (tx) => {
        if (isThenable(update?.(tx))) {
          throw new Error(
            'History record update callbacks must be synchronous.'
          );
        }
        const invalidUpdate =
          tx.annotations.get(historyRestore) !== undefined
            ? 'restore history'
            : tx.annotations.get(documentReplacement) === true
              ? 'replace the document'
              : tx.tags.has('history-skip')
                ? 'skip history'
                : null;
        if (invalidUpdate) {
          throw new Error(
            `History record update callbacks cannot ${invalidUpdate}.`
          );
        }
        emitAnyEditorEffect(owner, effect, value);
        tx.annotations.set(historyRecord.annotation, id);
      })
    );
  } catch (error) {
    if (!token.published) throw error;
    reportFirstWrite(editor, error);
    return RECORDED_HISTORY_RESULT;
  }
  if (token.published) return RECORDED_HISTORY_RESULT;
  if (blocked && 'reason' in blocked) return blocked;
  throw new Error('History did not record the session step.');
};

const collectSupersededEffectKeys = (
  editor: Editor,
  commit: EditorCommit
): ReadonlySet<string> | undefined => {
  let keys: Set<string> | undefined;
  const add = (key: string) => {
    keys ??= new Set();
    keys.add(key);
  };

  if (commit.dirtyStateKeys.length > 0) {
    const { stateFields } = getPluginRegistry(editor);

    for (const fieldKey of commit.dirtyStateKeys) {
      const registration = stateFields.get(fieldKey);
      const fieldEffect = registration
        ? getStateFieldRuntime(registration.field).effect
        : undefined;

      if (fieldEffect && getEffectTypeRuntime(fieldEffect).history !== 'skip') {
        add(fieldEffect.key);
      }
    }
  }

  for (const effect of commit.effects) {
    if (getEffectTypeRuntime(effect.type).history === 'skip') continue;
    if (isStateFieldEffect(effect.type)) {
      add(effect.type.key);
    }
  }

  return keys;
};

const shouldSaveCommit = (
  editor: Editor,
  before: EditorDocumentValue,
  commit: EditorCommit,
  effects: readonly EditorEffect[],
  hasRecovery = false
) =>
  !commit.tags.includes('history-skip') &&
  !commit.tags.includes('historic') &&
  !commit.annotations[documentReplacement.key] &&
  !shouldSkipHistoryForOnlyProperties(
    editor,
    before,
    commit,
    effects,
    hasRecovery
  ) &&
  (!commit.changes.empty || effects.length > 0);

const commitChangesHistoryTopStep = (
  editor: Editor,
  before: EditorDocumentValue,
  commit: EditorCommit,
  effects: readonly EditorEffect[]
): boolean => {
  if (
    COMMIT_ENTRIES.has(commit) ||
    COMMIT_STEPS.has(commit) ||
    commit.tags.includes('historic') ||
    commit.annotations[documentReplacement.key] === true ||
    commit.annotations[historyRestore.key] !== undefined ||
    commit.annotations[historyCoordinatorControl.key] !== undefined ||
    commit.annotations[historyReplayDrop.key] !== undefined ||
    commit.annotations[historyReplaySettlement.key] !== undefined
  ) {
    return true;
  }

  if (
    historyFirstWrite.of(commit)?.write.identity ||
    commit.annotations[historyReplayClaim.key] !== undefined
  ) {
    return false;
  }

  const { recordSets } = getCompiledEditorSchema(editor);
  const { stateFields } = getPluginRegistry(editor);
  const changes = filterDocumentChangeRegisterKeys(
    withoutRetainedRecordSets(commit.changes, recordSets),
    (key) => {
      const registration = stateFields.get(key);

      return registration
        ? getStateFieldRuntime(registration.field).history !== 'skip'
        : true;
    }
  );
  const keptEffects = effects.filter(
    (effect) => getEffectTypeRuntime(effect.type).history !== 'skip'
  );
  const hasRecovery = hasAnchorHistoryRecovery(commit);

  if (!shouldSaveCommit(editor, before, commit, keptEffects, hasRecovery)) {
    return false;
  }

  if (
    keptEffects.length === 0 &&
    !hasRecovery &&
    isInternalDocumentChangeNoop(changes, before)
  ) {
    return false;
  }

  return true;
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
      const redoParts =
        selectiveAction.direction === 'redo'
          ? settledParts(commit, kept)
          : null;
      const taken = selectiveAction.unsettle && kept(selectiveAction.unsettle);
      const replayed = selectiveAction.rest && kept(selectiveAction.rest);
      const unsettled =
        selectiveAction.direction === 'undo' && taken
          ? { after: taken.apply(before), change: taken }
          : undefined;
      const redone =
        unsettled && replayed
          ? {
              change: collapseDocumentElementPropertyWrites(
                admissionTakeBack(commit).compose(
                  replayed.invert(unsettled.after),
                  after
                ),
                after,
                historyReplaySchemaOf(editor).isSetValued
              ),
              selectionAfter: mapHistorySelection(
                editor,
                selectiveAction.batch.selectionAfter,
                unsettled.change,
                before,
                unsettled.after,
                selectiveAction.batch.selectionAfterRoot ?? MAIN_ROOT_KEY,
                true
              ),
            }
          : null;
      const oppositeChange =
        redoParts?.change ??
        redone?.change ??
        (unsettled
          ? redoWithoutSettlement(editor, getInverse(), unsettled.change, after)
          : getInverse());
      const oppositeBatch: Batch | null =
        oppositeChange.empty && effects.length === 0
          ? null
          : withHistoryRest(
              withHistoryUnsettle(
                withHistoryFacts(
                  {
                    ...selectiveAction.batch,
                    change: oppositeChange,
                    effects: effects.toReversed().map(invertEffect),
                    ...(redone
                      ? { selectionAfter: redone.selectionAfter }
                      : {}),
                  },
                  inverseFacts(oppositeChange)
                ),
                redoParts?.unsettle
              ),
              redoParts?.rest
            );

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

      const carried = historyCarriedOf(batch);
      const rest = historyRestOf(batch);
      const unsettle = historyUnsettleOf(batch);
      const taken = unsettle && kept(unsettle);
      const replayed = rest && kept(rest);
      const redoParts = action === 'redo' ? settledParts(commit, kept) : null;
      const unsettled =
        action === 'undo' && taken
          ? { after: taken.apply(before), change: taken }
          : undefined;
      // The redo of a two-part step takes back what the undo's admission
      // wrote, then replays the inverse of the rest, so its admission settles
      // the decision again against the document it then finds. Its caret
      // follows the letters the take-back keeps.
      const redone =
        unsettled && replayed
          ? {
              change: collapseDocumentElementPropertyWrites(
                admissionTakeBack(commit).compose(
                  replayed.invert(unsettled.after),
                  after
                ),
                after,
                historyReplaySchemaOf(editor).isSetValued
              ),
              selectionAfter: mapHistorySelection(
                editor,
                batch.selectionAfter,
                unsettled.change,
                before,
                unsettled.after,
                batch.selectionAfterRoot ?? MAIN_ROOT_KEY,
                true
              ),
            }
          : null;

      const change =
        redone?.change ??
        (unsettled
          ? redoWithoutSettlement(editor, getInverse(), unsettled.change, after)
          : getInverse());
      const program = historyProgramOf(batch);
      const inverted =
        program && !redoParts
          ? invertedCarryProgram(
              historyReplaySchemaOf(editor),
              program,
              entry.base,
              after,
              change
            )
          : undefined;
      const oppositeCarried = inverted
        ? [inverted.run]
        : carried
          ? carriedBack(carried, change, after)?.carried
          : undefined;
      const oppositeChange = redoParts?.change ?? change;
      const oppositeBatch = withHistoryCarried(
        withHistoryRest(
          withHistoryUnsettle(
            withHistoryFacts(
              withHistoryProgram(
                {
                  ...batch,
                  ...redone,
                  change: oppositeChange,
                  effects: effects.toReversed().map(invertEffect),
                },
                inverted?.program
              ),
              inverseFacts(change)
            ),
            redoParts?.unsettle
          ),
          redoParts?.rest
        ),
        oppositeCarried
      );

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
        const request = nextHistoryReplayRequest;
        nextHistoryReplayRequest += 1;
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
      ): HistoryResult => {
        if (getEffectTypeRuntime(sessionEffect.type).history !== 'session') {
          throw new Error(
            `Session history effect "${sessionEffect.type.key}" is not a session effect.`
          );
        }

        const replayOwner = resolveHistorySessionReplay(
          editor,
          sessionEffect.type,
          entry.identity
        );

        const owner = getEditorRuntimeOwner(editor);
        const { activation } = runtime;
        if (!activation) return EMPTY_HISTORY_RESULT;

        const request = nextHistoryReplayRequest;
        nextHistoryReplayRequest += 1;
        const root = getEditorUpdateRoot(editor);
        const releaseAdmitted = replayOwner
          ? retainAdmittedSessionEffect(editor, sessionEffect.type)
          : () => {};
        // The store's claim says whether this replay still settles, so a
        // configure that keeps the store keeps it settleable, and the check
        // creates no store after deactivation.
        const holdsClaim = () =>
          captureHistoryState(editor)?.pendingReplay?.request === request;
        const report = (cause: unknown) =>
          reportEditorLifecycleError({
            cause,
            direction,
            editor,
            phase: 'replay',
            source: 'history',
          });
        const settleStatus = (status: 'blocked' | 'skipped') => {
          getEditorRuntime(owner).update(
            (tx) => {
              tx.annotations.set(historyReplaySettlement, {
                request,
                status,
              });
            },
            { ignoreGuardRefusals: true }
          );
        };
        const fail = (cause: unknown): HistorySettlement => {
          releaseAdmitted();
          if (holdsClaim()) {
            try {
              settleStatus('blocked');
            } catch (clearError) {
              if (clearError !== cause) report(clearError);
            }
          }
          report(cause);
          return FAILED_HISTORY_RESULT;
        };

        const nonSessionEffects = (effects: readonly EditorEffect[]) =>
          effects.filter(
            (effect) => getEffectTypeRuntime(effect.type).history !== 'session'
          );
        const mapNonSessionEffects = (
          effects: readonly EditorEffect[],
          changes: readonly DocumentChange[]
        ) =>
          effects.length > 0 && changes.length > 0
            ? mapEffectsOverChanges(effects, changes)
            : effects;
        const readOnlyBlocked = Object.freeze({
          reason: 'read-only',
          status: 'blocked',
        }) satisfies HistoryOutcome;
        const replayOrigin =
          direction === 'undo' ? 'history-undo' : 'history-redo';

        const rawCompanionChange = keptHistoryChange(
          editor,
          entry.batch.change
        );
        const rawCompanionEffects = nonSessionEffects(entry.batch.effects);

        const checkCompanionAccess = (
          companionChange: DocumentChange,
          companionEffects: readonly EditorEffect[],
          currentDoc: EditorDocumentValue
        ): HistoryOutcome | null => {
          if (companionChange.empty && companionEffects.length === 0) {
            return null;
          }
          if (editor !== owner && editor.read.view.isReadOnly()) {
            return readOnlyBlocked;
          }
          if (isProposeOnlyView(editor)) {
            return Object.freeze({ reason: 'propose-only', status: 'blocked' });
          }
          const lensSession = getViewLensSession(editor);

          if (lensSession) {
            if (
              !isHistoryEffectsConfinedToLens(
                editor,
                lensSession,
                companionEffects
              )
            ) {
              return readOnlyBlocked;
            }
            if (!companionChange.empty) {
              let afterDoc: EditorDocumentValue;

              try {
                afterDoc = companionChange.apply(currentDoc);
              } catch {
                return readOnlyBlocked;
              }
              if (
                !isHistoryChangeConfinedToLens(
                  owner,
                  lensSession,
                  currentDoc,
                  afterDoc,
                  companionChange
                )
              ) {
                return readOnlyBlocked;
              }
            }
          }

          return null;
        };

        const applyCompanion = (
          tx: HistoryTransaction,
          change: DocumentChange,
          effects: readonly EditorEffect[],
          extraEffect?: EditorEffect
        ) => {
          runHistoricUpdate(editor, root, tx, entry.batch, () => {
            if (!change.empty) applyDocumentChange(owner, change);
            for (const companionEffect of effects) {
              emitAnyEditorEffect(
                owner,
                companionEffect.type,
                companionEffect.value
              );
            }
            if (extraEffect) {
              emitAnyEditorEffect(owner, extraEffect.type, extraEffect.value);
            }
          });
        };

        const preflightCompanion = (): HistoryOutcome | null => {
          if (rawCompanionChange.empty && rawCompanionEffects.length === 0) {
            return null;
          }
          const accessBlocked = checkCompanionAccess(
            rawCompanionChange,
            rawCompanionEffects,
            getEditorDocumentValue(owner)
          );

          if (accessBlocked) return accessBlocked;

          let refused: HistoryOutcome | null = null;
          const allowed = getEditorRuntime(editor).can(
            (tx) => {
              applyCompanion(tx, rawCompanionChange, rawCompanionEffects);
              return true;
            },
            {
              onRefusal: (refusal) => {
                refused = Object.freeze({
                  reason: refusalReason(refusal),
                  status: 'blocked',
                });
              },
              origin: replayOrigin,
              root,
            }
          );

          return refused ?? (allowed ? null : readOnlyBlocked);
        };

        if (replayOwner) {
          const preflightBlocked = preflightCompanion();

          if (preflightBlocked) {
            releaseAdmitted();
            return preflightBlocked;
          }
        }

        runtime.pendingReplayClaims.set(request, {
          activation,
          direction,
          entry: entry.resolved,
          identity: entry.identity,
          request,
          undosAtClaim: direction === 'redo' ? resolveUndoHead(editor) : null,
        });
        let claimBlocked;
        try {
          claimBlocked = blockedOf(editor, (tx) => {
            tx.annotations.set(historyReplayClaim, request);
          });
        } catch (error) {
          if (!holdsClaim()) {
            releaseAdmitted();
            throw error;
          }
          return fail(error);
        } finally {
          runtime.pendingReplayClaims.delete(request);
        }
        if (!holdsClaim()) {
          releaseAdmitted();
          return claimBlocked ?? FAILED_HISTORY_RESULT;
        }

        type CompanionResolution =
          | Readonly<{
              change: DocumentChange;
              effects: readonly EditorEffect[];
              ok: true;
            }>
          | Readonly<{
              missingParents?: readonly string[];
              ok: false;
              reason: string;
            }>;

        const resolveCompanionForApply = (
          currentDoc: EditorDocumentValue
        ): CompanionResolution => {
          const pending = captureHistoryState(editor)?.pendingReplay;
          const rebaseFailed: CompanionResolution = {
            ok: false,
            reason: 'rebase-failed',
          };

          if (pending?.phase === 'dropped') {
            return rawCompanionChange.empty && rawCompanionEffects.length === 0
              ? { change: DocumentChange.empty, effects: [], ok: true }
              : rebaseFailed;
          }

          const refusalOf = (batch: Batch): CompanionResolution | null => {
            const refusal = historyRefusalOf(batch);

            return refusal
              ? {
                  missingParents: refusal.missingParents,
                  ok: false,
                  reason: refusal.reason,
                }
              : null;
          };

          const entryRefusal = refusalOf(entry.batch);

          if (entryRefusal) return entryRefusal;

          const claimChanges = listPendingReplayChanges(
            pending?.claimChanges ?? null
          );
          const interveningChanges = claimChanges.map((item) => item.change);

          if (rawCompanionChange.empty) {
            return {
              change: DocumentChange.empty,
              effects: mapNonSessionEffects(
                rawCompanionEffects,
                interveningChanges
              ),
              ok: true,
            };
          }

          if (
            pending?.phase === 'attached' &&
            claimChanges.length === 0 &&
            !hasDroppedImmutableRecord(
              rawCompanionChange,
              entry.base,
              currentDoc,
              entry.origin?.outside ?? null
            )
          ) {
            return {
              change: rawCompanionChange,
              effects: rawCompanionEffects,
              ok: true,
            };
          }

          const schema = historyReplaySchemaOf(editor);
          const finishRebase = (
            rebased: ReturnType<typeof rebaseSelectiveEntryToHead>,
            effects: readonly EditorEffect[],
            changes: readonly DocumentChange[]
          ): CompanionResolution =>
            rebased.ok
              ? {
                  change: keptHistoryChange(editor, rebased.change),
                  effects: mapNonSessionEffects(effects, changes),
                  ok: true,
                }
              : {
                  missingParents: rebased.missingParents,
                  ok: false,
                  reason: rebased.reason,
                };
          const rebaseEntryOverJournal = (
            claimedEntry: ResolvedHistoryEntry<Value>
          ): CompanionResolution => {
            const existingRefusal = refusalOf(claimedEntry.batch);

            if (existingRefusal) return existingRefusal;
            const forwardSteps: SelectiveForwardStep[] = [];

            for (const item of claimChanges) {
              const steps = stepsOfChange(
                item.before,
                item.change,
                schema.isSetValued
              );

              if (steps === null) return rebaseFailed;
              forwardSteps.push({
                after: item.after,
                base: item.before,
                records: getInternalDocumentChangeRecords(item.change),
                steps,
              });
            }

            return finishRebase(
              rebaseSelectiveEntryToHead(
                [claimedEntry],
                0,
                currentDoc,
                schema.isSetValued,
                'block',
                forwardSteps
              ),
              nonSessionEffects(claimedEntry.batch.effects),
              interveningChanges
            );
          };

          if (direction === 'undo' || pending?.phase === 'attached') {
            const { entries } = resolveHistoryStackEntries(
              owner,
              direction === 'undo' ? 'undos' : 'redos'
            );
            const targetIndex = entries.findIndex(
              (candidate) => candidate.identity === entry.identity
            );

            if (targetIndex === -1) {
              return pending?.entry
                ? rebaseEntryOverJournal(pending.entry)
                : rebaseFailed;
            }

            const live = entries[targetIndex];
            const liveRefusal = refusalOf(live.batch);

            if (liveRefusal) return liveRefusal;

            if (
              targetIndex === 0 &&
              !hasDroppedImmutableRecord(
                keptHistoryChange(editor, live.batch.change),
                live.base,
                currentDoc,
                live.origin?.outside ?? null
              )
            ) {
              return {
                change: keptHistoryChange(editor, live.batch.change),
                effects: nonSessionEffects(live.batch.effects),
                ok: true,
              };
            }

            const followingChanges: DocumentChange[] = [];

            for (let j = targetIndex - 1; j >= 0; j -= 1) {
              try {
                followingChanges.push(
                  entries[j].batch.change.invert(entries[j].base)
                );
              } catch {
                // Skip uninvertible intermediate entries when mapping companion effects.
              }
            }

            return finishRebase(
              rebaseSelectiveEntryToHead(
                entries,
                targetIndex,
                currentDoc,
                schema.isSetValued,
                'block'
              ),
              nonSessionEffects(live.batch.effects),
              followingChanges
            );
          }

          return pending?.phase === 'detached' && pending.entry
            ? rebaseEntryOverJournal(pending.entry)
            : rebaseFailed;
        };

        const finishApplied = (
          blocked: HistoryOutcome | null
        ): HistoryResult => {
          const receipt = runtime.preparedReplays.get(request);
          runtime.preparedReplays.delete(request);
          if (holdsClaim()) {
            settleStatus('blocked');
            return blocked ?? FAILED_HISTORY_RESULT;
          }
          const result = Object.freeze({
            status: 'applied',
          }) satisfies HistorySettlement;

          if (receipt) recordEditorHistoryReplayReceipt(result, receipt);
          return result;
        };

        const settle = (
          rawOwnerResult: EditorEffectHistoryReplayResult
        ): HistoryResult => {
          try {
            const ownerResult = parseSessionReplayResult(rawOwnerResult);
            if (!holdsClaim()) {
              return ownerResult.status === 'applied'
                ? Object.freeze({ status: 'applied' })
                : ownerResult.status === 'skipped'
                  ? EMPTY_HISTORY_RESULT
                  : ownerResult;
            }
            if (ownerResult.status === 'blocked') {
              settleStatus('blocked');
              return ownerResult;
            }

            const currentDoc = getEditorDocumentValue(owner);

            if (ownerResult.status === 'skipped') {
              const editedDuringClaim =
                captureHistoryState(editor)?.pendingReplay?.edited === true;
              settleStatus('skipped');
              if (holdsClaim()) {
                settleStatus('blocked');
                return FAILED_HISTORY_RESULT;
              }
              if (singleStep) {
                return editedDuringClaim || ownerResult.cascade === false
                  ? SKIPPED_NO_CASCADE_HISTORY_RESULT
                  : SKIPPED_HISTORY_RESULT;
              }
              return editedDuringClaim || ownerResult.cascade === false
                ? EMPTY_HISTORY_RESULT
                : scopedReplayOptions &&
                    usesSelectiveReplay(scopedReplayOptions)
                  ? replaySelective(direction, scopedReplayOptions, false)
                  : replayHead(direction, false, scopedReplayOptions);
            }

            const companion = resolveCompanionForApply(currentDoc);

            if (!companion.ok) {
              settleStatus('blocked');
              return Object.freeze({
                ...(companion.missingParents?.length
                  ? {
                      missingParents: Object.freeze([
                        ...companion.missingParents,
                      ]),
                    }
                  : {}),
                reason: companion.reason,
                status: 'blocked',
              });
            }

            const settlementAccessBlocked = checkCompanionAccess(
              companion.change,
              companion.effects,
              currentDoc
            );

            if (settlementAccessBlocked) {
              settleStatus('blocked');
              return settlementAccessBlocked;
            }

            const replayedEffect = createEditorEffect(
              sessionEffect.type,
              ownerResult.value
            );
            const hasCompanion =
              !companion.change.empty || companion.effects.length > 0;
            const applySettlement = (tx: EditorUpdateTransaction) => {
              applyCompanion(
                tx,
                companion.change,
                companion.effects,
                replayedEffect
              );
              tx.annotations.set(historyReplaySettlement, {
                request,
                status: 'applied',
              });
            };
            return finishApplied(
              hasCompanion
                ? blockedOf(editor, applySettlement, { origin: replayOrigin })
                : (getEditorRuntime(owner).update(applySettlement, {
                    ignoreGuardRefusals: true,
                  }),
                  null)
            );
          } catch (error) {
            runtime.preparedReplays.delete(request);
            return fail(error);
          } finally {
            releaseAdmitted();
          }
        };

        if (!replayOwner) {
          return settle({
            reason: 'history-owner-unregistered',
            status: 'skipped',
          });
        }

        const write =
          direction === 'undo' ? firstWriteOf(entry.identity) : undefined;
        let ownerResult;
        try {
          ownerResult = replayOwner(
            sessionEffect.value,
            Object.freeze({
              editor,
              firstWrite: write?.parsed ?? null,
            })
          );
        } catch (error) {
          return fail(error);
        }
        if (!isThenable(ownerResult)) {
          return settle(ownerResult as EditorEffectHistoryReplayResult);
        }

        const finishAsyncCascade = (
          cascaded: HistoryResult
        ): HistorySettlement | Promise<HistorySettlement> => {
          if (cascaded.status === 'pending') return cascaded.settled;
          if (cascaded.status === 'busy') {
            reportFailedHistoryReplay(
              editor,
              direction,
              new Error('History replay became busy during skipped cascade.')
            );
            return FAILED_HISTORY_RESULT;
          }
          return cascaded;
        };

        // A first write that answers `blocked` or `skipped` first withdraws the
        // step and settles this undo; the owner's later answer is dropped.
        let withdrawn = false;
        const owned: Promise<HistorySettlement> = Promise.resolve(
          ownerResult
        ).then(
          (result) => {
            if (withdrawn) {
              releaseAdmitted();
              return FAILED_HISTORY_RESULT;
            }
            if (write) write.settleUndo = null;
            return finishAsyncCascade(settle(result));
          },
          (error: unknown) => {
            if (withdrawn) {
              releaseAdmitted();
              return FAILED_HISTORY_RESULT;
            }
            if (write) write.settleUndo = null;
            return fail(error);
          }
        );

        return Object.freeze({
          settled:
            write?.state === 'running'
              ? Promise.race([
                  new Promise<HistorySettlement>((resolve) => {
                    write.settleUndo = (withdrawal) => {
                      withdrawn = true;
                      releaseAdmitted();
                      if (withdrawal.status === 'skipped') {
                        if (singleStep) {
                          resolve(SKIPPED_HISTORY_RESULT);
                          return;
                        }
                        if (!withdrawal.cascade) {
                          resolve(EMPTY_HISTORY_RESULT);
                          return;
                        }
                        try {
                          const cascaded =
                            scopedReplayOptions &&
                            usesSelectiveReplay(scopedReplayOptions)
                              ? replaySelective(
                                  direction,
                                  scopedReplayOptions,
                                  false
                                )
                              : replayHead(
                                  direction,
                                  false,
                                  scopedReplayOptions
                                );
                          Promise.resolve(finishAsyncCascade(cascaded)).then(
                            resolve,
                            (error: unknown) => {
                              reportFailedHistoryReplay(
                                editor,
                                direction,
                                error
                              );
                              resolve(FAILED_HISTORY_RESULT);
                            }
                          );
                        } catch (error) {
                          reportFailedHistoryReplay(editor, direction, error);
                          resolve(FAILED_HISTORY_RESULT);
                        }
                        return;
                      }
                      resolve(withdrawal);
                    };
                  }),
                  owned,
                ])
              : owned,
          status: 'pending',
        });
      };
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
        const stillMissing = preservedRefusal
          ? preservedRefusal.missingParents.filter(
              (id) => lookupElementId(owner, id) === null
            )
          : [];

        if (preservedRefusal?.reason === 'root-content-diverged') {
          return Object.freeze({
            reason: preservedRefusal.reason,
            status: 'blocked',
          });
        }
        if (preservedRefusal && stillMissing.length > 0 && mode === 'block') {
          return Object.freeze({
            missingParents: Object.freeze(stillMissing),
            reason: preservedRefusal.reason,
            status: 'blocked',
          });
        }

        const currentDoc = getEditorDocumentValue(owner);
        const schema = historyReplaySchemaOf(editor);
        const rebased =
          preservedRefusal && stillMissing.length > 0
            ? targetEntry.batch.change.empty
              ? {
                  change: DocumentChange.empty,
                  missingParents: stillMissing,
                  ok: true as const,
                }
              : (() => {
                  const res = rebaseSelectiveEntryToHead(
                    entries,
                    targetIndex,
                    currentDoc,
                    schema.isSetValued,
                    mode,
                    [],
                    undefined,
                    true
                  );

                  return res.ok
                    ? {
                        ...res,
                        missingParents: [
                          ...new Set([...stillMissing, ...res.missingParents]),
                        ],
                      }
                    : {
                        ...res,
                        missingParents: [
                          ...new Set([...stillMissing, ...res.missingParents]),
                        ],
                      };
                })()
            : preservedRefusal &&
                stillMissing.length === 0 &&
                preservedRefusal.salvagedBase &&
                preservedRefusal.salvagedChange
              ? rebaseSalvagedRefusalChange(
                  preservedRefusal.salvagedBase,
                  preservedRefusal.salvagedChange,
                  currentDoc,
                  schema.isSetValued,
                  mode
                )
              : rebaseSelectiveEntryToHead(
                  entries,
                  targetIndex,
                  currentDoc,
                  schema.isSetValued,
                  mode
                );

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

        const request = nextHistoryReplayRequest;

        nextHistoryReplayRequest += 1;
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
        let simDoc = currentDoc;
        let netChange = DocumentChange.empty;
        const maxMatchedIndex = matchedIndices.at(-1) ?? 0;
        const effectiveForwards = buildInitialSelectiveForwards(
          entries,
          maxMatchedIndex,
          schema.isSetValued
        );

        if (effectiveForwards === null) {
          return Object.freeze({ reason: 'rebase-failed', status: 'blocked' });
        }

        const extraForward: SelectiveForwardStep[] = [];
        const allMissing = new Set<string>();
        const collectedEffects: Array<Batch['effects'][number]> = [];

        for (const index of matchedIndices) {
          const entry = entries[index];
          const preservedRefusal = historyRefusalOf(entry.batch);
          const stillMissing = preservedRefusal
            ? preservedRefusal.missingParents.filter(
                (id) => lookupElementId(owner, id) === null
              )
            : [];

          if (preservedRefusal?.reason === 'root-content-diverged') {
            return Object.freeze({
              reason: preservedRefusal.reason,
              status: 'blocked',
            });
          }
          if (preservedRefusal && stillMissing.length > 0) {
            if (mode === 'block') {
              return Object.freeze({
                missingParents: Object.freeze(stillMissing),
                reason: preservedRefusal.reason,
                status: 'blocked',
              });
            }
            for (const missing of stillMissing) {
              allMissing.add(missing);
            }
            if (entry.batch.change.empty) {
              continue;
            }
          }

          const rebased =
            preservedRefusal &&
            stillMissing.length === 0 &&
            preservedRefusal.salvagedBase &&
            preservedRefusal.salvagedChange
              ? rebaseSalvagedRefusalChange(
                  preservedRefusal.salvagedBase,
                  preservedRefusal.salvagedChange,
                  simDoc,
                  schema.isSetValued,
                  mode
                )
              : rebaseSelectiveEntryToHead(
                  entries,
                  index,
                  simDoc,
                  schema.isSetValued,
                  mode,
                  extraForward,
                  effectiveForwards,
                  Boolean(preservedRefusal && stillMissing.length > 0)
                );

          if (!rebased.ok) {
            const mergedMissing = [
              ...new Set([...allMissing, ...rebased.missingParents]),
            ];

            return Object.freeze({
              ...(mergedMissing.length > 0 &&
              rebased.reason !== 'root-content-diverged'
                ? {
                    missingParents: Object.freeze(mergedMissing),
                  }
                : {}),
              reason: rebased.reason,
              status: 'blocked',
            });
          }

          for (const missing of rebased.missingParents) allMissing.add(missing);
          for (const effect of entry.batch.effects) {
            collectedEffects.push(effect);
          }

          const stepChange = keptHistoryChange(editor, rebased.change);
          const nextSimDoc = stepChange.empty
            ? simDoc
            : (stepChange.apply(simDoc) as EditorDocumentValue);
          const diamondCancelled =
            rebased.missingParents.length === 0 &&
            stillMissing.length === 0 &&
            cancelSelectiveForwardDiamond(
              effectiveForwards,
              extraForward,
              index,
              entry,
              nextSimDoc,
              schema.isSetValued,
              keptHistoryChange(editor, entry.batch.change),
              getInternalDocumentChangeRecords(stepChange)
            );

          if (!stepChange.empty) {
            if (!diamondCancelled) {
              const extraSteps =
                getV4Steps(stepChange) ??
                extractV4Between(simDoc, nextSimDoc, {
                  isSetValued: schema.isSetValued,
                });
              const extraRecords = getInternalDocumentChangeRecords(stepChange);

              extraForward.push({
                after: nextSimDoc,
                base: simDoc,
                ...(extraRecords.size > 0 ? { records: extraRecords } : {}),
                steps: extraSteps,
              });
            }
            netChange = netChange.empty
              ? stepChange
              : netChange.compose(stepChange, currentDoc);
            simDoc = nextSimDoc;
          }
        }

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

        const lensSession = getViewLensSession(editor);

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

        const request = nextHistoryReplayRequest;

        nextHistoryReplayRequest += 1;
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
      const lensSession = getViewLensSession(editor);

      if (lensSession) {
        const owner = getEditorRuntimeOwner(editor);
        const isEntryConfined = (
          entry: Readonly<{
            base: EditorDocumentValue;
            batch: Batch;
            identity: object;
          }>
        ): boolean => isHistoryEntryConfinedToLens(editor, lensSession, entry);
        const isHeadEntryConfined = (stack: 'redos' | 'undos'): boolean => {
          try {
            const entry = peekHistoryEntry(owner, stack);

            return entry ? isEntryConfined(entry) : false;
          } catch {
            return false;
          }
        };

        return Object.assign(() => createEmptyLensHistory(owner, lensSession), {
          entries: (
            branch: 'redo' | 'undo' = 'undo',
            filter?: HistoryScopeFilter
          ) =>
            withPublishedHistoryState(owner, () => {
              try {
                return listHistoryEntries(
                  owner,
                  branch === 'redo' ? 'redos' : 'undos',
                  filter,
                  isEntryConfined
                );
              } catch {
                return [];
              }
            }),
          hasRedo: (filter?: HistoryScopeFilter) =>
            withPublishedHistoryState(owner, () => {
              if (isRedoFrozen(owner)) return false;
              if (hasScopeFilter(filter)) {
                try {
                  return (
                    listHistoryEntries(owner, 'redos', filter, isEntryConfined)
                      .length > 0
                  );
                } catch {
                  return false;
                }
              }

              return isHeadEntryConfined('redos');
            }),
          hasUndo: (filter?: HistoryScopeFilter) =>
            withPublishedHistoryState(owner, () => {
              if (hasScopeFilter(filter)) {
                try {
                  return (
                    listHistoryEntries(owner, 'undos', filter, isEntryConfined)
                      .length > 0
                  );
                } catch {
                  return false;
                }
              }

              return isHeadEntryConfined('undos');
            }),
          pending: () =>
            withPublishedHistoryState(owner, () =>
              readVisiblePendingDirection(
                editor,
                readPendingHistoryReplay(owner)
              )
            ),
        }) satisfies HistoryStateApi;
      }

      return Object.assign(() => readHistory(editor), {
        entries: (
          branch: 'redo' | 'undo' = 'undo',
          filter?: HistoryScopeFilter
        ) =>
          withPublishedHistoryState(editor, () => {
            try {
              return listHistoryEntries(
                editor,
                branch === 'redo' ? 'redos' : 'undos',
                filter
              );
            } catch {
              return [];
            }
          }),
        hasRedo: (filter?: HistoryScopeFilter) =>
          withPublishedHistoryState(editor, () => {
            if (isRedoFrozen(editor)) return false;
            try {
              if (hasScopeFilter(filter)) {
                return listHistoryEntries(editor, 'redos', filter).length > 0;
              }

              return peekHistoryEntry(editor, 'redos') !== undefined;
            } catch {
              return false;
            }
          }),
        hasUndo: (filter?: HistoryScopeFilter) =>
          withPublishedHistoryState(editor, () => {
            try {
              if (hasScopeFilter(filter)) {
                return listHistoryEntries(editor, 'undos', filter).length > 0;
              }

              return peekHistoryEntry(editor, 'undos') !== undefined;
            } catch {
              return false;
            }
          }),
        pending: () =>
          withPublishedHistoryState(
            editor,
            () => readPendingHistoryReplay(editor)?.direction ?? null
          ),
      }) satisfies HistoryStateApi;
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
          const id = nextHistoryToken;

          nextHistoryToken += 1;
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
      let namedRefCache:
        | Readonly<{
            names: unknown;
            namingSet: string;
            pending: unknown;
            redos: unknown;
            refs: ReadonlySet<string>;
            revision: number;
            undos: unknown;
          }>
        | undefined;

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
          referencesNamedRecord: (namingSet, names, targetId) =>
            withPublishedHistoryState(editor, () => {
              const store = getStore(editor);

              if (
                namedRefCache &&
                namedRefCache.revision === store.revision &&
                namedRefCache.undos === store.undos &&
                namedRefCache.redos === store.redos &&
                namedRefCache.pending === store.pendingReplay &&
                namedRefCache.namingSet === namingSet &&
                namedRefCache.names === names
              ) {
                return namedRefCache.refs.has(targetId);
              }

              const refs = new Set<string>();
              const seenBatches = new WeakSet<Batch>();
              const seenBranches = new WeakSet<object>();
              const collectRec = (rec: unknown) => {
                let parsed: unknown = rec;

                if (typeof parsed === 'string') {
                  try {
                    parsed = JSON.parse(parsed);
                  } catch {
                    return;
                  }
                }
                if (!parsed || typeof parsed !== 'object') return;
                try {
                  const found = names(
                    parsed as Readonly<Record<string, unknown>>
                  );

                  if (found) {
                    for (const id of found) refs.add(id);
                  }
                } catch {
                  // Ignore malformed legacy or partial patch shapes.
                }
              };
              const collectChange = (change: DocumentChange | undefined) => {
                if (!change) return;
                for (const step of getV4RecordSteps(change)) {
                  if (step.recordSet !== namingSet) continue;
                  if (step.action === 'put') collectRec(step.record);
                  else if (step.action === 'patch') collectRec(step.delta.set);
                }
                const entries =
                  getInternalDocumentChangeRecords(change).get(namingSet);

                if (entries) {
                  for (const value of entries.values()) {
                    if (value !== null) collectRec(value);
                  }
                }
              };
              const collectBatch = (batch: Batch | null | undefined) => {
                for (
                  let current: Batch | null | undefined = batch;
                  current && !seenBatches.has(current);
                  current = historyFallbackOf(current)
                ) {
                  seenBatches.add(current);
                  collectChange(current.change);
                  collectChange(historyUnsettleOf(current));
                  collectChange(historyRestOf(current));
                }
              };
              const collectBranch = (
                branch: HistoryBranch<Value> | null | undefined
              ) => {
                for (
                  let current: HistoryBranch<Value> | null | undefined = branch;
                  current && !seenBranches.has(current);
                  current = current.next
                ) {
                  seenBranches.add(current);
                  collectBatch(current.batch);
                  const { kept } = current;

                  if (kept) {
                    collectBranch(
                      kept.kind === 'fallback' ? kept.plain : kept.branch
                    );
                  }
                }
              };

              collectBranch(store.undos);
              collectBranch(store.redos);
              if (store.pendingReplay) {
                const { entry, undosAtClaim } = store.pendingReplay;

                if (entry) {
                  collectBatch(entry.batch);
                  if (entry.kept) {
                    collectBranch(
                      entry.kept.kind === 'fallback'
                        ? entry.kept.plain
                        : entry.kept.branch
                    );
                  }
                }
                if (undosAtClaim && undosAtClaim !== 'trimmed') {
                  collectBranch(undosAtClaim);
                }
              }

              namedRefCache = {
                names,
                namingSet,
                pending: store.pendingReplay,
                redos: store.redos,
                refs,
                revision: store.revision,
                undos: store.undos,
              };

              return refs.has(targetId);
            }),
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

const breakHistoryAutomaticGroup = (editor: Editor): void => {
  const runtime = peekHistoryRuntime(editor);

  if (runtime) runtime.lastAutomaticGroupTime = undefined;
};

// Intra-package helpers for history-coordinator.ts; omitted from history/index.ts.
const flushPendingCoordinatorClear = (owner: Editor): void => {
  const pendingMode = PENDING_COORDINATOR_CLEARS.get(owner);

  if (!pendingMode) return;
  PENDING_COORDINATOR_CLEARS.delete(owner);
  clearEditorHistoryForCoordinator(owner, pendingMode);
};

export const clearEditorHistoryForCoordinator = (
  editor: Editor,
  mode: 'all' | 'redos'
): void => {
  breakHistoryAutomaticGroup(editor);
  if (!hasEditorHistoryRuntime(editor)) return;

  const owner = getEditorRuntimeOwner(editor);

  if (isInTransaction(owner) || isBuildingTransactionSpec(owner)) {
    const prev = PENDING_COORDINATOR_CLEARS.get(owner);
    const merged: 'all' | 'redos' =
      prev === 'all' || mode === 'all' ? 'all' : 'redos';

    PENDING_COORDINATOR_CLEARS.set(owner, merged);
    if (prev === undefined) {
      const scheduled = afterActiveTransactionEnds(owner, () =>
        flushPendingCoordinatorClear(owner)
      );

      if (!scheduled) {
        queueMicrotask(() => flushPendingCoordinatorClear(owner));
      }
    }
    return;
  }

  const store = captureHistoryState(owner);

  if (!store) return;

  const hasWork =
    mode === 'all'
      ? store.undos !== null ||
        store.redos !== null ||
        store.redoFreeze !== null ||
        store.pendingReplay !== null
      : store.redos !== null ||
        store.redoFreeze !== null ||
        store.pendingReplay !== null;

  if (!hasWork) return;

  getEditorRuntime(owner).update(
    (tx) => {
      tx.tags.add('history-skip');
      tx.annotations.set(historyCoordinatorControl, mode);
    },
    { ignoreGuardRefusals: true }
  );
};

export const restoreEditorHistoryForCoordinator = (
  editor: Editor,
  json: HistoryJSON,
  savedDocument: SnapshotInput,
  savedRecords?: RecordStore
): boolean => {
  breakHistoryAutomaticGroup(editor);
  if (!hasEditorHistoryRuntime(editor)) return false;
  if (getViewLensSession(editor) || isProposeOnlyView(editor)) return false;

  const owner = getEditorRuntimeOwner(editor);

  if (isInTransaction(owner) || isBuildingTransactionSpec(owner)) {
    return false;
  }

  const savedBase = normalizeSnapshotDocumentValue(owner, savedDocument);
  const decoded = decodeHistoryValue(owner, json, {
    validateAgainst: savedBase,
  });
  const token = nextHistoryToken;
  const payload: CoordinatorRestorePayload = {
    applied: false,
    history: decoded,
    savedDocument: savedBase,
    savedRecords: savedRecords ?? getValueRecords(savedBase),
  };

  nextHistoryToken += 1;
  COORDINATOR_RESTORES.set(token, payload);

  try {
    getEditorRuntime(owner).update(
      (tx) => {
        tx.tags.add('history-skip');
        tx.tags.add('history-restore');
        tx.annotations.set(historyCoordinatorControl, token);
      },
      { ignoreGuardRefusals: true }
    );
  } finally {
    COORDINATOR_RESTORES.delete(token);
  }

  return payload.applied;
};

export const readLiveEditorHistoryHeadStepId = (
  editor: Editor,
  direction: 'redo' | 'undo'
): string | null =>
  withPublishedHistoryState(editor, () => {
    const entry = peekHistoryEntry(
      editor,
      direction === 'undo' ? 'undos' : 'redos'
    );

    return entry ? historyStepId(entry.identity) : null;
  });

export const observeCommitProvisionalFirstWrite = (
  commit: EditorCommit,
  onEnd: (end: 'confirmed' | 'withdrawn') => void
): string | null => {
  const pushed = COMMIT_ENTRIES.get(commit);

  if (pushed?.how !== 'push') return null;

  const write = stepFirstWriteOf(pushed.entry);

  if (write?.state !== 'running') return null;

  const prev = write.onEnd;

  write.onEnd = (end) => {
    prev?.(end);
    onEnd(end);
  };

  return historyStepId(pushed.entry);
};

export const readLiveEditorHistoryStepIds = (
  editor: Editor
): Readonly<{ redoIds: Set<string>; undoIds: Set<string> }> => {
  const collect = (branch: HistoryBranch<Value> | null): Set<string> => {
    const ids = new Set<string>();
    let cursor = branch;

    while (cursor) {
      ids.add(historyStepId(cursor.identity));
      cursor = cursor.next;
    }

    return ids;
  };
  const store = captureHistoryState(editor);

  return {
    redoIds: collect((store?.redos as HistoryBranch<Value> | null) ?? null),
    undoIds: collect((store?.undos as HistoryBranch<Value> | null) ?? null),
  };
};

export const replayEditorHistorySingleStep = (
  editor: Editor,
  direction: 'redo' | 'undo',
  replayOptions?: HistoryReplayOptions
): HistoryResult => {
  const api = (editor as unknown as { api: { history?: HistoryApi } }).api
    .history;

  if (!api) return EMPTY_HISTORY_RESULT;

  return withSingleStepHistoryReplay(editor, () =>
    direction === 'undo' ? api.undo(replayOptions) : api.redo(replayOptions)
  );
};
