import type {
  RuntimePluginReference,
  EditorReadMethodTree,
} from '../../facade';
import { isRuntimePlugin } from '../../facade';
import type { Editor } from '../../lib/editor';
import { assertNoPrepareDocument } from '../../lib/plugin/assertNoPrepareDocument.internal';
import type { AnyBasePlugin } from '../../lib/plugin/BasePlugin';
import {
  createPluginContext,
  withPluginViewStore,
} from '../../lib/plugin/createPluginContext.internal';
import { pluginFormatMapDeclaration } from '../../lib/plugin/pluginAuthoringContext';
import { DebugPlugin } from '../../lib/plugins/debug/DebugPlugin';
import {
  getPluginDescriptorMetadata,
  isNominalPluginDescriptor,
  isStaticPluginStage,
  mergePlugins,
  registerHtmlMappingSchemaFamilies,
  setPluginDescriptorMetadata,
} from '../utils/mergePlugins';
import { snapshotApiValue } from '../utils/snapshotApiValue';
import {
  getCandidateApplicationElementType,
  withResolvingPlatePlugin,
} from './compilePlateModel';
import {
  getRenderOnlyBasePlugin,
  isStaticPluginDescriptor,
  markRenderOnlyBasePlugin,
  STATIC_PREFIX_PLUGIN_CACHE,
  STATIC_RESOLVED_PLUGIN_CACHE,
  tryResolveRenderOnlyConfiguredPlugin,
} from './pluginResolutionCache.internal';

export {
  getRenderOnlyBasePlugin,
  isStaticPluginDescriptor,
  markRenderOnlyBasePlugin,
};

export type ResolvedPluginConfiguration = Readonly<
  Record<PropertyKey, unknown>
>;

type PluginContribution = Record<PropertyKey, unknown> & {
  activate?: (context: object) => void;
  api?: (context: object) => object;
  dataTransferFormats?: readonly unknown[];
  formats?: unknown;
  commands?: (context: object) => readonly unknown[];
  name?: string;
  on?: Readonly<Record<PropertyKey, unknown>>;
  read?: (context: object) => EditorReadMethodTree;
  update?: (context: object) => object;
};

type ResolvedPluginApiContribution =
  | Readonly<{
      factory: (context: object) => object;
      kind: 'native';
    }>
  | Readonly<{
      factory: (context: object) => object;
      kind: 'definition';
      value?: Readonly<Record<PropertyKey, unknown>>;
    }>;

export type ResolvedPluginCapabilityContribution = Readonly<{
  factory: (context: object) => unknown;
  kind: 'native' | 'definition';
}>;

type ResolvedPluginCapabilities = Readonly<{
  api: readonly ResolvedPluginApiContribution[];
  nativeSources: readonly RuntimePluginReference[];
  read: readonly ResolvedPluginCapabilityContribution[];
  update: readonly ResolvedPluginCapabilityContribution[];
}>;

const emptyResolvedPluginCapabilities: ResolvedPluginCapabilities =
  Object.freeze({
    api: Object.freeze([]),
    nativeSources: Object.freeze([]),
    read: Object.freeze([]),
    update: Object.freeze([]),
  });

const resolvedPluginCapabilities = new WeakMap<
  object,
  ResolvedPluginCapabilities
>();

export const getResolvedPluginCapabilities = (plugin: object) =>
  resolvedPluginCapabilities.get(plugin) ?? emptyResolvedPluginCapabilities;

export const inheritResolvedPluginCapabilities = <T extends object>(
  source: object,
  target: T
): T => {
  const capabilities = resolvedPluginCapabilities.get(source);

  if (capabilities) {
    resolvedPluginCapabilities.set(target, capabilities);
  }

  return target;
};

const isObjectRecord = (
  value: unknown
): value is Record<PropertyKey, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const assertConfiguredInputRules = (value: unknown) => {
  if (value === undefined || Array.isArray(value)) {
    return;
  }

  throw new Error('inputRules must be an array of explicit rule instances.');
};

