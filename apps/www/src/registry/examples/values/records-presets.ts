import type { Value } from 'platejs';

import {
  type RelationalWorkspaceInput,
  type RollupAggKind,
  type WorkspaceRecord,
  decimal,
  formatFormulaScalar,
} from '@/registry/components/editor/records-engine';

export type RecordsWorkspaceNote = Readonly<{
  label: string;
  markdown: string;
  path: string;
}>;

function serializeFrontmatterValue(
  value: WorkspaceRecord['properties'][string]
): string {
  if (Array.isArray(value)) {
    return `[${value.join(', ')}]`;
  }
  const text = formatFormulaScalar(value);
  if (/[:#[\]{}&*!|>'"%@`]/u.test(text)) {
    return JSON.stringify(text);
  }
  return text;
}

export function syncRecordsToNotes(
  prev: readonly RecordsWorkspaceNote[],
  nextRecords: readonly WorkspaceRecord[]
): readonly RecordsWorkspaceNote[] {
  const byPath = new Map(prev.map((item) => [item.path, item]));
  return nextRecords.map((record) => {
    const existing = byPath.get(record.file.path);
    const label =
      formatFormulaScalar(record.properties.title ?? null) ||
      existing?.label ||
      record.file.name;
    const baseMarkdown = existing?.markdown ?? '---\n---\n';
    const match = /^---\r?\n([\s\S]*?)\r?\n---([\s\S]*)$/u.exec(baseMarkdown);
    const body = match ? match[2] : `\n${baseMarkdown}`;
    const existingLines = match ? match[1].split(/\r?\n/u) : [];
    const remaining = new Map(Object.entries(record.properties));
    const nextLines: string[] = [];

    for (const line of existingLines) {
      const keyMatch = /^([A-Za-z0-9_-]+)\s*:/u.exec(line);
      if (!keyMatch || !remaining.has(keyMatch[1])) {
        nextLines.push(line);
        continue;
      }
      const key = keyMatch[1];
      const value = remaining.get(key) ?? null;
      remaining.delete(key);
      if (value !== null && value !== '') {
        nextLines.push(`${key}: ${serializeFrontmatterValue(value)}`);
      }
    }
    for (const [key, value] of remaining) {
      if (value !== null && value !== '') {
        nextLines.push(`${key}: ${serializeFrontmatterValue(value)}`);
      }
    }

    return {
      label,
      markdown: `---\n${nextLines.join('\n')}\n---${body}`,
      path: record.file.path,
    };
  });
}

export type RecordsSectorPreset = Readonly<{
  document: Value;
  id: 'deal-quote' | 'finance-expenses' | 'hiring-pipeline' | 'product-launch';
  label: string;
  notes: readonly RecordsWorkspaceNote[];
  query: string;
}>;

const cell = (text: string, header?: boolean) => ({
  children: [{ children: [{ text }], type: 'paragraph' }],
  ...(header ? { header: true } : {}),
  type: 'tableCell',
});

// Ledger formulas address columns by their slugged header: "Unit Price" is
// `unit_price`, "Annual Cost" is `annual_cost`.
const ledgerTable = (
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>
) => ({
  children: [
    {
      children: headers.map((header) => cell(header, true)),
      type: 'tableRow',
    },
    ...rows.map((row) => ({
      children: row.map((text) => cell(text)),
      type: 'tableRow',
    })),
  ],
  type: 'table',
});

const note = (path: string, label: string, lines: readonly string[]) => ({
  label,
  markdown: lines.join('\n'),
  path,
});

const rollup = (
  id: string,
  name: string,
  agg: RollupAggKind,
  targetColumn: string,
  filter?: string
) => ({
  agg,
  ...(filter ? { filter } : {}),
  id,
  kind: 'rollup' as const,
  name,
  relationColumn: 'deals',
  targetColumn,
});

export const INITIAL_RELATIONAL_ACCOUNTS: RelationalWorkspaceInput = {
  tables: [
    {
      rows: [
        { cells: { name: 'Acme Corp', tier: 'Enterprise' }, id: 'acme' },
        {
          cells: { name: 'Northstar Legal', tier: 'Business' },
          id: 'northstar',
        },
        { cells: { name: 'Studio Kite', tier: 'Pro' }, id: 'kite' },
      ],
      schema: {
        columns: [
          { id: 'name', kind: 'text', name: 'Account' },
          { id: 'tier', kind: 'select', name: 'Tier' },
          rollup('won_arr', 'Won ARR', 'sum', 'arr', 'status == "Won"'),
          rollup('deal_count', 'Deal count', 'count', 'arr'),
          rollup('stages', 'Stages', 'unique', 'status'),
          {
            formula: 'won_arr * 0.08',
            id: 'commission',
            kind: 'formula',
            name: 'Commission',
          },
        ],
        id: 'accounts',
        name: 'Accounts',
        primaryColumn: 'name',
      },
    },
    {
      rows: [
        ['acme-renewal', 'Acme Renewal', 'acme', 'Won', '44700'],
        ['acme-expansion', 'Acme Expansion', 'acme', 'Proposal', '17880'],
        ['northstar-cpq', 'Northstar CPQ', 'northstar', 'Won', '107388'],
        ['kite-workspace', 'Kite Workspace', 'kite', 'Discovery', '10728'],
      ].map(([id, title, account, status, arr]) => ({
        cells: { account, arr: decimal(arr), status, title },
        id,
      })),
      schema: {
        columns: [
          { id: 'title', kind: 'text', name: 'Deal' },
          {
            backlinkColumn: 'deals',
            id: 'account',
            kind: 'relation',
            multiple: false,
            name: 'Account',
            targetTable: 'accounts',
            twoWay: true,
          },
          { id: 'status', kind: 'select', name: 'Stage' },
          { id: 'arr', kind: 'number', name: 'ARR' },
        ],
        id: 'deals',
        name: 'Deals',
        primaryColumn: 'title',
      },
    },
  ],
};

const RATE = 'XLOOKUP(sku, rate_card!A2:A4, rate_card!C2:C4)';
const PLAN = '=INDEX(rate_card!A2:C4, MATCH(sku, rate_card!A2:A4, 0), 2)';
const MONTHLY = '=ROUND(PMT(0.005, 36, -line_total), 2)';

export const RECORDS_SECTOR_PRESETS: readonly RecordsSectorPreset[] = [
  {
    document: [
      { children: [{ text: 'Rate Card' }], level: 2, type: 'heading' },
      {
        children: [
          {
            text: 'List prices. Change one and the quote below reprices.',
          },
        ],
        type: 'paragraph',
      },
      ledgerTable(
        ['SKU', 'Plan', 'Unit Price'],
        [
          ['PRO-SEAT', 'Plate Pro seat', '149.00'],
          ['BIZ-SEAT', 'Plate Business seat', '499.00'],
          ['SLA', 'Priority support SLA', '99.50'],
        ]
      ),
      { children: [{ text: 'Deal Quote' }], level: 2, type: 'heading' },
      {
        children: [
          {
            text: 'Northstar Legal, 36-month term at 6% APR. Edit a quantity or SKU.',
          },
        ],
        type: 'paragraph',
      },
      ledgerTable(
        ['SKU', 'Plan', 'Qty', 'Rate', 'Line Total', 'Monthly'],
        [
          ['BIZ-SEAT', PLAN, '12', `=${RATE}`, '=qty * rate', MONTHLY],
          ['PRO-SEAT', PLAN, '25', `=${RATE}`, '=qty * rate', MONTHLY],
          ['SLA', PLAN, '1', `=${RATE}`, '=qty * rate', MONTHLY],
          ['Quote Total', '', '', '', '=SUM(line_total)', '=SUM(monthly)'],
        ]
      ),
      { children: [{ text: 'Active Pipeline' }], level: 3, type: 'heading' },
    ],
    id: 'deal-quote',
    label: 'Deal Quote',
    notes: [
      note('deals/acme-renewal.md', 'Acme Renewal', [
        '---',
        'title: Acme Enterprise Renewal',
        'owner: Ada',
        'status: Won',
        'seats: 25',
        'unit_price: 149.00',
        'tags: [enterprise, q4]',
        '---',
        'Annual renewal signed with self-hosted Cloudflare sync.',
      ]),
      note('deals/northstar-cpq.md', 'Northstar CPQ', [
        '---',
        'title: Northstar Legal CPQ',
        'owner: Grace',
        'status: Proposal',
        'seats: 12',
        'unit_price: 499.00',
        'tags: [legal, business]',
        '---',
        'Requires field-level ACLs and verified contract totals.',
      ]),
      note('deals/studio-kite.md', 'Studio Kite', [
        '---',
        'title: Studio Kite Workspace',
        'owner: Lin',
        'status: Discovery',
        'seats: 6',
        'unit_price: 149.00',
        'tags: [pro, design]',
        '---',
        'Evaluating frontmatter query views for client workspaces.',
      ]),
    ],
    query: [
      'filters:',
      '  and:',
      '    - file.inFolder("deals")',
      '    - seats >= 5',
      'formulas:',
      '  arr: "seats * unit_price"',
      "  formatted_arr: \"if(seats, '$' + (seats * unit_price).toFixed(2), '$0.00')\"",
      'properties:',
      '  title:',
      '    displayName: Deal',
      '  owner:',
      '    displayName: Owner',
      '  status:',
      '    displayName: Stage',
      '  seats:',
      '    displayName: Seats',
      '  file.name:',
      '    displayName: Deal Note',
      '  formula.arr:',
      '    displayName: Monthly Value ($)',
      '  formula.formatted_arr:',
      '    displayName: Monthly Value',
      'views:',
      '  - type: table',
      '    name: Pipeline Table',
      '    order: [title, owner, status, seats, formula.arr]',
      '    sort:',
      '      - property: formula.arr',
      '        direction: DESC',
      '    summaries:',
      '      seats: Sum',
      '      formula.arr: Sum',
      '  - type: board',
      '    name: Stage Board',
      '    order: [title, owner, seats, formula.formatted_arr]',
      '    groupBy:',
      '      property: status',
      '      direction: ASC',
      '  - type: cards',
      '    name: Deal Cards',
      '    order: [title, owner, status, seats, formula.formatted_arr]',
    ].join('\n'),
  },
  {
    document: [
      {
        children: [{ text: 'Winter Launch Budget' }],
        level: 2,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'Edit a budget or spend cell, then open Chart or Pivot under the table: every view recalculates as you type.',
          },
        ],
        type: 'paragraph',
      },
      ledgerTable(
        [
          'Workstream',
          'Region',
          'Owner',
          'Start',
          'End',
          'Budget',
          'Spent',
          'Remaining',
        ],
        [
          [
            'Brand campaign',
            'NA',
            'Priya',
            '2026-12-01',
            '2026-12-19',
            '42000',
            '18500',
            '=budget - spent',
          ],
          [
            'Developer docs',
            'EU',
            'Marcus',
            '2026-12-03',
            '2026-12-12',
            '12000',
            '4200',
            '=budget - spent',
          ],
          [
            'Launch event',
            'NA',
            'Dana',
            '2026-12-15',
            '2026-12-17',
            '30000',
            '9000',
            '=budget - spent',
          ],
          [
            'Partner webinars',
            'APAC',
            'Lin',
            '2026-12-08',
            '2026-12-22',
            '8500',
            '1200',
            '=budget - spent',
          ],
          [
            'Paid social',
            'EU',
            'Grace',
            '2026-12-10',
            '2026-12-31',
            '26000',
            '6400',
            '=budget - spent',
          ],
          [
            'Press kit',
            'APAC',
            'Ada',
            '2026-12-02',
            '2026-12-05',
            '4000',
            '3800',
            '=budget - spent',
          ],
          [
            'Total',
            '',
            '',
            '',
            '',
            '=SUM(budget)',
            '=SUM(spent)',
            '=SUM(remaining)',
          ],
        ]
      ),
      {
        children: [{ text: 'Launch Plan' }],
        level: 3,
        type: 'heading',
      },
    ],
    id: 'product-launch',
    label: 'Product Launch',
    notes: [
      note('launch/positioning.md', 'Positioning', [
        '---',
        'title: Positioning brief',
        'owner: Priya',
        'status: Done',
        'region: Global',
        'start: 2026-11-24',
        'end: 2026-11-28',
        'budget: 6000',
        '---',
        'Message house and pricing page copy, signed off by sales.',
      ]),
      note('launch/beta-program.md', 'Beta Program', [
        '---',
        'title: Beta program',
        'owner: Marcus',
        'status: In progress',
        'region: NA',
        'start: 2026-12-01',
        'end: 2026-12-12',
        'depends_on: "positioning:FS"',
        'budget: 15000',
        '---',
        'Forty design partners on the private build; weekly feedback calls.',
      ]),
      note('launch/docs-site.md', 'Docs Site', [
        '---',
        'title: Docs site',
        'owner: Ada',
        'status: In progress',
        'region: EU',
        'start: 2026-12-02',
        'end: 2026-12-16',
        'depends_on: "positioning:FS"',
        'budget: 9000',
        '---',
        'Quickstart, API reference and three migration guides.',
      ]),
      note('launch/press-kit.md', 'Press Kit', [
        '---',
        'title: Press kit',
        'owner: Dana',
        'status: Review',
        'region: APAC',
        'start: 2026-12-04',
        'end: 2026-12-15',
        'depends_on: "beta-program:SS+3"',
        'budget: 4500',
        '---',
        'Screenshots, founder quotes and two customer stories from the beta.',
      ]),
      note('launch/launch-day.md', 'Launch Day', [
        '---',
        'title: Launch day',
        'owner: Priya',
        'status: Planned',
        'region: Global',
        'start: 2026-12-17',
        'milestone: true',
        'depends_on: "beta-program:FS, docs-site:FS"',
        'budget: 20000',
        '---',
        'Keynote stream, changelog post and the public waitlist opens.',
      ]),
      note('launch/retro.md', 'Retro', [
        '---',
        'title: Post-launch retro',
        'owner: Lin',
        'status: Planned',
        'region: NA',
        'start: 2026-12-21',
        'end: 2026-12-22',
        'depends_on: "launch-day:FS+3"',
        'budget: 1500',
        '---',
        'Funnel review and the first support-ticket themes.',
      ]),
    ],
    query: [
      'filters:',
      '  and:',
      '    - file.inFolder("launch")',
      'properties:',
      '  title:',
      '    displayName: Milestone',
      '  owner:',
      '    displayName: Owner',
      '  status:',
      '    displayName: Status',
      '  region:',
      '    displayName: Region',
      '  budget:',
      '    displayName: Budget ($)',
      'views:',
      '  - type: table',
      '    name: Plan',
      '    order: [title, owner, status, region, start, end, budget]',
      '    sort:',
      '      - property: start',
      '        direction: ASC',
      '    summaries:',
      '      budget: Sum',
      '  - type: board',
      '    name: Board',
      '    order: [title, owner, region, budget]',
      '    groupBy:',
      '      property: status',
      '      direction: ASC',
      '  - type: timeline',
      '    name: Timeline',
      '    order: [title, owner]',
      '    timeline: { startField: start, endField: end, dependencyField: depends_on, milestoneField: milestone, colorField: status, zoom: week }',
      '  - type: calendar',
      '    name: Calendar',
      '    order: [title]',
      '    calendar:',
      '      dateField: start',
      '      endDateField: end',
      '      month: "2026-12"',
      '  - type: gallery',
      '    name: Gallery',
      '    order: [title, owner, status, region, budget]',
      '    gallery:',
      '      fit: cover',
      '  - type: pivot',
      '    name: Pivot',
      '    order: [title, region, status, owner, budget]',
      '    pivot:',
      '      rowFields: [region]',
      '      colFields: [status]',
      '      valueField: budget',
      '      agg: sum',
      '  - type: chart',
      '    name: Chart',
      '    order: [title, owner, region, status, budget]',
      '    chart: { chartType: bar, xField: owner, yField: budget, agg: sum }',
    ].join('\n'),
  },
  {
    document: [
      {
        children: [{ text: 'Q4 Department Expense Ledger' }],
        level: 2,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'Edit any quantity or unit price to recalculate line subtotals and the quarter total.',
          },
        ],
        type: 'paragraph',
      },
      ledgerTable(
        ['Expense', 'Qty', 'Unit Price', 'Subtotal'],
        [
          ['Design tool seats', '12', '45.00', '=qty * unit_price'],
          ['Reserved compute', '3', '1180.00', '=qty * unit_price'],
          ['Team offsite venue', '1', '2400.00', '=qty * unit_price'],
          ['Vendor credit', '1', '-320.00', '=qty * unit_price'],
          ['Quarter Total', '', '', '=SUM(subtotal)'],
        ]
      ),
      {
        children: [{ text: 'Open Expense Requests' }],
        level: 3,
        type: 'heading',
      },
    ],
    id: 'finance-expenses',
    label: 'Finance Expenses',
    notes: [
      note('expenses/design-tooling.md', 'Design Tooling', [
        '---',
        'title: Design Tooling Renewal',
        'owner: Priya',
        'status: Approved',
        'qty: 12',
        'unit_price: 45.00',
        '---',
        'Annual renewal for the product design team, billed monthly.',
      ]),
      note('expenses/reserved-compute.md', 'Reserved Compute', [
        '---',
        'title: Reserved Compute Q4',
        'owner: Marcus',
        'status: Review',
        'qty: 3',
        'unit_price: 1180.00',
        '---',
        'Three reserved database instances ahead of the holiday traffic peak.',
      ]),
      note('expenses/team-offsite.md', 'Team Offsite', [
        '---',
        'title: Engineering Offsite Venue',
        'owner: Dana',
        'status: Draft',
        'qty: 1',
        'unit_price: 2400.00',
        '---',
        'Two-day planning offsite; deposit due before December 15.',
      ]),
    ],
    query: [
      'filters:',
      '  and:',
      '    - file.inFolder("expenses")',
      '    - qty >= 1',
      'formulas:',
      '  total: "qty * unit_price"',
      "  formatted_total: \"if(qty, '$' + (qty * unit_price).toFixed(2), '$0.00')\"",
      'properties:',
      '  title:',
      '    displayName: Expense',
      '  owner:',
      '    displayName: Owner',
      '  status:',
      '    displayName: Status',
      '  qty:',
      '    displayName: Qty',
      '  formula.total:',
      '    displayName: Total ($)',
      '  formula.formatted_total:',
      '    displayName: Total',
      'views:',
      '  - type: table',
      '    name: Expense Table',
      '    order: [title, owner, status, qty, formula.total]',
      '    sort:',
      '      - property: formula.total',
      '        direction: DESC',
      '    summaries:',
      '      qty: Sum',
      '      formula.total: Sum',
      '  - type: board',
      '    name: Status Board',
      '    order: [title, owner, qty, formula.formatted_total]',
      '    groupBy:',
      '      property: status',
      '      direction: ASC',
      '  - type: cards',
      '    name: Expense Cards',
      '    order: [title, owner, status, formula.formatted_total]',
    ].join('\n'),
  },
  {
    document: [
      {
        children: [{ text: 'Series A Hiring Budget' }],
        level: 2,
        type: 'heading',
      },
      {
        children: [
          {
            text: 'Adjust headcount or base salary to recalculate each role and the total annual hiring budget.',
          },
        ],
        type: 'paragraph',
      },
      ledgerTable(
        ['Role', 'Headcount', 'Base Salary', 'Annual Cost'],
        [
          [
            'Senior Backend Engineer',
            '2',
            '185000.00',
            '=headcount * base_salary',
          ],
          ['Product Designer', '1', '150000.00', '=headcount * base_salary'],
          ['Solutions Engineer', '1', '140000.00', '=headcount * base_salary'],
          ['Hiring Budget', '', '', '=SUM(annual_cost)'],
        ]
      ),
      {
        children: [{ text: 'Candidate Pipeline' }],
        level: 3,
        type: 'heading',
      },
    ],
    id: 'hiring-pipeline',
    label: 'Hiring Pipeline',
    notes: [
      note('candidates/jordan-lee.md', 'Jordan Lee', [
        '---',
        'title: Jordan Lee, Senior Backend Engineer',
        'owner: Ada',
        'stage: Offer',
        'score: 4.6',
        'target_comp: 182000',
        '---',
        'Strong systems design loop; references cleared on Monday.',
      ]),
      note('candidates/sofia-marquez.md', 'Sofia Marquez', [
        '---',
        'title: Sofia Marquez, Product Designer',
        'owner: Grace',
        'stage: Onsite',
        'score: 4.2',
        'target_comp: 148000',
        '---',
        'Portfolio review passed; onsite with the design team on Thursday.',
      ]),
      note('candidates/amir-haddad.md', 'Amir Haddad', [
        '---',
        'title: Amir Haddad, Solutions Engineer',
        'owner: Lin',
        'stage: Screen',
        'score: 3.8',
        'target_comp: 138000',
        '---',
        'Recruiter screen done; technical screen scheduled next week.',
      ]),
    ],
    query: [
      'filters:',
      '  and:',
      '    - file.inFolder("candidates")',
      '    - score >= 3',
      'formulas:',
      '  loaded_cost: "target_comp * 1.2"',
      "  formatted_cost: \"if(target_comp, '$' + (target_comp * 1.2).toFixed(0), '$0')\"",
      'properties:',
      '  title:',
      '    displayName: Candidate',
      '  owner:',
      '    displayName: Hiring Manager',
      '  stage:',
      '    displayName: Stage',
      '  score:',
      '    displayName: Score',
      '  formula.loaded_cost:',
      '    displayName: Loaded Cost ($)',
      '  formula.formatted_cost:',
      '    displayName: Loaded Cost',
      'views:',
      '  - type: table',
      '    name: Candidate Table',
      '    order: [title, owner, stage, score, formula.loaded_cost]',
      '    sort:',
      '      - property: score',
      '        direction: DESC',
      '    summaries:',
      '      formula.loaded_cost: Sum',
      '  - type: board',
      '    name: Stage Board',
      '    order: [title, owner, score, formula.formatted_cost]',
      '    groupBy:',
      '      property: stage',
      '      direction: ASC',
      '  - type: cards',
      '    name: Candidate Cards',
      '    order: [title, owner, stage, formula.formatted_cost]',
    ].join('\n'),
  },
];
