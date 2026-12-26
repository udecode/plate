import {
  relativeLuminance,
  WORD_HIGHLIGHT_COLORS,
} from '../../internal/colors';
import {
  isToggleDisabled,
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  XMLNS_NAMESPACE,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';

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

export type WordColor =
  | Readonly<{ hex: string; kind: 'value' }>
  | Readonly<{ kind: 'unset' }>
  | Readonly<{ kind: 'unsupported' }>;

export type WordStyleSemantic =
  | { kind: 'blockquote' }
  | { kind: 'code' }
  | { kind: 'code-kbd' }
  | { kind: 'codeBlock' }
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { kind: 'hyperlink' }
  | { kind: 'kbd' }
  | { kind: 'normal' }
  | { kind: 'presentation-look' };

export type RawStyle = Readonly<{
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

export type ParsedStylesSheet = Readonly<{
  defaultCharacterStyleId?: string;
  defaultParagraphStyleId?: string;
  defaultTableStyleId?: string;
  docDefaultsPPr?: XmlElement;
  docDefaultsRPr?: XmlElement;
  stylesById: Map<string, RawStyle>;
}>;

const HEX_COLOR = /^[\da-f]{6}$/i;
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

export const readWordHighlight = (
  element: XmlElement | undefined
): WordColor | Readonly<{ kind: 'mark' }> => {
  if (!element) return UNSET_COLOR;
  const val = wordAttr(element, 'val');

  if (val === undefined || val === 'none') return UNSET_COLOR;
  if (val === 'yellow') return Object.freeze({ kind: 'mark' });
  const hex = WORD_HIGHLIGHT_COLORS.get(val);

  return hex ? colorValue(hex) : UNSUPPORTED_COLOR;
};

export const isReadableOnWhite = (hex: string) =>
  1.05 / (relativeLuminance(hex) + 0.05) >= 1.5;

export const isReadableOnBackground = (hex: string, backgroundHex: string) => {
  const fg = relativeLuminance(hex);
  const bg = relativeLuminance(backgroundHex);

  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 1.5;
};

export const toggleState = (
  element: XmlElement | undefined
): boolean | undefined =>
  element ? !isToggleDisabled(wordAttr(element, 'val')) : undefined;

export const setsAnyShading = (styleElement: XmlElement): boolean =>
  xmlElements(styleElement).some(
    (el) => isWordElement(el, 'shd') && readWordShading(el).kind !== 'unset'
  );

type StyleClassifyRule = Readonly<{
  idRe: RegExp;
  nameRe: RegExp;
  requireNoValPrefix?: boolean;
  semantic: WordStyleSemantic;
}>;

const PRE_HEADING_STYLE_RULES: readonly StyleClassifyRule[] = [
  {
    idRe: /^PlateLook\d*$/i,
    nameRe: /^Plate Look(?: \d+)?$/i,
    semantic: { kind: 'presentation-look' },
  },
  {
    idRe: /^HTMLCodeKeyboard\d*$/i,
    nameRe: /^HTML Code Keyboard(?: \d+)?$/i,
    requireNoValPrefix: true,
    semantic: { kind: 'code-kbd' },
  },
  {
    idRe: /^HTMLCode\d*$/i,
    nameRe: /^HTML Code(?: \d+)?$/i,
    requireNoValPrefix: true,
    semantic: { kind: 'code' },
  },
  {
    idRe: /^HTMLKeyboard\d*$/i,
    nameRe: /^HTML Keyboard(?: \d+)?$/i,
    requireNoValPrefix: true,
    semantic: { kind: 'kbd' },
  },
  {
    idRe: /^Hyperlink(?: \d+)?$/i,
    nameRe: /^Hyperlink(?: \d+)?$/i,
    semantic: { kind: 'hyperlink' },
  },
];

const POST_HEADING_STYLE_RULES: readonly StyleClassifyRule[] = [
  {
    idRe: /^(?:BlockText|IntenseQuote|Quote)$/,
    nameRe: /^(?:block text|intense quote|quote)$/i,
    semantic: { kind: 'blockquote' },
  },
  {
    idRe: /^HTMLPreformatted$/,
    nameRe: /^html preformatted$/i,
    semantic: { kind: 'codeBlock' },
  },
];

const HEADING_STYLE_NAME_RE = /^heading\s*([1-6])$/i;
const HEADING_STYLE_ID_RE = /^Heading([1-6])$/i;
const PLATE_LOOK_TABLE_NAME_RE = /^Plate Look Table(?: \d+)?$/i;
const PLATE_LOOK_TABLE_ID_RE = /^PlateLookTable\d*$/i;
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

export const classifyStyle = (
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
    return matchNameOrId(PLATE_LOOK_TABLE_NAME_RE, PLATE_LOOK_TABLE_ID_RE)
      ? { kind: 'presentation-look' }
      : undefined;
  }
  for (const rule of PRE_HEADING_STYLE_RULES) {
    if (rule.requireNoValPrefix && nameHasValPrefixNamespace) continue;
    if (matchNameOrId(rule.nameRe, rule.idRe)) return rule.semantic;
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

  for (const rule of POST_HEADING_STYLE_RULES) {
    if (matchNameOrId(rule.nameRe, rule.idRe)) return rule.semantic;
  }

  if (
    (normalizedName && NORMAL_NAMES.has(normalizedName.toLowerCase())) ||
    NORMAL_IDS.has(id)
  ) {
    return { kind: 'normal' };
  }

  return undefined;
};

export const drawsParagraphProperties = (
  pPr: XmlElement | undefined
): boolean =>
  Boolean(
    pPr &&
    (wordChild(pPr, 'numPr') || wordChild(pPr, 'pBdr') || wordChild(pPr, 'shd'))
  );

export const parseWordStylesSheet = (
  stylesDoc: XmlDocument | undefined
): ParsedStylesSheet => {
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
          (attr) => attr.uri === XMLNS_NAMESPACE && attr.local === 'val'
        )
      );
      const basedOn = wordAttr(wordChild(styleEl, 'basedOn'), 'val');
      const pPr = wordChild(styleEl, 'pPr');
      const rPr = wordChild(styleEl, 'rPr');
      const isDefault =
        wordAttr(styleEl, 'default') === '1' ||
        wordAttr(styleEl, 'default')?.toLowerCase() === 'true';

      if (type === 'paragraph' && isDefault) defaultParagraphStyleId = id;
      else if (type === 'character' && isDefault) defaultCharacterStyleId = id;
      else if (type === 'table' && isDefault) defaultTableStyleId = id;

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

  return {
    ...(defaultCharacterStyleId ? { defaultCharacterStyleId } : {}),
    ...(defaultParagraphStyleId ? { defaultParagraphStyleId } : {}),
    ...(defaultTableStyleId ? { defaultTableStyleId } : {}),
    ...(docDefaultsPPr ? { docDefaultsPPr } : {}),
    ...(docDefaultsRPr ? { docDefaultsRPr } : {}),
    stylesById,
  };
};
