import type { NodeKey } from '../core';
import {
  type BlockFlowHints,
  type DesiredBreakRowMirrors,
  type DesiredTableMirrors,
  EPSILON,
  type FlowBlockFootnote,
  type FlowBlockItem,
  type InternalLayoutIntrospector,
  type MeasuredTableMeta,
  type NormalizedFlowSnapshot,
  PAGE_OVERLAY_OVERSCAN,
  PAGE_OVERLAY_WINDOW_THRESHOLD,
  type PageBreakEntry,
  type PageSliceState,
} from './flow-types';
import {
  type PageBlockLocation,
  type PageInsertionBudget,
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PagePlacedFootnote,
  type PageRect,
  type PageRunningMarkerPolicy,
  type PageSettings,
  type ResolvedPageMetrics,
  resolvePageMetrics,
  resolveSectionPageMetrics,
} from './page-settings';
import {
  type FlowCheckpoint,
  type FlowSolverBlock,
  type FlowSolverResult,
  type FlowSolverSection,
  solvePages,
} from './solver';
import { computeTableRowBreaks } from './table-breaks-plan';

export function blockFlowFlags(hints: BlockFlowHints): number {
  return (
    (hints.pageBreakBefore ? 1 : 0) |
    (hints.keepWithNext ? 2 : 0) |
    (hints.keepLinesTogether ? 4 : 0) |
    (hints.pageBreakAfter ? 8 : 0)
  );
}

export function flowHintsFromFlags(flags: number): BlockFlowHints {
  return {
    ...(flags & 1 ? { pageBreakBefore: true } : {}),
    ...(flags & 2 ? { keepWithNext: true } : {}),
    ...(flags & 4 ? { keepLinesTogether: true } : {}),
    ...(flags & 8 ? { pageBreakAfter: true } : {}),
  };
}

function createPageLayoutPage(
  index: number,
  top: number,
  metrics: ResolvedPageMetrics,
  sectionIndex = 0,
  sectionPageIndex = index
): PageLayoutPage {
  const contentRect: PageRect = Object.freeze({
    height: metrics.contentHeight,
    left: metrics.margins.left,
    top: metrics.margins.top,
    width: metrics.contentWidth,
  });
  return Object.freeze({
    bodyRect: contentRect,
    contentRect,
    height: metrics.pageHeight,
    index,
    sectionIndex,
    sectionPageIndex,
    top,
    width: metrics.pageWidth,
  });
}

export function totalPagesHeight(
  pages: readonly PageLayoutPage[],
  metrics: ResolvedPageMetrics
): number {
  const last = pages.at(-1);
  if (!last) return metrics.pageHeight;
  return last.top + last.height;
}

export function buildInitialPageLayoutSnapshot(
  pageCount: number,
  settings: PageSettings,
  pageGap: number
): PageLayoutSnapshot {
  const metrics = resolvePageMetrics(settings, pageGap);
  const count = Math.max(1, pageCount);
  const pages: PageLayoutPage[] = [];
  for (let i = 0; i < count; i += 1) {
    pages.push(createPageLayoutPage(i, i * metrics.pageStride, metrics, 0, i));
  }
  return Object.freeze({
    converged: true,
    iterations: 1,
    pageCount: count,
    pageGap: metrics.pageGap,
    pages: Object.freeze(pages),
    settled: true,
    settings,
  });
}

export function findPageRangeInBounds(
  pages: readonly PageLayoutPage[],
  startY: number,
  endY: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
  const count = pages.length;
  if (count === 0) return { endIndex: -1, startIndex: 0 };

  const clampedStart = Math.max(0, startY);
  const clampedEnd = Math.max(clampedStart, endY);

  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const page = pages[mid];
    if (page && page.top + page.height < clampedStart) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const firstVisible = lo;

  lo = firstVisible;
  hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    const page = pages[mid];
    if (page && page.top <= clampedEnd) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return {
    endIndex: Math.min(count - 1, lo + overscan),
    startIndex: Math.max(0, firstVisible - overscan),
  };
}

