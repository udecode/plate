import assert from 'node:assert/strict';

import {
  createEditor,
  ElementApi,
  type Path,
  PathApi,
  type Point,
  PointApi,
  TextApi,
} from '../src';
import {
  createPliteDecorationManager,
  type ReactDecoration,
  type ReactDecorationSource,
} from '../src/react/decoration-source';
import {
  EMPTY_TEXT_STRUCTURAL_DECORATIONS,
  ROOT_CONTAINER_KEY,
} from '../src/react/decoration-structural';
import {
  expandAtomicRangeForEdit,
  findStrictlyContainingAtomicInterval,
  resolveCollapsedDeleteAtomicTarget,
  snapSelectionOutOfAtomicRanges,
} from '../src/react/editable/atomic-range-navigation';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = process.argv.slice(2);
const isLight = args.includes('--light');
const seedFlag = args.find((arg) => arg.startsWith('--seed='));
const caseFlag = args.find((arg) => arg.startsWith('--case='));
const selectedSeed = seedFlag ? Number(seedFlag.slice('--seed='.length)) : null;
const selectedCase = caseFlag ? caseFlag.slice('--case='.length) : null;

const createRng = (initialSeed: number) => {
  let state = initialSeed >>> 0 || 1;

  return {
    int: (maxExclusive: number) => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;

      return (state >>> 0) % maxExclusive;
    },
  };
};

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const requireKey = (editor: ReturnType<typeof createEditor>, path: Path) => {
  const key = editor.key(path);

  assert.ok(key, `Expected NodeKey at path ${JSON.stringify(path)}`);
  return key;
};

let casesRun = 0;

const witnesses = {
  atomicCasesVerified: 0,
  foldCasesVerified: 0,
  inlineCasesVerified: 0,
  nestedFoldSuppressed: 0,
  overlappingAtomicMerged: 0,
  rejectedOverlapReplaces: 0,
  sawContinuationReplace: 0,
  sawNestedAllFoldRefused: false,
  sawO1Budget: false,
  sawReservedAttrFaulted: false,
  sawReverseDepInvalidated: false,
  sawScale2000: false,
  touchingBoundariesPreserved: 0,
};

let lastInlineSample: {
  expectedKeys: Set<string>;
  observedPrimaryKeys: Set<string>;
  seed: number;
} | null = null;
let lastFoldSample: {
  blockCount: number;
  foldedRootIndices: Set<number>;
  seed: number;
} | null = null;
let lastAtomicSample: {
  intervals: ReturnType<
    ReturnType<typeof createPliteDecorationManager>['getAtomicIntervals']
  >;
  seed: number;
} | null = null;

const assertInlineReplaceParity = (
  observedPrimaryKeys: ReadonlySet<string>,
  expectedKeys: ReadonlySet<string>,
  seed: number
) => {
  if (
    observedPrimaryKeys.size !== expectedKeys.size ||
    [...observedPrimaryKeys].some((key) => !expectedKeys.has(key))
  ) {
    throw new Error(
      `inline-replace-oracle: Seed ${seed}: primary replace keys diverged from whole-range oracle`
    );
  }
};

const assertBlockFoldCaretHost = (
  foldedRootIndices: ReadonlySet<number>,
  blockCount: number,
  seed: number
) => {
  if (foldedRootIndices.size >= blockCount) {
    throw new Error(
      `block-fold-caret-host: Seed ${seed}: all ${blockCount} root blocks folded (0 caret hosts left)`
    );
  }
};

const assertRangeOutsideAtomic = (
  range: { anchor: Point; focus: Point },
  intervals: ReturnType<
    ReturnType<typeof createPliteDecorationManager>['getAtomicIntervals']
  >,
  seed: number,
  phase: 'expanded' | 'snapped'
) => {
  if (findStrictlyContainingAtomicInterval(range.anchor, intervals) !== null) {
    throw new Error(
      `atomic-interior-endpoint: Seed ${seed}: ${phase} anchor landed strictly inside an atomic interval`
    );
  }
  if (findStrictlyContainingAtomicInterval(range.focus, intervals) !== null) {
    throw new Error(
      `atomic-interior-endpoint: Seed ${seed}: ${phase} focus landed strictly inside an atomic interval`
    );
  }
};

