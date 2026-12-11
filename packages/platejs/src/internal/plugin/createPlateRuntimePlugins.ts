import type {
  EditorReadMethodTree,
  EditorToggleBlockOptions,
  Element,
  InternalCompiledPluginPublicationEntry,
  NodeInsertNodesOptions,
  NodeRemoveNodesOptions,
  NodeSetNodesOptions,
  RuntimePluginDefinitionInput,
  RuntimePluginReference,
} from '../../facade';
import {
  compilePluginInput,
  defineRuntimePlugin,
  locateAt,
  schema as schemaDefinition,
  txLocate,
} from '../../facade';
import type { AnyBasePlugin, Editor } from '../../lib';
import type {
  BlockInsertOptions,
  BlockUpsertOptions,
} from '../../lib/editor/pluginRuntimeTypes';
import {
  createPlatePluginPortal,
  createPluginContext,
  extendPluginContext,
  materializePlatePluginContext,
  withPluginViewStore,
} from '../../lib/plugin/createPluginContext.internal';
import { failInvariant } from '../failInvariant';
import {
  getPluginSourceReferences,
  isLazyApiSafePlugin,
  isNominalPluginDescriptor,
} from '../utils/mergePlugins';
import { snapshotApiValue } from '../utils/snapshotApiValue';
import {
  applyBlockInsertion,
  hasInsertionTarget,
  matchesGeneratedBlockInsertion,
} from './blockInsertion';
import {
  type CompiledPlateModel,
  getCompiledPlatePlugin,
  getPlateModelPublication,
} from './compilePlateModel';
import { getCaretInline, selectAfterInline } from './inlineInsertion';
import { inspectPluginUpdateMethods } from './inspectPluginUpdateMethods.internal';
import { mergePluginCapabilities } from './mergePluginCapabilities';
import {
  FOLDED_KERNEL_MEMBERS,
  MULTI_GROUP_API,
  getPluginHookUsage,
  isPluginKernelFoldable,
} from './pluginHookUsage';
import {
  getRenderOnlyBasePlugin,
  isStaticResolvedPlugin,
  getResolvedPluginCapabilities,
  type ResolvedPluginCapabilityContribution,
} from './resolvePlugin';

export type ShortcutApiOwner = Readonly<{
  api: Readonly<Record<string, unknown>>;
}>;

export type PlateRuntimePluginsResult = Readonly<{
  descriptorAliases?: ReadonlyMap<
    RuntimePluginReference,
    RuntimePluginReference
  >;
  entries: readonly InternalCompiledPluginPublicationEntry[];
  fallbackApiByPlugin: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  hasPerEditorEntries: boolean;
  resolveApiPublication: () => Readonly<{
    apiByPlugin: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    shortcutApiByPlugin: Readonly<Record<string, ShortcutApiOwner>>;
  }>;
  updateMethods: Readonly<Record<string, readonly string[]>>;
}>;

export const resolvePlateApiPublication = (
  editor: Editor,
  pluginList: readonly AnyBasePlugin[],
  fallbackApiByPlugin: ReadonlyMap<string, Readonly<Record<string, unknown>>>
) => {
  const apiByPlugin: Record<
    string,
    Readonly<Record<string, unknown>>
  > = Object.create(null);
  const shortcutApiByPlugin: Record<string, ShortcutApiOwner> =
    Object.create(null);
  const resolvedCache = new Map<string, Readonly<Record<string, unknown>>>();

  const resolveFor = (name: string): Readonly<Record<string, unknown>> => {
    const cached = resolvedCache.get(name);

    if (cached) return cached;
    const candidate = Reflect.get(editor.api, name);
    const api = isApiRecord(candidate)
      ? candidate
      : (fallbackApiByPlugin.get(name) ??
        failInvariant('Expected value to be defined'));

    resolvedCache.set(name, api);

    return api;
  };

  for (const plugin of pluginList) {
    const { name } = plugin;

    Object.defineProperty(apiByPlugin, name, {
      configurable: false,
      enumerable: true,
      get: () => resolveFor(name),
    });
    shortcutApiByPlugin[name] = Object.freeze({
      get api() {
        return resolveFor(name);
      },
    });
  }

  return Object.freeze({
    apiByPlugin: Object.freeze(apiByPlugin),
    shortcutApiByPlugin: Object.freeze(shortcutApiByPlugin),
  });
};

const lifecycleKeys = ['commit', 'transactionChange'] as const;
const flatChangeLifecycleKeys = ['nodeChange', 'textChange'] as const;

export const isApiRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  typeof (value as { then?: unknown }).then !== 'function' &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

const NO_BINDING_KEY = Object.freeze({});

const LAZY_PLUGIN_API = Symbol.for('editor.plugin.lazyApi');
const LAZY_PLUGIN_READ = Symbol.for('editor.plugin.lazyRead');

const assertSyncPluginApiObject = (
  value: unknown,
  pluginName: string
): Record<PropertyKey, unknown> => {
  if (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  ) {
    throw new Error(
      `Plate plugin "${pluginName}" API factories must be synchronous.`
    );
  }
  if (!isApiRecord(value)) {
    throw new Error(
      `Plate plugin "${pluginName}" API factories must return an object.`
    );
  }

  return value;
};

