import {
  ElementApi,
  type CompiledEditorSchema,
  type EditorSchemaContribution,
  type EditorSchemaOverride,
  type EditorStateSchemaApi,
  type Node,
  type RecordSetHandle,
  type SchemaBlockContentOptions,
  type SchemaContent,
  type SchemaContentRule,
  type SchemaContentRootContribution,
  type SchemaElement,
  type SchemaProperty,
  type SchemaPropertyHandle,
  type SchemaRecordSet,
  type SchemaTarget,
  type RuntimePluginReference,
  schema,
  getCompiledEditorSchema,
  getSchemaElementSourceReference,
  preserveCompiledSchemaPropertyIdentity,
} from '../../facade';
import type { Editor } from '../../lib/editor';
import type {
  EditorApplicationSchema,
  EditorSchemaIdentity,
} from '../../lib/editor/editorApplicationSchema';
import type {
  AnyBasePlugin,
  BasePlugin,
  DefinitionOf,
  PluginReference,
  PluginSchemaContext,
  PluginSchemaDeclaration,
  PluginSchemaMark,
  PluginSchemaReferences,
} from '../../lib/plugin';
import { failInvariant } from '../failInvariant';
import {
  freezePluginDescriptorValue,
  getPluginSchemaFamily,
  isNominalPluginReference,
} from '../utils/mergePlugins';
import {
  clearPlateRuntimeCandidate,
  getPlateRuntimeCandidate,
  getPlateRuntimeOwner,
  type PlateRuntime,
} from './plateRuntime';

export type CompiledModelBinding = Readonly<{
  elementPropertyKeys: readonly string[];
  elementType: string | null;
  family: object | null;
  kind: 'element' | 'mark' | 'none';
  name: string;
  propertyKey: string | null;
  propertyHandles: Readonly<Record<string, SchemaPropertyHandle | undefined>>;
  properties: readonly SchemaProperty[];
  propertyIds: readonly string[];
  schema: Readonly<{
    key?: string;
    properties: Readonly<Record<string, SchemaPropertyHandle | undefined>>;
    type?: string;
  }>;
  referencedNames: readonly string[];
  textPropertyId: string | null;
}>;

export type CompiledPlateModel = Readonly<{
  bindings: readonly CompiledModelBinding[];
  byKey: Readonly<Record<string, CompiledModelBinding | undefined>>;
  byName: Readonly<Record<string, CompiledModelBinding | undefined>>;
  byType: Readonly<Record<string, CompiledModelBinding | undefined>>;
  contribution: EditorSchemaContribution;
  contributions: Readonly<Record<string, EditorSchemaContribution | undefined>>;
  revision: object;
}>;

export type PlateModelPublication = Readonly<{
  apiByPlugin: Readonly<
    Record<string, Readonly<Record<string, unknown>> | undefined>
  >;
  applicationSchema: EditorApplicationSchema | undefined;
  genericElementToggles: readonly string[];
  identity: EditorSchemaIdentity | null;
  inputRules: PlateRuntime['inputRules'];
  model: CompiledPlateModel;
  pluginCache: PlateRuntime['pluginCache'];
  pluginList: readonly AnyBasePlugin[];
  plugins: Readonly<Record<string, AnyBasePlugin>>;
  shortcutTable: PlateRuntime['shortcutTable'];
  shortcuts: PlateRuntime['shortcuts'];
  updateMethods: PlateRuntime['updateMethods'];
  pluginInputs: readonly RuntimePluginReference[];
}>;

const PLATE_BLOCK_CONTENT_SCHEMA_GROUP = 'core:block-content';
const resolvingSchemaIdentities = new WeakMap<object, Set<object>>();

const evaluatePluginSchemaIdentity = (
  editor: Editor,
  plugin: AnyBasePlugin
): PluginSchemaDeclaration | null => {
  const owner = getPlateRuntimeOwner(editor);
  let resolving = resolvingSchemaIdentities.get(owner);

  if (!resolving) {
    resolving = new Set();
    resolvingSchemaIdentities.set(owner, resolving);
  }
  if (resolving.has(plugin)) return null;

  resolving.add(plugin);
  try {
    return evaluatePluginSchemaDeclaration(editor, plugin);
  } finally {
    resolving.delete(plugin);
    if (resolving.size === 0) resolvingSchemaIdentities.delete(owner);
  }
};

/**
 * Resolve the authored element default without fabricating identity.
 *
 * @internal
 */
export const resolvePluginElementType = (
  editor: Editor,
  plugin: AnyBasePlugin
) => {
  const declaration = evaluatePluginSchemaIdentity(editor, plugin);

  return declaration &&
    'element' in declaration &&
    declaration.element &&
    typeof declaration.element === 'object' &&
    'type' in declaration.element &&
    typeof declaration.element.type === 'string'
    ? declaration.element.type
    : plugin.name;
};

/**
 * Resolve the authored mark key without fabricating identity.
 *
 * @internal
 */
export const resolvePluginPropertyKey = (
  editor: Editor,
  plugin: AnyBasePlugin
) => {
  const declaration = evaluatePluginSchemaIdentity(editor, plugin);

  return declaration &&
    'mark' in declaration &&
    declaration.mark &&
    typeof declaration.mark === 'object' &&
    'property' in declaration.mark &&
    'key' in declaration.mark &&
    typeof declaration.mark.key === 'string'
    ? declaration.mark.key
    : plugin.name;
};

export const createPlateBlockContent = (
  options?: SchemaBlockContentOptions
) => {
  if ((options as { default?: unknown } | undefined)?.default === 'text') {
    throw new Error('plugins.blockContent() cannot default to text.');
  }

  return schema.content.group(PLATE_BLOCK_CONTENT_SCHEMA_GROUP, {
    ...options,
    open: true,
  });
};

/** @internal */
export const isPlateBlockContent = (
  schemaApi: Pick<EditorStateSchemaApi, 'isElementTypeInGroup'>,
  node: Node
) =>
  ElementApi.isElement(node) &&
  schemaApi.isElementTypeInGroup(node.type, PLATE_BLOCK_CONTENT_SCHEMA_GROUP);

const EMPTY_MODEL: CompiledPlateModel = Object.freeze({
  bindings: Object.freeze([]),
  byKey: Object.freeze(Object.create(null)),
  byName: Object.freeze(Object.create(null)),
  byType: Object.freeze(Object.create(null)),
  contribution: Object.freeze({}),
  contributions: Object.freeze(Object.create(null)),
  revision: Object.freeze({}),
});

const PLATE_MODEL_PUBLICATIONS = new WeakMap<
  object,
  WeakMap<CompiledEditorSchema, PlateModelPublication>
>();
const detachedPublicationSchemas = new WeakMap<object, CompiledEditorSchema>();

const candidateModels = new WeakMap<object, CompiledPlateModel>();
const candidateApplicationElementTypes = new WeakMap<
  object,
  Readonly<Record<string, string | undefined>>
>();
const resolvingPlugins = new WeakMap<object, AnyBasePlugin>();
const resolvedTargetBindings = new WeakMap<
  object,
  WeakMap<object, ResolvedPluginTargetBinding>
>();
const candidatePluginSets = new WeakMap<
  object,
  {
    byName: Record<string, AnyBasePlugin | undefined>;
    indexByName: Map<string, number>;
    list: AnyBasePlugin[];
  }
>();

type PendingReference = Readonly<{
  owner: string;
  target: string;
}>;

/**
 * Final element identity visible while schema-aware plugin stages resolve.
 *
 * @internal
 */
export const getCandidateApplicationElementType = (
  editor: object,
  plugin: PluginReference | string
) =>
  candidateApplicationElementTypes.get(getPlateRuntimeOwner(editor))?.[
    typeof plugin === 'string' ? plugin : plugin.name
  ];

