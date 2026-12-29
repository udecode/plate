import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  RootKey,
} from '../../core';

declare const docxEncodedFragment: unique symbol;

export type PluginReference = Readonly<{ key?: string; name?: string }>;
export type PluginFormatRegistry = Readonly<{
  has: (plugin: PluginReference | string) => boolean;
  type: (plugin: PluginReference | string) => string | undefined;
}>;
export type PluginFormatSchemaView = Readonly<{
  allowsElementType: (parentType: string, childType: string) => boolean;
  element: (type: string) => Readonly<{
    behavior?: Readonly<{
      inline?: boolean;
      markableVoid?: boolean;
      object?: boolean;
      void?: boolean;
    }>;
    structure?: Readonly<{ kind?: string; role?: string }>;
  }> | null;
  getElementBehavior: (
    type: ElementNode | string
  ) => Readonly<{ inline?: boolean; object?: boolean; void?: boolean }>;
  getProperty?: (key: string) => unknown;
  getVocabulary?: (...args: unknown[]) => unknown;
  property?: (key: string) => unknown;
}>;
export type PluginFormatContext = Readonly<{
  name: string;
  pluginState: Readonly<Record<string, unknown>>;
  registry: PluginFormatRegistry;
  schema: PluginFormatSchemaView;
}>;
export type PluginFormatModelView = Readonly<{
  document: DocumentValue;
  node: Descendant;
  parent: ElementNode | null;
  path: Path;
  previousSibling: Descendant | null;
  root: RootKey;
}>;
export type DocxEncodedFragment = Readonly<{
  readonly [docxEncodedFragment]: 'fragment';
}>;
export type DocxBorder = Readonly<{
  color?: string;
  sizePt?: number;
  style?: 'dashed' | 'dotted' | 'double' | 'none' | 'single';
}>;
export type DocxTabStop = Readonly<{
  alignment: 'center' | 'left' | 'right';
  positionPx: number;
}>;
export type DocxBlockProps = Readonly<{
  align?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
  bookmark?: string;
  firstLineIndentPx?: number;
  indentEndPx?: number;
  indentPx?: number;
  keepLines?: boolean;
  keepNext?: boolean;
  lineHeight?: number;
  pageBreakAfter?: boolean;
  pageBreakBefore?: boolean;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
  tabStops?: readonly DocxTabStop[];
  widowControl?: boolean;
}>;
export type DocxRunMarks = Readonly<{
  backgroundColor?: string;
  bold?: boolean;
  code?: boolean;
  color?: string;
  fontFamily?: string;
  fontSizePt?: number;
  highlight?: boolean;
  italic?: boolean;
  kbd?: boolean;
  script?: 'sub' | 'sup';
  strikethrough?: boolean;
  underline?: boolean;
}>;

type DocxCellBorders = Readonly<{
  bottom?: DocxBorder;
  left?: DocxBorder;
  right?: DocxBorder;
  top?: DocxBorder;
}>;

export type DocxInline =
  | DocxEncodedFragment
  | Readonly<{ children: readonly DocxInline[]; kind: 'link'; url: string }>
  | Readonly<{ kind: 'inlineEquation'; latex: string }>
  | Readonly<{ kind: 'footnoteReference'; ref: string }>
  | Readonly<{ kind: 'mention'; label?: string; ref: string }>
  | Readonly<{
      kind: 'text';
      marks?: DocxRunMarks;
      placeholder?: 'equation' | 'toc' | true;
      text: string;
    }>
  | Readonly<{ kind: 'lineBreak' }>
  | Readonly<{
      alt?: string;
      heightPx?: number;
      kind: 'inlineImage';
      url: string;
      widthPx?: number;
    }>
  | Readonly<{
      children: readonly DocxInline[];
      kind: 'inlineGroup';
      marks?: DocxRunMarks;
    }>
  | Readonly<{ instruction: string; kind: 'wordField'; text?: string }>;

export interface DocxTableCell<TBlock = DocxBlock> {
  readonly backgroundColor?: string;
  readonly borders?: DocxCellBorders;
  readonly children: readonly TBlock[];
  readonly colSpan?: number;
  readonly header?: boolean;
  readonly rowSpan?: number;
  readonly verticalAlign?: 'bottom' | 'center' | 'top';
  readonly widthPct?: number;
  readonly widthPx?: number;
}

export interface DocxTableRow<TBlock = DocxBlock> {
  readonly cantSplit?: boolean;
  readonly cells: ReadonlyArray<DocxTableCell<TBlock>>;
  readonly header?: boolean;
  readonly minHeightPx?: number;
}

export type DocxBlock =
  | DocxEncodedFragment
  | Readonly<{ kind: 'blockEquation'; latex: string }>
  | Readonly<{ kind: 'horizontalRule' }>
  | Readonly<{ kind: 'pageBreak' }>
  | Readonly<{
      children: readonly DocxBlock[];
      kind: 'footnoteDefinition';
      ref: string;
    }>
  | Readonly<{
      captionCategory?: string;
      children: readonly DocxBlock[];
      kind: 'toc';
    }>
  | (DocxBlockProps &
      Readonly<{
        bookmarkAliases?: readonly string[];
        children: readonly DocxInline[];
        codeLanguage?: string;
        isCodeBlock?: boolean;
        kind: 'paragraph';
        namedBookmark?: string;
        style?:
          | 'Heading1'
          | 'Heading2'
          | 'Heading3'
          | 'Heading4'
          | 'Heading5'
          | 'Heading6'
          | 'Normal'
          | 'Quote';
      }>)
  | Readonly<{
      backgroundColor?: string;
      children: readonly DocxBlock[];
      icon?: string;
      kind: 'callout';
      variant?: string;
    }>
  | Readonly<{
      borders?: 'default' | 'none';
      columnWidthsPx?: readonly number[];
      kind: 'table';
      marginLeftPx?: number;
      rows: readonly DocxTableRow[];
    }>
  | Readonly<{
      alt?: string;
      caption?: readonly DocxInline[];
      heightPx?: number;
      kind: 'blockImage';
      url: string;
      widthPx?: number;
    }>
  | Readonly<{ children: readonly DocxBlock[]; kind: 'blockquote' }>
  | Readonly<{ children: readonly DocxBlock[]; kind: 'group' }>;

