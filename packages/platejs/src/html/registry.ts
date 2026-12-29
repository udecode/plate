import {
  type CompiledPlugins,
  type CompiledSchema,
  compilePlugins,
  contributionFacet,
  type Editor,
  formatFacet,
  getPluginStore,
  type Plugin,
  schemaFacet,
} from '../core';
import { getOrInit, isObj, isString } from '../core/plugin-utils';
import { compileBorderSchema } from '../core/validate-border';
import { startingPluginState } from '../interchange/plugin-state';
import {
  compileHtmlRule,
  type HtmlDocumentContext,
  type HtmlMatcher,
} from './html-parse.rules.internal';
import { LIST_MARKER, type ListMarkerReader } from './list-shared';

type Decode = (context: Record<string, unknown>) => unknown;

/** What a plugin says about its element, mark or property in HTML. */
export interface HtmlCodec {
  readonly continuation?: Decode;
  readonly createsElement: boolean;
  readonly decode?: Decode;
  readonly decodeOnly: boolean;
  readonly deserialize?: (
    element: unknown,
    context: Record<string, unknown>
  ) => unknown;
  readonly encode?: Decode;
  /** Whether the element takes blocks and no text. */
  readonly isBlockOnly: boolean;
  readonly isInline: boolean;
  readonly isMarkableVoid: boolean;
  readonly isVoid: boolean;
  /** The type of the element, or the key of the mark or property. */
  readonly key: string;
  readonly kind: 'element' | 'mark' | 'property';
  readonly match: readonly HtmlMatcher[];
  readonly pluginKey: string;
  readonly pluginState?: unknown;
  readonly prepareDocument?: (context: HtmlDocumentContext) => void;
  readonly priority: number;
  readonly serialize?: (
    node: unknown,
    context: Readonly<{ childrenHtml: string }>
  ) => unknown;
}

/** The codecs that may read an element with one tag, the first ones first. */
interface Readers {
  readonly element: readonly HtmlCodec[];
  readonly mark: readonly HtmlCodec[];
  readonly property: readonly HtmlCodec[];
}
type TagReaders = Readonly<{
  any: Readers;
  /** Those that also match without any attribute. */
  bare: Readers;
}>;

export interface HtmlCodecs {
  readonly admitsIframe: boolean;
  readonly admitsMathml: boolean;
  readonly all: readonly HtmlCodec[];
  readonly byTag: ReadonlyMap<string, TagReaders>;
  /** The codec that writes each type of element, or else the first that reads it. */
  readonly elements: ReadonlyMap<string, HtmlCodec>;
  readonly hasHeadingType: boolean;
  readonly hasRowType: boolean;
  readonly hasTableTypes: boolean;
  readonly imageType?: 'image' | 'img';
  /** The types that stand in a line of text. */
  readonly inlineTypes: ReadonlySet<string>;
  readonly known: ReadonlySet<string>;
  readonly linkSchemes?: readonly string[];
  /** The codecs that write marks, the innermost first. */
  readonly marks: readonly HtmlCodec[];
  readonly options: CompiledPlugins['pluginOptions'];
  readonly otherTags: TagReaders;
  /** The codecs that write properties of blocks. */
  readonly properties: readonly HtmlCodec[];
  readonly readMarker?: ListMarkerReader;
  /** Whether any plugin has a meaning for HTML that comes in. */
  readonly reads: boolean;
}

/** Types and marks that the reader knows without a codec. */
const READ_KEYS =
  'backgroundColor bold bookmark code codeBlock color column columnGroup details fontFamily fontSize heading highlight horizontalRule hr image indent italic kbd lineHeight link list mediaEmbed pageFlow paragraphBorder paragraphShading script strikethrough table tableCell textAlign underline'.split(
    ' '
  );
const NO_ATTRIBUTES = { css: () => ({}), get: () => null };

const compiledPlugins = new WeakMap<readonly Plugin[], CompiledPlugins>();

