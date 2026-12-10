import assert from 'node:assert/strict';

import { createCalcGraph } from '../src/calc/index';
import { pinIndexTarget } from '../src/core/index-engine';
import { profileCoreDuration } from '../src/core/profiling';
import { withoutCountingWork } from '../src/core/work';
import {
  createEditor,
  defineIndex,
  type EditorDocumentValue,
  type EditorKeyedIndex,
  type Element,
} from '../src/index';
import { createPaginationFrameCache } from '../src/pagination/frame-cache.internal';
import { computePageBreaks } from '../src/pagination/placement.internal';
import { computeIncrementalPageBreaks } from '../src/pagination/replay.internal';
import {
  DEFAULT_PAGE_SETTINGS,
  resolveSectionPageMetrics,
} from '../src/pagination/settings.internal';
import { buildPageLayoutSnapshot } from '../src/pagination/snapshot.internal';
import { createSearchController } from '../src/search/index';
import {
  createLocalOplog,
  memoryStorageAdapter,
} from '../src/sync/local/index';
import { createSyncServer, memoryStorage } from '../src/sync/server/index';
import {
  attachMemoryGovernor,
  attachTelemetry,
  createMemoryPressureGovernor,
  createTelemetrySink,
  exportTelemetryToOtel,
  MAX_TELEMETRY_CAPACITY,
  TelemetryOp,
  withTelemetry,
} from '../src/telemetry/index';
import { createS3FifoCache } from '../src/telemetry/s3-fifo.internal';
import {
  checkExistenceNonInterference,
  checkWorkBudget,
  existenceNonInterferenceOracle,
  measureTelemetryWork,
  replaySimulation,
  runSimulation,
  workBudgetOracle,
} from '../src/testing/sim/index';
import {
  createBlobStore,
  createBlobUrlCache,
} from '../src/workspace/blobs/index';
import { createWorkspace } from '../src/workspace/index';
import { openDocumentSkeleton } from '../src/workspace/skeleton/index';
import { createDocumentSkeletonView } from '../src/workspace/skeleton/skeleton-view';
import { assertCalibration, assertReached } from './oracle-assertions';

const light = process.argv.includes('--light');

const p = (text: string, id?: string): Element => ({
  ...(id ? { id } : {}),
  children: [{ text }],
  type: 'paragraph',
});

const docWith = (...blocks: Element[]): EditorDocumentValue => ({
  children: blocks,
});

const reached = {
  allPinnedTerminated: false,
  blobIdleEvicted: false,
  crossEditorMasked: false,
  existenceShrunk: false,
  otelExported: false,
  ringWrapped: false,
  s3FifoGhostHit: false,
  salsaCycleEvicted: false,
  skeletonViewportPinned: false,
  syncDepthOverflow: false,
  workBudgetShrunk: false,
  workspaceRetainedHonest: false,
};

// 1. Ring-Buffer TelemetrySink + Reference Oracle + Validation
const verifyRingBufferAndOtel = () => {
  for (const invalid of [
    0,
    -4,
    3,
    1.5,
    Number.NaN,
    MAX_TELEMETRY_CAPACITY + 1,
  ]) {
    assert.throws(
      () => createTelemetrySink({ capacity: invalid }),
      RangeError,
      `Expected RangeError for invalid capacity ${String(invalid)}`
    );
  }

  let tick = 100;
  const sink = createTelemetrySink({ capacity: 8, clock: () => (tick += 5) });
  const refLog: Array<{
    endMs: number;
    op: number;
    spanId: number;
    startMs: number;
    status: 'error' | 'ok';
    workCount: number;
  }> = [];
  const totalWrites = light ? 40 : 120;

  for (let i = 0; i < totalWrites; i += 1) {
    const startMs = i * 10;
    const endMs = startMs + (i % 7) + 1;
    const status = i % 5 === 0 ? 'error' : 'ok';
    const spanId = sink.recordSpan(
      TelemetryOp.CommitApply,
      startMs,
      endMs,
      status,
      i
    );

    refLog.push({
      endMs,
      op: TelemetryOp.CommitApply,
      spanId,
      startMs,
      status,
      workCount: i,
    });
  }

  assert.equal(sink.totalSpans, totalWrites);
  assert.equal(sink.droppedSpans, totalWrites - 8);
  reached.ringWrapped = sink.droppedSpans > 0;

  const snapFull = sink.snapshot();
  const expectedRetained = refLog.slice(-8);

  assert.equal(snapFull.retainedSpans, 8);
  assert.equal(snapFull.spans.length, 8);
  for (let i = 0; i < 8; i += 1) {
    assert.equal(snapFull.spans[i].spanId, expectedRetained[i].spanId);
    assert.equal(snapFull.spans[i].status, expectedRetained[i].status);
    assert.equal(snapFull.spans[i].workCount, expectedRetained[i].workCount);
    assert.equal(snapFull.spans[i].domain, 'commit');
    assert.equal(snapFull.spans[i].opName, 'commit.apply');
  }

  // Independent multi-cursor reads never steal spans from each other.
  const midCursor = expectedRetained[3].spanId;
  const readerA = sink.snapshot({ sinceSpanId: midCursor });
  const readerB = sink.snapshot({ sinceSpanId: midCursor });

  assert.equal(readerA.spans.length, 4);
  assert.equal(readerB.spans.length, 4);
  assert.equal(readerA.spans[0].spanId, expectedRetained[4].spanId);

  // reset() preserves monotonic spanIds so old cursors never alias new spans.
  const prevLastId = snapFull.lastSpanId;

  sink.reset();
  assert.equal(sink.totalSpans, 0);
  assert.equal(sink.droppedSpans, 0);
  const postResetId = sink.recordSpan(TelemetryOp.CalcFlush, 1, 3, 'ok', 2);

  assert.ok(
    postResetId > prevLastId,
    'spanId must stay strictly monotonic across reset()'
  );
  assert.equal(sink.snapshot().spans[0].detail, undefined);
  assert.equal('detail' in sink.snapshot().spans[0], false);

  // Lazy OTel adapter exports cleanly and isolates throwing tracers.
  const otelSpans: Array<{
    attributes?: Readonly<Record<string, boolean | number | string>>;
    endTime?: number;
    name: string;
    startTime?: number;
    statusCode?: number;
  }> = [];

  sink.recordSpan(TelemetryOp.SyncSettle, 10, 25, 'error', 7, postResetId);
  withTelemetry(sink, () =>
    profileCoreDuration('profile-detail-probe', () => 42)
  );
  const detailSpan = sink
    .snapshot()
    .spans.find((s) => s.op === TelemetryOp.CoreProfile);

  assert.equal(detailSpan?.detail, 'profile-detail-probe');
  const exported = exportTelemetryToOtel(
    sink,
    {
      startSpan: (name, opts) => {
        const rec: (typeof otelSpans)[number] = {
          attributes: opts?.attributes,
          name,
          startTime: opts?.startTime,
        };

        otelSpans.push(rec);

        return {
          end: (endTime) => {
            rec.endTime = endTime;
          },
          setStatus: (s) => {
            rec.statusCode = s.code;
          },
        };
      },
    },
    { namePrefix: 'plite', timeOriginMs: 1_000_000 }
  );

  assert.equal(exported.exported, 3);
  assert.equal(otelSpans[0].name, 'plite.calc.flush');
  assert.equal(otelSpans[0].startTime, 1_000_001);
  assert.equal(otelSpans[0].endTime, 1_000_003);
  assert.equal(otelSpans[0].statusCode, 1);
  assert.equal(otelSpans[1].name, 'plite.sync.settle');
  assert.equal(otelSpans[1].statusCode, 2);
  assert.equal(otelSpans[1].attributes?.['editor.parent_span_id'], postResetId);
  reached.otelExported = true;

  // Second cursor export sends 0 duplicate spans.
  const secondExport = exportTelemetryToOtel(
    sink,
    {
      startSpan: () => {
        throw new Error('should not be called when cursor is up to date');
      },
    },
    { sinceSpanId: exported.lastSpanId }
  );

  assert.equal(secondExport.exported, 0);

  // Throwing tracer is isolated without throwing to caller.
  const isolated = exportTelemetryToOtel(sink, {
    startSpan: () => {
      throw new Error('collector down');
    },
  });

  assert.equal(isolated.exported, 0);

  // withTelemetry rejects async/thenable callbacks.
  assert.throws(
    () => withTelemetry(sink, () => Promise.resolve(1)),
    TypeError,
    'withTelemetry must reject thenables'
  );

  // attachTelemetry rejects unsupported host objects.
  assert.throws(() => attachTelemetry({}, sink), TypeError);
  assert.throws(
    () =>
      attachMemoryGovernor(
        {},
        createMemoryPressureGovernor({ maxBytes: 1024 })
      ),
    TypeError
  );
};

