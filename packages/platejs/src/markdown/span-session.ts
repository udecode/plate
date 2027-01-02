import {
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
  type TextNode,
} from '../core';
import {
  assertDetachedPlugins,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import { sameValue } from '../interchange/json-helpers';
import { sha256HexSync } from '../internal/edge-crypto';
import {
  BYTE_ORDER_MARK,
  getMarkdownFrontmatter,
  MARKDOWN_FRONTMATTER_KEY,
} from './frontmatter';
import { MarkdownPlugin } from './plugin';
import {
  compileDetachedCodec,
  projectDocumentForMarkdown,
} from './rules/codec';
import type { SchemaConfig as SchemaIdentityConfig } from './rules/schema';
import {
  contentOf,
  type MarkdownSource,
  readSource,
  saveSource,
  type SourceUnit,
  topOfSource,
} from './save';
import type {
  BlockIdSpanMap,
  BlockSpanEntry,
  EditorDocumentValue,
  MarkdownParseOptions,
  MarkdownPluginReference,
  MarkdownSerializeOptions,
  MarkdownSpanParseResult,
  MarkdownSpanSerializeInput,
  MarkdownSpanSerializeResult,
  ParsedBlockSpan,
} from './types';

const BLOCK_NAME = /(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/;

const leavesOf = (nodes: readonly Descendant[]): TextNode[] =>
  nodes.flatMap((n) => (isTextNode(n) ? [n] : leavesOf(n.children)));

const explicitIdOf = (block: Descendant, raw: string): string | undefined => {
  if (!isElementNode(block)) return undefined;
  if (typeof block.id === 'string' && block.id) return block.id;
  const name = BLOCK_NAME.exec(raw.trimEnd())?.[1];
  if (!name) return undefined;
  const leaf = leavesOf(block.children).findLast(({ text }) => text);
  return leaf && !leaf.code && BLOCK_NAME.exec(leaf.text)?.[1] === name
    ? name
    : undefined;
};

type Facts = Pick<
  ParsedBlockSpan,
  'encodedHash' | 'explicitBlockId' | 'rawHash'
>;
const factsByUnit =
  /*#__PURE__*/
  new WeakMap<SourceUnit, readonly Facts[]>();

const factsOf = (unit: SourceUnit): readonly Facts[] => {
  let facts = factsByUnit.get(unit);
  if (!facts) {
    facts = unit.blocks.map((block, i) => {
      const raw = unit.text.slice(...unit.ranges[i]);
      const explicitBlockId = explicitIdOf(block, raw);
      return {
        encodedHash: sha256HexSync(contentOf(block).plain),
        ...(explicitBlockId === undefined ? {} : { explicitBlockId }),
        rawHash: sha256HexSync(raw),
      };
    });
    factsByUnit.set(unit, facts);
  }
  return facts;
};

const spansOf = ({
  front,
  gaps,
  units,
}: MarkdownSource): readonly ParsedBlockSpan[] => {
  const spans: ParsedBlockSpan[] = [];
  let at = front.length;
  for (const [i, u] of units.entries()) {
    at += gaps[i].length;
    for (const [p, facts] of factsOf(u).entries()) {
      spans.push(
        Object.freeze({
          ...facts,
          blockIndex: spans.length,
          endOffset: at + u.ranges[p][1],
          fidelity: u.isLossy ? 'lossy' : 'exact',
          groupEndOffset: at + u.range[1],
          groupStartOffset: at + u.range[0],
          startOffset: at + u.ranges[p][0],
        })
      );
    }
    at += u.text.length;
  }
  return Object.freeze(spans);
};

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

const createSpanCodec = (opts: {
  parsePolicy: Pick<MarkdownParseOptions, 'limits' | 'lossPolicy'>;
  plugins: readonly MarkdownPluginReference[];
  schema?: SchemaIdentityConfig;
  serializePolicy?: MarkdownSerializeOptions;
}) => {
  resolveLossPolicy(opts.parsePolicy.lossPolicy);
  resolveTextParseLimits('Markdown', opts.parsePolicy.limits);
  const policy = opts.serializePolicy ?? {};
  resolveLossPolicy(policy.lossPolicy);
  const projection = resolveFormatProjection(policy.projection);
  const codec = compileDetachedCodec(
    [MarkdownPlugin, ...opts.plugins],
    opts.schema
  );
  const sources = new WeakMap<object, MarkdownSource>();
  const describe = (src: MarkdownSource) => {
    const blockSpans = spansOf(src);
    sources.set(blockSpans, src);
    const fm =
      src.front === '' || src.front === BYTE_ORDER_MARK
        ? {}
        : {
            frontmatterSpan: Object.freeze({
              endOffset: src.front.length,
              startOffset: 0,
            }),
          };
    return { blockSpans, ...fm };
  };
  return {
    parse: (text: string): MarkdownSpanParseResult => {
      const { result, source } = readSource(codec, text, opts.parsePolicy);
      return source
        ? Object.freeze({
            ...describe(source),
            diagnostics: result.diagnostics,
            document: result.document,
            ok: true,
            rawLineEnding: source.newline,
          })
        : result;
    },
    save: (
      {
        baseDoc,
        baseSpans,
        baseText,
        nextDoc,
      }: Omit<MarkdownSpanSerializeInput, 'options' | 'parseOptions'>,
      hasSpans = true
    ): MarkdownSpanSerializeResult => {
      const known = sources.get(baseSpans);
      const base =
        known?.text === baseText
          ? known
          : (readSource(codec, baseText, opts.parsePolicy).source ??
            topOfSource(baseText));
      const projected = projectDocumentForMarkdown(
        keepFrontmatter(base, baseDoc, nextDoc),
        projection
      );
      const saved = saveSource(codec, base, projected.document, {
        initialDiagnostics: projected.diagnostics,
        parsePolicy: opts.parsePolicy,
        policy,
      });
      const failure = saved.diagnostics.failure();
      if (failure) return Object.freeze({ diagnostics: failure, ok: false });
      return Object.freeze({
        ...(hasSpans && saved.source
          ? describe(saved.source)
          : { blockSpans: [] }),
        diagnostics: saved.diagnostics.warnings(),
        fellBackToFresh: saved.isFresh,
        ok: true,
        preservedSpanCount: saved.preserved,
        rewrittenSpanCount:
          projected.document.children.length - saved.preserved,
        text: saved.text,
      });
    },
  };
};

/** Parses Markdown and returns UTF-16 source spans for each top-level block and front matter. */
export const parseMarkdownWithSpans = (
  source: string,
  options: MarkdownParseOptions & {
    readonly plugins: readonly MarkdownPluginReference[];
  }
): MarkdownSpanParseResult => {
  assertDetachedPlugins('Markdown parse', options);
  return createSpanCodec({
    parsePolicy: options,
    plugins: options.plugins,
    schema: options.schema,
  }).parse(source);
};

/** Serializes an edited Plate document back into its base Markdown while preserving untouched spans. */
export const serializeMarkdownPreservingSpans = ({
  options,
  parseOptions,
  ...input
}: MarkdownSpanSerializeInput): MarkdownSpanSerializeResult => {
  assertDetachedPlugins('Markdown serialization', options);
  return createSpanCodec({
    parsePolicy: {
      ...parseOptions,
      lossPolicy: parseOptions?.lossPolicy ?? 'allow',
    },
    plugins: options.plugins,
    schema: options.schema,
    serializePolicy: options,
  }).save(input);
};

export type MarkdownSpanBase = Readonly<{
  doc: EditorDocumentValue;
  spans: BlockIdSpanMap;
  text: string;
}>;

export type MarkdownSpanSessionOptions = Readonly<{
  emptyDocument?: EditorDocumentValue;
  idPrefix?: string;
  initialSource?: string;
  parseOptions?: Omit<MarkdownParseOptions, 'mode' | 'plugins' | 'schema'>;
  plugins: readonly MarkdownPluginReference[];
  schema?: SchemaIdentityConfig;
  serializeOptions?: Omit<MarkdownSerializeOptions, 'plugins' | 'schema'>;
}>;

const EMPTY_DOC: EditorDocumentValue = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};

const idIn = (n: Descendant, key: 'id' | 'listId') => {
  const v = isElementNode(n) ? n[key] : undefined;
  return typeof v === 'string' && v ? v : undefined;
};

const renameLists = (
  node: Descendant,
  rename: (id: string) => string
): Descendant => {
  if (!isElementNode(node)) return node;
  const id = idIn(node, 'listId');
  const children = node.children.map((c) => renameLists(c, rename));
  return id === undefined && children.every((c, i) => c === node.children[i])
    ? node
    : {
        ...node,
        ...(id === undefined ? {} : { listId: rename(id) }),
        children,
      };
};

export const createInternalSpanSession = (
  options: MarkdownSpanSessionOptions
) => {
  assertDetachedPlugins('useMarkdownSpanSession', options);
  const {
    emptyDocument = EMPTY_DOC,
    idPrefix = 'md',
    initialSource = '',
    parseOptions,
    plugins,
    schema,
    serializeOptions,
  } = options;
  const codec = createSpanCodec({
    parsePolicy: {
      ...parseOptions,
      lossPolicy: parseOptions?.lossPolicy ?? 'allow',
    },
    plugins,
    schema,
    serializePolicy: {
      ...serializeOptions,
      lossPolicy: serializeOptions?.lossPolicy ?? 'allow',
    },
  });
  let blockSpans: readonly ParsedBlockSpan[] = [];
  let base: MarkdownSpanBase = { doc: emptyDocument, spans: {}, text: '' };
  const parse = (text: string): MarkdownSpanBase => {
    const parsed = text.trim() ? codec.parse(text) : null;
    blockSpans = [];
    if (!parsed?.ok) {
      base = Object.freeze({
        doc: emptyDocument,
        spans: Object.freeze({}),
        text,
      });
      return base;
    }
    ({ blockSpans } = parsed);
    const taken = new Set<string>();
    const olds = new Map<string, Descendant[]>();
    const oldLists = new Set<string>();
    const lists = new Map<string, string>();
    for (const b of base.doc.children.toReversed()) {
      renameLists(b, (id) => {
        oldLists.add(id);
        return id;
      });
      if (!idIn(b, 'id')) continue;
      const p = contentOf(b).plain;
      const arr = olds.get(p) ?? [];
      arr.push(b);
      olds.set(p, arr);
    }
    const freeLists = new Set(oldLists);
    const claim = (id: string | undefined) => {
      if (!id || taken.has(id)) return undefined;
      taken.add(id);
      return id;
    };
    const claimEqual = (b: Descendant) => {
      const arr = olds.get(contentOf(b).plain) ?? [];
      for (let old = arr.pop(); old; old = arr.pop()) {
        const id = claim(idIn(old, 'id'));
        if (!id) continue;
        const l = idIn(b, 'listId');
        const ol = idIn(old, 'listId');
        if (l && ol && !lists.has(l) && freeLists.delete(ol)) lists.set(l, ol);
        return id;
      }
      return undefined;
    };
    const claimed = parsed.document.children.map(
      (b, i) =>
        claim(blockSpans[i]?.explicitBlockId) ??
        claim(idIn(b, 'id')) ??
        claimEqual(b)
    );
    let listCount = 0;
    const nameList = (id: string) => {
      let name = lists.get(id) ?? (oldLists.has(id) ? id : '');
      while (!name) {
        const next = `${idPrefix}-list-${listCount}`;
        listCount += 1;
        if (!oldLists.has(next)) name = next;
      }
      lists.set(id, name);
      return name;
    };
    const spans: Record<string, BlockSpanEntry> = {};
    const children = parsed.document.children.map((b, i) => {
      let id = claimed[i];
      for (let n = 0; !id; n += 1) {
        id = claim(`${idPrefix}-${i}${n > 0 ? `-${n}` : ''}`);
      }
      if (blockSpans[i]) {
        spans[id] = Object.freeze({ ...blockSpans[i], blockId: id });
      }
      const named = renameLists(b, nameList);
      return isElementNode(named) ? { ...named, id } : named;
    });
    base = Object.freeze({
      doc: {
        ...parsed.document,
        children: children.length ? children : emptyDocument.children,
      },
      spans: Object.freeze(spans),
      text,
    });
    return base;
  };
  parse(initialSource);
  return Object.freeze({
    getBase: () => base,
    parse,
    /** Without `hasSpans` it gives just the text, and makes no new span for each block. */
    serialize: (nextDoc: EditorDocumentValue, hasSpans?: boolean) =>
      codec.save(
        {
          baseDoc: base.doc,
          baseSpans: blockSpans,
          baseText: base.text,
          nextDoc,
        },
        hasSpans
      ),
  });
};
