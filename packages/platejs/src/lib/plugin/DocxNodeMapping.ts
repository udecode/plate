import type { Descendant } from '../../facade';
import type {
  AnyBasePluginDefinition,
  PluginDefinitionWitness,
  PluginReference,
} from './PluginDefinition';
import type {
  PluginFormatContext,
  PluginFormatModelView,
} from './PluginFormatContext';
import type {
  PluginFormatElementPropertyKey,
  PluginFormatHasElement,
  PluginFormatHasTextProperty,
  PluginFormatNode,
  PluginFormatTextValue,
} from './pluginNodeTypes';

declare const docxEncodedFragment: unique symbol;

type IsUnion<T, TWhole = T> = T extends TWhole
  ? [TWhole] extends [T]
    ? false
    : true
  : never;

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
  /** Border color (CSS hex, rgb/rgba, hsl/hsla, or named color). */
  color?: string;
  /** Border width in points (`pt`). */
  sizePt?: number;
  /** Word border line style. */
  style?: 'dashed' | 'dotted' | 'double' | 'none' | 'single';
}>;

/** Paragraph tab stop in CSS pixels from the paragraph's leading content edge (`w:tabs/w:tab`). */
export type DocxTabStop = Readonly<{
  alignment: 'center' | 'left' | 'right';
  positionPx: number;
}>;

/** Paragraph-level properties produced by element-property DOCX mappings. */
export type DocxBlockProps = Readonly<{
  /** Horizontal paragraph alignment. */
  align?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
  /** User-authored Word `CT_Bookmark` slug (`/^[A-Za-z][A-Za-z0-9_]{0,39}$/`, excluding `bookmark_\d+`). */
  bookmark?: string;
  /** First-line (positive, `w:firstLine`) or hanging (negative, `w:hanging`) indentation in CSS pixels (`px`). */
  firstLineIndentPx?: number;
  /** Paragraph right/end indentation in CSS pixels (`px`). */
  indentEndPx?: number;
  /** Paragraph left/start indentation in CSS pixels (`px`). */
  indentPx?: number;
  /** Keep all lines of this paragraph together on one page (`w:keepLines`). */
  keepLines?: boolean;
  /** Keep this paragraph on the same page as the following paragraph (`w:keepNext`). */
  keepNext?: boolean;
  /** Paragraph line-height multiplier (for example `1.5`). */
  lineHeight?: number;
  /** Force a page break immediately before this paragraph (`w:pageBreakBefore`). */
  pageBreakBefore?: boolean;
  /** Vertical spacing after the paragraph in CSS pixels (`px`, `w:spacing/@w:after`). */
  spaceAfterPx?: number;
  /** Vertical spacing before the paragraph in CSS pixels (`px`, `w:spacing/@w:before`). */
  spaceBeforePx?: number;
  /** Custom paragraph tab stops (`w:tabs`), sorted by position. */
  tabStops?: readonly DocxTabStop[];
  /** Control widow/orphan lines (`w:widowControl`; `false` emits `w:val="0"`). */
  widowControl?: boolean;
}>;

/** Character-level marks produced by text-mark DOCX mappings or inline runs. */
export type DocxRunMarks = Readonly<{
  /** Background shading color (CSS hex, rgb/rgba, hsl/hsla, or named color). */
  backgroundColor?: string;
  /** Render the run bold. */
  bold?: boolean;
  /** Apply inline code styling (`HTMLCode`). */
  code?: boolean;
  /** Foreground text color (CSS hex, rgb/rgba, hsl/hsla, or named color). */
  color?: string;
  /** Font family name. */
  fontFamily?: string;
  /** Font size in typographic points (`pt`). */
  fontSizePt?: number;
  /** Highlight shading mark. */
  highlight?: boolean;
  /** Render the run italic. */
  italic?: boolean;
  /** Apply inline keyboard styling (`HTMLKeyboard`). */
  kbd?: boolean;
  /** Subscript or superscript vertical alignment. */
  script?: 'sub' | 'sup';
  /** Single strikethrough. */
  strikethrough?: boolean;
  /** Single underline. */
  underline?: boolean;
}>;

