import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../../../authored/projection';
import {
  type CompiledPlugins,
  compilePlugins,
  type CompiledSchema,
  compileSchema,
  type Editor,
  getPluginStore,
  type Plugin,
  type PluginFormatRegistry,
  pluginStoreFacet,
  schemaFacet,
  type SchemaIdentityConfig,
  valueGet,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { collectSchemaContributions } from '../../../core/validate';
import {
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  type FormatProjection,
} from '../../../interchange/conversion-laws';
import type {
  AuthoredProjectionDiagnostic,
  EditorDocumentValue,
} from '../types';
import {
  buildKnownPropertyMap,
  type KnownProp,
  type MarkdownPropertyValueSpec,
  PLUGINS,
  resolvePluginKey,
} from './markdownKnownProperties';
import {
  createMarkdownSchemaView,
  type MarkdownSchemaView,
  readOverrideElementTypes,
} from './markdownSchemaView';

export { PLUGINS, type MarkdownPropertyValueSpec, type MarkdownSchemaView };

export type MarkdownHostState = Readonly<{
  document: EditorDocumentValue;
  editor?: Editor;
  pluginsByKey: ReadonlyMap<string, unknown>;
  schema: MarkdownSchemaView;
  value: () => EditorDocumentValue;
}>;

export interface MarkdownKit {
  readonly aliases: ReadonlyMap<string, string>;
  readonly plugins: CompiledPlugins;
  readonly schema: CompiledSchema;
  readonly schemaConfig?: SchemaIdentityConfig;
}

export interface CompiledMarkdownHost {
  readonly editor?: Editor;
  readonly fallbackMath?: boolean;
  readonly kit: MarkdownKit;
  readonly markdownState: Readonly<{
    plainMarks: readonly string[] | null;
    remarkPlugins: readonly unknown[];
    remarkStringifyOptions: Record<string, unknown> | null;
  }>;
  readonly pluginsByKey: ReadonlyMap<string, unknown>;
  readonly registry: PluginFormatRegistry;
  readonly revisionKey: object;
  readonly schema: MarkdownSchemaView;
  readonly state: MarkdownHostState;
}

const resolvePluginElementType = (
  kit: MarkdownKit,
  pluginKey: string,
  active?: ReadonlyMap<string, unknown>
): string | undefined => {
  if (active && !active.has(pluginKey)) return undefined;
  if (kit.plugins.disabledPluginKeys?.includes(pluginKey)) return undefined;
  const overrideType = readOverrideElementTypes(kit.schemaConfig).get(
    pluginKey
  );
  if (overrideType) return overrideType;
  const aliased = kit.aliases.get(pluginKey);
  if (aliased) return aliased;
  const optsType = kit.plugins.pluginOptions.get(pluginKey)?.type;
  if (typeof optsType === 'string' && optsType.length > 0) return optsType;
  if (!kit.plugins.pluginKeys.has(pluginKey)) {
    if (pluginKey === 'paragraph' && (!active || active.has('paragraph'))) {
      return 'paragraph';
    }
    if (
      (pluginKey === 'tableRow' || pluginKey === 'tableCell') &&
      kit.plugins.pluginKeys.has('table')
    ) {
      return pluginKey;
    }
    if (
      pluginKey === 'detailsSummary' &&
      kit.plugins.pluginKeys.has('details')
    ) {
      return 'summary';
    }
    if (pluginKey === 'column' && kit.plugins.pluginKeys.has('columnGroup')) {
      return 'column';
    }
    return undefined;
  }
  if (kit.schema.element(pluginKey)) return pluginKey;
  if (pluginKey === 'detailsSummary' && kit.schema.element('summary')) {
    return 'summary';
  }
  if (pluginKey === 'footnote' && kit.schema.element('footnoteReference')) {
    return 'footnoteReference';
  }
  return undefined;
};

const augmentImplicitSubPlugins = (
  kit: MarkdownKit
): ReadonlyMap<string, unknown> => {
  const map = new Map<string, unknown>();
  let paragraphAliased = false;
  for (const key of kit.plugins.pluginKeys) {
    if (key !== 'paragraph' && kit.aliases.get(key) === 'paragraph') {
      paragraphAliased = true;
    }
    map.set(key, { key, options: kit.plugins.pluginOptions.get(key) ?? {} });
  }
  if (
    !kit.plugins.disabledPluginKeys?.includes('paragraph') &&
    !paragraphAliased &&
    !map.has('paragraph')
  ) {
    map.set('paragraph', { key: 'paragraph' });
  }
  if (map.has('table')) {
    if (!map.has('tableRow')) map.set('tableRow', { key: 'tableRow' });
    if (!map.has('tableCell')) map.set('tableCell', { key: 'tableCell' });
  }
  if (map.has('details') && !map.has('detailsSummary')) {
    map.set('detailsSummary', { key: 'detailsSummary' });
  }
  if (map.has('columnGroup') && !map.has('column')) {
    map.set('column', { key: 'column' });
  }
  return map;
};

export const projectDocumentForMarkdown = (
  doc: EditorDocumentValue,
  projection: FormatProjection | undefined
): Readonly<{
  diagnostics: readonly AuthoredProjectionDiagnostic[];
  document: EditorDocumentValue;
}> => {
  if (!hasPendingAuthoredDocument(doc)) {
    return { diagnostics: [], document: doc };
  }
  if (!projection) throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  const result = projectAuthoredDocument(doc, { projection });
  if (!result.ok) throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  const projected = result.document as EditorDocumentValue;
  return {
    diagnostics: [
      Object.freeze({
        code: 'authored-lossy-projection',
        impact: 'lossy',
        message: `Exported the "${projection}" projection of an authored document; suggestion metadata was omitted.`,
        projection,
        severity: 'warning',
      }),
    ],
    document: {
      ...projected,
      ...(doc.meta ? { meta: doc.meta } : {}),
      ...(doc.roots ? { roots: doc.roots } : {}),
    },
  };
};

export const readPluginRuntimeState = (
  editor: Editor | undefined,
  kit: MarkdownKit | CompiledPlugins,
  pluginKey: string
): unknown => {
  const compiledPlugins = 'plugins' in kit ? kit.plugins : kit;
  if (editor && compiledPlugins.pluginKeys.has(pluginKey)) {
    try {
      const storeVal = getPluginStore(editor, pluginKey).get();
      if (storeVal !== undefined) return storeVal;
    } catch {
      // Fall through to plugin options.
    }
  }
  const opts = compiledPlugins.pluginOptions.get(pluginKey);
  const storeSpec = compiledPlugins.getFacet(pluginStoreFacet).get(pluginKey);
  const baseState =
    typeof storeSpec?.initialState === 'function'
      ? storeSpec.initialState()
      : storeSpec?.initialState;
  const initOverride =
    opts &&
    typeof opts === 'object' &&
    'initialState' in opts &&
    typeof (opts as { readonly initialState?: unknown }).initialState ===
      'object' &&
    (opts as { readonly initialState?: unknown }).initialState !== null
      ? (opts as { readonly initialState: Record<string, unknown> })
          .initialState
      : undefined;
  if (
    (baseState && typeof baseState === 'object') ||
    (opts && typeof opts === 'object') ||
    initOverride
  ) {
    return {
      ...(baseState && typeof baseState === 'object' ? baseState : {}),
      ...(opts && typeof opts === 'object' ? opts : {}),
      ...initOverride,
    };
  }
  return opts ?? {};
};

const readMarkdownState = (editor: Editor | undefined, kit: MarkdownKit) => {
  const raw = readPluginRuntimeState(editor, kit, 'markdown') as
    | {
        readonly plainMarks?: readonly string[] | null;
        readonly remarkPlugins?: readonly unknown[];
        readonly remarkStringifyOptions?: Record<string, unknown> | null;
      }
    | undefined;
  return {
    plainMarks: raw?.plainMarks ?? null,
    remarkPlugins: Array.isArray(raw?.remarkPlugins) ? raw.remarkPlugins : [],
    remarkStringifyOptions: raw?.remarkStringifyOptions ?? null,
  };
};

interface CachedKitArtifacts {
  fallbackSchema?: MarkdownSchemaView;
  readonly pluginsByKey: ReadonlyMap<string, unknown>;
  readonly propMap: ReadonlyMap<string, readonly KnownProp[]>;
  readonly registry: PluginFormatRegistry;
  readonly schema: MarkdownSchemaView;
}

const editorKitCache = new WeakMap<CompiledPlugins, MarkdownKit>();
const detachedKitCache = new WeakMap<readonly unknown[], MarkdownKit>();
const fallbackMathRevisionKeys = new WeakMap<object, object>();
const kitArtifactsCache = new WeakMap<MarkdownKit, CachedKitArtifacts>();

const buildKitFromEditor = (editor: Editor): MarkdownKit => {
  const { plugins, schema } = editor.state;
  const schemaCfg = EDITOR_INTERNALS.get(editor)?.getSchemaConfig?.();
  const cached = editorKitCache.get(plugins);
  if (cached && cached.schema === schema && cached.schemaConfig === schemaCfg) {
    return cached;
  }
  const inputs = collectSchemaContributions(
    plugins.getFacet(schemaFacet),
    schemaCfg,
    plugins.pluginKeys,
    plugins.pluginOptions
  );
  const kit: MarkdownKit = {
    aliases: inputs.aliases,
    plugins,
    schema,
    ...(inputs.schemaConfig ? { schemaConfig: inputs.schemaConfig } : {}),
  };
  editorKitCache.set(plugins, kit);
  return kit;
};

const resolveDetachedKit = (
  plugins: readonly unknown[],
  schemaConfig?: unknown
): MarkdownKit => {
  if (!schemaConfig) {
    const cached = detachedKitCache.get(plugins);
    if (cached) return cached;
  }
  const flat: Plugin[] = [];
  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const sub of item) visit(sub);
      return;
    }
    flat.push(item as Plugin);
  };
  visit(plugins);
  const compiled = compilePlugins(flat);
  const inputs = collectSchemaContributions(
    compiled.getFacet(schemaFacet),
    schemaConfig as SchemaIdentityConfig | undefined,
    compiled.pluginKeys,
    compiled.pluginOptions
  );
  const kit: MarkdownKit = {
    aliases: inputs.aliases,
    plugins: compiled,
    schema: compileSchema(inputs.defs, inputs.schemaConfig),
    ...(inputs.schemaConfig ? { schemaConfig: inputs.schemaConfig } : {}),
  };
  if (!schemaConfig) detachedKitCache.set(plugins, kit);
  return kit;
};

