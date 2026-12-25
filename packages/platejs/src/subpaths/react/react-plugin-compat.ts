import type { ComponentType, ReactNode } from 'react';

import {
  componentFacet,
  decorationFacet,
  domElementSpecFacet,
  domEventFacet,
  editingRuleFacet,
  editOnlyFacet,
  type Facet,
  injectFacet,
  inputRuleFacet,
  keymap,
  lifecycleFacet,
  type Plugin,
  type PluginHandle,
  type PluginShortcutBinding,
  pluginStoreFacet,
  provide,
  renderStaticFacet,
  slotFacet,
} from '../../core';
import { isFunction as isFn, isObj, isString } from '../../core/plugin-utils';
import { words } from '../../core/render-values';
import { registryWidgetAdapter } from '../node-view/react';
import { wrapViewAttributes } from './attributes';
import { type ContentRuntime, registerDefaultRegistry } from './dom-state';
import type {
  EditableSiblingProps,
  RenderNodeWrapper,
  RenderNodeWrapperDescriptor,
  WrapContentProps,
  WrapRootProps,
} from './elements';
import { ScopedEditorRoot } from './provider';
import {
  reactContentRuntimeFacet,
  type ReactRenderEntry,
  reactRenderFacet,
} from './react-facets';
import type { NodeComponent } from './types';

function getRegistryStage(): import('../../react').PlateViewStage {
  const holder = getRegistryStage as {
    stage?: import('../../react').PlateViewStage;
  };
  return (holder.stage ??= registryWidgetAdapter());
}

function specNeedsRegistry(spec: unknown): boolean {
  if (!isObj(spec)) return false;
  const r = isObj(spec.render) ? spec.render : undefined;
  const s = isObj(spec.slots) ? spec.slots : undefined;
  const inj = isObj(spec.inject) ? spec.inject : undefined;
  return Boolean(
    ('component' in spec && spec.component != null) ||
    (r && (r.mark != null || r.attributes != null)) ||
    (s && (s.wrapNode != null || s.wrapNodeChildren != null)) ||
    (inj &&
      (inj.nodeProps != null || inj.isLeaf === true || inj.isElement === true))
  );
}

function mergeRuntime(
  prev: ContentRuntime | undefined,
  spec: unknown
): ContentRuntime {
  const needReg = !prev?.registry && specNeedsRegistry(spec);
  const needAttr =
    !prev?.wrapAttributes &&
    isObj(spec) &&
    isObj(spec.render) &&
    spec.render.useViewElementAttributes != null;
  const needRoot = !prev?.Root;
  return !prev || needReg || needAttr || needRoot
    ? {
        ...prev,
        ...(needReg && { registry: getRegistryStage() }),
        ...(needRoot && { Root: ScopedEditorRoot }),
        ...(needAttr && { wrapAttributes: wrapViewAttributes }),
      }
    : prev;
}

/** Rule entry accepted on a React plugin config. */
export type ReactPluginRuleEntry = Readonly<Record<string, unknown>>;

type StateInit<S = Record<string, unknown>> =
  | Partial<S>
  | ((options?: any) => Partial<S>);

/** Named React plugin config fields (without index signature) for safe intersection with base options. */
export interface ReactPluginConfigOptions<
  TOptions = Record<string, never>,
  TState = Record<string, unknown>,
  TViewState = Record<string, unknown>,
> {
  readonly component?: NodeComponent | ComponentType<any> | null;
  readonly decorate?: unknown;
  readonly editOnly?: boolean | Readonly<Record<string, boolean>>;
  readonly enabled?: boolean;
  readonly extra?: readonly Plugin[];
  readonly initialState?: StateInit<TState>;
  readonly initialViewState?: StateInit<TViewState>;
  readonly inject?: Readonly<Record<string, unknown>>;
  readonly inputRules?: readonly any[];
  readonly lifecycle?: (ctx: { readonly editor: any }) => void | (() => void);
  readonly on?: Readonly<Record<string, unknown>>;
  readonly options?: Partial<TOptions>;
  readonly render?: ReactRenderEntry['render'] &
    Readonly<Record<string, unknown>>;
  readonly renderStatic?: (
    node: any,
    childrenHtml: string,
    options?: any
  ) => string;
  readonly rules?: Readonly<Record<string, unknown>>;
  readonly shortcuts?: Readonly<Record<string, PluginShortcutBinding>>;
  readonly slots?: Readonly<{
    readonly afterEditable?: (slotProps: EditableSiblingProps) => any;
    readonly beforeEditable?: (slotProps: EditableSiblingProps) => any;
    readonly caret?: (slotProps: EditableSiblingProps) => ReactNode;
    readonly contentBoundary?: any;
    readonly wrapContent?: (props: WrapContentProps) => ReactNode;
    readonly wrapNode?: RenderNodeWrapper | RenderNodeWrapperDescriptor;
    readonly wrapNodeChildren?: RenderNodeWrapper;
    readonly wrapRoot?: (props: WrapRootProps) => ReactNode;
    readonly [key: string]: unknown;
  }>;
  readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
}

