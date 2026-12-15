import {
  use,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Path } from '../..';
import { sameResult } from '../../core/same-result';
import {
  EMPTY_SELECTOR_DEPENDENCIES,
  normalizeSelectorDependencies,
  selectorDependenciesSubscriptionKey,
} from '../../core/selector-dependencies';
import { createEditorSelectorStore } from '../../core/selector-store';
import type { AnyEditor } from '../../interfaces/editor';
import { ElementContext, ElementNodeKeyContext } from '../context';
import { readPathByNodeKey } from '../editable/runtime-live-state';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { useOptionalEditorContext } from './use-editor-context';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';

const MISSING_PATH_CONTEXT_ERROR =
  'The `usePath` hook must be used inside <EditorRoot>.';

const samePath = (left: Path | null, right: Path | null) => {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;

  return left.every((segment, index) => segment === right[index]);
};

type PathSelection<T> =
  | Readonly<{ found: false }>
  | Readonly<{ found: true; value: T }>;

/** Subscribe to the live path for the current rendered element. */
export function usePath(): Path | null;
/** Subscribe to a derived path value for the current rendered element. */
export function usePath<T>(
  selector: (path: Path) => T,
  options?: { equalityFn?: (left: T, right: T) => boolean }
): T | null;
export function usePath<T>(
  selector?: (path: Path) => T,
  options?: { equalityFn?: (left: T, right: T) => boolean }
): T | Path | null {
  const editor = useOptionalEditorContext();
  const contextNodeKey = useContext(ElementNodeKeyContext);
  const fallbackElement = contextNodeKey === null ? use(ElementContext) : null;
  const renderedPath = fallbackElement?.path ?? null;
  const nodeKey = editor
    ? (contextNodeKey ?? fallbackElement?.nodeKey ?? null)
    : null;
  const customEqualityFn = options?.equalityFn;

  const normalizedDeps = useMemo(
    () =>
      nodeKey
        ? normalizeSelectorDependencies([
            { kind: 'path', nodeKey },
            { kind: 'presence', nodeKey },
          ])
        : EMPTY_SELECTOR_DEPENDENCIES,
    [nodeKey]
  );
  const subscriptionKey = selectorDependenciesSubscriptionKey(normalizedDeps);

  const selectPath = useCallback(
    (current: AnyEditor): PathSelection<T | Path> => {
      const path =
        readPathByNodeKey(current as ReactRuntimeEditor, nodeKey) ??
        renderedPath;

      if (!path) return { found: false };

      const copy = [...path] as Path;

      return {
        found: true,
        value: selector ? selector(copy) : copy,
      };
    },
    [nodeKey, renderedPath, selector]
  );

  const hasSelector = selector !== undefined;
  const equalityFn = useCallback(
    (left: PathSelection<T | Path>, right: PathSelection<T | Path>) => {
      if (left.found !== right.found) return false;
      if (!left.found || !right.found) return true;
      if (hasSelector) {
        return customEqualityFn
          ? customEqualityFn(left.value as T, right.value as T)
          : sameResult(left.value, right.value);
      }

      return samePath(left.value as Path, right.value as Path);
    },
    [customEqualityFn, hasSelector]
  );

  const resolveTarget = useCallback(
    (): AnyEditor | undefined => editor ?? undefined,
    [editor]
  );
  const [store] = useState(() =>
    createEditorSelectorStore<PathSelection<T | Path>>(normalizedDeps)
  );

  const subscribe = useCallback(
    (listener: () => void) =>
      editor
        ? store.subscribe(listener, normalizedDeps, {
            hasExplicitEditor: true,
            resolve: resolveTarget,
          })
        : () => {},
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subscriptionKey encodes wantsCommits + viewSub; store.commit updates committedDeps in layout effect
    [editor, resolveTarget, store, subscriptionKey]
  );

  const readSnapshot = (): PathSelection<T | Path> =>
    editor
      ? store.read(
          editor,
          selectPath,
          equalityFn,
          normalizedDeps,
          MISSING_PATH_CONTEXT_ERROR
        )
      : { found: false };

  const selected = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
  const renderedRevision = store.getRevision();

  useIsomorphicLayoutEffect(() => {
    if (!editor) return;
    store.commit(
      editor,
      selectPath,
      equalityFn,
      selected,
      renderedRevision,
      normalizedDeps
    );
  });

  return selected.found ? selected.value : null;
}
