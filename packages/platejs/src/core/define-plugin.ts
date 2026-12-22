import type { Editor } from './editor-types';
import { isObj } from './plugin-utils';
import type {
  AnyPlugin,
  AnyPluginHandle,
  ConfiguredPlugin,
  PluginExtendResult,
  PluginHandle,
  PluginSpec,
} from './plugins';
import type { ElementNode, TextNode } from './types';

type EmptyRecord = Record<string, never>;
type PluginCommandMap = Readonly<Record<string, (...args: any[]) => any>>;
type AnyFn = (...args: any[]) => any;

const { freeze } = Object;
const isFn = (v: unknown): v is AnyFn => typeof v === 'function';

export interface HandleMeta {
  act?: ReadonlyArray<(ctx: Record<string, unknown>) => unknown>;
  extFns?: ReadonlyArray<(ctx: any) => PluginExtendResult>;
  lineage?: symbol;
  parent?: AnyPluginHandle;
  extension?: unknown;
}

export const HANDLE_META =
  /*#__PURE__*/
  new WeakMap<AnyPluginHandle, HandleMeta>();
const SPEC_LINEAGE =
  /*#__PURE__*/
  new WeakMap<object, symbol>();

export interface PluginLifecycleHooks {
  readonly checkConfig: (
    value: unknown,
    pluginKey: string
  ) => Record<string, unknown>;
  readonly configuredExtras?: Record<string, unknown>;
  readonly extend: (
    handle: AnyPluginHandle,
    spec: Record<string, unknown>,
    ext: unknown,
    defaultOptions: unknown,
    meta: HandleMeta
  ) => Record<string, unknown>;
  readonly extraProps?: Record<PropertyKey, unknown>;
  readonly prepare: (spec: Record<string, unknown>) => Record<string, unknown>;
}

export function unwrapBaseHandle(handle: AnyPluginHandle): AnyPluginHandle {
  let cur: AnyPluginHandle = handle;
  while (true) {
    const { base } = cur as { readonly base?: AnyPluginHandle };
    if (!base || base === cur) break;
    cur = base;
  }
  return cur;
}

export function readHandleMeta(
  handle: AnyPluginHandle
): HandleMeta | undefined {
  return HANDLE_META.get(handle) ?? HANDLE_META.get(unwrapBaseHandle(handle));
}

/** Type guard checking whether a plugin entry was created via .configure. */
export function isConfiguredPlugin(
  plugin: AnyPlugin
): plugin is ConfiguredPlugin<any> {
  return (
    isObj(plugin) && Boolean((plugin as ConfiguredPlugin<any>).__configured)
  );
}

/** Returns the nominal lineage symbol identifying a plugin handle family. */
export function getPluginLineage(handle: AnyPluginHandle): symbol {
  const base = unwrapBaseHandle(handle);
  const existing = HANDLE_META.get(handle) ?? HANDLE_META.get(base);
  if (existing?.lineage) return existing.lineage;
  const lineage = SPEC_LINEAGE.get(base.spec) ?? Symbol(base.key);
  const baseMeta = HANDLE_META.get(base);
  if (baseMeta) baseMeta.lineage = lineage;
  else HANDLE_META.set(base, { lineage });
  if (isObj(base.spec)) SPEC_LINEAGE.set(base.spec, lineage);
  return lineage;
}

/** Phantom type witness for declaring a plugin's element or text node type without casts. */
export function pluginNodeType<T extends ElementNode | TextNode>():
  | T
  | undefined {
  return undefined;
}

const checkLeafConfig = (value: unknown): Record<string, unknown> => {
  if (!isObj(value) || Array.isArray(value)) {
    throw new TypeError('Expected plugin configuration object');
  }
  return value;
};

const capsOf = (caps: unknown, opts: unknown): readonly unknown[] =>
  isFn(caps)
    ? (caps(opts) as readonly unknown[])
    : ((caps as readonly unknown[]) ?? []);

function createPluginHandle<
  const TKey extends string,
  TOptions,
  TNode extends ElementNode | TextNode,
  TCommands extends PluginCommandMap,
  TApi extends object,
  TState extends object,
