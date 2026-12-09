import { Database } from 'bun:sqlite';

import fc from 'fast-check';

import { computeCriticalPath, type ScheduleTaskInput } from '../src/calc';
import {
  createDiagnosticStore,
  createDiagnosticsPlugin,
  createRecordConstraintsAnalyzer,
} from '../src/diagnostics';
import {
  type EditorJsonValue,
  EditorRecordConstraintError,
  type RecordConstraintViolation,
  type RecordReferenceMatch,
  canonicalDocumentDigest,
  createEditor,
  createEditorView,
  defineLens,
  definePlugin,
  defineRecordLens,
  defineRecordSet,
  property,
} from '../src/index';
import { localSync } from '../src/sync/local';
import {
  type DocSummary,
  type EditorDocumentValue,
  parseDocId,
} from '../src/workspace';
import {
  type GroupedTopKGroup,
  type RecordAggregateGroup,
  type SqliteQueryDriver,
  type SqliteRow,
  type SqliteValue,
  createWorkspaceQueryStore,
} from '../src/workspace/query';
import type { IvmWorkCounter } from '../src/workspace/query/ivm/btree';
import { createIntervalIndex } from '../src/workspace/query/ivm/interval-tree';
import { compileLiveQueryPipeline } from '../src/workspace/query/ivm/plan';
import { normalizeLiveQuerySpec } from '../src/workspace/query/ivm/plan-normalize';
import { assertCalibration, assertReached } from './oracle-assertions';

const args = new Set(process.argv.slice(2));
const light = args.has('--light');
const seedArg = [...args].find((a) => a.startsWith('--seed='));
const SEED = seedArg ? Number(seedArg.slice('--seed='.length)) : 20_261_209;

const assert = (cond: unknown, message: string): void => {
  if (!cond) throw new Error(message);
};

const createBunSqliteDriver = (): SqliteQueryDriver => {
  const db = new Database(':memory:');
  return {
    batch: (statements) => {
      db.transaction(() => {
        for (const stmt of statements) {
          db.query(stmt.sql).run(
            ...((stmt.params ?? []) as Array<
              string | number | Uint8Array | null
            >)
          );
        }
      })();
    },
    close: () => {
      db.close();
    },
    exec: (sql, params) => {
      db.query(sql).run(
        ...((params ?? []) as Array<string | number | Uint8Array | null>)
      );
    },
    query: <TRow extends SqliteRow = SqliteRow>(
      sql: string,
      params?: readonly SqliteValue[]
    ) =>
      db
        .query(sql)
        .all(
          ...((params ?? []) as Array<string | number | Uint8Array | null>)
        ) as TRow[],
  };
};

// LAW 1: Relational constraints (O(degree) reverse index, cascades, SEC, lens, #31)

const makeRelationalSchema = () => {
  const projects = defineRecordSet('projects', {
    constraints: {
      unique: [{ fields: ['slug'], name: 'projects_slug' }],
    },
    fields: {
      name: property.string({ required: true }),
      slug: property.string(),
    },
    mutable: true,
    scope: 'document',
  });

  const members = defineRecordSet('members', {
    constraints: {
      unique: [{ fields: ['email'], name: 'members_email' }],
    },
    fields: {
      email: property.string(),
      name: property.string({ required: true }),
    },
    mutable: true,
    scope: 'document',
  });

  const tasks = defineRecordSet('tasks', {
    constraints: {
      checks: [
        {
          check: (rec) => {
            const s = rec.start;
            const e = rec.end;
            return typeof s !== 'number' || typeof e !== 'number' || e >= s;
          },
          fields: ['start', 'end'],
          message: 'end must be >= start',
          name: 'task_dates',
        },
      ],
      foreignKeys: [
        {
          field: 'projectId',
          name: 'tasks_project',
          onDelete: 'cascade',
          references: projects,
        },
        {
          field: 'reviewerIds',
          name: 'tasks_reviewers',
          onDelete: 'set-null',
          references: members,
        },
      ],
      unique: [
        {
          fields: ['projectId', 'code'],
          name: 'tasks_project_code',
          nullsDistinct: true,
        },
      ],
    },
    fields: {
      code: property.string(),
      end: property.number(),
      projectId: property.string(),
      reviewerIds: property.set(property.string()),
      start: property.number(),
      title: property.string({ required: true }),
    },
    mutable: true,
    scope: 'document',
  });

  const approvals = defineRecordSet('approvals', {
    constraints: {
      foreignKeys: [
        {
          field: 'taskId',
          name: 'approvals_task',
          onDelete: 'restrict',
          references: tasks,
        },
      ],
    },
    fields: {
      taskId: property.string({ required: true }),
    },
    mutable: true,
    scope: 'document',
  });

  const plugin = definePlugin('rel-invariant', {
    schema: {
      records: { approvals, members, projects, tasks },
    },
  });

  return { approvals, members, plugin, projects, tasks };
};

