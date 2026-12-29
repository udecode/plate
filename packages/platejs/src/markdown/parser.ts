import { sameValue } from '../core';
import { MarkdownPluginConfigurationError } from './diagnostics';
import type { Block, BlockOptions } from './grammar/blocks';
import { entityAt, isPunct, type Syntax, type TagKind } from './grammar/text';
import type { Nodes, Root, Text } from './mdast';
import { joinTexts, markEscaped, type ReadOptions, sourcePoints } from './read';
import { resolveMarkdownReferences } from './references';
import {
  attachRemarkPlugins,
  extensionsIn,
  isSameRemarkPlugins,
  readRemarkPlugins,
  type RemarkEntry,
  unsafePatterns,
} from './remark';
import { adoptTags, readTaggedMarkdown } from './rules/tags';
import type { MarkdownRuntime } from './runtime';
import { readMathSafely } from './safety';
import type {
  MarkdownProcessor,
  MarkdownStringifyOptions,
  MarkdownSyntaxOptions,
} from './types';
import { createMarkdownWriter, type WriteMarkdown } from './write';

export type MarkdownTree = Readonly<{
  /** The leaf at the end that more source would go on. */
  growing: Block | null;
  tree: Root;
  /** Where the first line starts that source below may still change. */
  unsure: number;
}>;

/** Reads for one kit with one set of options. Caches key on its identity. */
type MarkdownParser = Readonly<{
  /** Whether each block reads alone as it does in the whole source. */
  isLocal: boolean;
  /** Whether no plugin changes the tree, so a part of a block reads alone too. */
  isPlain: boolean;
  /** Reads a source and runs the plugins. `tag` is one more block tag. */
  parse: (
    source: string,
    options?: BlockOptions & ReadOptions & { tag?: string }
  ) => MarkdownTree;
  plugins: readonly RemarkEntry[];
  processor: MarkdownProcessor | null;
  /** Reads what a writer wrote, without plugins. */
  read: (source: string) => Root;
  syntax: Syntax;
}>;

const PARTS = {
  gfm: ['autolinks', 'footnotes', 'strikethrough', 'tables', 'tasks'],
  math: ['singleDollarTextMath'],
  syntax: ['cjk', 'emoji', 'gfm', 'math', 'mdx'],
};

const checkParts = (name: keyof typeof PARTS, value: unknown): void => {
  if (typeof value !== 'object' || !value) return;
  const unknown = Object.keys(value).find((key) => !PARTS[name].includes(key));

  if (unknown) {
    throw new MarkdownPluginConfigurationError(
      `Markdown ${name === 'syntax' ? 'syntax' : `syntax "${name}"`} has unknown option "${unknown}". Use one of: ${PARTS[name].join(', ')}.`
    );
  }
};

const syntaxOf = (
  options: MarkdownSyntaxOptions | null,
  { decodeByNode, tags }: MarkdownRuntime['formats']
): Syntax => {
  const { cjk, emoji, gfm, math, mdx } = options ?? {};
  const parts = typeof gfm === 'object' ? gfm : {};
  const has = (part?: boolean) => !!gfm && part !== false;

  checkParts('syntax', options);
  checkParts('gfm', gfm);
  checkParts('math', math);

  return {
    autolinks: has(parts.autolinks),
    cjk,
    emoji,
    footnotes: has(parts.footnotes),
    math: !!math,
    mdx,
    singleDollar:
      !!math &&
      (typeof math !== 'object' || math.singleDollarTextMath !== false),
    strike: has(parts.strikethrough),
    tables: has(parts.tables),
    tags,
    tasks: has(parts.tasks),
    wikilinks: decodeByNode.has('wikilink'),
  };
};

/** Marks what `raw` escapes in a text, and unifies its line endings. */
const adoptText = (node: Text, raw: string): void => {
  const { value } = node;
  const marks: Array<[from: number, to: number]> = [];
  let text = '';
  let at = 0;

  for (let i = 0; i < raw.length && at < value.length;) {
    const entity = raw[i] === '&' ? entityAt(raw, i) : null;
    const isEscape = raw[i] === '\\' && isPunct(raw.charCodeAt(i + 1));
    const part = entity?.value ?? raw[i + Number(isEscape)];

    if (entity || isEscape) {
      if (value.startsWith(part, at)) {
        marks.push([text.length, text.length + part.length]);
        text += part;
        at += part.length;
      }
      i = entity?.to ?? i + 2;
      continue;
    }
    i += 1;
    if (value[at] !== part) continue;
    at += 1;
    if (part === '\r') {
      if (value[at] === '\n') at += 1;
      if (raw[i] === '\n') i += 1;
      text += '\n';
    } else text += part;
  }
  node.value = text + value.slice(at).replace(/\r\n?/g, '\n');
  for (const [from, to] of marks) markEscaped(node, from, to);
};

