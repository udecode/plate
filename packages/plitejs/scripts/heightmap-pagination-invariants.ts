import { createEditor } from '../src/create-editor';
import {
  createDOMPhaseScheduler,
  installEditorDOMPhaseScheduler,
  scheduleEditorDOMPhase,
} from '../src/dom/plugin/dom-phase-scheduler';
import type { Element, NodeKey } from '../src/interfaces';
import {
  createHeightMap,
  type HeightMapCoordinateMode,
  type HeightMapEntryInput,
} from '../src/layout/height-map';
import {
  collapseVerticalMargins,
  createPaginationFrameCache,
  hashLayoutBlock,
} from '../src/pagination/frame-cache.internal';
import type { PageFlowBlock, PageSettings } from '../src/pagination/index';
import { pageContentStart } from '../src/pagination/page-transitions.internal';
import { computePageBreaks } from '../src/pagination/placement.internal';
import { computeIncrementalPageBreaks } from '../src/pagination/replay.internal';
import { resolvePageMetrics } from '../src/pagination/settings.internal';
import type { PageSliceState } from '../src/pagination/slice-types.internal';
import {
  buildPageLayoutSnapshot,
  samePageLayoutSnapshot,
} from '../src/pagination/snapshot.internal';
import { flushMeasure, requestMeasure } from '../src/react/request-measure';
import { createEditableViewportPlan } from '../src/react/viewport-plan';
import { createSimRng } from '../src/testing/core';
import { assertCalibration, assertReached } from './oracle-assertions';

const inspectHeightMapBalance = (
  createHeightMap as unknown as Record<
    symbol,
    (
      entries: readonly HeightMapEntryInput[],
      defaultBlockHeight?: number
    ) => {
      depth: number;
      maxDegree: number;
      minNonRootDegree: number;
      nodeCount: number;
    }
  >
)[Symbol.for('heightMap.inspectBalance')];

const args = new Set(process.argv.slice(2));
const isLight = args.has('--light');
const seedArg = process.argv.slice(2).find((arg) => arg.startsWith('--seed='));
const BASE_SEED = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10) || 20_261_205
  : 20_261_205;

const createPrng = (seed: number) => createSimRng(seed).next;

// Independent linear reference oracle for HeightMap (never shares B-tree code).
type RefEntry = {
  blockHash: string;
  collapsedMarginTop: number;
  estimatedHeight: number | null;
  flowFlags: number;
  height: number;
  key: NodeKey;
  measured: boolean;
  pageBreakPush: number;
};

type RefHeightModel = {
  defaultBlockHeight: number;
  entries: RefEntry[];
};

const refEntryHeight = (entry: RefEntry, defaultBlockHeight: number) =>
  entry.measured ? entry.height : (entry.estimatedHeight ?? defaultBlockHeight);

const refComputeBlock = (model: RefHeightModel, index: number) => {
  let naturalPrefix = 0;
  let pagedPrefix = 0;

  for (let i = 0; i < index; i += 1) {
    const e = model.entries[i];
    const h = refEntryHeight(e, model.defaultBlockHeight);

    naturalPrefix += e.collapsedMarginTop + h;
    pagedPrefix += e.collapsedMarginTop + e.pageBreakPush + h;
  }

  const cur = model.entries[index];
  const height = refEntryHeight(cur, model.defaultBlockHeight);
  const naturalTop = naturalPrefix + cur.collapsedMarginTop;
  const top = pagedPrefix + cur.collapsedMarginTop + cur.pageBreakPush;

  return {
    bottom: top + height,
    height,
    index,
    key: cur.key,
    measured: cur.measured,
    naturalBottom: naturalTop + height,
    naturalTop,
    pageBreakPush: cur.pageBreakPush,
    top,
  };
};

const refTotalHeight = (
  model: RefHeightModel,
  mode: HeightMapCoordinateMode
) => {
  let total = 0;

  for (const e of model.entries) {
    total +=
      e.collapsedMarginTop +
      (mode === 'paged' ? e.pageBreakPush : 0) +
      refEntryHeight(e, model.defaultBlockHeight);
  }

  return Math.max(0, total);
};

