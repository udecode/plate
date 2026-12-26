import {
  normalizeWatermarkConfig,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  type PageChromeNodeLike,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
  projectPageSettingsFromNodes,
} from '../../page-chrome';
import {
  DEFAULT_PAGE_SETTINGS,
  PAGE_SETTINGS_FIELD_KEY,
  type PageColumns,
  type PageMargins,
  type PageNumbering,
  type PageOrientation,
  type PagePreset,
  type PageSectionBreak,
  type PageSectionSettings,
  type PageSettings,
  type PageSettingsJson,
  type PageSizePx,
  type PageStoryRoots,
  pageSettingsCodec,
} from '../../pagination';
import type { EditorDocumentValue } from './plateAdapter.internal';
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

export const PX_TO_TWIPS = 15;
const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;
const LETTER_WIDTH_PX = 816;
const LETTER_HEIGHT_PX = 1056;
const PRESET_TOLERANCE_PX = 4;

export type ResolvedDocxMarginsTwips = Readonly<{
  bottom: number;
  footer: number;
  gutter: number;
  header: number;
  left: number;
  right: number;
  top: number;
}>;

export type ResolvedDocxSection = Readonly<{
  afterBlockIndex?: number;
  breakType?: PageSectionBreak;
  columns?: PageColumns;
  differentFirstPage?: boolean;
  footerRoots?: PageStoryRoots;
  headerRoots?: PageStoryRoots;
  margins: ResolvedDocxMarginsTwips;
  orientation: PageOrientation;
  pageHeight: number;
  pageNumbering?: PageNumbering;
  pageWidth: number;
}>;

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SHARED_STATE_RECORD_SET = 'shared-state';

/** Read and validate persisted `layout.page` settings from `document.records['shared-state']` or `document.meta`, if present. */
export const readDocumentPageSettings = (
  document: EditorDocumentValue
): PageSettings | null => {
  const sharedEntry =
    document.records?.[SHARED_STATE_RECORD_SET]?.[PAGE_SETTINGS_FIELD_KEY];
  const rawFromRecord =
    isRecord(sharedEntry) && Object.hasOwn(sharedEntry, 'value')
      ? sharedEntry.value
      : undefined;
  const raw = rawFromRecord ?? document.meta?.[PAGE_SETTINGS_FIELD_KEY];

  if (raw === undefined || raw === null) return null;

  const candidate =
    isRecord(raw) &&
    typeof raw.version === 'number' &&
    Object.hasOwn(raw, 'value')
      ? raw.value
      : raw;

  if (candidate === null || candidate === undefined) return null;

  try {
    return pageSettingsCodec.decode(candidate);
  } catch {
    return null;
  }
};

/** Returns true when `nodes` contains at least one top-level `sectionBreak` block. */
export const hasTopLevelSectionBreakNodes = (
  nodes: readonly unknown[] | undefined
): boolean =>
  Array.isArray(nodes) &&
  nodes.some(
    (node) => isRecord(node) && node.type === PAGE_CHROME_SECTION_BREAK_TYPE
  );

/**
 * Derive effective `PageSettings` for DOCX export from top-level `sectionBreak`
 * blocks via `platejs/pagination`'s canonical projector. Preserves explicit or
 * DOCX-imported `layout.page.sections` when neither the stored nor projected
 * document contains `sectionBreak` blocks, and strips stale baked sections when
 * stored `sectionBreak` blocks were filtered out by a projection.
 */
