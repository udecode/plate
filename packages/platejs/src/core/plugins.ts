import { cloneStateValue, createNullProtoRecord, sameValue } from './clone';
import {
  type ProjectedTxWrapper,
  runPluginCorrections,
} from './commit-pipeline';
import { extractExcludedContentTypes } from './content-expression';
import {
  definePlugin as defineLeafPlugin,
  getPluginLineage,
  HANDLE_META,
  isConfiguredPlugin,
  type PluginLifecycleHooks,
  pluginNodeType,
  readHandleMeta,
  registerPluginLifecycleHooks,
  unwrapBaseHandle,
} from './define-plugin';
import { editOnly } from './edit-only';
import type { Editor } from './editor-types';
import type { inputContext } from './input-rules';
import {
  asArr,
  asObject,
  asString,
  flattenPlugins,
  getOrInit,
  isFunction,
  isObj,
  isString,
} from './plugin-utils';
import {
  type CapabilitySlot,
  type CodecEntry,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  HOOK_PROJECT_READ,
} from './ports';
import {
  type CompiledSchema,
  compileSchema,
  EditorSchemaValidationError,
  type NodeSchema,
  type SchemaIdentityConfig,
} from './schema';
import {
  contentExpression,
  contentLimit,
  contentPrefix,
  contentToken,
} from './schema-content';
import { formatSchema, targetResolvers } from './schema-targets';
import {
  compilerOf,
  pluginShortcutsFor,
  shortcutCompiler,
  type ShortcutCompiler,
  shortcutEntries,
} from './shortcut-compiler';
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
type NodePropsTransformCtx = {
  readonly editor: Editor;
  readonly element: any;
  readonly nodeProps: any;
  readonly nodeValue: any;
  readonly path: Path;
  readonly props: any;
  readonly [key: string]: unknown;
};
type NodePropsInjectConfig = {
  readonly nodeKey?: string;
  readonly query?: (ctx: {
    readonly editor: Editor;
    readonly element: any;
    readonly nodeProps: any;
    readonly path: Path;
    readonly [key: string]: unknown;
  }) => boolean;
  readonly transformProps?: (ctx: NodePropsTransformCtx) => any;
  readonly [key: string]: unknown;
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
    set: (keyOrPatch: any, value?: any) => {
      const prev = state;
      const update = typeof keyOrPatch === 'function';
      let patch: Partial<TState>;
      if (update) {
        const draft = cloneStateValue(prev, 'draft');
        patch = keyOrPatch(draft) ?? draft;
        if (typeof patch !== 'object') {
          failType('Plugin state update must return an object or undefined.');
        }
      } else if (typeof keyOrPatch === 'object') {
        patch = keyOrPatch;
      } else {
        if (Object.is(prev[keyOrPatch as keyof TState], value)) return;
        patch = { [keyOrPatch]: value } as Partial<TState>;
      }
      const changed = createNullProtoRecord() as Partial<TState>;
      let dirty = false;
      for (const key in patch) {
        if (
          Object.hasOwn(patch, key) &&
          !(
            Object.hasOwn(prev, key) &&
            (update ? sameValue : Object.is)(prev[key], patch[key])
          )
        ) {
          changed[key] = patch[key];
          dirty = true;
        }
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

type DOMStyleHints = {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
};
/** HTML tag, attribute, void, widget, and foreign-surface metadata for element specs. */
export interface DOMWrapperHint extends DOMStyleHints {
  readonly tag: string;
}
/** Static DOM rendering hints declaring tag, attributes, wrappers, and surface flags. */
export interface DOMElementSpecHint extends DOMStyleHints {
  readonly foreignSurface?:
    | 'external-text'
    | 'foreign-widget'
    | 'nested-editor';
  readonly tag: string;
  readonly void?: boolean;
  readonly widget?: boolean;
  readonly wrappers?: readonly DOMWrapperHint[];
}
/** Tag wrapper and attribute hints returned by custom leaf specs. */
export interface DOMLeafSpecHint extends DOMStyleHints {
  readonly tags?: ReadonlyArray<string | DOMWrapperHint>;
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
  readonly apply?: (
    context: ReturnType<typeof inputContext> & {
      decline: () => void;
      next: (value?: unknown) => void;
      plugin?: PluginInputRule['plugin'];
      tx: Transaction;
    },
    match: unknown
  ) => unknown;
  readonly enabled?: (context: ReturnType<typeof inputContext>) => boolean;
  readonly followUp?: (
    context: { editor: Editor; tx: Transaction },
    match: unknown
  ) => unknown;
  readonly inline?: boolean;
  readonly match?: RegExp;
  readonly mimeTypes?: readonly string[];
  readonly on?: 'paste';
  readonly plugin?: { readonly key: string; readonly name: string };
  readonly priority?: number;
  readonly resolve?: (context: ReturnType<typeof inputContext>) => unknown;
  readonly run?: (
    editor: Editor,
    match: RegExpMatchArray,
    point: Point,
    context?: ReturnType<typeof inputContext>
  ) => boolean | void;
  readonly target?: string;
  readonly trigger?: string | RegExp | readonly string[];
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
      readonly tx: Transaction;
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
      readonly tx: Transaction;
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
  readonly target?: 'api' | 'update';
}
/** Shortcut binding value accepted by PluginSpec.shortcuts. */
export type PluginShortcutBinding<
  TOptions = any,
  TState extends object = any,
> =
  | PluginShortcutHandler<TOptions, TState>
  | PluginShortcutSpec<TOptions, TState>
  | null;

type PluginCommandMap = Record<string, (...args: any[]) => any>;
type EmptyRecord = Record<string, never>;
type StateInit =
  | Readonly<Record<string, unknown>>
  | (() => Readonly<Record<string, unknown>>);

/** Declarative plugin specification passed to definePlugin. */
export interface PluginSpec<
  TKey extends string,
  TOptions = EmptyRecord,
  TNode extends ElementNode | TextNode = ElementNode | TextNode,
  TCommands extends PluginCommandMap = EmptyRecord,
  TApi extends object = EmptyRecord,
  TState extends object = EmptyRecord,
> {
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
  readonly initialState?: StateInit;
  readonly initialViewState?: StateInit;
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
  readonly projectTransaction?: ProjectedTxWrapper;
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
  readonly surfaces?: readonly Surface[];
  readonly targetPlugins?: readonly unknown[];
  readonly update?: (ctx: Record<string, unknown>) => Record<string, unknown>;
  readonly viewState?: StateInit;
}

/** Resolved per-editor options, commands, API, and state store for a plugin. */
export interface PluginHandleAccess<
  TOptions,
  TCommands extends PluginCommandMap,
  TApi extends object,
  TState extends object,
> {
  readonly api: TApi;
  readonly do: TCommands;
  readonly options: TOptions;
  readonly state: StateStore<TState>;
}

type NormalizeEntryCtx = {
  readonly editor: Editor;
  readonly entry: readonly [any, Path];
  readonly tx: Transaction;
};
type PluginCorrectionRule = {
  readonly correct?: (
    ctx: NormalizeEntryCtx & {
      readonly node: any;
      readonly path: Path;
      readonly [key: string]: unknown;
    }
  ) => void;
  readonly event?: string;
  readonly [key: string]: unknown;
};
type PluginReadAroundCtx = {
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
};
type PluginExtendState = {
  readonly nodes: any;
  readonly root: (name: string) => any;
  readonly roots: () => ReadonlyArray<{
    readonly owners: readonly any[];
    readonly root: string;
    readonly [key: string]: unknown;
  }>;
  readonly selection: any;
  readonly transaction: ((fn: (tx: Transaction) => void) => any) & {
    readonly extend: (base: any, fn: (tx: Transaction) => void) => any;
  };
  readonly [key: string]: unknown;
};
type PluginExtendCommandCall = {
  readonly editor: Editor;
  readonly input: any;
  readonly state: PluginExtendState;
  readonly tx: Transaction;
  readonly [key: string]: unknown;
};
type CommitHookCtx = {
  readonly commit: any;
  readonly editor: Editor;
  readonly [key: string]: unknown;
};

/** Extension hooks, commands, handlers, and schema contributions returned by plugin extenders. */
export interface PluginExtendResult {
  readonly activate?: (ctx: {
    readonly acquire: (...args: any[]) => any;
    readonly afterPublish: (fn: (c: CommitHookCtx) => void) => void;
    readonly beforePublish: (
      fn: (c: CommitHookCtx & { readonly tx: any }) => any
    ) => void;
    readonly editor: Editor;
    readonly onCleanup: (fn: () => void) => void;
    readonly [key: string]: unknown;
  }) => any;
  readonly afterPublish?: (ctx: CommitHookCtx) => void;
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
      fn: (
        c: PluginExtendCommandCall & {
          readonly next: ((...args: any[]) => any) & {
            readonly after: (...args: any[]) => any;
          };
        }
      ) => any
    ) => any;
    readonly editor: Editor;
    readonly handle: (cmd: any, fn: (c: PluginExtendCommandCall) => any) => any;
    readonly [key: string]: unknown;
  }) => Record<string, unknown> | readonly any[];
  readonly corrections?: readonly PluginCorrectionRule[];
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
  readonly effectTypes?: readonly any[];
  readonly effects?: (ctx: {
    readonly afterPublish: (fn: (c: CommitHookCtx) => void) => void;
    readonly editor: Editor;
    readonly [key: string]: unknown;
  }) => any;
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
      | ((ctx: NodePropsTransformCtx) => any)
      | NodePropsInjectConfig;
    readonly [key: string]: unknown;
  };
  readonly invariants?: readonly PluginCorrectionRule[];
  readonly normalize?:
    | ((ctx: NormalizeEntryCtx) => void)
    | ReadonlyArray<{
        readonly correct?: (ctx: NormalizeEntryCtx) => void;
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
  readonly readMiddleware?: (ctx: PluginReadAroundCtx) => readonly any[];
  readonly reads?: (
    ctx: PluginReadAroundCtx
  ) => Record<string, unknown> | readonly any[];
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
    readonly tx: Transaction;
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
    readonly nodeProps?: NodePropsInjectConfig;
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

/** O(1) nominal handle carrying a plugin key, options, commands, API, and state. */
export interface PluginHandle<
  TKey extends string,
  TOptions,
  TNode extends ElementNode | TextNode,
  TCommands extends PluginCommandMap,
  TApi extends object,
  TState extends object = EmptyRecord,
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
  readonly defaultOptions: TOptions;
  readonly dependencies: readonly AnyPlugin[];
  extend<
    TExtOptions = EmptyRecord,
    TExtCommands extends PluginCommandMap = EmptyRecord,
    TExtApi extends object = EmptyRecord,
    TExtState extends object = EmptyRecord,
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
  | { readonly key?: string; readonly name?: string };

export { getPluginLineage, isConfiguredPlugin, pluginNodeType };

const resolveCapabilities = <TOptions>(
  caps: PluginCapabilitiesInput<TOptions> | undefined,
  options: TOptions
): ReadonlyArray<CapabilitySlot<any, any>> =>
  !caps ? [] : isFunction(caps) ? caps(options) : caps;

const words = (s: string) => s.split(' ');
const wordSet = (s: string) => new Set(words(s));
const EXTEND_ARRAY_KEYS =
  /*#__PURE__*/
  words(
    'surfaces contributions corrections dataTransferFormats dependencies inputRules invariants'
  );
const EXTEND_OBJ_KEYS =
  /*#__PURE__*/
  words('dom inject node slots');
const EXTEND_OBJ_FN_KEYS =
  /*#__PURE__*/
  words('api read stateFields update');
const EXTEND_OBJ_FACTORY_KEYS =
  /*#__PURE__*/
  words('initialState initialViewState viewState');
const VALID_PLUGIN_SPEC_KEYS =
  /*#__PURE__*/
  (() =>
    new Set([
      ...EXTEND_ARRAY_KEYS,
      ...EXTEND_OBJ_KEYS,
      ...EXTEND_OBJ_FN_KEYS,
      ...EXTEND_OBJ_FACTORY_KEYS,
      ...words(
        '__nodeType projectTransaction activate afterPublish capabilities commands component conflicts decorate editOnly effectTypes effects formats key nodeProps normalize on options override placeholder readMiddleware reads render renderStatic rules schema shortcuts targetPlugins'
      ),
    ]))();
const VALID_SHORTCUT_SPEC_KEYS =
  /*#__PURE__*/
  wordSet('handler keys preventDefault priority readOnly target');
const SHORTCUT_MODIFIERS: Readonly<Record<string, string>> = {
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
const SHORTCUT_MODIFIER_ORDER =
  /*#__PURE__*/
  words('Mod Meta Ctrl Alt Shift');
const SHORTCUT_KEY_ALIASES: Readonly<Record<string, string>> = {
  del: 'delete',
  down: 'arrowdown',
  esc: 'escape',
  left: 'arrowleft',
  return: 'enter',
  right: 'arrowright',
  up: 'arrowup',
};

function failType(msg: string): never {
  throw new TypeError(msg);
}
function failErr(msg: string): never {
  throw new Error(msg);
}

/** Normalizes a shortcut combo to canonical Mod+Alt+Shift+<key> form. */
export function normalizeShortcutCombo(
  combo: string,
  pluginKey = '<unknown>'
): string {
  const fail = (msg: string) => failType(`Plugin "${pluginKey}" ${msg}`);
  if (!isString(combo) || !combo.length) fail('empty shortcut');
  const parts =
    combo === '+'
      ? ['+']
      : combo.endsWith('++')
        ? [...combo.slice(0, -2).split('+'), '+']
        : combo.split('+');
  const rawKey = parts.pop() ?? '';
  const lowered = rawKey === ' ' ? rawKey : rawKey.trim().toLowerCase();
  const mods = new Set<string>();
  for (const raw of parts) {
    const t = raw.trim();
    const mod = t && SHORTCUT_MODIFIERS[t.toLowerCase()];
    if (!mod) fail(`Unknown modifier "${raw}" in "${combo}"`);
    if (mods.has(mod)) fail(`Duplicate modifier "${raw}" in "${combo}"`);
    mods.add(mod);
  }
  if (!lowered || SHORTCUT_MODIFIERS[lowered]) {
    fail(`malformed shortcut "${combo}"`);
  }
  return [
    ...SHORTCUT_MODIFIER_ORDER.filter((m) => mods.has(m)),
    SHORTCUT_KEY_ALIASES[lowered] ?? lowered,
  ].join('+');
}

const shortcutSupport: ShortcutCompiler = {
  merge: mergeShortcutsMaps,
  visit: visitShortcuts,
};

function visitShortcuts(
  shortcuts: unknown,
  pluginKey: string,
  visit?: (key: string, binding: Record<string, unknown>, combo: string) => void
) {
  if (shortcuts === undefined) return;
  const strict = !visit;
  if (!isPlainObject(shortcuts)) {
    if (strict) failType(`Plugin "${pluginKey}" shortcuts must be an object`);
    return;
  }
  const seen = strict ? new Set<string>() : null;
  for (const [rawKey, raw] of Object.entries(shortcuts)) {
    if (raw == null) continue;
    const binding = isFunction(raw) ? { handler: raw } : raw;
    if (!isPlainObject(binding)) {
      if (strict) {
        failType(`Plugin "${pluginKey}" invalid shortcut "${rawKey}"`);
      }
      continue;
    }
    if (strict) {
      for (const k of Object.keys(binding)) {
        if (!VALID_SHORTCUT_SPEC_KEYS.has(k)) {
          failType(`Unknown shortcut key "${k}" on "${pluginKey}.${rawKey}"`);
        }
      }
      if (
        ((!('keys' in binding) || binding.handler !== undefined) &&
          !isFunction(binding.handler)) ||
        (binding.readOnly !== undefined &&
          typeof binding.readOnly !== 'boolean') ||
        (binding.priority !== undefined && !Number.isFinite(binding.priority))
      ) {
        failType(`Plugin "${pluginKey}" invalid shortcut "${rawKey}"`);
      }
    }
    if (binding.keys === null) continue;
    for (const value of Array.isArray(binding.keys)
      ? binding.keys
      : [asString(binding.keys) ?? rawKey]) {
      if (!isString(value)) continue;
      const combo = normalizeShortcutCombo(value, pluginKey);
      if (seen) {
        if (seen.has(combo)) {
          failType(`Plugin "${pluginKey}" duplicate shortcut "${combo}"`);
        }
        seen.add(combo);
      } else visit?.(rawKey, binding, combo);
    }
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
        try {
          const combo = normalizeShortcutCombo(rawKey);
          if (combo !== rawKey) delete merged[combo];
        } catch {
          // non-combo named key removal
        }
        merged[rawKey] = null;
      } else if (isFunction(binding)) {
        merged[normalizeShortcutCombo(rawKey, pluginKey)] =
          binding as PluginShortcutHandler<TOptions, TState>;
      } else if (isPlainObject(binding)) {
        const prev = Object.hasOwn(merged, rawKey) ? merged[rawKey] : undefined;
        const named = isPlainObject(prev) && 'keys' in prev ? prev : undefined;
        if ('keys' in binding || named) {
          if (binding.keys === null) delete merged[rawKey];
          else {
            merged[rawKey] = named
              ? {
                  ...named,
                  ...(binding.handler && binding.handler !== named.handler
                    ? { readOnly: undefined }
                    : {}),
                  ...binding,
                }
              : { ...binding };
          }
        } else {
          merged[normalizeShortcutCombo(rawKey, pluginKey)] = (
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
    }
  }
  return merged;
}

const assertNoPrepareDocument = (input: object) => {
  if ('prepareDocument' in input) {
    failType(
      'Plate plugin `prepareDocument` is unsupported. Convert persisted documents before creating or replacing an editor value.'
    );
  }
};

function assertClosedPluginSpec(
  input: unknown,
  context: 'definePlugin' | 'extend',
  pluginKey?: string
): void {
  if (!isPlainObject(input)) failType(`${context}() requires an object`);
  const label = pluginKey ?? (asString(input.key) || '<unknown>');
  assertNoPrepareDocument(input);
  if (input.api !== undefined && !isFunction(input.api)) {
    failType('Plugin `api` must be a context factory');
  }
  if (context === 'extend' && 'name' in input) {
    failType('Plugin stage cannot define `name`');
  }
  for (const k of Object.keys(input)) {
    if (context === 'extend' && k === 'key') {
      failType(`Plugin "${label}" cannot override "key"`);
    }
    if (!VALID_PLUGIN_SPEC_KEYS.has(k)) {
      failType(`Unknown plugin spec key "${k}" in ${context}() for "${label}"`);
    }
  }
  if (context === 'definePlugin' && !asString(input.key)) {
    failType('definePlugin() requires key');
  }
  visitShortcuts(input.shortcuts, label);
}

const MERGED_COMMANDS_BRAND =
  /*#__PURE__*/
  Symbol('platejs.vnext.mergedCommands');
const MERGED_READS_BRAND =
  /*#__PURE__*/
  Symbol('platejs.vnext.mergedReads');

interface DualPluginBundle {
  readonly map: Record<string, unknown>;
  readonly middlewares: readonly unknown[];
}

function extractDualBundle(raw: unknown, brand: symbol): DualPluginBundle {
  if (!isObj(raw)) return { map: {}, middlewares: [] };
  if (raw[brand as unknown as string] === true) {
    const rec = raw as unknown as DualPluginBundle;
    return { map: { ...rec.map }, middlewares: [...rec.middlewares] };
  }
  if (Array.isArray(raw)) {
    const map: Record<string, unknown> = {};
    for (const k of Object.keys(raw)) {
      if (!/^\d+$/.test(k)) {
        map[k] = (raw as unknown as Record<string, unknown>)[k];
      }
    }
    return { map, middlewares: [...raw] };
  }
  return { map: { ...raw }, middlewares: [] };
}

/** Extracts separated named commands and around() middleware entries from a plugin commands() result. */
export const extractCommandBundle = (raw: unknown): DualPluginBundle =>
  extractDualBundle(raw, MERGED_COMMANDS_BRAND);

/** Extracts separated named read helpers and around() middleware entries from a plugin reads() result. */
export const extractReadBundle = (raw: unknown): DualPluginBundle =>
  extractDualBundle(raw, MERGED_READS_BRAND);

const composeOptionalFns = <TArgs extends readonly unknown[]>(
  a: ((...args: TArgs) => unknown) | undefined,
  b: ((...args: TArgs) => unknown) | undefined
): ((...args: TArgs) => void) | undefined =>
  !a || !b
    ? (a ?? b)
    : (...args: TArgs) => {
        a(...args);
        b(...args);
      };

const parentOf = (h: AnyPluginHandle): AnyPluginHandle | undefined => {
  const p = HANDLE_META.get(h)?.parent;
  return p && unwrapBaseHandle(p);
};

/** Returns registered function-form .extend((ctx) => ...) thunks in inheritance order. */
export const getPluginExtendFns = (
  handle: AnyPluginHandle
): ReadonlyArray<(ctx: any) => PluginExtendResult> =>
  readHandleMeta(handle)?.extFns ?? [];

/** Returns ordered activate() functions accumulated across object-form .extend() chains. */
export function getPluginActivateSteps(
  handle: AnyPluginHandle
): ReadonlyArray<(ctx: Record<string, unknown>) => unknown> {
  const steps = readHandleMeta(handle)?.act;
  if (steps) return steps;
  const fn = unwrapBaseHandle(handle).spec.activate;
  return isFunction(fn) ? [fn] : [];
}

/** Checks whether a plugin handle derives from a given ancestor handle. */
export function isDescendantHandle(
  candidate: AnyPluginHandle,
  ancestor: AnyPluginHandle
): boolean {
  const target = unwrapBaseHandle(ancestor);
  let cur: AnyPluginHandle | undefined = unwrapBaseHandle(candidate);
  if (cur === target && candidate !== ancestor) return true;
  while ((cur = HANDLE_META.get(cur)?.parent)) {
    const unwrapped = unwrapBaseHandle(cur);
    if (cur === ancestor || unwrapped === target) return true;
    cur = unwrapped;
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
  for (let anc: AnyPluginHandle | undefined = base; anc; anc = parentOf(anc)) {
    if (anc === walk) return existing;
    ancestors.add(anc);
  }
  const replay: unknown[] = [];
  while (!ancestors.has(walk)) {
    const step = HANDLE_META.get(walk);
    if (!step?.parent) break;
    replay.push(step.extension);
    walk = unwrapBaseHandle(step.parent);
  }
  if (walk === base || !replay.length) return incoming;
  let merged: AnyPluginHandle = existing;
  for (let i = replay.length - 1; i >= 0; i -= 1) {
    merged = merged.extend(replay[i] as any);
  }
  return merged;
}

/** Returns the direct parent handle from which this handle was extended, if any. */
export const getPluginParent = (
  handle: AnyPluginHandle
): AnyPluginHandle | undefined => readHandleMeta(handle)?.parent;

/** Reject attempts to disable the required debug or HTML plugin. */
export function assertCoreEnabled(
  key: string,
  options: Record<string, unknown>
) {
  if ((key === 'debug' || key === 'html') && options.enabled === false) {
    failType(`Cannot disable required plugin ${key}`);
  }
}

function mergePluginSpecs(
  baseSpec: Record<string, unknown>,
  extSpec: Record<string, unknown>,
  baseHandle: AnyPluginHandle,
  defaultOptions: unknown
) {
  const merged: Record<string, unknown> = {
    ...baseSpec,
    ...extSpec,
    key: baseSpec.key,
    options: {
      ...(defaultOptions as Record<string, unknown>),
      ...asObject(extSpec.options),
    },
  };
  const mergeKey = (k: string, combine: (a: any, b: any) => unknown) => {
    const a = baseSpec[k];
    const b = extSpec[k];
    if (a !== undefined && b !== undefined) merged[k] = combine(a, b);
    else if (a !== undefined || b !== undefined) merged[k] = b ?? a;
  };
  for (const k of EXTEND_ARRAY_KEYS) {
    mergeKey(k, (a: readonly unknown[], b: readonly unknown[]) =>
      k === 'dependencies'
        ? [
            ...new Map(
              [...a, ...b].map((item: any) => [
                getPluginLineage(isConfiguredPlugin(item) ? item.handle : item),
                item,
              ])
            ).values(),
          ]
        : [...a, ...b]
    );
  }
  for (const k of EXTEND_OBJ_KEYS) mergeKey(k, (a, b) => ({ ...a, ...b }));
  for (const k of EXTEND_OBJ_FN_KEYS) {
    mergeKey(k, (a, b) => (...args: unknown[]) => {
      const first = asObject(a(...args));
      if (first && (k === 'api' || k === 'update') && isObj(args[0])) {
        args[0] = { ...args[0], [k]: { ...asObject(args[0][k]), ...first } };
      }
      const second = asObject(b(...args));
      if (
        k === 'api' &&
        [first, second].some((r) => r && 'then' in r && isFunction(r.then))
      ) {
        failType('Plugin API factories must be synchronous.');
      }
      return { ...first, ...second };
    });
  }
  for (const k of EXTEND_OBJ_FACTORY_KEYS) {
    mergeKey(k, (a, b) => () => ({
      ...(isFunction(a) ? a() : a),
      ...(isFunction(b) ? b() : b),
    }));
  }
  for (const [k, brand] of [
    ['commands', MERGED_COMMANDS_BRAND],
    ['reads', MERGED_READS_BRAND],
  ] as const) {
    mergeKey(k, (a, b) =>
      typeof a === 'function' || typeof b === 'function'
        ? (ctx: unknown) => {
            const ba = extractDualBundle(
              typeof a === 'function' ? a(ctx) : undefined,
              brand
            );
            const bb = extractDualBundle(
              typeof b === 'function' ? b(ctx) : undefined,
              brand
            );
            return {
              [brand]: true as const,
              map: { ...ba.map, ...bb.map },
              middlewares: [...ba.middlewares, ...bb.middlewares],
            };
          }
        : b
    );
  }
  mergeKey('capabilities', (a, b) => (opts: unknown) => [
    ...resolveCapabilities(a, opts),
    ...resolveCapabilities(b, opts),
  ]);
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
          const cleanups = nextActSteps.map((f) => f(ctx)).filter(isFunction);
          return cleanups.length
            ? () => cleanups.forEach((fn) => fn())
            : undefined;
        };
  for (const k of ['afterPublish', 'effects', 'normalize'] as const) {
    mergeKey(k, (a, b) =>
      k === 'normalize' && !(isFunction(a) && isFunction(b))
        ? b
        : composeOptionalFns(a, b)
    );
  }
  for (const k of ['decorate', 'renderStatic', 'schema'] as const) {
    if (extSpec[k] === undefined && baseSpec[k] !== undefined) {
      merged[k] = baseSpec[k];
    }
  }
  mergeKey('on', (a: Record<string, unknown>, b: Record<string, unknown>) => {
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) {
      out[k] =
        isFunction(out[k]) && isFunction(v)
          ? composeOptionalFns(out[k] as any, v as any)
          : v;
    }
    return out;
  });
  mergeKey('formats', (a, b) =>
    isFunction(b) ? b : { ...asObject(a), ...asObject(b) }
  );
  mergeKey('readMiddleware', (a, b) =>
    typeof a === 'function' && typeof b === 'function'
      ? (ctx: unknown) => [...asArr(a(ctx)), ...asArr(b(ctx))]
      : b
  );
  mergeKey('rules', (a, b) =>
    Array.isArray(a) || Array.isArray(b)
      ? [...asArr(a), ...asArr(b)]
      : Object.assign({}, a, b)
  );
  merged.shortcuts = mergeShortcutsMaps(
    baseSpec.shortcuts as any,
    extSpec.shortcuts as any,
    baseSpec.key as string
  );
  return { mergedSpec: merged, nextActSteps };
}

const rejectConfigured = () => failType('Plugin is already configured');

const checkPluginStage = (
  stage: unknown,
  pluginKey: string,
  named: boolean
) => {
  assertClosedPluginSpec(stage, 'extend', pluginKey);
  if (named && isPlainObject(stage) && 'component' in stage) {
    failType(
      'Please declare the default in the constructor or replace it through terminal .configure({ component })'
    );
  }
};

const cachedFullHooks: Array<PluginLifecycleHooks | undefined> = [];
const getFullPluginHooks = (named: boolean): PluginLifecycleHooks =>
  (cachedFullHooks[named ? 1 : 0] ??= {
    checkConfig: (value, key) => {
      if (!isPlainObject(value)) {
        failType('Expected plugin configuration object');
      }
      if (named) {
        if ('options' in value) {
          failType('Cannot configure options. Use initialState.');
        }
        const { enabled: _e, ...stage } = value;
        assertClosedPluginSpec(stage, 'extend', key);
      }
      return value;
    },
    ...(named
      ? {
          configuredExtras: {
            configure: rejectConfigured,
            extend: rejectConfigured,
          },
        }
      : {}),
    extend: (handle, spec, ext, defaultOptions, nextMeta) => {
      const key = spec.key as string;
      if (isFunction(ext)) {
        nextMeta.extFns = [
          ...(nextMeta.extFns ?? []),
          named
            ? (ctx: any) => {
                const stage = (ext as (c: any) => PluginExtendResult)(ctx);
                checkPluginStage(stage, key, true);
                return stage;
              }
            : (ext as (c: any) => PluginExtendResult),
        ];
        return { ...spec };
      }
      checkPluginStage(ext, key, named);
      const { mergedSpec, nextActSteps } = mergePluginSpecs(
        spec,
        ext as Record<string, unknown>,
        handle,
        defaultOptions
      );
      nextMeta.act = nextActSteps;
      return mergedSpec;
    },
    extraProps: { [shortcutCompiler]: shortcutSupport },
    prepare: (spec) => {
      assertClosedPluginSpec(spec, 'definePlugin');
      return spec.shortcuts
        ? {
            ...spec,
            shortcuts: mergeShortcutsMaps(
              undefined,
              spec.shortcuts as any,
              spec.key as string
            ),
          }
        : spec;
    },
  });

/** Ensures full `.extend()` lifecycle hooks are registered for leaf plugins such as `HistoryPlugin`. */
export function ensureFullPluginHooks(): void {
  registerPluginLifecycleHooks(getFullPluginHooks);
}

/** Defines a nominal PluginHandle with typed options, commands, API, and state. */
export function definePlugin<
  const TKey extends string,
  TOptions = EmptyRecord,
  TNode extends ElementNode | TextNode = ElementNode | TextNode,
  TCommands extends PluginCommandMap = EmptyRecord,
  TApi extends object = EmptyRecord,
  TState extends object = EmptyRecord,
>(
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>,
  named = false
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  ensureFullPluginHooks();
  return defineLeafPlugin(spec, named, getFullPluginHooks(named));
}

/** Resolved plugin handle and merged options stored inside a CompiledKit. */
export interface CompiledPluginEntry {
  readonly elementType?: string;
  readonly formatDeclaration?: Readonly<Record<string, unknown>>;
  readonly handle: AnyPluginHandle;
  readonly key: string;
  readonly options: Record<string, unknown>;
  readonly schemaDeclaration?: Readonly<Record<string, unknown>>;
  readonly source?: AnyPlugin;
}

type KitInjectEntry = {
  readonly inject: Record<string, unknown>;
  readonly options?: Record<string, unknown>;
  readonly pluginKey: string;
  readonly targetPlugins?: readonly string[];
};
type KitRenderStaticEntry = {
  readonly options: Record<string, unknown>;
  readonly render: NonNullable<PluginSpec<any, any>['renderStatic']>;
};
type KitShortcutEntry = {
  readonly handler: PluginShortcutHandler;
  readonly pluginKey: string;
  readonly priority?: number;
  readonly readOnly: boolean;
};
type KitSlotEntry = { readonly component: unknown; readonly pluginKey: string };

/** Pre-compiled immutable plugin registry shared across editor instances. */
export interface CompiledKit {
  readonly capabilities: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly codecs: ReadonlyMap<string, ReadonlyMap<string, CodecEntry>>;
  readonly compartmentPlugins?: ReadonlyMap<string, readonly string[]>;
  readonly components: ReadonlyMap<string, unknown>;
  readonly disabledPluginKeys?: readonly string[];
  readonly domElementSpecs: ReadonlyMap<
    string,
    NonNullable<PluginDOMConfig['element']>
  >;
  readonly domLeafSpecs: ReadonlyArray<NonNullable<PluginDOMConfig['leaf']>>;
  readonly explicitSchemaConfig?: SchemaIdentityConfig;
  readonly hookMask: number;
  readonly injects: readonly KitInjectEntry[];
  readonly inputRules: readonly PluginInputRule[];
  readonly interceptors: CompiledKit['capabilities'];
  readonly pluginsByKey: ReadonlyMap<string, CompiledPluginEntry>;
  readonly pluginsOrdered: readonly CompiledPluginEntry[];
  readonly renderStaticByType: ReadonlyMap<string, KitRenderStaticEntry>;
  readonly schema: CompiledSchema;
  readonly schemaConfig?: SchemaIdentityConfig;
  readonly shortcuts: ReadonlyMap<string, readonly KitShortcutEntry[]>;
  readonly slots: ReadonlyMap<string, readonly KitSlotEntry[]>;
  readonly stages: ReturnType<typeof compileStages>;
  readonly surfaces: ReturnType<typeof linkSurfaces>;
}

const MERGEABLE_OPTION_KEYS =
  /*#__PURE__*/
  wordSet('decorate initialState render shortcuts slots');

function mergeDefinedOptions(
  base: Record<string, unknown>,
  override: Record<string, unknown> | null
): Record<string, unknown> {
  if (!override) return { ...base };
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v !== undefined) {
      out[k] =
        MERGEABLE_OPTION_KEYS.has(k) &&
        isPlainObject(out[k]) &&
        isPlainObject(v)
          ? { ...out[k], ...v }
          : v;
    }
  }
  return out;
}

