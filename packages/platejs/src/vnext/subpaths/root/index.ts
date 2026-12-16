import { projectAuthoredDocument } from '../../authored';
import {
  type CapabilitySlot,
  captureTextQuoteAnchorInNodes,
  cloneValue,
  type Commit,
  createEditor as _createCoreEditor,
  createKit as _createCoreKit,
  definePlugin as _defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getPlainText,
  HOOK_ON_COMMIT,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  type Point,
  type Range,
  relocateTextQuoteAnchorInNodes,
  setEditorViewState,
  type Step,
  type TextNode,
  type TextQuoteAnchor,
  withEditorReadOnlyGuard,
} from '../../core';
import { sanitizeInterchangeUrl } from '../../interchange';
import {
  defineLens as _defineLens,
  type EditorLens as _EditorLens,
} from '../../lens';

export * from '../../core';
export {
  type Descendant as Node,
  type Editor as EditorRuntimeCarrier,
  type EditorCanTransaction as CanTransaction,
  type ElementNode as Ancestor,
  type ElementNode as Element,
  type ElementNode as ReadElement,
  type TextNode as Text,
} from '../../core';
export * from '../../core/sensitivity';
export {
  BlockquotePlugin,
  BlockquotePlugin as BaseBlockquotePlugin,
  BoldPlugin,
  BoldPlugin as BaseBoldPlugin,
  CodeBlockPlugin,
  CodeBlockPlugin as BaseCodeBlockPlugin,
  CodePlugin,
  CodePlugin as BaseCodePlugin,
  HeadingPlugin,
  HeadingPlugin as BaseHeadingPlugin,
  HighlightPlugin,
  HighlightPlugin as BaseHighlightPlugin,
  HorizontalRulePlugin,
  HorizontalRulePlugin as BaseHorizontalRulePlugin,
  ItalicPlugin,
  ItalicPlugin as BaseItalicPlugin,
  type LinkElement,
  LinkPlugin,
  LinkPlugin as BaseLinkPlugin,
  ParagraphPlugin,
  ParagraphPlugin as BaseParagraphPlugin,
  StrikethroughPlugin,
  StrikethroughPlugin as BaseStrikethroughPlugin,
  UnderlinePlugin,
  UnderlinePlugin as BaseUnderlinePlugin,
} from '../../features/basic';
export { HistoryPlugin } from '../../history';
export { HtmlPlugin } from '../../html';

export function createEditor(
  kitOrOptions: any = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly readOnly?: boolean;
    readonly userId?: string;
  }
): Editor {
  const { createEditor: createCore, createKit: buildKit } = _coreRuntime;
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
    const editor = createCore(
      kitOrOptions,
      initialValue ?? [{ children: [{ text: '' }], type: 'paragraph' }],
      coreOpts
    );
    if (opts?.readOnly !== undefined) {
      setEditorReadOnly(editor, opts.readOnly);
    }
    return editor;
  }
  const options = (kitOrOptions ?? {}) as {
    readonly id?: string;
    readonly initialValue?:
      | DocumentValue
      | readonly Descendant[]
      | ((ctx: { readonly editor: Editor }) => unknown);
    readonly plugins?: ReadonlyArray<import('../../core').AnyPlugin>;
    readonly readOnly?: boolean;
    readonly userId?: string;
    readonly value?: DocumentValue | readonly Descendant[];
  };
  const kit = buildKit(options.plugins ?? []);
  const coreOpts =
    options.id || options.userId
      ? {
          ...(options.id ? { id: options.id } : {}),
          ...(options.userId ? { userId: options.userId } : {}),
        }
      : undefined;
  const hasFnInit =
    options.value === undefined && typeof options.initialValue === 'function';
  const staticInit = options.value ??
    (hasFnInit ? undefined : options.initialValue) ?? [
      { children: [{ text: '' }], type: 'paragraph' },
    ];
  const editor = createCore(
    kit,
    staticInit as DocumentValue | readonly Descendant[],
    coreOpts
  );
  if (hasFnInit && typeof options.initialValue === 'function') {
    const computed = options.initialValue({ editor });
    if (computed !== undefined && computed !== null) {
      const normalized =
        typeof computed === 'object' &&
        !Array.isArray(computed) &&
        'document' in computed &&
        (computed as { document?: unknown }).document
          ? (computed as { document: DocumentValue }).document
          : (computed as DocumentValue | readonly Descendant[]);
      editor.tx(
        (t) => {
          t.value.replace(normalized);
        },
        { origin: 'editor:init', save: false }
      );
    }
  }
  if (options.readOnly !== undefined) {
    setEditorReadOnly(editor, options.readOnly);
  }
  return editor;
}

