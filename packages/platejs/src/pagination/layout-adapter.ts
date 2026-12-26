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
  type PageLayoutColumn,
  type PageLayoutColumnSeparator,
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
  type FlowFootnoteBudget,
  type FlowSolverBlock,
  type FlowSolverResult,
  type FlowSolverSection,
  solvePages,
} from './solver';

export const blockFlowFlags = (h: BlockFlowHints): number =>
  (h.pageBreakBefore ? 1 : 0) |
  (h.keepWithNext ? 2 : 0) |
  (h.keepLinesTogether ? 4 : 0) |
  (h.pageBreakAfter ? 8 : 0) |
  (h.widowControl === false ? 16 : 0);

export const flowHintsFromFlags = (f: number): BlockFlowHints => ({
  ...(f & 1 ? { pageBreakBefore: true } : {}),
  ...(f & 2 ? { keepWithNext: true } : {}),
  ...(f & 4 ? { keepLinesTogether: true } : {}),
  ...(f & 8 ? { pageBreakAfter: true } : {}),
  ...(f & 16 ? { widowControl: false } : {}),
});

const makeLayoutPage = (
  index: number,
  top: number,
  m: ResolvedPageMetrics,
  sectionIndex = 0,
  sectionPageIndex = index
): PageLayoutPage => {
  const contentRect: PageRect = Object.freeze({
    height: m.contentHeight,
    left: m.margins.left,
    top: m.margins.top,
    width: m.contentWidth,
  });
  return Object.freeze({
    bodyRect: contentRect,
    contentRect,
    height: m.pageHeight,
    index,
    sectionIndex,
    sectionPageIndex,
    top,
    width: m.pageWidth,
  });
};

export const totalPagesHeight = (
  pages: readonly PageLayoutPage[],
  metrics: ResolvedPageMetrics
): number => {
  const last = pages.at(-1);
  return last ? last.top + last.height : metrics.pageHeight;
};

export function buildInitialPageLayoutSnapshot(
  pageCount: number,
  settings: PageSettings,
  pageGap: number
): PageLayoutSnapshot {
  const m = resolvePageMetrics(settings, pageGap);
  const count = Math.max(1, pageCount);
  return Object.freeze({
    converged: true,
    iterations: 1,
    pageCount: count,
    pageGap: m.pageGap,
    pages: Object.freeze(
      Array.from({ length: count }, (_, i) =>
        makeLayoutPage(i, i * m.pageStride, m, 0, i)
      )
    ),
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
  const s = Math.max(0, startY);
  const e = Math.max(s, endY);
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pages[mid].top + pages[mid].height < s) lo = mid + 1;
    else hi = mid;
  }
  const first = lo;
  hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (pages[mid].top <= e) lo = mid;
    else hi = mid - 1;
  }
  return {
    endIndex: Math.min(count - 1, lo + overscan),
    startIndex: Math.max(0, first - overscan),
  };
}

export function findVisiblePageRange(
  pages: readonly PageLayoutPage[],
  scrollTop: number,
  viewportHeight: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
  if (pages.length === 0) return { endIndex: -1, startIndex: 0 };
  if (pages.length <= PAGE_OVERLAY_WINDOW_THRESHOLD) {
    return { endIndex: pages.length - 1, startIndex: 0 };
  }
  const s = Math.max(0, scrollTop);
  return findPageRangeInBounds(
    pages,
    s,
    s + Math.max(1, viewportHeight),
    overscan
  );
}

function buildSolverSections(
  metrics: ResolvedPageMetrics,
  settings?: PageSettings
): FlowSolverSection[] {
  const baseCols = Math.max(1, settings?.columns?.count ?? 1);
  const baseGap = Math.max(0, settings?.columns?.spacePx ?? 24);
  const toSec = (
    m: ResolvedPageMetrics,
    cols: number,
    gap: number
  ): FlowSolverSection => ({
    columnCount: cols,
    columnGap: gap,
    contentHeight: m.contentHeight,
    contentLeft: m.margins.left,
    contentTop: m.margins.top,
    contentWidth: m.contentWidth,
    pageGap: m.pageGap,
    pageHeight: m.pageHeight,
    pageWidth: m.pageWidth,
  });
  const secDefs = settings?.sections;
  if (!secDefs || secDefs.length <= 1) {
    return [toSec(metrics, baseCols, baseGap)];
  }
  return secDefs.map((sec, idx) =>
    toSec(
      idx === 0
        ? metrics
        : resolveSectionPageMetrics(settings, idx, metrics.pageGap),
      Math.max(1, sec.columns?.count ?? baseCols),
      Math.max(0, sec.columns?.spacePx ?? baseGap)
    )
  );
}

