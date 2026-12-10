import {
  balancePageColumns,
  type ColumnBalanceBlock,
} from './columns.internal';
import type {
  PageColumns,
  PageFlowBlock,
  PageFlowFootnote,
  PageLayoutColumn,
  PageLayoutColumnSeparator,
  PageLayoutPage,
  PagePlacedFootnote,
} from './index';
import {
  blockFlowFlags,
  EPSILON,
  type NormalizedPageInsertionBudget,
  type PageBreakEntry,
  solveAppliedMarginTop,
} from './slice-types.internal';

export type PendingFootnoteDeferral = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;

export type MutablePageInsertions = {
  footnoteHeight: number;
  footnotes: PagePlacedFootnote[];
  pageHasBody: boolean;
};

export const createEmptyPageInsertions = (): MutablePageInsertions => ({
  footnoteHeight: 0,
  footnotes: [],
  pageHasBody: false,
});

export const clonePageInsertions = (
  src: MutablePageInsertions
): MutablePageInsertions => ({
  footnoteHeight: src.footnoteHeight,
  footnotes: src.footnotes.slice(),
  pageHasBody: src.pageHasBody,
});

export const pageBodyStart = (page: PageLayoutPage): number =>
  page.top + page.contentRect.top;

export const pageBodyEnd = (
  page: PageLayoutPage,
  ins: MutablePageInsertions
): number =>
  page.top +
  page.contentRect.top +
  page.contentRect.height -
  ins.footnoteHeight;

const minBodyForPage = (
  contentHeight: number,
  budget: NormalizedPageInsertionBudget
): number =>
  Math.min(
    budget.minBodyHeightPx,
    Math.max(1, Math.floor(contentHeight * 0.25))
  );

export const remainingFootnoteBudget = (
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  budget: NormalizedPageInsertionBudget
): number => {
  const contentHeight = page.contentRect.height;
  const minBody = minBodyForPage(contentHeight, budget);
  const maxFn = Math.min(
    Math.floor(contentHeight * budget.maxFootnoteRatio),
    Math.max(0, contentHeight - minBody)
  );

  return Math.max(0, maxFn - ins.footnoteHeight);
};

export const incrementalFootnoteCost = (
  existingCount: number,
  addedHeights: readonly number[],
  budget: NormalizedPageInsertionBudget
): number => {
  let cost = 0;
  let count = existingCount;

  for (const rawHeight of addedHeights) {
    const h = Math.max(0, rawHeight ?? 0);

    cost +=
      count === 0
        ? budget.footnoteSeparatorHeightPx + h
        : budget.footnoteGapPx + h;
    count += 1;
  }

  return cost;
};

export const addPlacedFootnote = (
  ins: MutablePageInsertions,
  placed: PagePlacedFootnote,
  budget: NormalizedPageInsertionBudget
): void => {
  const cost =
    ins.footnotes.length === 0
      ? budget.footnoteSeparatorHeightPx + placed.height
      : budget.footnoteGapPx + placed.height;

  ins.footnotes.push(placed);
  ins.footnoteHeight += cost;
};

export const expandTransitiveFootnotes = (
  directFootnotes: readonly PageFlowFootnote[] | undefined,
  definitionCitations: ReadonlyMap<string, readonly PageFlowFootnote[]>,
  alreadyReserved: ReadonlySet<string>,
  originBlockKey: string
): Array<Readonly<{ fn: PageFlowFootnote; originBlockKey: string }>> => {
  if (!directFootnotes || directFootnotes.length === 0) return [];

  const result: Array<
    Readonly<{ fn: PageFlowFootnote; originBlockKey: string }>
  > = [];
  const seen = new Set<string>(alreadyReserved);
  const queue: PageFlowFootnote[] = [];

  for (const fn of directFootnotes) {
    if (!fn || seen.has(fn.id)) continue;
    seen.add(fn.id);
    result.push({ fn, originBlockKey });
    queue.push(fn);
  }

  let head = 0;

  while (head < queue.length) {
    const current = queue[head];

    head += 1;
    const nested = definitionCitations.get(current.id);

    if (!nested) continue;
    for (const child of nested) {
      if (!child || seen.has(child.id) || child.id === originBlockKey) continue;
      seen.add(child.id);
      const inherited: PageFlowFootnote = {
        ...child,
        ...(current.originTop !== undefined
          ? { originTop: current.originTop }
          : {}),
      };

      result.push({ fn: inherited, originBlockKey });
      queue.push(inherited);
    }
  }

  return result;
};