/** Plugins come compiled from an editor, or as a list from a caller. */
export const resolveCompiledPlugins = (
  plugins: unknown
): CompiledPlugins | undefined => {
  if (
    isObj(plugins) &&
    typeof plugins.getFacet === 'function' &&
    plugins.pluginKeys instanceof Set
  ) {
    return plugins as unknown as CompiledPlugins;
  }
  if (!Array.isArray(plugins) || !plugins.length) return undefined;
  return getOrInit(compiledPlugins, plugins as readonly Plugin[], () =>
    compilePlugins(plugins as readonly Plugin[])
  );
};

type NodeSpec = Readonly<{
  blockContent?: boolean;
  content?: string;
  inline?: boolean;
  markableVoid?: boolean;
  void?: boolean | string;
}>;

/** What the plugins declare: types of elements, marks and properties. */
const readDeclarations = (
  plugins: CompiledPlugins,
  schema: CompiledSchema | null
) => {
  const known = new Set<string>(plugins.pluginKeys);
  const marks = new Set<string>();
  const nodes = new Map<string, NodeSpec>();
  const properties = new Map<string, string[]>();
  const typeOf = new Map<string, string>();
  const addNode = (type: string, spec: unknown, pluginKey?: string) => {
    known.add(type);
    if (isObj(spec)) nodes.set(type, spec);
    if (pluginKey) typeOf.set(pluginKey, type);
  };
  for (const own of plugins.getFacet(schemaFacet)) {
    const pluginKey = 'pluginKey' in own ? own.pluginKey : undefined;
    if (own.kind === 'mark') marks.add(own.key);
    else if (own.kind === 'property') {
      getOrInit(properties, pluginKey ?? own.key, () => []).push(own.key);
    } else if (own.kind === 'node') {
      const { def, node, type } = own as unknown as Readonly<{
        def?: Record<string, unknown>;
        node?: Record<string, unknown>;
        type?: string;
      }>;
      const spec = node ?? def;
      const name = isString(spec?.type) ? spec.type : type;
      if (name) addNode(name, spec, pluginKey);
    } else if (own.kind === 'raw' && isObj(own.schema)) {
      const { element, elements, mark, properties: raw } = own.schema;
      if (mark !== undefined && pluginKey) marks.add(pluginKey);
      if (pluginKey && isObj(raw)) properties.set(pluginKey, Object.keys(raw));
      if (isObj(element)) {
        const name = isString(element.type) ? element.type : pluginKey;
        if (name) addNode(name, element, pluginKey);
      }
      if (isObj(elements)) {
        for (const [type, spec] of Object.entries(elements)) {
          addNode(type, spec);
        }
      }
    }
  }
  for (const [type, spec] of schema?.nodes ?? []) {
    known.add(type);
    nodes.set(type, spec);
  }
  return { known, marks, nodes, properties, typeOf };
};

const functionOf = <T>(value: unknown): T | undefined =>
  typeof value === 'function' ? (value as T) : undefined;
const isInlineNode = (node?: NodeSpec): boolean =>
  Boolean(
    node?.inline || node?.void === 'inline' || node?.void === 'markable-inline'
  );

const schemesOf = (link: unknown): readonly string[] | undefined =>
  isObj(link) && Array.isArray(link.allowedSchemes)
    ? link.allowedSchemes
    : undefined;

