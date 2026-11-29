import type { RuntimeAnyEditor } from '../../../facade';
import { getCompiledPlatePlugin } from '../../../internal/plugin/compilePlateModel';
import { getEditorViewStore } from '../../../internal/plugin/pluginStore';
import type {
  DefinitionOf,
  InferPluginViewState,
  PluginReference,
} from '../../../lib';
import { useResolvedPlateEditor } from '../../internal/plate-context';
import { useZustandSelector } from '../../internal/useZustandSelector';
import {
  type ErasedStoreSelector,
  isRuntimeEditor,
  resolvePluginStoreSubscription,
} from './pluginStoreSelector.internal';

type ViewStoreKey<TState extends object> = {
  [K in keyof TState]: [TState[K]] extends [never] ? never : K;
}[keyof TState];

/**
 * Subscribe to a plugin's presentation-owned view store for the nearest
 * editor's view or an explicit editor/view instance. Pass a field key or a
 * selector callback (compared with `sameResult` by default, overridable via
 * `{ equalityFn }`). A write in another view runs no selector here.
 *
 * @example
 *   const open = useViewStore(DetailsPlugin, (state) => state.openKeys.has(key));
 *   const activeId = useViewStore(AuthoredReactPlugin, 'activeId');
 *   const explicitActiveId = useViewStore(view, AuthoredReactPlugin, 'activeId');
 */
export function useViewStore<
  P extends PluginReference,
  K extends ViewStoreKey<InferPluginViewState<DefinitionOf<P>>>,
>(plugin: P, key: K): InferPluginViewState<DefinitionOf<P>>[K];
export function useViewStore<P extends PluginReference, U = unknown>(
  plugin: P,
  selector: (state: InferPluginViewState<DefinitionOf<P>>) => U,
  options?: {
    equalityFn?: (a: U, b: U) => boolean;
  }
): U;
export function useViewStore<
  P extends PluginReference,
  K extends ViewStoreKey<InferPluginViewState<DefinitionOf<P>>>,
>(
  editor: RuntimeAnyEditor,
  plugin: P,
  key: K
): InferPluginViewState<DefinitionOf<P>>[K];
export function useViewStore<P extends PluginReference, U = unknown>(
  editor: RuntimeAnyEditor,
  plugin: P,
  selector: (state: InferPluginViewState<DefinitionOf<P>>) => U,
  options?: {
    equalityFn?: (a: U, b: U) => boolean;
  }
): U;
export function useViewStore(
  arg0: RuntimeAnyEditor | PluginReference,
  arg1: PluginReference | PropertyKey | ErasedStoreSelector,
  ...rest: unknown[]
): unknown {
  const hasExplicitEditor = isRuntimeEditor(arg0);
  const editor = useResolvedPlateEditor(hasExplicitEditor ? arg0 : undefined);
  const plugin = (hasExplicitEditor ? arg1 : arg0) as PluginReference;
  const keyOrSelector = (hasExplicitEditor ? rest[0] : arg1) as
    | PropertyKey
    | ErasedStoreSelector;
  const args = hasExplicitEditor ? rest.slice(1) : rest;
  const compiledPlugin = editor.plugin(plugin).installed
    ? getCompiledPlatePlugin(editor, plugin.name)
    : undefined;

  if (!compiledPlugin) {
    throw new Error(`Plate plugin "${plugin.name}" is not installed.`);
  }

  const store = getEditorViewStore(editor, compiledPlugin);
  const { equalityFn, selector } = resolvePluginStoreSubscription(
    plugin,
    store,
    keyOrSelector,
    args,
    false
  );

  return useZustandSelector(store.base.store, selector, equalityFn);
}