function expandTransitiveFootnotes(
  items: readonly FlowBlockItem[]
): Map<string, readonly FlowBlockFootnote[]> {
  const defs = new Map<string, readonly FlowBlockFootnote[]>();
  for (const item of items) {
    if (item.footnotes?.length) defs.set(item.key, item.footnotes);
  }
  const expanded = new Map<string, readonly FlowBlockFootnote[]>();
  for (const item of items) {
    if (!item.footnotes?.length) continue;
    const seen = new Set<string>();
    const out: FlowBlockFootnote[] = [];
    const queue = item.footnotes.slice();
    while (queue.length > 0) {
      const fn = queue.shift();
      if (!fn || seen.has(fn.id)) continue;
      seen.add(fn.id);
      out.push(fn);
      const nested = defs.get(fn.id);
      if (nested) for (const c of nested) if (!seen.has(c.id)) queue.push(c);
    }
    expanded.set(item.key, out);
  }
  return expanded;
}

export interface SolveLayoutOptions {
  readonly budget?: FlowFootnoteBudget | PageInsertionBudget;
  readonly dirtyEndBlockIndex?: number;
  readonly fromCheckpoint?: FlowCheckpoint;
  readonly previousResult?: FlowSolverResult;
  readonly settings?: PageSettings;
  readonly stopAfterBlockIndex?: number;
}

