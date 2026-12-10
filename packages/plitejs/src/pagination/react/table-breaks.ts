import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';

import type { Element as EditorElementNode, NodeKey } from '../../index';
import { useEditorContext } from '../../react';
import {
  getVirtualizedGridHost,
  type VirtualizedGridHost,
} from '../../react/viewport-bridge';
import type {
  PageFlowBlock,
  PageInsertionBudget,
  PageSettings,
} from '../index';
import { pageContentStart, pageTopOffset } from '../page-transitions.internal';
import { computePageBreaks } from '../placement.internal';
import { computeIncrementalPageBreaks } from '../replay.internal';
import {
  resolveBlockSectionIndex,
  type ResolvedPageMetrics,
  resolveSectionPageMetrics,
} from '../settings.internal';
import type { PageSliceState, TableRowCellSpan } from '../slice-types.internal';
import {
  computeSparseTableRowSpanGroups,
  computeTableRowBreaks,
  computeTableRowSpanGroups,
} from '../table-rows.internal';
import type {
  DesiredBreakRowMirrors,
  DesiredTableMirrors,
  MeasuredTableMeta,
} from './contracts';
import { GET_ZERO, NOOP_SUBSCRIBE } from './layout-store';
import { findOwnedTable } from './measure-dom';

export type RowBreakStore = {
  clearAll: () => boolean;
  get: (key: string) => number;
  hasSubscribers: (key: string) => boolean;
  setAll: (next: ReadonlyMap<string, number>) => boolean;
  subscribe: (key: string, listener: () => void) => () => void;
};

export const createRowBreakStore = (): RowBreakStore => {
  const values = new Map<string, number>();
  const listenersByKey = new Map<string, Set<() => void>>();

  const notify = (key: string) => {
    listenersByKey.get(key)?.forEach((listener) => listener());
  };

  return {
    clearAll: () => {
      if (values.size === 0) return false;
      const prevKeys = Array.from(values.keys());

      values.clear();
      prevKeys.forEach(notify);
      return true;
    },
    get: (key) => values.get(key) ?? 0,
    hasSubscribers: (key) => (listenersByKey.get(key)?.size ?? 0) > 0,
    setAll: (next) => {
      const changed = new Set<string>();

      for (const [key, prevVal] of values) {
        const nextVal = next.get(key) ?? 0;

        if (Math.abs(prevVal - nextVal) > 0.5) {
          changed.add(key);
        }
      }
      for (const [key, nextVal] of next) {
        const prevVal = values.get(key) ?? 0;

        if (Math.abs(prevVal - nextVal) > 0.5) {
          changed.add(key);
        }
      }

      if (changed.size === 0) return false;

      values.clear();
      for (const [key, val] of next) {
        if (val > 0.5) values.set(key, val);
      }
      changed.forEach(notify);
      return true;
    },
    subscribe: (key, listener) => {
      let set = listenersByKey.get(key);

      if (!set) {
        set = new Set();
        listenersByKey.set(key, set);
      }
      set.add(listener);

      return () => {
        set?.delete(listener);
        if (set && set.size === 0) listenersByKey.delete(key);
      };
    },
  };
};

export const TableRowPageBreakContext = createContext<RowBreakStore | null>(
  null
);

/**
 * Return the view-only page-break spacer height (in CSS pixels) required before
 * a table row element so it starts cleanly at the top of the next page.
 * Returns `0` with zero subscription overhead when pagination is inactive or absent.
 */
export function useTableRowPageBreak(element: EditorElementNode): number {
  const store = useContext(TableRowPageBreakContext);
  const editor = useEditorContext();
  const key = store ? editor.key(element) : '';

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store && key ? store.subscribe(key, onStoreChange) : NOOP_SUBSCRIBE(),
    [key, store]
  );

  const getSnapshot = useCallback(
    () => (store && key ? store.get(key) : 0),
    [key, store]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_ZERO);
}

export const isHeaderMirrorRow = (node: Element | null | undefined): boolean =>
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-header-mirror') === 'true';

export const isPageGapRow = (node: Element | null | undefined): boolean =>
  node instanceof HTMLTableRowElement &&
  node.getAttribute('data-editor-page-gap-row') === 'true';

export const isNativePageGapRow = (node: Element | null | undefined): boolean =>
  isPageGapRow(node) &&
  node?.getAttribute('data-editor-page-gap-native') === 'true';

