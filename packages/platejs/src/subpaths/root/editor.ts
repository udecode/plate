import type { CreateEditorOptions, Editor, Plugin } from '../../core';
import { assertAuthoringPlugins } from '../../core/authoring-kit';
import { createEditor as createCoreConfiguredEditor } from '../../core/editor-create';
import { elementIdServices } from '../../core/element-ids';
import { HistoryPlugin } from '../../history/linear';

export {
  getEditorReadOnlyState,
  getEditorRuntimeOwner,
  getEditorViewingState,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from '../../core/editor-create';

/** Type alias preserved for v54 callers referencing `EditorWithPlugins<P>`. */
export type EditorWithPlugins<_P = readonly Plugin[]> = Editor;

/**
 * Creates a headless Plate editor with linear undo (`HistoryPlugin`) enabled by default.
 * Install `HtmlPlugin` for HTML conversion, and `CollabHistoryPlugin` (from `platejs/history`)
 * or `SyncPlugin` for collaborative OT rebasing and async effect replay.
 */
export function createEditor(options: CreateEditorOptions = {}): Editor {
  const ed = createCoreConfiguredEditor(options, {
    defaultHistoryPlugin: HistoryPlugin,
    elementIdServices,
  });
  try {
    assertAuthoringPlugins(ed.state.plugins);
  } catch (error) {
    ed.destroy();
    throw error;
  }
  return ed;
}