// Independent brute-force relational oracle (imports zero core constraint logic)
const bruteForceViolations = (
  projects: Map<string, Record<string, EditorJsonValue>>,
  members: Map<string, Record<string, EditorJsonValue>>,
  tasks: Map<string, Record<string, EditorJsonValue>>,
  approvals: Map<string, Record<string, EditorJsonValue>>
): string[] => {
  const out: string[] = [];

  const checkUnique = (
    setName: string,
    constraint: string,
    fields: string[],
    rows: Map<string, Record<string, EditorJsonValue>>
  ) => {
    const buckets = new Map<string, string[]>();
    for (const [id, rec] of rows) {
      const vals = fields.map((f) => rec[f]);
      if (vals.some((v) => v === undefined || v === null)) continue;
      const key = JSON.stringify(vals);
      const list = buckets.get(key) ?? [];
      list.push(id);
      buckets.set(key, list);
    }
    for (const [, ids] of buckets) {
      if (ids.length > 1) {
        out.push(`unique:${setName}:${constraint}:${ids.sort().join(',')}`);
      }
    }
  };

  checkUnique('projects', 'projects_slug', ['slug'], projects);
  checkUnique('members', 'members_email', ['email'], members);
  checkUnique('tasks', 'tasks_project_code', ['projectId', 'code'], tasks);

  for (const [id, rec] of tasks) {
    if (typeof rec.projectId === 'string' && !projects.has(rec.projectId)) {
      out.push(`fk:tasks:${id}:tasks_project:${rec.projectId}`);
    }
    if (Array.isArray(rec.reviewerIds)) {
      for (const rid of rec.reviewerIds) {
        if (typeof rid === 'string' && !members.has(rid)) {
          out.push(`fk:tasks:${id}:tasks_reviewers:${rid}`);
        }
      }
    }
    if (
      typeof rec.start === 'number' &&
      typeof rec.end === 'number' &&
      rec.end < rec.start
    ) {
      out.push(`check:tasks:${id}:task_dates`);
    }
  }
  for (const [id, rec] of approvals) {
    if (typeof rec.taskId === 'string' && !tasks.has(rec.taskId)) {
      out.push(`fk:approvals:${id}:approvals_task:${rec.taskId}`);
    }
  }

  return out.sort();
};

const summarizeLiveViolations = (
  violations: readonly RecordConstraintViolation[]
): string[] =>
  violations
    .map((v) => {
      if (v.kind === 'unique') {
        return `unique:${v.recordSet}:${v.constraint}:${[...v.recordIds].sort().join(',')}`;
      }
      if (v.kind === 'foreign-key') {
        return `fk:${v.recordSet}:${v.recordId}:${v.constraint}:${v.missingTargetId}`;
      }
      return `check:${v.recordSet}:${v.recordId}:${v.constraint}`;
    })
    .sort();

