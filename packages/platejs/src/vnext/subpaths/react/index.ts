import React, {
  type ComponentType,
  type CSSProperties,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  createEditor as createCoreEditor,
  createKit,
  definePlugin as defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type Editor as CoreEditor,
  type ElementNode,
  HistoryReplayPort,
  isElementNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  sameValue,
  type TextNode,
} from '../../core';
import {
  ariaKeyShortcuts,
  isComposingKeyEvent,
  isHotkey,
  type MountedEditorHandle,
  usesAppleDOMHotkeys,
} from '../../dom';
import {
  bindWidget,
  type BoundWidgetConfig,
  Plate,
  type PlateProps,
  PlateView,
  type PlateViewProps,
  useEditor as useCoreEditor,
  useEditorValue,
  useOptionalEditor as useCoreOptionalEditor,
  usePlugin,
  usePluginState,
  useRootEditor,
  useSelection,
  type WidgetComponentProps,
} from '../../react';
import { serializeToHtml } from '../../static';
import {
  BaseBlockquotePlugin,
  BaseBoldPlugin,
  BaseBookmarkPlugin,
  BaseCodeBlockPlugin,
  BaseCodeHighlightPlugin,
  BaseCodePlugin,
  BaseFontBackgroundColorPlugin,
  BaseFontColorPlugin,
  BaseFontFamilyPlugin,
  BaseFontSizePlugin,
  BaseFormattingPlugin,
  BaseHeadingPlugin,
  BaseHighlightPlugin,
  BaseHorizontalRulePlugin,
  BaseIndentPlugin,
  BaseItalicPlugin,
  BaseKbdPlugin,
  BaseLineHeightPlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BasePageFlowPlugin,
  BaseParagraphBorderPlugin,
  BaseParagraphPlugin,
  BaseParagraphShadingPlugin,
  BaseScriptPlugin,
  BaseStrikethroughPlugin,
  BaseTextAlignPlugin,
  BaseUnderlinePlugin,
  type BasePluginInput,
  type Decoration,
  type DecorationSource,
  type EditorApplicationSchema,
  type EditorStateField,
  getEditorReadOnlyState,
  getEditorRuntimeOwner,
  getEditorViewingState,
  HistoryPlugin,
  setEditorReadOnly,
  type SpeculativeLaneSnapshot,
  subscribeEditorViewState,
  type Value,
} from '../root';

export {
  bindWidget,
  type BoundWidgetConfig,
  type BasePluginInput,
  type Decoration,
  type DecorationSource,
  type EditorApplicationSchema,
  getEditorRuntimeOwner,
  HistoryPlugin,
  isComposingKeyEvent,
  Plate,
  type PlateProps,
  PlateView,
  type PlateViewProps,
  type SpeculativeLaneSnapshot,
  useEditorValue,
  usePlugin,
  usePluginState,
  useRootEditor,
  useSelection,
  type Value,
  type WidgetComponentProps,
};

declare module '../../core/editor' {
  interface EditorDomTypeRegistry {
    element: HTMLElement;
    range: globalThis.Range;
  }
}

export type Editor<_T = any, _U = any> = CoreEditor<_T, _U>;
export {
  type AnyPlugin as PluginInput,
  type Editor as EditorController,
} from '../../core';
export type EditorRootAreas<T = any> = {
  readonly nestedView: (root: string) => Editor | null;
  readonly standaloneRoots: readonly string[];
  readonly [key: string]: T | ((...args: any[]) => any) | readonly string[];
};

export interface CreateEditorOptions {
  readonly id?: string;
  readonly initialSelection?: import('../../core').Selection | null;
  readonly initialValue?:
    | DocumentValue
    | readonly Descendant[]
    | { readonly document: DocumentValue; readonly [key: string]: unknown }
    | ((ctx: {
        readonly editor: Editor;
        readonly [key: string]: unknown;
      }) => any);
  readonly plugins?: readonly any[];
  readonly readOnly?: boolean;
  readonly selection?: import('../../core').Selection | null;
  readonly userId?: string;
  readonly value?: DocumentValue | readonly Descendant[];
  readonly [key: string]: unknown;
}

interface EditorDomRuntimeState {
  readonly anchors: Map<string, HTMLElement>;
  authored: EditorRootProps['authored'];
  composing: boolean;
  dropIndicator: { readonly active: boolean; readonly edge: string | null };
  editableElement: HTMLElement | null;
  focused: boolean;
  readonly listeners: Set<() => void>;
  rootElement: HTMLElement | null;
  scrollElement: HTMLElement | null;
}

const DEFAULT_DROP_INDICATOR = Object.freeze({
  active: false,
  edge: null as string | null,
});

const EDITOR_DOM_RUNTIME = new WeakMap<CoreEditor, EditorDomRuntimeState>();
let lastFocusedEditorRef: CoreEditor | null = null;
const LAST_FOCUSED_LISTENERS = new Set<() => void>();
let browserHandleInstalled = false;

function getOrCreateDomRuntime(editor: CoreEditor): EditorDomRuntimeState {
  let state = EDITOR_DOM_RUNTIME.get(editor);
  if (!state) {
    state = {
      anchors: new Map(),
      authored: undefined,
      composing: false,
      dropIndicator: DEFAULT_DROP_INDICATOR,
      editableElement: null,
      focused: false,
      listeners: new Set(),
      rootElement: null,
      scrollElement: null,
    };
    EDITOR_DOM_RUNTIME.set(editor, state);
  }
  return state;
}

function notifyDomRuntime(editor: CoreEditor): void {
  const state = EDITOR_DOM_RUNTIME.get(editor);
  if (!state) return;
  for (const listener of state.listeners) listener();
}

function subscribeDomRuntime(
  editor: CoreEditor | null,
  listener: () => void
): () => void {
  if (!editor) return () => {};
  const state = getOrCreateDomRuntime(editor);
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

function setLastFocusedEditor(editor: CoreEditor): void {
  if (lastFocusedEditorRef === editor) return;
  lastFocusedEditorRef = editor;
  for (const listener of LAST_FOCUSED_LISTENERS) listener();
}

function subscribeLastFocused(listener: () => void): () => void {
  LAST_FOCUSED_LISTENERS.add(listener);
  return () => {
    LAST_FOCUSED_LISTENERS.delete(listener);
  };
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  if (!el || typeof getComputedStyle !== 'function') return el;
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const style = getComputedStyle(cur);
    if (
      style.overflowY === 'auto' ||
      style.overflowY === 'scroll' ||
      style.overflow === 'auto' ||
      style.overflow === 'scroll'
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return el;
}

export function installBrowserHandle(): void {
  browserHandleInstalled = true;
  if (typeof globalThis !== 'undefined') {
    (globalThis as Record<string, unknown>).__plateBrowserHandleInstalled =
      true;
  }
}

export const ReactUpdatePolicy = Object.freeze({
  preserveSelection: Object.freeze({
    tags: Object.freeze(['react:preserve-selection'] as const),
  }),
});

export interface ElementContextValue {
  readonly element: ElementNode;
  readonly nodeKey?: NodeKey | null;
  readonly path: Path;
}

export const ElementContext = React.createContext<ElementContextValue | null>(
  null
);

const EditorReadOnlyContext = React.createContext<boolean | undefined>(
  undefined
);

const EditorAuthoredContext = React.createContext<
  EditorRootProps['authored'] | undefined
>(undefined);

function normalizeInitialDocValue(
  raw: unknown
): DocumentValue | readonly Descendant[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    'document' in raw &&
    (raw as { document?: unknown }).document
  ) {
    return (raw as { document: DocumentValue }).document;
  }
  return raw as DocumentValue | readonly Descendant[];
}

export function createEditor(
  kitOrOptions: CompiledKit | CreateEditorOptions = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly readOnly?: boolean;
    readonly userId?: string;
  }
): Editor {
  if (
    typeof kitOrOptions === 'object' &&
    kitOrOptions !== null &&
    'pluginsOrdered' in kitOrOptions
  ) {
    const coreOpts =
      opts?.id || opts?.userId
        ? {
            ...(opts.id ? { id: opts.id } : {}),
            ...(opts.userId ? { userId: opts.userId } : {}),
          }
        : undefined;
    const editor = createCoreEditor(
      kitOrOptions as CompiledKit,
      initialValue ?? [{ children: [{ text: '' }], type: 'paragraph' }],
      coreOpts
    );
    if (opts?.readOnly !== undefined) {
      setEditorReadOnly(editor, opts.readOnly);
    }
    return editor as Editor;
  }
  const options = kitOrOptions;
  const kit = createKit((options.plugins ?? []) as readonly AnyPlugin[]);
  const coreOpts =
    options.id || options.userId
      ? {
          ...(options.id ? { id: options.id } : {}),
          ...(options.userId ? { userId: options.userId } : {}),
        }
      : undefined;
  const hasFnInitial =
    options.value === undefined && typeof options.initialValue === 'function';
  const rawInitial = options.value ??
    (hasFnInitial ? undefined : options.initialValue) ?? [
      { children: [{ text: '' }], type: 'paragraph' },
    ];
  const normalizedInitial = normalizeInitialDocValue(rawInitial) ?? [
    { children: [{ text: '' }], type: 'paragraph' },
  ];
  const editor = createCoreEditor(kit, normalizedInitial, coreOpts) as Editor;
  if (hasFnInitial && typeof options.initialValue === 'function') {
    const evaluated = options.initialValue({
      editor,
      schema: editor.kit.schema,
    });
    const nextDoc = normalizeInitialDocValue(evaluated);
    if (nextDoc !== undefined) {
      editor.tx(
        (t) => {
          t.value.replace(nextDoc);
        },
        { origin: 'editor:init', save: false }
      );
    }
  }
  const initSel = options.initialSelection ?? options.selection;
  if (initSel !== undefined) {
    editor.tx(
      (t) => {
        t.setSelection(initSel);
      },
      { origin: 'editor:init', save: false }
    );
  }
  if (options.readOnly !== undefined) {
    setEditorReadOnly(editor, options.readOnly);
  }
  return editor;
}

export interface PluginCodecSpec {
  readonly decode?: (ctx: any) => any;
  readonly encode?: (ctx: any) => any;
  readonly match?: (node: any, ctx?: any) => boolean;
  readonly [key: string]: unknown;
}

export interface ReactPluginRuleEntry {
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../../core').Transaction;
  }) => void;
  readonly event?: string;
  readonly [key: string]: unknown;
}

export interface ReactPluginConfigOptions<
  TState extends object = Record<string, unknown>,