const runCase = (name: string, fn: () => void) => {
  if (selectedCase && !name.includes(selectedCase)) return;
  casesRun += 1;
  fn();
};

const comparePoints = (left: Point, right: Point) =>
  PointApi.compare(
    { offset: left.offset, path: left.path },
    { offset: right.offset, path: right.path }
  );

// Matrix 1: Whole-range inline replace arbitration & orphan-continuation freedom
const runInlineReplaceArbitration = (seed: number) => {
  const rng = createRng(seed);
  const leafCount = 2 + rng.int(3);
  const leaves = Array.from({ length: leafCount }, (_, idx) => ({
    ...(idx % 2 === 1 ? { bold: true } : {}),
    text: `s${idx}_${'abcdefg'.slice(0, 3 + rng.int(5))}`,
  }));
  const editor = createEditor({
    initialValue: [{ children: leaves, type: 'paragraph' }],
  });

  type RawReplace = {
    end: Point;
    key: string;
    start: Point;
  };
  const candidateReplaces: RawReplace[] = [];
  const replaceCount = 2 + rng.int(5);

  for (let i = 0; i < replaceCount; i++) {
    const startLeaf = rng.int(leafCount);
    const endLeaf = startLeaf + rng.int(leafCount - startLeaf);
    const startLen = leaves[startLeaf].text.length;
    const endLen = leaves[endLeaf].text.length;
    const startOff = rng.int(startLen);
    const endOff =
      startLeaf === endLeaf
        ? startOff + 1 + rng.int(Math.max(1, endLen - startOff))
        : 1 + rng.int(endLen);

    if (startOff >= startLen || endOff > endLen) continue;
    if (startLeaf === endLeaf && endOff <= startOff) continue;

    candidateReplaces.push({
      end: { offset: endOff, path: [0, endLeaf] },
      key: `rep-${i}`,
      start: { offset: startOff, path: [0, startLeaf] },
    });
  }

  const candidateWidgets = Array.from({ length: 4 }, (_, i) => {
    const leafIdx = rng.int(leafCount);
    const offset = rng.int(leaves[leafIdx].text.length + 1);

    return {
      at: { offset, path: [0, leafIdx] },
      key: `wid-${i}`,
      side: i % 2 === 0 ? -1 : 1,
    };
  });

  const source: ReactDecorationSource = {
    id: 'seeded-inline',
    read: ({ entry: [node, path] }) => {
      if (!ElementApi.isElement(node) || path.length !== 1) return [];

      const out: ReactDecoration[] = [];

      for (const rep of candidateReplaces) {
        out.push({
          key: rep.key,
          kind: 'replace',
          range: { anchor: rep.start, focus: rep.end },
          render: () => rep.key,
        });
      }
      for (const wid of candidateWidgets) {
        out.push({
          at: wid.at,
          key: wid.key,
          kind: 'widget',
          render: () => wid.key,
          side: wid.side,
        });
      }

      return out;
    },
  };

  const manager = createPliteDecorationManager(editor, [source]);
  manager.mount();

  try {
    // Independent reference oracle on whole ranges (start ASC, end DESC, key ASC).
    const sortedCandidates = [...candidateReplaces].sort(
      (left, right) =>
        comparePoints(left.start, right.start) ||
        comparePoints(right.end, left.end) ||
        left.key.localeCompare(right.key)
    );
    const expectedAccepted: RawReplace[] = [];

    for (const candidate of sortedCandidates) {
      const overlaps = expectedAccepted.some(
        (existing) =>
          comparePoints(candidate.start, existing.end) < 0 &&
          comparePoints(candidate.end, existing.start) > 0
      );

      if (!overlaps) expectedAccepted.push(candidate);
    }

    const expectedKeys = new Set(expectedAccepted.map((r) => r.key));
    const observedPrimaryKeys = new Set<string>();
    const observedContinuationKeys = new Set<string>();

    for (let leafIdx = 0; leafIdx < leafCount; leafIdx++) {
      const key = requireKey(editor, [0, leafIdx]);
      const structural = manager.getTextStructuralSnapshot(key);

      // 1. Disjoint sorted slices on every text node.
      for (let i = 1; i < structural.replaces.length; i++) {
        assert.ok(
          structural.replaces[i - 1].end <= structural.replaces[i].start,
          `Seed ${seed}: overlapping inline replace slices on leaf ${leafIdx}`
        );
      }

      for (const slice of structural.replaces) {
        assert.ok(
          expectedKeys.has(slice.key),
          `Seed ${seed}: rejected replace ${slice.key} leaked onto leaf ${leafIdx}`
        );
        if (slice.isContinuation) {
          observedContinuationKeys.add(slice.key);
        } else {
          observedPrimaryKeys.add(slice.key);
        }
      }

      // 2. No inline widget survives strictly inside an accepted inline replace.
      for (const widget of structural.widgets) {
        for (const slice of structural.replaces) {
          assert.ok(
            !(widget.offset > slice.start && widget.offset < slice.end),
            `Seed ${seed}: widget ${widget.key} survived strictly inside replace ${slice.key}`
          );
        }
      }
    }

    // 3. Zero orphan continuations: every continuation has a rendered primary.
    for (const contKey of observedContinuationKeys) {
      assert.ok(
        observedPrimaryKeys.has(contKey),
        `Seed ${seed}: orphan continuation ${contKey} without primary slice`
      );
    }
    assertInlineReplaceParity(observedPrimaryKeys, expectedKeys, seed);
    witnesses.inlineCasesVerified += 1;
    if (observedContinuationKeys.size > 0) {
      witnesses.sawContinuationReplace += 1;
    }
    if (candidateReplaces.length > expectedAccepted.length) {
      witnesses.rejectedOverlapReplaces += 1;
    }
    lastInlineSample = {
      expectedKeys,
      observedPrimaryKeys,
      seed,
    };

    // 4. Every accepted inline replace produces a matching atomic interval.
    const atomicIntervals = manager.getAtomicIntervals();

    for (const accepted of expectedAccepted) {
      const midPoint: Point =
        PathApi.equals(accepted.start.path, accepted.end.path) &&
        accepted.end.offset - accepted.start.offset >= 2
          ? {
              offset: accepted.start.offset + 1,
              path: accepted.start.path,
            }
          : accepted.start;

      if (comparePoints(midPoint, accepted.start) > 0) {
        assert.ok(
          findStrictlyContainingAtomicInterval(midPoint, atomicIntervals),
          `Seed ${seed}: accepted replace ${accepted.key} missing atomic interval`
        );
      }
    }
  } finally {
    manager.destroy();
  }
};

