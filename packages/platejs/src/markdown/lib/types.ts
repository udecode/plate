import type { Options as RemarkStringifyOptions } from 'remark-stringify';
import type { Pluggable, Processor, Transformer } from 'unified';

import type {
  AuthoredProjectionDiagnostic,
  BlockIdSpanMap,
  BlockSpanEntry,
  ContentSlice,
  Descendant,
  EditorCoreStateView,
  EditorDocumentValue,
  EditorSchemaRepairCode,
  EditorSchemaValidationDiagnostic,
  MarkdownPluginReference,
  ParsedBlockSpan,
  PluginFormatRegistry,
  RootKey,
  SchemaIdentityConfig,
  TextNode,
  TextSourceSpan,
  Value,
} from './internal/coreCompat';
import type { CompiledMarkdownMappings } from './internal/markdownMappings';
import type {
  Delete,
  Emphasis,
  Html,
  InlineCode,
  MdxJsxTextElement,
  Root,
  RootContent,
  Strong,
  Text as MdText,
  UnistNode,
} from './mdast';

export type { MarkdownMarks } from './internal/markdownNodeMapping';
/** Standard `mdast` document root returned by `encodeMdast` and accepted by `decodeMdast`. */
export type { Root as MdRoot } from './mdast';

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
      /**
       * `shape` when the stored block is not an object whose keys are exactly
       * a string `format` and a string `value`, `format` when the format is
       * neither `yaml` nor `toml`, and `unreadable` when the written block
       * would not read back as the same value.
       */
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
        /**
         * `lossless` when nothing a reader sees was lost, such as raw HTML
         * kept as text or an omitted comment; `lossy` otherwise.
         */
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
        /**
         * `lossless` when only a script-capable destination was removed and
         * its label kept; `lossy` when visible content went with it.
         */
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
      slice: ContentSlice<V>;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Options for creating a stateful streaming Markdown session via `editor.api.markdown.stream()`. */
export type MarkdownStreamOptions = Readonly<{
  /**
   * How incomplete inline links (`[label](https://...`) render before `)` arrives.
   * Unclosed streaming images (`![alt](https://...`) are always held until `)` closes.
   * - `'placeholder'` (default): renders a link with an inert `'#'` target until `)` closes.
   * - `'text'`: renders the link label as plain text until `)` arrives.
   */
  incompleteLinks?: 'placeholder' | 'text';
  /** Parse limits enforced on the accumulated stream. */
  limits?: Partial<MarkdownParseLimits>;
  /**
   * Loss policy applied when `finish()` validates the completed stream.
   * Defaults to `'reject'`, matching `parseSlice` and `parseInline`.
   * Intermediate preview ticks always run with `'allow'`.
   */
  lossPolicy?: 'allow' | 'reject';
  /**
   * Streaming mode:
   * - `'blocks'` (default): block-level slice streaming (`parseSlice` parity on `finish()`).
   * - `'inline'`: single-paragraph inline streaming (`parseInline` parity on `finish()`).
   */
  mode?: 'blocks' | 'inline';
}>;

/**
 * Immutable preview snapshot returned by `MarkdownStream.append()` and `MarkdownStream.set()`.
 * Committed blocks and fixed-width table rows keep `===` object identity across snapshots.
 */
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

/** Stateful incremental streaming Markdown session returned by `editor.api.markdown.stream()`. */
export type MarkdownStream<V extends Value = Value> = Readonly<{
  /** Append the next raw chunk to the stream and return the updated preview snapshot. */
  append: (chunk: string) => MarkdownStreamSnapshot;
  /** Finalize the accumulated source under the configured `lossPolicy` and return a validated slice result matching `parseSlice` / `parseInline`. */
  finish: () => MarkdownSliceParseResult<V>;
  /** Clear all buffered state and cached segments. */
  reset: () => void;
  /** Replace or extend the accumulated source (incrementally appending when `source` extends `this.source`). */
  set: (source: string) => MarkdownStreamSnapshot;
  /** Current raw source accumulated by this session. */
  readonly source: string;
}>;

/**
 * One segment returned by `editor.api.markdown.parsePlaceholders`: either a
 * schema-validated run of decoded nodes or an immutable placeholder reference.
 */
