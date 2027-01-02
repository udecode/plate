import { parseCssColorToHex, relativeLuminance } from './colors';
import type { DocxBlockProps, DocxRunMarks } from './docxCodec';
import { DocxPackageError } from './docxPackage';
import { parseOptionalXml } from './packageParts';
import {
  normalizeWatermarkConfig,
  type PageWatermarkConfig,
} from './pageLayout';
import type { DocxComment, DocxImportLimits } from './types';
import { pointToHalfPt, pointToTwip } from './units';
import {
  type PartialParagraphFormat,
  type PartialRunFormat,
  readParagraphPr,
  readRunPr,
  writeRunPr,
} from './wordProperties';
import {
  escapeXmlAttr,
  isToggleDisabled,
  isWordElement,
  RELATIONSHIPS_NAMESPACE,
  WORD_MAIN_NAMESPACE,
  wordAttr,
  wordChild,
  wordValue,
  xmlChildElements,
  type XmlDocument,
  type XmlElement,
  xmlElements,
  xmlGetAttribute,
  XMLNS_NAMESPACE,
} from './xmlTree';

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

export type RunSemantic = 'code' | 'codeKeyboard' | 'keyboard';
export type CommentMetadata = Omit<DocxComment, 'body' | 'target'>;

type WordStyleSemantic =
  | { kind: 'blockquote' }
  | { kind: 'code' }
  | { kind: 'code-kbd' }
  | { kind: 'codeBlock' }
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { kind: 'hyperlink' }
  | { kind: 'kbd' }
  | { kind: 'normal' }
  | { kind: 'presentation-look' };

type RawStyle = Readonly<{
  basedOn?: string;
  id: string;
  isDefault: boolean;
  name?: string;
  nameHasValPrefixNamespace: boolean;
  pPr?: XmlElement;
  rPr?: XmlElement;
  semantic?: WordStyleSemantic;
  type: 'character' | 'numbering' | 'paragraph' | 'table';
}>;

type WordDroppedFeature =
  | 'alignment'
  | 'background-color'
  | 'bold'
  | 'border-style'
  | 'caps'
  | 'character-spacing'
  | 'code'
  | 'double-strike'
  | 'font-family'
  | 'font-size'
  | 'highlight'
  | 'indent'
  | 'italic'
  | 'kbd'
  | 'line-height'
  | 'small-caps'
  | 'strikethrough'
  | 'subscript'
  | 'superscript'
  | 'text-color'
  | 'underline';

export type ResolvedParagraphStyle = Readonly<{
  align?: DocxBlockProps['align'];
  dropped: readonly WordDroppedFeature[];
  firstLineIndentPx?: number;
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  indentEndPx?: number;
  indentPx?: number;
  isBlockquote: boolean;
  isCodeBlock: boolean;
  lineHeight?: number;
  paragraphStyleId?: string;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
  styleRunFormat: PartialRunFormat;
}>;

type ResolvedRunStyle = Readonly<{
  dropped: readonly WordDroppedFeature[];
  hidden: boolean;
  marks: DocxRunMarks;
}>;