export type DocxImportListInfo = Readonly<{
  checked?: boolean;
  indent: number;
  listId: string;
  listLevels?: Readonly<
    Record<
      string,
      Readonly<{ label?: string; restartAfter?: number; start?: number }>
    >
  >;
  listRestart?: number;
  listStyle?: string;
  listType: 'bulleted' | 'numbered' | 'task';
}>;

export type DocxImportBlockProps = DocxBlockProps &
  Readonly<{ list?: DocxImportListInfo }>;

export type DocxImportInline =
  | Readonly<{
      children: readonly DocxImportInline[];
      kind: 'link';
      url: string;
    }>
  | Readonly<{ kind: 'inlineEquation'; latex: string }>
  | Readonly<{ kind: 'footnoteReference'; ref: string }>
  | Readonly<{ kind: 'mention'; label?: string; ref: string }>
  | Readonly<{ kind: 'text'; marks: DocxRunMarks; text: string }>
  | Readonly<{ checked: boolean; kind: 'checkbox' }>
  | Readonly<{ instruction: string; kind: 'wordField'; text: string }>;

export type DocxImportBlock =
  | Readonly<{ kind: 'blockEquation'; latex: string }>
  | Readonly<{ kind: 'horizontalRule' }>
  | Readonly<{ kind: 'pageBreak' }>
  | Readonly<{
      children: readonly DocxImportBlock[];
      kind: 'footnoteDefinition';
      ref: string;
    }>
  | Readonly<{
      captionCategory?: string;
      children: readonly DocxImportBlock[];
      kind: 'toc';
    }>
  | Readonly<{
      children: readonly DocxImportInline[];
      kind: 'paragraph';
      props?: DocxImportBlockProps;
    }>
  | Readonly<{
      children: readonly DocxImportInline[];
      kind: 'heading';
      level: 1 | 2 | 3 | 4 | 5 | 6;
      props?: DocxImportBlockProps;
    }>
  | Readonly<{
      children: readonly DocxImportBlock[];
      kind: 'blockquote';
      props?: DocxImportBlockProps;
    }>
  | Readonly<{
      columnWidthsPx?: readonly number[];
      kind: 'table';
      marginLeftPx?: number;
      rows: ReadonlyArray<DocxTableRow<DocxImportBlock>>;
    }>
  | Readonly<{
      alt?: string;
      heightPx?: number;
      kind: 'blockImage';
      props?: DocxImportBlockProps;
      url: string;
      widthPx?: number;
    }>
  | Readonly<{
      children: readonly DocxImportInline[];
      kind: 'codeBlock';
      props?: DocxImportBlockProps;
    }>;

type DocxImportNode = DocxImportBlock | DocxImportInline;
export type DocxImportNodeKind = DocxImportNode['kind'];

export type DocxFormatDiagnosticInput = Readonly<{
  action?: 'dropped' | 'replaced' | 'unwrapped';
  code:
    | 'lossy-content'
    | 'property-dropped'
    | 'resource-omitted'
    | 'unsupported-content';
  feature?: string;
  impact?: 'lossless' | 'lossy';
  message: string;
}>;

type ReportField = Readonly<{
  report: (diagnostic: DocxFormatDiagnosticInput) => void;
}>;

export type DocxDecodeContext<
  TKind extends DocxImportNodeKind = DocxImportNodeKind,
> = PluginFormatContext &
  ReportField &
  Readonly<{
    decodeBlocks: (blocks: readonly DocxImportBlock[]) => Descendant[];
    decodeInlines: (inlines: readonly DocxImportInline[]) => Descendant[];
    node: Extract<DocxImportNode, { kind: TKind }>;
  }>;

export type DocxMarkDecodeContext<
  TMark extends keyof DocxRunMarks = keyof DocxRunMarks,
> = PluginFormatContext &
  ReportField &
  Readonly<{ marks: DocxRunMarks; value: DocxRunMarks[TMark] }>;

export type DocxPropertyDecodeContext<TKey extends string = string> =
  PluginFormatContext &
    ReportField &
    Readonly<{ key: TKey; props: DocxImportBlockProps }>;

export type DocxEncodeContext = PluginFormatContext &
  Omit<PluginFormatModelView, 'node'> &
  ReportField &
  Readonly<{
    contentRoot: (slot: string) => readonly Descendant[];
    encodeBlocks: (
      children?: readonly Descendant[]
    ) => readonly DocxEncodedFragment[];
    encodeInlines: (
      children?: readonly Descendant[]
    ) => readonly DocxEncodedFragment[];
    key: (node?: Descendant) => string | undefined;
    node: ElementNode & Record<string, unknown>;
    readPlugin: (
      plugin?: PluginReference
    ) => Readonly<Record<string, unknown>> | undefined;
  }>;

export type DocxMarkEncodeContext = PluginFormatContext &
  ReportField &
  Readonly<{ node: Record<string, unknown>; value: unknown }>;

export type DocxPropertyEncodeContext<TKey extends string = string> =
  PluginFormatContext &
    ReportField &
    Readonly<{
      key: TKey;
      node: ElementNode & Record<string, unknown>;
      value: unknown;
    }>;