const createLazyPluginApi = (
  pluginName: string,
  materialize: () => Record<PropertyKey, unknown>
): Record<PropertyKey, unknown> => {
  let resolved: Readonly<Record<PropertyKey, unknown>> | undefined;

  return Object.freeze({
    [LAZY_PLUGIN_API]: () => {
      if (resolved) return resolved;
      const value = assertSyncPluginApiObject(materialize(), pluginName);

      resolved = Object.freeze({ ...value });

      return resolved;
    },
  });
};

const resolvePluginCapability = (
  owner: string,
  kind: 'read' | 'update',
  pluginContext: object,
  contributions: readonly ResolvedPluginCapabilityContribution[],
  context: object
) => {
  const values = contributions.map(({ factory, kind: innerKind }) =>
    Reflect.apply(factory, undefined, [
      innerKind === 'native'
        ? context
        : extendPluginContext(pluginContext, context),
    ])
  );

  return mergePluginCapabilities({ kind, owner }, ...values);
};

const createPluginLifecycleHandlers = (plugin: AnyBasePlugin) => {
  const handlers: Record<string, (context: object) => unknown> =
    Object.create(null);

  lifecycleKeys.forEach((name) => {
    const handler = plugin.on?.[name];

    if (typeof handler !== 'function') return;

    handlers[name] = (context) => {
      const activeEditor = Reflect.get(context, 'editor') as Editor;
      const activePlugin =
        getCompiledPlatePlugin(activeEditor, plugin.name) ?? plugin;

      return Reflect.apply(handler, undefined, [
        extendPluginContext(
          createPluginContext(activeEditor, activePlugin),
          context
        ),
      ]);
    };
  });

  flatChangeLifecycleKeys.forEach((name) => {
    const handler = plugin.on?.[name];

    if (typeof handler !== 'function') return;

    handlers[name] = (context) => {
      const activeEditor = Reflect.get(context, 'editor') as Editor;
      const activePlugin =
        getCompiledPlatePlugin(activeEditor, plugin.name) ?? plugin;

      return Reflect.apply(handler, undefined, [
        {
          ...materializePlatePluginContext(
            createPluginContext(
              activeEditor,
              activePlugin
            ) as unknown as Record<string, unknown>
          ),
          ...context,
          editor: activeEditor,
          plugin: activePlugin,
        },
      ]);
    };
  });

  return handlers;
};

type CompiledPluginApiSpec = Readonly<{
  canLazyBuildApi: boolean;
  compute: (context: { editor: Editor }) => Record<PropertyKey, unknown>;
  hasContributions: boolean;
}>;

type CachedCompiledRuntimeEntry = Readonly<{
  apiSpec?: CompiledPluginApiSpec;
  definition: RuntimePluginDefinitionInput<Editor>;
  entry: InternalCompiledPluginPublicationEntry;
  frozenPluginApi: Readonly<Record<string, unknown>>;
}>;

const COMPILED_RUNTIME_ENTRY_CACHE_WITH_SCHEMA = new WeakMap<
  AnyBasePlugin,
  WeakMap<object, CachedCompiledRuntimeEntry>
>();
const COMPILED_RUNTIME_ENTRY_CACHE_NO_SCHEMA = new WeakMap<
  AnyBasePlugin,
  WeakMap<object, CachedCompiledRuntimeEntry>
>();

const buildSharedSourceReferences = (
  plugin: AnyBasePlugin,
  runtimeOwner: AnyBasePlugin,
  nativeSources: readonly RuntimePluginReference[]
): readonly RuntimePluginReference[] => {
  const ownerSources =
    runtimeOwner === plugin
      ? getPluginSourceReferences(plugin)
      : getPluginSourceReferences(runtimeOwner);

  return [...new Set([...ownerSources, ...nativeSources])];
};

