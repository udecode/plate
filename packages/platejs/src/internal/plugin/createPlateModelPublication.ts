import type {
  EditorStateSchemaApi,
  RuntimePluginReference,
  SchemaPropertyHandle,
} from '../../facade';
import {
  getCompiledEditorSchemaFromApi,
  schema as schemaDefinition,
} from '../../facade';
import type { AnyBasePlugin, Editor } from '../../lib';
import type {
  EditorApplicationSchema,
  EditorSchemaIdentity,
} from '../../lib/editor/editorApplicationSchema';
import { failInvariant } from '../failInvariant';
import {
  clonePlateRenderedAttributes,
  EMPTY_RENDERED_ATTRIBUTES,
  mergePlateRenderedAttributes,
} from '../mergePlateRenderedAttributes';
import { snapshotApiValue } from '../utils/snapshotApiValue';
import type {
  CompiledPlateModel,
  PlateModelPublication,
} from './compilePlateModel';
import {
  createPluginInputRules,
  createPluginShortcuts,
} from './compilePluginInputMaps';
import type { ShortcutApiOwner } from './createPlateRuntimePlugins';
import { DOM_HANDLER_PROP_BY_NAME, type DOMHandlerProp } from './domHandlers';
import { isEditOnly } from './isEditOnlyDisabled';
import { type PlatePluginCache, STRUCTURAL_RULE_KEYS } from './plateRuntime';
import { publishPlatePluginDescriptors } from './pluginDescriptorSnapshot';
import {
  getRenderOnlyBasePlugin,
  isStaticResolvedPlugin,
} from './resolvePlugin';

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

