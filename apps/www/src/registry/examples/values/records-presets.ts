import type { Value } from 'platejs';

export type RecordsWorkspaceNote = Readonly<{
  label: string;
  markdown: string;
  path: string;
}>;

export type RecordsSectorPreset = Readonly<{
  document: Value;
  id: 'finance-expenses' | 'hiring-pipeline';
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

export const RECORDS_SECTOR_PRESETS: readonly RecordsSectorPreset[] = [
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
