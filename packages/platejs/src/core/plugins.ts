import { cloneStateValue, sameValue, createNullProtoRecord } from './clone';
import { runPluginCorrections } from './commit-pipeline';
import type { ProjectedTxWrapper } from './commit-pipeline';
import { extractExcludedContentTypes } from './content-expression';
import { editOnly } from './edit-only';
import type { Editor } from './editor-types';
import type { inputContext } from './input-rules';
import {
  isString,
  isFunction,
  asArr,
  asObject,
  asString,
  getOrInit,
  isObj,
} from './plugin-utils';
import {
  HOOK_INTERCEPT_TX,
  HOOK_BEFORE_COMMIT,
  HOOK_PREPARE_COMMIT,
  HOOK_ON_COMMIT,
  HOOK_PROJECT_READ,
} from './ports';
import type { CapabilitySlot, CodecEntry } from './ports';
import {
  compileSchema,
  EditorSchemaValidationError,
  type CompiledSchema,
  type NodeSchema,
  type SchemaIdentityConfig,
} from './schema';
import {
  contentExpression,
  contentLimit,
  contentPrefix,
  contentToken,
} from './schema-content';
import { formatSchema, targetSources } from './schema-targets';
import { isPlainRecord as isPlainObject } from './step-validate';
import { linkSurfaces, type Surface } from './surfaces';
import type { Transaction } from './tx';
import type { Descendant, ElementNode, Path, Point, TextNode } from './types';

type ExtensionFormat = {
  readonly decode?: (ctx: any) => unknown;
  readonly encode?: (ctx: any) => unknown;
  readonly [key: string]: unknown;
};
type ExtensionFormatMap = {
  readonly html?: ExtensionFormat | readonly ExtensionFormat[];
  readonly [key: string]: unknown;
};
type DefinePluginFormats = {
  (formats: ExtensionFormatMap): ExtensionFormatMap;
  (target: unknown, formats: ExtensionFormatMap): ExtensionFormatMap;
};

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
  let state = cloneStateValue(initial, 'snapshot');
  const listeners = new Set<
    (next: Readonly<TState>, prev: Readonly<TState>) => void
  >();
  return {
    get: ((key?: keyof TState) =>
      key === undefined ? state : state[key]) as StateStore<TState>['get'],
    set: (
      keyOrPatch:
        | keyof TState
        | Partial<TState>
        | ((draft: TState) => Partial<TState> | void),
      value?: TState[keyof TState]
    ) => {
      const prev = state;
      const update = isFunction(keyOrPatch);
      let patch: Partial<TState>;
      if (update) {
        const draft = cloneStateValue(prev, 'draft');
        patch = keyOrPatch(draft) ?? draft;
        if (typeof patch !== 'object') {
          throw new TypeError(
            'Plugin state update must return an object or undefined.'
          );
        }
      } else if (typeof keyOrPatch === 'object') patch = keyOrPatch;
      else {
        if (Object.is(prev[keyOrPatch], value)) return;
        patch = { [keyOrPatch]: value } as Partial<TState>;
      }
      const changed = createNullProtoRecord() as Partial<TState>;
      let dirty = false;
      for (const key in patch) {
        if (
          !Object.hasOwn(patch, key) ||
          (Object.hasOwn(prev, key) &&
            (update ? sameValue : Object.is)(prev[key], patch[key]))
        ) {
          continue;
        }
        changed[key] = patch[key];
        dirty = true;
      }
      if (!dirty) return;
      state = Object.freeze({
        ...prev,
        ...cloneStateValue(changed, 'snapshot'),
      });
      for (const listener of listeners) listener(state, prev);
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
  readonly inline?: boolean;
  readonly on?: 'paste';
  readonly target?: string;
  readonly plugin?: { readonly name: string; readonly key: string };
  readonly priority?: number;
  readonly trigger?: string | RegExp | readonly string[];
  readonly mimeTypes?: readonly string[];
  readonly enabled?: (context: ReturnType<typeof inputContext>) => boolean;
  readonly resolve?: (context: ReturnType<typeof inputContext>) => unknown;
  readonly apply?: (
    context: ReturnType<typeof inputContext> & {
      plugin?: PluginInputRule['plugin'];
      tx: Transaction;
      decline: () => void;
      next: (value?: unknown) => void;
    },
    match: unknown
  ) => unknown;
  readonly followUp?: (
    context: { editor: Editor; tx: Transaction },
    match: unknown
  ) => unknown;
  readonly match?: RegExp;
  readonly run?: (
    editor: Editor,
    match: RegExpMatchArray,
    point: Point,
    context?: ReturnType<typeof inputContext>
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
      readonly tx: import('./tx').Transaction;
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
      readonly tx: import('./tx').Transaction;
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
  readonly target?: 'api' | 'update';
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
  readonly surfaces?: readonly Surface[];
  readonly projectTransaction?: ProjectedTxWrapper;
  readonly __nodeType?: TNode;
  readonly activate?: (ctx: Record<string, unknown>) => unknown;
  readonly afterPublish?: (ctx: Record<string, unknown>) => void;
  readonly api?: (ctx: PluginContext<TOptions, TState>) => TApi;
  readonly capabilities?: PluginCapabilitiesInput<TOptions>;
  readonly commands?: (ctx: PluginContext<TOptions, TState>) => TCommands;
  readonly component?: unknown;
  readonly conflicts?: readonly AnyPlugin[];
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
            fn: (tx: import('./tx').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('./tx').Transaction) => void
            ) => any;
          };
          readonly [key: string]: unknown;
        };
        readonly tx: import('./tx').Transaction;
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
            fn: (tx: import('./tx').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('./tx').Transaction) => void
            ) => any;
          };
          readonly [key: string]: unknown;
        };
        readonly tx: import('./tx').Transaction;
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
      readonly tx: import('./tx').Transaction;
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
    | ExtensionFormatMap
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
      readonly tx: import('./tx').Transaction;
      readonly [key: string]: unknown;
    }) => void;
    readonly event?: string;
    readonly [key: string]: unknown;
  }>;
  readonly normalize?:
    | ((ctx: {
        readonly editor: Editor;
        readonly entry: readonly [any, Path];
        readonly tx: import('./tx').Transaction;
      }) => void)
    | ReadonlyArray<{
        readonly correct?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly tx: import('./tx').Transaction;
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
    readonly tx: import('./tx').Transaction;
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
    options:
      | ConfigureOptions<TOptions>
      | ((ctx: { editor: Editor }) => ConfigureOptions<TOptions>)
  ) => ConfiguredPlugin<
    PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState, TConfig>
  >;
  readonly dependencies: readonly AnyPlugin[];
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
          readonly api: TApi;
          readonly defineFormats: DefinePluginFormats;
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
    (TExt extends {
      readonly api: (...args: any[]) => infer A extends object;
    }
      ? A
      : Record<string, never>) &
      TApi,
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
  return isFunction(caps) ? caps(options) : caps;
}

