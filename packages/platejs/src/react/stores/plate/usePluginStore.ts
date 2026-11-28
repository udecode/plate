import type { RuntimeAnyEditor } from '../../../facade';
import {
  getPluginStore as getInternalPluginStore,
  type InternalPluginStore,
} from '../../../internal/plugin/pluginStore';
import type {
  AnyBasePluginDefinition,
  DefinitionOf,
  InferPluginStoreState,
  InferSelectors,
  PluginReference,
  PluginSelectorArgs,
  PluginSelectorReturn,
} from '../../../lib';
import { useZustandSelector } from '../../internal/useZustandSelector';
import { useOptionalEditor } from './useEditor';

type PluginStoreDescriptor = Readonly<{ name: string }>;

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

type ErasedPluginStateSelector = {
  bivarianceHack(state: unknown): unknown;
}['bivarianceHack'];

const isRuntimeEditor = (value: unknown): value is RuntimeAnyEditor =>
  typeof value === 'object' &&
  value !== null &&
  'read' in value &&
  typeof value.read === 'function' &&
  'plugin' in value &&
  typeof value.plugin === 'function';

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
  arg1: PluginStoreDescriptor | PropertyKey | ErasedPluginStateSelector,
  ...rest: unknown[]
): unknown {
  const contextEditor = useOptionalEditor();
  const hasExplicitEditor = isRuntimeEditor(arg0);
  const editor = hasExplicitEditor ? arg0 : contextEditor;

  if (!editor) {
    throw new Error('useEditor() requires an active Plate editor.');
  }

  const plugin = (hasExplicitEditor ? arg1 : arg0) as PluginStoreDescriptor;
  const keyOrSelector = (hasExplicitEditor ? rest[0] : arg1) as
    | PropertyKey
    | ErasedPluginStateSelector;
  const args = hasExplicitEditor ? rest.slice(1) : rest;

  return useResolvedPluginStore(editor, plugin, keyOrSelector, args);
}

function useResolvedPluginStore(
  editor: RuntimeAnyEditor,
  plugin: PluginStoreDescriptor,
  keyOrSelector: PropertyKey | ErasedPluginStateSelector,
  args: readonly unknown[]
): unknown {
  const portal = editor.plugin(plugin as PluginReference);

  if (!portal.installed) {
    throw new Error(`Plate plugin "${plugin.name}" is not installed.`);
  }
  const store = getInternalPluginStore(editor, plugin.name);

  if (!store) {
    throw new Error(`Plate plugin "${plugin.name}" store is not installed.`);
  }

  const { equalityFn, selector } = resolvePluginStoreSelector(
    plugin,
    store,
    keyOrSelector,
    args
  );

  return useZustandSelector(store.base.store, selector, equalityFn);
}

function resolvePluginStoreSelector(
  plugin: PluginStoreDescriptor,
  store: InternalPluginStore,
  keyOrSelector: PropertyKey | ErasedPluginStateSelector,
  args: readonly unknown[]
) {
  let equalityFn: ((a: unknown, b: unknown) => boolean) | undefined;
  let selector: (state: unknown) => unknown;

  if (typeof keyOrSelector === 'function') {
    const [options = {}] = args as [
      { equalityFn?: (a: unknown, b: unknown) => boolean }?,
    ];

    selector = keyOrSelector;
    ({ equalityFn } = options);
  } else {
    const namedSelector = (store.selectors as Record<PropertyKey, unknown>)[
      keyOrSelector
    ] as ((state: unknown, ...selectorArgs: unknown[]) => unknown) | undefined;
    selector = namedSelector
      ? (state: unknown) => namedSelector(state, ...args)
      : (state: unknown) => {
          if (typeof state !== 'object' || state === null) {
            throw new Error(
              `Plate plugin "${plugin.name}" store state must be an object.`
            );
          }
          if (!Object.hasOwn(state, keyOrSelector)) {
            throw new Error(
              `Plate plugin "${plugin.name}" has no state field or selector "${String(keyOrSelector)}".`
            );
          }

          return Reflect.get(state, keyOrSelector);
        };
  }

  return { equalityFn, selector };
}
