import * as C from '../core';
import { getOrInit, isObj } from '../core/plugin-utils';
import { startingPluginState } from '../interchange/plugin-state';
import { LIST_MARKER, resolveIndentOptions } from './engine/list';
import { compileHtmlRule } from './engine/read';
import type { HtmlDocumentContext, HtmlMatcher } from './engine/read';
import { htmlStyleCodec } from './engine/style';

type Codec = {
  createsElement?: boolean;
  continuation?: (input: Record<string, unknown>) => Record<string, C.Json>;
  decode?(input: Record<string, unknown>): unknown;
  encode?(input: Record<string, unknown>): unknown;
  serialize?(node: C.NodeJSON, context: { childrenHtml: string }): string;
  match?: unknown;
  priority?: number;
  prepareDocument?: (context: HtmlDocumentContext) => void;
};
type Entry = {
  key: string;
  rule: Codec;
  mark: boolean;
  property: boolean;
  plugin: string;
};
type Reader = Entry & { match: HtmlMatcher };
const compiledPlugins = new WeakMap<readonly C.Plugin[], C.CompiledPlugins>();
const cache = new WeakMap<C.CompiledPlugins, HtmlCodecs>();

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

function compile(plugins?: C.CompiledPlugins) {
  const schema = plugins?.getFacet(C.schemaFacet);
  const known = new Set(plugins?.keys);
  const types = new Map<string, string>();
  for (const [type, spec] of schema?.nodes ?? []) {
    known.add(type);
    if (spec.pluginKey) types.set(spec.pluginKey, type);
  }
  const writers = new Map<string, Entry>();
  const formats = plugins?.getFacet(C.formatFacet).get('html');
  const priority = (a: { rule: Codec }, b: { rule: Codec }) =>
    (b.rule.priority ?? 0) - (a.rule.priority ?? 0);
  const all = new Map<NonNullable<Codec['prepareDocument']>, string>();
  const byTag = new Map<string, Reader[]>();
  const readers: Reader[] = [];
  for (const { key: plugin, rule, isMark } of [...(formats?.values() ?? [])]
    .flat()
    .sort(priority) as Array<{ key: string; rule: Codec; isMark?: boolean }>) {
    const key = types.get(plugin) ?? plugin;
    const mark = !!(isMark || schema?.marks.has(plugin));
    const property =
      !!schema?.properties.has(plugin) &&
      !mark &&
      !rule.createsElement &&
      !types.has(plugin);
    const entry = { key, plugin, rule, mark, property };
    if ((rule.encode || rule.serialize) && !writers.has(key)) {
      writers.set(key, entry);
    }
    if (rule.prepareDocument) {
      all.set(rule.prepareDocument, key);
    }
    if (!rule.decode) continue;
    for (const match of [rule.match]
      .flat()
      .filter(isObj)
      .map(compileHtmlRule)) {
      readers.push({ ...entry, match });
    }
  }
  readers.sort(
    (a, b) => priority(a, b) || +b.match.specific - +a.match.specific
  );
  return {
    plugins,
    styles: htmlStyleCodec,
    marker: plugins
      ?.getFacet(C.contributionFacet)
      .find(({ id }) => id === LIST_MARKER)?.value as
      | ((
          nodes: readonly C.NodeJSON[],
          node: C.ElementNode
        ) => { cssStyle: string; ordinal?: number } | undefined)
      | undefined,
    indent: resolveIndentOptions(plugins?.options.get('indent')),
    schema,
    known,
    writers,
    all,
    readers: (tag: string) =>
      getOrInit(byTag, tag, () =>
        readers.filter((r) => r.match.tags?.includes(tag) ?? true)
      ),
    matches: readers,
  };
}
export type HtmlCodecs = ReturnType<typeof compile>;
export function codecsFor(plugins: C.CompiledPlugins): HtmlCodecs {
  return getOrInit(cache, plugins, () => compile(plugins));
}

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

export function resolveCodecs(owner: CodecOwner): HtmlCodecs {
  const plugins = pluginsOf(owner);
  if (plugins) return codecsFor(plugins);
  const defaults = compile();
  for (const key of [
    'bookmark',
    'indent',
    'lineHeight',
    'pageFlow',
    'paragraphBorder',
    'paragraphShading',
    'textAlign',
  ]) {
    defaults.known.add(key);
  }
  const image: Reader = {
    key: 'image',
    plugin: 'image',
    mark: false,
    property: false,
    match: compileHtmlRule({ tag: 'img' }),
    rule: {
      decode({ element }) {
        const el = element as Element;
        const url = el.getAttribute('src');
        if (!url) return undefined;
        const alt = el.getAttribute('alt');
        const width = Number(el.getAttribute('width'));
        return {
          url,
          ...(alt && { alt }),
          ...(width > 0 && { width }),
          children: [{ text: '' }],
        };
      },
    },
  };
  return { ...defaults, readers: (tag) => (tag === 'img' ? [image] : []) };
}

export const liveState = (editor: C.Editor) => (key: string) => {
  try {
    return C.getPluginStore(editor, key).get();
  } catch {
    return undefined;
  }
};

export const stateFor = (codecs: HtmlCodecs, editor?: C.Editor) => {
  if (editor) return liveState(editor);
  const states = new Map<string, unknown>();
  return (key: string) =>
    getOrInit(
      states,
      key,
      () => codecs.plugins && startingPluginState(codecs.plugins, key)
    );
};