// 2. Host Scope Masking, MeasuredSequence Counters, Deep Nesting, Subsystems
const verifyHostScopingAndSubsystems = async () => {
  const sinkA = createTelemetrySink({ capacity: 1024 });
  const sinkB = createTelemetrySink({ capacity: 1024 });
  const editorA = createEditor({ initialValue: docWith(p('hello', 'a1')) });
  const editorB = createEditor({ initialValue: docWith(p('world', 'b1')) });

  const detachA1 = attachTelemetry(editorA, sinkA);

  // Headline measured-sequence counters (allocatedNodes, copiedSlots, walkedSlots) MUST fire.
  editorA.update((tx) => {
    tx.text.insert(' world', { at: { offset: 5, path: [0, 0] } });
  });

  const workAfterA = sinkA.readWork();

  assert.ok(
    workAfterA.allocatedNodes > 0 && workAfterA.copiedSlots > 0,
    `Expected non-zero measured-sequence counters, got ${JSON.stringify(workAfterA)}`
  );
  assert.ok(
    sinkA.snapshot().spans.some((s) => s.op === TelemetryOp.CommitTransaction),
    'Expected CommitTransaction span on attached editor'
  );

  // Cross-editor listener masking: editorA's listener updates UNATTACHED editorB.
  // editorB's work must NOT leak into sinkA.
  const sinkBaseline = createTelemetrySink({ capacity: 512 });

  const detachBTemp = attachTelemetry(editorB, sinkBaseline);

  editorB.update((tx) => {
    tx.text.insert('!', { at: { offset: 5, path: [0, 0] } });
  });
  const singleEditorBAlloc = sinkBaseline.readWork().allocatedNodes;

  assert.ok(singleEditorBAlloc > 0);
  detachBTemp();

  // Now editorB is unattached. Update editorB synchronously inside editorA's commit listener.
  let bTriggered = false;
  const unsubListener = editorA.subscribeCommit(() => {
    if (bTriggered) return;
    bTriggered = true;
    editorB.update((tx) => {
      for (let i = 0; i < 8; i += 1) {
        tx.nodes.insert(p(`extra-${i}`), { at: [1] });
      }
    });
  });

  const beforeCross = sinkA.readWork();

  editorA.update((tx) => {
    tx.text.insert('!', { at: { offset: 11, path: [0, 0] } });
  });
  unsubListener();
  const afterCross = sinkA.readWork();

  assert.ok(bTriggered);
  // Compare against a clean single insertText on editorA alone.
  const beforeSolo = sinkA.readWork();

  editorA.update((tx) => {
    tx.text.insert('?', { at: { offset: 12, path: [0, 0] } });
  });
  const afterSolo = sinkA.readWork();

  const crossDelta = afterCross.allocatedNodes - beforeCross.allocatedNodes;
  const soloDelta = afterSolo.allocatedNodes - beforeSolo.allocatedNodes;

  assert.ok(
    Math.abs(crossDelta - soloDelta) <= 4,
    `Unattached editorB leaked work into sinkA: crossDelta=${crossDelta}, soloDelta=${soloDelta}`
  );
  reached.crossEditorMasked = true;

  // withoutCountingWork must also suppress activeSink counting.
  const beforeSuppressed = sinkA.readWork().allocatedNodes;

  withTelemetry(sinkA, () => {
    withoutCountingWork(() => {
      editorA.update((tx) => {
        tx.text.insert('x', { at: { offset: 0, path: [0, 0] } });
      });
    });
  });
  assert.equal(sinkA.readWork().allocatedNodes, beforeSuppressed);

  // Identity-guarded disposer: replacing sinkA with sinkB then calling detachA1 must NOT detach sinkB.
  const detachA2 = attachTelemetry(editorA, sinkB);

  detachA1();
  const beforeBCheck = sinkB.totalSpans;

  editorA.update((tx) => {
    tx.text.insert('z', { at: { offset: 0, path: [0, 0] } });
  });
  assert.ok(
    sinkB.totalSpans > beforeBCheck,
    'Stale disposer wrongly detached replacement sink'
  );
  detachA2();

  // Deep synchronous nesting (> 64 depth) unwinds cleanly without stack corruption.
  const deepSink = createTelemetrySink({ capacity: 256 });
  const deepIndex: EditorKeyedIndex<number, number> = defineIndex(
    'deep-nested-index',
    {
      compute: (ctx, key: number): number =>
        key <= 0 ? 1 : ctx.index(deepIndex, key - 1) + 1,
      keyed: true,
    }
  );
  const deepEditor = createEditor({ initialValue: docWith(p('deep')) });
  const detachDeep = attachTelemetry(deepEditor, deepSink);

  assert.equal(deepEditor.read.index(deepIndex, 70), 71);
  // Subsequent shallow read must still have parentSpanId === 0 at root.
  const beforeShallow = deepSink.snapshot().lastSpanId;

  deepEditor.read.index(deepIndex, 0);
  const shallowSpans = deepSink.snapshot({ sinceSpanId: beforeShallow }).spans;

  assert.ok(shallowSpans.length >= 1);
  assert.equal(shallowSpans.at(-1).parentSpanId, 0);
  reached.syncDepthOverflow = true;
  detachDeep();

  // All subsystem spans & counters:
  // (a) #2 Salsa early cutoff
  const subSink = createTelemetrySink({ capacity: 1024 });
  const wordCountIndex = defineIndex('block-count', {
    compute: (ctx): number => ctx.nodes.byType('paragraph').length,
  });
  const subEditor = createEditor({ initialValue: docWith(p('alpha')) });

  attachTelemetry(subEditor, subSink);
  assert.equal(subEditor.read.index(wordCountIndex), 1);
  subEditor.update((tx) => {
    tx.text.insert(' beta', { at: { offset: 5, path: [0, 0] } });
  });
  assert.equal(subEditor.read.index(wordCountIndex), 1);
  assert.ok(subSink.readWorkCounter('salsaReads') >= 2);
  assert.ok(subSink.readWorkCounter('salsaRecomputes') >= 2);
  assert.ok(subSink.readWorkCounter('salsaEarlyCutoffs') >= 1);

  // (b) #29 Calc graph flush + cycle
  const calc = createCalcGraph<number>();

  attachTelemetry(calc, subSink);
  calc.setInput({ col: 0, kind: 'cell', row: 0, sheet: 's' }, 10);
  calc.setFormula(
    { col: 1, kind: 'cell', row: 0, sheet: 's' },
    {
      compute: (ctx) =>
        (ctx.read({ col: 0, kind: 'cell', row: 0, sheet: 's' }) ?? 0) * 2,
    }
  );
  calc.flush();
  assert.ok(subSink.readWorkCounter('calcEvaluations') >= 1);
  assert.ok(
    subSink.snapshot().spans.some((s) => s.op === TelemetryOp.CalcFlush)
  );

  // (c) #17 Pagination slicer + S3-FIFO frame cache
  const pageMetrics = resolveSectionPageMetrics(DEFAULT_PAGE_SETTINGS, 0, 24);
  const items = Array.from({ length: 10 }, (_, idx) => ({
    height: 120,
    key: `b-${idx}`,
    marginBottom: 8,
    marginTop: 8,
  }));

  withTelemetry(subSink, () => {
    const state = computePageBreaks(items, pageMetrics, DEFAULT_PAGE_SETTINGS);

    computeIncrementalPageBreaks(
      state,
      items,
      [2],
      pageMetrics,
      DEFAULT_PAGE_SETTINGS
    );
    buildPageLayoutSnapshot(1, DEFAULT_PAGE_SETTINGS);

    const frameCache = createPaginationFrameCache({
      maxBytes: 4096,
      maxEntries: 32,
    });
    const fKey = { blockHash: 'h1', contentWidthPx: 600, styleHash: 's1' };

    assert.equal(frameCache.get(fKey), undefined);
    frameCache.set(fKey, {
      flowFlags: 0,
      marginBottom: 4,
      marginTop: 4,
      naturalHeight: 40,
    });
    assert.ok(frameCache.get(fKey) !== undefined);
  });
  assert.ok(subSink.readWorkCounter('paginationBlocksSliced') >= 10);
  assert.ok(subSink.readWorkCounter('paginationCacheMisses') >= 1);
  assert.ok(subSink.readWorkCounter('paginationCacheHits') >= 1);

  // (d) #33 Search
  const search = createSearchController(subEditor);

  attachTelemetry(search, subSink);
  search.search('alpha');
  assert.ok(subSink.readWorkCounter('searchBlocksScanned') >= 1);
  assert.ok(subSink.readWorkCounter('searchMatchesFound') >= 1);
  assert.ok(
    subSink.snapshot().spans.some((s) => s.op === TelemetryOp.SearchQuery)
  );
  search.destroy();

  // (e) Sync / Outbox & LocalOplog
  const syncStorage = memoryStorage();
  const server = createSyncServer({
    editor: () => createEditor({ initialValue: docWith(p('init')) }),
    storage: syncStorage,
  });

  attachTelemetry(server, subSink);
  const syncReceipt = await server.update(
    'room-1',
    { access: 'edit', actor: 'actor-1', decide: true },
    (tx) => {
      tx.text.insert('!', { at: { offset: 4, path: [0, 0] } });
    }
  );

  assert.equal(
    syncReceipt?.status,
    'accepted',
    `Expected accepted receipt, got ${JSON.stringify(syncReceipt)}`
  );
  await server.claimOutbox('room-1', {
    consumer: 'c1',
    leaseMs: 5000,
    limit: 10,
  });
  assert.ok(subSink.readWorkCounter('syncEntriesSettled') >= 1);
  assert.ok(
    subSink.snapshot().spans.some((s) => s.op === TelemetryOp.SyncSettle)
  );
  assert.ok(
    subSink.snapshot().spans.some((s) => s.op === TelemetryOp.OutboxClaim)
  );

  const oplogStorage = memoryStorageAdapter();
  const oplog = createLocalOplog({
    actorId: 'a1',
    docId: 'doc-1',
    initialDocument: docWith(p('oplog')),
    storage: oplogStorage,
  });

  attachTelemetry(oplog, subSink);
  await oplog.flush();
  await oplog.export({ mode: 'snapshot' });
  assert.ok(
    subSink.snapshot().spans.some((s) => s.op === TelemetryOp.SyncOplogExport)
  );
  oplog.destroy();
};