const buildPlateRuntimePluginRecord = (
  compilationSource: AnyBasePlugin,
  capabilities: ReturnType<typeof getResolvedPluginCapabilities>,
  binding: CompiledPlateModel['byName'][string] | undefined,
  schemaContribution: CompiledPlateModel['contributions'][string] | undefined,
  canCacheEntry: boolean,
  hasEagerDefinitionApi: boolean,
  sharedSources: readonly RuntimePluginReference[],
  boundEditor?: Editor,
  lowerNodeType?: (type: unknown) => unknown,
  apiSnapshots?: WeakMap<object, unknown>
): CachedCompiledRuntimeEntry => {
  const apiContributions = capabilities.api;
  const authoredApi = (compilationSource.api ?? {}) as Record<string, unknown>;
  const frozenPluginApi = snapshotApiValue(
    authoredApi,
    canCacheEntry ? new WeakMap<object, unknown>() : apiSnapshots
  );
  const exposesApi =
    apiContributions.length > 0 || Reflect.ownKeys(frozenPluginApi).length > 0;
  const { conflicts, dependencies } = compilationSource;
  // Public plugin types expose dependency metadata, while runtime values keep
  // the original branded references required by Plite's identity graph.
  const runtimeConflicts = conflicts as NonNullable<
    RuntimePluginDefinitionInput<Editor>['conflicts']
  >;
  const runtimeDependencies = dependencies as NonNullable<
    RuntimePluginDefinitionInput<Editor>['dependencies']
  >;
  const on = createPluginLifecycleHandlers(compilationSource);
  const getRuntimePluginContext = (targetEditor: Editor) => {
    const activePlugin =
      getCompiledPlatePlugin(targetEditor, compilationSource.name) ??
      compilationSource;

    return hasEagerDefinitionApi && boundEditor && targetEditor === boundEditor
      ? createPluginContext(boundEditor, activePlugin)
      : withPluginViewStore(
          createPluginContext(targetEditor, activePlugin),
          targetEditor,
          activePlugin
        );
  };
  const stateFields = compilationSource.stateFields ?? [];
  const effectTypes = compilationSource.effectTypes ?? [];
  const elementType = binding?.elementType;
  const markKey = binding?.kind === 'mark' ? binding.propertyKey : null;
  const markIsBoolean =
    markKey !== null &&
    binding?.properties.some(
      (property) =>
        property.placement === 'text' &&
        schemaDefinition.handle.property(property).id ===
          binding.textPropertyId &&
        property.value.kind === 'boolean'
    );
  const isLazySafe = isLazyApiSafePlugin(compilationSource);
  const canLazyBuildApi =
    canCacheEntry && isLazySafe && apiContributions.length > 0;
  const computePluginApi = (context: { editor: Editor }) => {
    const callSnapshots = canCacheEntry
      ? new WeakMap<object, unknown>()
      : apiSnapshots;
    let resolvedApi: Record<PropertyKey, unknown> = {};

    if (apiContributions.length === 0) {
      return frozenPluginApi;
    }
    for (let i = 0; i < apiContributions.length; i += 1) {
      const contribution = apiContributions[i];
      const value =
        contribution.kind === 'definition'
          ? boundEditor &&
            context.editor === boundEditor &&
            contribution.value !== undefined
            ? contribution.value
            : Reflect.apply(contribution.factory, undefined, [
                Object.create(getRuntimePluginContext(context.editor), {
                  api: {
                    value:
                      i === 0
                        ? Object.freeze({})
                        : snapshotApiValue(resolvedApi),
                  },
                }),
              ])
          : Reflect.apply(contribution.factory, undefined, [context]);

      assertSyncPluginApiObject(value, compilationSource.name);
      if (apiContributions.length === 1) {
        return snapshotApiValue(value, callSnapshots);
      }
      resolvedApi = mergePluginCapabilities(
        { kind: 'api', owner: compilationSource.name },
        resolvedApi,
        value
      ) as Record<PropertyKey, unknown>;
    }

    return snapshotApiValue(resolvedApi, callSnapshots);
  };
  const readHandler: RuntimePluginDefinitionInput<Editor>['read'] =
    markKey ||
    capabilities.read.length > 0 ||
    typeof compilationSource.read === 'function'
      ? (context) => {
          const activePluginContext = getRuntimePluginContext(context.editor);
          const authoredRead =
            capabilities.read.length > 0
              ? resolvePluginCapability(
                  compilationSource.name,
                  'read',
                  activePluginContext,
                  capabilities.read,
                  context
                )
              : typeof compilationSource.read === 'function'
                ? Reflect.apply(compilationSource.read, undefined, [
                    extendPluginContext(activePluginContext, context),
                  ])
                : {};

          if (!markKey) {
            return mergePluginCapabilities(
              { kind: 'read', owner: compilationSource.name },
              authoredRead
            ) as EditorReadMethodTree;
          }

          if (!isApiRecord(authoredRead)) {
            throw new Error(
              `Plate mark plugin "${compilationSource.name}" read factories must return an object.`
            );
          }

          const defaultRead = {
            isActive: (expected?: unknown) => {
              const current = context.state.marks()?.[markKey];

              if (expected !== undefined) return current === expected;

              return markIsBoolean ? current === true : current !== undefined;
            },
            value: () => context.state.marks()?.[markKey],
          };

          return mergePluginCapabilities(
            { kind: 'read', owner: compilationSource.name },
            defaultRead,
            authoredRead
          ) as EditorReadMethodTree;
        }
      : undefined;

  if (readHandler && canCacheEntry && isLazySafe) {
    Object.defineProperty(readHandler, LAZY_PLUGIN_READ, { value: true });
  }

  const definition: RuntimePluginDefinitionInput<Editor> = {
    ...(compilationSource.enabled === false ? { enabled: false } : {}),
    ...(dependencies.length > 0 ? { dependencies: runtimeDependencies } : {}),
    ...(conflicts.length > 0 ? { conflicts: runtimeConflicts } : {}),
    ...(exposesApi
      ? {
          api: canLazyBuildApi
            ? (context) =>
                createLazyPluginApi(compilationSource.name, () =>
                  computePluginApi(context)
                )
            : (context) => computePluginApi(context),
        }
      : {}),
    ...(readHandler ? { read: readHandler } : {}),
    ...(elementType ||
    markKey ||
    capabilities.update.length > 0 ||
    typeof compilationSource.update === 'function'
      ? {
          update: (context) => {
            const activePluginContext = getRuntimePluginContext(context.editor);
            const authoredSource =
              capabilities.update.length > 0
                ? resolvePluginCapability(
                    compilationSource.name,
                    'update',
                    activePluginContext,
                    capabilities.update,
                    context
                  )
                : typeof compilationSource.update === 'function'
                  ? Reflect.apply(compilationSource.update, undefined, [
                      extendPluginContext(activePluginContext, context),
                    ])
                  : {};

            if (!isApiRecord(authoredSource)) {
              throw new Error(
                `Plate plugin "${compilationSource.name}" update factories must return an object.`
              );
            }
            const authoredUpdate =
              capabilities.update.length > 0
                ? authoredSource
                : (mergePluginCapabilities(
                    { kind: 'update', owner: compilationSource.name },
                    authoredSource
                  ) as Record<string, unknown>);
            const hasAuthoredToggle =
              typeof authoredUpdate.toggle === 'function';
            const hasAuthoredInsert =
              typeof authoredUpdate.insert === 'function';
            const hasGenericToggle =
              getPlateModelPublication(
                context.editor
              )?.genericElementToggles.includes(compilationSource.name) ===
              true;

            const applyGeneratedInsert = (
              mode: 'insert' | 'upsert',
              properties: Readonly<Record<string, unknown>> = {},
              insertOptions: BlockInsertOptions | BlockUpsertOptions = {}
            ) => {
              if (!hasInsertionTarget(context.tx, insertOptions)) {
                return isBlockElement ? false : undefined;
              }

              const element = context.tx.schema.create(
                elementType ?? failInvariant('Expected value to be defined'),
                properties
              );

              if (!context.tx.schema.isBlock(element)) {
                context.tx.nodes.insert(
                  element,
                  insertOptions as NodeInsertNodesOptions
                );

                const inline =
                  context.tx.schema.element(element.type)?.behavior.void &&
                  !('at' in insertOptions && insertOptions.at !== undefined) &&
                  !(
                    'select' in insertOptions &&
                    insertOptions.select !== undefined
                  )
                    ? getCaretInline(context.tx, element.type)
                    : null;

                if (inline) selectAfterInline(context.tx, inline);

                return undefined;
              }

              return applyBlockInsertion({
                editor: context.editor,
                insert: (blockOptions) =>
                  context.tx.blocks.insert(element, blockOptions) !== undefined,
                matches: (source) =>
                  matchesGeneratedBlockInsertion({
                    editor: context.editor,
                    pluginName: compilationSource.name,
                    properties,
                    source,
                    target: element,
                    tx: context.tx,
                  }),
                mode,
                options: insertOptions,
                tx: context.tx,
              });
            };

            const isBlockElement =
              typeof elementType === 'string' &&
              context.tx.schema.element(elementType)?.behavior.inline === false;

            const defaultUpdate = {
              ...(elementType
                ? {
                    insert: txLocate(
                      locateAt(1, 'at', 'after', 'before'),
                      (
                        properties: Readonly<Record<string, unknown>> = {},
                        insertOptions?: BlockInsertOptions
                      ) =>
                        applyGeneratedInsert(
                          'insert',
                          properties,
                          insertOptions
                        )
                    ),
                    ...(!hasAuthoredInsert && isBlockElement
                      ? {
                          upsert: txLocate(
                            locateAt(1, 'after', 'before'),
                            (
                              properties: Readonly<
                                Record<string, unknown>
                              > = {},
                              insertOptions?: BlockUpsertOptions
                            ) =>
                              applyGeneratedInsert(
                                'upsert',
                                properties,
                                insertOptions
                              )
                          ),
                        }
                      : {}),
                    remove: txLocate(
                      locateAt(0),
                      (
                        removeOptions?: Omit<
                          NodeRemoveNodesOptions<Element>,
                          'match' | 'type'
                        >
                      ) => {
                        context.tx.nodes.remove({
                          ...removeOptions,
                          type: elementType,
                        });
                      }
                    ),
                    set: txLocate(
                      locateAt(1),
                      (
                        properties: Readonly<Record<string, unknown>>,
                        setOptions?: Omit<
                          NodeSetNodesOptions<Element>,
                          'match' | 'type'
                        >
                      ) => {
                        context.tx.nodes.set(properties, {
                          ...setOptions,
                          type: elementType,
                        });
                      }
                    ),
                    ...(hasGenericToggle && !hasAuthoredToggle
                      ? {
                          toggle: txLocate(
                            locateAt(0),
                            (
                              toggleOptions: Omit<
                                EditorToggleBlockOptions,
                                'wrap'
                              > = {}
                            ) => {
                              const { collapse, ...blockOptions } =
                                toggleOptions;

                              const toggled = context.tx.blocks.toggle(
                                { type: elementType },
                                blockOptions
                              );

                              if (toggled && collapse) {
                                context.tx.selection.collapse(
                                  collapse === true ? undefined : collapse
                                );
                              }

                              return toggled;
                            }
                          ),
                        }
                      : {}),
                  }
                : {}),
              ...(markKey
                ? {
                    clear: () => {
                      context.tx.marks.remove(markKey);
                    },
                    set: txLocate(false, (value: unknown) => {
                      context.tx.marks.add(markKey, value);
                    }),
                    toggle: txLocate(false, (value?: unknown) => {
                      if (!markIsBoolean && value === undefined) {
                        throw new TypeError(
                          `Plate mark plugin "${compilationSource.name}" requires a value to toggle.`
                        );
                      }

                      context.tx.marks.toggle(
                        markKey,
                        markIsBoolean ? true : value
                      );
                    }),
                  }
                : {}),
            };

            for (const method of Object.values(defaultUpdate)) {
              Object.freeze(method);
            }

            return Object.freeze({ ...defaultUpdate, ...authoredUpdate });
          },
        }
      : {}),
    ...(compilationSource.readMiddleware
      ? {
          readMiddleware:
            compilationSource.readMiddleware as RuntimePluginDefinitionInput<Editor>['readMiddleware'],
        }
      : {}),
    ...(compilationSource.commands
      ? {
          commands:
            compilationSource.commands as RuntimePluginDefinitionInput<Editor>['commands'],
        }
      : {}),
    ...(compilationSource.corrections
      ? {
          corrections: (
            compilationSource.corrections as NonNullable<
              RuntimePluginDefinitionInput<Editor>['corrections']
            >
          ).map((correction) => {
            const { query } = correction;

            if (
              !lowerNodeType ||
              !query ||
              query === 'root' ||
              typeof query !== 'object' ||
              !('type' in query)
            ) {
              return correction;
            }

            return {
              ...correction,
              query: { ...query, type: lowerNodeType(query.type) },
            };
          }) as RuntimePluginDefinitionInput<Editor>['corrections'],
        }
      : {}),
    ...(stateFields.length > 0
      ? {
          stateFields:
            stateFields as RuntimePluginDefinitionInput<Editor>['stateFields'],
        }
      : {}),
    ...(effectTypes.length > 0
      ? {
          effectTypes:
            effectTypes as RuntimePluginDefinitionInput<Editor>['effectTypes'],
        }
      : {}),
    ...(compilationSource.contributions
      ? {
          contributions:
            compilationSource.contributions as RuntimePluginDefinitionInput<Editor>['contributions'],
        }
      : {}),
    ...(Reflect.ownKeys(on).length > 0 ? { on } : {}),
    ...(compilationSource.activate
      ? {
          activate:
            compilationSource.activate as RuntimePluginDefinitionInput<Editor>['activate'],
        }
      : {}),
    ...(compilationSource.validate
      ? {
          validate: compilationSource.validate,
        }
      : {}),
    ...(schemaContribution ? { schema: schemaContribution } : {}),
  };
  const sharedEntry = compilePluginInput(compilationSource, definition, {
    createPortal: createPlatePluginPortal,
    ...(boundEditor ? { editor: boundEditor } : {}),
    sources: sharedSources,
  });

  const apiSpec: CompiledPluginApiSpec | undefined = exposesApi
    ? Object.freeze({
        canLazyBuildApi,
        compute: computePluginApi,
        hasContributions: apiContributions.length > 0,
      })
    : undefined;

  return Object.freeze({
    ...(apiSpec ? { apiSpec } : {}),
    definition,
    entry: sharedEntry,
    frozenPluginApi,
  });
};