export const resolveDocxPageSettingsForNodes = (
  nodes: readonly unknown[] | undefined,
  baseSettings: PageSettings | null,
  options?: Readonly<{ storedHasBreaks?: boolean }>
): PageSettings | null => {
  const breakNodes: PageChromeNodeLike[] = [];
  const rawBreakBySectionIndex: Record<number, Record<string, unknown>> = {};
  let breakCount = 0;

  if (Array.isArray(nodes)) {
    for (const node of nodes) {
      if (isRecord(node)) {
        if (node.type === PAGE_CHROME_SECTION_BREAK_TYPE) {
          breakCount += 1;
          rawBreakBySectionIndex[breakCount] = node;
        }
        breakNodes.push(node);
      }
    }
  }

  const projectedHasBreaks = breakCount > 0;
  const storedHasBreaks = Boolean(options?.storedHasBreaks);

  if (!storedHasBreaks && !projectedHasBreaks) {
    return baseSettings;
  }

  const baseWithoutSections: PageSettings | null = baseSettings
    ? (() => {
        const { sections: _dropped, ...rest } = baseSettings;

        return rest;
      })()
    : null;

  if (!projectedHasBreaks) {
    return baseWithoutSections;
  }

  const projected = projectPageSettingsFromNodes(
    breakNodes,
    baseWithoutSections ?? DEFAULT_PAGE_SETTINGS
  );

  // When `layout.page` was unset, omit implicit defaults on projected sections
  // so explicit `exportDocx(..., { pageSize, margins, orientation })` options win.
  const sections =
    baseWithoutSections === null && projected.sections
      ? projected.sections.map((section, idx) => {
          const rawBreak = rawBreakBySectionIndex[idx];
          const { margins: _m, orientation: _o, preset: _p, ...rest } = section;

          return {
            ...rest,
            ...(rawBreak?.margins !== undefined && section.margins !== undefined
              ? { margins: section.margins }
              : {}),
            ...(rawBreak?.orientation !== undefined &&
            section.orientation !== undefined
              ? { orientation: section.orientation }
              : {}),
            ...(rawBreak?.preset !== undefined && section.preset !== undefined
              ? { preset: section.preset }
              : {}),
          };
        })
      : projected.sections;

  return pageSettingsCodec.decode({
    ...projected,
    ...(sections ? { sections } : {}),
  });
};

/** Encode `PageSettings` into the canonical `records['shared-state']['layout.page']` register entry. */
export const encodeDocumentPageSettingsRecord = (
  settings: PageSettings
): Readonly<{
  value: Readonly<{ value: PageSettingsJson; version: 1 }>;
  writeId: string;
}> =>
  Object.freeze({
    value: Object.freeze({
      value: pageSettingsCodec.encode(settings),
      version: 1,
    }),
    writeId: 'docx:layout.page',
  });

export { SHARED_STATE_RECORD_SET };

/** Collect every named story root referenced by `headerRoots` and `footerRoots` in `settings`. */
export const collectPageLayoutStoryRoots = (
  settings: PageSettings | null | undefined
): ReadonlySet<string> => {
  const roots = new Set<string>();

  if (!settings) return roots;

  const addStoryRoots = (story: PageStoryRoots | undefined) => {
    if (!story) return;
    if (story.default) roots.add(story.default);
    if (story.first) roots.add(story.first);
    if (story.even) roots.add(story.even);
  };

  addStoryRoots(settings.headerRoots);
  addStoryRoots(settings.footerRoots);
  for (const section of settings.sections ?? []) {
    addStoryRoots(section.headerRoots);
    addStoryRoots(section.footerRoots);
  }

  return roots;
};

const marginsToTwips = (
  margins: PageMargins,
  fallback: ResolvedDocxMarginsTwips,
  headerMarginPx?: number,
  footerMarginPx?: number
): ResolvedDocxMarginsTwips => {
  const header =
    headerMarginPx !== undefined
      ? Math.round(headerMarginPx * PX_TO_TWIPS)
      : fallback.header;
  const footer =
    footerMarginPx !== undefined
      ? Math.round(footerMarginPx * PX_TO_TWIPS)
      : fallback.footer;

  if (typeof margins === 'number') {
    const twips = Math.round(margins * PX_TO_TWIPS);

    return {
      bottom: twips,
      footer,
      gutter: fallback.gutter,
      header,
      left: twips,
      right: twips,
      top: twips,
    };
  }

  return {
    bottom: Math.round(margins.bottom * PX_TO_TWIPS),
    footer,
    gutter: fallback.gutter,
    header,
    left: Math.round(margins.left * PX_TO_TWIPS),
    right: Math.round(margins.right * PX_TO_TWIPS),
    top: Math.round(margins.top * PX_TO_TWIPS),
  };
};

const PRESET_TWIPS: Readonly<
  Record<PagePreset, Readonly<{ height: number; width: number }>>