// 3. S3-FIFO Scan Resistance + Tiered MemoryPressureGovernor + Subsystem Pools
const verifyS3FifoAndMemoryGovernor = async () => {
  // 3a. Byte-weighted S3-FIFO scan resistance, ghost hits, oversized handling, all-pinned termination.
  const pinnedKeys = new Set<string>();
  const s3 = createS3FifoCache<string>({
    canEvict: (key) => !pinnedKeys.has(key),
    maxBytes: 1000,
    maxGhostEntries: 128,
    sizeOf: (v) => v.length,
    // S = 200B, M = 800B
    smallRatio: 0.2,
  });

  // Oversized > maxBytes must NOT displace existing entries.
  assert.equal(s3.set('hot-0', 'a'.repeat(50)), true);
  // Touch once so freq = 1 promotes hot-0 into M.
  assert.equal(s3.get('hot-0'), 'a'.repeat(50));
  assert.equal(s3.set('too-big', 'x'.repeat(1200)), false);
  assert.ok(s3.has('hot-0'), 'Oversized entry > maxBytes must not wipe cache');

  // Oversized > smallMaxBytes (200B) but <= maxBytes admits directly to M.
  assert.equal(s3.set('med-1', 'm'.repeat(250)), true);
  assert.ok(s3.has('med-1'), 'Entry > smallMaxBytes must admit directly to M');

  // Seed hot working set (6 items * 100B = 600B) and touch each twice to promote into M.
  for (let i = 0; i < 6; i += 1) {
    s3.set(`work-${i}`, 'w'.repeat(100));
    s3.get(`work-${i}`);
  }
  // One-hit scan stream of 50 items * 80B = 4000B (4x total cache size).
  for (let i = 0; i < 50; i += 1) {
    s3.set(`scan-${i}`, 's'.repeat(80));
  }
  // Majority of hot working set survives the scan stream (S3-FIFO scan resistance!).
  let hotSurvivors = 0;

  for (let i = 0; i < 6; i += 1) {
    if (s3.has(`work-${i}`)) hotSurvivors += 1;
  }
  assert.ok(
    hotSurvivors >= 4,
    `Expected S3-FIFO scan resistance (>=4/6 hot survivors), got ${hotSurvivors}/6`
  );

  // Ghost hit test: insert one-hit item, push it out of S into G, re-insert and verify ghostHits increments.
  const ghostBefore = s3.stats().ghostHits;

  s3.set('ghost-probe', 'g'.repeat(50));
  for (let i = 0; i < 8; i += 1) {
    s3.set(`evict-push-${i}`, 'p'.repeat(50));
  }
  assert.equal(s3.has('ghost-probe'), false);
  s3.set('ghost-probe', 'g'.repeat(50));
  assert.ok(
    s3.stats().ghostHits > ghostBefore,
    'Expected ghost hit on re-insert'
  );
  reached.s3FifoGhostHit = true;

  // Exact S3-FIFO boundary checks: ghost cap, exact smallMaxBytes admission to S,
  // exact mainMaxBytes retention without over-eviction, and multi-item budget eviction.
  const exactS3 = createS3FifoCache<string>({
    maxBytes: 100,
    maxGhostEntries: 2,
    sizeOf: (v) => v.length,
    smallRatio: 0.2,
  });

  // 20B === smallMaxBytes must admit to S (not M).
  exactS3.set('eq-s', 'a'.repeat(20));
  assert.equal(exactS3.stats().smallBytes, 20);
  assert.equal(exactS3.stats().mainBytes, 0);
  // Fill past maxBytes (100B) to push 3 distinct items out of S into ghost (maxGhostEntries = 2).
  exactS3.set('g1', 'b'.repeat(20));
  exactS3.set('g2', 'c'.repeat(20));
  exactS3.set('g3', 'd'.repeat(20));
  exactS3.set('g4', 'e'.repeat(20));
  exactS3.set('g5', 'f'.repeat(20));
  exactS3.set('g6', 'g'.repeat(20));
  exactS3.set('g7', 'h'.repeat(20));
  assert.equal(exactS3.stats().ghostSize, 2);
  // Fill M to exact mainMaxBytes (80B) via direct > smallMaxBytes admits (40B + 40B = 80B) -> neither evicted.
  exactS3.clear();
  exactS3.set('m1', 'm'.repeat(40));
  exactS3.set('m2', 'n'.repeat(40));
  assert.equal(exactS3.stats().mainBytes, 80);
  assert.ok(exactS3.has('m1') && exactS3.has('m2'));
  // Inserting a 90B item must evict BOTH m1 and m2 in a single budget enforcement pass.
  exactS3.set('big', 'z'.repeat(90));
  assert.equal(exactS3.totalBytes, 90);
  assert.ok(exactS3.has('big') && !exactS3.has('m1') && !exactS3.has('m2'));

  // All-pinned termination: pin every entry and ensure evictBytes terminates cleanly returning 0.
  const pinnedCache = createS3FifoCache<string>({
    canEvict: () => false,
    maxBytes: 200,
    sizeOf: (v) => v.length,
  });

  pinnedCache.set('p1', 'a'.repeat(100));
  pinnedCache.set('p2', 'b'.repeat(100));
  assert.equal(pinnedCache.evictBytes(500), 0);
  assert.equal(pinnedCache.size, 2);
  // delete() and clear() MUST ignore canEvict!
  assert.equal(pinnedCache.delete('p1'), true);
  assert.equal(pinnedCache.has('p1'), false);
  pinnedCache.clear();
  assert.equal(pinnedCache.size, 0);

  // Invalid governor thresholds throw RangeError.
  assert.throws(
    () =>
      createMemoryPressureGovernor({
        maxBytes: 1000,
        pressureThresholds: { critical: 0.9, fair: 0, serious: 0.7 },
      }),
    RangeError
  );

  // 3b. Tiered MemoryPressureGovernor: tier ordering, re-entrancy guard, external pressure, all-pinned critical.
  const govSink = createTelemetrySink({ capacity: 256 });
  const gov = createMemoryPressureGovernor({
    maxBytes: 1000,
    telemetry: govSink,
  });
  const evictionOrder: string[] = [];
  const evictionReasons: string[] = [];
  let tier0Bytes = 400;
  let tier1Bytes = 400;
  let tier2Bytes = 400;

  gov.registerPool({
    evictBytes: (target, ctx) => {
      evictionReasons.push(ctx.reason);
      // Test re-entrancy guard: nested reclaim must return 0 safely.
      assert.equal(gov.reclaim(100), 0);
      const freed = Math.min(tier0Bytes, target);

      tier0Bytes -= freed;
      if (freed > 0) evictionOrder.push('t0');

      return freed;
    },
    id: 'test-t0',
    tier: 0,
    usedBytes: () => tier0Bytes,
  });
  gov.registerPool({
    evictBytes: (target) => {
      const freed = Math.min(tier1Bytes, target);

      tier1Bytes -= freed;
      if (freed > 0) evictionOrder.push('t1');

      return freed;
    },
    id: 'test-t1',
    tier: 1,
    usedBytes: () => tier1Bytes,
  });
  gov.registerPool({
    evictBytes: (target) => {
      const freed = Math.min(tier2Bytes, target);

      tier2Bytes -= freed;
      if (freed > 0) evictionOrder.push('t2');

      return freed;
    },
    id: 'test-t2',
    pinnedBytes: () => 200,
    tier: 2,
    usedBytes: () => tier2Bytes,
  });

  // Reclaim 900 bytes -> must evict t0 (400), then t1 (400), then 100 of t2 (leaving 300).
  const freed = gov.reclaim(900);

  assert.equal(freed, 900);
  assert.deepEqual(evictionOrder, ['t0', 't1', 't2']);
  assert.equal(evictionReasons[0], 'manual');
  assert.ok(govSink.readWorkCounter('memoryEvictions') >= 1);
  assert.ok(govSink.readWorkCounter('memoryEvictedBytes') >= 900);

  // Two sequential markDirty() microtasks both fire budget-reason auto-reclaim.
  tier0Bytes = 800;
  gov.markDirty();
  await Promise.resolve();
  assert.ok(tier0Bytes < 800, 'First markDirty microtask must reclaim');
  assert.equal(evictionReasons.at(-1), 'budget');
  tier0Bytes = 800;
  gov.markDirty();
  await Promise.resolve();
  assert.ok(tier0Bytes < 800, 'Second markDirty microtask must reclaim again');

  // External pressure escalation triggers safe reclaim & critical state.
  gov.setExternalPressure('critical');
  assert.equal(gov.pressure, 'critical');

  // All-pinned governor terminates returning 0 and stays critical.
  const pinnedGov = createMemoryPressureGovernor({ maxBytes: 100 });

  pinnedGov.registerPool({
    evictBytes: () => 0,
    id: 'all-pinned',
    pinnedBytes: () => 500,
    tier: 2,
    usedBytes: () => 500,
  });
  assert.equal(pinnedGov.reclaim(500), 0);
  assert.equal(pinnedGov.pressure, 'critical');
  reached.allPinnedTerminated = true;

  // Duplicate pool ID throws.
  assert.throws(
    () =>
      pinnedGov.registerPool({
        evictBytes: () => 0,
        id: 'all-pinned',
        tier: 0,
        usedBytes: () => 0,
      }),
    /already has a registered pool/
  );

  // 3c. #2 Salsa atomic cycle-group eviction under MemoryPressureGovernor.
  let computeCount = 0;
  const cycA: ReturnType<typeof defineIndex<number, string>> = defineIndex(
    'cyc-a',
    {
      compute: (ctx, key: string): number => {
        computeCount += 1;
        const other = ctx.index(cycB, key);

        return other + 1;
      },
      keyed: true,
      onCycle: () => 0,
    }
  );
  const cycB: ReturnType<typeof defineIndex<number, string>> = defineIndex(
    'cyc-b',
    {
      compute: (ctx, key: string): number => {
        computeCount += 1;
        const other = ctx.index(cycA, key);

        return other;
      },
      keyed: true,
      onCycle: () => 0,
    }
  );
  const salsaEditor = createEditor({ initialValue: docWith(p('salsa')) });
  const salsaGov = createMemoryPressureGovernor({ maxBytes: 512 });

  attachMemoryGovernor(salsaEditor, salsaGov);
  salsaEditor.read.index(cycA, 'k1');
  salsaEditor.read.index(cycA, 'k2');
  // Subscribe to k1 so k1's cycle group is pinned and MUST NOT evict.
  const unsubK1 = pinIndexTarget(salsaEditor, cycA, 'k1', () => {});
  const snapBeforeEvict = salsaGov.snapshot();

  assert.ok(
    snapBeforeEvict.pinnedBytes > 0,
    'Subscribed cycle group must report pinnedBytes'
  );
  assert.ok(
    snapBeforeEvict.evictableBytes > 0,
    'Unsubscribed cycle group k2 must be evictable'
  );

  const salsaFreed = salsaGov.reclaim(1_000_000);

  assert.ok(
    salsaFreed > 0,
    'Expected unsubscribed cycle group k2 to evict atomically'
  );
  const countBeforeRecheck = computeCount;

  // k1 must still be cached (0 recomputes).
  salsaEditor.read.index(cycA, 'k1');
  assert.equal(
    computeCount,
    countBeforeRecheck,
    'Subscribed cycle group k1 must not be evicted'
  );
  // k2 must recompute both cycle members cleanly (atomic eviction).
  salsaEditor.read.index(cycA, 'k2');
  assert.ok(
    computeCount > countBeforeRecheck,
    'Evicted cycle group k2 must recompute cleanly'
  );
  reached.salsaCycleEvicted = true;
  unsubK1();

  // 3d. #6 Workspace honest evictedDocument accounting + dirty/retained pin protection.
  const memWs = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue: initialValue ?? docWith(p('doc')) }),
    maxOpenDocs: 10,
  });
  const wsGov = createMemoryPressureGovernor({ maxBytes: 4096 });
  const detachWsGov = attachMemoryGovernor(memWs, wsGov);
  const h1 = memWs.create({ id: 'doc-1', initialValue: docWith(p('doc1')) });
  const h2 = memWs.create({ id: 'doc-2', initialValue: docWith(p('doc2')) });

  h1.editor()?.update((tx) => {
    tx.text.insert('x'.repeat(2000), { at: { offset: 0, path: [0, 0] } });
  });
  // Retain h1 so it cannot be evicted; h2 is clean and unretained.
  const releaseH1 = h1.retain();
  const wsSnapBefore = wsGov.snapshot();

  assert.ok(wsSnapBefore.pinnedBytes > 0);
  const wsFreed = wsGov.reclaim(100_000);

  // h1 must stay ready (retained); h2 evicted its editor overhead while honestly retaining its JSON in pinnedBytes!
  assert.equal(h1.status(), 'ready');
  assert.equal(h2.status(), 'idle');
  assert.ok(wsFreed > 0);
  const wsSnapAfter = wsGov.snapshot();

  assert.ok(
    wsSnapAfter.pinnedBytes > 0,
    'Memory-only workspace must honestly count retained evictedDocument JSON in pinnedBytes'
  );
  reached.workspaceRetainedHonest = true;
  releaseH1();
  detachWsGov();
  memWs.destroy();

  // 3e. #11 BlobUrlCache: default immediate revoke + opt-in idleMaxBytes S3-FIFO pool.
  const blobStore = createBlobStore({ storage: memoryStorageAdapter() });
  const blobBytes = new TextEncoder().encode('hello blob payload');
  const blobMeta = await blobStore.put(blobBytes);
  const revoked: string[] = [];
  let urlSeq = 0;
  const mockUrlApi = {
    createObjectURL: () => {
      urlSeq += 1;

      return `blob:mock-${urlSeq}`;
    },
    revokeObjectURL: (u: string) => {
      revoked.push(u);
    },
  };

  // Default (idleMaxBytes = 0) revokes immediately on last release.
  const defaultCache = createBlobUrlCache(blobStore, { urlApi: mockUrlApi });
  const defHandle = await defaultCache.acquire(blobMeta.uri);

  assert.ok(defHandle);
  defHandle.release();
  assert.equal(
    revoked.length,
    1,
    'Default BlobUrlCache must revoke immediately at zero refs'
  );
  defaultCache.dispose();

  // Opt-in idleMaxBytes retains zero-ref URL and lets governor reclaim it while active refs stay pinned.
  revoked.length = 0;
  const idleCache = createBlobUrlCache(blobStore, {
    idleMaxBytes: 4096,
    urlApi: mockUrlApi,
  });
  const blobGov = createMemoryPressureGovernor({ maxBytes: 4096 });

  attachMemoryGovernor(idleCache, blobGov);
  const hActive = await idleCache.acquire(blobMeta.uri);

  assert.ok(hActive);
  // Active ref is pinned -> governor reclaim MUST NOT revoke it!
  assert.equal(blobGov.reclaim(4096), 0);
  assert.equal(revoked.length, 0);
  assert.ok(blobGov.snapshot().pinnedBytes >= blobBytes.byteLength);
  // Release -> moves to idle pool (not yet revoked).
  hActive.release();
  assert.equal(revoked.length, 0);
  // Governor reclaim now revokes idle URL!
  const blobFreed = blobGov.reclaim(4096);

  assert.ok(blobFreed >= blobBytes.byteLength);
  assert.equal(revoked.length, 1);
  reached.blobIdleEvicted = true;
  idleCache.dispose();

  // 3f. #27 DocumentSkeletonView viewport pinning & unregister on close.
  const skelBlocks = Array.from({ length: 10 }, (_, idx) => ({
    hash: `hash-${idx}`,
    heightHint: 100,
    id: `blk-${idx}`,
    type: 'paragraph',
  }));
  const skelView = createDocumentSkeletonView({
    docId: 'doc-skel',
    initialSkeleton: {
      blockCount: 10,
      blocks: skelBlocks,
      schema: { hash: 's1', version: 1 },
      start: 0,
      viewRevision: 1,
    },
    primarySource: {
      hydrateBlocks: (_docId, query) => {
        const start = query.range?.start ?? 0;
        const end = query.range?.end ?? 10;
        const out = [];

        for (let i = start; i < end; i += 1) {
          out.push({
            byteLength: 500,
            hash: `hash-${i}`,
            id: `blk-${i}`,
            node: p(`block-${i}`, `blk-${i}`),
          });
        }

        return Promise.resolve({
          blocks: out,
          missingIds: [],
          unchangedIds: [],
          viewRevision: 1,
        });
      },
      getDocumentSkeleton: () => Promise.resolve(null),
    },
  });
  const skelGov = createMemoryPressureGovernor({ maxBytes: 10_000 });

  attachMemoryGovernor(skelView, skelGov);
  // Hydrate blocks 0..9 first, then pin viewport to blocks 0..1 (startY=0, endY=150, overscan=0).
  await skelView.blocks({ range: { end: 10, start: 0 } });
  await skelView.hydrateViewport(0, 150, { overscanBlocks: 0 });
  const skelFreed = skelGov.reclaim(100_000);

  assert.ok(skelFreed > 0, 'Expected off-viewport skeleton blocks to evict');
  assert.ok(
    skelView.getCachedBlock('blk-0') !== null,
    'Active viewport block blk-0 must stay pinned'
  );
  assert.equal(
    skelView.getCachedBlock('blk-9'),
    null,
    'Off-viewport block blk-9 should be evicted'
  );
  reached.skeletonViewportPinned = true;
  skelView.close();
  assert.equal(
    skelGov.snapshot().pools.length,
    0,
    'Closing skeleton view must unregister pool'
  );

  // 3g. #33 SearchController preserves active byRoot while reclaiming disposable mergedMatches.
  const searchEditor = createEditor({
    initialValue: docWith(p('needle one needle two')),
  });
  const searchCtrl = createSearchController(searchEditor);
  const searchGov = createMemoryPressureGovernor({ maxBytes: 1024 });

  attachMemoryGovernor(searchCtrl, searchGov);
  searchCtrl.search('needle');
  // Populates mergedMatches cache.
  assert.equal(searchCtrl.matches().length, 2);
  const searchSnapBefore = searchGov.snapshot();

  assert.ok(
    searchSnapBefore.pinnedBytes > 0,
    'Active byRoot must be reported in pinnedBytes'
  );
  assert.ok(
    searchSnapBefore.evictableBytes > 0,
    'mergedMatches must be evictable'
  );
  assert.ok(searchGov.reclaim(10_000) > 0);
  // Active search navigation & matches remain 100% intact!
  assert.equal(searchCtrl.matches().length, 2);
  searchCtrl.destroy();
  assert.equal(searchGov.snapshot().pools.length, 0);
};

