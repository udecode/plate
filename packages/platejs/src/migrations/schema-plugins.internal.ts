import { schemaFacet, type CompiledPlugins } from '../core';
import { BUILTIN_PLUGIN, PLUGIN_NODE } from '../core/plugin-core';
import { isPlainRecord } from './envelope.internal';
import {
  BUILTIN_PLUGIN_METADATA,
  defaultTextContent,
  lowerTarget,
  parseRecordSets,
  type BuiltinElement,
  type BuiltinPlugin,
  type BuiltinProperty,
  type ContentRule,
  type ElementRule,
  type PropertyRule,
  type PropertyValue,
  type ModelBinding,
  type RecordSetRule,
  type MigrationSchemaConfig,
} from './schema-builtins.internal';

type PluginDefLike = Readonly<{
  readonly [BUILTIN_PLUGIN]?: boolean;
  readonly [PLUGIN_NODE]?: unknown;
  readonly key?: string;
  readonly spec?: Readonly<{
    readonly build?: (ctx: {
      readonly options: Record<string, unknown>;
    }) => readonly unknown[];
    readonly key?: string;
    readonly options?: Record<string, unknown>;
  }>;
}>;

interface MigrationPluginEntry {
  readonly hasExplicitSchema: boolean;
  readonly isBuiltIn: boolean;
  readonly key: string;
  readonly nodeType?: string;
  readonly options: Record<string, unknown>;
  readonly rawSchemas: readonly unknown[];
}

const parsePropertyKeySpec = (
  rawKey: unknown,
  fallback: string
): string | Readonly<{ kind: 'prefix'; prefix: string }> =>
  typeof rawKey === 'string'
    ? rawKey
    : isPlainRecord(rawKey) && typeof rawKey.prefix === 'string'
      ? { kind: 'prefix', prefix: rawKey.prefix }
      : fallback;

export const getPluginRefKey = (ref: unknown): string | undefined => {
  if (typeof ref === 'string') return ref || undefined;
  if (!ref || typeof ref !== 'object') return undefined;
  const rec = ref as Record<PropertyKey, unknown>;

  if (rec[PLUGIN_NODE] === 'configured') {
    const def = rec.definition as PluginDefLike | undefined;

    return typeof def?.key === 'string' && def.key ? def.key : undefined;
  }
  if (typeof rec.key === 'string' && rec.key) return rec.key;

  return rec.base && typeof rec.base === 'object'
    ? getPluginRefKey(rec.base)
    : undefined;
};

const collectSchemaFacetItems = (
  node: unknown,
  rawSchemas: unknown[],
  onNodeType: (type: string) => void
): void => {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectSchemaFacetItems(child, rawSchemas, onNodeType);
    }

    return;
  }
  if (!node || typeof node !== 'object') return;
  const n = node as Record<PropertyKey, unknown>;

  if (n[PLUGIN_NODE] !== 'facet' || n.facet !== schemaFacet) return;
  const val = n.value as Record<string, unknown> | undefined;

  if (val?.kind === 'raw' && val.schema !== undefined) {
    rawSchemas.push(val.schema);
  } else if (val?.kind === 'node' && val.node && typeof val.node === 'object') {
    const nodeObj = val.node as Record<string, unknown>;

    if (typeof nodeObj.type === 'string' && nodeObj.type.length > 0) {
      onNodeType(nodeObj.type);
    }
    rawSchemas.push({ element: nodeObj });
  } else if (val?.kind === 'mark' && typeof val.key === 'string') {
    const m =
      val.schema && typeof val.schema === 'object'
        ? (val.schema as Record<string, unknown>)
        : {};

    rawSchemas.push({
      mark: {
        key: val.key,
        property:
          m.property && typeof m.property === 'object'
            ? m.property
            : m.kind
              ? m
              : { kind: 'boolean' },
        ...(m.role !== undefined ? { role: m.role } : {}),
        ...(m.target !== undefined ? { target: m.target } : {}),
      },
    });
  } else if (val?.kind === 'property' && typeof val.key === 'string') {
    rawSchemas.push({
      properties: {
        [val.key]: {
          ...(val.property && typeof val.property === 'object'
            ? (val.property as Record<string, unknown>)
            : {}),
          key: val.key,
          placement: val.placement ?? 'element',
        },
      },
    });
  } else if (val?.kind === 'recordSet' && Array.isArray(val.names)) {
    const records: Record<string, Record<string, never>> = {};

    for (const name of val.names) {
      if (typeof name === 'string' && name) records[name] = {};
    }
    if (Object.keys(records).length > 0) rawSchemas.push({ records });
  }
};

