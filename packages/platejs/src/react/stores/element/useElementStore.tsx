import React from 'react';

import type { Element, ElementEntry, Path } from '../../../facade';
import type { Nullable } from '../../../lib/types/Nullable';
import { useIsomorphicLayoutEffect } from '../../internal/react-helpers';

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
  ValueContext: React.Context<Element | null>;
  beginRender: (nextState: ElementRuntimeState) => void;
  commitState: (nextState: ElementRuntimeState) => void;
  getState: () => ElementRuntimeState;
  subscribe: (listener: () => void) => () => void;
};

const ElementStoreContext =
  React.createContext<ElementStoreContextValue | null>(null);
const EmptyElementValueContext = React.createContext<Element | null>(null);

const createElementRuntimeStore = (
  innerInitialState: ElementRuntimeState
): ElementRuntimeStore => {
  const ValueContext = React.createContext<Element | null>(null);
  const listeners = new Set<() => void>();
  let committedState = innerInitialState;
  let activeRenderState: ElementRuntimeState | null = null;
  let activeRenderToken = 0;

  return {
    ValueContext,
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

export const useElementValue = (scope?: string): Element | null => {
  const matchingStoreContext = findMatchingStoreContext(
    React.useContext(ElementStoreContext),
    scope
  );

  return React.useContext(
    matchingStoreContext
      ? matchingStoreContext.runtime.ValueContext
      : EmptyElementValueContext
  );
};

export const useElementStoreContext = (scope?: string) =>
  findMatchingStoreContext(React.useContext(ElementStoreContext), scope);

export const useElementProvider = ({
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

export const renderElementProvider = (
  {
    element,
    renderState,
    runtime,
    storeContextValue,
  }: ReturnType<typeof useElementProvider>,
  children: React.ReactNode
) => (
  <ElementStoreContext value={storeContextValue}>
    <StageElementRenderState runtime={runtime} state={renderState} />
    <runtime.ValueContext value={element}>{children}</runtime.ValueContext>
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
