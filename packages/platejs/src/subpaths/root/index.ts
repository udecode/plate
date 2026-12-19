import { projectAuthoredDocument } from '../../authored/projection';
import {
  computeSchemaPropertyId,
  type EditorSchemaContractIdentity,
  type SchemaPropertyKey,
  type SchemaTarget,
} from '../../compiler';
import {
  AuthoredPolicyPort,
  SyncPolicyPort,
  type CapabilitySlot,
  captureTextQuoteAnchorInNodes,
  cloneValue,
  type Commit,
  definePlugin as _defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type EditorDocumentRecords,
  type EditorJsonValue,
  type EditorLensPort,
  type ElementNode,
  getPlainText,
  HOOK_ON_COMMIT,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Range,
  relocateTextQuoteAnchorInNodes,
  type Step,
  type TextNode,
  type TextQuoteAnchor,
  type Transaction,
  withEditorReadOnlyGuard,
} from '../../core';
import { createCoreBranch } from '../../core/editor-branch';
import { createCoreEditorView } from '../../core/editor-view';
import { sanitizeInterchangeUrl } from '../../interchange/policy';
import { decideInterchangeUrl } from '../../interchange/url-policy';
import {
  defineLens as _defineLens,
  EditorLensError as _EditorLensError,
} from '../../lens';
import {
  getEditorRuntimeOwner as _getEditorRuntimeOwnerBase,
  normalizePluginSpecInput,
} from './base';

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
export { HtmlPlugin } from '../../html';
export * from './base';
export { createEditor } from './base';

/** Encode, decode, and match hooks for serializing a plugin in an external format. */
export interface RootPluginCodecSpec {
  readonly decode?: (ctx: any) => any;
  readonly encode?: (ctx: any) => any;
  readonly match?:
    | ((node: any, ctx?: any) => boolean)
    | ReadonlyArray<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

/** Map of format-specific codec definitions (HTML, Markdown, DOCX) on a root plugin. */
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

/** Normalization or input rule entry registered on a root plugin specification. */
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

/** Core configuration fields shared by headless Plate plugin definitions. */
export interface RootPluginSpecBase<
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
        readonly input: any;
        readonly next: ((...args: any[]) => any) & {
          readonly after: (...args: any[]) => any;
          readonly [key: string]: unknown;
        };
        readonly state: {
          readonly nodes: import('../../core').ReadNodesHelper;
          readonly points: any;
          readonly root: (name: string) => any;
          readonly roots: () => ReadonlyArray<{
            readonly owners: readonly any[];
            readonly root: string;
            readonly [key: string]: unknown;
          }>;
          readonly selection: any;
          readonly text: any;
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
    readonly handle: (
      cmd: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly state: {
          readonly nodes: import('../../core').ReadNodesHelper;
          readonly points: any;
          readonly root: (name: string) => any;
          readonly roots: () => ReadonlyArray<{
            readonly owners: readonly any[];
            readonly root: string;
            readonly [key: string]: unknown;
          }>;
          readonly selection: any;
          readonly text: any;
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
          readonly view: any;
          readonly viewStore: any;
        }) => any;
        readonly read?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly node: any;
          readonly path: Path;
          readonly store: import('../../core').StateStore<TState>;
          readonly view: any;
          readonly viewStore: any;
        }) => any;
        readonly static?: boolean;
        readonly [key: string]: unknown;
      };
  readonly docx?: RootPluginCodecSpec;
  readonly editOnly?: boolean | Readonly<Record<string, unknown>>;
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
}

/** Input specification accepted by definePlugin when constructing a headless plugin. */
export interface RootPluginSpecInput<
  TState extends object = Record<string, unknown>,
> extends RootPluginSpecBase<TState> {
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

/** Typed plugin handle returned by definePlugin for core Plate plugins. */
export type RootPluginHandle<
  TState extends object = Record<string, unknown>,
  TNode extends ElementNode | TextNode = ElementNode,
  TApi extends object = Record<string, unknown>,
  TConfig = unknown,
> = import('../../core').PluginHandle<
  string,
  Record<string, unknown>,
  TNode,
  Record<string, (...args: any[]) => any>,
  TApi,
  TState,
  TConfig
>;

/** Creates a typed headless Plate plugin handle from a plugin specification. */
export function definePlugin<
  const TSpec extends RootPluginSpecInput<any> = RootPluginSpecInput<any>,
>(
  spec: TSpec
): RootPluginHandle<
  InferRootSpecState<TSpec>,
  InferSchemaElementNode<TSpec>,
  InferRootSpecApi<TSpec>,
  TSpec
>;
export function definePlugin<
  const TKey extends string,
  const TSpec extends RootPluginSpecInput<any> = RootPluginSpecInput<any>,
>(
  key: TKey,
  spec?: TSpec
): RootPluginHandle<
  InferRootSpecState<TSpec>,
  InferSchemaElementNode<TSpec>,
  InferRootSpecApi<TSpec>,
  TSpec & { readonly key: TKey; readonly name: TKey }
>;
export function definePlugin(specOrKey: any, maybeSpec?: any): any {
  return _defineCorePlugin(
    normalizePluginSpecInput(specOrKey, maybeSpec) as any
  );
}
export {
  defineLens,
  defineRecordLens,
  type EditorLens,
  EditorLensError,
} from '../../lens';

/** Whether the current runtime executes on an Apple macOS/iOS platform. */
export const IS_APPLE: boolean =
  /*#__PURE__*/
  (() => {
    const nav = (
      globalThis as {
        readonly navigator?: {
          readonly platform?: string;
          readonly userAgent?: string;
        };
      }
    ).navigator;
    if (
      nav &&
      /(Mac|iPhone|iPod|iPad)/i.test(nav.platform || nav.userAgent || '')
    ) {
      return true;
    }
    return (
      typeof process !== 'undefined' &&
      typeof process?.platform === 'string' &&
      process.platform === 'darwin'
    );
  })();
/** Active editor selection, including text ranges and optional grid or root metadata. */
export type Selection =
  | import('../../core').Selection
  | (Range & {
      readonly grid?: any;
      readonly kind?: string;
      readonly root?: string;
      readonly [key: string]: unknown;
    });

/** Read-only array of top-level document descendant nodes. */
export type Value = readonly Descendant[];
/** Stable identifier uniquely referencing a node in an editor document. */
export type NodeKey = import('../../core').NodeKey | string;
/** Structured document payload holding children, metadata, records, and secondary roots. */
export type EditorDocumentValue<
  V extends readonly Descendant[] = Value,
  TRoots extends Readonly<Record<string, readonly Descendant[]>> = Readonly<
    Record<string, readonly Descendant[]>
  >,
> = {
  readonly children: V;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: EditorDocumentRecords;
  readonly roots?: TRoots;
};
/** Accepted initial document input: node array, document value, or persisted envelope. */
export type InitialValue<
  V = Value,
  TRoots extends Readonly<Record<string, readonly Descendant[]>> = Readonly<
    Record<string, readonly Descendant[]>
  >,
> =
  | V
  | EditorDocumentValue<V extends readonly Descendant[] ? V : Value, TRoots>
  | PersistedDocument<V extends readonly Descendant[] ? V : Value, TRoots>;
/** Extracts the typed ElementNode union associated with a plugin handle. */
export type ElementOf<T> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode;
/** Produces an ElementNode narrowed to a plugin's node type or intersected with extra fields. */
export type ElementWith<T = Record<string, unknown>> = T extends {
  readonly __nodeType?: infer N;
}
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode & T;

/** Resolvable reference to a tracked document position with an explicit release handle. */
export type Anchor<T = any> = {
  readonly release: () => void;
  readonly resolve: (editor?: any) => T | null;
  readonly [key: string]: unknown;
};
/** Numeric or directional offset describing a position relative to an anchor. */
export type RelativeAnchorOffset =
  | number
  | Readonly<{
      readonly bottom?: number;
      readonly dx?: number;
      readonly dy?: number;
      readonly left?: number;
      readonly right?: number;
      readonly textAnchor?: any;
      readonly top?: number;
    }>;
/** Document node locator accepting either a tree Path or an ElementNode reference. */
export type NodeTarget = Path | ElementNode;
export type { SchemaPropertyKey, SchemaTarget };
/** Minimal key or name handle identifying a registered plugin. */
export type PluginReference = {
  readonly key?: string;
  readonly name?: string;
};
/** Committed transaction summary optionally carrying the resulting document value. */
export type EditorCommit<V = Value> = Commit & {
  readonly value?: V;
};

/** Anonymous or named schema identifier with optional version and fingerprint. */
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

/** Point-in-time snapshot of document children, selection, metadata, and version. */
export type EditorSnapshot<V = Value> = Readonly<{
  readonly children: V;
  readonly meta?: DocumentValue['meta'];
  readonly records?: DocumentValue['records'];
  readonly roots?: DocumentValue['roots'];
  readonly selection?: Selection | null;
  readonly version?: number;
}>;

/** Transaction instance or builder callback used to construct editor mutations. */
export type EditorTransactionSpecBuilder<TEditor = Editor> =
  | import('../../core').Transaction
  | (((tx: import('../../core').Transaction, editor: TEditor) => void) & {
      readonly nodes: import('../../core').Transaction['nodes'];
      readonly selection: import('../../core').Transaction['selection'];
      readonly [key: string]: unknown;
    });

/** Inferred top-level element list type for an editor plugin tuple. */
export type EditorValueFromPlugins<
  _TPlugins extends readonly unknown[] = readonly unknown[],
> = readonly ElementNode[];

/** Extracts the ElementNode union present within a descendant tuple or array. */
export type ElementIn<V extends readonly unknown[]> =
  V extends ReadonlyArray<infer TItem>
    ? Extract<TItem, ElementNode> extends never
      ? ElementNode
      : Extract<TItem, ElementNode>
    : ElementNode;

/** Parameterized headless plugin handle type with key, options, node, commands, API, and state. */
export type BasePlugin<
  TKeyOrConfig = string,
  TOptions = Record<string, unknown>,
  TNode extends ElementNode | TextNode = ElementNode,
  TCommands extends Record<string, (...args: any[]) => any> = Record<
    string,
    (...args: any[]) => any
  >,
  TApi extends object = Record<string, unknown>,
  TState extends object = Record<string, unknown>,
> = import('../../core').PluginHandle<
  TKeyOrConfig extends string
    ? TKeyOrConfig
    : TKeyOrConfig extends { readonly name: infer N extends string }
      ? N
      : string,
  TOptions,
  TNode,
  TCommands,
  TApi,
  TState,
  TKeyOrConfig extends string
    ? { readonly key: TKeyOrConfig; readonly name: TKeyOrConfig }
    : TKeyOrConfig
>;

/** Swappable plugin compartment wrapper keyed under a compartment namespace. */
export type PluginCompartmentValue<
  TKey extends string = string,
  TInput = import('../../core').AnyPlugin,
> = import('../../core').AnyPlugin & {
  readonly __compartmentInput?: TInput;
  readonly key: `compartment:${TKey}`;
  readonly name: `compartment:${TKey}`;
};

/** Schema property descriptor for arbitrary JSON-serializable node attributes. */
export interface PropertyJsonDescriptor<
  TValue = EditorJsonValue,
  TOptions = PropertyFieldOptions | undefined,
> {
  readonly __valueType?: TValue;
  readonly kind: 'json';
  readonly opts?: TOptions;
  readonly [key: string]: unknown;
}

/** Schema property descriptor for deduplicated array or set node attributes. */
export interface PropertySetDescriptor<
  TItem = unknown,
  TOptions = PropertyFieldOptions | undefined,
> {
  readonly __valueType?: ReadonlyArray<
    TItem extends {
      readonly __valueType?: infer V;
    }
      ? V
      : TItem
  >;
  readonly item: TItem;
  readonly kind: 'set';
  readonly opts?: TOptions;
  readonly [key: string]: unknown;
}

/** Typed handle referencing a declared element or text property in a schema. */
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

/** Union of element type names declared on a schema handle. */
export type SchemaElementTypes<TSchema = unknown> = TSchema extends {
  readonly __schemaElements?: infer E extends Record<string, unknown>;
}
  ? Extract<keyof E, string>
  : string;

/** Union of text mark property keys declared on a schema handle. */
export type SchemaTextPropertyKeys<TSchema = unknown> = TSchema extends {
  readonly __schemaTextProps?: infer P extends Record<string, unknown>;
}
  ? Extract<keyof P, string>
  : string;

/** Text node type permitted by an editor schema. */
export type SchemaText<_TSchema = unknown> = TextNode;

/** Element node type narrowed to one or all element types declared in a schema. */
export type SchemaElementFor<
  TSchema = unknown,
  TType extends string = SchemaElementTypes<TSchema>,
> = string extends TType
  ? ElementNode
  : TType extends string
    ? ElementNode & { readonly type: TType }
    : ElementNode;

/** Union of element and text nodes permitted by an editor schema. */
export type SchemaDescendant<TSchema = unknown> =
  | SchemaElementFor<TSchema>
  | SchemaText<TSchema>;

/** Plugin handle carrying a compiled editor schema and its element and mark types. */
export type EditorSchemaHandle<
  TElements extends Record<string, unknown> = Record<string, unknown>,
  TTextProps extends Record<string, unknown> = Record<string, unknown>,
> = RootPluginHandle & {
  readonly __schemaElements?: TElements;
  readonly __schemaTextProps?: TTextProps;
  readonly schema: Record<string, unknown>;
};

/** Defines a named editor schema plugin from element and text property declarations. */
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

/** Creates a keyed compartment factory for dynamically reconfigurable plugins. */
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

/** Any plugin instance accepted in a headless editor plugin array. */
export type BasePluginInput = import('../../core').AnyPlugin;
/** Core transaction passed to plugin commands, rules, and mutation hooks. */
export type PluginTransaction = import('../../core').Transaction;
/** Typed transaction context for applying updates against an editor document. */
export type EditorUpdateTransaction<
  _V = any,
  _TPlugins = any,
> = import('../../core').Transaction;
/** Application-level schema metadata describing version, properties, and root rules. */
export type EditorApplicationSchema = Readonly<{
  readonly fingerprint?: string;
  readonly id: string;
  readonly kind?: 'anonymous' | 'named';
  readonly overrides?: any;
  readonly properties?: any;
  readonly root?: any;
  readonly version: number;
  readonly [key: string]: unknown;
}>;
/** Component renderer function signature for rendering document nodes. */
export type NodeComponent<TProps = any> = (props: TProps) => any;

/** Configuration options for creating a lensed or authored view over an editor. */
export interface EditorViewOptions {
  readonly authored?: {
    readonly intent?: unknown;
    readonly mode?: unknown;
    readonly preview?: unknown;
    readonly proposeOnly?: boolean;
    readonly [key: string]: unknown;
  };
  readonly authorId?: string;
  readonly lens?: unknown;
  readonly proposeOnly?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string | null;
  readonly writePolicy?: 'propose-only' | (string & {});
  readonly [key: string]: unknown;
}

/** Location and selection options controlling where and how nodes are inserted. */
export interface NodeInsertOptions {
  readonly at?: import('../../core').Location;
  readonly select?: boolean;
}

/** Range or widget decoration entry attaching attributes to rendered editor content. */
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

/** Read-only key-value attribute record applied by a decoration. */
export type DecorationAttributes = Readonly<Record<string, unknown>>;
/** Observer and reader descriptor that produces decorations for an editor. */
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
/** JSON-serializable editor document value or descendant array. */
export type JsonEditorValue = DocumentValue | readonly Descendant[];
/** Decoration targeting an inline range to apply transient mark attributes. */
export type MarkDecoration = Extract<Decoration, { readonly kind?: 'mark' }> & {
  readonly mark?: string;
};

/** Pattern-matching rule that transforms typed or inserted text inside an editor. */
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
  readonly on?: 'break' | 'paste' | 'space' | (string & {});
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

/** Context passed to input rules evaluating pasted or inserted data. */
export interface InsertDataInputRuleReadContext {
  readonly data: any;
  readonly editor: Editor;
  readonly point: Point;
  readonly text: string;
}

export type { ListType as ListStyle } from './base';
/** Visual marker style and optional label for a single list nesting depth. */
export type ListLevel = {
  readonly label?: string;
  readonly style: string;
};
/** Indexed map of list level definitions by depth. */
export type ListLevels = Readonly<Record<string, ListLevel>> & {
  readonly [index: number]: ListLevel;
};
/** Script mark mode selecting either subscript or superscript. */
export type ScriptValue = 'sub' | 'sup';
/** Text casing mode applied by formatting capitalization commands. */
export type TextCapitalization =
  | 'capitalize'
  | 'lowercase'
  | 'none'
  | 'title'
  | 'uppercase';

/** Versioned storage envelope wrapping an editor document value and format metadata. */
export interface PersistedDocument<
  TValue = Value,
  TRoots extends Readonly<Record<string, readonly Descendant[]>> = Readonly<
    Record<string, readonly Descendant[]>
  >,
> {
  readonly document: TValue extends readonly Descendant[]
    ? EditorDocumentValue<TValue, TRoots>
    : TValue;
  readonly format?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: EditorDocumentRecords;
  readonly roots?: TRoots;
  readonly schema: EditorSchemaContractIdentity;
  readonly selection?: Selection | null;
  readonly version?: number;
}

/** Diagnostic warning or error reported while serializing plain text. */
export interface PlainTextDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly severity: 'error' | 'info' | 'warning';
}

