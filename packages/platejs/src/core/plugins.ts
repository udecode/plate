import { cloneValue } from './clone';
import type { Editor } from './editor-types';
import type { CapabilitySlot, CodecEntry } from './ports';
import {
  compileSchema,
  type CompiledSchema,
  type NodeSchema,
  type SchemaIdentityConfig,
} from './schema';
import type { Descendant, ElementNode, Path, Point, TextNode } from './types';

/** Reactive key-value store backing per-plugin client state. */
export interface StateStore<TState extends object> {
  readonly get: {
    (): Readonly<TState>;
    <K extends keyof TState>(key: K): TState[K];
    (key: string, ...args: any[]): any;
  };
  readonly set: {
    (updater: (current: Readonly<TState>) => Partial<TState> | void): void;
    <K extends keyof TState>(key: K, value: TState[K]): void;
    (patch: Partial<TState>): void;
  };
  readonly snapshot: () => Readonly<TState>;
  readonly subscribe: (
    listener: (state: Readonly<TState>, previous: Readonly<TState>) => void
  ) => () => void;
}

function cloneStateValue<T>(
  value: T,
  seen = new WeakMap<object, unknown>()
): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return seen.get(obj) as T;
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  ) {
    return cloneValue(value);
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(obj, out);
    for (const item of value) out.add(cloneStateValue(item, seen));
    return out as unknown as T;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(obj, out);
    for (const [k, v] of value) {
      out.set(cloneStateValue(k, seen), cloneStateValue(v, seen));
    }
    return out as unknown as T;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    seen.set(obj, out);
    for (let i = 0; i < value.length; i += 1) {
      out[i] = cloneStateValue(value[i], seen);
    }
    return out as unknown as T;
  }
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const src = value as Record<string, unknown>;
  const dst: Record<string, unknown> =
    proto === null ? (Object.create(null) as Record<string, unknown>) : {};
  seen.set(obj, dst);
  for (const key of Object.keys(src)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    dst[key] = cloneStateValue(src[key], seen);
  }
  return dst as T;
}

/** Creates an observable reactive state store initialized from a value. */
export function createStateStore<TState extends object>(
  initial: TState
): StateStore<TState> {
  let state: TState = cloneStateValue(initial);
  const listeners = new Set<
    (next: Readonly<TState>, prev: Readonly<TState>) => void
  >();
  return {
    get: ((key?: keyof TState) =>
      key === undefined ? state : state[key]) as StateStore<TState>['get'],
    set: ((keyOrPatch: any, value?: any) => {
      const prev = state;
      if (typeof keyOrPatch === 'function') {
        const res = keyOrPatch(state);
        if (res && typeof res === 'object') {
          state = { ...state, ...res };
        }
      } else if (keyOrPatch && typeof keyOrPatch === 'object') {
        state = { ...state, ...keyOrPatch };
      } else {
        if (Object.is(state[keyOrPatch as keyof TState], value)) return;
        state = { ...state, [keyOrPatch]: value };
      }
      for (const l of listeners) l(state, prev);
    }) as StateStore<TState>['set'],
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
export interface DOMWrapperHint {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
  readonly tag: string;
}

/** Static DOM rendering hints declaring tag, attributes, wrappers, and surface flags. */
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
  readonly wrappers?: readonly DOMWrapperHint[];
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
export interface PluginContext<TOptions, TState extends object> {
  readonly around?: (
    cmd: any,
    fn: (c: {
      readonly editor: Editor;
      readonly input: any;
      readonly next: ((...args: any[]) => any) & {
        readonly after: (...args: any[]) => any;
      };
      readonly state: any;
      readonly tx: import('./transaction').Transaction;
      readonly [key: string]: unknown;
    }) => any
  ) => any;
  readonly editor: Editor;
  readonly handle?: (
    cmd: any,
    fn: (c: {
      readonly editor: Editor;
      readonly input: any;
      readonly state: any;
      readonly tx: import('./transaction').Transaction;
      readonly [key: string]: unknown;
    }) => any
  ) => any;
  readonly options: TOptions;
  readonly state: StateStore<TState>;
}

/** Static capability list or options-derived capability factory on a plugin. */
export type PluginCapabilitiesInput<TOptions> =
  | ((options: TOptions) => ReadonlyArray<CapabilitySlot<any, any>>)
  | ReadonlyArray<CapabilitySlot<any, any>>;

/** Shortcut handler executed when a plugin keybinding matches. */
export type PluginShortcutHandler<
  TOptions = any,
  TState extends object = any,
> = (ctx: PluginContext<TOptions, TState>) => boolean | void;

/** Declarative shortcut descriptor supporting fail-closed read-only opt-in. */
export interface PluginShortcutSpec<
  TOptions = any,
  TState extends object = any,
> {
  readonly handler?: PluginShortcutHandler<TOptions, TState>;
  readonly keys?: string | readonly string[] | null;
  readonly preventDefault?: boolean;
  readonly priority?: number;
  readonly readOnly?: boolean;
}

/** Shortcut binding value accepted by PluginSpec.shortcuts. */
export type PluginShortcutBinding<
  TOptions = any,
  TState extends object = any,
> =
  | PluginShortcutHandler<TOptions, TState>
  | PluginShortcutSpec<TOptions, TState>
  | null;

/** Declarative plugin specification passed to definePlugin. */
export interface PluginSpec<
  TKey extends string,
  TOptions = Record<string, never>,
  TNode extends ElementNode | TextNode = ElementNode | TextNode,
  TCommands extends Record<string, (...args: any[]) => any> = Record<
    string,
    never
  >,
  TApi extends object = Record<string, never>,
  TState extends object = Record<string, never>,
> {
  readonly __nodeType?: TNode;
  readonly activate?: (ctx: Record<string, unknown>) => unknown;
  readonly afterPublish?: (ctx: Record<string, unknown>) => void;
  readonly api?: (ctx: PluginContext<TOptions, TState>) => TApi;
  readonly capabilities?: PluginCapabilitiesInput<TOptions>;
  readonly commands?: (ctx: PluginContext<TOptions, TState>) => TCommands;
  readonly component?: unknown;
  readonly contributions?: readonly unknown[];
  readonly corrections?: readonly unknown[];
  readonly decorate?:
    | ((
        node: Descendant,
        path: Path,
        ctx: PluginContext<TOptions, TState>
      ) => readonly PluginDecorationRange[])
    | Record<string, unknown>;
  readonly dependencies?: readonly AnyPlugin[];
  readonly dom?: PluginDOMConfig;
  readonly editOnly?: boolean | Readonly<Record<string, unknown>>;
  readonly effectTypes?: readonly any[];
  readonly effects?: (ctx: Record<string, unknown>) => unknown;
  readonly formats?:
    | ((ctx: Record<string, unknown>) => unknown)
    | Readonly<Record<string, CodecEntry>>;
  readonly initialState?:
    | Readonly<Record<string, unknown>>
    | (() => Readonly<Record<string, unknown>>);
  readonly initialViewState?:
    | Readonly<Record<string, unknown>>
    | (() => Readonly<Record<string, unknown>>);
  readonly inject?: Record<string, unknown>;
  readonly inputRules?: readonly PluginInputRule[];
  readonly invariants?: readonly unknown[];
  readonly key: TKey;
  readonly node?: Omit<NodeSchema, 'type'> & { readonly type?: string };
  readonly nodeProps?: unknown;
  readonly normalize?: unknown;
  readonly on?: Readonly<Record<string, unknown>>;
  readonly options?: TOptions;
  readonly placeholder?: unknown;
  readonly read?: (ctx: {
    readonly editor: Editor;
    readonly options: TOptions;
    readonly [key: string]: unknown;
  }) => Record<string, unknown>;
  readonly readMiddleware?: unknown;
  readonly reads?: unknown;
  readonly render?: Readonly<Record<string, unknown>>;
  readonly renderStatic?: (
    node: ElementNode | TextNode,
    childrenHtml: string,
    options: TOptions
  ) => string;
  readonly rules?: Readonly<Record<string, unknown>> | readonly unknown[];
  readonly schema?: unknown;
  readonly shortcuts?: Readonly<
    Record<
      string,
      PluginShortcutBinding<TOptions, TState> | Record<string, unknown>
    >
  >;
  readonly slots?: Readonly<Record<string, unknown>>;
  readonly stateFields?: () => TState;
  readonly targetPlugins?: readonly unknown[];
  readonly update?: (ctx: Record<string, unknown>) => Record<string, unknown>;
  readonly viewState?:
    | Readonly<Record<string, unknown>>
    | (() => Readonly<Record<string, unknown>>);
}

/** Resolved per-editor options, commands, API, and state store for a plugin. */
export interface PluginHandleAccess<
  TOptions,
  TCommands extends Record<string, (...args: any[]) => any>,
  TApi extends object,
  TState extends object,
> {
  readonly api: TApi;
  readonly do: TCommands;
  readonly options: TOptions;
  readonly state: StateStore<TState>;
}

/** Extension hooks, commands, handlers, and schema contributions returned by plugin extenders. */
export interface PluginExtendResult {
  readonly activate?: (ctx: {
    readonly acquire: (...args: any[]) => any;
    readonly afterPublish: (
      fn: (c: { readonly commit: any; readonly editor: Editor }) => void
    ) => void;
    readonly beforePublish: (
      fn: (c: {
        readonly commit: any;
        readonly editor: Editor;
        readonly tx: any;
        readonly [key: string]: unknown;
      }) => any
    ) => void;
    readonly editor: Editor;
    readonly onCleanup: (fn: () => void) => void;
    readonly [key: string]: unknown;
  }) => any;
  readonly afterPublish?: (ctx: {
    readonly commit: any;
    readonly editor: Editor;
    readonly [key: string]: unknown;
  }) => void;
  readonly api?: (ctx: {
    readonly editor: Editor;
    readonly options: any;
    readonly plugin: any;
    readonly state: any;
    readonly store: any;
    readonly [key: string]: unknown;
  }) => Record<string, unknown>;
  readonly commands?: (ctx: {
    readonly around: (
      cmd: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly next: ((...args: any[]) => any) & {
          readonly after: (...args: any[]) => any;
        };
        readonly state: {
          readonly nodes: any;
          readonly root: (name: string) => any;
          readonly roots: () => ReadonlyArray<{
            readonly owners: readonly any[];
            readonly root: string;
            readonly [key: string]: unknown;
          }>;
          readonly selection: any;
          readonly transaction: ((
            fn: (tx: import('./transaction').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('./transaction').Transaction) => void
            ) => any;
          };
          readonly [key: string]: unknown;
        };
        readonly tx: import('./transaction').Transaction;
        readonly [key: string]: unknown;
      }) => any
    ) => any;
    readonly editor: Editor;
    readonly handle: (
      cmd: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly state: {
          readonly nodes: any;
          readonly root: (name: string) => any;
          readonly roots: () => ReadonlyArray<{
            readonly owners: readonly any[];
            readonly root: string;
            readonly [key: string]: unknown;
          }>;
          readonly selection: any;
          readonly transaction: ((
            fn: (tx: import('./transaction').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('./transaction').Transaction) => void
            ) => any;
          };
          readonly [key: string]: unknown;
        };
        readonly tx: import('./transaction').Transaction;
        readonly [key: string]: unknown;
      }) => any
    ) => any;
    readonly [key: string]: unknown;
  }) => Record<string, unknown> | readonly any[];
  readonly corrections?: ReadonlyArray<{
    readonly correct?: (ctx: {
      readonly editor: Editor;
      readonly entry: readonly [any, Path];
      readonly node: any;
      readonly path: Path;
      readonly tx: import('./transaction').Transaction;
      readonly [key: string]: unknown;
    }) => void;
    readonly event?: string;
    readonly [key: string]: unknown;
  }>;
  readonly decorate?:
    | ((...args: any[]) => any)
    | {
        readonly observe?: (ctx: {
          readonly editor: Editor;
          readonly refresh: (opts?: any) => void;
          readonly store: any;
          readonly [key: string]: unknown;
        }) => any;
        readonly read?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly node: any;
          readonly path: Path;
          readonly view: any;
          readonly [key: string]: unknown;
        }) => any;
        readonly static?: boolean;
        readonly [key: string]: unknown;
      };
  readonly effects?: (ctx: {
    readonly afterPublish: (
      fn: (c: {
        readonly commit: any;
        readonly editor: Editor;
        readonly [key: string]: unknown;
      }) => void
    ) => void;
    readonly editor: Editor;
    readonly [key: string]: unknown;
  }) => any;
  readonly effectTypes?: readonly any[];
  readonly formats?:
    | ((ctx: any) => any)
    | {
        readonly html?: {
          readonly prepareDocument?: (ctx: {
            readonly document: {
              readonly querySelectorAll: <
                T = import('./editor-types').DOMElementLike,
              >(
                selector: string
              ) => Iterable<T> & {
                readonly length: number;
                readonly [index: number]: T;
              };
              readonly [key: string]: unknown;
            };
            readonly editor?: Editor;
            readonly [key: string]: unknown;
          }) => any;
          readonly [key: string]: unknown;
        };
        readonly [key: string]: unknown;
      };
  readonly inject?: {
    readonly nodeProps?:
      | ((ctx: {
          readonly editor: Editor;
          readonly element: any;
          readonly nodeProps: any;
          readonly nodeValue: any;
          readonly path: Path;
          readonly props: any;
          readonly [key: string]: unknown;
        }) => any)
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: {
            readonly editor: Editor;
            readonly element: any;
            readonly nodeProps: any;
            readonly path: Path;
            readonly [key: string]: unknown;
          }) => boolean;
          readonly transformProps?: (ctx: {
            readonly editor: Editor;
            readonly element: any;
            readonly nodeProps: any;
            readonly nodeValue: any;
            readonly path: Path;
            readonly props: any;
            readonly [key: string]: unknown;
          }) => any;
          readonly [key: string]: unknown;
        };
    readonly [key: string]: unknown;
  };
  readonly invariants?: ReadonlyArray<{
    readonly correct?: (ctx: {
      readonly editor: Editor;
      readonly entry: readonly [any, Path];
      readonly node: any;
      readonly path: Path;
      readonly tx: import('./transaction').Transaction;
      readonly [key: string]: unknown;
    }) => void;
    readonly event?: string;
    readonly [key: string]: unknown;
  }>;
  readonly normalize?:
    | ((ctx: {
        readonly editor: Editor;
        readonly entry: readonly [any, Path];
        readonly tx: import('./transaction').Transaction;
      }) => void)
    | ReadonlyArray<{
        readonly correct?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly tx: import('./transaction').Transaction;
        }) => void;
        readonly event?: string;
        readonly [key: string]: unknown;
      }>;
  readonly on?: {
    readonly commit?: (ctx: {
      readonly commit: import('./types').Commit;
      readonly editor: Editor;
      readonly [key: string]: unknown;
    }) => void;
    readonly [key: string]: unknown;
  };
  readonly read?: (ctx: {
    readonly document: any;
    readonly editor: Editor;
    readonly state: any;
    readonly [key: string]: unknown;
  }) => Record<string, unknown>;
  readonly readMiddleware?: (ctx: {
    readonly around: (
      read: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly next: (...args: any[]) => any;
        readonly state: any;
        readonly [key: string]: unknown;
      }) => any
    ) => any;
    readonly [key: string]: unknown;
  }) => readonly any[];
  readonly reads?: (ctx: {
    readonly around: (
      read: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly next: (...args: any[]) => any;
        readonly state: any;
        readonly [key: string]: unknown;
      }) => any
    ) => any;
    readonly [key: string]: unknown;
  }) => Record<string, unknown> | readonly any[];
  readonly render?: Record<string, unknown>;
  readonly rules?: Record<string, unknown> | readonly any[];
  readonly schema?: ((ctx: any) => any) | Record<string, unknown>;
  readonly shortcuts?: Record<string, unknown>;
  readonly slots?: {
    readonly afterEditable?: (slotProps: {
      readonly editableRef: any;
      readonly editor?: Editor;
      readonly [key: string]: unknown;
    }) => any;
    readonly wrapNodeChildren?: (ctx: {
      readonly editor: Editor;
      readonly element: any;
      readonly path: Path;
      readonly [key: string]: unknown;
    }) =>
      | ((props: {
          readonly children: any;
          readonly [key: string]: unknown;
        }) => any)
      | undefined;
    readonly [key: string]: unknown;
  };
  readonly update?: (ctx: {
    readonly editor: Editor;
    readonly tx: import('./transaction').Transaction;
    readonly view: any;
    readonly [key: string]: unknown;
  }) => Record<string, unknown>;
  readonly viewState?: (() => any) | Record<string, unknown>;
  readonly [key: string]: unknown;
}