export interface RootPluginCodecSpec {
  readonly decode?: (ctx: any) => any;
  readonly encode?: (ctx: any) => any;
  readonly match?:
    | ((node: any, ctx?: any) => boolean)
    | ReadonlyArray<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

export interface RootPluginFormatMap {
  readonly docx?: RootPluginCodecSpec;
  readonly element?: any;
  readonly html?: RootPluginCodecSpec & {
    readonly prepareDocument?: (ctx: {
      readonly document: {
        readonly querySelectorAll: <T = import('../../core').DOMElementLike>(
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
  };
  readonly leaf?: any;
  readonly markdown?: RootPluginCodecSpec;
  readonly plainText?: {
    readonly encode?: (ctx: {
      readonly document: DocumentValue;
      readonly node: any;
      readonly parent: any;
      readonly path: Path;
      readonly pluginState: any;
      readonly root: string;
    }) => any;
    readonly [key: string]: unknown;
  };
  readonly version?: number;
  readonly [key: string]: unknown;
}

export interface RootPluginRuleEntry {
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../../core').Transaction;
  }) => void;
  readonly corrections?: readonly RootPluginRuleEntry[];
  readonly event?: string;
  readonly [key: string]: unknown;
}

export interface RootPluginSpecInput<
  TState extends object = Record<string, unknown>,
> {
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
    readonly state: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly viewStore: any;
  }) => Record<string, unknown>;
  readonly commands?: (ctx: {
    readonly api: any;
    readonly around: (
      cmd: any,
      fn: (c: {
        readonly editor: Editor;
        readonly next: ((...args: any[]) => any) & {
          readonly after: (...args: any[]) => any;
          readonly [key: string]: unknown;
        };
        readonly state: {
          readonly nodes: import('../../core').ReadNodesHelper;
          readonly selection: any;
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
    readonly state: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly viewStore: any;
  }) => Record<string, unknown> | readonly any[];
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../../core').Transaction;
  }) => void;
  readonly corrections?: readonly RootPluginRuleEntry[];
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
  readonly docx?: RootPluginCodecSpec;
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
  readonly encode?: (ctx: Record<string, unknown>) => any;
  readonly formats?:
    | ((ctx: {
        readonly defineFormats: (spec: RootPluginFormatMap) => any;
        readonly plugins: any;
        readonly schema: any;
      }) => any)
    | {
        readonly docx?: RootPluginCodecSpec;
        readonly html?: RootPluginCodecSpec & {
          readonly prepareDocument?: (ctx: {
            readonly document: {
              readonly querySelectorAll: <
                T = import('../../core').DOMElementLike,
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
        };
        readonly markdown?: RootPluginCodecSpec;
        readonly [key: string]: unknown;
      };
  readonly handler?: (ctx: {
    readonly editor: Editor;
    readonly event?: any;
    readonly [key: string]: unknown;
  }) => any;
  readonly html?: RootPluginCodecSpec;
  readonly initialState?: TState | (() => TState);
  readonly inject?: {
    readonly nodeProps?: {
      readonly nodeKey?: string;
      readonly query?: (ctx: {
        readonly editor: Editor;
        readonly element: any;
        readonly nodeProps: Record<string, unknown>;
        readonly path: Path;
        readonly [key: string]: unknown;
      }) => boolean;
      readonly transformProps?: (ctx: {
        readonly editor: Editor;
        readonly element: any;
        readonly nodeValue: any;
        readonly path: Path;
        readonly props: Record<string, unknown>;
        readonly [key: string]: unknown;
      }) => any;
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly inputRules?: readonly any[];
  readonly invariants?: readonly RootPluginRuleEntry[];
  readonly key?: string;
  readonly markdown?: RootPluginCodecSpec;
  readonly match?:
    | ((node: any, ctx?: any) => boolean)
    | ReadonlyArray<Record<string, unknown>>;
  readonly nodeProps?: {
    readonly nodeKey?: string;
    readonly transformProps?: (ctx: {
      readonly editor: Editor;
      readonly element: any;
      readonly nodeValue: any;
      readonly path: Path;
      readonly props: Record<string, unknown>;
      readonly [key: string]: unknown;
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
    | readonly RootPluginRuleEntry[];
  readonly on?: {
    readonly commit?: (ctx: {
      readonly commit: import('../../core').Commit;
      readonly editor: Editor;
      readonly [key: string]: unknown;
    }) => void;
    readonly [key: string]: unknown;
  };
  readonly options?: Record<string, unknown>;
  readonly parsers?: Record<string, RootPluginCodecSpec>;
  readonly placeholder?:
    | string
    | ((ctx: {
        readonly editor: Editor;
        readonly node: any;
        readonly path: Path;
        readonly type: string;
        readonly [key: string]: unknown;
      }) => any);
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
  readonly readMiddleware?: (ctx: {
    readonly around: (
      read: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly next: (...args: any[]) => any;
        readonly state: any;
      }) => any
    ) => any;
  }) => readonly any[];
  readonly rules?: Record<string, unknown> | readonly RootPluginRuleEntry[];
  readonly schema?: ((ctx: any) => any) | Record<string, unknown>;
  readonly serializers?: Record<string, RootPluginCodecSpec>;
  readonly shortcuts?: Record<
    string,
    | ((ctx: {
        readonly editor: Editor;
        readonly [key: string]: unknown;
      }) => any)
    | {
        readonly handler?: (ctx: {
          readonly editor: Editor;
          readonly [key: string]: unknown;
        }) => any;
        readonly [key: string]: unknown;
      }
  >;
  readonly slots?: Record<string, unknown>;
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
  readonly viewState?: (() => any) | Record<string, unknown>;
  readonly [key: string]: unknown;
}

type InferPropertyValue<P> = P extends { readonly __valueType?: infer V }
  ? V
  : any;

type InferSchemaElementNode<TSpec> = TSpec extends {
  readonly schema?: {
    readonly element?: {
      readonly properties?: infer P extends object;
    };
  };
}
  ? ElementNode & { readonly [K in keyof P]: InferPropertyValue<P[K]> }
  : ElementNode;

type InferRootInitialState<TSpec> = TSpec extends {
  readonly initialState: () => infer S extends object;
}
  ? S
  : TSpec extends {
        readonly initialState: infer S extends object;
      }
    ? S
    : Record<never, never>;

type InferRootViewState<TSpec> = TSpec extends {
  readonly initialViewState: () => infer VS extends object;
}
  ? VS
  : TSpec extends {
        readonly initialViewState: infer VS extends object;
      }
    ? VS
    : Record<never, never>;

type InferRootSpecState<TSpec> = [
  keyof (InferRootInitialState<TSpec> & InferRootViewState<TSpec>),
] extends [never]
  ? Record<string, unknown>
  : InferRootInitialState<TSpec> & InferRootViewState<TSpec>;

type InferRootSpecApi<TSpec> = TSpec extends {
  readonly api: (...args: any[]) => infer A extends object;
}
  ? A
  : Record<string, unknown>;

export type RootPluginHandle<
  TState extends object = Record<string, unknown>,
  TNode extends ElementNode | TextNode = ElementNode,
  TApi extends object = Record<string, unknown>,
> = import('../../core').PluginHandle<
  string,
  Record<string, unknown>,
  TNode,
  Record<string, (...args: any[]) => any>,
  TApi,
  TState
>;

export function definePlugin<
  TSpec extends RootPluginSpecInput<any> = RootPluginSpecInput<any>,
>(
  spec: TSpec
): RootPluginHandle<
  InferRootSpecState<TSpec>,
  InferSchemaElementNode<TSpec>,
  InferRootSpecApi<TSpec>
>;
export function definePlugin<
  TSpec extends RootPluginSpecInput<any> = RootPluginSpecInput<any>,
>(
  key: string,
  spec?: TSpec
): RootPluginHandle<
  InferRootSpecState<TSpec>,
  InferSchemaElementNode<TSpec>,
  InferRootSpecApi<TSpec>
>;
export function definePlugin(specOrKey: any, maybeSpec?: any): any {
  let normalized: Record<string, unknown>;
  if (typeof specOrKey === 'string') {
    normalized = { ...maybeSpec, key: specOrKey };
  } else if (
    specOrKey &&
    typeof specOrKey === 'object' &&
    !('key' in specOrKey) &&
    typeof specOrKey.name === 'string'
  ) {
    const { name, ...rest } = specOrKey as Record<string, unknown>;
    normalized = { ...rest, key: name };
  } else {
    normalized = specOrKey;
  }
  return _defineCorePlugin(normalized as any);
}
export {
  defineLens,
  defineRecordLens,
  type EditorLens,
  EditorLensError,
} from '../../lens';

const _coreRuntime = {
  createEditor: _createCoreEditor,
  createKit: _createCoreKit,
};

export const IS_APPLE: boolean =
  typeof process !== 'undefined' &&
  typeof process?.platform === 'string' &&
  process.platform === 'darwin';
export type Selection = Range & {
  readonly kind?: string;
  readonly root?: string;
  readonly [key: string]: unknown;
};

export type Value = readonly Descendant[];
export type NodeKey = import('../../core').NodeKey | string;
export type EditorDocumentValue<_T = any> = DocumentValue;
export type InitialValue<T = DocumentValue | readonly Descendant[]> =
  | DocumentValue
  | T
  | readonly Descendant[]
  | {
      readonly document: DocumentValue;
      readonly format?: string;
      readonly version?: number;
    };
export type ElementOf<T> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode;
export type ElementWith<T = Record<string, unknown>> = T extends {
  readonly __nodeType?: infer N;
}
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode & T;

export type Anchor<T = any> = {
  readonly release: () => void;
  readonly resolve: (editor?: any) => T | null;
  readonly [key: string]: unknown;
};
export type RelativeAnchorOffset = number;
export type NodeTarget = Path | ElementNode;
export type SchemaTarget = string;
export type SchemaPropertyKey = string;
export type PluginReference = {
  readonly key?: string;
  readonly name?: string;
};
export type EditorCommit<V = Value> = Commit & {
  readonly value?: V;
};

export type EditorSchemaIdentity =
  | Readonly<{
      readonly fingerprint?: string;
      readonly kind: 'anonymous';
      readonly version?: number;
      readonly [key: string]: unknown;
    }>
  | Readonly<{
      readonly fingerprint?: string;
      readonly kind: 'named';
      readonly name: string;
      readonly version?: number;
      readonly [key: string]: unknown;
    }>
  | Readonly<{
      readonly fingerprint?: string;
      readonly kind?: string;
      readonly name?: string;
      readonly version?: number;
      readonly [key: string]: unknown;
    }>;

export type EditorSnapshot<V = Value> = Readonly<{
  readonly children: V;
  readonly meta?: DocumentValue['meta'];
  readonly records?: DocumentValue['records'];
  readonly roots?: DocumentValue['roots'];
  readonly selection?: Selection | null;
  readonly version?: number;
}>;

export type EditorTransactionSpecBuilder<TEditor = Editor> = (
  tx: import('../../core').Transaction,
  editor: TEditor
) => void;

export type EditorValueFromPlugins<
  _TPlugins extends readonly unknown[] = readonly unknown[],
> = readonly ElementNode[];

export type ElementIn<V extends readonly unknown[]> =
  V extends ReadonlyArray<infer TItem>
    ? Extract<TItem, ElementNode> extends never
      ? ElementNode
      : Extract<TItem, ElementNode>
    : ElementNode;

export type BasePlugin<
  TKey extends string = string,
  TOptions = Record<string, unknown>,
  TNode extends ElementNode | TextNode = ElementNode,
  TCommands extends Record<string, (...args: any[]) => any> = Record<
    string,
    (...args: any[]) => any
  >,
  TApi extends object = Record<string, unknown>,
  TState extends object = Record<string, unknown>,
> = import('../../core').PluginHandle<
  TKey,
  TOptions,
  TNode,
  TCommands,
  TApi,
  TState
>;

export type PluginCompartmentValue<
  TKey extends string = string,
  TInput = import('../../core').AnyPlugin,
> = import('../../core').AnyPlugin & {
  readonly __compartmentInput?: TInput;
  readonly key: `compartment:${TKey}`;
  readonly name: `compartment:${TKey}`;
};

export interface PropertyJsonDescriptor<
  TValue = unknown,
  TOptions = PropertyFieldOptions | undefined,
> {
  readonly __valueType?: TValue;
  readonly kind: 'json';
  readonly opts?: TOptions;
  readonly [key: string]: unknown;
}

export interface PropertySetDescriptor<
  TItem = unknown,
  TOptions = PropertyFieldOptions | undefined,
> {
  readonly __valueType?: readonly TItem[];
  readonly item: TItem;
  readonly kind: 'set';
  readonly opts?: TOptions;
  readonly [key: string]: unknown;
}

export type SchemaPropertyHandle<
  TKey extends SchemaPropertyKey = SchemaPropertyKey,
  TValue = unknown,
  TPlacement extends 'element' | 'text' = 'element' | 'text',
> = Readonly<{
  readonly __valueType?: TValue;
  readonly id: string;
  readonly key: TKey;
  readonly kind: 'schema-property';
  readonly placement: TPlacement;
}>;

export type SchemaElementTypes<TSchema = unknown> = TSchema extends {
  readonly __schemaElements?: infer E extends Record<string, unknown>;
}
  ? Extract<keyof E, string>
  : string;

export type SchemaTextPropertyKeys<TSchema = unknown> = TSchema extends {
  readonly __schemaTextProps?: infer P extends Record<string, unknown>;
}
  ? Extract<keyof P, string>
  : string;

export type SchemaText<_TSchema = unknown> = TextNode;

export type SchemaElementFor<
  TSchema = unknown,
  TType extends string = SchemaElementTypes<TSchema>,
> = string extends TType
  ? ElementNode
  : TType extends string
    ? ElementNode & { readonly type: TType }
    : ElementNode;

export type SchemaDescendant<TSchema = unknown> =
  | SchemaElementFor<TSchema>
  | SchemaText<TSchema>;

export type EditorSchemaHandle<
  TElements extends Record<string, unknown> = Record<string, unknown>,
  TTextProps extends Record<string, unknown> = Record<string, unknown>,
> = RootPluginHandle & {
  readonly __schemaElements?: TElements;
  readonly __schemaTextProps?: TTextProps;
  readonly schema: Record<string, unknown>;
};

export function defineEditorSchema<
  const TDefinition extends Record<string, unknown> = Record<string, unknown>,
>(
  name: string,
  definition: TDefinition
): EditorSchemaHandle<
  TDefinition extends {
    readonly elements?: infer E extends Record<string, unknown>;
  }
    ? E
    : Record<string, unknown>,
  TDefinition extends {
    readonly textProperties?: infer P extends Record<string, unknown>;
  }
    ? P
    : Record<string, unknown>
> {
  const handle = _defineCorePlugin({
    key: name,
    schema: definition,
  });
  return Object.assign({}, handle, {
    schema: definition,
  }) as unknown as EditorSchemaHandle<
    TDefinition extends {
      readonly elements?: infer E extends Record<string, unknown>;
    }
      ? E
      : Record<string, unknown>,
    TDefinition extends {
      readonly textProperties?: infer P extends Record<string, unknown>;
    }
      ? P
      : Record<string, unknown>
  >;
}

const COMPARTMENT_INPUTS = new WeakMap<object, unknown>();

export function definePluginCompartment<const TKey extends string>(
  key: TKey
): Readonly<{
  readonly key: TKey;
  readonly of: <const TInput = import('../../core').AnyPlugin>(
    input: TInput
  ) => PluginCompartmentValue<TKey, TInput>;
}> {
  if (!key) {
    throw new Error('Editor plugin compartment key cannot be empty.');
  }
  const cache = new WeakMap<object, PluginCompartmentValue<TKey, any>>();
  const compartmentKey = `compartment:${key}` as const;

  return Object.freeze({
    key,
    of<const TInput = import('../../core').AnyPlugin>(
      input: TInput
    ): PluginCompartmentValue<TKey, TInput> {
      if (typeof input === 'object' && input !== null) {
        const cached = cache.get(input);
        if (cached) return cached as PluginCompartmentValue<TKey, TInput>;
      }
      const handle = _defineCorePlugin({
        key: compartmentKey,
        options: { input },
      });
      COMPARTMENT_INPUTS.set(handle, input);
      const descriptor = handle as unknown as PluginCompartmentValue<
        TKey,
        TInput
      >;
      if (typeof input === 'object' && input !== null) {
        cache.set(input, descriptor);
      }
      return descriptor;
    },
  });
}

export type BasePluginInput = import('../../core').AnyPlugin;
export type PluginTransaction = import('../../core').Transaction;
export type EditorUpdateTransaction = import('../../core').Transaction;
export type EditorApplicationSchema = import('../../core').CompiledSchema;
export type NodeComponent<TProps = Record<string, unknown>> = (
  props: TProps
) => unknown;

export interface EditorViewOptions {
  readonly authored?: {
    readonly preview?: unknown;
    readonly [key: string]: unknown;
  };
  readonly authorId?: string;
  readonly lens?: unknown;
  readonly readOnly?: boolean;
  readonly root?: string | null;
  readonly [key: string]: unknown;
}

export interface NodeInsertOptions {
  readonly at?: import('../../core').Location;
  readonly select?: boolean;
}

export type Decoration<_T = any> =
  | {
      readonly anchor?: Point;
      readonly attributes: DecorationAttributes;
      readonly focus?: Point;
      readonly key?: string;
      readonly kind?: 'mark';
      readonly range: Range;
      readonly [key: string]: unknown;
    }
  | {
      readonly anchor?: Point;
      readonly attributes?: DecorationAttributes;
      readonly focus?: Point;
      readonly key?: string;
      readonly kind: 'node' | 'widget';
      readonly range?: Range;
      readonly [key: string]: unknown;
    };

export type DecorationAttributes = Readonly<Record<string, unknown>>;
export type DecorationSource<TEditor = Editor, _TWidget = unknown> = {
  readonly getDecorations?: () => readonly unknown[];
  readonly id?: string;
  readonly observe?: (ctx: {
    readonly editor?: TEditor;
    readonly refresh: (opts?: any) => void;
    readonly store?: any;
  }) => any;
  readonly read: (ctx: {
    readonly editor: TEditor;
    readonly entry: readonly [any, Path];
  }) => any;
  readonly subscribe?: (listener: () => void) => () => void;
};
export type { DecorationSource as DecorationSourceObject };
export type HistoryResult = Readonly<{
  readonly applied: boolean;
  readonly reason?: string;
}>;
export type JsonEditorValue = DocumentValue | readonly Descendant[];
export type MarkDecoration = Extract<Decoration, { readonly kind?: 'mark' }> & {
  readonly mark?: string;
};

export interface BaseInputRule<TMatch = any> {
  readonly apply?: (
    ctx: {
      readonly editor: Editor;
      readonly tx: import('../../core').Transaction;
      readonly [key: string]: unknown;
    },
    match: any
  ) => any;
  readonly match?: RegExp;
  readonly resolve?: (
    context: InsertDataInputRuleReadContext
  ) => TMatch | undefined;
  readonly run?: (
    editor: Editor,
    match: RegExpMatchArray,
    point: Point
  ) => boolean | void;
  readonly target?: string;
  readonly trigger?: string | RegExp | readonly string[];
  readonly [key: string]: unknown;
}

export interface InsertDataInputRuleReadContext {
  readonly data: any;
  readonly editor: Editor;
  readonly point: Point;
  readonly text: string;
}

export type ListType = 'decimal' | 'disc' | 'todo' | (string & {});
export type { ListType as ListStyle };
export type ListLevel = {
  readonly label?: string;
  readonly style: string;
};
export type ListLevels = Readonly<Record<string, ListLevel>> & {
  readonly [index: number]: ListLevel;
};
export type ScriptValue = 'sub' | 'sup';
export type TextCapitalization =
  | 'capitalize'
  | 'lowercase'
  | 'none'
  | 'title'
  | 'uppercase';

export type ParagraphBorderStyle =
  | 'dashed'
  | 'dotted'
  | 'double'
  | 'none'
  | 'solid';
export interface ParagraphBorderSide {
  readonly color?: string;
  readonly style?: ParagraphBorderStyle;
  readonly width?: number;
}
export type ParagraphBorderSideValue = ParagraphBorderSide | boolean;
export interface ParagraphBorder extends ParagraphBorderSide {
  readonly between?: ParagraphBorderSideValue;
  readonly bottom?: ParagraphBorderSideValue;
  readonly left?: ParagraphBorderSideValue;
  readonly padding?: number;
  readonly right?: ParagraphBorderSideValue;
  readonly top?: ParagraphBorderSideValue;
  readonly [key: string]: unknown;
}

export type ParagraphTabStopAlignment = 'center' | 'left' | 'right';
export interface ParagraphTabStop {
  readonly alignment: ParagraphTabStopAlignment;
  readonly positionPx: number;
}

export interface PersistedDocument {
  readonly children: readonly Descendant[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  readonly version: number;
  readonly [key: string]: unknown;
}

export interface PlainTextDiagnostic {
  readonly code: string;
  readonly message: string;
}

export interface PlainTextDocumentOptions {
  readonly blockSeparator?: string;
}

export type DocxInline =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly [key: string]: unknown;
    }
  | {
      readonly instruction: string;
      readonly kind: 'wordField';
      readonly placeholder?: any;
      readonly [key: string]: unknown;
    }
  | {
      readonly kind:
        | 'bookmark'
        | 'break'
        | 'footnoteRef'
        | 'hyperlink'
        | 'image'
        | 'math'
        | 'tab';
      readonly [key: string]: unknown;
    };
export type { DocxInline as DocxImportInline };
export interface DocxBlock {
  readonly captionCategory?: any;
  readonly children?: ReadonlyArray<DocxBlock | DocxInline>;
  readonly kind: string;
  readonly namedBookmark?: any;
  readonly placeholder?: any;
  readonly [key: string]: unknown;
}
export interface DocxTableRow {
  readonly cells: ReadonlyArray<
    | DocxBlock
    | {
        readonly children: readonly DocxBlock[];
        readonly header?: boolean;
        readonly [key: string]: unknown;
      }
  >;
  readonly [key: string]: unknown;
}

export interface EditorStateField<T = unknown> {
  readonly collab?: 'local' | 'shared';
  readonly history?: 'ignore' | 'push';
  readonly initial: () => T;
  readonly key: string;
}

export interface EditorStateRecordsApi {
  readonly entries: (collection: any) => ReadonlyArray<readonly [string, any]>;
  readonly get: (collection: any, id?: string) => any;
  readonly list: (collection: any) => readonly any[];
}

export interface EditorTransactionRecordsApi {
  readonly delete: (collection: any, id: string) => void;
  readonly drop: (collection: any, id: string) => void;
  readonly entries: (collection: any) => ReadonlyArray<readonly [string, any]>;
  readonly get: (collection: any, id?: string) => any;
  readonly patch: (collection: any, id: string, patch?: any) => void;
  readonly put: (collection: any, id: string, value?: any) => void;
  readonly set: (collection: any, id: string, value?: any) => void;
}

export interface EditorEffectHistoryReplayContext {
  readonly direction: 'redo' | 'undo';
  readonly editor: Editor;
}

export interface EditorEffectHistoryReplayResult {
  readonly ok: boolean;
}

export type EditorBranchConflictKind =
  | 'property'
  | 'record'
  | 'root'
  | 'structure'
  | 'text-overlap';
export type EditorBranchConflictChoice =
  | 'base'
  | 'branch'
  | 'local'
  | 'main'
  | 'remote'
  | (string & {});
export interface EditorBranchConflict {
  readonly base?: unknown;
  readonly branch?: unknown;
  readonly id: string;
  readonly kind: EditorBranchConflictKind;
  readonly main?: unknown;
  readonly path: Path;
  readonly reason?: string;
  readonly [key: string]: unknown;
}
export interface EditorBranch extends Editor {
  readonly destroy: () => void;
  readonly id: string;
  readonly value: DocumentValue;
}

export interface SnapshotInput {
  readonly children: readonly Descendant[];
}

export interface SpeculativeLaneSnapshot<TTail = any, _TMeta = any> {
  readonly active: boolean;
  readonly hypothesisTail?: TTail;
  readonly id: string;
  readonly status?: string;
  readonly value: DocumentValue;
  readonly [key: string]: unknown;
}

export interface SpeculativeLane {
  readonly abort: () => void;
  readonly commit: () => boolean;
  readonly revise: (...args: any[]) => any;
  readonly snapshot: () => SpeculativeLaneSnapshot;
  readonly [key: string]: unknown;
}

export class EditorSchemaValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditorSchemaValidationError';
  }
}

export const PLUGINS = Object.freeze({
  ai: 'ai',
  aiChat: 'aiChat',
  audio: 'audio',
  blockquote: 'blockquote',
  board: 'board',
  bold: 'bold',
  bookmark: 'bookmark',
  callout: 'callout',
  code: 'code',
  codeBlock: 'code-block',
  codeHighlight: 'code-highlight',
  column: 'column',
  columnGroup: 'column_group',
  comment: 'comment',
  comments: 'comments',
  database: 'database',
  date: 'date',
  details: 'details',
  detailsSummary: 'summary',
  dnd: 'dnd',
  emoji: 'emoji_input',
  equation: 'equation',
  excalidraw: 'excalidraw',
  field: 'field',
  file: 'file',
  find: 'find',
  fontBackgroundColor: 'backgroundColor',
  fontColor: 'color',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  footnote: 'footnote',
  footnoteDefinition: 'footnote_definition',
  heading: 'heading',
  highlight: 'highlight',
  horizontalRule: 'hr',
  hr: 'hr',
  image: 'img',
  img: 'img',
  indent: 'indent',
  inlineEquation: 'inline_equation',
  italic: 'italic',
  kbd: 'kbd',
  lineHeight: 'lineHeight',
  link: 'link',
  lint: 'lint',
  list: 'list',
  lock: 'lock',
  mediaEmbed: 'media_embed',
  mention: 'mention',
  nonPrinting: 'non_printing',
  pageBreak: 'page_break',
  pageFlow: 'pageFlow',
  paragraph: 'paragraph',
  paragraphBorder: 'paragraphBorder',
  paragraphShading: 'paragraphShading',
  placeholder: 'placeholder',
  reference: 'reference',
  script: 'script',
  slash: 'slash_input',
  strikethrough: 'strikethrough',
  suggestion: 'suggestion',
  syncedBlock: 'synced_block',
  tab: 'tab',
  table: 'table',
  tableCell: 'td',
  tableHeader: 'th',
  tableRow: 'tr',
  tabs: 'tabs',
  textAlign: 'textAlign',
  toc: 'toc',
  toggle: 'toggle',
  underline: 'underline',
  upload: 'upload',
  video: 'video',
} as const);

function applySelectionMarkValue(
  editor: Editor,
  key: string,
  value: unknown
): boolean {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const { anchor, focus } = sel;
  const samePath =
    anchor.path.length === focus.path.length &&
    anchor.path.every((v, i) => v === focus.path[i]);
  if (samePath && anchor.offset === focus.offset) {
    const curMarks = editor.read.marks();
    const nextMarks: Record<string, unknown> = { ...curMarks };
    if (value === undefined) {
      delete nextMarks[key];
    } else {
      nextMarks[key] = value;
    }
    const committed = editor.tx((tx) => {
      tx.setStoredMarks(Object.keys(nextMarks).length > 0 ? nextMarks : null);
    });
    return committed !== null;
  }
  if (samePath) {
    const leaf = editor.read.node(anchor.path, sel.root);
    if (!leaf || !isTextNode(leaf)) return false;
    const from = Math.max(
      0,
      Math.min(Math.min(anchor.offset, focus.offset), leaf.text.length)
    );
    const to = Math.max(
      from,
      Math.min(Math.max(anchor.offset, focus.offset), leaf.text.length)
    );
    const committed = editor.tx((tx) => {
      const parentPath = anchor.path.slice(0, -1);
      const leafIdx = anchor.path.at(-1) ?? 0;
      if (to < leaf.text.length) {
        tx.splitLeaf(anchor.path, to, sel.root);
      }
      if (from > 0) {
        tx.splitLeaf(anchor.path, from, sel.root);
      }
      const targetPath: Path = [...parentPath, leafIdx + (from > 0 ? 1 : 0)];
      tx.setLeafMarks(targetPath, { [key]: value }, sel.root);
    });
    return committed !== null;
  }
  const cmp = pathCompare(anchor.path, focus.path);
  const start = cmp <= 0 ? anchor : focus;
  const end = cmp <= 0 ? focus : anchor;

  const leafEntries: Array<readonly [TextNode, Path]> = [];
  for (const [node, path] of editor.read.nodes({ root: sel.root })) {
    if (!isTextNode(node)) continue;
    if (pathCompare(path, start.path) < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    leafEntries.push([node, path] as const);
  }
  if (leafEntries.length === 0) return false;

  const committed = editor.tx((tx) => {
    // Iterate in reverse document order so splitting a later leaf never shifts earlier paths.
    for (let i = leafEntries.length - 1; i >= 0; i -= 1) {
      const [leaf, path] = leafEntries[i];
      const isStart = pathCompare(path, start.path) === 0;
      const isEnd = pathCompare(path, end.path) === 0;
      const len = leaf.text.length;

      if (isEnd) {
        const clampedEnd = Math.max(0, Math.min(end.offset, len));
        if (clampedEnd === 0) continue;
        if (clampedEnd < len) {
          tx.splitLeaf(path, clampedEnd, sel.root);
        }
        tx.setLeafMarks(path, { [key]: value }, sel.root);
      } else if (isStart) {
        const clampedStart = Math.max(0, Math.min(start.offset, len));
        if (clampedStart >= len) continue;
        if (clampedStart > 0) {
          tx.splitLeaf(path, clampedStart, sel.root);
          const parentPath = path.slice(0, -1);
          const leafIdx = path.at(-1) ?? 0;
          tx.setLeafMarks(
            [...parentPath, leafIdx + 1],
            { [key]: value },
            sel.root
          );
        } else {
          tx.setLeafMarks(path, { [key]: value }, sel.root);
        }
      } else {
        tx.setLeafMarks(path, { [key]: value }, sel.root);
      }
    }
  });
  return committed !== null;
}

function applySelectionBlockProps(
  editor: Editor,
  buildProps: (block: ElementNode) => Readonly<Record<string, unknown>>
): boolean {
  const sel = editor.read.selection();
  const root = sel && 'root' in sel ? sel.root : undefined;
  let startBlock = 0;
  let endBlock = 0;
  if (sel?.kind === 'text') {
    const a = sel.anchor.path[0] ?? 0;
    const f = sel.focus.path[0] ?? 0;
    startBlock = Math.min(a, f);
    endBlock = Math.max(a, f);
  }
  const targets: Array<readonly [number, ElementNode]> = [];
  for (let idx = startBlock; idx <= endBlock; idx += 1) {
    const block = editor.read.blockAt(idx, root);
    if (block && isElementNode(block)) {
      targets.push([idx, block] as const);
    }
  }
  if (targets.length === 0) return false;
  const committed = editor.tx((tx) => {
    for (const [idx, block] of targets) {
      tx.setNodeProps([idx], buildProps(block), root);
    }
  });
  return committed !== null;
}

const SINGLE_BLOCK_CAP_ID = Symbol.for('platejs.vnext.singleBlock');
const SINGLE_LINE_CAP_ID = Symbol.for('platejs.vnext.singleLine');
const TRAILING_BLOCK_CAP_ID = Symbol.for('platejs.vnext.trailingBlock');

function createSingleBlockCapability(
  stripNewlines: boolean
): CapabilitySlot<Record<string, never>, Record<string, never>> {
  const origin = stripNewlines
    ? 'normalize:singleLine'
    : 'normalize:singleBlock';
  return {
    createSessionState: (host) => ({
      api: {},
      onCommit: (commit) => {
        if (commit.meta.origin === origin || !commit.docChanged) return;
        const { children } = commit.after;
        const steps: Step[] = [];
        if (children.length > 1) {
          const first = children[0];
          const extraText = children
            .slice(1)
            .map((n) => getPlainText([n]))
            .join(stripNewlines ? ' ' : '\n');
          steps.push({
            index: 1,
            insert: [],
            kind: 'spliceChildren',
            path: [],
            removed: cloneValue(children.slice(1)),
          });
          if (extraText.length > 0 && isElementNode(first)) {
            const lastChildIdx = Math.max(0, first.children.length - 1);
            const lastLeaf = first.children[lastChildIdx];
            if (lastLeaf && isTextNode(lastLeaf)) {
              const sanitized = stripNewlines
                ? extraText.replace(/[\r\n]+/g, ' ')
                : extraText;
              steps.push({
                insert: sanitized,
                kind: 'spliceText',
                offset: lastLeaf.text.length,
                path: [0, lastChildIdx],
                removed: '',
              });
            }
          }
        }
        if (stripNewlines && children.length > 0) {
          const first = children[0];
          if (isElementNode(first)) {
            for (let i = 0; i < first.children.length; i += 1) {
              const child = first.children[i];
              if (isTextNode(child) && /[\r\n]/.test(child.text)) {
                const cleaned = child.text.replace(/[\r\n]+/g, ' ');
                steps.push({
                  insert: cleaned,
                  kind: 'spliceText',
                  offset: 0,
                  path: [0, i],
                  removed: child.text,
                });
              }
            }
          }
        }
        if (steps.length > 0) {
          host.applySteps(steps, { origin, save: false });
        }
      },
      state: {},
    }),
    hookMask: HOOK_ON_COMMIT,
    id: stripNewlines ? SINGLE_LINE_CAP_ID : SINGLE_BLOCK_CAP_ID,
    priority: 80,
  };
}

function createTrailingBlockCapability(
  trailingType: string
): CapabilitySlot<Record<string, never>, Record<string, never>> {
  const origin = 'normalize:trailingBlock';
  return {
    createSessionState: (host) => ({
      api: {},
      onCommit: (commit) => {
        if (commit.meta.origin === origin || !commit.docChanged) return;
        const { children } = commit.after;
        const last = children.at(-1);
        if (last && isElementNode(last) && last.type === trailingType) return;
        host.applySteps(
          [
            {
              index: children.length,
              insert: [{ children: [{ text: '' }], type: trailingType }],
              kind: 'spliceChildren',
              path: [],
              removed: [],
            },
          ],
          { origin, save: false }
        );
      },
      state: {},
    }),
    hookMask: HOOK_ON_COMMIT,
    id: TRAILING_BLOCK_CAP_ID,
    priority: 85,
  };
}

export const BaseCodeHighlightPlugin = _defineCorePlugin({
  dom: {
    leaf: (marks) =>
      typeof marks['code-highlight'] === 'string' && marks['code-highlight']
        ? {
            attrs: { 'data-code-highlight': marks['code-highlight'] },
            className: `hljs-${marks['code-highlight']}`,
            tags: ['span'],
          }
        : {},
  },
  key: 'code-highlight',
  stateFields: (): CodeHighlightPluginState => ({
    defaultLanguage: null,
    lowlight: null,
  }),
});

export interface BookmarkEntry {
  readonly href: string;
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
  readonly slug: string;
  readonly text: string;
}

function collectBookmarkEntries(
  nodes: readonly Descendant[],
  root?: string,
  basePath: Path = [],
  out: BookmarkEntry[] = []
): BookmarkEntry[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...basePath, i];
    const rawSlug =
      typeof node.bookmark === 'string'
        ? node.bookmark
        : typeof node.slug === 'string' && node.type === 'bookmark'
          ? node.slug
          : typeof node.id === 'string' && node.type === 'bookmark'
            ? node.id
            : null;
    if (rawSlug) {
      const slug = normalizeBookmarkSlug(rawSlug);
      if (slug) {
        out.push({
          href: `#${slug}`,
          node,
          path,
          ...(root ? { root } : {}),
          slug,
          text: getPlainText([node]),
        });
      }
    }
    collectBookmarkEntries(node.children, root, path, out);
  }
  return out;
}

export const BaseBookmarkPlugin = _defineCorePlugin({
  api: ({ editor }) => ({
    atSelection: (): BookmarkEntry | null => {
      const sel = editor.read.selection();
      if (!sel) return null;
      const entries = collectBookmarkEntries(editor.read.value().children);
      const topIdx = sel.anchor.path[0];
      return entries.find((e) => e.path[0] === topIdx) ?? null;
    },
    canSet: (opts?: { readonly at?: unknown }): boolean =>
      !editor.read.view.isReadOnly() &&
      !editor.read.view.isViewing() &&
      (opts?.at !== undefined || editor.read.selection() !== null),
    list: (opts?: { readonly root?: string }): readonly BookmarkEntry[] => {
      const children = opts?.root
        ? editor.read.children(opts.root)
        : editor.read.value().children;
      return collectBookmarkEntries(children, opts?.root);
    },
    resolve: (slug: string): BookmarkEntry | null => {
      const norm = normalizeBookmarkSlug(slug);
      if (!norm) return null;
      return (
        collectBookmarkEntries(editor.read.value().children).find(
          (e) => e.slug === norm
        ) ?? null
      );
    },
  }),
  dom: {
    element: (el) => {
      const slug =
        typeof el.slug === 'string' ? normalizeBookmarkSlug(el.slug) : '';
      return {
        attrs: {
          'data-bookmark': slug,
          ...(slug ? { id: slug } : {}),
        },
        tag: 'span',
        void: true,
      };
    },
  },
  key: 'bookmark',
  node: { inline: true, type: 'bookmark', void: true },
});

export const BaseFontBackgroundColorPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    clearBackgroundColor: () =>
      applySelectionMarkValue(editor, 'backgroundColor', undefined),
    setBackgroundColor: (color: string) =>
      applySelectionMarkValue(editor, 'backgroundColor', color),
  }),
  dom: {
    leaf: (marks) =>
      typeof marks.backgroundColor === 'string' && marks.backgroundColor
        ? { style: { backgroundColor: marks.backgroundColor }, tags: ['span'] }
        : {},
  },
  key: 'backgroundColor',
});

export const BaseFontColorPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    clearColor: () => applySelectionMarkValue(editor, 'color', undefined),
    setColor: (color: string) =>
      applySelectionMarkValue(editor, 'color', color),
  }),
  dom: {
    leaf: (marks) =>
      typeof marks.color === 'string' && marks.color
        ? { style: { color: marks.color }, tags: ['span'] }
        : {},
  },
  key: 'color',
});

