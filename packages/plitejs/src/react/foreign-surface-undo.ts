import { isEditorLensView } from '../core/lens-host';
import { flushEditorHistorySessionOwners } from '../core/public-state';
import {
  type ForeignSurfaceHistoryEntry,
  type ForeignSurfaceUndo,
  Hotkeys,
} from '../dom';
import type { EditableDOMRuntime } from './editable/editable-dom-runtime';
import { getEditorRuntimeOwner } from './editable/runtime-editor-api';

type ForeignSurfaceHistoryRead = (() => {
  readonly redos: readonly ForeignSurfaceHistoryEntry[];
  readonly undos: readonly ForeignSurfaceHistoryEntry[];
}) & {
  hasRedo: () => boolean;
  hasUndo: () => boolean;
  pending: () => 'redo' | 'undo' | null;
};

export const dispatchForeignUndo = (
  runtime: EditableDOMRuntime | null,
  undo: ForeignSurfaceUndo,
  direction: 'redo' | 'undo'
): boolean => {
  if (undo.mode === 'local') {
    return direction === 'redo' ? undo.redo() : undo.undo();
  }
  if (!runtime) return false;
  if (runtime.readOnly) {
    undo.onBlocked?.(direction, 'read-only');
    return true;
  }

  const focusPolicy = undo.focusPolicy ?? 'preserve';

  // Evaluate `matchTopEntry` inside `dispatchHistory`'s `beforeReplay` hook
  // strictly AFTER `settleInput()` flushes pending host edits and BEFORE replay.
  const beforeReplay = undo.matchTopEntry
    ? (dir: 'redo' | 'undo') => {
        const { editor } = runtime;
        const readHistory = (
          editor.read as { history?: ForeignSurfaceHistoryRead }
        ).history;
        const block = (reason: 'busy' | 'outside-scope' | 'read-only') => {
          undo.onBlocked?.(dir, reason);
          return false;
        };

        if (!readHistory) return false;
        if (readHistory.pending() !== null) return block('busy');

        flushEditorHistorySessionOwners(editor, dir);

        if (editor.read.view.isReadOnly()) return block('read-only');
        if (readHistory.pending() !== null) return block('busy');

        const isLens = isEditorLensView(editor);
        const ready =
          dir === 'redo' ? readHistory.hasRedo() : readHistory.hasUndo();

        if (!ready) {
          return dir === 'redo' && !isLens && readHistory().redos.length > 0
            ? block('busy')
            : false;
        }

        const source = isLens
          ? (
              getEditorRuntimeOwner(editor).read as {
                history?: ForeignSurfaceHistoryRead;
              }
            ).history?.()
          : readHistory();
        const entry = (dir === 'redo' ? source?.redos : source?.undos)?.at(-1);

        if (!entry) return false;

        return undo.matchTopEntry?.(entry, dir) ? true : block('outside-scope');
      }
    : undefined;

  runtime.dispatchHistory(
    direction,
    focusPolicy,
    (outcome) => {
      if (outcome.status === 'busy') {
        undo.onBlocked?.(direction, 'busy');
      } else if (
        outcome.status === 'unavailable' &&
        outcome.reason === 'read-only'
      ) {
        undo.onBlocked?.(direction, 'read-only');
      }
    },
    'check',
    'view',
    undo.origin ? { origins: [undo.origin] } : undefined,
    beforeReplay
  );

  return true;
};

export const readUndoDirectionFromKey = (
  event: KeyboardEvent
): 'redo' | 'undo' | null => {
  if (event.altKey) return null;
  if (Hotkeys.isRedo(event)) return 'redo';
  if (Hotkeys.isUndo(event)) return 'undo';

  return null;
};
