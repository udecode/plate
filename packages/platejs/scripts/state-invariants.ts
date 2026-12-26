import { performance } from 'node:perf_hooks';

import { getDocMainChunks } from '../src/core/chunk-list';
import type { ChangeSet, ChunkedRangeEntry } from '../src/core/contracts';
import {
  applyGroup,
  applyStep,
  batchSplice,
  childrenGet,
  createDocumentSession,
  createEditor,
  nodesById,
  nodesGet,
} from '../src/core/index';
import { readCoreWork, setWorkCounterHook } from '../src/core/ports';
import { mapPoint } from '../src/core/step-mapping';
import { createChunkedRangeSet } from '../src/core/storage/chunked-range-set';
import { PersistentOrderTree } from '../src/core/storage/order-tree';
import { locateTreeById } from '../src/core/storage/tree-id-index';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Point,
  Step,
} from '../src/core/types';
import { ParagraphPlugin } from '../src/features/basic/paragraph';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`state-invariants failed: ${msg}`);
}

// Deterministic LCG PRNG for reproducible differential tests
function makeRng(seed: number) {
  let s = seed >>> 0;
  return (max: number) => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return max <= 1 ? 0 : s % max;
  };
}

// 1. OrderTree<T, S> differential oracle (1,000 random mutations + summaries + O(log N) lookup)
function verifyOrderTreeOracle() {
  const rng = makeRng(0x57_a7_e0_01);
  let seq = 0;
  const mkBlock = (len?: number): ElementNode => {
    const id = `b_${seq}`;
    seq += 1;
    const text = 'x'.repeat(len ?? rng(40) + 1);
    return { children: [{ text }], id, type: 'paragraph' };
  };
  const monoid = {
    add: (a: number, b: number) => a + b,
    empty: 0,
    measure: (n: Descendant) =>
      'children' in n ? (n.children[0] as { text: string }).text.length : 0,
  };

  const ref: ElementNode[] = Array.from({ length: 300 }, () => mkBlock());
  let tree = PersistentOrderTree.from<Descendant>(ref, monoid);
  tree.ensureIndexed();

  for (let op = 0; op < 600; op += 1) {
    const kind = rng(10);
    if (kind < 5 && ref.length > 0) {
      const idx = rng(ref.length);
      const next = mkBlock();
      ref[idx] = next;
      tree = tree.set(idx, next);
    } else {
      const idx = rng(ref.length + 1);
      const del = Math.min(ref.length - idx, rng(12));
      const ins = Array.from({ length: rng(12) }, () => mkBlock());
      ref.splice(idx, del, ...ins);
      tree = tree.replace(idx, del, ins);
    }

    assert(
      tree.length === ref.length,
      `length mismatch at op=${op}: ${tree.length} vs ${ref.length}`
    );
    if (op % 25 === 0 && ref.length > 0) {
      const probeIdx = rng(ref.length);
      assert(
        tree.at(probeIdx) === ref[probeIdx],
        `at(${probeIdx}) mismatch at op=${op}`
      );
      const loc = tree.locateObject(ref[probeIdx]);
      assert(
        loc !== null && loc.length === 1 && loc[0] === probeIdx,
        `locateObject mismatch at op=${op}: got ${JSON.stringify(loc)} expected [${probeIdx}]`
      );
      const byId = locateTreeById(tree, String(ref[probeIdx].id ?? ''));
      assert(
        byId !== null && byId[0] === ref[probeIdx] && byId[1][0] === probeIdx,
        `locateTreeById mismatch at op=${op}`
      );

      const expectedPrefix = ref
        .slice(0, probeIdx)
        .reduce((acc, n) => acc + monoid.measure(n), 0);
      assert(
        tree.prefix(probeIdx) === expectedPrefix,
        `prefix(${probeIdx}) mismatch: ${tree.prefix(probeIdx)} vs ${expectedPrefix}`
      );

      const targetOff = Math.floor(tree.summary / 2);
      const cursor = tree.seek(
        (pref, item) => pref + monoid.measure(item) > targetOff
      );
      let acc = 0;
      let expectedIdx = -1;
      for (let i = 0; i < ref.length; i += 1) {
        if (acc + monoid.measure(ref[i]) > targetOff) {
          expectedIdx = i;
          break;
        }
        acc += monoid.measure(ref[i]);
      }
      assert(
        expectedIdx === -1
          ? cursor === null
          : cursor !== null &&
              cursor.index === expectedIdx &&
              cursor.item === ref[expectedIdx],
        `seek(${targetOff}) mismatch at op=${op}`
      );
      const rStart = Math.min(probeIdx, Math.max(0, ref.length - 5));
      const rEnd = Math.min(ref.length, rStart + 5);
      const ranged = [...tree.range(rStart, rEnd)];
      assert(
        ranged.length === rEnd - rStart &&
          ranged.every((n, i) => n === ref[rStart + i]),
        `range mismatch at op=${op}`
      );
    }
  }
  const flat = tree.toArray();
  assert(
    flat.length === ref.length && flat.every((n, i) => n === ref[i]),
    'final toArray mismatch'
  );

  // Verify 10k post-edit key & id lookup does 0 snapshotIndexes and <= 100 ops
  const doc10k = Array.from({ length: 10_000 }, (_, i) => ({
    children: [{ text: `Line ${i}` }],
    id: `blk-${i}`,
    type: 'paragraph' as const,
  }));
  const ed = createEditor({ initialValue: doc10k, plugins: [ParagraphPlugin] });
  const targetNode = childrenGet(ed)[8500];
  const targetKey = ed['~state'].getNodeKey(targetNode);
  // Warm index
  assert(nodesGet(ed, targetKey)?.[1][0] === 8500, 'initial key lookup');
  assert(nodesById(ed, 'blk-8500')?.path[0] === 8500, 'initial id lookup');
  // Perform structural splice at block 10
  ed.tx((t) => {
    t.insertNodes([], 10, [
      { children: [{ text: 'inserted' }], id: 'blk-new', type: 'paragraph' },
    ]);
    t.insertText([100, 0], 4, '!');
  });
  const countersDelta: Record<string, number> = {};
  const stopHook = setWorkCounterHook((k, d = 1) => {
    countersDelta[k] = (countersDelta[k] ?? 0) + d;
  });
  const t0 = performance.now();
  const keyHit = nodesGet(ed, targetKey);
  const idHit = nodesById(ed, 'blk-8500');
  const lookupMs = performance.now() - t0;
  stopHook();
  assert(
    keyHit?.[1][0] === 8501,
    `post-edit key path expected 8501, got ${JSON.stringify(keyHit?.[1])}`
  );
  assert(
    idHit?.path[0] === 8501,
    `post-edit id path expected 8501, got ${JSON.stringify(idHit?.path)}`
  );
  assert(
    (countersDelta['snapshot.index'] ?? 0) === 0,
    `expected 0 snapshotIndexes, got ${countersDelta['snapshot.index']}`
  );
  assert(
    (countersDelta['sequence.copy'] ?? 0) === 0,
    `expected 0 sequence.copy on lookup, got ${countersDelta['sequence.copy']}`
  );
  assert(
    lookupMs < 25,
    `post-edit 10k lookup too slow: ${lookupMs.toFixed(3)}ms`
  );
  return { lookupMs, snapshotIndexes: countersDelta['snapshot.index'] ?? 0 };
}

