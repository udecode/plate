import {
  convergePageLayout,
  DEFAULT_PAGE_INSERTION_BUDGET,
  DEFAULT_PAGE_SETTINGS,
  MAX_LAYOUT_INTROSPECTION_ITERS,
  type PageFlowBlock,
  type PageLayoutPage,
  type PageSettings,
  projectPageSections,
  resolvePageMetrics,
  resolvePageNumberDisplay,
} from '../src/pagination/index';
import { computePageBreaks } from '../src/pagination/placement.internal';
import { computeIncrementalPageBreaks } from '../src/pagination/replay.internal';
import { computeTableRowBreaks } from '../src/pagination/table-rows.internal';
import { createSimRng } from '../src/testing/core';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const isLight = args.has('--light');
const seedArg = process.argv.slice(2).find((arg) => arg.startsWith('--seed='));
const BASE_SEED = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10) || 20_261_209
  : 20_261_209;

const assert = (condition: unknown, message: string): asserts condition => {
  if (!condition) {
    throw new Error(`flow-pagination-invariants failed: ${message}`);
  }
};

// Independent page-geometry invariant verifier (never shares solver code).
const verifyPageBudgetInvariants = (
  pages: readonly PageLayoutPage[],
  label: string
) => {
  for (const page of pages) {
    assert(
      page.contentRect.height > 0,
      `${label}: page ${page.index} has non-positive contentRect.height`
    );
    if (page.bodyRect) {
      assert(
        page.bodyRect.height >= 0,
        `${label}: page ${page.index} has negative bodyRect.height (${page.bodyRect.height})`
      );
      assert(
        page.bodyRect.top >= page.contentRect.top - 0.5,
        `${label}: page ${page.index} bodyRect.top precedes contentRect.top`
      );
      assert(
        page.bodyRect.top + page.bodyRect.height <=
          page.contentRect.top + page.contentRect.height + 0.5,
        `${label}: page ${page.index} bodyRect exceeds contentRect bottom`
      );
    }
    if (page.footnoteRect) {
      assert(
        page.footnoteRect.height >= 0 &&
          page.footnoteRect.top >= page.contentRect.top - 0.5 &&
          page.footnoteRect.top + page.footnoteRect.height <=
            page.contentRect.top + page.contentRect.height + 0.5,
        `${label}: page ${page.index} footnoteRect out of contentRect bounds`
      );
      if (page.bodyRect) {
        assert(
          page.bodyRect.top + page.bodyRect.height <=
            page.footnoteRect.top + 0.5,
          `${label}: page ${page.index} bodyRect overlaps footnoteRect`
        );
      }
    }
  }
};

const refRunningMarkers = (
  blocks: readonly PageFlowBlock[],
  pageOfBlock: (key: string) => number | null,
  pageCount: number
) => {
  const firstByPage: Array<Map<string, string>> = Array.from(
    { length: pageCount },
    () => new Map()
  );
  const lastByPage: Array<Map<string, string>> = Array.from(
    { length: pageCount },
    () => new Map()
  );

  for (const b of blocks) {
    if (!b.markers || b.markers.length === 0) continue;
    const pIdx = pageOfBlock(b.key);

    if (pIdx === null || pIdx < 0 || pIdx >= pageCount) continue;
    for (const m of b.markers) {
      if (!firstByPage[pIdx].has(m.kind)) {
        firstByPage[pIdx].set(m.kind, m.value);
      }
      lastByPage[pIdx].set(m.kind, m.value);
    }
  }

  const outFirst: Array<Map<string, string>> = [];
  const outLast: Array<Map<string, string>> = [];
  const carry = new Map<string, string>();

  for (let p = 0; p < pageCount; p += 1) {
    const f = new Map(carry);
    const l = new Map(carry);

    for (const [k, v] of firstByPage[p]) f.set(k, v);
    for (const [k, v] of lastByPage[p]) {
      l.set(k, v);
      carry.set(k, v);
    }
    outFirst.push(f);
    outLast.push(l);
  }

  return { outFirst, outLast };
};

