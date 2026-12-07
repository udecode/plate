import type { EditorStateView } from '../..';
import { useOptionalEditorViewState } from './use-editor-view-state';
import { useOptionalEditor } from './use-plite-runtime';

const readViewFocused = (view: EditorStateView['view']) => view.isFocused();

/**
 * Get the current `focused` state of the active editor.
 */
export const useEditorFocused = (): boolean => {
  const target = useOptionalEditor();

  return useOptionalEditorViewState(target, 'focused', readViewFocused, false);
};
