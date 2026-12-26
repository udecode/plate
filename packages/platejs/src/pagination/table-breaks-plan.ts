import { EPSILON } from './flow-types';
import type { ResolvedPageMetrics } from './page-settings';

const MAX_REPEATED_HEADER_CONTENT_SHARE = 0.5;

function resolveEffectivePinnedHeaderRows(
  rowHeights: readonly number[],
  groupStartRow: readonly number[],
  pinnedHeaderRowCount: number,
  contentHeight: number
): Readonly<{
  effectivePinnedHeaderRows: number;
  repeatedHeaderHeight: number;
}> {
  const rowCount = rowHeights.length;
  if (pinnedHeaderRowCount <= 0 || rowCount <= 1 || contentHeight <= 0) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }
  let candidate = Math.min(Math.floor(pinnedHeaderRowCount), rowCount - 1);
  if (
    candidate < rowCount &&
    (groupStartRow[candidate] ?? candidate) < candidate
  ) {
    candidate = groupStartRow[candidate] ?? 0;
  }
  if (candidate <= 0) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }
  let headerHeight = 0;
  for (let r = 0; r < candidate; r += 1) {
    headerHeight += Math.max(0, rowHeights[r] ?? 0);
  }
  if (
    headerHeight <= 0 ||
    headerHeight > contentHeight * MAX_REPEATED_HEADER_CONTENT_SHARE + EPSILON
  ) {
    return { effectivePinnedHeaderRows: 0, repeatedHeaderHeight: 0 };
  }
  return {
    effectivePinnedHeaderRows: candidate,
    repeatedHeaderHeight: headerHeight,
  };
}

export function computeTableRowSpanGroups(
  rows: ReadonlyArray<ReadonlyArray<Readonly<{ rowSpan: number }>>>
): number[] {
  const rowCount = rows.length;
  const maxEnd = new Array<number>(rowCount);
  for (let r = 0; r < rowCount; r += 1) {
    let end = r;
    const cells = rows[r];
    if (cells) {
      for (const cell of cells) {
        const span = cell?.rowSpan ?? 1;
        if (span > 1) {
          const spanEnd = Math.min(rowCount - 1, r + span - 1);
          if (spanEnd > end) end = spanEnd;
        }
      }
    }
    maxEnd[r] = end;
  }

  const groupStart = new Array<number>(rowCount);
  let currentStart = 0;
  let currentEnd = -1;
  for (let r = 0; r < rowCount; r += 1) {
    if (r > currentEnd) {
      currentStart = r;
      currentEnd = maxEnd[r];
    } else if (maxEnd[r] > currentEnd) {
      currentEnd = maxEnd[r];
    }
    groupStart[r] = currentStart;
  }
  return groupStart;
}

