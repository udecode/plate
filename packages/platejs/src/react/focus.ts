import { useCallback } from 'react';

import { isEditorComposing, isEditorFocused } from '../core';
import { isEditableFocusedElement } from '../dom/editing-host';
import { useContextOrControllerEditor } from './controller';
import {
  EDITOR_DOM_RUNTIME,
  getEditorOwnerDocument,
  NOOP,
  subscribeDomRuntime,
  unwrapModelEditor,
  useDomRuntimeValue,
  useStore,
} from './dom-state';
import { getMountedRootEditable } from './plate-view-lazy-shared';
import {
  getLastFocusedModelEditor,
  getMountedRootKeys,
  isAnyMountedRootEditableFocused,
  subscribeLastFocusedModelEditor,
  subscribeMountedRoots,
  subscribeRootFocus,
} from './plate-view-shared';

const mergeUnsubs = (unsubs: ReadonlyArray<() => void>) => () => {
  for (const fn of unsubs) fn();
};

/** Subscribes to whether the active editor or one of its roots currently has focus. */
export function useEditorFocused(): boolean {
  const editor = useContextOrControllerEditor();
  const model = editor ? unwrapModelEditor(editor) : null;
  const subscribe = useCallback(
    (fn: () => void) =>
      editor
        ? mergeUnsubs([
            subscribeDomRuntime(editor, fn),
            subscribeRootFocus(editor, fn),
            subscribeMountedRoots(editor, fn),
            ...(model && model !== editor
              ? [
                  subscribeDomRuntime(model, fn),
                  subscribeMountedRoots(model, fn),
                ]
              : []),
          ])
        : NOOP,
    [editor, model]
  );
  return useStore(subscribe, () => {
    if (!editor) return false;
    const rt = EDITOR_DOM_RUNTIME.get(editor);
    if (model && model !== editor) {
      if (rt?.focused) return true;
      if (!rt?.editableElement) return Boolean(isEditorFocused(editor));
      for (const rootKey of getMountedRootKeys(editor)) {
        const el = getMountedRootEditable(editor, rootKey);
        if (
          el &&
          el !== rt.editableElement &&
          rt.editableElement.contains(el) &&
          isEditableFocusedElement(el)
        ) {
          return true;
        }
      }
      return false;
    }
    if (rt?.focused || isAnyMountedRootEditableFocused(editor)) return true;
    return rt?.editableElement ? false : Boolean(isEditorFocused(editor));
  });
}

/** Subscribes to whether the current editor was the most recently focused editor. */
export function useFocusedLast(): boolean {
  const editor = useContextOrControllerEditor();
  const model = editor ? unwrapModelEditor(editor) : null;
  const subscribe = useCallback(
    (fn: () => void) =>
      mergeUnsubs([
        subscribeLastFocusedModelEditor(fn),
        ...(editor ? [subscribeDomRuntime(editor, fn)] : []),
        ...(model && model !== editor ? [subscribeDomRuntime(model, fn)] : []),
      ]),
    [editor, model]
  );
  return useStore(subscribe, () =>
    Boolean(
      editor &&
      getLastFocusedModelEditor(getEditorOwnerDocument(editor)) === model
    )
  );
}

/** Subscribes to whether an IME composition session is active in the editor. */
export const useEditorComposing = (): boolean =>
  useDomRuntimeValue(useContextOrControllerEditor(), (ed, rt) =>
    ed
      ? rt?.editableElement
        ? rt.composing
        : Boolean(isEditorComposing(ed))
      : false
  );