const EXTEND_ARRAY_KEYS =
  'surfaces contributions corrections dataTransferFormats dependencies inputRules invariants'.split(
    ' '
  );
const EXTEND_OBJ_KEYS = 'dom inject node slots'.split(' ');
const EXTEND_OBJ_FN_KEYS = 'api read stateFields update'.split(' ');
const EXTEND_OBJ_FACTORY_KEYS = 'initialState initialViewState viewState'.split(
  ' '
);

const VALID_PLUGIN_SPEC_KEYS = new Set([
  ...EXTEND_ARRAY_KEYS,
  ...EXTEND_OBJ_KEYS,
  ...EXTEND_OBJ_FN_KEYS,
  ...EXTEND_OBJ_FACTORY_KEYS,
  ...'__nodeType projectTransaction activate afterPublish capabilities commands component conflicts decorate editOnly effectTypes effects formats key nodeProps normalize on options override placeholder readMiddleware reads render renderStatic rules schema shortcuts targetPlugins'.split(
    ' '
  ),
]);

const VALID_SHORTCUT_SPEC_KEYS = new Set(
  'handler keys preventDefault priority readOnly target'.split(' ')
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

/** Normalizes a shortcut combo to canonical Mod+Alt+Shift+<key> form. */
export function normalizeShortcutCombo(
  combo: string,
  pluginKey = '<unknown>'
): string {
  const fail = (msg: string): never => {
    throw new TypeError(`Plugin "${pluginKey}" ${msg}`);
  };
  if (!isString(combo) || combo.length === 0) {
    fail('shortcut combo must be non-empty');
  }
  // Support literal '+' key ("+" or "Mod++") matching formatShortcut()
  const parts =
    combo === '+'
      ? ['+']
      : combo.endsWith('++')
        ? [...combo.slice(0, -2).split('+'), '+']
        : combo.split('+');
  const key = parts.pop() ?? '';
  const lowered = key === ' ' ? key : key.trim().toLowerCase();
  const modifiers = parts.map((part) => part.trim());
  if (!lowered || modifiers.includes('')) {
    fail(`has malformed shortcut combo "${combo}"`);
  }
  const mods = new Set<(typeof SHORTCUT_MODIFIER_ORDER)[number]>();
  for (const raw of modifiers) {
    const mod = SHORTCUT_MODIFIERS[raw.toLowerCase()];
    if (!mod) fail(`has unknown modifier "${raw}" in shortcut "${combo}"`);
    if (mods.has(mod)) {
      fail(`has duplicate modifier "${mod}" in shortcut "${combo}"`);
    }
    mods.add(mod);
  }
  if (SHORTCUT_MODIFIERS[lowered]) {
    fail(`shortcut "${combo}" is missing a non-modifier key`);
  }
  return [
    ...SHORTCUT_MODIFIER_ORDER.filter((m) => mods.has(m)),
    SHORTCUT_KEY_ALIASES[lowered] ?? lowered,
  ].join('+');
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
  const entries: Array<{
    readonly combo: string;
    readonly handler: PluginShortcutHandler<TOptions, TState>;
    readonly priority: number;
    readonly readOnly: boolean;
  }> = [];
  visitShortcuts(shortcuts, pluginKey, (rawKey, binding, combo) => {
    const handler: PluginShortcutHandler<TOptions, TState> = isFunction(
      binding.handler
    )
      ? (binding.handler as PluginShortcutHandler<TOptions, TState>)
      : (ctx) => {
          const inst = ctx.editor.plugin({ key: pluginKey });
          const api = (inst.api as Record<string, unknown>)[rawKey];
          const update = inst.update[rawKey] ?? inst.commands[rawKey];
          const cmd =
            binding.target === 'api'
              ? api
              : binding.target === 'update'
                ? update
                : (update ?? api);
          return isFunction(cmd) ? (cmd as () => boolean | void)() : false;
        };
    const { priority, readOnly } = binding;
    entries.push({
      combo,
      handler,
      priority:
        typeof priority === 'number' && Number.isFinite(priority)
          ? priority
          : 0,
      readOnly: readOnly === true,
    });
  });
  return entries;
}

// Defining a plugin validates bindings. Only compiling a kit needs to
// resolve handlers and build the keyboard dispatch entries.
function visitShortcuts(
  shortcuts: unknown,
  pluginKey: string,
  visit?: (key: string, binding: Record<string, unknown>, combo: string) => void
) {
  if (shortcuts === undefined) return;
  const strict = !visit;
  const fail = (msg: string): never => {
    throw new TypeError(`Plugin "${pluginKey}" ${msg}`);
  };
  if (!isPlainObject(shortcuts)) {
    if (strict) fail('shortcuts must be an object');
    return;
  }
  const seen = strict ? new Set<string>() : null;
  for (const [rawKey, raw] of Object.entries(shortcuts)) {
    if (raw == null) continue;
    const binding = isFunction(raw) ? { handler: raw } : raw;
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
        !isFunction(binding.handler)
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
        !Number.isFinite(binding.priority)
      ) {
        fail(`shortcut "${rawKey}" priority must be a finite number`);
      }
    }
    const { keys } = binding;
    if (keys === null) continue;
    const combos = Array.isArray(keys) ? keys : [asString(keys) ?? rawKey];
    for (const value of combos) {
      if (!isString(value)) continue;
      const combo = normalizeShortcutCombo(value, pluginKey);
      if (seen) {
        if (seen.has(combo)) fail(`has duplicate shortcut combo "${combo}"`);
        seen.add(combo);
      } else {
        visit?.(rawKey, binding, combo);
      }
    }
  }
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

  for (const src of [base, override]) {
    if (!isPlainObject(src)) continue;
    for (const [rawKey, binding] of Object.entries(src)) {
      if (binding === undefined) continue;
      if (binding === null) {
        const combo = tryNormalizeShortcutCombo(rawKey);
        if (combo !== null && combo !== rawKey) delete merged[combo];
        (merged as Record<string, unknown>)[rawKey] = null;
        continue;
      }
      if (isFunction(binding)) {
        const combo = normalizeShortcutCombo(rawKey, pluginKey);
        merged[combo] = binding as PluginShortcutBinding<TOptions, TState>;
        continue;
      }
      if (!isPlainObject(binding)) continue;
      const previous = Object.hasOwn(merged, rawKey)
        ? merged[rawKey]
        : undefined;
      const existingNamed =
        isPlainObject(previous) && 'keys' in previous ? previous : undefined;
      if ('keys' in binding || existingNamed) {
        if (binding.keys === null) {
          delete merged[rawKey];
          continue;
        }
        merged[rawKey] = existingNamed
          ? {
              ...existingNamed,
              ...(binding.handler && binding.handler !== existingNamed.handler
                ? { readOnly: undefined }
                : {}),
              ...binding,
            }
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
  }
  return merged;
}

function assertClosedPluginSpec(
  input: unknown,
  context: 'definePlugin' | 'extend',
  pluginKey?: string
): void {
  if (!isPlainObject(input)) {
    throw new TypeError(`${context}() requires a plain object`);
  }
  const label = pluginKey ?? (asString(input.key) || '<unknown>');
  if ('prepareDocument' in input) {
    throw new TypeError(
      'Plate plugin `prepareDocument` is unsupported. Convert persisted documents before creating or replacing an editor value.'
    );
  }
  if (input.api !== undefined && !isFunction(input.api)) {
    throw new TypeError('Plugin `api` must be a context factory');
  }
  if (context === 'extend' && 'name' in input) {
    throw new TypeError('Plugin stage cannot define `name`');
  }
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
  if (context === 'definePlugin' && !asString(input.key)) {
    throw new TypeError('definePlugin() requires a non-empty string key');
  }
  visitShortcuts(input.shortcuts, label);
}

interface HandleMeta {
  act?: ReadonlyArray<(ctx: Record<string, unknown>) => unknown>;
  extFns?: ReadonlyArray<(ctx: any) => PluginExtendResult>;
  lineage?: symbol;
  parent?: AnyPluginHandle;
  extension?: unknown;
}

const HANDLE_META = new WeakMap<AnyPluginHandle, HandleMeta>();
const SPEC_LINEAGE = new WeakMap<object, symbol>();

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
  if (!isObj(raw)) {
    return { map: {}, middlewares: [] };
  }
  const rec = raw as Record<string, unknown> & BrandedDualBundle;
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
  return { map: { ...raw }, middlewares: [] };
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
        isFunction(prev) && isFunction(v)
          ? composeOptionalFns(
              prev as (...args: unknown[]) => unknown,
              v as (...args: unknown[]) => unknown
            )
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
  return (
    HANDLE_META.get(handle)?.extFns ??
    HANDLE_META.get(unwrapBaseHandle(handle))?.extFns ??
    []
  );
}

