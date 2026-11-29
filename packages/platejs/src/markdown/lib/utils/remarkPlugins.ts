import type { Pluggable, Plugin, Settings } from 'unified';

import type { NormalizePluginState } from '../../../lib/plugin/PluginDefinition';
import { MarkdownPluginConfigurationError } from '../internal/markdownDiagnostics';
import type {
  MarkdownSyncPluggable,
  MarkdownSyncPlugin,
  MarkdownSyncTransformer,
} from '../types';

type MaterializableUnsafe = NormalizePluginState<
  NonNullable<Settings['unsafe']>[number]
>;
type MaterializableSettings = Omit<Settings, 'join' | 'unsafe'> &
  Readonly<{
    join?: ReadonlyArray<NonNullable<Settings['join']>[number]> | null;
    unsafe?: readonly MaterializableUnsafe[] | null;
  }>;

const materializeConstructs = (
  constructs: MaterializableUnsafe['inConstruct']
) =>
  typeof constructs === 'string' || constructs == null
    ? constructs
    : [...constructs];

export const materializeMarkdownSettings = ({
  join,
  unsafe,
  ...rest
}: MaterializableSettings): Settings => ({
  ...rest,
  ...(join !== undefined ? { join: join ? [...join] : join } : {}),
  ...(unsafe !== undefined
    ? {
        unsafe: unsafe
          ? unsafe.map(
              ({ _compiled, inConstruct, notInConstruct, ...entry }) => ({
                ...entry,
                ...(inConstruct !== undefined
                  ? { inConstruct: materializeConstructs(inConstruct) }
                  : {}),
                ...(notInConstruct !== undefined
                  ? { notInConstruct: materializeConstructs(notInConstruct) }
                  : {}),
              })
            )
          : unsafe,
      }
    : {}),
});

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'then') === 'function';

type MarkdownPluginBoundary = (
  this: Parameters<MarkdownSyncPlugin['apply']>[0],
  ...parameters: unknown[]
) => MarkdownSyncTransformer | void;

type MarkdownTransformerBoundary = (
  tree: Parameters<MarkdownSyncTransformer>[0],
  file: Parameters<MarkdownSyncTransformer>[1]
) => ReturnType<MarkdownSyncTransformer>;

const wrappedToOriginalPlugin = new WeakMap<Plugin, MarkdownSyncPlugin>();
const wrappedToOriginalTransformer = new WeakMap<
  object,
  MarkdownSyncTransformer
>();

export const unwrapRemarkPlugin = (
  plugin: unknown
): MarkdownSyncPlugin | undefined =>
  typeof plugin === 'function'
    ? wrappedToOriginalPlugin.get(plugin as Plugin)
    : undefined;

export const unwrapRemarkTransformer = (
  transformer: unknown
): MarkdownSyncTransformer | undefined =>
  typeof transformer === 'function'
    ? wrappedToOriginalTransformer.get(transformer)
    : undefined;

const wrapSyncPlugin = (plugin: MarkdownSyncPlugin, index: number): Plugin => {
  const syncPlugin: Plugin = function syncPlugin(...parameters: unknown[]) {
    const transformer = (plugin as MarkdownPluginBoundary).apply(
      this,
      parameters
    );

    if (isThenable(transformer)) {
      throw new MarkdownPluginConfigurationError(
        `Markdown remark plugin at index ${index} returned a thenable attacher result.`
      );
    }
    if (transformer === undefined) return undefined;
    if (typeof transformer !== 'function') {
      throw new MarkdownPluginConfigurationError(
        `Markdown remark plugin at index ${index} must return a synchronous transformer or undefined.`
      );
    }
    if (transformer.length >= 3) {
      throw new MarkdownPluginConfigurationError(
        `Markdown remark plugin at index ${index} returned a callback-style transformer. Only synchronous transformers are supported.`
      );
    }

    const wrappedTransformer = (tree: unknown, file: unknown) => {
      const result = (transformer as MarkdownTransformerBoundary)(
        tree as Parameters<MarkdownSyncTransformer>[0],
        file as Parameters<MarkdownSyncTransformer>[1]
      );

      if (isThenable(result)) {
        throw new MarkdownPluginConfigurationError(
          `Markdown remark plugin at index ${index} returned a thenable transformer result.`
        );
      }

      return result;
    };

    wrappedToOriginalTransformer.set(wrappedTransformer, transformer);

    return wrappedTransformer;
  };

  wrappedToOriginalPlugin.set(syncPlugin, plugin);

  return syncPlugin;
};

const materializePluggable = (
  value: MarkdownSyncPluggable,
  index: number,
  wrappers: Map<MarkdownSyncPlugin, Plugin>
): Pluggable => {
  const getWrapped = (plugin: MarkdownSyncPlugin): Plugin => {
    let wrapped = wrappers.get(plugin);

    if (!wrapped) {
      wrapped = wrapSyncPlugin(plugin, index);
      wrappers.set(plugin, wrapped);
    }

    return wrapped;
  };

  if (typeof value === 'function') return getWrapped(value);
  if (!Array.isArray(value) || typeof value[0] !== 'function') {
    throw new MarkdownPluginConfigurationError(
      `Markdown remark plugin at index ${index} must be a function or plugin tuple.`
    );
  }
  const [plugin, ...parameters] = value;

  return [getWrapped(plugin), ...parameters] as Pluggable;
};

export const materializeRemarkPlugins = (
  plugins: readonly MarkdownSyncPluggable[]
): Pluggable[] => {
  const wrappers = new Map<MarkdownSyncPlugin, Plugin>();

  return plugins.map((plugin, index) =>
    materializePluggable(plugin, index, wrappers)
  );
};
