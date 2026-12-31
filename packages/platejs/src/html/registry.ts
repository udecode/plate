import * as C from '../core';
import { getOrInit, isObj, isString } from '../core/plugin-utils';
import { startingPluginState } from '../interchange/plugin-state';
import { LIST_MARKER, type ListMarkerReader } from './engine/list';
import {
  compileHtmlRule,
  type HtmlDocumentContext,
  type HtmlMatcher,
} from './style';

type Decode = (context: Record<string, unknown>) => unknown;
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
  readonly isBlockOnly: boolean;
  readonly isInline: boolean;
  readonly isMarkableVoid: boolean;
  readonly isVoid: boolean;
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
type Readers = Readonly<{
  element: readonly HtmlCodec[];
  mark: readonly HtmlCodec[];
  property: readonly HtmlCodec[];
}>;
type TagReaders = Readonly<{ any: Readers; bare: Readers }>;
export interface HtmlCodecs {
  readonly admitsIframe: boolean;
  readonly admitsMathml: boolean;
  readonly all: readonly HtmlCodec[];
  readonly byTag: ReadonlyMap<string, TagReaders>;
  readonly elements: ReadonlyMap<string, HtmlCodec>;
  readonly hasHeadingType: boolean;
  readonly hasPrepare: boolean;
  readonly hasReaders: boolean;
  readonly hasRowType: boolean;
  readonly hasTableTypes: boolean;
  readonly imageType?: 'image' | 'img';
  readonly inlineTypes: ReadonlySet<string>;
  readonly known: ReadonlySet<string>;
  readonly linkSchemes?: readonly string[];
  readonly marks: readonly HtmlCodec[];
  readonly options: C.CompiledPlugins['options'];
  readonly otherTags: TagReaders;
  readonly properties: readonly HtmlCodec[];
  readonly readMarker?: ListMarkerReader;
  readonly reads: boolean;
}
type NodeSpec = Readonly<{
  blockContent?: boolean;
  content?: string;
  inline?: boolean;
  markableVoid?: boolean;
  void?: boolean | string;
}>;

const READ_KEYS =
  'backgroundColor bold bookmark code codeBlock color column columnGroup details fontFamily fontSize heading highlight horizontalRule hr image indent italic kbd lineHeight link list mediaEmbed pageFlow paragraphBorder paragraphShading script strikethrough table tableCell textAlign underline'.split(
    ' '
  );
const NO_ATTRS = { css: () => ({}), get: () => null };
const compiledPlugins = new WeakMap<readonly C.Plugin[], C.CompiledPlugins>();
const resolved = new WeakMap<
  C.CompiledPlugins,
  Map<C.EditorSchema | null, HtmlCodecs>
>();

export const resolveCompiledPlugins = (
  plugins: unknown
): C.CompiledPlugins | undefined =>
  isObj(plugins) &&
  typeof plugins.getFacet === 'function' &&
  plugins.keys instanceof Set
    ? (plugins as unknown as C.CompiledPlugins)
    : Array.isArray(plugins) && plugins.length
      ? getOrInit(compiledPlugins, plugins as readonly C.Plugin[], () =>
          C.compilePlugins(plugins as readonly C.Plugin[])
        )
      : undefined;

const fnOf = <T>(v: unknown): T | undefined =>
  typeof v === 'function' ? (v as T) : undefined;
const isInlineNode = (n?: NodeSpec) =>
  Boolean(n?.inline || n?.void === 'inline' || n?.void === 'markable-inline');
const schemesOf = (l: unknown): readonly string[] | undefined =>
  isObj(l) && Array.isArray(l.allowedSchemes) ? l.allowedSchemes : undefined;

