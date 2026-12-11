import {
  createContext,
  type HTMLAttributes,
  type ReactNode,
  type RefCallback,
} from 'react';

import type { Editor, Element as ElementNode, NodeKey, RootKey } from '..';
import type { PliteViewBoundaryOwner } from './view-boundary-graph-core';

export { ElementContext, ElementNodeKeyContext } from './hooks/use-element';

/** Props passed to `renderUnknownElement` for an opaque unknown element preserved under a preserve schema policy. */
export type RenderUnknownElementProps<
  TElement extends ElementNode = ElementNode,
> = Readonly<{
  attributes: Readonly<
    HTMLAttributes<HTMLElement> & {
      contentEditable?: false;
      'data-editor-inline'?: true;
      'data-editor-node'?: 'element';
      'data-editor-node-key'?: string;
      'data-editor-void'?: true;
      'data-unknown-element'?: string;
      ref?: RefCallback<HTMLElement>;
    }
  >;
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

const DEFAULT_CONTENT_ROOT_CONTEXT: PliteContentRootContextValue = {
  instance: null,
  owner: null,
};

export const PliteEditableRootContext = createContext<RootKey | null>(null);
export const PliteEditingAreaContext = createContext<boolean>(false);
export const PliteContentRootContext =
  createContext<PliteContentRootContextValue>(DEFAULT_CONTENT_ROOT_CONTEXT);
