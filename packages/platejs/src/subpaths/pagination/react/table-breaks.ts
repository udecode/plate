import type { ResolvedPageMetrics } from '../../../pagination';
import { findOwnedTable, isVirtualSpacerElement } from './dom-helpers';
import { EPSILON, type MeasuredTableMeta } from './types';

const MAX_REPEATED_HEADER_CONTENT_SHARE = 0.5;

export const isHeaderMirrorRow = (node: Element | null | undefined): boolean =>
  typeof HTMLTableRowElement !== 'undefined' &&
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-header-mirror') === 'true';

export const isPageGapRow = (node: Element | null | undefined): boolean =>
  typeof HTMLTableRowElement !== 'undefined' &&
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-gap-row') === 'true';

export const isNativePageGapRow = (node: Element | null | undefined): boolean =>
  isPageGapRow(node) &&
  node?.getAttribute('data-editor-page-gap-native') === 'true';

function countLeadingThRows(rows: readonly HTMLTableRowElement[]): number {
  let count = 0;
  for (const row of rows) {
    const contentCells = Array.from(row.cells).filter(
      (cell) =>
        cell.getAttribute('data-editor-node') === 'element' &&
        !cell.hasAttribute('data-table-control-col')
    );
    if (
      contentCells.length === 0 ||
      contentCells.some((cell) => cell.tagName !== 'TH')
    ) {
      break;
    }
    count += 1;
  }
  return count;
}

function readTablePinnedHeaderRowCount(
  table: HTMLTableElement,
  contentRows: readonly HTMLTableRowElement[],
  theadContentRowCount: number
): number {
  const raw = table.getAttribute('data-editor-repeat-header-rows');
  if (raw === 'false' || raw === '0') return 0;
  if (raw === 'true' || raw === '') {
    return theadContentRowCount > 0
      ? theadContentRowCount
      : countLeadingThRows(contentRows);
  }
  if (raw !== null) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isSafeInteger(parsed) && parsed > 0
      ? Math.min(parsed, contentRows.length)
      : 0;
  }
  return theadContentRowCount;
}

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

function computeTableRowSpanGroups(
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

export function measureTableMeta(
  blockEl: HTMLElement,
  blockRect: DOMRect,
  zoom: number
): MeasuredTableMeta | null {
  const table = findOwnedTable(blockEl);
  if (!table) return null;

  const rowContainers: HTMLTableSectionElement[] = [];
  if (table.tHead) rowContainers.push(table.tHead);
  for (const tbody of table.tBodies) {
    rowContainers.push(tbody);
  }
  if (rowContainers.length === 0) return null;

  const contentRows: HTMLTableRowElement[] = [];
  let theadContentRowCount = 0;
  let mountedSpacerHeight = 0;
  let mountedMirrorHeight = 0;

  for (const section of rowContainers) {
    const isThead = section === table.tHead;
    for (const node of section.children) {
      if (
        typeof HTMLTableRowElement === 'undefined' ||
        !(node instanceof HTMLTableRowElement)
      ) {
        continue;
      }
      if (isPageGapRow(node)) {
        mountedSpacerHeight += node.getBoundingClientRect().height / zoom;
        continue;
      }
      if (isHeaderMirrorRow(node)) {
        mountedMirrorHeight += node.getBoundingClientRect().height / zoom;
        continue;
      }
      if (
        node.getAttribute('data-editor-node') === 'element' &&
        !node.hasAttribute('data-editor-root-chrome-ignore') &&
        !isVirtualSpacerElement(node)
      ) {
        contentRows.push(node);
        if (isThead) theadContentRowCount += 1;
      }
    }
  }

  if (contentRows.length <= 1) return null;

  const rowSpans = contentRows.map((tr) =>
    Array.from(tr.cells)
      .filter((cell) => cell.getAttribute('data-editor-node') === 'element')
      .map((cell) => ({ rowSpan: cell.rowSpan }))
  );
  const groupStartRow = computeTableRowSpanGroups(rowSpans);
  const rowRects = contentRows.map((tr) => tr.getBoundingClientRect());
  const firstRect = rowRects[0];
  if (!firstRect) return null;

  const rowHeights = rowRects.map((rect) => rect.height / zoom);
  let firstGroupHeight = 0;
  for (let r = 0; r < rowHeights.length; r += 1) {
    if (groupStartRow[r] === 0) {
      firstGroupHeight += rowHeights[r] ?? 0;
    } else {
      break;
    }
  }

  const pinnedHeaderRowCount = readTablePinnedHeaderRowCount(
    table,
    contentRows,
    theadContentRowCount
  );
  let pinnedOpeningHeight = firstGroupHeight;
  if (
    pinnedHeaderRowCount > 0 &&
    pinnedHeaderRowCount < rowHeights.length &&
    (groupStartRow[pinnedHeaderRowCount] ?? pinnedHeaderRowCount) ===
      pinnedHeaderRowCount
  ) {
    let combined = 0;
    for (let r = 0; r < pinnedHeaderRowCount; r += 1) {
      combined += rowHeights[r] ?? 0;
    }
    for (let r = pinnedHeaderRowCount; r < rowHeights.length; r += 1) {
      if (groupStartRow[r] === pinnedHeaderRowCount) {
        combined += rowHeights[r] ?? 0;
      } else {
        break;
      }
    }
    pinnedOpeningHeight = Math.max(firstGroupHeight, combined);
  }

  const tableRect = table.getBoundingClientRect();
  const rowKeys = contentRows.map((tr) =>
    tr.getAttribute('data-editor-node-key')
  );
  const rowIndexByKey = new Map<string, number>();
  for (let r = 0; r < rowKeys.length; r += 1) {
    const k = rowKeys[r];
    if (k !== null && k !== undefined) rowIndexByKey.set(k, r);
  }

  return {
    firstGroupHeight,
    firstRowOffset: Math.max(0, (firstRect.top - blockRect.top) / zoom),
    groupStartRow,
    naturalHeight: Math.max(
      0,
      blockRect.height / zoom - mountedSpacerHeight - mountedMirrorHeight
    ),
    pinnedHeaderRowCount,
    pinnedOpeningHeight,
    rowElements: contentRows,
    rowHeights,
    rowIndexByKey,
    rowKeys,
    table,
    trailingPadding: Math.max(0, (blockRect.bottom - tableRect.bottom) / zoom),
  };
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