/**
 * Publish closed-editor element remaps before plugin callbacks capture them.
 *
 * @internal
 */
export const withEditorApplicationSchemaCandidate = <T>(
  editor: object,
  policy: EditorApplicationSchema | undefined,
  plugins: readonly AnyBasePlugin[],
  run: () => T
): T => {
  const owner = getPlateRuntimeOwner(editor);
  const previous = candidateApplicationElementTypes.get(owner);
  const types: Record<string, string> = Object.create(null);

  for (const override of policy?.overrides ?? []) {
    if (!override.element?.type) continue;
    const name = override.source;
    const authoredSource =
      getSchemaElementSourceReference(override) ?? override.source;
    const candidates = plugins.filter((plugin) => plugin.name === name);

    if (candidates.length === 0) {
      throw new Error(
        `Editor schema override references missing plugin "${name}".`
      );
    }
    if (
      typeof authoredSource !== 'string' &&
      (!isNominalPluginReference(authoredSource) ||
        !candidates.some(
          (plugin) =>
            getPluginSchemaFamily(authoredSource) ===
            getPluginSchemaFamily(plugin)
        ))
    ) {
      throw new Error(
        `Editor schema override descriptor "${name}" does not match the installed plugin family.`
      );
    }

    if (types[name]) {
      throw new Error(
        `Editor schema overrides element type for plugin "${name}" more than once.`
      );
    }
    types[name] = override.element.type;
  }
  candidateApplicationElementTypes.set(owner, Object.freeze(types));

  try {
    return run();
  } finally {
    if (previous) candidateApplicationElementTypes.set(owner, previous);
    else candidateApplicationElementTypes.delete(owner);
  }
};

type ResolvedPluginTargetBinding = Readonly<{
  authoredTypes: readonly string[];
  missingNames: readonly string[];
  names: readonly string[];
  plugins: readonly AnyBasePlugin[];
  types: readonly string[];
}>;

const compileResolvedPluginTargetBinding = (
  editor: Editor,
  plugin: Pick<AnyBasePlugin, 'name' | 'targetPlugins'>,
  publication?: PlateModelPublication
): ResolvedPluginTargetBinding => {
  const installed = new Map(
    getCompiledPlatePluginList(editor).map((candidate) => [
      candidate.name,
      candidate,
    ])
  );
  const plugins: AnyBasePlugin[] = [];
  const missingNames: string[] = [];
  const seen = new Set<string>();

  for (const target of plugin.targetPlugins) {
    if (typeof target !== 'string' && !isNominalPluginReference(target)) {
      throw new Error(
        `Plate plugin "${plugin.name}" targetPlugins contains an invalid plugin descriptor.`
      );
    }

    const name = typeof target === 'string' ? target : target.name;

    if (seen.has(name)) continue;
    seen.add(name);
    const targetPlugin = installed.get(name);

    if (!targetPlugin) {
      missingNames.push(name);
      continue;
    }
    if (
      typeof target !== 'string' &&
      getPluginSchemaFamily(target) !== getPluginSchemaFamily(targetPlugin)
    ) {
      throw new Error(
        `Plate plugin "${plugin.name}" targetPlugins descriptor "${name}" does not match the installed plugin family.`
      );
    }
    if (targetPlugin.enabled === false) {
      missingNames.push(name);
      continue;
    }

    plugins.push(targetPlugin);
  }

  const authoredTypes = Object.freeze(
    plugins.map((targetPlugin) =>
      resolvePluginElementType(editor, targetPlugin)
    )
  );
  const binding = Object.freeze({
    authoredTypes,
    missingNames: Object.freeze(missingNames),
    names: Object.freeze(plugins.map(({ name }) => name)),
    plugins: Object.freeze(plugins),
    types: Object.freeze(
      plugins.map(
        (targetPlugin, index) =>
          getCandidateApplicationElementType(editor, targetPlugin) ??
          publication?.model.byName[targetPlugin.name]?.elementType ??
          authoredTypes[index]
      )
    ),
  });

  if (publication) {
    let publicationBindings = resolvedTargetBindings.get(publication);

    if (!publicationBindings) {
      publicationBindings = new WeakMap();
      resolvedTargetBindings.set(publication, publicationBindings);
    }

    publicationBindings.set(plugin, binding);
  }

  return binding;
};

/** Internal compiled view of a plugin's weak, optional target allowlist. */
export const getResolvedPluginTargetBinding = (
  editor: Editor,
  plugin: Pick<AnyBasePlugin, 'name' | 'targetPlugins'>
): ResolvedPluginTargetBinding => {
  const publication = getPlateModelPublication(editor);
  const cached = publication
    ? resolvedTargetBindings.get(publication)?.get(plugin)
    : undefined;

  return (
    cached ?? compileResolvedPluginTargetBinding(editor, plugin, publication)
  );
};

const resolveReference = <const TPlugin extends PluginReference | string>(
  editor: Editor,
  owner: Readonly<{ name: string }>,
  plugin: TPlugin,
  references: PendingReference[]
): TPlugin extends Readonly<{
  schema: Readonly<{
    element: Readonly<{ type: infer TType extends string }>;
  }>;
}>
  ? TType
  : TPlugin extends Readonly<{ name: infer TName extends string }>
    ? TName
    : string => {
  if (typeof plugin !== 'string' && !isNominalPluginReference(plugin)) {
    throw new Error(
      `Plate plugin "${owner.name}" schema references an invalid plugin descriptor.`
    );
  }

  const name = typeof plugin === 'string' ? plugin : plugin.name;
  const target = getCompiledPlatePlugin(editor, name);

  if (!target) {
    throw new Error(
      `Plate plugin "${owner.name}" schema references missing or disabled plugin "${name}".`
    );
  }
  if (
    typeof plugin !== 'string' &&
    getPluginSchemaFamily(plugin) !== getPluginSchemaFamily(target)
  ) {
    throw new Error(
      `Plate plugin "${owner.name}" schema descriptor "${name}" does not match the installed plugin family.`
    );
  }
  references.push(Object.freeze({ owner: owner.name, target: target.name }));

  return resolvePluginElementType(editor, target) as TPlugin extends Readonly<{
    schema: Readonly<{
      element: Readonly<{ type: infer TType extends string }>;
    }>;
  }>
    ? TType
    : TPlugin extends Readonly<{ name: infer TName extends string }>
      ? TName
      : string;
};

const ALLOWED_PLUGIN_SCHEMA_KEYS = new Set([
  'contentRoots',
  'element',
  'mark',
  'properties',
  'records',
  'roots',
]);

const assertPluginSchemaKeys = (
  pluginName: string,
  declaration: PluginSchemaDeclaration
): void => {
  for (const key of Object.keys(declaration)) {
    if (!ALLOWED_PLUGIN_SCHEMA_KEYS.has(key)) {
      throw new Error(
        `Plate plugin "${pluginName}" schema key "${key}" is not supported. Use only contentRoots, element, mark, properties, records, and roots.`
      );
    }
  }
};

const isPluginSchemaDeclaration = (
  value: unknown
): value is PluginSchemaDeclaration =>
  typeof value === 'object' && value !== null;

/**
 * Evaluate one plugin schema against the current editor candidate.
 *
 * @internal
 */
