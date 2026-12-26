import type { Processor, Plugin as UnifiedPlugin } from 'unified';

import { sameValue } from '../../../core';
import type { Root } from '../mdast';
import type { MaterializedRemarkUnsafe } from '../utils/remarkPlugins';
import type {
  DeserializeMdContext,
  SerializeMdContext,
} from './conversionTypes';
import {
  isBareLinkWriterExtension,
  remarkBareLinkWriter,
} from './markdownBareLinks';
import { remarkFootnoteDefinitionWriter } from './markdownFootnoteWriter';
import { BYTE_ORDER_MARK } from './markdownFrontmatter';
import type { CompiledMarkdownMappings } from './markdownMappings';
import { readCommonMark, supportsBareAutolinks } from './markdownParser';
import { getMarkdownPeers } from './markdownPeers';
import {
  getCachedRemarkPlugins,
  type MarkdownRuntime,
  samePlugins,
} from './markdownRuntime';
import { remarkMarkdownTagWriter } from './markdownTags';
import { remarkMarkdownWikilinkWriter } from './markdownWikilinks';

type ToMarkdownUnsafePattern = Readonly<{
  after?: string;
  before?: string;
  character?: string;
  inConstruct?: unknown;
  notInConstruct?: unknown;
}>;

type ToMarkdownExtensionShape = Readonly<{
  extensions?: readonly ToMarkdownExtensionShape[] | null;
  unsafe?: readonly ToMarkdownUnsafePattern[] | null;
}>;

const hasToMarkdownUnsafe = (
  extensions: readonly ToMarkdownExtensionShape[] | null | undefined,
  predicate: (pattern: ToMarkdownUnsafePattern) => boolean
): boolean =>
  !!extensions?.some(
    (extension) =>
      !!extension.unsafe?.some(predicate) ||
      hasToMarkdownUnsafe(extension.extensions, predicate)
  );

// mdast-util-math declares its `$` pattern with an `after` key even when that key
// is undefined, so mdast-util-to-markdown treats the escape as conditional and
// drops it before an escaped character: `x$*$y` writes `x$\*\$y`, which reads
// back as math. The same pattern without the key clears that condition.
const remarkEscapeDollars: UnifiedPlugin<[], Root> = function () {
  const data = this.data() as {
    toMarkdownExtensions?: ToMarkdownExtensionShape[];
  };
  const extensions = data.toMarkdownExtensions ?? [];
  const escapesDollars = hasToMarkdownUnsafe(
    extensions,
    (pattern) => pattern.character === '$' && pattern.inConstruct === 'phrasing'
  );

  if (escapesDollars) {
    extensions.push({ unsafe: [{ character: '$', inConstruct: 'phrasing' }] });
  }
};

// mdast-util-gfm-autolink-literal only escapes `.` after `www` when the next
// character matches `[-.\w]`, so `www.` before `*` or at line end reads back as
// a fabricated `http://www...` autolink.
const remarkEscapeWwwAutolinks: UnifiedPlugin<
  [Readonly<{ force?: boolean }>],
  Root
> = function ({ force = false } = {}) {
  const data = this.data() as {
    toMarkdownExtensions?: ToMarkdownExtensionShape[];
  };
  const extensions = data.toMarkdownExtensions ?? [];
  const hasWwwAutolink =
    force ||
    hasToMarkdownUnsafe(
      extensions,
      (pattern) => pattern.character === '.' && pattern.before === '[Ww]'
    );

  if (hasWwwAutolink) {
    extensions.push({
      unsafe: [
        {
          before: '(?:^|[^A-Za-z0-9])[Ww]{3}',
          character: '.',
          inConstruct: 'phrasing',
          notInConstruct: ['autolink', 'link', 'image', 'label'],
        },
      ],
    });
  }
};

const remarkDescriptorUnsafe: UnifiedPlugin<
  [readonly MaterializedRemarkUnsafe[]],
  Root
> = function (unsafe) {
  const data = this.data() as {
    toMarkdownExtensions?: Array<{
      unsafe?: MaterializedRemarkUnsafe[];
    }>;
  };

  (data.toMarkdownExtensions ??= []).push({
    unsafe: [...unsafe],
  });
};

// mdast-util-to-markdown writes these CommonMark kinds itself and throws on any
// other kind no remark plugin registers a handler for.
const COMMONMARK_WRITER_KINDS = [
  'blockquote',
  'break',
  'code',
  'definition',
  'emphasis',
  'hardBreak',
  'heading',
  'html',
  'image',
  'imageReference',
  'inlineCode',
  'link',
  'linkReference',
  'list',
  'listItem',
  'paragraph',
  'root',
  'strong',
  'text',
  'thematicBreak',
];

export type MarkdownWriterExtension = Readonly<{
  extensions?: readonly MarkdownWriterExtension[] | null;
  handlers?: object | null;
}>;

const addMarkdownWriterKinds = (
  kinds: Set<string>,
  extension: MarkdownWriterExtension | null | undefined
) => {
  extension?.extensions?.forEach((nested) =>
    addMarkdownWriterKinds(kinds, nested)
  );
  Object.keys(extension?.handlers ?? {}).forEach((kind) => kinds.add(kind));
};

export type FrozenMarkdownStringifier = Processor<
  undefined,
  Root,
  Root,
  Root,
  string
>;

