import type {
  ConfiguredNode,
  DefinitionNode,
  Facet,
  FacetNode,
  Plugin,
  PluginNode,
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
  /** Defaults of its options. Plain objects and arrays in them are copied and frozen, here and in `configure`. */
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
    defaultOptions: fixedOptions(spec.options ?? ({} as O), spec.key),
    requires: Object.freeze([...(spec.requires ?? [])]),
    build: spec.build,
    configure: (options) => ({
      kind: 'configured',
      key: spec.key,
      plugin,
      options: fixedOptions(options, spec.key),
    }),
  };
  return plugin;
}

/** The plugins of an editor, ordered once for each configuration. */
export interface CompiledPlugins {
  /** The plugins that `compilePlugins` was called with, as one flat list. */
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
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * A frozen copy of options. A plugin is put together once for all editors, so what it was given cannot change later.
 * Only data is copied. An object with functions, a component or an instance of a class stays the object it is.
 */
function fixedOptions<O extends object>(options: O, plugin: string): O {
  const copies = new Map<object, object>();
  const copy = <T extends object>(value: T, path: string): T => {
    const out: T = Array.isArray(value)
      ? []
      : Object.create(Object.getPrototypeOf(value));
    copies.set(value, out);
    for (const [name, own] of propertiesOf(value)) {
      const at = `${path}${String(name)}`;
      if (!('value' in own)) {
        throw new TypeError(
          `Option "${at}" of plugin "${plugin}" is a getter, and options are read once. Pass its value, or a function to call later.`
        );
      }
      const held: unknown = own.value;
      Object.defineProperty(out, name, {
        ...own,
        value: isData(held) ? (copies.get(held) ?? copy(held, `${at}.`)) : held,
      });
    }
    return Object.freeze(out);
  };
  return copy(options, '');
}
/** Its own properties, without a read of any. The length of an array and names that are symbols are among them. */
const propertiesOf = (value: object) =>
  Reflect.ownKeys(value).map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(value, name) ?? {}] as const
  );
const isData = (value: unknown): value is object =>
  Array.isArray(value) ||
  (isPlainObject(value) &&
    !('$$typeof' in value) &&
    !propertiesOf(value).some(([, own]) => typeof own.value === 'function'));

const sameValue = (
  a: unknown,
  b: unknown,
  seen?: WeakMap<object, WeakSet<object>>
): boolean => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const tracked = seen ?? new WeakMap<object, WeakSet<object>>();
    let pairs = tracked.get(a);
    if (pairs?.has(b)) return true;
    if (!pairs) tracked.set(a, (pairs = new WeakSet()));
    pairs.add(b);
    for (let i = 0; i < a.length; i += 1) {
      if (!sameValue(a[i], b[i], tracked)) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Reflect.ownKeys(a) as string[];
    const keysB = Reflect.ownKeys(b);
    if (keysA.length !== keysB.length) return false;
    const tracked = seen ?? new WeakMap<object, WeakSet<object>>();
    let pairs = tracked.get(a);
    if (pairs?.has(b)) return true;
    if (!pairs) tracked.set(a, (pairs = new WeakSet()));
    pairs.add(b);
    for (const key of keysA) {
      if (!Object.hasOwn(b, key) || !sameValue(a[key], b[key], tracked)) {
        return false;
      }
    }
    return true;
  }
  return false;
};

const isSame = (a: Options | undefined, b: Options) =>
  Object.keys({ ...a, ...b }).every((name) => sameValue(a?.[name], b[name]));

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

const flat = (input: readonly Plugin[]): readonly PluginNode[] =>
  input.flatMap((item) => (isList(item) ? flat(item) : [item]));
/**
 * The last compilation that ended with a plugin. Callers build a new list for each editor around the same plugins, so
 * the list itself names nothing.
 */
const compilations = new WeakMap<PluginNode, CompiledPlugins>();
/**
 * Puts plugins in order and reads what they provide. Lists of the same plugins with the same options share one result,
 * so `build` keeps no state: what belongs to one editor goes into a store or a `WeakMap` by editor.
 */
export function compilePlugins(plugins: readonly Plugin[]): CompiledPlugins {
  const input = flat(plugins);
  const last = input.at(-1);
  const known = last && compilations.get(last);
  if (
    known?.input.length === input.length &&
    input.every((item, i) => item === known.input[i])
  ) {
    return known;
  }
  const compiled = compile(input);
  if (last) compilations.set(last, compiled);
  return compiled;
}
function compile(input: readonly PluginNode[]): CompiledPlugins {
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
      const merged: Options = Object.freeze({
        ...defaults.get(key),
        ...explicit.get(key),
      });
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
      const preview: Options = Object.freeze({
        ...defaults.get(key),
        ...plugin.defaultOptions,
        ...explicit.get(key),
      });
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