// 4. #35 Sim Existence-Oracle & Work-Count Budget Oracles + ddmin Shrinking
const verifySimOraclesAndShrinking = async () => {
  // 4a. Total non-throwing observation encoding & tricky canary detection.
  assert.equal(
    checkExistenceNonInterference({
      absent: {},
      present: { secretKey: undefined },
    }).ok,
    false,
    '{ secretKey: undefined } must NOT equal {}'
  );
  assert.equal(
    checkExistenceNonInterference({
      absent: 0,
      present: -0,
    }).ok,
    false,
    '-0 must NOT equal 0'
  );
  assert.equal(
    checkExistenceNonInterference({
      absent: undefined,
      present: new Error('Forbidden'),
    }).ok,
    false,
    'Error vs undefined must return structured non-throwing failure'
  );
  assert.equal(
    checkExistenceNonInterference({
      absent: new Uint8Array([1, 2, 3]),
      present: new Uint8Array([1, 2, 4]),
    }).ok,
    false,
    'Uint8Array byte difference must be detected'
  );

  // Split text-leaf canary + quote-bearing canary + NO secret echo in reason!
  const secretToken = 'TOP"SECRET\\42';
  const canaryRes = checkExistenceNonInterference({
    absent: [
      { children: [{ text: 'TOP"' }, { bold: true, text: 'SECRET\\42' }] },
    ],
    canaries: [secretToken],
    present: [
      { children: [{ text: 'TOP"' }, { bold: true, text: 'SECRET\\42' }] },
    ],
  });

  assert.equal(canaryRes.ok, false);
  assert.equal(canaryRes.canaryIndex, 0);
  assert.ok(
    !canaryRes.reason?.includes(secretToken),
    'Canary failure reason must NEVER echo the secret canary text'
  );

  // Circular objects never throw.
  const cyc1: Record<string, unknown> = { a: 1 };
  const cyc2: Record<string, unknown> = { a: 1 };

  cyc1.self = cyc1;
  cyc2.self = cyc2;
  assert.equal(
    checkExistenceNonInterference({ absent: cyc1, present: cyc2 }).ok,
    true
  );

  // Error message diff detection and 3-world variants non-interference check.
  const errSame = checkExistenceNonInterference({
    absent: new Error('same-msg'),
    present: new Error('same-msg'),
  });

  assert.equal(errSame.ok, true);
  const errDiff = checkExistenceNonInterference({
    absent: new Error('absent-msg'),
    present: new Error('present-msg'),
  });

  assert.equal(errDiff.ok, false);
  assert.equal(errDiff.diffPath, '$.message');

  const variantOk = checkExistenceNonInterference({
    absent: { found: false },
    present: { found: false },
    variants: { dangling: { found: false } },
  });

  assert.equal(variantOk.ok, true);
  const variantLeak = checkExistenceNonInterference({
    absent: { found: false },
    present: { found: false },
    variants: { dangling: { found: true } },
  });

  assert.equal(variantLeak.ok, false);
  assert.equal(variantLeak.variantName, 'dangling');
  assert.equal(variantLeak.diffPath, '$.found');

  // 4b. existenceNonInterferenceOracle inside runSimulation shrinks leaking trace via ddmin.
  type LeakStep = { kind: 'leak' | 'noop'; n: number };
  type LeakWorld = { leaked: boolean; stepsSeen: number };

  const leakScenario = {
    apply: (world: LeakWorld, step: LeakStep) => {
      world.stepsSeen += 1;
      if (step.kind === 'leak') {
        world.leaked = true;
      }
    },
    createWorld: (): LeakWorld => ({ leaked: false, stepsSeen: 0 }),
    generateStep: (
      _world: LeakWorld,
      _rng: unknown,
      stepIndex: number
    ): LeakStep => ({
      kind: stepIndex === 6 ? 'leak' : 'noop',
      n: stepIndex,
    }),
    oracles: [
      existenceNonInterferenceOracle<LeakWorld>({
        observe: (world) => [
          {
            absent: { visibleCount: 1 },
            observerId: 'guest',
            present: { visibleCount: world.leaked ? 2 : 1 },
          },
        ],
      }),
    ],
    steps: 12,
  };

  const leakResult = await runSimulation(leakScenario, { seeds: [1] });

  assert.equal(leakResult.ok, false);
  assert.equal(leakResult.failures.length, 1);
  assert.equal(leakResult.failures[0].flaky, false);
  assert.equal(
    leakResult.failures[0].shrunkTrace.steps.length,
    1,
    `Expected ddmin to shrink 7-step leak trace to 1 step, got ${leakResult.failures[0].shrunkTrace.steps.length}`
  );
  assert.equal(leakResult.failures[0].shrunkTrace.steps[0].kind, 'leak');
  const replayedLeak = await replaySimulation(
    leakScenario,
    leakResult.failures[0].shrunkTrace
  );

  assert.equal(replayedLeak.ok, false);
  reached.existenceShrunk = true;

  // Empty observe() fails non-vacuously.
  const emptyObsResult = await runSimulation(
    {
      apply: () => {},
      createWorld: () => ({}),
      generateStep: () => 'x',
      oracles: [existenceNonInterferenceOracle({ observe: () => [] })],
      shrink: false,
      steps: 1,
    },
    { seeds: [1] }
  );

  assert.equal(emptyObsResult.ok, false);
  assert.equal(
    emptyObsResult.failures[0].violation.signature,
    'existence-empty-observe'
  );
  assert.equal(emptyObsResult.failures[0].violation.stepIndex, 0);

  // 4c. workBudgetOracle inside runSimulation:
  // - ignores heavy createWorld() setup work via begin()
  // - catches step-0 budget violations (proving step 0 is never skipped!)
  // - shrinks multi-step trace with one burst step to 1 step via ddmin!
  type WorkStep = 'burst' | 'small';
  type WorkWorld = {
    editor: ReturnType<typeof createEditor>;
    sink: ReturnType<typeof createTelemetrySink>;
  };

  const workScenario = {
    apply: (world: WorkWorld, step: WorkStep) => {
      if (step === 'burst') {
        world.editor.update((tx) => {
          for (let i = 0; i < 40; i += 1) {
            tx.nodes.insert(p(`burst-${i}`), { at: [0] });
          }
        });
      } else {
        world.editor.update((tx) => {
          tx.text.insert('a', { at: { offset: 0, path: [0, 0] } });
        });
      }
    },
    createWorld: (): WorkWorld => {
      const sink = createTelemetrySink({ capacity: 512 });
      const editor = createEditor({ initialValue: docWith(p('seed')) });

      attachTelemetry(editor, sink);
      // Deliberate heavy setup work BEFORE begin() that MUST NOT trigger step-0 budget!
      editor.update((tx) => {
        for (let i = 0; i < 60; i += 1) {
          tx.nodes.insert(p(`setup-${i}`), { at: [0] });
        }
      });

      return { editor, sink };
    },
    generateStep: (
      _world: WorkWorld,
      _rng: unknown,
      stepIndex: number
    ): WorkStep => (stepIndex === 5 ? 'burst' : 'small'),
    oracles: [
      workBudgetOracle<WorkWorld>({
        perStep: { allocatedNodes: 20 },
        sink: (w) => w.sink,
      }),
    ],
    steps: 10,
  };

  const workRes = await runSimulation(workScenario, { seeds: [1] });

  assert.equal(workRes.ok, false);
  assert.equal(workRes.failures.length, 1);
  assert.equal(workRes.failures[0].flaky, false);
  assert.equal(
    workRes.failures[0].violation.signature,
    'work-budget:step:allocatedNodes'
  );
  assert.equal(workRes.failures[0].violation.stepIndex, 5);
  assert.equal(
    workRes.failures[0].shrunkTrace.steps.length,
    1,
    `Expected ddmin to shrink work budget violation to 1 step, got ${workRes.failures[0].shrunkTrace.steps.length}`
  );
  assert.equal(workRes.failures[0].shrunkTrace.steps[0], 'burst');
  reached.workBudgetShrunk = true;

  // Step-0 violation is caught cleanly (not masked as baseline).
  const step0Res = await runSimulation(
    {
      ...workScenario,
      generateStep: () => 'burst',
      shrink: false,
      steps: 1,
    },
    { seeds: [1] }
  );

  assert.equal(step0Res.ok, false);
  assert.equal(step0Res.failures[0].violation.stepIndex, 0);

  // measureTelemetryWork + checkWorkBudget standalone proof.
  const measureEd = createEditor({ initialValue: docWith(p('measure')) });
  const measured = measureTelemetryWork(() => {
    measureEd.update((tx) => {
      tx.text.insert('!', { at: { offset: 7, path: [0, 0] } });
    });

    return measureEd.read.text.string([]);
  });

  assert.equal(measured.result, 'measure!');
  assert.ok(measured.work.allocatedNodes > 0);
  assert.equal(
    checkWorkBudget(measured.work, {
      allocatedNodes: 10_000,
      wholeListPasses: 0,
    }).ok,
    true
  );
  assert.equal(checkWorkBudget(measured.work, { allocatedNodes: 0 }).ok, false);
};

