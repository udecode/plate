import {
  createPluginUpdateProxy,
  getStateViewPresentation,
  getViewPresentation,
  type InternalCompiledPluginPublicationEntry,
  isRuntimePlugin,
  resolveInstalledPlugin,
  resolvePluginMethod,
  type RuntimePluginReference,
  type SchemaPropertyHandle,
  type Value,
  withTransactionSpecDraftRead,
} from '../../facade';
import {
  type CompiledModelBinding,
  evaluatePluginSchemaDeclaration,
  getAuthoredPluginPropertyHandle,
  getCandidateApplicationElementType,
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getCompiledPlatePluginApi,
  hasCompiledPlateModelCandidate,
  hasCompiledPlatePluginCandidate,
  isResolvingPlatePlugin,
  resolvePluginElementType,
  resolvePluginPropertyKey,
} from '../../internal/plugin/compilePlateModel';
import { getPlateRuntimeOwner } from '../../internal/plugin/plateRuntime';
import {
  getEditorViewStore,
  getPluginStore,
  getViewStore,
  type InternalPluginStore,
} from '../../internal/plugin/pluginStore';
import {
  getPluginSchemaFamily,
  isNominalPluginDescriptor,
  isPluginDescriptorOf,
  isResolvedPluginDescriptor,
} from '../../internal/utils/mergePlugins';
import type { Editor, InternalBaseEditorWithInstalledPlugins } from '../editor';
import type {
  AnyBasePlugin,
  AnyBasePluginContext,
  AnyBasePluginPortal,
  AnyPluginBase,
  BasePluginContext,
} from './BasePlugin';
import { createDefinePluginFormats } from './pluginAuthoringContext';
import type {
  AnyBasePluginDefinition,
  PluginReference,
  PluginSchemaDeclaration,
  PluginStore,
} from './PluginDefinition';
import type { InternalPluginDefinitionOf } from './pluginDefinitionLookup.internal';

const isPluginBaseDescriptor = (value: unknown): value is AnyBasePlugin =>
  isNominalPluginDescriptor(value) && isResolvedPluginDescriptor(value);

const PORTAL_STATE = Symbol('editor.pluginAccessState');
const SHARED_DEFINE_FORMATS =
  createDefinePluginFormats<AnyBasePluginDefinition>();

type PluginAccessCache = {
  authoring: Map<
    AnyBasePlugin | AnyPluginBase | PluginReference | string,
    AnyBasePluginContext
  >;
  portal: Map<
    AnyBasePlugin | AnyPluginBase | PluginReference | string,
    AnyBasePluginPortal
  >;
};

const PLUGIN_ACCESS_CACHE = new WeakMap<object, PluginAccessCache>();
const PUBLISHED_CONSUMER_SCHEMA_CACHE = new WeakMap<
  CompiledModelBinding,
  Readonly<{ key?: string; type?: string }>
>();

type PluginAccessState = {
  api: Record<PropertyKey, unknown> | undefined;
  authoring: boolean;
  authorSchema: Record<PropertyKey, unknown> | undefined;
  consumerSchema: Record<PropertyKey, unknown> | undefined;
  descriptor: AnyBasePlugin | AnyPluginBase | PluginReference | undefined;
  editor: object;
  name: string;
  pendingPropertyHandles: Map<string, SchemaPropertyHandle> | undefined;
  provided: AnyBasePlugin | undefined;
  read: unknown;
  store: PluginStore | undefined;
  unpublishedProperties: Record<PropertyKey, unknown> | undefined;
  update: unknown;
  viewStore: PlateViewStoreFacade | undefined;
  viewStoreOf: ((viewState: object) => PlateViewStoreFacade) | undefined;
};

type PluginAccessReceiver = {
  readonly [PORTAL_STATE]: PluginAccessState;
};

type PlateViewStoreFacade = Readonly<{
  get: (key?: PropertyKey) => unknown;
  set: (value: object) => void;
  subscribe: (
    listener: (state: object, previousState: object) => void
  ) => () => void;
}>;