type CompiledRuntimePluginSpec = Readonly<{
  apiSpec?: CompiledPluginApiSpec;
  boundEditor?: Editor;
  canCacheEntry: boolean;
  compilationSource: AnyBasePlugin;
  entry: InternalCompiledPluginPublicationEntry;
  frozenPluginApi: Readonly<Record<string, unknown>>;
  plugin: AnyBasePlugin;
  usage: number;
}>;

const compilePlateRuntimePluginSpec = (
  editor: Editor,
  plugin: AnyBasePlugin,
  model: CompiledPlateModel,
  lowerNodeType: (type: unknown) => unknown,
  includeSchema: boolean,
  apiSnapshots = new WeakMap<object, unknown>()
): CompiledRuntimePluginSpec => {
  if (plugin.api !== undefined && !isApiRecord(plugin.api)) {
    throw new Error(
      `Plate plugin "${plugin.name}" API must resolve to an object before lowering.`
    );
  }
  const entryCacheRoot = includeSchema
    ? COMPILED_RUNTIME_ENTRY_CACHE_WITH_SCHEMA
    : COMPILED_RUNTIME_ENTRY_CACHE_NO_SCHEMA;
  const capabilities = getResolvedPluginCapabilities(plugin);
  const apiContributions = capabilities.api;
  const hasEagerDefinitionApi = apiContributions.some(
    (c) => c.kind === 'definition' && c.value !== undefined
  );
  const binding = model.byName[plugin.name];
  const usage = getPluginHookUsage(plugin, binding);
  const cacheSchemaKey = includeSchema
    ? (model.contributions[plugin.name] ?? binding ?? NO_BINDING_KEY)
    : (binding ?? NO_BINDING_KEY);
  const hasDynamicCorrectionTypes = Boolean(
    plugin.corrections &&
    (plugin.corrections as ReadonlyArray<Readonly<{ query?: unknown }>>).some(
      (correction) => {
        const { query } = correction;

        return (
          query !== null &&
          typeof query === 'object' &&
          'type' in query &&
          typeof (query as { type?: unknown }).type !== 'string'
        );
      }
    )
  );
  const canCacheEntry =
    isStaticResolvedPlugin(plugin) &&
    !hasEagerDefinitionApi &&
    !hasDynamicCorrectionTypes;
  const renderBase = getRenderOnlyBasePlugin(plugin);
  const runtimeOwner =
    canCacheEntry && renderBase && plugin.on === renderBase.on
      ? renderBase
      : plugin;
  const compilationSource = canCacheEntry ? runtimeOwner : plugin;

  if (canCacheEntry) {
    const cached = entryCacheRoot.get(runtimeOwner)?.get(cacheSchemaKey);

    if (cached) {
      return {
        apiSpec: cached.apiSpec,
        canCacheEntry: true,
        compilationSource,
        entry: cached.entry,
        frozenPluginApi: cached.frozenPluginApi,
        plugin,
        usage,
      };
    }
  }

  const sharedSources = buildSharedSourceReferences(
    plugin,
    runtimeOwner,
    capabilities.nativeSources
  );
  const boundEditor = canCacheEntry ? undefined : editor;
  const cachedRecord = buildPlateRuntimePluginRecord(
    compilationSource,
    capabilities,
    binding,
    includeSchema ? model.contributions[plugin.name] : undefined,
    canCacheEntry,
    hasEagerDefinitionApi,
    sharedSources,
    boundEditor,
    canCacheEntry ? undefined : lowerNodeType,
    canCacheEntry ? undefined : apiSnapshots
  );

  if (canCacheEntry) {
    let bySchema = entryCacheRoot.get(runtimeOwner);

    if (!bySchema) {
      bySchema = new WeakMap();
      entryCacheRoot.set(runtimeOwner, bySchema);
    }
    bySchema.set(cacheSchemaKey, cachedRecord);
  }

  return {
    apiSpec: cachedRecord.apiSpec,
    boundEditor,
    canCacheEntry,
    compilationSource,
    entry: cachedRecord.entry,
    frozenPluginApi: cachedRecord.frozenPluginApi,
    plugin,
    usage,
  };
};

