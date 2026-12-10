import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import type { Editor, Element as ElementNode, NodeKey, RootKey } from '..';
import type { EditableDOMRuntime } from './editable/editable-dom-runtime';
import { EditableDOMRuntimeContext } from './hooks/use-claim-editable-dom-commit';
import type { PliteViewBoundaryOwner } from './view-boundary-graph-core';
import { PliteViewContext } from './view-context';

export { ElementContext, ElementNodeKeyContext } from './hooks/use-element';

/** Props passed to `renderUnknownElement` for an opaque unknown element preserved under a preserve schema policy. */
export type RenderUnknownElementProps<
  TElement extends ElementNode = ElementNode,
> = Readonly<{
  attributes: Readonly<Record<string, unknown>>;
  element: TElement;
  inline: boolean;
}>;

/** Renderer callback for opaque unknown block and inline elements on `EditorRoot` and `EditorContent`. */
export type RenderUnknownElementRenderer<
  TElement extends ElementNode = ElementNode,
> = (props: RenderUnknownElementProps<TElement>) => ReactNode;

export const PliteUnknownElementRendererContext = createContext<
  RenderUnknownElementRenderer<any> | undefined
>(undefined);

export type ContentRootInstanceHop = Readonly<{
  ownerKey: NodeKey;
  ownerRoot: RootKey;
  root: RootKey;
  slot: string;
  slotMountId: string;
}>;

type PliteContentRootInstanceContextValue = Readonly<{
  childRoot: RootKey;
  hops: readonly ContentRootInstanceHop[];
  instanceKey: string;
  paneKey: string;
  runtimeOwner: Editor;
}>;

export type PliteContentRootContextValue = Readonly<{
  instance: PliteContentRootInstanceContextValue | null;
  owner: PliteViewBoundaryOwner | null;
}>;

export const DEFAULT_CONTENT_ROOT_CONTEXT: PliteContentRootContextValue = {
  instance: null,
  owner: null,
};

export const PliteContentRootContext =
  createContext<PliteContentRootContextValue | null>(null);

export const usePliteContentRootContext = (): PliteContentRootContextValue => {
  const direct = useContext(PliteContentRootContext);
  const view = useContext(PliteViewContext);

  return direct ?? view?.contentRoot ?? DEFAULT_CONTENT_ROOT_CONTEXT;
};

const NOOP_SURFACE_SUBSCRIBE = () => () => {};
const RETURN_SURFACE_FALSE = () => false;

const useSurfaceRuntime = () => {
  const runtime = useContext(EditableDOMRuntimeContext);
  const view = useContext(PliteViewContext);

  return runtime !== null && runtime.editor === view?.editor ? runtime : null;
};

export const useSurfaceBoolean = (
  select: (runtime: EditableDOMRuntime) => boolean,
  serverFromClient = false
) => {
  const runtime = useSurfaceRuntime();
  const read = useCallback(
    () => (runtime ? select(runtime) : false),
    [runtime, select]
  );
  const value = useSyncExternalStore(
    runtime ? runtime.subscribeSurfaceState : NOOP_SURFACE_SUBSCRIBE,
    runtime ? read : RETURN_SURFACE_FALSE,
    serverFromClient && runtime ? read : RETURN_SURFACE_FALSE
  );

  return [runtime !== null, value] as const;
};

export const useIsInsideEditingArea = () => useSurfaceRuntime() !== null;

export const useEditableRoot = (): RootKey | null =>
  useSurfaceRuntime()?.editorRoot ?? null;
