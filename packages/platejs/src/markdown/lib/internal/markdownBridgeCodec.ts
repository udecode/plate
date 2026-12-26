import { assertDetachedPlugins } from '../../../interchange/conversion-laws';
import type {
  BlockIdSpanMap,
  BlockSpanEntry,
  EditorDocumentValue,
  MarkdownBridgeCodecOptions,
  MarkdownParseOptions,
  MarkdownPluginReference,
  MarkdownSerializeOptions,
  ParsedBlockSpan,
  TextSourceSpan,
} from '../types';
import {
  parseMarkdownWithSpans,
  serializeFreshMarkdownWithSpans,
  serializeMarkdownPreservingSpans,
} from './markdownSpans';

type BridgeCodecParseResult =
  | Readonly<{
      blockSpans: readonly ParsedBlockSpan[];
      document: EditorDocumentValue;
      frontmatterSpan?: TextSourceSpan;
      ok: true;
      rawLineEnding: '\n' | '\r\n';
    }>
  | Readonly<{ message: string; ok: false }>;

type BridgeCodecSerializeResult =
  | Readonly<{
      blockSpans: readonly ParsedBlockSpan[];
      fellBackToFresh: boolean;
      frontmatterSpan?: TextSourceSpan;
      ok: true;
      preservedSpanCount: number;
      rewrittenSpanCount: number;
      text: string;
    }>
  | Readonly<{ message: string; ok: false }>;

type MarkdownBridgeCodec = Readonly<{
  parseWithSpans: (source: string) => BridgeCodecParseResult;
  serializeFresh: (document: EditorDocumentValue) => BridgeCodecSerializeResult;
  serializePreservingSpans: (
    input: Readonly<{
      baseDoc: EditorDocumentValue;
      baseSpans: BlockIdSpanMap | readonly BlockSpanEntry[];
      baseText: string;
      nextDoc: EditorDocumentValue;
    }>
  ) => BridgeCodecSerializeResult;
}>;

const withDefaultBridgeReferenceFormat = (
  plugins: readonly MarkdownPluginReference[],
  defaultFormat: 'ref' | 'wikilink'
): readonly MarkdownPluginReference[] => {
  if (defaultFormat === 'ref') return plugins;

  return plugins.map((plugin): MarkdownPluginReference => {
    if (Array.isArray(plugin)) {
      return withDefaultBridgeReferenceFormat(plugin, defaultFormat);
    }
    const candidate = plugin as Readonly<{
      configure?: (config: unknown) => MarkdownPluginReference;
      definition?: unknown;
      key?: string;
      name?: string;
      options?: unknown;
    }>;

    // Flip only unconfigured ReferencePlugin handles (configured nodes omit `configure`).
    if (
      candidate &&
      typeof candidate === 'object' &&
      !('definition' in candidate && 'options' in candidate) &&
      (candidate.key === 'reference' || candidate.name === 'reference') &&
      typeof candidate.configure === 'function'
    ) {
      return candidate.configure({
        initialState: { markdownFormat: 'wikilink' },
      });
    }
    return plugin;
  });
};

/**
 * Creates a neutral bridge codec connecting `platejs/markdown`
 * (including span-preserving serialization and native `[[wikilink]]`/`![[embed]]`)
 * directly to `openWorkspaceFilesystemBridge`.
 */
export const createMarkdownBridgeCodec = (
  options: MarkdownBridgeCodecOptions
): MarkdownBridgeCodec => {
  assertDetachedPlugins('createMarkdownBridgeCodec', options);
  const plugins = withDefaultBridgeReferenceFormat(
    options.plugins,
    options.defaultReferenceFormat ?? 'wikilink'
  );
  const parseOpts: MarkdownParseOptions = {
    lossPolicy: 'allow',
    ...options.parseOptions,
    plugins,
    ...(options.schema ? { schema: options.schema } : {}),
  };
  const serializeOpts: MarkdownSerializeOptions = {
    lossPolicy: 'allow',
    ...options.serializeOptions,
    plugins,
    ...(options.schema ? { schema: options.schema } : {}),
  };

  return Object.freeze({
    parseWithSpans: (source) => {
      const parsed = parseMarkdownWithSpans(source, parseOpts);
      return parsed.ok
        ? Object.freeze({
            blockSpans: parsed.blockSpans,
            document: parsed.document,
            ...(parsed.frontmatterSpan
              ? { frontmatterSpan: parsed.frontmatterSpan }
              : {}),
            ok: true,
            rawLineEnding: parsed.rawLineEnding,
          })
        : Object.freeze({ message: parsed.diagnostics[0].message, ok: false });
    },
    serializeFresh: (document) => {
      const serialized = serializeFreshMarkdownWithSpans(
        document,
        serializeOpts,
        options.parseOptions
      );
      return serialized.ok
        ? Object.freeze({
            blockSpans: serialized.blockSpans,
            fellBackToFresh: serialized.fellBackToFresh,
            ...(serialized.frontmatterSpan
              ? { frontmatterSpan: serialized.frontmatterSpan }
              : {}),
            ok: true,
            preservedSpanCount: serialized.preservedSpanCount,
            rewrittenSpanCount: serialized.rewrittenSpanCount,
            text: serialized.text,
          })
        : Object.freeze({
            message: serialized.diagnostics[0].message,
            ok: false,
          });
    },
    serializePreservingSpans: ({ baseDoc, baseSpans, baseText, nextDoc }) => {
      const serialized = serializeMarkdownPreservingSpans({
        baseDoc,
        baseSpans,
        baseText,
        nextDoc,
        options: serializeOpts,
        parseOptions: options.parseOptions,
      });
      return serialized.ok
        ? Object.freeze({
            blockSpans: serialized.blockSpans,
            fellBackToFresh: serialized.fellBackToFresh,
            ...(serialized.frontmatterSpan
              ? { frontmatterSpan: serialized.frontmatterSpan }
              : {}),
            ok: true,
            preservedSpanCount: serialized.preservedSpanCount,
            rewrittenSpanCount: serialized.rewrittenSpanCount,
            text: serialized.text,
          })
        : Object.freeze({
            message: serialized.diagnostics[0].message,
            ok: false,
          });
    },
  });
};
