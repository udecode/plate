import {
  definePlugin,
  defineRecordSet,
  property,
  schemaContribution,
} from 'platejs';
import { type DocId, parseDocId } from 'platejs/labs/workspace';
import type {
  GeneratedColumnSpec,
  RecordAggregateSpec,
  SqliteQueryDriver,
  SqliteRow,
  SqliteValue,
} from 'platejs/labs/workspace/query';

import type { WorkspaceQueryFacet } from '@/registry/components/editor/workspace-query-bar';

/** In-memory SQLite (WASM) driver for `createWorkspaceQueryStore`, loaded on demand. */
export const createSqliteWasmDriver = async (): Promise<SqliteQueryDriver> => {
  const { default: sqlite3InitModule } =
    await import('@sqlite.org/sqlite-wasm');
  const sqlite3 = await sqlite3InitModule();
  const db = new sqlite3.oo1.DB(':memory:');

  return {
    batch: (statements) => {
      db.transaction(() => {
        for (const { params, sql } of statements) {
          db.exec({ bind: params ? [...params] : undefined, sql });
        }
      });
    },
    close: () => db.close(),
    exec: (sql, params) => {
      db.exec({ bind: params ? [...params] : undefined, sql });
    },
    query: <TRow extends SqliteRow = SqliteRow>(
      sql: string,
      params?: readonly SqliteValue[]
    ) =>
      // SQLite returns untyped rows; the store owns each query's column shape.
      db.selectObjects(sql, params ? [...params] : undefined) as TRow[],
  };
};

export const deliverableRecords = defineRecordSet('deliverables', {
  fields: {
    budget: property.number({ required: true }),
    owner: property.string({ required: true }),
    priority: property.number({ required: true }),
    status: property.string({ required: true }),
    title: property.string({ required: true }),
  },
  mutable: true,
  scope: 'document',
});

export const DeliverablesPlugin = definePlugin({
  key: 'deliverables',
  build() {
    return [
      schemaContribution(
        { records: { deliverables: deliverableRecords } },
        'deliverables'
      ),
    ];
  },
});

type DeliverableStatus = 'active' | 'at-risk' | 'shipped';

export const DELIVERABLE_STATUSES: readonly string[] = [
  'active',
  'shipped',
  'at-risk',
];

type Deliverable = Readonly<{
  budget: number;
  owner: string;
  priority: 1 | 2 | 3;
  status: DeliverableStatus;
  title: string;
}>;

type SeedDoc = Readonly<{
  bullets: readonly string[];
  collection: 'postmortems' | 'rfcs' | 'runbooks';
  deliverables: readonly Deliverable[];
  intro: string;
  outro: string;
  priority: 1 | 2 | 3;
  section: string;
  slug: string;
  tags: readonly string[];
  team: 'Core' | 'Platform' | 'Revenue';
  title: string;
}>;

