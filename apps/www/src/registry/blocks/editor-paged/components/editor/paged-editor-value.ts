import type { Descendant, EditorDocumentValue } from 'platejs';

const text = (value: string, marks: Record<string, boolean> = {}) => ({
  ...marks,
  text: value,
});

const p = (...children: Descendant[]) => ({ children, type: 'paragraph' });

const h = (
  value: string,
  level: 1 | 2 | 3 = 2,
  extra: Record<string, unknown> = {}
) => ({
  children: [text(value)],
  level,
  type: 'heading',
  ...extra,
});

const field = (instruction: 'NUMPAGES' | 'PAGE', value: string) => ({
  children: [text('')],
  fieldId: `field_${instruction.toLowerCase()}`,
  kind: 'text',
  label: instruction,
  role: 'word',
  type: 'field',
  value,
  wordInstruction: instruction,
});

const table = (rows: string[][]) => ({
  children: rows.map((cells, rowIndex) => ({
    children: cells.map((cell) => ({
      children: [p(text(cell))],
      header: rowIndex === 0,
      type: 'tableCell',
    })),
    type: 'tableRow',
  })),
  stickyHeader: true,
  type: 'table',
});

const SERVICE_MATRIX_ROWS: string[][] = [
  ['Service', 'Region', 'p99 Target', 'Current p99', 'Status'],
  ['Edge Gateway', 'us-east-1', '25 ms', '18 ms', 'On target'],
  ['Edge Gateway', 'eu-central-1', '25 ms', '21 ms', 'On target'],
  ['Session Auth', 'us-east-1', '40 ms', '29 ms', 'On target'],
  ['Session Auth', 'eu-central-1', '40 ms', '34 ms', 'On target'],
  ['Document API', 'us-east-1', '80 ms', '62 ms', 'On target'],
  ['Document API', 'eu-central-1', '80 ms', '71 ms', 'On target'],
  ['Search Indexer', 'us-east-1', '120 ms', '114 ms', 'Monitor'],
  ['Search Indexer', 'eu-central-1', '120 ms', '128 ms', 'Action'],
  ['Export Worker', 'us-east-1', '950 ms', '740 ms', 'On target'],
  ['Export Worker', 'eu-central-1', '950 ms', '810 ms', 'On target'],
  ['Webhook Queue', 'us-east-1', '150 ms', '98 ms', 'On target'],
  ['Webhook Queue', 'eu-central-1', '150 ms', '104 ms', 'On target'],
  ['Media Pipeline', 'us-east-1', '400 ms', '315 ms', 'On target'],
  ['Media Pipeline', 'eu-central-1', '400 ms', '365 ms', 'Monitor'],
  ['Audit Ledger', 'us-east-1', '60 ms', '41 ms', 'On target'],
  ['Audit Ledger', 'eu-central-1', '60 ms', '45 ms', 'On target'],
  ['Billing Sync', 'us-east-1', '200 ms', '132 ms', 'On target'],
  ['Billing Sync', 'eu-central-1', '200 ms', '149 ms', 'On target'],
  ['Notification Fanout', 'us-east-1', '180 ms', '121 ms', 'On target'],
  ['Notification Fanout', 'eu-central-1', '180 ms', '138 ms', 'On target'],
];

export const pagedEditorValue: EditorDocumentValue = {
  children: [
    h('Quarterly Infrastructure & Capacity Review', 1),
    p(
      text('Prepared for Engineering Leadership · ', { italic: true }),
      text('Q4 Operating Baseline', { bold: true })
    ),
    { children: [text('')], type: 'toc' },
    h('1. Executive Summary', 2, { keepWithNext: true }),
    p(
      text(
        'Production traffic grew 38% quarter over quarter across North America and Europe while overall write latency fell by 19%. Primary capacity remains comfortably within committed headroom, with targeted upgrades scheduled for the European search indexer before peak season.'
      )
    ),
    p(
      text(
        'This document demonstrates paginated editing with live page breaks, editable headers and footers, dynamic page numbers, ruler margins, and repeating table headers across pages.'
      )
    ),
    h('2. Key Milestones', 2, { keepWithNext: true }),
    {
      children: [
        text('Completed active-active read replicas across '),
        text('us-east-1', { code: true }),
        text(' and '),
        text('eu-central-1', { code: true }),
        text(' with sub-50ms failover.'),
      ],
      indent: 1,
      listType: 'bulleted',
      type: 'paragraph',
    },
    {
      children: [
        text(
          'Migrated document export workers to streaming serialization, reducing peak memory footprint by 44%.'
        ),
      ],
      indent: 1,
      listType: 'bulleted',
      type: 'paragraph',
    },
    {
      children: [
        text(
          'Standardized print and Word (.docx) output so exported artifacts preserve pagination, margins, and headers.'
        ),
      ],
      indent: 1,
      listType: 'bulleted',
      type: 'paragraph',
    },
    h('3. Regional Service Latency Matrix', 2, { keepWithNext: true }),
    p(
      text(
        'The matrix below spans the boundary between Page 1 and Page 2. Notice how rows break cleanly across the page gap and the header row repeats automatically at the top of the continuation page.'
      )
    ),
    table(SERVICE_MATRIX_ROWS),
    h('4. Operational Recommendations', 2, { keepWithNext: true }),
    p(
      text('4.1 Search shard rebalancing. ', { bold: true }),
      text(
        'Split the European search index from 6 to 8 shards during the Sunday maintenance window to bring p99 query latency back below the 120 ms target with 25% burst margin.'
      )
    ),
    p(
      text('4.2 Media worker autoscaling. ', { bold: true }),
      text(
        'Lower the scale-out threshold on the European media pipeline from 75% to 60% CPU utilization to absorb end-of-month batch imports without queue buildup.'
      )
    ),
    {
      children: [
        p(
          text(
            'Use Page Setup in the toolbar to switch between Letter, A4, Portrait, Landscape, custom margins, and Pageless mode, or use Export to print to PDF or download a .docx file.'
          )
        ),
      ],
      type: 'blockquote',
    },
  ],
  roots: {
    'footer:default': [
      p(
        text('Infrastructure Capacity Review · Page '),
        field('PAGE', '1'),
        text(' of '),
        field('NUMPAGES', '2')
      ),
    ],
    'header:default': [
      p(text('QUARTERLY INFRASTRUCTURE REVIEW', { bold: true })),
    ],
  },
};