export type WordStyleIndex = Readonly<{
  isPresentationTableStyle: (styleId: string | undefined) => boolean;
  resolveParagraph: (
    pPr: XmlElement | undefined,
    isListItem: boolean
  ) => ResolvedParagraphStyle;
  resolveRun: (
    rPr: XmlElement | undefined,
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    containerBackgroundHex?: string
  ) => ResolvedRunStyle;
}>;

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
const VALUE_KEYS = ['backgroundColor', 'color', 'font', 'fontSize'] as const;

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
  private readonly familySizes = new Map<string, number>([
    ...Object.values(SEMANTIC_STYLES).map(
      ({ name }) => [name, 1] as readonly [string, number]
    ),
    ['Hyperlink', 1],
  ]);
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
    const remainder: { -readonly [K in keyof StyleRun]?: StyleRun[K] } = {};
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
      if (look[flag] === true && chained[flag] !== true) remainder[flag] = true;
    }
    if (Object.keys(remainder).length === 0 && !cancelled) {
      return semantic
        ? SEMANTIC_STYLES[semantic].id
        : hyperlink
          ? 'Hyperlink'
          : undefined;
    }
    const family = semantic
      ? SEMANTIC_STYLES[semantic]
      : hyperlink
        ? { id: 'Hyperlink', name: 'Hyperlink' }
        : { id: 'EditorLook', name: 'Editor Look' };
    const baseWithoutStrong: StyleRun = cancelled
      ? Object.fromEntries(Object.entries(base).filter(([k]) => k !== 'strong'))
      : base;
    const run: StyleRun = cancelled
      ? { ...baseWithoutStrong, ...remainder }
      : remainder;
    const basedOn = semantic
      ? cancelled
        ? undefined
        : SEMANTIC_STYLES[semantic].id
      : hyperlink && !cancelled
        ? 'Hyperlink'
        : undefined;
    const grayHighlight = cancelled && semantic !== undefined;
    const cacheKey = JSON.stringify([family.id, basedOn, grayHighlight, run]);
    const existing = this.derived.get(cacheKey);
    if (existing) return existing.id;
    const nextIdx = (this.familySizes.get(family.name) ?? 0) + 1;
    this.familySizes.set(family.name, nextIdx);
    const id = nextIdx === 1 ? family.id : `${family.id}${nextIdx}`;
    const name = nextIdx === 1 ? family.name : `${family.name} ${nextIdx}`;
    this.derived.set(cacheKey, { basedOn, grayHighlight, id, name, run });
    return id;
  }

  tableHeaderStyle(headerBgHex: string): string {
    const key = headerBgHex.toUpperCase();
    const existing = this.tableLooks.get(key);
    if (existing) return existing.id;
    const idx = this.tableLooks.size + 1;
    const entry = {
      headerBackgroundColor: key,
      id: idx === 1 ? 'EditorLookTable' : `EditorLookTable${idx}`,
      name: idx === 1 ? 'Editor Look Table' : `Editor Look Table ${idx}`,
    };
    this.tableLooks.set(key, entry);
    return entry.id;
  }

  buildStylesXml(
    options: Readonly<{
      bodyFont: string;
      bodyFontSizeHalfPt: number;
      bodyLineHeight?: number;
      bodyMarginBottomPt?: number;
      bodyMarginTopPt?: number;
      includeCommentStyles?: boolean;
      includeFootnoteStyles?: boolean;
      lang: string;
    }>
  ): string {
    const {
      bodyFont,
      bodyFontSizeHalfPt,
      bodyLineHeight,
      bodyMarginBottomPt,
      bodyMarginTopPt,
      includeCommentStyles,
      includeFootnoteStyles,
      lang,
    } = options;
    const f = escapeXmlAttr(bodyFont);
    const l = escapeXmlAttr(lang);
    const spLine =
      bodyLineHeight !== undefined && bodyLineHeight > 0
        ? Math.round(bodyLineHeight * 240)
        : 276;
    const spAfter =
      bodyMarginBottomPt !== undefined && bodyMarginBottomPt >= 0
        ? pointToTwip(bodyMarginBottomPt)
        : 160;
    const spBefore =
      bodyMarginTopPt !== undefined && bodyMarginTopPt >= 0
        ? ` w:before="${pointToTwip(bodyMarginTopPt)}"`
        : '';
    const parts: string[] = [
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="${WORD_MAIN_NAMESPACE}" xmlns:r="${RELATIONSHIPS_NAMESPACE}">`,
      `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:cs="${f}" w:eastAsia="${f}"/><w:sz w:val="${bodyFontSizeHalfPt}"/><w:szCs w:val="${bodyFontSizeHalfPt}"/><w:lang w:val="${l}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing${spBefore} w:after="${spAfter}" w:line="${spLine}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`,
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>',
      '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/></w:style>',
      `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/>${rPrXml(this.hyperlinkRun)}</w:style>`,
    ];
    for (const [sem, meta] of Object.entries(SEMANTIC_STYLES) as Array<
      [RunSemantic, { id: string; name: string }]
    >) {
      parts.push(
        charStyleXml({
          basedOn: 'DefaultParagraphFont',
          grayHighlight: true,
          id: meta.id,
          name: meta.name,
          run: this.semanticRun(sem),
        })
      );
    }
    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      const hs = this.headingStyles[level];
      const before =
        hs?.marginTopPt !== undefined
          ? pointToTwip(hs.marginTopPt)
          : HEADING_BEFORE[level - 1];
      const after =
        hs?.marginBottomPt !== undefined ? pointToTwip(hs.marginBottomPt) : 120;
      const run = this.headingRuns.get(level) ?? { strong: true };
      parts.push(
        `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>` +
          `<w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="${after}"/><w:outlineLvl w:val="${level - 1}"/></w:pPr>` +
          `${rPrXml(run, false, true)}</w:style>`
      );
    }
    parts.push(
      `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/>` +
        `<w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="${this.quoteBorderColor}"/></w:pBdr>${
          this.quoteSpacing.before !== undefined ||
          this.quoteSpacing.after !== undefined
            ? `<w:spacing${this.quoteSpacing.before !== undefined ? ` w:before="${this.quoteSpacing.before}"` : ''}${this.quoteSpacing.after !== undefined ? ` w:after="${this.quoteSpacing.after}"` : ''}/>`
            : ''
        }<w:ind w:left="720"/></w:pPr>${rPrXml(this.quoteRun)}</w:style>`,
      '<w:style w:type="paragraph" w:styleId="HTMLPreformatted"><w:name w:val="HTML Preformatted"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>'
    );
    if (includeCommentStyles) parts.push(COMMENT_STYLES_XML);
    if (includeFootnoteStyles) parts.push(FOOTNOTE_STYLES_XML);
    for (const d of this.derived.values()) parts.push(charStyleXml(d));
    for (const t of this.tableLooks.values()) {
      parts.push(
        `<w:style w:type="table" w:customStyle="1" w:styleId="${escapeXmlAttr(t.id)}"><w:name w:val="${escapeXmlAttr(t.name)}"/>` +
          `<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${escapeXmlAttr(t.headerBackgroundColor)}"/></w:tcPr></w:tblStylePr></w:style>`
      );
    }
    parts.push('</w:styles>');
    return parts.join('');
  }
}