const refBlockAtY = (
  model: RefHeightModel,
  y: number,
  mode: HeightMapCoordinateMode
) => {
  if (model.entries.length === 0) return null;
  if (y <= 0) return refComputeBlock(model, 0);
  const total = refTotalHeight(model, mode);

  if (y >= total) return refComputeBlock(model, model.entries.length - 1);

  let acc = 0;

  for (let i = 0; i < model.entries.length; i += 1) {
    const e = model.entries[i];

    acc +=
      e.collapsedMarginTop +
      (mode === 'paged' ? e.pageBreakPush : 0) +
      refEntryHeight(e, model.defaultBlockHeight);
    if (y < acc) {
      return refComputeBlock(model, i);
    }
  }

  return refComputeBlock(model, model.entries.length - 1);
};

const assertClose = (
  lawId: string,
  actual: number,
  expected: number,
  detail: string,
  eps = 1e-6
) => {
  if (Math.abs(actual - expected) > eps) {
    throw new Error(
      `[${lawId}] ${detail}: expected ${expected}, got ${actual}`
    );
  }
};

const assertEq = <T>(lawId: string, actual: T, expected: T, detail: string) => {
  if (actual !== expected) {
    throw new Error(
      `[${lawId}] ${detail}: expected ${String(expected)}, got ${String(actual)}`
    );
  }
};

const verifyHeightMapAgainstRef = (
  hm: ReturnType<typeof createHeightMap>,
  ref: RefHeightModel,
  rand: () => number,
  label: string
) => {
  assertEq('HM-DIFF-ORACLE', hm.count, ref.entries.length, `${label} count`);
  const expectedMeasured = ref.entries.filter((e) => e.measured).length;

  assertEq(
    'HM-DIFF-ORACLE',
    hm.measuredCount,
    expectedMeasured,
    `${label} measuredCount`
  );
  assertClose(
    'HM-DIFF-ORACLE',
    hm.totalHeight('flow'),
    refTotalHeight(ref, 'flow'),
    `${label} totalHeight(flow)`
  );
  assertClose(
    'HM-DIFF-ORACLE',
    hm.totalHeight('paged'),
    refTotalHeight(ref, 'paged'),
    `${label} totalHeight(paged)`
  );

  if (ref.entries.length === 0) return;

  const sampleIndices = [
    0,
    Math.floor(ref.entries.length / 2),
    ref.entries.length - 1,
    Math.floor(rand() * ref.entries.length),
  ];

  for (const idx of sampleIndices) {
    const actual = hm.blockAtIndex(idx);
    const expected = refComputeBlock(ref, idx);

    if (!actual) {
      throw new Error(`[HM-DIFF-ORACLE] ${label} missing block at ${idx}`);
    }
    assertEq(
      'HM-DIFF-ORACLE',
      actual.key,
      expected.key,
      `${label}[${idx}].key`
    );
    assertClose(
      'HM-DIFF-ORACLE',
      actual.naturalTop,
      expected.naturalTop,
      `${label}[${idx}].naturalTop`
    );
    assertClose(
      'HM-DIFF-ORACLE',
      actual.top,
      expected.top,
      `${label}[${idx}].top`
    );
    assertClose(
      'HM-DIFF-ORACLE',
      actual.bottom,
      expected.bottom,
      `${label}[${idx}].bottom`
    );
  }

  for (const mode of ['flow', 'paged'] as const) {
    const total = refTotalHeight(ref, mode);
    const probeYs = [
      -10,
      0,
      total * 0.25,
      total * 0.5,
      total * 0.9,
      total + 25,
    ];

    for (const y of probeYs) {
      const actual = hm.blockAtY(y, mode);
      const expected = refBlockAtY(ref, y, mode);

      assertEq(
        'HM-DIFF-ORACLE',
        actual?.index ?? -1,
        expected?.index ?? -1,
        `${label} blockAtY(${y.toFixed(1)}, ${mode})`
      );
    }
  }
};