type Rec = Record<string, unknown>;
type Cfg<O, S, V> = ReactPluginConfigOptions<O, S, V>;

type MergeReactOptions<O extends object, S = Rec, V = Rec> = [
  O[keyof O],
] extends [never]
  ? Cfg<Record<string, never>, S, V>
  : string extends keyof O
    ? Partial<O> & Cfg<O, S, V>
    : Omit<Partial<O>, 'render'> &
        Pick<Cfg<O, S, V>, Exclude<keyof Cfg<O, S, V>, keyof O>> & {
          readonly render?: (O extends { readonly render?: infer R }
            ? Partial<R>
            : unknown) &
            Cfg<O, S, V>['render'];
        };

/** AX `PluginHandle` wrapper with v54 React component/slot `.configure()` and `.withComponent()` helpers. */
export interface ReactPluginHandle<
  O extends object = Record<string, never>,
  S = Rec,
  V = Rec,
> extends Omit<PluginHandle<MergeReactOptions<O, S, V>, S, V>, 'configure'> {
  readonly base: PluginHandle<O, S, V>;
  readonly configure: (
    patch: MergeReactOptions<O, S, V>
  ) => ReactPluginHandle<O, S, V>;
  readonly withComponent: (
    component: NodeComponent | ComponentType<any>
  ) => ReactPluginHandle<O, S, V>;
}

const REACT_ONLY_LIST =
  'component decorate editOnly extra inject inputRules lifecycle on render renderStatic rules shortcuts slots';
const REACT_ONLY_KEYS =
  /*#__PURE__*/
  words(REACT_ONLY_LIST);
const VALID_REACT_ADAPT_KEYS =
  /*#__PURE__*/
  words(
    `${REACT_ONLY_LIST} enabled initialState initialViewState options targetPlugins`
  );
const BANNED_LEGACY_PLUGIN_KEYS =
  /*#__PURE__*/
  words(
    'activate afterPublish api capabilities commands corrections dependencies effects effectTypes extend extendEditor formats handlers invariants node normalize normalizeInitialValue override parser parsers plugins priority read readMiddleware reads schema stateFields surfaces transforms update useHooks viewState withOverrides'
  );

function assertValidReactConfig(
  baseKey: string,
  cfg: unknown,
  baseDefaults?: unknown
): void {
  if (!isObj(cfg) || Array.isArray(cfg)) {
    throw new TypeError(
      `toReactPlugin("${baseKey}") options must be a plain object.`
    );
  }
  for (const k of Object.keys(cfg)) {
    if (BANNED_LEGACY_PLUGIN_KEYS.has(k)) {
      throw new TypeError(
        `Removed v53 plugin key "${k}" on "${baseKey}". Use definePlugin({ key, requires?, build }) with facets/overrides instead.`
      );
    }
    if (
      !VALID_REACT_ADAPT_KEYS.has(k) &&
      !(isObj(baseDefaults) && Object.hasOwn(baseDefaults, k))
    ) {
      throw new TypeError(
        `Unknown key "${k}" in toReactPlugin("${baseKey}"). Pass base options under "options" or via .configure().`
      );
    }
  }
}

