import type {
  PageColumns,
  PageMargins,
  PageNumbering,
  PageNumberPosition,
  PageOrientation,
  PageSectionBreak,
  PageSectionOverride,
  PageSectionSettings,
  PageSettings,
  PageSizePx,
  PageStoryRoots,
} from './index';
import {
  type ChromeMarginInsets,
  computeDisplayPageNumbers,
  DEFAULT_PAGE_GAP,
  normalizePageMargins,
  resolveBlockSectionIndex,
  type ResolvedPageMetrics,
  type ResolvedPageNumberDisplay,
  resolvePageMetrics,
  resolvePageNumberDisplay,
  resolveSectionColumns,
  resolveSectionPageMetrics,
  settingsHasMultiColumn,
  withEffectiveChromeMargins,
} from './metrics.internal';

export {
  type ChromeMarginInsets,
  computeDisplayPageNumbers,
  DEFAULT_PAGE_GAP,
  normalizePageMargins,
  resolveBlockSectionIndex,
  type ResolvedPageMetrics,
  type ResolvedPageNumberDisplay,
  resolvePageMetrics,
  resolvePageNumberDisplay,
  resolveSectionColumns,
  resolveSectionPageMetrics,
  settingsHasMultiColumn,
  withEffectiveChromeMargins,
};

/** Default page layout settings (`letter` preset with 72px margins). */
export const DEFAULT_PAGE_SETTINGS: PageSettings = Object.freeze({
  margins: 72,
  preset: 'letter',
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const decodePageMargins = (value: unknown): PageMargins => {
  if (isNonNegativeFinite(value)) return value;
  if (!isRecord(value)) throw new Error('Invalid page margins.');

  const { bottom, left, right, top } = value;

  if (![bottom, left, right, top].every(isNonNegativeFinite)) {
    throw new Error('Invalid page margins.');
  }

  return {
    bottom: bottom as number,
    left: left as number,
    right: right as number,
    top: top as number,
  };
};

const tryDecodePageMargins = (value: unknown): PageMargins | undefined => {
  try {
    return value === undefined ? undefined : decodePageMargins(value);
  } catch {
    return undefined;
  }
};

const decodePageOrientation = (value: unknown): PageOrientation | undefined => {
  if (value === undefined) return undefined;
  if (value !== 'portrait' && value !== 'landscape') {
    throw new Error('Invalid page orientation.');
  }

  return value;
};

const decodePageSizePx = (value: unknown): PageSizePx | undefined => {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    !isPositiveFinite(value.widthPx) ||
    !isPositiveFinite(value.heightPx)
  ) {
    throw new Error('Invalid page size.');
  }

  return {
    heightPx: value.heightPx,
    widthPx: value.widthPx,
  };
};

const decodePageColumns = (value: unknown): PageColumns | undefined => {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    typeof value.count !== 'number' ||
    !Number.isSafeInteger(value.count) ||
    value.count < 1 ||
    value.count > 12
  ) {
    throw new Error('Invalid page columns.');
  }
  if (
    value.fill !== undefined &&
    value.fill !== 'auto' &&
    value.fill !== 'balance'
  ) {
    throw new Error('Invalid page column fill.');
  }
  if (value.spacePx !== undefined && !isNonNegativeFinite(value.spacePx)) {
    throw new Error('Invalid page column spacing.');
  }
  if (value.separator !== undefined && typeof value.separator !== 'boolean') {
    throw new Error('Invalid page column separator.');
  }

  return {
    count: value.count,
    ...(value.fill !== undefined ? { fill: value.fill } : {}),
    ...(value.separator !== undefined ? { separator: value.separator } : {}),
    ...(value.spacePx !== undefined ? { spacePx: value.spacePx } : {}),
  };
};

