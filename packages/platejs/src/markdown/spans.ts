import {
  type Descendant,
  isElementNode,
  isTextNode,
  sameValue,
  type TextNode,
} from '../core';
import {
  assertDetachedPlugins,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import { sha256HexSync } from '../internal/edge-crypto';
import {
  BYTE_ORDER_MARK,
  getMarkdownFrontmatter,
  MARKDOWN_FRONTMATTER_KEY,
} from './frontmatter';
import {
  buildMarkdownHostFromPlugins,
  projectDocumentForMarkdown,
} from './host';
import { createMarkdownRuntimeFromHost } from './runtime';
import { saveMarkdownSource, type SaveMemo } from './save';
import {
  contentOf,
  type MarkdownSource,
  readMarkdownSource,
  type SourceUnit,
  topOfSource,
} from './source';
import type {
  EditorDocumentValue,
  MarkdownParseOptions,
  MarkdownParsePolicy,
  MarkdownSerializePolicy,
  MarkdownSpanParseResult,
  MarkdownSpanSerializeResult,
  ParsedBlockSpan,
  SerializeMarkdownPreservingSpansInput,
} from './types';

type SpanSaveInput = Omit<
  SerializeMarkdownPreservingSpansInput,
  'options' | 'parseOptions'
>;

/** What a span says about a block, wherever the block stands. */
type Facts = Pick<
  ParsedBlockSpan,
  'encodedHash' | 'explicitBlockId' | 'rawHash'
>;

/** The name of a block at the end of its text, as in Obsidian. */
const BLOCK_NAME = /(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/;

const leavesOf = (nodes: readonly Descendant[]): TextNode[] =>
  nodes.flatMap((node) =>
    isTextNode(node) ? [node] : leavesOf(node.children)
  );

/** The id that the source gives a block, in an attribute or as `^name`. */
const explicitIdOf = (block: Descendant, raw: string): string | undefined => {
  if (!isElementNode(block)) return undefined;
  const { id } = block as Readonly<{ id?: unknown }>;

  if (typeof id === 'string' && id) return id;
  const name = BLOCK_NAME.exec(raw.trimEnd())?.[1];

  if (!name) return undefined;
  const leaf = leavesOf(block.children).findLast(({ text }) => text);
  const { code, text = '' }: Readonly<{ code?: unknown; text?: string }> =
    leaf ?? {};

  return !code && BLOCK_NAME.exec(text)?.[1] === name ? name : undefined;
};

const factsByUnit = new WeakMap<SourceUnit, readonly Facts[]>();

const factsOf = (unit: SourceUnit): readonly Facts[] => {
  const known = factsByUnit.get(unit);

  if (known) return known;
  const facts = unit.blocks.map((block, index): Facts => {
    const raw = unit.text.slice(...unit.ranges[index]);
    const explicitBlockId = explicitIdOf(block, raw);

    return {
      encodedHash: sha256HexSync(contentOf(block).plain),
      ...(explicitBlockId === undefined ? {} : { explicitBlockId }),
      rawHash: sha256HexSync(raw),
    };
  });

  factsByUnit.set(unit, facts);

  return facts;
};

const spansOf = ({
  front,
  gaps,
  units,
}: MarkdownSource): readonly ParsedBlockSpan[] => {
  const spans: ParsedBlockSpan[] = [];
  let at = front.length;

  for (const [index, unit] of units.entries()) {
    at += gaps[index].length;
    for (const [place, facts] of factsOf(unit).entries()) {
      spans.push(
        Object.freeze({
          ...facts,
          blockIndex: spans.length,
          endOffset: at + unit.ranges[place][1],
          fidelity: unit.isLossy ? 'lossy' : 'exact',
          groupEndOffset: at + unit.range[1],
          groupStartOffset: at + unit.range[0],
          startOffset: at + unit.ranges[place][0],
        })
      );
    }
    at += unit.text.length;
  }

  return Object.freeze(spans);
};

const frontmatterSpanOf = ({ front }: MarkdownSource) =>
  front === '' || front === BYTE_ORDER_MARK
    ? {}
    : {
        frontmatterSpan: Object.freeze({
          endOffset: front.length,
          startOffset: 0,
        }),
      };

/** Gives a document the front matter of its source when no edit touched that. */
const keepFrontmatter = (
  { frontmatter }: MarkdownSource,
  base: EditorDocumentValue,
  next: EditorDocumentValue
): EditorDocumentValue =>
  frontmatter !== undefined &&
  sameValue(getMarkdownFrontmatter(base), getMarkdownFrontmatter(next))
    ? {
        ...next,
        meta: { ...next.meta, [MARKDOWN_FRONTMATTER_KEY]: frontmatter },
      }
    : next;

/** A policy that accepts losses, unless the caller decided. */
export const allowLoss = <T extends MarkdownParsePolicy>(policy?: T) => ({
  ...policy,
  lossPolicy: policy?.lossPolicy ?? 'allow',
});

type SpanCodecOptions = Pick<MarkdownParseOptions, 'plugins' | 'schema'> &
  Readonly<{
    /** How text is read, which is also how a save reads its output. */
    parsePolicy: MarkdownParsePolicy;
    serializePolicy?: MarkdownSerializePolicy;
  }>;

/** Reads and saves Markdown with one kit. */
export const createSpanCodec = ({
  parsePolicy,
  plugins = [],
  schema,
  serializePolicy: policy = {},
}: SpanCodecOptions) => {
  resolveLossPolicy(parsePolicy.lossPolicy);
  resolveTextParseLimits('Markdown', parsePolicy.limits);
  resolveLossPolicy(policy.lossPolicy);
  const projection = resolveFormatProjection(policy.projection);
  const runtime = createMarkdownRuntimeFromHost(
    buildMarkdownHostFromPlugins(plugins, schema)
  );
  /** The source of the spans that this codec returned. */
  const sources = new WeakMap<object, MarkdownSource>();
  const memos = new WeakMap<MarkdownSource, SaveMemo>();
  const describe = (source: MarkdownSource) => {
    const blockSpans = spansOf(source);

    sources.set(blockSpans, source);

    return { blockSpans, ...frontmatterSpanOf(source) };
  };
  const sourceOf = (text: string, spans: object): MarkdownSource => {
    const known = sources.get(spans);

    return known?.text === text
      ? known
      : (readMarkdownSource(runtime, text, parsePolicy).source ??
          topOfSource(text));
  };

  return {
    parse: (text: string): MarkdownSpanParseResult => {
      const { result, source } = readMarkdownSource(runtime, text, parsePolicy);

      if (source === null) return result;

      return Object.freeze({
        ...describe(source),
        diagnostics: result.diagnostics,
        document: result.document,
        ok: true,
        rawLineEnding: source.newline,
      });
    },
    save: ({
      baseDoc,
      baseSpans,
      baseText,
      nextDoc,
    }: SpanSaveInput): MarkdownSpanSerializeResult => {
      const base = sourceOf(baseText, baseSpans);
      const { diagnostics, document } = projectDocumentForMarkdown(
        keepFrontmatter(base, baseDoc, nextDoc),
        projection
      );
      const saved = saveMarkdownSource(runtime, base, document, {
        initialDiagnostics: diagnostics,
        memo: memos.get(base),
        parsePolicy,
        policy,
      });
      const failure = saved.diagnostics.failure();

      memos.set(base, saved.memo);
      if (failure) return Object.freeze({ diagnostics: failure, ok: false });

      return Object.freeze({
        ...(saved.source ? describe(saved.source) : { blockSpans: [] }),
        diagnostics: saved.diagnostics.warnings(),
        fellBackToFresh: saved.isFresh,
        ok: true,
        preservedSpanCount: saved.preserved,
        rewrittenSpanCount: document.children.length - saved.preserved,
        text: saved.text,
      });
    },
  };
};

/**
 * Parses a Markdown document, and returns where each top-level block stands in
 * the source in UTF-16 offsets, beside `frontmatterSpan`, `rawLineEnding`,
 * `fidelity` and the id that a trailing ` ^block-id` gives.
 */
export const parseMarkdownWithSpans = (
  source: string,
  options: MarkdownParseOptions
): MarkdownSpanParseResult => {
  assertDetachedPlugins('Markdown parse', options);
  const { plugins, schema, ...parsePolicy } = options;

  return createSpanCodec({ parsePolicy, plugins, schema }).parse(source);
};

/**
 * Writes `nextDoc` into `baseText`. Text that the document did not change keeps
 * its bytes: front matter, blocks, comments and definitions. Every changed
 * stretch is read back before it counts, and when no other way says what the
 * document says, the whole document is written again.
 */
export const serializeMarkdownPreservingSpans = ({
  options,
  parseOptions,
  ...input
}: SerializeMarkdownPreservingSpansInput): MarkdownSpanSerializeResult => {
  assertDetachedPlugins('Markdown serialization', options);
  const { plugins, schema, ...serializePolicy } = options;

  return createSpanCodec({
    parsePolicy: allowLoss(parseOptions),
    plugins,
    schema,
    serializePolicy,
  }).save(input);
};
