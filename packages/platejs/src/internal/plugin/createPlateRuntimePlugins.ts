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
  withPluginViewStore,
} from '../../lib/plugin/createPluginContext.internal';
import { failInvariant } from '../failInvariant';
import {
  getPluginSourceReferences,
  isConfiguredPluginDescriptor,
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
  getRenderOnlyBasePlugin,
  getResolvedPluginCapabilities,
  type ResolvedPluginCapabilityContribution,
} from './resolvePlugin';

export type ShortcutApiOwner = Readonly<{
  api: Readonly<Record<string, unknown>>;
}>;

export type PlateRuntimePluginsResult = Readonly<{
  dynamicIndices: readonly number[];
  entries: readonly InternalCompiledPluginPublicationEntry[];
  fallbackApiByPlugin: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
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
  typeof value === 'object' && value !== null && !Array.isArray(value);

const NO_BINDING_KEY = Object.freeze({});

const BUILTIN_LAZY_API_PLUGIN_NAMES = new Set<string>([
  'affinity',
  'ai',
  'audio',
  'blockquote',
  'bold',
  'callout',
  'code',
  'codeBlock',
  'codeHighlight',
  'column',
  'columnGroup',
  'comment',
  'date',
  'debug',
  'details',
  'dnd',
  'dom',
  'embed',
  'emoji',
  'equation',
  'file',
  'footnote',
  'heading',
  'highlight',
  'history',
  'hr',
  'html',
  'image',
  'indent',
  'inlineEquation',
  'inputRules',
  'italic',
  'kbd',
  'link',
  'list',
  'math',
  'media',
  'mention',
  'navigation',
  'override',
  'paragraph',
  'react',
  'slash',
  'strikethrough',
  'subscript',
  'suggestion',
  'superscript',
  'table',
  'tableCell',
  'tableCellHeader',
  'tableRow',
  'toc',
  'toggle',
  'transfer',
  'underline',
  'video',
]);

const isPureFunctionApiRecord = (
  value: Record<PropertyKey, unknown>,
  depth = 0
): boolean => {
  if (depth > 3) return false;
  const keys = Reflect.ownKeys(value);

  for (const key of keys) {
    const entry = value[key];

    if (typeof entry === 'function') continue;
    if (
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      (Object.getPrototypeOf(entry) === Object.prototype ||
        Object.getPrototypeOf(entry) === null) &&
      isPureFunctionApiRecord(entry as Record<PropertyKey, unknown>, depth + 1)
    ) {
      continue;
    }

    return false;
  }

  return true;
};

const LAZY_PLUGIN_API = Symbol.for('editor.plugin.lazyApi');
const LAZY_PLUGIN_READ = Symbol.for('editor.plugin.lazyRead');

const createLazyPluginApi = (
  materialize: () => Record<PropertyKey, unknown>
): Record<PropertyKey, unknown> => {
  let resolved: Readonly<Record<PropertyKey, unknown>> | undefined;

  return Object.freeze({
    [LAZY_PLUGIN_API]: () => (resolved ??= Object.freeze({ ...materialize() })),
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
        : Object.assign(Object.create(pluginContext), context),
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
        Object.assign(
          Object.create(createPluginContext(activeEditor, activePlugin)),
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
          ...createPluginContext(activeEditor, activePlugin),
          ...context,
          editor: activeEditor,
          plugin: activePlugin,
        },
      ]);
    };
  });

  return handlers;
};

type CachedCompiledRuntimeEntry = Readonly<{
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
  const pluginSources =
    runtimeOwner === plugin
      ? getPluginSourceReferences(plugin)
      : getPluginSourceReferences(plugin).filter(
          (ref) => !isConfiguredPluginDescriptor(ref)
        );

  return [
    ...new Set([
      ...pluginSources,
      ...getPluginSourceReferences(runtimeOwner),
      ...nativeSources,
    ]),
  ];
};

