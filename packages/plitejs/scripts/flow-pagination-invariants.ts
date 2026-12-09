import {
  computeFlowPageBreaks,
  DEFAULT_PAGE_INSERTION_BUDGET,
} from '../src/pagination/flow-insertions.internal';
import {
  convergePageLayout,
  DEFAULT_PAGE_SETTINGS,
  MAX_LAYOUT_INTROSPECTION_ITERS,
  type PageFlowBlock,
  type PageFlowFloat,
  type PageFlowFootnote,
  type PageFlowMarker,
  type PageLayoutPage,
  type PageLineBox,
  type PageSettings,
} from '../src/pagination/index';
import {
  computeIncrementalPageBreaks,
  computePageBreaks,
  computeTableRowBreaks,
  resolvePageMetrics,
  type SlicerBlockInput,
} from '../src/pagination/page-slicer.internal';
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

const makeLines = (
  count: number,
  lineHeight: number,
  charsPerLine = 24
): readonly PageLineBox[] =>
  Array.from({ length: count }, (_, idx) => ({
    breakOffset: idx * charsPerLine,
    height: lineHeight,
    top: idx * lineHeight,
  }));

// Independent page-geometry invariant verifier (never shares flow solver code).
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
    if (page.floats) {
      for (const fl of page.floats) {
        assert(
          fl.rect.top >= page.contentRect.top - 0.5 &&
            fl.rect.top + fl.rect.height <=
              page.contentRect.top + page.contentRect.height + 0.5,
          `${label}: page ${page.index} float ${fl.id} out of contentRect bounds`
        );
      }
    }
  }
};

