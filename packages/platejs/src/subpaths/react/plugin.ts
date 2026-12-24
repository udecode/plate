import type { ComponentType, ReactNode } from 'react';

import {
  type AnyPluginHandle,
  type Commit,
  type ConfiguredPlugin,
  definePlugin as defineCorePlugin,
  type ElementNode,
  type Path,
  type PluginHandle,
  type PluginHandleAccess,
  type Range,
  type ReadNodesHelper,
  type StateStore,
  type TextNode,
  type Transaction,
} from '../../core';
import { isObj } from '../../core/plugin-utils';
import { registryWidgetAdapter } from '../node-view/react';
import type { RootPluginSpecBase } from '../root';
import { normalizePluginSpecInput } from '../root/base';
import { wrapViewAttributes } from './attributes';
import {
  configuredRuntimes,
  CONTENT_RUNTIME,
  type ContentRuntime,
  registerDefaultRegistry,
} from './dom-state';
import type {
  EditableSiblingProps,
  EditorLeafProps,
  RenderNodeWrapper,
  RenderNodeWrapperDescriptor,
  WrapContentProps,
  WrapRootProps,
} from './elements';
import { ScopedEditorRoot } from './provider';
import type { Editor, NodeComponent } from './types';

type AnyFn = (...args: any[]) => any;
type Rec = Record<string, unknown>;
type Ext<T> = T & Rec;

/** Encode, decode, and match callbacks for serializing a React plugin in external formats. */
export interface PluginCodecSpec {
  readonly decode?: AnyFn;
  readonly encode?: AnyFn;
  readonly match?: (node: any, ctx?: any) => boolean;
  readonly [key: string]: unknown;
}

type CorrectFn = (ctx: {
  readonly editor: Editor;
  readonly entry: readonly [any, Path];
  readonly node: any;
  readonly path: Path;
  readonly tx: Transaction;
}) => void;

type AroundHook = (
  ctx: Rec,
  hooks: Ext<{
    readonly around: (
      cmd: any,
      fn: (
        c: Ext<{
          readonly editor: Editor;
          readonly next: AnyFn;
          readonly state: any;
          readonly tx: Transaction;
        }>
      ) => any
    ) => void;
  }>
) => any;

/** Normalization or event rule entry configured on a React plugin. */
export interface ReactPluginRuleEntry {
  readonly correct?: CorrectFn;
  readonly event?: string;
  readonly [key: string]: unknown;
}

type BaseCtx<S extends object> = {
  readonly api: any;
  readonly editor: Editor;
  readonly options: any;
  readonly plugin: any;
  readonly slots: any;
  readonly state: any;
  readonly store: StateStore<S>;
  readonly update: any;
  readonly viewStore: any;
};

type ShortcutCtx = Omit<BaseCtx<any>, 'options' | 'plugin' | 'state'> & {
  readonly event: KeyboardEvent;
};
type LeafAttr = Rec | ((props: EditorLeafProps) => Rec);

type CmdState = {
  readonly '~state': import('../../core').ReadState;
  readonly marks: () => Readonly<Rec> | null;
  readonly nodes: ReadNodesHelper & {
    readonly block: (opts?: any) => readonly [ElementNode, Path] | undefined;
  };
  readonly selection: any;
  readonly text: Ext<{ readonly string: (at?: any, root?: string) => string }>;
  readonly transaction: ((fn: (tx: Transaction) => void) => any) &
    Ext<{ readonly extend: (base: any, fn: (tx: Transaction) => void) => any }>;
};

/** Configuration and extension options accepted by React plugins and definePlugin. */
export interface ReactPluginConfigOptions<S extends object = Rec> extends Omit<
  RootPluginSpecBase<S>,
  'api' | 'commands' | 'initialState' | 'shortcuts' | 'slots'
