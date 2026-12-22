import type { Descendant, DocumentValue, Editor, Extension } from '../../core';
import {
  createEditor as createCoreConfiguredEditor,
  type EditorWithPlugins,
} from '../../core/editor-create';
import { isObj } from '../../core/plugin-utils';
import { HistoryPlugin } from '../../history/linear';

export {
  type EditorWithPlugins,
  getEditorReadOnlyState,
  getEditorRuntimeOwner,
  getEditorViewingState,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from '../../core/editor-create';
export { normalizePluginSpecInput } from '../../core/plugin-definition';

type InitialDocument = DocumentValue | readonly Descendant[];

/**
 * Creates an editor with standard reads, commands, and linear undo (`HistoryPlugin`).
 * Install `HtmlPlugin` for HTML conversion, and `CollabHistoryPlugin` (from `platejs/history`)
 * or `SyncPlugin` for collaborative OT rebasing and async effect replay.
 */
export function createEditor<const P extends readonly unknown[]>(options: {
  readonly plugins: P;
  readonly [key: string]: unknown;
}): EditorWithPlugins<P>;
/** Creates a headless Plate editor instance configured with AX extensions. */
export function createEditor(options: {
  readonly extensions: readonly Extension[];
  readonly [key: string]: unknown;
}): Editor;
/** Creates a headless Plate editor instance configured with plugins and initial content. */
export function createEditor(
  kitOrOptions?: any,
  initialValue?: InitialDocument,
  opts?: Record<string, unknown>
): Editor;
export function createEditor(
  kitOrOptions: any = {},
  initialValue?: InitialDocument,
  opts?: Record<string, unknown>
): Editor {
  const isKit = isObj(kitOrOptions) && 'pluginsOrdered' in kitOrOptions;
  if (isKit) {
    return createCoreConfiguredEditor(kitOrOptions, initialValue, opts);
  }
  return createCoreConfiguredEditor(kitOrOptions, initialValue, {
    ...opts,
    defaultHistoryPlugin: HistoryPlugin,
  } as Record<string, unknown>);
}
