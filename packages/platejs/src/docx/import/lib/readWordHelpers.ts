import type {
  DocxBorder,
  DocxTabStop,
  DocxTableCell,
} from '../../internal/docxMappingTypes.internal';
import type { DocxImportLimits } from '../../internal/types';
import { isValidCaptionCategory } from '../../internal/wordFields';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  xmlTextContent,
  type XmlElement,
} from '../../internal/xmlTree';
import type { ActiveWordRevision, WordInlineNode } from './readWordTypes';

const MATH_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const STRICT_MATH_NS = 'http://purl.oclc.org/ooxml/officeDocument/math';
export const REL_NS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const STRICT_REL_NS =
  'http://purl.oclc.org/ooxml/officeDocument/relationships';
export const MC_NS =
  'http://schemas.openxmlformats.org/markup-compatibility/2006';
export const VML_NS = 'urn:schemas-microsoft-com:vml';
export const OFFICE_VML_NS = 'urn:schemas-microsoft-com:office:office';
const WORD2010_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
export const DRAWING_NS_SET = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/main',
  'http://purl.oclc.org/ooxml/drawingml/main',
]);
export const PIC_NS_SET = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/picture',
  'http://purl.oclc.org/ooxml/drawingml/picture',
]);
export const WP_NS_SET = new Set([
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing',
]);
const SHAPE_NS =
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const FILLS = new Set(['blipFill', 'gradFill', 'pattFill', 'solidFill']);

export const normalizeSemanticAlign = (align: string | undefined): string => {
  if (align === 'right' || align === 'end') return 'right';
  if (align === 'center' || align === 'justify') return align;

  return '';
};

export const isMathEl = (el: XmlElement, local?: string) =>
  (el.uri === MATH_NS || el.uri === STRICT_MATH_NS) &&
  (local === undefined || el.local === local);

export const relIdAttr = (el: XmlElement): string | undefined =>
  xmlGetAttribute(el, 'id', REL_NS) ??
  xmlGetAttribute(el, 'id', STRICT_REL_NS) ??
  xmlGetAttribute(el, 'id');

export const REVISION_LIMIT_ERROR = (
  limits: DocxImportLimits,
  actual: number
) =>
  Object.freeze({
    actual,
    code: 'limit-exceeded' as const,
    limit: 'maxRevisions' as const,
    maximum: limits.maxRevisions,
    message: 'DOCX exceeds maxRevisions.',
    severity: 'error' as const,
  });

export type ParsedBorderEdge = Readonly<{
  border: DocxBorder;
  isNativeSingle: boolean;
}>;

export type ParsedTableBorders = Readonly<{
  bottom?: ParsedBorderEdge;
  insideH?: ParsedBorderEdge;
  insideV?: ParsedBorderEdge;
  left?: ParsedBorderEdge;
  right?: ParsedBorderEdge;
  top?: ParsedBorderEdge;
}>;

export type ParsedCellBorders = Readonly<{
  bottom?: ParsedBorderEdge;
  left?: ParsedBorderEdge;
  right?: ParsedBorderEdge;
  top?: ParsedBorderEdge;
}>;

const sameParsedBorder = (
  left: ParsedBorderEdge | undefined,
  right: ParsedBorderEdge | undefined
): boolean =>
  left?.isNativeSingle === right?.isNativeSingle &&
  left?.border.style === right?.border.style &&
  left?.border.sizePt === right?.border.sizePt &&
  left?.border.color === right?.border.color;

const isThinSingleBorder = (edge: ParsedBorderEdge | undefined): boolean =>
  edge !== undefined &&
  edge.isNativeSingle &&
  edge.border.style === 'single' &&
  edge.border.sizePt !== undefined &&
  edge.border.sizePt > 0 &&
  edge.border.sizePt <= 0.75;

export const isUniformDefaultTableBorders = (
  borders: ParsedTableBorders | undefined
): boolean => {
  if (!borders) return false;
  const { bottom, insideH, insideV, left, right, top } = borders;

  return (
    isThinSingleBorder(top) &&
    sameParsedBorder(top, bottom) &&
    sameParsedBorder(top, left) &&
    sameParsedBorder(top, right) &&
    sameParsedBorder(top, insideH) &&
    sameParsedBorder(top, insideV)
  );
};

