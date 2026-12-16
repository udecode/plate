import React, {
  type ComponentType,
  type CSSProperties,
  type HTMLAttributes,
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
  isElementNode,
  type NodeKey,
  type Path,
  type Point,
  type Range,
  type TextNode,
} from '../../core';
import {
  ariaKeyShortcuts,
  isComposingKeyEvent,
  isHotkey,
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
  useEditorSelector as useCoreEditorSelector,
  useEditorValue,
  useOptionalEditor as useCoreOptionalEditor,
  usePlugin,
  usePluginState,
  useRootEditor,
  useSelection,
  type WidgetComponentProps,
} from '../../react';
import type { Timeline, TimelineSnapshot } from '../../timeline';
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
  type EditorApplicationSchema,
  getEditorRuntimeOwner,
  HistoryPlugin,
  type SpeculativeLaneSnapshot,
  type Value,
} from '../root';

export {
  bindWidget,
  type BoundWidgetConfig,
  type BasePluginInput,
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

const EDITOR_READ_ONLY = new WeakMap<CoreEditor, boolean>();
const EditorReadOnlyContext = React.createContext<boolean | undefined>(
  undefined
);

export function createEditor(
  kitOrOptions: CompiledKit | CreateEditorOptions = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: { readonly readOnly?: boolean; readonly userId?: string }
): Editor {
  if (
    typeof kitOrOptions === 'object' &&
    kitOrOptions !== null &&
    'pluginsOrdered' in kitOrOptions
  ) {
    const editor = createCoreEditor(
      kitOrOptions as CompiledKit,
      initialValue ?? [{ children: [{ text: '' }], type: 'paragraph' }],
      opts?.userId ? { userId: opts.userId } : undefined
    );
    if (opts?.readOnly !== undefined) {
      EDITOR_READ_ONLY.set(editor, opts.readOnly);
    }
    return editor as Editor;
  }
  const options = kitOrOptions;
  const kit = createKit((options.plugins ?? []) as readonly AnyPlugin[]);
  const rawInitial = options.value ??
    (typeof options.initialValue === 'function'
      ? undefined
      : options.initialValue) ?? [
      { children: [{ text: '' }], type: 'paragraph' },
    ];
  const normalizedInitial: DocumentValue | readonly Descendant[] =
    rawInitial &&
    typeof rawInitial === 'object' &&
    !Array.isArray(rawInitial) &&
    'document' in rawInitial &&
    rawInitial.document
      ? (rawInitial.document as DocumentValue)
      : (rawInitial as DocumentValue | readonly Descendant[]);
  const editor = createCoreEditor(
    kit,
    normalizedInitial,
    options.userId ? { userId: options.userId } : undefined
  );
  if (options.readOnly !== undefined) {
    EDITOR_READ_ONLY.set(editor, options.readOnly);
  }
  return editor as Editor;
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
  const base =
    typeof specOrKey === 'string'
      ? defineCorePlugin({ ...maybeSpec, key: specOrKey })
      : defineCorePlugin(specOrKey);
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
      readonly extend: (c: Record<string, unknown>) => AnyPluginHandle;
      readonly key: string;
    };
    return Object.freeze({
      ...inner,
      base: inner,
      configure: (config: ReactPluginConfigOptions) => {
        const configured = raw.configure(config);
        return Object.assign({}, configured, {
          configure: (next: ReactPluginConfigOptions) =>
            raw.configure({ ...config, ...next }),
          extend: (next: ReactPluginExtendInput<THandle>) => {
            const resolved = typeof next === 'function' ? {} : next;
            return wrap(raw.extend({ ...config, ...resolved }));
          },
        });
      },
      extend: (config: ReactPluginExtendInput<THandle>) => {
        const resolved = typeof config === 'function' ? {} : config;
        return wrap(raw.extend(resolved));
      },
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
  children,
  editor,
  readOnly,
}: EditorRootProps): ReactElement {
  return React.createElement(
    EditorReadOnlyContext.Provider,
    { value: readOnly },
    editor
      ? React.createElement(Plate, { editor }, children)
      : React.createElement(React.Fragment, null, children)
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
      | 'onDragOver'
      | 'onDragStart'
      | 'onDrop'
      | 'onFocus'
      | 'onKeyDown'
      | 'spellCheck'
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
  autoFocus,
  className,
  decorations,
  disabled,
  domSpec,
  maxActivePortals,
  onMounted,
  onSemanticClick,
  placeholder,
  readOnly,
  root,
  scrollContainer,
  spellCheck,
  viewportHeightPx,
  virtualize,
  widgets,
}: EditorContentProps): ReactElement {
  return React.createElement(PlateView, {
    attributes,
    autoFocus,
    className,
    decorations,
    domSpec,
    maxActivePortals,
    onMounted,
    onSemanticClick,
    placeholder,
    readOnly: readOnly || disabled,
    root,
    scrollContainer,
    spellCheck,
    viewportHeightPx,
    virtualize,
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
  ...props
}: EditorPreviewProps<T>): ReactElement {
  return React.createElement(
    'div',
    { ...props, className, 'data-editor-preview': 'true' },
    children
  );
}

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
    readonly externalText: (opts: {
      readonly fallback?: (children: ReactNode) => ReactNode;
      readonly [key: string]: unknown;
    }) => ReactNode;
  };
  readonly style?: CSSProperties;
}

