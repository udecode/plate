import {
  compilePluginInput,
  type InternalCompiledPluginPublicationEntry,
  isTxOnlyMethod,
} from 'plitejs/internal';

import type {
  EditorReadMethodTree,
  EditorStateSchemaApi,
  EditorToggleBlockOptions,
  Element,
  NodeRemoveNodesOptions,
  NodeSetNodesOptions,
  RuntimePluginDefinitionInput,
  RuntimePluginReference,
} from '../../facade';
import {
  getCompiledEditorSchemaFromApi,
  isRuntimePlugin,
  schema as schemaDefinition,
  txLocate,
  locateAt,
} from '../../facade';
import type {
  AnyBasePlugin,
  BasePlugin,
  BasePluginInput,
  BasePlugins,
  Editor,
} from '../../lib';
import type {
  EditorApplicationSchema,
  EditorSchemaIdentity,
} from '../../lib/editor/editorApplicationSchema';
import type {
  BlockInsertOptions,
  BlockUpsertOptions,
} from '../../lib/editor/pluginRuntimeTypes';
import { createZustandStore } from '../../lib/libs/zustand';
import {
  createPlatePluginPortal,
  createPluginContext,
  withPluginViewStore,
} from '../../lib/plugin/createPluginContext.internal';
import {
  type ResolvedInputRule,
  readMarkInputRuleMeta,
} from '../../lib/plugins/input-rules/inputRules.internal';
import type { InputRule } from '../../lib/plugins/input-rules/types';
import { failInvariant } from '../failInvariant';
import {
  clonePlateRenderedAttributes,
  EMPTY_RENDERED_ATTRIBUTES,
  mergePlateRenderedAttributes,
} from '../mergePlateRenderedAttributes';
import {
  brandPluginDescriptor,
  freezePluginDataSnapshot,
  getPluginDescriptorMetadata,
  getPluginSourceReferences,
  getPluginSchemaFamily,
  isImmutablePluginData,
  isNominalPluginDescriptor,
  isOpaquePluginSlotKey,
  mergePlugins,
  setPluginDescriptorMetadata,
} from '../utils/mergePlugins';
import { snapshotApiValue } from '../utils/snapshotApiValue';
import {
  applyBlockInsertion,
  matchesGeneratedBlockInsertion,
} from './blockInsertion';
import type {
  CompiledPlateModel,
  PlateModelPublication,
} from './compilePlateModel';
import {
  getPlateModelPublication,
  getPlateRuntime,
  setCompiledPlatePluginCandidate,
  withCompiledPlatePluginCandidate,
} from './compilePlateModel';
import { compilePlateShortcuts } from './compilePlateShortcuts';
import { getCaretInline, selectAfterInline } from './inlineInsertion';
import { isEditOnly } from './isEditOnlyDisabled';
import { mergePluginCapabilities } from './mergePluginCapabilities';
import {
  isInnerWrapNodeChildren,
  STRUCTURAL_RULE_KEYS,
  setPlateRuntimeCandidate,
  type PlatePluginCache,
} from './plateRuntime';
import {
  clearPluginStores,
  createPluginStateSnapshot,
  createPluginStore,
  setPluginStore,
  snapshotPluginState,
} from './pluginStore';
import {
  getResolvedPluginCapabilities,
  inheritResolvedPluginCapabilities,
  reapplyResolvedPluginConfigurations,
  resolvePluginWithConfigurations,
  type ResolvedPluginCapabilityContribution,
  type ResolvedPluginConfiguration,
} from './resolvePlugin';

type PluginDescriptorSnapshotContext = Readonly<{
  name: string;
  path: readonly PropertyKey[];
}>;

const appendPluginDescriptorPath = (
  context: PluginDescriptorSnapshotContext,
  key: PropertyKey
): PluginDescriptorSnapshotContext => ({
  name: context.name,
  path: [...context.path, key],
});

const formatPluginDescriptorPath = (path: readonly PropertyKey[]) =>
  path.reduce<string>((output, key) => {
    if (typeof key === 'number') return `${output}[${key}]`;
    if (typeof key === 'symbol') return `${output}[${String(key)}]`;

    return output ? `${output}.${key}` : key;
  }, '');

const createPluginDescriptorAccessorError = (
  context: PluginDescriptorSnapshotContext
) =>
  new Error(
    `Plate plugin "${
      context.name
    }" descriptor path "${formatPluginDescriptorPath(
      context.path
    )}" must be data-only. Accessor properties are not supported.`
  );

const opaqueNativeResourceFields = new Set<PropertyKey>([
  'contributions',
  'corrections',
  'effectTypes',
  'stateFields',
]);

const isOpaquePluginDescriptorResource = (
  context: PluginDescriptorSnapshotContext
) => {
  const { path } = context;
  const key = path.at(-1);
  const parent = path.at(-2);

  if (
    typeof key === 'number' &&
    (parent === 'dependencies' || parent === 'conflicts')
  ) {
    return true;
  }

  if (
    key === 'component' &&
    (path.length === 1 || path.at(-3) === 'override')
  ) {
    return true;
  }

  if (
    parent === 'slots' &&
    isOpaquePluginSlotKey(key ?? failInvariant('Expected value to be defined'))
  ) {
    return true;
  }
  if (parent === 'mark' && key === 'leafComponent') return true;
  if (
    typeof key === 'number' &&
    path.length === 2 &&
    opaqueNativeResourceFields.has(
      parent ?? failInvariant('Expected value to be defined')
    )
  ) {
    return true;
  }

  return false;
};

type MutableDeep<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends ReadonlyArray<infer TItem>
    ? Array<MutableDeep<TItem>>
    : T extends object
      ? { -readonly [K in keyof T]: MutableDeep<T[K]> }
      : T;

type MutablePlatePluginCache = MutableDeep<
  Omit<PlatePluginCache, 'contentAttributes'>
> &
  Pick<PlatePluginCache, 'contentAttributes'>;
type MutableResolvedInputRulesMeta = {
  insertBreak: Array<Extract<ResolvedInputRule, { target: 'insertBreak' }>>;
  insertData: Array<Extract<ResolvedInputRule, { target: 'insertData' }>>;
  insertText: {
    all: Array<Extract<ResolvedInputRule, { target: 'insertText' }>>;
    byTrigger: Record<
      string,
      Array<Extract<ResolvedInputRule, { target: 'insertText' }>>
    >;
  };
  plugins: Record<string, { rules: ResolvedInputRule[] }>;
};

type ShortcutApiOwner = Readonly<{
  api: Readonly<Record<string, unknown>>;
}>;

type PlateRuntimePluginsResult = Readonly<{
  entries: readonly InternalCompiledPluginPublicationEntry[];
  resolveApiPublication: () => Readonly<{
    apiByPlugin: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
    shortcutApiByPlugin: Readonly<Record<string, ShortcutApiOwner>>;
  }>;
  updateMethods: Readonly<Record<string, readonly string[]>>;
}>;

const createMutablePlatePluginCache = (): MutablePlatePluginCache => ({
  contentAttributes: { editable: {}, readOnly: {} },
  decorate: [],
  on: {
    nodeChange: [],
    pointerSelectionEnd: [],
    textChange: [],
  },
  inject: { nodeProps: { element: [], text: [] } },
  node: {
    containerTypes: [],
    leafAttributeMarks: [],
    leafRenderers: [],
    textAttributeMarks: [],
    textRenderers: [],
  },
  slots: {
    afterContainer: [],
    afterEditable: [],
    afterNodeChildren: [],
    beforeContainer: [],
    beforeEditable: [],
    caret: [],
    wrapContent: [],
    wrapNode: [],
    wrapNodeChildren: [],
    wrapRoot: [],
  },
  rules: Object.fromEntries(
    STRUCTURAL_RULE_KEYS.map((key) => [key, []])
  ) as unknown as MutablePlatePluginCache['rules'],
  useViewElementAttributes: [],
});

const createMutableResolvedInputRulesMeta =
  (): MutableResolvedInputRulesMeta => ({
    insertBreak: [],
    insertData: [],
    insertText: { all: [], byTrigger: Object.create(null) },
    plugins: Object.create(null),
  });