export function findVisiblePageRange(
  pages: readonly PageLayoutPage[],
  scrollTop: number,
  viewportHeight: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
  const count = pages.length;
  if (count === 0) return { endIndex: -1, startIndex: 0 };
  if (count <= PAGE_OVERLAY_WINDOW_THRESHOLD) {
    return { endIndex: count - 1, startIndex: 0 };
  }
  const startY = Math.max(0, scrollTop);
  const endY = startY + Math.max(1, viewportHeight);
  return findPageRangeInBounds(pages, startY, endY, overscan);
}

function buildSolverSections(
  metrics: ResolvedPageMetrics,
  settings?: PageSettings
): FlowSolverSection[] {
  const colCount = Math.max(1, settings?.columns?.count ?? 1);
  const colGap = Math.max(0, settings?.columns?.spacePx ?? 24);
  const secDefs = settings?.sections;
  if (!secDefs || secDefs.length <= 1) {
    return [
      {
        columnCount: colCount,
        columnGap: colGap,
        contentHeight: metrics.contentHeight,
        contentLeft: metrics.margins.left,
        contentTop: metrics.margins.top,
        contentWidth: metrics.contentWidth,
        pageGap: metrics.pageGap,
        pageHeight: metrics.pageHeight,
        pageWidth: metrics.pageWidth,
      },
    ];
  }

  return secDefs.map((sec, idx) => {
    const m =
      idx === 0
        ? metrics
        : resolveSectionPageMetrics(settings, idx, metrics.pageGap);
    return {
      columnCount: Math.max(1, sec.columns?.count ?? colCount),
      columnGap: Math.max(0, sec.columns?.spacePx ?? colGap),
      contentHeight: m.contentHeight,
      contentLeft: m.margins.left,
      contentTop: m.margins.top,
      contentWidth: m.contentWidth,
      pageGap: m.pageGap,
      pageHeight: m.pageHeight,
      pageWidth: m.pageWidth,
    };
  });
}

function expandTransitiveBlockFootnotes(
  items: readonly FlowBlockItem[]
): Map<string, readonly FlowBlockFootnote[]> {
  const defs = new Map<string, readonly FlowBlockFootnote[]>();
  for (const item of items) {
    if (item.footnotes && item.footnotes.length > 0) {
      defs.set(item.key, item.footnotes);
    }
  }
  const expanded = new Map<string, readonly FlowBlockFootnote[]>();
  for (const item of items) {
    if (!item.footnotes || item.footnotes.length === 0) continue;
    const seen = new Set<string>();
    const out: FlowBlockFootnote[] = [];
    const queue = item.footnotes.slice();
    let head = 0;
    while (head < queue.length) {
      const fn = queue[head];
      head += 1;
      if (!fn || seen.has(fn.id)) continue;
      seen.add(fn.id);
      out.push(fn);
      const nested = defs.get(fn.id);
      if (nested) {
        for (const child of nested) {
          if (!seen.has(child.id)) queue.push(child);
        }
      }
    }
    expanded.set(item.key, out);
  }
  return expanded;
}

export interface SolveLayoutOptions {
  readonly budget?: PageInsertionBudget;
  readonly dirtyEndBlockIndex?: number;
  readonly fromCheckpoint?: FlowCheckpoint;
  readonly previousResult?: FlowSolverResult;
  readonly settings?: PageSettings;
}

/**
 * Sole unified pagination layout entry point. Delegates directly to headless
 * `solvePages()` and derives exact DOM `margin-top` breaks (`breaksByKey`),
 * `PageLayoutPage[]`, and `FlowSolverResult` for exclusion projection and
 * toroidal virtualization.
 */