/** Inline node in the DOCX export intermediate representation. */
export type DocxInline =
  | DocxEncodedFragment
  | Readonly<{
      /** Inline text content. */
      text: string;
      kind: 'text';
      /** Optional run formatting marks for this text run. */
      marks?: DocxRunMarks;
      /** Mark this run as placeholder text (styled by `styles.placeholder`). */
      placeholder?: 'equation' | 'toc' | true;
    }>
  | Readonly<{
      /** Encoded inline children inside the hyperlink. */
      children: readonly DocxInline[];
      kind: 'link';
      /** Destination URL or `#bookmark` anchor. */
      url: string;
    }>
  | Readonly<{
      kind: 'inlineEquation';
      /** LaTeX source expression rendered to OMML. */
      latex: string;
    }>
  | Readonly<{
      kind: 'lineBreak';
    }>
  | Readonly<{
      /** Accessible image description. */
      alt?: string;
      /** Rendered image height in CSS pixels (`px`). */
      heightPx?: number;
      kind: 'inlineImage';
      /** Source image URL or data URL. */
      url: string;
      /** Rendered image width in CSS pixels (`px`). */
      widthPx?: number;
    }>
  | Readonly<{
      /** Inline children that inherit `marks`. */
      children: readonly DocxInline[];
      kind: 'inlineGroup';
      /** Run marks merged onto descendant runs. */
      marks?: DocxRunMarks;
    }>
  | Readonly<{
      kind: 'footnoteReference';
      /** Footnote reference identifier matching a `footnoteDefinition`. */
      ref: string;
    }>
  | Readonly<{
      /** Passive Word dynamic field instruction (for example `'PAGE'`, `'NUMPAGES'`, `'REF Clause1'`, `'MERGEFIELD Name'`, `'DATE'`, `'SEQ Figure'`). */
      instruction: string;
      kind: 'wordField';
      /** Cached display text shown inside the field result. */
      text?: string;
    }>
  | Readonly<{
      kind: 'mention';
      /** Display label rendered after `@` when present. */
      label?: string;
      /** Stable mention target identifier (user ID, email, or entity ref). */
      ref: string;
    }>;

/** Table cell in the DOCX export intermediate representation. */
export type DocxTableCell = Readonly<{
  /** Optional cell background fill color. */
  backgroundColor?: string;
  /** Optional per-edge border overrides. */
  borders?: Readonly<{
    bottom?: DocxBorder;
    left?: DocxBorder;
    right?: DocxBorder;
    top?: DocxBorder;
  }>;
  /** Block content inside the cell. */
  children: readonly DocxBlock[];
  /** Number of grid columns spanned by this cell. */
  colSpan?: number;
  /** Whether this cell is a header cell (`th`). */
  header?: boolean;
  /** Number of grid rows spanned by this cell. */
  rowSpan?: number;
  /** Vertical alignment inside the cell. */
  verticalAlign?: 'bottom' | 'center' | 'top';
  /** Explicit cell width as a percentage of table width (`0`-`100`). */
  widthPct?: number;
  /** Explicit cell width in CSS pixels (`px`). */
  widthPx?: number;
}>;

/** Table row in the DOCX export intermediate representation. */
export type DocxTableRow = Readonly<{
  /** Cells in this row (may be empty for rows fully covered by vertical spans). */
  cells: readonly DocxTableCell[];
  /** Whether every cell in this row repeats as a table header row. */
  header?: boolean;
  /** Minimum row height in CSS pixels (`px`). */
  minHeightPx?: number;
}>;

