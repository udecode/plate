import { Database } from 'bun:sqlite';

import fc from 'fast-check';

import type { EditorJsonValue } from '../src/interfaces/json';
import {
  type DocId,
  type DocSummary,
  parseDocId,
} from '../src/workspace/index';
import {
  compileFts5Query,
  createWorkspaceQueryStore,
  createWorkspaceQueryWorkerClient,
  createWorkspaceQueryWorkerHost,
  evaluateRecordFilter,
  type JoinedQueryRow,
  type LiveQuerySpec,
  type QueryMessagePortLike,
  type QueryRecordRow,
  type RecordAggregateGroup,
  type SqliteQueryDriver,
  type SqliteRow,
  type SqliteStatement,
  type SqliteValue,
} from '../src/workspace/query/index';
import { encodeAggregateGroupKey } from '../src/workspace/query/ivm/aggregate';
import type { IvmWorkCounter } from '../src/workspace/query/ivm/btree';
import { createLiveViewHost } from '../src/workspace/query/ivm/host';
import { compileLiveQueryPipeline } from '../src/workspace/query/ivm/plan';
import {
  encodeSourceKey,
  normalizeLiveQuerySpec,
} from '../src/workspace/query/ivm/plan-normalize';
import {
  encodeRecordPrimaryKey,
  jsonDeepEqual,
} from '../src/workspace/query/ivm/values';
import { createZSetTable } from '../src/workspace/query/ivm/zset';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_206;

const createBunBatchDriver = (db: Database): SqliteQueryDriver =>
  Object.freeze({
    batch: (statements: readonly SqliteStatement[]) => {
      const tx = db.transaction(() => {
        for (const stmt of statements) {
          db.query(stmt.sql).run(...((stmt.params ?? []) as never[]));
        }
      });

      tx();
    },
    exec: (sql: string, params: readonly SqliteValue[] = []) => {
      db.query(sql).run(...(params as never[]));
    },
    query: <TRow extends SqliteRow = SqliteRow>(
      sql: string,
      params: readonly SqliteValue[] = []
    ) => db.query(sql).all(...(params as never[])) as readonly TRow[],
  });

const assert = (cond: boolean, message: string): void => {
  if (!cond) {
    throw new Error(`workspace-ivm-invariants failed: ${message}`);
  }
};

const mustDocId = (raw: string): DocId => {
  const id = parseDocId(raw);

  if (id === null) throw new Error(`Invalid test doc id: ${raw}`);

  return id;
};

const makeDocSummary = (
  id: DocId,
  title: string,
  properties: Readonly<Record<string, EditorJsonValue>> = {},
  extras: Partial<DocSummary> = {}
): DocSummary =>
  Object.freeze({
    aliases: extras.aliases ?? Object.freeze([]),
    ...(extras.collection !== undefined
      ? { collection: extras.collection }
      : {}),
    id,
    links: extras.links ?? Object.freeze([]),
    properties: Object.freeze(properties),
    summaryRevision: extras.summaryRevision ?? 1,
    tags: extras.tags ?? Object.freeze([]),
    title,
  });

const createInMemoryPortPair = (): readonly [
  QueryMessagePortLike,
  QueryMessagePortLike,
] => {
  type Listener = (event: Readonly<{ data?: unknown }>) => void;
  const listenersA = new Set<Listener>();
  const listenersB = new Set<Listener>();

  const makePort = (
    own: Set<Listener>,
    peer: Set<Listener>
  ): QueryMessagePortLike => ({
    addEventListener: (type, listener) => {
      if (type === 'message') own.add(listener);
    },
    postMessage: (message) => {
      const cloned = structuredClone(message);

      queueMicrotask(() => {
        for (const l of [...peer]) l({ data: cloned });
      });
    },
    removeEventListener: (type, listener) => {
      if (type === 'message') own.delete(listener);
    },
  });

  return [makePort(listenersA, listenersB), makePort(listenersB, listenersA)];
};

// --- Independent Batch Reference Oracle (never calls ivm/* operators) ---

interface GroundTruthState {
  docs: Map<DocId, DocSummary>;
  projects: Map<string, QueryRecordRow>;
  tasks: Map<string, QueryRecordRow>;
}

const codePointCmp = (a: string, b: string): number => {
  let i = 0;
  let j = 0;

  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i) ?? 0;
    const cb = b.codePointAt(j) ?? 0;

    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xff_ff ? 2 : 1;
    j += cb > 0xff_ff ? 2 : 1;
  }

  return i < a.length ? 1 : j < b.length ? -1 : 0;
};

const batchJoinedTasksLeftProjectsDocs = (
  state: GroundTruthState,
  limit: number,
  offset: number
): { items: readonly JoinedQueryRow[]; totalCount: number } => {
  const tasks = [...state.tasks.values()].filter(
    (t) => t.data.status !== 'archived'
  );
  const projects = [...state.projects.values()];
  const joined: Array<{
    base: QueryRecordRow;
    doc: DocSummary | null;
    key: string;
    project: QueryRecordRow | null;
  }> = [];

  for (const task of tasks) {
    const baseKey = JSON.stringify([task.docId, task.recordSet, task.recordId]);
    const rawRefs = task.data.projectIds;
    const refIds: string[] = [];

    if (Array.isArray(rawRefs)) {
      const seen = new Set<string>();

      for (const item of rawRefs) {
        if (typeof item === 'string' && !seen.has(item)) {
          seen.add(item);
          refIds.push(item);
        }
      }
    } else if (typeof rawRefs === 'string') {
      refIds.push(rawRefs);
    }

    const matchedProjects = projects.filter((p) => refIds.includes(p.recordId));
    const step1: Array<{ key: string; project: QueryRecordRow | null }> =
      matchedProjects.length > 0
        ? matchedProjects.map((p) => ({
            key: JSON.stringify([
              baseKey,
              JSON.stringify([p.docId, p.recordSet, p.recordId]),
            ]),
            project: p,
          }))
        : [{ key: JSON.stringify([baseKey, null]), project: null }];

    for (const s1 of step1) {
      const doc = state.docs.get(task.docId) ?? null;
      const fullKey = JSON.stringify([s1.key, doc ? doc.id : null]);

      joined.push({ base: task, doc, key: fullKey, project: s1.project });
    }
  }

  // Sort by base.data.priority DESC (nulls last), tie-break by key DESC (matching orderBy[0].direction = 'desc').
  joined.sort((a, b) => {
    const ap =
      typeof a.base.data.priority === 'number' ? a.base.data.priority : null;
    const bp =
      typeof b.base.data.priority === 'number' ? b.base.data.priority : null;

    if (ap === null && bp !== null) return 1;
    if (ap !== null && bp === null) return -1;
    if (ap !== null && bp !== null && ap !== bp) return bp - ap;

    return codePointCmp(b.key, a.key);
  });

  const sliced = joined
    .slice(offset, offset + limit)
    .map((entry): JoinedQueryRow => ({
      base: entry.base,
      joined: { doc: entry.doc, project: entry.project },
      key: entry.key,
    }));

  return { items: sliced, totalCount: joined.length };
};