export function solveLayoutToSliceState(
  items: readonly FlowBlockItem[],
  metrics: ResolvedPageMetrics,
  options?: SolveLayoutOptions
): PageSliceState {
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

  const expandedFootnotes = expandTransitiveBlockFootnotes(items);
  const solverBlocks = new Array<FlowSolverBlock>(count);

  for (let i = 0; i < count; i += 1) {
    const item = items[i];
    const h = Math.max(0, item.height);
    keys[i] = item.key;
    heights[i] = h;
    collapsedMargins[i] = item.collapsedMarginTop;
    flowFlags[i] = blockFlowFlags(item);
    trailingPaddings[i] = Math.max(0, item.trailingPadding ?? 0);

    const fns = expandedFootnotes.get(item.key);
    solverBlocks[i] = {
      collapsedMarginTop: item.collapsedMarginTop,
      ...(item.columnBreakBefore ? { columnBreakBefore: true } : {}),
      ...(item.columnSpan ? { columnSpan: item.columnSpan } : {}),
      ...(item.containerPadBottom !== undefined
        ? { containerPadBottom: item.containerPadBottom }
        : {}),
      ...(item.containerPadTop !== undefined
        ? { containerPadTop: item.containerPadTop }
        : {}),
      ...(fns ? { footnotes: fns } : {}),
      height: h,
      ...(item.keepLinesTogether ? { keepLinesTogether: true } : {}),
      ...(item.keepWithNext ? { keepWithNext: true } : {}),
      key: item.key,
      ...(item.lines ? { lines: item.lines } : {}),
      ...(item.pageBreakAfter ? { pageBreakAfter: true } : {}),
      ...(item.pageBreakBefore ? { pageBreakBefore: true } : {}),
      ...(item.sectionIndex !== undefined
        ? { sectionIndex: item.sectionIndex }
        : {}),
      ...(item.splittable ? { splittable: true } : {}),
      ...(item.trailingPadding !== undefined
        ? { trailingPadding: item.trailingPadding }
        : {}),
      ...(item.widowControl !== undefined
        ? { widowControl: item.widowControl }
        : {}),
    };
  }

  const sections = buildSolverSections(metrics, options?.settings);
  const solverResult = solvePages(solverBlocks, sections, {
    ...(options?.dirtyEndBlockIndex !== undefined
      ? { dirtyEndBlockIndex: options.dirtyEndBlockIndex }
      : {}),
    ...(options?.fromCheckpoint
      ? { fromCheckpoint: options.fromCheckpoint }
      : {}),
    ...(options?.budget?.maxPasses !== undefined
      ? { maxIterations: options.budget.maxPasses }
      : {}),
    ...(options?.previousResult
      ? { previousResult: options.previousResult }
      : {}),
  });

  const pages: PageLayoutPage[] =
    solverResult.pages.length > 0
      ? solverResult.pages.map((p) => {
          const contentRect: PageRect = Object.freeze({
            height: p.contentHeight,
            left: p.contentLeft,
            top: p.contentTop,
            width: p.contentWidth,
          });
          if (p.footnotes.length === 0) {
            return Object.freeze({
              bodyRect: contentRect,
              contentRect,
              height: p.height,
              index: p.index,
              sectionIndex: p.sectionIndex,
              sectionPageIndex: p.sectionPageIndex,
              top: p.top,
              width: p.width,
            });
          }
          const fnH = Math.min(p.contentHeight, Math.max(0, p.footnoteHeight));
          const bodyRect: PageRect = Object.freeze({
            height: Math.max(0, p.contentHeight - fnH),
            left: p.contentLeft,
            top: p.contentTop,
            width: p.contentWidth,
          });
          const footnoteRect: PageRect = Object.freeze({
            height: fnH,
            left: p.contentLeft,
            top: p.contentTop + p.contentHeight - fnH,
            width: p.contentWidth,
          });
          const frozenFns: readonly PagePlacedFootnote[] = Object.freeze(
            p.footnotes.map((fn) =>
              Object.freeze({
                height: fn.height,
                id: fn.id,
                originBlockKey: fn.originBlockKey,
              })
            )
          );
          return Object.freeze({
            bodyRect,
            contentRect,
            footnoteRect,
            footnotes: frozenFns,
            height: p.height,
            index: p.index,
            sectionIndex: p.sectionIndex,
            sectionPageIndex: p.sectionPageIndex,
            top: p.top,
            width: p.width,
          });
        })
      : [createPageLayoutPage(0, 0, metrics, 0, 0)];

  const placementByIndex = new Map<
    number,
    FlowSolverResult['placements'][number]
  >();
  for (const pl of solverResult.placements) {
    placementByIndex.set(pl.blockIndex, pl);
  }

  const firstBodyStart =
    (pages[0]?.top ?? 0) + (pages[0]?.contentRect.top ?? metrics.margins.top);
  let domFlowBottom = firstBodyStart;
  let seenVisibleFlowBlock = false;
  const placedInsertionPages = new Map<string, number>(
    solverResult.placedInsertionPages
  );

  for (let i = 0; i < count; i += 1) {
    const key = keys[i];
    const pl = placementByIndex.get(i);
    if (!pl) {
      blockPages[i] = 0;
      blockEndPages[i] = 0;
      blockTops[i] = domFlowBottom;
      continue;
    }

    // Cited endmatter definitions leave DOM body flow (`display: none`).
    if (pl.height === 0 && placedInsertionPages.has(key)) {
      heights[i] = 0;
      collapsedMargins[i] = 0;
      trailingPaddings[i] = 0;
      blockPages[i] = pl.pageIndex;
      blockEndPages[i] = pl.endPageIndex;
      blockTops[i] = pl.top;
      continue;
    }

    blockPages[i] = pl.pageIndex;
    blockEndPages[i] = pl.endPageIndex;
    blockTops[i] = pl.top;

    const mt = collapsedMargins[i] ?? 0;
    const flowBaseBottom = seenVisibleFlowBlock
      ? domFlowBottom
      : firstBodyStart;
    const flowNaturalTop = flowBaseBottom + mt;
    if (seenVisibleFlowBlock && Math.abs(pl.top - flowNaturalTop) > EPSILON) {
      const extraPush = pl.top - flowNaturalTop;
      breaksByKey.set(key, {
        appliedMarginTop: mt + extraPush,
        extraPush,
        index: i,
        key,
        pageIndex: pl.pageIndex,
      });
    }

    domFlowBottom = pl.top + pl.height;
    seenVisibleFlowBlock = true;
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
    solverResult,
    trailingPaddings,
  };
}

