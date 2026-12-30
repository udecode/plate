import { EPSILON } from './flow-types';

/** Measured or synthetic line box inside a splittable prose or code block. */
export interface FlowLineBox {
  readonly breakOffset: number;
  readonly height: number;
  readonly hyphenated?: boolean;
  readonly top: number;
}

/** Footnote cited by a block or a specific UTF-16 offset inside a block. */
export interface FlowSolverFootnote {
  readonly height: number;
  readonly id: string;
  readonly originOffset?: number;
}

/** Measured table row-group geometry for native multi-page table breaking inside `solvePages`. */
export interface FlowSolverTable {
  readonly firstGroupHeight: number;
  readonly firstRowOffset: number;
  readonly groupStartRow: readonly number[];
  readonly pinnedHeaderRowCount: number;
  readonly pinnedOpeningHeight: number;
  readonly rowCantSplit?: readonly boolean[];
  readonly rowHeights: readonly number[];
  readonly rowKeys: ReadonlyArray<string | null>;
}

/** Solved table row-gap and repeated header decision for one page crossing. */
export interface FlowTableRowBreakPlan {
  readonly gapHeight: number;
  readonly repeatHeaderCount: number;
  readonly rowKey: string;
}

/** Solved mid-row cell exclusion band when a tall non-cantSplit row overflows a page. */
export interface FlowTableCellSplitPlan {
  readonly cutLocalY: number;
  readonly pageIndex: number;
  readonly resumeLocalY: number;
  readonly rowKey: string;
}

/** Per-block input for the pure headless pagination flow solver. */
export interface FlowSolverBlock {
  readonly collapsedMarginTop?: number;
  readonly columnBreakBefore?: boolean;
  readonly columnSpan?: 'all' | 'none';
  readonly containerPadBottom?: number;
  readonly containerPadTop?: number;
  readonly footnotes?: readonly FlowSolverFootnote[];
  readonly height: number;
  readonly keepLinesTogether?: boolean;
  readonly keepWithNext?: boolean;
  readonly key: string;
  readonly lines?: readonly FlowLineBox[];
  readonly pageBreakAfter?: boolean;
  readonly pageBreakBefore?: boolean;
  readonly sectionIndex?: number;
  readonly splittable?: boolean;
  readonly syntheticLineHeight?: number;
  readonly table?: FlowSolverTable;
  readonly trailingPadding?: number;
  readonly widowControl?: boolean;
}

/** Per-section page and column geometry for the flow solver. */
export interface FlowSolverSection {
  readonly columnCount?: number;
  readonly columnGap?: number;
  readonly contentHeight: number;
  readonly contentLeft?: number;
  readonly contentTop?: number;
  readonly contentWidth: number;
  readonly pageGap: number;
  readonly pageHeight: number;
  readonly pageWidth: number;
}

/** Footnote budget constraints shared across pages. */
export interface FlowFootnoteBudget {
  readonly footnoteGapPx?: number;
  readonly footnoteSeparatorHeightPx?: number;
  readonly maxFootnoteAreaRatio?: number;
}

/** Exact intra-block page exclusion band and break metadata for one page crossing. */
export interface FlowLineBreakPlan {
  readonly advance: number;
  readonly cutY: number;
  readonly hyphen: boolean;
  readonly offset: number;
  readonly resumeY: number;
  readonly synthetic?: boolean;
  readonly targetPageIndex: number;
}

/** Placed footnote entry on a solved page. */
export interface FlowPlacedFootnote {
  readonly height: number;
  readonly id: string;
  readonly originBlockKey: string;
}

/** Placed block geometry in paged surface coordinates. */
export interface FlowBlockPlacement {
  readonly blockIndex: number;
  readonly cellSplits?: readonly FlowTableCellSplitPlan[];
  readonly columnIndex: number;
  readonly effectivePinnedHeaderRows?: number;
  readonly endPageIndex: number;
  readonly height: number;
  readonly key: string;
  readonly left: number;
  readonly lineBreaks: readonly FlowLineBreakPlan[];
  readonly pageIndex: number;
  readonly relaxedKeepLines?: boolean;
  readonly sectionIndex: number;
  readonly tableBreaks?: readonly FlowTableRowBreakPlan[];
  readonly top: number;
  readonly width: number;
}

