import {
  type ElementNode,
  type Editor,
  type DocumentValue,
  type Path,
  type TextNode,
  definePlugin as _defineCorePlugin,
} from '../core';
/** Normalizes a plugin key or specification object into a canonical spec record. */
export function normalizePluginSpecInput(
  specOrKey: any,
  maybeSpec?: any
): Record<string, unknown> {
  if (typeof specOrKey === 'string') return { ...maybeSpec, key: specOrKey };
  if (
    specOrKey &&
    typeof specOrKey === 'object' &&
    !('key' in specOrKey) &&
    typeof specOrKey.name === 'string'
  ) {
    const { name, ...rest } = specOrKey as Record<string, unknown>;
    return { ...rest, key: name };
  }
  return specOrKey;
}

/** Encode, decode, and match hooks for serializing a plugin in an external format. */
export interface RootPluginCodecSpec<TEncode = any> {
  readonly decode?: (ctx: any) => any;
  readonly encode?: (ctx: TEncode) => any;
  readonly match?:
    | ((node: any, ctx?: any) => boolean)
    | ReadonlyArray<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

type RootHtmlCodecSpec<TKey extends string, TState> = RootPluginCodecSpec<{
  readonly pluginState: TState;
  readonly preserve: (...keys: TKey[]) => void;
  readonly content: unknown;
  readonly node: ElementNode;
  readonly values: Record<string, unknown>;
  readonly value: any;
  readonly contentRoot: (key: string) => unknown;
  readonly [key: string]: unknown;
}> & {
  readonly prepareDocument?: (ctx: {
    readonly document: Document;
    readonly report: (diagnostic: unknown) => void;
    readonly editor?: Editor;
    readonly [key: string]: unknown;
  }) => unknown;
} & (
    | { readonly createsElement: true; readonly unwrap?: (ctx: any) => unknown }
    | { readonly createsElement?: false; readonly unwrap?: never }
  );

/** Map of format-specific codec definitions (HTML, Markdown, DOCX) on a root plugin. */
export interface RootPluginFormatMap<
  TKey extends string = string,
  TState = unknown,
> {
  readonly docx?: RootPluginCodecSpec;
  readonly element?: any;
  readonly html?:
    | RootHtmlCodecSpec<TKey, TState>
    | ReadonlyArray<RootHtmlCodecSpec<TKey, TState>>;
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
    readonly tx: import('../core').Transaction;
  }) => void;
  readonly corrections?: readonly RootPluginRuleEntry[];
  readonly event?: string;
  readonly [key: string]: unknown;
}

/** Core configuration fields shared by headless Plate plugin definitions. */
export interface RootPluginSpecBase<
  TState extends object = Record<string, unknown>,
  TKey extends string = string,
