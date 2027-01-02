import type { DocumentJSON, NodeJSON as Descendant, Plugin } from '../core';

type EditorDocumentRecords = DocumentJSON['records'];
type RootKey = string;
type SchemaIdentityConfig = Readonly<Record<string, unknown>>;

/** Recursive plugin reference list accepted by detached Markdown helpers. */
export type MarkdownPluginReference =
  | Plugin
  | readonly MarkdownPluginReference[];

/** Readonly Plate document descendant list. */
export type Value = readonly Descendant[];

/** Plate document envelope accepted and returned by Markdown document helpers. */
export type EditorDocumentValue<V extends Value = Value> = Readonly<{
  children: V;
  meta?: Readonly<Record<string, unknown>>;
  records?: EditorDocumentRecords;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

type TextSourceSpan = Readonly<{ endOffset: number; startOffset: number }>;

/** Parsed top-level block offset, grouping range, and content hashes for span-preserving writes. */
export type ParsedBlockSpan = Readonly<{
  blockIndex: number;
  encodedHash: string;
  endOffset: number;
  explicitBlockId?: string;
  fidelity: 'exact' | 'lossy';
  groupEndOffset: number;
  groupStartOffset: number;
  rawHash: string;
  startOffset: number;
}>;

/** Block span entry accepted as a base span map or list for span-preserving serialization. */
export type BlockSpanEntry = Readonly<
  Partial<ParsedBlockSpan> & {
    blockId?: string;
    endOffset: number;
    startOffset: number;
  }
>;

/** Map of block IDs to source span metadata. */
export type BlockIdSpanMap = Readonly<Record<string, BlockSpanEntry>>;

/** Byte, depth, and node-count caps enforced while parsing Markdown input. */
export type MarkdownParseLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

/** Source position range and excerpt pointing into raw Markdown text. */
export type MarkdownSourceLocation = Readonly<{
  end?: Readonly<IrPoint>;
  excerpt?: string;
  nodeType?: string;
  start?: Readonly<IrPoint>;
}>;

/** Editor root, node path, and property location referenced by a Markdown diagnostic. */
export type MarkdownModelLocation = Readonly<{
  path?: readonly number[];
  property?: string;
  root?: RootKey;
}>;

type DiagCtx = Readonly<{
  model?: MarkdownModelLocation;
  source?: MarkdownSourceLocation;
}>;
type Sev<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'warning' }>;

/** Leading YAML or TOML front matter block stored at `meta['markdown.frontmatter']` with LF line endings. */
export type MarkdownFrontmatter = Readonly<{
  format: 'toml' | 'yaml';
  value: string;
}>;

/** Structured warning or error emitted during Markdown parsing or serialization. */
export type MarkdownDiagnostic =
  | Readonly<{
      code: 'authored-lossy-projection';
      impact: 'lossy';
      message: string;
      projection: 'accepted' | 'proposed';
      severity: 'warning';
    }>
  | Readonly<{
      actual: number;
      code: 'markdown-inline-blocks';
      message: string;
      severity: 'error';
    }>
  | Readonly<{
      code: 'markdown-unsupported-metadata';
      impact: 'lossy';
      key: string;
      message: string;
      severity: 'warning';
    }>
  | Readonly<{
      code: 'markdown-unsupported-root';
      impact: 'lossy';
      message: string;
      root: RootKey;
      severity: 'warning';
    }>
  | Sev<{
      code: 'markdown-frontmatter-omitted';
      impact: 'lossy';
      message: string;
      reason: 'format' | 'shape' | 'unreadable';
    }>
  | (DiagCtx &
      (
        | Readonly<{
            actual: number;
            code: 'markdown-limit-exceeded';
            limit: keyof MarkdownParseLimits;
            maximum: number;
            message: string;
            severity: 'error';
          }>
        | Readonly<{
            code: 'markdown-property-omitted';
            impact: 'lossy';
            key: string;
            message: string;
            owner: string;
            phase: 'parse' | 'serialize';
            reason: 'invalid' | 'unsupported';
            severity: 'warning';
          }>
        | Readonly<{
            code: 'markdown-schema-invalid';
            message: string;
            schema: Readonly<{
              code?: string;
              message: string;
              path?: readonly number[];
              property?: { readonly key: string } | string;
              root?: RootKey | null;
            }>;
            severity: 'error';
          }>
        | Sev<{
            code: 'markdown-malformed-text';
            impact: 'lossy';
            message: string;
          }>
        | Sev<{
            code: 'markdown-tag-repair';
            impact: 'lossless' | 'lossy';
            message: string;
            reason: 'misplaced' | 'unclosed' | 'unmatched';
            tag: string;
          }>
        | Sev<{
            code: 'markdown-schema-repair';
            impact: 'lossless' | 'lossy';
            inputs: readonly MarkdownModelLocation[];
            message: string;
            outputs: readonly MarkdownModelLocation[];
            owner: 'document' | 'grammar' | 'property' | 'representation';
            repair: string;
          }>
        | Sev<{
            action: 'dropped' | 'replaced' | 'unwrapped';
            code: 'markdown-unsupported-node';
            impact: 'lossless' | 'lossy';
            message: string;
            nodeType: string;
            owner: string;
            phase: 'parse' | 'serialize';
          }>
        | Sev<{
            code: 'markdown-unsafe-content';
            impact: 'lossless' | 'lossy';
            message: string;
            nodeType: string;
            phase: 'parse' | 'serialize';
          }>
      ));