const getKitArtifacts = (
  kit: MarkdownKit,
  schemaConfig?: SchemaIdentityConfig
): CachedKitArtifacts => {
  const build = (cfg?: SchemaIdentityConfig): CachedKitArtifacts => {
    const pluginsByKey = augmentImplicitSubPlugins(kit);
    const propMap = buildKnownPropertyMap(kit, pluginsByKey, (k) =>
      resolvePluginElementType(kit, k)
    );
    const registry: PluginFormatRegistry = {
      has: (p) => {
        const k = resolvePluginKey(p);
        return k ? pluginsByKey.has(k) : false;
      },
      type: (p) => {
        const k = resolvePluginKey(p);
        return k ? resolvePluginElementType(kit, k, pluginsByKey) : undefined;
      },
    };
    return {
      pluginsByKey,
      propMap,
      registry,
      schema: createMarkdownSchemaView(kit.schema, propMap, cfg),
    };
  };
  if (schemaConfig !== undefined && schemaConfig !== kit.schemaConfig) {
    return build(schemaConfig);
  }
  let cached = kitArtifactsCache.get(kit);
  if (!cached) kitArtifactsCache.set(kit, (cached = build(kit.schemaConfig)));
  return cached;
};

export const buildMarkdownHostFromEditor = (
  editor: Editor,
  options?: Readonly<{ fallbackMath?: boolean }>
): CompiledMarkdownHost => {
  const kit = buildKitFromEditor(editor);
  const artifacts = getKitArtifacts(kit);
  const useFallbackMath =
    options?.fallbackMath === true &&
    (!artifacts.pluginsByKey.has('equation') ||
      !artifacts.pluginsByKey.has('inlineEquation'));
  let { schema } = artifacts;
  if (useFallbackMath) {
    artifacts.fallbackSchema ??= createMarkdownSchemaView(
      editor.state.schema,
      artifacts.propMap,
      kit.schemaConfig,
      true
    );
    schema = artifacts.fallbackSchema;
  }
  const readDoc = () => valueGet(editor) as EditorDocumentValue;
  let revisionKey: object = kit.plugins;
  if (useFallbackMath) {
    let k = fallbackMathRevisionKeys.get(kit.plugins);
    if (!k) fallbackMathRevisionKeys.set(kit.plugins, (k = {}));
    revisionKey = k;
  }
  return {
    editor,
    ...(useFallbackMath ? { fallbackMath: true } : {}),
    kit,
    markdownState: readMarkdownState(editor, kit),
    pluginsByKey: artifacts.pluginsByKey,
    registry: artifacts.registry,
    revisionKey,
    schema,
    state: {
      document: readDoc(),
      editor,
      pluginsByKey: artifacts.pluginsByKey,
      schema,
      value: readDoc,
    },
  };
};

