import {
  normalizeWatermarkConfig,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  type PageChromeNodeLike,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
  projectPageSettingsFromNodes,
} from '../../page-chrome';
import * as PG from '../../pagination';
import { type EditorDocumentValue, isRecord } from './plateAdapter.internal';
import { defined, parseTwipUnit, pixelToTwip, twipToPixel } from './units';
import * as X from './xmlTree';

export {
  normalizeWatermarkConfig,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
};
export const SHARED_STATE_RECORD_SET = 'shared-state';
export const MIN_NARROWED_WIDTH = 360;

type ResolvedMargins = Readonly<{
  bottom: number;
  footer: number;
  gutter: number;
  header: number;
  left: number;
  right: number;
  top: number;
}>;
/** Page margin overrides accepted in points or CSS length strings. */
export type Margins = Partial<Record<keyof ResolvedMargins, number | string>>;
/** Page width and height overrides accepted in points or CSS length strings. */
export type PageSize = { height?: number | string; width?: number | string };

export type ResolvedDocxSection = Readonly<{
  afterBlockIndex?: number;
  breakType?: PG.PageSectionBreak;
  columns?: PG.PageColumns;
  differentFirstPage?: boolean;
  footerRoots?: PG.PageStoryRoots;
  headerRoots?: PG.PageStoryRoots;
  margins: ResolvedMargins;
  orientation: PG.PageOrientation;
  pageHeight: number;
  pageNumbering?: PG.PageNumbering;
  pageWidth: number;
}>;

export type ParsedWordSection = Readonly<{
  afterBlockIndex?: number;
  breakType?: PG.PageSectionBreak;
  columns?: PG.PageColumns;
  differentFirstPage?: boolean;
  footerParts: Readonly<{ default?: string; even?: string; first?: string }>;
  hasSectPrChange: boolean;
  headerParts: Readonly<{ default?: string; even?: string; first?: string }>;
  lineNumbers?: PageLineNumbersConfig;
  margins: PG.PageMargins;
  orientation: PG.PageOrientation;
  pageNumbering?: PG.PageNumbering;
  preset: PG.PagePreset;
  size?: PG.PageSizePx;
  unsupportedFeatures: ReadonlyArray<
    Readonly<{ feature: string; lossy: boolean; message: string }>
  >;
}>;

const DEFAULT_MARGINS: ResolvedMargins = {
  bottom: 1440,
  footer: 720,
  gutter: 0,
  header: 720,
  left: 1440,
  right: 1440,
  top: 1440,
};
const PRESET_TWIPS: Readonly<
  Record<PG.PagePreset, Readonly<{ height: number; width: number }>>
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

export const readDocumentPageSettings = (
  document: EditorDocumentValue
): PG.PageSettings | null => {
  const shared =
    document.records?.[SHARED_STATE_RECORD_SET]?.[PG.PAGE_SETTINGS_FIELD_KEY];
  const raw =
    (isRecord(shared) && Object.hasOwn(shared, 'value')
      ? shared.value
      : undefined) ?? document.meta?.[PG.PAGE_SETTINGS_FIELD_KEY];
  if (raw == null) return null;
  const cand =
    isRecord(raw) &&
    typeof raw.version === 'number' &&
    Object.hasOwn(raw, 'value')
      ? raw.value
      : raw;
  if (cand == null) return null;
  try {
    return PG.pageSettingsCodec.decode(cand);
  } catch {
    return null;
  }
};

export const hasTopLevelSectionBreakNodes = (
  nodes: readonly unknown[] | undefined
): boolean =>
  Array.isArray(nodes) &&
  nodes.some((n) => isRecord(n) && n.type === PAGE_CHROME_SECTION_BREAK_TYPE);

export const resolveDocxPageSettingsForNodes = (
  nodes: readonly unknown[] | undefined,
  baseSettings: PG.PageSettings | null,
  options?: Readonly<{ storedHasBreaks?: boolean }>
): PG.PageSettings | null => {
  const breakNodes: PageChromeNodeLike[] = [];
  const rawByIdx: Record<number, Record<string, unknown>> = {};
  let breakCount = 0;
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!isRecord(node)) continue;
    if (node.type === PAGE_CHROME_SECTION_BREAK_TYPE) {
      breakCount += 1;
      rawByIdx[breakCount] = node;
    }
    breakNodes.push(node);
  }
  if (!options?.storedHasBreaks && breakCount === 0) return baseSettings;
  const baseNoSec = baseSettings
    ? (({ sections: _s, ...r }) => r)(baseSettings)
    : null;
  if (breakCount === 0) return baseNoSec;
  const projected = projectPageSettingsFromNodes(
    breakNodes,
    baseNoSec ?? PG.DEFAULT_PAGE_SETTINGS
  );
  const sections =
    baseNoSec === null && projected.sections
      ? projected.sections.map((sec, idx) => {
          const raw = rawByIdx[idx];
          const { margins: _m, orientation: _o, preset: _p, ...rest } = sec;
          return {
            ...rest,
            ...(raw?.margins !== undefined && sec.margins !== undefined
              ? { margins: sec.margins }
              : {}),
            ...(raw?.orientation !== undefined && sec.orientation !== undefined
              ? { orientation: sec.orientation }
              : {}),
            ...(raw?.preset !== undefined && sec.preset !== undefined
              ? { preset: sec.preset }
              : {}),
          };
        })
      : projected.sections;
  return PG.pageSettingsCodec.decode({
    ...projected,
    ...(sections ? { sections } : {}),
  });
};

