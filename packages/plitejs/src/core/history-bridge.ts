import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorEffect,
  HistoryMissingParentPolicy,
  HistoryOutcome,
  HistoryReplayOptions,
  HistoryResult,
  HistoryRevertTarget,
  HistoryScopeFilter,
  RootKey,
} from '../interfaces/editor';
import {
  type DocumentChange,
  withoutRetainedRecordSets,
} from './change/document-change';
import { getEditorRuntimeOwner } from './editor-runtime';
import { shouldSkipHistoryForOnlyProperties } from './history-skip';
import {
  documentReplacement,
  type EditorHistoryHeadRoots,
  type EditorHistoryReplayReceipt,
  type EditorHistoryRuntime,
  type EditorHistorySnapshot,
  type EditorHistoryUndoStepSummary,
  getOwnerStore,
  peekOwnerStore,
} from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import { getEffectTypeRuntime } from './state-handles';

const EDITOR_HISTORY_REPLAY_RECEIPTS = new WeakMap<
  object,
  EditorHistoryReplayReceipt
>();

/** Register the private history identity bridge used by mounted editor views. */
export const registerEditorHistoryRuntime = (
  editor: Editor,
  runtime: EditorHistoryRuntime
) => {
  const store = getOwnerStore(editor);
  const previous = store.historyRuntime;

  store.historyRuntime = runtime;

  return () => {
    if (store.historyRuntime !== runtime) return;
    store.historyRuntime = previous;
  };
};

export const readEditorCommitHistoryEntry = (
  editor: Editor,
  commit: EditorCommit
) => peekOwnerStore(editor)?.historyRuntime?.entryOf(commit) ?? null;

/** @internal */
export const readEditorCommitChangesHistoryTopStep = (
  editor: Editor,
  before: EditorDocumentValue,
  commit: EditorCommit,
  effects: readonly EditorEffect[]
): boolean => {
  const runtime = peekOwnerStore(editor)?.historyRuntime;

  if (runtime) return runtime.changesTopStep(before, commit, effects);

  return (
    commit.tags.includes('historic') ||
    commit.annotations[documentReplacement.key] === true ||
    (!commit.tags.includes('history-skip') &&
      !shouldSkipHistoryForOnlyProperties(editor, before, commit, effects) &&
      (!withoutRetainedRecordSets(
        commit.changes,
        getCompiledEditorSchema(editor).recordSets
      ).empty ||
        effects.some(
          ({ type: effect }) => getEffectTypeRuntime(effect).history !== 'skip'
        )))
  );
};

export const readEditorHistoryHeadRoots = (
  editor: Editor,
  direction: 'redo' | 'undo',
  filter?: HistoryScopeFilter,
  onMissingParent?: HistoryMissingParentPolicy
): EditorHistoryHeadRoots =>
  peekOwnerStore(editor)?.historyRuntime?.headRoots(
    direction,
    filter,
    onMissingParent
  ) ?? null;

export const readEditorHistoryRevertRoots = (
  editor: Editor,
  target: HistoryRevertTarget,
  onMissingParent?: HistoryMissingParentPolicy
): EditorHistoryHeadRoots =>
  peekOwnerStore(editor)?.historyRuntime?.revertRoots(
    target,
    onMissingParent
  ) ?? null;

export const findEditorUndoStepIds = (
  editor: Editor,
  predicate: (entry: EditorHistoryUndoStepSummary) => boolean
): readonly string[] =>
  peekOwnerStore(editor)?.historyRuntime?.findUndoStepIds(predicate) ?? [];

export const undoEditorHistoryStepById = (
  editor: Editor,
  stepId: string,
  onMissingParent?: HistoryMissingParentPolicy
): HistoryResult => {
  const runtime = peekOwnerStore(editor)?.historyRuntime;

  if (!runtime) {
    return Object.freeze({
      reason: 'history-not-installed',
      status: 'blocked',
    });
  }

  return runtime.undoStepById(editor, stepId, onMissingParent);
};

export const captureEditorHistorySnapshot = (
  editor: Editor
): EditorHistorySnapshot | null =>
  peekOwnerStore(editor)?.historyRuntime?.captureSnapshot() ?? null;

export const restoreEditorHistorySnapshot = (
  editor: Editor,
  snapshot: EditorHistorySnapshot
): void => {
  peekOwnerStore(editor)?.historyRuntime?.restoreSnapshot(editor, snapshot);
};

export const undoEditorHistory = (editor: Editor): HistoryResult => {
  const runtime = peekOwnerStore(editor)?.historyRuntime;

  if (!runtime) {
    return Object.freeze({
      reason: 'history-not-installed',
      status: 'blocked',
    });
  }

  return runtime.undo(editor);
};

export const hasEditorHistoryRuntime = (editor: Editor): boolean =>
  peekOwnerStore(editor)?.historyRuntime !== undefined;

export const hasEditorPendingHistoryReplay = (editor: Editor): boolean =>
  peekOwnerStore(editor)?.historyRuntime?.hasPendingReplay() ?? false;

export const hasEditorHistorySessionFlushOwners = (editor: Editor): boolean =>
  peekOwnerStore(editor)?.historyRuntime?.hasSessionFlushOwners(editor) ??
  false;

export const withPreFlushedEditorHistorySession = <T>(
  editor: Editor,
  direction: 'redo' | 'undo',
  fn: () => T
): T => {
  const runtime = peekOwnerStore(editor)?.historyRuntime;

  return runtime ? runtime.withPreFlushedSession(editor, direction, fn) : fn();
};

export const readEditorCommitHistoryStep = (
  editor: Editor,
  commit: EditorCommit
) => peekOwnerStore(editor)?.historyRuntime?.stepOf(commit) ?? null;