/** Standard override fields supported by every plugin's `configure` call. */
export interface PluginConfigureExtras {
  readonly component?: any;
  readonly decorate?: any;
  readonly editOnly?: boolean | Readonly<Record<string, unknown>>;
  readonly enabled?: boolean;
  readonly initialState?: Record<string, unknown>;
  readonly inject?: {
    readonly nodeProps?: {
      readonly nodeKey?: string;
      readonly query?: (ctx: {
        readonly editor: Editor;
        readonly element: any;
        readonly nodeProps: any;
        readonly path: Path;
        readonly [key: string]: unknown;
      }) => boolean;
      readonly transformProps?: (ctx: {
        readonly editor: Editor;
        readonly element: any;
        readonly nodeValue: any;
        readonly path: Path;
        readonly props: any;
        readonly [key: string]: unknown;
      }) => any;
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly inputRules?: readonly any[];
  readonly nodeProps?: any;
  readonly override?: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  readonly placeholder?:
    | string
    | ((ctx: {
        readonly editor: Editor;
        readonly node: any;
        readonly path: Path;
        readonly type: string;
        readonly [key: string]: unknown;
      }) => any);
  readonly render?: any;
  readonly rules?: any;
  readonly shortcuts?: any;
  readonly slots?: any;
  readonly targetPlugins?: readonly any[];
}

/** Merged options type accepted when configuring a plugin with custom and standard extras. */
export type ConfigureOptions<TOptions> = [TOptions[keyof TOptions]] extends [
  never,
]
  ? PluginConfigureExtras
  : Partial<TOptions> & Omit<PluginConfigureExtras, keyof TOptions>;

/** Plugin handle paired with explicit option overrides from handle.configure. */
export interface ConfiguredPlugin<THandle extends AnyPluginHandle> {
  readonly __configured: true;
  readonly handle: THandle;
  readonly key: THandle['key'];
  readonly name: THandle['key'];
  readonly options: ConfigureOptions<THandle['defaultOptions']>;
  readonly schema?: any;
}

// Nominal O(1) PluginHandle: carries its own generic types without intersecting across a kit.
/** O(1) nominal handle carrying a plugin key, options, commands, API, and state. */
export interface PluginHandle<
  TKey extends string,
  TOptions,
  TNode extends ElementNode | TextNode,
  TCommands extends Record<string, (...args: any[]) => any>,
  TApi extends object,
  TState extends object = Record<string, never>,
  TConfig = unknown,
> {
  readonly __nodeType?: TNode;
  readonly __pluginConfig?: TConfig;
  readonly configure: (
    options: ConfigureOptions<TOptions>
  ) => ConfiguredPlugin<
    PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState, TConfig>
  >;
  readonly defaultOptions: TOptions;
  extend<
    TExtOptions = Record<string, never>,
    TExtCommands extends Record<string, (...args: any[]) => any> = Record<
      string,
      never
    >,
    TExtApi extends object = Record<string, never>,
    TExtState extends object = Record<string, never>,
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
  ): PluginHandle<
    TKey,
    TOptions & TExtOptions,
    TNode,
    TCommands & TExtCommands,
    TApi & TExtApi,
    TState & TExtState,
    TConfig
  >;
  extend<TExt extends PluginExtendResult>(
    ext:
      | ((ctx: {
          readonly editor: Editor;
          readonly plugin: PluginHandle<
            TKey,
            TOptions,
            TNode,
            TCommands,
            TApi,
            TState,
            TConfig
          >;
          readonly schema: any;
          readonly store: StateStore<TState>;
          readonly [key: string]: unknown;
        }) => TExt)
      | TExt
  ): PluginHandle<
    TKey,
    TOptions,
    TNode,
    TCommands,
    TApi &
      (TExt extends {
        readonly api: (...args: any[]) => infer A extends object;
      }
        ? A
        : Record<string, never>),
    TState,
    TConfig
  >;
  readonly key: TKey;
  readonly name: TKey;
  readonly of: (
    editor: Editor
  ) => PluginHandleAccess<TOptions, TCommands, TApi, TState>;
  readonly schema?: any;
  readonly slots?: any;
  readonly spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>;
}

/** Erased nominal PluginHandle type for heterogeneous plugin arrays. */
export type AnyPluginHandle = PluginHandle<any, any, any, any, any, any, any>;
/** Union of a plugin handle or a configured plugin entry accepted by createKit. */
export type AnyPlugin =
  | AnyPluginHandle
  | ConfiguredPlugin<any>
  | {
      readonly key?: string;
      readonly name?: string;
    };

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

const VALID_PLUGIN_SPEC_KEYS = new Set(
  '__nodeType activate afterPublish api capabilities commands component contributions corrections dataTransferFormats decorate dependencies dom editOnly effectTypes effects formats initialState initialViewState inject inputRules invariants key node nodeProps normalize on options override placeholder read readMiddleware reads render renderStatic rules schema shortcuts slots stateFields targetPlugins update viewState'.split(
    ' '
  )
);

const VALID_SHORTCUT_SPEC_KEYS = new Set(
  'handler keys preventDefault priority readOnly'.split(' ')
);
const SHORTCUT_MODIFIERS: Readonly<
  Record<string, 'Alt' | 'Ctrl' | 'Meta' | 'Mod' | 'Shift'>
> = {
  alt: 'Alt',
  cmd: 'Meta',
  command: 'Meta',
  control: 'Ctrl',
  ctrl: 'Ctrl',
  meta: 'Meta',
  mod: 'Mod',
  opt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
};
const SHORTCUT_MODIFIER_ORDER = [
  'Mod',
  'Meta',
  'Ctrl',
  'Alt',
  'Shift',
] as const;
const SHORTCUT_KEY_ALIASES: Readonly<Record<string, string>> = {
  del: 'delete',
  down: 'arrowdown',
  esc: 'escape',
  left: 'arrowleft',
  return: 'enter',
  right: 'arrowright',
  up: 'arrowup',
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object');

const asArr = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObj(value) || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function extractEntryCombos(rawKey: string, rawKeys: unknown): string[] | null {
  if (rawKeys === null) return null;
  if (typeof rawKeys === 'string') return [rawKeys];
  if (Array.isArray(rawKeys)) {
    return rawKeys.filter((k): k is string => typeof k === 'string');
  }
  return [rawKey];
}

/** Normalizes a shortcut combo to canonical Mod+Alt+Shift+<key> form. */
export function normalizeShortcutCombo(
  combo: string,
  pluginKey = '<unknown>'
): string {
  const fail = (msg: string): never => {
    throw new TypeError(`Plugin "${pluginKey}" ${msg}`);
  };
  if (typeof combo !== 'string' || combo.length === 0) {
    fail('shortcut combo must be non-empty');
  }
  // Support literal '+' key ("+" or "Mod++") matching formatShortcut()
  const rawParts =
    combo === '+'
      ? ['+']
      : combo.endsWith('++')
        ? [...combo.slice(0, -2).split('+'), '+']
        : combo.split('+');
  const parts = rawParts.map((p, idx, arr) =>
    idx === arr.length - 1 && p === ' ' ? ' ' : p.trim()
  );
  if (parts.some((p) => p.length === 0)) {
    fail(`has malformed shortcut combo "${combo}"`);
  }
  const mods = new Set<'Alt' | 'Ctrl' | 'Meta' | 'Mod' | 'Shift'>();
  let keyPart = '';
  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i];
    const mod = SHORTCUT_MODIFIERS[raw.toLowerCase()];
    if (i === parts.length - 1) {
      if (mod) fail(`shortcut "${combo}" is missing a non-modifier key`);
      const lowered = raw.toLowerCase();
      keyPart = SHORTCUT_KEY_ALIASES[lowered] ?? lowered;
    } else if (mod) {
      if (mods.has(mod)) {
        fail(`has duplicate modifier "${mod}" in shortcut "${combo}"`);
      }
      mods.add(mod);
    } else {
      fail(`has unknown modifier "${raw}" in shortcut "${combo}"`);
    }
  }
  return [...SHORTCUT_MODIFIER_ORDER.filter((m) => mods.has(m)), keyPart].join(
    '+'
  );
}