const createPlateViewStoreFacade = (
  getStore: () => InternalPluginStore
): PlateViewStoreFacade =>
  Object.freeze({
    get: (key?: PropertyKey) => {
      const store = getStore().public;

      return key === undefined ? store.get() : store.get(key);
    },
    set: (value: object) => {
      getStore().public.set(value);
    },
    subscribe: (listener: (state: object, previousState: object) => void) =>
      getStore().public.subscribe(listener),
  });

const createPlatePluginStoreFacade = (state: PluginAccessState): PluginStore =>
  Object.freeze({
    get: (key?: PropertyKey, ...args: unknown[]) => {
      const plugin = resolveAccessPlugin(state);
      const runtime = getPluginStore(state.editor, plugin);

      if (runtime) {
        // oxlint-disable-next-line typescript/unbound-method -- [P0 behavior-boundary] Reflect.apply preserves the erased plugin-store receiver and variadic contract that a direct generic call cannot express.
        return Reflect.apply(runtime.public.get, runtime.public, [
          key,
          ...args,
        ]);
      }

      if (key === undefined) return plugin.initialState;
      const selector = Reflect.get(plugin.selectors, key);

      if (typeof selector === 'function') {
        return Reflect.apply(selector, plugin.selectors, [
          plugin.initialState,
          ...args,
        ]);
      }
      if (Object.hasOwn(plugin.initialState, key)) {
        return Reflect.get(plugin.initialState, key);
      }

      throw new Error(
        `Plate plugin "${plugin.name}" has no state field or selector "${String(key)}".`
      );
    },
    set: (value: unknown) => {
      const plugin = resolveAccessPlugin(state);
      const runtime = getPluginStore(state.editor, plugin);

      if (runtime) {
        // oxlint-disable-next-line typescript/unbound-method -- [P0 behavior-boundary] Reflect.apply preserves the erased plugin-store receiver and runtime value contract that a direct generic call cannot express.
        Reflect.apply(runtime.public.set, runtime.public, [value]);
      }
    },
    subscribe: (listener: (state: object, previousState: object) => void) => {
      const plugin = resolveAccessPlugin(state);
      const runtime = getPluginStore(state.editor, plugin);

      return runtime
        ? Reflect.apply(runtime.public.subscribe, runtime.public, [listener])
        : () => {};
    },
  });

const isAccessDescriptorInstalled = (state: PluginAccessState): boolean => {
  const { descriptor, editor, name } = state;

  if (!descriptor) return true;
  const compiled = getCompiledPlatePlugin(editor, name);

  if (compiled) return isPluginDescriptorOf(descriptor, compiled);

  return (
    resolveInstalledPlugin(
      editor as Parameters<typeof resolveInstalledPlugin>[0],
      descriptor
    ) !== undefined
  );
};

const getAccessCandidate = (
  state: PluginAccessState
): AnyBasePlugin | undefined => {
  const { descriptor, editor, name, provided } = state;

  if (provided && isResolvingPlatePlugin(editor, provided)) return provided;
  if (
    !hasCompiledPlatePluginCandidate(editor) &&
    !hasCompiledPlateModelCandidate(editor)
  ) {
    return undefined;
  }
  const compiled = getCompiledPlatePlugin(editor, name);

  if (compiled && descriptor && isPluginDescriptorOf(descriptor, compiled)) {
    return compiled;
  }

  return undefined;
};

const resolveAccessPlugin = (state: PluginAccessState): AnyBasePlugin => {
  const candidate = getAccessCandidate(state);
  const plugin = candidate ?? getCompiledPlatePlugin(state.editor, state.name);

  if (!plugin) {
    throw new Error(`Plate plugin "${state.name}" is not installed.`);
  }
  if (!candidate && !isAccessDescriptorInstalled(state)) {
    if (
      state.descriptor &&
      getPluginSchemaFamily(state.descriptor) !== getPluginSchemaFamily(plugin)
    ) {
      throw new Error(
        `Plate plugin "${state.name}" resolves to a different descriptor family.`
      );
    }
    throw new Error(
      `Plate plugin "${state.name}" descriptor is not installed on this editor.`
    );
  }

  return plugin;
};