const batchAggregateByStatus = (
  state: GroundTruthState
): readonly RecordAggregateGroup[] => {
  const byGroup = new Map<
    string,
    {
      count: number;
      distinctOwners: Set<string>;
      groupKey: EditorJsonValue | undefined;
      minMaxNums: number[];
      minMaxStrs: string[];
      nums: number[];
      presentNotes: number;
    }
  >();

  for (const task of state.tasks.values()) {
    const gk = Object.hasOwn(task.data, 'status')
      ? task.data.status
      : undefined;
    const gStr =
      gk === undefined
        ? 'u'
        : gk === null
          ? 'n'
          : typeof gk === 'boolean'
            ? `b:${gk ? 1 : 0}`
            : typeof gk === 'number'
              ? `d:${gk === 0 ? 0 : gk}`
              : `s:${JSON.stringify(gk)}`;
    let g = byGroup.get(gStr);

    if (!g) {
      g = {
        count: 0,
        distinctOwners: new Set(),
        groupKey: gk,
        minMaxNums: [],
        minMaxStrs: [],
        nums: [],
        presentNotes: 0,
      };
      byGroup.set(gStr, g);
    }
    g.count += 1;
    if (Object.hasOwn(task.data, 'note')) {
      g.presentNotes += 1;
    }
    if (Object.hasOwn(task.data, 'owner')) {
      const ov = task.data.owner;

      g.distinctOwners.add(
        ov === null
          ? 'n'
          : typeof ov === 'boolean'
            ? `b:${ov ? 1 : 0}`
            : typeof ov === 'number'
              ? `d:${ov === 0 ? 0 : ov}`
              : `s:${JSON.stringify(ov)}`
      );
    }
    if (
      typeof task.data.points === 'number' &&
      Number.isFinite(task.data.points)
    ) {
      g.nums.push(task.data.points);
      g.minMaxNums.push(task.data.points);
    } else if (typeof task.data.points === 'string') {
      g.minMaxStrs.push(task.data.points);
    }
  }

  const out: RecordAggregateGroup[] = [];

  for (const g of byGroup.values()) {
    const sum =
      g.nums.length === 0 ? null : g.nums.reduce((acc, v) => acc + v, 0);
    const avg = sum === null ? null : sum / g.nums.length;
    const minVal =
      g.minMaxNums.length > 0
        ? Math.min(...g.minMaxNums)
        : g.minMaxStrs.length > 0
          ? ([...g.minMaxStrs].sort(codePointCmp)[0] ?? null)
          : null;
    const maxVal =
      g.minMaxStrs.length > 0
        ? ([...g.minMaxStrs].sort(codePointCmp).at(-1) ?? null)
        : g.minMaxNums.length > 0
          ? Math.max(...g.minMaxNums)
          : null;

    out.push({
      count: g.count,
      groupKeys: [g.groupKey === undefined ? null : g.groupKey],
      groupingMask: 0,
      key: encodeAggregateGroupKey(0, [g.groupKey]),
      metrics: {
        avgPoints: avg,
        distinctOwners: g.distinctOwners.size,
        maxPoints: maxVal,
        minPoints: minVal,
        noteCount: g.presentNotes,
        sumPoints: sum,
      },
      missingMask: g.groupKey === undefined ? 1 : 0,
    });
  }

  const readVal = (g: RecordAggregateGroup): EditorJsonValue | undefined =>
    (g.missingMask & 1) !== 0 ? undefined : (g.groupKeys[0] ?? null);

  const rank = (v: EditorJsonValue | undefined): number => {
    if (v === undefined) return 0;
    if (v === null) return 1;
    if (v === false) return 2;
    if (v === true) return 3;
    if (typeof v === 'number') return 4;
    if (typeof v === 'string') return 5;

    return 6;
  };

  out.sort((a, b) => {
    const va = readVal(a);
    const vb = readVal(b);
    const ra = rank(va);
    const rb = rank(vb);

    if (ra !== rb) return ra - rb;
    if (ra === 4) return (va as number) - (vb as number);
    if (ra === 5) {
      return codePointCmp(va as string, vb as string);
    }

    return 0;
  });

  return out;
};

// --- Invariant 1: Differential Random Mutation Fuzzing vs Independent Batch Oracle ---