const verifyRelationalConstraintsInvariants = async () => {
  const { approvals, members, plugin, projects, tasks } =
    makeRelationalSchema();
  const initialValue: EditorDocumentValue = {
    children: [{ children: [{ text: 'Base' }], type: 'paragraph' }],
  };

  // 1. Calibration: independent oracle rejects corrupted violation summary
  assertCalibration(
    'relational-oracle-rejects-corrupted-summary',
    'ORACLE_MISMATCH',
    () => {
      const p = new Map([['p1', { name: 'P1', slug: 's1' }]]);
      const t = new Map([['t1', { projectId: 'missing', title: 'T1' }]]);
      const expected = bruteForceViolations(p, new Map(), t, new Map());
      if (JSON.stringify([]) !== JSON.stringify(expected)) {
        throw new Error('ORACLE_MISMATCH: missing FK violation not reported');
      }
    }
  );

  // 2. Local commit laws: deferred order, cascade, set-null, diamond restrict rollback, drop+re-put
  const editor = createEditor({ initialValue, plugins: [plugin] });

  // Child before parent in one tx succeeds
  editor.update((tx) => {
    tx.records.put(tasks, 't1', {
      code: 'C1',
      end: 10,
      projectId: 'p1',
      reviewerIds: ['m1'],
      start: 5,
      title: 'First',
    });
    tx.records.put(projects, 'p1', { name: 'Alpha', slug: 'alpha' });
    tx.records.put(members, 'm1', { email: 'a@x.dev', name: 'Alice' });
  });
  assert(
    editor.read.records.violations().length === 0,
    'expected 0 violations after deferred multi-record put'
  );
  const refsToP1: readonly RecordReferenceMatch[] =
    editor.read.records.referencing(projects, 'p1');
  assert(
    refsToP1.length === 1 && refsToP1[0]?.sourceRecordId === 't1',
    `expected O(degree) reverse reference p1 <- t1, got ${JSON.stringify(refsToP1)}`
  );

  // Drop + re-put in one tx MUST NOT spuriously cascade t1
  editor.update((tx) => {
    tx.records.drop(projects, 'p1');
    tx.records.put(projects, 'p1', { name: 'Alpha Reborn', slug: 'alpha' });
  });
  assert(
    editor.read.records.has(tasks, 't1'),
    'drop+re-put must not spuriously cascade t1'
  );

  // Diamond: projects <-(cascade)- tasks <-(restrict)- approvals
  editor.update((tx) => {
    tx.records.put(approvals, 'a1', { taskId: 't1' });
  });
  let diamondBlocked = false;
  try {
    editor.update((tx) => {
      tx.records.drop(projects, 'p1');
    });
  } catch (error) {
    diamondBlocked = error instanceof EditorRecordConstraintError;
  }
  assert(diamondBlocked, 'diamond cascade+restrict must abort atomically');
  assert(
    editor.read.records.has(projects, 'p1') &&
      editor.read.records.has(tasks, 't1') &&
      editor.read.records.has(approvals, 'a1'),
    'diamond abort must roll back p1, t1, and a1 completely'
  );

  // Drop m1 -> set-null removes 'm1' from t1.reviewerIds
  editor.update((tx) => {
    tx.records.drop(members, 'm1');
  });
  assert(
    (
      (editor.read.records.get(tasks, 't1')?.reviewerIds as
        | string[]
        | undefined) ?? []
    ).length === 0,
    'set-null on set<string> must remove dropped target id'
  );

  // Drop a1 + p1 in one tx -> p1 cascades t1 cleanly
  editor.update((tx) => {
    tx.records.drop(approvals, 'a1');
    tx.records.drop(projects, 'p1');
  });
  assert(
    !editor.read.records.has(tasks, 't1'),
    'dropping p1 after removing restricting a1 must cascade t1'
  );

  // 3. SEC multi-peer LocalOplog merge + #31 diagnostics + non-bricking local edits
  const diagStore = createDiagnosticStore();
  const diagPlugin = createDiagnosticsPlugin({
    analyzers: [createRecordConstraintsAnalyzer({ includeQuickFixes: true })],
    docId: 'doc-rel',
    store: diagStore,
  });

  const peerA = createEditor({
    initialValue,
    plugins: [plugin, diagPlugin, localSync({ docId: 'doc-rel' })],
  });
  const peerB = createEditor({
    initialValue,
    plugins: [plugin, localSync({ docId: 'doc-rel' })],
  });
  await peerA.api.localSync.whenReady();
  await peerB.api.localSync.whenReady();

  // Seed shared project p1 on peerA and sync to peerB
  peerA.update((tx) => {
    tx.records.put(projects, 'p1', { name: 'Shared', slug: 'shared' });
    tx.records.put(members, 'm1', { email: 'team@x.dev', name: 'M1' });
  });
  await peerA.api.localSync.flush();
  const seedExport = await peerA.api.localSync.export({ mode: 'snapshot' });
  await peerB.api.localSync.importBatch([seedExport]);

  // Offline divergent locally-valid mutations:
  // Peer A drops p1 (no tasks yet locally) and adds m2 with unique email 'dup@x.dev'
  peerA.update((tx) => {
    tx.records.drop(projects, 'p1');
    tx.records.put(members, 'm2', { email: 'dup@x.dev', name: 'DupA' });
  });
  // Peer B creates task t_remote referencing p1 and adds m3 with same email 'dup@x.dev'
  peerB.update((tx) => {
    tx.records.put(tasks, 't_remote', {
      code: 'R1',
      end: 10,
      projectId: 'p1',
      start: 2,
      title: 'Concurrent Task',
    });
    tx.records.put(members, 'm3', { email: 'dup@x.dev', name: 'DupB' });
  });

  await peerA.api.localSync.flush();
  await peerB.api.localSync.flush();
  const bytesA = await peerA.api.localSync.export({ mode: 'snapshot' });
  const bytesB = await peerB.api.localSync.export({ mode: 'snapshot' });

  // Exchange in opposite orders — MUST NOT throw, MUST converge bit-identically!
  const impA = await peerA.api.localSync.importBatch([bytesB]);
  const impB = await peerB.api.localSync.importBatch([bytesA]);
  assert(
    impA.status === 'imported' && impB.status === 'imported',
    `expected both imports to succeed, got A=${impA.status} B=${impB.status}`
  );

  const digestA = canonicalDocumentDigest(peerA.read.value());
  const digestB = canonicalDocumentDigest(peerB.read.value());
  assert(
    digestA === digestB,
    `SEC violation: peerA digest ${digestA} !== peerB digest ${digestB}`
  );

  // Compare live violations against independent brute-force oracle
  const mapFrom = (
    ed: typeof peerA,
    set: Parameters<typeof peerA.read.records.entries>[0]
  ) =>
    new Map(
      ed.read.records
        .entries(set)
        .map(([k, v]) => [k, v as Record<string, EditorJsonValue>])
    );

  const expectedSummary = bruteForceViolations(
    mapFrom(peerA, projects),
    mapFrom(peerA, members),
    mapFrom(peerA, tasks),
    mapFrom(peerA, approvals)
  );
  const liveSummaryA = summarizeLiveViolations(peerA.read.records.violations());
  const liveSummaryB = summarizeLiveViolations(peerB.read.records.violations());
  assert(
    JSON.stringify(liveSummaryA) === JSON.stringify(expectedSummary) &&
      JSON.stringify(liveSummaryB) === JSON.stringify(expectedSummary),
    `Relational violation oracle mismatch: A=${JSON.stringify(liveSummaryA)} B=${JSON.stringify(liveSummaryB)} expected=${JSON.stringify(expectedSummary)}`
  );
  assertReached(
    'sec-concurrent-merge-surfaces-fk-and-unique',
    liveSummaryA.some((s) => s.startsWith('fk:')) &&
      liveSummaryA.some((s) => s.startsWith('unique:')),
    JSON.stringify(liveSummaryA)
  );

  // Diagnostics store received the record-targeted violations
  const diags = diagStore.query({ docId: 'doc-rel' });
  assert(
    diags.some(
      (d) => d.target.kind === 'record' && d.target.recordId === 't_remote'
    ),
    'expected #31 DiagnosticRecordTarget for dangling t_remote'
  );

  // Non-bricking rule: unrelated edit on peerA succeeds despite existing remote violations
  peerA.update((tx) => {
    tx.records.put(members, 'm_ok', { email: 'ok@x.dev', name: 'Ok' });
  });
  assert(
    peerA.read.records.has(members, 'm_ok'),
    'unrelated local write must not brick under pre-existing remote violations'
  );

  // Worsening / new violation is still blocked locally
  const worsenedResult = peerA.update.result((tx) => {
    tx.records.patch(tasks, 't_remote', {
      set: { projectId: 'still_missing' },
    });
  });
  assert(
    !worsenedResult.committed,
    'mutating dangling FK to a new missing target must be refused'
  );

  // 4. Partial-lens non-interference: hidden parent NOT dangling, hidden peer NOT leaked
  const lensEditor = createEditor({ initialValue, plugins: [plugin] });
  lensEditor.update((tx) => {
    tx.records.put(projects, 'p_secret', { name: 'Secret', slug: 'sec' });
    tx.records.put(members, 'm_secret', {
      email: 'dup@sec.dev',
      name: 'Hidden',
    });
    tx.records.put(tasks, 't_vis', {
      code: 'V1',
      end: 5,
      projectId: 'p_secret',
      start: 1,
      title: 'Visible Task',
    });
  });

  const restrictedLens = defineLens({
    records: {
      defaultAccess: 'deny',
      sets: [
        defineRecordLens(members, {
          where: (_rec, id) => id !== 'm_secret',
        }),
        defineRecordLens(tasks, {}),
      ],
    },
  });

  const lensView = createEditorView(lensEditor, { lens: restrictedLens });
  assert(
    lensView.read.records.violations().length === 0,
    'hidden parent project must NOT be flagged as dangling inside partial lens'
  );
  let lensErr: unknown = null;
  try {
    lensView.update((tx) => {
      tx.records.put(members, 'm_pub', {
        email: 'dup@sec.dev',
        name: 'Public',
      });
    });
  } catch (error) {
    lensErr = error;
  }
  assert(
    lensErr instanceof EditorRecordConstraintError,
    'colliding with hidden unique member must fail closed'
  );
  assert(
    !JSON.stringify(
      (lensErr as EditorRecordConstraintError).violations
    ).includes('m_secret') && !(lensErr as Error).message.includes('m_secret'),
    'lens constraint error must redact hidden conflicting record ID m_secret'
  );
  assertReached('partial-lens-redaction-verified', true);

  peerA.destroy();
  peerB.destroy();
  lensEditor.destroy();
  editor.destroy();
};