export type CachedMarkdownStringifier = Readonly<{
  configuredWriters: ReadonlySet<string>;
  emptyRootHasBom: boolean;
  escapeWwwAutolinks: boolean;
  processor: FrozenMarkdownStringifier;
  remarkStringifyOptions: SerializeMdContext['remarkStringifyOptions'];
  serializePlugins: DeserializeMdContext['remarkPlugins'];
  serializeUnsafe: readonly MaterializedRemarkUnsafe[];
  wikilinks: boolean;
  writable: ReadonlySet<string>;
}>;

const buildMarkdownStringifier = (
  serializePlugins: DeserializeMdContext['remarkPlugins'],
  serializeUnsafe: readonly MaterializedRemarkUnsafe[],
  escapeWwwAutolinks: boolean,
  wikilinks: boolean,
  remarkStringifyOptions: SerializeMdContext['remarkStringifyOptions'],
  unwritable?: MarkdownWriterExtension
): FrozenMarkdownStringifier => {
  const { remarkStringify, unified } = getMarkdownPeers();
  const processor = unified()
    .use(remarkMarkdownTagWriter)
    .use(wikilinks ? [remarkMarkdownWikilinkWriter] : [])
    .use(remarkBareLinkWriter)
    .use(serializePlugins)
    .use(remarkEscapeDollars)
    .use(remarkEscapeWwwAutolinks, { force: escapeWwwAutolinks })
    .use(
      serializeUnsafe.length > 0
        ? [[remarkDescriptorUnsafe, serializeUnsafe]]
        : []
    )
    .use(remarkFootnoteDefinitionWriter, { read: readCommonMark });

  if (unwritable) {
    processor.use(function remarkUnwritableNodeWriter(this: Processor) {
      const data = this.data() as { toMarkdownExtensions?: unknown[] };

      // After every plugin, so a plugin that replaces the list still gets it.
      (data.toMarkdownExtensions ??= []).push(unwritable);
    });
  }

  return processor
    .use(remarkStringify, {
      emphasis: '*',
      resourceLink: false,
      ...remarkStringifyOptions,
    })
    .freeze() as unknown as FrozenMarkdownStringifier;
};

const MAX_CACHED_STRINGIFIERS = 8;

const stringifierCache = new WeakMap<
  CompiledMarkdownMappings,
  {
    entries: CachedMarkdownStringifier[];
    escapeWwwAutolinks: boolean;
    remarkPlugins: readonly unknown[];
    serializePlugins: DeserializeMdContext['remarkPlugins'];
    serializeUnsafe: readonly MaterializedRemarkUnsafe[];
  }
>();

export const getMarkdownStringifier = (
  runtime: MarkdownRuntime,
  remarkStringifyOptions: SerializeMdContext['remarkStringifyOptions']
): CachedMarkdownStringifier => {
  const { remarkPlugins } = runtime.options;
  let bucket = stringifierCache.get(runtime.formats);

  if (!bucket || !samePlugins(bucket, remarkPlugins)) {
    const materialized = getCachedRemarkPlugins(runtime);

    bucket = {
      entries: [],
      escapeWwwAutolinks: supportsBareAutolinks(runtime),
      remarkPlugins,
      serializePlugins: materialized.serializePlugins,
      serializeUnsafe: materialized.serializeUnsafe,
    };
    stringifierCache.set(runtime.formats, bucket);
  }

  const existing = bucket.entries.find(
    (entry) =>
      entry.remarkStringifyOptions === remarkStringifyOptions ||
      sameValue(entry.remarkStringifyOptions, remarkStringifyOptions)
  );

  if (existing) return existing;

  const wikilinks = runtime.formats.decodeByNode.has('wikilink');
  const processor = buildMarkdownStringifier(
    bucket.serializePlugins,
    bucket.serializeUnsafe,
    bucket.escapeWwwAutolinks,
    wikilinks,
    remarkStringifyOptions
  );
  const configuredWriters = new Set<string>();

  [
    ...(
      (processor.data('toMarkdownExtensions') as
        | MarkdownWriterExtension[]
        | undefined) ?? []
    ).filter((extension) => !isBareLinkWriterExtension(extension)),
    processor.data('settings'),
    remarkStringifyOptions,
  ].forEach((extension) =>
    addMarkdownWriterKinds(configuredWriters, extension)
  );

  const writable = new Set([...COMMONMARK_WRITER_KINDS, ...configuredWriters]);
  const emptyRootHasBom = processor
    .stringify({ children: [], type: 'root' })
    .startsWith(BYTE_ORDER_MARK);
  const entry: CachedMarkdownStringifier = {
    configuredWriters,
    emptyRootHasBom,
    escapeWwwAutolinks: bucket.escapeWwwAutolinks,
    processor,
    remarkStringifyOptions,
    serializePlugins: bucket.serializePlugins,
    serializeUnsafe: bucket.serializeUnsafe,
    wikilinks,
    writable,
  };

  if (bucket.entries.length >= MAX_CACHED_STRINGIFIERS) {
    bucket.entries.shift();
  }
  bucket.entries.push(entry);

  return entry;
};

export const createFallbackMarkdownStringifier = (
  cached: CachedMarkdownStringifier,
  unwritable: MarkdownWriterExtension
): FrozenMarkdownStringifier =>
  buildMarkdownStringifier(
    cached.serializePlugins,
    cached.serializeUnsafe,
    cached.escapeWwwAutolinks,
    cached.wikilinks,
    cached.remarkStringifyOptions,
    unwritable
  );
