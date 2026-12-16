import { cloneValue } from './clone';
import type { Editor } from './editor-types';
import type { CapabilitySlot, CodecEntry } from './ports';
import { compileSchema, type CompiledSchema, type NodeSchema } from './schema';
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

/** Creates an observable reactive state store initialized from a value. */
export function createStateStore<TState extends object>(
  initial: TState
): StateStore<TState> {
  let state: TState = cloneValue(initial);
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
  readonly editor: Editor;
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
  readonly handler: PluginShortcutHandler<TOptions, TState>;
  readonly readOnly?: boolean;
}

/** Shortcut binding value accepted by PluginSpec.shortcuts. */
export type PluginShortcutBinding<
  TOptions = any,
  TState extends object = any,
> =
  | PluginShortcutHandler<TOptions, TState>
  | PluginShortcutSpec<TOptions, TState>;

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
  readonly read?: (ctx: Record<string, unknown>) => Record<string, unknown>;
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

export interface PluginConfigureExtras {
  readonly component?: any;
  readonly decorate?: any;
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

export type ConfigureOptions<TOptions> = [TOptions[keyof TOptions]] extends [
  never,
]
  ? PluginConfigureExtras
  : Partial<TOptions> & Omit<PluginConfigureExtras, keyof TOptions>;

/** Plugin handle paired with explicit option overrides from handle.configure. */
export interface ConfiguredPlugin<THandle extends AnyPluginHandle> {
  readonly __configured: true;
  readonly handle: THandle;
  readonly name: THandle['key'];
  readonly options: ConfigureOptions<THandle['defaultOptions']>;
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
> {
  readonly __nodeType?: TNode;
  readonly configure: (
    options: ConfigureOptions<TOptions>
  ) => ConfiguredPlugin<
    PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState>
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
    TState & TExtState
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
            TState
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
    TState
  >;
  readonly key: TKey;
  readonly name: TKey;
  readonly of: (
    editor: Editor
  ) => PluginHandleAccess<TOptions, TCommands, TApi, TState>;
  readonly spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>;
}

/** Erased nominal PluginHandle type for heterogeneous plugin arrays. */
export type AnyPluginHandle = PluginHandle<any, any, any, any, any, any>;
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

const VALID_PLUGIN_SPEC_KEYS = new Set<string>([
  '__nodeType',
  'activate',
  'afterPublish',
  'api',
  'capabilities',
  'commands',
  'component',
  'corrections',
  'decorate',
  'dependencies',
  'dom',
  'effects',
  'formats',
  'initialState',
  'initialViewState',
  'inject',
  'inputRules',
  'invariants',
  'key',
  'node',
  'nodeProps',
  'normalize',
  'on',
  'options',
  'placeholder',
  'read',
  'readMiddleware',
  'reads',
  'render',
  'renderStatic',
  'rules',
  'schema',
  'shortcuts',
  'slots',
  'stateFields',
  'targetPlugins',
  'update',
  'viewState',
]);

const VALID_SHORTCUT_SPEC_KEYS = new Set<string>([
  'handler',
  'keys',
  'preventDefault',
  'priority',
  'readOnly',
]);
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Normalizes a shortcut combo to canonical Mod+Alt+Shift+<key> form. */
export function normalizeShortcutCombo(
  combo: string,
  pluginKey = '<unknown>'
): string {
  if (typeof combo !== 'string' || combo.length === 0) {
    throw new TypeError(
      `Plugin "${pluginKey}" shortcut combo must be non-empty`
    );
  }
  // Support literal '+' key ("+" or "Mod++") matching formatShortcut()
  let parts: string[];
  if (combo === '+') {
    parts = ['+'];
  } else if (combo.endsWith('++')) {
    parts = [
      ...combo
        .slice(0, -2)
        .split('+')
        .map((p) => p.trim()),
      '+',
    ];
  } else {
    parts = combo
      .split('+')
      .map((p, idx, arr) =>
        idx === arr.length - 1 && p === ' ' ? ' ' : p.trim()
      );
  }
  if (parts.some((p) => p.length === 0)) {
    throw new TypeError(
      `Plugin "${pluginKey}" has malformed shortcut combo "${combo}"`
    );
  }
  const mods = new Set<'Alt' | 'Ctrl' | 'Meta' | 'Mod' | 'Shift'>();
  let keyPart: string | null = null;
  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i];
    const mod = SHORTCUT_MODIFIERS[raw.toLowerCase()];
    if (mod && i < parts.length - 1) {
      if (mods.has(mod)) {
        throw new TypeError(
          `Plugin "${pluginKey}" has duplicate modifier "${mod}" in shortcut "${combo}"`
        );
      }
      mods.add(mod);
    } else if (i === parts.length - 1) {
      if (mod) {
        throw new TypeError(
          `Plugin "${pluginKey}" shortcut "${combo}" is missing a non-modifier key`
        );
      }
      keyPart = raw.length === 1 ? raw.toLowerCase() : raw;
    } else {
      throw new TypeError(
        `Plugin "${pluginKey}" has unknown modifier "${raw}" in shortcut "${combo}"`
      );
    }
  }
  if (!keyPart) {
    throw new TypeError(
      `Plugin "${pluginKey}" has malformed shortcut combo "${combo}"`
    );
  }
  const ordered = SHORTCUT_MODIFIER_ORDER.filter((m) => mods.has(m));
  return [...ordered, keyPart].join('+');
}

