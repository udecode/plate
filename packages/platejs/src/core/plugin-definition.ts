import type { DOMElementLike, Editor, ReadNodesHelper } from './editor-types';
import {
  definePlugin as _defineCorePlugin,
  type PluginHandle,
  type StateStore,
} from './plugins';
import type { PluginDataTransferFormatDeclaration } from './transfer-formats';
import type { Transaction } from './tx-types';
import type {
  Commit,
  DocumentValue,
  ElementNode,
  Path,
  TextNode,
} from './types';

type Rec = Record<string, unknown>;
type ExtraRec = { readonly [key: string]: unknown };
type CodecMatcher = ((node: any, ctx?: any) => boolean) | readonly Rec[];
type CommitCtx = ExtraRec & {
  readonly commit: Commit;
  readonly editor: Editor;
};
type NodePropsTransformCtx = ExtraRec & {
  readonly editor: Editor;
  readonly element: any;
  readonly nodeValue?: any;
  readonly path: Path;
  readonly props: any;
};

/** Normalizes a plugin key or specification object into a canonical spec record. */
export function normalizePluginSpecInput(specOrKey: any, maybeSpec?: any): Rec {
  if (typeof specOrKey === 'string') return { ...maybeSpec, key: specOrKey };
  if (
    specOrKey &&
    typeof specOrKey === 'object' &&
    !('key' in specOrKey) &&
    typeof specOrKey.name === 'string'
  ) {
    const { name, ...rest } = specOrKey as Rec;
    return { ...rest, key: name };
  }
  return specOrKey;
}

/** Encode, decode, and match hooks for serializing a plugin in an external format. */
export interface RootPluginCodecSpec<TEncode = any> extends ExtraRec {
  readonly decode?: (ctx: any) => any;
  readonly encode?: (ctx: TEncode) => any;
  readonly match?: CodecMatcher;
}

type RootHtmlCodecSpec<TKey extends string, TState> = RootPluginCodecSpec<
  ExtraRec & {
    readonly content: unknown;
    readonly contentRoot: (key: string) => unknown;
    readonly node: ElementNode;
    readonly pluginState: TState;
    readonly preserve: (...keys: TKey[]) => void;
    readonly value: any;
    readonly values: Rec;
  }
> & {
  readonly prepareDocument?: (
    ctx: ExtraRec & {
      readonly document: Document;
      readonly editor?: Editor;
      readonly report: (diagnostic: unknown) => void;
    }
  ) => unknown;
} & (
    | { readonly createsElement: true; readonly unwrap?: (ctx: any) => unknown }
    | { readonly createsElement?: false; readonly unwrap?: never }
  );

/** Map of format-specific codec definitions (HTML, Markdown, DOCX) on a root plugin. */
export interface RootPluginFormatMap<
  TKey extends string = string,
  TState = unknown,
> extends ExtraRec {
  readonly docx?: RootPluginCodecSpec;
  readonly element?: any;
  readonly html?:
    | RootHtmlCodecSpec<TKey, TState>
    | ReadonlyArray<RootHtmlCodecSpec<TKey, TState>>;
  readonly leaf?: any;
  readonly markdown?: RootPluginCodecSpec;
  readonly plainText?: ExtraRec & {
    readonly encode?: (ctx: {
      readonly document: DocumentValue;
      readonly node: any;
      readonly parent: any;
      readonly path: Path;
      readonly pluginState: any;
      readonly root: string;
    }) => any;
  };
  readonly version?: number;
}

/** Normalization or input rule entry registered on a root plugin specification. */
export interface RootPluginRuleEntry extends ExtraRec {
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: Transaction;
  }) => void;
  readonly corrections?: readonly RootPluginRuleEntry[];
  readonly event?: string;
}

type CommandContext = {
  readonly editor: Editor;
  readonly input: any;
  readonly state: {
    readonly '~state': import('./reader').ReadState;
    readonly key: Editor['read']['key'];
    readonly nodes: ReadNodesHelper;
    readonly points: any;
    readonly root: (name: string) => any;
    readonly roots: () => ReadonlyArray<
      ExtraRec & { readonly owners: readonly any[]; readonly root: string }
    >;
    readonly selection: any;
    readonly text: any;
    readonly transaction: ((fn: (tx: Transaction) => void) => any) &
      ExtraRec & {
        readonly extend: (base: any, fn: (tx: Transaction) => void) => any;
      };
  };
  readonly tx: Transaction;
};

type PluginStoreCtx<TState extends object> = {
  readonly api: any;
  readonly editor: Editor;
  readonly options: any;
  readonly plugin: any;
  readonly state: any;
  readonly store: StateStore<TState>;
  readonly viewStore: any;
};

type ShortcutFn = (ctx: ExtraRec & { readonly editor: Editor }) => any;

/** Core configuration fields shared by headless Plate plugin definitions. */
export interface RootPluginSpecBase<
  TState extends object = Rec,
  TKey extends string = string,
