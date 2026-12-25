import { assertDetachedPlugins } from '../../../interchange/conversion-laws';
import type {
  MarkdownBridgeCodecOptions,
  MarkdownParseOptions,
  MarkdownSerializeOptions,
} from '../types';
import type {
  WorkspaceDocumentCodec,
  MarkdownPluginReference,
  EditorDocumentValue,
  ParsedBlockSpan,
  TextSourceSpan,
} from './coreCompat';
import {
  parseMarkdownWithSpans,
  serializeFreshMarkdownWithSpans,
  serializeMarkdownPreservingSpans,
} from './markdownSpans';
import { isConfiguredPluginDescriptor } from './vnextRuntimeAdapter';

/** Result returned by `createMarkdownBridgeCodec().parseWithSpans`. */
export type MarkdownBridgeCodecParseResult =
  | Readonly<{
      blockSpans: readonly ParsedBlockSpan[];
      document: EditorDocumentValue;
      frontmatterSpan?: TextSourceSpan;
      ok: true;
      rawLineEnding: '\n' | '\r\n';
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

/** Result returned by `createMarkdownBridgeCodec()` serialization methods. */
export type MarkdownBridgeCodecSerializeResult =
  | Readonly<{
      blockSpans: readonly ParsedBlockSpan[];
      fellBackToFresh: boolean;
      frontmatterSpan?: TextSourceSpan;
      ok: true;
      preservedSpanCount: number;
      rewrittenSpanCount: number;
      text: string;
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

const readDefaultReferenceMarkdownFormat = (
  candidate: Readonly<{
    defaultOptions?: unknown;
    initialState?: Readonly<Record<string, unknown>>;
    spec?: Readonly<{
      initialState?: unknown;
      options?: unknown;
      stateFields?: (options?: unknown) => unknown;
    }>;
  }>
): unknown => {
  if (candidate.initialState && typeof candidate.initialState === 'object') {
    return candidate.initialState.markdownFormat;
  }

  const { spec } = candidate;

  if (!spec || typeof spec !== 'object') return undefined;

  const baseState =
    typeof spec.stateFields === 'function'
      ? spec.stateFields(candidate.defaultOptions ?? spec.options)
      : typeof spec.initialState === 'function'
        ? (spec.initialState as () => unknown)()
        : spec.initialState;

  if (baseState && typeof baseState === 'object') {
    return (baseState as Readonly<Record<string, unknown>>).markdownFormat;
  }

  return undefined;
};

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
      defaultOptions?: unknown;
      initialState?: Readonly<Record<string, unknown>>;
      key?: string;
      name?: string;
      spec?: Readonly<{
        initialState?: unknown;
        options?: unknown;
        stateFields?: (options?: unknown) => unknown;
      }>;
    }>;

    // Only flip unconfigured BaseReferencePlugin (still at its default `'ref'` state).
    if (
      candidate &&
      typeof candidate === 'object' &&
      !isConfiguredPluginDescriptor(candidate) &&
      (candidate.key === 'reference' || candidate.name === 'reference') &&
      typeof candidate.configure === 'function' &&
      readDefaultReferenceMarkdownFormat(candidate) === 'ref'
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