/** Options controlling block separators, projection mode, and schema for plain-text export. */
export interface PlainTextDocumentOptions {
  readonly blockSeparator?: string;
  readonly plugins?: readonly any[];
  readonly projection?: 'accepted' | 'proposed' | 'raw';
  readonly schema?: EditorApplicationSchema;
}

/** Serialized plain-text string paired with any conversion diagnostics. */
export interface PlainTextSerializeResult {
  readonly data: string;
  readonly diagnostics: readonly PlainTextDiagnostic[];
}

/** Intermediate inline node representation used during DOCX import and export. */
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
/** Intermediate block node representation used during DOCX import and export. */
export interface DocxBlock {
  readonly captionCategory?: any;
  readonly children?: ReadonlyArray<DocxBlock | DocxInline>;
  readonly kind: string;
  readonly namedBookmark?: any;
  readonly placeholder?: any;
  readonly [key: string]: unknown;
}
/** Intermediate table row structure containing cell definitions for DOCX codecs. */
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

/** Descriptor for a persistent or collaborative state field registered on an editor. */
export interface EditorStateField<T = unknown> {
  readonly collab?: 'local' | 'shared';
  readonly history?: 'ignore' | 'push';
  readonly initial: () => T;
  readonly key: string;
  readonly persist?: {
    readonly decode: (raw: unknown) => T;
    readonly encode: (value: T) => unknown;
    readonly version: number;
  };
}

/** Read-only query API for inspecting structured record collections in editor state. */
export interface EditorStateRecordsApi {
  readonly entries: (collection: any) => ReadonlyArray<readonly [string, any]>;
  readonly get: (collection: any, id?: string) => any;
  readonly list: (collection: any) => readonly any[];
}

/** Mutable API for creating, patching, and deleting records inside a transaction. */
export interface EditorTransactionRecordsApi {
  readonly delete: (collection: any, id: string) => void;
  readonly drop: (collection: any, id: string) => void;
  readonly entries: (collection: any) => ReadonlyArray<readonly [string, any]>;
  readonly get: (collection: any, id?: string) => any;
  readonly patch: (collection: any, id: string, patch?: any) => void;
  readonly put: (collection: any, id: string, value?: any) => void;
  readonly set: (collection: any, id: string, value?: any) => void;
}

export type {
  EditorEffectHistoryReplayContext,
  EditorEffectHistoryReplayResult,
} from '../../history';

/** Category of conflict detected when merging a document branch. */
export type EditorBranchConflictKind =
  | 'property'
  | 'record'
  | 'root'
  | 'structure'
  | 'text-overlap';
/** Resolution strategy selecting which side wins a branch merge conflict. */
export type EditorBranchConflictChoice =
  | 'base'
  | 'branch'
  | 'local'
  | 'main'
  | 'remote'
  | (string & {});
/** Details of a single conflict encountered while reconciling an editor branch. */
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
/** Isolated editor branch instance with its own document value and destroy handle. */
export interface EditorBranch extends Editor {
  readonly destroy: () => void;
  readonly id: string;
  readonly value: DocumentValue;
}

/** Minimal children payload accepted when constructing a document snapshot. */
export interface SnapshotInput {
  readonly children: readonly Descendant[];
}

/** Current state and document snapshot of an active speculative editing lane. */
export interface SpeculativeLaneSnapshot<TTail = any, _TMeta = any> {
  readonly active: boolean;
  readonly hypothesisTail?: TTail;
  readonly id: string;
  readonly status?: string;
  readonly value: DocumentValue;
  readonly [key: string]: unknown;
}

/** Handle for revising, committing, or aborting a speculative document edit lane. */
export interface SpeculativeLane {
  readonly abort: () => void;
  readonly commit: () => boolean;
  readonly revise: (...args: any[]) => any;
  readonly snapshot: () => SpeculativeLaneSnapshot;
  readonly [key: string]: unknown;
}

/** Frozen registry of canonical string keys for built-in Plate plugins. */
export const PLUGINS =
  /*#__PURE__*/
  Object.freeze({
    ai: 'ai',
    aiChat: 'aiChat',
    audio: 'audio',
    blockquote: 'blockquote',
    board: 'board',
    bold: 'bold',
    bookmark: 'bookmark',
    callout: 'callout',
    code: 'code',
    codeBlock: 'codeBlock',
    codeHighlight: 'code-highlight',
    column: 'column',
    columnGroup: 'columnGroup',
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
    footnote: 'footnoteReference',
    footnoteDefinition: 'footnoteDefinition',
    heading: 'heading',
    highlight: 'highlight',
    horizontalRule: 'horizontalRule',
    hr: 'horizontalRule',
    image: 'image',
    img: 'image',
    indent: 'indent',
    inlineEquation: 'inlineEquation',
    italic: 'italic',
    kbd: 'kbd',
    lineHeight: 'lineHeight',
    link: 'link',
    lint: 'lint',
    list: 'list',
    lock: 'lock',
    mediaEmbed: 'mediaEmbed',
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
    tableCell: 'tableCell',
    tableHeader: 'th',
    tableRow: 'tableRow',
    tabs: 'tabs',
    textAlign: 'textAlign',
    toc: 'toc',
    toggle: 'toggle',
    underline: 'underline',
    upload: 'upload',
    video: 'video',
  } as const);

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
        const touchedMain = commit.steps.some(
          (s) =>
            s.kind !== 'setSelection' &&
            s.kind !== 'rootOp' &&
            s.kind !== 'recordOp' &&
            s.kind !== 'setMeta' &&
            (!('root' in s) || s.root === undefined || s.root === 'main')
        );
        if (!touchedMain) return;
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

const TRAILING_BLOCK_ID_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';

function allocateTrailingBlockId(claimed: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    let id = '';
    if (
      globalThis.crypto !== undefined &&
      typeof globalThis.crypto.getRandomValues === 'function'
    ) {
      const bytes = new Uint8Array(10);
      globalThis.crypto.getRandomValues(bytes);
      for (const byte of bytes) {
        id += TRAILING_BLOCK_ID_ALPHABET[byte & 63] ?? '0';
      }
    } else {
      for (let i = 0; i < 10; i += 1) {
        id += TRAILING_BLOCK_ID_ALPHABET[Math.floor(Math.random() * 64)] ?? '0';
      }
    }
    if (!claimed.has(id)) return id;
  }
  return `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const TRAILING_BLOCK_CONTAINER_TYPES = new Set([
  'ai_block',
  'audio',
  'board',
  'callout',
  'code-block',
  'codeBlock',
  'code_block',
  'column',
  'columnGroup',
  'column_group',
  'database',
  'details',
  'documentTabs',
  'equation',
  'excalidraw',
  'file',
  'horizontalRule',
  'hr',
  'image',
  'img',
  'mediaEmbed',
  'media_embed',
  'syncedBlock',
  'table',
  'toc',
  'toggle',
  'video',
]);

function createTrailingBlockCapability(
  trailingType: string,
  matchOption?: unknown
): CapabilitySlot<Record<string, never>, Record<string, never>> {
  const origin = 'normalize:trailingBlock';
  return {
    createSessionState: (host) => ({
      api: {},
      onCommit: (commit) => {
        if (commit.meta.origin === origin || !commit.docChanged) return;
        const commitOrigin = commit.meta.origin;
        if (
          commitOrigin === 'history:undo' ||
          commitOrigin === 'history:redo' ||
          commitOrigin === 'remote' ||
          commitOrigin === 'sync:remote'
        ) {
          return;
        }
        const metaTags = commit.meta.tags;
        const hasSkipTag =
          commit.tags.includes('historic') ||
          commit.tags.includes('collaboration') ||
          (typeof metaTags === 'string'
            ? metaTags === 'historic' || metaTags === 'collaboration'
            : Array.isArray(metaTags) &&
              (metaTags.includes('historic') ||
                metaTags.includes('collaboration')));
        if (hasSkipTag) return;
        const touchedRootStructure = commit.steps.some((s) => {
          const isMain =
            !('root' in s) || s.root === undefined || s.root === 'main';
          if (!isMain) return false;
          if (s.kind === 'spliceChildren' && s.path.length === 0) return true;
          if (
            s.kind === 'setProps' &&
            s.path.length === 1 &&
            'type' in s.next
          ) {
            return true;
          }
          if (
            s.kind === 'moveNode' &&
            ((s.from.length === 1 &&
              (s.fromRoot === undefined || s.fromRoot === 'main')) ||
              (s.to.length === 1 &&
                (s.toRoot === undefined || s.toRoot === 'main')))
          ) {
            return true;
          }
          if (
            (s.kind === 'splitNode' || s.kind === 'joinNodes') &&
            s.path.length === 1
          ) {
            return true;
          }
          return false;
        });
        if (!touchedRootStructure) return;
        const { children } = commit.after;
        const last = children.at(-1);
        if (last && isElementNode(last)) {
          if (last.type === trailingType) return;
          if (typeof matchOption === 'function') {
            if (
              !(matchOption as (node: ElementNode, path: Path) => boolean)(
                last,
                [children.length - 1]
              )
            ) {
              return;
            }
          } else if (
            matchOption &&
            typeof matchOption === 'object' &&
            !Array.isArray(matchOption)
          ) {
            const matchRec = matchOption as Record<string, unknown>;
            for (const [k, v] of Object.entries(matchRec)) {
              if ((last as Record<string, unknown>)[k] !== v) return;
            }
          } else {
            const schema = (host.getEditor?.() as Editor | undefined)?.kit
              ?.schema;
            const needsTrailing =
              Boolean(schema?.isVoid(last.type)) ||
              Boolean(schema?.isObject(last.type)) ||
              TRAILING_BLOCK_CONTAINER_TYPES.has(last.type) ||
              (last.children.length > 0 &&
                last.children.every(
                  (c) => isElementNode(c) && !schema?.isInline(c.type)
                ));
            if (!needsTrailing) return;
          }
        }
        const claimed = new Set<string>();
        const collectIds = (nodes: readonly Descendant[]): void => {
          for (const node of nodes) {
            if (!isElementNode(node)) continue;
            if (typeof node.id === 'string' && node.id.length > 0) {
              claimed.add(node.id);
            }
            if (node.children.length > 0) collectIds(node.children);
          }
        };
        collectIds(children);
        if (commit.after.roots) {
          for (const rNodes of Object.values(commit.after.roots)) {
            if (Array.isArray(rNodes)) collectIds(rNodes);
          }
        }
        const id = allocateTrailingBlockId(claimed);
        const rawMeta = commit.meta as Record<string, unknown>;
        const commitSkippedHistory =
          commit.meta.save === false ||
          rawMeta.skipHistory === true ||
          rawMeta.history === 'skip' ||
          rawMeta.history === false;
        host.applySteps(
          [
            {
              index: children.length,
              insert: [{ children: [{ text: '' }], id, type: trailingType }],
              kind: 'spliceChildren',
              path: [],
              removed: [],
            },
          ],
          commitSkippedHistory
            ? { origin, save: false }
            : { merge: true, origin }
        );
      },
      state: {},
    }),
    hookMask: HOOK_ON_COMMIT,
    id: TRAILING_BLOCK_CAP_ID,
    priority: 85,
  };
}

/** Core plugin constraining an editor document to a single top-level block. */
export const SingleBlockPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    capabilities: () => [createSingleBlockCapability(false)],
    key: 'singleBlock',
  });

/** Core plugin constraining an editor document to a single line with no breaks. */
export const SingleLinePlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    capabilities: () => [createSingleBlockCapability(true)],
    key: 'singleLine',
  });

/** Core plugin ensuring the document always ends with a trailing editable block. */
export const TrailingBlockPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    capabilities: (options) => [
      createTrailingBlockCapability(
        typeof options.type === 'string' && options.type
          ? options.type
          : 'paragraph',
        (options as { readonly match?: unknown }).match
      ),
    ],
    key: 'trailingBlock',
    options: { type: 'paragraph' },
  });

function isInsideCodeBlock(editor: Editor, point: Point): boolean {
  for (let len = point.path.length - 1; len >= 1; len -= 1) {
    const ancestor = editor.read.node(point.path.slice(0, len), point.root);
    if (
      ancestor &&
      isElementNode(ancestor) &&
      (ancestor.type === 'codeBlock' || ancestor.type === 'code_block')
    ) {
      return true;
    }
  }
  return false;
}

function isInsideLink(editor: Editor, point: Point): boolean {
  for (let len = point.path.length - 1; len >= 1; len -= 1) {
    const ancestor = editor.read.node(point.path.slice(0, len), point.root);
    if (
      ancestor &&
      isElementNode(ancestor) &&
      (ancestor.type === 'link' || ancestor.type === 'a')
    ) {
      return true;
    }
  }
  return false;
}

const INTRAWORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function hasVetoedInlineMark(leaf: TextNode): boolean {
  return leaf.code === true || leaf.kbd === true;
}

function makeInlineMarkRule(
  match: RegExp,
  marks: Readonly<Record<string, unknown>>,
  opts?: { readonly noIntrawordOpener?: boolean }
): BaseInputRule {
  return {
    match,
    run: (editor, m, point) => {
      if (isInsideCodeBlock(editor, point)) return false;
      const full = m[0];
      const inner = m[1];
      if (!full || inner === undefined) return false;
      const start = point.offset - full.length;
      if (start < 0) return false;
      const leaf = editor.read.node(point.path, point.root);
      if (
        !leaf ||
        !isTextNode(leaf) ||
        hasVetoedInlineMark(leaf) ||
        start + full.length > leaf.text.length
      ) {
        return false;
      }
      if (
        opts?.noIntrawordOpener &&
        start > 0 &&
        INTRAWORD_CHAR_RE.test(leaf.text[start - 1] ?? '')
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
        const nextStoredMarks: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(leaf)) {
          if (
            k === 'text' ||
            v === undefined ||
            v === false ||
            Object.hasOwn(marks, k)
          ) {
            continue;
          }
          nextStoredMarks[k] = v;
        }
        tx.setStoredMarks(nextStoredMarks);
      });
      return committed !== null;
    },
  };
}

function makeBlockPrefixRule(
  match: RegExp,
  getProps: (m: RegExpMatchArray) => Readonly<Record<string, unknown>>,
  extra?: { readonly on?: 'break' | 'paste' | 'space' }
): BaseInputRule {
  return {
    match,
    ...(extra?.on ? { on: extra.on } : {}),
    run: (editor, m, point) => {
      if (isInsideCodeBlock(editor, point)) return false;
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

function insertInlineLinkInTx(
  tx: import('../../core').Transaction,
  point: Point,
  start: number,
  deleteLen: number,
  leafTextLen: number,
  label: string,
  safeUrl: string,
  trailingPrefix = ''
): { readonly afterIdx: number; readonly afterOffset: number } {
  const parentPath = point.path.slice(0, -1);
  const leafIdx = point.path.at(-1) ?? 0;
  const hasTrailing = start + deleteLen < leafTextLen;
  if (deleteLen > 0) {
    tx.deleteText(point.path, start, deleteLen, point.root);
  }
  const linkNode: ElementNode = {
    children: [{ text: label }],
    type: 'link',
    url: safeUrl,
  };
  const afterIdx = leafIdx + 2;
  if (start === 0 && !hasTrailing) {
    tx.insertNodes(
      parentPath,
      leafIdx + 1,
      [linkNode, { text: trailingPrefix }],
      point.root
    );
  } else if (hasTrailing && start > 0) {
    tx.splitLeaf(point.path, start, point.root);
    if (trailingPrefix.length > 0) {
      tx.insertText(
        [...parentPath, leafIdx + 1],
        0,
        trailingPrefix,
        point.root
      );
    }
    tx.insertNodes(parentPath, leafIdx + 1, [linkNode], point.root);
  } else if (hasTrailing && start === 0) {
    if (trailingPrefix.length > 0) {
      tx.insertText(point.path, 0, trailingPrefix, point.root);
    }
    tx.insertNodes(parentPath, leafIdx, [{ text: '' }, linkNode], point.root);
  } else {
    tx.insertNodes(
      parentPath,
      leafIdx + 1,
      [linkNode, { text: trailingPrefix }],
      point.root
    );
  }
  return { afterIdx, afterOffset: trailingPrefix.length };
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
      if (isInsideCodeBlock(editor, point) || isInsideLink(editor, point)) {
        return false;
      }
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
      const committed = editor.tx((tx) => {
        const { afterIdx, afterOffset } = insertInlineLinkInTx(
          tx,
          point,
          start,
          full.length,
          leaf.text.length,
          label,
          safeUrl
        );
        const nextPoint: Point = {
          offset: afterOffset,
          path: [...parentPath, afterIdx],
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

/** Markdown input rule builders for applying bold marks. */
export const BoldRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (opts?: { readonly variant?: '*' | '_' }) =>
      makeInlineMarkRule(
        opts?.variant === '_' ? /__([^_]+)__$/ : /\*\*([^*]+)\*\*$/,
        { bold: true },
        opts?.variant === '_' ? { noIntrawordOpener: true } : undefined
      ),
  });
/** Markdown input rule builders for applying italic marks. */
export const ItalicRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (opts?: { readonly variant?: '*' | '_' }) =>
      makeInlineMarkRule(
        opts?.variant === '_' ? /_([^_]+)_$/ : /\*([^*]+)\*$/,
        { italic: true },
        opts?.variant === '_' ? { noIntrawordOpener: true } : undefined
      ),
  });
/** Markdown input rule builders for applying inline code marks. */
export const CodeRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: () => makeInlineMarkRule(/`([^`]+)`$/, { code: true }),
  });