/** Returns ordered activate() functions accumulated across object-form .extend() chains. */
export function getPluginActivateSteps(
  handle: AnyPluginHandle
): ReadonlyArray<(ctx: Record<string, unknown>) => unknown> {
  const steps = readHandleMeta(handle)?.act;
  if (steps) return steps;
  const unwrapped = unwrapBaseHandle(handle);
  return isFunction(unwrapped.spec.activate) ? [unwrapped.spec.activate] : [];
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
  if (incoming === existing) return existing;
  const base = unwrapBaseHandle(existing);
  let walk = unwrapBaseHandle(incoming);
  const ancestors = new Set<AnyPluginHandle>();
  let ancestor = base;
  while (true) {
    if (ancestor === walk) return existing;
    ancestors.add(ancestor);
    const parent = HANDLE_META.get(ancestor)?.parent;
    if (!parent) break;
    ancestor = unwrapBaseHandle(parent);
  }
  const replaySteps: unknown[] = [];
  while (!ancestors.has(walk)) {
    const step = HANDLE_META.get(walk);
    if (!step?.parent) break;
    replaySteps.push(step.extension);
    walk = unwrapBaseHandle(step.parent);
  }
  if (walk === base || !replaySteps.length) return incoming;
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

/** Reject attempts to disable the required debug or HTML plugin. */
export function assertCoreEnabled(
  key: string,
  options: Record<string, unknown>
) {
  if ((key === 'debug' || key === 'html') && options.enabled === false) {
    throw new TypeError(`Cannot disable required plugin ${key}`);
  }
}

/** Returns the nominal lineage symbol identifying a plugin handle family. */
export function getPluginLineage(handle: AnyPluginHandle): symbol {
  const id = HANDLE_META.get(handle)?.lineage;
  if (id) return id;
  const base = unwrapBaseHandle(handle);
  const lineage =
    base === handle
      ? (SPEC_LINEAGE.get(handle.spec) ?? Symbol(handle.key))
      : getPluginLineage(base);
  HANDLE_META.set(handle, { lineage });
  if (isObj(handle.spec)) SPEC_LINEAGE.set(handle.spec, lineage);
  return lineage;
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
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>,
  named = false
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  assertClosedPluginSpec(spec, 'definePlugin');
  const normalizedSpec = spec.shortcuts
    ? {
        ...spec,
        shortcuts: mergeShortcutsMaps(undefined, spec.shortcuts, spec.key),
      }
    : spec;
  return createPluginHandle(normalizedSpec, Symbol(spec.key), named);
}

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
    const entries = a || b ? [...(a ?? []), ...(b ?? [])] : undefined;
    merged[k] =
      k === 'dependencies' && a && b && entries
        ? [
            ...new Map(
              entries.map((item) => {
                const handle = item as AnyPluginHandle;
                return [
                  getPluginLineage(
                    isConfiguredPlugin(handle) ? handle.handle : handle
                  ),
                  item,
                ];
              })
            ).values(),
          ]
        : entries;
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
            const first = asObject(a ? a(...args) : undefined);
            const ctx = args[0];
            if (b && first && (k === 'api' || k === 'update') && isObj(ctx)) {
              args[0] = { ...ctx, [k]: { ...asObject(ctx[k]), ...first } };
            }
            const second = asObject(b ? b(...args) : undefined);
            if (k === 'api') {
              for (const result of [first, second]) {
                if (result && 'then' in result && isFunction(result.then)) {
                  throw new TypeError(
                    'Plugin API factories must be synchronous.'
                  );
                }
              }
            }
            return { ...first, ...second };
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
    const first = typeof a === 'function' ? a : undefined;
    const second = typeof b === 'function' ? b : undefined;
    merged[k] =
      first || second
        ? (ctx: unknown) =>
            combineDualResult(first?.(ctx), second?.(ctx), brand)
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
  const nextActSteps = isFunction(extSpec.activate)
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
            .filter((r): r is () => void => isFunction(r));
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
    isFunction(baseSpec.normalize) && isFunction(extSpec.normalize)
      ? composeOptionalFns(baseSpec.normalize as any, extSpec.normalize as any)
      : (extSpec.normalize ?? baseSpec.normalize);
  merged.on = composeRecordFnMaps(baseSpec.on as any, extSpec.on as any);
  merged.formats = isFunction(extSpec.formats)
    ? extSpec.formats
    : baseSpec.formats || extSpec.formats
      ? {
          ...asObject(baseSpec.formats),
          ...asObject(extSpec.formats),
        }
      : undefined;
  merged.readMiddleware =
    isFunction(baseSpec.readMiddleware) && isFunction(extSpec.readMiddleware)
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
  merged.shortcuts = mergeShortcutsMaps(
    baseSpec.shortcuts as Readonly<Record<string, unknown>> | undefined,
    extSpec.shortcuts as Readonly<Record<string, unknown>> | undefined,
    baseSpec.key as string
  );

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
  lineage: symbol,
  named = false,
  meta: HandleMeta = {}
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  const defaultOptions = (spec.options ?? {}) as TOptions;

  const rejectConfigured = () => {
    throw new TypeError('Plugin is already configured');
  };
  const checkConfig = (value: unknown) => {
    if (!isPlainObject(value)) {
      throw new TypeError('Expected plugin configuration object');
    }
    if (named) {
      if ('options' in value) {
        throw new TypeError('Cannot configure options. Use initialState.');
      }
      const { enabled: _enabled, ...stage } = value;
      assertClosedPluginSpec(stage, 'extend', spec.key);
    }
    return value;
  };
  const checkStage = (stage: unknown) => {
    assertClosedPluginSpec(stage, 'extend', spec.key);
    if (named && isPlainObject(stage) && 'component' in stage) {
      throw new TypeError(
        'Please declare the default in the constructor or replace it through terminal .configure({ component })'
      );
    }
  };
  const handle: PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> = {
    configure: (options) => {
      const configured = isFunction(options)
        ? {
            __configure: (editor: Editor) =>
              checkConfig(Reflect.apply(options, undefined, [{ editor }])),
          }
        : checkConfig(options);
      return Object.freeze({
        ...(named
          ? { configure: rejectConfigured, extend: rejectConfigured }
          : {}),
        __configured: true as const,
        handle,
        key: spec.key,
        name: spec.key,
        options: Object.freeze({ ...configured }) as ConfigureOptions<TOptions>,
        ...(spec.schema !== undefined ? { schema: spec.schema } : {}),
        slots: {
          ...spec.slots,
          ...(options as { readonly slots?: Record<string, unknown> }).slots,
        },
      });
    },
    dependencies: spec.dependencies ?? [],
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
      const nextMeta: HandleMeta = { ...meta, parent: handle, extension: ext };
      let nextSpec: any;
      if (isFunction(ext)) {
        nextSpec = { ...spec };
        nextMeta.extFns = [
          ...(meta.extFns ?? []),
          named
            ? (ctx) => {
                const stage = ext(ctx);
                checkStage(stage);
                return stage;
              }
            : ext,
        ];
      } else {
        checkStage(ext);
        const res = mergePluginSpecs(
          spec as unknown as Record<string, unknown>,
          ext,
          handle,
          defaultOptions
        );
        nextSpec = res.mergedSpec;
        nextMeta.act = res.nextActSteps;
      }
      const extended = createPluginHandle(nextSpec, lineage, named, nextMeta);
      return extended as unknown as PluginHandle<
        TKey,
        TOptions & TExtOptions,
        TNode,
        TCommands & TExtCommands,
        TApi & TExtApi,
        TState & TExtState
      >;
    },
    ...(spec.initialState !== undefined
      ? { initialState: spec.initialState }
      : {}),
    ...(spec.targetPlugins
      ? { targetPlugins: Object.freeze([...spec.targetPlugins]) }
      : {}),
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

  meta.lineage = lineage;
  HANDLE_META.set(handle, meta);
  SPEC_LINEAGE.set(spec, lineage);
  if (isFunction(spec.activate) && !meta.act) {
    meta.act = [spec.activate];
  }
  return Object.freeze(handle);
}