> {
  readonly aboveNodes?: (ctx: Record<string, unknown>) => any;
  readonly afterPublish?: (ctx: {
    readonly commit: import('../../core').Commit;
    readonly editor: Editor;
    readonly [key: string]: unknown;
  }) => void;
  readonly api?: (ctx: {
    readonly api: any;
    readonly editor: Editor;
    readonly options: any;
    readonly plugin: any;
    readonly slots: any;
    readonly state: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly update: any;
    readonly viewStore: any;
  }) => Record<string, unknown>;
  readonly belowNodes?: (ctx: Record<string, unknown>) => any;
  readonly commands?: (ctx: {
    readonly api: any;
    readonly around: (
      cmd: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly next: ((...args: any[]) => any) & {
          readonly after: (...args: any[]) => any;
          readonly [key: string]: unknown;
        };
        readonly state: {
          readonly marks: () => Readonly<Record<string, unknown>> | null;
          readonly nodes: import('../../core').ReadNodesHelper & {
            readonly block: (
              opts?: any
            ) => readonly [ElementNode, Path] | undefined;
          };
          readonly selection: any;
          readonly text: {
            readonly string: (at?: any, root?: string) => string;
            readonly [key: string]: unknown;
          };
          readonly transaction: ((
            fn: (tx: import('../../core').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('../../core').Transaction) => void
            ) => any;
            readonly [key: string]: unknown;
          };
        };
        readonly tx: import('../../core').Transaction;
      }) => any
    ) => any;
    readonly editor: Editor;
    readonly options: any;
    readonly plugin: any;
    readonly slots: any;
    readonly state: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly update: any;
    readonly viewStore: any;
  }) => Record<string, unknown> | readonly any[];
  readonly component?: ComponentType<any> | string;
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../../core').Transaction;
  }) => void;
  readonly corrections?: readonly ReactPluginRuleEntry[];
  readonly decode?: (ctx: any) => any;
  readonly decorate?:
    | ((ctx: any) => any)
    | {
        readonly observe?: (ctx: {
          readonly editor: Editor;
          readonly refresh: (opts?: any) => void;
          readonly store: import('../../core').StateStore<TState>;
          readonly viewStore: any;
        }) => any;
        readonly read?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly node: any;
          readonly path: Path;
          readonly store: import('../../core').StateStore<TState>;
          readonly viewStore: any;
        }) => any;
        readonly static?: boolean;
        readonly [key: string]: unknown;
      };
  readonly decorations?: (ctx: {
    readonly editor: Editor;
    readonly refresh: () => void;
    readonly store: any;
    readonly view: any;
  }) => any;
  readonly docx?: PluginCodecSpec;
  readonly effects?: (ctx: {
    readonly afterPublish: (
      fn: (c: {
        readonly commit: import('../../core').Commit;
        readonly editor: Editor;
      }) => void
    ) => void;
    readonly editor: Editor;
    readonly plugin: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly viewStore: any;
  }) => any;
  readonly encode?: (ctx: any) => any;
  readonly formats?: (ctx: {
    readonly defineFormats: (
      spec: import('../root').RootPluginFormatMap
    ) => any;
    readonly plugins: any;
    readonly schema: any;
  }) => any;
  readonly handler?: (ctx: {
    readonly editor: Editor;
    readonly event?: any;
    readonly [key: string]: unknown;
  }) => any;
  readonly html?: PluginCodecSpec;
  readonly initialState?: Partial<TState> | (() => TState);
  readonly initialViewState?: (() => any) | Record<string, unknown>;
  readonly inject?: {
    readonly nodeProps?: {
      readonly nodeKey?: string;
      readonly query?: (ctx: {
        readonly editor: Editor;
        readonly element: any;
        readonly nodeProps: any;
        readonly path: Path;
      }) => boolean;
      readonly transformProps?: (ctx: {
        readonly editor: Editor;
        readonly element: any;
        readonly nodeValue: any;
        readonly path: Path;
        readonly props: any;
      }) => any;
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly inputRules?: readonly any[];
  readonly intercept?: (
    ctx: Record<string, unknown>,
    hooks: {
      readonly around: (
        cmd: any,
        fn: (c: {
          readonly editor: Editor;
          readonly next: (...args: any[]) => any;
          readonly state: any;
          readonly tx: import('../../core').Transaction;
          readonly [key: string]: unknown;
        }) => any
      ) => void;
      readonly [key: string]: unknown;
    }
  ) => any;
  readonly invariants?: readonly ReactPluginRuleEntry[];
  readonly markdown?: PluginCodecSpec;
  readonly match?: (node: any, ctx?: any) => boolean;
  readonly middleware?: (
    ctx: Record<string, unknown>,
    hooks: {
      readonly around: (
        cmd: any,
        fn: (c: {
          readonly editor: Editor;
          readonly next: (...args: any[]) => any;
          readonly state: any;
          readonly tx: import('../../core').Transaction;
          readonly [key: string]: unknown;
        }) => any
      ) => void;
      readonly [key: string]: unknown;
    }
  ) => any;
  readonly node?: Record<string, unknown>;
  readonly nodeProps?: {
    readonly nodeKey?: string;
    readonly transformProps?: (ctx: {
      readonly editor: Editor;
      readonly element: any;
      readonly nodeValue: any;
      readonly path: Path;
      readonly props: any;
    }) => any;
    readonly [key: string]: unknown;
  };
  readonly normalize?:
    | ((ctx: {
        readonly editor: Editor;
        readonly entry: readonly [any, Path];
        readonly node: any;
        readonly path: Path;
        readonly tx: import('../../core').Transaction;
      }) => void)
    | readonly ReactPluginRuleEntry[];
  readonly options?: Record<string, unknown>;
  readonly parsers?: Record<string, PluginCodecSpec>;
  readonly placeholder?:
    | string
    | ((ctx: {
        readonly editor: Editor;
        readonly node: any;
        readonly path: Path;
        readonly type: string;
        readonly [key: string]: unknown;
      }) => any);
  readonly render?: Record<string, unknown>;
  readonly renderAboveEditable?: ComponentType<any>;
  readonly renderBelowEditable?: ComponentType<any>;
  readonly rules?: Record<string, unknown> | readonly ReactPluginRuleEntry[];
  readonly schema?:
    | ((ctx: Record<string, unknown>) => any)
    | Record<string, unknown>;
  readonly on?: {
    readonly commit?: (ctx: {
      readonly commit: import('../../core').Commit;
      readonly editor: Editor;
      readonly [key: string]: unknown;
    }) => void;
    readonly [key: string]: unknown;
  };
  readonly read?: (ctx: {
    readonly document: any;
    readonly editor: Editor;
    readonly state: {
      readonly nodes: import('../../core').ReadNodesHelper;
      readonly selection: any;
    };
    readonly store: import('../../core').StateStore<TState>;
    readonly viewStore: any;
  }) => Record<string, unknown>;
  readonly serializers?: Record<string, PluginCodecSpec>;
  readonly shortcuts?: Record<
    string,
    | ((ctx: {
        readonly api: any;
        readonly editor: Editor;
        readonly slots: any;
        readonly store: any;
        readonly update: any;
        readonly viewStore: any;
      }) => any)
    | {
        readonly handler?: (ctx: {
          readonly api: any;
          readonly editor: Editor;
          readonly slots: any;
          readonly store: any;
          readonly update: any;
          readonly viewStore: any;
        }) => any;
        readonly [key: string]: unknown;
      }
  >;
  readonly slots?: {
    readonly afterEditable?: (slotProps: EditableSiblingProps) => any;
    readonly contentBoundary?: any;
    readonly wrapNodeChildren?: RenderNodeWrapper;
    readonly [key: string]: unknown;
  };
  readonly state?: Record<string, unknown>;
  readonly transformProps?: (ctx: {
    readonly editor: Editor;
    readonly element: any;
    readonly nodeValue?: any;
    readonly path: Path;
    readonly props: Record<string, unknown>;
    readonly [key: string]: unknown;
  }) => Record<string, unknown>;
  readonly update?: (ctx: {
    readonly editor: Editor;
    readonly schema: { readonly type: string };
    readonly tx: import('../../core').Transaction;
  }) => Record<string, unknown>;
  readonly validate?: (value: any) => boolean;
  readonly [key: string]: unknown;
}

type InferReactPropVal<P> = P extends { readonly __valueType?: infer V }
  ? V
  : any;

type InferReactSchemaNode<TSpec> = TSpec extends {
  readonly schema?: {
    readonly element?: {
      readonly properties?: infer P extends object;
    };
  };
}
  ? ElementNode & { readonly [K in keyof P]: InferReactPropVal<P[K]> }
  : ElementNode;

type InferReactInitialState<TSpec> = TSpec extends {
  readonly initialState: () => infer S extends object;
}
  ? S
  : TSpec extends {
        readonly initialState: infer S extends object;
      }
    ? S
    : Record<never, never>;

type InferReactViewState<TSpec> = TSpec extends {
  readonly initialViewState: () => infer VS extends object;
}
  ? VS
  : TSpec extends {
        readonly initialViewState: infer VS extends object;
      }
    ? VS
    : Record<never, never>;

type InferReactSpecState<TSpec> = [
  keyof (InferReactInitialState<TSpec> & InferReactViewState<TSpec>),
] extends [never]
  ? Record<string, unknown>
  : InferReactInitialState<TSpec> & InferReactViewState<TSpec>;

type InferReactSpecApi<TSpec> = TSpec extends {
  readonly api: (...args: any[]) => infer A extends object;
}
  ? A
  : Record<string, unknown>;

type ExtractHandleState<THandle> = 0 extends 1 & THandle
  ? any
  : THandle extends {
        readonly of: (
          editor: any
        ) => import('../../core').PluginHandleAccess<
          any,
          any,
          any,
          infer S extends object
        >;
      }
    ? [S[keyof S]] extends [never]
      ? Record<string, unknown>
      : S
    : Record<string, unknown>;

export function definePlugin<
  TState extends object = Record<string, unknown>,
  TSpec extends ReactPluginConfigOptions<TState> =
    ReactPluginConfigOptions<TState>,
>(
  spec: TSpec & { readonly initialState?: TState | (() => TState) }
): ReactPluginHandle<
  import('../../core').PluginHandle<
    string,
    Record<string, unknown>,
    InferReactSchemaNode<TSpec>,
    Record<string, (...args: any[]) => any>,
    InferReactSpecApi<TSpec>,
    InferReactSpecState<TSpec>
  >
>;
export function definePlugin<
  TState extends object = Record<string, unknown>,
  TSpec extends ReactPluginConfigOptions<TState> =
    ReactPluginConfigOptions<TState>,
>(
  key: string,
  spec?: TSpec & { readonly initialState?: TState | (() => TState) }
): ReactPluginHandle<
  import('../../core').PluginHandle<
    string,
    Record<string, unknown>,
    InferReactSchemaNode<TSpec>,
    Record<string, (...args: any[]) => any>,
    InferReactSpecApi<TSpec>,
    InferReactSpecState<TSpec>
  >
>;
export function definePlugin(specOrKey: any, maybeSpec?: any): any {
  const normalized =
    typeof specOrKey === 'string'
      ? { ...maybeSpec, key: specOrKey }
      : specOrKey &&
          typeof specOrKey === 'object' &&
          !('key' in specOrKey) &&
          typeof specOrKey.name === 'string'
        ? (() => {
            const { name, ...rest } = specOrKey as Record<string, unknown>;
            return { ...rest, key: name };
          })()
        : specOrKey;
  const base = defineCorePlugin(normalized);
  return toReactPlugin(base);
}

export type ReactPluginExtendInput<THandle extends AnyPluginHandle> =
  | ReactPluginConfigOptions<ExtractHandleState<THandle>>
  | ((ctx: {
      readonly editor: Editor;
      readonly plugin: THandle;
      readonly schema: Record<string, unknown>;
      readonly [key: string]: unknown;
    }) => ReactPluginConfigOptions<ExtractHandleState<THandle>>);

type MergeReactExtendHandle<
  THandle extends AnyPluginHandle,
  TExt,
> = THandle extends import('../../core').PluginHandle<
  infer TKey extends string,
  infer TOpts,
  infer TNode extends ElementNode | TextNode,
  infer TCmds extends Record<string, (...args: any[]) => any>,
  infer TApi extends object,
  infer TState extends object
>
  ? import('../../core').PluginHandle<
      TKey,
      TOpts,
      TNode,
      TCmds,
      TExt extends {
        readonly api: (...args: any[]) => infer A extends object;
      }
        ? TApi & A
        : TApi,
      TState & InferReactInitialState<TExt> & InferReactViewState<TExt>
    >
  : THandle;

export type ReactPluginHandle<
  THandle extends AnyPluginHandle = AnyPluginHandle,
> = Omit<THandle, 'configure' | 'extend'> & {
  readonly api: any;
  readonly base: THandle;
  configure(
    config:
      | ReactPluginConfigOptions<ExtractHandleState<THandle>>
      | ((ctx: any) => ReactPluginConfigOptions<ExtractHandleState<THandle>>)
  ): import('../../core').ConfiguredPlugin<THandle> &
    ReactPluginHandle<THandle>;
  readonly defaultOptions: THandle['defaultOptions'];
  extend<
    TExt extends ReactPluginConfigOptions<any> = ReactPluginConfigOptions<any>,
  >(
    config:
      | TExt
      | ((ctx: {
          readonly api: any;
          readonly editor: Editor;
          readonly plugin: THandle;
          readonly schema: any;
          readonly slots: any;
          readonly store: any;
          readonly update: any;
          readonly viewStore: any;
        }) => TExt)
  ): ReactPluginHandle<MergeReactExtendHandle<THandle, TExt>>;
  readonly key: THandle['key'];
  readonly name: THandle['key'];
  readonly of: THandle['of'];
  readonly rules: any;
  readonly schema: any;
  readonly shortcuts: any;
  readonly slots: any;
  readonly spec: THandle['spec'];
};

/** Wraps a headless vNext PluginHandle into a React plugin supporting `.configure({ component, inputRules, shortcuts, rules })` and `.extend(...)`. */
export function toReactPlugin<THandle extends AnyPluginHandle>(
  base: THandle,
  options?: ReactPluginConfigOptions<ExtractHandleState<THandle>>
): ReactPluginHandle<THandle> {
  const wrap = (inner: AnyPluginHandle): ReactPluginHandle<THandle> => {
    const raw = inner as {
      readonly configure: (c: Record<string, unknown>) => unknown;
      readonly extend: (
        c: Record<string, unknown> | ((ctx: any) => Record<string, unknown>)
      ) => AnyPluginHandle;
      readonly key: string;
    };
    const buildConfigured = (config: ReactPluginConfigOptions) => {
      const configured = raw.configure(config);
      return Object.assign({}, configured, {
        base: inner,
        configure: (
          next:
            | ReactPluginConfigOptions
            | ((ctx: any) => ReactPluginConfigOptions)
        ) => {
          if (typeof next === 'function') {
            return wrap(
              raw.extend((ctx: any) => ({
                ...config,
                ...next(ctx),
              }))
            );
          }
          return buildConfigured({ ...config, ...next });
        },
        extend: (next: ReactPluginExtendInput<THandle>) => {
          if (typeof next === 'function') {
            return wrap(
              raw.extend((ctx: any) => ({
                ...config,
                ...next(ctx),
              }))
            );
          }
          return wrap(raw.extend({ ...config, ...next }));
        },
        name: inner.key,
      });
    };
    return Object.freeze({
      ...inner,
      base: inner,
      configure: (
        config:
          | ReactPluginConfigOptions
          | ((ctx: any) => ReactPluginConfigOptions)
      ) => {
        if (typeof config === 'function') {
          return wrap(raw.extend(config as any));
        }
        return buildConfigured(config);
      },
      extend: (config: ReactPluginExtendInput<THandle>) =>
        wrap(raw.extend(config as any)),
      name: inner.key,
    }) as unknown as ReactPluginHandle<THandle>;
  };
  const wrapped = wrap(base);
  return options ? wrapped.configure(options) : wrapped;
}

export const ParagraphPlugin = toReactPlugin(BaseParagraphPlugin);
export const HeadingPlugin = toReactPlugin(BaseHeadingPlugin);
export const BlockquotePlugin = toReactPlugin(BaseBlockquotePlugin);
export const CodeBlockPlugin = toReactPlugin(BaseCodeBlockPlugin);
export const CodeHighlightPlugin = toReactPlugin(BaseCodeHighlightPlugin);
export const LinkPlugin = toReactPlugin(BaseLinkPlugin);
export const HorizontalRulePlugin = toReactPlugin(BaseHorizontalRulePlugin);
export const BoldPlugin = toReactPlugin(BaseBoldPlugin);
export const ItalicPlugin = toReactPlugin(BaseItalicPlugin);
export const UnderlinePlugin = toReactPlugin(BaseUnderlinePlugin);
export const StrikethroughPlugin = toReactPlugin(BaseStrikethroughPlugin);
export const CodePlugin = toReactPlugin(BaseCodePlugin);
export const HighlightPlugin = toReactPlugin(BaseHighlightPlugin);
export const KbdPlugin = toReactPlugin(BaseKbdPlugin);
export const ScriptPlugin = toReactPlugin(BaseScriptPlugin);
export const TextAlignPlugin = toReactPlugin(BaseTextAlignPlugin);
export const ListPlugin = toReactPlugin(BaseListPlugin);
export const IndentPlugin = toReactPlugin(BaseIndentPlugin);
export const FontColorPlugin = toReactPlugin(BaseFontColorPlugin);
export const FontBackgroundColorPlugin = toReactPlugin(
  BaseFontBackgroundColorPlugin
);
export const FontFamilyPlugin = toReactPlugin(BaseFontFamilyPlugin);
export const FontSizePlugin = toReactPlugin(BaseFontSizePlugin);
export const FormattingPlugin = toReactPlugin(BaseFormattingPlugin);
export const LineHeightPlugin = toReactPlugin(BaseLineHeightPlugin);
export const PageFlowPlugin = toReactPlugin(BasePageFlowPlugin);
export const ParagraphBorderPlugin = toReactPlugin(BaseParagraphBorderPlugin);
export const ParagraphShadingPlugin = toReactPlugin(BaseParagraphShadingPlugin);
export const BookmarkPlugin = toReactPlugin(BaseBookmarkPlugin);
export interface BlockPlaceholderState {
  readonly className?: string;
  readonly placeholder?:
    | string
    | ((ctx: {
        readonly editor: Editor;
        readonly node: ElementNode;
        readonly path: Path;
        readonly type: string;
        readonly [key: string]: unknown;
      }) => string | null | undefined);
  readonly [key: string]: unknown;
}

export const BlockPlaceholderPlugin = toReactPlugin(
  defineCorePlugin<
    'block_placeholder',
    Record<string, never>,
    ElementNode,
    Record<string, never>,
    Record<string, never>,
    BlockPlaceholderState
  >({
    key: 'block_placeholder',
    stateFields: () => ({}),
  })
);
export const NavigationFeedbackPlugin = toReactPlugin(
  defineCorePlugin({ key: 'navigation_feedback' })
);

export interface EditorRootProps {
  readonly authored?: {
    readonly preview?: boolean;
    readonly [key: string]: unknown;
  };
  readonly children?: ReactNode;
  readonly editor?: Editor | null;
  readonly onChange?: (event: {
    readonly editor: Editor;
    readonly value: DocumentValue & { readonly [key: string]: unknown };
  }) => void;
  readonly onSelectionChange?: (event: {
    readonly editor: Editor;
    readonly selection: import('../../core').Selection | null;
  }) => void;
  readonly onValueChange?: (event: {
    readonly commit: import('../../core').Commit;
    readonly editor: Editor;
    readonly value: DocumentValue & { readonly [key: string]: unknown };
  }) => void;
  readonly readOnly?: boolean;
  readonly [key: string]: unknown;
}

export function EditorRoot({
  authored,
  children,
  editor,
  onChange,
  onSelectionChange,
  onValueChange,
  readOnly,
}: EditorRootProps): ReactElement {
  const onChangeRef = useRef(onChange);
  const onValueChangeRef = useRef(onValueChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  useIsomorphicLayoutEffect(() => {
    onChangeRef.current = onChange;
    onValueChangeRef.current = onValueChange;
    onSelectionChangeRef.current = onSelectionChange;
  });

  useEffect(() => {
    if (!editor) return undefined;
    return editor.subscribe((commit) => {
      if (commit.docChanged || commit.selectionChanged) {
        onChangeRef.current?.({
          editor,
          value: editor.read.value(),
        });
      }
      if (commit.docChanged) {
        onValueChangeRef.current?.({
          commit,
          editor,
          value: editor.read.value(),
        });
      }
      if (commit.selectionChanged) {
        onSelectionChangeRef.current?.({
          editor,
          selection: commit.selectionAfter,
        });
      }
    });
  }, [editor]);

  useEffect(() => {
    if (!editor || readOnly === undefined) return;
    setEditorReadOnly(editor, readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor) return;
    const runtime = getOrCreateDomRuntime(editor);
    if (runtime.authored !== authored) {
      runtime.authored = authored;
      notifyDomRuntime(editor);
    }
    const withViewState = editor as Editor & {
      readonly setViewState?: (
        patch: Readonly<Record<string, unknown>>
      ) => void;
    };
    withViewState.setViewState?.({ authored });
  }, [authored, editor]);

  return React.createElement(
    EditorAuthoredContext.Provider,
    { value: authored },
    React.createElement(
      EditorReadOnlyContext.Provider,
      { value: readOnly },
      editor
        ? React.createElement(Plate, { editor }, children)
        : React.createElement(React.Fragment, null, children)
    )
  );
}

export { EditorRoot as EditorProvider };

export interface EditorContentProps
  extends
    PlateViewProps,
    Omit<
      HTMLAttributes<HTMLDivElement>,
      | 'autoFocus'
      | 'className'
      | 'onBlur'
      | 'onClick'
      | 'onDragEnd'
      | 'onDragLeave'
      | 'onDragOver'
      | 'onDragStart'
      | 'onDrop'
      | 'onFocus'
      | 'onKeyDown'
      | 'spellCheck'
      | 'style'
    > {
  readonly autoComplete?: string;
  readonly autoFocusOnEditable?: boolean;
  readonly disableDefaultStyles?: boolean;
  readonly disabled?: boolean;
  readonly onBlur?: (event: any, context?: any) => any;
  readonly onDragEnd?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragOver?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDragStart?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onDrop?: (
    event: React.DragEvent<HTMLDivElement>,
    context?: any
  ) => any;
  readonly onFocus?: (event: any, context?: any) => any;
  readonly onKeyDown?: (event: any, context?: any) => any;
  readonly ref?: Ref<HTMLDivElement>;
  readonly virtualized?: boolean;
}

export function EditorContent({
  attributes,
  autoComplete,
  autoFocus,
  autoFocusOnEditable,
  className,
  decorations,
  disableDefaultStyles: _disableDefaultStyles,
  disabled,
  domSpec,
  maxActivePortals,
  onBlur,
  onDragEnd,
  onDragOver,
  onDragStart,
  onDrop,
  onFocus,
  onKeyDown,
  onMounted,
  onSemanticClick,
  placeholder,
  readOnly,
  ref,
  root,
  scrollContainer,
  spellCheck,
  style,
  viewportHeightPx,
  virtualize,
  virtualized,
  widgets,
  ...extraHtmlProps
}: EditorContentProps): ReactElement {
  const editor = useCoreOptionalEditor();
  const ctxReadOnly = React.useContext(EditorReadOnlyContext);
  const mountedElRef = useRef<HTMLDivElement | null>(null);
  const [mountSeq, setMountSeq] = useState(0);

  const handlersRef = useRef({
    onBlur,
    onDragEnd,
    onDragOver,
    onDragStart,
    onDrop,
    onFocus,
    onKeyDown,
    onMounted,
  });
  useIsomorphicLayoutEffect(() => {
    handlersRef.current = {
      onBlur,
      onDragEnd,
      onDragOver,
      onDragStart,
      onDrop,
      onFocus,
      onKeyDown,
      onMounted,
    };
  });

  const mergedAttributes = useMemo(() => {
    const out: Record<string, string | undefined> = { ...attributes };
    if (autoComplete !== undefined) {
      out.autocomplete = autoComplete;
    }
    for (const [k, v] of Object.entries(extraHtmlProps)) {
      if (typeof v === 'function' || v === undefined || v === null) continue;
      if (k === 'children' || k === 'dangerouslySetInnerHTML') continue;
      const attrName =
        k === 'tabIndex' ? 'tabindex' : k === 'readOnly' ? 'aria-readonly' : k;
      if (
        typeof v === 'string' ||
        typeof v === 'number' ||
        typeof v === 'boolean'
      ) {
        out[attrName] = String(v);
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }, [attributes, autoComplete, extraHtmlProps]);

  const handleMounted = useCallback(
    (handle: MountedEditorHandle | null) => {
      const dom = (handle?.dom as HTMLDivElement | null) ?? null;
      mountedElRef.current = dom;
      setMountSeq((seq) => seq + 1);
      if (ref) {
        if (typeof ref === 'function') ref(dom);
        else (ref as { current: HTMLDivElement | null }).current = dom;
      }
      if (editor) {
        const runtime = getOrCreateDomRuntime(editor);
        runtime.editableElement = dom;
        runtime.rootElement = dom;
        runtime.scrollElement = scrollContainer ?? findScrollContainer(dom);
        if (!dom) {
          runtime.focused = false;
          runtime.composing = false;
          runtime.dropIndicator = DEFAULT_DROP_INDICATOR;
        }
        if (dom && browserHandleInstalled) {
          (dom as unknown as Record<string, unknown>).__plateBrowserHandle = {
            editable: dom,
            editor,
            getSelection: () => editor.read.selection(),
            getValue: () => editor.read.value(),
          };
        }
        notifyDomRuntime(editor);
      }
      handlersRef.current.onMounted?.(handle);
    },
    [editor, ref, scrollContainer]
  );

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el || !style) return;
    for (const [prop, val] of Object.entries(style)) {
      if (val !== undefined && val !== null) {
        (el.style as unknown as Record<string, unknown>)[prop] =
          typeof val === 'number' &&
          prop !== 'opacity' &&
          prop !== 'zIndex' &&
          prop !== 'lineHeight' &&
          prop !== 'fontWeight'
            ? `${val}px`
            : String(val);
      }
    }
  }, [mountSeq, style]);

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el) return undefined;
    const onKeyDownDom = (ev: KeyboardEvent) => {
      handlersRef.current.onKeyDown?.(ev, { editor });
    };
    const onFocusDom = (ev: FocusEvent) => {
      if (editor) {
        const runtime = getOrCreateDomRuntime(editor);
        runtime.focused = true;
        setLastFocusedEditor(editor);
        notifyDomRuntime(editor);
      }
      handlersRef.current.onFocus?.(ev, { editor });
    };
    const onBlurDom = (ev: FocusEvent) => {
      if (editor) {
        const runtime = getOrCreateDomRuntime(editor);
        runtime.focused = false;
        notifyDomRuntime(editor);
      }
      handlersRef.current.onBlur?.(ev, { editor });
    };
    const onCompositionStartDom = () => {
      if (editor) {
        const runtime = getOrCreateDomRuntime(editor);
        runtime.composing = true;
        notifyDomRuntime(editor);
      }
    };
    const onCompositionEndDom = () => {
      if (editor) {
        const runtime = getOrCreateDomRuntime(editor);
        runtime.composing = false;
        notifyDomRuntime(editor);
      }
    };
    const onDragStartDom = (ev: DragEvent) => {
      handlersRef.current.onDragStart?.(
        ev as unknown as React.DragEvent<HTMLDivElement>,
        { editor }
      );
    };
    const onDragOverDom = (ev: DragEvent) => {
      if (editor) {
        const rect = el.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        const edge = ev.clientY < midY ? 'top' : 'bottom';
        const runtime = getOrCreateDomRuntime(editor);
        if (
          !runtime.dropIndicator.active ||
          runtime.dropIndicator.edge !== edge
        ) {
          runtime.dropIndicator = { active: true, edge };
          notifyDomRuntime(editor);
        }
      }
      handlersRef.current.onDragOver?.(
        ev as unknown as React.DragEvent<HTMLDivElement>,
        { editor }
      );
    };
    const clearDropIndicator = () => {
      if (!editor) return;
      const runtime = getOrCreateDomRuntime(editor);
      if (runtime.dropIndicator.active) {
        runtime.dropIndicator = DEFAULT_DROP_INDICATOR;
        notifyDomRuntime(editor);
      }
    };
    const onDragEndDom = (ev: DragEvent) => {
      clearDropIndicator();
      handlersRef.current.onDragEnd?.(
        ev as unknown as React.DragEvent<HTMLDivElement>,
        { editor }
      );
    };
    const onDropDom = (ev: DragEvent) => {
      clearDropIndicator();
      handlersRef.current.onDrop?.(
        ev as unknown as React.DragEvent<HTMLDivElement>,
        { editor }
      );
    };

    el.addEventListener('keydown', onKeyDownDom);
    el.addEventListener('focus', onFocusDom);
    el.addEventListener('blur', onBlurDom);
    el.addEventListener('compositionstart', onCompositionStartDom);
    el.addEventListener('compositionend', onCompositionEndDom);
    el.addEventListener('dragstart', onDragStartDom);
    el.addEventListener('dragover', onDragOverDom);
    el.addEventListener('dragleave', clearDropIndicator);
    el.addEventListener('dragend', onDragEndDom);
    el.addEventListener('drop', onDropDom);
    return () => {
      el.removeEventListener('keydown', onKeyDownDom);
      el.removeEventListener('focus', onFocusDom);
      el.removeEventListener('blur', onBlurDom);
      el.removeEventListener('compositionstart', onCompositionStartDom);
      el.removeEventListener('compositionend', onCompositionEndDom);
      el.removeEventListener('dragstart', onDragStartDom);
      el.removeEventListener('dragover', onDragOverDom);
      el.removeEventListener('dragleave', clearDropIndicator);
      el.removeEventListener('dragend', onDragEndDom);
      el.removeEventListener('drop', onDropDom);
    };
  }, [editor, mountSeq]);

  return React.createElement(PlateView, {
    attributes: mergedAttributes,
    autoFocus: autoFocus ?? autoFocusOnEditable,
    className,
    decorations,
    domSpec,
    maxActivePortals,
    onMounted: handleMounted,
    onSemanticClick,
    placeholder,
    readOnly: Boolean(readOnly ?? disabled ?? ctxReadOnly),
    root,
    scrollContainer,
    spellCheck,
    viewportHeightPx,
    virtualize: virtualize ?? virtualized,
    widgets,
  });
}

