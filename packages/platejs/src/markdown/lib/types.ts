import type { Options as RemarkStringifyOptions } from 'remark-stringify';
import type { Processor, Transformer } from 'unified';

import type {
  Descendant,
  EditorDocumentRecords,
  Plugin,
  RootKey,
  SchemaIdentityConfig,
} from '../../core';
import type { Root } from './mdast';

export type { MarkdownMarks } from './internal/markdownNodeMapping';
/** Standard `mdast` document root returned by `encodeMdast` and accepted by `decodeMdast`. */
export type { Root as MdRoot } from './mdast';

export type MarkdownPluginReference =
  | Plugin
  | readonly MarkdownPluginReference[];

export type Value = readonly Descendant[];

export type EditorDocumentValue<V extends Value = Value> = Readonly<{
  children: V;
  meta?: Readonly<Record<string, unknown>>;
  records?: EditorDocumentRecords;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

/** Validated inline or block fragment slice returned when parsing Markdown slices. */
export type MarkdownContentSlice<V extends Value = Value> = Readonly<{
  content: V;
  openEnd: number;
  openStart: number;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

/** Half-open UTF-16 character offset span inside a Markdown source string. */
export type TextSourceSpan = Readonly<{
  endOffset: number;
  startOffset: number;
}>;

export type SpanFidelity = 'exact' | 'lossy';

/** Parsed top-level block offset, grouping range, and content hashes for span-preserving writes. */
export type ParsedBlockSpan = Readonly<{
  blockIndex: number;
  encodedHash: string;
  endOffset: number;
  explicitBlockId?: string;
  fidelity: SpanFidelity;
  groupEndOffset: number;
  groupStartOffset: number;
  rawHash: string;
  startOffset: number;
}>;

export type BlockSpanEntry = Readonly<{
  blockId?: string;
  blockIndex?: number;
  encodedHash?: string;
  endOffset: number;
  explicitBlockId?: string;
  fidelity?: SpanFidelity;
  groupEndOffset?: number;
  groupStartOffset?: number;
  rawHash?: string;
  startOffset: number;
}>;

export type BlockIdSpanMap = Readonly<Record<string, BlockSpanEntry>>;

type EditorSchemaRepairCode = string;

type EditorSchemaValidationDiagnostic = Readonly<{
  code?: string;
  message: string;
  path?: readonly number[];
  property?: { readonly key: string } | string;
  root?: RootKey | null;
}>;

export type AuthoredProjectionDiagnostic = Readonly<{
  code: 'authored-lossy-projection';
  impact: 'lossy';
  message: string;
  projection: 'accepted' | 'proposed';
  severity: 'warning';
}>;

/** Byte, depth, and node-count caps enforced while parsing Markdown input. */
export type MarkdownParseLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

/** Resource limits enforced when decoding an `mdast` root via `decodeMdast`. */
export type MarkdownAstDecodeLimits = Readonly<{
  maxCharacters: number;
  maxDepth: number;
  maxNodes: number;
}>;

/** Source position range and excerpt pointing into raw Markdown text. */
export type MarkdownSourceLocation = Readonly<{
  end?: Readonly<{ column: number; line: number; offset?: number }>;
  excerpt?: string;
  nodeType?: string;
  start?: Readonly<{ column: number; line: number; offset?: number }>;
}>;

/** Editor root, node path, and property location referenced by a Markdown diagnostic. */
export type MarkdownModelLocation = Readonly<{
  path?: readonly number[];
  property?: string;
  root?: RootKey;
}>;

type MarkdownDiagnosticContext = Readonly<{
  model?: MarkdownModelLocation;
  source?: MarkdownSourceLocation;
}>;

type PolicyDiagnostic<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'warning' }>;

/**
 * A Markdown file's leading front matter block, stored at
 * `meta['markdown.frontmatter']`: its format and the text between its fences,
 * with LF line endings.
 */
export type MarkdownFrontmatter = Readonly<{
  format: 'toml' | 'yaml';
  value: string;
}>;

/** Structured warning or error emitted during Markdown parse, AST, or serialize conversion. */
export type MarkdownDiagnostic =
  | AuthoredProjectionDiagnostic
  | PolicyDiagnostic<{
      code: 'markdown-frontmatter-omitted';
      impact: 'lossy';
      message: string;
      reason: 'format' | 'shape' | 'unreadable';
    }>
  | Readonly<{
      actual: number;
      code: 'markdown-inline-blocks';
      message: string;
      severity: 'error';
    }>
  | (MarkdownDiagnosticContext &
      Readonly<{
        actual: number;
        code: 'markdown-limit-exceeded';
        limit: keyof MarkdownAstDecodeLimits | keyof MarkdownParseLimits;
        maximum: number;
        message: string;
        severity: 'error';
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-property-omitted';
        impact: 'lossy';
        key: string;
        message: string;
        owner: string;
        phase: 'parse' | 'serialize';
        reason: 'invalid' | 'unsupported';
        severity: 'warning';
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-tag-repair';
        impact: 'lossless';
        message: string;
        reason: 'misplaced' | 'unclosed' | 'unmatched';
        severity: 'warning';
        tag: string;
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-schema-invalid';
        message: string;
        schema: EditorSchemaValidationDiagnostic;
        severity: 'error';
      }>)
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        code: 'markdown-schema-repair';
        impact: 'lossless' | 'lossy';
        inputs: readonly MarkdownModelLocation[];
        message: string;
        outputs: readonly MarkdownModelLocation[];
        owner: 'document' | 'grammar' | 'property' | 'representation';
        repair: EditorSchemaRepairCode;
      }>)
  | Readonly<{
      code: 'markdown-unsupported-metadata';
      impact: 'lossy';
      key: string;
      message: string;
      severity: 'warning';
    }>
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        action: 'dropped' | 'replaced' | 'unwrapped';
        code: 'markdown-unsupported-node';
        impact: 'lossless' | 'lossy';
        message: string;
        nodeType: string;
        owner: string;
        phase: 'parse' | 'serialize';
      }>)
  | Readonly<{
      code: 'markdown-unsupported-root';
      impact: 'lossy';
      message: string;
      root: RootKey;
      severity: 'warning';
    }>
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        code: 'markdown-unsafe-content';
        impact: 'lossless' | 'lossy';
        message: string;
        nodeType: string;
        phase: 'parse' | 'serialize';
      }>);