const readCodecs = (
  plugins: CompiledPlugins,
  schema: CompiledSchema | null
): HtmlCodecs => {
  const { known, marks, nodes, properties, typeOf } = readDeclarations(
    plugins,
    schema
  );
  const provided = plugins.facetValues.get(formatFacet) as
    | ReadonlyArray<
        Readonly<{
          codec: unknown;
          format: string;
          isMark?: boolean;
          key: string;
        }>
      >
    | undefined;
  const entries =
    provided?.filter(({ format }) => format === 'html') ??
    Array.from(plugins.getFacet(formatFacet).get('html') ?? [], (entry) => ({
      codec: entry[1] as unknown,
      isMark: undefined,
      key: entry[0],
    }));
  const all: HtmlCodec[] = [];
  for (const { codec, isMark, key } of entries) {
    if (key === 'html') continue;
    for (const raw of Array.isArray(codec) ? codec : [codec]) {
      if (!isObj(raw)) continue;
      const type = typeOf.get(key) ?? key;
      const node = nodes.get(type);
      const own = properties.get(key);
      const isElement = Boolean(node) || raw.createsElement === true;
      const kind = isElement
        ? 'element'
        : isMark || raw.__isMark || marks.has(key)
          ? 'mark'
          : own
            ? 'property'
            : 'element';
      const names = {
        element: type,
        mark: isString(raw.__key) && raw.__key ? raw.__key : key,
        property: own?.length === 1 ? own[0] : key,
      };
      const isVoid = Boolean(node?.void);
      const isInline = isInlineNode(node);
      const takesBlocks =
        node?.blockContent ||
        (node?.content && !/(?:inline|text)/.test(node.content));
      const match = Array.isArray(raw.match) ? raw.match : [raw.match];
      all.push({
        continuation: functionOf(raw.continuation),
        createsElement:
          kind === 'element' &&
          raw.createsElement === true &&
          (Boolean(own) || !node),
        decode: functionOf(raw.decode),
        decodeOnly: raw.decodeOnly === true,
        deserialize: functionOf(raw.deserialize),
        encode: functionOf(raw.encode),
        isBlockOnly: Boolean(takesBlocks) && !isInline && !isVoid,
        isInline,
        isMarkableVoid: Boolean(
          node?.void === 'markable-inline' || node?.markableVoid
        ),
        isVoid,
        key: names[kind],
        kind,
        match: match.filter(isObj).map(compileHtmlRule),
        pluginKey: key,
        pluginState: startingPluginState(plugins, key),
        prepareDocument: functionOf(raw.prepareDocument),
        priority: Number.isFinite(raw.priority) ? Number(raw.priority) : 0,
        serialize: functionOf(raw.serialize),
      });
    }
  }
  // Codecs with one priority keep the order of their plugins.
  all.sort((a, b) => b.priority - a.priority);

  const readers = all.filter(
    ({ decode, deserialize, match }) => (decode ?? deserialize) && match.length
  );
  const readersOf = (tag: string): TagReaders => {
    const named = readers.filter(({ match }) =>
      match.some(({ tags: own }) => own?.includes(tag) ?? true)
    );
    const pick = (codecs: readonly HtmlCodec[]): Readers => {
      const of = (kind: HtmlCodec['kind']) =>
        codecs.filter((codec) => codec.kind === kind);
      return {
        element: of('element'),
        mark: of('mark'),
        property: of('property'),
      };
    };
    return {
      any: pick(named),
      bare: pick(
        named.filter(({ match }) =>
          match.some(
            ({ matches, tags: own }) =>
              (own?.includes(tag) ?? true) && matches(NO_ATTRIBUTES)
          )
        )
      ),
    };
  };
  const tags = new Set(
    readers.flatMap(({ match }) => match.flatMap((rule) => rule.tags ?? []))
  );
  const elements = new Map<string, HtmlCodec>();
  for (const codec of all) {
    if (codec.kind !== 'element') continue;
    const first = elements.get(codec.key);
    const writes = codec.encode ?? codec.serialize;
    if (!first || (writes && !(first.encode ?? first.serialize))) {
      elements.set(codec.key, codec);
    }
  }
  const matchesTag = (tag: string) =>
    all.some(
      ({ kind, match }) =>
        kind === 'element' && match.some((rule) => rule.tags?.includes(tag))
    );
  const hasNoType = (type: string) => !known.has(type);
  const writersOf = (kind: HtmlCodec['kind']) =>
    all.filter((codec) => codec.kind === kind && codec.encode);
  const marker = plugins
    .getFacet(contributionFacet)
    .find(({ id }) => id === LIST_MARKER);
  return {
    admitsIframe: known.has('mediaEmbed') || matchesTag('iframe'),
    admitsMathml: matchesTag('math'),
    all,
    byTag: new Map(Array.from(tags, (tag) => [tag, readersOf(tag)])),
    elements,
    hasHeadingType: known.has('heading') && hasNoType('h1'),
    hasRowType:
      (known.has('tableRow') || known.has('table')) && hasNoType('tr'),
    hasTableTypes:
      (known.has('tableCell') || known.has('table')) && hasNoType('td'),
    imageType: schema?.nodes.has('img')
      ? 'img'
      : known.has('image')
        ? 'image'
        : undefined,
    inlineTypes: new Set(
      Array.from(nodes)
        .filter(([, node]) => isInlineNode(node))
        .map(([type]) => type)
    ),
    known,
    linkSchemes: schemesOf(startingPluginState(plugins, 'link')),
    marks: writersOf('mark'),
    options: plugins.pluginOptions,
    otherTags: readersOf(''),
    properties: writersOf('property'),
    readMarker: functionOf<ListMarkerReader>(marker?.value),
    reads:
      readers.length > 0 ||
      all.some((codec) => codec.prepareDocument) ||
      READ_KEYS.some((key) => known.has(key)),
  };
};

