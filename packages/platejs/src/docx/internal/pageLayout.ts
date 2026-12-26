import {
  normalizeWatermarkConfig,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
} from '../../page-chrome';
import {
  type PageColumns,
  type PageMargins,
  type PageNumbering,
  type PageOrientation,
  type PagePreset,
  type PageSectionBreak,
  type PageSectionSettings,
  type PageSettings,
  type PageSizePx,
  type PageStoryRoots,
  pageSettingsCodec,
} from '../../pagination';
import { PX_TO_TWIPS } from './pageLayoutExport.internal';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlGetAttribute,
  type XmlElement,
} from './xmlTree';

export {
  normalizeWatermarkConfig,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
};
export {
  collectPageLayoutStoryRoots,
  encodeDocumentPageSettingsRecord,
  hasTopLevelSectionBreakNodes,
  PX_TO_TWIPS,
  readDocumentPageSettings,
  resolveDocxPageSettingsForNodes,
  resolveDocxSectionsFromPageSettings,
  SHARED_STATE_RECORD_SET,
  type ResolvedDocxSection,
} from './pageLayoutExport.internal';

const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;
const LETTER_WIDTH_PX = 816;
const LETTER_HEIGHT_PX = 1056;
const PRESET_TOLERANCE_PX = 4;

export type ParsedWordSection = Readonly<{
  afterBlockIndex?: number;
  breakType?: PageSectionBreak;
  columns?: PageColumns;
  differentFirstPage?: boolean;
  footerParts: Readonly<{ default?: string; even?: string; first?: string }>;
  hasSectPrChange: boolean;
  headerParts: Readonly<{ default?: string; even?: string; first?: string }>;
  lineNumbers?: PageLineNumbersConfig;
  margins: PageMargins;
  orientation: PageOrientation;
  pageNumbering?: PageNumbering;
  preset: PagePreset;
  size?: PageSizePx;
  unsupportedFeatures: ReadonlyArray<
    Readonly<{
      feature: string;
      lossy: boolean;
      message: string;
    }>
  >;
}>;

