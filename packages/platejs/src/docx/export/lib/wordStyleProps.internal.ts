import { parseCssColorToHex } from '../../internal/colors';
import { pointToHalfPt, pointToTwip } from '../../internal/units';
import { el, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type { DocxParagraphStyle, DocxRunStyle } from './styles';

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

export type StyleRunKey = keyof StyleRun;

export const STYLE_RUN_KEYS: readonly StyleRunKey[] = [
  'backgroundColor',
  'color',
  'font',
  'fontSize',
  'italic',
  'strong',
  'underline',
];

export const VALUE_KEYS: ReadonlyArray<
  Exclude<StyleRunKey, 'italic' | 'strong' | 'underline'>
> = ['backgroundColor', 'color', 'font', 'fontSize'];

export type RunSemantic = 'code' | 'codeKeyboard' | 'keyboard';

export const SEMANTIC_STYLES: Readonly<
  Record<RunSemantic, Readonly<{ id: string; name: string }>>
> = {
  code: { id: 'HTMLCode', name: 'HTML Code' },
  codeKeyboard: { id: 'HTMLCodeKeyboard', name: 'HTML Code Keyboard' },
  keyboard: { id: 'HTMLKeyboard', name: 'HTML Keyboard' },
};

export const LOOK_FAMILY = 'Plate Look';
export const TABLE_LOOK_FAMILY = `${LOOK_FAMILY} Table`;

type HeadingSpec = Readonly<{
  afterTwips?: number;
  beforeTwips: number;
  defaultSizeHalfPt?: number;
  outlineLevel: number;
  semiHidden: boolean;
  unhideWhenUsed: boolean;
}>;

export const HEADING_SPECS: Readonly<
  Record<1 | 2 | 3 | 4 | 5 | 6, HeadingSpec>
> = {
  1: {
    beforeTwips: 480,
    defaultSizeHalfPt: 48,
    outlineLevel: 0,
    semiHidden: false,
    unhideWhenUsed: false,
  },
  2: {
    afterTwips: 80,
    beforeTwips: 360,
    defaultSizeHalfPt: 36,
    outlineLevel: 1,
    semiHidden: false,
    unhideWhenUsed: true,
  },
  3: {
    afterTwips: 80,
    beforeTwips: 280,
    defaultSizeHalfPt: 28,
    outlineLevel: 2,
    semiHidden: true,
    unhideWhenUsed: true,
  },
  4: {
    afterTwips: 40,
    beforeTwips: 240,
    defaultSizeHalfPt: 24,
    outlineLevel: 3,
    semiHidden: true,
    unhideWhenUsed: true,
  },
  5: {
    afterTwips: 40,
    beforeTwips: 220,
    outlineLevel: 4,
    semiHidden: true,
    unhideWhenUsed: true,
  },
  6: {
    afterTwips: 40,
    beforeTwips: 200,
    defaultSizeHalfPt: 20,
    outlineLevel: 5,
    semiHidden: true,
    unhideWhenUsed: true,
  },
};

const QUOTED_FONT_PATTERN = /(["'])((?:(?!\1)[^\\]|\\.)*)\1/;

export const parseFontFamily = (
  fontFamily: string
): Readonly<{ fontName: string; genericFontName: string }> => {
  const fonts = fontFamily
    .split(',')
    .map((font) => {
      const trimmed = font.trim();
      const quoted = trimmed.match(QUOTED_FONT_PATTERN)?.[2];

      return quoted === undefined ? trimmed : quoted.replaceAll(/\\(.)/g, '$1');
    })
    .filter((font) => font.length > 0);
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

export const sameValue = (left: unknown, right: unknown) =>
  typeof left === 'string' && typeof right === 'string'
    ? left.toUpperCase() === right.toUpperCase()
    : left === right;

export const styleRunPropertiesXml = (
  {
    backgroundColor,
    color,
    font,
    fontSize,
    italic,
    strong,
    underline,
  }: StyleRun,
  grayHighlight = false,
  includeSzCs = false
): XmlChild[] => [
  font ? el('w:rFonts', { 'w:ascii': font, 'w:hAnsi': font }) : null,
  strong ? el('w:b') : null,
  italic ? el('w:i') : null,
  color ? el('w:color', { 'w:val': color }) : null,
  fontSize !== undefined ? el('w:sz', { 'w:val': fontSize }) : null,
  includeSzCs && fontSize !== undefined
    ? el('w:szCs', { 'w:val': fontSize })
    : null,
  grayHighlight && !backgroundColor
    ? el('w:highlight', { 'w:val': 'lightGray' })
    : null,
  underline ? el('w:u', { 'w:val': 'single' }) : null,
  backgroundColor
    ? el('w:shd', { 'w:fill': backgroundColor, 'w:val': 'clear' })
    : null,
];

export type DerivedStyle = Readonly<{
  basedOn?: string;
  grayHighlight: boolean;
  id: string;
  name: string;
  run: StyleRun;
}>;

export const characterStyleXml = ({
  basedOn,
  grayHighlight,
  id,
  name,
  run,
}: DerivedStyle) =>
  el(
    'w:style',
    { 'w:type': 'character', 'w:customStyle': '1', 'w:styleId': id },
    [
      el('w:name', { 'w:val': name }),
      basedOn ? el('w:basedOn', { 'w:val': basedOn }) : null,
      el('w:rPr', undefined, styleRunPropertiesXml(run, grayHighlight)),
    ]
  );

export const buildHeadingStyleXml = (
  level: 1 | 2 | 3 | 4 | 5 | 6,
  override: DocxParagraphStyle | undefined,
  run: StyleRun
): XmlRaw => {
  const spec = HEADING_SPECS[level];
  const before =
    override?.marginTopPt !== undefined && override.marginTopPt >= 0
      ? pointToTwip(override.marginTopPt)
      : spec.beforeTwips;
  const after =
    override?.marginBottomPt !== undefined && override.marginBottomPt >= 0
      ? pointToTwip(override.marginBottomPt)
      : spec.afterTwips;

  return el(
    'w:style',
    { 'w:styleId': `Heading${level}`, 'w:type': 'paragraph' },
    [
      el('w:name', { 'w:val': `heading ${level}` }),
      el('w:basedOn', { 'w:val': 'Normal' }),
      el('w:next', { 'w:val': 'Normal' }),
      el('w:uiPriority', { 'w:val': '9' }),
      spec.semiHidden ? el('w:semiHidden') : null,
      spec.unhideWhenUsed ? el('w:unhideWhenUsed') : null,
      el('w:qFormat'),
      el('w:pPr', undefined, [
        el('w:keepNext'),
        el('w:keepLines'),
        el('w:spacing', {
          'w:before': before,
          ...(after !== undefined ? { 'w:after': after } : {}),
        }),
        el('w:outlineLvl', { 'w:val': spec.outlineLevel }),
      ]),
      el('w:rPr', undefined, styleRunPropertiesXml(run, false, true)),
    ]
  );
};

const auxStyleXml = (
  styleId: string,
  type: 'character' | 'paragraph',
  name: string,
  rPrChildren?: readonly XmlChild[]
): XmlRaw =>
  el('w:style', { 'w:styleId': styleId, 'w:type': type }, [
    el('w:name', { 'w:val': name }),
    el('w:basedOn', {
      'w:val': type === 'character' ? 'DefaultParagraphFont' : 'Normal',
    }),
    rPrChildren ? el('w:rPr', undefined, rPrChildren) : null,
  ]);

export const buildBuiltinAuxiliaryStyles = (
  includeCommentStyles: boolean,
  includeFootnoteStyles: boolean
): XmlChild[] => [
  ...(includeCommentStyles
    ? [
        auxStyleXml('CommentReference', 'character', 'annotation reference', [
          el('w:sz', { 'w:val': '16' }),
          el('w:szCs', { 'w:val': '16' }),
        ]),
        auxStyleXml('CommentText', 'paragraph', 'annotation text'),
      ]
    : []),
  ...(includeFootnoteStyles
    ? [
        auxStyleXml('FootnoteReference', 'character', 'footnote reference', [
          el('w:vertAlign', { 'w:val': 'superscript' }),
        ]),
        auxStyleXml('FootnoteText', 'paragraph', 'footnote text', [
          el('w:sz', { 'w:val': '20' }),
          el('w:szCs', { 'w:val': '20' }),
        ]),
      ]
    : []),
];

export const buildDocDefaultsXml = ({
  bodyFont,
  bodyFontSizeHalfPt,
  bodyLineHeight,
  bodyMarginBottomPt,
  bodyMarginTopPt,
  lang,
}: Readonly<{
  bodyFont: string;
  bodyFontSizeHalfPt: number;
  bodyLineHeight?: number;
  bodyMarginBottomPt?: number;
  bodyMarginTopPt?: number;
  lang: string;
}>): XmlRaw =>
  el('w:docDefaults', undefined, [
    el('w:rPrDefault', undefined, [
      el('w:rPr', undefined, [
        el('w:rFonts', {
          'w:ascii': bodyFont,
          'w:cstheme': 'minorBidi',
          'w:eastAsiaTheme': 'minorHAnsi',
          'w:hAnsiTheme': 'minorHAnsi',
        }),
        el('w:sz', { 'w:val': bodyFontSizeHalfPt }),
        el('w:szCs', { 'w:val': bodyFontSizeHalfPt }),
        el('w:lang', {
          'w:bidi': 'ar-SA',
          'w:eastAsia': lang,
          'w:val': lang,
        }),
      ]),
    ]),
    el('w:pPrDefault', undefined, [
      el('w:pPr', undefined, [
        el('w:spacing', {
          ...(typeof bodyMarginTopPt === 'number' &&
          Number.isFinite(bodyMarginTopPt) &&
          bodyMarginTopPt >= 0
            ? { 'w:before': String(pointToTwip(bodyMarginTopPt)) }
            : {}),
          'w:after':
            typeof bodyMarginBottomPt === 'number' &&
            Number.isFinite(bodyMarginBottomPt) &&
            bodyMarginBottomPt >= 0
              ? String(pointToTwip(bodyMarginBottomPt))
              : '120',
          ...(typeof bodyLineHeight === 'number' &&
          Number.isFinite(bodyLineHeight) &&
          bodyLineHeight > 0
            ? {
                'w:line': String(Math.round(bodyLineHeight * 240)),
                'w:lineRule': 'auto',
              }
            : { 'w:line': '240', 'w:lineRule': 'atLeast' }),
        }),
      ]),
    ]),
  ]);