// LAW 2: Multi-key ROLLUP/CUBE/GROUPING SETS & 2D Pivot IVM + SQLite Parity

type SaleRow = Readonly<{
  amount: number;
  owner?: string;
  quarter?: string | null;
  region?: string | null;
  status?: string;
}>;

const makeSummary = (id: string, summaryRevision = 1): DocSummary => ({
  aliases: [],
  id: parseDocId(id),
  links: [],
  properties: {},
  summaryRevision,
  tags: [],
  title: id,
});

const batchRollupOracle = (
  rows: readonly SaleRow[],
  dims: ReadonlyArray<keyof SaleRow>,
  masks: readonly number[]
) => {
  const map = new Map<
    string,
    {
      count: number;
      groupingMask: number;
      keys: Array<EditorJsonValue | null>;
      missingMask: number;
      sum: number;
    }
  >();
  for (const row of rows) {
    for (const mask of masks) {
      let missingMask = 0;
      const keys: Array<EditorJsonValue | null> = [];
      for (let i = 0; i < dims.length; i++) {
        if ((mask & (1 << i)) !== 0) {
          keys.push(null);
        } else {
          const val = row[dims[i]];
          if (val === undefined) {
            missingMask |= 1 << i;
            keys.push(null);
          } else {
            keys.push(val);
          }
        }
      }
      const k = `${mask}|${missingMask}|${JSON.stringify(keys)}`;
      const prev = map.get(k) ?? {
        count: 0,
        groupingMask: mask,
        keys,
        missingMask,
        sum: 0,
      };
      prev.count += 1;
      prev.sum += row.amount;
      map.set(k, prev);
    }
  }
  return [...map.values()]
    .map((g) => ({
      count: g.count,
      groupKeys: g.keys,
      groupingMask: g.groupingMask,
      missingMask: g.missingMask,
      sum: g.sum,
    }))
    .sort((a, b) =>
      JSON.stringify([
        a.groupingMask,
        a.missingMask,
        a.groupKeys,
      ]).localeCompare(
        JSON.stringify([b.groupingMask, b.missingMask, b.groupKeys])
      )
    );
};