// 1. HeightMap B-tree differential oracle + balance + 50k scale check
const runHeightMapInvariants = () => {
  const rand = createPrng(BASE_SEED);
  let seq = 0;
  const nextKey = (): NodeKey => {
    seq += 1;

    return `b${seq}` as NodeKey;
  };
  const makeEntry = (): RefEntry => {
    const measured = rand() < 0.35;
    const hasCustomEstimate = !measured && rand() < 0.3;

    return {
      blockHash: `h${seq}`,
      collapsedMarginTop: Math.floor(rand() * 16),
      estimatedHeight: hasCustomEstimate ? 20 + Math.floor(rand() * 60) : null,
      flowFlags: Math.floor(rand() * 8),
      height: measured ? 18 + Math.floor(rand() * 90) : 0,
      key: nextKey(),
      measured,
      pageBreakPush: rand() < 0.15 ? Math.floor(rand() * 120) : 0,
    };
  };

  const initialCount = isLight ? 40 : 120;
  const ref: RefHeightModel = {
    defaultBlockHeight: 32,
    entries: Array.from({ length: initialCount }, () => makeEntry()),
  };
  let hm = createHeightMap(ref.entries, {
    defaultBlockHeight: ref.defaultBlockHeight,
  });

  verifyHeightMapAgainstRef(hm, ref, rand, 'init');
  const initBalance = inspectHeightMapBalance(ref.entries);

  assertReached('HM-MULTI-LEVEL-TREE', initBalance.depth >= 2);

  const ops = isLight ? 80 : 250;
  let reachedSpliceGrow = false;
  let reachedSpliceShrink = false;
  let reachedStaleKeyRefusal = false;
  let reachedOracleUpdate = false;
  let reachedPushUpdate = false;

  for (let step = 0; step < ops; step += 1) {
    const op = Math.floor(rand() * 5);

    if (op === 0) {
      // Splice (insert/delete/replace)
      const start = Math.floor(rand() * (ref.entries.length + 1));
      const delCount = Math.min(
        ref.entries.length - start,
        Math.floor(rand() * 12)
      );
      const insCount = Math.floor(rand() * 12);
      const inserted = Array.from({ length: insCount }, () => makeEntry());

      ref.entries.splice(start, delCount, ...inserted);
      hm = hm.splice(start, delCount, inserted);
      if (insCount > delCount) reachedSpliceGrow = true;
      if (delCount > insCount) reachedSpliceShrink = true;
    } else if (op === 1 && ref.entries.length > 0) {
      // Measured height update + stale key refusal
      const idx = Math.floor(rand() * ref.entries.length);
      const target = ref.entries[idx];
      const staleHm = hm.setMeasured(idx, 'wrong-key', {
        height: 999,
      });

      assertEq('HM-STALE-KEY', staleHm, hm, 'stale key must be a no-op');
      reachedStaleKeyRefusal = true;

      const nextH = 16 + Math.floor(rand() * 140);
      const nextMargin = Math.floor(rand() * 20);

      target.measured = true;
      target.estimatedHeight = null;
      target.height = nextH;
      target.collapsedMarginTop = nextMargin;
      hm = hm.setMeasured(idx, target.key, {
        collapsedMarginTop: nextMargin,
        height: nextH,
      });
    } else if (op === 2 && ref.entries.length > 0) {
      // Page-break push batch update
      const idx = Math.floor(rand() * ref.entries.length);
      const target = ref.entries[idx];
      const nextPush = rand() < 0.5 ? 0 : 40 + Math.floor(rand() * 200);

      target.pageBreakPush = nextPush;
      hm = hm.applyPageBreakPushes([
        { index: idx, key: target.key, pageBreakPush: nextPush },
      ]);
      reachedPushUpdate = true;
    } else if (op === 3) {
      // O(1) rolling height-oracle default update
      const nextDefault = 24 + Math.floor(rand() * 40);

      ref.defaultBlockHeight = nextDefault;
      hm = hm.setDefaultBlockHeight(nextDefault);
      reachedOracleUpdate = true;
    } else if (ref.entries.length > 0) {
      // visibleRange & forEachRange consistency check
      const total = refTotalHeight(ref, 'paged');
      const startY = Math.floor(rand() * Math.max(1, total));
      const endY = startY + 200 + Math.floor(rand() * 600);
      const vis = hm.visibleRange(startY, endY, 2, 'paged');
      let visitedCount = 0;

      hm.forEachRange(vis.startIndex, vis.endIndex, (blk) => {
        visitedCount += 1;
        const expected = refComputeBlock(ref, blk.index);

        assertClose(
          'HM-RANGE-ITER',
          blk.top,
          expected.top,
          `range[${blk.index}]`
        );
      });
      assertEq(
        'HM-RANGE-ITER',
        visitedCount,
        vis.endIndex - vis.startIndex + 1,
        'forEachRange exact count'
      );
    }

    if (step % 10 === 0 || step === ops - 1) {
      verifyHeightMapAgainstRef(hm, ref, rand, `step:${step}`);
    }
  }

  assertReached('HM-SPLICE-GROW', reachedSpliceGrow);
  assertReached('HM-SPLICE-SHRINK', reachedSpliceShrink);
  assertReached('HM-STALE-KEY', reachedStaleKeyRefusal);
  assertReached('HM-ORACLE-UPDATE', reachedOracleUpdate);
  assertReached('HM-PUSH-UPDATE', reachedPushUpdate);

  // 50,000-block scale check (O(N) bulk load + O(log N) splice/measure/visibleRange)
  const scaleCount = isLight ? 10_000 : 50_000;
  const bigEntries: HeightMapEntryInput[] = Array.from(
    { length: scaleCount },
    (_, i) => ({
      collapsedMarginTop: i === 0 ? 0 : 8,
      key: `k${i}` as NodeKey,
    })
  );
  const bigBalance = inspectHeightMapBalance(bigEntries);

  assertReached(
    'HM-50K-DEPTH',
    bigBalance.depth <= 7 && bigBalance.minNonRootDegree >= 4,
    `depth=${bigBalance.depth}`
  );
  let bigHm = createHeightMap(bigEntries, { defaultBlockHeight: 32 });

  bigHm = bigHm.splice(2500, 1, [
    { key: 'inserted-1' as NodeKey, height: 64, measured: true },
    { key: 'inserted-2' as NodeKey, height: 48, measured: true },
  ]);
  assertEq('HM-SCALE-SPLICE', bigHm.count, scaleCount + 1, '50k splice count');
  const midVisible = bigHm.visibleRange(100_000, 100_900, 3, 'paged');

  assertReached(
    'HM-SCALE-VISIBLE',
    midVisible.startIndex > 1000 &&
      midVisible.endIndex - midVisible.startIndex < 60,
    `window=${midVisible.startIndex}..${midVisible.endIndex}`
  );

  // Calibration: corrupting a reference measurement must fail HM-DIFF-ORACLE.
  assertCalibration(
    'HeightMap differential oracle detects drift',
    'HM-DIFF-ORACLE',
    () => {
      const badRef: RefHeightModel = {
        defaultBlockHeight: ref.defaultBlockHeight,
        entries: ref.entries.map((e, i) =>
          i === 0 ? { ...e, height: e.height + 7, measured: true } : e
        ),
      };

      verifyHeightMapAgainstRef(hm, badRef, rand, 'calibrated-drift');
    }
  );
};

