import {
  addPlacedFloat,
  availableFloatBudgetForPage,
  clonePageInsertions,
  createEmptyPageInsertions,
  DEFAULT_PAGE_INSERTION_BUDGET,
  type DistributionSnapshot,
  drainPendingInsertionsOnFreshPage,
  expandTransitiveFootnotes,
  finalizePageInsertions,
  FLOW_EPSILON,
  type FlowPageSliceResult,
  hasFlowBlockExtensions,
  incrementalFootnoteCost,
  isFlowPageSliceResult,
  type MutablePageInsertions,
  normalizePageInsertionBudget,
  pageBodyEnd,
  pageBodyStart,
  type PendingFloat,
  placeSingleFootnoteOnPage,
  remainingFootnoteBudget,
  solveAppliedMarginTop,
} from './flow-budget.internal';
import {
  type FlowPlacementContext,
  placeLineFragmentedBlock,
  placeMultiColumnFlowRun,
} from './flow-placement.internal';
import type {
  PageFlowBlock,
  PageFlowFloat,
  PageFlowFootnote,
  PageInsertionBudget,
  PageLayoutPage,
  PageLineBreak,
  PageSettings,
} from './index';
import {
  blockFlowFlags,
  createPageLayoutPage,
  type PageBreakEntry,
  type ResolvedPageMetrics,
  resolveSectionPageMetrics,
} from './page-slicer.internal';

export {
  DEFAULT_PAGE_INSERTION_BUDGET,
  type FlowPageSliceResult,
  hasFlowBlockExtensions,
  isFlowPageSliceResult,
};

/**
 * Compute page breaks, per-page footnote/float insertions, line-level paragraph
 * fragmentation (`orphans`/`widows`), and `DistributionSnapshot` sticky-chain
 * rollback with guaranteed monotonic termination.
 */
