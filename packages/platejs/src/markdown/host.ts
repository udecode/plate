import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../authored/projection';
import {
  type CompiledPlugins,
  type CompiledSchema,
  compilePlugins,
  compileSchema,
  type Editor,
  getPluginStore,
  type Plugin,
  type PluginFormatRegistry,
  schemaFacet,
  type SchemaIdentityConfig,
  valueGet,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { collectSchemaContributions } from '../core/validate';
import { isStoredInterchangeUrl } from '../interchange';
import {
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  type FormatProjection,
} from '../interchange/conversion-laws';
import { startingPluginState } from '../interchange/plugin-state';
import type { MarkdownPluginState } from './plugin';
import {
  createMarkdownSchemaView,
  type MarkdownSchemaView,
  readOverrideElementTypes,
} from './schema';
import type {
  AuthoredProjectionDiagnostic,
  EditorDocumentValue,
} from './types';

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
  readonly markdownState: Readonly<MarkdownPluginState>;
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

/** A plugin's state in the editor, or the one it would start with there. */
export const readPluginRuntimeState = (
  editor: Editor | undefined,
  kit: MarkdownKit | CompiledPlugins,
  pluginKey: string
): unknown => {
  const plugins = 'plugins' in kit ? kit.plugins : kit;

  return editor && plugins.pluginKeys.has(pluginKey)
    ? getPluginStore(editor, pluginKey).get()
    : startingPluginState(plugins, pluginKey);
};

const readMarkdownState = (
  editor: Editor | undefined,
  kit: MarkdownKit
): Readonly<MarkdownPluginState> => {
  const raw = readPluginRuntimeState(editor, kit, 'markdown') as
    | Partial<MarkdownPluginState>
    | undefined;
  return {
    plainMarks: raw?.plainMarks ?? null,
    processor: raw?.processor ?? null,
    remarkPlugins: Array.isArray(raw?.remarkPlugins) ? raw.remarkPlugins : [],
    remarkStringifyOptions: raw?.remarkStringifyOptions ?? null,
    syntax: raw?.syntax ?? null,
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

export const PLUGINS = {
  audio: 'audio',
  backgroundColor: 'backgroundColor',
  blockquote: 'blockquote',
  board: 'board',
  bold: 'bold',
  callout: 'callout',
  code: 'code',
  codeBlock: 'codeBlock',
  codeLine: 'codeLine',
  color: 'color',
  column: 'column',
  columnGroup: 'columnGroup',
  database: 'database',
  date: 'date',
  details: 'details',
  detailsSummary: 'detailsSummary',
  equation: 'equation',
  field: 'field',
  file: 'file',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  footnote: 'footnote',
  footnoteDefinition: 'footnoteDefinition',
  heading: 'heading',
  highlight: 'highlight',
  horizontalRule: 'horizontalRule',
  image: 'image',
  indent: 'indent',
  inlineEquation: 'inlineEquation',
  italic: 'italic',
  kbd: 'kbd',
  link: 'link',
  list: 'list',
  markdown: 'markdown',
  mediaEmbed: 'mediaEmbed',
  mention: 'mention',
  paragraph: 'paragraph',
  reference: 'reference',
  script: 'script',
  strikethrough: 'strikethrough',
  table: 'table',
  tableCell: 'tableCell',
  tableRow: 'tableRow',
  textAlign: 'textAlign',
  toc: 'toc',
  underline: 'underline',
  video: 'video',
} as const;

export type MarkdownPropertyValueSpec = Readonly<{
  default?: unknown;
  item?: MarkdownPropertyValueSpec;
  kind: 'boolean' | 'enum' | 'json' | 'number' | 'set' | 'string';
  omitDefault?: boolean;
  required?: boolean;
  validate?: (value: unknown) => boolean;
  values?: readonly string[];
}>;

export type KnownProp = Readonly<{
  key: string;
  placement: 'element' | 'text';
  targetTypes?: readonly string[];
  value?: MarkdownPropertyValueSpec;
}>;

type PropSpec = readonly [
  key: string,
  kind: MarkdownPropertyValueSpec['kind'],
  extra?: Partial<MarkdownPropertyValueSpec>,
];

const BOOLEAN_MARKS = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
  'highlight',
  'kbd',
] as const;

const STRING_MARKS = [
  'color',
  'backgroundColor',
  'fontFamily',
  'fontSize',
] as const;

const STATIC_ELEMENT_PROPS: Readonly<
  Record<string, readonly [type: string, props: readonly PropSpec[]]>
> = {
  audio: [
    'audio',
    [
      [
        'url',
        'string',
        { required: true, validate: isStoredInterchangeUrl('media') },
      ],
      ['width', 'json'],
    ],
  ],
  callout: [
    'callout',
    [
      ['variant', 'string'],
      ['icon', 'string'],
      ['backgroundColor', 'string'],
      ['actions', 'json'],
    ],
  ],
  codeBlock: [
    'codeBlock',
    [
      ['language', 'string'],
      ['meta', 'string'],
    ],
  ],
  column: ['column', [['width', 'number']]],
  date: ['date', [['value', 'string']]],
  detailsSummary: ['summary', [['level', 'number']]],
  equation: ['equation', [['latex', 'string']]],
  file: [
    'file',
    [
      [
        'url',
        'string',
        { required: true, validate: isStoredInterchangeUrl('file') },
      ],
      ['name', 'string'],
    ],
  ],
  footnote: ['footnoteReference', [['ref', 'string']]],
  footnoteDefinition: ['footnoteDefinition', [['ref', 'string']]],
  heading: ['heading', [['level', 'number']]],
  image: [
    'image',
    [
      [
        'url',
        'string',
        { required: true, validate: isStoredInterchangeUrl('image') },
      ],
      ['width', 'json'],
      ['alt', 'string'],
      ['naturalHeight', 'number'],
      ['title', 'string'],
      ['align', 'string'],
      ['caption', 'json'],
    ],
  ],
  inlineEquation: ['inlineEquation', [['latex', 'string']]],
  link: [
    'link',
    [
      ['url', 'string', { required: true }],
      ['title', 'string'],
      ['target', 'string'],
    ],
  ],
  mention: [
    'mention',
    [
      ['ref', 'string'],
      ['label', 'string'],
    ],
  ],
  reference: [
    'reference',
    [
      ['ref', 'string'],
      ['alias', 'string'],
      ['blockId', 'string'],
      ['heading', 'string'],
      ['label', 'string'],
      ['quote', 'string'],
      ['revision', 'string'],
      ['root', 'string'],
      ['embed', 'boolean'],
    ],
  ],
  table: ['table', [['colSizes', 'json']]],
  tableCell: [
    'tableCell',
    [
      ['header', 'boolean'],
      ['colSpan', 'number'],
      ['rowSpan', 'number'],
      ['background', 'string'],
    ],
  ],
  tableRow: ['tableRow', [['height', 'number']]],
  video: [
    'video',
    [
      [
        'url',
        'string',
        { required: true, validate: isStoredInterchangeUrl('media') },
      ],
      [
        'sourceUrl',
        'string',
        { validate: isStoredInterchangeUrl('navigation') },
      ],
      ['provider', 'string'],
      ['width', 'json'],
    ],
  ],
};

export const resolvePluginKey = (pluginOrKey: unknown): string | undefined => {
  if (typeof pluginOrKey === 'string') return pluginOrKey;
  if (!pluginOrKey || typeof pluginOrKey !== 'object') return undefined;
  const rec = pluginOrKey as {
    readonly handle?: { readonly key?: unknown; readonly name?: unknown };
    readonly key?: unknown;
    readonly name?: unknown;
  };
  for (const c of [rec.key, rec.name, rec.handle?.key, rec.handle?.name]) {
    if (typeof c === 'string' && c.length > 0) return c;
  }
  return undefined;
};

const buildKnownPropertyMap = (
  kit: MarkdownKit,
  pluginsByKey: ReadonlyMap<string, unknown>,
  resolveType: (key: string) => string | undefined
): ReadonlyMap<string, readonly KnownProp[]> => {
  const map = new Map<string, KnownProp[]>();
  const add = (
    owner: string,
    key: string,
    placement: 'element' | 'text',
    targetTypes?: readonly string[],
    value?: MarkdownPropertyValueSpec
  ) => {
    let list = map.get(owner);
    if (!list) map.set(owner, (list = []));
    list.push({ key, placement, targetTypes, value });
  };
  const has = (k: string) => kit.plugins.pluginKeys.has(k);
  const targetTypes = (key: string) => {
    const cfg = kit.plugins.pluginOptions.get(key)?.targetPlugins;
    if (Array.isArray(cfg)) {
      return cfg.flatMap((p) => {
        const name = resolvePluginKey(p);
        return name ? [resolveType(name) ?? name] : [];
      });
    }
    return [resolveType('paragraph') ?? 'paragraph'];
  };

  for (const [owner, [elType, specs]] of Object.entries(STATIC_ELEMENT_PROPS)) {
    if (!pluginsByKey.has(owner)) continue;
    for (const [key, kind, extra] of specs) {
      add(owner, key, 'element', [elType], { kind, ...extra });
    }
  }
  if (has('list')) {
    const targets = targetTypes('list');
    if (has('image')) targets.push(resolveType('image') ?? 'image');
    add('list', 'listType', 'element', targets, {
      kind: 'enum',
      values: ['bulleted', 'numbered', 'task'],
    });
    for (const [k, kind] of [
      ['listId', 'string'],
      ['listStart', 'number'],
      ['listRestart', 'number'],
      ['listStyle', 'string'],
      ['checked', 'boolean'],
      ['indent', 'number'],
    ] as const) {
      add('list', k, 'element', targets, { kind });
    }
  }
  if (has('indent')) {
    add('indent', 'indent', 'element', targetTypes('indent'), {
      kind: 'number',
    });
  }
  if (has('textAlign')) {
    const blocks = [...kit.schema.nodes.keys()].filter(
      (t) => !kit.schema.isInline(t)
    );
    if (
      !kit.plugins.disabledPluginKeys?.includes('paragraph') &&
      !blocks.includes('paragraph')
    ) {
      blocks.push('paragraph');
    }
    add(
      'textAlign',
      'textAlign',
      'element',
      blocks.filter((t) => !kit.schema.isVoid(t) && !kit.schema.isObject(t)),
      { kind: 'enum', values: ['left', 'center', 'right', 'justify'] }
    );
  }
  if (has('mediaEmbed')) {
    const t = resolveType('mediaEmbed') ?? 'mediaEmbed';
    add('mediaEmbed', 'url', 'element', [t], {
      kind: 'string',
      required: true,
      validate: isStoredInterchangeUrl('embed'),
    });
    add('mediaEmbed', 'sourceUrl', 'element', [t], {
      kind: 'string',
      validate: isStoredInterchangeUrl('navigation'),
    });
    add('mediaEmbed', 'provider', 'element', [t], { kind: 'string' });
  }
  for (const k of BOOLEAN_MARKS) {
    if (has(k)) {
      add(k, k, 'text', undefined, {
        default: false,
        kind: 'boolean',
        omitDefault: true,
      });
    }
  }
  if (has('script')) {
    add('script', 'script', 'text', undefined, {
      kind: 'enum',
      values: ['sub', 'sup'],
    });
  }
  for (const k of STRING_MARKS) {
    if (has(k)) add(k, k, 'text', undefined, { kind: 'string' });
  }
  for (const pluginKey of kit.plugins.pluginKeys) {
    if (map.has(pluginKey)) continue;
    const elType = resolveType(pluginKey) ?? pluginKey;
    const props = kit.schema.nodes.get(elType)?.properties as
      | Record<string, Record<string, unknown>>
      | undefined;
    if (!props || typeof props !== 'object') continue;
    for (const [propKey, propDesc] of Object.entries(props)) {
      const rv = (
        propDesc?.value && typeof propDesc.value === 'object'
          ? propDesc.value
          : propDesc
      ) as Record<string, unknown> | undefined;
      add(pluginKey, propKey, 'element', [elType], {
        kind: (typeof rv?.kind === 'string'
          ? rv.kind
          : 'string') as MarkdownPropertyValueSpec['kind'],
        ...(rv && 'default' in rv ? { default: rv.default } : {}),
        ...(rv?.omitDefault === true ? { omitDefault: true } : {}),
        ...(rv?.required === true ? { required: true } : {}),
        ...(typeof rv?.validate === 'function'
          ? { validate: rv.validate as (v: unknown) => boolean }
          : {}),
        ...(Array.isArray(rv?.values)
          ? { values: rv.values as readonly string[] }
          : {}),
      });
    }
  }
  return map;
};