// 5. Targeted Regression Probes (GC, URL leaks, S3-FIFO, Ring Cursor, Skeleton, Workspace, Pagination, Sim)
const verifyRegressionProbes = async () => {
  // R1. editor.destroy() must detach its salsa pool from MemoryPressureGovernor.
  const destroyGov = createMemoryPressureGovernor({ maxBytes: 100_000 });
  const destroyEd = createEditor({ initialValue: docWith(p('destroy-me')) });

  attachMemoryGovernor(destroyEd, destroyGov);
  assert.equal(destroyGov.snapshot().pools.length, 1);
  destroyEd.destroy();
  assert.equal(
    destroyGov.snapshot().pools.length,
    0,
    'Destroyed editor must unregister its MemoryPressureGovernor pool'
  );

  // R2. Concurrent BlobUrlCache.acquire with distinct flightKeys & idleMaxBytes > 0 never leaks or double-revokes URLs.
  const r2Store = createBlobStore({ storage: memoryStorageAdapter() });
  const r2Bytes = new TextEncoder().encode('concurrent-blob-payload');
  const r2Meta = await r2Store.put(r2Bytes);
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let r2Seq = 0;
  let releaseFlight1!: () => void;
  const flight1Gate = new Promise<void>((resolve) => {
    releaseFlight1 = resolve;
  });
  const gatedStore = {
    ...r2Store,
    read: async (
      uri: typeof r2Meta.uri,
      opts?: Parameters<typeof r2Store.read>[1]
    ) => {
      if (opts?.maxBytes === 100) {
        await flight1Gate;
      }

      return r2Store.read(uri, opts);
    },
  };
  const r2Cache = createBlobUrlCache(gatedStore, {
    idleMaxBytes: 4096,
    urlApi: {
      createObjectURL: () => {
        r2Seq += 1;
        const u = `blob:r2-${r2Seq}`;

        createdUrls.push(u);

        return u;
      },
      revokeObjectURL: (u: string) => {
        revokedUrls.push(u);
      },
    },
  });

  const p1 = r2Cache.acquire(r2Meta.uri, { maxBytes: 100 });
  const h2 = await r2Cache.acquire(r2Meta.uri, { maxBytes: 200 });

  assert.ok(h2);
  h2.release();
  releaseFlight1();
  const h1 = await p1;

  assert.ok(h1);
  assert.equal(
    r2Cache.size(),
    1,
    'Concurrent acquire must promote idlePool entry instead of minting duplicate'
  );
  assert.equal(createdUrls.length, 1);
  h1.release();
  r2Cache.dispose();
  assert.deepEqual(
    revokedUrls,
    createdUrls,
    'Every created object URL must be revoked exactly once on dispose'
  );

  // S3-FIFO distinct value overwrite invokes onEvict for replaced handle.
  const overwritten: string[] = [];
  const overwriteCache = createS3FifoCache<{ id: string }>({
    maxBytes: 1000,
    onEvict: (_k, val) => {
      overwritten.push(val.id);
    },
    sizeOf: () => 50,
  });

  overwriteCache.set('k', { id: 'old' });
  overwriteCache.set('k', { id: 'new' });
  assert.deepEqual(overwritten, ['old']);

  // R3. S3-FIFO evictBytes reports exact freed bytes and stops once targetBytes is met during S -> M promotion.
  const promoCache = createS3FifoCache<string>({
    maxBytes: 1000,
    sizeOf: (v) => v.length,
    smallRatio: 0.2,
  });

  // Admit m1, m2, m3 (250B each = 750B) directly into M (> smallMaxBytes 200B).
  promoCache.set('m1', 'a'.repeat(250));
  promoCache.set('m2', 'b'.repeat(250));
  promoCache.set('m3', 'c'.repeat(250));
  // Admit s1, s2 (100B each = 200B) into S and touch both so freq = 1.
  promoCache.set('s1', 'd'.repeat(100));
  promoCache.set('s2', 'e'.repeat(100));
  promoCache.get('s1');
  promoCache.get('s2');
  const beforePromoBytes = promoCache.totalBytes;
  const reportedPromoFreed = promoCache.evictBytes(100);
  const actualPromoFreed = beforePromoBytes - promoCache.totalBytes;

  assert.equal(beforePromoBytes, 950);
  assert.equal(reportedPromoFreed, actualPromoFreed);
  assert.equal(
    reportedPromoFreed,
    250,
    'Must stop after evicting m1 (250B >= 100B target) without over-evicting m2'
  );

  // R4. Entry-capped S3-FIFO evicts S scans before M hot set when maxEntries binds before smallMaxBytes.
  const entryCapCache = createS3FifoCache<string>({
    maxBytes: 100_000,
    maxEntries: 10,
    sizeOf: (v) => v.length,
    smallRatio: 0.2,
  });

  // Seed 5 hot entries into M.
  for (let i = 0; i < 5; i += 1) {
    entryCapCache.set(`hot-${i}`, 'h'.repeat(200));
    entryCapCache.get(`hot-${i}`);
  }
  // Stream 12 one-hit scans into S (each 200B << smallMaxBytes 20_000B).
  for (let i = 0; i < 12; i += 1) {
    entryCapCache.set(`scan-${i}`, 's'.repeat(200));
  }
  for (let i = 0; i < 5; i += 1) {
    assert.ok(
      entryCapCache.has(`hot-${i}`),
      `Entry-capped S3-FIFO must preserve hot-${i} in M against one-hit scans`
    );
  }
  assert.ok(entryCapCache.size <= 10);

  // R5. Ring-buffer cursor reads inside subscribeCommit never drop outer sync spans; mid-span reset drops pre-reset spans.
  const r5Sink = createTelemetrySink({ capacity: 256 });
  const r5Editor = createEditor({ initialValue: docWith(p('cursor')) });
  const detachR5 = attachTelemetry(r5Editor, r5Sink);
  let cursor = 0;
  const exportedIds: number[] = [];
  const collectorTracer = {
    startSpan: (
      _name: string,
      opts?: { attributes?: Record<string, unknown> }
    ) => {
      const id = opts?.attributes?.['editor.span_id'];

      if (typeof id === 'number') exportedIds.push(id);

      return { end: () => {} };
    },
  };

  r5Editor.subscribeCommit(() => {
    // Export while CommitTransaction outer span is still open.
    const mid = exportTelemetryToOtel(r5Sink, collectorTracer, {
      sinceSpanId: cursor,
    });

    cursor = mid.lastSpanId;
  });
  r5Editor.update((tx) => {
    tx.text.insert('!', { at: { offset: 6, path: [0, 0] } });
  });
  const after = exportTelemetryToOtel(r5Sink, collectorTracer, {
    sinceSpanId: cursor,
  });

  cursor = after.lastSpanId;
  const fullSnapIds = r5Sink.snapshot().spans.map((s) => s.spanId);

  assert.ok(
    fullSnapIds.some((id) => exportedIds.includes(id)),
    'Expected spans exported after commit completion'
  );
  assert.deepEqual(
    exportedIds,
    fullSnapIds,
    'Cursor export inside subscribeCommit must never drop outer sync spans'
  );

  // Mid-span reset() must discard pre-reset outer span so post-reset cursors never miss anything.
  const r5ResetSink = createTelemetrySink({ capacity: 128 });
  const r5ResetEd = createEditor({ initialValue: docWith(p('reset')) });
  const detachR5Reset = attachTelemetry(r5ResetEd, r5ResetSink);

  r5ResetEd.subscribeCommit(() => {
    r5ResetSink.reset();
    r5ResetSink.recordSpan(TelemetryOp.CalcFlush, 1, 2, 'ok', 1);
  });
  r5ResetEd.update((tx) => {
    tx.text.insert('?', { at: { offset: 5, path: [0, 0] } });
  });
  const postResetSpans = r5ResetSink.snapshot().spans;

  assert.equal(
    postResetSpans.some((s) => s.op === TelemetryOp.CommitTransaction),
    false,
    'Pre-reset outer span must not be written into post-reset ring'
  );
  assert.equal(
    postResetSpans.some((s) => s.op === TelemetryOp.CalcFlush),
    true
  );
  detachR5();
  detachR5Reset();

  // R6A & R6B. DocumentSkeletonView clears accounting on revocation and pins blocks() knownHashes in-flight.
  let r6Revoked = false;
  let releaseR6Blocks!: () => void;
  const r6Gate = new Promise<void>((resolve) => {
    releaseR6Blocks = resolve;
  });
  let r6Calls = 0;
  const r6View = createDocumentSkeletonView({
    docId: 'doc-r6',
    initialSkeleton: {
      blockCount: 1,
      blocks: [
        {
          byteLength: 100,
          hash: 'h0',
          heightHint: 100,
          id: 'b0',
          type: 'paragraph',
        },
      ],
      schema: 's1',
      start: 0,
      viewRevision: '1',
    },
    primarySource: {
      getDocumentSkeleton: () => Promise.resolve(null),
      hydrateBlocks: async (_docId, query) => {
        r6Calls += 1;
        if (r6Revoked) return null;
        if (r6Calls === 2) {
          await r6Gate;

          return {
            blocks: [],
            missingIds: [],
            unchangedIds: Object.keys(query.knownHashes ?? {}),
            viewRevision: '1',
          };
        }

        return {
          blocks: [{ hash: 'h0', id: 'b0', index: 0, node: p('hello', 'b0') }],
          missingIds: [],
          unchangedIds: [],
          viewRevision: '1',
        };
      },
    },
  });
  const r6Gov = createMemoryPressureGovernor({ maxBytes: 10_000 });

  attachMemoryGovernor(r6View, r6Gov);
  await r6View.blocks({ blockIds: ['b0'] });
  assert.ok(r6View.getCachedBlock('b0') !== null);
  // Start second blocks() request sending knownHashes.b0; reclaim mid-flight MUST NOT evict b0.
  const inflightBlocks = r6View.blocks({ blockIds: ['b0'] });
  const midFlightFreed = r6Gov.reclaim(1_000_000);

  assert.equal(
    midFlightFreed,
    0,
    'In-flight blocks() knownHashes must pin b0 against mid-flight eviction'
  );
  releaseR6Blocks();
  await inflightBlocks;
  assert.ok(r6View.getCachedBlock('b0') !== null);
  // Now trigger revocation -> usedBytes and pinnedBytes MUST drop to 0.
  r6Revoked = true;
  await r6View.blocks({ blockIds: ['b0'] });
  assert.equal(r6View.snapshot().status, 'revoked');
  assert.equal(r6Gov.snapshot().usedBytes, 0);
  assert.equal(r6Gov.snapshot().pinnedBytes, 0);
  r6View.close();

  // R7. Workspace openSkeleton() after attachMemoryGovernor detaches cleanly on detachGov() and hydration marks dirty.
  const r7Ws = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue: initialValue ?? docWith(p('doc')) }),
    maxOpenDocs: 10,
  });

  r7Ws.create({ id: 'd1', initialValue: docWith(p('doc-one')) });
  r7Ws.create({ id: 'd2', initialValue: docWith(p('doc-two')) });
  const r7Gov = createMemoryPressureGovernor({ maxBytes: 512 });
  const detachR7Gov = attachMemoryGovernor(r7Ws, r7Gov);
  const r7Skel = await openDocumentSkeleton(r7Ws, 'd2');

  assert.ok(r7Skel);
  assert.ok(
    r7Gov.snapshot().pools.some((pool) => pool.id.startsWith('skeleton-view:')),
    'Post-attach openSkeleton() must register on workspace governor'
  );
  detachR7Gov();
  assert.equal(
    r7Gov.snapshot().pools.length,
    0,
    'Detaching workspace governor must also detach post-attach skeleton pools'
  );
  r7Skel.close();
  r7Ws.destroy();

  // R8. Pagination incremental work count reports actual blocksVisited and never double-counts fallback.
  const r8Sink = createTelemetrySink({ capacity: 128 });
  const r8Metrics = resolveSectionPageMetrics(DEFAULT_PAGE_SETTINGS, 0, 20);
  const r8Blocks = Array.from({ length: 100 }, (_, i) => ({
    height: 30,
    key: `k-${i}`,
    marginBottom: 0,
    marginTop: 0,
  }));
  const r8Prev = computePageBreaks(r8Blocks, r8Metrics, DEFAULT_PAGE_SETTINGS);
  const r8Resized = r8Blocks.map((b, idx) =>
    idx === 0 ? { ...b, height: 120 } : b
  );
  const r8IncState = withTelemetry(r8Sink, () =>
    computeIncrementalPageBreaks(
      r8Prev,
      r8Resized,
      [0],
      r8Metrics,
      DEFAULT_PAGE_SETTINGS
    )
  );

  assert.equal(
    r8Sink.readWorkCounter('paginationBlocksSliced'),
    r8IncState.work.blocksVisited,
    'paginationBlocksSliced must match actual blocksVisited'
  );
  assert.ok(r8IncState.work.blocksVisited > 1);
  assert.equal(
    r8Sink.snapshot().spans.at(-1)?.workCount,
    r8IncState.work.blocksVisited
  );
  // Fallback (prev = null): emits exactly 1 incremental span, 0 full spans, and exact count = 100.
  r8Sink.reset();
  withTelemetry(r8Sink, () =>
    computeIncrementalPageBreaks(
      null,
      r8Blocks,
      [0],
      r8Metrics,
      DEFAULT_PAGE_SETTINGS
    )
  );
  const r8FallbackSpans = r8Sink.snapshot().spans;

  assert.equal(
    r8FallbackSpans.filter((s) => s.op === TelemetryOp.PaginationFull).length,
    0,
    'Incremental fallback must not emit a duplicate PaginationFull span'
  );
  assert.equal(
    r8FallbackSpans.filter((s) => s.op === TelemetryOp.PaginationIncremental)
      .length,
    1
  );
  assert.equal(r8Sink.readWorkCounter('paginationBlocksSliced'), 100);

  // R9. workBudgetOracle total excludes generateStep and sibling oracle work (zero false flaky failures).
  const r9Index = defineIndex('r9-count', {
    compute: (ctx): number => ctx.nodes.byType('paragraph').length,
  });
  const r9Sim = await runSimulation(
    {
      apply: () => {},
      createWorld: () => {
        const sink = createTelemetrySink({ capacity: 128 });
        const editor = createEditor({ initialValue: docWith(p('r9')) });

        attachTelemetry(editor, sink);

        return { editor, sink };
      },
      generateStep: (world) => {
        // Generator reads Salsa index on every step; must NOT contaminate workBudgetOracle.total!
        world.editor.read.index(r9Index);

        return 'noop';
      },
      oracles: [
        {
          check: (world) => {
            // Sibling oracle runs BEFORE workBudgetOracle and reads Salsa index; must NOT contaminate!
            world.editor.read.index(r9Index);

            return undefined;
          },
          name: 'sibling-reader',
        },
        workBudgetOracle({
          perStep: { salsaReads: 0 },
          sink: (w) => w.sink,
          total: { salsaReads: 0 },
        }),
      ],
      steps: 5,
    },
    { seeds: [1] }
  );

  assert.equal(
    r9Sim.ok,
    true,
    'workBudgetOracle must exclude generateStep and sibling oracle work from perStep and total budgets'
  );

  // R10A. canonicalObserveEncode handles revoked Proxy without throwing.
  const revocableA = Proxy.revocable({}, {});
  const revocableB = Proxy.revocable({}, {});

  revocableA.revoke();
  revocableB.revoke();
  const revokedSym = checkExistenceNonInterference({
    absent: revocableA.proxy,
    present: revocableB.proxy,
  });

  assert.equal(revokedSym.ok, true);
  const revokedVsPlain = checkExistenceNonInterference({
    absent: {},
    present: revocableA.proxy,
  });

  assert.equal(revokedVsPlain.ok, false);

  // R10B. Unattached editorB.read.value()/children() inside attached editorA.subscribeCommit never leaks into sinkA.
  const r10SinkA = createTelemetrySink({ capacity: 128 });
  const r10EdA = createEditor({ initialValue: docWith(p('A')) });
  const r10EdB = createEditor({ initialValue: docWith(p('B')) });
  const detachR10A = attachTelemetry(r10EdA, r10SinkA);
  let baselineCopied = 0;
  let baselineDocVals = 0;
  let afterReadCopied = 0;
  let afterReadDocVals = 0;

  r10EdA.subscribeCommit(() => {
    baselineCopied = r10SinkA.readWorkCounter('copiedSlots');
    baselineDocVals = r10SinkA.readWorkCounter('documentValues');
    r10EdB.read.value();
    r10EdB.read.children();
    afterReadCopied = r10SinkA.readWorkCounter('copiedSlots');
    afterReadDocVals = r10SinkA.readWorkCounter('documentValues');
  });
  r10EdA.update((tx) => {
    tx.text.insert('!', { at: { offset: 1, path: [0, 0] } });
  });
  assert.equal(
    afterReadCopied,
    baselineCopied,
    'Unattached editorB.read.value()/children() must not leak copiedSlots into sinkA'
  );
  assert.equal(
    afterReadDocVals,
    baselineDocVals,
    'Unattached editorB.read.value()/children() must not leak documentValues into sinkA'
  );
  detachR10A();
};

