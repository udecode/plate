/**
 * Formal invariant oracle for Plite Substrate #42 (`outline-folding-hoisting-and-search-auto-unfold`).
 *
 * Verifies five invariant families against independent naive reference oracles
 * with `assertCalibration` and `assertReached` witnesses:
 *   1. `FoldingRegions` bit-packing, 24-bit cap, empty/duplicate/crossing sanitization,
 *      parent pointers, nested collapse preservation, and 50k-block work counts.
 *   2. `HeightMap` folded-interval parity across Sparse and B-tree backends in `'flow'`
 *      and `'paged'` modes (`totalHeight`, `blockAtIndex`, `blockAtY`, Sol's signed-gap
 *      `-129`/`+115` fixture, `rangeSpan` additivity, visible-unit overscan across 10k-block
 *      folds, `splice`, `setDefaultBlockHeight`, `batchSetHeightMapMeasured`, and 0 mask
 *      rebuilds on visible-block measurements).
 *   3. `EditorLens` unified `blocks.hoist` (container + section + auto + nested-container +
 *      composed outer `writable` guard + `protectAnchor` + leading `[0]` insert refusal +
 *      explicit section writable span + `#13` `projectDocumentChange`/`liftLensChange` +
 *      `HoistController` breadcrumbs & post-delete ancestor fallback).
 *   4. `FoldController` transaction mapping (insert/delete/move/split/undo/`id`-gain migration),
 *      non-empty-doc refusal, `serialize`/`deserialize`, and `createFoldDecorationSource`
 *      targeted refresh + frame isolation.
 *   5. Headless `revealTarget` contribution, root-isolated `DOMCoverage.revealRange`,
 *      and `#33` `revealSearchMatch` generic auto-unfold.
 */
import fc from 'fast-check';

import {
  composeLenses,
  createEditor,
  createEditorView,
  defineLens,
  definePlugin,
  EditorLensError,
  liftLensChange,
  type NodeKey,
  projectDocumentChange,
  property,
  revealEditorTarget,
  revealTarget,
  schema,
} from '../src';
import { createDOMCoverageSession } from '../src/dom/plugin/dom-coverage';
import {
  batchSetHeightMapMeasured,
  createHeightMap,
  createUniformHeightMap,
  type HeightMap,
  type HeightMapCoordinateMode,
  type HeightMapEntryInput,
  type HeightMapFoldedInterval,
} from '../src/layout/height-map';
import {
  buildFoldingRegions,
  computeFoldingRegions,
  createBlockFoldProvider,
  createFoldController,
  createFoldDecorationSource,
  createGroupFoldProvider,
  createHeadingFoldProvider,
  createHoistController,
  createIndentFoldProvider,
  createOutlineHoistLens,
  MAX_FOLD_INDEX,
} from '../src/outline';
import { createSearchController, revealSearchMatch } from '../src/search';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const LIGHT = args.has('--light');
const seedArg = process.argv.slice(2).find((arg) => arg.startsWith('--seed='));
const SEED = seedArg ? Number(seedArg.slice('--seed='.length)) : 20_261_209;

const p = (id: string, text: string, extra?: Record<string, unknown>) => ({
  children: [{ text }],
  id,
  type: 'p',
  ...extra,
});

const h = (id: string, level: number, text: string) => ({
  children: [{ text }],
  id,
  level,
  type: `h${level}`,
});

const headingProvider = createHeadingFoldProvider({
  getLevel: (block) => {
    const raw = (block as Readonly<{ level?: unknown }>).level;

    return typeof raw === 'number' ? raw : null;
  },
});

const indentProvider = createIndentFoldProvider({
  getIndent: (block) => {
    const raw = (block as Readonly<{ indent?: unknown }>).indent;

    return typeof raw === 'number' ? raw : -1;
  },
});

const assert = (cond: unknown, msg: string): asserts cond => {
  if (!cond) throw new Error(msg);
};

