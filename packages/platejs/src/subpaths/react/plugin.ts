import type { ComponentType, ReactNode } from 'react';

import {
  type Path,
  type ElementNode,
  type Commit,
  type Range,
  definePlugin as defineCorePlugin,
  type AnyPluginHandle,
  type TextNode,
} from '../../core';
import { registryWidgetAdapter } from '../../react';
import type { RootPluginSpecBase } from '../root';
import { normalizePluginSpecInput } from '../root/base';
import { bindContentPointer } from './content-pointer';
import {
  configuredRuntimes,
  CONTENT_RUNTIME,
  type ContentRuntime,
} from './content-runtime';
import type {
  EditorLeafProps,
  EditableSiblingProps,
  WrapContentProps,
  RenderNodeWrapper,
  RenderNodeWrapperDescriptor,
  WrapRootProps,
} from './elements';
import { ScopedEditorRoot } from './provider';
import type { Editor, NodeComponent } from './types';

/** Encode, decode, and match callbacks for serializing a React plugin in external formats. */
export interface PluginCodecSpec {
  readonly decode?: (ctx: any) => any;
  readonly encode?: (ctx: any) => any;
  readonly match?: (node: any, ctx?: any) => boolean;
  readonly [key: string]: unknown;
}

/** Normalization or event rule entry configured on a React plugin. */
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

