import type { EditorCommit } from '../../..';
import {
  captureEditorHistorySnapshot,
  findEditorUndoStepIds,
  hasEditorHistoryRuntime,
  isEditorHistoryRestore,
  mintEditorCommitHistoryStep,
  readEditorCommitHistoryEntry,
  readEditorCommitHistoryStep,
  restoreEditorHistorySnapshot,
  undoEditorHistory,
  undoEditorHistoryStepById,
} from '../../../core/history-bridge';
import { isEditorLensView } from '../../../core/lens-host';
import type { EditorHistorySnapshot } from '../../../core/owner-store';
import { withUpdateTagContext } from '../../../core/transaction-draft';
import { isProposeOnlyView } from '../../../core/view-scope';
import type { ReactRuntimeEditor } from '../../plugin/react-editor';

export type AndroidCtrlZChordGuard = Readonly<{
  handleBlur: () => void;
  handleCommit: (commit: EditorCommit) => void;
  handleKeyDownCapture: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  handleKeyUpCapture: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  reset: () => void;
  runIsolatedMutation: (run: () => void) => void;
  shouldIsolateBeforeInput: (
    event: InputEvent,
    data: DataTransfer | string | undefined
  ) => boolean;
}>;

/**
 * Isolates Android Chrome + Gboard hardware-keyboard Ctrl+Z IME mutations
 * (`Unidentified(229)` + `beforeinput` before `keyup('z')`) so `keyup('z')`
 * reverts those exact isolated steps, restores the pre-chord history, and
 * replays one model undo.
 */
export const createAndroidCtrlZChordGuard = ({
  dispatchUndo,
  editor,
}: {
  dispatchUndo?: () => void;
  editor: ReactRuntimeEditor;
}): AndroidCtrlZChordGuard => {
  let ctrlHeld = false;
  let hadNativeCtrlKey = false;
  let historyBefore: EditorHistorySnapshot | null = null;
  let imeEdits = 0;
  let isolatedStepIds: string[] = [];
  let isolating = false;
  let sawImeKey = false;

  const canGuardHistory = () =>
    hasEditorHistoryRuntime(editor) &&
    !isEditorLensView(editor) &&
    !editor.read.view.isReadOnly() &&
    !isProposeOnlyView(editor);

  const clearPendingChordMutations = () => {
    historyBefore = null;
    imeEdits = 0;
    isolatedStepIds = [];
  };

  const resetState = (keepCtrlHeld = false) => {
    if (!keepCtrlHeld) {
      ctrlHeld = false;
    }
    hadNativeCtrlKey = false;
    clearPendingChordMutations();
    sawImeKey = false;
  };

  const shouldIsolateBeforeInput = (
    event: InputEvent,
    data: DataTransfer | string | undefined
  ) => {
    const type = event.inputType;

    return (
      ctrlHeld &&
      sawImeKey &&
      !hadNativeCtrlKey &&
      event.cancelable &&
      canGuardHistory() &&
      (type === 'deleteContentBackward' ||
        type === 'deleteWordBackward' ||
        ((type === 'insertText' || type === 'insertReplacementText') &&
          typeof data === 'string' &&
          data.length > 0))
    );
  };

  const runIsolatedMutation = (run: () => void) => {
    historyBefore ??= canGuardHistory()
      ? captureEditorHistorySnapshot(editor)
      : null;

    const stopCapture = editor.subscribeCommit((commit) => {
      const step = mintEditorCommitHistoryStep(editor, commit);

      if (step) {
        isolatedStepIds.push(step.id);
      }
    });

    isolating = true;
    try {
      withUpdateTagContext(editor, ['history-isolate'], run);
    } finally {
      isolating = false;
      stopCapture();
    }
    imeEdits += 1;
  };

  const handleCommit = (commit: EditorCommit) => {
    if (isolating) return;
    if (
      historyBefore === null &&
      imeEdits === 0 &&
      isolatedStepIds.length === 0
    ) {
      return;
    }

    const mutatesDocumentOrHistory =
      !commit.changes.empty ||
      isEditorHistoryRestore(editor, commit) ||
      readEditorCommitHistoryEntry(editor, commit) !== null ||
      readEditorCommitHistoryStep(editor, commit) !== null;

    if (mutatesDocumentOrHistory) {
      clearPendingChordMutations();
    }
  };

  const handleBlur = () => {
    resetState(false);
  };

  const handleKeyDownCapture = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const key = typeof event.key === 'string' ? event.key : '';

    if (key === 'Control') {
      if (event.shiftKey || event.altKey || event.metaKey) {
        resetState(false);
        return;
      }
      if (!ctrlHeld) {
        ctrlHeld = true;
        resetState(true);
      }
      return;
    }
    if (!ctrlHeld) {
      resetState(false);
      return;
    }
    if (event.shiftKey || event.altKey || event.metaKey) {
      hadNativeCtrlKey = true;
      clearPendingChordMutations();
      return;
    }
    if (key === 'Unidentified') {
      sawImeKey = true;
    } else {
      hadNativeCtrlKey = true;
      clearPendingChordMutations();
    }
  };

  const handleKeyUpCapture = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const key = typeof event.key === 'string' ? event.key : '';

    if (key === 'Control') {
      ctrlHeld = false;
      if (imeEdits === 0) {
        resetState(false);
      }
      return;
    }
    if (key === 'Unidentified') {
      return;
    }

    const isZKey = key.toLowerCase() === 'z' || event.code === 'KeyZ';

    if (
      isZKey &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !hadNativeCtrlKey &&
      imeEdits > 0 &&
      historyBefore !== null &&
      canGuardHistory()
    ) {
      const snapshot = historyBefore;
      const stepIdSet = new Set(isolatedStepIds);
      const allIsolatedStepsPresent =
        stepIdSet.size === 0 ||
        findEditorUndoStepIds(editor, (entry) => stepIdSet.has(entry.id))
          .length === stepIdSet.size;

      if (allIsolatedStepsPresent) {
        const stepsToRevert = [...isolatedStepIds].reverse();

        isolating = true;
        try {
          let revertedAll = true;

          for (const stepId of stepsToRevert) {
            if (
              undoEditorHistoryStepById(editor, stepId).status !== 'applied'
            ) {
              revertedAll = false;
              break;
            }
          }

          if (revertedAll) {
            if (stepsToRevert.length > 0) {
              restoreEditorHistorySnapshot(editor, snapshot);
            }

            if (snapshot.undoCount > 0) {
              if (dispatchUndo) {
                dispatchUndo();
              } else {
                undoEditorHistory(editor);
              }
            }
          }
        } finally {
          isolating = false;
        }
      }
    }

    resetState(ctrlHeld);
  };

  return {
    handleBlur,
    handleCommit,
    handleKeyDownCapture,
    handleKeyUpCapture,
    reset: () => resetState(false),
    runIsolatedMutation,
    shouldIsolateBeforeInput,
  };
};