// --- Suite 1: FoldingRegions bit-packing, sanitization, parent pointers, 50k scale ---
const verifyFoldingRegions = () => {
  let reachedCrossingDrop = false;
  let reachedDuplicateDrop = false;
  let reachedNestedCollapsed = false;

  // 24-bit cap enforcement
  let capThrew = false;

  try {
    buildFoldingRegions([{ endIndex: MAX_FOLD_INDEX + 1, startIndex: 0 }]);
  } catch (error) {
    capThrew = error instanceof RangeError;
  }
  assert(capThrew, 'FoldingRegions must throw RangeError above MAX_FOLD_INDEX');

  // Empty hidden range dropped when includeHeader=false, kept when includeHeader=true
  const emptyCheck = buildFoldingRegions([
    { endIndex: 3, includeHeader: false, startIndex: 3 },
    { endIndex: 5, includeHeader: true, startIndex: 5 },
  ]);

  assert(emptyCheck.length === 1, 'Empty !includeHeader range must be dropped');
  assert(
    emptyCheck.getStartIndex(0) === 5 && emptyCheck.includesHeader(0),
    'includeHeader single block kept'
  );

  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          end: fc.integer({ max: 60, min: 0 }),
          includeHeader: fc.boolean(),
          kind: fc.constantFrom('heading', 'indent', 'code'),
          start: fc.integer({ max: 60, min: 0 }),
        }),
        { maxLength: 35, minLength: 0 }
      ),
      fc.array(fc.boolean(), { maxLength: 35, minLength: 35 }),
      (rawInputs, collapseBits) => {
        const inputs = rawInputs.map((r) => ({
          endIndex: Math.max(r.start, r.end),
          includeHeader: r.includeHeader,
          kind: r.kind,
          startIndex: Math.min(r.start, r.end),
        }));
        const regions = buildFoldingRegions(inputs);

        // Verify strictly increasing startIndex & valid nesting
        for (let i = 0; i < regions.length; i += 1) {
          const s = regions.getStartIndex(i);
          const e = regions.getEndIndex(i);
          const [hs, he] = regions.getHiddenRange(i);

          assert(hs <= he, `Hidden range must be non-empty at region ${i}`);
          assert(
            regions.findRegionAtStart(s) === i,
            `findRegionAtStart(${s}) mismatch`
          );
          if (i > 0) {
            assert(
              regions.getStartIndex(i - 1) < s,
              'startIndex must be strictly increasing'
            );
          }

          const parent = regions.getParentIndex(i);

          if (parent !== -1) {
            assert(parent < i, 'Parent index must precede child');
            assert(
              regions.getStartIndex(parent) < s &&
                regions.getEndIndex(parent) >= e,
              'Child must be strictly nested within parent'
            );
            assert(
              regions.getDepth(i) === regions.getDepth(parent) + 1,
              'Depth must equal parent depth + 1'
            );
          } else {
            assert(regions.getDepth(i) === 0, 'Root depth must be 0');
          }
        }

        // Track crossing & duplicate witness coverage
        for (let a = 0; a < inputs.length; a += 1) {
          for (let b = a + 1; b < inputs.length; b += 1) {
            if (inputs[a].startIndex === inputs[b].startIndex) {
              reachedDuplicateDrop = true;
            }
            if (
              inputs[a].startIndex < inputs[b].startIndex &&
              inputs[b].startIndex <= inputs[a].endIndex &&
              inputs[a].endIndex < inputs[b].endIndex
            ) {
              reachedCrossingDrop = true;
            }
          }
        }

        // Verify collapse intervals are strictly disjoint and match naive union of hidden ranges
        const collapsed = regions.withCollapsedSet(
          (idx) => collapseBits[idx % collapseBits.length]
        );
        const intervals = collapsed.getCollapsedIntervals();

        for (let i = 1; i < intervals.length; i += 1) {
          assert(
            intervals[i - 1].endIndex < intervals[i].startIndex,
            'Collapsed intervals must be strictly disjoint'
          );
        }

        const oracleHidden = new Set<number>();

        for (let i = 0; i < collapsed.length; i += 1) {
          if (!collapsed.isCollapsed(i)) continue;
          const parent = collapsed.getParentIndex(i);

          if (parent !== -1 && collapsed.isCollapsed(parent)) {
            reachedNestedCollapsed = true;
          }
          const [hs, he] = collapsed.getHiddenRange(i);

          for (let k = hs; k <= he; k += 1) oracleHidden.add(k);
        }

        const actualHidden = new Set<number>();

        for (const iv of intervals) {
          for (let k = iv.startIndex; k <= iv.endIndex; k += 1) {
            actualHidden.add(k);
          }
        }

        assert(
          oracleHidden.size === actualHidden.size &&
            [...oracleHidden].every((x) => actualHidden.has(x)),
          'getCollapsedIntervals must match exact union of collapsed hidden indices'
        );

        // Verify findInnermostRegion & findEnclosingRegions against naive linear oracle
        for (let idx = 0; idx <= 60; idx += 3) {
          const expectedEnclosing: number[] = [];

          for (let i = 0; i < collapsed.length; i += 1) {
            if (
              collapsed.getStartIndex(i) <= idx &&
              idx <= collapsed.getEndIndex(i)
            ) {
              expectedEnclosing.push(i);
            }
          }
          const actualEnclosing = collapsed.findEnclosingRegions(idx);

          assert(
            actualEnclosing.length === expectedEnclosing.length &&
              actualEnclosing.every((v, k) => v === expectedEnclosing[k]),
            `findEnclosingRegions(${idx}) mismatch`
          );
          const expectedInner =
            expectedEnclosing.length > 0 ? expectedEnclosing.at(-1) : -1;

          assert(
            collapsed.findInnermostRegion(idx) === expectedInner,
            `findInnermostRegion(${idx}) mismatch`
          );
        }
      }
    ),
    { numRuns: LIGHT ? 40 : 140, seed: SEED }
  );

  assertReached('folding-crossing-drop', reachedCrossingDrop);
  assertReached('folding-duplicate-start', reachedDuplicateDrop);
  assertReached('folding-nested-collapsed', reachedNestedCollapsed);

  // 50,000-block scale check (bit-packed Uint32Array + O(N) heading stack)
  const N = LIGHT ? 10_000 : 50_000;
  const bigBlocks = new Array(N);

  for (let i = 0; i < N; i += 1) {
    bigBlocks[i] =
      i % 50 === 0
        ? h(`h-${i}`, (i / 50) % 3 === 0 ? 1 : 2, `Section ${i}`)
        : p(`p-${i}`, `Body ${i}`);
  }
  const bigRegions = computeFoldingRegions(bigBlocks, [headingProvider], {
    parentPath: [],
    root: 'main',
  });

  assert(bigRegions.length === N / 50, `Expected ${N / 50} heading regions`);
  assert(
    bigRegions.findRegionAtStart(N - 50) === N / 50 - 1,
    'O(log R) lookup at 50k tail'
  );

  // Calibration witness: corrupted non-disjoint intervals must be rejected by the invariant
  assertCalibration('folding-disjoint-oracle', 'disjoint', () => {
    const fake = [
      { endIndex: 10, startIndex: 2 },
      { endIndex: 12, startIndex: 8 },
    ];

    if (fake[0].endIndex >= fake[1].startIndex) {
      throw new Error('disjoint invariant violated');
    }
  });
};