export const encodeDocumentPageSettingsRecord = (
  settings: PG.PageSettings
): Readonly<{
  value: Readonly<{ value: PG.PageSettingsJson; version: 1 }>;
  writeId: string;
}> =>
  Object.freeze({
    value: Object.freeze({
      value: PG.pageSettingsCodec.encode(settings),
      version: 1,
    }),
    writeId: 'docx:layout.page',
  });

export const collectPageLayoutStoryRoots = (
  settings: PG.PageSettings | null | undefined
): ReadonlySet<string> => {
  const roots = new Set<string>();
  if (!settings) return roots;
  const add = (story?: PG.PageStoryRoots) => {
    for (const r of [story?.default, story?.first, story?.even]) {
      if (r) roots.add(r);
    }
  };
  add(settings.headerRoots);
  add(settings.footerRoots);
  for (const s of settings.sections ?? []) {
    add(s.headerRoots);
    add(s.footerRoots);
  }
  return roots;
};

const orientPage = (w: number, h: number, orientation: PG.PageOrientation) =>
  (orientation === 'landscape' && h > w) ||
  (orientation === 'portrait' && w > h)
    ? { height: w, width: h }
    : { height: h, width: w };

const sizeToTwips = (
  preset: PG.PagePreset,
  size: PG.PageSizePx | undefined,
  orientation: PG.PageOrientation
) => {
  const dims = Object.hasOwn(PRESET_TWIPS, preset)
    ? PRESET_TWIPS[preset]
    : PRESET_TWIPS.letter;
  return orientPage(
    size ? pixelToTwip(size.widthPx) : dims.width,
    size ? pixelToTwip(size.heightPx) : dims.height,
    orientation
  );
};

const marginsToTwips = (
  margins: PG.PageMargins,
  fb: ResolvedMargins,
  hdrPx?: number,
  ftrPx?: number
): ResolvedMargins => {
  const side = (k: 'bottom' | 'left' | 'right' | 'top') =>
    pixelToTwip(typeof margins === 'number' ? margins : margins[k]);
  return {
    ...fb,
    bottom: side('bottom'),
    footer: ftrPx === undefined ? fb.footer : pixelToTwip(ftrPx),
    header: hdrPx === undefined ? fb.header : pixelToTwip(hdrPx),
    left: side('left'),
    right: side('right'),
    top: side('top'),
  };
};