const verifyMultiKeyPivotAndSqlParity = async () => {
  const store = await createWorkspaceQueryStore({
    driver: createBunSqliteDriver(),
  });
  const docId = parseDocId('doc-sales');

  const rollupWatch = store.watch({
    aggregate: {
      aggregates: [{ as: 'total', field: 'data.amount', fn: 'sum' }],
      groupBy: ['data.region', 'data.quarter'],
      grouping: 'cube',
    },
    from: { kind: 'records', recordSet: 'sales' },
    limit: 500,
  });

  const pivotWatch = store.watch({
    from: { kind: 'records', recordSet: 'sales' },
    pivot: {
      aggregates: [{ as: 'total', field: 'data.amount', fn: 'sum' }],
      columnLimit: 50,
      columnSubtotals: true,
      columns: ['data.quarter'],
      rowLimit: 50,
      rowSubtotals: true,
      rows: ['data.region', 'data.owner'],
    },
  });

  await Promise.all([rollupWatch.ready(), pivotWatch.ready()]);

  const model = new Map<string, SaleRow>();
  const steps = light ? 30 : 90;

  const opArb = fc.oneof(
    fc.record({
      amount: fc.integer({ max: 100, min: -20 }),
      id: fc.constantFrom('s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'),
      kind: fc.constant('put' as const),
      owner: fc.constantFrom('Ada', 'Bob', undefined),
      quarter: fc.constantFrom('Q1', 'Q2', null, undefined),
      region: fc.constantFrom('EMEA', 'NA', null, undefined),
    }),
    fc.record({
      id: fc.constantFrom('s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'),
      kind: fc.constant('del' as const),
    })
  );

  const ops = fc.sample(opArb, { numRuns: steps, seed: SEED });
  let sawMissingAndNullDistinction = false;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.kind === 'put') {
      const rec: Record<string, EditorJsonValue> = { amount: op.amount };
      if (op.owner !== undefined) rec.owner = op.owner;
      if (op.quarter !== undefined) rec.quarter = op.quarter;
      if (op.region !== undefined) rec.region = op.region;
      model.set(op.id, {
        amount: op.amount,
        owner: op.owner,
        quarter: op.quarter,
        region: op.region,
      });
      await store.ingest({
        upserts: [
          {
            recordSync: { kind: 'ops', ops: { sales: { [op.id]: rec } } },
            summary: makeSummary('doc-sales'),
          },
        ],
      });
    } else {
      model.delete(op.id);
      await store.ingest({
        upserts: [
          {
            recordSync: { kind: 'ops', ops: { sales: { [op.id]: null } } },
            summary: makeSummary('doc-sales'),
          },
        ],
      });
    }

    const expectedCube = batchRollupOracle(
      [...model.values()],
      ['region', 'quarter'],
      [0, 1, 2, 3]
    );
    const liveGroups = (rollupWatch.snapshot().data ??
      []) as readonly RecordAggregateGroup[];
    const normLive = liveGroups
      .map((g) => ({
        count: g.count,
        groupKeys: g.groupKeys,
        groupingMask: g.groupingMask,
        missingMask: g.missingMask,
        sum: g.metrics.total as number,
      }))
      .sort((a, b) =>
        JSON.stringify([
          a.groupingMask,
          a.missingMask,
          a.groupKeys,
        ]).localeCompare(
          JSON.stringify([b.groupingMask, b.missingMask, b.groupKeys])
        )
      );

    assert(
      JSON.stringify(normLive) === JSON.stringify(expectedCube),
      `CUBE IVM mismatch at step ${i}: live=${JSON.stringify(normLive)} expected=${JSON.stringify(expectedCube)}`
    );

    if (
      liveGroups.some((g) => g.groupingMask === 0 && g.missingMask !== 0) &&
      liveGroups.some(
        (g) =>
          g.groupingMask === 0 &&
          g.missingMask === 0 &&
          g.groupKeys.includes(null)
      )
    ) {
      sawMissingAndNullDistinction = true;
    }

    if (i % 6 === 0) {
      const sqlCube = await store.aggregateRecords({
        aggregates: [{ as: 'total', field: 'data.amount', fn: 'sum' }],
        groupBy: ['data.region', 'data.quarter'],
        grouping: 'cube',
        limit: 500,
        recordSet: 'sales',
      });
      const normSql = sqlCube.groups
        .map((g) => ({
          count: g.count,
          groupKeys: g.groupKeys,
          groupingMask: g.groupingMask,
          missingMask: g.missingMask,
          sum: g.metrics.total as number,
        }))
        .sort((a, b) =>
          JSON.stringify([
            a.groupingMask,
            a.missingMask,
            a.groupKeys,
          ]).localeCompare(
            JSON.stringify([b.groupingMask, b.missingMask, b.groupKeys])
          )
        );
      assert(
        JSON.stringify(normSql) === JSON.stringify(expectedCube),
        `CUBE SQLite mismatch at step ${i}: sql=${JSON.stringify(normSql)} expected=${JSON.stringify(expectedCube)}`
      );
    }

    // Verify 2D Pivot grand total cell matches total model sum & count
    const pivot = pivotWatch.snapshot().data;
    if (pivot === undefined) throw new Error('pivot snapshot missing');
    if (model.size === 0) {
      assert(pivot.rows.length === 0, 'empty pivot must emit 0 rows');
    } else {
      const grandRow = pivot.rows.find((r) => r.isGrandTotal);
      const grandCol = pivot.columns.find((c) => c.isGrandTotal);
      if (!grandRow || !grandCol) {
        throw new Error('non-empty pivot must have grand total row & col');
      }
      const grandCell = pivot.cells[grandRow.key]?.[grandCol.key];
      const expectedSum = [...model.values()].reduce((s, r) => s + r.amount, 0);
      assert(
        grandCell?.count === model.size &&
          grandCell.metrics.total === expectedSum,
        `Pivot grand total mismatch: got=${JSON.stringify(grandCell)} expected count=${model.size} sum=${expectedSum}`
      );
    }
  }

  assertReached(
    'cube-distinguishes-undefined-null-and-subtotal',
    sawMissingAndNullDistinction
  );

  // SQLite 1e308 overflow parity check
  await store.ingest({
    upserts: [
      {
        recordSync: {
          kind: 'replace',
          records: {
            overflow: {
              o1: { amount: 1e308, k: 'a' },
              o2: { amount: 1e308, k: 'a' },
              o3: { amount: -1e308, k: 'a' },
            },
          },
        },
        summary: makeSummary('doc-overflow'),
      },
    ],
  });
  const sqlOverflow = await store.aggregateRecords({
    aggregates: [{ as: 's', field: 'data.amount', fn: 'sum' }],
    groupBy: ['data.k'],
    recordSet: 'overflow',
  });
  assert(
    sqlOverflow.groups[0]?.metrics.s === 1e308,
    `SQLite overflow parity failed: got ${JSON.stringify(sqlOverflow.groups[0]?.metrics.s)}`
  );
  assertReached('sqlite-1e308-overflow-parity', true);

  rollupWatch.close();
  pivotWatch.close();
  await store.close();
  void docId;
};