export type TableRowGapManager = Readonly<{
  clearAll: () => void;
  sync: (nextBreaks: ReadonlyMap<string, number>) => boolean;
}>;

export const createTableRowGapManager = (
  editable: HTMLElement,
  rowBreakStore: RowBreakStore
): TableRowGapManager => {
  const mountedByRow = new Map<
    HTMLTableRowElement,
    { gapRow: HTMLTableRowElement; height: number }
  >();

  const removeForRow = (rowEl: HTMLTableRowElement): boolean => {
    const existing = mountedByRow.get(rowEl);

    if (!existing) return false;
    existing.gapRow.remove();
    if (rowEl.getAttribute('data-editor-page-break-start-native') === 'true') {
      rowEl.removeAttribute('data-editor-page-break-start');
      rowEl.removeAttribute('data-editor-page-break-start-native');
    }
    mountedByRow.delete(rowEl);

    return true;
  };

  const sync = (nextBreaks: ReadonlyMap<string, number>): boolean => {
    let changed = false;
    const desired = new Map<HTMLTableRowElement, number>();

    if (nextBreaks.size > 0) {
      const rows = editable.querySelectorAll<HTMLTableRowElement>(
        'tr[data-editor-node-key]'
      );

      for (const rowEl of rows) {
        const key = rowEl.getAttribute('data-editor-node-key');

        if (!key) continue;
        const height = nextBreaks.get(key) ?? 0;

        if (height > 0.5 && !rowBreakStore.hasSubscribers(key)) {
          desired.set(rowEl, height);
        }
      }
    }

    for (const rowEl of Array.from(mountedByRow.keys())) {
      if ((!desired.has(rowEl) || !rowEl.isConnected) && removeForRow(rowEl)) {
        changed = true;
      }
    }

    const doc = editable.ownerDocument;

    for (const [rowEl, height] of desired) {
      const parent = rowEl.parentNode;

      if (!parent) continue;

      let anchor: Element = rowEl;

      while (
        anchor.previousElementSibling &&
        isHeaderMirrorRow(anchor.previousElementSibling)
      ) {
        anchor = anchor.previousElementSibling;
      }

      const existing = mountedByRow.get(rowEl);
      const heightPx = `${height}px`;

      if (existing) {
        if (Math.abs(existing.height - height) > 0.5) {
          existing.gapRow.style.height = heightPx;
          const cell = existing.gapRow.firstElementChild as HTMLElement | null;

          if (cell) cell.style.height = heightPx;
          existing.height = height;
          changed = true;
        }
        if (
          existing.gapRow.parentNode !== parent ||
          existing.gapRow.nextElementSibling !== anchor
        ) {
          anchor.before(existing.gapRow);
          changed = true;
        }
      } else {
        const gapRow = doc.createElement('tr');
        const gapCell = doc.createElement('td');

        gapRow.setAttribute('aria-hidden', 'true');
        gapRow.setAttribute('contenteditable', 'false');
        gapRow.setAttribute('data-editor-page-gap-row', 'true');
        gapRow.setAttribute('data-editor-page-gap-native', 'true');
        gapRow.setAttribute('data-editor-root-chrome-ignore', 'true');
        gapRow.style.height = heightPx;
        gapRow.style.pointerEvents = 'none';
        gapCell.setAttribute('aria-hidden', 'true');
        gapCell.style.height = heightPx;
        gapCell.style.padding = '0';
        gapCell.style.border = '0';
        gapCell.style.background = 'transparent';
        gapCell.style.boxShadow = 'none';
        gapCell.style.pointerEvents = 'none';
        gapRow.append(gapCell);
        anchor.before(gapRow);
        mountedByRow.set(rowEl, { gapRow, height });
        changed = true;
      }

      if (rowEl.getAttribute('data-editor-page-break-start') !== 'true') {
        rowEl.setAttribute('data-editor-page-break-start', 'true');
        rowEl.setAttribute('data-editor-page-break-start-native', 'true');
      }
    }

    return changed;
  };

  const clearAll = () => {
    for (const rowEl of Array.from(mountedByRow.keys())) {
      removeForRow(rowEl);
    }
  };

  return { clearAll, sync };
};

const countLeadingThRows = (rows: readonly HTMLTableRowElement[]): number => {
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
};

