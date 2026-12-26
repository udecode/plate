import type { Pluggable } from 'unified';

import type {
  Descendant,
  PluginFormatRegistry,
  RootKey,
  TextNode,
} from '../../../core';
import type {
  Delete,
  Emphasis,
  Html,
  InlineCode,
  MdxJsxTextElement,
  RootContent,
  Strong,
  Text as MdText,
  UnistNode,
} from '../mdast';
import type {
  EditorDocumentValue,
  MarkdownDiagnostic,
  MarkdownModelLocation,
  MarkdownParseLimits,
  MarkdownParsePolicy,
  MarkdownSerializePolicy,
  MarkdownSourceLocation,
} from '../types';
import type { MarkdownHostState } from './markdownHost';
import type { CompiledMarkdownMappings } from './markdownMappings';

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
    flowHtmlBlocks?: ReadonlySet<Html>;
    limits: MarkdownParseLimits;
    lossPolicy: 'allow' | 'reject';
    mappings: CompiledMarkdownMappings;
    onRootChildren?: (children: readonly RootContent[]) => void;
    onSyntaxNodes?: (count: number) => void;
    onTopLevelBlockSpan?: (
      slateNodes: readonly Descendant[],
      mdastNode: RootContent
    ) => void;
    previousRootSibling?: RootContent | null;
    remarkPlugins: Pluggable[];
    report: (diagnostic: MarkdownDiagnostic) => void;
    sourceLocation: (node: UnistNode) => MarkdownSourceLocation | undefined;
    state: MarkdownHostState;
    suppressEndTagRepair?: boolean;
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
    remarkPlugins: Pluggable[];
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