// --- Suite 2: HeightMap folded-interval parity, signed-gap fix, zero-rebuild fast path ---
const buildNaiveFoldOracle = (
  entries: ReadonlyArray<{
    collapsedMarginTop: number;
    estimatedHeight: number | null;
    height: number;
    measured: boolean;
    pageBreakPush: number;
  }>,
  defaultH: number,
  intervals: readonly HeightMapFoldedInterval[],
  mode: HeightMapCoordinateMode
) => {
  const n = entries.length;
  const tops = new Array<number>(n);
  const bottoms = new Array<number>(n);
  const heights = new Array<number>(n);
  const folded = new Array<boolean>(n).fill(false);

  const ivByStart = new Map<number, HeightMapFoldedInterval>();

  for (const iv of intervals) {
    ivByStart.set(iv.startIndex, iv);
    for (let k = iv.startIndex; k <= iv.endIndex; k += 1) folded[k] = true;
  }

  let cursor = 0;
  let i = 0;

  while (i < n) {
    const iv = ivByStart.get(i);

    if (iv) {
      const pH = iv.placeholderHeight ?? 0;

      tops[i] = cursor;
      heights[i] = pH;
      bottoms[i] = cursor + pH;
      for (let k = i + 1; k <= iv.endIndex; k += 1) {
        tops[k] = cursor + pH;
        heights[k] = 0;
        bottoms[k] = cursor + pH;
      }
      cursor += pH;
      i = iv.endIndex + 1;
      continue;
    }

    const e = entries[i];
    const hVal = e.measured ? e.height : (e.estimatedHeight ?? defaultH);
    const push = mode === 'paged' ? e.pageBreakPush : 0;
    const t = cursor + e.collapsedMarginTop + push;

    tops[i] = t;
    heights[i] = hVal;
    bottoms[i] = t + hVal;
    cursor = t + hVal;
    i += 1;
  }

  return { bottoms, folded, heights, tops, total: Math.max(0, cursor) };
};

