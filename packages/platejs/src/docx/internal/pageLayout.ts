import {
  PAGE_CHROME_SECTION_BREAK_TYPE,
  type PageChromeNodeLike,
  projectPageSettingsFromNodes,
  normalizeWatermarkConfig,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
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
  type PageSettings,
  type PageSettingsJson,
  type PageSizePx,
  type PageStoryRoots,
  pageSettingsCodec,
  type PageSectionSettings,
} from '../../pagination';
import {
  type EditorDocumentValue,
  isRecord,
} from './plateViewAdapter.internal';
import { parseTwipUnit, pixelToTwip, twipToPixel } from './units';
import {
  type DocxRow,
  decodeRows,
  encodeRows,
  el,
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlGetAttribute,
  type XmlElement,
} from './xmlTree';

export const SHARED_STATE_RECORD_SET = 'shared-state';

export type ResolvedMargins = Readonly<{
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
  margins: ResolvedMargins;
  orientation: PageOrientation;
  pageHeight: number;
  pageNumbering?: PageNumbering;
  pageWidth: number;
}>;

/** Read and validate persisted `layout.page` settings from `document.records['shared-state']` or `document.meta`, if present. */
export const readDocumentPageSettings = (
  document: EditorDocumentValue
): PageSettings | null => {
  const sharedEntry =
    document.records?.[SHARED_STATE_RECORD_SET]?.[PAGE_SETTINGS_FIELD_KEY];
  const raw =
    (isRecord(sharedEntry) && Object.hasOwn(sharedEntry, 'value')
      ? sharedEntry.value
      : undefined) ?? document.meta?.[PAGE_SETTINGS_FIELD_KEY];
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
 * blocks via `platejs/pagination`'s canonical projector.
 */
export const resolveDocxPageSettingsForNodes = (
  nodes: readonly unknown[] | undefined,
  baseSettings: PageSettings | null,
  options?: Readonly<{ storedHasBreaks?: boolean }>
): PageSettings | null => {
  const breakNodes: PageChromeNodeLike[] = [];
  const rawBreakBySectionIndex: Record<number, Record<string, unknown>> = {};
  let breakCount = 0;

  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!isRecord(node)) continue;
    if (node.type === PAGE_CHROME_SECTION_BREAK_TYPE) {
      breakCount += 1;
      rawBreakBySectionIndex[breakCount] = node;
    }
    breakNodes.push(node);
  }

  if (!options?.storedHasBreaks && breakCount === 0) return baseSettings;

  let baseWithoutSections: PageSettings | null = null;
  if (baseSettings) {
    const { sections: _dropped, ...rest } = baseSettings;
    baseWithoutSections = rest;
  }
  if (breakCount === 0) return baseWithoutSections;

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

/** Collect every named story root referenced by `headerRoots` and `footerRoots` in `settings`. */
export const collectPageLayoutStoryRoots = (
  settings: PageSettings | null | undefined
): ReadonlySet<string> => {
  const roots = new Set<string>();
  if (!settings) return roots;
  const addStory = (story: PageStoryRoots | undefined) => {
    for (const root of [story?.default, story?.first, story?.even]) {
      if (root) roots.add(root);
    }
  };
  addStory(settings.headerRoots);
  addStory(settings.footerRoots);
  for (const section of settings.sections ?? []) {
    addStory(section.headerRoots);
    addStory(section.footerRoots);
  }
  return roots;
};

export const MIN_NARROWED_WIDTH = 360;

/** Page margin dimensions in twips (twentieths of a point) or CSS unit strings. */
export type Margins = {
  bottom?: number | string;
  footer?: number | string;
  gutter?: number | string;
  header?: number | string;
  left?: number | string;
  right?: number | string;
  top?: number | string;
};

/** Page width and height in twips (twentieths of a point) or CSS unit strings. */
export type PageSize = {
  height?: number | string;
  width?: number | string;
};

const DEFAULT_MARGINS: ResolvedMargins = {
  bottom: 1440,
  footer: 720,
  gutter: 0,
  header: 720,
  left: 1440,
  right: 1440,
  top: 1440,
};