/** Non-fatal Markdown conversion diagnostic (`severity: 'warning'`). */
export type MarkdownWarningDiagnostic = Extract<
  MarkdownDiagnostic,
  { severity: 'warning' }
>;

/** Fatal Markdown conversion diagnostic (`severity: 'error'`). */
export type MarkdownErrorDiagnostic = Extract<
  MarkdownDiagnostic,
  { severity: 'error' }
>;

/** Result of parsing a full Markdown string into a Plate document and diagnostics. */
export type MarkdownDocumentParseResult<V extends Value = Value> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      document: EditorDocumentValue<V>;
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Result of parsing a Markdown fragment into a validated content slice and diagnostics. */
export type MarkdownSliceParseResult<V extends Value = Value> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
      slice: MarkdownContentSlice<V>;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Options for creating a stateful streaming Markdown session via `markdownStream(editor)`. */
export type MarkdownStreamOptions = Readonly<{
  incompleteLinks?: 'placeholder' | 'text';
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  mode?: 'blocks' | 'inline';
}>;

/** Immutable preview snapshot returned by `MarkdownStream.append()` and `MarkdownStream.set()`. */
export type MarkdownStreamSnapshot =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      nodes: readonly Descendant[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Stateful incremental streaming Markdown session returned by `markdownStream(editor)`. */
export type MarkdownStream<V extends Value = Value> = Readonly<{
  append: (chunk: string) => MarkdownStreamSnapshot;
  finish: () => MarkdownSliceParseResult<V>;
  reset: () => void;
  set: (source: string) => MarkdownStreamSnapshot;
  readonly source: string;
}>;

/** One segment returned by `markdownParsePlaceholders`. */
export type MarkdownPlaceholderSegment<V extends Value = Value> =
  | Readonly<{ kind: 'nodes'; nodes: V }>
  | Readonly<{ kind: 'placeholder'; ref: string }>;

/** Options for `markdownParsePlaceholders`. */
export type MarkdownPlaceholderParseOptions = Readonly<{
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  tag: string;
}>;

/** Result returned by `markdownParsePlaceholders`. */
export type MarkdownPlaceholderParseResult<V extends Value = Value> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
      segments: ReadonlyArray<MarkdownPlaceholderSegment<V>>;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Result of serializing a Plate document to Markdown text with diagnostics. */
export type MarkdownSerializeResult =
  | Readonly<{
      data: string;
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Result returned by `encodeMdast` and `markdownEncodeMdast`. */
export type MarkdownAstEncodeResult =
  | Readonly<{
      ast: Root;
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** A unified transformer admitted to Plate's synchronous Markdown pipeline. */
export type MarkdownSyncTransformer = Transformer<any, any>;

/** Synchronous unified/remark plugin function accepted by `MarkdownPlugin`. */
export type MarkdownSyncPlugin<
  TParameters extends readonly unknown[] = readonly never[],
> = (
  this: Processor<any, any, any, any, any>,
  ...parameters: TParameters
) => MarkdownSyncTransformer | undefined | void;

/** Synchronous unified plugin function or `[plugin, ...options]` tuple accepted in `remarkPlugins`. */
export type MarkdownSyncPluggableEntry =
  | MarkdownSyncPlugin
  | readonly [MarkdownSyncPlugin, ...unknown[]];

/** Explicit capability descriptor for a synchronous remark plugin entry. */
export type MarkdownRemarkPluginDescriptor = Readonly<{
  local?: boolean;
  phase?: 'both' | 'parse' | 'serialize';
  plugin: MarkdownSyncPluggableEntry;
  unsafe?: NonNullable<RemarkStringifyOptions['unsafe']>;
}>;

/** Synchronous remark plugin entry or capability descriptor admitted in `remarkPlugins`. */
export type MarkdownSyncPluggable =
  | MarkdownRemarkPluginDescriptor
  | MarkdownSyncPluggableEntry;

/** Resource limits and loss-handling policy applied when parsing Markdown. */
export type MarkdownParsePolicy = Readonly<{
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
}>;

/** Options controlling `decodeMdast` on an installed editor. */
export type MarkdownAstDecodePolicy = Readonly<{
  limits?: Partial<MarkdownAstDecodeLimits>;
  lossPolicy?: 'allow' | 'reject';
}>;

/** Standalone options for `decodeMdast`. */
export type MarkdownAstDecodeOptions = MarkdownAstDecodePolicy &
  Readonly<{
    plugins: readonly MarkdownPluginReference[];
    schema?: SchemaIdentityConfig;
  }>;

/** Options controlling `encodeMdast` on an installed editor or standalone call. */
export type MarkdownAstEncodePolicy = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  projection?: 'accepted' | 'proposed';
}>;

/** Standalone options for `encodeMdast`. */
export type MarkdownAstEncodeOptions = MarkdownAstEncodePolicy &
  Readonly<{
    plugins: readonly MarkdownPluginReference[];
    schema?: SchemaIdentityConfig;
  }>;

/** Installed editor options for `markdownEncodeMdast`. */
export type MarkdownAstEditorEncodeOptions<V extends Value = Value> =
  MarkdownAstEncodePolicy & Readonly<{ document?: EditorDocumentValue<V> }>;

/** Formatting, projection, and loss-handling policy applied when serializing Markdown. */
export type MarkdownSerializePolicy = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  plainMarks?: readonly string[] | null;
  preserveEmptyParagraphs?: boolean;
  projection?: 'accepted' | 'proposed';
  remarkStringifyOptions?: Readonly<RemarkStringifyOptions> | null;
  spread?: boolean;
}>;

/** Standalone options for parsing Markdown against a plugin set and optional schema. */
export type MarkdownParseOptions = MarkdownParsePolicy &
  Readonly<{
    plugins: readonly MarkdownPluginReference[];
    schema?: SchemaIdentityConfig;
  }>;

/** Standalone options for serializing a document to Markdown against a plugin set. */
export type MarkdownSerializeOptions = MarkdownSerializePolicy &
  Readonly<{
    plugins: readonly MarkdownPluginReference[];
    schema?: SchemaIdentityConfig;
  }>;

/** Result returned by `parseMarkdownWithSpans`. */
export type MarkdownSpanParseResult<V extends Value = Value> =
  | Readonly<{
      blockSpans: readonly ParsedBlockSpan[];
      diagnostics: readonly MarkdownWarningDiagnostic[];
      document: EditorDocumentValue<V>;
      frontmatterSpan?: TextSourceSpan;
      ok: true;
      rawLineEnding: '\n' | '\r\n';
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Input for `serializeMarkdownPreservingSpans`. */
export type SerializeMarkdownPreservingSpansInput = Readonly<{
  baseDoc: EditorDocumentValue;
  baseSpans: BlockIdSpanMap | readonly BlockSpanEntry[];
  baseText: string;
  nextDoc: EditorDocumentValue;
  options: MarkdownSerializeOptions;
  parseOptions?: Omit<MarkdownParseOptions, 'plugins' | 'schema'>;
}>;

/** Result returned by `serializeMarkdownPreservingSpans`. */
export type MarkdownSpanSerializeResult =
  | Readonly<{
      blockSpans: readonly ParsedBlockSpan[];
      diagnostics: readonly MarkdownWarningDiagnostic[];
      fellBackToFresh: boolean;
      frontmatterSpan?: TextSourceSpan;
      ok: true;
      preservedSpanCount: number;
      rewrittenSpanCount: number;
      text: string;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Options for `createMarkdownBridgeCodec`. */
export type MarkdownBridgeCodecOptions = Readonly<{
  defaultReferenceFormat?: 'ref' | 'wikilink';
  parseOptions?: Omit<MarkdownParseOptions, 'plugins' | 'schema'>;
  plugins: readonly MarkdownPluginReference[];
  schema?: SchemaIdentityConfig;
  serializeOptions?: Omit<MarkdownSerializeOptions, 'plugins' | 'schema'>;
}>;

/** Editor-bound options for `markdownSerialize`. */
export type MarkdownEditorSerializeOptions<V extends Value = Value> =
  MarkdownSerializePolicy & Readonly<{ document?: EditorDocumentValue<V> }>;
