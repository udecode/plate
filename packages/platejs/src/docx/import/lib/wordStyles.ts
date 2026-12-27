import { relativeLuminance } from '../../internal/colors';
import type {
  DocxRunMarks,
  DocxBlockProps,
} from '../../internal/docxMappingTypes.internal';
import {
  readWordShading,
  type PartialRunFormat,
  toggleState,
  readRunPr,
  readParagraphPr,
  type PartialParagraphFormat,
} from '../../internal/wordProperties';
import {
  wordValue,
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

type ParsedStylesSheet = Readonly<{
  defaultCharacterStyleId?: string;
  defaultParagraphStyleId?: string;
  defaultTableStyleId?: string;
  docDefaultsPPr?: XmlElement;
  docDefaultsRPr?: XmlElement;
  stylesById: Map<string, RawStyle>;
}>;

const isReadableOnWhite = (hex: string) =>
  1.05 / (relativeLuminance(hex) + 0.05) >= 1.5;

const isReadableOnBackground = (hex: string, backgroundHex: string) => {
  const fg = relativeLuminance(hex);
  const bg = relativeLuminance(backgroundHex);

  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 1.5;
};

const setsAnyShading = (styleElement: XmlElement): boolean =>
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
  const outlineLvl = wordValue(pPr, 'outlineLvl');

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

const parseWordStylesSheet = (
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
      const basedOn = wordValue(styleEl, 'basedOn');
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

type ResolvedRunStyle = Readonly<{
  dropped: readonly WordDroppedFeature[];
  hidden: boolean;
  marks: DocxRunMarks;
  nameValPrefixWarning?: boolean;
}>;

const TOGGLE_RUN_KEYS = [
  'bold',
  'caps',
  'doubleStrike',
  'italic',
  'smallCaps',
  'strikethrough',
] as const;

const mergeRunFormat = (
  base: PartialRunFormat,
  override: PartialRunFormat,
  xor: boolean
): PartialRunFormat => {
  const next = { ...base, ...override };
  if (xor) {
    for (const key of TOGGLE_RUN_KEYS) {
      if (base[key] && override[key]) next[key] = false;
    }
  }
  return next;
};

const BOOLEAN_MARK_KEYS = [
  'bold',
  'italic',
  'strikethrough',
  'code',
  'kbd',
] as const;

const DROPPED_RUN_FLAGS: ReadonlyArray<
  readonly [keyof PartialRunFormat, WordDroppedFeature]
> = [
  ['doubleStrike', 'double-strike'],
  ['caps', 'caps'],
  ['smallCaps', 'small-caps'],
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
  ['characterSpacing', 'character-spacing'],
];

const finalizeRunStyle = (
  resolved: PartialRunFormat,
  inHyperlink: boolean,
  containerBackgroundHex: string | undefined,
  nameValPrefixWarning: boolean
): ResolvedRunStyle => {
  const dropped: WordDroppedFeature[] = [];
  const marks: { -readonly [K in keyof DocxRunMarks]: DocxRunMarks[K] } = {};

  for (const key of BOOLEAN_MARK_KEYS) {
    if (resolved[key]) marks[key] = true;
  }
  if (resolved.underline && !inHyperlink) marks.underline = true;
  if (resolved.script) marks.script = resolved.script;

  let hasOwnBackground = false;
  const hl = resolved.highlight;
  const shd = resolved.backgroundColor;

  if (hl?.kind === 'mark' || hl?.kind === 'value') {
    if (hl.kind === 'mark') marks.highlight = true;
    else marks.backgroundColor = `#${hl.hex}`;
    hasOwnBackground = true;
    if (shd && shd.kind !== 'unset') dropped.push('background-color');
  } else {
    if (hl?.kind === 'unsupported') dropped.push('highlight');
    if (shd?.kind === 'value') {
      marks.backgroundColor = `#${shd.hex}`;
      hasOwnBackground = true;
    } else if (shd?.kind === 'unsupported') {
      dropped.push('background-color');
    }
  }

  const col = resolved.color;

  if (col?.kind === 'value') {
    const readable = containerBackgroundHex
      ? isReadableOnBackground(col.hex, containerBackgroundHex)
      : isReadableOnWhite(col.hex);

    if (hasOwnBackground || readable) marks.color = `#${col.hex}`;
    else dropped.push('text-color');
  } else if (col?.kind === 'unsupported') {
    dropped.push('text-color');
  }

  for (const [key, feature] of DROPPED_RUN_FLAGS) {
    if (resolved[key]) dropped.push(feature);
  }

  return {
    dropped,
    hidden: false,
    marks,
    ...(nameValPrefixWarning ? { nameValPrefixWarning } : {}),
  };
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

const applyCharSemantic = (
  format: PartialRunFormat,
  semantic: WordStyleSemantic | undefined
): void => {
  if (semantic?.kind === 'code' || semantic?.kind === 'code-kbd') {
    format.code = true;
  }
  if (semantic?.kind === 'kbd' || semantic?.kind === 'code-kbd') {
    format.kbd = true;
  }
};

/**
 * Parse `word/styles.xml` into an inheritance-resolving index supporting
 * `docDefaults` -> `styles.xml` `basedOn` chains -> direct `pPr`/`rPr`.
 */
export const createWordStyleIndex = (
  stylesDoc: XmlDocument | undefined
): WordStyleIndex => {
  const {
    defaultCharacterStyleId,
    defaultParagraphStyleId,
    defaultTableStyleId,
    docDefaultsPPr,
    docDefaultsRPr,
    stylesById,
  } = parseWordStylesSheet(stylesDoc);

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
    const result = collectChain(resolvedId).some(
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
    const result = !stylesById.has(targetId)
      ? true
      : collectChain(targetId).some((item) =>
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
    const styleId = wordValue(pPr, 'pStyle');
    const chain = collectChain(styleId);
    const paraHidden = resolveChainHidden(
      styleId !== undefined ? chain : collectChain(defaultParagraphStyleId),
      { vanish: docDefaultVanish, webHidden: docDefaultWebHidden }
    );

    let headingLevel: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
    let isBlockquote = false;
    let isCodeBlock = false;
    const applyBlockSemantic = (semantic: WordStyleSemantic | undefined) => {
      if (semantic?.kind === 'heading') headingLevel = semantic.level;
      else if (semantic?.kind === 'blockquote') isBlockquote = true;
      else if (semantic?.kind === 'codeBlock') isCodeBlock = true;
    };

    const mergedP: PartialParagraphFormat = {};
    let mergedStyleRun: PartialRunFormat = {
      vanish: paraHidden.vanish,
      webHidden: paraHidden.webHidden,
    };

    for (const style of chain) {
      applyBlockSemantic(style.semantic);
      // Built-in structural styles carry presentation look, not direct user marks.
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
      if (style.rPr && !isStructural) {
        mergedStyleRun = mergeRunFormat(
          mergedStyleRun,
          readRunPr(style.rPr),
          false
        );
      }
    }

    if (styleId && chain.length === 0) {
      applyBlockSemantic(classifyStyle(styleId, undefined, pPr, false));
    }

    if (headingLevel === undefined) {
      const outline = wordValue(pPr, 'outlineLvl');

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
    const hasUnsupportedIndent = Object.values({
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
      if (hasUnsupportedIndent) dropped.push('indent');
      if (finalP.lineHeightUnsupported) dropped.push('line-height');
    }

    const layoutProps = isCodeBlock
      ? {}
      : {
          ...(finalP.firstLineIndentPx !== undefined &&
          finalP.firstLineIndentPx !== 'unset'
            ? { firstLineIndentPx: finalP.firstLineIndentPx }
            : {}),
          ...(finalP.indentEndPx !== undefined && finalP.indentEndPx !== 'unset'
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
        };

    return {
      ...(finalP.align && finalP.align !== 'unset'
        ? { align: finalP.align }
        : {}),
      dropped,
      ...(headingLevel === undefined ? {} : { headingLevel }),
      isBlockquote,
      isCodeBlock,
      ...layoutProps,
      ...(styleId ? { paragraphStyleId: styleId } : {}),
      styleRunFormat: mergedStyleRun,
    };
  };

  const resolveRun = (
    rPr: XmlElement | undefined,
    paragraphStyle: ResolvedParagraphStyle,
    inHyperlink: boolean,
    containerBackgroundHex?: string
  ): ResolvedRunStyle => {
    const rStyleId = wordValue(rPr, 'rStyle');
    const charChain = collectChain(rStyleId);
    const charHidden = resolveChainHidden(
      rStyleId !== undefined
        ? charChain
        : collectChain(defaultCharacterStyleId),
      {
        vanish: Boolean(paragraphStyle.styleRunFormat.vanish),
        webHidden: Boolean(paragraphStyle.styleRunFormat.webHidden),
      }
    );
    const directVanish = toggleState(wordChild(rPr, 'vanish'));
    const directWebHidden = toggleState(wordChild(rPr, 'webHidden'));
    let format: PartialRunFormat = { ...paragraphStyle.styleRunFormat };
    let nameValPrefixWarning = false;

    for (const style of charChain) {
      if (style.nameHasValPrefixNamespace) nameValPrefixWarning = true;
      if (
        style.semantic?.kind === 'code' ||
        style.semantic?.kind === 'kbd' ||
        style.semantic?.kind === 'code-kbd'
      ) {
        applyCharSemantic(format, style.semantic);
      } else if (style.semantic === undefined && style.rPr) {
        format = mergeRunFormat(format, readRunPr(style.rPr), false);
      } else if (style.rPr) {
        const vanish = toggleState(wordChild(style.rPr, 'vanish'));
        const webHidden = toggleState(wordChild(style.rPr, 'webHidden'));

        if (vanish !== undefined || webHidden !== undefined) {
          format.hidden = Boolean(vanish || webHidden);
        }
      }
    }

    if (rStyleId && charChain.length === 0) {
      applyCharSemantic(
        format,
        classifyStyle(rStyleId, undefined, undefined, false)
      );
    }

    // OOXML XOR toggles apply against style toggles on direct run properties.
    const resolved = mergeRunFormat(format, readRunPr(rPr), true);

    if (
      (directVanish ?? charHidden.vanish) ||
      (directWebHidden ?? charHidden.webHidden)
    ) {
      return {
        dropped: [],
        hidden: true,
        marks: {},
        ...(nameValPrefixWarning ? { nameValPrefixWarning } : {}),
      };
    }

    return finalizeRunStyle(
      resolved,
      inHyperlink,
      containerBackgroundHex,
      nameValPrefixWarning
    );
  };

  return Object.freeze({
    hasTableStyleShading,
    isPresentationTableStyle,
    mayParagraphDraw,
    resolveParagraph,
    resolveRun,
  });
};
