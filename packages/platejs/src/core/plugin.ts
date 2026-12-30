import type {
  ConfiguredNode,
  DefinitionNode,
  Facet,
  FacetNode,
  Plugin,
  Precedence,
} from './facet';
import type { Shortcuts } from './keymap';

type Options = Readonly<Record<string, unknown>>;
type StateOf<S> = S | ((options: Options) => S);
/** Options that every plugin takes next to its own. The facets they belong to read them, and they win over what plugins provide. */
export interface PluginExtras<S = Options, V = Options> {
  readonly enabled?: boolean;
  /** What draws its element, when the plugin has one. */
  readonly component?: unknown;
  /** Type of its element. It is the plugin's key when omitted. */
  readonly type?: string;
  readonly initialState?: StateOf<Partial<S>>;
  readonly initialViewState?: StateOf<Partial<V>>;
  readonly renderStatic?: (
    node: never,
    html: string,
    options: Options
  ) => string;
  /** Other keys for its shortcuts, by name. Null turns one off. */
  readonly shortcuts?: Shortcuts;
}
type StoreState<B extends readonly Plugin[], K extends string> = [
  B[number],
] extends [never]
  ? Options
  : B[number] extends infer P
    ? P extends { readonly __value?: infer X }
      ? NonNullable<X> extends Readonly<Record<K, infer S>>
        ? S extends (...args: never[]) => infer R
          ? R
          : S
        : never
      : never
    : never;
type OrOptions<S> = [S] extends [never] ? Options : S;

/** What `definePlugin` returns. Put it in the `plugins` of an editor, as it is or configured. */
export interface PluginHandle<
  O extends object = object,
  S = Options,
  V = Options,
> extends DefinitionNode {
  readonly key: string;
  readonly defaultOptions: O;
  readonly requires: ReadonlyArray<DefinitionNode | ConfiguredNode>;
  build(context: Readonly<{ options: O }>): readonly Plugin[];
  /** The plugin with other options. The last value of an option wins, wherever it is set. */
  configure(
    options: Partial<O> & Omit<PluginExtras<S, V>, keyof O>
  ): ConfiguredNode & Readonly<{ __store?: S; __viewStore?: V }>;
  readonly __store?: S;
  readonly __viewStore?: V;
}
/** Definition object passed to `definePlugin` declaring key, options, dependencies, and facets. */
export interface PluginSpec<O extends object, B extends readonly Plugin[]> {
  readonly key: string;
  readonly options?: O;
  /** Plugins it brings along. They come before it. */
  readonly requires?: ReadonlyArray<DefinitionNode | ConfiguredNode>;
  /** Returns what the plugin does, as values for facets, command overrides and other plugins. */
  readonly build: (context: Readonly<{ options: O & PluginExtras }>) => B;
}

/** Makes a plugin. */
export function definePlugin<
  O extends object = object,
  const B extends readonly Plugin[] = readonly Plugin[],
>(
  spec: PluginSpec<O, B>
): PluginHandle<
  O,
  OrOptions<StoreState<B, 'initialState'>>,
  OrOptions<StoreState<B, 'initialViewState'>>
> {
  if (!spec.key) throw new TypeError('A plugin needs a key');
  const plugin: PluginHandle<
    O,
    OrOptions<StoreState<B, 'initialState'>>,
    OrOptions<StoreState<B, 'initialViewState'>>
  > = {
    kind: 'plugin',
    key: spec.key,
    defaultOptions: spec.options ?? ({} as O),
    requires: spec.requires ?? [],
    build: spec.build,
    configure: (options) => ({
      kind: 'configured',
      key: spec.key,
      plugin,
      options,
    }),
  };
  return plugin;
}

/** The plugins of an editor, ordered once for each configuration. */
export interface CompiledPlugins {
  /** What `compilePlugins` was called with. */
  readonly input: readonly Plugin[];
  /** Keys of the plugins that are on, in the order they were built. */
  readonly keys: ReadonlySet<string>;
  /** Options of all plugins, also of those that are off. */
  readonly options: ReadonlyMap<string, Options>;
  readonly getFacet: <In, Out>(token: Facet<In, Out>) => Out;
}
const ORDER: readonly Precedence[] = [
  'highest',
  'high',
  'default',
  'low',
  'lowest',
];
const isSame = (a: Options | undefined, b: Options) =>
  Object.keys({ ...a, ...b }).every((name) => Object.is(a?.[name], b[name]));

const unwrapPlugin = (node: DefinitionNode | ConfiguredNode): PluginHandle =>
  (node.kind === 'configured' ? node.plugin : node) as PluginHandle;