/** Parses a plugin shortcuts map into normalized keyboard shortcut entries. */
export function extractShortcutEntries<TOptions, TState extends object>(
  shortcuts: Readonly<Record<string, unknown>> | undefined,
  pluginKey: string
): Array<{
  readonly combo: string;
  readonly handler: PluginShortcutHandler<TOptions, TState>;
  readonly priority: number;
  readonly readOnly: boolean;
}> {
  return parseShortcuts<TOptions, TState>(shortcuts, pluginKey, false);
}

function parseShortcuts<TOptions, TState extends object>(
  shortcuts: unknown,
  pluginKey: string,
  strict: boolean
): Array<{
  readonly combo: string;
  readonly handler: PluginShortcutHandler<TOptions, TState>;
  readonly priority: number;
  readonly readOnly: boolean;
}> {
  if (shortcuts === undefined) return [];
  const fail = (msg: string): never => {
    throw new TypeError(`Plugin "${pluginKey}" ${msg}`);
  };
  if (!isPlainObject(shortcuts)) {
    if (strict) fail('shortcuts must be an object');
    return [];
  }
  const seen = strict ? new Set<string>() : null;
  const entries: Array<{
    readonly combo: string;
    readonly handler: PluginShortcutHandler<TOptions, TState>;
    readonly priority: number;
    readonly readOnly: boolean;
  }> = [];
  const pushCombo = (
    rawCombo: string,
    handler?: PluginShortcutHandler<TOptions, TState>,
    readOnly = false,
    priority = 0
  ) => {
    const combo = normalizeShortcutCombo(rawCombo, pluginKey);
    if (seen) {
      if (seen.has(combo)) fail(`has duplicate shortcut combo "${combo}"`);
      seen.add(combo);
    } else if (handler) {
      entries.push({ combo, handler, priority, readOnly });
    }
  };

  for (const [rawKey, binding] of Object.entries(shortcuts)) {
    if (binding === null || binding === undefined) continue;
    if (typeof binding === 'function') {
      pushCombo(rawKey, binding as PluginShortcutHandler<TOptions, TState>);
      continue;
    }
    if (!isPlainObject(binding)) {
      if (strict) {
        fail(
          `shortcut "${rawKey}" must be a function or { handler?, keys?, readOnly? }`
        );
      }
      continue;
    }
    if (strict) {
      for (const k of Object.keys(binding)) {
        if (!VALID_SHORTCUT_SPEC_KEYS.has(k)) {
          throw new TypeError(
            `Unknown shortcut key "${k}" on plugin "${pluginKey}" shortcut "${rawKey}"`
          );
        }
      }
      if (
        (!('keys' in binding) || binding.handler !== undefined) &&
        typeof binding.handler !== 'function'
      ) {
        fail(`shortcut "${rawKey}" handler must be a function`);
      }
      if (
        binding.readOnly !== undefined &&
        typeof binding.readOnly !== 'boolean'
      ) {
        fail(`shortcut "${rawKey}" readOnly must be a boolean`);
      }
      if (
        binding.priority !== undefined &&
        (typeof binding.priority !== 'number' ||
          !Number.isFinite(binding.priority))
      ) {
        fail(`shortcut "${rawKey}" priority must be a finite number`);
      }
    }
    const combos = extractEntryCombos(rawKey, binding.keys);
    if (!combos) continue;
    if (seen) {
      for (const c of combos) pushCombo(c);
      continue;
    }
    const handler: PluginShortcutHandler<TOptions, TState> =
      typeof binding.handler === 'function'
        ? (binding.handler as PluginShortcutHandler<TOptions, TState>)
        : (ctx) => {
            const inst = ctx.editor.plugin({ key: pluginKey });
            const cmd =
              (inst.commands as Record<string, unknown>)[rawKey] ??
              (inst.update as unknown as Record<string, unknown>)[rawKey] ??
              (inst.api as Record<string, unknown>)[rawKey];
            return typeof cmd === 'function'
              ? (cmd as () => boolean | void)()
              : false;
          };
    const readOnly = binding.readOnly === true;
    const priority =
      typeof binding.priority === 'number' && Number.isFinite(binding.priority)
        ? binding.priority
        : 0;
    for (const c of combos) pushCombo(c, handler, readOnly, priority);
  }
  return entries;
}

function tryNormalizeShortcutCombo(raw: string): string | null {
  try {
    return normalizeShortcutCombo(raw);
  } catch {
    return null;
  }
}

/** Merges base and override plugin shortcut maps while handling null removals. */
export function mergeShortcutsMaps<TOptions, TState extends object>(
  base: Readonly<Record<string, unknown>> | undefined,
  override: Readonly<Record<string, unknown>> | undefined,
  pluginKey: string
): Record<string, PluginShortcutBinding<TOptions, TState>> | undefined {
  if (!base && !override) return undefined;
  const merged: Record<string, PluginShortcutBinding<TOptions, TState>> = {};

  const applyMap = (src: Readonly<Record<string, unknown>> | undefined) => {
    if (!src || !isPlainObject(src)) return;
    for (const [rawKey, binding] of Object.entries(src)) {
      if (binding === undefined) continue;
      if (binding === null) {
        const combo = tryNormalizeShortcutCombo(rawKey);
        if (combo !== null && combo !== rawKey) delete merged[combo];
        (merged as Record<string, unknown>)[rawKey] = null;
        continue;
      }
      if (typeof binding === 'function') {
        const combo = normalizeShortcutCombo(rawKey, pluginKey);
        merged[combo] = binding as PluginShortcutBinding<TOptions, TState>;
        continue;
      }
      if (!isPlainObject(binding)) continue;
      const existingNamed =
        Object.hasOwn(merged, rawKey) &&
        isPlainObject(merged[rawKey]) &&
        'keys' in merged[rawKey]
          ? merged[rawKey]
          : undefined;
      if ('keys' in binding || existingNamed) {
        if (binding.keys === null) {
          delete merged[rawKey];
          continue;
        }
        merged[rawKey] = existingNamed
          ? { ...existingNamed, ...binding }
          : { ...binding };
        continue;
      }
      const combo = normalizeShortcutCombo(rawKey, pluginKey);
      merged[combo] = (
        binding.readOnly === true || binding.priority !== undefined
          ? {
              handler: binding.handler,
              ...(binding.priority !== undefined
                ? { priority: binding.priority }
                : {}),
              ...(binding.readOnly === true ? { readOnly: true } : {}),
            }
          : binding.handler
      ) as PluginShortcutBinding<TOptions, TState>;
    }
  };

  applyMap(base);
  applyMap(override);
  return merged;
}

function normalizeShortcutsMap<TOptions, TState extends object>(
  shortcuts: Readonly<Record<string, unknown>> | undefined,
  pluginKey: string
): Record<string, PluginShortcutBinding<TOptions, TState>> | undefined {
  return mergeShortcutsMaps<TOptions, TState>(undefined, shortcuts, pluginKey);
}

