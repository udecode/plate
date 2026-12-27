import { parseCssColorToHex } from '../../internal/colors';
import { pointToHalfPt, pointToTwip } from '../../internal/units';
import { writeRunPr } from '../../internal/wordProperties';
import {
  wordVal,
  el,
  type XmlChild,
  type XmlRaw,
  RELATIONSHIPS_NAMESPACE,
  WORD_MAIN_NAMESPACE,
  xmlDocument,
} from '../../internal/xmlTree';
import type {
  DocxParagraphStyle,
  DocxRunStyle,
  DocxExportStyles,
} from './styles';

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

const VALUE_KEYS: ReadonlyArray<
  Exclude<StyleRunKey, 'italic' | 'strong' | 'underline'>
> = ['backgroundColor', 'color', 'font', 'fontSize'];

export type RunSemantic = 'code' | 'codeKeyboard' | 'keyboard';

const SEMANTIC_STYLES: Readonly<
  Record<RunSemantic, Readonly<{ id: string; name: string }>>
> = {
  code: { id: 'HTMLCode', name: 'HTML Code' },
  codeKeyboard: { id: 'HTMLCodeKeyboard', name: 'HTML Code Keyboard' },
  keyboard: { id: 'HTMLKeyboard', name: 'HTML Keyboard' },
};

const LOOK_FAMILY = 'Plate Look';
const TABLE_LOOK_FAMILY = `${LOOK_FAMILY} Table`;

const headingSpec = (level: 1 | 2 | 3 | 4 | 5 | 6) => ({
  afterTwips: level === 1 ? undefined : level <= 3 ? 80 : 40,
  beforeTwips: [480, 360, 280, 240, 220, 200][level - 1],
  defaultSizeHalfPt: [48, 36, 28, 24, undefined, 20][level - 1],
  outlineLevel: level - 1,
  semiHidden: level > 2,
  unhideWhenUsed: level > 1,
});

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

const sameValue = (left: unknown, right: unknown) =>
  typeof left === 'string' && typeof right === 'string'
    ? left.toUpperCase() === right.toUpperCase()
    : left === right;

const styleRunPropertiesXml = (
  run: StyleRun,
  grayHighlight = false,
  includeSzCs = false
) =>
  writeRunPr({
    ...run,
    bold: run.strong,
    complexSize: includeSzCs ? run.fontSize : undefined,
    highlight: grayHighlight && !run.backgroundColor ? 'lightGray' : undefined,
  });

export type DerivedStyle = Readonly<{
  basedOn?: string;
  grayHighlight: boolean;
  id: string;
  name: string;
  run: StyleRun;
}>;

const characterStyleXml = ({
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
      wordVal('name', name),
      basedOn ? wordVal('basedOn', basedOn) : null,
      el('w:rPr', undefined, styleRunPropertiesXml(run, grayHighlight)),
    ]
  );

const buildHeadingStyleXml = (
  level: 1 | 2 | 3 | 4 | 5 | 6,
  override: DocxParagraphStyle | undefined,
  run: StyleRun
): XmlRaw => {
  const spec = headingSpec(level);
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
      wordVal('name', `heading ${level}`),
      wordVal('basedOn', 'Normal'),
      wordVal('next', 'Normal'),
      wordVal('uiPriority', '9'),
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
        wordVal('outlineLvl', spec.outlineLevel),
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
    wordVal('name', name),
    el('w:basedOn', {
      'w:val': type === 'character' ? 'DefaultParagraphFont' : 'Normal',
    }),
    rPrChildren ? el('w:rPr', undefined, rPrChildren) : null,
  ]);

const buildBuiltinAuxiliaryStyles = (
  includeCommentStyles: boolean,
  includeFootnoteStyles: boolean
): XmlChild[] => [
  ...(includeCommentStyles
    ? [
        auxStyleXml('CommentReference', 'character', 'annotation reference', [
          wordVal('sz', '16'),
          wordVal('szCs', '16'),
        ]),
        auxStyleXml('CommentText', 'paragraph', 'annotation text'),
      ]
    : []),
  ...(includeFootnoteStyles
    ? [
        auxStyleXml('FootnoteReference', 'character', 'footnote reference', [
          wordVal('vertAlign', 'superscript'),
        ]),
        auxStyleXml('FootnoteText', 'paragraph', 'footnote text', [
          wordVal('sz', '20'),
          wordVal('szCs', '20'),
        ]),
      ]
    : []),
];