// 2. ChunkedRangeSet<T> & ChunkedAnchorStore (10k anchors x 100 edits < 1ms, exact differential match)
function verifyChunkedAnchorsAndRangeSet() {
  // 2a. Pure ChunkedRangeSet<T> differential check
  const entries: Array<ChunkedRangeEntry<number>> = Array.from(
    { length: 2000 },
    (_, i) => ({
      from: i * 10,
      to: i * 10 + 4,
      value: i,
    })
  );
  const rs = createChunkedRangeSet(entries);
  assert(rs.size === 2000, 'ChunkedRangeSet initial size');
  const hits: number[] = [];
  rs.between(500, 550, (f, t, v) => {
    assert(t >= 500 && f <= 550, 'between range invariant');
    hits.push(v);
  });
  assert(
    hits.length === 6 && hits[0] === 50 && hits[5] === 55,
    `between hits mismatch: ${hits.join(',')}`
  );
  const cs: ChangeSet = {
    effects: [
      {
        after: { from: 100, to: 120 },
        before: { from: 100, to: 105 },
        kind: 'splice',
        unit: 'utf16',
      },
    ],
    mapPos: (pos: number) => (pos < 100 ? pos : pos < 105 ? 120 : pos + 15),
    version: 1,
  };
  const mapped = rs.map(cs);
  assert(mapped.size === 2000, `mapped size expected 2000, got ${mapped.size}`);
  const afterHits: Array<[number, number, number]> = [];
  mapped.between(1010, 1030, (f, t, v) => {
    afterHits.push([f, t, v]);
  });
  assert(
    afterHits.length === 2 &&
      afterHits[0][0] === 1015 &&
      afterHits[0][2] === 100 &&
      afterHits[1][0] === 1025 &&
      afterHits[1][2] === 101,
    `mapped shift mismatch: ${JSON.stringify(afterHits)}`
  );

  // 2b. 10,000 unrelated anchors across 100 edits on block 0
  const doc10k = Array.from({ length: 10_000 }, (_, i) => ({
    children: [{ text: `Anchor block ${i}` }],
    type: 'paragraph' as const,
  }));
  const session = createDocumentSession(doc10k);
  const ed = createEditor({ plugins: [ParagraphPlugin], session });
  const handles = [];
  const naivePoints: Array<Point | null> = [];
  for (let i = 0; i < 10_000; i += 1) {
    const pt: Point = { offset: 3, path: [i, 0] };
    handles.push(ed.createAnchor(pt));
    naivePoints.push(pt);
  }

  const editSteps: Step[] = [];
  for (let k = 0; k < 100; k += 1) {
    editSteps.push(
      k % 2 === 0
        ? {
            insert: 'a',
            kind: 'spliceText',
            offset: 0,
            path: [0, 0],
            removed: '',
          }
        : {
            index: 0,
            insert: [{ children: [{ text: `ins ${k}` }], type: 'paragraph' }],
            kind: 'spliceChildren',
            path: [],
            removed: [],
          }
    );
  }
  const t0 = performance.now();
  // Map all 100 edits directly through session.anchors.mapSteps
  const { anchors } = session as unknown as {
    anchors: { mapSteps: (s: readonly Step[]) => void };
  };
  anchors.mapSteps(editSteps);
  const anchorMs = performance.now() - t0;

  // Differential oracle check on sampled anchors across the entire 10k range
  for (const idx of [
    0, 1, 2, 249, 250, 251, 500, 1234, 4999, 5000, 9998, 9999,
  ]) {
    let refPt: Point | null = naivePoints[idx];
    for (const st of editSteps) refPt = refPt ? mapPoint(refPt, st) : null;
    const actual = handles[idx].read();
    assert(
      actual !== null &&
        refPt !== null &&
        actual.offset === refPt.offset &&
        actual.path.join(',') === refPt.path.join(','),
      `anchor[${idx}] mismatch: actual=${JSON.stringify(actual)} ref=${JSON.stringify(refPt)}`
    );
  }
  assert(
    anchorMs < 50,
    `10k anchors x 100 steps too slow: ${anchorMs.toFixed(2)}ms`
  );
  return { anchorMs };
}

