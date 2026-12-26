import {
  type Editor,
  formatFacet,
  pluginStoreFacet,
  schemaFacet,
} from '../../core';
import { collectSchemaContributions } from '../../core/validate';
import { getEditorRuntimeOwner, isRecord } from './plateViewAdapter.internal';
import type { StandardDocxMappingEntry } from './standardDocxMappingHelpers.internal';
import { getStandardDocxMappingsForPlugin } from './standardDocxMappings.internal';

export type AdaptedPlugin = Readonly<{
  enabled?: boolean;
  handle: { readonly key: string };
  initialState: Readonly<Record<string, unknown>>;
  key: string;
  name: string;
  spec: Record<string, unknown>;
}>;

type CompiledModelBinding = Readonly<{
  elementPropertyKeys: readonly string[];
  elementType: string | null;
  kind: 'element' | 'mark' | 'none';
  name: string;
  propertyKey: string | null;
  schema: Readonly<{ key?: string; type?: string }>;
}>;

export type CompiledPlateModel = Readonly<{
  bindings: readonly CompiledModelBinding[];
  byKey: Readonly<Record<string, CompiledModelBinding | undefined>>;
  byName: Readonly<Record<string, CompiledModelBinding | undefined>>;
  byType: Readonly<Record<string, CompiledModelBinding | undefined>>;
  revision: object;
}>;

export type PlateRuntime = Readonly<{
  model: CompiledPlateModel;
  pluginList: readonly AdaptedPlugin[];
  plugins: Readonly<Record<string, AdaptedPlugin | undefined>>;
}>;

export type NodeMappingContribution = Readonly<{
  declaration: Readonly<Record<string, unknown>>;
  format: string;
  owner: string;
  ownerPlugin: AdaptedPlugin;
  ownedPropertyKeys: readonly string[];
  schema: CompiledModelBinding['schema'];
  targetKind: CompiledModelBinding['kind'];
  targetKey: string | null;
  targetPlugin: string;
  targetType: string | null;
}>;

type KnownBinding = Readonly<{
  elementPropertyKeys?: readonly string[];
  elementType?: string;
  kind: 'element' | 'mark' | 'none';
  propertyKey?: string;
}>;

const KNOWN_STANDARD_BINDINGS: Readonly<Record<string, KnownBinding>> = {
  bookmark: {
    elementPropertyKeys: ['bookmark'],
    kind: 'none',
    propertyKey: 'bookmark',
  },
  indent: {
    elementPropertyKeys: [
      'indent',
      'indentStart',
      'indentEnd',
      'firstLineIndent',
      'tabStops',
    ],
    kind: 'none',
    propertyKey: 'indent',
  },
  kbd: { kind: 'mark', propertyKey: 'kbd' },
  lineHeight: {
    elementPropertyKeys: ['lineHeight', 'spaceBefore', 'spaceAfter'],
    kind: 'none',
    propertyKey: 'lineHeight',
  },
  list: {
    elementPropertyKeys: [
      'listType',
      'listStyle',
      'listId',
      'listRestart',
      'listLevels',
      'checked',
    ],
    kind: 'none',
    propertyKey: 'listType',
  },
  lock: {
    elementPropertyKeys: ['locked'],
    kind: 'none',
    propertyKey: 'locked',
  },
  pageFlow: {
    elementPropertyKeys: [
      'keepWithNext',
      'keepLinesTogether',
      'pageBreakAfter',
      'pageBreakBefore',
      'widowControl',
    ],
    kind: 'none',
    propertyKey: 'keepWithNext',
  },
  paragraph: { elementType: 'paragraph', kind: 'element' },
  script: { kind: 'mark', propertyKey: 'script' },
  tableCell: { elementType: 'tableCell', kind: 'element' },
  tableRow: { elementType: 'tableRow', kind: 'element' },
  textAlign: {
    elementPropertyKeys: ['textAlign'],
    kind: 'none',
    propertyKey: 'textAlign',
  },
};