export function EditorContainer({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>): ReactElement {
  return React.createElement(
    'div',
    { ...props, className, 'data-editor-container': 'true' },
    children
  );
}

export interface EditorPreviewProps<
  T = unknown,
> extends HTMLAttributes<HTMLDivElement> {
  readonly document?: any;
  readonly editor?: Editor;
  readonly value?: T;
  readonly [key: string]: unknown;
}

export function EditorPreview<T = unknown>({
  children,
  className,
  document: docProp,
  editor,
  value,
  ...props
}: EditorPreviewProps<T>): ReactElement {
  if (children !== undefined) {
    return React.createElement(
      'div',
      { ...props, className, 'data-editor-preview': 'true' },
      children
    );
  }
  const source =
    editor ??
    (value as DocumentValue | readonly Descendant[] | undefined) ??
    (docProp as DocumentValue | readonly Descendant[] | undefined);
  const html = source ? serializeToHtml(source) : '';
  return React.createElement('div', {
    ...props,
    className,
    dangerouslySetInnerHTML: { __html: html },
    'data-editor-preview': 'true',
  });
}

export type ExternalTextChange = Readonly<{
  from: number;
  insert: string;
  to: number;
}>;

export type ExternalTextSelection = Readonly<{
  anchor: number;
  focus: number;
}>;

export type ExternalTextSelectionState = ExternalTextSelection &
  Readonly<{ mode: 'model' | 'native' }>;

export type ExternalTextDecoration = Readonly<{
  attributes?: Readonly<Record<string, unknown>>;
  end: number;
  key?: string;
  start: number;
  [key: string]: unknown;
}>;

export type ExternalTextState<TConfig = undefined> = Readonly<{
  config: TConfig;
  decorations: readonly ExternalTextDecoration[];
  readOnly: boolean;
  selection: ExternalTextSelectionState | null;
  text: string;
  version: number;
}>;

export type ExternalTextActions = Readonly<{
  composition: (phase: 'end' | 'start') => void;
  deleteOut: (input: {
    baseVersion: number;
    direction: 'backward' | 'forward';
  }) => void;
  dispatch: (input: {
    baseVersion: number;
    changes: readonly ExternalTextChange[];
    intent: 'composition' | 'cut' | 'drop' | 'input' | 'paste';
    selection: ExternalTextSelection;
  }) => void;
  history: (direction: 'redo' | 'undo') => boolean;
  navigateOut: (input: {
    baseVersion: number;
    direction: 'backward' | 'forward';
    extend?: boolean;
    x?: number;
  }) => void;
  select: (input: {
    baseVersion: number;
    selection: ExternalTextSelection;
  }) => void;
  yieldKey: (event: KeyboardEvent) => void;
}>;

export type ExternalTextView<TConfig = undefined> = Readonly<{
  destroy: () => void;
  focus: () => void;
  offsetAt?: (input: { edge: 'end' | 'start'; x: number }) => number | null;
  scrollIntoView?: (selection: ExternalTextSelection) => DOMRect | null | void;
  update: (input: {
    changes: readonly ExternalTextChange[] | null;
    state: ExternalTextState<TConfig>;
  }) => void;
}>;

export type ExternalTextAdapter<TConfig = undefined> = Readonly<{
  mount: (context: {
    actions: ExternalTextActions;
    host: HTMLElement;
    state: ExternalTextState<TConfig>;
  }) => ExternalTextView<TConfig>;
}>;

export type ExternalTextOptions<TConfig = undefined> = Readonly<{
  adapter: ExternalTextAdapter<TConfig>;
  ariaLabel: string;
  fallback?: (children: ReactNode) => ReactNode;
}> &
  (undefined extends TConfig
    ? Readonly<{ config?: TConfig }>
    : Readonly<{ config: TConfig }>);

export type RenderLeafProps = {
  attributes: {
    'data-editor-leaf': true;
    'data-editor-leaf-end'?: number;
    'data-editor-leaf-start'?: number;
    [key: string]: unknown;
  };
  children: ReactNode;
  leaf: Omit<TextNode, 'text'>;
  leafPosition?: {
    end: number;
    isFirst?: true;
    isLast?: true;
    start: number;
  };
  path?: Path;
  text: Omit<TextNode, 'text'>;
};

export type RenderTextProps = {
  attributes: {
    'data-editor-dom-sync'?: true;
    'data-editor-dom-sync-reason'?: string;
    'data-editor-node': 'text';
    'data-editor-node-key'?: string;
    ref?: Ref<HTMLSpanElement>;
  };
  children: ReactNode;
  text: TextNode;
};

export type RenderPlaceholderProps = {
  attributes: {
    'aria-hidden': true;
    contentEditable: false;
    'data-editor-placeholder': true;
    dir?: 'rtl';
    ref: React.RefCallback<HTMLElement>;
    style: CSSProperties;
  };
  children: ReactNode;
};

export type RenderVoidProps<TElement extends ElementNode = ElementNode> = {
  element: TElement;
  slots: {
    contentRoot: any;
  };
};

type UnwrapReactElementType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? ElementNode extends N
      ? ElementNode & { readonly children: readonly Descendant[] }
      : N
    : any
  : T extends ElementNode
    ? ElementNode extends T
      ? ElementNode & { readonly children: readonly Descendant[] }
      : T
    : any;

type UnwrapReactTextType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends TextNode
    ? TextNode extends N
      ? TextNode
      : N
    : any
  : T extends TextNode
    ? TextNode extends T
      ? TextNode
      : T
    : any;

export interface EditorElementProps<TElement = ElementNode, TPlugin = unknown> {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
  readonly attributes: any;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapReactElementType<TElement>;
  readonly inline?: boolean;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly ref?: Ref<any>;
  readonly slots: {
    readonly children: any;
    readonly contentBoundary: any;
    readonly contentRoot: any;
    readonly externalText: <TConfig = undefined>(
      opts: ExternalTextOptions<TConfig>
    ) => ReactNode;
  };
  readonly style?: CSSProperties;
}

export function EditorElement<_TElement = ElementNode, TPlugin = unknown>({
  as = 'div',
  attributes,
  children,
  className,
  editor,
  element,
  path,
  ref,
  style,
}: {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
  readonly attributes?: any;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor?: Editor;
  readonly element?: any;
  readonly inline?: boolean;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly ref?: Ref<any>;
  readonly slots?: any;
  readonly style?: CSSProperties;
}): ReactElement {
  const rendered = React.createElement(
    as,
    {
      ...attributes,
      ...(className !== undefined ? { className } : {}),
      ...(ref !== undefined ? { ref } : {}),
      ...(style !== undefined ? { style } : {}),
    },
    children
  );
  if (!element) return rendered;
  const resolvedPath = path ?? DEFAULT_ELEMENT_PATH;
  const nodeKey =
    editor && typeof editor.read?.key === 'function'
      ? editor.read.key(element)
      : null;
  return React.createElement(
    ElementContext.Provider,
    { value: { element, nodeKey, path: resolvedPath } },
    rendered
  );
}

export interface EditorLeafProps<TText = TextNode, TPlugin = unknown> {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly leaf: UnwrapReactTextType<TText>;
  readonly plugin?: TPlugin;
  readonly style?: CSSProperties;
  readonly text: UnwrapReactTextType<TText>;
  readonly [key: string]: unknown;
}

export function EditorLeaf<TText = TextNode, TPlugin = unknown>({
  as = 'span',
  attributes,
  children,
  className,
  style,
}: EditorLeafProps<TText, TPlugin>): ReactElement {
  return React.createElement(
    as,
    {
      ...attributes,
      className,
      style,
    },
    children
  );
}

export interface EditorTextProps {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly text?: TextNode;
}

export function EditorText({
  attributes,
  children,
  className,
}: EditorTextProps): ReactElement {
  return React.createElement('span', { ...attributes, className }, children);
}

export function NodeSelectionHighlight({
  className,
}: {
  readonly className?: string;
}): ReactElement {
  return React.createElement('div', {
    'aria-hidden': 'true',
    className,
    'data-node-selection-highlight': 'true',
  });
}

export function NodeSelectionDrag({
  className,
}: {
  readonly className?: string;
}): ReactElement {
  return React.createElement('div', {
    'aria-hidden': 'true',
    className,
    'data-node-selection-drag': 'true',
  });
}

export type {
  EditorElementProps as RenderElementProps,
  EditorElementProps as RenderUnknownElementProps,
};
export interface RenderNodeWrapperProps<TElement = ElementNode> {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapReactElementType<TElement>;
  readonly path?: Path;
  readonly renderPath: Path;
  readonly slots: any;
  readonly [key: string]: unknown;
}
export type RenderNodeWrapper<TElement = any> =
  | ComponentType<RenderNodeWrapperProps<TElement>>
  | (((
      props: RenderNodeWrapperProps<TElement>
    ) =>
      | ((innerProps: RenderNodeWrapperProps<TElement>) => ReactNode)
      | ReactNode
      | undefined) & {
      domSpec?: (ctx: {
        readonly editor: Editor;
        readonly element: UnwrapReactElementType<TElement>;
        readonly [key: string]: unknown;
      }) => any;
    });
export interface RenderNodeWrapperDescriptor<TElement = any> {
  readonly component: RenderNodeWrapper<TElement>;
  readonly key?: string;
  readonly match?: (ctx: {
    readonly renderPath: Path;
    readonly [key: string]: unknown;
  }) => boolean;
}
export interface EditableSiblingProps {
  readonly editableRef: RefObject<HTMLDivElement | null>;
  readonly editor?: Editor;
}
export interface WrapContentProps {
  readonly children: ReactNode;
}
export interface WrapRootProps {
  readonly children: ReactNode;
  readonly editableRef: RefObject<HTMLDivElement | null>;
}

export interface ViewportRect {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}
export interface AnchorGeometry extends ViewportRect {
  readonly boundingRect: ViewportRect;
  readonly paddingOriginTop: number;
  readonly rects: readonly ViewportRect[];
  readonly relativeRect: ViewportRect;
  readonly relativeRects: readonly ViewportRect[];
  readonly scaleX: number;
  readonly scaleY: number;
  readonly viewportRect: ViewportRect;
  readonly visible: boolean;
}
export type {
  AnchorGeometry as RangeAnchorGeometry,
  AnchorGeometry as RangeGeometry,
};
export interface RangeAnchorTarget {
  readonly kind?: string;
  readonly range?: Range;
  readonly root?: string;
  readonly [key: string]: unknown;
}
export interface ReactDecoration {
  readonly anchor?: Point;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly focus?: Point;
  readonly key?: string;
  readonly range?: Range;
  readonly [key: string]: unknown;
}
export type ReactDecorationSource<_E = Editor> =
  DecorationSource<ReactDecoration>;
export interface EditableHistoryReplayEvent {
  readonly direction: 'redo' | 'undo';
}
export interface UseEditorHistoryOptions {
  readonly enabled?: boolean;
  readonly onReplay?: (event: EditableHistoryReplayEvent) => void;
  readonly scope?: RefObject<HTMLElement | null>;
  readonly [key: string]: unknown;
}

export interface ShortcutDocumentLike {
  readonly activeElement?: unknown;
}
export interface ShortcutEventLike {
  readonly altKey?: boolean;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly defaultPrevented?: boolean;
  readonly key: string;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly target?: unknown;
}
export type ShortcutScope = 'document' | 'editor' | 'global';
export interface ShortcutSelectionNodeLike {
  readonly nodeType?: number;
}
export interface ShortcutSelectionLike {
  readonly anchorNode?: ShortcutSelectionNodeLike | null;
  readonly isCollapsed?: boolean;
}
export interface ShortcutTargetLike {
  readonly isContentEditable?: boolean;
  readonly tagName?: string;
}

const DEFAULT_ELEMENT_PATH: Path = [0];
const EMPTY_ANCHORS: readonly AnchorGeometry[] = [];

export function useCreateEditor<_V = any>(
  options: CreateEditorOptions = {},
  deps: readonly unknown[] = []
): Editor {
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- caller controls recreation dependencies
  return useMemo(() => createEditor(options), deps);
}

export function useEditor(): Editor {
  return useCoreEditor() as Editor;
}

export function useOptionalEditor(): Editor | null {
  return useCoreOptionalEditor() as Editor | null;
}

export function useModelEditor(): Editor {
  return useCoreEditor() as Editor;
}

export interface UseEditorSelectorOptions<T> {
  readonly dependsOn?:
    | string
    | ReadonlyArray<string | Record<string, unknown>>
    | Record<string, unknown>;
  readonly equalityFn?: (a: T, b: T) => boolean;
  readonly [key: string]: unknown;
}

export function useEditorSelector<T>(
  selector: (editor: Editor) => T,
  depsOrOptions?:
    | readonly unknown[]
    | ((a: T, b: T) => boolean)
    | UseEditorSelectorOptions<T>,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T;
export function useEditorSelector<T>(
  editor: Editor,
  selector: (editor: Editor) => T,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T;
export function useEditorSelector<T>(
  selectorOrEditor: ((editor: Editor) => T) | Editor,
  depsOrOptionsOrSelector?:
    | ((editor: Editor) => T)
    | readonly unknown[]
    | ((a: T, b: T) => boolean)
    | UseEditorSelectorOptions<T>,
  maybeOptions?: ((a: T, b: T) => boolean) | UseEditorSelectorOptions<T>
): T {
  const ctxEditor = useCoreOptionalEditor() as Editor | null;
  const isFnFirst = typeof selectorOrEditor === 'function';
  const targetEditor = isFnFirst ? ctxEditor : selectorOrEditor;
  if (!targetEditor) {
    throw new Error(
      'useEditorSelector() must be called inside <Plate editor={...}> or passed an explicit editor'
    );
  }
  const selector = isFnFirst
    ? selectorOrEditor
    : (depsOrOptionsOrSelector as (editor: Editor) => T);
  const opts = isFnFirst
    ? (maybeOptions ?? depsOrOptionsOrSelector)
    : maybeOptions;
  const eq =
    typeof opts === 'function'
      ? (opts as (a: T, b: T) => boolean)
      : !Array.isArray(opts) && opts && 'equalityFn' in opts && opts.equalityFn
        ? opts.equalityFn
        : sameValue;

  const cachedRef = useRef<{
    editor: Editor | null;
    initialized: boolean;
    value: T;
  }>({
    editor: null,
    initialized: false,
    value: undefined as T,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => targetEditor.subscribe(onStoreChange),
    [targetEditor]
  );

  const getSnapshot = () => {
    const next = selector(targetEditor);
    if (
      cachedRef.current.initialized &&
      cachedRef.current.editor === targetEditor &&
      eq(cachedRef.current.value, next)
    ) {
      return cachedRef.current.value;
    }
    cachedRef.current = {
      editor: targetEditor,
      initialized: true,
      value: next,
    };
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useEditorReadOnly(): boolean {
  const ctxReadOnly = React.useContext(EditorReadOnlyContext);
  const editor = useCoreEditor();
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      subscribeEditorViewState(editor, onStoreChange),
    [editor]
  );
  const getSnapshot = () =>
    ctxReadOnly ?? getEditorReadOnlyState(editor) ?? false;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useEditorFocused(): boolean {
  const editor = useCoreOptionalEditor();
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(editor, onStoreChange),
    [editor]
  );
  const getSnapshot = () => {
    if (!editor) return false;
    const runtime = EDITOR_DOM_RUNTIME.get(editor);
    if (runtime?.editableElement) return runtime.focused;
    return Boolean(editor.api?.dom?.isFocused?.());
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useFocusedLast(): boolean {
  const editor = useCoreOptionalEditor();
  const getSnapshot = () => Boolean(editor && lastFocusedEditorRef === editor);
  return useSyncExternalStore(subscribeLastFocused, getSnapshot, getSnapshot);
}

export function useEditorComposing(): boolean {
  const editor = useCoreOptionalEditor();
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(editor, onStoreChange),
    [editor]
  );
  const getSnapshot = () => {
    if (!editor) return false;
    const runtime = EDITOR_DOM_RUNTIME.get(editor);
    if (runtime?.editableElement) return runtime.composing;
    return Boolean(editor.api?.dom?.isComposing?.());
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useComposedRef<T>(
  ...refs: Array<Ref<T> | undefined>
): (node: T | null) => void {
  return useCallback(
    (node: T | null) => {
      for (const ref of refs) {
        if (!ref) continue;
        if (typeof ref === 'function') ref(node);
        else (ref as { current: T | null }).current = node;
      }
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- caller passes dynamic variadic ref list
    refs
  );
}

export interface UseForeignSurfaceOptions {
  readonly history?:
    | boolean
    | {
        readonly focusPolicy?: string;
        readonly matchTopEntry?: (entry: any) => boolean;
        readonly mode?: string;
        readonly onBlocked?: (direction: any, reason?: any) => any;
        readonly [key: string]: unknown;
      };
  readonly matchTopEntry?: (entry: any) => boolean;
  readonly onBlocked?: (direction: any, reason?: any) => any;
  readonly onExit?: (direction: string) => any;
  readonly onFocusChange?: (focused: boolean) => void;
  readonly undo?:
    | boolean
    | {
        readonly focusPolicy?: string;
        readonly matchTopEntry?: (entry: any) => boolean;
        readonly mode?: string;
        readonly onBlocked?: (
          direction: 'redo' | 'undo',
          reason: string
        ) => any;
        readonly [key: string]: unknown;
      };
  readonly [key: string]: unknown;
}

export function useForeignSurface(options?: UseForeignSurfaceOptions) {
  const editor = useCoreOptionalEditor();
  const ref = useRef<HTMLElement | null>(null);
  const [focused, setFocused] = useState(false);
  const optionsRef = useRef(options);
  useIsomorphicLayoutEffect(() => {
    optionsRef.current = options;
  });

  const exit = useCallback(
    (direction = 'forward'): boolean => {
      setFocused(false);
      optionsRef.current?.onFocusChange?.(false);
      const handled = optionsRef.current?.onExit?.(direction);
      if (handled === false) return false;
      if (editor) {
        const editable =
          EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          editor.api?.dom?.editable?.();
        if (editable && typeof editable.focus === 'function') {
          editable.focus();
        } else {
          editor.api?.dom?.focus?.();
        }
      }
      return true;
    },
    [editor]
  );

  const onKeyDown = useCallback(
    (event: {
      readonly key?: string;
      readonly preventDefault?: () => void;
      readonly stopPropagation?: () => void;
    }) => {
      if (event.key === 'Escape') {
        // native-override: Escape exits a foreign surface and returns focus to the owning editor
        event.preventDefault?.();
        event.stopPropagation?.();
        exit('escape');
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
        exit('backward');
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
        exit('forward');
      }
    },
    [exit]
  );

  const onFocus = useCallback(() => {
    setFocused(true);
    optionsRef.current?.onFocusChange?.(true);
  }, []);

  const onBlur = useCallback(() => {
    setFocused(false);
    optionsRef.current?.onFocusChange?.(false);
  }, []);

  return useMemo(
    () => ({
      attach: (node: HTMLElement | null) => {
        ref.current = node;
      },
      exit,
      focused,
      surfaceProps: {
        contentEditable: false as const,
        'data-foreign-surface': 'true',
        onBlur,
        onFocus,
        onKeyDown,
      },
    }),
    [exit, focused, onBlur, onFocus, onKeyDown]
  );
}

function getEditorHistoryPort(editor: CoreEditor | null) {
  if (!editor) return null;
  const apiHistory = editor.api?.history;
  if (
    apiHistory &&
    typeof apiHistory.undo === 'function' &&
    typeof apiHistory.redo === 'function'
  ) {
    return apiHistory as {
      readonly canRedo?: () => boolean;
      readonly canUndo?: () => boolean;
      readonly redo: () => boolean;
      readonly undo: () => boolean;
    };
  }
  return editor.getPort(HistoryReplayPort) ?? null;
}

export function useGlobalHistoryShortcuts(
  options?: UseEditorHistoryOptions
): void {
  const editor = useCoreOptionalEditor();
  const optionsRef = useRef(options);
  useIsomorphicLayoutEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    if (options?.enabled === false || !editor) return undefined;
    if (typeof document === 'undefined') return undefined;
    const target: EventTarget = options?.scope?.current ?? document;
    const handleKeyDown = (rawEvent: Event) => {
      const event = rawEvent as KeyboardEvent;
      if (!shouldHandleShortcut(event) || hasOpenBlockingOverlay()) return;
      const isRedo =
        matchShortcut('Mod+Shift+z', event) || matchShortcut('Mod+y', event);
      const isUndo = !isRedo && matchShortcut('Mod+z', event);
      if (!isUndo && !isRedo) return;
      const port = getEditorHistoryPort(editor);
      if (!port) return;
      const direction: 'redo' | 'undo' = isRedo ? 'redo' : 'undo';
      const canRun =
        direction === 'undo'
          ? (port.canUndo?.() ?? true)
          : (port.canRedo?.() ?? true);
      if (!canRun) return;
      // native-override: route Mod+Z/Mod+Shift+Z to editor history instead of native input undo
      event.preventDefault();
      const ok = direction === 'undo' ? port.undo() : port.redo();
      if (ok) {
        optionsRef.current?.onReplay?.({ direction });
      }
    };
    target.addEventListener('keydown', handleKeyDown);
    return () => {
      target.removeEventListener('keydown', handleKeyDown);
    };
  }, [editor, options?.enabled, options?.scope]);
}

export function useEditorHistory(options?: UseEditorHistoryOptions) {
  const editor = useCoreOptionalEditor();
  const optionsRef = useRef(options);
  useIsomorphicLayoutEffect(() => {
    optionsRef.current = options;
  });

  const canState = useEditorSelector(
    (ed) => {
      const port = getEditorHistoryPort(ed);
      return {
        canRedo: port?.canRedo?.() ?? false,
        canUndo: port?.canUndo?.() ?? false,
      };
    },
    (a, b) => a.canUndo === b.canUndo && a.canRedo === b.canRedo
  );

  const undo = useCallback((): boolean => {
    const port = getEditorHistoryPort(editor);
    if (!port) return false;
    const ok = Boolean(port.undo());
    if (ok) optionsRef.current?.onReplay?.({ direction: 'undo' });
    return ok;
  }, [editor]);

  const redo = useCallback((): boolean => {
    const port = getEditorHistoryPort(editor);
    if (!port) return false;
    const ok = Boolean(port.redo());
    if (ok) optionsRef.current?.onReplay?.({ direction: 'redo' });
    return ok;
  }, [editor]);

  return useMemo(
    () => ({
      canRedo: canState.canRedo,
      canUndo: canState.canUndo,
      pending: null as 'redo' | 'undo' | null,
      redo,
      undo,
    }),
    [canState.canRedo, canState.canUndo, redo, undo]
  );
}

export function useSelectionFragmentProp<T>(options: {
  readonly defaultValue?: T;
  readonly getProp: (node: Descendant) => T | undefined;
}): T | undefined {
  return useEditorSelector((ed) => {
    const sel = ed.read.selection();
    if (sel?.kind === 'text') {
      const a = sel.anchor.path[0] ?? 0;
      const b = sel.focus.path[0] ?? 0;
      const startIdx = Math.min(a, b);
      const endIdx = Math.max(a, b);
      let matched = false;
      let shared: T | undefined;
      for (let i = startIdx; i <= endIdx; i += 1) {
        const block = ed.read.blockAt(i, sel.root);
        if (!block) continue;
        const val = options.getProp(block);
        if (!matched) {
          matched = true;
          shared = val;
        } else if (!Object.is(shared, val)) {
          return options.defaultValue;
        }
      }
      if (matched) return shared ?? options.defaultValue;
    }
    const first = ed.read.blockAt(0);
    return first
      ? (options.getProp(first) ?? options.defaultValue)
      : options.defaultValue;
  });
}

export const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const FALLBACK_ELEMENT: ElementNode = Object.freeze({
  children: Object.freeze([{ text: '' }]),
  type: 'paragraph',
});

export function useElement<T = ElementNode>(
  _plugin?: T
): UnwrapReactElementType<T> {
  const ctx = React.useContext(ElementContext);
  return (ctx?.element ??
    FALLBACK_ELEMENT) as unknown as UnwrapReactElementType<T>;
}

function isPathCoveredBySelection(
  path: Path,
  sel: import('../../core').Selection | null
): boolean {
  if (!sel) return false;
  if (sel.kind === 'node') {
    return sel.paths.some((p) => pathEquals(p, path));
  }
  if (sel.kind === 'text') {
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
    const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
    const startPrefix = startPath.slice(0, path.length);
    const endPrefix = endPath.slice(0, path.length);
    return (
      pathCompare(startPrefix, path) <= 0 && pathCompare(path, endPrefix) <= 0
    );
  }
  if (sel.kind === 'multi-range') {
    return sel.ranges.some((r) =>
      isPathCoveredBySelection(path, {
        anchor: r.anchor,
        focus: r.focus,
        kind: 'text',
        ...(sel.root !== undefined ? { root: sel.root } : {}),
      })
    );
  }
  return false;
}

export function useElementSelected(): boolean {
  const ctx = React.useContext(ElementContext);
  const editor = useCoreOptionalEditor();
  const path = ctx?.path ?? null;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      editor ? editor.subscribe(onStoreChange) : () => {},
    [editor]
  );

  const getSnapshot = () => {
    if (!editor || !path) return false;
    return isPathCoveredBySelection(path, editor.read.selection());
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useElementSelector<T>(
  selector: (element: ElementNode) => T,
  options?: { readonly equalityFn?: (next: T, previous: T) => boolean }
): T;
export function useElementSelector<P, T>(
  plugin: P,
  selector: (element: UnwrapReactElementType<P>) => T,
  options?: { readonly equalityFn?: (next: T, previous: T) => boolean }
): T;
export function useElementSelector<T>(
  selectorOrPlugin: any,
  maybeSelectorOrOptions?: any,
  _maybeOptions?: any
): T {
  const element = useElement();
  const selector =
    typeof selectorOrPlugin === 'function'
      ? selectorOrPlugin
      : maybeSelectorOrOptions;
  return useMemo(() => selector(element) as T, [element, selector]);
}

export function usePath(): Path;
export function usePath<T>(selector: (path: Path) => T): T;
export function usePath<T = Path>(selector?: (path: Path) => T): Path | T {
  const ctx = React.useContext(ElementContext);
  const livePath = ctx?.path ?? DEFAULT_ELEMENT_PATH;
  return useMemo(
    () => (typeof selector === 'function' ? selector(livePath) : livePath),
    [livePath, selector]
  );
}

const DEFAULT_CHILD_ROOT_SLOT = 'default';

export function useChildRoot(
  element?: ElementNode | null,
  slot: string = DEFAULT_CHILD_ROOT_SLOT
): string {
  const ctx = React.useContext(ElementContext);
  const nodeKey = ctx?.nodeKey ?? null;
  const targetElement = element ?? ctx?.element;

  return useMemo(() => {
    if (!targetElement) {
      throw new Error(
        '`useChildRoot` must receive an element or be used inside an element renderer.'
      );
    }
    const rawChildRoots = targetElement.childRoots;
    const childRoots =
      rawChildRoots && typeof rawChildRoots === 'object'
        ? (rawChildRoots as Record<string, unknown>)
        : null;
    const explicit =
      childRoots &&
      Object.hasOwn(childRoots, slot) &&
      typeof childRoots[slot] === 'string'
        ? childRoots[slot]
        : slot === DEFAULT_CHILD_ROOT_SLOT &&
            typeof targetElement.childRoot === 'string'
          ? targetElement.childRoot
          : null;
    if (explicit) {
      if (explicit === 'main') {
        throw new Error(
          'A child content root cannot target the primary document.'
        );
      }
      return explicit;
    }
    if (!nodeKey) {
      throw new Error(
        '`useChildRoot` needs an element node key when no explicit child root key exists.'
      );
    }
    return `core:child:${String(nodeKey)}:${slot}`;
  }, [nodeKey, slot, targetElement]);
}

export interface UseRootChromeOptions {
  readonly disabled?: boolean;
  readonly selection?: 'end' | 'restore';
}

export interface RootChromeController {
  readonly props: {
    readonly 'data-editor-root-chrome'?: string;
    readonly onMouseDownCapture: MouseEventHandler<HTMLElement>;
    readonly onMouseMoveCapture: MouseEventHandler<HTMLElement>;
    readonly onMouseUpCapture: MouseEventHandler<HTMLElement>;
  };
  readonly root: string | undefined;
}

export function useRootChrome<const TRoot extends string = string>(
  root?: TRoot,
  { disabled = false }: UseRootChromeOptions = {}
): RootChromeController {
  if (root === 'main') {
    throw new Error('Omit root to create chrome for the primary document.');
  }
  const editor = useCoreOptionalEditor();
  const onMouseDownCapture = useCallback<MouseEventHandler<HTMLElement>>(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (disabled || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest(
          'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
        )
      ) {
        return;
      }
      const selector = root
        ? `[data-editor-root="${root}"]`
        : '[data-editor-root]';
      const editable = event.currentTarget.querySelector<HTMLElement>(selector);
      if (editable && !editable.contains(target)) {
        editable.focus();
        if (editor) setLastFocusedEditor(editor);
      }
    },
    [disabled, editor, root]
  );
  const noop = useCallback<MouseEventHandler<HTMLElement>>(() => {}, []);

  return useMemo(
    () => ({
      props: {
        ...(root ? { 'data-editor-root-chrome': root } : {}),
        onMouseDownCapture,
        onMouseMoveCapture: noop,
        onMouseUpCapture: noop,
      },
      root,
    }),
    [noop, onMouseDownCapture, root]
  );
}

export function useEditableRef(): RefObject<HTMLDivElement | null> {
  return useRef<HTMLDivElement | null>(null);
}

export function useEditorContainerRef(): RefObject<HTMLDivElement | null> {
  return useRef<HTMLDivElement | null>(null);
}

function resolveOptionalTargetEditor(
  explicit: unknown,
  ctxEditor: CoreEditor | null
): CoreEditor | null {
  if (
    explicit &&
    typeof explicit === 'object' &&
    'read' in explicit &&
    'subscribe' in explicit
  ) {
    return explicit as CoreEditor;
  }
  return ctxEditor;
}

export function useEditorEditableElement(
  explicitEditor?: unknown
): HTMLElement | null {
  const ctxEditor = useCoreOptionalEditor();
  const target = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(target, onStoreChange),
    [target]
  );
  const getSnapshot = () =>
    target
      ? (EDITOR_DOM_RUNTIME.get(target)?.editableElement ??
        target.api?.dom?.editable?.() ??
        null)
      : null;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useEditorRootElement(
  explicitEditor?: unknown
): HTMLElement | null {
  const ctxEditor = useCoreOptionalEditor();
  const target = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(target, onStoreChange),
    [target]
  );
  const getSnapshot = () =>
    target
      ? (EDITOR_DOM_RUNTIME.get(target)?.rootElement ??
        target.api?.dom?.root?.() ??
        null)
      : null;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useEditorScrollElement(
  explicitEditor?: unknown
): HTMLElement | null {
  const ctxEditor = useCoreOptionalEditor();
  const target = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(target, onStoreChange),
    [target]
  );
  const getSnapshot = () =>
    target ? (EDITOR_DOM_RUNTIME.get(target)?.scrollElement ?? null) : null;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useEditorScrollElementRef(): RefObject<HTMLElement | null> {
  return useRef<HTMLElement | null>(null);
}

export function useEditorRootAreas(explicitEditor?: unknown): EditorRootAreas {
  const ctxEditor = useCoreOptionalEditor();
  const target = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      target ? target.subscribe(onStoreChange) : () => {},
    [target]
  );
  const cachedRootsRef = useRef<readonly string[]>([]);
  const getRootsSnapshot = () => {
    if (!target) return cachedRootsRef.current;
    const next = target.read.roots().map((r) => r.root);
    if (
      next.length === cachedRootsRef.current.length &&
      next.every((v, i) => v === cachedRootsRef.current[i])
    ) {
      return cachedRootsRef.current;
    }
    cachedRootsRef.current = next;
    return next;
  };
  const standaloneRoots = useSyncExternalStore(
    subscribe,
    getRootsSnapshot,
    getRootsSnapshot
  );

  return useMemo(
    () => ({
      nestedView: (rootName: string) =>
        target && standaloneRoots.includes(rootName)
          ? (target.root(rootName) as unknown as Editor)
          : null,
      standaloneRoots,
    }),
    [standaloneRoots, target]
  );
}

export function useEditorIndex<T>(
  index: { readonly compute?: (ctx: any, rootKey?: any) => T },
  rootKey?: any,
  options?:
    | ((next: T, previous: T) => boolean)
    | { readonly equalityFn?: (next: T, previous: T) => boolean }
): T {
  const eq =
    typeof options === 'function'
      ? options
      : (options?.equalityFn ?? Object.is);
  return useEditorSelector((ed) => ed.read.index(index, rootKey), eq);
}

type ResolveReactPluginState<P> = (
  P extends { readonly base: infer B } ? B : P
) extends {
  readonly of: (
    editor: any
  ) => import('../../core').PluginHandleAccess<
    any,
    any,
    any,
    infer TState extends object
  >;
}
  ? [TState[keyof TState]] extends [never]
    ? any
    : string extends keyof TState
      ? any
      : TState
  : any;

function isEditorLike(value: unknown): value is CoreEditor {
  return (
    typeof value === 'object' &&
    value !== null &&
    'plugin' in value &&
    typeof (value as { plugin?: unknown }).plugin === 'function' &&
    'subscribe' in value &&
    typeof (value as { subscribe?: unknown }).subscribe === 'function'
  );
}

function isPluginHandleLike(
  value: unknown
): value is { readonly key?: string; readonly name?: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    ('key' in value || 'name' in value)
  );
}

function resolveStoreEquality<T>(maybeEq: unknown): (a: T, b: T) => boolean {
  if (typeof maybeEq === 'function') {
    return maybeEq as (a: T, b: T) => boolean;
  }
  if (
    maybeEq &&
    typeof maybeEq === 'object' &&
    'equalityFn' in maybeEq &&
    typeof (maybeEq as { equalityFn?: unknown }).equalityFn === 'function'
  ) {
    return (maybeEq as { equalityFn: (a: T, b: T) => boolean }).equalityFn;
  }
  return sameValue;
}

const EMPTY_PLUGIN_STORE_STATE: Readonly<Record<string, unknown>> =
  Object.freeze({});

function subscribePluginStoreAcrossSessionSwaps(
  targetEditor: CoreEditor,
  pluginHandle: { readonly key: string },
  kind: 'store' | 'viewStore',
  pluginStore: { readonly subscribe: (cb: () => void) => () => void },
  onStoreChange: () => void
): () => void {
  let unsubStore = pluginStore.subscribe(() => onStoreChange());
  const unsubEditor = targetEditor.subscribe((commit) => {
    if (commit.sessionSwapped) {
      unsubStore();
      const refreshed = targetEditor.plugin(pluginHandle)[kind];
      unsubStore = refreshed.subscribe(() => onStoreChange());
      onStoreChange();
    }
  });
  return () => {
    unsubStore();
    unsubEditor();
  };
}

function subscribeOptionalEditor(
  editor: CoreEditor | null,
  listener: () => void
): () => void {
  return editor ? editor.subscribe(listener) : () => {};
}

function usePluginOrViewStoreImpl<T>(
  kind: 'store' | 'viewStore',
  arg0: any,
  arg1: any,
  arg2: any,
  arg3: any
): T {
  const ctxEditor = useCoreOptionalEditor();
  const isViewSelectorOnly = kind === 'viewStore' && typeof arg0 === 'function';
  const hasExplicitEditor = !isViewSelectorOnly && isEditorLike(arg0);
  const targetEditor = hasExplicitEditor ? arg0 : ctxEditor;
  const rawPlugin = isViewSelectorOnly ? null : hasExplicitEditor ? arg1 : arg0;
  const keyOrSelector = isViewSelectorOnly
    ? arg0
    : hasExplicitEditor
      ? arg2
      : arg1;
  const eqArg = isViewSelectorOnly ? arg1 : hasExplicitEditor ? arg3 : arg2;
  const eq = resolveStoreEquality<T>(eqArg);

  const pluginHandle = useMemo(() => {
    if (!rawPlugin || !isPluginHandleLike(rawPlugin)) return null;
    return {
      ...rawPlugin,
      key: rawPlugin.key ?? rawPlugin.name ?? '',
    };
  }, [rawPlugin]);

  const pluginStore =
    targetEditor && pluginHandle
      ? targetEditor.plugin(pluginHandle)[kind]
      : null;

  const cachedRef = useRef<{ initialized: boolean; value: T }>({
    initialized: false,
    value: undefined as T,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (isViewSelectorOnly) {
        if (!targetEditor) return () => {};
        const unsubView = subscribeEditorViewState(targetEditor, onStoreChange);
        const unsubDom = subscribeDomRuntime(targetEditor, onStoreChange);
        return () => {
          unsubView();
          unsubDom();
        };
      }
      if (!targetEditor || !pluginStore || !pluginHandle) return () => {};
      return subscribePluginStoreAcrossSessionSwaps(
        targetEditor,
        pluginHandle,
        kind,
        pluginStore,
        onStoreChange
      );
    },
    [isViewSelectorOnly, kind, pluginHandle, pluginStore, targetEditor]
  );

  const getSnapshot = (): T => {
    let rawState: Record<string, unknown>;
    if (isViewSelectorOnly) {
      const domState = targetEditor
        ? EDITOR_DOM_RUNTIME.get(targetEditor)
        : undefined;
      rawState = {
        authored: domState?.authored,
        composing: domState?.composing ?? false,
        focused: domState?.focused ?? false,
        readOnly: targetEditor
          ? (getEditorReadOnlyState(targetEditor) ?? false)
          : false,
        viewing: targetEditor
          ? (getEditorViewingState(targetEditor) ?? false)
          : false,
      };
    } else if (pluginStore) {
      rawState = (
        typeof pluginStore.snapshot === 'function'
          ? pluginStore.snapshot()
          : typeof pluginStore.get === 'function'
            ? pluginStore.get()
            : EMPTY_PLUGIN_STORE_STATE
      ) as Record<string, unknown>;
    } else {
      rawState = EMPTY_PLUGIN_STORE_STATE;
    }

    let next: T;
    if (typeof keyOrSelector === 'function') {
      next = keyOrSelector(rawState) as T;
    } else if (typeof keyOrSelector === 'string') {
      next = rawState[keyOrSelector] as T;
    } else {
      next = rawState as T;
    }

    if (cachedRef.current.initialized && eq(cachedRef.current.value, next)) {
      return cachedRef.current.value;
    }
    cachedRef.current = { initialized: true, value: next };
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePluginStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
  K extends keyof ResolveReactPluginState<P> & string,
>(plugin: P, key: K): ResolveReactPluginState<P>[K];
export function usePluginStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
>(plugin: P, key: string, arg: any, ...rest: any[]): any;
export function usePluginStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
  T = any,
>(
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  equalityFn?:
    | ((a: T, b: T) => boolean)
    | { readonly equalityFn?: (a: T, b: T) => boolean }
): T;
export function usePluginStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
  K extends keyof ResolveReactPluginState<P> & string,
>(
  editor: Editor,
  plugin: P,
  key: K,
  ...rest: any[]
): ResolveReactPluginState<P>[K];
export function usePluginStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
  T = any,
>(
  editor: Editor,
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  equalityFn?:
    | ((a: T, b: T) => boolean)
    | { readonly equalityFn?: (a: T, b: T) => boolean }
): T;
export function usePluginStore<T = any>(
  arg0?: any,
  arg1?: any,
  arg2?: any,
  ...rest: any[]
): T {
  return usePluginOrViewStoreImpl<T>('store', arg0, arg1, arg2, rest[0]);
}

export function useViewStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
  K extends keyof ResolveReactPluginState<P> & string,
>(plugin: P, key: K): ResolveReactPluginState<P>[K];
export function useViewStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
  T = any,
>(
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  options?: { readonly equalityFn?: (a: T, b: T) => boolean }
): T;
export function useViewStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
  K extends keyof ResolveReactPluginState<P> & string,
>(editor: Editor, plugin: P, key: K): ResolveReactPluginState<P>[K];
export function useViewStore<
  P extends {
    readonly key?: string;
    readonly name?: string;
  },
  T = any,
>(
  editor: Editor,
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  options?: { readonly equalityFn?: (a: T, b: T) => boolean }
): T;
export function useViewStore<T = any>(
  selector: (state: any) => T,
  equalityFn?: (a: T, b: T) => boolean
): T;
export function useViewStore<T = any>(
  arg0?: any,
  arg1?: any,
  arg2?: any,
  arg3?: any
): T {
  return usePluginOrViewStoreImpl<T>('viewStore', arg0, arg1, arg2, arg3);
}

export type UseStateFieldValueOptions<TValue = unknown> = Pick<
  UseEditorSelectorOptions<TValue>,
  'equalityFn'
>;

export type StateFieldSetter<TValue> = (
  value: TValue | ((previous: TValue) => TValue),
  policy?: Record<string, unknown>
) => void;

export function useStateFieldValue<T>(
  field: EditorStateField<T> | { readonly initial: () => T },
  options?: UseStateFieldValueOptions<T>
): T {
  return useEditorSelector((ed) => ed.read.getField(field), options);
}

export function useSetStateField<T>(
  field: EditorStateField<T> | { readonly initial: () => T }
): StateFieldSetter<T> {
  const editor = useCoreEditor();
  return useCallback(
    (value: T | ((previous: T) => T), _policy?: Record<string, unknown>) => {
      editor.tx((tx) => {
        const next =
          typeof value === 'function'
            ? (value as (prev: T) => T)(editor.read.getField(field))
            : value;
        tx.setField(field, next);
      });
    },
    [editor, field]
  );
}

export function useSpeculativeLane<
  T = any,
  R = SpeculativeLaneSnapshot<T> | null,
>(
  editorOrLane?: any,
  laneOrSelector?: any,
  selectorOrOptions?: (snapshot: SpeculativeLaneSnapshot<T>) => R,
  _opts?: any
): R {
  const lane =
    editorOrLane && typeof editorOrLane.snapshot === 'function'
      ? editorOrLane
      : laneOrSelector && typeof laneOrSelector.snapshot === 'function'
        ? laneOrSelector
        : null;
  const selector =
    typeof selectorOrOptions === 'function'
      ? selectorOrOptions
      : typeof laneOrSelector === 'function'
        ? laneOrSelector
        : undefined;

  const cachedRef = useRef<{ initialized: boolean; value: R }>({
    initialized: false,
    value: undefined as R,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (lane && typeof lane.subscribe === 'function') {
        return lane.subscribe(onStoreChange) as () => void;
      }
      return () => {};
    },
    [lane]
  );

  const getSnapshot = (): R => {
    const snap = (
      lane
        ? lane.snapshot()
        : {
            active: false,
            id: '',
            value: { children: [] },
          }
    ) as SpeculativeLaneSnapshot<T>;
    const next = selector
      ? selector(snap)
      : ((lane ? snap : null) as unknown as R);
    if (
      cachedRef.current.initialized &&
      sameValue(cachedRef.current.value, next)
    ) {
      return cachedRef.current.value;
    }
    cachedRef.current = { initialized: true, value: next };
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useDocumentStats() {
  return useEditorSelector((ed) => {
    const texts: string[] = [];
    for (const [node] of ed.read.nodes()) {
      if (!isElementNode(node)) texts.push(node.text);
    }
    const joined = texts.join(' ').trim();
    return {
      blocks: ed.read.blockCount(),
      characters: joined.length,
      words: joined.length === 0 ? 0 : joined.split(/\s+/u).length,
    };
  });
}

export function useDropIndicator() {
  const editor = useCoreOptionalEditor();
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(editor, onStoreChange),
    [editor]
  );
  const getSnapshot = () =>
    editor
      ? (EDITOR_DOM_RUNTIME.get(editor)?.dropIndicator ??
        DEFAULT_DROP_INDICATOR)
      : DEFAULT_DROP_INDICATOR;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useEditableClip(
  _options?: Record<string, unknown>
): (boxes: readonly DOMRectReadOnly[]) => readonly DOMRectReadOnly[] {
  return useCallback((boxes: readonly DOMRectReadOnly[]) => boxes, []);
}

function domRectToViewportRect(r: DOMRect | DOMRectReadOnly): ViewportRect {
  return {
    bottom: r.bottom,
    height: r.height,
    left: r.left,
    right: r.right,
    top: r.top,
    width: r.width,
    x: r.left,
    y: r.top,
  };
}

function buildAnchorGeometry(
  bounding: ViewportRect,
  rects: readonly ViewportRect[],
  container?: { readonly left: number; readonly top: number } | null
): AnchorGeometry {
  const relativeRect = container
    ? projectViewportRectToContainer(bounding, container)
    : bounding;
  const relativeRects = container
    ? rects.map((r) => projectViewportRectToContainer(r, container))
    : rects;
  return {
    ...bounding,
    boundingRect: bounding,
    paddingOriginTop: 0,
    rects,
    relativeRect,
    relativeRects,
    scaleX: 1,
    scaleY: 1,
    viewportRect: bounding,
    visible: bounding.width > 0 || bounding.height > 0,
  };
}

function measureElementOrRangeGeometry(
  target: HTMLElement | globalThis.Range | null | undefined,
  containerEl?: HTMLElement | null
): AnchorGeometry | null {
  if (!target || typeof target.getBoundingClientRect !== 'function') {
    return null;
  }
  const bounding = domRectToViewportRect(target.getBoundingClientRect());
  const rawRects =
    typeof target.getClientRects === 'function'
      ? Array.from(target.getClientRects(), domRectToViewportRect)
      : [bounding];
  const containerRect = containerEl?.getBoundingClientRect() ?? null;
  return buildAnchorGeometry(
    bounding,
    rawRects.length > 0 ? rawRects : [bounding],
    containerRect
  );
}

export function useRegisterAnchor(
  key: NodeKey | string
): (el: HTMLElement | null) => void {
  const editor = useCoreOptionalEditor();
  return useCallback(
    (el: HTMLElement | null) => {
      if (!editor) return;
      const runtime = getOrCreateDomRuntime(editor);
      const strKey = String(key);
      if (el) {
        runtime.anchors.set(strKey, el);
      } else {
        runtime.anchors.delete(strKey);
      }
      notifyDomRuntime(editor);
    },
    [editor, key]
  );
}

export function useAnchorGeometryFrame(
  target?: unknown,
  ..._rest: unknown[]
): AnchorGeometry | null {
  const editor = useCoreOptionalEditor();
  const [geometry, setGeometry] = useState<AnchorGeometry | null>(null);

  useEffect(() => {
    const resolveTargetEl = (): HTMLElement | null => {
      if (!target) {
        return editor
          ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ?? null)
          : null;
      }
      if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
        return target;
      }
      if (typeof target === 'string' && editor) {
        return EDITOR_DOM_RUNTIME.get(editor)?.anchors.get(target) ?? null;
      }
      if (
        typeof target === 'object' &&
        target !== null &&
        'current' in target
      ) {
        return (target as RefObject<HTMLElement | null>).current ?? null;
      }
      return null;
    };

    const measure = () => {
      const el = resolveTargetEl();
      const container = editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null)
        : null;
      const next = measureElementOrRangeGeometry(el, container);
      setGeometry((prev) => (sameValue(prev, next) ? prev : next));
    };

    measure();
    const unsubDom = subscribeDomRuntime(editor, measure);
    const unsubEditor = subscribeOptionalEditor(editor, measure);
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', measure);
      window.addEventListener('scroll', measure, true);
    }
    return () => {
      unsubDom();
      unsubEditor();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', measure);
        window.removeEventListener('scroll', measure, true);
      }
    };
  }, [editor, target]);

  return geometry;
}

export function useLineBoxAnchors(
  target?: unknown,
  ..._rest: unknown[]
): readonly AnchorGeometry[] {
  const editor = useCoreOptionalEditor();
  const [anchors, setAnchors] =
    useState<readonly AnchorGeometry[]>(EMPTY_ANCHORS);

  useEffect(() => {
    const measure = () => {
      const container = editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null)
        : null;
      const el =
        typeof HTMLElement !== 'undefined' && target instanceof HTMLElement
          ? target
          : typeof target === 'string' && editor
            ? (EDITOR_DOM_RUNTIME.get(editor)?.anchors.get(target) ?? null)
            : target && typeof target === 'object' && 'current' in target
              ? (target as RefObject<HTMLElement | null>).current
              : editor
                ? (EDITOR_DOM_RUNTIME.get(editor)?.editableElement ?? null)
                : null;
      const next = measureLineBoxAnchors(el, container);
      setAnchors((prev) => (sameValue(prev, next) ? prev : next));
    };

    measure();
    const unsubDom = subscribeDomRuntime(editor, measure);
    const unsubEditor = subscribeOptionalEditor(editor, measure);
    return () => {
      unsubDom();
      unsubEditor();
    };
  }, [editor, target]);

  return anchors;
}

export function useRangeAnchorGeometry(
  target?: RangeAnchorTarget | Record<string, unknown> | null
): AnchorGeometry | null {
  const editor = useCoreOptionalEditor();
  const [geometry, setGeometry] = useState<AnchorGeometry | null>(null);

  useEffect(() => {
    const measure = () => {
      if (!target) {
        setGeometry(null);
        return;
      }
      const container = editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null)
        : null;
      const range =
        'range' in target ? (target.range as Range | undefined) : undefined;
      const domRange =
        range && editor ? editor.api?.dom?.toDOMRange?.(range) : null;
      const next = measureElementOrRangeGeometry(domRange, container);
      setGeometry((prev) => (sameValue(prev, next) ? prev : next));
    };

    measure();
    const unsubEditor = subscribeOptionalEditor(editor, measure);
    return () => {
      unsubEditor();
    };
  }, [editor, target]);

  return geometry;
}

export function useSelectionGeometry(
  _options?: Record<string, unknown>
): AnchorGeometry | null {
  const editor = useCoreOptionalEditor();
  const [geometry, setGeometry] = useState<AnchorGeometry | null>(null);

  useEffect(() => {
    const measure = () => {
      const container = editor
        ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null)
        : null;
      const sel = editor?.read.selection();
      if (sel?.kind === 'text' && editor) {
        const domRange = editor.api?.dom?.toDOMRange?.(sel);
        if (domRange) {
          const next = measureElementOrRangeGeometry(domRange, container);
          setGeometry((prev) => (sameValue(prev, next) ? prev : next));
          return;
        }
      }
      if (typeof document !== 'undefined') {
        const domSel = document.getSelection?.();
        if (
          domSel &&
          domSel.rangeCount > 0 &&
          domSel.anchorNode &&
          domSel.focusNode
        ) {
          const detached = document.createRange();
          try {
            detached.setStart(domSel.anchorNode, domSel.anchorOffset);
            detached.setEnd(domSel.focusNode, domSel.focusOffset);
          } catch {
            try {
              detached.setStart(domSel.focusNode, domSel.focusOffset);
              detached.setEnd(domSel.anchorNode, domSel.anchorOffset);
            } catch {
              setGeometry(null);
              return;
            }
          }
          const next = measureElementOrRangeGeometry(detached, container);
          setGeometry((prev) => (sameValue(prev, next) ? prev : next));
          return;
        }
      }
      setGeometry(null);
    };

    measure();
    const unsubEditor = subscribeOptionalEditor(editor, measure);
    if (typeof document !== 'undefined') {
      document.addEventListener('selectionchange', measure);
    }
    return () => {
      unsubEditor();
      if (typeof document !== 'undefined') {
        document.removeEventListener('selectionchange', measure);
      }
    };
  }, [editor]);

  return geometry;
}

export interface TimelineSnapshotLike {
  readonly durationMs: number;
  readonly frame: number;
  readonly loop: boolean;
  readonly playing: boolean;
  readonly progress: number;
  readonly timeMs: number;
  readonly [key: string]: unknown;
}

export interface TimelineLike<
  TValues extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly evaluate: <K extends keyof TValues & string>(
    trackId: K,
    timeMs?: number
  ) => TValues[K];
  readonly getSnapshot: () => TimelineSnapshotLike;
  readonly pause: () => void;
  readonly play: () => void;
  readonly seek: (timeMs: number) => void;
  readonly setLoop: (loop: boolean) => void;
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
}