type CodecOwner = Readonly<{
  compiledPlugins?: CompiledPlugins;
  editor?: Editor;
  schema?: unknown;
}>;
const compiledSchemas = new WeakMap<CompiledPlugins, CompiledSchema>();
const resolved = new WeakMap<
  CompiledPlugins,
  Map<CompiledSchema | null, HtmlCodecs>
>();
const pluginsOf = ({ compiledPlugins: own, editor }: CodecOwner) =>
  own ?? editor?.state.plugins;
const givenSchemaOf = ({
  editor,
  schema,
}: CodecOwner): CompiledSchema | null =>
  isObj(schema) && schema.nodes instanceof Map
    ? (schema as unknown as CompiledSchema)
    : (editor?.state.schema ?? null);

/** The schema that a document has to fit, or that an editor with these plugins would have. */
export const resolveSchema = (owner: CodecOwner): CompiledSchema | null => {
  const plugins = pluginsOf(owner);
  const given = givenSchemaOf(owner);
  if (given || !plugins) return given;
  return getOrInit(
    compiledSchemas,
    plugins,
    () =>
      compileBorderSchema(
        plugins.getFacet(schemaFacet),
        undefined,
        plugins.pluginKeys,
        plugins.pluginOptions,
        plugins.pluginDefs
      ).schema
  );
};

/** The HTML codecs of an editor, or of a list of plugins. */
export const resolveCodecs = (owner: CodecOwner): HtmlCodecs | null => {
  const plugins = pluginsOf(owner);
  if (!plugins) return null;
  const schema = givenSchemaOf(owner);
  const codecs = getOrInit(
    getOrInit(resolved, plugins, () => new Map()),
    schema,
    () => readCodecs(plugins, schema)
  );
  return codecs.all.length || codecs.reads ? codecs : null;
};

/** The state of a plugin's store, read once in an operation. */
export const createStateReader = (editor?: Editor) => {
  const states = new Map<string, unknown>();
  return (pluginKey: string): unknown =>
    editor &&
    getOrInit(states, pluginKey, () => {
      try {
        return getPluginStore(editor, pluginKey).get() ?? null;
      } catch {
        return null;
      }
    });
};

/** The schemes that links may have now, or none when any safe one will do. */
export const resolveLinkSchemes = (
  codecs: HtmlCodecs | null,
  stateOf: (pluginKey: string) => unknown
): readonly string[] | undefined =>
  schemesOf(stateOf('link')) ?? codecs?.linkSchemes;