export const isUniformDefaultCellBorders = (
  cells: ReadonlyArray<{ borders?: ParsedCellBorders }>
): boolean => {
  if (cells.length === 0) return false;
  const first = cells[0].borders;

  if (!first || !isThinSingleBorder(first.top)) return false;

  return cells.every(
    ({ borders }) =>
      borders !== undefined &&
      sameParsedBorder(first.top, borders.top) &&
      sameParsedBorder(first.top, borders.bottom) &&
      sameParsedBorder(first.top, borders.left) &&
      sameParsedBorder(first.top, borders.right)
  );
};

export const toDocxCellBorders = (
  borders: ParsedCellBorders | undefined
): DocxTableCell['borders'] | undefined => {
  if (!borders) return undefined;

  return {
    ...(borders.bottom ? { bottom: borders.bottom.border } : {}),
    ...(borders.left ? { left: borders.left.border } : {}),
    ...(borders.right ? { right: borders.right.border } : {}),
    ...(borders.top ? { top: borders.top.border } : {}),
  };
};

export const parseRepresentableTocInstruction = (
  raw: string
): Readonly<{ captionCategory?: string }> | null => {
  const trimmed = raw.trim();

  if (!/^TOC(?:\s|$)/i.test(trimmed)) return null;
  // Reject non-heading / non-caption TOC switches (\a caption without label, \f TC entry).
  if (/(?:^|\s)\\[af](?:\s|"|$)/i.test(trimmed)) return null;

  const cSwitches = trimmed.match(/(?:^|\s)\\c(?:\s|"|$)/gi);

  if (!cSwitches) return {};
  if (cSwitches.length > 1) return null;

  const cMatch =
    /(?:^|\s)\\c(?:\s+"([^"]+)"|\s+([^\s\\"]+)|"([^"]+)")(?=\s|$)/i.exec(
      trimmed
    );
  const rawCategory = (cMatch?.[1] ?? cMatch?.[2] ?? cMatch?.[3])?.trim();

  if (!rawCategory || !isValidCaptionCategory(rawCategory)) return null;

  return { captionCategory: rawCategory };
};

export const isTocNestedFieldInstruction = (raw: string): boolean =>
  /^(?:PAGEREF|HYPERLINK)(?:\s|$)/i.test(raw.trim());

export const parsePlateTocSdtTag = (
  sdt: XmlElement
): Readonly<{ captionCategory?: string }> | null => {
  const sdtPr = wordChild(sdt, 'sdtPr');
  const tag = wordAttr(wordChild(sdtPr, 'tag'), 'val');

  if (tag === 'editor:toc') return {};
  if (tag?.startsWith('editor:toc:')) {
    const category = tag.slice('editor:toc:'.length).trim();

    if (isValidCaptionCategory(category)) {
      return { captionCategory: category };
    }
  }

  return null;
};

export const isWordTocGallerySdt = (sdt: XmlElement): boolean => {
  const sdtPr = wordChild(sdt, 'sdtPr');
  const docPartObj = wordChild(sdtPr, 'docPartObj');
  const gallery = wordAttr(wordChild(docPartObj, 'docPartGallery'), 'val')
    ?.trim()
    .toLowerCase();

  return gallery === 'table of contents' || gallery === 'table of figures';
};

const readWordOnOff = (
  parent: XmlElement | undefined,
  local: string
): boolean | undefined => {
  const el = wordChild(parent, local);

  if (!el) return undefined;
  const val = wordAttr(el, 'val')?.trim().toLowerCase();

  if (
    val === undefined ||
    val === '' ||
    val === '1' ||
    val === 'true' ||
    val === 'on'
  ) {
    return true;
  }
  if (val === '0' || val === 'false' || val === 'off') {
    return false;
  }

  return undefined;
};

const WORD_TAB_ALIGNMENTS = new Map<string, DocxTabStop['alignment']>([
  ['center', 'center'],
  ['end', 'right'],
  ['left', 'left'],
  ['right', 'right'],
  ['start', 'left'],
]);