/** Resolved plugin handle and merged options stored inside a CompiledKit. */
export interface CompiledPluginEntry {
  readonly formatDeclaration?: Readonly<Record<string, unknown>>;
  readonly schemaDeclaration?: Readonly<Record<string, unknown>>;
  readonly source?: AnyPlugin;
  readonly elementType?: string;
  readonly handle: AnyPluginHandle;
  readonly key: string;
  readonly options: Record<string, unknown>;
}

/** Pre-compiled immutable plugin registry shared across editor instances. */
export interface CompiledKit {
  readonly stages: ReturnType<typeof compileStages>;
  readonly interceptors: CompiledKit['capabilities'];
  readonly surfaces: ReturnType<typeof linkSurfaces>;
  readonly capabilities: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly codecs: ReadonlyMap<string, ReadonlyMap<string, CodecEntry>>;
  readonly compartmentPlugins?: ReadonlyMap<string, readonly string[]>;
  readonly components: ReadonlyMap<string, unknown>;
  /** Explicit opt-outs from implicit plugin defaults. */
  readonly disabledPluginKeys?: readonly string[];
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
    ReadonlyArray<{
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
  return [options.input]
    .flat(Infinity)
    .filter(
      (item): item is AnyPlugin =>
        isObj(item) &&
        (isString(item.key) ||
          (isConfiguredPlugin(item) && isString(item.handle.key)))
    );
}

function collectPlugins(plugins: readonly AnyPlugin[]) {
  const seen = new Map<string, CompiledPluginEntry>();
  const compartmentPlugins = new Map<string, string[]>();
  const visiting = new Set<string>();
  const collect = (inputs: readonly AnyPlugin[], isDependency = false) => {
    for (const raw of inputs) {
      const configured = isConfiguredPlugin(raw);
      const handle = configured ? raw.handle : raw;
      const { key } = handle;
      if ('prepareDocument' in handle.spec) {
        assertClosedPluginSpec(handle.spec, 'definePlugin', key);
      }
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
          source: raw,
          options: mergeDefinedOptions(
            baseOpts.enabled === false
              ? { ...baseOpts, enabled: true }
              : baseOpts,
            overrideOptions
          ),
        });
        continue;
      }
      if (visiting.has(key)) {
        const path = [...visiting];
        const cycle = [...path.slice(path.indexOf(key)), key].join(' -> ');
        throw new Error(`Circular plugin dependency: ${cycle}`);
      }
      visiting.add(key);
      if (handle.spec.dependencies?.length) {
        collect(handle.spec.dependencies, true);
      }

      const mergedOptions = mergeDefinedOptions(
        handle.defaultOptions as Record<string, unknown>,
        overrideOptions
      );

      const entry: CompiledPluginEntry = {
        source: raw,
        handle,
        key,
        options:
          handle.spec.inputRules && mergedOptions.inputRules === undefined
            ? { ...mergedOptions, inputRules: handle.spec.inputRules }
            : mergedOptions,
      };
      seen.set(key, entry);

      if (isCompartmentKey(key)) {
        const inner = extractCompartmentPlugins(mergedOptions);
        const beforeKeys = new Set(seen.keys());
        collect(inner, isDependency);
        const owned = new Set(
          inner.map((item) =>
            isConfiguredPlugin(item) ? item.handle.key : item.key
          )
        );
        for (const seenKey of seen.keys()) {
          if (!beforeKeys.has(seenKey)) owned.add(seenKey);
        }
        compartmentPlugins.set(key, [...owned]);
      }
      visiting.delete(key);
    }
  };
  collect(plugins);
  return { seen, compartmentPlugins };
}

