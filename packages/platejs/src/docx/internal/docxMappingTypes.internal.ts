import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  RootKey,
} from '../../core';

declare const docxEncodedFragment: unique symbol;

export type PluginReference = Readonly<{
  key?: string;
  name?: string;
}>;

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
  getElementBehavior: (type: ElementNode | string) => {
    readonly inline?: boolean;
    readonly object?: boolean;
    readonly void?: boolean;
  };
  getProperty?: (key: string) => unknown;
  getVocabulary?: (...args: any[]) => any;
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

/**
 * Opaque compiled DOCX fragment returned by `encodeBlocks` or `encodeInlines`.
 * Preserves source provenance for comment anchoring, authored review bindings,
 * and rendered named-root tracking.
 */
export type DocxEncodedFragment = Readonly<{
  readonly [docxEncodedFragment]: 'fragment';
}>;

/** Border styling for a table cell edge in the DOCX export IR. */
export type DocxBorder = Readonly<{
  color?: string;
  sizePt?: number;
  style?: 'dashed' | 'dotted' | 'double' | 'none' | 'single';
}>;

/** Paragraph tab stop in CSS pixels from the paragraph's leading content edge (`w:tabs/w:tab`). */
export type DocxTabStop = Readonly<{
  alignment: 'center' | 'left' | 'right';
  positionPx: number;
}>;

/** Paragraph-level properties produced by element-property DOCX mappings. */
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

/** Character-level marks produced by text-mark DOCX mappings or inline runs. */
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

/** Inline node in the DOCX export intermediate representation. */
export type DocxInline =
  | DocxEncodedFragment
  | Readonly<{
      kind: 'text';
      marks?: DocxRunMarks;
      placeholder?: 'equation' | 'toc' | true;
      text: string;
    }>
  | Readonly<{
      children: readonly DocxInline[];
      kind: 'link';
      url: string;
    }>
  | Readonly<{
      kind: 'inlineEquation';
      latex: string;
    }>
  | Readonly<{
      kind: 'lineBreak';
    }>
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
  | Readonly<{
      kind: 'footnoteReference';
      ref: string;
    }>
  | Readonly<{
      instruction: string;
      kind: 'wordField';
      text?: string;
    }>
  | Readonly<{
      kind: 'mention';
      label?: string;
      ref: string;
    }>;

/** Table cell in the DOCX export intermediate representation. */
export type DocxTableCell = Readonly<{
  backgroundColor?: string;
  borders?: Readonly<{
    bottom?: DocxBorder;
    left?: DocxBorder;
    right?: DocxBorder;
    top?: DocxBorder;
  }>;
  children: readonly DocxBlock[];
  colSpan?: number;
  header?: boolean;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
  widthPct?: number;
  widthPx?: number;
}>;

/** Table row in the DOCX export intermediate representation. */
export type DocxTableRow = Readonly<{
  cantSplit?: boolean;
  cells: readonly DocxTableCell[];
  header?: boolean;
  minHeightPx?: number;
}>;

/** Block node in the DOCX export intermediate representation. */
export type DocxBlock =
  | DocxEncodedFragment
  | Readonly<{
      align?: DocxBlockProps['align'];
      bookmark?: string;
      bookmarkAliases?: readonly string[];
      children: readonly DocxInline[];
      codeLanguage?: string;
      firstLineIndentPx?: number;
      indentEndPx?: number;
      indentPx?: number;
      isCodeBlock?: boolean;
      keepLines?: boolean;
      keepNext?: boolean;
      kind: 'paragraph';
      lineHeight?: number;
      namedBookmark?: string;
      pageBreakAfter?: boolean;
      pageBreakBefore?: boolean;
      spaceAfterPx?: number;
      spaceBeforePx?: number;
      style?:
        | 'Heading1'
        | 'Heading2'
        | 'Heading3'
        | 'Heading4'
        | 'Heading5'
        | 'Heading6'
        | 'Normal'
        | 'Quote';
      tabStops?: readonly DocxTabStop[];
      widowControl?: boolean;
    }>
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
  | Readonly<{
      kind: 'blockEquation';
      latex: string;
    }>
  | Readonly<{
      kind: 'horizontalRule';
    }>
  | Readonly<{
      kind: 'pageBreak';
    }>
  | Readonly<{
      children: readonly DocxBlock[];
      kind: 'blockquote';
    }>
  | Readonly<{
      children: readonly DocxBlock[];
      kind: 'group';
    }>
  | Readonly<{
      children: readonly DocxBlock[];
      kind: 'footnoteDefinition';
      ref: string;
    }>
  | Readonly<{
      captionCategory?: string;
      children: readonly DocxBlock[];
      kind: 'toc';
    }>;

type DocxImportListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
}>;

export type DocxImportListInfo = Readonly<{
  checked?: boolean;
  indent: number;
  listId: string;
  listLevels?: Readonly<Record<string, DocxImportListLevel>>;
  listRestart?: number;
  listStyle?: string;
  listType: 'bulleted' | 'numbered' | 'task';
}>;

export type DocxImportBlockProps = Readonly<{
  align?: DocxBlockProps['align'];
  bookmark?: string;
  firstLineIndentPx?: number;
  indentEndPx?: number;
  indentPx?: number;
  keepLines?: boolean;
  keepNext?: boolean;
  lineHeight?: number;
  list?: DocxImportListInfo;
  pageBreakAfter?: boolean;
  pageBreakBefore?: boolean;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
  tabStops?: readonly DocxTabStop[];
  widowControl?: boolean;
}>;

type DocxImportTableCell = Readonly<{
  backgroundColor?: string;
  borders?: DocxTableCell['borders'];
  children: readonly DocxImportBlock[];
  colSpan?: number;
  header?: boolean;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
}>;

type DocxImportTableRow = Readonly<{
  cantSplit?: boolean;
  cells: readonly DocxImportTableCell[];
  header?: boolean;
  minHeightPx?: number;
}>;

export type DocxImportInline =
  | Readonly<{
      kind: 'text';
      marks: DocxRunMarks;
      text: string;
    }>
  | Readonly<{
      children: readonly DocxImportInline[];
      kind: 'link';
      url: string;
    }>
  | Readonly<{
      kind: 'inlineEquation';
      latex: string;
    }>
  | Readonly<{
      kind: 'footnoteReference';
      ref: string;
    }>
  | Readonly<{
      checked: boolean;
      kind: 'checkbox';
    }>
  | Readonly<{
      instruction: string;
      kind: 'wordField';
      text: string;
    }>
  | Readonly<{
      kind: 'mention';
      label?: string;
      ref: string;
    }>;

export type DocxImportBlock =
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
      kind: 'horizontalRule';
    }>
  | Readonly<{
      columnWidthsPx?: readonly number[];
      kind: 'table';
      marginLeftPx?: number;
      rows: readonly DocxImportTableRow[];
    }>
  | Readonly<{
      kind: 'blockEquation';
      latex: string;
    }>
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

export type DocxDecodeContext<
  TKind extends DocxImportNodeKind = DocxImportNodeKind,
> = PluginFormatContext &
  Readonly<{
    decodeBlocks: (blocks: readonly DocxImportBlock[]) => Descendant[];
    decodeInlines: (inlines: readonly DocxImportInline[]) => Descendant[];
    node: Extract<DocxImportNode, { kind: TKind }>;
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
  }>;

export type DocxMarkDecodeContext<
  TMark extends keyof DocxRunMarks = keyof DocxRunMarks,
> = PluginFormatContext &
  Readonly<{
    marks: DocxRunMarks;
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
    value: DocxRunMarks[TMark];
  }>;

export type DocxPropertyDecodeContext<TKey extends string = string> =
  PluginFormatContext &
    Readonly<{
      key: TKey;
      props: DocxImportBlockProps;
      report: (diagnostic: DocxFormatDiagnosticInput) => void;
    }>;

export type DocxEncodeContext = PluginFormatContext &
  Omit<PluginFormatModelView, 'node'> &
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
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
  }>;

export type DocxMarkEncodeContext = PluginFormatContext &
  Readonly<{
    node: Record<string, unknown>;
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
    value: unknown;
  }>;

export type DocxPropertyEncodeContext<TKey extends string = string> =
  PluginFormatContext &
    Readonly<{
      key: TKey;
      node: ElementNode & Record<string, unknown>;
      report: (diagnostic: DocxFormatDiagnosticInput) => void;
      value: unknown;
    }>;