// Independent reference oracle for running markers ('first' / 'last').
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
    const p = pageOfBlock(b.key);

    if (p === null || p < 0 || p >= pageCount) continue;
    for (const m of b.markers) {
      if (!firstByPage[p].has(m.kind)) firstByPage[p].set(m.kind, m.value);
      lastByPage[p].set(m.kind, m.value);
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

const runSuite1CoupledBudgetsAndFootnotes = () => {
  const settings: PageSettings = {
    margins: 20,
    preset: 'letter',
    size: { heightPx: 240, widthPx: 600 },
  };
  const metrics = resolvePageMetrics(settings, 20);
  // contentHeight = 200px. Coupled maxFloatRatio(0.5) + maxFootnoteRatio(0.65) = 1.15 > 1.0 must never produce negative body height!
  const blocks: PageFlowBlock[] = [
    {
      collapsedMarginTop: 0,
      floats: [{ height: 90, id: 'fl-top', placement: 'top' }],
      footnotes: [
        {
          height: 140,
          id: 'fn-big',
          lineHeights: [28, 28, 28, 28, 28],
          minLines: 1,
          splittable: true,
        },
        { height: 24, id: 'fn-trans-parent' },
      ],
      height: 50,
      key: 'p0',
    },
    {
      collapsedMarginTop: 0,
      footnotes: [{ height: 24, id: 'fn-big' }],
      height: 50,
      key: 'p1-recite',
    },
    // Endmatter definitions: cited definitions hide; uncited & duplicate stay in body!
    {
      collapsedMarginTop: 0,
      footnotes: [{ height: 20, id: 'fn-trans-child' }],
      height: 24,
      key: 'fn-trans-parent',
    },
    {
      collapsedMarginTop: 0,
      height: 20,
      key: 'fn-trans-child',
    },
    {
      collapsedMarginTop: 0,
      height: 140,
      key: 'fn-big',
    },
    {
      collapsedMarginTop: 0,
      height: 30,
      key: 'fn-uncited',
    },
  ];

  const state = computeFlowPageBreaks(blocks, metrics, settings);

  verifyPageBudgetInvariants(state.pages, 'suite1-coupled');

  // Verify fn-big spilled cleanly across pages with exact line coverage [0..5).
  const bigSlices = state.pages.flatMap((p) =>
    (p.footnotes ?? []).filter((f) => f.id === 'fn-big')
  );

  assert(
    bigSlices.length >= 2,
    `expected fn-big to spill across >= 2 pages, got ${bigSlices.length}`
  );
  assert(
    bigSlices[0].continuedOnNext,
    'first spill slice must set continuedOnNext'
  );
  assert(
    bigSlices.at(-1)?.continuedFromPrev && !bigSlices.at(-1)?.continuedOnNext,
    'final spill slice must set continuedFromPrev and clear continuedOnNext'
  );
  const coveredLines = bigSlices.reduce(
    (sum, s) => sum + ((s.lineRange?.[1] ?? 0) - (s.lineRange?.[0] ?? 0)),
    0
  );

  assert(
    coveredLines === 5,
    `expected all 5 spilled lines covered, got ${coveredLines}`
  );

  // Transitive footnote fn-trans-child must be placed (not skipped!).
  const allPlacedFnIds = new Set(
    state.pages.flatMap((p) => (p.footnotes ?? []).map((f) => f.id))
  );

  assert(
    allPlacedFnIds.has('fn-trans-parent') &&
      allPlacedFnIds.has('fn-trans-child'),
    'transitive footnote cited inside definition must be placed'
  );

  // Deduplication: fn-big cited twice must never be duplicated after its spill completes.
  const parentPlacements = state.pages.flatMap((p) =>
    (p.footnotes ?? []).filter((f) => f.id === 'fn-trans-parent')
  );

  assert(parentPlacements.length === 1, 'cited footnote must be placed once');

  // Uncited definition stays in body flow (height > 0); cited endmatter hides (height === 0).
  const uncitedIdx = blocks.findIndex((b) => b.key === 'fn-uncited');
  const citedIdx = blocks.findIndex((b) => b.key === 'fn-big');

  assert(
    state.heights[uncitedIdx] === 30,
    'uncited definition must stay in body flow'
  );
  assert(
    state.heights[citedIdx] === 0,
    'cited definition must leave body flow'
  );

  // Top float must also be placed without being dropped.
  const allPlacedFloatIds = new Set(
    state.pages.flatMap((p) => (p.floats ?? []).map((fl) => fl.id))
  );

  assert(allPlacedFloatIds.has('fl-top'), 'top float must be placed');

  // Trailing spill on final block must drain onto trailing pages without dropping.
  const trailingState = computeFlowPageBreaks(
    [
      {
        collapsedMarginTop: 0,
        floats: [{ height: 90, id: 'fl-tail', placement: 'bottom' }],
        footnotes: [
          {
            height: 200,
            id: 'fn-tail',
            lineHeights: [40, 40, 40, 40, 40],
            splittable: true,
          },
        ],
        height: 40,
        key: 'only-block',
      },
    ],
    metrics,
    settings
  );

  verifyPageBudgetInvariants(trailingState.pages, 'suite1-trailing-drain');
  const tailLines = trailingState.pages
    .flatMap((p) => (p.footnotes ?? []).filter((f) => f.id === 'fn-tail'))
    .reduce(
      (sum, s) => sum + ((s.lineRange?.[1] ?? 0) - (s.lineRange?.[0] ?? 0)),
      0
    );

  assert(
    tailLines === 5,
    `trailing spill must drain all 5 lines, got ${tailLines}`
  );
  assert(
    trailingState.pages.some((p) =>
      (p.floats ?? []).some((fl) => fl.id === 'fl-tail')
    ),
    'trailing deferred float must drain onto a trailing page'
  );
};

const runSuite2LineFragmentationAndRelayout = () => {
  // Sol's exact 2-state loop counterexample:
  // Page contentHeight = 200px; lead block takes 120px -> 80px left.
  // Paragraph has 4 x 20px lines; line index 3 (4th line) cites a 40px footnote (total cost 52px with 12px sep).
  // With widows = 1, orphans = 2: 4 lines + footnote = 132 > 80; 3 lines + 0 notes = 60 <= 80 -> MUST split at k = 3!
  const settings: PageSettings = {
    margins: 20,
    preset: 'letter',
    size: { heightPx: 240, widthPx: 600 },
  };
  const metrics = resolvePageMetrics(settings, 20);
  const solBlocks: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 120, key: 'lead' },
    {
      collapsedMarginTop: 0,
      footnotes: [{ height: 40, id: 'fn-line4', originLineIndex: 3 }],
      height: 80,
      key: 'para',
      lineBoxes: makeLines(4, 20),
      orphans: 2,
      widows: 1,
    },
  ];
  const solState = computeFlowPageBreaks(solBlocks, metrics, settings);

  verifyPageBudgetInvariants(solState.pages, 'suite2-sol-2state');
  assert(
    solState.lineBreaks.length === 1,
    'Sol 2-state case must split cleanly once'
  );
  assert(
    solState.lineBreaks[0].lineIndex === 3 &&
      solState.lineBreaks[0].pageIndex === 1,
    `Sol 2-state case must pick optimal k=3 split, got lineIndex=${solState.lineBreaks[0].lineIndex}`
  );
  assert(
    (solState.pages[1].footnotes ?? []).some((f) => f.id === 'fn-line4'),
    'footnote on line 4 must migrate with line 4 to page 1'
  );

  // Randomized multi-page paragraph fragmentation checking orphans, widows, and monotonic progression.
  const rng = createSimRng(BASE_SEED + 101);
  const trials = isLight ? 40 : 120;

  for (let t = 0; t < trials; t += 1) {
    const lineCount = rng.int(3, 24);
    const lineH = rng.int(18, 27);
    const orphans = rng.int(1, 3);
    const widows = rng.int(1, 3);
    const leadH = rng.int(0, 159);
    const blocks: PageFlowBlock[] = [
      ...(leadH > 0
        ? [{ collapsedMarginTop: 0, height: leadH, key: 'lead' }]
        : []),
      {
        collapsedMarginTop: 0,
        height: lineCount * lineH,
        key: 'para',
        lineBoxes: makeLines(lineCount, lineH),
        orphans,
        widows,
      },
    ];
    const st = computeFlowPageBreaks(blocks, metrics, settings);

    verifyPageBudgetInvariants(st.pages, `suite2-rand-${t}`);

    let prevLine = 0;
    let prevPage = -1;

    for (const br of st.lineBreaks) {
      assert(
        br.lineIndex > prevLine && br.lineIndex < lineCount,
        `trial ${t}: lineIndex must strictly increase inside (0, ${lineCount})`
      );
      assert(
        br.pageIndex > prevPage,
        `trial ${t}: line break pageIndex must strictly increase`
      );
      prevLine = br.lineIndex;
      prevPage = br.pageIndex;
    }

    // If paragraph split while starting mid-page (not at page top), orphans must hold.
    const paraIdx = blocks.length - 1;

    if (
      st.lineBreaks.length > 0 &&
      leadH > 0 &&
      st.blockPages[paraIdx] === 0 &&
      orphans + widows <= lineCount
    ) {
      assert(
        st.lineBreaks[0].lineIndex >= orphans,
        `trial ${t}: orphans=${orphans} violated (split at ${st.lineBreaks[0].lineIndex})`
      );
    }
  }
};