// Direct `w:tabs` only; `clear`, `bar`, `decimal`, and `num` stops are skipped.
const readParagraphTabStops = (
  pPr: XmlElement | undefined
): readonly DocxTabStop[] => {
  const tabs = wordChild(pPr, 'tabs');

  if (!tabs) return [];
  const stops: DocxTabStop[] = [];

  for (const tab of xmlChildElements(tabs)) {
    if (!isWordElement(tab, 'tab')) continue;
    const alignment = WORD_TAB_ALIGNMENTS.get(
      wordAttr(tab, 'val')?.toLowerCase() ?? ''
    );
    const pos = Number.parseInt(wordAttr(tab, 'pos') ?? '', 10);

    if (!alignment || !Number.isFinite(pos) || pos < 0) continue;
    stops.push({ alignment, positionPx: pos / 15 });
  }

  return stops;
};

export const readParagraphFlowProps = (pPr: XmlElement | undefined) => {
  const keepLines = readWordOnOff(pPr, 'keepLines');
  const keepNext = readWordOnOff(pPr, 'keepNext');
  const pageBreakBefore = readWordOnOff(pPr, 'pageBreakBefore');
  const tabStops = readParagraphTabStops(pPr);
  const widowControl = readWordOnOff(pPr, 'widowControl');

  return {
    ...(keepLines !== undefined ? { keepLines } : {}),
    ...(keepNext !== undefined ? { keepNext } : {}),
    ...(pageBreakBefore !== undefined ? { pageBreakBefore } : {}),
    ...(tabStops.length > 0 ? { tabStops } : {}),
    ...(widowControl !== undefined ? { widowControl } : {}),
  };
};

const UNCAPTURABLE_TOC_LOCALS = new Set([
  'commentRangeEnd',
  'commentRangeStart',
  'commentReference',
  'del',
  'drawing',
  'endnoteReference',
  'footnoteReference',
  'ins',
  'moveFrom',
  'moveTo',
  'object',
  'pPrChange',
  'pict',
  'rPrChange',
  'sdt',
  'sectPrChange',
  'tbl',
  'tblGridChange',
  'tblPrChange',
  'tcPrChange',
  'trPrChange',
]);

export const hasUncapturableTocMarkup = (
  element: XmlElement,
  includeSelf = true,
  allowWholeTocRev = false
): boolean => {
  if (
    includeSelf &&
    isWordElement(element) &&
    UNCAPTURABLE_TOC_LOCALS.has(element.local) &&
    !(allowWholeTocRev && (element.local === 'ins' || element.local === 'del'))
  ) {
    return true;
  }
  for (const child of xmlChildElements(element)) {
    if (hasUncapturableTocMarkup(child, true, allowWholeTocRev)) return true;
  }

  return false;
};

const EMPTY_TOC_PLACEHOLDER_TEXT =
  'Create a heading to display the table of contents.';

const isUniformWholeTocRevision = (
  paragraphs: readonly XmlElement[]
): boolean => {
  if (paragraphs.length === 0) return false;
  const revSignature = (rPr: XmlElement | undefined): string => {
    if (!rPr) return '';

    return xmlChildElements(rPr)
      .filter((el) => isWordElement(el, 'ins') || isWordElement(el, 'del'))
      .map(
        (el) =>
          `${el.local}:${wordAttr(el, 'id') ?? ''}:${wordAttr(el, 'author') ?? ''}`
      )
      .join(',');
  };
  const firstSig = revSignature(
    wordChild(wordChild(paragraphs[0], 'pPr'), 'rPr')
  );

  if (!firstSig) return false;

  for (const p of paragraphs) {
    if (revSignature(wordChild(wordChild(p, 'pPr'), 'rPr')) !== firstSig) {
      return false;
    }
    for (const child of xmlChildElements(p)) {
      if (
        isWordElement(child, 'pPr') ||
        isWordElement(child, 'bookmarkStart') ||
        isWordElement(child, 'bookmarkEnd')
      ) {
        continue;
      }
      if (!isWordElement(child, 'ins') && !isWordElement(child, 'del')) {
        return false;
      }
    }
  }

  return true;
};

