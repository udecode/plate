import type {
  EditorStateSchemaApi,
  RuntimePluginReference,
  SchemaPropertyHandle,
  SchemaPropertyKey,
  SchemaTarget,
} from '../../facade';
import {
  createCompiledHotkeyMatcher,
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
  resolveShortcutRoute,
} from './compilePluginInputMaps';
import {
  resolvePlateApiPublication,
  type ShortcutApiOwner,
} from './createPlateRuntimePlugins';
import { DOM_HANDLER_PROP_BY_NAME, type DOMHandlerProp } from './domHandlers';
import { isEditOnly } from './isEditOnlyDisabled';
import { type PlatePluginCache, STRUCTURAL_RULE_KEYS } from './plateRuntime';
import {
  publishDeltaPlatePluginDescriptors,
  resolvePublishedPluginList,
} from './pluginDescriptorSnapshot';
import {
  buildPlateKernelDispatchTables,
  type PlateKernelDispatchTables,
} from './pluginHookUsage';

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

const PLUGIN_SLOT_KEYS = [
  'afterContainer',
  'afterEditable',
  'afterNodeChildren',
  'beforeContainer',
  'beforeEditable',
  'caret',
  'wrapContent',
  'wrapNode',
  'wrapNodeChildren',
  'wrapRoot',
] as const;

const RESERVED_CONTENT_ATTRIBUTES = new Set([
  'placeholder',
  'data-editor',
  'data-editor-node',
  'data-editor-root',
  'data-editor-format-painter',
  'data-editor-viewport-selection',
  'data-readonly',
  'aria-disabled',
  'aria-multiline',
  'aria-readonly',
]);

export const createMutablePlatePluginCache = (): MutablePlatePluginCache => {
  const rules: Record<string, string[]> = {};
  const slots: Record<string, string[]> = {};

  for (const key of STRUCTURAL_RULE_KEYS) rules[key] = [];
  for (const key of PLUGIN_SLOT_KEYS) slots[key] = [];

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
    slots: slots as unknown as MutablePlatePluginCache['slots'],
    rules: rules as unknown as MutablePlatePluginCache['rules'],
    useViewElementAttributes: [],
  };
};

const sameSchemaPropertyKey = (
  left: SchemaPropertyKey,
  right: SchemaPropertyKey
): boolean =>
  left === right ||
  (typeof left !== 'string' &&
    typeof right !== 'string' &&
    left.prefix === right.prefix);

const sameSchemaTarget = (
  left: SchemaTarget | undefined,
  right: SchemaTarget | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;
  if (left.kind === 'group') return left.group === (right as typeof left).group;
  if (left.kind === 'type') return left.type === (right as typeof left).type;
  if (left.kind === 'root') return left.root === (right as typeof left).root;
  if (left.kind === 'types') {
    const r = (right as typeof left).types;

    return (
      left.types.length === r.length && left.types.every((t, i) => t === r[i])
    );
  }
  if (left.kind === 'not' || left.kind === 'parent') {
    return sameSchemaTarget(left.target, (right as typeof left).target);
  }
  const r = (right as typeof left).targets;

  return (
    left.targets.length === r.length &&
    left.targets.every((child, i) => sameSchemaTarget(child, r[i]))
  );
};

