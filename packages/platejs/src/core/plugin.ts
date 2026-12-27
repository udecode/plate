import { sameValue } from './clone';
import type {
  Command,
  CommandOverrideHandler,
  CommandPluginNode,
} from './command';
import type { Editor } from './editor-types';
import {
  type Facet,
  type FacetPluginNode,
  getFacetSlotCount,
  type Plugin,
  type PluginNode,
  type Precedence,
} from './facet';
import {
  componentFacet,
  keymapFacet,
  pluginStoreFacet,
  renderStaticFacet,
} from './facets';
import { compileKeymap, type KeymapEntry } from './keymap-compile';
import {
  BUILTIN_CMD,
  BUILTIN_PLUGIN,
  type CompiledPlugins,
  EMPTY_COMPILED_PLUGINS,
  isPlugin,
  isPluginNode,
  own,
  PLUGIN_NODE,
  PRECEDENCE_RANK,
  SET_PLUGINS_SYMBOL,
} from './plugin-core';
import {
  failErr,
  failType,
  getOrInit,
  isFunction as isFn,
  isObj,
  isString,
} from './plugin-utils';
import { isPlainRecord } from './step-validate';

export { type CompiledPlugins, isPlugin };

type StatePatch<S> = Partial<S> | ((options?: any) => Partial<S>);
type DefState<O> = [0] extends [1 & O] ? any : Record<string, unknown>;
type Rec = Record<string, unknown>;

interface PluginConfigureExtras<S = Rec, V = Rec> {
  readonly component?: unknown;
  readonly enabled?: boolean;
  readonly initialState?: StatePatch<S>;
  readonly initialViewState?: StatePatch<V>;
  readonly renderStatic?: (
    node: any,
    childrenHtml: string,
    options?: any
  ) => string;
}

type MergeConfigureOptions<O extends object, S = Rec, V = Rec> = [
  O[keyof O],
] extends [never]
  ? PluginConfigureExtras<S, V>
  : Partial<O> &
      Pick<
        PluginConfigureExtras<S, V>,
        Exclude<keyof PluginConfigureExtras<S, V>, keyof O>
      >;

/** Handle returned by `definePlugin`, exposing its key, default options, and `.configure(partial)`. */
export interface PluginHandle<
  O extends object = Record<string, never>,
  S = DefState<O>,
  V = DefState<O>,
> extends PluginNode {
  readonly __storeState?: S;
  readonly __storeViewState?: V;
  readonly configure: (options: MergeConfigureOptions<O, S, V>) => PluginNode;
  readonly defaultOptions?: O;
  readonly key: string;
}

type ExtractBuildSchema<B extends readonly Plugin[]> = B[number] extends infer P
  ? P extends { readonly __schemaContribution?: infer S }
    ? NonNullable<S>
    : never
  : never;

type ExtractBuildStore<
  B extends readonly Plugin[],
  K extends '__storeState' | '__storeViewState',
> = [
  Extract<
    B[number] extends infer P
      ? P extends Partial<Record<K, infer S>>
        ? Exclude<S, undefined>
        : never
      : never,
    object
  >,
] extends [infer S extends object]
  ? [S] extends [never]
    ? Rec
    : S
  : Rec;

/** Specification passed to `definePlugin`. */
export interface PluginSpec<
  O extends object = Record<string, never>,
  TKey extends string = string,
  TBuild extends readonly Plugin[] = readonly Plugin[],
  TRequires extends readonly Plugin[] = readonly Plugin[],
> {
  readonly build: (ctx: { readonly options: O }) => TBuild;
  readonly conflicts?: ReadonlyArray<PluginHandle<any>>;
  readonly key: TKey;
  readonly options?: O;
  readonly requires?: TRequires;
}

interface PluginDefinitionNode<
  O extends object = Record<string, never>,
> extends PluginHandle<O> {
  readonly [PLUGIN_NODE]: 'definition';
  readonly spec: PluginSpec<O>;
}

interface ConfiguredPluginNode<
  O extends object = Record<string, never>,
> extends PluginNode {
  readonly [PLUGIN_NODE]: 'configured';
  readonly definition: PluginDefinitionNode<O>;
  readonly options: Partial<O>;
}