// Matrix 2: Block folds arbitration, all-root refusal, parent-first suppression
const runBlockFoldArbitration = (seed: number) => {
  const rng = createRng(seed);
  const blockCount = 2 + rng.int(5);
  const children = Array.from({ length: blockCount }, (_, idx) =>
    idx === 1 && rng.int(2) === 1
      ? {
          children: [
            paragraph(`nested-${idx}-a`),
            paragraph(`nested-${idx}-b`),
          ],
          type: 'blockquote',
        }
      : paragraph(`block-${idx}`)
  );
  const editor = createEditor({ initialValue: children });

  type RawFold = { from: Path; key: string; to: Path };
  const rawFolds: RawFold[] = [];
  const foldCount = 1 + rng.int(4);

  for (let i = 0; i < foldCount; i++) {
    const a = rng.int(blockCount);
    const b = a + rng.int(blockCount - a);

    rawFolds.push({ from: [a], key: `fold-${i}`, to: [b] });
  }
  if (children[1]?.type === 'blockquote') {
    rawFolds.push({ from: [1, 0], key: 'nested-fold', to: [1, 0] });
  }

  const source: ReactDecorationSource = {
    id: 'seeded-folds',
    read: ({ entry: [node, path] }) => {
      if (!ElementApi.isElement(node) || path.length !== 1 || path[0] !== 0) {
        return [];
      }

      return rawFolds.map((f) => ({
        block: true as const,
        from: f.from,
        key: f.key,
        kind: 'replace' as const,
        render: () => f.key,
        to: f.to,
      }));
    },
  };

  const manager = createPliteDecorationManager(editor, [source]);
  manager.mount();

  try {
    const rootBlockDecs =
      manager.getBlockDecorationsSnapshot(ROOT_CONTAINER_KEY);
    const foldedRootIndices = new Set<number>();

    for (const fold of rootBlockDecs.folds) {
      for (let i = fold.fromIndex; i <= fold.toIndex; i++) {
        assert.ok(
          !foldedRootIndices.has(i),
          `Seed ${seed}: root block ${i} double-folded`
        );
        foldedRootIndices.add(i);
      }
    }

    // Invariant: at least 1 root block always remains visible for caret hosting.
    assertBlockFoldCaretHost(foldedRootIndices, blockCount, seed);
    witnesses.foldCasesVerified += 1;
    lastFoldSample = { blockCount, foldedRootIndices, seed };

    // Invariant: if parent block [1] is folded, nested fold inside [1] is suppressed.
    if (children[1]?.type === 'blockquote' && foldedRootIndices.has(1)) {
      const nestedKey = requireKey(editor, [1]);
      const nestedBlockDecs = manager.getBlockDecorationsSnapshot(nestedKey);

      assert.equal(
        nestedBlockDecs.folds.length,
        0,
        `Seed ${seed}: nested fold inside folded parent [1] was not suppressed`
      );
      witnesses.nestedFoldSuppressed += 1;
    }
  } finally {
    manager.destroy();
  }
};