const PRE_RULES: ReadonlyArray<
  readonly [RegExp, RegExp, WordStyleSemantic, boolean?]
> = [
  [
    /^(?:Editor|Plate) Look(?: \d+)?$/i,
    /^(?:Editor|Plate)Look\d*$/i,
    { kind: 'presentation-look' },
  ],
  [
    /^HTML Code Keyboard(?: \d+)?$/i,
    /^HTMLCodeKeyboard\d*$/i,
    { kind: 'code-kbd' },
    true,
  ],
  [/^HTML Code(?: \d+)?$/i, /^HTMLCode\d*$/i, { kind: 'code' }, true],
  [/^HTML Keyboard(?: \d+)?$/i, /^HTMLKeyboard\d*$/i, { kind: 'kbd' }, true],
  [/^Hyperlink(?: \d+)?$/i, /^Hyperlink(?: \d+)?$/i, { kind: 'hyperlink' }],
];
const POST_RULES: ReadonlyArray<readonly [RegExp, RegExp, WordStyleSemantic]> =
  [
    [
      /^(?:block text|intense quote|quote)$/i,
      /^(?:BlockText|IntenseQuote|Quote)$/,
      { kind: 'blockquote' },
    ],
    [/^html preformatted$/i, /^HTMLPreformatted$/, { kind: 'codeBlock' }],
  ];
const NORMAL_NAMES = new Set([
  'default paragraph font',
  'footnote reference',
  'footnote text',
  'normal',
  'normal (web)',
]);
const NORMAL_IDS = new Set([
  'DefaultParagraphFont',
  'FootnoteReference',
  'FootnoteText',
  'Normal',
]);
const TOGGLE_RUN_KEYS = [
  'bold',
  'caps',
  'doubleStrike',
  'italic',
  'smallCaps',
  'strikethrough',
] as const;
const BOOL_MARKS = ['bold', 'italic', 'strikethrough', 'code', 'kbd'] as const;
const DROPPED_FLAGS: ReadonlyArray<
  readonly [keyof PartialRunFormat, WordDroppedFeature]
> = [
  ['doubleStrike', 'double-strike'],
  ['caps', 'caps'],
  ['smallCaps', 'small-caps'],
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
  ['characterSpacing', 'character-spacing'],
];
const toggleFlag = (el: XmlElement | undefined): boolean | undefined =>
  el ? !isToggleDisabled(wordAttr(el, 'val')) : undefined;