const publishCompiledSchemaHandles = (
  model: CompiledPlateModel,
  compiledSchema: NonNullable<ReturnType<typeof getCompiledEditorSchemaFromApi>>
): CompiledPlateModel => {
  const { byId } = compiledSchema.properties;
  type CompiledProp = NonNullable<ReturnType<typeof byId.get>>;
  let byOwnerCache: Map<string, CompiledProp[]> | undefined;
  const getByOwner = (owner: string): readonly CompiledProp[] => {
    if (!byOwnerCache) {
      byOwnerCache = new Map();
      for (const compiled of byId.values()) {
        const list = byOwnerCache.get(compiled.owner) ?? [];

        list.push(compiled);
        byOwnerCache.set(compiled.owner, list);
      }
    }

    return byOwnerCache.get(owner) ?? [];
  };

  let anyBindingChanged = false;
  const bindings = model.bindings.map((binding) => {
    const handleEntries = Object.entries(binding.propertyHandles);

    if (
      binding.properties.length === 0 &&
      handleEntries.length === 0 &&
      !binding.propertyKey
    ) {
      return binding;
    }

    let propertiesChanged = false;
    const nextProperties = binding.properties.map((property) => {
      const { id } = schemaDefinition.handle.property(property);
      const compiled = byId.get(id);

      if (!compiled || compiled.owner !== binding.name) {
        throw new Error(
          `Plate plugin "${binding.name}" schema property "${id}" did not resolve to one compiled property.`
        );
      }
      const compiledTarget = compiled.target ?? undefined;

      if (
        sameSchemaPropertyKey(property.key, compiled.key) &&
        sameSchemaTarget(property.target, compiledTarget)
      ) {
        return property;
      }
      propertiesChanged = true;

      return Object.freeze({
        ...property,
        key: compiled.key,
        target: compiledTarget,
      }) as typeof property;
    });

    let handlesChanged = false;
    const propertyHandles: Record<string, SchemaPropertyHandle> =
      Object.create(null);

    for (const [localId, handle] of handleEntries) {
      if (!handle) continue;
      const exact = byId.get(handle.id);
      let matched: CompiledProp | undefined =
        exact && exact.owner === binding.name ? exact : undefined;

      if (!matched) {
        const fallback = getByOwner(binding.name).filter(
          (candidate) =>
            candidate.placement === handle.placement &&
            sameSchemaPropertyKey(candidate.key, handle.key)
        );

        if (fallback.length === 1) matched = fallback[0];
      }

      if (!matched) {
        throw new Error(
          `Plate plugin "${binding.name}" schema property "${localId}" (${handle.id}) did not resolve to one compiled property.`
        );
      }

      if (
        handle.id === matched.id &&
        sameSchemaPropertyKey(handle.key, matched.key) &&
        handle.placement === matched.placement
      ) {
        propertyHandles[localId] = handle;
      } else {
        handlesChanged = true;
        propertyHandles[localId] = Object.freeze({
          id: matched.id,
          key: matched.key,
          kind: 'schema-property' as const,
          placement: matched.placement,
        });
      }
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

    if (
      !propertiesChanged &&
      !handlesChanged &&
      propertyKey === binding.propertyKey
    ) {
      return binding;
    }

    anyBindingChanged = true;

    return Object.freeze({
      ...binding,
      properties: propertiesChanged
        ? Object.freeze(nextProperties)
        : binding.properties,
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

  if (!anyBindingChanged) return model;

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

const CACHED_SCHEMA_HANDLES_REVISION = Object.freeze({});

type ShortcutRuntimeValue = ReturnType<typeof createPluginShortcuts>;

export type PlatePublicationCore = Readonly<{
  applicationSchema: EditorApplicationSchema | undefined;
  detachedModel: CompiledPlateModel;
  dispatch: PlateKernelDispatchTables;
  genericElementToggles: readonly string[];
  identity: EditorSchemaIdentity | null;
  pluginCache: PlatePluginCache;
  pluginInputs: readonly RuntimePluginReference[];
  pluginList: readonly AnyBasePlugin[];
  plugins: Readonly<Record<string, AnyBasePlugin>>;
  publishedUpdateMethods: Readonly<Record<string, readonly string[]>>;
  updateMethods: Readonly<Record<string, readonly string[] | undefined>>;
}> & {
  inputRules?: PlateModelPublication['inputRules'];
  shortcutRuntimeByApiSig: Map<string, ShortcutRuntimeValue>;
};

const buildShortcutApiSignature = (
  publishedPluginList: readonly AnyBasePlugin[],
  shortcutIndices: readonly number[],
  shortcutApiByPlugin: Readonly<Record<string, ShortcutApiOwner | undefined>>
): string => {
  let sig = '';

  for (const index of shortcutIndices) {
    const plugin = publishedPluginList[index];
    const { shortcuts } = plugin;

    if (!shortcuts) continue;
    for (const key in shortcuts) {
      if (!Object.hasOwn(shortcuts, key)) continue;
      const hotkey = shortcuts[key];

      if (!hotkey || typeof hotkey !== 'object' || hotkey.handler) continue;
      const api = shortcutApiByPlugin[plugin.name]?.api;

      sig += `${plugin.name}.${key}:${typeof api?.[key] === 'function' ? '1' : '0'}|`;
    }
  }

  return sig;
};

const assertShortcutDeclarations = (
  pluginList: readonly AnyBasePlugin[],
  shortcutIndices: readonly number[],
  shortcutApiByPlugin: Readonly<Record<string, ShortcutApiOwner | undefined>>,
  updateMethods: Readonly<Record<string, readonly string[] | undefined>>,
  validateKeys: boolean
): void => {
  for (const index of shortcutIndices) {
    const plugin = pluginList[index];
    const { shortcuts } = plugin;

    if (!shortcuts) continue;
    for (const originalKey in shortcuts) {
      if (!Object.hasOwn(shortcuts, originalKey)) continue;
      const hotkey = shortcuts[originalKey];

      if (hotkey && typeof hotkey === 'object') {
        resolveShortcutRoute(
          plugin.name,
          originalKey,
          hotkey,
          shortcutApiByPlugin,
          updateMethods
        );
        if (validateKeys && hotkey.keys) {
          createCompiledHotkeyMatcher(hotkey.keys, { platform: 'other' });
        }
      }
    }
  }
};

const createLazyPublicationFromCore = (
  core: PlatePublicationCore,
  publishedModel: CompiledPlateModel,
  getApiPublication: () => Readonly<{
    apiByPlugin: Readonly<
      Record<string, Readonly<Record<string, unknown>> | undefined>
    >;
    shortcutApiByPlugin: Readonly<Record<string, ShortcutApiOwner | undefined>>;
  }>,
  eagerApiByPlugin?: Readonly<
    Record<string, Readonly<Record<string, unknown>> | undefined>
  >,
  overrides?: Readonly<{
    pluginInputs?: readonly RuntimePluginReference[];
    pluginList?: readonly AnyBasePlugin[];
    plugins?: Readonly<Record<string, AnyBasePlugin>>;
    updateMethods?: Readonly<Record<string, readonly string[] | undefined>>;
  }>
): PlateModelPublication => {
  const activePluginList = overrides?.pluginList ?? core.pluginList;
  const activePlugins = overrides?.plugins ?? core.plugins;
  const activePluginInputs = overrides?.pluginInputs ?? core.pluginInputs;
  const activeUpdateMethods = overrides?.updateMethods ?? core.updateMethods;
  let editorShortcutRuntime: ShortcutRuntimeValue | undefined;
  const getShortcutRuntime = (): ShortcutRuntimeValue => {
    if (editorShortcutRuntime) return editorShortcutRuntime;
    const { shortcutApiByPlugin } = getApiPublication();
    const apiSig = buildShortcutApiSignature(
      activePluginList,
      core.dispatch.hookIndices.shortcuts,
      shortcutApiByPlugin
    );
    let cached = core.shortcutRuntimeByApiSig.get(apiSig);

    if (!cached) {
      cached = snapshotApiValue(
        createPluginShortcuts(
          activePluginList,
          shortcutApiByPlugin,
          core.publishedUpdateMethods
        )
      );
      if (core.shortcutRuntimeByApiSig.size < 8) {
        core.shortcutRuntimeByApiSig.set(apiSig, cached);
      }
    }
    editorShortcutRuntime = cached;

    return cached;
  };
  const isExactCoreList = activePluginList === core.pluginList;
  let editorInputRules: PlateModelPublication['inputRules'] | undefined;
  const getInputRules = (): PlateModelPublication['inputRules'] => {
    if (editorInputRules) return editorInputRules;
    if (isExactCoreList) {
      core.inputRules ??= snapshotApiValue(
        createPluginInputRules(activePluginList)
      );
      editorInputRules = core.inputRules;
    } else {
      editorInputRules = snapshotApiValue(
        createPluginInputRules(activePluginList)
      );
    }

    return editorInputRules;
  };

  const publication: Record<string, unknown> = {
    ...(eagerApiByPlugin ? { apiByPlugin: eagerApiByPlugin } : {}),
    applicationSchema: core.applicationSchema,
    genericElementToggles: core.genericElementToggles,
    identity: core.identity,
    model: publishedModel,
    pluginCache: core.pluginCache,
    pluginInputs: activePluginInputs,
    pluginList: activePluginList,
    plugins: activePlugins,
    updateMethods: activeUpdateMethods,
  };

  Object.defineProperties(publication, {
    ...(eagerApiByPlugin
      ? {}
      : {
          apiByPlugin: {
            configurable: false,
            enumerable: true,
            get: () => getApiPublication().apiByPlugin,
          },
        }),
    inputRules: {
      configurable: false,
      enumerable: true,
      get: getInputRules,
    },
    shortcutTable: {
      configurable: false,
      enumerable: true,
      get: () => getShortcutRuntime().shortcutTable,
    },
    shortcuts: {
      configurable: false,
      enumerable: true,
      get: () => getShortcutRuntime().shortcuts,
    },
  });

  return Object.freeze(publication) as unknown as PlateModelPublication;
};

/** Instantiate one editor publication in O(1) from a validated blueprint core. */
export const instantiateWarmPlateModelPublication = (
  editor: Editor,
  core: PlatePublicationCore,
  modelRevision: object,
  fallbackApiByPlugin: ReadonlyMap<string, Readonly<Record<string, unknown>>>
): PlateModelPublication => {
  const publishedModel = Object.freeze({
    ...core.detachedModel,
    revision: modelRevision,
  });
  let apiPublication: ReturnType<typeof resolvePlateApiPublication> | undefined;
  const getApiPublication = () =>
    (apiPublication ??= resolvePlateApiPublication(
      editor,
      core.pluginList,
      fallbackApiByPlugin
    ));

  return createLazyPublicationFromCore(core, publishedModel, getApiPublication);
};

/** Instantiate one editor publication from a structural blueprint with delta plugins. */
export const instantiateStructuralWarmPlateModelPublication = (
  editor: Editor,
  core: PlatePublicationCore,
  modelRevision: object,
  pluginList: readonly AnyBasePlugin[],
  basePublishedList: ReadonlyArray<AnyBasePlugin | null>,
  changedIndices: readonly number[],
  pluginInputs: readonly RuntimePluginReference[],
  fallbackApiByPlugin: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  updateMethods: Readonly<Record<string, readonly string[] | undefined>>
): PlateModelPublication => {
  const publishedModel = Object.freeze({
    ...core.detachedModel,
    revision: modelRevision,
  });
  const delta = publishDeltaPlatePluginDescriptors(
    pluginList,
    publishedModel,
    basePublishedList,
    changedIndices
  );
  let apiPublication: ReturnType<typeof resolvePlateApiPublication> | undefined;
  const getApiPublication = () =>
    (apiPublication ??= resolvePlateApiPublication(
      editor,
      delta.pluginList,
      fallbackApiByPlugin
    ));

  return createLazyPublicationFromCore(
    core,
    publishedModel,
    getApiPublication,
    undefined,
    {
      pluginInputs,
      pluginList: delta.pluginList,
      plugins: delta.plugins,
      updateMethods,
    }
  );
};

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
  existingPublishedPluginList?: readonly AnyBasePlugin[],
  onCoreCreated?: (core: PlatePublicationCore) => void
): PlateModelPublication => {
  const compiledSchema = getCompiledEditorSchemaFromApi(schemaApi);

  if (!compiledSchema) {
    throw new Error('Plate model publication requires a compiled schema.');
  }
  const publishedModel = publishCompiledSchemaHandles(model, compiledSchema);
  const publishedPluginList = resolvePublishedPluginList(
    pluginList,
    publishedModel,
    existingPublishedPluginList
  );
  const dispatch = buildPlateKernelDispatchTables(
    publishedPluginList,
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

  for (const plugin of publishedPluginList) {
    plugins[plugin.name] = plugin;
  }

  const pluginCache = createMutablePlatePluginCache();
  const {
    containerTypes,
    leafAttributeMarks,
    leafRenderers,
    textAttributeMarks,
    textRenderers,
  } = pluginCache.node;

  for (const binding of publishedModel.bindings) {
    const plugin = plugins[binding.name];

    if (binding.kind !== 'mark' || !plugin) continue;
    const { mark } = plugin.render;
    const markPlacement = mark?.placement ?? 'leaf';

    if (markPlacement === 'leaf' || mark?.leafComponent) {
      leafRenderers.push(binding.name);
    }
    if (markPlacement === 'text') textRenderers.push(binding.name);
    if (mark?.leafAttributes) leafAttributeMarks.push(binding.name);
    if (mark?.textAttributes) textAttributeMarks.push(binding.name);
  }

  const blockTypes = compiledSchema.elements.groups.get('block');

  if (blockTypes) {
    for (const binding of publishedModel.bindings) {
      if (binding.kind !== 'element' || !binding.elementType) continue;
      const childTypes = compiledSchema.elements.byType.get(binding.elementType)
        ?.content?.allowedElementTypes;

      if (!childTypes) continue;
      for (const childType of childTypes) {
        if (blockTypes.has(childType)) {
          containerTypes.push(binding.elementType);
          break;
        }
      }
    }
  }

  let contentAttributes = EMPTY_RENDERED_ATTRIBUTES;
  let readOnlyContentAttributes = EMPTY_RENDERED_ATTRIBUTES;

  for (const index of dispatch.hookIndices.renderSlots) {
    const plugin = publishedPluginList[index];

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
        if (RESERVED_CONTENT_ATTRIBUTES.has(name)) {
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
    for (const slotKey of PLUGIN_SLOT_KEYS) {
      if (plugin.slots[slotKey]) pluginCache.slots[slotKey].push(plugin.name);
    }
    if (plugin.decorate) pluginCache.decorate.push(plugin.name);
    if (plugin.render.useViewElementAttributes) {
      pluginCache.useViewElementAttributes.push(plugin.name);
    }
  }

  for (const index of dispatch.hookIndices.rules) {
    const plugin = publishedPluginList[index];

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
  }

  for (const index of dispatch.hookIndices.onDom) {
    const plugin = publishedPluginList[index];

    if (!plugin.on) continue;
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

  const freezeList = <T>(value: T[]) => Object.freeze(value);
  const frozenDomHandlers: Partial<Record<DOMHandlerProp, readonly string[]>> =
    Object.create(null);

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
    slots: Object.freeze(
      Object.fromEntries(
        PLUGIN_SLOT_KEYS.map((key) => [key, freezeList(pluginCache.slots[key])])
      )
    ) as PlatePluginCache['slots'],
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

  assertShortcutDeclarations(
    publishedPluginList,
    dispatch.hookIndices.shortcuts,
    shortcutApiByPlugin,
    publishedUpdateMethods,
    true
  );

  const core: PlatePublicationCore = {
    applicationSchema,
    detachedModel: Object.freeze({
      ...publishedModel,
      revision: CACHED_SCHEMA_HANDLES_REVISION,
    }),
    dispatch,
    genericElementToggles,
    identity,
    pluginCache: publishedPluginCache,
    pluginInputs,
    pluginList: publishedPluginList,
    plugins: Object.freeze(plugins),
    publishedUpdateMethods,
    shortcutRuntimeByApiSig: new Map(),
    updateMethods,
  };

  onCoreCreated?.(core);

  return createLazyPublicationFromCore(
    core,
    publishedModel,
    () => ({ apiByPlugin, shortcutApiByPlugin }),
    apiByPlugin
  );
};