export const evaluatePluginSchemaDeclaration = (
  editor: Editor,
  plugin: AnyBasePlugin,
  references: PendingReference[] = [],
  onEditorDependentRead?: () => void
): PluginSchemaDeclaration | null => {
  const declaration = plugin.schema;

  if (!declaration) return null;
  if (typeof declaration !== 'function') {
    if (!isPluginSchemaDeclaration(declaration)) {
      throw new Error(
        `Plate plugin "${plugin.name}" schema must be a declaration or factory.`
      );
    }
    assertPluginSchemaKeys(plugin.name, declaration);

    return declaration;
  }

  const targetBinding = getResolvedPluginTargetBinding(editor, plugin);
  const plugins: PluginSchemaReferences = Object.freeze({
    blockContent: (options) => {
      const { default: defaultValue, ...contentOptions } = options ?? {};
      const resolvedDefault =
        defaultValue &&
        typeof defaultValue === 'object' &&
        'name' in defaultValue
          ? {
              type: resolveReference(editor, plugin, defaultValue, references),
            }
          : defaultValue;

      return createPlateBlockContent({
        ...contentOptions,
        ...(resolvedDefault !== undefined ? { default: resolvedDefault } : {}),
      });
    },
    targetType: (targetPlugin) => {
      onEditorDependentRead?.();
      if (
        typeof targetPlugin !== 'string' &&
        !isNominalPluginReference(targetPlugin)
      ) {
        throw new Error(
          `Plate plugin "${plugin.name}" schema references an invalid plugin descriptor.`
        );
      }

      const targetName =
        typeof targetPlugin === 'string' ? targetPlugin : targetPlugin.name;
      const index = targetBinding.names.indexOf(targetName);

      if (index === -1) return undefined;

      const matched = targetBinding.plugins[index];

      if (
        typeof targetPlugin !== 'string' &&
        getPluginSchemaFamily(targetPlugin) !== getPluginSchemaFamily(matched)
      ) {
        throw new Error(
          `Plate plugin "${plugin.name}" schema descriptor "${targetName}" does not match the installed plugin family.`
        );
      }

      return targetBinding.authoredTypes[index];
    },
  });
  const context: PluginSchemaContext = onEditorDependentRead
    ? Object.freeze({
        initialState: plugin.initialState,
        name: plugin.name,
        plugins,
        get targetElementTypes() {
          onEditorDependentRead();

          return targetBinding.authoredTypes;
        },
      })
    : Object.freeze({
        initialState: plugin.initialState,
        name: plugin.name,
        plugins,
        targetElementTypes: targetBinding.authoredTypes,
      });

  const result = Reflect.apply(declaration, undefined, [context]);

  if (!isPluginSchemaDeclaration(result)) {
    throw new Error(
      `Plate plugin "${plugin.name}" schema factory must return a declaration.`
    );
  }
  assertPluginSchemaKeys(plugin.name, result);

  return freezePluginDescriptorValue(result);
};

const compileMark = (key: string, mark: PluginSchemaMark): SchemaProperty => {
  if ('property' in mark) {
    const { key: _key, property: descriptor, ...options } = mark;

    return schema.textProperty(key, descriptor, {
      typeChange: 'preserve-if-allowed',
      ...options,
    });
  }

  return schema.textProperty(key, mark, {
    typeChange: 'preserve-if-allowed',
  });
};

/**
 * Resolve one exact authored property before schema publication.
 *
 * @internal
 */
const fromNullProtoEntries = <T>(
  entries: Iterable<readonly [string, T]>
): Record<string, T> => {
  const record: Record<string, T> = Object.create(null);

  for (const [key, value] of entries) {
    record[key] = value;
  }

  return record;
};

const hasOwnSchemaPropertyKey = (
  property: object
): property is SchemaProperty => Object.hasOwn(property, 'key');

export const getAuthoredPluginPropertyHandle = (
  editor: Editor,
  plugin: AnyBasePlugin,
  localId: string
): SchemaPropertyHandle | undefined => {
  const declaration = evaluatePluginSchemaDeclaration(editor, plugin);

  if (!declaration) return undefined;

  const elementProperties = declaration.element?.properties;
  const elementProperty =
    elementProperties && Object.hasOwn(elementProperties, localId)
      ? elementProperties[localId]
      : undefined;

  if (elementProperty) {
    return schema.handle.property(
      schema.elementProperty(localId, elementProperty, {
        target: Object.freeze({
          kind: 'type' as const,
          type: declaration.element?.type ?? plugin.name,
        }),
      })
    );
  }

  const declaredProperties = declaration.properties;
  const property =
    declaredProperties && Object.hasOwn(declaredProperties, localId)
      ? declaredProperties[localId]
      : undefined;

  if (!property) return undefined;

  return schema.handle.property(
    hasOwnSchemaPropertyKey(property)
      ? property
      : Object.freeze({ ...property, key: localId })
  );
};

const createDetachedPluginSchemaView = (
  editor: Editor,
  plugin: AnyBasePlugin,
  liveSchema: object
): Readonly<Record<PropertyKey, unknown>> | null => {
  if (plugin.enabled === false) return null;

  const isFactorySchema = typeof plugin.schema === 'function';
  let dependsOnEditor = false;
  let declaration: ReturnType<typeof evaluatePluginSchemaDeclaration>;

  if (isFactorySchema) {
    try {
      declaration = evaluatePluginSchemaDeclaration(editor, plugin, [], () => {
        dependsOnEditor = true;
      });
    } catch {
      return null;
    }
  } else {
    declaration = evaluatePluginSchemaDeclaration(editor, plugin, []);
  }

  if (
    isFactorySchema &&
    (dependsOnEditor ||
      !declaration ||
      declaration.element?.type !== undefined ||
      declaration.element?.properties !== undefined ||
      declaration.mark !== undefined)
  ) {
    return null;
  }

  if (
    declaration?.properties &&
    Object.keys(declaration.properties).length > 0
  ) {
    return null;
  }

  const properties: Record<string, SchemaPropertyHandle> = Object.create(null);

  if (declaration?.element?.properties) {
    for (const localId of Object.keys(declaration.element.properties)) {
      const handle = getAuthoredPluginPropertyHandle(editor, plugin, localId);

      if (handle) properties[localId] = handle;
    }
  }

  const detached: Record<PropertyKey, unknown> = Object.create(null);

  if (declaration?.element) {
    detached.type = Reflect.get(liveSchema, 'type');
  }
  if (declaration?.mark) {
    detached.key = Reflect.get(liveSchema, 'key');
  }
  detached.properties = Object.freeze(properties);

  return Object.freeze(detached);
};