function collectPlugins(plugins: readonly AnyPlugin[]) {
  const seen = new Map<string, CompiledPluginEntry>();
  const compartmentPlugins = new Map<string, string[]>();
  const visiting = new Set<string>();
  const collect = (inputs: readonly AnyPlugin[], isDep = false) => {
    for (const raw of inputs) {
      const configured = isConfiguredPlugin(raw);
      const handle = configured ? raw.handle : raw;
      const { key } = handle;
      assertNoPrepareDocument(handle.spec);
      const overrideOptions = configured
        ? (raw.options as Record<string, unknown>)
        : null;
      const existing = seen.get(key);
      if (existing) {
        if (getPluginLineage(handle) !== getPluginLineage(existing.handle)) {
          failErr(`Plugin key collision "${key}"`);
        }
        if (isDep) continue;
        const upgraded = mergeSiblingHandles(existing.handle, handle);
        const baseOpts =
          upgraded !== existing.handle
            ? mergeDefinedOptions(
                upgraded.defaultOptions as Record<string, unknown>,
                existing.options
              )
            : existing.options;
        seen.set(key, {
          ...existing,
          handle: upgraded,
          options: mergeDefinedOptions(
            baseOpts.enabled === false
              ? { ...baseOpts, enabled: true }
              : baseOpts,
            overrideOptions
          ),
          source: raw,
        });
        continue;
      }
      if (visiting.has(key)) {
        const path = [...visiting];
        failErr(
          `Circular plugin dependency: ${[...path.slice(path.indexOf(key)), key].join(' -> ')}`
        );
      }
      visiting.add(key);
      if (handle.spec.dependencies?.length) {
        collect(handle.spec.dependencies, true);
      }
      const mergedOptions = mergeDefinedOptions(
        handle.defaultOptions as Record<string, unknown>,
        overrideOptions
      );
      seen.set(key, {
        handle,
        key,
        options:
          handle.spec.inputRules && mergedOptions.inputRules === undefined
            ? { ...mergedOptions, inputRules: handle.spec.inputRules }
            : mergedOptions,
        source: raw,
      });
      if (key.startsWith('compartment:')) {
        const inner = flattenPlugins(mergedOptions.input);
        const beforeKeys = new Set(seen.keys());
        collect(inner, isDep);
        const owned = new Set(
          inner.map((item) =>
            isConfiguredPlugin(item) ? item.handle.key : item.key
          )
        );
        for (const k of seen.keys()) if (!beforeKeys.has(k)) owned.add(k);
        compartmentPlugins.set(key, [...owned]);
      }
      visiting.delete(key);
    }
  };
  collect(plugins);
  return { compartmentPlugins, seen };
}