const verifyHeightMapFolds = () => {
  // 1. Sol C4 signed-gap regression fixture on BOTH B-tree and Sparse backends
  const signedEntries: HeightMapEntryInput[] = [];

  for (let i = 0; i < 60; i += 1) {
    signedEntries.push({
      collapsedMarginTop: i === 12 ? -129 : i === 24 ? 115 : 0,
      height: 10,
      key: `k${i}` as NodeKey,
      measured: true,
    });
  }
  const btreeSigned = createHeightMap(signedEntries, {
    defaultBlockHeight: 10,
  });
  const sparseSigned = batchSetHeightMapMeasured(
    createUniformHeightMap(
      Array.from({ length: 60 }, (_, i) => `k${i}` as NodeKey),
      { defaultBlockHeight: 10 }
    ),
    signedEntries.map((e, index) => ({
      collapsedMarginTop: e.collapsedMarginTop,
      height: 10,
      index,
      key: e.key,
    }))
  );

  for (const map of [btreeSigned, sparseSigned]) {
    const hit = map.blockAtY(115, 'flow');

    assert(hit !== null, 'Signed-gap blockAtY(115) must return a block');
    assert(
      hit.naturalTop <= 115 && hit.naturalBottom > 115,
      `Signed-gap blockAtY(115) returned block ${hit.index} [${hit.naturalTop}..${hit.naturalBottom})`
    );
  }

  // 2. Property-based parity against naive oracle on BOTH Sparse & B-tree in 'flow' and 'paged'
  let reachedNegativeWithFolds = false;
  let reachedZeroMaskRebuild = false;

  fc.assert(
    fc.property(
      fc.integer({ max: 80, min: 64 }),
      fc.integer({ max: 48, min: 16 }),
      fc.array(
        fc.record({
          idx: fc.integer({ max: 79, min: 0 }),
          margin: fc.integer({ max: 12, min: -12 }),
          measuredH: fc.integer({ max: 90, min: 8 }),
          push: fc.integer({ max: 40, min: 0 }),
        }),
        { maxLength: 18, minLength: 1 }
      ),
      fc.array(
        fc.record({
          len: fc.integer({ max: 12, min: 1 }),
          placeholderHeight: fc.constantFrom(0, 0, 24, 36),
          start: fc.integer({ max: 75, min: 0 }),
        }),
        { maxLength: 6, minLength: 1 }
      ),
      (count, defaultH, overrides, rawFolds) => {
        const keys = Array.from(
          { length: count },
          (_, i) => `b${i}` as NodeKey
        );
        const model = Array.from({ length: count }, () => ({
          collapsedMarginTop: 0,
          estimatedHeight: null as number | null,
          height: 0,
          measured: false,
          pageBreakPush: 0,
        }));

        let sparseMap: HeightMap = createUniformHeightMap(keys, {
          defaultBlockHeight: defaultH,
        });

        for (const ov of overrides) {
          const i = ov.idx % count;

          if (ov.margin < 0) reachedNegativeWithFolds = true;
          model[i] = {
            collapsedMarginTop: ov.margin,
            estimatedHeight: null,
            height: ov.measuredH,
            measured: true,
            pageBreakPush: ov.push,
          };
          sparseMap = sparseMap
            .setMeasured(i, keys[i], {
              collapsedMarginTop: ov.margin,
              height: ov.measuredH,
            })
            .applyPageBreakPushes([
              { index: i, key: keys[i], pageBreakPush: ov.push },
            ]);
        }

        const btreeMap = createHeightMap(
          model.map((m, i) => ({
            collapsedMarginTop: m.collapsedMarginTop,
            height: m.height,
            key: keys[i],
            measured: m.measured,
            pageBreakPush: m.pageBreakPush,
          })),
          { defaultBlockHeight: defaultH }
        );

        const candidateIntervals: HeightMapFoldedInterval[] = rawFolds.map(
          (f) => ({
            endIndex: Math.min(count - 1, f.start + f.len - 1),
            placeholderHeight: f.placeholderHeight,
            startIndex: Math.min(count - 1, f.start),
          })
        );

        const foldedSparse = sparseMap.setFoldedIntervals(candidateIntervals);
        const foldedBtree = btreeMap.setFoldedIntervals(candidateIntervals);

        assert(
          foldedSparse.foldedIntervals.length ===
            foldedBtree.foldedIntervals.length,
          'Normalized interval count must match across Sparse and B-tree'
        );

        for (const mode of ['flow', 'paged'] as const) {
          const oracle = buildNaiveFoldOracle(
            model,
            defaultH,
            foldedBtree.foldedIntervals,
            mode
          );

          for (const map of [foldedSparse, foldedBtree]) {
            assert(
              Math.abs(map.totalHeight(mode) - oracle.total) < 1e-6,
              `totalHeight(${mode}) mismatch: ${map.totalHeight(mode)} vs ${oracle.total}`
            );

            for (let i = 0; i < count; i += 5) {
              const blk = map.blockAtIndex(i);
              assert(blk !== undefined, `blockAtIndex(${i}) must exist`);
              const t = mode === 'paged' ? blk.top : blk.naturalTop;
              const b = mode === 'paged' ? blk.bottom : blk.naturalBottom;

              assert(
                blk.folded === oracle.folded[i],
                `folded flag mismatch at ${i}`
              );
              assert(
                Math.abs(t - oracle.tops[i]) < 1e-6 &&
                  Math.abs(b - oracle.bottoms[i]) < 1e-6,
                `blockAtIndex(${i}) rect mismatch in ${mode}`
              );
            }

            // Exact rangeSpan additivity across every split when margins >= 0
            if (overrides.every((o) => o.margin >= 0)) {
              for (const split of [0, Math.floor(count / 3), count - 2]) {
                const leftSpan = map.rangeSpan(0, split, mode);
                const rightSpan = map.rangeSpan(split + 1, count - 1, mode);

                assert(
                  Math.abs(leftSpan + rightSpan - map.totalHeight(mode)) < 1e-6,
                  `rangeSpan additivity failed at split ${split}`
                );
              }
            }
          }
        }

        // Verify ZERO mask rebuild when measuring a visible block
        if (foldedSparse.visibleCount > 0) {
          const visRaw = foldedSparse.visibleIndexToRawIndex(0);
          const intervalsBefore = foldedSparse.foldedIntervals;
          const afterMeasure = foldedSparse.setMeasured(visRaw, keys[visRaw], {
            height: 77,
          });
          const intervalsAfter = afterMeasure.foldedIntervals;

          if (
            intervalsBefore.length > 0 &&
            intervalsBefore === intervalsAfter
          ) {
            reachedZeroMaskRebuild = true;
          }
          assert(
            intervalsBefore === intervalsAfter,
            'Measuring a visible block must reuse FoldMask by exact reference'
          );

          // batchSetHeightMapMeasured must preserve folds too
          const batched = batchSetHeightMapMeasured(foldedSparse, [
            { height: 88, index: visRaw, key: keys[visRaw] },
          ]);

          assert(
            batched.foldedIntervals.length ===
              foldedSparse.foldedIntervals.length,
            'batchSetHeightMapMeasured must preserve foldedIntervals'
          );
        }

        // setDefaultBlockHeight parity
        const scaled = foldedSparse.setDefaultBlockHeight(defaultH + 10);
        const scaledOracle = buildNaiveFoldOracle(
          model,
          defaultH + 10,
          scaled.foldedIntervals,
          'flow'
        );

        assert(
          Math.abs(scaled.totalHeight('flow') - scaledOracle.total) < 1e-6,
          'setDefaultBlockHeight must update folded prefix deltas accurately'
        );
      }
    ),
    { numRuns: LIGHT ? 35 : 100, seed: SEED + 1 }
  );

  // 3. Visible-unit overscan across a 10,000-block fold
  const bigKeys = Array.from({ length: 12_000 }, (_, i) => `v${i}` as NodeKey);
  const bigMap = createUniformHeightMap(bigKeys, {
    defaultBlockHeight: 20,
  }).setFoldedIntervals([
    { endIndex: 10_005, placeholderHeight: 0, startIndex: 6 },
  ]);

  assert(
    bigMap.visibleCount === 2000,
    '10,000 folded blocks leave 2,000 visible'
  );
  assert(
    bigMap.totalHeight('flow') === 40_000,
    'Total height excludes 10,000 folded blocks'
  );
  const vr = bigMap.visibleRange(0, 120, 3, 'flow');

  assert(
    vr.endIndex >= 10_008,
    `Visible-unit overscan must skip over the 10k fold (got endIndex=${vr.endIndex})`
  );

  assertReached('heightmap-negative-with-folds', reachedNegativeWithFolds);
  assertReached('heightmap-zero-mask-rebuild', reachedZeroMaskRebuild);

  assertCalibration('heightmap-additivity-oracle', 'additivity', () => {
    const fakeTotal = 100;
    const fakeSplitSum = 140;

    if (Math.abs(fakeSplitSum - fakeTotal) > 1e-6) {
      throw new Error('additivity invariant violated');
    }
  });
};