> = {
  a3: { height: 23_811, width: 16_838 },
  a4: { height: 16_838, width: 11_906 },
  a5: { height: 11_906, width: 8391 },
  b4: { height: 20_013, width: 14_173 },
  b5: { height: 14_173, width: 9978 },
  executive: { height: 15_120, width: 10_440 },
  folio: { height: 18_720, width: 12_240 },
  legal: { height: 20_160, width: 12_240 },
  letter: { height: 15_840, width: 12_240 },
  statement: { height: 12_240, width: 7920 },
  tabloid: { height: 24_480, width: 15_840 },
};

const sizeToTwips = (
  preset: PagePreset,
  size: PageSizePx | undefined,
  orientation: PageOrientation
): Readonly<{ height: number; width: number }> => {
  const presetDims = Object.hasOwn(PRESET_TWIPS, preset)
    ? PRESET_TWIPS[preset]
    : PRESET_TWIPS.letter;
  const baseWidthTwips = size
    ? Math.round(size.widthPx * PX_TO_TWIPS)
    : presetDims.width;
  const baseHeightTwips = size
    ? Math.round(size.heightPx * PX_TO_TWIPS)
    : presetDims.height;

  if (orientation === 'landscape' && baseHeightTwips > baseWidthTwips) {
    return { height: baseWidthTwips, width: baseHeightTwips };
  }
  if (orientation === 'portrait' && baseWidthTwips > baseHeightTwips) {
    return { height: baseWidthTwips, width: baseHeightTwips };
  }

  return { height: baseHeightTwips, width: baseWidthTwips };
};

