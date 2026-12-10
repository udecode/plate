import type { ForeignSurfaceUndo } from '../dom';
import type { HistoryReplayOptions } from '../index';
import type { EditableDOMRuntime } from './editable/editable-dom-runtime';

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

  const replayOptions: HistoryReplayOptions | undefined =
    undo.origin || undo.matchTopEntry
      ? {
          ...(undo.matchTopEntry ? { matchEntry: undo.matchTopEntry } : {}),
          ...(undo.origin ? { origins: [undo.origin] } : {}),
        }
      : undefined;

  runtime.dispatchHistory(
    direction,
    undo.focusPolicy ?? 'preserve',
    (outcome) => {
      if (outcome.status === 'busy') {
        undo.onBlocked?.(direction, 'busy');
      } else if (
        outcome.status === 'blocked' &&
        (outcome.reason === 'outside-scope' || outcome.reason === 'read-only')
      ) {
        undo.onBlocked?.(direction, outcome.reason);
      } else if (
        outcome.status === 'unavailable' &&
        outcome.reason === 'read-only'
      ) {
        undo.onBlocked?.(direction, 'read-only');
      }
    },
    'check',
    'view',
    replayOptions
  );

  return true;
};
