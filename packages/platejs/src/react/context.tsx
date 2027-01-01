/** @jsxRuntime automatic */
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../core/editor';
import type { ViewScope } from '../core/facets';
import type { CompiledPlugins } from '../core/plugin';
import { releaseViewScope } from '../core/stores';
import type { NodeKey } from '../core/types';
import type { Mounted } from '../dom/mount';
import type { ContentSlice } from '../kernel/view/types';

/** The editor and the root that components work on. Plugins keep the state of a view by it. */
export interface Scope extends ViewScope {
  readonly root?: string | undefined;
}
export const ScopeContext =
  /*#__PURE__*/
  createContext<Scope | null>(null);

/** The view around a component. */
export interface ViewState {
  /** Null while the view is not on the page. Undefined in an `EditorRoot` and in no view of it. */
  readonly mounted?: Mounted | null;
  readonly readOnly: boolean;
}
export const ViewContext =
  /*#__PURE__*/
  createContext<ViewState | null>(null);

/** The element that a component draws. */
export interface NodeScope {
  readonly key: NodeKey;
  /** What holds the children of the element. Null for one without content. */
  readonly content: HTMLElement | null;
  /** Most components keep their content whole. */
  slices?: Set<ContentSlice>;
}
export const NodeContext =
  /*#__PURE__*/
  createContext<NodeScope | null>(null);

/** Props for the `<Plate>` context provider component. */
export interface PlateProps {
  readonly editor: Editor;
  readonly children?: ReactNode;
}
/** Gives an editor to the views, toolbars and hooks inside of it. */
export function Plate({ editor, children }: PlateProps) {
  const scope = useMemo(() => ({ editor }), [editor]);
  useEffect(() => () => releaseViewScope(scope), [scope]);
  return <ScopeContext value={scope}>{children}</ScopeContext>;
}
function missing(): never {
  throw new Error('Render this inside <Plate> or <EditorRoot>');
}
/** Returns the active editor and view scope from the nearest `<Plate>` or `<EditorRoot>`. */
export const useScope = (): Scope => useContext(ScopeContext) ?? missing();
/** The editor of the `Plate` or `EditorRoot` around this component, unless another one is given. */
export function useEditor(own?: Editor): Editor {
  if (own) return own;
  return use(ScopeContext)?.editor ?? missing();
}
/** The editor around this component, or null outside of one. */
export const useOptionalEditor = (): Editor | null =>
  useContext(ScopeContext)?.editor ?? null;

/** The plugins of an editor. Renders again when they change. */
export function usePlugins(editor: Editor): CompiledPlugins {
  const read = useCallback(() => editor.plugins, [editor]);
  return useSyncExternalStore(editor.onConfigure, read, read);
}