const mergeLifecycleHandlers = (
  plugin: AnyBasePlugin,
  previous: unknown,
  contribution: Readonly<Record<PropertyKey, unknown>>
) => {
  const handlers: Record<PropertyKey, unknown> = isObjectRecord(previous)
    ? { ...previous }
    : {};

  for (const name of Reflect.ownKeys(contribution)) {
    const prior = handlers[name];
    const next = contribution[name];

    if (typeof prior === 'function' && typeof next === 'function') {
      handlers[name] = (...args: unknown[]) => {
        const result = Reflect.apply(prior, undefined, args);

        return result === true ? true : Reflect.apply(next, undefined, args);
      };
    } else if (
      next === null ||
      next === undefined ||
      typeof next === 'function'
    ) {
      handlers[name] = next;
    } else {
      throw new Error(
        `Plate plugin "${plugin.name}" on.${String(
          name
        )} must be a function or null.`
      );
    }
  }

  return handlers;
};

const mergeFactory =
  (
    previous: unknown,
    next: (context: object) => object,
    pluginName: string,
    pluginContext?: Readonly<{
      editor?: unknown;
      plugin: Readonly<{ name: string }>;
    }>
  ) =>
  (context: object) => {
    const prior =
      typeof previous === 'function'
        ? Reflect.apply(previous, undefined, [context])
        : {};
    const nextContext =
      !pluginContext ||
      ('editor' in context &&
        context.editor !== undefined &&
        context.editor !== pluginContext.editor)
        ? context
        : Object.assign(Object.create(pluginContext), context);
    const contribution = Reflect.apply(next, undefined, [nextContext]);

    if (!isObjectRecord(contribution)) {
      throw new Error(
        `Plate plugin "${pluginName}" capability factories must return an object.`
      );
    }

    return mergePlugins(prior, contribution);
  };

const mergeActivate = (
  plugin: Readonly<{ name: string }>,
  previous: unknown,
  next: unknown
) => {
  if (typeof next !== 'function') {
    throw new Error(
      `Plate plugin "${plugin.name}" activate must be a function.`
    );
  }
  if (typeof previous !== 'function') return next;

  return (context: unknown) => {
    Reflect.apply(previous, undefined, [context]);
    Reflect.apply(next, undefined, [context]);
  };
};

const mergeCommandFactories =
  (
    plugin: Readonly<{ name: string }>,
    previous: unknown,
    next: (context: object) => readonly unknown[]
  ) =>
  (context: object) => {
    const prior =
      typeof previous === 'function'
        ? Reflect.apply(previous, undefined, [context])
        : [];
    const contribution = Reflect.apply(next, undefined, [context]);

    if (!Array.isArray(prior) || !Array.isArray(contribution)) {
      throw new Error(
        `Plate plugin "${plugin.name}" command factories must return arrays.`
      );
    }

    return [...prior, ...contribution];
  };

const assertNativeTopology = (
  plugin: AnyBasePlugin,
  field: 'conflicts' | 'dependencies',
  contribution: unknown
) => {
  if (contribution === undefined) return;
  if (
    !Array.isArray(contribution) ||
    contribution.some(
      (reference) =>
        !reference ||
        typeof reference !== 'object' ||
        typeof Reflect.get(reference, 'name') !== 'string'
    )
  ) {
    throw new Error(
      `Plate plugin "${plugin.name}" adopted a native plugin with invalid ${field}.`
    );
  }

  const declared = plugin[field];

  if (
    declared.length !== contribution.length ||
    declared.some(
      (reference, index) =>
        reference.name !== Reflect.get(contribution[index], 'name')
    )
  ) {
    throw new Error(
      `Plate plugin "${plugin.name}" must declare the same ${field} as its adopted native plugin.`
    );
  }
};