function splitBaseOptions(
  merged: object,
  baseDefaults?: unknown
): Record<string, unknown> {
  const rec = merged as Readonly<Record<string, unknown>>;
  const out: Record<string, unknown> = isObj(rec.options)
    ? { ...rec.options }
    : {};
  for (const [k, v] of Object.entries(rec)) {
    if (REACT_ONLY_KEYS.has(k) || k === 'options') continue;
    if (
      k === 'targetPlugins' &&
      !(isObj(baseDefaults) && Object.hasOwn(baseDefaults, k))
    ) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

function buildReactFacets(
  key: string,
  nodeType: string,
  opts: ReactPluginConfigOptions<any>,
  base: PluginHandle<any>,
  runtime?: ContentRuntime,
  patch?: ReactPluginConfigOptions<any>,
  defaults?: ReactPluginConfigOptions<any>
): Plugin[] {
  if (opts.enabled === false) {
    return [base.configure({ enabled: false } as any)];
  }
  const baseOpts = splitBaseOptions(opts, base.defaultOptions);
  const out: Plugin[] = [
    Object.keys(baseOpts).length ? base.configure(baseOpts) : base,
  ];
  // Last-write-wins facets read `sortBucket` (`high` -> `default` -> `low`) in
  // order, so `.configure()` overrides emit at `low` precedence to beat an
  // unconfigured sibling handle regardless of plugin array order.
  const add = <T>(facetToken: Facet<T, any>, value: T, overridden?: boolean) =>
    out.push(
      overridden
        ? provide(facetToken, value, { precedence: 'low' })
        : provide(facetToken, value)
    );
  if (runtime) add(reactContentRuntimeFacet, runtime);
  const comp =
    opts.component ?? (isObj(opts.render) ? opts.render.node : undefined);
  if (comp != null) {
    add(
      componentFacet,
      { component: comp, pluginKey: key, type: nodeType },
      Boolean(
        patch &&
        ('component' in patch ||
          (isObj(patch.render) && 'node' in patch.render))
      )
    );
  }
  if (isObj(opts.render)) {
    if ('domSpec' in opts.render && opts.render.domSpec === null) {
      add(domElementSpecFacet, { renderer: null, type: nodeType });
    }
    add(reactRenderFacet, {
      pluginKey: key,
      render: opts.render,
      type: nodeType,
    });
  }
  if (isObj(opts.slots)) {
    for (const [name, component] of Object.entries(opts.slots)) {
      if (component != null) {
        add(
          slotFacet,
          { component, name, pluginKey: key },
          Boolean(
            isObj(defaults?.slots) &&
            name in defaults.slots &&
            isObj(patch?.slots) &&
            name in patch.slots
          )
        );
      }
    }
  }
  if (opts.decorate != null) {
    add(
      decorationFacet,
      { decorate: opts.decorate, pluginKey: key },
      Boolean(patch && 'decorate' in patch)
    );
  }
  if (isObj(opts.inject)) {
    const targetPlugins = Array.isArray(opts.targetPlugins)
      ? opts.targetPlugins.map((t) => (isString(t) ? t : t.key))
      : undefined;
    add(injectFacet, {
      inject: opts.inject,
      options: baseOpts,
      pluginKey: key,
      ...(targetPlugins && { targetPlugins }),
    });
  }
  if (isObj(opts.shortcuts)) out.push(keymap(key, opts.shortcuts));
  if (Array.isArray(opts.inputRules)) {
    for (const rule of opts.inputRules) {
      if (rule) add(inputRuleFacet, { ...rule, plugin: { key, name: key } });
    }
  }
  if (isObj(opts.on)) add(domEventFacet, { on: opts.on, pluginKey: key });
  if (opts.editOnly !== undefined) {
    add(editOnlyFacet, { key, policy: opts.editOnly });
  }
  if (isObj(opts.rules)) {
    add(editingRuleFacet, { ...opts.rules, pluginKey: key, type: nodeType });
  }
  if (isFn(opts.renderStatic)) {
    add(
      renderStaticFacet,
      {
        options: baseOpts,
        render: opts.renderStatic,
        type: nodeType,
      },
      Boolean(patch && 'renderStatic' in patch)
    );
  }
  if (isFn(opts.lifecycle)) {
    add(lifecycleFacet, { key: `${key}:react`, mount: opts.lifecycle });
  }
  if (Array.isArray(opts.extra) && opts.extra.length) out.push(...opts.extra);
  if (opts.initialState !== undefined || opts.initialViewState !== undefined) {
    add(
      pluginStoreFacet,
      {
        ...(opts.initialState !== undefined && {
          initialState: opts.initialState,
        }),
        ...(opts.initialViewState !== undefined && {
          initialViewState: opts.initialViewState,
        }),
        key,
      },
      Boolean(patch && ('initialState' in patch || 'initialViewState' in patch))
    );
  }
  return out;
}

const evalInitOpt = (v: unknown, opts?: any) =>
  isFn(v) ? v(opts) : isObj(v) ? v : {};

const mergeStoreInitOpt = (prev: unknown, patch: unknown): unknown =>
  prev === undefined
    ? patch
    : patch === undefined
      ? prev
      : (opts?: any) => ({
          ...evalInitOpt(prev, opts),
          ...evalInitOpt(patch, opts),
        });

function mergeShortcutOpts(
  prev: Readonly<Record<string, PluginShortcutBinding>> | undefined,
  patch: Readonly<Record<string, PluginShortcutBinding>> | undefined
): Readonly<Record<string, PluginShortcutBinding>> {
  const out: Record<string, PluginShortcutBinding> = { ...prev };
  for (const [k, v] of Object.entries(patch ?? {})) {
    out[k] =
      isObj(out[k]) && isObj(v)
        ? ({ ...out[k], ...v } as PluginShortcutBinding)
        : v;
  }
  return out;
}

function mergeConfigOpts(
  prev: ReactPluginConfigOptions<any, any, any>,
  patch: ReactPluginConfigOptions<any, any, any>
): ReactPluginConfigOptions<any, any, any> {
  const out: Record<string, unknown> = { ...prev, ...patch };
  for (const k of ['initialState', 'initialViewState'] as const) {
    const v = mergeStoreInitOpt(prev[k], patch[k]);
    if (v !== undefined) out[k] = v;
  }
  for (const k of ['options', 'slots', 'on', 'render'] as const) {
    if (prev[k] || patch[k]) out[k] = { ...prev[k], ...patch[k] };
  }
  if (prev.shortcuts || patch.shortcuts) {
    out.shortcuts = mergeShortcutOpts(prev.shortcuts, patch.shortcuts);
  }
  if (prev.extra || patch.extra) {
    out.extra = [...(prev.extra ?? []), ...(patch.extra ?? [])];
  }
  return out as ReactPluginConfigOptions<any, any, any>;
}

function makeReactHandle<O extends object, S = Rec, V = Rec>(
  base: PluginHandle<O, S, V>,
  defaults: Cfg<O, S, V>,
  runtime?: ContentRuntime,
  patch?: Cfg<O, S, V>
): ReactPluginHandle<O, S, V> {
  const defaultType = (base.defaultOptions as { readonly type?: string })?.type;
  const nodeType =
    (base as { readonly type?: string }).type ??
    (isString(defaultType) ? defaultType : base.key);
  const merged = patch ? mergeConfigOpts(defaults, patch) : defaults;
  const resolvedRuntime = mergeRuntime(runtime, merged);
  const out = buildReactFacets(
    base.key,
    nodeType,
    merged,
    base as PluginHandle<any>,
    resolvedRuntime,
    patch,
    defaults
  ) as unknown as ReactPluginHandle<O, S, V>;
  const derive = (nextPatch: Cfg<O, S, V>) =>
    makeReactHandle(
      base,
      defaults,
      runtime,
      patch ? mergeConfigOpts(patch, nextPatch) : nextPatch
    );
  const prop = (value: unknown) => ({ enumerable: true, value });
  return Object.freeze(
    Object.defineProperties(out, {
      base: prop(base),
      configure: prop((nextPatch: Partial<O & Cfg<O, S, V>>) => {
        assertValidReactConfig(base.key, nextPatch, base.defaultOptions);
        return derive(nextPatch);
      }),
      key: prop(base.key),
      type: prop(nodeType),
      withComponent: prop((component: NodeComponent | ComponentType<any>) =>
        derive({ component })
      ),
    })
  );
}

/** Wraps a headless AX `PluginHandle` with React view config `.configure()` and `.withComponent()`. */
export function toReactPlugin<
  O extends object = Record<string, never>,
  S = Rec,
  V = Rec,
>(
  base: PluginHandle<O, S, V>,
  config?: MergeReactOptions<O, S, V>,
  runtime?: ContentRuntime
): ReactPluginHandle<O, S, V> {
  registerDefaultRegistry(getRegistryStage);
  if (config !== undefined) {
    assertValidReactConfig(base.key, config, base.defaultOptions);
  }
  return makeReactHandle(base, (config ?? {}) as Cfg<O, S, V>, runtime);
}