async function verifyDifferentialIvmEquivalence(): Promise<void> {
  const db = new Database(':memory:');
  const store = await createWorkspaceQueryStore({
    driver: createBunBatchDriver(db),
    fts: true,
  });

  const truth: GroundTruthState = {
    docs: new Map(),
    projects: new Map(),
    tasks: new Map(),
  };

  const docIds = Array.from({ length: 6 }, (_, i) => mustDocId(`d-${i}`));
  const projIds = ['p1', 'p2', 'p3', 'p4'];
  const taskIds = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'];

  const joinSpec: LiveQuerySpec = {
    from: {
      kind: 'records',
      recordSet: 'tasks',
      where: { field: 'data.status', op: 'neq', value: 'archived' },
    },
    joins: [
      {
        as: 'project',
        kind: 'left',
        leftField: 'base.data.projectIds',
        leftMulti: true,
        right: { kind: 'records', recordSet: 'projects' },
        rightField: 'recordId',
      },
      {
        as: 'doc',
        kind: 'left',
        leftField: 'base.docId',
        right: { kind: 'docs' },
        rightField: 'id',
      },
    ],
    limit: 12,
    offset: 1,
    orderBy: [
      { direction: 'desc', field: 'base.data.priority', nulls: 'last' },
    ],
  };

  const aggSpec: LiveQuerySpec = {
    aggregate: {
      aggregates: [
        { as: 'noteCount', field: 'data.note', fn: 'count' },
        { as: 'distinctOwners', field: 'data.owner', fn: 'countDistinct' },
        { as: 'sumPoints', field: 'data.points', fn: 'sum' },
        { as: 'avgPoints', field: 'data.points', fn: 'avg' },
        { as: 'minPoints', field: 'data.points', fn: 'min' },
        { as: 'maxPoints', field: 'data.points', fn: 'max' },
      ],
      groupBy: ['data.status'],
    },
    from: { kind: 'records', recordSet: 'tasks' },
  };

  const ungroupedSpec: LiveQuerySpec = {
    aggregate: {
      aggregates: [
        { as: 'total', fn: 'count' },
        { as: 'sumPoints', field: 'data.points', fn: 'sum' },
      ],
    },
    from: { kind: 'records', recordSet: 'tasks' },
  };

  const joinView = store.watch(joinSpec);
  const aggView = store.watch(aggSpec);
  const ungroupedView = store.watch(ungroupedSpec);

  const [j0, a0, u0] = await Promise.all([
    joinView.ready(),
    aggView.ready(),
    ungroupedView.ready(),
  ]);

  assert(j0.data?.length === 0 && j0.totalCount === 0, 'initial join empty');
  assert(a0.data?.length === 0, 'initial grouped aggregate empty');
  assert(
    u0.data?.length === 1 &&
      u0.data[0]?.count === 0 &&
      u0.data[0]?.metrics.sumPoints === null,
    'initial ungrouped aggregate emits 1 empty row'
  );
  assertReached('ungrouped-empty-row', true);

  let sawMatch = false;
  let sawNullMatch = false;
  let sawMultiDedup = false;
  let sawChained3Way = false;
  let sawMinMaxRetract = false;
  let sawMixedDistinct = false;
  let prevMinMax: EditorJsonValue | null = null;

  const opArb = fc.oneof(
    fc.record({
      docIdx: fc.integer({ max: docIds.length - 1, min: 0 }),
      kind: fc.constant('upsert-task' as const),
      note: fc.option(fc.constantFrom(null, 'hi', 'yo'), { nil: undefined }),
      owner: fc.constantFrom<EditorJsonValue>(
        false,
        0,
        '0',
        null,
        'alice',
        'bob'
      ),
      points: fc.constantFrom<EditorJsonValue>(
        1,
        5,
        10,
        -3,
        'alpha',
        'zeta',
        true,
        null
      ),
      priority: fc.constantFrom<EditorJsonValue>(1, 2, 3, null),
      projectIds: fc.constantFrom<EditorJsonValue>(
        ['p1', 'p1', null],
        ['p2', 'p3'],
        [],
        'p4',
        ['missing']
      ),
      status: fc.constantFrom<EditorJsonValue>(
        'open',
        'done',
        'archived',
        null
      ),
      taskIdx: fc.integer({ max: taskIds.length - 1, min: 0 }),
    }),
    fc.record({
      docIdx: fc.integer({ max: docIds.length - 1, min: 0 }),
      kind: fc.constant('delete-task' as const),
      taskIdx: fc.integer({ max: taskIds.length - 1, min: 0 }),
    }),
    fc.record({
      docIdx: fc.integer({ max: docIds.length - 1, min: 0 }),
      kind: fc.constant('upsert-project' as const),
      name: fc.constantFrom('Core', 'Web', 'Mobile', 'AI'),
      projIdx: fc.integer({ max: projIds.length - 1, min: 0 }),
    }),
    fc.record({
      docIdx: fc.integer({ max: docIds.length - 1, min: 0 }),
      kind: fc.constant('delete-project' as const),
      projIdx: fc.integer({ max: projIds.length - 1, min: 0 }),
    }),
    fc.record({
      docIdx: fc.integer({ max: docIds.length - 1, min: 0 }),
      kind: fc.constant('remove-doc' as const),
    }),
    fc.record({
      docIdx: fc.integer({ max: docIds.length - 1, min: 0 }),
      kind: fc.constant('invalidate-doc' as const),
    }),
    fc.record({
      kind: fc.constant('clear' as const),
    })
  );

  const steps = isLight ? 45 : 140;
  const ops = [
    // Deterministic boundary seed guaranteeing left-multi duplicate dedup & 3-way match reachability past offset: 1.
    { docIdx: 0, kind: 'upsert-project' as const, name: 'Core', projIdx: 0 },
    {
      docIdx: 0,
      kind: 'upsert-task' as const,
      note: null,
      owner: false,
      points: 10,
      priority: 3,
      projectIds: ['p1', 'p1', null] as EditorJsonValue,
      status: 'open' as EditorJsonValue,
      taskIdx: 0,
    },
    {
      docIdx: 1,
      kind: 'upsert-task' as const,
      note: 'seed2',
      owner: 'alice',
      points: 20,
      priority: 2,
      projectIds: ['p1'] as EditorJsonValue,
      status: 'open' as EditorJsonValue,
      taskIdx: 1,
    },
    ...fc.sample(opArb, { numRuns: steps, seed }),
  ];

  for (let stepIdx = 0; stepIdx < ops.length; stepIdx += 1) {
    const op = ops[stepIdx];

    if (op.kind === 'clear') {
      truth.docs.clear();
      truth.tasks.clear();
      truth.projects.clear();
      await store.ingest({ clear: true });
    } else if (op.kind === 'remove-doc') {
      const docId = docIds[op.docIdx];

      truth.docs.delete(docId);
      for (const [k, row] of truth.tasks) {
        if (row.docId === docId) truth.tasks.delete(k);
      }
      for (const [k, row] of truth.projects) {
        if (row.docId === docId) truth.projects.delete(k);
      }
      await store.ingest({ removes: [docId] });
    } else if (op.kind === 'invalidate-doc') {
      const docId = docIds[op.docIdx];
      const summary = makeDocSummary(docId, `Invalidated ${stepIdx}`);

      truth.docs.set(docId, summary);
      for (const [k, row] of truth.tasks) {
        if (row.docId === docId) truth.tasks.delete(k);
      }
      for (const [k, row] of truth.projects) {
        if (row.docId === docId) truth.projects.delete(k);
      }
      await store.ingest({ invalidateContent: [summary] });
    } else if (op.kind === 'upsert-task') {
      const docId = docIds[op.docIdx];
      const recordId = taskIds[op.taskIdx];
      const summary =
        truth.docs.get(docId) ?? makeDocSummary(docId, `Doc ${docId}`);

      truth.docs.set(docId, summary);
      const data: Record<string, EditorJsonValue> = {
        owner: op.owner,
        points: op.points,
        priority: op.priority,
        projectIds: op.projectIds,
        status: op.status,
      };

      if (op.note !== undefined) data.note = op.note;
      const pk = encodeRecordPrimaryKey(docId, 'tasks', recordId);

      truth.tasks.set(pk, { data, docId, recordId, recordSet: 'tasks' });
      if (Array.isArray(op.projectIds) && op.projectIds.length === 3) {
        sawMultiDedup = true;
      }
      await store.ingest({
        upserts: [
          {
            recordSync: { kind: 'ops', ops: { tasks: { [recordId]: data } } },
            summary,
          },
        ],
      });
    } else if (op.kind === 'delete-task') {
      const docId = docIds[op.docIdx];
      const recordId = taskIds[op.taskIdx];
      const summary =
        truth.docs.get(docId) ?? makeDocSummary(docId, `Doc ${docId}`);

      truth.docs.set(docId, summary);
      truth.tasks.delete(encodeRecordPrimaryKey(docId, 'tasks', recordId));
      await store.ingest({
        upserts: [
          {
            recordSync: { kind: 'ops', ops: { tasks: { [recordId]: null } } },
            summary,
          },
        ],
      });
    } else if (op.kind === 'upsert-project') {
      const docId = docIds[op.docIdx];
      const recordId = projIds[op.projIdx];
      const summary =
        truth.docs.get(docId) ?? makeDocSummary(docId, `Doc ${docId}`);

      truth.docs.set(docId, summary);
      const data: Record<string, EditorJsonValue> = { name: op.name };

      truth.projects.set(encodeRecordPrimaryKey(docId, 'projects', recordId), {
        data,
        docId,
        recordId,
        recordSet: 'projects',
      });
      await store.ingest({
        upserts: [
          {
            recordSync: {
              kind: 'ops',
              ops: { projects: { [recordId]: data } },
            },
            summary,
          },
        ],
      });
    } else if (op.kind === 'delete-project') {
      const docId = docIds[op.docIdx];
      const recordId = projIds[op.projIdx];
      const summary =
        truth.docs.get(docId) ?? makeDocSummary(docId, `Doc ${docId}`);

      truth.docs.set(docId, summary);
      truth.projects.delete(
        encodeRecordPrimaryKey(docId, 'projects', recordId)
      );
      await store.ingest({
        upserts: [
          {
            recordSync: {
              kind: 'ops',
              ops: { projects: { [recordId]: null } },
            },
            summary,
          },
        ],
      });
    }

    // Compare live IVM join view vs independent batch oracle!
    const expectedJoin = batchJoinedTasksLeftProjectsDocs(truth, 12, 1);
    const liveJoin = joinView.snapshot();

    assert(liveJoin.status === 'ready', `step ${stepIdx}: join not ready`);
    assert(
      liveJoin.totalCount === expectedJoin.totalCount,
      `step ${stepIdx}: join totalCount mismatch live=${liveJoin.totalCount} expected=${expectedJoin.totalCount}`
    );
    assert(
      jsonDeepEqual(liveJoin.data, expectedJoin.items),
      `step ${stepIdx}: join items mismatch`
    );

    for (const row of (liveJoin.data ?? []) as readonly JoinedQueryRow[]) {
      if (row.joined.project !== null) {
        sawMatch = true;
        if (row.joined.doc !== null) sawChained3Way = true;
      } else {
        sawNullMatch = true;
      }
    }

    // Compare live IVM aggregate vs independent batch oracle AND SQLite aggregateRecords!
    const expectedAgg = batchAggregateByStatus(truth);
    const liveAgg = aggView.snapshot();

    assert(liveAgg.status === 'ready', `step ${stepIdx}: agg not ready`);
    assert(
      jsonDeepEqual(liveAgg.data, expectedAgg),
      `step ${stepIdx}: agg mismatch live=${JSON.stringify(liveAgg.data)} expected=${JSON.stringify(expectedAgg)}`
    );

    // Every 5th step, also verify exact SQLite aggregateRecords parity (including countDistinct!).
    if (stepIdx % 5 === 0) {
      const sqlAgg = await store.aggregateRecords({
        aggregates: [
          { as: 'noteCount', field: 'data.note', fn: 'count' },
          { as: 'distinctOwners', field: 'data.owner', fn: 'countDistinct' },
          { as: 'sumPoints', field: 'data.points', fn: 'sum' },
          { as: 'avgPoints', field: 'data.points', fn: 'avg' },
          { as: 'minPoints', field: 'data.points', fn: 'min' },
          { as: 'maxPoints', field: 'data.points', fn: 'max' },
        ],
        groupBy: ['data.status'],
        recordSet: 'tasks',
      });

      assert(
        jsonDeepEqual(sqlAgg.groups, expectedAgg),
        `step ${stepIdx}: SQLite aggregateRecords mismatch sql=${JSON.stringify(sqlAgg.groups)} expected=${JSON.stringify(expectedAgg)}`
      );
    }

    const curMax = expectedAgg[0]?.metrics.maxPoints ?? null;

    if (prevMinMax !== null && curMax !== prevMinMax) {
      sawMinMaxRetract = true;
    }
    prevMinMax = curMax;
    if (expectedAgg.some((g) => Number(g.metrics.distinctOwners ?? 0) >= 2)) {
      sawMixedDistinct = true;
    }
  }

  // Calibration: confirm our batch oracle rejects a deliberately corrupted row!
  assertCalibration(
    'batch-join-oracle-rejects-corrupted-count',
    'corrupted count must fail',
    () => {
      const exp = batchJoinedTasksLeftProjectsDocs(truth, 12, 1);

      assert(exp.totalCount === -1, 'corrupted count must fail');
    }
  );

  assertReached('left-join-match', sawMatch);
  assertReached('left-join-null', sawNullMatch);
  assertReached('left-multi-dedup', sawMultiDedup);
  assertReached('chained-3-way-join', sawChained3Way);
  assertReached('minmax-extremum-retract', sawMinMaxRetract);
  assertReached('count-distinct-mixed-types', sawMixedDistinct);

  joinView.close();
  aggView.close();
  ungroupedView.close();
  await store.close();
  db.close();
  console.log(
    `[ok] differential IVM equivalence (${steps} random ops across 3-way LEFT+multi join, grouped/ungrouped aggregates, and SQLite countDistinct parity)`
  );
}

