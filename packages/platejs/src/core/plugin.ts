import { sameValue } from './clone';
import type {
  Command,
  CommandOverrideHandler,
  CommandPluginNode,
} from './command';
import { editOnly } from './edit-only';
import type { Editor } from './editor-types';
import type {
  Facet,
  FacetPluginNode,
  Plugin,
  PluginNode,
  Precedence,
} from './facet';
import {
  componentFacet,
  domElementSpecFacet,
  domLeafSpecFacet,
  editOnlyFacet,
  keymapFacet,
  pluginStoreFacet,
  renderStaticFacet,
  schemaFacet,
} from './facets';
import { compileKeymap, type KeymapEntry } from './keymap-compile';
import {
  BUILTIN_CMD,
  BUILTIN_PLUGIN,
  type CompiledPlugins,
  EMPTY_COMPILED_PLUGINS,
  isPlugin,
  isPluginNode,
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

const own = <T extends object>(v: T, value: string): T =>
  Object.defineProperty(v, '__ownerKey', { value });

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

const { freeze } = Object;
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
    if (!re.test(k) && !(isObj(extra) && Object.hasOwn(extra, k))) {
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
  if (typeof spec.build !== 'function') {
    failType('definePlugin requires build()');
  }
  const typedSpec = spec as unknown as PluginSpec<O>;
  const def: PluginDefinitionNode<O> = freeze({
    ...(builtin && { [BUILTIN_PLUGIN]: true }),
    [PLUGIN_NODE]: 'definition' as const,
    configure: (options: MergeConfigureOptions<O>): PluginNode => {
      if (!isPlainObj(options)) failType('.configure() requires an object');
      assertKeys(
        options,
        VALID_CFG_EXTRAS,
        'option',
        def.key,
        typedSpec.options
      );
      return freeze({
        [PLUGIN_NODE]: 'configured' as const,
        definition: def,
        key: def.key,
        options: { ...(options as Partial<O>) },
      } satisfies ConfiguredPluginNode<O>);
    },
    ...(typedSpec.options !== undefined && {
      defaultOptions: typedSpec.options,
    }),
    key: typedSpec.key,
    spec: typedSpec,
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
const sortBucket = <T>(list?: Array<Ranked<T>>): T[] =>
  list ? list.sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((e) => e[2]) : [];

const rankTable = <K, T>(src: Map<K, Array<Ranked<T>>>) => {
  const out = new Map<K, readonly T[]>();
  for (const [k, list] of src) out.set(k, freeze(sortBucket(list)));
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
    ka.every((k) => Object.hasOwn(b, k) && eq(a[k], b[k]))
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

/** Compiles a tree of plugins into precedence-ordered facet and command override tables. */
export function compilePlugins(plugins: readonly Plugin[]): CompiledPlugins {
  if (!plugins.length) return EMPTY_COMPILED_PLUGINS;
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

  const registerInto = (
    node: PluginNode,
    optsMap: Map<string, Record<PropertyKey, unknown>>,
    defsMap?: Map<string, PluginDefinitionNode<any>>,
    onCollision?: (key: string) => void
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
      onCollision?.(def.key);
      return prevDef;
    }
    const existingOpts = optsMap.get(def.key);
    if (existingOpts) {
      defsMap?.set(def.key, def);
      if (isCfg) mergeOpts(existingOpts, patch);
      const defEnabled = def.spec.options?.enabled;
      if (
        existingOpts.enabled === false &&
        defEnabled !== false &&
        (!isCfg ||
          (patch &&
            Object.hasOwn(patch, 'enabled') &&
            patch.enabled === undefined))
      ) {
        existingOpts.enabled = defEnabled ?? true;
      }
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
      for (const req of def.spec.requires ?? []) {
        walkPlugins(req, (n) => registerInto(n, optsMap, defsMap, onCollision));
      }
      const options: Record<PropertyKey, unknown> = { ...def.spec.options };
      mergeOpts(options, patch);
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
    getOrInit(map, k, () => []).push([PRECEDENCE_RANK[p] ?? 2, order, v]);
  };

  for (const plugin of plugins) {
    walkPlugins(plugin, (n) => registerInto(n, activeOpts));
  }
  const initCount = activeOpts.size;

  let passDefs!: Map<string, PluginDefinitionNode<any>>;
  let passOpts!: Map<string, Record<PropertyKey, unknown>>;
  let passCollision = '';
  let passOrder!: string[];
  let leafOwners!: Map<unknown, string>;
  let structStableStreak = 0;
  for (let pass = 0; ; pass += 1) {
    facets.clear();
    cmds.clear();
    builtinCmds.clear();
    order = 0;
    passDefs = new Map();
    passOpts = new Map();
    const built = new Set<string>();
    passOrder = [];
    passCollision = '';
    leafOwners = new Map();
    const noteCollision = (key: string) => {
      passCollision ||= key;
    };
    let currentKey: string | undefined;
    const emit = (node: PluginNode) => {
      const kind = node[PLUGIN_NODE];
      if (kind === 'facet') {
        const f = node as FacetPluginNode;
        if (f.facet === domLeafSpecFacet && currentKey) {
          leafOwners.set(f.value, currentKey);
        }
        const val =
          f.facet.name === 'platejs:dataTransferFormat' &&
          currentKey &&
          isObj(f.value)
            ? own({ ...f.value }, currentKey)
            : f.value;
        push(facets, f.facet, val, f.precedence);
      } else if (kind === 'command') {
        const c = node as CommandPluginNode;
        push(cmds, c.command, c.handler, c.precedence);
        const builtinName = (
          c.command as unknown as Record<symbol, string | undefined>
        )[BUILTIN_CMD];
        if (builtinName) builtinCmds.set(builtinName, c.command);
      } else {
        const def = registerInto(node, passOpts, passDefs, noteCollision);
        if (!def || built.has(def.key)) return;
        built.add(def.key);
        const optsForBuild =
          activeOpts.get(def.key) ?? passOpts.get(def.key) ?? {};
        if (optsForBuild.enabled === false) return;
        for (const req of def.spec.requires ?? []) walkPlugins(req, emit);
        passOrder.push(def.key);
        let cached = buildCache.get(def.key);
        if (
          !cached ||
          cached.def !== def ||
          !sameOpts(cached.opts, optsForBuild)
        ) {
          const frozen = freeze({ ...optsForBuild });
          const items = def.spec.build({ options: frozen });
          if (!Array.isArray(items)) {
            failType(`Plugin "${def.key}" build() must return an array.`);
          }
          cached = { def, items, opts: frozen };
          buildCache.set(def.key, cached);
        }
        const prevKey = currentKey;
        currentKey = def.key;
        try {
          for (const item of cached.items) walkPlugins(item, emit);
        } finally {
          currentKey = prevKey;
        }
        const { component, initialState, initialViewState, renderStatic } =
          optsForBuild;
        const type = isString(optsForBuild.type) ? optsForBuild.type : def.key;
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
            {
              options: optsForBuild,
              render: renderStatic,
              type,
            },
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
    for (const plugin of plugins) walkPlugins(plugin, emit);
    let exactConverged = true;
    let dataConverged = true;
    for (const key of built) {
      const target = passOpts.get(key);
      const cached = buildCache.get(key);
      if (target && cached && !sameOpts(cached.opts, target)) {
        exactConverged = false;
        if (!sameOpts(cached.opts, target, sameValue)) {
          dataConverged = false;
          break;
        }
      }
    }
    if (exactConverged) break;
    structStableStreak = dataConverged ? structStableStreak + 1 : 0;
    if (pass >= Math.max(initCount, passDefs.size, 1) + 2) {
      if (dataConverged && structStableStreak >= 2) break;
      failErr('Circular late plugin configuration did not converge.');
    }
    activeOpts = passOpts;
  }
  if (passCollision) failErr(`Plugin key collision "${passCollision}".`);
  const disabledPluginKeys: string[] = [];
  const activeKeySet = new Set<string>();
  const pluginOptions = new Map<string, Readonly<Record<string, unknown>>>();
  for (const [key] of passDefs) {
    const opts = passOpts.get(key) ?? {};
    if (opts.enabled === false) {
      if (key === 'debug' || key === 'html') {
        failType(`Cannot disable required plugin ${key}`);
      }
      disabledPluginKeys.push(key);
    } else {
      activeKeySet.add(key);
      pluginOptions.set(key, freeze({ ...opts }));
    }
  }
  for (const [key, def] of passDefs) {
    if (!activeKeySet.has(key)) continue;
    for (const req of def.spec.requires ?? []) {
      walkPlugins(req, (n) => {
        const rk = (n as { readonly key?: string }).key;
        if (rk && !activeKeySet.has(rk)) {
          failErr(`Plugin "${key}" requires disabled plugin "${rk}".`);
        }
      });
    }
    for (const c of def.spec.conflicts ?? []) {
      if (activeKeySet.has(c.key)) {
        failErr(`Plugin "${key}" conflicts with "${c.key}".`);
      }
    }
  }

  const editOnlyMap = editOnlyFacet.combine(
    sortBucket(facets.get(editOnlyFacet)) as readonly any[]
  );
  const rawLeafSpecs = facets.get(domLeafSpecFacet);
  if (rawLeafSpecs) {
    for (let i = 0; i < rawLeafSpecs.length; i += 1) {
      const [rank, idx, rawFn] = rawLeafSpecs[i];
      const ownerKey = leafOwners.get(rawFn);
      if (!ownerKey || !isFn(rawFn)) continue;
      rawLeafSpecs[i] = [
        rank,
        idx,
        own((m: Record<string, unknown>, t: any, p: any, ro?: boolean) => {
          if (ro && editOnly(editOnlyMap, ownerKey, 'render')) return {};
          const r = (rawFn as (...a: any[]) => any)(m, t, p, ro);
          return r?.tags?.length === 0 && (m[ownerKey] ?? false) !== false
            ? {
                ...r,
                className: `editor-${ownerKey} ${r.className ?? ''}`.trim(),
              }
            : r;
        }, ownerKey),
      ];
    }
  }
  const compEntries = sortBucket(facets.get(componentFacet)) as ReadonlyArray<{
    readonly component: unknown;
    readonly pluginKey: string;
    readonly type: string;
  }>;
  if (compEntries.length) {
    const elementTypes = new Set<string>(['paragraph', 'p']);
    const keyToElType = new Map<string, string>();
    const addType = (pk: unknown, nt: unknown) => {
      if (isString(pk)) elementTypes.add(pk);
      if (isString(nt)) {
        elementTypes.add(nt);
        if (isString(pk) && pk !== nt) keyToElType.set(pk, nt);
      }
    };
    const empty = () => ({});
    for (const s of sortBucket(facets.get(schemaFacet)) as ReadonlyArray<
      Record<string, any>
    >) {
      if (s.kind === 'node') {
        addType(s.pluginKey, s.node?.type);
      } else if (s.kind === 'raw') {
        let raw: Record<string, unknown> | undefined;
        try {
          raw = isFn(s.schema)
            ? s.schema({
                plugins: { blockContent: empty, inlineContent: empty },
                targetElementTypes: [],
              })
            : s.schema;
        } catch {
          // Schema builders can require runtime plugin options not available during static inspection.
        }
        if (isObj(raw?.element)) addType(s.pluginKey, raw.element.type);
        if (isObj(raw?.nodes)) {
          for (const k of Object.keys(raw.nodes)) elementTypes.add(k);
        }
      }
    }
    const existingElSpecs = domElementSpecFacet.combine(
      sortBucket(facets.get(domElementSpecFacet)) as readonly any[]
    );
    for (const k of existingElSpecs.keys()) elementTypes.add(k);

    const lastByType = new Map<string, (typeof compEntries)[number]>();
    for (const c of compEntries) {
      const type =
        c.type === c.pluginKey
          ? (keyToElType.get(c.pluginKey) ?? c.type)
          : c.type;
      const entry = type === c.type ? c : { ...c, type };
      if (entry !== c) push(facets, componentFacet, entry);
      lastByType.set(type, entry);
    }
    for (const { component, pluginKey, type } of lastByType.values()) {
      const tag = isString(component) ? component : undefined;
      let compDom: ((ctx: any) => any) | null = null;
      for (
        let cur: any = component, i = 0;
        i < 4 && (isFn(cur) || isObj(cur));
        i += 1
      ) {
        if ('domSpec' in cur) {
          compDom = isFn(cur.domSpec) ? cur.domSpec : null;
          break;
        }
        cur = (cur as Rec).type ?? (cur as Rec).render;
      }
      if (!tag && !compDom) continue;
      if (!elementTypes.has(type) && !elementTypes.has(pluginKey)) {
        push(
          facets,
          domLeafSpecFacet,
          own(
            (
              m: Record<string, unknown>,
              leaf: any,
              path: any,
              ro?: boolean
            ) => {
              if (
                (m[pluginKey] ?? false) === false ||
                (ro && editOnly(editOnlyMap, pluginKey, 'render'))
              ) {
                return {};
              }
              const r = compDom?.({ leaf, marks: m, path, text: leaf });
              return isObj(r) ? r : tag ? { tags: [tag] } : {};
            },
            pluginKey
          )
        );
      } else {
        const fb = existingElSpecs.get(type);
        push(facets, domElementSpecFacet, {
          renderer: compDom
            ? (el: any, path: any) => {
                const r = compDom({ element: el, path });
                return isObj(r) && isString(r.tag)
                  ? r
                  : (fb?.(el, path) ?? { tag: tag ?? 'div' });
              }
            : () => ({ tag: tag ?? 'div' }),
          type,
        });
      }
    }
  }

  const facetValues = rankTable(facets);
  const cache = new Map<object, unknown>();
  const compiled: CompiledPlugins = freeze({
    ...(builtinCmds.size && { builtinCommands: builtinCmds }),
    commandOverrides: rankTable(cmds),
    ...(disabledPluginKeys.length && {
      disabledPluginKeys: freeze(disabledPluginKeys),
    }),
    facetValues,
    getFacet: <Out>(token: {
      readonly combine: (values: readonly any[]) => Out;
    }) =>
      getOrInit(cache, token, () => {
        const vals = facetValues.get(token as Facet<any, any>) ?? [];
        return (token as unknown) === keymapFacet
          ? compileKeymap(vals as readonly KeymapEntry[])
          : token.combine(vals);
      }) as Out,
    pluginDefs: passDefs,
    pluginKeys: activeKeySet,
    pluginOptions,
    pluginOrder: freeze(passOrder),
    rawPlugins: freeze(plugins.slice()),
  });
  for (const [token, values] of facetValues) token.validate?.(values, compiled);
  if (facetValues.has(keymapFacet)) compiled.getFacet(keymapFacet);
  return compiled;
}

/** Replaces the active plugins on `editor`, recompiling all facets and command overrides. */
export function setPlugins(editor: Editor, plugins: readonly Plugin[]): void {
  const compiled = compilePlugins(plugins);
  (
    editor as unknown as Record<
      symbol,
      ((next: CompiledPlugins) => void) | undefined
    >
  )[SET_PLUGINS_SYMBOL]?.(compiled);
}