const resolveDocxSectionsFromPageSettings = (
  settings: PG.PageSettings,
  overrides: Readonly<{
    margins?: ResolvedMargins;
    orientation?: PG.PageOrientation;
    pageHeight?: number;
    pageWidth?: number;
  }>,
  fbMargins: ResolvedMargins
): readonly ResolvedDocxSection[] => {
  const baseOrient =
    overrides.orientation ?? settings.orientation ?? 'portrait';
  const baseDims =
    overrides.pageWidth !== undefined && overrides.pageHeight !== undefined
      ? { height: overrides.pageHeight, width: overrides.pageWidth }
      : sizeToTwips(settings.preset, settings.size, baseOrient);
  const baseMargins =
    overrides.margins ??
    marginsToTwips(
      settings.margins,
      fbMargins,
      settings.headerMarginPx,
      settings.footerMarginPx
    );
  const rawSections = settings.sections?.length ? settings.sections : [{}];
  let prevHdr = settings.headerRoots;
  let prevFtr = settings.footerRoots;
  const pickRoots = (
    spec: PG.PageStoryRoots | undefined,
    def: PG.PageStoryRoots | undefined,
    prev: PG.PageStoryRoots | undefined,
    link: boolean | undefined,
    idx: number
  ) =>
    spec || (idx > 0 && link === false)
      ? spec
      : idx > 0 && link === true
        ? prev
        : def;

  return rawSections.map((sec, idx) => {
    const orientation = sec.orientation ?? baseOrient;
    const preset = sec.preset ?? settings.preset;
    const dims =
      sec.size !== undefined || sec.preset !== undefined
        ? sizeToTwips(preset, sec.size ?? settings.size, orientation)
        : sec.orientation !== undefined
          ? overrides.pageWidth !== undefined &&
            overrides.pageHeight !== undefined
            ? orientPage(overrides.pageWidth, overrides.pageHeight, orientation)
            : sizeToTwips(preset, settings.size, orientation)
          : baseDims;
    const margins =
      sec.margins !== undefined ||
      sec.headerMarginPx !== undefined ||
      sec.footerMarginPx !== undefined
        ? marginsToTwips(
            sec.margins ?? settings.margins,
            fbMargins,
            sec.headerMarginPx ?? settings.headerMarginPx,
            sec.footerMarginPx ?? settings.footerMarginPx
          )
        : baseMargins;
    const headerRoots = pickRoots(
      sec.headerRoots,
      settings.headerRoots,
      prevHdr,
      sec.linkHeaderToPrevious,
      idx
    );
    const footerRoots = pickRoots(
      sec.footerRoots,
      settings.footerRoots,
      prevFtr,
      sec.linkFooterToPrevious,
      idx
    );
    prevHdr = headerRoots;
    prevFtr = footerRoots;
    return defined({
      afterBlockIndex:
        idx < rawSections.length - 1 ? sec.afterBlockIndex : undefined,
      breakType: sec.breakType,
      columns: sec.columns ?? settings.columns,
      differentFirstPage:
        (sec.differentFirstPage ?? settings.differentFirstPage)
          ? true
          : undefined,
      footerRoots,
      headerRoots,
      margins,
      orientation,
      pageHeight: dims.height,
      pageNumbering: sec.pageNumbering ?? settings.pageNumbering,
      pageWidth: dims.width,
    });
  });
};