const unpackDocxCodec = (
  raw: unknown
):
  | Readonly<{
      declarations: readonly StandardDocxMappingEntry[];
      targetPluginKey?: string;
    }>
  | undefined => {
  if (!isRecord(raw)) return undefined;
  const { __isMark: _isMark, __key: _key, __targetPluginKey, ...rest } = raw;
  const targetPluginKey =
    typeof __targetPluginKey === 'string' ? __targetPluginKey : undefined;
  const keys = Object.keys(rest);
  const value: unknown = Array.isArray(rest.rules)
    ? rest.rules
    : keys.length > 0 && keys.every((k) => /^\d+$/.test(k))
      ? keys
          .map(Number)
          .sort((a, b) => a - b)
          .map((i) => rest[String(i)])
      : rest;
  return {
    declarations: (Array.isArray(value)
      ? value
      : [value]) as StandardDocxMappingEntry[],
    ...(targetPluginKey !== undefined ? { targetPluginKey } : {}),
  };
};

const extractPluginBinding = (
  key: string,
  spec: Record<string, unknown>
): CompiledModelBinding => {
  const known = KNOWN_STANDARD_BINDINGS[key];
  const nodeSpec = isRecord(spec.node) ? spec.node : undefined;
  const schemaSpec = isRecord(spec.schema) ? spec.schema : undefined;
  const elSchema =
    schemaSpec && isRecord(schemaSpec.element) ? schemaSpec.element : undefined;
  const propsSchema =
    schemaSpec && isRecord(schemaSpec.properties)
      ? schemaSpec.properties
      : undefined;

  const elementType =
    known?.kind === 'none'
      ? null
      : typeof nodeSpec?.type === 'string'
        ? nodeSpec.type
        : typeof elSchema?.type === 'string'
          ? elSchema.type
          : elSchema
            ? key
            : (known?.elementType ?? null);

  let kind: CompiledModelBinding['kind'] = known?.kind ?? 'none';
  let propertyKey: string | null = known?.propertyKey ?? null;
  const elementPropertyKeys = [...(known?.elementPropertyKeys ?? [])];

  if (elementType) {
    kind = 'element';
  } else if (schemaSpec?.mark !== undefined || nodeSpec?.isLeaf === true) {
    kind = 'mark';
    propertyKey ??= key;
  }
  if (propsSchema) {
    const keys = Object.keys(propsSchema);
    for (const k of keys) {
      if (!elementPropertyKeys.includes(k)) elementPropertyKeys.push(k);
    }
    if (propertyKey === null && keys.length > 0) {
      propertyKey = keys.includes(key) ? key : keys[0];
    }
  }

  return Object.freeze({
    elementPropertyKeys: Object.freeze(elementPropertyKeys),
    elementType,
    kind,
    name: key,
    propertyKey,
    schema: Object.freeze({
      ...(propertyKey ? { key: propertyKey } : {}),
      ...(elementType ? { type: elementType } : {}),
    }),
  });
};

const runtimeCache = new WeakMap<object, PlateRuntime>();

