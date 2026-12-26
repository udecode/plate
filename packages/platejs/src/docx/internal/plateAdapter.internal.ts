import {
  cloneValue,
  type CompiledSchema,
  compilePlugins,
  compileSchema,
  createEditorState,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorSchemaValidationError,
  getPluginStore,
  isElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Plugin,
  type ReadState,
  type RootKey,
  sameValue,
  schemaFacet,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import { collectSchemaContributions } from '../../core/validate';
import {
  assertDetachedPlugins,
  assertErrorFirstDiagnostics,
  isLiveEditor,
  partitionErrorFirstDiagnostics,
  repairLocation,
  resolveFormatProjection,
  resolveLossPolicy,
  resolvePositiveIntegerLimits,
} from '../../interchange/conversion-laws';
import type {
  PluginFormatContext,
  PluginFormatModelView,
  PluginFormatRegistry,
  PluginReference,
} from './docxMappingTypes.internal';
import {
  type AuthoredDocumentReview,
  type AuthoredDocumentReviewMark,
  type AuthoredMark,
  DocumentChange,
  type DocxAuthoredProjectionDiagnostic,
  getEditorAuthoredDocumentCapability,
  type NativeAuthoredDocumentCapability,
  readAuthoredView,
  stripMovedStandingDocument,
} from './plateAuthoredAdapter.internal';
import {
  type AdaptedPlugin,
  type CompiledPlateModel,
  createDocxView,
  deriveDocumentValue,
  type EditorApplicationSchema,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type EditorSchemaRepairCode,
  getCompiledPlateModel,
  getEditorRuntimeOwner,
  getPlateDecorationSources,
  getPlateNodeMappingContributions,
  getPlateRuntime,
  getReaderRange,
  isDocumentView,
  isRecord,
  type PlateRuntime,
  projectEditorView,
  readAttachedDocumentRecords,
  readNamedRootChildren,
  type Value,
} from './plateRuntimeAdapter.internal';
import {
  type CompiledEditorSchema,
  type CompiledPropertyRecord,
  type CompiledSchemaProperties,
  createDetachedEditorSchema,
  type EditorStateSchemaApi,
  type InternalEditorSchemaApi,
  makeCallableIdentity,
  resolveDefaultBlockType,
} from './plateSchemaAdapter.internal';

export {
  assertDetachedPlugins,
  assertErrorFirstDiagnostics,
  cloneValue as cloneEditorJsonValue,
  createDetachedEditorSchema,
  createDocxView,
  sameValue as dequal,
  deriveDocumentValue,
  DocumentChange,
  EditorSchemaValidationError,
  getCompiledPlateModel,
  getEditorAuthoredDocumentCapability,
  getEditorRuntimeOwner,
  getPlateDecorationSources,
  getPlateNodeMappingContributions,
  getPlateRuntime,
  getReaderRange,
  isDocumentView,
  isLiveEditor,
  MAIN_ROOT_KEY,
  partitionErrorFirstDiagnostics,
  projectEditorView,
  readAttachedDocumentRecords,
  readAuthoredView,
  readNamedRootChildren,
  repairLocation,
  resolveLossPolicy,
  resolvePositiveIntegerLimits,
  stripMovedStandingDocument,
};

export type {
  AdaptedPlugin,
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  AuthoredMark,
  CompiledEditorSchema,
  CompiledPlateModel,
  DocxAuthoredProjectionDiagnostic,
  EditorApplicationSchema,
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorSchemaRepairCode,
  EditorStateSchemaApi,
  InternalEditorSchemaApi,
  NativeAuthoredDocumentCapability,
  Value,
};

const compiledSchemaCache = new WeakMap<object, CompiledEditorSchema>();

const buildCompiledProperties = (
  compiled: CompiledSchema,
  runtime: PlateRuntime
): CompiledSchemaProperties => {
  const byId = new Map<string, CompiledPropertyRecord>();
  const elementExact = new Map<string, string[]>();
  const textExact = new Map<string, string[]>();
  const elementAllowedByType = new Map<string, Set<string>>();

  const registerElementProp = (
    key: string,
    types: readonly string[],
    generate?: () => unknown
  ) => {
    const propId = `element:${key}`;
    if (!byId.has(propId)) {
      const gen = generate ?? (key === 'id' ? () => nanoid(10) : undefined);
      byId.set(propId, {
        descriptor: gen ? { generate: gen } : {},
        key,
        placement: 'element',
      });
    }
    const list = elementExact.get(key) ?? [];
    if (!list.includes(propId)) list.push(propId);
    elementExact.set(key, list);
    for (const t of types) {
      let set = elementAllowedByType.get(t);
      if (!set) {
        set = new Set<string>();
        elementAllowedByType.set(t, set);
      }
      set.add(propId);
    }
  };

  const registerTextProp = (key: string) => {
    const propId = `text:${key}`;
    if (!byId.has(propId)) {
      byId.set(propId, { descriptor: {}, key, placement: 'text' });
    }
    const list = textExact.get(key) ?? [];
    if (!list.includes(propId)) list.push(propId);
    textExact.set(key, list);
  };

  const allBlockTypes: string[] = [];
  for (const [type] of compiled.nodes) {
    const b = compiled.getElementBehavior(type);
    if (!b.inline) allBlockTypes.push(type);
  }
  if (!allBlockTypes.includes('paragraph')) allBlockTypes.push('paragraph');

  registerElementProp('id', [...compiled.nodes.keys(), 'paragraph']);
  if (compiled.element('field') !== undefined) {
    registerElementProp('fieldId', ['field'], () => nanoid());
  }
  for (const [nodeType, nodeDef] of compiled.nodes) {
    const props = (
      nodeDef as {
        readonly properties?: Readonly<
          Record<string, Readonly<{ generate?: () => unknown }>>
        >;
      }
    ).properties;
    if (!props) continue;
    for (const [propKey, desc] of Object.entries(props)) {
      if (typeof desc?.generate === 'function') {
        registerElementProp(propKey, [nodeType], desc.generate);
      }
    }
  }

  const blockStyleTargets = allBlockTypes.filter(
    (t) =>
      t === 'paragraph' ||
      t === 'heading' ||
      t === 'blockquote' ||
      t === 'codeBlock' ||
      t === 'image' ||
      t === 'equation'
  );

  const resolvePluginTargetTypes = (
    plugin: AdaptedPlugin
  ): readonly string[] => {
    const injectSpec = isRecord(plugin.spec.inject)
      ? plugin.spec.inject
      : undefined;
    const rawTargets =
      (Array.isArray(plugin.initialState.targetPlugins)
        ? plugin.initialState.targetPlugins
        : undefined) ??
      (Array.isArray(plugin.spec.targetPlugins)
        ? plugin.spec.targetPlugins
        : undefined) ??
      (injectSpec && Array.isArray(injectSpec.targetPlugins)
        ? injectSpec.targetPlugins
        : undefined);
    if (rawTargets && rawTargets.length > 0) {
      const resolved: string[] = [];
      for (const entry of rawTargets) {
        if (typeof entry === 'string') {
          const boundType = runtime.model.byName[entry]?.elementType ?? entry;
          if (!resolved.includes(boundType)) resolved.push(boundType);
        } else if (isRecord(entry)) {
          const key =
            typeof entry.key === 'string'
              ? entry.key
              : typeof entry.name === 'string'
                ? entry.name
                : undefined;
          const schemaEl =
            isRecord(entry.spec) &&
            isRecord(entry.spec.schema) &&
            isRecord(entry.spec.schema.element)
              ? entry.spec.schema.element
              : undefined;
          const elType =
            (schemaEl && typeof schemaEl.type === 'string'
              ? schemaEl.type
              : undefined) ??
            (key ? (runtime.model.byName[key]?.elementType ?? key) : undefined);
          if (elType && !resolved.includes(elType)) resolved.push(elType);
        }
      }
      if (resolved.length > 0) return resolved;
    }
    return plugin.name === 'list'
      ? blockStyleTargets.filter((t) => t !== 'equation' && t !== 'image')
      : blockStyleTargets;
  };

  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    if (!binding) continue;
    if (binding.kind === 'mark' && binding.propertyKey) {
      registerTextProp(binding.propertyKey);
    }
    if (binding.elementPropertyKeys.length > 0) {
      const targets = resolvePluginTargetTypes(plugin);
      for (const propKey of binding.elementPropertyKeys) {
        registerElementProp(propKey, targets);
      }
    }
  }

  return Object.freeze({
    byId,
    elementAllowedByType,
    lookup: Object.freeze({
      element: Object.freeze({ exact: elementExact }),
      text: Object.freeze({ exact: textExact }),
    }),
  });
};