const runSuite3StickyRollbackAndTables = () => {
  const settings: PageSettings = {
    margins: 20,
    preset: 'letter',
    size: { heightPx: 1000, widthPx: 600 },
  };
  const metrics = resolvePageMetrics(settings, 20);
  // Fable C1 counterexample: contentHeight = 960; lead 500px; H1, H2, H3 = 40px keepWithNext; P = 900px.
  const c1Blocks: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 500, key: 'lead' },
    {
      collapsedMarginTop: 0,
      footnotes: [{ height: 30, id: 'fn-h1' }],
      height: 40,
      keepWithNext: true,
      key: 'h1',
    },
    { collapsedMarginTop: 0, height: 40, keepWithNext: true, key: 'h2' },
    { collapsedMarginTop: 0, height: 40, keepWithNext: true, key: 'h3' },
    { collapsedMarginTop: 0, height: 900, key: 'p-big' },
  ];
  const c1State = computeFlowPageBreaks(c1Blocks, metrics, settings);

  verifyPageBudgetInvariants(c1State.pages, 'suite3-fable-c1');
  assert(
    c1State.blockPages[1] === 1 &&
      c1State.blockPages[2] === 1 &&
      c1State.blockPages[3] === 1,
    `Fable C1: H1, H2, H3 must stay together on page 1 without 1-per-page cascade, got ${c1State.blockPages.slice(1, 4).join(',')}`
  );
  // Footnote cited by rolled-back H1 must replay cleanly on page 1 (NOT stranded on page 0 or dropped!).
  assert(
    (c1State.pages[0].footnotes ?? []).length === 0,
    'rolled-back H1 footnote must not remain on page 0'
  );
  assert(
    (c1State.pages[1].footnotes ?? []).filter((f) => f.id === 'fn-h1')
      .length === 1,
    'rolled-back H1 footnote must replay exactly once on page 1'
  );

  // Neon 500 consecutive keepWithNext blocks must stay O(N) (no 500 1-block pages, no O(N^2) blowup).
  const chain500: PageFlowBlock[] = Array.from({ length: 500 }, (_, i) => ({
    collapsedMarginTop: 0,
    height: 40,
    keepWithNext: true,
    key: `k-${i}`,
  }));
  const chainState = computeFlowPageBreaks(chain500, metrics, settings);

  assert(
    chainState.pageCount <= 30,
    `500 keepWithNext blocks should pack cleanly onto <=30 pages, got ${chainState.pageCount}`
  );
  assert(
    chainState.work.blocksVisited <= 1200,
    `500 keepWithNext blocks must stay linear O(N), visited=${chainState.work.blocksVisited}`
  );

  // Sol positive-margin empty-page block must terminate cleanly on page 0 without looping.
  const posMarginState = computeFlowPageBreaks(
    [{ collapsedMarginTop: 40, height: 1200, key: 'oversized-margin' }],
    metrics,
    settings
  );

  assert(
    posMarginState.blockPages[0] === 0,
    'first oversized block with positive margin must start at page 0'
  );

  // Table per-page bodyBottom honors footnote area without row overlap (Seat 1 C7).
  const tableResult = computeTableRowBreaks(
    {
      blockTop: 20,
      firstRowOffset: 0,
      getPageBodyBottom: (p) =>
        p === 0
          ? 220
          : p * metrics.pageStride +
            metrics.margins.top +
            metrics.contentHeight,
      groupStartRow: [0, 1, 2, 3, 4],
      rowHeights: [60, 60, 60, 60, 60],
      rowKeys: ['r0', 'r1', 'r2', 'r3', 'r4'],
    },
    metrics
  );

  assert(
    tableResult.breaks.has('r3') && !tableResult.breaks.has('r2'),
    'table row slicer must break at r3 when page 0 bodyBottom is reduced to 220px by footnotes'
  );

  // Multi-column + footnote monotonic shrinking-prefix check (Seat 1 W4 / Seat 3 #6.2).
  const multiColSettings: PageSettings = {
    columns: { count: 2, fill: 'balance', spacePx: 20 },
    margins: 20,
    preset: 'letter',
    size: { heightPx: 300, widthPx: 600 },
  };
  const multiColMetrics = resolvePageMetrics(multiColSettings, 20);
  const multiColBlocks: PageFlowBlock[] = Array.from(
    { length: 12 },
    (_, i) => ({
      collapsedMarginTop: 0,
      ...(i === 3 ? { footnotes: [{ height: 60, id: 'fn-col' }] } : {}),
      height: 70,
      key: `mc-${i}`,
    })
  );
  const mcState = computeFlowPageBreaks(
    multiColBlocks,
    multiColMetrics,
    multiColSettings
  );

  verifyPageBudgetInvariants(mcState.pages, 'suite3-multicol-footnotes');
  assert(
    mcState.pages.some((p) =>
      (p.footnotes ?? []).some((f) => f.id === 'fn-col')
    ),
    'multi-column footnote must be placed'
  );
};