export const createTrackedFormatContext = (
  editor: Editor,
  next: AnyBasePlugin,
  pluginContext: {
    readonly defineFormats: unknown;
    readonly schema?: unknown;
  },
  onSchemaFormatRead: () => void
) => {
  const cell: {
    active: boolean;
    detachedSchema: Readonly<Record<PropertyKey, unknown>> | null;
    liveEditor: Editor | null;
    liveNext: AnyBasePlugin | null;
    liveSchema: object | null;
    onSchemaFormatRead: (() => void) | null;
    schemaFormatRead: boolean;
    schemaReadSync: boolean;
    schemaTouched: boolean;
  } = {
    active: true,
    detachedSchema: null,
    liveEditor: editor,
    liveNext: next,
    liveSchema: pluginContext.schema as object,
    onSchemaFormatRead,
    schemaFormatRead: false,
    schemaReadSync: false,
    schemaTouched: false,
  };
  const markSchemaFormatRead = () => {
    cell.schemaFormatRead = true;
    cell.onSchemaFormatRead?.();
  };
  const formatSchemaProxy = new Proxy(
    Object.create(null) as Record<PropertyKey, unknown>,
    {
      get(_target, key) {
        if (!cell.active) {
          if (!cell.liveSchema) {
            return cell.detachedSchema
              ? Reflect.get(cell.detachedSchema, key)
              : undefined;
          }
          markSchemaFormatRead();

          return Reflect.get(cell.liveSchema, key);
        }
        cell.schemaReadSync = true;
        if (
          (key !== 'type' && key !== 'key') ||
          (key === 'type' &&
            cell.liveEditor &&
            cell.liveNext &&
            getCandidateApplicationElementType(
              cell.liveEditor,
              cell.liveNext
            ) !== undefined)
        ) {
          markSchemaFormatRead();
        }

        return cell.liveSchema ? Reflect.get(cell.liveSchema, key) : undefined;
      },
      getOwnPropertyDescriptor(_target, key) {
        if (!cell.liveSchema) {
          const descriptor = cell.detachedSchema
            ? Object.getOwnPropertyDescriptor(cell.detachedSchema, key)
            : undefined;

          return descriptor ? { ...descriptor, configurable: true } : undefined;
        }
        markSchemaFormatRead();

        return Object.getOwnPropertyDescriptor(cell.liveSchema, key);
      },
      has(_target, key) {
        if (!cell.liveSchema) {
          return cell.detachedSchema
            ? Reflect.has(cell.detachedSchema, key)
            : false;
        }
        markSchemaFormatRead();

        return Reflect.has(cell.liveSchema, key);
      },
      ownKeys() {
        if (!cell.liveSchema) {
          return cell.detachedSchema
            ? Reflect.ownKeys(cell.detachedSchema)
            : [];
        }
        markSchemaFormatRead();

        return Reflect.ownKeys(cell.liveSchema);
      },
    }
  );
  const context = Object.freeze({
    defineFormats: pluginContext.defineFormats,
    get schema() {
      cell.schemaTouched = true;

      return formatSchemaProxy;
    },
  });
  const finish = () => {
    cell.active = false;
    if (cell.schemaTouched && !cell.schemaReadSync) {
      markSchemaFormatRead();
    }
    if (
      cell.schemaTouched &&
      !cell.schemaFormatRead &&
      cell.liveSchema &&
      cell.liveEditor &&
      cell.liveNext
    ) {
      const detached = createDetachedPluginSchemaView(
        cell.liveEditor,
        cell.liveNext,
        cell.liveSchema
      );

      if (detached === null && cell.schemaTouched) {
        markSchemaFormatRead();
      } else {
        cell.detachedSchema = detached;
      }
    }
    if (!cell.schemaFormatRead) {
      cell.liveSchema = null;
      cell.liveEditor = null;
      cell.liveNext = null;
      cell.onSchemaFormatRead = null;
    }
  };

  return { context, finish };
};

type AuthoredElementSource = Readonly<{
  family: object | null;
  type: string | null;
}>;

const resolvePluginElementSource = (
  source: string,
  authoredSource: unknown,
  owner: string,
  elementTypes: ReadonlyMap<string, AuthoredElementSource>,
  references: PendingReference[]
) => {
  const target = elementTypes.get(source);

  if (!target) {
    throw new Error(
      `Plate plugin "${owner}" schema references missing or disabled plugin "${source}".`
    );
  }
  if (
    authoredSource !== undefined &&
    typeof authoredSource !== 'string' &&
    !isNominalPluginReference(authoredSource)
  ) {
    throw new Error(
      `Plate plugin "${owner}" schema references an invalid plugin descriptor.`
    );
  }
  if (
    authoredSource &&
    typeof authoredSource === 'object' &&
    isNominalPluginReference(authoredSource) &&
    getPluginSchemaFamily(authoredSource) !== target.family
  ) {
    throw new Error(
      `Plate plugin "${owner}" schema descriptor "${source}" does not match the installed plugin family.`
    );
  }
  if (!target.type) {
    throw new Error(
      `Plate plugin "${owner}" schema reference "${source}" does not own an element type.`
    );
  }
  references.push({ owner, target: source });

  return target.type;
};

type ResolveElementSource = (source: string, authoredSource: unknown) => string;

const lowerSchemaContentRule = (
  rule: SchemaContentRule,
  resolveSource: ResolveElementSource
): SchemaContentRule => {
  switch (rule.kind) {
    case 'type': {
      return 'source' in rule && typeof rule.source === 'string'
        ? Object.freeze({
            kind: 'type' as const,
            type: resolveSource(
              rule.source,
              getSchemaElementSourceReference(rule)
            ),
          })
        : rule;
    }
    case 'all':
    case 'any': {
      return Object.freeze({
        ...rule,
        rules: Object.freeze(
          rule.rules.map((child) =>
            lowerSchemaContentRule(child, resolveSource)
          )
        ),
      });
    }
    case 'not': {
      return Object.freeze({
        ...rule,
        rule: lowerSchemaContentRule(rule.rule, resolveSource),
      });
    }
    default: {
      return rule;
    }
  }
};

const findContentDefaultReference = (
  rule: SchemaContentRule,
  type: string,
  negated = false
): SchemaElementSourceReference | null => {
  switch (rule.kind) {
    case 'type': {
      return !negated && 'source' in rule && rule.source === type
        ? (rule as SchemaElementSourceReference)
        : null;
    }
    case 'not': {
      return findContentDefaultReference(rule.rule, type, !negated);
    }
    case 'all':
    case 'any': {
      for (const child of rule.rules) {
        const reference = findContentDefaultReference(child, type, negated);

        if (reference) return reference;
      }

      return null;
    }
    default: {
      return null;
    }
  }
};

const lowerSchemaContent = (
  content: SchemaContent,
  resolveSource: ResolveElementSource
): SchemaContent => {
  const resolvedTypes = new Map<unknown, string>();
  const trackingResolveSource: ResolveElementSource = (source, reference) => {
    const resolved = resolveSource(source, reference);

    if (reference !== undefined) resolvedTypes.set(reference, resolved);

    return resolved;
  };
  const defaultReference =
    content.default !== undefined && content.default !== 'text'
      ? findContentDefaultReference(content.allowed, content.default.type)
      : null;
  const allowed = lowerSchemaContentRule(
    content.allowed,
    trackingResolveSource
  );
  const defaultAuthoredReference = defaultReference
    ? getSchemaElementSourceReference(defaultReference)
    : undefined;

  return Object.freeze({
    ...content,
    allowed,
    ...(content.prefix
      ? {
          prefix: Object.freeze(
            content.prefix.map((slot) =>
              Object.freeze({
                ...slot,
                element:
                  typeof slot.element === 'string'
                    ? slot.element
                    : resolveSource(
                        slot.element.source,
                        getSchemaElementSourceReference(slot.element)
                      ),
              })
            )
          ),
        }
      : {}),
    ...(defaultReference &&
    content.default !== undefined &&
    content.default !== 'text'
      ? {
          default: Object.freeze({
            ...content.default,
            type:
              (defaultAuthoredReference !== undefined
                ? resolvedTypes.get(defaultAuthoredReference)
                : undefined) ??
              resolveSource(defaultReference.source, defaultAuthoredReference),
          }),
        }
      : {}),
  });
};

const lowerSchemaTarget = (
  target: SchemaTarget,
  resolveSource: ResolveElementSource,
  invalidSourceMessage: string
): SchemaTarget => {
  switch (target.kind) {
    case 'type': {
      return 'source' in target && typeof target.source === 'string'
        ? Object.freeze({
            kind: 'type' as const,
            type: resolveSource(
              target.source,
              getSchemaElementSourceReference(target)
            ),
          })
        : target;
    }
    case 'types': {
      if ('sources' in target && Array.isArray(target.sources)) {
        const authoredSources = getSchemaElementSourceReference(target);

        return Object.freeze({
          kind: 'types' as const,
          types: Object.freeze(
            target.sources.map((source, index) => {
              if (typeof source !== 'string') {
                throw new Error(invalidSourceMessage);
              }

              return resolveSource(
                source,
                Array.isArray(authoredSources)
                  ? authoredSources[index]
                  : undefined
              );
            })
          ),
        });
      }

      return target;
    }
    case 'and':
    case 'or': {
      return Object.freeze({
        ...target,
        targets: Object.freeze(
          target.targets.map((child) =>
            lowerSchemaTarget(child, resolveSource, invalidSourceMessage)
          )
        ),
      });
    }
    case 'not':
    case 'parent': {
      return Object.freeze({
        ...target,
        target: lowerSchemaTarget(
          target.target,
          resolveSource,
          invalidSourceMessage
        ),
      });
    }
    default: {
      return target;
    }
  }
};

