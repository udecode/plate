import type { Editor } from './editor';
import { getSurfaceRuntime } from './surface-runtime';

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

/** Binds a `HistoryCoordinator` to `editor` so history verbs and `useEditorHistory()` mirror coordinator state. */
export function bindHistoryCoordinator(
  editor: Editor,
  binding: HistoryCoordinatorBinding | null
): () => void {
  let state = HISTORY_COORDINATORS.get(editor);
  if (!state) {
    const controls = getSurfaceRuntime(editor);
    if (!controls) return noop;
    state = {
      invalidate: () => {
        if (!controls.isDestroyed()) {
          controls.getSession().getActiveHost()?.invalidateRead?.();
        }
      },
    };
    HISTORY_COORDINATORS.set(editor, state);
  }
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