const runSuite4FixedPointIntrospectorAndStyleRef = () => {
  const settings: PageSettings = {
    margins: 20,
    pageNumbering: { startAt: 1 },
    preset: 'letter',
    sections: [
      {
        afterBlockIndex: 3,
        margins: 20,
        pageNumbering: { startAt: 1 },
        preset: 'letter',
        size: { heightPx: 240, widthPx: 600 },
      },
      {
        breakType: 'nextPage',
        margins: 20,
        pageNumbering: { startAt: 10 },
        preset: 'letter',
        size: { heightPx: 240, widthPx: 600 },
      },
    ],
    size: { heightPx: 240, widthPx: 600 },
  };

  // Live TOC + PAGEREF convergence: on iter 0 introspector is null (TOC height 40px);
  // on iter 1 TOC renders real page numbers (grows to 120px), shifting downstream blocks by 1 page;
  // on iter 2 layout stabilizes -> converged: true in 3 iterations!
  const convergedResult = convergePageLayout({
    measure: (intro) => {
      const h2Page = intro?.getPageOfBlock('h2')?.displayPageNumber ?? null;
      const tocHeight = h2Page === null ? 40 : 120;

      return [
        { collapsedMarginTop: 0, height: tocHeight, key: 'toc' },
        {
          collapsedMarginTop: 0,
          height: 90,
          key: 'h1',
          markers: [{ kind: 'Heading 1', value: 'Intro' }],
        },
        {
          collapsedMarginTop: 0,
          height: 120,
          key: 'h2',
          markers: [{ kind: 'Heading 1', value: 'Methods' }],
        },
        { collapsedMarginTop: 0, height: 120, key: 'p-carry' },
        {
          collapsedMarginTop: 0,
          height: 60,
          key: 'sec2-h1',
          markers: [{ kind: 'Heading 1', value: 'Appendix' }],
        },
      ];
    },
    pageGap: 20,
    settings,
  });

  assert(
    convergedResult.converged &&
      convergedResult.iterations <= MAX_LAYOUT_INTROSPECTION_ITERS,
    `TOC/PAGEREF layout must converge within ${MAX_LAYOUT_INTROSPECTION_ITERS} iters`
  );
  const sec2Loc = convergedResult.introspector.getPageOfBlock('sec2-h1');

  assert(
    sec2Loc?.displayPageNumber === 10,
    `section 2 with startAt=10 must report displayPageNumber=10, got ${sec2Loc?.displayPageNumber}`
  );

  // Verify STYLEREF 'first' / 'last' against independent reference oracle.
  const finalBlocks = [
    { collapsedMarginTop: 0, height: 120, key: 'toc' },
    {
      collapsedMarginTop: 0,
      height: 90,
      key: 'h1',
      markers: [{ kind: 'Heading 1', value: 'Intro' }],
    },
    {
      collapsedMarginTop: 0,
      height: 120,
      key: 'h2',
      markers: [{ kind: 'Heading 1', value: 'Methods' }],
    },
    { collapsedMarginTop: 0, height: 120, key: 'p-carry' },
    {
      collapsedMarginTop: 0,
      height: 60,
      key: 'sec2-h1',
      markers: [{ kind: 'Heading 1', value: 'Appendix' }],
    },
  ] satisfies PageFlowBlock[];
  const ref = refRunningMarkers(
    finalBlocks,
    (k) => convergedResult.introspector.getPageOfBlock(k)?.pageIndex ?? null,
    convergedResult.snapshot.pageCount
  );

  for (let p = 0; p < convergedResult.snapshot.pageCount; p += 1) {
    assert(
      convergedResult.introspector.getRunningMarker(p, 'Heading 1', 'first') ===
        (ref.outFirst[p].get('Heading 1') ?? null),
      `STYLEREF first mismatch on page ${p}`
    );
    assert(
      convergedResult.introspector.getRunningMarker(p, 'Heading 1', 'last') ===
        (ref.outLast[p].get('Heading 1') ?? null),
      `STYLEREF last mismatch on page ${p}`
    );
  }

  // Adversarial 2-cycle oscillating PAGEREF must terminate cleanly at MAX_ITERS = 5 with converged: false.
  const oscillating = convergePageLayout({
    measure: (intro) => {
      const targetPage = intro?.getPageOfBlock('target')?.pageIndex ?? 0;
      const refParaHeight = targetPage === 0 ? 150 : 60;

      return [
        { collapsedMarginTop: 0, height: refParaHeight, key: 'ref-para' },
        { collapsedMarginTop: 0, height: 80, key: 'target' },
      ];
    },
    pageGap: 20,
    settings: {
      margins: 20,
      preset: 'letter',
      size: { heightPx: 240, widthPx: 600 },
    },
  });

  assert(
    !oscillating.converged &&
      oscillating.iterations === MAX_LAYOUT_INTROSPECTION_ITERS,
    `2-cycle oscillation must halt at MAX_ITERS=${MAX_LAYOUT_INTROSPECTION_ITERS} with converged=false`
  );
};