function extractShortcutEntries<TOptions, TState extends object>(
  shortcuts: Readonly<Record<string, unknown>> | undefined,
  pluginKey: string
): Array<{
  readonly combo: string;
  readonly handler: PluginShortcutHandler<TOptions, TState>;
  readonly readOnly: boolean;
}> {
  if (!shortcuts || !isPlainObject(shortcuts)) return [];
  const entries: Array<{
    readonly combo: string;
    readonly handler: PluginShortcutHandler<TOptions, TState>;
    readonly readOnly: boolean;
  }> = [];
  for (const [rawKey, binding] of Object.entries(shortcuts)) {
    if (binding === null || binding === undefined) continue;
    if (typeof binding === 'function') {
      entries.push({
        combo: normalizeShortcutCombo(rawKey, pluginKey),
        handler: binding as PluginShortcutHandler<TOptions, TState>,
        readOnly: false,
      });
      continue;
    }
    if (!isPlainObject(binding)) continue;
    const rawKeys = binding.keys;
    if (rawKeys === null) continue;
    const combos: string[] =
      typeof rawKeys === 'string'
        ? [rawKeys]
        : Array.isArray(rawKeys)
          ? rawKeys.filter((k): k is string => typeof k === 'string')
          : [rawKey];
    const handler: PluginShortcutHandler<TOptions, TState> =
      typeof binding.handler === 'function'
        ? (binding.handler as PluginShortcutHandler<TOptions, TState>)
        : (ctx) => {
            const pluginInst = ctx.editor.plugin({ key: pluginKey });
            const cmd =
              (pluginInst.commands as Record<string, unknown>)[rawKey] ??
              (pluginInst.update as unknown as Record<string, unknown>)[rawKey];
            if (typeof cmd === 'function') {
              return (cmd as () => boolean | void)();
            }
            return false;
          };
    const readOnly = binding.readOnly === true;
    for (const c of combos) {
      entries.push({
        combo: normalizeShortcutCombo(c, pluginKey),
        handler,
        readOnly,
      });
    }
  }
  return entries;
}

function normalizeShortcutsMap<TOptions, TState extends object>(
  shortcuts: Readonly<Record<string, unknown>> | undefined,
  pluginKey: string
): Record<string, PluginShortcutBinding<TOptions, TState>> | undefined {
  if (!shortcuts) return undefined;
  const normalized: Record<
    string,
    PluginShortcutBinding<TOptions, TState>
  > = {};
  for (const item of extractShortcutEntries<TOptions, TState>(
    shortcuts,
    pluginKey
  )) {
    normalized[item.combo] = item.readOnly
      ? { handler: item.handler, readOnly: true }
      : item.handler;
  }
  return normalized;
}

