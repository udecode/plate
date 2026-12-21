import { useCallback } from 'react';

import {
  subscribeRootFocus,
  subscribeMountedRoots,
  getMountedRootKeys,
  isAnyMountedRootEditableFocused,
  subscribeLastFocusedModelEditor,
  getLastFocusedModelEditor,
} from '../../react';
import { getMountedRootEditable } from '../../react/plate-view-lazy-shared';
import { useContextOrControllerEditor } from './controller';
import {
  useDomRuntimeValue,
  unwrapModelEditor,
  getEditorOwnerDocument,
  NOOP,
  subscribeDomRuntime,
  useStore,
  EDITOR_DOM_RUNTIME,
  isDomElementEditorFocused,
} from './dom-state';

const useDomRuntimeBool = (
  flag: 'composing' | 'focused',
  apiMethod: 'isComposing' | 'isFocused'
): boolean =>
  useDomRuntimeValue(useContextOrControllerEditor(), (ed, rt) =>
    ed
      ? rt?.editableElement
        ? rt[flag]
        : Boolean(ed.api?.dom?.[apiMethod]?.())
      : false
  );

/** Subscribes to whether the active editor or one of its roots currently has focus. */
export function useEditorFocused(): boolean {
  const editor = useContextOrControllerEditor();
  const modelEditor = editor ? unwrapModelEditor(editor) : null;
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor) return NOOP;
      const unsubs: Array<() => void> = [
        subscribeDomRuntime(editor, onStoreChange),
        subscribeRootFocus(editor, onStoreChange),
        subscribeMountedRoots(editor, onStoreChange),
      ];
      if (modelEditor && modelEditor !== editor) {
        unsubs.push(
          subscribeDomRuntime(modelEditor, onStoreChange),
          subscribeMountedRoots(modelEditor, onStoreChange)
        );
      }
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [editor, modelEditor]
  );
  return useStore(subscribe, () => {
    if (!editor) return false;
    const rt = EDITOR_DOM_RUNTIME.get(editor);
    const isLensOrSubView = Boolean(modelEditor && modelEditor !== editor);
    if (isLensOrSubView) {
      if (rt?.focused) return true;
      if (rt?.editableElement) {
        for (const rootKey of getMountedRootKeys(editor)) {
          const el = getMountedRootEditable(editor, rootKey);
          if (
            el &&
            el !== rt.editableElement &&
            rt.editableElement.contains(el) &&
            isDomElementEditorFocused(el)
          ) {
            return true;
          }
        }
        return false;
      }
      return Boolean(editor.api?.dom?.isFocused?.());
    }
    if (rt?.focused || isAnyMountedRootEditableFocused(editor)) {
      return true;
    }
    if (rt?.editableElement) {
      return false;
    }
    return Boolean(editor.api?.dom?.isFocused?.());
  });
}

/** Subscribes to whether the current editor was the most recently focused editor. */
export function useFocusedLast(): boolean {
  const editor = useContextOrControllerEditor();
  const modelEditor = editor ? unwrapModelEditor(editor) : null;
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const unsubs: Array<() => void> = [
        subscribeLastFocusedModelEditor(onStoreChange),
      ];
      if (editor) {
        unsubs.push(subscribeDomRuntime(editor, onStoreChange));
        if (modelEditor && modelEditor !== editor) {
          unsubs.push(subscribeDomRuntime(modelEditor, onStoreChange));
        }
      }
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [editor, modelEditor]
  );
  return useStore(subscribe, () =>
    Boolean(
      editor &&
      getLastFocusedModelEditor(getEditorOwnerDocument(editor)) === modelEditor
    )
  );
}

/** Subscribes to whether an IME composition session is active in the editor. */
export function useEditorComposing(): boolean {
  return useDomRuntimeBool('composing', 'isComposing');
}
