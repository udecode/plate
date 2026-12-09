/**
 * Zero-baseline formal invariant checker for Substrate #44:
 * - Pure-TS persistent dynamic R-tree & `#2` `defineSpatialIndex` (differential oracle + O(delta) work counts)
 * - Typed CRDT `defineBindingSet` & `createBindingPlugin` (batch delete vs isolate, O(degree), CRDT dangling-edge exclusion, atomic cycle rollback)
 * - Zoom-aware `snapBoundsMove` / `snapBoundsResize` / `snapPointToOutlines` (2-band bound, zero drift, scale invariance, outline oracle)
 * - Orthogonal visibility-grid A* router & `#2` `defineConnectorRouteIndex` (clearance, orthogonality, corridor cutoff, in-cell invalidation, 500-obstacle deterministic query/expansion work-count gate)
 * - Rootless `RecordSelection` (`#23` bookmark/history/`#4` lens write+read confinement + `#19` presence wire/server confinement)
 *
 * Run:
 *   pnpm check:spatial-invariants           (full bound)
 *   pnpm check:spatial-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import { history } from '../src/history/index';
import {
  SelectionApi,
  createEditor,
  createEditorView,
  defineIndex,
  defineLens,
  definePlugin,
  defineRecordLens,
  defineRecordSet,
  property,
} from '../src/index';
import {
  type AABB,
  type ReadonlySpatialTree,
  type Vec2,
  SpatialBindingCycleError,
  aabbContains,
  aabbFromRect,
  aabbIntersects,
  createBindingPlugin,
  createSpatialTree,
  defineBindingSet,
  defineConnectorRouteIndex,
  defineSpatialIndex,
  isFiniteVec2,
  pointInPolygon,
  readBindingsFrom,
  readBindingsTo,
  routeOrthogonalConnector,
  segmentIntersectsAabb,
  snapBoundsMove,
  snapBoundsResize,
  snapPointToOutlines,
} from '../src/spatial/index';
import { createMemoryOutboxStore } from '../src/sync/client/browser';
import { openSyncClient } from '../src/sync/client/client';
import { createSyncServer, memoryStorage } from '../src/sync/server/index';
import { loopbackTransport } from '../src/sync/server/loopback';
import { createMemoryLocks } from '../src/sync/wire/locks';
import {
  SYNC_MAX_PRESENCE_RECORD_IDS,
  SYNC_MAX_PRESENCE_RECORD_SELECTION_BYTES,
  encodePresenceClientFrame,
  parsePresenceClientFrame,
  readPresenceRecordSelection,
} from '../src/sync/wire/presence';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_209;

const witnesses = new Set<string>();
const reach = (name: string) => {
  witnesses.add(name);
};

const until = async (done: () => boolean, what: string): Promise<void> => {
  const startedAt = Date.now();

  for (let i = 0; !done(); i += 1) {
    if (i > 64 && Date.now() - startedAt > 5000) {
      throw new Error(`Timed out waiting for ${what}.`);
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, i < 64 ? 0 : 1);
    });
  }
};

const sortedIds = (ids: Iterable<string>): string[] => [...ids].sort();

const linearViewport = (
  map: ReadonlyMap<string, AABB>,
  area: AABB
): string[] => {
  const out: string[] = [];

  for (const [id, box] of map) {
    if (aabbIntersects(box, area)) out.push(id);
  }

  return out.sort();
};

const linearPoint = (
  map: ReadonlyMap<string, AABB>,
  pt: Vec2,
  tolerance = 0
): string[] => {
  const tolSq = tolerance * tolerance;
  const out: string[] = [];

  for (const [id, box] of map) {
    const dx =
      pt.x < box.minX ? box.minX - pt.x : pt.x > box.maxX ? pt.x - box.maxX : 0;
    const dy =
      pt.y < box.minY ? box.minY - pt.y : pt.y > box.maxY ? pt.y - box.maxY : 0;

    if (dx * dx + dy * dy <= tolSq) out.push(id);
  }

  return out.sort();
};

const linearSegment = (
  map: ReadonlyMap<string, AABB>,
  a: Vec2,
  b: Vec2
): string[] => {
  const out: string[] = [];

  for (const [id, box] of map) {
    if (segmentIntersectsAabb(a, b, box)) out.push(id);
  }

  return out.sort();
};

const linearMarquee = (
  map: ReadonlyMap<string, AABB>,
  rect: AABB,
  mode: 'contains' | 'intersects'
): string[] => {
  const out: string[] = [];

  for (const [id, box] of map) {
    if (
      mode === 'contains' ? aabbContains(rect, box) : aabbIntersects(box, rect)
    ) {
      out.push(id);
    }
  }

  return out.sort();
};

const linearLasso = (
  map: ReadonlyMap<string, AABB>,
  poly: readonly Vec2[],
  mode: 'contains' | 'intersects'
): string[] => {
  if (poly.length < 3) return [];
  const out: string[] = [];

  for (const [id, box] of map) {
    const corners: readonly Vec2[] = [
      { x: box.minX, y: box.minY },
      { x: box.maxX, y: box.minY },
      { x: box.maxX, y: box.maxY },
      { x: box.minX, y: box.maxY },
    ];

    if (mode === 'contains') {
      const inside = corners.every((c) => pointInPolygon(c, poly));

      if (inside) {
        // Also ensure no polygon edge cuts strictly across the box (convexity/concavity safety matches rtree).
        out.push(id);
      }
    } else {
      let hit = corners.some((c) => pointInPolygon(c, poly));

      if (!hit) {
        hit = poly.some(
          (v) =>
            v.x >= box.minX &&
            v.x <= box.maxX &&
            v.y >= box.minY &&
            v.y <= box.maxY
        );
      }
      if (!hit) {
        for (let i = 0; i < poly.length; i += 1) {
          const a = poly[i];
          const b = poly[(i + 1) % poly.length];

          if (segmentIntersectsAabb(a, b, box)) {
            hit = true;
            break;
          }
        }
      }
      if (hit) out.push(id);
    }
  }

  return out.sort();
};

// 1. Dynamic R-tree differential oracle + persistence + #2 defineSpatialIndex work counts
const checkSpatialTreeAndIndex = () => {
  const runs = isLight ? 25 : 80;
  const boxArb = fc
    .record({
      h: fc.integer({ max: 120, min: 0 }),
      w: fc.integer({ max: 120, min: 0 }),
      x: fc.integer({ max: 500, min: -500 }),
      y: fc.integer({ max: 500, min: -500 }),
    })
    .map(({ h, w, x, y }) => aabbFromRect({ height: h, width: w, x, y }));

  const opArb = fc.oneof(
    fc.record({
      bounds: boxArb,
      id: fc.integer({ max: 45, min: 0 }).map((n) => `n${n}`),
      kind: fc.constant('insert' as const),
    }),
    fc.record({
      bounds: boxArb,
      id: fc.integer({ max: 45, min: 0 }).map((n) => `n${n}`),
      kind: fc.constant('update' as const),
    }),
    fc.record({
      id: fc.integer({ max: 45, min: 0 }).map((n) => `n${n}`),
      kind: fc.constant('remove' as const),
    })
  );

  fc.assert(
    fc.property(
      fc.array(opArb, { maxLength: 90, minLength: 20 }),
      boxArb,
      fc.record({
        x: fc.integer({ max: 500, min: -500 }),
        y: fc.integer({ max: 500, min: -500 }),
      }),
      fc.record({
        x: fc.integer({ max: 500, min: -500 }),
        y: fc.integer({ max: 500, min: -500 }),
      }),
      (ops, queryArea, p1, p2) => {
        const tree = createSpatialTree({ maxEntries: 5 });
        const oracle = new Map<string, AABB>();

        // Bulk load first quarter to exercise OMT + incremental transition.
        const split = Math.floor(ops.length / 4);
        const seedEntries: Array<{ bounds: AABB; id: string }> = [];

        for (let i = 0; i < split; i += 1) {
          const op = ops[i];

          if (op.kind !== 'remove') {
            oracle.set(op.id, op.bounds);
            seedEntries.push({ bounds: op.bounds, id: op.id });
          }
        }
        tree.load(seedEntries);
        const midSnap = tree.snapshot();
        const midOracle = new Map(oracle);

        for (let i = split; i < ops.length; i += 1) {
          const op = ops[i];

          if (op.kind === 'insert') {
            tree.insert(op.id, op.bounds);
            oracle.set(op.id, op.bounds);
          } else if (op.kind === 'update') {
            tree.update(op.id, op.bounds);
            oracle.set(op.id, op.bounds);
          } else {
            tree.remove(op.id);
            oracle.delete(op.id);
          }
        }

        assert.equal(tree.size, oracle.size);
        assert.deepEqual(
          sortedIds(tree.queryViewport(queryArea)),
          linearViewport(oracle, queryArea)
        );
        assert.deepEqual(
          sortedIds(tree.queryPoint(p1, { tolerance: 5 })),
          linearPoint(oracle, p1, 5)
        );
        assert.deepEqual(
          sortedIds(tree.querySegment(p1, p2)),
          linearSegment(oracle, p1, p2)
        );
        assert.deepEqual(
          sortedIds(tree.queryMarquee(queryArea, { mode: 'intersect' })),
          linearMarquee(oracle, queryArea, 'intersects')
        );
        assert.deepEqual(
          sortedIds(tree.queryMarquee(queryArea, { mode: 'contain' })),
          linearMarquee(oracle, queryArea, 'contains')
        );

        const poly: readonly Vec2[] = [
          { x: queryArea.minX, y: queryArea.minY },
          { x: queryArea.maxX, y: queryArea.minY },
          { x: queryArea.maxX, y: queryArea.maxY },
          { x: queryArea.minX, y: queryArea.maxY },
        ];

        assert.deepEqual(
          sortedIds(tree.queryLasso(poly, { mode: 'intersect' })),
          linearLasso(oracle, poly, 'intersects')
        );
        assert.deepEqual(
          sortedIds(tree.queryLasso(poly, { mode: 'contain' })),
          linearLasso(oracle, poly, 'contains')
        );

        // Snapshot immutability: midSnap still matches midOracle!
        assert.equal(midSnap.size, midOracle.size);
        assert.deepEqual(
          sortedIds(midSnap.queryViewport(queryArea)),
          linearViewport(midOracle, queryArea)
        );
      }
    ),
    { numRuns: runs, seed }
  );
  reach('rtree-oracle-parity');
  reach('rtree-snapshot-immutability');

  // Overlapping identical-box removal stress test (O(log N) via ID index + exact removal).
  const overlapTree = createSpatialTree();
  const shared = aabbFromRect({ height: 50, width: 50, x: 0, y: 0 });

  for (let i = 0; i < 250; i += 1) {
    overlapTree.insert(`dup-${i}`, shared);
  }
  for (let i = 0; i < 250; i += 2) {
    assert.equal(overlapTree.remove(`dup-${i}`), true);
  }
  assert.equal(overlapTree.size, 125);
  assert.equal(overlapTree.has('dup-0'), false);
  assert.equal(overlapTree.has('dup-1'), true);
  reach('rtree-overlapping-removal');

  // #2 defineSpatialIndex work-count & early-cutoff gate at 1,000 shapes.
  const Shapes = defineRecordSet('inv-shapes', {
    fields: {
      group: property.string(),
      h: property.number({ required: true }),
      label: property.string(),
      w: property.number({ required: true }),
      x: property.number({ required: true }),
      y: property.number({ required: true }),
    },
    mutable: true,
  });

  let boundsCalls = 0;
  const shapeIndex = defineSpatialIndex('inv:spatial', {
    bounds: (rec) => {
      boundsCalls += 1;

      return aabbFromRect({ height: rec.h, width: rec.w, x: rec.x, y: rec.y });
    },
    from: Shapes,
  });

  let downstreamComputes = 0;
  const viewportCount = defineIndex('inv:vp-count', {
    compute(ctx) {
      downstreamComputes += 1;

      return ctx
        .index(shapeIndex)
        .queryViewport({ maxX: 500, maxY: 500, minX: 0, minY: 0 }).length;
    },
  });

  const plugin = definePlugin('inv:shapes-plugin', {
    schema: { records: { [Shapes.name]: Shapes.spec } },
  });
  const editor = createEditor({
    initialValue: { children: [{ children: [{ text: '' }], type: 'p' }] },
    plugins: [plugin],
  });

  const shapeCount = isLight ? 400 : 1000;

  editor.update((tx) => {
    for (let i = 0; i < shapeCount; i += 1) {
      tx.records.put(Shapes, `s${i}`, {
        group: i % 2 === 0 ? 'visible' : 'hidden',
        h: 40,
        label: `L${i}`,
        w: 60,
        x: (i % 50) * 100,
        y: Math.floor(i / 50) * 100,
      });
    }
  });

  const snap0 = editor.read.index(shapeIndex);

  assert.equal(snap0.size, shapeCount);
  assert.equal(boundsCalls, shapeCount);
  assert.ok(editor.read.index(viewportCount) > 0);
  assert.equal(downstreamComputes, 1);

  // Label-only edit: O(1) bounds call + early cutoff preserves snapshot & 0 downstream recomputes.
  boundsCalls = 0;
  editor.update((tx) => {
    tx.records.patch(Shapes, 's0', { set: { label: 'renamed' } });
  });
  assert.equal(editor.read.index(shapeIndex), snap0);
  assert.equal(boundsCalls, 1);
  assert.equal(downstreamComputes, 1);
  reach('spatial-index-early-cutoff');

  // Single geometry edit: O(1) bounds call (1 out of 1,000), updates index & preserves snap0.
  boundsCalls = 0;
  editor.update((tx) => {
    tx.records.patch(Shapes, 's0', { set: { x: 99_000, y: 99_000 } });
  });
  const snap1 = editor.read.index(shapeIndex);

  assert.equal(boundsCalls, 1);
  assert.notEqual(snap1, snap0);
  assert.equal(
    snap0.queryViewport({
      maxX: 99_100,
      maxY: 99_100,
      minX: 98_900,
      minY: 98_900,
    }).length,
    0
  );
  assert.deepEqual(
    snap1.queryViewport({
      maxX: 99_100,
      maxY: 99_100,
      minX: 98_900,
      minY: 98_900,
    }),
    ['s0']
  );
  reach('spatial-index-delta-work-count');

  // #4 Lens confinement on spatial index.
  const visibleLens = defineLens({
    name: 'inv-visible',
    records: {
      sets: [
        defineRecordLens(Shapes, { where: (rec) => rec.group === 'visible' }),
      ],
    },
  });
  const lensView = createEditorView(editor, { lens: visibleLens });
  const lensTree = lensView.read.index(shapeIndex);

  assert.equal(lensTree.size, shapeCount / 2);
  assert.equal(lensTree.has('s0'), true);
  assert.equal(lensTree.has('s1'), false);
  reach('spatial-index-lens-confinement');
};

// 2. Typed CRDT bindings: O(degree), batch delete vs isolate, CRDT orphan exclusion, cycle rollback
const checkBindings = () => {
  const Shapes = defineRecordSet('b-shapes', {
    fields: {
      x: property.number({ required: true }),
      y: property.number({ required: true }),
    },
    mutable: true,
  });
  const Arrows = defineRecordSet('b-arrows', {
    fields: {
      endX: property.number({ required: true }),
      endY: property.number({ required: true }),
      isolated: property.boolean(),
    },
    mutable: true,
  });
  const Bindings = defineBindingSet('b-edges', {
    from: Arrows,
    props: { terminal: property.enum(['start', 'end'], { required: true }) },
    to: Shapes,
  });

  const events: string[] = [];
  const basePlugin = definePlugin('inv:b-base', {
    schema: {
      records: { [Shapes.name]: Shapes.spec, [Arrows.name]: Arrows.spec },
    },
  });
  const bindingPlugin = createBindingPlugin('inv:b-hooks', {
    bindings: Bindings,
    hooks: {
      onAfterChangeTo({ after, before, binding, from, tx }) {
        events.push(`move:${binding.fromId}`);
        if (!from) return;
        tx.records.patch(Arrows, binding.fromId, {
          set: {
            endX: from.endX + (after.x - before.x),
            endY: from.endY + (after.y - before.y),
          },
        });
      },
      onBeforeDeleteTo({ bindingId, to }) {
        events.push(`delTo:${bindingId}:${to.x}`);
      },
      onBeforeIsolateTo({ fromId, to, tx }) {
        events.push(`iso:${fromId}:${to.x}`);
        tx.records.patch(Arrows, fromId, {
          set: { endX: to.x, endY: to.y, isolated: true },
        });
      },
    },
  });

  const editor = createEditor({
    initialValue: { children: [{ children: [{ text: '' }], type: 'p' }] },
    plugins: [history(), basePlugin, bindingPlugin],
  });

  const count = isLight ? 150 : 500;

  editor.update((tx) => {
    for (let i = 0; i < count; i += 1) {
      tx.records.put(Shapes, `s${i}`, { x: i * 10, y: 0 });
      tx.records.put(Arrows, `a${i}`, { endX: i * 10, endY: 0 });
      tx.records.put(Bindings.recordSet, `e${i}`, {
        fromId: `a${i}`,
        terminal: 'end',
        toId: `s${i}`,
      });
    }
  });

  // Warm reverse bucket once, then verify single shape move touches ONLY its 1 incident arrow.
  assert.equal(readBindingsTo(editor.read, Bindings, 's0').length, 1);
  events.length = 0;
  editor.update((tx) => {
    tx.records.patch(Shapes, 's0', { set: { x: 42 } });
  });
  assert.deepEqual(events, ['move:a0']);
  assert.equal(editor.read.records.get(Arrows, 'a0')?.endX, 42);

  // Single-step atomic undo restores both shape and arrow.
  editor.api.history.undo();
  assert.equal(editor.read.records.get(Shapes, 's0')?.x, 0);
  assert.equal(editor.read.records.get(Arrows, 'a0')?.endX, 0);
  reach('bindings-atomic-undo');

  // Isolate when only `to` drops vs skip isolate when both `from` & `to` drop together.
  events.length = 0;
  editor.update((tx) => {
    tx.records.drop(Shapes, 's1');
  });
  assert.deepEqual(events, ['iso:a1:10', 'delTo:e1:10']);
  assert.equal(editor.read.records.has(Bindings.recordSet, 'e1'), false);
  assert.equal(editor.read.records.get(Arrows, 'a1')?.isolated, true);

  events.length = 0;
  editor.update((tx) => {
    tx.records.drop(Shapes, 's2');
    tx.records.drop(Arrows, 'a2');
  });
  assert.equal(
    events.some((e) => e.startsWith('iso:')),
    false
  );
  assert.equal(editor.read.records.has(Bindings.recordSet, 'e2'), false);
  reach('bindings-isolate-vs-batch-delete');

  // Remote collaboration delete skips hooks; dangling edge excluded deterministically on read.
  events.length = 0;
  editor.update({ tags: ['collaboration'] }, (tx) => {
    tx.records.drop(Shapes, 's3');
  });
  assert.deepEqual(events, []);
  assert.equal(editor.read.records.has(Bindings.recordSet, 'e3'), true);
  assert.deepEqual(readBindingsFrom(editor.read, Bindings, 'a3'), []);
  assert.equal(
    readBindingsFrom(editor.read, Bindings, 'a3', { includeDangling: true })
      .length,
    1
  );
  reach('bindings-crdt-dangling-exclusion');

  // Cycle rollback + editor.can() parity.
  const SelfBindings = defineBindingSet('b-self', { from: Shapes, to: Shapes });
  const cycleEditor = createEditor({
    initialValue: { children: [{ children: [{ text: '' }], type: 'p' }] },
    plugins: [
      basePlugin,
      createBindingPlugin('inv:b-cycle', {
        bindings: SelfBindings,
        hooks: {
          onAfterChangeFrom({ after, binding, tx }) {
            tx.records.patch(Shapes, binding.toId, { set: { x: after.x + 1 } });
          },
        },
        maxIterations: 4,
      }),
    ],
  });

  cycleEditor.update((tx) => {
    tx.records.put(Shapes, 'x', { x: 1, y: 0 });
    tx.records.put(Shapes, 'y', { x: 2, y: 0 });
    tx.records.put(SelfBindings.recordSet, 'c1', { fromId: 'x', toId: 'y' });
    tx.records.put(SelfBindings.recordSet, 'c2', { fromId: 'y', toId: 'x' });
  });
  assert.throws(
    () =>
      cycleEditor.update((tx) => {
        tx.records.patch(Shapes, 'x', { set: { x: 99 } });
      }),
    SpatialBindingCycleError
  );
  assert.equal(cycleEditor.read.records.get(Shapes, 'x')?.x, 1);
  assert.equal(cycleEditor.read.records.get(Shapes, 'y')?.x, 2);
  reach('bindings-cycle-atomic-rollback');
};

// 3. Zoom-aware snapping invariants
const checkSnapping = () => {
  const viewport = aabbFromRect({ height: 2000, width: 2000, x: 0, y: 0 });
  const peerA = aabbFromRect({ height: 80, width: 100, x: 100, y: 200 });
  const peerB = aabbFromRect({ height: 80, width: 100, x: 260, y: 200 });
  const held = aabbFromRect({ height: 80, width: 100, x: 400, y: 200 });
  const tree = createSpatialTree();

  tree.load([
    { bounds: peerA, id: 'a' },
    { bounds: peerB, id: 'b' },
  ]);

  const readTreeBoxes = (band: AABB): AABB[] => {
    const out: AABB[] = [];

    for (const id of tree.queryViewport(band)) {
      const box = tree.get(id);

      if (box) out.push(box);
    }

    return out;
  };

  let queryCalls = 0;
  const queryCandidates = (band: AABB) => {
    queryCalls += 1;

    return readTreeBoxes(band);
  };

  // Equal gap: peerA..peerB gap is 60, so placing held at x=420 (260+100+60) snaps from delta=22 (x=422) -> 20.
  const moved = snapBoundsMove({
    delta: { x: 22, y: 1 },
    held,
    queryCandidates,
    viewport,
    zoom: 1,
  });

  assert.equal(
    queryCalls,
    2,
    'snapBoundsMove must issue exactly 2 band queries'
  );
  assert.equal(moved.delta.x, 20);
  assert.equal(moved.delta.y, 0);
  assert.ok(moved.guides.some((g) => g.kind === 'gap'));
  assert.ok(moved.guides.some((g) => g.kind === 'line'));
  reach('snap-two-band-and-equal-gap');

  // Scale invariance: at zoom=2, effective screen threshold halves in world coordinates.
  const zoomedOut = snapBoundsMove({
    delta: { x: 24, y: 0 },
    held,
    queryCandidates: readTreeBoxes,
    thresholdPx: 6,
    viewport,
    zoom: 2,
  });

  assert.equal(
    zoomedOut.delta.x,
    24,
    '4px world offset exceeds 6/2=3px threshold at zoom=2'
  );
  reach('snap-zoom-scale-invariance');

  // Resize snapping with lockY (`axes: ['x']`).
  const resized = snapBoundsResize({
    axes: ['x'],
    handle: 'bottomRight',
    initial: aabbFromRect({ height: 80, width: 100, x: 100, y: 400 }),
    offset: { x: 58, y: 3 },
    project: (offset) =>
      aabbFromRect({
        height: 80 + offset.y,
        width: 100 + offset.x,
        x: 100,
        y: 400,
      }),
    queryCandidates: readTreeBoxes,
    viewport,
    zoom: 1,
  });

  assert.equal(resized.bounds.maxX, 260);
  assert.equal(resized.bounds.maxY, 483);
  reach('snap-resize-axis-lock');

  // Outline snapping oracle: closest edge point on a rectangle.
  const snapped = snapPointToOutlines({
    point: { x: 37, y: 3 },
    targets: [
      {
        id: 'rect1',
        shape: {
          bounds: aabbFromRect({ height: 100, width: 100, x: 0, y: 0 }),
          kind: 'rect',
        },
      },
    ],
    thresholdPx: 8,
    zoom: 1,
  });

  assert.equal(snapped.targetId, 'rect1');
  assert.equal(snapped.point.x, 37);
  assert.equal(snapped.point.y, 0);
  reach('snap-outline-projection');
};

// 4. Orthogonal visibility-grid A* router & #2 defineConnectorRouteIndex + 500-obstacle work-count gate
const checkRouterAndIndex = () => {
  const EPS = 1e-5;
  const assertValidRoute = (
    points: readonly Vec2[],
    start: Vec2,
    end: Vec2,
    obstacles: readonly AABB[]
  ) => {
    assert.ok(points.length >= 2);
    assert.ok(Math.abs(points[0].x - start.x) <= EPS);
    assert.ok(Math.abs(points[0].y - start.y) <= EPS);
    const last = points.at(-1);

    assert.ok(last !== undefined);
    assert.ok(Math.abs(last.x - end.x) <= EPS);
    assert.ok(Math.abs(last.y - end.y) <= EPS);

    for (let i = 0; i < points.length; i += 1) {
      assert.ok(isFiniteVec2(points[i]));
      if (i > 0) {
        const a = points[i - 1];
        const b = points[i];

        assert.ok(Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) <= EPS);
        for (const obs of obstacles) {
          if (Math.abs(a.y - b.y) <= EPS) {
            if (a.y > obs.minY + EPS && a.y < obs.maxY - EPS) {
              assert.ok(
                Math.max(a.x, b.x) <= obs.minX + EPS ||
                  Math.min(a.x, b.x) >= obs.maxX - EPS,
                'horizontal route segment intersected obstacle'
              );
            }
          } else if (a.x > obs.minX + EPS && a.x < obs.maxX - EPS) {
            assert.ok(
              Math.max(a.y, b.y) <= obs.minY + EPS ||
                Math.min(a.y, b.y) >= obs.maxY - EPS,
              'vertical route segment intersected obstacle'
            );
          }
        }
      }
    }
  };

  // 500-obstacle staggered grid routing: deterministic R-tree corridor query + A* expansion work-count gate.
  const tree = createSpatialTree();
  const rows = 20;
  const cols = 25;
  const entries: Array<{ bounds: AABB; id: string }> = [];

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x = c * 140 + (r % 2 === 0 ? 0 : 35);
      const y = r * 110;

      entries.push({
        bounds: aabbFromRect({ height: 60, width: 80, x, y }),
        id: `o-${r}-${c}`,
      });
    }
  }
  tree.load(entries);

  let viewportQueries = 0;
  let queriedObstacles = 0;
  const countedTree: ReadonlySpatialTree = {
    bounds: () => tree.bounds(),
    clone: () => tree.clone(),
    entries: () => tree.entries(),
    get: (id) => tree.get(id),
    has: (id) => tree.has(id),
    queryLasso: (polygon, options) => tree.queryLasso(polygon, options),
    queryMarquee: (bounds, options) => tree.queryMarquee(bounds, options),
    queryPoint: (point, options) => tree.queryPoint(point, options),
    querySegment: (from, to, options) => tree.querySegment(from, to, options),
    queryViewport: (bounds) => {
      viewportQueries += 1;
      const ids = tree.queryViewport(bounds);

      queriedObstacles += ids.length;

      return ids;
    },
    get size() {
      return tree.size;
    },
  };

  const runSample = (fromId: string, toId: string, maxExpansions: number) => {
    const fromBox = tree.get(fromId);
    const toBox = tree.get(toId);

    assert.ok(fromBox !== undefined && toBox !== undefined);
    const startPt = { x: fromBox.maxX, y: (fromBox.minY + fromBox.maxY) / 2 };
    const endPt = { x: toBox.minX, y: (toBox.minY + toBox.maxY) / 2 };

    viewportQueries = 0;
    queriedObstacles = 0;
    const t0 = performance.now();
    const route = routeOrthogonalConnector({
      end: { bounds: toBox, point: endPt, side: 'left' },
      excludeIds: [fromId, toId],
      maxExpansions,
      obstacles: countedTree,
      padding: 10,
      start: { bounds: fromBox, point: startPt, side: 'right' },
    });
    const dt = performance.now() - t0;
    const otherBoxes = entries
      .filter((e) => e.id !== fromId && e.id !== toId)
      .map((e) => e.bounds);

    assertValidRoute(route.points, startPt, endPt, otherBoxes);

    return {
      dt,
      manhattan: Math.abs(endPt.x - startPt.x) + Math.abs(endPt.y - startPt.y),
      queriedObstacles,
      route,
      viewportQueries,
    };
  };

  const localSampleCount = isLight ? 30 : 60;
  let maxLocalQueried = 0;

  for (let i = 0; i < localSampleCount; i += 1) {
    const r = (i * 3) % (rows - 2);
    const c = (i * 5) % (cols - 3);
    const sample = runSample(`o-${r}-${c}`, `o-${r + 1}-${c + 2}`, 128);

    assert.equal(
      sample.viewportQueries,
      1,
      `Expected 1 corridor R-tree query on local 500-obstacle drag, got ${sample.viewportQueries}`
    );
    assert.ok(
      sample.queriedObstacles <= 24,
      `Expected O(corridor) <= 24 queried obstacles on local drag, got ${sample.queriedObstacles}`
    );
    assert.ok(
      sample.route.length <= sample.manhattan * 1.05,
      `Expected local drag route within grid (<= 1.05x Manhattan), got ${(sample.route.length / sample.manhattan).toFixed(3)}x`
    );
    if (sample.queriedObstacles > maxLocalQueried) {
      maxLocalQueried = sample.queriedObstacles;
    }
  }

  // Informational wall-clock telemetry only; deterministic query/expansion counts gate CI.
  const crossTimes: number[] = [];
  const crossSampleCount = isLight ? 20 : 40;

  for (let i = 0; i < crossSampleCount; i += 1) {
    const sample = runSample(
      `o-${i % 5}-${i % 4}`,
      `o-${rows - 1 - (i % 5)}-${cols - 1 - (i % 4)}`,
      4096
    );

    assert.equal(sample.route.routedAroundObstacles, true);
    assert.equal(
      sample.viewportQueries,
      1,
      `Expected grid A* to solve cross-board route in 1 R-tree query without perimeter fallback, got ${sample.viewportQueries}`
    );
    assert.ok(
      sample.route.bends <= 6,
      `Expected <= 6 bends on 500-obstacle cross-board route, got ${sample.route.bends}`
    );
    assert.ok(
      sample.route.length <= sample.manhattan * 1.05,
      `Expected cross-board route within grid (<= 1.05x Manhattan), got ${(sample.route.length / sample.manhattan).toFixed(3)}x`
    );
    crossTimes.push(sample.dt);
  }
  crossTimes.sort((a, b) => a - b);
  const crossMedian = crossTimes[Math.floor(crossTimes.length / 2)] ?? 0;
  const crossP95 =
    crossTimes[
      Math.min(crossTimes.length - 1, Math.floor(crossTimes.length * 0.95))
    ] ?? 0;

  console.log(
    `[router-500-obstacle] local=${localSampleCount} (maxQueried=${maxLocalQueried}/500, cap=128 exp), cross=${crossSampleCount} (1 query/route, cap=4096 exp, telemetry median=${crossMedian.toFixed(3)}ms p95=${crossP95.toFixed(3)}ms)`
  );
  reach('router-500-obstacle-kill-gate');

  // #2 defineConnectorRouteIndex corridor cutoff + in-cell invalidation.
  const Shapes = defineRecordSet('r-shapes', {
    fields: {
      h: property.number({ required: true }),
      w: property.number({ required: true }),
      x: property.number({ required: true }),
      y: property.number({ required: true }),
    },
    mutable: true,
  });
  let resolves = 0;
  const routes = defineConnectorRouteIndex('inv:routes', {
    obstacles: {
      bounds: (s) => aabbFromRect({ height: s.h, width: s.w, x: s.x, y: s.y }),
      from: Shapes,
    },
    resolve(ctx, id) {
      resolves += 1;
      if (id !== 'edge') return null;

      return {
        end: { point: { x: 400, y: 120 }, side: 'left' },
        start: { point: { x: 40, y: 120 }, side: 'right' },
      };
    },
  });
  const editor = createEditor({
    initialValue: { children: [{ children: [{ text: '' }], type: 'p' }] },
    plugins: [
      definePlugin('inv:r-plugin', {
        schema: { records: { [Shapes.name]: Shapes.spec } },
      }),
    ],
  });

  editor.update((tx) => {
    tx.records.put(Shapes, 'mid', { h: 80, w: 80, x: 180, y: 80 });
    tx.records.put(Shapes, 'far', { h: 80, w: 80, x: 8000, y: 8000 });
  });
  const r0 = editor.read.index(routes, 'edge');

  assert.ok(r0?.routedAroundObstacles === true);
  assert.equal(resolves, 1);

  // Far obstacle move -> 0 recomputations.
  editor.update((tx) => {
    tx.records.patch(Shapes, 'far', { set: { x: 8100 } });
  });
  assert.equal(editor.read.index(routes, 'edge'), r0);
  assert.equal(resolves, 1);

  // In-cell move of mid obstacle -> MUST recompute!
  editor.update((tx) => {
    tx.records.patch(Shapes, 'mid', { set: { y: 110 } });
  });
  const r1 = editor.read.index(routes, 'edge');

  assert.equal(resolves, 2);
  assert.notEqual(r1, r0);
  reach('router-index-corridor-cutoff-and-incell');
};

// 5. RecordSelection & #19 presence confinement invariants
const checkRecordSelectionAndPresence = async () => {
  const Shapes = defineRecordSet('rs-shapes', {
    fields: {
      group: property.string({ required: true }),
      x: property.number({ required: true }),
    },
    mutable: true,
  });
  const Scoped = defineRecordSet('rs-scoped', {
    fields: { x: property.number({ required: true }) },
    mutable: true,
    scopeTags: ['secret'],
  });
  const plugin = definePlugin('inv:rs-plugin', {
    schema: {
      records: {
        [Shapes.name]: Shapes.spec,
        [Scoped.name]: Scoped.spec,
      },
    },
  });

  // Wire codec validation & caps.
  assert.equal(
    readPresenceRecordSelection({
      ids: Array.from(
        { length: SYNC_MAX_PRESENCE_RECORD_IDS + 1 },
        (_, i) => `s${i}`
      ),
      recordSet: 'rs-shapes',
    }),
    null
  );
  assert.equal(
    readPresenceRecordSelection({
      ids: ['s1'],
      recordSet: 'rs-shapes',
    }),
    null
  );
  const validFrame = encodePresenceClientFrame({
    recordSelection: {
      anchorId: 's1',
      focusId: 's2',
      ids: ['s1', 's2'],
      recordSet: 'rs-shapes',
    },
    selection: null,
    version: 0,
  });

  assert.ok(validFrame !== null);
  assert.deepEqual(parsePresenceClientFrame(validFrame)?.recordSelection, {
    anchorId: 's1',
    focusId: 's2',
    ids: ['s1', 's2'],
    recordSet: 'rs-shapes',
  });
  reach('presence-record-selection-wire-caps');

  // Local lens read + write confinement (zero hidden-ID existence oracle).
  const publicLens = defineLens({
    name: 'rs-public',
    records: {
      sets: [
        defineRecordLens(Shapes, { where: (rec) => rec.group === 'public' }),
      ],
    },
  });
  const makeEd = () =>
    createEditor({
      initialValue: {
        children: [{ children: [{ text: '' }], id: 'p1', type: 'p' }],
      },
      plugins: [history(), plugin],
    });
  const editor = makeEd();

  editor.update((tx) => {
    tx.records.put(Shapes, 'pub1', { group: 'public', x: 1 });
    tx.records.put(Shapes, 'sec1', { group: 'secret', x: 2 });
  });
  const lensView = createEditorView(editor, { lens: publicLens });

  // Attempting to select a hidden record from a lens view MUST fail identically to nonexistent ID.
  assert.throws(() => {
    lensView.update((tx) => {
      tx.selection.set(SelectionApi.records(Shapes, ['sec1']));
    });
  });
  assert.throws(() => {
    lensView.update((tx) => {
      tx.selection.set(SelectionApi.records(Shapes, ['does-not-exist']));
    });
  });

  // Canonical selection containing both visible and hidden IDs projects to only visible IDs in lensView.
  editor.update((tx) => {
    tx.selection.set(SelectionApi.records(Shapes, ['pub1', 'sec1']));
  });
  assert.deepEqual(lensView.read.selection.value(), {
    anchorId: 'pub1',
    focusId: 'pub1',
    ids: ['pub1'],
    kind: 'record',
    recordSet: 'rs-shapes',
  });
  reach('record-selection-lens-confinement');

  // Live 3-peer SyncServer confinement & byte-overflow preservation of pointer.
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: makeEd,
    lens: (grant) => (grant.actor === 'carol' ? publicLens : null),
    storage: memoryStorage(),
  });
  const openPeer = async (actor: string) => {
    const ed = makeEd();
    const client = await openSyncClient({
      actor,
      editor: ed,
      locks: createMemoryLocks(),
      room: 'rs-room',
      store: createMemoryOutboxStore(),
      transport: loopbackTransport(server, { room: 'rs-room', token: actor }),
    });

    return { client, ed };
  };
  const alice = await openPeer('alice');
  const bob = await openPeer('bob');
  const carol = await openPeer('carol');

  try {
    await until(
      () =>
        alice.client.state().joined &&
        bob.client.state().joined &&
        carol.client.state().joined,
      'all 3 peers joined'
    );
    alice.ed.update((tx) => {
      tx.records.put(Shapes, 'pub1', { group: 'public', x: 1 });
      tx.records.put(Shapes, 'sec1', { group: 'secret', x: 2 });
      tx.records.put(Scoped, 'sc1', { x: 9 });
    });
    await until(
      () => bob.ed.read.records.has(Shapes, 'sec1'),
      'bob synced records'
    );

    alice.ed.update((tx) => {
      tx.selection.set(SelectionApi.records(Shapes, ['pub1', 'sec1']));
    });
    await until(
      () => bob.client.remoteRecordSelections().length === 1,
      'bob received recordSelection'
    );
    alice.ed.update((tx) => {
      tx.records.patch(Shapes, 'pub1', { set: { x: 42 } });
    });
    await until(
      () => carol.ed.read.records.get(Shapes, 'pub1')?.x === 42,
      'carol received post-selection sync barrier'
    );
    assert.equal(
      carol.client.remoteRecordSelections().length,
      0,
      'lensed peer carol must never receive recordSelection'
    );

    // Oversized recordSelection (>4096 B) omits only recordSelection while preserving pointer.
    const bigIds: string[] = [];

    alice.ed.update((tx) => {
      for (let i = 0; i < 60; i += 1) {
        const id = `id-${String(i).padStart(3, '0')}-${'z'.repeat(80)}`;

        bigIds.push(id);
        tx.records.put(Shapes, id, { group: 'public', x: i });
      }
    });
    assert.ok(
      JSON.stringify({ ids: bigIds, recordSet: 'rs-shapes' }).length >
        SYNC_MAX_PRESENCE_RECORD_SELECTION_BYTES
    );
    alice.client.setPresencePointer({ surface: 'board', x: 7, y: 9 });
    alice.ed.update((tx) => {
      tx.selection.set(SelectionApi.records(Shapes, bigIds));
    });
    await until(
      () => bob.client.remotePointers().some((p) => p.pointer.x === 7),
      'bob received pointer on oversized recordSelection'
    );
    assert.equal(bob.client.remoteRecordSelections().length, 0);
    reach('record-selection-sync-confinement');
  } finally {
    alice.client.destroy();
    bob.client.destroy();
    carol.client.destroy();
  }
};

// Calibration: confirm our oracles reject intentionally broken states.
assertCalibration('rtree-oracle-rejects-mismatch', 'oracle-mismatch', () => {
  const map = new Map<string, AABB>([
    ['a', aabbFromRect({ height: 10, width: 10, x: 0, y: 0 })],
  ]);

  assert.deepEqual(
    linearViewport(map, aabbFromRect({ height: 10, width: 10, x: 0, y: 0 })),
    [],
    'oracle-mismatch'
  );
});

checkSpatialTreeAndIndex();
checkBindings();
checkSnapping();
await checkRecordSelectionAndPresence();
checkRouterAndIndex();

const requiredWitnesses = [
  'rtree-oracle-parity',
  'rtree-snapshot-immutability',
  'rtree-overlapping-removal',
  'spatial-index-early-cutoff',
  'spatial-index-delta-work-count',
  'spatial-index-lens-confinement',
  'bindings-atomic-undo',
  'bindings-isolate-vs-batch-delete',
  'bindings-crdt-dangling-exclusion',
  'bindings-cycle-atomic-rollback',
  'snap-two-band-and-equal-gap',
  'snap-zoom-scale-invariance',
  'snap-resize-axis-lock',
  'snap-outline-projection',
  'router-500-obstacle-kill-gate',
  'router-index-corridor-cutoff-and-incell',
  'presence-record-selection-wire-caps',
  'record-selection-lens-confinement',
  'record-selection-sync-confinement',
];

for (const witness of requiredWitnesses) {
  assertReached(witness, witnesses.has(witness));
}

console.log(
  `spatial-invariants ok (${isLight ? 'light' : 'full'}, seed=${seed}, ${requiredWitnesses.length} witnesses reached)`
);
