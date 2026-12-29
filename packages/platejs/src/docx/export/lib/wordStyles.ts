import { parseCssColorToHex } from '../../internal/colors';
import { pointToHalfPt, pointToTwip } from '../../internal/units';
import { writeRunPr } from '../../internal/wordProperties';
import {
  escapeXmlAttr,
  RELATIONSHIPS_NAMESPACE,
  WORD_MAIN_NAMESPACE,
} from '../../internal/xmlTree';

/** Typography and color styling for exported DOCX text runs. */
export type DocxRunStyle = Readonly<{
  backgroundColor?: string;
  bold?: boolean;
  color?: string;
  fontFamily?: string;
  fontSizePt?: number;
  italic?: boolean;
  underline?: boolean;
}>;

/** Layout and typography styling for exported DOCX paragraphs. */
export type DocxParagraphStyle = Readonly<{
  align?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
  lineHeight?: number;
  marginBottomPt?: number;
  marginRightPt?: number;
  marginTopPt?: number;
  run?: DocxRunStyle;
  textIndentPt?: number;
}>;

/** Background and border colors for an exported DOCX callout variant. */
export type DocxCalloutVariantStyle = Readonly<{
  backgroundColor?: string;
  borderColor?: string;
}>;

/** Theme style overrides applied when generating DOCX output. */
export type DocxExportStyles = Readonly<{
  blockquote?: DocxParagraphStyle & Readonly<{ borderColor?: string }>;
  body?: DocxParagraphStyle;
  callout?: Readonly<{
    backgroundColor?: string;
    iconFontFamily?: string;
    iconFontSizePt?: number;
    variants?: Readonly<Record<string, DocxCalloutVariantStyle>>;
  }>;
  code?: DocxRunStyle;
  codeBlock?: DocxParagraphStyle &
    Readonly<{
      backgroundColor?: string;
      syntax?: Readonly<Record<string, DocxRunStyle>>;
    }>;
  headings?: Readonly<
    Partial<Record<1 | 2 | 3 | 4 | 5 | 6, DocxParagraphStyle>>
  >;
  highlight?: Readonly<{ backgroundColor?: string }>;
  hr?: Readonly<{
    borderColor?: string;
    marginBottomPt?: number;
    marginTopPt?: number;
  }>;
  keyboard?: DocxRunStyle;
  link?: DocxRunStyle;
  placeholder?: DocxRunStyle &
    Readonly<{ equation?: DocxRunStyle; toc?: DocxRunStyle }>;
  script?: Readonly<{ fontSizePt?: number }>;
  table?: Readonly<{
    borderColor?: string;
    cell?: DocxParagraphStyle;
    cellPaddingPt?: number;
    header?: DocxRunStyle & Readonly<{ backgroundColor?: string }>;
  }>;
  taskChecked?: DocxParagraphStyle;
}>;

export const DEFAULT_BODY_FONT = 'Times New Roman';
export const DEFAULT_BODY_FONT_SIZE_HALF_PT = 22;
export const DEFAULT_LANG = 'en-US';

export type StyleRun = Readonly<{
  backgroundColor?: string;
  color?: string;
  font?: string;
  fontSize?: number;
  italic?: boolean;
  strong?: boolean;
  underline?: boolean;
}>;

type StyleRunKey = keyof StyleRun;
const STYLE_RUN_KEYS: readonly StyleRunKey[] = [
  'backgroundColor',
  'color',
  'font',
  'fontSize',
  'italic',
  'strong',
  'underline',
];
const VALUE_KEYS = ['backgroundColor', 'color', 'font', 'fontSize'] as const;

export type RunSemantic = 'code' | 'codeKeyboard' | 'keyboard';
const SEMANTIC_STYLES: Readonly<
  Record<RunSemantic, Readonly<{ id: string; name: string }>>
