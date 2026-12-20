import type {
  DocxBlockProps,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';

export { isWordElement, wordAttr };

const OFF_VALUES = new Set(['0', 'false', 'off']);
const HEX_COLOR = /^[\da-f]{6}$/i;

const HIGHLIGHT_COLORS = new Map<string, string>([
  ['black', '000000'],
  ['blue', '0000ff'],
  ['cyan', '00ffff'],
  ['darkBlue', '000080'],
  ['darkCyan', '008080'],
  ['darkGray', '808080'],
  ['darkGreen', '008000'],
  ['darkMagenta', '800080'],
  ['darkRed', '800000'],
  ['darkYellow', '808000'],
  ['green', '00ff00'],
  ['lightGray', 'c0c0c0'],
  ['magenta', 'ff00ff'],
  ['red', 'ff0000'],
  ['white', 'ffffff'],
]);

const DRAWN_ALIGNMENTS = new Map<string, DocxBlockProps['align']>([
  ['both', 'justify'],
  ['center', 'center'],
  ['end', 'end'],
  ['right', 'right'],
]);
const UNSET_ALIGNMENTS = new Set(['left', 'start']);

const UNSUPPORTED_INDENT_ATTRIBUTES = [
  'endChars',
  'firstLineChars',
  'hangingChars',
  'leftChars',
  'rightChars',
  'startChars',
] as const;

export type WordDroppedFeature =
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
  | 'paragraph-spacing'
  | 'row-height'
  | 'small-caps'
  | 'strikethrough'
  | 'subscript'
  | 'superscript'
  | 'text-color'
  | 'text-direction'
  | 'underline';

type WordColor =
  | Readonly<{ hex: string; kind: 'value' }>
  | Readonly<{ kind: 'unset' }>
  | Readonly<{ kind: 'unsupported' }>;

const UNSET_COLOR: WordColor = Object.freeze({ kind: 'unset' });
const UNSUPPORTED_COLOR: WordColor = Object.freeze({ kind: 'unsupported' });

const colorValue = (hex: string): WordColor =>
  Object.freeze({ hex: hex.toLowerCase(), kind: 'value' });

export const readWordColor = (
  element: XmlElement | undefined,
  attrName = 'val'
): WordColor => {
  if (!element) return UNSET_COLOR;
  const val = wordAttr(element, attrName);

  if (val && HEX_COLOR.test(val)) return colorValue(val);
  if (
    (val === undefined || val === 'auto') &&
    !wordAttr(element, 'themeColor')
  ) {
    return UNSET_COLOR;
  }

  return UNSUPPORTED_COLOR;
};

export const readWordShading = (element: XmlElement | undefined): WordColor => {
  if (!element) return UNSET_COLOR;
  const pattern = wordAttr(element, 'val');

  if (pattern === 'nil') return UNSET_COLOR;
  if (pattern && pattern !== 'clear') return UNSUPPORTED_COLOR;
  const fill = wordAttr(element, 'fill');

  if (fill && HEX_COLOR.test(fill)) return colorValue(fill);
  if (
    (fill === undefined || fill === 'auto') &&
    !wordAttr(element, 'themeFill')
  ) {
    return UNSET_COLOR;
  }

  return UNSUPPORTED_COLOR;
};

const readWordHighlight = (
  element: XmlElement | undefined
): WordColor | Readonly<{ kind: 'mark' }> => {
  if (!element) return UNSET_COLOR;
  const val = wordAttr(element, 'val');

  if (val === undefined || val === 'none') return UNSET_COLOR;
  if (val === 'yellow') return Object.freeze({ kind: 'mark' });
  const hex = HIGHLIGHT_COLORS.get(val);

  return hex ? colorValue(hex) : UNSUPPORTED_COLOR;
};

const relativeLuminance = (hex: string) => {
  const [red, green, blue] = [0, 2, 4].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;

    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const isReadableOnWhite = (hex: string) =>
  1.05 / (relativeLuminance(hex) + 0.05) >= 1.5;

const isReadableOnBackground = (hex: string, backgroundHex: string) => {
  const fg = relativeLuminance(hex);
  const bg = relativeLuminance(backgroundHex);

  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 1.5;
};

const toggleState = (element: XmlElement | undefined): boolean | undefined => {
  if (!element) return undefined;
  const val = wordAttr(element, 'val')?.toLowerCase();

  return val === undefined ? true : !OFF_VALUES.has(val);
};

const isNonZeroXmlAttr = (val: string | undefined): boolean => {
  if (val === undefined) return false;
  const numeric = Number(val);

  return Number.isFinite(numeric) ? numeric !== 0 : val.trim() !== '';
};

const readParagraphIndent = (
  ind: XmlElement | undefined,
  isListItem: boolean
): Readonly<{
  firstLineIndentPx?: number | 'unset';
  indentEndPx?: number | 'unset';
  indentPx?: number | 'unset';
  indentUnsupportedAttrs?: Readonly<Record<string, boolean>>;
}> => {
  if (!ind) return {};

  let indentPx: number | 'unset' | undefined;
  let indentEndPx: number | 'unset' | undefined;
  let firstLineIndentPx: number | 'unset' | undefined;
  const indentUnsupportedAttrs: Record<string, boolean> = {};

  for (const attr of UNSUPPORTED_INDENT_ATTRIBUTES) {
    const raw = wordAttr(ind, attr);

    if (raw !== undefined) {
      indentUnsupportedAttrs[attr] = isNonZeroXmlAttr(raw);
    }
  }

  const rawEnd = wordAttr(ind, 'end') ?? wordAttr(ind, 'right');

  if (rawEnd !== undefined && rawEnd.trim() !== '') {
    const twips = Number(rawEnd);

    if (!Number.isFinite(twips) || twips < 0) {
      indentUnsupportedAttrs.end = true;
    } else if (twips === 0) {
      indentEndPx = 'unset';
      indentUnsupportedAttrs.end = false;
    } else {
      indentEndPx = twips / 15;
      indentUnsupportedAttrs.end = false;
    }
  }

  if (!isListItem) {
    const rawStart = wordAttr(ind, 'start') ?? wordAttr(ind, 'left');

    if (rawStart !== undefined && rawStart.trim() !== '') {
      const twips = Number(rawStart);

      if (!Number.isFinite(twips) || twips < 0) {
        indentUnsupportedAttrs.start = true;
      } else if (twips === 0) {
        indentPx = 'unset';
        indentUnsupportedAttrs.start = false;
      } else {
        indentPx = twips / 15;
        indentUnsupportedAttrs.start = false;
      }
    }

    const rawHanging = wordAttr(ind, 'hanging');
    const rawFirstLine = wordAttr(ind, 'firstLine');
    let parsedHanging: number | undefined;
    let parsedFirstLine: number | undefined;

    if (rawHanging !== undefined && rawHanging.trim() !== '') {
      const twips = Number(rawHanging);

      if (!Number.isFinite(twips) || twips < 0) {
        indentUnsupportedAttrs.hanging = true;
      } else {
        parsedHanging = twips;
        indentUnsupportedAttrs.hanging = false;
      }
    }

    if (rawFirstLine !== undefined && rawFirstLine.trim() !== '') {
      const twips = Number(rawFirstLine);

      if (!Number.isFinite(twips) || twips < 0) {
        indentUnsupportedAttrs.firstLine = true;
      } else {
        parsedFirstLine = twips;
        indentUnsupportedAttrs.firstLine = false;
      }
    }

    if (parsedHanging !== undefined && parsedHanging > 0) {
      firstLineIndentPx = -(parsedHanging / 15);
    } else if (parsedFirstLine !== undefined && parsedFirstLine > 0) {
      firstLineIndentPx = parsedFirstLine / 15;
    } else if (parsedHanging === 0 || parsedFirstLine === 0) {
      firstLineIndentPx = 'unset';
    }
  }

  return {
    ...(firstLineIndentPx !== undefined ? { firstLineIndentPx } : {}),
    ...(indentEndPx !== undefined ? { indentEndPx } : {}),
    ...(indentPx !== undefined ? { indentPx } : {}),
    ...(Object.keys(indentUnsupportedAttrs).length > 0
      ? { indentUnsupportedAttrs }
      : {}),
  };
};

const readParagraphLineSpacing = (
  spacing: XmlElement | undefined
): Readonly<{
  lineHeight?: number;
  lineHeightUnsupported?: boolean;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
}> => {
  if (!spacing) return {};

  let lineHeight: number | undefined;
  let lineHeightUnsupported: boolean | undefined;
  let spaceBeforePx: number | undefined;
  let spaceAfterPx: number | undefined;

  const rawBefore = wordAttr(spacing, 'before');

  if (rawBefore !== undefined && rawBefore.trim() !== '') {
    const twips = Number(rawBefore);

    if (Number.isFinite(twips) && twips >= 0) {
      spaceBeforePx = twips / 15;
    }
  }

  const rawAfter = wordAttr(spacing, 'after');

  if (rawAfter !== undefined && rawAfter.trim() !== '') {
    const twips = Number(rawAfter);

    if (Number.isFinite(twips) && twips >= 0) {
      spaceAfterPx = twips / 15;
    }
  }

  const rawLine = wordAttr(spacing, 'line');

  if (rawLine !== undefined && rawLine.trim() !== '') {
    const lineRule = (wordAttr(spacing, 'lineRule') ?? 'auto')
      .trim()
      .toLowerCase();
    const numeric = Number(rawLine);

    if (lineRule === 'auto' && Number.isFinite(numeric) && numeric > 0) {
      lineHeight = numeric / 240;
      lineHeightUnsupported = false;
    } else {
      lineHeight = undefined;
      lineHeightUnsupported = true;
    }
  }

  return {
    ...(lineHeight !== undefined ? { lineHeight } : {}),
    ...(lineHeightUnsupported !== undefined ? { lineHeightUnsupported } : {}),
    ...(spaceAfterPx !== undefined ? { spaceAfterPx } : {}),
    ...(spaceBeforePx !== undefined ? { spaceBeforePx } : {}),
  };
};

const HEADING_STYLE_NAME_RE = /^heading\s*([1-6])$/i;
const HEADING_STYLE_ID_RE = /^Heading([1-6])$/i;
const QUOTE_STYLE_NAMES = new Set(['block text', 'intense quote', 'quote']);
const QUOTE_STYLE_IDS = new Set(['BlockText', 'IntenseQuote', 'Quote']);
const PREFORMATTED_STYLE_NAMES = new Set(['html preformatted']);
const PREFORMATTED_STYLE_IDS = new Set(['HTMLPreformatted']);
const PLATE_LOOK_RE = /^Plate Look(?: \d+)?$/i;
const PLATE_LOOK_TABLE_RE = /^Plate Look Table(?: \d+)?$/i;
const HTML_CODE_RE = /^HTML Code(?: \d+)?$/i;
const HTML_KBD_RE = /^HTML Keyboard(?: \d+)?$/i;
const HTML_CODE_KBD_RE = /^HTML Code Keyboard(?: \d+)?$/i;
const HYPERLINK_RE = /^Hyperlink(?: \d+)?$/i;
const NORMAL_NAMES = new Set([
  'default paragraph font',
  'footnote reference',
  'footnote text',
  'normal',
  'normal (web)',
]);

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
  styleElement: XmlElement;
  type: 'character' | 'numbering' | 'paragraph' | 'table';
}>;

const classifyStyle = (
  id: string,
  name: string | undefined,
  pPr: XmlElement | undefined,
  nameHasValPrefixNamespace: boolean,
  type: RawStyle['type'] = 'paragraph'
): WordStyleSemantic | undefined => {
  const normalizedName = name?.trim();
  const matchNameOrId = (nameRe: RegExp, idRe: RegExp) =>
    normalizedName ? nameRe.test(normalizedName) : idRe.test(id);

  if (type === 'table') {
    return matchNameOrId(PLATE_LOOK_TABLE_RE, /^PlateLookTable\d*$/i)
      ? { kind: 'presentation-look' }
      : undefined;
  }
  if (matchNameOrId(PLATE_LOOK_RE, /^PlateLook\d*$/i)) {
    return { kind: 'presentation-look' };
  }
  if (!nameHasValPrefixNamespace) {
    if (matchNameOrId(HTML_CODE_KBD_RE, /^HTMLCodeKeyboard\d*$/i)) {
      return { kind: 'code-kbd' };
    }
    if (matchNameOrId(HTML_CODE_RE, /^HTMLCode\d*$/i)) {
      return { kind: 'code' };
    }
    if (matchNameOrId(HTML_KBD_RE, /^HTMLKeyboard\d*$/i)) {
      return { kind: 'kbd' };
    }
  }
  if (matchNameOrId(HYPERLINK_RE, HYPERLINK_RE)) {
    return { kind: 'hyperlink' };
  }
  const headingMatch = normalizedName
    ? HEADING_STYLE_NAME_RE.exec(normalizedName)
    : HEADING_STYLE_ID_RE.exec(id);

  if (headingMatch) {
    return {
      kind: 'heading',
      level: Number(headingMatch[1]) as 1 | 2 | 3 | 4 | 5 | 6,
    };
  }
  const outlineLvl = wordAttr(wordChild(pPr, 'outlineLvl'), 'val');

  if (outlineLvl !== undefined) {
    const level = Number(outlineLvl) + 1;

    if (Number.isInteger(level) && level >= 1 && level <= 6) {
      return { kind: 'heading', level: level as 1 | 2 | 3 | 4 | 5 | 6 };
    }
  }
  if (
    normalizedName
      ? QUOTE_STYLE_NAMES.has(normalizedName.toLowerCase())
      : QUOTE_STYLE_IDS.has(id)
  ) {
    return { kind: 'blockquote' };
  }
  if (
    normalizedName
      ? PREFORMATTED_STYLE_NAMES.has(normalizedName.toLowerCase())
      : PREFORMATTED_STYLE_IDS.has(id)
  ) {
    return { kind: 'codeBlock' };
  }
  if (
    (normalizedName && NORMAL_NAMES.has(normalizedName.toLowerCase())) ||
    id === 'Normal' ||
    id === 'DefaultParagraphFont' ||
    id === 'FootnoteReference' ||
    id === 'FootnoteText'
  ) {
    return { kind: 'normal' };
  }

  return undefined;
};

type PartialRunFormat = {
  backgroundColor?: WordColor;
  bold?: boolean;
  caps?: boolean;
  characterSpacing?: boolean;
  code?: boolean;
  color?: WordColor;
  doubleStrike?: boolean;
  fontFamily?: boolean;
  fontSize?: boolean;
  hidden?: boolean;
  highlight?: WordColor | Readonly<{ kind: 'mark' }>;
  italic?: boolean;
  kbd?: boolean;
  script?: 'sub' | 'sup';
  smallCaps?: boolean;
  strikethrough?: boolean;
  underline?: boolean;
  vanish?: boolean;
  webHidden?: boolean;
};

type PartialParagraphFormat = {
  align?: DocxBlockProps['align'] | 'unset';
  alignUnsupported?: boolean;
  firstLineIndentPx?: number | 'unset';
  hasBackground?: boolean;
  indentEndPx?: number | 'unset';
  indentPx?: number | 'unset';
  indentUnsupportedAttrs?: Readonly<Record<string, boolean>>;
  lineHeight?: number;
  lineHeightUnsupported?: boolean;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
};

const readRunPr = (
  rPr: XmlElement | undefined,
  includeUnsupported: boolean
): PartialRunFormat => {
  if (!rPr) return {};
  const result: PartialRunFormat = {};
  const bold = toggleState(wordChild(rPr, 'b'));

  if (bold !== undefined) result.bold = bold;
  const italic = toggleState(wordChild(rPr, 'i'));

  if (italic !== undefined) result.italic = italic;
  const strike = toggleState(wordChild(rPr, 'strike'));

  if (strike !== undefined) result.strikethrough = strike;
  const dstrike = toggleState(wordChild(rPr, 'dstrike'));

  if (dstrike !== undefined) result.doubleStrike = dstrike;
  const u = wordChild(rPr, 'u');

  if (u) {
    const uVal = wordAttr(u, 'val')?.toLowerCase();

    result.underline = uVal !== 'none';
  }
  const vert = wordAttr(wordChild(rPr, 'vertAlign'), 'val')?.toLowerCase();

  if (vert === 'superscript') result.script = 'sup';
  else if (vert === 'subscript') result.script = 'sub';

  const vanish = toggleState(wordChild(rPr, 'vanish'));
  const webHidden = toggleState(wordChild(rPr, 'webHidden'));

  if (vanish !== undefined || webHidden !== undefined) {
    result.hidden = Boolean(vanish || webHidden);
  }

  const colorEl = wordChild(rPr, 'color');

  if (colorEl) result.color = readWordColor(colorEl);
  const highlightEl = wordChild(rPr, 'highlight');

  if (highlightEl) result.highlight = readWordHighlight(highlightEl);
  const shdEl = wordChild(rPr, 'shd');

  if (shdEl) result.backgroundColor = readWordShading(shdEl);

  if (includeUnsupported) {
    const caps = toggleState(wordChild(rPr, 'caps'));

    if (caps !== undefined) result.caps = caps;
    const smallCaps = toggleState(wordChild(rPr, 'smallCaps'));

    if (smallCaps !== undefined) result.smallCaps = smallCaps;
    if (wordChild(rPr, 'sz')) result.fontSize = true;
    const rFonts = wordChild(rPr, 'rFonts');

    if (
      rFonts &&
      (wordAttr(rFonts, 'ascii') ||
        wordAttr(rFonts, 'hAnsi') ||
        wordAttr(rFonts, 'cs') ||
        wordAttr(rFonts, 'eastAsia'))
    ) {
      result.fontFamily = true;
    }
    const spacing = wordChild(rPr, 'spacing');

    if (spacing) {
      const val = wordAttr(spacing, 'val');

      if (val !== undefined && Number(val) !== 0) {
        result.characterSpacing = true;
      }
    }
  }

  return result;
};

const mergeRunFormat = (
  base: PartialRunFormat,
  override: PartialRunFormat,
  xorToggles: boolean
): PartialRunFormat => {
  const next: PartialRunFormat = { ...base };
  const applyToggle = (
    key:
      | 'bold'
      | 'caps'
      | 'doubleStrike'
      | 'italic'
      | 'smallCaps'
      | 'strikethrough'
  ) => {
    const over = override[key];

    if (over === undefined) return;
    if (xorToggles && over && base[key]) {
      next[key] = false;
    } else {
      next[key] = over;
    }
  };

  applyToggle('bold');
  applyToggle('italic');
  applyToggle('strikethrough');
  applyToggle('doubleStrike');
  applyToggle('caps');
  applyToggle('smallCaps');

  if (override.underline !== undefined) next.underline = override.underline;
  if (override.script !== undefined) next.script = override.script;
  if (override.hidden !== undefined) next.hidden = override.hidden;
  if (override.color !== undefined) next.color = override.color;
  if (override.highlight !== undefined) next.highlight = override.highlight;
  if (override.backgroundColor !== undefined) {
    next.backgroundColor = override.backgroundColor;
  }
  if (override.code !== undefined) next.code = override.code;
  if (override.kbd !== undefined) next.kbd = override.kbd;
  if (override.fontSize !== undefined) next.fontSize = override.fontSize;
  if (override.fontFamily !== undefined) next.fontFamily = override.fontFamily;
  if (override.characterSpacing !== undefined) {
    next.characterSpacing = override.characterSpacing;
  }

  return next;
};

const readParagraphPr = (
  pPr: XmlElement | undefined,
  isListItem: boolean
): PartialParagraphFormat => {
  if (!pPr) return {};
  const result: PartialParagraphFormat = {};
  const jc = wordAttr(wordChild(pPr, 'jc'), 'val')?.toLowerCase();

  if (jc) {
    const drawn = DRAWN_ALIGNMENTS.get(jc);

    if (drawn) {
      result.align = drawn;
      result.alignUnsupported = false;
    } else if (UNSET_ALIGNMENTS.has(jc)) {
      result.align = 'unset';
      result.alignUnsupported = false;
    } else {
      result.align = undefined;
      result.alignUnsupported = true;
    }
  }
  if (readWordShading(wordChild(pPr, 'shd')).kind !== 'unset') {
    result.hasBackground = true;
  }
  const indent = readParagraphIndent(wordChild(pPr, 'ind'), isListItem);

  if (indent.indentPx !== undefined) result.indentPx = indent.indentPx;
  if (indent.indentEndPx !== undefined) result.indentEndPx = indent.indentEndPx;
  if (indent.firstLineIndentPx !== undefined) {
    result.firstLineIndentPx = indent.firstLineIndentPx;
  }
  if (indent.indentUnsupportedAttrs) {
    result.indentUnsupportedAttrs = indent.indentUnsupportedAttrs;
  }

  const spacing = readParagraphLineSpacing(wordChild(pPr, 'spacing'));

  if (spacing.lineHeight !== undefined) {
    result.lineHeight = spacing.lineHeight;
    result.lineHeightUnsupported = false;
  } else if (spacing.lineHeightUnsupported) {
    result.lineHeight = undefined;
    result.lineHeightUnsupported = true;
  }
  if (spacing.spaceBeforePx !== undefined) {
    result.spaceBeforePx = spacing.spaceBeforePx;
  }
  if (spacing.spaceAfterPx !== undefined) {
    result.spaceAfterPx = spacing.spaceAfterPx;
  }

  return result;
};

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
  nameValPrefixWarning?: boolean;
}>;