// 2. Single-frame `requestMeasure` read-before-write batching & timer non-interference
const runRequestMeasureInvariants = () => {
  const editor = createEditor({
    initialValue: [{ children: [{ text: 'hello' }], type: 'paragraph' }],
  });
  const fakeRoot = {} as HTMLElement;
  const scheduler = createDOMPhaseScheduler({ getWindow: () => null });
  const unregister = installEditorDOMPhaseScheduler(
    editor,
    fakeRoot,
    scheduler
  );

  try {
    const events: string[] = [];
    let unrelatedTimeoutFired = false;

    // Schedule an unrelated 5-second timeout task (like selection focus timer).
    const cancelTimeout = scheduleEditorDOMPhase(
      editor,
      'post-selection',
      'unrelated-timeout',
      () => {
        unrelatedTimeoutFired = true;
      },
      { delay: 5000, timing: 'timeout' }
    );

    // Same-key coalescing: first should be cancelled by second.
    requestMeasure(editor, {
      key: 'shared-key',
      read: () => {
        events.push('read:stale');
        return 1;
      },
      write: () => {
        events.push('write:stale');
      },
    });
    requestMeasure(editor, {
      key: 'shared-key',
      read: () => {
        events.push('read:A');
        return 'A';
      },
      write: (val) => {
        events.push(`write:${val}`);
        // Re-entrant requestMeasure inside write must defer to next batch!
        requestMeasure(editor, {
          key: 'reentrant',
          read: () => {
            events.push('read:next-frame');
            return 'N';
          },
          write: (v) => {
            events.push(`write:${v}`);
          },
        });
      },
    });
    requestMeasure(editor, {
      key: 'second-key',
      read: () => {
        events.push('read:B');
        return 'B';
      },
      write: (val) => {
        events.push(`write:${val}`);
      },
    });

    flushMeasure(editor);

    assertEq(
      'RM-BATCH-ORDER',
      events.join(','),
      'read:A,read:B,write:A,write:B',
      'all reads must execute before any write, with coalescing and deferred re-entrancy'
    );
    assertEq(
      'RM-TIMER-ISOLATION',
      unrelatedTimeoutFired,
      false,
      'flushMeasure must NEVER trigger unrelated DOMPhaseScheduler timeout tasks'
    );

    // Next batch drains the re-entrant request cleanly.
    flushMeasure(editor);
    assertEq(
      'RM-REENTRANCY',
      events.join(','),
      'read:A,read:B,write:A,write:B,read:next-frame,write:N',
      're-entrant request executes on next batch'
    );
    assertReached('RM-BATCH-AND-DEFER', events.length === 6);

    cancelTimeout();
  } finally {
    unregister();
    scheduler.destroy();
  }

  assertCalibration(
    'requestMeasure order guard rejects interleaved write',
    'RM-BATCH-ORDER',
    () => {
      assertEq(
        'RM-BATCH-ORDER',
        'read:A,write:A,read:B,write:B',
        'read:A,read:B,write:A,write:B',
        'corrupted interleaving'
      );
    }
  );
};