/** Solved page output with placed blocks, footnotes, and content bounds. */
export interface FlowPagePlan {
  readonly blockIndices: readonly number[];
  readonly columnCount: number;
  readonly contentHeight: number;
  readonly contentLeft: number;
  readonly contentTop: number;
  readonly contentWidth: number;
  readonly footnoteHeight: number;
  readonly footnotes: readonly FlowPlacedFootnote[];
  readonly height: number;
  readonly index: number;
  readonly sectionIndex: number;
  readonly sectionPageIndex: number;
  readonly top: number;
  readonly width: number;
}

/** Clean page-start checkpoint enabling O(1) incremental resume and suffix reuse. */
export interface FlowCheckpoint {
  readonly blockIndex: number;
  readonly deferredFootnotes: readonly FlowPlacedFootnote[];
  readonly pageIndex: number;
  readonly pageTop: number;
  readonly reservedFootnoteCount: number;
  readonly sectionIndex: number;
  readonly sectionPageIndex: number;
}

/** Complete deterministic pagination flow solution. */
export interface FlowSolverResult {
  readonly checkpoints: readonly FlowCheckpoint[];
  readonly complete?: boolean;
  readonly pages: readonly FlowPagePlan[];
  readonly placedInsertionPages: ReadonlyMap<string, number>;
  readonly placements: readonly FlowBlockPlacement[];
  readonly reservedFootnoteIds: readonly string[];
  readonly solvedThroughBlockIndex?: number;
  readonly totalHeight: number;
}

/** Optional incremental resume and footnote budget parameters for `solvePages`. */
export interface SolvePagesOptions {
  readonly budget?: FlowFootnoteBudget;
  readonly dirtyEndBlockIndex?: number;
  readonly fromCheckpoint?: FlowCheckpoint;
  readonly previousResult?: FlowSolverResult;
  readonly stopAfterBlockIndex?: number;
}

const UNIFORM_GRID_CACHE = new Map<string, readonly FlowLineBox[]>();
const MAX_UNIFORM_GRID_CACHE = 512;

/** Returns a shared frozen uniform line grid for a block with even line pitch. */
export function createUniformLineGrid(
  height: number,
  lineHeight: number,
  padTop = 0,
  padBottom = 0
): readonly FlowLineBox[] {
  const lh = Math.max(8, lineHeight);
  const pt = Math.max(0, padTop);
  const pb = Math.max(0, padBottom);
  const bodyH = Math.max(0, height - pt - pb);
  const count = Math.max(1, Math.round(bodyH / lh));
  if (count <= 1) return [];
  const step = bodyH / count;
  const qStep = Math.round(step * 100) / 100;
  const qPt = Math.round(pt * 10) / 10;
  const cacheKey = `${count}:${qStep}:${qPt}`;
  const cached = UNIFORM_GRID_CACHE.get(cacheKey);
  if (cached) return cached;
  const lines: FlowLineBox[] = new Array(count);
  for (let idx = 0; idx < count; idx += 1) {
    lines[idx] = Object.freeze({
      breakOffset: -1,
      height: step,
      top: pt + idx * step,
    });
  }
  const frozen = Object.freeze(lines);
  if (UNIFORM_GRID_CACHE.size >= MAX_UNIFORM_GRID_CACHE) {
    UNIFORM_GRID_CACHE.clear();
  }
  UNIFORM_GRID_CACHE.set(cacheKey, frozen);
  return frozen;
}

const MAX_REPEATED_HEADER_SHARE = 0.5;

/** Computes row-span group start indices so `rowSpan > 1` groups break atomically. */
export function computeTableRowSpanGroups(
  rows: ReadonlyArray<ReadonlyArray<Readonly<{ rowSpan: number }>>>
): number[] {
  const n = rows.length;
  const maxEnd = new Array<number>(n);
  for (let r = 0; r < n; r += 1) {
    let end = r;
    for (const cell of rows[r] ?? []) {
      const span = cell?.rowSpan ?? 1;
      if (span > 1) end = Math.max(end, Math.min(n - 1, r + span - 1));
    }
    maxEnd[r] = end;
  }
  const groupStart = new Array<number>(n);
  let curStart = 0;
  let curEnd = -1;
  for (let r = 0; r < n; r += 1) {
    if (r > curEnd) {
      curStart = r;
      curEnd = maxEnd[r];
    } else if (maxEnd[r] > curEnd) curEnd = maxEnd[r];
    groupStart[r] = curStart;
  }
  return groupStart;
}