const { freeze, hasOwn } = Object;
const UNSET = Symbol('platejs.facetSlotUnset');
const EMPTY_ARR: readonly never[] =
  /*#__PURE__*/
  freeze([]);
const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  isPlainRecord(v) && !Object.getOwnPropertySymbols(v).length;
const VALID_SPEC_KEYS = /^(?:build|conflicts|key|options|requires)$/;
const VALID_CFG_EXTRAS =
  /^(?:component|enabled|initialState|initialViewState|renderStatic|type)$/;

const assertKeys = (
  obj: Record<string, unknown>,
  re: RegExp,
  kind: string,
  owner: string,
  extra?: unknown
) => {
  for (const k of Object.keys(obj)) {
    if (!re.test(k) && !(isObj(extra) && hasOwn(extra, k))) {
      failType(`Unknown ${kind} "${k}" for "${owner}"`);
    }
  }
};

function createPluginDef<O extends object>(
  spec: PluginSpec<O, any, any, any>,
  builtin?: boolean
): PluginDefinitionNode<O> {
  if (!isPlainObj(spec) || !isString(spec.key) || !spec.key) {
    failType('definePlugin requires key');
  }
  assertKeys(spec, VALID_SPEC_KEYS, 'plugin spec key (use build())', spec.key);
  if (!isFn(spec.build)) failType('definePlugin requires build()');
  const s = spec as unknown as PluginSpec<O>;
  const def: PluginDefinitionNode<O> = freeze({
    ...(builtin && { [BUILTIN_PLUGIN]: true }),
    [PLUGIN_NODE]: 'definition' as const,
    configure: (options: MergeConfigureOptions<O>): PluginNode => {
      if (!isPlainObj(options)) failType('.configure() requires an object');
      assertKeys(options, VALID_CFG_EXTRAS, 'option', def.key, s.options);
      return freeze({
        [PLUGIN_NODE]: 'configured' as const,
        definition: def,
        key: def.key,
        options: { ...(options as Partial<O>) },
      } satisfies ConfiguredPluginNode<O>);
    },
    ...(s.options !== undefined && { defaultOptions: s.options }),
    key: s.key,
    spec: s,
  });
  return def;
}

/** Defines a configurable, composable plugin with optional `requires` and `conflicts`. */
export function definePlugin<
  O extends object = Record<string, never>,
  const TKey extends string = string,
  const TBuild extends readonly Plugin[] = readonly Plugin[],
  const TRequires extends readonly Plugin[] = readonly Plugin[],
>(
  spec: PluginSpec<O, TKey, TBuild, TRequires>
): PluginNode &
  PluginHandle<
    O,
    ExtractBuildStore<TBuild, '__storeState'>,
    ExtractBuildStore<TBuild, '__storeViewState'>
  > &
  ([ExtractBuildSchema<TBuild>] extends [never]
    ? readonly Plugin[] extends TRequires
      ? unknown
      : {
          readonly __pluginConfig?: {
            readonly key: TKey;
            readonly requires: TRequires;
          };
        }
    : {
        readonly __pluginConfig?: {
          readonly key: TKey;
          readonly requires: TRequires;
          readonly schema: ExtractBuildSchema<TBuild>;
        };
      }) {
  return createPluginDef(spec) as any;
}

/** @internal Defines a first-party built-in plugin recognized by migration metadata lookup. */
export const defineBuiltinPlugin: typeof definePlugin = (spec) =>
  createPluginDef(spec, true) as any;

type Ranked<T> = readonly [number, number, T];
const rankTable = <K, T>(src: Map<K, Array<Ranked<T>>>) => {
  const out = new Map<K, readonly T[]>();
  for (const [k, list] of src) {
    out.set(
      k,
      freeze(list.sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((e) => e[2]))
    );
  }
  return out;
};

const sameOpts = (
  a: Record<PropertyKey, unknown>,
  b: Record<PropertyKey, unknown>,
  eq: (x: unknown, y: unknown) => boolean = Object.is
): boolean => {
  const ka = Reflect.ownKeys(a);
  return (
    ka.length === Reflect.ownKeys(b).length &&
    ka.every((k) => hasOwn(b, k) && eq(a[k], b[k]))
  );
};

