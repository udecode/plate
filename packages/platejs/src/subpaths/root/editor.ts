import {
  createEditor as createCoreEditor,
  type Editor,
  type EditorOptions,
} from '../../core';
import { HistoryPlugin } from '../../history';

const ROOT_DEFAULT_PLUGINS = [HistoryPlugin] as const;

/**
 * Creates a headless Plate editor with always-rebasing undo (`HistoryPlugin`) enabled by default.
 * Bare editors keep the built-in paragraph fast path with no extra schema compilation.
 */
export function createEditor(options?: EditorOptions): Editor {
  return createCoreEditor({
    ...options,
    plugins: [...ROOT_DEFAULT_PLUGINS, ...(options?.plugins ?? [])],
  });
}