const readTablePinnedHeaderRowCount = (
  table: HTMLTableElement,
  contentRows: readonly HTMLTableRowElement[],
  theadContentRowCount: number
): number => {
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
};

export const measureTableMeta = (
  blockEl: HTMLElement,
  blockRect: DOMRect,
  zoom: number
): MeasuredTableMeta | null => {
  const table = findOwnedTable(blockEl);

  if (!table) return null;

  const virtualGridHost =
    getVirtualizedGridHost(table) ?? getVirtualizedGridHost(blockEl);

  if (virtualGridHost) {
    const gridMap = virtualGridHost.getGridWindowMap();
    const { rowCount } = gridMap;

    if (rowCount <= 1) return null;

    const spans = virtualGridHost.getSpans();
    const groupStartRow = computeSparseTableRowSpanGroups(rowCount, spans);
    const rowHeights = new Array<number>(rowCount);
    const rowKeys = new Array<string | null>(rowCount);
    const rowIndexByKey = new Map<string, number>();
    let naturalRowSum = 0;

    for (let r = 0; r < rowCount; r += 1) {
      const h = gridMap.rowHeightAt(r);
      const k = gridMap.rowKeyAt(r);

      rowHeights[r] = h;
      rowKeys[r] = k;
      if (k !== null) rowIndexByKey.set(k, r);
      naturalRowSum += h;
    }

    let firstGroupHeight = 0;

    for (let r = 0; r < rowCount; r += 1) {
      if (groupStartRow[r] === 0) {
        firstGroupHeight += rowHeights[r] ?? 0;
      } else {
        break;
      }
    }

    const pinnedHeaderRowCount = Math.min(
      virtualGridHost.getPinnedRowCount(),
      rowCount - 1
    );
    let pinnedOpeningHeight = firstGroupHeight;

    if (
      pinnedHeaderRowCount > 0 &&
      (groupStartRow[pinnedHeaderRowCount] ?? pinnedHeaderRowCount) ===
        pinnedHeaderRowCount
    ) {
      let combined = 0;

      for (let r = 0; r < pinnedHeaderRowCount; r += 1) {
        combined += rowHeights[r] ?? 0;
      }
      for (let r = pinnedHeaderRowCount; r < rowCount; r += 1) {
        if (groupStartRow[r] === pinnedHeaderRowCount) {
          combined += rowHeights[r] ?? 0;
        } else {
          break;
        }
      }
      pinnedOpeningHeight = Math.max(firstGroupHeight, combined);
    }

    const tableRect = table.getBoundingClientRect();

    return {
      firstGroupHeight,
      firstRowOffset: Math.max(0, (tableRect.top - blockRect.top) / zoom),
      groupStartRow,
      naturalHeight: naturalRowSum,
      pinnedHeaderRowCount,
      pinnedOpeningHeight,
      rowElements: [],
      rowHeights,
      rowIndexByKey,
      rowKeys,
      table,
      trailingPadding: Math.max(
        0,
        (blockRect.bottom - tableRect.bottom) / zoom
      ),
      virtualGridHost,
    };
  }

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
      if (!(node instanceof HTMLTableRowElement)) continue;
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
        !node.hasAttribute('data-editor-root-chrome-ignore')
      ) {
        contentRows.push(node);
        if (isThead) theadContentRowCount += 1;
      }
    }
  }

  if (contentRows.length <= 1) return null;

  const rowSpans: TableRowCellSpan[][] = contentRows.map((tr) =>
    Array.from(tr.cells)
      .filter((cell) => cell.getAttribute('data-editor-node') === 'element')
      .map((cell) => ({
        colSpan: cell.colSpan,
        rowSpan: cell.rowSpan,
      }))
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

    if (k !== null) rowIndexByKey.set(k, r);
  }

  return {
    firstGroupHeight,
    firstRowOffset: (firstRect.top - blockRect.top) / zoom,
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
};

export type VirtualGridHostState = Readonly<{
  activeHosts: Set<VirtualizedGridHost>;
  pushedRows: WeakMap<VirtualizedGridHost, Map<number, NodeKey>>;
}>;

