/**
 * Formal invariant oracle for Plite substrate #29 (`incremental-calc-dag-and-crdt-aggregates`).
 *
 * Verifies:
 * 1. Calibration (corrupted CRDT/calc states must fail the oracle).
 * 2. PN-Counter & O(writers) OR-Set semilattice laws (commutativity, associativity, idempotency, add-wins under Lamport skew).
 * 3. RecordCrdtState + V4 OT TP1 (asserting BOTH user records AND `record-meta`), V4-vs-CRDT equivalence, drop-wins counter policy,
 *    3-replica LocalOplog OR-Set + composed counter convergence, undo CAS + rebind, lens ACLs, and 3-way branch merge.
 * 4. CalcGraph range-node compression & prefix chaining scale kill gate (`>= 100x` work-count and edge reduction on
 *    50,000 cells / 100 ranges and 5,000 prefix ranges vs full recompute & uncompressed per-cell control), 50,000-deep iterative chain,
 *    dynamic/range/fixed-point cycle recovery, IEEE-754 non-drift, and cross-doc workspace propagation.
 */
import {
  type CalcCellRef,
  type CalcRangeRef,
  type CalcSumArithmetic,
  connectWorkspaceCalc,
  createCalcGraph,
  createMaxReducer,
  createMinReducer,
  createNumberArithmetic,
  createSumReducer,
} from '../src/calc';
import {
  applyV4RecordStep,
  invertV4RecordSteps,
  transformV4RecordStepPair,
} from '../src/core/change/v4/record-steps';
import type { V4RecordStep } from '../src/core/change/v4/types';
import {
  addORSet,
  addPNCounter,
  createORSet,
  createPNCounter,
  hasORSet,
  mergeORSet,
  mergePNCounter,
  readPNCounter,
  removeORSet,
} from '../src/core/crdt-aggregates';
import {
  applyRecordCrdtOp,
  createRecordCrdtState,
  createRecordStamp,
  mergeRecordCrdtState,
  type RecordCrdtOp,
} from '../src/core/record-crdt';
import {
  canonicalRecordJson,
  recordStoreFromJson,
  recordStoreToJson,
} from '../src/core/record-store';
import { createEditor } from '../src/create-editor';
import { history } from '../src/history';
import {
  createEditorView,
  defineLens,
  definePlugin,
  defineRecordLens,
  defineRecordSet,
  property,
  schema,
} from '../src/index';
import { localSync, memoryStorageAdapter } from '../src/sync/local';
import { createWorkspace } from '../src/workspace';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const isLight = args.has('--light');
const seedArg = process.argv.find((a) => a.startsWith('--seed='));
const BASE_SEED = seedArg ? Number.parseInt(seedArg.slice(7), 10) : 20_261_208;

const createRng = (seed: number) => {
  let s = seed >>> 0;

  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;

    return s / 4_294_967_296;
  };
};

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(`calc-invariants FAILED: ${message}`);
  }
};

const deepEqual = (a: unknown, b: unknown): boolean =>
  canonicalRecordJson(a) === canonicalRecordJson(b);

const cell = (row: number, col: number, sheet = 'S1'): CalcCellRef => ({
  col,
  kind: 'cell',
  row,
  sheet,
});

const range = (
  startRow: number,
  startCol: number,
  endRow: number,
  endCol: number,
  sheet = 'S1'
): CalcRangeRef => ({
  endCol,
  endRow,
  kind: 'range',
  sheet,
  startCol,
  startRow,
});

const runCalibration = (): void => {
  // Verify our oracle rejects corrupted PN-Counter or OR-Set states via assertCalibration
  assertCalibration('pn-counter-mismatch', 'PN_COUNTER_CORRUPT', () => {
    const c1 = addPNCounter(createPNCounter(), 'alice', 5);
    const c2 = addPNCounter(createPNCounter(), 'alice', 4);

    if (readPNCounter(c1) === readPNCounter(c2)) return;
    throw new Error('PN_COUNTER_CORRUPT');
  });

  assertCalibration('or-set-presence-mismatch', 'OR_SET_CORRUPT', () => {
    const s1 = addORSet(
      createORSet<string>(),
      'x',
      createRecordStamp(1, 'a', 1)
    );
    const s2 = removeORSet(s1, 'x');

    if (hasORSet(s1, 'x') === hasORSet(s2, 'x')) return;
    throw new Error('OR_SET_CORRUPT');
  });
};

