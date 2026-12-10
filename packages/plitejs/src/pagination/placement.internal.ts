import {
  getActiveTelemetrySink,
  runTelemetrySyncSpanWithWork,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';
import { TelemetryOp } from '../telemetry/types';
import {
  addPlacedFootnote,
  clonePageInsertions,
  type ColumnRunContext,
  createEmptyPageInsertions,
  expandTransitiveFootnotes,
  incrementalFootnoteCost,
  pageBodyEnd,
  pageBodyStart,
  placeMultiColumnRun,
  remainingFootnoteBudget,
} from './column-placement.internal';
import type {
  PageFlowBlock,
  PageFlowFootnote,
  PageInsertionBudget,
  PageLayoutPage,
  PageSettings,
} from './index';
import {
  createPageLayoutPage,
  createSectionMetricsLookup,
  resolveEffectiveTransitionBreakType,
  sectionTransitionForcesPageBreak,
  shouldTrimTrailingEmptyPage,
} from './page-transitions.internal';
import {
  buildDefinitionCitations,
  copyResumedPrefix,
  createPlacementBuffers,
  type DistributionSnapshot,
  drainDeferredFootnotesOnPage,
  finalizePageInsertions,
  type MultiColumnResumeConfig,
  restoreDistributionSnapshot,
  tryConvergeResumedSuffix,
} from './resume.internal';
import {
  resolveBlockSectionIndex,
  type ResolvedPageMetrics,
  resolveSectionColumns,
  settingsHasMultiColumn,
} from './settings.internal';
import {
  blockFlowFlags,
  DEFAULT_PAGE_INSERTION_BUDGET,
  EPSILON,
  normalizePageInsertionBudget,
  type PageBreakEntry,
  type PageSliceState,
  solveAppliedMarginTop,
} from './slice-types.internal';

export { DEFAULT_PAGE_INSERTION_BUDGET, type MultiColumnResumeConfig };

export const computePageBreaksInner = (
  items: readonly PageFlowBlock[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings,
  budgetInput?: PageInsertionBudget,
  resume?: MultiColumnResumeConfig
): PageSliceState => {
  const budget = normalizePageInsertionBudget(budgetInput);
  const sections =
    settings?.sections && settings.sections.length > 0
      ? settings.sections
      : undefined;
  const getSectionMetrics = createSectionMetricsLookup(metrics, settings);

  const definitionCitations = buildDefinitionCitations(items);

  const count = items.length;
  const hasMultiColumn = settingsHasMultiColumn(settings);
  const buffers = createPlacementBuffers(
    count,
    hasMultiColumn,
    Boolean(sections)
  );
  const {
    blockBands,
    blockColumns,
    blockEndPages,
    blockLefts,
    blockPages,
    blockSectionIndices,
    blockTops,
    blockWidths,
    breaksByKey,
    collapsedMargins,
    flowFlags,
    heights,
    keys,
    pageInsertions,
    pages,
    prevMarginBottoms,
    trailingPaddings,
  } = buffers;
  const reservedFootnoteIds = new Set<string>();
  const placedInsertionPages = new Map<string, number>();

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

  // Honor leading `afterBlockIndex: -1` sections at block 0.
  const initialSection =
    sections && count > 0 ? resolveBlockSectionIndex(settings, 0, 0) : 0;
  let sectionPageIndex = resume ? resume.startPage : 0;
  let currentMetrics = getSectionMetrics(initialSection);

  if (resume && resume.startIndex > 0) {
    copyResumedPrefix(resume, buffers);
    ensurePage(
      resume.startPage,
      initialSection,
      resume.startPage,
      currentMetrics
    );
  } else {
    ensurePage(0, initialSection, 0, currentMetrics);
  }

  let activeSticky: DistributionSnapshot | null = null;
  let stickyChainBroken = false;

  const setBreakTracked = (key: string, entry: PageBreakEntry) => {
    if (activeSticky && !activeSticky.breaksSnapshot.has(key)) {
      activeSticky.breaksSnapshot.set(key, breaksByKey.get(key));
    }
    breaksByKey.set(key, entry);
  };

  const deleteBreakTracked = (key: string) => {
    if (activeSticky && !activeSticky.breaksSnapshot.has(key)) {
      activeSticky.breaksSnapshot.set(key, breaksByKey.get(key));
    }
    breaksByKey.delete(key);
  };

  const markFootnoteReserved = (id: string) => {
    if (!reservedFootnoteIds.has(id)) {
      reservedFootnoteIds.add(id);
      if (activeSticky) {
        activeSticky.reservedFootnoteIdsAdded.push(id);
      }
    }
  };

  const markFootnotePlaced = (id: string, pIdx: number) => {
    if (!placedInsertionPages.has(id)) {
      placedInsertionPages.set(id, pIdx);
      if (activeSticky) {
        activeSticky.placedInsertionPagesAdded.push(id);
      }
    }
  };

  const drainDeferredFootnotesOnFreshPage = (pIdx: number) => {
    if (ctx.footnoteDeferralQueue.length === 0) return;
    ctx.footnoteDeferralQueue = drainDeferredFootnotesOnPage(
      ctx.footnoteDeferralQueue,
      pages[pIdx],
      pageInsertions[pIdx],
      pIdx,
      budget,
      markFootnotePlaced
    );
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

    drainDeferredFootnotesOnFreshPage(ctx.pageIndex);
    ctx.cursorY = pageBodyStart(nextPage);
  };

  const rollbackStickyChain = (snap: DistributionSnapshot): number => {
    activeSticky = null;
    stickyChainBroken = true;

    restoreDistributionSnapshot(
      snap,
      buffers,
      reservedFootnoteIds,
      placedInsertionPages
    );
    ctx.footnoteDeferralQueue = snap.footnoteDeferralQueue.slice();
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

    drainDeferredFootnotesOnFreshPage(ctx.pageIndex);
    ctx.cursorY = pageBodyStart(nextPage);

    return snap.startBlockIndex;
  };

  const initialStartIndex = resume ? resume.startIndex : 0;
  const initialStartPage = resume ? resume.startPage : 0;
  const initialCursorY = pageBodyStart(pages[initialStartPage]);
  const initialDomFlowBottom =
    resume && initialStartIndex > 0
      ? (resume.prev.blockTops[initialStartIndex - 1] ?? initialCursorY) +
        (resume.prev.heights[initialStartIndex - 1] ?? 0)
      : initialCursorY;

  const advanceAcrossOversizedBlock = (visualBottom: number): number => {
    while (
      visualBottom >
      pages[ctx.pageIndex].top +
        pages[ctx.pageIndex].contentRect.top +
        pages[ctx.pageIndex].contentRect.height +
        EPSILON
    ) {
      ctx.pageIndex += 1;
      sectionPageIndex += 1;
      ensurePage(
        ctx.pageIndex,
        ctx.sectionIndex,
        sectionPageIndex,
        currentMetrics
      );
      drainDeferredFootnotesOnFreshPage(ctx.pageIndex);
      pageInsertions[ctx.pageIndex].pageHasBody = true;
    }

    return ctx.pageIndex;
  };

  const ctx: ColumnRunContext = {
    advanceAcrossOversizedBlock,
    advanceToFreshPage,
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
    deleteBreakTracked,
    domFlowBottom: initialDomFlowBottom,
    flowFlags,
    footnoteDeferralQueue: [],
    hasMultiColumn,
    heights,
    items,
    keys,
    markFootnotePlaced,
    markFootnoteReserved,
    nextSectionAfter: (blockIndex: number, fromSection: number) =>
      resolveBlockSectionIndex(settings, blockIndex, fromSection),
    pageIndex: initialStartPage,
    pageInsertions,
    pages,
    prevMarginBottoms,
    reservedFootnoteIds,
    sectionIndex: initialSection,
    sectionsPresent: Boolean(sections),
    setBreakTracked,
    trailingPaddings,
    visitedBlocks: 0,
  };

  const recordSnapshotOverride = (
    idx: number,
    prevPage: number,
    prevEndPage: number,
    prevTop: number
  ) => {
    if (!activeSticky) return;
    if (!activeSticky.blockPagesSnapshot.has(idx)) {
      activeSticky.blockPagesSnapshot.set(idx, prevPage);
      activeSticky.blockEndPagesSnapshot.set(idx, prevEndPage);
      activeSticky.blockTopsSnapshot.set(idx, prevTop);
    }
  };

  const placeWholeFootnote = (
    targetPageIndex: number,
    fn: PageFlowFootnote,
    originBlockKey: string,
    forceProgress: boolean,
    bodyBottomPx?: number
  ) => {
    if (reservedFootnoteIds.has(fn.id)) return;
    markFootnoteReserved(fn.id);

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
        : Math.max(0, bodyLimit - pageBodyStart(tPage));

    if (
      (overhead + h <= remBudget + EPSILON &&
        overhead + h <= freeBelowBody + EPSILON) ||
      (forceProgress && !tIns.pageHasBody && tIns.footnotes.length === 0)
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
      markFootnotePlaced(fn.id, targetPageIndex);
    } else {
      ctx.footnoteDeferralQueue.push({
        height: h,
        id: fn.id,
        originBlockKey,
      });
    }
  };

  let copiedSuffix = 0;

  const tryConvergeAtPageBoundary = (i: number): boolean => {
    if (
      !resume ||
      i <= resume.maxDirty ||
      activeSticky ||
      stickyChainBroken ||
      pageInsertions[ctx.pageIndex].pageHasBody
    ) {
      return false;
    }

    const converged = tryConvergeResumedSuffix(
      i,
      items,
      resume,
      metrics,
      ctx.pageIndex,
      ctx.domFlowBottom,
      buffers
    );

    if (!converged) return false;
    copiedSuffix += converged.copied;
    ctx.pageIndex = converged.pageIndex;
    ctx.cursorY = converged.cursorY;

    return true;
  };

  if (resume) {
    ctx.tryConvergeAtPageBoundary = tryConvergeAtPageBoundary;
  }

  for (let i = initialStartIndex; i < count; i += 1) {
    if (tryConvergeAtPageBoundary(i)) {
      break;
    }

    const item = items[i];
    const prevBlockPage = blockPages[i] ?? 0;
    const prevBlockEnd = blockEndPages[i] ?? 0;
    const prevBlockTop = blockTops[i] ?? 0;

    recordSnapshotOverride(i, prevBlockPage, prevBlockEnd, prevBlockTop);

    // Endmatter footnote definition already reserved/placed in a footnote band
    // leaves main body flow (uncited definitions stay visible in body).
    if (reservedFootnoteIds.has(item.key)) {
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
      if (prevMarginBottoms) prevMarginBottoms[i] = item.prevMarginBottom ?? 0;
      deleteBreakTracked(item.key);
      ctx.visitedBlocks += 1;
      continue;
    }

    // Handle OOXML section transitions identically for all documents.
    const iterStartSectionIndex = ctx.sectionIndex;
    const iterStartPageSectionIndex =
      pages[ctx.pageIndex]?.sectionIndex ?? ctx.sectionIndex;
    let sectionForcedNewPage = false;

    if (sections && i > 0) {
      const targetSection = resolveBlockSectionIndex(
        settings,
        i,
        ctx.sectionIndex
      );

      if (targetSection > ctx.sectionIndex) {
        const prevSection = ctx.sectionIndex;
        const prevMetrics = currentMetrics;
        const forcesBreak = sectionTransitionForcesPageBreak(
          settings,
          prevSection,
          targetSection,
          getSectionMetrics
        );
        const breakType = resolveEffectiveTransitionBreakType(
          settings,
          prevSection,
          targetSection
        );

        ctx.sectionIndex = targetSection;
        currentMetrics = getSectionMetrics(ctx.sectionIndex);

        if (forcesBreak) {
          activeSticky = null;
          stickyChainBroken = false;
          sectionForcedNewPage = true;
          ctx.pageIndex += 1;

          // Place oddPage/evenPage parity filler in the OLD section so the new
          // section starts cleanly at sectionPageIndex === 0 with its startAt.
          if (
            (breakType === 'oddPage' && (ctx.pageIndex + 1) % 2 === 0) ||
            (breakType === 'evenPage' && (ctx.pageIndex + 1) % 2 === 1)
          ) {
            sectionPageIndex += 1;
            ensurePage(
              ctx.pageIndex,
              prevSection,
              sectionPageIndex,
              prevMetrics
            );
            drainDeferredFootnotesOnFreshPage(ctx.pageIndex);
            ctx.pageIndex += 1;
          }

          sectionPageIndex = 0;
          const nextPage = ensurePage(
            ctx.pageIndex,
            ctx.sectionIndex,
            sectionPageIndex,
            currentMetrics
          );

          drainDeferredFootnotesOnFreshPage(ctx.pageIndex);
          ctx.cursorY = pageBodyStart(nextPage);
        } else {
          const curPage = pages[ctx.pageIndex];

          if (curPage && curPage.sectionIndex !== ctx.sectionIndex) {
            pages[ctx.pageIndex] = Object.freeze({
              ...curPage,
              sectionIndex: ctx.sectionIndex,
            });
          }
        }
      }
    }

    // Unified multi-column run handling.
    const sectionCols = resolveSectionColumns(settings, ctx.sectionIndex);

    if (
      sectionCols &&
      sectionCols.count > 1 &&
      item.columnSpan !== 'all' &&
      !item.splittable
    ) {
      activeSticky = null;
      stickyChainBroken = false;
      const runEnd = placeMultiColumnRun(ctx, i, sectionCols);

      i = runEnd - 1;
      continue;
    }

    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;
    const trailingPadding = Math.max(0, item.trailingPadding ?? 0);

    keys[i] = item.key;
    heights[i] = height;
    collapsedMargins[i] = collapsedMarginTop;
    flowFlags[i] = blockFlowFlags(item);
    if (prevMarginBottoms) {
      prevMarginBottoms[i] = item.prevMarginBottom ?? 0;
    }
    trailingPaddings[i] = trailingPadding;
    ctx.visitedBlocks += 1;

    if (
      i > 0 &&
      !sectionForcedNewPage &&
      item.pageBreakBefore &&
      pageInsertions[ctx.pageIndex].pageHasBody
    ) {
      activeSticky = null;
      stickyChainBroken = false;
      advanceToFreshPage(ctx.sectionIndex, false);
    }

    const currentPage = pages[ctx.pageIndex];
    const currentIns = pageInsertions[ctx.pageIndex];
    const bodyStart = pageBodyStart(currentPage);
    const bodyEnd = pageBodyEnd(currentPage, currentIns);
    // Block 0 honors its own leading `collapsedMarginTop`; subsequent blocks on
    // a fresh page start cleanly at `bodyStart` unless already in flow.
    const naturalTop =
      i === 0
        ? bodyStart + collapsedMarginTop
        : currentIns.pageHasBody
          ? ctx.cursorY + collapsedMarginTop
          : bodyStart;
    const flowBaseBottom = i === 0 ? bodyStart : ctx.domFlowBottom;
    const flowNaturalTop = flowBaseBottom + collapsedMarginTop;

    // Capture DistributionSnapshot at the head of a sticky chain when not at page top.
    if (
      item.keepWithNext &&
      !activeSticky &&
      !stickyChainBroken &&
      currentIns.pageHasBody
    ) {
      activeSticky = {
        blockEndPagesSnapshot: new Map([[i, prevBlockEnd]]),
        blockPagesSnapshot: new Map([[i, prevBlockPage]]),
        blockTopsSnapshot: new Map([[i, prevBlockTop]]),
        breaksSnapshot: new Map(),
        cursorY: ctx.cursorY,
        domFlowBottom: ctx.domFlowBottom,
        footnoteDeferralQueue: ctx.footnoteDeferralQueue.slice(),
        pageIndex: ctx.pageIndex,
        pageInsertions: clonePageInsertions(currentIns),
        pageSectionIndex: iterStartPageSectionIndex,
        pagesLength: pages.length,
        placedInsertionPagesAdded: [],
        reservedFootnoteIdsAdded: [],
        sectionIndex: iterStartSectionIndex,
        sectionPageIndex,
        startBlockIndex: i,
      };
    }

    const allBlockNotes = expandTransitiveFootnotes(
      item.footnotes,
      definitionCitations,
      reservedFootnoteIds,
      item.key
    );

    const isSplittableBlock =
      Boolean(item.splittable) && !item.keepLinesTogether;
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
    const blockOverflows =
      !isSplittableBlock &&
      (naturalTop + height > effectiveLimit + EPSILON ||
        (allBlockNotes.length > 0 && directNotesCost > remFnBudget + EPSILON));

    if (blockOverflows && currentIns.pageHasBody) {
      if (activeSticky) {
        const singleOversizedFollower =
          activeSticky.startBlockIndex === i - 1 &&
          heights[i - 1] + collapsedMarginTop + height + directNotesCost >
            currentMetrics.contentHeight + EPSILON;

        if (!singleOversizedFollower) {
          const restartIdx = rollbackStickyChain(activeSticky);

          i = restartIdx - 1;
          continue;
        }
        activeSticky = null;
        stickyChainBroken = false;
      }

      // MigrateOrigin: move whole block + its footnotes to a fresh page.
      advanceToFreshPage(ctx.sectionIndex, false);
      const nextPage = pages[ctx.pageIndex];
      const nextIns = pageInsertions[ctx.pageIndex];
      const targetTop = pageBodyStart(nextPage);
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
      });

      const startPage = ctx.pageIndex;

      blockPages[i] = startPage;
      blockTops[i] = targetTop;
      ctx.cursorY = targetTop + height;
      nextIns.pageHasBody = true;

      for (const entry of allBlockNotes) {
        placeWholeFootnote(
          startPage,
          entry.fn,
          entry.originBlockKey,
          false,
          targetTop + height
        );
      }

      const visualBottom = Math.max(targetTop, ctx.cursorY - trailingPadding);
      const endPage = advanceAcrossOversizedBlock(visualBottom);

      blockEndPages[i] = Math.max(startPage, endPage);
      if (blockLefts) blockLefts[i] = nextPage.contentRect.left;
      if (blockWidths) blockWidths[i] = nextPage.contentRect.width;
      if (blockColumns) blockColumns[i] = 0;
      if (blockBands) blockBands[i] = 0;
      if (blockSectionIndices) blockSectionIndices[i] = ctx.sectionIndex;
      ctx.domFlowBottom = ctx.cursorY;

      if (!item.keepWithNext) {
        activeSticky = null;
        stickyChainBroken = false;
      }
      continue;
    }

    const assignedTop =
      i === 0
        ? naturalTop
        : !currentIns.pageHasBody || naturalTop < bodyStart - EPSILON
          ? bodyStart
          : naturalTop;

    if (
      i > 0 &&
      (sectionForcedNewPage ||
        assignedTop > flowNaturalTop + EPSILON ||
        assignedTop < flowNaturalTop - EPSILON)
    ) {
      const extraPush = assignedTop - flowNaturalTop;

      if (Math.abs(extraPush) > EPSILON || sectionForcedNewPage) {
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
        });
      }
    } else {
      deleteBreakTracked(item.key);
    }

    const startPage = ctx.pageIndex;

    blockPages[i] = startPage;
    blockTops[i] = assignedTop;
    ctx.cursorY = assignedTop + height;
    currentIns.pageHasBody = true;

    const deferredTableNotes: Array<{
      fn: PageFlowFootnote;
      originBlockKey: string;
      targetPage: number;
    }> = [];

    for (const entry of allBlockNotes) {
      if (reservedFootnoteIds.has(entry.fn.id)) continue;
      if (
        isSplittableBlock &&
        typeof entry.fn.originTop === 'number' &&
        entry.fn.originTop > 0
      ) {
        const absY = assignedTop + entry.fn.originTop;
        let targetP = startPage;

        while (
          absY >
          pages[targetP].top +
            pages[targetP].contentRect.top +
            pages[targetP].contentRect.height +
            EPSILON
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
          deferredTableNotes.push({
            fn: entry.fn,
            originBlockKey: entry.originBlockKey,
            targetPage: targetP,
          });
          continue;
        }
      }

      placeWholeFootnote(
        startPage,
        entry.fn,
        entry.originBlockKey,
        false,
        isSplittableBlock ? undefined : assignedTop + height
      );
    }

    const visualBottom = Math.max(assignedTop, ctx.cursorY - trailingPadding);
    const endPage = advanceAcrossOversizedBlock(visualBottom);

    for (const { fn, originBlockKey, targetPage } of deferredTableNotes) {
      const safeTarget = Math.min(targetPage, ctx.pageIndex);

      placeWholeFootnote(safeTarget, fn, originBlockKey, false);
    }

    blockEndPages[i] = Math.max(startPage, endPage);
    if (blockLefts) blockLefts[i] = currentPage.contentRect.left;
    if (blockWidths) blockWidths[i] = currentPage.contentRect.width;
    if (blockColumns) blockColumns[i] = 0;
    if (blockBands) blockBands[i] = 0;
    if (blockSectionIndices) blockSectionIndices[i] = ctx.sectionIndex;
    ctx.domFlowBottom = ctx.cursorY;

    if (!item.keepWithNext) {
      activeSticky = null;
      stickyChainBroken = false;
    }
  }

  // Drain every remaining deferred footnote strictly (guaranteed >= 1 placed per page).
  while (ctx.footnoteDeferralQueue.length > 0) {
    const beforeLen = ctx.footnoteDeferralQueue.length;

    advanceToFreshPage(ctx.sectionIndex, false);
    if (ctx.footnoteDeferralQueue.length >= beforeLen) {
      break;
    }
  }

  // Trim empty trailing page when no footnotes live on it and last block's
  // visible content ended on an earlier page.
  if (count > 0 && pages.length > 1) {
    const lastIdx = count - 1;

    while (pages.length > 1) {
      const lastPageIdx = pages.length - 1;
      const lastPage = pages[lastPageIdx];

      if (
        pageInsertions[lastPageIdx].footnotes.length > 0 ||
        !shouldTrimTrailingEmptyPage(
          lastPageIdx,
          blockPages[lastIdx] ?? 0,
          blockTops[lastIdx] ?? 0,
          ctx.cursorY,
          trailingPaddings[lastIdx] ?? 0,
          flowFlags[lastIdx] ?? 0,
          lastPage.top,
          lastPage.contentRect.top
        )
      ) {
        break;
      }
      pages.pop();
      pageInsertions.pop();
    }
  }

  for (let p = 0; p < pages.length; p += 1) {
    pages[p] = finalizePageInsertions(pages[p], pageInsertions[p]);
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
    metrics,
    pageCount: pages.length,
    pages,
    ...(placedInsertionPages.size > 0 ? { placedInsertionPages } : {}),
    ...(prevMarginBottoms ? { prevMarginBottoms } : {}),
    ...(settings ? { settings } : {}),
    trailingPaddings,
    work: {
      blocksVisited: ctx.visitedBlocks,
      breaksWritten: breaksByKey.size,
      copiedSuffix,
    },
  };
};

/** Single authoritative headless page-break and footnote placement engine. */
export const computePageBreaks = (
  items: readonly PageFlowBlock[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings,
  budget?: PageInsertionBudget,
  resume?: MultiColumnResumeConfig
): PageSliceState => {
  const sink = getActiveTelemetrySink();

  if (sink === null) {
    return computePageBreaksInner(items, metrics, settings, budget, resume);
  }

  return runTelemetrySyncSpanWithWork(
    sink,
    TelemetryOp.PaginationFull,
    () => {
      const state = computePageBreaksInner(
        items,
        metrics,
        settings,
        budget,
        resume
      );

      sink.countWorkByIndex(
        TELEMETRY_WORK_COUNTER_INDEX.paginationBlocksSliced,
        state.work.blocksVisited
      );

      return state;
    },
    (state) => state.work.blocksVisited
  );
};
