import { MAIN_ROOT_KEY } from '../core/public-root';
import {
  dispatchMountedEditorHistory,
  hasEditorHistoryRuntime,
  type MountedEditorHistoryOutcome,
  readCoordinatorHistoryReplayContext,
  readEditorHistoryReplayReceipt,
} from '../core/public-state';
import { isProposeOnlyView } from '../editor-runtime-view';
import type {
  AnyEditor,
  HistoryReplayOptions,
  RootKey,
} from '../interfaces/editor';
import { replayEditorHistorySingleStep } from './history-coordinator-bridge';
import type {
  HistoryCoordinatorAction,
  HistoryCoordinatorActionResult,
  HistoryCoordinatorEnsureMountedInfo,
  HistoryCoordinatorEnsureMountedResult,
  HistoryCoordinatorEntry,
  HistoryCoordinatorResult,
  HistoryCoordinatorStepEvent,
} from './history-coordinator-types';
import {
  hasHistorySessionFlushOwners,
  withPreFlushedHistorySession,
} from './history-owners';
import { historyStepId } from './history-step-id';
import type { HistoryStateApi } from './history-tokens';

export type ReplayContext = Readonly<{
  focusPolicy: 'none' | 'preserve' | 'restore-root';
  origin: 'control' | 'view';
}>;

export type StepOutcome = Readonly<{
  cascade?: false;
  hiddenRoot?: RootKey;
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
    if (outcome.reason === 'hidden') {
      return {
        hiddenRoot: outcome.root ?? MAIN_ROOT_KEY,
        status: 'blocked',
      };
    }
    const blocked =
      outcome.reason === 'composing' || outcome.reason === 'read-only';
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
  startOnHiddenRoot,
}: Readonly<{
  clearReplaying: () => void;
  direction: 'redo' | 'undo';
  editor: AnyEditor;
  onStarted?: (started: boolean) => void;
  replayCtx?: ReplayContext | null;
  replayOptions?: HistoryReplayOptions;
  setReplaying: () => void;
  startOnHiddenRoot?: boolean;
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
      ...(startOnHiddenRoot ? { startOnHiddenRoot: true } : {}),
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
  notify: () => void,
  root?: RootKey
): Promise<EnsureMountedOutcome> => {
  try {
    const raw = ensureMounted?.(key, {
      direction,
      entry,
      ...(root !== undefined ? { root } : {}),
    });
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

export const popCoordinatorEditorNode = <
  TNode extends { kind: string; key?: string; stepId?: string },
>(
  stack: TNode[],
  key: string,
  stepId?: string
): TNode | null => {
  for (const exact of stepId !== undefined ? [true, false] : [false]) {
    const idx = stack.findLastIndex(
      (n) =>
        n.kind === 'editor' && n.key === key && (!exact || n.stepId === stepId)
    );
    if (idx !== -1) return stack.splice(idx, 1)[0] ?? null;
  }
  return null;
};

export const recordCoordinatorAction = <
  TActionNode extends Readonly<{
    action: HistoryCoordinatorAction;
    entry: HistoryCoordinatorEntry;
    kind: 'action';
  }>,
  TStackNode extends { kind: string },
>(
  input: Readonly<{
    action: HistoryCoordinatorAction;
    inFlightNode: TStackNode | null;
    nextId: () => string;
    redosEmpty: boolean;
    trim: (stack: TStackNode[]) => void;
    undos: TStackNode[];
  }>
): Readonly<{ clearRedos: boolean; id: string }> => {
  const { action, inFlightNode, nextId, redosEmpty, trim, undos } = input;
  const now = Date.now();
  const prev = undos.at(-1);
  const prevAction =
    prev?.kind === 'action' ? (prev as unknown as TActionNode) : null;
  const canMerge =
    action.mergeKey !== undefined &&
    redosEmpty &&
    prev !== inFlightNode &&
    prevAction !== null &&
    prevAction.action.mergeKey === action.mergeKey &&
    prevAction.action.scopeKey === action.scopeKey &&
    now - prevAction.entry.timestamp <= (action.mergeWindowMs ?? 500);
  const id = canMerge ? prevAction.entry.id : (action.id ?? nextId());
  const label = action.label ?? (canMerge ? prevAction.entry.label : undefined);
  const entry = Object.freeze({
    id,
    ...(action.scopeKey !== undefined ? { key: action.scopeKey } : {}),
    kind: 'action' as const,
    ...(label ? { label } : {}),
    timestamp: now,
  });
  if (canMerge) {
    const nextAction = {
      ...action,
      ...(label ? { label } : {}),
      undo: prevAction.action.undo,
    };
    undos[undos.length - 1] = {
      action: nextAction,
      entry,
      kind: 'action',
    } as unknown as TStackNode;
    return { clearRedos: false, id };
  }
  undos.push({ action, entry, kind: 'action' } as unknown as TStackNode);
  trim(undos);
  return { clearRedos: true, id };
};

export const runTargetedActionUndo = async <
  TStackNode,
  TNode extends TStackNode & {
    action: HistoryCoordinatorAction;
    entry: HistoryCoordinatorEntry;
  },
>(
  input: Readonly<{
    isActiveRun: () => boolean;
    isDestroyed: () => boolean;
    isRemoved: () => boolean;
    isTop: boolean;
    node: TNode;
    notify: () => void;
    onFinally: () => void;
    pushRedo: (node: TNode) => void;
    sameClearAll: () => boolean;
    sameEpoch: () => boolean;
    settle: (
      status: HistoryCoordinatorStepEvent['status'],
      entry: HistoryCoordinatorEntry
    ) => HistoryCoordinatorResult;
    undos: TStackNode[];
  }>
): Promise<HistoryCoordinatorResult> => {
  try {
    const { status } = await runCoordinatorAction(
      input.node.action,
      'undo',
      input.notify
    );
    if (input.isDestroyed()) return Object.freeze({ status: 'empty' });
    if (!input.isActiveRun()) {
      return Object.freeze({ entry: input.node.entry, status: 'skipped' });
    }
    if (status === 'blocked' || status === 'failed') {
      return input.settle(status, input.node.entry);
    }
    const curIdx = input.undos.indexOf(input.node);
    if (curIdx !== -1) input.undos.splice(curIdx, 1);
    if (status === 'skipped') {
      return input.settle('skipped', input.node.entry);
    }
    if (
      !input.isRemoved() &&
      input.sameClearAll() &&
      input.isTop &&
      input.sameEpoch()
    ) {
      input.pushRedo(input.node);
    }
    return input.settle('applied', input.node.entry);
  } finally {
    input.onFinally();
  }
};