const reached: Record<string, number> = {
  continuousSizeSection: 0,
  deferredFootnoteDrain: 0,
  incrementalFuzzMatches: 0,
  multiColFootnotes: 0,
  oddPageParityBlank: 0,
  oscillationCap: 0,
  oversizedMigrateNoOverlap: 0,
  stickyRollbackWithFootnote: 0,
  styleRefCarryForward: 0,
  tableBodyBottomGuard: 0,
  transitiveFootnote: 0,
  unchangedFastPath: 0,
};

// Suite 1: Footnote conservation, deferral, transitive citations, and multi-column parity.
const runSuite1FootnotesAndMultiColumn = () => {
  const settings: PageSettings = {
    margins: 20,
    preset: 'letter',
    size: { heightPx: 240, widthPx: 600 },
  };
  const metrics = resolvePageMetrics(settings, 20);

  // Transitive footnote citation (fn-a cites fn-b) + uncited fn-c + deferral drain.
  const blocks: PageFlowBlock[] = [
    {
      collapsedMarginTop: 0,
      footnotes: [{ height: 40, id: 'fn-a' }],
      height: 50,
      key: 'p0',
    },
    {
      collapsedMarginTop: 0,
      footnotes: [
        { height: 60, id: 'fn-d1' },
        { height: 60, id: 'fn-d2' },
        { height: 60, id: 'fn-d3' },
      ],
      height: 40,
      key: 'p1',
    },
    {
      collapsedMarginTop: 0,
      footnotes: [{ height: 30, id: 'fn-b' }],
      height: 40,
      key: 'fn-a',
    },
    { collapsedMarginTop: 0, height: 30, key: 'fn-b' },
    { collapsedMarginTop: 0, height: 60, key: 'fn-d1' },
    { collapsedMarginTop: 0, height: 60, key: 'fn-d2' },
    { collapsedMarginTop: 0, height: 60, key: 'fn-d3' },
    { collapsedMarginTop: 0, height: 25, key: 'fn-uncited' },
  ];

  const slice = computePageBreaks(
    blocks,
    metrics,
    settings,
    DEFAULT_PAGE_INSERTION_BUDGET
  );

  verifyPageBudgetInvariants(slice.pages, 'suite1-footnotes');

  const placedIds = new Set<string>();

  for (const page of slice.pages) {
    for (const fn of page.footnotes ?? []) {
      assert(!placedIds.has(fn.id), `duplicate footnote placement: ${fn.id}`);
      placedIds.add(fn.id);
      assert(
        slice.placedInsertionPages?.get(fn.id) === page.index,
        `placedInsertionPages mismatch for ${fn.id}: expected ${page.index}, got ${slice.placedInsertionPages?.get(fn.id)}`
      );
    }
  }

  for (const expectedId of ['fn-a', 'fn-b', 'fn-d1', 'fn-d2', 'fn-d3']) {
    assert(placedIds.has(expectedId), `missing placed footnote ${expectedId}`);
  }
  assert(!placedIds.has('fn-uncited'), 'uncited footnote must not be placed');
  reached.transitiveFootnote += 1;
  if ((slice.placedInsertionPages?.get('fn-d3') ?? 0) > 1) {
    reached.deferredFootnoteDrain += 1;
  }

  // Multi-column with shrinking-prefix footnote reservation & definition exclusion.
  const twoColSettings: PageSettings = {
    columns: { count: 2, fill: 'balance', separator: true, spacePx: 20 },
    margins: 0,
    preset: 'letter',
    size: { heightPx: 100, widthPx: 200 },
  };
  const twoColMetrics = resolvePageMetrics(twoColSettings, 0);
  const tightBudget = {
    footnoteGapPx: 0,
    footnoteSeparatorHeightPx: 0,
    maxFootnoteRatio: 0.25,
    minBodyHeightPx: 16,
  };
  const prefixSlice = computePageBreaks(
    [
      { collapsedMarginTop: 0, columnSpan: 'all', height: 80, key: 'span' },
      { collapsedMarginTop: 0, height: 10, key: 'a' },
      {
        collapsedMarginTop: 0,
        footnotes: [{ height: 20, id: 'fn1' }],
        height: 10,
        key: 'b',
      },
      { collapsedMarginTop: 0, height: 20, key: 'fn1' },
    ],
    twoColMetrics,
    twoColSettings,
    tightBudget
  );

  verifyPageBudgetInvariants(prefixSlice.pages, 'suite1-multicol');
  assert(
    prefixSlice.blockPages[1] === 0 && prefixSlice.blockPages[2] === 1,
    `multi-column shrinking prefix failed: blockPages=${prefixSlice.blockPages.join(',')}`
  );
  assert(
    prefixSlice.heights[3] === 0,
    'cited footnote definition inside multi-column run must be folded to height 0'
  );

  // Tall multi-column block followed by a full-width spanning block must advance
  // endPageIndex and cursorY without overlapping on an earlier sheet.
  const tallColSlice = computePageBreaks(
    [
      { collapsedMarginTop: 0, height: 230, key: 'tall-col' },
      {
        collapsedMarginTop: 0,
        columnSpan: 'all',
        height: 10,
        key: 'span-after',
      },
    ],
    twoColMetrics,
    twoColSettings
  );

  assert(
    tallColSlice.blockEndPages[0] === 2 && tallColSlice.blockTops[1] === 230,
    `tall column block overlapped spanning follower: endPages=${tallColSlice.blockEndPages.join(',')} tops=${tallColSlice.blockTops.join(',')}`
  );

  // Opening block + footnote exceeding page height must defer the footnote
  // rather than overlapping the body band on page 0.
  const tightPage: PageSettings = {
    margins: 0,
    preset: 'letter',
    size: { heightPx: 100, widthPx: 200 },
  };
  const tightMetrics = resolvePageMetrics(tightPage, 0);
  const noOverlapFn = computePageBreaks(
    [
      {
        collapsedMarginTop: 0,
        footnotes: [{ height: 35, id: 'fn-tight' }],
        height: 80,
        key: 'b0',
      },
    ],
    tightMetrics,
    tightPage,
    DEFAULT_PAGE_INSERTION_BUDGET
  );

  verifyPageBudgetInvariants(noOverlapFn.pages, 'suite1-fn-no-overlap');
  assert(
    (noOverlapFn.pages[0]?.footnotes?.length ?? 0) === 0 &&
      noOverlapFn.pages[1]?.footnotes?.[0]?.id === 'fn-tight',
    `opening block overlapped footnote on page 0: p0=${noOverlapFn.pages[0]?.footnotes?.length ?? 0} p1=${noOverlapFn.pages[1]?.footnotes?.length ?? 0}`
  );

  // Multi-column placement must scale linearly O(N), never quadratically O(N^2).
  const countReads = (n: number): number => {
    let reads = 0;
    const mcBlocks: PageFlowBlock[] = Array.from({ length: n }, (_, idx) => {
      const obj = { collapsedMarginTop: 0, key: `mc-${idx}` } as PageFlowBlock;
      Object.defineProperty(obj, 'height', {
        enumerable: true,
        get: () => {
          reads += 1;
          return 20;
        },
      });
      return obj;
    });

    computePageBreaks(mcBlocks, twoColMetrics, twoColSettings);

    return reads;
  };
  const reads400 = countReads(400);
  const reads800 = countReads(800);

  assert(
    reads800 < reads400 * 2.5,
    `multi-column placement regressed to super-linear scaling: reads400=${reads400} reads800=${reads800}`
  );

  // Single-entry `sections` override must match between full and incremental layout.
  const singleSecSettings: PageSettings = {
    margins: 10,
    preset: 'letter',
    sections: [{ margins: 40 }],
    size: { heightPx: 200, widthPx: 400 },
  };
  const singleSecMetrics = resolvePageMetrics(singleSecSettings, 0);
  const singleSecBase: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 60, key: 's0' },
    { collapsedMarginTop: 0, height: 60, key: 's1' },
    { collapsedMarginTop: 0, height: 60, key: 's2' },
  ];
  const singleSecPrev = computePageBreaks(
    singleSecBase,
    singleSecMetrics,
    singleSecSettings
  );
  const singleSecMut: PageFlowBlock[] = [
    singleSecBase[0],
    { collapsedMarginTop: 0, height: 70, key: 's1' },
    singleSecBase[2],
  ];
  const singleSecFull = computePageBreaks(
    singleSecMut,
    singleSecMetrics,
    singleSecSettings
  );
  const singleSecInc = computeIncrementalPageBreaks(
    singleSecPrev,
    singleSecMut,
    [1],
    singleSecMetrics,
    singleSecSettings
  );

  assert(
    singleSecInc.pageCount === singleSecFull.pageCount &&
      singleSecInc.blockPages.join(',') === singleSecFull.blockPages.join(','),
    `single-entry sections incremental mismatch: full=${singleSecFull.blockPages.join(',')} inc=${singleSecInc.blockPages.join(',')}`
  );

  // Continuous section break + sticky rollback must keep page 0's original sectionIndex.
  const contStickySettings: PageSettings = {
    margins: 0,
    preset: 'letter',
    sections: [
      { afterBlockIndex: 0 },
      { breakType: 'continuous', pageNumbering: { startAt: 7 } },
    ],
    size: { heightPx: 100, widthPx: 200 },
  };
  const contStickyRes = computePageBreaks(
    [
      { collapsedMarginTop: 0, height: 60, key: 'c0' },
      { collapsedMarginTop: 0, height: 25, keepWithNext: true, key: 'c1' },
      { collapsedMarginTop: 0, height: 30, key: 'c2' },
    ],
    resolvePageMetrics(contStickySettings, 0),
    contStickySettings
  );

  assert(
    contStickyRes.pages[0]?.sectionIndex === 0,
    `continuous section sticky rollback mislabeled page 0 as section ${contStickyRes.pages[0]?.sectionIndex}`
  );

  reached.multiColFootnotes += 1;
};

