import {
  normalizeParagraphTabStops,
  type ParagraphTabStop,
  type ParagraphTabStopAlignment,
} from 'platejs';
import type { PageBlockLocation, PageLayoutPage } from 'platejs/pagination';

export type RulerUnit = 'cm' | 'in';

export type RulerHandleKind =
  | 'first-line'
  | 'left-indent'
  | 'left-margin'
  | 'right-indent'
  | 'right-margin'
  | 'tab-stop';

export type RulerTabStopAlignment = ParagraphTabStopAlignment;

export type RulerTabStop = ParagraphTabStop;

/** Sorts tab stops by position and merges stops closer than 2px. */
export const normalizeRulerTabStops = normalizeParagraphTabStops;

export const RULER_PX_PER_INCH = 96;
export const RULER_PX_PER_CM = 96 / 2.54;
export const DEFAULT_RULER_MIN_CONTENT_WIDTH_PX = 96;
/** Vertical pointer travel that turns a tab-stop drag into a removal. */
export const RULER_TAB_STOP_REMOVE_DISTANCE_PX = 24;

export const TAB_STOP_ALIGNMENTS: readonly RulerTabStopAlignment[] = [
  'left',
  'center',
  'right',
];

export const TAB_STOP_LABELS: Readonly<Record<RulerTabStopAlignment, string>> =
  {
    center: 'Center',
    left: 'Left',
    right: 'Right',
  };

export const HANDLE_LABELS: Readonly<Record<RulerHandleKind, string>> = {
  'first-line': 'First line',
  'left-indent': 'Left indent',
  'left-margin': 'Left margin',
  'right-indent': 'Right indent',
  'right-margin': 'Right margin',
  'tab-stop': 'Tab stop',
};

export function resolveRulerScale(
  measuredScale: number | null | undefined,
  fallbackZoom?: number
): number {
  if (
    typeof measuredScale === 'number' &&
    Number.isFinite(measuredScale) &&
    measuredScale > 0
  ) {
    return Math.max(0.1, Math.min(4, measuredScale));
  }

  return fallbackZoom && Number.isFinite(fallbackZoom) && fallbackZoom > 0
    ? fallbackZoom
    : 1;
}

export function resolveActiveRulerPageIndex({
  blockY,
  fallbackPageIndex,
  pages,
  topBlockLocation,
}: Readonly<{
  blockY: number | null;
  fallbackPageIndex: number;
  pages: readonly PageLayoutPage[];
  topBlockLocation: PageBlockLocation | null;
}>): number {
  if (pages.length === 0) return 0;

  if (topBlockLocation) {
    const start = Math.max(
      0,
      Math.min(topBlockLocation.pageIndex, pages.length - 1)
    );
    const end = Math.max(
      start,
      Math.min(topBlockLocation.endPageIndex, pages.length - 1)
    );

    if (start === end || blockY === null) {
      return start;
    }

    for (let idx = start; idx <= end; idx += 1) {
      const page = pages[idx];

      if (page && blockY >= page.top - 4 && blockY <= page.top + page.height) {
        return idx;
      }
    }

    return start;
  }

  if (blockY !== null) {
    let lo = 0;
    let hi = pages.length - 1;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const page = pages[mid];

      if (!page) break;
      if (blockY < page.top - 4) {
        hi = mid - 1;
      } else if (blockY > page.top + page.height) {
        lo = mid + 1;
      } else {
        return mid;
      }
    }
  }

  return Math.max(0, Math.min(fallbackPageIndex, pages.length - 1));
}

export function getDefaultRulerSnapPx(unit: RulerUnit): number {
  return unit === 'cm' ? RULER_PX_PER_CM / 4 : RULER_PX_PER_INCH / 8;
}

export function snapRulerPx(px: number, snapPx: number, free = false): number {
  if (free || !Number.isFinite(snapPx) || snapPx <= 0) {
    return Math.round(px);
  }

  return Math.round(Math.round(px / snapPx) * snapPx * 100) / 100;
}

export function formatRulerMeasurement(px: number, unit: RulerUnit): string {
  const safePx = Number.isFinite(px) ? Math.max(0, px) : 0;

  return unit === 'cm'
    ? `${(safePx / RULER_PX_PER_CM).toFixed(2)} cm`
    : `${(safePx / RULER_PX_PER_INCH).toFixed(2)} in`;
}

export function formatHandleReadout(
  handle: RulerHandleKind,
  valuePx: number,
  unit: RulerUnit
): string {
  return `${HANDLE_LABELS[handle]}: ${formatRulerMeasurement(valuePx, unit)}`;
}