export type MarkdownPlaceholderSegment<V extends Value = Value> =
  | Readonly<{
      kind: 'nodes';
      nodes: V;
    }>
  | Readonly<{
      kind: 'placeholder';
      ref: string;
    }>;

/** Options for `editor.api.markdown.parsePlaceholders`. */
export type MarkdownPlaceholderParseOptions = Readonly<{
  /** Limit overrides for the Markdown parse. */
  limits?: Partial<MarkdownParseLimits>;
  /** Loss policy for unsupported Markdown nodes in unlocked runs. */
  lossPolicy?: 'allow' | 'reject';
  /**
   * Self-closing block tag name (for example `'Locked'`) tokenized at the
   * Markdown AST stage for this parse call only.
   */
  tag: string;
}>;

/** Result returned by `editor.api.markdown.parsePlaceholders`. */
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

/** Result returned by `encodeMdast` and `editor.api.markdown.encodeMdast`. */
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

/**
 * A unified transformer admitted to Plate's synchronous Markdown pipeline.
 *
 * Unified's public transformer type includes callback and Promise forms even
 * for plugins whose implementation is synchronous. Plate accepts that
 * ecosystem type here, then rejects callback-style and thenable behavior at
 * the runtime boundary.
 */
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

/**
 * Explicit capability descriptor for a synchronous remark plugin entry.
 * Declares phase scoping, block-local streaming safety, and serialization
 * escape patterns without runtime source inspection.
 */
export type MarkdownRemarkPluginDescriptor = Readonly<{
  /**
   * True when this plugin's parse transformer acts locally per block without
   * cross-block state or document-global line/offset dependencies and only
   * transforms text containing Markdown/punctuation trigger characters (such as
   * `:` for `:shortcode:`), keeping streaming fast paths and bare autolinks active.
   */
  local?: boolean;
  /** Conversion phase(s) that run this plugin. Defaults to `'both'`. */
  phase?: 'both' | 'parse' | 'serialize';
  /** Synchronous unified plugin function or `[plugin, ...options]` tuple. */
  plugin: MarkdownSyncPluggableEntry;
  /**
   * Extra `mdast-util-to-markdown` unsafe escape patterns applied during
   * serialization, preserved across per-call `remarkStringifyOptions`.
   */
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
  /**
   * Version of an authored document to encode. `accepted` drops pending changes
   * and `proposed` applies them as plain content. Required when the document
   * has pending authored changes.
   */
  projection?: 'accepted' | 'proposed';
}>;

/** Standalone options for `encodeMdast`. */
export type MarkdownAstEncodeOptions = MarkdownAstEncodePolicy &
  Readonly<{
    plugins: readonly MarkdownPluginReference[];
    schema?: SchemaIdentityConfig;
  }>;

/** Installed editor options for `editor.api.markdown.encodeMdast`. */
export type MarkdownAstEditorEncodeOptions<V extends Value = Value> =
  MarkdownAstEncodePolicy & Readonly<{ document?: EditorDocumentValue<V> }>;

/** Formatting, projection, and loss-handling policy applied when serializing Markdown. */
export type MarkdownSerializePolicy = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  /** Mark keys written as plain text without Markdown formatting. */
  plainMarks?: readonly string[] | null;
  preserveEmptyParagraphs?: boolean;
  /**
   * Version of an authored document to export. `accepted` drops pending changes
   * and `proposed` applies them as plain content. Either choice adds an
   * `authored-lossy-projection` warning while changes are pending. Required
   * when the document has pending authored changes; passing an invalid value
   * always throws a `TypeError`. Optional when no authored changes are pending;
   * valid values are a no-op when the editor or `plugins` lacks the authored
   * plugin (a document with pending changes then fails schema validation).
   */
  projection?: 'accepted' | 'proposed';
  remarkStringifyOptions?: Readonly<RemarkStringifyOptions> | null;
  spread?: boolean;
}>;

/** Standalone options for parsing Markdown against a plugin set and optional schema. */
export type MarkdownParseOptions = MarkdownParsePolicy &
  Readonly<{
    plugins?: readonly MarkdownPluginReference[];
    schema?: SchemaIdentityConfig;
  }>;