export function computeTableRowBreaks(
  input: Readonly<{
    basePageIndex: number;
    basePageTop: number;
    blockTop: number;
    firstRowOffset: number;
    getPageBodyBottom?: (pageIndex: number) => number;
    groupStartRow: readonly number[];
    pinnedHeaderRowCount?: number;
    rowHeights: readonly number[];
    rowKeys: ReadonlyArray<string | null>;
  }>,
  metrics: ResolvedPageMetrics
): Readonly<{
  addedHeight: number;
  breaks: Map<
    string,
    Readonly<{ gapHeight: number; repeatHeaderCount: number }>
  >;
  effectivePinnedHeaderRows: number;
  repeatedHeaderHeight: number;
}> {
  const {
    basePageIndex,
    basePageTop,
    blockTop,
    firstRowOffset,
    getPageBodyBottom,
    groupStartRow,
    pinnedHeaderRowCount = 0,
    rowHeights,
    rowKeys,
  } = input;
  const breaks = new Map<
    string,
    Readonly<{ gapHeight: number; repeatHeaderCount: number }>
  >();
  const { effectivePinnedHeaderRows, repeatedHeaderHeight } =
    resolveEffectivePinnedHeaderRows(
      rowHeights,
      groupStartRow,
      pinnedHeaderRowCount,
      metrics.contentHeight
    );
  const firstRowTop = blockTop + firstRowOffset;

  const tablePageStart = (p: number) =>
    basePageTop +
    (p - basePageIndex) * metrics.pageStride +
    metrics.margins.top;
  const tablePageEnd = (p: number) =>
    getPageBodyBottom
      ? getPageBodyBottom(p)
      : tablePageStart(p) + metrics.contentHeight;

  let pageIndex =
    basePageIndex +
    Math.max(
      0,
      Math.floor(Math.max(0, firstRowTop - basePageTop) / metrics.pageStride)
    );
  let cursorY = firstRowTop;
  let addedHeight = 0;
  let pageHasRepeatedHeader = false;
  const rowStartY = new Array<number>(rowHeights.length);

  const chooseRepeatHeaderCount = (
    breakRowIdx: number,
    targetTop: number,
    spanHeight: number,
    targetPageIndex: number
  ): number => {
    if (
      effectivePinnedHeaderRows <= 0 ||
      breakRowIdx < effectivePinnedHeaderRows
    ) {
      return 0;
    }
    const pageEnd = tablePageEnd(targetPageIndex);
    const availablePageBody = Math.max(0, pageEnd - targetTop);
    if (
      getPageBodyBottom !== undefined &&
      availablePageBody < metrics.contentHeight - EPSILON &&
      (repeatedHeaderHeight >
        availablePageBody * MAX_REPEATED_HEADER_CONTENT_SHARE + EPSILON ||
        (targetTop + repeatedHeaderHeight + spanHeight > pageEnd + EPSILON &&
          targetTop + spanHeight <= pageEnd + EPSILON))
    ) {
      return 0;
    }
    return effectivePinnedHeaderRows;
  };

  const advanceCursorPages = () => {
    while (cursorY > tablePageEnd(pageIndex) + EPSILON) {
      const prevEnd = tablePageEnd(pageIndex);
      pageIndex += 1;
      pageHasRepeatedHeader = false;
      if (tablePageEnd(pageIndex) <= prevEnd + EPSILON) break;
    }
  };

  for (let r = 0; r < rowHeights.length; r += 1) {
    rowStartY[r] = cursorY;
    const rowH = Math.max(0, rowHeights[r] ?? 0);
    const startOfPage = tablePageStart(pageIndex);
    const limit = tablePageEnd(pageIndex);
    const pageBodyOrigin =
      startOfPage + (pageHasRepeatedHeader ? repeatedHeaderHeight : 0);

    if (
      r > 0 &&
      cursorY < startOfPage - EPSILON &&
      (groupStartRow[r] ?? r) === r
    ) {
      const breakKey = rowKeys[r];
      const gapHeight = Math.max(0, Math.round(startOfPage - cursorY));
      if (breakKey && gapHeight > 0 && !breaks.has(breakKey)) {
        const repeatHeaderCount = chooseRepeatHeaderCount(
          r,
          startOfPage,
          rowH,
          pageIndex
        );
        const headerReserve = repeatHeaderCount > 0 ? repeatedHeaderHeight : 0;
        breaks.set(breakKey, { gapHeight, repeatHeaderCount });
        addedHeight += gapHeight + headerReserve;
        rowStartY[r] = startOfPage + headerReserve;
        cursorY = startOfPage + headerReserve + rowH;
        pageHasRepeatedHeader = repeatHeaderCount > 0;
        advanceCursorPages();
        continue;
      }
    }

    if (r > 0 && cursorY + rowH > limit + EPSILON) {
      const breakRowIdx = groupStartRow[r] ?? r;
      const breakRowNaturalTop =
        breakRowIdx === r ? cursorY : (rowStartY[breakRowIdx] ?? cursorY);
      if (breakRowIdx > 0 && breakRowNaturalTop > pageBodyOrigin + EPSILON) {
        const breakKey = rowKeys[breakRowIdx];
        if (breakKey && !breaks.has(breakKey)) {
          pageIndex += 1;
          const targetTop = tablePageStart(pageIndex);
          const gapHeight = Math.max(
            0,
            Math.round(targetTop - breakRowNaturalTop)
          );
          if (gapHeight > 0) {
            let spanHeight = 0;
            for (let k = breakRowIdx; k <= r; k += 1) {
              spanHeight += Math.max(0, rowHeights[k] ?? 0);
            }
            const repeatHeaderCount = chooseRepeatHeaderCount(
              breakRowIdx,
              targetTop,
              spanHeight,
              pageIndex
            );
            const headerReserve =
              repeatHeaderCount > 0 ? repeatedHeaderHeight : 0;
            breaks.set(breakKey, { gapHeight, repeatHeaderCount });
            addedHeight += gapHeight + headerReserve;
            let offset = 0;
            for (let k = breakRowIdx; k <= r; k += 1) {
              rowStartY[k] = targetTop + headerReserve + offset;
              offset += Math.max(0, rowHeights[k] ?? 0);
            }
            cursorY = targetTop + headerReserve + spanHeight;
            pageHasRepeatedHeader = repeatHeaderCount > 0;
            advanceCursorPages();
            continue;
          }
        }
      }
    }

    cursorY += rowH;
    advanceCursorPages();
  }

  return {
    addedHeight,
    breaks,
    effectivePinnedHeaderRows,
    repeatedHeaderHeight,
  };
}
