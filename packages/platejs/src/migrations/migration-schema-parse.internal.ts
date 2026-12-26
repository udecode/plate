import { type CompiledPlugins, schemaFacet } from '../core';
import { BUILTIN_PLUGIN, PLUGIN_NODE } from '../core/plugin-core';
import { BUILTIN_PLUGIN_METADATA } from './migration-builtins.internal';
import { isPlainRecord } from './migration-envelope.internal';
import {
  type CompiledMigrationContent,
  type CompiledMigrationElement,
  type CompiledMigrationPropertyValue,
  defaultTextContent,
} from './migration-schema-types.internal';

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

export interface MigrationPluginEntry {
  readonly hasExplicitSchema: boolean;
  readonly isBuiltIn: boolean;
  readonly key: string;
  readonly nodeType?: string;
  readonly options: Record<string, unknown>;
  readonly rawSchemas: readonly unknown[];
}

export const parsePropertyKeySpec = (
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

export const resolvePluginTypeName = (item: unknown): string | undefined => {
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

export const parsePropertyDescriptor = (
  raw: unknown
): CompiledMigrationPropertyValue => {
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

export const parseContentSpec = (
  raw: unknown,
  allBlockTypes: readonly string[]
): CompiledMigrationContent => {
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
  } else if (allowedTypes.size > 0) {
    defaultVal = { type: [...allowedTypes][0] };
  }

  return {
    allowedElementTypes: [...allowedTypes],
    allowsText,
    allowsUnknownElements,
    default: defaultVal,
    max: typeof spec.max === 'number' ? spec.max : null,
    min: typeof spec.min === 'number' ? spec.min : 0,
  };
};

export const normalizePluginTargetOption = (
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

export const parseCustomElementDef = (
  el: Record<string, unknown>,
  type: string,
  allBlockTypes: readonly string[]
): CompiledMigrationElement => {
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
    Readonly<{ content: CompiledMigrationContent; ownership: string }>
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
