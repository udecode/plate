import type { Descendant, DocumentValue, Editor } from '../../core';
import {
  createEditor as createCoreConfiguredEditor,
  type EditorWithPlugins,
} from '../../core/editor-create';
import { isObj } from '../../core/plugin-utils';
import {
  CollabHistoryPlugin as HistoryPlugin,
  HistoryPlugin as _LinearHistoryPlugin,
} from '../../history';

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
export { HistoryPlugin };

type InitialDocument = DocumentValue | readonly Descendant[];

/**
 * Creates an editor with standard reads, commands and linear undo. Install
 * HtmlPlugin for HTML conversion and HistoryPlugin for rebasing or replaying effects.
 */
export function createEditor<const P extends readonly unknown[]>(options: {
  readonly plugins: P;
  readonly [key: string]: unknown;
}): EditorWithPlugins<P>;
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
    defaultHistoryPlugin: _LinearHistoryPlugin,
  } as Record<string, unknown>);
}