> {
  readonly aboveNodes?: (ctx: Rec) => any;
  readonly api?: (ctx: BaseCtx<S>) => Rec;
  readonly belowNodes?: (ctx: Rec) => any;
  readonly commands?: (
    ctx: BaseCtx<S> & {
      readonly around: (
        cmd: any,
        fn: (c: {
          readonly editor: Editor;
          readonly input: any;
          readonly next: AnyFn & Ext<{ readonly after: AnyFn }>;
          readonly state: CmdState;
          readonly tx: Transaction;
        }) => any
      ) => any;
    }
  ) => Rec | readonly any[];
  readonly component?: NodeComponent | string;
  readonly correct?: CorrectFn;
  readonly corrections?: readonly ReactPluginRuleEntry[];
  readonly decode?: AnyFn;
  readonly decorate?:
    | AnyFn
    | Ext<{
        readonly observe?: (ctx: {
          readonly editor: Editor;
          readonly refresh: (opts?: any) => void;
          readonly store: StateStore<S>;
          readonly viewStore: any;
        }) => any;
        readonly read?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly node: any;
          readonly path: Path;
          readonly store: StateStore<S>;
          readonly viewStore: any;
        }) => any;
        readonly static?: boolean;
      }>;
  readonly decorations?: (ctx: {
    readonly editor: Editor;
    readonly refresh: () => void;
    readonly store: any;
    readonly view: any;
  }) => any;
  readonly initialState?: Partial<S> | (() => S);
  readonly initialViewState?: (() => any) | Rec;
  readonly intercept?: AroundHook;
  readonly middleware?: AroundHook;
  readonly node?: Rec;
  readonly on?: Ext<{
    readonly commit?: (ctx: { commit: Commit; editor: Editor }) => unknown;
    readonly cut?: (ctx: { editor: Editor; event: ClipboardEvent }) => unknown;
    readonly keyDown?: (ctx: {
      api: any;
      editor: Editor;
      event: KeyboardEvent;
    }) => unknown;
    readonly nodeChange?: (ctx: { commit: Commit; editor: Editor }) => unknown;
    readonly pointerSelectionEnd?: (ctx: {
      editor: Editor;
      selection: Range;
    }) => unknown;
    readonly textChange?: (ctx: { commit: Commit; editor: Editor }) => unknown;
  }>;
  readonly render?: Ext<{
    readonly mark?: Ext<{
      readonly leafAttributes?: LeafAttr;
      readonly textAttributes?: LeafAttr;
    }>;
  }>;
  readonly renderAboveEditable?: ComponentType<any>;
  readonly renderBelowEditable?: ComponentType<any>;
  readonly shortcuts?: Record<
    string,
    | null
    | ((ctx: ShortcutCtx) => any)
    | Ext<{ readonly handler?: (ctx: ShortcutCtx) => any }>
  >;
  readonly slots?: Ext<{
    readonly afterEditable?: (slotProps: EditableSiblingProps) => any;
    readonly caret?: (slotProps: EditableSiblingProps) => ReactNode;
    readonly contentBoundary?: any;
    readonly wrapContent?: (props: WrapContentProps) => ReactNode;
    readonly wrapNode?: RenderNodeWrapper | RenderNodeWrapperDescriptor;
    readonly wrapNodeChildren?: RenderNodeWrapper;
    readonly wrapRoot?: (props: WrapRootProps) => ReactNode;
  }>;
  readonly [key: string]: unknown;
}