export const BaseFontFamilyPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    clearFontFamily: () =>
      applySelectionMarkValue(editor, 'fontFamily', undefined),
    setFontFamily: (fontFamily: string) =>
      applySelectionMarkValue(editor, 'fontFamily', fontFamily),
  }),
  dom: {
    leaf: (marks) =>
      typeof marks.fontFamily === 'string' && marks.fontFamily
        ? { style: { fontFamily: marks.fontFamily }, tags: ['span'] }
        : {},
  },
  key: 'fontFamily',
});

export const BaseFontSizePlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    clearFontSize: () => applySelectionMarkValue(editor, 'fontSize', undefined),
    setFontSize: (fontSize: number | string) =>
      applySelectionMarkValue(editor, 'fontSize', fontSize),
  }),
  dom: {
    leaf: (marks) =>
      typeof marks.fontSize === 'string' || typeof marks.fontSize === 'number'
        ? {
            style: {
              fontSize:
                typeof marks.fontSize === 'number'
                  ? `${marks.fontSize}px`
                  : marks.fontSize,
            },
            tags: ['span'],
          }
        : {},
  },
  key: 'fontSize',
});

export const BaseFormattingPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    clearFormatting: () => {
      const sel = editor.read.selection();
      if (!sel || sel.kind !== 'text') return false;
      const leaf = editor.read.node(sel.anchor.path, sel.root);
      if (!leaf || !isTextNode(leaf)) return false;
      const clearPatch: Record<string, undefined> = {};
      for (const k of Object.keys(leaf)) {
        if (k !== 'text') clearPatch[k] = undefined;
      }
      const committed = editor.tx((tx) => {
        tx.setStoredMarks(null);
        if (Object.keys(clearPatch).length > 0) {
          tx.setLeafMarks(sel.anchor.path, clearPatch, sel.root);
        }
      });
      return committed !== null;
    },
  }),
  key: 'formatting',
});