export const isCleanPlateTocContent = (sdtContent: XmlElement): boolean => {
  const paragraphs: XmlElement[] = [];

  for (const child of xmlChildElements(sdtContent)) {
    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      continue;
    }
    if (!isWordElement(child, 'p')) return false;
    paragraphs.push(child);
  }

  const uniformWholeTocRev = isUniformWholeTocRevision(paragraphs);

  for (const child of paragraphs) {
    if (hasUncapturableTocMarkup(child, true, uniformWholeTocRev)) return false;
    if (
      xmlElements(child).some(
        (el) =>
          isWordElement(el, 'fldSimple') ||
          isWordElement(el, 'instrText') ||
          isWordElement(el, 'fldChar')
      )
    ) {
      return false;
    }
  }

  if (
    paragraphs.length === 1 &&
    xmlTextContent(paragraphs[0]).trim() === EMPTY_TOC_PLACEHOLDER_TEXT
  ) {
    return true;
  }

  return paragraphs.every((paragraph) =>
    xmlChildElements(paragraph).every(
      (pChild) =>
        isWordElement(pChild, 'pPr') ||
        isWordElement(pChild, 'bookmarkStart') ||
        isWordElement(pChild, 'bookmarkEnd') ||
        (isWordElement(pChild, 'hyperlink') &&
          Boolean(wordAttr(pChild, 'anchor')))
    )
  );
};

export const parseRevisionDate = (raw: string | undefined): number | null => {
  if (!raw) return null;
  const parsed = Date.parse(raw);

  return Number.isNaN(parsed) ? null : parsed;
};

const isVisibleBorderEdge = (edge: XmlElement | undefined): boolean => {
  if (!edge) return false;
  const val = wordAttr(edge, 'val')?.toLowerCase();

  if (val === undefined || val === 'none' || val === 'nil') return false;
  const sz = wordAttr(edge, 'sz');

  return sz === undefined || Number(sz) > 0;
};

export const hasParagraphBottomRule = (
  pPr: XmlElement | undefined
): boolean => {
  const pBdr = wordChild(pPr, 'pBdr');
  const bottom = wordChild(pBdr, 'bottom');

  if (!isVisibleBorderEdge(bottom)) return false;
  // A 4-sided paragraph box (such as a shaded code block) is not a horizontal rule.
  if (
    isVisibleBorderEdge(wordChild(pBdr, 'top')) &&
    isVisibleBorderEdge(wordChild(pBdr, 'left')) &&
    isVisibleBorderEdge(wordChild(pBdr, 'right'))
  ) {
    return false;
  }

  return true;
};

export const isFilledVmlShape = (el: XmlElement): boolean => {
  if (el.uri !== VML_NS) return false;
  const filled = xmlGetAttribute(el, 'filled')?.toLowerCase();

  if (filled === 'f' || filled === 'false') return false;
  const fillcolor = xmlGetAttribute(el, 'fillcolor')?.trim().toLowerCase();

  if (fillcolor && fillcolor !== 'none' && fillcolor !== 'transparent') {
    return true;
  }

  return xmlChildElements(el).some(
    (child) =>
      child.uri === VML_NS &&
      child.local === 'fill' &&
      xmlGetAttribute(child, 'on')?.toLowerCase() !== 'f' &&
      xmlGetAttribute(child, 'on')?.toLowerCase() !== 'false'
  );
};

export const isFilledDrawingShape = (el: XmlElement): boolean => {
  if (el.uri !== SHAPE_NS || el.local !== 'wsp') return false;
  const spPr = xmlChildElements(el).find((child) => child.local === 'spPr');

  if (!spPr) return false;

  return xmlChildElements(spPr).some(
    (child) => DRAWING_NS_SET.has(child.uri) && FILLS.has(child.local)
  );
};

