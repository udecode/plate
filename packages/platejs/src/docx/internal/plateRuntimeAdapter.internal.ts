import {
  cloneValue,
  decorationFacet,
  type Descendant,
  type DocumentValue,
  type Editor,
  facet,
  formatFacet,
  MAIN_ROOT_KEY,
  type Path,
  pluginStoreFacet,
  type Range,
  type RootKey,
  schemaFacet,
  type SchemaIdentityConfig,
} from '../../core';
import { createView } from '../../core/scope';
import { rootEditor } from '../../core/scope-root';
import { collectSchemaContributions } from '../../core/validate';
import {
  getStandardDocxMappingsForPlugin,
  type StandardDocxMappingEntry,
} from './standardDocxMappings.internal';

export type Value = readonly Descendant[];
export type EditorDocumentValue<V extends Value = Value> = DocumentValue & {
  readonly children: V;
};
export type EditorDocumentRecords = NonNullable<DocumentValue['records']>;
export type EditorApplicationSchema = SchemaIdentityConfig | undefined;
export type EditorSchemaRepairCode = string;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
  const rawOptions: Record<string, unknown> = {};
  if (options?.authored !== undefined) rawOptions.authored = options.authored;
  if (options?.document !== undefined) rawOptions.document = options.document;
  return createView(editor, {
    ...(options?.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
    ...(options?.root !== undefined ? { root: options.root } : {}),
    ...(Object.keys(rawOptions).length > 0 ? { rawOptions } : {}),
  });
};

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
    if (root === MAIN_ROOT_KEY) return doc.children;
    return doc.roots && Object.hasOwn(doc.roots, root)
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
  patch: Partial<{
    children: readonly Descendant[];
    meta: DocumentValue['meta'];
    records: DocumentValue['records'];
    roots: DocumentValue['roots'];
  }>
): D => {
  const next: Record<string, unknown> = {
    children: patch.children ?? base.children,
  };
  const meta = patch.meta !== undefined ? patch.meta : base.meta;
  const records = patch.records !== undefined ? patch.records : base.records;
  const roots = patch.roots !== undefined ? patch.roots : base.roots;

  if (meta !== undefined && Object.keys(meta).length > 0) next.meta = meta;
  if (records !== undefined && Object.keys(records).length > 0) {
    next.records = records;
  }
  if (roots !== undefined && Object.keys(roots).length > 0) next.roots = roots;

  return next as D;
};

export const getEditorRuntimeOwner = (editor: Editor): Editor => {
  try {
    return rootEditor(editor);
  } catch {
    return editor;
  }
};

export const isDocumentView = (editor: Editor): boolean => {
  const opts =
    'options' in editor && typeof editor.options === 'object' && editor.options
      ? (editor.options as Readonly<Record<string, unknown>>)
      : undefined;
  const doc = opts?.document;
  return Boolean(
    doc &&
    typeof doc === 'object' &&
    !Array.isArray(doc) &&
    Array.isArray((doc as DocumentValue).children)
  );
};

export const projectEditorView = (
  editor: Editor,
  options: Readonly<{ document?: DocumentValue; root?: string }>
): Editor => {
  if (options.document) {
    const owner = getEditorRuntimeOwner(editor);
    return createDocxView(owner, {
      authored: { intent: 'edit' },
      document: cloneValue(options.document),
      readOnly: true,
      ...(options.root && options.root !== MAIN_ROOT_KEY
        ? { root: options.root }
        : {}),
    });
  }
  if (options.root && options.root !== MAIN_ROOT_KEY) {
    return createDocxView(editor, { readOnly: true, root: options.root });
  }
  return editor;
};

export const getReaderRange = (range: Range, _root?: string): Range | null =>
  range ?? null;