// --- Invariant 2: Exact Shewchuk Summation (Cancellation + 1e308 Overflow Recovery) ---

async function verifyExactArithmeticAndDuplicateBatchNetDiff(): Promise<void> {
  const db = new Database(':memory:');
  const store = await createWorkspaceQueryStore({
    driver: createBunBatchDriver(db),
    fts: false,
  });

  const view = store.watch({
    aggregate: {
      aggregates: [
        { as: 's', field: 'data.x', fn: 'sum' },
        { as: 'a', field: 'data.x', fn: 'avg' },
        { as: 'cd', field: 'data.v', fn: 'countDistinct' },
      ],
    },
    from: { kind: 'records', recordSet: 'nums' },
  });

  await view.ready();
  const d1 = mustDocId('num-doc');
  const s1 = makeDocSummary(d1, 'Nums');

  // Test 1: Catastrophic cancellation (+1e16, +1, -1e16 -> exact 1!).
  await store.ingest({
    upserts: [
      {
        recordSync: {
          kind: 'ops',
          ops: {
            nums: {
              a: { v: false, x: 1e16 },
              b: { v: 0, x: 1 },
              c: { v: '0', x: 1 },
            },
          },
        },
        summary: s1,
      },
    ],
  });
  await store.ingest({
    upserts: [
      {
        recordSync: { kind: 'ops', ops: { nums: { a: null } } },
        summary: s1,
      },
    ],
  });

  const snap1 = view.snapshot();

  assert(
    snap1.data?.[0]?.metrics.s === 2 && snap1.data?.[0]?.metrics.cd === 2,
    `Shewchuk cancellation failed: got ${JSON.stringify(snap1.data)}`
  );
  assertReached('shewchuk-cancellation', true);

  // Test 2: 1e308 overflow + retraction recovers finite exact sum (never poisoned with NaN!).
  await store.ingest({
    upserts: [
      {
        recordSync: {
          kind: 'replace',
          records: {
            nums: {
              r1: { x: 1e308 },
              r2: { x: 1e308 },
            },
          },
        },
        summary: s1,
      },
    ],
  });
  await store.ingest({
    upserts: [
      {
        recordSync: { kind: 'ops', ops: { nums: { r2: null } } },
        summary: s1,
      },
    ],
  });

  const snap2 = view.snapshot();

  assert(
    snap2.data?.[0]?.metrics.s === 1e308 &&
      snap2.data?.[0]?.metrics.a === 1e308,
    `1e308 overflow recovery failed: got ${JSON.stringify(snap2.data)}`
  );

  // Test 2b: Pre-overflow small-value retractions, MAX_VALUE + 1e293, 30x +/-1e308 + 42, and signed overflow cancellation.
  await store.ingest({
    upserts: [
      {
        recordSync: {
          kind: 'replace',
          records: {
            nums: {
              a: { x: 3 },
              b: { x: 5 },
              c: { x: 1e308 },
              d: { x: 1e308 },
            },
          },
        },
        summary: s1,
      },
    ],
  });
  await store.ingest({
    upserts: [
      {
        recordSync: {
          kind: 'ops',
          ops: { nums: { a: null, c: null, d: null } },
        },
        summary: s1,
      },
    ],
  });
  assert(
    view.snapshot().data?.[0]?.metrics.s === 5 &&
      view.snapshot().data?.[0]?.metrics.a === 5,
    `Pre-overflow retraction failed: got ${JSON.stringify(view.snapshot().data)}`
  );

  await store.ingest({
    upserts: [
      {
        recordSync: {
          kind: 'replace',
          records: { nums: { a: { x: Number.MAX_VALUE }, b: { x: 1e293 } } },
        },
        summary: s1,
      },
    ],
  });
  await store.ingest({
    upserts: [
      {
        recordSync: { kind: 'ops', ops: { nums: { a: null } } },
        summary: s1,
      },
    ],
  });
  assert(
    view.snapshot().data?.[0]?.metrics.s === 1e293,
    `MAX_VALUE + 1e293 retraction failed: got ${JSON.stringify(view.snapshot().data)}`
  );

  const manyExtremes: Record<string, { x: number }> = { base: { x: 42 } };

  for (let i = 0; i < 30; i += 1) {
    manyExtremes[`p${i}`] = { x: 1e308 };
    manyExtremes[`n${i}`] = { x: -1e308 };
  }
  await store.ingest({
    upserts: [
      {
        recordSync: { kind: 'replace', records: { nums: manyExtremes } },
        summary: s1,
      },
    ],
  });
  assert(
    view.snapshot().data?.[0]?.metrics.s === 42,
    `30x +/-1e308 + 42 failed: got ${JSON.stringify(view.snapshot().data)}`
  );
  assertReached('shewchuk-overflow-retract', true);

  // Test 3b: Large clear (>130k rows) never overflows JS call stack in ZSetTable/LiveViewHost.
  const bulkCount = isLight ? 15_000 : 135_000;
  const bulkRecords: Record<string, { x: number }> = {};

  for (let i = 0; i < bulkCount; i += 1) {
    bulkRecords[`b${i}`] = { x: 1 };
  }
  await store.ingest({
    upserts: [
      {
        recordSync: { kind: 'replace', records: { nums: bulkRecords } },
        summary: s1,
      },
    ],
  });
  assert(
    view.snapshot().data?.[0]?.count === bulkCount,
    `Bulk insert count failed: expected ${bulkCount}, got ${String(view.snapshot().data?.[0]?.count)}`
  );
  await store.ingest({ clear: true });
  assert(
    view.snapshot().status === 'ready' &&
      view.snapshot().data?.[0]?.count === 0,
    `Bulk clear (${bulkCount} rows) left live view stale: ${JSON.stringify(view.snapshot().data)}`
  );

  // Test 3: Duplicate docId within a single ingest() batch (`remove + replace(1) + replace(2)` -> net 2).
  await store.ingest({
    removes: [d1],
    upserts: [
      {
        recordSync: { kind: 'replace', records: { nums: { k1: { x: 10 } } } },
        summary: s1,
      },
      {
        recordSync: { kind: 'replace', records: { nums: { k1: { x: 25 } } } },
        summary: s1,
      },
    ],
  });

  const snap3 = view.snapshot();

  assert(
    snap3.data?.[0]?.count === 1 && snap3.data?.[0]?.metrics.s === 25,
    `Intra-batch net diff failed: got ${JSON.stringify(snap3.data)}`
  );

  view.close();
  await store.close();
  db.close();
  console.log(
    '[ok] exact Shewchuk summation (1e16 cancellation + 1e308 overflow recovery) & intra-batch net diff'
  );
}

