import { cloneStateValue, createNullProtoRecord, sameValue } from './clone';
import {
  type ProjectedTxWrapper,
  runPluginCorrections,
} from './commit-pipeline';
import {
  attachPluginLifecycleHooks,
  definePlugin as defineLeafPlugin,
  getPluginLineage,
  HANDLE_META,
  isConfiguredPlugin,
  type PluginLifecycleHooks,
  pluginNodeType,
  readHandleMeta,
  unwrapBaseHandle,
} from './define-plugin';
import { editOnly } from './edit-only';
import type { Editor } from './editor-types';
import {
  type CompiledExtensions,
  EMPTY_COMPILED_EXTENSIONS,
  findExtensionCompiler,
  isExtension,
} from './extension-core';
import type { Extension } from './facet';
import type { inputContext } from './input-rules';
import {
  asArr,
  asObject,
  asString,
  failErr,
  failType,
  flattenPlugins,
  getOrInit,
  isFunction,
  isObj,
  isPromiseLike,
  isString,
} from './plugin-utils';
import { createRichKitSession, mergeSiblingHandles } from './plugins-rich';
import {
  type CapabilitySlot,
  type CodecEntry,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  HOOK_PROJECT_READ,
} from './ports';
import { words as wordSet } from './render-values';
import {
  type CompiledSchema,
  compileSchema,
  type NodeSchema,
  type SchemaIdentityConfig,
} from './schema';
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