function assertValidShortcuts(shortcuts: unknown, pluginKey: string): void {
  if (shortcuts === undefined) return;
  if (!isPlainObject(shortcuts)) {
    throw new TypeError(`Plugin "${pluginKey}" shortcuts must be an object`);
  }
  const seenCombos = new Set<string>();
  for (const rawKey of Object.keys(shortcuts)) {
    const entry = shortcuts[rawKey];
    if (entry === null || entry === undefined) continue;
    if (typeof entry === 'function') {
      const canonical = normalizeShortcutCombo(rawKey, pluginKey);
      if (seenCombos.has(canonical)) {
        throw new TypeError(
          `Plugin "${pluginKey}" has duplicate shortcut combo "${canonical}"`
        );
      }
      seenCombos.add(canonical);
      continue;
    }
    if (!isPlainObject(entry)) {
      throw new TypeError(
        `Plugin "${pluginKey}" shortcut "${rawKey}" must be a function or { handler?, keys?, readOnly? }`
      );
    }
    for (const k of Object.keys(entry)) {
      if (!VALID_SHORTCUT_SPEC_KEYS.has(k)) {
        throw new TypeError(
          `Unknown shortcut key "${k}" on plugin "${pluginKey}" shortcut "${rawKey}"`
        );
      }
    }
    const hasKeys = 'keys' in entry;
    if (!hasKeys && typeof entry.handler !== 'function') {
      throw new TypeError(
        `Plugin "${pluginKey}" shortcut "${rawKey}" requires a handler function`
      );
    }
    if (entry.handler !== undefined && typeof entry.handler !== 'function') {
      throw new TypeError(
        `Plugin "${pluginKey}" shortcut "${rawKey}" handler must be a function`
      );
    }
    if (entry.readOnly !== undefined && typeof entry.readOnly !== 'boolean') {
      throw new TypeError(
        `Plugin "${pluginKey}" shortcut "${rawKey}" readOnly must be a boolean`
      );
    }
    if (entry.keys === null) continue;
    const rawCombos: string[] =
      typeof entry.keys === 'string'
        ? [entry.keys]
        : Array.isArray(entry.keys)
          ? entry.keys.filter((k): k is string => typeof k === 'string')
          : [rawKey];
    for (const c of rawCombos) {
      const canonical = normalizeShortcutCombo(c, pluginKey);
      if (seenCombos.has(canonical)) {
        throw new TypeError(
          `Plugin "${pluginKey}" has duplicate shortcut combo "${canonical}"`
        );
      }
      seenCombos.add(canonical);
    }
  }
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
  assertValidShortcuts(input.shortcuts, label);
}

const HANDLE_LINEAGE = new WeakMap<AnyPluginHandle, symbol>();
const HANDLE_PARENT = new WeakMap<AnyPluginHandle, AnyPluginHandle>();
const HANDLE_EXTEND_FNS = new WeakMap<
  AnyPluginHandle,
  ReadonlyArray<(ctx: any) => PluginExtendResult>
>();
const HANDLE_EXT_STEP = new WeakMap<
  AnyPluginHandle,
  { readonly ext: unknown; readonly parent: AnyPluginHandle }
>();
const HANDLE_ACTIVATE_STEPS = new WeakMap<
  AnyPluginHandle,
  ReadonlyArray<(ctx: Record<string, unknown>) => unknown>
>();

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
  const direct = HANDLE_EXTEND_FNS.get(handle);
  if (direct && direct.length > 0) return direct;
  const unwrapped = unwrapBaseHandle(handle);
  return HANDLE_EXTEND_FNS.get(unwrapped) ?? [];
}

/** Returns ordered activate() functions accumulated across object-form .extend() chains. */
export function getPluginActivateSteps(
  handle: AnyPluginHandle
): ReadonlyArray<(ctx: Record<string, unknown>) => unknown> {
  const direct = HANDLE_ACTIVATE_STEPS.get(handle);
  if (direct) return direct;
  const unwrapped = unwrapBaseHandle(handle);
  const unwrappedSteps = HANDLE_ACTIVATE_STEPS.get(unwrapped);
  if (unwrappedSteps) return unwrappedSteps;
  return typeof unwrapped.spec.activate === 'function'
    ? [unwrapped.spec.activate]
    : [];
}

