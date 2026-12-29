import {
  cloneValue,
  type CompiledSchema,
  type CompiledSchemaIdentity,
  compilePlugins,
  compileSchema,
  createEditorState,
  decorationFacet,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorSchemaValidationError,
  type ElementNode,
  facet,
  formatFacet,
  getNodeAt,
  getPluginStore,
  isElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Plugin,
  pluginStoreFacet,
  type Range,
  type ReadState,
  type RootKey,
  sameValue,
  schemaFacet,
  type SchemaIdentityConfig,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import { createView } from '../../core/scope';
import { rootEditor } from '../../core/scope-root';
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
  PluginFormatSchemaView,
  PluginReference,
} from './docxMappingTypes.internal';
import {
  type AuthoredDocumentReview,
  type AuthoredDocumentReviewMark,
  type AuthoredMark,
  createAuthoredCapability,
  DocumentChange,
  type DocxAuthoredProjectionDiagnostic,
  hasAuthoredCapability,
  type NativeAuthoredDocumentCapability,
  readAuthoredView,
  stripMovedStandingDocument,
} from './plateAuthored.internal';
import {
  createDetachedEditorSchema,
  resolveDefaultBlockType,
} from './plateSchema.internal';
import {
  getStandardDocxMappingsForPlugin,
  type StandardDocxMappingEntry,
} from './standardDocxMappings.internal';
import { defined } from './units';

export {
  assertDetachedPlugins,
  assertErrorFirstDiagnostics,
  cloneValue as cloneEditorJsonValue,
  createDetachedEditorSchema,
  sameValue as dequal,
  DocumentChange,
  EditorSchemaValidationError,
  isLiveEditor,
  MAIN_ROOT_KEY,
  partitionErrorFirstDiagnostics,
  readAuthoredView,
  repairLocation,
  resolveLossPolicy,
  resolvePositiveIntegerLimits,
  stripMovedStandingDocument,
};
export type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  AuthoredMark,
  DocxAuthoredProjectionDiagnostic,
  NativeAuthoredDocumentCapability,
};

export type Value = readonly Descendant[];
export type EditorDocumentValue<V extends Value = Value> = DocumentValue & {
  readonly children: V;
};
export type EditorDocumentRecords = NonNullable<DocumentValue['records']>;
export type EditorApplicationSchema = SchemaIdentityConfig | undefined;
export type EditorSchemaRepairCode = string;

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
  ownedPropertyKeys: readonly string[];
  owner: string;
  ownerPlugin: AdaptedPlugin;
  schema: CompiledModelBinding['schema'];
  targetKey: string | null;
  targetKind: CompiledModelBinding['kind'];
  targetPlugin: string;
  targetType: string | null;
}>;

type CompiledPropertyRecord = Readonly<{
  descriptor: Readonly<{ generate?: () => unknown }>;
  key: string;
  placement: 'element' | 'text';
}>;

export type CompiledEditorSchema = CompiledSchema &
  Readonly<{
    exclusiveMarkGroups?: ReadonlyArray<readonly string[]>;
    hasAuthored?: boolean;
    hasNodeId?: boolean;
    identity: CompiledSchemaIdentity;
    markableVoidTypes?: ReadonlySet<string>;
    primaryRoot: Readonly<{
      content: Readonly<{
        defaultPlan?: Readonly<{ kind: 'element'; type: string }>;
      }>;
    }>;
    properties: Readonly<{
      byId: ReadonlyMap<string, CompiledPropertyRecord>;
      elementAllowedByType: ReadonlyMap<string, ReadonlySet<string>>;
      lookup: Readonly<{
        element: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
        text: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
      }>;
    }>;
    roots: ReadonlySet<string>;
  }>;