export const findCheckboxInSdtPr = (
  sdtPr: XmlElement | undefined
): boolean | undefined => {
  if (!sdtPr) return undefined;
  const checkbox = xmlChildElements(sdtPr).find(
    (child) => child.uri === WORD2010_NS && child.local === 'checkbox'
  );

  if (!checkbox) return undefined;
  const checkedEl = xmlChildElements(checkbox).find(
    (child) => child.uri === WORD2010_NS && child.local === 'checked'
  );
  const val =
    xmlGetAttribute(checkedEl, 'val', WORD2010_NS) ??
    xmlGetAttribute(checkedEl, 'val');

  return val === '1' || val?.toLowerCase() === 'true';
};

/** Adobe Symbol font encoding (low byte 0x20..0xFE) mapped to Unicode. */
const SYMBOL_FONT_GLYPHS: Readonly<Record<number, string>> = {
  0x22: '\u2200',
  0x24: '\u2203',
  0x27: '\u220B',
  0x2a: '\u2217',
  0x2d: '\u2212',
  0x40: '\u2245',
  0x41: '\u0391',
  0x42: '\u0392',
  0x43: '\u03A7',
  0x44: '\u0394',
  0x45: '\u0395',
  0x46: '\u03A6',
  0x47: '\u0393',
  0x48: '\u0397',
  0x49: '\u0399',
  0x4a: '\u03D1',
  0x4b: '\u039A',
  0x4c: '\u039B',
  0x4d: '\u039C',
  0x4e: '\u039D',
  0x4f: '\u039F',
  0x50: '\u03A0',
  0x51: '\u0398',
  0x52: '\u03A1',
  0x53: '\u03A3',
  0x54: '\u03A4',
  0x55: '\u03A5',
  0x56: '\u03C2',
  0x57: '\u03A9',
  0x58: '\u039E',
  0x59: '\u03A8',
  0x5a: '\u0396',
  0x5c: '\u2234',
  0x5e: '\u22A5',
  0x60: '\uF8E5',
  0x61: '\u03B1',
  0x62: '\u03B2',
  0x63: '\u03C7',
  0x64: '\u03B4',
  0x65: '\u03B5',
  0x66: '\u03C6',
  0x67: '\u03B3',
  0x68: '\u03B7',
  0x69: '\u03B9',
  0x6a: '\u03D5',
  0x6b: '\u03BA',
  0x6c: '\u03BB',
  0x6d: '\u03BC',
  0x6e: '\u03BD',
  0x6f: '\u03BF',
  0x70: '\u03C0',
  0x71: '\u03B8',
  0x72: '\u03C1',
  0x73: '\u03C3',
  0x74: '\u03C4',
  0x75: '\u03C5',
  0x76: '\u03D6',
  0x77: '\u03C9',
  0x78: '\u03BE',
  0x79: '\u03C8',
  0x7a: '\u03B6',
  0x7e: '\u223C',
  0xa0: '\u20AC',
  0xa1: '\u03D2',
  0xa2: '\u2032',
  0xa3: '\u2264',
  0xa4: '\u2044',
  0xa5: '\u221E',
  0xa6: '\u0192',
  0xa7: '\u2663',
  0xa8: '\u2666',
  0xa9: '\u2665',
  0xaa: '\u2660',
  0xab: '\u2194',
  0xac: '\u2190',
  0xad: '\u2191',
  0xae: '\u2192',
  0xaf: '\u2193',
  0xb0: '\u00B0',
  0xb1: '\u00B1',
  0xb2: '\u2033',
  0xb3: '\u2265',
  0xb4: '\u00D7',
  0xb5: '\u221D',
  0xb6: '\u2202',
  0xb7: '\u2022',
  0xb8: '\u00F7',
  0xb9: '\u2260',
  0xba: '\u2261',
  0xbb: '\u2248',
  0xbc: '\u2026',
  0xc0: '\u2135',
  0xc1: '\u2111',
  0xc2: '\u211C',
  0xc3: '\u2118',
  0xc4: '\u2297',
  0xc5: '\u2295',
  0xc6: '\u2205',
  0xc7: '\u2229',
  0xc8: '\u222A',
  0xc9: '\u2283',
  0xca: '\u2287',
  0xcb: '\u2284',
  0xcc: '\u2282',
  0xcd: '\u2286',
  0xce: '\u2208',
  0xcf: '\u2209',
  0xd0: '\u2220',
  0xd1: '\u2207',
  0xd2: '\u00AE',
  0xd3: '\u00A9',
  0xd4: '\u2122',
  0xd5: '\u220F',
  0xd6: '\u221A',
  0xd7: '\u22C5',
  0xd8: '\u00AC',
  0xd9: '\u2227',
  0xda: '\u2228',
  0xdb: '\u21D4',
  0xdc: '\u21D0',
  0xdd: '\u21D1',
  0xde: '\u21D2',
  0xdf: '\u21D3',
  0xe0: '\u25CA',
  0xe1: '\u2329',
  0xe5: '\u2211',
  0xf0: '\uF8FF',
  0xf1: '\u232A',
  0xf2: '\u222B',
};

