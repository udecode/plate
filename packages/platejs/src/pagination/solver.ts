import { EPSILON } from './flow-types';

/** Measured or synthetic line box inside a splittable prose block. */
export interface FlowLineBox {
  /** UTF-16 character offset where this line starts inside the block. */
  readonly breakOffset: number;
  /** Line height in CSS px. */
  readonly height: number;
  /** True when the browser broke a word with `hyphens: auto` at this line end. */
  readonly hyphenated?: boolean;
  /** Offset from block top in CSS px (gapless natural coordinate). */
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
  /** Defaults to `true` (matching Google Docs / Word widow/orphan control). */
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

/** Exact intra-block break to be rendered by a view's `FragmentPort`. */
export interface FlowLineBreakPlan {
  readonly advance: number;
  readonly hyphen: boolean;
  readonly offset: number;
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

/** Lightweight checkpoint saved before each page for incremental resume. */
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

/**
 * Evaluates whether an overflowing table row may carry an in-cell vertical gap
 * band or must fall back to whole-row push / zero-height cut markers.
 * Prevents `rowSpan` inflation loops and `vertical-align: middle/bottom` chin drift.
 */
export function evaluateTableRowSplitGuard(
  ctx: TableRowSplitContext
): TableRowSplitDecision {
  if (!ctx.exceedsPage || ctx.cantSplit) {
    return 'push-row-whole';
  }
  const insideVerticalMerge = ctx.rowSpan > 1;
  const hasHeightCoupledCell =
    ctx.siblingHasText &&
    (ctx.siblingVAlign === 'middle' || ctx.siblingVAlign === 'bottom');
  if (insideVerticalMerge || hasHeightCoupledCell) {
    return 'zero-height-cut-marker';
  }
  return 'in-cell-gap-band';
}

/**
 * Splits a paragraph's lines across pages using Typst `LineChild.need` lookahead:
 * - `keepLinesTogether` keeps the entire paragraph atomic when it fits on a fresh page.
 * - `widowControl` keeps 3-line paragraphs atomic (`freshCap >= 3`) and guarantees
 *   at least 2 orphan lines and 2 widow lines on splits when `totalLines >= 4 && freshCap >= 4`.
 */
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
      const canFitNext = need <= safeFresh;
      if (need <= rem) {
        placed += 1;
        idx += 1;
      } else if (placed === 0 && isFresh) {
        placed += 1;
        idx += 1;
      } else if (!canFitNext && rem >= 1) {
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

/**
 * Typst monotonic `column_balancing_height`: finds the smallest column height
 * `H` (bounded by `maxHeight`) that packs all block heights into `columnCount`
 * columns while preserving document order.
 */
export function balanceColumnBlocks(
  heights: readonly number[],
  columnCount: number,
  maxHeight: number
): {
  readonly balancedHeight: number;
  readonly columns: ReadonlyArray<readonly number[]>;
} {
  const cols = Math.max(1, Math.floor(columnCount));
  if (heights.length === 0) {
    return {
      balancedHeight: 0,
      columns: Array.from({ length: cols }, () => []),
    };
  }
  if (cols === 1) {
    const total = heights.reduce((sum, h) => sum + Math.max(0, h), 0);
    return {
      balancedHeight: Math.min(maxHeight, total),
      columns: [heights.map((_, idx) => idx)],
    };
  }

  const normalized = heights.map((h) => Math.max(0, h));
  const totalHeight = normalized.reduce((sum, h) => sum + h, 0);
  const maxBlock = Math.max(...normalized);

  const pack = (limit: number): number[][] | null => {
    const out: number[][] = Array.from({ length: cols }, () => []);
    let colIdx = 0;
    let colUsed = 0;

    for (let i = 0; i < normalized.length; i += 1) {
      const h = normalized[i];
      if (colUsed > 0 && colUsed + h > limit + EPSILON) {
        colIdx += 1;
        colUsed = 0;
        if (colIdx >= cols) return null;
      }
      out[colIdx].push(i);
      colUsed += h;
    }
    return out;
  };

  let lo = Math.max(maxBlock, totalHeight / cols);
  let hi = Math.max(lo, Math.min(maxHeight, totalHeight));

  const initialCols = pack(hi);
  if (!initialCols) {
    // Fallback when blocks exceed maxHeight across all columns: fill greedily up to maxHeight.
    const greedy: number[][] = Array.from({ length: cols }, () => []);
    let colIdx = 0;
    let colUsed = 0;
    for (let i = 0; i < normalized.length; i += 1) {
      const h = normalized[i];
      if (
        colUsed > 0 &&
        colUsed + h > maxHeight + EPSILON &&
        colIdx + 1 < cols
      ) {
        colIdx += 1;
        colUsed = 0;
      }
      greedy[colIdx].push(i);
      colUsed += h;
    }
    return { balancedHeight: maxHeight, columns: greedy };
  }

  let bestCols = initialCols;
  let bestHeight = hi;

  // Monotonic binary search to 0.5px precision (<= 16 iterations).
  for (let step = 0; step < 16 && hi - lo > 0.5; step += 1) {
    const mid = (lo + hi) / 2;
    const candidate = pack(mid);
    if (candidate) {
      bestCols = candidate;
      bestHeight = mid;
      hi = mid;
    } else {
      lo = mid;
    }
  }

  let actualMax = 0;
  for (const col of bestCols) {
    const colH = col.reduce((sum, idx) => sum + normalized[idx], 0);
    if (colH > actualMax) actualMax = colH;
  }

  return {
    balancedHeight: Math.min(bestHeight, actualMax),
    columns: bestCols,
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
  notes: readonly FlowSolverFootnote[],
  budget: NormalizedBudget
): number {
  if (notes.length === 0) return 0;
  let cost = 0;
  let count = existingCount;
  for (const note of notes) {
    cost +=
      count === 0 ? budget.footnoteSeparatorHeightPx : budget.footnoteGapPx;
    cost += Math.max(0, note.height);
    count += 1;
  }
  return cost;
}

function computeLineSplitForBlock(
  lines: readonly FlowLineBox[],
  remHeight: number,
  freshHeight: number,
  widowControl: boolean,
  keepLinesTogether: boolean
): {
  readonly keepCount: number;
  readonly nextChunks: readonly number[];
} | null {
  if (lines.length <= 1) return null;
  const avgLineH =
    lines.reduce((s, l) => s + Math.max(1, l.height), 0) / lines.length;
  if (avgLineH <= 0) return null;

  // Count how many leading lines actually fit within remHeight by exact bottom geometry.
  let fittingLines = 0;
  const baseTop = lines[0].top;
  for (const line of lines) {
    const bottom = line.top - baseTop + line.height;
    if (bottom <= remHeight + EPSILON) {
      fittingLines += 1;
    } else {
      break;
    }
  }
  const freshLines = Math.max(
    1,
    Math.floor((freshHeight + EPSILON) / avgLineH)
  );
  const chunks = splitParagraphLines(
    lines.length,
    fittingLines,
    freshLines,
    widowControl,
    keepLinesTogether
  );
  if (chunks.length <= 1) return null;
  return {
    keepCount: chunks[0],
    nextChunks: chunks,
  };
}

/** Optional footnote budget and checkpoint resume inputs for `solvePages`. */
export interface SolvePagesOptions {
  readonly budget?: FlowFootnoteBudget;
  readonly fromCheckpoint?: FlowCheckpoint;
  readonly maxIterations?: number;
  readonly previousResult?: FlowSolverResult;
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

/**
 * Pure headless Typst-grade pagination flow solver.
 * Handles `pageBreakBefore`, `pageBreakAfter`, `keepWithNext` sticky rollback with
 * deferred-note capacity safety, `keepLinesTogether`, `widowControl` lookahead,
 * coupled per-line footnotes, multi-section geometry, multi-column balancing, and
 * checkpoint-based incremental resume.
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

  let i = checkpoint ? checkpoint.blockIndex : 0;
  let deferredFns: FlowPlacedFootnote[] = checkpoint
    ? checkpoint.deferredFootnotes.slice()
    : [];
  const reservedFootnoteIds = new Set<string>(
    checkpoint ? checkpoint.reservedFootnoteIds : []
  );
  let activeSectionIndex = checkpoint
    ? checkpoint.sectionIndex
    : (blocks[0]?.sectionIndex ?? 0);
  let sectionPageIndex = checkpoint ? checkpoint.sectionPageIndex : 0;
  let nextPageTop = checkpoint ? checkpoint.pageTop : 0;

  const getSection = (secIdx: number): FlowSolverSection =>
    sections[Math.min(Math.max(0, secIdx), sections.length - 1)];

  const maxGuardSteps = Math.max(
    64,
    (blocks.length + deferredFns.length) * 4 + 32
  );
  let guardSteps = 0;

  while (i < blocks.length || deferredFns.length > 0) {
    guardSteps += 1;
    if (guardSteps > maxGuardSteps) {
      throw new Error(
        `solvePages exceeded max guard steps (${maxGuardSteps}) at block ${i}`
      );
    }

    if (i < blocks.length) {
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

    checkpoints.push({
      blockIndex: i,
      deferredFootnotes: deferredFns.slice(),
      pageIndex,
      pageTop,
      reservedFootnoteIds: Array.from(reservedFootnoteIds),
      sectionIndex: activeSectionIndex,
      sectionPageIndex,
    });

    let used = 0;
    let fnUsed = 0;
    let pageBlockIndices: number[] = [];
    let pageFns: FlowPlacedFootnote[] = [];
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
      } else {
        remainingDeferred.push(defFn);
      }
    }
    deferredFns = remainingDeferred;

    // Distinguish truly empty page (used === 0 && fnUsed === 0) from one carrying deferred notes.
    let pageHasRegionContent = fnUsed > 0;
    let pageHasBody = false;

    if (columnCount > 1 && i < blocks.length) {
      // Multi-column section page pass with `columnSpan: 'all'` balancing.
      const colWidth =
        (contentWidth - (columnCount - 1) * columnGap) / columnCount;
      const colBodyCap = Math.max(1, contentHeight - fnUsed);
      let bandTop = 0;

      while (i < blocks.length) {
        const b = blocks[i];
        const bSec = b.sectionIndex ?? 0;
        if (bSec !== activeSectionIndex) break;
        if (b.pageBreakBefore && pageHasBody) break;

        if (b.columnSpan === 'all') {
          const h = Math.max(0, b.height);
          if (bandTop + h > colBodyCap + EPSILON && pageHasBody) break;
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

        // Collect contiguous multi-column run until next `columnSpan: 'all'`, section change, or page overflow.
        const runStart = i;
        const runHeights: number[] = [];
        const remainingBandH = Math.max(1, colBodyCap - bandTop);
        let runTotalH = 0;

        while (i < blocks.length) {
          const cur = blocks[i];
          if ((cur.sectionIndex ?? 0) !== activeSectionIndex) break;
          if (cur.columnSpan === 'all') break;
          if (cur.pageBreakBefore && (pageHasBody || runHeights.length > 0)) {
            break;
          }
          const h = Math.max(0, cur.height);
          if (
            runHeights.length > 0 &&
            runTotalH + h > remainingBandH * columnCount + EPSILON
          ) {
            break;
          }
          runHeights.push(h);
          runTotalH += h;
          i += 1;
          if (cur.pageBreakAfter) break;
        }

        if (runHeights.length === 0) break;

        const balanced = balanceColumnBlocks(
          runHeights,
          columnCount,
          remainingBandH
        );
        let placedCount = 0;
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
            placedCount += 1;
          }
        }
        bandTop += balanced.balancedHeight;
        pageHasBody = true;
        pageHasRegionContent = true;
        if (placedCount < runHeights.length) {
          i = runStart + placedCount;
          break;
        }
        if (blocks[i - 1]?.pageBreakAfter) break;
        if (bandTop >= colBodyCap - EPSILON) break;
      }

      pages.push({
        blockIndices: pageBlockIndices,
        columnCount,
        contentHeight,
        contentLeft,
        contentTop,
        contentWidth,
        footnoteHeight: fnUsed,
        footnotes: pageFns,
        height: sec.pageHeight,
        index: pageIndex,
        sectionIndex: activeSectionIndex,
        sectionPageIndex,
        top: pageTop,
        width: sec.pageWidth,
      });
      nextPageTop = pageTop + sec.pageHeight + sec.pageGap;
      sectionPageIndex += 1;
      continue;
    }

    // 2. Single-column Typst Distributor flow loop.
    while (i < blocks.length) {
      const b = blocks[i];
      const bSec = b.sectionIndex ?? 0;
      if (bSec !== activeSectionIndex) break;

      if (b.pageBreakBefore && pageHasBody) {
        break;
      }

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
          // Fresh empty page: prevent infinite rollback loops if chain exceeds one page.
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

      // Check mid-paragraph line splitting when measured lines exist and block overflows.
      const overflowsBody = used + marginTop + height > bodyLimit + EPSILON;
      if (
        overflowsBody &&
        b.splittable &&
        !keepLines &&
        b.lines &&
        b.lines.length > 1
      ) {
        const remForBlock = Math.max(0, bodyLimit - (used + marginTop));
        const splitPlan = computeLineSplitForBlock(
          b.lines,
          remForBlock,
          contentHeight,
          widowControl,
          keepLines
        );
        if (splitPlan && splitPlan.keepCount > 0) {
          // Emit intra-block breaks spanning continuation pages.
          const lineBreaks: FlowLineBreakPlan[] = [];
          let lineCursor = 0;
          let targetPage = pageIndex;
          const totalGap = sec.pageHeight - contentHeight + sec.pageGap;

          for (let c = 0; c < splitPlan.nextChunks.length; c += 1) {
            const countInChunk = splitPlan.nextChunks[c];
            if (c > 0 && countInChunk > 0 && lineCursor < b.lines.length) {
              const firstLineOnNext = b.lines[lineCursor];
              const prevLine = b.lines[lineCursor - 1];
              const prevBottom = prevLine ? prevLine.top + prevLine.height : 0;
              const currentPageEnd =
                c === 1 ? bodyLimit - (used + marginTop) : contentHeight;
              const remainingToBottom = Math.max(
                0,
                currentPageEnd - (c === 1 ? prevBottom : 0)
              );
              const advance = Math.max(totalGap, remainingToBottom + totalGap);
              lineBreaks.push({
                advance,
                hyphen: Boolean(prevLine?.hyphenated),
                offset: firstLineOnNext.breakOffset,
                targetPageIndex: targetPage,
              });
            }
            lineCursor += countInChunk;
            targetPage += 1;
          }

          // Place footnotes cited in the kept lines on this page; defer continuation-line notes.
          const keptEndOffset =
            b.lines[splitPlan.keepCount]?.breakOffset ??
            Number.POSITIVE_INFINITY;
          const keptNotes: FlowSolverFootnote[] = [];
          const laterNotes: FlowSolverFootnote[] = [];
          for (const fn of blockNotes) {
            if ((fn.originOffset ?? 0) < keptEndOffset) {
              keptNotes.push(fn);
            } else {
              laterNotes.push(fn);
            }
          }
          const keptNotesCost = footnoteIncrementalHeight(
            pageFns.length,
            keptNotes,
            budget
          );
          if (
            keptNotes.length > 0 &&
            (fnUsed + keptNotesCost > fnCap + EPSILON ||
              used +
                marginTop +
                (b.lines[splitPlan.keepCount - 1].top +
                  b.lines[splitPlan.keepCount - 1].height) +
                fnUsed +
                keptNotesCost >
                contentHeight + EPSILON) &&
            pageHasRegionContent
          ) {
            // Citing line + footnote cannot fit on this page -> move block to next page.
            break;
          }

          for (const fn of keptNotes) {
            const overhead =
              pageFns.length === 0
                ? budget.footnoteSeparatorHeightPx
                : budget.footnoteGapPx;
            fnUsed += overhead + Math.max(0, fn.height);
            const placed: FlowPlacedFootnote = {
              height: Math.max(0, fn.height),
              id: fn.id,
              originBlockKey: b.key,
            };
            pageFns.push(placed);
            reservedFootnoteIds.add(fn.id);
          }
          for (const fn of laterNotes) {
            deferredFns.push({
              height: Math.max(0, fn.height),
              id: fn.id,
              originBlockKey: b.key,
            });
            reservedFootnoteIds.add(fn.id);
          }

          const endPageIndex = lineBreaks.at(-1)?.targetPageIndex ?? pageIndex;

          placements.push({
            blockIndex: i,
            columnIndex: 0,
            endPageIndex,
            height,
            key: b.key,
            left: contentLeft,
            lineBreaks,
            pageIndex,
            sectionIndex: activeSectionIndex,
            top: pageTop + contentTop + used + marginTop,
            width: contentWidth,
          });
          pageBlockIndices.push(i);
          used = contentHeight - fnUsed;
          pageHasBody = true;
          pageHasRegionContent = true;
          i += 1;
          if (!isSticky) {
            stickySnap = null;
            stickable = true;
          }
          break;
        }
      }

      if (overflowsBody && pageHasRegionContent) {
        break;
      }

      let fnMigrated = false;
      if (blockNotes.length > 0) {
        const fnFitsBudget = fnUsed + notesCost <= fnCap + EPSILON;
        const fnFitsBody =
          used + marginTop + height + fnUsed + notesCost <=
          contentHeight + EPSILON;
        if (fnFitsBudget && fnFitsBody) {
          for (const fn of blockNotes) {
            const overhead =
              pageFns.length === 0
                ? budget.footnoteSeparatorHeightPx
                : budget.footnoteGapPx;
            fnUsed += overhead + Math.max(0, fn.height);
            pageFns.push({
              height: Math.max(0, fn.height),
              id: fn.id,
              originBlockKey: b.key,
            });
            reservedFootnoteIds.add(fn.id);
          }
        } else if (pageHasRegionContent) {
          fnMigrated = true;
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

      if (fnMigrated) {
        break;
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

      if (b.pageBreakAfter) {
        break;
      }
    }

    // 3. Typst Distributor::sticky complete rollback when a sticky suffix ends the page.
    if (stickySnap !== null && i < blocks.length) {
      ({ blockIndex: i, fnUsed, pageBlockIndices, pageFns, used } = stickySnap);
      placements.length = stickySnap.placementsLen;
      deferredFns = stickySnap.deferredSnap;
      reservedFootnoteIds.clear();
      for (const id of stickySnap.reservedIdsSnap) {
        reservedFootnoteIds.add(id);
      }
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
      const h = Math.max(0, b.height);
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

    pages.push({
      blockIndices: pageBlockIndices,
      columnCount: 1,
      contentHeight,
      contentLeft,
      contentTop,
      contentWidth,
      footnoteHeight: fnUsed,
      footnotes: pageFns,
      height: sec.pageHeight,
      index: pageIndex,
      sectionIndex: activeSectionIndex,
      sectionPageIndex,
      top: pageTop,
      width: sec.pageWidth,
    });
    nextPageTop = pageTop + sec.pageHeight + sec.pageGap;
    sectionPageIndex += 1;
  }

  const lastPage = pages.at(-1);
  const totalHeight = lastPage ? lastPage.top + lastPage.height : 0;

  return {
    checkpoints,
    pages,
    placements,
    totalHeight,
  };
}