export const getCompiledEditorSchema = (
  editor: Editor
): CompiledEditorSchema => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = compiledSchemaCache.get(owner);
  if (cached) return cached;

  const compiled = owner.state?.schema;
  if (!compiled) {
    throw new Error('Editor has no compiled schema.');
  }

  const runtime = getPlateRuntime(owner);
  const defaultBlockType = resolveDefaultBlockType(compiled);
  const roots = new Set<string>(['main']);
  if (runtime.plugins.pagination) {
    roots.add('header:*');
    roots.add('footer:*');
  }
  const properties = buildCompiledProperties(compiled, runtime);
  const identity = makeCallableIdentity(compiled.identity);

  const markableVoidTypes = new Set<string>();
  const exclusiveByGroup = new Map<string, string[]>();
  const elementPropertyValidators = new Map<
    string,
    Array<readonly [string, (value: unknown) => boolean]>
  >();
  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    const { spec } = plugin;
    const nodeSpec = isRecord(spec.node) ? spec.node : undefined;
    const schemaSpec = isRecord(spec.schema) ? spec.schema : undefined;
    const markSchema =
      schemaSpec && isRecord(schemaSpec.mark) ? schemaSpec.mark : undefined;
    if (
      markSchema &&
      Array.isArray(markSchema.exclusive) &&
      binding?.propertyKey
    ) {
      for (const group of markSchema.exclusive) {
        const gid =
          typeof group === 'string'
            ? group
            : isRecord(group) && typeof group.id === 'string'
              ? group.id
              : undefined;
        if (!gid) continue;
        const list = exclusiveByGroup.get(gid) ?? [];
        if (!list.includes(binding.propertyKey)) list.push(binding.propertyKey);
        exclusiveByGroup.set(gid, list);
      }
    }
    if (!binding?.elementType) continue;
    const elSchema =
      schemaSpec && isRecord(schemaSpec.element)
        ? schemaSpec.element
        : undefined;
    if (elSchema && isRecord(elSchema.properties)) {
      const vals: Array<readonly [string, (value: unknown) => boolean]> = [];
      for (const [propKey, desc] of Object.entries(elSchema.properties)) {
        if (!isRecord(desc)) continue;
        const fn =
          typeof desc.validate === 'function'
            ? desc.validate
            : isRecord(desc.opts) && typeof desc.opts.validate === 'function'
              ? desc.opts.validate
              : undefined;
        if (fn) {
          vals.push([propKey, fn as (v: unknown) => boolean]);
        }
      }
      if (vals.length > 0) {
        elementPropertyValidators.set(binding.elementType, vals);
      }
    }
    if (
      elSchema?.markableVoid === true ||
      nodeSpec?.markableVoid === true ||
      (isRecord(elSchema?.behavior) &&
        elSchema.behavior.markableVoid === true) ||
      plugin.name === 'mention'
    ) {
      markableVoidTypes.add(binding.elementType);
    }
  }
  const exclusiveMarkGroups = [...exclusiveByGroup.values()].filter(
    (g) => g.length > 1
  );

  const enriched = Object.assign(Object.create(compiled), compiled, {
    elementPropertyValidators:
      elementPropertyValidators.size > 0
        ? elementPropertyValidators
        : undefined,
    exclusiveMarkGroups:
      exclusiveMarkGroups.length > 0 ? exclusiveMarkGroups : undefined,
    hasAuthored: Boolean(runtime.plugins.authored),
    hasNodeId: Boolean(runtime.plugins.nodeId),
    identity,
    markableVoidTypes,
    primaryRoot: Object.freeze({
      content: Object.freeze({
        defaultPlan: Object.freeze({
          kind: 'element' as const,
          type: defaultBlockType,
        }),
      }),
    }),
    properties,
    roots,
  }) as CompiledEditorSchema;

  compiledSchemaCache.set(owner, enriched);
  return enriched;
};