export const getPlateDecorationSources = (
  editor: Editor
): ReadonlyArray<{
  readonly read: (args: {
    editor: Editor;
    entry: readonly [Descendant, Path];
  }) => ReadonlyArray<{
    readonly attributes?: Readonly<Record<string, unknown>>;
    readonly kind?: string;
    readonly range: Range;
  }>;
  readonly static?: boolean;
}> => {
  const sources: Array<{
    readonly read: (args: {
      editor: Editor;
      entry: readonly [Descendant, Path];
    }) => ReadonlyArray<{
      readonly attributes?: Readonly<Record<string, unknown>>;
      readonly kind?: string;
      readonly range: Range;
    }>;
    readonly static?: boolean;
  }> = [];
  for (const entry of facet(editor, decorationFacet)) {
    const dec = entry.decorate;
    if (!isRecord(dec) || typeof dec.read !== 'function') continue;
    sources.push({
      read: dec.read as (args: {
        editor: Editor;
        entry: readonly [Descendant, Path];
      }) => ReadonlyArray<{
        readonly attributes?: Readonly<Record<string, unknown>>;
        readonly kind?: string;
        readonly range: Range;
      }>,
      static:
        typeof dec.static === 'boolean'
          ? dec.static
          : entry.pluginKey === 'code-highlight' ||
            entry.pluginKey === 'codeHighlight',
    });
  }
  return sources;
};

export type AdaptedPlugin = Readonly<{
  enabled?: boolean;
  formats?: Readonly<Record<string, unknown>>;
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
  schema: Readonly<{
    key?: string;
    type?: string;
  }>;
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

const KNOWN_STANDARD_BINDINGS: Readonly<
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
  audio: { elementType: 'audio', kind: 'element' },
  backgroundColor: { kind: 'mark', propertyKey: 'backgroundColor' },
  blockquote: { elementType: 'blockquote', kind: 'element' },
  board: { elementType: 'board', kind: 'element' },
  bold: { kind: 'mark', propertyKey: 'bold' },
  bookmark: {
    elementPropertyKeys: ['bookmark'],
    kind: 'none',
    propertyKey: 'bookmark',
  },
  callout: { elementType: 'callout', kind: 'element' },
  code: { kind: 'mark', propertyKey: 'code' },
  codeBlock: { elementType: 'codeBlock', kind: 'element' },
  color: { kind: 'mark', propertyKey: 'color' },
  column: { elementType: 'column', kind: 'element' },
  columnGroup: { elementType: 'columnGroup', kind: 'element' },
  database: { elementType: 'database', kind: 'element' },
  date: { elementType: 'date', kind: 'element' },
  details: { elementType: 'details', kind: 'element' },
  detailsSummary: { elementType: 'detailsSummary', kind: 'element' },
  equation: { elementType: 'equation', kind: 'element' },
  field: { elementType: 'field', kind: 'element' },
  file: { elementType: 'file', kind: 'element' },
  fontFamily: { kind: 'mark', propertyKey: 'fontFamily' },
  fontSize: { kind: 'mark', propertyKey: 'fontSize' },
  footnote: { elementType: 'footnoteReference', kind: 'element' },
  footnoteDefinition: { elementType: 'footnoteDefinition', kind: 'element' },
  footnoteReference: { elementType: 'footnoteReference', kind: 'element' },
  heading: { elementType: 'heading', kind: 'element' },
  highlight: { kind: 'mark', propertyKey: 'highlight' },
  horizontalRule: { elementType: 'horizontalRule', kind: 'element' },
  image: { elementType: 'image', kind: 'element' },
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
  inlineEquation: { elementType: 'inlineEquation', kind: 'element' },
  italic: { kind: 'mark', propertyKey: 'italic' },
  kbd: { kind: 'mark', propertyKey: 'kbd' },
  lineHeight: {
    elementPropertyKeys: ['lineHeight', 'spaceBefore', 'spaceAfter'],
    kind: 'none',
    propertyKey: 'lineHeight',
  },
  link: { elementType: 'link', kind: 'element' },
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
  mediaEmbed: { elementType: 'mediaEmbed', kind: 'element' },
  mention: { elementType: 'mention', kind: 'element' },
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
  reference: { elementType: 'reference', kind: 'element' },
  script: { kind: 'mark', propertyKey: 'script' },
  strikethrough: { kind: 'mark', propertyKey: 'strikethrough' },
  table: { elementType: 'table', kind: 'element' },
  tableCell: { elementType: 'tableCell', kind: 'element' },
  tableRow: { elementType: 'tableRow', kind: 'element' },
  textAlign: {
    elementPropertyKeys: ['textAlign'],
    kind: 'none',
    propertyKey: 'textAlign',
  },
  toc: { elementType: 'toc', kind: 'element' },
  underline: { kind: 'mark', propertyKey: 'underline' },
  upload: { elementType: 'upload', kind: 'element' },
  video: { elementType: 'video', kind: 'element' },
};