const buildDocDefaultsXml = ({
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
        wordVal('sz', bodyFontSizeHalfPt),
        wordVal('szCs', bodyFontSizeHalfPt),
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

type RunStyleRequest = Readonly<{
  hyperlink: boolean;
  look: StyleRun;
  paragraphStyle: string | undefined;
  semantic: RunSemantic | undefined;
}>;

/**
 * Manages named Word paragraph/character styles (`Heading1`-`Heading6`,
 * `Quote`, `Hyperlink`, `HTMLCode`, `HTMLKeyboard`, `HTMLCodeKeyboard`, and
 * deduplicated `Plate Look` derived character styles) for one export.
 */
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
  private readonly quoteSpacing: Readonly<{
    after?: number;
    before?: number;
  }>;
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
      const spec = headingSpec(level);
      const override = runStyleToStyleRun(
        this.headingStyles[level]?.run,
        registerFont
      );

      this.headingRuns.set(level, {
        ...(spec.defaultSizeHalfPt !== undefined
          ? { fontSize: spec.defaultSizeHalfPt }
          : {}),
        strong: true,
        ...override,
      });
    }
  }

  private semanticRun(semantic: RunSemantic): StyleRun {
    return semantic === 'codeKeyboard'
      ? { ...this.keyboardRun, ...this.codeRun }
      : semantic === 'code'
        ? this.codeRun
        : this.keyboardRun;
  }

  private paragraphRun(paragraphStyle: string | undefined): StyleRun {
    if (paragraphStyle === 'Quote') return this.quoteRun;
    const match = paragraphStyle?.match(/^Heading([1-6])$/);

    if (match) {
      return (
        this.headingRuns.get(Number(match[1]) as 1 | 2 | 3 | 4 | 5 | 6) ?? {}
      );
    }

    return {};
  }

  runStyle({
    hyperlink,
    look,
    paragraphStyle,
    semantic,
  }: RunStyleRequest): string | undefined {
    const paragraph = this.paragraphRun(paragraphStyle);
    const named = semantic ? this.semanticRun(semantic) : undefined;
    const base = named ?? (hyperlink ? this.hyperlinkRun : {});
    const chained: StyleRun = { ...paragraph, ...base };
    const remainder: { -readonly [Key in StyleRunKey]?: StyleRun[Key] } = {};

    for (const key of VALUE_KEYS) {
      const value = look[key];

      if (value !== undefined && !sameValue(value, chained[key])) {
        Object.assign(remainder, { [key]: value });
      }
    }

    const paragraphStrong = paragraph.strong === true;
    const baseStrong = base.strong === true;
    // Word toggles bold once for each style level that sets it, so two cancel.
    const cancelled = paragraphStrong && baseStrong;

    if (look.strong === true && !paragraphStrong && !baseStrong) {
      remainder.strong = true;
    }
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

    const family = semantic ? SEMANTIC_STYLES[semantic].name : LOOK_FAMILY;
    const detached = Boolean(named && (hyperlink || cancelled));
    const basedOn = hyperlink
      ? 'Hyperlink'
      : semantic && !detached
        ? SEMANTIC_STYLES[semantic].id
        : undefined;
    const { strong: _strong, ...unbold } = named ?? {};
    const run: StyleRun = detached
      ? { ...(cancelled ? unbold : named), ...remainder }
      : remainder;
    const key = JSON.stringify([
      family,
      basedOn,
      STYLE_RUN_KEYS.map((name) => run[name] ?? null),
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

  tableHeaderStyle(backgroundColor: string): string {
    const key = backgroundColor.toUpperCase();
    let style = this.tableLooks.get(key);

    if (!style) {
      const size = this.tableLooks.size + 1;
      const name =
        size === 1 ? TABLE_LOOK_FAMILY : `${TABLE_LOOK_FAMILY} ${size}`;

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
    const headingNodes = ([1, 2, 3, 4, 5, 6] as const).map((level) =>
      buildHeadingStyleXml(
        level,
        this.headingStyles[level],
        this.headingRuns.get(level) ?? { strong: true }
      )
    );

    const quoteSpacingNode =
      this.quoteSpacing.before !== undefined ||
      this.quoteSpacing.after !== undefined
        ? el('w:spacing', {
            ...(this.quoteSpacing.before !== undefined
              ? { 'w:before': this.quoteSpacing.before }
              : {}),
            ...(this.quoteSpacing.after !== undefined
              ? { 'w:after': this.quoteSpacing.after }
              : {}),
          })
        : null;

    const quoteStyle = el(
      'w:style',
      { 'w:styleId': 'Quote', 'w:type': 'paragraph' },
      [
        wordVal('name', 'Quote'),
        wordVal('basedOn', 'Normal'),
        wordVal('next', 'Normal'),
        el('w:qFormat'),
        el('w:pPr', undefined, [
          el('w:pBdr', undefined, [
            el('w:left', {
              'w:color': this.quoteBorderColor,
              'w:space': '4',
              'w:sz': '18',
              'w:val': 'single',
            }),
          ]),
          quoteSpacingNode,
          el('w:ind', { 'w:left': '284' }),
        ]),
        el('w:rPr', undefined, styleRunPropertiesXml(this.quoteRun)),
      ]
    );

    const preformattedStyle = el(
      'w:style',
      { 'w:styleId': 'HTMLPreformatted', 'w:type': 'paragraph' },
      [
        wordVal('name', 'HTML Preformatted'),
        wordVal('basedOn', 'Normal'),
        el('w:rPr', undefined, [
          el('w:rFonts', {
            'w:ascii': 'Courier New',
            'w:hAnsi': 'Courier New',
          }),
        ]),
      ]
    );

    const hyperlinkStyle = el(
      'w:style',
      { 'w:styleId': 'Hyperlink', 'w:type': 'character' },
      [
        wordVal('name', 'Hyperlink'),
        el('w:rPr', undefined, styleRunPropertiesXml(this.hyperlinkRun)),
      ]
    );

    const semanticNodes = (['code', 'keyboard', 'codeKeyboard'] as const).map(
      (semantic) =>
        characterStyleXml({
          ...SEMANTIC_STYLES[semantic],
          grayHighlight: true,
          run: this.semanticRun(semantic),
        })
    );

    const derivedNodes = [...this.derived.values()].map(characterStyleXml);
    const tableLookNodes = [...this.tableLooks.values()].map(
      ({ headerBackgroundColor, id, name }) =>
        el(
          'w:style',
          { 'w:customStyle': '1', 'w:styleId': id, 'w:type': 'table' },
          [
            wordVal('name', name),
            el('w:tblStylePr', { 'w:type': 'firstRow' }, [
              el('w:tcPr', undefined, [
                el('w:shd', {
                  'w:color': 'auto',
                  'w:fill': headerBackgroundColor,
                  'w:val': 'clear',
                }),
              ]),
            ]),
          ]
        )
    );

    return xmlDocument(
      el(
        'w:styles',
        { 'xmlns:r': RELATIONSHIPS_NAMESPACE, 'xmlns:w': WORD_MAIN_NAMESPACE },
        [
          buildDocDefaultsXml({
            bodyFont,
            bodyFontSizeHalfPt,
            bodyLineHeight,
            bodyMarginBottomPt,
            bodyMarginTopPt,
            lang,
          }),
          hyperlinkStyle,
          ...buildBuiltinAuxiliaryStyles(
            includeCommentStyles,
            includeFootnoteStyles
          ),
          ...headingNodes,
          quoteStyle,
          preformattedStyle,
          ...semanticNodes,
          ...derivedNodes,
          ...tableLookNodes,
        ]
      )
    );
  }
}
