import type {
  DocxBlockProps,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import { wordAttr, wordChild, type XmlElement } from '../../internal/xmlTree';
import {
  isReadableOnBackground,
  isReadableOnWhite,
  readWordColor,
  readWordHighlight,
  readWordShading,
  toggleState,
  type WordColor,
  type WordDroppedFeature,
} from './wordStyleClassify.internal';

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

export type PartialRunFormat = {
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

export type PartialParagraphFormat = {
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

export type ResolvedRunStyle = Readonly<{
  dropped: readonly WordDroppedFeature[];
  hidden: boolean;
  marks: DocxRunMarks;
  nameValPrefixWarning?: boolean;
}>;

const isNonZeroXmlAttr = (val: string | undefined): boolean => {
  if (val === undefined) return false;
  const numeric = Number(val);

  return Number.isFinite(numeric) ? numeric !== 0 : val.trim() !== '';
};

const parseNonNegativeAttrPx = (
  raw: string | undefined
): number | 'invalid' | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const twips = Number(raw);

  return Number.isFinite(twips) && twips >= 0 ? twips / 15 : 'invalid';
};

const readParagraphIndent = (
  ind: XmlElement | undefined,
  isListItem: boolean
): PartialParagraphFormat => {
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

  const endPx = parseNonNegativeAttrPx(
    wordAttr(ind, 'end') ?? wordAttr(ind, 'right')
  );

  if (endPx === 'invalid') {
    indentUnsupportedAttrs.end = true;
  } else if (endPx !== undefined) {
    indentEndPx = endPx === 0 ? 'unset' : endPx;
    indentUnsupportedAttrs.end = false;
  }

  if (!isListItem) {
    const startPx = parseNonNegativeAttrPx(
      wordAttr(ind, 'start') ?? wordAttr(ind, 'left')
    );

    if (startPx === 'invalid') {
      indentUnsupportedAttrs.start = true;
    } else if (startPx !== undefined) {
      indentPx = startPx === 0 ? 'unset' : startPx;
      indentUnsupportedAttrs.start = false;
    }

    const hangingPx = parseNonNegativeAttrPx(wordAttr(ind, 'hanging'));
    const firstLinePx = parseNonNegativeAttrPx(wordAttr(ind, 'firstLine'));

    if (hangingPx !== undefined) {
      indentUnsupportedAttrs.hanging = hangingPx === 'invalid';
    }
    if (firstLinePx !== undefined) {
      indentUnsupportedAttrs.firstLine = firstLinePx === 'invalid';
    }

    if (typeof hangingPx === 'number' && hangingPx > 0) {
      firstLineIndentPx = -hangingPx;
    } else if (typeof firstLinePx === 'number' && firstLinePx > 0) {
      firstLineIndentPx = firstLinePx;
    } else if (hangingPx === 0 || firstLinePx === 0) {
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
): PartialParagraphFormat => {
  if (!spacing) return {};

  const out: PartialParagraphFormat = {};
  const beforePx = parseNonNegativeAttrPx(wordAttr(spacing, 'before'));
  const afterPx = parseNonNegativeAttrPx(wordAttr(spacing, 'after'));

  if (typeof beforePx === 'number') out.spaceBeforePx = beforePx;
  if (typeof afterPx === 'number') out.spaceAfterPx = afterPx;

  const rawLine = wordAttr(spacing, 'line');

  if (rawLine !== undefined && rawLine.trim() !== '') {
    const lineRule = (wordAttr(spacing, 'lineRule') ?? 'auto')
      .trim()
      .toLowerCase();
    const numeric = Number(rawLine);

    if (lineRule === 'auto' && Number.isFinite(numeric) && numeric > 0) {
      out.lineHeight = numeric / 240;
      out.lineHeightUnsupported = false;
    } else {
      out.lineHeight = undefined;
      out.lineHeightUnsupported = true;
    }
  }

  return out;
};

const CORE_RUN_TOGGLES = [
  ['b', 'bold'],
  ['i', 'italic'],
  ['strike', 'strikethrough'],
  ['dstrike', 'doubleStrike'],
] as const;

const UNSUPPORTED_RUN_TOGGLES = [
  ['caps', 'caps'],
  ['smallCaps', 'smallCaps'],
] as const;

const FONT_FAMILY_ATTRS = ['ascii', 'hAnsi', 'cs', 'eastAsia'] as const;

export const readRunPr = (
  rPr: XmlElement | undefined,
  includeUnsupported: boolean
): PartialRunFormat => {
  if (!rPr) return {};
  const result: PartialRunFormat = {};

  for (const [local, prop] of CORE_RUN_TOGGLES) {
    const val = toggleState(wordChild(rPr, local));

    if (val !== undefined) result[prop] = val;
  }

  const u = wordChild(rPr, 'u');

  if (u) result.underline = wordAttr(u, 'val')?.toLowerCase() !== 'none';

  const vert = wordAttr(wordChild(rPr, 'vertAlign'), 'val')?.toLowerCase();

  if (vert === 'superscript') result.script = 'sup';
  else if (vert === 'subscript') result.script = 'sub';

  const vanish = toggleState(wordChild(rPr, 'vanish'));
  const webHidden = toggleState(wordChild(rPr, 'webHidden'));

  if (vanish !== undefined || webHidden !== undefined) {
    result.hidden = Boolean(vanish || webHidden);
  }

  const colorEl = wordChild(rPr, 'color');
  const highlightEl = wordChild(rPr, 'highlight');
  const shdEl = wordChild(rPr, 'shd');

  if (colorEl) result.color = readWordColor(colorEl);
  if (highlightEl) result.highlight = readWordHighlight(highlightEl);
  if (shdEl) result.backgroundColor = readWordShading(shdEl);

  if (includeUnsupported) {
    for (const [local, prop] of UNSUPPORTED_RUN_TOGGLES) {
      const val = toggleState(wordChild(rPr, local));

      if (val !== undefined) result[prop] = val;
    }
    if (wordChild(rPr, 'sz')) result.fontSize = true;
    const rFonts = wordChild(rPr, 'rFonts');

    if (rFonts && FONT_FAMILY_ATTRS.some((attr) => wordAttr(rFonts, attr))) {
      result.fontFamily = true;
    }
    const spacingVal = wordAttr(wordChild(rPr, 'spacing'), 'val');

    if (spacingVal !== undefined && Number(spacingVal) !== 0) {
      result.characterSpacing = true;
    }
  }

  return result;
};

const TOGGLE_RUN_KEYS = [
  'bold',
  'caps',
  'doubleStrike',
  'italic',
  'smallCaps',
  'strikethrough',
] as const;

const OVERRIDE_RUN_KEYS = [
  'underline',
  'script',
  'hidden',
  'color',
  'highlight',
  'backgroundColor',
  'code',
  'kbd',
  'fontSize',
  'fontFamily',
  'characterSpacing',
] as const;

const copyDefinedRunProp = <K extends (typeof OVERRIDE_RUN_KEYS)[number]>(
  dst: PartialRunFormat,
  src: PartialRunFormat,
  key: K
) => {
  if (src[key] !== undefined) dst[key] = src[key];
};

export const mergeRunFormat = (
  base: PartialRunFormat,
  override: PartialRunFormat,
  xorToggles: boolean
): PartialRunFormat => {
  const next: PartialRunFormat = { ...base };

  for (const key of TOGGLE_RUN_KEYS) {
    const over = override[key];

    if (over !== undefined) {
      next[key] = xorToggles && over && base[key] ? false : over;
    }
  }
  for (const key of OVERRIDE_RUN_KEYS) {
    copyDefinedRunProp(next, override, key);
  }

  return next;
};

export const readParagraphPr = (
  pPr: XmlElement | undefined,
  isListItem: boolean
): PartialParagraphFormat => {
  if (!pPr) return {};
  const result: PartialParagraphFormat = {
    ...readParagraphIndent(wordChild(pPr, 'ind'), isListItem),
    ...readParagraphLineSpacing(wordChild(pPr, 'spacing')),
  };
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

  return result;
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

export const finalizeRunStyle = (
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