const snapshotPluginDescriptorValue = (
  value: unknown,
  snapshots: WeakMap<object, unknown>,
  context: PluginDescriptorSnapshotContext,
  publishedPlugins?: ReadonlyMap<string, AnyBasePlugin>
): unknown => {
  if (!value || typeof value !== 'object') return value;
  if (isRuntimePlugin(value) && !isNominalPluginDescriptor(value)) {
    return value;
  }
  if (isOpaquePluginDescriptorResource(context)) return value;
  if (isImmutablePluginData(value)) return value;
  if (isNominalPluginDescriptor(value)) {
    const published = publishedPlugins?.get(value.name);

    if (
      published &&
      getPluginSchemaFamily(value) === getPluginSchemaFamily(published)
    ) {
      return published;
    }
  }

  const existing = snapshots.get(value);

  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const snapshot: unknown[] = [];

    snapshots.set(value, snapshot);
    snapshot.push(
      ...value.map((item, index) =>
        snapshotPluginDescriptorValue(
          item,
          snapshots,
          appendPluginDescriptorPath(context, index),
          publishedPlugins
        )
      )
    );

    return freezePluginDataSnapshot(snapshot);
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return value;

  const isPluginDescriptor = isNominalPluginDescriptor(value);
  const ownerContext = isPluginDescriptor
    ? { name: value.name, path: [] }
    : context;
  const snapshot: Record<PropertyKey, unknown> = Object.create(prototype);

  snapshots.set(value, snapshot);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, 'value')) {
      throw createPluginDescriptorAccessorError(
        appendPluginDescriptorPath(ownerContext, key)
      );
    }

    Object.defineProperty(snapshot, key, {
      enumerable: descriptor.enumerable,
      value:
        isPluginDescriptor && key === 'initialState'
          ? snapshotPluginState(descriptor.value)
          : snapshotPluginDescriptorValue(
              descriptor.value,
              snapshots,
              appendPluginDescriptorPath(ownerContext, key),
              publishedPlugins
            ),
    });
  }

  return isPluginDescriptor
    ? brandPluginDescriptor(Object.freeze(snapshot), value)
    : freezePluginDataSnapshot(snapshot);
};

/** Capture the immutable descriptor graph used by every Plate projection. */
export type PlatePluginSourceGroups = Readonly<{
  baseCore?: readonly BasePluginInput[];
  reactCore?: readonly BasePluginInput[];
  user?: readonly BasePluginInput[];
}>;

type NormalizedPlatePluginSourceGroups = Readonly<{
  baseCore: readonly AnyBasePlugin[];
  reactCore: readonly AnyBasePlugin[];
  user: readonly AnyBasePlugin[];
}>;

type PlatePluginSourceInput =
  | PlatePluginSourceGroups
  | readonly BasePluginInput[];

const isPlatePluginSourceList = (
  sources: PlatePluginSourceInput
): sources is readonly BasePluginInput[] => Array.isArray(sources);

const asAnyBasePlugin = (plugin: BasePluginInput): AnyBasePlugin => {
  if (!isNominalPluginDescriptor(plugin)) {
    throw new Error(
      `Plate plugin source "${
        (plugin as { name: string }).name
      }" must be created by a Plate plugin builder.`
    );
  }

  return plugin as unknown as AnyBasePlugin;
};

const normalizePlatePluginSourceList = (
  plugins: readonly BasePluginInput[] | undefined
) => (plugins ?? []).map(asAnyBasePlugin);

const normalizePlatePluginSources = (
  sources: PlatePluginSourceInput
): NormalizedPlatePluginSourceGroups => {
  if (isPlatePluginSourceList(sources)) {
    return {
      baseCore: [],
      reactCore: [],
      user: normalizePlatePluginSourceList(sources),
    };
  }

  return {
    baseCore: normalizePlatePluginSourceList(sources.baseCore),
    reactCore: normalizePlatePluginSourceList(sources.reactCore),
    user: normalizePlatePluginSourceList(sources.user),
  };
};

export const snapshotPlatePluginSources = (
  sources: PlatePluginSourceGroups
): NormalizedPlatePluginSourceGroups => {
  const normalized = normalizePlatePluginSources(sources);
  const snapshots = new WeakMap<object, unknown>();
  const snapshot = (plugin: AnyBasePlugin) =>
    snapshotPluginDescriptorValue(
      plugin,
      snapshots,
      { name: plugin.name, path: [] },
      undefined
    ) as AnyBasePlugin;

  return Object.freeze({
    baseCore: Object.freeze(normalized.baseCore.map(snapshot)),
    reactCore: Object.freeze(normalized.reactCore.map(snapshot)),
    user: Object.freeze(normalized.user.map(snapshot)),
  });
};

const publishPlatePluginDescriptors = (
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel
): readonly AnyBasePlugin[] => {
  const publishedByName = new Map<string, AnyBasePlugin>();

  pluginList.forEach((plugin) => {
    publishedByName.set(
      plugin.name,
      brandPluginDescriptor({} as AnyBasePlugin, plugin)
    );
  });

  const snapshots = new WeakMap<object, unknown>();

  pluginList.forEach((plugin) => {
    const published =
      publishedByName.get(plugin.name) ??
      failInvariant('Expected value to be defined');

    for (const key of Reflect.ownKeys(plugin)) {
      const descriptor = Object.getOwnPropertyDescriptor(plugin, key);

      if (!descriptor) continue;
      if (!Object.hasOwn(descriptor, 'value')) {
        throw createPluginDescriptorAccessorError({
          name: plugin.name,
          path: [key],
        });
      }

      let value: unknown;

      if (key === 'dependencies' || key === 'conflicts') {
        const references = Array.isArray(descriptor.value)
          ? descriptor.value
          : [];

        value = Object.freeze(
          references.flatMap<AnyBasePlugin['dependencies'][number]>(
            (reference: unknown) => {
              if (
                isRuntimePlugin(reference) &&
                !isNominalPluginDescriptor(reference)
              ) {
                return [reference];
              }
              if (!isNominalPluginDescriptor(reference)) return [];
              const installed = publishedByName.get(reference.name);

              if (installed) return [installed];
              throw new Error(
                `Plate plugin "${plugin.name}" lost installed dependency "${reference.name}" during publication.`
              );
            }
          )
        );
      } else if (key === 'initialState') {
        value = snapshotPluginState(descriptor.value);
      } else if (key === 'inject') {
        const inject = snapshotPluginDescriptorValue(
          descriptor.value,
          snapshots,
          { name: plugin.name, path: [key] },
          publishedByName
        ) as AnyBasePlugin['inject'];
        const propertyKey = model.byName[plugin.name]?.propertyKey;

        value =
          propertyKey &&
          inject.nodeProps &&
          inject.nodeProps.nodeKey === undefined
            ? Object.freeze({
                ...inject,
                nodeProps: Object.freeze({
                  ...inject.nodeProps,
                  nodeKey: propertyKey,
                }),
              })
            : inject;
      } else {
        value = snapshotPluginDescriptorValue(
          descriptor.value,
          snapshots,
          { name: plugin.name, path: [key] },
          publishedByName
        );
      }

      Object.defineProperty(published, key, {
        enumerable: descriptor.enumerable,
        value,
      });
    }
  });

  const publishedPluginList = pluginList.map(
    (plugin) =>
      publishedByName.get(plugin.name) ??
      failInvariant('Expected value to be defined')
  );

  publishedPluginList.forEach(Object.freeze);

  return Object.freeze(publishedPluginList);
};

/**
 * Initialize and configure the editor's plugin system. This function sets up
 * the editor's plugins, resolving core and custom plugins, and applying any
 * overrides specified in the plugins.
 */
export const resolvePlugins = (
  editor: Editor,
  sources: PlatePluginSourceInput = []
) => {
  if (getPlateModelPublication(editor)) {
    throw new Error(
      'Plate plugins are fixed after model publication. Configure plugin `initialState` before creating the editor.'
    );
  }

  clearPluginStores(editor);
  const pluginCache = createMutablePlatePluginCache();

  setPlateRuntimeCandidate(editor, {
    genericElementToggles: Object.freeze([]),
    inputRules: createMutableResolvedInputRulesMeta(),
    pluginCache,
    pluginList: [],
    plugins: Object.create(null),
    shortcutTable: [],
    shortcuts: Object.create(null),
    updateMethods: Object.freeze(Object.create(null)),
  });
  const resolvedPlugins = resolveAndSortPlugins(editor, sources);
  const snapshotState = createPluginStateSnapshot();

  resolvedPlugins.forEach((plugin) => {
    plugin.initialState = snapshotState(plugin.initialState);
  });

  applyPluginsToEditor(editor, resolvedPlugins);

  resolvePluginStores(editor);

  return editor;
};

