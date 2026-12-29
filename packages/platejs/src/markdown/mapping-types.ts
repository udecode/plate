import type {
  Descendant,
  EditorJsonValue,
  PluginFormatRegistry,
  RootKey,
  TextNode,
} from '../core';
import type { MarkdownOwnedAttribute } from './attributes';
import type {
  createPluginFormatOperationContext,
  MarkdownHostState,
} from './host';
import type {
  BlockContent,
  DefinitionContent,
  Delete,
  Emphasis,
  Html,
  InlineCode,
  MdxJsxAttribute,
  MdxJsxFlowElement,
  MdxJsxTextElement,
  PhrasingContent,
  RootContent,
  Strong,
  Text as MdText,
  UnistNode,
} from './mdast';
import type { MarkdownTagRegistry } from './rules/tags';
import type { MarkdownSchemaView } from './schema';
import type {
  EditorDocumentValue,
  MarkdownDiagnostic,
  MarkdownModelLocation,
  MarkdownParseLimits,
  MarkdownParsePolicy,
  MarkdownSerializePolicy,
  MarkdownSourceLocation,
} from './types';

type MarkdownTagNode = MdxJsxFlowElement | MdxJsxTextElement;

const MARKDOWN_REFUSAL_SYMBOL = Symbol('platejs.markdown.refusal');

export type MarkdownRefusal = Readonly<{
  [MARKDOWN_REFUSAL_SYMBOL]: string;
}>;

type MarkdownTagAttributeView = Readonly<{
  attributes: Readonly<Record<string, string | true>>;
  properties: Readonly<Record<string, unknown>>;
}>;

export type MarkdownMarks = Readonly<
  Record<string, EditorJsonValue | undefined>
>;

export type MarkdownMarkWrapper =
  | Readonly<{ type: 'delete' }>
  | Readonly<{ type: 'emphasis' }>
  | Readonly<{
      attributes?: readonly MdxJsxAttribute[];
      name: string;
      type: 'mdxJsxTextElement';
    }>
  | Readonly<{ type: 'strong' }>;

export type MarkdownMappingDiagnosticInput = Readonly<{
  action: 'dropped' | 'replaced' | 'unwrapped';
  impact?: 'lossless' | 'lossy';
  kind?: 'element' | 'mark' | 'property';
  message: string;
  nodeType: string;
}>;

export type MarkdownOmittedPropertyInput = Readonly<{
  key: string;
  message: string;
  reason?: 'invalid' | 'unsupported';
}>;

type PluginFormatContext = Readonly<{
  pluginState: unknown;
  registry: PluginFormatRegistry;
  report: (
    diagnostic: MarkdownMappingDiagnosticInput | MarkdownOmittedPropertyInput
  ) => void;
  schema: MarkdownSchemaView;
}>;

export type MarkdownDecodeContext<TNode extends UnistNode = UnistNode> =
  PluginFormatContext &
    Readonly<{
      caption: (
        children: readonly Descendant[]
      ) => readonly Descendant[] | null;
      decode: (
        nodes: readonly RootContent[],
        marks?: MarkdownMarks
      ) => Descendant[];
      decodeLine: (
        children: readonly PhrasingContent[],
        marks?: MarkdownMarks
      ) => Descendant[];
      isBlock: (node: Descendant) => boolean;
      isInline: (node: Descendant) => boolean;
      marks: MarkdownMarks;
      node: TNode;
      readTagAttributes: (tag?: MarkdownTagNode) => MarkdownTagAttributeView;
      refuse: (message: string) => MarkdownRefusal;
    }>;

export type MarkdownEncodeContext<TNode extends Descendant = Descendant> =
  PluginFormatContext &
    Readonly<{
      contentRoot: (slot: string) => readonly Descendant[];
      document: EditorDocumentValue;
      encode: (nodes: readonly Descendant[]) => RootContent[];
      encodeAttributes: (
        properties: Readonly<Record<string, unknown>>
      ) => MdxJsxAttribute[];
      encodeFlow: (
        nodes: readonly Descendant[]
      ) => Array<BlockContent | DefinitionContent>;
      encodeLine: (nodes: readonly Descendant[]) => PhrasingContent[];
      encodeNodeAttributes: () => MdxJsxAttribute[];
      encodePhrasing: (nodes: readonly Descendant[]) => PhrasingContent[];
      isBlock: (node: Descendant) => boolean;
      isInline: (node: Descendant) => boolean;
      node: TNode;
      path: readonly number[];
      preserve: (...keys: readonly string[]) => void;
      readPlainInline: (nodes: readonly Descendant[]) => string | null;
      refuse: (message: string) => MarkdownRefusal;
      root: RootKey;
    }>;

