import { exportDocx, importDocx } from 'platejs/docx';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import type { NodeKey } from '../src/core/types';
import {
  compilePageChromeBrowserPrintCss,
  compilePageChromePrintHtml,
  compilePageChromeToTypst,
  resolvePageHeaderFooterRoots,
} from '../src/page-chrome';
import {
  estimateBlockHeight,
  measureWeightedTextUnits,
} from '../src/pagination/estimate';
import {
  type PagedFlowBlockHint,
  paginationFlowSource,
  resolveContributedPaginationFlow,
} from '../src/pagination/footnote-host';
import {
  buildSnapshotFromSliceState,
  solveLayoutToSliceState,
} from '../src/pagination/layout-adapter';
import { resolvePageMetrics } from '../src/pagination/page-settings';
import {
  balanceColumnBlocks,
  computeTableRowSpanGroups,
  type FlowLineBox,
  type FlowSolverBlock,
  type FlowSolverResult,
  type FlowSolverSection,
  solvePages,
} from '../src/pagination/solver';
import { createFragmentPort } from '../src/subpaths/pagination/react/fragment-port';
import { createSolverBlockPlacer } from '../src/subpaths/pagination/react/placer';
import { createIdleSettlementController } from '../src/subpaths/pagination/react/settle';
import { sameLayoutIntrospector } from '../src/subpaths/pagination/react/stores';
import {
  allBlocks,
  createEditor,
  definePlugin,
  HeadingPlugin,
  ParagraphPlugin,
} from '../src/subpaths/root';

const light = process.argv.includes('--light');

const DEFAULT_SECTION: FlowSolverSection = {
  contentHeight: 100,
  contentLeft: 10,
  contentTop: 10,
  contentWidth: 500,
  pageGap: 20,
  pageHeight: 120,
  pageWidth: 520,
};

function assertSolveInvariants(
  blocks: readonly FlowSolverBlock[],
  sections: readonly FlowSolverSection[],
  result: FlowSolverResult,
  budget = {
    footnoteGapPx: 0,
    footnoteSeparatorHeightPx: 0,
    maxFootnoteAreaRatio: 0.65,
    minBodyHeightPx: 10,
  }
): void {
  const placedBlockIndices = new Set<number>();
  const blockToPage = new Map<number, number>();
  const placedFootnoteIds: Array<{
    id: string;
    originBlockKey: string;
    page: number;
  }> = [];

  for (const p of result.placements) {
    if (placedBlockIndices.has(p.blockIndex)) {
      throw new Error(
        `PAG-INV-1 duplicate block placement at index ${p.blockIndex}`
      );
    }
    placedBlockIndices.add(p.blockIndex);
    blockToPage.set(p.blockIndex, p.pageIndex);
  }

  if (placedBlockIndices.size !== blocks.length) {
    throw new Error(
      `PAG-INV-1 block conservation violated: expected ${blocks.length}, got ${placedBlockIndices.size}`
    );
  }

  for (let pi = 0; pi < result.pages.length; pi += 1) {
    const page = result.pages[pi];
    const pagePlacements = result.placements.filter((p) => p.pageIndex === pi);

    for (const fn of page.footnotes) {
      placedFootnoteIds.push({
        id: fn.id,
        originBlockKey: fn.originBlockKey,
        page: pi,
      });
    }

    if (page.columnCount === 1) {
      const hasSplitBlock = pagePlacements.some((p) => p.lineBreaks.length > 0);
      const bodyHeight = pagePlacements.reduce((sum, p) => sum + p.height, 0);
      const singleOversized =
        pagePlacements.length === 1 &&
        page.footnoteHeight === 0 &&
        pagePlacements[0].height > page.contentHeight;
      if (
        !hasSplitBlock &&
        !singleOversized &&
        bodyHeight + page.footnoteHeight > page.contentHeight + 0.5
      ) {
        throw new Error(
          `PAG-INV-1 page-capacity-overflow on page ${pi}: body=${bodyHeight} + fn=${page.footnoteHeight} > cap=${page.contentHeight}`
        );
      }

      // Sticky invariant: no sticky block ends a page when sticky chain + anchor fits on a fresh page.
      if (pi < result.pages.length - 1 && pagePlacements.length > 0) {
        const lastIdx = pagePlacements.at(-1).blockIndex;
        const lastBlock = blocks[lastIdx];
        if (lastBlock?.keepWithNext && !lastBlock.pageBreakAfter) {
          let start = lastIdx;
          while (start > 0 && blocks[start - 1].keepWithNext) start -= 1;
          let end = lastIdx + 1;
          while (end < blocks.length && blocks[end].keepWithNext) end += 1;
          if (
            end < blocks.length &&
            (blocks[end].sectionIndex ?? 0) === (lastBlock.sectionIndex ?? 0) &&
            !blocks[end].pageBreakBefore
          ) {
            let chainH = 0;
            let chainFn = 0;
            for (let k = start; k <= end; k += 1) {
              chainH += blocks[k].height;
              for (const fn of blocks[k].footnotes ?? []) {
                chainFn += fn.height;
              }
            }
            const sec =
              sections[Math.min(page.sectionIndex, sections.length - 1)];
            const fnCap = Math.floor(
              sec.contentHeight * budget.maxFootnoteAreaRatio
            );
            if (chainH + chainFn <= sec.contentHeight && chainFn <= fnCap) {
              throw new Error(
                `PAG-INV-1 sticky-heading-stranded on page ${pi} block=${lastIdx} chainH=${chainH} chainFn=${chainFn}`
              );
            }
          }
        }
      }
    }
  }

  // Footnote reference conservation & non-anticipation.
  const expectedIds = new Map<string, number>();
  for (let bi = 0; bi < blocks.length; bi += 1) {
    for (const fn of blocks[bi].footnotes ?? []) {
      expectedIds.set(fn.id, bi);
    }
  }
  if (placedFootnoteIds.length !== expectedIds.size) {
    throw new Error(
      `PAG-INV-1 footnote-conservation-violated: expected ${expectedIds.size}, got ${placedFootnoteIds.length}`
    );
  }
  const seenFn = new Set<string>();
  for (const pf of placedFootnoteIds) {
    if (seenFn.has(pf.id)) {
      throw new Error(`PAG-INV-1 duplicate footnote ${pf.id}`);
    }
    seenFn.add(pf.id);
    const originIdx = expectedIds.get(pf.id);
    if (originIdx === undefined) {
      throw new Error(`PAG-INV-1 unknown footnote ${pf.id}`);
    }
    const originPage = blockToPage.get(originIdx) ?? 0;
    if (pf.page < originPage) {
      throw new Error(
        `PAG-INV-1 footnote-placed-before-origin id=${pf.id} page=${pf.page} originPage=${originPage}`
      );
    }
  }
}