type ExtraRec = Record<string, unknown>;
type Ctx<T extends object = object> = Readonly<T & ExtraRec>;
type ExtensionFormat = Ctx<{
  decode?: (ctx: any) => unknown;
  encode?: (ctx: any) => unknown;
}>;
type ExtensionFormatMap = Ctx<{
  html?: ExtensionFormat | readonly ExtensionFormat[];
}>;
type DefinePluginFormats = {
  (formats: ExtensionFormatMap): ExtensionFormatMap;
  (target: unknown, formats: ExtensionFormatMap): ExtensionFormatMap;
};
type NodePropsTransformCtx = Ctx<{
  editor: Editor;
  element: any;
  nodeProps: any;
  nodeValue: any;
  path: Path;
  props: any;
}>;
type NodePropsInjectConfig = Ctx<{
  nodeKey?: string;
  query?: (
    ctx: Ctx<{ editor: Editor; element: any; nodeProps: any; path: Path }>
  ) => boolean;
  transformProps?: (ctx: NodePropsTransformCtx) => any;
}>;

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
      const isUpdater = isFunction(keyOrPatch);
      let patch: Partial<TState>;
      if (isUpdater) {
        const draft = cloneStateValue(prev, 'draft');
        patch =
          (keyOrPatch as (d: TState) => Partial<TState> | undefined)(draft) ??
          draft;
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
      const eq = isUpdater ? sameValue : Object.is;
      let dirty = false;
      for (const key in patch) {
        if (
          Object.hasOwn(patch, key) &&
          !(Object.hasOwn(prev, key) && eq(prev[key], patch[key]))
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
    fn: (
      c: PluginExtendCommandCall & {
        readonly next: ((...args: any[]) => any) & {
          readonly after: (...args: any[]) => any;
        };
      }
    ) => any
  ) => any;
  readonly editor: Editor;
  readonly handle?: (cmd: any, fn: (c: PluginExtendCommandCall) => any) => any;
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
type MergePluginCommands<
  TCommands extends PluginCommandMap,
  TUpdate extends Record<string, unknown>,
> = [TCommands[keyof TCommands]] extends [never]
  ? string extends keyof TUpdate
    ? TCommands
    : TUpdate extends PluginCommandMap
      ? TUpdate
      : TCommands
  : TCommands;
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
  TUpdate extends Record<string, unknown> = Record<string, unknown>,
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
  readonly update?: (ctx: Record<string, unknown>) => TUpdate;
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
type PluginCorrectionRule = Ctx<{
  correct?: (ctx: NormalizeEntryCtx & Ctx<{ node: any; path: Path }>) => void;
  event?: string;
}>;
type PluginReadAroundCtx = Ctx<{
  around: (
    read: any,
    fn: (
      c: Ctx<{
        editor: Editor;
        input: any;
        next: (...args: any[]) => any;
        state: any;
      }>
    ) => any
  ) => any;
}>;
type PluginExtendState = Ctx<{
  nodes: any;
  root: (name: string) => any;
  roots: () => ReadonlyArray<Ctx<{ owners: readonly any[]; root: string }>>;
  selection: any;
  transaction: ((fn: (tx: Transaction) => void) => any) & {
    readonly extend: (base: any, fn: (tx: Transaction) => void) => any;
  };
}>;
type PluginExtendCommandCall = Ctx<{
  editor: Editor;
  input: any;
  state: PluginExtendState;
  tx: Transaction;
}>;
type CommitHookCtx = Ctx<{ commit: any; editor: Editor }>;

/** Extension hooks, commands, handlers, and schema contributions returned by plugin extenders. */
export interface PluginExtendResult {
  readonly activate?: (
    ctx: Ctx<{
      acquire: (...args: any[]) => any;
      afterPublish: (fn: (c: CommitHookCtx) => void) => void;
      beforePublish: (
        fn: (c: CommitHookCtx & { readonly tx: any }) => any
      ) => void;
      editor: Editor;
      onCleanup: (fn: () => void) => void;
    }>
  ) => any;
  readonly afterPublish?: (ctx: CommitHookCtx) => void;
  readonly api?: (
    ctx: Ctx<{
      editor: Editor;
      options: any;
      plugin: any;
      state: any;
      store: any;
    }>
  ) => ExtraRec;
  readonly commands?: (
    ctx: Ctx<{
      around: NonNullable<PluginContext<any, any>['around']>;
      editor: Editor;
      handle: NonNullable<PluginContext<any, any>['handle']>;
    }>
  ) => ExtraRec | readonly any[];
  readonly corrections?: readonly PluginCorrectionRule[];
  readonly decorate?:
    | ((...args: any[]) => any)
    | Ctx<{
        observe?: (
          ctx: Ctx<{
            editor: Editor;
            refresh: (opts?: any) => void;
            store: any;
          }>
        ) => any;
        read?: (
          ctx: Ctx<{
            editor: Editor;
            entry: readonly [any, Path];
            node: any;
            path: Path;
            view: any;
          }>
        ) => any;
        static?: boolean;
      }>;
  readonly effectTypes?: readonly any[];
  readonly effects?: (
    ctx: Ctx<{
      afterPublish: (fn: (c: CommitHookCtx) => void) => void;
      editor: Editor;
    }>
  ) => any;
  readonly formats?:
    | ExtensionFormatMap
    | ((ctx: any) => any)
    | Ctx<{
        html?: Ctx<{
          prepareDocument?: (
            ctx: Ctx<{
              document: Ctx<{
                querySelectorAll: <T = import('./editor-types').DOMElementLike>(
                  selector: string
                ) => Iterable<T> & {
                  readonly length: number;
                  readonly [index: number]: T;
                };
              }>;
              editor?: Editor;
            }>
          ) => any;
        }>;
      }>;
  readonly inject?: Ctx<{
    nodeProps?: ((ctx: NodePropsTransformCtx) => any) | NodePropsInjectConfig;
  }>;
  readonly invariants?: readonly PluginCorrectionRule[];
  readonly normalize?:
    | ((ctx: NormalizeEntryCtx) => void)
    | ReadonlyArray<
        Ctx<{ correct?: (ctx: NormalizeEntryCtx) => void; event?: string }>
      >;
  readonly on?: Ctx<{
    commit?: (
      ctx: Ctx<{ commit: import('./types').Commit; editor: Editor }>
    ) => void;
  }>;
  readonly read?: (
    ctx: Ctx<{ document: any; editor: Editor; state: any }>
  ) => ExtraRec;
  readonly readMiddleware?: (ctx: PluginReadAroundCtx) => readonly any[];
  readonly reads?: (ctx: PluginReadAroundCtx) => ExtraRec | readonly any[];
  readonly render?: ExtraRec;
  readonly rules?: ExtraRec | readonly any[];
  readonly schema?: ((ctx: any) => any) | ExtraRec;
  readonly shortcuts?: ExtraRec;
  readonly slots?: Ctx<{
    afterEditable?: (
      slotProps: Ctx<{ editableRef: any; editor?: Editor }>
    ) => any;
    wrapNodeChildren?: (
      ctx: Ctx<{ editor: Editor; element: any; path: Path }>
    ) => ((props: Ctx<{ children: any }>) => any) | undefined;
  }>;
  readonly update?: (
    ctx: Ctx<{ editor: Editor; tx: Transaction; view: any }>
  ) => ExtraRec;
  readonly viewState?: (() => any) | ExtraRec;
  readonly [key: string]: unknown;
}

/** Standard override fields supported by every plugin's `configure` call. */
export interface PluginConfigureExtras {
  readonly component?: any;
  readonly decorate?: any;
  readonly editOnly?: boolean | Readonly<ExtraRec>;
  readonly enabled?: boolean;
  readonly initialState?: ExtraRec;
  readonly inject?: Ctx<{ nodeProps?: NodePropsInjectConfig }>;
  readonly inputRules?: readonly any[];
  readonly nodeProps?: any;
  readonly override?: Readonly<Record<string, Readonly<ExtraRec>>>;
  readonly placeholder?:
    | string
    | ((
        ctx: Ctx<{ editor: Editor; node: any; path: Path; type: string }>
      ) => any);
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

const pluginHandleOf = (p: AnyPlugin): AnyPluginHandle =>
  isConfiguredPlugin(p) ? p.handle : (p as AnyPluginHandle);
const pluginKeyOf = (p: AnyPlugin): string => pluginHandleOf(p).key;

const splitWords = (s: string) => s.split(' ');
const VALID_PLUGIN_SPEC_KEYS =
  /*#__PURE__*/
  wordSet(
    'surfaces contributions corrections dataTransferFormats dependencies inputRules invariants dom inject node slots api read stateFields update initialState initialViewState viewState __nodeType projectTransaction activate afterPublish capabilities commands component conflicts decorate editOnly effectTypes effects formats key nodeProps normalize on options override placeholder readMiddleware reads render renderStatic rules schema shortcuts targetPlugins'
  );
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
  splitWords('Mod Meta Ctrl Alt Shift');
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

function forEachShortcutEntry(
  shortcuts: unknown,
  pluginKey: string,
  strict: boolean,
  onEntry: (
    rawKey: string,
    binding: Record<string, unknown> | null,
    isFnBinding: boolean
  ) => void
) {
  if (shortcuts === undefined) return;
  if (!isPlainObject(shortcuts)) {
    if (strict) failType(`Plugin "${pluginKey}" shortcuts must be an object`);
    return;
  }
  for (const [rawKey, raw] of Object.entries(shortcuts)) {
    if (raw === undefined) continue;
    if (raw === null) {
      onEntry(rawKey, null, false);
      continue;
    }
    const isFnBinding = isFunction(raw);
    const binding = isFnBinding ? { handler: raw } : raw;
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
    onEntry(rawKey, binding, isFnBinding);
  }
}

function visitShortcuts(
  shortcuts: unknown,
  pluginKey: string,
  visit?: (key: string, binding: Record<string, unknown>, combo: string) => void
) {
  const seen = visit ? null : new Set<string>();
  forEachShortcutEntry(shortcuts, pluginKey, !visit, (rawKey, binding) => {
    if (!binding || binding.keys === null) return;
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
  });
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
    forEachShortcutEntry(src, pluginKey, false, (rawKey, binding, isFn) => {
      if (binding === null) {
        try {
          const combo = normalizeShortcutCombo(rawKey);
          if (combo !== rawKey) delete merged[combo];
        } catch {
          // non-combo named key removal
        }
        merged[rawKey] = null;
        return;
      }
      const prev = Object.hasOwn(merged, rawKey) ? merged[rawKey] : undefined;
      const named =
        !isFn && isPlainObject(prev) && 'keys' in prev ? prev : undefined;
      if (!isFn && ('keys' in binding || named)) {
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
    });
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

interface DualPluginBundle {
  readonly map: Record<string, unknown>;
  readonly middlewares: readonly unknown[];
}

/** Extracts a plugin's keyed map and middleware list from a dual bundle value. */
export function extractDualBundle(raw: unknown): DualPluginBundle {
  if (!isObj(raw)) return { map: {}, middlewares: [] };
  if (!Array.isArray(raw)) return { map: { ...raw }, middlewares: [] };
  const map: Record<string, unknown> = {};
  for (const k of Object.keys(raw)) {
    if (!/^\d+$/.test(k)) {
      map[k] = (raw as unknown as Record<string, unknown>)[k];
    }
  }
  return { map, middlewares: [...raw] };
}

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
  const merged: Record<string, unknown> = { ...baseSpec };
  for (const [k, v] of Object.entries(extSpec)) {
    if (v !== undefined) merged[k] = v;
  }
  merged.key = baseSpec.key;
  merged.options = {
    ...(defaultOptions as Record<string, unknown>),
    ...asObject(extSpec.options),
  };
  const mergeKey = (k: string, combine: (a: any, b: any) => unknown) => {
    const a = baseSpec[k];
    const b = extSpec[k];
    if (a !== undefined && b !== undefined) merged[k] = combine(a, b);
    else if (a !== undefined || b !== undefined) merged[k] = b ?? a;
  };
  for (const k of splitWords(
    'surfaces contributions corrections dataTransferFormats dependencies inputRules invariants'
  )) {
    mergeKey(k, (a: readonly unknown[], b: readonly unknown[]) =>
      k === 'dependencies'
        ? [
            ...new Map(
              [...a, ...b].map((item: any) => [
                getPluginLineage(pluginHandleOf(item)),
                item,
              ])
            ).values(),
          ]
        : [...a, ...b]
    );
  }
  for (const k of splitWords('dom inject node slots')) {
    mergeKey(k, (a, b) => ({ ...a, ...b }));
  }
  for (const k of splitWords('api read stateFields update')) {
    mergeKey(k, (a, b) => (...args: unknown[]) => {
      const first = asObject(a(...args));
      if (first && (k === 'api' || k === 'update') && isObj(args[0])) {
        args[0] = { ...args[0], [k]: { ...asObject(args[0][k]), ...first } };
      }
      const second = asObject(b(...args));
      if (k === 'api' && [first, second].some(isPromiseLike)) {
        failType('Plugin API factories must be synchronous.');
      }
      return { ...first, ...second };
    });
  }
  for (const k of splitWords('initialState initialViewState viewState')) {
    mergeKey(k, (a, b) => () => ({
      ...(isFunction(a) ? a() : a),
      ...(isFunction(b) ? b() : b),
    }));
  }
  for (const k of ['commands', 'reads'] as const) {
    mergeKey(k, (a, b) =>
      isFunction(a) || isFunction(b)
        ? (ctx: unknown) => {
            const ba = extractDualBundle(
              isFunction(a) ? (a as (c: unknown) => unknown)(ctx) : undefined
            );
            const bb = extractDualBundle(
              isFunction(b) ? (b as (c: unknown) => unknown)(ctx) : undefined
            );
            const map = { ...ba.map, ...bb.map };
            const middlewares = [...ba.middlewares, ...bb.middlewares];
            return middlewares.length ? Object.assign(middlewares, map) : map;
          }
        : b
    );
  }
  for (const k of ['afterPublish', 'effects', 'normalize'] as const) {
    mergeKey(k, (a, b) =>
      k === 'normalize' && !(isFunction(a) && isFunction(b))
        ? b
        : composeOptionalFns(a, b)
    );
  }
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
  mergeKey('capabilities', (a, b) => (opts: unknown) => [
    ...resolveCapabilities(a, opts),
    ...resolveCapabilities(b, opts),
  ]);
  mergeKey('on', (a: Record<string, unknown>, b: Record<string, unknown>) => {
    const out = { ...a };
    for (const [ek, v] of Object.entries(b)) {
      out[ek] =
        isFunction(out[ek]) && isFunction(v)
          ? composeOptionalFns(out[ek] as any, v as any)
          : v;
    }
    return out;
  });
  mergeKey('formats', (a, b) =>
    isFunction(b) ? b : { ...asObject(a), ...asObject(b) }
  );
  mergeKey('readMiddleware', (a, b) =>
    isFunction(a) && isFunction(b)
      ? (ctx: unknown) => [
          ...asArr((a as (c: unknown) => unknown)(ctx)),
          ...asArr((b as (c: unknown) => unknown)(ctx)),
        ]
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

/** Attaches full lifecycle merge hooks to a leaf plugin handle before calling `.extend()`. */
export function withFullPluginHooks<THandle extends AnyPluginHandle>(
  handle: THandle
): THandle {
  return attachPluginLifecycleHooks(handle, getFullPluginHooks(false));
}

/** Defines a nominal PluginHandle with typed options, commands, API, and state. */
export function definePlugin<
  const TKey extends string,
  TOptions = EmptyRecord,
  TNode extends ElementNode | TextNode = ElementNode | TextNode,
  TCommands extends PluginCommandMap = EmptyRecord,
  TApi extends object = EmptyRecord,
  TState extends object = EmptyRecord,
  TUpdate extends Record<string, unknown> = Record<string, unknown>,
>(
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState, TUpdate>,
  named = false
): PluginHandle<
  TKey,
  TOptions,
  TNode,
  MergePluginCommands<TCommands, TUpdate>,
  TApi,
  TState
> {
  return defineLeafPlugin(
    spec as PluginSpec<
      TKey,
      TOptions,
      TNode,
      MergePluginCommands<TCommands, TUpdate>,
      TApi,
      TState
    >,
    named,
    getFullPluginHooks(named)
  );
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
  readonly extensions: CompiledExtensions;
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
        const owned = new Set(inner.map(pluginKeyOf));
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
  readonly extensions?: readonly Extension[];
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

/** Compiles a plugin list (and/or AX `Extension` values) into a flat, reusable CompiledKit. */
export function createKit(
  plugins: ReadonlyArray<AnyPlugin | Extension>,
  options?: CreateKitOptions
): CompiledKit {
  const legacyInputs: AnyPlugin[] = [];
  const extensionInputs: Extension[] = [];
  for (const item of plugins) {
    if (isExtension(item)) extensionInputs.push(item);
    else if (item) legacyInputs.push(item as AnyPlugin);
  }
  if (options?.extensions?.length) {
    extensionInputs.push(...options.extensions);
  }
  const compile = extensionInputs.length
    ? findExtensionCompiler(extensionInputs)
    : undefined;
  const compiledExtensions = compile
    ? compile(extensionInputs)
    : EMPTY_COMPILED_EXTENSIONS;
  const { compartmentPlugins, seen } = collectPlugins(legacyInputs);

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
      const depKey = pluginKeyOf(dep);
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
  const [processRichEntry, processRichFormats, finalizeRich] =
    createRichKitSession(
      seen,
      mergedSchemaDraft,
      schemaDefs,
      nodeTypeOwners,
      codecs,
      () => {
        hasMergedSchemaConfig = true;
      }
    );
  const aliases = new Map<string, string>();

  for (const entry of pluginsOrdered) {
    const { spec } = entry.handle;
    const { key: pluginKey, options: opts } = entry;
    const [rawDocSchema, schemaNode] = processRichEntry(entry);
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
    const resolvedComp =
      opts.component ??
      asObject(opts.render)?.node ??
      spec.component ??
      spec.render?.node;
    let skipBaseDomLeaf = false;
    if (resolvedComp !== undefined) {
      components.set(nodeType, resolvedComp);
      if (pluginKey !== nodeType) components.set(pluginKey, resolvedComp);
      const tag = asString(resolvedComp);
      const compDom = (
        resolvedComp as { readonly domSpec?: (c: any) => unknown }
      ).domSpec;
      const hasDom = isFunction(compDom);
      if (isLeafPlugin ? !configuredDom?.leaf : !configuredDom?.element) {
        if (isLeafPlugin) {
          if (tag) {
            domLeafSpecs.push((m) => (m[pluginKey] ? { tags: [tag] } : {}));
          }
          if (hasDom) {
            domLeafSpecs.push((marks, leaf, path) =>
              marks[pluginKey]
                ? (asObject(compDom({ leaf, marks, path, text: leaf })) ?? {})
                : {}
            );
          }
          skipBaseDomLeaf = Boolean(tag || hasDom);
        } else {
          if (tag) domElementSpecs.set(nodeType, () => ({ tag }));
          if (hasDom) {
            const fb = domElementSpecs.get(nodeType);
            domElementSpecs.set(nodeType, (el, path) => {
              const r = compDom({ element: el, path });
              return isObj(r) && isString(r.tag)
                ? (r as unknown as DOMElementSpecHint)
                : (fb?.(el, path) ?? { tag: 'div' });
            });
          }
        }
      }
    }

    processRichFormats(entry, schemaNode, rawDocSchema, nodeType, isLeafPlugin);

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
    const addInject = (
      inject: Record<string, unknown>,
      targetPlugins = pluginTargetPlugins
    ) =>
      injects.push({
        inject,
        options: opts,
        pluginKey,
        ...(targetPlugins && { targetPlugins }),
      });
    for (const [idx, src] of [
      [0, spec as unknown as Record<string, unknown>],
      [1, opts],
    ] as const) {
      const domLeaf = (src.dom as PluginDOMConfig | undefined)?.leaf;
      if (domLeaf && !(idx === 0 && skipBaseDomLeaf)) {
        domLeafSpecs.push((marks, text, path, readOnly?: boolean) => {
          if (readOnly && editOnly(entry, 'render')) return {};
          const r = domLeaf(marks, text, path);
          return r.tags?.length === 0 && marks[pluginKey]
            ? {
                ...r,
                className: `editor-${pluginKey} ${r.className ?? ''}`.trim(),
              }
            : r;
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
        addInject({ nodeProps: src.nodeProps }, pluginTargetPlugins);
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

  finalizeRich();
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
    extensions: compiledExtensions,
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

/** Registers format codecs declared on a plugin into the compiled codec table. */
export function registerFormatCodecs(
  codecs: Map<string, Map<string, CodecEntry>>,
  formats: Record<string, unknown>,
  ck: string,
  isLeafPlugin: boolean
) {
  for (const [f, codec] of Object.entries(formats)) {
    if (isObj(codec)) {
      getOrInit(codecs, f, () => new Map()).set(ck, {
        ...codec,
        __isMark: isLeafPlugin,
        __key: ck,
      });
    }
  }
}

function readonlyMap<K, V>(map: Map<K, V>): ReadonlyMap<K, V> {
  const view: Record<PropertyKey, unknown> = {
    [Symbol.iterator]: () => map.entries(),
    forEach: (cb: (v: V, k: K, m: ReadonlyMap<K, V>) => void, t?: unknown) => {
      for (const [k, v] of map) {
        cb.call(t, v, k, view as unknown as ReadonlyMap<K, V>);
      }
    },
    size: map.size,
  };
  for (const k of ['entries', 'get', 'has', 'keys', 'values'] as const) {
    view[k] = map[k].bind(map);
  }
  return Object.freeze(view) as unknown as ReadonlyMap<K, V>;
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