const lowerPluginContent = (
  content: SchemaContent,
  owner: string,
  elementTypes: ReadonlyMap<string, AuthoredElementSource>,
  references: PendingReference[]
): SchemaContent =>
  lowerSchemaContent(content, (source, authoredSource) =>
    resolvePluginElementSource(
      source,
      authoredSource,
      owner,
      elementTypes,
      references
    )
  );

const lowerPluginTarget = (
  target: SchemaTarget,
  owner: string,
  elementTypes: ReadonlyMap<string, AuthoredElementSource>,
  references: PendingReference[]
): SchemaTarget =>
  lowerSchemaTarget(
    target,
    (source, authoredSource) =>
      resolvePluginElementSource(
        source,
        authoredSource,
        owner,
        elementTypes,
        references
      ),
    `Plate plugin "${owner}" schema relationship contains an invalid element source.`
  );

const lowerPluginProperty = <
  TProperty extends Readonly<{ target?: SchemaTarget }>,
>(
  property: TProperty,
  owner: string,
  elementTypes: ReadonlyMap<string, AuthoredElementSource>,
  references: PendingReference[]
): TProperty =>
  property.target
    ? Object.freeze({
        ...property,
        target: lowerPluginTarget(
          property.target,
          owner,
          elementTypes,
          references
        ),
      })
    : property;

const lowerPluginSchemaDeclaration = (
  declaration: PluginSchemaDeclaration,
  owner: string,
  elementTypes: ReadonlyMap<string, AuthoredElementSource>,
  references: PendingReference[]
): PluginSchemaDeclaration => {
  const element = 'element' in declaration ? declaration.element : undefined;
  const mark = 'mark' in declaration ? declaration.mark : undefined;
  const { properties } = declaration;
  const nextElement = element
    ? Object.freeze({
        ...element,
        ...(element.content
          ? {
              content: lowerPluginContent(
                element.content,
                owner,
                elementTypes,
                references
              ),
            }
          : {}),
        ...(element.contentRoots
          ? {
              contentRoots: Object.freeze(
                Object.fromEntries(
                  Object.entries(element.contentRoots).map(([slot, root]) => [
                    slot,
                    'allowed' in root
                      ? lowerPluginContent(
                          root,
                          owner,
                          elementTypes,
                          references
                        )
                      : Object.freeze({
                          ...root,
                          content: lowerPluginContent(
                            root.content,
                            owner,
                            elementTypes,
                            references
                          ),
                        }),
                  ])
                )
              ),
            }
          : {}),
      })
    : undefined;
  const nextMark =
    mark && 'property' in mark && mark.target
      ? Object.freeze({
          ...mark,
          target: lowerPluginTarget(
            mark.target,
            owner,
            elementTypes,
            references
          ),
        })
      : mark;
  const nextProperties = properties
    ? Object.freeze(
        Object.fromEntries(
          Object.entries(properties).map(([localId, property]) => [
            localId,
            lowerPluginProperty(property, owner, elementTypes, references),
          ])
        )
      )
    : undefined;
  const nextContentRoots = declaration.contentRoots
    ? Object.freeze(
        declaration.contentRoots.map((root) =>
          Object.freeze({
            ...root,
            content: lowerPluginContent(
              root.content,
              owner,
              elementTypes,
              references
            ),
            target: lowerPluginTarget(
              root.target,
              owner,
              elementTypes,
              references
            ),
          })
        )
      )
    : undefined;

  const nextRoots = declaration.roots
    ? Object.freeze(
        Object.fromEntries(
          Object.entries(declaration.roots).map(([rootName, content]) => [
            rootName,
            lowerPluginContent(content, owner, elementTypes, references),
          ])
        )
      )
    : undefined;

  return freezePluginDescriptorValue({
    ...declaration,
    ...(nextElement ? { element: nextElement } : {}),
    ...(nextMark ? { mark: nextMark } : {}),
    ...(nextProperties ? { properties: nextProperties } : {}),
    ...(nextContentRoots ? { contentRoots: nextContentRoots } : {}),
    ...(nextRoots ? { roots: nextRoots } : {}),
  }) as PluginSchemaDeclaration;
};

