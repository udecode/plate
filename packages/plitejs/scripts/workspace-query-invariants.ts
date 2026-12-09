import { Database } from 'bun:sqlite';

import fc from 'fast-check';

import type { EditorJsonValue } from '../src/interfaces/json';
import {
  type DocId,
  type DocSummary,
  evaluateShapeFilter,
  parseDocId,
  type ShapeFilter,
  type WorkspaceLinkKind,
} from '../src/workspace/index';
import {
  compileFts5Query,
  createWorkspaceQueryStore,
  type SqliteQueryDriver,
  type SqliteRow,
  type SqliteStatement,
  type SqliteValue,
} from '../src/workspace/query/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_204;

const createBunBatchDriver = (db: Database): SqliteQueryDriver =>
  Object.freeze({
    batch: (statements: readonly SqliteStatement[]) => {
      const runAll = () => {
        for (const stmt of statements) {
          db.query(stmt.sql).run(...((stmt.params ?? []) as never[]));
        }
      };
      const tx = db.transaction(runAll);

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
    throw new Error(`workspace-query-invariants failed: ${message}`);
  }
};

const mustDocId = (raw: string): DocId => {
  const id = parseDocId(raw);

  if (id === null) {
    throw new Error(`Invalid test doc id: ${raw}`);
  }

  return id;
};

async function verifyDifferentialShapeFilterEquivalence(): Promise<void> {
  const docCount = isLight ? 40 : 120;
  const filterCount = isLight ? 80 : 250;
  const targetPool: DocId[] = Array.from({ length: 8 }, (_, i) =>
    mustDocId(`target-${i}`)
  );
  const propKeys = [
    'status',
    'priority',
    'done',
    'a b',
    'a"b',
    'nested',
    'arr',
  ];
  const scalarArb: fc.Arbitrary<EditorJsonValue> = fc.oneof(
    fc.constant(null),
    fc.boolean(),
    fc.integer({ max: 50, min: -10 }),
    fc.constantFrom('open', 'done', '10', '😀', 'ｆ', 'hello_100%', '')
  );

  const propValueArb: fc.Arbitrary<EditorJsonValue> = fc.oneof(
    scalarArb,
    fc.array(scalarArb, { maxLength: 3 }),
    fc.record({
      a: fc.integer({ max: 5, min: 0 }),
      b: fc.constantFrom('x', 'y'),
    })
  );

  const docArb: fc.Arbitrary<DocSummary> = fc
    .record({
      aliases: fc.uniqueArray(fc.constantFrom('A', 'B', 'C'), { maxLength: 2 }),
      collection: fc.option(fc.constantFrom('notes', 'specs', 'archive'), {
        nil: undefined,
      }),
      links: fc.array(
        fc.record({
          kind: fc.constantFrom<WorkspaceLinkKind>('link', 'embed', 'relation'),
          resolved: fc.boolean(),
          targetIdx: fc.integer({ max: targetPool.length - 1, min: 0 }),
        }),
        { maxLength: 3 }
      ),
      props: fc.dictionary(fc.constantFrom(...propKeys), propValueArb, {
        maxKeys: 5,
      }),
      tags: fc.uniqueArray(fc.constantFrom('eng', 'ops', 'q4', 'urgent'), {
        maxLength: 3,
      }),
      title: fc.constantFrom('Alpha', 'Beta', 'Gamma', '😀 Note', 'ｆ Note'),
    })
    .map((raw, idx) =>
      Object.freeze({
        aliases: [...raw.aliases].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        ...(raw.collection !== undefined ? { collection: raw.collection } : {}),
        id: mustDocId(`fuzz-${idx}`),
        links: raw.links.map((l) =>
          l.resolved
            ? {
                kind: l.kind,
                resolved: true as const,
                targetId: targetPool[l.targetIdx] ?? mustDocId('target-0'),
              }
            : {
                kind: l.kind,
                resolved: false as const,
                unresolvedTarget: `target-${l.targetIdx}`,
              }
        ),
        properties: raw.props,
        summaryRevision: 1,
        tags: [...raw.tags].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        title: raw.title,
      })
    );

  const docs = fc.sample(docArb, { numRuns: docCount, seed }).map((d, i) => ({
    ...d,
    id: mustDocId(`fuzz-${i}`),
  }));

  const fieldArb = fc.constantFrom(
    'id',
    'title',
    'collection',
    'tags',
    'aliases',
    'properties.status',
    'properties.priority',
    'properties.done',
    'properties.a b',
    'properties.a"b',
    'properties.nested',
    'properties.nested.a',
    'properties.arr',
    'properties.arr.0',
    'properties.missing'
  );

  const filterArb: fc.Arbitrary<ShapeFilter> = fc.letrec((tie) => ({
    leaf: fc.oneof(
      fc.record({
        field: fieldArb,
        op: fc.constantFrom<'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq'>(
          'eq',
          'neq',
          'gt',
          'gte',
          'lt',
          'lte'
        ),
        value: propValueArb,
      }),
      fc.record({
        field: fieldArb,
        op: fc.constant<'contains'>('contains'),
        value: propValueArb,
      }),
      fc.record({
        field: fieldArb,
        op: fc.constant<'exists'>('exists'),
        value: fc.option(fc.boolean(), { nil: undefined }),
      }),
      fc.record({
        field: fieldArb,
        op: fc.constant<'in'>('in'),
        values: fc.array(scalarArb, { maxLength: 3 }),
      }),
      fc.record({
        kind: fc.option(
          fc.constantFrom<WorkspaceLinkKind>('link', 'embed', 'relation'),
          { nil: undefined }
        ),
        op: fc.constant<'linksTo'>('linksTo'),
        targetId: fc.constantFrom(...targetPool),
      })
    ),
    node: fc.oneof(
      { maxDepth: 3 },
      tie('leaf') as fc.Arbitrary<ShapeFilter>,
      fc.record({
        filters: fc.array(tie('node') as fc.Arbitrary<ShapeFilter>, {
          maxLength: 3,
        }),
        op: fc.constantFrom<'and' | 'or'>('and', 'or'),
      }),
      fc.record({
        filter: tie('node') as fc.Arbitrary<ShapeFilter>,
        op: fc.constant<'not'>('not'),
      })
    ),
  })).node;

  const filters = fc.sample(filterArb, {
    numRuns: filterCount,
    seed: seed + 1,
  });

  const assertDifferentialIdsEqual = (
    expected: readonly DocId[],
    actual: readonly DocId[],
    withGc: boolean,
    filterIndex: number,
    filter: ShapeFilter
  ): void => {
    if (
      expected.length !== actual.length ||
      expected.some((id, idx) => id !== actual[idx])
    ) {
      throw new Error(
        `shape-filter-differential: mismatch (withGc=${withGc}, filter#${filterIndex}): ${JSON.stringify(filter)}\nexpected=${JSON.stringify(expected)}\nactual=${JSON.stringify(actual)}`
      );
    }
  };

  let totalComparisons = 0;
  let sawNonEmptyMatch = 0;
  let sawPartialMatch = 0;
  let sawEmptyMatch = 0;
  let sawWithGc = false;
  let sawWithoutGc = false;
  let calibrationSample: {
    actual: readonly DocId[];
    expected: readonly DocId[];
    filter: ShapeFilter;
    filterIndex: number;
    withGc: boolean;
  } | null = null;

  for (const withGc of [false, true]) {
    if (withGc) {
      sawWithGc = true;
    } else {
      sawWithoutGc = true;
    }
    const db = new Database(':memory:');
    const store = await createWorkspaceQueryStore({
      driver: createBunBatchDriver(db),
      fts: false,
      generatedColumns: withGc
        ? [
            {
              name: 'status',
              path: 'properties.status',
              table: 'docs',
              type: 'text',
            },
            {
              name: 'priority',
              path: 'properties.priority',
              table: 'docs',
              type: 'number',
            },
            {
              name: 'done',
              path: 'properties.done',
              table: 'docs',
              type: 'boolean',
            },
          ]
        : [],
    });

    await store.rebuild(docs.map((summary) => ({ bodyText: '', summary })));

    for (const [i, filter] of filters.entries()) {
      const expected = docs
        .filter((d) => evaluateShapeFilter(d, filter))
        .map((d) => d.id)
        .sort();
      const page = await store.queryDocs({ limit: 500, where: filter });
      const actual = page.items.map((d) => d.id).sort();

      assertDifferentialIdsEqual(expected, actual, withGc, i, filter);
      totalComparisons += 1;
      if (actual.length === 0) {
        sawEmptyMatch += 1;
      } else {
        sawNonEmptyMatch += 1;
        if (actual.length < docs.length) {
          sawPartialMatch += 1;
        }
        calibrationSample = {
          actual,
          expected,
          filter,
          filterIndex: i,
          withGc,
        };
      }
    }

    await store.close();
    db.close();
  }

  assertReached(
    'workspace-query:differential-shape-filter',
    totalComparisons === filterCount * 2 &&
      sawWithGc &&
      sawWithoutGc &&
      sawNonEmptyMatch > 0 &&
      sawPartialMatch > 0 &&
      sawEmptyMatch > 0 &&
      calibrationSample !== null,
    `comparisons=${totalComparisons}/${filterCount * 2}, nonEmpty=${sawNonEmptyMatch}, partial=${sawPartialMatch}, empty=${sawEmptyMatch}`
  );
  if (calibrationSample) {
    const sample = calibrationSample;
    assertCalibration(
      'workspace-query:shape-filter-differential',
      'shape-filter-differential',
      () => {
        assertDifferentialIdsEqual(
          sample.expected,
          sample.actual.slice(1),
          sample.withGc,
          sample.filterIndex,
          sample.filter
        );
      }
    );
  }

  console.log(
    `[ok] differential ShapeFilter equivalence: ${docCount} docs x ${filterCount} filters x 2 (with/without generatedColumns)`
  );
}

async function verifyFts5SafetyAndIntegrity(): Promise<void> {
  const fuzzCount = isLight ? 80 : 200;
  const db = new Database(':memory:');
  const store = await createWorkspaceQueryStore({
    driver: createBunBatchDriver(db),
  });

  await store.rebuild([
    {
      bodyText:
        'Quarterly engineering budget review with kubernetes benchmarks',
      summary: {
        aliases: ['Q4'],
        id: mustDocId('fts-1'),
        links: [],
        properties: { status: 'open' },
        summaryRevision: 1,
        tags: ['finance'],
        title: 'Budget Plan',
      },
    },
    {
      bodyText: 'Distributed local-first SQLite OPFS worker architecture',
      summary: {
        aliases: [],
        id: mustDocId('fts-2'),
        links: [],
        properties: { status: 'draft' },
        summaryRevision: 1,
        tags: ['eng'],
        title: 'Query Engine',
      },
    },
  ]);

  // Property-only update + text update + delete cycle
  await store.ingest({
    upserts: [
      {
        summary: {
          aliases: ['Q4'],
          id: mustDocId('fts-1'),
          links: [],
          properties: { status: 'done' },
          summaryRevision: 2,
          tags: ['finance'],
          title: 'Budget Plan',
        },
      },
    ],
  });
  await store.ingest({ removes: [mustDocId('fts-2')] });

  const integrity = await store.verifyIntegrity();

  assert(
    integrity.ok,
    `Strict FTS5 integrity-check failed: ${integrity.reason}`
  );

  const fuzzQueries = fc.sample(
    fc.oneof(
      fc.string({ maxLength: 40 }),
      fc.string({ maxLength: 40, unit: 'grapheme' }),
      fc.constantFrom(
        'foo\0bar',
        '"unclosed',
        '---***',
        'NEAR/3 (a OR NOT b)',
        'budget^10 title:plan',
        '"release plan" -draft',
        'release -well-known',
        '产品路线图 -"草稿"',
        `release ${Array.from({ length: 300 }, (_, i) => `-x${i}`).join(' ')}`
      )
    ),
    { numRuns: fuzzCount, seed: seed + 2 }
  );

  let ftsQueriesExecuted = 0;

  for (const raw of fuzzQueries) {
    compileFts5Query(raw);
    await store.searchDocs({ query: raw });
    ftsQueriesExecuted += 1;
  }

  await store.close();
  db.close();
  assertReached(
    'workspace-query:fts5-fuzz-and-integrity',
    ftsQueriesExecuted === fuzzCount && integrity.ok,
    `queries=${ftsQueriesExecuted}/${fuzzCount}, integrity=${integrity.ok}`
  );
  console.log(
    `[ok] FTS5 query fuzz (${fuzzCount} arbitrary inputs) + strict rank=1 integrity-check`
  );
}

async function verifyQueryPlansAndScale(): Promise<void> {
  const noteCount = isLight ? 1000 : 10_000;
  const recordCount = isLight ? 10_000 : 100_000;

  const db = new Database(':memory:');
  const driver = createBunBatchDriver(db);
  const store = await createWorkspaceQueryStore({
    driver,
    generatedColumns: [
      {
        name: 'status',
        path: 'properties.status',
        table: 'docs',
        type: 'text',
      },
      {
        name: 'priority',
        path: 'data.priority',
        table: 'records',
        type: 'number',
      },
    ],
  });

  // Bulk-populate `noteCount` notes and `recordCount` `#1` records directly into SQLite
  const tBuildStart = performance.now();
  const docs = Array.from({ length: noteCount }, (_, i) => ({
    bodyText:
      i % 50 === 0
        ? `Quarterly architecture review milestone ${i} with SQLite FTS5 indexing`
        : `Daily engineering note ${i} covering workspace sync and collaboration`,
    summary: {
      aliases: i % 10 === 0 ? [`Note-${i}`] : [],
      collection: i % 2 === 0 ? 'notes' : 'specs',
      id: mustDocId(`note-${String(i).padStart(5, '0')}`),
      links: [],
      properties: {
        rank: i % 100,
        status: i % 3 === 0 ? 'open' : i % 3 === 1 ? 'review' : 'done',
      },
      summaryRevision: 1,
      tags: i % 4 === 0 ? ['eng', 'core'] : ['general'],
      title: `Document ${i}`,
    } satisfies DocSummary,
  }));

  await store.rebuild(docs);

  // Seed `recordCount` rows in `tasks` record set
  const insertRec = db.query(
    'INSERT INTO "wq_records" (doc_id, record_set, record_id, data_json) VALUES (?, ?, ?, ?)'
  );
  const seedRecords = db.transaction(() => {
    for (let i = 0; i < recordCount; i += 1) {
      const docId = `note-${String(i % noteCount).padStart(5, '0')}`;
      const priority = i % 1000;
      const status = i % 4 === 0 ? 'open' : 'closed';

      insertRec.run(
        docId,
        'tasks',
        `row-${String(i).padStart(6, '0')}`,
        `{"points":${(i % 13) + 1},"priority":${priority},"status":"${status}"}`
      );
    }
  });

  seedRecords();
  const buildMs = performance.now() - tBuildStart;

  // Verify EXPLAIN QUERY PLAN uses B-tree indexes (zero full-table SCAN!)
  const docPlan = db
    .query(
      'EXPLAIN QUERY PLAN SELECT summary_json FROM "wq_docs" d WHERE d."gc_status" = ? COLLATE BINARY ORDER BY d.doc_id COLLATE BINARY ASC LIMIT 50'
    )
    .all('open') as ReadonlyArray<{ detail: string }>;
  const recPlan = db
    .query(
      'EXPLAIN QUERY PLAN SELECT doc_id, record_set, record_id, data_json FROM "wq_records" r WHERE r.record_set = ? COLLATE BINARY AND r."gc_priority" >= ? ORDER BY r."gc_priority" DESC, r.doc_id COLLATE BINARY DESC, r.record_set COLLATE BINARY DESC, r.record_id COLLATE BINARY DESC LIMIT 50'
    )
    .all('tasks', 950) as ReadonlyArray<{ detail: string }>;

  const assertIndexQueryPlan = (
    observedDocPlan: ReadonlyArray<{ detail: string }>,
    observedRecPlan: ReadonlyArray<{ detail: string }>
  ): void => {
    if (
      !observedDocPlan.some((row) =>
        /USING (?:COVERING )?INDEX wq_idx_docs_gc_status/.test(row.detail)
      )
    ) {
      throw new Error(
        `query-plan-index: expected docs query to use wq_idx_docs_gc_status, got: ${JSON.stringify(observedDocPlan)}`
      );
    }
    if (
      !observedRecPlan.some((row) =>
        /USING (?:COVERING )?INDEX wq_idx_records_gc_priority/.test(row.detail)
      )
    ) {
      throw new Error(
        `query-plan-index: expected records query to use wq_idx_records_gc_priority, got: ${JSON.stringify(observedRecPlan)}`
      );
    }
    if (
      observedRecPlan.some((row) =>
        row.detail.includes('USE TEMP B-TREE FOR ORDER BY')
      )
    ) {
      throw new Error(
        `query-plan-index: expected zero temp B-tree sort on indexed records ORDER BY DESC, got: ${JSON.stringify(observedRecPlan)}`
      );
    }
  };

  assertIndexQueryPlan(docPlan, recPlan);
  assertCalibration(
    'workspace-query:query-plan-index',
    'query-plan-index',
    () => {
      assertIndexQueryPlan(docPlan, [
        ...recPlan,
        { detail: 'USE TEMP B-TREE FOR ORDER BY' },
      ]);
    }
  );

  // Measure cold-open (new WorkspaceQueryStore over existing populated SQLite DB)
  await store.close();
  const tColdStart = performance.now();
  const coldStore = await createWorkspaceQueryStore({
    driver,
    generatedColumns: [
      {
        name: 'status',
        path: 'properties.status',
        table: 'docs',
        type: 'text',
      },
      {
        name: 'priority',
        path: 'data.priority',
        table: 'records',
        type: 'number',
      },
    ],
  });
  const firstDocPage = await coldStore.queryDocs({
    limit: 50,
    where: { field: 'properties.status', op: 'eq', value: 'open' },
  });
  const coldOpenPlusQueryMs = performance.now() - tColdStart;

  assert(
    firstDocPage.items.length === 50,
    'Expected 50 open docs on cold start'
  );

  const tFtsStart = performance.now();
  const ftsRes = await coldStore.searchDocs({
    limit: 20,
    query: 'architecture sqlite fts5',
    where: { field: 'properties.status', op: 'eq', value: 'open' },
  });
  const ftsMs = performance.now() - tFtsStart;

  assert(ftsRes.items.length > 0, 'Expected BM25 FTS5 hits across vault');

  const tRecStart = performance.now();
  const recPage1 = await coldStore.queryRecords({
    limit: 50,
    orderBy: [{ direction: 'desc', field: 'data.priority', nulls: 'last' }],
    recordSet: 'tasks',
    where: { field: 'data.priority', op: 'gte', value: 950 },
  });
  assert(recPage1.nextCursor !== null, 'Expected nextCursor on recPage1');
  const recPage2 = await coldStore.queryRecords({
    cursor: recPage1.nextCursor ?? undefined,
    limit: 50,
    orderBy: [{ direction: 'desc', field: 'data.priority', nulls: 'last' }],
    recordSet: 'tasks',
    where: { field: 'data.priority', op: 'gte', value: 950 },
  });
  const recTwoPagesMs = performance.now() - tRecStart;

  assert(
    recPage1.items.length === 50 && recPage2.items.length === 50,
    'Expected 50+50 paged records'
  );
  const topPriority = recPage1.items[0]?.data.priority;

  assert(
    Number(topPriority) === 999,
    `Expected top priority 999, got ${JSON.stringify(topPriority)}`
  );

  const tAggStart = performance.now();
  const agg = await coldStore.aggregateRecords({
    aggregates: [
      { as: 'totalPoints', field: 'data.points', fn: 'sum' },
      { as: 'maxPriority', field: 'data.priority', fn: 'max' },
    ],
    groupBy: ['data.status'],
    recordSet: 'tasks',
  });
  const aggMs = performance.now() - tAggStart;

  assert(
    agg.groups.length === 2,
    `Expected 2 status groups, got ${agg.groups.length}`
  );
  assert(
    agg.groups.reduce((sum, g) => sum + g.count, 0) === recordCount,
    'Aggregate group counts must sum to total recordCount'
  );

  const integrity = await coldStore.verifyIntegrity();

  assert(
    integrity.ok,
    `Post-scale strict FTS5 integrity-check failed: ${integrity.reason}`
  );

  await coldStore.close();
  db.close();

  // Deterministic multi-tenant FTS5 work-count proof: ftsFilterFields narrows FTS5 candidates from N to tenant docs.
  const mtDb = new Database(':memory:');
  const mtDriver = createBunBatchDriver(mtDb);
  const mtStore = await createWorkspaceQueryStore({
    driver: mtDriver,
    ftsFilterFields: ['properties.ownerId'],
  });
  const mtDocs: WorkspaceQueryIngestDoc[] = [];

  for (let i = 0; i < 1000; i += 1) {
    const owner = i < 5 ? 'tenant_target' : `tenant_${i % 200}`;

    mtDocs.push({
      bodyText: `Weekly meeting roadmap item ${i}`,
      summary: {
        aliases: [],
        id: `mt-${i}` as DocId,
        links: [],
        properties: { ownerId: owner },
        summaryRevision: 1,
        tags: [],
        title: `Meeting ${i}`,
      },
    });
  }
  await mtStore.rebuild(mtDocs);

  let lastScopedMatch = '';
  const origQuery = mtDriver.query;
  const trackingDriver: SqliteQueryDriver = {
    ...mtDriver,
    query: (sql, params) => {
      if (sql.includes('docs_fts') && params) {
        const matchParam = params.find(
          (val) => typeof val === 'string' && val.includes('scope_tokens')
        );

        if (typeof matchParam === 'string') {
          lastScopedMatch = matchParam;
        }
      }

      return origQuery(sql, params);
    },
  };
  const mtReadStore = await createWorkspaceQueryStore({
    driver: trackingDriver,
    ftsFilterFields: ['properties.ownerId'],
  });
  const mtRes = await mtReadStore.searchDocs({
    limit: 20,
    query: 'meeting',
    where: { field: 'properties.ownerId', op: 'eq', value: 'tenant_target' },
  });

  assert(
    mtRes.items.length === 5 && lastScopedMatch.includes('scope_tokens'),
    `Expected 5 scoped hits with FTS5 scope_tokens intersection, got hits=${mtRes.items.length}`
  );
  const unscopedCandidates = Number(
    (
      mtDb
        .query(
          `SELECT COUNT(*) AS c FROM "wq_docs_fts" WHERE "wq_docs_fts" MATCH '"meeting"*'`
        )
        .get() as { c: number }
    ).c
  );
  const scopedCandidates = Number(
    (
      mtDb
        .query(
          `SELECT COUNT(*) AS c FROM "wq_docs_fts" WHERE "wq_docs_fts" MATCH ?`
        )
        .get(lastScopedMatch) as { c: number }
    ).c
  );

  assert(
    unscopedCandidates === 1000 && scopedCandidates === 5,
    `Expected FTS5 candidate reduction 1000 -> 5, got ${unscopedCandidates} -> ${scopedCandidates}`
  );
  const mtIntegrity = await mtReadStore.verifyIntegrity();

  assert(mtIntegrity.ok, 'Multi-tenant scoped FTS5 integrity-check failed');
  await mtReadStore.close();
  await mtStore.close();
  mtDb.close();

  assertReached(
    'workspace-query:scale-plans-fts-and-paging',
    firstDocPage.items.length === 50 &&
      ftsRes.items.length > 0 &&
      recPage1.items.length === 50 &&
      recPage2.items.length === 50 &&
      agg.groups.length === 2 &&
      integrity.ok &&
      unscopedCandidates === 1000 &&
      scopedCandidates === 5,
    `docs=${firstDocPage.items.length}, ftsHits=${ftsRes.items.length}, scopedCandidates=${scopedCandidates}/${unscopedCandidates}, rec1=${recPage1.items.length}, rec2=${recPage2.items.length}, groups=${agg.groups.length}`
  );

  console.log(
    `[ok] scale & EXPLAIN QUERY PLAN (${noteCount.toLocaleString()} notes, ${recordCount.toLocaleString()} records, multi-tenant FTS5 ${unscopedCandidates}->${scopedCandidates} candidates): build=${buildMs.toFixed(1)}ms coldOpen+query=${coldOpenPlusQueryMs.toFixed(1)}ms fts5=${ftsMs.toFixed(1)}ms rec2Pages=${recTwoPagesMs.toFixed(1)}ms agg=${aggMs.toFixed(1)}ms`
  );
}

await verifyDifferentialShapeFilterEquivalence();
await verifyFts5SafetyAndIntegrity();
await verifyQueryPlansAndScale();
console.log('workspace-query-invariants: ALL PASS');