const indexReaders = (all: readonly HtmlCodec[]) => {
  const readers = all.filter(
    ({ decode, deserialize, match }) => (decode ?? deserialize) && match.length
  );
  const pick = (list: readonly HtmlCodec[]): Readers => ({
    element: list.filter((c) => c.kind === 'element'),
    mark: list.filter((c) => c.kind === 'mark'),
    property: list.filter((c) => c.kind === 'property'),
  });
  const readersOf = (tag: string): TagReaders => {
    const named = readers.filter(({ match }) =>
      match.some(({ tags }) => tags?.includes(tag) ?? true)
    );
    return {
      any: pick(named),
      bare: pick(
        named.filter(({ match }) =>
          match.some(
            ({ matches, tags }) =>
              (tags?.includes(tag) ?? true) && matches(NO_ATTRS)
          )
        )
      ),
    };
  };
  const tags = new Set(
    readers.flatMap(({ match }) => match.flatMap((r) => r.tags ?? []))
  );
  return {
    byTag: new Map(Array.from(tags, (t) => [t, readersOf(t)])),
    otherTags: readersOf(''),
    readers,
  };
};

const readCodecs = (
  plugins: C.CompiledPlugins,
  schema: C.EditorSchema | null
): HtmlCodecs => {
  const effectiveSchema = schema ?? plugins.getFacet(C.schemaFacet);
  const [known, marks, nodes, properties, typeOf] = [
    new Set<string>(plugins.keys),
    new Set<string>(effectiveSchema.marks.keys()),
    new Map<string, NodeSpec>(),
    new Map<string, string[]>(),
    new Map<string, string>(),
  ];
  const addNode = (type: string, spec: unknown, pk?: string) => {
    known.add(type);
    if (isObj(spec)) nodes.set(type, spec);
    if (pk) typeOf.set(pk, type);
  };
  for (const [type, spec] of effectiveSchema.nodes) {
    addNode(type, spec, spec.pluginKey);
  }
  for (const [propKey] of effectiveSchema.properties) {
    getOrInit(properties, propKey, () => []).push(propKey);
  }
  const htmlFormats = plugins.getFacet(C.formatFacet).get('html');
  const entries: Array<{ codec: unknown; isMark?: boolean; key: string }> = [];
  if (htmlFormats) {
    for (const [key, list] of htmlFormats) {
      for (const entry of list) {
        entries.push({ codec: entry.rule, isMark: entry.isMark, key });
      }
    }
  }
  const all: HtmlCodec[] = [];
  for (const { codec, isMark, key } of entries) {
    if (key === 'html') continue;
    for (const raw of Array.isArray(codec) ? codec : [codec]) {
      if (!isObj(raw)) continue;
      const type = typeOf.get(key) ?? key;
      const [node, own] = [nodes.get(type), properties.get(key)];
      const kind =
        Boolean(node) || raw.createsElement === true
          ? 'element'
          : isMark || raw.__isMark || marks.has(key)
            ? 'mark'
            : own
              ? 'property'
              : 'element';
      const [isVoid, isInline] = [Boolean(node?.void), isInlineNode(node)];
      all.push({
        continuation: fnOf(raw.continuation),
        createsElement:
          kind === 'element' &&
          raw.createsElement === true &&
          (Boolean(own) || !node),
        decode: fnOf(raw.decode),
        decodeOnly: raw.decodeOnly === true,
        deserialize: fnOf(raw.deserialize),
        encode: fnOf(raw.encode),
        isBlockOnly:
          Boolean(
            node?.blockContent ||
            (node?.content && !/(?:inline|text)/.test(node.content))
          ) &&
          !isInline &&
          !isVoid,
        isInline,
        isMarkableVoid: Boolean(
          node?.void === 'markable-inline' ||
          node?.markableVoid ||
          (isInline && isVoid)
        ),
        isVoid,
        key:
          kind === 'element'
            ? type
            : kind === 'mark'
              ? isString(raw.__key) && raw.__key
                ? raw.__key
                : key
              : own?.length === 1
                ? own[0]
                : key,
        kind,
        match: (Array.isArray(raw.match) ? raw.match : [raw.match])
          .filter(isObj)
          .map(compileHtmlRule),
        pluginKey: key,
        pluginState: startingPluginState(plugins, key),
        prepareDocument: fnOf(raw.prepareDocument),
        priority: Number.isFinite(raw.priority) ? Number(raw.priority) : 0,
        serialize: fnOf(raw.serialize),
      });
    }
  }
  all.sort((a, b) => b.priority - a.priority);
  const { byTag, otherTags, readers } = indexReaders(all);
  const elements = new Map<string, HtmlCodec>();
  for (const c of all) {
    if (
      c.kind === 'element' &&
      (!elements.get(c.key) ||
        ((c.encode ?? c.serialize) &&
          !(elements.get(c.key)?.encode ?? elements.get(c.key)?.serialize)))
    ) {
      elements.set(c.key, c);
    }
  }
  const matchesTag = (tag: string) =>
    all.some(
      ({ kind, match }) =>
        kind === 'element' && match.some((r) => r.tags?.includes(tag))
    );
  const marker = plugins
    .getFacet(C.contributionFacet)
    .find(({ id }) => id === LIST_MARKER);
  return {
    admitsIframe: known.has('mediaEmbed') || matchesTag('iframe'),
    admitsMathml: matchesTag('math'),
    all,
    byTag,
    elements,
    hasHeadingType: known.has('heading') && !known.has('h1'),
    hasPrepare: all.some((c) => c.prepareDocument),
    hasReaders: readers.length > 0,
    hasRowType:
      (known.has('tableRow') || known.has('table')) && !known.has('tr'),
    hasTableTypes:
      (known.has('tableCell') || known.has('table')) && !known.has('td'),
    imageType: effectiveSchema.nodes.has('img')
      ? 'img'
      : known.has('image')
        ? 'image'
        : undefined,
    inlineTypes: new Set(
      Array.from(nodes)
        .filter(([, n]) => isInlineNode(n))
        .map(([t]) => t)
    ),
    known,
    linkSchemes: schemesOf(startingPluginState(plugins, 'link')),
    marks: all.filter((c) => c.kind === 'mark' && c.encode),
    options: plugins.options,
    otherTags,
    properties: all.filter((c) => c.kind === 'property' && c.encode),
    readMarker: fnOf<ListMarkerReader>(marker?.value),
    reads:
      readers.length > 0 ||
      all.some((c) => c.prepareDocument) ||
      READ_KEYS.some((k) => known.has(k)),
  };
};