const classifyStyle = (
  id: string,
  name: string | undefined,
  pPr: XmlElement | undefined,
  hasValPrefix: boolean,
  type: RawStyle['type'] = 'paragraph'
): WordStyleSemantic | undefined => {
  const norm = name?.trim();
  const match = (nRe: RegExp, iRe: RegExp) =>
    norm ? nRe.test(norm) : iRe.test(id);
  if (type === 'table') {
    return match(
      /^(?:Editor|Plate) Look Table(?: \d+)?$/i,
      /^(?:Editor|Plate)LookTable\d*$/i
    )
      ? { kind: 'presentation-look' }
      : undefined;
  }
  for (const [nRe, iRe, sem, noVal] of PRE_RULES) {
    if (noVal && hasValPrefix) continue;
    if (match(nRe, iRe)) return sem;
  }
  const hm = norm
    ? /^heading\s*([1-6])$/i.exec(norm)
    : /^Heading([1-6])$/i.exec(id);
  if (hm) {
    return { kind: 'heading', level: Number(hm[1]) as 1 | 2 | 3 | 4 | 5 | 6 };
  }
  const outline = wordValue(pPr, 'outlineLvl');
  if (outline !== undefined) {
    const lvl = Number(outline) + 1;
    if (Number.isInteger(lvl) && lvl >= 1 && lvl <= 6) {
      return { kind: 'heading', level: lvl as 1 | 2 | 3 | 4 | 5 | 6 };
    }
  }
  for (const [nRe, iRe, sem] of POST_RULES) if (match(nRe, iRe)) return sem;
  if ((norm && NORMAL_NAMES.has(norm.toLowerCase())) || NORMAL_IDS.has(id)) {
    return { kind: 'normal' };
  }
  return undefined;
};

const mergeRunFormat = (
  base: PartialRunFormat,
  override: PartialRunFormat,
  xor: boolean
): PartialRunFormat => {
  const next = { ...base, ...override };
  if (xor) {
    for (const k of TOGGLE_RUN_KEYS) {
      if (base[k] && override[k]) next[k] = false;
    }
  }
  return next;
};

const isReadable = (hex: string, bgHex?: string) => {
  const fg = relativeLuminance(hex);
  const bg = bgHex ? relativeLuminance(bgHex) : 1;
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 1.5;
};