const isAccessInstalled = (state: PluginAccessState): boolean => {
  const candidate = getAccessCandidate(state);
  const plugin = candidate ?? getCompiledPlatePlugin(state.editor, state.name);

  return (
    plugin !== undefined &&
    (candidate !== undefined || isAccessDescriptorInstalled(state))
  );
};

const getPublishedBinding = (
  state: PluginAccessState
): CompiledModelBinding => {
  const plugin = resolveAccessPlugin(state);
  const binding = getCompiledPlateModelBinding(state.editor, plugin);

  if (!binding) {
    throw new Error(
      `Plate plugin "${plugin.name}" schema is not published yet.`
    );
  }

  return binding;
};

const getPendingPropertyHandle = (
  state: PluginAccessState,
  localId: string
): SchemaPropertyHandle => {
  const known = state.pendingPropertyHandles?.get(localId);

  if (known) return known;
  const plugin = resolveAccessPlugin(state);
  const authored = getAuthoredPluginPropertyHandle(
    state.editor as Editor,
    plugin,
    localId
  );

  if (!authored) {
    throw new Error(
      `Plate plugin "${plugin.name}" schema property "${localId}" is not published yet.`
    );
  }
  const current = () =>
    getCompiledPlateModelBinding(state.editor, resolveAccessPlugin(state))
      ?.propertyHandles[localId] ?? authored;
  const pending = Object.freeze(
    Object.defineProperties(
      {},
      {
        id: { enumerable: true, get: () => current().id },
        key: { enumerable: true, get: () => current().key },
        kind: { enumerable: true, value: 'schema-property' },
        placement: { enumerable: true, get: () => current().placement },
      }
    )
  ) as SchemaPropertyHandle;

  state.pendingPropertyHandles ??= new Map();
  state.pendingPropertyHandles.set(localId, pending);

  return pending;
};

const getUnpublishedProperties = (
  state: PluginAccessState
): Record<PropertyKey, unknown> =>
  (state.unpublishedProperties ??= new Proxy(
    Object.create(null) as Record<PropertyKey, unknown>,
    {
      get(_target, localId) {
        if (
          typeof localId !== 'string' ||
          localId === 'constructor' ||
          localId === 'then' ||
          localId === 'toJSON' ||
          localId === '__proto__'
        ) {
          return undefined;
        }

        return getPendingPropertyHandle(state, localId);
      },
    }
  ));

const getAuthorSchema = (
  state: PluginAccessState
): Record<PropertyKey, unknown> =>
  (state.authorSchema ??= new Proxy(
    Object.create(null) as Record<PropertyKey, unknown>,
    {
      get(_target, key) {
        if (key === 'then' || key === 'toJSON' || typeof key === 'symbol') {
          return undefined;
        }
        const plugin = resolveAccessPlugin(state);
        const binding = getCompiledPlateModelBinding(state.editor, plugin);

        if (!binding && key === 'properties') {
          return getUnpublishedProperties(state);
        }
        if (!binding && key === 'type') {
          return (
            getCandidateApplicationElementType(state.editor, plugin) ??
            resolvePluginElementType(state.editor as Editor, plugin)
          );
        }
        if (!binding && key === 'key') {
          return resolvePluginPropertyKey(state.editor as Editor, plugin);
        }

        return Reflect.get(getPublishedBinding(state).schema, key);
      },
      getOwnPropertyDescriptor(_target, key) {
        const innerDescriptor = Object.getOwnPropertyDescriptor(
          getPublishedBinding(state).schema,
          key
        );

        return innerDescriptor
          ? { ...innerDescriptor, configurable: true }
          : undefined;
      },
      has(_target, key) {
        return key in getPublishedBinding(state).schema;
      },
      ownKeys() {
        return Reflect.ownKeys(getPublishedBinding(state).schema);
      },
    }
  ));