/** Optional configuration passed when compiling a plugin kit. */
export interface CreateKitOptions {
  readonly schema?: SchemaIdentityConfig;
  readonly surfaces?: readonly Surface[];
}

const compileStages = (slots: CompiledKit['capabilities']) => {
  const by = (mask: number) => slots.filter((s) => (s.hookMask & mask) !== 0);
  return Object.freeze({
    admit: by(HOOK_BEFORE_COMMIT),
    commit: { observe: by(HOOK_ON_COMMIT), prepare: by(HOOK_PREPARE_COMMIT) },
    correct: runPluginCorrections,
    project: by(HOOK_PROJECT_READ),
  });
};

function extractContentRuleMeta(raw: unknown): Partial<NodeSchema> {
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
  if (Array.isArray(allowed.rules)) {
    if (allowed.kind === 'all') {
      const pos = allowed.rules.filter((r) => isObj(r) && r.kind !== 'not');
      if (pos.length === 1) ({ content } = extractContentRuleMeta(pos[0]));
      const ex = extractExcludedContentTypes(allowed);
      if (ex.size) excludedChildren = [...ex];
    } else if (allowed.kind === 'any') {
      const tokens = allowed.rules
        .map((r) => (isObj(r) ? contentToken(r) : undefined))
        .filter(isString);
      if (tokens.length) content = tokens.join(' | ');
    }
  }
  return {
    content,
    contentMax: contentLimit(raw.max),
    contentMin: contentLimit(raw.min),
    defaultChild: asString(asObject(raw.default)?.type),
    excludedChildren,
  };
}

