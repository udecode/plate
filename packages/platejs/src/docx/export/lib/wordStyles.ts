import { parseCssColorToHex } from '../../internal/colors';
import { pointToTwip } from '../../internal/units';
import {
  RELATIONSHIPS_NAMESPACE,
  WORD_MAIN_NAMESPACE,
} from '../../internal/xmlTree';
import { el, xmlDocument } from '../../internal/xmlWriter';
import type { DocxExportStyles, DocxParagraphStyle } from './styles';
import {
  buildBuiltinAuxiliaryStyles,
  buildDocDefaultsXml,
  buildHeadingStyleXml,
  characterStyleXml,
  DEFAULT_BODY_FONT,
  DEFAULT_BODY_FONT_SIZE_HALF_PT,
  DEFAULT_LANG,
  HEADING_SPECS,
  LOOK_FAMILY,
  parseFontFamily,
  runStyleToStyleRun,
  sameValue,
  SEMANTIC_STYLES,
  STYLE_RUN_KEYS,
  styleRunPropertiesXml,
  TABLE_LOOK_FAMILY,
  VALUE_KEYS,
  type DerivedStyle,
  type RunSemantic,
  type StyleRun,
  type StyleRunKey,
} from './wordStyleProps.internal';

export {
  DEFAULT_BODY_FONT,
  DEFAULT_BODY_FONT_SIZE_HALF_PT,
  DEFAULT_LANG,
  parseFontFamily,
  runStyleToStyleRun,
};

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