export const createWordStyleIndex = (
  stylesDocument: XmlDocument | null
): WordStyleIndex => {
  const styles = new Map<string, RawStyle>();
  let defaultParaId: string | undefined;
  let defaultCharId: string | undefined;
  let docDefRPr: XmlElement | undefined;

  if (stylesDocument) {
    const dd = wordChild(stylesDocument.root, 'docDefaults');
    docDefRPr = wordChild(wordChild(dd, 'rPrDefault'), 'rPr');
    for (const el of xmlChildElements(stylesDocument.root)) {
      if (!isWordElement(el, 'style')) continue;
      const id = wordAttr(el, 'styleId');
      if (!id) continue;
      const rawType = wordAttr(el, 'type');
      const type: RawStyle['type'] =
        rawType === 'character' ||
        rawType === 'numbering' ||
        rawType === 'table'
          ? rawType
          : 'paragraph';
      const nameEl = wordChild(el, 'name');
      const name = wordAttr(nameEl, 'val');
      const nameHasValPrefixNamespace = Boolean(
        nameEl?.attributes.some(
          (a) => a.uri === XMLNS_NAMESPACE && a.local === 'val'
        )
      );
      const pPr = wordChild(el, 'pPr');
      const rPr = wordChild(el, 'rPr');
      const defAttr = wordAttr(el, 'default');
      const isDefault = defAttr !== undefined && !isToggleDisabled(defAttr);
      if (isDefault) {
        if (type === 'paragraph') defaultParaId = id;
        else if (type === 'character') defaultCharId = id;
      }
      styles.set(id, {
        basedOn: wordValue(el, 'basedOn'),
        id,
        isDefault,
        name,
        nameHasValPrefixNamespace,
        pPr,
        rPr,
        semantic: classifyStyle(id, name, pPr, nameHasValPrefixNamespace, type),
        type,
      });
    }
  }

  const chainOf = (id: string | undefined): RawStyle[] => {
    const chain: RawStyle[] = [];
    const seen = new Set<string>();
    let cur = id;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const s = styles.get(cur);
      if (!s) break;
      chain.unshift(s);
      cur = s.basedOn;
    }
    return chain;
  };

  const docDefVanish = Boolean(toggleFlag(wordChild(docDefRPr, 'vanish')));
  const docDefWebHidden = Boolean(
    toggleFlag(wordChild(docDefRPr, 'webHidden'))
  );
  const chainHidden = (
    chain: readonly RawStyle[],
    base: Readonly<{ vanish: boolean; webHidden: boolean }>
  ) => {
    let { vanish, webHidden } = base;
    for (const s of chain) {
      if (!s.rPr) continue;
      const v = toggleFlag(wordChild(s.rPr, 'vanish'));
      const w = toggleFlag(wordChild(s.rPr, 'webHidden'));
      if (v !== undefined) vanish = v;
      if (w !== undefined) webHidden = w;
    }
    return { vanish, webHidden };
  };

  const resolveParagraph = (
    pPr: XmlElement | undefined,
    isListItem: boolean
  ): ResolvedParagraphStyle => {
    const styleId = wordValue(pPr, 'pStyle');
    const chain = chainOf(styleId);
    const paraHidden = chainHidden(
      styleId !== undefined ? chain : chainOf(defaultParaId),
      { vanish: docDefVanish, webHidden: docDefWebHidden }
    );
    let headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
    let isBlockquote = false;
    let isCodeBlock = false;
    const applySem = (s: WordStyleSemantic | undefined) => {
      if (s?.kind === 'heading') headingLevel = s.level;
      else if (s?.kind === 'blockquote') isBlockquote = true;
      else if (s?.kind === 'codeBlock') isCodeBlock = true;
    };
    const mergedP: PartialParagraphFormat = {};
    let mergedRun: PartialRunFormat = {
      vanish: paraHidden.vanish,
      webHidden: paraHidden.webHidden,
    };

    for (const s of chain) {
      applySem(s.semantic);
      const isStruct = s.semantic !== undefined;
      if (s.pPr) {
        const part = readParagraphPr(s.pPr, isListItem);
        if (!isStruct) {
          const prevAttrs = mergedP.indentUnsupportedAttrs;
          Object.assign(mergedP, part);
          if (prevAttrs || part.indentUnsupportedAttrs) {
            mergedP.indentUnsupportedAttrs = {
              ...prevAttrs,
              ...part.indentUnsupportedAttrs,
            };
          }
        } else if (part.hasBackground) mergedP.hasBackground = true;
      }
      if (s.rPr && !isStruct) {
        mergedRun = mergeRunFormat(mergedRun, readRunPr(s.rPr), false);
      }
    }
    if (styleId && chain.length === 0) {
      applySem(classifyStyle(styleId, undefined, pPr, false));
    }
    if (headingLevel === undefined) {
      const outline = wordValue(pPr, 'outlineLvl');
      if (outline !== undefined) {
        const lvl = Number(outline) + 1;
        if (Number.isInteger(lvl) && lvl >= 1 && lvl <= 6) {
          headingLevel = lvl as 1 | 2 | 3 | 4 | 5 | 6;
        }
      }
    }

    const directP = readParagraphPr(pPr, isListItem);
    mergedRun.vanish = paraHidden.vanish;
    mergedRun.webHidden = paraHidden.webHidden;
    const hasUnsupIndent = Object.values({
      ...mergedP.indentUnsupportedAttrs,
      ...directP.indentUnsupportedAttrs,
    }).some(Boolean);
    const finalP: PartialParagraphFormat = {
      ...mergedP,
      ...directP,
      hasBackground: Boolean(mergedP.hasBackground || directP.hasBackground),
    };
    const dropped: WordDroppedFeature[] = [];
    if (!isCodeBlock) {
      if (finalP.alignUnsupported) dropped.push('alignment');
      if (finalP.hasBackground) dropped.push('background-color');
      if (hasUnsupIndent) dropped.push('indent');
      if (finalP.lineHeightUnsupported) dropped.push('line-height');
    }

    return {
      ...(finalP.align && finalP.align !== 'unset'
        ? { align: finalP.align }
        : {}),
      dropped,
      ...(headingLevel === undefined ? {} : { headingLevel }),
      isBlockquote,
      isCodeBlock,
      ...(isCodeBlock
        ? {}
        : {
            ...(finalP.firstLineIndentPx !== undefined &&
            finalP.firstLineIndentPx !== 'unset'
              ? { firstLineIndentPx: finalP.firstLineIndentPx }
              : {}),
            ...(finalP.indentEndPx !== undefined &&
            finalP.indentEndPx !== 'unset'
              ? { indentEndPx: finalP.indentEndPx }
              : {}),
            ...(finalP.indentPx !== undefined && finalP.indentPx !== 'unset'
              ? { indentPx: finalP.indentPx }
              : {}),
            ...(finalP.lineHeight !== undefined
              ? { lineHeight: finalP.lineHeight }
              : {}),
            ...(finalP.spaceAfterPx !== undefined
              ? { spaceAfterPx: finalP.spaceAfterPx }
              : {}),
            ...(finalP.spaceBeforePx !== undefined
              ? { spaceBeforePx: finalP.spaceBeforePx }
              : {}),
          }),
      ...(styleId ? { paragraphStyleId: styleId } : {}),
      styleRunFormat: mergedRun,
    };
  };

  const resolveRun = (
    rPr: XmlElement | undefined,
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    containerBackgroundHex?: string
  ): ResolvedRunStyle => {
    const rStyleId = wordValue(rPr, 'rStyle');
    const charChain = chainOf(rStyleId);
    const cHidden = chainHidden(
      rStyleId !== undefined ? charChain : chainOf(defaultCharId),
      {
        vanish: Boolean(paragraphStyle.styleRunFormat.vanish),
        webHidden: Boolean(paragraphStyle.styleRunFormat.webHidden),
      }
    );
    const dirV = toggleFlag(wordChild(rPr, 'vanish'));
    const dirW = toggleFlag(wordChild(rPr, 'webHidden'));
    let fmt: PartialRunFormat = { ...paragraphStyle.styleRunFormat };

    const applyCharSem = (s: WordStyleSemantic | undefined) => {
      if (s?.kind === 'code' || s?.kind === 'code-kbd') fmt.code = true;
      if (s?.kind === 'kbd' || s?.kind === 'code-kbd') fmt.kbd = true;
    };
    for (const s of charChain) {
      if (
        s.semantic?.kind === 'code' ||
        s.semantic?.kind === 'kbd' ||
        s.semantic?.kind === 'code-kbd'
      ) {
        applyCharSem(s.semantic);
      } else if (s.semantic === undefined && s.rPr) {
        fmt = mergeRunFormat(fmt, readRunPr(s.rPr), false);
      }
    }
    if (rStyleId && charChain.length === 0) {
      applyCharSem(classifyStyle(rStyleId, undefined, undefined, false));
    }
    const resolved = mergeRunFormat(fmt, readRunPr(rPr), true);

    if ((dirV ?? cHidden.vanish) || (dirW ?? cHidden.webHidden)) {
      return { dropped: [], hidden: true, marks: {} };
    }

    const dropped: WordDroppedFeature[] = [];
    const marks: { -readonly [K in keyof DocxRunMarks]?: DocxRunMarks[K] } = {};
    for (const k of BOOL_MARKS) if (resolved[k]) marks[k] = true;
    if (resolved.underline && !inHyperlink) marks.underline = true;
    if (resolved.script) marks.script = resolved.script;

    let hasOwnBg = false;
    const hl = resolved.highlight;
    const shd = resolved.backgroundColor;
    if (hl?.kind === 'mark' || hl?.kind === 'value') {
      if (hl.kind === 'mark') marks.highlight = true;
      else marks.backgroundColor = `#${hl.hex}`;
      hasOwnBg = true;
      if (shd && shd.kind !== 'unset') dropped.push('background-color');
    } else {
      if (hl?.kind === 'unsupported') dropped.push('highlight');
      if (shd?.kind === 'value') {
        marks.backgroundColor = `#${shd.hex}`;
        hasOwnBg = true;
      } else if (shd?.kind === 'unsupported') {
        dropped.push('background-color');
      }
    }
    if (resolved.color?.kind === 'value') {
      if (hasOwnBg || isReadable(resolved.color.hex, containerBackgroundHex)) {
        marks.color = `#${resolved.color.hex}`;
      } else dropped.push('text-color');
    } else if (resolved.color?.kind === 'unsupported') {
      dropped.push('text-color');
    }

    for (const [k, f] of DROPPED_FLAGS) if (resolved[k]) dropped.push(f);
    return { dropped, hidden: false, marks };
  };

  return {
    isPresentationTableStyle: (styleId) =>
      chainOf(styleId).some((s) => s.semantic?.kind === 'presentation-look'),
    resolveParagraph,
    resolveRun,
  };
};