/** Gives the tree of another parser what Plate's own reader records. */
const adoptTree = (
  tree: Root,
  source: string,
  syntax: Syntax,
  read: (source: string) => Root
): void => {
  const point = sourcePoints(source);
  // Other parsers count positions behind a byte order mark.
  const shift = source.startsWith('\uFEFF') ? 1 : 0;
  const visit = (node: Nodes): void => {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;

    if (from !== undefined && to !== undefined) {
      node.position = { end: point(to + shift), start: point(from + shift) };
      if (node.type === 'text') {
        adoptText(node, source.slice(from + shift, to + shift));
      }
    }
    if ('children' in node) node.children.forEach(visit);
  };

  visit(tree);
  adoptTags(tree, source, syntax, read);
  resolveMarkdownReferences(tree);
};

const createParser = ({
  formats,
  options,
}: Pick<MarkdownRuntime, 'formats' | 'options'>): MarkdownParser => {
  const syntax = syntaxOf(options.syntax, formats);
  const processor = options.processor?.() ?? null;
  const entries = readRemarkPlugins(options.remarkPlugins);
  const read = (
    source: string,
    how: BlockOptions & ReadOptions = {},
    own = syntax
  ): MarkdownTree => {
    if (!processor) {
      const { growing, tree, unsure } = readTaggedMarkdown(source, own, how);

      return { growing, tree, unsure };
    }
    const tree = processor.parse(source) as Root;

    if (tree?.type !== 'root') {
      throw new MarkdownPluginConfigurationError(
        'Markdown processor must return an mdast root from "parse".'
      );
    }
    adoptTree(tree, source, own, (text) => read(text, {}, own).tree);

    return { growing: null, tree, unsure: 0 };
  };
  const plugins = attachRemarkPlugins(
    entries,
    'parse',
    (source) => read(source).tree
  );

  return {
    isLocal: !processor && plugins.isLocal,
    isPlain: !processor && plugins.isEmpty,
    parse(source, { tag, ...how } = {}) {
      const { tree: parsed, ...rest } = read(
        source,
        { ...how, separate: true },
        tag
          ? {
              ...syntax,
              tags: new Map<string, TagKind>(syntax.tags).set(tag, 'block'),
            }
          : syntax
      );
      const tree = plugins.transform(parsed, source);

      joinTexts(tree);
      readMathSafely(tree);

      return { ...rest, tree };
    },
    plugins: entries,
    processor,
    read: (source) => read(source).tree,
    syntax,
  };
};

type Options = MarkdownRuntime['options'];

const isSameOptions = (a: Options, b: Options): boolean =>
  a.processor === b.processor &&
  sameValue(a.syntax, b.syntax) &&
  isSameRemarkPlugins(a.remarkPlugins, b.remarkPlugins);

type Parsers = Array<Readonly<{ options: Options; parser: MarkdownParser }>>;

const parsers = new WeakMap<MarkdownRuntime['formats'], Parsers>();
const MAX_CACHED = 8;

/**
 * The parser of a runtime. A copy of an editor has a clone of its options, so
 * those compare by value, while a kit keeps its compiled formats.
 */
export const getMarkdownParser = ({
  formats,
  options,
}: Pick<MarkdownRuntime, 'formats' | 'options'>): MarkdownParser => {
  const cached = parsers.get(formats) ?? [];
  const found = cached.find((entry) => isSameOptions(entry.options, options));

  if (found) return found.parser;
  const parser = createParser({ formats, options });

  parsers.set(formats, [...cached.slice(1 - MAX_CACHED), { options, parser }]);

  return parser;
};

/** Writes for one kit with one set of options. */
type MarkdownWriter = Readonly<{
  /** Runs the plugins on a tree, before it is written. */
  transform: (tree: Root) => Root;
  write: WriteMarkdown;
}>;

type WriterOptions = MarkdownStringifyOptions | null | undefined;

const createWriter = (
  { isLocal, plugins, processor, read, syntax }: MarkdownParser,
  options: WriterOptions
): MarkdownWriter => {
  const { data, transform } = attachRemarkPlugins(plugins, 'serialize', read);

  const stringify = processor?.stringify?.bind(processor);

  if (stringify) return { transform, write: (tree) => String(stringify(tree)) };

  return {
    transform,
    write: createMarkdownWriter({
      bareLinks:
        !!syntax.autolinks && isLocal && options?.resourceLink !== true,
      extensions: [
        ...extensionsIn(data.toMarkdownExtensions),
        { unsafe: unsafePatterns(plugins) },
        { ...(data.settings as object), ...options },
      ],
      syntax,
    }),
  };
};

type Writers = Array<
  Readonly<{ options: WriterOptions; writer: MarkdownWriter }>
>;

const writers = new WeakMap<MarkdownParser, Writers>();

export const getMarkdownWriter = (
  parser: MarkdownParser,
  options: WriterOptions
): MarkdownWriter => {
  const cached = writers.get(parser) ?? [];
  const found = cached.find((entry) => sameValue(entry.options, options));

  if (found) return found.writer;
  const writer = createWriter(parser, options);

  writers.set(parser, [...cached.slice(1 - MAX_CACHED), { options, writer }]);

  return writer;
};