export function clampRulerMarginPx({
  free = false,
  minContentWidthPx = DEFAULT_RULER_MIN_CONTENT_WIDTH_PX,
  otherMarginPx,
  pageWidthPx,
  rawPx,
  snapPx,
}: Readonly<{
  free?: boolean;
  minContentWidthPx?: number;
  otherMarginPx: number;
  pageWidthPx: number;
  rawPx: number;
  snapPx: number;
}>): number {
  const safeMinContent = Math.min(Math.max(1, minContentWidthPx), pageWidthPx);
  const maxMargin = Math.max(0, pageWidthPx - otherMarginPx - safeMinContent);
  const snapped = snapRulerPx(rawPx, snapPx, free);

  return Math.max(0, Math.min(maxMargin, snapped));
}

/**
 * Maps a ruler key press to a position delta in page pixels. Arrows move
 * spatially (`Shift` = 4 steps); `PageUp`/`PageDown` move one unit and
 * `Home`/`End` jump to the value's minimum/maximum, where `valueDirection` is
 * `-1` for handles whose value grows against the axis (right/bottom margins).
 */
export function getRulerKeyDeltaPx(
  event: Readonly<{ key: string; shiftKey?: boolean }>,
  {
    axis = 'x',
    extentPx,
    majorPx,
    stepPx,
    valueDirection = 1,
  }: Readonly<{
    axis?: 'x' | 'y';
    extentPx: number;
    majorPx: number;
    stepPx: number;
    valueDirection?: -1 | 1;
  }>
): number | null {
  const step = stepPx * (event.shiftKey ? 4 : 1);

  if (event.key === (axis === 'x' ? 'ArrowRight' : 'ArrowDown')) return step;
  if (event.key === (axis === 'x' ? 'ArrowLeft' : 'ArrowUp')) return -step;
  if (event.key === 'PageUp') return majorPx * valueDirection;
  if (event.key === 'PageDown') return -majorPx * valueDirection;
  if (event.key === 'Home') return -extentPx * valueDirection;
  if (event.key === 'End') return extentPx * valueDirection;

  return null;
}

/** Moves, re-aligns, or removes the tab stop at `index` and returns the normalized list. */
export function updateRulerTabStops(
  stops: readonly RulerTabStop[],
  index: number,
  change: Readonly<
    | { alignment?: RulerTabStopAlignment; positionPx?: number; type: 'set' }
    | { type: 'cycle' }
    | { type: 'remove' }
  >
): readonly RulerTabStop[] {
  const current = stops[index];

  if (!current) return normalizeRulerTabStops(stops);
  const others = stops.filter((_, idx) => idx !== index);

  if (change.type === 'remove') return normalizeRulerTabStops(others);

  const alignment =
    change.type === 'cycle'
      ? (TAB_STOP_ALIGNMENTS[
          (TAB_STOP_ALIGNMENTS.indexOf(current.alignment) + 1) %
            TAB_STOP_ALIGNMENTS.length
        ] ?? 'left')
      : (change.alignment ?? current.alignment);
  const positionPx =
    change.type === 'set' && change.positionPx !== undefined
      ? change.positionPx
      : current.positionPx;

  return normalizeRulerTabStops([...others, { alignment, positionPx }]);
}