export type ColumnRunContext = {
  advanceAcrossOversizedBlock: (visualBottom: number) => number;
  advanceToFreshPage: (
    targetSectionIndex: number,
    resetSectionPage: boolean
  ) => void;
  blockBands: number[] | undefined;
  blockColumns: number[] | undefined;
  blockEndPages: number[];
  blockLefts: number[] | undefined;
  blockPages: number[];
  blockSectionIndices: number[] | undefined;
  blockTops: number[];
  blockWidths: number[] | undefined;
  budget: NormalizedPageInsertionBudget;
  collapsedMargins: number[];
  cursorY: number;
  definitionCitations: ReadonlyMap<string, readonly PageFlowFootnote[]>;
  deleteBreakTracked: (key: string) => void;
  domFlowBottom: number;
  flowFlags: number[];
  footnoteDeferralQueue: PendingFootnoteDeferral[];
  hasMultiColumn: boolean;
  heights: number[];
  items: readonly PageFlowBlock[];
  keys: string[];
  markFootnotePlaced: (id: string, pIdx: number) => void;
  markFootnoteReserved: (id: string) => void;
  nextSectionAfter: (blockIndex: number, fromSection: number) => number;
  pageIndex: number;
  pageInsertions: MutablePageInsertions[];
  pages: PageLayoutPage[];
  prevMarginBottoms: number[] | undefined;
  reservedFootnoteIds: ReadonlySet<string>;
  sectionIndex: number;
  sectionsPresent: boolean;
  setBreakTracked: (key: string, entry: PageBreakEntry) => void;
  trailingPaddings: number[];
  tryConvergeAtPageBoundary?: (blockIndex: number) => boolean;
  visitedBlocks: number;
};

const placeFootnoteOnPage = (
  ctx: ColumnRunContext,
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  fn: PageFlowFootnote,
  originBlockKey: string,
  forceProgress: boolean,
  bodyBottomPx?: number
): void => {
  const remBudget = remainingFootnoteBudget(page, ins, ctx.budget);
  const overhead =
    ins.footnotes.length === 0
      ? ctx.budget.footnoteSeparatorHeightPx
      : ctx.budget.footnoteGapPx;
  const h = Math.max(0, fn.height);
  const bodyLimit =
    page.top +
    page.contentRect.top +
    page.contentRect.height -
    ins.footnoteHeight;
  const freeBelowBody =
    bodyBottomPx !== undefined
      ? Math.max(0, bodyLimit - bodyBottomPx)
      : Math.max(0, bodyLimit - pageBodyStart(page));

  ctx.markFootnoteReserved(fn.id);

  if (
    (overhead + h <= remBudget + EPSILON &&
      overhead + h <= freeBelowBody + EPSILON) ||
    (forceProgress && !ins.pageHasBody && ins.footnotes.length === 0)
  ) {
    addPlacedFootnote(
      ins,
      Object.freeze({
        height: h,
        id: fn.id,
        originBlockKey,
      }),
      ctx.budget
    );
    ctx.markFootnotePlaced(fn.id, ctx.pageIndex);

    return;
  }

  ctx.footnoteDeferralQueue.push({
    height: h,
    id: fn.id,
    originBlockKey,
  });
};

/**
 * Single unified multi-column run placer supporting balanced/auto columns,
 * explicit `pageBreakBefore`, vertical CSS column-top break rules, band-index
 * offsetting across continuous bands, shrinking-prefix footnote reservation,
 * and automatic exclusion of cited footnote definitions from column body flow.
 */
