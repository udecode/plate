import { cloneValue } from './clone';
import type { Editor } from './editor';
import type { CapabilitySlot, CodecEntry } from './ports';
import { compileSchema, type CompiledSchema, type NodeSchema } from './schema';
import type { Descendant, ElementNode, Path, Point, TextNode } from './types';

/** Reactive key-value store backing per-plugin client state. */
export interface StateStore<TState extends Record<string, unknown>> {
  readonly get: <K extends keyof TState>(key: K) => TState[K];
  readonly set: <K extends keyof TState>(key: K, value: TState[K]) => void;
  readonly snapshot: () => Readonly<TState>;
  readonly subscribe: (listener: () => void) => () => void;
}

/** Creates an observable reactive state store initialized from a value. */
export function createStateStore<TState extends Record<string, unknown>>(
  initial: TState
): StateStore<TState> {
  let state: TState = cloneValue(initial);
  const listeners = new Set<() => void>();
  return {
    get: (key) => state[key],
    set: (key, value) => {
      if (Object.is(state[key], value)) return;
      state = { ...state, [key]: value };
      for (const l of listeners) l();
    },
    snapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** HTML tag, attribute, void, widget, and foreign-surface metadata for element specs. */
export interface DOMElementSpecHint {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly foreignSurface?:
    | 'external-text'
    | 'foreign-widget'
    | 'nested-editor';
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly tag: string;
  readonly void?: boolean;
  readonly widget?: boolean;
}

/** Tag wrapper and attribute hints returned by custom leaf specs. */
export interface DOMLeafSpecHint {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly tags?: ReadonlyArray<
    | string
    | Readonly<{
        attrs?: Readonly<Record<string, string | undefined>>;
        className?: string;
        style?: Readonly<Record<string, string | number | undefined>>;
        tag: string;
      }>
  >;
}

/** DOM rendering and click hooks declared on a plugin. */
export interface PluginDOMConfig {
  readonly element?: (element: ElementNode, path: Path) => DOMElementSpecHint;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: TextNode,
    path: Path
  ) => DOMLeafSpecHint;
  readonly onClick?: (
    event: unknown,
    element: ElementNode,
    editor: Editor
  ) => void;
}

/** Regex-triggered text input rule executed after text insertion. */
export interface PluginInputRule {
  readonly match: RegExp;
  readonly run: (
    editor: Editor,
    match: RegExpMatchArray,
    point: Point
  ) => boolean | void;
}

/** Highlight or semantic-span decoration range produced by a plugin. */
export interface PluginDecorationRange {
  readonly anchor: Point;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly className?: string;
  readonly focus: Point;
  readonly highlightName?: string;
  readonly kind: 'highlight' | 'semantic-span';
}

/** Typed runtime context passed to plugin commands, APIs, and shortcuts. */
export interface PluginContext<
  TOptions,
  TState extends Record<string, unknown>,
> {
  readonly editor: Editor;
  readonly options: TOptions;
  readonly state: StateStore<TState>;
}

/** Static capability list or options-derived capability factory on a plugin. */
export type PluginCapabilitiesInput<TOptions> =
  | ((options: TOptions) => ReadonlyArray<CapabilitySlot<any, any>>)
  | ReadonlyArray<CapabilitySlot<any, any>>;

/** Declarative plugin specification passed to definePlugin. */
export interface PluginSpec<
  TKey extends string,
  TOptions = Record<string, never>,
  TNode extends ElementNode | TextNode = ElementNode | TextNode,
  TCommands extends Record<string, (...args: any[]) => any> = Record<
    string,
    never
  >,
  TApi extends Record<string, unknown> = Record<string, never>,
  TState extends Record<string, unknown> = Record<string, never>,
> {
  readonly __nodeType?: TNode;
  readonly api?: (ctx: PluginContext<TOptions, TState>) => TApi;
  readonly capabilities?: PluginCapabilitiesInput<TOptions>;
  readonly commands?: (ctx: PluginContext<TOptions, TState>) => TCommands;
  readonly decorate?: (
    node: Descendant,
    path: Path,
    ctx: PluginContext<TOptions, TState>
  ) => readonly PluginDecorationRange[];
  readonly dependencies?: readonly AnyPlugin[];
  readonly dom?: PluginDOMConfig;
  readonly formats?: Readonly<Record<string, CodecEntry>>;
  readonly inputRules?: readonly PluginInputRule[];
  readonly key: TKey;
  readonly node?: Omit<NodeSchema, 'type'> & { readonly type?: string };
  readonly options?: TOptions;
  readonly renderStatic?: (
    node: ElementNode | TextNode,
    childrenHtml: string,
    options: TOptions
  ) => string;
  readonly rules?: Readonly<Record<string, unknown>>;
  readonly shortcuts?: Readonly<
    Record<string, (ctx: PluginContext<TOptions, TState>) => boolean | void>
  >;
  readonly stateFields?: () => TState;
}

/** Resolved per-editor options, commands, API, and state store for a plugin. */
export interface PluginHandleAccess<
  TOptions,
  TCommands extends Record<string, (...args: any[]) => any>,
  TApi extends Record<string, unknown>,
  TState extends Record<string, unknown>,
> {
  readonly api: TApi;
  readonly do: TCommands;
  readonly options: TOptions;
  readonly state: StateStore<TState>;
}

/** Plugin handle paired with explicit option overrides from handle.configure. */
export interface ConfiguredPlugin<THandle extends AnyPluginHandle> {
  readonly __configured: true;
  readonly handle: THandle;
  readonly options: Partial<THandle['defaultOptions']>;
}

// Nominal O(1) PluginHandle: carries its own generic types without intersecting across a kit.
/** O(1) nominal handle carrying a plugin key, options, commands, API, and state. */
export interface PluginHandle<
  TKey extends string,
  TOptions,
  TNode extends ElementNode | TextNode,
  TCommands extends Record<string, (...args: any[]) => any>,
  TApi extends Record<string, unknown>,
  TState extends Record<string, unknown> = Record<string, never>,
> {
  readonly __nodeType?: TNode;
  readonly configure: (
    options: Partial<TOptions>
  ) => ConfiguredPlugin<
    PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState>
  >;
  readonly defaultOptions: TOptions;
  readonly extend: <
    TExtOptions = Record<string, never>,
    TExtCommands extends Record<string, (...args: any[]) => any> = Record<
      string,
      never
    >,
    TExtApi extends Record<string, unknown> = Record<string, never>,
    TExtState extends Record<string, unknown> = Record<string, never>,
  >(
    ext: Partial<
      Omit<
        PluginSpec<
          TKey,
          TOptions & TExtOptions,
          TNode,
          TExtCommands,
          TExtApi,
          TState & TExtState
        >,
        'key'
      >
    >
  ) => PluginHandle<
    TKey,
    TOptions & TExtOptions,
    TNode,
    TCommands & TExtCommands,
    TApi & TExtApi,
    TState & TExtState
  >;
  readonly key: TKey;
  readonly of: (
    editor: Editor
  ) => PluginHandleAccess<TOptions, TCommands, TApi, TState>;
  readonly spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>;
}

/** Erased nominal PluginHandle type for heterogeneous plugin arrays. */
export type AnyPluginHandle = PluginHandle<any, any, any, any, any, any>;
/** Union of a plugin handle or a configured plugin entry accepted by createKit. */
export type AnyPlugin = AnyPluginHandle | ConfiguredPlugin<any>;

/** Type guard checking whether a plugin entry was created via .configure. */
export function isConfiguredPlugin(
  plugin: AnyPlugin
): plugin is ConfiguredPlugin<any> {
  return (
    typeof plugin === 'object' &&
    plugin !== null &&
    (plugin as ConfiguredPlugin<any>).__configured
  );
}

function resolveCapabilities<TOptions>(
  caps: PluginCapabilitiesInput<TOptions> | undefined,
  options: TOptions
): ReadonlyArray<CapabilitySlot<any, any>> {
  if (!caps) return [];
  return typeof caps === 'function' ? caps(options) : caps;
}

const HANDLE_LINEAGE = new WeakMap<AnyPluginHandle, symbol>();
const HANDLE_PARENT = new WeakMap<AnyPluginHandle, AnyPluginHandle>();

function isDescendantHandle(
  candidate: AnyPluginHandle,
  ancestor: AnyPluginHandle
): boolean {
  let cur = HANDLE_PARENT.get(candidate);
  while (cur) {
    if (cur === ancestor) return true;
    cur = HANDLE_PARENT.get(cur);
  }
  return false;
}

/** Returns the nominal lineage symbol identifying a plugin handle family. */
export function getPluginLineage(handle: AnyPluginHandle): symbol {
  let id = HANDLE_LINEAGE.get(handle);
  if (!id) {
    id = Symbol(handle.key);
    HANDLE_LINEAGE.set(handle, id);
  }
  return id;
}

function registerHandleLineage(handle: AnyPluginHandle, lineage: symbol): void {
  HANDLE_LINEAGE.set(handle, lineage);
}

/** Defines a nominal PluginHandle with typed options, commands, API, and state. */
export function definePlugin<
  const TKey extends string,
  TOptions = Record<string, never>,
  TNode extends ElementNode | TextNode = ElementNode | TextNode,
  TCommands extends Record<string, (...args: any[]) => any> = Record<
    string,
    never
  >,
  TApi extends Record<string, unknown> = Record<string, never>,
  TState extends Record<string, unknown> = Record<string, never>,
>(
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  return createPluginHandle(spec, Symbol(spec.key));
}

function createPluginHandle<
  const TKey extends string,
  TOptions,
  TNode extends ElementNode | TextNode,
  TCommands extends Record<string, (...args: any[]) => any>,
  TApi extends Record<string, unknown>,
  TState extends Record<string, unknown>,
>(
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>,
  lineage: symbol
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  const defaultOptions = (spec.options ?? {}) as TOptions;

  const handle: PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> = {
    configure: (options) => ({
      __configured: true,
      handle,
      options,
    }),
    defaultOptions,
    extend: <
      TExtOptions = Record<string, never>,
      TExtCommands extends Record<string, (...args: any[]) => any> = Record<
        string,
        never
      >,
      TExtApi extends Record<string, unknown> = Record<string, never>,
      TExtState extends Record<string, unknown> = Record<string, never>,
    >(
      ext: Partial<
        Omit<
          PluginSpec<
            TKey,
            TOptions & TExtOptions,
            TNode,
            TExtCommands,
            TExtApi,
            TState & TExtState
          >,
          'key'
        >
      >
    ) => {
      type MergedOpts = TOptions & TExtOptions;
      type MergedCmds = TCommands & TExtCommands;
      type MergedApi = TApi & TExtApi;
      type MergedState = TState & TExtState;

      const baseCaps = spec.capabilities;
      const extCaps = ext.capabilities;
      const mergedCapabilities:
        | PluginCapabilitiesInput<MergedOpts>
        | undefined =
        baseCaps || extCaps
          ? (opts: MergedOpts) => [
              ...resolveCapabilities(baseCaps, opts),
              ...resolveCapabilities(extCaps, opts),
            ]
          : undefined;

      const baseDecorate = spec.decorate;
      const baseRenderStatic = spec.renderStatic;
      const mergedSpec: PluginSpec<
        TKey,
        MergedOpts,
        TNode,
        MergedCmds,
        MergedApi,
        MergedState
      > = {
        ...spec,
        ...ext,
        api:
          spec.api || ext.api
            ? (ctx) => ({
                ...(spec.api
                  ? spec.api(ctx as unknown as PluginContext<TOptions, TState>)
                  : ({} as TApi)),
                ...(ext.api ? ext.api(ctx) : ({} as TExtApi)),
              })
            : undefined,
        capabilities: mergedCapabilities,
        commands:
          spec.commands || ext.commands
            ? (ctx) => ({
                ...(spec.commands
                  ? spec.commands(
                      ctx as unknown as PluginContext<TOptions, TState>
                    )
                  : ({} as TCommands)),
                ...(ext.commands ? ext.commands(ctx) : ({} as TExtCommands)),
              })
            : undefined,
        decorate:
          ext.decorate ??
          (baseDecorate
            ? (node, path, ctx) =>
                baseDecorate(
                  node,
                  path,
                  ctx as unknown as PluginContext<TOptions, TState>
                )
            : undefined),
        dependencies:
          spec.dependencies || ext.dependencies
            ? [...(spec.dependencies ?? []), ...(ext.dependencies ?? [])]
            : undefined,
        dom: spec.dom || ext.dom ? { ...spec.dom, ...ext.dom } : undefined,
        formats:
          spec.formats || ext.formats
            ? { ...spec.formats, ...ext.formats }
            : undefined,
        inputRules:
          spec.inputRules || ext.inputRules
            ? [...(spec.inputRules ?? []), ...(ext.inputRules ?? [])]
            : undefined,
        key: spec.key,
        node:
          spec.node || ext.node
            ? {
                ...spec.node,
                ...ext.node,
              }
            : undefined,
        options: {
          ...(defaultOptions as Record<string, unknown>),
          ...((ext.options ?? {}) as Record<string, unknown>),
        } as MergedOpts,
        renderStatic:
          ext.renderStatic ??
          (baseRenderStatic
            ? (node, childrenHtml, opts) =>
                baseRenderStatic(node, childrenHtml, opts)
            : undefined),
        rules:
          spec.rules || ext.rules ? { ...spec.rules, ...ext.rules } : undefined,
        shortcuts:
          spec.shortcuts || ext.shortcuts
            ? ({
                ...spec.shortcuts,
                ...ext.shortcuts,
              } as Record<
                string,
                (ctx: PluginContext<MergedOpts, MergedState>) => boolean | void
              >)
            : undefined,
        stateFields:
          spec.stateFields || ext.stateFields
            ? () => ({
                ...(spec.stateFields ? spec.stateFields() : ({} as TState)),
                ...(ext.stateFields ? ext.stateFields() : ({} as TExtState)),
              })
            : undefined,
      };
      const extended = createPluginHandle(mergedSpec, lineage);
      HANDLE_PARENT.set(extended, handle);
      return extended;
    },
    key: spec.key,
    of: (editor) =>
      editor._resolvePlugin(spec.key, handle) as PluginHandleAccess<
        TOptions,
        TCommands,
        TApi,
        TState
      >,
    spec,
  };

  registerHandleLineage(handle, lineage);
  return handle;
}

/** Resolved plugin handle and merged options stored inside a CompiledKit. */
export interface CompiledPluginEntry {
  readonly handle: AnyPluginHandle;
  readonly key: string;
  readonly options: Record<string, unknown>;
}

/** Pre-compiled immutable plugin registry shared across editor instances. */
export interface CompiledKit {
  readonly capabilities: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly codecs: ReadonlyMap<string, ReadonlyMap<string, CodecEntry>>;
  readonly domElementSpecs: ReadonlyMap<
    string,
    NonNullable<PluginDOMConfig['element']>
  >;
  readonly domLeafSpecs: ReadonlyArray<NonNullable<PluginDOMConfig['leaf']>>;
  readonly hookMask: number;
  readonly inputRules: readonly PluginInputRule[];
  readonly pluginsByKey: ReadonlyMap<string, CompiledPluginEntry>;
  readonly pluginsOrdered: readonly CompiledPluginEntry[];
  readonly renderStaticByType: ReadonlyMap<
    string,
    {
      readonly options: Record<string, unknown>;
      readonly render: NonNullable<PluginSpec<any, any>['renderStatic']>;
    }
  >;
  readonly schema: CompiledSchema;
  readonly shortcuts: ReadonlyMap<
    string,
    Array<{
      readonly handler: (ctx: PluginContext<any, any>) => boolean | void;
      readonly pluginKey: string;
    }>
  >;
}

function mergeDefinedOptions(
  base: Record<string, unknown>,
  override: Record<string, unknown> | null
): Record<string, unknown> {
  if (!override) return { ...base };
  const out = { ...base };
  for (const k of Object.keys(override)) {
    if (override[k] !== undefined) {
      out[k] = override[k];
    }
  }
  return out;
}

function collectPlugins(
  inputs: readonly AnyPlugin[],
  seen: Map<string, CompiledPluginEntry>,
  visiting: Set<string>,
  ordered: CompiledPluginEntry[],
  isDependency = false
): void {
  for (const raw of inputs) {
    const handle = isConfiguredPlugin(raw) ? raw.handle : raw;
    const { key } = handle;
    const overrideOptions = isConfiguredPlugin(raw)
      ? (raw.options as Record<string, unknown>)
      : null;

    const existing = seen.get(key);
    if (existing) {
      if (getPluginLineage(handle) !== getPluginLineage(existing.handle)) {
        throw new Error(
          `Plugin key collision: unrelated plugin handles share key "${key}"`
        );
      }
      if (isDependency) {
        // Dependencies never clobber an already-registered top-level plugin handle or its options.
        continue;
      }
      // Never downgrade an already-registered descendant extension handle back to its base ancestor.
      const keepExisting =
        handle === existing.handle ||
        isDescendantHandle(existing.handle, handle);
      const upgradedHandle = keepExisting ? existing.handle : handle;
      const baseOpts =
        upgradedHandle !== existing.handle
          ? mergeDefinedOptions(
              upgradedHandle.defaultOptions as Record<string, unknown>,
              existing.options
            )
          : existing.options;
      seen.set(key, {
        ...existing,
        handle: upgradedHandle,
        options: mergeDefinedOptions(baseOpts, overrideOptions),
      });
      continue;
    }
    if (visiting.has(key)) continue;
    visiting.add(key);

    if (handle.spec.dependencies?.length) {
      collectPlugins(handle.spec.dependencies, seen, visiting, ordered, true);
    }

    const mergedOptions = mergeDefinedOptions(
      handle.defaultOptions as Record<string, unknown>,
      overrideOptions
    );

    const entry: CompiledPluginEntry = {
      handle,
      key,
      options: mergedOptions,
    };
    seen.set(key, entry);
    ordered.push(entry);
    visiting.delete(key);
  }
}

// Compiled ONCE at module scope; O(P) flat compilation with zero per-editor work.
/** Compiles a plugin list into a flat, reusable CompiledKit. */
export function createKit(plugins: readonly AnyPlugin[]): CompiledKit {
  const seen = new Map<string, CompiledPluginEntry>();
  const ordered: CompiledPluginEntry[] = [];
  collectPlugins(plugins, seen, new Set(), ordered);

  const pluginsOrdered = ordered.map((e) => seen.get(e.key) ?? e);

  const schemaDefs: NodeSchema[] = [];
  const capabilities: Array<CapabilitySlot<any, any>> = [];
  const seenCaps = new Set<symbol>();
  const domElementSpecs = new Map<
    string,
    NonNullable<PluginDOMConfig['element']>
  >();
  const domLeafSpecs: Array<NonNullable<PluginDOMConfig['leaf']>> = [];
  const inputRules: PluginInputRule[] = [];
  const codecs = new Map<string, Map<string, CodecEntry>>();
  const renderStaticByType = new Map<
    string,
    {
      readonly options: Record<string, unknown>;
      readonly render: NonNullable<PluginSpec<any, any>['renderStatic']>;
    }
  >();
  const shortcuts = new Map<
    string,
    Array<{
      readonly handler: (ctx: PluginContext<any, any>) => boolean | void;
      readonly pluginKey: string;
    }>
  >();

  let hookMask = 0;

  for (const entry of pluginsOrdered) {
    const { spec } = entry.handle;
    const nodeType = spec.node?.type ?? spec.key;

    if (spec.node) {
      schemaDefs.push({ ...spec.node, type: nodeType });
    }
    if (spec.capabilities) {
      const caps = resolveCapabilities(spec.capabilities, entry.options);
      for (const cap of caps) {
        if (!seenCaps.has(cap.id)) {
          seenCaps.add(cap.id);
          capabilities.push(cap);
          hookMask |= cap.hookMask;
        }
      }
    }
    if (spec.dom?.element) {
      domElementSpecs.set(nodeType, spec.dom.element);
    }
    if (spec.dom?.leaf) {
      domLeafSpecs.push(spec.dom.leaf);
    }
    if (spec.inputRules) {
      for (const rule of spec.inputRules) inputRules.push(rule);
    }
    if (spec.formats) {
      for (const [format, codec] of Object.entries(spec.formats)) {
        let byType = codecs.get(format);
        if (!byType) {
          byType = new Map();
          codecs.set(format, byType);
        }
        byType.set(nodeType, codec);
      }
    }
    if (spec.renderStatic) {
      renderStaticByType.set(nodeType, {
        options: entry.options,
        render: spec.renderStatic,
      });
    }
    if (spec.shortcuts) {
      for (const [combo, handler] of Object.entries(spec.shortcuts)) {
        const list = shortcuts.get(combo) ?? [];
        list.push({ handler, pluginKey: entry.key });
        shortcuts.set(combo, list);
      }
    }
  }

  capabilities.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));

  return {
    capabilities,
    codecs,
    domElementSpecs,
    domLeafSpecs,
    hookMask,
    inputRules,
    pluginsByKey: seen,
    pluginsOrdered,
    renderStaticByType,
    schema: compileSchema(schemaDefs),
    shortcuts,
  };
}