const publishCompiledSchemaHandles = (
  model: CompiledPlateModel,
  compiledSchema: NonNullable<ReturnType<typeof getCompiledEditorSchemaFromApi>>
): CompiledPlateModel => {
  const compiledProperties = [...compiledSchema.properties.byId.values()];
  const bindings = model.bindings.map((binding) => {
    const properties = Object.freeze(
      binding.properties.map((property) => {
        const { id } = schemaDefinition.handle.property(property);
        const matches = compiledProperties.filter(
          (compiled) => compiled.owner === binding.name && compiled.id === id
        );

        if (matches.length !== 1) {
          throw new Error(
            `Plate plugin "${binding.name}" schema property "${id}" did not resolve to one compiled property.`
          );
        }
        const compiled = matches[0];
        const compiledTarget = compiled.target ?? undefined;

        if (
          JSON.stringify(property.key) === JSON.stringify(compiled.key) &&
          JSON.stringify(property.target ?? null) ===
            JSON.stringify(compiledTarget ?? null)
        ) {
          return property;
        }

        return Object.freeze({
          ...property,
          key: compiled.key,
          target: compiledTarget,
        }) as typeof property;
      })
    );
    const propertyHandles = Object.fromEntries(
      Object.entries(binding.propertyHandles).map(([localId, handle]) => {
        if (!handle) return [localId, handle];
        const exact = compiledProperties.filter(
          (property) =>
            property.owner === binding.name && property.id === handle.id
        );
        const matches =
          exact.length === 1
            ? exact
            : compiledProperties.filter(
                (property) =>
                  property.owner === binding.name &&
                  property.placement === handle.placement &&
                  (typeof property.key === 'string'
                    ? property.key === handle.key
                    : typeof handle.key !== 'string' &&
                      property.key.prefix === handle.key.prefix)
              );

        if (matches.length !== 1) {
          throw new Error(
            `Plate plugin "${binding.name}" schema property "${localId}" (${
              handle.id
            }) did not resolve to one compiled property. Compiled owner candidates: ${
              compiledProperties
                .filter((property) => property.owner === binding.name)
                .map(
                  (property) =>
                    `${property.id}:${
                      typeof property.key === 'string'
                        ? property.key
                        : `${property.key.prefix}*`
                    }`
                )
                .join(', ') || 'none'
            }.`
          );
        }

        return [
          localId,
          Object.freeze({
            id: matches[0].id,
            key: matches[0].key,
            kind: 'schema-property' as const,
            placement: matches[0].placement,
          }),
        ];
      })
    );
    const primaryPropertyHandle = binding.textPropertyId
      ? Object.values(propertyHandles).find(
          (handle) => handle?.id === binding.textPropertyId
        )
      : binding.propertyKey
        ? propertyHandles[binding.propertyKey]
        : undefined;
    const propertyKey = binding.propertyKey
      ? typeof primaryPropertyHandle?.key === 'string'
        ? primaryPropertyHandle.key
        : (() => {
            throw new Error(
              `Plate plugin "${binding.name}" primary property must compile to one exact string key.`
            );
          })()
      : null;

    return Object.freeze({
      ...binding,
      properties,
      propertyKey,
      propertyHandles: Object.freeze(propertyHandles),
      schema: Object.freeze({
        ...binding.schema,
        ...(binding.kind === 'mark'
          ? {
              key: propertyKey ?? failInvariant('Expected value to be defined'),
            }
          : {}),
        properties: Object.freeze(
          Object.fromEntries(
            Object.keys(binding.schema.properties).map((localId) => [
              localId,
              propertyHandles[localId],
            ])
          )
        ),
      }),
    });
  });
  const byName: Record<string, (typeof bindings)[number]> = Object.create(null);
  const byType: Record<string, (typeof bindings)[number]> = Object.create(null);
  const byKey: Record<string, (typeof bindings)[number]> = Object.create(null);

  for (const binding of bindings) {
    byName[binding.name] = binding;
    if (binding.elementType) byType[binding.elementType] = binding;
    if (binding.propertyKey) byKey[binding.propertyKey] = binding;
  }

  return Object.freeze({
    ...model,
    bindings: Object.freeze(bindings),
    byKey: Object.freeze(byKey),
    byName: Object.freeze(byName),
    byType: Object.freeze(byType),
  });
};

/** Compile the Plate runtime projection published by the schema plugin. */
export const createPlateModelPublication = (
  editor: Editor,
  identity: EditorSchemaIdentity | null,
  applicationSchema: EditorApplicationSchema | undefined,
  pluginInputs: readonly RuntimePluginReference[],
  model: CompiledPlateModel,
  pluginList: readonly AnyBasePlugin[],
  schemaApi: EditorStateSchemaApi,
  apiByPlugin: Readonly<
    Record<string, Readonly<Record<string, unknown>> | undefined>
  >,
  shortcutApiByPlugin: Readonly<Record<string, ShortcutApiOwner | undefined>>,
  updateMethods: Readonly<Record<string, readonly string[] | undefined>>
): PlateModelPublication => {
  const compiledSchema = getCompiledEditorSchemaFromApi(schemaApi);

  if (!compiledSchema) {
    throw new Error('Plate model publication requires a compiled schema.');
  }
  const publishedModel = publishCompiledSchemaHandles(model, compiledSchema);
  const publishedPluginList = publishPlatePluginDescriptors(
    pluginList,
    publishedModel
  );
  const genericElementToggles = Object.freeze(
    publishedPluginList.flatMap((plugin) => {
      const elementType = publishedModel.byName[plugin.name]?.elementType;

      return elementType &&
        !updateMethods[plugin.name]?.includes('toggle') &&
        isGenericElementToggleEligible(compiledSchema, elementType)
        ? [plugin.name]
        : [];
    })
  );
  const publishedUpdateMethods = Object.freeze(
    Object.fromEntries(
      publishedPluginList.map((plugin) => {
        const methods = new Set(updateMethods[plugin.name]);
        const elementType = publishedModel.byName[plugin.name]?.elementType;

        if (
          elementType &&
          isGenericElementToggleEligible(compiledSchema, elementType)
        ) {
          methods.add('toggle');
        }

        return [plugin.name, Object.freeze([...methods])] as const;
      })
    )
  );
  const plugins: Record<string, AnyBasePlugin> = Object.create(null);

  publishedPluginList.forEach((plugin) => {
    plugins[plugin.name] = plugin;
  });

  const leafAttributeMarks: string[] = [];
  const leafRenderers: string[] = [];
  const textAttributeMarks: string[] = [];
  const textRenderers: string[] = [];
  publishedModel.bindings.forEach((binding) => {
    const plugin = plugins[binding.name];

    if (binding.kind === 'none' || !plugin) return;
    if (binding.kind !== 'mark') return;
    if (binding.markPlacement === 'leaf' || plugin.render.mark?.leafComponent) {
      leafRenderers.push(binding.name);
    }
    if (binding.markPlacement === 'text') {
      textRenderers.push(binding.name);
    }
    if (plugin.render.mark?.leafAttributes) {
      leafAttributeMarks.push(binding.name);
    }
    if (plugin.render.mark?.textAttributes) {
      textAttributeMarks.push(binding.name);
    }
  });

  const blockTypes = compiledSchema.elements.groups.get('block');
  const containerTypes = publishedModel.bindings.flatMap((binding) => {
    if (binding.kind !== 'element' || !blockTypes) return [];

    const childTypes = compiledSchema.elements.byType.get(
      binding.elementType ?? failInvariant('Expected value to be defined')
    )?.content?.allowedElementTypes;

    if (!childTypes) return [];

    for (const childType of childTypes) {
      if (blockTypes.has(childType)) {
        return [
          binding.elementType ?? failInvariant('Expected value to be defined'),
        ];
      }
    }

    return [];
  });
  const pluginCache = createMutablePlatePluginCache();
  const innerWrapNodeChildren: string[] = [];

  let contentAttributes = EMPTY_RENDERED_ATTRIBUTES;
  let readOnlyContentAttributes = EMPTY_RENDERED_ATTRIBUTES;

  pluginCache.node.containerTypes.push(...containerTypes);
  pluginCache.node.leafAttributeMarks.push(...leafAttributeMarks);
  pluginCache.node.leafRenderers.push(...leafRenderers);
  pluginCache.node.textAttributeMarks.push(...textAttributeMarks);
  pluginCache.node.textRenderers.push(...textRenderers);

  publishedPluginList.forEach((plugin) => {
    if (plugin.render.contentAttributes != null) {
      if (
        typeof plugin.render.contentAttributes !== 'object' ||
        Array.isArray(plugin.render.contentAttributes)
      ) {
        throw new Error(
          'Content attributes must be a static attribute object.'
        );
      }
      for (const name of Object.keys(plugin.render.contentAttributes)) {
        if (
          name === 'placeholder' ||
          name === 'data-editor' ||
          name === 'data-editor-node' ||
          name === 'data-editor-root' ||
          name === 'data-editor-viewport-selection' ||
          name === 'data-readonly' ||
          name === 'aria-disabled' ||
          name === 'aria-multiline' ||
          name === 'aria-readonly'
        ) {
          throw new Error(
            `Content attribute "${name}" is reserved by the editor.`
          );
        }
      }
      const attributes = clonePlateRenderedAttributes(
        plugin.render.contentAttributes
      );
      contentAttributes = mergePlateRenderedAttributes(
        contentAttributes,
        attributes
      );
      if (!isEditOnly(true, plugin, 'render')) {
        readOnlyContentAttributes = mergePlateRenderedAttributes(
          readOnlyContentAttributes,
          attributes
        );
      }
    }
    if (plugin.inject.nodeProps) {
      if (!plugin.inject.isLeaf) {
        pluginCache.inject.nodeProps.element.push(plugin.name);
      }
      if (
        !plugin.inject.isBlock &&
        !plugin.inject.isElement &&
        plugin.targetPlugins.length === 0
      ) {
        pluginCache.inject.nodeProps.text.push(plugin.name);
      }
    }
    if (plugin.slots.wrapContent) {
      pluginCache.slots.wrapContent.push(plugin.name);
    }
    if (plugin.slots.wrapNode) {
      pluginCache.slots.wrapNode.push(plugin.name);
    }
    if (plugin.slots.wrapRoot) {
      pluginCache.slots.wrapRoot.push(plugin.name);
    }
    if (plugin.slots.afterContainer) {
      pluginCache.slots.afterContainer.push(plugin.name);
    }
    if (plugin.slots.afterEditable) {
      pluginCache.slots.afterEditable.push(plugin.name);
    }
    if (plugin.slots.beforeContainer) {
      pluginCache.slots.beforeContainer.push(plugin.name);
    }
    if (plugin.slots.beforeEditable) {
      pluginCache.slots.beforeEditable.push(plugin.name);
    }
    if (plugin.slots.caret) {
      pluginCache.slots.caret.push(plugin.name);
    }
    if (plugin.slots.wrapNodeChildren) {
      if (isInnerWrapNodeChildren(plugin.slots.wrapNodeChildren)) {
        innerWrapNodeChildren.push(plugin.name);
      } else {
        pluginCache.slots.wrapNodeChildren.push(plugin.name);
      }
    }
    if (plugin.slots.afterNodeChildren) {
      pluginCache.slots.afterNodeChildren.push(plugin.name);
    }
    for (const key of STRUCTURAL_RULE_KEYS) {
      const [family, action] = key.split('.') as [
        keyof typeof plugin.rules,
        string,
      ];
      const familyRules = plugin.rules[family] as
        | Record<string, unknown>
        | undefined;

      if (typeof familyRules?.[action] === 'function') {
        pluginCache.rules[key].push(plugin.name);
      }
    }
    assertEmptyLineEndExitOwned(
      compiledSchema,
      plugin,
      publishedModel.byName[plugin.name]?.elementType
    );
    if (plugin.decorate) pluginCache.decorate.push(plugin.name);
    if (plugin.render.useViewElementAttributes) {
      pluginCache.useViewElementAttributes.push(plugin.name);
    }
    if (plugin.on?.nodeChange) {
      pluginCache.on.nodeChange.push(plugin.name);
    }
    if (plugin.on?.pointerSelectionEnd) {
      pluginCache.on.pointerSelectionEnd.push(plugin.name);
    }
    if (plugin.on?.textChange) {
      pluginCache.on.textChange.push(plugin.name);
    }
  });

  const freezeList = <T>(value: T[]) => Object.freeze(value);
  const publishedPluginCache: PlatePluginCache = Object.freeze({
    contentAttributes: Object.freeze({
      editable: snapshotApiValue(contentAttributes),
      readOnly: snapshotApiValue(readOnlyContentAttributes),
    }),
    decorate: freezeList(pluginCache.decorate),
    on: Object.freeze({
      nodeChange: freezeList(pluginCache.on.nodeChange),
      pointerSelectionEnd: freezeList(pluginCache.on.pointerSelectionEnd),
      textChange: freezeList(pluginCache.on.textChange),
    }),
    inject: Object.freeze({
      nodeProps: Object.freeze({
        element: freezeList(pluginCache.inject.nodeProps.element),
        text: freezeList(pluginCache.inject.nodeProps.text),
      }),
    }),
    node: Object.freeze({
      containerTypes: freezeList(containerTypes),
      leafAttributeMarks: freezeList(leafAttributeMarks),
      leafRenderers: freezeList(leafRenderers),
      textAttributeMarks: freezeList(textAttributeMarks),
      textRenderers: freezeList(textRenderers),
    }),
    slots: Object.freeze({
      afterContainer: freezeList(pluginCache.slots.afterContainer),
      afterEditable: freezeList(pluginCache.slots.afterEditable),
      afterNodeChildren: freezeList(pluginCache.slots.afterNodeChildren),
      beforeContainer: freezeList(pluginCache.slots.beforeContainer),
      beforeEditable: freezeList(pluginCache.slots.beforeEditable),
      caret: freezeList(pluginCache.slots.caret),
      wrapContent: freezeList(pluginCache.slots.wrapContent),
      wrapNode: freezeList(pluginCache.slots.wrapNode),
      wrapNodeChildren: freezeList([
        ...innerWrapNodeChildren,
        ...pluginCache.slots.wrapNodeChildren,
      ]),
      wrapRoot: freezeList(pluginCache.slots.wrapRoot),
    }),
    rules: Object.freeze(
      Object.fromEntries(
        STRUCTURAL_RULE_KEYS.map((key) => [
          key,
          freezeList(pluginCache.rules[key]),
        ])
      )
    ) as PlatePluginCache['rules'],
    useViewElementAttributes: freezeList(pluginCache.useViewElementAttributes),
  });
  const shortcutRuntime = snapshotApiValue(
    createPluginShortcuts(
      publishedPluginList,
      shortcutApiByPlugin,
      publishedUpdateMethods
    )
  );

  return Object.freeze({
    apiByPlugin,
    applicationSchema,
    genericElementToggles,
    identity,
    inputRules: snapshotApiValue(createPluginInputRules(publishedPluginList)),
    model: publishedModel,
    pluginCache: publishedPluginCache,
    pluginInputs,
    pluginList: Object.freeze(publishedPluginList),
    plugins: Object.freeze(plugins),
    shortcutTable: shortcutRuntime.shortcutTable,
    shortcuts: shortcutRuntime.shortcuts,
    updateMethods,
  });
};