export const placeMultiColumnRun = (
  ctx: ColumnRunContext,
  startIndex: number,
  sectionCols: PageColumns
): number => {
  const count = ctx.items.length;

  // Honor explicit `pageBreakBefore` at the head of a run when page has content.
  if (
    startIndex > 0 &&
    ctx.items[startIndex].pageBreakBefore &&
    ctx.pageInsertions[ctx.pageIndex].pageHasBody
  ) {
    ctx.advanceToFreshPage(ctx.sectionIndex, false);
  }

  // Collect maximal contiguous run of non-spanning, non-splittable blocks in this section.
  let runEnd = startIndex;

  while (runEnd < count) {
    const candidate = ctx.items[runEnd];

    if (
      (runEnd > startIndex && candidate.pageBreakBefore) ||
      candidate.columnSpan === 'all' ||
      candidate.splittable ||
      (ctx.sectionsPresent &&
        ctx.nextSectionAfter(runEnd, ctx.sectionIndex) !== ctx.sectionIndex)
    ) {
      break;
    }
    runEnd += 1;
  }

  let cur = startIndex;

  while (cur < runEnd) {
    if (
      !ctx.pageInsertions[ctx.pageIndex].pageHasBody &&
      ctx.tryConvergeAtPageBoundary?.(cur)
    ) {
      return count;
    }

    // Skip any block that is already a reserved/placed footnote definition.
    if (ctx.reservedFootnoteIds.has(ctx.items[cur].key)) {
      const defItem = ctx.items[cur];

      ctx.keys[cur] = defItem.key;
      ctx.heights[cur] = 0;
      ctx.collapsedMargins[cur] = 0;
      ctx.flowFlags[cur] = blockFlowFlags(defItem);
      ctx.trailingPaddings[cur] = 0;
      ctx.blockPages[cur] = ctx.pageIndex;
      ctx.blockEndPages[cur] = ctx.pageIndex;
      ctx.blockTops[cur] = ctx.pages[ctx.pageIndex]?.top ?? 0;
      if (ctx.blockLefts) {
        ctx.blockLefts[cur] = ctx.pages[ctx.pageIndex]?.contentRect.left ?? 0;
      }
      if (ctx.blockWidths) {
        ctx.blockWidths[cur] = ctx.pages[ctx.pageIndex]?.contentRect.width ?? 0;
      }
      if (ctx.blockColumns) ctx.blockColumns[cur] = 0;
      if (ctx.blockBands) ctx.blockBands[cur] = 0;
      if (ctx.blockSectionIndices) {
        ctx.blockSectionIndices[cur] = ctx.sectionIndex;
      }
      if (ctx.prevMarginBottoms) {
        ctx.prevMarginBottoms[cur] = defItem.prevMarginBottom ?? 0;
      }
      ctx.deleteBreakTracked(defItem.key);
      ctx.visitedBlocks += 1;
      cur += 1;
      continue;
    }

    const page = ctx.pages[ctx.pageIndex];
    const ins = ctx.pageInsertions[ctx.pageIndex];
    const bodyTop = pageBodyStart(page);
    const startY = ins.pageHasBody ? Math.max(bodyTop, ctx.cursorY) : bodyTop;
    const baseBandAvail = Math.max(0, pageBodyEnd(page, ins) - startY);

    // Bound per-page lookahead to keep multi-column placement strictly O(N).
    const lookaheadBudget =
      Math.max(baseBandAvail, page.contentRect.height) *
        (sectionCols.count + 1) +
      page.contentRect.height;
    let lookaheadEnd = cur;
    let accumMinHeight = 0;
    let sawDeepNegative = false;

    while (lookaheadEnd < runEnd) {
      const blk = ctx.items[lookaheadEnd];
      const h = Math.max(0, blk.height);
      // Leading margin on a column-top block is droppable; never let it trip lookahead early.
      const net = lookaheadEnd === cur ? h : h + blk.collapsedMarginTop;

      if (net < 0) sawDeepNegative = true;
      if (
        !sawDeepNegative &&
        lookaheadEnd > cur &&
        accumMinHeight > lookaheadBudget &&
        !ctx.items[lookaheadEnd - 1]?.keepWithNext
      ) {
        break;
      }
      accumMinHeight += Math.max(0, net);
      lookaheadEnd += 1;
    }

    let candidateEnd = Math.max(cur + 1, lookaheadEnd);
    let chosenPlan: ReturnType<typeof balancePageColumns> | null = null;
    let chosenBodyIndices: number[] = [];
    let chosenNotes: Array<
      Readonly<{ fn: PageFlowFootnote; originBlockKey: string }>
    > = [];
    let chosenConsumedEnd = cur;

    while (candidateEnd > cur) {
      const sliceNotes: Array<
        Readonly<{ fn: PageFlowFootnote; originBlockKey: string }>
      > = [];
      const localSeen = new Set<string>(ctx.reservedFootnoteIds);
      const bodyIndices: number[] = [];

      for (let b = cur; b < candidateEnd; b += 1) {
        const block = ctx.items[b];

        if (localSeen.has(block.key)) {
          continue;
        }
        bodyIndices.push(b);

        const expanded = expandTransitiveFootnotes(
          block.footnotes,
          ctx.definitionCitations,
          localSeen,
          block.key
        );

        for (const entry of expanded) {
          localSeen.add(entry.fn.id);
          sliceNotes.push(entry);
        }
      }

      const fnCost = incrementalFootnoteCost(
        ins.footnotes.length,
        sliceNotes.map((entry) => entry.fn.height),
        ctx.budget
      );
      const cappedFnCost = Math.min(
        fnCost,
        remainingFootnoteBudget(page, ins, ctx.budget)
      );
      const bandAvail = Math.max(0, baseBandAvail - cappedFnCost);
      const colBlocks: ColumnBalanceBlock[] = [];

      for (const b of bodyIndices) {
        const block = ctx.items[b];

        colBlocks.push({
          collapsedMarginTop: block.collapsedMarginTop,
          columnBreakBefore: block.columnBreakBefore,
          height: Math.max(0, block.height),
          keepWithNext: block.keepWithNext,
          key: block.key,
        });
      }

      const plan = balancePageColumns(colBlocks, {
        columns: sectionCols,
        contentWidth: page.contentRect.width,
        maxColumnHeight: bandAvail,
        originLeft: page.contentRect.left,
        originTop: startY - page.top,
        pageContentHeight: page.contentRect.height,
        pageHasContent: ins.pageHasBody,
      });

      if (sliceNotes.length === 0) {
        chosenPlan = plan;
        chosenBodyIndices = bodyIndices.slice(0, plan.consumedCount);
        chosenNotes = [];
        chosenConsumedEnd =
          plan.consumedCount > 0
            ? (bodyIndices[plan.consumedCount - 1] ?? cur) + 1
            : cur;
        break;
      }

      if (plan.consumedCount === 0 && ins.pageHasBody) {
        // Retry a shorter prefix before abandoning the current page so an
        // earlier block that fits without a later footnote stays on this page.
        if (candidateEnd > cur + 1) {
          candidateEnd -= 1;
          continue;
        }
        chosenPlan = plan;
        break;
      }

      if (
        plan.consumedCount >= bodyIndices.length ||
        candidateEnd === cur + 1
      ) {
        chosenPlan = plan;
        chosenBodyIndices = bodyIndices;
        chosenNotes = sliceNotes;
        chosenConsumedEnd = candidateEnd;
        break;
      }

      const lastFitBodyIdx = bodyIndices[Math.max(0, plan.consumedCount - 1)];

      candidateEnd = Math.max(cur + 1, lastFitBodyIdx + 1);
    }

    if (!chosenPlan || chosenPlan.consumedCount === 0) {
      if (ins.pageHasBody) {
        ctx.advanceToFreshPage(ctx.sectionIndex, false);
        continue;
      }

      // Page-top loop-breaker: force progress on 1 block.
      const forcedItem = ctx.items[cur];
      const forcedH = Math.max(0, forcedItem.height);
      const startPage = ctx.pageIndex;

      ctx.keys[cur] = forcedItem.key;
      ctx.heights[cur] = forcedH;
      ctx.collapsedMargins[cur] = forcedItem.collapsedMarginTop;
      ctx.flowFlags[cur] = blockFlowFlags(forcedItem);
      ctx.trailingPaddings[cur] = Math.max(0, forcedItem.trailingPadding ?? 0);
      ctx.blockPages[cur] = startPage;
      ctx.blockTops[cur] = startY;
      if (ctx.blockLefts) ctx.blockLefts[cur] = page.contentRect.left;
      if (ctx.blockWidths) ctx.blockWidths[cur] = page.contentRect.width;
      if (ctx.blockColumns) ctx.blockColumns[cur] = 0;
      if (ctx.blockBands) ctx.blockBands[cur] = 0;
      if (ctx.blockSectionIndices) {
        ctx.blockSectionIndices[cur] = ctx.sectionIndex;
      }
      if (ctx.prevMarginBottoms) {
        ctx.prevMarginBottoms[cur] = forcedItem.prevMarginBottom ?? 0;
      }

      ins.pageHasBody = true;
      ctx.cursorY = startY + forcedH;
      ctx.domFlowBottom = ctx.cursorY;

      const forcedNotes = expandTransitiveFootnotes(
        forcedItem.footnotes,
        ctx.definitionCitations,
        ctx.reservedFootnoteIds,
        forcedItem.key
      );

      for (const entry of forcedNotes) {
        if (ctx.reservedFootnoteIds.has(entry.fn.id)) continue;
        placeFootnoteOnPage(
          ctx,
          page,
          ins,
          entry.fn,
          entry.originBlockKey,
          false,
          ctx.cursorY
        );
      }

      ctx.blockEndPages[cur] = Math.max(
        startPage,
        ctx.advanceAcrossOversizedBlock(ctx.cursorY)
      );
      ctx.visitedBlocks += 1;
      cur += 1;
      continue;
    }

    // Offset band indices when appending a second band onto the same page.
    let bandOffset = 0;

    if (page.columns && page.columns.length > 0) {
      for (const existingCol of page.columns) {
        if (existingCol.bandIndex + 1 > bandOffset) {
          bandOffset = existingCol.bandIndex + 1;
        }
      }
    }

    const offsetColumns: PageLayoutColumn[] = chosenPlan.columns.map((col) =>
      bandOffset === 0
        ? col
        : Object.freeze({ ...col, bandIndex: col.bandIndex + bandOffset })
    );
    const offsetSeparators: PageLayoutColumnSeparator[] =
      chosenPlan.separatorLines.map((sep) =>
        bandOffset === 0
          ? sep
          : Object.freeze({ ...sep, bandIndex: sep.bandIndex + bandOffset })
      );

    const pageColumns: PageLayoutColumn[] = page.columns
      ? [...page.columns, ...offsetColumns]
      : offsetColumns;
    const pageSeparators: PageLayoutColumnSeparator[] = page.columnSeparators
      ? [...page.columnSeparators, ...offsetSeparators]
      : offsetSeparators;

    ctx.pages[ctx.pageIndex] = Object.freeze({
      ...page,
      columns: Object.freeze(pageColumns),
      ...(pageSeparators.length > 0
        ? { columnSeparators: Object.freeze(pageSeparators) }
        : {}),
    });

    const assignmentByBlockIdx = new Map<
      number,
      (typeof chosenPlan.assignments)[number]
    >();

    for (let p = 0; p < chosenPlan.consumedCount; p += 1) {
      const bIdx = chosenBodyIndices[p];
      const placement = chosenPlan.assignments[p];

      if (bIdx !== undefined && placement) {
        assignmentByBlockIdx.set(bIdx, placement);
      }
    }

    // Commit every block in `[cur, chosenConsumedEnd)` in document order,
    // emitting CSS vertical break margins so DOM flow matches assigned column tops.
    const bandStartPage = ctx.pageIndex;
    let maxBandBottom = startY;

    for (let bIdx = cur; bIdx < chosenConsumedEnd; bIdx += 1) {
      const bItem = ctx.items[bIdx];
      const placement = assignmentByBlockIdx.get(bIdx);

      if (!placement) {
        // Cited footnote definition excluded from column body flow.
        ctx.keys[bIdx] = bItem.key;
        ctx.heights[bIdx] = 0;
        ctx.collapsedMargins[bIdx] = 0;
        ctx.flowFlags[bIdx] = blockFlowFlags(bItem);
        ctx.trailingPaddings[bIdx] = 0;
        ctx.blockPages[bIdx] = bandStartPage;
        ctx.blockEndPages[bIdx] = bandStartPage;
        ctx.blockTops[bIdx] = page.top;
        if (ctx.blockLefts) ctx.blockLefts[bIdx] = page.contentRect.left;
        if (ctx.blockWidths) ctx.blockWidths[bIdx] = page.contentRect.width;
        if (ctx.blockColumns) ctx.blockColumns[bIdx] = 0;
        if (ctx.blockBands) ctx.blockBands[bIdx] = bandOffset;
        if (ctx.blockSectionIndices) {
          ctx.blockSectionIndices[bIdx] = ctx.sectionIndex;
        }
        if (ctx.prevMarginBottoms) {
          ctx.prevMarginBottoms[bIdx] = bItem.prevMarginBottom ?? 0;
        }
        ctx.deleteBreakTracked(bItem.key);
        ctx.visitedBlocks += 1;
        continue;
      }

      const targetTop = page.top + placement.top;
      const bHeight = Math.max(0, bItem.height);
      const flowBaseBottom = bIdx === 0 ? bodyTop : ctx.domFlowBottom;
      const flowNaturalTop = flowBaseBottom + bItem.collapsedMarginTop;
      const extraPush = targetTop - flowNaturalTop;

      if (bIdx > 0 && Math.abs(extraPush) > EPSILON) {
        const appliedMarginTop = solveAppliedMarginTop(
          bItem.prevMarginBottom ?? 0,
          targetTop - flowBaseBottom
        );

        ctx.setBreakTracked(bItem.key, {
          ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
          appliedMarginTop,
          extraPush,
          index: bIdx,
          key: bItem.key,
          pageIndex: bandStartPage,
        });
      } else {
        ctx.deleteBreakTracked(bItem.key);
      }

      ctx.keys[bIdx] = bItem.key;
      ctx.heights[bIdx] = bHeight;
      ctx.collapsedMargins[bIdx] = bItem.collapsedMarginTop;
      ctx.flowFlags[bIdx] = blockFlowFlags(bItem);
      ctx.trailingPaddings[bIdx] = Math.max(0, bItem.trailingPadding ?? 0);
      ctx.blockPages[bIdx] = bandStartPage;
      ctx.blockEndPages[bIdx] = bandStartPage;
      ctx.blockTops[bIdx] = targetTop;
      if (ctx.blockLefts) ctx.blockLefts[bIdx] = placement.left;
      if (ctx.blockWidths) ctx.blockWidths[bIdx] = placement.width;
      if (ctx.blockColumns) ctx.blockColumns[bIdx] = placement.columnIndex;
      if (ctx.blockBands) {
        ctx.blockBands[bIdx] = placement.bandIndex + bandOffset;
      }
      if (ctx.blockSectionIndices) {
        ctx.blockSectionIndices[bIdx] = ctx.sectionIndex;
      }
      if (ctx.prevMarginBottoms) {
        ctx.prevMarginBottoms[bIdx] = bItem.prevMarginBottom ?? 0;
      }
      ctx.domFlowBottom = targetTop + bHeight;
      if (targetTop + bHeight > maxBandBottom) {
        maxBandBottom = targetTop + bHeight;
      }
      ctx.visitedBlocks += 1;
    }

    ins.pageHasBody = true;
    ctx.cursorY = Math.max(startY + chosenPlan.bandHeight, maxBandBottom);

    // Place footnotes cited by blocks committed in this band without overlapping body.
    for (const entry of chosenNotes) {
      if (ctx.reservedFootnoteIds.has(entry.fn.id)) continue;
      placeFootnoteOnPage(
        ctx,
        ctx.pages[bandStartPage],
        ins,
        entry.fn,
        entry.originBlockKey,
        false,
        ctx.cursorY
      );
    }

    const endPage = ctx.advanceAcrossOversizedBlock(ctx.cursorY);

    if (endPage > bandStartPage) {
      for (let bIdx = cur; bIdx < chosenConsumedEnd; bIdx += 1) {
        const bBottom = (ctx.blockTops[bIdx] ?? 0) + (ctx.heights[bIdx] ?? 0);
        let bEndPage = bandStartPage;

        for (let p = bandStartPage + 1; p <= endPage; p += 1) {
          if (bBottom > pageBodyStart(ctx.pages[p]) + EPSILON) {
            bEndPage = p;
          }
        }
        ctx.blockEndPages[bIdx] = bEndPage;
      }
    }

    cur = chosenConsumedEnd;

    if (cur < runEnd) {
      ctx.advanceToFreshPage(ctx.sectionIndex, false);
    }
  }

  return runEnd;
};
