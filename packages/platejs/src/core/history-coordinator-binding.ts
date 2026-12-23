import type { Editor } from './editor';

const noop = () => {};

/** Binding registered by `HistoryCoordinator.attach()` so `useEditorHistory()` tracks coordinator actions. */
export interface HistoryCoordinatorBinding {
  readonly canRedo: () => boolean;
  readonly canUndo: () => boolean;
  readonly pending?: () => 'redo' | 'undo' | null;
  readonly redo: () => unknown;
  readonly subscribe: (listener: () => void) => () => void;
  readonly undo: () => unknown;
}

export interface HistoryCoordinatorState {
  binding?: HistoryCoordinatorBinding | null;
  detach?: () => void;
  readonly invalidate: () => void;
}

export const HISTORY_COORDINATORS =
  /*#__PURE__*/
  new WeakMap<Editor, HistoryCoordinatorState>();

/** Binds a `HistoryCoordinator` to `editor` so `editor.api.history` and `useEditorHistory()` mirror coordinator state. */
export function bindHistoryCoordinator(
  editor: Editor,
  binding: HistoryCoordinatorBinding | null
): () => void {
  const state = HISTORY_COORDINATORS.get(editor);
  if (!state) return noop;
  const setBinding = (next: HistoryCoordinatorBinding | null) => {
    state.detach?.();
    state.binding = next;
    state.detach = next?.subscribe(state.invalidate);
    state.invalidate();
  };
  setBinding(binding);
  return () => {
    if (state.binding === binding) setBinding(null);
  };
}