const applyFormatDeclaration = (
  plugin: AnyBasePlugin,
  formats: Readonly<Record<PropertyKey, unknown>>
) => {
  if (formats[pluginFormatMapDeclaration] !== true) {
    throw new Error(
      `Plate plugin "${plugin.name}" formats must be declared with the context-bound \`defineFormats(...)\` helper.`
    );
  }

  const { html: htmlMapping, ...productMappings } = formats;

  for (const format of Object.keys(productMappings)) {
    if (format !== 'docx' && format !== 'markdown' && format !== 'plainText') {
      throw new Error(
        `Plate plugin "${plugin.name}" declares unknown format "${format}".`
      );
    }
  }
  const currentFormats = Reflect.get(plugin, 'formats');
  const definedProductMappings = Object.entries(productMappings).filter(
    ([, value]) => value !== undefined
  );

  if (definedProductMappings.length > 0) {
    const merged: Record<string, readonly unknown[]> = {};

    if (isObjectRecord(currentFormats)) {
      for (const [format, existing] of Object.entries(currentFormats)) {
        if (existing === undefined) continue;
        merged[format] = Array.isArray(existing) ? existing : [existing];
      }
    }

    for (const [format, value] of definedProductMappings) {
      const incoming = Array.isArray(value) ? value : [value];

      if (incoming.length === 0) {
        throw new Error(
          `Plate plugin "${plugin.name}" \`formats.${format}\` tuples must be non-empty.`
        );
      }
      merged[format] = Object.freeze([...(merged[format] ?? []), ...incoming]);
    }

    Reflect.set(plugin, 'formats', Object.freeze(merged));
  }
  if (htmlMapping === undefined) return;

  const htmlMappings = Array.isArray(htmlMapping) ? htmlMapping : [htmlMapping];

  if (htmlMappings.length === 0) {
    throw new Error('Plate plugin `formats.html` tuples must be non-empty.');
  }

  for (const declaration of htmlMappings) {
    if (!isObjectRecord(declaration)) {
      throw new Error(
        'Plate plugin `formats.html` must contain mapping declarations.'
      );
    }

    const { target, ...rule } = declaration;
    const targetPlugin = target ?? plugin;

    if (!isNominalPluginDescriptor(targetPlugin)) {
      throw new Error(
        'Plate plugin HTML mapping `target` must be a plugin descriptor.'
      );
    }
    if (target !== undefined && targetPlugin.name === plugin.name) {
      throw new Error(
        'Plate plugin HTML mapping `target` must be a different plugin descriptor.'
      );
    }

    const contribution = registerHtmlMappingSchemaFamilies(
      () => rule,
      plugin,
      targetPlugin
    );

    const metadata = getPluginDescriptorMetadata(plugin);

    setPluginDescriptorMetadata(plugin, {
      ...metadata,
      htmlMappingContributions: [
        ...metadata.htmlMappingContributions,
        Object.freeze({
          factory: contribution,
          targetPlugin: target === undefined ? null : targetPlugin.name,
        }),
      ],
    });
  }
};

const applyFormats = (plugin: AnyBasePlugin, formats: unknown) => {
  if (Array.isArray(formats)) {
    if (formats.length === 0) {
      throw new Error(
        `Plate plugin "${plugin.name}" \`formats\` tuples must be non-empty.`
      );
    }
    for (const entry of formats) {
      if (!isObjectRecord(entry)) {
        throw new Error(
          `Plate plugin "${plugin.name}" formats must be a semantic mapping object.`
        );
      }
      applyFormatDeclaration(plugin, entry);
    }

    return;
  }

  if (!isObjectRecord(formats)) {
    throw new Error(
      `Plate plugin "${plugin.name}" formats must be a semantic mapping object.`
    );
  }
  applyFormatDeclaration(plugin, formats);
};