type AnyTimelineHandle = {
  readonly getSnapshot: () => TimelineSnapshotLike;
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
};

export function useTimeline<T extends AnyTimelineHandle>(
  factory: () => T,
  deps: readonly unknown[] = []
): T {
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- caller controls timeline factory dependencies
  return useMemo(factory, deps);
}
export function useTimelineFrame(
  timeline: AnyTimelineHandle,
  onFrame?: (snapshot: TimelineSnapshotLike) => void
): number {
  useEffect(() => {
    if (!onFrame) return undefined;
    return timeline.subscribe(onFrame);
  }, [timeline, onFrame]);
  return useSyncExternalStore(
    useCallback((onChange) => timeline.subscribe(() => onChange()), [timeline]),
    () => timeline.getSnapshot().frame,
    () => timeline.getSnapshot().frame
  );
}
export function useTimelineSelector<R>(
  timeline: AnyTimelineHandle,
  selector: (snapshot: TimelineSnapshotLike) => R
): R {
  const cachedRef = useRef<{ initialized: boolean; value: R }>({
    initialized: false,
    value: undefined as R,
  });
  const getSnapshot = () => {
    const next = selector(timeline.getSnapshot());
    if (
      cachedRef.current.initialized &&
      sameValue(cachedRef.current.value, next)
    ) {
      return cachedRef.current.value;
    }
    cachedRef.current = { initialized: true, value: next };
    return next;
  };
  return useSyncExternalStore(
    useCallback((onChange) => timeline.subscribe(() => onChange()), [timeline]),
    getSnapshot,
    getSnapshot
  );
}
export function useTimelineTrack<K extends string, TValue>(
  timeline: {
    readonly evaluate: (trackId: K, timeMs?: number) => TValue;
    readonly subscribe: (
      listener: (snapshot: TimelineSnapshotLike) => void
    ) => () => void;
  },
  trackId: K
): TValue {
  const cachedRef = useRef<{ initialized: boolean; value: TValue }>({
    initialized: false,
    value: undefined as TValue,
  });
  const getSnapshot = () => {
    const next = timeline.evaluate(trackId);
    if (
      cachedRef.current.initialized &&
      sameValue(cachedRef.current.value, next)
    ) {
      return cachedRef.current.value;
    }
    cachedRef.current = { initialized: true, value: next };
    return next;
  };
  return useSyncExternalStore(
    useCallback((onChange) => timeline.subscribe(() => onChange()), [timeline]),
    getSnapshot,
    getSnapshot
  );
}