// Suite 2: Oversized MigrateOrigin, section transitions, sticky rollback, and tables.
const runSuite2SectionsRollbackAndTables = () => {
  const s100: PageSettings = {
    margins: 0,
    preset: 'letter',
    size: { heightPx: 100, widthPx: 200 },
  };
  const m100 = resolvePageMetrics(s100, 0);

  // 1. Oversized block after MigrateOrigin must preserve cursorY and blockEndPages.
  const tall = computePageBreaks(
    [
      { collapsedMarginTop: 0, height: 10, key: 'a' },
      { collapsedMarginTop: 0, height: 250, key: 'tall' },
      { collapsedMarginTop: 0, height: 10, key: 'after' },
    ],
    m100,
    s100
  );

  assert(
    tall.blockEndPages[1] === 3 && tall.blockTops[2] >= tall.blockTops[1] + 250,
    `oversized MigrateOrigin overlap: endPages=${tall.blockEndPages.join(',')} tops=${tall.blockTops.join(',')}`
  );
  reached.oversizedMigrateNoOverlap += 1;

  // 2. Continuous section with changed size forces a new sheet.
  const contSettings: PageSettings = {
    ...s100,
    sections: [
      { afterBlockIndex: 0 },
      { breakType: 'continuous', size: { heightPx: 200, widthPx: 100 } },
    ],
  };
  const contRes = computePageBreaks(
    [
      { collapsedMarginTop: 0, height: 10, key: 'a' },
      { collapsedMarginTop: 0, height: 10, key: 'b' },
    ],
    m100,
    contSettings
  );

  assert(
    contRes.pages.length === 2 && contRes.pages[1]?.width === 100,
    `continuous size-change section did not start new sheet`
  );
  reached.continuousSizeSection += 1;

  // 3. oddPage break keeps parity blank in old section so new section starts at startAt.
  const oddSettings: PageSettings = {
    ...s100,
    sections: [
      { afterBlockIndex: 0 },
      { breakType: 'oddPage', pageNumbering: { startAt: 10 } },
    ],
  };
  const oddConv = convergePageLayout({
    measure: () => [
      { collapsedMarginTop: 0, height: 10, key: 'a' },
      { collapsedMarginTop: 0, height: 10, key: 'b' },
    ],
    pageGap: 0,
    settings: oddSettings,
  });

  assert(
    oddConv.introspector.getPageOfBlock('b')?.displayPageNumber === 10,
    `oddPage startAt consumed on parity blank: got ${oddConv.introspector.getPageOfBlock('b')?.displayPageNumber}`
  );
  reached.oddPageParityBlank += 1;

  // 4. Sticky rollback rolls back cited footnotes atomically.
  const tallPage: PageSettings = {
    margins: 20,
    preset: 'letter',
    size: { heightPx: 1000, widthPx: 600 },
  };
  const stickyRes = convergePageLayout({
    measure: () => [
      { collapsedMarginTop: 0, height: 500, key: 'lead' },
      {
        collapsedMarginTop: 0,
        footnotes: [{ height: 30, id: 'fn-s1' }],
        height: 40,
        keepWithNext: true,
        key: 'h1',
      },
      { collapsedMarginTop: 0, height: 40, keepWithNext: true, key: 'h2' },
      { collapsedMarginTop: 0, height: 40, keepWithNext: true, key: 'h3' },
      { collapsedMarginTop: 0, height: 900, key: 'big' },
    ],
    pageGap: 20,
    settings: tallPage,
  });

  assert(
    stickyRes.introspector.getPageOfBlock('h1')?.pageIndex === 1 &&
      (stickyRes.snapshot.pages[0]?.footnotes?.length ?? 0) === 0 &&
      stickyRes.snapshot.pages[1]?.footnotes?.[0]?.id === 'fn-s1',
    'sticky rollback leaked footnote onto page 0'
  );
  reached.stickyRollbackWithFootnote += 1;

  // 5. Table repeated header respects footnote-constrained bodyBottom.
  const tbl = computeTableRowBreaks(
    {
      basePageIndex: 0,
      basePageTop: 0,
      blockTop: 0,
      firstRowOffset: 0,
      getPageBodyBottom: (p) => (p === 1 ? 173 : 100 * (p + 1)),
      groupStartRow: [0, 1, 2],
      pinnedHeaderRowCount: 1,
      rowHeights: [35, 30, 50],
      rowKeys: ['r0', 'r1', 'r2'],
    },
    m100
  );

  assert(
    tbl.breaks.get('r2')?.repeatHeaderCount === 0,
    'repeated header pushed fitting row into page 1 footnote band'
  );
  reached.tableBodyBottomGuard += 1;

  // 6. Page numbering authority parity (Word/OOXML showOnFirstPage + bare break).
  const baseStart: PageSettings = {
    ...s100,
    pageNumbering: { showOnFirstPage: false, startAt: 5 },
  };
  const sections = projectPageSections(baseStart, [{ blockIndex: 0 }]);

  assert(
    sections[1]?.pageNumbering?.startAt === undefined,
    'projectPageSections must not copy document startAt onto bare section break'
  );
  const p1Label = resolvePageNumberDisplay({
    pageCount: 2,
    pageIndex: 1,
    pageSettings: baseStart,
    sectionPageIndex: 1,
  });

  assert(
    p1Label.pageNumber === 6,
    `showOnFirstPage:false shifted page 1 label to ${p1Label.pageNumber}`
  );
};