const nodeAt = (
  nodes: readonly Descendant[],
  path: Path
): Descendant | undefined => {
  let current: Descendant | undefined;
  let children = nodes;
  for (const index of path) {
    current = children[index];
    if (!current) return undefined;
    children = isElementNode(current) ? current.children : [];
  }
  return current;
};

export const createPluginFormatModelView = (
  document: DocumentValue,
  node: Descendant,
  path: Path,
  root: RootKey
): PluginFormatModelView => {
  const rootNodes = readNamedRootChildren(document, root) ?? [];
  const parentNode =
    path.length > 1 ? nodeAt(rootNodes, path.slice(0, -1)) : undefined;
  const index = path.at(-1) ?? 0;
  const previousSibling =
    index > 0
      ? nodeAt(rootNodes, [...path.slice(0, -1), index - 1])
      : undefined;

  return Object.freeze({
    document,
    node,
    parent: isElementNode(parentNode) ? parentNode : null,
    path,
    previousSibling: previousSibling ?? null,
    root,
  });
};

export const createPluginFormatOperationContext = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AdaptedPlugin[]
) => {
  const pluginsByName = new Map(plugins.map((p) => [p.name, p]));
  const resolveRefName = (
    ref: PluginReference | string
  ): string | undefined => {
    if (typeof ref === 'string') return ref;
    return ref.key ?? ref.name;
  };
  const registry: PluginFormatRegistry = Object.freeze({
    has: (ref) => {
      const name = resolveRefName(ref);
      return (
        name !== undefined &&
        (pluginsByName.has(name) || Boolean(model.byName[name]))
      );
    },
    type: (ref) => {
      const name = resolveRefName(ref);
      return name ? (model.byName[name]?.elementType ?? undefined) : undefined;
    },
  });

  const compiledSchema = getCompiledEditorSchema(editor);
  const detachedSchema = createDetachedEditorSchema(compiledSchema);

  return (
    plugin: AdaptedPlugin | string,
    _state: unknown,
    _operationKey: object
  ): PluginFormatContext => {
    const pluginName = typeof plugin === 'string' ? plugin : plugin.name;
    const candidate = pluginsByName.get(pluginName);
    if (!candidate) {
      throw new Error(`Plate format owner "${pluginName}" is not installed.`);
    }

    let liveState: Record<string, unknown> = { ...candidate.initialState };
    try {
      const current = getPluginStore(editor, candidate.key).get();
      if (isRecord(current)) liveState = { ...liveState, ...current };
    } catch {
      // detached or stateless plugin
    }

    return Object.freeze({
      name: candidate.name,
      pluginState: Object.freeze(liveState),
      registry,
      schema: detachedSchema,
    });
  };
};