export function formatShortcutLabel(
  keys: string | readonly string[],
  options?: {
    readonly platform?: 'apple' | 'other' | 'standard';
    readonly [key: string]: unknown;
  }
): string {
  const first = typeof keys === 'string' ? keys : (keys[0] ?? '');
  const apple =
    options?.platform !== undefined
      ? options.platform === 'apple'
      : usesAppleDOMHotkeys();
  return (
    ariaKeyShortcuts(first, { platform: apple ? 'apple' : 'standard' }) ?? first
  );
}

export function matchShortcut(
  keys: string | readonly string[],
  event: ShortcutEventLike
): boolean {
  return isHotkey(keys, {
    altKey: Boolean(event.altKey),
    code: event.code ?? '',
    ctrlKey: Boolean(event.ctrlKey),
    key: event.key,
    metaKey: Boolean(event.metaKey),
    shiftKey: Boolean(event.shiftKey),
  });
}

export function shouldHandleShortcut(event: ShortcutEventLike): boolean {
  return !event.defaultPrevented && !isTypingTarget(event.target);
}

export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const tag = (target as ShortcutTargetLike).tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function isInsideEditor(node: unknown): boolean {
  if (typeof Element === 'undefined' || !node || typeof node !== 'object') {
    return false;
  }
  const el =
    node instanceof Element
      ? node
      : ((node as { readonly parentElement?: Element | null }).parentElement ??
        null);
  return Boolean(el && el.closest('[data-editor-root]') !== null);
}

