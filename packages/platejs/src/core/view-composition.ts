import { EDITOR_INTERNALS } from './commit-pipeline';
import type { Editor } from './editor-types';
import { getOrInit } from './plugin-utils';
import { unwrapViewProxyTarget } from './view-local-ports';

// Track each composing view independently so a sibling cannot end its session.
const active =
  /*#__PURE__*/
  new WeakMap<Editor, Set<Editor>>();
const listeners =
  /*#__PURE__*/
  new WeakMap<Editor, Set<() => void>>();

export function isEditorViewComposing(editor: Editor) {
  return active.has(unwrapViewProxyTarget(editor));
}

export function onEditorViewCompositionEnd(
  editor: Editor,
  listener: () => void
) {
  const set = getOrInit(
    listeners,
    unwrapViewProxyTarget(editor),
    () => new Set<() => void>()
  );
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

/** Tracks IME composition on the view and notifies ancestors when their last composing child finishes. */
export function setEditorViewComposing(editor: Editor, composing: boolean) {
  const target = unwrapViewProxyTarget(editor);
  let current: Editor | undefined = target;
  // Views can point through a proxy to an editor already visited.
  while (current) {
    const set = active.get(current);
    if (composing) {
      if (set?.has(target)) break;
      getOrInit(active, current, () => new Set<Editor>()).add(target);
    } else {
      if (!set?.delete(target)) break;
      if (!set.size) {
        active.delete(current);
        for (const listener of [...(listeners.get(current) ?? [])]) listener();
      }
    }
    const parent: Editor | undefined =
      EDITOR_INTERNALS.get(current)?.parentEditor;
    current = parent && unwrapViewProxyTarget(parent);
  }
}