export const compilePlateModel = (editor: Editor): CompiledPlateModel => {
  const pluginList = getCompiledPlatePluginList(editor);
  const references: PendingReference[] = [];
  const declarations = new Map<string, PluginSchemaDeclaration | null>();

  pluginList.forEach((plugin) => {
    compileResolvedPluginTargetBinding(editor, plugin);
  });
  pluginList.forEach((plugin) => {
    declarations.set(
      plugin.name,
      evaluatePluginSchemaDeclaration(editor, plugin, references)
    );
  });
  const pluginsByName = new Map(
    pluginList.map((plugin) => [plugin.name, plugin])
  );
  const authoredElementTypes = new Map<string, AuthoredElementSource>();

  declarations.forEach((declaration, name) => {
    authoredElementTypes.set(
      name,
      Object.freeze({
        family: getPluginSchemaFamily(
          pluginsByName.get(name) ??
            failInvariant('Expected value to be defined')
        ),
        type:
          declaration && 'element' in declaration && declaration.element
            ? (declaration.element.type ?? name)
            : null,
      })
    );
  });
  declarations.forEach((declaration, name) => {
    if (!declaration) return;

    declarations.set(
      name,
      lowerPluginSchemaDeclaration(
        declaration,
        name,
        authoredElementTypes,
        references
      )
    );
  });
  pluginList.forEach((plugin) => {
    const targetBinding = getResolvedPluginTargetBinding(editor, plugin);

    targetBinding.plugins.forEach((targetPlugin) => {
      const declaration = declarations.get(targetPlugin.name);

      if (!declaration || !('element' in declaration) || !declaration.element) {
        throw new Error(
          `Plate plugin "${plugin.name}" targetPlugins entry "${targetPlugin.name}" does not own an element type.`
        );
      }
    });
  });
  references.forEach(({ owner, target: targetName }) => {
    const declaration = declarations.get(targetName);

    if (!declaration || !('element' in declaration) || !declaration.element) {
      throw new Error(
        `Plate plugin "${owner}" schema reference "${targetName}" does not own an element type.`
      );
    }
  });

  const elements: Record<string, SchemaElement> = Object.create(null);
  const bindingsByElementType = new Map<string, string>();
  const contentRoots: SchemaContentRootContribution[] = [];
  const properties: SchemaProperty[] = [];
  const roots: Record<string, SchemaContent> = Object.create(null);
  const bindingsByRootName = new Map<string, string>();
  const records: Record<string, RecordSetHandle | SchemaRecordSet> =
    Object.create(null);
  const bindingsByRecordSetName = new Map<string, string>();
  const contributions: Record<string, EditorSchemaContribution> =
    Object.create(null);
  const bindings = pluginList.map((plugin) => {
    const declaration = declarations.get(plugin.name) ?? null;
    if (
      declaration &&
      'element' in declaration &&
      declaration.element &&
      'mark' in declaration &&
      declaration.mark
    ) {
      throw new Error(
        `Plate plugin "${plugin.name}" cannot declare both schema.element and schema.mark.`
      );
    }
    const element =
      declaration && 'element' in declaration
        ? (declaration.element ?? null)
        : null;
    const mark =
      declaration && 'mark' in declaration ? (declaration.mark ?? null) : null;
    const elementType = element?.type ?? plugin.name;
    const propertyKey =
      mark && 'property' in mark ? (mark.key ?? plugin.name) : plugin.name;
    const declaredPropertyEntries = Object.freeze(
      Object.entries(declaration?.properties ?? {}).map(([localId, property]) =>
        Object.freeze({
          localId,
          property: Object.freeze({
            ...property,
            ...(hasOwnSchemaPropertyKey(property) ? {} : { key: localId }),
          }) as SchemaProperty,
        })
      )
    );
    const declaredProperties = Object.freeze(
      declaredPropertyEntries.map(({ property }) => property)
    );
    const declaredContentRoots = Object.freeze([
      ...(declaration?.contentRoots ?? []),
    ]);
    const elementPropertyKeys = Object.freeze(
      Object.keys(element?.properties ?? {})
    );
    const elementProperties = Object.freeze(
      Object.entries(element?.properties ?? {}).map(([key, value]) =>
        schema.elementProperty(key, value, {
          target: Object.freeze({ kind: 'type', type: elementType }),
        })
      )
    );
    const elementPropertyIds = Object.freeze(
      elementProperties.map((property) => schema.handle.property(property).id)
    );
    let textProperty: SchemaProperty | null = null;

    if (element) {
      if (Object.hasOwn(elements, elementType)) {
        const firstOwner = bindingsByElementType.get(elementType);

        throw new Error(
          `Plate plugins "${firstOwner}" and "${plugin.name}" both declare element type "${elementType}".`
        );
      }
      const {
        blockContent,
        type: _type,
        ...schemaElement
      } = element as typeof element & {
        blockContent?: boolean;
        type?: string;
      };
      const isInline =
        schemaElement.inline === true ||
        schemaElement.void === 'inline' ||
        schemaElement.void === 'markable-inline';
      const groups = [
        ...(schemaElement.groups ?? []),
        ...(!isInline && blockContent !== false
          ? [PLATE_BLOCK_CONTENT_SCHEMA_GROUP]
          : []),
      ];

      elements[elementType] = Object.freeze({
        ...schemaElement,
        ...(groups.length > 0
          ? { groups: Object.freeze([...new Set(groups)]) }
          : {}),
      });
      bindingsByElementType.set(elementType, plugin.name);
    }
    if (mark) {
      textProperty = compileMark(propertyKey, mark);
      properties.push(textProperty);
    }
    const propertyEntries = Object.freeze([
      ...elementProperties.map((property) =>
        Object.freeze({ localId: property.key, property })
      ),
      ...declaredPropertyEntries,
      ...(textProperty
        ? [Object.freeze({ localId: propertyKey, property: textProperty })]
        : []),
    ]);
    const pluginProperties = Object.freeze(
      propertyEntries.map(({ property }) => property)
    );
    const propertyHandles: Record<string, SchemaPropertyHandle> =
      Object.create(null);

    for (const { localId, property } of propertyEntries) {
      if (propertyHandles[localId]) {
        throw new Error(
          `Plate plugin "${plugin.name}" owns more than one schema property named "${localId}".`
        );
      }
      propertyHandles[localId] = schema.handle.property(property);
    }
    const additionalPropertyHandles = Object.freeze(
      fromNullProtoEntries(
        propertyEntries.flatMap(({ localId }) =>
          textProperty && localId === propertyKey
            ? []
            : [[localId, propertyHandles[localId]] as const]
        )
      )
    );
    const schemaProperties = Object.freeze([
      ...declaredProperties,
      ...(textProperty ? [textProperty] : []),
    ]);
    // A Plite plugin's schema lists its properties, so their local ids are
    // indexes; only a property declared under the plugin's key is primary.
    const ownsPropertyKey = Object.hasOwn(propertyHandles, propertyKey);

    const declaredRootEntries = Object.entries(declaration?.roots ?? {});
    const declaredRoots: Record<string, SchemaContent> = Object.create(null);

    for (const [rootName, content] of declaredRootEntries) {
      if (rootName.length === 0 || rootName === 'main') {
        throw new Error(
          `Plate plugin "${plugin.name}" cannot declare reserved or empty root "${rootName}".`
        );
      }
      if (Object.hasOwn(roots, rootName)) {
        const firstOwner = bindingsByRootName.get(rootName);

        throw new Error(
          `Plate plugins "${firstOwner}" and "${plugin.name}" both declare named root "${rootName}".`
        );
      }
      roots[rootName] = content;
      declaredRoots[rootName] = content;
      bindingsByRootName.set(rootName, plugin.name);
    }

    const declaredRecordEntries = Object.entries(declaration?.records ?? {});
    const declaredRecords: Record<string, RecordSetHandle | SchemaRecordSet> =
      Object.create(null);

    for (const [recordSetName, recordSpec] of declaredRecordEntries) {
      if (recordSetName.length === 0) {
        throw new Error(
          `Plate plugin "${plugin.name}" cannot declare an empty record set name.`
        );
      }
      if (Object.hasOwn(records, recordSetName)) {
        const firstOwner = bindingsByRecordSetName.get(recordSetName);

        throw new Error(
          `Plate plugins "${firstOwner}" and "${plugin.name}" both declare record set "${recordSetName}".`
        );
      }
      records[recordSetName] = recordSpec;
      declaredRecords[recordSetName] = recordSpec;
      bindingsByRecordSetName.set(recordSetName, plugin.name);
    }

    properties.push(...declaredProperties);
    contentRoots.push(...declaredContentRoots);
    contributions[plugin.name] = Object.freeze({
      ...(declaredContentRoots.length > 0
        ? { contentRoots: declaredContentRoots }
        : {}),
      ...(element
        ? {
            elements: Object.freeze({
              [elementType]: elements[elementType],
            }),
          }
        : {}),
      ...(schemaProperties.length > 0 ? { properties: schemaProperties } : {}),
      ...(declaredRecordEntries.length > 0
        ? { records: Object.freeze(declaredRecords) }
        : {}),
      ...(declaredRootEntries.length > 0
        ? { roots: Object.freeze(declaredRoots) }
        : {}),
    });

    return Object.freeze({
      elementPropertyKeys: Object.freeze([
        ...elementPropertyKeys,
        ...declaredProperties.flatMap((property) =>
          property.placement === 'element' && typeof property.key === 'string'
            ? [property.key]
            : []
        ),
      ]),
      elementType: element ? elementType : null,
      family: getPluginSchemaFamily(plugin),
      kind: element ? 'element' : mark ? 'mark' : 'none',
      name: plugin.name,
      propertyKey: ownsPropertyKey ? propertyKey : null,
      propertyHandles: Object.freeze(propertyHandles),
      properties: pluginProperties,
      propertyIds: Object.freeze([
        ...elementPropertyIds,
        ...declaredProperties.map(
          (property) => schema.handle.property(property).id
        ),
      ]),
      referencedNames: Object.freeze(
        references
          .filter((reference) => reference.owner === plugin.name)
          .map((reference) => reference.target)
      ),
      schema: Object.freeze({
        ...(element ? { type: elementType } : {}),
        ...(mark ? { key: propertyKey } : {}),
        properties: additionalPropertyHandles,
      }),
      textPropertyId: textProperty
        ? schema.handle.property(textProperty).id
        : null,
    }) satisfies CompiledModelBinding;
  });
  const byKey: Record<string, CompiledModelBinding> = Object.create(null);
  const byName: Record<string, CompiledModelBinding> = Object.create(null);
  const byType: Record<string, CompiledModelBinding> = Object.create(null);

  for (const binding of bindings) {
    byName[binding.name] = binding;
    if (binding.propertyKey) {
      const existing = byKey[binding.propertyKey];

      if (existing) {
        throw new Error(
          `Plate plugins "${existing.name}" and "${binding.name}" both own mark/property key "${binding.propertyKey}".`
        );
      }
      byKey[binding.propertyKey] = binding;
    }
  }

  for (const binding of bindings) {
    if (!binding.elementType) continue;
    const existing = byType[binding.elementType];

    if (existing) {
      throw new Error(
        `Plate plugins "${existing.name}" and "${binding.name}" both own element type "${binding.elementType}".`
      );
    }
    byType[binding.elementType] = binding;
  }
  for (const reference of references) {
    const target = byName[reference.target];

    if (target?.kind !== 'element') {
      throw new Error(
        `Plate plugin "${reference.owner}" schema reference "${reference.target}" is not an element plugin.`
      );
    }
  }

  return Object.freeze({
    bindings: Object.freeze(bindings),
    byKey: Object.freeze(byKey),
    byName: Object.freeze(byName),
    byType: Object.freeze(byType),
    contribution: Object.freeze({
      contentRoots: Object.freeze(contentRoots),
      elements: Object.freeze(elements),
      groups: Object.freeze({
        [PLATE_BLOCK_CONTENT_SCHEMA_GROUP]: Object.freeze({}),
      }),
      properties: Object.freeze(properties),
      ...(Object.keys(records).length > 0
        ? { records: Object.freeze(records) }
        : {}),
      ...(Object.keys(roots).length > 0 ? { roots: Object.freeze(roots) } : {}),
    }),
    contributions: Object.freeze(contributions),
    revision: Object.freeze({}),
  });
};