const applyStage = (
  editor: Editor,
  plugin: AnyBasePlugin,
  contribution: PluginContribution,
  pluginContext: Readonly<{
    defineFormats: unknown;
    plugin: Readonly<{ name: string }>;
    schema?: unknown;
  }>,
  onSchemaFormatRead?: () => void,
  deferDefinitionApi = false
) => {
  assertNoPrepareDocument(contribution);
  const isRawPliteDescriptor = Boolean(
    isRuntimePlugin(contribution) && !isNominalPluginDescriptor(contribution)
  );

  if (
    isRawPliteDescriptor &&
    contribution.name !== undefined &&
    contribution.name !== plugin.name
  ) {
    throw new Error(
      `Plate plugin "${plugin.name}" cannot adopt native plugin "${contribution.name}". Their names must match.`
    );
  }

  const {
    activate,
    api,
    dataTransferFormats,
    formats,
    commands,
    conflicts,
    dependencies,
    name: _name,
    on,
    read,
    update,
    ...configuration
  } = contribution;
  if (isRawPliteDescriptor) {
    assertNativeTopology(plugin, 'conflicts', conflicts);
    assertNativeTopology(plugin, 'dependencies', dependencies);
  }
  const next = mergePlugins(
    plugin,
    isRawPliteDescriptor
      ? configuration
      : {
          ...configuration,
          ...(conflicts === undefined ? {} : { conflicts }),
          ...(dependencies === undefined ? {} : { dependencies }),
        }
  );
  const previousCapabilities = getResolvedPluginCapabilities(plugin);
  let apiContributions = previousCapabilities.api;
  let { nativeSources } = previousCapabilities;
  let readContributions = previousCapabilities.read;
  let updateContributions = previousCapabilities.update;

  if (isRawPliteDescriptor) {
    nativeSources = Object.freeze([
      ...nativeSources,
      contribution as unknown as RuntimePluginReference,
    ]);
  }

  if (activate !== undefined) {
    Reflect.set(
      next,
      'activate',
      mergeActivate(plugin, Reflect.get(next, 'activate'), activate)
    );
  }
  if (on !== undefined) {
    if (!isObjectRecord(on)) {
      throw new Error(`Plate plugin "${plugin.name}" on must be an object.`);
    }
    Reflect.set(
      next,
      'on',
      mergeLifecycleHandlers(plugin, Reflect.get(next, 'on'), on)
    );
  }
  if (commands !== undefined) {
    if (typeof commands !== 'function') {
      throw new Error(
        `Plate plugin "${plugin.name}" commands must be a context factory.`
      );
    }
    Reflect.set(
      next,
      'commands',
      mergeCommandFactories(plugin, Reflect.get(next, 'commands'), commands)
    );
  }
  if (dataTransferFormats !== undefined) {
    if (!Array.isArray(dataTransferFormats)) {
      throw new Error(
        `Plate plugin "${plugin.name}" dataTransferFormats must be an array.`
      );
    }
    const previous = Reflect.get(next, 'dataTransferFormats');

    if (previous !== undefined && !Array.isArray(previous)) {
      throw new Error(
        `Plate plugin "${plugin.name}" dataTransferFormats must be an array.`
      );
    }
    Reflect.set(
      next,
      'dataTransferFormats',
      Object.freeze([...(previous ?? []), ...dataTransferFormats])
    );
  }
  if (api !== undefined) {
    if (typeof api !== 'function') {
      throw new Error(
        `Plate plugin "${plugin.name}" API must be a context factory.`
      );
    }
    if (isRawPliteDescriptor) {
      apiContributions = Object.freeze([
        ...apiContributions,
        Object.freeze({ factory: api, kind: 'native' as const }),
      ]);
    } else if (deferDefinitionApi) {
      apiContributions = Object.freeze([
        ...apiContributions,
        Object.freeze({
          factory: api,
          kind: 'definition' as const,
        }),
      ]);
    } else {
      const apiValue = Reflect.apply(api, undefined, [
        withPluginViewStore(pluginContext, editor, plugin),
      ]);

      if (!isObjectRecord(apiValue)) {
        throw new Error(
          `Plate plugin "${plugin.name}" API factories must return an object.`
        );
      }
      const snapshot = snapshotApiValue(apiValue);

      apiContributions = Object.freeze([
        ...apiContributions,
        Object.freeze({
          factory: api,
          kind: 'definition' as const,
          value: snapshot,
        }),
      ]);
      Reflect.set(
        next,
        'api',
        snapshotApiValue(
          mergePlugins(
            isObjectRecord(Reflect.get(next, 'api'))
              ? Reflect.get(next, 'api')
              : {},
            snapshot
          )
        )
      );
    }
  }
  if (typeof read === 'function') {
    readContributions = Object.freeze([
      ...readContributions,
      Object.freeze({
        factory: read,
        kind: isRawPliteDescriptor
          ? ('native' as const)
          : ('definition' as const),
      }),
    ]);
    if (!isRawPliteDescriptor) {
      Reflect.set(
        next,
        'read',
        mergeFactory(
          Reflect.get(next, 'read'),
          read,
          plugin.name,
          deferDefinitionApi ? undefined : pluginContext
        )
      );
    }
  }
  if (typeof update === 'function') {
    updateContributions = Object.freeze([
      ...updateContributions,
      Object.freeze({
        factory: update,
        kind: isRawPliteDescriptor
          ? ('native' as const)
          : ('definition' as const),
      }),
    ]);
    if (!isRawPliteDescriptor) {
      Reflect.set(
        next,
        'update',
        mergeFactory(
          Reflect.get(next, 'update'),
          update,
          plugin.name,
          deferDefinitionApi ? undefined : pluginContext
        )
      );
    }
  }
  if (formats !== undefined) {
    let formatActive = true;
    const formatContext = onSchemaFormatRead
      ? Object.freeze({
          defineFormats: pluginContext.defineFormats,
          schema: new Proxy(
            Object.create(null) as Record<PropertyKey, unknown>,
            {
              get(_target, key) {
                if (key === 'properties' && formatActive) {
                  const rawProperties = Reflect.get(
                    pluginContext.schema as object,
                    'properties'
                  ) as Record<PropertyKey, unknown> | undefined;

                  if (rawProperties && typeof rawProperties === 'object') {
                    return new Proxy(
                      Object.create(null) as Record<PropertyKey, unknown>,
                      {
                        get(_propTarget, propKey) {
                          const rawHandle = Reflect.get(rawProperties, propKey);

                          if (
                            !formatActive ||
                            !rawHandle ||
                            typeof rawHandle !== 'object'
                          ) {
                            onSchemaFormatRead();

                            return rawHandle;
                          }

                          return new Proxy(
                            Object.create(null) as Record<PropertyKey, unknown>,
                            {
                              get(_handleTarget, handleKey) {
                                if (!formatActive || handleKey !== 'id') {
                                  onSchemaFormatRead();
                                }

                                return Reflect.get(rawHandle, handleKey);
                              },
                              getOwnPropertyDescriptor(
                                _handleTarget,
                                handleKey
                              ) {
                                onSchemaFormatRead();

                                return Object.getOwnPropertyDescriptor(
                                  rawHandle,
                                  handleKey
                                );
                              },
                              has(_handleTarget, handleKey) {
                                onSchemaFormatRead();

                                return Reflect.has(rawHandle, handleKey);
                              },
                              ownKeys() {
                                onSchemaFormatRead();

                                return Reflect.ownKeys(rawHandle);
                              },
                            }
                          );
                        },
                        getOwnPropertyDescriptor(_propTarget, propKey) {
                          onSchemaFormatRead();

                          return Object.getOwnPropertyDescriptor(
                            rawProperties,
                            propKey
                          );
                        },
                        has(_propTarget, propKey) {
                          onSchemaFormatRead();

                          return Reflect.has(rawProperties, propKey);
                        },
                        ownKeys() {
                          onSchemaFormatRead();

                          return Reflect.ownKeys(rawProperties);
                        },
                      }
                    );
                  }
                }

                if (
                  !formatActive ||
                  (key !== 'type' && key !== 'key') ||
                  (key === 'type' &&
                    getCandidateApplicationElementType(editor, next) !==
                      undefined)
                ) {
                  onSchemaFormatRead();
                }

                return Reflect.get(pluginContext.schema as object, key);
              },
              getOwnPropertyDescriptor(_target, key) {
                onSchemaFormatRead();

                return Object.getOwnPropertyDescriptor(
                  pluginContext.schema as object,
                  key
                );
              },
              has(_target, key) {
                onSchemaFormatRead();

                return Reflect.has(pluginContext.schema as object, key);
              },
              ownKeys() {
                onSchemaFormatRead();

                return Reflect.ownKeys(pluginContext.schema as object);
              },
            }
          ),
        })
      : Object.freeze({
          defineFormats: pluginContext.defineFormats,
          schema: pluginContext.schema,
        });
    const resolvedFormats =
      typeof formats === 'function'
        ? (() => {
            try {
              return Reflect.apply(formats, undefined, [formatContext]);
            } finally {
              formatActive = false;
            }
          })()
        : formats;

    applyFormats(next, resolvedFormats);
  }

  if (
    apiContributions.length > 0 ||
    nativeSources.length > 0 ||
    readContributions.length > 0 ||
    updateContributions.length > 0
  ) {
    resolvedPluginCapabilities.set(
      next,
      Object.freeze({
        api: apiContributions,
        nativeSources,
        read: readContributions,
        update: updateContributions,
      })
    );
  }

  return next;
};