export type WordStyleIndex = Readonly<{
  hasTableStyleShading: (styleId: string | undefined) => boolean;
  isPresentationTableStyle: (styleId: string | undefined) => boolean;
  mayParagraphDraw: (styleId: string | undefined) => boolean;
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

const setsAnyShading = (styleElement: XmlElement): boolean =>
  xmlElements(styleElement).some(
    (el) => isWordElement(el, 'shd') && readWordShading(el).kind !== 'unset'
  );

const drawsParagraphProperties = (pPr: XmlElement | undefined): boolean => {
  if (!pPr) return false;

  return Boolean(
    wordChild(pPr, 'numPr') || wordChild(pPr, 'pBdr') || wordChild(pPr, 'shd')
  );
};

/**
 * Parse `word/styles.xml` into an inheritance-resolving index supporting
 * `docDefaults` -> `styles.xml` `basedOn` chains -> direct `pPr`/`rPr`.
 */
export const createWordStyleIndex = (
  stylesDoc: XmlDocument | undefined
): WordStyleIndex => {
  const stylesById = new Map<string, RawStyle>();
  let defaultParagraphStyleId: string | undefined;
  let defaultCharacterStyleId: string | undefined;
  let defaultTableStyleId: string | undefined;
  let docDefaultsPPr: XmlElement | undefined;
  let docDefaultsRPr: XmlElement | undefined;

  if (stylesDoc) {
    const docDefaults = wordChild(stylesDoc.root, 'docDefaults');

    docDefaultsPPr = wordChild(wordChild(docDefaults, 'pPrDefault'), 'pPr');
    docDefaultsRPr = wordChild(wordChild(docDefaults, 'rPrDefault'), 'rPr');

    for (const styleEl of xmlChildElements(stylesDoc.root)) {
      if (!isWordElement(styleEl, 'style')) continue;
      const id = wordAttr(styleEl, 'styleId');

      if (!id) continue;
      const rawType = wordAttr(styleEl, 'type') ?? 'paragraph';
      const type =
        rawType === 'character' ||
        rawType === 'numbering' ||
        rawType === 'table'
          ? rawType
          : 'paragraph';
      const nameEl = wordChild(styleEl, 'name');
      const name = wordAttr(nameEl, 'val');
      const nameHasValPrefixNamespace = Boolean(
        nameEl?.attributes.some(
          (attr) =>
            attr.uri === 'http://www.w3.org/2000/xmlns/' && attr.local === 'val'
        )
      );
      const basedOn = wordAttr(wordChild(styleEl, 'basedOn'), 'val');
      const pPr = wordChild(styleEl, 'pPr');
      const rPr = wordChild(styleEl, 'rPr');
      const isDefault =
        wordAttr(styleEl, 'default') === '1' ||
        wordAttr(styleEl, 'default')?.toLowerCase() === 'true';

      if (type === 'paragraph' && isDefault) {
        defaultParagraphStyleId = id;
      } else if (type === 'character' && isDefault) {
        defaultCharacterStyleId = id;
      } else if (type === 'table' && isDefault) {
        defaultTableStyleId = id;
      }

      stylesById.set(id, {
        ...(basedOn ? { basedOn } : {}),
        id,
        isDefault,
        ...(name ? { name } : {}),
        nameHasValPrefixNamespace,
        ...(pPr ? { pPr } : {}),
        ...(rPr ? { rPr } : {}),
        semantic: classifyStyle(id, name, pPr, nameHasValPrefixNamespace, type),
        styleElement: styleEl,
        type,
      });
    }
  }

  const collectChain = (startId: string | undefined): RawStyle[] => {
    const chain: RawStyle[] = [];
    const seen = new Set<string>();
    let current = startId;

    while (current && !seen.has(current)) {
      seen.add(current);
      const style = stylesById.get(current);

      if (!style) break;
      chain.push(style);
      current = style.basedOn;
    }

    return chain.reverse();
  };

  const tableShadingCache = new Map<string, boolean>();
  const hasTableStyleShading = (styleId: string | undefined): boolean => {
    const resolvedId =
      styleId ??
      (defaultTableStyleId && defaultTableStyleId !== 'TableNormal'
        ? defaultTableStyleId
        : undefined);

    if (!resolvedId) return false;
    const cached = tableShadingCache.get(resolvedId);

    if (cached !== undefined) return cached;
    const chain = collectChain(resolvedId);
    const result = chain.some(
      (style) =>
        style.semantic?.kind !== 'presentation-look' &&
        setsAnyShading(style.styleElement)
    );

    tableShadingCache.set(resolvedId, result);

    return result;
  };
  const isPresentationTableStyle = (styleId: string | undefined): boolean =>
    styleId !== undefined &&
    stylesById.get(styleId)?.semantic?.kind === 'presentation-look';

  const paragraphDrawsCache = new Map<string, boolean>();
  const docDefaultsDraws = drawsParagraphProperties(docDefaultsPPr);
  const mayParagraphDraw = (styleId: string | undefined): boolean => {
    if (docDefaultsDraws) return true;
    const targetId = styleId ?? defaultParagraphStyleId;

    if (!targetId) return false;
    const cached = paragraphDrawsCache.get(targetId);

    if (cached !== undefined) return cached;
    const style = stylesById.get(targetId);

    if (!style) {
      paragraphDrawsCache.set(targetId, true);

      return true;
    }
    const result = collectChain(targetId).some((item) =>
      drawsParagraphProperties(item.pPr)
    );

    paragraphDrawsCache.set(targetId, result);

    return result;
  };

  const docDefaultVanish = Boolean(
    toggleState(wordChild(docDefaultsRPr, 'vanish'))
  );
  const docDefaultWebHidden = Boolean(
    toggleState(wordChild(docDefaultsRPr, 'webHidden'))
  );
  const resolveChainHidden = (
    chain: readonly RawStyle[],
    base: Readonly<{ vanish: boolean; webHidden: boolean }>
  ): { vanish: boolean; webHidden: boolean } => {
    let { vanish, webHidden } = base;

    for (const style of chain) {
      if (!style.rPr) continue;
      const v = toggleState(wordChild(style.rPr, 'vanish'));
      const w = toggleState(wordChild(style.rPr, 'webHidden'));

      if (v !== undefined) vanish = v;
      if (w !== undefined) webHidden = w;
    }

    return { vanish, webHidden };
  };

  const resolveParagraph = (
    pPr: XmlElement | undefined,
    isListItem: boolean
  ): ResolvedParagraphStyle => {
    const styleId = wordAttr(wordChild(pPr, 'pStyle'), 'val');
    const chain = collectChain(styleId);
    const hiddenChain =
      styleId !== undefined ? chain : collectChain(defaultParagraphStyleId);
    const paraHidden = resolveChainHidden(hiddenChain, {
      vanish: docDefaultVanish,
      webHidden: docDefaultWebHidden,
    });

    let headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
    let isBlockquote = false;
    let isCodeBlock = false;
    const mergedP: PartialParagraphFormat = {};
    let mergedStyleRun: PartialRunFormat = {
      vanish: paraHidden.vanish,
      webHidden: paraHidden.webHidden,
    };

    for (const style of chain) {
      if (style.semantic?.kind === 'heading') {
        headingLevel = style.semantic.level;
      } else if (style.semantic?.kind === 'blockquote') {
        isBlockquote = true;
      } else if (style.semantic?.kind === 'codeBlock') {
        isCodeBlock = true;
      }

      // Built-in structural styles carry presentation look, not direct user
      // marks; custom user styles inherit and report their formatting.
      const isStructural = style.semantic !== undefined;

      if (style.pPr) {
        const part = readParagraphPr(style.pPr, isListItem);

        if (!isStructural) {
          const prevIndentAttrs = mergedP.indentUnsupportedAttrs;

          Object.assign(mergedP, part);
          if (prevIndentAttrs || part.indentUnsupportedAttrs) {
            mergedP.indentUnsupportedAttrs = {
              ...prevIndentAttrs,
              ...part.indentUnsupportedAttrs,
            };
          }
        } else if (part.hasBackground) {
          mergedP.hasBackground = true;
        }
      }
      if (style.rPr) {
        if (!isStructural) {
          mergedStyleRun = mergeRunFormat(
            mergedStyleRun,
            readRunPr(style.rPr, true),
            false
          );
        } else {
          // Hidden flags are resolved independently below across the full style chain.
        }
      }
    }

    // Also classify unregistered built-in styleIds (e.g. fixtures without styles.xml).
    if (!styleId) {
      // No paragraph style referenced.
    } else if (chain.length === 0) {
      const fallbackSemantic = classifyStyle(styleId, undefined, pPr, false);

      if (fallbackSemantic?.kind === 'heading') {
        headingLevel = fallbackSemantic.level;
      } else if (fallbackSemantic?.kind === 'blockquote') {
        isBlockquote = true;
      } else if (fallbackSemantic?.kind === 'codeBlock') {
        isCodeBlock = true;
      }
    }

    // Direct outlineLvl on pPr also marks a heading when no style set one.
    if (headingLevel === undefined) {
      const outline = wordAttr(wordChild(pPr, 'outlineLvl'), 'val');

      if (outline !== undefined) {
        const level = Number(outline) + 1;

        if (Number.isInteger(level) && level >= 1 && level <= 6) {
          headingLevel = level as 1 | 2 | 3 | 4 | 5 | 6;
        }
      }
    }

    const directP = readParagraphPr(pPr, isListItem);
    mergedStyleRun.vanish = paraHidden.vanish;
    mergedStyleRun.webHidden = paraHidden.webHidden;
    const mergedIndentAttrs = {
      ...mergedP.indentUnsupportedAttrs,
      ...directP.indentUnsupportedAttrs,
    };
    const hasUnsupportedIndent = Object.values(mergedIndentAttrs).some(Boolean);
    const finalP: PartialParagraphFormat = {
      ...mergedP,
      ...directP,
      hasBackground: Boolean(mergedP.hasBackground || directP.hasBackground),
    };
    const dropped: WordDroppedFeature[] = [];

    if (finalP.alignUnsupported && !isCodeBlock) dropped.push('alignment');
    if (finalP.hasBackground && !isCodeBlock) dropped.push('background-color');
    if (hasUnsupportedIndent && !isCodeBlock) dropped.push('indent');
    if (finalP.lineHeightUnsupported && !isCodeBlock) {
      dropped.push('line-height');
    }

    return {
      ...(finalP.align && finalP.align !== 'unset'
        ? { align: finalP.align }
        : {}),
      dropped,
      ...(finalP.firstLineIndentPx !== undefined &&
      finalP.firstLineIndentPx !== 'unset' &&
      !isCodeBlock
        ? { firstLineIndentPx: finalP.firstLineIndentPx }
        : {}),
      ...(headingLevel === undefined ? {} : { headingLevel }),
      ...(finalP.indentEndPx !== undefined &&
      finalP.indentEndPx !== 'unset' &&
      !isCodeBlock
        ? { indentEndPx: finalP.indentEndPx }
        : {}),
      ...(finalP.indentPx !== undefined &&
      finalP.indentPx !== 'unset' &&
      !isCodeBlock
        ? { indentPx: finalP.indentPx }
        : {}),
      isBlockquote,
      isCodeBlock,
      ...(finalP.lineHeight !== undefined && !isCodeBlock
        ? { lineHeight: finalP.lineHeight }
        : {}),
      ...(styleId ? { paragraphStyleId: styleId } : {}),
      ...(finalP.spaceAfterPx !== undefined && !isCodeBlock
        ? { spaceAfterPx: finalP.spaceAfterPx }
        : {}),
      ...(finalP.spaceBeforePx !== undefined && !isCodeBlock
        ? { spaceBeforePx: finalP.spaceBeforePx }
        : {}),
      styleRunFormat: mergedStyleRun,
    };
  };

  const resolveRun = (
    rPr: XmlElement | undefined,
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    containerBackgroundHex?: string
  ): ResolvedRunStyle => {
    const rStyleId = wordAttr(wordChild(rPr, 'rStyle'), 'val');
    const charChain = collectChain(rStyleId);
    const charHiddenChain =
      rStyleId !== undefined
        ? charChain
        : collectChain(defaultCharacterStyleId);
    const paraVanish = Boolean(paragraphStyle.styleRunFormat.vanish);
    const paraWebHidden = Boolean(paragraphStyle.styleRunFormat.webHidden);
    const charHidden = resolveChainHidden(charHiddenChain, {
      vanish: paraVanish,
      webHidden: paraWebHidden,
    });
    const directVanish = toggleState(wordChild(rPr, 'vanish'));
    const directWebHidden = toggleState(wordChild(rPr, 'webHidden'));
    let format: PartialRunFormat = { ...paragraphStyle.styleRunFormat };
    let nameValPrefixWarning = false;

    for (const style of charChain) {
      if (style.nameHasValPrefixNamespace) {
        nameValPrefixWarning = true;
      }
      if (style.semantic?.kind === 'code') {
        format.code = true;
      } else if (style.semantic?.kind === 'kbd') {
        format.kbd = true;
      } else if (style.semantic?.kind === 'code-kbd') {
        format.code = true;
        format.kbd = true;
      } else if (style.semantic === undefined && style.rPr) {
        format = mergeRunFormat(format, readRunPr(style.rPr, true), false);
      } else if (style.rPr) {
        const vanish = toggleState(wordChild(style.rPr, 'vanish'));
        const webHidden = toggleState(wordChild(style.rPr, 'webHidden'));

        if (vanish !== undefined || webHidden !== undefined) {
          format.hidden = Boolean(vanish || webHidden);
        }
      }
    }

    if (rStyleId && charChain.length === 0) {
      const fallback = classifyStyle(rStyleId, undefined, undefined, false);

      if (fallback?.kind === 'code') format = { ...format, code: true };
      else if (fallback?.kind === 'kbd') format = { ...format, kbd: true };
      else if (fallback?.kind === 'code-kbd') {
        format = { ...format, code: true, kbd: true };
      }
    }

    // Apply direct run properties (OOXML XOR toggles apply against style toggles).
    const direct = readRunPr(rPr, true);
    const resolved = mergeRunFormat(format, direct, true);
    const effectiveVanish = directVanish ?? charHidden.vanish;
    const effectiveWebHidden = directWebHidden ?? charHidden.webHidden;
    const dropped: WordDroppedFeature[] = [];

    if (effectiveVanish || effectiveWebHidden) {
      return {
        dropped,
        hidden: true,
        marks: {},
        ...(nameValPrefixWarning ? { nameValPrefixWarning } : {}),
      };
    }

    const marks: {
      backgroundColor?: string;
      bold?: boolean;
      code?: boolean;
      color?: string;
      highlight?: boolean;
      italic?: boolean;
      kbd?: boolean;
      script?: 'sub' | 'sup';
      strikethrough?: boolean;
      underline?: boolean;
    } = {};

    if (resolved.bold) marks.bold = true;
    if (resolved.italic) marks.italic = true;
    if (resolved.underline && !inHyperlink) marks.underline = true;
    if (resolved.strikethrough) marks.strikethrough = true;
    if (resolved.code) marks.code = true;
    if (resolved.kbd) marks.kbd = true;
    if (resolved.script) marks.script = resolved.script;

    // Highlight vs shading precedence: highlight wins over shading.
    let hasOwnBackground = false;
    const hl = resolved.highlight;
    const shd = resolved.backgroundColor;

    if (hl && hl.kind === 'mark') {
      marks.highlight = true;
      hasOwnBackground = true;
      if (shd && shd.kind !== 'unset') dropped.push('background-color');
    } else if (hl && hl.kind === 'value') {
      marks.backgroundColor = `#${hl.hex}`;
      hasOwnBackground = true;
      if (shd && shd.kind !== 'unset') dropped.push('background-color');
    } else if (hl && hl.kind === 'unsupported') {
      dropped.push('highlight');
      if (shd && shd.kind === 'value') {
        marks.backgroundColor = `#${shd.hex}`;
        hasOwnBackground = true;
      } else if (shd && shd.kind === 'unsupported') {
        dropped.push('background-color');
      }
    } else if (shd && shd.kind === 'value') {
      marks.backgroundColor = `#${shd.hex}`;
      hasOwnBackground = true;
    } else if (shd && shd.kind === 'unsupported') {
      dropped.push('background-color');
    }

    // Text color with low-contrast guard (< 1.5:1 against white or preserved cell background).
    const col = resolved.color;

    if (col && col.kind === 'value') {
      const readable = containerBackgroundHex
        ? isReadableOnBackground(col.hex, containerBackgroundHex)
        : isReadableOnWhite(col.hex);

      if (hasOwnBackground || readable) {
        marks.color = `#${col.hex}`;
      } else {
        dropped.push('text-color');
      }
    } else if (col && col.kind === 'unsupported') {
      dropped.push('text-color');
    }

    if (resolved.doubleStrike) dropped.push('double-strike');
    if (resolved.caps) dropped.push('caps');
    if (resolved.smallCaps) dropped.push('small-caps');
    if (resolved.fontSize) dropped.push('font-size');
    if (resolved.fontFamily) dropped.push('font-family');
    if (resolved.characterSpacing) dropped.push('character-spacing');

    return {
      dropped,
      hidden: false,
      marks,
      ...(nameValPrefixWarning ? { nameValPrefixWarning } : {}),
    };
  };

  return Object.freeze({
    hasTableStyleShading,
    isPresentationTableStyle,
    mayParagraphDraw,
    resolveParagraph,
    resolveRun,
  });
};

export const isEmptyXmlStory = (
  story: XmlElement,
  mayParagraphDraw: (styleId: string | undefined) => boolean
): boolean => {
  const invisibleMarkers = new Set([
    'bookmarkEnd',
    'bookmarkStart',
    'commentRangeEnd',
    'commentRangeStart',
    'permEnd',
    'permStart',
    'proofErr',
  ]);

  return xmlChildElements(story).every((paragraph) => {
    if (!isWordElement(paragraph, 'p')) return false;
    const pPr = wordChild(paragraph, 'pPr');
    const styleId = wordAttr(wordChild(pPr, 'pStyle'), 'val');

    if (drawsParagraphProperties(pPr) || mayParagraphDraw(styleId)) {
      return false;
    }

    return xmlChildElements(paragraph).every((child) => {
      if (!isWordElement(child)) return false;
      if (child.local === 'pPr' || invisibleMarkers.has(child.local)) {
        return true;
      }
      if (child.local === 'r') {
        return xmlChildElements(child).every(
          (runChild) =>
            isWordElement(runChild, 'rPr') ||
            (isWordElement(runChild, 't') &&
              runChild.children.every(
                (n) => n.kind === 'text' && n.value === ''
              ))
        );
      }

      return false;
    });
  });
};

const NOTE_SEPARATORS = new Set(['continuationSeparator', 'separator']);

export const xmlPartHoldsNotes = (
  partDoc: XmlDocument,
  mayParagraphDraw: (styleId: string | undefined) => boolean
): boolean =>
  xmlChildElements(partDoc.root).some((element) => {
    if (
      !isWordElement(element, 'footnote') &&
      !isWordElement(element, 'endnote')
    ) {
      return false;
    }
    const type = wordAttr(element, 'type');

    if (type && NOTE_SEPARATORS.has(type)) return false;

    return (
      type !== 'continuationNotice' ||
      !isEmptyXmlStory(element, mayParagraphDraw)
    );
  });

export const findXmlNoteElements = (
  partDoc: XmlDocument,
  kind: 'endnote' | 'footnote'
): ReadonlyArray<Readonly<{ element: XmlElement; id: string }>> => {
  const notes: Array<Readonly<{ element: XmlElement; id: string }>> = [];

  for (const element of xmlChildElements(partDoc.root)) {
    if (!isWordElement(element, kind)) continue;
    const type = wordAttr(element, 'type');

    if (type && (NOTE_SEPARATORS.has(type) || type === 'continuationNotice')) {
      continue;
    }
    const id = wordAttr(element, 'id');

    if (id !== undefined) notes.push({ element, id });
  }

  return notes;
};
