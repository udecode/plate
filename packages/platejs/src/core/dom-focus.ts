import type { Editor } from './editor-types';
import { isFunction } from './plugin-utils';
import { DOMHostPort, type DOMHostPortApi } from './ports';
import { getSurfaceRuntime } from './surface-runtime';

export const domPortOf = (
  editor: Editor,
  rt = editor ? getSurfaceRuntime(editor) : undefined
): DOMHostPortApi | undefined =>
  !editor || rt?.isDestroyed() || !isFunction(editor.getPort)
    ? undefined
    : editor.getPort(DOMHostPort);

/** Focuses the mounted editable surface for `editor`. */
export const focusEditor = (
  editor: Editor,
  options?: Record<string, unknown>
): boolean => {
  const rt = getSurfaceRuntime(editor);
  if (rt?.isDestroyed()) return false;
  const ok = domPortOf(editor, rt)?.focus(options) ?? true;
  if (ok) rt?.setFocused(true);
  return ok;
};

/** Blurs the mounted editable surface for `editor`. */
export const blurEditor = (editor: Editor): void => {
  const rt = getSurfaceRuntime(editor);
  domPortOf(editor, rt)?.blur();
  rt?.setFocused(false);
};

/** Returns true when `editor`'s active view holds focus. */
export const isEditorFocused = (editor: Editor): boolean =>
  getSurfaceRuntime(editor)?.isFocused() ??
  Boolean(editor.getPort(DOMHostPort)?.isFocused());

/** Returns true when `editor`'s active view is in viewing mode. */
export const isEditorViewing = (editor: Editor): boolean =>
  getSurfaceRuntime(editor)?.isViewing() ?? false;