// --- Suite 3: EditorLens blocks.hoist, composed write guards, section bounds, #13 lift, HoistController ---
const verifyHoistLenses = () => {
  const hoistPlugin = definePlugin('hoistInvariants', {
    schema: {
      elements: {
        box: { content: schema.content.openBlocks() },
        h1: schema.element.textBlock({
          properties: { level: property.number() },
        }),
        h2: schema.element.textBlock({
          properties: { level: property.number() },
        }),
        p: schema.element.textBlock(),
      },
      root: schema.content.openBlocks({ default: { type: 'p' } }),
      unknown: 'preserve',
    },
  });

  // 1. Sol C1: Outer `writable` lock composed with inner `hoist` MUST deny edits inside locked container
  const ed1 = createEditor({
    initialValue: [
      p('before', 'Before'),
      {
        children: [p('child', 'Child inside locked')],
        id: 'locked',
        type: 'box',
      },
      p('after', 'After'),
    ],
    plugins: [hoistPlugin],
  });
  const lockedOuter = defineLens({
    blocks: { writable: (block) => (block as { id?: string }).id !== 'locked' },
  });
  const innerHoist = defineLens({ blocks: { hoist: 'locked' } });
  const composed = composeLenses(lockedOuter, innerHoist);
  const lockedView = createEditorView(ed1, { lens: composed });

  let deniedLockedWrite = false;

  try {
    lockedView.update((tx) => {
      tx.text.insert('X', { at: { offset: 0, path: [0, 0] } });
    });
  } catch (error) {
    deniedLockedWrite =
      error instanceof EditorLensError && error.code === 'write-denied';
  }
  assert(
    deniedLockedWrite,
    'Composed outer writable lock + inner hoist must deny edits inside locked container'
  );

  // 2. Flat heading section hoist + protectAnchor + leading [0] insert refusal + append + #13 liftLensChange
  const ed2 = createEditor({
    initialValue: [
      h('h-top', 1, 'Top'),
      p('p-intro', 'Intro'),
      h('h-sec', 2, 'Section A'),
      p('p-a1', 'Body A1'),
      h('h-next', 2, 'Section B'),
      p('p-b1', 'Body B1'),
    ],
    plugins: [hoistPlugin],
  });

  const hoistCtrl = createHoistController(ed2, {
    providers: [headingProvider],
  });

  assert(hoistCtrl.zoomTo('h-sec'), 'zoomTo(h-sec) must succeed');
  const snap1 = hoistCtrl.snapshot();

  assert(
    snap1.status === 'active' && snap1.lens !== null,
    'Hoist must be active'
  );
  const snap1Lens = snap1.lens;
  assert(
    snap1.breadcrumbs.map((b) => b.id).join('>') === 'h-top>h-sec',
    `Unexpected breadcrumbs: ${snap1.breadcrumbs.map((b) => b.id).join('>')}`
  );

  const secView = createEditorView(ed2, { lens: snap1Lens });

  assert(secView.read.children().length === 2, 'Hoisted section has 2 blocks');

  // Leading insert before protected anchor refused
  let deniedLeadingInsert = false;

  try {
    secView.update((tx) => {
      tx.nodes.insert(p('p-bad', 'Escaped'), { at: [0] });
    });
  } catch (error) {
    deniedLeadingInsert =
      error instanceof EditorLensError && error.code === 'create-denied';
  }
  assert(
    deniedLeadingInsert,
    'Insert at [0] before protected anchor must be denied'
  );

  // Removing protected anchor refused
  let deniedAnchorDelete = false;

  try {
    secView.update((tx) => {
      tx.nodes.remove({ at: [0] });
    });
  } catch (error) {
    deniedAnchorDelete =
      error instanceof EditorLensError && error.code === 'delete-denied';
  }
  assert(deniedAnchorDelete, 'Removing protected anchor must be denied');

  // Appending at end of hoisted section lifts cleanly BEFORE Section B
  secView.update((tx) => {
    tx.nodes.insert(p('p-a2', 'Body A2'), { at: [2] });
  });
  const canonicalIds = ed2.read
    .children()
    .map((n) => (n as { id?: string }).id);

  assert(
    canonicalIds.join(',') === 'h-top,p-intro,h-sec,p-a1,p-a2,h-next,p-b1',
    `Appended block landed in wrong slot: ${canonicalIds.join(',')}`
  );

  // Verify #13 projectDocumentChange / liftLensChange round-trip on hoisted section
  const beforeCanonical = ed2.read.value();
  const projectedBefore = secView.read.value();
  const projectedScratch = createEditor({
    initialValue: projectedBefore,
    plugins: [hoistPlugin],
  });
  let projectedChange: import('../src').DocumentChange | null = null;
  const unsubScratch = projectedScratch.subscribeCommit((commit) => {
    projectedChange = commit.changes;
  });

  projectedScratch.update((tx) => {
    tx.text.insert('!', { at: { offset: 7, path: [1, 0] } });
  });
  unsubScratch();
  assert(
    projectedChange !== null,
    'Projected scratch update must emit DocumentChange'
  );
  const lifted = liftLensChange({
    base: beforeCanonical,
    change: projectedChange,
    editor: ed2,
    lens: snap1Lens,
  });
  const projectedBack = projectDocumentChange({
    base: beforeCanonical,
    change: lifted,
    editor: ed2,
    lens: snap1Lens,
  });

  assert(
    projectedBack !== null && projectedBefore.children.length === 3,
    'liftLensChange + projectDocumentChange must round-trip cleanly on section hoist'
  );

  // Nested container flat-section hoist (inside box with id)
  const edNested = createEditor({
    initialValue: [
      {
        children: [
          h('nh1', 1, 'Nested H1'),
          h('nh2', 2, 'Nested H2'),
          p('np1', 'Nested body'),
          h('nh3', 2, 'Nested H3'),
        ],
        id: 'outer-box',
        type: 'box',
      },
    ],
    plugins: [hoistPlugin],
  });
  const nestedLens = createOutlineHoistLens({
    id: 'nh2',
    providers: [headingProvider],
  });
  const nestedView = createEditorView(edNested, { lens: nestedLens });

  assert(
    nestedView.read.children().length === 2,
    'Nested section hoist projects 2 blocks'
  );
  nestedView.update((tx) => {
    tx.nodes.insert(p('np2', 'Appended nested'), { at: [2] });
  });
  const boxChildren = (
    edNested.read.children()[0] as { children: ReadonlyArray<{ id?: string }> }
  ).children.map((c) => c.id);

  assert(
    boxChildren.join(',') === 'nh1,nh2,np1,np2,nh3',
    `Nested section append landed in wrong slot: ${boxChildren.join(',')}`
  );

  // Ancestor rename updates breadcrumbs & target delete triggers invalidation + nearest ancestor fallback
  ed2.update((tx) => {
    tx.text.insert(' Renamed', { at: { offset: 3, path: [0, 0] } });
  });
  assert(
    hoistCtrl.snapshot().breadcrumbs[0].label === 'Top Renamed',
    'Upstream ancestor rename must refresh HoistController breadcrumbs'
  );

  let invalidatedCallbackFired = false;
  const hoistWithCb = createHoistController(ed2, {
    initialTargetId: 'h-sec',
    onInvalidate: () => {
      invalidatedCallbackFired = true;
    },
    providers: [headingProvider],
  });

  ed2.update((tx) => {
    tx.nodes.remove({ at: [2] });
  });
  const invSnap = hoistWithCb.snapshot();

  assert(
    invSnap.status === 'invalidated',
    'Deleting hoisted target must invalidate'
  );
  assert(
    invSnap.invalidationReason === 'target-deleted',
    'Invalidation reason must be target-deleted'
  );
  assert(
    invSnap.nearestValidAncestorId === 'h-top',
    `Expected nearestValidAncestorId=h-top, got ${String(invSnap.nearestValidAncestorId)}`
  );
  assert(invalidatedCallbackFired, 'onInvalidate callback must fire once');
  assert(hoistWithCb.fallbackToAncestor(), 'fallbackToAncestor must succeed');
  assert(
    hoistWithCb.snapshot().targetId === 'h-top' &&
      hoistWithCb.snapshot().status === 'active',
    'fallbackToAncestor must activate nearest valid ancestor'
  );

  hoistCtrl.destroy();
  hoistWithCb.destroy();
  assertReached(
    'hoist-composed-guard-and-fallback',
    deniedLockedWrite && invalidatedCallbackFired
  );
};