export type SchemaRepairEntry = Readonly<{
  code: EditorSchemaRepairCode;
  impact: 'lossless' | 'lossy';
  inputs: ReadonlyArray<
    Readonly<{ path: readonly number[]; property?: string; root: RootKey }>
  >;
  message: string;
  outputs: ReadonlyArray<
    Readonly<{ path: readonly number[]; property?: string; root: RootKey }>
  >;
  owner: 'document' | 'grammar' | 'property' | 'representation';
}>;

export type EditorStateSchemaApi = PluginFormatSchemaView &
  Readonly<{
    assertDocument: (document: DocumentValue) => void;
    fitDocument: <D extends DocumentValue>(document: D) => D;
    getElementContentRoots: (
      element: ElementNode | string
    ) => Readonly<Record<string, string>>;
    identity: CompiledSchemaIdentity;
    isInline: (node: Descendant | string) => boolean;
    isMarkableVoid: (node: Descendant | string) => boolean;
    isObject: (node: Descendant | string) => boolean;
    isVoid: (node: Descendant | string) => boolean;
  }>;

export type InternalEditorSchemaApi = EditorStateSchemaApi &
  Readonly<{
    fitDocumentAndMapPositions: (
      document: DocumentValue,
      options?: Readonly<{
        elementIds?: 'keep' | 'mint';
        forceMintIds?: boolean;
        ranges?: readonly Range[];
        report?: boolean;
      }>
    ) => Readonly<{
      document: EditorDocumentValue;
      ranges: ReadonlyArray<Range | null>;
      repairs: readonly SchemaRepairEntry[];
    }>;
    fitDocumentWithReport: (
      document: DocumentValue,
      options?: Readonly<{
        elementIds?: 'keep' | 'mint';
        forceMintIds?: boolean;
      }>
    ) => Readonly<{
      document: EditorDocumentValue;
      repairs: readonly SchemaRepairEntry[];
    }>;
  }>;

export type FormatReadState = Readonly<{
  schema: InternalEditorSchemaApi;
  value: () => EditorDocumentValue;
}>;

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const readNamedRootChildren = (
  source:
    | DocumentValue
    | Readonly<Record<string, readonly Descendant[]>>
    | undefined,
  root: RootKey
): readonly Descendant[] | undefined => {
  if (!source) return undefined;
  if ('children' in source && Array.isArray(source.children)) {
    const doc = source as DocumentValue;
    return root === MAIN_ROOT_KEY
      ? doc.children
      : doc.roots && Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : undefined;
  }
  const map = source as Readonly<Record<string, readonly Descendant[]>>;
  return Object.hasOwn(map, root) ? map[root] : undefined;
};

export const readAttachedDocumentRecords = (
  document: DocumentValue
): EditorDocumentRecords | undefined => document.records;

export const deriveDocumentValue = <D extends DocumentValue>(
  base: D,
  patch: Partial<Pick<DocumentValue, 'children' | 'meta' | 'records' | 'roots'>>
): D => {
  const next: Record<string, unknown> = {
    children: patch.children ?? base.children,
  };
  for (const key of ['meta', 'records', 'roots'] as const) {
    const val = patch[key] !== undefined ? patch[key] : base[key];
    if (val !== undefined && Object.keys(val).length > 0) next[key] = val;
  }
  return next as D;
};

export const getEditorRuntimeOwner = (editor: Editor): Editor => {
  try {
    return rootEditor(editor);
  } catch {
    return editor;
  }
};

export const createDocxView = (
  editor: Editor,
  options?: Readonly<{
    authored?: Readonly<{
      intent?: 'edit' | 'propose';
      preview?: 'accepted' | 'proposed';
    }>;
    document?: DocumentValue;
    readOnly?: boolean;
    root?: string;
  }>
): Editor => {
  const rawOptions = defined({
    authored: options?.authored,
    document: options?.document,
  });
  return createView(
    editor,
    defined({
      rawOptions: Object.keys(rawOptions).length > 0 ? rawOptions : undefined,
      readOnly: options?.readOnly,
      root: options?.root,
    })
  );
};