// Suite 3: Fixed-point introspector, STYLEREF oracle, and oscillation cap.
const runSuite3IntrospectorAndStyleRef = () => {
  const settings: PageSettings = {
    margins: 20,
    preset: 'letter',
    size: { heightPx: 240, widthPx: 600 },
  };
  const blocks: PageFlowBlock[] = [
    {
      collapsedMarginTop: 0,
      height: 60,
      key: 'h1',
      markers: [{ kind: 'H1', value: 'Alpha' }],
    },
    { collapsedMarginTop: 0, height: 120, key: 'b1' },
    { collapsedMarginTop: 0, height: 120, key: 'b2' },
    {
      collapsedMarginTop: 0,
      height: 60,
      key: 'h2',
      markers: [{ kind: 'H1', value: 'Beta' }],
    },
    {
      collapsedMarginTop: 0,
      height: 60,
      key: 'h3',
      markers: [{ kind: 'H1', value: 'Gamma' }],
    },
  ];
  const conv = convergePageLayout({
    measure: () => blocks,
    pageGap: 20,
    settings,
  });
  const ref = refRunningMarkers(
    blocks,
    (key) => conv.introspector.getPageOfBlock(key)?.pageIndex ?? null,
    conv.snapshot.pageCount
  );

  for (let p = 0; p < conv.snapshot.pageCount; p += 1) {
    assert(
      conv.introspector.getRunningMarker(p, 'H1', 'first') ===
        (ref.outFirst[p].get('H1') ?? null),
      `STYLEREF first mismatch on page ${p}`
    );
    assert(
      conv.introspector.getRunningMarker(p, 'H1', 'last') ===
        (ref.outLast[p].get('H1') ?? null),
      `STYLEREF last mismatch on page ${p}`
    );
  }
  reached.styleRefCarryForward += 1;

  // Bounded 2-cycle oscillation cap.
  const osc = convergePageLayout({
    measure: (intro) => [
      {
        collapsedMarginTop: 0,
        height: (intro?.getPageOfBlock('t')?.pageIndex ?? 0) === 0 ? 150 : 60,
        key: 'p',
      },
      { collapsedMarginTop: 0, height: 80, key: 't' },
    ],
    pageGap: 20,
    settings,
  });

  assert(
    !osc.converged && osc.iterations === MAX_LAYOUT_INTROSPECTION_ITERS,
    'oscillating layout did not terminate cleanly at MAX_ITERS'
  );
  reached.oscillationCap += 1;
};

