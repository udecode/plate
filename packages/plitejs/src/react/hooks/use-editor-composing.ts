import type { EditorStateView } from '../..';
import { useSurfaceBoolean } from '../context';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { useOptionalEditorViewState } from './use-editor-view-state';
import { useOptionalEditor } from './use-plite-runtime';

const readSurfaceComposing = (runtime: EditableDOMRuntime) =>
  runtime.surfaceComposing;
const readViewComposing = (view: EditorStateView['view']) => view.isComposing();

/**
 * Get the current `composing` state of the active editor.
 */
export const useEditorComposing = (): boolean => {
  const [insideEditingArea, surfaceComposing] =
    useSurfaceBoolean(readSurfaceComposing);
  const target = useOptionalEditor();
  const targetComposing = useOptionalEditorViewState(
    insideEditingArea ? null : target,
    'composing',
    readViewComposing,
    false
  );

  return insideEditingArea ? surfaceComposing : targetComposing;
};