const runtimeCache = new WeakMap<object, PlateRuntime>();

const extractPluginBinding = (
  key: string,
  spec: Record<string, unknown>
): CompiledModelBinding => {
  const known = KNOWN_STANDARD_BINDINGS[key];
  const nodeSpec = isRecord(spec.node) ? spec.node : undefined;
  let resolvedSchema: Record<string, unknown> | undefined;
  if (isRecord(spec.schema)) {
    resolvedSchema = spec.schema;
  } else if (typeof spec.schema === 'function') {
    try {
      const fnResult = (
        spec.schema as (ctx: Record<string, unknown>) => unknown
      )({
        plugins: {
          blockContent: () => ({}),
          inlineContent: () => ({}),
        },
        targetElementTypes: [],
      });
      if (isRecord(fnResult)) resolvedSchema = fnResult;
    } catch {
      resolvedSchema = undefined;
    }
  }
  const schemaSpec = resolvedSchema;
  const elSchema =
    schemaSpec && isRecord(schemaSpec.element) ? schemaSpec.element : undefined;
  const propsSchema =
    schemaSpec && isRecord(schemaSpec.properties)
      ? schemaSpec.properties
      : undefined;

  let elementType: string | null = null;
  if (known?.kind === 'none') {
    elementType = null;
  } else if (typeof nodeSpec?.type === 'string') {
    elementType = nodeSpec.type;
  } else if (typeof elSchema?.type === 'string') {
    elementType = elSchema.type;
  } else if (elSchema) {
    elementType = key;
  } else if (known?.elementType) {
    ({ elementType } = known);
  }

  let kind: 'element' | 'mark' | 'none' = known?.kind ?? 'none';
  let propertyKey: string | null = known?.propertyKey ?? null;
  const elementPropertyKeys: string[] = [...(known?.elementPropertyKeys ?? [])];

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

type ResolvedPluginFormatBlock = Readonly<{
  formats: Readonly<Record<string, unknown>>;
  targetPluginKey?: string;
}>;

const resolvePluginFormatBlocks = (
  spec: Record<string, unknown>,
  binding: CompiledModelBinding,
  _handle?: unknown
): readonly ResolvedPluginFormatBlock[] => {
  const defineFormatsFn = (first: unknown, second?: unknown): unknown => {
    if (second !== undefined && isRecord(second)) {
      let targetPluginKey: string | undefined;
      if (typeof first === 'string') {
        targetPluginKey = first;
      } else if (isRecord(first)) {
        targetPluginKey =
          typeof first.key === 'string'
            ? first.key
            : typeof first.name === 'string'
              ? first.name
              : isRecord(first.handle) && typeof first.handle.key === 'string'
                ? first.handle.key
                : undefined;
      }
      return {
        __targetPluginKey: targetPluginKey,
        formats: second,
      };
    }
    return first;
  };

  const formatCtx = {
    defineFormats: defineFormatsFn,
    schema: {
      ...(binding.propertyKey ? { key: binding.propertyKey } : {}),
      ...(binding.elementType ? { type: binding.elementType } : {}),
    },
    type: binding.elementType ?? binding.name,
  };

  const collectFromRaw = (
    rawInput: unknown,
    out: ResolvedPluginFormatBlock[]
  ) => {
    let raw = rawInput;
    if (typeof raw === 'function') {
      try {
        raw = (raw as (ctx: Record<string, unknown>) => unknown)(formatCtx);
      } catch {
        raw = undefined;
      }
    }
    const items = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      if ('__targetPluginKey' in item && isRecord(item.formats)) {
        out.push({
          formats: item.formats,
          ...(typeof item.__targetPluginKey === 'string'
            ? { targetPluginKey: item.__targetPluginKey }
            : {}),
        });
      } else {
        out.push({ formats: item });
      }
    }
  };

  const out: ResolvedPluginFormatBlock[] = [];
  collectFromRaw(spec.formats, out);
  return out;
};

