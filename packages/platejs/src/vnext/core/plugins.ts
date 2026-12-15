import { cloneValue } from './clone';
import type { Editor } from './editor';
import type { CapabilitySlot, CodecEntry } from './ports';
import { compileSchema, type CompiledSchema, type NodeSchema } from './schema';
import type { Descendant, ElementNode, Path, Point, TextNode } from './types';

export interface StateStore<TState extends Record<string, unknown>> {
  readonly get: <K extends keyof TState>(key: K) => TState[K];
  readonly set: <K extends keyof TState>(key: K, value: TState[K]) => void;
  readonly snapshot: () => Readonly<TState>;
  readonly subscribe: (listener: () => void) => () => void;
}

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

export interface DOMElementSpecHint {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly tag: string;
  readonly void?: boolean;
  readonly widget?: boolean;
}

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
    editor: unknown
  ) => void;
}

export interface PluginInputRule {
  readonly match: RegExp;
  readonly run: (
    editor: unknown,
    match: RegExpMatchArray,
    point: Point
  ) => boolean | void;
}

export interface PluginDecorationRange {
  readonly anchor: Point;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly className?: string;
  readonly focus: Point;
  readonly highlightName?: string;
  readonly kind: 'highlight' | 'semantic-span';
}

export interface PluginContext<
  TOptions,
  TState extends Record<string, unknown>,
> {
  readonly editor: unknown;
  readonly options: TOptions;
  readonly state: StateStore<TState>;
}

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
  readonly capabilities?: ReadonlyArray<CapabilitySlot<any, any>>;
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

export interface ConfiguredPlugin<THandle extends AnyPluginHandle> {
  readonly __configured: true;
  readonly handle: THandle;
  readonly options: Partial<THandle['defaultOptions']>;
}

// Nominal O(1) PluginHandle: carries its own generic types without intersecting across a kit.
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
    TExtOptions = TOptions,
    TExtCommands extends Record<string, (...args: any[]) => any> = TCommands,
    TExtApi extends Record<string, unknown> = TApi,
    TExtState extends Record<string, unknown> = TState,
  >(
    ext: Partial<
      PluginSpec<TKey, TExtOptions, TNode, TExtCommands, TExtApi, TExtState>
    >
  ) => PluginHandle<TKey, TExtOptions, TNode, TExtCommands, TExtApi, TExtState>;
  readonly key: TKey;
  readonly of: (
    editor: Editor
  ) => PluginHandleAccess<TOptions, TCommands, TApi, TState>;
  readonly spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>;
}

export type AnyPluginHandle = PluginHandle<any, any, any, any, any, any>;
export type AnyPlugin = AnyPluginHandle | ConfiguredPlugin<any>;

export function isConfiguredPlugin(
  plugin: AnyPlugin
): plugin is ConfiguredPlugin<any> {
  return (
    typeof plugin === 'object' &&
    plugin !== null &&
    (plugin as ConfiguredPlugin<any>).__configured
  );
}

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
  const defaultOptions = (spec.options ?? {}) as TOptions;

  const handle: PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> = {
    configure: (options) => ({
      __configured: true,
      handle,
      options,
    }),
    defaultOptions,
    extend: (ext) =>
      definePlugin<TKey, any, TNode, any, any, any>({
        ...spec,
        ...ext,
        key: spec.key,
        options: {
          ...(defaultOptions as Record<string, unknown>),
          ...((ext.options ?? {}) as Record<string, unknown>),
        },
      } as any),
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

  return handle;
}

export interface CompiledPluginEntry {
  readonly handle: AnyPluginHandle;
  readonly key: string;
  readonly options: Record<string, unknown>;
}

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

function collectPlugins(
  inputs: readonly AnyPlugin[],
  seen: Map<string, CompiledPluginEntry>,
  visiting: Set<string>,
  ordered: CompiledPluginEntry[]
): void {
  for (const raw of inputs) {
    const handle = isConfiguredPlugin(raw) ? raw.handle : raw;
    const { key } = handle;
    const mergedOptions = isConfiguredPlugin(raw)
      ? {
          ...(handle.defaultOptions as Record<string, unknown>),
          ...(raw.options as Record<string, unknown>),
        }
      : { ...(handle.defaultOptions as Record<string, unknown>) };

    const existing = seen.get(key);
    if (existing) {
      if (isConfiguredPlugin(raw)) {
        seen.set(key, {
          ...existing,
          options: { ...existing.options, ...mergedOptions },
        });
      }
      continue;
    }
    if (visiting.has(key)) continue;
    visiting.add(key);

    if (handle.spec.dependencies?.length) {
      collectPlugins(handle.spec.dependencies, seen, visiting, ordered);
    }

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
export function createKit(plugins: readonly AnyPlugin[]): CompiledKit {
  const seen = new Map<string, CompiledPluginEntry>();
  const ordered: CompiledPluginEntry[] = [];
  collectPlugins(plugins, seen, new Set(), ordered);

  // Sync updated option overrides back into ordered array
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
      for (const cap of spec.capabilities) {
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