export function computeParagraphIndentDrag({
  bandWidthPx,
  deltaPx,
  free = false,
  handle,
  indentMax,
  isList,
  offsetPx,
  snapPx,
  start,
}: Readonly<{
  bandWidthPx: number;
  deltaPx: number;
  free?: boolean;
  handle: 'first-line' | 'left-indent' | 'right-indent';
  indentMax: number | null;
  isList: boolean;
  offsetPx: number;
  snapPx: number;
  start: Readonly<{
    firstLineOffsetPx: number;
    leftIndentPx: number;
    listLevel: number;
    rightIndentPx: number;
  }>;
}>): Readonly<{
  firstLineOffsetPx: number;
  guideBandOffsetPx: number;
  leftIndentPx: number;
  listLevel: number;
  readoutPx: number;
  rightIndentPx: number;
}> {
  const safeBandWidth = Math.max(1, bandWidthPx);
  const minParagraphWidth = Math.min(48, Math.max(24, safeBandWidth * 0.25));
  const safeOffset = offsetPx > 0 ? offsetPx : 24;

  if (handle === 'left-indent') {
    if (isList) {
      const maxLeft = Math.max(
        safeOffset,
        safeBandWidth - start.rightIndentPx - minParagraphWidth
      );
      const maxLevelByWidth = Math.max(1, Math.floor(maxLeft / safeOffset));
      const maxLevel =
        indentMax !== null && indentMax > 0
          ? Math.min(maxLevelByWidth, Math.trunc(indentMax))
          : maxLevelByWidth;
      const nextLevel = Math.max(
        1,
        Math.min(
          maxLevel,
          Math.round((start.leftIndentPx + deltaPx) / safeOffset)
        )
      );
      const nextLeft = nextLevel * safeOffset;

      return {
        firstLineOffsetPx: -safeOffset,
        guideBandOffsetPx: nextLeft,
        leftIndentPx: nextLeft,
        listLevel: nextLevel,
        readoutPx: nextLeft,
        rightIndentPx: start.rightIndentPx,
      };
    }

    const minLeft = Math.max(0, -start.firstLineOffsetPx);
    const maxByBody = Math.max(
      0,
      safeBandWidth - start.rightIndentPx - minParagraphWidth
    );
    const maxByFirstLine = Math.max(
      0,
      safeBandWidth -
        start.rightIndentPx -
        minParagraphWidth -
        start.firstLineOffsetPx
    );
    const maxByIndentMax =
      indentMax !== null && indentMax >= 0
        ? indentMax * safeOffset
        : Number.POSITIVE_INFINITY;
    const maxLeft = Math.max(
      minLeft,
      Math.min(maxByBody, maxByFirstLine, maxByIndentMax)
    );
    const snapped = snapRulerPx(start.leftIndentPx + deltaPx, snapPx, free);
    const nextLeft = Math.max(minLeft, Math.min(maxLeft, snapped));

    return {
      firstLineOffsetPx: start.firstLineOffsetPx,
      guideBandOffsetPx: nextLeft,
      leftIndentPx: nextLeft,
      listLevel: start.listLevel,
      readoutPx: nextLeft,
      rightIndentPx: start.rightIndentPx,
    };
  }

  if (handle === 'first-line') {
    if (isList) {
      const absPx = Math.max(0, start.leftIndentPx + start.firstLineOffsetPx);

      return {
        firstLineOffsetPx: start.firstLineOffsetPx,
        guideBandOffsetPx: absPx,
        leftIndentPx: start.leftIndentPx,
        listLevel: start.listLevel,
        readoutPx: absPx,
        rightIndentPx: start.rightIndentPx,
      };
    }

    const startAbs = start.leftIndentPx + start.firstLineOffsetPx;
    const maxAbs = Math.max(
      0,
      safeBandWidth - start.rightIndentPx - minParagraphWidth
    );
    const snappedAbs = snapRulerPx(startAbs + deltaPx, snapPx, free);
    const nextAbs = Math.max(0, Math.min(maxAbs, snappedAbs));
    const nextOffset = Math.round((nextAbs - start.leftIndentPx) * 100) / 100;

    return {
      firstLineOffsetPx: nextOffset,
      guideBandOffsetPx: nextAbs,
      leftIndentPx: start.leftIndentPx,
      listLevel: start.listLevel,
      readoutPx: nextAbs,
      rightIndentPx: start.rightIndentPx,
    };
  }

  const maxLeftEdge = Math.max(
    start.leftIndentPx,
    start.leftIndentPx + start.firstLineOffsetPx
  );
  const maxRight = Math.max(0, safeBandWidth - maxLeftEdge - minParagraphWidth);
  const snappedRight = snapRulerPx(start.rightIndentPx - deltaPx, snapPx, free);
  const nextRight = Math.max(0, Math.min(maxRight, snappedRight));

  return {
    firstLineOffsetPx: start.firstLineOffsetPx,
    guideBandOffsetPx: safeBandWidth - nextRight,
    leftIndentPx: start.leftIndentPx,
    listLevel: start.listLevel,
    readoutPx: nextRight,
    rightIndentPx: nextRight,
  };
}

export function buildRulerTicks(
  pageWidthPx: number,
  originPx: number,
  unit: RulerUnit,
  hideNearPx?: readonly number[]
) {
  const majorStep = unit === 'cm' ? RULER_PX_PER_CM : RULER_PX_PER_INCH;
  const subDivisions = unit === 'cm' ? 4 : 8;
  const minorStep = majorStep / subDivisions;
  const minIndex = Math.ceil(-originPx / minorStep);
  const maxIndex = Math.floor((pageWidthPx - originPx) / minorStep);
  const ticks: Array<{
    kind: 'half' | 'major' | 'minor';
    label?: string;
    xPx: number;
  }> = [];

  for (let i = minIndex; i <= maxIndex; i += 1) {
    const xPx = originPx + i * minorStep;

    if (xPx < 0 || xPx > pageWidthPx) continue;
    const remainder = Math.abs(i) % subDivisions;

    if (remainder === 0) {
      const majorValue = Math.abs(Math.round(i / subDivisions));
      const nearEdge = xPx < 8 || xPx > pageWidthPx - 8;
      const nearHandle =
        hideNearPx?.some((target) => Math.abs(xPx - target) < 12) ?? false;

      ticks.push({
        kind: 'major',
        label:
          majorValue === 0 || nearEdge || nearHandle
            ? undefined
            : String(majorValue),
        xPx,
      });
    } else if (remainder === subDivisions / 2) {
      ticks.push({ kind: 'half', xPx });
    } else {
      ticks.push({ kind: 'minor', xPx });
    }
  }

  return ticks;
}