> {
  readonly afterPublish?: (ctx: {
    readonly commit: import('../core').Commit;
    readonly editor: Editor;
    readonly [key: string]: unknown;
  }) => void;
  readonly api?: (ctx: {
    readonly api: any;
    readonly editor: Editor;
    readonly options: any;
    readonly plugin: any;
    readonly state: any;
    readonly store: import('../core').StateStore<TState>;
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
          readonly key: Editor['read']['key'];
          readonly nodes: import('../core').ReadNodesHelper;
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
            fn: (tx: import('../core').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('../core').Transaction) => void
            ) => any;
            readonly [key: string]: unknown;
          };
        };
        readonly tx: import('../core').Transaction;
      }) => any
    ) => any;
    readonly editor: Editor;
    readonly handle: (
      cmd: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly state: {
          readonly key: Editor['read']['key'];
          readonly nodes: import('../core').ReadNodesHelper;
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
            fn: (tx: import('../core').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('../core').Transaction) => void
            ) => any;
            readonly [key: string]: unknown;
          };
        };
        readonly tx: import('../core').Transaction;
      }) => any
    ) => any;
    readonly options: any;
    readonly plugin: any;
    readonly state: any;
    readonly store: import('../core').StateStore<TState>;
    readonly viewStore: any;
  }) => Record<string, unknown> | readonly any[];
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../core').Transaction;
  }) => void;
  readonly corrections?: readonly RootPluginRuleEntry[];
  readonly decode?: (ctx: any) => any;
  readonly decorate?:
    | ((ctx: any) => any)
    | {
        readonly observe?: (ctx: {
          readonly editor: Editor;
          readonly refresh: (opts?: any) => void;
          readonly store: import('../core').StateStore<TState>;
          readonly view: any;
          readonly viewStore: any;
        }) => any;
        readonly read?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly node: any;
          readonly path: Path;
          readonly store: import('../core').StateStore<TState>;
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
        readonly commit: import('../core').Commit;
        readonly editor: Editor;
      }) => void
    ) => void;
    readonly editor: Editor;
    readonly plugin: any;
    readonly store: import('../core').StateStore<TState>;
    readonly viewStore: any;
  }) => any;
  readonly encode?: (ctx: Record<string, unknown>) => any;
  readonly formats?:
    | ((ctx: {
        readonly defineFormats: {
          (
            spec: RootPluginFormatMap<TKey, TState>
          ): RootPluginFormatMap<TKey, never>;
          (target: unknown, spec: RootPluginFormatMap): RootPluginFormatMap;
        };
        readonly plugins: any;
        readonly schema: any;
      }) => any)
    | {
        readonly docx?: RootPluginCodecSpec;
        readonly html?: RootPluginCodecSpec & {
          readonly prepareDocument?: (ctx: {
            readonly document: {
              readonly querySelectorAll: <T = import('../core').DOMElementLike>(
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
  readonly dataTransferFormats?: ReadonlyArray<
    import('../core').PluginDataTransferFormatDeclaration<TState>
  >;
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
        readonly tx: import('../core').Transaction;
      }) => void)
    | readonly RootPluginRuleEntry[];
  readonly on?: {
    readonly commit?: (ctx: {
      readonly commit: import('../core').Commit;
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
    readonly state: Editor['read'];
    readonly store: import('../core').StateStore<TState>;
    readonly viewStore: any;
  }) => object;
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
    readonly tx: import('../core').Transaction;
  }) => Record<string, unknown>;
  readonly validate?: (value: any) => boolean;
  readonly viewState?: (() => any) | Record<string, unknown>;
}

/** Input specification accepted by definePlugin when constructing a headless plugin. */
export interface RootPluginSpecInput<
  TState extends object = Record<string, unknown>,
  TKey extends string = string,
> extends RootPluginSpecBase<TState, TKey> {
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
> = import('../core').PluginHandle<
  TConfig extends { readonly key: infer K extends string } ? K : string,
  Record<string, unknown>,
  TNode,
  Record<string, (...args: any[]) => any>,
  TApi,
  TState,
  TConfig
> &
  Pick<TConfig, Extract<keyof TConfig, 'initialState' | 'targetPlugins'>>;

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
  const TProperties extends Record<string, unknown> = Record<string, unknown>,
  const TSpec extends RootPluginSpecInput<
    any,
    Extract<keyof TProperties, string>
  > = RootPluginSpecInput<any, Extract<keyof TProperties, string>>,
>(
  key: TKey,
  spec?: TSpec & {
    readonly schema?:
      | ((ctx: any) => any)
      | {
          readonly element?: {
            readonly properties?: TProperties;
            readonly [key: string]: unknown;
          };
          readonly [key: string]: unknown;
        };
  }
): RootPluginHandle<
  InferRootSpecState<TSpec>,
  InferSchemaElementNode<TSpec>,
  InferRootSpecApi<TSpec>,
  TSpec & { readonly key: TKey; readonly name: TKey }
>;
export function definePlugin(specOrKey: any, maybeSpec?: any): any {
  if (typeof specOrKey === 'string') {
    if (!/^[a-z][A-Za-z0-9]*$/.test(specOrKey)) {
      throw new TypeError(
        'Plugin name must be a human-readable camelCase identifier'
      );
    }
    if (
      maybeSpec !== undefined &&
      (!maybeSpec || typeof maybeSpec !== 'object' || Array.isArray(maybeSpec))
    ) {
      throw new TypeError('Expected a plugin definition object');
    }
  }
  return _defineCorePlugin(
    normalizePluginSpecInput(specOrKey, maybeSpec) as any,
    typeof specOrKey === 'string'
  );
}