// Matrix 3: Non-coalescing touching atomic ranges + idempotent snap & expand
const runAtomicIntervalsCheck = (seed: number) => {
  const rng = createRng(seed);
  const text = '0123456789abcdefghij';
  const editor = createEditor({ initialValue: [paragraph(text)] });

  // Build both touching pairs and overlapping pairs.
  const startA = 1 + rng.int(4);
  const mid = startA + 2 + rng.int(3);
  const endB = mid + 2 + rng.int(3);
  const overlapStart = endB + 1;
  const overlapMid = overlapStart + 2;
  const overlapEnd = Math.min(text.length, overlapMid + 2);

  const source: ReactDecorationSource = {
    id: 'seeded-atomic',
    read: ({ entry: [node, path] }) => {
      if (!TextApi.isText(node)) return [];

      const out: ReactDecoration[] = [
        {
          key: 'touch-a',
          kind: 'atomic',
          range: {
            anchor: { offset: startA, path },
            focus: { offset: mid, path },
          },
        },
        {
          key: 'touch-b',
          kind: 'atomic',
          range: {
            anchor: { offset: mid, path },
            focus: { offset: endB, path },
          },
        },
      ];

      if (overlapEnd > overlapMid) {
        out.push(
          {
            key: 'ov-1',
            kind: 'atomic',
            range: {
              anchor: { offset: overlapStart, path },
              focus: { offset: overlapMid + 1, path },
            },
          },
          {
            key: 'ov-2',
            kind: 'atomic',
            range: {
              anchor: { offset: overlapMid, path },
              focus: { offset: overlapEnd, path },
            },
          }
        );
      }

      return out;
    },
  };

  const manager = createPliteDecorationManager(editor, [source]);
  manager.mount();

  try {
    const intervals = manager.getAtomicIntervals();

    // Touching [startA, mid) and [mid, endB) MUST stay separate so `mid` is reachable.
    assert.equal(
      findStrictlyContainingAtomicInterval(
        { offset: mid, path: [0, 0] },
        intervals
      ),
      null,
      `Seed ${seed}: touching boundary offset ${mid} was wrongly coalesced`
    );
    witnesses.touchingBoundariesPreserved += 1;

    // Strictly overlapping [overlapStart, overlapMid+1) and [overlapMid, overlapEnd) MUST merge.
    if (overlapEnd > overlapMid + 1) {
      assert.ok(
        findStrictlyContainingAtomicInterval(
          { offset: overlapMid, path: [0, 0] },
          intervals
        ),
        `Seed ${seed}: strictly overlapping atomic intervals failed to merge`
      );
      witnesses.overlappingAtomicMerged += 1;
    }

    // Backspace at endB must target ONLY [mid, endB), never [startA, endB).
    const deleteTarget = resolveCollapsedDeleteAtomicTarget({
      blockFolds: [],
      direction: 'backward',
      editor: editor as never,
      intervals,
      point: { offset: endB, path: [0, 0] },
    });

    assert.equal(deleteTarget?.kind, 'range');
    if (deleteTarget?.kind === 'range') {
      assert.equal(deleteTarget.range.anchor.offset, mid);
      assert.equal(deleteTarget.range.focus.offset, endB);
    }

    // Every possible range snaps & expands idempotently with zero interior endpoints.
    for (let a = 0; a <= text.length; a += 2) {
      for (let b = 0; b <= text.length; b += 3) {
        const range = {
          anchor: { offset: a, path: [0, 0] },
          focus: { offset: b, path: [0, 0] },
        };
        const snapped = snapSelectionOutOfAtomicRanges(range, intervals);

        assertRangeOutsideAtomic(snapped, intervals, seed, 'snapped');
        assert.deepEqual(
          snapSelectionOutOfAtomicRanges(snapped, intervals),
          snapped,
          `Seed ${seed}: snapSelectionOutOfAtomicRanges is not idempotent`
        );

        const expanded = expandAtomicRangeForEdit(range, intervals);

        assertRangeOutsideAtomic(expanded, intervals, seed, 'expanded');
        assert.deepEqual(
          expandAtomicRangeForEdit(expanded, intervals),
          expanded,
          `Seed ${seed}: expandAtomicRangeForEdit is not idempotent`
        );
      }
    }
    witnesses.atomicCasesVerified += 1;
    lastAtomicSample = { intervals, seed };
  } finally {
    manager.destroy();
  }
};