const walkPlugins = (item: Plugin, fn: (n: PluginNode) => void) => {
  if (Array.isArray(item)) for (const x of item) walkPlugins(x, fn);
  else if (isPluginNode(item)) fn(item);
  else if (item != null && (item as unknown) !== false) {
    failType('Expected a plugin.');
  }
};

const mergeOpts = (
  dst: Record<PropertyKey, unknown>,
  src?: Record<PropertyKey, unknown>
) => {
  if (!src) return;
  for (const k of Reflect.ownKeys(src)) {
    const v = src[k];
    if (v !== undefined) {
      dst[k] =
        (k === 'initialState' || k === 'initialViewState') &&
        isPlainObj(dst[k]) &&
        isPlainObj(v)
          ? { ...dst[k], ...v }
          : v;
    }
  }
};

/** @internal Compiles a plugin tree with fallback default plugins installed only when unclaimed. */
export function compilePluginsInternal(
  plugins: readonly Plugin[],
  defaults: readonly Plugin[] = EMPTY_ARR
): CompiledPlugins {
  if (!plugins.length && !defaults.length) return EMPTY_COMPILED_PLUGINS;
  let activeOpts = new Map<string, Record<PropertyKey, unknown>>();
  const buildCache = new Map<
    string,
    {
      readonly def: PluginDefinitionNode<any>;
      readonly items: readonly Plugin[];
      readonly opts: Record<PropertyKey, unknown>;
    }
  >();
  const visiting: string[] = [];
  const facets = new Map<Facet<any, any>, Array<Ranked<unknown>>>();
  const cmds = new Map<
    Command<any, any>,
    Array<Ranked<CommandOverrideHandler<any, any>>>
  >();
  const builtinCmds = new Map<string, Command<any, any>>();
  let order = 0;

  const reg = (
    node: PluginNode,
    optsMap: Map<string, Record<PropertyKey, unknown>>,
    defsMap?: Map<string, PluginDefinitionNode<any>>,
    onCol?: (key: string) => void
  ): PluginDefinitionNode<any> | null => {
    const kind = node[PLUGIN_NODE];
    if (kind !== 'definition' && kind !== 'configured') return null;
    const isCfg = kind === 'configured';
    const def = isCfg
      ? (node as ConfiguredPluginNode<any>).definition
      : (node as PluginDefinitionNode<any>);
    const patch = isCfg
      ? (node as ConfiguredPluginNode<any>).options
      : undefined;
    const prevDef = defsMap?.get(def.key);
    if (prevDef && prevDef !== def) {
      onCol?.(def.key);
      return prevDef;
    }
    const regReqs = () => {
      for (const req of def.spec.requires ?? EMPTY_ARR) {
        walkPlugins(req, (n) => reg(n, optsMap, defsMap, onCol));
      }
    };
    const existing = optsMap.get(def.key);
    if (existing) {
      const wasOff = existing.enabled === false;
      defsMap?.set(def.key, def);
      if (isCfg) mergeOpts(existing, patch);
      const de = def.spec.options?.enabled;
      if (
        existing.enabled === false &&
        de !== false &&
        (!isCfg ||
          (patch && hasOwn(patch, 'enabled') && patch.enabled === undefined))
      ) {
        existing.enabled = de ?? true;
      }
      if (wasOff && existing.enabled !== false) regReqs();
      return def;
    }
    const ci = visiting.indexOf(def.key);
    if (ci !== -1) {
      failErr(
        `Circular plugin dependency: ${[...visiting.slice(ci), def.key].join(' -> ')}`
      );
    }
    visiting.push(def.key);
    try {
      const options: Record<PropertyKey, unknown> = { ...def.spec.options };
      mergeOpts(options, patch);
      if (
        options.enabled !== false &&
        (optsMap === activeOpts || activeOpts.get(def.key)?.enabled !== false)
      ) {
        regReqs();
      }
      defsMap?.set(def.key, def);
      optsMap.set(def.key, options);
    } finally {
      visiting.pop();
    }
    return def;
  };

  const push = <K, V>(
    map: Map<K, Array<Ranked<V>>>,
    k: K,
    v: V,
    p: Precedence = 'default'
  ) => {
    order += 1;
    return getOrInit(map, k, () => []).push([
      PRECEDENCE_RANK[p] ?? 2,
      order,
      v,
    ]);
  };

  for (const p of plugins) walkPlugins(p, (n) => reg(n, activeOpts));
  const initCount = activeOpts.size;

  let passDefs!: Map<string, PluginDefinitionNode<any>>;
  let passOpts!: Map<string, Record<PropertyKey, unknown>>;
  let passCol = '';
  let passOrder!: string[];
  let applied: readonly Plugin[] = EMPTY_ARR;
  let streak = 0;

  for (let pass = 0; ; pass += 1) {
    facets.clear();
    cmds.clear();
    builtinCmds.clear();
    order = 0;
    passDefs = new Map();
    passOpts = new Map();
    const built = new Set<string>();
    passOrder = [];
    passCol = '';
    let curKey: string | undefined;

    const emit = (node: PluginNode) => {
      const kind = node[PLUGIN_NODE];
      if (kind === 'facet') {
        const f = node as FacetPluginNode;
        const val =
          f.facet.name === 'platejs:dataTransferFormat' &&
          curKey &&
          isObj(f.value)
            ? own({ ...f.value }, curKey)
            : f.facet.name === 'platejs:domLeafSpec' && curKey && isFn(f.value)
              ? own(
                  (...a: any[]) =>
                    (f.value as (...args: any[]) => unknown)(...a),
                  curKey
                )
              : f.value;
        push(facets, f.facet, val, f.precedence);
      } else if (kind === 'command') {
        const c = node as CommandPluginNode;
        push(cmds, c.command, c.handler, c.precedence);
        const bn = (c.command as unknown as Record<symbol, string | undefined>)[
          BUILTIN_CMD
        ];
        if (bn) builtinCmds.set(bn, c.command);
      } else {
        const def = reg(node, passOpts, passDefs, (k) => {
          passCol ||= k;
        });
        if (!def || built.has(def.key)) return;
        built.add(def.key);
        const opts = activeOpts.get(def.key) ?? passOpts.get(def.key) ?? {};
        if (opts.enabled === false) return;
        for (const req of def.spec.requires ?? EMPTY_ARR) {
          walkPlugins(req, emit);
        }
        passOrder.push(def.key);
        let cached = buildCache.get(def.key);
        if (!cached || cached.def !== def || !sameOpts(cached.opts, opts)) {
          const frozen = freeze({ ...opts });
          const items = def.spec.build({ options: frozen });
          if (!Array.isArray(items)) {
            failType(`Plugin "${def.key}" build() must return an array.`);
          }
          cached = { def, items, opts: frozen };
          buildCache.set(def.key, cached);
        }
        const prevKey = curKey;
        curKey = def.key;
        try {
          for (const item of cached.items) walkPlugins(item, emit);
        } finally {
          curKey = prevKey;
        }
        const { component, initialState, initialViewState, renderStatic } =
          opts;
        const type = isString(opts.type) ? opts.type : def.key;
        if (component != null) {
          push(
            facets,
            componentFacet,
            { component, pluginKey: def.key, type },
            'low'
          );
        }
        if (isFn(renderStatic)) {
          push(
            facets,
            renderStaticFacet,
            { options: opts, render: renderStatic, type },
            'low'
          );
        }
        if (initialState !== undefined || initialViewState !== undefined) {
          push(
            facets,
            pluginStoreFacet,
            {
              ...(initialState !== undefined && { initialState }),
              ...(initialViewState !== undefined && { initialViewState }),
              key: def.key,
            },
            'low'
          );
        }
      }
    };

    for (const p of plugins) walkPlugins(p, emit);
    applied = defaults.length
      ? defaults.filter((d) => !passDefs.has((d as { key?: string }).key ?? ''))
      : EMPTY_ARR;
    for (const d of applied) walkPlugins(d, emit);
    let exact = true;
    let data = true;
    for (const key of built) {
      const tgt = passOpts.get(key);
      const c = buildCache.get(key);
      if (tgt && c && !sameOpts(c.opts, tgt)) {
        exact = false;
        if (!sameOpts(c.opts, tgt, sameValue)) {
          data = false;
          break;
        }
      }
    }
    if (exact) break;
    streak = data ? streak + 1 : 0;
    if (pass >= Math.max(initCount, passDefs.size, 1) + 2) {
      if (data && streak >= 2) break;
      failErr('Circular late plugin configuration did not converge.');
    }
    activeOpts = passOpts;
  }

  if (passCol) failErr(`Plugin key collision "${passCol}".`);
  const disabled: string[] = [];
  const activeKeys = new Set<string>();
  const pluginOptions = new Map<string, Readonly<Record<string, unknown>>>();
  for (const [key] of passDefs) {
    const opts = passOpts.get(key) ?? {};
    if (opts.enabled === false) {
      if (key === 'debug' || key === 'html') {
        failType(`Cannot disable required plugin ${key}`);
      }
      disabled.push(key);
    } else {
      activeKeys.add(key);
      pluginOptions.set(key, freeze({ ...opts }));
    }
  }
  for (const [key, def] of passDefs) {
    if (!activeKeys.has(key)) continue;
    for (const req of def.spec.requires ?? EMPTY_ARR) {
      walkPlugins(req, (n) => {
        const rk = (n as { readonly key?: string }).key;
        if (rk && !activeKeys.has(rk)) {
          failErr(`Plugin "${key}" requires disabled plugin "${rk}".`);
        }
      });
    }
    for (const c of def.spec.conflicts ?? EMPTY_ARR) {
      if (activeKeys.has(c.key)) {
        failErr(`Plugin "${key}" conflicts with "${c.key}".`);
      }
    }
  }

  const facetValues = rankTable(facets);
  const slots = new Array<unknown>(getFacetSlotCount()).fill(UNSET);
  let extraCache: Map<object, unknown> | undefined;

  const compiled: CompiledPlugins = freeze({
    ...(builtinCmds.size && { builtinCommands: builtinCmds }),
    commandOverrides: rankTable(cmds),
    ...(disabled.length && { disabledPluginKeys: freeze(disabled) }),
    facetValues,
    getFacet: <Out>(token: {
      readonly combine: (
        values: readonly any[],
        compiled?: CompiledPlugins
      ) => Out;
      readonly id?: number;
    }) => {
      const { id } = token;
      const run = () => {
        const vals = facetValues.get(token as Facet<any, any>) ?? EMPTY_ARR;
        return (token as unknown) === keymapFacet
          ? compileKeymap(vals as readonly KeymapEntry[])
          : token.combine(vals, compiled);
      };
      if (id !== undefined) {
        return id < slots.length && slots[id] !== UNSET
          ? (slots[id] as Out)
          : ((slots[id] = run()) as Out);
      }
      return getOrInit((extraCache ??= new Map()), token, run) as Out;
    },
    pluginDefs: passDefs,
    pluginKeys: activeKeys,
    pluginOptions,
    pluginOrder: freeze(passOrder),
    rawPlugins: freeze(
      applied.length ? [...plugins, ...applied] : plugins.slice()
    ),
  });
  if (facetValues.has(keymapFacet)) compiled.getFacet(keymapFacet);
  for (const [token, values] of facetValues) token.validate?.(values, compiled);
  return compiled;
}

/** Compiles a tree of plugins into precedence-ordered flat-slot facet and command tables. */
export function compilePlugins(plugins: readonly Plugin[]): CompiledPlugins {
  return compilePluginsInternal(plugins);
}

/** Replaces the active plugins on `editor`, recompiling all facets and command overrides. */
export function setPlugins(editor: Editor, plugins: readonly Plugin[]): void {
  (
    editor as unknown as Record<
      symbol,
      ((next: CompiledPlugins) => void) | undefined
    >
  )[SET_PLUGINS_SYMBOL]?.(compilePlugins(plugins));
}
