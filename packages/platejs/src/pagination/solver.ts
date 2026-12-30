import { EPSILON } from './flow-types';
import {
  balanceColumnBlocks,
  createUniformLineGrid,
  type FlowBlockPlacement,
  type FlowCheckpoint,
  type FlowLineBreakPlan,
  type FlowPagePlan,
  type FlowPlacedFootnote,
  type FlowSolverBlock,
  type FlowSolverFootnote,
  type FlowSolverResult,
  type FlowSolverSection,
  fnCostFor,
  normalizeBudget,
  placeLinesAcrossPages,
  placeTableRowsAcrossPages,
  type SolvePagesOptions,
  type StickySnapshot,
} from './solver-helpers.internal';

export * from './solver-helpers.internal';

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
      const matched =
        cp &&
        prevResult &&
        prevCanCover &&
        dirtyEnd !== undefined &&
        i > dirtyEnd &&
        pageIndex > cp.pageIndex
          ? prevCpByBlock.get(i)
          : undefined;
      if (
        matched &&
        prevResult &&
        checkpointsMatch(currentCp, matched, reservedList, prevReservedIds)
      ) {
        const pDelta = pageIndex - matched.pageIndex;
        const yDelta = pageTop - matched.pageTop;
        const sDelta = sectionPageIndex - matched.sectionPageIndex;
        const zeroShift = pDelta === 0 && yDelta === 0 && sDelta === 0;
        const shiftSecPage = (secIdx: number, secPage: number) =>
          secIdx === matched.sectionIndex ? secPage + sDelta : secPage;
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
                    sectionPageIndex: shiftSecPage(
                      oc.sectionIndex,
                      oc.sectionPageIndex
                    ),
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
                  sectionPageIndex: shiftSecPage(
                    op.sectionIndex,
                    op.sectionPageIndex
                  ),
                  top: op.top + yDelta,
                }
          );
        }
        for (const opl of prevResult.placements) {
          const { blockIndex: bi, height: bh, key: bk, lineBreaks: blb } = opl;
          if (bi < matched.blockIndex) continue;
          const pp = placedInsertionPages.get(bk);
          placements.push(
            bh === 0 && pp !== undefined
              ? {
                  ...opl,
                  endPageIndex: pp,
                  pageIndex: pp,
                  top: pages[pp]?.top ?? opl.top,
                }
              : zeroShift
                ? opl
                : {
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
                    lineBreaks: blb.length
                      ? blb.map((lb) => ({
                          ...lb,
                          targetPageIndex: lb.targetPageIndex + pDelta,
                        }))
                      : blb,
                    pageIndex: opl.pageIndex + pDelta,
                    top: opl.top + yDelta,
                  }
          );
        }
        reusedSuffix = true;
        reusedComplete = prevResult.complete !== false;
        reusedSolvedThrough =
          prevResult.solvedThroughBlockIndex ?? blocks.length - 1;
        break;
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
    const clearSticky = (isSticky: boolean) => {
      if (!isSticky) {
        stickySnap = null;
        stickable = true;
      }
    };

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
    const pushReserved = (idx: number, key: string) => {
      const pp = placedInsertionPages.get(key) ?? pageIndex;
      placements.push({
        blockIndex: idx,
        columnIndex: 0,
        endPageIndex: pp,
        height: 0,
        key,
        left: contentLeft,
        lineBreaks: [],
        pageIndex: pp,
        sectionIndex: activeSectionIndex,
        top: pages[pp]?.top ?? pageTop,
        width: contentWidth,
      });
    };
    const pushPlaced = (
      blockIndex: number,
      key: string,
      top: number,
      height: number,
      columnIndex = 0,
      left = contentLeft,
      width = contentWidth
    ) => {
      placements.push({
        blockIndex,
        columnIndex,
        endPageIndex: pageIndex,
        height,
        key,
        left,
        lineBreaks: [],
        pageIndex,
        sectionIndex: activeSectionIndex,
        top,
        width,
      });
      pageBlockIndices.push(blockIndex);
    };
    const deferNotes = (
      notes: readonly FlowSolverFootnote[],
      originBlockKey: string
    ) => {
      for (const fn of notes) {
        if (reservedIds.has(fn.id)) continue;
        deferredFns.push({
          height: Math.max(0, fn.height),
          id: fn.id,
          originBlockKey,
        });
        reserveFootnoteId(fn.id);
      }
    };

    if (columnCount > 1 && i < blocks.length) {
      const colW = (contentWidth - (columnCount - 1) * columnGap) / columnCount;
      let bandTop = used;
      while (i < blocks.length) {
        const b = blocks[i];
        if (reservedIds.has(b.key)) {
          pushReserved(i, b.key);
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
          pushPlaced(i, b.key, pageTop + contentTop + bandTop, h);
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
          const isZeroCostColBreak =
            Boolean(cur.pageBreakAfter) &&
            !cur.pageBreakBefore &&
            !cur.columnBreakBefore &&
            curH <= EPSILON &&
            cn.length === 0;
          if (
            !isZeroCostColBreak &&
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
          pushReserved(defIdx, blocks[defIdx].key);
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
            pushPlaced(
              abs,
              blocks[abs].key,
              pageTop + contentTop + colY,
              h,
              c,
              contentLeft + c * (colW + columnGap),
              colW
            );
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
        pushReserved(i, b.key);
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
            clearSticky(isSticky);
            if (b.pageBreakAfter) break;
            continue;
          }
          emitPage(sec, 1, pageBlockIndices, pageFns, fnUsed);
          for (let c = 1; c < extra; c += 1) emitPage(sec, 1, [i], [], 0);
          const doneIdx = i;
          i += 1;
          clearSticky(isSticky);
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
          deferNotes(blockNotes, b.key);
          const doneIdx = i;
          i += 1;
          clearSticky(isSticky);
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

      const isZeroCostHardBreak =
        Boolean(b.pageBreakAfter) &&
        !b.pageBreakBefore &&
        height <= EPSILON &&
        marginTop <= EPSILON &&
        blockNotes.length === 0 &&
        !b.table;
      if (overflowsBody && pageHasRegionContent && !isZeroCostHardBreak) break;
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
          deferNotes(blockNotes, b.key);
        }
      }

      pushPlaced(i, b.key, pageTop + contentTop + used + marginTop, height);
      used += marginTop + height;
      pageHasBody = true;
      pageHasRegionContent = true;
      i += 1;
      clearSticky(isSticky);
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