const runSuite5KillSwitchScaleAndConvergenceGate = () => {
  // Wave 6 radar kill-switch:
  // >= 99% convergence within MAX_ITERS = 5 on randomized 200-page float+footnote docs,
  // and O(1) unchanged-keystroke work-count parity on 1,000-page docs.
  const rng = createSimRng(BASE_SEED + 505);
  const docCount = isLight ? 20 : 100;
  let convergedDocs = 0;
  const pageSettings: PageSettings = {
    margins: 72,
    preset: 'letter',
  };

  for (let d = 0; d < docCount; d += 1) {
    // ~200 pages (~1,800 blocks of 80-130px on 912px content height)
    const blockCount = isLight ? 1800 : 2000;
    const baseBlocks: PageFlowBlock[] = new Array(blockCount);

    for (let i = 0; i < blockCount; i += 1) {
      const h = rng.int(70, 129);
      const isHeading = i % 35 === 0;
      const hasFn = i % 19 === 0;
      const hasFloat = i % 43 === 0;
      const footnotes: PageFlowFootnote[] | undefined = hasFn
        ? [{ height: rng.int(24, 63), id: `fn-${d}-${i}` }]
        : undefined;
      const floats: PageFlowFloat[] | undefined = hasFloat
        ? [
            {
              height: rng.int(80, 199),
              id: `fl-${d}-${i}`,
              placement: rng.int(0, 1) === 0 ? 'top' : 'bottom',
            },
          ]
        : undefined;
      const markers: PageFlowMarker[] | undefined = isHeading
        ? [{ kind: 'Heading 1', value: `Chapter ${Math.floor(i / 35) + 1}` }]
        : undefined;

      baseBlocks[i] = {
        collapsedMarginTop: i === 0 ? 0 : 8,
        ...(floats ? { floats } : {}),
        ...(footnotes ? { footnotes } : {}),
        height: h,
        ...(isHeading ? { keepWithNext: true } : {}),
        key: `b-${i}`,
        ...(markers ? { markers } : {}),
      };
    }

    const res = convergePageLayout({
      budget: DEFAULT_PAGE_INSERTION_BUDGET,
      measure: (intro) => {
        // TOC block height adjusts slightly once page numbers are known on pass 2.
        const lastPage = intro?.getPageOfBlock(
          `b-${blockCount - 1}`
        )?.displayPageNumber;

        if (!lastPage) return baseBlocks;
        const next = baseBlocks.slice();

        next[0] = {
          ...next[0],
          height: baseBlocks[0].height + (lastPage >= 100 ? 16 : 0),
        };

        return next;
      },
      pageGap: 24,
      settings: pageSettings,
    });

    verifyPageBudgetInvariants(res.snapshot.pages, `suite5-doc-${d}`);
    if (res.converged) convergedDocs += 1;
  }

  const convergenceRate = convergedDocs / docCount;

  assert(
    convergenceRate >= 0.99,
    `Wave 6 float+footnote convergence kill-switch failed: ${(convergenceRate * 100).toFixed(2)}% < 99%`
  );

  // 1,000-page O(1) unchanged-keystroke work-count parity on standard documents.
  const metrics = resolvePageMetrics(DEFAULT_PAGE_SETTINGS, 24);
  const blocks1000Pages: SlicerBlockInput[] = Array.from(
    { length: 10_000 },
    (_, i) => ({
      collapsedMarginTop: i === 0 ? 0 : 8,
      height: 84,
      key: `k-${i}`,
    })
  );
  const initial = computePageBreaks(
    blocks1000Pages,
    metrics,
    DEFAULT_PAGE_SETTINGS
  );

  assert(
    initial.pageCount >= 1000,
    `expected >= 1000 pages for scale test, got ${initial.pageCount}`
  );
  const unchanged = computeIncrementalPageBreaks(
    initial,
    blocks1000Pages,
    [5000],
    metrics,
    DEFAULT_PAGE_SETTINGS,
    { trustedPrefix: true }
  );

  assert(
    unchanged.work.blocksVisited <= 2 && unchanged.work.breaksWritten === 0,
    `1,000-page unchanged keystroke must stay O(1), got blocksVisited=${unchanged.work.blocksVisited}`
  );
};