/** Resolve `PageSettings` (plus optional top-level export overrides) into ordered OOXML sections. */
export const resolveDocxSectionsFromPageSettings = (
  settings: PageSettings,
  overrides: Readonly<{
    margins?: ResolvedDocxMarginsTwips;
    orientation?: PageOrientation;
    pageHeight?: number;
    pageWidth?: number;
  }>,
  fallbackMargins: ResolvedDocxMarginsTwips
): readonly ResolvedDocxSection[] => {
  const baseOrientation: PageOrientation =
    overrides.orientation ?? settings.orientation ?? 'portrait';
  const baseDims =
    overrides.pageWidth !== undefined && overrides.pageHeight !== undefined
      ? { height: overrides.pageHeight, width: overrides.pageWidth }
      : sizeToTwips(settings.preset, settings.size, baseOrientation);
  const baseMargins =
    overrides.margins ??
    marginsToTwips(
      settings.margins,
      fallbackMargins,
      settings.headerMarginPx,
      settings.footerMarginPx
    );

  const rawSections = settings.sections;

  if (!rawSections || rawSections.length === 0) {
    return [
      {
        ...(settings.columns ? { columns: settings.columns } : {}),
        ...(settings.differentFirstPage ? { differentFirstPage: true } : {}),
        ...(settings.footerRoots ? { footerRoots: settings.footerRoots } : {}),
        ...(settings.headerRoots ? { headerRoots: settings.headerRoots } : {}),
        margins: baseMargins,
        orientation: baseOrientation,
        pageHeight: baseDims.height,
        ...(settings.pageNumbering
          ? { pageNumbering: settings.pageNumbering }
          : {}),
        pageWidth: baseDims.width,
      },
    ];
  }

  let prevHeaderRoots: PageSettings['headerRoots'] = settings.headerRoots;
  let prevFooterRoots: PageSettings['footerRoots'] = settings.footerRoots;

  return rawSections.map((section, index) => {
    const orientation = section.orientation ?? baseOrientation;
    const preset = section.preset ?? settings.preset;
    const dims =
      section.size !== undefined || section.preset !== undefined
        ? sizeToTwips(preset, section.size ?? settings.size, orientation)
        : section.orientation !== undefined
          ? overrides.pageWidth !== undefined &&
            overrides.pageHeight !== undefined
            ? orientation === 'landscape'
              ? {
                  height: Math.min(overrides.pageWidth, overrides.pageHeight),
                  width: Math.max(overrides.pageWidth, overrides.pageHeight),
                }
              : {
                  height: Math.max(overrides.pageWidth, overrides.pageHeight),
                  width: Math.min(overrides.pageWidth, overrides.pageHeight),
                }
            : sizeToTwips(preset, settings.size, orientation)
          : baseDims;
    const secHeaderMarginPx = section.headerMarginPx ?? settings.headerMarginPx;
    const secFooterMarginPx = section.footerMarginPx ?? settings.footerMarginPx;
    const margins =
      section.margins !== undefined ||
      section.headerMarginPx !== undefined ||
      section.footerMarginPx !== undefined
        ? marginsToTwips(
            section.margins ?? settings.margins,
            fallbackMargins,
            secHeaderMarginPx,
            secFooterMarginPx
          )
        : baseMargins;
    const columns = section.columns ?? settings.columns;
    const differentFirstPage =
      section.differentFirstPage ?? settings.differentFirstPage;
    const headerRoots =
      index === 0
        ? (section.headerRoots ?? settings.headerRoots)
        : section.linkHeaderToPrevious === true
          ? (section.headerRoots ?? prevHeaderRoots)
          : section.linkHeaderToPrevious === false
            ? section.headerRoots
            : (section.headerRoots ?? settings.headerRoots);
    const footerRoots =
      index === 0
        ? (section.footerRoots ?? settings.footerRoots)
        : section.linkFooterToPrevious === true
          ? (section.footerRoots ?? prevFooterRoots)
          : section.linkFooterToPrevious === false
            ? section.footerRoots
            : (section.footerRoots ?? settings.footerRoots);
    prevHeaderRoots = headerRoots;
    prevFooterRoots = footerRoots;
    const pageNumbering = section.pageNumbering ?? settings.pageNumbering;
    const isLast = index === rawSections.length - 1;

    return {
      ...(!isLast && section.afterBlockIndex !== undefined
        ? { afterBlockIndex: section.afterBlockIndex }
        : {}),
      ...(section.breakType ? { breakType: section.breakType } : {}),
      ...(columns ? { columns } : {}),
      ...(differentFirstPage ? { differentFirstPage: true } : {}),
      ...(footerRoots ? { footerRoots } : {}),
      ...(headerRoots ? { headerRoots } : {}),
      margins,
      orientation,
      pageHeight: dims.height,
      ...(pageNumbering ? { pageNumbering } : {}),
      pageWidth: dims.width,
    };
  });
};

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

  const firstHeaders = mapPartSlotsToRoots(first.headerParts, rootByPart);
  const firstFooters = mapPartSlotsToRoots(first.footerParts, rootByPart);

  if (sections.length === 1) {
    return pageSettingsCodec.decode({
      ...(first.columns ? { columns: first.columns } : {}),
      ...(first.differentFirstPage ? { differentFirstPage: true } : {}),
      ...(evenAndOddHeaders ? { differentOddEven: true } : {}),
      ...(firstFooters ? { footerRoots: firstFooters } : {}),
      ...(firstHeaders ? { headerRoots: firstHeaders } : {}),
      margins: first.margins,
      ...(first.orientation !== 'portrait'
        ? { orientation: first.orientation }
        : {}),
      ...(first.pageNumbering ? { pageNumbering: first.pageNumbering } : {}),
      preset: first.preset,
      ...(first.size ? { size: first.size } : {}),
    });
  }

  const mappedSections: PageSectionSettings[] = sections.map((section, idx) => {
    const headerRoots = mapPartSlotsToRoots(section.headerParts, rootByPart);
    const footerRoots = mapPartSlotsToRoots(section.footerParts, rootByPart);
    const isLast = idx === sections.length - 1;

    return {
      ...(!isLast && section.afterBlockIndex !== undefined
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
  });

  return pageSettingsCodec.decode({
    ...(evenAndOddHeaders ? { differentOddEven: true } : {}),
    margins: first.margins,
    ...(first.orientation !== 'portrait'
      ? { orientation: first.orientation }
      : {}),
    ...(first.pageNumbering ? { pageNumbering: first.pageNumbering } : {}),
    preset: first.preset,
    sections: mappedSections,
  });
};