function assertClosedPluginSpec(
  input: unknown,
  context: 'definePlugin' | 'extend',
  pluginKey?: string
): void {
  if (!isPlainObject(input)) {
    throw new TypeError(`${context}() requires a plain object`);
  }
  const label =
    pluginKey ??
    (typeof input.key === 'string' && input.key.length > 0
      ? input.key
      : '<unknown>');
  for (const k of Object.keys(input)) {
    if (context === 'extend' && k === 'key') {
      throw new TypeError(`Plugin "${label}" .extend() cannot override "key"`);
    }
    if (!VALID_PLUGIN_SPEC_KEYS.has(k)) {
      throw new TypeError(
        `Unknown plugin spec key "${k}" in ${context}() for plugin "${label}"`
      );
    }
  }
  if (
    context === 'definePlugin' &&
    (typeof input.key !== 'string' || input.key.length === 0)
  ) {
    throw new TypeError('definePlugin() requires a non-empty string key');
  }
  parseShortcuts(input.shortcuts, label, true);
}

interface HandleMeta {
  act?: ReadonlyArray<(ctx: Record<string, unknown>) => unknown>;
  extFns?: ReadonlyArray<(ctx: any) => PluginExtendResult>;
  lineage?: symbol;
  parent?: AnyPluginHandle;
  step?: { readonly ext: unknown; readonly parent: AnyPluginHandle };
}

const HANDLE_META = new WeakMap<AnyPluginHandle, HandleMeta>();
const SPEC_LINEAGE = new WeakMap<object, symbol>();

function ensureHandleMeta(handle: AnyPluginHandle): HandleMeta {
  let meta = HANDLE_META.get(handle);
  if (!meta) {
    meta = {};
    HANDLE_META.set(handle, meta);
  }
  return meta;
}

function readHandleMeta(handle: AnyPluginHandle): HandleMeta | undefined {
  return HANDLE_META.get(handle) ?? HANDLE_META.get(unwrapBaseHandle(handle));
}

const MERGED_COMMANDS_BRAND = Symbol('platejs.vnext.mergedCommands');
const MERGED_READS_BRAND = Symbol('platejs.vnext.mergedReads');

interface DualPluginBundle {
  readonly map: Record<string, unknown>;
  readonly middlewares: readonly unknown[];
}

interface BrandedDualBundle extends DualPluginBundle {
  readonly [MERGED_COMMANDS_BRAND]?: true;
  readonly [MERGED_READS_BRAND]?: true;
}

function extractDualBundle(
  raw: unknown,
  brand: typeof MERGED_COMMANDS_BRAND | typeof MERGED_READS_BRAND
): DualPluginBundle {
  if (!raw || typeof raw !== 'object') {
    return { map: {}, middlewares: [] };
  }
  const rec = raw as BrandedDualBundle;
  if (rec[brand] === true) {
    return { map: { ...rec.map }, middlewares: [...rec.middlewares] };
  }
  if (Array.isArray(raw)) {
    const map: Record<string, unknown> = {};
    for (const k of Object.keys(raw)) {
      if (/^\d+$/.test(k)) continue;
      map[k] = (raw as unknown as Record<string, unknown>)[k];
    }
    return { map, middlewares: [...raw] };
  }
  return { map: { ...(raw as Record<string, unknown>) }, middlewares: [] };
}

function combineDualResult(
  a: unknown,
  b: unknown,
  brand: typeof MERGED_COMMANDS_BRAND | typeof MERGED_READS_BRAND
): BrandedDualBundle {
  const ba = extractDualBundle(a, brand);
  const bb = extractDualBundle(b, brand);
  return {
    [brand]: true as const,
    map: { ...ba.map, ...bb.map },
    middlewares: [...ba.middlewares, ...bb.middlewares],
  };
}

/** Extracts separated named commands and around() middleware entries from a plugin commands() result. */
export function extractCommandBundle(raw: unknown): DualPluginBundle {
  return extractDualBundle(raw, MERGED_COMMANDS_BRAND);
}

/** Extracts separated named read helpers and around() middleware entries from a plugin reads() result. */
export function extractReadBundle(raw: unknown): DualPluginBundle {
  return extractDualBundle(raw, MERGED_READS_BRAND);
}

function composeOptionalFns<TArgs extends readonly unknown[]>(
  a: ((...args: TArgs) => unknown) | undefined,
  b: ((...args: TArgs) => unknown) | undefined
): ((...args: TArgs) => void) | undefined {
  if (!a) return b;
  if (!b) return a;
  return (...args: TArgs) => {
    a(...args);
    b(...args);
  };
}

function composeRecordFnMaps(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined
): Record<string, unknown> | undefined {
  if (!a && !b) return undefined;
  const out: Record<string, unknown> = { ...a };
  if (b) {
    for (const [k, v] of Object.entries(b)) {
      const prev = out[k];
      out[k] =
        typeof prev === 'function' && typeof v === 'function'
          ? (...args: unknown[]) => {
              (prev as (...x: unknown[]) => unknown)(...args);
              (v as (...x: unknown[]) => unknown)(...args);
            }
          : v;
    }
  }
  return out;
}

function composeObjectFactory(
  a:
    | Readonly<Record<string, unknown>>
    | (() => Readonly<Record<string, unknown>>)
    | undefined,
  b:
    | Readonly<Record<string, unknown>>
    | (() => Readonly<Record<string, unknown>>)
    | undefined
): (() => Readonly<Record<string, unknown>>) | undefined {
  if (!a && !b) return undefined;
  return () => ({
    ...(typeof a === 'function' ? a() : (a ?? {})),
    ...(typeof b === 'function' ? b() : (b ?? {})),
  });
}

function unwrapBaseHandle(handle: AnyPluginHandle): AnyPluginHandle {
  let cur: AnyPluginHandle = handle;
  while (true) {
    const { base } = cur as { readonly base?: AnyPluginHandle };
    if (!base || base === cur) break;
    cur = base;
  }
  return cur;
}

/** Returns registered function-form .extend((ctx) => ...) thunks in inheritance order. */
export function getPluginExtendFns(
  handle: AnyPluginHandle
): ReadonlyArray<(ctx: any) => PluginExtendResult> {
  const direct = HANDLE_META.get(handle)?.extFns;
  return direct && direct.length > 0
    ? direct
    : (HANDLE_META.get(unwrapBaseHandle(handle))?.extFns ?? []);
}

/** Returns ordered activate() functions accumulated across object-form .extend() chains. */
export function getPluginActivateSteps(
  handle: AnyPluginHandle
): ReadonlyArray<(ctx: Record<string, unknown>) => unknown> {
  const steps = readHandleMeta(handle)?.act;
  if (steps) return steps;
  const unwrapped = unwrapBaseHandle(handle);
  return typeof unwrapped.spec.activate === 'function'
    ? [unwrapped.spec.activate]
    : [];
}

/** Checks whether a plugin handle derives from a given ancestor handle. */
export function isDescendantHandle(
  candidate: AnyPluginHandle,
  ancestor: AnyPluginHandle
): boolean {
  const target = unwrapBaseHandle(ancestor);
  let cur: AnyPluginHandle | undefined = unwrapBaseHandle(candidate);
  if (cur === target && candidate !== ancestor) return true;
  cur = HANDLE_META.get(cur)?.parent;
  while (cur) {
    const unwrapped = unwrapBaseHandle(cur);
    if (cur === ancestor || unwrapped === target) return true;
    cur = HANDLE_META.get(unwrapped)?.parent;
  }
  return false;
}

function mergeSiblingHandles(
  existing: AnyPluginHandle,
  incoming: AnyPluginHandle
): AnyPluginHandle {
  if (incoming === existing || isDescendantHandle(existing, incoming)) {
    return existing;
  }
  if (isDescendantHandle(incoming, existing)) return incoming;
  const existingAncestors = new Set<AnyPluginHandle>();
  let cur: AnyPluginHandle | undefined = unwrapBaseHandle(existing);
  while (cur) {
    existingAncestors.add(cur);
    const parent: AnyPluginHandle | undefined = HANDLE_META.get(cur)?.parent;
    cur = parent ? unwrapBaseHandle(parent) : undefined;
  }
  const replaySteps: unknown[] = [];
  let walk: AnyPluginHandle | undefined = unwrapBaseHandle(incoming);
  while (walk && !existingAncestors.has(walk)) {
    const step = HANDLE_META.get(walk)?.step;
    if (!step) break;
    replaySteps.push(step.ext);
    walk = unwrapBaseHandle(step.parent);
  }
  if (replaySteps.length === 0) return incoming;
  let merged: AnyPluginHandle = existing;
  for (let i = replaySteps.length - 1; i >= 0; i -= 1) {
    merged = merged.extend(replaySteps[i] as any);
  }
  return merged;
}

/** Returns the direct parent handle from which this handle was extended, if any. */
export function getPluginParent(
  handle: AnyPluginHandle
): AnyPluginHandle | undefined {
  return readHandleMeta(handle)?.parent;
}

/** Returns the nominal lineage symbol identifying a plugin handle family. */
export function getPluginLineage(handle: AnyPluginHandle): symbol {
  let id = HANDLE_META.get(handle)?.lineage;
  if (!id) {
    const unwrapped = unwrapBaseHandle(handle);
    if (unwrapped !== handle) {
      id = getPluginLineage(unwrapped);
    } else {
      const specId =
        unwrapped.spec && typeof unwrapped.spec === 'object'
          ? SPEC_LINEAGE.get(unwrapped.spec)
          : undefined;
      id = specId ?? Symbol(handle.key);
    }
    ensureHandleMeta(handle).lineage = id;
    if (handle.spec && typeof handle.spec === 'object') {
      SPEC_LINEAGE.set(handle.spec, id);
    }
  }
  return id;
}
/** Phantom type witness for declaring a plugin's element or text node type without casts. */
export function pluginNodeType<T extends ElementNode | TextNode>():
  | T
  | undefined {
  return undefined;
}