// --- Invariant 3: Native FTS5 fields, orderBy, offset, and Recursive CTE queryHierarchy ---

async function verifyNativeFtsAndHierarchy(): Promise<void> {
  for (const withGc of [false, true]) {
    const db = new Database(':memory:');
    const store = await createWorkspaceQueryStore({
      driver: createBunBatchDriver(db),
      fts: true,
      generatedColumns: withGc
        ? [
            {
              name: 'parent_doc',
              path: 'properties.parentDocumentId',
              table: 'docs',
              type: 'text',
            },
            {
              name: 'updated_at',
              path: 'properties.updatedAt',
              table: 'docs',
              type: 'number',
            },
          ]
        : [],
    });

    const dRoot = mustDocId('root');
    const dMid = mustDocId('mid');
    const dLeaf = mustDocId('leaf');
    const dNumParent = mustDocId('num-parent');
    const d42 = mustDocId('42');
    const dCycA = mustDocId('cyc-a');
    const dCycB = mustDocId('cyc-b');
    const dOtherTenant = mustDocId('other-tenant');

    await store.rebuild([
      {
        bodyText: 'unrelated body',
        summary: makeDocSummary(dRoot, 'Alpha Road', {
          parentDocumentId: null,
          tenant: 't1',
          updatedAt: 100,
        }),
      },
      {
        bodyText: 'Alpha Road appears in body only',
        summary: makeDocSummary(dMid, 'Beta Note', {
          parentDocumentId: dRoot,
          tenant: 't1',
          updatedAt: 300,
        }),
      },
      {
        bodyText: 'Road in body only',
        summary: makeDocSummary(dLeaf, 'Gamma Alpha', {
          parentDocumentId: dMid,
          tenant: 't1',
          updatedAt: 200,
        }),
      },
      {
        bodyText: 'Numeric parent trap',
        summary: makeDocSummary(d42, 'Doc 42', {
          parentDocumentId: null,
          tenant: 't1',
          updatedAt: 50,
        }),
      },
      {
        bodyText: 'Has numeric 42 instead of text "42"',
        summary: makeDocSummary(dNumParent, 'Numeric Parent', {
          parentDocumentId: 42,
          tenant: 't1',
          updatedAt: 60,
        }),
      },
      {
        bodyText: 'Cycle A',
        summary: makeDocSummary(dCycA, 'Cycle A', {
          parentDocumentId: dCycB,
          tenant: 't1',
          updatedAt: 10,
        }),
      },
      {
        bodyText: 'Cycle B',
        summary: makeDocSummary(dCycB, 'Cycle B', {
          parentDocumentId: dCycA,
          tenant: 't1',
          updatedAt: 20,
        }),
      },
      {
        bodyText: 'Secret Alpha Road',
        summary: makeDocSummary(dOtherTenant, 'Secret Alpha', {
          parentDocumentId: dRoot,
          tenant: 't2',
          updatedAt: 999,
        }),
      },
    ]);

    // 1. Multi-token parenthesized FTS5 fields: ['title'] scopes EVERY token to title!
    assert(
      compileFts5Query('Alpha Road', { fields: ['title'] }) ===
        '{title} : ("Alpha"* "Road"*)',
      'compileFts5Query must parenthesize multi-token column filter'
    );
    const titleHits = await store.searchDocs({
      fields: ['title'],
      query: 'Alpha Road',
      where: { field: 'properties.tenant', op: 'eq', value: 't1' },
    });

    assert(
      titleHits.items.length === 1 && titleHits.items[0]?.docId === dRoot,
      `titleOnly search expected [root], got ${titleHits.items.map((h) => h.docId).join(',')}`
    );
    assertReached('fts-fields-title-only', true);

    // 2. Native searchDocs orderBy + keyset cursor + offset pagination.
    const page1 = await store.searchDocs({
      includeTotal: true,
      limit: 2,
      orderBy: [{ direction: 'desc', field: 'properties.updatedAt' }],
      query: 'Alpha',
      where: { field: 'properties.tenant', op: 'eq', value: 't1' },
    });

    assert(
      page1.totalCount === 3 &&
        page1.items.map((h) => h.docId).join(',') === 'mid,leaf' &&
        page1.nextCursor !== null,
      `searchDocs orderBy page1 mismatch: ${page1.items.map((h) => h.docId).join(',')}`
    );
    const page2 = await store.searchDocs({
      cursor: page1.nextCursor ?? undefined,
      limit: 2,
      orderBy: [{ direction: 'desc', field: 'properties.updatedAt' }],
      query: 'Alpha',
      where: { field: 'properties.tenant', op: 'eq', value: 't1' },
    });

    assert(
      page2.items.map((h) => h.docId).join(',') === 'root' &&
        page2.nextCursor === null,
      `searchDocs orderBy page2 mismatch: ${page2.items.map((h) => h.docId).join(',')}`
    );
    const offsetPage2 = await store.searchDocs({
      limit: 2,
      offset: 2,
      orderBy: [{ direction: 'desc', field: 'properties.updatedAt' }],
      query: 'Alpha',
      where: { field: 'properties.tenant', op: 'eq', value: 't1' },
    });

    assert(
      offsetPage2.items.map((h) => h.docId).join(',') === 'root' &&
        offsetPage2.nextCursor === null,
      'searchDocs offset pagination mismatch'
    );
    assertReached('fts-orderby-cursor', true);

    // 3. Recursive CTE ancestors: breadcrumbs, cycles, numeric-vs-text parity, and tenant anchor filter!
    const anc = await store.queryHierarchy({
      direction: 'ancestors',
      docIds: [dLeaf, dNumParent, dCycA, dOtherTenant],
      parentField: 'properties.parentDocumentId',
      where: { field: 'properties.tenant', op: 'eq', value: 't1' },
    });

    assert(
      anc.byOrigin[dLeaf]?.map((n) => `${n.docId}:${n.depth}`).join(',') ===
        'mid:1,root:2',
      `ancestors leaf mismatch (withGc=${withGc})`
    );
    assert(
      anc.byOrigin[dNumParent]?.length === 0,
      `numeric parent 42 must NOT match text id "42" (withGc=${withGc})`
    );
    assert(
      anc.byOrigin[dCycA]?.map((n) => n.docId).join(',') === 'cyc-b',
      `cycle detection failed (withGc=${withGc})`
    );
    assert(
      anc.byOrigin[dOtherTenant]?.length === 0,
      `anchor where filter must block cross-tenant probing even when includeSelf=false (withGc=${withGc})`
    );
    assertReached('hierarchy-cycle-avoided', true);

    // 4. Recursive CTE descendants + truncation + EXPLAIN QUERY PLAN generated-column index proof.
    const desc = await store.queryHierarchy({
      direction: 'descendants',
      docIds: [dRoot],
      limit: 1,
      parentField: 'properties.parentDocumentId',
      where: { field: 'properties.tenant', op: 'eq', value: 't1' },
    });

    assert(
      desc.truncated && desc.byOrigin[dRoot]?.length === 1,
      `descendants truncation failed (withGc=${withGc})`
    );

    if (withGc) {
      const planRows = db
        .query(
          `EXPLAIN QUERY PLAN WITH RECURSIVE tree(doc_id, depth) AS (SELECT doc_id, 0 FROM "wq_docs" WHERE doc_id = 'root' UNION ALL SELECT n.doc_id, t.depth + 1 FROM tree t JOIN "wq_docs" n ON n."gc_parent_doc" = t.doc_id COLLATE BINARY WHERE t.depth < 32) SELECT doc_id FROM tree`
        )
        .all() as Array<{ detail?: string }>;
      const usedIndex = planRows.some((r) =>
        String(r.detail ?? '').includes('wq_idx_docs_gc_parent_doc')
      );

      assert(
        usedIndex,
        `descendants CTE did not use gc_parent_doc B-tree index: ${JSON.stringify(planRows)}`
      );
      assertReached('hierarchy-gc-index-used', true);
    }

    await store.close();
    db.close();
  }

  console.log(
    '[ok] native FTS5 fields/orderBy/offset + recursive CTE ancestors/descendants (with/without GC parity, cycles, anchor ACL, EXPLAIN index)'
  );
}