export const resolvePageLayoutContext = (
  options: Readonly<{
    margins?: Margins;
    orientation?: 'landscape' | 'portrait';
    pageSettings?: PageSettings;
    pageSize?: PageSize;
  }>
) => {
  const { margins: overrides, pageSize, pageSettings } = options;
  const explicit = overrides ? { ...DEFAULT_MARGINS } : undefined;
  if (overrides && explicit) {
    for (const key of Object.keys(explicit) as Array<keyof Margins>) {
      explicit[key] = parseTwipUnit(overrides[key], explicit[key], true);
    }
  }
  const orientation =
    options.orientation ?? pageSettings?.orientation ?? 'portrait';
  const width = parseTwipUnit(pageSize?.width, PRESET_TWIPS.letter.width);
  const height = parseTwipUnit(pageSize?.height, PRESET_TWIPS.letter.height);
  const dims =
    orientation === 'portrait'
      ? { pageWidth: width, pageHeight: height }
      : { pageWidth: height, pageHeight: width };
  const resolvedSections = pageSettings
    ? resolveDocxSectionsFromPageSettings(
        pageSettings,
        {
          margins: explicit,
          orientation,
          ...(pageSize ? dims : {}),
        },
        DEFAULT_MARGINS
      )
    : undefined;
  const first = resolvedSections?.[0];
  const { pageWidth, pageHeight } = first ?? dims;
  const margins = first?.margins ?? explicit ?? { ...DEFAULT_MARGINS };
  return {
    availableDocumentSpace: Math.max(
      MIN_NARROWED_WIDTH,
      pageWidth - margins.left - margins.right
    ),
    margins,
    orientation: first?.orientation ?? options.orientation ?? 'portrait',
    pageHeight,
    pageWidth,
    resolvedSections,
  };
};