// 3. `PaginationFrameCache` intrinsic hashing, exact width, LRU eviction, margin collapsing
const runFrameCacheInvariants = () => {
  const nodeA = {
    align: 'left',
    children: [{ bold: true, text: 'Same paragraph' }],
    id: 'id-1',
    type: 'paragraph',
  } as unknown as Element;
  const nodeB = {
    align: 'left',
    children: [{ bold: true, text: 'Same paragraph' }],
    id: 'id-999',
    type: 'paragraph',
  } as unknown as Element;
  const nodeC = {
    align: 'center',
    children: [{ bold: true, text: 'Same paragraph' }],
    id: 'id-1',
    type: 'paragraph',
  } as unknown as Element;

  const hashA = hashLayoutBlock(nodeA);
  const hashB = hashLayoutBlock(nodeB);
  const hashC = hashLayoutBlock(nodeC);

  assertEq(
    'FC-ID-INVARIANT',
    hashA,
    hashB,
    'transient id must not change blockHash'
  );
  assertReached('FC-PROP-SENSITIVE', hashA !== hashC);

  const cache = createPaginationFrameCache({ maxEntries: 2 });

  cache.set(
    { blockHash: hashA, contentWidthPx: 672, styleHash: 's1' },
    { flowFlags: 0, marginBottom: 12, marginTop: 8, naturalHeight: 44 }
  );
  cache.set(
    { blockHash: hashC, contentWidthPx: 672, styleHash: 's1' },
    { flowFlags: 2, marginBottom: 8, marginTop: 16, naturalHeight: 60 }
  );

  // Exact width check (672 vs 672.5 must NOT collide).
  assertEq(
    'FC-EXACT-WIDTH',
    cache.get({ blockHash: hashA, contentWidthPx: 672.5, styleHash: 's1' }),
    undefined,
    'distinct widths must miss'
  );
  // Touch hashA so hashC becomes LRU, then insert 3rd entry -> evicts hashC.
  const hitA = cache.get({
    blockHash: hashA,
    contentWidthPx: 672,
    styleHash: 's1',
  });

  assertEq('FC-HIT', hitA?.naturalHeight, 44, 'exact cache hit');
  cache.set(
    { blockHash: 'h3', contentWidthPx: 672, styleHash: 's1' },
    { flowFlags: 0, marginBottom: 0, marginTop: 0, naturalHeight: 30 }
  );
  assertEq('FC-LRU-SIZE', cache.size, 2, 'bounded LRU size');
  assertEq(
    'FC-LRU-EVICT',
    cache.get({ blockHash: hashC, contentWidthPx: 672, styleHash: 's1' }),
    undefined,
    'LRU entry evicted'
  );

  // CSS 2.2 vertical margin collapsing laws.
  assertEq(
    'FC-MARGIN-COLLAPSE',
    collapseVerticalMargins(20, 12),
    20,
    'pos+pos'
  );
  assertEq(
    'FC-MARGIN-COLLAPSE',
    collapseVerticalMargins(-10, -4),
    -10,
    'neg+neg'
  );
  assertEq(
    'FC-MARGIN-COLLAPSE',
    collapseVerticalMargins(20, -6),
    14,
    'pos+neg'
  );

  assertCalibration(
    'FrameCache rejects false width hit',
    'FC-EXACT-WIDTH',
    () => {
      assertEq('FC-EXACT-WIDTH', 44, undefined, 'corrupted hit');
    }
  );
};