const getConsumerSchemaIdentity = (
  state: PluginAccessState,
  identity: 'key' | 'type'
) => {
  const plugin = resolveAccessPlugin(state);
  const binding = getCompiledPlateModelBinding(state.editor, plugin);
  const expectedKind = identity === 'type' ? 'element' : 'mark';

  if (binding) {
    if (binding.kind !== expectedKind) {
      throw new Error(
        `Plate plugin "${plugin.name}" does not own a primary ${expectedKind} schema identity.`
      );
    }

    return identity === 'type' ? binding.elementType : binding.propertyKey;
  }

  const authored = evaluatePluginSchemaDeclaration(
    state.editor as Editor,
    plugin
  );
  const authoredKind = authored
    ? authored.element
      ? 'element'
      : authored.mark
        ? 'mark'
        : 'none'
    : 'none';

  if (authoredKind !== expectedKind) {
    throw new Error(
      `Plate plugin "${plugin.name}" does not own a primary ${expectedKind} schema identity.`
    );
  }

  if (hasCompiledPlatePluginCandidate(state.editor)) {
    if (identity === 'type') {
      return (
        getCandidateApplicationElementType(state.editor, plugin) ??
        authored?.element?.type ??
        plugin.name
      );
    }

    return authored?.mark && 'property' in authored.mark
      ? (authored.mark.key ?? plugin.name)
      : plugin.name;
  }

  return identity === 'type'
    ? getPublishedBinding(state).elementType
    : getPublishedBinding(state).propertyKey;
};

const hasConsumerSchemaIdentity = (
  state: PluginAccessState,
  identity: 'key' | 'type'
): boolean => {
  try {
    getConsumerSchemaIdentity(state, identity);

    return true;
  } catch {
    return false;
  }
};

const createPublishedConsumerSchema = (
  binding: CompiledModelBinding
): Readonly<{ key?: string; type?: string }> => {
  const target = Object.freeze(
    binding.kind === 'element'
      ? { type: binding.elementType ?? undefined }
      : { key: binding.propertyKey ?? undefined }
  );
  const missingKey = binding.kind === 'element' ? 'key' : 'type';
  const missingLabel = binding.kind === 'element' ? 'mark' : 'element';
  const bindingName = binding.name;

  return new Proxy(target, {
    get(t, key, receiver) {
      if (key === missingKey) {
        throw new Error(
          `Plate plugin "${bindingName}" does not own a primary ${missingLabel} schema identity.`
        );
      }

      return Reflect.get(t, key, receiver);
    },
  });
};

const getConsumerSchema = (state: PluginAccessState): unknown => {
  const plugin = resolveAccessPlugin(state);
  const binding = getCompiledPlateModelBinding(state.editor, plugin);

  if (binding && (binding.kind === 'element' || binding.kind === 'mark')) {
    let cached = PUBLISHED_CONSUMER_SCHEMA_CACHE.get(binding);

    if (!cached) {
      cached = createPublishedConsumerSchema(binding);
      PUBLISHED_CONSUMER_SCHEMA_CACHE.set(binding, cached);
    }

    return cached;
  }

  return (state.consumerSchema ??= new Proxy(
    Object.create(null) as Record<PropertyKey, unknown>,
    {
      get(_target, key) {
        if (key === 'then' || key === 'toJSON' || typeof key === 'symbol') {
          return undefined;
        }
        if (key === 'type' || key === 'key') {
          return getConsumerSchemaIdentity(state, key);
        }

        return undefined;
      },
      getOwnPropertyDescriptor(_target, key) {
        if (key !== 'type' && key !== 'key') return undefined;

        return {
          configurable: true,
          enumerable: true,
          value: getConsumerSchemaIdentity(state, key),
          writable: false,
        };
      },
      has(_target, key) {
        if (key !== 'type' && key !== 'key') return false;

        return hasConsumerSchemaIdentity(state, key);
      },
      ownKeys() {
        return (['type', 'key'] as const).filter((id) =>
          hasConsumerSchemaIdentity(state, id)
        );
      },
    }
  ));
};

