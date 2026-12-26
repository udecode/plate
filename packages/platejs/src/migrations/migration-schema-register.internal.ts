import {
  BUILTIN_PLUGIN_METADATA,
  type BuiltInElementSpec,
  type BuiltInPluginMetadata,
  type BuiltInPropertySpec,
} from './migration-builtins.internal';
import { isPlainRecord } from './migration-envelope.internal';
import {
  getPluginRefKey,
  type MigrationPluginEntry,
  normalizePluginTargetOption,
  parseContentSpec,
  parseCustomElementDef,
  parsePropertyDescriptor,
  parsePropertyKeySpec,
  resolvePluginTypeName,
} from './migration-schema-parse.internal';
import {
  type CompiledMigrationContent,
  type CompiledMigrationElement,
  type CompiledMigrationProperty,
  type CompiledModelBinding,
  type CompiledRecordSetSpec,
  defaultTextContent,
  lowerSchemaTargetSpec,
  type MigrationSchemaConfig,
  parseRecordSets,
} from './migration-schema-types.internal';

export interface RegisteredMigrationSchema {
  readonly elementProperties: readonly CompiledMigrationProperty[];
  readonly elements: ReadonlyMap<string, CompiledMigrationElement>;
  readonly modelBindings: readonly CompiledModelBinding[];
  readonly recordSets: ReadonlyMap<string, CompiledRecordSetSpec>;
  readonly textProperties: readonly CompiledMigrationProperty[];
}

const isBuiltInPluginEntry = (entry: MigrationPluginEntry): boolean =>
  Object.hasOwn(BUILTIN_PLUGIN_METADATA, entry.key) &&
  (entry.isBuiltIn || !entry.hasExplicitSchema);

const resolveBuiltInPropTarget = (
  propSpec: BuiltInPropertySpec,
  targetPluginsOption: readonly string[] | undefined
): unknown => {
  if (propSpec.placement !== 'element') return null;
  if (targetPluginsOption) return { kind: 'types', types: targetPluginsOption };
  if (propSpec.targetTypes === 'all-blocks') {
    return { group: 'block', kind: 'group' };
  }
  if (propSpec.targetTypes === 'all-elements') return { kind: 'all' };

  return Array.isArray(propSpec.targetTypes)
    ? { kind: 'types', types: propSpec.targetTypes }
    : null;
};

const compileBuiltInElement = (
  spec: BuiltInElementSpec,
  type: string
): CompiledMigrationElement => {
  const contentRoots: Record<
    string,
    Readonly<{ content: CompiledMigrationContent; ownership: string }>
  > = {};

  for (const [slot, cr] of Object.entries(spec.contentRoots ?? {})) {
    contentRoots[slot] = {
      content: {
        allowedElementTypes: cr.allowedElementTypes,
        allowsText: cr.allowsText,
        allowsUnknownElements: cr.allowsUnknownElements,
        default: cr.allowsText
          ? 'text'
          : cr.allowedElementTypes[0]
            ? { type: cr.allowedElementTypes[0] }
            : null,
        max: null,
        min: 0,
      },
      ownership: cr.ownership,
    };
  }

  return {
    behavior: {
      ...(spec.contentMarks === false ? { contentMarks: false } : {}),
      inline: spec.inline === true,
      object: spec.object === true,
      void: spec.void === true,
      voidKind: spec.voidKind ?? null,
    },
    content: spec.content
      ? {
          allowedElementTypes: spec.content.allowedElementTypes,
          allowsText: spec.content.allowsText,
          allowsUnknownElements: spec.content.allowsUnknownElements,
          default: spec.content.default ?? null,
          max: spec.content.max ?? null,
          min: spec.content.min ?? 0,
        }
      : defaultTextContent(false),
    contentRoots,
    groups: new Set(spec.groups ?? ['element']),
    type,
  };
};