const finalizeResolvedPlugin = <P extends AnyBasePlugin>(
  editor: Editor,
  plugin: P
): P => {
  (plugin as { targetPlugins: AnyBasePlugin['targetPlugins'] }).targetPlugins =
    Object.freeze([...plugin.targetPlugins]);
  validatePlugin(editor, plugin);

  return plugin;
};

/** Reapply captured terminal configuration without executing callbacks again. */
export const reapplyResolvedPluginConfigurations = <P extends AnyBasePlugin>(
  editor: Editor,
  plugin: P,
  configurations: readonly ResolvedPluginConfiguration[]
): P => {
  let configured = plugin;

  for (const configuration of configurations) {
    assertNoPrepareDocument(configuration);
    configured = inheritResolvedPluginCapabilities(
      configured,
      mergePlugins(configured, configuration)
    );
  }

  return finalizeResolvedPlugin(editor, configured);
};

export const resolvePluginWithConfigurations = <P extends AnyBasePlugin>(
  editor: Editor,
  descriptor: P
): Readonly<{
  configurations: readonly ResolvedPluginConfiguration[];
  plugin: P;
}> => {
  const isStatic =
    isStaticPluginDescriptor(descriptor) &&
    getCandidateApplicationElementType(editor, descriptor) === undefined;

  if (isStatic) {
    const cached = STATIC_RESOLVED_PLUGIN_CACHE.get(descriptor);

    if (cached) {
      return cached as Readonly<{
        configurations: readonly ResolvedPluginConfiguration[];
        plugin: P;
      }>;
    }

    const renderOnlyResolved = tryResolveRenderOnlyConfiguredPlugin(
      editor,
      descriptor,
      resolvePluginWithConfigurations,
      reapplyResolvedPluginConfigurations,
      assertConfiguredInputRules
    );

    if (renderOnlyResolved) {
      return renderOnlyResolved;
    }
  }

  assertNoPrepareDocument(descriptor);
  let plugin = mergePlugins({}, descriptor) as P;
  const descriptorMetadata = getPluginDescriptorMetadata(plugin);

  setPluginDescriptorMetadata(plugin, {
    ...descriptorMetadata,
    resolved: true,
  });

  const layers = [...descriptorMetadata.configurationLayers];
  const configurations: ResolvedPluginConfiguration[] = [];

  for (const layer of layers) {
    const value =
      layer.kind === 'context'
        ? withResolvingPlatePlugin(editor, plugin, () =>
            Reflect.apply(layer.value, undefined, [
              createPluginContext(editor, plugin),
            ])
          )
        : layer.value;

    if (!isObjectRecord(value)) {
      throw new Error(
        `Plate plugin "${plugin.name}" configuration must resolve to an object.`
      );
    }
    assertNoPrepareDocument(value);
    if (Object.hasOwn(value, 'inputRules')) {
      assertConfiguredInputRules(value.inputRules);
    }

    const snapshot = { ...value };

    plugin = mergePlugins(plugin, snapshot);
    configurations.push(snapshot);
  }

  const stages = [...getPluginDescriptorMetadata(plugin).stages];
  let touchedSchemaInFormat = false;
  const onSchemaFormatRead = () => {
    touchedSchemaInFormat = true;
  };
  const hasContextConfigLayer = layers.some(
    (layer) => layer.kind === 'context'
  );
  let staticPrefixCount = 0;

  if (!isStatic && !hasContextConfigLayer && Object.isFrozen(descriptor)) {
    while (
      staticPrefixCount < stages.length &&
      isStaticPluginStage(stages[staticPrefixCount])
    ) {
      staticPrefixCount += 1;
    }
  }

  let startStageIndex = 0;

  if (staticPrefixCount > 0) {
    const cachedPrefix = STATIC_PREFIX_PLUGIN_CACHE.get(descriptor);

    if (cachedPrefix && cachedPrefix.stageCount === staticPrefixCount) {
      plugin = cachedPrefix.plugin as P;
      startStageIndex = staticPrefixCount;
    }
  }

  for (
    let stageIndex = startStageIndex;
    stageIndex < stages.length;
    stageIndex++
  ) {
    const stage = stages[stageIndex];
    const hasDynamicStageAfter =
      hasContextConfigLayer ||
      stages
        .slice(stageIndex + 1)
        .some((laterStage) => !isStaticPluginStage(laterStage));
    const deferDefinitionApi = isStatic && !hasDynamicStageAfter;

    plugin = withResolvingPlatePlugin(editor, plugin, () => {
      const context = createPluginContext(editor, plugin);
      const contribution = Reflect.apply(stage, undefined, [context]);

      if (!isObjectRecord(contribution)) {
        throw new Error(
          `Plate plugin "${plugin.name}" stage must return an object.`
        );
      }

      return applyStage(
        editor,
        plugin,
        contribution,
        context,
        isStatic || stageIndex < staticPrefixCount
          ? onSchemaFormatRead
          : undefined,
        deferDefinitionApi
      ) as P;
    });

    if (
      staticPrefixCount > 0 &&
      stageIndex + 1 === staticPrefixCount &&
      !touchedSchemaInFormat
    ) {
      STATIC_PREFIX_PLUGIN_CACHE.set(
        descriptor,
        Object.freeze({ plugin, stageCount: staticPrefixCount })
      );
    }
  }
  plugin = reapplyResolvedPluginConfigurations(editor, plugin, configurations);

  const result = Object.freeze({
    configurations: Object.freeze(configurations),
    plugin,
  });

  if (isStatic && !touchedSchemaInFormat) {
    STATIC_RESOLVED_PLUGIN_CACHE.set(descriptor, result);
  }

  return result;
};

const validatePlugin = (
  editor: Editor,
  plugin: Pick<AnyBasePlugin, 'name'>
) => {
  if (!isNominalPluginDescriptor(plugin)) {
    const api = createPluginContext(editor, DebugPlugin).api as {
      error: (message: string, code: string) => void;
    };

    api.error(
      `Invalid plugin '${
        (plugin as { name: string }).name
      }', use definePlugin.`,
      'INVALID_PLUGIN'
    );
  }
};