export function hasActiveEditorSelection(): boolean {
  if (typeof document === 'undefined') return false;
  const sel = document.getSelection?.();
  return Boolean(sel && sel.rangeCount > 0 && isInsideEditor(sel.anchorNode));
}

export function hasOpenBlockingOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  return document.querySelector('[role="dialog"][data-state="open"]') !== null;
}

export function measureLineBoxAnchors(
  target?: HTMLElement | globalThis.Range | null,
  container?: HTMLElement | null
): readonly AnchorGeometry[] {
  if (!target || typeof target.getClientRects !== 'function') {
    return EMPTY_ANCHORS;
  }
  const rects = Array.from(target.getClientRects(), domRectToViewportRect);
  if (rects.length === 0) {
    const single = measureElementOrRangeGeometry(target, container);
    return single ? [single] : EMPTY_ANCHORS;
  }
  const containerRect = container?.getBoundingClientRect() ?? null;
  return rects.map((r) => buildAnchorGeometry(r, [r], containerRect));
}

export function measureRangeAnchors(
  editorOrTargets?:
    | CoreEditor
    | Readonly<Record<string, globalThis.Range | RangeAnchorTarget | null>>
    | ReadonlyMap<string, globalThis.Range | RangeAnchorTarget | null>,
  targetsOrContainer?:
    | Readonly<Record<string, globalThis.Range | RangeAnchorTarget | null>>
    | ReadonlyMap<string, globalThis.Range | RangeAnchorTarget | null>
    | HTMLElement
    | {
        readonly container?: HTMLElement | null;
        readonly [key: string]: unknown;
      }
    | null,
  container?:
    | HTMLElement
    | {
        readonly container?: HTMLElement | null;
        readonly [key: string]: unknown;
      }
    | null
): Map<string, AnchorGeometry> {
  const result = new Map<string, AnchorGeometry>();
  if (!editorOrTargets) return result;
  const hasEditor = isEditorLike(editorOrTargets);
  const editor = hasEditor ? editorOrTargets : null;
  const targets = (hasEditor ? targetsOrContainer : editorOrTargets) as
    | Readonly<Record<string, globalThis.Range | RangeAnchorTarget | null>>
    | ReadonlyMap<string, globalThis.Range | RangeAnchorTarget | null>
    | null;
  const rawContainer = hasEditor ? container : targetsOrContainer;
  const containerEl: HTMLElement | null =
    (rawContainer &&
    typeof rawContainer === 'object' &&
    'container' in rawContainer
      ? ((rawContainer.container as HTMLElement | null | undefined) ?? null)
      : rawContainer &&
          typeof rawContainer === 'object' &&
          'getBoundingClientRect' in rawContainer
        ? (rawContainer as HTMLElement)
        : null) ??
    (editor ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null) : null);
  if (!targets || typeof targets !== 'object') return result;

  const entries =
    targets instanceof Map ? targets.entries() : Object.entries(targets);
  for (const [key, item] of entries) {
    if (!item) continue;
    if (
      typeof item === 'object' &&
      'getBoundingClientRect' in item &&
      typeof item.getBoundingClientRect === 'function'
    ) {
      const geo = measureElementOrRangeGeometry(
        item as globalThis.Range,
        containerEl
      );
      if (geo) result.set(key, geo);
    } else if (
      editor &&
      typeof item === 'object' &&
      'range' in item &&
      item.range
    ) {
      const domRange = editor.api?.dom?.toDOMRange?.(item.range);
      const geo = measureElementOrRangeGeometry(domRange, containerEl);
      if (geo) result.set(key, geo);
    }
  }
  return result;
}
function createAnchorGeometry(base: ViewportRect): AnchorGeometry {
  return {
    ...base,
    boundingRect: base,
    paddingOriginTop: 0,
    rects: [],
    relativeRect: base,
    relativeRects: [],
    scaleX: 1,
    scaleY: 1,
    viewportRect: base,
    visible: true,
  };
}