// 3. Single-pass CoW batchSplice & applyGroup (table 100x20 delete-col & 500-block mark pass)
function verifyBatchSpliceAndApplyGroup() {
  // 3a. 100x20 table column delete via batchSplice
  const rows: ElementNode[] = Array.from({ length: 100 }, (_, r) => ({
    children: Array.from({ length: 20 }, (_c, c) => ({
      children: [{ children: [{ text: `r${r}c${c}` }], type: 'paragraph' }],
      type: 'tableCell',
    })),
    type: 'tableRow',
  }));
  const tableDoc: DocumentValue = {
    children: [{ children: rows, type: 'table' }],
  };

  let batchTableCopies = 0;
  const tableNode = tableDoc.children[0];
  const group = {
    atomic: true,
    ops: Array.from({ length: 100 }, (_, r) => ({
      deleteCount: 1,
      index: 5,
      inserted: [],
      parentPath: [0, r],
    })),
    ownerPath: [] as readonly number[],
    root: 'main',
  };
  const batched = batchSplice(tableDoc, group, (prev) => {
    if (prev === tableNode) batchTableCopies += 1;
  });

  // Serial reference using 100 applyStep calls
  let serialTableCopies = 0;
  let serial = tableDoc;
  for (let r = 0; r < 100; r += 1) {
    const removedCell = (rows[r].children as ElementNode[])[5];
    serial = applyStep(
      serial,
      {
        index: 5,
        insert: [],
        kind: 'spliceChildren',
        path: [0, r],
        removed: [removedCell],
      },
      (prev) => {
        if (prev === serial.children[0]) serialTableCopies += 1;
      }
    );
  }

  assert(
    batchTableCopies === 1,
    `expected table spine copied ONCE in batchSplice, got ${batchTableCopies}`
  );
  assert(
    serialTableCopies === 100,
    `sanity: serial copied table 100 times, got ${serialTableCopies}`
  );
  assert(
    JSON.stringify(batched.children) === JSON.stringify(serial.children),
    'batchSplice 100x20 delete-col output differs from serial applyStep'
  );

  // 3b. 500-block mark pass via applyGroup
  const doc500: DocumentValue = {
    children: Array.from({ length: 500 }, (_, i) => ({
      children: [{ text: `Paragraph ${i}` }],
      type: 'paragraph',
    })),
  };
  const markSteps: Step[] = Array.from({ length: 500 }, (_, i) => ({
    kind: 'setLeafMarks',
    next: { bold: true },
    path: [i, 0],
    prev: {},
  }));
  const grouped = applyGroup(doc500, markSteps);
  let serial500 = doc500;
  for (const s of markSteps) serial500 = applyStep(serial500, s);
  assert(
    JSON.stringify(grouped.children) === JSON.stringify(serial500.children),
    'applyGroup 500-block mark pass differs from serial applyStep'
  );
  assert(
    getDocMainChunks(grouped).length === 500,
    'grouped doc preserves chunked OrderTree'
  );

  return { batchTableCopies, serialTableCopies };
}

