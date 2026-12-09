import {
  balancePageColumns,
  type ColumnBalanceBlock,
} from './columns.internal';
import {
  clampInt,
  type DistributionSnapshot,
  expandTransitiveFootnotes,
  FLOW_EPSILON,
  incrementalFootnoteCost,
  type MutablePageInsertions,
  type NormalizedPageInsertionBudget,
  pageBodyEnd,
  pageBodyStart,
  type PendingFootnoteSpill,
  placeSingleFootnoteOnPage,
  remainingFootnoteBudget,
  solveAppliedMarginTop,
} from './flow-budget.internal';
import type {
  PageColumns,
  PageFlowBlock,
  PageFlowFloat,
  PageFlowFootnote,
  PageLayoutColumn,
  PageLayoutColumnSeparator,
  PageLayoutPage,
  PageLineBox,
  PageLineBreak,
} from './index';
import { blockFlowFlags, type PageBreakEntry } from './page-slicer.internal';

export type FlowPlacementContext = {
  activeSticky: DistributionSnapshot | null;
  advanceToFreshPage: (
    targetSectionIndex: number,
    resetSectionPage: boolean
  ) => void;
  attachBlockFloats: (
    floats: readonly PageFlowFloat[] | undefined,
    originBlockKey: string,
    pIdx: number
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
  domFlowBottom: number;
  flowFlags: number[];
  footnoteSpillQueue: PendingFootnoteSpill[];
  hasMultiColumn: boolean;
  heights: number[];
  items: readonly PageFlowBlock[];
  keys: string[];
  lineBreaks: PageLineBreak[];
  markFootnotePlaced: (id: string, pIdx: number) => void;
  nextSectionAfter: (blockIndex: number, fromSection: number) => number;
  pageIndex: number;
  pageInsertions: MutablePageInsertions[];
  pages: PageLayoutPage[];
  placedFootnoteIds: ReadonlySet<string>;
  prevMarginBottoms: number[] | undefined;
  rollbackStickyChain: (snap: DistributionSnapshot) => number;
  sectionIndex: number;
  sectionsPresent: boolean;
  setBreakTracked: (key: string, entry: PageBreakEntry) => void;
  stickyChainBroken: boolean;
  trailingPaddings: number[];
  visitedBlocks: number;
};

/**
 * Place a contiguous multi-column run with monotonic shrinking-prefix footnote
 * reservation so footnotes cited in later columns never oscillate block count upward.
 */
export const placeMultiColumnFlowRun = (
  ctx: FlowPlacementContext,
  startIndex: number,
  sectionCols: PageColumns
): number => {
  ctx.activeSticky = null;
  ctx.stickyChainBroken = false;

  const { count } = { count: ctx.items.length };
  let runEnd = startIndex;

  while (runEnd < count) {
    const candidate = ctx.items[runEnd];

    if (
      ctx.placedFootnoteIds.has(candidate.key) ||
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
    const page = ctx.pages[ctx.pageIndex];
    const ins = ctx.pageInsertions[ctx.pageIndex];
    const bodyTop = pageBodyStart(page, ins);
    const startY = Math.max(bodyTop, ctx.cursorY);
    const baseBandAvail = Math.max(0, pageBodyEnd(page, ins) - startY);

    let candidateEnd = runEnd;
    let chosenPlan: ReturnType<typeof balancePageColumns> | null = null;
    let chosenNotes: PageFlowFootnote[] = [];

    while (candidateEnd > cur) {
      const sliceNotes: PageFlowFootnote[] = [];
      const localSeen = new Set<string>(ctx.placedFootnoteIds);

      for (let b = cur; b < candidateEnd; b += 1) {
        const expanded = expandTransitiveFootnotes(
          ctx.items[b].footnotes,
          ctx.definitionCitations,
          localSeen,
          ctx.items[b].key
        );

        for (const fn of expanded) {
          localSeen.add(fn.id);
          sliceNotes.push(fn);
        }
      }

      const fnCost = incrementalFootnoteCost(
        ins.footnotes.length,
        sliceNotes.map((n) => n.height),
        ctx.budget
      );
      const cappedFnCost = Math.min(
        fnCost,
        remainingFootnoteBudget(page, ins, ctx.budget)
      );
      const bandAvail = Math.max(0, baseBandAvail - cappedFnCost);
      const colBlocks: ColumnBalanceBlock[] = [];

      for (let b = cur; b < candidateEnd; b += 1) {
        colBlocks.push({
          collapsedMarginTop: ctx.items[b].collapsedMarginTop,
          columnBreakBefore: ctx.items[b].columnBreakBefore,
          height: Math.max(0, ctx.items[b].height),
          keepWithNext: ctx.items[b].keepWithNext,
          key: ctx.items[b].key,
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

      if (plan.consumedCount === 0 && ins.pageHasBody) {
        chosenPlan = plan;
        break;
      }

      if (
        plan.consumedCount >= candidateEnd - cur ||
        candidateEnd === cur + 1
      ) {
        chosenPlan = plan;
        chosenNotes = sliceNotes;
        break;
      }

      candidateEnd = cur + Math.max(1, plan.consumedCount);
    }

    if (!chosenPlan || chosenPlan.consumedCount === 0) {
      if (ins.pageHasBody) {
        ctx.advanceToFreshPage(ctx.sectionIndex, false);
        continue;
      }
      // Page-top loop-breaker: force progress on 1 block if column budget is zero.
      const forcedItem = ctx.items[cur];

      ctx.keys[cur] = forcedItem.key;
      ctx.heights[cur] = Math.max(0, forcedItem.height);
      ctx.collapsedMargins[cur] = forcedItem.collapsedMarginTop;
      ctx.flowFlags[cur] = blockFlowFlags(forcedItem);
      ctx.trailingPaddings[cur] = Math.max(0, forcedItem.trailingPadding ?? 0);
      ctx.blockPages[cur] = ctx.pageIndex;
      ctx.blockEndPages[cur] = ctx.pageIndex;
      ctx.blockTops[cur] = startY;
      ins.pageHasBody = true;
      ctx.cursorY = startY + Math.max(0, forcedItem.height);
      ctx.domFlowBottom = Math.max(ctx.domFlowBottom, ctx.cursorY);
      ctx.visitedBlocks += 1;
      cur += 1;
      continue;
    }

    const { consumedCount } = chosenPlan;
    const pageColumns: PageLayoutColumn[] = page.columns
      ? [...page.columns, ...chosenPlan.columns]
      : [...chosenPlan.columns];
    const pageSeparators: PageLayoutColumnSeparator[] = page.columnSeparators
      ? [...page.columnSeparators, ...chosenPlan.separatorLines]
      : [...chosenPlan.separatorLines];

    ctx.pages[ctx.pageIndex] = Object.freeze({
      ...page,
      columns: Object.freeze(pageColumns),
      ...(pageSeparators.length > 0
        ? { columnSeparators: Object.freeze(pageSeparators) }
        : {}),
    });

    for (let p = 0; p < consumedCount; p += 1) {
      const bIdx = cur + p;
      const bItem = ctx.items[bIdx];
      const placement = chosenPlan.assignments[p];
      const targetTop = page.top + (placement?.top ?? startY - page.top);

      ctx.keys[bIdx] = bItem.key;
      ctx.heights[bIdx] = Math.max(0, bItem.height);
      ctx.collapsedMargins[bIdx] = bItem.collapsedMarginTop;
      ctx.flowFlags[bIdx] = blockFlowFlags(bItem);
      ctx.trailingPaddings[bIdx] = Math.max(0, bItem.trailingPadding ?? 0);
      ctx.blockPages[bIdx] = ctx.pageIndex;
      ctx.blockEndPages[bIdx] = ctx.pageIndex;
      ctx.blockTops[bIdx] = targetTop;
      if (ctx.blockLefts) {
        ctx.blockLefts[bIdx] = placement?.left ?? page.contentRect.left;
      }
      if (ctx.blockWidths) {
        ctx.blockWidths[bIdx] = placement?.width ?? page.contentRect.width;
      }
      if (ctx.blockColumns) {
        ctx.blockColumns[bIdx] = placement?.columnIndex ?? 0;
      }
      if (ctx.blockBands) ctx.blockBands[bIdx] = placement?.bandIndex ?? 0;
      if (ctx.blockSectionIndices) {
        ctx.blockSectionIndices[bIdx] = ctx.sectionIndex;
      }
      if (ctx.prevMarginBottoms) {
        ctx.prevMarginBottoms[bIdx] = bItem.prevMarginBottom ?? 0;
      }
      ctx.visitedBlocks += 1;
    }

    for (const fn of chosenNotes) {
      if (ctx.placedFootnoteIds.has(fn.id)) continue;
      const spill = placeSingleFootnoteOnPage(
        ctx.pages[ctx.pageIndex],
        ins,
        fn,
        ctx.items[cur].key,
        !ins.pageHasBody,
        ctx.budget
      );

      ctx.markFootnotePlaced(fn.id, ctx.pageIndex);
      if (spill) ctx.footnoteSpillQueue.push(spill);
    }

    ins.pageHasBody = true;
    ctx.cursorY = startY + chosenPlan.bandHeight;
    ctx.domFlowBottom = Math.max(ctx.domFlowBottom, ctx.cursorY);
    cur += consumedCount;

    if (cur < runEnd) {
      ctx.advanceToFreshPage(ctx.sectionIndex, false);
    }
  }

  return runEnd;
};

/**
 * Place a line-fragmentable paragraph using greatest-legal-prefix Relayout,
 * interactive orphans/widows enforcement, MigrateOrigin, and page-top loop-breaker.
 * Returns the restart block index on sticky-chain rollback, or `null` when placed.
 */
export const placeLineFragmentedBlock = (
  ctx: FlowPlacementContext,
  i: number,
  item: PageFlowBlock,
  lines: readonly PageLineBox[],
  allBlockNotes: readonly PageFlowFootnote[],
  opts: {
    collapsedMarginTop: number;
    flowBaseBottom: number;
    flowNaturalTop: number;
    naturalTop: number;
    sectionForcedNewPage: boolean;
  }
): number | null => {
  const totalLines = lines.length;
  const orphans = clampInt(
    item.orphans,
    ctx.budget.defaultOrphans,
    1,
    totalLines
  );
  const widows = clampInt(item.widows, ctx.budget.defaultWidows, 1, totalLines);

  let lineCursor = 0;
  let fragTop = opts.naturalTop;
  let startAssignedPage = ctx.pageIndex;
  let startAssignedTop = opts.naturalTop;
  const pendingBlockNotes = allBlockNotes.slice();

  const notesForRange = (
    startLine: number,
    endLine: number,
    includeTail: boolean
  ): PageFlowFootnote[] => {
    const picked: PageFlowFootnote[] = [];

    for (const fn of pendingBlockNotes) {
      if (ctx.placedFootnoteIds.has(fn.id)) continue;
      const lineIdx = Math.max(
        0,
        Math.min(totalLines - 1, fn.originLineIndex ?? 0)
      );

      if (
        (lineIdx >= startLine && lineIdx < endLine) ||
        (includeTail && lineIdx >= endLine)
      ) {
        picked.push(fn);
      }
    }

    return picked;
  };

  while (lineCursor < totalLines) {
    const pPage = ctx.pages[ctx.pageIndex];
    const pIns = ctx.pageInsertions[ctx.pageIndex];
    const pBodyStart = pageBodyStart(pPage, pIns);
    const pBodyEnd = pageBodyEnd(pPage, pIns);
    const avail = pBodyEnd - fragTop;
    const remFnBudget = remainingFootnoteBudget(pPage, pIns, ctx.budget);
    const remainingLines = totalLines - lineCursor;
    const firstLineTop = lines[lineCursor].top;

    // Greatest-legal-prefix scan (monotone downward): eliminates 2-state
    // footnote-reserve oscillation and finds exact legal splits.
    let maxK = 0;

    for (let k = remainingLines; k >= 1; k -= 1) {
      const lastLine = lines[lineCursor + k - 1];
      const prefixHeight =
        lastLine.top + Math.max(0, lastLine.height) - firstLineTop;
      const rangeNotes = notesForRange(
        lineCursor,
        lineCursor + k,
        lineCursor + k === totalLines
      );
      const fnCost = incrementalFootnoteCost(
        pIns.footnotes.length,
        rangeNotes.map((n) => n.height),
        ctx.budget
      );

      if (
        fnCost <= remFnBudget + FLOW_EPSILON &&
        prefixHeight + fnCost <= avail + FLOW_EPSILON
      ) {
        maxK = k;
        break;
      }
    }

    let commitK = maxK;
    let forceSpillFootnotes = false;

    if (maxK === remainingLines) {
      commitK = remainingLines;
    } else if (maxK === 0) {
      if (lineCursor === 0 && pIns.pageHasBody) {
        if (ctx.activeSticky) {
          return ctx.rollbackStickyChain(ctx.activeSticky);
        }
        ctx.advanceToFreshPage(ctx.sectionIndex, false);
        fragTop = pageBodyStart(
          ctx.pages[ctx.pageIndex],
          ctx.pageInsertions[ctx.pageIndex]
        );
        startAssignedPage = ctx.pageIndex;
        startAssignedTop = fragTop;
        continue;
      }

      // Page-top loop-breaker: fit maximum lines ignoring footnote cost
      // (at least 1 line) and spill overflowing footnotes to next page.
      let rawFit = 0;

      for (let k = remainingLines; k >= 1; k -= 1) {
        const lastLine = lines[lineCursor + k - 1];
        const prefixHeight =
          lastLine.top + Math.max(0, lastLine.height) - firstLineTop;

        if (prefixHeight <= avail + FLOW_EPSILON) {
          rawFit = k;
          break;
        }
      }
      commitK = Math.max(1, rawFit);
      forceSpillFootnotes = true;
    } else {
      const tailLines = totalLines - (lineCursor + maxK);

      if (tailLines < widows) {
        const pulledK = remainingLines - widows;
        const minRequired = lineCursor === 0 ? orphans : 1;

        if (pulledK >= minRequired) {
          commitK = pulledK;
        } else if (lineCursor === 0 && pIns.pageHasBody) {
          if (ctx.activeSticky) {
            return ctx.rollbackStickyChain(ctx.activeSticky);
          }
          ctx.advanceToFreshPage(ctx.sectionIndex, false);
          fragTop = pageBodyStart(
            ctx.pages[ctx.pageIndex],
            ctx.pageInsertions[ctx.pageIndex]
          );
          startAssignedPage = ctx.pageIndex;
          startAssignedTop = fragTop;
          continue;
        } else {
          commitK = Math.max(1, maxK);
        }
      } else if (lineCursor === 0 && maxK < orphans) {
        if (pIns.pageHasBody) {
          if (ctx.activeSticky) {
            return ctx.rollbackStickyChain(ctx.activeSticky);
          }
          ctx.advanceToFreshPage(ctx.sectionIndex, false);
          fragTop = pageBodyStart(
            ctx.pages[ctx.pageIndex],
            ctx.pageInsertions[ctx.pageIndex]
          );
          startAssignedPage = ctx.pageIndex;
          startAssignedTop = fragTop;
          continue;
        }
        commitK = Math.max(1, maxK);
      }
    }

    if (lineCursor === 0) {
      startAssignedPage = ctx.pageIndex;
      startAssignedTop = fragTop;
      if (
        i > 0 &&
        (opts.sectionForcedNewPage ||
          startAssignedPage > ctx.blockPages[i - 1] ||
          startAssignedTop > opts.flowNaturalTop + FLOW_EPSILON ||
          startAssignedTop < pBodyStart - FLOW_EPSILON)
      ) {
        const extraPush = startAssignedTop - opts.flowNaturalTop;

        if (Math.abs(extraPush) > FLOW_EPSILON || opts.sectionForcedNewPage) {
          const appliedMarginTop = ctx.hasMultiColumn
            ? solveAppliedMarginTop(
                item.prevMarginBottom ?? 0,
                startAssignedTop - opts.flowBaseBottom
              )
            : opts.collapsedMarginTop + extraPush;

          ctx.setBreakTracked(item.key, {
            ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
            appliedMarginTop,
            extraPush,
            index: i,
            key: item.key,
            pageIndex: startAssignedPage,
            targetTop: startAssignedTop,
          });
        }
      }
    }

    const commitEnd = lineCursor + commitK;
    const lastCommittedLine = lines[commitEnd - 1];
    const committedHeight =
      lastCommittedLine.top +
      Math.max(0, lastCommittedLine.height) -
      firstLineTop;
    const committedNotes = notesForRange(
      lineCursor,
      commitEnd,
      commitEnd === totalLines
    );

    for (const fn of committedNotes) {
      if (ctx.placedFootnoteIds.has(fn.id)) continue;
      const spill = placeSingleFootnoteOnPage(
        pPage,
        pIns,
        fn,
        item.key,
        forceSpillFootnotes || !pIns.pageHasBody,
        ctx.budget
      );

      ctx.markFootnotePlaced(fn.id, ctx.pageIndex);
      if (spill) {
        ctx.footnoteSpillQueue.push(spill);
      }
    }

    pIns.pageHasBody = true;
    ctx.cursorY = fragTop + committedHeight;
    lineCursor = commitEnd;

    if (lineCursor < totalLines) {
      const naturalContTop = fragTop + (lines[lineCursor].top - firstLineTop);

      ctx.advanceToFreshPage(ctx.sectionIndex, false);
      const nextBodyTop = pageBodyStart(
        ctx.pages[ctx.pageIndex],
        ctx.pageInsertions[ctx.pageIndex]
      );
      const gapHeight = Math.max(0, nextBodyTop - naturalContTop);

      ctx.lineBreaks.push(
        Object.freeze({
          blockKey: item.key,
          ...(lines[lineCursor].breakOffset !== undefined
            ? { breakOffset: lines[lineCursor].breakOffset }
            : {}),
          gapHeight,
          lineIndex: lineCursor,
          pageIndex: ctx.pageIndex,
          targetTop: nextBodyTop,
        })
      );
      fragTop = nextBodyTop;
    }
  }

  ctx.blockPages[i] = startAssignedPage;
  ctx.blockEndPages[i] = ctx.pageIndex;
  ctx.blockTops[i] = startAssignedTop;
  if (ctx.blockLefts) {
    ctx.blockLefts[i] = ctx.pages[startAssignedPage].contentRect.left;
  }
  if (ctx.blockWidths) {
    ctx.blockWidths[i] = ctx.pages[startAssignedPage].contentRect.width;
  }
  if (ctx.blockColumns) ctx.blockColumns[i] = 0;
  if (ctx.blockBands) ctx.blockBands[i] = 0;
  if (ctx.blockSectionIndices) ctx.blockSectionIndices[i] = ctx.sectionIndex;
  ctx.domFlowBottom = ctx.cursorY;

  ctx.attachBlockFloats(item.floats, item.key, ctx.pageIndex);
  if (!item.keepWithNext) {
    ctx.activeSticky = null;
    ctx.stickyChainBroken = false;
  }

  return null;
};