export function projectViewportRectToContainer(
  rect: {
    readonly bottom: number;
    readonly height: number;
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly width: number;
    readonly x?: number;
    readonly y?: number;
  },
  container: {
    readonly left: number;
    readonly top: number;
  }
): ViewportRect {
  const left = rect.left - container.left;
  const top = rect.top - container.top;
  return {
    bottom: rect.bottom - container.top,
    height: rect.height,
    left,
    right: rect.right - container.left,
    top,
    width: rect.width,
    x: left,
    y: top,
  };
}
export function readContainerFrame(
  el: HTMLElement | null
): AnchorGeometry | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return createAnchorGeometry({
    bottom: r.bottom,
    height: r.height,
    left: r.left,
    right: r.right,
    top: r.top,
    width: r.width,
    x: r.left,
    y: r.top,
  });
}
export function requestMeasure(cb: () => void): () => void;
export function requestMeasure<T = any>(
  editor: Editor,
  options: {
    readonly key?: unknown;
    readonly read: () => T;
    readonly write: (next: T) => void;
    readonly [key: string]: unknown;
  }
): () => void;
export function requestMeasure(
  cbOrEditor: (() => void) | Editor,
  options?: {
    readonly key?: unknown;
    readonly read?: () => unknown;
    readonly write?: (next: unknown) => void;
    readonly [key: string]: unknown;
  }
): () => void {
  const run =
    typeof cbOrEditor === 'function'
      ? cbOrEditor
      : () => {
          const measured = options?.read?.();
          options?.write?.(measured);
        };
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }
  run();
  return () => {};
}
export function resolveAnchorPoint(
  rect: {
    readonly height: number;
    readonly left: number;
    readonly top: number;
    readonly width: number;
  },
  ratioX = 0,
  ratioY = 0
): { readonly x: number; readonly y: number } {
  return {
    x: rect.left + rect.width * ratioX,
    y: rect.top + rect.height * ratioY,
  };
}
