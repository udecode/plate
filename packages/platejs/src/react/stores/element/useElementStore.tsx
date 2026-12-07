import React from 'react';

import {
  type AnyEditor,
  type Element,
  type ElementEntry,
  type NodeKey,
  type Path,
  createEditorSelectorStore,
  ElementApi,
  normalizeSelectorDependencies,
  sameResult,
  selectorDependenciesSubscriptionKey,
} from '../../../facade';
import { getCompiledPlatePluginByType } from '../../../internal/plugin/compilePlateModel';
import type { Nullable } from '../../../lib/types/Nullable';
import { useOptionalEditorContext } from '../../internal/plite-components';
import { useIsomorphicLayoutEffect } from '../../internal/react-helpers';
import { usePlitePath } from '../../plite-react';
import {
  MISSING_ELEMENT_STORE_VALUE,
  useElementStoreSelector,
} from './useElementStoreSelector.internal';

export type ElementStoreState = {
  element: Element;
  entry: ElementEntry;
  path: Path;
};

type ElementStoreContextValue = {
  parent: ElementStoreContextValue | null;
  runtime: ElementRuntimeStore;
  scope?: string;
};

type ElementRuntimeState = Nullable<ElementStoreState>;

type ElementRuntimeStore = {
  beginRender: (nextState: ElementRuntimeState) => void;
  commitState: (nextState: ElementRuntimeState) => void;
  getState: () => ElementRuntimeState;
  matchesCommitted: (nextState: ElementRuntimeState) => boolean;
  subscribe: (listener: () => void) => () => void;
};

const ElementStoreContext =
  React.createContext<ElementStoreContextValue | null>(null);

const identityElement = (element: Element) => element;