/** Block node in the DOCX export intermediate representation. */
export type DocxBlock =
  | DocxEncodedFragment
  | Readonly<{
      /** Horizontal paragraph alignment override. */
      align?: DocxBlockProps['align'];
      /** Optional opaque Word bookmark key mapped to `bookmark_<id>`. */
      bookmark?: string;
      /** Additional anchor aliases (such as `heading-<id>`) resolving to this paragraph's opaque bookmark. */
      bookmarkAliases?: readonly string[];
      /** Inline content of the paragraph. */
      children: readonly DocxInline[];
      /** Optional language identifier when `isCodeBlock` is true. */
      codeLanguage?: string;
      /** First-line (positive, `w:firstLine`) or hanging (negative, `w:hanging`) indentation in CSS pixels (`px`). */
      firstLineIndentPx?: number;
      /** Right/end indentation in CSS pixels (`px`). */
      indentEndPx?: number;
      /** Left/start indentation in CSS pixels (`px`). */
      indentPx?: number;
      /** Mark this paragraph as part of a fenced code block. */
      isCodeBlock?: boolean;
      /** Keep all lines of this paragraph together on one page (`w:keepLines`). */
      keepLines?: boolean;
      /** Keep this paragraph on the same page as the following paragraph (`w:keepNext`). */
      keepNext?: boolean;
      kind: 'paragraph';
      /** Line-height multiplier override. */
      lineHeight?: number;
      /** Preserved user-authored Word `CT_Bookmark` slug (`/^[A-Za-z][A-Za-z0-9_]{0,39}$/`). */
      namedBookmark?: string;
      /** Force a page break immediately before this paragraph (`w:pageBreakBefore`). */
      pageBreakBefore?: boolean;
      /** Preserve leading, trailing, and repeated spaces on runs. */
      preserveWhitespace?: boolean;
      /** Vertical spacing after the paragraph in CSS pixels (`px`, `w:spacing/@w:after`). */
      spaceAfterPx?: number;
      /** Vertical spacing before the paragraph in CSS pixels (`px`, `w:spacing/@w:before`). */
      spaceBeforePx?: number;
      /** Word built-in paragraph style name. */
      style?:
        | 'Heading1'
        | 'Heading2'
        | 'Heading3'
        | 'Heading4'
        | 'Heading5'
        | 'Heading6'
        | 'Normal'
        | 'Quote';
      /** Custom paragraph tab stops (`w:tabs`), sorted by position. */
      tabStops?: readonly DocxTabStop[];
      /** Control widow/orphan lines (`w:widowControl`; `false` emits `w:val="0"`). */
      widowControl?: boolean;
    }>
  | Readonly<{
      /** Callout shading color override. */
      backgroundColor?: string;
      /** Block content inside the callout body cell. */
      children: readonly DocxBlock[];
      /** Optional callout icon glyph (for example `'💡'`). */
      icon?: string;
      kind: 'callout';
      /** Optional semantic callout variant token (for example `'note'`, `'tip'`, `'warning'`, `'caution'`). */
      variant?: string;
    }>
  | Readonly<{
      /** Table border mode (`'default'` draws grid borders; `'none'` draws none). */
      borders?: 'default' | 'none';
      /** Column widths in CSS pixels (`px`). */
      columnWidthsPx?: readonly number[];
      kind: 'table';
      /** Left table offset in CSS pixels (`px`). */
      marginLeftPx?: number;
      /** Table rows in document order. */
      rows: readonly DocxTableRow[];
    }>
  | Readonly<{
      /** Accessible image description. */
      alt?: string;
      /** Optional caption rendered below the image. */
      caption?: readonly DocxInline[];
      /** Rendered image height in CSS pixels (`px`). */
      heightPx?: number;
      kind: 'blockImage';
      /** Source image URL or data URL. */
      url: string;
      /** Rendered image width in CSS pixels (`px`). */
      widthPx?: number;
    }>
  | Readonly<{
      kind: 'blockEquation';
      /** LaTeX source expression rendered to a block OMML equation. */
      latex: string;
    }>
  | Readonly<{
      kind: 'horizontalRule';
    }>
  | Readonly<{
      kind: 'pageBreak';
    }>
  | Readonly<{
      /** Blocks inside the blockquote container. */
      children: readonly DocxBlock[];
      kind: 'blockquote';
    }>
  | Readonly<{
      /** Grouped child blocks emitted sequentially. */
      children: readonly DocxBlock[];
      kind: 'group';
    }>
  | Readonly<{
      /** Blocks inside the Word footnote body (`word/footnotes.xml`). */
      children: readonly DocxBlock[];
      kind: 'footnoteDefinition';
      /** Footnote identifier referenced by `footnoteReference` inlines. */
      ref: string;
    }>
  | Readonly<{
      /** Optional Word `TOC \c "<Category>"` caption sequence label for a Table of Captions. */
      captionCategory?: string;
      /** Cached heading links or placeholder blocks inside a Word table of contents control. */
      children: readonly DocxBlock[];
      kind: 'toc';
    }>;