// 4. Incremental page-slicer parity (`splittable`, constant-page-shift, multi-section oddPage guard)
const assertSliceEquivalent = (
  lawId: string,
  actual: PageSliceState,
  expected: PageSliceState,
  label: string
) => {
  assertEq(lawId, actual.pageCount, expected.pageCount, `${label} pageCount`);
  assertEq(lawId, actual.keys.length, expected.keys.length, `${label} length`);
  assertEq(
    lawId,
    actual.breaksByKey.size,
    expected.breaksByKey.size,
    `${label} breaksByKey.size`
  );
  for (let i = 0; i < expected.keys.length; i += 1) {
    assertEq(
      lawId,
      actual.blockPages[i],
      expected.blockPages[i],
      `${label}[${i}].page`
    );
    assertClose(
      lawId,
      actual.blockTops[i],
      expected.blockTops[i],
      `${label}[${i}].top`,
      1e-4
    );
  }
  for (const [key, expBreak] of expected.breaksByKey) {
    const actBreak = actual.breaksByKey.get(key);

    if (!actBreak) {
      throw new Error(`[${lawId}] ${label} missing break for ${key}`);
    }
    assertEq(
      lawId,
      actBreak.pageIndex,
      expBreak.pageIndex,
      `${label} break[${key}].page`
    );
    assertEq(
      lawId,
      actBreak.index,
      expBreak.index,
      `${label} break[${key}].index`
    );
    assertClose(
      lawId,
      actBreak.appliedMarginTop,
      expBreak.appliedMarginTop,
      `${label} break[${key}].margin`,
      1e-4
    );
  }
};

