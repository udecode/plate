import { dequal } from 'dequal';
import type { Root } from 'mdast';
import type { Processor, Plugin as UnifiedPlugin } from 'unified';

import type {
  Editor,
  EditorCoreStateView,
  PluginFormatRegistry,
  RootKey,
} from '../../../core';
import {
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
} from '../../../internal/plugin/compilePlateModel';
import {
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../internal/plugin/conversionLaws';
import { createPluginFormatRegistry } from '../../../internal/plugin/pluginFormatOperation';
import type { NormalizePluginState } from '../../../lib/plugin/PluginDefinition';
import type { MarkdownPluginState } from '../MarkdownPlugin';
import type {
  DeserializeMdContext,
  MarkdownConversionContext,
  MarkdownParsePolicy,
  MarkdownSerializePolicy,
  SerializeMdContext,
} from '../types';
import {
  materializeMarkdownSettings,
  materializeRemarkPlugins,
  withRemarkTransformerObserver,
} from '../utils/remarkPlugins';
import {
  detectsBareAutolinks,
  isBareLinkWriterExtension,
  remarkBareLinkWriter,
} from './markdownBareLinks';
import { createMarkdownModelLocator, createMarkdownSourceLocation, MarkdownDiagnostics } from './markdownDiagnostics';
import { compileMarkdownDialect } from './markdownDialect';
import { assertDialectDelimiters } from './markdownDialectRules';
import type { MarkdownSerializeDocumentValue } from './markdownDocument';
import { remarkFootnoteDefinitionWriter } from './markdownFootnoteWriter';
import { BYTE_ORDER_MARK } from './markdownFrontmatter';
import {
  remarkJoinEscapedTexts,
  remarkSeparateEscapes,
} from './markdownIntrinsics';
import {
  type CompiledMarkdownMappings,
  compileMarkdownMappings,
  getMarkdownMappingsRegistryKey,
  getRegisteredMarkdownMappings,
  registerMarkdownMappings,
} from './markdownMappings';
import { getMarkdownPeers } from './markdownPeers';
import { remarkResolveMarkdownReferences } from './markdownReferences';
import { type MarkdownReader, readMathSafely } from './markdownSafety';
import {
  type MarkdownTagRegistry,
  remarkMarkdownTags,
  remarkMarkdownTagWriter,
} from './markdownTags';
import {
  remarkMarkdownWikilinks,
  remarkMarkdownWikilinkWriter,
} from './markdownWikilinks';

export type MarkdownRuntimeState = NormalizePluginState<MarkdownPluginState>;

type MarkdownRuntimeEditorState = EditorCoreStateView;

type MarkdownRuntimeOptions = Readonly<{
  plainMarks: readonly string[] | null;
  remarkPlugins: NonNullable<MarkdownRuntimeState['remarkPlugins']>;
  remarkStringifyOptions: MarkdownRuntimeState['remarkStringifyOptions'];
}>;

export type MarkdownRuntime = Readonly<{
  formats: CompiledMarkdownMappings;
  options: MarkdownRuntimeOptions;
  registry: PluginFormatRegistry;
  state: MarkdownRuntimeEditorState;
}>;

type MarkdownOperationRuntimeContext = Readonly<{
  pluginState: MarkdownRuntimeState;
  registry: PluginFormatRegistry;
  state: MarkdownRuntimeEditorState;
}>;

const createMarkdownRuntimeFromParts = (
  formats: CompiledMarkdownMappings,
  options: MarkdownRuntimeState,
  registry: PluginFormatRegistry,
  state: MarkdownRuntimeEditorState
): MarkdownRuntime =>
  Object.freeze({
    formats,
    options: Object.freeze(options),
    registry,
    state,
  });

export const createMarkdownRuntime = (
  editor: Editor,
  options: MarkdownRuntimeState,
  state: MarkdownRuntimeEditorState
): MarkdownRuntime => {
  const formats = compileMarkdownMappings(editor);
  const registry = createPluginFormatRegistry(
    (name) => getCompiledPlatePlugin(editor, name),
    (name) =>
      getCompiledPlateModelBinding(editor, name)?.elementType ?? undefined
  );

  registerMarkdownMappings(getMarkdownMappingsRegistryKey(options), formats);

  return createMarkdownRuntimeFromParts(formats, options, registry, state);
};

export const prepareMarkdownRuntime = (
  editor: Editor,
  options: MarkdownRuntimeState
) => {
  registerMarkdownMappings(
    getMarkdownMappingsRegistryKey(options),
    compileMarkdownMappings(editor)
  );
};

export const createMarkdownOperationRuntime = (
  context: MarkdownOperationRuntimeContext
): MarkdownRuntime =>
  createMarkdownRuntimeFromParts(
    getRegisteredMarkdownMappings(
      getMarkdownMappingsRegistryKey(context.pluginState)
    ),
    context.pluginState,
    context.registry,
    context.state
  );

export const withMarkdownRuntime = <T>(
  editor: Editor,
  options: MarkdownRuntimeState,
  run: (runtime: MarkdownRuntime) => T
): T =>
  editor.read((state) => run(createMarkdownRuntime(editor, options, state)));

const createConversionContext = (
  runtime: MarkdownRuntime
): MarkdownConversionContext => ({
  isBlock: (node) => runtime.state.schema.isBlock(node),
  isInline: (node) => runtime.state.schema.isInline(node),
  operation: {},
  registry: runtime.registry,
});

// The editor keeps its compiled mappings while its plugins stay the same, so
// they key each cache that outlives one call. A copy clones the plugin state,
// so the remark plugins compare one by one.
export const samePlugins = (
  cached: Readonly<{ remarkPlugins: readonly unknown[] }>,
  remarkPlugins: readonly unknown[]
) =>
  cached.remarkPlugins.length === remarkPlugins.length &&
  cached.remarkPlugins.every(
    (plugin, index) => plugin === remarkPlugins[index]
  );

const materializedPluginsCache = new WeakMap<
  CompiledMarkdownMappings,
  Readonly<{
    materialized: DeserializeMdContext['remarkPlugins'];
    remarkPlugins: readonly unknown[];
  }>
>();

const getCachedRemarkPlugins = (
  runtime: MarkdownRuntime
): DeserializeMdContext['remarkPlugins'] => {
  const { remarkPlugins } = runtime.options;
  const cached = materializedPluginsCache.get(runtime.formats);

  if (cached && samePlugins(cached, remarkPlugins)) return cached.materialized;
  const materialized = materializeRemarkPlugins(remarkPlugins);

  materializedPluginsCache.set(runtime.formats, {
    materialized,
    remarkPlugins,
  });

  return materialized;
};

const materializedStringifyOptionsCache = new WeakMap<
  CompiledMarkdownMappings,
  Readonly<{
    materialized: SerializeMdContext['remarkStringifyOptions'];
    raw: MarkdownRuntimeOptions['remarkStringifyOptions'];
  }>
>();

const getCachedRemarkStringifyOptions = (
  runtime: MarkdownRuntime
): SerializeMdContext['remarkStringifyOptions'] => {
  const raw = runtime.options.remarkStringifyOptions;

  if (!raw) return raw;
  const cached = materializedStringifyOptionsCache.get(runtime.formats);

  if (cached && (cached.raw === raw || dequal(cached.raw, raw))) {
    return cached.materialized;
  }
  const materialized = materializeMarkdownSettings(raw);

  materializedStringifyOptionsCache.set(runtime.formats, {
    materialized,
    raw,
  });

  return materialized;
};

export const getMergedOptionsDeserialize = (
  runtime: MarkdownRuntime,
  options: MarkdownParsePolicy = {},
  operation: Readonly<{
    diagnostics?: MarkdownDiagnostics;
    positionsReferToSource?: boolean;
    source?: string;
    sourceOffset?: number;
    suppressEndTagRepair?: boolean;
  }> = {}
): DeserializeMdContext => {
  const diagnostics = operation.diagnostics ?? new MarkdownDiagnostics();
  const source = operation.source ?? '';
  const sourceOffset = operation.sourceOffset ?? 0;

  return {
    ...createConversionContext(runtime),
    limits: resolveTextParseLimits('Markdown', options.limits),
    lossPolicy: resolveLossPolicy(options.lossPolicy),
    mappings: runtime.formats,
    remarkPlugins: getCachedRemarkPlugins(runtime),
    report: diagnostics.report,
    sourceLocation: (node) =>
      createMarkdownSourceLocation(
        node,
        source,
        operation.positionsReferToSource ?? false,
        sourceOffset
      ),
    state: runtime.state,
    suppressEndTagRepair: operation.suppressEndTagRepair,
  };
};

export const getMergedOptionsSerialize = (
  runtime: MarkdownRuntime,
  options: MarkdownSerializePolicy = {},
  documentOverride?: MarkdownSerializeDocumentValue,
  diagnostics = new MarkdownDiagnostics(),
  readRoots = new Set<RootKey>(),
  clipboardUnwrapTypes?: ReadonlySet<string>
): SerializeMdContext => {
  const { plainMarks } = runtime.options;
  const document = documentOverride ?? runtime.state.value();
  let locate: ReturnType<typeof createMarkdownModelLocator> | undefined;
  const plain =
    options.plainMarks ?? (plainMarks ? [...plainMarks] : plainMarks);
  const remarkStringifyOptions =
    options.remarkStringifyOptions ?? getCachedRemarkStringifyOptions(runtime);

  assertDialectDelimiters(remarkStringifyOptions);

  return {
    ...createConversionContext(runtime),
    ...(clipboardUnwrapTypes ? { clipboardUnwrapTypes } : {}),
    document,
    lossPolicy: resolveLossPolicy(options.lossPolicy),
    mappings: runtime.formats,
    modelLocation: (node) =>
      (locate ??= createMarkdownModelLocator(document))(node),
    plainMarks: plain,
    preserveEmptyParagraphs: options.preserveEmptyParagraphs,
    readRoots,
    remarkPlugins: getCachedRemarkPlugins(runtime),
    remarkStringifyOptions,
    report: diagnostics.report,
    spread: options.spread,
    state: runtime.state,
    value: [...document.children],
  };
};

const readMathSafelyPlugin: UnifiedPlugin<[], Root> = () => readMathSafely;

const NEUTRAL_PROBE_MARKDOWN =
  '# Heading\n\nAlpha.\n\nBeta.\n\n- item\n\n> quote\n\n[label](https://example.com) and `code`\n';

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

const isRemarkEmojiAttacher = (attacher: unknown): boolean => {
  if (typeof attacher !== 'function') return false;

  // Prefilter on unmangleable object-property keys (`remark-emoji`'s option
  // and hast keys) so stateful or arbitrary user transformers are never
  // invoked during parser or stringifier setup.
  const source = Function.prototype.toString.call(attacher);

  return (
    source.includes('padSpaceAfter') &&
    source.includes('emoticon') &&
    source.includes('accessible') &&
    source.includes('ariaLabel')
  );
};

const isKnownLocalEmojiTransformer = (
  attacher: unknown,
  parameters: readonly unknown[]
): boolean => {
  if (!isRemarkEmojiAttacher(attacher)) return false;

  try {
    const { remarkParse, unified } = getMarkdownPeers();
    const processor = unified()
      .use(remarkParse)
      .use(attacher as UnifiedPlugin<unknown[], Root, Root>, ...parameters)
      .freeze();

    if (
      (processor.data('toMarkdownExtensions') as unknown[] | undefined)?.length
    ) {
      return false;
    }

    const run = (input: string): Root =>
      processor.runSync(processor.parse(input), input);

    const emojiRoot = run(EMOJI_PROBE);
    const emojiParagraph = emojiRoot.children[0];
    const emojiText =
      emojiParagraph?.type === 'paragraph'
        ? emojiParagraph.children[0]
        : undefined;

    if (!(emojiText?.type === 'text' && emojiText.value.startsWith('👍'))) {
      return false;
    }

    // Reject emoticon mode (`:)`) because it transforms ASCII punctuation
    // sequences that streaming fast paths and shortcode escaping do not guard.
    const emoticonRoot = run(':)');
    const emoticonParagraph = emoticonRoot.children[0];
    const emoticonText =
      emoticonParagraph?.type === 'paragraph'
        ? emoticonParagraph.children[0]
        : undefined;

    if (!(emoticonText?.type === 'text' && emoticonText.value === ':)')) {
      return false;
    }

    const neutralParsed = processor.parse(NEUTRAL_PROBE_MARKDOWN);
    const neutralRun = run(NEUTRAL_PROBE_MARKDOWN);

    if (!dequal(neutralRun, neutralParsed)) return false;

    const multiBlockEmoji = run(`${EMOJI_PROBE}\n\nBeta.\n`);

    return dequal(multiBlockEmoji.children[0], emojiParagraph);
  } catch {
    return false;
  }
};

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

    if (!dequal(neutralResult, neutralBaseline)) return false;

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

    return dequal(multiBlockResult.children[0], autolinkParagraph);
  } catch {
    return false;
  }
};

