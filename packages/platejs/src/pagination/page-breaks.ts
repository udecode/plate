import type { NodeKey } from '../core';
import {
  type DesiredBreakRowMirrors,
  type DesiredTableMirrors,
  EPSILON,
  type FlowBlockFootnote,
  type FlowBlockItem,
  type InternalLayoutIntrospector,
  type MeasuredTableMeta,
  type NormalizedFlowSnapshot,
  type PageBreakEntry,
  type PageSliceState,
} from './flow-types';
import {
  addPlacedFootnote,
  createEmptyPageInsertions,
  expandTransitiveFootnotes,
  finalizePageInsertions,
  incrementalFootnoteCost,
  type MutablePageInsertions,
  normalizeFootnoteBudget,
  type PendingFootnoteDeferral,
  remainingFootnoteBudget,
} from './footnote-plan';
import { blockFlowFlags, createPageLayoutPage } from './page-geometry';
import type {
  PageBlockLocation,
  PageInsertionBudget,
  PageLayoutPage,
  PageLayoutSnapshot,
  PagePlacedFootnote,
  PageRect,
  PageRunningMarkerPolicy,
  PageSettings,
  ResolvedPageMetrics,
} from './page-settings';
import { computeTableRowBreaks } from './table-breaks-plan';

export function computeNativePageBreaks(
  items: readonly FlowBlockItem[],
  metrics: ResolvedPageMetrics,
  budgetInput?: PageInsertionBudget
): PageSliceState {
  const budget = normalizeFootnoteBudget(budgetInput);
  const count = items.length;
  const keys = new Array<string>(count);
  const heights = new Array<number>(count);
  const collapsedMargins = new Array<number>(count);
  const flowFlags = new Array<number>(count);
  const trailingPaddings = new Array<number>(count);
  const blockPages = new Array<number>(count);
  const blockEndPages = new Array<number>(count);
  const blockTops = new Array<number>(count);
  const breaksByKey = new Map<string, PageBreakEntry>();
  const pages: PageLayoutPage[] = [createPageLayoutPage(0, 0, metrics, 0, 0)];
  const pageInsertions: MutablePageInsertions[] = [createEmptyPageInsertions()];
  const reservedFootnoteIds = new Set<string>();
  const placedInsertionPages = new Map<string, number>();
  let footnoteDeferralQueue: PendingFootnoteDeferral[] = [];

  const definitionCitations = new Map<string, readonly FlowBlockFootnote[]>();
  for (const item of items) {
    if (item.footnotes && item.footnotes.length > 0) {
      definitionCitations.set(item.key, item.footnotes);
    }
  }

  const ensurePage = (pIdx: number): PageLayoutPage => {
    while (pages.length <= pIdx) {
      const idx = pages.length;
      const prev = pages[idx - 1];
      const top = prev ? prev.top + prev.height + metrics.pageGap : 0;
      pages.push(createPageLayoutPage(idx, top, metrics, 0, idx));
      pageInsertions.push(createEmptyPageInsertions());
    }
    return pages[pIdx];
  };

  const drainDeferredOnPage = (pIdx: number): void => {
    if (footnoteDeferralQueue.length === 0) return;
    const page = pages[pIdx];
    const ins = pageInsertions[pIdx];
    const remaining: PendingFootnoteDeferral[] = [];
    for (const deferred of footnoteDeferralQueue) {
      const remBudget = remainingFootnoteBudget(page, ins, budget);
      const overhead =
        ins.footnotes.length === 0
          ? budget.footnoteSeparatorHeightPx
          : budget.footnoteGapPx;
      if (
        overhead + deferred.height <= remBudget + EPSILON ||
        ins.footnotes.length === 0
      ) {
        addPlacedFootnote(
          ins,
          Object.freeze({
            height: deferred.height,
            id: deferred.id,
            originBlockKey: deferred.originBlockKey,
          }),
          budget
        );
        placedInsertionPages.set(deferred.id, pIdx);
      } else {
        remaining.push(deferred);
      }
    }
    if (
      ins.footnoteHeight >
      page.contentRect.height -
        Math.min(
          budget.minBodyHeightPx,
          Math.max(1, Math.floor(page.contentRect.height * 0.25))
        ) +
        EPSILON
    ) {
      ins.pageHasBody = true;
    }
    footnoteDeferralQueue = remaining;
  };

  const placeWholeFootnote = (
    targetPageIndex: number,
    fn: FlowBlockFootnote,
    originBlockKey: string,
    bodyBottomPx?: number
  ) => {
    if (reservedFootnoteIds.has(fn.id)) return;
    reservedFootnoteIds.add(fn.id);

    const tPage = pages[targetPageIndex];
    const tIns = pageInsertions[targetPageIndex];
    const remBudget = remainingFootnoteBudget(tPage, tIns, budget);
    const overhead =
      tIns.footnotes.length === 0
        ? budget.footnoteSeparatorHeightPx
        : budget.footnoteGapPx;
    const h = Math.max(0, fn.height);
    const bodyLimit =
      tPage.top +
      tPage.contentRect.top +
      tPage.contentRect.height -
      tIns.footnoteHeight;
    const freeBelowBody =
      bodyBottomPx !== undefined
        ? Math.max(0, bodyLimit - bodyBottomPx)
        : Math.max(0, bodyLimit - (tPage.top + tPage.contentRect.top));

    if (
      overhead + h <= remBudget + EPSILON &&
      overhead + h <= freeBelowBody + EPSILON
    ) {
      addPlacedFootnote(
        tIns,
        Object.freeze({
          height: h,
          id: fn.id,
          originBlockKey,
        }),
        budget
      );
      placedInsertionPages.set(fn.id, targetPageIndex);
    } else {
      footnoteDeferralQueue.push({
        height: h,
        id: fn.id,
        originBlockKey,
      });
    }
  };

  let pageIndex = 0;
  let cursorY = pages[0].top + pages[0].contentRect.top;
  let domFlowBottom = cursorY;
  let pendingPageBreakAfter = false;

  const advanceAcrossOversized = (visualBottom: number): number => {
    let advanced = false;
    while (
      visualBottom >
      pages[pageIndex].top +
        pages[pageIndex].contentRect.top +
        pages[pageIndex].contentRect.height +
        EPSILON
    ) {
      pageIndex += 1;
      ensurePage(pageIndex);
      drainDeferredOnPage(pageIndex);
      pageInsertions[pageIndex].pageHasBody = true;
      advanced = true;
    }
    if (advanced) {
      const landedPage = pages[pageIndex];
      if (landedPage) {
        const landedBodyStart = landedPage.top + landedPage.contentRect.top;
        if (cursorY < landedBodyStart) {
          cursorY = landedBodyStart;
        }
      }
    }
    return pageIndex;
  };

  for (let i = 0; i < count; i += 1) {
    const item = items[i];

    // Cited endmatter footnote definitions already placed into a page-bottom
    // footnote band leave main body flow (uncited definitions stay visible).
    if (reservedFootnoteIds.has(item.key)) {
      const placedPage = placedInsertionPages.get(item.key) ?? pageIndex;
      keys[i] = item.key;
      heights[i] = 0;
      collapsedMargins[i] = 0;
      flowFlags[i] = blockFlowFlags(item);
      trailingPaddings[i] = 0;
      blockPages[i] = placedPage;
      blockEndPages[i] = placedPage;
      blockTops[i] = pages[placedPage]?.top ?? 0;
      breaksByKey.delete(item.key);
      continue;
    }

    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;
    const trailingPadding = Math.max(0, item.trailingPadding ?? 0);

    keys[i] = item.key;
    heights[i] = height;
    collapsedMargins[i] = collapsedMarginTop;
    flowFlags[i] = blockFlowFlags(item);
    trailingPaddings[i] = trailingPadding;

    if (
      i > 0 &&
      (item.pageBreakBefore || pendingPageBreakAfter) &&
      pageInsertions[pageIndex].pageHasBody
    ) {
      pageIndex += 1;
      const nextPage = ensurePage(pageIndex);
      drainDeferredOnPage(pageIndex);
      cursorY = nextPage.top + nextPage.contentRect.top;
    }
    pendingPageBreakAfter = false;

    const currentPage = pages[pageIndex];
    const currentIns = pageInsertions[pageIndex];
    const bodyStart = currentPage.top + currentPage.contentRect.top;
    const bodyEnd =
      bodyStart + currentPage.contentRect.height - currentIns.footnoteHeight;

    const naturalTop =
      i === 0
        ? bodyStart + collapsedMarginTop
        : currentIns.pageHasBody
          ? cursorY + collapsedMarginTop
          : bodyStart;
    const flowBaseBottom = i === 0 ? bodyStart : domFlowBottom;
    const flowNaturalTop = flowBaseBottom + collapsedMarginTop;
    const isSplittable = Boolean(item.splittable) && !item.keepLinesTogether;

    const allBlockNotes = expandTransitiveFootnotes(
      item.footnotes,
      definitionCitations,
      reservedFootnoteIds,
      item.key
    );
    const directNotesCost = incrementalFootnoteCost(
      currentIns.footnotes.length,
      allBlockNotes.map((entry) => entry.fn.height),
      budget
    );
    const remFnBudget = remainingFootnoteBudget(
      currentPage,
      currentIns,
      budget
    );
    const effectiveLimit = bodyEnd - directNotesCost;
    let stickyChainOverflows = false;
    if (
      item.keepWithNext &&
      !item.pageBreakAfter &&
      currentIns.pageHasBody &&
      !isSplittable
    ) {
      let chainHeight = height;
      let j = i + 1;
      while (j < count) {
        const nextItem = items[j];
        if (reservedFootnoteIds.has(nextItem.key)) {
          j += 1;
          continue;
        }
        if (nextItem.pageBreakBefore) break;
        const nextH = nextItem.splittable
          ? Math.min(Math.max(0, nextItem.height), 48)
          : Math.max(0, nextItem.height);
        chainHeight += Math.max(0, nextItem.collapsedMarginTop) + nextH;
        if (!nextItem.keepWithNext || nextItem.pageBreakAfter) {
          if (naturalTop + chainHeight > effectiveLimit + EPSILON) {
            stickyChainOverflows = true;
          }
          break;
        }
        j += 1;
      }
    }
    const blockOverflows =
      !isSplittable &&
      (stickyChainOverflows ||
        naturalTop + height > effectiveLimit + EPSILON ||
        (allBlockNotes.length > 0 && directNotesCost > remFnBudget + EPSILON));

    if (blockOverflows && currentIns.pageHasBody) {
      pageIndex += 1;
      const nextPage = ensurePage(pageIndex);
      drainDeferredOnPage(pageIndex);
      const nextIns = pageInsertions[pageIndex];
      const targetTop = nextPage.top + nextPage.contentRect.top;
      const extraPush = targetTop - flowNaturalTop;
      const appliedMarginTop = collapsedMarginTop + extraPush;

      breaksByKey.set(item.key, {
        appliedMarginTop,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });

      const startPage = pageIndex;
      blockPages[i] = startPage;
      blockTops[i] = targetTop;
      cursorY = targetTop + height;
      nextIns.pageHasBody = true;

      for (const entry of allBlockNotes) {
        placeWholeFootnote(
          startPage,
          entry.fn,
          entry.originBlockKey,
          targetTop + height
        );
      }

      const actualDomBottom = cursorY;
      const visualBottom = Math.max(targetTop, cursorY - trailingPadding);
      const endPage = advanceAcrossOversized(visualBottom);
      blockEndPages[i] = Math.max(startPage, endPage);
      domFlowBottom = actualDomBottom;
      if (item.pageBreakAfter) pendingPageBreakAfter = true;
      continue;
    }

    const assignedTop =
      i === 0
        ? naturalTop
        : !currentIns.pageHasBody || naturalTop < bodyStart - EPSILON
          ? bodyStart
          : naturalTop;

    if (i > 0 && Math.abs(assignedTop - flowNaturalTop) > EPSILON) {
      const extraPush = assignedTop - flowNaturalTop;
      breaksByKey.set(item.key, {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });
    } else {
      breaksByKey.delete(item.key);
    }

    const startPage = pageIndex;
    blockPages[i] = startPage;
    blockTops[i] = assignedTop;
    cursorY = assignedTop + height;
    currentIns.pageHasBody = true;

    for (const entry of allBlockNotes) {
      placeWholeFootnote(
        startPage,
        entry.fn,
        entry.originBlockKey,
        isSplittable ? undefined : assignedTop + height
      );
    }

    const actualDomBottom = cursorY;
    const visualBottom = Math.max(assignedTop, cursorY - trailingPadding);
    const endPage = advanceAcrossOversized(visualBottom);
    blockEndPages[i] = Math.max(startPage, endPage);
    domFlowBottom = actualDomBottom;
    if (item.pageBreakAfter) pendingPageBreakAfter = true;
  }

  while (footnoteDeferralQueue.length > 0) {
    const beforeLen = footnoteDeferralQueue.length;
    pageIndex += 1;
    ensurePage(pageIndex);
    drainDeferredOnPage(pageIndex);
    if (footnoteDeferralQueue.length >= beforeLen) break;
  }

  for (let p = 0; p < pages.length; p += 1) {
    pages[p] = finalizePageInsertions(pages[p], pageInsertions[p]);
  }

  return {
    blockEndPages,
    blockPages,
    blockTops,
    breaksByKey,
    collapsedMargins,
    flowFlags,
    heights,
    keys,
    pages,
    placedInsertionPages,
    trailingPaddings,
  };
}