const parseTwipsAttr = (
  el: XmlElement | undefined,
  local: string
): number | undefined => {
  const raw = wordAttr(el, local);

  if (raw === undefined) return undefined;
  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const twipsToPx = (twips: number): number => Math.round(twips / PX_TO_TWIPS);

const matchesDimensions = (
  wPx: number,
  hPx: number,
  targetW: number,
  targetH: number
): boolean =>
  (Math.abs(wPx - targetW) <= PRESET_TOLERANCE_PX &&
    Math.abs(hPx - targetH) <= PRESET_TOLERANCE_PX) ||
  (Math.abs(wPx - targetH) <= PRESET_TOLERANCE_PX &&
    Math.abs(hPx - targetW) <= PRESET_TOLERANCE_PX);

/** Parse one Word `<w:sectPr>` element into normalized layout metrics and part targets. */
const readWordLineNumbers = (
  lnNumType: XmlElement | undefined
): PageLineNumbersConfig | undefined => {
  if (!lnNumType) return undefined;
  const countBy = Number.parseInt(wordAttr(lnNumType, 'countBy') ?? '1', 10);
  // Word stores the starting line number zero-based (`w:start="0"` displays 1).
  const start = Number.parseInt(wordAttr(lnNumType, 'start') ?? '0', 10);
  const restartRaw = wordAttr(lnNumType, 'restart');

  return {
    enabled: true,
    restart:
      restartRaw === 'continuous' || restartRaw === 'newSection'
        ? restartRaw
        : 'newPage',
    start:
      Number.isSafeInteger(start) && start >= 0
        ? Math.min(start + 1, 99_999)
        : 1,
    step:
      Number.isSafeInteger(countBy) && countBy >= 1
        ? Math.min(countBy, 100)
        : 1,
  };
};

export const parseWordSectionProperties = (
  sectPr: XmlElement,
  relTargetById: ReadonlyMap<string, string>,
  afterBlockIndex?: number
): ParsedWordSection => {
  const pgSz = wordChild(sectPr, 'pgSz');
  const pgMar = wordChild(sectPr, 'pgMar');
  const colsEl = wordChild(sectPr, 'cols');
  const typeEl = wordChild(sectPr, 'type');
  const titlePg = wordChild(sectPr, 'titlePg');
  const hasSectPrChange = wordChild(sectPr, 'sectPrChange') !== undefined;

  const wTwips = parseTwipsAttr(pgSz, 'w') ?? 12_240;
  const hTwips = parseTwipsAttr(pgSz, 'h') ?? 15_840;
  const orientAttr = wordAttr(pgSz, 'orient');
  const orientation: PageOrientation =
    orientAttr === 'landscape' || (orientAttr !== 'portrait' && wTwips > hTwips)
      ? 'landscape'
      : 'portrait';
  const wPx = twipsToPx(wTwips);
  const hPx = twipsToPx(hTwips);
  const isA4 = matchesDimensions(wPx, hPx, A4_WIDTH_PX, A4_HEIGHT_PX);
  const isLetter = matchesDimensions(
    wPx,
    hPx,
    LETTER_WIDTH_PX,
    LETTER_HEIGHT_PX
  );
  const preset: PagePreset = isA4 ? 'a4' : 'letter';
  const size: PageSizePx | undefined =
    isA4 || isLetter ? undefined : { heightPx: hPx, widthPx: wPx };

  const topPx = twipsToPx(parseTwipsAttr(pgMar, 'top') ?? 1440);
  const rightPx = twipsToPx(parseTwipsAttr(pgMar, 'right') ?? 1440);
  const bottomPx = twipsToPx(parseTwipsAttr(pgMar, 'bottom') ?? 1440);
  const leftPx = twipsToPx(parseTwipsAttr(pgMar, 'left') ?? 1440);
  const margins: PageMargins =
    topPx === rightPx && rightPx === bottomPx && bottomPx === leftPx
      ? topPx
      : { bottom: bottomPx, left: leftPx, right: rightPx, top: topPx };

  const unsupportedFeatures: Array<
    Readonly<{ feature: string; lossy: boolean; message: string }>
  > = [];
  let columns: PageColumns | undefined;

  if (colsEl) {
    const numRaw = wordAttr(colsEl, 'num');
    const count = numRaw ? Number.parseInt(numRaw, 10) : 1;
    const spaceTwips = parseTwipsAttr(colsEl, 'space');
    const sepAttr = wordAttr(colsEl, 'sep');
    const equalWidthAttr = wordAttr(colsEl, 'equalWidth')?.toLowerCase();
    const hasUnequalCols =
      equalWidthAttr === '0' ||
      equalWidthAttr === 'false' ||
      equalWidthAttr === 'off' ||
      xmlChildElements(colsEl).some((c) => isWordElement(c, 'col'));

    if (hasUnequalCols) {
      unsupportedFeatures.push({
        feature: 'section-columns',
        lossy: true,
        message: 'DOCX unequal section column widths were omitted.',
      });
    }
    const separator =
      sepAttr === '1' || sepAttr === 'true'
        ? true
        : sepAttr === '0' || sepAttr === 'false'
          ? false
          : undefined;

    if (Number.isSafeInteger(count) && count >= 2 && count <= 12) {
      columns = {
        count,
        ...(separator !== undefined ? { separator } : {}),
        ...(spaceTwips !== undefined ? { spacePx: twipsToPx(spaceTwips) } : {}),
      };
    }
  }

  const breakVal = wordAttr(typeEl, 'val');
  const breakType: PageSectionBreak | undefined =
    breakVal === 'continuous' ||
    breakVal === 'evenPage' ||
    breakVal === 'nextPage' ||
    breakVal === 'oddPage'
      ? breakVal
      : undefined;

  if (breakVal && !breakType) {
    unsupportedFeatures.push({
      feature: 'section-break',
      lossy: true,
      message: `DOCX section break type "${breakVal}" was omitted.`,
    });
  }

  const titlePgVal = wordAttr(titlePg, 'val')?.toLowerCase();
  const differentFirstPage =
    titlePg !== undefined &&
    titlePgVal !== '0' &&
    titlePgVal !== 'false' &&
    titlePgVal !== 'off'
      ? true
      : undefined;

  if (wordChild(sectPr, 'pgBorders')) {
    unsupportedFeatures.push({
      feature: 'page-borders',
      lossy: false,
      message: 'DOCX section page borders were omitted.',
    });
  }
  const lineNumbers = readWordLineNumbers(wordChild(sectPr, 'lnNumType'));
  const pgNumType = wordChild(sectPr, 'pgNumType');
  const pgNumStartRaw = wordAttr(pgNumType, 'start');
  const pgNumStart =
    pgNumStartRaw !== undefined
      ? Number.parseInt(pgNumStartRaw, 10)
      : undefined;
  const pageNumbering: PageNumbering | undefined =
    pgNumStart !== undefined &&
    Number.isSafeInteger(pgNumStart) &&
    pgNumStart >= 0 &&
    pgNumStart <= 99_999
      ? { startAt: pgNumStart }
      : undefined;

  if (
    pgNumType &&
    wordAttr(pgNumType, 'fmt') !== undefined &&
    wordAttr(pgNumType, 'fmt') !== 'decimal'
  ) {
    unsupportedFeatures.push({
      feature: 'page-numbering',
      lossy: false,
      message: 'DOCX section page numbering format was omitted.',
    });
  }
  const vAlign = wordChild(sectPr, 'vAlign');
  const vAlignVal = wordAttr(vAlign, 'val')?.toLowerCase();

  if (vAlignVal && vAlignVal !== 'top') {
    unsupportedFeatures.push({
      feature: 'section-vertical-align',
      lossy: false,
      message: 'DOCX section vertical alignment was omitted.',
    });
  }
  if (hasSectPrChange) {
    unsupportedFeatures.push({
      feature: 'section-properties-change',
      lossy: true,
      message: 'DOCX tracked section property change was omitted.',
    });
  }

  const headerParts: { default?: string; even?: string; first?: string } = {};
  const footerParts: { default?: string; even?: string; first?: string } = {};

  for (const child of xmlChildElements(sectPr)) {
    const isHeader = isWordElement(child, 'headerReference');
    const isFooter = isWordElement(child, 'footerReference');

    if (!isHeader && !isFooter) continue;
    const slotRaw = wordAttr(child, 'type') ?? 'default';
    const slot =
      slotRaw === 'first' || slotRaw === 'even' ? slotRaw : 'default';
    const relId = xmlGetAttribute(child, 'id');
    const target = relId ? relTargetById.get(relId) : undefined;

    if (!target) continue;
    if (isHeader) headerParts[slot] = target;
    else footerParts[slot] = target;
  }

  return {
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
    ...(breakType ? { breakType } : {}),
    ...(columns ? { columns } : {}),
    ...(differentFirstPage ? { differentFirstPage } : {}),
    footerParts,
    hasSectPrChange,
    headerParts,
    ...(lineNumbers ? { lineNumbers } : {}),
    margins,
    orientation,
    ...(pageNumbering ? { pageNumbering } : {}),
    preset,
    ...(size ? { size } : {}),
    unsupportedFeatures,
  };
};

const mapPartSlotsToRoots = (
  parts: Readonly<{ default?: string; even?: string; first?: string }>,
  rootByPart: ReadonlyMap<string, string>
): PageStoryRoots | undefined => {
  const out: { default?: string; even?: string; first?: string } = {};

  for (const slot of ['default', 'first', 'even'] as const) {
    const part = parts[slot];
    const root = part ? rootByPart.get(part) : undefined;

    if (root) out[slot] = root;
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

/** Build canonical `PageSettings` from parsed Word `<w:sectPr>` sections and decoded story root IDs. */
export const buildPageSettingsFromWordSections = (
  sections: readonly ParsedWordSection[],
  rootByPart: ReadonlyMap<string, string>,
  evenAndOddHeaders?: boolean
): PageSettings | null => {
  const first = sections[0];
  if (!first) return null;

  const mapSection = (
    section: ParsedWordSection,
    idx: number
  ): PageSectionSettings => {
    const headerRoots = mapPartSlotsToRoots(section.headerParts, rootByPart);
    const footerRoots = mapPartSlotsToRoots(section.footerParts, rootByPart);
    return {
      ...(idx < sections.length - 1 && section.afterBlockIndex !== undefined
        ? { afterBlockIndex: section.afterBlockIndex }
        : {}),
      ...(section.breakType ? { breakType: section.breakType } : {}),
      ...(section.columns ? { columns: section.columns } : {}),
      ...(section.differentFirstPage ? { differentFirstPage: true } : {}),
      ...(footerRoots ? { footerRoots } : {}),
      ...(headerRoots ? { headerRoots } : {}),
      margins: section.margins,
      orientation: section.orientation,
      ...(section.pageNumbering
        ? { pageNumbering: section.pageNumbering }
        : {}),
      preset: section.preset,
      ...(section.size ? { size: section.size } : {}),
    };
  };

  if (sections.length === 1) {
    const { orientation, ...mapped } = mapSection(first, 0);
    return pageSettingsCodec.decode({
      ...mapped,
      ...(evenAndOddHeaders ? { differentOddEven: true } : {}),
      ...(orientation !== 'portrait' ? { orientation } : {}),
    });
  }

  return pageSettingsCodec.decode({
    ...(evenAndOddHeaders ? { differentOddEven: true } : {}),
    margins: first.margins,
    ...(first.orientation !== 'portrait'
      ? { orientation: first.orientation }
      : {}),
    ...(first.pageNumbering ? { pageNumbering: first.pageNumbering } : {}),
    preset: first.preset,
    sections: sections.map(mapSection),
  });
};