// LAW 3: Kanban groupedTopK, Calendar AVL Interval Tree, and Gantt CPM + Scale

const verifyKanbanIntervalAndGanttInvariants = () => {
  // 3A. Kanban groupedTopK early cutoff & O(log N_lane) scale proof
  const scaleN = light ? 10_000 : 50_000;
  const counter: IvmWorkCounter = {
    comparisons: 0,
    intervalProbes: 0,
    joinProbes: 0,
  };
  const kanbanPipeline = compileLiveQueryPipeline(
    normalizeLiveQuerySpec({
      from: { kind: 'records', recordSet: 'cards' },
      groupedTopK: {
        groupBy: 'data.lane',
        orderBy: [{ direction: 'asc', field: 'data.rank' }],
        perGroupLimit: 5,
        perGroupOffset: 0,
      },
    }),
    counter
  );

  const initialDelta = [];
  const lanes = ['todo', 'doing', 'done', 'backlog'];
  for (let i = 0; i < scaleN; i++) {
    const lane = lanes[i % lanes.length];
    initialDelta.push({
      key: JSON.stringify(['d1', 'cards', `c${i}`]),
      row: {
        data: { lane, rank: i },
        docId: parseDocId('d1'),
        recordId: `c${i}`,
        recordSet: 'cards',
      },
      weight: 1 as const,
    });
  }
  const seeded = kanbanPipeline.step(
    new Map([['records:cards', initialDelta]])
  );
  const seededGroups = seeded.data as ReadonlyArray<GroupedTopKGroup<unknown>>;
  assert(seededGroups.length === 4, 'expected 4 Kanban lanes');

  // Out-of-window edit in lane 'todo' (rank scaleN - 4 -> scaleN + 100)
  counter.comparisons = 0;
  const targetIdx = scaleN - 4;
  const outOfWindowStep = kanbanPipeline.step(
    new Map([
      [
        'records:cards',
        [
          {
            key: JSON.stringify(['d1', 'cards', `c${targetIdx}`]),
            row: {
              data: { lane: 'todo', rank: targetIdx },
              docId: parseDocId('d1'),
              recordId: `c${targetIdx}`,
              recordSet: 'cards',
            },
            weight: -1 as const,
          },
          {
            key: JSON.stringify(['d1', 'cards', `c${targetIdx}`]),
            row: {
              data: { lane: 'todo', rank: scaleN + 100 },
              docId: parseDocId('d1'),
              recordId: `c${targetIdx}`,
              recordSet: 'cards',
            },
            weight: 1 as const,
          },
        ],
      ],
    ])
  );
  assert(
    !outOfWindowStep.changed && counter.comparisons <= 250,
    `Kanban out-of-window edit failed early cutoff or O(log N): changed=${String(outOfWindowStep.changed)} comparisons=${counter.comparisons}`
  );
  assertReached('kanban-out-of-window-early-cutoff', true);

  // 3B. Calendar AVL Interval Tree differential oracle & O(log N + K) warm probe proof
  type IntervalRow = { end: number; id: string; start: number };
  const idx = createIntervalIndex<IntervalRow>(
    (r) => ({ present: true, value: r.start }),
    (r) => ({ present: true, value: r.end })
  );
  const rows = new Map<string, { end: number; start: number }>();

  const intervalOps = fc.sample(
    fc.oneof(
      fc.record({
        end: fc.integer({ max: 120, min: 0 }),
        id: fc.integer({ max: 40, min: 1 }).map((n) => `e${n}`),
        kind: fc.constant('set' as const),
        start: fc.integer({ max: 120, min: 0 }),
      }),
      fc.record({
        id: fc.integer({ max: 40, min: 1 }).map((n) => `e${n}`),
        kind: fc.constant('del' as const),
      })
    ),
    { numRuns: light ? 80 : 200, seed: SEED + 1 }
  );

  for (const op of intervalOps) {
    if (op.kind === 'set') {
      idx.upsert(op.id, { end: op.end, id: op.id, start: op.start });
      if (op.end >= op.start) rows.set(op.id, { end: op.end, start: op.start });
      else rows.delete(op.id);
    } else {
      idx.delete(op.id);
      rows.delete(op.id);
    }
  }

  // Test half-open point at start boundary + empty [t, t) + inclusive mode
  idx.upsert('pt_boundary', { end: 50, id: 'pt_boundary', start: 50 });
  rows.set('pt_boundary', { end: 50, start: 50 });

  for (const [rStart, rEnd] of [
    [50, 50],
    [50, 60],
    [10, 40],
    [0, 120],
  ] as const) {
    for (const mode of ['half-open', 'inclusive'] as const) {
      const got = idx
        .queryOverlap(rStart, rEnd, mode)
        .map((m) => m.key)
        .sort();
      const expected: string[] = [];
      for (const [id, { end, start }] of rows) {
        if (mode === 'half-open') {
          if (rStart === rEnd) continue;
          const hit =
            start === end
              ? start >= rStart && start < rEnd
              : start < rEnd && end > rStart;
          if (hit) expected.push(id);
        } else if (start <= rEnd && end >= rStart) {
          expected.push(id);
        }
      }
      expected.sort();
      assert(
        JSON.stringify(got) === JSON.stringify(expected),
        `Interval tree mismatch for [${rStart},${rEnd}] (${mode}): got=${JSON.stringify(got)} expected=${JSON.stringify(expected)}`
      );
    }
  }
  assertReached('interval-half-open-boundary-point-and-empty-window', true);

  // Scale O(log N + K) probe proof on 10k / 50k intervals
  const scaleCounter: IvmWorkCounter = {
    comparisons: 0,
    intervalProbes: 0,
    joinProbes: 0,
  };
  const bigTree = createIntervalIndex<IntervalRow>(
    (r) => ({ present: true, value: r.start }),
    (r) => ({ present: true, value: r.end })
  );
  for (let i = 0; i < scaleN; i++) {
    bigTree.upsert(`ev_${i}`, {
      end: i * 10 + 5,
      id: `ev_${i}`,
      start: i * 10,
    });
  }
  scaleCounter.intervalProbes = 0;
  const sliceHits = bigTree.queryOverlap(
    50_000,
    50_200,
    'half-open',
    scaleCounter
  );
  assert(
    sliceHits.length === 20 && scaleCounter.intervalProbes <= 200,
    `Interval tree scale bound failed: hits=${sliceHits.length} probes=${scaleCounter.intervalProbes}`
  );
  assertReached('interval-tree-sublinear-probes', true);

  // 3C. Gantt CPM 4-type (FS/SS/FF/SF) + global projectFinish shift + 10k/50k chain stack safety
  const cpmTasks: ScheduleTaskInput[] = [
    { duration: 10, id: 'A' },
    {
      dependencies: [{ id: 'A', lag: 1, type: 'SS' }],
      duration: 1,
      id: 'B',
    },
    {
      dependencies: [{ id: 'B', lag: 0, type: 'FF' }],
      duration: 4,
      id: 'C',
    },
    // Disconnected component
    { duration: 3, id: 'D' },
  ];
  const cpm = computeCriticalPath(cpmTasks);
  const byId = new Map(cpm.tasks.map((t) => [t.id, t]));
  assert(
    cpm.projectFinish === 10,
    `expected projectFinish=10, got ${cpm.projectFinish}`
  );
  assert(
    byId.get('A')?.totalFloat === 0 && byId.get('A')?.isCritical === true,
    'non-sink task A finishing last under SS edge must have totalFloat=0 and isCritical=true'
  );
  assert(
    byId.get('D')?.lateFinish === 10 && byId.get('D')?.totalFloat === 7,
    'disconnected task D must anchor lateFinish to global projectFinish=10'
  );

  // Iterative stack-safety proof on 10,000 / 50,000 linear chain
  const chainTasks: ScheduleTaskInput[] = [];
  for (let i = 0; i < scaleN; i++) {
    chainTasks.push({
      dependencies: i === 0 ? [] : [`n${i - 1}`],
      duration: 1,
      id: `n${i}`,
    });
  }
  const chainRes = computeCriticalPath(chainTasks);
  assert(
    chainRes.projectFinish === scaleN && chainRes.cycles.length === 0,
    `CPM ${scaleN}-task chain failed: finish=${chainRes.projectFinish}`
  );
  assertReached('cpm-iterative-chain-and-ss-sink-finish', true);
};

const main = async () => {
  const started = performance.now();
  await verifyRelationalConstraintsInvariants();
  await verifyMultiKeyPivotAndSqlParity();
  verifyKanbanIntervalAndGanttInvariants();
  const ms = Math.round(performance.now() - started);
  console.log(
    `[relational-pivot-invariants] PASS (${light ? 'light' : 'full'}, seed=${SEED}, ${ms}ms)`
  );
};

await main();