export function EditorElement<_TElement = ElementNode, TPlugin = unknown>({
  as = 'div',
  attributes,
  children,
  className,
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

export function useCreateEditor(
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
  const selector =
    typeof selectorOrEditor === 'function'
      ? selectorOrEditor
      : (depsOrOptionsOrSelector as (editor: Editor) => T);
  const opts =
    typeof selectorOrEditor === 'function'
      ? (maybeOptions ?? depsOrOptionsOrSelector)
      : maybeOptions;
  const eq =
    typeof opts === 'function'
      ? (opts as (a: T, b: T) => boolean)
      : !Array.isArray(opts) && opts && 'equalityFn' in opts && opts.equalityFn
        ? opts.equalityFn
        : Object.is;
  return useCoreEditorSelector(selector as (ed: CoreEditor) => T, eq);
}

export function useEditorReadOnly(): boolean {
  const ctxReadOnly = React.useContext(EditorReadOnlyContext);
  const editor = useCoreEditor();
  return ctxReadOnly ?? EDITOR_READ_ONLY.get(editor) ?? false;
}

export function useEditorFocused(): boolean {
  return useState(false)[0];
}

export function useFocusedLast(): boolean {
  return useState(false)[0];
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

export function useForeignSurface(_options?: UseForeignSurfaceOptions) {
  const ref = useRef<HTMLElement | null>(null);
  return {
    attach: (node: HTMLElement | null) => {
      ref.current = node;
    },
    exit: (_direction?: string): boolean => true,
    surfaceProps: {
      contentEditable: false as const,
      'data-foreign-surface': 'true',
      onKeyDown: (_event: any) => {},
    },
  };
}

export function useGlobalHistoryShortcuts(
  _options?: UseEditorHistoryOptions
): void {
  useEffect(() => {}, [_options]);
}

export function useEditorHistory(_options?: UseEditorHistoryOptions) {
  return useMemo(
    () => ({
      canRedo: false,
      canUndo: false,
      pending: null as 'redo' | 'undo' | null,
      redo: () => false,
      undo: () => false,
    }),
    []
  );
}

export function useSelectionFragmentProp<T>(options: {
  readonly defaultValue?: T;
  readonly getProp: (node: Descendant) => T | undefined;
}): T | undefined {
  return useEditorSelector((ed) => {
    const first = ed.read.blockAt(0);
    return first
      ? (options.getProp(first) ?? options.defaultValue)
      : options.defaultValue;
  });
}

export const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function useElement<T = ElementNode>(
  _plugin?: T
): UnwrapReactElementType<T> {
  return useMemo(
    () =>
      ({
        children: [{ text: '' }],
        type: 'paragraph',
      }) as unknown as UnwrapReactElementType<T>,
    []
  );
}

export function useElementSelected(): boolean {
  return useState(false)[0];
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
  const selector =
    typeof selectorOrPlugin === 'function'
      ? selectorOrPlugin
      : maybeSelectorOrOptions;
  return selector(useElement());
}

export function usePath(): Path;
export function usePath<T>(selector: (path: Path) => T): T;
export function usePath<T = Path>(selector?: (path: Path) => T): Path | T {
  return useMemo(
    () =>
      typeof selector === 'function'
        ? selector(DEFAULT_ELEMENT_PATH)
        : DEFAULT_ELEMENT_PATH,
    [selector]
  );
}

export function useEditableRef(): RefObject<HTMLDivElement | null> {
  return useRef<HTMLDivElement | null>(null);
}

export function useEditorContainerRef(): RefObject<HTMLDivElement | null> {
  return useRef<HTMLDivElement | null>(null);
}

export function useEditorEditableElement(
  _editor?: unknown
): HTMLElement | null {
  return useState<HTMLElement | null>(null)[0];
}

export function useEditorRootElement(_editor?: unknown): HTMLElement | null {
  return useState<HTMLElement | null>(null)[0];
}

export function useEditorScrollElement(_editor?: unknown): HTMLElement | null {
  return useState<HTMLElement | null>(null)[0];
}

export function useEditorScrollElementRef(): RefObject<HTMLElement | null> {
  return useRef<HTMLElement | null>(null);
}

export function useEditorRootAreas(_editor?: unknown): EditorRootAreas {
  return useMemo(
    () => ({
      nestedView: () => null,
      standaloneRoots: [],
    }),
    []
  );
}

export function useEditorIndex<T>(
  index: { readonly compute?: (ctx: any, rootKey?: any) => T },
  rootKey?: any,
  _options?:
    | ((next: T, previous: T) => boolean)
    | { readonly equalityFn?: (next: T, previous: T) => boolean }
): T {
  return useMemo(
    () => (index.compute ? index.compute({}, rootKey) : null) as T,
    [index, rootKey]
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
  ..._rest: any[]
): T {
  const empty = useMemo<Record<string, unknown>>(() => ({}), []);
  if (typeof arg1 === 'function') {
    return arg1(empty);
  }
  if (typeof arg2 === 'function') {
    return arg2(empty);
  }
  if (typeof arg1 === 'string') {
    return empty[arg1] as T;
  }
  if (typeof arg2 === 'string') {
    return empty[arg2] as T;
  }
  return empty as T;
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
  _arg3?: any
): T {
  const empty = useMemo<Record<string, unknown>>(() => ({}), []);
  if (typeof arg0 === 'function') {
    return arg0(empty);
  }
  if (typeof arg1 === 'function') {
    return arg1(empty);
  }
  if (typeof arg2 === 'function') {
    return arg2(empty);
  }
  if (typeof arg1 === 'string') {
    return empty[arg1] as T;
  }
  if (typeof arg2 === 'string') {
    return empty[arg2] as T;
  }
  return empty as T;
}

export function useStateFieldValue<T>(field: { readonly initial: () => T }): T {
  return useMemo(() => field.initial(), [field]);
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
  return useMemo(() => {
    if (typeof selectorOrOptions === 'function') {
      return selectorOrOptions({
        active: false,
        id: '',
        value: { children: [] },
      } as SpeculativeLaneSnapshot<T>);
    }
    if (typeof laneOrSelector === 'function') {
      return laneOrSelector({
        active: false,
        id: '',
        value: { children: [] },
      } as SpeculativeLaneSnapshot<T>);
    }
    return null as R;
  }, [laneOrSelector, selectorOrOptions]);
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
  return useMemo(() => ({ active: false, edge: null as string | null }), []);
}

export function useEditableClip(
  _options?: Record<string, unknown>
): (boxes: readonly DOMRectReadOnly[]) => readonly DOMRectReadOnly[] {
  return useCallback((boxes: readonly DOMRectReadOnly[]) => boxes, []);
}

export function useAnchorGeometryFrame(
  ..._args: unknown[]
): AnchorGeometry | null {
  return useState<AnchorGeometry | null>(null)[0];
}

export function useLineBoxAnchors(
  ..._args: unknown[]
): readonly AnchorGeometry[] {
  return useMemo(() => EMPTY_ANCHORS, []);
}

export function useRangeAnchorGeometry(
  _target?: RangeAnchorTarget | Record<string, unknown> | null
): AnchorGeometry | null {
  return useState<AnchorGeometry | null>(null)[0];
}

export function useRegisterAnchor(
  _key: NodeKey | string
): (el: HTMLElement | null) => void {
  return useCallback((_el: HTMLElement | null) => {}, []);
}

export function useSelectionGeometry(
  _options?: Record<string, unknown>
): AnchorGeometry | null {
  return useState<AnchorGeometry | null>(null)[0];
}

export function useTimeline<
  TValues extends Record<string, unknown> = Record<string, unknown>,
>(
  factory: () => Timeline<TValues>,
  deps: readonly unknown[] = []
): Timeline<TValues> {
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- caller controls timeline factory dependencies
  return useMemo(factory, deps);
}
export function useTimelineFrame(
  timeline: Timeline<any>,
  onFrame?: (snapshot: TimelineSnapshot) => void
): number {
  useEffect(() => {
    if (!onFrame) return undefined;
    return timeline.subscribe(onFrame);
  }, [timeline, onFrame]);
  return timeline.getSnapshot().frame;
}
export function useTimelineSelector<TValues extends Record<string, unknown>, R>(
  timeline: Timeline<TValues>,
  selector: (snapshot: TimelineSnapshot) => R
): R {
  return useMemo(() => selector(timeline.getSnapshot()), [timeline, selector]);
}
export function useTimelineTrack<
  TValues extends Record<string, unknown>,
  K extends keyof TValues & string,
>(timeline: Timeline<TValues>, trackId: K): TValues[K] {
  return useMemo(() => timeline.evaluate(trackId), [timeline, trackId]);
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
  if (typeof Element === 'undefined' || !(node instanceof Element)) {
    return false;
  }
  return node.closest('[data-editor-root]') !== null;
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
  ..._args: any[]
): readonly AnchorGeometry[] {
  return [];
}
export function measureRangeAnchors(
  ..._args: any[]
): Map<string, AnchorGeometry> {
  return new Map();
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