/** Monotonic multi-column balancer packing ordered heights into `columnCount` columns. */
export function balanceColumnBlocks(
  heights: readonly number[],
  columnCount: number,
  maxHeight: number,
  breakBeforeIndices?: ReadonlySet<number>
): {
  readonly balancedHeight: number;
  readonly columns: ReadonlyArray<readonly number[]>;
  readonly placedCount: number;
} {
  const cols = Math.max(1, Math.floor(columnCount));
  const emptyCols = () => Array.from({ length: cols }, (): number[] => []);
  if (heights.length === 0) {
    return { balancedHeight: 0, columns: emptyCols(), placedCount: 0 };
  }
  const norm = heights.map((h) => Math.max(0, h));
  const pack = (
    limit: number,
    allowPartial: boolean
  ): { cols: number[][]; placed: number } | null => {
    const out = emptyCols();
    let c = 0;
    let used = 0;
    let placed = 0;
    for (let i = 0; i < norm.length; i += 1) {
      const h = norm[i];
      if (
        (i > 0 && breakBeforeIndices?.has(i)) ||
        (used > 0 && used + h > limit + EPSILON)
      ) {
        c += 1;
        used = 0;
        if (c >= cols) return allowPartial ? { cols: out, placed } : null;
      }
      if (used === 0 && h > limit + EPSILON && placed > 0 && !allowPartial) {
        return null;
      }
      out[c].push(i);
      used += h;
      placed += 1;
    }
    return { cols: out, placed };
  };
  const maxColH = (groups: number[][]) =>
    groups.reduce(
      (m, g) =>
        Math.max(
          m,
          g.reduce((s, idx) => s + norm[idx], 0)
        ),
      0
    );
  const fullFit = pack(maxHeight, false);
  if (cols === 1 || !fullFit) {
    const partial = fullFit ??
      pack(maxHeight, true) ?? { cols: emptyCols(), placed: 0 };
    return {
      balancedHeight: Math.min(maxHeight, maxColH(partial.cols)),
      columns: partial.cols,
      placedCount: partial.placed,
    };
  }
  const totalH = norm.reduce((s, h) => s + h, 0);
  let lo = Math.max(Math.max(...norm), totalH / cols);
  let hi = Math.max(lo, Math.min(maxHeight, totalH));
  let bestCols = fullFit.cols;
  let bestH = hi;
  for (let step = 0; step < 16 && hi - lo > 0.5; step += 1) {
    const mid = (lo + hi) / 2;
    const cand = pack(mid, false);
    if (cand) {
      bestCols = cand.cols;
      bestH = mid;
      hi = mid;
    } else lo = mid;
  }
  return {
    balancedHeight: Math.min(bestH, maxColH(bestCols)),
    columns: bestCols,
    placedCount: norm.length,
  };
}

/** Normalized vertical spacing budget for footnote areas during pagination. */
export interface NormalizedBudget {
  readonly gapPx: number;
  readonly maxRatio: number;
  readonly sepPx: number;
}
/** Normalizes optional pagination footnote spacing into clamped pixel bounds. */
export const normalizeBudget = (b?: FlowFootnoteBudget): NormalizedBudget => ({
  gapPx: Math.max(0, b?.footnoteGapPx ?? 4),
  maxRatio: Math.min(0.85, Math.max(0.15, b?.maxFootnoteAreaRatio ?? 0.65)),
  sepPx: Math.max(0, b?.footnoteSeparatorHeightPx ?? 16),
});

/** Computes total vertical height required to place `notes` on a page. */
export function fnCostFor(
  existingCount: number,
  notes: readonly FlowSolverFootnote[],
  budget: NormalizedBudget
): number {
  let total = 0;
  for (let k = 0; k < notes.length; k += 1) {
    total +=
      (existingCount + k === 0 ? budget.sepPx : budget.gapPx) +
      Math.max(0, notes[k].height);
  }
  return total;
}

