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
  if (heights.length === 0) {
    return {
      balancedHeight: 0,
      columns: Array.from({ length: cols }, () => []),
      placedCount: 0,
    };
  }
  const norm = heights.map((h) => Math.max(0, h));
  if (cols === 1) {
    const out: number[] = [];
    let used = 0;
    for (let i = 0; i < norm.length; i += 1) {
      if (
        i > 0 &&
        (breakBeforeIndices?.has(i) || used + norm[i] > maxHeight + EPSILON)
      ) {
        break;
      }
      out.push(i);
      used += norm[i];
    }
    return {
      balancedHeight: Math.min(maxHeight, used),
      columns: [out],
      placedCount: out.length,
    };
  }

  const pack = (
    limit: number,
    allowPartial: boolean
  ): { cols: number[][]; placed: number } | null => {
    const out: number[][] = Array.from({ length: cols }, () => []);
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
  if (!fullFit) {
    const partial = pack(maxHeight, true) ?? {
      cols: Array.from({ length: cols }, () => []),
      placed: 0,
    };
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

interface NormalizedBudget {
  readonly gapPx: number;
  readonly maxRatio: number;
  readonly sepPx: number;
}
const normalizeBudget = (b?: FlowFootnoteBudget): NormalizedBudget => ({
  gapPx: Math.max(0, b?.footnoteGapPx ?? 4),
  maxRatio: Math.min(0.85, Math.max(0.15, b?.maxFootnoteAreaRatio ?? 0.65)),
  sepPx: Math.max(0, b?.footnoteSeparatorHeightPx ?? 16),
});

function fnCostFor(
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

interface StickySnapshot {
  readonly blockIndex: number;
  readonly deferredSnap: FlowPlacedFootnote[];
  readonly fnUsed: number;
  readonly pageBlockIndices: number[];
  readonly pageFns: FlowPlacedFootnote[];
  readonly placementsLen: number;
  readonly reservedCount: number;
  readonly used: number;
}
interface LineChunk {
  readonly endLineExclusive: number;
  readonly height: number;
  readonly notes: readonly FlowSolverFootnote[];
  readonly startLine: number;
}

function placeLinesAcrossPages(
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
        start === 0 &&
        totalLines <= 3 &&
        placed < totalLines &&
        !fresh &&
        spanH(0, totalLines) <= contentHeight + EPSILON
      ) {
        return null;
      }
      if (
        start === 0 &&
        totalLines >= 4 &&
        placed < 2 &&
        !fresh &&
        spanH(0, 2) <= contentHeight + EPSILON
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

function placeTableRowsAcrossPages(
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

function checkpointsMatch(
  a: FlowCheckpoint,
  b: FlowCheckpoint,
  curReserved: readonly string[],
  prevReserved: readonly string[]
): boolean {
  if (
    a.blockIndex !== b.blockIndex ||
    a.sectionIndex !== b.sectionIndex ||
    a.deferredFootnotes.length !== b.deferredFootnotes.length ||
    a.reservedFootnoteCount !== b.reservedFootnoteCount
  ) {
    return false;
  }
  for (let k = 0; k < a.deferredFootnotes.length; k += 1) {
    const af = a.deferredFootnotes[k];
    const bf = b.deferredFootnotes[k];
    if (
      af.id !== bf.id ||
      af.originBlockKey !== bf.originBlockKey ||
      Math.abs(af.height - bf.height) > EPSILON
    ) {
      return false;
    }
  }
  for (let k = 0; k < a.reservedFootnoteCount; k += 1) {
    if (curReserved[k] !== prevReserved[k]) return false;
  }
  return true;
}

/** Pure headless pagination flow solver (blocks, prose line splits, tables, footnotes, columns, sections, checkpoint resume). */
export function solvePages(
  blocks: readonly FlowSolverBlock[],
  sections: readonly FlowSolverSection[],
  options?: SolvePagesOptions
): FlowSolverResult {
  if (sections.length === 0) {
    throw new Error('solvePages requires at least one section');
  }

  const budget = normalizeBudget(options?.budget);
  const cp = options?.fromCheckpoint;
  const prevResult = options?.previousResult;
  const dirtyEnd = options?.dirtyEndBlockIndex;
  const stopAfter = options?.stopAfterBlockIndex;

  const pages: FlowPagePlan[] =
    cp && prevResult ? prevResult.pages.slice(0, cp.pageIndex) : [];
  const checkpoints: FlowCheckpoint[] =
    cp && prevResult
      ? prevResult.checkpoints.filter((c) => c.pageIndex < cp.pageIndex)
      : [];
  const placements: FlowBlockPlacement[] =
    cp && prevResult
      ? prevResult.placements.filter((p) => p.blockIndex < cp.blockIndex)
      : [];

  const prevCpByBlock = new Map<number, FlowCheckpoint>();
  if (cp && prevResult) {
    for (const c of prevResult.checkpoints) {
      if (c.pageIndex > cp.pageIndex && !prevCpByBlock.has(c.blockIndex)) {
        prevCpByBlock.set(c.blockIndex, c);
      }
    }
  }

  let i = cp ? cp.blockIndex : 0;
  let deferredFns: FlowPlacedFootnote[] = cp
    ? cp.deferredFootnotes.slice()
    : [];
  const prevReservedIds = prevResult?.reservedFootnoteIds ?? [];
  const reservedList: string[] =
    cp && prevResult ? prevReservedIds.slice(0, cp.reservedFootnoteCount) : [];
  const reservedIds = new Set<string>(reservedList);
  const reserveFootnoteId = (id: string) => {
    if (reservedIds.has(id)) return;
    reservedIds.add(id);
    reservedList.push(id);
  };
  const placedInsertionPages = new Map<string, number>();
  for (const p of pages) {
    for (const fn of p.footnotes) placedInsertionPages.set(fn.id, p.index);
  }

  let activeSectionIndex = cp
    ? cp.sectionIndex
    : (blocks[0]?.sectionIndex ?? 0);
  let sectionPageIndex = cp ? cp.sectionPageIndex : 0;
  let nextPageTop = cp ? cp.pageTop : 0;
  let pendingTail: {
    readonly blockIndex: number;
    readonly fnUsed: number;
    readonly pageFns: FlowPlacedFootnote[];
    readonly used: number;
  } | null = null;

  const getSection = (idx: number) =>
    sections[Math.min(Math.max(0, idx), sections.length - 1)];

  const appendFootnotes = (
    target: FlowPlacedFootnote[],
    startUsed: number,
    notes: readonly FlowSolverFootnote[],
    originKey: string,
    pageIdx: number,
    cap: number,
    allowDefer: boolean
  ): number => {
    let cur = startUsed;
    for (const fn of notes) {
      if (reservedIds.has(fn.id)) continue;
      const overhead = target.length === 0 ? budget.sepPx : budget.gapPx;
      const h = Math.max(0, fn.height);
      if (
        !allowDefer ||
        cur + overhead + h <= cap + EPSILON ||
        target.length === 0
      ) {
        cur += overhead + h;
        target.push({ height: h, id: fn.id, originBlockKey: originKey });
        placedInsertionPages.set(fn.id, pageIdx);
      } else {
        deferredFns.push({ height: h, id: fn.id, originBlockKey: originKey });
      }
      reserveFootnoteId(fn.id);
    }
    return cur;
  };

  const emitPage = (
    sec: FlowSolverSection,
    colCount: number,
    blockIndices: readonly number[],
    footnotes: readonly FlowPlacedFootnote[],
    footnoteHeight: number
  ) => {
    const idx = pages.length;
    const top = nextPageTop;
    pages.push({
      blockIndices,
      columnCount: colCount,
      contentHeight: Math.max(1, sec.contentHeight),
      contentLeft: sec.contentLeft ?? 0,
      contentTop: sec.contentTop ?? 0,
      contentWidth: Math.max(1, sec.contentWidth),
      footnoteHeight,
      footnotes,
      height: sec.pageHeight,
      index: idx,
      sectionIndex: activeSectionIndex,
      sectionPageIndex,
      top,
      width: sec.pageWidth,
    });
    nextPageTop = top + sec.pageHeight + sec.pageGap;
    sectionPageIndex += 1;
  };

  const maxGuardSteps = Math.max(
    64,
    (blocks.length + deferredFns.length) * 6 + 64
  );
  let reusedSuffix = false;
  let reusedComplete = true;
  let reusedSolvedThrough = blocks.length - 1;
  const prevCanCover = Boolean(
    prevResult &&
    (prevResult.complete !== false ||
      (stopAfter !== undefined &&
        prevResult.solvedThroughBlockIndex !== undefined &&
        stopAfter <= prevResult.solvedThroughBlockIndex))
  );
  for (
    let steps = 0;
    i < blocks.length || deferredFns.length > 0 || pendingTail !== null;
    steps += 1
  ) {
    if (steps >= maxGuardSteps) {
      throw new Error(
        `solvePages exceeded max guard steps (${maxGuardSteps}) at block ${i}`
      );
    }
    if (
      stopAfter !== undefined &&
      i > stopAfter &&
      pendingTail === null &&
      deferredFns.length === 0
    ) {
      break;
    }
    if (!pendingTail && i < blocks.length) {
      const nextSec = blocks[i].sectionIndex ?? 0;
      if (nextSec !== activeSectionIndex) {
        activeSectionIndex = nextSec;
        sectionPageIndex = 0;
      }
    }

    const sec = getSection(activeSectionIndex);
    const pageIndex = pages.length;
    const pageTop = nextPageTop;
    const contentTop = sec.contentTop ?? 0;
    const contentLeft = sec.contentLeft ?? 0;
    const contentHeight = Math.max(1, sec.contentHeight);
    const contentWidth = Math.max(1, sec.contentWidth);
    const columnCount = Math.max(1, Math.floor(sec.columnCount ?? 1));
    const columnGap = Math.max(0, sec.columnGap ?? 24);
    const fnCap = Math.floor(contentHeight * budget.maxRatio);

    if (!pendingTail) {
      const currentCp: FlowCheckpoint = {
        blockIndex: i,
        deferredFootnotes: deferredFns.slice(),
        pageIndex,
        pageTop,
        reservedFootnoteCount: reservedList.length,
        sectionIndex: activeSectionIndex,
        sectionPageIndex,
      };
      if (
        cp &&
        prevResult &&
        prevCanCover &&
        dirtyEnd !== undefined &&
        i > dirtyEnd &&
        pageIndex > cp.pageIndex
      ) {
        const matched = prevCpByBlock.get(i);
        if (
          matched &&
          checkpointsMatch(currentCp, matched, reservedList, prevReservedIds)
        ) {
          const pDelta = pageIndex - matched.pageIndex;
          const yDelta = pageTop - matched.pageTop;
          const sDelta = sectionPageIndex - matched.sectionPageIndex;
          const zeroShift = pDelta === 0 && yDelta === 0 && sDelta === 0;
          for (
            let k = matched.reservedFootnoteCount;
            k < prevReservedIds.length;
            k += 1
          ) {
            reserveFootnoteId(prevReservedIds[k]);
          }
          for (const oc of prevResult.checkpoints) {
            if (oc.pageIndex >= matched.pageIndex) {
              checkpoints.push(
                zeroShift
                  ? oc
                  : {
                      ...oc,
                      pageIndex: oc.pageIndex + pDelta,
                      pageTop: oc.pageTop + yDelta,
                      sectionPageIndex:
                        oc.sectionIndex === matched.sectionIndex
                          ? oc.sectionPageIndex + sDelta
                          : oc.sectionPageIndex,
                    }
              );
            }
          }
          for (let p = matched.pageIndex; p < prevResult.pages.length; p += 1) {
            const op = prevResult.pages[p];
            pages.push(
              zeroShift
                ? op
                : {
                    ...op,
                    index: op.index + pDelta,
                    sectionPageIndex:
                      op.sectionIndex === matched.sectionIndex
                        ? op.sectionPageIndex + sDelta
                        : op.sectionPageIndex,
                    top: op.top + yDelta,
                  }
            );
          }
          for (const opl of prevResult.placements) {
            if (opl.blockIndex < matched.blockIndex) continue;
            const pp = placedInsertionPages.get(opl.key);
            if (opl.height === 0 && pp !== undefined) {
              placements.push({
                ...opl,
                endPageIndex: pp,
                pageIndex: pp,
                top: pages[pp]?.top ?? opl.top,
              });
            } else if (zeroShift) {
              placements.push(opl);
            } else {
              placements.push({
                ...opl,
                ...(opl.cellSplits?.length
                  ? {
                      cellSplits: opl.cellSplits.map((cs) => ({
                        ...cs,
                        pageIndex: cs.pageIndex + pDelta,
                      })),
                    }
                  : {}),
                endPageIndex: opl.endPageIndex + pDelta,
                lineBreaks: opl.lineBreaks.length
                  ? opl.lineBreaks.map((lb) => ({
                      ...lb,
                      targetPageIndex: lb.targetPageIndex + pDelta,
                    }))
                  : opl.lineBreaks,
                pageIndex: opl.pageIndex + pDelta,
                top: opl.top + yDelta,
              });
            }
          }
          reusedSuffix = true;
          reusedComplete = prevResult.complete !== false;
          reusedSolvedThrough =
            prevResult.solvedThroughBlockIndex ?? blocks.length - 1;
          break;
        }
      }
      checkpoints.push(currentCp);
    }

    let used: number = pendingTail?.used ?? 0;
    let fnUsed: number = pendingTail?.fnUsed ?? 0;
    let pageBlockIndices: number[] = pendingTail
      ? [pendingTail.blockIndex]
      : [];
    let pageFns: FlowPlacedFootnote[] = pendingTail ? pendingTail.pageFns : [];
    pendingTail = null;
    let stickySnap: StickySnapshot | null = null;
    let stickable = true;

    const remainingDeferred: FlowPlacedFootnote[] = [];
    for (const df of deferredFns) {
      const cost =
        (pageFns.length === 0 ? budget.sepPx : budget.gapPx) +
        Math.max(0, df.height);
      if (fnUsed + cost <= fnCap + EPSILON || pageFns.length === 0) {
        fnUsed += cost;
        pageFns.push(df);
        placedInsertionPages.set(df.id, pageIndex);
      } else remainingDeferred.push(df);
    }
    deferredFns = remainingDeferred;

    let pageHasRegionContent = fnUsed > 0 || pageBlockIndices.length > 0;
    let pageHasBody = pageBlockIndices.length > 0;

    if (columnCount > 1 && i < blocks.length) {
      const colW = (contentWidth - (columnCount - 1) * columnGap) / columnCount;
      let bandTop = used;
      while (i < blocks.length) {
        const b = blocks[i];
        if (reservedIds.has(b.key)) {
          const pp = placedInsertionPages.get(b.key) ?? pageIndex;
          placements.push({
            blockIndex: i,
            columnIndex: 0,
            endPageIndex: pp,
            height: 0,
            key: b.key,
            left: contentLeft,
            lineBreaks: [],
            pageIndex: pp,
            sectionIndex: activeSectionIndex,
            top: pages[pp]?.top ?? pageTop,
            width: contentWidth,
          });
          i += 1;
          continue;
        }
        if (
          (b.sectionIndex ?? 0) !== activeSectionIndex ||
          (b.pageBreakBefore && pageHasBody)
        ) {
          break;
        }
        if (b.columnSpan === 'all') {
          const h = Math.max(0, b.height);
          const sn = (b.footnotes ?? []).filter(
            (fn) => !reservedIds.has(fn.id)
          );
          const sc = fnCostFor(pageFns.length, sn, budget);
          if (
            (bandTop + h + sc > Math.max(1, contentHeight - fnUsed) + EPSILON ||
              (sc > 0 && fnUsed + sc > fnCap + EPSILON)) &&
            pageHasBody
          ) {
            break;
          }
          fnUsed = appendFootnotes(
            pageFns,
            fnUsed,
            sn,
            b.key,
            pageIndex,
            fnCap,
            true
          );
          placements.push({
            blockIndex: i,
            columnIndex: 0,
            endPageIndex: pageIndex,
            height: h,
            key: b.key,
            left: contentLeft,
            lineBreaks: [],
            pageIndex,
            sectionIndex: activeSectionIndex,
            top: pageTop + contentTop + bandTop,
            width: contentWidth,
          });
          pageBlockIndices.push(i);
          bandTop += h;
          pageHasBody = true;
          pageHasRegionContent = true;
          i += 1;
          if (b.pageBreakAfter) break;
          continue;
        }
        const runIndices: number[] = [];
        const runSkippedDefs: number[] = [];
        const runH: number[] = [];
        const breakIdxs = new Set<number>();
        const runReserved = new Set<string>();
        let runNoteCost = 0;
        let runNoteCount = pageFns.length;
        let overflowed = false;
        while (i < blocks.length) {
          const cur = blocks[i];
          if (reservedIds.has(cur.key) || runReserved.has(cur.key)) {
            runSkippedDefs.push(i);
            i += 1;
            continue;
          }
          if (
            (cur.sectionIndex ?? 0) !== activeSectionIndex ||
            cur.columnSpan === 'all'
          ) {
            break;
          }
          if (cur.pageBreakBefore && (pageHasBody || runH.length > 0)) {
            overflowed = true;
            break;
          }
          const curH = Math.max(0, cur.height);
          const cn = (cur.footnotes ?? []).filter(
            (fn) => !reservedIds.has(fn.id) && !runReserved.has(fn.id)
          );
          const cc = fnCostFor(runNoteCount, cn, budget);
          const avail = Math.max(
            0,
            contentHeight - (fnUsed + runNoteCost + cc) - bandTop
          );
          const nextH = [...runH, curH];
          const nextB = new Set(breakIdxs);
          if (cur.columnBreakBefore && runH.length > 0) nextB.add(runH.length);
          const trial = balanceColumnBlocks(
            nextH,
            columnCount,
            Math.max(1, avail),
            nextB
          );
          const fitsNotes =
            fnUsed + runNoteCost + cc <= fnCap + EPSILON ||
            (pageFns.length === 0 && runNoteCount === 0);
          if (
            (nextH.some((h) => h > avail + EPSILON) ||
              trial.placedCount < nextH.length ||
              !fitsNotes) &&
            (pageHasBody || runH.length > 0)
          ) {
            overflowed = true;
            break;
          }
          runIndices.push(i);
          runH.push(curH);
          for (const fn of cn) runReserved.add(fn.id);
          if (cur.columnBreakBefore && runH.length > 1) {
            breakIdxs.add(runH.length - 1);
          }
          runNoteCost += cc;
          runNoteCount += cn.length;
          i += 1;
          if (cur.pageBreakAfter) {
            overflowed = true;
            break;
          }
        }
        if (runIndices.length === 0 && runSkippedDefs.length === 0) break;
        for (const runIdx of runIndices) {
          const rb = blocks[runIdx];
          fnUsed = appendFootnotes(
            pageFns,
            fnUsed,
            rb.footnotes ?? [],
            rb.key,
            pageIndex,
            fnCap,
            true
          );
        }
        const runPlacementStart = placements.length;
        for (const defIdx of runSkippedDefs) {
          const defBlock = blocks[defIdx];
          const p = placedInsertionPages.get(defBlock.key) ?? pageIndex;
          placements.push({
            blockIndex: defIdx,
            columnIndex: 0,
            endPageIndex: p,
            height: 0,
            key: defBlock.key,
            left: contentLeft,
            lineBreaks: [],
            pageIndex: p,
            sectionIndex: activeSectionIndex,
            top: pages[p]?.top ?? pageTop,
            width: contentWidth,
          });
        }
        if (runH.length === 0) continue;
        const bal = balanceColumnBlocks(
          runH,
          columnCount,
          Math.max(1, contentHeight - fnUsed - bandTop),
          breakIdxs
        );
        for (let c = 0; c < bal.columns.length; c += 1) {
          let colY = bandTop;
          for (const rel of bal.columns[c]) {
            const abs = runIndices[rel];
            const h = Math.max(0, blocks[abs].height);
            placements.push({
              blockIndex: abs,
              columnIndex: c,
              endPageIndex: pageIndex,
              height: h,
              key: blocks[abs].key,
              left: contentLeft + c * (colW + columnGap),
              lineBreaks: [],
              pageIndex,
              sectionIndex: activeSectionIndex,
              top: pageTop + contentTop + colY,
              width: colW,
            });
            pageBlockIndices.push(abs);
            colY += h;
          }
        }
        if (placements.length - runPlacementStart > 1) {
          const tail = placements.slice(runPlacementStart);
          tail.sort((x, y) => x.blockIndex - y.blockIndex);
          for (let t = 0; t < tail.length; t += 1) {
            placements[runPlacementStart + t] = tail[t];
          }
        }
        bandTop += bal.balancedHeight;
        pageHasBody = true;
        pageHasRegionContent = true;
        if (bal.placedCount < runH.length) {
          i = runIndices[bal.placedCount] ?? i;
          break;
        }
        if (
          overflowed ||
          blocks[i - 1]?.pageBreakAfter ||
          bandTop >= contentHeight - fnUsed - EPSILON
        ) {
          break;
        }
      }
      emitPage(sec, columnCount, pageBlockIndices, pageFns, fnUsed);
      continue;
    }

    let splitProducedContinuation = false;
    while (i < blocks.length) {
      const b = blocks[i];
      if ((b.sectionIndex ?? 0) !== activeSectionIndex) break;
      if (reservedIds.has(b.key)) {
        const pp = placedInsertionPages.get(b.key) ?? pageIndex;
        placements.push({
          blockIndex: i,
          columnIndex: 0,
          endPageIndex: pp,
          height: 0,
          key: b.key,
          left: contentLeft,
          lineBreaks: [],
          pageIndex: pp,
          sectionIndex: activeSectionIndex,
          top: pages[pp]?.top ?? pageTop,
          width: contentWidth,
        });
        i += 1;
        continue;
      }
      if (b.pageBreakBefore && pageHasBody) break;

      const marginTop = pageHasBody
        ? Math.max(0, b.collapsedMarginTop ?? 0)
        : 0;
      const height = Math.max(0, b.height);
      const bodyLimit = contentHeight - fnUsed;
      const keepLines = Boolean(b.keepLinesTogether);
      const isSticky = Boolean(b.keepWithNext);

      if (isSticky && stickySnap === null && stickable) {
        if (!pageHasRegionContent) stickable = false;
        else {
          stickySnap = {
            blockIndex: i,
            deferredSnap: deferredFns.slice(),
            fnUsed,
            pageBlockIndices: pageBlockIndices.slice(),
            pageFns: pageFns.slice(),
            placementsLen: placements.length,
            reservedCount: reservedList.length,
            used,
          };
        }
      }

      const blockNotes = (b.footnotes ?? []).filter(
        (fn) => !reservedIds.has(fn.id)
      );
      const notesCost = fnCostFor(pageFns.length, blockNotes, budget);
      const overflowsBody =
        used + marginTop + height > bodyLimit + EPSILON ||
        (blockNotes.length > 0 &&
          used + marginTop + height + notesCost > bodyLimit + EPSILON);

      if (
        b.table &&
        (!keepLines ||
          (!pageHasRegionContent && height > contentHeight + EPSILON))
      ) {
        const firstBodyCantSplit = Boolean(
          b.table.pinnedHeaderRowCount > 0 &&
          b.table.rowCantSplit?.[b.table.pinnedHeaderRowCount]
        );
        const probeH =
          b.table.pinnedHeaderRowCount > 0 &&
          (firstBodyCantSplit ||
            b.table.firstRowOffset + b.table.pinnedOpeningHeight <=
              contentHeight)
            ? b.table.firstRowOffset + b.table.pinnedOpeningHeight
            : b.table.firstRowOffset + b.table.firstGroupHeight;
        if (
          used + marginTop + probeH + notesCost > bodyLimit + EPSILON &&
          pageHasRegionContent
        ) {
          break;
        }
        if (overflowsBody) {
          const blockAbsTop = pageTop + contentTop + used + marginTop;
          const stride = sec.pageHeight + sec.pageGap;
          fnUsed = appendFootnotes(
            pageFns,
            fnUsed,
            blockNotes,
            b.key,
            pageIndex,
            fnCap,
            true
          );
          const openingBottom =
            pageTop + contentTop + Math.max(1, contentHeight - fnUsed);
          const solved = placeTableRowsAcrossPages(
            b.table,
            blockAbsTop,
            pageIndex,
            pageTop,
            contentTop,
            contentHeight,
            openingBottom,
            stride
          );
          const totalH = height + solved.addedHeight;
          const visBottom = Math.max(
            blockAbsTop,
            blockAbsTop + totalH - Math.max(0, b.trailingPadding ?? 0)
          );
          let extra = solved.extraPages;
          const contBottom = (e: number) =>
            e === 0
              ? openingBottom
              : pageTop + e * stride + contentTop + contentHeight;
          while (visBottom > contBottom(extra) + EPSILON && extra < 500) {
            extra += 1;
          }
          placements.push({
            blockIndex: i,
            ...(solved.cellSplits.length > 0
              ? { cellSplits: solved.cellSplits }
              : {}),
            columnIndex: 0,
            effectivePinnedHeaderRows: solved.effectivePinnedHeaderRows,
            endPageIndex: pageIndex + extra,
            height: totalH,
            key: b.key,
            left: contentLeft,
            lineBreaks: [],
            pageIndex,
            sectionIndex: activeSectionIndex,
            tableBreaks: solved.tableBreaks,
            top: blockAbsTop,
            width: contentWidth,
          });
          pageBlockIndices.push(i);
          if (extra === 0) {
            used += marginTop + totalH;
            pageHasBody = true;
            pageHasRegionContent = true;
            i += 1;
            if (!isSticky) {
              stickySnap = null;
              stickable = true;
            }
            if (b.pageBreakAfter) break;
            continue;
          }
          emitPage(sec, 1, pageBlockIndices, pageFns, fnUsed);
          for (let c = 1; c < extra; c += 1) emitPage(sec, 1, [i], [], 0);
          const doneIdx = i;
          i += 1;
          if (!isSticky) {
            stickySnap = null;
            stickable = true;
          }
          if (b.pageBreakAfter) emitPage(sec, 1, [doneIdx], [], 0);
          else {
            pendingTail = {
              blockIndex: doneIdx,
              fnUsed: 0,
              pageFns: [],
              used: Math.max(
                0,
                blockAbsTop + totalH - (nextPageTop + contentTop)
              ),
            };
          }
          splitProducedContinuation = true;
          break;
        }
      }

      const effectiveLines =
        b.lines && b.lines.length > 1
          ? b.lines
          : b.syntheticLineHeight &&
              b.syntheticLineHeight > 0 &&
              height > b.syntheticLineHeight * 1.5
            ? createUniformLineGrid(
                height,
                b.syntheticLineHeight,
                b.containerPadTop ?? 0,
                b.containerPadBottom ?? 0
              )
            : undefined;
      const isSyntheticSplit = !(b.lines && b.lines.length > 1);
      const impossibleKeepLines =
        keepLines &&
        !pageHasRegionContent &&
        height > contentHeight + EPSILON &&
        Boolean(effectiveLines && effectiveLines.length > 1);
      if (
        overflowsBody &&
        (b.splittable || impossibleKeepLines) &&
        (!keepLines || impossibleKeepLines) &&
        effectiveLines &&
        effectiveLines.length > 1
      ) {
        const placed = placeLinesAcrossPages(
          b,
          blockNotes,
          budget,
          contentHeight,
          fnCap,
          pageFns.length,
          fnUsed,
          pageHasRegionContent,
          Math.max(0, bodyLimit - (used + marginTop)),
          effectiveLines,
          b.widowControl !== false
        );
        if (placed.fitsOpeningPage && placed.chunks.length > 1) {
          const { chunks } = placed;
          const baseTop = effectiveLines[0].top;
          const padTop = Math.max(0, b.containerPadTop ?? 0);
          const blockAbsTop = pageTop + contentTop + used + marginTop;
          const stride = sec.pageHeight + sec.pageGap;
          const lineBreaks: FlowLineBreakPlan[] = [];
          let cumAdv = 0;
          fnUsed = appendFootnotes(
            pageFns,
            fnUsed,
            chunks[0].notes,
            b.key,
            pageIndex,
            fnCap,
            false
          );

          for (let c = 1; c < chunks.length; c += 1) {
            const prevL = effectiveLines[chunks[c - 1].endLineExclusive - 1];
            const nextL = effectiveLines[chunks[c].startLine];
            const cutY = padTop + (prevL.top - baseTop + prevL.height) + cumAdv;
            const resumeY = pageTop + c * stride + contentTop - blockAbsTop;
            const advance = Math.max(
              0,
              resumeY - (padTop + (nextL.top - baseTop) + cumAdv)
            );
            cumAdv += advance;
            lineBreaks.push({
              advance,
              cutY,
              hyphen: Boolean(prevL.hyphenated),
              offset: nextL.breakOffset,
              resumeY,
              ...(isSyntheticSplit ? { synthetic: true } : {}),
              targetPageIndex: pageIndex + c,
            });
          }

          placements.push({
            blockIndex: i,
            columnIndex: 0,
            endPageIndex: pageIndex + chunks.length - 1,
            height: height + cumAdv,
            key: b.key,
            left: contentLeft,
            lineBreaks,
            pageIndex,
            ...(impossibleKeepLines ? { relaxedKeepLines: true } : {}),
            sectionIndex: activeSectionIndex,
            top: blockAbsTop,
            width: contentWidth,
          });
          pageBlockIndices.push(i);
          emitPage(sec, 1, pageBlockIndices, pageFns, fnUsed);
          for (let c = 1; c < chunks.length - 1; c += 1) {
            const cf: FlowPlacedFootnote[] = [];
            emitPage(
              sec,
              1,
              [i],
              cf,
              appendFootnotes(
                cf,
                0,
                chunks[c].notes,
                b.key,
                pages.length,
                fnCap,
                false
              )
            );
          }
          const lastChunk = chunks.at(-1) ?? chunks[0];
          const tailFns: FlowPlacedFootnote[] = [];
          const tailFnUsed = appendFootnotes(
            tailFns,
            0,
            lastChunk.notes,
            b.key,
            pages.length,
            fnCap,
            false
          );
          for (const fn of blockNotes) {
            if (!reservedIds.has(fn.id)) {
              deferredFns.push({
                height: Math.max(0, fn.height),
                id: fn.id,
                originBlockKey: b.key,
              });
              reserveFootnoteId(fn.id);
            }
          }
          const doneIdx = i;
          i += 1;
          if (!isSticky) {
            stickySnap = null;
            stickable = true;
          }
          if (b.pageBreakAfter) {
            emitPage(sec, 1, [doneIdx], tailFns, tailFnUsed);
          } else {
            pendingTail = {
              blockIndex: doneIdx,
              fnUsed: tailFnUsed,
              pageFns: tailFns,
              used: lastChunk.height,
            };
          }
          splitProducedContinuation = true;
          break;
        }
      }

      if (overflowsBody && pageHasRegionContent) break;
      if (blockNotes.length > 0) {
        if (
          fnUsed + notesCost <= fnCap + EPSILON &&
          used + marginTop + height + fnUsed + notesCost <=
            contentHeight + EPSILON
        ) {
          fnUsed = appendFootnotes(
            pageFns,
            fnUsed,
            blockNotes,
            b.key,
            pageIndex,
            fnCap,
            false
          );
        } else if (pageHasRegionContent) {
          break;
        } else {
          for (const fn of blockNotes) {
            deferredFns.push({
              height: Math.max(0, fn.height),
              id: fn.id,
              originBlockKey: b.key,
            });
            reserveFootnoteId(fn.id);
          }
        }
      }

      placements.push({
        blockIndex: i,
        columnIndex: 0,
        endPageIndex: pageIndex,
        height,
        key: b.key,
        left: contentLeft,
        lineBreaks: [],
        pageIndex,
        sectionIndex: activeSectionIndex,
        top: pageTop + contentTop + used + marginTop,
        width: contentWidth,
      });
      pageBlockIndices.push(i);
      used += marginTop + height;
      pageHasBody = true;
      pageHasRegionContent = true;
      i += 1;
      if (!isSticky) {
        stickySnap = null;
        stickable = true;
      }
      if (b.pageBreakAfter) break;
    }

    if (splitProducedContinuation) continue;
    const prevPlacedBlock = i > 0 ? blocks[i - 1] : undefined;
    const nextAfterPage = i < blocks.length ? blocks[i] : undefined;
    const nextForcesBreak = Boolean(
      prevPlacedBlock?.pageBreakAfter ||
      (nextAfterPage &&
        (nextAfterPage.pageBreakBefore ||
          (nextAfterPage.sectionIndex ?? 0) !== activeSectionIndex))
    );
    if (stickySnap !== null && nextAfterPage && !nextForcesBreak) {
      ({ blockIndex: i, fnUsed, pageBlockIndices, pageFns, used } = stickySnap);
      placements.length = stickySnap.placementsLen;
      deferredFns = stickySnap.deferredSnap;
      while (reservedList.length > stickySnap.reservedCount) {
        const popped = reservedList.pop();
        if (popped !== undefined) {
          reservedIds.delete(popped);
          placedInsertionPages.delete(popped);
        }
      }
    }
    emitPage(sec, 1, pageBlockIndices, pageFns, fnUsed);
  }

  for (const p of pages) {
    for (const fn of p.footnotes) placedInsertionPages.set(fn.id, p.index);
  }
  const lastPage = pages.at(-1);
  const complete = reusedSuffix
    ? reusedComplete
    : i >= blocks.length && pendingTail === null && deferredFns.length === 0;
  const solvedThroughBlockIndex = reusedSuffix
    ? reusedSolvedThrough
    : Math.min(blocks.length - 1, i - 1);
  return {
    checkpoints,
    complete,
    pages,
    placedInsertionPages,
    placements,
    reservedFootnoteIds: reservedList,
    solvedThroughBlockIndex,
    totalHeight: lastPage ? lastPage.top + lastPage.height : 0,
  };
}