export const createMutablePlatePluginCache = (): MutablePlatePluginCache => {
  const rules: Record<string, string[]> = {};

  for (const key of STRUCTURAL_RULE_KEYS) {
    rules[key] = [];
  }

  return {
    contentAttributes: { editable: {}, readOnly: {} },
    decorate: [],
    on: {
      dom: Object.create(null) as Partial<Record<DOMHandlerProp, string[]>>,
      pointerSelectionEnd: [],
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
    rules: rules as unknown as MutablePlatePluginCache['rules'],
    useViewElementAttributes: [],
  };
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
    const propertyHandles: Record<string, SchemaPropertyHandle> =
      Object.create(null);

    for (const [localId, handle] of Object.entries(binding.propertyHandles)) {
      if (!handle) continue;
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

      propertyHandles[localId] = Object.freeze({
        id: matches[0].id,
        key: matches[0].key,
        kind: 'schema-property' as const,
        placement: matches[0].placement,
      });
    }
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
          Object.assign(
            Object.create(null) as Record<string, SchemaPropertyHandle>,
            Object.fromEntries(
              Object.keys(binding.schema.properties).map((localId) => [
                localId,
                propertyHandles[localId],
              ])
            )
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

const PUBLISHED_SCHEMA_HANDLES_CACHE = new WeakMap<
  CompiledPlateModel['bindings'],
  WeakMap<object, WeakMap<object, CompiledPlateModel>>
>();
const CACHED_SCHEMA_HANDLES_REVISION = Object.freeze({});

const getOrPublishCompiledSchemaHandles = (
  model: CompiledPlateModel,
  compiledSchema: NonNullable<ReturnType<typeof getCompiledEditorSchemaFromApi>>
): CompiledPlateModel => {
  let byElements = PUBLISHED_SCHEMA_HANDLES_CACHE.get(model.bindings);

  if (!byElements) {
    byElements = new WeakMap();
    PUBLISHED_SCHEMA_HANDLES_CACHE.set(model.bindings, byElements);
  }

  let byProperties = byElements.get(compiledSchema.elements);

  if (!byProperties) {
    byProperties = new WeakMap();
    byElements.set(compiledSchema.elements, byProperties);
  }

  let published = byProperties.get(compiledSchema.properties);

  if (!published) {
    const built = publishCompiledSchemaHandles(model, compiledSchema);

    published = Object.freeze({
      ...built,
      revision: CACHED_SCHEMA_HANDLES_REVISION,
    });
    byProperties.set(compiledSchema.properties, published);
  }

  return Object.freeze({
    ...published,
    revision: model.revision,
  });
};

type ShortcutRuntimeValue = ReturnType<typeof createPluginShortcuts>;

type CachedStaticPublicationCore = Readonly<{
  genericElementToggles: readonly string[];
  inputRules: PlateModelPublication['inputRules'];
  pluginCache: PlatePluginCache;
  plugins: Readonly<Record<string, AnyBasePlugin>> | null;
  publishedUpdateMethods: Readonly<Record<string, readonly string[]>>;
  shortcutRuntimeByApiSig: Map<string, ShortcutRuntimeValue>;
}>;

const buildShortcutApiSignature = (
  publishedPluginList: readonly AnyBasePlugin[],
  shortcutApiByPlugin: Readonly<Record<string, ShortcutApiOwner | undefined>>
): string => {
  let sig = '';

  for (const plugin of publishedPluginList) {
    const { shortcuts } = plugin;

    if (!shortcuts) continue;
    const keys = Object.keys(shortcuts);

    if (keys.length === 0) continue;
    for (const key of keys) {
      const hotkey = shortcuts[key];

      if (!hotkey || typeof hotkey !== 'object' || hotkey.handler) continue;
      const api = shortcutApiByPlugin[plugin.name]?.api;

      sig += `${plugin.name}.${key}:${typeof api?.[key] === 'function' ? '1' : '0'}|`;
    }
  }

  return sig;
};

type PublicationCoreTrieNode = {
  byKey?: WeakMap<
    object,
    WeakMap<object, WeakMap<object, CachedStaticPublicationCore>>
  >;
  children?: WeakMap<object, PublicationCoreTrieNode>;
};

const PUBLICATION_CORE_TRIE_ROOT: PublicationCoreTrieNode = {};
const MINIMAL_PUBLICATION_TOKENS = new Map<string, object>();

const getMinimalPublicationToken = (sig: string): object => {
  let token = MINIMAL_PUBLICATION_TOKENS.get(sig);

  if (!token) {
    token = Object.freeze({});
    if (MINIMAL_PUBLICATION_TOKENS.size < 256) {
      MINIMAL_PUBLICATION_TOKENS.set(sig, token);
    }
  }

  return token;
};

const hasNoOwnKeys = (value: unknown): boolean =>
  !value || (typeof value === 'object' && Reflect.ownKeys(value).length === 0);

const isSameRenderCoreMetadata = (
  plugin: AnyBasePlugin,
  base: AnyBasePlugin
): boolean =>
  plugin.render.contentAttributes === base.render.contentAttributes &&
  (plugin.render.mark?.placement ?? 'leaf') ===
    (base.render.mark?.placement ?? 'leaf') &&
  plugin.render.mark?.leafComponent === base.render.mark?.leafComponent &&
  plugin.render.mark?.leafAttributes === base.render.mark?.leafAttributes &&
  plugin.render.mark?.textAttributes === base.render.mark?.textAttributes &&
  plugin.render.useViewElementAttributes ===
    base.render.useViewElementAttributes &&
  plugin.slots === base.slots &&
  Boolean(plugin.decorate) === Boolean(base.decorate) &&
  plugin.shortcuts === base.shortcuts &&
  plugin.inputRules === base.inputRules &&
  plugin.rules === base.rules &&
  plugin.on === base.on &&
  plugin.inject === base.inject &&
  plugin.editOnly === base.editOnly &&
  plugin.targetPlugins.length === base.targetPlugins.length;

const getPublicationCorePluginKey = (
  sourcePlugin: AnyBasePlugin,
  publishedPlugin: AnyBasePlugin
): object => {
  const renderBase = getRenderOnlyBasePlugin(sourcePlugin);

  if (renderBase && isSameRenderCoreMetadata(sourcePlugin, renderBase)) {
    return renderBase;
  }

  if (
    (!publishedPlugin.inputRules || publishedPlugin.inputRules.length === 0) &&
    hasNoOwnKeys(publishedPlugin.shortcuts) &&
    hasNoOwnKeys(publishedPlugin.slots) &&
    hasNoOwnKeys(publishedPlugin.rules) &&
    hasNoOwnKeys(publishedPlugin.on) &&
    !publishedPlugin.inject.nodeProps &&
    publishedPlugin.render.contentAttributes == null &&
    !publishedPlugin.render.mark &&
    !publishedPlugin.render.useViewElementAttributes
  ) {
    return getMinimalPublicationToken(
      `${publishedPlugin.name}:${publishedPlugin.decorate ? '1' : '0'}`
    );
  }

  return sourcePlugin;
};

const STATIC_PUBLICATION_CORE_CACHE = new WeakMap<
  readonly AnyBasePlugin[],
  WeakMap<object, WeakMap<object, WeakMap<object, CachedStaticPublicationCore>>>
>();

/** Compile the Plate runtime projection published by the schema plugin. */
export const createPlateModelPublication = (
  _editor: Editor,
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
  updateMethods: Readonly<Record<string, readonly string[] | undefined>>,
  existingPublishedPluginList?: readonly AnyBasePlugin[]
): PlateModelPublication => {
  const compiledSchema = getCompiledEditorSchemaFromApi(schemaApi);

  if (!compiledSchema) {
    throw new Error('Plate model publication requires a compiled schema.');
  }
  const publishedModel = getOrPublishCompiledSchemaHandles(
    model,
    compiledSchema
  );
  const publishedPluginList =
    existingPublishedPluginList ??
    publishPlatePluginDescriptors(pluginList, publishedModel);

  let core = STATIC_PUBLICATION_CORE_CACHE.get(publishedPluginList)
    ?.get(compiledSchema.elements)
    ?.get(compiledSchema.properties)
    ?.get(updateMethods);
  let coreExactMatch = Boolean(core);
  let coreTrieNode: PublicationCoreTrieNode | undefined;
  let hasSharedCoreKey = false;

  if (!core) {
    let node = PUBLICATION_CORE_TRIE_ROOT;

    for (let i = 0; i < publishedPluginList.length; i += 1) {
      const key = getPublicationCorePluginKey(
        pluginList[i],
        publishedPluginList[i]
      );

      if (key !== pluginList[i]) {
        hasSharedCoreKey = true;
      }
      let { children } = node;

      if (!children) {
        children = new WeakMap();
        node.children = children;
      }
      let next = children.get(key);

      if (!next) {
        next = {};
        children.set(key, next);
      }
      node = next;
    }
    coreTrieNode = node;
    core = node.byKey
      ?.get(compiledSchema.elements)
      ?.get(compiledSchema.properties)
      ?.get(updateMethods);
  }

  if (!core) {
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
      const markPlacement = plugin.render.mark?.placement ?? 'leaf';

      if (markPlacement === 'leaf' || plugin.render.mark?.leafComponent) {
        leafRenderers.push(binding.name);
      }
      if (markPlacement === 'text') {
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
            binding.elementType ??
              failInvariant('Expected value to be defined'),
          ];
        }
      }

      return [];
    });
    const pluginCache = createMutablePlatePluginCache();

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
            name === 'data-editor-format-painter' ||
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
        pluginCache.slots.wrapNodeChildren.push(plugin.name);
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
      if (plugin.on) {
        if (plugin.on.pointerSelectionEnd) {
          pluginCache.on.pointerSelectionEnd.push(plugin.name);
        }

        for (const [handlerName, handler] of Object.entries(plugin.on)) {
          if (typeof handler !== 'function') continue;

          const handlerProp = DOM_HANDLER_PROP_BY_NAME.get(handlerName);
          if (!handlerProp) continue;

          const owners = pluginCache.on.dom[handlerProp] ?? [];
          owners.push(plugin.name);
          pluginCache.on.dom[handlerProp] = owners;
        }
      }
    });

    const freezeList = <T>(value: T[]) => Object.freeze(value);
    const frozenDomHandlers: Partial<
      Record<DOMHandlerProp, readonly string[]>
    > = Object.create(null);

    for (const [handlerProp, owners] of Object.entries(
      pluginCache.on.dom
    ) as Array<[DOMHandlerProp, string[] | undefined]>) {
      if (owners && owners.length > 0) {
        frozenDomHandlers[handlerProp] = freezeList(owners);
      }
    }

    const publishedPluginCache: PlatePluginCache = Object.freeze({
      contentAttributes: Object.freeze({
        editable: snapshotApiValue(contentAttributes),
        readOnly: snapshotApiValue(readOnlyContentAttributes),
      }),
      decorate: freezeList(pluginCache.decorate),
      on: Object.freeze({
        dom: Object.freeze(frozenDomHandlers),
        pointerSelectionEnd: freezeList(pluginCache.on.pointerSelectionEnd),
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
        wrapNodeChildren: freezeList(pluginCache.slots.wrapNodeChildren),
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
      useViewElementAttributes: freezeList(
        pluginCache.useViewElementAttributes
      ),
    });

    const hasRenderOnlyOverrides = pluginList.some(
      (plugin) => getRenderOnlyBasePlugin(plugin) !== undefined
    );
    const hasPerEditorPlugins =
      hasSharedCoreKey ||
      hasRenderOnlyOverrides ||
      pluginList.some((plugin) => !isStaticResolvedPlugin(plugin));
    const inputRuleSourcePlugins = hasRenderOnlyOverrides
      ? publishedPluginList.map(
          (published, index) =>
            getRenderOnlyBasePlugin(pluginList[index]) ?? published
        )
      : publishedPluginList;
    const cachedPluginsMap = hasPerEditorPlugins
      ? null
      : Object.freeze(plugins);

    core = Object.freeze({
      genericElementToggles,
      inputRules: snapshotApiValue(
        createPluginInputRules(inputRuleSourcePlugins)
      ),
      pluginCache: publishedPluginCache,
      plugins: cachedPluginsMap,
      publishedUpdateMethods,
      shortcutRuntimeByApiSig: new Map(),
    });

    coreExactMatch = !hasPerEditorPlugins;
    let byElements = STATIC_PUBLICATION_CORE_CACHE.get(publishedPluginList);

    if (!byElements) {
      byElements = new WeakMap();
      STATIC_PUBLICATION_CORE_CACHE.set(publishedPluginList, byElements);
    }
    let byProperties = byElements.get(compiledSchema.elements);

    if (!byProperties) {
      byProperties = new WeakMap();
      byElements.set(compiledSchema.elements, byProperties);
    }
    let byUpdate = byProperties.get(compiledSchema.properties);

    if (!byUpdate) {
      byUpdate = new WeakMap();
      byProperties.set(compiledSchema.properties, byUpdate);
    }
    byUpdate.set(updateMethods, core);

    if (coreTrieNode) {
      let trieByElements = coreTrieNode.byKey;

      if (!trieByElements) {
        trieByElements = new WeakMap();
        coreTrieNode.byKey = trieByElements;
      }
      let trieByProps = trieByElements.get(compiledSchema.elements);

      if (!trieByProps) {
        trieByProps = new WeakMap();
        trieByElements.set(compiledSchema.elements, trieByProps);
      }
      let trieByUpdate = trieByProps.get(compiledSchema.properties);

      if (!trieByUpdate) {
        trieByUpdate = new WeakMap();
        trieByProps.set(compiledSchema.properties, trieByUpdate);
      }
      trieByUpdate.set(updateMethods, core);
    }
  }

  let publishedPluginsMap = core.plugins;

  if (!coreExactMatch || !publishedPluginsMap) {
    const nextPlugins: Record<string, AnyBasePlugin> = Object.create(null);

    for (const plugin of publishedPluginList) {
      nextPlugins[plugin.name] = plugin;
    }
    publishedPluginsMap = Object.freeze(nextPlugins);
  }

  const apiSig = buildShortcutApiSignature(
    publishedPluginList,
    shortcutApiByPlugin
  );
  let shortcutRuntime = core.shortcutRuntimeByApiSig.get(apiSig);

  if (!shortcutRuntime) {
    shortcutRuntime = snapshotApiValue(
      createPluginShortcuts(
        publishedPluginList,
        shortcutApiByPlugin,
        core.publishedUpdateMethods
      )
    );
    if (core.shortcutRuntimeByApiSig.size < 8) {
      core.shortcutRuntimeByApiSig.set(apiSig, shortcutRuntime);
    }
  }

  return Object.freeze({
    apiByPlugin,
    applicationSchema,
    genericElementToggles: core.genericElementToggles,
    identity,
    inputRules: core.inputRules,
    model: publishedModel,
    pluginCache: core.pluginCache,
    pluginInputs,
    pluginList: publishedPluginList,
    plugins: publishedPluginsMap,
    shortcutTable: shortcutRuntime.shortcutTable,
    shortcuts: shortcutRuntime.shortcuts,
    updateMethods,
  });
};