/** List level rules extracted from `word/numbering.xml` for DOCX import. */
export type DocxImportListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
}>;

/** List membership metadata extracted from a Word paragraph for DOCX import. */
export type DocxImportListInfo = Readonly<{
  checked?: boolean;
  indent: number;
  listId: string;
  listLevels?: Readonly<Record<string, DocxImportListLevel>>;
  listRestart?: number;
  listStyle?: string;
  listType: 'bulleted' | 'numbered' | 'task';
}>;

/** Block-level formatting and list properties read from WordprocessingML. */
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
  pageBreakBefore?: boolean;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
  tabStops?: readonly DocxTabStop[];
  widowControl?: boolean;
}>;

/** Table cell in the DOCX import intermediate representation. */
export type DocxImportTableCell = Readonly<{
  /** Optional cell background fill color (hex `#rrggbb`). */
  backgroundColor?: string;
  /** Optional per-edge border styling decoded from `w:tcBorders` or non-default `w:tblBorders`. */
  borders?: DocxTableCell['borders'];
  children: readonly DocxImportBlock[];
  colSpan?: number;
  header?: boolean;
  rowSpan?: number;
  /** Optional vertical alignment decoded from `w:vAlign`. */
  verticalAlign?: 'bottom' | 'center' | 'top';
}>;

/** Table row in the DOCX import intermediate representation. */
export type DocxImportTableRow = Readonly<{
  cells: readonly DocxImportTableCell[];
  header?: boolean;
  /** Minimum row height in CSS pixels (`px`) decoded from `w:trHeight`. */
  minHeightPx?: number;
}>;

/** Inline node in the DOCX import intermediate representation. */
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
      /** Passive Word dynamic field instruction decoded from `w:fldSimple` or `w:fldChar`. */
      instruction: string;
      kind: 'wordField';
      /** Cached display text decoded from the field result. */
      text: string;
    }>
  | Readonly<{
      kind: 'mention';
      /** Display label decoded from `@label` when present. */
      label?: string;
      /** Stable mention target identifier decoded from the Word mention tag or `mailto:` anchor. */
      ref: string;
    }>;

/** Block node in the DOCX import intermediate representation. */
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
      /** Column widths in CSS pixels (`px`) decoded from `w:tblGrid`. */
      columnWidthsPx?: readonly number[];
      kind: 'table';
      /** Positive left table offset in CSS pixels (`px`) decoded from `w:tblInd`. */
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
      /** Optional Word `TOC \c "<Category>"` caption sequence label decoded from a Table of Captions. */
      captionCategory?: string;
      /** Fallback blocks decoded from the Word TOC entries when no TOC plugin claims this node. */
      children: readonly DocxImportBlock[];
      kind: 'toc';
    }>
  | Readonly<{
      /** Accessible image description read from `wp:docPr` / `pic:cNvPr` / VML `alt`. */
      alt?: string;
      /** Rendered image height in CSS pixels (`px`). */
      heightPx?: number;
      kind: 'blockImage';
      /** Paragraph-level properties carried on the image block (such as list membership or alignment). */
      props?: DocxImportBlockProps;
      /** Verified raster data URL (`data:image/...;base64,...`). */
      url: string;
      /** Rendered image width in CSS pixels (`px`). */
      widthPx?: number;
    }>
  | Readonly<{
      /** Plain-text inline children of an `HTMLPreformatted` code block paragraph. */
      children: readonly DocxImportInline[];
      kind: 'codeBlock';
      /** Paragraph-level properties carried on the code block. */
      props?: DocxImportBlockProps;
    }>;

/** Any block or inline node in the DOCX import intermediate representation. */
export type DocxImportNode = DocxImportBlock | DocxImportInline;

/** Discriminant tag of a DOCX import intermediate representation node. */
export type DocxImportNodeKind = DocxImportNode['kind'];

/** Context passed to an element plugin's `formats.docx.decode` callback. */
export type DocxDecodeContext<
  D extends AnyBasePluginDefinition = AnyBasePluginDefinition,
  TKind extends DocxImportNodeKind = DocxImportNodeKind,