// Matrix 4: Incremental O(1) work-count budget, reverse deps, container fold refresh & reserved attributes
runCase('curated:incremental-o1-work-and-invalidation', () => {
  const editor = createEditor({
    initialValue: Array.from({ length: 100 }, (_, i) =>
      paragraph(`block ${i}`)
    ),
  });
  let readCalls = 0;

  const source: ReactDecorationSource = {
    id: 'o1-budget',
    read: ({ entry: [node, path] }) => {
      readCalls += 1;
      if (ElementApi.isElement(node) && path.length === 1 && path[0] === 50) {
        return [
          {
            at: path,
            block: true,
            key: 'b-widget-50',
            kind: 'widget',
            render: () => 'banner',
            side: -1,
          },
          {
            block: true,
            from: [51],
            key: 'fold-51-52',
            kind: 'replace',
            render: () => 'folded',
            to: [52],
          },
        ];
      }
      if (TextApi.isText(node) && path[0] === 10 && path[1] === 0) {
        return [
          {
            at: { offset: 3, path },
            key: 'w-10',
            kind: 'widget',
            render: () => 'chip',
          },
        ];
      }

      return [];
    },
  };

  const manager = createPliteDecorationManager(editor, [source]);
  manager.mount();

  try {
    // Plain mark-free text node has zero structural state.
    const plainKey = requireKey(editor, [5, 0]);

    assert.equal(manager.hasTextStructuralDecoration(plainKey), false);
    assert.equal(
      manager.getTextStructuralSnapshot(plainKey),
      EMPTY_TEXT_STRUCTURAL_DECORATIONS
    );

    // Editing 1 unrelated block in a 100-block document must be O(1) source reads.
    readCalls = 0;
    editor.update((tx) => {
      tx.text.insert('!', { at: { offset: 0, path: [5, 0] } });
    });
    assert.ok(
      readCalls <= 4,
      `Expected O(1) source reads (<=4) on single-block edit in 100-block doc, got ${readCalls}`
    );

    // Inserting a root block above the fold must refresh containerFoldInputs cleanly.
    editor.update((tx) => {
      tx.nodes.insert(paragraph('inserted-top'), { at: [0] });
    });
    const foldsAfterInsert =
      manager.getBlockDecorationsSnapshot(ROOT_CONTAINER_KEY).folds;

    assert.equal(foldsAfterInsert.length, 1);
    assert.equal(foldsAfterInsert[0].fromIndex, 51);
    witnesses.sawO1Budget = true;
  } finally {
    manager.destroy();
  }
});

