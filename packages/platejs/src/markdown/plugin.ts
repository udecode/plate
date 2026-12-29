import {
  dataTransferFormatFacet,
  definePlugin,
  type Descendant,
  type Editor,
  EditorMarkdownApiPort,
  type EditorMarkdownPortApi,
  getPluginStore,
  type InternalSession,
  lifecycleFacet,
  pluginStoreFacet,
  provide,
  valueGet,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { withParsedIds } from '../core/element-ids';
import {
  assertOptionsObject,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import { assertMdastRootShape, resolveMdastDecodeLimits } from './ast';
import { markdownDataTransferFormats } from './clipboard';
import { projectDocumentForMarkdown, readPluginRuntimeState } from './host';
import {
  decodeMdastWithRuntime,
  parseMarkdownDocumentWithRuntime,
  parseMarkdownInlineWithRuntime,
  parseMarkdownSliceWithRuntime,
} from './parse';
import { parseMarkdownPlaceholdersWithRuntime } from './placeholders';
import { buildEditorRuntime, type MarkdownRuntime } from './runtime';
import {
  encodeMdastWithRuntime,
  serializeMarkdownWithRuntime,
} from './serialize';
import { createMarkdownStream } from './stream';
import type {
  MarkdownAstDecodePolicy,
  MarkdownAstEditorEncodeOptions,
  MarkdownAstEncodeResult,
  MarkdownDocumentParseResult,
  MarkdownEditorSerializeOptions,
  MarkdownParsePolicy,
  MarkdownPlaceholderParseOptions,
  MarkdownPlaceholderParseResult,
  MarkdownProcessor,
  MarkdownSerializeResult,
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamOptions,
  MarkdownStringifyOptions,
  MarkdownSyncPluggable,
  MarkdownSyntaxOptions,
  MdRoot,
  Value,
} from './types';

/** Runtime state stored by `MarkdownPlugin` for parsing and serialization. */
export type MarkdownPluginState = {
  /** Mark keys serialized as plain text. */
  plainMarks: readonly string[] | null;
  /** Creates the parser and writer to use instead of Plate's own. */
  processor: (() => MarkdownProcessor) | null;
  /** Remark plugins that change the mdast tree or how it is written. */
  remarkPlugins: readonly MarkdownSyncPluggable[];
  /** How Markdown is written. */
  remarkStringifyOptions: MarkdownStringifyOptions | null;
  /** Syntax on top of CommonMark. */
  syntax: MarkdownSyntaxOptions | null;
};

/** Configuration accepted by `MarkdownPlugin.configure(...)`. */
export interface MarkdownPluginOptions {
  readonly initialState?: Partial<MarkdownPluginState>;
  readonly plainMarks?: readonly string[] | null;
  /** Creates the parser and writer to use instead of Plate's own. */
  readonly processor?: (() => MarkdownProcessor) | null;
  readonly remarkPlugins?: readonly MarkdownSyncPluggable[];
  readonly remarkStringifyOptions?: MarkdownStringifyOptions | null;
  /** Syntax on top of CommonMark, such as `{ gfm: true }`. */
  readonly syntax?: MarkdownSyntaxOptions | null;
}

/** Editor-bound Markdown parse, serialize, streaming, and MDAST conversion API. */
export type MarkdownApi<V extends Value = Value> = Readonly<{
  decodeMdast: (
    ast: MdRoot,
    options?: MarkdownAstDecodePolicy
  ) => MarkdownDocumentParseResult<V>;
  deserialize: (source: string) => readonly Descendant[];
  encodeMdast: (
    options?: MarkdownAstEditorEncodeOptions<V>
  ) => MarkdownAstEncodeResult;
  parse: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownDocumentParseResult<V>;
  parseInline: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownSliceParseResult<V>;
  parsePlaceholders: (
    source: string,
    options: MarkdownPlaceholderParseOptions
  ) => MarkdownPlaceholderParseResult<V>;
  parseSlice: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownSliceParseResult<V>;
  serialize: (
    options?: MarkdownEditorSerializeOptions<V>
  ) => MarkdownSerializeResult;
  stream: (options?: MarkdownStreamOptions) => MarkdownStream<V>;
}>;

const createMarkdownApi = (
  editor: Editor,
  state: { readonly get: () => MarkdownPluginState }
): MarkdownApi => {
  const getRuntime = (): MarkdownRuntime =>
    buildEditorRuntime(editor, () => state.get());

  const deserialize = (source: string) => {
    const res = parseMarkdownDocumentWithRuntime(
      buildEditorRuntime(editor, () => state.get(), { fallbackMath: true }),
      source,
      { lossPolicy: 'allow' }
    );
    return res.ok ? res.document.children : [];
  };

  const out = {
    decodeMdast: (ast: MdRoot, options?: MarkdownAstDecodePolicy) => {
      assertOptionsObject('Markdown AST decode', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveMdastDecodeLimits(options?.limits);
      assertMdastRootShape(ast);
      return decodeMdastWithRuntime(getRuntime(), ast, options);
    },
    encodeMdast: (options?: MarkdownAstEditorEncodeOptions) => {
      assertOptionsObject('Markdown AST encode', options, true);
      resolveLossPolicy(options?.lossPolicy);
      const projection = resolveFormatProjection(options?.projection);
      const rawDoc = options?.document ?? valueGet(editor);
      const projected = projectDocumentForMarkdown(rawDoc, projection);
      const { document: _d, projection: _p, ...policy } = options ?? {};
      return encodeMdastWithRuntime(
        getRuntime(),
        projected.document,
        policy,
        projected.diagnostics
      );
    },
    parse: (source: string, options?: MarkdownParsePolicy) => {
      assertOptionsObject('Markdown parse', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveTextParseLimits('Markdown', options?.limits);
      const parsed = parseMarkdownDocumentWithRuntime(
        getRuntime(),
        source,
        options
      );
      return parsed.ok ? withParsedIds(editor, parsed) : parsed;
    },
    parseInline: (source: string, options?: MarkdownParsePolicy) => {
      assertOptionsObject('Markdown inline parse', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveTextParseLimits('Markdown', options?.limits);
      return parseMarkdownInlineWithRuntime(getRuntime(), source, options);
    },
    parsePlaceholders: (
      source: string,
      options: MarkdownPlaceholderParseOptions
    ) => parseMarkdownPlaceholdersWithRuntime(getRuntime(), source, options),
    parseSlice: (source: string, options?: MarkdownParsePolicy) => {
      assertOptionsObject('Markdown slice parse', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveTextParseLimits('Markdown', options?.limits);
      return parseMarkdownSliceWithRuntime(getRuntime(), source, options);
    },
    serialize: (options?: MarkdownEditorSerializeOptions) => {
      assertOptionsObject('Markdown serialize', options, true);
      resolveLossPolicy(options?.lossPolicy);
      const projection = resolveFormatProjection(options?.projection);
      const rawDoc = options?.document ?? valueGet(editor);
      const projected = projectDocumentForMarkdown(rawDoc, projection);
      const { document: _d, projection: _p, ...policy } = options ?? {};
      return serializeMarkdownWithRuntime(
        getRuntime(),
        projected.document,
        policy,
        projected.diagnostics
      );
    },
    stream: (options?: MarkdownStreamOptions) => {
      const ownerKeys = new Set<string>(['markdown']);
      const runtime = getRuntime();
      for (const decoders of runtime.formats.decodeByNode.values()) {
        for (const d of decoders) ownerKeys.add(d.owner);
      }
      for (const decoders of runtime.formats.decodeByTag.values()) {
        for (const d of decoders) ownerKeys.add(d.owner);
      }
      const sortedOwnerKeys = [...ownerKeys].sort();
      return createMarkdownStream(
        editor,
        () => state.get(),
        () =>
          sortedOwnerKeys.map((k) =>
            readPluginRuntimeState(editor, editor.state.plugins, k)
          ),
        options
      );
    },
  } as MarkdownApi;

  Object.setPrototypeOf(out, { deserialize });
  return out;
};

/** A frozen copy, one level deep. */
const snapshot = <T>(value: T): T =>
  Array.isArray(value)
    ? (Object.freeze([...value]) as T)
    : value && typeof value === 'object'
      ? Object.freeze({ ...value })
      : value;

const buildInitialMarkdownState = (
  options?: MarkdownPluginOptions
): MarkdownPluginState => {
  const read = <K extends keyof MarkdownPluginState>(key: K) =>
    options?.initialState?.[key] ?? options?.[key] ?? null;
  const syntax = read('syntax');

  return {
    plainMarks: snapshot(read('plainMarks')),
    processor: read('processor'),
    remarkPlugins: snapshot((read('remarkPlugins') ?? []).map(snapshot)),
    remarkStringifyOptions: snapshot(read('remarkStringifyOptions')),
    syntax: syntax
      ? snapshot({
          ...syntax,
          gfm: snapshot(syntax.gfm),
          math: snapshot(syntax.math),
        })
      : null,
  };
};

const VALIDATED_MARKDOWN_PLUGINS = new WeakSet<object>();

/** Editor plugin providing Markdown parse, serialize, clipboard, streaming, and mdast APIs. */
export const MarkdownPlugin = definePlugin<MarkdownPluginOptions>({
  build: ({ options }) => [
    ...markdownDataTransferFormats.map((format) =>
      provide(dataTransferFormatFacet, format)
    ),
    provide(pluginStoreFacet, {
      initialState: () =>
        buildInitialMarkdownState(options) as unknown as Readonly<
          Record<string, unknown>
        >,
      key: 'markdown',
    }),
    provide(lifecycleFacet, {
      key: 'markdown',
      mount: ({ editor }) => {
        const state = getPluginStore<MarkdownPluginState>(editor, 'markdown');
        if (!VALIDATED_MARKDOWN_PLUGINS.has(editor.state.plugins)) {
          buildEditorRuntime(editor, () => state.get());
          VALIDATED_MARKDOWN_PLUGINS.add(editor.state.plugins);
        }
        const mdApi = createMarkdownApi(editor, state) as unknown as
          | EditorMarkdownPortApi
          | undefined;
        const rawSession = getRawSession(editor) as InternalSession | undefined;
        if (mdApi && rawSession) {
          rawSession.registerPort(EditorMarkdownApiPort, mdApi);
          return () => {
            rawSession.unregisterPort(EditorMarkdownApiPort, mdApi);
          };
        }
        return undefined;
      },
    }),
  ],
  key: 'markdown',
  options: {
    plainMarks: undefined,
    processor: undefined,
    remarkPlugins: undefined,
    remarkStringifyOptions: undefined,
    syntax: undefined,
  },
});