const wrapCachedEntryWithConfiguredSources = (
  plugin: AnyBasePlugin,
  runtimeOwner: AnyBasePlugin,
  cached: CachedCompiledRuntimeEntry
): InternalCompiledPluginPublicationEntry => {
  if (plugin === runtimeOwner) return cached.entry;

  const configuredSources = getPluginSourceReferences(plugin).filter((ref) =>
    isConfiguredPluginDescriptor(ref)
  );

  if (configuredSources.length === 0) return cached.entry;

  return compilePluginInput(runtimeOwner, cached.definition, {
    createPortal: createPlatePluginPortal,
    sources: [...new Set([...cached.entry.sources, ...configuredSources])],
  });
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
  const isBuiltInLazy = BUILTIN_LAZY_API_PLUGIN_NAMES.has(
    compilationSource.name
  );
  const canLazyBuildApi =
    canCacheEntry && isBuiltInLazy && apiContributions.length > 0;
  let lazyApiReady = false;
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

      if (!isApiRecord(value)) {
        throw new Error(
          `Plate plugin "${compilationSource.name}" API factories must return an object.`
        );
      }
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
                    Object.assign(Object.create(activePluginContext), context),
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

  if (readHandler && canCacheEntry && isBuiltInLazy) {
    Object.defineProperty(readHandler, LAZY_PLUGIN_READ, { value: true });
  }

  const definition: RuntimePluginDefinitionInput<Editor> = {
    ...(compilationSource.enabled === false ? { enabled: false } : {}),
    ...(dependencies.length > 0 ? { dependencies: runtimeDependencies } : {}),
    ...(conflicts.length > 0 ? { conflicts: runtimeConflicts } : {}),
    ...(exposesApi
      ? {
          api: (context) => {
            if (lazyApiReady) {
              return createLazyPluginApi(() => computePluginApi(context));
            }
            const result = computePluginApi(context);

            if (canLazyBuildApi && isPureFunctionApiRecord(result)) {
              lazyApiReady = true;
            }

            return result;
          },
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
                      Object.assign(
                        Object.create(activePluginContext),
                        context
                      ),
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

  return Object.freeze({
    definition,
    entry: sharedEntry,
    frozenPluginApi,
  });
};

export const compilePlateRuntimePluginEntry = (
  editor: Editor,
  plugin: AnyBasePlugin,
  model: CompiledPlateModel,
  lowerNodeType: (type: unknown) => unknown,
  includeSchema: boolean,
  apiSnapshots = new WeakMap<object, unknown>()
): Readonly<{
  canCacheEntry: boolean;
  entry: InternalCompiledPluginPublicationEntry;
  frozenPluginApi: Readonly<Record<string, unknown>>;
}> => {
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
  const canCacheEntry = !hasEagerDefinitionApi && !hasDynamicCorrectionTypes;
  const renderBase = getRenderOnlyBasePlugin(plugin);
  const runtimeOwner =
    canCacheEntry && renderBase && plugin.on === renderBase.on
      ? renderBase
      : plugin;

  if (canCacheEntry) {
    const cached = entryCacheRoot.get(runtimeOwner)?.get(cacheSchemaKey);

    if (cached) {
      return {
        canCacheEntry: true,
        entry: wrapCachedEntryWithConfiguredSources(
          plugin,
          runtimeOwner,
          cached
        ),
        frozenPluginApi: cached.frozenPluginApi,
      };
    }
  }

  const compilationSource = canCacheEntry ? runtimeOwner : plugin;
  const sharedSources = buildSharedSourceReferences(
    plugin,
    runtimeOwner,
    capabilities.nativeSources
  );
  const cachedRecord = buildPlateRuntimePluginRecord(
    compilationSource,
    capabilities,
    binding,
    includeSchema ? model.contributions[plugin.name] : undefined,
    canCacheEntry,
    hasEagerDefinitionApi,
    sharedSources,
    canCacheEntry ? undefined : editor,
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
    canCacheEntry,
    entry: canCacheEntry
      ? wrapCachedEntryWithConfiguredSources(plugin, runtimeOwner, cachedRecord)
      : cachedRecord.entry,
    frozenPluginApi: cachedRecord.frozenPluginApi,
  };
};

/**
 * Lower every resolved Plate plugin to one runtime plugin.
 *
 * Plate-only schema/render/store fields stay in the Plate publication. Native
 * behavior and the plugin-owned api/read/update namespaces install directly.
 */
export const createPlateRuntimePlugins = (
  editor: Editor,
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel,
  lowerNodeType: (type: unknown) => unknown,
  options: Readonly<{ includeSchemaContributions?: boolean }> = {}
): PlateRuntimePluginsResult => {
  const apiSnapshots = new WeakMap<object, unknown>();
  const entries: InternalCompiledPluginPublicationEntry[] = [];
  const dynamicIndices: number[] = [];
  const fallbackApiByPlugin = new Map<
    string,
    Readonly<Record<string, unknown>>
  >();
  const includeSchema = options.includeSchemaContributions !== false;

  for (let index = 0; index < pluginList.length; index += 1) {
    const plugin = pluginList[index];
    const compiled = compilePlateRuntimePluginEntry(
      editor,
      plugin,
      model,
      lowerNodeType,
      includeSchema,
      apiSnapshots
    );

    if (!compiled.canCacheEntry) {
      dynamicIndices.push(index);
    }
    entries.push(compiled.entry);
    fallbackApiByPlugin.set(plugin.name, compiled.frozenPluginApi);
  }
  const updateMethods = inspectPluginUpdateMethods(editor, pluginList, model);

  return Object.freeze({
    dynamicIndices: Object.freeze(dynamicIndices),
    entries: Object.freeze(entries),
    fallbackApiByPlugin,
    resolveApiPublication: () =>
      resolvePlateApiPublication(editor, pluginList, fallbackApiByPlugin),
    updateMethods,
  });
};
