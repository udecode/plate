import type { Processor, Plugin as UnifiedPlugin } from 'unified';

import { sameValue } from '../../../core';
import type { Root } from '../mdast';
import {
  type MaterializedRemarkPlugins,
  withRemarkTransformerObserver,
} from '../utils/remarkPlugins';
import { detectsBareAutolinks } from './markdownBareLinks';
import {
  remarkJoinEscapedTexts,
  remarkSeparateEscapes,
} from './markdownIntrinsics';
import type { CompiledMarkdownMappings } from './markdownMappings';
import { getMarkdownPeers } from './markdownPeers';
import { remarkResolveMarkdownReferences } from './markdownReferences';
import {
  getCachedRemarkPlugins,
  type MarkdownRuntime,
  samePlugins,
} from './markdownRuntime';
import { type MarkdownReader, readMathSafely } from './markdownSafety';
import { type MarkdownTagRegistry, remarkMarkdownTags } from './markdownTags';
import { remarkMarkdownWikilinks } from './markdownWikilinks';

export type FrozenMarkdownParser = Processor<Root, Root, Root>;

const readMathSafelyPlugin: UnifiedPlugin<[], Root> = () => readMathSafely;

const createNeutralProbeTree = (): Root => ({
  children: [
    {
      children: [{ type: 'text', value: 'Heading' }],
      depth: 1,
      type: 'heading',
    },
    { children: [{ type: 'text', value: 'Alpha.' }], type: 'paragraph' },
    { children: [{ type: 'text', value: 'Beta.' }], type: 'paragraph' },
    {
      children: [
        {
          children: [
            { children: [{ type: 'text', value: 'item' }], type: 'paragraph' },
          ],
          spread: false,
          type: 'listItem',
        },
      ],
      ordered: false,
      spread: false,
      type: 'list',
    },
    {
      children: [
        { children: [{ type: 'text', value: 'quote' }], type: 'paragraph' },
      ],
      type: 'blockquote',
    },
    {
      children: [
        {
          children: [{ type: 'text', value: 'label' }],
          title: null,
          type: 'link',
          url: 'https://example.com',
        },
        { type: 'text', value: ' and ' },
        { type: 'inlineCode', value: 'code' },
      ],
      type: 'paragraph',
    },
  ],
  type: 'root',
});

const collectFromMarkdownTransforms = (extensions: unknown): unknown[] => {
  if (!extensions) return [];
  if (Array.isArray(extensions)) {
    return extensions.flatMap(collectFromMarkdownTransforms);
  }
  if (typeof extensions === 'object' && 'transforms' in extensions) {
    const { transforms } = extensions as { transforms?: unknown };

    return Array.isArray(transforms) ? transforms : [];
  }

  return [];
};

const isKnownLocalFromMarkdownTransform = (fn: unknown): boolean => {
  if (typeof fn !== 'function') return false;

  try {
    const transform = fn as (tree: Root) => Root | void;
    const autolinkTree: Root = {
      children: [
        {
          children: [{ type: 'text', value: 'https://a.b www.a.b a@b.c' }],
          type: 'paragraph',
        },
      ],
      type: 'root',
    };
    const autolinkResult = transform(autolinkTree) ?? autolinkTree;
    const autolinkParagraph = autolinkResult.children[0];

    if (autolinkParagraph?.type !== 'paragraph') return false;
    const linkUrls = autolinkParagraph.children
      .filter((child) => child.type === 'link')
      .map((child) => child.url);

    if (
      linkUrls.length !== 3 ||
      linkUrls[0] !== 'https://a.b' ||
      linkUrls[1] !== 'http://www.a.b' ||
      linkUrls[2] !== 'mailto:a@b.c'
    ) {
      return false;
    }

    const neutralBaseline = createNeutralProbeTree();
    const neutralInput = createNeutralProbeTree();
    const neutralResult = transform(neutralInput) ?? neutralInput;

    if (!sameValue(neutralResult, neutralBaseline)) return false;

    const multiBlockTree: Root = {
      children: [
        {
          children: [{ type: 'text', value: 'https://a.b www.a.b a@b.c' }],
          type: 'paragraph',
        },
        { children: [{ type: 'text', value: 'Beta.' }], type: 'paragraph' },
      ],
      type: 'root',
    };
    const multiBlockResult = transform(multiBlockTree) ?? multiBlockTree;

    return sameValue(multiBlockResult.children[0], autolinkParagraph);
  } catch {
    return false;
  }
};

