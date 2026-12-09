import type { WorkspaceDocumentCodec } from '../../../core';
import type { RuntimePluginReference } from '../../../facade';
import { assertDetachedPlugins } from '../../../internal/plugin/conversionLaws';
import { isConfiguredPluginDescriptor } from '../../../internal/utils/mergePlugins';
import type {
  MarkdownBridgeCodecOptions,
  MarkdownParseOptions,
  MarkdownSerializeOptions,
} from '../types';
import {
  parseMarkdownWithSpans,
  serializeFreshMarkdownWithSpans,
  serializeMarkdownPreservingSpans,
} from './markdownSpans';

const withDefaultBridgeReferenceFormat = (
  plugins: readonly RuntimePluginReference[],
  defaultFormat: 'ref' | 'wikilink'
): readonly RuntimePluginReference[] => {
  if (defaultFormat === 'ref') return plugins;

  return plugins.map((plugin) => {
    const candidate = plugin as Readonly<{
      configure?: (config: unknown) => RuntimePluginReference;
      initialState?: Readonly<Record<string, unknown>>;
      name?: string;
    }>;

    // Only flip unconfigured BaseReferencePlugin (still at its default `'ref'` initialState).
    if (
      candidate &&
      typeof candidate === 'object' &&
      !isConfiguredPluginDescriptor(candidate) &&
      candidate.name === 'reference' &&
      typeof candidate.configure === 'function' &&
      candidate.initialState?.markdownFormat === 'ref'
    ) {
      return candidate.configure({
        initialState: { markdownFormat: 'wikilink' },
      });
    }

    return plugin;
  });
};

/**
 * Creates a neutral `WorkspaceDocumentCodec` connecting `platejs/markdown`
 * (including span-preserving serialization and native `[[wikilink]]`/`![[embed]]`)
 * directly to `openWorkspaceFilesystemBridge`.
 */
export const createMarkdownBridgeCodec = (
  options: MarkdownBridgeCodecOptions
): WorkspaceDocumentCodec => {
  assertDetachedPlugins('createMarkdownBridgeCodec', options);
  const defaultReferenceFormat = options.defaultReferenceFormat ?? 'wikilink';
  const plugins = withDefaultBridgeReferenceFormat(
    options.plugins,
    defaultReferenceFormat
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

      if (!parsed.ok) {
        return Object.freeze({
          message: parsed.diagnostics[0].message,
          ok: false,
        });
      }

      return Object.freeze({
        blockSpans: parsed.blockSpans,
        document: parsed.document,
        ...(parsed.frontmatterSpan
          ? { frontmatterSpan: parsed.frontmatterSpan }
          : {}),
        ok: true,
        rawLineEnding: parsed.rawLineEnding,
      });
    },
    serializeFresh: (document) => {
      const serialized = serializeFreshMarkdownWithSpans(
        document,
        serializeOpts,
        options.parseOptions
      );

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.diagnostics[0].message,
          ok: false,
        });
      }

      return Object.freeze({
        blockSpans: serialized.blockSpans,
        fellBackToFresh: serialized.fellBackToFresh,
        ...(serialized.frontmatterSpan
          ? { frontmatterSpan: serialized.frontmatterSpan }
          : {}),
        ok: true,
        preservedSpanCount: serialized.preservedSpanCount,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        text: serialized.text,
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

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.diagnostics[0].message,
          ok: false,
        });
      }

      return Object.freeze({
        blockSpans: serialized.blockSpans,
        fellBackToFresh: serialized.fellBackToFresh,
        ...(serialized.frontmatterSpan
          ? { frontmatterSpan: serialized.frontmatterSpan }
          : {}),
        ok: true,
        preservedSpanCount: serialized.preservedSpanCount,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        text: serialized.text,
      });
    },
  });
};