> {
  readonly afterPublish?: (ctx: CommitCtx) => void;
  readonly api?: (ctx: PluginStoreCtx<TState>) => Rec;
  readonly commands?: (
    ctx: PluginStoreCtx<TState> & {
      readonly around: (
        cmd: any,
        fn: (
          c: CommandContext & {
            readonly next: ((...args: any[]) => any) &
              ExtraRec & { readonly after: (...args: any[]) => any };
          }
        ) => any
      ) => any;
      readonly handle: (cmd: any, fn: (c: CommandContext) => any) => any;
    }
  ) => Rec | readonly any[];
  readonly correct?: RootPluginRuleEntry['correct'];
  readonly corrections?: readonly RootPluginRuleEntry[];
  readonly dataTransferFormats?: ReadonlyArray<
    PluginDataTransferFormatDeclaration<TState>
  >;
  readonly decode?: (ctx: any) => any;
  readonly decorate?:
    | ((ctx: any) => any)
    | (ExtraRec & {
        readonly observe?: (ctx: {
          readonly editor: Editor;
          readonly refresh: (opts?: any) => void;
          readonly store: StateStore<TState>;
          readonly view: any;
          readonly viewStore: any;
        }) => any;
        readonly read?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly node: any;
          readonly path: Path;
          readonly store: StateStore<TState>;
          readonly view: any;
          readonly viewStore: any;
        }) => any;
        readonly static?: boolean;
      });
  readonly docx?: RootPluginCodecSpec;
  readonly editOnly?: boolean | Readonly<Rec>;
  readonly effects?: (ctx: {
    readonly afterPublish: (
      fn: (c: { readonly commit: Commit; readonly editor: Editor }) => void
    ) => void;
    readonly editor: Editor;
    readonly plugin: any;
    readonly store: StateStore<TState>;
    readonly viewStore: any;
  }) => any;
  readonly encode?: (ctx: Rec) => any;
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
    | (ExtraRec & {
        readonly docx?: RootPluginCodecSpec;
        readonly html?: RootPluginCodecSpec & {
          readonly prepareDocument?: (
            ctx: ExtraRec & {
              readonly document: ExtraRec & {
                readonly querySelectorAll: <T = DOMElementLike>(
                  selector: string
                ) => Iterable<T> & {
                  readonly length: number;
                  readonly [index: number]: T;
                };
              };
              readonly editor?: Editor;
            }
          ) => any;
        };
        readonly markdown?: RootPluginCodecSpec;
      });
  readonly handler?: (
    ctx: ExtraRec & { readonly editor: Editor; readonly event?: any }
  ) => any;
  readonly html?: RootPluginCodecSpec;
  readonly initialState?: TState | (() => TState);
  readonly inject?: ExtraRec & {
    readonly nodeProps?: ExtraRec & {
      readonly nodeKey?: string;
      readonly query?: (
        ctx: ExtraRec & {
          readonly editor: Editor;
          readonly element: any;
          readonly nodeProps: any;
          readonly path: Path;
        }
      ) => boolean;
      readonly transformProps?: (ctx: NodePropsTransformCtx) => any;
    };
  };
  readonly inputRules?: readonly any[];
  readonly invariants?: readonly RootPluginRuleEntry[];
  readonly key?: string;
  readonly markdown?: RootPluginCodecSpec;
  readonly match?: CodecMatcher;
  readonly nodeProps?: ExtraRec & {
    readonly nodeKey?: string;
    readonly transformProps?: (ctx: NodePropsTransformCtx) => any;
  };
  readonly normalize?:
    | RootPluginRuleEntry['correct']
    | readonly RootPluginRuleEntry[];
  readonly on?: ExtraRec & { readonly commit?: (ctx: CommitCtx) => void };
  readonly options?: Rec;
  readonly parsers?: Record<string, RootPluginCodecSpec>;
  readonly placeholder?:
    | string
    | ((
        ctx: ExtraRec & {
          readonly editor: Editor;
          readonly node: any;
          readonly path: Path;
          readonly type: string;
        }
      ) => any);
  readonly read?: (ctx: {
    readonly document: any;
    readonly editor: Editor;
    readonly state: Editor['read'];
    readonly store: StateStore<TState>;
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
  readonly rules?: Rec | readonly RootPluginRuleEntry[];
  readonly schema?: ((ctx: any) => any) | Rec;
  readonly serializers?: Record<string, RootPluginCodecSpec>;
  readonly shortcuts?: Record<
    string,
    ShortcutFn | (ExtraRec & { readonly handler?: ShortcutFn })
  >;
  readonly slots?: Rec;
  readonly state?: Rec;
  readonly transformProps?: (ctx: NodePropsTransformCtx) => Rec;
  readonly update?: (ctx: {
    readonly editor: Editor;
    readonly schema: { readonly type: string };
    readonly tx: Transaction;
  }) => Rec;
  readonly validate?: (value: any) => boolean;
  readonly viewState?: (() => any) | Rec;
}

/** Input specification accepted by definePlugin when constructing a headless plugin. */
export interface RootPluginSpecInput<
  TState extends object = Rec,
  TKey extends string = string,
>
  extends RootPluginSpecBase<TState, TKey>, ExtraRec {}

type InferSchemaElementNode<TSpec> = TSpec extends {
  readonly schema?: {
    readonly element?: { readonly properties?: infer P extends object };
  };
}
  ? ElementNode & {
      readonly [K in keyof P]: P[K] extends { readonly __valueType?: infer V }
        ? V
        : any;
    }
  : ElementNode;

type InferState<TSpec, Key extends string> = TSpec extends {
  readonly [K in Key]: () => infer S extends object;
}
  ? S
  : TSpec extends { readonly [K in Key]: infer S extends object }
    ? S
    : Record<never, never>;

type InferRootSpecState<
  TSpec,
  State = InferState<TSpec, 'initialState'> &
    InferState<TSpec, 'initialViewState'>,
> = [keyof State] extends [never] ? Rec : State;

type InferRootSpecApi<TSpec> = TSpec extends {
  readonly api: (...args: any[]) => infer A extends object;
}
  ? A
  : Rec;

/** Typed plugin handle returned by definePlugin for core Plate plugins. */
export type RootPluginHandle<
  TState extends object = Rec,
  TNode extends ElementNode | TextNode = ElementNode,
  TApi extends object = Rec,
  TConfig = unknown,
> = PluginHandle<
  TConfig extends { readonly key: infer K extends string } ? K : string,
  Rec,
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
  const TProperties extends Rec = Rec,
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