// Suite 4: Differential fuzzer (computeIncrementalPageBreaks === computePageBreaks)
// + 1,000-page single-keystroke unchanged work-count parity gate.
const runSuite4DifferentialFuzzerAndScaleGate = () => {
  const rng = createSimRng(BASE_SEED);
  const metrics = resolvePageMetrics(DEFAULT_PAGE_SETTINGS, 24);
  const rounds = isLight ? 400 : 2000;

  for (let round = 0; round < rounds; round += 1) {
    const count = 4 + Math.floor(rng.next() * 14);
    const items: PageFlowBlock[] = [];

    for (let i = 0; i < count; i += 1) {
      items.push({
        collapsedMarginTop: Math.floor(rng.next() * 24),
        height: 20 + Math.floor(rng.next() * 420),
        keepWithNext: rng.next() < 0.2,
        key: `r${round}-b${i}`,
        pageBreakBefore: i > 0 && rng.next() < 0.15,
        splittable: rng.next() < 0.1,
        trailingPadding: rng.next() < 0.15 ? 20 : 0,
      });
    }

    const prev = computePageBreaks(items, metrics, DEFAULT_PAGE_SETTINGS);
    const dirtyIdx = Math.floor(rng.next() * count);
    const mutated = items.map((it, idx) =>
      idx === dirtyIdx
        ? {
            ...it,
            height: 20 + Math.floor(rng.next() * 480),
            keepWithNext: rng.next() < 0.25,
            pageBreakBefore: idx > 0 && rng.next() < 0.2,
          }
        : it
    );
    const full = computePageBreaks(mutated, metrics, DEFAULT_PAGE_SETTINGS);
    const inc = computeIncrementalPageBreaks(
      prev,
      mutated,
      [dirtyIdx],
      metrics,
      DEFAULT_PAGE_SETTINGS
    );

    assert(
      inc.pageCount === full.pageCount,
      `round ${round}: pageCount mismatch inc=${inc.pageCount} full=${full.pageCount}`
    );
    for (let i = 0; i < mutated.length; i += 1) {
      assert(
        inc.blockPages[i] === full.blockPages[i] &&
          inc.blockEndPages[i] === full.blockEndPages[i] &&
          Math.abs(inc.blockTops[i] - full.blockTops[i]) <= 0.5,
        `round ${round} block ${i}: inc=(p=${inc.blockPages[i]},end=${inc.blockEndPages[i]},top=${inc.blockTops[i]}) full=(p=${full.blockPages[i]},end=${full.blockEndPages[i]},top=${full.blockTops[i]})`
      );
    }
    assert(
      inc.breaksByKey.size === full.breaksByKey.size,
      `round ${round}: breaksByKey size mismatch inc=${inc.breaksByKey.size} full=${full.breaksByKey.size}`
    );
    for (const [k, expBreak] of full.breaksByKey) {
      const gotBreak = inc.breaksByKey.get(k);

      assert(
        gotBreak !== undefined &&
          gotBreak.pageIndex === expBreak.pageIndex &&
          gotBreak.index === expBreak.index &&
          Math.abs(gotBreak.appliedMarginTop - expBreak.appliedMarginTop) <=
            0.5,
        `round ${round} break ${k}: mismatch inc=${JSON.stringify(gotBreak)} full=${JSON.stringify(expBreak)}`
      );
    }
    reached.incrementalFuzzMatches += 1;
  }

  // 1,000-page O(1) unchanged single-keystroke work-count gate.
  const bigBlocks: PageFlowBlock[] = Array.from({ length: 10_000 }, (_, i) => ({
    collapsedMarginTop: i === 0 ? 0 : 8,
    height: 80,
    key: `big-${i}`,
  }));
  const bigPrev = computePageBreaks(bigBlocks, metrics, DEFAULT_PAGE_SETTINGS);
  const bigUnchanged = computeIncrementalPageBreaks(
    bigPrev,
    bigBlocks,
    [5000],
    metrics,
    DEFAULT_PAGE_SETTINGS
  );

  assert(
    bigUnchanged.work.blocksVisited === 1 && !bigUnchanged.geometryChanged,
    `1,000-page unchanged keystroke visited ${bigUnchanged.work.blocksVisited} blocks`
  );
  reached.unchangedFastPath += 1;
};