export function solveMeasuredTableBreaks<TTable = unknown, TRow = unknown>(
  items: FlowBlockItem[],
  tableMetaByIndex: ReadonlyMap<number, MeasuredTableMeta<TTable, TRow>>,
  metrics: ResolvedPageMetrics,
  nextTableBreaks: Map<string, number>,
  budget?: PageInsertionBudget,
  desiredTableMirrors?: Map<TTable, DesiredTableMirrors<TTable, TRow>>
): void {
  if (tableMetaByIndex.size === 0) return;

  const sortedIndices = Array.from(tableMetaByIndex.keys()).sort(
    (a, b) => a - b
  );
  for (const tableIndex of sortedIndices) {
    const meta = tableMetaByIndex.get(tableIndex);
    const tableItem = items[tableIndex];
    if (!meta || !tableItem) continue;

    const probeHeight =
      meta.pinnedHeaderRowCount > 0 &&
      meta.firstRowOffset + meta.pinnedOpeningHeight <= metrics.contentHeight
        ? meta.firstRowOffset + meta.pinnedOpeningHeight
        : meta.firstRowOffset + meta.firstGroupHeight;
    const prefix = items.slice(0, tableIndex + 1);
    prefix[tableIndex] = {
      ...tableItem,
      height: probeHeight,
      splittable: false,
    };

    const probeState = computeNativePageBreaks(prefix, metrics, budget);
    const tablePageIndex = probeState.blockPages[tableIndex] ?? 0;
    const prevTablePage =
      tableIndex > 0 ? (probeState.blockPages[tableIndex - 1] ?? 0) : 0;
    const tablePage = probeState.pages[tablePageIndex];
    const tablePageTop = tablePage
      ? tablePage.top
      : tablePageIndex * metrics.pageStride;
    const tableStartY =
      probeState.blockTops[tableIndex] ?? tablePageTop + metrics.margins.top;
    const pushedWhole = tableIndex > 0 && tablePageIndex > prevTablePage;

    const hasFootnotesOnPages = probeState.pages.some(
      (pg) => pg.footnoteRect !== undefined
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
            (p - tablePageIndex) * metrics.pageStride +
            metrics.margins.top +
            metrics.contentHeight
          );
        }
      : undefined;

    const { addedHeight, breaks, effectivePinnedHeaderRows } =
      computeTableRowBreaks(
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
        metrics
      );

    const breakRows: Array<DesiredBreakRowMirrors<TRow>> | null =
      desiredTableMirrors ? [] : null;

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
      height: meta.naturalHeight + addedHeight,
      splittable: !pushedWhole && !tableItem.keepLinesTogether,
      trailingPadding: meta.trailingPadding,
    };
  }
}

