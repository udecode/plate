import type { CreateEditorOptions, Editor, Plugin } from '../../core';
import { createEditor as createCoreConfiguredEditor } from '../../core/editor-create';
import { elementIdServices } from '../../core/element-ids';
import { isFunction, isObj } from '../../core/plugin-utils';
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

function withDefaultHistory(options: CreateEditorOptions): CreateEditorOptions {
  const defHist = options.defaultHistoryPlugin ?? HistoryPlugin;
  if (options.history === false || !defHist) return options;
  const plugins: Plugin[] = [...(options.plugins ?? [])];
  const seen = new Set<unknown>();
  const hasH = (x: unknown): boolean =>
    Array.isArray(x)
      ? x.some(hasH)
      : isObj(x) &&
        !seen.has(x) &&
        (seen.add(x),
        x.key === 'history' ||
          hasH(x.definition) ||
          (isObj(x.spec) && hasH(x.spec.requires)));
  if (hasH(plugins)) return options;
  const cfg = (defHist as unknown as { configure?: (o: unknown) => Plugin })
    .configure;
  plugins.push(
    isObj(options.history) && isFunction(cfg) ? cfg(options.history) : defHist
  );
  return Object.create(options, {
    plugins: { configurable: true, enumerable: true, value: plugins },
  }) as CreateEditorOptions;
}

/**
 * Creates a headless Plate editor with linear undo (`HistoryPlugin`) enabled by default.
 * Install `HtmlPlugin` for HTML conversion, and `CollabHistoryPlugin` (from `platejs/history`)
 * or `SyncPlugin` for collaborative OT rebasing and async effect replay.
 */
export function createEditor(options: CreateEditorOptions = {}): Editor {
  return createCoreConfiguredEditor(withDefaultHistory(options), {
    assertAuthoring: true,
    elementIdServices,
  });
}