const assertEmptyLineEndExitOwned = (
  schema: NonNullable<ReturnType<typeof getCompiledEditorSchemaFromApi>>,
  plugin: AnyBasePlugin,
  elementType: string | null | undefined
) => {
  const action = plugin.rules.break?.emptyLineEnd;

  if (action !== 'exit' && action !== 'deleteExit') return;
  if (
    !elementType ||
    !schema.elements.groups.get('textBlock')?.has(elementType)
  ) {
    return;
  }

  const { behavior } =
    schema.elements.byType.get(elementType) ??
    failInvariant('Expected value to be defined');

  if (behavior.ownsExit) return;

  throw new Error(
    `Plugin "${plugin.name}" exits on break.emptyLineEnd, but its text block "${elementType}" does not declare ownsExit. Add \`ownsExit: true\` to its schema element, and regenerate any generated schema contract that predates it.`
  );
};

const isGenericElementToggleEligible = (
  schema: NonNullable<ReturnType<typeof getCompiledEditorSchemaFromApi>>,
  elementType: string
) => {
  if (!schema.elements.groups.get('textBlock')?.has(elementType)) return false;
  if (!schema.primaryRoot.content.allowedElementTypes.has(elementType)) {
    return false;
  }
  const element = schema.elements.byType.get(elementType);

  return (
    !!element &&
    [...element.construction.propertyIds].every(
      (propertyId) =>
        schema.properties.byId.get(propertyId)?.descriptor.required !== true
    )
  );
};

const resolvePluginStores = (editor: Editor) => {
  getPlateRuntime(editor).pluginList.forEach((plugin) => {
    const base = createZustandStore(snapshotPluginState(plugin.initialState), {
      mutative: true,
      name: plugin.name,
    });
    const store = createPluginStore(editor, plugin, base, plugin.selectors);

    setPluginStore(editor, plugin, store);
  });
};

const inspectPluginUpdateMethods = (
  editor: Editor,
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel
) => {
  const probe: unknown = new Proxy(() => probe, {
    apply: () => probe,
    get: () => probe,
  });
  const updateMethods: Record<string, readonly string[]> = Object.create(null);

  pluginList.forEach((plugin) => {
    const binding = model.byName[plugin.name];
    const names = new Set<string>([
      ...(binding?.elementType ? ['insert', 'remove', 'set'] : []),
      ...(binding?.kind === 'mark' ? ['clear', 'set', 'toggle'] : []),
    ]);

    if (typeof plugin.update !== 'function') {
      if (names.size > 0) {
        updateMethods[plugin.name] = Object.freeze([...names]);
      }

      return;
    }

    let group: object;

    try {
      group = Reflect.apply(plugin.update, undefined, [
        Object.assign(Object.create(createPluginContext(editor, plugin)), {
          context: probe,
          tx: probe,
        }),
      ]) as object;
    } catch (error) {
      throw new Error(
        `Plate update namespace "${plugin.name}" could not be inspected. Update factories must construct commands without executing document work.`,
        { cause: error }
      );
    }

    Object.entries(group).forEach(([name, value]) => {
      if (typeof value === 'function' && !isTxOnlyMethod(value)) {
        names.add(name);
      }
    });
    updateMethods[plugin.name] = Object.freeze([...names]);
  });

  return Object.freeze(updateMethods);
};

const lifecycleKeys = ['commit', 'transactionChange'] as const;

const isApiRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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