export type MarkdownNodeMapping = Readonly<{
  attributes?: Readonly<Record<string, string>>;
  decode?: (
    ctx: MarkdownDecodeContext<any>
  ) =>
    | Descendant
    | readonly Descendant[]
    | MarkdownMarks
    | MarkdownRefusal
    | null
    | undefined;
  encode?: (
    ctx: MarkdownEncodeContext<any>
  ) =>
    | RootContent
    | readonly RootContent[]
    | MarkdownMarkWrapper
    | MarkdownRefusal
    | null
    | undefined;
  nestedTags?: readonly string[];
  node?: string;
  priority?: number;
  style?: string;
  tag?: string;
  value?: EditorJsonValue;
  wrap?: (
    ctx: MarkdownEncodeContext<any> & Readonly<{ value: unknown }>
  ) => MarkdownMarkWrapper | MarkdownRefusal | undefined;
}>;

export type MarkdownMappingContribution = Readonly<{
  declaration: MarkdownNodeMapping;
  ownedPropertyKeys: readonly string[];
  owner: string;
  ownerPlugin: string;
  targetKey: string | null;
  targetKind: 'element' | 'mark' | 'none';
  targetPlugin: string;
  targetType: string | null;
}>;

type BivariantCallback<TArgs extends readonly unknown[], TResult> = {
  bivarianceHack(...args: TArgs): TResult;
}['bivarianceHack'];

export type MarkdownEncodeResult =
  | RootContent
  | readonly RootContent[]
  | MarkdownRefusal
  | undefined;

export type ErasedMarkdownNodeMapping = Readonly<{
  attributes?: Readonly<Record<string, string>>;
  decode?: BivariantCallback<[MarkdownDecodeContext], unknown>;
  encode?: BivariantCallback<[MarkdownEncodeContext], MarkdownEncodeResult>;
  nestedTags?: readonly string[];
  node?: string;
  priority?: number;
  style?: string;
  tag?: string;
  value?: unknown;
  wrap?: BivariantCallback<
    [MarkdownEncodeContext & Readonly<{ value: unknown }>],
    MarkdownMarkWrapper | MarkdownRefusal | undefined
  >;
}>;

export type TagContent = 'flow' | 'phrasing' | 'text' | 'void';

type NodeShapeProperty = MarkdownOwnedAttribute &
  Readonly<{
    /** Construction materializes this default when the attribute is absent. */
    materialized?: Readonly<{ value: unknown }>;
    required: boolean;
  }>;

export type NodeShape = Readonly<{
  content: TagContent;
  inline: boolean;
  owned: readonly NodeShapeProperty[];
  type: string;
}>;

export type CompiledMarkdownNodeMapping = Readonly<{
  /** Owned property key -> the attribute name it is written as. */
  aliases: ReadonlyMap<string, string>;
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>;
  mapping: ErasedMarkdownNodeMapping;
  owner: string;
  ownedPropertyKeys: ReadonlySet<string>;
  plugin: string;
  /** The element target's schema shape; `null` for marks. */
  resolveNode: ((state: SerializeMdContext['state']) => NodeShape) | null;
  targetKey: string | null;
  targetPlugin: string;
  targetType: string | null;
}>;

/** One decoder on a selector: a feature mapping or a built-in. */
export type MarkdownDecoder = Readonly<{
  decode: (
    node: UnistNode,
    marks: MarkdownMarks,
    options: DeserializeMdContext,
    previousSibling: RootContent | null
  ) => unknown;
  mark: boolean;
  owner: string;
  priority: number;
  targetKey: string | null;
}>;

/**
 * An element's Markdown output and the properties its encoder represents. The
 * caller reports unclaimed properties once, after composing the claims of
 * every owner that wrote the node, such as a list around an image.
 */
export type MarkdownEncoded = Readonly<{
  claimed: ReadonlySet<string>;
  nodes: readonly RootContent[];
  owner: string;
}>;