const tryDecodePageColumns = (value: unknown): PageColumns | undefined => {
  if (
    !isRecord(value) ||
    typeof value.count !== 'number' ||
    !Number.isSafeInteger(value.count) ||
    value.count < 1 ||
    value.count > 12
  ) {
    return undefined;
  }

  return {
    count: value.count,
    ...(value.fill === 'auto' || value.fill === 'balance'
      ? { fill: value.fill }
      : {}),
    ...(typeof value.separator === 'boolean'
      ? { separator: value.separator }
      : {}),
    ...(isNonNegativeFinite(value.spacePx) ? { spacePx: value.spacePx } : {}),
  };
};

const decodePageNumbering = (value: unknown): PageNumbering | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('Invalid page numbering.');

  if (
    value.position !== undefined &&
    value.position !== 'header' &&
    value.position !== 'footer'
  ) {
    throw new Error('Invalid page numbering position.');
  }
  if (
    value.showOnFirstPage !== undefined &&
    typeof value.showOnFirstPage !== 'boolean'
  ) {
    throw new Error('Invalid page numbering showOnFirstPage.');
  }
  if (
    value.startAt !== undefined &&
    (typeof value.startAt !== 'number' ||
      !Number.isSafeInteger(value.startAt) ||
      value.startAt < 0 ||
      value.startAt > 99_999)
  ) {
    throw new Error('Invalid page numbering startAt.');
  }

  const out: {
    position?: PageNumberPosition;
    showOnFirstPage?: boolean;
    startAt?: number;
  } = {};

  if (value.position !== undefined) out.position = value.position;
  if (value.showOnFirstPage !== undefined) {
    out.showOnFirstPage = value.showOnFirstPage;
  }
  if (value.startAt !== undefined) out.startAt = value.startAt;

  return Object.keys(out).length > 0 ? out : undefined;
};