const extendsPlugin = (
  child: PluginHandle,
  ancestor: PluginHandle,
  seen = new Set<PluginHandle>()
): boolean => {
  if (seen.has(child)) return false;
  seen.add(child);
  for (const needed of child.requires) {
    const target = unwrapPlugin(needed);
    if (target === ancestor || extendsPlugin(target, ancestor, seen)) {
      return true;
    }
  }
  return false;
};

/** Puts plugins in order and reads what they provide. */
export function compilePlugins(input: readonly Plugin[]): CompiledPlugins {
  /** One walk over all plugins. A plugin can configure one before it, so its options come from the walk before. */
  const walk = (settled: ReadonlyMap<string, Options>) => {
    const plugins = new Map<string, Set<PluginHandle>>();
    const visited = new Set<PluginHandle>();
    const defaults = new Map<string, Record<string, unknown>>();
    const explicit = new Map<string, Record<string, unknown>>();
    const options = new Map<string, Options>();
    const facets = new Map<unknown, FacetNode[]>();
    const keys = new Set<string>();
    const syncOptions = (key: string): Options => {
      const merged: Record<string, unknown> = {
        ...defaults.get(key),
        ...explicit.get(key),
      };
      options.set(key, merged);
      return merged;
    };
    const visit = (item: Plugin): void => {
      if (isList(item)) {
        item.forEach(visit);
        return;
      }
      if (item.kind === 'facet') {
        const list = facets.get(item.facet);
        if (list) list.push(item);
        else facets.set(item.facet, [item]);
        return;
      }
      const isConfigured = item.kind === 'configured';
      const plugin = (isConfigured ? item.plugin : item) as PluginHandle;
      const { key } = plugin;
      const family = plugins.get(key);
      if (family) {
        for (const known of family) {
          if (
            known !== plugin &&
            !extendsPlugin(plugin, known) &&
            !extendsPlugin(known, plugin)
          ) {
            throw new Error(`Two plugins use the key "${key}"`);
          }
        }
      }
      if (isConfigured) {
        const overrides = explicit.get(key) ?? {};
        for (const [name, value] of Object.entries(item.options)) {
          if (value !== undefined) overrides[name] = value;
        }
        explicit.set(key, overrides);
      }
      if (visited.has(plugin)) {
        syncOptions(key);
        return;
      }
      visited.add(plugin);
      if (family) family.add(plugin);
      else plugins.set(key, new Set([plugin]));
      const preview: Record<string, unknown> = {
        ...defaults.get(key),
        ...plugin.defaultOptions,
        ...explicit.get(key),
      };
      const initial = settled.get(key) ?? preview;
      if (initial.enabled === false) {
        options.set(key, preview);
        return;
      }
      plugin.requires.forEach(visit);
      const nextDefaults: Record<string, unknown> = {
        ...defaults.get(key),
        ...plugin.defaultOptions,
      };
      defaults.set(key, nextDefaults);
      const merged = syncOptions(key);
      const now = settled.get(key) ?? merged;
      if (now.enabled === false) return;
      keys.add(key);
      plugin.build({ options: now }).forEach(visit);
    };
    input.forEach(visit);
    return { plugins, options, facets, keys };
  };

  let settled: ReadonlyMap<string, Options> = new Map();
  let pass = walk(settled);
  const isSettled = () =>
    [...pass.options].every(([key, now]) => isSame(settled.get(key), now));
  for (let count = 0; !isSettled(); count += 1) {
    if (count > pass.options.size + 1) {
      throw new Error('Plugins keep changing the options of each other');
    }
    settled = pass.options;
    pass = walk(settled);
  }
  const { plugins, options, facets, keys } = pass;
  for (const key of keys) {
    for (const handle of plugins.get(key) ?? []) {
      for (const needed of handle.requires) {
        if (!keys.has(needed.key)) {
          throw new Error(
            `Plugin "${key}" needs "${needed.key}", which is off`
          );
        }
      }
    }
  }
  const values = new Map<unknown, unknown>();
  const compiled: CompiledPlugins = {
    input,
    keys,
    options,
    getFacet: <In, Out>(token: Facet<In, Out>) => {
      if (!values.has(token)) {
        const list = ORDER.flatMap((name) =>
          (facets.get(token) ?? []).filter((node) => node.precedence === name)
        ).map(({ value }) => value as In);
        values.set(token, token.combine([...new Set(list)], compiled));
      }
      return values.get(token) as Out;
    },
  };
  return compiled;
}
const isList = (item: Plugin): item is readonly Plugin[] => Array.isArray(item);
