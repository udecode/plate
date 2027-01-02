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
import { recall } from './recall';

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
  if (!spec.key) throw new TypeError('Missing plugin key');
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
export const isPlainObject = (
  value: unknown
): value is Record<string, unknown> => {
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
    for (const name of Reflect.ownKeys(value)) {
      const own = Object.getOwnPropertyDescriptor(value, name) ?? {};
      const at = `${path}${String(name)}`;
      if (!('value' in own)) {
        throw new TypeError(`Option "${at}" of plugin "${plugin}" is a getter`);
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
const isData = (value: unknown): value is object =>
  Array.isArray(value) ||
  (isPlainObject(value) &&
    !('$$typeof' in value) &&
    !Reflect.ownKeys(value).some(
      (k) =>
        typeof Object.getOwnPropertyDescriptor(value, k)?.value === 'function'
    ));

/** `seen` holds the pairs that are being compared, since options can hold themselves. */
const sameValue = (
  a: unknown,
  b: unknown,
  seen = new WeakMap<object, WeakSet<object>>()
): boolean => {
  if (Object.is(a, b)) return true;
  if (
    !(Array.isArray(a) && Array.isArray(b)) &&
    !(isPlainObject(a) && isPlainObject(b))
  ) {
    return false;
  }
  const pairs = recall(seen, a, () => new WeakSet());
  if (pairs.has(b)) return true;
  pairs.add(b);
  // The length of an array is one of its names.
  const names = Reflect.ownKeys(a);
  return (
    names.length === Reflect.ownKeys(b).length &&
    names.every(
      (name) =>
        Object.hasOwn(b, name) &&
        sameValue(Reflect.get(a, name), Reflect.get(b, name), seen)
    )
  );
};

const isSame = (a: Options | undefined, b: Options) =>
  Object.keys({ ...a, ...b }).every((name) => sameValue(a?.[name], b[name]));

const unwrapPlugin = (node: DefinitionNode | ConfiguredNode): PluginHandle =>
  (node.kind === 'configured' ? node.plugin : node) as PluginHandle;

/** A plugin is made after all that it needs, so no chain of them comes back to its start. */
const extendsPlugin = (child: PluginHandle, ancestor: PluginHandle): boolean =>
  child.requires.some((needed) => {
    const target = unwrapPlugin(needed);
    return target === ancestor || extendsPlugin(target, ancestor);
  });

const compilations =
  /*#__PURE__*/
  new WeakMap<PluginNode, readonly CompiledPlugins[]>();
const KEPT = 8;
/**
 * Puts plugins in order and reads what they provide. Lists of the same plugins with the same options share one result,
 * so `build` keeps no state: what belongs to one editor goes into a store or a `WeakMap` by editor.
 */
export function compilePlugins(plugins: readonly Plugin[]): CompiledPlugins {
  const input = (plugins as readonly unknown[]).flat(
    Infinity
  ) as readonly PluginNode[];
  const last = input.at(-1);
  const kept = (last && compilations.get(last)) ?? [];
  const known = kept.find(
    (one) =>
      one.input.length === input.length &&
      input.every((item, i) => item === one.input[i])
  );
  if (known) return known;
  const compiled = compile(input);
  if (last) compilations.set(last, [compiled, ...kept.slice(0, KEPT - 1)]);
  return compiled;
}
function compile(input: readonly PluginNode[]): CompiledPlugins {
  /** One walk over all plugins. A plugin can configure one before it, so its options come from the walk before. */
  const walk = (settled: ReadonlyMap<string, Options>) => {
    const plugins = new Map<string, Set<PluginHandle>>();
    const defaults = new Map<string, Options>();
    const explicit = new Map<string, Record<string, unknown>>();
    const options = new Map<string, Options>();
    const facets = new Map<unknown, FacetNode[]>();
    const keys = new Set<string>();
    /** What this walk took for the options of a plugin each time that it asked for them. */
    const taken: Array<readonly [key: string, options: Options]> = [];
    /** Writes down the options of a plugin as they are so far, and returns the ones that it is built with. */
    const settle = (key: string, own?: object): Options => {
      const merged: Options = Object.freeze({
        ...defaults.get(key),
        ...own,
        ...explicit.get(key),
      });
      options.set(key, merged);
      const now = settled.get(key) ?? merged;
      taken.push([key, now]);
      return now;
    };
    const visit = (item: Plugin): void => {
      if (isList(item)) {
        item.forEach(visit);
        return;
      }
      if (item.kind === 'facet') {
        const { brings } = item.facet;
        if (brings && !facets.has(item.facet)) visit(brings());
        recall(facets, item.facet, () => []).push(item);
        return;
      }
      const isConfigured = item.kind === 'configured';
      const plugin = unwrapPlugin(item);
      const { key } = plugin;
      const family = recall(plugins, key, () => new Set());
      for (const known of family) {
        if (
          known !== plugin &&
          !extendsPlugin(plugin, known) &&
          !extendsPlugin(known, plugin)
        ) {
          throw new Error(`Two plugins use the key "${key}"`);
        }
      }
      if (isConfigured) {
        const overrides = recall(explicit, key, () => ({}));
        for (const [name, value] of Object.entries(item.options)) {
          if (value !== undefined) overrides[name] = value;
        }
      }
      if (family.has(plugin)) {
        settle(key);
        return;
      }
      family.add(plugin);
      const { defaultOptions } = plugin;
      if (settle(key, defaultOptions).enabled === false) return;
      plugin.requires.forEach(visit);
      defaults.set(key, { ...defaults.get(key), ...defaultOptions });
      const now = settle(key);
      if (now.enabled === false) return;
      keys.add(key);
      plugin.build({ options: now }).forEach(visit);
    };
    input.forEach(visit);
    return { plugins, options, facets, keys, taken };
  };

  let settled: ReadonlyMap<string, Options> = new Map();
  let pass = walk(settled);
  const isSettled = () =>
    pass.taken.every(([key, was]) => isSame(was, pass.options.get(key) ?? {}));
  for (let count = 0; !isSettled(); count += 1) {
    if (count > pass.options.size + 1) {
      throw new Error('Plugin options cycle');
    }
    settled = pass.options;
    pass = walk(settled);
  }
  const { plugins, options, facets, keys } = pass;
  for (const key of keys) {
    for (const handle of plugins.get(key) ?? []) {
      for (const needed of handle.requires) {
        if (!keys.has(needed.key)) {
          throw new Error(`Plugin "${key}" needs "${needed.key}"`);
        }
      }
    }
  }
  const values = new Map<unknown, unknown>();
  const compiled: CompiledPlugins = {
    input,
    keys,
    options,
    getFacet: <In, Out>(token: Facet<In, Out>) =>
      recall(values, token, () => {
        const list = ORDER.flatMap((name) =>
          (facets.get(token) ?? []).filter((node) => node.precedence === name)
        ).map(({ value }) => value as In);
        return token.combine([...new Set(list)], compiled);
      }) as Out,
  };
  return compiled;
}
const isList = (item: Plugin): item is readonly Plugin[] => Array.isArray(item);

/** Drops plugins in `excluded` and any plugin that transitively requires one. */
export function omitPlugins(
  plugins: readonly Plugin[],
  excluded: ReadonlySet<string>
): readonly Plugin[] {
  const isDropped = (plugin: PluginNode): boolean => {
    if (plugin.kind === 'facet') return false;
    const def = unwrapPlugin(plugin);
    return excluded.has(def.key) || def.requires.some(isDropped);
  };
  const walk = (items: readonly Plugin[]): readonly Plugin[] =>
    items.flatMap((item): readonly Plugin[] =>
      isList(item) ? walk(item) : isDropped(item) ? [] : [item]
    );
  return walk(plugins);
}