// Calibration canaries proving independent oracles catch corrupted geometry & markers.
assertCalibration(
  'verifyPageBudgetInvariants catches overlapping footnoteRect',
  'bodyRect overlaps footnoteRect',
  () => {
    verifyPageBudgetInvariants(
      [
        {
          bodyRect: { height: 180, left: 20, top: 20, width: 560 },
          contentRect: { height: 200, left: 20, top: 20, width: 560 },
          footnoteRect: { height: 50, left: 20, top: 170, width: 560 },
          height: 240,
          index: 0,
          sectionIndex: 0,
          sectionPageIndex: 0,
          top: 0,
          width: 600,
        },
      ],
      'canary-overlap'
    );
  }
);

assertCalibration(
  'verifyPageBudgetInvariants catches negative bodyRect height',
  'negative bodyRect.height',
  () => {
    verifyPageBudgetInvariants(
      [
        {
          bodyRect: { height: -10, left: 20, top: 20, width: 560 },
          contentRect: { height: 200, left: 20, top: 20, width: 560 },
          height: 240,
          index: 0,
          sectionIndex: 0,
          sectionPageIndex: 0,
          top: 0,
          width: 600,
        },
      ],
      'canary-neg-body'
    );
  }
);

runSuite1FootnotesAndMultiColumn();
runSuite2SectionsRollbackAndTables();
runSuite3IntrospectorAndStyleRef();
runSuite4DifferentialFuzzerAndScaleGate();

for (const [name, count] of Object.entries(reached)) {
  assertReached(`flow-pagination-invariants:${name}`, count > 0);
}

console.log(
  `[flow-pagination-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${BASE_SEED}, fuzz=${reached.incrementalFuzzMatches})`
);