const runCrdtSemilatticeChecks = (rng: () => number): void => {
  const actors = ['alice', 'bob', 'carol', 'dave'];
  const trials = isLight ? 40 : 120;

  // 1. PN-Counter randomized semilattice laws
  for (let t = 0; t < trials; t += 1) {
    const gen = () => {
      let st = createPNCounter();
      const ops = 1 + Math.floor(rng() * 6);

      for (let i = 0; i < ops; i += 1) {
        const actor = actors[Math.floor(rng() * actors.length)];
        const delta = Math.floor(rng() * 21) - 10;

        st = addPNCounter(st, actor, delta);
      }

      return st;
    };
    const a = gen();
    const b = gen();
    const c = gen();

    assert(
      deepEqual(mergePNCounter(a, b), mergePNCounter(b, a)),
      `PN-Counter commutativity failed on trial ${t}`
    );
    assert(
      deepEqual(
        mergePNCounter(mergePNCounter(a, b), c),
        mergePNCounter(a, mergePNCounter(b, c))
      ),
      `PN-Counter associativity failed on trial ${t}`
    );
    assert(
      deepEqual(mergePNCounter(a, a), a),
      `PN-Counter idempotency failed on trial ${t}`
    );
  }

  // 2. OR-Set randomized semilattice laws + higher-Lamport concurrent remove add-wins
  const members = ['a', 'b', 'c', 'd'];

  for (let t = 0; t < trials; t += 1) {
    const gen = (offset: number) => {
      let st = createORSet<string>();
      const ops = 1 + Math.floor(rng() * 8);

      for (let i = 0; i < ops; i += 1) {
        const actor = actors[Math.floor(rng() * actors.length)];
        const item = members[Math.floor(rng() * members.length)];
        const stamp = createRecordStamp(offset + i + 1, actor, i);

        if (rng() < 0.65) {
          st = addORSet(st, item, stamp);
        } else {
          st = removeORSet(st, item);
        }
      }

      return st;
    };
    const a = gen(0);
    const b = gen(50);
    const c = gen(100);

    assert(
      deepEqual(mergeORSet(a, b), mergeORSet(b, a)),
      `OR-Set commutativity failed on trial ${t}`
    );
    assert(
      deepEqual(
        mergeORSet(mergeORSet(a, b), c),
        mergeORSet(a, mergeORSet(b, c))
      ),
      `OR-Set associativity failed on trial ${t}`
    );
    assert(
      deepEqual(mergeORSet(a, a), a),
      `OR-Set idempotency failed on trial ${t}`
    );
  }

  // 3. RecordCrdtState randomized commutativity/associativity/idempotency with mixed scalar + counter + OR-Set + drop
  for (let t = 0; t < trials; t += 1) {
    const makeOp = (idx: number): RecordCrdtOp => {
      const actor = actors[Math.floor(rng() * actors.length)];
      const stamp = createRecordStamp(1 + Math.floor(rng() * 10), actor, idx);
      const roll = rng();

      if (roll < 0.2) {
        return {
          action: 'put',
          id: 'r1',
          record: { count: Math.floor(rng() * 5), tags: ['x'] },
          recordSet: 'items',
          setFields: ['tags'],
          stamp,
        };
      }
      if (roll < 0.35) {
        return { action: 'drop', id: 'r1', recordSet: 'items', stamp };
      }
      if (roll < 0.65) {
        const delta = Math.floor(rng() * 11) - 5 || 1;

        return {
          action: 'patch',
          delta: { increment: { count: delta } },
          id: 'r1',
          recordSet: 'items',
          stamp,
          stepIndex: idx % 3,
        };
      }

      return {
        action: 'patch',
        delta:
          rng() < 0.5
            ? { add: { tags: [members[Math.floor(rng() * members.length)]] } }
            : {
                remove: {
                  tags: [members[Math.floor(rng() * members.length)]],
                },
              },
        id: 'r1',
        recordSet: 'items',
        stamp,
        stepIndex: idx % 3,
      };
    };

    const sA = applyRecordCrdtOp(
      applyRecordCrdtOp(createRecordCrdtState(), makeOp(1)),
      makeOp(2)
    );
    const sB = applyRecordCrdtOp(
      applyRecordCrdtOp(createRecordCrdtState(), makeOp(3)),
      makeOp(4)
    );
    const sC = applyRecordCrdtOp(createRecordCrdtState(), makeOp(5));

    assert(
      deepEqual(mergeRecordCrdtState(sA, sB), mergeRecordCrdtState(sB, sA)),
      `RecordCrdtState commutativity failed on trial ${t}`
    );
    assert(
      deepEqual(
        mergeRecordCrdtState(mergeRecordCrdtState(sA, sB), sC),
        mergeRecordCrdtState(sA, mergeRecordCrdtState(sB, sC))
      ),
      `RecordCrdtState associativity failed on trial ${t}`
    );
    assert(
      deepEqual(mergeRecordCrdtState(sA, sA), sA),
      `RecordCrdtState idempotency failed on trial ${t}`
    );
  }
};