/** Sole unified pagination layout entry point delegating directly to `solvePages()`. */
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
  let hasAnyFootnotes = false;
  for (let i = 0; i < count; i += 1) {
    if (items[i]?.footnotes?.length) {
      hasAnyFootnotes = true;
      break;
    }
  }
  const expandedFns = hasAnyFootnotes ? expandTransitiveFootnotes(items) : null;

  for (let i = 0; i < count; i += 1) {
    const item = items[i];
    keys[i] = item.key;
    heights[i] = Math.max(0, item.height);
    collapsedMargins[i] = item.collapsedMarginTop;
    flowFlags[i] = blockFlowFlags(item);
    trailingPaddings[i] = Math.max(0, item.trailingPadding ?? 0);
  }

  const solverBlocks: readonly FlowSolverBlock[] = expandedFns
    ? items.map((item, i) => {
        const fns = expandedFns.get(item.key);
        return fns
          ? { ...item, footnotes: fns, height: heights[i] }
          : { ...item, height: heights[i] };
      })
    : items;

  const solverSections = buildSolverSections(metrics, options?.settings);
  const flowBudget: FlowFootnoteBudget | undefined =
    options?.budget &&
    ('footnoteGapPx' in options.budget ||
      'footnoteSeparatorHeightPx' in options.budget ||
      'maxFootnoteAreaRatio' in options.budget)
      ? options.budget
      : undefined;
  const solverResult = solvePages(solverBlocks, solverSections, {
    ...(flowBudget ? { budget: flowBudget } : {}),
    ...(options?.dirtyEndBlockIndex !== undefined
      ? { dirtyEndBlockIndex: options.dirtyEndBlockIndex }
      : {}),
    ...(options?.fromCheckpoint
      ? { fromCheckpoint: options.fromCheckpoint }
      : {}),
    ...(options?.previousResult
      ? { previousResult: options.previousResult }
      : {}),
    ...(options?.stopAfterBlockIndex !== undefined
      ? { stopAfterBlockIndex: options.stopAfterBlockIndex }
      : {}),
  });

  const buildPageColumns = (
    p: (typeof solverResult.pages)[number]
  ): Readonly<{
    columns?: readonly PageLayoutColumn[];
    columnSeparators?: readonly PageLayoutColumnSeparator[];
  }> => {
    if (p.columnCount <= 1) return {};
    const secCfg = options?.settings?.sections?.[p.sectionIndex];
    const colCfg = secCfg?.columns ?? options?.settings?.columns;
    const gap = Math.max(
      0,
      colCfg?.spacePx ?? solverSections[p.sectionIndex]?.columnGap ?? 24
    );
    const colW = Math.max(
      1,
      (p.contentWidth - (p.columnCount - 1) * gap) / p.columnCount
    );
    const fnH = Math.min(p.contentHeight, Math.max(0, p.footnoteHeight));
    const colH = Math.max(0, p.contentHeight - fnH);
    const columns: PageLayoutColumn[] = [];
    for (let c = 0; c < p.columnCount; c += 1) {
      columns.push(
        Object.freeze({
          bandIndex: 0,
          columnIndex: c,
          rect: Object.freeze({
            height: colH,
            left: p.contentLeft + c * (colW + gap),
            top: p.contentTop,
            width: colW,
          }),
        })
      );
    }
    const separators: PageLayoutColumnSeparator[] = [];
    if (colCfg?.separator) {
      for (let c = 0; c < p.columnCount - 1; c += 1) {
        separators.push(
          Object.freeze({
            bandIndex: 0,
            height: colH,
            top: p.contentTop,
            x: p.contentLeft + (c + 1) * colW + c * gap + gap / 2,
          })
        );
      }
    }
    return {
      columns: Object.freeze(columns),
      ...(separators.length > 0
        ? { columnSeparators: Object.freeze(separators) }
        : {}),
    };
  };

  const sectionContentRects = solverSections.map((sec) =>
    Object.freeze({
      height: Math.max(1, sec.contentHeight),
      left: sec.contentLeft ?? 0,
      top: sec.contentTop ?? 0,
      width: Math.max(1, sec.contentWidth),
    })
  );

  const pages: PageLayoutPage[] =
    solverResult.pages.length > 0
      ? solverResult.pages.map((p) => {
          const contentRect: PageRect =
            sectionContentRects[p.sectionIndex] ??
            Object.freeze({
              height: p.contentHeight,
              left: p.contentLeft,
              top: p.contentTop,
              width: p.contentWidth,
            });
          const colMeta = buildPageColumns(p);
          if (p.footnotes.length === 0) {
            return Object.freeze({
              bodyRect: contentRect,
              ...colMeta,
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
          return Object.freeze({
            bodyRect: Object.freeze({
              height: Math.max(0, p.contentHeight - fnH),
              left: p.contentLeft,
              top: p.contentTop,
              width: p.contentWidth,
            }),
            ...colMeta,
            contentRect,
            footnoteRect: Object.freeze({
              height: fnH,
              left: p.contentLeft,
              top: p.contentTop + p.contentHeight - fnH,
              width: p.contentWidth,
            }),
            footnotes: Object.freeze(
              p.footnotes.map((fn) =>
                Object.freeze({
                  height: fn.height,
                  id: fn.id,
                  originBlockKey: fn.originBlockKey,
                })
              )
            ),
            height: p.height,
            index: p.index,
            sectionIndex: p.sectionIndex,
            sectionPageIndex: p.sectionPageIndex,
            top: p.top,
            width: p.width,
          });
        })
      : [makeLayoutPage(0, 0, metrics, 0, 0)];

  const { placements } = solverResult;
  const densePlacements =
    placements.length === count &&
    (count === 0 ||
      (placements[0]?.blockIndex === 0 &&
        placements[count - 1]?.blockIndex === count - 1));
  const plByIdx = densePlacements
    ? null
    : new Map(placements.map((pl) => [pl.blockIndex, pl]));
  const firstBodyStart =
    (pages[0]?.top ?? 0) + (pages[0]?.contentRect.top ?? metrics.margins.top);
  let domFlowBottom = firstBodyStart;
  let seenVisible = false;
  const placedInsertionPages = new Map<string, number>(
    solverResult.placedInsertionPages
  );

  for (let i = 0; i < count; i += 1) {
    const key = keys[i];
    const directPl = densePlacements ? placements[i] : undefined;
    const pl =
      directPl && directPl.blockIndex === i ? directPl : plByIdx?.get(i);
    if (!pl) {
      blockPages[i] = 0;
      blockEndPages[i] = 0;
      blockTops[i] = domFlowBottom;
      continue;
    }
    blockPages[i] = pl.pageIndex;
    blockEndPages[i] = pl.endPageIndex;
    blockTops[i] = pl.top;
    if (pl.height === 0 && placedInsertionPages.has(key)) {
      heights[i] = 0;
      collapsedMargins[i] = 0;
      trailingPaddings[i] = 0;
      continue;
    }

    const mt = collapsedMargins[i] ?? 0;
    const flowNatTop = (seenVisible ? domFlowBottom : firstBodyStart) + mt;
    const pageCols = solverResult.pages[pl.pageIndex]?.columnCount ?? 1;
    if (pageCols === 1) {
      if (
        seenVisible &&
        pl.columnIndex === 0 &&
        pl.top - flowNatTop > EPSILON
      ) {
        const extraPush = pl.top - flowNatTop;
        breaksByKey.set(key, {
          appliedMarginTop: mt + extraPush,
          extraPush,
          index: i,
          key,
          pageIndex: pl.pageIndex,
        });
      }
      domFlowBottom = Math.max(domFlowBottom, pl.top + pl.height);
      seenVisible = true;
    }
  }

  return {
    blockEndPages,
    blockPages,
    blockTops,
    breaksByKey,
    collapsedMargins,
    flowFlags,
    heights,
    items,
    keys,
    pages,
    placedInsertionPages,
    solverResult,
    trailingPaddings,
  };
}

/** Extracts solved table row-gap and repeated header mirror maps directly from `solvePages` output. */
export function extractSolvedTableBreaks<TTable = unknown, TRow = unknown>(
  solverResult: FlowSolverResult | undefined,
  tableMetaByIndex: ReadonlyMap<number, MeasuredTableMeta>,
  resolveTableDom: (
    blockIndex: number
  ) => Readonly<{ rows: readonly TRow[]; table: TTable }> | null,
  nextTableBreaks: Map<string, number>,
  desiredTableMirrors: Map<TTable, DesiredTableMirrors<TTable, TRow>>
): void {
  if (!solverResult || tableMetaByIndex.size === 0) return;
  for (const pl of solverResult.placements) {
    if (!pl.tableBreaks?.length) continue;
    const meta = tableMetaByIndex.get(pl.blockIndex);
    if (!meta) continue;
    const dom = resolveTableDom(pl.blockIndex);
    const breakRows: Array<DesiredBreakRowMirrors<TRow>> = [];
    for (const br of pl.tableBreaks) {
      nextTableBreaks.set(br.rowKey, br.gapHeight);
      if (br.repeatHeaderCount > 0 && dom) {
        const rowIdx = meta.rowIndexByKey.get(br.rowKey) ?? -1;
        const breakRowEl = rowIdx !== -1 ? dom.rows[rowIdx] : undefined;
        if (breakRowEl) {
          breakRows.push({
            breakRowEl,
            repeatHeaderCount: br.repeatHeaderCount,
          });
        }
      }
    }
    const pinned = pl.effectivePinnedHeaderRows ?? 0;
    if (pinned > 0 && breakRows.length > 0 && dom) {
      desiredTableMirrors.set(dom.table, {
        breakRows,
        sourceHeaderRows: dom.rows.slice(0, pinned),
        table: dom.table,
      });
    }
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
  const displayNum = (p: number): number | null =>
    p < 0 || p >= pageCount || (p === 0 && !showOnFirst) ? null : startAt + p;

  let keyToIndex: Map<string, number> | null = null;
  const ensureKeyIndex = () => {
    if (!keyToIndex) {
      keyToIndex = new Map<string, number>();
      for (let i = 0; i < state.keys.length; i += 1) {
        const k = state.keys[i];
        if (k) keyToIndex.set(k, i);
      }
    }
    return keyToIndex;
  };
  const locCache = new Map<string, PageBlockLocation>();
  const makeLoc = (s: number, e: number): PageBlockLocation => {
    const cacheKey = `${s}:${e}`;
    const cached = locCache.get(cacheKey);
    if (cached) return cached;
    const pg = state.pages[s];
    const loc = Object.freeze({
      displayPageNumber: displayNum(s),
      endDisplayPageNumber: displayNum(e),
      endPageIndex: e,
      pageIndex: s,
      sectionIndex: pg?.sectionIndex ?? 0,
      sectionPageIndex: pg?.sectionPageIndex ?? s,
    });
    locCache.set(cacheKey, loc);
    return loc;
  };
  const lookupPageOfBlock = (
    rawKey: NodeKey | string
  ): PageBlockLocation | null => {
    const k = String(rawKey);
    const idx = ensureKeyIndex().get(k);
    if (idx !== undefined) {
      const s = state.blockPages[idx] ?? 0;
      const e = state.blockEndPages[idx] ?? s;
      return makeLoc(s, e);
    }
    const insPage = state.placedInsertionPages.get(k);
    if (insPage !== undefined) return makeLoc(insPage, insPage);
    if (/^\d+$/.test(k)) {
      const numIdx = Number.parseInt(k, 10);
      if (numIdx >= 0 && numIdx < state.keys.length) {
        const s = state.blockPages[numIdx] ?? 0;
        const e = state.blockEndPages[numIdx] ?? s;
        return makeLoc(s, e);
      }
    }
    return null;
  };

  const hasPlacedFns = state.pages.some((p) => Boolean(p.footnotes?.length));
  const fnsByPage = new Map<number, PagePlacedFootnote[]>();
  if (!hasPlacedFns && flowSnapshot?.legacyFootnotes) {
    for (const fn of flowSnapshot.legacyFootnotes) {
      const pIdx = fn.originBlockKey
        ? (lookupPageOfBlock(fn.originBlockKey)?.pageIndex ?? 0)
        : 0;
      const list = fnsByPage.get(pIdx) ?? [];
      list.push(
        Object.freeze({
          height: fn.height ?? 24,
          id: fn.id,
          originBlockKey: fn.originBlockKey ?? '0',
        })
      );
      fnsByPage.set(pIdx, list);
    }
  }
  const pages: PageLayoutPage[] =
    hasPlacedFns || fnsByPage.size === 0
      ? state.pages
      : state.pages.map((page) => {
          const pf = fnsByPage.get(page.index);
          if (!pf?.length) return page;
          const fnH = pf.reduce((s, item) => s + item.height, 0);
          return Object.freeze({
            ...page,
            footnoteRect: Object.freeze({
              height: fnH,
              left: page.contentRect.left,
              top: page.height - metrics.margins.bottom - fnH,
              width: page.contentRect.width,
            }),
            footnotes: Object.freeze(pf),
          });
        });

  const markersByPageAndKind = new Map<string, string[]>();
  for (const m of flowSnapshot?.markers ?? []) {
    const mk = `${lookupPageOfBlock(m.blockKey)?.pageIndex ?? 0}:${m.kind}`;
    const list = markersByPageAndKind.get(mk) ?? [];
    list.push(m.value);
    markersByPageAndKind.set(mk, list);
  }

  return {
    introspector: Object.freeze({
      _blockEndPages: state.blockEndPages,
      _blockPages: state.blockPages,
      _keys: state.keys,
      _markersByPageAndKind: markersByPageAndKind,
      _pages: pages,
      _placedInsertionPages: state.placedInsertionPages,
      converged: true,
      getDisplayPageNumber: displayNum,
      getPageOfBlock: lookupPageOfBlock,
      getRunningMarker: (
        pageIndex: number,
        kind: string,
        policy: PageRunningMarkerPolicy = 'last'
      ) => {
        for (let p = pageIndex; p >= 0; p -= 1) {
          const list = markersByPageAndKind.get(`${p}:${kind}`);
          if (list?.length) {
            return policy === 'first' ? list[0] : (list.at(-1) ?? null);
          }
        }
        return null;
      },
      iterations,
      pageCount,
    }),
    snapshot: Object.freeze({
      converged: true,
      iterations,
      pageCount,
      pageGap: metrics.pageGap,
      pages: Object.freeze(pages.slice()),
      settled: true,
      settings,
    }),
  };
}