export const mintEditorCommitHistoryStep = (
  editor: Editor,
  commit: EditorCommit
) => peekOwnerStore(editor)?.historyRuntime?.mintStepOf(commit) ?? null;

export const isEditorHistoryRestore = (editor: Editor, commit: EditorCommit) =>
  peekOwnerStore(editor)?.historyRuntime?.restores(commit) ?? false;

export const replaceEditorUndoStep = (
  editor: Editor,
  step: string,
  change: DocumentChange,
  matches: (base: EditorDocumentValue) => boolean
) =>
  peekOwnerStore(editor)?.historyRuntime?.replaceUndoStep(
    step,
    change,
    matches
  ) ?? false;

export const forgetEditorHistoryStep = (editor: Editor, step: string) =>
  peekOwnerStore(editor)?.historyRuntime?.forgetStep(step) ?? false;

/** Attach private mounted-view metadata to an applied replay result. */
export const recordEditorHistoryReplayReceipt = (
  result: object,
  receipt: EditorHistoryReplayReceipt
) => {
  EDITOR_HISTORY_REPLAY_RECEIPTS.set(result, receipt);
};

/** Read private mounted-view metadata from an applied replay result. */
export const readEditorHistoryReplayReceipt = (result: object) =>
  EDITOR_HISTORY_REPLAY_RECEIPTS.get(result);

type CoordinatorHistoryFocusPolicy = 'none' | 'preserve' | 'restore-root';

type CoordinatorHistoryReplayOrigin = 'control' | 'view';

type CoordinatorHistoryReplayContext = Readonly<{
  focusPolicy: CoordinatorHistoryFocusPolicy;
  origin: CoordinatorHistoryReplayOrigin;
}>;

export type MountedEditorHistoryOutcome =
  | HistoryOutcome
  | Readonly<{
      cascade?: false;
      reason?: string;
      root?: RootKey;
      status: 'skipped' | 'unavailable';
    }>;

type MountedEditorHistoryBridge = Readonly<{
  dispatch: (
    editor: Editor,
    direction: 'redo' | 'undo',
    options: Readonly<{
      focusPolicy: CoordinatorHistoryFocusPolicy;
      onStarted?: (started: boolean) => void;
      origin: CoordinatorHistoryReplayOrigin;
      replayOptions?: HistoryReplayOptions;
      singleStep?: boolean;
      startOnHiddenRoot?: boolean;
    }>
  ) => Promise<MountedEditorHistoryOutcome> | null;
  settleInput: (editor: Editor) => boolean;
}>;

type HistoryTargetShortcutBridge = Readonly<{
  runShortcut: (
    direction: 'redo' | 'undo',
    options: Readonly<{
      editorId?: string;
      filter?: HistoryScopeFilter;
      focusPolicy: CoordinatorHistoryFocusPolicy;
      repeat?: boolean;
    }>
  ) => boolean;
}>;

const SINGLE_STEP_HISTORY_REPLAYS = new WeakMap<object, number>();

const HISTORY_TARGET_SHORTCUT_BRIDGES = new WeakMap<
  object,
  HistoryTargetShortcutBridge
>();

const COORDINATOR_REPLAY_CONTEXTS: CoordinatorHistoryReplayContext[] = [];

let mountedEditorHistoryBridge: MountedEditorHistoryBridge | null = null;

export const withSingleStepHistoryReplay = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const prev = SINGLE_STEP_HISTORY_REPLAYS.get(owner) ?? 0;

  SINGLE_STEP_HISTORY_REPLAYS.set(owner, prev + 1);
  try {
    return fn();
  } finally {
    if (prev === 0) SINGLE_STEP_HISTORY_REPLAYS.delete(owner);
    else SINGLE_STEP_HISTORY_REPLAYS.set(owner, prev);
  }
};

export const isSingleStepHistoryReplay = (editor: Editor): boolean =>
  (SINGLE_STEP_HISTORY_REPLAYS.get(getEditorRuntimeOwner(editor)) ?? 0) > 0;

export const registerMountedEditorHistoryBridge = (
  bridge: MountedEditorHistoryBridge
): void => {
  mountedEditorHistoryBridge = bridge;
};

export const dispatchMountedEditorHistory = (
  editor: Editor,
  direction: 'redo' | 'undo',
  options: Parameters<MountedEditorHistoryBridge['dispatch']>[2]
): Promise<MountedEditorHistoryOutcome> | null =>
  mountedEditorHistoryBridge?.dispatch(editor, direction, options) ?? null;

export const settleMountedEditorHistoryInput = (editor: Editor): boolean =>
  mountedEditorHistoryBridge?.settleInput(editor) ?? false;

export const registerHistoryTargetShortcutBridge = (
  target: object,
  bridge: HistoryTargetShortcutBridge
): void => {
  HISTORY_TARGET_SHORTCUT_BRIDGES.set(target, bridge);
};

export const getHistoryTargetShortcutBridge = (
  target: object
): HistoryTargetShortcutBridge | null =>
  HISTORY_TARGET_SHORTCUT_BRIDGES.get(target) ?? null;

export const withCoordinatorHistoryReplayContext = <T>(
  context: CoordinatorHistoryReplayContext,
  fn: () => T
): T => {
  COORDINATOR_REPLAY_CONTEXTS.push(context);
  try {
    return fn();
  } finally {
    COORDINATOR_REPLAY_CONTEXTS.pop();
  }
};

export const readCoordinatorHistoryReplayContext =
  (): CoordinatorHistoryReplayContext | null =>
    COORDINATOR_REPLAY_CONTEXTS.at(-1) ?? null;