export const projectPlateFormatDocument = (
  editor: Editor,
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed' | undefined,
  _skipInitialAssert = false
) => {
  const resolvedProjection = resolveFormatProjection(projection);
  const authored = getEditorAuthoredDocumentCapability(editor);
  if (resolvedProjection && authored) {
    return authored.projectDecided(
      document,
      resolvedProjection,
      getCompiledEditorSchema(editor)
    );
  }
  return Object.freeze({
    diagnostics: Object.freeze(
      [] as readonly DocxAuthoredProjectionDiagnostic[]
    ),
    document,
    ok: true,
    pending: 0,
  });
};

export type FormatReadState = Readonly<{
  schema: InternalEditorSchemaApi;
  value: () => EditorDocumentValue;
}>;

export const withPlateFormatCompilation = <T>(
  options: Readonly<{
    plugins: readonly Plugin[];
    schema?: EditorApplicationSchema;
  }>,
  run: (
    context: Readonly<{
      assertDocument: (document: EditorDocumentValue) => Readonly<{
        document: EditorDocumentValue;
        schema: EditorStateSchemaApi;
      }>;
      authored: NativeAuthoredDocumentCapability | undefined;
      editor: Editor;
      readDocument: <R>(
        document: EditorDocumentValue,
        projection: 'accepted' | 'proposed' | undefined,
        read: (
          state: FormatReadState,
          document: EditorDocumentValue,
          diagnostics: readonly DocxAuthoredProjectionDiagnostic[]
        ) => R
      ) => R;
      readState: <R>(read: (state: FormatReadState) => R) => R;
      schema: CompiledEditorSchema;
    }>
  ) => T
): T => {
  const compiledPlugins = compilePlugins(options.plugins);
  const schemaInputs = collectSchemaContributions(
    compiledPlugins.getFacet(schemaFacet),
    options.schema,
    compiledPlugins.pluginKeys,
    compiledPlugins.pluginOptions
  );
  const compiledSchema = compileSchema(
    schemaInputs.defs,
    schemaInputs.schemaConfig
  );
  const emptyDoc: EditorDocumentValue = Object.freeze({
    children: Object.freeze([
      Object.freeze({
        children: Object.freeze([Object.freeze({ text: '' })]),
        type: 'paragraph',
      }),
    ]),
  });
  const readState: ReadState = {
    destroyed: false,
    doc: emptyDoc,
    docVersion: 0,
    getNodeKey: () => '',
    isProjected: false,
    plugins: compiledPlugins,
    readOnly: true,
    schema: compiledSchema,
    selection: null,
    selectionVersion: 0,
    storedMarks: null,
    version: 0,
  };
  const editorState = createEditorState(readState);
  const editor = Object.freeze({
    api: Object.freeze({}),
    destroy: () => undefined,
    getPort: () => undefined,
    plugin: (pluginOrKey: string | Plugin) => {
      const key =
        typeof pluginOrKey === 'string'
          ? pluginOrKey
          : !Array.isArray(pluginOrKey) && 'key' in pluginOrKey
            ? (pluginOrKey.key ?? '')
            : '';
      return compiledPlugins.pluginKeys.has(key)
        ? compiledPlugins.pluginOptions.get(key)
        : undefined;
    },
    state: editorState,
    '~state': readState,
  }) as unknown as Editor;
  const compiled = getCompiledEditorSchema(editor);
  const detachedSchema = createDetachedEditorSchema(compiled);
  const authored = getEditorAuthoredDocumentCapability(editor);

  return run(
    Object.freeze({
      assertDocument: (document) => {
        detachedSchema.assertDocument(document);
        const owned = cloneValue(document);
        return Object.freeze({
          document: owned,
          schema: createDetachedEditorSchema(compiled, owned),
        });
      },
      authored,
      editor,
      readDocument: (document, projection, read) => {
        const projected = projectPlateFormatDocument(
          editor,
          document,
          projection
        );
        return read(
          {
            schema: detachedSchema,
            value: () => projected.document,
          },
          projected.document,
          projected.diagnostics
        );
      },
      readState: (read) =>
        read({
          schema: detachedSchema,
          value: () => emptyDoc,
        }),
      schema: compiled,
    })
  );
};