export const BaseIndentPlugin = _defineCorePlugin({
  commands: ({ editor, options }) => ({
    indent: () =>
      applySelectionBlockProps(editor, (block) => {
        const cur = typeof block.indent === 'number' ? block.indent : 0;
        const max =
          typeof options.indentMax === 'number' ? options.indentMax : 8;
        return { indent: Math.min(max, cur + 1) };
      }),
    outdent: () =>
      applySelectionBlockProps(editor, (block) => {
        const cur = typeof block.indent === 'number' ? block.indent : 0;
        return { indent: cur > 1 ? cur - 1 : undefined };
      }),
  }),
  dom: {
    element: (el) => {
      const level =
        typeof el.indent === 'number' && el.indent > 0 ? el.indent : 0;
      return level > 0
        ? {
            attrs: { 'data-indent': String(level) },
            style: { marginInlineStart: `${level * 24}px` },
            tag: 'div',
          }
        : { tag: 'div' };
    },
  },
  key: 'indent',
  options: { indentMax: 8, offset: 24, unit: 'px' },
});

export const BaseKbdPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    toggle: () => {
      const sel = editor.read.selection();
      const leaf =
        sel?.kind === 'text'
          ? editor.read.node(sel.anchor.path, sel.root)
          : null;
      const active = Boolean(leaf && isTextNode(leaf) && leaf.kbd);
      return applySelectionMarkValue(editor, 'kbd', active ? undefined : true);
    },
  }),
  dom: {
    leaf: (marks) => (marks.kbd ? { tags: ['kbd'] } : {}),
  },
  key: 'kbd',
});

export const BaseLineHeightPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    setLineHeight: (lineHeight: number | string | undefined) =>
      applySelectionBlockProps(editor, () => ({ lineHeight })),
  }),
  dom: {
    element: (el) =>
      typeof el.lineHeight === 'number' || typeof el.lineHeight === 'string'
        ? { style: { lineHeight: String(el.lineHeight) }, tag: 'p' }
        : { tag: 'p' },
  },
  key: 'lineHeight',
  options: { defaultLineHeight: 1.5 },
});

export const BaseListPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    toggleList: (listType: ListType = 'disc') =>
      applySelectionBlockProps(editor, (block) =>
        block.type === 'list' && block.listType === listType
          ? { checked: undefined, listType: undefined, type: 'paragraph' }
          : {
              indent: typeof block.indent === 'number' ? block.indent : 1,
              listType,
              type: 'list',
            }
      ),
    toggleTodo: () =>
      applySelectionBlockProps(editor, (block) => ({
        checked: !block.checked,
        listType: 'todo',
        type: 'list',
      })),
  }),
  dom: {
    element: (el: ElementNode) => ({
      attrs: {
        ...(el.checked !== undefined
          ? { 'data-checked': String(Boolean(el.checked)) }
          : {}),
        'data-list-type':
          typeof el.listType === 'string' ? el.listType : 'disc',
      },
      tag: 'li',
    }),
  },
  key: 'list',
  node: { type: 'list' },
});

export const BasePageFlowPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    setPageBreakAfter: (pageBreakAfter: boolean) =>
      applySelectionBlockProps(editor, () => ({ pageBreakAfter })),
    setPageBreakBefore: (pageBreakBefore: boolean) =>
      applySelectionBlockProps(editor, () => ({ pageBreakBefore })),
  }),
  dom: {
    element: (el) => ({
      attrs: {
        ...(el.pageBreakAfter ? { 'data-page-break-after': 'true' } : {}),
        ...(el.pageBreakBefore ? { 'data-page-break-before': 'true' } : {}),
      },
      tag: 'div',
    }),
  },
  key: 'pageFlow',
  options: { pageBreakAfter: false, pageBreakBefore: false },
});

export const BaseParagraphBorderPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    clearBorder: () =>
      applySelectionBlockProps(editor, () => ({ border: undefined })),
    setBorder: (border: ParagraphBorder) =>
      applySelectionBlockProps(editor, () => ({
        border: normalizeParagraphBorder(border),
      })),
  }),
  dom: {
    element: (el) => {
      const border = normalizeParagraphBorder(el.border);
      if (!border) return { tag: 'p' };
      return {
        style: {
          ...(border.color ? { borderColor: border.color } : {}),
          borderStyle: border.style ?? 'solid',
          ...(border.width !== undefined
            ? { borderWidth: `${border.width}px` }
            : {}),
        },
        tag: 'p',
      };
    },
  },
  key: 'paragraphBorder',
});

export const BaseParagraphShadingPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    clearShading: () =>
      applySelectionBlockProps(editor, () => ({ shading: undefined })),
    setShading: (shading: string) =>
      applySelectionBlockProps(editor, () => ({
        shading: isParagraphShading(shading) ? shading : undefined,
      })),
  }),
  dom: {
    element: (el) =>
      isParagraphShading(el.shading)
        ? { style: { backgroundColor: el.shading }, tag: 'p' }
        : { tag: 'p' },
  },
  key: 'paragraphShading',
});

export const BaseScriptPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    toggleSubscript: () => {
      const sel = editor.read.selection();
      const leaf =
        sel?.kind === 'text'
          ? editor.read.node(sel.anchor.path, sel.root)
          : null;
      const active = Boolean(leaf && isTextNode(leaf) && leaf.subscript);
      return applySelectionMarkValue(
        editor,
        'subscript',
        active ? undefined : true
      );
    },
    toggleSuperscript: () => {
      const sel = editor.read.selection();
      const leaf =
        sel?.kind === 'text'
          ? editor.read.node(sel.anchor.path, sel.root)
          : null;
      const active = Boolean(leaf && isTextNode(leaf) && leaf.superscript);
      return applySelectionMarkValue(
        editor,
        'superscript',
        active ? undefined : true
      );
    },
  }),
  dom: {
    leaf: (marks) => {
      const tags: string[] = [];
      if (marks.subscript || marks.script === 'sub') tags.push('sub');
      if (marks.superscript || marks.script === 'sup') tags.push('sup');
      return tags.length > 0 ? { tags } : {};
    },
  },
  key: 'script',
});

export const BaseTextAlignPlugin = _defineCorePlugin({
  commands: ({ editor }) => ({
    setAlign: (align: string | undefined) =>
      applySelectionBlockProps(editor, () => ({ align, textAlign: align })),
  }),
  dom: {
    element: (el) => {
      const align =
        typeof el.textAlign === 'string'
          ? el.textAlign
          : typeof el.align === 'string'
            ? el.align
            : undefined;
      return align ? { style: { textAlign: align }, tag: 'p' } : { tag: 'p' };
    },
  },
  key: 'textAlign',
  options: { defaultAlign: 'left' },
});

export const SingleBlockPlugin = _defineCorePlugin({
  capabilities: () => [createSingleBlockCapability(false)],
  key: 'singleBlock',
});

export const SingleLinePlugin = _defineCorePlugin({
  capabilities: () => [createSingleBlockCapability(true)],
  key: 'singleLine',
});

export const TrailingBlockPlugin = _defineCorePlugin({
  capabilities: (options) => [
    createTrailingBlockCapability(
      typeof options.type === 'string' && options.type
        ? options.type
        : 'paragraph'
    ),
  ],
  key: 'trailingBlock',
  options: { type: 'paragraph' },
});

export interface CodeHighlightLowlight {
  readonly highlight: (
    lang: string,
    code: string
  ) => {
    readonly children: readonly any[];
  };
  readonly registered: (lang: string) => boolean;
}

export interface CodeHighlightPluginState {
  readonly defaultLanguage?: string | null;
  readonly lowlight: CodeHighlightLowlight | null;
}

function makeInlineMarkRule(
  match: RegExp,
  marks: Readonly<Record<string, unknown>>
): BaseInputRule {
  return {
    match,
    run: (editor, m, point) => {
      const full = m[0];
      const inner = m[1];
      if (!full || inner === undefined) return false;
      const start = point.offset - full.length;
      if (start < 0) return false;
      const leaf = editor.read.node(point.path, point.root);
      if (
        !leaf ||
        !isTextNode(leaf) ||
        start + full.length > leaf.text.length
      ) {
        return false;
      }
      const parentPath = point.path.slice(0, -1);
      const leafIdx = point.path.at(-1) ?? 0;
      const afterLen = leaf.text.length - full.length + inner.length;
      const committed = editor.tx((tx) => {
        tx.deleteText(point.path, start, full.length, point.root);
        tx.insertText(point.path, start, inner, point.root);
        const endOffset = start + inner.length;
        if (endOffset < afterLen) {
          tx.splitLeaf(point.path, endOffset, point.root);
        }
        if (start > 0) {
          tx.splitLeaf(point.path, start, point.root);
        }
        const markedPath: Path = [...parentPath, leafIdx + (start > 0 ? 1 : 0)];
        tx.setLeafMarks(markedPath, marks, point.root);
        const nextPoint: Point = {
          offset: inner.length,
          path: markedPath,
          ...(point.root !== undefined ? { root: point.root } : {}),
        };
        tx.setSelection({
          anchor: nextPoint,
          focus: nextPoint,
          kind: 'text',
          ...(point.root !== undefined ? { root: point.root } : {}),
        });
        tx.setStoredMarks(null);
      });
      return committed !== null;
    },
  };
}

function makeBlockPrefixRule(
  match: RegExp,
  getProps: (m: RegExpMatchArray) => Readonly<Record<string, unknown>>
): BaseInputRule {
  return {
    match,
    run: (editor, m, point) => {
      const full = m[0];
      if (!full || point.path.length < 2) return false;
      const start = point.offset - full.length;
      if (start < 0) return false;
      const blockPath = point.path.slice(0, -1);
      const committed = editor.tx((tx) => {
        tx.deleteText(point.path, start, full.length, point.root);
        tx.setNodeProps(blockPath, getProps(m), point.root);
        const nextPoint: Point = {
          offset: start,
          path: point.path,
          ...(point.root !== undefined ? { root: point.root } : {}),
        };
        tx.setSelection({
          anchor: nextPoint,
          focus: nextPoint,
          kind: 'text',
          ...(point.root !== undefined ? { root: point.root } : {}),
        });
      });
      return committed !== null;
    },
  };
}

function makeInlineLinkRule(
  match: RegExp,
  extract: (m: RegExpMatchArray) => {
    readonly label: string;
    readonly url: string;
  }
): BaseInputRule {
  return {
    match,
    run: (editor, m, point) => {
      const full = m[0];
      if (!full || point.path.length < 2) return false;
      const { label, url } = extract(m);
      const safeUrl = sanitizeInterchangeUrl(url);
      if (!safeUrl) return false;
      const start = point.offset - full.length;
      if (start < 0) return false;
      const leaf = editor.read.node(point.path, point.root);
      if (
        !leaf ||
        !isTextNode(leaf) ||
        start + full.length > leaf.text.length
      ) {
        return false;
      }
      const parentPath = point.path.slice(0, -1);
      const leafIdx = point.path.at(-1) ?? 0;
      const hasTrailing = start + full.length < leaf.text.length;
      const committed = editor.tx((tx) => {
        tx.deleteText(point.path, start, full.length, point.root);
        let insertIndex = leafIdx + 1;
        if (start === 0 && !hasTrailing) {
          tx.insertNodes(
            parentPath,
            leafIdx + 1,
            [
              { children: [{ text: label }], type: 'link', url: safeUrl },
              { text: '' },
            ],
            point.root
          );
          insertIndex = leafIdx + 2;
        } else {
          if (hasTrailing && start > 0) {
            tx.splitLeaf(point.path, start, point.root);
          }
          const linkIndex = start === 0 ? leafIdx : leafIdx + 1;
          const nodesToInsert: Descendant[] = hasTrailing
            ? [{ children: [{ text: label }], type: 'link', url: safeUrl }]
            : [
                { children: [{ text: label }], type: 'link', url: safeUrl },
                { text: '' },
              ];
          tx.insertNodes(parentPath, linkIndex, nodesToInsert, point.root);
          insertIndex = linkIndex + 1;
        }
        const afterPath: Path = [...parentPath, insertIndex];
        const nextPoint: Point = {
          offset: 0,
          path: afterPath,
          ...(point.root !== undefined ? { root: point.root } : {}),
        };
        tx.setSelection({
          anchor: nextPoint,
          focus: nextPoint,
          kind: 'text',
          ...(point.root !== undefined ? { root: point.root } : {}),
        });
      });
      return committed !== null;
    },
  };
}

export const BoldRules = Object.freeze({
  markdown: (opts?: { readonly variant?: '*' | '_' }) =>
    makeInlineMarkRule(
      opts?.variant === '_' ? /__([^_]+)__$/ : /\*\*([^*]+)\*\*$/,
      { bold: true }
    ),
});
export const ItalicRules = Object.freeze({
  markdown: (opts?: { readonly variant?: '*' | '_' }) =>
    makeInlineMarkRule(opts?.variant === '_' ? /_([^_]+)_$/ : /\*([^*]+)\*$/, {
      italic: true,
    }),
});
export const CodeRules = Object.freeze({
  markdown: () => makeInlineMarkRule(/`([^`]+)`$/, { code: true }),
});
export const StrikethroughRules = Object.freeze({
  markdown: () => makeInlineMarkRule(/~~([^~]+)~~$/, { strikethrough: true }),
});
export const HighlightRules = Object.freeze({
  markdown: (_opts?: { readonly variant?: string }) =>
    makeInlineMarkRule(/[=]=([^=]+)==$/, { highlight: true }),
});
export const ScriptRules = Object.freeze({
  markdown: (opts?: { readonly value?: ScriptValue }) =>
    makeInlineMarkRule(
      opts?.value === 'sup' ? /\^([^^]+)\^$/ : /~([^~]+)~$/,
      opts?.value === 'sup' ? { superscript: true } : { subscript: true }
    ),
});
export const MarkComboRules = Object.freeze({
  markdown: (_opts?: { readonly variant?: string }) =>
    makeInlineMarkRule(/\*\*\*([^*]+)\*\*\*$/, { bold: true, italic: true }),
});
export const HeadingRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) =>
    makeBlockPrefixRule(/^(#{1,6})\s$/, (m) => ({
      level: Math.min(6, Math.max(1, m[1]?.length ?? 1)),
      type: 'heading',
    })),
});
export const BlockquoteRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) =>
    makeBlockPrefixRule(/^>\s$/, () => ({ type: 'blockquote' })),
});
export const HorizontalRuleRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>): BaseInputRule => ({
    match: /^(?:---|___|\*\*\*)$/,
    run: (editor, m, point) => {
      const full = m[0];
      if (!full || point.path.length < 2) return false;
      const start = point.offset - full.length;
      if (start < 0) return false;
      const blockPath = point.path.slice(0, -1);
      const parentPath = blockPath.slice(0, -1);
      const blockIdx = blockPath.at(-1) ?? 0;
      const committed = editor.tx((tx) => {
        tx.deleteText(point.path, start, full.length, point.root);
        tx.setNodeProps(blockPath, { type: 'hr' }, point.root);
        tx.insertNodes(
          parentPath,
          blockIdx + 1,
          [{ children: [{ text: '' }], type: 'paragraph' }],
          point.root
        );
        const nextPath: Path = [...parentPath, blockIdx + 1, 0];
        const nextPoint: Point = {
          offset: 0,
          path: nextPath,
          ...(point.root !== undefined ? { root: point.root } : {}),
        };
        tx.setSelection({
          anchor: nextPoint,
          focus: nextPoint,
          kind: 'text',
          ...(point.root !== undefined ? { root: point.root } : {}),
        });
      });
      return committed !== null;
    },
  }),
});
export const CodeBlockRules = Object.freeze({
  autoImage: (_opts?: Record<string, unknown>): BaseInputRule => ({
    match: /^!\[([^\]]*)\]\(([^)]+)\)$/,
    run: (editor, m, point) => {
      const full = m[0];
      const safeUrl = sanitizeInterchangeUrl(m[2] ?? '');
      if (!full || !safeUrl || point.path.length < 2) return false;
      const start = point.offset - full.length;
      if (start < 0) return false;
      const blockPath = point.path.slice(0, -1);
      const committed = editor.tx((tx) => {
        tx.deleteText(point.path, start, full.length, point.root);
        tx.setNodeProps(
          blockPath,
          { alt: m[1] ?? '', type: 'img', url: safeUrl },
          point.root
        );
      });
      return committed !== null;
    },
  }),
  markdown: (_opts?: Record<string, unknown>) =>
    makeBlockPrefixRule(/^```([a-z0-9_-]*)\s$/i, (m) => ({
      ...(m[1] ? { lang: m[1] } : {}),
      type: 'code-block',
    })),
});
export const BulletedListRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) =>
    makeBlockPrefixRule(/^[-*+]\s$/, () => ({
      indent: 1,
      listType: 'disc',
      type: 'list',
    })),
});
export const OrderedListRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) =>
    makeBlockPrefixRule(/^\d+\.\s$/, () => ({
      indent: 1,
      listType: 'decimal',
      type: 'list',
    })),
});
export const TaskListRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) =>
    makeBlockPrefixRule(/^\[([ xX])\]\s$/, (m) => ({
      checked: m[1]?.toLowerCase() === 'x',
      indent: 1,
      listType: 'todo',
      type: 'list',
    })),
});
export const LinkRules = Object.freeze({
  autolink: (_opts?: Record<string, unknown>) =>
    makeInlineLinkRule(/https?:\/\/\S+$/, (m) => ({
      label: m[0],
      url: m[0],
    })),
  markdown: (_opts?: Record<string, unknown>) =>
    makeInlineLinkRule(/\[([^\]]+)\]\(([^)]+)\)$/, (m) => ({
      label: m[1] ?? m[2] ?? '',
      url: m[2] ?? '',
    })),
});

