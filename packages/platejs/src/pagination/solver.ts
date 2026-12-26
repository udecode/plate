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
  readonly minBodyHeightPx?: number;
}

/** Exact intra-block page exclusion band and break metadata for one page crossing. */
export interface FlowLineBreakPlan {
  readonly advance: number;
  readonly cutY: number;
  readonly hyphen: boolean;
  readonly offset: number;
  readonly resumeY: number;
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
  readonly columnIndex: number;
  readonly endPageIndex: number;
  readonly height: number;
  readonly key: string;
  readonly left: number;
  readonly lineBreaks: readonly FlowLineBreakPlan[];
  readonly pageIndex: number;
  readonly relaxedKeepLines?: boolean;
  readonly sectionIndex: number;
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

/** Lightweight checkpoint saved before each page for incremental resume and suffix reuse. */
export interface FlowCheckpoint {
  readonly blockIndex: number;
  readonly deferredFootnotes: readonly FlowPlacedFootnote[];
  readonly pageIndex: number;
  readonly pageTop: number;
  readonly reservedFootnoteIds: readonly string[];
  readonly sectionIndex: number;
  readonly sectionPageIndex: number;
}

/** Result returned by `solvePages`. */
export interface FlowSolverResult {
  readonly checkpoints: readonly FlowCheckpoint[];
  readonly pages: readonly FlowPagePlan[];
  readonly placedInsertionPages: ReadonlyMap<string, number>;
  readonly placements: readonly FlowBlockPlacement[];
  readonly totalHeight: number;
}

/** Table row split safety decision per `genoffice#2114`. */
export type TableRowSplitDecision =
  | 'in-cell-gap-band'
  | 'push-row-whole'
  | 'zero-height-cut-marker';

/** Input describing a table row's vertical merge and alignment state. */
export interface TableRowSplitContext {
  readonly cantSplit: boolean;
  readonly exceedsPage: boolean;
  readonly rowSpan: number;
  readonly siblingHasText: boolean;
  readonly siblingVAlign: 'bottom' | 'middle' | 'top';
}

/** Options controlling footnote budget, iteration cap, and incremental checkpoint resume in `solvePages`. */
export interface SolvePagesOptions {
  readonly budget?: FlowFootnoteBudget;
  readonly dirtyEndBlockIndex?: number;
  readonly fromCheckpoint?: FlowCheckpoint;
  readonly maxIterations?: number;
  readonly previousResult?: FlowSolverResult;
}

/** Evaluates whether an overflowing table row may carry an in-cell gap band. */
export function evaluateTableRowSplitGuard(
  ctx: TableRowSplitContext
): TableRowSplitDecision {
  if (!ctx.exceedsPage || ctx.cantSplit) return 'push-row-whole';
  const heightCoupled =
    ctx.siblingHasText &&
    (ctx.siblingVAlign === 'middle' || ctx.siblingVAlign === 'bottom');
  return ctx.rowSpan > 1 || heightCoupled
    ? 'zero-height-cut-marker'
    : 'in-cell-gap-band';
}

/** Splits paragraph line counts across pages honoring widow/orphan & keep rules. */
export function splitParagraphLines(
  totalLines: number,
  remCap: number,
  freshCap: number,
  widowControl: boolean,
  keepLinesTogether: boolean
): number[] {
  if (totalLines <= 0) return [];
  const safeFresh = Math.max(1, Math.floor(freshCap));
  const safeRem = Math.max(0, Math.floor(remCap));
  if (keepLinesTogether && totalLines <= safeFresh) {
    return totalLines <= safeRem ? [totalLines] : [0, totalLines];
  }
  const needAt = (idx: number): number => {
    if (!widowControl) return 1;
    if (totalLines <= 3 && idx === 0) return totalLines;
    if (idx === 0) return Math.min(2, totalLines);
    if (idx === totalLines - 2) return 2;
    return 1;
  };
  const chunks: number[] = [];
  let idx = 0;
  let cap = safeRem;
  let isFresh = safeRem >= safeFresh;
  const maxPages = totalLines + 4;
  while (idx < totalLines && chunks.length < maxPages) {
    let placed = 0;
    while (idx < totalLines) {
      const rem = cap - placed;
      const need = needAt(idx);
      if (
        need <= rem ||
        (placed === 0 && isFresh) ||
        (need > safeFresh && rem >= 1)
      ) {
        placed += 1;
        idx += 1;
      } else {
        break;
      }
    }
    chunks.push(placed);
    cap = safeFresh;
    isFresh = true;
  }
  return chunks;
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
  const normalized = heights.map((h) => Math.max(0, h));
  if (cols === 1) {
    const out: number[] = [];
    let used = 0;
    for (let i = 0; i < normalized.length; i += 1) {
      if (
        i > 0 &&
        (breakBeforeIndices?.has(i) ||
          used + normalized[i] > maxHeight + EPSILON)
      ) {
        break;
      }
      out.push(i);
      used += normalized[i];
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
    let colIdx = 0;
    let colUsed = 0;
    let placed = 0;
    for (let i = 0; i < normalized.length; i += 1) {
      const h = normalized[i];
      if (
        (i > 0 && breakBeforeIndices?.has(i)) ||
        (colUsed > 0 && colUsed + h > limit + EPSILON)
      ) {
        colIdx += 1;
        colUsed = 0;
        if (colIdx >= cols) return allowPartial ? { cols: out, placed } : null;
      }
      if (colUsed === 0 && h > limit + EPSILON && placed > 0 && !allowPartial) {
        return null;
      }
      out[colIdx].push(i);
      colUsed += h;
      placed += 1;
    }
    return { cols: out, placed };
  };

  const maxColH = (groups: number[][]) =>
    groups.reduce(
      (m, c) =>
        Math.max(
          m,
          c.reduce((s, idx) => s + normalized[idx], 0)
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

  const totalHeight = normalized.reduce((s, h) => s + h, 0);
  let lo = Math.max(Math.max(...normalized), totalHeight / cols);
  let hi = Math.max(lo, Math.min(maxHeight, totalHeight));
  let bestCols = fullFit.cols;
  let bestHeight = hi;

  for (let step = 0; step < 16 && hi - lo > 0.5; step += 1) {
    const mid = (lo + hi) / 2;
    const candidate = pack(mid, false);
    if (candidate) {
      bestCols = candidate.cols;
      bestHeight = mid;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return {
    balancedHeight: Math.min(bestHeight, maxColH(bestCols)),
    columns: bestCols,
    placedCount: normalized.length,
  };
}

interface NormalizedBudget {
  readonly footnoteGapPx: number;
  readonly footnoteSeparatorHeightPx: number;
  readonly maxFootnoteAreaRatio: number;
  readonly minBodyHeightPx: number;
}

function normalizeBudget(input?: FlowFootnoteBudget): NormalizedBudget {
  return {
    footnoteGapPx: Math.max(0, input?.footnoteGapPx ?? 4),
    footnoteSeparatorHeightPx: Math.max(
      0,
      input?.footnoteSeparatorHeightPx ?? 16
    ),
    maxFootnoteAreaRatio: Math.min(
      0.85,
      Math.max(0.15, input?.maxFootnoteAreaRatio ?? 0.65)
    ),
    minBodyHeightPx: Math.max(0, input?.minBodyHeightPx ?? 24),
  };
}

function footnoteIncrementalHeight(
  existingCount: number,
  additions: readonly FlowSolverFootnote[],
  budget: NormalizedBudget
): number {
  let total = 0;
  let count = existingCount;
  for (const fn of additions) {
    total +=
      (count === 0 ? budget.footnoteSeparatorHeightPx : budget.footnoteGapPx) +
      Math.max(0, fn.height);
    count += 1;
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
  readonly reservedIdsSnap: Set<string>;
  readonly used: number;
}

interface LineChunkPlacement {
  readonly endLineExclusive: number;
  readonly height: number;
  readonly notes: readonly FlowSolverFootnote[];
  readonly startLine: number;
}

function placeLinesAcrossPages(params: {
  readonly block: FlowSolverBlock;
  readonly blockNotes: readonly FlowSolverFootnote[];
  readonly budget: NormalizedBudget;
  readonly contentHeight: number;
  readonly fnCap: number;
  readonly initialFnCount: number;
  readonly initialFnUsed: number;
  readonly initialPageHasContent: boolean;
  readonly initialRemBody: number;
  readonly lines: readonly FlowLineBox[];
  readonly widowControl: boolean;
}): {
  readonly chunks: readonly LineChunkPlacement[];
  readonly fitsOpeningPage: boolean;
} {
  const {
    block,
    blockNotes,
    budget,
    contentHeight,
    fnCap,
    initialFnCount,
    initialFnUsed,
    initialPageHasContent,
    initialRemBody,
    lines,
    widowControl,
  } = params;

  const totalLines = lines.length;
  const padTop = Math.max(0, block.containerPadTop ?? 0);
  const padBottom = Math.max(0, block.containerPadBottom ?? 0);

  const notesInRange = (
    startLine: number,
    endLineExcl: number
  ): FlowSolverFootnote[] => {
    if (blockNotes.length === 0) return [];
    const lo =
      startLine === 0 ? Number.NEGATIVE_INFINITY : lines[startLine].breakOffset;
    const hi =
      endLineExcl >= totalLines
        ? Number.POSITIVE_INFINITY
        : lines[endLineExcl].breakOffset;
    return blockNotes.filter((fn) => {
      const off = fn.originOffset ?? 0;
      return off >= lo && off < hi;
    });
  };

  const spanHeight = (startLine: number, endLineExcl: number): number => {
    const first = lines[startLine];
    const last = lines[endLineExcl - 1];
    return (
      Math.max(0, last.top + last.height - first.top) +
      (startLine === 0 ? padTop : 0) +
      (endLineExcl === totalLines ? padBottom : 0)
    );
  };

  const fitSlice = (
    startLine: number,
    remBody: number,
    existingFnCount: number,
    existingFnUsed: number,
    isFreshRegion: boolean
  ): LineChunkPlacement | null => {
    const remaining = totalLines - startLine;
    if (remaining <= 0) return null;

    let maxEnd = startLine;
    for (let end = startLine + 1; end <= totalLines; end += 1) {
      const h = spanHeight(startLine, end);
      const sliceNotes = notesInRange(startLine, end);
      const fnCost = footnoteIncrementalHeight(
        existingFnCount,
        sliceNotes,
        budget
      );
      if (
        h + fnCost <= remBody + EPSILON &&
        (sliceNotes.length === 0 ||
          existingFnUsed + fnCost <= fnCap + EPSILON ||
          existingFnCount === 0)
      ) {
        maxEnd = end;
      } else {
        break;
      }
    }

    let placed = maxEnd - startLine;
    if (placed === 0) {
      if (!isFreshRegion) return null;
      placed = 1;
    }
    if (widowControl) {
      if (startLine === 0 && totalLines <= 3 && placed < totalLines) {
        if (
          !isFreshRegion &&
          spanHeight(0, totalLines) <= contentHeight + EPSILON
        ) {
          return null;
        }
      } else if (
        startLine === 0 &&
        totalLines >= 4 &&
        placed < 2 &&
        !isFreshRegion &&
        spanHeight(0, 2) <= contentHeight + EPSILON
      ) {
        return null;
      }
      if (placed < remaining && remaining - placed === 1) {
        if (placed >= 3 || (startLine > 0 && placed >= 2)) {
          placed -= 1;
        } else if (
          !isFreshRegion &&
          remaining <= 3 &&
          spanHeight(startLine, totalLines) <= contentHeight + EPSILON
        ) {
          return null;
        }
      }
    }

    const endLineExclusive = startLine + placed;
    return {
      endLineExclusive,
      height: spanHeight(startLine, endLineExclusive),
      notes: notesInRange(startLine, endLineExclusive),
      startLine,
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

  const chunks: LineChunkPlacement[] = [opening];
  let cursor = opening.endLineExclusive;
  let guard = 0;
  while (cursor < totalLines && guard < totalLines + 4) {
    guard += 1;
    const nextChunk = fitSlice(cursor, contentHeight, 0, 0, true);
    if (!nextChunk) break;
    chunks.push(nextChunk);
    cursor = nextChunk.endLineExclusive;
  }
  return { chunks, fitsOpeningPage: true };
}

function checkpointsMatch(a: FlowCheckpoint, b: FlowCheckpoint): boolean {
  if (
    a.blockIndex !== b.blockIndex ||
    a.sectionIndex !== b.sectionIndex ||
    a.sectionPageIndex !== b.sectionPageIndex ||
    a.deferredFootnotes.length !== b.deferredFootnotes.length ||
    a.reservedFootnoteIds.length !== b.reservedFootnoteIds.length
  ) {
    return false;
  }
  for (let k = 0; k < a.deferredFootnotes.length; k += 1) {
    if (a.deferredFootnotes[k].id !== b.deferredFootnotes[k].id) return false;
  }
  for (let k = 0; k < a.reservedFootnoteIds.length; k += 1) {
    if (a.reservedFootnoteIds[k] !== b.reservedFootnoteIds[k]) return false;
  }
  return true;
}

/**
 * Pure headless Typst-grade pagination flow solver supporting `pageBreakBefore`,
 * `pageBreakAfter`, `keepWithNext` sticky rollback + 2-line lookahead, `keepLinesTogether`
 * with impossible-keep relaxation, `widowControl`, multi-page line splitting with
 * continuation pages and per-line footnotes, multi-section, multi-column balancing,
 * and O(1) checkpoint suffix reuse.
 */
export function solvePages(
  blocks: readonly FlowSolverBlock[],
  sections: readonly FlowSolverSection[],
  options?: SolvePagesOptions
): FlowSolverResult {
  if (sections.length === 0) {
    throw new Error('solvePages requires at least one section');
  }

  const budget = normalizeBudget(options?.budget);
  const checkpoint = options?.fromCheckpoint;
  const prevResult = options?.previousResult;
  const dirtyEndBlockIndex = options?.dirtyEndBlockIndex;

  const pages: FlowPagePlan[] =
    checkpoint && prevResult
      ? prevResult.pages.slice(0, checkpoint.pageIndex)
      : [];
  const checkpoints: FlowCheckpoint[] =
    checkpoint && prevResult
      ? prevResult.checkpoints.slice(0, checkpoint.pageIndex)
      : [];
  const placements: FlowBlockPlacement[] =
    checkpoint && prevResult
      ? prevResult.placements.filter((p) => p.pageIndex < checkpoint.pageIndex)
      : [];

  const prevCheckpointByBlock = new Map<number, FlowCheckpoint>();
  if (checkpoint && prevResult) {
    for (
      let cpIdx = checkpoint.pageIndex + 1;
      cpIdx < prevResult.checkpoints.length;
      cpIdx += 1
    ) {
      const cp = prevResult.checkpoints[cpIdx];
      if (!prevCheckpointByBlock.has(cp.blockIndex)) {
        prevCheckpointByBlock.set(cp.blockIndex, cp);
      }
    }
  }

  let i = checkpoint ? checkpoint.blockIndex : 0;
  let deferredFns: FlowPlacedFootnote[] = checkpoint
    ? checkpoint.deferredFootnotes.slice()
    : [];
  const reservedFootnoteIds = new Set<string>(
    checkpoint ? checkpoint.reservedFootnoteIds : []
  );
  const placedInsertionPages = new Map<string, number>();
  if (checkpoint && prevResult) {
    for (const [k, p] of prevResult.placedInsertionPages) {
      if (p < checkpoint.pageIndex) placedInsertionPages.set(k, p);
    }
  }

  let activeSectionIndex = checkpoint
    ? checkpoint.sectionIndex
    : (blocks[0]?.sectionIndex ?? 0);
  let sectionPageIndex = checkpoint ? checkpoint.sectionPageIndex : 0;
  let nextPageTop = checkpoint ? checkpoint.pageTop : 0;
  let pendingTail: {
    readonly blockIndex: number;
    readonly fnUsed: number;
    readonly pageFns: FlowPlacedFootnote[];
    readonly used: number;
  } | null = null;

  const getSection = (secIdx: number): FlowSolverSection =>
    sections[Math.min(Math.max(0, secIdx), sections.length - 1)];

  const appendFootnotes = (
    targetList: FlowPlacedFootnote[],
    startUsed: number,
    notes: readonly FlowSolverFootnote[],
    originKey: string,
    pageIdx: number,
    cap: number,
    allowDefer: boolean
  ): number => {
    let curUsed = startUsed;
    for (const fn of notes) {
      if (reservedFootnoteIds.has(fn.id)) continue;
      const overhead =
        targetList.length === 0
          ? budget.footnoteSeparatorHeightPx
          : budget.footnoteGapPx;
      const h = Math.max(0, fn.height);
      if (
        !allowDefer ||
        curUsed + overhead + h <= cap + EPSILON ||
        targetList.length === 0
      ) {
        curUsed += overhead + h;
        targetList.push({ height: h, id: fn.id, originBlockKey: originKey });
        placedInsertionPages.set(fn.id, pageIdx);
      } else {
        deferredFns.push({ height: h, id: fn.id, originBlockKey: originKey });
      }
      reservedFootnoteIds.add(fn.id);
    }
    return curUsed;
  };

  const emitPage = (
    sec: FlowSolverSection,
    colCount: number,
    blockIndices: readonly number[],
    footnotes: readonly FlowPlacedFootnote[],
    footnoteHeight: number,
    recordCpForBlock?: number
  ): void => {
    const idx = pages.length;
    const top = nextPageTop;
    if (recordCpForBlock !== undefined) {
      checkpoints.push({
        blockIndex: recordCpForBlock,
        deferredFootnotes: deferredFns.slice(),
        pageIndex: idx,
        pageTop: top,
        reservedFootnoteIds: Array.from(reservedFootnoteIds),
        sectionIndex: activeSectionIndex,
        sectionPageIndex,
      });
    }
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
  let guardSteps = 0;

  while (i < blocks.length || deferredFns.length > 0 || pendingTail !== null) {
    guardSteps += 1;
    if (guardSteps > maxGuardSteps) {
      throw new Error(
        `solvePages exceeded max guard steps (${maxGuardSteps}) at block ${i}`
      );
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
    const fnCap = Math.floor(contentHeight * budget.maxFootnoteAreaRatio);

    const currentCp: FlowCheckpoint = {
      blockIndex: i,
      deferredFootnotes: deferredFns.slice(),
      pageIndex,
      pageTop,
      reservedFootnoteIds: Array.from(reservedFootnoteIds),
      sectionIndex: activeSectionIndex,
      sectionPageIndex,
    };

    if (
      !pendingTail &&
      checkpoint &&
      prevResult &&
      dirtyEndBlockIndex !== undefined &&
      i > dirtyEndBlockIndex &&
      pageIndex > checkpoint.pageIndex
    ) {
      const matched = prevCheckpointByBlock.get(i);
      if (matched && checkpointsMatch(currentCp, matched)) {
        const pageDelta = pageIndex - matched.pageIndex;
        const yDelta = pageTop - matched.pageTop;
        for (let p = matched.pageIndex; p < prevResult.pages.length; p += 1) {
          const oldP = prevResult.pages[p];
          const oldCp = prevResult.checkpoints[p];
          if (oldCp) {
            checkpoints.push({
              ...oldCp,
              pageIndex: oldCp.pageIndex + pageDelta,
              pageTop: oldCp.pageTop + yDelta,
            });
          }
          pages.push({
            ...oldP,
            index: oldP.index + pageDelta,
            top: oldP.top + yDelta,
          });
        }
        for (const oldPl of prevResult.placements) {
          if (oldPl.pageIndex >= matched.pageIndex) {
            placements.push({
              ...oldPl,
              endPageIndex: oldPl.endPageIndex + pageDelta,
              lineBreaks: oldPl.lineBreaks.map((lb) => ({
                ...lb,
                targetPageIndex: lb.targetPageIndex + pageDelta,
              })),
              pageIndex: oldPl.pageIndex + pageDelta,
              top: oldPl.top + yDelta,
            });
          }
        }
        break;
      }
    }

    checkpoints.push(currentCp);

    let used = pendingTail?.used ?? 0;
    let fnUsed = pendingTail?.fnUsed ?? 0;
    let pageBlockIndices: number[] = pendingTail
      ? [pendingTail.blockIndex]
      : [];
    let pageFns: FlowPlacedFootnote[] = pendingTail ? pendingTail.pageFns : [];
    pendingTail = null;
    let stickySnap: StickySnapshot | null = null;
    let stickable = true;

    // 1. Drain deferred footnotes first on this page.
    const remainingDeferred: FlowPlacedFootnote[] = [];
    for (const defFn of deferredFns) {
      const overhead =
        pageFns.length === 0
          ? budget.footnoteSeparatorHeightPx
          : budget.footnoteGapPx;
      const cost = overhead + Math.max(0, defFn.height);
      if (fnUsed + cost <= fnCap + EPSILON || pageFns.length === 0) {
        fnUsed += cost;
        pageFns.push(defFn);
        placedInsertionPages.set(defFn.id, pageIndex);
      } else {
        remainingDeferred.push(defFn);
      }
    }
    deferredFns = remainingDeferred;

    let pageHasRegionContent = fnUsed > 0 || pageBlockIndices.length > 0;
    let pageHasBody = pageBlockIndices.length > 0;

    if (columnCount > 1 && i < blocks.length) {
      const colWidth =
        (contentWidth - (columnCount - 1) * columnGap) / columnCount;
      let bandTop = used;

      while (i < blocks.length) {
        const b = blocks[i];
        if ((b.sectionIndex ?? 0) !== activeSectionIndex) break;
        if (b.pageBreakBefore && pageHasBody) break;

        if (b.columnSpan === 'all') {
          const h = Math.max(0, b.height);
          const spanNotes = (b.footnotes ?? []).filter(
            (fn) => !reservedFootnoteIds.has(fn.id)
          );
          const spanNotesCost = footnoteIncrementalHeight(
            pageFns.length,
            spanNotes,
            budget
          );
          if (
            (bandTop + h + spanNotesCost >
              Math.max(1, contentHeight - fnUsed) + EPSILON ||
              (spanNotesCost > 0 &&
                fnUsed + spanNotesCost > fnCap + EPSILON)) &&
            pageHasBody
          ) {
            break;
          }
          fnUsed = appendFootnotes(
            pageFns,
            fnUsed,
            spanNotes,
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

        const runStart = i;
        const runHeights: number[] = [];
        const breakIndices = new Set<number>();
        let pendingRunNotesCost = 0;
        let pendingRunNotesCount = pageFns.length;
        let runOverflowed = false;

        while (i < blocks.length) {
          const cur = blocks[i];
          if (
            (cur.sectionIndex ?? 0) !== activeSectionIndex ||
            cur.columnSpan === 'all'
          ) {
            break;
          }
          if (cur.pageBreakBefore && (pageHasBody || runHeights.length > 0)) {
            runOverflowed = true;
            break;
          }
          const curH = Math.max(0, cur.height);
          const curNotes = (cur.footnotes ?? []).filter(
            (fn) => !reservedFootnoteIds.has(fn.id)
          );
          const curNoteCost = footnoteIncrementalHeight(
            pendingRunNotesCount,
            curNotes,
            budget
          );
          const availBandH = Math.max(
            0,
            contentHeight -
              (fnUsed + pendingRunNotesCost + curNoteCost) -
              bandTop
          );
          const nextHeights = [...runHeights, curH];
          const nextBreaks = new Set(breakIndices);
          if (cur.columnBreakBefore && runHeights.length > 0) {
            nextBreaks.add(runHeights.length);
          }
          const trial = balanceColumnBlocks(
            nextHeights,
            columnCount,
            Math.max(1, availBandH),
            nextBreaks
          );
          const fitsNotes =
            fnUsed + pendingRunNotesCost + curNoteCost <= fnCap + EPSILON ||
            (pageFns.length === 0 && pendingRunNotesCount === 0);
          if (
            (curH > availBandH + EPSILON ||
              trial.placedCount < nextHeights.length ||
              !fitsNotes) &&
            (pageHasBody || runHeights.length > 0)
          ) {
            runOverflowed = true;
            break;
          }
          runHeights.push(curH);
          if (cur.columnBreakBefore && runHeights.length > 1) {
            breakIndices.add(runHeights.length - 1);
          }
          pendingRunNotesCost += curNoteCost;
          pendingRunNotesCount += curNotes.length;
          i += 1;
          if (cur.pageBreakAfter) {
            runOverflowed = true;
            break;
          }
        }

        if (runHeights.length === 0) break;
        for (let rel = 0; rel < runHeights.length; rel += 1) {
          const cur = blocks[runStart + rel];
          fnUsed = appendFootnotes(
            pageFns,
            fnUsed,
            cur.footnotes ?? [],
            cur.key,
            pageIndex,
            fnCap,
            true
          );
        }

        const balanced = balanceColumnBlocks(
          runHeights,
          columnCount,
          Math.max(1, contentHeight - fnUsed - bandTop),
          breakIndices
        );
        for (let c = 0; c < balanced.columns.length; c += 1) {
          let colY = bandTop;
          for (const relIdx of balanced.columns[c]) {
            const absIdx = runStart + relIdx;
            const cur = blocks[absIdx];
            const h = Math.max(0, cur.height);
            placements.push({
              blockIndex: absIdx,
              columnIndex: c,
              endPageIndex: pageIndex,
              height: h,
              key: cur.key,
              left: contentLeft + c * (colWidth + columnGap),
              lineBreaks: [],
              pageIndex,
              sectionIndex: activeSectionIndex,
              top: pageTop + contentTop + colY,
              width: colWidth,
            });
            pageBlockIndices.push(absIdx);
            colY += h;
          }
        }
        bandTop += balanced.balancedHeight;
        pageHasBody = true;
        pageHasRegionContent = true;
        if (balanced.placedCount < runHeights.length) {
          i = runStart + balanced.placedCount;
          break;
        }
        if (
          runOverflowed ||
          blocks[i - 1]?.pageBreakAfter ||
          bandTop >= contentHeight - fnUsed - EPSILON
        ) {
          break;
        }
      }

      emitPage(sec, columnCount, pageBlockIndices, pageFns, fnUsed);
      continue;
    }

    // 2. Single-column Typst Distributor loop with exact continuation pages.
    let splitProducedContinuation = false;

    while (i < blocks.length) {
      const b = blocks[i];
      if ((b.sectionIndex ?? 0) !== activeSectionIndex) break;

      if (reservedFootnoteIds.has(b.key)) {
        const placedPage = placedInsertionPages.get(b.key) ?? pageIndex;
        placements.push({
          blockIndex: i,
          columnIndex: 0,
          endPageIndex: placedPage,
          height: 0,
          key: b.key,
          left: contentLeft,
          lineBreaks: [],
          pageIndex: placedPage,
          sectionIndex: activeSectionIndex,
          top: pages[placedPage]?.top ?? pageTop,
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
      const widowControl = b.widowControl !== false;
      const keepLines = Boolean(b.keepLinesTogether);
      const isSticky = Boolean(b.keepWithNext);

      if (isSticky && stickySnap === null && stickable) {
        if (!pageHasRegionContent) {
          stickable = false;
        } else {
          stickySnap = {
            blockIndex: i,
            deferredSnap: deferredFns.slice(),
            fnUsed,
            pageBlockIndices: pageBlockIndices.slice(),
            pageFns: pageFns.slice(),
            placementsLen: placements.length,
            reservedIdsSnap: new Set(reservedFootnoteIds),
            used,
          };
        }
      }

      const blockNotes = (b.footnotes ?? []).filter(
        (fn) => !reservedFootnoteIds.has(fn.id)
      );
      const notesCost = footnoteIncrementalHeight(
        pageFns.length,
        blockNotes,
        budget
      );
      const overflowsBody =
        used + marginTop + height > bodyLimit + EPSILON ||
        (blockNotes.length > 0 &&
          used + marginTop + height + notesCost > bodyLimit + EPSILON);
      const impossibleKeepLines =
        keepLines &&
        !pageHasRegionContent &&
        height > contentHeight + EPSILON &&
        Boolean(b.lines && b.lines.length > 1);
      const canLineSplit =
        overflowsBody &&
        Boolean(b.splittable || impossibleKeepLines) &&
        (!keepLines || impossibleKeepLines) &&
        Boolean(b.lines && b.lines.length > 1);

      if (canLineSplit && b.lines) {
        const placedLines = placeLinesAcrossPages({
          block: b,
          blockNotes,
          budget,
          contentHeight,
          fnCap,
          initialFnCount: pageFns.length,
          initialFnUsed: fnUsed,
          initialPageHasContent: pageHasRegionContent,
          initialRemBody: Math.max(0, bodyLimit - (used + marginTop)),
          lines: b.lines,
          widowControl,
        });

        if (placedLines.fitsOpeningPage && placedLines.chunks.length > 1) {
          const { chunks } = placedLines;
          const baseTop = b.lines[0].top;
          const padTop = Math.max(0, b.containerPadTop ?? 0);
          const blockAbsTop = pageTop + contentTop + used + marginTop;
          const pageStride = sec.pageHeight + sec.pageGap;
          const lineBreaks: FlowLineBreakPlan[] = [];
          let cumulativeAdvance = 0;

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
            const prevLastLine = b.lines[chunks[c - 1].endLineExclusive - 1];
            const nextFirstLine = b.lines[chunks[c].startLine];
            const naturalNextTop = padTop + (nextFirstLine.top - baseTop);
            const cutY =
              padTop +
              (prevLastLine.top - baseTop + prevLastLine.height) +
              cumulativeAdvance;
            const resumeY = pageTop + c * pageStride + contentTop - blockAbsTop;
            const advance = Math.max(
              0,
              resumeY - (naturalNextTop + cumulativeAdvance)
            );
            cumulativeAdvance += advance;
            lineBreaks.push({
              advance,
              cutY,
              hyphen: Boolean(prevLastLine.hyphenated),
              offset: nextFirstLine.breakOffset,
              resumeY,
              targetPageIndex: pageIndex + c,
            });
          }

          placements.push({
            blockIndex: i,
            columnIndex: 0,
            endPageIndex: pageIndex + chunks.length - 1,
            height: height + cumulativeAdvance,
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
            const cFns: FlowPlacedFootnote[] = [];
            const cFnUsed = appendFootnotes(
              cFns,
              0,
              chunks[c].notes,
              b.key,
              pages.length,
              fnCap,
              false
            );
            emitPage(sec, 1, [i], cFns, cFnUsed, i);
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
            if (!reservedFootnoteIds.has(fn.id)) {
              deferredFns.push({
                height: Math.max(0, fn.height),
                id: fn.id,
                originBlockKey: b.key,
              });
              reservedFootnoteIds.add(fn.id);
            }
          }

          const blockIndexDone = i;
          i += 1;
          if (!isSticky) {
            stickySnap = null;
            stickable = true;
          }
          if (b.pageBreakAfter) {
            emitPage(
              sec,
              1,
              [blockIndexDone],
              tailFns,
              tailFnUsed,
              blockIndexDone
            );
          } else {
            pendingTail = {
              blockIndex: blockIndexDone,
              fnUsed: tailFnUsed,
              pageFns: tailFns,
              used: lastChunk.height,
            };
          }
          splitProducedContinuation = true;
          break;
        }
      }

      // Pre-split multi-page blocks (tables whose row gaps are already baked into `height`).
      if (overflowsBody && b.splittable && !b.lines && !keepLines) {
        const blockAbsTop = pageTop + contentTop + used + marginTop;
        const pageStride = sec.pageHeight + sec.pageGap;
        const visualBottom = Math.max(
          blockAbsTop,
          blockAbsTop + height - Math.max(0, b.trailingPadding ?? 0)
        );
        const openingBodyBottom = pageTop + contentTop + contentHeight;
        let extraPages = 0;
        while (
          visualBottom >
            openingBodyBottom + extraPages * pageStride + EPSILON &&
          extraPages < 500
        ) {
          extraPages += 1;
        }
        fnUsed = appendFootnotes(
          pageFns,
          fnUsed,
          blockNotes,
          b.key,
          pageIndex,
          fnCap,
          true
        );
        placements.push({
          blockIndex: i,
          columnIndex: 0,
          endPageIndex: pageIndex + extraPages,
          height,
          key: b.key,
          left: contentLeft,
          lineBreaks: [],
          pageIndex,
          sectionIndex: activeSectionIndex,
          top: blockAbsTop,
          width: contentWidth,
        });
        pageBlockIndices.push(i);

        if (extraPages === 0) {
          used += marginTop + height;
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
        for (let c = 1; c < extraPages; c += 1) {
          emitPage(sec, 1, [i], [], 0, i);
        }
        const tailUsed = Math.max(
          0,
          blockAbsTop + height - (nextPageTop + contentTop)
        );
        const blockIndexDone = i;
        i += 1;
        if (!isSticky) {
          stickySnap = null;
          stickable = true;
        }
        if (b.pageBreakAfter) {
          emitPage(sec, 1, [blockIndexDone], [], 0, blockIndexDone);
        } else {
          pendingTail = {
            blockIndex: blockIndexDone,
            fnUsed: 0,
            pageFns: [],
            used: tailUsed,
          };
        }
        splitProducedContinuation = true;
        break;
      }

      if (overflowsBody && pageHasRegionContent) break;

      if (blockNotes.length > 0) {
        const fnFitsBudget = fnUsed + notesCost <= fnCap + EPSILON;
        const fnFitsBody =
          used + marginTop + height + fnUsed + notesCost <=
          contentHeight + EPSILON;
        if (fnFitsBudget && fnFitsBody) {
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
            reservedFootnoteIds.add(fn.id);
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

    // 3. Typst Distributor::sticky complete rollback when a sticky suffix ends the page.
    if (stickySnap !== null && i < blocks.length) {
      ({ blockIndex: i, fnUsed, pageBlockIndices, pageFns, used } = stickySnap);
      placements.length = stickySnap.placementsLen;
      deferredFns = stickySnap.deferredSnap;
      reservedFootnoteIds.clear();
      for (const id of stickySnap.reservedIdsSnap) reservedFootnoteIds.add(id);
    }

    // 4. Guaranteed forward progress for a single oversized atomic block on an empty page.
    if (
      pageBlockIndices.length === 0 &&
      pageFns.length === 0 &&
      i < blocks.length &&
      stickySnap === null &&
      blocks[i].height > contentHeight
    ) {
      const b = blocks[i];
      placements.push({
        blockIndex: i,
        columnIndex: 0,
        endPageIndex: pageIndex,
        height: Math.max(0, b.height),
        key: b.key,
        left: contentLeft,
        lineBreaks: [],
        pageIndex,
        sectionIndex: activeSectionIndex,
        top: pageTop + contentTop,
        width: contentWidth,
      });
      pageBlockIndices.push(i);
      for (const fn of b.footnotes ?? []) {
        if (!reservedFootnoteIds.has(fn.id)) {
          deferredFns.push({
            height: Math.max(0, fn.height),
            id: fn.id,
            originBlockKey: b.key,
          });
          reservedFootnoteIds.add(fn.id);
        }
      }
      i += 1;
    }

    emitPage(sec, 1, pageBlockIndices, pageFns, fnUsed);
  }

  for (const p of pages) {
    for (const fn of p.footnotes) placedInsertionPages.set(fn.id, p.index);
  }
  const lastPage = pages.at(-1);
  return {
    checkpoints,
    pages,
    placedInsertionPages,
    placements,
    totalHeight: lastPage ? lastPage.top + lastPage.height : 0,
  };
}