export const isDocumentView = (editor: Editor): boolean => {
  const opts =
    'options' in editor && isRecord(editor.options)
      ? editor.options
      : undefined;
  return isRecord(opts?.document) && Array.isArray(opts.document.children);
};

export const projectEditorView = (
  editor: Editor,
  options: Readonly<{ document?: DocumentValue; root?: string }>
): Editor => {
  const root =
    options.root && options.root !== MAIN_ROOT_KEY ? options.root : undefined;
  if (options.document) {
    return createDocxView(
      getEditorRuntimeOwner(editor),
      defined({
        authored: { intent: 'edit' as const },
        document: cloneValue(options.document),
        readOnly: true,
        root,
      })
    );
  }
  return root ? createDocxView(editor, { readOnly: true, root }) : editor;
};

export const getReaderRange = (range: Range, _root?: string): Range | null =>
  range ?? null;

export const getPlateDecorationSources = (editor: Editor) =>
  facet(editor, decorationFacet).flatMap(({ decorate, pluginKey }) =>
    isRecord(decorate) && typeof decorate.read === 'function'
      ? [
          {
            read: decorate.read as (args: {
              editor: Editor;
              entry: readonly [Descendant, Path];
            }) => ReadonlyArray<{
              readonly attributes?: Readonly<Record<string, unknown>>;
              readonly kind?: string;
              readonly range: Range;
            }>,
            static:
              typeof decorate.static === 'boolean'
                ? decorate.static
                : pluginKey === 'code-highlight' ||
                  pluginKey === 'codeHighlight',
          },
        ]
      : []
  );

const KNOWN_BINDINGS: Readonly<
  Record<
    string,
    Readonly<{
      elementPropertyKeys?: readonly string[];
      elementType?: string;
      kind: 'element' | 'mark' | 'none';
      propertyKey?: string;
    }>
  >