type FoldedKernelWaveTrieNode = {
  byIndex?: Map<number, FoldedKernelWaveTrieNode>;
  children?: WeakMap<object, FoldedKernelWaveTrieNode>;
  value?: Readonly<{
    descriptor: RuntimePluginReference;
    entry: InternalCompiledPluginPublicationEntry;
  }>;
};

const FOLDED_KERNEL_WAVE_TRIE_ROOT: FoldedKernelWaveTrieNode = {};
const WAVE_DEPS_SEPARATOR = Object.freeze({});

const buildFoldedKernelWaveEntry = (
  waveIndex: number,
  run: readonly CompiledRuntimePluginSpec[],
  ownerDescriptorByRef: ReadonlyMap<unknown, RuntimePluginReference>
): Readonly<{
  descriptor: RuntimePluginReference;
  entry: InternalCompiledPluginPublicationEntry;
}> => {
  const runMemberRefs = new Set<unknown>();

  for (const spec of run) {
    runMemberRefs.add(spec.plugin);
    runMemberRefs.add(spec.entry.descriptor);
    for (const source of spec.entry.sources) runMemberRefs.add(source);
  }

  const waveDepsSet = new Set<RuntimePluginReference>();

  for (const spec of run) {
    for (const dep of spec.entry.definition.dependencies ?? []) {
      if (runMemberRefs.has(dep)) continue;
      const owner = ownerDescriptorByRef.get(dep);

      if (owner) {
        waveDepsSet.add(owner);
      }
    }
  }

  const waveDeps = [...waveDepsSet];
  let trieNode = FOLDED_KERNEL_WAVE_TRIE_ROOT;
  const stepWeak = (key: object) => {
    let { children } = trieNode;

    if (!children) {
      children = new WeakMap();
      trieNode.children = children;
    }
    let next = children.get(key);

    if (!next) {
      next = {};
      children.set(key, next);
    }
    trieNode = next;
  };
  let { byIndex } = trieNode;

  if (!byIndex) {
    byIndex = new Map();
    trieNode.byIndex = byIndex;
  }
  let indexNode = byIndex.get(waveIndex);

  if (!indexNode) {
    indexNode = {};
    byIndex.set(waveIndex, indexNode);
  }
  trieNode = indexNode;

  for (const spec of run) stepWeak(spec.entry);
  stepWeak(WAVE_DEPS_SEPARATOR);
  for (const dep of waveDeps) stepWeak(dep);

  if (trieNode.value) return trieNode.value;

  const waveName = waveIndex === 0 ? 'core:kernel' : `core:kernel:${waveIndex}`;
  const waveDescriptor = defineRuntimePlugin(waveName, {});

  const foldedMembers = Object.freeze(
    run.map((spec) =>
      Object.freeze({
        createPortal: spec.entry.createPortal,
        definition: spec.entry.definition,
        descriptor: spec.entry.descriptor,
        sources: spec.entry.sources,
      })
    )
  );

  const apiMembers: Array<
    CompiledRuntimePluginSpec & {
      apiSpec: NonNullable<CompiledRuntimePluginSpec['apiSpec']>;
    }
  > = [];
  let hasDynamicApiMembers = false;

  for (const spec of run) {
    if (!spec.apiSpec) continue;
    apiMembers.push(
      spec as CompiledRuntimePluginSpec & {
        apiSpec: NonNullable<CompiledRuntimePluginSpec['apiSpec']>;
      }
    );
    if (spec.apiSpec.hasContributions) {
      hasDynamicApiMembers = true;
    }
  }

  let kernelApi:
    | ((context: { editor: Editor }) => Record<PropertyKey, unknown>)
    | undefined;

  if (apiMembers.length > 0) {
    if (!hasDynamicApiMembers) {
      const staticGroup: Record<PropertyKey, unknown> = {
        [MULTI_GROUP_API]: true,
      };

      for (const spec of apiMembers) {
        staticGroup[spec.compilationSource.name] = spec.frozenPluginApi;
      }
      const frozenGroup = Object.freeze(staticGroup);

      kernelApi = () => frozenGroup;
    } else {
      const frozenApiMembers = Object.freeze(
        apiMembers.map((spec) =>
          Object.freeze({
            apiSpec: spec.apiSpec,
            frozenPluginApi: spec.frozenPluginApi,
            name: spec.compilationSource.name,
          })
        )
      );

      kernelApi = (context) => {
        const group: Record<PropertyKey, unknown> = {
          [MULTI_GROUP_API]: true,
        };

        for (const member of frozenApiMembers) {
          const { apiSpec, name } = member;

          group[name] = !apiSpec.hasContributions
            ? member.frozenPluginApi
            : apiSpec.canLazyBuildApi
              ? createLazyPluginApi(name, () => apiSpec.compute(context))
              : apiSpec.compute(context);
        }

        return Object.freeze(group);
      };
    }
  }

  const kernelDefinition: RuntimePluginDefinitionInput<Editor> = {
    ...(waveDeps.length > 0
      ? {
          dependencies: Object.freeze(waveDeps),
        }
      : {}),
    ...(kernelApi ? { api: kernelApi } : {}),
    [FOLDED_KERNEL_MEMBERS]: foldedMembers,
  } as RuntimePluginDefinitionInput<Editor>;

  const built = Object.freeze({
    descriptor: waveDescriptor,
    entry: compilePluginInput(waveDescriptor, kernelDefinition),
  });

  trieNode.value = built;

  return built;
};