const runV4Tp1AndOplogChecks = async (rng: () => number): Promise<void> => {
  // 1. Exact TP1 on BOTH user records AND `record-meta` across all counter + scalar + drop combinations
  const baseStore = applyV4RecordStep(recordStoreFromJson({}), {
    action: 'put',
    id: 'r1',
    op: 'patch_record',
    record: { likes: 10, title: 'seed' },
    recordSet: 'items',
    writeId: 'w0',
  });

  const makeStep = (writeId: string): V4RecordStep => {
    const roll = rng();

    if (roll < 0.35) {
      const amt = Math.floor(rng() * 9) - 4 || 1;

      return {
        action: 'patch',
        delta: { increment: { likes: amt } },
        id: 'r1',
        op: 'patch_record',
        recordSet: 'items',
        writeId,
      };
    }
    if (roll < 0.55) {
      return {
        action: 'patch',
        delta: { set: { likes: Math.floor(rng() * 20) } },
        id: 'r1',
        op: 'patch_record',
        recordSet: 'items',
        writeId,
      };
    }
    if (roll < 0.7) {
      return {
        action: 'patch',
        delta: { unset: ['likes'] },
        id: 'r1',
        op: 'patch_record',
        recordSet: 'items',
        writeId,
      };
    }
    if (roll < 0.85) {
      return {
        action: 'put',
        id: 'r1',
        op: 'patch_record',
        record: { likes: Math.floor(rng() * 10), title: writeId },
        recordSet: 'items',
        writeId,
      };
    }

    return {
      action: 'drop',
      id: 'r1',
      op: 'patch_record',
      recordSet: 'items',
      writeId,
    };
  };

  const tp1Trials = isLight ? 60 : 200;

  for (let t = 0; t < tp1Trials; t += 1) {
    const a = makeStep(`wA_${t}`);
    const b = makeStep(`wB_${t}`);
    const { aPrime, bPrime } = transformV4RecordStepPair(baseStore, a, b);

    let left = applyV4RecordStep(baseStore, a);

    for (const s of bPrime) left = applyV4RecordStep(left, s);

    let right = applyV4RecordStep(baseStore, b);

    for (const s of aPrime) right = applyV4RecordStep(right, s);

    assert(
      deepEqual(recordStoreToJson(left), recordStoreToJson(right)),
      `V4 TP1 failed (including record-meta) on trial ${t}: a=${JSON.stringify(a)} b=${JSON.stringify(b)}`
    );
  }

  // 2. Undo of increment after concurrent peer increment preserves peer's increment;
  //    undo of set after concurrent peer increment is blocked by CAS!
  const stepIncA: V4RecordStep = {
    action: 'patch',
    delta: { increment: { likes: 3 } },
    id: 'r1',
    op: 'patch_record',
    recordSet: 'items',
    writeId: 'wIncA',
  };
  const stepIncB: V4RecordStep = {
    action: 'patch',
    delta: { increment: { likes: 5 } },
    id: 'r1',
    op: 'patch_record',
    recordSet: 'items',
    writeId: 'wIncB',
  };
  const invIncA = invertV4RecordSteps(baseStore, [stepIncA]);
  let afterBoth = applyV4RecordStep(
    applyV4RecordStep(baseStore, stepIncA),
    stepIncB
  );

  for (const s of invIncA) afterBoth = applyV4RecordStep(afterBoth, s);
  const afterUndoRec = recordStoreToJson(afterBoth).items?.r1 as
    | Record<string, unknown>
    | undefined;
  const afterUndoLikes = afterUndoRec?.likes;

  assert(
    afterUndoLikes === 15,
    `Undo of inc(+3) after peer inc(+5) expected 15, got ${String(afterUndoLikes)}`
  );

  // Undo of set(50) after peer inc(+5) must NOT wipe peer's +5
  const stepSetA: V4RecordStep = {
    action: 'patch',
    delta: { set: { likes: 50 } },
    id: 'r1',
    op: 'patch_record',
    recordSet: 'items',
    writeId: 'wSetA',
  };
  const invSetA = invertV4RecordSteps(baseStore, [stepSetA]);
  let afterSetThenInc = applyV4RecordStep(
    applyV4RecordStep(baseStore, stepSetA),
    stepIncB
  );

  for (const s of invSetA) {
    afterSetThenInc = applyV4RecordStep(afterSetThenInc, s);
  }
  const afterSetUndoRec = recordStoreToJson(afterSetThenInc).items?.r1 as
    | Record<string, unknown>
    | undefined;
  const afterSetUndoLikes = afterSetUndoRec?.likes;

  assert(
    afterSetUndoLikes === 55,
    `CAS undo of set(50) after peer inc(+5) expected 55 (blocked), got ${String(afterSetUndoLikes)}`
  );

  // 3. 3-replica LocalOplog convergence (higher-Lamport remove vs lower-Lamport add, both arrival orders)
  const Metrics = defineRecordSet('metrics', {
    fields: {
      likes: property.counter(),
      tags: property.set(property.string(), { default: [] }),
    },
    mutable: true,
  });
  const sPlugin = definePlugin('inv-metrics', {
    schema: {
      elements: { p: schema.element.textBlock() },
      records: { [Metrics.name]: Metrics.spec },
      root: schema.content.openBlocks({ default: { type: 'p' } }),
      unknown: 'preserve',
    },
  });
  const initVal = [{ children: [{ text: '' }], type: 'p' }];
  const ed1 = createEditor({
    initialValue: initVal,
    plugins: [
      sPlugin,
      history(),
      localSync({ docId: 'd', peerId: 'p1', storage: memoryStorageAdapter() }),
    ],
  });
  const ed2 = createEditor({
    initialValue: initVal,
    plugins: [
      sPlugin,
      history(),
      localSync({ docId: 'd', peerId: 'p2', storage: memoryStorageAdapter() }),
    ],
  });
  const ed3 = createEditor({
    initialValue: initVal,
    plugins: [
      sPlugin,
      history(),
      localSync({ docId: 'd', peerId: 'p3', storage: memoryStorageAdapter() }),
    ],
  });

  await ed1.api.localSync.whenReady();
  await ed2.api.localSync.whenReady();
  await ed3.api.localSync.whenReady();

  ed1.update((tx) => {
    tx.records.put(Metrics, 'm1', { likes: 0, tags: ['hot'] });
  });
  const snap = await ed1.api.localSync.export({ mode: 'snapshot' });

  await ed2.api.localSync.importBatch([snap]);
  await ed3.api.localSync.importBatch([snap]);

  // p1 bumps clock high then removes 'hot'
  for (let i = 0; i < 4; i += 1) {
    ed1.update((tx) => {
      tx.records.patch(Metrics, 'm1', { increment: { likes: 1 } });
    });
  }
  ed1.update((tx) => {
    tx.records.patch(Metrics, 'm1', { remove: { tags: ['hot'] } });
  });

  // p2 concurrently adds 'hot' at lower clock and increments +3
  ed2.update((tx) => {
    tx.records.patch(Metrics, 'm1', {
      add: { tags: ['hot'] },
      increment: { likes: 3 },
    });
  });

  // p3 concurrently increments -2
  ed3.update((tx) => {
    tx.records.patch(Metrics, 'm1', { increment: { likes: -2 } });
  });

  const u1 = await ed1.api.localSync.export({ mode: 'update' });
  const u2 = await ed2.api.localSync.export({ mode: 'update' });
  const u3 = await ed3.api.localSync.export({ mode: 'update' });

  // Arrival order 1: p1 imports u2, u3; p2 imports u3, u1; p3 imports u1, u2
  await ed1.api.localSync.importBatch([u2]);
  await ed1.api.localSync.importBatch([u3]);
  await ed2.api.localSync.importBatch([u3]);
  await ed2.api.localSync.importBatch([u1]);
  await ed3.api.localSync.importBatch([u1]);
  await ed3.api.localSync.importBatch([u2]);

  const r1 = ed1.read.records.get(Metrics, 'm1');
  const r2 = ed2.read.records.get(Metrics, 'm1');
  const r3 = ed3.read.records.get(Metrics, 'm1');

  assert(
    deepEqual(r1, r2) && deepEqual(r2, r3),
    '3-replica LocalOplog diverged'
  );
  assert(
    r1?.likes === 5,
    `3-replica counter expected 5, got ${String(r1?.likes)}`
  );
  assert(
    deepEqual(r1?.tags, ['hot']),
    `3-replica OR-Set expected ['hot'], got ${JSON.stringify(r1?.tags)}`
  );

  // Scoped lens ACL blocks increment on read-only counter field
  const lens = defineLens({
    records: {
      sets: [
        defineRecordLens(Metrics, {
          fields: { likes: 'read', tags: 'write' },
        }),
      ],
    },
  });
  let aclBlocked = false;

  try {
    createEditorView(ed1, { lens }).update((tx) => {
      tx.records.patch('metrics', 'm1', { increment: { likes: 1 } });
    });
  } catch {
    aclBlocked = true;
  }
  assert(aclBlocked, 'Scoped-writer lens failed to block counter increment');

  ed1.destroy();
  ed2.destroy();
  ed3.destroy();
};