runCase('curated:reserved-host-attributes-rejected', () => {
  const editor = createEditor({ initialValue: [paragraph('hello')] });
  const badSource: ReactDecorationSource = {
    id: 'bad-attrs',
    read: ({ entry: [node, path] }) =>
      TextApi.isText(node)
        ? [
            {
              at: { offset: 1, path },
              attributes: {
                'data-editor-node': 'forged',
              },
              key: 'bad-attr-widget',
              kind: 'widget',
              render: () => 'x',
            },
          ]
        : [],
  };
  const prevError = console.error;

  console.error = () => {};
  const manager = createPliteDecorationManager(editor, [badSource]);

  try {
    manager.mount();
    assert.ok(
      manager.getMetrics().failureCount >= 1,
      'Expected reserved host attribute to fault decoration source'
    );
    assert.equal(
      manager.getTextStructuralSnapshot(requireKey(editor, [0, 0])).widgets
        .length,
      0
    );
    witnesses.sawReservedAttrFaulted = true;
  } finally {
    console.error = prevError;
    manager.destroy();
  }
});

runCase('curated:cross-entry-reverse-dependency-invalidation', () => {
  const editor = createEditor({
    initialValue: [
      {
        children: [{ text: 'alpha ' }, { bold: true, text: 'beta' }],
        type: 'paragraph',
      },
    ],
  });
  const source: ReactDecorationSource = {
    id: 'cross-entry',
    read: ({ entry: [node, path] }) => {
      if (!ElementApi.isElement(node) || path.length !== 1) return [];
      const second = node.children[1];

      if (!TextApi.isText(second) || second.text.length < 2) return [];

      return [
        {
          key: 'cross-rep',
          kind: 'replace',
          range: {
            anchor: { offset: 2, path: [0, 0] },
            focus: { offset: second.text.length, path: [0, 1] },
          },
          render: () => 'merged',
        },
      ];
    },
  };

  const manager = createPliteDecorationManager(editor, [source]);
  manager.mount();

  try {
    const secondKey = requireKey(editor, [0, 1]);

    assert.equal(
      manager.getTextStructuralSnapshot(secondKey).replaces[0]?.end,
      4
    );

    // Edit text node [0, 1] directly; parent entry [0] must re-read via reverseDepsByNodeKey.
    editor.update((tx) => {
      tx.text.insert('XY', { at: { offset: 4, path: [0, 1] } });
    });
    assert.equal(
      manager.getTextStructuralSnapshot(secondKey).replaces[0]?.end,
      6
    );
    witnesses.sawReverseDepInvalidated = true;
  } finally {
    manager.destroy();
  }
});

runCase('curated:nested-all-fold-refused', () => {
  const editor = createEditor({
    initialValue: [
      {
        children: [paragraph('nested-a'), paragraph('nested-b')],
        type: 'blockquote',
      },
    ],
  });
  const source: ReactDecorationSource = {
    id: 'nested-all-fold',
    read: ({ entry: [node, path] }) =>
      ElementApi.isElement(node) && path.length === 1 && path[0] === 0
        ? [
            {
              block: true,
              from: [0, 0],
              key: 'fold-all-nested',
              kind: 'replace',
              render: () => 'folded',
              to: [0, 1],
            },
          ]
        : [],
  };

  const manager = createPliteDecorationManager(editor, [source]);
  manager.mount();

  try {
    assert.equal(
      manager.getBlockFolds().length,
      0,
      'Expected nested fold hiding every text host in the document to be refused'
    );
    witnesses.sawNestedAllFoldRefused = true;
  } finally {
    manager.destroy();
  }
});

