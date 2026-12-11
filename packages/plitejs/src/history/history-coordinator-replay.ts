import {
  dispatchMountedEditorHistory,
  hasEditorHistoryRuntime,
  type MountedEditorHistoryOutcome,
  readCoordinatorHistoryReplayContext,
  readEditorHistoryReplayReceipt,
} from '../core/public-state';
import { isProposeOnlyView } from '../editor-runtime-view';
import type { AnyEditor, HistoryReplayOptions } from '../interfaces/editor';
import type {
  HistoryCoordinatorAction,
  HistoryCoordinatorActionResult,
  HistoryCoordinatorEnsureMountedInfo,
  HistoryCoordinatorEnsureMountedResult,
  HistoryCoordinatorEntry,
  HistoryCoordinatorResult,
} from './history-coordinator-types';
import {
  hasHistorySessionFlushOwners,
  withPreFlushedHistorySession,
} from './history-owners';
import {
  type HistoryStateApi,
  replayEditorHistorySingleStep,
} from './history-plugin';
import { historyStepId } from './history-step-id';

export type ReplayContext = Readonly<{
  focusPolicy: 'none' | 'preserve' | 'restore-root';
  origin: 'control' | 'view';
}>;

export type StepOutcome = Readonly<{
  cascade?: false;
  movedStepId?: string;
  status: HistoryCoordinatorResult['status'];
}>;

export type EnsureMountedOutcome =
  | Readonly<{ kind: 'failed' }>
  | Readonly<{ kind: 'result'; value: HistoryCoordinatorEnsureMountedResult }>;

const historyOf = (editor: AnyEditor) =>
  editor as unknown as {
    read: { history?: HistoryStateApi };
  };

export const isWritable = (editor: AnyEditor) =>
  hasEditorHistoryRuntime(editor) &&
  !editor.read.view.isReadOnly() &&
  !isProposeOnlyView(editor) &&
  !editor.read.view.isComposing();

export const hasRawHistoryStep = (
  editor: AnyEditor,
  direction: 'redo' | 'undo',
  filter?: HistoryReplayOptions
) => {
  const h = hasEditorHistoryRuntime(editor)
    ? historyOf(editor).read.history
    : undefined;
  return Boolean(
    h && (direction === 'undo' ? h.hasUndo(filter) : h.hasRedo(filter))
  );
};

export const editorCanRun = (
  editor: AnyEditor,
  direction: 'redo' | 'undo',
  filter?: HistoryReplayOptions
) => {
  const h = isWritable(editor) ? historyOf(editor).read.history : undefined;
  return Boolean(
    h &&
    h.pending() === null &&
    (direction === 'undo' ? h.hasUndo(filter) : h.hasRedo(filter))
  );
};

export const withPreFlush = <T>(
  editor: AnyEditor | undefined,
  direction: 'redo' | 'undo',
  fn: () => T
): T =>
  direction === 'undo' &&
  editor &&
  isWritable(editor) &&
  hasHistorySessionFlushOwners(editor)
    ? withPreFlushedHistorySession(editor, 'undo', fn)
    : fn();

const finishEditorOutcome = (
  outcome: MountedEditorHistoryOutcome,
  clearReplaying: () => void
): StepOutcome => {
  clearReplaying();
  if (outcome.status === 'applied') {
    const receipt = readEditorHistoryReplayReceipt(outcome);
    return {
      movedStepId: receipt ? historyStepId(receipt.group) : undefined,
      status: 'applied',
    };
  }
  if (outcome.status === 'unavailable') {
    const blocked =
      outcome.reason === 'composing' ||
      outcome.reason === 'hidden' ||
      outcome.reason === 'read-only';
    return { status: blocked ? 'blocked' : 'empty' };
  }
  return outcome.status === 'skipped' && outcome.cascade === false
    ? { cascade: false, status: 'skipped' }
    : { status: outcome.status };
};

export const startEditorHistoryReplay = ({
  clearReplaying,
  direction,
  editor,
  onStarted,
  replayCtx,
  replayOptions,
  setReplaying,
}: Readonly<{
  clearReplaying: () => void;
  direction: 'redo' | 'undo';
  editor: AnyEditor;
  onStarted?: (started: boolean) => void;
  replayCtx?: ReplayContext | null;
  replayOptions?: HistoryReplayOptions;
  setReplaying: () => void;
}>): Promise<StepOutcome> => {
  const ctx = replayCtx ??
    readCoordinatorHistoryReplayContext() ?? {
      focusPolicy: 'restore-root' as const,
      origin: 'control' as const,
    };
  setReplaying();
  const onErr = (): StepOutcome => {
    clearReplaying();
    return { status: 'failed' };
  };
  try {
    const mounted = dispatchMountedEditorHistory(editor, direction, {
      ...ctx,
      onStarted,
      replayOptions,
      singleStep: true,
    });
    if (mounted) {
      return mounted.then(
        (outcome) => finishEditorOutcome(outcome, clearReplaying),
        onErr
      );
    }
    if (!isWritable(editor)) {
      clearReplaying();
      onStarted?.(false);
      return Promise.resolve({ status: 'empty' });
    }
    const raw = replayEditorHistorySingleStep(editor, direction, replayOptions);
    onStarted?.(
      raw.status === 'applied' ||
        raw.status === 'pending' ||
        raw.status === 'busy'
    );
    return raw.status === 'pending'
      ? raw.settled.then(
          (outcome) => finishEditorOutcome(outcome, clearReplaying),
          onErr
        )
      : Promise.resolve(finishEditorOutcome(raw, clearReplaying));
  } catch {
    onStarted?.(false);
    return Promise.resolve(onErr());
  }
};

export const runCoordinatorAction = async (
  action: HistoryCoordinatorAction,
  direction: 'redo' | 'undo',
  notify: () => void
): Promise<StepOutcome> => {
  try {
    const raw = direction === 'undo' ? action.undo() : action.redo();
    const isAsync = Boolean(
      raw && typeof (raw as PromiseLike<unknown>).then === 'function'
    );
    if (isAsync) notify();
    const res = isAsync
      ? await (raw as PromiseLike<HistoryCoordinatorActionResult>)
      : (raw as HistoryCoordinatorActionResult);
    const status =
      res === 'blocked'
        ? 'blocked'
        : res === false || res === 'skipped'
          ? 'skipped'
          : 'applied';
    return { status };
  } catch {
    return { status: 'failed' };
  }
};

export const runCoordinatorEnsureMounted = async (
  ensureMounted:
    | ((
        key: string,
        info: HistoryCoordinatorEnsureMountedInfo
      ) =>
        | HistoryCoordinatorEnsureMountedResult
        | Promise<HistoryCoordinatorEnsureMountedResult>)
    | undefined,
  key: string,
  direction: 'redo' | 'undo',
  entry: HistoryCoordinatorEntry,
  notify: () => void
): Promise<EnsureMountedOutcome> => {
  try {
    const raw = ensureMounted?.(key, { direction, entry });
    const isAsync = Boolean(
      raw && typeof (raw as PromiseLike<unknown>).then === 'function'
    );
    if (isAsync) notify();
    const value = isAsync
      ? await (raw as PromiseLike<HistoryCoordinatorEnsureMountedResult>)
      : (raw as HistoryCoordinatorEnsureMountedResult);
    return { kind: 'result', value: value ?? false };
  } catch {
    return { kind: 'failed' };
  }
};