export function isDefined<T>(value: T | null | undefined): value is T {
  return value !== undefined && value !== null;
}

export function isUrl(value: string): boolean {
  return sanitizeInterchangeUrl(value) !== null;
}

export function getLinkHref(
  url: string | null | undefined,
  _options?: Record<string, unknown>
): string | undefined {
  if (!url) return undefined;
  return sanitizeInterchangeUrl(url) ?? undefined;
}

export const linkUrlValidation = Object.assign(
  (url: unknown): boolean => typeof url === 'string' && isUrl(url),
  {
    validate: (url: unknown): boolean => typeof url === 'string' && isUrl(url),
  }
);

export function isValidBookmarkSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug);
}

export function normalizeBookmarkSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function isParagraphBorder(value: unknown): value is ParagraphBorder {
  return typeof value === 'object' && value !== null;
}

export function normalizeParagraphBorder(
  value: unknown
): ParagraphBorder | undefined {
  if (!isParagraphBorder(value)) return undefined;
  return {
    ...(typeof value.color === 'string' ? { color: value.color } : {}),
    ...(typeof value.style === 'string' ? { style: value.style } : {}),
    ...(typeof value.width === 'number' && Number.isFinite(value.width)
      ? { width: Math.max(0, value.width) }
      : {}),
  };
}

export function isParagraphShading(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function normalizeParagraphTabStops(
  stops: unknown
): readonly ParagraphTabStop[] {
  if (!Array.isArray(stops)) return [];
  return [...(stops as readonly ParagraphTabStop[])]
    .filter((s) => s && Number.isFinite(s.positionPx) && s.positionPx >= 0)
    .sort((a, b) => a.positionPx - b.positionPx);
}

export function isPersistedDocument(
  value: unknown
): value is PersistedDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { children?: unknown }).children) &&
    typeof (value as { version?: unknown }).version === 'number'
  );
}

export function serializePlainText(
  nodes: DocumentValue | readonly Descendant[],
  options?: PlainTextDocumentOptions
): string {
  const list = Array.isArray(nodes) ? nodes : (nodes as DocumentValue).children;
  const sep = options?.blockSeparator ?? '\n';
  return list.map((n) => getPlainText([n])).join(sep);
}