// --- Invariant 4: Revocation, Exec-Only Failure Fencing, and Worker Watch Parity ---

async function verifyRevocationExecFailureAndWorker(): Promise<void> {
  // Exec-only failure transitions live views to 'error' (clearing stale rows) and recovers on rebuild.
  const db = new Database(':memory:');
  let failNextExec = false;
  const flakyDriver: SqliteQueryDriver = {
    exec: (sql, params = []) => {
      if (failNextExec && sql.includes('DELETE FROM "wq_docs"')) {
        failNextExec = false;
        throw new Error('simulated mid-batch disk error');
      }
      db.query(sql).run(...(params as never[]));
    },
    query: <TRow extends SqliteRow = SqliteRow>(
      sql: string,
      params: readonly SqliteValue[] = []
    ) => db.query(sql).all(...(params as never[])) as readonly TRow[],
  };
  const store = await createWorkspaceQueryStore({
    driver: flakyDriver,
    fts: false,
  });
  const d1 = mustDocId('sec-1');

  await store.rebuild([{ summary: makeDocSummary(d1, 'Confidential') }]);
  const view = store.watch({ from: { kind: 'docs' } });

  await view.ready();
  assert(view.snapshot().data?.length === 1, 'view hydrated confidential doc');

  failNextExec = true;
  let threw = false;

  try {
    await store.ingest({ removes: [d1] });
  } catch {
    threw = true;
  }
  assert(threw, 'simulated exec failure must throw');
  assert(
    view.snapshot().status === 'error' && view.snapshot().data === undefined,
    `exec failure must fence stale rows: got status=${view.snapshot().status}`
  );

  // Rebuild with empty list recovers live view cleanly with 0 rows!
  await store.rebuild([]);
  assert(
    view.snapshot().status === 'ready' && view.snapshot().data?.length === 0,
    'view must auto-recover after rebuild()'
  );
  assertReached('exec-only-error-fenced-and-recovered', true);

  // Worker watch RPC parity + revocation + close teardown.
  const [portHost, portClient] = createInMemoryPortPair();
  const host = createWorkspaceQueryWorkerHost({
    ownsStore: false,
    port: portHost,
    store,
  });
  const client = createWorkspaceQueryWorkerClient({ port: portClient });

  const workerView = client.watch({
    from: { kind: 'docs' },
    project: { docTitle: 'title' },
  });

  await workerView.ready();
  assert(workerView.snapshot().data?.length === 0, 'worker view initial empty');

  await client.ingest({
    upserts: [{ summary: makeDocSummary(d1, 'Visible Over Worker') }],
  });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 15);
  });
  assert(
    workerView.snapshot().data?.[0]?.values.docTitle === 'Visible Over Worker',
    `worker view did not receive live upsert: ${JSON.stringify(workerView.snapshot())}`
  );

  await client.ingest({ clear: true });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 15);
  });
  assert(
    workerView.snapshot().data?.length === 0,
    'worker view must retract rows on clear revocation'
  );
  assertReached('acl-revocation-zero-ghosts', true);

  workerView.close();
  await client.close();
  await host.close();
  view.close();
  await store.close();
  db.close();
  console.log(
    '[ok] exec-only failure fencing + rebuild recovery + Worker workspace-query-v2 watch RPC parity'
  );
}