/** Creates a bare handle bound to an existing plugin lineage for compartment deactivation. */
export function createDeactivationHandle(lineage: symbol): AnyPluginHandle {
  return createPluginHandle({ key: '__compartment_deactivate__' }, lineage);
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
  TApi extends object = Record<string, never>,
  TState extends object = Record<string, never>,
>(
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  assertClosedPluginSpec(spec, 'definePlugin');
  const normalizedSpec = spec.shortcuts
    ? {
        ...spec,
        shortcuts: normalizeShortcutsMap(spec.shortcuts, spec.key),
      }
    : spec;
  return createPluginHandle(normalizedSpec, Symbol(spec.key));
}

const EXTEND_ARRAY_KEYS =
  'contributions corrections dependencies inputRules invariants'.split(' ');
const EXTEND_OBJ_KEYS = 'dom inject node slots'.split(' ');
const EXTEND_OBJ_FN_KEYS = 'api read stateFields update'.split(' ');
const EXTEND_OBJ_FACTORY_KEYS = 'initialState initialViewState viewState'.split(
  ' '
);

function mergePluginSpecs(
  baseSpec: Record<string, unknown>,
  extSpec: Record<string, unknown>,
  baseHandle: AnyPluginHandle,
  defaultOptions: unknown
): {
  readonly mergedSpec: Record<string, unknown>;
  readonly nextActSteps: ReadonlyArray<
    (ctx: Record<string, unknown>) => unknown
  >;
} {
  const merged: Record<string, unknown> = {
    ...baseSpec,
    ...extSpec,
    key: baseSpec.key,
    options: {
      ...(defaultOptions as Record<string, unknown>),
      ...((extSpec.options ?? {}) as Record<string, unknown>),
    },
  };

  for (const k of EXTEND_ARRAY_KEYS) {
    const a = baseSpec[k] as readonly unknown[] | undefined;
    const b = extSpec[k] as readonly unknown[] | undefined;
    merged[k] = a || b ? [...(a ?? []), ...(b ?? [])] : undefined;
  }
  for (const k of EXTEND_OBJ_KEYS) {
    const a = baseSpec[k] as Record<string, unknown> | undefined;
    const b = extSpec[k] as Record<string, unknown> | undefined;
    merged[k] = a || b ? { ...a, ...b } : undefined;
  }
  for (const k of EXTEND_OBJ_FN_KEYS) {
    const a = baseSpec[k] as ((...args: unknown[]) => unknown) | undefined;
    const b = extSpec[k] as ((...args: unknown[]) => unknown) | undefined;
    merged[k] =
      a || b
        ? (...args: unknown[]) => {
            const aRes = a ? a(...args) : undefined;
            const aObj =
              aRes && typeof aRes === 'object'
                ? (aRes as Record<string, unknown>)
                : undefined;
            let bArgs = args;
            if (
              (k === 'api' || k === 'update') &&
              b &&
              aObj &&
              args[0] &&
              typeof args[0] === 'object'
            ) {
              const ctx = args[0] as Record<string, unknown>;
              const prev =
                ctx[k] && typeof ctx[k] === 'object'
                  ? (ctx[k] as Record<string, unknown>)
                  : undefined;
              bArgs = [{ ...ctx, [k]: { ...prev, ...aObj } }, ...args.slice(1)];
            }
            const bRes = b ? b(...bArgs) : undefined;
            const bObj =
              bRes && typeof bRes === 'object'
                ? (bRes as Record<string, unknown>)
                : undefined;
            return {
              ...aObj,
              ...bObj,
            };
          }
        : undefined;
  }
  for (const k of EXTEND_OBJ_FACTORY_KEYS) {
    merged[k] = composeObjectFactory(baseSpec[k] as any, extSpec[k] as any);
  }
  for (const [k, brand] of [
    ['commands', MERGED_COMMANDS_BRAND],
    ['reads', MERGED_READS_BRAND],
  ] as const) {
    const a = baseSpec[k];
    const b = extSpec[k];
    merged[k] =
      typeof a === 'function' || typeof b === 'function'
        ? (ctx: unknown) =>
            combineDualResult(
              typeof a === 'function' ? a(ctx) : undefined,
              typeof b === 'function' ? b(ctx) : undefined,
              brand
            )
        : (b ?? a);
  }

  const baseCaps = baseSpec.capabilities as
    | PluginCapabilitiesInput<any>
    | undefined;
  const extCaps = extSpec.capabilities as
    | PluginCapabilitiesInput<any>
    | undefined;
  merged.capabilities =
    baseCaps || extCaps
      ? (opts: unknown) => [
          ...resolveCapabilities(baseCaps, opts),
          ...resolveCapabilities(extCaps, opts),
        ]
      : undefined;

  const prevActSteps = getPluginActivateSteps(baseHandle);
  const nextActSteps =
    typeof extSpec.activate === 'function'
      ? [
          ...prevActSteps,
          extSpec.activate as (c: Record<string, unknown>) => unknown,
        ]
      : prevActSteps;
  merged.activate =
    nextActSteps.length <= 1
      ? nextActSteps[0]
      : (ctx: Record<string, unknown>) => {
          const cleanups = nextActSteps
            .map((f) => f(ctx))
            .filter((r): r is () => void => typeof r === 'function');
          return cleanups.length > 0
            ? () => {
                for (const fn of cleanups) fn();
              }
            : undefined;
        };

  for (const k of ['afterPublish', 'effects'] as const) {
    merged[k] = composeOptionalFns(baseSpec[k] as any, extSpec[k] as any);
  }
  for (const k of ['decorate', 'renderStatic', 'schema'] as const) {
    merged[k] = extSpec[k] ?? baseSpec[k];
  }
  merged.normalize =
    typeof baseSpec.normalize === 'function' &&
    typeof extSpec.normalize === 'function'
      ? composeOptionalFns(baseSpec.normalize as any, extSpec.normalize as any)
      : (extSpec.normalize ?? baseSpec.normalize);
  merged.on = composeRecordFnMaps(baseSpec.on as any, extSpec.on as any);
  merged.formats =
    typeof extSpec.formats === 'function'
      ? extSpec.formats
      : baseSpec.formats || extSpec.formats
        ? {
            ...(isObj(baseSpec.formats) ? baseSpec.formats : {}),
            ...(isObj(extSpec.formats) ? extSpec.formats : {}),
          }
        : undefined;
  merged.readMiddleware =
    typeof baseSpec.readMiddleware === 'function' &&
    typeof extSpec.readMiddleware === 'function'
      ? (ctx: unknown) => [
          ...asArr((baseSpec.readMiddleware as (c: unknown) => unknown)(ctx)),
          ...asArr((extSpec.readMiddleware as (c: unknown) => unknown)(ctx)),
        ]
      : (extSpec.readMiddleware ?? baseSpec.readMiddleware);
  merged.rules =
    Array.isArray(baseSpec.rules) || Array.isArray(extSpec.rules)
      ? [...asArr(baseSpec.rules), ...asArr(extSpec.rules)]
      : baseSpec.rules || extSpec.rules
        ? Object.assign({}, baseSpec.rules, extSpec.rules)
        : undefined;
  const pluginKey = baseSpec.key as string;
  merged.shortcuts =
    baseSpec.shortcuts || extSpec.shortcuts
      ? mergeShortcutsMaps(
          baseSpec.shortcuts as Readonly<Record<string, unknown>> | undefined,
          extSpec.shortcuts as Readonly<Record<string, unknown>> | undefined,
          pluginKey
        )
      : undefined;

  return { mergedSpec: merged, nextActSteps };
}

function createPluginHandle<
  const TKey extends string,
  TOptions,
  TNode extends ElementNode | TextNode,
  TCommands extends Record<string, (...args: any[]) => any>,
  TApi extends object,
  TState extends object,
>(
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>,
  lineage: symbol
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  const defaultOptions = (spec.options ?? {}) as TOptions;

  const handle: PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> = {
    configure: (options) => {
      if (!isPlainObject(options)) {
        throw new TypeError(
          `Plugin "${spec.key}" .configure() requires a plain object`
        );
      }
      return Object.freeze({
        __configured: true as const,
        handle,
        key: spec.key,
        name: spec.key,
        options: Object.freeze({ ...options }) as ConfigureOptions<TOptions>,
        ...(spec.schema !== undefined ? { schema: spec.schema } : {}),
        slots: {
          ...spec.slots,
          ...(options as { readonly slots?: Record<string, unknown> }).slots,
        },
      });
    },
    defaultOptions,
    extend: <
      TExtOptions = Record<string, never>,
      TExtCommands extends Record<string, (...args: any[]) => any> = Record<
        string,
        never
      >,
      TExtApi extends object = Record<string, never>,
      TExtState extends object = Record<string, never>,
    >(
      ext:
        | Partial<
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
        | ((ctx: any) => PluginExtendResult)
        | PluginExtendResult
    ) => {
      const prevMeta = HANDLE_META.get(handle);
      let nextSpec: any;
      let nextAct = prevMeta?.act;
      let nextExtFns = prevMeta?.extFns;
      if (typeof ext === 'function') {
        nextSpec = { ...spec };
        nextExtFns = [...(nextExtFns ?? []), ext];
      } else {
        assertClosedPluginSpec(ext, 'extend', spec.key);
        const res = mergePluginSpecs(
          spec as unknown as Record<string, unknown>,
          ext,
          handle,
          defaultOptions
        );
        nextSpec = res.mergedSpec;
        nextAct = res.nextActSteps;
      }
      const extended = createPluginHandle(nextSpec, lineage);
      const meta = ensureHandleMeta(extended);
      meta.parent = handle;
      meta.step = { ext, parent: handle };
      if (nextAct) meta.act = nextAct;
      if (nextExtFns && nextExtFns.length > 0) meta.extFns = nextExtFns;
      return extended as unknown as PluginHandle<
        TKey,
        TOptions & TExtOptions,
        TNode,
        TCommands & TExtCommands,
        TApi & TExtApi,
        TState & TExtState
      >;
    },
    key: spec.key,
    name: spec.key,
    of: (editor) =>
      editor._resolvePlugin(spec.key, handle) as PluginHandleAccess<
        TOptions,
        TCommands,
        TApi,
        TState
      >,
    ...(spec.schema !== undefined ? { schema: spec.schema } : {}),
    slots: spec.slots ?? {},
    spec,
  };

  const meta = ensureHandleMeta(handle);
  meta.lineage = lineage;
  if (spec && typeof spec === 'object') {
    SPEC_LINEAGE.set(spec, lineage);
  }
  if (typeof spec.activate === 'function' && !meta.act) {
    meta.act = [spec.activate];
  }
  return Object.freeze(handle);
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
  readonly compartmentPlugins?: ReadonlyMap<string, readonly string[]>;
  readonly components: ReadonlyMap<string, unknown>;
  readonly domElementSpecs: ReadonlyMap<
    string,
    NonNullable<PluginDOMConfig['element']>
  >;
  readonly domLeafSpecs: ReadonlyArray<NonNullable<PluginDOMConfig['leaf']>>;
  readonly explicitSchemaConfig?: SchemaIdentityConfig;
  readonly hookMask: number;
  readonly injects: ReadonlyArray<{
    readonly inject: Record<string, unknown>;
    readonly options?: Record<string, unknown>;
    readonly pluginKey: string;
    readonly targetPlugins?: readonly string[];
  }>;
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
  readonly schemaConfig?: SchemaIdentityConfig;
  readonly shortcuts: ReadonlyMap<
    string,
    Array<{
      readonly handler: PluginShortcutHandler;
      readonly pluginKey: string;
      readonly priority?: number;
      readonly readOnly: boolean;
    }>
  >;
  readonly slots: ReadonlyMap<
    string,
    ReadonlyArray<{
      readonly component: unknown;
      readonly pluginKey: string;
    }>
  >;
}

const MERGEABLE_OPTION_KEYS = new Set([
  'decorate',
  'initialState',
  'render',
  'shortcuts',
  'slots',
]);

function mergeDefinedOptions(
  base: Record<string, unknown>,
  override: Record<string, unknown> | null
): Record<string, unknown> {
  const out = { ...base };
  if (override) {
    for (const k of Object.keys(override)) {
      const nextVal = override[k];
      if (nextVal !== undefined) {
        const prevVal = out[k];
        if (
          MERGEABLE_OPTION_KEYS.has(k) &&
          isPlainObject(prevVal) &&
          isPlainObject(nextVal)
        ) {
          out[k] = { ...prevVal, ...nextVal };
        } else {
          out[k] = nextVal;
        }
      }
    }
  }
  return out;
}

const isCompartmentKey = (key: string): boolean =>
  key.startsWith('compartment:');

function extractCompartmentPlugins(
  options: Record<string, unknown>
): AnyPlugin[] {
  const out: AnyPlugin[] = [];
  const visit = (item: unknown): void => {
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.key === 'string' ||
      (isConfiguredPlugin(item as AnyPlugin) &&
        typeof (item as ConfiguredPlugin<any>).handle.key === 'string')
    ) {
      out.push(item as AnyPlugin);
    }
  };
  visit(options.input);
  return out;
}