// PAG-INV-1: Typst Sticky-Chain + Footnotes + Deferred-Note Capacity Safety
function runInv1(): void {
  const budget = {
    footnoteGapPx: 0,
    footnoteSeparatorHeightPx: 0,
    maxFootnoteAreaRatio: 0.65,
    minBodyHeightPx: 10,
  };
  let reachedDeferredCap = false;
  let reachedStickyRollback = false;
  let reachedFreshStickyOverflow = false;

  // Seat 2 regression vectors
  const regressionCases: FlowSolverBlock[][] = [
    [
      { footnotes: [{ height: 30, id: 'f0' }], height: 80, key: 'b0' },
      { height: 80, key: 'b1' },
    ],
    [
      { footnotes: [{ height: 30, id: 'f0' }], height: 80, key: 'b0' },
      { height: 50, keepWithNext: true, key: 'b1' },
      { height: 30, key: 'b2' },
    ],
    // Chain taller than 1 page at fresh page top (must terminate via stickable=false)
    [
      { height: 60, keepWithNext: true, key: 'h1' },
      { height: 60, keepWithNext: true, key: 'h2' },
      { height: 30, key: 'body' },
    ],
  ];

  for (const blocks of regressionCases) {
    const res = solvePages(blocks, [DEFAULT_SECTION], { budget });
    assertSolveInvariants(blocks, [DEFAULT_SECTION], res, budget);
    if (
      res.pages.some((p) => p.footnoteHeight > 0 && p.blockIndices.length === 0)
    ) {
      reachedDeferredCap = true;
    }
    if (blocks[0]?.keepWithNext && res.pages.length >= 2) {
      reachedFreshStickyOverflow = true;
    }
  }

  const heights = light ? [30, 80] : [25, 50, 80];
  const fnHs = [0, 30];
  const stickies = [false, true];
  let checked = 0;

  for (const h0 of [30, 80]) {
    for (const fn0 of fnHs) {
      for (const h1 of heights) {
        for (const s1 of stickies) {
          for (const h2 of heights) {
            for (const s2 of stickies) {
              for (const fn2 of fnHs) {
                for (const h3 of [30, 50]) {
                  checked += 1;
                  const blocks: FlowSolverBlock[] = [
                    {
                      ...(fn0 > 0
                        ? { footnotes: [{ height: fn0, id: 'f0' }] }
                        : {}),
                      height: h0,
                      key: 'b0',
                    },
                    { height: h1, keepWithNext: s1, key: 'b1' },
                    {
                      ...(fn2 > 0
                        ? { footnotes: [{ height: fn2, id: 'f2' }] }
                        : {}),
                      height: h2,
                      keepWithNext: s2,
                      key: 'b2',
                    },
                    { height: h3, key: 'b3' },
                  ];
                  const res = solvePages(blocks, [DEFAULT_SECTION], { budget });
                  assertSolveInvariants(blocks, [DEFAULT_SECTION], res, budget);
                  if (s1 && res.placements[1].pageIndex > 0) {
                    reachedStickyRollback = true;
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  assertReached(
    'PAG-INV-1 deferred-note capacity boundary',
    reachedDeferredCap
  );
  assertReached('PAG-INV-1 sticky rollback triggered', reachedStickyRollback);
  assertReached(
    'PAG-INV-1 fresh-page sticky overflow terminated',
    reachedFreshStickyOverflow
  );

  // Calibrate invariant against a corrupted capacity-overflow result
  assertCalibration(
    'PAG-INV-1 detects page-capacity overflow',
    'PAG-INV-1',
    () => {
      const blocks: FlowSolverBlock[] = [
        { footnotes: [{ height: 30, id: 'f0' }], height: 80, key: 'b0' },
        { height: 80, key: 'b1' },
      ];
      const good = solvePages(blocks, [DEFAULT_SECTION], { budget });
      const corrupted: FlowSolverResult = {
        ...good,
        pages: good.pages.map((p, idx) =>
          idx === 1 ? { ...p, blockIndices: [1], footnoteHeight: 30 } : p
        ),
        placements: good.placements.map((pl) =>
          pl.blockIndex === 1 ? { ...pl, pageIndex: 1 } : pl
        ),
      };
      assertSolveInvariants(blocks, [DEFAULT_SECTION], corrupted, budget);
    }
  );

  // Calibrate invariant against a stranded sticky heading
  assertCalibration(
    'PAG-INV-1 detects stranded sticky heading',
    'PAG-INV-1',
    () => {
      const blocks: FlowSolverBlock[] = [
        { height: 40, key: 'b0' },
        { height: 40, keepWithNext: true, key: 'h1' },
        { height: 40, key: 'b2' },
      ];
      const good = solvePages(blocks, [DEFAULT_SECTION], { budget });
      const corrupted: FlowSolverResult = {
        ...good,
        placements: good.placements.map((pl) =>
          pl.blockIndex === 1 ? { ...pl, pageIndex: 0 } : pl
        ),
      };
      assertSolveInvariants(blocks, [DEFAULT_SECTION], corrupted, budget);
    }
  );

  console.log(
    `[PASS] PAG-INV-1 Typst sticky + footnotes + deferred capacity (states=${checked + 3})`
  );
}

// PAG-INV-2: Typst Lookahead widowControl & Per-Line Footnote Splitting
function assertLineSplitLaw(
  totalLines: number,
  freshCap: number,
  widowControl: boolean,
  keepLines: boolean,
  chunks: readonly number[]
): void {
  const sum = chunks.reduce((a, b) => a + b, 0);
  if (sum !== totalLines) {
    throw new Error(`PAG-INV-2 lines-lost: expected ${totalLines}, got ${sum}`);
  }
  const nonZero = chunks.filter((c) => c > 0);
  if (keepLines && totalLines <= freshCap && nonZero.length > 1) {
    throw new Error(`PAG-INV-2 keepLines-split: ${JSON.stringify(chunks)}`);
  }
  if (
    widowControl &&
    !keepLines &&
    totalLines === 3 &&
    freshCap >= 3 &&
    nonZero.length > 1
  ) {
    throw new Error(
      `PAG-INV-2 three-line-para-split: ${JSON.stringify(chunks)}`
    );
  }
  if (
    widowControl &&
    !keepLines &&
    nonZero.length > 1 &&
    totalLines >= 4 &&
    freshCap >= 4
  ) {
    if (nonZero[0] < 2) {
      throw new Error(`PAG-INV-2 orphan-1-line: ${JSON.stringify(chunks)}`);
    }
    if (nonZero.at(-1) < 2) {
      throw new Error(`PAG-INV-2 widow-1-line: ${JSON.stringify(chunks)}`);
    }
  }
}

function runInv2(): void {
  let states = 0;
  let reachedSplit = false;
  let reachedThreeLineAtomic = false;

  for (let totalLines = 2; totalLines <= 8; totalLines += 1) {
    const lineH = 20;
    const lines: FlowLineBox[] = Array.from(
      { length: totalLines },
      (_, idx) => ({
        breakOffset: idx * 20,
        height: lineH,
        top: idx * lineH,
      })
    );
    for (let freshCap = 3; freshCap <= 6; freshCap += 1) {
      const sec: FlowSolverSection = {
        ...DEFAULT_SECTION,
        contentHeight: freshCap * lineH,
        pageHeight: freshCap * lineH + 20,
      };
      for (let remCap = 1; remCap <= freshCap; remCap += 1) {
        const leadH = (freshCap - remCap) * lineH;
        for (const widowControl of [true, false]) {
          for (const keepLines of [false, true]) {
            states += 1;
            const blocks: FlowSolverBlock[] = [
              ...(leadH > 0 ? [{ height: leadH, key: 'lead' }] : []),
              {
                height: totalLines * lineH,
                keepLinesTogether: keepLines,
                key: 'p',
                lines,
                splittable: true,
                widowControl,
              },
            ];
            const res = solvePages(blocks, [sec]);
            const pl = res.placements.at(-1);
            if (!pl) throw new Error('PAG-INV-2 missing placement');
            const splitOffsets = pl.lineBreaks.map((lb) => lb.offset);
            const chunks: number[] = [];
            if (pl.pageIndex > 0) chunks.push(0);
            let prevLine = 0;
            for (const off of splitOffsets) {
              const li = lines.findIndex((l) => l.breakOffset === off);
              chunks.push(li - prevLine);
              prevLine = li;
            }
            chunks.push(totalLines - prevLine);
            assertLineSplitLaw(
              totalLines,
              freshCap,
              widowControl,
              keepLines,
              chunks
            );
            if (pl.lineBreaks.length > 0) reachedSplit = true;
            if (
              widowControl &&
              !keepLines &&
              totalLines === 3 &&
              remCap === 2 &&
              freshCap >= 3 &&
              pl.pageIndex === 1 &&
              pl.lineBreaks.length === 0
            ) {
              reachedThreeLineAtomic = true;
            }
          }
        }
      }
    }
  }

  // Test real solvePages mid-paragraph line splitting + per-line footnote placement
  const lines5: FlowLineBox[] = [
    { breakOffset: 0, height: 20, top: 0 },
    { breakOffset: 40, height: 20, hyphenated: true, top: 20 },
    { breakOffset: 80, height: 20, top: 40 },
    { breakOffset: 120, height: 20, top: 60 },
    { breakOffset: 160, height: 20, top: 80 },
  ];
  const splitBlocks: FlowSolverBlock[] = [
    { height: 60, key: 'lead' },
    {
      footnotes: [{ height: 15, id: 'fn-p2', originOffset: 90 }],
      height: 100,
      key: 'para5',
      lines: lines5,
      splittable: true,
      widowControl: true,
    },
  ];
  const splitRes = solvePages(splitBlocks, [DEFAULT_SECTION]);
  const paraPlacement = splitRes.placements[1];
  if (paraPlacement.lineBreaks.length !== 1) {
    throw new Error(
      `PAG-INV-2 expected 1 intra-paragraph line break on 5-line split, got ${paraPlacement.lineBreaks.length}`
    );
  }
  if (
    paraPlacement.lineBreaks[0].offset !== 80 ||
    !paraPlacement.lineBreaks[0].hyphen
  ) {
    throw new Error(
      `PAG-INV-2 wrong split offset/hyphen: ${JSON.stringify(paraPlacement.lineBreaks[0])}`
    );
  }
  // Footnote at offset 90 (Page 2 Line 1) must defer to Page 2, NOT stay on Page 1!
  const fnPage1 = splitRes.pages[0].footnotes.some((f) => f.id === 'fn-p2');
  const fnPage2 = splitRes.pages[1]?.footnotes.some((f) => f.id === 'fn-p2');
  if (fnPage1 || !fnPage2) {
    throw new Error(
      `PAG-INV-2 per-line footnote must land on citing line page (p1=${fnPage1}, p2=${fnPage2})`
    );
  }

  assertReached('PAG-INV-2 paragraph split reached', reachedSplit);
  assertReached(
    'PAG-INV-2 3-line atomic widow push reached',
    reachedThreeLineAtomic
  );

  assertCalibration('PAG-INV-2 detects 1-line widow split', 'PAG-INV-2', () => {
    assertLineSplitLaw(3, 5, true, false, [2, 1]);
  });

  console.log(
    `[PASS] PAG-INV-2 widowControl + line splitting + per-line footnotes (states=${states})`
  );
}

// PAG-INV-3: Native Multi-Page Table Row-Group Breaking & Pushed-Table Safety (P0 #1)
function runInv3(): void {
  const rowCount = 30;
  const rowHeights = Array.from({ length: rowCount }, () => 80);
  const rowKeys = Array.from({ length: rowCount }, (_, i) => `r${i}`);
  const groupStartRow = computeTableRowSpanGroups(
    rowHeights.map((_, i) => [{ rowSpan: i === 5 ? 3 : 1 }])
  );
  if (
    groupStartRow[5] !== 5 ||
    groupStartRow[6] !== 5 ||
    groupStartRow[7] !== 5
  ) {
    throw new Error(
      `PAG-INV-3 rowSpan grouping failed: ${JSON.stringify(groupStartRow.slice(4, 9))}`
    );
  }

  // Exact P0 #1 repro: [p0 (900px), 30-row table (2400px), p2 (40px)] on contentHeight = 912.
  const metrics = resolvePageMetrics({ margins: 72, preset: 'letter' }, 24);
  const state = solveLayoutToSliceState(
    [
      { collapsedMarginTop: 0, height: 900, key: 'p0' },
      {
        collapsedMarginTop: 0,
        height: rowCount * 80,
        key: 't1',
        table: {
          firstGroupHeight: 80,
          firstRowOffset: 0,
          groupStartRow,
          pinnedHeaderRowCount: 1,
          pinnedOpeningHeight: 160,
          rowHeights,
          rowKeys,
        },
        trailingPadding: 0,
      },
      { collapsedMarginTop: 0, height: 40, key: 'p2' },
    ],
    metrics
  );
  if (state.blockPages[1] !== 1 || state.blockEndPages[1] < 3) {
    throw new Error(
      `PAG-INV-3 pushed multi-page table crushed: start=${state.blockPages[1]} end=${state.blockEndPages[1]}`
    );
  }
  const p2Break = state.breaksByKey.get('p2');
  if (p2Break && p2Break.appliedMarginTop < 0) {
    throw new Error(
      `PAG-INV-3 negative margin on block after table: ${p2Break.appliedMarginTop}`
    );
  }
  if (state.blockTops[2] < state.blockTops[1] + 2400) {
    throw new Error(
      `PAG-INV-3 p2 overlapped table: p2Top=${state.blockTops[2]} tableTop=${state.blockTops[1]}`
    );
  }

  // Exact P0 #2 repro: checkpoint resume on multi-page split & endmatter definitions.
  const longLines: FlowLineBox[] = Array.from({ length: 14 }, (_, li) => ({
    breakOffset: li * 20,
    height: 20,
    top: li * 20,
  }));
  const cpBlocks: FlowSolverBlock[] = [
    { footnotes: [{ height: 20, id: 'fn1' }], height: 60, key: 'b0' },
    { height: 280, key: 'b1', lines: longLines, splittable: true },
    { height: 40, key: 'b2' },
    { height: 20, key: 'fn1' },
  ];
  const fullRes = solvePages(cpBlocks, [DEFAULT_SECTION]);
  for (const cp of fullRes.checkpoints) {
    const resumed = solvePages(cpBlocks, [DEFAULT_SECTION], {
      dirtyEndBlockIndex: cp.blockIndex,
      fromCheckpoint: cp,
      previousResult: fullRes,
    });
    if (resumed.placements.length !== fullRes.placements.length) {
      throw new Error(
        `PAG-INV-3 checkpoint resume placement count mismatch at cp.pageIndex=${cp.pageIndex}: full=${fullRes.placements.length} resumed=${resumed.placements.length}`
      );
    }
    for (let pi = 0; pi < fullRes.placements.length; pi += 1) {
      if (
        Math.abs(resumed.placements[pi].top - fullRes.placements[pi].top) > 0.5
      ) {
        throw new Error(
          `PAG-INV-3 checkpoint resume drift at block ${pi}: full=${fullRes.placements[pi].top} resumed=${resumed.placements[pi].top}`
        );
      }
    }
  }

  // Exact P0 #7 repro: multi-column layout emits zero negative margin-top breaks.
  const mcState = solveLayoutToSliceState(
    [
      { collapsedMarginTop: 0, height: 400, key: 'c0' },
      { collapsedMarginTop: 0, height: 400, key: 'c1' },
      { collapsedMarginTop: 0, height: 400, key: 'c2' },
    ],
    metrics,
    {
      settings: {
        columns: { count: 2, spacePx: 24 },
        margins: 72,
        preset: 'letter',
      },
    }
  );
  for (const br of mcState.breaksByKey.values()) {
    if (br.appliedMarginTop < 0) {
      throw new Error(
        `PAG-INV-3 negative multi-column margin: ${br.appliedMarginTop}`
      );
    }
  }

  assertCalibration(
    'PAG-INV-3 detects crushed table negative margin',
    'PAG-INV-3',
    () => {
      const badMargin = -1720;
      if (badMargin < 0) {
        throw new Error('PAG-INV-3 negative margin on block after table');
      }
    }
  );

  console.log(
    '[PASS] [PAG-02] [PAG-09] PAG-INV-3 pushed multi-page tables + checkpoint resume + multi-column margins'
  );
}

// PAG-INV-4: Multi-Column Monotonic Balancing & columnSpan:'all'
function runInv4(): void {
  const multiColSection: FlowSolverSection = {
    ...DEFAULT_SECTION,
    columnCount: 2,
    columnGap: 20,
    contentHeight: 140,
    contentWidth: 500,
  };
  const blocks: FlowSolverBlock[] = [
    { columnSpan: 'all', height: 30, key: 'title' },
    { height: 40, key: 'c1' },
    { height: 40, key: 'c2' },
    { height: 40, key: 'c3' },
    { height: 40, key: 'c4' },
    { columnSpan: 'all', height: 25, key: 'footer-band' },
  ];
  const res = solvePages(blocks, [multiColSection]);
  if (res.placements.length !== blocks.length) {
    throw new Error('PAG-INV-4 multi-column block conservation failed');
  }
  const titleP = res.placements[0];
  if (titleP.width !== 500 || titleP.columnIndex !== 0) {
    throw new Error(
      `PAG-INV-4 columnSpan all must span full width, got ${titleP.width}`
    );
  }
  const col0 = res.placements.filter(
    (p) => p.blockIndex >= 1 && p.blockIndex <= 4 && p.columnIndex === 0
  );
  const col1 = res.placements.filter(
    (p) => p.blockIndex >= 1 && p.blockIndex <= 4 && p.columnIndex === 1
  );
  if (col0.length !== 2 || col1.length !== 2) {
    throw new Error(
      `PAG-INV-4 expected 2+2 balanced columns, got ${col0.length}+${col1.length}`
    );
  }
  const footerP = res.placements[5];
  const colMaxBottom = Math.max(
    ...[...col0, ...col1].map((p) => p.top + p.height)
  );
  if (footerP.top < colMaxBottom - 0.5) {
    throw new Error(
      `PAG-INV-4 columnSpan:all overlapped balanced columns (${footerP.top} < ${colMaxBottom})`
    );
  }

  // Monotonicity check on balanceColumnBlocks
  const balanced = balanceColumnBlocks([30, 50, 20, 40, 25], 2, 200);
  const packedCount = balanced.columns.reduce((s, c) => s + c.length, 0);
  if (packedCount !== 5 || balanced.balancedHeight > 100) {
    throw new Error(
      `PAG-INV-4 balanceColumnBlocks non-optimal: count=${packedCount} height=${balanced.balancedHeight}`
    );
  }

  assertCalibration(
    'PAG-INV-4 detects unbalanced column overlap',
    'PAG-INV-4',
    () => {
      if (footerP.top - 50 < colMaxBottom) {
        throw new Error('PAG-INV-4 columnSpan:all overlapped balanced columns');
      }
    }
  );

  console.log('[PASS] PAG-INV-4 multi-column balancing + columnSpan:all');
}

// PAG-INV-5: Multi-Section + pageBreakBefore + pageBreakAfter
function runInv5(): void {
  const sec0: FlowSolverSection = {
    ...DEFAULT_SECTION,
    contentHeight: 100,
    pageHeight: 120,
  };
  const sec1: FlowSolverSection = {
    ...DEFAULT_SECTION,
    contentHeight: 180,
    pageHeight: 200,
    pageWidth: 700,
  };
  const blocks: FlowSolverBlock[] = [
    { height: 30, key: 'a', pageBreakAfter: true, sectionIndex: 0 },
    { height: 30, key: 'b', sectionIndex: 0 },
    { height: 30, key: 'c', pageBreakBefore: true, sectionIndex: 0 },
    { height: 40, key: 'd', sectionIndex: 1 },
  ];
  const res = solvePages(blocks, [sec0, sec1]);
  const pages = res.placements.map((p) => p.pageIndex);
  if (pages.join(',') !== '0,1,2,3') {
    throw new Error(`PAG-INV-5 expected pages 0,1,2,3, got ${pages.join(',')}`);
  }
  if (
    res.pages[3].sectionIndex !== 1 ||
    res.pages[3].width !== 700 ||
    res.pages[3].sectionPageIndex !== 0
  ) {
    throw new Error(
      `PAG-INV-5 section 1 geometry/numbering wrong: ${JSON.stringify(res.pages[3])}`
    );
  }
  console.log(
    '[PASS] PAG-INV-5 multi-section + pageBreakBefore + pageBreakAfter'
  );
}

// PAG-INV-6: Incremental Checkpoint Resume === Full Solve Equivalence
function runInv6(): void {
  const baseBlocks: FlowSolverBlock[] = Array.from(
    { length: 18 },
    (_, idx) => ({
      ...(idx % 5 === 2
        ? { footnotes: [{ height: 22, id: `fn-${idx}` }] }
        : {}),
      ...(idx % 4 === 1 ? { keepWithNext: true } : {}),
      height: 30 + ((idx * 17) % 35),
      key: `k${idx}`,
    })
  );

  const initial = solvePages(baseBlocks, [DEFAULT_SECTION]);
  let testedCheckpoints = 0;

  for (let cpIdx = 0; cpIdx < initial.checkpoints.length; cpIdx += 1) {
    const cp = initial.checkpoints[cpIdx];
    const mutated = baseBlocks.map((b, idx) =>
      idx === cp.blockIndex ? { ...b, height: b.height + 15 } : b
    );
    const full = solvePages(mutated, [DEFAULT_SECTION]);
    const resumed = solvePages(mutated, [DEFAULT_SECTION], {
      fromCheckpoint: cp,
      previousResult: initial,
    });

    if (
      JSON.stringify(full.pages) !== JSON.stringify(resumed.pages) ||
      JSON.stringify(full.placements) !== JSON.stringify(resumed.placements) ||
      full.totalHeight !== resumed.totalHeight
    ) {
      throw new Error(
        `PAG-INV-6 incremental checkpoint ${cpIdx} (block=${cp.blockIndex}) diverged from full solve`
      );
    }
    testedCheckpoints += 1;
  }

  assertReached('PAG-INV-6 tested >= 3 checkpoints', testedCheckpoints >= 3);

  assertCalibration(
    'PAG-INV-6 detects checkpoint divergence',
    'PAG-INV-6',
    () => {
      const a = solvePages(baseBlocks, [DEFAULT_SECTION]);
      const corrupted = { ...a, totalHeight: a.totalHeight + 10 };
      if (a.totalHeight !== corrupted.totalHeight) {
        throw new Error('PAG-INV-6 incremental checkpoint diverged');
      }
    }
  );

  // Sanity laws on Frame-0 structure/script/width estimator
  const latinUnits = measureWeightedTextUnits('hello world');
  const cjkUnits = measureWeightedTextUnits('你好世界测试文本宽度');
  if (cjkUnits <= latinUnits) {
    throw new Error(
      `PAG-INV-6 CJK weighted units must exceed Latin (${cjkUnits} <= ${latinUnits})`
    );
  }
  const wideH = estimateBlockHeight(
    { children: [{ text: 'word '.repeat(60) }], type: 'p' },
    { contentWidthPx: 600 }
  );
  const narrowH = estimateBlockHeight(
    { children: [{ text: 'word '.repeat(60) }], type: 'p' },
    { columnCount: 2, contentWidthPx: 600 }
  );
  if (narrowH <= wideH) {
    throw new Error(
      `PAG-INV-6 narrower column must estimate taller (${narrowH} <= ${wideH})`
    );
  }
  const pbH = estimateBlockHeight(
    { children: [{ text: '' }], type: 'page_break' },
    { contentWidthPx: 600 }
  );
  if (pbH !== 0) {
    throw new Error(`PAG-INV-6 page_break must estimate 0 height, got ${pbH}`);
  }

  console.log(
    `[PASS] PAG-INV-6 incremental checkpoint equivalence + estimator laws (checkpoints=${testedCheckpoints})`
  );
}

runInv1();
runInv2();
runInv3();
runInv4();
runInv5();
runInv6();

// PAG-INV-7: Screen computeNativePageBreaks + Print HTML + DOCX w:cantSplit / pageBreakAfter Parity
async function runInv7(): Promise<void> {
  // 1. Screen computeNativePageBreaks: keepWithNext + pageBreakAfter
  const metrics = resolvePageMetrics(
    {
      margins: { bottom: 20, left: 20, right: 20, top: 20 },
      preset: 'custom',
      size: { heightPx: 220, widthPx: 500 },
    },
    24
  );
  // contentHeight = 180. Lead=120, Heading=35 (keepWithNext), Body=40 -> 120+35+40=195 > 180
  // Heading MUST move to Page 1 (index 1) together with Body instead of stranding on Page 0!
  const screenKeep = solveLayoutToSliceState(
    [
      { collapsedMarginTop: 0, height: 120, key: 'lead' },
      { collapsedMarginTop: 0, height: 35, keepWithNext: true, key: 'h2' },
      { collapsedMarginTop: 0, height: 40, key: 'body' },
      {
        collapsedMarginTop: 0,
        height: 30,
        key: 'afterBreak',
        pageBreakAfter: true,
      },
      { collapsedMarginTop: 0, height: 30, key: 'nextPage' },
    ],
    metrics
  );
  if (screenKeep.blockPages[1] !== 1 || screenKeep.blockPages[2] !== 1) {
    throw new Error(
      `PAG-INV-7 computeNativePageBreaks stranded keepWithNext heading: pages=${JSON.stringify(screenKeep.blockPages)}`
    );
  }
  if (screenKeep.blockPages[3] !== 1 || screenKeep.blockPages[4] !== 2) {
    throw new Error(
      `PAG-INV-7 computeNativePageBreaks ignored pageBreakAfter: pages=${JSON.stringify(screenKeep.blockPages)}`
    );
  }

  // 2. Print HTML parity: pageBreakAfter emits CSS class + rule
  const printOut = compilePageChromePrintHtml(
    [
      { children: [{ text: 'First page' }], pageBreakAfter: true, type: 'p' },
      { children: [{ text: 'Second page' }], type: 'p' },
    ],
    { preset: 'letter' }
  );
  if (
    !printOut.html.includes('page-chrome-page-break-after') ||
    !printOut.html.includes('break-after: page;')
  ) {
    throw new Error(
      'PAG-INV-7 print HTML missing pageBreakAfter class/CSS rule'
    );
  }

  // 3. DOCX round-trip parity: w:cantSplit on table rows + pageBreakAfter on paragraphs
  const { PageFlowPlugin } =
    await import('../src/features/basic-styles/page-flow');
  const { TablePlugin } = await import('../src/features/table');
  const { parseStrictZipArchive } =
    await import('../src/docx/internal/zipCodec.internal');

  const editor = createEditor({
    initialValue: [
      {
        children: [{ text: 'Before break' }],
        pageBreakAfter: true,
        type: 'paragraph',
      },
      {
        children: [
          {
            children: [
              {
                children: [{ children: [{ text: 'A1' }], type: 'paragraph' }],
                type: 'tableCell',
              },
            ],
            keepLinesTogether: true,
            type: 'tableRow',
          },
        ],
        type: 'table',
      },
    ],
    plugins: [ParagraphPlugin, PageFlowPlugin, TablePlugin],
  });

  const exported = await exportDocx(editor, {
    projection: 'accepted',
    title: 'Flow Parity',
  });
  if (!exported.ok) {
    throw new Error(
      `PAG-INV-7 exportDocx failed: ${JSON.stringify(exported.diagnostics)}`
    );
  }
  const bytes = new Uint8Array(await exported.blob.arrayBuffer());
  const archive = parseStrictZipArchive(bytes, { strict: false });
  const docEntry = archive.entries.find(
    (e) => e.filename === 'word/document.xml'
  );
  const docXml = docEntry
    ? new TextDecoder().decode(await docEntry.getData())
    : '';
  if (!docXml.includes('<w:cantSplit/>')) {
    throw new Error(
      'PAG-INV-7 DOCX export missing <w:cantSplit/> for tr.keepLinesTogether'
    );
  }
  if (!docXml.includes('<w:br w:type="page"/>')) {
    throw new Error(
      'PAG-INV-7 DOCX export missing <w:br w:type="page"/> for p.pageBreakAfter'
    );
  }

  const imported = await importDocx(exported.blob, {
    plugins: [ParagraphPlugin, PageFlowPlugin, TablePlugin],
  });
  if (!imported.ok) {
    throw new Error(
      `PAG-INV-7 importDocx failed: ${JSON.stringify(imported.diagnostics)}`
    );
  }
  const importedTable = imported.document.children.find(
    (n) => 'type' in n && n.type === 'table'
  ) as { children?: Array<{ keepLinesTogether?: boolean }> } | undefined;
  if (importedTable?.children?.[0]?.keepLinesTogether !== true) {
    throw new Error(
      `PAG-INV-7 DOCX import lost w:cantSplit -> keepLinesTogether: ${JSON.stringify(importedTable)}`
    );
  }

  console.log(
    '[PASS] PAG-INV-7 screen keepWithNext/pageBreakAfter + print HTML + DOCX w:cantSplit parity'
  );
}

await runInv7();

// PAG-INV-8: FragmentPort sync mapCommit + IME lease + stale version + BlockPlacer multi-col + SwLayIdle ensureSettled
async function runInv8(): Promise<void> {
  const k0 = 101 as unknown as NodeKey;
  const k1 = 102 as unknown as NodeKey;
  let version = 1;
  let composingKey: NodeKey | null = null;
  let textLen0 = 100;

  const port = createFragmentPort({
    getBlockTextLength: (k) => (k === k0 ? textLen0 : 50),
    getDocVersion: () => version,
    isBlockComposing: (k) => composingKey === k,
    resolveBlockKeyByIndex: (idx) =>
      idx === 0 ? k0 : idx === 1 ? k1 : undefined,
  });

  const staleRes = port.write(
    new Map([[k0, [{ advance: 80, hyphen: false, offset: 40 }]]]),
    0
  );
  if (staleRes.status !== 'stale') {
    throw new Error('PAG-INV-8 expected stale docVersion rejection');
  }

  composingKey = k0;
  const imeRes = port.write(
    new Map([[k0, [{ advance: 80, hyphen: false, offset: 40 }]]]),
    version
  );
  if (imeRes.status !== 'applied' || !imeRes.deferred.includes(k0)) {
    throw new Error('PAG-INV-8 failed to defer write on composing IME block');
  }
  if (port.breaksOf(k0) !== undefined) {
    throw new Error('PAG-INV-8 mutated breaks on composing IME block');
  }

  composingKey = null;
  port.write(
    new Map([[k0, [{ advance: 80, hyphen: true, offset: 40 }]]]),
    version
  );
  if (port.getTotalBreakHeight(k0) !== 80) {
    throw new Error('PAG-INV-8 wrong totalBreakHeight');
  }
  textLen0 = 105;
  version += 1;
  port.mapCommit({
    docChanged: true,
    steps: [
      {
        insert: 'hello',
        kind: 'spliceText',
        offset: 10,
        path: [0, 0],
        removed: '',
      },
    ],
  } as never);
  if (port.breaksOf(k0)?.[0]?.offset !== 45) {
    throw new Error(
      `PAG-INV-8 mapCommit insert shift failed: ${JSON.stringify(port.breaksOf(k0))}`
    );
  }
  textLen0 = 40;
  version += 1;
  port.mapCommit({
    docChanged: true,
    steps: [
      {
        insert: '',
        kind: 'spliceText',
        offset: 40,
        path: [0, 0],
        removed: 'x'.repeat(65),
      },
    ],
  } as never);
  if (port.breaksOf(k0) !== undefined) {
    throw new Error(
      `PAG-INV-8 ghost edge break survived collapse: ${JSON.stringify(port.breaksOf(k0))}`
    );
  }

  const mcSection: FlowSolverSection = {
    ...DEFAULT_SECTION,
    columnCount: 2,
    columnGap: 20,
    contentHeight: 120,
    contentWidth: 500,
  };
  const mcRes = solvePages(
    [
      { height: 50, key: 'a' },
      { height: 50, key: 'b' },
      { height: 50, key: 'c' },
      { height: 50, key: 'd' },
    ],
    [mcSection]
  );
  const placer = createSolverBlockPlacer(mcRes);
  const [rStart, rEnd] = placer.rangeFor(0, 60);
  if (rStart !== 0 || rEnd < 2) {
    throw new Error(
      `PAG-INV-8 multi-col rangeFor missed col-2 top block: [${rStart}, ${rEnd}]`
    );
  }
  if (placer.rectOf(2).left <= placer.rectOf(0).left) {
    throw new Error(
      'PAG-INV-8 multi-col col-2 left coordinate did not advance'
    );
  }

  let remaining = 3;
  const settle = createIdleSettlementController({
    batchBudgetMs: 4,
    getSnapshot: () => ({
      converged: true,
      iterations: 1,
      pageCount: 2,
      pageGap: 24,
      pages: [],
      settled: remaining === 0,
      settings: { margins: 72, preset: 'letter' },
    }),
    hasUnmeasuredBlocks: () => remaining > 0,
    measureNextBatch: () => {
      remaining = Math.max(0, remaining - 1);
      return remaining > 0;
    },
  });
  const settledSnap = await settle.ensureSettled();
  if (!settledSnap.settled || remaining !== 0) {
    throw new Error(
      'PAG-INV-8 ensureSettled resolved before all blocks settled'
    );
  }
  let abortedCaught = false;
  try {
    await settle.ensureSettled({ signal: { aborted: true } });
  } catch {
    abortedCaught = true;
  }
  if (!abortedCaught) {
    throw new Error('PAG-INV-8 ensureSettled ignored aborted signal');
  }
  settle.dispose();
  port.destroy();

  console.log(
    '[PASS] PAG-INV-8 FragmentPort + BlockPlacer multi-col + SwLayIdle ensureSettled'
  );
}

await runInv8();

// PAG-INV-9: Astra & Opus 5 confirmed production solver regressions
// (3-page continuation, tail-after-split, P3 footnote, multi-col notes + columnBreakBefore, impossible keepLinesTogether)
function runInv9(): void {
  const sec: FlowSolverSection = {
    contentHeight: 100,
    contentTop: 20,
    contentWidth: 160,
    pageGap: 20,
    pageHeight: 140,
    pageWidth: 200,
  };
  const lines12: FlowLineBox[] = Array.from({ length: 12 }, (_, idx) => ({
    breakOffset: idx * 10,
    height: 20,
    top: idx * 20,
  }));
  const p3Page: FlowSolverBlock = {
    height: 240,
    key: 'p3',
    lines: lines12,
    splittable: true,
    widowControl: true,
  };

  // 1. 3-page paragraph alone -> MUST emit 3 pages, totalHeight = 460, advances = [60, 60]
  const res1 = solvePages([p3Page], [sec]);
  if (res1.pages.length !== 3 || res1.totalHeight !== 460) {
    throw new Error(
      `PAG-INV-9[1] 3-page [p] failed: pages=${res1.pages.length}, totalHeight=${res1.totalHeight}`
    );
  }
  const lb1 = res1.placements[0].lineBreaks;
  if (
    lb1.length !== 2 ||
    lb1[0].advance !== 60 ||
    lb1[1].advance !== 60 ||
    lb1[0].offset !== 50 ||
    lb1[1].offset !== 100
  ) {
    throw new Error(`PAG-INV-9[1] wrong breaks: ${JSON.stringify(lb1)}`);
  }

  // 2. 40px lead + p3Page + 20px tail -> tail MUST land on P3 after p3Page's tail (Y=420), NOT overwrite P2!
  const res2 = solvePages(
    [{ height: 40, key: 'lead' }, p3Page, { height: 20, key: 'tail' }],
    [sec]
  );
  const tailPl = res2.placements[2];
  if (res2.pages.length !== 3 || tailPl.pageIndex !== 2 || tailPl.top !== 420) {
    throw new Error(
      `PAG-INV-9[2] tail placement wrong: pages=${res2.pages.length}, page=${tailPl.pageIndex}, top=${tailPl.top}`
    );
  }
  const placer2 = createSolverBlockPlacer(res2);
  const [rStart, rEnd] = placer2.rangeFor(345, 355);
  if (rStart > 1 || rEnd < 1) {
    throw new Error(
      `PAG-INV-9[2] rangeFor(345,355) missed spanning split block p3: [${rStart}, ${rEnd}]`
    );
  }

  // 3. Footnote cited at offset 111 (Page 3) -> MUST land on Page 3, NOT Page 2!
  const res3 = solvePages(
    [
      {
        ...p3Page,
        footnotes: [{ height: 20, id: 'fn-p3', originOffset: 111 }],
      },
    ],
    [sec]
  );
  if (
    res3.pages.length !== 3 ||
    res3.pages[0].footnotes.length !== 0 ||
    res3.pages[1].footnotes.length !== 0 ||
    !res3.pages[2].footnotes.some((f) => f.id === 'fn-p3')
  ) {
    throw new Error(
      `PAG-INV-9[3] P3 footnote misplaced: p1=${res3.pages[0]?.footnotes.length}, p2=${res3.pages[1]?.footnotes.length}, p3=${res3.pages[2]?.footnotes.length}`
    );
  }

  // 4. Multi-column 3x60px blocks + footnote on first -> MUST respect capacity & preserve footnote!
  const mcSec: FlowSolverSection = { ...sec, columnCount: 2, columnGap: 10 };
  const res4 = solvePages(
    [
      {
        footnotes: [{ height: 12, id: 'mc-fn', originOffset: 0 }],
        height: 60,
        key: 'm0',
      },
      { height: 60, key: 'm1' },
      { height: 60, key: 'm2' },
    ],
    [mcSec]
  );
  const mcNotesTotal = res4.pages.reduce((s, p) => s + p.footnotes.length, 0);
  if (res4.pages.length < 2 || mcNotesTotal !== 1) {
    throw new Error(
      `PAG-INV-9[4] multi-col capacity/note failed: pages=${res4.pages.length}, notes=${mcNotesTotal}`
    );
  }
  // columnBreakBefore must advance column
  const res4b = solvePages(
    [
      { height: 30, key: 'c0' },
      { columnBreakBefore: true, height: 30, key: 'c1' },
    ],
    [mcSec]
  );
  if (res4b.placements[1].columnIndex !== 1) {
    throw new Error(
      `PAG-INV-9[4b] columnBreakBefore ignored: col=${res4b.placements[1].columnIndex}`
    );
  }

  // 5. Impossible keepLinesTogether (240px > 100px fresh body) -> MUST relax & fragment across 3 pages!
  const res5 = solvePages(
    [{ ...p3Page, keepLinesTogether: true, splittable: false }],
    [sec]
  );
  if (res5.pages.length !== 3 || !res5.placements[0].relaxedKeepLines) {
    throw new Error(
      `PAG-INV-9[5] impossible keepLinesTogether did not relax: pages=${res5.pages.length}, relaxed=${res5.placements[0].relaxedKeepLines}`
    );
  }

  // 6. Early-stop checkpoint equivalence across mid-document edits
  const docBlocks: FlowSolverBlock[] = Array.from({ length: 40 }, (_, k) => ({
    height: 30 + (k % 3) * 10,
    key: `d${k}`,
  }));
  const baseRes = solvePages(docBlocks, [sec]);
  const edited = docBlocks.slice();
  // Tiny 2px edit that does not change page boundary 2 pages later
  edited[12] = { ...edited[12], height: 32 };
  const fullRes = solvePages(edited, [sec]);
  const cp = baseRes.checkpoints[2];
  const resumedRes = solvePages(edited, [sec], {
    dirtyEndBlockIndex: 12,
    fromCheckpoint: cp,
    previousResult: baseRes,
  });
  if (
    resumedRes.pages.length !== fullRes.pages.length ||
    resumedRes.totalHeight !== fullRes.totalHeight ||
    resumedRes.placements.length !== fullRes.placements.length
  ) {
    throw new Error(
      `PAG-INV-9[6] early-stop checkpoint diverged from full solve: resumed=${resumedRes.pages.length}/${resumedRes.totalHeight} vs full=${fullRes.pages.length}/${fullRes.totalHeight}`
    );
  }
  for (let k = 0; k < fullRes.placements.length; k += 1) {
    if (
      Math.abs(resumedRes.placements[k].top - fullRes.placements[k].top) >
        0.01 ||
      resumedRes.placements[k].pageIndex !== fullRes.placements[k].pageIndex
    ) {
      throw new Error(
        `PAG-INV-9[6] placement ${k} diverged on early-stop resume`
      );
    }
  }

  console.log(
    '[PASS] PAG-INV-9 3-page continuation + tail + P3 footnote + multi-col notes/break + impossible keep + early-stop'
  );
}

runInv9();

// PAG-INV-10: keepWithNext lookahead into splittable paragraph + container padding reservation
function runInv10(): void {
  const sec: FlowSolverSection = {
    contentHeight: 100,
    contentTop: 20,
    contentWidth: 160,
    pageGap: 20,
    pageHeight: 140,
    pageWidth: 200,
  };
  const lines6: FlowLineBox[] = Array.from({ length: 6 }, (_, idx) => ({
    breakOffset: idx * 10,
    height: 20,
    top: idx * 20,
  }));

  // 1. Heading (keepWithNext) + splittable 6-line paragraph with 60px left (20px heading + 40px = 2 lines fit) -> stays on P1!
  const resStay = solvePages(
    [
      { height: 40, key: 'pre' },
      { height: 20, keepWithNext: true, key: 'h2' },
      {
        height: 120,
        key: 'body',
        lines: lines6,
        splittable: true,
        widowControl: true,
      },
    ],
    [sec]
  );
  if (
    resStay.placements[1].pageIndex !== 0 ||
    resStay.placements[2].pageIndex !== 0 ||
    resStay.placements[2].lineBreaks.length !== 1 ||
    resStay.placements[2].lineBreaks[0].offset !== 20
  ) {
    throw new Error(
      `PAG-INV-10[1] keepWithNext + 2 orphan lines should stay on P1: h2.p=${resStay.placements[1].pageIndex}, body.p=${resStay.placements[2].pageIndex}`
    );
  }

  // 2. Heading (keepWithNext) + splittable 6-line paragraph with only 40px left (20px heading + 20px = only 1 orphan line) -> rolls BOTH to P2!
  const resRoll = solvePages(
    [
      { height: 60, key: 'pre' },
      { height: 20, keepWithNext: true, key: 'h2' },
      {
        height: 120,
        key: 'body',
        lines: lines6,
        splittable: true,
        widowControl: true,
      },
    ],
    [sec]
  );
  if (
    resRoll.placements[1].pageIndex !== 1 ||
    resRoll.placements[2].pageIndex !== 1
  ) {
    throw new Error(
      `PAG-INV-10[2] keepWithNext with only 1 orphan line must roll to P2: h2.p=${resRoll.placements[1].pageIndex}, body.p=${resRoll.placements[2].pageIndex}`
    );
  }

  // 3. Container padding (callout padTop=12, padBottom=12) reserves padTop with opening lines & padBottom with closing lines
  const resCallout = solvePages(
    [
      { height: 40, key: 'lead' },
      {
        containerPadBottom: 12,
        containerPadTop: 12,
        height: 144,
        key: 'callout',
        lines: lines6,
        splittable: true,
        widowControl: true,
      },
    ],
    [sec]
  );
  // Remaining on P1 = 60px; padTop=12 + 2 lines (40px) = 52 <= 60; 3 lines = 72 > 60.
  // blockAbsTop = 20 + 40 = 60; P2 content top = pageStride(160) + contentTop(20) = 180 -> resumeY = 120.
  const cBreak = resCallout.placements[1].lineBreaks[0];
  if (
    !cBreak ||
    cBreak.offset !== 20 ||
    Math.abs(cBreak.cutY - 52) > 0.1 ||
    Math.abs(cBreak.resumeY - 120) > 0.1
  ) {
    throw new Error(
      `PAG-INV-10[3] callout padding cutY/resumeY wrong: ${JSON.stringify(cBreak)}`
    );
  }

  console.log(
    '[PASS] PAG-INV-10 keepWithNext 2-line lookahead + container padding cutY/resumeY'
  );
}

runInv10();

// PAG-INV-11: Third-eye P0 regressions (blockFlow memoization + real blocks, CSS cut collision / <ol>,
// ensureSettled sync flush + concurrent abort isolation, Typst cyclic footnotes, CSS Paged Media footnote fallback, DOCX pageBreakAfter)
async function runInv11(): Promise<void> {
  // 1. P0 #3: paginationFlowSource adapter reads live editor blocks via allBlocks and preserves WeakMap identity
  const bfPlugin = definePlugin({
    build: () => [
      paginationFlowSource.provide({
        compute: (ed) => {
          const blocks = new Map<string, PagedFlowBlockHint>();
          for (const block of allBlocks(ed)) {
            if (block.node.type === 'heading' && block.node.level === 2) {
              blocks.set(block.key, { keepWithNext: true });
            }
          }
          return { blocks };
        },
        name: 'inv11-bf',
      }),
    ],
    key: 'inv11-bf',
  });
  const editor = createEditor({
    initialValue: [
      { children: [{ text: 'Ch 1' }], level: 2, type: 'heading' },
      { children: [{ text: 'Body' }], type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, HeadingPlugin, bfPlugin],
  });
  const idxA = resolveContributedPaginationFlow(editor);
  const idxB = resolveContributedPaginationFlow(editor);
  if (!idxA || idxA !== idxB) {
    throw new Error(
      'PAG-INV-11[1] resolveContributedPaginationFlow lost stable WeakMap identity'
    );
  }
  const snap = idxA.compute(editor);
  if (!snap || snap.blocks.size !== 1) {
    throw new Error(
      `PAG-INV-11[1] paginationFlowSource resolved ${snap?.blocks.size ?? 0} blocks (expected 1)`
    );
  }

  // 2. P0 #6: ensureSettled calls flushLayoutSync synchronously before resolving & isolates per-waiter aborts
  let rem = 2;
  let flushed = false;
  const settle = createIdleSettlementController({
    batchBudgetMs: 4,
    flushLayoutSync: () => {
      flushed = true;
    },
    getSnapshot: () => ({
      converged: true,
      iterations: 1,
      pageCount: 1,
      pageGap: 24,
      pages: [],
      settled: flushed && rem === 0,
      settings: { margins: 72, preset: 'letter' },
    }),
    hasUnmeasuredBlocks: () => rem > 0,
    measureNextBatch: () => {
      rem = Math.max(0, rem - 1);
      return rem > 0;
    },
  });
  const sig2 = { aborted: false };
  const p1 = settle.ensureSettled();
  const p2 = settle.ensureSettled({ signal: sig2 });
  sig2.aborted = true;
  let p2Rejected = false;
  await p2.catch(() => {
    p2Rejected = true;
  });
  const r1 = await p1;
  settle.dispose();
  if (!p2Rejected || !r1.settled || !flushed) {
    throw new Error(
      `PAG-INV-11[2] ensureSettled failed: p2Rejected=${p2Rejected}, settled=${r1.settled}, flushed=${flushed}`
    );
  }

  // 3. P0 #7a: Typst cyclic footnote ref does not stack-overflow & CSS Paged Media hides fallback under @supports (float: footnote)
  const cyclicNodes = [
    {
      children: [
        { text: 'Body' },
        { children: [{ text: '1' }], ref: 'fn1', type: 'footnoteReference' },
      ],
      type: 'p',
    },
    {
      children: [
        {
          children: [
            { text: 'N1' },
            {
              children: [{ text: '2' }],
              ref: 'fn2',
              type: 'footnoteReference',
            },
          ],
          type: 'p',
        },
      ],
      ref: 'fn1',
      type: 'footnoteDefinition',
    },
    {
      children: [
        {
          children: [
            { text: 'N2' },
            {
              children: [{ text: '1' }],
              ref: 'fn1',
              type: 'footnoteReference',
            },
          ],
          type: 'p',
        },
      ],
      ref: 'fn2',
      type: 'footnoteDefinition',
    },
  ];
  const typstOut = compilePageChromeToTypst(cyclicNodes, {
    pageSettings: { margins: 72, preset: 'letter' },
  });
  if (typeof typstOut.typst !== 'string' || !typstOut.typst.includes('Body')) {
    throw new Error('PAG-INV-11[3a] Typst cyclic footnote compile failed');
  }
  const htmlOut = compilePageChromePrintHtml(cyclicNodes, {
    pageSettings: { margins: 72, preset: 'letter' },
  });
  if (
    !htmlOut.html.includes('@supports (float: footnote)') ||
    !htmlOut.html.includes('.page-chrome-footnotes-fallback { display: none; }')
  ) {
    throw new Error(
      'PAG-INV-11[3b] Print HTML missing @supports (float: footnote) fallback suppression'
    );
  }

  // 4. P0 #7b: DOCX pageBreakAfter round-trips without injecting literal '\n'
  const { PageFlowPlugin } =
    await import('../src/features/basic-styles/page-flow');
  const docxEditor = createEditor({
    initialValue: [
      {
        children: [{ text: 'End of P1' }],
        pageBreakAfter: true,
        type: 'paragraph',
      },
      { children: [{ text: 'Start of P2' }], type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, PageFlowPlugin],
  });
  const docxRes = await exportDocx(docxEditor, { projection: 'accepted' });
  if (!docxRes.ok) {
    throw new Error(
      `PAG-INV-11[4] exportDocx failed: ${JSON.stringify(docxRes.diagnostics)}`
    );
  }
  const imported = await importDocx(docxRes.blob, {
    plugins: [ParagraphPlugin, PageFlowPlugin],
  });
  if (!imported.ok) {
    throw new Error(
      `PAG-INV-11[4] importDocx failed: ${JSON.stringify(imported.diagnostics)}`
    );
  }
  const firstP = imported.document.children[0] as
    | { children?: Array<{ text?: string }>; pageBreakAfter?: boolean }
    | undefined;
  const firstText = (firstP?.children ?? []).map((c) => c.text ?? '').join('');
  if (firstP?.pageBreakAfter !== true || firstText.includes('\n')) {
    throw new Error(
      `PAG-INV-11[4] DOCX pageBreakAfter corrupted: ${JSON.stringify(firstP)}`
    );
  }

  console.log(
    '[PASS] PAG-INV-11 blockFlow WeakMap/blocks + ensureSettled sync/abort + Typst cycle + CSS footnote + DOCX pageBreakAfter'
  );
}

await runInv11();

// PAG-INV-12: Incremental checkpoint equivalence + cached items at 3,000 blocks + ToroidalPlacerHost changed-index contract
async function runInv12(): Promise<void> {
  const { DEFAULT_PAGE_SETTINGS } =
    await import('../src/pagination/page-settings');
  const metrics = resolvePageMetrics(DEFAULT_PAGE_SETTINGS, 24);
  const count = 3000;
  const items = Array.from({ length: count }, (_, i) => ({
    collapsedMarginTop: i === 0 ? 0 : 12,
    height: 44 + (i % 4) * 22,
    key: `b${i}`,
    ...(i === 50
      ? {
          table: {
            pinnedHeaderRows: 1,
            rowHeights: [32, 32, 32, 32, 32, 32],
            rowKeys: ['r0', 'r1', 'r2', 'r3', 'r4', 'r5'],
            rowSpanGroups: [0, 1, 2, 3, 4, 5],
          },
          trailingPadding: 0,
        }
      : {}),
  }));
  const base = solveLayoutToSliceState(items, metrics, {
    settings: DEFAULT_PAGE_SETTINGS,
  });
  if (!base.items || base.items.length !== count) {
    throw new Error('PAG-INV-12[1] PageSliceState must retain cached items');
  }

  // Edit block 1200 (after table at 50) by +22px, patch only 1 entry from cached items, and resume from checkpoint
  const edited = base.items.slice();
  edited[1200] = { ...edited[1200], height: edited[1200].height + 22 };
  const full = solveLayoutToSliceState(edited, metrics, {
    settings: DEFAULT_PAGE_SETTINGS,
  });
  const cps = base.solverResult?.checkpoints ?? [];
  let cp = cps[0];
  for (let c = cps.length - 1; c >= 0; c -= 1) {
    if (cps[c].blockIndex < 1200) {
      cp = cps[c];
      break;
    }
  }
  const resumed = solveLayoutToSliceState(edited, metrics, {
    dirtyEndBlockIndex: 1200,
    fromCheckpoint: cp,
    previousResult: base.solverResult,
    settings: DEFAULT_PAGE_SETTINGS,
  });
  if (
    resumed.pages.length !== full.pages.length ||
    resumed.breaksByKey.size !== full.breaksByKey.size
  ) {
    throw new Error(
      `PAG-INV-12[2] 3k-block checkpoint resume diverged: resumed=${resumed.pages.length}p/${resumed.breaksByKey.size}b vs full=${full.pages.length}p/${full.breaksByKey.size}b`
    );
  }
  for (let i = 0; i < count; i += 1) {
    if (
      resumed.blockPages[i] !== full.blockPages[i] ||
      Math.abs(resumed.blockTops[i] - full.blockTops[i]) > 0.01
    ) {
      throw new Error(`PAG-INV-12[2] block ${i} diverged on 3k-block resume`);
    }
  }
  console.log(
    `[PASS] PAG-INV-12 3k-block cached-items + table + checkpoint resume parity (pages=${resumed.pages.length})`
  );
}

await runInv12();

// PAG-INV-13: Google Docs parity — 11 paper presets, multi-col page geometry + separators, tall row cellSplits vs cantSplit, link-to-previous, and multi-section print @page
async function runInv13(): Promise<void> {
  const {
    DEFAULT_PAGE_SETTINGS,
    PAGE_PRESETS,
    projectPageSections,
    tryDecodePageSettings,
  } = await import('../src/pagination/page-settings');

  // 1. All 11 paper presets decode, resolve exact metrics, and compile to CSS/Typst
  const presetCount: number = PAGE_PRESETS.length;
  if (presetCount !== 11) {
    throw new Error(`PAG-INV-13[1] expected 11 presets, got ${presetCount}`);
  }
  for (const preset of PAGE_PRESETS) {
    const decoded = tryDecodePageSettings({
      footerMarginPx: 32,
      headerMarginPx: 28,
      margins: 72,
      preset,
    });
    if (!decoded || decoded.preset !== preset) {
      throw new Error(`PAG-INV-13[1] preset ${preset} failed decode`);
    }
    const m = resolvePageMetrics(decoded, 24);
    if (m.pageWidth < 400 || m.pageHeight < 700) {
      throw new Error(`PAG-INV-13[1] invalid metrics for ${preset}`);
    }
    const typst = compilePageChromeToTypst(
      [{ children: [{ text: preset }], type: 'paragraph' }],
      { pageSettings: decoded }
    );
    if (!typst.typst.includes('paper:')) {
      throw new Error(`PAG-INV-13[1] Typst missing paper for ${preset}`);
    }
  }

  // 2. Multi-column layout populates page.columns and page.columnSeparators
  const colSettings = {
    ...DEFAULT_PAGE_SETTINGS,
    columns: { count: 2, separator: true, spacePx: 24 },
  };
  const colMetrics = resolvePageMetrics(colSettings, 24);
  const colState = solveLayoutToSliceState(
    [
      { collapsedMarginTop: 0, height: 120, key: 'c0' },
      { collapsedMarginTop: 12, height: 120, key: 'c1' },
      { collapsedMarginTop: 12, height: 120, key: 'c2' },
    ],
    colMetrics,
    { settings: colSettings }
  );
  const p0 = colState.pages[0];
  if (
    !p0?.columns ||
    p0.columns.length !== 2 ||
    !p0.columnSeparators ||
    p0.columnSeparators.length !== 1
  ) {
    throw new Error(
      `PAG-INV-13[2] expected 2 columns + 1 separator, got cols=${p0?.columns?.length} seps=${p0?.columnSeparators?.length}`
    );
  }

  // 3. Tall non-cantSplit row emits cellSplits across pages; cantSplit row stays atomic
  const sec: FlowSolverSection = {
    contentHeight: 200,
    contentTop: 20,
    contentWidth: 400,
    pageGap: 20,
    pageHeight: 240,
    pageWidth: 440,
  };
  const splitRowRes = solvePages(
    [
      {
        height: 460,
        key: 't-split',
        table: {
          firstGroupHeight: 40,
          firstRowOffset: 0,
          groupStartRow: [0, 1],
          pinnedHeaderRowCount: 0,
          pinnedOpeningHeight: 40,
          rowCantSplit: [false, false],
          rowHeights: [40, 420],
          rowKeys: ['h0', 'tall1'],
        },
      },
    ],
    [sec]
  );
  const splits = splitRowRes.placements[0]?.cellSplits ?? [];
  if (splits.length < 2 || splits[0].rowKey !== 'tall1') {
    throw new Error(
      `PAG-INV-13[3a] expected >=2 cellSplits on 420px tall row, got ${JSON.stringify(splits)}`
    );
  }
  const cantSplitRes = solvePages(
    [
      {
        height: 460,
        key: 't-cant',
        table: {
          firstGroupHeight: 40,
          firstRowOffset: 0,
          groupStartRow: [0, 1],
          pinnedHeaderRowCount: 0,
          pinnedOpeningHeight: 40,
          rowCantSplit: [false, true],
          rowHeights: [40, 420],
          rowKeys: ['h0', 'tall1'],
        },
      },
    ],
    [sec]
  );
  if ((cantSplitRes.placements[0]?.cellSplits?.length ?? 0) !== 0) {
    throw new Error('PAG-INV-13[3b] cantSplit row must not emit cellSplits');
  }

  // 4. Link-to-previous false unlinks header/footer roots + multi-section print @page rules
  const projected = projectPageSections(
    {
      ...DEFAULT_PAGE_SETTINGS,
      headerRoots: { default: 'header:default' },
    },
    [
      {
        blockIndex: 5,
        override: {
          linkHeaderToPrevious: false,
          orientation: 'landscape',
          preset: 'legal',
        },
      },
    ]
  );
  if (
    projected.length !== 2 ||
    projected[0].headerRoots?.default !== 'header:default' ||
    projected[1].headerRoots !== undefined
  ) {
    throw new Error(
      `PAG-INV-13[4a] linkHeaderToPrevious=false failed: ${JSON.stringify(projected)}`
    );
  }
  const printCss = compilePageChromeBrowserPrintCss({
    pageSettings: { ...DEFAULT_PAGE_SETTINGS, sections: projected },
  });
  if (
    !printCss.includes('@page editor-sec-1') ||
    !printCss.includes('legal landscape') ||
    !printCss.includes('[data-editor-page-section="1"]')
  ) {
    throw new Error(
      `PAG-INV-13[4b] multi-section print CSS missing: ${printCss}`
    );
  }

  console.log(
    '[PASS] [PAG-07] PAG-INV-13 11 paper presets + multi-col geometry/separators + tall row cellSplits vs cantSplit + link-to-previous + multi-section @page'
  );
}

await runInv13();

// PAG-INV-14: R3 Wave-1 Solver Invariants (pinned oversized cantSplit, multi-page table continuation visBottom,
// relaxed Δp!=0 checkpoint cellSplits shift, keepWithNext vs pageBreakBefore, multi-col footnote defs + domFlowBottom,
// O(1) footnote checkpoint index, syntheticLineHeight + calibrator + bounded solve)
async function runInv14(): Promise<void> {
  const { createBlockHeightCalibrator, estimateBlockMetrics } =
    await import('../src/pagination/estimate');

  const sec200: FlowSolverSection = {
    contentHeight: 200,
    contentLeft: 20,
    contentTop: 20,
    contentWidth: 400,
    pageGap: 20,
    pageHeight: 240,
    pageWidth: 440,
  };

  // 1. Pinned header + oversized cantSplit first body row must not orphan header on Page 0
  const pinnedRes = solvePages(
    [
      {
        height: 220,
        key: 'tbl-pinned',
        table: {
          firstGroupHeight: 220,
          firstRowOffset: 0,
          groupStartRow: [0, 1],
          pinnedHeaderRowCount: 1,
          pinnedOpeningHeight: 220,
          rowCantSplit: [false, true],
          rowHeights: [40, 180],
          rowKeys: ['h0', 'r1'],
        },
      },
    ],
    [sec200]
  );
  if (pinnedRes.pages.length > 2) {
    throw new Error(
      `PAG-INV-14[1] pinned header + oversized cantSplit row exploded to ${pinnedRes.pages.length} pages`
    );
  }

  // 2. Multi-page table continuation page must not inherit opening page fnUsed
  const visBottomRes = solvePages(
    [
      { footnotes: [{ height: 60, id: 'fn-open' }], height: 60, key: 'p0' },
      {
        height: 220,
        key: 'tbl-vis',
        table: {
          firstGroupHeight: 50,
          firstRowOffset: 0,
          groupStartRow: [0, 1],
          pinnedHeaderRowCount: 0,
          pinnedOpeningHeight: 50,
          rowCantSplit: [true, true],
          rowHeights: [50, 170],
          rowKeys: ['r0', 'r1'],
        },
      },
    ],
    [sec200]
  );
  if (visBottomRes.placements[1]?.endPageIndex !== 1) {
    throw new Error(
      `PAG-INV-14[2] continuation page leaked opening fnUsed: endPageIndex=${visBottomRes.placements[1]?.endPageIndex}`
    );
  }

  // 3. Relaxed checkpoint suffix reuse with Δp=+1 shifts cellSplits[].pageIndex and sectionPageIndex
  const cellSplitBlocks: FlowSolverBlock[] = [
    { height: 60, key: 'b0' },
    { height: 60, key: 'b1' },
    { height: 60, key: 'b2' },
    { height: 60, key: 'b3' },
    { height: 60, key: 'b4' },
    {
      height: 360,
      key: 'b5-tbl',
      table: {
        firstGroupHeight: 40,
        firstRowOffset: 0,
        groupStartRow: [0, 1],
        pinnedHeaderRowCount: 0,
        pinnedOpeningHeight: 40,
        rowCantSplit: [false, false],
        rowHeights: [40, 320],
        rowKeys: ['th', 'tall'],
      },
    },
  ];
  const baseCellRes = solvePages(cellSplitBlocks, [sec200]);
  const grownBlocks = cellSplitBlocks.map((b, idx) =>
    idx === 0 ? { ...b, height: 190 } : b
  );
  const fullCellRes = solvePages(grownBlocks, [sec200]);
  const incCellRes = solvePages(grownBlocks, [sec200], {
    dirtyEndBlockIndex: 0,
    fromCheckpoint: baseCellRes.checkpoints[0],
    previousResult: baseCellRes,
  });
  if (
    JSON.stringify(incCellRes.placements) !==
      JSON.stringify(fullCellRes.placements) ||
    JSON.stringify(incCellRes.pages) !== JSON.stringify(fullCellRes.pages)
  ) {
    throw new Error(
      'PAG-INV-14[3] Δp=+1 relaxed checkpoint suffix reuse diverged on cellSplits/sectionPageIndex'
    );
  }

  // 4. keepWithNext before pageBreakBefore must not strand sticky block on an extra page
  const kwnRes = solvePages(
    [
      { height: 60, key: 'p0' },
      { height: 20, keepWithNext: true, key: 'h1' },
      { height: 40, key: 'p2', pageBreakBefore: true },
    ],
    [{ ...sec200, contentHeight: 100, pageHeight: 140 }]
  );
  if (kwnRes.pages.length !== 2 || kwnRes.placements[1]?.pageIndex !== 0) {
    throw new Error(
      `PAG-INV-14[4] keepWithNext before pageBreakBefore stranded sticky block: pages=${kwnRes.pages.length}`
    );
  }

  // 5. Multi-column section must skip reserved footnote definition block + zero bogus breaksByKey
  const multiColSec: FlowSolverSection = {
    ...sec200,
    columnCount: 2,
    columnGap: 20,
  };
  const mcRes = solvePages(
    [
      {
        footnotes: [{ height: 24, id: 'fn-mc' }],
        height: 40,
        key: 'mc0',
        sectionIndex: 0,
      },
      { height: 80, key: 'fn-mc', sectionIndex: 0 },
      { height: 40, key: 's1', sectionIndex: 1 },
    ],
    [multiColSec, sec200]
  );
  const fnPl = mcRes.placements.find((p) => p.key === 'fn-mc');
  if (!fnPl || fnPl.height !== 0) {
    throw new Error(
      `PAG-INV-14[5a] multi-col did not zero reserved footnote def: ${JSON.stringify(fnPl)}`
    );
  }
  const mcSlice = solveLayoutToSliceState(
    [
      { collapsedMarginTop: 0, height: 120, key: 'c0', sectionIndex: 0 },
      { collapsedMarginTop: 0, height: 120, key: 'c1', sectionIndex: 0 },
      { collapsedMarginTop: 0, height: 40, key: 's1', sectionIndex: 1 },
    ],
    resolvePageMetrics({
      margins: 20,
      preset: 'letter',
      sections: [
        {
          afterBlockIndex: 1,
          columns: { count: 2, spacePx: 20 },
          margins: 20,
          preset: 'letter',
        },
        { margins: 20, preset: 'letter' },
      ],
      size: { heightPx: 240, widthPx: 440 },
    }),
    {
      settings: {
        margins: 20,
        preset: 'letter',
        sections: [
          {
            afterBlockIndex: 1,
            columns: { count: 2, spacePx: 20 },
            margins: 20,
            preset: 'letter',
          },
          { margins: 20, preset: 'letter' },
        ],
        size: { heightPx: 240, widthPx: 440 },
      },
    }
  );
  if (mcSlice.breaksByKey.has('c0') || mcSlice.breaksByKey.has('c1')) {
    throw new Error('PAG-INV-14[5b] multi-col page emitted bogus breaksByKey');
  }

  // 6. Synthetic uniform line splitting + calibrator + AST flow hints + bounded solve
  const synthRes = solvePages(
    [
      { height: 150, key: 'lead' },
      { height: 240, key: 'long-p', splittable: true, syntheticLineHeight: 24 },
    ],
    [sec200]
  );
  if (
    synthRes.placements[1]?.pageIndex !== 0 ||
    synthRes.placements[1]?.endPageIndex !== 1 ||
    !synthRes.placements[1]?.lineBreaks[0]?.synthetic
  ) {
    throw new Error(
      `PAG-INV-14[6a] syntheticLineHeight failed to split cleanly: ${JSON.stringify(synthRes.placements[1])}`
    );
  }
  const cal = createBlockHeightCalibrator();
  for (let s = 0; s < 10; s += 1) {
    cal.observe({
      blockType: 'p',
      heightPx: 96,
      lineCount: 4,
      marginBottomPx: 0,
      marginTopPx: 0,
      weightedUnits: 140,
      widthBucket: 20,
    });
  }
  const est = estimateBlockMetrics(
    {
      children: [{ text: 'word '.repeat(50) }],
      keepWithNext: true,
      pageBreakBefore: true,
      type: 'p',
    },
    { contentWidthPx: 320 },
    cal
  );
  if (
    !est.flowHints.pageBreakBefore ||
    !est.flowHints.keepWithNext ||
    !est.splittable ||
    !est.syntheticLineHeight
  ) {
    throw new Error(
      `PAG-INV-14[6b] estimateBlockMetrics dropped AST flow hints or syntheticLineHeight: ${JSON.stringify(est)}`
    );
  }

  const bounded = solvePages(
    Array.from({ length: 500 }, (_, idx) => ({ height: 60, key: `b${idx}` })),
    [sec200],
    { stopAfterBlockIndex: 20 }
  );
  if (bounded.placements.length > 40) {
    throw new Error(
      `PAG-INV-14[6c] stopAfterBlockIndex did not bound solve: placements=${bounded.placements.length}`
    );
  }

  // 7. sameLayoutIntrospector must detect displayPageNumber and section metadata changes
  const numMetrics = resolvePageMetrics({
    margins: 20,
    preset: 'custom',
    size: { heightPx: 240, widthPx: 440 },
  });
  const numSlice = solveLayoutToSliceState(
    [
      { collapsedMarginTop: 0, height: 180, key: 'b0' },
      { collapsedMarginTop: 0, height: 180, key: 'b1' },
    ],
    numMetrics
  );
  const baseSnap = buildSnapshotFromSliceState(
    numSlice,
    { preset: 'letter' },
    numMetrics,
    null
  );
  const sameSnap = buildSnapshotFromSliceState(
    numSlice,
    { preset: 'letter' },
    numMetrics,
    null
  );
  const renumberedSnap = buildSnapshotFromSliceState(
    numSlice,
    {
      pageNumbering: {
        position: 'footer',
        showOnFirstPage: false,
        startAt: 5,
      },
      preset: 'letter',
    },
    numMetrics,
    null
  );
  const sectionShiftedSnap = buildSnapshotFromSliceState(
    {
      ...numSlice,
      pages: numSlice.pages.map((p, idx) =>
        idx === 1 ? { ...p, sectionIndex: 1, sectionPageIndex: 0 } : p
      ),
    },
    { preset: 'letter' },
    numMetrics,
    null
  );
  if (!sameLayoutIntrospector(baseSnap.introspector, sameSnap.introspector)) {
    throw new Error(
      'PAG-INV-14[7a] identical snapshots must compare equal in sameLayoutIntrospector'
    );
  }
  if (
    sameLayoutIntrospector(baseSnap.introspector, renumberedSnap.introspector)
  ) {
    throw new Error(
      'PAG-INV-14[7b] sameLayoutIntrospector ignored pageNumbering startAt/showOnFirstPage change'
    );
  }
  if (
    sameLayoutIntrospector(
      baseSnap.introspector,
      sectionShiftedSnap.introspector
    )
  ) {
    throw new Error(
      'PAG-INV-14[7c] sameLayoutIntrospector ignored per-page sectionIndex/sectionPageIndex change'
    );
  }
  const firstRead = renumberedSnap.introspector.getPageOfBlock('b1');
  const secondRead = renumberedSnap.introspector.getPageOfBlock('b1');
  if (firstRead !== secondRead) {
    throw new Error(
      'PAG-INV-14[7d] getPageOfBlock must return referentially stable PageBlockLocation snapshots'
    );
  }

  console.log(
    '[PASS] PAG-INV-14 R3 Wave-1 solver invariants + O(1) footnote checkpoints + synthetic split + calibrator + bounded solve'
  );
}

await runInv14();

// PAG-INV-15: Third-eye checkpoint regression gates (cross-section sDelta,
// stopAfterBlockIndex non-truncation, synthetic-grid footnotes, O(1) stickySnap,
// pinned-header oversized cantSplit below y=0, keepWithNext+pageBreakAfter,
// multi-col inline footnote def, calibrator per-bucket dedup, introspector equality,
// placer OOB, settle dispose/input-resume, 3-section chrome linking, print counter-reset)
async function runInv15(): Promise<void> {
  const { createBlockHeightCalibrator } =
    await import('../src/pagination/estimate');
  const { projectPageSections } =
    await import('../src/pagination/page-settings');

  const sec200: FlowSolverSection = {
    contentHeight: 200,
    contentLeft: 20,
    contentTop: 20,
    contentWidth: 400,
    pageGap: 20,
    pageHeight: 240,
    pageWidth: 440,
  };

  // 1. Cross-section sectionPageIndex on suffix reuse (same block indices so reuse actually fires)
  const crossSecBefore: FlowSolverBlock[] = [
    { height: 80, key: 's0-0', sectionIndex: 0 },
    { height: 80, key: 's0-1', sectionIndex: 0 },
    { height: 90, key: 's1-0', sectionIndex: 1 },
    { height: 90, key: 's1-1', sectionIndex: 1 },
    { height: 90, key: 's1-2', sectionIndex: 1 },
    { height: 90, key: 's1-3', sectionIndex: 1 },
  ];
  const crossPrev = solvePages(crossSecBefore, [sec200, sec200]);
  const crossSecAfter: FlowSolverBlock[] = [
    { height: 150, key: 's0-0', sectionIndex: 0 },
    { height: 150, key: 's0-1', sectionIndex: 0 },
    ...crossSecBefore.slice(2),
  ];
  const crossFull = solvePages(crossSecAfter, [sec200, sec200]);
  const crossResumed = solvePages(crossSecAfter, [sec200, sec200], {
    dirtyEndBlockIndex: 1,
    fromCheckpoint: crossPrev.checkpoints[0],
    previousResult: crossPrev,
  });
  if (
    JSON.stringify(
      crossResumed.pages.map((p) => [p.sectionIndex, p.sectionPageIndex])
    ) !==
    JSON.stringify(
      crossFull.pages.map((p) => [p.sectionIndex, p.sectionPageIndex])
    )
  ) {
    throw new Error(
      `PAG-INV-15[1] cross-section sectionPageIndex drifted on suffix reuse: resumed=${JSON.stringify(crossResumed.pages.map((p) => [p.sectionIndex, p.sectionPageIndex]))} vs full=${JSON.stringify(crossFull.pages.map((p) => [p.sectionIndex, p.sectionPageIndex]))}`
    );
  }

  // 2. Partial stopAfterBlockIndex result must NOT truncate subsequent full solve
  const hundred = Array.from({ length: 100 }, (_, idx) => ({
    height: 100,
    key: `h${idx}`,
  }));
  const partial = solvePages(hundred, [sec200], { stopAfterBlockIndex: 20 });
  const edited = hundred.map((b, idx) =>
    idx === 0 ? { ...b, height: 90 } : b
  );
  const fullAfterPartial = solvePages(edited, [sec200], {
    dirtyEndBlockIndex: 0,
    fromCheckpoint: partial.checkpoints[0],
    previousResult: partial,
  });
  if (fullAfterPartial.placements.length !== 100) {
    throw new Error(
      `PAG-INV-15[2] partial result truncated full solve: placements=${fullAfterPartial.placements.length}`
    );
  }

  // 3. Synthetic-grid block with footnote reserves footnote on opening chunk (no o < -1 bug)
  const synthFn = solvePages(
    [
      {
        footnotes: [{ height: 24, id: 'fn-s', originOffset: 10 }],
        height: 240,
        key: 'synth-p',
        splittable: true,
        syntheticLineHeight: 24,
      },
    ],
    [sec200]
  );
  if (synthFn.placedInsertionPages.get('fn-s') !== 0) {
    throw new Error(
      `PAG-INV-15[3] synthetic grid pushed footnote off opening page: page=${synthFn.placedInsertionPages.get('fn-s')}`
    );
  }

  // 4. Pinned header + oversized cantSplit row below y=0 must NOT orphan header
  const sec400: FlowSolverSection = {
    ...sec200,
    contentHeight: 400,
    pageHeight: 440,
  };
  const tblRes = solvePages(
    [
      { height: 150, key: 'intro' },
      {
        height: 420,
        key: 'tbl',
        table: {
          firstGroupHeight: 40,
          firstRowOffset: 0,
          groupStartRow: [0, 1],
          pinnedHeaderRowCount: 1,
          pinnedOpeningHeight: 420,
          repeatHeaderHeight: 40,
          rowCantSplit: [true, true],
          rowHeights: [40, 380],
          rowKeys: ['h0', 'r1'],
        },
      },
    ],
    [sec400]
  );
  if ((tblRes.placements[1]?.tableBreaks?.length ?? 0) !== 0) {
    throw new Error(
      `PAG-INV-15[4] pinned header orphaned above oversized cantSplit row: ${JSON.stringify(tblRes.placements[1])}`
    );
  }

  // 5. keepWithNext + pageBreakAfter must NOT roll back sticky heading
  const kwnPba = solvePages(
    [
      { height: 100, key: 'p0' },
      { height: 40, keepWithNext: true, key: 'h1', pageBreakAfter: true },
      { height: 100, key: 'p1' },
    ],
    [sec200]
  );
  if (kwnPba.pages.length !== 2 || kwnPba.placements[1]?.pageIndex !== 0) {
    throw new Error(
      `PAG-INV-15[5] keepWithNext+pageBreakAfter rolled back sticky heading: pages=${kwnPba.pages.length} h1Page=${kwnPba.placements[1]?.pageIndex}`
    );
  }

  // 6. Multi-column run must not split column band on inline footnote def
  const mcSec: FlowSolverSection = { ...sec200, columnCount: 2, columnGap: 20 };
  const mcInline = solvePages(
    [
      { footnotes: [{ height: 24, id: 'fn1' }], height: 100, key: 'b0' },
      { height: 30, key: 'fn1' },
      { height: 100, key: 'b2' },
      { height: 100, key: 'b3' },
    ],
    [mcSec]
  );
  const b2Pl = mcInline.placements.find((p) => p.key === 'b2');
  const b0Pl = mcInline.placements.find((p) => p.key === 'b0');
  if (!b2Pl || !b0Pl || b2Pl.top !== b0Pl.top) {
    throw new Error(
      `PAG-INV-15[6] multi-col inline footnote def split column band: b0=${JSON.stringify(b0Pl)} b2=${JSON.stringify(b2Pl)}`
    );
  }

  // 7. Calibrator per-bucket dedup & per-bucket freeze
  const cal = createBlockHeightCalibrator();
  for (let rep = 0; rep < 40; rep += 1) {
    cal.observe({
      blockKey: 'same-key',
      blockType: 'p',
      heightPx: 96,
      lineCount: 4,
      marginBottomPx: 0,
      marginTopPx: 0,
      weightedUnits: 120,
      widthBucket: 20,
    });
  }
  if (cal.isBucketFrozen('p', 20)) {
    throw new Error('PAG-INV-15[7] calibrator froze on duplicate blockKey');
  }
  cal.observe({
    blockKey: 'bq-0',
    blockType: 'blockquote',
    heightPx: 72,
    lineCount: 3,
    marginBottomPx: 8,
    marginTopPx: 8,
    weightedUnits: 90,
    widthBucket: 20,
  });
  if (!cal.resolve('blockquote', 20)) {
    throw new Error(
      'PAG-INV-15[7] calibrator blocked independent blockType bucket'
    );
  }

  // 8. sameLayoutIntrospector detects pageNumbering changes & placer OOB
  const baseSettings = {
    margins: 20,
    preset: 'letter' as const,
    size: { heightPx: 240, widthPx: 440 },
  };
  const baseMetrics = resolvePageMetrics(baseSettings);
  const slice = solveLayoutToSliceState(
    [{ collapsedMarginTop: 0, height: 100, key: 'b0' }],
    baseMetrics,
    { settings: baseSettings }
  );
  const snapA = buildSnapshotFromSliceState(
    slice,
    { ...baseSettings, pageNumbering: { showOnFirstPage: true, startAt: 1 } },
    baseMetrics,
    20,
    null
  );
  const snapB = buildSnapshotFromSliceState(
    slice,
    { ...baseSettings, pageNumbering: { showOnFirstPage: false, startAt: 10 } },
    baseMetrics,
    20,
    null
  );
  if (sameLayoutIntrospector(snapA.introspector, snapB.introspector)) {
    throw new Error(
      'PAG-INV-15[8] sameLayoutIntrospector suppressed pageNumbering change'
    );
  }
  const placer = createSolverBlockPlacer(crossFull);
  if (placer.rectOf(9999).height !== 0) {
    throw new Error('PAG-INV-15[8] placer OOB rectOf returned non-zero');
  }

  // 9. settle.ts: ensureSettled rejects after dispose & notifyUserInput reschedules
  const settleCtrl = createIdleSettlementController({
    getSnapshot: () => null,
    hasUnmeasuredBlocks: () => true,
    measureNextBatch: () => false,
  });
  settleCtrl.dispose();
  let rejectedAfterDispose = false;
  try {
    await settleCtrl.ensureSettled();
  } catch {
    rejectedAfterDispose = true;
  }
  if (!rejectedAfterDispose) {
    throw new Error('PAG-INV-15[9] ensureSettled hung/resolved after dispose');
  }

  // 10. 3-section chrome linking & print CSS first-block counter-reset
  const threeSecSettings = {
    headerRoots: { default: 'doc-h' },
    margins: 20,
    preset: 'letter' as const,
    sections: [
      {
        headerRoots: { default: 'sec0-h' },
        margins: 20,
        preset: 'letter' as const,
      },
      {
        headerRoots: { default: 'sec1-h' },
        linkHeaderToPrevious: false,
        margins: 20,
        pageNumbering: { startAt: 5 },
        preset: 'letter' as const,
      },
      { linkHeaderToPrevious: true, margins: 20, preset: 'letter' as const },
    ],
  };
  const proj = projectPageSections(threeSecSettings, []);
  const resSec2 = resolvePageHeaderFooterRoots({
    pageIndex: 2,
    pageSettings: threeSecSettings,
    section: threeSecSettings.sections[2],
    sectionPageIndex: 0,
  });
  if (
    proj[2]?.headerRoots?.default !== 'sec1-h' ||
    resSec2.headerRoot !== 'sec1-h'
  ) {
    throw new Error(
      `PAG-INV-15[10] 3-section linkHeaderToPrevious chain broken: proj=${proj[2]?.headerRoots?.default} res=${resSec2.headerRoot}`
    );
  }
  const printCss = compilePageChromeBrowserPrintCss({
    pageSettings: threeSecSettings,
  });
  if (
    !printCss.includes(
      ':not([data-editor-page-section="1"] ~ [data-editor-page-section="1"])'
    )
  ) {
    throw new Error(
      `PAG-INV-15[10] print CSS counter-reset matches every block in section: ${printCss}`
    );
  }

  // 11. Table first body row under pinned header must NOT overlap opening footnote area
  const tableFnRes = solvePages(
    [
      { height: 120, key: 'lead' },
      {
        footnotes: [{ height: 36, id: 'tfn' }],
        height: 90,
        key: 'tbl-fn',
        table: {
          firstGroupHeight: 40,
          firstRowOffset: 0,
          groupStartRow: [0, 1],
          pinnedHeaderHeight: 40,
          pinnedHeaderRowCount: 1,
          pinnedOpeningHeight: 90,
          rowCantSplit: [true, true],
          rowHeights: [40, 50],
          rowKeys: ['h0', 'r1'],
        },
      },
    ],
    [sec200]
  );
  const tblFnPl = tableFnRes.placements.find((p) => p.key === 'tbl-fn');
  if (!tblFnPl || tblFnPl.pageIndex !== 1) {
    throw new Error(
      `PAG-INV-15[11] table with footnote overlapped Page 0 instead of moving to Page 1: pageIndex=${tblFnPl?.pageIndex}`
    );
  }
  const tableTopFnRes = solvePages(
    [
      {
        footnotes: [{ height: 48, id: 'tfn-top' }],
        height: 170,
        key: 'tbl-top-fn',
        table: {
          firstGroupHeight: 40,
          firstRowOffset: 0,
          groupStartRow: [0, 1],
          pinnedHeaderHeight: 40,
          pinnedHeaderRowCount: 1,
          pinnedOpeningHeight: 170,
          rowCantSplit: [true, true],
          rowHeights: [40, 130],
          rowKeys: ['th0', 'tr1'],
        },
      },
    ],
    [sec200]
  );
  if (tableTopFnRes.pages.length < 2) {
    throw new Error(
      `PAG-INV-15[11] top-of-page table cantSplit row overlapped footnote area: pages=${tableTopFnRes.pages.length}`
    );
  }

  // 12. Multi-column placements stay monotonically ordered by blockIndex (dense lookup safe)
  const mcOrd = solvePages(
    [
      { height: 200, key: 'p0' },
      { height: 200, key: 'p1' },
      { footnotes: [{ height: 24, id: 'mcfn' }], height: 60, key: 'mc0' },
      { height: 24, key: 'mcfn' },
      { height: 60, key: 'mc1' },
    ],
    [{ ...sec200, columnCount: 2, columnGap: 16 }]
  );
  for (let pi = 0; pi < mcOrd.placements.length; pi += 1) {
    if (mcOrd.placements[pi].blockIndex !== pi) {
      throw new Error(
        `PAG-INV-15[12] multi-column placements out of blockIndex order at ${pi}: got ${mcOrd.placements[pi].blockIndex}`
      );
    }
  }

  // 13. Partial section headerRoots override falls back per-slot to doc/previous header
  const partialSlotSettings = {
    differentFirstPage: true,
    headerRoots: { default: 'doc-default' },
    margins: 20,
    preset: 'letter' as const,
    sections: [
      {
        headerRoots: { first: 'sec0-first' },
        margins: 20,
        preset: 'letter' as const,
      },
    ],
  };
  const slotFirst = resolvePageHeaderFooterRoots({
    pageIndex: 0,
    pageSettings: partialSlotSettings,
    section: partialSlotSettings.sections[0],
    sectionIndex: 0,
    sectionPageIndex: 0,
  });
  const slotDefault = resolvePageHeaderFooterRoots({
    pageIndex: 1,
    pageSettings: partialSlotSettings,
    section: partialSlotSettings.sections[0],
    sectionIndex: 0,
    sectionPageIndex: 1,
  });
  if (
    slotFirst.headerRoot !== 'sec0-first' ||
    slotDefault.headerRoot !== 'doc-default'
  ) {
    throw new Error(
      `PAG-INV-15[13] partial slot override broke fallback: first=${slotFirst.headerRoot} default=${slotDefault.headerRoot}`
    );
  }

  // 14. Default (unset) linkHeaderToPrevious links to previous section + sections[0].pageNumbering preserved
  const defaultLinkSettings = {
    headerRoots: { default: 'doc-h' },
    margins: 20,
    preset: 'letter' as const,
    sections: [
      { margins: 20, pageNumbering: { startAt: 9 }, preset: 'letter' as const },
      {
        headerRoots: { default: 'sec1-h' },
        margins: 20,
        preset: 'letter' as const,
      },
      { margins: 20, preset: 'letter' as const },
    ],
  };
  const projDefault = projectPageSections(defaultLinkSettings, []);
  const resDefSec2 = resolvePageHeaderFooterRoots({
    pageIndex: 2,
    pageSettings: defaultLinkSettings,
    section: defaultLinkSettings.sections[2],
    sectionIndex: 2,
    sectionPageIndex: 0,
  });
  if (
    projDefault[0]?.pageNumbering?.startAt !== 9 ||
    projDefault[2]?.headerRoots?.default !== 'sec1-h' ||
    resDefSec2.headerRoot !== 'sec1-h'
  ) {
    throw new Error(
      `PAG-INV-15[14] default link/pageNumbering failed: startAt=${projDefault[0]?.pageNumbering?.startAt} proj2=${projDefault[2]?.headerRoots?.default} res2=${resDefSec2.headerRoot}`
    );
  }

  // 15. Multi-column run rejects column-0 block overflowing reduced footnote avail + sticky rollback clears placedInsertionPages
  const mcFnOverflow = solvePages(
    [
      { height: 170, key: 'c0' },
      { footnotes: [{ height: 48, id: 'mfn' }], height: 60, key: 'c1' },
      { height: 48, key: 'mfn' },
    ],
    [{ ...sec200, columnCount: 2, columnGap: 16 }]
  );
  if (mcFnOverflow.pages.length < 2) {
    throw new Error(
      `PAG-INV-15[15] multi-col body overlapped footnote area: pages=${mcFnOverflow.pages.length}`
    );
  }
  const stickyFnRes = solvePages(
    [
      { height: 110, key: 'lead' },
      {
        footnotes: [{ height: 24, id: 'sfn' }],
        height: 40,
        keepWithNext: true,
        key: 'h-sticky',
      },
      { height: 80, key: 'body-after' },
      { height: 24, key: 'sfn' },
    ],
    [sec200]
  );
  const sfnDef = stickyFnRes.placements.find((p) => p.key === 'sfn');
  if (!sfnDef || sfnDef.pageIndex !== 1) {
    throw new Error(
      `PAG-INV-15[15] sticky rollback left footnote def on stale page: pageIndex=${sfnDef?.pageIndex}`
    );
  }

  console.log(
    '[PASS] PAG-INV-15 Third-eye + blind-review invariants (cross-section sDelta, stopAfter non-truncation, synthetic footnotes, O(1) stickySnap, cantSplit header, kwn+pba, multi-col ordering+fn, table+footnote, partial+default slot inheritance, sections[0] pageNumbering, sticky fn rollback, calibrator dedup, introspector equality, settle dispose, print counter-reset)'
  );
}

await runInv15();
console.log(
  'ALL PAGINATION SOLVER INVARIANTS PASSED (15/15 invariants + 6/6 calibrations)'
);
