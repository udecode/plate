import { DASHBOARD_IMAGE } from './document-migration-value';

// Tiptap and ProseMirror share one node shape and differ in type names.
const pmText = (text: string, ...marks: object[]) =>
  marks.length > 0 ? { type: 'text', marks, text } : { type: 'text', text };

export const pmNode = (type: string, content: object[], attrs?: object) => ({
  type,
  ...(attrs ? { attrs } : {}),
  content,
});

const pmParagraph = (...content: object[]) => pmNode('paragraph', content);

const pmHeading = (level: number, text: string) =>
  pmNode('heading', [pmText(text)], { level });

const tiptapRow = (cellType: string, cells: string[]) =>
  pmNode(
    'tableRow',
    cells.map((cell) =>
      pmNode(cellType, [pmParagraph(pmText(cell))], { colspan: 1, rowspan: 1 })
    )
  );

const tiptapTask = (checked: boolean, text: string) =>
  pmNode('taskItem', [pmParagraph(pmText(text))], { checked });

export const tiptapBlocks = [
  pmHeading(1, 'Search relevance launch brief'),
  pmParagraph(
    pmText('We are replacing keyword search with '),
    pmText('hybrid ranking', { type: 'bold' }),
    pmText(' for every workspace. Zero-result searches should fall '),
    pmText('below 4%', { type: 'italic' }),
    pmText(' without moving p95 latency. Flag: '),
    pmText('search_hybrid_v2', { type: 'code' }),
    pmText('. Full plan in the '),
    pmText('ranking RFC', {
      type: 'link',
      attrs: { href: 'https://platejs.org/docs', target: '_blank' },
    }),
    pmText('. Owner: '),
    { type: 'mention', attrs: { id: 'u-maya', label: 'Maya Chen' } }
  ),
  pmNode(
    'callout',
    [
      pmParagraph(
        pmText('Reindexing doubles storage for about six hours per region.')
      ),
    ],
    { variant: 'warning' }
  ),
  pmHeading(2, 'Success metrics'),
  pmNode('table', [
    tiptapRow('tableHeader', ['Metric', 'Today', 'Target']),
    tiptapRow('tableCell', ['Zero-result rate', '9.2%', '4%']),
    tiptapRow('tableCell', ['p95 latency', '180 ms', '180 ms']),
  ]),
  pmHeading(2, 'Before we ship'),
  pmNode('taskList', [
    tiptapTask(true, 'Backfill embeddings for EU workspaces'),
    tiptapTask(true, 'Load test the vector index at 3x peak'),
    tiptapTask(false, 'Brief support on the new empty state'),
  ]),
  pmNode(
    'codeBlock',
    [
      pmText(
        'export const ranking = {\n  keywordWeight: 0.35,\n  vectorWeight: 0.65,\n};'
      ),
    ],
    { language: 'typescript' }
  ),
  pmNode('blockquote', [
    pmParagraph(
      pmText('I typed the exact page title and still could not find it.')
    ),
  ]),
  {
    type: 'image',
    attrs: {
      src: DASHBOARD_IMAGE,
      alt: 'Search quality dashboard',
      width: 480,
    },
  },
];

export const tiptapLossyBlocks = [
  pmHeading(2, 'Review notes'),
  pmParagraph(
    pmText('Legal wants the retention copy '),
    pmText('reworded before launch', {
      type: 'comment',
      attrs: { threadId: 'thread-118' },
    }),
    pmText('. '),
    pmText('Open the runbook', {
      type: 'link',
      // oxlint-disable-next-line no-script-url -- Stored data the importer has to strip, never a rendered link.
      attrs: { href: 'javascript:openRunbook()' },
    })
  ),
  { type: 'experimentCard', attrs: { experimentId: 'search-hybrid-7' } },
];

const proseMirrorItem = (...content: object[]) =>
  pmNode('list_item', [pmParagraph(...content)]);

const proseMirrorRow = (cellType: string, cells: string[]) =>
  pmNode(
    'table_row',
    cells.map((cell) =>
      pmNode(cellType, [pmParagraph(pmText(cell))], { colspan: 1, rowspan: 1 })
    )
  );

export const proseMirrorBlocks = [
  pmHeading(1, 'Incident review: delayed invoice emails'),
  pmParagraph(
    pmText('On January 14, '),
    pmText('2,318 invoices', { type: 'strong' }),
    pmText(' went out up to '),
    pmText('five hours late', { type: 'em' }),
    pmText('. The '),
    pmText('invoice-mailer', { type: 'code' }),
    pmText(' queue stalled after a credential rotation. Timeline from the '),
    pmText('status page', {
      type: 'link',
      attrs: { href: 'https://platejs.org/docs' },
    }),
    pmText('.')
  ),
  pmHeading(2, 'Timeline'),
  pmNode('ordered_list', [
    proseMirrorItem(pmText('09:12 Rotation revokes the old SMTP key.')),
    proseMirrorItem(pmText('11:40 Support reports the first missing invoice.')),
    proseMirrorItem(
      pmText('14:05 Workers restart with the new key and drain the queue.')
    ),
  ]),
  pmHeading(2, 'Impact by region'),
  pmNode('table', [
    proseMirrorRow('table_header', ['Region', 'Invoices', 'Longest delay']),
    proseMirrorRow('table_cell', ['Europe', '1,604', '4 h 53 min']),
    proseMirrorRow('table_cell', ['Americas', '714', '2 h 10 min']),
  ]),
  pmHeading(2, 'What we are changing'),
  pmNode('bullet_list', [
    proseMirrorItem(
      pmText('Page on queue age', { type: 'strong' }),
      pmText(', not only on worker errors.')
    ),
    proseMirrorItem(pmText('Rotate keys with a one-hour overlap.')),
  ]),
  pmNode(
    'code_block',
    [pmText('alert: queue_age_seconds > 600\nfor: 5m\nseverity: page')],
    { params: 'yaml' }
  ),
  pmNode('blockquote', [
    pmParagraph(pmText('The dashboard was green because no worker crashed.')),
  ]),
  { type: 'horizontal_rule' },
  {
    type: 'image',
    attrs: { src: DASHBOARD_IMAGE, alt: 'Queue age during the incident' },
  },
];

export const proseMirrorLossyBlocks = [
  pmHeading(2, 'Follow-up'),
  pmParagraph(
    pmText('Finance approved the credit notes', {
      type: 'annotation',
      attrs: { author: 'priya' },
    }),
    pmText(' on January 16.')
  ),
  pmNode('incident_status', [pmText('Resolved, monitoring until Friday')], {
    severity: 2,
  }),
  { type: 'pagerduty_embed', attrs: { incident: 'PD-4471' } },
];