export function isDescendantHandle(
  candidate: AnyPluginHandle,
  ancestor: AnyPluginHandle
): boolean {
  const target = unwrapBaseHandle(ancestor);
  let cur: AnyPluginHandle | undefined = unwrapBaseHandle(candidate);
  if (cur === target && candidate !== ancestor) return true;
  cur = HANDLE_PARENT.get(cur);
  while (cur) {
    const unwrapped = unwrapBaseHandle(cur);
    if (cur === ancestor || unwrapped === target) return true;
    cur = HANDLE_PARENT.get(unwrapped);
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
  if (isDescendantHandle(incoming, existing)) {
    return incoming;
  }
  const existingAncestors = new Set<AnyPluginHandle>();
  let cur: AnyPluginHandle | undefined = unwrapBaseHandle(existing);
  while (cur) {
    existingAncestors.add(cur);
    cur = HANDLE_PARENT.get(cur);
    if (cur) cur = unwrapBaseHandle(cur);
  }
  const replaySteps: unknown[] = [];
  let walk: AnyPluginHandle | undefined = unwrapBaseHandle(incoming);
  while (walk && !existingAncestors.has(walk)) {
    const step = HANDLE_EXT_STEP.get(walk);
    if (!step) break;
    replaySteps.push(step.ext);
    walk = unwrapBaseHandle(step.parent);
  }
  if (replaySteps.length === 0) return incoming;
  replaySteps.reverse();
  let merged: AnyPluginHandle = existing;
  for (const ext of replaySteps) {
    merged = merged.extend(ext as any);
  }
  return merged;
}

/** Returns the direct parent handle from which this handle was extended, if any. */
export function getPluginParent(
  handle: AnyPluginHandle
): AnyPluginHandle | undefined {
  return (
    HANDLE_PARENT.get(handle) ?? HANDLE_PARENT.get(unwrapBaseHandle(handle))
  );
}

/** Returns the nominal lineage symbol identifying a plugin handle family. */
export function getPluginLineage(handle: AnyPluginHandle): symbol {
  let id = HANDLE_LINEAGE.get(handle);
  if (!id) {
    const unwrapped = unwrapBaseHandle(handle);
    if (unwrapped !== handle) {
      id = getPluginLineage(unwrapped);
    } else {
      id = Symbol(handle.key);
    }
    HANDLE_LINEAGE.set(handle, id);
  }
  return id;
}

function registerHandleLineage(handle: AnyPluginHandle, lineage: symbol): void {
  HANDLE_LINEAGE.set(handle, lineage);
}

/** Phantom type witness for declaring a plugin's element or text node type without casts. */
export function pluginNodeType<T extends ElementNode | TextNode>():
  | T
  | undefined {
  return undefined;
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
        name: spec.key,
        options: Object.freeze({ ...options }) as ConfigureOptions<TOptions>,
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
      if (typeof ext === 'function') {
        const extended = createPluginHandle({ ...spec }, lineage);
        HANDLE_PARENT.set(extended, handle);
        HANDLE_EXT_STEP.set(extended, { ext, parent: handle });
        const prevActSteps = HANDLE_ACTIVATE_STEPS.get(handle);
        if (prevActSteps) {
          HANDLE_ACTIVATE_STEPS.set(extended, prevActSteps);
        }
        const prevFns = HANDLE_EXTEND_FNS.get(handle) ?? [];
        HANDLE_EXTEND_FNS.set(extended, [...prevFns, ext]);
        return extended as unknown as PluginHandle<
          TKey,
          TOptions & TExtOptions,
          TNode,
          TCommands & TExtCommands,
          TApi & TExtApi,
          TState & TExtState
        >;
      }
      type MergedOpts = TOptions & TExtOptions;
      type MergedCmds = TCommands & TExtCommands;
      type MergedApi = TApi & TExtApi;
      type MergedState = TState & TExtState;
      const specExt = ext as Partial<
        Omit<
          PluginSpec<
            TKey,
            MergedOpts,
            TNode,
            TExtCommands,
            TExtApi,
            MergedState
          >,
          'key'
        >
      > & { readonly stateFields?: () => TExtState };
      assertClosedPluginSpec(specExt, 'extend', spec.key);

      const baseCaps = spec.capabilities;
      const extCaps = specExt.capabilities;
      const mergedCapabilities:
        | PluginCapabilitiesInput<MergedOpts>
        | undefined =
        baseCaps || extCaps
          ? (opts: MergedOpts) => [
              ...resolveCapabilities(baseCaps, opts),
              ...resolveCapabilities(extCaps, opts),
            ]
          : undefined;

      const prevActSteps = getPluginActivateSteps(handle);
      const nextActSteps =
        typeof specExt.activate === 'function'
          ? [...prevActSteps, specExt.activate]
          : prevActSteps;
      const mergedActivate: PluginSpec<
        TKey,
        MergedOpts,
        TNode,
        MergedCmds,
        MergedApi,
        MergedState
      >['activate'] =
        nextActSteps.length === 0
          ? undefined
          : nextActSteps.length === 1
            ? nextActSteps[0]
            : (ctx) => {
                const cleanups: Array<() => void> = [];
                for (const actFn of nextActSteps) {
                  const res = actFn(ctx);
                  if (typeof res === 'function') {
                    cleanups.push(res as () => void);
                  }
                }
                if (cleanups.length > 0) {
                  return () => {
                    for (const fn of cleanups) fn();
                  };
                }
                return undefined;
              };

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
        ...specExt,
        activate: mergedActivate,
        afterPublish: composeOptionalFns(
          spec.afterPublish,
          specExt.afterPublish
        ),
        api:
          spec.api || specExt.api
            ? (ctx) => ({
                ...(spec.api
                  ? spec.api(ctx as unknown as PluginContext<TOptions, TState>)
                  : ({} as TApi)),
                ...(specExt.api ? specExt.api(ctx) : ({} as TExtApi)),
              })
            : undefined,
        capabilities: mergedCapabilities,
        commands:
          spec.commands || specExt.commands
            ? (ctx) => {
                const a = spec.commands
                  ? spec.commands(
                      ctx as unknown as PluginContext<TOptions, TState>
                    )
                  : undefined;
                const b = specExt.commands ? specExt.commands(ctx) : undefined;
                return combineDualResult(
                  a,
                  b,
                  MERGED_COMMANDS_BRAND
                ) as unknown as MergedCmds;
              }
            : undefined,
        corrections:
          spec.corrections || specExt.corrections
            ? [...(spec.corrections ?? []), ...(specExt.corrections ?? [])]
            : undefined,
        decorate:
          specExt.decorate ??
          (typeof baseDecorate === 'function'
            ? (node, path, ctx) =>
                baseDecorate(
                  node,
                  path,
                  ctx as unknown as PluginContext<TOptions, TState>
                )
            : baseDecorate),
        dependencies:
          spec.dependencies || specExt.dependencies
            ? [...(spec.dependencies ?? []), ...(specExt.dependencies ?? [])]
            : undefined,
        dom:
          spec.dom || specExt.dom ? { ...spec.dom, ...specExt.dom } : undefined,
        effects: composeOptionalFns(spec.effects, specExt.effects),
        formats:
          typeof specExt.formats === 'function'
            ? specExt.formats
            : spec.formats || specExt.formats
              ? {
                  ...(typeof spec.formats === 'object' ? spec.formats : {}),
                  ...(typeof specExt.formats === 'object'
                    ? specExt.formats
                    : {}),
                }
              : undefined,
        initialState: composeObjectFactory(
          spec.initialState,
          specExt.initialState
        ),
        initialViewState: composeObjectFactory(
          spec.initialViewState,
          specExt.initialViewState
        ),
        inject:
          spec.inject || specExt.inject
            ? { ...spec.inject, ...specExt.inject }
            : undefined,
        inputRules:
          spec.inputRules || specExt.inputRules
            ? [...(spec.inputRules ?? []), ...(specExt.inputRules ?? [])]
            : undefined,
        invariants:
          spec.invariants || specExt.invariants
            ? [...(spec.invariants ?? []), ...(specExt.invariants ?? [])]
            : undefined,
        key: spec.key,
        node:
          spec.node || specExt.node
            ? {
                ...spec.node,
                ...specExt.node,
              }
            : undefined,
        normalize:
          typeof spec.normalize === 'function' &&
          typeof specExt.normalize === 'function'
            ? composeOptionalFns(
                spec.normalize as (c: unknown) => unknown,
                specExt.normalize as (c: unknown) => unknown
              )
            : (specExt.normalize ?? spec.normalize),
        on: composeRecordFnMaps(spec.on, specExt.on),
        options: {
          ...(defaultOptions as Record<string, unknown>),
          ...((specExt.options ?? {}) as Record<string, unknown>),
        } as MergedOpts,
        read:
          spec.read || specExt.read
            ? (ctx) => ({
                ...(spec.read ? spec.read(ctx) : {}),
                ...(specExt.read ? specExt.read(ctx) : {}),
              })
            : undefined,
        readMiddleware:
          typeof spec.readMiddleware === 'function' &&
          typeof specExt.readMiddleware === 'function'
            ? (ctx: unknown) => {
                const a = (spec.readMiddleware as (c: unknown) => unknown)(ctx);
                const b = (specExt.readMiddleware as (c: unknown) => unknown)(
                  ctx
                );
                return [
                  ...(Array.isArray(a) ? a : []),
                  ...(Array.isArray(b) ? b : []),
                ];
              }
            : (specExt.readMiddleware ?? spec.readMiddleware),
        reads:
          typeof spec.reads === 'function' ||
          typeof specExt.reads === 'function'
            ? (ctx: unknown) => {
                const a =
                  typeof spec.reads === 'function'
                    ? (spec.reads as (c: unknown) => unknown)(ctx)
                    : undefined;
                const b =
                  typeof specExt.reads === 'function'
                    ? (specExt.reads as (c: unknown) => unknown)(ctx)
                    : undefined;
                return combineDualResult(a, b, MERGED_READS_BRAND);
              }
            : (specExt.reads ?? spec.reads),
        renderStatic:
          specExt.renderStatic ??
          (baseRenderStatic
            ? (node, childrenHtml, opts) =>
                baseRenderStatic(node, childrenHtml, opts)
            : undefined),
        rules:
          Array.isArray(spec.rules) || Array.isArray(specExt.rules)
            ? [
                ...(Array.isArray(spec.rules) ? spec.rules : []),
                ...(Array.isArray(specExt.rules) ? specExt.rules : []),
              ]
            : spec.rules || specExt.rules
              ? Object.assign({}, spec.rules, specExt.rules)
              : undefined,
        schema: specExt.schema ?? spec.schema,
        shortcuts:
          spec.shortcuts || specExt.shortcuts
            ? {
                ...normalizeShortcutsMap<MergedOpts, MergedState>(
                  spec.shortcuts,
                  spec.key
                ),
                ...normalizeShortcutsMap<MergedOpts, MergedState>(
                  specExt.shortcuts,
                  spec.key
                ),
              }
            : undefined,
        slots:
          spec.slots || specExt.slots
            ? { ...spec.slots, ...specExt.slots }
            : undefined,
        stateFields:
          spec.stateFields || specExt.stateFields
            ? () => ({
                ...(spec.stateFields ? spec.stateFields() : ({} as TState)),
                ...(specExt.stateFields
                  ? specExt.stateFields()
                  : ({} as TExtState)),
              })
            : undefined,
        update:
          spec.update || specExt.update
            ? (ctx) => ({
                ...(spec.update ? spec.update(ctx) : {}),
                ...(specExt.update ? specExt.update(ctx) : {}),
              })
            : undefined,
        viewState: composeObjectFactory(spec.viewState, specExt.viewState),
      };
      const extended = createPluginHandle(mergedSpec, lineage);
      HANDLE_PARENT.set(extended, handle);
      HANDLE_EXT_STEP.set(extended, { ext: specExt, parent: handle });
      HANDLE_ACTIVATE_STEPS.set(extended, nextActSteps);
      const prevFns = HANDLE_EXTEND_FNS.get(handle);
      if (prevFns && prevFns.length > 0) {
        HANDLE_EXTEND_FNS.set(extended, prevFns);
      }
      return extended;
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
    spec,
  };

  registerHandleLineage(handle, lineage);
  if (
    typeof spec.activate === 'function' &&
    !HANDLE_ACTIVATE_STEPS.has(handle)
  ) {
    HANDLE_ACTIVATE_STEPS.set(handle, [spec.activate]);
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
  readonly components: ReadonlyMap<string, unknown>;
  readonly domElementSpecs: ReadonlyMap<
    string,
    NonNullable<PluginDOMConfig['element']>
  >;
  readonly domLeafSpecs: ReadonlyArray<NonNullable<PluginDOMConfig['leaf']>>;
  readonly hookMask: number;
  readonly injects: ReadonlyArray<{
    readonly inject: Record<string, unknown>;
    readonly pluginKey: string;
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
  readonly shortcuts: ReadonlyMap<
    string,
    Array<{
      readonly handler: PluginShortcutHandler;
      readonly pluginKey: string;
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
  visitingStack: string[],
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
        true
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
    visitingStack.pop();
    visiting.delete(key);
  }
}

// Compiled ONCE at module scope; O(P) flat compilation with zero per-editor work.
/** Compiles a plugin list into a flat, reusable CompiledKit. */
export function createKit(plugins: readonly AnyPlugin[]): CompiledKit {
  const seen = new Map<string, CompiledPluginEntry>();
  const ordered: CompiledPluginEntry[] = [];
  collectPlugins(plugins, seen, new Set(), [], ordered);

  const pluginsOrdered = ordered.map((e) => seen.get(e.key) ?? e);

  const schemaDefs: NodeSchema[] = [];
  const nodeTypeOwners = new Map<string, string>();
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
    readonly pluginKey: string;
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
      readonly readOnly: boolean;
    }>
  >();

  let hookMask = 0;

  const pushInputRules = (rawRules: unknown): void => {
    if (!Array.isArray(rawRules)) return;
    for (const rule of rawRules) {
      if (Array.isArray(rule)) {
        for (const inner of rule) {
          if (inner && typeof inner === 'object') {
            inputRules.push(inner as PluginInputRule);
          }
        }
      } else if (rule && typeof rule === 'object') {
        inputRules.push(rule as PluginInputRule);
      }
    }
  };

  const pushShortcuts = (
    rawShortcuts: Readonly<Record<string, unknown>> | undefined,
    pluginKey: string
  ): void => {
    for (const item of extractShortcutEntries(rawShortcuts, pluginKey)) {
      const list = shortcuts.get(item.combo) ?? [];
      list.push({
        handler: item.handler,
        pluginKey,
        readOnly: item.readOnly,
      });
      shortcuts.set(item.combo, list);
    }
  };

  const pushSlots = (rawSlots: unknown, pluginKey: string): void => {
    if (!rawSlots || typeof rawSlots !== 'object') return;
    for (const [slotName, comp] of Object.entries(
      rawSlots as Record<string, unknown>
    )) {
      if (comp === undefined || comp === null) continue;
      const list = slotsMap.get(slotName) ?? [];
      list.push({ component: comp, pluginKey });
      slotsMap.set(slotName, list);
    }
  };

  const extractSchemaNodeDef = (
    spec: PluginSpec<any, any, any, any, any, any>,
    fallbackType: string
  ): NodeSchema | null => {
    const rawSchema =
      spec.schema && typeof spec.schema === 'object'
        ? (spec.schema as Record<string, unknown>)
        : null;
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
    const content =
      spec.node?.content ??
      (typeof rawElement?.content === 'string'
        ? rawElement.content
        : undefined);
    const group =
      spec.node?.group ??
      (typeof rawElement?.group === 'string' ? rawElement.group : undefined);
    const properties =
      rawElement?.properties && typeof rawElement.properties === 'object'
        ? (rawElement.properties as Readonly<Record<string, unknown>>)
        : spec.node?.properties;

    return {
      ...spec.node,
      ...(content !== undefined ? { content } : {}),
      ...(group !== undefined ? { group } : {}),
      ...(isInline ? { inline: true } : {}),
      ...(properties !== undefined ? { properties } : {}),
      type: elType,
      ...(isVoid ? { void: true } : {}),
    };
  };

  for (const entry of pluginsOrdered) {
    const { spec } = entry.handle;
    const schemaNode = extractSchemaNodeDef(spec, spec.key);
    const nodeType = schemaNode?.type ?? spec.node?.type ?? spec.key;
    const opts = entry.options;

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
    if (spec.capabilities) {
      const caps = resolveCapabilities(spec.capabilities, opts);
      for (const cap of caps) {
        if (!seenCaps.has(cap.id)) {
          seenCaps.add(cap.id);
          capabilities.push(cap);
          hookMask |= cap.hookMask;
        }
      }
    }
    const configuredDom = opts.dom as PluginDOMConfig | undefined;
    const elSpec = configuredDom?.element ?? spec.dom?.element;
    if (elSpec) {
      domElementSpecs.set(nodeType, elSpec);
    }
    if (spec.dom?.leaf) {
      domLeafSpecs.push(spec.dom.leaf);
    }
    if (configuredDom?.leaf) {
      domLeafSpecs.push(configuredDom.leaf);
    }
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
      const compDomSpec = (
        resolvedComponent as {
          readonly domSpec?: (ctx: {
            readonly element: ElementNode;
            readonly path: Path;
          }) => DOMElementSpecHint | null | undefined;
        }
      ).domSpec;
      if (typeof compDomSpec === 'function' && !configuredDom?.element) {
        const fallbackSpec = domElementSpecs.get(nodeType);
        domElementSpecs.set(nodeType, (el, path) => {
          const res = compDomSpec({ element: el, path });
          if (res && typeof res === 'object' && typeof res.tag === 'string') {
            return res;
          }
          return (
            fallbackSpec?.(el, path) ?? {
              tag: 'div',
            }
          );
        });
      }
    }
    pushInputRules(spec.inputRules);
    pushInputRules(opts.inputRules);
    if (spec.formats && typeof spec.formats === 'object') {
      for (const [format, codec] of Object.entries(spec.formats)) {
        let byType = codecs.get(format);
        if (!byType) {
          byType = new Map();
          codecs.set(format, byType);
        }
        byType.set(nodeType, codec);
      }
    }
    const renderStatic =
      (opts.renderStatic as PluginSpec<any, any>['renderStatic'] | undefined) ??
      spec.renderStatic;
    if (renderStatic) {
      renderStaticByType.set(nodeType, {
        options: opts,
        render: renderStatic,
      });
    }
    pushShortcuts(spec.shortcuts, entry.key);
    pushShortcuts(
      opts.shortcuts as Readonly<Record<string, unknown>> | undefined,
      entry.key
    );
    pushSlots(spec.slots, entry.key);
    pushSlots(opts.slots, entry.key);
    if (spec.inject && typeof spec.inject === 'object') {
      injects.push({
        inject: spec.inject,
        pluginKey: entry.key,
      });
    }
    if (
      spec.nodeProps &&
      (typeof spec.nodeProps === 'object' ||
        typeof spec.nodeProps === 'function')
    ) {
      injects.push({
        inject: { nodeProps: spec.nodeProps },
        pluginKey: entry.key,
      });
    }
    if (opts.inject && typeof opts.inject === 'object') {
      injects.push({
        inject: opts.inject as Record<string, unknown>,
        pluginKey: entry.key,
      });
    }
    if (
      opts.nodeProps &&
      (typeof opts.nodeProps === 'object' ||
        typeof opts.nodeProps === 'function')
    ) {
      injects.push({
        inject: { nodeProps: opts.nodeProps },
        pluginKey: entry.key,
      });
    }
  }

  capabilities.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));

  return Object.freeze({
    capabilities,
    codecs,
    components,
    domElementSpecs,
    domLeafSpecs,
    hookMask,
    injects,
    inputRules,
    pluginsByKey: seen,
    pluginsOrdered,
    renderStaticByType,
    schema: compileSchema(schemaDefs),
    shortcuts,
    slots: slotsMap,
  });
}