const resolvePluginTypeName = (item: unknown): string | undefined => {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return undefined;
  const rec = item as Record<PropertyKey, unknown>;
  const configured = rec[PLUGIN_NODE] === 'configured';
  const def = (
    configured
      ? rec.definition
      : rec.base && typeof rec.base === 'object'
        ? rec.base
        : rec
  ) as PluginDefLike | undefined;
  const key = getPluginRefKey(item);
  const configuredOpts =
    configured && isPlainRecord(rec.options) ? rec.options : undefined;
  const optType =
    typeof configuredOpts?.type === 'string' && configuredOpts.type.length > 0
      ? configuredOpts.type
      : typeof def?.spec?.options?.type === 'string' &&
          def.spec.options.type.length > 0
        ? def.spec.options.type
        : undefined;

  if (optType) return optType;
  if (key && Object.hasOwn(BUILTIN_PLUGIN_METADATA, key)) {
    return BUILTIN_PLUGIN_METADATA[key].element?.type ?? key;
  }
  if (typeof def?.spec?.build === 'function') {
    const rawSchemas: unknown[] = [];
    let nodeType: string | undefined;

    collectSchemaFacetItems(
      def.spec.build({
        options: { ...def.spec.options, ...configuredOpts },
      }),
      rawSchemas,
      (t) => {
        if (!nodeType) nodeType = t;
      }
    );
    for (const rawSchema of rawSchemas) {
      const rawEl =
        isPlainRecord(rawSchema) && isPlainRecord(rawSchema.element)
          ? rawSchema.element
          : null;

      if (typeof rawEl?.type === 'string' && rawEl.type.length > 0) {
        return rawEl.type;
      }
    }
    if (nodeType) return nodeType;
  }

  return key;
};

const parseProperty = (raw: unknown): PropertyValue => {
  if (!raw || typeof raw !== 'object') return { kind: 'json' };
  const rec = raw as Record<string, unknown>;
  const opts =
    rec.opts && typeof rec.opts === 'object'
      ? (rec.opts as Record<string, unknown>)
      : undefined;
  const validate =
    typeof rec.opts === 'function'
      ? (rec.opts as (v: unknown) => boolean)
      : typeof opts?.validate === 'function'
        ? (opts.validate as (v: unknown) => boolean)
        : typeof rec.validate === 'function'
          ? (rec.validate as (v: unknown) => boolean)
          : undefined;
  const generate =
    typeof opts?.generate === 'function'
      ? (opts.generate as () => unknown)
      : typeof rec.generate === 'function'
        ? (rec.generate as () => unknown)
        : undefined;

  return {
    ...(Object.hasOwn(rec, 'default')
      ? { default: rec.default }
      : opts && Object.hasOwn(opts, 'default')
        ? { default: opts.default }
        : {}),
    ...(generate ? { generate, generated: true } : {}),
    ...(rec.generated === true ? { generated: true } : {}),
    kind: typeof rec.kind === 'string' ? rec.kind : 'json',
    omitDefault: Boolean(rec.omitDefault ?? opts?.omitDefault),
    required: Boolean(rec.required ?? opts?.required),
    ...(validate ? { validate } : {}),
    ...(Array.isArray(rec.values) ? { values: rec.values } : {}),
  };
};

const parseContentSpec = (
  raw: unknown,
  allBlockTypes: readonly string[]
): ContentRule => {
  if (!raw || typeof raw !== 'object') return defaultTextContent(true);
  const spec = raw as Record<string, unknown>;
  const allowed =
    spec.allowed && typeof spec.allowed === 'object'
      ? (spec.allowed as Record<string, unknown>)
      : spec;

  let allowsText = false;
  let allowsUnknownElements = false;
  const allowedTypes = new Set<string>();

  const collect = (rule: unknown) => {
    if (!rule || typeof rule !== 'object') return;
    const r = rule as Record<string, unknown>;

    if (r.kind === 'text') {
      allowsText = true;
    } else if (r.kind === 'type' && typeof r.type === 'string') {
      allowedTypes.add(r.type);
    } else if (r.kind === 'types' || r.kind === 'elements') {
      const list = Array.isArray(r.types)
        ? r.types
        : Array.isArray(r.elements)
          ? r.elements
          : [];

      for (const t of list) {
        if (typeof t === 'string') allowedTypes.add(t);
      }
    } else if (r.kind === 'openBlocks') {
      allowsUnknownElements = true;
      for (const t of allBlockTypes) allowedTypes.add(t);
    } else if (r.kind === 'group') {
      if (r.open === true) allowsUnknownElements = true;
      if (r.group === 'block') {
        for (const t of allBlockTypes) allowedTypes.add(t);
      }
    } else if (r.kind === 'any' || r.kind === 'or' || r.kind === 'all') {
      if (Array.isArray(r.rules)) r.rules.forEach(collect);
      if (r.kind !== 'all' && Array.isArray(r.targets)) {
        r.targets.forEach(collect);
      }
    }
  };

  collect(allowed);

  let defaultVal: Readonly<{ type: string }> | 'text' | null = null;

  if (spec.default === 'text') {
    defaultVal = 'text';
  } else if (typeof spec.default === 'string') {
    defaultVal = { type: spec.default };
  } else if (spec.default && typeof spec.default === 'object') {
    const resolved = resolvePluginTypeName(spec.default);

    if (resolved) defaultVal = { type: resolved };
  } else if (allowsText) {
    defaultVal = 'text';
  } else if (allowedTypes.size > 0) defaultVal = { type: [...allowedTypes][0] };

  return {
    allowedElementTypes: [...allowedTypes],
    allowsText,
    allowsUnknownElements,
    default: defaultVal,
    max: typeof spec.max === 'number' ? spec.max : null,
    min: typeof spec.min === 'number' ? spec.min : 0,
  };
};