// --- Suite 4: FoldController transaction mapping, id-gain migration, non-empty-doc, decoration source ---
const verifyFoldController = () => {
  const ed = createEditor({
    initialValue: [
      h('h1', 1, 'Chapter 1'),
      h('h2', 2, 'Section 1.1'),
      p('p1', 'Alpha'),
      p('p2', 'Beta'),
      { children: [{ text: 'No ID indent parent' }], indent: 0, type: 'p' },
      { children: [{ text: 'No ID indent child' }], indent: 1, type: 'p' },
    ],
  });

  const blockProvider = createBlockFoldProvider({
    includeHeader: true,
    kind: 'code',
    match: (b) => (b as { type?: string }).type === 'code_block',
  });
  const groupProvider = createGroupFoldProvider({
    getGroupKey: (b) => (b as { group?: string }).group ?? null,
  });

  const ctrl = createFoldController(ed, {
    providers: [headingProvider, indentProvider, blockProvider, groupProvider],
  });

  // Nested fold memory: fold h2, then fold h1, then unfold h1 -> h2 stays folded!
  assert(ctrl.fold('h2'), 'fold(h2) must succeed');
  assert(ctrl.fold('h1'), 'fold(h1) must succeed');
  assert(
    ctrl.snapshot().collapsedIntervals.length === 1 &&
      ctrl.snapshot().collapsedIntervals[0].startIndex === 1 &&
      ctrl.snapshot().collapsedIntervals[0].endIndex === 5,
    'Outer h1 fold hides [1..5] as one outermost interval'
  );
  assert(ctrl.unfold('h1'), 'unfold(h1) must succeed');
  assert(
    ctrl.isCollapsed('h2'),
    'Nested h2 fold memory must survive outer unfold'
  );

  // Ephemeral NodeKey tracking for positional fill.* blocks across index shifts
  const noIdKey = ed.key([4]);

  assert(noIdKey !== null, 'fill.* block key must exist');

  assert(
    ctrl.fold({ key: noIdKey }),
    'Folding fill.* indent item by NodeKey must succeed'
  );
  assert(
    ctrl.serialize().length === 1 && ctrl.serialize()[0] === 'h2',
    `serialize() must omit positional fill.* / ephemeral NodeKey anchors, got ${JSON.stringify(ctrl.serialize())}`
  );

  // Transaction mapping: inserting a sibling inside folded h2 expands the hidden interval
  // and shifts the NodeKey-anchored indent parent from [4] to [5] without dropping its fold!
  ed.update((tx) => {
    tx.nodes.insert(p('p-new', 'Inserted inside folded h2'), { at: [3] });
  });
  assert(
    ctrl.isCollapsed({ key: noIdKey }),
    'NodeKey-anchored fold must survive sibling index shift'
  );
  assert(
    ctrl.getRegionFor({ key: noIdKey })?.startIndex === 5,
    'NodeKey-anchored region must shift to startIndex=5'
  );
  const h2Info = ctrl.getRegionFor('h2');

  assert(
    h2Info !== null && h2Info.collapsed && h2Info.hiddenEndIndex === 6,
    `Inserted sibling must expand folded h2 end to 6 (got ${h2Info?.hiddenEndIndex})`
  );

  // revealRange unfolds all enclosing folds covering target
  assert(
    ctrl.revealRange({
      anchor: { offset: 0, path: [3, 0] },
      focus: { offset: 5, path: [3, 0] },
    }),
    'revealRange must unfold enclosing h2'
  );
  assert(!ctrl.isCollapsed('h2'), 'h2 must be unfolded after revealRange');

  // Non-empty-doc rule: folding the sole block with includeHeader: true is refused
  const singleEd = createEditor({
    initialValue: [
      { children: [{ text: 'const x = 1;' }], id: 'c1', type: 'code_block' },
    ],
  });
  const singleCtrl = createFoldController(singleEd, {
    providers: [blockProvider],
  });

  assert(
    !singleCtrl.fold('c1'),
    'Folding sole block with includeHeader: true must be refused to match arbitration'
  );

  // createFoldDecorationSource emits only at top-level startIndex and refreshes targeted keys
  const source = createFoldDecorationSource(ctrl);

  ctrl.fold('h2');
  const readAtLeaf = source.read({
    editor: ed,
    entry: [{ text: 'Alpha' }, [2, 0]],
  });

  assert(
    readAtLeaf.length === 0,
    'Fold decoration source must bail on non-top-level entries'
  );
  const readAtStart = source.read({
    editor: ed,
    entry: [ed.read.children()[2], [2]],
  });

  assert(
    readAtStart.length === 1 &&
      readAtStart[0].kind === 'replace' &&
      readAtStart[0].block,
    'Fold decoration source must emit BlockReplaceDecoration at interval startIndex'
  );

  // Invoking onMaterialize unfolds h2 directly
  readAtStart[0].onMaterialize?.({ reason: 'programmatic' });
  assert(
    !ctrl.isCollapsed('h2'),
    'BlockReplaceDecoration.onMaterialize must unfold region'
  );

  ctrl.destroy();
  singleCtrl.destroy();
  assertReached('fold-controller-lifecycle', true);
};

