import { computeTableRowSpanGroups } from '../../../pagination/table-breaks-plan';
import { findOwnedTable, isVirtualSpacerElement } from './dom-helpers';
import type { MeasuredTableMeta } from './types';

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