const normalizePluginTargetOption = (
  targetPlugins: unknown
): readonly string[] | undefined => {
  if (!Array.isArray(targetPlugins)) return undefined;
  const types: string[] = [];

  for (const item of targetPlugins) {
    const t = resolvePluginTypeName(item);

    if (t) types.push(t);
  }

  return types;
};

export const flattenMigrationPlugins = (
  compiledPlugins: CompiledPlugins,
  plugins: readonly unknown[] | undefined
): MigrationPluginEntry[] => {
  const flattened: MigrationPluginEntry[] = [];

  for (const key of compiledPlugins.pluginOrder) {
    const def = compiledPlugins.pluginDefs?.get(key) as
      | PluginDefLike
      | undefined;
    const options: Record<string, unknown> = {
      ...compiledPlugins.pluginOptions.get(key),
    };
    const rawSchemas: unknown[] = [];
    let nodeType =
      typeof options.type === 'string' && options.type.length > 0
        ? options.type
        : undefined;

    if (typeof def?.spec?.build === 'function') {
      collectSchemaFacetItems(def.spec.build({ options }), rawSchemas, (t) => {
        if (!nodeType) nodeType = t;
      });
    }
    flattened.push({
      hasExplicitSchema: rawSchemas.length > 0,
      isBuiltIn: Boolean(def && BUILTIN_PLUGIN in def),
      key,
      nodeType,
      options,
      rawSchemas,
    });
  }

  if (plugins && plugins.length > 0) {
    const bareSchemas: unknown[] = [];
    let bareNodeType: string | undefined;

    collectSchemaFacetItems(plugins, bareSchemas, (t) => {
      if (!bareNodeType) bareNodeType = t;
    });
    if (bareSchemas.length > 0) {
      flattened.push({
        hasExplicitSchema: true,
        isBuiltIn: false,
        key: '',
        nodeType: bareNodeType,
        options: {},
        rawSchemas: bareSchemas,
      });
    }
  }

  return flattened;
};

const parseCustomElementDef = (
  el: Record<string, unknown>,
  type: string,
  allBlockTypes: readonly string[]
): ElementRule => {
  const voidKind: 'block' | 'inline' | null =
    el.void === 'inline'
      ? 'inline'
      : el.void === 'block'
        ? 'block'
        : el.void === true
          ? el.inline === true
            ? 'inline'
            : 'block'
          : null;
  const isInlineEl = el.inline === true || voidKind === 'inline';
  const isVoidEl = voidKind !== null;
  const groups = new Set<string>(['element', isInlineEl ? 'inline' : 'block']);

  if (typeof el.group === 'string') {
    for (const g of el.group.split(/\s+/)) {
      if (g) groups.add(g);
    }
  }
  if (Array.isArray(el.groups)) {
    for (const g of el.groups) {
      if (typeof g === 'string') groups.add(g);
    }
  }

  const contentRoots: Record<
    string,
    Readonly<{ content: ContentRule; ownership: string }>
  > = {};

  if (isPlainRecord(el.contentRoots)) {
    for (const [slot, cr] of Object.entries(el.contentRoots)) {
      if (!isPlainRecord(cr)) continue;
      contentRoots[slot] = {
        content: parseContentSpec(cr.content, allBlockTypes),
        ownership:
          typeof cr.ownership === 'string' ? cr.ownership : 'exclusive',
      };
    }
  }

  return {
    behavior: {
      ...(el.contentMarks === false ? { contentMarks: false } : {}),
      inline: isInlineEl,
      object: el.object === true,
      void: isVoidEl,
      voidKind,
    },
    content: el.content
      ? parseContentSpec(el.content, allBlockTypes)
      : defaultTextContent(!isVoidEl),
    contentRoots,
    groups,
    type,
  };
};

interface RegisteredMigrationSchema {
  readonly elementProperties: readonly PropertyRule[];
  readonly elements: ReadonlyMap<string, ElementRule>;
  readonly modelBindings: ReadonlyMap<string, ModelBinding>;
  readonly recordSets: ReadonlyMap<string, RecordSetRule>;
  readonly textProperties: readonly PropertyRule[];
}