export type MarkdownEncoder = (
  node: Descendant,
  options: SerializeMdContext
) => MarkdownEncoded | 'declined' | undefined;

type MarkdownMarkWrapResult =
  | Readonly<{ kind: 'node'; node: RootContent }>
  | Readonly<{ kind: 'refused'; message: string; owner: string }>
  | Readonly<{ kind: 'unsafe'; message: string; nodeType: string }>
  | 'declined';

export type MarkdownMarkEncoder = (
  node: Descendant,
  options: SerializeMdContext
) => MarkdownMarkWrapResult;

export type MarkdownMarkAcceptance =
  | Readonly<{ kind: 'all' }>
  | Readonly<{ kind: 'exact'; value: unknown }>
  | Readonly<{ kind: 'nonEmptyString' }>;

/**
 * How a mark value is written. Standard containers wrap the encoded text,
 * `inlineCode` turns the innermost text into code, and `wrap` writes a tag.
 */
export type MarkdownMarkWriter = Readonly<{
  /** Acceptance shape used for equal-priority cross-owner conflict checks. */
  acceptance: MarkdownMarkAcceptance;
  /** Whether this writer represents the mark value. */
  accepts: (value: unknown) => boolean;
  /** Whether this writer can return `undefined` to fall through to lower priorities. */
  canDecline: boolean;
  kind: 'delete' | 'emphasis' | 'inlineCode' | 'strong' | 'wrap';
  owner: string;
  priority: number;
  wrap?: MarkdownMarkEncoder;
}>;

export type CompiledMarkdownMappings = Readonly<{
  /** Lazily resolves element types unwrapped to their children on clipboard Markdown copy. */
  getClipboardUnwrapTypes: () => ReadonlySet<string>;
  decodeByNode: ReadonlyMap<string, readonly MarkdownDecoder[]>;
  decodeByTag: ReadonlyMap<string, readonly MarkdownDecoder[]>;
  encodeByType: ReadonlyMap<string, readonly MarkdownEncoder[]>;
  /** Compiled property ID of `BaseListPlugin`'s `listType` property, if installed. */
  listTypePropertyId: string | null;
  /** Mark keys in writing order: standard containers first, then tag wrappers. */
  markOrder: readonly string[];
  /** Writers per mark key, in priority-descending order; the first that accepts and does not decline wins. */
  markWriters: ReadonlyMap<string, readonly MarkdownMarkWriter[]>;
  tags: MarkdownTagRegistry;
}>;

export type MarkdownConversionContext = Readonly<{
  isBlock: (node: Descendant) => boolean;
  isInline: (node: Descendant) => boolean;
  /** Whether tags are JSX, so an attribute may hold any value and none may be lost. */
  mdx: boolean;
  /** Identity of one conversion; derived contexts keep it, so per-operation caches hold. */
  operation: object;
  registry: PluginFormatRegistry;
}>;

/** Prepared Markdown deserialization context supplied to conversion rules. */
export type DeserializeMdContext = Readonly<
  Omit<MarkdownParsePolicy, 'limits'>
> &
  MarkdownConversionContext & {
    flowHtmlBlocks?: ReadonlySet<Html>;
    /** More source may follow, so a tag may still be closed at the end. */
    isUnfinished?: boolean;
    limits: MarkdownParseLimits;
    lossPolicy: 'allow' | 'reject';
    mappings: CompiledMarkdownMappings;
    /** Block components inside a line that holds other content as well. */
    misplacedTags?: ReadonlySet<UnistNode>;
    report: (diagnostic: MarkdownDiagnostic) => void;
    sourceLocation: (node: UnistNode) => MarkdownSourceLocation | undefined;
    state: MarkdownHostState;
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
    encodeScope?: MarkdownEncodeScope;
    enclosedMarks?: WeakMap<TextNode, ReadonlySet<string>>;
    lossPolicy: 'allow' | 'reject';
    mappings: CompiledMarkdownMappings;
    modelLocation: (node: Descendant) => MarkdownModelLocation | undefined;
    readRoots: Set<RootKey>;
    report: (diagnostic: MarkdownDiagnostic) => void;
    splitCrLeaves?: WeakSet<TextNode>;
    state: MarkdownHostState;
    textWire?: boolean;
  };

export type MdMark =
  | Delete
  | Emphasis
  | InlineCode
  | MdxJsxTextElement
  | Strong
  | MdText;
