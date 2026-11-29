import type { RuntimeAnyEditor } from '../../../facade';
import { getPluginStore as getInternalPluginStore } from '../../../internal/plugin/pluginStore';
import type {
  AnyBasePluginDefinition,
  DefinitionOf,
  InferPluginStoreState,
  InferSelectors,
  PluginReference,
  PluginSelectorArgs,
  PluginSelectorReturn,
} from '../../../lib';
import { useResolvedPlateEditor } from '../../internal/plate-context';
import { useZustandSelector } from '../../internal/useZustandSelector';
import {
  type ErasedStoreSelector,
  isRuntimeEditor,
  type PluginStoreDescriptor,
  resolvePluginStoreSubscription,
} from './pluginStoreSelector.internal';

type PluginStoreKey<C extends AnyBasePluginDefinition> =
  | keyof InferPluginStoreState<C>
  | keyof InferSelectors<C>;

type PluginStoreValue<
  C extends AnyBasePluginDefinition,
  K,
> = K extends keyof InferSelectors<C>
  ? PluginSelectorReturn<InferSelectors<C>[K]>
  : K extends keyof InferPluginStoreState<C>
    ? InferPluginStoreState<C>[K]
    : never;

type PluginStoreArgs<
  C extends AnyBasePluginDefinition,
  K,
> = K extends keyof InferSelectors<C>
  ? PluginSelectorArgs<InferSelectors<C>[K]>
  : [];

/**
 * Subscribe to one plugin state field or named selector on the active context
 * editor or an explicit editor instance. Pass a selector callback to derive
 * directly from the plugin state. The plugin descriptor carries the state and
 * selector contract, so name-only objects are rejected.
 *
 * @example
 *   const value = usePluginStore(plugin, 'value');
 *   const explicitValue = usePluginStore(editor, plugin, 'value');
 *   const doubleValue = usePluginStore(plugin, 'doubleValue', 2);
 *   const label = usePluginStore(plugin, (state) => state.label);
 */
export function usePluginStore<
  P extends PluginStoreDescriptor,
  K extends PluginStoreKey<DefinitionOf<P>> = PluginStoreKey<DefinitionOf<P>>,
>(
  plugin: P,
  key: K,
  ...args: PluginStoreArgs<DefinitionOf<P>, K>
): PluginStoreValue<DefinitionOf<P>, K>;
export function usePluginStore<P extends PluginStoreDescriptor, U = unknown>(
  plugin: P,
  selector: (state: InferPluginStoreState<DefinitionOf<P>>) => U,
  options?: {
    equalityFn?: (a: U, b: U) => boolean;
  }
): U;
export function usePluginStore<
  P extends PluginStoreDescriptor,
  K extends PluginStoreKey<DefinitionOf<P>> = PluginStoreKey<DefinitionOf<P>>,
>(
  editor: RuntimeAnyEditor,
  plugin: P,
  key: K,
  ...args: PluginStoreArgs<DefinitionOf<P>, K>
): PluginStoreValue<DefinitionOf<P>, K>;
export function usePluginStore<P extends PluginStoreDescriptor, U = unknown>(
  editor: RuntimeAnyEditor,
  plugin: P,
  selector: (state: InferPluginStoreState<DefinitionOf<P>>) => U,
  options?: {
    equalityFn?: (a: U, b: U) => boolean;
  }
): U;
export function usePluginStore(
  arg0: RuntimeAnyEditor | PluginStoreDescriptor,
  arg1: PluginStoreDescriptor | PropertyKey | ErasedStoreSelector,
  ...rest: unknown[]
): unknown {
  const hasExplicitEditor = isRuntimeEditor(arg0);
  const editor = useResolvedPlateEditor(hasExplicitEditor ? arg0 : undefined);
  const plugin = (hasExplicitEditor ? arg1 : arg0) as PluginStoreDescriptor;
  const keyOrSelector = (hasExplicitEditor ? rest[0] : arg1) as
    | PropertyKey
    | ErasedStoreSelector;
  const args = hasExplicitEditor ? rest.slice(1) : rest;
  const portal = editor.plugin(plugin as PluginReference);

  if (!portal.installed) {
    throw new Error(`Plate plugin "${plugin.name}" is not installed.`);
  }

  const store = getInternalPluginStore(editor, plugin.name);

  if (!store) {
    throw new Error(`Plate plugin "${plugin.name}" store is not installed.`);
  }

  const { equalityFn, selector } = resolvePluginStoreSubscription(
    plugin,
    store,
    keyOrSelector,
    args,
    true
  );

  return useZustandSelector(store.base.store, selector, equalityFn);
}