const SEED: readonly SeedDoc[] = [
  {
    bullets: [
      'Purge by surrogate key first; a full-zone purge doubles origin load for twenty minutes.',
      'Watch the edge hit ratio in Grafana and hold rollout below 85 percent.',
      'Page the Platform on-call if the origin p99 crosses 400 ms.',
    ],
    collection: 'runbooks',
    deliverables: [
      {
        budget: 40,
        owner: 'Priya Raman',
        priority: 1,
        status: 'shipped',
        title: 'Surrogate-key purge API',
      },
      {
        budget: 25,
        owner: 'Marcus Ode',
        priority: 2,
        status: 'active',
        title: 'Hit-ratio alert in Grafana',
      },
    ],
    intro:
      'Use this runbook when a bad asset or stale pricing page is cached across the edge network after a Q4 deploy.',
    outro:
      'Close the incident only after three regions report a clean cache for ten minutes.',
    priority: 1,
    section: 'Purge sequence',
    slug: 'edge-cache-purge',
    tags: ['edge'],
    team: 'Platform',
    title: 'Edge Cache Purge',
  },
  {
    bullets: [
      'Freeze schema migrations and confirm replica lag is under two seconds.',
      'Promote the standby in us-east-2 with pg_ctl promote and repoint PgBouncer.',
      'Re-enable writes, then rebuild the old primary as a fresh replica.',
    ],
    collection: 'runbooks',
    deliverables: [
      {
        budget: 120,
        owner: 'Lena Vogel',
        priority: 1,
        status: 'active',
        title: 'Automated standby promotion',
      },
      {
        budget: 35,
        owner: 'Ravi Menon',
        priority: 2,
        status: 'shipped',
        title: 'PgBouncer repoint script',
      },
      {
        budget: 60,
        owner: 'Lena Vogel',
        priority: 1,
        status: 'at-risk',
        title: 'Cross-region failover drill',
      },
    ],
    intro:
      'Postgres failover moves writes from the primary to the hot standby when the primary stops answering health checks.',
    outro:
      'Expect about 40 seconds of rejected writes; the checkout queue retries them automatically.',
    priority: 1,
    section: 'Failover steps',
    slug: 'postgres-failover',
    tags: ['postgres'],
    team: 'Core',
    title: 'Postgres Primary Failover',
  },
  {
    bullets: [
      'Pause the invoice cron so new retries stop piling onto the queue.',
      'Drain in batches of 500 and skip cards the processor marked as lost.',
      'Post the drained count in #revenue-ops before resuming the cron.',
    ],
    collection: 'runbooks',
    deliverables: [
      {
        budget: 30,
        owner: 'Dana Whitfield',
        priority: 2,
        status: 'shipped',
        title: 'Batch drain command',
      },
      {
        budget: 45,
        owner: 'Sam Okafor',
        priority: 2,
        status: 'active',
        title: 'Dunning email backoff',
      },
    ],
    intro:
      'Billing retries back up when the payment processor rate-limits us during month-end invoicing.',
    outro:
      'A healthy queue sits under 2,000 jobs by 09:00 UTC on the first of the month.',
    priority: 2,
    section: 'Drain procedure',
    slug: 'billing-retry-queue',
    tags: ['billing'],
    team: 'Revenue',
    title: 'Billing Retry Queue Drain',
  },
  {
    bullets: [
      'Publish the new JWKS key 24 hours before it starts signing tokens.',
      'Flip the signing key flag, then watch 401 rates per client for an hour.',
      'Retire the old key only after the longest refresh token expires.',
    ],
    collection: 'runbooks',
    deliverables: [
      {
        budget: 20,
        owner: 'Tomás Reyes',
        priority: 2,
        status: 'shipped',
        title: 'JWKS overlap window',
      },
      {
        budget: 50,
        owner: 'Aiko Tanaka',
        priority: 1,
        status: 'at-risk',
        title: 'HSM-backed signing keys',
      },
    ],
    intro:
      'Rotate the auth signing key every 90 days, or immediately after any suspected key exposure.',
    outro:
      'Mobile clients cache JWKS for six hours, so never retire a key on the same day.',
    priority: 2,
    section: 'Rotation checklist',
    slug: 'auth-key-rotation',
    tags: ['auth'],
    team: 'Platform',
    title: 'Auth Signing Key Rotation',
  },
  {
    bullets: [
      'Weight titles 4x and tags 2x over body text in the BM25 score.',
      'Return highlighted snippets so results explain why they matched.',
      'Keep p95 latency under 5 ms for 50,000 documents on a laptop.',
    ],
    collection: 'rfcs',
    deliverables: [
      {
        budget: 70,
        owner: 'Ravi Menon',
        priority: 1,
        status: 'active',
        title: 'FTS5 index with prefix search',
      },
      {
        budget: 30,
        owner: 'Marcus Ode',
        priority: 3,
        status: 'active',
        title: 'Snippet highlighting in results',
      },
    ],
    intro:
      'Workspace search today scans every document in memory, and it falls over past a few thousand pages.',
    outro:
      'Ranking stays local, so search keeps working offline and on the plane.',
    priority: 2,
    section: 'Goals',
    slug: 'search-ranking-rfc',
    tags: ['search'],
    team: 'Core',
    title: 'RFC: BM25 Search Ranking',
  },
  {
    bullets: [
      'Store drafts in SQLite on device and sync them when the radio returns.',
      'Merge concurrent edits per block instead of overwriting the whole page.',
      'Show a quiet pending badge rather than a blocking spinner.',
    ],
    collection: 'rfcs',
    deliverables: [
      {
        budget: 90,
        owner: 'Aiko Tanaka',
        priority: 2,
        status: 'active',
        title: 'On-device draft store',
      },
      {
        budget: 40,
        owner: 'Sam Okafor',
        priority: 3,
        status: 'shipped',
        title: 'Pending sync badge',
      },
    ],
    intro:
      'Field teams lose edits when the iOS app drops connectivity in warehouses and on trains.',
    outro:
      'Ship behind a flag to the field sales cohort first, then everyone in January.',
    priority: 3,
    section: 'Proposal',
    slug: 'mobile-offline-rfc',
    tags: ['mobile'],
    team: 'Core',
    title: 'RFC: Offline Drafts on Mobile',
  },
  {
    bullets: [
      'Write usage events to an append-only Postgres table partitioned by day.',
      'Roll events into hourly meters and invoice from the meters, never raw events.',
      'Let customers see the same meter numbers in the billing dashboard.',
    ],
    collection: 'rfcs',
    deliverables: [
      {
        budget: 150,
        owner: 'Dana Whitfield',
        priority: 1,
        status: 'active',
        title: 'Hourly meter rollups',
      },
      {
        budget: 80,
        owner: 'Ravi Menon',
        priority: 1,
        status: 'at-risk',
        title: 'Partitioned usage events table',
      },
      {
        budget: 35,
        owner: 'Priya Raman',
        priority: 2,
        status: 'shipped',
        title: 'Meter dashboard widget',
      },
    ],
    intro:
      'Seat pricing undercharges our heaviest API customers and overcharges small teams.',
    outro:
      'Finance signs off on meter accuracy before the first usage invoice goes out.',
    priority: 1,
    section: 'Design',
    slug: 'usage-billing-rfc',
    tags: ['billing', 'postgres'],
    team: 'Revenue',
    title: 'RFC: Usage-Based Billing Meters',
  },
  {
    bullets: [
      'Verify session tokens in the edge worker so origin skips the auth hop.',
      'Cache revocations for 30 seconds and accept that short window.',
      'Fall back to origin verification when the JWKS fetch fails.',
    ],
    collection: 'rfcs',
    deliverables: [
      {
        budget: 55,
        owner: 'Tomás Reyes',
        priority: 2,
        status: 'active',
        title: 'Edge token verifier',
      },
      {
        budget: 25,
        owner: 'Priya Raman',
        priority: 3,
        status: 'shipped',
        title: 'Revocation cache',
      },
    ],
    intro:
      'Every authenticated request pays a 60 ms round trip to origin just to check the session.',
    outro:
      'Expected win: 45 ms off p50 page loads for logged-in users in APAC.',
    priority: 2,
    section: 'Approach',
    slug: 'edge-auth-rfc',
    tags: ['edge', 'auth'],
    team: 'Platform',
    title: 'RFC: Session Tokens at the Edge',
  },
  {
    bullets: [
      'A cache rule shipped at 14:02 sent checkout POSTs to a cold edge pool.',
      'The edge returned 502s for 23 minutes before the rule was rolled back.',
      'About 1,900 checkouts failed; the billing retry queue recovered 1,400.',
    ],
    collection: 'postmortems',
    deliverables: [
      {
        budget: 30,
        owner: 'Marcus Ode',
        priority: 1,
        status: 'shipped',
        title: 'Cache rule linter in CI',
      },
      {
        budget: 65,
        owner: 'Dana Whitfield',
        priority: 1,
        status: 'active',
        title: 'Checkout canary at the edge',
      },
      {
        budget: 20,
        owner: 'Sam Okafor',
        priority: 2,
        status: 'at-risk',
        title: 'Customer credit runbook',
      },
    ],
    intro:
      'On November 18, checkout returned 502 errors for 23 minutes during the Q4 promo launch.',
    outro:
      'Action items are owned by Revenue and reviewed weekly until the canary ships.',
    priority: 1,
    section: 'Timeline',
    slug: 'checkout-outage',
    tags: ['billing', 'edge'],
    team: 'Revenue',
    title: 'Postmortem: Checkout 502s',
  },
  {
    bullets: [
      'The search reindex job wrote 40 GB of WAL in under an hour.',
      'Replicas fell 11 minutes behind and served stale dashboards.',
      'We now throttle reindex writes when replica lag passes five seconds.',
    ],
    collection: 'postmortems',
    deliverables: [
      {
        budget: 45,
        owner: 'Lena Vogel',
        priority: 2,
        status: 'shipped',
        title: 'Lag-aware reindex throttle',
      },
      {
        budget: 30,
        owner: 'Ravi Menon',
        priority: 3,
        status: 'active',
        title: 'Replica lag SLO alert',
      },
    ],
    intro:
      'A full search reindex flooded Postgres replicas and stalled read traffic for analytics.',
    outro:
      'Next reindex runs on the weekend window with the new throttle enabled.',
    priority: 2,
    section: 'What happened',
    slug: 'replica-lag',
    tags: ['postgres', 'search'],
    team: 'Core',
    title: 'Postmortem: Replica Lag During Reindex',
  },
  {
    bullets: [
      'Android clients refreshed tokens with the retired signing key.',
      'The app retried login forever instead of showing an error.',
      'Roughly 6 percent of mobile users were stuck for two hours.',
    ],
    collection: 'postmortems',
    deliverables: [
      {
        budget: 35,
        owner: 'Aiko Tanaka',
        priority: 1,
        status: 'shipped',
        title: 'Login retry cap',
      },
      {
        budget: 50,
        owner: 'Tomás Reyes',
        priority: 1,
        status: 'at-risk',
        title: 'JWKS refresh on 401',
      },
    ],
    intro:
      'After the October key rotation, some mobile users hit an endless login loop.',
    outro: 'The rotation runbook now requires a 24-hour key overlap.',
    priority: 1,
    section: 'Root cause',
    slug: 'mobile-login-loop',
    tags: ['mobile', 'auth'],
    team: 'Platform',
    title: 'Postmortem: Mobile Login Loop',
  },
  {
    bullets: [
      'Frankfurt edge nodes forwarded search queries to us-east origin.',
      'Queries over 300 ms timed out and showed an empty results page.',
      'Regional search replicas now serve EU traffic directly.',
    ],
    collection: 'postmortems',
    deliverables: [
      {
        budget: 75,
        owner: 'Ravi Menon',
        priority: 2,
        status: 'active',
        title: 'EU search replica',
      },
      {
        budget: 15,
        owner: 'Marcus Ode',
        priority: 3,
        status: 'shipped',
        title: 'Empty-state retry button',
      },
    ],
    intro: 'EU customers saw search timeouts for most of a Tuesday afternoon.',
    outro: 'Search latency for Frankfurt dropped from 340 ms to 28 ms at p95.',
    priority: 3,
    section: 'Impact',
    slug: 'search-timeout',
    tags: ['search', 'edge'],
    team: 'Core',
    title: 'Postmortem: Search Timeouts in EU',
  },
];