// --- Invariant 5: Deterministic O(delta) Work Counts & 100k-Record Scale Proof ---

function verifyScaleAndDeterministicWorkCounts(): void {
  const rowCount = isLight ? 10_000 : 100_000;
  const projectCount = 100;
  const counter: IvmWorkCounter = {
    comparisons: 0,
    intervalProbes: 0,
    joinProbes: 0,
  };

  const spec: LiveQuerySpec = {
    from: { kind: 'records', recordSet: 'tasks' },
    joins: [
      {
        as: 'project',
        kind: 'inner',
        leftField: 'base.data.projectId',
        right: { kind: 'records', recordSet: 'projects' },
        rightField: 'recordId',
      },
    ],
    limit: 50,
    offset: 0,
    orderBy: [{ direction: 'desc', field: 'base.data.score' }],
  };

  const plan = normalizeLiveQuerySpec(spec);
  const pipeline = compileLiveQueryPipeline(plan, counter);
  const tasksTable = createZSetTable<QueryRecordRow>();
  const projectsTable = createZSetTable<QueryRecordRow>();
  const taskKey = encodeSourceKey({ kind: 'records', recordSet: 'tasks' });
  const projKey = encodeSourceKey({ kind: 'records', recordSet: 'projects' });
  const docId = mustDocId('base-doc');

  const projEntries: Array<readonly [string, QueryRecordRow]> = [];

  for (let i = 0; i < projectCount; i += 1) {
    const recordId = `proj-${i}`;
    const row: QueryRecordRow = {
      data: { name: `Project ${i}` },
      docId,
      recordId,
      recordSet: 'projects',
    };

    projEntries.push([
      encodeRecordPrimaryKey(docId, 'projects', recordId),
      row,
    ]);
  }

  const taskEntries: Array<readonly [string, QueryRecordRow]> = [];

  for (let i = 0; i < rowCount; i += 1) {
    const recordId = `task-${i}`;
    const row: QueryRecordRow = {
      data: {
        projectId: `proj-${i % projectCount}`,
        score: i,
        status: i % 2 === 0 ? 'open' : 'done',
      },
      docId,
      recordId,
      recordSet: 'tasks',
    };

    taskEntries.push([encodeRecordPrimaryKey(docId, 'tasks', recordId), row]);
  }

  const initStarted = performance.now();
  const initRes = pipeline.step(
    new Map([
      [projKey, projectsTable.reset(projEntries)],
      [taskKey, tasksTable.reset(taskEntries)],
    ])
  );
  const initMs = performance.now() - initStarted;

  const initItems = initRes.data as readonly unknown[];

  assert(
    initRes.totalCount === rowCount && initItems.length === 50,
    `scale init failed: total=${initRes.totalCount} items=${initItems.length}`
  );

  // Measure single-row edit OUTSIDE top-50 (row #10 -> score 11): O(log N) comparisons + ZERO view change!
  counter.comparisons = 0;
  counter.joinProbes = 0;
  const outsideStarted = performance.now();
  const outsideDelta = tasksTable.set(
    encodeRecordPrimaryKey(docId, 'tasks', 'task-10'),
    {
      data: { projectId: 'proj-10', score: 11, status: 'open' },
      docId,
      recordId: 'task-10',
      recordSet: 'tasks',
    }
  );
  const outsideRes = pipeline.step(new Map([[taskKey, outsideDelta]]));
  const outsideMs = performance.now() - outsideStarted;

  assert(
    !outsideRes.changed && outsideRes.data === initRes.data,
    'edit outside top-50 must preserve items reference and set changed=false'
  );
  assert(
    counter.comparisons <= 250 && counter.joinProbes <= 4,
    `expected O(log N) work for outside edit, got comparisons=${counter.comparisons} joinProbes=${counter.joinProbes}`
  );
  assertReached('sort-early-cutoff-outside-window', true);

  // Measure single-row edit INSIDE top-50 (promoting row #20 to score = rowCount + 100): O(log N)!
  counter.comparisons = 0;
  counter.joinProbes = 0;
  const insideStarted = performance.now();
  const insideDelta = tasksTable.set(
    encodeRecordPrimaryKey(docId, 'tasks', 'task-20'),
    {
      data: { projectId: 'proj-20', score: rowCount + 100, status: 'open' },
      docId,
      recordId: 'task-20',
      recordSet: 'tasks',
    }
  );
  const insideRes = pipeline.step(new Map([[taskKey, insideDelta]]));
  const insideMs = performance.now() - insideStarted;
  const insideItems = insideRes.data as readonly unknown[];

  assert(
    insideRes.changed &&
      (insideItems[0] as JoinedQueryRow | undefined)?.base &&
      ((insideItems[0] as JoinedQueryRow).base as QueryRecordRow).recordId ===
        'task-20',
    'promoted row must immediately appear at rank 0'
  );
  assert(
    counter.comparisons <= 250 && counter.joinProbes <= 4,
    `expected O(log N) work for top-50 promotion, got comparisons=${counter.comparisons} joinProbes=${counter.joinProbes}`
  );

  // Also test evaluateRecordFilter calibration directly.
  assert(
    evaluateRecordFilter(taskEntries[0][1], {
      field: 'data.status',
      op: 'eq',
      value: 'open',
    }),
    'evaluateRecordFilter sanity check failed'
  );

  console.log(
    `[ok] scale & O(delta) work counts (${rowCount.toLocaleString()} joined records -> top-50): init=${initMs.toFixed(1)}ms, outsideEdit=${outsideMs.toFixed(3)}ms (cmp=${counter.comparisons}, probes=${counter.joinProbes}, earlyCutoff=true), top50Edit=${insideMs.toFixed(3)}ms (cmp=${counter.comparisons}, probes=${counter.joinProbes})`
  );
}