export function canonicalDocumentDigest(doc: DocumentValue): string {
  const str = JSON.stringify(doc);
  let hash = 2_166_136_261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function defineStateField<T>(
  spec: EditorStateField<T>
): EditorStateField<T> {
  return Object.freeze(spec);
}

export function defineIndex<T, TArg = any>(
  name: string,
  spec: {
    readonly compute?: (
      ctx: {
        readonly index: (idx: any, arg?: any) => any;
        readonly nodes: import('../../core').ReadNodesHelper;
        readonly roots: () => ReadonlyArray<{
          readonly owners: readonly any[];
          readonly root: string;
        }>;
        readonly value: () => {
          readonly children: readonly ElementNode[];
          readonly meta?: DocumentValue['meta'];
          readonly records?: DocumentValue['records'];
          readonly roots?: DocumentValue['roots'];
          readonly [key: string]: unknown;
        };
      },
      key: TArg
    ) => T;
    readonly equals?: (a: T, b: T) => boolean;
    readonly keyed?: boolean | ((ctx: any, key: any) => any);
    readonly [key: string]: unknown;
  }
) {
  return Object.freeze({ ...spec, name });
}

export function defineEffect<TPayload = unknown>(name: string) {
  return Object.freeze({ name, __payload: undefined as unknown as TPayload });
}

export function defineCommand<TFn extends (...args: never[]) => unknown>(
  fn: TFn
): TFn;
export function defineCommand<TInput = any, TEditor = Editor>(
  name: string,
  spec: {
    readonly build: (ctx: {
      readonly editor: TEditor;
      readonly input: TInput;
      readonly state: {
        readonly nodes: import('../../core').ReadNodesHelper;
        readonly selection: any;
        readonly transaction: (
          fn: (tx: import('../../core').Transaction) => void
        ) => any;
        readonly [key: string]: unknown;
      };
      readonly [key: string]: unknown;
    }) => any;
    readonly [key: string]: unknown;
  }
): {
  readonly name: string;
  readonly spec: any;
  readonly [key: string]: unknown;
};
export function defineCommand(fnOrName: any, spec?: any): any {
  if (typeof fnOrName === 'string') {
    return Object.freeze({ name: fnOrName, spec });
  }
  return fnOrName;
}

export function defineInputRule<TMatch = any>(
  ruleOrName: string | BaseInputRule<TMatch>,
  maybeRule?: BaseInputRule<TMatch>
): BaseInputRule<TMatch>;
export function defineInputRule<TMatch = any>(
  plugin: { readonly key: string },
  rule: {
    readonly apply?: (
      ctx: {
        readonly editor: Editor;
        readonly tx: import('../../core').Transaction;
      },
      match: TMatch
    ) => any;
    readonly followUp?: (
      ctx: {
        readonly editor: Editor;
        readonly tx: import('../../core').Transaction;
      },
      match: TMatch
    ) => any;
    readonly resolve?: (
      context: InsertDataInputRuleReadContext
    ) => TMatch | undefined;
    readonly [key: string]: unknown;
  }
): BaseInputRule<TMatch>;
export function defineInputRule<TMatch = any>(
  ruleOrName: any,
  maybeRule?: any
): BaseInputRule<TMatch> {
  if (typeof ruleOrName === 'string') {
    return Object.freeze({ ...maybeRule, name: ruleOrName });
  }
  if (maybeRule !== undefined) {
    return Object.freeze({ ...maybeRule, plugin: ruleOrName });
  }
  return Object.freeze(ruleOrName);
}

export function createTextSubstitutionInputRule(
  matchOrOptions:
    | RegExp
    | {
        readonly from?: string;
        readonly match?: RegExp;
        readonly replace?: string;
        readonly to?: string;
        readonly [key: string]: unknown;
      },
  replacementArg?: string
): BaseInputRule {
  const match =
    matchOrOptions instanceof RegExp
      ? matchOrOptions
      : (matchOrOptions.match ?? new RegExp(matchOrOptions.from ?? '$^'));
  const replacement =
    replacementArg ??
    (matchOrOptions instanceof RegExp
      ? ''
      : (matchOrOptions.replace ?? matchOrOptions.to ?? ''));
  return {
    match,
    run: (editor, m, point) => {
      const len = m[0].length;
      const start = Math.max(0, point.offset - len);
      editor.tx((tx) => {
        tx.deleteText(point.path, start, len);
        tx.insertText(point.path, start, replacement);
      });
      return true;
    },
  };
}

export function matchDelimitedInline(
  textOrContext: string | InsertDataInputRuleReadContext,
  delimiterOrOptions: string | Record<string, unknown>
): {
  readonly content: string;
  readonly deleteRange: Range;
  readonly end: number;
  readonly start: number;
  readonly [key: string]: unknown;
} | null {
  const text =
    typeof textOrContext === 'string' ? textOrContext : textOrContext.text;
  const delimiter =
    typeof delimiterOrOptions === 'string'
      ? delimiterOrOptions
      : typeof delimiterOrOptions.delimiter === 'string'
        ? delimiterOrOptions.delimiter
        : typeof delimiterOrOptions.trigger === 'string'
          ? delimiterOrOptions.trigger
          : ':';
  const endIdx = text.lastIndexOf(delimiter);
  if (endIdx <= 0) return null;
  const startIdx = text.lastIndexOf(delimiter, endIdx - delimiter.length);
  if (startIdx === -1) return null;
  const path =
    typeof textOrContext === 'string' ? [0, 0] : textOrContext.point.path;
  return {
    content: text.slice(startIdx + delimiter.length, endIdx),
    deleteRange: {
      anchor: { offset: startIdx, path },
      focus: { offset: endIdx + delimiter.length, path },
    },
    end: endIdx + delimiter.length,
    start: startIdx,
  };
}

export function defineRecordSet(
  key: string,
  spec: Record<string, unknown> = {}
) {
  return Object.freeze({ key, name: key, spec });
}

export const editorCommands = Object.assign(
  <T extends Record<string, unknown>>(cmds: T): T => cmds,
  {
    addMark: 'addMark',
    delete: 'delete',
    deleteSlice: 'deleteSlice',
    insertBreak: 'insertBreak',
    insertNodes: 'insertNodes',
    insertText: 'insertText',
    removeMark: 'removeMark',
    removeNodes: 'removeNodes',
    replaceSlice: 'replaceSlice',
    select: 'select',
    setNodes: 'setNodes',
    splitNodes: 'splitNodes',
    toggleMark: 'toggleMark',
    unwrapNodes: 'unwrapNodes',
    wrapNodes: 'wrapNodes',
  } as Record<string, unknown>
);

const SLICE_READ_TOKENS = Object.freeze({
  export: 'slice.export',
  import: 'slice.import',
  landing: 'slice.landing',
  toString: () => 'slice',
});

export const editorReads = Object.assign(
  <T extends Record<string, unknown>>(reads: T): T => reads,
  {
    slice: SLICE_READ_TOKENS as any,
  }
);

export function getEditorRuntimeOwner(editor: Editor): Editor {
  return editor;
}

interface SharedEditorViewState {
  readonly listeners: Set<() => void>;
  readOnly: boolean | undefined;
  viewing: boolean | undefined;
}

const EDITOR_VIEW_STATE = new WeakMap<Editor, SharedEditorViewState>();

function getOrCreateViewState(editor: Editor): SharedEditorViewState {
  let entry = EDITOR_VIEW_STATE.get(editor);
  if (!entry) {
    entry = {
      listeners: new Set(),
      readOnly: undefined,
      viewing: undefined,
    };
    EDITOR_VIEW_STATE.set(editor, entry);
  }
  return entry;
}

function syncCoreViewState(
  editor: Editor,
  patch: {
    readonly focused?: boolean;
    readonly readOnly?: boolean;
    readonly root?: string;
    readonly viewing?: boolean;
  }
): void {
  setEditorViewState(editor, patch);
}

export function setEditorReadOnly(editor: Editor, readOnly: boolean): void {
  const entry = getOrCreateViewState(editor);
  if (entry.readOnly === readOnly) {
    syncCoreViewState(editor, { readOnly });
    return;
  }
  entry.readOnly = readOnly;
  syncCoreViewState(editor, { readOnly });
  for (const listener of entry.listeners) listener();
}

export function setEditorViewing(editor: Editor, viewing: boolean): void {
  const entry = getOrCreateViewState(editor);
  if (entry.viewing === viewing) {
    syncCoreViewState(editor, { viewing });
    return;
  }
  entry.viewing = viewing;
  syncCoreViewState(editor, { viewing });
  for (const listener of entry.listeners) listener();
}

export function getEditorReadOnlyState(editor: Editor): boolean | undefined {
  const local = EDITOR_VIEW_STATE.get(editor)?.readOnly;
  if (local !== undefined) return local;
  const withViewState = editor as Editor & {
    readonly getViewState?: () => { readonly readOnly?: boolean } | undefined;
  };
  return withViewState.getViewState?.()?.readOnly;
}

export function getEditorViewingState(editor: Editor): boolean | undefined {
  const local = EDITOR_VIEW_STATE.get(editor)?.viewing;
  if (local !== undefined) return local;
  const withViewState = editor as Editor & {
    readonly getViewState?: () => { readonly viewing?: boolean } | undefined;
  };
  return withViewState.getViewState?.()?.viewing;
}

export function subscribeEditorViewState(
  editor: Editor,
  listener: () => void
): () => void {
  const entry = getOrCreateViewState(editor);
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

export function createEditorView(
  editor: Editor,
  options?: EditorViewOptions
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: EditorViewOptions;
} {
  const opts: EditorViewOptions = options ?? {};
  let destroyed = false;
  const scopedReadOnly: boolean | undefined = opts.readOnly;
  const scopedRoot =
    typeof opts.root === 'string' &&
    opts.root.length > 0 &&
    opts.root !== 'main'
      ? opts.root
      : undefined;
  const rawProjection =
    (typeof opts.projection === 'string' ? opts.projection : undefined) ??
    (typeof opts.authored?.preview === 'string'
      ? opts.authored.preview
      : undefined);
  const projectionMode =
    rawProjection === 'accepted' || rawProjection === 'proposed'
      ? rawProjection
      : undefined;
  const scopedLens: Pick<_EditorLens, 'projectValue' | 'readOnly'> | undefined =
    (() => {
      const rawLens = opts.lens;
      if (!rawLens || rawLens === 'allow-all' || typeof rawLens !== 'object') {
        return undefined;
      }
      const rec = rawLens as Record<string, unknown>;
      if (typeof rec.projectValue === 'function') {
        return rawLens as Pick<_EditorLens, 'projectValue' | 'readOnly'>;
      }
      try {
        return _defineLens(rawLens);
      } catch {
        return undefined;
      }
    })();
  const hasProjection = Boolean(projectionMode || scopedLens);
  const scopedUserId =
    typeof opts.authorId === 'string'
      ? opts.authorId
      : opts.author &&
          typeof opts.author === 'object' &&
          typeof (opts.author as { id?: unknown }).id === 'string'
        ? (opts.author as { id: string }).id
        : typeof opts.author === 'string'
          ? opts.author
          : editor.userId;

  const viewUnsubscribers = new Set<() => void>();

  const isViewReadOnly = (): boolean =>
    destroyed ||
    (scopedReadOnly !== undefined
      ? scopedReadOnly
      : Boolean(
          scopedLens?.readOnly ||
          editor.read.readOnly?.() ||
          editor.read.view.isReadOnly()
        ));

  const isWriteBlocked = (): boolean => destroyed || isViewReadOnly();

  const resolveProjectedValue = (): DocumentValue => {
    let val: DocumentValue = editor.read.value();
    if (projectionMode) {
      try {
        val = projectAuthoredDocument(val, {
          projection: projectionMode,
        }).document;
      } catch {
        // fall back to unprojected authored value
      }
    }
    if (scopedLens) {
      try {
        val = scopedLens.projectValue(val);
      } catch {
        // fall back to unprojected lens value
      }
    }
    return val;
  };

  const resolveRootChildren = (root?: string): readonly Descendant[] => {
    const targetRoot = root ?? scopedRoot;
    if (hasProjection) {
      const proj = resolveProjectedValue();
      if (targetRoot && proj.roots && Object.hasOwn(proj.roots, targetRoot)) {
        return proj.roots[targetRoot];
      }
      return targetRoot ? [] : proj.children;
    }
    return editor.read.children(targetRoot);
  };

  const resolveProjectedNode = (at: Path, root?: string): Descendant | null => {
    if (at.length === 0) return null;
    let cur: Descendant | undefined = resolveRootChildren(root)[at[0]];
    for (let i = 1; i < at.length; i += 1) {
      if (!cur || !isElementNode(cur)) return null;
      cur = cur.children[at[i]];
    }
    return cur ?? null;
  };

  const collectNodeText = (node: Descendant): string =>
    isElementNode(node)
      ? node.children.map(collectNodeText).join('')
      : node.text;

  const scopedNodesIter = function* (
    nOpts?: import('../../core').ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> {
    const list = resolveRootChildren(nOpts?.root);
    const entries: Array<readonly [Descendant, Path]> = [];
    const walk = (nodes: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const item = nodes[i];
        const p = [...prefix, i];
        if (!nOpts?.match || nOpts.match(item, p)) {
          entries.push([item, p] as const);
        }
        if (isElementNode(item)) {
          walk(item.children, p);
        }
      }
    };
    walk(list, []);
    if (nOpts?.reverse) entries.reverse();
    for (const entry of entries) yield entry;
  };

  const scopedNodesHelper: Editor['read']['nodes'] =
    hasProjection || scopedRoot
      ? (Object.assign(scopedNodesIter, {
          ...editor.read.nodes,
          above: (nOpts?: import('../../core').ReadNodesOptions) => {
            const targetPath: Path | undefined = Array.isArray(nOpts?.at)
              ? nOpts.at
              : editor.read.selection()?.kind === 'text'
                ? (editor.read.selection() as { readonly anchor: Point }).anchor
                    .path
                : undefined;
            if (!targetPath) return undefined;
            for (let len = targetPath.length; len >= 1; len -= 1) {
              const p = targetPath.slice(0, len);
              const n = resolveProjectedNode(p, nOpts?.root);
              if (
                n &&
                isElementNode(n) &&
                (!nOpts?.match || nOpts.match(n, p))
              ) {
                return [n, p] as const;
              }
            }
            return undefined;
          },
          block: (nOpts?: {
            readonly at?: any;
            readonly match?: (node: ElementNode, path: Path) => boolean;
            readonly mode?: 'all' | 'highest' | 'lowest';
            readonly root?: string;
          }) => scopedNodesHelper.blocks(nOpts)[0],
          blocks: (nOpts?: {
            readonly at?: any;
            readonly match?: (node: ElementNode, path: Path) => boolean;
            readonly mode?: 'all' | 'highest' | 'lowest';
            readonly root?: string;
          }) => {
            const out: Array<readonly [ElementNode, Path]> = [];
            for (const [n, p] of scopedNodesIter({
              at: nOpts?.at,
              mode: nOpts?.mode,
              root: nOpts?.root,
            })) {
              if (isElementNode(n) && (!nOpts?.match || nOpts.match(n, p))) {
                out.push([n, p] as const);
              }
            }
            return out;
          },
          byId: (id: string | undefined, root?: string) => {
            if (!id) return undefined;
            for (const [node, path] of scopedNodesHelper.blocks({ root })) {
              if (node.id === id) {
                return {
                  key: editor.read.key(node, root ?? scopedRoot) ?? id,
                  node,
                  path,
                  root: root ?? scopedRoot,
                };
              }
            }
            return undefined;
          },
          byType: (
            type:
              | string
              | { readonly key: string }
              | ReadonlyArray<string | { readonly key: string }>,
            nOpts?: import('../../core').ReadNodesOptions
          ) => {
            const targetTypes = new Set(
              (Array.isArray(type) ? type : [type]).map((t) =>
                typeof t === 'string' ? t : t.key
              )
            );
            return scopedNodesHelper
              .blocks({
                ...nOpts,
                match: (n) => targetTypes.has(n.type),
              })
              .map(([node, path]) => ({ node, path }));
          },
          children: (at?: Path | Selection, root?: string) => {
            const path = Array.isArray(at) ? at : [];
            if (path.length === 0) return resolveRootChildren(root);
            const parent = resolveProjectedNode(path, root);
            return parent && isElementNode(parent) ? parent.children : [];
          },
          entries: scopedNodesIter as Editor['read']['nodes']['entries'],
          first: (at?: Path | Selection) => {
            const p = Array.isArray(at) ? at : [];
            const n =
              p.length === 0
                ? resolveRootChildren()[0]
                : resolveProjectedNode(p);
            return n ? ([n, p.length === 0 ? [0] : p] as const) : undefined;
          },
          fragment: () => resolveRootChildren(),
          get: ((
            at?: Path | Selection | NodeKey | Descendant | string,
            gOpts?: string | Record<string, unknown>
          ) => {
            const root =
              typeof gOpts === 'string'
                ? gOpts
                : typeof gOpts?.root === 'string'
                  ? gOpts.root
                  : undefined;
            if (Array.isArray(at)) {
              const found = resolveProjectedNode(at, root);
              return found ? ([found, at] as const) : undefined;
            }
            for (const [n, p] of scopedNodesIter({ root })) {
              if (n === at) return [n, p] as const;
              if (
                (typeof at === 'number' || typeof at === 'string') &&
                String(editor.read.key(n, root ?? scopedRoot)) === String(at)
              ) {
                return [n, p] as const;
              }
            }
            return undefined;
          }) as Editor['read']['nodes']['get'],
          last: () => {
            const kids = resolveRootChildren();
            const idx = kids.length - 1;
            return idx >= 0 ? ([kids[idx], [idx]] as const) : undefined;
          },
          leaf: (at?: Path | Selection) => {
            const n = Array.isArray(at) ? resolveProjectedNode(at) : null;
            return n && !isElementNode(n) ? n : null;
          },
          levels: scopedNodesIter,
          path: (at: Path | Descendant | NodeKey | string, root?: string) => {
            if (Array.isArray(at)) return at as Path;
            for (const [n, p] of scopedNodesIter({ root })) {
              if (n === at) return p;
              if (
                (typeof at === 'number' || typeof at === 'string') &&
                String(editor.read.key(n, root ?? scopedRoot)) === String(at)
              ) {
                return p;
              }
            }
            return null;
          },
          some: (nOpts?: import('../../core').ReadNodesOptions) =>
            !scopedNodesIter(nOpts).next().done,
          string: (at?: Path | Selection, root?: string) => {
            const n = Array.isArray(at) ? resolveProjectedNode(at, root) : null;
            return n
              ? collectNodeText(n)
              : resolveRootChildren(root).map(collectNodeText).join('\n');
          },
          toArray: (nOpts?: import('../../core').ReadNodesOptions) =>
            Array.from(scopedNodesIter(nOpts)),
        }) as Editor['read']['nodes'])
      : editor.read.nodes;

  const resolveProjectedRecords = (): Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  > =>
    hasProjection
      ? (resolveProjectedValue().records ?? {})
      : editor.read.records();

  const scopedRecords = Object.assign(() => resolveProjectedRecords(), {
    entries: (collection: any) => {
      const key =
        typeof collection === 'string'
          ? collection
          : String(collection?.key ?? collection?.name ?? '');
      const recs = resolveProjectedRecords();
      const col = Object.hasOwn(recs, key) ? recs[key] : undefined;
      return col ? Object.entries(col) : [];
    },
    get: (collection: any, id?: string) => {
      const key =
        typeof collection === 'string'
          ? collection
          : String(collection?.key ?? collection?.name ?? '');
      const recs = resolveProjectedRecords();
      const col = Object.hasOwn(recs, key) ? recs[key] : undefined;
      if (id === undefined) return col;
      return col && Object.hasOwn(col, id) ? col[id] : undefined;
    },
    list: (collection: any) => {
      const key =
        typeof collection === 'string'
          ? collection
          : String(collection?.key ?? collection?.name ?? '');
      const recs = resolveProjectedRecords();
      const col = Object.hasOwn(recs, key) ? recs[key] : undefined;
      return col ? Object.values(col) : [];
    },
  });

  const scopedRead = Object.assign(
    <T>(fn: (state: Editor['read']) => T): T => fn(scopedRead),
    {
      blockAt: (index: number, root?: string) => {
        const list = resolveRootChildren(root);
        return list[index] ?? null;
      },
      blockCount: (root?: string) => resolveRootChildren(root).length,
      children: (root?: string) => resolveRootChildren(root),
      chunks: (root?: string) =>
        hasProjection ? null : editor.read.chunks(root ?? scopedRoot),
      docVersion: () => editor.read.docVersion(),
      fragment: (fOpts?: any) =>
        hasProjection ? resolveRootChildren() : editor.read.fragment(fOpts),
      getField: <T = any>(field: { readonly initial: () => T }) =>
        editor.read.getField(field),
      history: editor.read.history,
      index: <T>(
        index: { readonly compute?: (ctx: any, arg?: any) => T },
        arg?: any
      ) => editor.read.index(index, arg),
      key: (at: any, root?: string) => editor.read.key(at, root ?? scopedRoot),
      lastCommit: () => editor.read.lastCommit(),
      marks: () => editor.read.marks(),
      meta: () =>
        hasProjection
          ? (resolveProjectedValue().meta ?? {})
          : editor.read.meta(),
      node: (at: Path, root?: string) =>
        hasProjection
          ? resolveProjectedNode(at, root)
          : editor.read.node(at, root ?? scopedRoot),
      nodes: scopedNodesHelper,
      persisted: () => resolveProjectedValue(),
      points: editor.read.points,
      ranges: editor.read.ranges,
      readOnly: () => isViewReadOnly(),
      record: (collection: string, id: string) => {
        if (hasProjection) {
          const recs = resolveProjectedRecords();
          const col = Object.hasOwn(recs, collection)
            ? recs[collection]
            : undefined;
          return col && Object.hasOwn(col, id) ? col[id] : undefined;
        }
        return editor.read.record(collection, id);
      },
      records: hasProjection ? scopedRecords : editor.read.records,
      revision: () => editor.read.revision(),
      root: (name: string) => {
        if (hasProjection) {
          const { roots } = resolveProjectedValue();
          return roots && Object.hasOwn(roots, name)
            ? roots[name]
            : (undefined as unknown as readonly Descendant[]);
        }
        return editor.read.root(name);
      },
      roots: () => {
        if (hasProjection) {
          const roots = resolveProjectedValue().roots ?? {};
          return Object.keys(roots).map((root) => ({ owners: [], root }));
        }
        return editor.read.roots();
      },
      get schema() {
        return editor.read.schema;
      },
      selection: editor.read.selection,
      selectionVersion: () => editor.read.selectionVersion(),
      text: {
        string: (at?: any, root?: string) =>
          hasProjection || scopedRoot
            ? scopedNodesHelper.string(at, root)
            : editor.read.text.string(at, root ?? scopedRoot),
      },
      transfer: {
        ...editor.read.transfer,
        check: (...args: any[]) =>
          isWriteBlocked()
            ? { admitted: false }
            : editor.read.transfer.check(...args),
      },
      value: () =>
        resolveProjectedValue() as ReturnType<Editor['read']['value']>,
      version: () => editor.read.version(),
      get view() {
        const baseView = editor.read.view;
        return {
          ...baseView,
          ...(hasProjection ? { children: resolveRootChildren() } : {}),
          isReadOnly: () => isViewReadOnly(),
          root: () => scopedRoot ?? baseView.root(),
        };
      },
    }
  ) as Editor['read'];

  const scopedTx: Editor['tx'] = (fn, meta) => {
    if (isWriteBlocked()) return null;
    const mergedMeta =
      scopedUserId && !meta?.userId ? { ...meta, userId: scopedUserId } : meta;
    return editor.tx(fn, mergedMeta);
  };

  const wrapReadOnlyGuardedObject = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(obj, prop, receiver) {
        const val = Reflect.get(obj, prop, receiver);
        if (typeof val === 'function') {
          return (...args: unknown[]) =>
            isWriteBlocked()
              ? withEditorReadOnlyGuard(editor, () =>
                  (val as (...a: unknown[]) => unknown).apply(obj, args)
                )
              : (val as (...a: unknown[]) => unknown).apply(obj, args);
        }
        return val;
      },
    });

  const wrapRefusingMutatorSurface = <T extends object>(
    target: T,
    refusedValue: unknown = false
  ): T =>
    new Proxy(target, {
      apply(fn, thisArg, args) {
        if (isWriteBlocked()) return refusedValue;
        return Reflect.apply(fn as (...a: unknown[]) => unknown, thisArg, args);
      },
      get(obj, prop, receiver) {
        const val = Reflect.get(obj, prop, receiver);
        if (typeof val === 'function') {
          return (...args: unknown[]) => {
            if (isWriteBlocked()) return refusedValue;
            return (val as (...a: unknown[]) => unknown).apply(obj, args);
          };
        }
        return val;
      },
    });

  const wrapGuardedApiNamespace = (raw: unknown): unknown => {
    if (!raw || typeof raw !== 'object') return raw;
    return wrapReadOnlyGuardedObject(raw);
  };

  const scopedDomApi: Editor['api']['dom'] = {
    ...editor.api.dom,
    isReadOnly: () => isViewReadOnly(),
    select: (target: unknown) => {
      if (isWriteBlocked()) return;
      editor.api.dom.select(target);
    },
  };

  const scopedApi = {
    deleteText: (...args: unknown[]) => {
      if (isWriteBlocked()) return null;
      return (editor.api.deleteText as (...a: unknown[]) => unknown)(...args);
    },
    dom: scopedDomApi,
    history: {
      canRedo: () => (isWriteBlocked() ? false : editor.api.history.canRedo()),
      canUndo: () => (isWriteBlocked() ? false : editor.api.history.canUndo()),
      pending: () => editor.api.history.pending?.() ?? null,
      record: (...args: unknown[]) => {
        if (isWriteBlocked()) return;
        editor.api.history.record?.(...args);
      },
      redo: () => (isWriteBlocked() ? false : editor.api.history.redo()),
      register: (...args: unknown[]) => {
        if (isWriteBlocked()) return () => {};
        return editor.api.history.register?.(...args) ?? (() => {});
      },
      undo: () => (isWriteBlocked() ? false : editor.api.history.undo()),
    },
    html: {
      parseDocument: (html: string, pOpts?: Record<string, unknown>) =>
        editor.api.html.parseDocument(html, pOpts),
      parseSlice: (html: string, pOpts?: Record<string, unknown>) =>
        editor.api.html.parseSlice(html, pOpts),
      serialize: (sOpts?: Record<string, unknown>) =>
        sOpts === undefined && (hasProjection || scopedRoot)
          ? editor.api.html.serialize({ children: resolveRootChildren() })
          : editor.api.html.serialize(sOpts),
    },
    insertNodes: (...args: unknown[]) => {
      if (isWriteBlocked()) return null;
      return (editor.api.insertNodes as (...a: unknown[]) => unknown)(...args);
    },
    insertText: (...args: unknown[]) => {
      if (isWriteBlocked()) return null;
      return (editor.api.insertText as (...a: unknown[]) => unknown)(...args);
    },
    react: editor.api.react,
    removeNodes: (...args: unknown[]) => {
      if (isWriteBlocked()) return null;
      return (editor.api.removeNodes as (...a: unknown[]) => unknown)(...args);
    },
    setNodes: (...args: unknown[]) => {
      if (isWriteBlocked()) return null;
      return (editor.api.setNodes as (...a: unknown[]) => unknown)(...args);
    },
    setSelection: (...args: unknown[]) => {
      if (isWriteBlocked()) return null;
      return (editor.api.setSelection as (...a: unknown[]) => unknown)(...args);
    },
    transfer: {
      check: () => ({ admitted: !isWriteBlocked() }),
      copy: (dataTransfer?: {
        setData?: (type: string, value: string) => void;
      }) => {
        if (hasProjection || scopedRoot) {
          const text = scopedRead.text.string();
          const html = scopedApi.html.serialize().data;
          dataTransfer?.setData?.('text/plain', text);
          dataTransfer?.setData?.('text/html', html);
          return;
        }
        editor.api.transfer.copy(dataTransfer);
      },
      cut: (dataTransfer?: {
        setData?: (type: string, value: string) => void;
      }) => {
        if (isWriteBlocked()) return;
        editor.api.transfer.cut(dataTransfer);
      },
      insertData: (dataTransfer?: { getData?: (type: string) => string }) => {
        if (isWriteBlocked()) return;
        editor.api.transfer.insertData(dataTransfer);
      },
      paste: (dataTransfer?: { getData?: (type: string) => string }) => {
        if (isWriteBlocked()) return;
        editor.api.transfer.paste(dataTransfer);
      },
    },
  } as unknown as Editor['api'];

  // Preserve lazy getters on view.api without eagerly evaluating them during createEditorView
  for (const lazyKey of ['localSync', 'markdown', 'sync'] as const) {
    Object.defineProperty(scopedApi, lazyKey, {
      configurable: true,
      enumerable: true,
      get() {
        return wrapGuardedApiNamespace(editor.api[lazyKey]);
      },
      set(val: unknown) {
        if (isWriteBlocked()) return;
        (editor.api as Record<string, unknown>)[lazyKey] = val;
      },
    });
  }

  // Forward any additional custom property descriptors on editor.api without triggering getters
  const definedApiKeys = new Set(Object.keys(scopedApi));
  for (const [k, desc] of Object.entries(
    Object.getOwnPropertyDescriptors(editor.api)
  )) {
    if (definedApiKeys.has(k)) continue;
    if (desc.get || desc.set) {
      Object.defineProperty(scopedApi, k, {
        configurable: true,
        enumerable: desc.enumerable ?? true,
        get() {
          return wrapGuardedApiNamespace(
            (editor.api as Record<string, unknown>)[k]
          );
        },
        ...(desc.set
          ? {
              set(val: unknown) {
                if (isWriteBlocked()) return;
                (editor.api as Record<string, unknown>)[k] = val;
              },
            }
          : {}),
      });
    } else if (typeof desc.value === 'function') {
      Object.defineProperty(scopedApi, k, {
        configurable: true,
        enumerable: desc.enumerable ?? true,
        value: (...args: unknown[]) => {
          if (isWriteBlocked()) return null;
          return (desc.value as (...a: unknown[]) => unknown).apply(
            editor.api,
            args
          );
        },
        writable: true,
      });
    } else {
      Object.defineProperty(scopedApi, k, desc);
    }
  }

  const makeScopedUpdate = (
    boundMeta?: import('../../core').CommitMeta
  ): Editor['update'] => {
    const mergeMeta = (
      extra?: import('../../core').CommitMeta
    ): import('../../core').CommitMeta | undefined =>
      boundMeta || extra ? { ...boundMeta, ...extra } : undefined;
    const runScoped = (
      fn: (t: import('../../core').Transaction) => void,
      extra?: import('../../core').CommitMeta
    ) => scopedTx(fn, mergeMeta(extra));

    const helper: Editor['update'] = Object.assign(
      ((fnOrOptions: any, maybeFn?: any) => {
        if (isWriteBlocked()) return null;
        if (typeof fnOrOptions === 'function') {
          return runScoped(fnOrOptions);
        }
        if (typeof maybeFn === 'function') {
          return runScoped(maybeFn, fnOrOptions);
        }
        return makeScopedUpdate(mergeMeta(fnOrOptions));
      }) as Editor['update'],
      {
        break: {},
        command: {},
        history: {
          withoutMerging: (fn: () => void) => {
            if (isWriteBlocked()) return;
            editor.update.history.withoutMerging(fn);
          },
          withoutSaving: (fn: () => void) => {
            if (isWriteBlocked()) return;
            editor.update.history.withoutSaving(fn);
          },
        },
        marks: {
          set: (
            path: Path,
            marks: Readonly<Record<string, unknown>>,
            root?: string
          ) =>
            runScoped((t) => {
              t.setLeafMarks(path, marks, root ?? scopedRoot);
            }),
        },
        nodes: {
          insert: (
            nodes: Descendant | readonly Descendant[],
            nOpts?: { readonly at?: Path | Descendant; readonly root?: string }
          ) =>
            runScoped((t) => {
              const list = Array.isArray(nodes) ? nodes : [nodes];
              const targetRoot = nOpts?.root ?? scopedRoot;
              const resolvedAt = Array.isArray(nOpts?.at)
                ? nOpts.at
                : nOpts?.at
                  ? (scopedRead.nodes.path(nOpts.at, targetRoot) ?? [0])
                  : [0];
              t.insertNodes(
                resolvedAt.slice(0, -1),
                resolvedAt.at(-1) ?? 0,
                list,
                targetRoot
              );
            }),
          remove: (nOpts?: {
            readonly at?: Path | Descendant;
            readonly root?: string;
          }) =>
            runScoped((t) => {
              const targetRoot = nOpts?.root ?? scopedRoot;
              const resolvedAt = Array.isArray(nOpts?.at)
                ? nOpts.at
                : nOpts?.at
                  ? scopedRead.nodes.path(nOpts.at, targetRoot)
                  : null;
              if (!resolvedAt || resolvedAt.length === 0) return;
              t.removeNodes(
                resolvedAt.slice(0, -1),
                resolvedAt.at(-1) ?? 0,
                1,
                targetRoot
              );
            }),
          set: (
            props: Readonly<Record<string, unknown>>,
            nOpts?: { readonly at?: Path | Descendant; readonly root?: string }
          ) =>
            runScoped((t) => {
              const targetRoot = nOpts?.root ?? scopedRoot;
              const resolvedAt = Array.isArray(nOpts?.at)
                ? nOpts.at
                : nOpts?.at
                  ? scopedRead.nodes.path(nOpts.at, targetRoot)
                  : null;
              if (!resolvedAt) return;
              t.setNodeProps(resolvedAt, props, targetRoot);
            }),
          unset: (
            keys: string | readonly string[],
            nOpts?: { readonly at?: Path | Descendant; readonly root?: string }
          ) =>
            runScoped((t) => {
              const targetRoot = nOpts?.root ?? scopedRoot;
              const resolvedAt = Array.isArray(nOpts?.at)
                ? nOpts.at
                : nOpts?.at
                  ? scopedRead.nodes.path(nOpts.at, targetRoot)
                  : null;
              if (!resolvedAt) return;
              t.nodes.unset(keys, { at: resolvedAt, root: targetRoot });
            }),
        },
        result: <T>(
          fnOrOptions:
            | ((tx: import('../../core').Transaction) => T)
            | import('../../core').CommitMeta,
          maybeFn?: (tx: import('../../core').Transaction) => T
        ): import('../../core').EditorUpdateResult<T> => {
          if (isWriteBlocked()) {
            return {
              commit: null,
              reason: destroyed ? 'destroyed' : 'read-only',
              status: 'refused',
            };
          }
          let out!: T;
          let commit: Commit | null = null;
          if (typeof fnOrOptions === 'function') {
            commit = runScoped((t) => {
              out = fnOrOptions(t);
            });
          } else if (typeof maybeFn === 'function') {
            commit = runScoped((t) => {
              out = maybeFn(t);
            }, fnOrOptions);
          }
          if (commit) {
            return { commit, status: 'committed', value: out };
          }
          return { commit: null, status: 'refused', value: out };
        },
        selection: {
          set: (selection: import('../../core').Selection | null) =>
            runScoped((t) => {
              t.setSelection(selection);
            }),
        },
        slice: {},
        text: {
          delete: (
            pathOrOpts?: Path | Record<string, unknown>,
            offset?: number,
            length?: number,
            root?: string
          ) => {
            if (isWriteBlocked()) return null;
            return editor.update.text.delete(
              pathOrOpts,
              offset,
              length,
              root ?? scopedRoot
            );
          },
          insert: (
            pathOrText: Path | string,
            offsetOrOpts?: number | Record<string, unknown>,
            text?: string,
            root?: string
          ) => {
            if (isWriteBlocked()) return null;
            return editor.update.text.insert(
              pathOrText,
              offsetOrOpts,
              text,
              root ?? scopedRoot
            );
          },
        },
        value: {
          replace: (next: DocumentValue | readonly Descendant[]) =>
            runScoped((t) => {
              t.value.replace(next);
            }),
        },
      }
    );
    return helper;
  };

  const scopedUpdate = makeScopedUpdate();

  const wrapPluginStore = <
    TStore extends { readonly set: (...a: any[]) => any },
  >(
    store: TStore
  ): TStore => ({
    ...store,
    set: (...args: unknown[]) => {
      if (isWriteBlocked()) return;
      store.set(...args);
    },
  });

  const wrapPluginInstance = <THandle extends { readonly key: string }>(
    inst: import('../../core').PluginInstanceAccess<THandle>
  ): import('../../core').PluginInstanceAccess<THandle> => {
    const guardedApi =
      inst.api && typeof inst.api === 'object'
        ? wrapReadOnlyGuardedObject(inst.api as object)
        : inst.api;
    const guardedCommands =
      inst.commands && typeof inst.commands === 'object'
        ? wrapRefusingMutatorSurface(inst.commands as object, false)
        : inst.commands;
    const guardedDo =
      inst.do && typeof inst.do === 'object'
        ? wrapRefusingMutatorSurface(inst.do as object, false)
        : inst.do;
    const guardedUpdateSurface =
      inst.update &&
      (typeof inst.update === 'function' || typeof inst.update === 'object')
        ? wrapRefusingMutatorSurface(
            Object.assign(
              (uOpts?: Record<string, unknown>) =>
                isWriteBlocked()
                  ? guardedCommands
                  : wrapRefusingMutatorSurface(
                      (
                        inst.update as (
                          o?: Record<string, unknown>
                        ) => Record<string, unknown>
                      )(uOpts),
                      false
                    ),
              inst.update
            ),
            false
          )
        : inst.update;

    return {
      ...inst,
      api: guardedApi as typeof inst.api,
      commands: guardedCommands as typeof inst.commands,
      do: guardedDo as typeof inst.do,
      state: wrapPluginStore(inst.state),
      store: wrapPluginStore(inst.store),
      update: guardedUpdateSurface,
      viewStore: wrapPluginStore(inst.viewStore),
    };
  };

  const view: Editor & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly getViewState?: () => { readonly readOnly?: boolean };
    readonly options: EditorViewOptions;
  } = {
    _resolvePlugin: (key, handle) => {
      const access = editor._resolvePlugin(key, handle);
      return {
        ...access,
        api:
          access.api && typeof access.api === 'object'
            ? wrapReadOnlyGuardedObject(access.api as object)
            : access.api,
        do:
          access.do && typeof access.do === 'object'
            ? wrapRefusingMutatorSurface(access.do as object, false)
            : access.do,
        state: wrapPluginStore(access.state),
      };
    },
    anchor: (target, aOpts) => editor.anchor(target, aOpts),
    api: scopedApi,
    applySteps: (steps, meta) => {
      if (isWriteBlocked()) return null;
      return editor.applySteps(steps, meta);
    },
    attach: (lazyPlugins) => {
      if (isWriteBlocked()) return;
      editor.attach(lazyPlugins);
    },
    can: Object.assign(
      (fn: Parameters<Editor['can']>[0]) =>
        isWriteBlocked() ? false : editor.can(fn),
      {
        command: (...args: unknown[]) =>
          isWriteBlocked() ? false : editor.can.command(...args),
      }
    ),
    createAnchor: (point, root) =>
      editor.createAnchor(point, root ?? scopedRoot),
    createRangeAnchor: (anchor, focus, root) =>
      editor.createRangeAnchor(anchor, focus, root ?? scopedRoot),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const unsub of viewUnsubscribers) unsub();
      viewUnsubscribers.clear();
    },
    editor,
    getPort: (token) => editor.getPort(token),
    getSession: () => editor.getSession(),
    getViewState: () => ({ readOnly: isViewReadOnly() }),
    id: editor.id,
    key: editor.key,
    get kit() {
      return editor.kit;
    },
    lastCommit: () => editor.lastCommit(),
    options: opts,
    plugin: (handle) => wrapPluginInstance(editor.plugin(handle)),
    read: scopedRead,
    root: (name) => {
      const targetRoot = name ?? scopedRoot ?? 'main';
      return {
        api: scopedApi,
        children: () => scopedRead.root(targetRoot) ?? [],
        name: targetRoot,
        node: (path) => scopedRead.node(path, targetRoot),
        read: scopedRead,
        tx: (fn, meta) =>
          scopedTx((t) => {
            const scoped: import('../../core').RootTransaction = {
              deleteText: (p, off, len) =>
                t.deleteText(p, off, len, targetRoot),
              insertNodes: (p, idx, nodes) =>
                t.insertNodes(p, idx, nodes, targetRoot),
              insertText: (p, off, text) =>
                t.insertText(p, off, text, targetRoot),
              joinNodes: (p) => t.joinNodes(p, targetRoot),
              moveNode: (from, to) =>
                t.moveNode(from, to, targetRoot, targetRoot),
              removeNodes: (p, idx, count) =>
                t.removeNodes(p, idx, count, targetRoot),
              setLeafMarks: (p, marks) => t.setLeafMarks(p, marks, targetRoot),
              setNodeProps: (p, props) => t.setNodeProps(p, props, targetRoot),
              splitNode: (p, pos, props) =>
                t.splitNode(p, pos, props, targetRoot),
            };
            fn(scoped);
          }, meta),
      };
    },
    subscribe: (listener) => {
      if (destroyed) return () => {};
      const unsub = editor.subscribe(listener);
      viewUnsubscribers.add(unsub);
      return () => {
        viewUnsubscribers.delete(unsub);
        unsub();
      };
    },
    subscribeCommit: (listener) => {
      if (destroyed) return () => {};
      const unsub = editor.subscribeCommit(listener);
      viewUnsubscribers.add(unsub);
      return () => {
        viewUnsubscribers.delete(unsub);
        unsub();
      };
    },
    swapSession: (next) => {
      if (isWriteBlocked()) return editor.getSession();
      return editor.swapSession(next);
    },
    tx: scopedTx,
    update: scopedUpdate,
    use: ((handle: Parameters<Editor['use']>[0]) => {
      const access = handle.of(editor);
      return {
        ...access,
        api:
          access.api && typeof access.api === 'object'
            ? wrapReadOnlyGuardedObject(access.api as object)
            : access.api,
        do:
          access.do && typeof access.do === 'object'
            ? wrapRefusingMutatorSurface(access.do as object, false)
            : access.do,
        state: wrapPluginStore(access.state),
      };
    }) as Editor['use'],
    userId: scopedUserId,
  };

  if (scopedReadOnly !== undefined) {
    const viewEntry = getOrCreateViewState(view);
    viewEntry.readOnly = scopedReadOnly;
  }

  return view;
}