const createPluginLifecycleHandlers = (
  editor: Editor,
  plugin: AnyBasePlugin
) => {
  const handlers: Record<string, (context: object) => unknown> =
    Object.create(null);

  lifecycleKeys.forEach((name) => {
    const handler = plugin.on?.[name];

    if (typeof handler !== 'function') return;

    handlers[name] = (context) =>
      Reflect.apply(handler, undefined, [
        Object.assign(
          Object.create(createPluginContext(editor, plugin)),
          context
        ),
      ]);
  });

  return handlers;
};

/**
 * Lower every resolved Plate plugin to exactly one native Plite plugin.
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

  pluginList.forEach((plugin) => {
    if (plugin.api !== undefined && !isApiRecord(plugin.api)) {
      throw new Error(
        `Plate plugin "${plugin.name}" API must resolve to an object before lowering.`
      );
    }
    const authoredApi = plugin.api ?? {};
    const frozenPluginApi = snapshotApiValue(authoredApi, apiSnapshots);
    const capabilities = getResolvedPluginCapabilities(plugin);
    const apiContributions = capabilities.api;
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
    const on = createPluginLifecycleHandlers(editor, plugin);
    const pluginContext = createPluginContext(editor, plugin);
    const stateFields = plugin.stateFields ?? [];
    const effectTypes = plugin.effectTypes ?? [];
    const binding = model.byName[plugin.name];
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
    const definition: RuntimePluginDefinitionInput<Editor> = {
      ...(plugin.enabled === false ? { enabled: false } : {}),
      ...(dependencies.length > 0 ? { dependencies: runtimeDependencies } : {}),
      ...(conflicts.length > 0 ? { conflicts: runtimeConflicts } : {}),
      ...(exposesApi
        ? {
            api: (context) => {
              let resolvedApi: Record<PropertyKey, unknown> = {};

              if (apiContributions.length === 0) {
                resolvedApi = mergePluginCapabilities(
                  { kind: 'api', owner: plugin.name },
                  resolvedApi,
                  frozenPluginApi
                ) as Record<PropertyKey, unknown>;
              } else {
                for (const contribution of apiContributions) {
                  const value =
                    contribution.kind === 'definition'
                      ? context.editor === editor
                        ? contribution.value
                        : Reflect.apply(contribution.factory, undefined, [
                            Object.create(
                              withPluginViewStore(
                                createPluginContext(
                                  context.editor as Editor,
                                  plugin
                                ),
                                context.editor as Editor,
                                plugin
                              ),
                              {
                                api: { value: snapshotApiValue(resolvedApi) },
                              }
                            ),
                          ])
                      : Reflect.apply(contribution.factory, undefined, [
                          context,
                        ]);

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
              }

              return snapshotApiValue(resolvedApi, apiSnapshots);
            },
          }
        : {}),
      ...(markKey ||
      capabilities.read.length > 0 ||
      typeof plugin.read === 'function'
        ? {
            read: (context) => {
              const authoredRead =
                capabilities.read.length > 0
                  ? resolvePluginCapability(
                      plugin.name,
                      'read',
                      pluginContext,
                      capabilities.read,
                      context
                    )
                  : typeof plugin.read === 'function'
                    ? Reflect.apply(plugin.read, undefined, [
                        Object.assign(Object.create(pluginContext), context),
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

                  return markIsBoolean
                    ? current === true
                    : current !== undefined;
                },
                value: () => context.state.marks()?.[markKey],
              };

              return mergePluginCapabilities(
                { kind: 'read', owner: plugin.name },
                defaultRead,
                authoredRead
              ) as EditorReadMethodTree;
            },
          }
        : {}),
      ...(elementType ||
      markKey ||
      capabilities.update.length > 0 ||
      typeof plugin.update === 'function'
        ? {
            update: (context) => {
              const authoredSource =
                capabilities.update.length > 0
                  ? resolvePluginCapability(
                      plugin.name,
                      'update',
                      pluginContext,
                      capabilities.update,
                      context
                    )
                  : typeof plugin.update === 'function'
                    ? Reflect.apply(plugin.update, undefined, [
                        Object.assign(Object.create(pluginContext), context),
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
                  editor
                )?.genericElementToggles.includes(plugin.name) === true;

              const applyGeneratedInsert = (
                mode: 'insert' | 'upsert',
                properties: Readonly<Record<string, unknown>> = {},
                insertOptions: BlockInsertOptions | BlockUpsertOptions = {}
              ) => {
                if (
                  !context.tx.selection() &&
                  insertOptions.after === undefined &&
                  insertOptions.before === undefined &&
                  !('at' in insertOptions && insertOptions.at !== undefined)
                ) {
                  return isBlockElement ? false : undefined;
                }

                const element = context.tx.schema.create(
                  elementType ?? failInvariant('Expected value to be defined'),
                  properties
                );

                if (!context.tx.schema.isBlock(element)) {
                  context.tx.nodes.insert(element, insertOptions as never);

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
                  editor,
                  insert: (blockOptions) =>
                    context.tx.blocks.insert(element, blockOptions) !==
                    undefined,
                  matches: (source) =>
                    matchesGeneratedBlockInsertion({
                      editor,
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
      editor,
      sources: sourceReferences,
    });

    entries.push(entry);
    fallbackApiByPlugin.set(plugin.name, frozenPluginApi);
  });
  const updateMethods = inspectPluginUpdateMethods(editor, pluginList, model);

  return Object.freeze({
    entries: Object.freeze(entries),
    resolveApiPublication: () => {
      const apiByPlugin: Record<
        string,
        Readonly<Record<string, unknown>>
      > = Object.create(null);
      const shortcutApiByPlugin: Record<string, ShortcutApiOwner> =
        Object.create(null);

      pluginList.forEach((plugin) => {
        const candidate = Reflect.get(editor.api, plugin.name);
        const api = isApiRecord(candidate)
          ? candidate
          : (fallbackApiByPlugin.get(plugin.name) ??
            failInvariant('Expected value to be defined'));

        apiByPlugin[plugin.name] = api;
        shortcutApiByPlugin[plugin.name] = Object.freeze({ api });
      });

      return Object.freeze({
        apiByPlugin: Object.freeze(apiByPlugin),
        shortcutApiByPlugin: Object.freeze(shortcutApiByPlugin),
      });
    },
    updateMethods,
  });
};

const createPluginShortcuts = (
  pluginList: readonly AnyBasePlugin[],
  shortcutApiByPlugin?: Readonly<Record<string, ShortcutApiOwner | undefined>>,
  updateMethods?: Readonly<Record<string, readonly string[] | undefined>>
) => {
  const shortcuts = Object.create(null) as Record<
    string,
    BasePlugin['shortcuts'][string]
  >;
  const compilerInputs: Array<{
    declarationIndex: number;
    id: string;
    pluginIndex: number;
    shortcut: NonNullable<BasePlugin['shortcuts'][string]>;
  }> = [];

  pluginList.forEach((plugin, pluginIndex) => {
    Object.entries(plugin.shortcuts).forEach(
      ([originalKey, hotkey], declarationIndex) => {
        const namespacedKey = `${plugin.name}.${originalKey}`;

        if (hotkey === null) {
          delete shortcuts[namespacedKey];
        } else if (hotkey && typeof hotkey === 'object') {
          const { handler: declaredHandler, target, ...options } = hotkey;
          const unknownField = Object.entries(options).find(
            ([field, value]) =>
              value !== undefined && field !== 'keys' && field !== 'priority'
          )?.[0];
          let handler = declaredHandler;

          if (unknownField) {
            throw new TypeError(
              `Plate shortcut "${namespacedKey}" has unknown field \`${unknownField}\`. A shortcut takes \`keys\`, \`priority\`, and a \`handler\` or a \`target\`.`
            );
          }
          if (handler && target !== undefined) {
            throw new Error(
              `Plate shortcut "${namespacedKey}" cannot define \`target\` together with a custom handler.`
            );
          }

          if (!handler && updateMethods) {
            if (
              target !== undefined &&
              target !== 'api' &&
              target !== 'update'
            ) {
              throw new Error(
                `Plate shortcut "${namespacedKey}" target must be "update" or "api".`
              );
            }
            const hasUpdate =
              updateMethods[plugin.name]?.includes(originalKey) === true;
            const apiScopes = shortcutApiByPlugin?.[plugin.name];
            const apiOwner = apiScopes?.api;
            const apiCommand = apiOwner?.[originalKey];
            const hasApi = typeof apiCommand === 'function';
            const route = (() => {
              if (target === 'update') {
                if (!hasUpdate) {
                  throw new Error(
                    `Plate shortcut "${namespacedKey}" targets missing update command "${plugin.name}.${originalKey}".`
                  );
                }

                return 'update';
              }
              if (target === 'api') {
                if (!hasApi) {
                  throw new Error(
                    `Plate shortcut "${namespacedKey}" targets missing API command "${plugin.name}.${originalKey}".`
                  );
                }

                return 'api';
              }
              if (hasUpdate && hasApi) {
                throw new Error(
                  `Plate shortcut "${namespacedKey}" matches both update and API commands. Set target to "update" or "api".`
                );
              }
              if (hasUpdate) return 'update';
              if (hasApi) return 'api';

              throw new Error(
                `Plate shortcut "${namespacedKey}" does not match a public update or API command. Add a custom handler or define the command.`
              );
            })();

            if (route === 'update') {
              handler = ({ editor: commandEditor }) => {
                const updateGroup = (
                  commandEditor.update as unknown as Record<string, unknown>
                )[plugin.name];
                const command =
                  updateGroup &&
                  (typeof updateGroup === 'object' ||
                    typeof updateGroup === 'function')
                    ? (updateGroup as Record<string, unknown>)[originalKey]
                    : undefined;

                if (typeof command !== 'function') {
                  throw new Error(
                    `Plate shortcut "${namespacedKey}" lost its compiled update command.`
                  );
                }

                const result = Reflect.apply(command, updateGroup, []);

                return result === false ? false : undefined;
              };
            } else {
              handler = ({ editor: commandEditor }) => {
                const commandApi = Reflect.get(commandEditor.api, plugin.name);
                const command = isApiRecord(commandApi)
                  ? commandApi[originalKey]
                  : undefined;

                if (typeof command !== 'function') {
                  throw new Error(
                    `Plate shortcut "${namespacedKey}" lost its compiled API command.`
                  );
                }

                return Reflect.apply(command, commandApi, []);
              };
            }
          }

          const priority = options.priority ?? 0;
          const resolvedHotkey = handler
            ? { ...options, handler, priority }
            : { ...options, priority };

          shortcuts[namespacedKey] = resolvedHotkey;
          compilerInputs.push({
            declarationIndex,
            id: namespacedKey,
            pluginIndex,
            shortcut: resolvedHotkey,
          });
        }
      }
    );
  });

  return {
    shortcutTable: compilePlateShortcuts(compilerInputs),
    shortcuts,
  };
};

const createPluginInputRules = (pluginList: readonly AnyBasePlugin[]) => {
  const resolvedMeta = createMutableResolvedInputRulesMeta();

  pluginList.forEach((plugin, pluginIndex) => {
    const definitionRules = plugin.inputRules ?? [];
    const ruleDefinitions = definitionRules as InputRule[];

    resolvedMeta.plugins[plugin.name] = {
      rules: [],
    };

    ruleDefinitions.forEach((definition, ruleIndex) => {
      if (!definition) return;

      const markMeta = readMarkInputRuleMeta(definition);
      const mergedRule = mergePlugins(
        {},
        definition
      ) as unknown as ResolvedInputRule;
      const resolvedRule = {
        ...mergedRule,
        ...(markMeta ? { markMeta } : {}),
        id: `${plugin.name}.${ruleIndex}`,
        pluginIndex,
        plugin,
        priority: mergedRule.priority ?? 0,
        ruleIndex,
      };

      resolvedMeta.plugins[plugin.name].rules.push(resolvedRule);

      if (resolvedRule.target === 'insertText') {
        const triggers = Array.isArray(resolvedRule.trigger)
          ? [...resolvedRule.trigger]
          : [resolvedRule.trigger];

        resolvedMeta.insertText.all.push(resolvedRule);
        triggers.forEach((trigger) => {
          if (!resolvedMeta.insertText.byTrigger[trigger]) {
            resolvedMeta.insertText.byTrigger[trigger] = [];
          }

          resolvedMeta.insertText.byTrigger[trigger].push(resolvedRule);
        });
      } else if (resolvedRule.target === 'insertBreak') {
        resolvedMeta.insertBreak.push(resolvedRule);
      } else if (resolvedRule.target === 'insertData') {
        resolvedMeta.insertData.push(resolvedRule);
      }
    });
  });

  const sortRules = (a: ResolvedInputRule, b: ResolvedInputRule) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (a.pluginIndex !== b.pluginIndex) return a.pluginIndex - b.pluginIndex;

    return a.ruleIndex - b.ruleIndex;
  };

  resolvedMeta.insertBreak.sort(sortRules);
  resolvedMeta.insertData.sort(sortRules);
  resolvedMeta.insertText.all.sort(sortRules);
  Object.values(resolvedMeta.insertText.byTrigger).forEach((rules) => {
    rules.sort(sortRules);
  });

  return resolvedMeta;
};

type PluginRootRole = 'baseCore' | 'reactCore' | 'user';

type PluginRootOrigin = Readonly<{
  descriptor: AnyBasePlugin;
  path: string;
  role: PluginRootRole;
  sourceIndex: number;
}>;

type PluginRelationship = Readonly<{
  ownerName: string;
  path: string;
  targetName: string;
}>;

type PluginGraphNode = {
  baseResolved?: AnyBasePlugin;
  configurations: readonly ResolvedPluginConfiguration[];
  dependencyEdges: PluginRelationship[];
  descriptor: AnyBasePlugin;
  expanded: boolean;
  origin: PluginRootOrigin | Readonly<{ path: string; sourceIndex: number }>;
  resolved?: AnyBasePlugin;
};

const rootRolePrecedence: Readonly<Record<PluginRootRole, number>> = {
  baseCore: 1,
  reactCore: 2,
  user: 3,
};

const getPluginDependencies = (plugin: AnyBasePlugin): readonly unknown[] => {
  const value = plugin.dependencies;

  return Array.isArray(value) ? value : [];
};

const assertPluginReference = (
  reference: unknown,
  ownerName: string,
  path: string
): AnyBasePlugin => {
  if (!isNominalPluginDescriptor(reference)) {
    throw new Error(
      `Plate plugin "${ownerName}" has an invalid dependency at "${path}". Pass a plugin descriptor, not its name.`
    );
  }
  if (!reference.name) {
    throw new Error(
      `Plate plugin "${ownerName}" has an empty dependency name at "${path}".`
    );
  }

  return reference as AnyBasePlugin;
};

const assertStaticPluginTopology = (
  source: AnyBasePlugin,
  resolved: AnyBasePlugin
) => {
  if (resolved.name !== source.name) {
    throw new Error(
      `Plate plugin "${source.name}" cannot change its name while being configured.`
    );
  }

  const declared = getPluginDependencies(source);
  const configured = getPluginDependencies(resolved);

  if (
    declared.length !== configured.length ||
    declared.some((plugin, index) => plugin !== configured[index])
  ) {
    throw new Error(
      `Plate plugin "${source.name}" cannot change dependencies through configure or extend. Declare dependencies at plugin creation.`
    );
  }
};

export const collectPlatePluginSourceCandidates = (
  sourceInput: PlatePluginSourceInput
) => {
  const sources = normalizePlatePluginSources(sourceInput);
  const candidates: AnyBasePlugin[] = [];
  const visited = new WeakSet<object>();
  const queue: unknown[] = [
    ...sources.baseCore,
    ...sources.reactCore,
    ...sources.user,
  ];

  for (const candidate of queue) {
    if (!candidate || typeof candidate !== 'object' || visited.has(candidate)) {
      continue;
    }
    visited.add(candidate);
    if (!isNominalPluginDescriptor(candidate)) continue;

    const plugin = candidate as AnyBasePlugin;

    candidates.push(plugin);
    queue.push(...getPluginDependencies(plugin));
  }

  return candidates;
};

const getPresentNames = (
  nodes: ReadonlyMap<string, PluginGraphNode>,
  rootOriginsByName: ReadonlyMap<string, readonly PluginRootOrigin[]>
) => {
  const present = new Set<string>();
  const queue = [...rootOriginsByName.keys()];

  for (const name of queue) {
    if (present.has(name)) continue;
    present.add(name);
    const owner = nodes.get(name);

    if (!owner?.resolved || owner.resolved.enabled === false) continue;

    for (const edge of owner.dependencyEdges) {
      if (!present.has(edge.targetName)) queue.push(edge.targetName);
    }
  }

  return present;
};

const weakPluginOverrideForbiddenKeys = new Set<PropertyKey>([
  'activate',
  'api',
  'dataTransferFormats',
  'formats',
  'commands',
  'conflicts',
  'configure',
  'contributions',
  'corrections',
  'dependencies',
  'effectTypes',
  'extend',
  'name',
  'override',
  'read',
  'readMiddleware',
  'schema',
  'stateFields',
  'update',
  'validate',
]);

const assertWeakPluginOverride = (
  contributorName: string,
  targetName: string,
  value: unknown
): Record<PropertyKey, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(
      `Plate plugin "${contributorName}" weak override for "${targetName}" must be an object.`
    );
  }

  for (const key of Reflect.ownKeys(value)) {
    if (weakPluginOverrideForbiddenKeys.has(key)) {
      throw new Error(
        `Plate plugin "${contributorName}" weak override for "${targetName}" cannot define "${String(
          key
        )}". Weak overrides cannot mutate plugin identity, topology, or authoring state.`
      );
    }
  }
  if (
    Object.hasOwn(value, 'enabled') &&
    typeof Reflect.get(value, 'enabled') !== 'boolean'
  ) {
    throw new Error(
      `Plate plugin "${contributorName}" weak override for "${targetName}" must define "enabled" as a boolean.`
    );
  }

  return value as Record<PropertyKey, unknown>;
};

const getWeakOverrideGraphSignature = (
  nodes: ReadonlyMap<string, PluginGraphNode>,
  present: ReadonlySet<string>
) =>
  [...nodes.entries()]
    .map(([name, node]) => {
      const plugin = node.resolved;

      return `${name}:${present.has(name) ? 1 : 0}:${
        plugin?.enabled === false ? 0 : 1
      }`;
    })
    .join('|');

const applyWeakPluginOverrides = (
  editor: Editor,
  nodes: ReadonlyMap<string, PluginGraphNode>,
  rootOriginsByName: ReadonlyMap<string, readonly PluginRootOrigin[]>
) => {
  let present = getPresentNames(nodes, rootOriginsByName);
  let signature = getWeakOverrideGraphSignature(nodes, present);
  const seen = new Set([signature]);
  const maxPasses = Math.max(4, nodes.size * 4);

  for (let pass = 0; pass < maxPasses; pass++) {
    const patchesByTarget = new Map<string, Record<PropertyKey, unknown>>();
    const contributors = [...nodes.values()]
      .filter(
        (
          node
        ): node is PluginGraphNode & {
          resolved: AnyBasePlugin;
        } =>
          !!node.resolved &&
          present.has(node.resolved.name) &&
          node.resolved.enabled !== false
      )
      // Merge later sources first so earlier application order remains
      // authoritative for overlapping weak fields.
      .sort((a, b) => b.origin.sourceIndex - a.origin.sourceIndex);

    for (const contributor of contributors) {
      const overrides = contributor.resolved.override;

      if (!overrides) continue;

      for (const targetName of Object.keys(overrides)) {
        if (targetName === contributor.resolved.name) {
          throw new Error(
            `Plate plugin "${contributor.resolved.name}" cannot weakly override itself. Configure the descriptor directly.`
          );
        }
        if (!present.has(targetName)) continue;
        const patch = assertWeakPluginOverride(
          contributor.resolved.name,
          targetName,
          overrides[targetName]
        );

        const previous = patchesByTarget.get(targetName);

        patchesByTarget.set(
          targetName,
          previous ? mergePlugins(previous, patch) : mergePlugins({}, patch)
        );
      }
    }

    nodes.forEach((node, name) => {
      if (!node.baseResolved) return;
      const patch = patchesByTarget.get(name);

      if (!patch) {
        node.resolved = node.baseResolved;
        return;
      }

      const patched = inheritResolvedPluginCapabilities(
        node.baseResolved,
        mergePlugins(node.baseResolved, patch)
      );

      node.resolved = reapplyResolvedPluginConfigurations(
        editor,
        patched,
        node.configurations
      );
      assertStaticPluginTopology(node.descriptor, node.resolved);
    });

    const nextPresent = getPresentNames(nodes, rootOriginsByName);
    const nextSignature = getWeakOverrideGraphSignature(nodes, nextPresent);

    if (nextSignature === signature) return;
    if (seen.has(nextSignature)) {
      throw new Error(
        'Plate weak plugin overrides contain cyclic enablement. Configure one target descriptor directly.'
      );
    }

    seen.add(nextSignature);
    present = nextPresent;
    signature = nextSignature;
  }

  throw new Error(
    'Plate weak plugin overrides did not reach a stable enablement graph.'
  );
};

const REQUIRED_CORE_PLUGIN_NAMES = new Set<string>([
  'debug',
  'html',
  'override',
  'inputRules',
]);

const resolveAndSortPluginsCandidate = (
  editor: Editor,
  sourceInput: PlatePluginSourceInput
): BasePlugins => {
  const sources = normalizePlatePluginSources(sourceInput);
  const sourceIndexByDescriptor = new WeakMap<object, number>();
  const indexed = new WeakSet<object>();
  let nextSourceIndex = 0;
  const takeSourceIndex = () => {
    const sourceIndex = nextSourceIndex;

    nextSourceIndex += 1;
    return sourceIndex;
  };
  const indexDescriptor = (value: unknown) => {
    if (!value || typeof value !== 'object' || indexed.has(value)) return;

    indexed.add(value);
    sourceIndexByDescriptor.set(value, takeSourceIndex());
    if (!isNominalPluginDescriptor(value)) return;

    const plugin = value as AnyBasePlugin;

    getPluginDependencies(plugin).forEach(indexDescriptor);
  };
  const rootOriginsByName = new Map<string, PluginRootOrigin[]>();
  const addRoot = (
    descriptor: AnyBasePlugin,
    role: PluginRootRole,
    path: string
  ) => {
    if (!isNominalPluginDescriptor(descriptor) || !descriptor.name) {
      throw new Error(`Plate plugin at "${path}" must have a non-empty name.`);
    }

    const origins = rootOriginsByName.get(descriptor.name) ?? [];
    const existingIndex = origins.findIndex(
      (origin) => origin.role === role && origin.descriptor === descriptor
    );

    if (existingIndex !== -1) {
      origins.splice(existingIndex, 1);
    }

    origins.push({
      descriptor,
      path,
      role,
      sourceIndex:
        sourceIndexByDescriptor.get(descriptor) ??
        failInvariant('Expected value to be defined'),
    });
    rootOriginsByName.set(descriptor.name, origins);
  };
  const indexRoots = (
    plugins: readonly AnyBasePlugin[],
    role: PluginRootRole
  ) => {
    plugins.forEach((plugin, index) => {
      indexDescriptor(plugin);
      addRoot(plugin, role, `${role}[${index}].${plugin.name}`);
    });
  };

  indexRoots(sources.baseCore, 'baseCore');
  indexRoots(sources.reactCore, 'reactCore');
  indexRoots(sources.user, 'user');

  const nodes = new Map<string, PluginGraphNode>();
  const resolvedByDescriptor = new WeakMap<
    object,
    Readonly<{
      configurations: readonly ResolvedPluginConfiguration[];
      plugin: AnyBasePlugin;
    }>
  >();
  const resolveDescriptor = (descriptor: AnyBasePlugin) => {
    let resolved = resolvedByDescriptor.get(descriptor);

    if (!resolved) {
      resolved = resolvePluginWithConfigurations(editor, descriptor);
      assertStaticPluginTopology(descriptor, resolved.plugin);
      resolvedByDescriptor.set(descriptor, resolved);
    }

    return resolved;
  };

  rootOriginsByName.forEach((origins, name) => {
    const highestPrecedence = Math.max(
      ...origins.map((origin) => rootRolePrecedence[origin.role])
    );
    const highestRoleOrigins = origins.filter(
      (origin) => rootRolePrecedence[origin.role] === highestPrecedence
    );
    let selected = highestRoleOrigins[0];
    let { descriptor } = selected;

    if (highestRoleOrigins.length > 1) {
      const orderedOrigins = [...highestRoleOrigins];
      const families = new Set(
        orderedOrigins.map((origin) => getPluginSchemaFamily(origin.descriptor))
      );
      const lineageOrigin = orderedOrigins.reduce((deepest, candidate) =>
        getPluginDescriptorMetadata(candidate.descriptor).stages.length >
        getPluginDescriptorMetadata(deepest.descriptor).stages.length
          ? candidate
          : deepest
      );
      const authoringStages = getPluginDescriptorMetadata(
        lineageOrigin.descriptor
      ).stages;
      const sharesAuthoringLineage = orderedOrigins.every(
        ({ descriptor: innerDescriptor }) =>
          getPluginDescriptorMetadata(innerDescriptor).stages.every(
            (stage, index) => stage === authoringStages[index]
          )
      );

      if (families.size > 1 || !sharesAuthoringLineage) {
        throw new Error(
          `Duplicate Plate plugin "${name}" in ${highestRoleOrigins[0].role}: "${highestRoleOrigins[0].path}" conflicts with "${highestRoleOrigins[1].path}".`
        );
      }

      descriptor = mergePlugins(
        {},
        ...orderedOrigins.map((origin) => origin.descriptor)
      ) as AnyBasePlugin;
      const metadata = getPluginDescriptorMetadata(lineageOrigin.descriptor);

      const mergedConfigurationLayers = [];
      let hadPriorDisableOrDynamicEnabled = false;

      for (const origin of orderedOrigins) {
        const originLayers = getPluginDescriptorMetadata(
          origin.descriptor
        ).configurationLayers;
        const originSetsEnabled = originLayers.some(
          (layer) =>
            layer.kind === 'context' || Object.hasOwn(layer.value, 'enabled')
        );

        if (
          hadPriorDisableOrDynamicEnabled &&
          !originSetsEnabled &&
          origin.descriptor.enabled !== false
        ) {
          mergedConfigurationLayers.push(
            Object.freeze({
              kind: 'object' as const,
              value: Object.freeze({ enabled: true }),
            })
          );
        }

        mergedConfigurationLayers.push(...originLayers);

        const originDisablesOrIsDynamic =
          origin.descriptor.enabled === false ||
          originLayers.some(
            (layer) =>
              layer.kind === 'context' ||
              (Object.hasOwn(layer.value, 'enabled') &&
                Reflect.get(layer.value, 'enabled') === false)
          );

        if (originDisablesOrIsDynamic) {
          hadPriorDisableOrDynamicEnabled = true;
        } else if (
          originLayers.some(
            (layer) =>
              layer.kind === 'object' &&
              Object.hasOwn(layer.value, 'enabled') &&
              Reflect.get(layer.value, 'enabled') === true
          )
        ) {
          hadPriorDisableOrDynamicEnabled = false;
        }
      }

      setPluginDescriptorMetadata(descriptor, {
        ...metadata,
        configurationLayers: Object.freeze(mergedConfigurationLayers),
      });
      selected =
        orderedOrigins.at(-1) ?? failInvariant('Expected value to be defined');
    }

    const resolved = resolveDescriptor(descriptor);

    assertStaticPluginTopology(selected.descriptor, resolved.plugin);
    const winner = {
      ...selected,
      sourceIndex: Math.min(...origins.map((origin) => origin.sourceIndex)),
    };

    nodes.set(name, {
      baseResolved: resolved.plugin,
      configurations: resolved.configurations,
      dependencyEdges: [],
      descriptor: winner.descriptor,
      expanded: false,
      origin: winner,
      resolved: resolved.plugin,
    });
  });

  const hiddenByName = new Map<
    string,
    Readonly<{ descriptor: AnyBasePlugin; path: string }>
  >();
  const queue = [...nodes.values()];
  const addRelationship = (
    owner: PluginGraphNode,
    reference: unknown,
    index: number
  ) => {
    if (isRuntimePlugin(reference) && !isNominalPluginDescriptor(reference)) {
      return;
    }

    const ownerPlugin =
      owner.resolved ?? failInvariant('Expected value to be defined');
    const path = `${owner.origin.path}.dependencies[${index}]`;
    const descriptor = assertPluginReference(reference, ownerPlugin.name, path);
    const hidden = hiddenByName.get(descriptor.name);

    if (hidden && hidden.descriptor !== descriptor) {
      throw new Error(
        `Plate plugin "${descriptor.name}" has conflicting dependency descriptors at "${hidden.path}" and "${path}".`
      );
    }
    if (!hidden) {
      hiddenByName.set(descriptor.name, { descriptor, path });
    }

    let target = nodes.get(descriptor.name);

    if (!target) {
      target = {
        configurations: [],
        dependencyEdges: [],
        descriptor,
        expanded: false,
        origin: {
          path,
          sourceIndex:
            sourceIndexByDescriptor.get(descriptor) ?? takeSourceIndex(),
        },
      };
      nodes.set(descriptor.name, target);
      queue.push(target);
    } else if (
      target.origin.sourceIndex >
      (sourceIndexByDescriptor.get(descriptor) ?? Number.POSITIVE_INFINITY)
    ) {
      target.origin = {
        ...target.origin,
        sourceIndex:
          sourceIndexByDescriptor.get(descriptor) ??
          failInvariant('Expected value to be defined'),
      };
    }

    const edge: PluginRelationship = {
      ownerName: ownerPlugin.name,
      path,
      targetName: descriptor.name,
    };

    owner.dependencyEdges.push(edge);
  };

  for (const node of queue) {
    if (node.expanded) continue;
    node.expanded = true;

    const resolution = node.baseResolved
      ? {
          configurations: node.configurations,
          plugin: node.baseResolved,
        }
      : resolveDescriptor(node.descriptor);
    const resolved = resolution.plugin;

    node.baseResolved = resolved;
    node.configurations = resolution.configurations;
    node.resolved = resolved;
    setCompiledPlatePluginCandidate(editor, resolved);

    getPluginDependencies(resolved).forEach((dependency, dependencyIndex) => {
      addRelationship(node, dependency, dependencyIndex);
    });
  }

  applyWeakPluginOverrides(editor, nodes, rootOriginsByName);

  for (const requiredName of REQUIRED_CORE_PLUGIN_NAMES) {
    if (nodes.get(requiredName)?.resolved?.enabled === false) {
      throw new Error(
        `Core Plate plugin "${requiredName}" is required and cannot be disabled.`
      );
    }
  }

  const presentNames = getPresentNames(nodes, rootOriginsByName);
  const requiredByTarget = new Map<string, PluginRelationship[]>();

  nodes.forEach((owner, name) => {
    if (!presentNames.has(name) || owner.resolved?.enabled === false) {
      return;
    }

    owner.dependencyEdges.forEach((edge) => {
      const edges = requiredByTarget.get(edge.targetName) ?? [];

      edges.push(edge);
      requiredByTarget.set(edge.targetName, edges);
    });
  });

  requiredByTarget.forEach((edges, targetName) => {
    const target =
      nodes.get(targetName) ?? failInvariant('Expected value to be defined');

    if (target.resolved?.enabled === false) {
      const edge = edges[0];

      throw new Error(
        `Plate plugin "${edge.ownerName}" requires disabled plugin "${targetName}" at "${edge.path}".`
      );
    }
  });

  const enabledNodes = [...nodes.values()].filter(
    (node): node is PluginGraphNode & { resolved: AnyBasePlugin } =>
      !!node.resolved &&
      node.resolved.enabled !== false &&
      presentNames.has(node.resolved.name)
  );
  const enabledByName = new Map(
    enabledNodes.map((node) => [node.resolved.name, node])
  );
  const dependencyNamesByOwner = new Map<string, Set<string>>();
  const dependentsByDependency = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();

  enabledNodes.forEach((node) => {
    indegree.set(node.resolved.name, 0);
  });
  enabledNodes.forEach((node) => {
    const ownerName = node.resolved.name;
    const dependencies = dependencyNamesByOwner.get(ownerName) ?? new Set();

    node.dependencyEdges.forEach((edge) => {
      if (
        !enabledByName.has(edge.targetName) ||
        dependencies.has(edge.targetName)
      ) {
        return;
      }
      dependencies.add(edge.targetName);
      indegree.set(ownerName, (indegree.get(ownerName) ?? 0) + 1);
      const dependents =
        dependentsByDependency.get(edge.targetName) ?? new Set<string>();

      dependents.add(ownerName);
      dependentsByDependency.set(edge.targetName, dependents);
    });
    dependencyNamesByOwner.set(ownerName, dependencies);
  });

  const compareReady = (
    a: PluginGraphNode & { resolved: AnyBasePlugin },
    b: PluginGraphNode & { resolved: AnyBasePlugin }
  ) => a.origin.sourceIndex - b.origin.sourceIndex;
  const ready = enabledNodes
    .filter((node) => indegree.get(node.resolved.name) === 0)
    .sort(compareReady);
  const ordered: AnyBasePlugin[] = [];

  while (ready.length > 0) {
    const node = ready.shift() ?? failInvariant('Expected value to be defined');
    const { name } = node.resolved;

    ordered.push(node.resolved);
    dependentsByDependency.get(name)?.forEach((dependentName) => {
      const next = (indegree.get(dependentName) ?? 0) - 1;

      indegree.set(dependentName, next);
      if (next === 0) {
        ready.push(
          enabledByName.get(dependentName) ??
            failInvariant('Expected value to be defined')
        );
        ready.sort(compareReady);
      }
    });
  }

  if (ordered.length !== enabledNodes.length) {
    const state = new Map<string, 'visited' | 'visiting'>();
    const stack: string[] = [];
    let cycle: string[] | undefined;
    const visit = (name: string) => {
      if (cycle || state.get(name) === 'visited') return;
      if (state.get(name) === 'visiting') {
        const start = stack.indexOf(name);

        cycle = [...stack.slice(start), name];
        return;
      }

      state.set(name, 'visiting');
      stack.push(name);
      dependencyNamesByOwner.get(name)?.forEach(visit);
      stack.pop();
      state.set(name, 'visited');
    };

    enabledNodes.forEach((node) => {
      visit(node.resolved.name);
    });

    throw new Error(
      `Circular plugin dependency: ${(cycle ?? []).join(' -> ')}`
    );
  }

  ordered.forEach((plugin) => {
    setCompiledPlatePluginCandidate(editor, plugin);
  });

  return ordered;
};

const resolveAndSortPlugins = (
  editor: Editor,
  sources: PlatePluginSourceInput
): BasePlugins =>
  withCompiledPlatePluginCandidate(
    editor,
    collectPlatePluginSourceCandidates(sources),
    () => resolveAndSortPluginsCandidate(editor, sources)
  );

const applyPluginsToEditor = (editor: Editor, plugins: BasePlugins) => {
  const runtime = getPlateRuntime(editor);
  const pluginsByName: Record<string, AnyBasePlugin> = Object.create(null);

  plugins.forEach((plugin) => {
    pluginsByName[plugin.name] = plugin;
  });

  setPlateRuntimeCandidate(editor, {
    ...runtime,
    pluginList: plugins,
    plugins: pluginsByName,
  });
};