const rewriteUnfoldedEntryDependencies = (
  spec: CompiledRuntimePluginSpec,
  foldedWaveByRef: ReadonlyMap<unknown, RuntimePluginReference>
): InternalCompiledPluginPublicationEntry => {
  const deps = spec.entry.definition.dependencies;

  if (!deps || deps.length === 0 || foldedWaveByRef.size === 0) {
    return spec.entry;
  }

  let changed = false;
  const seen = new Set<RuntimePluginReference>();
  const rewritten: RuntimePluginReference[] = [];

  for (const dep of deps) {
    const mapped = foldedWaveByRef.get(dep);
    const target = mapped ?? dep;

    if (mapped) changed = true;
    if (!seen.has(target)) {
      seen.add(target);
      rewritten.push(target);
    }
  }

  if (!changed) return spec.entry;

  return compilePluginInput(
    spec.entry.descriptor,
    {
      ...spec.entry.definition,
      dependencies: Object.freeze(rewritten),
    },
    {
      createPortal: spec.entry.createPortal,
      ...(spec.boundEditor ? { editor: spec.boundEditor } : {}),
      sources: spec.entry.sources,
    }
  );
};

/**
 * Compile resolved plugins into folded runtime kernel wave(s) plus any
 * lifecycle or per-editor unfolded entries.
 */
