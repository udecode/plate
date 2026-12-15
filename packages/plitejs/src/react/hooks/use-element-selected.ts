import {
  use,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import type { NodeKey, Path } from '../..';
import {
  EMPTY_SELECTOR_DEPENDENCIES,
  normalizeSelectorDependencies,
  selectorDependenciesSubscriptionKey,
} from '../../core/selector-dependencies';
import { createEditorSelectorStore } from '../../core/selector-store';
import type { AnyEditor } from '../../interfaces/editor';
import {
  ElementContext,
  ElementNodeKeyContext,
  PliteContentRootContext,
} from '../context';
import {
  getPathByNodeKey as editorGetPathByNodeKey,
  hasPath as editorHasPath,
} from '../editable/runtime-editor-api';
import {
  matchesElementSelectedMode,
  matchPathSelectionMode,
  resolveProjectedViewSelection,
  resolveRuntimeViewSelection,
} from '../editable/runtime-root-selection-attributes';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import {
  readPliteViewSelection,
  subscribePliteViewSelection,
} from '../view-selection';
import { useEditorContext } from './use-editor-context';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';

const MISSING_SELECTED_CONTEXT_ERROR =
  'The `useElementSelected` hook must be used inside <EditorRoot>.';

const EXPLICIT_PATH_SELECTED_DEPS = normalizeSelectorDependencies([
  'selection',
  'structure',
  'root-order',
]);

const ALL_SELECTED_DEPS = normalizeSelectorDependencies(undefined);

const sameSelected = (left: boolean, right: boolean) => left === right;

/**
 * Selection match mode for `useElementSelected`:
 *
 * - `intersects`: any selection reaches the element.
 * - `collapsed`: a collapsed text selection reaches the element; any node selection is false.
 * - `text`: a text selection reaches the element; any node selection is false.
 * - `node`: a node selection holds the element.
 * - `object`: an object node selection holds the element itself.
 */
export type UseElementSelectedMode =
  | 'collapsed'
  | 'intersects'
  | 'node'
  | 'object'
  | 'text';

/** Options for selecting the context element or an explicit element path. */
export type UseElementSelectedOptions = {
  at?: NodeKey | Path | null;
  mode?: UseElementSelectedMode;
};

/**
 * Subscribe to whether an element path matches the current view's selection,
 * including retained content in a mounted markup view.
 */
export const useElementSelected = ({
  at,
  mode = 'intersects',
}: UseElementSelectedOptions = {}): boolean => {
  const editor = useEditorContext();
  const { owner } = useContext(PliteContentRootContext);
  const contextNodeKey = useContext(ElementNodeKeyContext);
  const fallbackContext = contextNodeKey === null ? use(ElementContext) : null;
  const element = fallbackContext?.element ?? null;
  const resolvedContextNodeKey =
    contextNodeKey ?? fallbackContext?.nodeKey ?? null;
  const explicitNodeKey = typeof at === 'string' ? at : null;
  const explicitPath = Array.isArray(at) ? at : null;
  const watchedNodeKey =
    explicitNodeKey ?? (explicitPath ? null : resolvedContextNodeKey);

  const resolvePath = useCallback(
    (current: ReactRuntimeEditor) => {
      const path =
        explicitPath ??
        (watchedNodeKey
          ? editorGetPathByNodeKey(current, watchedNodeKey)
          : null) ??
        (element ? ReactEditor.resolvePath(current, element) : null);
      return path && editorHasPath(current, path) ? path : null;
    },
    [element, explicitPath, watchedNodeKey]
  );
  const selector = useCallback(
    (current: AnyEditor) => {
      const runtime = current as ReactRuntimeEditor;
      const selectedPath = resolvePath(runtime);

      if (!selectedPath) return false;

      return matchesElementSelectedMode(
        matchPathSelectionMode(
          resolveRuntimeViewSelection(runtime),
          selectedPath
        ),
        mode
      );
    },
    [mode, resolvePath]
  );

  const readProjectedSelection = useCallback(() => {
    const selection = readPliteViewSelection(editor);

    if (!selection) return null;
    const selectedPath = resolvePath(editor);

    if (!selectedPath) return false;

    return matchesElementSelectedMode(
      matchPathSelectionMode(
        resolveProjectedViewSelection(editor, selection, owner),
        selectedPath
      ),
      mode
    );
  }, [editor, mode, owner, resolvePath]);
  const projected = useSyncExternalStore(
    useCallback(
      (notify) => subscribePliteViewSelection(editor, notify),
      [editor]
    ),
    readProjectedSelection,
    readProjectedSelection
  );

  const normalizedDeps = useMemo(() => {
    if (explicitPath) return EXPLICIT_PATH_SELECTED_DEPS;
    if (watchedNodeKey) {
      return normalizeSelectorDependencies([
        { kind: 'selection', nodeKey: watchedNodeKey },
        { kind: 'path', nodeKey: watchedNodeKey },
      ]);
    }
    if (!element) return EMPTY_SELECTOR_DEPENDENCIES;
    return ALL_SELECTED_DEPS;
  }, [element, explicitPath, watchedNodeKey]);
  const subscriptionKey = selectorDependenciesSubscriptionKey(normalizedDeps);

  const resolveTarget = useCallback((): AnyEditor => editor, [editor]);
  const [store] = useState(() =>
    createEditorSelectorStore<boolean>(normalizedDeps)
  );

  const subscribe = useCallback(
    (listener: () => void) =>
      store.subscribe(listener, normalizedDeps, {
        hasExplicitEditor: true,
        resolve: resolveTarget,
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subscriptionKey encodes wantsCommits + viewSub; store.commit updates committedDeps in layout effect
    [resolveTarget, store, subscriptionKey]
  );

  const readSnapshot = () =>
    store.read(
      editor,
      selector,
      sameSelected,
      normalizedDeps,
      MISSING_SELECTED_CONTEXT_ERROR
    );

  const selected = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
  const renderedRevision = store.getRevision();

  useIsomorphicLayoutEffect(() => {
    store.commit(
      editor,
      selector,
      sameSelected,
      selected,
      renderedRevision,
      normalizedDeps
    );
  });

  return projected ?? selected;
};