const createApiFacade = (
  state: PluginAccessState,
  path: readonly PropertyKey[]
): unknown =>
  new Proxy(
    (...args: unknown[]) => {
      const runtimeApi = getRuntimeApi(state);
      let owner: unknown = runtimeApi === state.api ? {} : runtimeApi;
      let value = owner;

      for (const key of path) {
        owner = value;
        value =
          value && (typeof value === 'object' || typeof value === 'function')
            ? (value as Record<PropertyKey, unknown>)[key]
            : undefined;
      }

      if (typeof value !== 'function') {
        throw new TypeError(
          `Plugin API method "${path.map(String).join('.')}" is not callable.`
        );
      }

      return Reflect.apply(value, owner, args);
    },
    {
      get(target, key, receiver) {
        if (key === 'then' || key === 'toJSON' || typeof key === 'symbol') {
          return undefined;
        }
        if (key === 'toString' || key === 'valueOf') {
          return Reflect.get(target, key, receiver);
        }

        return createApiFacade(state, [...path, key]);
      },
    }
  );

const getApiFacade = (state: PluginAccessState) =>
  (state.api ??= new Proxy(
    Object.create(null) as Record<PropertyKey, unknown>,
    {
      get(_target, key) {
        if (key === 'then' || key === 'toJSON' || typeof key === 'symbol') {
          return undefined;
        }

        return createApiFacade(state, [key]);
      },
    }
  ));

const getRuntimeApi = (state: PluginAccessState): unknown => {
  const plugin = resolveAccessPlugin(state);

  if (isResolvingPlatePlugin(state.editor, plugin)) {
    return plugin.api &&
      typeof plugin.api === 'object' &&
      !Array.isArray(plugin.api)
      ? plugin.api
      : getApiFacade(state);
  }
  const editorApi = Reflect.get(state.editor, 'api');
  const liveApi =
    editorApi && typeof editorApi === 'object'
      ? Reflect.get(editorApi, plugin.name)
      : undefined;

  if (liveApi !== undefined) {
    return liveApi;
  }
  if (getCompiledPlatePluginApi(state.editor, plugin) === undefined) {
    return getApiFacade(state);
  }

  return {};
};

const createReadFacade = (
  state: PluginAccessState,
  path: readonly PropertyKey[]
): unknown =>
  new Proxy(
    (...args: unknown[]) =>
      withTransactionSpecDraftRead(state.editor as Editor, () => {
        const editorRead = Reflect.get(state.editor, 'read');

        if (typeof editorRead !== 'function') {
          throw new TypeError('Plate editor read API is not callable.');
        }

        return Reflect.apply(editorRead, state.editor, [
          (editorState: Record<PropertyKey, unknown>) => {
            const { owner, value } = resolvePluginMethod(
              editorState[resolveAccessPlugin(state).name],
              path
            );

            if (typeof value !== 'function') {
              throw new TypeError(
                `Plugin read method "${path.map(String).join('.')}" is not callable.`
              );
            }

            return Reflect.apply(value, owner, args);
          },
        ]);
      }),
    {
      get(target, key) {
        if (key === 'toString' || key === 'valueOf') {
          return Reflect.get(target, key);
        }
        if (key === 'then' || key === 'toJSON' || typeof key === 'symbol') {
          return undefined;
        }

        return createReadFacade(state, [...path, key]);
      },
    }
  );

const getReadFacade = (state: PluginAccessState) =>
  (state.read ??= createReadFacade(state, []));

const getUpdateFacade = (state: PluginAccessState) =>
  (state.update ??= createPluginUpdateProxy({
    editor: state.editor,
    formatLabel: (_owner, path) =>
      `Plugin update command "${path.map(String).join('.')}"`,
    resolveOwner: () => resolveAccessPlugin(state).name,
  }));