async function verifyWarmIntervalViewportSwitch(): Promise<void> {
  const eventCount = isLight ? 10_000 : 50_000;
  const docId = mustDocId('cal-doc');
  const events: QueryRecordRow[] = [];

  for (let i = 0; i < eventCount; i += 1) {
    events.push({
      data: { end: i * 10 + 5, start: i * 10 },
      docId,
      recordId: `ev-${i}`,
      recordSet: 'events',
    });
  }

  const counter: IvmWorkCounter = {
    comparisons: 0,
    intervalProbes: 0,
    joinProbes: 0,
  };
  let loadCalls = 0;
  const host = createLiveViewHost({
    assertOpen: () => {},
    counter,
    getCacheState: () => 'ready',
    getIndexGeneration: () => 1,
    hasPendingWrites: () => false,
    loadDocsSnapshot: () => Promise.resolve([]),
    loadRecordSetSnapshot: () => {
      loadCalls += 1;

      return Promise.resolve(events);
    },
    withReadGuard: async (_sig, fn) => fn(1),
  });

  // First viewport hydrates the shared IntervalIndex once.
  const v1 = host.watch({
    from: { kind: 'records', recordSet: 'events' },
    interval: {
      endField: 'data.end',
      mode: 'half-open',
      range: { end: 200, start: 0 },
      startField: 'data.start',
    },
  });
  const s1 = await v1.ready();

  assert(
    s1.totalCount === 20 && loadCalls === 1,
    `expected 20 initial overlapping events and 1 load, got total=${s1.totalCount} loads=${loadCalls}`
  );

  // Close v1 BEFORE opening v2: warm-linger cache retains the hydrated IntervalIndex and seeds v2 in O(log N + K)!
  v1.close();
  counter.intervalProbes = 0;
  const v2 = host.watch({
    from: { kind: 'records', recordSet: 'events' },
    interval: {
      endField: 'data.end',
      mode: 'half-open',
      range: { end: 50_200, start: 50_000 },
      startField: 'data.start',
    },
  });
  const s2 = await v2.ready();

  assert(
    s2.totalCount === 20 && loadCalls === 1,
    `warm-linger viewport switch expected 20 matches & 0 reloads, got total=${s2.totalCount} loads=${loadCalls}`
  );
  assert(
    counter.intervalProbes > 0 && counter.intervalProbes <= 250,
    `expected O(log N + K) intervalProbes <= 250 over ${eventCount} events, got ${counter.intervalProbes}`
  );
  assertReached('warm-interval-viewport-switch', true);

  v2.close();
  host.onClose();
  console.log(
    `[ok] warm-linger AVL interval viewport switch (${eventCount.toLocaleString()} events -> 20 hits in ${counter.intervalProbes} probes, 0 reloads)`
  );
}

async function main(): Promise<void> {
  await verifyDifferentialIvmEquivalence();
  await verifyExactArithmeticAndDuplicateBatchNetDiff();
  await verifyNativeFtsAndHierarchy();
  await verifyRevocationExecFailureAndWorker();
  verifyScaleAndDeterministicWorkCounts();
  await verifyWarmIntervalViewportSwitch();
  console.log('workspace-ivm-invariants: ALL PASS');
}

await main();