export type MarkdownWarningDiagnostic = Extract<
  MarkdownDiagnostic,
  { severity: 'warning' }
>;
export type MarkdownErrorDiagnostic = Extract<
  MarkdownDiagnostic,
  { severity: 'error' }
>;
type Result<T extends object> =
  | Readonly<
      T & { diagnostics: readonly MarkdownWarningDiagnostic[]; ok: true }
    >
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Result of parsing a full Markdown string into a Plate document and diagnostics. */
export type MarkdownDocumentParseResult<V extends Value = Value> = Result<{
  document: EditorDocumentValue<V>;
}>;

/** Result of parsing a Markdown fragment or inline run into a content slice and diagnostics. */
export type MarkdownSliceParseResult<V extends Value = Value> = Result<{
  slice: Readonly<{
    content: V;
    openEnd: number;
    openStart: number;
    roots?: Readonly<Record<string, readonly Descendant[]>>;
  }>;
}>;

/** Options for creating a stateful streaming Markdown session via `markdownStream(editor)`. */
export type MarkdownStreamOptions = Readonly<{
  incompleteLinks?: 'placeholder' | 'text';
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  mode?: 'blocks' | 'inline';
}>;

/** Immutable preview snapshot returned by `MarkdownStream.append()` and `MarkdownStream.set()`. */
export type MarkdownStreamSnapshot = Result<{ nodes: readonly Descendant[] }>;

/** Stateful incremental streaming Markdown session returned by `markdownStream(editor)`. */
export type MarkdownStream<V extends Value = Value> = Readonly<{
  append: (chunk: string) => MarkdownStreamSnapshot;
  finish: () => MarkdownSliceParseResult<V>;
  reset: () => void;
  set: (source: string) => MarkdownStreamSnapshot;
  readonly source: string;
}>;

/** Result of serializing a Plate document to Markdown text with diagnostics. */
export type MarkdownSerializeResult = Result<{ data: string }>;

/** Syntax extensions enabled on top of CommonMark in `MarkdownPlugin`. */
export type MarkdownSyntaxOptions = Readonly<{
  cjk?: boolean;
  emoji?: (name: string) => string | undefined;
  gfm?:
    | boolean
    | Readonly<{
        autolinks?: boolean;
        footnotes?: boolean;
        strikethrough?: boolean;
        tables?: boolean;
        tasks?: boolean;
      }>;
  math?: boolean | Readonly<{ singleDollarTextMath?: boolean }>;
  mdx?: boolean;
}>;