/** Saved pagination solver state for backtracking sticky keep-with-next chains. */
export interface StickySnapshot {
  readonly blockIndex: number;
  readonly deferredSnap: FlowPlacedFootnote[];
  readonly fnUsed: number;
  readonly pageBlockIndices: number[];
  readonly pageFns: FlowPlacedFootnote[];
  readonly placementsLen: number;
  readonly reservedCount: number;
  readonly used: number;
}
/** Contiguous slice of measured text lines placed on one paginated page. */
export interface LineChunk {
  readonly endLineExclusive: number;
  readonly height: number;
  readonly notes: readonly FlowSolverFootnote[];
  readonly startLine: number;
}

/** Splits a multi-line block's measured lines across pages respecting widow/orphan and footnote budgets. */
export function placeLinesAcrossPages(
  block: FlowSolverBlock,
  blockNotes: readonly FlowSolverFootnote[],
  budget: NormalizedBudget,
  contentHeight: number,
  fnCap: number,
  initialFnCount: number,
  initialFnUsed: number,
  initialPageHasContent: boolean,
  initialRemBody: number,
  lines: readonly FlowLineBox[],
  widowControl: boolean
): {
  readonly chunks: readonly LineChunk[];
  readonly fitsOpeningPage: boolean;
} {
  const totalLines = lines.length;
  const padTop = Math.max(0, block.containerPadTop ?? 0);
  const padBottom = Math.max(0, block.containerPadBottom ?? 0);

  const hasSyntheticOffsets = lines.some((l) => l.breakOffset < 0);
  const notesInRange = (s: number, e: number): FlowSolverFootnote[] => {
    if (blockNotes.length === 0) return [];
    if (hasSyntheticOffsets) {
      return s === 0 ? [...blockNotes] : [];
    }
    const lo = s === 0 ? -Infinity : lines[s].breakOffset;
    const hi = e >= totalLines ? Infinity : lines[e].breakOffset;
    return blockNotes.filter((fn) => {
      const o = fn.originOffset ?? 0;
      return o >= lo && o < hi;
    });
  };
  const spanH = (s: number, e: number) =>
    Math.max(0, lines[e - 1].top + lines[e - 1].height - lines[s].top) +
    (s === 0 ? padTop : 0) +
    (e === totalLines ? padBottom : 0);

  const fitSlice = (
    start: number,
    remBody: number,
    fnCount: number,
    fnUsed: number,
    fresh: boolean
  ): LineChunk | null => {
    const remaining = totalLines - start;
    if (remaining <= 0) return null;
    let maxEnd = start;
    for (let end = start + 1; end <= totalLines; end += 1) {
      const sliceNotes = notesInRange(start, end);
      const fc = fnCostFor(fnCount, sliceNotes, budget);
      if (
        spanH(start, end) + fc <= remBody + EPSILON &&
        (sliceNotes.length === 0 ||
          fnUsed + fc <= fnCap + EPSILON ||
          fnCount === 0)
      ) {
        maxEnd = end;
      } else break;
    }
    let placed = maxEnd - start;
    if (placed === 0) {
      if (!fresh) return null;
      placed = 1;
    }
    if (widowControl) {
      if (
        !fresh &&
        start === 0 &&
        ((totalLines <= 3 &&
          placed < totalLines &&
          spanH(0, totalLines) <= contentHeight + EPSILON) ||
          (totalLines >= 4 &&
            placed < 2 &&
            spanH(0, 2) <= contentHeight + EPSILON))
      ) {
        return null;
      }
      if (placed < remaining && remaining - placed === 1) {
        if (placed >= 3 || (start > 0 && placed >= 2)) placed -= 1;
        else if (
          !fresh &&
          remaining <= 3 &&
          spanH(start, totalLines) <= contentHeight + EPSILON
        ) {
          return null;
        }
      }
    }
    const end = start + placed;
    return {
      endLineExclusive: end,
      height: spanH(start, end),
      notes: notesInRange(start, end),
      startLine: start,
    };
  };

  const opening = fitSlice(
    0,
    initialRemBody,
    initialFnCount,
    initialFnUsed,
    !initialPageHasContent
  );
  if (!opening) return { chunks: [], fitsOpeningPage: false };
  const chunks: LineChunk[] = [opening];
  let cursor = opening.endLineExclusive;
  for (
    let guard = 0;
    cursor < totalLines && guard < totalLines + 4;
    guard += 1
  ) {
    const next = fitSlice(cursor, contentHeight, 0, 0, true);
    if (!next) break;
    chunks.push(next);
    cursor = next.endLineExclusive;
  }
  return { chunks, fitsOpeningPage: true };
}