/** Optional configuration passed when compiling a plugin kit. */
export interface CreateKitOptions {
  readonly surfaces?: readonly Surface[];
  readonly schema?: SchemaIdentityConfig;
}

function compileStages(slots: CompiledKit['capabilities']) {
  const matching = (mask: number) =>
    slots.filter((slot) => (slot.hookMask & mask) !== 0);
  return Object.freeze({
    admit: matching(HOOK_BEFORE_COMMIT),
    correct: runPluginCorrections,
    commit: {
      prepare: matching(HOOK_PREPARE_COMMIT),
      observe: matching(HOOK_ON_COMMIT),
    },
    project: matching(HOOK_PROJECT_READ),
  });
}

/** Compiles a plugin list into a flat, reusable CompiledKit. */
export function createKit(
  plugins: readonly AnyPlugin[],
  options?: CreateKitOptions
): CompiledKit {
  const { seen, compartmentPlugins } = collectPlugins(plugins);

  // Apply cross-plugin `override: { [targetKey]: { ... } }` after all plugins
  // are collected so install order between source and target never matters.
  for (const entry of seen.values()) {
    const specOverride = (
      entry.handle.spec as unknown as Record<string, unknown>
    ).override;
    const optOverride = entry.options.override;
    for (const overrideMap of [specOverride, optOverride]) {
      if (!isPlainObject(overrideMap)) continue;
      for (const [targetKey, targetPatch] of Object.entries(overrideMap)) {
        if (!isPlainObject(targetPatch)) continue;
        const target = seen.get(targetKey);
        if (!target) {
          assertCoreEnabled(targetKey, targetPatch);
          continue;
        }
        seen.set(targetKey, {
          ...target,
          options: mergeDefinedOptions(
            mergeDefinedOptions(target.options, targetPatch),
            target.source && isConfiguredPlugin(target.source)
              ? target.source.options
              : null
          ),
        });
      }
    }
  }

  for (const entry of seen.values()) {
    assertCoreEnabled(entry.key, entry.options);
    if (entry.options.enabled === false) continue;
    for (const conflict of entry.handle.spec.conflicts ?? []) {
      const other = seen.get(conflict.key);
      if (
        other &&
        other.options.enabled !== false &&
        (isConfiguredPlugin(conflict)
          ? other.source === conflict
          : 'spec' in conflict && isDescendantHandle(other.handle, conflict))
      ) {
        throw new Error(`Plugin "${entry.key}" conflicts with "${other.key}".`);
      }
    }
    for (const dep of entry.handle.spec.dependencies ?? []) {
      if (isConfiguredPlugin(dep) && seen.get(dep.key)?.source !== dep) {
        throw new Error(
          `Plugin "${entry.key}" requires a different configuration of "${dep.key}".`
        );
      }
      const key = isConfiguredPlugin(dep) ? dep.handle.key : dep.key;
      if (seen.get(key)?.options.enabled === false) {
        throw new Error(
          `Plugin "${entry.key}" requires disabled dependency "${key}".`
        );
      }
    }
  }
  const disabledPluginKeys: string[] = [];
  for (const [key, entry] of seen) {
    if (entry.options.enabled !== false) continue;
    disabledPluginKeys.push(key);
    seen.delete(key);
  }
  const pluginsOrdered = [...seen.values()];

  const schemaDefs: NodeSchema[] = [];
  const nodeTypeOwners = new Map<string, string>();
  const mergedSchemaDraft: Record<string, unknown> = { ...options?.schema };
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

  const extractContentRuleMeta = (raw: unknown): Partial<NodeSchema> => {
    if (isString(raw)) return { content: raw };
    if (!isObj(raw)) return {};
    if (Array.isArray(raw.prefix) && raw.prefix.length) {
      const prefix = contentPrefix(raw.prefix);
      const rest = extractContentRuleMeta(raw.remainder);
      return prefix.length ? { ...rest, contentPrefix: prefix } : rest;
    }
    const allowed = asObject(raw.allowed) ?? raw;
    let content = contentExpression(allowed);
    let excludedChildren: string[] | undefined;
    if (allowed.kind === 'all' && Array.isArray(allowed.rules)) {
      const positive = allowed.rules.filter(
        (rule) => isObj(rule) && rule.kind !== 'not'
      );
      if (positive.length === 1) {
        ({ content } = extractContentRuleMeta(positive[0]));
      }
      const excluded = extractExcludedContentTypes(allowed);
      if (excluded.size) excludedChildren = [...excluded];
    }
    if (allowed.kind === 'any' && Array.isArray(allowed.rules)) {
      const tokens: string[] = [];
      for (const rule of allowed.rules) {
        const token = isObj(rule) ? contentToken(rule) : undefined;
        if (token !== undefined) tokens.push(token);
      }
      if (tokens.length) content = tokens.join(' | ');
    }
    return {
      content,
      excludedChildren,
      contentMax: contentLimit(raw.max),
      contentMin: contentLimit(raw.min),
      defaultChild: asString(asObject(raw.default)?.type),
    };
  };

  const extractSchemaNodeDef = (
    spec: Pick<PluginSpec<string>, 'key' | 'node'>,
    rawSchema: Record<string, unknown> | null
  ): NodeSchema | null => {
    const el = asObject(rawSchema?.element);
    const { node } = spec;
    if (!node && !el) return null;
    const meta = extractContentRuleMeta(el?.content);
    const roots = rawSchema?.contentRoots;
    const elementProps = asObject(el?.properties);
    const schemaProps = asObject(rawSchema?.properties);
    const groups =
      node?.groups ??
      (Array.isArray(el?.groups)
        ? el.groups.filter((g): g is string => isString(g))
        : undefined);
    const fields: NodeSchema = {
      readOnly: el?.readOnly === true || undefined,
      isolating: el?.isolating === true || undefined,
      blockContent:
        typeof el?.blockContent === 'boolean'
          ? el.blockContent
          : node?.blockContent,
      selectable:
        typeof el?.selectable === 'boolean' ? el.selectable : undefined,
      ...meta,
      contentRoots: Array.isArray(roots)
        ? Object.fromEntries(
            roots
              .filter((root) => isString(root?.slot))
              .map((root) => [root.slot, root])
          )
        : (asObject(el?.contentRoots) ?? node?.contentRoots),
      group: node?.group ?? asString(el?.group),
      groups: groups?.length ? groups : undefined,
      inline:
        node?.inline === true ||
        el?.inline === true ||
        el?.void === 'inline' ||
        el?.void === 'markable-inline' ||
        el?.kind === 'inline' ||
        undefined,
      markableVoid: el?.void === 'markable-inline' || undefined,
      object: node?.object === true || el?.object === true || undefined,
      properties:
        elementProps || schemaProps
          ? {
              ...node?.properties,
              ...Object.fromEntries(
                Object.entries(schemaProps ?? {}).filter(
                  ([, v]) => !isObj(v) || !v.placement
                )
              ),
              ...elementProps,
            }
          : node?.properties,
      slice: asObject(el?.slice) ?? node?.slice,
      type: asString(el?.type) ?? node?.type ?? spec.key,
      void:
        node?.void === true ||
        el?.void === true ||
        isString(el?.void) ||
        el?.kind === 'void' ||
        undefined,
    };
    const result = { ...node };
    for (const [key, value] of Object.entries(fields)) {
      if (
        value !== undefined &&
        (!(key in meta) || Reflect.get(result, key) == null)
      ) {
        Reflect.set(result, key, value);
      }
    }
    return result as NodeSchema;
  };

  const evaluateRawSpecSchema = (
    spec: PluginSpec<any, any, any, any, any, any>,
    opts?: Readonly<Record<string, unknown>>
  ): Record<string, unknown> | null => {
    if (isFunction(spec.schema)) {
      try {
        const baseInitialState = isFunction(spec.initialState)
          ? spec.initialState()
          : asObject(spec.initialState);
        const evaluated = (
          spec.schema as (ctx: Record<string, unknown>) => unknown
        )({
          name: spec.key,
          initialState: {
            ...baseInitialState,
            ...asObject(opts?.initialState),
          },
          targetElementTypes: (Array.isArray(opts?.targetPlugins)
            ? opts.targetPlugins
            : (spec.targetPlugins ?? [])
          ).map((plugin) => {
            if (isString(plugin)) return plugin;
            const { key } = plugin;
            const target = seen.get(key)?.handle.spec ?? plugin.spec;
            const schema = asObject(target?.schema);
            return (
              overrides.get(key) ??
              asObject(schema?.element)?.type ??
              target?.node?.type ??
              key
            );
          }),
          options: opts ?? {},
          plugins: {
            targetType: (key: string) => {
              const installed = seen.get(key);
              if (!installed) return undefined;
              return (
                overrides.get(key) ??
                installed.handle.spec.node?.type ??
                installed.key
              );
            },
            options: (key: string) => seen.get(key)?.options,
            blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
            inlineContent: () => ({ allowed: { kind: 'inline' } }),
          },
        });
        return asObject(evaluated) ?? null;
      } catch (error) {
        if (error instanceof EditorSchemaValidationError) throw error;
        return null;
      }
    }
    return isObj(spec.schema) ? spec.schema : null;
  };

  const normalizeSchemaPropertiesList = (
    rawProps: unknown,
    explicitPlacement = false
  ): readonly unknown[] | undefined => {
    if (!explicitPlacement && Array.isArray(rawProps)) return rawProps;
    if (!isObj(rawProps)) return undefined;
    const list: unknown[] = [];
    for (const [propKey, desc] of Object.entries(rawProps)) {
      if (!isObj(desc) || (explicitPlacement && !desc.placement)) continue;
      if (desc.placement === 'element' || desc.placement === 'text') {
        list.push(
          isString(desc.key) && desc.key.length > 0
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

  const overrides = new Map<string, string>();
  const checkDescriptor = (
    source: unknown,
    kind: 'override' | 'relationship'
  ) => {
    if (!isObj(source) || !isString(source.key)) return;
    const entry = seen.get(source.key);
    if (!entry) {
      if (source.key === 'paragraph') return;
      throw new Error(
        `Editor schema ${kind} references missing element plugin "${source.key}".`
      );
    }
    const handle = isObj(source.handle) ? source.handle : source;
    if (
      'spec' in handle &&
      getPluginLineage(handle as Record<string, unknown> & AnyPluginHandle) !==
        getPluginLineage(entry.handle)
    ) {
      throw new Error(
        `Editor schema ${kind} descriptor "${source.key}" does not match the installed plugin family.`
      );
    }
  };
  if (Array.isArray(mergedSchemaDraft.overrides)) {
    for (const override of mergedSchemaDraft.overrides) {
      if (!Array.isArray(override?.args)) continue;
      const [source, patch] = override.args;
      checkDescriptor(source, 'override');
      if (isString(patch?.element?.type)) {
        overrides.set(source.key, patch.element.type);
      }
    }
  }
  const lowerTarget = (target: unknown) => {
    if (!isObj(target)) return target;
    const sources = targetSources.get(target);
    if (!sources) return target;
    const types = sources.map((source, index) => {
      checkDescriptor(source, 'relationship');
      return (
        (isObj(source) && isString(source.key)
          ? overrides.get(source.key)
          : undefined) ??
        (Array.isArray(target.types) ? target.types[index] : target.type)
      );
    });
    return target.kind === 'type'
      ? { ...target, type: types[0] }
      : {
          ...target,
          types,
          ...(target.kind === 'elements' ? { elements: types } : {}),
        };
  };
  if (isObj(mergedSchemaDraft.root)) {
    mergedSchemaDraft.root = {
      ...mergedSchemaDraft.root,
      allowed: lowerTarget(mergedSchemaDraft.root.allowed),
    };
  }
  if (mergedSchemaDraft.properties !== undefined) {
    mergedSchemaDraft.properties = normalizeSchemaPropertiesList(
      mergedSchemaDraft.properties
    );
  }
  const owners = new Map<string, string>();
  const recordSets: Record<string, unknown> = Object.create(null);
  const aliases = new Map<string, string>();
  for (const entry of pluginsOrdered) {
    const { spec } = entry.handle;
    const { key: pluginKey, options: opts } = entry;
    const rawDocSchema = evaluateRawSpecSchema(spec, opts);
    if (rawDocSchema) Object.assign(entry, { schemaDeclaration: rawDocSchema });
    let schemaNode = extractSchemaNodeDef(spec, rawDocSchema);
    const rename = overrides.get(pluginKey);
    if (schemaNode && rename) schemaNode = { ...schemaNode, type: rename };
    if (schemaNode) aliases.set(pluginKey, schemaNode.type);
    const nodeType = schemaNode?.type ?? spec.node?.type ?? spec.key;

    if (schemaNode) {
      Object.assign(entry, { elementType: nodeType });
      const prevOwner = nodeTypeOwners.get(nodeType);
      if (prevOwner !== undefined && prevOwner !== pluginKey) {
        throw new Error(
          `Duplicate node type "${nodeType}" owned by plugins "${prevOwner}" and "${pluginKey}"`
        );
      }
      nodeTypeOwners.set(nodeType, pluginKey);
      schemaDefs.push(schemaNode);
    }
    if (rawDocSchema) {
      if (isObj(rawDocSchema.records)) {
        for (const [name, set] of Object.entries(rawDocSchema.records)) {
          if (Object.hasOwn(recordSets, name)) {
            throw new Error(`Plugins both declare record set "${name}".`);
          }
          recordSets[name] = set;
        }
      }
      if (isObj(rawDocSchema.roots)) {
        for (const name of Object.keys(rawDocSchema.roots)) {
          if (!name || name === 'main') {
            throw new Error('Plugin declares a reserved or empty root.');
          }
          const owner = owners.get(`root:${name}`);
          if (owner) {
            throw new Error(
              `Plugins "${owner}" and "${pluginKey}" both declare named root "${name}".`
            );
          }
          owners.set(`root:${name}`, pluginKey);
        }
      }
      if (isObj(rawDocSchema.elements)) {
        for (const [elType, rawEl] of Object.entries(rawDocSchema.elements)) {
          if (!isObj(rawEl) || nodeTypeOwners.has(elType)) continue;
          const def = extractSchemaNodeDef(
            { key: elType },
            { element: { ...rawEl, type: elType } }
          );
          if (!def) continue;
          nodeTypeOwners.set(elType, pluginKey);
          schemaDefs.push(def);
        }
      }
      if (Array.isArray(rawDocSchema.overrides)) {
        for (const patch of rawDocSchema.overrides) {
          if (
            patch?.kind === 'element' &&
            patch.type &&
            patch.type !== patch.source
          ) {
            throw new TypeError(`Cannot rename plugin element ${patch.source}`);
          }
        }
      }
      if (!schemaNode && isObj(rawDocSchema.mark)) {
        const rawMark = rawDocSchema.mark;
        const markKey = asString(rawMark.key) || pluginKey;
        const markValue =
          asObject(rawMark.property) ??
          (rawMark.kind ? rawMark : { kind: 'boolean' });
        const markProp = {
          key: markKey,
          lifecycle: {
            inclusive: rawMark.inclusive !== false,
            split: asString(rawMark.split) ?? 'preserve',
            typeChange: asString(rawMark.typeChange) ?? 'preserve-if-allowed',
          },
          placement: 'text',
          value: markValue,
        };
        mergedSchemaDraft.properties = [
          ...asArr(mergedSchemaDraft.properties),
          markProp,
        ];
        hasMergedSchemaConfig = true;
      }
      const nextProps = normalizeSchemaPropertiesList(
        rawDocSchema.properties,
        !!schemaNode
      );
      for (const prop of nextProps ?? []) {
        if (
          !isObj(prop) ||
          prop.placement !== 'element' ||
          !isString(prop.key)
        ) {
          continue;
        }
        const id = `prop:${prop.key}:${JSON.stringify(prop.target)}`;
        const owner = owners.get(id);
        if (owner) {
          throw new Error(
            `Element properties overlap in declarations from "${owner}" and "${pluginKey}".`
          );
        }
        owners.set(id, pluginKey);
      }
      if (
        rawDocSchema.unknown !== undefined ||
        isString(rawDocSchema.id) ||
        rawDocSchema.root !== undefined ||
        rawDocSchema.roots !== undefined ||
        nextProps !== undefined
      ) {
        for (const field of ['id', 'version', 'unknown', 'root']) {
          const value = rawDocSchema[field];
          if (
            mergedSchemaDraft[field] !== undefined ||
            value === undefined ||
            (field === 'id' && !isString(value)) ||
            (field === 'version' && typeof value !== 'number')
          ) {
            continue;
          }
          mergedSchemaDraft[field] = value;
        }
        if (isObj(rawDocSchema.roots)) {
          mergedSchemaDraft.roots = {
            ...asObject(mergedSchemaDraft.roots),
            ...rawDocSchema.roots,
          };
        }
        if (nextProps) {
          const prev = mergedSchemaDraft.properties;
          mergedSchemaDraft.properties = Array.isArray(prev)
            ? [...nextProps, ...prev]
            : nextProps;
        }
        hasMergedSchemaConfig = true;
      }
    }
    for (const cap of resolveCapabilities(spec.capabilities, opts)) {
      if (seenCaps.has(cap.id)) continue;
      seenCaps.add(cap.id);
      capabilities.push(cap);
      hookMask |= cap.hookMask;
    }
    const isLeafPlugin = !schemaNode && !spec.node?.type;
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
      if (pluginKey !== nodeType) {
        components.set(pluginKey, resolvedComponent);
      }
      const useLeaf = isLeafPlugin && !configuredDom?.leaf;
      const useElement = !isLeafPlugin && !configuredDom?.element;
      const intrinsicTag = asString(resolvedComponent);
      if (intrinsicTag) {
        if (useLeaf) {
          const markKey = pluginKey;
          domLeafSpecs.push((marks) =>
            marks[markKey] ? { tags: [intrinsicTag] } : {}
          );
        } else if (useElement) {
          domElementSpecs.set(nodeType, () => ({ tag: intrinsicTag }));
        }
      }
      const compDomSpec = (
        resolvedComponent as {
          readonly domSpec?: (ctx: Record<string, unknown>) => unknown;
        }
      ).domSpec;
      if (isFunction(compDomSpec)) {
        if (useLeaf) {
          const markKey = pluginKey;
          domLeafSpecs.push((marks, leaf, path) => {
            if (!marks[markKey]) return {};
            const res = compDomSpec({ leaf, marks, path, text: leaf });
            return isObj(res) ? res : {};
          });
        } else if (useElement) {
          const fallbackSpec = domElementSpecs.get(nodeType);
          domElementSpecs.set(nodeType, (el, path) => {
            const res = compDomSpec({ element: el, path });
            return isObj(res) && isString(res.tag)
              ? (res as unknown as DOMElementSpecHint)
              : (fallbackSpec?.(el, path) ?? { tag: 'div' });
          });
        }
      }
      if (useLeaf && (intrinsicTag || isFunction(compDomSpec))) {
        opts.__componentLeafSpecRegistered = true;
      }
    }
    const rawFormatsSource = opts.formats ?? spec.formats;
    let resolvedFormats: Record<string, unknown> | null = null;
    if (isFunction(rawFormatsSource)) {
      try {
        const evaluated = (
          rawFormatsSource as (ctx: Record<string, unknown>) => unknown
        )({
          defineFormats: (f: unknown, formats?: unknown) =>
            formats === undefined ? f : { target: f, formats },
          options: opts,
          schema: formatSchema(
            schemaNode || spec.node ? nodeType : undefined,
            rawDocSchema?.properties ?? schemaNode?.properties,
            Boolean(rawDocSchema?.element)
          ),
        });
        if (isObj(evaluated)) resolvedFormats = evaluated;
      } catch {
        resolvedFormats = null;
      }
      if (!resolvedFormats) {
        throw new TypeError(
          `Plate plugin "${pluginKey}" formats must be a semantic mapping object.`
        );
      }
    } else if (isObj(rawFormatsSource)) {
      resolvedFormats = rawFormatsSource;
    }
    const html = asObject(resolvedFormats?.html);
    if (html?.scope === 'document') {
      throw new TypeError(
        'formats must be declared with the context-bound `defineFormats(...)` helper'
      );
    }
    if (resolvedFormats) {
      if (isFunction(rawFormatsSource)) {
        Object.assign(entry, { formatDeclaration: resolvedFormats });
      }
      if (Array.isArray(html?.match) && !html.match.length) {
        throw new TypeError('HTML match must be a non-empty array.');
      }
      const codecKey = isLeafPlugin ? pluginKey : nodeType;
      for (const [format, codec] of Object.entries(resolvedFormats)) {
        if (!isObj(codec)) continue;
        getOrInit(codecs, format, () => new Map()).set(codecKey, {
          ...codec,
          __isMark: isLeafPlugin,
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
    const pluginTargetPlugins = Array.isArray(opts.targetPlugins)
      ? opts.targetPlugins
      : Array.isArray(spec.targetPlugins)
        ? spec.targetPlugins
        : undefined;
    const skipBaseDomLeaf = Boolean(opts.__componentLeafSpecRegistered);
    const mergedShortcuts = mergeShortcutsMaps(
      spec.shortcuts,
      asObject(opts.shortcuts),
      pluginKey
    );
    for (const item of extractShortcutEntries(mergedShortcuts, pluginKey)) {
      getOrInit(shortcuts, item.combo, () => []).push({
        handler: item.handler,
        pluginKey,
        ...(item.priority !== 0 ? { priority: item.priority } : {}),
        readOnly: item.readOnly,
      });
    }
    const mergedSlots = { ...asObject(spec.slots), ...asObject(opts.slots) };
    for (const [slotName, component] of Object.entries(mergedSlots)) {
      if (component != null) {
        getOrInit(slotsMap, slotName, () => []).push({
          component,
          pluginKey,
        });
      }
    }
    for (const [srcIdx, src] of (
      [spec as unknown as Record<string, unknown>, opts] as const
    ).entries()) {
      const domLeaf = (src.dom as PluginDOMConfig | undefined)?.leaf;
      if (domLeaf && !(srcIdx === 0 && skipBaseDomLeaf)) {
        domLeafSpecs.push((marks, text, path, readOnly?: boolean) => {
          if (readOnly && editOnly(entry, 'render')) return {};
          const result = domLeaf(marks, text, path);
          return result.tags?.length === 0 && marks[pluginKey]
            ? {
                ...result,
                className:
                  `editor-${pluginKey} ${result.className ?? ''}`.trim(),
              }
            : result;
        });
      }
      if (srcIdx === 1 && src.inputRules !== undefined) {
        if (!Array.isArray(src.inputRules)) {
          throw new Error(
            'inputRules must be an array of explicit rule instances.'
          );
        }
        for (const item of src.inputRules.flat()) {
          if (isObj(item)) {
            inputRules.push({
              ...item,
              plugin:
                entry.source && isConfiguredPlugin(entry.source)
                  ? entry.source
                  : entry.handle,
            });
          }
        }
      }
      const addInject = (
        inject: Record<string, unknown>,
        targetPlugins = pluginTargetPlugins
      ) => {
        injects.push({
          inject,
          options: opts,
          pluginKey,
          ...(targetPlugins ? { targetPlugins } : {}),
        });
      };
      if (isObj(src.inject)) {
        addInject(
          src.inject,
          Array.isArray(src.inject.targetPlugins)
            ? src.inject.targetPlugins
            : pluginTargetPlugins
        );
      }
      if (isObj(src.nodeProps) || isFunction(src.nodeProps)) {
        addInject({ nodeProps: src.nodeProps });
      }
    }
  }

  capabilities.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
  for (const list of shortcuts.values()) {
    if (list.length > 1) {
      list.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    }
    for (const binding of list) Object.freeze(binding);
    Object.freeze(list);
  }

  if (Array.isArray(mergedSchemaDraft.properties)) {
    mergedSchemaDraft.properties = mergedSchemaDraft.properties.map((prop) =>
      prop?.target ? { ...prop, target: lowerTarget(prop.target) } : prop
    );
  }
  if (Object.keys(recordSets).length) {
    mergedSchemaDraft.records = {
      ...recordSets,
      ...(isObj(mergedSchemaDraft.records) ? mergedSchemaDraft.records : {}),
    };
    hasMergedSchemaConfig = true;
  }
  const mergedSchemaConfig: SchemaIdentityConfig | undefined =
    hasMergedSchemaConfig ? mergedSchemaDraft : undefined;

  return Object.freeze({
    capabilities,
    codecs,
    ...(compartmentPlugins.size > 0 ? { compartmentPlugins } : {}),
    components,
    ...(disabledPluginKeys.length
      ? { disabledPluginKeys: Object.freeze(disabledPluginKeys) }
      : {}),
    domElementSpecs,
    domLeafSpecs,
    ...(options?.schema !== undefined
      ? { explicitSchemaConfig: options.schema }
      : {}),
    hookMask,
    injects,
    inputRules: inputRules.sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0)
    ),
    interceptors: capabilities.filter(
      (slot) => (slot.hookMask & HOOK_INTERCEPT_TX) !== 0
    ),
    stages: compileStages(capabilities),
    surfaces: linkSurfaces(options?.surfaces, pluginsOrdered, capabilities),
    pluginsByKey: seen,
    pluginsOrdered,
    renderStaticByType,
    schema: compileSchema(schemaDefs, mergedSchemaConfig, aliases),
    ...(mergedSchemaConfig !== undefined
      ? { schemaConfig: mergedSchemaConfig }
      : {}),
    shortcuts: readonlyMap(shortcuts),
    slots: slotsMap,
  });
}

function readonlyMap<K, V>(map: Map<K, V>): ReadonlyMap<K, V> {
  const view: ReadonlyMap<K, V> = {
    size: map.size,
    get: map.get.bind(map),
    has: map.has.bind(map),
    entries: map.entries.bind(map),
    keys: map.keys.bind(map),
    values: map.values.bind(map),
    [Symbol.iterator]: map.entries.bind(map),
    forEach(callback, receiver) {
      for (const [key, value] of map) callback.call(receiver, value, key, view);
    },
  };
  return Object.freeze(view);
}

const transactionOnly = new WeakSet<object>();

/** Restricts a plugin command to explicit editor transactions. */
export function txOnly<T extends (...args: never[]) => unknown>(fn: T): T {
  transactionOnly.add(fn);
  return fn;
}
/** Check whether a command requires an explicit transaction via `txOnly`. */
export function isTransactionOnly(fn: unknown): boolean {
  return isFunction(fn) && transactionOnly.has(fn);
}