const buildMarkdownParser = (
  remarkPlugins: DeserializeMdContext['remarkPlugins'],
  tags: MarkdownTagRegistry,
  wikilinks: boolean
) => {
  const hasUserPlugins = remarkPlugins.length > 0;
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
    .use(remarkPlugins)
    .use(verifyUserPlugins)
    .use(remarkJoinEscapedTexts)
    .use(readMathSafelyPlugin);

  const parser = withRemarkTransformerObserver(
    (attacher, parameters) => {
      if (localOnly && !isKnownLocalEmojiTransformer(attacher, parameters)) {
        localOnly = false;
      }
    },
    () => processor.freeze()
  );

  if (hasUserPlugins && (!checkpointRan || !verifyRan)) {
    localOnly = false;
  }

  return { localOnly, parser };
};

type FrozenMarkdownParser = ReturnType<typeof buildMarkdownParser>['parser'];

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

const buildCommonMarkParser = () => {
  const { remarkParse, unified } = getMarkdownPeers();

  return unified().use(remarkParse).freeze();
};

let commonMarkParser: ReturnType<typeof buildCommonMarkParser> | null = null;
export const readCommonMark: MarkdownReader = (source) => {
  commonMarkParser ??= buildCommonMarkParser();

  return commonMarkParser.parse(source);
};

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