export const resetVirtualGridHosts = (
  gridState: VirtualGridHostState,
  keep?: ReadonlySet<VirtualizedGridHost>
) => {
  for (const host of Array.from(gridState.activeHosts)) {
    if (keep?.has(host)) continue;
    const prevPushed = gridState.pushedRows.get(host);
    const zeroPushes: Array<{
      index: number;
      key: NodeKey;
      pageBreakPush: number;
    }> = [];

    if (prevPushed) {
      for (const [index, key] of prevPushed) {
        zeroPushes.push({ index, key, pageBreakPush: 0 });
      }
      gridState.pushedRows.delete(host);
    }
    host.applyRowPageBreaks(zeroPushes, false);
    gridState.activeHosts.delete(host);
  }
};

const pushVirtualGridBreaks = (
  gridState: VirtualGridHostState,
  host: VirtualizedGridHost,
  meta: MeasuredTableMeta,
  breaks: ReadonlyMap<
    string,
    Readonly<{ gapHeight: number; repeatHeaderCount: number }>
  >,
  repeatedHeaderHeight: number
) => {
  const prevPushed =
    gridState.pushedRows.get(host) ?? new Map<number, NodeKey>();
  const nextPushed = new Map<number, NodeKey>();
  const pushes: Array<{
    index: number;
    key: NodeKey;
    pageBreakPush: number;
  }> = [];

  for (const [rk, entry] of breaks) {
    const r = meta.rowIndexByKey.get(rk);

    if (r === undefined) continue;
    const headerReserve =
      entry.repeatHeaderCount > 0 ? repeatedHeaderHeight : 0;
    const pushAmount = entry.gapHeight + headerReserve;

    if (pushAmount > 0) {
      nextPushed.set(r, rk as NodeKey);
      pushes.push({
        index: r,
        key: rk as NodeKey,
        pageBreakPush: pushAmount,
      });
    }
  }

  for (const [prevRow, prevKey] of prevPushed) {
    if (!nextPushed.has(prevRow)) {
      pushes.push({ index: prevRow, key: prevKey, pageBreakPush: 0 });
    }
  }

  gridState.pushedRows.set(host, nextPushed);
  gridState.activeHosts.add(host);
  host.applyRowPageBreaks(pushes, true);
};