export const getPlateRuntime = (editor: Editor): PlateRuntime => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = runtimeCache.get(owner);
  if (cached) return cached;

  const { plugins: compiledPlugins, schema: compiledSchema } = owner.state;
  const schemaFacetItems = compiledPlugins.getFacet(schemaFacet);
  const docxFormats = compiledPlugins.getFacet(formatFacet).get('docx');
  const storeSpecs = compiledPlugins.getFacet(pluginStoreFacet);
  const { aliases } = collectSchemaContributions(
    schemaFacetItems,
    undefined,
    compiledPlugins.pluginKeys,
    compiledPlugins.pluginOptions
  );

  const schemaByPlugin = new Map<string, Record<string, unknown>>();
  const mergeSchema = (pKey: string, patch: Record<string, unknown>) => {
    schemaByPlugin.set(pKey, { ...schemaByPlugin.get(pKey), ...patch });
  };
  for (const item of schemaFacetItems) {
    if (item.kind === 'raw' && item.pluginKey) {
      let rawSchema: unknown = item.schema;
      if (typeof rawSchema === 'function') {
        try {
          rawSchema = (rawSchema as (ctx: Record<string, unknown>) => unknown)({
            plugins: {
              blockContent: () => ({}),
              inlineContent: () => ({}),
            },
            targetElementTypes: [],
          });
        } catch {
          rawSchema = undefined;
        }
      }
      if (isRecord(rawSchema)) mergeSchema(item.pluginKey, rawSchema);
    } else if (item.kind === 'mark') {
      mergeSchema(item.key, { mark: item.schema ?? true });
    } else if (item.kind === 'property') {
      const pKey = item.pluginKey ?? item.key;
      const prevProps = schemaByPlugin.get(pKey)?.properties;
      mergeSchema(pKey, {
        properties: {
          ...(isRecord(prevProps) ? prevProps : {}),
          [item.key]: item.property,
        },
      });
    } else if (item.kind === 'node') {
      mergeSchema(item.pluginKey ?? item.node.type, { element: item.node });
    }
  }

  const pluginList: AdaptedPlugin[] = [];
  const plugins: Record<string, AdaptedPlugin> = {};
  const bindings: CompiledModelBinding[] = [];
  const byKey: Record<string, CompiledModelBinding> = {};
  const byName: Record<string, CompiledModelBinding> = {};
  const byType: Record<string, CompiledModelBinding> = {};
  let hasCustomParagraphDocxDecoder = false;

  const registerPlugin = (
    key: string,
    spec: Record<string, unknown>,
    initialState: Record<string, unknown>
  ) => {
    const binding = extractPluginBinding(key, spec);
    const adapted: AdaptedPlugin = Object.freeze({
      enabled: true,
      handle: { key },
      initialState: Object.freeze(initialState),
      key,
      name: key,
      spec,
    });
    pluginList.push(adapted);
    plugins[key] = adapted;
    bindings.push(binding);
    byName[key] = binding;
    if (binding.propertyKey) byKey[binding.propertyKey] = binding;
    if (binding.elementType) byType[binding.elementType] = binding;
  };

  for (const key of compiledPlugins.pluginOrder) {
    const opts = compiledPlugins.pluginOptions.get(key) ?? {};
    const nodeDef = compiledSchema.nodes.get(aliases.get(key) ?? key);
    const pluginSchema = schemaByPlugin.get(key);
    const unpackedDocx = unpackDocxCodec(docxFormats?.get(key));
    if (
      unpackedDocx?.declarations.some(
        (entry) => isRecord(entry) && entry.node === 'paragraph'
      )
    ) {
      hasCustomParagraphDocxDecoder = true;
    }

    const storeSpec = storeSpecs.get(key);
    const rawInit =
      typeof storeSpec?.initialState === 'function'
        ? storeSpec.initialState()
        : storeSpec?.initialState;
    const initialState: Record<string, unknown> = {
      ...(isRecord(rawInit) ? rawInit : {}),
      ...(isRecord(opts) ? opts : {}),
      ...(isRecord(opts) && isRecord(opts.initialState)
        ? opts.initialState
        : {}),
    };

    registerPlugin(
      key,
      {
        ...(nodeDef ? { node: nodeDef } : {}),
        ...(pluginSchema ? { schema: pluginSchema } : {}),
      },
      initialState
    );
  }

  if (
    !byName.paragraph &&
    !byType.paragraph &&
    !hasCustomParagraphDocxDecoder
  ) {
    registerPlugin('paragraph', {}, {});
  }
  if (plugins.list && !plugins.indent) {
    const listTargets = plugins.list.initialState.targetPlugins;
    registerPlugin(
      'indent',
      {},
      Array.isArray(listTargets) ? { targetPlugins: listTargets } : {}
    );
  }
  if (plugins.table) {
    for (const subKey of ['tableRow', 'tableCell'] as const) {
      if (!byName[subKey]) {
        const subBinding = extractPluginBinding(subKey, {});
        byName[subKey] = subBinding;
        byType[subKey] = subBinding;
      }
    }
  }

  const runtime: PlateRuntime = Object.freeze({
    model: Object.freeze({
      bindings: Object.freeze(bindings),
      byKey: Object.freeze(byKey),
      byName: Object.freeze(byName),
      byType: Object.freeze(byType),
      revision: Object.freeze({}),
    }),
    pluginList: Object.freeze(pluginList),
    plugins: Object.freeze(plugins),
  });
  runtimeCache.set(owner, runtime);
  return runtime;
};