const getStoreFacade = (state: PluginAccessState): PluginStore =>
  (state.store ??= createPlatePluginStoreFacade(state));

const getViewStoreFacade = (state: PluginAccessState): PlateViewStoreFacade =>
  (state.viewStore ??= createPlateViewStoreFacade(() =>
    getEditorViewStore(state.editor as Editor, resolveAccessPlugin(state))
  ));

const FORWARDED_PLUGIN_KEYS = [
  'component',
  'conflicts',
  'dataTransferFormats',
  'decorate',
  'dependencies',
  'editOnly',
  'enabled',
  'formats',
  'initialState',
  'inject',
  'inputRules',
  'on',
  'override',
  'priority',
  'render',
  'rules',
  'selectors',
  'shortcuts',
  'slots',
  'targetPlugins',
] as const;

const createSharedPrototypes = () => {
  const sharedBase = Object.create(null) as Record<PropertyKey, unknown>;

  Object.defineProperties(sharedBase, {
    api: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        return getRuntimeApi(this[PORTAL_STATE]);
      },
    },
    installed: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        return isAccessInstalled(this[PORTAL_STATE]);
      },
    },
    name: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        return resolveAccessPlugin(this[PORTAL_STATE]).name;
      },
    },
    read: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        const state = this[PORTAL_STATE];

        resolveAccessPlugin(state);

        return getReadFacade(state);
      },
    },
    store: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        const state = this[PORTAL_STATE];

        resolveAccessPlugin(state);

        return getStoreFacade(state);
      },
    },
    update: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        const state = this[PORTAL_STATE];

        resolveAccessPlugin(state);

        return getUpdateFacade(state);
      },
    },
    viewStore: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        return getViewStoreFacade(this[PORTAL_STATE]);
      },
    },
  });
  Object.freeze(sharedBase);

  const consumerBase = Object.create(sharedBase) as Record<
    PropertyKey,
    unknown
  >;

  for (const key of FORWARDED_PLUGIN_KEYS) {
    Object.defineProperty(consumerBase, key, {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        return Reflect.get(resolveAccessPlugin(this[PORTAL_STATE]), key);
      },
    });
  }

  Object.freeze(consumerBase);

  const consumerWithSchema = Object.create(consumerBase) as Record<
    PropertyKey,
    unknown
  >;

  Object.defineProperty(consumerWithSchema, 'schema', {
    enumerable: true,
    get(this: PluginAccessReceiver) {
      const state = this[PORTAL_STATE];

      resolveAccessPlugin(state);

      return getConsumerSchema(state);
    },
  });
  Object.freeze(consumerWithSchema);

  const authoringBase = Object.create(sharedBase) as Record<
    PropertyKey,
    unknown
  >;

  Object.defineProperties(authoringBase, {
    defineFormats: {
      enumerable: true,
      value: SHARED_DEFINE_FORMATS,
    },
    editor: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        return this[PORTAL_STATE].editor;
      },
    },
    plugin: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        return resolveAccessPlugin(this[PORTAL_STATE]);
      },
    },
    schema: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        const state = this[PORTAL_STATE];

        resolveAccessPlugin(state);

        return getAuthorSchema(state);
      },
    },
    viewStoreOf: {
      enumerable: true,
      get(this: PluginAccessReceiver) {
        const state = this[PORTAL_STATE];

        return (state.viewStoreOf ??= (viewState: object) =>
          createPlateViewStoreFacade(() =>
            getViewStore(
              state.editor,
              resolveAccessPlugin(state),
              getStateViewPresentation(viewState) ??
                getViewPresentation(getPlateRuntimeOwner(state.editor))
            )
          ));
      },
    },
  });
  Object.freeze(authoringBase);

  return { authoringBase, consumerBase, consumerWithSchema };
};

const {
  authoringBase: AUTHORING_CONTEXT_PROTO,
  consumerBase: CONSUMER_PORTAL_PROTO,
  consumerWithSchema: CONSUMER_SCHEMA_PORTAL_PROTO,
} = createSharedPrototypes();

