import type {
  DocxBorder,
  DocxTabStop,
  DocxTableCell,
} from '../../internal/docxMappingTypes.internal';
import type { DocxImportLimits } from '../../internal/types';
import {
  isMathNamespace,
  isToggleDisabled,
  isWordElement,
  RELATIONSHIPS_NAMESPACE,
  STRICT_RELATIONSHIPS_NAMESPACE,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlGetAttribute,
  type XmlElement,
} from '../../internal/xmlTree';
import type { ActiveWordRevision, WordInlineNode } from './readWordTypes';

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

const CELL_BORDER_EDGES = ['top', 'bottom', 'left', 'right'] as const;
const TABLE_BORDER_EDGES = [
  ...CELL_BORDER_EDGES,
  'insideH',
  'insideV',
] as const;

export const normalizeSemanticAlign = (align: string | undefined): string => {
  if (align === 'right' || align === 'end') return 'right';
  if (align === 'center' || align === 'justify') return align;

  return '';
};

export const isMathEl = (el: XmlElement, local?: string) =>
  isMathNamespace(el.uri) && (local === undefined || el.local === local);

export const relIdAttr = (el: XmlElement): string | undefined =>
  xmlGetAttribute(el, 'id', RELATIONSHIPS_NAMESPACE) ??
  xmlGetAttribute(el, 'id', STRICT_RELATIONSHIPS_NAMESPACE) ??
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
): boolean =>
  Boolean(
    borders &&
    isThinSingleBorder(borders.top) &&
    TABLE_BORDER_EDGES.every((edge) =>
      sameParsedBorder(borders.top, borders[edge])
    )
  );

export const isUniformDefaultCellBorders = (
  cells: ReadonlyArray<{ borders?: ParsedCellBorders }>
): boolean => {
  const firstTop = cells[0]?.borders?.top;

  if (!isThinSingleBorder(firstTop)) return false;

  return cells.every(
    ({ borders }) =>
      borders !== undefined &&
      CELL_BORDER_EDGES.every((edge) =>
        sameParsedBorder(firstTop, borders[edge])
      )
  );
};

export const toDocxCellBorders = (
  borders: ParsedCellBorders | undefined
): DocxTableCell['borders'] | undefined => {
  if (!borders) return undefined;
  const out: {
    bottom?: DocxBorder;
    left?: DocxBorder;
    right?: DocxBorder;
    top?: DocxBorder;
  } = {};

  for (const edge of CELL_BORDER_EDGES) {
    const parsed = borders[edge];

    if (parsed) out[edge] = parsed.border;
  }

  return out;
};

const readWordOnOff = (
  parent: XmlElement | undefined,
  local: string
): boolean | undefined => {
  const el = wordChild(parent, local);

  if (!el) return undefined;
  const raw = wordAttr(el, 'val');

  if (isToggleDisabled(raw)) return false;
  const val = raw?.trim().toLowerCase();

  return val === undefined ||
    val === '' ||
    val === '1' ||
    val === 'true' ||
    val === 'on'
    ? true
    : undefined;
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

  if (!isVisibleBorderEdge(wordChild(pBdr, 'bottom'))) return false;
  // A 4-sided paragraph box (such as a shaded code block) is not a horizontal rule.
  return !(['top', 'left', 'right'] as const).every((edge) =>
    isVisibleBorderEdge(wordChild(pBdr, edge))
  );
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

  return Boolean(
    spPr &&
    xmlChildElements(spPr).some(
      (child) => DRAWING_NS_SET.has(child.uri) && FILLS.has(child.local)
    )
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
    if (item.kind === 'text' || item.kind === 'wordField') {
      out += item.text;
    } else if (item.kind === 'link') {
      out += collectWordInlinePlainText(item.children);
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