let branchCounter = 0;

export function createBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch {
  branchCounter += 1;
  let destroyed = false;
  let id: string;
  let branchEditor: Editor;

  if (typeof editorOrId === 'string') {
    id = editorOrId;
    const raw = valueOrOptions as DocumentValue | undefined;
    const initialVal: DocumentValue = raw?.children
      ? cloneValue(raw)
      : { children: [] };
    branchEditor = _createCoreEditor(_createCoreKit([]), initialVal, { id });
  } else {
    id = `branch_${editorOrId.id}_${branchCounter}`;
    const initialVal = cloneValue(editorOrId.read.value());
    branchEditor = _createCoreEditor(editorOrId.kit, initialVal, {
      id,
      ...(editorOrId.userId ? { userId: editorOrId.userId } : {}),
    });
    const branchSession = branchEditor.getSession() as unknown as {
      docVersion: number;
      version: number;
    };
    branchSession.docVersion = editorOrId.read.docVersion();
    branchSession.version = editorOrId.read.version();
  }

  const baseDestroy = branchEditor.destroy;
  const branch = Object.defineProperties(
    branchEditor as unknown as Record<string, unknown>,
    {
      destroy: {
        configurable: true,
        enumerable: true,
        value: () => {
          if (destroyed) return;
          destroyed = true;
          baseDestroy();
        },
        writable: true,
      },
      id: {
        configurable: true,
        enumerable: true,
        value: id,
        writable: false,
      },
      value: {
        configurable: true,
        enumerable: true,
        get(): DocumentValue {
          return destroyed ? { children: [] } : branchEditor.read.value();
        },
      },
    }
  );

  return branch as unknown as EditorBranch;
}