const doesPortalExposeSchema = (
  editor: object,
  input: AnyBasePlugin | AnyPluginBase | PluginReference | string,
  state: PluginAccessState
): boolean => {
  if (typeof input === 'string') return true;
  const { descriptor, name } = state;
  const declaration =
    descriptor && 'schema' in descriptor
      ? (descriptor.schema as PluginSchemaDeclaration | undefined)
      : undefined;
  const compiledPlugin =
    getAccessCandidate(state) ?? getCompiledPlatePlugin(editor, name);
  const compiledSchemaKind = compiledPlugin
    ? getCompiledPlateModelBinding(editor, compiledPlugin)?.kind
    : undefined;
  const evaluatedDeclaration =
    compiledPlugin && compiledSchemaKind === undefined
      ? evaluatePluginSchemaDeclaration(editor as Editor, compiledPlugin)
      : undefined;
  const effectiveDeclaration = evaluatedDeclaration ?? declaration;
  const authoredSchemaKind =
    effectiveDeclaration && typeof effectiveDeclaration === 'object'
      ? effectiveDeclaration.element
        ? 'element'
        : effectiveDeclaration.mark
          ? 'mark'
          : 'none'
      : 'none';

  return (
    compiledSchemaKind === 'element' ||
    compiledSchemaKind === 'mark' ||
    authoredSchemaKind === 'element' ||
    authoredSchemaKind === 'mark'
  );
};

export const withPluginViewStore = <T extends object>(
  context: T,
  editor: Editor,
  plugin: AnyBasePlugin
): T =>
  Object.create(context, {
    viewStore: {
      enumerable: true,
      value: createPlateViewStoreFacade(() =>
        getEditorViewStore(editor, plugin)
      ),
    },
  });

export const extendPluginContext = <
  TBase extends object,
  TExtra extends object,
>(
  base: TBase,
  extra: TExtra
): TBase & TExtra => {
  const child = Object.create(base) as Record<PropertyKey, unknown>;

  for (const key of Reflect.ownKeys(extra)) {
    const desc = Object.getOwnPropertyDescriptor(extra, key);

    if (desc) {
      Object.defineProperty(child, key, desc);
    }
  }

  return child as TBase & TExtra;
};

export function withPluginContext<
  V extends Value,
  E extends AnyBasePluginDefinition,
  P extends (AnyBasePlugin | AnyPluginBase) & PluginReference,
  TExtra extends object,
>(
  editor: InternalBaseEditorWithInstalledPlugins<V, E>,
  plugin: P,
  extra: TExtra
): BasePluginContext<InternalPluginDefinitionOf<P>> & TExtra;
export function withPluginContext<TExtra extends object>(
  editor: object,
  plugin:
    | AnyBasePlugin
    | AnyPluginBase
    | PluginReference
    | Readonly<{ name: string }>
    | string,
  extra: TExtra
): AnyBasePluginContext & TExtra;
export function withPluginContext<TExtra extends object>(
  editor: object,
  plugin:
    | AnyBasePlugin
    | AnyPluginBase
    | PluginReference
    | Readonly<{ name: string }>
    | string,
  extra: TExtra
): AnyBasePluginContext & TExtra {
  return extendPluginContext(
    createPluginAccess(
      editor,
      plugin as AnyBasePlugin | AnyPluginBase | PluginReference | string,
      true
    ) as AnyBasePluginContext,
    extra
  );
}

const isPlatePluginAccess = (value: unknown): value is PluginAccessReceiver =>
  typeof value === 'object' && value !== null && PORTAL_STATE in value;