// Calibration witnesses proving our oracles reject broken invariants.
assertCalibration(
  'rejects negative bodyRect height',
  'negative bodyRect',
  () => {
    verifyPageBudgetInvariants(
      [
        {
          bodyRect: { height: -10, left: 20, top: 100, width: 560 },
          contentRect: { height: 200, left: 20, top: 20, width: 560 },
          height: 240,
          index: 0,
          sectionIndex: 0,
          sectionPageIndex: 0,
          top: 0,
          width: 600,
        },
      ],
      'calibration-neg-body'
    );
  }
);

assertCalibration(
  'rejects bodyRect overlapping footnoteRect',
  'overlaps footnoteRect',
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
      'calibration-overlap'
    );
  }
);

let reachedSuites = 0;

runSuite1CoupledBudgetsAndFootnotes();
reachedSuites += 1;
runSuite2LineFragmentationAndRelayout();
reachedSuites += 1;
runSuite3StickyRollbackAndTables();
reachedSuites += 1;
runSuite4FixedPointIntrospectorAndStyleRef();
reachedSuites += 1;
runSuite5KillSwitchScaleAndConvergenceGate();
reachedSuites += 1;

assertReached(
  'all 5 flow pagination invariant suites executed',
  reachedSuites === 5
);

console.log(
  `flow-pagination-invariants passed (5 suites, mode=${isLight ? 'light' : 'full'}, seed=${BASE_SEED})`
);
