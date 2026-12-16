import React, {
  type ComponentType,
  createContext,
  createElement,
  type CSSProperties,
  Fragment,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type AnyPluginHandle,
  type CompiledKit,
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
import type {
  BasePluginInput,
  Decoration,
  DecorationSource,
  EditorApplicationSchema,
  EditorStateField,
  RootPluginSpecBase,
  SpeculativeLaneSnapshot,
  Value,
} from '../root';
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
  createEditor as createRootEditor,
  getEditorReadOnlyState,
  getEditorRuntimeOwner,
  getEditorViewingState,
  HistoryPlugin,
  normalizePluginSpecInput,
  setEditorReadOnly,
  subscribeEditorViewState,
} from '../root/base';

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
  useCoreEditor as useEditor,
  useCoreEditor as useModelEditor,
  useCoreOptionalEditor as useOptionalEditor,
  useEditorValue,
  usePlugin,
  usePluginState,
  useRootEditor,
  useSelection,
  type Value,
  type WidgetComponentProps,
};

declare module '../../core/editor-types' {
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

const NOOP = () => {};
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

export const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const useStore = <T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T
): T => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useIsomorphicLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

function assignRef<T>(ref: Ref<T> | undefined, node: T | null): void {
  if (!ref) return;
  if (typeof ref === 'function') ref(node);
  else (ref as { current: T | null }).current = node;
}

const UNITLESS_CSS = new Set('fontWeight lineHeight opacity zIndex'.split(' '));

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
  if (!editor) return NOOP;
  const { listeners } = getOrCreateDomRuntime(editor);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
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
  const isScroll = (v: string) => v === 'auto' || v === 'scroll';
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    const s = getComputedStyle(cur);
    if (isScroll(s.overflowY) || isScroll(s.overflow)) return cur;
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

export const ElementContext = createContext<ElementContextValue | null>(null);

const EditorReadOnlyContext = createContext<boolean | undefined>(undefined);

const EditorAuthoredContext = createContext<
  EditorRootProps['authored'] | undefined
>(undefined);

export function createEditor(
  kitOrOptions: CompiledKit | CreateEditorOptions = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly readOnly?: boolean;
    readonly userId?: string;
  }
): Editor {
  return createRootEditor(kitOrOptions, initialValue, opts) as Editor;
}

export interface ReactPluginConfigOptions<
  TState extends object = Record<string, unknown>,
> extends Omit<
  RootPluginSpecBase<TState>,
  'api' | 'commands' | 'initialState' | 'shortcuts' | 'slots'
