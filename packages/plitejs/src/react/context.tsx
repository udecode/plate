import { createContext } from 'react';

import type { Editor, NodeKey, RootKey } from '..';
import type { PliteViewBoundaryOwner } from './view-boundary-graph-core';

export { ComposingContext } from './hooks/use-editor-composing';
export { ElementContext } from './hooks/use-element';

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
