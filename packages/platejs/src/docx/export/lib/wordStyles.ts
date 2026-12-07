import { el, xmlDocument, type XmlChild } from '../../internal/xmlWriter';
import { parseCssColorToHex } from './colors';
import type {
  DocxExportStyles,
  DocxParagraphStyle,
  DocxRunStyle,
} from './styles';

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL_NS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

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

type ValueKey = Exclude<StyleRunKey, 'italic' | 'strong' | 'underline'>;

const VALUE_KEYS: readonly ValueKey[] = [
  'backgroundColor',
  'color',
  'font',
  'fontSize',
];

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

type HeadingSpec = Readonly<{
  afterTwips?: number;
  beforeTwips: number;
  defaultSizeHalfPt?: number;
  outlineLevel: number;
  semiHidden: boolean;
  unhideWhenUsed: boolean;
}>;

const HEADING_SPECS: Readonly<Record<1 | 2 | 3 | 4 | 5 | 6, HeadingSpec>> = {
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

export const pointToTwip = (pt: number): number => Math.round(pt * 20);
export const pointToHalfPt = (pt: number): number => Math.round(pt * 2);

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

  return {
    fontName: first,
    genericFontName: fonts.at(-1) ?? first,
  };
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
  {
    backgroundColor,
    color,
    font,
    fontSize,
    italic,
    strong,
    underline,
  }: StyleRun,
  grayHighlight = false
): XmlChild[] => [
  font ? el('w:rFonts', { 'w:ascii': font, 'w:hAnsi': font }) : null,
  strong ? el('w:b') : null,
  italic ? el('w:i') : null,
  color ? el('w:color', { 'w:val': color }) : null,
  fontSize ? el('w:sz', { 'w:val': fontSize }) : null,
  grayHighlight && !backgroundColor
    ? el('w:highlight', { 'w:val': 'lightGray' })
    : null,
  underline ? el('w:u', { 'w:val': 'single' }) : null,
  backgroundColor
    ? el('w:shd', { 'w:fill': backgroundColor, 'w:val': 'clear' })
    : null,
];

type DerivedStyle = Readonly<{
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
      el('w:name', { 'w:val': name }),
      basedOn ? el('w:basedOn', { 'w:val': basedOn }) : null,
      el('w:rPr', undefined, styleRunPropertiesXml(run, grayHighlight)),
    ]
  );

export type RunStyleRequest = Readonly<{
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
      color: customLink.color ?? '0000FF',
      underline: customLink.underline ?? true,
      ...(customLink.backgroundColor
        ? { backgroundColor: customLink.backgroundColor }
        : {}),
      ...(customLink.font ? { font: customLink.font } : {}),
      ...(customLink.fontSize !== undefined
        ? { fontSize: customLink.fontSize }
        : {}),
      ...(customLink.italic !== undefined ? { italic: customLink.italic } : {}),
      ...(customLink.strong !== undefined ? { strong: customLink.strong } : {}),
    };
    this.headingStyles = styles?.headings ?? {};

    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      const spec = HEADING_SPECS[level];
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
    if (
      look.italic === true &&
      paragraph.italic !== true &&
      base.italic !== true
    ) {
      remainder.italic = true;
    }
    if (
      look.underline === true &&
      paragraph.underline !== true &&
      base.underline !== true
    ) {
      remainder.underline = true;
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
    const headingNodes = ([1, 2, 3, 4, 5, 6] as const).map((level) => {
      const spec = HEADING_SPECS[level];
      const override = this.headingStyles[level];
      const run = this.headingRuns.get(level) ?? { strong: true };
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
          el('w:rPr', undefined, [
            run.font
              ? el('w:rFonts', { 'w:ascii': run.font, 'w:hAnsi': run.font })
              : null,
            run.strong ? el('w:b') : null,
            run.italic ? el('w:i') : null,
            run.color ? el('w:color', { 'w:val': run.color }) : null,
            run.fontSize !== undefined
              ? el('w:sz', { 'w:val': run.fontSize })
              : null,
            run.fontSize !== undefined
              ? el('w:szCs', { 'w:val': run.fontSize })
              : null,
            run.underline ? el('w:u', { 'w:val': 'single' }) : null,
            run.backgroundColor
              ? el('w:shd', { 'w:fill': run.backgroundColor, 'w:val': 'clear' })
              : null,
          ]),
        ]
      );
    });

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
        el('w:name', { 'w:val': 'Quote' }),
        el('w:basedOn', { 'w:val': 'Normal' }),
        el('w:next', { 'w:val': 'Normal' }),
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
        el('w:name', { 'w:val': 'HTML Preformatted' }),
        el('w:basedOn', { 'w:val': 'Normal' }),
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
        el('w:name', { 'w:val': 'Hyperlink' }),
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

    const commentStyles: XmlChild[] = includeCommentStyles
      ? [
          el(
            'w:style',
            { 'w:styleId': 'CommentReference', 'w:type': 'character' },
            [
              el('w:name', { 'w:val': 'annotation reference' }),
              el('w:basedOn', { 'w:val': 'DefaultParagraphFont' }),
              el('w:rPr', undefined, [
                el('w:sz', { 'w:val': '16' }),
                el('w:szCs', { 'w:val': '16' }),
              ]),
            ]
          ),
          el('w:style', { 'w:styleId': 'CommentText', 'w:type': 'paragraph' }, [
            el('w:name', { 'w:val': 'annotation text' }),
            el('w:basedOn', { 'w:val': 'Normal' }),
          ]),
        ]
      : [];

    const footnoteStyles: XmlChild[] = includeFootnoteStyles
      ? [
          el(
            'w:style',
            { 'w:styleId': 'FootnoteReference', 'w:type': 'character' },
            [
              el('w:name', { 'w:val': 'footnote reference' }),
              el('w:basedOn', { 'w:val': 'DefaultParagraphFont' }),
              el('w:rPr', undefined, [
                el('w:vertAlign', { 'w:val': 'superscript' }),
              ]),
            ]
          ),
          el(
            'w:style',
            { 'w:styleId': 'FootnoteText', 'w:type': 'paragraph' },
            [
              el('w:name', { 'w:val': 'footnote text' }),
              el('w:basedOn', { 'w:val': 'Normal' }),
              el('w:rPr', undefined, [
                el('w:sz', { 'w:val': '20' }),
                el('w:szCs', { 'w:val': '20' }),
              ]),
            ]
          ),
        ]
      : [];

    const derivedNodes = [...this.derived.values()].map(characterStyleXml);
    const tableLookNodes = [...this.tableLooks.values()].map(
      ({ headerBackgroundColor, id, name }) =>
        el(
          'w:style',
          { 'w:customStyle': '1', 'w:styleId': id, 'w:type': 'table' },
          [
            el('w:name', { 'w:val': name }),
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
      el('w:styles', { 'xmlns:r': REL_NS, 'xmlns:w': WORD_NS }, [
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
                  : {
                      'w:line': '240',
                      'w:lineRule': 'atLeast',
                    }),
              }),
            ]),
          ]),
        ]),
        hyperlinkStyle,
        ...commentStyles,
        ...footnoteStyles,
        ...headingNodes,
        quoteStyle,
        preformattedStyle,
        ...semanticNodes,
        ...derivedNodes,
        ...tableLookNodes,
      ])
    );
  }
}