const toDocId = (slug: string): DocId => {
  const id = parseDocId(slug);
  if (!id) throw new RangeError(`Invalid doc id "${slug}".`);
  return id;
};

/** Northstar Cloud Q4 release workspace: 12 docs with `deliverables` records. */
export const WORKSPACE_QUERY_DOCS = SEED.map((doc) => ({
  deliverableIds: doc.deliverables.map((_, index) => `d${index + 1}`),
  id: toDocId(doc.slug),
  summary: {
    collection: doc.collection,
    properties: { priority: doc.priority, team: doc.team },
    tags: doc.tags,
    title: doc.title,
  },
  value: {
    children: [
      { children: [{ text: doc.title }], level: 1, type: 'heading' },
      { children: [{ text: doc.intro }], type: 'paragraph' },
      { children: [{ text: doc.section }], level: 2, type: 'heading' },
      ...doc.bullets.map((text) => ({
        children: [{ text }],
        indent: 1,
        listType: 'bulleted',
        type: 'paragraph',
      })),
      { children: [{ text: doc.outro }], type: 'paragraph' },
    ],
    records: {
      deliverables: Object.fromEntries(
        doc.deliverables.map((item, index) => [`d${index + 1}`, item])
      ),
    },
  },
}));

export const WORKSPACE_QUERY_FACETS: readonly WorkspaceQueryFacet[] = [
  {
    id: 'runbooks',
    label: 'Runbooks',
    where: { field: 'collection', op: 'eq', value: 'runbooks' },
  },
  {
    id: 'rfcs',
    label: 'RFCs',
    where: { field: 'collection', op: 'eq', value: 'rfcs' },
  },
  {
    id: 'postmortems',
    label: 'Postmortems',
    where: { field: 'collection', op: 'eq', value: 'postmortems' },
  },
  {
    id: 'p1',
    label: 'P1 Critical',
    where: { field: 'properties.priority', op: 'eq', value: 1 },
  },
  {
    id: 'platform',
    label: 'Platform',
    where: { field: 'properties.team', op: 'eq', value: 'Platform' },
  },
  {
    id: 'billing',
    label: '#billing',
    where: { field: 'tags', op: 'contains', value: 'billing' },
  },
];

export const WORKSPACE_QUERY_GENERATED_COLUMNS: readonly GeneratedColumnSpec[] =
  [
    { name: 'team', path: 'properties.team', table: 'docs', type: 'text' },
    {
      name: 'priority',
      path: 'properties.priority',
      table: 'docs',
      type: 'number',
    },
    { name: 'status', path: 'data.status', table: 'records', type: 'text' },
    { name: 'budget', path: 'data.budget', table: 'records', type: 'number' },
  ];

/** Deliverable count and budget per status across every document. */
export const WORKSPACE_QUERY_AGGREGATE: RecordAggregateSpec = {
  aggregates: [{ as: 'budget', field: 'data.budget', fn: 'sum' }],
  groupBy: ['data.status'],
  recordSet: 'deliverables',
};

/** Budgets are stored in USD thousands. */
export const formatBudget = (thousands: number) =>
  thousands >= 1000
    ? `$${(thousands / 1000).toFixed(thousands % 1000 === 0 ? 0 : 1)}M`
    : `$${thousands}k`;