> = {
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

const unpackDocxCodec = (raw: unknown) => {
  if (!isRecord(raw)) return undefined;
  const { __isMark: _, __key: _k, __targetPluginKey, ...rest } = raw;
  const keys = Object.keys(rest);
  const val: unknown = Array.isArray(rest.rules)
    ? rest.rules
    : keys.length > 0 && keys.every((k) => /^\d+$/.test(k))
      ? keys
          .map(Number)
          .sort((a, b) => a - b)
          .map((i) => rest[String(i)])
      : rest;
  return defined({
    declarations: (Array.isArray(val)
      ? val
      : [val]) as StandardDocxMappingEntry[],
    targetPluginKey:
      typeof __targetPluginKey === 'string' ? __targetPluginKey : undefined,
  });
};

const extractPluginBinding = (
  key: string,
  spec: Record<string, unknown>
): CompiledModelBinding => {
  const known = KNOWN_BINDINGS[key];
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
  if (elementType) kind = 'element';
  else if (schemaSpec?.mark !== undefined || nodeSpec?.isLeaf === true) {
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
  return {
    elementPropertyKeys,
    elementType,
    kind,
    name: key,
    propertyKey,
    schema: defined({
      key: propertyKey ?? undefined,
      type: elementType ?? undefined,
    }),
  };
};

const runtimeCache = new WeakMap<object, PlateRuntime>();

export const getPlateRuntime = (editor: Editor): PlateRuntime => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = runtimeCache.get(owner);
  if (cached) return cached;
  const { plugins: cp, schema: cs } = owner.state;
  const schemaItems = cp.getFacet(schemaFacet);
  const docxFormats = cp.getFacet(formatFacet).get('docx');
  const storeSpecs = cp.getFacet(pluginStoreFacet);
  const { aliases } = collectSchemaContributions(
    schemaItems,
    undefined,
    cp.pluginKeys,
    cp.pluginOptions
  );
  const schemaByPlugin = new Map<string, Record<string, unknown>>();
  const mergeSchema = (k: string, p: Record<string, unknown>) =>
    schemaByPlugin.set(k, { ...schemaByPlugin.get(k), ...p });

  for (const item of schemaItems) {
    if (item.kind === 'raw' && item.pluginKey) {
      let raw: unknown = item.schema;
      if (typeof raw === 'function') {
        try {
          raw = (raw as (ctx: Record<string, unknown>) => unknown)({
            plugins: { blockContent: () => ({}), inlineContent: () => ({}) },
            targetElementTypes: [],
          });
        } catch {
          raw = undefined;
        }
      }
      if (isRecord(raw)) mergeSchema(item.pluginKey, raw);
    } else if (item.kind === 'mark') {
      mergeSchema(item.key, { mark: item.schema ?? true });
    } else if (item.kind === 'property') {
      const pKey = item.pluginKey ?? item.key;
      const prev = schemaByPlugin.get(pKey)?.properties;
      mergeSchema(pKey, {
        properties: {
          ...(isRecord(prev) ? prev : {}),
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
  let hasCustomPara = false;

  const register = (
    key: string,
    spec: Record<string, unknown>,
    init: Record<string, unknown>
  ) => {
    const b = extractPluginBinding(key, spec);
    const adapted: AdaptedPlugin = {
      enabled: true,
      handle: { key },
      initialState: init,
      key,
      name: key,
      spec,
    };
    pluginList.push(adapted);
    plugins[key] = adapted;
    bindings.push(b);
    byName[key] = b;
    if (b.propertyKey) byKey[b.propertyKey] = b;
    if (b.elementType) byType[b.elementType] = b;
  };

  for (const key of cp.pluginOrder) {
    const opts = cp.pluginOptions.get(key) ?? {};
    const nodeDef = cs.nodes.get(aliases.get(key) ?? key);
    const pluginSchema = schemaByPlugin.get(key);
    if (
      unpackDocxCodec(docxFormats?.get(key))?.declarations.some(
        (e) => isRecord(e) && e.node === 'paragraph'
      )
    ) {
      hasCustomPara = true;
    }
    const storeSpec = storeSpecs.get(key);
    const rawInit =
      typeof storeSpec?.initialState === 'function'
        ? storeSpec.initialState()
        : storeSpec?.initialState;
    register(key, defined({ node: nodeDef, schema: pluginSchema }), {
      ...(isRecord(rawInit) ? rawInit : {}),
      ...(isRecord(opts) ? opts : {}),
      ...(isRecord(opts) && isRecord(opts.initialState)
        ? opts.initialState
        : {}),
    });
  }
  if (!byName.paragraph && !byType.paragraph && !hasCustomPara) {
    register('paragraph', {}, {});
  }
  if (plugins.list && !plugins.indent) {
    const targets = plugins.list.initialState.targetPlugins;
    register(
      'indent',
      {},
      Array.isArray(targets) ? { targetPlugins: targets } : {}
    );
  }
  if (plugins.table) {
    for (const k of ['tableRow', 'tableCell'] as const) {
      if (!byName[k]) {
        const b = extractPluginBinding(k, {});
        byName[k] = b;
        byType[k] = b;
      }
    }
  }
  const runtime: PlateRuntime = {
    model: { bindings, byKey, byName, byType, revision: {} },
    pluginList,
    plugins,
  };
  runtimeCache.set(owner, runtime);
  return runtime;
};

export const getCompiledPlateModel = (editor: Editor): CompiledPlateModel =>
  getPlateRuntime(editor).model;

const mappingCache = new WeakMap<object, readonly NodeMappingContribution[]>();

export const getPlateNodeMappingContributions = (
  editor: Editor,
  format: 'docx' | 'markdown' | 'plainText'
): readonly NodeMappingContribution[] => {
  if (format !== 'docx') return [];
  const owner = getEditorRuntimeOwner(editor);
  const cached = mappingCache.get(owner);
  if (cached) return cached;
  const runtime = getPlateRuntime(owner);
  const docxFormats = owner.state.plugins.getFacet(formatFacet).get('docx');
  const out: NodeMappingContribution[] = [];

  const pushDecls = (
    plugin: AdaptedPlugin,
    target: CompiledModelBinding,
    decls: readonly StandardDocxMappingEntry[],
    validate: boolean
  ) => {
    for (const decl of decls) {
      if (!isRecord(decl)) continue;
      const targetKey =
        (typeof decl.property === 'string' ? decl.property : null) ??
        target.propertyKey ??
        (!target.elementType && target.elementPropertyKeys.length === 1
          ? target.elementPropertyKeys[0]
          : null);
      if (
        validate &&
        target.kind === 'none' &&
        target.elementPropertyKeys.length === 0 &&
        !targetKey
      ) {
        throw new Error(
          `Plugin "${plugin.name}" declares a DOCX format mapping and must own an element type or property key.`
        );
      }
      const targetKind =
        validate && typeof decl.property === 'string' ? 'none' : target.kind;
      out.push({
        declaration: { ...decl },
        format: 'docx',
        ownedPropertyKeys: target.elementPropertyKeys,
        owner: plugin.name,
        ownerPlugin: plugin,
        schema: target.schema,
        targetKey,
        targetKind,
        targetPlugin: target.name,
        targetType: targetKind === 'none' ? null : target.elementType,
      });
    }
  };
  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    if (!binding) continue;
    const unpacked = unpackDocxCodec(docxFormats?.get(plugin.name));
    if (unpacked) {
      const target = unpacked.targetPluginKey
        ? runtime.model.byName[unpacked.targetPluginKey]
        : binding;
      if (target) pushDecls(plugin, target, unpacked.declarations, true);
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
  mappingCache.set(owner, out);
  return out;
};

const BLOCK_STYLE_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'image',
  'equation',
]);

const compiledSchemaCache = new WeakMap<object, CompiledEditorSchema>();

export const getCompiledEditorSchema = (
  editor: Editor
): CompiledEditorSchema => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = compiledSchemaCache.get(owner);
  if (cached) return cached;
  const compiled = owner.state?.schema;
  if (!compiled) throw new Error('Editor has no compiled schema.');
  const runtime = getPlateRuntime(owner);
  const byId = new Map<string, CompiledPropertyRecord>();
  const elementExact = new Map<string, string[]>();
  const textExact = new Map<string, string[]>();
  const elementAllowedByType = new Map<string, Set<string>>();

  const addExact = (map: Map<string, string[]>, key: string, id: string) => {
    const list = map.get(key) ?? [];
    if (!list.includes(id)) list.push(id);
    map.set(key, list);
  };
  const registerElProp = (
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
    addExact(elementExact, key, propId);
    for (const t of types) {
      let set = elementAllowedByType.get(t);
      if (!set) elementAllowedByType.set(t, (set = new Set()));
      set.add(propId);
    }
  };

  const blockTargets = [
    ...new Set([...compiled.nodes.keys(), 'paragraph']),
  ].filter(
    (t) => !compiled.getElementBehavior(t).inline && BLOCK_STYLE_TYPES.has(t)
  );
  registerElProp('id', [...compiled.nodes.keys(), 'paragraph']);
  if (compiled.element('field') !== undefined) {
    registerElProp('fieldId', ['field'], () => nanoid());
  }
  for (const [nodeType, nodeDef] of compiled.nodes) {
    for (const [propKey, desc] of Object.entries(nodeDef.properties ?? {})) {
      if (isRecord(desc) && typeof desc.generate === 'function') {
        registerElProp(propKey, [nodeType], desc.generate as () => unknown);
      }
    }
  }

  const markableVoidTypes = new Set<string>();
  const exclusiveByGroup = new Map<string, string[]>();
  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    const nodeSpec = isRecord(plugin.spec.node) ? plugin.spec.node : undefined;
    const schemaSpec = isRecord(plugin.spec.schema)
      ? plugin.spec.schema
      : undefined;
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
        if (gid) addExact(exclusiveByGroup, gid, binding.propertyKey);
      }
    }
    if (binding?.elementType) {
      const elSchema =
        schemaSpec && isRecord(schemaSpec.element)
          ? schemaSpec.element
          : undefined;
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
    if (!binding) continue;
    if (binding.kind === 'mark' && binding.propertyKey) {
      const propId = `text:${binding.propertyKey}`;
      if (!byId.has(propId)) {
        byId.set(propId, {
          descriptor: {},
          key: binding.propertyKey,
          placement: 'text',
        });
      }
      addExact(textExact, binding.propertyKey, propId);
    }
    if (binding.elementPropertyKeys.length > 0) {
      const injectSpec = isRecord(plugin.spec.inject)
        ? plugin.spec.inject
        : undefined;
      const rawTargets = [
        plugin.initialState.targetPlugins,
        plugin.spec.targetPlugins,
        injectSpec?.targetPlugins,
      ].find(Array.isArray);
      let targets: readonly string[] =
        plugin.name === 'list'
          ? blockTargets.filter((t) => t !== 'equation' && t !== 'image')
          : blockTargets;
      if (rawTargets?.length) {
        const resolved: string[] = [];
        for (const entry of rawTargets) {
          let elType: string | undefined;
          if (typeof entry === 'string') {
            elType = runtime.model.byName[entry]?.elementType ?? entry;
          } else if (isRecord(entry)) {
            const k =
              typeof entry.key === 'string'
                ? entry.key
                : typeof entry.name === 'string'
                  ? entry.name
                  : undefined;
            const sEl =
              isRecord(entry.spec) &&
              isRecord(entry.spec.schema) &&
              isRecord(entry.spec.schema.element)
                ? entry.spec.schema.element
                : undefined;
            elType =
              (typeof sEl?.type === 'string' ? sEl.type : undefined) ??
              (k ? (runtime.model.byName[k]?.elementType ?? k) : undefined);
          }
          if (elType && !resolved.includes(elType)) resolved.push(elType);
        }
        if (resolved.length > 0) targets = resolved;
      }
      for (const propKey of binding.elementPropertyKeys) {
        registerElProp(propKey, targets);
      }
    }
  }
  const exclusiveMarkGroups = [...exclusiveByGroup.values()].filter(
    (g) => g.length > 1
  );
  const enriched = Object.assign(Object.create(compiled), compiled, {
    exclusiveMarkGroups:
      exclusiveMarkGroups.length > 0 ? exclusiveMarkGroups : undefined,
    hasAuthored: Boolean(runtime.plugins.authored),
    hasNodeId: Boolean(runtime.plugins.nodeId),
    markableVoidTypes,
    primaryRoot: {
      content: {
        defaultPlan: {
          kind: 'element' as const,
          type: resolveDefaultBlockType(compiled),
        },
      },
    },
    properties: {
      byId,
      elementAllowedByType,
      lookup: { element: { exact: elementExact }, text: { exact: textExact } },
    },
    roots: new Set<string>(
      runtime.plugins.pagination ? ['main', 'header:*', 'footer:*'] : ['main']
    ),
  }) as CompiledEditorSchema;
  compiledSchemaCache.set(owner, enriched);
  return enriched;
};

let sharedAuthoredCapability: NativeAuthoredDocumentCapability | undefined;

export const getEditorAuthoredDocumentCapability = (
  editor: Editor
): NativeAuthoredDocumentCapability | undefined =>
  hasAuthoredCapability(editor)
    ? (sharedAuthoredCapability ??= createAuthoredCapability(
        (doc, schema, opts) =>
          createDetachedEditorSchema(
            schema as CompiledEditorSchema,
            doc
          ).fitDocumentWithReport(doc, opts).document,
        readNamedRootChildren
      ))
    : undefined;

const EMPTY_DOC: EditorDocumentValue = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};

export const createPluginFormatModelView = (
  document: DocumentValue,
  node: Descendant,
  path: Path,
  root: RootKey
): PluginFormatModelView => {
  const rootNodes = readNamedRootChildren(document, root) ?? [];
  const parentPath = path.slice(0, -1);
  const parentNode = path.length > 1 ? getNodeAt(rootNodes, parentPath) : null;
  const index = path.at(-1) ?? 0;
  return {
    document,
    node,
    parent: isElementNode(parentNode) ? parentNode : null,
    path,
    previousSibling:
      index > 0 ? getNodeAt(rootNodes, [...parentPath, index - 1]) : null,
    root,
  };
};

export const createPluginFormatOperationContext = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AdaptedPlugin[]
) => {
  const byName = new Map(plugins.map((p) => [p.name, p]));
  const refName = (ref: PluginReference | string) =>
    typeof ref === 'string' ? ref : (ref.key ?? ref.name);
  const registry: PluginFormatRegistry = {
    has: (ref) => {
      const name = refName(ref);
      return (
        name !== undefined && (byName.has(name) || Boolean(model.byName[name]))
      );
    },
    type: (ref) => {
      const name = refName(ref);
      return name ? (model.byName[name]?.elementType ?? undefined) : undefined;
    },
  };
  const schema = createDetachedEditorSchema(getCompiledEditorSchema(editor));
  return (
    plugin: AdaptedPlugin | string,
    _state: unknown,
    _opKey: object
  ): PluginFormatContext => {
    const name = typeof plugin === 'string' ? plugin : plugin.name;
    const candidate = byName.get(name);
    if (!candidate) {
      throw new Error(`Plate format owner "${name}" is not installed.`);
    }
    let liveState: Record<string, unknown> = { ...candidate.initialState };
    try {
      const current = getPluginStore(editor, candidate.key).get();
      if (isRecord(current)) liveState = { ...liveState, ...current };
    } catch {
      /* plugin has no registered store */
    }
    return { name: candidate.name, pluginState: liveState, registry, schema };
  };
};