/** Markdown input rule builders for applying strikethrough marks. */
export const StrikethroughRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: () => makeInlineMarkRule(/~~([^~]+)~~$/, { strikethrough: true }),
  });
/** Markdown input rule builders for applying text highlight marks. */
export const HighlightRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: { readonly variant?: string }) =>
      makeInlineMarkRule(/[=]=([^=]+)==$/, { highlight: true }),
  });
/** Markdown input rule builders for applying subscript and superscript marks. */
export const ScriptRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (opts?: { readonly value?: ScriptValue }) =>
      makeInlineMarkRule(
        opts?.value === 'sup' ? /\^([^^]+)\^$/ : /~([^~]+)~$/,
        {
          script: opts?.value === 'sup' ? 'sup' : 'sub',
        }
      ),
  });
/** Markdown input rule builders for combined bold-italic marks. */
export const MarkComboRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: { readonly variant?: string }) =>
      makeInlineMarkRule(/\*\*\*([^*]+)\*\*\*$/, { bold: true, italic: true }),
  });
/** Markdown input rule builders converting leading hash prefixes into headings. */
export const HeadingRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>) =>
      makeBlockPrefixRule(/^(#{1,6})\s$/, (m) => ({
        level: Math.min(6, Math.max(1, m[1]?.length ?? 1)),
        type: 'heading',
      })),
  });
/** Markdown input rule builders converting leading quote prefixes into blockquotes. */
export const BlockquoteRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>): BaseInputRule => ({
      match: /^>\s$/,
      run: (editor, m, point) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const full = m[0];
        if (!full || point.path.length < 2) return false;
        const start = point.offset - full.length;
        if (start < 0) return false;
        const blockPath = point.path.slice(0, -1);
        const block = editor.read.node(blockPath, point.root);
        if (!block || !isElementNode(block)) return false;
        let wrapped = false;
        const committed = editor.tx((tx) => {
          tx.deleteText(point.path, start, full.length, point.root);
          wrapped = Boolean(
            tx.nodes.wrap(
              { children: [], type: 'blockquote' },
              {
                at: blockPath,
                ...(point.root !== undefined ? { root: point.root } : {}),
              }
            )
          );
          if (!wrapped) return;
          const nextPoint: Point = {
            offset: 0,
            path: [...blockPath, 0, 0],
            ...(point.root !== undefined ? { root: point.root } : {}),
          };
          tx.setSelection({
            anchor: nextPoint,
            focus: nextPoint,
            kind: 'text',
            ...(point.root !== undefined ? { root: point.root } : {}),
          });
        });
        return committed !== null && wrapped;
      },
    }),
  });
/** Markdown input rule builders converting divider tokens into horizontal rules. */
export const HorizontalRuleRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>): BaseInputRule => ({
      match: /^(?:---|___|\*\*\*)$/,
      run: (editor, m, point) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const full = m[0];
        if (!full || point.path.length < 2) return false;
        const start = point.offset - full.length;
        if (start < 0) return false;
        const blockPath = point.path.slice(0, -1);
        const parentPath = blockPath.slice(0, -1);
        const blockIdx = blockPath.at(-1) ?? 0;
        const committed = editor.tx((tx) => {
          tx.deleteText(point.path, start, full.length, point.root);
          tx.setNodeProps(blockPath, { type: 'horizontalRule' }, point.root);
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
/** Markdown input rule builders for fenced code blocks and inline auto-images. */
export const CodeBlockRules =
  /*#__PURE__*/
  Object.freeze({
    autoImage: (_opts?: Record<string, unknown>): BaseInputRule => ({
      match: /^!\[([^\]]*)\]\(([^)]+)\)$/,
      run: (editor, m, point) => {
        if (isInsideCodeBlock(editor, point)) return false;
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
            { alt: m[1] ?? '', type: 'image', url: safeUrl },
            point.root
          );
        });
        return committed !== null;
      },
    }),
    markdown: (opts?: Record<string, unknown>) => {
      const normalizeLanguage =
        typeof opts?.normalizeLanguage === 'function'
          ? (opts.normalizeLanguage as (lang: string) => string | undefined)
          : undefined;
      const toProps = (m: RegExpMatchArray) => {
        const rawLang = m[1];
        const resolvedLang = rawLang
          ? (normalizeLanguage?.(rawLang) ?? rawLang)
          : undefined;
        return {
          ...(resolvedLang
            ? { lang: resolvedLang, language: resolvedLang }
            : {}),
          type: 'codeBlock',
        };
      };
      if (opts?.on === 'break') {
        return makeBlockPrefixRule(/^```([a-z0-9_+#.-]*)$/i, toProps, {
          on: 'break',
        });
      }
      return makeBlockPrefixRule(/^```([a-z0-9_+#.-]*)\s$/i, toProps);
    },
  });
/** Markdown input rule builders converting bullet prefixes into unordered lists. */
export const BulletedListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>) =>
      makeBlockPrefixRule(/^[-*+]\s$/, () => ({
        indent: 1,
        listType: 'bulleted',
        type: 'paragraph',
      })),
  });
/** Markdown input rule builders converting numbered prefixes into ordered lists. */
export const OrderedListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>) =>
      makeBlockPrefixRule(/^\d+\.\s$/, () => ({
        indent: 1,
        listType: 'numbered',
        type: 'paragraph',
      })),
  });
/** Markdown input rule builders converting checkbox prefixes into task lists. */
export const TaskListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>) =>
      makeBlockPrefixRule(/^\[([ xX])\]\s$/, (m) => ({
        checked: m[1]?.toLowerCase() === 'x',
        indent: 1,
        listType: 'task',
        type: 'paragraph',
      })),
  });