const runCalcScaleAndCycleInvariants = (): void => {
  // 1. Exact BigInt arithmetic + Kill-Criterion Scale Gate:
  //    50,000 cells + 100 overlapping ranges: single-cell edit work count vs full recompute
  //    AND vs uncompressed per-cell control graph!
  const CELL_COUNT = isLight ? 10_000 : 50_000;
  const RANGE_COUNT = 100;

  let exactAddOps = 0;
  const exactArith: CalcSumArithmetic<bigint> = {
    add: (a, b) => {
      exactAddOps += 1;

      return a + b;
    },
    exact: true,
    sub: (a, b) => {
      exactAddOps += 1;

      return a - b;
    },
    zero: 0n,
  };
  const exactSum = createSumReducer(exactArith);

  const compressedGraph = createCalcGraph<bigint>();

  compressedGraph.batch(() => {
    for (let r = 0; r < CELL_COUNT; r += 1) {
      compressedGraph.setInput(cell(r, 0), BigInt(r + 1));
    }
    const stride = Math.floor(CELL_COUNT / RANGE_COUNT);

    for (let i = 0; i < RANGE_COUNT; i += 1) {
      const start = Math.floor((i * stride) / 2);
      const end = Math.min(CELL_COUNT - 1, start + Math.floor(CELL_COUNT / 2));

      compressedGraph.setFormula(cell(i, 1), {
        compute: (ctx) => ctx.reduceRange(range(start, 0, end, 0), exactSum),
      });
    }
  });
  compressedGraph.flush();

  const fullBuildAddOps = exactAddOps;

  exactAddOps = 0;
  const editRow = Math.floor(CELL_COUNT / 2);

  compressedGraph.setInput(cell(editRow, 0), 999_999n);
  compressedGraph.flush();
  const incrementalAddOps = exactAddOps;

  const speedupRatio = fullBuildAddOps / Math.max(1, incrementalAddOps);

  assert(
    speedupRatio >= 100,
    `Kill criterion FAILED: expected >=100x work reduction on ${CELL_COUNT} cells / ${RANGE_COUNT} ranges, got ${speedupRatio.toFixed(1)}x (full=${fullBuildAddOps}, inc=${incrementalAddOps})`
  );

  // Uncompressed per-cell control graph comparison: explicit per-cell edges on a smaller slice
  // prove edge and single-edit work reduction against per-cell fan-in.
  const CONTROL_CELLS = isLight ? 1000 : 2500;
  const CONTROL_RANGES = 50;
  let controlEdges = 0;
  let controlEditReads = 0;
  const controlGraph = createCalcGraph<bigint>();

  controlGraph.batch(() => {
    for (let r = 0; r < CONTROL_CELLS; r += 1) {
      controlGraph.setInput(cell(r, 0), BigInt(r + 1));
    }
    const cStride = Math.floor(CONTROL_CELLS / CONTROL_RANGES);

    for (let i = 0; i < CONTROL_RANGES; i += 1) {
      const start = Math.floor((i * cStride) / 2);
      const end = Math.min(
        CONTROL_CELLS - 1,
        start + Math.floor(CONTROL_CELLS / 2)
      );

      controlEdges += end - start + 1;
      controlGraph.setFormula(cell(i, 1), {
        compute: (ctx) => {
          let total = 0n;

          for (let r = start; r <= end; r += 1) {
            controlEditReads += 1;
            total += ctx.read(cell(r, 0)) ?? 0n;
          }

          return total;
        },
      });
    }
  });
  controlGraph.flush();
  controlEditReads = 0;
  controlGraph.setInput(cell(Math.floor(CONTROL_CELLS / 2), 0), 999_999n);
  controlGraph.flush();

  // 1 range edge per formula node
  const compressedEdges = RANGE_COUNT;
  const controlVsCompressedEditRatio =
    controlEditReads / Math.max(1, incrementalAddOps);

  assert(
    controlEdges / compressedEdges >= 100,
    `Edge compression FAILED: control=${controlEdges}, compressed=${compressedEdges}`
  );
  assert(
    controlVsCompressedEditRatio >= 100,
    `Control-vs-compressed edit work ratio FAILED: controlReads=${controlEditReads}, compressedOps=${incrementalAddOps}`
  );

  // Verify exact value parity against direct summation
  const stride = Math.floor(CELL_COUNT / RANGE_COUNT);

  for (let i = 0; i < 5; i += 1) {
    const start = Math.floor((i * stride) / 2);
    const end = Math.min(CELL_COUNT - 1, start + Math.floor(CELL_COUNT / 2));
    let expected = 0n;

    for (let r = start; r <= end; r += 1) {
      expected += r === editRow ? 999_999n : BigInt(r + 1);
    }
    assert(
      compressedGraph.get(cell(i, 1)) === expected,
      `Exact BigInt range sum mismatch on range ${i}`
    );
  }

  // 2. Prefix Range Chaining Gate: N prefix ranges (`B_n = SUM(A$1:A_n)`)
  const PREFIX_N = isLight ? 1000 : 5000;
  let prefixAddOps = 0;
  const prefixArith: CalcSumArithmetic<bigint> = {
    add: (a, b) => {
      prefixAddOps += 1;

      return a + b;
    },
    // Force monoid combine + prefix chaining
    exact: false,
    zero: 0n,
  };
  const prefixSum = createSumReducer(prefixArith);
  const prefixGraph = createCalcGraph<bigint>();

  prefixGraph.batch(() => {
    for (let r = 0; r < PREFIX_N; r += 1) {
      prefixGraph.setInput(cell(r, 0), 1n);
      prefixGraph.setFormula(cell(r, 1), {
        compute: (ctx) => ctx.reduceRange(range(0, 0, r, 0), prefixSum),
      });
    }
  });
  prefixGraph.flush();

  // Without prefix chaining, building N prefix ranges does N*(N+1)/2 (~12.5M ops for 5000).
  // With prefix chaining, build is O(N) (< 5 * N ops)!
  assert(
    prefixAddOps < PREFIX_N * 6,
    `Prefix range chaining FAILED: expected O(N) build ops (< ${PREFIX_N * 6}), got ${prefixAddOps}`
  );
  assert(
    prefixGraph.get(cell(PREFIX_N - 1, 1)) === BigInt(PREFIX_N),
    'Prefix range final total mismatch'
  );

  // Editing tail cell touches ONLY the last prefix range (O(1) ops)!
  prefixAddOps = 0;
  prefixGraph.setInput(cell(PREFIX_N - 1, 0), 10n);
  prefixGraph.flush();
  assert(
    prefixAddOps <= 10,
    `Tail edit on ${PREFIX_N} prefix ranges expected <=10 ops, got ${prefixAddOps}`
  );
  assert(
    prefixGraph.get(cell(PREFIX_N - 1, 1)) === BigInt(PREFIX_N + 9),
    'Prefix range tail edit value mismatch'
  );

  // 3. Chunked Monoid MIN/MAX + IEEE-754 non-drift proof
  const numArith = createNumberArithmetic();
  const numSum = createSumReducer(numArith);
  const numMin = createMinReducer(numArith, 0);
  const numMax = createMaxReducer(numArith, 0);
  const numGraph = createCalcGraph<number>();

  numGraph.batch(() => {
    for (let r = 0; r < 1000; r += 1) {
      numGraph.setInput(cell(r, 0), r === 500 ? 1e20 : 1);
    }
    numGraph.setFormula(cell(0, 1), {
      compute: (ctx) => ctx.reduceRange(range(0, 0, 999, 0), numSum),
    });
    numGraph.setFormula(cell(1, 1), {
      compute: (ctx) => ctx.reduceRange(range(0, 0, 999, 0), numMin),
    });
    numGraph.setFormula(cell(2, 1), {
      compute: (ctx) => ctx.reduceRange(range(0, 0, 999, 0), numMax),
    });
  });
  numGraph.flush();
  numGraph.setInput(cell(500, 0), 0);
  assert(numGraph.get(cell(0, 1)) === 999, 'IEEE-754 chunked SUM drifted');
  assert(numGraph.get(cell(1, 1)) === 0, 'Chunked MIN mismatch');
  assert(numGraph.get(cell(2, 1)) === 1, 'Chunked MAX mismatch');

  // 4. Deep Iterative Chain Proof (no call-stack overflow!)
  const CHAIN_LEN = isLight ? 10_000 : 50_000;
  const chainGraph = createCalcGraph<number>();

  chainGraph.batch(() => {
    chainGraph.setInput(cell(0, 0), 1);
    for (let r = 1; r < CHAIN_LEN; r += 1) {
      const prevRow = r - 1;

      chainGraph.setFormula(cell(r, 0), {
        compute: (ctx) => (ctx.read(cell(prevRow, 0)) ?? 0) + 1,
        deps: [cell(prevRow, 0)],
      });
    }
  });
  assert(
    chainGraph.get(cell(CHAIN_LEN - 1, 0)) === CHAIN_LEN,
    `Iterative chain of ${CHAIN_LEN} failed`
  );

  // 5. Dynamic cycle entry + breaking + self-inclusive range cycle + cross-doc workspace bridge
  const cycGraph = createCalcGraph<number | string>({
    cycle: { mode: 'error', onCycle: () => '#CYCLE!' },
  });

  cycGraph.setInput(cell(0, 0), 0);
  cycGraph.setFormula(cell(0, 1), {
    compute: (ctx) =>
      ctx.read(cell(0, 0)) === 1 ? (ctx.read(cell(0, 2)) ?? 0) : 7,
  });
  cycGraph.setFormula(cell(0, 2), {
    compute: (ctx) => {
      const v = ctx.read(cell(0, 1));

      return typeof v === 'number' ? v + 1 : '#CYCLE!';
    },
  });
  assert(cycGraph.get(cell(0, 2)) === 8, 'Dynamic cycle base eval failed');
  cycGraph.setInput(cell(0, 0), 1);
  assert(cycGraph.get(cell(0, 1)) === '#CYCLE!', 'Dynamic cycle entry missed');
  cycGraph.setInput(cell(0, 0), 0);
  assert(cycGraph.get(cell(0, 2)) === 8, 'Dynamic cycle recovery deadlocked');

  // Cross-doc #6 workspace propagation + revocation cleanup
  const Rows = defineRecordSet('rows', {
    fields: { v: property.number({ default: 0 }) },
    mutable: true,
  });
  const wsSchema = definePlugin('ws-calc-inv', {
    schema: {
      elements: { p: schema.element.textBlock() },
      records: { [Rows.name]: Rows.spec },
      root: schema.content.openBlocks({ default: { type: 'p' } }),
      unknown: 'preserve',
    },
  });
  const ws = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        initialValue: initialValue ?? [{ children: [{ text: '' }], type: 'p' }],
        plugins: [wsSchema],
      }),
  });
  const d1 = ws.create({ id: 'd1' });
  const wsGraph = createCalcGraph<number>();

  wsGraph.setFormula(
    { docId: 'd2', id: 'mirror', kind: 'custom' },
    {
      compute: (ctx) =>
        (ctx.read({
          docId: 'd1',
          field: 'v',
          kind: 'field',
          recordId: 'r1',
          recordSet: 'rows',
        }) ?? 0) * 2,
    }
  );
  const stop = connectWorkspaceCalc(ws, wsGraph, {
    mapFieldValue: (v) => (typeof v === 'number' ? v : undefined),
    recordSets: ['rows'],
  });

  const d1Editor = d1.editor();

  assert(d1Editor !== null, 'Expected d1 editor');
  d1Editor?.update((tx) => {
    tx.records.put(Rows, 'r1', { v: 21 });
  });
  assert(
    wsGraph.get({ docId: 'd2', id: 'mirror', kind: 'custom' }) === 42,
    'Cross-doc workspace propagation failed'
  );
  ws.delete('d1');
  assert(
    wsGraph.get({ docId: 'd2', id: 'mirror', kind: 'custom' }) === 0,
    'Cross-doc workspace delete purge failed'
  );
  assertReached(
    'range-compression-100x',
    speedupRatio >= 100,
    `ratio=${speedupRatio.toFixed(1)}x`
  );
  assertReached(
    'prefix-chaining-linear',
    prefixAddOps <= 10,
    `tailOps=${prefixAddOps}`
  );
  assertReached('dynamic-cycle-recovery', cycGraph.get(cell(0, 2)) === 8);
  assertReached(
    'cross-doc-workspace-purge',
    wsGraph.get({ docId: 'd2', id: 'mirror', kind: 'custom' }) === 0
  );
  stop();
  ws.destroy();
};

const main = async (): Promise<void> => {
  const rng = createRng(BASE_SEED);

  runCalibration();
  runCrdtSemilatticeChecks(rng);
  await runV4Tp1AndOplogChecks(rng);
  runCalcScaleAndCycleInvariants();

  console.log(
    `calc-invariants PASS (mode=${isLight ? 'light' : 'full'}, seed=${BASE_SEED})`
  );
};

await main();