const runPageSlicerInvariants = () => {
  const settings: PageSettings = { margins: 72, preset: 'letter' };
  const metrics = resolvePageMetrics(settings, 24);

  // Sol C4 probe 1: changing ONLY `splittable` must invalidate incremental fast path!
  const splitBase: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 800, key: 'k0' },
    { collapsedMarginTop: 0, height: 200, key: 'k1', splittable: true },
    { collapsedMarginTop: 0, height: 40, key: 'k2' },
  ];
  const prevSplit = computePageBreaks(splitBase, metrics, settings);
  const splitNext: PageFlowBlock[] = [
    splitBase[0],
    { collapsedMarginTop: 0, height: 200, key: 'k1', splittable: false },
    splitBase[2],
  ];
  const incrSplit = computeIncrementalPageBreaks(
    prevSplit,
    splitNext,
    [1],
    metrics,
    settings
  );
  const fullSplit = computePageBreaks(splitNext, metrics, settings);

  assertSliceEquivalent(
    'PS-SPLITTABLE-DIRTY',
    incrSplit,
    fullSplit,
    'splittable toggle'
  );
  assertReached('PS-SPLITTABLE-PUSHED', incrSplit.blockPages[1] === 1);

  // Constant-page-shift early cutoff: insert a full-page block on page 0 -> shifts remaining pages by +1.
  const uniformDoc: PageFlowBlock[] = Array.from({ length: 120 }, (_, i) => ({
    collapsedMarginTop: i === 0 ? 0 : 12,
    height: 100,
    key: `u${i}`,
  }));
  const prevUniform = computePageBreaks(uniformDoc, metrics, settings);
  const shiftedDoc: PageFlowBlock[] = [
    {
      collapsedMarginTop: 0,
      height: metrics.contentHeight,
      key: 'inserted-full-page',
    },
    ...uniformDoc.map((item, i) =>
      i === 0 ? { ...item, collapsedMarginTop: 12 } : item
    ),
  ];
  const incrShifted = computeIncrementalPageBreaks(
    prevUniform,
    shiftedDoc,
    [0, 1],
    metrics,
    settings,
    { trustedPrefix: true }
  );
  const fullShifted = computePageBreaks(shiftedDoc, metrics, settings);

  assertSliceEquivalent(
    'PS-CONST-SHIFT',
    incrShifted,
    fullShifted,
    'constant +1 page shift'
  );
  assertReached(
    'PS-CONST-SHIFT-EARLY-CUTOFF',
    incrShifted.work.blocksVisited < 25,
    `visited=${incrShifted.work.blocksVisited}`
  );

  // Sol C4 probe 2: multi-section oddPage parity shift must NEVER take a false +1 shortcut!
  const oddPageSettings: PageSettings = {
    margins: 0,
    preset: 'letter',
    sections: [
      { afterBlockIndex: 1, margins: 0, size: { heightPx: 100, widthPx: 400 } },
      {
        breakType: 'oddPage',
        margins: 0,
        size: { heightPx: 100, widthPx: 400 },
      },
    ],
    size: { heightPx: 100, widthPx: 400 },
  };
  const oddMetrics = resolvePageMetrics(oddPageSettings, 20);
  const oddBase: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 105, key: 's0' },
    { collapsedMarginTop: 0, height: 20, key: 's1' },
    { collapsedMarginTop: 0, height: 20, key: 's2' },
  ];
  const prevOdd = computePageBreaks(oddBase, oddMetrics, oddPageSettings);
  const oddNext: PageFlowBlock[] = [
    { collapsedMarginTop: 0, height: 225, key: 's0' },
    oddBase[1],
    oddBase[2],
  ];
  const incrOdd = computeIncrementalPageBreaks(
    prevOdd,
    oddNext,
    [0],
    oddMetrics,
    oddPageSettings
  );
  const fullOdd = computePageBreaks(oddNext, oddMetrics, oddPageSettings);

  assertSliceEquivalent(
    'PS-MULTI-SECTION-GUARD',
    incrOdd,
    fullOdd,
    'oddPage parity shift'
  );
  assertReached(
    'PS-ODDPAGE-PARITY-JUMP',
    fullOdd.blockPages[2] - prevOdd.blockPages[2] === 2,
    `delta=${fullOdd.blockPages[2] - prevOdd.blockPages[2]}`
  );

  // PageLayoutSnapshot.settled equality check.
  const settledSnap = buildPageLayoutSnapshot(2, settings, 24, undefined, true);
  const unsettledSnap = buildPageLayoutSnapshot(
    2,
    settings,
    24,
    undefined,
    false
  );

  assertEq(
    'PS-SETTLED-EQ',
    samePageLayoutSnapshot(settledSnap, unsettledSnap),
    false,
    'settled transition must not compare equal'
  );

  assertCalibration(
    'Page slicer oracle rejects wrong page top',
    'PS-INCR-PARITY',
    () => {
      const corrupted: PageSliceState = {
        ...fullSplit,
        blockTops: fullSplit.blockTops.map((t, i) => (i === 1 ? t + 50 : t)),
      };

      assertSliceEquivalent(
        'PS-INCR-PARITY',
        corrupted,
        fullSplit,
        'corrupted'
      );
    }
  );
};