export const buildMarkdownHostFromPlugins = (
  plugins: readonly unknown[],
  schemaConfig?: unknown
): CompiledMarkdownHost => {
  const kit = resolveDetachedKit(plugins, schemaConfig);
  const { pluginsByKey, registry, schema } = getKitArtifacts(
    kit,
    schemaConfig as SchemaIdentityConfig | undefined
  );
  const emptyDoc: EditorDocumentValue = { children: [] };
  return {
    kit,
    markdownState: readMarkdownState(undefined, kit),
    pluginsByKey,
    registry,
    revisionKey: kit,
    schema,
    state: { document: emptyDoc, pluginsByKey, schema, value: () => emptyDoc },
  };
};

export const createPluginFormatOperationContext = (
  host: CompiledMarkdownHost
) => {
  const byOperation = new WeakMap<object, Map<string, unknown>>();
  return (pluginKey: string, state?: unknown, operation?: object) => {
    let opCache: Map<string, unknown> | undefined;
    if (operation && typeof operation === 'object') {
      opCache = byOperation.get(operation);
      if (!opCache) byOperation.set(operation, (opCache = new Map()));
      if (opCache.has(pluginKey)) {
        return {
          pluginState: opCache.get(pluginKey),
          registry: host.registry,
          schema: host.schema,
        };
      }
    }
    const activeEditor =
      (state as { readonly editor?: Editor } | undefined)?.editor ??
      host.editor;
    const pluginState = readPluginRuntimeState(
      activeEditor,
      host.kit,
      pluginKey
    );
    opCache?.set(pluginKey, pluginState);
    return { pluginState, registry: host.registry, schema: host.schema };
  };
};