export const materializePlatePluginContext = <T extends object>(
  context: T
): T => {
  if (!isPlatePluginAccess(context)) return { ...context };

  const state = context[PORTAL_STATE];
  const plugin = resolveAccessPlugin(state);
  const plain: Record<string, unknown> = {
    api: getRuntimeApi(state),
    defineFormats: SHARED_DEFINE_FORMATS,
    editor: state.editor,
    installed: isAccessInstalled(state),
    name: plugin.name,
    plugin,
    read: getReadFacade(state),
    schema: state.authoring ? getAuthorSchema(state) : getConsumerSchema(state),
    store: getStoreFacade(state),
    update: getUpdateFacade(state),
    viewStoreOf: (viewState: object) =>
      createPlateViewStoreFacade(() =>
        getViewStore(
          state.editor,
          resolveAccessPlugin(state),
          getStateViewPresentation(viewState) ??
            getViewPresentation(getPlateRuntimeOwner(state.editor))
        )
      ),
  };

  if (!state.authoring) {
    for (const key of FORWARDED_PLUGIN_KEYS) {
      if (key in plugin) plain[key] = Reflect.get(plugin, key);
    }
  }
  Object.assign(plain, context);

  return plain as T;
};

export const createPlatePluginPortal = (
  editor: Parameters<
    NonNullable<InternalCompiledPluginPublicationEntry['createPortal']>
  >[0],
  descriptor: RuntimePluginReference
) =>
  createPluginAccess(
    editor,
    descriptor as AnyBasePlugin | PluginReference,
    false
  ) as AnyBasePluginPortal;

export function createPluginContext<
  V extends Value,
  E extends AnyBasePluginDefinition,
  P extends (AnyBasePlugin | AnyPluginBase) & PluginReference,
>(
  editor: InternalBaseEditorWithInstalledPlugins<V, E>,
  p: P
): BasePluginContext<InternalPluginDefinitionOf<P>>;
export function createPluginContext(
  editor: Editor,
  plugin: AnyBasePlugin | AnyPluginBase | PluginReference | string
): AnyBasePluginContext;
export function createPluginContext(
  editor: object,
  plugin: AnyBasePlugin | AnyPluginBase | PluginReference | string
): unknown {
  return createPluginAccess(editor, plugin, true);
}

const createPluginAccess = (
  editor: object,
  input: AnyBasePlugin | AnyPluginBase | PluginReference | string,
  authoring: boolean
): AnyBasePluginContext | AnyBasePluginPortal => {
  if (
    typeof input !== 'string' &&
    !isNominalPluginDescriptor(input) &&
    !isRuntimePlugin(input)
  ) {
    throw new TypeError(
      'Plate plugin lookup requires a plugin descriptor or plugin name string.'
    );
  }

  let cache = PLUGIN_ACCESS_CACHE.get(editor);

  if (!cache) {
    cache = { authoring: new Map(), portal: new Map() };
    PLUGIN_ACCESS_CACHE.set(editor, cache);
  }
  const accessCache = authoring ? cache.authoring : cache.portal;
  const cached = accessCache.get(input);

  if (cached) return cached;

  const descriptor = typeof input === 'string' ? undefined : input;
  const name = typeof input === 'string' ? input : input.name;
  const provided =
    descriptor && isPluginBaseDescriptor(descriptor) ? descriptor : undefined;
  const state: PluginAccessState = {
    api: undefined,
    authoring,
    authorSchema: undefined,
    consumerSchema: undefined,
    descriptor,
    editor,
    name,
    pendingPropertyHandles: undefined,
    provided,
    read: undefined,
    store: undefined,
    unpublishedProperties: undefined,
    update: undefined,
    viewStore: undefined,
    viewStoreOf: undefined,
  };

  const proto = authoring
    ? AUTHORING_CONTEXT_PROTO
    : doesPortalExposeSchema(editor, input, state)
      ? CONSUMER_SCHEMA_PORTAL_PROTO
      : CONSUMER_PORTAL_PROTO;
  const access = Object.create(proto) as Record<PropertyKey, unknown>;

  Object.defineProperty(access, PORTAL_STATE, {
    configurable: false,
    enumerable: false,
    value: state,
    writable: false,
  });
  if (!authoring) {
    Object.freeze(access);
  }

  accessCache.set(input, access as never);

  return access as AnyBasePluginContext | AnyBasePluginPortal;
};
