import React from 'react';

import {
  type AnyEditor,
  type Element,
  type NodeKey,
  type Path,
  createEditorSelectorStore,
  ElementApi,
  normalizeSelectorDependencies,
  sameResult,
  selectorDependenciesSubscriptionKey,
} from '../../../facade';
import { getCompiledPlatePluginByType } from '../../../internal/plugin/compilePlateModel';
import { useOptionalEditorContext } from '../../internal/plite-components';
import { useIsomorphicLayoutEffect } from '../../internal/react-helpers';
import { usePlitePath } from '../../plite-react';

export const MISSING_ELEMENT_STORE_VALUE = Symbol(
  'missing-element-store-value'
);

const identityElement = (element: Element) => element;

const MISSING_ELEMENT_EDITOR_ERROR =
  'Element selector requires an active editor.';

const resolveScopedNodeKey = (
  editor: AnyEditor | null,
  path: Path,
  scope?: string
): NodeKey | null => {
  if (!editor) return null;
  if (!scope) return editor.key(path) ?? null;

  for (let len = path.length; len >= 1; len -= 1) {
    const subPath = len === path.length ? path : path.slice(0, len);
    const node = editor.read.nodes.get(subPath)?.[0];

    if (!ElementApi.isElement(node)) continue;
    const pluginName = getCompiledPlatePluginByType(
      editor as any,
      node.type
    )?.name;

    if (pluginName === scope || node.type === scope) {
      return editor.key(subPath) ?? null;
    }
  }

  return null;
};

export function useResolvedElementSelector<T>(
  scope: string | undefined,
  selector: (element: Element) => T,
  equalityFn: (left: T, right: T) => boolean = sameResult
): T | typeof MISSING_ELEMENT_STORE_VALUE {
  const editor = useOptionalEditorContext();
  const selectNodeKey = React.useCallback(
    (path: Path): NodeKey | null => resolveScopedNodeKey(editor, path, scope),
    [editor, scope]
  );
  const nodeKey = usePlitePath(selectNodeKey, {
    equalityFn: Object.is,
  });
  const normalizedDeps = React.useMemo(
    () =>
      nodeKey
        ? normalizeSelectorDependencies([
            { kind: 'node', nodeKey },
            { kind: 'presence', nodeKey },
          ])
        : normalizeSelectorDependencies({ kind: 'node', nodeKey: null }),
    [nodeKey]
  );
  const subscriptionKey = selectorDependenciesSubscriptionKey(normalizedDeps);
  const [selectorStore] = React.useState(() =>
    createEditorSelectorStore<T | typeof MISSING_ELEMENT_STORE_VALUE>(
      normalizedDeps
    )
  );
  const selectFromEditor = React.useCallback(
    (innerEditor: AnyEditor): T | typeof MISSING_ELEMENT_STORE_VALUE => {
      if (!nodeKey) return MISSING_ELEMENT_STORE_VALUE;
      const node = innerEditor.read.nodes.get(nodeKey)?.[0];

      if (!ElementApi.isElement(node)) return MISSING_ELEMENT_STORE_VALUE;

      return selector(node);
    },
    [nodeKey, selector]
  );
  const compare = React.useCallback(
    (
      left: T | typeof MISSING_ELEMENT_STORE_VALUE,
      right: T | typeof MISSING_ELEMENT_STORE_VALUE
    ) => {
      if (
        left === MISSING_ELEMENT_STORE_VALUE ||
        right === MISSING_ELEMENT_STORE_VALUE
      ) {
        return left === right;
      }

      return equalityFn(left, right);
    },
    [equalityFn]
  );
  const resolveEditor = React.useCallback(
    (): AnyEditor | undefined => editor ?? undefined,
    [editor]
  );
  const subscribe = React.useCallback(
    (listener: () => void) =>
      editor && nodeKey
        ? selectorStore.subscribe(listener, normalizedDeps, {
            hasExplicitEditor: true,
            resolve: resolveEditor,
          })
        : () => {},
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subscriptionKey encodes normalizedDeps; commit updates committedDeps
    [editor, nodeKey, resolveEditor, selectorStore, subscriptionKey]
  );
  const read = (): T | typeof MISSING_ELEMENT_STORE_VALUE =>
    editor && nodeKey
      ? selectorStore.read(
          editor,
          selectFromEditor,
          compare,
          normalizedDeps,
          MISSING_ELEMENT_EDITOR_ERROR
        )
      : MISSING_ELEMENT_STORE_VALUE;
  const value = React.useSyncExternalStore(subscribe, read, read);
  const renderedRevision = selectorStore.getRevision();

  useIsomorphicLayoutEffect(() => {
    if (!editor || !nodeKey) return;
    selectorStore.commit(
      editor,
      selectFromEditor,
      compare,
      value,
      renderedRevision,
      normalizedDeps
    );
  });

  return value;
}

export const useElementValue = (scope?: string): Element | null => {
  const value = useResolvedElementSelector(scope, identityElement, Object.is);

  return value === MISSING_ELEMENT_STORE_VALUE ? null : value;
};
