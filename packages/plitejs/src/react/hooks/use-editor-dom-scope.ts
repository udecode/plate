import { useCallback, useSyncExternalStore } from 'react';

import type { NamedRootKey, RootKey } from '../..';
import {
  getEditorRuntimeOwner,
  hasEditorRuntime,
} from '../../core/editor-runtime';
import { isMountedPresentationWrapper } from '../../core/view-mount';
import { getViewFollowTarget } from '../../core/view-scope';
import type { DOMApi } from '../../dom';
import {
  DOMEditor,
  type DOMEditor as DOMEditorType,
  EDITOR_TO_DOM_ROOT,
  getEditorDOMHostScrollElement,
  hasMountedDOMRoot,
  setEditorDOMScrollElement,
  subscribeEditorDOMScope,
} from '../../dom/internal';

type DOMScopeEditor = {
  api: {
    dom: Pick<DOMApi, 'editable' | 'root' | 'scroll'>;
  };
};

const isRuntimeDOMEditor = (
  editor: DOMScopeEditor
): editor is DOMScopeEditor & DOMEditorType => hasEditorRuntime(editor);

const getServerSnapshot = () => null;

const useEditorDOMScopeElement = (
  editor: DOMScopeEditor,
  readElement: () => HTMLElement | null
) =>
  useSyncExternalStore(
    useCallback(
      (listener) => subscribeEditorDOMScope(editor, listener),
      [editor]
    ),
    readElement,
    getServerSnapshot
  );

/** Return the mounted editable element for an editor root. */
export const useEditorEditableElement = <const TRoot extends RootKey = RootKey>(
  editor: DOMScopeEditor,
  root?: NamedRootKey<TRoot>
) =>
  useEditorDOMScopeElement(
    editor,
    useCallback(
      () =>
        isRuntimeDOMEditor(editor)
          ? DOMEditor.editable(editor, root)
          : editor.api.dom.editable(root),
      [editor, root]
    )
  );

const isUnmountedNonFollowingView = (editor: DOMScopeEditor) =>
  hasEditorRuntime(editor) &&
  editor !== getEditorRuntimeOwner(editor) &&
  !hasMountedDOMRoot(editor) &&
  !EDITOR_TO_DOM_ROOT.has(editor) &&
  !isMountedPresentationWrapper(editor) &&
  !getViewFollowTarget(editor);

/** Return the mounted editor root element. */
export const useEditorRootElement = (editor: DOMScopeEditor) =>
  useEditorDOMScopeElement(
    editor,
    useCallback(
      () =>
        isUnmountedNonFollowingView(editor)
          ? null
          : isRuntimeDOMEditor(editor)
            ? DOMEditor.root(editor)
            : editor.api.dom.root(),
      [editor]
    )
  );

/** Return the editor scroll container element. */
export const useEditorScrollElement = (editor: DOMScopeEditor) =>
  useEditorDOMScopeElement(
    editor,
    useCallback(
      () =>
        isRuntimeDOMEditor(editor)
          ? DOMEditor.scroll(editor)
          : editor.api.dom.scroll(),
      [editor]
    )
  );

export const useEditorHostScrollElement = (editor: DOMScopeEditor) =>
  useEditorDOMScopeElement(
    editor,
    useCallback(() => getEditorDOMHostScrollElement(editor), [editor])
  );

/**
 * Register the element that scrolls the editor, such as a page's scrolling
 * `main`. Every editor of the document returns it from
 * `editor.api.dom.scroll()`, and virtualized editables follow its scroll. A
 * `fallback` registration applies only while no other element is registered.
 */
export const useEditorScrollElementRef = (
  editor: DOMScopeEditor,
  { fallback = false }: { fallback?: boolean } = {}
) =>
  useCallback(
    (element: HTMLElement | null) => {
      setEditorDOMScrollElement(editor, element, { fallback });
    },
    [editor, fallback]
  );