> = {
  code: { id: 'HTMLCode', name: 'HTML Code' },
  codeKeyboard: { id: 'HTMLCodeKeyboard', name: 'HTML Code Keyboard' },
  keyboard: { id: 'HTMLKeyboard', name: 'HTML Keyboard' },
};

const QUOTED_FONT_RE = /(["'])((?:(?!\1)[^\\]|\\.)*)\1/;
const HEADING_BEFORE = [480, 360, 280, 240, 220, 200] as const;
const HEADING_SIZE = [48, 36, 28, 24, undefined, 20] as const;

export const parseFontFamily = (fontFamily: string) => {
  const fonts = fontFamily
    .split(',')
    .map((f) => {
      const t = f.trim();
      const q = t.match(QUOTED_FONT_RE)?.[2];
      return q === undefined ? t : q.replaceAll(/\\(.)/g, '$1');
    })
    .filter(Boolean);
  const first = fonts[0] ?? DEFAULT_BODY_FONT;
  return { fontName: first, genericFontName: fonts.at(-1) ?? first };
};

export const runStyleToStyleRun = (
  style: DocxRunStyle | undefined,
  registerFont?: (family: string) => string
): StyleRun => {
  if (!style) return {};
  const backgroundColor = parseCssColorToHex(style.backgroundColor);
  const color = parseCssColorToHex(style.color);
  const font = style.fontFamily
    ? registerFont
      ? registerFont(style.fontFamily)
      : parseFontFamily(style.fontFamily).fontName
    : undefined;
  const fontSize =
    typeof style.fontSizePt === 'number' &&
    Number.isFinite(style.fontSizePt) &&
    style.fontSizePt > 0
      ? pointToHalfPt(style.fontSizePt)
      : undefined;
  return {
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(color ? { color } : {}),
    ...(font ? { font } : {}),
    ...(fontSize !== undefined ? { fontSize } : {}),
    ...(style.italic !== undefined ? { italic: style.italic } : {}),
    ...(style.bold !== undefined ? { strong: style.bold } : {}),
    ...(style.underline !== undefined ? { underline: style.underline } : {}),
  };
};

const sameVal = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string'
    ? a.toUpperCase() === b.toUpperCase()
    : a === b;

const rPrXml = (run: StyleRun, grayHighlight = false, includeSzCs = false) => {
  const inner = writeRunPr({
    ...run,
    bold: run.strong,
    complexSize: includeSzCs ? run.fontSize : undefined,
    highlight: grayHighlight && !run.backgroundColor ? 'lightGray' : undefined,
  })
    .map((x) => x.xml)
    .join('');
  return inner ? `<w:rPr>${inner}</w:rPr>` : '<w:rPr/>';
};

type DerivedStyle = Readonly<{
  basedOn?: string;
  grayHighlight: boolean;
  id: string;
  name: string;
  run: StyleRun;
}>;

const charStyleXml = ({
  basedOn,
  grayHighlight,
  id,
  name,
  run,
}: DerivedStyle) =>
  `<w:style w:type="character" w:customStyle="1" w:styleId="${escapeXmlAttr(id)}"><w:name w:val="${escapeXmlAttr(name)}"/>` +
  `${basedOn ? `<w:basedOn w:val="${escapeXmlAttr(basedOn)}"/>` : ''}${rPrXml(run, grayHighlight)}</w:style>`;

const COMMENT_STYLES_XML =
  '<w:style w:styleId="CommentReference" w:type="character"><w:name w:val="annotation reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>' +
  '<w:style w:styleId="CommentText" w:type="paragraph"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/></w:style>';
const FOOTNOTE_STYLES_XML =
  '<w:style w:styleId="FootnoteReference" w:type="character"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>' +
  '<w:style w:styleId="FootnoteText" w:type="paragraph"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>';

export class WordStyles {
  private readonly codeRun: StyleRun;
  private readonly derived = new Map<string, DerivedStyle>();
  private readonly familySizes = new Map<string, number>(
    Object.values(SEMANTIC_STYLES).map(({ name }) => [name, 1])
  );
  private readonly headingRuns = new Map<1 | 2 | 3 | 4 | 5 | 6, StyleRun>();
  private readonly headingStyles: Partial<
    Record<1 | 2 | 3 | 4 | 5 | 6, DocxParagraphStyle>
  >;
  private readonly hyperlinkRun: StyleRun;
  private readonly keyboardRun: StyleRun;
  private readonly quoteBorderColor: string;
  private readonly quoteRun: StyleRun;
  private readonly quoteSpacing: Readonly<{ after?: number; before?: number }>;
  private readonly tableLooks = new Map<
    string,
    Readonly<{ headerBackgroundColor: string; id: string; name: string }>
  >();

  constructor(
    styles: DocxExportStyles | undefined,
    registerFont: (family: string) => string
  ) {
    this.codeRun = runStyleToStyleRun(styles?.code, registerFont);
    this.keyboardRun = runStyleToStyleRun(styles?.keyboard, registerFont);
    this.quoteRun = runStyleToStyleRun(styles?.blockquote?.run, registerFont);
    this.quoteBorderColor =
      parseCssColorToHex(styles?.blockquote?.borderColor) ?? 'CCCCCC';
    this.quoteSpacing = {
      after:
        styles?.blockquote?.marginBottomPt !== undefined &&
        styles.blockquote.marginBottomPt >= 0
          ? pointToTwip(styles.blockquote.marginBottomPt)
          : undefined,
      before:
        styles?.blockquote?.marginTopPt !== undefined &&
        styles.blockquote.marginTopPt >= 0
          ? pointToTwip(styles.blockquote.marginTopPt)
          : undefined,
    };
    const customLink = runStyleToStyleRun(styles?.link, registerFont);
    this.hyperlinkRun = {
      ...customLink,
      color: customLink.color ?? '0000FF',
      underline: customLink.underline ?? true,
    };
    this.headingStyles = styles?.headings ?? {};
    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      const defSz = HEADING_SIZE[level - 1];
      this.headingRuns.set(level, {
        ...(defSz !== undefined ? { fontSize: defSz } : {}),
        strong: true,
        ...runStyleToStyleRun(this.headingStyles[level]?.run, registerFont),
      });
    }
  }

  private semanticRun(s: RunSemantic): StyleRun {
    return s === 'codeKeyboard'
      ? { ...this.keyboardRun, ...this.codeRun }
      : s === 'code'
        ? this.codeRun
        : this.keyboardRun;
  }

  private paragraphRun(ps: string | undefined): StyleRun {
    if (ps === 'Quote') return this.quoteRun;
    const m = ps?.match(/^Heading([1-6])$/);
    return m
      ? (this.headingRuns.get(Number(m[1]) as 1 | 2 | 3 | 4 | 5 | 6) ?? {})
      : {};
  }

  runStyle({
    hyperlink,
    look,
    paragraphStyle,
    semantic,
  }: Readonly<{
    hyperlink: boolean;
    look: StyleRun;
    paragraphStyle: string | undefined;
    semantic: RunSemantic | undefined;
  }>): string | undefined {
    const paragraph = this.paragraphRun(paragraphStyle);
    const named = semantic ? this.semanticRun(semantic) : undefined;
    const base = named ?? (hyperlink ? this.hyperlinkRun : {});
    const chained: StyleRun = { ...paragraph, ...base };
    const remainder: { -readonly [K in StyleRunKey]?: StyleRun[K] } = {};
    for (const key of VALUE_KEYS) {
      const val = look[key];
      if (val !== undefined && !sameVal(val, chained[key])) {
        Object.assign(remainder, { [key]: val });
      }
    }
    const pStrong = paragraph.strong === true;
    const bStrong = base.strong === true;
    const cancelled = pStrong && bStrong;
    if (look.strong === true && !pStrong && !bStrong) remainder.strong = true;
    for (const flag of ['italic', 'underline'] as const) {
      if (
        look[flag] === true &&
        paragraph[flag] !== true &&
        base[flag] !== true
      ) {
        remainder[flag] = true;
      }
    }
    if (
      !cancelled &&
      Object.keys(remainder).length === 0 &&
      !(hyperlink && named)
    ) {
      return semantic
        ? SEMANTIC_STYLES[semantic].id
        : hyperlink
          ? 'Hyperlink'
          : undefined;
    }
    const family = semantic ? SEMANTIC_STYLES[semantic].name : 'Plate Look';
    const detached = Boolean(named && (hyperlink || cancelled));
    const basedOn = hyperlink
      ? 'Hyperlink'
      : semantic && !detached
        ? SEMANTIC_STYLES[semantic].id
        : undefined;
    const { strong: _s, ...unbold } = named ?? {};
    const run: StyleRun = detached
      ? { ...(cancelled ? unbold : named), ...remainder }
      : remainder;
    const key = JSON.stringify([
      family,
      basedOn,
      STYLE_RUN_KEYS.map((k) => run[k] ?? null),
    ]);
    let style = this.derived.get(key);
    if (!style) {
      const size = (this.familySizes.get(family) ?? 0) + 1;
      const name = size === 1 ? family : `${family} ${size}`;
      this.familySizes.set(family, size);
      style = {
        basedOn,
        grayHighlight: detached,
        id: name.replaceAll(' ', ''),
        name,
        run,
      };
      this.derived.set(key, style);
    }
    return style.id;
  }

  tableHeaderStyle(bg: string): string {
    const key = bg.toUpperCase();
    let style = this.tableLooks.get(key);
    if (!style) {
      const size = this.tableLooks.size + 1;
      const name = size === 1 ? 'Plate Look Table' : `Plate Look Table ${size}`;
      style = {
        headerBackgroundColor: key,
        id: name.replaceAll(' ', ''),
        name,
      };
      this.tableLooks.set(key, style);
    }
    return style.id;
  }

  buildStylesXml({
    bodyFont,
    bodyFontSizeHalfPt,
    bodyLineHeight,
    bodyMarginBottomPt,
    bodyMarginTopPt,
    includeCommentStyles = false,
    includeFootnoteStyles = false,
    lang = DEFAULT_LANG,
  }: Readonly<{
    bodyFont: string;
    bodyFontSizeHalfPt: number;
    bodyLineHeight?: number;
    bodyMarginBottomPt?: number;
    bodyMarginTopPt?: number;
    includeCommentStyles?: boolean;
    includeFootnoteStyles?: boolean;
    lang?: string;
  }>): string {
    const beforeAttr =
      typeof bodyMarginTopPt === 'number' &&
      Number.isFinite(bodyMarginTopPt) &&
      bodyMarginTopPt >= 0
        ? ` w:before="${pointToTwip(bodyMarginTopPt)}"`
        : '';
    const afterVal =
      typeof bodyMarginBottomPt === 'number' &&
      Number.isFinite(bodyMarginBottomPt) &&
      bodyMarginBottomPt >= 0
        ? pointToTwip(bodyMarginBottomPt)
        : 120;
    const lineAttrs =
      typeof bodyLineHeight === 'number' &&
      Number.isFinite(bodyLineHeight) &&
      bodyLineHeight > 0
        ? ` w:line="${Math.round(bodyLineHeight * 240)}" w:lineRule="auto"`
        : ' w:line="240" w:lineRule="atLeast"';
    const eLang = escapeXmlAttr(lang);
    const docDefaults =
      `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${escapeXmlAttr(bodyFont)}" w:cstheme="minorBidi" w:eastAsiaTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/>` +
      `<w:sz w:val="${bodyFontSizeHalfPt}"/><w:szCs w:val="${bodyFontSizeHalfPt}"/><w:lang w:bidi="ar-SA" w:eastAsia="${eLang}" w:val="${eLang}"/></w:rPr></w:rPrDefault>` +
      `<w:pPrDefault><w:pPr><w:spacing${beforeAttr} w:after="${afterVal}"${lineAttrs}/></w:pPr></w:pPrDefault></w:docDefaults>`;

    const headings = ([1, 2, 3, 4, 5, 6] as const)
      .map((lvl) => {
        const ov = this.headingStyles[lvl];
        const bef =
          ov?.marginTopPt !== undefined && ov.marginTopPt >= 0
            ? pointToTwip(ov.marginTopPt)
            : HEADING_BEFORE[lvl - 1];
        const aft =
          ov?.marginBottomPt !== undefined && ov.marginBottomPt >= 0
            ? pointToTwip(ov.marginBottomPt)
            : lvl === 1
              ? undefined
              : lvl <= 3
                ? 80
                : 40;
        return (
          `<w:style w:styleId="Heading${lvl}" w:type="paragraph"><w:name w:val="heading ${lvl}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/>` +
          `${lvl > 2 ? '<w:semiHidden/>' : ''}${lvl > 1 ? '<w:unhideWhenUsed/>' : ''}<w:qFormat/>` +
          `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${bef}"${aft !== undefined ? ` w:after="${aft}"` : ''}/><w:outlineLvl w:val="${lvl - 1}"/></w:pPr>` +
          `${rPrXml(this.headingRuns.get(lvl) ?? { strong: true }, false, true)}</w:style>`
        );
      })
      .join('');

    const qSp =
      this.quoteSpacing.before !== undefined ||
      this.quoteSpacing.after !== undefined
        ? `<w:spacing${this.quoteSpacing.before !== undefined ? ` w:before="${this.quoteSpacing.before}"` : ''}${this.quoteSpacing.after !== undefined ? ` w:after="${this.quoteSpacing.after}"` : ''}/>`
        : '';
    const quoteXml =
      `<w:style w:styleId="Quote" w:type="paragraph"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>` +
      `<w:pPr><w:pBdr><w:left w:color="${this.quoteBorderColor}" w:space="4" w:sz="18" w:val="single"/></w:pBdr>${qSp}<w:ind w:left="284"/></w:pPr>${rPrXml(this.quoteRun)}</w:style>`;
    const preXml =
      '<w:style w:styleId="HTMLPreformatted" w:type="paragraph"><w:name w:val="HTML Preformatted"/><w:basedOn w:val="Normal"/>' +
      '<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr></w:style>';
    const semXml = (['code', 'keyboard', 'codeKeyboard'] as const)
      .map((s) =>
        charStyleXml({
          ...SEMANTIC_STYLES[s],
          grayHighlight: true,
          run: this.semanticRun(s),
        })
      )
      .join('');
    const derivedXml = [...this.derived.values()].map(charStyleXml).join('');
    const tblXml = [...this.tableLooks.values()]
      .map(
        ({ headerBackgroundColor, id, name }) =>
          `<w:style w:customStyle="1" w:styleId="${escapeXmlAttr(id)}" w:type="table"><w:name w:val="${escapeXmlAttr(name)}"/>` +
          `<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:color="auto" w:fill="${headerBackgroundColor}" w:val="clear"/></w:tcPr></w:tblStylePr></w:style>`
      )
      .join('');

    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:r="${RELATIONSHIPS_NAMESPACE}" xmlns:w="${WORD_MAIN_NAMESPACE}">` +
      `${docDefaults}<w:style w:styleId="Hyperlink" w:type="character"><w:name w:val="Hyperlink"/>${rPrXml(this.hyperlinkRun)}</w:style>` +
      `${includeCommentStyles ? COMMENT_STYLES_XML : ''}${includeFootnoteStyles ? FOOTNOTE_STYLES_XML : ''}` +
      `${headings}${quoteXml}${preXml}${semXml}${derivedXml}${tblXml}</w:styles>`
    );
  }
}