export const resolvePageLayoutContext = (
  options: Readonly<{
    margins?: Margins;
    orientation?: 'landscape' | 'portrait';
    pageSettings?: PG.PageSettings;
    pageSize?: PageSize;
  }>
) => {
  const { margins: ov, pageSize, pageSettings } = options;
  const explicit = ov ? { ...DEFAULT_MARGINS } : undefined;
  if (ov && explicit) {
    for (const k of Object.keys(explicit) as Array<keyof Margins>) {
      explicit[k] = parseTwipUnit(ov[k], explicit[k], true);
    }
  }
  const orientation =
    options.orientation ?? pageSettings?.orientation ?? 'portrait';
  const w = parseTwipUnit(pageSize?.width, PRESET_TWIPS.letter.width);
  const h = parseTwipUnit(pageSize?.height, PRESET_TWIPS.letter.height);
  const dims =
    orientation === 'portrait'
      ? { pageHeight: h, pageWidth: w }
      : { pageHeight: w, pageWidth: h };
  const resolvedSections = pageSettings
    ? resolveDocxSectionsFromPageSettings(
        pageSettings,
        { margins: explicit, orientation, ...(pageSize ? dims : {}) },
        DEFAULT_MARGINS
      )
    : undefined;
  const first = resolvedSections?.[0];
  const { pageHeight, pageWidth } = first ?? dims;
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

const parseTwipsAttr = (el: X.XmlElement | undefined, local: string) => {
  const raw = X.wordAttr(el, local);
  if (raw === undefined) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
const twipsToPx = (twips: number) => Math.round(twipToPixel(twips));
const matchesDims = (w: number, h: number, tw: number, th: number) =>
  (Math.abs(w - tw) <= 4 && Math.abs(h - th) <= 4) ||
  (Math.abs(w - th) <= 4 && Math.abs(h - tw) <= 4);

type SectionProps = {
  breakValue?: string;
  columns?: PG.PageColumns;
  differentFirstPage?: boolean;
  hasUnequalCols?: boolean;
  lineNumbers?: PageLineNumbersConfig;
  margins?: X.XmlElement;
  nonDecimal?: boolean;
  pageNumbering?: PG.PageNumbering;
  pageSize?: X.XmlElement;
};
type SectionOutput = ResolvedDocxSection & {
  lineNumbers?: PageLineNumbersConfig;
};

const sectionRows: ReadonlyArray<X.DocxRow<SectionProps, SectionOutput>> = [
  [
    'type',
    (n, o) => {
      o.breakValue = X.wordAttr(n, 'val');
    },
    ({ breakType }, t) =>
      breakType ? X.el(t, { 'w:val': breakType }) : undefined,
  ],
  [
    'pgSz',
    (n, o) => {
      o.pageSize = n;
    },
    (v, t) =>
      X.el(t, {
        'w:h': v.pageHeight,
        'w:orient': v.orientation,
        'w:w': v.pageWidth,
      }),
  ],
  [
    'pgMar',
    (n, o) => {
      o.margins = n;
    },
    ({ margins: m }, t) =>
      X.el(t, {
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
    (n, o) => {
      const countBy = Number.parseInt(X.wordAttr(n, 'countBy') ?? '1', 10);
      const start = Number.parseInt(X.wordAttr(n, 'start') ?? '0', 10);
      const r = X.wordAttr(n, 'restart');
      o.lineNumbers = {
        enabled: true,
        restart: r === 'continuous' || r === 'newSection' ? r : 'newPage',
        start:
          Number.isSafeInteger(start) && start >= 0
            ? Math.min(start + 1, 99_999)
            : 1,
        step:
          Number.isSafeInteger(countBy) && countBy >= 1
            ? Math.min(countBy, 100)
            : 1,
      };
    },
    ({ lineNumbers: ln }, t) => {
      if (!ln?.enabled) return undefined;
      const start = Math.max(1, Math.round(ln.start) || 1);
      return X.el(t, {
        'w:countBy': Math.max(1, Math.min(100, Math.round(ln.step) || 1)),
        'w:restart': ln.restart,
        'w:start': start > 1 ? start - 1 : undefined,
      });
    },
  ],
  [
    'pgNumType',
    (n, o) => {
      const startAt = parseTwipsAttr(n, 'start');
      if (startAt !== undefined && startAt <= 99_999) {
        o.pageNumbering = { startAt };
      }
      o.nonDecimal = (X.wordAttr(n, 'fmt') ?? 'decimal') !== 'decimal';
    },
    ({ pageNumbering: pn }, t) =>
      pn?.startAt === undefined
        ? undefined
        : X.el(t, { 'w:start': pn.startAt }),
  ],
  [
    'cols',
    (n, o) => {
      const count = Number.parseInt(X.wordAttr(n, 'num') ?? '1', 10);
      const space = parseTwipsAttr(n, 'space');
      const sep = X.wordAttr(n, 'sep');
      o.hasUnequalCols =
        X.isToggleDisabled(X.wordAttr(n, 'equalWidth') ?? '1') ||
        X.xmlChildElements(n).some((c) => X.isWordElement(c, 'col'));
      if (count >= 2 && count <= 12) {
        const separator =
          sep === '1' || sep === 'true'
            ? true
            : sep === '0' || sep === 'false'
              ? false
              : undefined;
        o.columns = defined({
          count,
          separator,
          spacePx: space !== undefined ? twipsToPx(space) : undefined,
        });
      }
    },
    ({ columns: c }, t) =>
      c && c.count >= 2
        ? X.el(t, {
            'w:num': c.count,
            'w:sep': c.separator ? '1' : undefined,
            'w:space':
              c.spacePx === undefined ? undefined : pixelToTwip(c.spacePx),
          })
        : undefined,
  ],
  [
    'titlePg',
    (n, o) => {
      o.differentFirstPage = !X.isToggleDisabled(X.wordAttr(n, 'val'));
    },
    ({ differentFirstPage }, t) => (differentFirstPage ? X.el(t) : undefined),
  ],
];

export const writeSectionProperties = (
  section: ResolvedDocxSection,
  lineNumbers: PageLineNumbersConfig | undefined
) => X.encodeRows(sectionRows, { ...section, lineNumbers });

export const parseWordSectionProperties = (
  sectPr: X.XmlElement,
  relTargetById: ReadonlyMap<string, string>,
  afterBlockIndex?: number
): ParsedWordSection => {
  const {
    breakValue,
    columns,
    differentFirstPage,
    hasUnequalCols,
    lineNumbers,
    margins: pgMar,
    nonDecimal,
    pageNumbering,
    pageSize,
  } = X.decodeRows(sectionRows, sectPr, {});
  const hasSectPrChange = X.wordChild(sectPr, 'sectPrChange') !== undefined;
  const w = parseTwipsAttr(pageSize, 'w') ?? PRESET_TWIPS.letter.width;
  const h = parseTwipsAttr(pageSize, 'h') ?? PRESET_TWIPS.letter.height;
  const orient = X.wordAttr(pageSize, 'orient');
  const orientation: PG.PageOrientation =
    orient === 'landscape' || (orient !== 'portrait' && w > h)
      ? 'landscape'
      : 'portrait';
  const widthPx = twipsToPx(w);
  const heightPx = twipsToPx(h);
  const isPaper = (p: PG.PagePreset) =>
    matchesDims(
      widthPx,
      heightPx,
      twipsToPx(PRESET_TWIPS[p].width),
      twipsToPx(PRESET_TWIPS[p].height)
    );
  const preset: PG.PagePreset = isPaper('a4') ? 'a4' : 'letter';
  const size =
    preset === 'a4' || isPaper('letter') ? undefined : { heightPx, widthPx };
  const mSide = (s: 'bottom' | 'left' | 'right' | 'top') =>
    twipsToPx(parseTwipsAttr(pgMar, s) ?? DEFAULT_MARGINS[s]);
  const [top, bottom, left, right] = [
    mSide('top'),
    mSide('bottom'),
    mSide('left'),
    mSide('right'),
  ];
  const margins: PG.PageMargins =
    top === bottom && top === right && top === left
      ? top
      : { bottom, left, right, top };
  const unsupportedFeatures: Array<{
    feature: string;
    lossy: boolean;
    message: string;
  }> = [];
  const omit = (feature: string, message: string, lossy = false) =>
    unsupportedFeatures.push({ feature, lossy, message });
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
  if (X.wordChild(sectPr, 'pgBorders')) {
    omit('page-borders', 'DOCX section page borders were omitted.');
  }
  if (nonDecimal) {
    omit('page-numbering', 'DOCX section page numbering format was omitted.');
  }
  const vAlign = X.wordAttr(
    X.wordChild(sectPr, 'vAlign'),
    'val'
  )?.toLowerCase();
  if (vAlign && vAlign !== 'top') {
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
  for (const child of X.xmlChildElements(sectPr)) {
    const isHdr = X.isWordElement(child, 'headerReference');
    if (!isHdr && !X.isWordElement(child, 'footerReference')) continue;
    const raw = X.wordAttr(child, 'type') ?? 'default';
    const slot = raw === 'first' || raw === 'even' ? raw : 'default';
    const relId = X.xmlGetAttribute(child, 'id');
    const target = relId ? relTargetById.get(relId) : undefined;
    if (target) (isHdr ? headerParts : footerParts)[slot] = target;
  }
  return defined({
    afterBlockIndex,
    breakType,
    columns,
    differentFirstPage: differentFirstPage || undefined,
    footerParts,
    hasSectPrChange,
    headerParts,
    lineNumbers,
    margins,
    orientation,
    pageNumbering,
    preset,
    size,
    unsupportedFeatures,
  });
};

const mapPartSlots = (
  parts: Readonly<{ default?: string; even?: string; first?: string }>,
  rootByPart: ReadonlyMap<string, string>
): PG.PageStoryRoots | undefined => {
  const out: { default?: string; even?: string; first?: string } = {};
  for (const slot of ['default', 'first', 'even'] as const) {
    const p = parts[slot];
    const r = p ? rootByPart.get(p) : undefined;
    if (r) out[slot] = r;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

export const buildPageSettingsFromWordSections = (
  sections: readonly ParsedWordSection[],
  rootByPart: ReadonlyMap<string, string>,
  evenAndOddHeaders?: boolean
): PG.PageSettings | null => {
  const first = sections[0];
  if (!first) return null;
  const mapSec = (s: ParsedWordSection, idx: number): PG.PageSectionSettings =>
    defined({
      afterBlockIndex:
        idx < sections.length - 1 ? s.afterBlockIndex : undefined,
      breakType: s.breakType,
      columns: s.columns,
      differentFirstPage: s.differentFirstPage ? true : undefined,
      footerRoots: mapPartSlots(s.footerParts, rootByPart),
      headerRoots: mapPartSlots(s.headerParts, rootByPart),
      margins: s.margins,
      orientation: s.orientation,
      pageNumbering: s.pageNumbering,
      preset: s.preset,
      size: s.size,
    });
  if (sections.length === 1) {
    const { orientation, ...mapped } = mapSec(first, 0);
    return PG.pageSettingsCodec.decode({
      ...mapped,
      ...(evenAndOddHeaders ? { differentOddEven: true } : {}),
      ...(orientation !== 'portrait' ? { orientation } : {}),
    });
  }
  return PG.pageSettingsCodec.decode({
    ...(evenAndOddHeaders ? { differentOddEven: true } : {}),
    margins: first.margins,
    ...(first.orientation !== 'portrait'
      ? { orientation: first.orientation }
      : {}),
    ...(first.pageNumbering ? { pageNumbering: first.pageNumbering } : {}),
    preset: first.preset,
    sections: sections.map(mapSec),
  });
};