runCase('curated:mark-reserved-host-attributes-rejected', () => {
  const editor = createEditor({ initialValue: [paragraph('hello')] });
  const badMarkSource: ReactDecorationSource = {
    id: 'bad-mark-attrs',
    read: ({ entry: [node, path] }) =>
      TextApi.isText(node)
        ? [
            {
              attributes: {
                'data-editor-decoration-replace': 'true',
              },
              key: 'bad-mark',
              range: {
                anchor: { offset: 0, path },
                focus: { offset: 3, path },
              },
            },
          ]
        : [],
  };
  const prevError = console.error;

  console.error = () => {};
  const manager = createPliteDecorationManager(editor, [badMarkSource]);

  try {
    manager.mount();
    assert.ok(
      manager.getMetrics().failureCount >= 1,
      'Expected reserved host attribute on MarkDecoration to fault source'
    );
    assert.equal(manager.getNodeSnapshot(requireKey(editor, [0, 0])).length, 0);
  } finally {
    console.error = prevError;
    manager.destroy();
  }
});

runCase('curated:scale-2000-replaces-linear-arbitration', () => {
  const blockCount = 200;
  const editor = createEditor({
    initialValue: [
      paragraph('unrelated plain block'),
      ...Array.from({ length: blockCount }, (_, i) =>
        paragraph(`b${i}:0123456789012345678901234567890123456789`)
      ),
    ],
  });

  let readCalls = 0;
  const source: ReactDecorationSource = {
    id: 'scale-2000',
    read: ({ entry: [node, path] }) => {
      readCalls += 1;
      if (!TextApi.isText(node) || path[0] === 0) return [];

      const out: ReactDecoration[] = [];

      // Emit 10 non-overlapping + 5 overlapping replaces per block (3,000 candidates -> 2,000 accepted).
      for (let slot = 0; slot < 10; slot++) {
        const start = 4 + slot * 3;
        const end = start + 2;

        if (end <= node.text.length) {
          out.push({
            key: `r-${path[0]}-${slot}`,
            kind: 'replace',
            range: {
              anchor: { offset: start, path },
              focus: { offset: end, path },
            },
            render: () => 'c',
          });
          if (slot % 2 === 0 && end + 1 <= node.text.length) {
            out.push({
              key: `r-ov-${path[0]}-${slot}`,
              kind: 'replace',
              range: {
                anchor: { offset: start + 1, path },
                focus: { offset: end + 1, path },
              },
              render: () => 'x',
            });
          }
        }
      }

      return out;
    },
  };

  const manager = createPliteDecorationManager(editor, [source]);
  manager.mount();

  try {
    assert.equal(manager.getAtomicIntervals().length, 2000);

    // Editing an unrelated plain block must not re-arbitrate or notify structural listeners.
    let structuralNotifications = 0;
    const unsub = manager.subscribeStructural(() => {
      structuralNotifications += 1;
    });

    readCalls = 0;
    try {
      editor.update((tx) => {
        tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
      });
    } finally {
      unsub();
    }

    assert.ok(
      readCalls <= 4,
      `Expected O(1) source reads (<=4) on unrelated edit with 2,000 active replaces, got ${readCalls}`
    );
    assert.equal(
      structuralNotifications,
      0,
      'Expected zero structural re-arbitration notifications on unrelated plain edit'
    );
    witnesses.sawScale2000 = true;
  } finally {
    manager.destroy();
  }
});

const inlineSeeds =
  selectedSeed !== null
    ? [selectedSeed]
    : Array.from({ length: isLight ? 16 : 64 }, (_, i) => 1001 + i * 37);
const foldSeeds =
  selectedSeed !== null
    ? [selectedSeed]
    : Array.from({ length: isLight ? 8 : 32 }, (_, i) => 5003 + i * 53);