/** The number of a thumbs up. */
export const LIKE = '1';
type DocxReaction = NonNullable<DocxComment['reactions']>[number];
/** Reads the reactions to a comment. A user counts once in all of them, where Word wrote that user last. */
const readCommentReactions = (comment: XmlElement): DocxReaction[] => {
  const byUser = new Map<string, DocxReaction[]>();
  for (const reaction of xmlElements(comment)) {
    if (reaction.local !== 'reaction') continue;
    const isLike = xmlGetAttribute(reaction, 'reactionType') === LIKE;
    for (const info of xmlChildElements(reaction)) {
      if (info.local !== 'reactionInfo') continue;
      const user = xmlChildElements(info).find(({ local }) => local === 'user');
      const name = user && xmlGetAttribute(user, 'userName')?.trim();
      const userId = user && xmlGetAttribute(user, 'userId')?.trim();
      const userProvider =
        user && xmlGetAttribute(user, 'userProvider')?.trim();
      const createdAt = xmlGetAttribute(info, 'dateUtc');
      const own = {
        ...(name && { author: Object.freeze({ name }) }),
        ...(userId && { userId }),
        ...(userProvider && { userProvider }),
      };
      const details = [...xmlElements(info)].flatMap((detail) => {
        const emoji =
          detail.local === 'reactionDetail' &&
          xmlGetAttribute(detail, 'reaction');
        const at = xmlGetAttribute(detail, 'dateUtc') ?? createdAt;
        return emoji
          ? [Object.freeze({ ...own, ...(at && { createdAt: at }), emoji })]
          : [];
      });
      const like = { ...own, ...(createdAt && { createdAt }), emoji: '👍' };
      const key = JSON.stringify([userProvider, userId || name || byUser.size]);
      byUser.delete(key);
      // Word knows no other number, and shows nothing for one.
      if (details.length) byUser.set(key, details);
      else if (isLike) byUser.set(key, [Object.freeze(like)]);
    }
  }
  return [...byUser.values()].flat();
};