export const projectPlateFormatDocument = (
  editor: Editor,
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed' | undefined,
  _skipInitialAssert = false
) => {
  const resolved = resolveFormatProjection(projection);
  const authored = getEditorAuthoredDocumentCapability(editor);
  return resolved && authored
    ? authored.projectDecided(
        document,
        resolved,
        getCompiledEditorSchema(editor)
      )
    : {
        diagnostics: [] as readonly DocxAuthoredProjectionDiagnostic[],
        document,
        ok: true,
        pending: 0,
      };
};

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
  const readState: ReadState = {
    destroyed: false,
    doc: EMPTY_DOC,
    docVersion: 0,
    getNodeKey: () => '',
    isProjected: false,
    plugins: compiledPlugins,
    readOnly: true,
    schema: compileSchema(schemaInputs.defs, schemaInputs.schemaConfig),
    selection: null,
    selectionVersion: 0,
    storedMarks: null,
    version: 0,
  };
  const editor = {
    api: {},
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
    state: createEditorState(readState),
    '~state': readState,
  } as unknown as Editor;

  const compiled = getCompiledEditorSchema(editor);
  const schema = createDetachedEditorSchema(compiled);
  return run({
    assertDocument: (document) => {
      schema.assertDocument(document);
      const owned = cloneValue(document);
      return {
        document: owned,
        schema: createDetachedEditorSchema(compiled, owned),
      };
    },
    authored: getEditorAuthoredDocumentCapability(editor),
    editor,
    readDocument: (document, projection, read) => {
      const projected = projectPlateFormatDocument(
        editor,
        document,
        projection
      );
      return read(
        { schema, value: () => projected.document },
        projected.document,
        projected.diagnostics
      );
    },
    readState: (read) => read({ schema, value: () => EMPTY_DOC }),
    schema: compiled,
  });
};
