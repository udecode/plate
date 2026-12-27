import type { CreateEditorOptions, Editor } from '../../core';
import { createEditorInternal } from '../../core/editor-create';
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

const ROOT_DEFAULT_PLUGINS = [HistoryPlugin] as const;

/**
 * Creates a headless Plate editor with linear undo (`HistoryPlugin`) enabled by default.
 * Install `HtmlPlugin` for HTML conversion, and `CollabHistoryPlugin` (from `platejs/history`)
 * or `SyncPlugin` for collaborative OT rebasing and async effect replay.
 */
export function createEditor(options?: CreateEditorOptions): Editor {
  return createEditorInternal(options, {
    assertAuthoring: true,
    defaultPlugins: ROOT_DEFAULT_PLUGINS,
    elementIdServices,
  });
}