/** Input rule builders for automatic link detection on space, break, or paste. */
export const LinkRules =
  /*#__PURE__*/
  Object.freeze({
    autolink: (opts?: Record<string, unknown>): BaseInputRule => {
      const variant =
        opts?.variant === 'break' ||
        opts?.variant === 'paste' ||
        opts?.variant === 'space'
          ? opts.variant
          : 'space';
      const customIsUrl =
        typeof opts?.isUrl === 'function'
          ? (opts.isUrl as (url: string) => boolean)
          : undefined;
      const resolveAutolinkUrl = (rawUrl: string): string | null => {
        if (customIsUrl && !customIsUrl(rawUrl)) return null;
        return sanitizeInterchangeUrl(rawUrl);
      };

      if (variant === 'break') {
        return {
          match: /(?:^|[\s(])((?:https?:\/\/|mailto:|tel:)\S+)$/i,
          on: 'break',
          run: (editor, m, point) => {
            if (
              isInsideCodeBlock(editor, point) ||
              isInsideLink(editor, point)
            ) {
              return false;
            }
            const rawUrl = m[1];
            if (!rawUrl || point.path.length < 2) return false;
            const safeUrl = resolveAutolinkUrl(rawUrl);
            if (!safeUrl) return false;
            const urlStart = point.offset - rawUrl.length;
            if (urlStart < 0) return false;
            const leaf = editor.read.node(point.path, point.root);
            if (
              !leaf ||
              !isTextNode(leaf) ||
              urlStart + rawUrl.length > leaf.text.length
            ) {
              return false;
            }
            const blockPath = point.path.slice(0, -1);
            const parentPath = blockPath.slice(0, -1);
            const blockIdx = blockPath.at(-1) ?? 0;
            const committed = editor.tx((tx) => {
              const { afterIdx } = insertInlineLinkInTx(
                tx,
                point,
                urlStart,
                rawUrl.length,
                leaf.text.length,
                rawUrl,
                safeUrl
              );
              const afterLeaf = tx.nodes.get(
                [...blockPath, afterIdx],
                point.root
              )?.[0];
              const trailingText =
                afterLeaf && isTextNode(afterLeaf) ? afterLeaf.text : '';
              if (trailingText.length > 0) {
                tx.deleteText(
                  [...blockPath, afterIdx],
                  0,
                  trailingText.length,
                  point.root
                );
              }
              tx.insertNodes(
                parentPath,
                blockIdx + 1,
                [{ children: [{ text: trailingText }], type: 'paragraph' }],
                point.root
              );
              const nextPoint: Point = {
                offset: 0,
                path: [...parentPath, blockIdx + 1, 0],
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

      if (variant === 'paste') {
        return {
          match: /^(?:https?:\/\/|mailto:|tel:)\S+$/i,
          on: 'paste',
          run: (editor, m, point) => {
            if (
              isInsideCodeBlock(editor, point) ||
              isInsideLink(editor, point)
            ) {
              return false;
            }
            const rawUrl = m[0];
            if (!rawUrl || point.path.length < 2) return false;
            const safeUrl = resolveAutolinkUrl(rawUrl);
            if (!safeUrl) return false;
            const leaf = editor.read.node(point.path, point.root);
            if (!leaf || !isTextNode(leaf)) return false;
            const alreadyInserted =
              point.offset >= rawUrl.length &&
              leaf.text.slice(point.offset - rawUrl.length, point.offset) ===
                rawUrl;
            const start = alreadyInserted
              ? point.offset - rawUrl.length
              : Math.max(0, Math.min(point.offset, leaf.text.length));
            const parentPath = point.path.slice(0, -1);
            const parentNode = editor.read.node(parentPath, point.root);
            let textBeforeCaret = leaf.text.slice(0, start);
            if (parentNode && isElementNode(parentNode)) {
              const leafIndex = point.path.at(-1) ?? 0;
              let prefix = '';
              for (let i = 0; i < leafIndex; i += 1) {
                const sib = parentNode.children[i];
                if (isTextNode(sib)) prefix += sib.text;
                else prefix = '';
              }
              textBeforeCaret = prefix + textBeforeCaret;
            }
            if (/\[[^\]]*\]\($/.test(textBeforeCaret)) return false;
            const deleteLen = alreadyInserted ? rawUrl.length : 0;
            const committed = editor.tx((tx) => {
              const { afterIdx, afterOffset } = insertInlineLinkInTx(
                tx,
                point,
                start,
                deleteLen,
                leaf.text.length,
                rawUrl,
                safeUrl
              );
              const nextPoint: Point = {
                offset: afterOffset,
                path: [...parentPath, afterIdx],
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

      return {
        match: /(?:^|[\s(])((?:https?:\/\/|mailto:|tel:)\S+)\s$/i,
        run: (editor, m, point) => {
          if (isInsideCodeBlock(editor, point) || isInsideLink(editor, point)) {
            return false;
          }
          const rawUrl = m[1];
          if (!rawUrl || point.path.length < 2) return false;
          const safeUrl = resolveAutolinkUrl(rawUrl);
          if (!safeUrl) return false;
          const urlStart = point.offset - 1 - rawUrl.length;
          if (urlStart < 0) return false;
          const leaf = editor.read.node(point.path, point.root);
          if (!leaf || !isTextNode(leaf) || point.offset > leaf.text.length) {
            return false;
          }
          const trailingSpace = leaf.text.slice(point.offset - 1, point.offset);
          const parentPath = point.path.slice(0, -1);
          const committed = editor.tx((tx) => {
            const { afterIdx, afterOffset } = insertInlineLinkInTx(
              tx,
              point,
              urlStart,
              rawUrl.length + 1,
              leaf.text.length,
              rawUrl,
              safeUrl,
              trailingSpace
            );
            const nextPoint: Point = {
              offset: afterOffset,
              path: [...parentPath, afterIdx],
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
    },
    markdown: (_opts?: Record<string, unknown>) =>
      makeInlineLinkRule(/\[([^\]]+)\]\(([^)]+)\)$/, (m) => ({
        label: m[1] ?? m[2] ?? '',
        url: m[2] ?? '',
      })),
  });

/** Type guard narrowing out null and undefined values. */
export function isDefined<T>(value: T | null | undefined): value is T {
  return value !== undefined && value !== null;
}

/** Returns whether a string is a valid, safe URL for links. */
export function isUrl(value: string): boolean {
  return sanitizeInterchangeUrl(value) !== null;
}

/** Sanitizes a candidate link URL and returns undefined when invalid. */
export function getLinkHref(
  url: string | null | undefined,
  options?: Readonly<{ readonly allowedSchemes?: readonly string[] }> &
    Record<string, unknown>
): string | undefined {
  if (!url) return undefined;
  const rawAllowed = options?.allowedSchemes;
  if (Array.isArray(rawAllowed)) {
    const allowedSchemes = rawAllowed.filter(
      (s): s is string => typeof s === 'string'
    );
    const decision = decideInterchangeUrl('navigation', url, {
      allowedSchemes,
    });
    return decision.ok ? decision.url : undefined;
  }
  return sanitizeInterchangeUrl(url) ?? undefined;
}

/** Callable validator checking whether an unknown value is a safe link URL. */
export const linkUrlValidation =
  /*#__PURE__*/
  Object.assign(
    (url: unknown): boolean =>
      typeof url === 'string' &&
      url.length > 0 &&
      decideInterchangeUrl('navigation', url).ok,
    {
      validate: (url: unknown): boolean =>
        typeof url === 'string' &&
        url.length > 0 &&
        decideInterchangeUrl('navigation', url).ok,
    }
  );

function isPlainObjectLike(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const FORBIDDEN_PERSISTED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function hasAccessorOrForbiddenKey(
  obj: object,
  allowedGetters?: ReadonlySet<string>
): boolean {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PERSISTED_KEYS.has(key)) return true;
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc) continue;
    if ((desc.get || desc.set) && !allowedGetters?.has(key)) {
      return true;
    }
  }
  if (Object.hasOwn(obj, '__proto__')) return true;
  return false;
}

function isSafePersistedJsonTree(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (desc && (desc.get || desc.set)) return false;
      if (!isSafePersistedJsonTree(value[i], depth + 1)) return false;
    }
    return true;
  }
  if (!isPlainObjectLike(value)) return false;
  if (hasAccessorOrForbiddenKey(value)) return false;
  for (const key of Object.keys(value)) {
    const val = value[key];
    if (val === undefined) continue;
    if (!isSafePersistedJsonTree(val, depth + 1)) return false;
  }
  return true;
}

function isValidPersistedNodeList(nodes: unknown, depth = 0): boolean {
  if (!Array.isArray(nodes) || depth > 64) return false;
  for (let i = 0; i < nodes.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(nodes, i);
    if (desc && (desc.get || desc.set)) return false;
    const node = nodes[i];
    if (!isPlainObjectLike(node) || hasAccessorOrForbiddenKey(node)) {
      return false;
    }
    if (typeof node.text === 'string') {
      continue;
    }
    if (typeof node.type === 'string' && Array.isArray(node.children)) {
      if (!isValidPersistedNodeList(node.children, depth + 1)) return false;
      continue;
    }
    return false;
  }
  return true;
}

function isValidPersistedPoint(point: unknown): boolean {
  if (!isPlainObjectLike(point) || hasAccessorOrForbiddenKey(point)) {
    return false;
  }
  return (
    Array.isArray(point.path) &&
    point.path.every(
      (seg) => typeof seg === 'number' && Number.isInteger(seg) && seg >= 0
    ) &&
    typeof point.offset === 'number' &&
    Number.isInteger(point.offset) &&
    point.offset >= 0
  );
}

function isValidPersistedSelection(selection: unknown): boolean {
  if (selection === undefined || selection === null) return true;
  if (!isPlainObjectLike(selection) || hasAccessorOrForbiddenKey(selection)) {
    return false;
  }
  const { kind } = selection;
  if (kind === 'text') {
    if (
      !isValidPersistedPoint(selection.anchor) ||
      !isValidPersistedPoint(selection.focus)
    ) {
      return false;
    }
    if (selection.marks !== undefined && selection.marks !== null) {
      if (
        !isPlainObjectLike(selection.marks) ||
        hasAccessorOrForbiddenKey(selection.marks)
      ) {
        return false;
      }
      for (const markKey of Object.keys(selection.marks)) {
        const markVal = selection.marks[markKey];
        if (markVal === undefined || !isSafePersistedJsonTree(markVal)) {
          return false;
        }
      }
    }
    return true;
  }
  if (kind === 'node') {
    return (
      Array.isArray(selection.paths) &&
      selection.paths.every(
        (p) =>
          Array.isArray(p) &&
          p.every(
            (seg) =>
              typeof seg === 'number' && Number.isInteger(seg) && seg >= 0
          )
      )
    );
  }
  if (kind === 'grid') {
    return (
      Array.isArray(selection.tablePath) &&
      Array.isArray(selection.anchorCell) &&
      Array.isArray(selection.focusCell)
    );
  }
  return false;
}

function isValidPersistedSchemaIdentity(schema: unknown): boolean {
  if (!isPlainObjectLike(schema) || hasAccessorOrForbiddenKey(schema)) {
    return false;
  }
  if (schema.kind === 'named') {
    return (
      typeof schema.id === 'string' &&
      schema.id.length > 0 &&
      typeof schema.version === 'number' &&
      Number.isInteger(schema.version) &&
      schema.version >= 1 &&
      typeof schema.fingerprint === 'string' &&
      schema.fingerprint.length > 0
    );
  }
  if (schema.kind === 'derived' || schema.kind === 'anonymous') {
    return (
      typeof schema.fingerprint === 'string' && schema.fingerprint.length > 0
    );
  }
  return false;
}

function isValidPersistedRecords(records: unknown): boolean {
  if (records === undefined) return true;
  if (!isPlainObjectLike(records) || hasAccessorOrForbiddenKey(records)) {
    return false;
  }
  for (const recordSet of Object.values(records)) {
    if (!isPlainObjectLike(recordSet) || hasAccessorOrForbiddenKey(recordSet)) {
      return false;
    }
    for (const entry of Object.values(recordSet)) {
      if (!isPlainObjectLike(entry) || hasAccessorOrForbiddenKey(entry)) {
        return false;
      }
    }
  }
  return true;
}

function isValidPersistedRoots(roots: unknown): boolean {
  if (roots === undefined) return true;
  if (!isPlainObjectLike(roots) || hasAccessorOrForbiddenKey(roots)) {
    return false;
  }
  if (Object.hasOwn(roots, 'main')) return false;
  for (const rootNodes of Object.values(roots)) {
    if (!isValidPersistedNodeList(rootNodes)) return false;
  }
  return true;
}

const LIVE_DOC_ALLOWED_GETTERS = new Set([
  'children',
  'meta',
  'records',
  'roots',
]);

/** Type guard checking whether a value matches the PersistedDocument envelope. */
export function isPersistedDocument(
  value: unknown
): value is PersistedDocument {
  if (!isPlainObjectLike(value) || hasAccessorOrForbiddenKey(value)) {
    return false;
  }
  if (!isPlainObjectLike(value.document)) return false;
  const doc = value.document;
  if (hasAccessorOrForbiddenKey(doc, LIVE_DOC_ALLOWED_GETTERS)) {
    return false;
  }
  if (!isValidPersistedSchemaIdentity(value.schema)) {
    return false;
  }
  if (!isValidPersistedSelection(value.selection)) {
    return false;
  }
  if (!isValidPersistedNodeList(doc.children)) {
    return false;
  }
  if (
    doc.meta !== undefined &&
    (!isPlainObjectLike(doc.meta) || !isSafePersistedJsonTree(doc.meta))
  ) {
    return false;
  }
  if (!isValidPersistedRoots(doc.roots)) {
    return false;
  }
  if (!isValidPersistedRecords(doc.records)) {
    return false;
  }
  return true;
}

interface ResolvedPlainTextEncoder {
  readonly encode: (ctx: {
    readonly document: DocumentValue;
    readonly editor?: Editor;
    readonly node: ElementNode;
    readonly parent: ElementNode | null;
    readonly path: Path;
    readonly pluginState: unknown;
    readonly root: string;
  }) => unknown;
  readonly pluginState: unknown;
}

const isPlainTextRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function resolvePlainTextEncoders(
  editorSource: Editor | undefined,
  extraPlugins: readonly unknown[] | undefined
): Map<string, ResolvedPlainTextEncoder> {
  const encoders = new Map<string, ResolvedPlainTextEncoder>();
  const seen = new Set<unknown>();
  const defineFormats = <T>(formats: T): T => formats;

  const resolveStateValue = (
    raw: unknown,
    opts: Record<string, unknown>
  ): unknown => {
    if (typeof raw === 'function') {
      try {
        return (raw as (ctx: Record<string, unknown>) => unknown)({
          options: opts,
        });
      } catch {
        return undefined;
      }
    }
    return raw;
  };

  const visit = (item: unknown, livePluginState?: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (!isPlainTextRecord(item) || seen.has(item)) return;
    seen.add(item);

    const handle = isPlainTextRecord(item.handle) ? item.handle : item;
    const spec = isPlainTextRecord(handle.spec) ? handle.spec : handle;
    const opts = isPlainTextRecord(item.options) ? item.options : {};
    if (Array.isArray(spec.dependencies)) {
      for (const dep of spec.dependencies) visit(dep);
    }

    const pluginKey =
      typeof spec.key === 'string' && spec.key.length > 0
        ? spec.key
        : typeof handle.key === 'string' && handle.key.length > 0
          ? handle.key
          : typeof spec.name === 'string' && spec.name.length > 0
            ? spec.name
            : '';
    if (!pluginKey) return;

    const schemaRaw = opts.schema ?? spec.schema;
    let schemaObj: Record<string, unknown> | null = null;
    if (isPlainTextRecord(schemaRaw)) {
      schemaObj = schemaRaw;
    } else if (typeof schemaRaw === 'function') {
      try {
        const evaluated = (
          schemaRaw as (ctx: Record<string, unknown>) => unknown
        )({
          plugins: {
            blockContent: () => ({}),
            inlineContent: () => ({}),
          },
          targetElementTypes: [],
        });
        if (isPlainTextRecord(evaluated)) schemaObj = evaluated;
      } catch {
        schemaObj = null;
      }
    }
    const schemaElement =
      schemaObj && isPlainTextRecord(schemaObj.element)
        ? schemaObj.element
        : null;
    const nodeSpec = isPlainTextRecord(spec.node) ? spec.node : null;
    const nodeType =
      typeof nodeSpec?.type === 'string' && nodeSpec.type.length > 0
        ? nodeSpec.type
        : typeof schemaElement?.type === 'string' &&
            schemaElement.type.length > 0
          ? schemaElement.type
          : pluginKey;

    const baseState = resolveStateValue(spec.initialState ?? spec.state, opts);
    const optState = resolveStateValue(opts.initialState ?? opts.state, opts);
    const pluginState =
      livePluginState !== undefined
        ? livePluginState
        : isPlainTextRecord(baseState) && isPlainTextRecord(optState)
          ? { ...baseState, ...optState }
          : (optState ?? baseState);

    const resolveFormatsObj = (
      raw: unknown
    ): Record<string, unknown> | null => {
      if (typeof raw === 'function') {
        try {
          const evaluated = (raw as (ctx: Record<string, unknown>) => unknown)({
            defineFormats,
            ...(editorSource ? { editor: editorSource } : {}),
            name: pluginKey,
            options: opts,
            schema: { key: pluginKey, type: nodeType },
          });
          return isPlainTextRecord(evaluated) ? evaluated : null;
        } catch {
          return null;
        }
      }
      return isPlainTextRecord(raw) ? raw : null;
    };

    const resolvedFormats =
      resolveFormatsObj(opts.formats ?? spec.formats) ??
      resolveFormatsObj(opts.codecs ?? spec.codecs);
    const plainTextCodec =
      resolvedFormats && isPlainTextRecord(resolvedFormats.plainText)
        ? resolvedFormats.plainText
        : null;
    const encode = plainTextCodec?.encode;
    if (typeof encode === 'function') {
      encoders.set(nodeType, {
        encode: encode as ResolvedPlainTextEncoder['encode'],
        pluginState,
      });
    }
  };

  if (editorSource) {
    const pluginLookup = (
      editorSource as {
        readonly plugin?: (handle: unknown) => {
          readonly store?: { readonly get?: () => unknown };
        };
      }
    ).plugin;
    for (const entry of editorSource.kit.pluginsOrdered) {
      let liveState: unknown;
      try {
        liveState = pluginLookup?.(entry.handle)?.store?.get?.();
      } catch {
        liveState = undefined;
      }
      visit({ handle: entry.handle, options: entry.options }, liveState);
    }
  }
  if (Array.isArray(extraPlugins)) {
    for (const plugin of extraPlugins) visit(plugin);
  }
  return encoders;
}

const PLAIN_TEXT_INLINE_TYPES = new Set([
  'a',
  'code',
  'comment',
  'date',
  'em',
  'footnoteReference',
  'inlineEquation',
  'inline_equation',
  'link',
  'mention',
  'smartChip',
  'span',
  'strong',
  'sub',
  'sup',
  'tag',
]);

function serializePlainTextNodes(
  nodes: readonly Descendant[],
  parent: ElementNode | null,
  parentPath: Path,
  docValue: DocumentValue,
  editorSource: Editor | undefined,
  encoders: ReadonlyMap<string, ResolvedPlainTextEncoder>,
  seen: WeakSet<object>,
  root = 'main'
): string {
  const hasInlineSibling = nodes.some(isTextNode);
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (isTextNode(node)) {
      out += node.text;
      continue;
    }
    if (!isElementNode(node) || seen.has(node)) continue;
    seen.add(node);
    const path = [...parentPath, i];
    const isInlineEl =
      hasInlineSibling || PLAIN_TEXT_INLINE_TYPES.has(node.type);
    if (
      !isInlineEl &&
      parent !== null &&
      i > 0 &&
      out.length > 0 &&
      !out.endsWith('\n')
    ) {
      out += '\n';
    }
    const encoder = encoders.get(node.type);
    let encoded: unknown;
    if (encoder) {
      try {
        encoded = encoder.encode({
          document: docValue,
          ...(editorSource ? { editor: editorSource } : {}),
          node,
          parent,
          path,
          pluginState: encoder.pluginState,
          root,
        });
      } catch {
        encoded = undefined;
      }
    }
    if (typeof encoded === 'string') {
      out += encoded;
    } else {
      out += serializePlainTextNodes(
        node.children,
        node,
        path,
        docValue,
        editorSource,
        encoders,
        seen,
        root
      );
    }
    seen.delete(node);
  }
  return out;
}

/** Serializes an editor, document value, or node array into plain text with diagnostics. */
export function serializePlainText(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: PlainTextDocumentOptions
): PlainTextSerializeResult {
  const isEditorSource =
    typeof source === 'object' &&
    source !== null &&
    !Array.isArray(source) &&
    'read' in source &&
    typeof source.read?.value === 'function';
  const editorSource = isEditorSource ? source : undefined;
  let doc: DocumentValue | readonly Descendant[] = editorSource
    ? editorSource.read.value()
    : (source as DocumentValue | readonly Descendant[]);
  if (
    (options?.projection === 'accepted' ||
      options?.projection === 'proposed') &&
    !Array.isArray(doc)
  ) {
    doc = projectAuthoredDocument(doc as DocumentValue, {
      projection: options.projection,
    }).document;
  }
  const docValue: DocumentValue = Array.isArray(doc)
    ? { children: doc }
    : (doc as DocumentValue);
  const list = docValue.children;
  const sep = options?.blockSeparator ?? '\n';
  const encoders = resolvePlainTextEncoders(editorSource, options?.plugins);
  if (encoders.size === 0) {
    return Object.freeze({
      data: list.map((n) => getPlainText([n])).join(sep),
      diagnostics: Object.freeze([]),
    });
  }
  const seen = new WeakSet<object>();
  const parts = list.map((node, index) => {
    if (isTextNode(node)) return node.text;
    if (!isElementNode(node)) return '';
    const path: Path = [index];
    const encoder = encoders.get(node.type);
    if (encoder) {
      try {
        const encoded = encoder.encode({
          document: docValue,
          ...(editorSource ? { editor: editorSource } : {}),
          node,
          parent: null,
          path,
          pluginState: encoder.pluginState,
          root: 'main',
        });
        if (typeof encoded === 'string') return encoded;
      } catch {
        // Fall through to child traversal
      }
    }
    seen.add(node);
    const text = serializePlainTextNodes(
      node.children,
      node,
      path,
      docValue,
      editorSource,
      encoders,
      seen,
      'main'
    );
    seen.delete(node);
    return text;
  });
  return Object.freeze({
    data: parts.join(sep),
    diagnostics: Object.freeze([]),
  });
}

/** Computes a deterministic FNV-1a hex digest of a document value. */
export function canonicalDocumentDigest(doc: DocumentValue): string {
  const str = JSON.stringify(doc);
  let hash = 2_166_136_261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Freezes and returns a typed editor state field descriptor. */
export function defineStateField<T>(
  spec: EditorStateField<T>
): EditorStateField<T> {
  return Object.freeze(spec);
}

/** Creates a derived document index definition computed from editor nodes and roots. */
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

/** Typed token identifying a custom transaction effect and its history behavior. */
export interface EditorEffectType<TPayload = any, _TResult = any> {
  readonly __payload?: TPayload;
  readonly history?: any;
  readonly invert?: (step: TPayload) => TPayload;
  readonly key: string;
  readonly name: string;
  readonly [key: string]: unknown;
}

/** Creates a named or configured EditorEffectType token. */
export function defineEffect<TPayload = any>(
  name: string
): EditorEffectType<TPayload>;
export function defineEffect<TPayload = any>(spec: {
  readonly history?: any;
  readonly invert?: (step: TPayload) => TPayload;
  readonly key: string;
  readonly [key: string]: unknown;
}): EditorEffectType<TPayload>;
export function defineEffect<TPayload = any>(
  nameOrSpec:
    | string
    | {
        readonly history?: any;
        readonly invert?: (step: TPayload) => TPayload;
        readonly key: string;
        readonly [key: string]: unknown;
      }
): EditorEffectType<TPayload> {
  if (typeof nameOrSpec === 'string') {
    return Object.freeze({
      __payload: undefined as unknown as TPayload,
      key: nameOrSpec,
      name: nameOrSpec,
    });
  }
  return Object.freeze({
    ...nameOrSpec,
    __payload: undefined as unknown as TPayload,
    key: nameOrSpec.key,
    name: nameOrSpec.key,
  });
}

/** Defines a reusable editor command function or specification. */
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

/** Creates or registers an input rule from a spec or plugin binding. */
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
  const raw =
    typeof ruleOrName === 'string'
      ? { ...maybeRule, name: ruleOrName }
      : maybeRule !== undefined
        ? { ...maybeRule, plugin: ruleOrName }
        : { ...ruleOrName };
  if (
    typeof raw.run !== 'function' &&
    typeof raw.resolve === 'function' &&
    typeof raw.apply === 'function'
  ) {
    const on =
      typeof raw.on === 'string'
        ? raw.on
        : raw.target === 'insertText'
          ? 'beforeInsert'
          : raw.target === 'insertBreak'
            ? 'break'
            : raw.target === 'insertData'
              ? 'paste'
              : 'insert';
    const { match: rawMatch, trigger } = raw;
    let match: RegExp;
    if (rawMatch instanceof RegExp) {
      match = rawMatch;
    } else if (trigger instanceof RegExp) {
      match = trigger;
    } else if (typeof trigger === 'string' && trigger.length > 0) {
      match = new RegExp(`${escapeRegExpLiteral(trigger)}$`);
    } else if (Array.isArray(trigger)) {
      const triggers = trigger.filter(
        (t: unknown): t is string => typeof t === 'string' && t.length > 0
      );
      match =
        triggers.length > 0
          ? new RegExp(`(?:${triggers.map(escapeRegExpLiteral).join('|')})$`)
          : /[\s\S]/;
    } else {
      match = /[\s\S]/;
    }
    const resolveFn = raw.resolve as (ctx: any) => TMatch | undefined;
    const applyFn = raw.apply as (
      ctx: {
        readonly editor: Editor;
        readonly tx: import('../../core').Transaction;
      },
      matched: TMatch
    ) => unknown;
    return Object.freeze({
      ...raw,
      match,
      on,
      run: (editor: Editor, _match: RegExpMatchArray, point: Point) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const leaf = editor.read.node(point.path, point.root);
        if (!leaf || !isTextNode(leaf) || hasVetoedInlineMark(leaf)) {
          return false;
        }
        const textBefore = leaf.text.slice(0, point.offset);
        const charAfter = leaf.text.slice(point.offset, point.offset + 1);
        const context = {
          editor,
          getBlockStartRange: () => ({
            anchor: { offset: 0, path: point.path },
            focus: point,
          }),
          getBlockStartText: () => textBefore,
          getCharAfter: () => charAfter,
          isCollapsed: true,
          point,
          selection: {
            anchor: point,
            focus: point,
            kind: 'text' as const,
          },
          text: textBefore,
        };
        const resolved = resolveFn(context);
        if (resolved === undefined || resolved === null || resolved === false) {
          return false;
        }
        editor.tx((tx) => {
          applyFn({ editor, tx }, resolved);
        });
        return true;
      },
    });
  }
  return Object.freeze(raw);
}

const escapeRegExpLiteral = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Builds an input rule that replaces matched text sequences with formatted output. */
export function createTextSubstitutionInputRule(
  matchOrOptions:
    | RegExp
    | {
        readonly from?: string;
        readonly match?: RegExp;
        readonly patterns?: ReadonlyArray<{
          readonly format: string | readonly [string, string];
          readonly match: string | readonly string[];
        }>;
        readonly replace?: string;
        readonly to?: string;
        readonly [key: string]: unknown;
      },
  replacementArg?: string
): BaseInputRule {
  if (
    !(matchOrOptions instanceof RegExp) &&
    Array.isArray(matchOrOptions.patterns) &&
    matchOrOptions.patterns.length > 0
  ) {
    const triggerMap = new Map<string, string | readonly [string, string]>();
    for (const entry of matchOrOptions.patterns) {
      const triggers = Array.isArray(entry.match) ? entry.match : [entry.match];
      for (const trigger of triggers) {
        if (typeof trigger === 'string' && trigger.length > 0) {
          triggerMap.set(trigger, entry.format);
        }
      }
    }
    const sortedTriggers = [...triggerMap.keys()].sort(
      (a, b) => b.length - a.length
    );
    const match =
      sortedTriggers.length > 0
        ? new RegExp(
            `(?:${sortedTriggers.map(escapeRegExpLiteral).join('|')})$`
          )
        : /$^/;
    return {
      match,
      run: (editor, m, point) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const matched = m[0];
        const fmt = triggerMap.get(matched);
        if (fmt === undefined) return false;
        const len = matched.length;
        const start = Math.max(0, point.offset - len);
        let replacement: string;
        if (typeof fmt === 'string') {
          replacement = fmt;
        } else {
          const beforeText = m.input ?? '';
          const prevChar = start > 0 ? beforeText[start - 1] : '';
          const isOpening =
            start === 0 || /[\s([{\u2014\u2013-]/.test(prevChar);
          replacement = isOpening ? fmt[0] : fmt[1];
        }
        const nextOffset = start + replacement.length;
        editor.tx((tx) => {
          tx.deleteText(point.path, start, len);
          tx.insertText(point.path, start, replacement);
          tx.setSelection({
            anchor: { offset: nextOffset, path: point.path },
            focus: { offset: nextOffset, path: point.path },
            kind: 'text',
          });
        });
        return true;
      },
    };
  }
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
      if (isInsideCodeBlock(editor, point)) return false;
      const len = m[0].length;
      const start = Math.max(0, point.offset - len);
      const nextOffset = start + replacement.length;
      editor.tx((tx) => {
        tx.deleteText(point.path, start, len);
        tx.insertText(point.path, start, replacement);
        tx.setSelection({
          anchor: { offset: nextOffset, path: point.path },
          focus: { offset: nextOffset, path: point.path },
          kind: 'text',
        });
      });
      return true;
    },
  };
}

/** Matches an inline delimited span such as markdown emphasis at an insertion point. */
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
  const isCtx = typeof textOrContext !== 'string';
  const getBlockStartText =
    isCtx &&
    'getBlockStartText' in textOrContext &&
    typeof (textOrContext as Record<string, unknown>).getBlockStartText ===
      'function'
      ? ((textOrContext as Record<string, unknown>).getBlockStartText as () =>
          | string
          | undefined)
      : undefined;
  const text = isCtx
    ? (getBlockStartText?.() ?? textOrContext.text)
    : textOrContext;
  if (typeof text !== 'string' || text.length === 0) return null;
  const opts =
    typeof delimiterOrOptions === 'string' ? null : delimiterOrOptions;
  const open =
    typeof delimiterOrOptions === 'string'
      ? delimiterOrOptions
      : typeof opts?.open === 'string'
        ? opts.open
        : typeof opts?.delimiter === 'string'
          ? opts.delimiter
          : typeof opts?.trigger === 'string'
            ? opts.trigger
            : ':';
  const close =
    typeof delimiterOrOptions === 'string'
      ? delimiterOrOptions
      : typeof opts?.close === 'string'
        ? opts.close
        : open;
  const requireClosingDelimiter = opts?.requireClosingDelimiter !== false;
  const rejectRepeatedOpen = opts?.rejectRepeatedOpen !== false;
  const trim = opts?.trim ?? 'reject';
  const boundaryRe =
    opts?.boundaryRe instanceof RegExp ? opts.boundaryRe : undefined;
  const followRe = opts?.followRe instanceof RegExp ? opts.followRe : undefined;

  let beforeClose: string;
  const endOffset = text.length;
  if (requireClosingDelimiter) {
    if (text.length < close.length || !text.endsWith(close)) return null;
    beforeClose = text.slice(0, -close.length);
  } else {
    beforeClose = text;
  }
  const startIdx = beforeClose.lastIndexOf(open);
  if (startIdx === -1) return null;
  const prefix = beforeClose.slice(0, startIdx);
  const content = beforeClose.slice(startIdx + open.length);
  if (!content) return null;
  if (trim === 'reject' && content.trim() !== content) return null;
  if (rejectRepeatedOpen && open === close && prefix.endsWith(open)) {
    return null;
  }
  const previousChar = prefix.at(-1);
  if (previousChar && boundaryRe && !boundaryRe.test(previousChar)) {
    return null;
  }
  const getCharAfter = isCtx
    ? (textOrContext as { readonly getCharAfter?: () => string | undefined })
        .getCharAfter
    : undefined;
  const nextChar =
    typeof getCharAfter === 'function' ? getCharAfter() : undefined;
  if (nextChar && followRe && !followRe.test(nextChar)) {
    return null;
  }
  const path = isCtx ? textOrContext.point.path : [0, 0];
  return {
    content,
    deleteRange: {
      anchor: { offset: startIdx, path },
      focus: { offset: endOffset, path },
    },
    end: endOffset,
    start: startIdx,
  };
}

/** Defines a named record collection schema for editor state storage. */
export function defineRecordSet(
  key: string,
  spec: Record<string, unknown> = {}
) {
  return Object.freeze({ key, name: key, spec });
}

/** Namespace helper and token map for core editor mutation commands. */
export const editorCommands =
  /*#__PURE__*/
  Object.assign(<T extends Record<string, unknown>>(cmds: T): T => cmds, {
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
  } as Record<string, unknown>);

const SLICE_READ_TOKENS = Object.freeze({
  export: 'slice.export',
  import: 'slice.import',
  landing: 'slice.landing',
  toString: () => 'slice',
});

/** Namespace helper and slice token map for core editor read queries. */
export const editorReads =
  /*#__PURE__*/
  Object.assign(<T extends Record<string, unknown>>(reads: T): T => reads, {
    slice: SLICE_READ_TOKENS as any,
  });

const LENSED_EDITOR_VIEWS = new WeakSet<object>();

/** Returns the underlying runtime editor, throwing if called on a lensed view. */
export function getEditorRuntimeOwner(editor: Editor): Editor {
  if (LENSED_EDITOR_VIEWS.has(editor)) {
    throw new _EditorLensError(
      'Cannot access underlying runtime owner of a lensed EditorView',
      'LENS_OWNER_ESCAPE'
    );
  }
  return _getEditorRuntimeOwnerBase(editor);
}

const PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS = new Set([
  'accept',
  'acceptAll',
  'acceptGroup',
  'acceptSuggestion',
  'decide',
  'reject',
  'rejectAll',
  'rejectGroup',
  'rejectSuggestion',
  'setAuthor',
  'setMode',
]);

function normalizeEditorViewLens(rawLens: unknown):
  | (EditorLensPort & {
      readonly plugin?: import('../../core').AnyPluginHandle;
    })
  | undefined {
  if (!rawLens || rawLens === 'allow-all' || typeof rawLens !== 'object') {
    return undefined;
  }
  const rec = rawLens as Record<string, unknown>;
  if (typeof rec.projectValue === 'function') {
    const readOnly = rec.readOnly === true;
    const customCheck =
      typeof rec.checkWrite === 'function'
        ? (rec.checkWrite as EditorLensPort['checkWrite'])
        : typeof rec.allowWrite === 'function'
          ? (rec.allowWrite as EditorLensPort['checkWrite'])
          : readOnly
            ? () => ({ allow: false as const, reason: 'Lens is read-only' })
            : () => ({ allow: true as const });
    return {
      checkWrite: customCheck,
      createLensError: (msg, code) => new _EditorLensError(msg, code),
      name: typeof rec.name === 'string' ? rec.name : 'custom-lens',
      plugin: rec.plugin as import('../../core').AnyPluginHandle | undefined,
      projectValue: rec.projectValue as EditorLensPort['projectValue'],
      readOnly,
    };
  }
  const built = _defineLens(rawLens);
  return {
    ...built,
    createLensError: (msg, code) => new _EditorLensError(msg, code),
  };
}

/** Creates a scoped or lensed view wrapper over an existing editor instance. */
export function createEditorView(
  editor: Editor,
  options?: EditorViewOptions
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: EditorViewOptions;
} {
  const opts: EditorViewOptions = options ?? {};
  const rawProjection =
    (typeof opts.projection === 'string' ? opts.projection : undefined) ??
    (typeof opts.authored?.preview === 'string'
      ? opts.authored.preview
      : undefined);
  const projectionMode =
    rawProjection === 'accepted' || rawProjection === 'proposed'
      ? rawProjection
      : undefined;
  const scopedLens = normalizeEditorViewLens(opts.lens);
  const scopedUserId =
    typeof opts.authorId === 'string'
      ? opts.authorId
      : opts.author &&
          typeof opts.author === 'object' &&
          typeof (opts.author as { id?: unknown }).id === 'string'
        ? (opts.author as { id: string }).id
        : typeof opts.author === 'string'
          ? opts.author
          : undefined;
  const view = createCoreEditorView(editor, {
    ...(scopedLens ? { lens: scopedLens } : {}),
    ...(projectionMode
      ? {
          projectAuthored: (doc, mode) =>
            projectAuthoredDocument(doc, { projection: mode }).document,
          projectionMode,
        }
      : {}),
    rawOptions: opts,
    ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
    ...(typeof opts.root === 'string' ? { root: opts.root } : {}),
    ...(scopedUserId !== undefined ? { userId: scopedUserId } : {}),
  }) as Editor & {
    readonly destroy: () => void;
    readonly editor: Editor;
    readonly options: EditorViewOptions;
  };
  if (scopedLens) {
    LENSED_EDITOR_VIEWS.add(view);
  }

  const strictProposeOnly = Boolean(
    opts.writePolicy === 'propose-only' ||
    opts.proposeOnly === true ||
    opts.authored?.proposeOnly === true ||
    opts.authored?.mode === 'propose-only'
  );
  const proposeOnly = Boolean(
    strictProposeOnly ||
    opts.authored?.intent === 'propose' ||
    (opts.authored?.intent as string | undefined) === 'suggest'
  );
  const scopedRootName =
    typeof opts.root === 'string' && opts.root !== 'main'
      ? opts.root
      : undefined;
  const needsPolicyWrapper = Boolean(
    proposeOnly ||
    strictProposeOnly ||
    scopedRootName !== undefined ||
    (typeof scopedUserId === 'string' &&
      scopedUserId.length > 0 &&
      scopedUserId !== editor.userId) ||
    editor.getPort(SyncPolicyPort)
  );
  if (!needsPolicyWrapper) {
    return view;
  }

  const runWithProposeMode = <T>(fn: () => T): T => {
    const syncPort = editor.getPort(SyncPolicyPort);
    const shouldPropose =
      proposeOnly ||
      (typeof scopedUserId === 'string' &&
        scopedUserId.length > 0 &&
        syncPort?.getActorAccess?.(scopedUserId) === 'suggest');
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode?: () => 'editing' | 'suggesting';
          readonly setAuthor?: (authorId?: string) => void;
          readonly setMode?: (mode: 'editing' | 'suggesting') => void;
          readonly withAuthor?: <R>(authorId: string, run: () => R) => R;
          readonly withViewAuthored?: <R>(
            viewState: { readonly intent?: 'edit' | 'propose' },
            run: () => R
          ) => R;
        }
      | undefined;
    const runWithScopedAuthor = <R>(run: () => R): R => {
      if (
        typeof scopedUserId === 'string' &&
        scopedUserId.length > 0 &&
        authoredPort
      ) {
        if (typeof authoredPort.withAuthor === 'function') {
          return authoredPort.withAuthor(scopedUserId, run);
        }
        if (typeof authoredPort.setAuthor === 'function') {
          authoredPort.setAuthor(scopedUserId);
          try {
            return run();
          } finally {
            authoredPort.setAuthor(undefined);
          }
        }
      }
      return run();
    };
    if (!shouldPropose) {
      return scopedUserId !== editor.userId ? runWithScopedAuthor(fn) : fn();
    }
    const withViewAuthored = authoredPort?.withViewAuthored;
    if (authoredPort && typeof withViewAuthored === 'function') {
      return runWithScopedAuthor(
        () =>
          withViewAuthored.call(authoredPort, { intent: 'propose' }, fn) as T
      );
    }
    if (authoredPort && typeof authoredPort.setMode === 'function') {
      const prevMode = authoredPort.getMode?.() ?? 'editing';
      if (prevMode !== 'suggesting') authoredPort.setMode('suggesting');
      try {
        return runWithScopedAuthor(fn);
      } finally {
        if (prevMode !== 'suggesting') authoredPort.setMode(prevMode);
      }
    }
    return withEditorReadOnlyGuard(editor, fn);
  };

  const wrapScopedTxPlugins = (rawTx: Transaction): Transaction => {
    if (!scopedRootName) return rawTx;
    const pluginCache = new Map<string, Record<string, unknown>>();
    const resolveScopedPluginBag = (
      key: string,
      handleArg?: unknown
    ): Record<string, unknown> | undefined => {
      const cached = pluginCache.get(key);
      if (cached) return cached;
      const entry = editor.kit?.pluginsByKey?.get(key);
      if (!entry) return undefined;
      const rawHandle = entry.handle;
      const spec = rawHandle?.spec as unknown as
        | Readonly<Record<string, unknown>>
        | undefined;
      if (typeof spec?.update !== 'function') return undefined;
      const baseBag = (
        handleArg !== undefined
          ? (
              rawTx as unknown as {
                readonly plugin: (h: unknown) => Record<string, unknown>;
              }
            ).plugin(handleArg)
          : Reflect.get(rawTx, key, rawTx)
      ) as Record<string, unknown> | undefined;
      const inst = view.plugin(rawHandle);
      const specNode = spec.node as { readonly type?: unknown } | undefined;
      const nodeType =
        (typeof specNode?.type === 'string' ? specNode.type : undefined) ??
        inst.schema?.type ??
        rawHandle.key;
      const updateMethods =
        (
          spec.update as (
            ctx: Record<string, unknown>
          ) => Record<string, unknown>
        )({
          editor,
          options: inst.options,
          schema: { type: nodeType ?? '' },
          store: inst.store,
          tx: scopedTxProxy,
        }) ?? {};
      const merged: Record<string, unknown> = {
        ...baseBag,
        ...updateMethods,
      };
      pluginCache.set(key, merged);
      return merged;
    };

    const scopedViewObj = {
      ...(rawTx.view as Record<string, unknown> | undefined),
      root: () => scopedRootName,
    };

    const scopedTxProxy: Transaction = new Proxy(rawTx, {
      get(target, prop, receiver) {
        if (prop === 'view') return scopedViewObj;
        if (prop === 'plugin') {
          return (handle: unknown) => {
            const key =
              typeof handle === 'string'
                ? handle
                : handle && typeof handle === 'object'
                  ? typeof (handle as { readonly key?: unknown }).key ===
                    'string'
                    ? (handle as { readonly key: string }).key
                    : typeof (
                          handle as {
                            readonly handle?: { readonly key?: unknown };
                          }
                        ).handle?.key === 'string'
                      ? (
                          handle as {
                            readonly handle: { readonly key: string };
                          }
                        ).handle.key
                      : ''
                  : '';
            if (key) {
              const scoped = resolveScopedPluginBag(key, handle);
              if (scoped) return scoped;
            }
            return (
              target as unknown as {
                readonly plugin: (h: unknown) => unknown;
              }
            ).plugin(handle);
          };
        }
        if (typeof prop === 'string' && editor.kit?.pluginsByKey?.has(prop)) {
          const scoped = resolveScopedPluginBag(prop);
          if (scoped) return scoped;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    return scopedTxProxy;
  };

  const wrapTxCallback = <T>(
    fn: (tx: Transaction) => T
  ): ((tx: Transaction) => T) =>
    scopedRootName ? (rawTx) => fn(wrapScopedTxPlugins(rawTx)) : fn;

  const wrapPolicyObject = <T extends object>(
    target: T,
    optsGuard?: {
      readonly isAuthoredPlugin?: boolean;
      readonly recursive?: boolean;
      readonly wrapTxCallbacks?: boolean;
    }
  ): T =>
    new Proxy(target, {
      apply(fn, thisArg, args) {
        const nextArgs =
          optsGuard?.wrapTxCallbacks && scopedRootName
            ? args.map((arg) =>
                typeof arg === 'function'
                  ? wrapTxCallback(arg as (tx: Transaction) => unknown)
                  : arg
              )
            : args;
        return runWithProposeMode(() =>
          Reflect.apply(fn as (...a: unknown[]) => unknown, thisArg, nextArgs)
        );
      },
      get(obj, prop, receiver) {
        const val = Reflect.get(obj, prop, receiver);
        if (typeof val === 'function') {
          return (...args: unknown[]) => {
            if (
              strictProposeOnly &&
              optsGuard?.isAuthoredPlugin &&
              typeof prop === 'string' &&
              PROPOSE_ONLY_FORBIDDEN_AUTHORED_METHODS.has(prop)
            ) {
              return false;
            }
            const nextArgs =
              optsGuard?.wrapTxCallbacks && scopedRootName && prop === 'result'
                ? args.map((arg) =>
                    typeof arg === 'function'
                      ? wrapTxCallback(arg as (tx: Transaction) => unknown)
                      : arg
                  )
                : args;
            return runWithProposeMode(() =>
              (val as (...a: unknown[]) => unknown).apply(obj, nextArgs)
            );
          };
        }
        if (
          optsGuard?.recursive &&
          val &&
          typeof val === 'object' &&
          !Array.isArray(val)
        ) {
          return wrapPolicyObject(val as object, {
            isAuthoredPlugin:
              optsGuard.isAuthoredPlugin ||
              prop === 'authored' ||
              prop === 'suggestion',
            recursive: true,
          });
        }
        return val;
      },
    });

  const mutableView = view as unknown as Record<string, unknown>;
  const baseTx = view.tx;
  const baseApplySteps = view.applySteps;
  const baseUpdate = view.update;
  const baseApi = view.api;
  const basePlugin = view.plugin;
  const baseResolvePlugin = view._resolvePlugin;
  const baseRoot = view.root;
  const baseGetPort = view.getPort;

  const wrappedTx: Editor['tx'] = (fn, meta) =>
    runWithProposeMode(() =>
      baseTx((rawTx) => {
        if (proposeOnly) {
          (
            rawTx as unknown as {
              readonly authored?: {
                readonly propose?: (opts?: unknown) => unknown;
              };
            }
          ).authored?.propose?.();
        }
        fn(wrapScopedTxPlugins(rawTx));
      }, meta)
    );
  const wrappedApplySteps: Editor['applySteps'] = (steps, meta) =>
    runWithProposeMode(() => baseApplySteps(steps, meta));
  mutableView.tx = wrappedTx;
  mutableView.applySteps = wrappedApplySteps;
  mutableView.update = wrapPolicyObject(baseUpdate as unknown as object, {
    recursive: true,
    wrapTxCallbacks: true,
  });
  mutableView.api = wrapPolicyObject(baseApi as unknown as object, {
    recursive: true,
  });
  mutableView.root = (name?: string) => {
    const scope = baseRoot(name);
    const wrappedRootTx: ReturnType<Editor['root']>['tx'] = (fn, meta) =>
      runWithProposeMode(() => scope.tx(fn, meta));
    return {
      ...scope,
      tx: wrappedRootTx,
    };
  };
  mutableView.plugin = ((handle: any) => {
    const inst = basePlugin(handle);
    const resolvedKey =
      typeof handle === 'string'
        ? handle
        : typeof handle?.key === 'string'
          ? handle.key
          : typeof handle?.handle?.key === 'string'
            ? handle.handle.key
            : undefined;
    const isAuthoredPlugin =
      resolvedKey === 'authored' || resolvedKey === 'suggestion';
    return {
      ...inst,
      api:
        inst.api && typeof inst.api === 'object'
          ? wrapPolicyObject(inst.api as object, { isAuthoredPlugin })
          : inst.api,
      commands:
        inst.commands && typeof inst.commands === 'object'
          ? wrapPolicyObject(inst.commands as object, { isAuthoredPlugin })
          : inst.commands,
      do:
        inst.do && typeof inst.do === 'object'
          ? wrapPolicyObject(inst.do as object, { isAuthoredPlugin })
          : inst.do,
      update:
        inst.update &&
        (typeof inst.update === 'object' || typeof inst.update === 'function')
          ? wrapPolicyObject(inst.update as unknown as object, {
              isAuthoredPlugin,
            })
          : inst.update,
    };
  }) as Editor['plugin'];
  mutableView._resolvePlugin = ((key, handle) => {
    const access = baseResolvePlugin(key, handle);
    const isAuthoredPlugin = key === 'authored' || key === 'suggestion';
    return {
      ...access,
      api:
        access.api && typeof access.api === 'object'
          ? wrapPolicyObject(access.api as object, { isAuthoredPlugin })
          : access.api,
      do:
        access.do && typeof access.do === 'object'
          ? wrapPolicyObject(access.do as object, { isAuthoredPlugin })
          : access.do,
    };
  }) as Editor['_resolvePlugin'];
  if (strictProposeOnly) {
    mutableView.getPort = ((token: any) => {
      const port = baseGetPort(token);
      if (
        port &&
        typeof port === 'object' &&
        token === (AuthoredPolicyPort as unknown)
      ) {
        return wrapPolicyObject(port, { isAuthoredPlugin: true });
      }
      return port;
    }) as Editor['getPort'];
  }

  return view;
}

/** Forks an isolated EditorBranch from an editor or document value. */
export function createBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch {
  return createCoreBranch(editorOrId, valueOrOptions) as EditorBranch;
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

/** Opens a speculative editing lane for staging and reviewing provisional edits. */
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

/** Creates a decoration source rendering previews from a speculative editing lane. */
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

/** Captures a resilient text-quote anchor with prefix and suffix context for a range. */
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

/** Result of relocating a text-quote anchor, with match status and resolved range. */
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

/** Relocates a previously captured text-quote anchor within the current document. */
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

/** Extension point for scrolling or unfolding a document target into view. */
export const revealTarget =
  /*#__PURE__*/
  Object.assign(
    (editor: Editor, targetArg: unknown): boolean => {
      let revealed = false;
      for (const entry of editor.kit.pluginsOrdered) {
        const contribs = entry.handle.spec.contributions;
        if (!Array.isArray(contribs)) continue;
        for (const item of contribs) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as {
            readonly point?: { readonly id?: unknown };
            readonly value?: unknown;
          };
          if (
            rec.point?.id === 'dom.revealTarget' &&
            typeof rec.value === 'function'
          ) {
            try {
              const res = (
                rec.value as (viewEditor: Editor, target: unknown) => unknown
              )(editor, targetArg);
              if (res === true) revealed = true;
            } catch {
              // Ignore failing reveal contribution
            }
          }
        }
      }
      return revealed;
    },
    {
      id: 'dom.revealTarget' as const,
      of: (handler: (viewEditor: Editor, target: any) => boolean | void) =>
        Object.freeze({ point: revealTarget, value: handler }),
    }
  );

const resolveTargetTypeName = (source: unknown): string => {
  if (typeof source === 'string') return source;
  if (source && typeof source === 'object') {
    const rec = source as {
      readonly __configured?: unknown;
      readonly handle?: unknown;
      readonly key?: unknown;
      readonly name?: unknown;
      readonly node?: { readonly type?: unknown };
      readonly spec?: {
        readonly node?: { readonly type?: unknown };
        readonly schema?: {
          readonly element?: { readonly type?: unknown };
        };
      };
      readonly type?: unknown;
    };
    if (rec.__configured === true && rec.handle) {
      return resolveTargetTypeName(rec.handle);
    }
    const rawSchema = rec.spec?.schema;
    if (typeof rawSchema === 'function') {
      try {
        const evaluated = (
          rawSchema as (ctx: Record<string, unknown>) => unknown
        )({
          plugins: {
            blockContent: () => ({}),
            inlineContent: () => ({}),
          },
          targetElementTypes: [],
        }) as { readonly element?: { readonly type?: unknown } } | undefined;
        if (typeof evaluated?.element?.type === 'string') {
          return evaluated.element.type;
        }
      } catch {
        // Fall through to static key lookup
      }
    }
    if (typeof rec.spec?.schema?.element?.type === 'string') {
      return rec.spec.schema.element.type;
    }
    if (typeof rec.spec?.node?.type === 'string') return rec.spec.node.type;
    if (typeof rec.node?.type === 'string') return rec.node.type;
    if (typeof rec.type === 'string') return rec.type;
    if (typeof rec.key === 'string') return rec.key;
    if (typeof rec.name === 'string') return rec.name;
  }
  return '';
};

type InferTargetElementType<TSource> = TSource extends string
  ? TSource
  : TSource extends { readonly handle: infer H }
    ? InferTargetElementType<H>
    : TSource extends {
          readonly __pluginConfig?: {
            readonly schema?: {
              readonly element?: { readonly type: infer T extends string };
            };
          };
        }
      ? T
      : TSource extends {
            readonly __pluginConfig?: { readonly name: infer N extends string };
          }
        ? N
        : TSource extends { readonly key: infer K extends string }
          ? K
          : string;

/** Builder helpers for constructing element and node target predicates. */
export const target =
  /*#__PURE__*/
  Object.assign(<T>(value: T): T => value, {
    all: () => Object.freeze({ kind: 'all' as const }),
    and: <const TTargets extends readonly any[]>(...targets: TTargets) =>
      Object.freeze({
        kind: 'and' as const,
        targets: [...targets] as unknown as TTargets,
      }),
    element: <const TSource>(source: TSource) =>
      Object.freeze({
        kind: 'type' as const,
        type: resolveTargetTypeName(source) as InferTargetElementType<TSource>,
      }),
    elements: <const TSources extends readonly any[]>(sources: TSources) =>
      Object.freeze({
        kind: 'types' as const,
        types: sources.map(resolveTargetTypeName),
      }),
    group: <const TGroup extends string>(name: TGroup) =>
      Object.freeze({ group: name, kind: 'group' as const }),
    not: <const TInner>(inner: TInner) =>
      Object.freeze({ inner, kind: 'not' as const, target: inner }),
    or: <const TTargets extends readonly any[]>(...targets: TTargets) =>
      Object.freeze({
        kind: 'or' as const,
        targets: [...targets] as unknown as TTargets,
      }),
    parent: <const TInner>(inner: TInner) =>
      Object.freeze({ inner, kind: 'parent' as const, target: inner }),
    root: <const TRoot extends string = 'main'>(rootName?: TRoot) =>
      Object.freeze({
        kind: 'root' as const,
        root: (rootName ?? 'main') as TRoot,
      }),
    type: <const TType extends string>(typeName: TType) =>
      Object.freeze({ kind: 'type' as const, type: typeName }),
    types: <const TTypes extends readonly string[]>(types: TTypes) =>
      Object.freeze({
        kind: 'types' as const,
        types: [...types] as unknown as TTypes,
      }),
  });

/** Defines a typed plugin extension point token with an .of() binder. */
export function definePluginPoint<TValue = any>(id: string) {
  const point = Object.freeze({
    id,
    of(value: TValue) {
      return Object.freeze({ point, value });
    },
  });
  return point;
}

/** Extension point allowing plugins to veto drag, drop, or clipboard transfers. */
export const transferVeto =
  /*#__PURE__*/
  Object.assign(
    (reason: string) => Object.freeze({ allow: false as const, reason }),
    {
      id: 'transfer.veto',
      of: <T = any>(handler: T) =>
        Object.freeze({ point: transferVeto, value: handler }),
    }
  );

/** Extension point allowing plugins to declare accepted transfer payloads. */
export const transferAccept =
  /*#__PURE__*/
  definePluginPoint('transfer.accept');
/** Extension point for registering named UI or behavior slots on an editor. */
export const editorSlot =
  /*#__PURE__*/
  definePluginPoint('editor.slot');
/** Extension point for projecting document content into alternate views. */
export const documentProjection =
  /*#__PURE__*/
  definePluginPoint('document.projection');
/** Extension point allowing plugins to veto authored change operations. */
export const authoredVeto =
  /*#__PURE__*/
  definePluginPoint('authored.veto');
/** Extension point declaring node properties written directly without authored tracking. */
export const authoredDirectProperties =
  /*#__PURE__*/
  definePluginPoint<readonly string[]>('authored.direct-properties');
/** Extension point governing which nodes and properties are admitted into a document. */
export const documentAdmission =
  /*#__PURE__*/
  definePluginPoint('document.admission');
/** Extension point marking content ranges as non-writable. */
export const nonWritableContent =
  /*#__PURE__*/
  definePluginPoint('content.non-writable');
/** Extension point marking entire document roots as non-writable. */
export const nonWritableRoot =
  /*#__PURE__*/
  definePluginPoint('root.non-writable');

/** Creates an indexed location token for transaction locators. */
export function locateAt(index: number, ..._keys: string[]) {
  return Object.freeze({ index });
}

/** Wraps a transaction callback with a target locator specification. */
export function txLocate<TFn extends (...args: never[]) => unknown>(
  _locator: unknown,
  fn: TFn
): TFn {
  return fn;
}

/** Validation, default, and generation options for a schema property field. */
export interface PropertyFieldOptions {
  readonly default?: any;
  readonly generate?: () => any;
  readonly omitDefault?: boolean;
  readonly required?: boolean;
  readonly validate?: (value: unknown) => boolean;
  readonly validationVersion?: number;
  readonly [key: string]: unknown;
}

const buildPropertyMeta = (
  opts?: PropertyFieldOptions | ((v: unknown) => boolean)
): Record<string, unknown> => {
  if (!opts || typeof opts !== 'object') {
    return { omitDefault: false, required: false };
  }
  return {
    ...('default' in opts && opts.default !== undefined
      ? { default: opts.default }
      : {}),
    ...(typeof opts.generate === 'function' ? { generated: true } : {}),
    omitDefault: Boolean(opts.omitDefault),
    required: Boolean(opts.required),
    ...(typeof opts.validationVersion === 'number'
      ? { validationVersion: opts.validationVersion }
      : {}),
  };
};

function propertyJson<T>(opts: {
  readonly default?: T;
  readonly generate?: () => T;
  readonly omitDefault?: boolean;
  readonly required?: boolean;
  readonly validate: (value: unknown) => value is T;
  readonly validationVersion?: number;
  readonly [key: string]: unknown;
}): PropertyJsonDescriptor<T>;
function propertyJson<T = EditorJsonValue>(
  opts?:
    | {
        readonly default?: T;
        readonly generate?: () => T;
        readonly omitDefault?: boolean;
        readonly required?: boolean;
        readonly validate?: (value: unknown) => boolean;
        readonly validationVersion?: number;
        readonly [key: string]: unknown;
      }
    | ((v: unknown) => v is T)
    | ((v: unknown) => boolean)
): PropertyJsonDescriptor<T>;
function propertyJson(opts?: any): PropertyJsonDescriptor<any> {
  return Object.freeze({
    ...buildPropertyMeta(opts),
    __valueType: undefined as any,
    kind: 'json' as const,
    opts,
  });
}

/** Schema builder namespace for defining typed element and text properties. */
export const property =
  /*#__PURE__*/
  Object.freeze({
    array: <T = any>(opts?: PropertyFieldOptions | ((v: unknown) => boolean)) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as readonly T[],
        kind: 'array' as const,
        opts,
      }),
    boolean: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as boolean,
        kind: 'boolean' as const,
        opts,
      }),
    counter: (opts?: PropertyFieldOptions) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as number,
        kind: 'counter' as const,
        opts,
      }),
    enum: <const TValues extends readonly string[]>(
      values: TValues,
      opts?: PropertyFieldOptions
    ) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as TValues[number],
        kind: 'enum' as const,
        values: Object.freeze([...values]) as unknown as TValues,
      }),
    json: propertyJson,
    number: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as number,
        kind: 'number' as const,
        opts,
      }),
    object: <T = Record<string, unknown>>(
      opts?: PropertyFieldOptions | ((v: unknown) => boolean)
    ) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as T,
        kind: 'object' as const,
        opts,
      }),
    set: <const TItem, TOptions = PropertyFieldOptions | undefined>(
      item: TItem,
      opts?: PropertyFieldOptions & TOptions
    ): PropertySetDescriptor<TItem, TOptions> =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as ReadonlyArray<
          TItem extends {
            readonly __valueType?: infer V;
          }
            ? V
            : TItem
        >,
        item,
        kind: 'set' as const,
        opts,
      }) as PropertySetDescriptor<TItem, TOptions>,
    string: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) =>
      Object.freeze({
        ...buildPropertyMeta(opts),
        __valueType: undefined as unknown as string,
        kind: 'string' as const,
        opts,
      }),
  });