const makeSchemaContext = (
  entry: MigrationPluginEntry,
  entryByKey: ReadonlyMap<string, MigrationPluginEntry>,
  resolveType: (ref: unknown) => string | undefined
) => ({
  name: entry.key,
  options: entry.options,
  plugins: {
    blockContent: (opts?: Readonly<Record<string, unknown>>) => ({
      ...opts,
      allowed: { kind: 'openBlocks' },
    }),
    elementType: resolveType,
    has: (ref: unknown) => {
      const k = getPluginRefKey(ref);

      return k ? entryByKey.has(k) : false;
    },
    options: (ref: unknown) => {
      const k = getPluginRefKey(ref);

      return k ? entryByKey.get(k)?.options : undefined;
    },
    targetType: resolveType,
    type: resolveType,
    types: (...refs: readonly unknown[]) =>
      refs.map(resolveType).filter((t): t is string => Boolean(t)),
  },
  targetElementTypes:
    normalizePluginTargetOption(entry.options.targetPlugins) ?? [],
});

export const registerMigrationPlugins = (
  flattened: readonly MigrationPluginEntry[],
  elementTypeOverrideByKey: ReadonlyMap<string, string>,
  schemaConfig?: MigrationSchemaConfig
): RegisteredMigrationSchema => {
  const elements = new Map<string, CompiledMigrationElement>();
  const elementProperties: CompiledMigrationProperty[] = [];
  const textProperties: CompiledMigrationProperty[] = [];
  const recordSets = new Map<string, CompiledRecordSetSpec>();
  const modelBindings: CompiledModelBinding[] = [];
  const bindingByFamily = new Map<string, CompiledModelBinding>();
  let propCounter = 0;

  const nextPropId = (owner: string, key: string, placement: string) =>
    `${owner}:${placement}:${key}:${(propCounter += 1)}`;
  const addProp = (prop: CompiledMigrationProperty) => {
    if (prop.placement === 'element') elementProperties.push(prop);
    else textProperties.push(prop);
  };

  const registerBuiltInProps = (
    owner: string,
    propSpecs: readonly BuiltInPropertySpec[],
    resolveTarget: (propSpec: BuiltInPropertySpec) => unknown
  ): readonly string[] =>
    propSpecs.map((spec) => {
      const id = nextPropId(
        owner,
        typeof spec.key === 'string' ? spec.key : spec.key.prefix,
        spec.placement
      );

      addProp({
        id,
        key: spec.key,
        owner,
        placement: spec.placement,
        ...(spec.role ? { role: spec.role } : {}),
        target: resolveTarget(spec),
        ...(spec.unique ? { unique: true } : {}),
        value: {
          ...(spec.default !== undefined ? { default: spec.default } : {}),
          kind: spec.kind,
          omitDefault: spec.omitDefault,
          required: spec.required,
          ...(spec.validate ? { validate: spec.validate } : {}),
          ...(spec.values ? { values: spec.values } : {}),
        },
      });

      return id;
    });

  const registerBuiltInFamily = (
    name: string,
    meta: BuiltInPluginMetadata,
    overrideType?: string,
    targetTypes?: readonly string[]
  ) => {
    const resolvedType = overrideType ?? meta.element?.type;
    const ids: string[] = [];

    if (meta.element && resolvedType) {
      elements.set(
        resolvedType,
        compileBuiltInElement(meta.element, resolvedType)
      );
      ids.push(
        ...registerBuiltInProps(
          resolvedType,
          meta.element.properties ?? [],
          () => ({ kind: 'type', type: resolvedType })
        )
      );
    }
    if (meta.properties) {
      ids.push(
        ...registerBuiltInProps(meta.family, meta.properties, (p) =>
          resolveBuiltInPropTarget(p, targetTypes)
        )
      );
    }
    bindingByFamily.set(meta.family, {
      ...(meta.element ? { elementType: resolvedType } : {}),
      family: meta.family,
      name,
      propertyIds: ids,
      ...(meta.propertyKey ? { propertyKey: meta.propertyKey } : {}),
    });
  };

  if (!flattened.some((e) => e.key === 'paragraph')) {
    registerBuiltInFamily('paragraph', BUILTIN_PLUGIN_METADATA.paragraph);
  }

  const presentKeys = new Set(flattened.map((e) => e.key));
  const builtInEntries = flattened.filter(isBuiltInPluginEntry);

  for (const entry of builtInEntries) {
    for (const depKey of BUILTIN_PLUGIN_METADATA[entry.key].autoDependencies ??
      []) {
      if (presentKeys.has(depKey)) continue;
      presentKeys.add(depKey);
      const depMeta = BUILTIN_PLUGIN_METADATA[depKey];

      if (depMeta) registerBuiltInFamily(depKey, depMeta);
    }
  }
  for (const entry of builtInEntries) {
    const meta = BUILTIN_PLUGIN_METADATA[entry.key];

    registerBuiltInFamily(
      entry.key,
      meta,
      elementTypeOverrideByKey.get(entry.key) ??
        entry.nodeType ??
        meta.element?.type,
      normalizePluginTargetOption(entry.options.targetPlugins)
    );
  }

  const entryByKey = new Map(flattened.map((e) => [e.key, e] as const));
  const resolveTargetType = (
    ref: unknown,
    fallback: boolean
  ): string | undefined => {
    const key = getPluginRefKey(ref);

    if (key) {
      return (
        elementTypeOverrideByKey.get(key) ??
        entryByKey.get(key)?.nodeType ??
        BUILTIN_PLUGIN_METADATA[key]?.element?.type ??
        (fallback ? resolvePluginTypeName(ref) : undefined) ??
        key
      );
    }

    return fallback ? resolvePluginTypeName(ref) : undefined;
  };
  const lowerTarget = (spec: unknown) =>
    lowerSchemaTargetSpec(spec, (ref) => resolveTargetType(ref, true));

  const registerDeclaredProperties = (
    entries: ReadonlyArray<readonly [string, unknown]>,
    owner: string,
    reservedErrorOwner: string,
    collectIds?: string[]
  ) => {
    for (const [propName, rawProp] of entries) {
      if (!isPlainRecord(rawProp)) continue;
      const placement = rawProp.placement === 'text' ? 'text' : 'element';
      const keySpec = parsePropertyKeySpec(rawProp.key, propName);

      if (placement === 'element' && keySpec === 'id') {
        throw new Error(
          `${reservedErrorOwner} cannot declare reserved key "id" as an element property.`
        );
      }
      const id = nextPropId(
        owner,
        typeof keySpec === 'string' ? keySpec : keySpec.prefix,
        placement
      );

      collectIds?.push(id);
      addProp({
        id,
        key: keySpec,
        owner,
        placement,
        ...(rawProp.role === 'metadata' || rawProp.role === 'content'
          ? { role: rawProp.role }
          : {}),
        target: lowerTarget(rawProp.target ?? null),
        ...(rawProp.unique === true ? { unique: true } : {}),
        value: parsePropertyDescriptor(rawProp.value ?? rawProp),
      });
    }
  };

  const allBlockTypes = [...elements.values()]
    .filter((el) => !el.behavior.inline)
    .map((el) => el.type);

  for (const entry of flattened) {
    if (isBuiltInPluginEntry(entry)) continue;
    const ids: string[] = [];
    let elType: string | undefined;
    let registeredAnyElement = false;
    const schemaCtx = entry.rawSchemas.some((s) => typeof s === 'function')
      ? makeSchemaContext(entry, entryByKey, (r) => resolveTargetType(r, false))
      : undefined;

    for (const rawSchemaItem of entry.rawSchemas) {
      const rawSchema =
        typeof rawSchemaItem === 'function'
          ? (rawSchemaItem as (ctx: unknown) => unknown)(schemaCtx)
          : rawSchemaItem;

      if (!isPlainRecord(rawSchema)) continue;
      let itemElType: string | undefined;

      if (isPlainRecord(rawSchema.element)) {
        const el = rawSchema.element;
        const rawElType =
          typeof el.type === 'string' && el.type.length > 0
            ? el.type
            : undefined;

        itemElType =
          (rawElType === undefined || rawElType === entry.nodeType
            ? elementTypeOverrideByKey.get(entry.key)
            : undefined) ??
          rawElType ??
          entry.nodeType ??
          entry.key;
        elType ??= itemElType;
        registeredAnyElement = true;
        elements.set(
          itemElType,
          parseCustomElementDef(el, itemElType, allBlockTypes)
        );
        if (isPlainRecord(el.properties)) {
          const propEntries = Object.entries(el.properties).map(
            ([k, v]) =>
              [
                k,
                {
                  key: k,
                  placement: 'element',
                  target: { kind: 'type', type: itemElType },
                  value: v,
                },
              ] as const
          );

          registerDeclaredProperties(
            propEntries,
            entry.key,
            `Plugin "${entry.key}"`,
            ids
          );
        }
      }

      for (const cr of Array.isArray(rawSchema.contentRoots)
        ? rawSchema.contentRoots
        : []) {
        if (!isPlainRecord(cr)) continue;
        const slot = typeof cr.slot === 'string' ? cr.slot : entry.key;
        const targetType =
          isPlainRecord(cr.target) && typeof cr.target.type === 'string'
            ? cr.target.type
            : (itemElType ?? elType);
        const el = targetType ? elements.get(targetType) : undefined;

        if (!el || !targetType) continue;
        elements.set(targetType, {
          ...el,
          contentRoots: {
            ...el.contentRoots,
            [slot]: {
              content: parseContentSpec(cr.content, allBlockTypes),
              ownership:
                typeof cr.ownership === 'string' ? cr.ownership : 'exclusive',
            },
          },
        });
      }

      if (rawSchema.mark !== undefined) {
        const rawMark = rawSchema.mark;
        const isWrapper =
          isPlainRecord(rawMark) && Object.hasOwn(rawMark, 'property');
        const markKey = parsePropertyKeySpec(
          isWrapper ? rawMark.key : undefined,
          entry.key
        );
        const id = nextPropId(
          entry.key,
          typeof markKey === 'string' ? markKey : markKey.prefix,
          'text'
        );

        ids.push(id);
        textProperties.push({
          id,
          key: markKey,
          owner: entry.key,
          placement: 'text',
          ...(isWrapper &&
          (rawMark.role === 'metadata' || rawMark.role === 'content')
            ? { role: rawMark.role }
            : {}),
          target: isWrapper ? lowerTarget(rawMark.target ?? null) : null,
          value: parsePropertyDescriptor(
            isWrapper ? rawMark.property : rawMark
          ),
        });
      }

      if (isPlainRecord(rawSchema.properties)) {
        registerDeclaredProperties(
          Object.entries(rawSchema.properties),
          entry.key,
          `Plugin "${entry.key}"`,
          ids
        );
      }
      if (isPlainRecord(rawSchema.records)) {
        parseRecordSets(rawSchema.records, recordSets);
      }
    }

    if (!registeredAnyElement && entry.nodeType) {
      elType = entry.nodeType;
      elements.set(elType, {
        behavior: { inline: false, object: false, void: false, voidKind: null },
        content: defaultTextContent(true),
        contentRoots: {},
        groups: new Set(['block', 'element']),
        type: elType,
      });
    }
    if (entry.hasExplicitSchema) bindingByFamily.delete(entry.key);
    if (entry.key) {
      modelBindings.push({
        ...(elType ? { elementType: elType } : {}),
        family: `custom:${entry.key}`,
        name: entry.key,
        propertyIds: ids,
      });
    }
  }

  modelBindings.push(...bindingByFamily.values());
  if (schemaConfig?.properties) {
    const entries = Array.isArray(schemaConfig.properties)
      ? schemaConfig.properties.map((v, i) => [String(i), v] as const)
      : Object.entries(schemaConfig.properties);

    registerDeclaredProperties(entries, 'schema', 'Application schema');
  }

  return {
    elementProperties,
    elements,
    modelBindings,
    recordSets,
    textProperties,
  };
};