/** Normalize an unknown page-numbering value into canonical `PageNumbering`, or `undefined` if empty or invalid. */
export const normalizePageNumbering = (
  value: unknown
): PageNumbering | undefined => {
  if (!isRecord(value)) return undefined;
  const out: {
    position?: PageNumberPosition;
    showOnFirstPage?: boolean;
    startAt?: number;
  } = {};

  if (value.position === 'header' || value.position === 'footer') {
    out.position = value.position;
  }
  if (typeof value.showOnFirstPage === 'boolean') {
    out.showOnFirstPage = value.showOnFirstPage;
  }
  if (
    typeof value.startAt === 'number' &&
    Number.isFinite(value.startAt) &&
    Number.isSafeInteger(Math.floor(value.startAt))
  ) {
    out.startAt = Math.min(99_999, Math.max(0, Math.floor(value.startAt)));
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

const decodePageStoryRoots = (value: unknown): PageStoryRoots | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('Invalid page story roots.');

  const out: { default?: string; even?: string; first?: string } = {};

  for (const slot of ['default', 'even', 'first'] as const) {
    const raw = value[slot];

    if (raw === undefined) continue;
    if (!isNonEmptyString(raw)) {
      throw new Error(`Invalid page story root for "${slot}".`);
    }
    out[slot] = raw;
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

const tryDecodePageStoryRoots = (
  value: unknown
): PageStoryRoots | undefined => {
  if (!isRecord(value)) return undefined;
  const out: { default?: string; even?: string; first?: string } = {};

  for (const slot of ['default', 'even', 'first'] as const) {
    const raw = value[slot];

    if (isNonEmptyString(raw)) {
      out[slot] = raw.trim();
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

const decodePageSectionBreak = (
  value: unknown
): PageSectionBreak | undefined => {
  if (value === undefined) return undefined;
  if (
    value !== 'continuous' &&
    value !== 'evenPage' &&
    value !== 'nextPage' &&
    value !== 'oddPage'
  ) {
    throw new Error('Invalid page section break type.');
  }

  return value;
};

const tryDecodePageSectionBreak = (
  value: unknown
): PageSectionBreak | undefined =>
  value === 'continuous' ||
  value === 'evenPage' ||
  value === 'nextPage' ||
  value === 'oddPage'
    ? value
    : undefined;

const decodePageSectionSettings = (value: unknown): PageSectionSettings => {
  if (!isRecord(value)) throw new Error('Invalid page section settings.');
  if (
    value.afterBlockIndex !== undefined &&
    (typeof value.afterBlockIndex !== 'number' ||
      !Number.isSafeInteger(value.afterBlockIndex) ||
      value.afterBlockIndex < -1)
  ) {
    throw new Error('Invalid page section afterBlockIndex.');
  }
  if (
    value.preset !== undefined &&
    value.preset !== 'a4' &&
    value.preset !== 'letter'
  ) {
    throw new Error('Invalid page section preset.');
  }
  if (
    value.differentFirstPage !== undefined &&
    typeof value.differentFirstPage !== 'boolean'
  ) {
    throw new Error('Invalid page section differentFirstPage.');
  }

  const breakType = decodePageSectionBreak(value.breakType);
  const columns = decodePageColumns(value.columns);
  const footerRoots = decodePageStoryRoots(value.footerRoots);
  const headerRoots = decodePageStoryRoots(value.headerRoots);
  const margins =
    value.margins !== undefined ? decodePageMargins(value.margins) : undefined;
  const orientation = decodePageOrientation(value.orientation);
  const pageNumbering = decodePageNumbering(value.pageNumbering);
  const size = decodePageSizePx(value.size);

  return {
    ...(value.afterBlockIndex !== undefined
      ? { afterBlockIndex: value.afterBlockIndex }
      : {}),
    ...(breakType !== undefined ? { breakType } : {}),
    ...(columns !== undefined ? { columns } : {}),
    ...(value.differentFirstPage !== undefined
      ? { differentFirstPage: value.differentFirstPage }
      : {}),
    ...(footerRoots !== undefined ? { footerRoots } : {}),
    ...(headerRoots !== undefined ? { headerRoots } : {}),
    ...(margins !== undefined ? { margins } : {}),
    ...(orientation !== undefined ? { orientation } : {}),
    ...(pageNumbering !== undefined ? { pageNumbering } : {}),
    ...(value.preset !== undefined ? { preset: value.preset } : {}),
    ...(size !== undefined ? { size } : {}),
  };
};

/** Tolerant section-settings parser sharing canonical field rules without throwing. */
export const tryDecodePageSectionSettings = (
  raw: unknown
): PageSectionSettings | null => {
  if (!isRecord(raw)) return null;

  const afterBlockIndex =
    typeof raw.afterBlockIndex === 'number' &&
    Number.isSafeInteger(raw.afterBlockIndex) &&
    raw.afterBlockIndex >= -1
      ? raw.afterBlockIndex
      : undefined;
  const breakType = tryDecodePageSectionBreak(raw.breakType);
  const columns = tryDecodePageColumns(raw.columns);
  const differentFirstPage =
    typeof raw.differentFirstPage === 'boolean'
      ? raw.differentFirstPage
      : undefined;
  const footerRoots = tryDecodePageStoryRoots(raw.footerRoots);
  const headerRoots = tryDecodePageStoryRoots(raw.headerRoots);
  const margins = tryDecodePageMargins(raw.margins);
  const orientation =
    raw.orientation === 'portrait' || raw.orientation === 'landscape'
      ? raw.orientation
      : undefined;
  const pageNumbering = normalizePageNumbering(raw.pageNumbering);
  const preset =
    raw.preset === 'a4' || raw.preset === 'letter' ? raw.preset : undefined;
  const size =
    isRecord(raw.size) &&
    isPositiveFinite(raw.size.widthPx) &&
    isPositiveFinite(raw.size.heightPx)
      ? { heightPx: raw.size.heightPx, widthPx: raw.size.widthPx }
      : undefined;

  return {
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
    ...(breakType !== undefined ? { breakType } : {}),
    ...(columns !== undefined ? { columns } : {}),
    ...(differentFirstPage !== undefined ? { differentFirstPage } : {}),
    ...(footerRoots !== undefined ? { footerRoots } : {}),
    ...(headerRoots !== undefined ? { headerRoots } : {}),
    ...(margins !== undefined ? { margins } : {}),
    ...(orientation !== undefined ? { orientation } : {}),
    ...(pageNumbering !== undefined ? { pageNumbering } : {}),
    ...(preset !== undefined ? { preset } : {}),
    ...(size !== undefined ? { size } : {}),
  };
};

/** Strict validating decoder for persisted `layout.page` settings. */
export const decodePageSettings = (value: unknown): PageSettings => {
  if (
    !isRecord(value) ||
    (value.preset !== 'a4' && value.preset !== 'letter')
  ) {
    throw new Error('Invalid page settings.');
  }
  if (
    value.differentFirstPage !== undefined &&
    typeof value.differentFirstPage !== 'boolean'
  ) {
    throw new Error('Invalid page differentFirstPage.');
  }
  if (
    value.differentOddEven !== undefined &&
    typeof value.differentOddEven !== 'boolean'
  ) {
    throw new Error('Invalid page differentOddEven.');
  }
  if (value.sections !== undefined && !Array.isArray(value.sections)) {
    throw new Error('Invalid page sections.');
  }

  const columns = decodePageColumns(value.columns);
  const footerRoots = decodePageStoryRoots(value.footerRoots);
  const headerRoots = decodePageStoryRoots(value.headerRoots);
  const orientation = decodePageOrientation(value.orientation);
  const pageNumbering = decodePageNumbering(value.pageNumbering);
  const sections = Array.isArray(value.sections)
    ? value.sections.map(decodePageSectionSettings)
    : undefined;
  const size = decodePageSizePx(value.size);

  return {
    ...(columns !== undefined ? { columns } : {}),
    ...(value.differentFirstPage !== undefined
      ? { differentFirstPage: value.differentFirstPage }
      : {}),
    ...(value.differentOddEven !== undefined
      ? { differentOddEven: value.differentOddEven }
      : {}),
    ...(footerRoots !== undefined ? { footerRoots } : {}),
    ...(headerRoots !== undefined ? { headerRoots } : {}),
    margins: decodePageMargins(value.margins),
    ...(orientation !== undefined ? { orientation } : {}),
    ...(pageNumbering !== undefined ? { pageNumbering } : {}),
    preset: value.preset,
    ...(sections !== undefined && sections.length > 0 ? { sections } : {}),
    ...(size !== undefined ? { size } : {}),
  };
};

/** Tolerant decoder for untrusted/imported `layout.page` JSON envelopes (returns `null` if invalid). */
export const tryDecodePageSettings = (raw: unknown): PageSettings | null => {
  if (!isRecord(raw)) return null;
  const preset =
    raw.preset === 'a4' || raw.preset === 'letter' ? raw.preset : null;
  const margins = tryDecodePageMargins(raw.margins);

  if (!preset || margins === undefined) return null;

  const baseParsed = tryDecodePageSectionSettings(raw);
  const sections = Array.isArray(raw.sections)
    ? raw.sections
        .map(tryDecodePageSectionSettings)
        .filter((s): s is PageSectionSettings => s !== null)
    : undefined;

  return {
    ...(baseParsed?.columns ? { columns: baseParsed.columns } : {}),
    ...(typeof raw.differentFirstPage === 'boolean'
      ? { differentFirstPage: raw.differentFirstPage }
      : {}),
    ...(typeof raw.differentOddEven === 'boolean'
      ? { differentOddEven: raw.differentOddEven }
      : {}),
    ...(baseParsed?.footerRoots ? { footerRoots: baseParsed.footerRoots } : {}),
    ...(baseParsed?.headerRoots ? { headerRoots: baseParsed.headerRoots } : {}),
    margins,
    ...(baseParsed?.orientation ? { orientation: baseParsed.orientation } : {}),
    ...(baseParsed?.pageNumbering
      ? { pageNumbering: baseParsed.pageNumbering }
      : {}),
    preset,
    ...(sections && sections.length > 0 ? { sections } : {}),
    ...(baseParsed?.size ? { size: baseParsed.size } : {}),
  };
};

/**
 * Inherit document numbering (`position`, `showOnFirstPage`) onto a derived
 * section without copying document `startAt` as a section restart.
 */
const mergeDerivedSectionNumbering = (
  baseNumbering: PageNumbering | undefined,
  overrideNumbering: PageNumbering | undefined
): PageNumbering | undefined => {
  if (!baseNumbering && !overrideNumbering) return undefined;

  const position = overrideNumbering?.position ?? baseNumbering?.position;
  const showOnFirstPage =
    overrideNumbering?.showOnFirstPage ?? baseNumbering?.showOnFirstPage;
  const startAt = overrideNumbering?.startAt;

  if (
    position === undefined &&
    showOnFirstPage === undefined &&
    startAt === undefined
  ) {
    return undefined;
  }

  return {
    ...(position !== undefined ? { position } : {}),
    ...(showOnFirstPage !== undefined ? { showOnFirstPage } : {}),
    ...(startAt !== undefined ? { startAt } : {}),
  };
};

const buildBasePageSection = (
  base: PageSettings,
  afterBlockIndex?: number
): PageSectionSettings => ({
  ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
  ...(base.columns !== undefined ? { columns: base.columns } : {}),
  ...(base.differentFirstPage !== undefined
    ? { differentFirstPage: base.differentFirstPage }
    : {}),
  ...(base.footerRoots !== undefined ? { footerRoots: base.footerRoots } : {}),
  ...(base.headerRoots !== undefined ? { headerRoots: base.headerRoots } : {}),
  margins: base.margins,
  ...(base.orientation !== undefined ? { orientation: base.orientation } : {}),
  ...(base.pageNumbering !== undefined
    ? { pageNumbering: base.pageNumbering }
    : {}),
  preset: base.preset,
  ...(base.size !== undefined ? { size: base.size } : {}),
});

const mergePageSectionOverride = (
  base: PageSettings,
  override: PageSectionOverride | null | undefined,
  afterBlockIndex?: number
): PageSectionSettings => {
  const columns = override?.columns ?? base.columns;
  const differentFirstPage =
    override?.differentFirstPage !== undefined
      ? override.differentFirstPage
      : base.differentFirstPage;
  const footerRoots = override?.footerRoots ?? base.footerRoots;
  const headerRoots = override?.headerRoots ?? base.headerRoots;
  const margins = override?.margins ?? base.margins;
  const orientation = override?.orientation ?? base.orientation;
  const pageNumbering = mergeDerivedSectionNumbering(
    base.pageNumbering,
    override?.pageNumbering
  );
  const preset = override?.preset ?? base.preset;
  const size = override?.size ?? base.size;

  return {
    ...(afterBlockIndex !== undefined ? { afterBlockIndex } : {}),
    breakType: override?.breakType ?? 'nextPage',
    ...(columns !== undefined ? { columns } : {}),
    ...(differentFirstPage !== undefined ? { differentFirstPage } : {}),
    ...(footerRoots !== undefined ? { footerRoots } : {}),
    ...(headerRoots !== undefined ? { headerRoots } : {}),
    margins,
    ...(orientation !== undefined ? { orientation } : {}),
    ...(pageNumbering !== undefined ? { pageNumbering } : {}),
    preset,
    ...(size !== undefined ? { size } : {}),
  };
};

/**
 * Pure OOXML/Plate N+1 section projection over sorted `{ blockIndex, override }`
 * break records. Preserves `base.sections` when `breaks` is empty (imported DOCX)
 * and never copies document `startAt` as a restart onto bare breaks or forces
 * `orientation: 'portrait'` onto custom-size sheets.
 */
export const projectPageSections = (
  base: PageSettings,
  breaks: ReadonlyArray<
    Readonly<{
      blockIndex: number;
      override?: PageSectionOverride | null;
    }>
  >
): readonly PageSectionSettings[] => {
  if (breaks.length === 0) {
    if (base.sections && base.sections.length > 0) {
      return base.sections;
    }

    return [buildBasePageSection(base)];
  }

  const sections: PageSectionSettings[] = [
    buildBasePageSection(base, breaks[0].blockIndex),
  ];

  for (let i = 0; i < breaks.length; i += 1) {
    const current = breaks[i];
    const next = breaks[i + 1];

    sections.push(
      mergePageSectionOverride(base, current.override, next?.blockIndex)
    );
  }

  return sections;
};

const sameNormalizedMargins = (
  left: PageMargins | undefined,
  right: PageMargins | undefined
): boolean => {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  const l = normalizePageMargins(left);
  const r = normalizePageMargins(right);

  return (
    l.top === r.top &&
    l.right === r.right &&
    l.bottom === r.bottom &&
    l.left === r.left
  );
};

const samePageSize = (
  left: PageSizePx | undefined,
  right: PageSizePx | undefined
): boolean =>
  left === right ||
  (left?.widthPx === right?.widthPx && left?.heightPx === right?.heightPx);

const samePageColumns = (
  left: PageColumns | undefined,
  right: PageColumns | undefined
): boolean =>
  left === right ||
  (left?.count === right?.count &&
    left?.fill === right?.fill &&
    left?.spacePx === right?.spacePx &&
    left?.separator === right?.separator);

const samePageStoryRoots = (
  left: PageStoryRoots | undefined,
  right: PageStoryRoots | undefined
): boolean =>
  left === right ||
  (left?.default === right?.default &&
    left?.first === right?.first &&
    left?.even === right?.even);

const samePageNumbering = (
  left: PageNumbering | undefined,
  right: PageNumbering | undefined
): boolean =>
  left === right ||
  (left?.position === right?.position &&
    left?.showOnFirstPage === right?.showOnFirstPage &&
    left?.startAt === right?.startAt);

const samePageSectionSettings = (
  left: PageSectionSettings,
  right: PageSectionSettings
): boolean =>
  left === right ||
  (left.afterBlockIndex === right.afterBlockIndex &&
    left.breakType === right.breakType &&
    left.differentFirstPage === right.differentFirstPage &&
    left.orientation === right.orientation &&
    left.preset === right.preset &&
    sameNormalizedMargins(left.margins, right.margins) &&
    samePageSize(left.size, right.size) &&
    samePageColumns(left.columns, right.columns) &&
    samePageNumbering(left.pageNumbering, right.pageNumbering) &&
    samePageStoryRoots(left.headerRoots, right.headerRoots) &&
    samePageStoryRoots(left.footerRoots, right.footerRoots));

const samePageSections = (
  left: readonly PageSectionSettings[] | undefined,
  right: readonly PageSectionSettings[] | undefined
): boolean => {
  const leftLen = left?.length ?? 0;
  const rightLen = right?.length ?? 0;

  if (leftLen !== rightLen) return false;
  if (leftLen === 0 || left === right) return true;

  for (let i = 0; i < leftLen; i += 1) {
    const ls = left?.[i];
    const rs = right?.[i];

    if (!ls || !rs || !samePageSectionSettings(ls, rs)) {
      return false;
    }
  }

  return true;
};

export const samePageSettings = (
  left: PageSettings,
  right: PageSettings
): boolean => {
  if (left === right) return true;

  return (
    left.preset === right.preset &&
    left.orientation === right.orientation &&
    left.differentFirstPage === right.differentFirstPage &&
    left.differentOddEven === right.differentOddEven &&
    sameNormalizedMargins(left.margins, right.margins) &&
    samePageSize(left.size, right.size) &&
    samePageColumns(left.columns, right.columns) &&
    samePageNumbering(left.pageNumbering, right.pageNumbering) &&
    samePageStoryRoots(left.headerRoots, right.headerRoots) &&
    samePageStoryRoots(left.footerRoots, right.footerRoots) &&
    samePageSections(left.sections, right.sections)
  );
};