export const getCompiledPlateModel = (editor: Editor): CompiledPlateModel =>
  getPlateRuntime(editor).model;

const mappingCache = new WeakMap<
  object,
  ReadonlyMap<string, readonly NodeMappingContribution[]>
>();

const resolveTargetKey = (
  decl: Readonly<Record<string, unknown>>,
  binding: CompiledModelBinding
): string | null =>
  (typeof decl.property === 'string' ? decl.property : null) ??
  binding.propertyKey ??
  (!binding.elementType && binding.elementPropertyKeys.length === 1
    ? binding.elementPropertyKeys[0]
    : null);

export const getPlateNodeMappingContributions = (
  editor: Editor,
  format: 'docx' | 'markdown' | 'plainText'
): readonly NodeMappingContribution[] => {
  const owner = getEditorRuntimeOwner(editor);
  let byFormat = mappingCache.get(owner);

  if (!byFormat) {
    const runtime = getPlateRuntime(owner);
    const docxFormats = owner.state.plugins.getFacet(formatFacet).get('docx');
    const docxList: NodeMappingContribution[] = [];

    const pushDecls = (
      plugin: AdaptedPlugin,
      targetBinding: CompiledModelBinding,
      decls: readonly StandardDocxMappingEntry[],
      validateTarget: boolean
    ) => {
      for (const decl of decls) {
        if (!isRecord(decl)) continue;
        const targetKey = resolveTargetKey(decl, targetBinding);
        if (
          validateTarget &&
          targetBinding.kind === 'none' &&
          targetBinding.elementPropertyKeys.length === 0 &&
          !targetKey
        ) {
          throw new Error(
            `Plugin "${plugin.name}" declares a DOCX format mapping and must own an element type or property key.`
          );
        }
        const targetKind =
          validateTarget && typeof decl.property === 'string'
            ? 'none'
            : targetBinding.kind;
        docxList.push(
          Object.freeze({
            declaration: Object.freeze({ ...decl }),
            format: 'docx',
            owner: plugin.name,
            ownerPlugin: plugin,
            ownedPropertyKeys: targetBinding.elementPropertyKeys,
            schema: targetBinding.schema,
            targetKey,
            targetKind,
            targetPlugin: targetBinding.name,
            targetType:
              targetKind === 'none' ? null : targetBinding.elementType,
          })
        );
      }
    };

    for (const plugin of runtime.pluginList) {
      const binding = runtime.model.byName[plugin.name];
      if (!binding) continue;
      const unpacked = unpackDocxCodec(docxFormats?.get(plugin.name));
      if (unpacked) {
        const targetBinding = unpacked.targetPluginKey
          ? runtime.model.byName[unpacked.targetPluginKey]
          : binding;
        if (targetBinding) {
          pushDecls(plugin, targetBinding, unpacked.declarations, true);
        }
      }
      if (!unpacked || unpacked.targetPluginKey) {
        pushDecls(
          plugin,
          binding,
          getStandardDocxMappingsForPlugin(plugin.name, binding.elementType),
          false
        );
      }
    }

    byFormat = new Map([['docx', Object.freeze(docxList)]]);
    mappingCache.set(owner, byFormat);
  }

  return byFormat.get(format) ?? Object.freeze([]);
};