export const solveMeasuredTableBreaks = ({
  budget,
  desiredTableMirrors,
  forceColumnSpanAll,
  gridState,
  items,
  layoutSettings,
  metrics,
  nextTableBreaks,
  pageGap,
  seenVirtualGridHosts,
  tableMetaByIndex,
}: Readonly<{
  budget?: PageInsertionBudget;
  desiredTableMirrors?: Map<HTMLTableElement, DesiredTableMirrors>;
  forceColumnSpanAll: boolean;
  gridState: VirtualGridHostState;
  items: PageFlowBlock[];
  layoutSettings: PageSettings;
  metrics: ResolvedPageMetrics;
  nextTableBreaks: Map<string, number>;
  pageGap: number;
  seenVirtualGridHosts: Set<VirtualizedGridHost>;
  tableMetaByIndex: ReadonlyMap<number, MeasuredTableMeta>;
}>) => {
  if (tableMetaByIndex.size === 0) return;

  const sortedTableIndices = Array.from(tableMetaByIndex.keys()).sort(
    (a, b) => a - b
  );
  let runningState: PageSliceState | null = null;
  let lastSolvedEnd = 0;

  for (const tableIndex of sortedTableIndices) {
    const meta = tableMetaByIndex.get(tableIndex);
    const tableItem = items[tableIndex];

    if (!meta || !tableItem) continue;
    if (forceColumnSpanAll && !meta.virtualGridHost) continue;

    const probeSectionIdx = resolveBlockSectionIndex(
      layoutSettings,
      tableIndex
    );
    const probeSectionMetrics = resolveSectionPageMetrics(
      layoutSettings,
      probeSectionIdx,
      pageGap
    );
    const probeHeight =
      meta.pinnedHeaderRowCount > 0 &&
      meta.firstRowOffset + meta.pinnedOpeningHeight <=
        probeSectionMetrics.contentHeight
        ? meta.firstRowOffset + meta.pinnedOpeningHeight
        : meta.firstRowOffset + meta.firstGroupHeight;
    const slicePrefix = items.slice(0, tableIndex + 1);

    slicePrefix[tableIndex] = {
      ...tableItem,
      columnSpan: 'all',
      height: probeHeight,
      splittable: false,
    };

    const probeState: PageSliceState =
      runningState && lastSolvedEnd <= tableIndex
        ? computeIncrementalPageBreaks(
            runningState,
            slicePrefix,
            [lastSolvedEnd, tableIndex],
            metrics,
            layoutSettings,
            { budget, trustedPrefix: true }
          )
        : computePageBreaks(slicePrefix, metrics, layoutSettings, budget);

    const tablePageIndex = probeState.blockPages[tableIndex] ?? 0;
    const prevTablePage =
      tableIndex > 0 ? (probeState.blockPages[tableIndex - 1] ?? 0) : 0;
    const tablePage = probeState.pages[tablePageIndex];
    const tableSectionMetrics = tablePage
      ? resolveSectionPageMetrics(
          layoutSettings,
          tablePage.sectionIndex,
          pageGap
        )
      : probeSectionMetrics;
    const tableStartY =
      probeState.blockTops[tableIndex] ??
      pageContentStart(tablePageIndex, tableSectionMetrics);
    const tablePageTop = tablePage
      ? tablePage.top
      : pageTopOffset(tablePageIndex, tableSectionMetrics);
    const pushedWhole = tableIndex > 0 && tablePageIndex > prevTablePage;
    const hasFootnotesOnPages = probeState.pages.some(
      (pg) => pg.bodyRect !== undefined
    );
    const getPageBodyBottom = hasFootnotesOnPages
      ? (p: number): number => {
          const pg = probeState.pages[p];

          if (pg?.bodyRect) {
            return pg.top + pg.bodyRect.top + pg.bodyRect.height;
          }
          if (pg) {
            return pg.top + pg.contentRect.top + pg.contentRect.height;
          }

          return (
            tablePageTop +
            (p - tablePageIndex) * tableSectionMetrics.pageStride +
            tableSectionMetrics.margins.top +
            tableSectionMetrics.contentHeight
          );
        }
      : undefined;

    const {
      addedHeight,
      breaks,
      effectivePinnedHeaderRows,
      repeatedHeaderHeight,
    } = computeTableRowBreaks(
      {
        basePageIndex: tablePageIndex,
        basePageTop: tablePageTop,
        blockTop: tableStartY,
        firstRowOffset: meta.firstRowOffset,
        ...(getPageBodyBottom ? { getPageBodyBottom } : {}),
        groupStartRow: meta.groupStartRow,
        pinnedHeaderRowCount: meta.pinnedHeaderRowCount,
        rowHeights: meta.rowHeights,
        rowKeys: meta.rowKeys,
      },
      tableSectionMetrics
    );

    const breakRows: DesiredBreakRowMirrors[] | null = desiredTableMirrors
      ? []
      : null;

    for (const [rowKey, entry] of breaks) {
      nextTableBreaks.set(rowKey, entry.gapHeight);
      if (breakRows && entry.repeatHeaderCount > 0) {
        const rowIdx = meta.rowIndexByKey.get(rowKey) ?? -1;
        const breakRowEl = rowIdx !== -1 ? meta.rowElements[rowIdx] : undefined;

        if (breakRowEl) {
          breakRows.push({
            breakRowEl,
            repeatHeaderCount: entry.repeatHeaderCount,
          });
        }
      }
    }

    if (meta.virtualGridHost) {
      seenVirtualGridHosts.add(meta.virtualGridHost);
      pushVirtualGridBreaks(
        gridState,
        meta.virtualGridHost,
        meta,
        breaks,
        repeatedHeaderHeight
      );
    }

    if (
      desiredTableMirrors &&
      breakRows &&
      effectivePinnedHeaderRows > 0 &&
      breakRows.length > 0
    ) {
      desiredTableMirrors.set(meta.table, {
        breakRows,
        sourceHeaderRows: meta.rowElements.slice(0, effectivePinnedHeaderRows),
        table: meta.table,
      });
    }

    items[tableIndex] = {
      ...tableItem,
      ...(forceColumnSpanAll ? { columnSpan: 'all' as const } : {}),
      height: meta.naturalHeight + addedHeight,
      splittable: !pushedWhole && !tableItem.keepLinesTogether,
      trailingPadding: meta.trailingPadding,
    };
    runningState = probeState;
    lastSolvedEnd = tableIndex;
  }
};