> = PluginFormatContext<D> &
  Readonly<{
    /** Decode nested Word blocks into Plate descendants. */
    decodeBlocks: (blocks: readonly DocxImportBlock[]) => Descendant[];
    /** Decode nested Word inlines into Plate descendants. */
    decodeInlines: (inlines: readonly DocxImportInline[]) => Descendant[];
    /** Parsed Word IR node matched by `node`. */
    node: Extract<DocxImportNode, { kind: TKind }>;
    /** Report an import diagnostic attributed to this node. */
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
  }>;

/** Context passed to a mark plugin's `formats.docx.decode` callback. */
export type DocxMarkDecodeContext<
  D extends AnyBasePluginDefinition = AnyBasePluginDefinition,
  TMark extends keyof DocxRunMarks = keyof DocxRunMarks,
> = PluginFormatContext<D> &
  Readonly<{
    /** Full resolved run marks for the current Word run. */
    marks: DocxRunMarks;
    /** Report an import diagnostic attributed to this run mark. */
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
    /** Value of the matched mark key from `marks`. */
    value: DocxRunMarks[TMark];
  }>;

/** Context passed to an element-property plugin's `formats.docx.decode` callback. */
export type DocxPropertyDecodeContext<
  D extends AnyBasePluginDefinition = AnyBasePluginDefinition,
  TKey extends string = string,
> = PluginFormatContext<D> &
  Readonly<{
    /** Property key being decoded. */
    key: TKey;
    /** Resolved block properties for the current Word block. */
    props: DocxImportBlockProps;
    /** Report an import diagnostic attributed to this block property. */
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
  }>;

/** Diagnostic payload a `formats.docx` encoder may emit for the current node. */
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

/** Context passed to an element plugin's `formats.docx.encode` callback. */
export type DocxEncodeContext<
  D extends AnyBasePluginDefinition = AnyBasePluginDefinition,
> = PluginFormatContext<D> &
  Omit<PluginFormatModelView, 'node'> &
  Readonly<{
    /**
     * Read the descendants of a named content root owned by this element slot.
     * Passing them to `encodeBlocks` or `encodeInlines` records the root as
     * rendered and tracks provenance.
     */
    contentRoot: (slot: string) => readonly Descendant[];
    /** Compile child descendants into opaque block fragments. */
    encodeBlocks: (
      children?: readonly Descendant[]
    ) => readonly DocxEncodedFragment[];
    /** Compile child descendants into opaque inline fragments. */
    encodeInlines: (
      children?: readonly Descendant[]
    ) => readonly DocxEncodedFragment[];
    /**
     * Stable node key in the current story's projected view (or deterministic
     * story position key in detached exports). Defaults to the current node.
     */
    key: (node?: Descendant) => string | undefined;
    /** Element node narrowed to this plugin's schema contribution. */
    node: PluginFormatNode<D>;
    /**
     * Read an installed plugin's projected `read` methods on a live editor's
     * story view, or pass no argument for this plugin's own `read` API.
     * Returns `undefined` during detached `exportDocx(document, options)` calls
     * because detached exports compile plugins without activating them.
     */
    readPlugin: <T extends PluginReference = never>(
      plugin?: T
    ) => [T] extends [never]
      ? D extends Readonly<{ read: infer TRead extends object }>
        ? TRead | undefined
        : Readonly<Record<string, unknown>> | undefined
      : T extends PluginDefinitionWitness<infer TD>
        ? TD extends Readonly<{ read: infer TRead extends object }>
          ? TRead | undefined
          : undefined
        : Readonly<Record<string, unknown>> | undefined;
    /** Report an export diagnostic attributed to this node. */
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
  }>;

/** Context passed to a mark plugin's `formats.docx.encode` callback. */
export type DocxMarkEncodeContext<
  D extends AnyBasePluginDefinition = AnyBasePluginDefinition,
> = PluginFormatContext<D> &
  Readonly<{
    /** Text leaf node narrowed to this plugin's schema contribution. */
    node: PluginFormatNode<D>;
    /** Report an export diagnostic attributed to this text leaf. */
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
    /** Present mark value read from the text leaf. */
    value: PluginFormatTextValue<D>;
  }>;

