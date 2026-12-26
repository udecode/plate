import {
  PAGE_CHROME_SECTION_BREAK_TYPE,
  type PageChromeNodeLike,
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
  type PageSettings,
  type PageSettingsJson,
  type PageSizePx,
  type PageStoryRoots,
  pageSettingsCodec,
} from '../../pagination';
import {
  type EditorDocumentValue,
  isRecord,
} from './plateViewAdapter.internal';

export const PX_TO_TWIPS = 15;
export const SHARED_STATE_RECORD_SET = 'shared-state';

type ResolvedDocxMarginsTwips = Readonly<{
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

const marginsToTwips = (
  margins: PageMargins,
  fallback: ResolvedDocxMarginsTwips,
  headerMarginPx?: number,
  footerMarginPx?: number
): ResolvedDocxMarginsTwips => {
  const px = (v: number) => Math.round(v * PX_TO_TWIPS);
  const header =
    headerMarginPx !== undefined ? px(headerMarginPx) : fallback.header;
  const footer =
    footerMarginPx !== undefined ? px(footerMarginPx) : fallback.footer;
  return typeof margins === 'number'
    ? {
        ...fallback,
        bottom: px(margins),
        footer,
        header,
        left: px(margins),
        right: px(margins),
        top: px(margins),
      }
    : {
        ...fallback,
        bottom: px(margins.bottom),
        footer,
        header,
        left: px(margins.left),
        right: px(margins.right),
        top: px(margins.top),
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
  const w = size ? Math.round(size.widthPx * PX_TO_TWIPS) : presetDims.width;
  const h = size ? Math.round(size.heightPx * PX_TO_TWIPS) : presetDims.height;
  return (orientation === 'landscape' && h > w) ||
    (orientation === 'portrait' && w > h)
    ? { height: w, width: h }
    : { height: h, width: w };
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
            ? {
                height:
                  orientation === 'landscape'
                    ? Math.min(overrides.pageWidth, overrides.pageHeight)
                    : Math.max(overrides.pageWidth, overrides.pageHeight),
                width:
                  orientation === 'landscape'
                    ? Math.max(overrides.pageWidth, overrides.pageHeight)
                    : Math.min(overrides.pageWidth, overrides.pageHeight),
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
