import type {
  Descendant,
  EditorDocumentRecords,
  Plugin,
  RootKey,
  SchemaIdentityConfig,
} from '../core';
import type { Root } from './mdast';

export type { MarkdownMarks } from './mapping-types';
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
type MarkdownContentSlice<V extends Value = Value> = Readonly<{
  content: V;
  openEnd: number;
  openStart: number;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

/** Half-open UTF-16 character offset span inside a Markdown source string. */
type TextSourceSpan = Readonly<{
  endOffset: number;
  startOffset: number;
}>;

type SpanFidelity = 'exact' | 'lossy';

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
      PolicyDiagnostic<{
        code: 'markdown-malformed-text';
        impact: 'lossy';
        message: string;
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
      PolicyDiagnostic<{
        code: 'markdown-tag-repair';
        impact: 'lossless' | 'lossy';
        message: string;
        reason: 'misplaced' | 'unclosed' | 'unmatched';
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

/** Syntax `MarkdownPlugin` reads and writes on top of CommonMark. */
export type MarkdownSyntaxOptions = Readonly<{
  /** Reads emphasis marks that touch Chinese, Japanese or Korean text. */
  cjk?: boolean;
  /** Returns the emoji for a `:name:`, or `undefined` to keep it as text. */
  emoji?: (name: string) => string | undefined;
  /** GitHub Flavored Markdown. In an object, set a part to `false` to turn it off. */
  gfm?:
    | boolean
    | Readonly<{
        autolinks?: boolean;
        footnotes?: boolean;
        strikethrough?: boolean;
        tables?: boolean;
        tasks?: boolean;
      }>;
  /** Math between `$` marks. Prices such as `$5` stay text. */
  math?: boolean | Readonly<{ singleDollarTextMath?: boolean }>;
  /** JSX tags and `{}` expressions. */
  mdx?: boolean;
}>;

/**
 * A Markdown parser and writer you own, such as a frozen unified processor.
 * Only a remark plugin that adds its own tokenizer needs one.
 */
export type MarkdownProcessor = Readonly<{
  parse: (source: string) => any;
  stringify?: (tree: any) => any;
}>;

/** Text to escape: `character`, where `before` and `after` match around it. */
export type MarkdownUnsafePattern = Readonly<{
  after?: string | null;
  /** Whether the pattern only applies at the start or end of a line. */
  atBreak?: boolean | null;
  before?: string | null;
  character: string;
  inConstruct?: readonly string[] | string | null;
  notInConstruct?: readonly string[] | string | null;
}>;

/** How Markdown is written. Accepts the options of `remark-stringify`. */
export type MarkdownStringifyOptions = Readonly<{
  bullet?: '*' | '+' | '-' | null;
  bulletOrdered?: ')' | '.' | null;
  bulletOther?: '*' | '+' | '-' | null;
  closeAtx?: boolean | null;
  emphasis?: '*' | '_' | null;
  extensions?: readonly MarkdownStringifyOptions[] | null;
  fence?: '`' | '~' | null;
  fences?: boolean | null;
  /** Writers by mdast node type, called with the node, parent, state and info. */
  handlers?: Readonly<
    Record<
      string,
      | ((node: any, parent: any, state: any, info: any) => string)
      | null
      | undefined
    >
  > | null;
  incrementListMarker?: boolean | null;
  /** Blank lines between two blocks. `false` keeps them apart with a comment. */
  join?: ReadonlyArray<
    (left: any, right: any, parent: any, state: any) => unknown
  > | null;
  listItemIndent?: 'mixed' | 'one' | 'tab' | null;
  quote?: '"' | "'" | null;
  resourceLink?: boolean | null;
  rule?: '*' | '-' | '_' | null;
  ruleRepetition?: number | null;
  ruleSpaces?: boolean | null;
  setext?: boolean | null;
  strong?: '*' | '_' | null;
  /** Whether the pipes of a new table line up. Defaults to `true`. */
  tablePipeAlign?: boolean | null;
  tightDefinitions?: boolean | null;
  unsafe?: readonly MarkdownUnsafePattern[] | null;
}>;

/** Changes an mdast tree in place, or returns the tree to use instead. */
export type MarkdownSyncTransformer = (
  tree: any,
  file: any,
  next: any
) => unknown;

/** Synchronous unified/remark plugin function accepted by `MarkdownPlugin`. */
export type MarkdownSyncPlugin<
  TParameters extends readonly unknown[] = readonly never[],
> = (
  this: any,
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
  unsafe?: readonly MarkdownUnsafePattern[];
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
  remarkStringifyOptions?: MarkdownStringifyOptions | null;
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
  /** The document read from `baseText`. It only tells whether `nextDoc` has other front matter. */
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