const isBuiltInPluginEntry = (entry: MigrationPluginEntry): boolean =>
  Object.hasOwn(BUILTIN_PLUGIN_METADATA, entry.key) &&
  (entry.isBuiltIn || !entry.hasExplicitSchema);

const resolveBuiltInPropTarget = (
  propSpec: BuiltinProperty,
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
  spec: BuiltinElement,
  type: string
): ElementRule => {
  const contentRoots: Record<
    string,
    Readonly<{ content: ContentRule; ownership: string }>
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
  const elements = new Map<string, ElementRule>();
  const elementProperties: PropertyRule[] = [];
  const textProperties: PropertyRule[] = [];
  const recordSets = new Map<string, RecordSetRule>();
  const modelBindings = new Map<string, ModelBinding>();
  const bindingByFamily = new Map<string, ModelBinding>();
  let propCounter = 0;

  const addProperty = (
    owner: string,
    placement: PropertyRule['placement'],
    key: PropertyRule['key'],
    value: PropertyValue,
    target: unknown,
    role?: unknown,
    unique?: unknown
  ) => {
    const label = typeof key === 'string' ? key : key.prefix;
    const id = `${owner}:${placement}:${label}:${(propCounter += 1)}`;
    const props = placement === 'text' ? textProperties : elementProperties;
    props.push({
      id,
      key,
      owner,
      placement,
      ...(role === 'metadata' || role === 'content' ? { role } : {}),
      target,
      ...(unique === true ? { unique: true } : {}),
      value,
    });
    return id;
  };
  const registerBuiltInProps = (
    owner: string,
    specs: readonly BuiltinProperty[],
    resolveTarget: (spec: BuiltinProperty) => unknown
  ) =>
    specs.map((spec) => {
      const {
        key,
        placement,
        role,
        unique,
        kind,
        omitDefault,
        required,
        validate,
        values,
      } = spec;
      return addProperty(
        owner,
        placement,
        key,
        {
          ...(spec.default !== undefined ? { default: spec.default } : {}),
          kind,
          omitDefault,
          required,
          ...(validate ? { validate } : {}),
          ...(values ? { values } : {}),
        },
        resolveTarget(spec),
        role,
        unique
      );
    });
  const registerBuiltInFamily = (
    name: string,
    meta: BuiltinPlugin,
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
  const resolveTarget = (spec: unknown) =>
    lowerTarget(spec, (ref) => resolveTargetType(ref, true));

  const registerDeclaredProperties = (
    entries: ReadonlyArray<readonly [string, unknown]>,
    owner: string,
    ids?: string[],
    type?: string
  ) => {
    for (const [name, raw] of entries) {
      const rule = type ? { value: raw } : raw;
      if (!isPlainRecord(rule)) continue;
      const placement = rule.placement === 'text' ? 'text' : 'element';
      const key = parsePropertyKeySpec(rule.key, name);
      if (placement === 'element' && key === 'id') {
        const label = ids ? `Plugin "${owner}"` : 'Application schema';
        throw new Error(
          `${label} cannot declare reserved key "id" as an element property.`
        );
      }
      const target = type
        ? { kind: 'type', type }
        : resolveTarget(rule.target ?? null);
      const value = parseProperty(rule.value ?? rule);
      const id = addProperty(
        owner,
        placement,
        key,
        value,
        target,
        rule.role,
        rule.unique
      );
      ids?.push(id);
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
          registerDeclaredProperties(
            Object.entries(el.properties),
            entry.key,
            ids,
            itemElType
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

        const spec = isWrapper ? rawMark : undefined;
        ids.push(
          addProperty(
            entry.key,
            'text',
            markKey,
            parseProperty(spec ? spec.property : rawMark),
            spec ? resolveTarget(spec.target ?? null) : null,
            spec?.role
          )
        );
      }
      if (isPlainRecord(rawSchema.properties)) {
        registerDeclaredProperties(
          Object.entries(rawSchema.properties),
          entry.key,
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
      modelBindings.set(`custom:${entry.key}`, {
        ...(elType ? { elementType: elType } : {}),
        family: `custom:${entry.key}`,
        name: entry.key,
        propertyIds: ids,
      });
    }
  }

  for (const [family, binding] of bindingByFamily) {
    modelBindings.set(family, binding);
  }
  if (schemaConfig?.properties) {
    const entries = Array.isArray(schemaConfig.properties)
      ? schemaConfig.properties.map((v, i) => [String(i), v] as const)
      : Object.entries(schemaConfig.properties);

    registerDeclaredProperties(entries, 'schema');
  }

  return {
    elementProperties,
    elements,
    modelBindings,
    recordSets,
    textProperties,
  };
};
