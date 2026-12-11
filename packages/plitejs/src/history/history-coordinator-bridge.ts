import type {
  Editor,
  EditorCommit,
  HistoryApi,
  HistoryReplayOptions,
  HistoryResult,
  SnapshotInput,
  Value,
} from '..';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../core/editor-runtime';
import { getViewLensSession } from '../core/lens-host';
import {
  afterActiveTransactionEnds,
  hasEditorHistoryRuntime,
  isBuildingTransactionSpec,
  isInTransaction,
  normalizeSnapshotDocumentValue,
  withSingleStepHistoryReplay,
} from '../core/public-state';
import { getValueRecords, type RecordStore } from '../core/record-store';
import { isProposeOnlyView } from '../editor-runtime-view';
import type { HistoryJSON } from './history';
import { decodeHistoryValue } from './history-codec';
import {
  captureHistoryState,
  type HistoryBranch,
  historyStepId,
  peekHistoryEntry,
  withPublishedHistoryState,
} from './history-state';
import { stepFirstWriteOf } from './history-step-id';
import { peekHistoryRuntime } from './history-store';
import {
  allocateHistoryToken,
  COMMIT_ENTRIES,
  COORDINATOR_RESTORES,
  type CoordinatorRestorePayload,
  EMPTY_HISTORY_RESULT,
  historyCoordinatorControl,
  PENDING_COORDINATOR_CLEARS,
} from './history-tokens';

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
  const token = allocateHistoryToken();
  const payload: CoordinatorRestorePayload = {
    applied: false,
    history: decoded,
    savedDocument: savedBase,
    savedRecords: savedRecords ?? getValueRecords(savedBase),
  };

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