type SchemaElementSourceReference = Readonly<{
  kind: 'type';
  source: string;
  type: string;
}>;

const assertApplicationDescriptorFamily = (
  reference: unknown,
  source: string,
  family: object | null,
  owner: 'override' | 'relationship'
) => {
  if (reference === undefined || typeof reference === 'string') return;
  if (!isNominalPluginReference(reference)) {
    throw new Error(
      `Editor schema ${owner} references an invalid plugin descriptor.`
    );
  }
  if (getPluginSchemaFamily(reference) !== family) {
    throw new Error(
      `Editor schema ${owner} descriptor "${source}" does not match the installed plugin family.`
    );
  }
};

const resolveApplicationElementSourceByName = (
  model: CompiledPlateModel,
  source: string,
  reference: unknown
) => {
  const binding = model.byName[source];

  if (!binding?.elementType) {
    throw new Error(
      `Editor schema relationship references missing element plugin "${source}".`
    );
  }
  assertApplicationDescriptorFamily(
    reference,
    source,
    binding.family,
    'relationship'
  );

  return binding.elementType;
};

const lowerApplicationContent = (
  model: CompiledPlateModel,
  content: SchemaContent
): SchemaContent =>
  lowerSchemaContent(content, (source, authoredSource) =>
    resolveApplicationElementSourceByName(model, source, authoredSource)
  );

const lowerApplicationTarget = (
  model: CompiledPlateModel,
  target: SchemaTarget
): SchemaTarget =>
  lowerSchemaTarget(
    target,
    (source, authoredSource) =>
      resolveApplicationElementSourceByName(model, source, authoredSource),
    'Editor schema relationship contains an invalid element source.'
  );

/**
 * Lower one closed editor policy against the authored plugin model.
 *
 * @internal
 */
export const compileEditorApplicationSchema = (
  model: CompiledPlateModel,
  policy: EditorApplicationSchema | undefined
):
  | Readonly<{
      contribution: EditorSchemaContribution;
      root?: SchemaContent;
    }>
  | undefined => {
  if (!policy) return undefined;

  const { root } = policy;

  if (
    root !== undefined &&
    (typeof root !== 'object' ||
      root === null ||
      !Number.isInteger((root.min ?? 0) + (root.prefix?.length ?? 0)) ||
      (root.min ?? 0) + (root.prefix?.length ?? 0) < 1)
  ) {
    throw new TypeError(
      'Editor application schema root min must be a positive integer.'
    );
  }

  const overrides: EditorSchemaOverride[] = [];

  for (const input of policy.overrides ?? []) {
    const { source } = input;
    const binding = model.byName[source];

    if (!binding) {
      throw new Error(
        `Editor schema override references missing plugin "${source}".`
      );
    }
    assertApplicationDescriptorFamily(
      getSchemaElementSourceReference(input) ?? input.source,
      source,
      binding.family,
      'override'
    );
    if (input.element) {
      if (!binding.elementType) {
        throw new Error(
          `Editor schema override references non-element plugin "${source}".`
        );
      }
      overrides.push(
        Object.freeze({
          ...input.element,
          ...(input.element.content
            ? {
                content: lowerApplicationContent(model, input.element.content),
              }
            : {}),
          element: binding.elementType,
          kind: 'element' as const,
          source,
        })
      );
    }
    for (const [localId, propertyOverride] of Object.entries(
      input.properties ?? {}
    )) {
      const handle = binding.propertyHandles[localId];

      if (!handle) {
        throw new Error(
          `Editor schema override references unknown property "${source}.${localId}".`
        );
      }
      overrides.push(
        Object.freeze({
          id: handle.id,
          kind: 'property' as const,
          source,
          ...(Object.hasOwn(propertyOverride, 'target')
            ? {
                target: propertyOverride.target
                  ? lowerApplicationTarget(model, propertyOverride.target)
                  : null,
              }
            : {}),
        })
      );
    }
  }

  const properties = Object.entries(policy.properties ?? {}).map(
    ([localId, property]) => {
      const authored = Object.freeze({
        ...property,
        ...(hasOwnSchemaPropertyKey(property) ? {} : { key: localId }),
      }) as SchemaProperty;
      const lowered = {
        ...authored,
        ...(authored.target
          ? { target: lowerApplicationTarget(model, authored.target) }
          : {}),
      } as SchemaProperty;

      return schema.handle.property(lowered).id ===
        schema.handle.property(authored).id
        ? Object.freeze(lowered)
        : preserveCompiledSchemaPropertyIdentity(lowered, authored);
    }
  );

  return Object.freeze({
    contribution: Object.freeze({
      ...(overrides.length > 0 ? { overrides: Object.freeze(overrides) } : {}),
      ...(properties.length > 0
        ? { properties: Object.freeze(properties) }
        : {}),
    }),
    ...(root !== undefined
      ? { root: lowerApplicationContent(model, root) }
      : {}),
  });
};

/**
 * Materialize final element handles without rewriting authored contributions.
 *
 * @internal
 */
export const applyEditorApplicationSchema = (
  model: CompiledPlateModel,
  applicationSchema: EditorSchemaContribution | undefined
): CompiledPlateModel => {
  if (!applicationSchema?.overrides?.length) return model;

  const finalTypes = new Map<string, string>();
  for (const override of applicationSchema.overrides) {
    if (override.kind === 'property') continue;
    if (!override.type) continue;
    const { source } = override;

    if (finalTypes.has(source)) {
      throw new Error(
        `Editor schema overrides element type for plugin "${source}" more than once.`
      );
    }
    finalTypes.set(source, override.type);
  }

  const bindings = model.bindings.map((binding) => {
    const type = finalTypes.get(binding.name);
    const { propertyHandles } = binding;
    const { propertyKey } = binding;

    if (type && (!binding.elementType || !binding.schema.type)) {
      throw new Error(
        `Editor schema override references non-element plugin "${binding.name}".`
      );
    }

    return Object.freeze({
      ...binding,
      elementType: type ?? binding.elementType,
      propertyHandles,
      propertyKey,
      schema: Object.freeze({
        ...binding.schema,
        ...(binding.kind === 'mark'
          ? {
              key: propertyKey ?? failInvariant('Expected value to be defined'),
            }
          : {}),
        properties: Object.freeze(
          fromNullProtoEntries(
            Object.keys(binding.schema.properties).map(
              (localId) => [localId, propertyHandles[localId]] as const
            )
          )
        ),
        ...(type ? { type } : {}),
      }),
    });
  });
  const byName: Record<string, CompiledModelBinding> = Object.create(null);
  const byType: Record<string, CompiledModelBinding> = Object.create(null);
  const byKey: Record<string, CompiledModelBinding> = Object.create(null);

  for (const binding of bindings) {
    byName[binding.name] = binding;
    if (binding.propertyKey) byKey[binding.propertyKey] = binding;
    if (!binding.elementType) continue;
    const previous = byType[binding.elementType];

    if (previous) {
      throw new Error(
        `Editor schema element type "${binding.elementType}" is owned by both "${previous.name}" and "${binding.name}" after overrides.`
      );
    }
    byType[binding.elementType] = binding;
  }

  return Object.freeze({
    ...model,
    bindings: Object.freeze(bindings),
    byKey: Object.freeze(byKey),
    byName: Object.freeze(byName),
    byType: Object.freeze(byType),
  });
};