// 6. Calibration Canaries & Reachability Checks
const verifyCalibrations = () => {
  assertCalibration('existence-oracle-catches-leak', 'LAW-EXISTENCE', () => {
    const probe = checkExistenceNonInterference({
      absent: { count: 0 },
      present: { count: 1 },
    });

    if (!probe.ok) {
      throw new Error(`LAW-EXISTENCE: ${probe.reason}`);
    }
  });

  assertCalibration('work-budget-catches-overrun', 'LAW-WORK-BUDGET', () => {
    const sink = createTelemetrySink();

    sink.countWork('wholeListPasses', 2);
    const check = checkWorkBudget(sink.readWork(), { wholeListPasses: 0 });

    if (!check.ok) {
      throw new Error(`LAW-WORK-BUDGET: ${check.violations[0].counter}`);
    }
  });

  assertCalibration('ring-buffer-rejects-bad-capacity', 'LAW-CAPACITY', () => {
    try {
      createTelemetrySink({ capacity: 3 });
    } catch {
      throw new Error('LAW-CAPACITY: rejected non-power-of-two capacity');
    }
  });

  for (const [key, value] of Object.entries(reached)) {
    assertReached(key, value);
  }
};

const main = async () => {
  verifyRingBufferAndOtel();
  await verifyHostScopingAndSubsystems();
  await verifyS3FifoAndMemoryGovernor();
  await verifySimOraclesAndShrinking();
  await verifyRegressionProbes();
  verifyCalibrations();
  console.log(
    `telemetry-governor-sim-invariants: PASS (${light ? 'light' : 'full'}, ${Object.keys(reached).length} reach witnesses verified)`
  );
};

await main();