const buildMarkdownParser = (
  materialized: MaterializedRemarkPlugins,
  tags: MarkdownTagRegistry,
  wikilinks: boolean
) => {
  const { localPlugins, parsePlugins } = materialized;
  const hasUserPlugins = parsePlugins.length > 0;
  let localOnly = true;
  let checkpointRan = false;
  let verifyRan = false;
  let builtinParser: unknown;
  const builtinFromTransforms = new Set<unknown>();

  const captureBuiltinPlugin: UnifiedPlugin<[], Root> = function () {
    checkpointRan = true;
    builtinParser = this.parser;
    for (const fn of collectFromMarkdownTransforms(
      this.data('fromMarkdownExtensions')
    )) {
      builtinFromTransforms.add(fn);
    }
  };

  const verifyUserPlugins: UnifiedPlugin<[], Root> = function () {
    verifyRan = true;
    if (this.parser !== builtinParser) {
      localOnly = false;
    }
    for (const fn of collectFromMarkdownTransforms(
      this.data('fromMarkdownExtensions')
    )) {
      if (
        !builtinFromTransforms.has(fn) &&
        !isKnownLocalFromMarkdownTransform(fn)
      ) {
        localOnly = false;
      }
    }
  };

  const { remarkParse, unified } = getMarkdownPeers();
  const processor = unified()
    .use(remarkParse)
    .use(remarkSeparateEscapes)
    .use(remarkMarkdownTags, { tags })
    .use(wikilinks ? [remarkMarkdownWikilinks] : [])
    .use(remarkResolveMarkdownReferences)
    .use(captureBuiltinPlugin)
    .use(parsePlugins)
    .use(verifyUserPlugins)
    .use(remarkJoinEscapedTexts)
    .use(readMathSafelyPlugin);

  const parser = withRemarkTransformerObserver(
    (attacher) => {
      if (localOnly && !localPlugins.has(attacher)) {
        localOnly = false;
      }
    },
    () => processor.freeze()
  );

  if (hasUserPlugins && (!checkpointRan || !verifyRan)) {
    localOnly = false;
  }

  return {
    localOnly,
    parser: parser as unknown as FrozenMarkdownParser,
  };
};

const parserCache = new WeakMap<
  CompiledMarkdownMappings,
  {
    extraBlockTagParsers: Map<string, FrozenMarkdownParser>;
    localOnly: boolean;
    parser: FrozenMarkdownParser;
    remarkPlugins: readonly unknown[];
    supportsBareAutolinks: boolean;
  }
>();

const MAX_CACHED_EXTRA_TAG_PARSERS = 8;

const getCachedParserEntry = (runtime: MarkdownRuntime) => {
  const { remarkPlugins } = runtime.options;
  let cached = parserCache.get(runtime.formats);

  if (!cached || !samePlugins(cached, remarkPlugins)) {
    const wikilinks = runtime.formats.decodeByNode.has('wikilink');
    const { localOnly, parser } = buildMarkdownParser(
      getCachedRemarkPlugins(runtime),
      runtime.formats.tags,
      wikilinks
    );

    cached = {
      extraBlockTagParsers: new Map(),
      localOnly,
      parser,
      remarkPlugins,
      supportsBareAutolinks: detectsBareAutolinks((source) =>
        parser.parse(source)
      ),
    };
    parserCache.set(runtime.formats, cached);
  }

  return cached;
};

export const getMarkdownParser = (
  runtime: MarkdownRuntime,
  extraBlockTag?: string
): FrozenMarkdownParser => {
  const cached = getCachedParserEntry(runtime);

  if (!extraBlockTag) return cached.parser;

  const existing = cached.extraBlockTagParsers.get(extraBlockTag);

  if (existing) return existing;
  const callTags = new Map(runtime.formats.tags);

  callTags.set(extraBlockTag, 'block');
  const { parser } = buildMarkdownParser(
    getCachedRemarkPlugins(runtime),
    callTags,
    runtime.formats.decodeByNode.has('wikilink')
  );

  if (cached.extraBlockTagParsers.size >= MAX_CACHED_EXTRA_TAG_PARSERS) {
    const oldest = cached.extraBlockTagParsers.keys().next().value;

    if (oldest !== undefined) cached.extraBlockTagParsers.delete(oldest);
  }
  cached.extraBlockTagParsers.set(extraBlockTag, parser);

  return parser;
};

export const hasOnlyKnownLocalRemarkPlugins = (
  runtime: MarkdownRuntime
): boolean => getCachedParserEntry(runtime).localOnly;

export const supportsBareAutolinks = (runtime: MarkdownRuntime): boolean =>
  getCachedParserEntry(runtime).supportsBareAutolinks;

let commonMarkParser: FrozenMarkdownParser | null = null;

export const readCommonMark: MarkdownReader = (source) => {
  if (!commonMarkParser) {
    const { remarkParse, unified } = getMarkdownPeers();
    commonMarkParser = unified()
      .use(remarkParse)
      .freeze() as unknown as FrozenMarkdownParser;
  }

  return commonMarkParser.parse(source);
};