> {
  readonly aboveNodes?: (ctx: Record<string, unknown>) => any;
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
  readonly decorations?: (ctx: {
    readonly editor: Editor;
    readonly refresh: () => void;
    readonly store: any;
    readonly view: any;
  }) => any;
  readonly initialState?: Partial<TState> | (() => TState);
  readonly initialViewState?: (() => any) | Record<string, unknown>;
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
  readonly render?: Record<string, unknown>;
  readonly renderAboveEditable?: ComponentType<any>;
  readonly renderBelowEditable?: ComponentType<any>;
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
  return toReactPlugin(
    defineCorePlugin(normalizePluginSpecInput(specOrKey, maybeSpec) as any)
  );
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
  const wrap = (
    inner: AnyPluginHandle,
    baseCfg?: ReactPluginConfigOptions
  ): ReactPluginHandle<THandle> => {
    const raw = inner as {
      readonly configure: (c: Record<string, unknown>) => unknown;
      readonly extend: (
        c: Record<string, unknown> | ((ctx: any) => Record<string, unknown>)
      ) => AnyPluginHandle;
      readonly key: string;
    };
    const mergeExtend = (next: any) =>
      wrap(
        raw.extend(
          baseCfg
            ? typeof next === 'function'
              ? (ctx: any) => ({ ...baseCfg, ...next(ctx) })
              : { ...baseCfg, ...next }
            : next
        )
      );
    const handle = Object.assign({}, baseCfg ? raw.configure(baseCfg) : inner, {
      base: inner,
      configure: (next: any) =>
        typeof next === 'function'
          ? mergeExtend(next)
          : wrap(inner, baseCfg ? { ...baseCfg, ...next } : next),
      extend: mergeExtend,
      name: inner.key,
    });
    return (baseCfg
      ? handle
      : Object.freeze(handle)) as unknown as ReactPluginHandle<THandle>;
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
  const cbRef = useLatestRef({ onChange, onSelectionChange, onValueChange });

  useEffect(
    () =>
      editor?.subscribe((commit) => {
        const cb = cbRef.current;
        if (commit.docChanged || commit.selectionChanged) {
          cb.onChange?.({ editor, value: editor.read.value() });
        }
        if (commit.docChanged) {
          cb.onValueChange?.({ commit, editor, value: editor.read.value() });
        }
        if (commit.selectionChanged) {
          cb.onSelectionChange?.({ editor, selection: commit.selectionAfter });
        }
      }),
    [cbRef, editor]
  );

  useEffect(() => {
    if (editor && readOnly !== undefined) setEditorReadOnly(editor, readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor) return;
    const runtime = getOrCreateDomRuntime(editor);
    if (runtime.authored !== authored) {
      runtime.authored = authored;
      notifyDomRuntime(editor);
    }
    (
      editor as Editor & {
        readonly setViewState?: (
          patch: Readonly<Record<string, unknown>>
        ) => void;
      }
    ).setViewState?.({ authored });
  }, [authored, editor]);

  return createElement(
    EditorAuthoredContext.Provider,
    { value: authored },
    createElement(
      EditorReadOnlyContext.Provider,
      { value: readOnly },
      editor
        ? createElement(Plate, { editor }, children)
        : createElement(Fragment, null, children)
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

const PLATE_VIEW_KEYS = new Set(
  'className decorations domSpec maxActivePortals onSemanticClick placeholder root spellCheck viewportHeightPx widgets'.split(
    ' '
  )
);

export function EditorContent({
  attributes,
  autoComplete,
  autoFocus,
  autoFocusOnEditable,
  disableDefaultStyles: _disableDefaultStyles,
  disabled,
  onBlur,
  onDragEnd,
  onDragOver,
  onDragStart,
  onDrop,
  onFocus,
  onKeyDown,
  onMounted,
  readOnly,
  ref,
  scrollContainer,
  style,
  virtualize,
  virtualized,
  ...rest
}: EditorContentProps): ReactElement {
  const editor = useCoreOptionalEditor();
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const mountedElRef = useRef<HTMLDivElement | null>(null);
  const [mountSeq, setMountSeq] = useState(0);

  const handlersRef = useLatestRef({
    onBlur,
    onDragEnd,
    onDragOver,
    onDragStart,
    onDrop,
    onFocus,
    onKeyDown,
    onMounted,
  });

  const { mergedAttributes, viewProps } = useMemo(() => {
    const out: Record<string, string | undefined> = { ...attributes };
    const vp: Record<string, unknown> = {};
    if (autoComplete !== undefined) out.autocomplete = autoComplete;
    for (const [k, v] of Object.entries(rest)) {
      if (PLATE_VIEW_KEYS.has(k)) {
        vp[k] = v;
        continue;
      }
      if (
        (typeof v !== 'string' &&
          typeof v !== 'number' &&
          typeof v !== 'boolean') ||
        k === 'children' ||
        k === 'dangerouslySetInnerHTML'
      ) {
        continue;
      }
      out[
        k === 'tabIndex' ? 'tabindex' : k === 'readOnly' ? 'aria-readonly' : k
      ] = String(v);
    }
    return {
      mergedAttributes: Object.keys(out).length > 0 ? out : undefined,
      viewProps: vp,
    };
  }, [attributes, autoComplete, rest]);

  const handleMounted = useCallback(
    (handle: MountedEditorHandle | null) => {
      const dom = (handle?.dom as HTMLDivElement | null) ?? null;
      mountedElRef.current = dom;
      setMountSeq((seq) => seq + 1);
      assignRef(ref, dom);
      if (editor) {
        const rt = getOrCreateDomRuntime(editor);
        rt.editableElement = dom;
        rt.rootElement = dom;
        rt.scrollElement = scrollContainer ?? findScrollContainer(dom);
        if (!dom) {
          rt.focused = false;
          rt.composing = false;
          rt.dropIndicator = DEFAULT_DROP_INDICATOR;
        } else if (browserHandleInstalled) {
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
    [editor, handlersRef, ref, scrollContainer]
  );

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el || !style) return;
    for (const [prop, val] of Object.entries(style)) {
      if (val !== undefined && val !== null) {
        (el.style as unknown as Record<string, unknown>)[prop] =
          typeof val === 'number' && !UNITLESS_CSS.has(prop)
            ? `${val}px`
            : String(val);
      }
    }
  }, [mountSeq, style]);

  useEffect(() => {
    const el = mountedElRef.current;
    if (!el) return undefined;
    const setFlag = (key: 'composing' | 'focused', val: boolean) => {
      if (!editor) return;
      getOrCreateDomRuntime(editor)[key] = val;
      if (key === 'focused' && val) setLastFocusedEditor(editor);
      notifyDomRuntime(editor);
    };
    const clearDrop = () => {
      if (!editor) return;
      const rt = getOrCreateDomRuntime(editor);
      if (rt.dropIndicator.active) {
        rt.dropIndicator = DEFAULT_DROP_INDICATOR;
        notifyDomRuntime(editor);
      }
    };
    const fwd =
      (
        key: Exclude<keyof typeof handlersRef.current, 'onMounted'>,
        before?: (ev: Event) => void
      ): EventListener =>
      (ev) => {
        before?.(ev);
        handlersRef.current[key]?.(ev as any, { editor });
      };
    const events: ReadonlyArray<readonly [string, EventListener]> = [
      ['keydown', fwd('onKeyDown')],
      ['focus', fwd('onFocus', () => setFlag('focused', true))],
      ['blur', fwd('onBlur', () => setFlag('focused', false))],
      ['compositionstart', () => setFlag('composing', true)],
      ['compositionend', () => setFlag('composing', false)],
      ['dragstart', fwd('onDragStart')],
      [
        'dragover',
        fwd('onDragOver', (ev) => {
          if (!editor) return;
          const r = el.getBoundingClientRect();
          const edge =
            (ev as DragEvent).clientY < r.top + r.height / 2 ? 'top' : 'bottom';
          const rt = getOrCreateDomRuntime(editor);
          if (!rt.dropIndicator.active || rt.dropIndicator.edge !== edge) {
            rt.dropIndicator = { active: true, edge };
            notifyDomRuntime(editor);
          }
        }),
      ],
      ['dragleave', clearDrop],
      ['dragend', fwd('onDragEnd', clearDrop)],
      ['drop', fwd('onDrop', clearDrop)],
    ];
    for (const [name, fn] of events) el.addEventListener(name, fn);
    return () => {
      for (const [name, fn] of events) el.removeEventListener(name, fn);
    };
  }, [editor, handlersRef, mountSeq]);

  return React.createElement(PlateView, {
    ...viewProps,
    attributes: mergedAttributes,
    autoFocus: autoFocus ?? autoFocusOnEditable,
    onMounted: handleMounted,
    readOnly: Boolean(readOnly ?? disabled ?? ctxReadOnly),
    scrollContainer,
    virtualize: virtualize ?? virtualized,
  });
}

export function EditorContainer({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>): ReactElement {
  return createElement(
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
  const base = { ...props, className, 'data-editor-preview': 'true' };
  if (children !== undefined) return createElement('div', base, children);
  const source = (editor ?? value ?? docProp) as
    | CoreEditor
    | DocumentValue
    | readonly Descendant[]
    | undefined;
  return createElement('div', {
    ...base,
    dangerouslySetInnerHTML: { __html: source ? serializeToHtml(source) : '' },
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
  const rendered = createElement(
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
  const nodeKey =
    typeof editor?.read?.key === 'function' ? editor.read.key(element) : null;
  return createElement(
    ElementContext.Provider,
    { value: { element, nodeKey, path: path ?? DEFAULT_ELEMENT_PATH } },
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
  return createElement(as, { ...attributes, className, style }, children);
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
  return createElement('span', { ...attributes, className }, children);
}

const renderNodeSelectionOverlay = (
  attr: string,
  className?: string
): ReactElement =>
  createElement('div', { 'aria-hidden': 'true', className, [attr]: 'true' });

export function NodeSelectionHighlight({
  className,
}: {
  readonly className?: string;
}): ReactElement {
  return renderNodeSelectionOverlay('data-node-selection-highlight', className);
}

export function NodeSelectionDrag({
  className,
}: {
  readonly className?: string;
}): ReactElement {
  return renderNodeSelectionOverlay('data-node-selection-drag', className);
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

export interface UseEditorSelectorOptions<T> {
  readonly dependsOn?:
    | string
    | ReadonlyArray<string | Record<string, unknown>>
    | Record<string, unknown>;
  readonly equalityFn?: (a: T, b: T) => boolean;
  readonly [key: string]: unknown;
}

function useCachedExternalStore<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  read: () => T,
  eq: (a: T, b: T) => boolean = sameValue,
  scopeKey?: unknown
): T {
  const cachedRef = useRef<{
    initialized: boolean;
    scopeKey?: unknown;
    value: T;
  }>({ initialized: false, value: undefined as T });
  return useStore(subscribe, () => {
    const next = read();
    const cur = cachedRef.current;
    if (cur.initialized && cur.scopeKey === scopeKey && eq(cur.value, next)) {
      return cur.value;
    }
    cachedRef.current = { initialized: true, scopeKey, value: next };
    return next;
  });
}

function useDomRuntimeValue<T>(
  editor: CoreEditor | null,
  pick: (ed: CoreEditor | null, rt: EditorDomRuntimeState | undefined) => T
): T {
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(editor, onStoreChange),
    [editor]
  );
  return useStore(subscribe, () =>
    pick(editor, editor ? EDITOR_DOM_RUNTIME.get(editor) : undefined)
  );
}

const useEditorSub = (editor: CoreEditor | null) =>
  useCallback(
    (onStoreChange: () => void) =>
      subscribeOptionalEditor(editor, onStoreChange),
    [editor]
  );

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
  return useCachedExternalStore(
    useEditorSub(targetEditor),
    () => selector(targetEditor),
    resolveStoreEquality<T>(Array.isArray(opts) ? undefined : opts),
    targetEditor
  );
}

export function useEditorReadOnly(): boolean {
  const ctxReadOnly = useContext(EditorReadOnlyContext);
  const editor = useCoreEditor();
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      subscribeEditorViewState(editor, onStoreChange),
    [editor]
  );
  return useStore(
    subscribe,
    () => ctxReadOnly ?? getEditorReadOnlyState(editor) ?? false
  );
}

const useDomRuntimeBool = (
  flag: 'composing' | 'focused',
  apiMethod: 'isComposing' | 'isFocused'
): boolean =>
  useDomRuntimeValue(useCoreOptionalEditor(), (ed, rt) =>
    ed
      ? rt?.editableElement
        ? rt[flag]
        : Boolean(ed.api?.dom?.[apiMethod]?.())
      : false
  );

export function useEditorFocused(): boolean {
  return useDomRuntimeBool('focused', 'isFocused');
}

export function useFocusedLast(): boolean {
  const editor = useCoreOptionalEditor();
  return useStore(subscribeLastFocused, () =>
    Boolean(editor && lastFocusedEditorRef === editor)
  );
}

export function useEditorComposing(): boolean {
  return useDomRuntimeBool('composing', 'isComposing');
}

export function useComposedRef<T>(
  ...refs: Array<Ref<T> | undefined>
): (node: T | null) => void {
  return useCallback(
    (node: T | null) => {
      for (const ref of refs) assignRef(ref, node);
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

const FOREIGN_KEY_DIRS: Readonly<Record<string, string>> = {
  ArrowDown: 'forward',
  ArrowLeft: 'backward',
  ArrowRight: 'forward',
  ArrowUp: 'backward',
};

export function useForeignSurface(options?: UseForeignSurfaceOptions) {
  const editor = useCoreOptionalEditor();
  const ref = useRef<HTMLElement | null>(null);
  const [focused, setFocused] = useState(false);
  const optionsRef = useLatestRef(options);

  const setSurfaceFocus = useCallback(
    (next: boolean) => {
      setFocused(next);
      optionsRef.current?.onFocusChange?.(next);
    },
    [optionsRef]
  );

  const exit = useCallback(
    (direction = 'forward'): boolean => {
      setSurfaceFocus(false);
      if (optionsRef.current?.onExit?.(direction) === false) return false;
      if (editor) {
        const editable =
          EDITOR_DOM_RUNTIME.get(editor)?.editableElement ??
          editor.api?.dom?.editable?.();
        if (typeof editable?.focus === 'function') editable.focus();
        else editor.api?.dom?.focus?.();
      }
      return true;
    },
    [editor, optionsRef, setSurfaceFocus]
  );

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
        onBlur: () => setSurfaceFocus(false),
        onFocus: () => setSurfaceFocus(true),
        onKeyDown: (event: {
          readonly key?: string;
          readonly preventDefault?: () => void;
          readonly stopPropagation?: () => void;
        }) => {
          if (event.key === 'Escape') {
            // native-override: Escape exits a foreign surface and returns focus to the owning editor
            event.preventDefault?.();
            event.stopPropagation?.();
            exit('escape');
          } else if (event.key && event.key in FOREIGN_KEY_DIRS) {
            exit(FOREIGN_KEY_DIRS[event.key]);
          }
        },
      },
    }),
    [exit, focused, setSurfaceFocus]
  );
}

function getEditorHistoryPort(editor: CoreEditor | null) {
  const api = editor?.api?.history;
  if (typeof api?.undo === 'function' && typeof api?.redo === 'function') {
    return api as {
      readonly canRedo?: () => boolean;
      readonly canUndo?: () => boolean;
      readonly redo: () => boolean;
      readonly undo: () => boolean;
    };
  }
  return editor?.getPort(HistoryReplayPort) ?? null;
}

export function useGlobalHistoryShortcuts(
  options?: UseEditorHistoryOptions
): void {
  const editor = useCoreOptionalEditor();
  const optionsRef = useLatestRef(options);

  useEffect(() => {
    if (
      options?.enabled === false ||
      !editor ||
      typeof document === 'undefined'
    ) {
      return undefined;
    }
    const target: EventTarget = options?.scope?.current ?? document;
    const handleKeyDown = (rawEvent: Event) => {
      const event = rawEvent as KeyboardEvent;
      if (!shouldHandleShortcut(event) || hasOpenBlockingOverlay()) return;
      const isRedo =
        matchShortcut('Mod+Shift+z', event) || matchShortcut('Mod+y', event);
      if (!isRedo && !matchShortcut('Mod+z', event)) return;
      const port = getEditorHistoryPort(editor);
      if (!port) return;
      const direction: 'redo' | 'undo' = isRedo ? 'redo' : 'undo';
      if (!(isRedo ? (port.canRedo?.() ?? true) : (port.canUndo?.() ?? true))) {
        return;
      }
      // native-override: route Mod+Z/Mod+Shift+Z to editor history instead of native input undo
      event.preventDefault();
      if (port[direction]()) optionsRef.current?.onReplay?.({ direction });
    };
    target.addEventListener('keydown', handleKeyDown);
    return () => target.removeEventListener('keydown', handleKeyDown);
  }, [editor, options?.enabled, options?.scope, optionsRef]);
}

export function useEditorHistory(options?: UseEditorHistoryOptions) {
  const editor = useCoreOptionalEditor();
  const optionsRef = useLatestRef(options);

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

  const [undo, redo] = useMemo(() => {
    const run = (direction: 'redo' | 'undo'): boolean => {
      const ok = Boolean(getEditorHistoryPort(editor)?.[direction]());
      if (ok) optionsRef.current?.onReplay?.({ direction });
      return ok;
    };
    return [() => run('undo'), () => run('redo')] as const;
  }, [editor, optionsRef]);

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
      let matched = false;
      let shared: T | undefined;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i += 1) {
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
    return (first && options.getProp(first)) ?? options.defaultValue;
  });
}

const FALLBACK_ELEMENT: ElementNode = Object.freeze({
  children: Object.freeze([{ text: '' }]),
  type: 'paragraph',
});

export function useElement<T = ElementNode>(
  _plugin?: T
): UnwrapReactElementType<T> {
  return (useContext(ElementContext)?.element ??
    FALLBACK_ELEMENT) as unknown as UnwrapReactElementType<T>;
}

function isPathCoveredBySelection(
  path: Path,
  sel: import('../../core').Selection | null
): boolean {
  if (!sel) return false;
  if (sel.kind === 'node') return sel.paths.some((p) => pathEquals(p, path));
  if (sel.kind === 'text') {
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const startPath = cmp <= 0 ? sel.anchor.path : sel.focus.path;
    const endPath = cmp <= 0 ? sel.focus.path : sel.anchor.path;
    return (
      pathCompare(startPath.slice(0, path.length), path) <= 0 &&
      pathCompare(path, endPath.slice(0, path.length)) <= 0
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
  const path = useContext(ElementContext)?.path ?? null;
  const editor = useCoreOptionalEditor();
  return useStore(useEditorSub(editor), () =>
    Boolean(
      editor && path && isPathCoveredBySelection(path, editor.read.selection())
    )
  );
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
  const livePath = useContext(ElementContext)?.path ?? DEFAULT_ELEMENT_PATH;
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
  const ctx = useContext(ElementContext);
  const nodeKey = ctx?.nodeKey ?? null;
  const targetElement = element ?? ctx?.element;

  return useMemo(() => {
    if (!targetElement) {
      throw new Error(
        '`useChildRoot` must receive an element or be used inside an element renderer.'
      );
    }
    const rawChildRoots = targetElement.childRoots;
    const childRoots = isObj(rawChildRoots) ? rawChildRoots : null;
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
      if (
        !target ||
        target.closest(
          'button, input, textarea, select, a, [role="button"], [data-foreign-surface]'
        )
      ) {
        return;
      }
      const editable = event.currentTarget.querySelector<HTMLElement>(
        root ? `[data-editor-root="${root}"]` : '[data-editor-root]'
      );
      if (editable && !editable.contains(target)) {
        editable.focus();
        if (editor) setLastFocusedEditor(editor);
      }
    },
    [disabled, editor, root]
  );

  return useMemo(
    () => ({
      props: {
        ...(root ? { 'data-editor-root-chrome': root } : {}),
        onMouseDownCapture,
        onMouseMoveCapture: NOOP,
        onMouseUpCapture: NOOP,
      },
      root,
    }),
    [onMouseDownCapture, root]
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
  return isObj(explicit) && 'read' in explicit && 'subscribe' in explicit
    ? (explicit as unknown as CoreEditor)
    : ctxEditor;
}

const useDomElement = (
  explicitEditor: unknown,
  prop: 'editableElement' | 'rootElement' | 'scrollElement',
  apiMethod?: 'editable' | 'root'
): HTMLElement | null =>
  useDomRuntimeValue(
    resolveOptionalTargetEditor(explicitEditor, useCoreOptionalEditor()),
    (ed, rt) =>
      ed
        ? (rt?.[prop] ??
          (apiMethod ? ed.api?.dom?.[apiMethod]?.() : null) ??
          null)
        : null
  );

export function useEditorEditableElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'editableElement', 'editable');
}

export function useEditorRootElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'rootElement', 'root');
}

export function useEditorScrollElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'scrollElement');
}

export function useEditorScrollElementRef(): RefObject<HTMLElement | null> {
  return useRef<HTMLElement | null>(null);
}

export function useEditorRootAreas(explicitEditor?: unknown): EditorRootAreas {
  const target = resolveOptionalTargetEditor(
    explicitEditor,
    useCoreOptionalEditor()
  );
  const standaloneRoots = useCachedExternalStore<readonly string[]>(
    useEditorSub(target),
    () => (target ? target.read.roots().map((r) => r.root) : []),
    (a, b) => a.length === b.length && a.every((v, i) => v === b[i]),
    target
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
  return useEditorSelector(
    (ed) => ed.read.index(index, rootKey),
    typeof options === 'function' ? options : (options?.equalityFn ?? Object.is)
  );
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
    isObj(value) &&
    typeof value.plugin === 'function' &&
    typeof value.subscribe === 'function'
  );
}

function isPluginHandleLike(
  value: unknown
): value is { readonly key?: string; readonly name?: string } {
  return isObj(value) && ('key' in value || 'name' in value);
}

function resolveStoreEquality<T>(maybeEq: unknown): (a: T, b: T) => boolean {
  if (typeof maybeEq === 'function') return maybeEq as (a: T, b: T) => boolean;
  if (isObj(maybeEq) && typeof maybeEq.equalityFn === 'function') {
    return maybeEq.equalityFn as (a: T, b: T) => boolean;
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
  const notify = () => onStoreChange();
  let unsubStore = pluginStore.subscribe(notify);
  const unsubEditor = targetEditor.subscribe((commit) => {
    if (commit.sessionSwapped) {
      unsubStore();
      unsubStore = targetEditor.plugin(pluginHandle)[kind].subscribe(notify);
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
  return editor ? editor.subscribe(listener) : NOOP;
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
  const eq = resolveStoreEquality<T>(
    isViewSelectorOnly ? arg1 : hasExplicitEditor ? arg3 : arg2
  );

  const pluginHandle = useMemo(
    () =>
      isPluginHandleLike(rawPlugin)
        ? { ...rawPlugin, key: rawPlugin.key ?? rawPlugin.name ?? '' }
        : null,
    [rawPlugin]
  );

  const pluginStore =
    targetEditor && pluginHandle
      ? targetEditor.plugin(pluginHandle)[kind]
      : null;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (isViewSelectorOnly) {
        if (!targetEditor) return NOOP;
        const unsubView = subscribeEditorViewState(targetEditor, onStoreChange);
        const unsubDom = subscribeDomRuntime(targetEditor, onStoreChange);
        return () => {
          unsubView();
          unsubDom();
        };
      }
      if (!targetEditor || !pluginStore || !pluginHandle) return NOOP;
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

  return useCachedExternalStore(
    subscribe,
    (): T => {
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
      } else {
        rawState = (
          typeof pluginStore?.snapshot === 'function'
            ? pluginStore.snapshot()
            : typeof pluginStore?.get === 'function'
              ? pluginStore.get()
              : EMPTY_PLUGIN_STORE_STATE
        ) as Record<string, unknown>;
      }
      return (
        typeof keyOrSelector === 'function'
          ? keyOrSelector(rawState)
          : typeof keyOrSelector === 'string'
            ? rawState[keyOrSelector]
            : rawState
      ) as T;
    },
    eq
  );
}

type StorePluginRef = { readonly key?: string; readonly name?: string };
type StoreEqOption<T> =
  | ((a: T, b: T) => boolean)
  | { readonly equalityFn?: (a: T, b: T) => boolean };

export function usePluginStore<
  P extends StorePluginRef,
  K extends keyof ResolveReactPluginState<P> & string,
>(plugin: P, key: K): ResolveReactPluginState<P>[K];
export function usePluginStore<P extends StorePluginRef>(
  plugin: P,
  key: string,
  arg: any,
  ...rest: any[]
): any;
export function usePluginStore<P extends StorePluginRef, T = any>(
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  equalityFn?: StoreEqOption<T>
): T;
export function usePluginStore<
  P extends StorePluginRef,
  K extends keyof ResolveReactPluginState<P> & string,
>(
  editor: Editor,
  plugin: P,
  key: K,
  ...rest: any[]
): ResolveReactPluginState<P>[K];
export function usePluginStore<P extends StorePluginRef, T = any>(
  editor: Editor,
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  equalityFn?: StoreEqOption<T>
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
  P extends StorePluginRef,
  K extends keyof ResolveReactPluginState<P> & string,
>(plugin: P, key: K): ResolveReactPluginState<P>[K];
export function useViewStore<P extends StorePluginRef, T = any>(
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  options?: { readonly equalityFn?: (a: T, b: T) => boolean }
): T;
export function useViewStore<
  P extends StorePluginRef,
  K extends keyof ResolveReactPluginState<P> & string,
>(editor: Editor, plugin: P, key: K): ResolveReactPluginState<P>[K];
export function useViewStore<P extends StorePluginRef, T = any>(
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

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      typeof lane?.subscribe === 'function'
        ? (lane.subscribe(onStoreChange) as () => void)
        : NOOP,
    [lane]
  );
  return useCachedExternalStore(subscribe, (): R => {
    const snap = (
      lane
        ? lane.snapshot()
        : { active: false, id: '', value: { children: [] } }
    ) as SpeculativeLaneSnapshot<T>;
    return selector ? selector(snap) : ((lane ? snap : null) as unknown as R);
  });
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
  return useDomRuntimeValue(
    useCoreOptionalEditor(),
    (_ed, rt) => rt?.dropIndicator ?? DEFAULT_DROP_INDICATOR
  );
}

export function useEditableClip(
  _options?: Record<string, unknown>
): (boxes: readonly DOMRectReadOnly[]) => readonly DOMRectReadOnly[] {
  return useCallback((boxes: readonly DOMRectReadOnly[]) => boxes, []);
}

const ZERO_ORIGIN = { left: 0, top: 0 } as const;
const domRectToViewportRect = (r: DOMRect | DOMRectReadOnly): ViewportRect =>
  projectViewportRectToContainer(r, ZERO_ORIGIN);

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

function resolveAnchorEl(
  target: unknown,
  editor: CoreEditor | null
): HTMLElement | null {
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
  if (typeof target === 'object' && 'current' in target) {
    return (target as RefObject<HTMLElement | null>).current ?? null;
  }
  return null;
}

const LISTEN_DOM = 1;
const LISTEN_WINDOW = 2;
const LISTEN_SELECTION = 4;

function useMeasuredGeometry<T>(
  initial: T,
  editor: CoreEditor | null,
  read: (container: HTMLElement | null) => T,
  deps: readonly unknown[],
  flags = 0
): T {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    const measure = () => {
      const next = read(
        editor ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null) : null
      );
      setValue((prev) => (sameValue(prev, next) ? prev : next));
    };
    measure();
    const unsubEditor = subscribeOptionalEditor(editor, measure);
    const unsubDom =
      flags & LISTEN_DOM ? subscribeDomRuntime(editor, measure) : undefined;
    const domEvents: Array<readonly [EventTarget, string, boolean?]> = [];
    if (flags & LISTEN_WINDOW && typeof window !== 'undefined') {
      domEvents.push([window, 'resize'], [window, 'scroll', true]);
    }
    if (flags & LISTEN_SELECTION && typeof document !== 'undefined') {
      domEvents.push([document, 'selectionchange']);
    }
    for (const [t, ev, cap] of domEvents) t.addEventListener(ev, measure, cap);
    return () => {
      unsubDom?.();
      unsubEditor();
      for (const [t, ev, cap] of domEvents) {
        t.removeEventListener(ev, measure, cap);
      }
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- caller passes explicit deps
  }, deps);
  return value;
}

export function useAnchorGeometryFrame(
  target?: unknown,
  ..._rest: unknown[]
): AnchorGeometry | null {
  const editor = useCoreOptionalEditor();
  return useMeasuredGeometry<AnchorGeometry | null>(
    null,
    editor,
    (container) =>
      measureElementOrRangeGeometry(resolveAnchorEl(target, editor), container),
    [editor, target],
    LISTEN_DOM | LISTEN_WINDOW
  );
}

export function useLineBoxAnchors(
  target?: unknown,
  ..._rest: unknown[]
): readonly AnchorGeometry[] {
  const editor = useCoreOptionalEditor();
  return useMeasuredGeometry<readonly AnchorGeometry[]>(
    EMPTY_ANCHORS,
    editor,
    (container) =>
      measureLineBoxAnchors(resolveAnchorEl(target, editor), container),
    [editor, target],
    LISTEN_DOM
  );
}

export function useRangeAnchorGeometry(
  target?: RangeAnchorTarget | Record<string, unknown> | null
): AnchorGeometry | null {
  const editor = useCoreOptionalEditor();
  return useMeasuredGeometry<AnchorGeometry | null>(
    null,
    editor,
    (container) => {
      const range =
        target && 'range' in target
          ? (target.range as Range | undefined)
          : undefined;
      return measureElementOrRangeGeometry(
        range && editor ? editor.api?.dom?.toDOMRange?.(range) : null,
        container
      );
    },
    [editor, target]
  );
}

export function useSelectionGeometry(
  _options?: Record<string, unknown>
): AnchorGeometry | null {
  const editor = useCoreOptionalEditor();
  return useMeasuredGeometry<AnchorGeometry | null>(
    null,
    editor,
    (container) => {
      const sel = editor?.read.selection();
      if (sel?.kind === 'text' && editor) {
        const domRange = editor.api?.dom?.toDOMRange?.(sel);
        if (domRange) return measureElementOrRangeGeometry(domRange, container);
      }
      const domSel =
        typeof document !== 'undefined' ? document.getSelection?.() : null;
      if (
        domSel &&
        domSel.rangeCount > 0 &&
        domSel.anchorNode &&
        domSel.focusNode
      ) {
        const detached = document.createRange();
        const trySet = (a: Node, ao: number, b: Node, bo: number) => {
          try {
            detached.setStart(a, ao);
            detached.setEnd(b, bo);
            return true;
          } catch {
            return false;
          }
        };
        if (
          trySet(
            domSel.anchorNode,
            domSel.anchorOffset,
            domSel.focusNode,
            domSel.focusOffset
          ) ||
          trySet(
            domSel.focusNode,
            domSel.focusOffset,
            domSel.anchorNode,
            domSel.anchorOffset
          )
        ) {
          return measureElementOrRangeGeometry(detached, container);
        }
      }
      return null;
    },
    [editor],
    LISTEN_SELECTION
  );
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

const useTimelineSub = (timeline: {
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
}) =>
  useCallback(
    (onChange: () => void) => timeline.subscribe(() => onChange()),
    [timeline]
  );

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
  useEffect(
    () => (onFrame ? timeline.subscribe(onFrame) : undefined),
    [timeline, onFrame]
  );
  return useStore(useTimelineSub(timeline), () => timeline.getSnapshot().frame);
}
export function useTimelineSelector<R>(
  timeline: AnyTimelineHandle,
  selector: (snapshot: TimelineSnapshotLike) => R
): R {
  return useCachedExternalStore(useTimelineSub(timeline), () =>
    selector(timeline.getSnapshot())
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
  return useCachedExternalStore(useTimelineSub(timeline), () =>
    timeline.evaluate(trackId)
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
  if (!isObj(target)) return false;
  const tag = (target as ShortcutTargetLike).tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function isInsideEditor(node: unknown): boolean {
  if (typeof Element === 'undefined' || !isObj(node)) return false;
  const el =
    node instanceof Element
      ? node
      : ((node as { readonly parentElement?: Element | null }).parentElement ??
        null);
  return Boolean(el?.closest('[data-editor-root]'));
}

export function hasActiveEditorSelection(): boolean {
  const sel =
    typeof document !== 'undefined' ? document.getSelection?.() : null;
  return Boolean(sel && sel.rangeCount > 0 && isInsideEditor(sel.anchorNode));
}

export function hasOpenBlockingOverlay(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.querySelector('[role="dialog"][data-state="open"]') !== null
  );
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
  const targets = hasEditor ? targetsOrContainer : editorOrTargets;
  if (!isObj(targets)) return result;
  const rawContainer = hasEditor ? container : targetsOrContainer;
  const containerEl =
    (isObj(rawContainer)
      ? 'container' in rawContainer
        ? ((rawContainer.container as HTMLElement | null | undefined) ?? null)
        : 'getBoundingClientRect' in rawContainer
          ? (rawContainer as unknown as HTMLElement)
          : null
      : null) ??
    (editor ? (EDITOR_DOM_RUNTIME.get(editor)?.rootElement ?? null) : null);

  for (const [key, item] of targets instanceof Map
    ? targets.entries()
    : Object.entries(targets)) {
    if (!isObj(item)) continue;
    const target =
      typeof item.getBoundingClientRect === 'function'
        ? (item as unknown as globalThis.Range)
        : editor && item.range
          ? editor.api?.dom?.toDOMRange?.(item.range)
          : null;
    const geo = measureElementOrRangeGeometry(target, containerEl);
    if (geo) result.set(key, geo);
  }
  return result;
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
  return el
    ? {
        ...buildAnchorGeometry(
          domRectToViewportRect(el.getBoundingClientRect()),
          [],
          null
        ),
        visible: true,
      }
    : null;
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
      : () => options?.write?.(options?.read?.());
  if (typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  }
  run();
  return NOOP;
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