function collectPlugins(
  inputs: readonly AnyPlugin[],
  seen: Map<string, CompiledPluginEntry>,
  visiting: Set<string>,
  visitingStack: string[],
  ordered: CompiledPluginEntry[],
  isDependency = false,
  compartmentPlugins?: Map<string, string[]>
): void {
  for (const raw of inputs) {
    const configured = isConfiguredPlugin(raw);
    const handle = configured ? raw.handle : raw;
    const { key } = handle;
    const overrideOptions = configured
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
      // Never downgrade an already-registered descendant extension handle back to its base ancestor,
      // and merge sibling extensions (same lineage, neither ancestor of the other) so neither is dropped.
      const upgradedHandle = mergeSiblingHandles(existing.handle, handle);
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
    if (visiting.has(key)) {
      const cycleStart = visitingStack.indexOf(key);
      const cyclePath = [...visitingStack.slice(cycleStart), key].join(' -> ');
      throw new Error(`Circular plugin dependency: ${cyclePath}`);
    }
    visiting.add(key);
    visitingStack.push(key);

    if (handle.spec.dependencies?.length) {
      collectPlugins(
        handle.spec.dependencies,
        seen,
        visiting,
        visitingStack,
        ordered,
        true,
        compartmentPlugins
      );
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

    if (isCompartmentKey(key)) {
      const inner = extractCompartmentPlugins(mergedOptions);
      const beforeKeys = new Set(seen.keys());
      if (inner.length > 0) {
        collectPlugins(
          inner,
          seen,
          visiting,
          visitingStack,
          ordered,
          isDependency,
          compartmentPlugins
        );
      }
      if (compartmentPlugins) {
        const owned = new Set<string>();
        for (const innerItem of inner) {
          const innerKey = isConfiguredPlugin(innerItem)
            ? innerItem.handle.key
            : innerItem.key;
          owned.add(innerKey);
        }
        for (const seenKey of seen.keys()) {
          if (!beforeKeys.has(seenKey)) owned.add(seenKey);
        }
        compartmentPlugins.set(key, [...owned]);
      }
    }

    visitingStack.pop();
    visiting.delete(key);
  }
}

/** Optional configuration passed when compiling a plugin kit. */
export interface CreateKitOptions {
  readonly schema?: SchemaIdentityConfig;
}

// Compiled ONCE at module scope; O(P) flat compilation with zero per-editor work.
/** Compiles a plugin list into a flat, reusable CompiledKit. */
export function createKit(
  plugins: readonly AnyPlugin[],
  options?: CreateKitOptions
): CompiledKit {
  const seen = new Map<string, CompiledPluginEntry>();
  const ordered: CompiledPluginEntry[] = [];
  const compartmentPlugins = new Map<string, string[]>();
  collectPlugins(
    plugins,
    seen,
    new Set(),
    [],
    ordered,
    false,
    compartmentPlugins
  );

  // Apply cross-plugin `override: { [targetKey]: { ... } }` after all plugins
  // are collected so install order between source and target never matters.
  for (const rawEntry of ordered) {
    const entry = seen.get(rawEntry.key) ?? rawEntry;
    const specOverride = (
      entry.handle.spec as unknown as Record<string, unknown>
    ).override;
    const optOverride = entry.options.override;
    for (const overrideMap of [specOverride, optOverride]) {
      if (!isPlainObject(overrideMap)) continue;
      for (const [targetKey, targetPatch] of Object.entries(overrideMap)) {
        if (!isPlainObject(targetPatch)) continue;
        const target = seen.get(targetKey);
        if (!target) continue;
        seen.set(targetKey, {
          ...target,
          options: mergeDefinedOptions(target.options, targetPatch),
        });
      }
    }
  }

  const pluginsOrdered = ordered.map((e) => seen.get(e.key) ?? e);

  const schemaDefs: NodeSchema[] = [];
  const nodeTypeOwners = new Map<string, string>();
  const mergedSchemaDraft: Record<string, unknown> = options?.schema
    ? { ...options.schema }
    : {};
  let hasMergedSchemaConfig = options?.schema !== undefined;
  const capabilities: Array<CapabilitySlot<any, any>> = [];
  const seenCaps = new Set<symbol>();
  const domElementSpecs = new Map<
    string,
    NonNullable<PluginDOMConfig['element']>
  >();
  const domLeafSpecs: Array<NonNullable<PluginDOMConfig['leaf']>> = [];
  const components = new Map<string, unknown>();
  const injects: Array<{
    readonly inject: Record<string, unknown>;
    readonly options?: Record<string, unknown>;
    readonly pluginKey: string;
    readonly targetPlugins?: readonly string[];
  }> = [];
  const slotsMap = new Map<
    string,
    Array<{
      readonly component: unknown;
      readonly pluginKey: string;
    }>
  >();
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
      readonly handler: PluginShortcutHandler;
      readonly pluginKey: string;
      readonly priority?: number;
      readonly readOnly: boolean;
    }>
  >();

  let hookMask = 0;

  const getOrInit = <V>(map: Map<string, V>, key: string, init: () => V): V => {
    let val = map.get(key);
    if (val === undefined) {
      val = init();
      map.set(key, val);
    }
    return val;
  };

  const extractContentRuleMeta = (
    rawContent: unknown
  ): {
    readonly content?: string;
    readonly contentMax?: number;
    readonly contentMin?: number;
    readonly contentPrefix?: ReadonlyArray<{
      readonly properties: Readonly<Record<string, unknown>>;
      readonly type: string;
    }>;
    readonly defaultChild?: string;
  } => {
    if (typeof rawContent === 'string') return { content: rawContent };
    if (!isObj(rawContent)) return {};
    if (Array.isArray(rawContent.prefix) && rawContent.prefix.length > 0) {
      const prefixSlots: Array<{
        readonly properties: Readonly<Record<string, unknown>>;
        readonly type: string;
      }> = [];
      for (const rawSlot of rawContent.prefix) {
        if (!isObj(rawSlot)) continue;
        const slotEl = rawSlot.element;
        const slotType =
          (typeof rawSlot.type === 'string' && rawSlot.type.length > 0
            ? rawSlot.type
            : undefined) ??
          (typeof slotEl === 'string' && slotEl.length > 0
            ? slotEl
            : isObj(slotEl) && typeof slotEl.type === 'string'
              ? slotEl.type
              : isObj(slotEl) && typeof slotEl.key === 'string'
                ? slotEl.key
                : undefined);
        if (!slotType) continue;
        const slotProps = isObj(rawSlot.properties)
          ? Object.freeze({ ...rawSlot.properties })
          : Object.freeze({});
        prefixSlots.push(
          Object.freeze({ properties: slotProps, type: slotType })
        );
      }
      const remMeta =
        rawContent.remainder !== undefined
          ? extractContentRuleMeta(rawContent.remainder)
          : {};
      return {
        ...remMeta,
        ...(prefixSlots.length > 0
          ? { contentPrefix: Object.freeze(prefixSlots) }
          : {}),
      };
    }
    const rawDefault = rawContent.default;
    const defaultChild =
      isObj(rawDefault) && typeof rawDefault.type === 'string'
        ? rawDefault.type
        : undefined;
    const contentMax =
      typeof rawContent.max === 'number' &&
      Number.isSafeInteger(rawContent.max) &&
      rawContent.max >= 0
        ? rawContent.max
        : undefined;
    const contentMin =
      typeof rawContent.min === 'number' &&
      Number.isSafeInteger(rawContent.min) &&
      rawContent.min >= 0
        ? rawContent.min
        : undefined;
    const allowed = isObj(rawContent.allowed) ? rawContent.allowed : rawContent;
    let content: string | undefined;
    if (allowed.kind === 'text') {
      content = 'text';
    } else if (allowed.kind === 'inline') {
      content = 'inline';
    } else if (allowed.kind === 'any' && Array.isArray(allowed.rules)) {
      const tokens: string[] = [];
      for (const r of allowed.rules) {
        if (!isObj(r)) continue;
        if (r.kind === 'text') tokens.push('text');
        else if (
          r.kind === 'inline' ||
          (r.kind === 'group' && r.group === 'inline')
        ) {
          tokens.push('inline');
        } else if (r.kind === 'type' && typeof r.type === 'string') {
          tokens.push(r.type);
        } else if (r.kind === 'group' && typeof r.group === 'string') {
          tokens.push(r.group);
        }
      }
      if (tokens.length > 0) content = tokens.join(' | ');
    } else if (allowed.kind === 'openBlocks') {
      content = 'block+';
    } else if (allowed.kind === 'type' && typeof allowed.type === 'string') {
      content = allowed.type;
    } else if (
      (allowed.kind === 'types' || allowed.kind === 'elements') &&
      Array.isArray(allowed.types)
    ) {
      const types = allowed.types.filter(
        (t): t is string => typeof t === 'string' && t.length > 0
      );
      if (types.length > 0) content = types.join(' | ');
    } else if (allowed.kind === 'group' && typeof allowed.group === 'string') {
      content = allowed.group;
    }
    return {
      ...(content !== undefined ? { content } : {}),
      ...(contentMax !== undefined ? { contentMax } : {}),
      ...(contentMin !== undefined ? { contentMin } : {}),
      ...(defaultChild !== undefined ? { defaultChild } : {}),
    };
  };

  const extractSchemaNodeDef = (
    spec: PluginSpec<any, any, any, any, any, any>,
    fallbackType: string,
    opts?: Readonly<Record<string, unknown>>
  ): NodeSchema | null => {
    let rawSchema: Record<string, unknown> | null = null;
    if (typeof spec.schema === 'function') {
      try {
        const baseInitialState =
          typeof spec.initialState === 'function'
            ? spec.initialState()
            : spec.initialState && typeof spec.initialState === 'object'
              ? (spec.initialState as Record<string, unknown>)
              : {};
        const optInitialState =
          opts?.initialState && typeof opts.initialState === 'object'
            ? (opts.initialState as Record<string, unknown>)
            : {};
        const evaluated = (
          spec.schema as (ctx: Record<string, unknown>) => unknown
        )({
          initialState: { ...baseInitialState, ...optInitialState },
          options: opts ?? {},
          plugins: {
            blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
            inlineContent: () => ({ allowed: { kind: 'inline' } }),
          },
        });
        if (evaluated && typeof evaluated === 'object') {
          rawSchema = evaluated as Record<string, unknown>;
        }
      } catch {
        rawSchema = null;
      }
    } else if (spec.schema && typeof spec.schema === 'object') {
      rawSchema = spec.schema as Record<string, unknown>;
    }
    const rawElement =
      rawSchema && rawSchema.element && typeof rawSchema.element === 'object'
        ? (rawSchema.element as Record<string, unknown>)
        : null;
    if (!spec.node && !rawElement) return null;

    const elVoid = rawElement?.void;
    const elInline = rawElement?.inline;
    const elKind = typeof rawElement?.kind === 'string' ? rawElement.kind : '';
    const elType =
      typeof rawElement?.type === 'string'
        ? rawElement.type
        : (spec.node?.type ?? fallbackType);

    const isVoid =
      spec.node?.void === true ||
      elVoid === true ||
      typeof elVoid === 'string' ||
      elKind === 'void';
    const isInline =
      spec.node?.inline === true ||
      elInline === true ||
      elVoid === 'inline' ||
      elVoid === 'markable-inline' ||
      elKind === 'inline';
    const contentMeta = extractContentRuleMeta(rawElement?.content);
    const content = spec.node?.content ?? contentMeta.content;
    const contentMax = spec.node?.contentMax ?? contentMeta.contentMax;
    const contentMin = spec.node?.contentMin ?? contentMeta.contentMin;
    const contentPrefix = spec.node?.contentPrefix ?? contentMeta.contentPrefix;
    const defaultChild = spec.node?.defaultChild ?? contentMeta.defaultChild;
    const contentRoots =
      rawElement?.contentRoots && typeof rawElement.contentRoots === 'object'
        ? (rawElement.contentRoots as
            | readonly string[]
            | Readonly<Record<string, unknown>>)
        : spec.node?.contentRoots;
    const group =
      spec.node?.group ??
      (typeof rawElement?.group === 'string' ? rawElement.group : undefined);
    const groups =
      spec.node?.groups ??
      (Array.isArray(rawElement?.groups)
        ? rawElement.groups.filter((g): g is string => typeof g === 'string')
        : undefined);
    const rawElementProps =
      rawElement?.properties && typeof rawElement.properties === 'object'
        ? (rawElement.properties as Readonly<Record<string, unknown>>)
        : undefined;
    const rawSchemaProps =
      rawSchema?.properties && typeof rawSchema.properties === 'object'
        ? (rawSchema.properties as Readonly<Record<string, unknown>>)
        : undefined;
    const properties =
      rawElementProps || rawSchemaProps
        ? {
            ...spec.node?.properties,
            ...rawSchemaProps,
            ...rawElementProps,
          }
        : spec.node?.properties;

    const isObject = spec.node?.object === true || rawElement?.object === true;
    const blockContent =
      typeof rawElement?.blockContent === 'boolean'
        ? rawElement.blockContent
        : spec.node?.blockContent;
    const slice =
      rawElement?.slice && typeof rawElement.slice === 'object'
        ? (rawElement.slice as NodeSchema['slice'])
        : spec.node?.slice;

    return {
      ...spec.node,
      ...(blockContent !== undefined ? { blockContent } : {}),
      ...(content !== undefined ? { content } : {}),
      ...(contentMax !== undefined ? { contentMax } : {}),
      ...(contentMin !== undefined ? { contentMin } : {}),
      ...(contentPrefix !== undefined ? { contentPrefix } : {}),
      ...(contentRoots !== undefined ? { contentRoots } : {}),
      ...(defaultChild !== undefined ? { defaultChild } : {}),
      ...(group !== undefined ? { group } : {}),
      ...(groups !== undefined && groups.length > 0 ? { groups } : {}),
      ...(isInline ? { inline: true } : {}),
      ...(elVoid === 'markable-inline' ? { markableVoid: true } : {}),
      ...(isObject ? { object: true } : {}),
      ...(properties !== undefined ? { properties } : {}),
      ...(slice !== undefined ? { slice } : {}),
      type: elType,
      ...(isVoid ? { void: true } : {}),
    };
  };

  const evaluateRawSpecSchema = (
    spec: PluginSpec<any, any, any, any, any, any>,
    opts?: Readonly<Record<string, unknown>>
  ): Record<string, unknown> | null => {
    if (typeof spec.schema === 'function') {
      try {
        const baseInitialState =
          typeof spec.initialState === 'function'
            ? spec.initialState()
            : spec.initialState && typeof spec.initialState === 'object'
              ? (spec.initialState as Record<string, unknown>)
              : {};
        const optInitialState =
          opts?.initialState && typeof opts.initialState === 'object'
            ? (opts.initialState as Record<string, unknown>)
            : {};
        const evaluated = (
          spec.schema as (ctx: Record<string, unknown>) => unknown
        )({
          initialState: { ...baseInitialState, ...optInitialState },
          options: opts ?? {},
          plugins: {
            blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
            inlineContent: () => ({ allowed: { kind: 'inline' } }),
          },
        });
        return evaluated && typeof evaluated === 'object'
          ? (evaluated as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return isObj(spec.schema) ? spec.schema : null;
  };

  const normalizeSchemaPropertiesList = (
    rawProps: unknown
  ): readonly unknown[] | undefined => {
    if (Array.isArray(rawProps)) return rawProps;
    if (!isObj(rawProps)) return undefined;
    const list: unknown[] = [];
    for (const [propKey, desc] of Object.entries(rawProps)) {
      if (!isObj(desc)) continue;
      if (desc.placement === 'element' || desc.placement === 'text') {
        list.push(
          typeof desc.key === 'string' && desc.key.length > 0
            ? desc
            : { ...desc, key: propKey }
        );
      } else {
        list.push({
          key: propKey,
          placement: 'element',
          value: desc,
        });
      }
    }
    return list.length > 0 ? list : undefined;
  };

  for (const entry of pluginsOrdered) {
    const { spec } = entry.handle;
    const opts = entry.options;
    const schemaNode = extractSchemaNodeDef(spec, spec.key, opts);
    const nodeType = schemaNode?.type ?? spec.node?.type ?? spec.key;
    const rawDocSchema = evaluateRawSpecSchema(spec, opts);

    if (schemaNode) {
      const prevOwner = nodeTypeOwners.get(nodeType);
      if (prevOwner !== undefined && prevOwner !== entry.key) {
        throw new Error(
          `Duplicate node type "${nodeType}" owned by plugins "${prevOwner}" and "${entry.key}"`
        );
      }
      nodeTypeOwners.set(nodeType, entry.key);
      schemaDefs.push(schemaNode);
    }
    if (rawDocSchema) {
      if (isObj(rawDocSchema.elements)) {
        for (const [elType, rawEl] of Object.entries(rawDocSchema.elements)) {
          if (!isObj(rawEl) || nodeTypeOwners.has(elType)) continue;
          const elVoid = rawEl.void;
          const elInline = rawEl.inline;
          const elKind = typeof rawEl.kind === 'string' ? rawEl.kind : '';
          const isVoid =
            elVoid === true || typeof elVoid === 'string' || elKind === 'void';
          const isInline =
            elInline === true ||
            elVoid === 'inline' ||
            elVoid === 'markable-inline' ||
            elKind === 'inline';
          const contentMeta = extractContentRuleMeta(rawEl.content);
          const {
            content,
            contentMax,
            contentMin,
            contentPrefix,
            defaultChild,
          } = contentMeta;
          const contentRoots =
            rawEl.contentRoots && typeof rawEl.contentRoots === 'object'
              ? (rawEl.contentRoots as
                  | readonly string[]
                  | Readonly<Record<string, unknown>>)
              : undefined;
          const group =
            typeof rawEl.group === 'string' ? rawEl.group : undefined;
          const groups = Array.isArray(rawEl.groups)
            ? rawEl.groups.filter((g): g is string => typeof g === 'string')
            : undefined;
          const properties =
            rawEl.properties && typeof rawEl.properties === 'object'
              ? (rawEl.properties as Readonly<Record<string, unknown>>)
              : undefined;
          const isObject = rawEl.object === true;
          const blockContent =
            typeof rawEl.blockContent === 'boolean'
              ? rawEl.blockContent
              : undefined;
          const isReadOnly = rawEl.readOnly === true;
          const isSelectable =
            typeof rawEl.selectable === 'boolean'
              ? rawEl.selectable
              : undefined;
          const elSlice =
            rawEl.slice && typeof rawEl.slice === 'object'
              ? (rawEl.slice as NodeSchema['slice'])
              : undefined;
          nodeTypeOwners.set(elType, entry.key);
          schemaDefs.push({
            ...(blockContent !== undefined ? { blockContent } : {}),
            ...(content !== undefined ? { content } : {}),
            ...(contentMax !== undefined ? { contentMax } : {}),
            ...(contentMin !== undefined ? { contentMin } : {}),
            ...(contentPrefix !== undefined ? { contentPrefix } : {}),
            ...(contentRoots !== undefined ? { contentRoots } : {}),
            ...(defaultChild !== undefined ? { defaultChild } : {}),
            ...(group !== undefined ? { group } : {}),
            ...(groups !== undefined && groups.length > 0 ? { groups } : {}),
            ...(isInline ? { inline: true } : {}),
            ...(elVoid === 'markable-inline' ? { markableVoid: true } : {}),
            ...(isObject ? { object: true } : {}),
            ...(properties !== undefined ? { properties } : {}),
            ...(isReadOnly ? { readOnly: true } : {}),
            ...(isSelectable !== undefined ? { selectable: isSelectable } : {}),
            ...(elSlice !== undefined ? { slice: elSlice } : {}),
            type: elType,
            ...(isVoid ? { void: true } : {}),
          });
        }
      }
      if (!schemaNode && isObj(rawDocSchema.mark)) {
        const rawMark = rawDocSchema.mark;
        const markKey =
          typeof rawMark.key === 'string' && rawMark.key.length > 0
            ? rawMark.key
            : entry.key;
        const markValue = isObj(rawMark.property)
          ? rawMark.property
          : { kind: 'boolean' };
        const markProp = {
          key: markKey,
          lifecycle: {
            inclusive: rawMark.inclusive !== false,
            split:
              typeof rawMark.split === 'string' ? rawMark.split : 'preserve',
            typeChange:
              typeof rawMark.typeChange === 'string'
                ? rawMark.typeChange
                : 'preserve-if-allowed',
          },
          placement: 'text',
          value: markValue,
        };
        const prevProps = Array.isArray(mergedSchemaDraft.properties)
          ? (mergedSchemaDraft.properties as readonly unknown[])
          : [];
        mergedSchemaDraft.properties = [...prevProps, markProp];
        hasMergedSchemaConfig = true;
      }
      const nextProps = !schemaNode
        ? normalizeSchemaPropertiesList(rawDocSchema.properties)
        : undefined;
      if (
        rawDocSchema.unknown !== undefined ||
        typeof rawDocSchema.id === 'string' ||
        rawDocSchema.root !== undefined ||
        rawDocSchema.roots !== undefined ||
        nextProps !== undefined
      ) {
        const prevProps = Array.isArray(mergedSchemaDraft.properties)
          ? (mergedSchemaDraft.properties as readonly unknown[])
          : undefined;
        const combinedProps =
          prevProps && nextProps
            ? [...nextProps, ...prevProps]
            : (prevProps ?? nextProps);
        if (
          mergedSchemaDraft.id === undefined &&
          typeof rawDocSchema.id === 'string'
        ) {
          mergedSchemaDraft.id = rawDocSchema.id;
        }
        if (
          mergedSchemaDraft.version === undefined &&
          typeof rawDocSchema.version === 'number'
        ) {
          mergedSchemaDraft.version = rawDocSchema.version;
        }
        if (
          mergedSchemaDraft.unknown === undefined &&
          rawDocSchema.unknown !== undefined
        ) {
          mergedSchemaDraft.unknown = rawDocSchema.unknown;
        }
        if (
          mergedSchemaDraft.root === undefined &&
          rawDocSchema.root !== undefined
        ) {
          mergedSchemaDraft.root = rawDocSchema.root;
        }
        if (isObj(rawDocSchema.roots)) {
          mergedSchemaDraft.roots = {
            ...(isObj(mergedSchemaDraft.roots) ? mergedSchemaDraft.roots : {}),
            ...rawDocSchema.roots,
          };
        }
        if (combinedProps !== undefined) {
          mergedSchemaDraft.properties = combinedProps;
        }
        hasMergedSchemaConfig = true;
      }
    }
    if (spec.capabilities) {
      for (const cap of resolveCapabilities(spec.capabilities, opts)) {
        if (!seenCaps.has(cap.id)) {
          seenCaps.add(cap.id);
          capabilities.push(cap);
          hookMask |= cap.hookMask;
        }
      }
    }
    const configuredDom = opts.dom as PluginDOMConfig | undefined;
    const elSpec = configuredDom?.element ?? spec.dom?.element;
    if (elSpec) domElementSpecs.set(nodeType, elSpec);
    const resolvedComponent =
      opts.component ??
      (opts.render as Record<string, unknown> | undefined)?.node ??
      spec.component ??
      spec.render?.node;
    if (resolvedComponent !== undefined) {
      components.set(nodeType, resolvedComponent);
      if (entry.key !== nodeType) {
        components.set(entry.key, resolvedComponent);
      }
      const isLeafPlugin = !schemaNode && !spec.node?.type;
      let registeredComponentLeafSpec = false;
      if (
        typeof resolvedComponent === 'string' &&
        resolvedComponent.length > 0
      ) {
        const intrinsicTag = resolvedComponent;
        if (isLeafPlugin && !configuredDom?.leaf) {
          const markKey = entry.key;
          domLeafSpecs.push((marks) =>
            marks[markKey] ? { tags: [intrinsicTag] } : {}
          );
          registeredComponentLeafSpec = true;
        } else if (!isLeafPlugin && !configuredDom?.element) {
          domElementSpecs.set(nodeType, () => ({ tag: intrinsicTag }));
        }
      }
      const compDomSpec = (
        resolvedComponent as {
          readonly domSpec?: (ctx: Record<string, unknown>) => unknown;
        }
      ).domSpec;
      if (typeof compDomSpec === 'function') {
        if (isLeafPlugin && !configuredDom?.leaf) {
          const markKey = entry.key;
          domLeafSpecs.push((marks, leaf, path) => {
            if (!marks[markKey]) return {};
            const res = compDomSpec({ leaf, marks, path, text: leaf });
            return isObj(res) ? res : {};
          });
          registeredComponentLeafSpec = true;
        } else if (!isLeafPlugin && !configuredDom?.element) {
          const fallbackSpec = domElementSpecs.get(nodeType);
          domElementSpecs.set(nodeType, (el, path) => {
            const res = compDomSpec({ element: el, path });
            return isObj(res) && typeof res.tag === 'string'
              ? (res as unknown as DOMElementSpecHint)
              : (fallbackSpec?.(el, path) ?? { tag: 'div' });
          });
        }
      }
      if (registeredComponentLeafSpec) {
        opts.__componentLeafSpecRegistered = true;
      }
    }
    const rawFormatsSource = opts.formats ?? spec.formats;
    let resolvedFormats: Record<string, unknown> | null = null;
    if (typeof rawFormatsSource === 'function') {
      try {
        const evaluated = (
          rawFormatsSource as (ctx: Record<string, unknown>) => unknown
        )({
          defineFormats: (f: unknown) => f,
          options: opts,
          schema: {
            key: entry.key,
            type: nodeType,
          },
        });
        if (isObj(evaluated)) resolvedFormats = evaluated;
      } catch {
        resolvedFormats = null;
      }
    } else if (isObj(rawFormatsSource)) {
      resolvedFormats = rawFormatsSource;
    }
    if (resolvedFormats) {
      const isMarkFormat = !schemaNode && !spec.node?.type;
      const codecKey = isMarkFormat ? entry.key : nodeType;
      for (const [format, codec] of Object.entries(resolvedFormats)) {
        if (!isObj(codec)) continue;
        getOrInit(codecs, format, () => new Map()).set(codecKey, {
          ...codec,
          __isMark: isMarkFormat,
          __key: codecKey,
        });
      }
    }
    const renderStatic =
      (opts.renderStatic as PluginSpec<any, any>['renderStatic'] | undefined) ??
      spec.renderStatic;
    if (renderStatic) {
      renderStaticByType.set(nodeType, { options: opts, render: renderStatic });
    }
    const specRec = spec as unknown as Record<string, unknown>;
    const pluginTargetPlugins =
      (Array.isArray(opts.targetPlugins)
        ? (opts.targetPlugins as readonly string[])
        : undefined) ??
      (Array.isArray(specRec.targetPlugins)
        ? (specRec.targetPlugins as readonly string[])
        : undefined);
    const skipBaseDomLeaf = Boolean(opts.__componentLeafSpecRegistered);
    const mergedShortcuts =
      spec.shortcuts || isObj(opts.shortcuts)
        ? mergeShortcutsMaps(
            spec.shortcuts as Readonly<Record<string, unknown>> | undefined,
            isObj(opts.shortcuts)
              ? (opts.shortcuts as Readonly<Record<string, unknown>>)
              : undefined,
            entry.key
          )
        : undefined;
    for (const item of parseShortcuts(mergedShortcuts, entry.key, false)) {
      getOrInit(shortcuts, item.combo, () => []).push({
        handler: item.handler,
        pluginKey: entry.key,
        ...(item.priority !== 0 ? { priority: item.priority } : {}),
        readOnly: item.readOnly,
      });
    }
    const specSlots = isObj(specRec.slots) ? specRec.slots : undefined;
    const optsSlots = isObj(opts.slots) ? opts.slots : undefined;
    if (specSlots || optsSlots) {
      const mergedSlots = { ...specSlots, ...optsSlots };
      for (const [slotName, comp] of Object.entries(mergedSlots)) {
        if (comp !== undefined && comp !== null) {
          getOrInit(slotsMap, slotName, () => []).push({
            component: comp,
            pluginKey: entry.key,
          });
        }
      }
    }
    for (const [srcIdx, src] of (
      [spec as unknown as Record<string, unknown>, opts] as const
    ).entries()) {
      const domLeaf = (src.dom as PluginDOMConfig | undefined)?.leaf;
      if (domLeaf && !(srcIdx === 0 && skipBaseDomLeaf)) {
        domLeafSpecs.push(domLeaf);
      }
      for (const rule of asArr(src.inputRules)) {
        for (const item of Array.isArray(rule) ? rule : [rule]) {
          if (isObj(item)) inputRules.push(item as unknown as PluginInputRule);
        }
      }
      if (isObj(src.inject)) {
        const injectTargets = Array.isArray(src.inject.targetPlugins)
          ? (src.inject.targetPlugins as readonly string[])
          : pluginTargetPlugins;
        injects.push({
          inject: src.inject,
          options: opts,
          pluginKey: entry.key,
          ...(injectTargets ? { targetPlugins: injectTargets } : {}),
        });
      }
      if (isObj(src.nodeProps) || typeof src.nodeProps === 'function') {
        injects.push({
          inject: { nodeProps: src.nodeProps },
          options: opts,
          pluginKey: entry.key,
          ...(pluginTargetPlugins
            ? { targetPlugins: pluginTargetPlugins }
            : {}),
        });
      }
    }
  }

  capabilities.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
  for (const list of shortcuts.values()) {
    if (list.length > 1) {
      list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    }
  }

  const mergedSchemaConfig: SchemaIdentityConfig | undefined =
    hasMergedSchemaConfig ? mergedSchemaDraft : undefined;

  return Object.freeze({
    capabilities,
    codecs,
    ...(compartmentPlugins.size > 0 ? { compartmentPlugins } : {}),
    components,
    domElementSpecs,
    domLeafSpecs,
    ...(options?.schema !== undefined
      ? { explicitSchemaConfig: options.schema }
      : {}),
    hookMask,
    injects,
    inputRules,
    pluginsByKey: seen,
    pluginsOrdered,
    renderStaticByType,
    schema: compileSchema(schemaDefs, mergedSchemaConfig),
    ...(mergedSchemaConfig !== undefined
      ? { schemaConfig: mergedSchemaConfig }
      : {}),
    shortcuts,
    slots: slotsMap,
  });
}