export const createPlateRuntimePlugins = (
  editor: Editor,
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel,
  lowerNodeType: (type: unknown) => unknown,
  options: Readonly<{
    blockedFoldNames?: ReadonlySet<string>;
    includeSchemaContributions?: boolean;
    precomputedUpdateMethods?: Readonly<Record<string, readonly string[]>>;
  }> = {}
): PlateRuntimePluginsResult => {
  const apiSnapshots = new WeakMap<object, unknown>();
  const includeSchema = options.includeSchemaContributions !== false;
  const { blockedFoldNames } = options;
  const fallbackApiByPlugin = new Map<
    string,
    Readonly<Record<string, unknown>>
  >();
  const specs: CompiledRuntimePluginSpec[] = new Array(pluginList.length);
  const installedNames = new Set<string>();
  let hasPerEditorEntries = false;
  let descriptorAliases:
    | Map<RuntimePluginReference, RuntimePluginReference>
    | undefined;

  for (let index = 0; index < pluginList.length; index += 1) {
    const plugin = pluginList[index];
    const spec = compilePlateRuntimePluginSpec(
      editor,
      plugin,
      model,
      lowerNodeType,
      includeSchema,
      apiSnapshots
    );

    specs[index] = spec;
    installedNames.add(plugin.name);
    fallbackApiByPlugin.set(plugin.name, spec.frozenPluginApi);
    if (!spec.canCacheEntry) hasPerEditorEntries = true;
    if (spec.compilationSource !== plugin) {
      descriptorAliases ??= new Map();
      descriptorAliases.set(plugin, spec.compilationSource);
      const entrySources = new Set<unknown>(spec.entry.sources);

      for (const source of getPluginSourceReferences(plugin)) {
        if (source === spec.compilationSource || entrySources.has(source)) {
          continue;
        }
        descriptorAliases.set(source, spec.compilationSource);
      }
    }
  }

  const entries: InternalCompiledPluginPublicationEntry[] = [];
  const ownerDescriptorByRef = new Map<unknown, RuntimePluginReference>();
  const foldedWaveByRef = new Map<unknown, RuntimePluginReference>();
  const pendingRunRefs = new Set<unknown>();
  let waveCount = 0;

  const registerSpecRefs = (
    spec: CompiledRuntimePluginSpec,
    target: RuntimePluginReference,
    isFolded: boolean
  ) => {
    ownerDescriptorByRef.set(spec.plugin, target);
    ownerDescriptorByRef.set(spec.entry.descriptor, target);
    for (const source of spec.entry.sources) {
      ownerDescriptorByRef.set(source, target);
    }
    if (spec.compilationSource !== spec.plugin) {
      for (const source of getPluginSourceReferences(spec.plugin)) {
        ownerDescriptorByRef.set(source, target);
      }
    }
    if (isFolded) {
      foldedWaveByRef.set(spec.plugin, target);
      foldedWaveByRef.set(spec.entry.descriptor, target);
      for (const source of spec.entry.sources) {
        foldedWaveByRef.set(source, target);
      }
      if (spec.compilationSource !== spec.plugin) {
        for (const source of getPluginSourceReferences(spec.plugin)) {
          foldedWaveByRef.set(source, target);
        }
      }
    }
  };

  let pendingRun: CompiledRuntimePluginSpec[] = [];
  const flushRun = () => {
    if (pendingRun.length === 0) return;
    if (pendingRun.length === 1) {
      const single = pendingRun[0];

      entries.push(rewriteUnfoldedEntryDependencies(single, foldedWaveByRef));
      registerSpecRefs(single, single.entry.descriptor, false);
      pendingRun = [];
      pendingRunRefs.clear();

      return;
    }

    const wave = buildFoldedKernelWaveEntry(
      waveCount,
      pendingRun,
      ownerDescriptorByRef
    );

    waveCount += 1;
    entries.push(wave.entry);
    for (const spec of pendingRun) {
      registerSpecRefs(spec, wave.descriptor, true);
    }
    pendingRun = [];
    pendingRunRefs.clear();
  };

  const canFoldSpec = (spec: CompiledRuntimePluginSpec): boolean => {
    if (
      !spec.canCacheEntry ||
      !isPluginKernelFoldable(spec.plugin, spec.usage, blockedFoldNames)
    ) {
      return false;
    }
    for (const dep of spec.plugin.dependencies) {
      if (!isNominalPluginDescriptor(dep) || !installedNames.has(dep.name)) {
        return false;
      }
      if (!ownerDescriptorByRef.has(dep) && !pendingRunRefs.has(dep)) {
        return false;
      }
    }

    return true;
  };

  for (const spec of specs) {
    if (canFoldSpec(spec)) {
      pendingRun.push(spec);
      pendingRunRefs.add(spec.plugin);
      pendingRunRefs.add(spec.entry.descriptor);
      for (const source of spec.entry.sources) pendingRunRefs.add(source);
      if (spec.compilationSource !== spec.plugin) {
        for (const source of getPluginSourceReferences(spec.plugin)) {
          pendingRunRefs.add(source);
        }
      }
    } else {
      flushRun();
      entries.push(rewriteUnfoldedEntryDependencies(spec, foldedWaveByRef));
      registerSpecRefs(spec, spec.entry.descriptor, false);
    }
  }
  flushRun();

  const updateMethods =
    options.precomputedUpdateMethods ??
    inspectPluginUpdateMethods(editor, pluginList, model);

  return Object.freeze({
    ...(descriptorAliases ? { descriptorAliases } : {}),
    entries: Object.freeze(entries),
    fallbackApiByPlugin,
    hasPerEditorEntries,
    resolveApiPublication: () =>
      resolvePlateApiPublication(editor, pluginList, fallbackApiByPlugin),
    updateMethods,
  });
};