export const computeFlowPageBreaks = (
  items: readonly PageFlowBlock[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings,
  budgetInput?: PageInsertionBudget
): FlowPageSliceResult => {
  const budget = normalizePageInsertionBudget(budgetInput);
  const sections =
    settings?.sections && settings.sections.length > 0
      ? settings.sections
      : undefined;
  const sectionMetricsCache: ResolvedPageMetrics[] = [];
  const getSectionMetrics = (sIdx: number): ResolvedPageMetrics => {
    const cached = sectionMetricsCache[sIdx];

    if (cached) return cached;
    const resolved =
      sections && settings
        ? resolveSectionPageMetrics(settings, sIdx, metrics.pageGap)
        : metrics;

    sectionMetricsCache[sIdx] = resolved;

    return resolved;
  };
  const nextSectionAfter = (
    blockIndex: number,
    fromSection: number
  ): number => {
    if (!sections) return 0;
    let s = fromSection;

    while (s < sections.length - 1) {
      const boundary = sections[s]?.afterBlockIndex;

      if (boundary !== undefined && blockIndex > boundary) {
        s += 1;
      } else {
        break;
      }
    }

    return s;
  };
  const sectionTransitionForcesPageBreak = (
    fromSection: number,
    toSection: number
  ): boolean => {
    if (!sections || toSection <= fromSection) return false;
    for (let s = fromSection + 1; s <= toSection; s += 1) {
      const bt = sections[s]?.breakType ?? 'nextPage';

      if (bt !== 'continuous') return true;
    }

    return false;
  };

  // Pre-index citations declared inside footnote definition blocks so transitive
  // citations enqueue on the same page as their citing footnote.
  const definitionCitations = new Map<string, readonly PageFlowFootnote[]>();

  for (const it of items) {
    if (it.footnotes && it.footnotes.length > 0) {
      definitionCitations.set(it.key, it.footnotes);
    }
  }

  const count = items.length;
  const keys = new Array<string>(count);
  const heights = new Array<number>(count);
  const collapsedMargins = new Array<number>(count);
  const flowFlags = new Array<number>(count);
  const blockPages = new Array<number>(count);
  const blockEndPages = new Array<number>(count);
  const blockTops = new Array<number>(count);
  const trailingPaddings = new Array<number>(count);
  const breaksByKey = new Map<string, PageBreakEntry>();
  const lineBreaks: PageLineBreak[] = [];
  const placedFootnoteIds = new Set<string>();
  const placedInsertionPages = new Map<string, number>();

  let hasMultiColumn = Boolean(settings?.columns && settings.columns.count > 1);

  if (!hasMultiColumn && sections) {
    for (const section of sections) {
      const cols = section?.columns ?? settings?.columns;

      if (cols && cols.count > 1) {
        hasMultiColumn = true;
        break;
      }
    }
  }

  const blockLefts = hasMultiColumn ? new Array<number>(count) : undefined;
  const blockWidths = hasMultiColumn ? new Array<number>(count) : undefined;
  const blockColumns = hasMultiColumn ? new Array<number>(count) : undefined;
  const blockBands = hasMultiColumn ? new Array<number>(count) : undefined;
  const blockSectionIndices =
    sections || hasMultiColumn ? new Array<number>(count) : undefined;
  const prevMarginBottoms = hasMultiColumn
    ? new Array<number>(count)
    : undefined;

  const pages: PageLayoutPage[] = [];
  const pageInsertions: MutablePageInsertions[] = [];
  const ensurePage = (
    pIdx: number,
    sIdx: number,
    sPageIdx: number,
    pMetrics: ResolvedPageMetrics
  ): PageLayoutPage => {
    while (pages.length <= pIdx) {
      const idx = pages.length;
      const top =
        idx === 0
          ? 0
          : pages[idx - 1].top + pages[idx - 1].height + pMetrics.pageGap;

      pages.push(
        createPageLayoutPage(
          idx,
          top,
          pMetrics,
          idx === pIdx ? sIdx : (pages[idx - 1]?.sectionIndex ?? 0),
          idx === pIdx ? sPageIdx : (pages[idx - 1]?.sectionPageIndex ?? 0) + 1
        )
      );
      pageInsertions.push(createEmptyPageInsertions());
    }

    return pages[pIdx];
  };

  let deferredFloats: PendingFloat[] = [];
  let sectionPageIndex = 0;
  let currentMetrics = getSectionMetrics(0);

  ensurePage(0, 0, 0, currentMetrics);
  const initialCursorY = pageBodyStart(pages[0], pageInsertions[0]);

  const drainPendingOnFreshPage = (pIdx: number) => {
    const drained = drainPendingInsertionsOnFreshPage({
      budget,
      deferredFloats,
      footnoteSpillQueue: ctx.footnoteSpillQueue,
      ins: pageInsertions[pIdx],
      pIdx,
      page: pages[pIdx],
      placedInsertionPages,
    });

    ctx.footnoteSpillQueue = drained.footnoteSpillQueue;
    ({ deferredFloats } = drained);
  };

  const setBreakTracked = (key: string, entry: PageBreakEntry) => {
    if (ctx.activeSticky && !ctx.activeSticky.breaksSnapshot.has(key)) {
      ctx.activeSticky.breaksSnapshot.set(key, breaksByKey.get(key));
    }
    breaksByKey.set(key, entry);
  };

  const deleteBreakTracked = (key: string) => {
    if (ctx.activeSticky && !ctx.activeSticky.breaksSnapshot.has(key)) {
      ctx.activeSticky.breaksSnapshot.set(key, breaksByKey.get(key));
    }
    breaksByKey.delete(key);
  };

  const markFootnotePlaced = (id: string, pIdx: number) => {
    if (!placedFootnoteIds.has(id)) {
      placedFootnoteIds.add(id);
      if (ctx.activeSticky) {
        ctx.activeSticky.placedFootnoteIdsAdded.push(id);
      }
    }
    if (!placedInsertionPages.has(id)) {
      placedInsertionPages.set(id, pIdx);
      if (ctx.activeSticky) {
        ctx.activeSticky.placedInsertionPagesAdded.push(id);
      }
    }
  };

  const rollbackStickyChain = (snap: DistributionSnapshot): number => {
    ctx.activeSticky = null;
    ctx.stickyChainBroken = true;

    pages.length = snap.pagesLength;
    pageInsertions.length = snap.pagesLength;
    pageInsertions[snap.pageIndex] = clonePageInsertions(snap.pageInsertions);
    ctx.footnoteSpillQueue = snap.footnoteSpillQueue.slice();
    deferredFloats = snap.deferredFloats.slice();
    lineBreaks.length = snap.lineBreaksLength;

    for (const id of snap.placedFootnoteIdsAdded) {
      placedFootnoteIds.delete(id);
    }
    for (const id of snap.placedInsertionPagesAdded) {
      placedInsertionPages.delete(id);
    }
    for (const [k, prevEntry] of snap.breaksSnapshot) {
      if (prevEntry === undefined) {
        breaksByKey.delete(k);
      } else {
        breaksByKey.set(k, prevEntry);
      }
    }
    for (const [idx, prevP] of snap.blockPagesSnapshot) {
      blockPages[idx] = prevP;
      blockEndPages[idx] = snap.blockEndPagesSnapshot.get(idx) ?? prevP;
      blockTops[idx] = snap.blockTopsSnapshot.get(idx) ?? 0;
    }

    ctx.domFlowBottom = snap.domFlowBottom;
    ctx.sectionIndex = snap.sectionIndex;
    currentMetrics = getSectionMetrics(ctx.sectionIndex);
    ctx.pageIndex = snap.pageIndex + 1;
    sectionPageIndex = snap.sectionPageIndex + 1;
    const nextPage = ensurePage(
      ctx.pageIndex,
      ctx.sectionIndex,
      sectionPageIndex,
      currentMetrics
    );

    drainPendingOnFreshPage(ctx.pageIndex);
    ctx.cursorY = pageBodyStart(nextPage, pageInsertions[ctx.pageIndex]);

    return snap.startBlockIndex;
  };

  const advanceToFreshPage = (
    targetSectionIndex: number,
    resetSectionPage: boolean
  ) => {
    ctx.pageIndex += 1;
    ctx.sectionIndex = targetSectionIndex;
    sectionPageIndex = resetSectionPage ? 0 : sectionPageIndex + 1;
    currentMetrics = getSectionMetrics(ctx.sectionIndex);
    const nextPage = ensurePage(
      ctx.pageIndex,
      ctx.sectionIndex,
      sectionPageIndex,
      currentMetrics
    );

    drainPendingOnFreshPage(ctx.pageIndex);
    ctx.cursorY = pageBodyStart(nextPage, pageInsertions[ctx.pageIndex]);
  };

  const attachBlockFloats = (
    floats: readonly PageFlowFloat[] | undefined,
    originBlockKey: string,
    pIdx: number
  ) => {
    if (!floats || floats.length === 0) return;

    const page = pages[pIdx];
    const ins = pageInsertions[pIdx];

    for (const raw of floats) {
      const fl: PendingFloat = {
        clearancePx: Math.max(0, raw.clearancePx ?? budget.floatGapPx),
        height: Math.max(0, raw.height),
        id: raw.id,
        originBlockKey,
        placement: raw.placement,
      };
      const cost = fl.height + fl.clearancePx;
      const avail = availableFloatBudgetForPage(page, ins, budget);

      if (fl.placement === 'bottom') {
        const nextBottom = pageBodyEnd(page, ins) - cost;

        if (
          cost <= avail + FLOW_EPSILON &&
          ctx.cursorY <= nextBottom + FLOW_EPSILON
        ) {
          addPlacedFloat(page, ins, fl, budget);
        } else {
          deferredFloats.push(fl);
        }
      } else if (!ins.pageHasBody && cost <= avail + FLOW_EPSILON) {
        addPlacedFloat(page, ins, fl, budget);
        ctx.cursorY = Math.max(ctx.cursorY, pageBodyStart(page, ins));
      } else {
        // Top float triggered after body content committed defers monotonically
        // to the top of the next page (zero backward displacement / oscillation).
        deferredFloats.push(fl);
      }
    }
  };

  const ctx: FlowPlacementContext = {
    activeSticky: null,
    advanceToFreshPage,
    attachBlockFloats,
    blockBands,
    blockColumns,
    blockEndPages,
    blockLefts,
    blockPages,
    blockSectionIndices,
    blockTops,
    blockWidths,
    budget,
    collapsedMargins,
    cursorY: initialCursorY,
    definitionCitations,
    domFlowBottom: initialCursorY,
    flowFlags,
    footnoteSpillQueue: [],
    hasMultiColumn,
    heights,
    items,
    keys,
    lineBreaks,
    markFootnotePlaced,
    nextSectionAfter,
    pageIndex: 0,
    pageInsertions,
    pages,
    placedFootnoteIds,
    prevMarginBottoms,
    rollbackStickyChain,
    sectionIndex: 0,
    sectionsPresent: Boolean(sections),
    setBreakTracked,
    stickyChainBroken: false,
    trailingPaddings,
    visitedBlocks: 0,
  };

  const recordSnapshotOverride = (
    idx: number,
    prevPage: number,
    prevEndPage: number,
    prevTop: number
  ) => {
    if (!ctx.activeSticky) return;
    if (!ctx.activeSticky.blockPagesSnapshot.has(idx)) {
      ctx.activeSticky.blockPagesSnapshot.set(idx, prevPage);
      ctx.activeSticky.blockEndPagesSnapshot.set(idx, prevEndPage);
      ctx.activeSticky.blockTopsSnapshot.set(idx, prevTop);
    }
  };

  const getSectionColumns = (sIdx: number) =>
    sections
      ? (sections[sIdx]?.columns ?? settings?.columns)
      : settings?.columns;

  for (let i = 0; i < count; i += 1) {
    const item = items[i];
    const prevBlockPage = blockPages[i] ?? 0;
    const prevBlockEnd = blockEndPages[i] ?? 0;
    const prevBlockTop = blockTops[i] ?? 0;

    recordSnapshotOverride(i, prevBlockPage, prevBlockEnd, prevBlockTop);

    // Endmatter footnote definition already placed in an earlier page's footnote
    // band leaves main body flow (uncited and duplicate definitions stay in body).
    if (placedFootnoteIds.has(item.key)) {
      const placedPage = placedInsertionPages.get(item.key) ?? ctx.pageIndex;

      keys[i] = item.key;
      heights[i] = 0;
      collapsedMargins[i] = 0;
      flowFlags[i] = blockFlowFlags(item);
      trailingPaddings[i] = 0;
      blockPages[i] = placedPage;
      blockEndPages[i] = placedPage;
      blockTops[i] = pages[placedPage]?.top ?? 0;
      if (blockLefts) blockLefts[i] = pages[placedPage]?.contentRect.left ?? 0;
      if (blockWidths) {
        blockWidths[i] = pages[placedPage]?.contentRect.width ?? 0;
      }
      if (blockColumns) blockColumns[i] = 0;
      if (blockBands) blockBands[i] = 0;
      if (blockSectionIndices) blockSectionIndices[i] = ctx.sectionIndex;
      deleteBreakTracked(item.key);
      ctx.visitedBlocks += 1;
      continue;
    }

    // Handle OOXML section transitions.
    let sectionForcedNewPage = false;

    if (sections && i > 0) {
      const targetSection = nextSectionAfter(i, ctx.sectionIndex);

      if (targetSection > ctx.sectionIndex) {
        const forcesBreak = sectionTransitionForcesPageBreak(
          ctx.sectionIndex,
          targetSection
        );
        const breakType = sections[targetSection]?.breakType ?? 'nextPage';

        ctx.sectionIndex = targetSection;
        currentMetrics = getSectionMetrics(ctx.sectionIndex);
        if (forcesBreak) {
          ctx.activeSticky = null;
          ctx.stickyChainBroken = false;
          sectionForcedNewPage = true;
          ctx.pageIndex += 1;
          sectionPageIndex = 0;
          if (breakType === 'oddPage' && (ctx.pageIndex + 1) % 2 === 0) {
            ensurePage(
              ctx.pageIndex,
              ctx.sectionIndex,
              sectionPageIndex,
              currentMetrics
            );
            ctx.pageIndex += 1;
            sectionPageIndex += 1;
          } else if (
            breakType === 'evenPage' &&
            (ctx.pageIndex + 1) % 2 === 1
          ) {
            ensurePage(
              ctx.pageIndex,
              ctx.sectionIndex,
              sectionPageIndex,
              currentMetrics
            );
            ctx.pageIndex += 1;
            sectionPageIndex += 1;
          }
          const nextPage = ensurePage(
            ctx.pageIndex,
            ctx.sectionIndex,
            sectionPageIndex,
            currentMetrics
          );

          drainPendingOnFreshPage(ctx.pageIndex);
          ctx.cursorY = pageBodyStart(nextPage, pageInsertions[ctx.pageIndex]);
        }
      }
    }

    // Multi-column run with monotonic shrinking-prefix footnote budget.
    const sectionCols = getSectionColumns(ctx.sectionIndex);

    if (
      sectionCols &&
      sectionCols.count > 1 &&
      item.columnSpan !== 'all' &&
      !item.splittable
    ) {
      const runEnd = placeMultiColumnFlowRun(ctx, i, sectionCols);

      i = runEnd - 1;
      continue;
    }

    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;

    keys[i] = item.key;
    heights[i] = height;
    collapsedMargins[i] = collapsedMarginTop;
    flowFlags[i] = blockFlowFlags(item);
    if (prevMarginBottoms) {
      prevMarginBottoms[i] = item.prevMarginBottom ?? 0;
    }
    trailingPaddings[i] = Math.max(0, item.trailingPadding ?? 0);
    ctx.visitedBlocks += 1;

    if (
      i > 0 &&
      !sectionForcedNewPage &&
      item.pageBreakBefore &&
      pageInsertions[ctx.pageIndex].pageHasBody
    ) {
      ctx.activeSticky = null;
      ctx.stickyChainBroken = false;
      advanceToFreshPage(ctx.sectionIndex, false);
    }

    const currentPage = pages[ctx.pageIndex];
    const currentIns = pageInsertions[ctx.pageIndex];
    const bodyStart = pageBodyStart(currentPage, currentIns);
    const bodyEnd = pageBodyEnd(currentPage, currentIns);
    const naturalTop = currentIns.pageHasBody
      ? ctx.cursorY + collapsedMarginTop
      : bodyStart;
    const flowBaseBottom = i === 0 ? bodyStart : ctx.domFlowBottom;
    const flowNaturalTop = flowBaseBottom + collapsedMarginTop;

    // Capture DistributionSnapshot ONLY at the head of a sticky chain that is
    // not at page top and not already inside a broken chain.
    if (
      item.keepWithNext &&
      !ctx.activeSticky &&
      !ctx.stickyChainBroken &&
      currentIns.pageHasBody
    ) {
      ctx.activeSticky = {
        blockEndPagesSnapshot: new Map([[i, prevBlockEnd]]),
        blockPagesSnapshot: new Map([[i, prevBlockPage]]),
        blockTopsSnapshot: new Map([[i, prevBlockTop]]),
        breaksSnapshot: new Map(),
        cursorY: ctx.cursorY,
        deferredFloats: deferredFloats.slice(),
        domFlowBottom: ctx.domFlowBottom,
        footnoteSpillQueue: ctx.footnoteSpillQueue.slice(),
        lineBreaksLength: lineBreaks.length,
        pageIndex: ctx.pageIndex,
        pageInsertions: clonePageInsertions(currentIns),
        pagesLength: pages.length,
        placedFootnoteIdsAdded: [],
        placedInsertionPagesAdded: [],
        sectionIndex: ctx.sectionIndex,
        sectionPageIndex,
        startBlockIndex: i,
      };
    }

    const allBlockNotes = expandTransitiveFootnotes(
      item.footnotes,
      definitionCitations,
      placedFootnoteIds,
      item.key
    );

    const canLineFragment =
      !item.keepLinesTogether &&
      Array.isArray(item.lineBoxes) &&
      item.lineBoxes.length >= 2;

    if (canLineFragment && item.lineBoxes) {
      const restartIdx = placeLineFragmentedBlock(
        ctx,
        i,
        item,
        item.lineBoxes,
        allBlockNotes,
        {
          collapsedMarginTop,
          flowBaseBottom,
          flowNaturalTop,
          naturalTop,
          sectionForcedNewPage,
        }
      );

      if (restartIdx !== null) {
        i = restartIdx - 1;
      }
      continue;
    }

    // Whole-block / splittable-table placement with footnote reservation.
    const isSplittableBlock =
      Boolean(item.splittable) && !item.keepLinesTogether;
    const directNotesCost = incrementalFootnoteCost(
      currentIns.footnotes.length,
      allBlockNotes.map((n) => n.height),
      budget
    );
    const remFnBudget = remainingFootnoteBudget(
      currentPage,
      currentIns,
      budget
    );
    const effectiveLimit = bodyEnd - directNotesCost;
    const blockOverflows =
      !isSplittableBlock &&
      (naturalTop + height > effectiveLimit + FLOW_EPSILON ||
        (allBlockNotes.length > 0 &&
          directNotesCost > remFnBudget + FLOW_EPSILON));

    if (blockOverflows && currentIns.pageHasBody) {
      if (ctx.activeSticky) {
        const restartIdx = rollbackStickyChain(ctx.activeSticky);

        i = restartIdx - 1;
        continue;
      }

      // MigrateOrigin: move whole block + its footnotes to a fresh page.
      advanceToFreshPage(ctx.sectionIndex, false);
      const nextPage = pages[ctx.pageIndex];
      const nextIns = pageInsertions[ctx.pageIndex];
      const targetTop = pageBodyStart(nextPage, nextIns);
      const extraPush = targetTop - flowNaturalTop;
      const appliedMarginTop = hasMultiColumn
        ? solveAppliedMarginTop(
            item.prevMarginBottom ?? 0,
            targetTop - flowBaseBottom
          )
        : collapsedMarginTop + extraPush;

      setBreakTracked(item.key, {
        ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
        appliedMarginTop,
        extraPush,
        index: i,
        key: item.key,
        pageIndex: ctx.pageIndex,
        targetTop,
      });

      blockPages[i] = ctx.pageIndex;
      blockTops[i] = targetTop;
      ctx.cursorY = targetTop + height;
      nextIns.pageHasBody = true;

      for (const fn of allBlockNotes) {
        if (placedFootnoteIds.has(fn.id)) continue;
        const spill = placeSingleFootnoteOnPage(
          nextPage,
          nextIns,
          fn,
          item.key,
          true,
          budget
        );

        markFootnotePlaced(fn.id, ctx.pageIndex);
        if (spill) ctx.footnoteSpillQueue.push(spill);
      }

      const endPageStart = ctx.pageIndex;

      while (
        ctx.cursorY >
        pageBodyEnd(pages[ctx.pageIndex], pageInsertions[ctx.pageIndex]) +
          FLOW_EPSILON
      ) {
        advanceToFreshPage(ctx.sectionIndex, false);
        if (
          ctx.cursorY <=
          pageBodyStart(pages[ctx.pageIndex], pageInsertions[ctx.pageIndex])
        ) {
          break;
        }
      }
      blockEndPages[i] = Math.max(endPageStart, ctx.pageIndex);
      if (blockLefts) blockLefts[i] = nextPage.contentRect.left;
      if (blockWidths) blockWidths[i] = nextPage.contentRect.width;
      if (blockColumns) blockColumns[i] = 0;
      if (blockBands) blockBands[i] = 0;
      if (blockSectionIndices) blockSectionIndices[i] = ctx.sectionIndex;
      ctx.domFlowBottom = ctx.cursorY;

      attachBlockFloats(item.floats, item.key, blockEndPages[i]);
      if (!item.keepWithNext) {
        ctx.activeSticky = null;
        ctx.stickyChainBroken = false;
      }
      continue;
    }

    const assignedTop =
      !currentIns.pageHasBody || naturalTop < bodyStart - FLOW_EPSILON
        ? bodyStart
        : naturalTop;

    if (
      i > 0 &&
      (sectionForcedNewPage ||
        assignedTop > flowNaturalTop + FLOW_EPSILON ||
        assignedTop < flowNaturalTop - FLOW_EPSILON)
    ) {
      const extraPush = assignedTop - flowNaturalTop;

      if (Math.abs(extraPush) > FLOW_EPSILON || sectionForcedNewPage) {
        const appliedMarginTop = hasMultiColumn
          ? solveAppliedMarginTop(
              item.prevMarginBottom ?? 0,
              assignedTop - flowBaseBottom
            )
          : collapsedMarginTop + extraPush;

        setBreakTracked(item.key, {
          ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
          appliedMarginTop,
          extraPush,
          index: i,
          key: item.key,
          pageIndex: ctx.pageIndex,
          targetTop: assignedTop,
        });
      }
    }

    const startPage = ctx.pageIndex;

    blockPages[i] = startPage;
    blockTops[i] = assignedTop;
    ctx.cursorY = assignedTop + height;
    currentIns.pageHasBody = true;

    // For splittable tables with block-relative `originTop` on footnotes, route
    // each citation to the page containing `assignedTop + originTop`.
    const deferredTableNotes: Array<{
      fn: PageFlowFootnote;
      targetPage: number;
    }> = [];

    for (const fn of allBlockNotes) {
      if (placedFootnoteIds.has(fn.id)) continue;
      if (
        isSplittableBlock &&
        typeof fn.originTop === 'number' &&
        fn.originTop > 0
      ) {
        const absY = assignedTop + fn.originTop;
        let targetP = startPage;

        while (
          absY >
          pages[targetP].top +
            pages[targetP].contentRect.top +
            pages[targetP].contentRect.height +
            FLOW_EPSILON
        ) {
          targetP += 1;
          ensurePage(
            targetP,
            ctx.sectionIndex,
            sectionPageIndex + (targetP - startPage),
            currentMetrics
          );
        }
        if (targetP > startPage) {
          deferredTableNotes.push({ fn, targetPage: targetP });
          continue;
        }
      }

      const spill = placeSingleFootnoteOnPage(
        currentPage,
        currentIns,
        fn,
        item.key,
        !isSplittableBlock,
        budget
      );

      markFootnotePlaced(fn.id, startPage);
      if (spill) ctx.footnoteSpillQueue.push(spill);
    }

    const visualBottom = Math.max(
      assignedTop,
      ctx.cursorY - Math.max(0, item.trailingPadding ?? 0)
    );

    while (
      visualBottom >
      pages[ctx.pageIndex].top +
        pages[ctx.pageIndex].contentRect.top +
        pages[ctx.pageIndex].contentRect.height +
        FLOW_EPSILON
    ) {
      ctx.pageIndex += 1;
      sectionPageIndex += 1;
      ensurePage(
        ctx.pageIndex,
        ctx.sectionIndex,
        sectionPageIndex,
        currentMetrics
      );
      drainPendingOnFreshPage(ctx.pageIndex);
      pageInsertions[ctx.pageIndex].pageHasBody = true;
    }

    for (const { fn, targetPage } of deferredTableNotes) {
      if (placedFootnoteIds.has(fn.id)) continue;
      const safeTarget = Math.min(targetPage, ctx.pageIndex);
      const tPage = pages[safeTarget];
      const tIns = pageInsertions[safeTarget];
      const spill = placeSingleFootnoteOnPage(
        tPage,
        tIns,
        fn,
        item.key,
        true,
        budget
      );

      markFootnotePlaced(fn.id, safeTarget);
      if (spill) ctx.footnoteSpillQueue.push(spill);
    }

    blockEndPages[i] = Math.max(startPage, ctx.pageIndex);
    if (blockLefts) blockLefts[i] = currentPage.contentRect.left;
    if (blockWidths) blockWidths[i] = currentPage.contentRect.width;
    if (blockColumns) blockColumns[i] = 0;
    if (blockBands) blockBands[i] = 0;
    if (blockSectionIndices) blockSectionIndices[i] = ctx.sectionIndex;
    ctx.domFlowBottom = ctx.cursorY;

    attachBlockFloats(item.floats, item.key, blockEndPages[i]);
    if (!item.keepWithNext) {
      ctx.activeSticky = null;
      ctx.stickyChainBroken = false;
    }
  }

  // Drain any remaining spilled footnotes or deferred floats onto trailing pages.
  let drainSafety = 0;
  const maxDrainPages = Math.max(
    64,
    (ctx.footnoteSpillQueue.length + deferredFloats.length) * 16
  );

  while (
    (ctx.footnoteSpillQueue.length > 0 || deferredFloats.length > 0) &&
    drainSafety < maxDrainPages
  ) {
    drainSafety += 1;
    advanceToFreshPage(ctx.sectionIndex, false);
  }

  for (let p = 0; p < pages.length; p += 1) {
    pages[p] = finalizePageInsertions(pages[p], pageInsertions[p], budget);
  }

  return {
    ...(blockBands ? { blockBands } : {}),
    ...(blockColumns ? { blockColumns } : {}),
    blockEndPages,
    ...(blockLefts ? { blockLefts } : {}),
    blockPages,
    ...(blockSectionIndices ? { blockSectionIndices } : {}),
    blockTops,
    ...(blockWidths ? { blockWidths } : {}),
    breaksByKey,
    collapsedMargins,
    flowFlags,
    geometryChanged: true,
    ...(hasMultiColumn ? { hasMultiColumn: true } : {}),
    heights,
    keys,
    lineBreaks,
    metrics,
    pageCount: pages.length,
    pages,
    placedInsertionPages,
    ...(prevMarginBottoms ? { prevMarginBottoms } : {}),
    ...(settings ? { settings } : {}),
    trailingPaddings,
    work: {
      blocksVisited: ctx.visitedBlocks,
      breaksWritten: breaksByKey.size,
      copiedSuffix: 0,
    },
  };
};