type CodecOwner = Readonly<{
  compiledPlugins?: C.CompiledPlugins;
  editor?: C.Editor;
  schema?: unknown;
}>;
const pluginsOf = ({ compiledPlugins: own, editor }: CodecOwner) =>
  own ?? editor?.plugins;
const givenSchemaOf = ({
  editor,
  schema,
}: CodecOwner): C.EditorSchema | null =>
  isObj(schema) && schema.nodes instanceof Map
    ? (schema as unknown as C.EditorSchema)
    : editor
      ? C.facet(editor, C.schemaFacet)
      : null;

export const resolveSchema = (owner: CodecOwner): C.EditorSchema | null => {
  const [plugins, given] = [pluginsOf(owner), givenSchemaOf(owner)];
  return given ?? plugins?.getFacet(C.schemaFacet) ?? null;
};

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

export const createStateReader = (editor?: C.Editor) => {
  const states = new Map<string, unknown>();
  return (pluginKey: string): unknown =>
    editor &&
    getOrInit(states, pluginKey, () => {
      try {
        return C.getPluginStore(editor, pluginKey).get() ?? null;
      } catch {
        return null;
      }
    });
};

export const resolveLinkSchemes = (
  codecs: HtmlCodecs | null,
  stateOf: (k: string) => unknown
): readonly string[] | undefined =>
  schemesOf(stateOf('link')) ?? codecs?.linkSchemes;
