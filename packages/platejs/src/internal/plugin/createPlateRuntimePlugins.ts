import type {
  EditorReadMethodTree,
  EditorToggleBlockOptions,
  Element,
  InternalCompiledPluginPublicationEntry,
  NodeInsertNodesOptions,
  NodeRemoveNodesOptions,
  NodeSetNodesOptions,
  RuntimePluginDefinitionInput,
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
import { getPluginSourceReferences } from '../utils/mergePlugins';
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
  allEntriesCached: boolean;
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

  for (const plugin of pluginList) {
    const candidate = Reflect.get(editor.api, plugin.name);
    const api = isApiRecord(candidate)
      ? candidate
      : (fallbackApiByPlugin.get(plugin.name) ??
        failInvariant('Expected value to be defined'));

    apiByPlugin[plugin.name] = api;
    shortcutApiByPlugin[plugin.name] = Object.freeze({ api });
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

const LAZY_API_PROTO = Object.freeze(
  Object.defineProperty(Object.create(null), LAZY_PLUGIN_API, {
    value: true,
  })
);

const createLazyPluginApi = (
  keys: readonly PropertyKey[],
  materialize: () => Record<PropertyKey, unknown>
): Record<PropertyKey, unknown> => {
  let resolved: Record<PropertyKey, unknown> | undefined;
  const getResolved = () => (resolved ??= materialize());
  const obj = Object.create(LAZY_API_PROTO) as Record<PropertyKey, unknown>;

  for (const key of keys) {
    Object.defineProperty(obj, key, {
      configurable: false,
      enumerable: true,
      get: () => getResolved()[key],
    });
  }

  return Object.freeze(obj);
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
  entry: InternalCompiledPluginPublicationEntry;
  frozenPluginApi: Readonly<Record<string, unknown>>;
}>;

type CachedCompiledRuntimeDefinition = Readonly<{
  definition: InternalCompiledPluginPublicationEntry['definition'];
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
const COMPILED_RUNTIME_DEFINITION_CACHE_WITH_SCHEMA = new WeakMap<
  AnyBasePlugin,
  WeakMap<object, CachedCompiledRuntimeDefinition>
>();
const COMPILED_RUNTIME_DEFINITION_CACHE_NO_SCHEMA = new WeakMap<
  AnyBasePlugin,
  WeakMap<object, CachedCompiledRuntimeDefinition>
>();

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
  const fallbackApiByPlugin = new Map<
    string,
    Readonly<Record<string, unknown>>
  >();

  const includeSchema = options.includeSchemaContributions !== false;
  const entryCacheRoot = includeSchema
    ? COMPILED_RUNTIME_ENTRY_CACHE_WITH_SCHEMA
    : COMPILED_RUNTIME_ENTRY_CACHE_NO_SCHEMA;
  const definitionCacheRoot = includeSchema
    ? COMPILED_RUNTIME_DEFINITION_CACHE_WITH_SCHEMA
    : COMPILED_RUNTIME_DEFINITION_CACHE_NO_SCHEMA;
  let allEntriesCached = true;

  pluginList.forEach((plugin) => {
    if (plugin.api !== undefined && !isApiRecord(plugin.api)) {
      throw new Error(
        `Plate plugin "${plugin.name}" API must resolve to an object before lowering.`
      );
    }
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

    if (!canCacheEntry) allEntriesCached = false;

    const renderBase = getRenderOnlyBasePlugin(plugin);

    if (canCacheEntry) {
      const cached = entryCacheRoot.get(plugin)?.get(cacheSchemaKey);

      if (cached) {
        entries.push(cached.entry);
        fallbackApiByPlugin.set(plugin.name, cached.frozenPluginApi);

        return;
      }

      if (renderBase) {
        const cachedDef = definitionCacheRoot
          .get(renderBase)
          ?.get(cacheSchemaKey);

        if (cachedDef) {
          const sourceReferences = [
            ...new Set([
              ...getPluginSourceReferences(plugin),
              ...capabilities.nativeSources,
            ]),
          ];
          const entry = compilePluginInput(
            plugin,
            cachedDef.definition as unknown as RuntimePluginDefinitionInput<Editor>,
            {
              createPortal: createPlatePluginPortal,
              sources: sourceReferences,
            }
          );
          let bySchema = entryCacheRoot.get(plugin);

          if (!bySchema) {
            bySchema = new WeakMap();
            entryCacheRoot.set(plugin, bySchema);
          }
          bySchema.set(
            cacheSchemaKey,
            Object.freeze({
              entry,
              frozenPluginApi: cachedDef.frozenPluginApi,
            })
          );
          entries.push(entry);
          fallbackApiByPlugin.set(plugin.name, cachedDef.frozenPluginApi);

          return;
        }
      }
    }

    const authoredApi = plugin.api ?? {};
    const frozenPluginApi = snapshotApiValue(authoredApi, apiSnapshots);
    const exposesApi =
      apiContributions.length > 0 ||
      Reflect.ownKeys(frozenPluginApi).length > 0;
    const { conflicts, dependencies } = plugin;
    // Public plugin types expose dependency metadata, while runtime values keep
    // the original branded references required by Plite's identity graph.
    const runtimeConflicts = conflicts as NonNullable<
      RuntimePluginDefinitionInput<Editor>['conflicts']
    >;
    const runtimeDependencies = dependencies as NonNullable<
      RuntimePluginDefinitionInput<Editor>['dependencies']
    >;
    const on = createPluginLifecycleHandlers(plugin);
    const getRuntimePluginContext = (targetEditor: Editor) => {
      const activePlugin =
        getCompiledPlatePlugin(targetEditor, plugin.name) ?? plugin;

      return hasEagerDefinitionApi && targetEditor === editor
        ? createPluginContext(editor, activePlugin)
        : withPluginViewStore(
            createPluginContext(targetEditor, activePlugin),
            targetEditor,
            activePlugin
          );
    };
    const stateFields = plugin.stateFields ?? [];
    const effectTypes = plugin.effectTypes ?? [];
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
    const canLazyBuildApi =
      canCacheEntry &&
      apiContributions.length > 0 &&
      BUILTIN_LAZY_API_PLUGIN_NAMES.has(plugin.name);
    let lazyApiKeys: readonly PropertyKey[] | null = null;
    const computePluginApi = (context: { editor: Editor }) => {
      let resolvedApi: Record<PropertyKey, unknown> = {};

      if (apiContributions.length === 0) {
        return frozenPluginApi;
      } else if (apiContributions.length === 1) {
        const contribution = apiContributions[0];
        const value =
          contribution.kind === 'definition'
            ? context.editor === editor && contribution.value !== undefined
              ? contribution.value
              : Reflect.apply(contribution.factory, undefined, [
                  Object.create(getRuntimePluginContext(context.editor), {
                    api: { value: Object.freeze({}) },
                  }),
                ])
            : Reflect.apply(contribution.factory, undefined, [context]);

        if (!isApiRecord(value)) {
          throw new Error(
            `Plate plugin "${plugin.name}" API factories must return an object.`
          );
        }

        return snapshotApiValue(value, apiSnapshots);
      }
      for (const contribution of apiContributions) {
        const value =
          contribution.kind === 'definition'
            ? context.editor === editor && contribution.value !== undefined
              ? contribution.value
              : Reflect.apply(contribution.factory, undefined, [
                  Object.create(getRuntimePluginContext(context.editor), {
                    api: { value: snapshotApiValue(resolvedApi) },
                  }),
                ])
            : Reflect.apply(contribution.factory, undefined, [context]);

        if (!isApiRecord(value)) {
          throw new Error(
            `Plate plugin "${plugin.name}" API factories must return an object.`
          );
        }
        resolvedApi = mergePluginCapabilities(
          { kind: 'api', owner: plugin.name },
          resolvedApi,
          value
        ) as Record<PropertyKey, unknown>;
      }

      return snapshotApiValue(resolvedApi, apiSnapshots);
    };
    const readHandler: RuntimePluginDefinitionInput<Editor>['read'] =
      markKey ||
      capabilities.read.length > 0 ||
      typeof plugin.read === 'function'
        ? (context) => {
            const activePluginContext = getRuntimePluginContext(context.editor);
            const authoredRead =
              capabilities.read.length > 0
                ? resolvePluginCapability(
                    plugin.name,
                    'read',
                    activePluginContext,
                    capabilities.read,
                    context
                  )
                : typeof plugin.read === 'function'
                  ? Reflect.apply(plugin.read, undefined, [
                      Object.assign(
                        Object.create(activePluginContext),
                        context
                      ),
                    ])
                  : {};

            if (!markKey) {
              return mergePluginCapabilities(
                { kind: 'read', owner: plugin.name },
                authoredRead
              ) as EditorReadMethodTree;
            }

            if (!isApiRecord(authoredRead)) {
              throw new Error(
                `Plate mark plugin "${plugin.name}" read factories must return an object.`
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
              { kind: 'read', owner: plugin.name },
              defaultRead,
              authoredRead
            ) as EditorReadMethodTree;
          }
        : undefined;

    if (
      readHandler &&
      canCacheEntry &&
      BUILTIN_LAZY_API_PLUGIN_NAMES.has(plugin.name)
    ) {
      Object.defineProperty(readHandler, LAZY_PLUGIN_READ, { value: true });
    }

    const definition: RuntimePluginDefinitionInput<Editor> = {
      ...(plugin.enabled === false ? { enabled: false } : {}),
      ...(dependencies.length > 0 ? { dependencies: runtimeDependencies } : {}),
      ...(conflicts.length > 0 ? { conflicts: runtimeConflicts } : {}),
      ...(exposesApi
        ? {
            api: (context) => {
              if (lazyApiKeys !== null) {
                return createLazyPluginApi(lazyApiKeys, () =>
                  computePluginApi(context)
                );
              }
              const result = computePluginApi(context);

              if (canLazyBuildApi && isPureFunctionApiRecord(result)) {
                lazyApiKeys = Object.freeze(Reflect.ownKeys(result));
              }

              return result;
            },
          }
        : {}),
      ...(readHandler ? { read: readHandler } : {}),
      ...(elementType ||
      markKey ||
      capabilities.update.length > 0 ||
      typeof plugin.update === 'function'
        ? {
            update: (context) => {
              const activePluginContext = getRuntimePluginContext(
                context.editor
              );
              const authoredSource =
                capabilities.update.length > 0
                  ? resolvePluginCapability(
                      plugin.name,
                      'update',
                      activePluginContext,
                      capabilities.update,
                      context
                    )
                  : typeof plugin.update === 'function'
                    ? Reflect.apply(plugin.update, undefined, [
                        Object.assign(
                          Object.create(activePluginContext),
                          context
                        ),
                      ])
                    : {};

              if (!isApiRecord(authoredSource)) {
                throw new Error(
                  `Plate plugin "${plugin.name}" update factories must return an object.`
                );
              }
              const authoredUpdate =
                capabilities.update.length > 0
                  ? authoredSource
                  : (mergePluginCapabilities(
                      { kind: 'update', owner: plugin.name },
                      authoredSource
                    ) as Record<string, unknown>);
              const hasAuthoredToggle =
                typeof authoredUpdate.toggle === 'function';
              const hasAuthoredInsert =
                typeof authoredUpdate.insert === 'function';
              const hasGenericToggle =
                getPlateModelPublication(
                  context.editor
                )?.genericElementToggles.includes(plugin.name) === true;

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
                    !(
                      'at' in insertOptions && insertOptions.at !== undefined
                    ) &&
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
                    context.tx.blocks.insert(element, blockOptions) !==
                    undefined,
                  matches: (source) =>
                    matchesGeneratedBlockInsertion({
                      editor: context.editor,
                      pluginName: plugin.name,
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
                context.tx.schema.element(elementType)?.behavior.inline ===
                  false;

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
                            `Plate mark plugin "${plugin.name}" requires a value to toggle.`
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
      ...(plugin.readMiddleware
        ? {
            readMiddleware:
              plugin.readMiddleware as RuntimePluginDefinitionInput<Editor>['readMiddleware'],
          }
        : {}),
      ...(plugin.commands
        ? {
            commands:
              plugin.commands as RuntimePluginDefinitionInput<Editor>['commands'],
          }
        : {}),
      ...(plugin.corrections
        ? {
            corrections: (
              plugin.corrections as NonNullable<
                RuntimePluginDefinitionInput<Editor>['corrections']
              >
            ).map((correction) => {
              const { query } = correction;

              if (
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
      ...(plugin.contributions
        ? {
            contributions:
              plugin.contributions as RuntimePluginDefinitionInput<Editor>['contributions'],
          }
        : {}),
      ...(Reflect.ownKeys(on).length > 0 ? { on } : {}),
      ...(plugin.activate
        ? {
            activate:
              plugin.activate as RuntimePluginDefinitionInput<Editor>['activate'],
          }
        : {}),
      ...(plugin.validate
        ? {
            validate: plugin.validate,
          }
        : {}),
      ...(options.includeSchemaContributions !== false &&
      model.contributions[plugin.name]
        ? { schema: model.contributions[plugin.name] }
        : {}),
    };
    // The resolved graph has no static tuple; its authoring contracts are checked before lowering.
    const sourceReferences = [
      ...new Set([
        ...getPluginSourceReferences(plugin),
        ...capabilities.nativeSources,
      ]),
    ];
    const entry = compilePluginInput(plugin, definition, {
      createPortal: createPlatePluginPortal,
      ...(canCacheEntry ? {} : { editor }),
      sources: sourceReferences,
    });

    if (canCacheEntry) {
      let bySchema = entryCacheRoot.get(plugin);

      if (!bySchema) {
        bySchema = new WeakMap();
        entryCacheRoot.set(plugin, bySchema);
      }
      bySchema.set(cacheSchemaKey, Object.freeze({ entry, frozenPluginApi }));

      const defOwner = renderBase ?? plugin;
      let defBySchema = definitionCacheRoot.get(defOwner);

      if (!defBySchema) {
        defBySchema = new WeakMap();
        definitionCacheRoot.set(defOwner, defBySchema);
      }
      defBySchema.set(
        cacheSchemaKey,
        Object.freeze({
          definition: entry.definition,
          frozenPluginApi,
        })
      );
    }

    entries.push(entry);
    fallbackApiByPlugin.set(plugin.name, frozenPluginApi);
  });
  const updateMethods = inspectPluginUpdateMethods(editor, pluginList, model);

  return Object.freeze({
    allEntriesCached,
    entries: Object.freeze(entries),
    fallbackApiByPlugin,
    resolveApiPublication: () =>
      resolvePlateApiPublication(editor, pluginList, fallbackApiByPlugin),
    updateMethods,
  });
};