function extractSchemaNodeDef(
  spec: Pick<PluginSpec<string>, 'key' | 'node'>,
  rawSchema: Record<string, unknown> | null
): NodeSchema | null {
  const el = asObject(rawSchema?.element);
  const { node } = spec;
  if (!node && !el) return null;
  const result: Record<string, unknown> = { ...node };
  for (const [k, v] of Object.entries(extractContentRuleMeta(el?.content))) {
    if (v !== undefined && result[k] == null) result[k] = v;
  }
  const roots = rawSchema?.contentRoots;
  const groups =
    node?.groups ??
    (Array.isArray(el?.groups) ? el.groups.filter(isString) : undefined);
  const set = (k: string, v: unknown) => {
    if (v !== undefined) result[k] = v;
  };
  set(
    'blockContent',
    typeof el?.blockContent === 'boolean' ? el.blockContent : node?.blockContent
  );
  set(
    'contentRoots',
    Array.isArray(roots)
      ? Object.fromEntries(
          roots.filter((r) => isString(r?.slot)).map((r) => [r.slot, r])
        )
      : (asObject(el?.contentRoots) ?? node?.contentRoots)
  );
  set('group', node?.group ?? asString(el?.group));
  set('groups', groups?.length ? groups : undefined);
  set('slice', asObject(el?.slice) ?? node?.slice);
  set('structure', asObject(el?.structure) ?? node?.structure);
  set(
    'selectable',
    typeof el?.selectable === 'boolean' ? el.selectable : undefined
  );
  const ev = el?.void;
  if (
    node?.inline === true ||
    el?.inline === true ||
    ev === 'inline' ||
    ev === 'markable-inline' ||
    el?.kind === 'inline'
  ) {
    result.inline = true;
  }
  if (el?.isolating === true) result.isolating = true;
  if (ev === 'markable-inline') result.markableVoid = true;
  if (node?.object === true || el?.object === true) result.object = true;
  if (el?.readOnly === true) result.readOnly = true;
  if (
    node?.void === true ||
    ev === true ||
    isString(ev) ||
    el?.kind === 'void'
  ) {
    result.void = true;
  }
  const elProps = asObject(el?.properties);
  const scProps = asObject(rawSchema?.properties);
  if (elProps || scProps) {
    result.properties = {
      ...node?.properties,
      ...(scProps
        ? Object.fromEntries(
            Object.entries(scProps).filter(([, v]) => !isObj(v) || !v.placement)
          )
        : undefined),
      ...elProps,
    };
  }
  result.type = asString(el?.type) ?? node?.type ?? spec.key;
  return result as unknown as NodeSchema;
}