const createElementRuntimeStore = (
  innerInitialState: ElementRuntimeState
): ElementRuntimeStore => {
  const listeners = new Set<() => void>();
  let committedState = innerInitialState;
  let activeRenderState: ElementRuntimeState | null = null;
  let activeRenderToken = 0;

  return {
    beginRender: (nextState) => {
      activeRenderState = nextState;
      activeRenderToken += 1;
      const token = activeRenderToken;

      queueMicrotask(() => {
        if (activeRenderToken === token) {
          activeRenderState = null;
        }
      });
    },
    commitState: (nextState) => {
      activeRenderToken += 1;
      activeRenderState = null;

      if (
        Object.is(committedState.element, nextState.element) &&
        Object.is(committedState.entry, nextState.entry) &&
        Object.is(committedState.path, nextState.path)
      ) {
        return;
      }

      committedState = nextState;

      listeners.forEach((listener) => {
        listener();
      });
    },
    getState: () => activeRenderState ?? committedState,
    matchesCommitted: (nextState) =>
      Object.is(committedState.element, nextState.element) &&
      Object.is(committedState.path, nextState.path),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
};

function StageElementRenderState({
  runtime,
  state,
}: {
  runtime: ElementRuntimeStore;
  state: ElementRuntimeState;
}) {
  runtime.beginRender(state);

  return null;
}

const findMatchingStoreContext = (
  context: ElementStoreContextValue | null,
  scope?: string
) => {
  if (!context || !scope) return context;

  let current: ElementStoreContextValue | null = context;

  while (current) {
    if (current.scope === scope) return current;

    current = current.parent;
  }

  return null;
};

const MISSING_FALLBACK_EDITOR_ERROR =
  'Element selector fallback requires an active editor.';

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
  const matchingStoreContext = findMatchingStoreContext(
    React.useContext(ElementStoreContext),
    scope
  );
  const storedValue = useElementStoreSelector(
    matchingStoreContext,
    'element',
    selector,
    equalityFn
  );
  const editor = useOptionalEditorContext();
  const hasExplicitStore = matchingStoreContext !== null;
  const selectNodeKey = React.useCallback(
    (path: Path): NodeKey | null =>
      hasExplicitStore ? null : resolveScopedNodeKey(editor, path, scope),
    [editor, hasExplicitStore, scope]
  );
  const fallbackNodeKey = usePlitePath(selectNodeKey, {
    equalityFn: Object.is,
  });
  const activeFallbackKey = hasExplicitStore ? null : fallbackNodeKey;
  const normalizedDeps = React.useMemo(
    () =>
      activeFallbackKey
        ? normalizeSelectorDependencies([
            { kind: 'node', nodeKey: activeFallbackKey },
            { kind: 'presence', nodeKey: activeFallbackKey },
          ])
        : normalizeSelectorDependencies({ kind: 'node', nodeKey: null }),
    [activeFallbackKey]
  );
  const subscriptionKey = selectorDependenciesSubscriptionKey(normalizedDeps);
  const [fallbackStore] = React.useState(() =>
    createEditorSelectorStore<T | typeof MISSING_ELEMENT_STORE_VALUE>(
      normalizedDeps
    )
  );
  const selectFromEditor = React.useCallback(
    (innerEditor: AnyEditor): T | typeof MISSING_ELEMENT_STORE_VALUE => {
      if (!activeFallbackKey) return MISSING_ELEMENT_STORE_VALUE;
      const node = innerEditor.read.nodes.get(activeFallbackKey)?.[0];

      if (!ElementApi.isElement(node)) return MISSING_ELEMENT_STORE_VALUE;

      return selector(node);
    },
    [activeFallbackKey, selector]
  );
  const compareFallback = React.useCallback(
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
  const subscribeFallback = React.useCallback(
    (listener: () => void) =>
      editor && activeFallbackKey
        ? fallbackStore.subscribe(listener, normalizedDeps, {
            hasExplicitEditor: true,
            resolve: resolveEditor,
          })
        : () => {},
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- subscriptionKey encodes normalizedDeps; commit updates committedDeps
    [activeFallbackKey, editor, fallbackStore, resolveEditor, subscriptionKey]
  );
  const readFallback = (): T | typeof MISSING_ELEMENT_STORE_VALUE =>
    editor && activeFallbackKey
      ? fallbackStore.read(
          editor,
          selectFromEditor,
          compareFallback,
          normalizedDeps,
          MISSING_FALLBACK_EDITOR_ERROR
        )
      : MISSING_ELEMENT_STORE_VALUE;
  const fallbackValue = React.useSyncExternalStore(
    subscribeFallback,
    readFallback,
    readFallback
  );
  const renderedRevision = fallbackStore.getRevision();

  useIsomorphicLayoutEffect(() => {
    if (!editor || !activeFallbackKey) return;
    fallbackStore.commit(
      editor,
      selectFromEditor,
      compareFallback,
      fallbackValue,
      renderedRevision,
      normalizedDeps
    );
  });

  return hasExplicitStore ? storedValue : fallbackValue;
}

export const useElementValue = (scope?: string): Element | null => {
  const value = useResolvedElementSelector(scope, identityElement, Object.is);

  return value === MISSING_ELEMENT_STORE_VALUE ? null : value;
};

export const useElementStoreContext = (scope?: string) =>
  findMatchingStoreContext(React.useContext(ElementStoreContext), scope);

const useElementProvider = ({
  path,
  scope,
  ...props
}: Partial<ElementStoreState> & {
  scope?: string;
}) => {
  const element = props.element ?? null;
  const entry = props.entry ?? null;
  const elementPath = path ?? null;
  const [runtime] = React.useState(() =>
    createElementRuntimeStore({
      element,
      entry,
      path: elementPath,
    })
  );
  const parentStore = React.useContext(ElementStoreContext);
  const storeContextValue = React.useMemo<ElementStoreContextValue>(
    () => ({
      parent: parentStore,
      runtime,
      scope,
    }),
    [parentStore, runtime, scope]
  );

  const renderState = React.useMemo<ElementRuntimeState>(
    () => ({
      element,
      entry,
      path: elementPath,
    }),
    [element, elementPath, entry]
  );

  useIsomorphicLayoutEffect(() => {
    runtime.commitState(renderState);
  }, [renderState, runtime]);

  return {
    element,
    renderState,
    runtime,
    storeContextValue,
  };
};

const renderElementProvider = (
  {
    renderState,
    runtime,
    storeContextValue,
  }: ReturnType<typeof useElementProvider>,
  children: React.ReactNode
) => (
  <ElementStoreContext value={storeContextValue}>
    {runtime.matchesCommitted(renderState) ? null : (
      <StageElementRenderState runtime={runtime} state={renderState} />
    )}
    {children}
  </ElementStoreContext>
);

export function ElementProvider({
  children,
  path,
  scope,
  ...props
}: React.PropsWithChildren<
  Partial<ElementStoreState> & {
    scope?: string;
  }
>) {
  const provider = useElementProvider({
    element: props.element,
    entry: props.entry,
    path,
    scope,
  });

  return renderElementProvider(provider, children);
}