/** Standalone options for serializing a document to Markdown against a plugin set. */
export type MarkdownSerializeOptions = MarkdownSerializePolicy &
  Readonly<{
    plugins?: readonly MarkdownPluginReference[];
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
  /**
   * Default Markdown format for `BaseReferencePlugin` when passed unconfigured
   * (defaults to `'wikilink'` so drop-in Obsidian/Reflect vaults keep native wikilinks).
   */
  defaultReferenceFormat?: 'ref' | 'wikilink';
  parseOptions?: Omit<MarkdownParseOptions, 'plugins' | 'schema'>;
  plugins: readonly MarkdownPluginReference[];
  schema?: SchemaIdentityConfig;
  serializeOptions?: Omit<MarkdownSerializeOptions, 'plugins' | 'schema'>;
}>;

/** Editor-bound options for `editor.api.markdown.serialize`. */
export type MarkdownEditorSerializeOptions<V extends Value = Value> =
  MarkdownSerializePolicy & Readonly<{ document?: EditorDocumentValue<V> }>;

export type MarkdownConversionContext = Readonly<{
  isBlock: (node: Descendant) => boolean;
  isInline: (node: Descendant) => boolean;
  /** Identity of one conversion; derived contexts keep it, so per-operation caches hold. */
  operation: object;
  registry: PluginFormatRegistry;
}>;

/** Prepared Markdown deserialization context supplied to conversion rules. */
export type DeserializeMdContext = Readonly<
  Omit<MarkdownParsePolicy, 'limits'>
> &
  MarkdownConversionContext & {
    /** Receives the syntax node count once tree limits pass. */
    onSyntaxNodes?: (count: number) => void;
    /** Receives the root's children before they are converted. */
    onRootChildren?: (children: readonly RootContent[]) => void;
    /** Receives each top-level MDAST child and the Slate nodes converted from it. */
    onTopLevelBlockSpan?: (
      slateNodes: readonly Descendant[],
      mdastNode: RootContent
    ) => void;
    /** The root node before this source when it continues an earlier one. */
    previousRootSibling?: RootContent | null;
    flowHtmlBlocks?: ReadonlySet<Html>;
    limits: MarkdownParseLimits;
    lossPolicy: 'allow' | 'reject';
    mappings: CompiledMarkdownMappings;
    report: (diagnostic: MarkdownDiagnostic) => void;
    remarkPlugins: Pluggable[];
    sourceLocation: (node: UnistNode) => MarkdownSourceLocation | undefined;
    state: EditorCoreStateView;
    /** Suppresses end-of-source `markdown-tag-repair` warnings during streaming previews. */
    suppressEndTagRepair?: boolean;
    /** False when decoding an `mdast` tree directly via `decodeMdast` instead of CommonMark text. */
    textWire?: boolean;
  };

/** Attempt-local scope isolating speculative encoder caches and list audits. */
export type MarkdownEncodeScope = Readonly<{
  parent?: MarkdownEncodeScope;
}>;

/** Prepared Markdown serialization context supplied to conversion rules. */
export type SerializeMdContext = Readonly<
  Omit<MarkdownSerializePolicy, 'projection'> & {
    value: readonly Descendant[];
  }
> &
  MarkdownConversionContext & {
    clipboardUnwrapTypes?: ReadonlySet<string>;
    document: EditorDocumentValue;
    emptyParagraphPlaceholder?: TextNode;
    /** Attempt-local scope isolating speculative encoder caches and list audits. */
    encodeScope?: MarkdownEncodeScope;
    enclosedMarks?: WeakMap<TextNode, ReadonlySet<string>>;
    lossPolicy: 'allow' | 'reject';
    mappings: CompiledMarkdownMappings;
    modelLocation: (node: Descendant) => MarkdownModelLocation | undefined;
    readRoots: Set<RootKey>;
    report: (diagnostic: MarkdownDiagnostic) => void;
    remarkPlugins: Pluggable[];
    splitCrLeaves?: WeakSet<TextNode>;
    state: EditorCoreStateView;
    /** False when encoding an `mdast` tree directly via `encodeMdast` instead of CommonMark text. */
    textWire?: boolean;
  };

export type MdMark =
  | Delete
  | Emphasis
  | InlineCode
  | MdxJsxTextElement
  | Strong
  | MdText;