/** Context passed to an element-property plugin's `formats.docx.encode` callback. */
export type DocxPropertyEncodeContext<
  D extends AnyBasePluginDefinition = AnyBasePluginDefinition,
  TKey extends string = string,
> = PluginFormatContext<D> &
  Readonly<{
    /** Property key being encoded. */
    key: TKey;
    /** Element node narrowed to this plugin's schema contribution. */
    node: PluginFormatNode<D>;
    /** Report an export diagnostic attributed to this element. */
    report: (diagnostic: DocxFormatDiagnosticInput) => void;
    /** Present property value on `node`. */
    value: unknown;
  }>;

type DocxElementEncodeResult =
  | DocxBlock
  | DocxInline
  | readonly DocxBlock[]
  | readonly DocxInline[]
  | null;

type DocxElementDecodeResult =
  | Descendant
  | readonly Descendant[]
  | null
  | undefined;

type DocxElementDecodeClause<D extends AnyBasePluginDefinition> = {
  [K in DocxImportNodeKind]: Readonly<{
    /** Decode a matched Word IR node into Plate node(s), or `undefined` to fall back. */
    decode: (context: DocxDecodeContext<D, K>) => DocxElementDecodeResult;
    /** Word IR node kind matched by `decode`. */
    node: K;
  }>;
}[DocxImportNodeKind];

type DocxElementNodeMapping<D extends AnyBasePluginDefinition> =
  | Readonly<{
      /**
       * What Word keeps and drops of each element, such as "Word keeps each
       * field answer and drops its name and settings." It is the warning's
       * message.
       */
      dropped: string;
      encode?: never;
      property?: never;
      /** The text Word export writes in place of `node`. */
      text: (context: Readonly<{ node: PluginFormatNode<D> }>) => string;
    }>
  | (Readonly<{
      dropped?: never;
      /** Encode `node` into DOCX intermediate representation nodes, or `null` to omit. */
      encode: (context: DocxEncodeContext<D>) => DocxElementEncodeResult;
      property?: never;
      text?: never;
    }> &
      (DocxElementDecodeClause<D> | Readonly<{ decode?: never; node?: never }>))
  | (Readonly<{
      dropped?: never;
      encode?: never;
      property?: never;
      text?: never;
    }> &
      DocxElementDecodeClause<D>);

type DocxMarkDecodeClause<D extends AnyBasePluginDefinition> = {
  [K in keyof DocxRunMarks]: Readonly<{
    /** Decode a resolved Word run mark into this plugin's text property value. */
    decode: (
      context: DocxMarkDecodeContext<D, K>
    ) => PluginFormatTextValue<D> | undefined;
    /** Word run mark key claimed by `decode`. */
    mark: K;
  }>;
}[keyof DocxRunMarks];

type DocxMarkNodeMapping<D extends AnyBasePluginDefinition> =
  | Readonly<{
      /** Warning message reported when this mark is omitted on export. */
      dropped: string;
      encode?: never;
      property?: never;
      text?: never;
    }>
  | (Readonly<{
      dropped?: never;
      /** Encode this text mark's value into Word run marks, or `null` to skip. */
      encode: (context: DocxMarkEncodeContext<D>) => DocxRunMarks | null;
      property?: never;
      text?: never;
    }> &
      (DocxMarkDecodeClause<D> | Readonly<{ decode?: never; mark?: never }>))
  | (Readonly<{
      dropped?: never;
      encode?: never;
      property?: never;
      text?: never;
    }> &
      DocxMarkDecodeClause<D>);

type DocxPropertyDecodeCallback<
  D extends AnyBasePluginDefinition,
  TKey extends string,
> = (context: DocxPropertyDecodeContext<D, TKey>) => unknown;

type DocxPropertyNodeMapping<
  D extends AnyBasePluginDefinition,
  TKey extends string,
  TOptional extends boolean,