type InferSchemaNode<T> = T extends {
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
type InferField<T, K extends string> =
  T extends Record<K, () => infer S extends object>
    ? S
    : T extends Record<K, infer S extends object>
      ? S
      : Record<never, never>;
type InferSpecState<T> = [
  keyof (InferField<T, 'initialState'> & InferField<T, 'initialViewState'>),
] extends [never]
  ? Rec
  : InferField<T, 'initialState'> & InferField<T, 'initialViewState'>;
type InferSpecApi<T> = T extends {
  readonly api: (...args: any[]) => infer A extends object;
}
  ? A
  : Rec;
type FallbackOptState<H> = H extends {
  readonly defaultOptions: {
    readonly initialState?: Partial<infer S extends object>;
  };
}
  ? [keyof S] extends [never]
    ? Rec
    : S
  : Rec;
type KnownKeys<T> = keyof {
  [K in keyof T as string extends K ? never : K]: T[K];
};
type ExtractState<H> = 0 extends 1 & H
  ? any
  : H extends {
        readonly of: (
          e: any
        ) => PluginHandleAccess<any, any, any, infer S extends object>;
      }
    ? [S[keyof S]] extends [never]
      ? FallbackOptState<H>
      : [KnownKeys<S>] extends [never]
        ? FallbackOptState<H>
        : S
    : Rec;

/** Creates a typed React plugin handle from a plugin configuration specification. */
export function definePlugin<
  S extends object = Rec,
  T extends ReactPluginConfigOptions<S> = ReactPluginConfigOptions<S>,
>(
  spec: T & { readonly initialState?: S | (() => S) }
): ReactPluginHandle<
  PluginHandle<
    string,
    Rec,
    InferSchemaNode<T>,
    Record<string, AnyFn>,
    InferSpecApi<T>,
    InferSpecState<T>
  >
>;
export function definePlugin<
  S extends object = Rec,
  T extends ReactPluginConfigOptions<S> = ReactPluginConfigOptions<S>,
  const K extends string = string,
>(
  key: K,
  spec?: T & { readonly initialState?: S | (() => S) }
): ReactPluginHandle<
  PluginHandle<
    K,
    Rec,
    InferSchemaNode<T>,
    Record<string, AnyFn>,
    InferSpecApi<T>,
    InferSpecState<T>,
    T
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
export type ReactPluginExtendInput<H extends AnyPluginHandle> =
  | ReactPluginConfigOptions<ExtractState<H>>
  | ((
      ctx: Ext<{
        readonly editor: Editor;
        readonly plugin: H;
        readonly schema: Rec;
      }>
    ) => ReactPluginConfigOptions<ExtractState<H>>);

type MergeExtend<H extends AnyPluginHandle, E> =
  H extends PluginHandle<
    infer K extends string,
    infer O,
    infer N extends ElementNode | TextNode,
    infer C extends Record<string, AnyFn>,
    infer A extends object,
    infer S extends object,
    infer TC
  >
    ? PluginHandle<
        K,
        O,
        N,
        C,
        E extends { readonly api: (...args: any[]) => infer EA extends object }
          ? A & EA
          : A,
        S & InferField<E, 'initialState'> & InferField<E, 'initialViewState'>,
        TC
      >
    : H;

/** Typed React plugin handle with configure, extend, render, and state helpers. */
export type ReactPluginHandle<H extends AnyPluginHandle = AnyPluginHandle> =
  Omit<H, 'configure' | 'extend'> & {
    readonly api: any;
    readonly base: H;
    configure(
      config:
        | ReactPluginConfigOptions<ExtractState<H>>
        | ((ctx: any) => ReactPluginConfigOptions<ExtractState<H>>)
    ): ConfiguredPlugin<H> & ReactPluginHandle<H>;
    readonly defaultOptions: H['defaultOptions'];
    extend<
      E extends ReactPluginConfigOptions<any> = ReactPluginConfigOptions<any>,
    >(
      config:
        | E
        | ((
            ctx: Omit<BaseCtx<any>, 'options' | 'plugin' | 'state'> & {
              readonly plugin: H;
              readonly schema: any;
            }
          ) => E)
    ): ReactPluginHandle<MergeExtend<H, E>>;
    readonly key: H['key'];
    readonly name: H['key'];
    readonly of: H['of'];
    readonly rules: any;
    readonly schema: any;
    readonly shortcuts: any;
    readonly slots: any;
    readonly spec: H['spec'];
  };

type AdapterDeps<T> = T extends {
  readonly dependencies: ReadonlyArray<infer D>;
}
  ? D
  : never;

let cachedRegistryStage: import('../../react').PlateViewStage | undefined;
const getRegistryStage = () =>
  (cachedRegistryStage ??= registryWidgetAdapter());

const specNeedsRegistry = (spec: unknown): boolean => {
  if (typeof spec === 'function') return true;
  if (!isObj(spec)) return false;
  const r = isObj(spec.render) ? spec.render : undefined;
  const s = isObj(spec.slots) ? spec.slots : undefined;
  const inj = isObj(spec.inject) ? spec.inject : undefined;
  return Boolean(
    ('component' in spec && spec.component != null) ||
    (r && (r.mark != null || r.attributes != null)) ||
    (s && (s.wrapNode != null || s.wrapNodeChildren != null)) ||
    (inj &&
      (inj.nodeProps != null || inj.isLeaf === true || inj.isElement === true))
  );
};

const specNeedsViewAttrs = (spec: unknown): boolean =>
  typeof spec === 'function' ||
  (isObj(spec) &&
    isObj(spec.render) &&
    spec.render.useViewElementAttributes != null);

const mergeRuntime = (
  prev: ContentRuntime | undefined,
  spec: unknown
): ContentRuntime => {
  const needReg = !prev?.registry && specNeedsRegistry(spec);
  const needAttr = !prev?.wrapAttributes && specNeedsViewAttrs(spec);
  const needRoot = !prev?.Root;
  return !prev || needReg || needAttr || needRoot
    ? {
        ...prev,
        ...(needReg && { registry: getRegistryStage() }),
        ...(needRoot && { Root: ScopedEditorRoot }),
        ...(needAttr && { wrapAttributes: wrapViewAttributes }),
      }
    : prev;
};

/** Wraps a headless vNext PluginHandle into a React plugin supporting `.configure({ component, inputRules, shortcuts, rules })` and `.extend(...)`. */
export function toReactPlugin<H extends AnyPluginHandle>(
  base: ConfiguredPlugin<H>
): ReactPluginHandle<H>;
export function toReactPlugin<
  H extends AnyPluginHandle,
  const A extends ReactPluginConfigOptions<any> = ReactPluginConfigOptions<any>,
>(
  base: H,
  options?:
    | A
    | ((ctx: { editor: Editor; store: StateStore<ExtractState<H>> }) => A)
): ReactPluginHandle<MergeExtend<H, A>> & {
  readonly dependencies: ReadonlyArray<
    AdapterDeps<H['__pluginConfig']> | AdapterDeps<A>
  >;
};
export function toReactPlugin(
  base: AnyPluginHandle | ConfiguredPlugin<AnyPluginHandle>,
  options?: any
): any {
  registerDefaultRegistry(getRegistryStage);
  if ('__configured' in base) {
    if (options) throw new TypeError('Plugin is already configured');
    const rt = mergeRuntime(
      mergeRuntime(
        undefined,
        (base as { handle?: AnyPluginHandle }).handle?.spec
      ),
      (base as { options?: unknown }).options
    );
    if (rt && !configuredRuntimes.has(base)) configuredRuntimes.set(base, rt);
    return base;
  }
  return wrapReactHandle(
    base,
    mergeRuntime(mergeRuntime(undefined, base.spec), options),
    options,
    mergeRuntime
  );
}

/** A non-rendering plugin can expose React configuration without a widget adapter. */
export function wrapReactHandle<T extends AnyPluginHandle>(
  base: T,
  runtime?: ContentRuntime,
  options?: any,
  mergeRt?: (
    prev: ContentRuntime | undefined,
    spec: unknown
  ) => ContentRuntime | undefined
): ReactPluginHandle<T> {
  const wrap = (
    inner: AnyPluginHandle,
    rt: ContentRuntime | undefined,
    component?: unknown
  ): any => {
    const configure = (next: any) => {
      const nextRt = mergeRt ? mergeRt(rt, next) : rt;
      return Object.freeze({
        ...inner.configure(
          component === undefined
            ? next
            : typeof next === 'function'
              ? (ctx: any) => ({ component, ...next(ctx) })
              : { component, ...next }
        ),
        ...(nextRt && { [CONTENT_RUNTIME]: nextRt }),
        base: inner,
      });
    };
    return Object.freeze({
      ...inner,
      ...(component !== undefined ? configure({}) : {}),
      ...(rt && { [CONTENT_RUNTIME]: rt }),
      base: inner,
      configure,
      dependencies: inner.spec.dependencies ?? [],
      extend: (next: any) =>
        wrap(inner.extend(next), mergeRt ? mergeRt(rt, next) : rt, component),
      name: inner.key,
    });
  };
  if (!options) return wrap(base, runtime);
  if (typeof options === 'function') return wrap(base.extend(options), runtime);
  const { component, ...stage } = options;
  return wrap(base.extend(stage), runtime, component);
}