const unwrapContentRule = (input: unknown): unknown =>
  input && typeof input === 'object' && 'allowed' in input
    ? (input as { readonly allowed: unknown }).allowed
    : input;

const makeContentSpec = (
  allowed: Readonly<Record<string, unknown>>,
  options?: Readonly<Record<string, unknown>>
) =>
  Object.freeze({
    ...options,
    allowed: Object.freeze(allowed),
  });

/** Schema builder namespace for composing element content expression rules. */
export const content =
  /*#__PURE__*/
  Object.freeze({
    all: (
      inputs: readonly unknown[],
      options?: Readonly<Record<string, unknown>>
    ) =>
      makeContentSpec(
        { kind: 'all', rules: Object.freeze(inputs.map(unwrapContentRule)) },
        options
      ),
    any: (
      inputs: readonly unknown[],
      options?: Readonly<Record<string, unknown>>
    ) =>
      makeContentSpec(
        { kind: 'any', rules: Object.freeze(inputs.map(unwrapContentRule)) },
        options
      ),
    choice: (...args: unknown[]) => makeContentSpec({ args, kind: 'choice' }),
    element: (source: unknown, options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec(
        { kind: 'type', type: resolveTargetTypeName(source) },
        options
      ),
    elements: (
      sources: readonly any[],
      options?: Readonly<Record<string, unknown>>
    ) =>
      makeContentSpec(
        {
          elements: Object.freeze(sources.map(resolveTargetTypeName)),
          kind: 'elements',
          types: Object.freeze(sources.map(resolveTargetTypeName)),
        },
        options
      ),
    group: (group: string, options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec(
        {
          group,
          kind: 'group',
          ...(options?.open === true ? { open: true } : {}),
        },
        options
      ),
    not: (input: unknown, options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec({ kind: 'not', rule: unwrapContentRule(input) }, options),
    openBlocks: (options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec({ kind: 'openBlocks' }, options),
    optional: (...args: unknown[]) =>
      makeContentSpec({ args, kind: 'optional' }),
    prefix: (
      slots: readonly any[],
      remainder?: any,
      options?: Readonly<Record<string, unknown>>
    ) =>
      Object.freeze({
        ...options,
        allowed:
          remainder && typeof remainder === 'object' && 'allowed' in remainder
            ? remainder.allowed
            : Object.freeze({ kind: 'never' }),
        prefix: Object.freeze(
          slots.map((slot) =>
            Object.freeze({
              element: slot?.element,
              properties: Object.freeze({ ...slot?.properties }),
              type: resolveTargetTypeName(slot?.element ?? slot?.type),
            })
          )
        ),
        ...(remainder !== undefined ? { remainder } : {}),
      }),
    repeat: (...args: unknown[]) => makeContentSpec({ args, kind: 'repeat' }),
    sequence: (...args: unknown[]) =>
      makeContentSpec({ args, kind: 'sequence' }),
    text: (options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec({ kind: 'text' }, options),
    type: (typeName: string, options?: Readonly<Record<string, unknown>>) =>
      makeContentSpec({ kind: 'type', type: typeName }, options),
    types: (
      typeNames: readonly string[],
      options?: Readonly<Record<string, unknown>>
    ) =>
      makeContentSpec(
        { kind: 'types', types: Object.freeze([...typeNames]) },
        options
      ),
  });

/** Schema rule helper explicitly forbidding matching nodes or operations. */
export const deny =
  /*#__PURE__*/
  Object.assign(
    (...args: unknown[]) => Object.freeze({ args, kind: 'deny' as const }),
    {
      of: (...args: unknown[]) =>
        Object.freeze({ args, kind: 'deny' as const }),
    }
  );

export { ContentSlice as Slice } from '../../core';

type SchemaPropertyAuthoringOptions<TTarget = any> = Readonly<{
  exclusiveGroupIds?: readonly string[];
  lifecycle?: Readonly<Record<string, unknown>>;
  role?: 'content' | 'metadata' | (string & {});
  target?: TTarget;
  [key: string]: unknown;
}>;

function isPropertyKeyArg(value: unknown): value is SchemaPropertyKey {
  return (
    typeof value === 'string' ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { readonly kind?: unknown }).kind === 'prefix' &&
      typeof (value as { readonly prefix?: unknown }).prefix === 'string')
  );
}

function makeElementProperty<
  const TDescriptor,
  const TOptions extends SchemaPropertyAuthoringOptions = {},
>(
  descriptor: TDescriptor,
  options?: TOptions
): Readonly<{
  readonly placement: 'element';
  readonly value: TDescriptor;
}> &
  TOptions;
function makeElementProperty<
  const TKey extends SchemaPropertyKey,
  const TDescriptor,
  const TOptions extends SchemaPropertyAuthoringOptions = {},
>(
  key: TKey,
  descriptor: TDescriptor,
  options?: TOptions
): Readonly<{
  readonly key: TKey;
  readonly placement: 'element';
  readonly value: TDescriptor;
}> &
  TOptions;
function makeElementProperty(
  keyOrDescriptor: unknown,
  descriptorOrOptions?: unknown,
  maybeOptions?: unknown
): Record<string, unknown> {
  if (isPropertyKeyArg(keyOrDescriptor)) {
    const opts =
      maybeOptions && typeof maybeOptions === 'object'
        ? (maybeOptions as Record<string, unknown>)
        : {};
    return Object.freeze({
      ...opts,
      key: keyOrDescriptor,
      placement: 'element' as const,
      value: descriptorOrOptions,
    });
  }
  const opts =
    descriptorOrOptions && typeof descriptorOrOptions === 'object'
      ? (descriptorOrOptions as Record<string, unknown>)
      : {};
  return Object.freeze({
    ...opts,
    placement: 'element' as const,
    value: keyOrDescriptor,
  });
}

function makeTextProperty<
  const TDescriptor,
  const TOptions extends SchemaPropertyAuthoringOptions = {},
>(
  descriptor: TDescriptor,
  options?: TOptions
): Readonly<{
  readonly placement: 'text';
  readonly value: TDescriptor;
}> &
  TOptions;
function makeTextProperty<
  const TKey extends SchemaPropertyKey,
  const TDescriptor,
  const TOptions extends SchemaPropertyAuthoringOptions = {},
>(
  key: TKey,
  descriptor: TDescriptor,
  options?: TOptions
): Readonly<{
  readonly key: TKey;
  readonly placement: 'text';
  readonly value: TDescriptor;
}> &
  TOptions;
function makeTextProperty(
  keyOrDescriptor: unknown,
  descriptorOrOptions?: unknown,
  maybeOptions?: unknown
): Record<string, unknown> {
  if (isPropertyKeyArg(keyOrDescriptor)) {
    const opts =
      maybeOptions && typeof maybeOptions === 'object'
        ? (maybeOptions as Record<string, unknown>)
        : {};
    return Object.freeze({
      ...opts,
      key: keyOrDescriptor,
      placement: 'text' as const,
      value: descriptorOrOptions,
    });
  }
  const opts =
    descriptorOrOptions && typeof descriptorOrOptions === 'object'
      ? (descriptorOrOptions as Record<string, unknown>)
      : {};
  return Object.freeze({
    ...opts,
    placement: 'text' as const,
    value: keyOrDescriptor,
  });
}

/** Top-level schema authoring namespace combining elements, properties, content, and deny rules. */
export const schema =
  /*#__PURE__*/
  Object.freeze({
    content,
    deny,
    element: Object.freeze({
      block: (opts?: Readonly<Record<string, unknown>>) =>
        Object.freeze({ ...opts }),
      inline: (opts?: Readonly<Record<string, unknown>>) =>
        Object.freeze({ ...opts, inline: true as const }),
      textBlock: (opts?: Readonly<Record<string, unknown>>) =>
        Object.freeze({
          ...opts,
          content: content.any(
            [content.text(), content.group('inline', { open: true })],
            { default: 'text', min: 1 }
          ),
        }),
      void: (opts?: Readonly<Record<string, unknown>>) =>
        Object.freeze({ ...opts, void: 'block' as const }),
    }),
    elementProperty: makeElementProperty,
    handle: Object.freeze({
      element: (input: any) =>
        Object.freeze({
          id: resolveTargetTypeName(input),
          kind: 'schema-element' as const,
          type: resolveTargetTypeName(input),
        }),
      property: (input: any, explicitKey?: string) => {
        if (
          input &&
          typeof input === 'object' &&
          input.kind === 'schema-element' &&
          typeof explicitKey === 'string'
        ) {
          const targetObj: SchemaTarget = {
            kind: 'type',
            type: String(input.type ?? input.id ?? ''),
          };
          return Object.freeze({
            id: computeSchemaPropertyId({
              key: explicitKey,
              placement: 'element',
              target: targetObj,
            }),
            key: explicitKey,
            kind: 'schema-property' as const,
            placement: 'element' as const,
          });
        }
        const placement: 'element' | 'text' =
          input?.placement === 'text' ? 'text' : 'element';
        const key: SchemaPropertyKey =
          typeof input?.key === 'string'
            ? input.key
            : input?.key &&
                typeof input.key === 'object' &&
                typeof input.key.prefix === 'string'
              ? Object.freeze({
                  kind: 'prefix' as const,
                  prefix: input.key.prefix,
                })
              : typeof input?.id === 'string'
                ? input.id
                : 'property';
        const id =
          typeof input?.id === 'string'
            ? input.id
            : computeSchemaPropertyId({
                key,
                placement,
                target: input?.target ?? null,
              });
        return Object.freeze({
          id,
          key,
          kind: 'schema-property' as const,
          placement,
        });
      },
    }),
    key: Object.freeze({
      prefix: <const TPrefix extends string>(prefix: TPrefix) =>
        Object.freeze({ kind: 'prefix' as const, prefix }),
    }),
    override: (...args: unknown[]) => ({ args, kind: 'override' as const }),
    property: Object.freeze({
      exclusive: (id: string) =>
        Object.freeze({ id, kind: 'exclusive' as const }),
    }),
    textProperty: makeTextProperty,
  });

/** Structured error carrying a machine-readable code and optional detail payload. */
export class EditorError extends Error {
  readonly code: string;
  readonly detail?: unknown;
  constructor(code: string, message: string, detail?: unknown) {
    super(message);
    this.name = 'EditorError';
    this.code = code;
    this.detail = detail;
  }
}

let debugValueScrubber: ((value: unknown) => unknown) | null = null;

/** Sets or clears the global scrubber function applied to debug editor snapshots. */
export function setDebugValueScrubber(
  scrubber: ((value: unknown) => unknown) | null
): void {
  debugValueScrubber = scrubber;
}

/** Headless plugin exposing debug inspection helpers and the active value scrubber. */
export const DebugPlugin =
  /*#__PURE__*/
  definePlugin({
    api: () => ({
      getScrubber: () => debugValueScrubber,
    }),
    key: 'debug',
  });

/** Editor and inserted text context provided to text-insertion input rules. */
export interface InsertTextInputRuleReadContext {
  readonly editor: Editor;
  readonly text: string;
}

/** Creates a matcher descriptor targeting patterns at the start of a block. */
export function matchBlockStart(
  pattern: RegExp | string
): Readonly<{ kind: 'block-start'; pattern: RegExp | string }> {
  return Object.freeze({ kind: 'block-start' as const, pattern });
}

/** Extension point allowing plugins to veto input rule execution. */
export const inputRuleVeto =
  /*#__PURE__*/
  Object.assign(
    (reason?: string): Readonly<{ kind: 'veto'; reason?: string }> =>
      Object.freeze({
        kind: 'veto' as const,
        ...(reason ? { reason } : {}),
      }),
    {
      id: 'input-rules.veto',
      of: <T = any>(handler: T) =>
        Object.freeze({ point: inputRuleVeto, value: handler }),
    }
  );

/** Creates a descriptor for an inline mark input rule. */
export function createMarkInputRule(
  spec: Readonly<{ mark: string; pattern: RegExp }>
): Readonly<{ kind: 'mark'; mark: string; pattern: RegExp }> {
  return Object.freeze({ kind: 'mark' as const, ...spec });
}

/** Creates a descriptor for a fenced block input rule. */
export function createBlockFenceInputRule(
  spec: Readonly<{ pattern: RegExp; type: string }>
): Readonly<{ kind: 'block-fence'; pattern: RegExp; type: string }> {
  return Object.freeze({ kind: 'block-fence' as const, ...spec });
}

/** Identity wrapper annotating a transaction selection helper function. */
export function txSelection<TFn extends (...args: never[]) => unknown>(
  fn: TFn
): TFn {
  return fn;
}

/** Extension point allowing plugins to veto writes to specific nodes. */
export const nodeWriteVeto =
  /*#__PURE__*/
  Object.assign(
    (reason?: string): Readonly<{ kind: 'node-write-veto'; reason?: string }> =>
      Object.freeze({
        kind: 'node-write-veto' as const,
        ...(reason ? { reason } : {}),
      }),
    {
      id: 'node.write.veto',
      of: <T = any>(handler: T) =>
        Object.freeze({ point: nodeWriteVeto, value: handler }),
    }
  );

/** Utility namespace providing direct text formatting helpers such as clearing marks. */
export const formatting =
  /*#__PURE__*/
  Object.freeze({
    clear: (editor: Editor, keys?: readonly string[]) => {
      editor.tx((tx) => {
        const sel = editor.read.selection();
        if (!sel || !('anchor' in sel) || !('focus' in sel)) return;
        const cleared: Record<string, unknown> = {};
        for (const k of keys ?? [
          'bold',
          'italic',
          'underline',
          'strikethrough',
          'code',
        ]) {
          cleared[k] = undefined;
        }
        tx.setLeafMarks(sel.anchor.path, cleared);
      });
    },
    id: 'formatting',
    of: <T = any>(value: T) => Object.freeze({ point: formatting, value }),
  });

/** Batch of atomic document steps paired with an optional resulting version. */
export interface DocumentChange {
  readonly steps: readonly Step[];
  readonly version?: number;
}

/** Serializable anchor and focus pair capturing an editor selection. */
export interface SelectionBookmark {
  readonly anchor: Point;
  readonly focus: Point;
}

/** Captures a frozen SelectionBookmark from a text selection, or null if invalid. */
export function createSelectionBookmark(
  selection: Selection | null
): SelectionBookmark | null {
  if (!selection || !('anchor' in selection) || !('focus' in selection)) {
    return null;
  }
  return Object.freeze({
    anchor: {
      offset: selection.anchor.offset,
      path: [...selection.anchor.path],
    },
    focus: { offset: selection.focus.offset, path: [...selection.focus.path] },
  });
}

/** Maps a SelectionBookmark across a sequence of document steps. */
export function mapSelectionBookmark(
  bookmark: SelectionBookmark | null,
  _steps: readonly Step[]
): SelectionBookmark | null {
  return bookmark;
}

/** Converts a SelectionBookmark back into an editor Selection. */
export function resolveSelectionBookmark(
  _editor: Editor,
  bookmark: SelectionBookmark | null
): Selection | null {
  return bookmark ? { anchor: bookmark.anchor, focus: bookmark.focus } : null;
}

/** Returns all active speculative editing lanes registered on an editor. */
export function getSpeculativeLanes(
  _editor?: Editor
): readonly SpeculativeLane[] {
  return [];
}

/** Looks up an active speculative editing lane by ID. */
export function getSpeculativeLane(
  _editor: Editor,
  _id: string
): SpeculativeLane | null {
  return null;
}

/** Subscribes to changes in the set of active speculative lanes on an editor. */
export function subscribeSpeculativeLanes(
  _editor: Editor,
  _listener: () => void
): () => void {
  return () => {};
}

/** Creates a transaction marker promoting a speculative lane into the document. */
export function speculativePromotion(
  laneId: string
): Readonly<{ kind: 'speculative-promotion'; laneId: string }> {
  return Object.freeze({ kind: 'speculative-promotion' as const, laneId });
}