function normalizeSchemaPropertiesList(
  rawProps: unknown,
  explicitPlacement = false
): readonly unknown[] | undefined {
  if (!explicitPlacement && Array.isArray(rawProps)) return rawProps;
  if (!isObj(rawProps)) return undefined;
  const list: unknown[] = [];
  for (const [propKey, desc] of Object.entries(rawProps)) {
    if (!isObj(desc) || (explicitPlacement && !desc.placement)) continue;
    list.push(
      desc.placement === 'element' || desc.placement === 'text'
        ? isString(desc.key) && desc.key.length
          ? desc
          : { ...desc, key: propKey }
        : { key: propKey, placement: 'element', value: desc }
    );
  }
  return list.length ? list : undefined;
}

/** Compiles a plugin list into a flat, reusable CompiledKit. */
export function createKit(
  plugins: readonly AnyPlugin[],
  options?: CreateKitOptions
): CompiledKit {
  const { compartmentPlugins, seen } = collectPlugins(plugins);

  for (const entry of seen.values()) {
    for (const overrideMap of [
      (entry.handle.spec as unknown as Record<string, unknown>).override,
      entry.options.override,
    ]) {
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

  const disabledPluginKeys: string[] = [];
  for (const [key, entry] of seen) {
    assertCoreEnabled(key, entry.options);
    if (entry.options.enabled === false) {
      disabledPluginKeys.push(key);
      continue;
    }
    for (const conflict of entry.handle.spec.conflicts ?? []) {
      const other = seen.get(conflict.key);
      if (
        other &&
        other.options.enabled !== false &&
        (isConfiguredPlugin(conflict)
          ? other.source === conflict
          : 'spec' in conflict && isDescendantHandle(other.handle, conflict))
      ) {
        failErr(`Plugin "${key}" conflicts with "${other.key}".`);
      }
    }
    for (const dep of entry.handle.spec.dependencies ?? []) {
      const configured = isConfiguredPlugin(dep);
      const depKey = configured ? dep.handle.key : dep.key;
      const target = seen.get(depKey);
      if (configured && target?.source !== dep) {
        failErr(
          `Plugin "${key}" requires a different configuration of "${depKey}".`
        );
      }
      if (target?.options.enabled === false) {
        failErr(`Plugin "${key}" requires disabled dependency "${depKey}".`);
      }
    }
  }
  for (const key of disabledPluginKeys) seen.delete(key);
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
  const injects: KitInjectEntry[] = [];
  const slotsMap = new Map<string, KitSlotEntry[]>();
  const inputRules: PluginInputRule[] = [];
  const codecs = new Map<string, Map<string, CodecEntry>>();
  const renderStaticByType = new Map<string, KitRenderStaticEntry>();
  const shortcuts = new Map<string, KitShortcutEntry[]>();
  let hookMask = 0;

  const overrides = new Map<string, string>();
  const checkDescriptor = (source: unknown, kind: string) => {
    if (!isObj(source) || !isString(source.key)) return;
    const entry = seen.get(source.key);
    if (!entry) {
      if (source.key !== 'paragraph') {
        failErr(`Schema ${kind} missing plugin "${source.key}".`);
      }
      return;
    }
    const handle = isObj(source.handle) ? source.handle : source;
    if (
      'spec' in handle &&
      getPluginLineage(handle as any) !== getPluginLineage(entry.handle)
    ) {
      failErr(`Schema ${kind} family mismatch "${source.key}".`);
    }
  };
  for (const override of asArr(mergedSchemaDraft.overrides)) {
    const args = asObject(override)?.args;
    if (!Array.isArray(args)) continue;
    const [source, patch] = args;
    checkDescriptor(source, 'override');
    const elType = asObject(asObject(patch)?.element)?.type;
    if (isString(elType)) overrides.set(source.key, elType);
  }
  const lowerTarget = (target: unknown) =>
    isObj(target)
      ? (targetResolvers.get(target)?.((source) => {
          checkDescriptor(source, 'relationship');
          return isObj(source) && isString(source.key)
            ? overrides.get(source.key)
            : undefined;
        }) ?? target)
      : target;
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

  const resolveType = (key: string, fallbackSpec?: any) => {
    const target = seen.get(key)?.handle.spec ?? fallbackSpec;
    return (
      overrides.get(key) ??
      asObject(asObject(target?.schema)?.element)?.type ??
      target?.node?.type ??
      key
    );
  };

  const evaluateRawSpecSchema = (
    spec: PluginSpec<any, any, any, any, any, any>,
    opts?: Readonly<Record<string, unknown>>
  ): Record<string, unknown> | null => {
    if (!isFunction(spec.schema)) return asObject(spec.schema) ?? null;
    try {
      const baseInit = isFunction(spec.initialState)
        ? spec.initialState()
        : asObject(spec.initialState);
      return (
        asObject(
          (spec.schema as (ctx: Record<string, unknown>) => unknown)({
            initialState: { ...baseInit, ...asObject(opts?.initialState) },
            name: spec.key,
            options: opts ?? {},
            plugins: {
              blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
              inlineContent: () => ({ allowed: { kind: 'inline' } }),
              options: (key: string) => seen.get(key)?.options,
              targetType: (key: string) => {
                const inst = seen.get(key);
                return (
                  inst &&
                  (overrides.get(key) ??
                    inst.handle.spec.node?.type ??
                    inst.key)
                );
              },
            },
            targetElementTypes: (Array.isArray(opts?.targetPlugins)
              ? opts.targetPlugins
              : (spec.targetPlugins ?? [])
            ).map((p) => (isString(p) ? p : resolveType(p.key, p.spec))),
          })
        ) ?? null
      );
    } catch (error) {
      if (error instanceof EditorSchemaValidationError) throw error;
      return null;
    }
  };

  const owners = new Map<string, string>();
  const claimOwner = (id: string, pluginKey: string, label: string) => {
    const prev = owners.get(id);
    if (prev) failErr(`Duplicate ${label} from "${prev}" and "${pluginKey}".`);
    owners.set(id, pluginKey);
  };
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
    const nodeType = schemaNode?.type ?? spec.node?.type ?? spec.key;
    if (schemaNode) {
      aliases.set(pluginKey, nodeType);
      Object.assign(entry, { elementType: nodeType });
      const prevOwner = nodeTypeOwners.get(nodeType);
      if (prevOwner !== undefined && prevOwner !== pluginKey) {
        failErr(
          `Duplicate node type "${nodeType}" ("${prevOwner}" / "${pluginKey}")`
        );
      }
      nodeTypeOwners.set(nodeType, pluginKey);
      schemaDefs.push(schemaNode);
    }
    if (rawDocSchema) {
      if (isObj(rawDocSchema.records)) {
        for (const [name, set] of Object.entries(rawDocSchema.records)) {
          if (Object.hasOwn(recordSets, name)) {
            failErr(`Duplicate record set "${name}".`);
          }
          recordSets[name] = set;
        }
      }
      if (isObj(rawDocSchema.roots)) {
        for (const name of Object.keys(rawDocSchema.roots)) {
          if (!name || name === 'main') failErr('Invalid named root.');
          claimOwner(`root:${name}`, pluginKey, `named root "${name}"`);
        }
        mergedSchemaDraft.roots = {
          ...asObject(mergedSchemaDraft.roots),
          ...rawDocSchema.roots,
        };
        hasMergedSchemaConfig = true;
      }
      if (isObj(rawDocSchema.elements)) {
        for (const [elType, rawEl] of Object.entries(rawDocSchema.elements)) {
          if (!isObj(rawEl) || nodeTypeOwners.has(elType)) continue;
          const def = extractSchemaNodeDef(
            { key: elType },
            { element: { ...rawEl, type: elType } }
          );
          if (def) {
            nodeTypeOwners.set(elType, pluginKey);
            schemaDefs.push(def);
          }
        }
      }
      for (const patch of asArr(rawDocSchema.overrides)) {
        const p = asObject(patch);
        if (p?.kind === 'element' && p.type && p.type !== p.source) {
          failType(`Cannot rename plugin element ${String(p.source)}`);
        }
      }
      if (!schemaNode && isObj(rawDocSchema.mark)) {
        const rawMark = rawDocSchema.mark;
        mergedSchemaDraft.properties = [
          ...asArr(mergedSchemaDraft.properties),
          {
            key: asString(rawMark.key) || pluginKey,
            lifecycle: {
              inclusive: rawMark.inclusive !== false,
              split: asString(rawMark.split) ?? 'preserve',
              typeChange: asString(rawMark.typeChange) ?? 'preserve-if-allowed',
            },
            placement: 'text',
            value:
              asObject(rawMark.property) ??
              (rawMark.kind ? rawMark : { kind: 'boolean' }),
          },
        ];
        hasMergedSchemaConfig = true;
      }
      const nextProps = normalizeSchemaPropertiesList(
        rawDocSchema.properties,
        Boolean(schemaNode)
      );
      if (nextProps) {
        for (const prop of nextProps) {
          if (
            isObj(prop) &&
            prop.placement === 'element' &&
            isString(prop.key)
          ) {
            claimOwner(
              `prop:${prop.key}:${JSON.stringify(prop.target)}`,
              pluginKey,
              'element property'
            );
          }
        }
        mergedSchemaDraft.properties = [
          ...nextProps,
          ...asArr(mergedSchemaDraft.properties),
        ];
        hasMergedSchemaConfig = true;
      }
      for (const field of ['id', 'version', 'unknown', 'root'] as const) {
        const value = rawDocSchema[field];
        if (
          mergedSchemaDraft[field] === undefined &&
          value !== undefined &&
          (field !== 'id' || isString(value)) &&
          (field !== 'version' || typeof value === 'number')
        ) {
          mergedSchemaDraft[field] = value;
          hasMergedSchemaConfig = true;
        }
      }
    }

    for (const cap of resolveCapabilities(spec.capabilities, opts)) {
      if (!seenCaps.has(cap.id)) {
        seenCaps.add(cap.id);
        capabilities.push(cap);
        hookMask |= cap.hookMask;
      }
    }

    const isLeafPlugin = !schemaNode && !spec.node?.type;
    const configuredDom = opts.dom as PluginDOMConfig | undefined;
    const elSpec = configuredDom?.element ?? spec.dom?.element;
    if (elSpec) domElementSpecs.set(nodeType, elSpec);
    const resolvedComponent =
      opts.component ??
      asObject(opts.render)?.node ??
      spec.component ??
      spec.render?.node;
    if (resolvedComponent !== undefined) {
      components.set(nodeType, resolvedComponent);
      if (pluginKey !== nodeType) components.set(pluginKey, resolvedComponent);
      const intrinsicTag = asString(resolvedComponent);
      const compDomSpec = (
        resolvedComponent as { readonly domSpec?: (c: any) => unknown }
      ).domSpec;
      if (isLeafPlugin && !configuredDom?.leaf) {
        if (intrinsicTag) {
          domLeafSpecs.push((marks) =>
            marks[pluginKey] ? { tags: [intrinsicTag] } : {}
          );
        }
        if (isFunction(compDomSpec)) {
          domLeafSpecs.push((marks, leaf, path) =>
            marks[pluginKey]
              ? (asObject(compDomSpec({ leaf, marks, path, text: leaf })) ?? {})
              : {}
          );
        }
        if (intrinsicTag || isFunction(compDomSpec)) {
          opts.__componentLeafSpecRegistered = true;
        }
      } else if (!isLeafPlugin && !configuredDom?.element) {
        if (intrinsicTag) {
          domElementSpecs.set(nodeType, () => ({ tag: intrinsicTag }));
        }
        if (isFunction(compDomSpec)) {
          const fallback = domElementSpecs.get(nodeType);
          domElementSpecs.set(nodeType, (el, path) => {
            const res = compDomSpec({ element: el, path });
            return isObj(res) && isString(res.tag)
              ? (res as unknown as DOMElementSpecHint)
              : (fallback?.(el, path) ?? { tag: 'div' });
          });
        }
      }
    }

    const rawFormatsSource = opts.formats ?? spec.formats;
    let resolvedFormats: Record<string, unknown> | null = null;
    if (isFunction(rawFormatsSource)) {
      try {
        resolvedFormats =
          asObject(
            (rawFormatsSource as (ctx: Record<string, unknown>) => unknown)({
              defineFormats: (f: unknown, formats?: unknown) =>
                formats === undefined ? f : { formats, target: f },
              options: opts,
              schema: formatSchema(
                schemaNode || spec.node ? nodeType : undefined,
                rawDocSchema?.properties ?? schemaNode?.properties,
                Boolean(rawDocSchema?.element)
              ),
            })
          ) ?? null;
      } catch {
        resolvedFormats = null;
      }
      if (!resolvedFormats) {
        failType(
          `Plate plugin "${pluginKey}" formats must be a semantic mapping object.`
        );
      }
    } else if (isObj(rawFormatsSource)) {
      resolvedFormats = rawFormatsSource;
    }
    const html = asObject(resolvedFormats?.html);
    if (html?.scope === 'document') {
      failType(
        'formats must be declared with the context-bound `defineFormats(...)` helper'
      );
    }
    if (resolvedFormats) {
      if (isFunction(rawFormatsSource)) {
        Object.assign(entry, { formatDeclaration: resolvedFormats });
      }
      if (Array.isArray(html?.match) && !html.match.length) {
        failType('HTML match must be a non-empty array.');
      }
      const codecKey = isLeafPlugin ? pluginKey : nodeType;
      for (const [format, codec] of Object.entries(resolvedFormats)) {
        if (isObj(codec)) {
          getOrInit(codecs, format, () => new Map()).set(codecKey, {
            ...codec,
            __isMark: isLeafPlugin,
            __key: codecKey,
          });
        }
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
    for (const item of shortcutEntries(
      compilerOf(entry.handle)?.visit,
      pluginShortcutsFor(
        entry.handle,
        spec.shortcuts,
        asObject(opts.shortcuts)
      ),
      pluginKey
    )) {
      getOrInit(shortcuts, item.combo, () => []).push({
        handler: item.handler,
        pluginKey,
        ...(item.priority !== 0 ? { priority: item.priority } : {}),
        readOnly: item.readOnly,
      });
    }
    for (const [slotName, component] of Object.entries({
      ...asObject(spec.slots),
      ...asObject(opts.slots),
    })) {
      if (component != null) {
        getOrInit(slotsMap, slotName, () => []).push({ component, pluginKey });
      }
    }
    if (opts.inputRules !== undefined) {
      if (!Array.isArray(opts.inputRules)) {
        failErr('inputRules must be an array of explicit rule instances.');
      }
      const rulePlugin =
        entry.source && isConfiguredPlugin(entry.source)
          ? entry.source
          : entry.handle;
      for (const item of (opts.inputRules as readonly unknown[]).flat()) {
        if (isObj(item)) inputRules.push({ ...item, plugin: rulePlugin });
      }
    }
    const skipBaseDomLeaf = Boolean(opts.__componentLeafSpecRegistered);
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
    list.forEach(Object.freeze);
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
      ...asObject(mergedSchemaDraft.records),
    };
    hasMergedSchemaConfig = true;
  }
  const mergedSchemaConfig: SchemaIdentityConfig | undefined =
    hasMergedSchemaConfig ? mergedSchemaDraft : undefined;
  const surfaces = linkSurfaces(
    options?.surfaces,
    pluginsOrdered,
    capabilities
  );

  return Object.freeze({
    capabilities,
    codecs,
    ...(compartmentPlugins.size ? { compartmentPlugins } : {}),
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
    pluginsByKey: seen,
    pluginsOrdered,
    renderStaticByType,
    schema: compileSchema(schemaDefs, mergedSchemaConfig, aliases),
    ...(mergedSchemaConfig !== undefined
      ? { schemaConfig: mergedSchemaConfig }
      : {}),
    shortcuts: readonlyMap(shortcuts),
    slots: slotsMap,
    stages: compileStages(capabilities),
    surfaces,
  });
}

function readonlyMap<K, V>(map: Map<K, V>): ReadonlyMap<K, V> {
  const view: ReadonlyMap<K, V> = Object.freeze({
    [Symbol.iterator]: map.entries.bind(map),
    entries: map.entries.bind(map),
    forEach(cb: (v: V, k: K, m: ReadonlyMap<K, V>) => void, thisArg?: unknown) {
      for (const [k, v] of map) cb.call(thisArg, v, k, view);
    },
    get: map.get.bind(map),
    has: map.has.bind(map),
    keys: map.keys.bind(map),
    size: map.size,
    values: map.values.bind(map),
  });
  return view;
}

const transactionOnly =
  /*#__PURE__*/
  new WeakSet<object>();

/** Restricts a plugin command to explicit editor transactions. */
export function txOnly<T extends (...args: never[]) => unknown>(fn: T): T {
  transactionOnly.add(fn);
  return fn;
}
/** Check whether a command requires an explicit transaction via `txOnly`. */
export const isTransactionOnly = (fn: unknown): boolean =>
  isFunction(fn) && transactionOnly.has(fn);