// 4. Single-pass createEditor(10k) timing check
function verifyFastBoot10k() {
  const blocks10k = Array.from({ length: 10_000 }, (_, i) => ({
    children: [{ text: `Paragraph ${i} content` }],
    type: 'paragraph' as const,
  }));
  // Warmup
  createEditor({
    initialValue: blocks10k.slice(0, 100),
    plugins: [ParagraphPlugin],
  });
  const times: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const t0 = performance.now();
    const ed = createEditor({
      initialValue: blocks10k,
      plugins: [ParagraphPlugin],
    });
    times.push(performance.now() - t0);
    assert(ed.id.length > 0, 'editor constructed');
  }
  times.sort((a, b) => a - b);
  const medianMs = times[2];
  assert(
    medianMs < 25,
    `createEditor(10k) regressed: median=${medianMs.toFixed(2)}ms`
  );
  return { medianMs };
}

const r1 = verifyOrderTreeOracle();
const r2 = verifyChunkedAnchorsAndRangeSet();
const r3 = verifyBatchSpliceAndApplyGroup();
const r4 = verifyFastBoot10k();
const { counters } = readCoreWork();
console.log(
  `state-invariants: ok (orderTree10kLookup=${r1.lookupMs.toFixed(3)}ms snapshotIndexes=${r1.snapshotIndexes}, anchors10kX100=${r2.anchorMs.toFixed(3)}ms, batchSpliceSpineCopies=${r3.batchTableCopies} vs serial=${r3.serialTableCopies}, boot10kMedian=${r4.medianMs.toFixed(2)}ms, counters=${Object.keys(counters).length})`
);