const EMOJI_PROBE = ':+1:';

const isParseOnlyEmojiPlugin = (
  plugin: DeserializeMdContext['remarkPlugins'][number],
  rawPlugin: unknown
) => {
  const attacher = Array.isArray(rawPlugin) ? rawPlugin[0] : rawPlugin;

  if (!isRemarkEmojiAttacher(attacher)) return false;

  try {
    const { remarkParse, unified } = getMarkdownPeers();
    const processor = unified().use(remarkParse).use([plugin]).freeze();

    if (
      (processor.data('toMarkdownExtensions') as unknown[] | undefined)?.length
    ) {
      return false;
    }
    const root = processor.runSync(
      processor.parse(EMOJI_PROBE),
      EMOJI_PROBE
    ) as Root;
    const paragraph = root.children[0];
    const text =
      paragraph?.type === 'paragraph' ? paragraph.children[0] : undefined;

    return text?.type === 'text' && text.value.startsWith('👍');
  } catch {
    return false;
  }
};

const remarkEscapeEmojiShortcodes: UnifiedPlugin<[], Root> = function () {
  const data = this.data() as {
    toMarkdownExtensions?: Array<{
      unsafe?: Array<{
        after?: string;
        character?: string;
        inConstruct?: unknown;
      }>;
    }>;
  };

  (data.toMarkdownExtensions ??= []).push({
    unsafe: [
      {
        after: '(?:\\+1|-1|[\\w-]+):',
        character: ':',
        inConstruct: 'phrasing',
      },
    ],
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

const buildMarkdownStringifier = (
  serializePlugins: DeserializeMdContext['remarkPlugins'],
  escapes: boolean,
  escapeWwwAutolinks: boolean,
  wikilinks: boolean,
  remarkStringifyOptions: SerializeMdContext['remarkStringifyOptions'],
  unwritable?: MarkdownWriterExtension
) => {
  const { remarkStringify, unified } = getMarkdownPeers();
  const { dialect, marksEscaping, ...options } = remarkStringifyOptions ?? {};
  const dialectHandlers = dialect ? compileMarkdownDialect(dialect) : null;
  const processor = unified()
    .use(remarkMarkdownTagWriter)
    .use(wikilinks ? [remarkMarkdownWikilinkWriter] : [])
    .use(remarkBareLinkWriter)
    .use(serializePlugins)
    .use(remarkEscapeDollars)
    .use(remarkEscapeWwwAutolinks, { force: escapeWwwAutolinks })
    .use(escapes ? [remarkEscapeEmojiShortcodes] : [])
    .use(remarkFootnoteDefinitionWriter, { read: readCommonMark });

  if (dialectHandlers) {
    processor.use(function remarkMarkdownDialectWriter(this: Processor) {
      const data = this.data() as { toMarkdownExtensions?: unknown[] };

      (data.toMarkdownExtensions ??= []).push({ handlers: dialectHandlers });
    });
  }

  if (unwritable) {
    processor.use(function remarkUnwritableNodeWriter(this: Processor) {
      const data = this.data() as { toMarkdownExtensions?: unknown[] };

      // After every plugin, so a plugin that replaces the list still gets it.
      (data.toMarkdownExtensions ??= []).push(unwritable);
    });
  }

  if (marksEscaping === 'literal') {
    processor.use(remarkLiteralTextWriter);
  }

  return processor
    .use(remarkStringify, {
      emphasis: '*',
      resourceLink: false,
      ...options,
    })
    .freeze();
};

/**
 * Writes literal text characters instead of CommonMark backslash escapes.
 *
 * Text is written as-is, because a dialect such as Slack mrkdwn shows the
 * backslash literally and has no escape of its own. A code span still needs its
 * own backtick kept, so it uses one more backtick than its longest run.
 */
const remarkLiteralTextWriter: UnifiedPlugin<[], Root> = function (
  this: Processor
) {
  const data = this.data() as { toMarkdownExtensions?: unknown[] };

  (data.toMarkdownExtensions ??= []).push({
    handlers: {
      inlineCode: (node: { value: string }) => {
        const longest = Math.max(
          0,
          ...(node.value.match(/`+/g) ?? []).map((run) => run.length)
        );

        return `${'`'.repeat(longest + 1)}${node.value}${'`'.repeat(longest + 1)}`;
      },
      text: (node: { value: string }) => node.value,
    },
  });
};


export type FrozenMarkdownStringifier = ReturnType<
  typeof buildMarkdownStringifier
>;

export type CachedMarkdownStringifier = Readonly<{
  configuredWriters: ReadonlySet<string>;
  emptyRootHasBom: boolean;
  escapes: boolean;
  escapeWwwAutolinks: boolean;
  processor: FrozenMarkdownStringifier;
  remarkStringifyOptions: SerializeMdContext['remarkStringifyOptions'];
  serializePlugins: DeserializeMdContext['remarkPlugins'];
  wikilinks: boolean;
  writable: ReadonlySet<string>;
}>;

const MAX_CACHED_STRINGIFIERS = 8;

const stringifierCache = new WeakMap<
  CompiledMarkdownMappings,
  {
    entries: CachedMarkdownStringifier[];
    escapes: boolean;
    escapeWwwAutolinks: boolean;
    remarkPlugins: readonly unknown[];
    serializePlugins: DeserializeMdContext['remarkPlugins'];
  }
>();

export const getMarkdownStringifier = (
  runtime: MarkdownRuntime,
  remarkStringifyOptions: SerializeMdContext['remarkStringifyOptions']
): CachedMarkdownStringifier => {
  const { remarkPlugins } = runtime.options;
  let bucket = stringifierCache.get(runtime.formats);

  if (!bucket || !samePlugins(bucket, remarkPlugins)) {
    let escapes = false;
    const serializePlugins = getCachedRemarkPlugins(runtime).filter(
      (plugin, index) => {
        if (isParseOnlyEmojiPlugin(plugin, remarkPlugins[index])) {
          escapes = true;

          return false;
        }

        return true;
      }
    );

    bucket = {
      entries: [],
      escapes,
      escapeWwwAutolinks: supportsBareAutolinks(runtime),
      remarkPlugins,
      serializePlugins,
    };
    stringifierCache.set(runtime.formats, bucket);
  }

  const existing = bucket.entries.find(
    (entry) =>
      entry.remarkStringifyOptions === remarkStringifyOptions ||
      dequal(entry.remarkStringifyOptions, remarkStringifyOptions)
  );

  if (existing) return existing;

  const wikilinks = runtime.formats.decodeByNode.has('wikilink');
  const processor = buildMarkdownStringifier(
    bucket.serializePlugins,
    bucket.escapes,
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
    escapes: bucket.escapes,
    escapeWwwAutolinks: bucket.escapeWwwAutolinks,
    processor,
    remarkStringifyOptions,
    serializePlugins: bucket.serializePlugins,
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
    cached.escapes,
    cached.escapeWwwAutolinks,
    cached.wikilinks,
    cached.remarkStringifyOptions,
    unwritable
  );
