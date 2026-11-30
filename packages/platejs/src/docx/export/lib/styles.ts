/**
 * Character-level visual styling for Word runs in `DocxExportStyles`.
 * All color values accept CSS hex, rgb/rgba, hsl/hsla, or standard CSS named colors.
 */
export type DocxRunStyle = Readonly<{
  /** Background shading color behind the run text. */
  backgroundColor?: string;
  /** Render the run bold. */
  bold?: boolean;
  /** Foreground text color. */
  color?: string;
  /** Font family name written to Word `w:rFonts`. */
  fontFamily?: string;
  /** Font size in typographic points (`pt`). */
  fontSizePt?: number;
  /** Render the run italic. */
  italic?: boolean;
  /** Render the run with a single underline. */
  underline?: boolean;
}>;

/**
 * Paragraph-level visual styling for Word paragraphs in `DocxExportStyles`.
 */
export type DocxParagraphStyle = Readonly<{
  /** Horizontal alignment (`left`, `center`, `right`, `justify`, `start`, `end`). */
  align?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
  /** Line-height multiplier (for example `1.5`). */
  lineHeight?: number;
  /** Spacing after the paragraph in points (`pt`). */
  marginBottomPt?: number;
  /** Right/end paragraph indentation in points (`pt`). */
  marginRightPt?: number;
  /** Spacing before the paragraph in points (`pt`). */
  marginTopPt?: number;
  /** Default run style applied to text inside the paragraph. */
  run?: DocxRunStyle;
  /** First-line paragraph indentation in points (`pt`). */
  textIndentPt?: number;
}>;

/** Per-variant visual styling for callout blocks in `DocxExportStyles`. */
export type DocxCalloutVariantStyle = Readonly<{
  /** Shading fill color for callout cells when the callout omits `backgroundColor`. */
  backgroundColor?: string;
  /** Left accent border color for the callout block. */
  borderColor?: string;
}>;

/**
 * Optional visual style preset passed to `exportDocx`.
 * When omitted, `exportDocx` emits neutral Word defaults without loading app CSS.
 */
export type DocxExportStyles = Readonly<{
  /** Styling for blockquote paragraphs, including left border color. */
  blockquote?: DocxParagraphStyle &
    Readonly<{
      /** Left accent border color for blockquotes. */
      borderColor?: string;
    }>;
  /** Default styling for body paragraphs and runs (`Normal` style). */
  body?: DocxParagraphStyle;
  /** Styling for callout blocks rendered as borderless tables. */
  callout?: Readonly<{
    /** Default shading color when a callout element omits `backgroundColor` and has no matching variant style. */
    backgroundColor?: string;
    /** Font family for the callout icon cell. */
    iconFontFamily?: string;
    /** Font size in points (`pt`) for the callout icon cell. */
    iconFontSizePt?: number;
    /** Optional per-variant shading and left accent border overrides keyed by `callout.variant`. */
    variants?: Readonly<Record<string, DocxCalloutVariantStyle>>;
  }>;
  /** Styling for inline code runs (`HTMLCode` character style). */
  code?: DocxRunStyle;
  /** Styling for fenced code blocks and optional syntax-highlight tokens. */
  codeBlock?: DocxParagraphStyle &
    Readonly<{
      /** Shading fill color behind code block paragraphs. */
      backgroundColor?: string;
      /**
       * Per-token run styles keyed by highlight class names emitted by
       * `BaseCodeHighlightPlugin` (single tokens like `keyword` or dot-joined
       * compound tokens like `title.function_`).
       */
      syntax?: Readonly<Record<string, DocxRunStyle>>;
    }>;
  /** Per-level heading paragraph styles (`1` through `6`). */
  headings?: Readonly<
    Partial<Record<1 | 2 | 3 | 4 | 5 | 6, DocxParagraphStyle>>
  >;
  /** Background color used for the `highlight` text mark. */
  highlight?: Readonly<{
    /** Shading fill color for highlighted runs. */
    backgroundColor?: string;
  }>;
  /** Styling for horizontal rule paragraphs. */
  hr?: Readonly<{
    /** Bottom rule border color. */
    borderColor?: string;
    /** Spacing below the horizontal rule in points (`pt`). */
    marginBottomPt?: number;
    /** Spacing above the horizontal rule in points (`pt`). */
    marginTopPt?: number;
  }>;
  /** Styling for inline keyboard runs (`HTMLKeyboard` character style). */
  keyboard?: DocxRunStyle;
  /** Styling for hyperlink runs (`Hyperlink` character style). */
  link?: DocxRunStyle;
  /** Styling for fallback placeholder text (such as empty TOC or equation placeholders). */
  placeholder?: DocxRunStyle &
    Readonly<{
      /** Override style for equation fallback placeholders. */
      equation?: DocxRunStyle;
      /** Override style for table-of-contents fallback placeholders. */
      toc?: DocxRunStyle;
    }>;
  /** Styling for subscript and superscript runs. */
  script?: Readonly<{
    /** Font size in points (`pt`) for subscript and superscript runs. */
    fontSizePt?: number;
  }>;
  /** Styling for tables, header cells, and cell borders/padding. */
  table?: Readonly<{
    /** Border color for table grid borders. */
    borderColor?: string;
    /** Default paragraph style inside table cells. */
    cell?: DocxParagraphStyle;
    /** Inner cell padding in points (`pt`). */
    cellPaddingPt?: number;
    /** Run and shading style for table header cells (`th`). */
    header?: DocxRunStyle &
      Readonly<{
        /** Shading fill color for table header cells. */
        backgroundColor?: string;
      }>;
  }>;
  /** Styling applied to checked task list items. */
  taskChecked?: DocxParagraphStyle;
}>;