/** Splits a table's rows across pages while honoring pinned headers and row split rules. */
export function placeTableRowsAcrossPages(
  table: FlowSolverTable,
  blockAbsTop: number,
  basePageIndex: number,
  basePageTop: number,
  contentTop: number,
  contentHeight: number,
  openingBodyBottom: number,
  pageStride: number
): Readonly<{
  addedHeight: number;
  cellSplits: readonly FlowTableCellSplitPlan[];
  effectivePinnedHeaderRows: number;
  extraPages: number;
  tableBreaks: readonly FlowTableRowBreakPlan[];
}> {
  const {
    groupStartRow,
    pinnedHeaderRowCount,
    rowCantSplit,
    rowHeights,
    rowKeys,
  } = table;
  const rowCount = rowHeights.length;
  let effectivePinned = 0;
  let repHeaderH = 0;
  if (pinnedHeaderRowCount > 0 && rowCount > 1 && contentHeight > 0) {
    let cand = Math.min(Math.floor(pinnedHeaderRowCount), rowCount - 1);
    if (cand < rowCount && (groupStartRow[cand] ?? cand) < cand) {
      cand = groupStartRow[cand] ?? 0;
    }
    if (cand > 0) {
      let hh = 0;
      for (let r = 0; r < cand; r += 1) hh += Math.max(0, rowHeights[r] ?? 0);
      if (hh > 0 && hh <= contentHeight * MAX_REPEATED_HEADER_SHARE + EPSILON) {
        effectivePinned = cand;
        repHeaderH = hh;
      }
    }
  }

  const pageStart = (p: number) =>
    basePageTop + (p - basePageIndex) * pageStride + contentTop;
  const pageEnd = (p: number) =>
    p === basePageIndex ? openingBodyBottom : pageStart(p) + contentHeight;
  const firstRowTop = blockAbsTop + table.firstRowOffset;
  let curPage =
    basePageIndex +
    Math.max(
      0,
      Math.floor(Math.max(0, firstRowTop - basePageTop) / pageStride)
    );
  let cursorY = firstRowTop;
  let addedHeight = 0;
  let pageHasRepHeader = false;
  const rowStartY = new Array<number>(rowCount);
  const seenKeys = new Set<string>();
  const tableBreaks: FlowTableRowBreakPlan[] = [];
  const cellSplits: FlowTableCellSplitPlan[] = [];

  const advancePages = () => {
    while (cursorY > pageEnd(curPage) + EPSILON) {
      const prevEnd = pageEnd(curPage);
      curPage += 1;
      pageHasRepHeader = false;
      if (pageEnd(curPage) <= prevEnd + EPSILON) break;
    }
  };
  const emitBreak = (
    rowIdx: number,
    endRow: number,
    targetTop: number,
    fromTop: number
  ): boolean => {
    const key = rowKeys[rowIdx];
    const gapHeight = Math.max(0, Math.round(targetTop - fromTop));
    if (!key || gapHeight <= 0 || seenKeys.has(key)) return false;
    const repeatHeaderCount =
      effectivePinned > 0 && rowIdx >= effectivePinned ? effectivePinned : 0;
    const reserve = repeatHeaderCount > 0 ? repHeaderH : 0;
    seenKeys.add(key);
    tableBreaks.push({ gapHeight, repeatHeaderCount, rowKey: key });
    addedHeight += gapHeight + reserve;
    let off = 0;
    for (let k = rowIdx; k <= endRow; k += 1) {
      rowStartY[k] = targetTop + reserve + off;
      off += Math.max(0, rowHeights[k] ?? 0);
    }
    cursorY = targetTop + reserve + off;
    pageHasRepHeader = repeatHeaderCount > 0;
    advancePages();
    return true;
  };

  for (let r = 0; r < rowCount; r += 1) {
    rowStartY[r] = cursorY;
    const rowH = Math.max(0, rowHeights[r] ?? 0);
    const startOfPage = pageStart(curPage);
    if (
      r > 0 &&
      cursorY < startOfPage - EPSILON &&
      (groupStartRow[r] ?? r) === r &&
      emitBreak(r, r, startOfPage, cursorY)
    ) {
      continue;
    }
    const isSpanGroup =
      (groupStartRow[r] ?? r) !== r ||
      (r + 1 < rowCount && (groupStartRow[r + 1] ?? r + 1) === r);
    const canSplitThisRow = !isSpanGroup && !rowCantSplit?.[r];
    if (r > 0 && cursorY + rowH > pageEnd(curPage) + EPSILON) {
      const brIdx = groupStartRow[r] ?? r;
      const brTop = brIdx === r ? cursorY : (rowStartY[brIdx] ?? cursorY);
      const bodyOrigin =
        (curPage === basePageIndex ? firstRowTop : startOfPage) +
        (pageHasRepHeader || (curPage === basePageIndex && effectivePinned > 0)
          ? repHeaderH
          : 0);
      const fitsFresh =
        rowH <= Math.max(1, contentHeight - repHeaderH) + EPSILON;
      if (
        (fitsFresh || !canSplitThisRow) &&
        brIdx > 0 &&
        (brTop > bodyOrigin + EPSILON ||
          (fitsFresh && curPage === basePageIndex))
      ) {
        const nextTop = pageStart(curPage + 1);
        const key = rowKeys[brIdx];
        if (key && !seenKeys.has(key) && Math.round(nextTop - brTop) > 0) {
          curPage += 1;
          if (emitBreak(brIdx, r, nextTop, brTop)) continue;
        }
      }
    }
    if (canSplitThisRow && cursorY + rowH > pageEnd(curPage) + EPSILON) {
      const rowKey = rowKeys[r];
      let remaining = rowH;
      let localOffset = 0;
      const maxSplitHops = 32;
      let hops = 0;
      if (rowKey) {
        while (
          remaining > EPSILON &&
          cursorY + remaining > pageEnd(curPage) + EPSILON &&
          hops < maxSplitHops
        ) {
          const avail = pageEnd(curPage) - cursorY;
          if (avail < 24 && localOffset === 0) {
            const nextTop = pageStart(curPage + 1);
            if (
              r > 0 &&
              Math.round(nextTop - cursorY) > 0 &&
              !seenKeys.has(rowKey)
            ) {
              curPage += 1;
              const rep =
                effectivePinned > 0 && r >= effectivePinned
                  ? effectivePinned
                  : 0;
              const reserve = rep > 0 ? repHeaderH : 0;
              seenKeys.add(rowKey);
              const gapH = Math.round(nextTop - cursorY);
              tableBreaks.push({
                gapHeight: gapH,
                repeatHeaderCount: rep,
                rowKey,
              });
              addedHeight += gapH + reserve;
              cursorY = nextTop + reserve;
              rowStartY[r] = cursorY;
              pageHasRepHeader = rep > 0;
              hops += 1;
              continue;
            }
            break;
          }
          const keep = Math.max(24, Math.min(remaining, Math.floor(avail)));
          const nextPageTop = pageStart(curPage + 1);
          const cutLocalY = localOffset + keep;
          const jump = Math.max(0, nextPageTop - (cursorY + keep));
          const resumeLocalY = cutLocalY + jump;
          cellSplits.push({
            cutLocalY,
            pageIndex: curPage + 1,
            resumeLocalY,
            rowKey,
          });
          addedHeight += jump;
          localOffset = resumeLocalY;
          remaining -= keep;
          cursorY = nextPageTop;
          curPage += 1;
          pageHasRepHeader = false;
          hops += 1;
        }
      }
      cursorY += remaining;
      advancePages();
      continue;
    }
    cursorY += rowH;
    advancePages();
  }
  return {
    addedHeight,
    cellSplits,
    effectivePinnedHeaderRows: effectivePinned,
    extraPages: Math.max(0, curPage - basePageIndex),
    tableBreaks,
  };
}