>(
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>,
  lineage: symbol,
  _named?: boolean,
  meta: HandleMeta = {},
  hooks?: PluginLifecycleHooks | null
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  const { key, schema, slots } = spec;
  const defaultOptions = (spec.options ?? {}) as TOptions;
  const check = hooks
    ? (v: unknown) => hooks.checkConfig(v, key)
    : checkLeafConfig;
  const finish = <T extends Record<string, unknown>>(obj: T): T => {
    if (schema !== undefined) (obj as Record<string, unknown>).schema = schema;
    return freeze(obj);
  };

  const handle = {
    ...hooks?.extraProps,
    configure: (options: unknown) =>
      finish({
        ...hooks?.configuredExtras,
        __configured: true,
        handle,
        key,
        name: key,
        options: freeze(
          isFn(options)
            ? { __configure: (editor: Editor) => check(options({ editor })) }
            : { ...check(options) }
        ),
        slots: {
          ...slots,
          ...(options as { readonly slots?: Record<string, unknown> }).slots,
        },
      }),
    dependencies: spec.dependencies ?? [],
    defaultOptions,
    extend: (ext: any) => {
      const nextMeta: HandleMeta = {
        ...meta,
        extension: ext,
        parent: handle as unknown as AnyPluginHandle,
      };
      const activeHooks = hooks;
      let nextSpec: any;
      if (activeHooks) {
        nextSpec = activeHooks.extend(
          handle as unknown as AnyPluginHandle,
          spec as unknown as Record<string, unknown>,
          ext,
          defaultOptions,
          nextMeta
        );
      } else if (isFn(ext)) {
        nextSpec = { ...spec };
        nextMeta.extFns = [
          ...(meta.extFns ?? []),
          ext as (ctx: any) => PluginExtendResult,
        ];
      } else {
        const bc = spec.capabilities;
        const ec = ext.capabilities;
        nextSpec = {
          ...spec,
          ...ext,
          key,
          options: {
            ...(defaultOptions as Record<string, unknown>),
            ...ext.options,
          },
          ...(spec.shortcuts || ext.shortcuts
            ? { shortcuts: { ...spec.shortcuts, ...ext.shortcuts } }
            : {}),
        };
        if (bc || ec) {
          nextSpec.capabilities = (o: TOptions) => [
            ...capsOf(bc, o),
            ...capsOf(ec, o),
          ];
        }
      }
      return createPluginHandle(
        nextSpec,
        lineage,
        false,
        nextMeta,
        activeHooks ?? hooks
      );
    },
    key,
    name: key,
    of: (editor: Editor) =>
      editor._resolvePlugin(key, handle as unknown as AnyPluginHandle),
    slots: slots ?? {},
    spec,
  } as Record<string, unknown>;
  if (spec.initialState !== undefined) handle.initialState = spec.initialState;
  if (spec.targetPlugins) {
    handle.targetPlugins = freeze([...spec.targetPlugins]);
  }

  meta.lineage = lineage;
  HANDLE_META.set(handle as unknown as AnyPluginHandle, meta);
  SPEC_LINEAGE.set(spec, lineage);
  if (isFn(spec.activate) && !meta.act) meta.act = [spec.activate];
  return finish(handle) as unknown as PluginHandle<
    TKey,
    TOptions,
    TNode,
    TCommands,
    TApi,
    TState
  >;
}

/** Defines a nominal PluginHandle with typed options, commands, API, and state. */
export function definePlugin<
  const TKey extends string,
  TOptions = EmptyRecord,
  TNode extends ElementNode | TextNode = ElementNode | TextNode,
  TCommands extends PluginCommandMap = EmptyRecord,
  TApi extends object = EmptyRecord,
  TState extends object = EmptyRecord,
>(
  spec: PluginSpec<TKey, TOptions, TNode, TCommands, TApi, TState>,
  named?: boolean,
  hooks?: PluginLifecycleHooks | null
): PluginHandle<TKey, TOptions, TNode, TCommands, TApi, TState> {
  return createPluginHandle(
    hooks
      ? (hooks.prepare(
          spec as unknown as Record<string, unknown>
        ) as unknown as typeof spec)
      : spec,
    Symbol(spec.key),
    named,
    {},
    hooks
  );
}

export function attachPluginLifecycleHooks<THandle extends AnyPluginHandle>(
  handle: THandle,
  hooks: PluginLifecycleHooks
): THandle {
  const prevMeta = HANDLE_META.get(handle) ?? {};
  return createPluginHandle(
    handle.spec as any,
    getPluginLineage(handle),
    false,
    { ...prevMeta, parent: prevMeta.parent ?? handle },
    hooks
  ) as unknown as THandle;
}