> = TOptional extends true
  ?
      | Readonly<{
          /** Warning message reported when an element property is omitted on export. */
          dropped: string;
          encode?: never;
          /** Optional element property key to scan (defaults to the plugin's primary property key). */
          property?: TKey;
          text?: never;
        }>
      | Readonly<{
          /** Decode this element property from resolved Word block properties. */
          decode?: DocxPropertyDecodeCallback<D, TKey>;
          dropped?: never;
          /** Encode this element property into Word paragraph properties, or `null` to skip. */
          encode: (
            context: DocxPropertyEncodeContext<D, TKey>
          ) => DocxBlockProps | null;
          /** Optional element property key to encode (defaults to the plugin's primary property key). */
          property?: TKey;
          text?: never;
        }>
      | Readonly<{
          /** Decode this element property from resolved Word block properties. */
          decode: DocxPropertyDecodeCallback<D, TKey>;
          dropped?: never;
          encode?: never;
          /** Optional element property key to decode (defaults to the plugin's primary property key). */
          property?: TKey;
          text?: never;
        }>
  :
      | Readonly<{
          /** Warning message reported when an element property is omitted on export. */
          dropped: string;
          encode?: never;
          /** Element property key to scan when the plugin owns multiple properties without a primary key. */
          property: TKey;
          text?: never;
        }>
      | Readonly<{
          /** Decode this element property from resolved Word block properties. */
          decode?: DocxPropertyDecodeCallback<D, TKey>;
          dropped?: never;
          /** Encode this element property into Word paragraph properties, or `null` to skip. */
          encode: (
            context: DocxPropertyEncodeContext<D, TKey>
          ) => DocxBlockProps | null;
          /** Element property key to encode when the plugin owns multiple properties without a primary key. */
          property: TKey;
          text?: never;
        }>
      | Readonly<{
          /** Decode this element property from resolved Word block properties. */
          decode: DocxPropertyDecodeCallback<D, TKey>;
          dropped?: never;
          encode?: never;
          /** Element property key to decode when the plugin owns multiple properties without a primary key. */
          property: TKey;
          text?: never;
        }>;

/**
 * How Word export handles an element, text mark, or element property.
 * Plugins either provide `encode` to emit structured DOCX IR nodes/marks/props,
 * or `dropped` (plus `text` for elements) to declare a deliberate fallback.
 */
export type DocxNodeMapping<D extends AnyBasePluginDefinition> =
  string extends D['name']
    ?
        | DocxElementNodeMapping<D>
        | DocxMarkNodeMapping<D>
        | DocxPropertyNodeMapping<D, string, true>
    : PluginFormatHasElement<D> extends true
      ? DocxElementNodeMapping<D>
      : PluginFormatHasTextProperty<D> extends true
        ? [PluginFormatElementPropertyKey<D>] extends [never]
          ? DocxMarkNodeMapping<D>
          :
              | DocxMarkNodeMapping<D>
              | DocxPropertyNodeMapping<
                  D,
                  PluginFormatElementPropertyKey<D>,
                  false
                >
        : [PluginFormatElementPropertyKey<D>] extends [never]
          ? never
          : DocxPropertyNodeMapping<
              D,
              PluginFormatElementPropertyKey<D>,
              IsUnion<PluginFormatElementPropertyKey<D>> extends false
                ? true
                : D['name'] extends PluginFormatElementPropertyKey<D>
                  ? true
                  : false
            >;

/**
 * One DOCX mapping, or a non-empty tuple of DOCX mappings for plugins that own
 * multiple element properties (or both a mark and an element property).
 */
export type DocxNodeMappingInput<D extends AnyBasePluginDefinition> =
  string extends D['name']
    ?
        | DocxNodeMapping<D>
        | readonly [DocxNodeMapping<D>, ...Array<DocxNodeMapping<D>>]
    : PluginFormatHasElement<D> extends true
      ? DocxNodeMapping<D>
      : [PluginFormatElementPropertyKey<D>] extends [never]
        ? DocxNodeMapping<D>
        : PluginFormatHasTextProperty<D> extends true
          ?
              | DocxNodeMapping<D>
              | readonly [DocxNodeMapping<D>, ...Array<DocxNodeMapping<D>>]
          : IsUnion<PluginFormatElementPropertyKey<D>> extends true
            ?
                | DocxNodeMapping<D>
                | readonly [DocxNodeMapping<D>, ...Array<DocxNodeMapping<D>>]
            : DocxNodeMapping<D>;