export const decodeSymbolElement = (sym: XmlElement): string => {
  const charHex = wordAttr(sym, 'char');
  const font = wordAttr(sym, 'font')?.trim().toLowerCase();

  if (!charHex) return '';
  const code = Number.parseInt(charHex, 16);

  if (!Number.isFinite(code) || code <= 0 || code > 0x10_ff_ff) return '';

  if (font === 'symbol') {
    const lowByte = code >= 0xf0_00 && code <= 0xf0_ff ? code - 0xf0_00 : code;

    if (lowByte in SYMBOL_FONT_GLYPHS) {
      return SYMBOL_FONT_GLYPHS[lowByte];
    }
    if (lowByte >= 0x20 && lowByte <= 0x7e) {
      return String.fromCodePoint(lowByte);
    }

    return '';
  }

  // Non-symbol fonts cannot render Word's F000..FFFF private-use symbol range.
  if (code >= 0xe0_00 && code <= 0xff_ff) return '';

  return String.fromCodePoint(code);
};

export const parseHyperlinkFieldInstruction = (
  instr: string
): string | undefined => {
  const trimmed = instr.trim();

  if (!/^HYPERLINK\b/i.test(trimmed)) return undefined;
  const rest = trimmed.slice('HYPERLINK'.length).trim();
  const targetMatch = /^(?:"([^"]+)"|(\S+))/.exec(rest);
  let target = targetMatch?.[1] ?? targetMatch?.[2] ?? '';

  if (target.startsWith('\\')) target = '';
  const anchorMatch = /\\l\s+(?:"([^"]+)"|(\S+))/i.exec(rest);
  const anchor = anchorMatch?.[1] ?? anchorMatch?.[2];

  if (target && anchor) return `${target}#${anchor}`;
  if (target) return target;
  if (anchor) return `#${anchor}`;

  return undefined;
};

export type ActiveFieldFrame = {
  checkboxChecked?: boolean;
  inResult: boolean;
  instrText: string;
  inventoryStarts: number[];
  linkChildren?: WordInlineNode[];
  linkUrl?: string;
  wordFieldChildren?: WordInlineNode[];
  wordFieldInstruction?: string;
};

export const collectWordInlinePlainText = (
  inlines: readonly WordInlineNode[]
): string => {
  let out = '';

  for (const item of inlines) {
    if (item.kind === 'text') {
      out += item.text;
    } else if (item.kind === 'link') {
      out += collectWordInlinePlainText(item.children);
    } else if (item.kind === 'wordField') {
      out += item.text;
    } else if (item.kind === 'mention') {
      out += `@${item.label ?? item.ref}`;
    }
  }

  return out;
};

export type FieldState = {
  stack: ActiveFieldFrame[];
  stripSpaceAfterFootnoteRef?: boolean;
};

export const sameRevisions = (
  left: readonly ActiveWordRevision[],
  right: readonly ActiveWordRevision[]
): boolean =>
  left.length === right.length &&
  left.every(
    (item, index) =>
      item.id === right[index]?.id && item.mode === right[index]?.mode
  );

/**
 * Walk a WordprocessingML story container (`w:body`, `w:comment`, `w:footnote`)
 * directly via `xmlTree.ts`, producing structured blocks with in-band comments,
 * revisions, review bindings, equations, and honest diagnostics.
 */