const atomicSeeds =
  selectedSeed !== null
    ? [selectedSeed]
    : Array.from({ length: isLight ? 16 : 64 }, (_, i) => 9007 + i * 71);

for (const seed of inlineSeeds) {
  runCase(`inline-replace-seed:${seed}`, () =>
    runInlineReplaceArbitration(seed)
  );
}
for (const seed of foldSeeds) {
  runCase(`block-fold-seed:${seed}`, () => runBlockFoldArbitration(seed));
}
for (const seed of atomicSeeds) {
  runCase(`atomic-intervals-seed:${seed}`, () => runAtomicIntervalsCheck(seed));
}

if (!selectedCase && selectedSeed === null) {
  assertReached(
    'decoration:inline-replace-boundaries',
    witnesses.inlineCasesVerified === inlineSeeds.length &&
      witnesses.sawContinuationReplace > 0 &&
      witnesses.rejectedOverlapReplaces > 0 &&
      lastInlineSample !== null,
    `verified=${witnesses.inlineCasesVerified}/${inlineSeeds.length}, continuations=${witnesses.sawContinuationReplace}, rejectedOverlaps=${witnesses.rejectedOverlapReplaces}`
  );
  assertReached(
    'decoration:block-fold-boundaries',
    witnesses.foldCasesVerified === foldSeeds.length &&
      witnesses.nestedFoldSuppressed > 0 &&
      lastFoldSample !== null,
    `verified=${witnesses.foldCasesVerified}/${foldSeeds.length}, nestedSuppressed=${witnesses.nestedFoldSuppressed}`
  );
  assertReached(
    'decoration:atomic-interval-boundaries',
    witnesses.atomicCasesVerified === atomicSeeds.length &&
      witnesses.touchingBoundariesPreserved === atomicSeeds.length &&
      witnesses.overlappingAtomicMerged > 0 &&
      lastAtomicSample !== null,
    `verified=${witnesses.atomicCasesVerified}/${atomicSeeds.length}, touching=${witnesses.touchingBoundariesPreserved}, merged=${witnesses.overlappingAtomicMerged}`
  );
  assertReached(
    'decoration:curated-invariants',
    witnesses.sawO1Budget &&
      witnesses.sawReservedAttrFaulted &&
      witnesses.sawReverseDepInvalidated &&
      witnesses.sawNestedAllFoldRefused &&
      witnesses.sawScale2000
  );

  if (lastInlineSample) {
    const sample = lastInlineSample;
    assertCalibration(
      'decoration:inline-replace-oracle',
      'inline-replace-oracle',
      () => {
        assertInlineReplaceParity(
          new Set([...sample.observedPrimaryKeys, 'leaked-rejected-replace']),
          sample.expectedKeys,
          sample.seed
        );
      }
    );
  }
  if (lastFoldSample) {
    const sample = lastFoldSample;
    assertCalibration(
      'decoration:block-fold-caret-host',
      'block-fold-caret-host',
      () => {
        const allFolded = new Set(sample.foldedRootIndices);

        for (let i = 0; i < sample.blockCount; i += 1) {
          allFolded.add(i);
        }
        assertBlockFoldCaretHost(allFolded, sample.blockCount, sample.seed);
      }
    );
  }
  if (lastAtomicSample) {
    const sample = lastAtomicSample;
    const firstInterval = sample.intervals.find(
      (interval) =>
        PathApi.equals(interval.start.path, interval.end.path) &&
        interval.end.offset - interval.start.offset >= 2
    );

    assert.ok(firstInterval, 'Expected atomic interval with interior point');
    const interiorPoint: Point = {
      offset: firstInterval.start.offset + 1,
      path: firstInterval.start.path,
    };

    assertCalibration(
      'decoration:atomic-interior-endpoint',
      'atomic-interior-endpoint',
      () => {
        assertRangeOutsideAtomic(
          { anchor: interiorPoint, focus: interiorPoint },
          sample.intervals,
          sample.seed,
          'snapped'
        );
      }
    );
  }
}

console.log(
  `decoration-invariants ok (${casesRun} cases, mode=${isLight ? 'light' : 'full'})`
);