export function solveMeasuredTableBreaks<TTable = unknown, TRow = unknown>(
  items: FlowBlockItem[],
  tableMetaByIndex: ReadonlyMap<number, MeasuredTableMeta<TTable, TRow>>,
  metrics: ResolvedPageMetrics,
  nextTableBreaks: Map<string, number>,
  budget?: PageInsertionBudget,
  desiredTableMirrors?: Map<TTable, DesiredTableMirrors<TTable, TRow>>,
  settings?: PageSettings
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

    const probeState = solveLayoutToSliceState(prefix, metrics, {
      ...(budget ? { budget } : {}),
      ...(settings ? { settings } : {}),
    });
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
    const pg = state.pages[startPage];
    const loc: PageBlockLocation = Object.freeze({
      displayPageNumber: displayNumberFor(startPage),
      endDisplayPageNumber: displayNumberFor(endPage),
      endPageIndex: endPage,
      pageIndex: startPage,
      sectionIndex: pg?.sectionIndex ?? 0,
      sectionPageIndex: pg?.sectionPageIndex ?? startPage,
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
        const pg = state.pages[placedPage];
        blockToPage.set(
          insKey,
          Object.freeze({
            displayPageNumber: displayNumberFor(placedPage),
            endDisplayPageNumber: displayNumberFor(placedPage),
            endPageIndex: placedPage,
            pageIndex: placedPage,
            sectionIndex: pg?.sectionIndex ?? 0,
            sectionPageIndex: pg?.sectionPageIndex ?? placedPage,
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
