import React from 'react';

import {
  type AnyEditor,
  createEditorSelectorStore,
  normalizeSelectorDependencies,
  sameResult,
  selectorDependenciesSubscriptionKey,
} from '../../../facade';
import type { Editor } from '../../editor';
import { usePlateScope } from '../../internal/plate-context';
import type { UseEditorSelectorOptions } from '../../plite-react';

export type { UseEditorSelectorOptions } from '../../plite-react';

const useIsomorphicLayoutEffect =
  typeof document === 'undefined' ? React.useEffect : React.useLayoutEffect;

const MISSING_EDITOR_ERROR = 'useEditor() requires an active Plate editor.';

/**
 * Subscribe to a value derived from the active Plate editor or an explicit
 * editor instance. Scope updates with `dependsOn` using commit kinds, state
 * fields, node keys, or view-state tokens (`'authored'`, `'composing'`,
 * `'focused'`, `'readOnly'`, `'view'`). Omitting `dependsOn` subscribes to
 * commits and all view-state changes (including focus and composition). A
 * change that leaves the value equal renders nothing.
 */
export function useEditorSelector<T>(
  selector: (editor: Editor) => T,
  options?: UseEditorSelectorOptions<T>
): T;
export function useEditorSelector<T, TEditor extends AnyEditor = AnyEditor>(
  editor: TEditor,
  selector: (editor: TEditor) => T,
  options?: UseEditorSelectorOptions<T>
): T;
export function useEditorSelector<T>(
  arg0: AnyEditor | ((editor: Editor) => T),
  arg1?: ((editor: AnyEditor) => T) | UseEditorSelectorOptions<T>,
  arg2?: UseEditorSelectorOptions<T>
): T {
  const hasExplicitEditor = typeof arg0 !== 'function';
  const explicitEditor = hasExplicitEditor ? arg0 : undefined;
  const selector = (hasExplicitEditor ? arg1 : arg0) as (
    editor: AnyEditor
  ) => T;
  const { dependsOn, equalityFn = sameResult } = ((hasExplicitEditor
    ? arg2
    : arg1) ?? {}) as UseEditorSelectorOptions<T>;
  const normalizedDeps = normalizeSelectorDependencies(dependsOn);
  const subscriptionKey = selectorDependenciesSubscriptionKey(normalizedDeps);
  const scope = usePlateScope(hasExplicitEditor);
  const [store] = React.useState(() =>
    createEditorSelectorStore<T>(normalizedDeps)
  );

  const read = (editor: AnyEditor | undefined) =>
    store.read(
      editor,
      selector,
      equalityFn,
      normalizedDeps,
      MISSING_EDITOR_ERROR
    );

  const subscribe = React.useCallback(
    (listener: () => void) =>
      store.subscribe(listener, normalizedDeps, {
        hasExplicitEditor,
        resolve: () =>
          hasExplicitEditor ? explicitEditor : scope.getSnapshot()?.editor,
        subscribeTarget: hasExplicitEditor ? undefined : scope.subscribe,
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subscriptionKey encodes wantsCommits + viewSub; store.commit updates committedDeps in layout effect
    [explicitEditor, hasExplicitEditor, scope, store, subscriptionKey]
  );

  const value = React.useSyncExternalStore(
    subscribe,
    () =>
      read(hasExplicitEditor ? explicitEditor : scope.getSnapshot()?.editor),
    () =>
      read(
        hasExplicitEditor ? explicitEditor : scope.getServerSnapshot()?.editor
      )
  );
  const renderedRevision = store.getRevision();

  useIsomorphicLayoutEffect(() => {
    store.commit(
      hasExplicitEditor ? explicitEditor : scope.getSnapshot()?.editor,
      selector,
      equalityFn,
      value,
      renderedRevision,
      normalizedDeps
    );
  });

  return value;
}