export const getPlateRuntime = (editor: Editor): PlateRuntime => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = runtimeCache.get(owner);
  if (cached) return cached;

  const { plugins: compiledPlugins, schema: compiledSchema } = owner.state;
  const docxFormats = compiledPlugins.getFacet(formatFacet).get('docx');
  const storeSpecs = compiledPlugins.getFacet(pluginStoreFacet);
  const schemaInputs = collectSchemaContributions(
    compiledPlugins.getFacet(schemaFacet),
    undefined,
    compiledPlugins.pluginKeys,
    compiledPlugins.pluginOptions
  );

  const pluginList: AdaptedPlugin[] = [];
  const plugins: Record<string, AdaptedPlugin> = {};
  const bindings: CompiledModelBinding[] = [];
  const byKey: Record<string, CompiledModelBinding> = {};
  const byName: Record<string, CompiledModelBinding> = {};
  const byType: Record<string, CompiledModelBinding> = {};

  const schemaByPlugin = new Map<string, Record<string, unknown>>();
  for (const item of compiledPlugins.getFacet(schemaFacet)) {
    if (item.kind === 'raw' && item.pluginKey && isRecord(item.schema)) {
      const prev = schemaByPlugin.get(item.pluginKey) ?? {};
      schemaByPlugin.set(item.pluginKey, { ...prev, ...item.schema });
    } else if (item.kind === 'mark') {
      const prev = schemaByPlugin.get(item.key) ?? {};
      schemaByPlugin.set(item.key, { ...prev, mark: item.schema ?? true });
    } else if (item.kind === 'property') {
      const pKey = item.pluginKey ?? item.key;
      const prev = schemaByPlugin.get(pKey) ?? {};
      const prevProps = isRecord(prev.properties) ? prev.properties : {};
      schemaByPlugin.set(pKey, {
        ...prev,
        properties: { ...prevProps, [item.key]: item.property },
      });
    } else if (item.kind === 'node') {
      const pKey = item.pluginKey ?? item.node.type;
      const prev = schemaByPlugin.get(pKey) ?? {};
      schemaByPlugin.set(pKey, { ...prev, element: item.node });
    }
  }

  const unwrapDocxCodec = (raw: unknown): unknown => {
    if (!isRecord(raw)) return raw;
    const { __isMark: _isMark, __key: _key, __targetPluginKey, ...rest } = raw;
    const wrapTarget = (docxValue: unknown) =>
      typeof __targetPluginKey === 'string'
        ? { __targetPluginKey, formats: { docx: docxValue } }
        : { docx: docxValue };
    if (Array.isArray(rest.rules)) {
      return wrapTarget(rest.rules);
    }
    const keys = Object.keys(rest);
    if (keys.length > 0 && keys.every((k) => /^\d+$/.test(k))) {
      const arr = keys
        .map(Number)
        .sort((a, b) => a - b)
        .map((i) => rest[String(i)]);
      return wrapTarget(arr);
    }
    return wrapTarget(rest);
  };

  for (const key of compiledPlugins.pluginOrder) {
    const opts = compiledPlugins.pluginOptions.get(key) ?? {};
    const aliasedType = schemaInputs.aliases.get(key);
    const nodeDef = aliasedType
      ? compiledSchema.nodes.get(aliasedType)
      : compiledSchema.nodes.get(key);
    const pluginSchema = schemaByPlugin.get(key);
    const docxCodec = docxFormats?.get(key);
    const unwrappedFormat =
      docxCodec !== undefined ? unwrapDocxCodec(docxCodec) : undefined;
    const formats =
      unwrappedFormat !== undefined
        ? Object.freeze(
            isRecord(unwrappedFormat) && '__targetPluginKey' in unwrappedFormat
              ? (unwrappedFormat.formats as Record<string, unknown>)
              : (unwrappedFormat as Record<string, unknown>)
          )
        : undefined;
    const spec: Record<string, unknown> = {
      ...(nodeDef ? { node: nodeDef } : {}),
      ...(pluginSchema ? { schema: pluginSchema } : {}),
      ...(unwrappedFormat !== undefined ? { formats: unwrappedFormat } : {}),
    };
    const binding = extractPluginBinding(key, spec);

    const initialState: Record<string, unknown> = {};
    const storeSpec = storeSpecs.get(key);
    const rawInit =
      typeof storeSpec?.initialState === 'function'
        ? storeSpec.initialState()
        : storeSpec?.initialState;
    if (isRecord(rawInit)) Object.assign(initialState, rawInit);
    if (isRecord(opts)) {
      Object.assign(initialState, opts);
      if (isRecord(opts.initialState)) {
        Object.assign(initialState, opts.initialState);
      }
    }

    const adapted: AdaptedPlugin = Object.freeze({
      enabled: true,
      ...(formats ? { formats } : {}),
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
  }

  const hasCustomParagraphDocxDecoder = pluginList.some((plugin) => {
    const raw = plugin.formats?.docx;
    if (!raw) return false;
    const list = Array.isArray(raw) ? raw : [raw];
    return list.some((entry) => isRecord(entry) && entry.node === 'paragraph');
  });

  if (
    !byName.paragraph &&
    !byType.paragraph &&
    !hasCustomParagraphDocxDecoder
  ) {
    const pBinding = extractPluginBinding('paragraph', {});
    const pPlugin: AdaptedPlugin = Object.freeze({
      enabled: true,
      handle: { key: 'paragraph' },
      initialState: Object.freeze({}),
      key: 'paragraph',
      name: 'paragraph',
      spec: {},
    });
    pluginList.push(pPlugin);
    plugins.paragraph = pPlugin;
    bindings.push(pBinding);
    byName.paragraph = pBinding;
    byType.paragraph = pBinding;
  }

  if (plugins.list && !plugins.indent) {
    const indentBinding = extractPluginBinding('indent', {});
    const listTargets = plugins.list.initialState.targetPlugins;
    const indentPlugin: AdaptedPlugin = Object.freeze({
      enabled: true,
      handle: { key: 'indent' },
      initialState: Object.freeze(
        Array.isArray(listTargets) ? { targetPlugins: listTargets } : {}
      ),
      key: 'indent',
      name: 'indent',
      spec: {},
    });
    pluginList.push(indentPlugin);
    plugins.indent = indentPlugin;
    bindings.push(indentBinding);
    byName.indent = indentBinding;
    if (indentBinding.propertyKey) {
      byKey[indentBinding.propertyKey] = indentBinding;
    }
  }

  if (plugins.table) {
    if (!byName.tableRow) {
      const rowBinding = extractPluginBinding('tableRow', {});
      byName.tableRow = rowBinding;
      byType.tableRow = rowBinding;
    }
    if (!byName.tableCell) {
      const cellBinding = extractPluginBinding('tableCell', {});
      byName.tableCell = cellBinding;
      byType.tableCell = cellBinding;
    }
  }

  const model: CompiledPlateModel = Object.freeze({
    bindings: Object.freeze(bindings),
    byKey: Object.freeze(byKey),
    byName: Object.freeze(byName),
    byType: Object.freeze(byType),
    revision: Object.freeze({}),
  });

  const runtime: PlateRuntime = Object.freeze({
    model,
    pluginList: Object.freeze(pluginList),
    plugins: Object.freeze(plugins),
  });

  runtimeCache.set(owner, runtime);
  return runtime;
};

export const getCompiledPlateModel = (editor: Editor): CompiledPlateModel =>
  getPlateRuntime(editor).model;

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

const mappingCache = new WeakMap<
  object,
  ReadonlyMap<string, readonly NodeMappingContribution[]>
>();

export const getPlateNodeMappingContributions = (
  editor: Editor,
  format: 'docx' | 'markdown' | 'plainText'
): readonly NodeMappingContribution[] => {
  const owner = getEditorRuntimeOwner(editor);
  let byFormat = mappingCache.get(owner);

  if (!byFormat) {
    const runtime = getPlateRuntime(owner);
    const map = new Map<string, NodeMappingContribution[]>();
    const docxList: NodeMappingContribution[] = [];

    for (const plugin of runtime.pluginList) {
      const binding = runtime.model.byName[plugin.name];
      if (!binding) continue;

      const formatBlocks = resolvePluginFormatBlocks(
        plugin.spec,
        binding,
        plugin.handle
      );
      const hasExplicitOwnDocx = formatBlocks.some(
        (b) => !b.targetPluginKey && b.formats.docx !== undefined
      );

      for (const block of formatBlocks) {
        const explicitDocx = block.formats.docx;
        if (explicitDocx === undefined) continue;
        const targetBinding = block.targetPluginKey
          ? runtime.model.byName[block.targetPluginKey]
          : binding;
        if (!targetBinding) continue;

        const declarations = (
          Array.isArray(explicitDocx) ? explicitDocx : [explicitDocx]
        ) as StandardDocxMappingEntry[];

        for (const decl of declarations) {
          if (!isRecord(decl)) continue;
          const targetKey =
            (typeof decl.property === 'string' ? decl.property : null) ??
            targetBinding.propertyKey ??
            (!targetBinding.elementType &&
            targetBinding.elementPropertyKeys.length === 1
              ? targetBinding.elementPropertyKeys[0]
              : null);

          if (
            targetBinding.kind === 'none' &&
            targetBinding.elementPropertyKeys.length === 0 &&
            !targetKey
          ) {
            throw new Error(
              `Plugin "${plugin.name}" declares a DOCX format mapping and must own an element type or property key.`
            );
          }

          const effectiveTargetKind =
            typeof decl.property === 'string' ? 'none' : targetBinding.kind;

          docxList.push(
            Object.freeze({
              declaration: Object.freeze({ ...decl }),
              format: 'docx',
              owner: plugin.name,
              ownerPlugin: plugin,
              ownedPropertyKeys: targetBinding.elementPropertyKeys,
              schema: targetBinding.schema,
              targetKind: effectiveTargetKind,
              targetKey,
              targetPlugin: targetBinding.name,
              targetType:
                effectiveTargetKind === 'none'
                  ? null
                  : targetBinding.elementType,
            })
          );
        }
      }

      if (!hasExplicitOwnDocx) {
        const standardDecls = getStandardDocxMappingsForPlugin(
          plugin.name,
          binding.elementType
        );
        for (const decl of standardDecls) {
          if (!isRecord(decl)) continue;
          const targetKey =
            (typeof decl.property === 'string' ? decl.property : null) ??
            binding.propertyKey ??
            (!binding.elementType && binding.elementPropertyKeys.length === 1
              ? binding.elementPropertyKeys[0]
              : null);

          docxList.push(
            Object.freeze({
              declaration: Object.freeze({ ...decl }),
              format: 'docx',
              owner: plugin.name,
              ownerPlugin: plugin,
              ownedPropertyKeys: binding.elementPropertyKeys,
              schema: binding.schema,
              targetKind: binding.kind,
              targetKey,
              targetPlugin: plugin.name,
              targetType: binding.elementType,
            })
          );
        }
      }
    }

    map.set('docx', Object.freeze(docxList) as NodeMappingContribution[]);
    byFormat = map;
    mappingCache.set(owner, byFormat);
  }

  return byFormat.get(format) ?? Object.freeze([]);
};