const marginsToTwips = (
  margins: PageMargins,
  fallback: ResolvedMargins,
  headerMarginPx?: number,
  footerMarginPx?: number
): ResolvedMargins => {
  const side = (key: 'bottom' | 'left' | 'right' | 'top') =>
    pixelToTwip(typeof margins === 'number' ? margins : margins[key]);
  return {
    ...fallback,
    bottom: side('bottom'),
    left: side('left'),
    right: side('right'),
    top: side('top'),
    header:
      headerMarginPx === undefined
        ? fallback.header
        : pixelToTwip(headerMarginPx),
    footer:
      footerMarginPx === undefined
        ? fallback.footer
        : pixelToTwip(footerMarginPx),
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

const orientPage = (w: number, h: number, orientation: PageOrientation) =>
  (orientation === 'landscape' && h > w) ||
  (orientation === 'portrait' && w > h)
    ? { height: w, width: h }
    : { height: h, width: w };

const sizeToTwips = (
  preset: PagePreset,
  size: PageSizePx | undefined,
  orientation: PageOrientation
): Readonly<{ height: number; width: number }> => {
  const presetDims = Object.hasOwn(PRESET_TWIPS, preset)
    ? PRESET_TWIPS[preset]
    : PRESET_TWIPS.letter;
  const w = size ? pixelToTwip(size.widthPx) : presetDims.width;
  const h = size ? pixelToTwip(size.heightPx) : presetDims.height;
  return orientPage(w, h, orientation);
};

/** Resolve `PageSettings` (plus optional top-level export overrides) into ordered OOXML sections. */
const resolveDocxSectionsFromPageSettings = (
  settings: PageSettings,
  overrides: Readonly<{
    margins?: ResolvedMargins;
    orientation?: PageOrientation;
    pageHeight?: number;
    pageWidth?: number;
  }>,
  fallbackMargins: ResolvedMargins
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

  const rawSections = settings.sections?.length ? settings.sections : [{}];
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
            ? orientPage(overrides.pageWidth, overrides.pageHeight, orientation)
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
    const storyRoots = (
      specific: PageStoryRoots | undefined,
      defaults: PageStoryRoots | undefined,
      prev: PageStoryRoots | undefined,
      link: boolean | undefined
    ) => {
      if (specific || (index > 0 && link === false)) return specific;
      return index > 0 && link === true ? prev : defaults;
    };
    const headerRoots = storyRoots(
      section.headerRoots,
      settings.headerRoots,
      prevHeaderRoots,
      section.linkHeaderToPrevious
    );
    const footerRoots = storyRoots(
      section.footerRoots,
      settings.footerRoots,
      prevFooterRoots,
      section.linkFooterToPrevious
    );
    prevHeaderRoots = headerRoots;
    prevFooterRoots = footerRoots;
    const pageNumbering = section.pageNumbering ?? settings.pageNumbering;
    return {
      ...(index < rawSections.length - 1 &&
      section.afterBlockIndex !== undefined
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

export {
  normalizeWatermarkConfig,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
};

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
  element: XmlElement | undefined,
  local: string
): number | undefined => {
  const raw = wordAttr(element, local);

  if (raw === undefined) return undefined;
  const parsed = Number.parseInt(raw, 10);

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const twipsToPx = (twips: number): number => Math.round(twipToPixel(twips));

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

type SectionProperties = {
  breakValue?: string;
  columns?: PageColumns;
  differentFirstPage?: boolean;
  lineNumbers?: PageLineNumbersConfig;
  pageNumbering?: PageNumbering;
  pageSize?: XmlElement;
  margins?: XmlElement;
  hasUnequalCols?: boolean;
  nonDecimal?: boolean;
};
type SectionOutput = ResolvedDocxSection & {
  lineNumbers?: PageLineNumbersConfig;
};

const sectionRows: ReadonlyArray<DocxRow<SectionProperties, SectionOutput>> = [
  [
    'type',
    (node, out) => {
      out.breakValue = wordAttr(node, 'val');
    },
    ({ breakType }, tag) =>
      breakType ? el(tag, { 'w:val': breakType }) : undefined,
  ],
  [
    'pgSz',
    (node, out) => {
      out.pageSize = node;
    },
    (v, tag) =>
      el(tag, {
        'w:h': v.pageHeight,
        'w:orient': v.orientation,
        'w:w': v.pageWidth,
      }),
  ],
  [
    'pgMar',
    (node, out) => {
      out.margins = node;
    },
    ({ margins: m }, tag) =>
      el(tag, {
        'w:bottom': m.bottom,
        'w:footer': m.footer,
        'w:gutter': m.gutter,
        'w:header': m.header,
        'w:left': m.left,
        'w:right': m.right,
        'w:top': m.top,
      }),
  ],
  [
    'lnNumType',
    (node, out) => {
      out.lineNumbers = readWordLineNumbers(node);
    },
    ({ lineNumbers }, tag) => {
      if (!lineNumbers?.enabled) return undefined;
      const start = Math.max(1, Math.round(lineNumbers.start) || 1);
      return el(tag, {
        'w:countBy': Math.max(
          1,
          Math.min(100, Math.round(lineNumbers.step) || 1)
        ),
        'w:restart': lineNumbers.restart,
        'w:start': start > 1 ? start - 1 : undefined,
      });
    },
  ],
  [
    'pgNumType',
    (node, out) => {
      const startAt = parseTwipsAttr(node, 'start');
      if (startAt !== undefined && startAt <= 99_999) {
        out.pageNumbering = { startAt };
      }
      out.nonDecimal = (wordAttr(node, 'fmt') ?? 'decimal') !== 'decimal';
    },
    ({ pageNumbering }, tag) =>
      pageNumbering?.startAt === undefined
        ? undefined
        : el(tag, { 'w:start': pageNumbering.startAt }),
  ],
  [
    'cols',
    (node, out) => {
      const count = Number.parseInt(wordAttr(node, 'num') ?? '1', 10);
      const space = parseTwipsAttr(node, 'space');
      const sep = wordAttr(node, 'sep');
      out.hasUnequalCols =
        ['0', 'false', 'off'].includes(
          wordAttr(node, 'equalWidth')?.toLowerCase() ?? ''
        ) || xmlChildElements(node).some((c) => isWordElement(c, 'col'));
      if (count >= 2 && count <= 12) {
        const separator =
          sep === '1' || sep === 'true'
            ? true
            : sep === '0' || sep === 'false'
              ? false
              : undefined;
        out.columns = {
          count,
          ...(separator !== undefined ? { separator } : {}),
          ...(space !== undefined ? { spacePx: twipsToPx(space) } : {}),
        };
      }
    },
    ({ columns }, tag) =>
      columns && columns.count >= 2
        ? el(tag, {
            'w:num': columns.count,
            'w:sep': columns.separator ? '1' : undefined,
            'w:space':
              columns.spacePx === undefined
                ? undefined
                : pixelToTwip(columns.spacePx),
          })
        : undefined,
  ],
  [
    'titlePg',
    (node, out) => {
      out.differentFirstPage = !['0', 'false', 'off'].includes(
        wordAttr(node, 'val')?.toLowerCase() ?? ''
      );
    },
    ({ differentFirstPage }, tag) => (differentFirstPage ? el(tag) : undefined),
  ],
];

export const writeSectionProperties = (
  section: ResolvedDocxSection,
  lineNumbers: PageLineNumbersConfig | undefined
) => encodeRows(sectionRows, { ...section, lineNumbers });

export const parseWordSectionProperties = (
  sectPr: XmlElement,
  relTargetById: ReadonlyMap<string, string>,
  afterBlockIndex?: number
): ParsedWordSection => {
  const {
    breakValue,
    columns,
    differentFirstPage,
    lineNumbers,
    pageNumbering,
    pageSize,
    margins: pgMar,
    hasUnequalCols,
    nonDecimal,
  } = decodeRows(sectionRows, sectPr, {});
  const hasSectPrChange = wordChild(sectPr, 'sectPrChange') !== undefined;
  const w = parseTwipsAttr(pageSize, 'w') ?? PRESET_TWIPS.letter.width;
  const h = parseTwipsAttr(pageSize, 'h') ?? PRESET_TWIPS.letter.height;
  const orient = wordAttr(pageSize, 'orient');
  const orientation: PageOrientation =
    orient === 'landscape' || (orient !== 'portrait' && w > h)
      ? 'landscape'
      : 'portrait';
  const widthPx = twipsToPx(w);
  const heightPx = twipsToPx(h);
  const matches = (paper: PagePreset) =>
    matchesDimensions(
      widthPx,
      heightPx,
      twipsToPx(PRESET_TWIPS[paper].width),
      twipsToPx(PRESET_TWIPS[paper].height)
    );
  const preset = matches('a4') ? 'a4' : 'letter';
  const size =
    preset === 'a4' || matches('letter') ? undefined : { heightPx, widthPx };
  const margin = (side: 'top' | 'left' | 'bottom' | 'right') =>
    twipsToPx(parseTwipsAttr(pgMar, side) ?? DEFAULT_MARGINS[side]);
  const top = margin('top');
  const bottom = margin('bottom');
  const left = margin('left');
  const right = margin('right');
  const margins =
    top === bottom && top === right && top === left
      ? top
      : { bottom, left, right, top };
  const unsupportedFeatures: Array<{
    feature: string;
    lossy: boolean;
    message: string;
  }> = [];
  const omit = (feature: string, message: string, lossy = false) => {
    unsupportedFeatures.push({ feature, lossy, message });
  };
  const breakType =
    breakValue === 'continuous' ||
    breakValue === 'evenPage' ||
    breakValue === 'nextPage' ||
    breakValue === 'oddPage'
      ? breakValue
      : undefined;
  if (hasUnequalCols) {
    omit(
      'section-columns',
      'DOCX unequal section column widths were omitted.',
      true
    );
  }
  if (breakValue && !breakType) {
    omit(
      'section-break',
      `DOCX section break type "${breakValue}" was omitted.`,
      true
    );
  }
  if (wordChild(sectPr, 'pgBorders')) {
    omit('page-borders', 'DOCX section page borders were omitted.');
  }
  if (nonDecimal) {
    omit('page-numbering', 'DOCX section page numbering format was omitted.');
  }
  const align = wordAttr(wordChild(sectPr, 'vAlign'), 'val')?.toLowerCase();
  if (align && align !== 'top') {
    omit(
      'section-vertical-align',
      'DOCX section vertical alignment was omitted.'
    );
  }
  if (hasSectPrChange) {
    omit(
      'section-properties-change',
      'DOCX tracked section property change was omitted.',
      true
    );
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