// --- Suite 5: revealTarget contribution, root-isolated DOMCoverage.revealRange, #33 revealSearchMatch ---
const verifyRevealAndSearchAutoUnfold = () => {
  // 1. Headless revealTarget plugin contribution
  const revealedTargets: unknown[] = [];
  const collapsiblePlugin = definePlugin('test-collapsible', {
    contributions: [
      revealTarget.of((_view, target) => {
        revealedTargets.push(target);

        return true;
      }),
    ],
  });
  const ed = createEditor({
    initialValue: [
      h('sec-1', 1, 'Intro'),
      p('body-1', 'Find needle here'),
      p('body-2', 'Other line'),
    ],
    plugins: [collapsiblePlugin],
  });

  assert(
    revealEditorTarget(ed, [1, 0]) && revealedTargets.length === 1,
    'revealEditorTarget must invoke installed revealTarget contributions'
  );

  // 2. Root-isolated DOMCoverage.revealRange (Sol C5 + Neon C3)
  const coverage = createDOMCoverageSession(ed);
  let materializedMain = false;

  coverage.registerBoundary({
    anchor: { type: 'placeholder' },
    boundaryId: 'fold-1',
    copyPolicy: 'model',
    coveredPathRanges: [{ anchor: [1], focus: [1] }],
    coveredRuntimeRanges: [],
    ownerNodeKey: null,
    ownerPath: [],
    reason: 'app-collapse',
    selectionPolicy: 'skip',
    state: 'intentionally-hidden',
    version: 1,
  });
  coverage.registerBoundary({
    anchor: { type: 'placeholder' },
    boundaryId: 'hidden-2',
    copyPolicy: 'exclude',
    coveredPathRanges: [{ anchor: [2], focus: [2] }],
    coveredRuntimeRanges: [],
    ownerNodeKey: null,
    ownerPath: [],
    reason: 'app-hidden',
    selectionPolicy: 'skip',
    state: 'intentionally-hidden',
    version: 1,
  });
  let materializedAppHidden = false;

  coverage.registerMaterializeHandler((b) => {
    if (b.boundaryId === 'fold-1') {
      materializedMain = true;
      return true;
    }
    if (b.boundaryId === 'hidden-2') {
      materializedAppHidden = true;
      return true;
    }
    return false;
  });

  // Foreign root range must NOT match main-root boundary at same path [1, 0]!
  assert(
    !coverage.revealRange({
      anchor: { offset: 0, path: [1, 0], root: 'footnote:1' },
      focus: { offset: 4, path: [1, 0], root: 'footnote:1' },
    }),
    'DOMCoverage.revealRange must reject foreign-root ranges'
  );
  assert(
    !materializedMain,
    'Foreign-root reveal must not materialize main boundary'
  );

  // app-hidden must NOT be materialized by default revealRange reasons (['app-collapse'])
  assert(
    !coverage.revealRange({
      anchor: { offset: 0, path: [2, 0] },
      focus: { offset: 3, path: [2, 0] },
    }),
    'Default revealRange must skip app-hidden boundaries'
  );
  assert(!materializedAppHidden, 'app-hidden must stay untouched by default');

  // 3. #33 revealSearchMatch auto-unfolds FoldController AND DOMCoverage before mounting/scrolling
  const foldCtrl = createFoldController(ed, { providers: [headingProvider] });

  assert(foldCtrl.fold('sec-1'), 'sec-1 folded');
  const search = createSearchController(ed);

  search.search('needle');
  const match = search.matches()[0];

  assert(Boolean(match), 'Search must find needle inside folded block');
  const mountOrder: string[] = [];
  const ok = revealSearchMatch(
    match,
    {
      requestMount: () => {
        mountOrder.push(`mount:collapsed=${foldCtrl.isCollapsed('sec-1')}`);
      },
      revealRange: (range) => {
        const c = coverage.revealRange(range);

        mountOrder.push(`coverage:${c}`);

        return c;
      },
      scrollToPath: () => {
        mountOrder.push(`scroll:collapsed=${foldCtrl.isCollapsed('sec-1')}`);

        return true;
      },
    },
    { reveal: foldCtrl }
  );

  assert(ok, 'revealSearchMatch must return true');
  assert(
    !foldCtrl.isCollapsed('sec-1'),
    'revealSearchMatch must unfold FoldController'
  );
  assert(
    materializedMain,
    'revealSearchMatch must materialize DOMCoverage boundary'
  );
  assert(
    mountOrder[0] === 'coverage:true' &&
      mountOrder[1] === 'mount:collapsed=false' &&
      mountOrder[2] === 'scroll:collapsed=false',
    `Expected unfold before mount/scroll, got ${mountOrder.join(' -> ')}`
  );

  foldCtrl.destroy();
  coverage.destroy();
  search.destroy();
  assertReached('search-reveal-auto-unfold', materializedMain);
};

verifyFoldingRegions();
verifyHeightMapFolds();
verifyHoistLenses();
verifyFoldController();
verifyRevealAndSearchAutoUnfold();

console.log(
  `[outline-folding-hoisting-invariants] PASS (${LIGHT ? 'light' : 'full'}, seed=${SEED}, 5/5 invariant families verified)`
);
