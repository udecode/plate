import { EDITOR_INTERNALS } from './commit-pipeline';
import type { Editor } from './editor-types';
import { getOrInit } from './plugin-utils';

// Track each composing view independently so a sibling cannot end its session.
const active =
  /*#__PURE__*/
  new WeakMap<Editor, Set<Editor>>();
const listeners =
  /*#__PURE__*/
  new WeakMap<Editor, Set<() => void>>();

export function isEditorViewComposing(editor: Editor) {
  return active.has(editor);
}

export function onEditorViewCompositionEnd(
  editor: Editor,
  listener: () => void
) {
  const set = getOrInit(listeners, editor, () => new Set<() => void>());
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

/** Tracks IME composition on the view and notifies ancestors when their last composing child finishes. */
export function setEditorViewComposing(editor: Editor, composing: boolean) {
  let current: Editor | undefined = editor;
  while (current) {
    const set = active.get(current);
    if (composing) {
      if (set?.has(editor)) break;
      getOrInit(active, current, () => new Set<Editor>()).add(editor);
    } else {
      if (!set?.delete(editor)) break;
      if (!set.size) {
        active.delete(current);
        for (const listener of [...(listeners.get(current) ?? [])]) listener();
      }
    }
    current = EDITOR_INTERNALS.get(current)?.parentEditor;
  }
}