// 5. In-flow paged viewport plan partition & strict document ordering
const runViewportPlanInvariants = () => {
  const keys = Array.from({ length: 100 }, (_, i) => `n${i}` as NodeKey);
  const hm = createHeightMap(
    keys.map((key, i) => ({
      height: 36 + (i % 4) * 12,
      key,
      measured: true,
      pageBreakPush: i % 15 === 0 && i > 0 ? 120 : 0,
    })),
    { defaultBlockHeight: 36 }
  );

  // Retained selection anchor at 3, visible window [40..48], retained IME at 80.
  const plan = createEditableViewportPlan({
    coordinateSpace: 'paged',
    indexes: [80, 45, 3, 40, 41, 42, 43, 44, 46, 47, 48],
    scrollToPath: () => true,
    sizeAtIndex: (idx) => hm.blockAtIndex(idx)?.height ?? 36,
    spacerHeightForRange: (s, e) => hm.rangeSpan(s, e, 'paged'),
    startAtIndex: (idx) => hm.blockAtIndex(idx)?.top ?? 0,
    topLevelNodeKeys: keys,
    totalSize: hm.totalHeight('paged'),
  });

  // Verify strict ascending document order and exact partition of [0..99].
  const covered = new Set<number>();
  let prevIdx = -1;

  for (const item of plan.items) {
    if (item.index <= prevIdx) {
      throw new Error(
        `[VP-INFLOW-ORDER] Out-of-order mounted item ${item.index}`
      );
    }
    prevIdx = item.index;
    covered.add(item.index);
  }
  for (const missing of plan.missingRanges) {
    if ((missing.spacerHeight ?? -1) < 0) {
      throw new Error(
        `[VP-INFLOW-ORDER] Negative spacer height on ${missing.boundaryId}`
      );
    }
    for (let i = missing.startIndex; i <= missing.endIndex; i += 1) {
      if (covered.has(i)) {
        throw new Error(`[VP-INFLOW-ORDER] Overlapping index ${i}`);
      }
      covered.add(i);
    }
  }
  assertEq(
    'VP-INFLOW-ORDER',
    covered.size,
    100,
    'exact partition of all blocks'
  );
  assertEq(
    'VP-INFLOW-ORDER',
    plan.missingRanges.length,
    4,
    '4 missing ranges around [3], [40..48], [80]'
  );
  assertReached(
    'VP-RETAINED-PARTITION',
    plan.items[0]?.index === 3 && plan.items.at(-1)?.index === 80
  );

  // Unused helper sanity check (keeps import live and verified).
  assertReached(
    'PS-CONTENT-START',
    pageContentStart(
      0,
      resolvePageMetrics({ margins: 72, preset: 'letter' }, 24)
    ) === 72
  );
};

runHeightMapInvariants();
runRequestMeasureInvariants();
runFrameCacheInvariants();
runPageSlicerInvariants();
runViewportPlanInvariants();

console.log(
  `heightmap-pagination-invariants passed (5 suites, mode=${isLight ? 'light' : 'full'}, seed=${BASE_SEED})`
);