/** Configuration and extension options accepted by React plugins and definePlugin. */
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
  readonly component?: NodeComponent | string;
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
  readonly on?: {
    readonly commit?: (ctx: { editor: Editor; commit: Commit }) => unknown;
    readonly cut?: (ctx: { editor: Editor; event: ClipboardEvent }) => unknown;
    readonly keyDown?: (ctx: {
      api: any;
      editor: Editor;
      event: KeyboardEvent;
    }) => unknown;
    readonly nodeChange?: (ctx: { editor: Editor; commit: Commit }) => unknown;
    readonly textChange?: (ctx: { editor: Editor; commit: Commit }) => unknown;
    readonly pointerSelectionEnd?: (ctx: {
      editor: Editor;
      selection: Range;
    }) => unknown;
    readonly [key: string]: unknown;
  };
  readonly render?: {
    readonly mark?: {
      readonly leafAttributes?:
        | Record<string, unknown>
        | ((props: EditorLeafProps) => Record<string, unknown>);
      readonly textAttributes?:
        | Record<string, unknown>
        | ((props: EditorLeafProps) => Record<string, unknown>);
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly renderAboveEditable?: ComponentType<any>;
  readonly renderBelowEditable?: ComponentType<any>;
  readonly shortcuts?: Record<
    string,
    | null
    | ((ctx: {
        readonly api: any;
        readonly editor: Editor;
        readonly event: KeyboardEvent;
        readonly slots: any;
        readonly store: any;
        readonly update: any;
        readonly viewStore: any;
      }) => any)
    | {
        readonly handler?: (ctx: {
          readonly api: any;
          readonly editor: Editor;
          readonly event: KeyboardEvent;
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
    readonly caret?: (slotProps: EditableSiblingProps) => ReactNode;
    readonly contentBoundary?: any;
    readonly wrapContent?: (props: WrapContentProps) => ReactNode;
    readonly wrapNode?: RenderNodeWrapper | RenderNodeWrapperDescriptor;
    readonly wrapNodeChildren?: RenderNodeWrapper;
    readonly wrapRoot?: (props: WrapRootProps) => ReactNode;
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
      ? THandle extends {
          readonly defaultOptions: {
            readonly initialState?: Partial<infer OptS extends object>;
          };
        }
        ? [keyof OptS] extends [never]
          ? Record<string, unknown>
          : OptS
        : Record<string, unknown>
      : string extends keyof S
        ? THandle extends {
            readonly defaultOptions: {
              readonly initialState?: Partial<infer OptS extends object>;
            };
          }
          ? [keyof OptS] extends [never]
            ? S
            : OptS
          : S
        : S
    : Record<string, unknown>;

/** Creates a typed React plugin handle from a plugin configuration specification. */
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
  const TKey extends string = string,
>(
  key: TKey,
  spec?: TSpec & { readonly initialState?: TState | (() => TState) }
): ReactPluginHandle<
  import('../../core').PluginHandle<
    TKey,
    Record<string, unknown>,
    InferReactSchemaNode<TSpec>,
    Record<string, (...args: any[]) => any>,
    InferReactSpecApi<TSpec>,
    InferReactSpecState<TSpec>,
    TSpec
  >
>;

export function definePlugin(specOrKey: any, maybeSpec?: any): any {
  return toReactPlugin(
    defineCorePlugin(
      normalizePluginSpecInput(specOrKey, maybeSpec) as any,
      typeof specOrKey === 'string'
    )
  );
}

/** Object or factory callback accepted by a React plugin's extend method. */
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
  infer TState extends object,
  infer TConfig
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
      TState & InferReactInitialState<TExt> & InferReactViewState<TExt>,
      TConfig
    >
  : THandle;

/** Typed React plugin handle with configure, extend, render, and state helpers. */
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

type AdapterDependencies<T> = T extends {
  readonly dependencies: ReadonlyArray<infer D>;
}
  ? D
  : never;

/** Wraps a headless vNext PluginHandle into a React plugin supporting `.configure({ component, inputRules, shortcuts, rules })` and `.extend(...)`. */
export function toReactPlugin<THandle extends AnyPluginHandle>(
  base: import('../../core').ConfiguredPlugin<THandle>
): ReactPluginHandle<THandle>;

export function toReactPlugin<
  THandle extends AnyPluginHandle,
  const A extends ReactPluginConfigOptions<any> = ReactPluginConfigOptions<any>,
>(
  base: THandle,
  options?:
    | A
    | ((ctx: {
        editor: Editor;
        store: import('../../core').StateStore<ExtractHandleState<THandle>>;
      }) => A)
): ReactPluginHandle<MergeReactExtendHandle<THandle, A>> & {
  readonly dependencies: ReadonlyArray<
    AdapterDependencies<THandle['__pluginConfig']> | AdapterDependencies<A>
  >;
};

export function toReactPlugin(
  base:
    | AnyPluginHandle
    | import('../../core').ConfiguredPlugin<AnyPluginHandle>,
  options?: any
): any {
  const runtime: ContentRuntime = {
    Root: ScopedEditorRoot,
    registry: registryWidgetAdapter(),
    pointer: bindContentPointer,
  };
  if ('__configured' in base) {
    if (options) throw new TypeError('Plugin is already configured');
    if (!configuredRuntimes.has(base)) configuredRuntimes.set(base, runtime);
    return base;
  }
  return wrapReactHandle(base, runtime, options);
}

/** A non-rendering plugin can expose React configuration without a widget adapter. */
export function wrapReactHandle<T extends AnyPluginHandle>(
  base: T,
  runtime?: ContentRuntime,
  options?: any
): ReactPluginHandle<T> {
  const capabilities = runtime ? { [CONTENT_RUNTIME]: runtime } : {};
  const wrap = (inner: AnyPluginHandle, component?: unknown): any => {
    const configure = (next: any) =>
      Object.freeze({
        ...inner.configure(
          component === undefined
            ? next
            : typeof next === 'function'
              ? (ctx: any) => ({ component, ...next(ctx) })
              : { component, ...next }
        ),
        ...capabilities,
        base: inner,
      });
    return Object.freeze({
      ...inner,
      ...(component !== undefined ? configure({}) : {}),
      ...capabilities,
      base: inner,
      configure,
      dependencies: inner.spec.dependencies ?? [],
      extend: (next: any) => wrap(inner.extend(next), component),
      name: inner.key,
    });
  };
  if (!options) return wrap(base);
  if (typeof options === 'function') return wrap(base.extend(options));
  const { component, ...stage } = options;
  return wrap(base.extend(stage), component);
}