/** Formatting style options used when writing Markdown output. */
export type MarkdownFormatOptions = Readonly<{
  bullet?: '*' | '+' | '-' | null;
  bulletOrdered?: ')' | '.' | null;
  closeAtx?: boolean | null;
  emphasis?: '*' | '_' | null;
  fence?: '`' | '~' | null;
  incrementListMarker?: boolean | null;
  listItemIndent?: 'mixed' | 'one' | 'tab' | null;
  quote?: '"' | "'" | null;
  resourceLink?: boolean | null;
  rule?: '*' | '-' | '_' | null;
  ruleRepetition?: number | null;
  ruleSpaces?: boolean | null;
  setext?: boolean | null;
  strong?: '*' | '_' | null;
  tablePipeAlign?: boolean | null;
}>;

/** Options accepted by `parseMarkdown` for detached or editor-bound parsing. */
export type MarkdownParseOptions = Readonly<{
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  mode?: 'document' | 'inline' | 'slice';
  plugins?: readonly MarkdownPluginReference[];
  schema?: SchemaIdentityConfig;
}>;

/** Options accepted by `serializeMarkdown` for editor-bound or detached serialization. */
export type MarkdownSerializeOptions<V extends Value = Value> = Readonly<{
  document?: EditorDocumentValue<V>;
  format?: MarkdownFormatOptions | null;
  lossPolicy?: 'allow' | 'reject';
  plainMarks?: readonly string[] | null;
  plugins?: readonly MarkdownPluginReference[];
  preserveEmptyParagraphs?: boolean;
  projection?: 'accepted' | 'proposed';
  schema?: SchemaIdentityConfig;
  spread?: boolean;
}>;

/** Result returned by `parseMarkdownWithSpans`. */
export type MarkdownSpanParseResult<V extends Value = Value> = Result<{
  blockSpans: readonly ParsedBlockSpan[];
  document: EditorDocumentValue<V>;
  frontmatterSpan?: TextSourceSpan;
  rawLineEnding: '\n' | '\r\n';
}>;

/** Result returned by `serializeMarkdownPreservingSpans`. */
export type MarkdownSpanSerializeResult = Result<{
  blockSpans: readonly ParsedBlockSpan[];
  fellBackToFresh: boolean;
  frontmatterSpan?: TextSourceSpan;
  preservedSpanCount: number;
  rewrittenSpanCount: number;
  text: string;
}>;

/** Input for `serializeMarkdownPreservingSpans`. */
export type MarkdownSpanSerializeInput = Readonly<{
  baseDoc: EditorDocumentValue;
  baseSpans: BlockIdSpanMap | readonly BlockSpanEntry[];
  baseText: string;
  nextDoc: EditorDocumentValue;
  options: MarkdownSerializeOptions &
    Readonly<{ plugins: readonly MarkdownPluginReference[] }>;
  parseOptions?: Omit<MarkdownParseOptions, 'mode' | 'plugins' | 'schema'>;
}>;

export type IrPoint = { column: number; line: number; offset?: number };
export type IrPosition = { end: IrPoint; start: IrPoint };
export type IrTagAttr =
  | {
      name: string;
      type: 'mdxJsxAttribute';
      value?:
        | string
        | { type: 'mdxJsxAttributeValueExpression'; value: string }
        | null;
    }
  | { type: 'mdxJsxExpressionAttribute'; value: string };

export type IrNode = {
  align?: Array<'center' | 'left' | 'right' | null> | null;
  alias?: string;
  alt?: string | null;
  attributes?: IrTagAttr[];
  blockId?: string;
  checked?: boolean | null;
  children?: IrNode[];
  data?: Record<string, unknown>;
  depth?: 1 | 2 | 3 | 4 | 5 | 6;
  embed?: boolean;
  heading?: string;
  identifier?: string;
  label?: string | null;
  lang?: string | null;
  meta?: string | null;
  name?: string | null;
  ordered?: boolean | null;
  position?: IrPosition;
  referenceType?: string;
  spread?: boolean | null;
  start?: number | null;
  target?: string;
  title?: string | null;
  type: string;
  url?: string;
  value?: string;
};

export type IrRoot = {
  children: IrNode[];
  position?: IrPosition;
  type: 'root';
};
export type MarkdownMarks = Record<string, unknown>;