export function buildSnapshotFromSliceState(
  state: PageSliceState,
  settings: PageSettings,
  metrics: ResolvedPageMetrics,
  flowSnapshot: NormalizedFlowSnapshot | null,
  iterations = 1
): Readonly<{
  introspector: InternalLayoutIntrospector;
  snapshot: PageLayoutSnapshot;
}> {
  const pageCount = Math.max(1, state.pages.length);
  const startAt = settings.pageNumbering?.startAt ?? 1;
  const showOnFirst = settings.pageNumbering?.showOnFirstPage ?? true;

  const displayNumberFor = (pageIndex: number): number | null => {
    if (pageIndex < 0 || pageIndex >= pageCount) return null;
    if (pageIndex === 0 && !showOnFirst) return null;
    return startAt + pageIndex;
  };

  const blockToPage = new Map<string, PageBlockLocation>();
  const locations = new Array<PageBlockLocation>(state.keys.length);
  for (let i = 0; i < state.keys.length; i += 1) {
    const startPage = state.blockPages[i] ?? 0;
    const endPage = state.blockEndPages[i] ?? startPage;
    const loc: PageBlockLocation = Object.freeze({
      displayPageNumber: displayNumberFor(startPage),
      endDisplayPageNumber: displayNumberFor(endPage),
      endPageIndex: endPage,
      pageIndex: startPage,
      sectionIndex: 0,
      sectionPageIndex: startPage,
    });
    locations[i] = loc;
    const key = state.keys[i];
    if (key) blockToPage.set(key, loc);
  }
  for (let i = 0; i < locations.length; i += 1) {
    const idxKey = String(i);
    const loc = locations[i];
    if (loc && !blockToPage.has(idxKey)) {
      blockToPage.set(idxKey, loc);
    }
  }
  if (state.placedInsertionPages) {
    for (const [insKey, placedPage] of state.placedInsertionPages) {
      if (!blockToPage.has(insKey)) {
        blockToPage.set(
          insKey,
          Object.freeze({
            displayPageNumber: displayNumberFor(placedPage),
            endDisplayPageNumber: displayNumberFor(placedPage),
            endPageIndex: placedPage,
            pageIndex: placedPage,
            sectionIndex: 0,
            sectionPageIndex: placedPage,
          })
        );
      }
    }
  }

  const hasPlacedFootnotes = state.pages.some(
    (page) => page.footnotes && page.footnotes.length > 0
  );
  const footnotesByPage = new Map<number, PagePlacedFootnote[]>();
  if (!hasPlacedFootnotes && flowSnapshot?.legacyFootnotes) {
    for (const fn of flowSnapshot.legacyFootnotes) {
      const loc = fn.originBlockKey
        ? blockToPage.get(fn.originBlockKey)
        : undefined;
      const pIdx = loc?.pageIndex ?? 0;
      let list = footnotesByPage.get(pIdx);
      if (!list) {
        list = [];
        footnotesByPage.set(pIdx, list);
      }
      list.push(
        Object.freeze({
          height: fn.height ?? 24,
          id: fn.id,
          originBlockKey: fn.originBlockKey ?? '0',
        })
      );
    }
  }

  const pages: PageLayoutPage[] =
    hasPlacedFootnotes || footnotesByPage.size === 0
      ? state.pages
      : state.pages.map((page) => {
          const pageFootnotes = footnotesByPage.get(page.index);
          if (!pageFootnotes || pageFootnotes.length === 0) return page;
          const footnoteHeight = pageFootnotes.reduce(
            (sum, item) => sum + item.height,
            0
          );
          const footnoteRect: PageRect = Object.freeze({
            height: footnoteHeight,
            left: page.contentRect.left,
            top: page.height - metrics.margins.bottom - footnoteHeight,
            width: page.contentRect.width,
          });
          return Object.freeze({
            ...page,
            footnoteRect,
            footnotes: Object.freeze(pageFootnotes),
          });
        });

  const markersByPageAndKind = new Map<string, string[]>();
  if (flowSnapshot?.markers) {
    for (const marker of flowSnapshot.markers) {
      const loc = blockToPage.get(marker.blockKey);
      const pIdx = loc?.pageIndex ?? 0;
      const mapKey = `${pIdx}:${marker.kind}`;
      let list = markersByPageAndKind.get(mapKey);
      if (!list) {
        list = [];
        markersByPageAndKind.set(mapKey, list);
      }
      list.push(marker.value);
    }
  }

  const introspector: InternalLayoutIntrospector = Object.freeze({
    _blockToPage: blockToPage,
    _markersByPageAndKind: markersByPageAndKind,
    converged: true,
    getDisplayPageNumber: displayNumberFor,
    getPageOfBlock: (key: NodeKey | string) =>
      blockToPage.get(String(key)) ?? null,
    getRunningMarker: (
      pageIndex: number,
      kind: string,
      policy: PageRunningMarkerPolicy = 'last'
    ) => {
      for (let p = pageIndex; p >= 0; p -= 1) {
        const list = markersByPageAndKind.get(`${p}:${kind}`);
        if (list && list.length > 0) {
          return policy === 'first' ? list[0] : (list.at(-1) ?? null);
        }
      }
      return null;
    },
    iterations,
    pageCount,
  });

  const snapshot: PageLayoutSnapshot = Object.freeze({
    converged: true,
    iterations,
    pageCount,
    pageGap: metrics.pageGap,
    pages: Object.freeze(pages.slice()),
    settled: true,
    settings,
  });

  return { introspector, snapshot };
}
