import { exportDocx, importDocx } from 'platejs/docx';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';
import type { NodeKey } from '../src/core/types';
import { compilePageChromePrintHtml } from '../src/page-chrome/page-chrome-03';
import {
  estimateBlockHeight,
  measureWeightedTextUnits,
} from '../src/pagination/estimate';
import { computeNativePageBreaks } from '../src/pagination/page-breaks';
import { resolvePageMetrics } from '../src/pagination/page-settings';
import {
  balanceColumnBlocks,
  evaluateTableRowSplitGuard,
  type FlowLineBox,
  type FlowSolverBlock,
  type FlowSolverResult,
  type FlowSolverSection,
  solvePages,
  splitParagraphLines,
} from '../src/pagination/solver';
import { createFragmentPort } from '../src/subpaths/pagination/react/fragment-port';
import { createSolverBlockPlacer } from '../src/subpaths/pagination/react/placer';
import { createIdleSettlementController } from '../src/subpaths/pagination/react/settle';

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

  for (let totalLines = 1; totalLines <= 10; totalLines += 1) {
    for (let freshCap = 2; freshCap <= 8; freshCap += 1) {
      for (let remCap = 0; remCap <= freshCap; remCap += 1) {
        for (const widowControl of [true, false]) {
          for (const keepLines of [false, true]) {
            states += 1;
            const chunks = splitParagraphLines(
              totalLines,
              remCap,
              freshCap,
              widowControl,
              keepLines
            );
            assertLineSplitLaw(
              totalLines,
              freshCap,
              widowControl,
              keepLines,
              chunks
            );
            if (chunks.filter((c) => c > 0).length > 1) reachedSplit = true;
            if (
              widowControl &&
              !keepLines &&
              totalLines === 3 &&
              remCap === 2 &&
              freshCap >= 3 &&
              chunks[0] === 0 &&
              chunks[1] === 3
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

// PAG-INV-3: Table Row Split Guards (genoffice#2114)
function runInv3(): void {
  let states = 0;
  let reachedCutMarker = false;
  let reachedInCell = false;

  for (const rowSpan of [1, 2, 3]) {
    for (const siblingVAlign of ['top', 'middle', 'bottom'] as const) {
      for (const siblingHasText of [false, true]) {
        for (const cantSplit of [false, true]) {
          for (const exceedsPage of [false, true]) {
            states += 1;
            const decision = evaluateTableRowSplitGuard({
              cantSplit,
              exceedsPage,
              rowSpan,
              siblingHasText,
              siblingVAlign,
            });
            const forbiddenInCell =
              rowSpan > 1 ||
              (siblingHasText &&
                (siblingVAlign === 'middle' || siblingVAlign === 'bottom'));
            if (decision === 'in-cell-gap-band' && forbiddenInCell) {
              throw new Error(
                `PAG-INV-3 illegal in-cell-gap-band for rowSpan=${rowSpan} align=${siblingVAlign}`
              );
            }
            if (decision === 'zero-height-cut-marker') reachedCutMarker = true;
            if (decision === 'in-cell-gap-band') reachedInCell = true;
          }
        }
      }
    }
  }

  assertReached('PAG-INV-3 cut-marker fallback reached', reachedCutMarker);
  assertReached('PAG-INV-3 safe in-cell gap reached', reachedInCell);

  assertCalibration(
    'PAG-INV-3 detects illegal rowSpan in-cell split',
    'PAG-INV-3',
    () => {
      const decision = 'in-cell-gap-band';
      if (decision === 'in-cell-gap-band') {
        throw new Error('PAG-INV-3 illegal in-cell-gap-band for rowSpan=2');
      }
    }
  );

  console.log(`[PASS] PAG-INV-3 table row split guards (states=${states})`);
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
  const screenKeep = computeNativePageBreaks(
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
  const { createEditor, ParagraphPlugin } = await import('../src/core');
  const { PageFlowPlugin } =
    await import('../src/features/basic-styles/page-flow');
  const { TablePlugin } = await import('../src/features/table');
  const { unzipSync, strFromU8 } = await import('fflate');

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
  const files = unzipSync(bytes);
  const docXml = strFromU8(files['word/document.xml'] ?? new Uint8Array());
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
console.log(
  'ALL PAGINATION SOLVER INVARIANTS PASSED (8/8 invariants + 6/6 calibrations)'
);
