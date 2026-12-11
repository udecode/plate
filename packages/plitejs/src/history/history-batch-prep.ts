import {
  DocumentChange,
  type Editor,
  type EditorCanTransaction,
  type EditorCommit,
  type EditorDocumentValue,
  type EditorEffect,
  type EditorUpdateTransaction,
  type Selection,
  SelectionApi,
  type TextSelection,
  type Value,
} from '..';
import {
  hasAnchorHistoryRecovery,
  stageAnchorHistoryRecovery,
} from '../core/anchor-state';
import {
  type CarriedRun,
  carriesRun,
  invertCarriedRun,
} from '../core/change/carried-run';
import {
  collapseDocumentElementPropertyWrites,
  filterDocumentChangeRegisterKeys,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  hasV4RecordSteps,
  isInternalDocumentChangeNoop,
  valueRootIndex,
  withoutRetainedRecordSets,
} from '../core/change/document-change';
import { copyRoot } from '../core/change/lazy-root';
import type { ChangeFacts } from '../core/change/record';
import {
  getEditorCommitAdmission,
  getEditorCommitRest,
  getEditorCommitUnsettle,
  historyReplayClaim,
} from '../core/commit';
import { setActiveHistoryReplayOrigin } from '../core/document-recorder';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { shouldSkipHistoryForOnlyProperties } from '../core/history-skip';
import {
  type NativeGroupingInput,
  nativeGroupingInput,
} from '../core/native-grouping-input';
import {
  getCompiledEditorSchema,
  getPluginRegistry,
  isStateFieldEffect,
} from '../core/plugin-registry';
import { MAIN_ROOT_KEY } from '../core/public-root';
import {
  applyDocumentChange,
  documentReplacement,
  emitAnyEditorEffect,
  getCurrentSelectionRoot,
  setTypedMarks,
} from '../core/public-state';
import {
  getEffectTypeRuntime,
  getStateFieldRuntime,
} from '../core/state-handles';
import { invertEffect } from '../core/transaction-values';
import { restoreHistoryCarets } from '../core/view-carets';
import { countCoreWork } from '../core/work';
import { getSelection } from '../interfaces/editor';
import type { Batch } from './history';
import { historyCaretViews } from './history-carets';
import {
  createHistoryBatchGroup,
  type HistoryBatchGroup,
  isSameHistoryPath,
} from './history-merge-policy';
import {
  historyReplaySchemaOf,
  invertedCarryProgram,
  mapHistorySelection,
} from './history-replay';
import {
  cloneSelection,
  restoreHistoricSelection,
  shouldPreserveHistoricDOMSelection,
  shouldRestoreHistoricSelection,
} from './history-selection';
import { filterRebasedImmutableRecords } from './history-selective';
import {
  historyFactsOf,
  historyProgramOf,
  peekHistoryEntry,
  peekHistoryReplayEntry,
  withHistoryFacts,
  withHistoryProgram,
} from './history-state';
import {
  historyCarriedOf,
  withHistoryCarried,
  withHistoryRest,
  withHistoryUnsettle,
} from './history-step-id';
import {
  COMMIT_ENTRIES,
  COMMIT_STEPS,
  failInvariant,
  type HistoryAction,
  historyAction,
  historyCoordinatorControl,
  historyFirstWrite,
  historyReplayDrop,
  historyReplayRequest,
  historyReplaySettlement,
  historyRestore,
  keptHistoryChange,
} from './history-tokens';

const isRecordOnlyChange = (change: DocumentChange) =>
  change.createRoots.size === 0 &&
  change.deleteRoots.size === 0 &&
  getInternalDocumentChangeRootKeys(change).length === 0;

export const hasDroppedImmutableRecord = (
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

export const runHistoricUpdate = <V extends Value>(
  editor: Editor<V>,
  root: string,
  tx: EditorCanTransaction<V> | EditorUpdateTransaction<V>,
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

export const toChangeValue = <V extends Value>(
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
  tx: EditorUpdateTransaction<V>,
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

export const applyHistoryAction = <V extends Value>(
  editor: Editor<V>,
  tx: EditorUpdateTransaction<V>,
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

export const canMergeNativeHistory = (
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

export const prepareHistoryBatch = <V extends Value>(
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
export const settledParts = (
  commit: EditorCommit,
  kept: (change: DocumentChange) => DocumentChange
) => {
  const unsettle = getEditorCommitUnsettle(commit);

  if (!unsettle) return null;

  const rest = getEditorCommitRest(commit);
  const keptUnsettle = kept(unsettle);

  return rest
    ? {
        change: keptUnsettle.compose(kept(rest)),
        rest: kept(rest),
        unsettle: keptUnsettle,
      }
    : { unsettle: keptUnsettle };
};

export const carriedBack = (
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

export const buildOppositeReplayBatch = ({
  after,
  base,
  batch,
  before,
  commit,
  direction,
  editor,
  effects,
  getInverse,
  inverseFacts,
  kept,
  rest,
  unsettle,
}: Readonly<{
  after: EditorDocumentValue;
  base: EditorDocumentValue;
  batch: Batch;
  before: EditorDocumentValue;
  commit: EditorCommit;
  direction: HistoryAction;
  editor: Editor;
  effects: readonly EditorEffect[];
  getInverse: () => DocumentChange;
  inverseFacts: (change: DocumentChange) => ChangeFacts | undefined;
  kept: (change: DocumentChange) => DocumentChange;
  rest?: DocumentChange;
  unsettle?: DocumentChange;
}>): Readonly<{
  oppositeBatch: Batch;
  oppositeChange: DocumentChange;
  unsettled: { after: EditorDocumentValue; change: DocumentChange } | undefined;
}> => {
  const redoParts = direction === 'redo' ? settledParts(commit, kept) : null;
  const taken = unsettle && kept(unsettle);
  const replayed = rest && kept(rest);
  const unsettled =
    direction === 'undo' && taken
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
  const carried = historyCarriedOf(batch);
  const inverted =
    program && !redoParts
      ? invertedCarryProgram(
          historyReplaySchemaOf(editor),
          program,
          base,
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

  return { oppositeBatch, oppositeChange, unsettled };
};

export const collectSupersededEffectKeys = (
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

export const shouldSaveCommit = (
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

export const commitChangesHistoryTopStep = (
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