export const readCommentMetadata = (
  entries: ReadonlyMap<string, Uint8Array>,
  limits: DocxImportLimits
): ReadonlyMap<string, CommentMetadata> => {
  const commentsDoc = parseOptionalXml(entries, 'word/comments.xml');
  if (!commentsDoc) return new Map();

  const resolvedByParaId = new Map<string, boolean>();
  const parentByParaId = new Map<string, string>();
  const extDoc = parseOptionalXml(entries, 'word/commentsExtended.xml');
  if (extDoc) {
    for (const el of xmlElements(extDoc)) {
      if (el.local !== 'commentEx') continue;
      const pid = xmlGetAttribute(el, 'paraId');
      if (!pid) continue;
      const done = xmlGetAttribute(el, 'done');
      if (done === '1' || done === 'true') resolvedByParaId.set(pid, true);
      else if (done === '0' || done === 'false') {
        resolvedByParaId.set(pid, false);
      }
      const parent = xmlGetAttribute(el, 'paraIdParent');
      if (parent) parentByParaId.set(pid, parent);
    }
  }

  const durableByParaId = new Map<string, string>();
  const idsDoc = parseOptionalXml(entries, 'word/commentsIds.xml');
  if (idsDoc) {
    for (const el of xmlElements(idsDoc)) {
      if (el.local !== 'commentId') continue;
      const pid = xmlGetAttribute(el, 'paraId');
      const did = xmlGetAttribute(el, 'durableId');
      if (pid && did) durableByParaId.set(pid, did);
    }
  }

  const dateUtcByDurableId = new Map<string, string>();
  const reactionsByDurableId = new Map<string, readonly DocxReaction[]>();
  const cexDoc = parseOptionalXml(entries, 'word/commentsExtensible.xml');
  if (cexDoc) {
    for (const el of xmlElements(cexDoc)) {
      if (el.local !== 'commentExtensible') continue;
      const did = xmlGetAttribute(el, 'durableId');
      if (!did) continue;
      const rawDateUtc = xmlGetAttribute(el, 'dateUtc')?.trim();
      if (rawDateUtc) {
        const parsedUtc = Date.parse(rawDateUtc);
        if (Number.isFinite(parsedUtc)) {
          dateUtcByDurableId.set(did, new Date(parsedUtc).toISOString());
        }
      }
      const list = readCommentReactions(el);
      if (list.length > 0) reactionsByDurableId.set(did, list);
    }
  }

  const rawComments: Array<{
    author: CommentMetadata['author'];
    createdAt: string | null;
    id: string;
    paraId?: string;
  }> = [];
  const idByParaId = new Map<string, string>();
  for (const el of xmlChildElements(commentsDoc.root)) {
    if (!isWordElement(el, 'comment')) continue;
    const id = wordAttr(el, 'id');
    if (!id) continue;
    if (rawComments.length >= limits.maxComments) {
      throw new DocxPackageError({
        actual: rawComments.length + 1,
        code: 'limit-exceeded',
        limit: 'maxComments',
        maximum: limits.maxComments,
        message: 'DOCX exceeds maxComments.',
        severity: 'error',
      });
    }
    const name = wordAttr(el, 'author')?.trim();
    const initials = wordAttr(el, 'initials')?.trim();
    const lastP = [...xmlChildElements(el)]
      .reverse()
      .find((c) => isWordElement(c, 'p'));
    const paraId = lastP ? xmlGetAttribute(lastP, 'paraId') : undefined;
    if (paraId) idByParaId.set(paraId, id);
    rawComments.push({
      author: name
        ? Object.freeze({ ...(initials ? { initials } : {}), name })
        : null,
      createdAt: wordAttr(el, 'date') ?? null,
      id,
      paraId,
    });
  }

  const out = new Map<string, CommentMetadata>();
  for (const c of rawComments) {
    const parentPara = c.paraId ? parentByParaId.get(c.paraId) : undefined;
    const parentId = parentPara ? (idByParaId.get(parentPara) ?? null) : null;
    const durableId = c.paraId ? (durableByParaId.get(c.paraId) ?? null) : null;
    const resolved =
      c.paraId && resolvedByParaId.has(c.paraId)
        ? (resolvedByParaId.get(c.paraId) ?? null)
        : null;
    const reactions = durableId
      ? reactionsByDurableId.get(durableId)
      : undefined;
    const createdAt =
      (durableId ? dateUtcByDurableId.get(durableId) : undefined) ??
      c.createdAt;
    out.set(
      c.id,
      Object.freeze({
        author: c.author,
        createdAt,
        durableId,
        id: c.id,
        ...(c.paraId && { paraId: c.paraId }),
        parentId,
        ...(reactions ? { reactions: Object.freeze(reactions) } : {}),
        resolved,
      })
    );
  }
  return out;
};

