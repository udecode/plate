import {
  type AnyPlugin,
  type Descendant,
  type Editor,
  type EditorDocumentRecords,
  EditorSchemaValidationError,
  type ElementNode,
  isElementNode,
  isTextNode,
  sameValue,
  type SchemaIdentityConfig,
  type TextNode,
} from '../../../core';

export { EditorSchemaValidationError };
export type { Descendant, Editor, ElementNode, SchemaIdentityConfig, TextNode };

export type MarkdownPluginReference =
  | AnyPlugin
  | readonly MarkdownPluginReference[];

export type Value = readonly Descendant[];
export type RootKey = string;

export type EditorDocumentValue<V extends Value = Value> = Readonly<{
  children: V;
  meta?: Readonly<Record<string, unknown>>;
  records?: EditorDocumentRecords;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

export type EditorJsonValue =
  | boolean
  | null
  | number
  | string
  | readonly EditorJsonValue[]
  | { readonly [key: string]: EditorJsonValue | undefined };

/** Validated inline or block fragment slice returned when parsing Markdown slices. */
export type ContentSlice<
  V extends readonly Descendant[] = readonly Descendant[],
> = Readonly<{
  content: V;
  openEnd: number;
  openStart: number;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

export const ContentSlice = {
  closed: <V extends readonly Descendant[]>(
    content: V,
    roots?: Readonly<Record<string, readonly Descendant[]>>
  ): ContentSlice<V> =>
    Object.freeze({
      content,
      openEnd: 0,
      openStart: 0,
      ...(roots ? { roots } : {}),
    }),
  create: <V extends readonly Descendant[]>(
    content: V,
    options?: Readonly<{
      openEnd?: number;
      openStart?: number;
      roots?: Readonly<Record<string, readonly Descendant[]>>;
    }>
  ): ContentSlice<V> =>
    Object.freeze({
      content,
      openEnd: options?.openEnd ?? 0,
      openStart: options?.openStart ?? 0,
      ...(options?.roots ? { roots: options.roots } : {}),
    }),
} as const;

export const createValidatedContentSlice = <V extends readonly Descendant[]>(
  content: V,
  optionsOrSchema?:
    | Readonly<{
        openEnd?: number;
        openStart?: number;
        roots?: Readonly<Record<string, readonly Descendant[]>>;
      }>
    | PluginFormatModelView
): ContentSlice<V> => {
  const options =
    optionsOrSchema &&
    typeof optionsOrSchema === 'object' &&
    !('assertDocument' in optionsOrSchema)
      ? optionsOrSchema
      : undefined;

  return ContentSlice.create(content, options);
};

export const deriveDocumentValue = <V extends Value = Value>(
  base: EditorDocumentValue,
  patch: Partial<EditorDocumentValue<V>>
): EditorDocumentValue<V> => ({
  ...base,
  ...patch,
  children: (patch.children ?? base.children) as V,
});

export const readNamedRootChildren = (
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  rootKey: RootKey
): readonly Descendant[] | undefined =>
  roots && Object.hasOwn(roots, rootKey) ? roots[rootKey] : undefined;

export const ElementApi = {
  isElement: (value: unknown): value is ElementNode => isElementNode(value),
  isElementType: (value: unknown, type: string): value is ElementNode =>
    isElementNode(value) && value.type === type,
} as const;

export const TextApi = {
  isText: (value: unknown): value is TextNode => isTextNode(value),
} as const;

export const NodeApi = {
  string: (node: Descendant): string => {
    if (isTextNode(node)) return node.text;
    if (isElementNode(node)) {
      return node.children.map((child) => NodeApi.string(child)).join('');
    }
    return '';
  },
} as const;

export const dequal = (a: unknown, b: unknown): boolean => sameValue(a, b);

export const failInvariant: (message: string) => never = (message) => {
  throw new Error(message);
};

export const isUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const PLUGINS = {
  audio: 'audio',
  backgroundColor: 'backgroundColor',
  blockquote: 'blockquote',
  board: 'board',
  bold: 'bold',
  callout: 'callout',
  code: 'code',
  codeBlock: 'codeBlock',
  codeLine: 'codeLine',
  color: 'color',
  column: 'column',
  columnGroup: 'columnGroup',
  database: 'database',
  date: 'date',
  details: 'details',
  detailsSummary: 'detailsSummary',
  equation: 'equation',
  field: 'field',
  file: 'file',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  footnote: 'footnote',
  footnoteDefinition: 'footnoteDefinition',
  heading: 'heading',
  highlight: 'highlight',
  horizontalRule: 'horizontalRule',
  image: 'image',
  indent: 'indent',
  inlineEquation: 'inlineEquation',
  italic: 'italic',
  kbd: 'kbd',
  link: 'link',
  list: 'list',
  markdown: 'markdown',
  mediaEmbed: 'mediaEmbed',
  mention: 'mention',
  paragraph: 'paragraph',
  reference: 'reference',
  script: 'script',
  strikethrough: 'strikethrough',
  table: 'table',
  tableCell: 'tableCell',
  tableRow: 'tableRow',
  textAlign: 'textAlign',
  toc: 'toc',
  underline: 'underline',
  video: 'video',
} as const;

export type PluginFormatRegistry = Readonly<{
  has: (plugin: unknown) => boolean;
  type: (plugin: unknown) => string | undefined;
}>;

export type SchemaPropertyValueSpec = Readonly<{
  default?: unknown;
  item?: SchemaPropertyValueSpec;
  kind: 'boolean' | 'enum' | 'json' | 'number' | 'set' | 'string';
  omitDefault?: boolean;
  required?: boolean;
  validate?: (value: unknown) => boolean;
  values?: readonly string[];
}>;

export type SchemaPropertyDescriptor = Readonly<{
  id: string;
  key: string;
  owner: string;
  placement: 'element' | 'text';
  role: 'mark' | 'metadata' | 'property';
  target: string;
  value?: SchemaPropertyValueSpec;
}>;

export type SchemaElementBehavior = Readonly<{
  inline: boolean;
  markableVoid?: boolean;
  object: boolean;
  plainText: boolean;
  readOnly: boolean;
  selectable: boolean;
  void: boolean;
}>;

export type SchemaElementDescriptor = Readonly<{
  behavior: SchemaElementBehavior;
  content?: Readonly<{ allowsText?: boolean; raw?: string }>;
  type: string;
}>;

export type SchemaRepairItem = Readonly<{
  code: string;
  impact: 'lossless' | 'lossy';
  inputs: ReadonlyArray<
    Readonly<{
      path: readonly number[];
      property?: string;
      root: RootKey;
    }>
  >;
  message: string;
  outputs: ReadonlyArray<
    Readonly<{
      path: readonly number[];
      property?: string;
      root: RootKey;
    }>
  >;
  owner: 'document' | 'grammar' | 'property' | 'representation';
}>;

export type PluginFormatModelView = Readonly<{
  allowsElementType: (parentType: string, childType: string) => boolean;
  assertDocument: (doc: EditorDocumentValue) => EditorDocumentValue;
  assertFragment: (nodes: readonly Descendant[]) => readonly Descendant[];
  createDefaultChild: (opts?: { at?: readonly number[] }) => ElementNode | null;
  element: (type: string) => SchemaElementDescriptor | null;
  fitDocument: (doc: EditorDocumentValue) => EditorDocumentValue;
  fitDocumentWithReport: (doc: EditorDocumentValue) => Readonly<{
    document: EditorDocumentValue;
    repairs: readonly SchemaRepairItem[];
  }>;
  getElementBehavior: (type: ElementNode | string) => SchemaElementBehavior;
  getElementContentRoots: (
    element: ElementNode
  ) => Readonly<Record<string, string>>;
  isBlock: (node: Descendant | string) => boolean;
  isInline: (node: Descendant | string) => boolean;
  isMarkableVoid: (node: ElementNode | string) => boolean;
  isObject: (node: ElementNode | string) => boolean;
  isVoid: (node: ElementNode | string) => boolean;
  property: (input: {
    key: string;
    placement: 'element' | 'text';
    type?: string;
  }) => SchemaPropertyDescriptor | null;
}>;

export type EditorCoreStateView = Readonly<{
  document: EditorDocumentValue;
  editor?: Editor;
  pluginsByKey: ReadonlyMap<string, unknown>;
  schema: PluginFormatModelView;
  userId?: string;
  value: () => EditorDocumentValue;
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

export type EditorSchemaRepairCode = string;

export type EditorSchemaValidationDiagnostic = Readonly<{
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

export type NormalizePluginState<T> = Readonly<T>;

type WorkspaceDocumentCodecParseResult =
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

type WorkspaceDocumentCodecSerializeResult =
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

export type WorkspaceDocumentCodec = Readonly<{
  parseWithSpans: (source: string) => WorkspaceDocumentCodecParseResult;
  serializeFresh: (
    document: EditorDocumentValue
  ) => WorkspaceDocumentCodecSerializeResult;
  serializePreservingSpans: (
    input: Readonly<{
      baseDoc: EditorDocumentValue;
      baseSpans: BlockIdSpanMap | readonly BlockSpanEntry[];
      baseText: string;
      nextDoc: EditorDocumentValue;
    }>
  ) => WorkspaceDocumentCodecSerializeResult;
}>;