function resolveDefaultTextPoint(editor: Editor): Point {
  const sel = editor.read.selection();
  if (sel?.kind === 'text') {
    return sel.focus;
  }
  const children = editor.read.children();
  const lastBlockIdx = Math.max(0, children.length - 1);
  const lastBlock = children[lastBlockIdx];
  if (lastBlock && isElementNode(lastBlock) && lastBlock.children.length > 0) {
    const lastLeafIdx = lastBlock.children.length - 1;
    const lastLeaf = lastBlock.children[lastLeafIdx];
    if (lastLeaf && isTextNode(lastLeaf)) {
      return {
        offset: lastLeaf.text.length,
        path: [lastBlockIdx, lastLeafIdx],
      };
    }
  }
  return { offset: 0, path: [0, 0] };
}

export function openSpeculativeLane(
  editor: Editor,
  idOrOptions: string | Record<string, unknown> = 'speculative'
): SpeculativeLane {
  const id =
    typeof idOrOptions === 'string'
      ? idOrOptions
      : typeof idOrOptions.id === 'string'
        ? idOrOptions.id
        : 'speculative';
  let hypothesisTail =
    typeof idOrOptions === 'object' &&
    typeof idOrOptions.hypothesisTail === 'string'
      ? idOrOptions.hypothesisTail
      : '';
  let anchor: Point = resolveDefaultTextPoint(editor);
  let active = true;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    abort: () => {
      if (!active) return;
      active = false;
      hypothesisTail = '';
      emit();
    },
    commit: () => {
      if (!active) return false;
      active = false;
      const tail = hypothesisTail;
      hypothesisTail = '';
      if (tail.length > 0) {
        const targetPoint = resolveDefaultTextPoint(editor);
        const leaf = editor.read.node(targetPoint.path, targetPoint.root);
        if (leaf && isTextNode(leaf)) {
          const offset = Math.max(
            0,
            Math.min(targetPoint.offset, leaf.text.length)
          );
          editor.tx((tx) => {
            tx.insertText(targetPoint.path, offset, tail, targetPoint.root);
            const after: Point = {
              offset: offset + tail.length,
              path: targetPoint.path,
              ...(targetPoint.root !== undefined
                ? { root: targetPoint.root }
                : {}),
            };
            tx.setSelection({
              anchor: after,
              focus: after,
              kind: 'text',
              ...(targetPoint.root !== undefined
                ? { root: targetPoint.root }
                : {}),
            });
          });
        }
      }
      emit();
      return true;
    },
    revise: (nextTail?: string | Record<string, unknown>) => {
      if (!active) return;
      if (typeof nextTail === 'string') {
        hypothesisTail = nextTail;
      } else if (nextTail && typeof nextTail.hypothesisTail === 'string') {
        ({ hypothesisTail } = nextTail);
      }
      anchor = resolveDefaultTextPoint(editor);
      emit();
    },
    snapshot: () => ({
      active,
      anchor,
      hypothesisTail,
      id,
      status: active ? 'active' : 'closed',
      value: editor.read.value(),
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createSpeculativeDecorationSource<TWidget = any, TTail = any>(
  laneOrOptions:
    | SpeculativeLane
    | {
        readonly filter?: (snapshot: SpeculativeLaneSnapshot) => boolean;
        readonly id?: string;
        readonly lane?: SpeculativeLane;
        readonly render?: (snapshot: SpeculativeLaneSnapshot<TTail>) => TWidget;
        readonly [key: string]: unknown;
      }
): DecorationSource {
  const lane: SpeculativeLane | undefined =
    'snapshot' in laneOrOptions && typeof laneOrOptions.snapshot === 'function'
      ? (laneOrOptions as SpeculativeLane)
      : 'lane' in laneOrOptions
        ? (laneOrOptions.lane as SpeculativeLane | undefined)
        : undefined;
  const filterFn =
    'filter' in laneOrOptions && typeof laneOrOptions.filter === 'function'
      ? laneOrOptions.filter
      : undefined;

  const computeDecorations = (): readonly Decoration[] => {
    if (!lane) return [];
    const snap = lane.snapshot();
    if (!snap.active) return [];
    if (filterFn && !filterFn(snap)) return [];
    const tail =
      typeof snap.hypothesisTail === 'string' ? snap.hypothesisTail : '';
    if (tail.length === 0) return [];
    const pt: Point = (snap.anchor as Point | undefined) ?? {
      offset: 0,
      path: [0, 0],
    };
    return [
      {
        anchor: pt,
        attributes: {
          'data-speculative-id': snap.id,
          'data-speculative-tail': tail,
        },
        focus: pt,
        key: `speculative:${snap.id}`,
        kind: 'mark',
        range: { anchor: pt, focus: pt },
      },
    ];
  };

  const subscribeLane = (listener: () => void): (() => void) => {
    const sub = lane?.subscribe as ((cb: () => void) => () => void) | undefined;
    return typeof sub === 'function' ? sub(listener) : () => {};
  };

  const fn = () => computeDecorations();
  return Object.assign(fn, {
    getDecorations: computeDecorations,
    id:
      'id' in laneOrOptions && typeof laneOrOptions.id === 'string'
        ? laneOrOptions.id
        : lane?.snapshot().id,
    observe: ({ refresh }: { readonly refresh: (opts?: any) => void }) =>
      subscribeLane(() => refresh()),
    read: () => computeDecorations(),
    subscribe: subscribeLane,
  });
}

export function captureTextQuoteAnchor(editor: Editor, range: Range) {
  const base = captureTextQuoteAnchorInNodes(editor.read.children(), range);
  if (!base) return null;
  return {
    ...base,
    quote: {
      exact: base.exact ?? '',
      prefix: base.prefix,
      suffix: base.suffix,
    },
  };
}

export type RelocatedTextQuoteAnchor =
  | {
      readonly confidence?: number;
      readonly match?: 'exact' | 'fuzzy';
      readonly range: Range;
      readonly status: 'exact' | 'fuzzy';
    }
  | {
      readonly confidence?: number;
      readonly range?: undefined;
      readonly status: 'orphaned';
    };

export function relocateTextQuoteAnchor(
  editor: Editor,
  anchor: TextQuoteAnchor,
  _options?: Record<string, unknown>
): RelocatedTextQuoteAnchor {
  const res = relocateTextQuoteAnchorInNodes(editor.read.children(), anchor);
  if (res.status === 'found' || res.status === 'exact') {
    return {
      confidence: res.confidence,
      match: 'exact',
      range: res.range,
      status: 'exact',
    };
  }
  if (res.status === 'fuzzy' && res.range) {
    return {
      confidence: res.confidence,
      match: 'fuzzy',
      range: res.range,
      status: 'fuzzy',
    };
  }
  return { status: 'orphaned' };
}

export const revealTarget = Object.assign(
  (_editor: Editor, _target: unknown): boolean => true,
  {
    of: (handler: (viewEditor: Editor, target: any) => boolean | void) =>
      handler,
  }
);

export const target = Object.assign(<T>(value: T): T => value, {
  all: () => Object.freeze({ kind: 'all' as const }),
  and: (...targets: readonly any[]) =>
    Object.freeze({ kind: 'and' as const, targets: [...targets] }),
  group: (name: string) =>
    Object.freeze({ group: name, kind: 'group' as const }),
  not: (inner: any) => Object.freeze({ inner, kind: 'not' as const }),
  or: (...targets: readonly any[]) =>
    Object.freeze({ kind: 'or' as const, targets: [...targets] }),
  parent: (inner: any) => Object.freeze({ inner, kind: 'parent' as const }),
  types: (types: readonly string[]) =>
    Object.freeze({ kind: 'types' as const, types: [...types] }),
});

export function transferVeto(reason: string) {
  return Object.freeze({ allow: false as const, reason });
}

export function locateAt(index: number, ..._keys: string[]) {
  return Object.freeze({ index });
}

export function txLocate<TFn extends (...args: never[]) => unknown>(
  _locator: unknown,
  fn: TFn
): TFn {
  return fn;
}

export interface PropertyFieldOptions {
  readonly default?: any;
  readonly omitDefault?: boolean;
  readonly required?: boolean;
  readonly validate?: (value: unknown) => boolean;
  readonly validationVersion?: number;
  readonly [key: string]: unknown;
}

export const property = Object.freeze({
  array: <T = any>(
    opts?: PropertyFieldOptions | ((v: unknown) => boolean)
  ) => ({
    __valueType: undefined as unknown as readonly T[],
    kind: 'array' as const,
    opts,
  }),
  boolean: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) => ({
    __valueType: undefined as unknown as boolean,
    kind: 'boolean' as const,
    opts,
  }),
  enum: <const TValues extends readonly string[]>(
    values: TValues,
    opts?: PropertyFieldOptions
  ) => ({
    ...opts,
    __valueType: undefined as unknown as TValues[number],
    kind: 'enum' as const,
    values,
  }),
  json: <T = any>(
    opts?:
      | {
          readonly default?: T;
          readonly omitDefault?: boolean;
          readonly required?: boolean;
          readonly validate?:
            | ((value: unknown) => value is T)
            | ((value: unknown) => boolean);
          readonly validationVersion?: number;
          readonly [key: string]: unknown;
        }
      | ((v: unknown) => v is T)
      | ((v: unknown) => boolean)
  ) => ({
    __valueType: undefined as unknown as T,
    kind: 'json' as const,
    opts,
  }),
  number: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) => ({
    __valueType: undefined as unknown as number,
    kind: 'number' as const,
    opts,
  }),
  object: <T = Record<string, unknown>>(
    opts?: PropertyFieldOptions | ((v: unknown) => boolean)
  ) => ({
    __valueType: undefined as unknown as T,
    kind: 'object' as const,
    opts,
  }),
  string: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) => ({
    __valueType: undefined as unknown as string,
    kind: 'string' as const,
    opts,
  }),
});

export const schema = Object.freeze({
  content: Object.freeze({
    all: (...args: unknown[]) => ({ args, kind: 'all' as const }),
    any: (...args: unknown[]) => ({ args, kind: 'any' as const }),
    choice: (...args: unknown[]) => ({ args, kind: 'choice' as const }),
    element: (...args: unknown[]) => ({ args, kind: 'element' as const }),
    not: (...args: unknown[]) => ({ args, kind: 'not' as const }),
    optional: (...args: unknown[]) => ({ args, kind: 'optional' as const }),
    prefix: (...args: unknown[]) => ({ args, kind: 'prefix' as const }),
    repeat: (...args: unknown[]) => ({ args, kind: 'repeat' as const }),
    sequence: (...args: unknown[]) => ({ args, kind: 'sequence' as const }),
    types: (...args: unknown[]) => ({ args, kind: 'types' as const }),
  }),
  element: Object.freeze({
    block: (...args: unknown[]) => ({ args, kind: 'block' as const }),
    inline: (...args: unknown[]) => ({ args, kind: 'inline' as const }),
    textBlock: (...args: unknown[]) => ({ args, kind: 'textBlock' as const }),
    void: (...args: unknown[]) => ({ args, kind: 'void' as const }),
  }),
  elementProperty: (...args: unknown[]) => ({
    args,
    kind: 'elementProperty' as const,
  }),
});