export const readWatermarkFromHeader = (
  headerDoc: XmlDocument | null
): PageWatermarkConfig | undefined => {
  if (!headerDoc) return undefined;
  for (const el of xmlElements(headerDoc)) {
    if (el.local !== 'textpath') continue;
    const text = xmlGetAttribute(el, 'string')?.trim();
    if (!text) continue;
    const shape = el.parent?.local === 'shape' ? el.parent : null;
    const color = shape
      ? xmlGetAttribute(shape, 'fillcolor')?.trim()
      : undefined;
    let opacity: number | undefined;
    if (shape) {
      for (const child of shape.children) {
        if (child.kind === 'element' && child.local === 'fill') {
          const rawOp = xmlGetAttribute(child, 'opacity')?.trim();
          if (rawOp) {
            if (rawOp.endsWith('%')) {
              const pct = Number.parseFloat(rawOp.slice(0, -1));
              if (Number.isFinite(pct)) opacity = pct / 100;
            } else {
              const num = Number.parseFloat(rawOp);
              if (Number.isFinite(num)) opacity = num;
            }
          }
          break;
        }
      }
    }
    return normalizeWatermarkConfig({
      ...(color ? { color } : {}),
      enabled: true,
      ...(opacity !== undefined ? { opacity } : {}),
      text,
    });
  }
  return undefined;
};