export const attachPlateModelPublication = (
  editor: object,
  compiledSchema: CompiledEditorSchema,
  publication: PlateModelPublication
) => {
  const owner = getPlateRuntimeOwner(editor);
  let publications = PLATE_MODEL_PUBLICATIONS.get(owner);

  if (!publications) {
    publications = new WeakMap();
    PLATE_MODEL_PUBLICATIONS.set(owner, publications);
  }
  publications.set(compiledSchema, publication);
  clearPlateRuntimeCandidate(editor);
};

export const clearPlateModelPublication = (editor: object) => {
  const owner = getPlateRuntimeOwner(editor);

  PLATE_MODEL_PUBLICATIONS.delete(owner);
  detachedPublicationSchemas.delete(owner);
};

export const getPlateModelPublication = (
  editor: object,
  compiledSchema?: CompiledEditorSchema
) => {
  const owner = getPlateRuntimeOwner(editor);
  const publications = PLATE_MODEL_PUBLICATIONS.get(owner);

  if (!publications) return undefined;

  const targetSchema =
    compiledSchema ??
    detachedPublicationSchemas.get(owner) ??
    getCompiledEditorSchema(owner);

  return publications.get(targetSchema);
};

export const withPlateModelPublicationSchema = <T>(
  editor: object,
  compiledSchema: CompiledEditorSchema,
  run: () => T
): T => {
  const owner = getPlateRuntimeOwner(editor);
  const previous = detachedPublicationSchemas.get(owner);

  detachedPublicationSchemas.set(owner, compiledSchema);
  try {
    return run();
  } finally {
    if (previous) detachedPublicationSchemas.set(owner, previous);
    else detachedPublicationSchemas.delete(owner);
  }
};

/**
 * Runtime projection compiled from the installed Plate model.
 *
 * @internal
 */
export const getPlateRuntime = (editor: object): PlateRuntime => {
  const publication = getPlateModelPublication(editor);

  if (publication) return publication;
  const candidate = getPlateRuntimeCandidate(editor);

  if (candidate) return candidate;
  throw new Error('Plate runtime is not installed.');
};

export const getCompiledPlateModel = (editor: object) =>
  candidateModels.get(getPlateRuntimeOwner(editor)) ??
  getPlateModelPublication(editor)?.model ??
  EMPTY_MODEL;

export const getCompiledPlateModelBinding = (
  editor: object,
  plugin: Readonly<{ name: string }> | string
) =>
  getCompiledPlateModel(editor).byName[
    typeof plugin === 'string' ? plugin : plugin.name
  ];

export const getCompiledPlatePluginList = (editor: object) =>
  candidatePluginSets.get(getPlateRuntimeOwner(editor))?.list ??
  getPlateRuntime(editor).pluginList;

export const hasCompiledPlatePluginCandidate = (editor: object) =>
  candidatePluginSets.has(getPlateRuntimeOwner(editor));

export const hasCompiledPlateModelCandidate = (editor: object) =>
  candidateModels.has(getPlateRuntimeOwner(editor));

export function getCompiledPlatePlugin<
  P extends AnyBasePlugin & PluginReference,
>(editor: object, plugin: P): BasePlugin<DefinitionOf<P>> | undefined;
export function getCompiledPlatePlugin(
  editor: object,
  plugin: string
): AnyBasePlugin | undefined;
export function getCompiledPlatePlugin(
  editor: object,
  plugin: PluginReference | string
): unknown {
  const owner = getPlateRuntimeOwner(editor);
  const name = typeof plugin === 'string' ? plugin : plugin.name;

  return candidatePluginSets.has(owner)
    ? (
        candidatePluginSets.get(owner) ??
        failInvariant('Expected value to be defined')
      ).byName[name]
    : getPlateRuntime(editor).plugins[name];
}

/**
 * Resolve an installed element owner from persisted node identity.
 *
 * @internal
 */
export const getCompiledPlatePluginByType = (
  editor: object,
  type: string
): AnyBasePlugin | undefined => {
  const binding = getCompiledPlateModel(editor).byType[type];

  return binding ? getCompiledPlatePlugin(editor, binding.name) : undefined;
};

/**
 * Resolve an installed mark owner from persisted property identity.
 *
 * @internal
 */
export const getCompiledPlatePluginByKey = (
  editor: object,
  key: string
): AnyBasePlugin | undefined => {
  const binding = getCompiledPlateModel(editor).byKey[key];

  return binding ? getCompiledPlatePlugin(editor, binding.name) : undefined;
};

export const getCompiledPlateContainerTypes = (editor: object) =>
  getPlateRuntime(editor).pluginCache.node.containerTypes;

export const getCompiledPlatePluginApi = (
  editor: object,
  plugin: AnyBasePlugin | PluginReference | string
) =>
  getPlateModelPublication(editor)?.apiByPlugin[
    typeof plugin === 'string' ? plugin : plugin.name
  ];

export const isResolvingPlatePlugin = (editor: object, plugin: AnyBasePlugin) =>
  resolvingPlugins.get(getPlateRuntimeOwner(editor)) === plugin;

export const setCompiledPlatePluginCandidate = (
  editor: object,
  plugin: AnyBasePlugin
) => {
  const owner = getPlateRuntimeOwner(editor);
  const candidate = candidatePluginSets.get(owner);

  if (!candidate) return;
  const index = candidate.indexByName.get(plugin.name);

  if (index === undefined) {
    candidate.indexByName.set(plugin.name, candidate.list.length);
    candidate.list.push(plugin);
  } else {
    candidate.list[index] = plugin;
  }
  candidate.byName[plugin.name] = plugin;
};

export const withCompiledPlatePluginCandidate = <T>(
  editor: object,
  list: readonly AnyBasePlugin[],
  run: () => T
): T => {
  const owner = getPlateRuntimeOwner(editor);
  const previous = candidatePluginSets.get(owner);
  const byName: Record<string, AnyBasePlugin> = Object.create(null);
  const indexByName = new Map<string, number>();

  list.forEach((plugin, index) => {
    byName[plugin.name] = plugin;
    indexByName.set(plugin.name, index);
  });
  candidatePluginSets.set(owner, { byName, indexByName, list: [...list] });
  try {
    return run();
  } finally {
    if (previous) candidatePluginSets.set(owner, previous);
    else candidatePluginSets.delete(owner);
  }
};

export const withCompiledPlateModelCandidate = <T>(
  editor: object,
  model: CompiledPlateModel,
  run: () => T
): T => {
  const owner = getPlateRuntimeOwner(editor);
  const previous = candidateModels.get(owner);

  candidateModels.set(owner, model);
  try {
    return run();
  } finally {
    if (previous) candidateModels.set(owner, previous);
    else candidateModels.delete(owner);
  }
};

export const withResolvingPlatePlugin = <T>(
  editor: object,
  plugin: AnyBasePlugin,
  run: () => T
): T => {
  const owner = getPlateRuntimeOwner(editor);
  const previous = resolvingPlugins.get(owner);

  resolvingPlugins.set(owner, plugin);
  try {
    return run();
  } finally {
    if (previous) resolvingPlugins.set(owner, previous);
    else resolvingPlugins.delete(owner);
  }
};
