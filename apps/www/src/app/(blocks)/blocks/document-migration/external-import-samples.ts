import type { ExternalDocumentFormat } from 'platejs/migrations';

export type SampleVariant = 'clean' | 'lossy';

export const EXTERNAL_FORMATS = [
  { format: 'tiptap', label: 'Tiptap' },
  { format: 'prosemirror', label: 'ProseMirror' },
  { format: 'lexical', label: 'Lexical' },
  { format: 'blocknote', label: 'BlockNote' },
  { format: 'quill', label: 'Quill Delta' },
  { format: 'editorjs', label: 'Editor.js' },
  { format: 'slate', label: 'Slate' },
] as const satisfies ReadonlyArray<{
  format: ExternalDocumentFormat;
  label: string;
}>;

export const formatLabel = (format: ExternalDocumentFormat) =>
  EXTERNAL_FORMATS.find((entry) => entry.format === format)?.label ?? format;

const DASHBOARD_IMAGE =
  'https://images.unsplash.com/photo-1551288049-bebda4e38f71?q=80&w=960&auto=format&fit=crop';

// Tiptap and ProseMirror share one node shape and differ in type names.
const pmText = (text: string, ...marks: object[]) =>
  marks.length > 0 ? { type: 'text', marks, text } : { type: 'text', text };

const pmNode = (type: string, content: object[], attrs?: object) => ({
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

const tiptapBlocks = [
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

const tiptapLossyBlocks = [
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

const proseMirrorBlocks = [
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

const proseMirrorLossyBlocks = [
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

const LEXICAL_BOLD = 1;
const LEXICAL_ITALIC = 2;
const LEXICAL_CODE = 16;

const lexicalText = (text: string, format = 0) => ({
  detail: 0,
  format,
  mode: 'normal',
  style: '',
  text,
  type: 'text',
  version: 1,
});

const lexicalNode = (type: string, children: object[], props?: object) => ({
  children,
  direction: 'ltr',
  format: '',
  indent: 0,
  type,
  version: 1,
  ...props,
});

const lexicalHeading = (tag: string, text: string) =>
  lexicalNode('heading', [lexicalText(text)], { tag });

const lexicalItem = (value: number, text: string, props?: object) =>
  lexicalNode('listitem', [lexicalText(text)], { value, ...props });

const lexicalRow = (headerState: number, cells: string[]) =>
  lexicalNode(
    'tablerow',
    cells.map((cell) =>
      lexicalNode(
        'tablecell',
        [lexicalNode('paragraph', [lexicalText(cell)])],
        { colSpan: 1, headerState, rowSpan: 1 }
      )
    )
  );

const lexicalBlocks = [
  lexicalHeading('h1', 'Onboarding experiment readout'),
  lexicalNode('paragraph', [
    lexicalText('The '),
    lexicalText('three-step checklist', LEXICAL_BOLD),
    lexicalText(' beat the product tour after two weeks. Activation rose '),
    lexicalText('from 31% to 38%', LEXICAL_ITALIC),
    lexicalText('. Cohorts come from '),
    lexicalText('onboarding_exposures', LEXICAL_CODE),
    lexicalText('. See the '),
    lexicalNode('link', [lexicalText('experiment log')], {
      rel: 'noopener',
      target: '_blank',
      url: 'https://platejs.org/docs',
    }),
    lexicalText('.'),
  ]),
  lexicalHeading('h2', 'Results'),
  lexicalNode('table', [
    lexicalRow(1, ['Variant', 'Users', 'Activated']),
    lexicalRow(0, ['Product tour', '4,120', '31%']),
    lexicalRow(0, ['Checklist', '4,087', '38%']),
  ]),
  lexicalNode('quote', [
    lexicalText('I knew what to do next without watching a video.'),
  ]),
  lexicalHeading('h2', 'Next steps'),
  lexicalNode(
    'list',
    [
      lexicalItem(1, 'Ship the checklist to all new workspaces'),
      lexicalItem(2, 'Test a shorter version on mobile'),
    ],
    { listType: 'number', start: 1, tag: 'ol' }
  ),
  lexicalNode(
    'list',
    [
      lexicalItem(1, 'Archive the tour assets', { checked: true }),
      lexicalItem(2, 'Update the help center screenshots', { checked: false }),
    ],
    { listType: 'check', start: 1, tag: 'ul' }
  ),
  lexicalNode(
    'code',
    [
      {
        text: 'select variant, avg(activated)',
        type: 'code-highlight',
        version: 1,
      },
      { type: 'linebreak', version: 1 },
      { text: 'from onboarding_exposures', type: 'code-highlight', version: 1 },
      { type: 'linebreak', version: 1 },
      { text: 'group by variant;', type: 'code-highlight', version: 1 },
    ],
    { language: 'sql' }
  ),
  {
    altText: 'Activation by variant',
    src: DASHBOARD_IMAGE,
    type: 'image',
    version: 1,
    width: 480,
  },
];

const lexicalLossyBlocks = [
  lexicalHeading('h2', 'Open questions'),
  lexicalNode('paragraph', [
    lexicalNode('mark', [lexicalText('Does the lift hold after 30 days?')], {
      ids: ['comment-42'],
    }),
  ]),
  { question: 'Roll out to 100%?', type: 'poll', version: 1 },
];

const blockNoteProps = {
  backgroundColor: 'default',
  textAlignment: 'left',
  textColor: 'default',
};

const blockNoteText = (text: string, styles: object = {}) => ({
  type: 'text',
  text,
  styles,
});

const blockNoteBlock = (
  id: string,
  type: string,
  content: object[],
  props?: object,
  children: object[] = []
) => ({
  id,
  type,
  props: { ...blockNoteProps, ...props },
  content,
  children,
});

const blockNoteRow = (cells: string[], styles?: object) => ({
  cells: cells.map((cell) => [blockNoteText(cell, styles)]),
});

const blockNoteBlocks = [
  blockNoteBlock(
    'roadmap-title',
    'heading',
    [blockNoteText('Q1 platform roadmap')],
    { level: 1 }
  ),
  blockNoteBlock('roadmap-intro', 'paragraph', [
    blockNoteText('This quarter is about '),
    blockNoteText('reliability first', { bold: true }),
    blockNoteText('. New surfaces wait until the '),
    blockNoteText('error budget', { italic: true }),
    blockNoteText(' recovers. Track progress under '),
    blockNoteText('platform/q1', { code: true }),
    blockNoteText(' or in the '),
    {
      type: 'link',
      href: 'https://platejs.org/docs',
      content: [blockNoteText('planning board')],
    },
    blockNoteText('.'),
  ]),
  blockNoteBlock('roadmap-bets', 'heading', [blockNoteText('Committed bets')], {
    level: 2,
  }),
  {
    id: 'roadmap-table',
    type: 'table',
    props: { textColor: 'default' },
    content: {
      type: 'tableContent',
      columnWidths: [220, 140, 140],
      headerRows: 1,
      rows: [
        blockNoteRow(['Bet', 'Lead', 'Ships'], { bold: true }),
        blockNoteRow(['Multi-region failover', 'Amara', 'February']),
        blockNoteRow(['Self-serve audit logs', 'Jonas', 'March']),
      ],
    },
    children: [],
  },
  blockNoteBlock(
    'roadmap-failover',
    'bulletListItem',
    [blockNoteText('Failover needs three rehearsals')],
    undefined,
    [
      blockNoteBlock('roadmap-rehearsal-one', 'numberedListItem', [
        blockNoteText('Staging, with synthetic traffic'),
      ]),
      blockNoteBlock('roadmap-rehearsal-two', 'numberedListItem', [
        blockNoteText('Production, read-only'),
      ]),
    ]
  ),
  blockNoteBlock(
    'roadmap-capacity',
    'checkListItem',
    [blockNoteText('Capacity plan signed off')],
    { checked: true }
  ),
  blockNoteBlock(
    'roadmap-pricing',
    'checkListItem',
    [blockNoteText('Audit log pricing decided')],
    { checked: false }
  ),
  blockNoteBlock('roadmap-quote', 'quote', [
    blockNoteText(
      'If a region goes down, customers should read about it first.'
    ),
  ]),
  {
    id: 'roadmap-code',
    type: 'codeBlock',
    props: { language: 'bash' },
    content: [
      blockNoteText('platform failover --from eu-west --to eu-north --dry-run'),
    ],
    children: [],
  },
  {
    id: 'roadmap-image',
    type: 'image',
    props: {
      url: DASHBOARD_IMAGE,
      name: 'error-budget.jpg',
      caption: 'Error budget burn, last 90 days',
      previewWidth: 480,
    },
    children: [],
  },
];

const blockNoteLossyBlocks = [
  blockNoteBlock(
    'roadmap-risk',
    'paragraph',
    [blockNoteText('Audit logs slip if the storage review runs late.')],
    { backgroundColor: 'yellow' }
  ),
  blockNoteBlock('roadmap-decision', 'decisionRecord', [
    blockNoteText('Decision: no new surfaces before February 20.'),
  ]),
  {
    id: 'roadmap-jira',
    type: 'jiraEpic',
    props: { key: 'PLAT-204' },
    children: [],
  },
];

const quillLine = (text: string, attributes: object) => [
  { insert: text },
  { insert: '\n', attributes },
];

const quillRow = (row: string, cells: string[]) =>
  cells.flatMap((cell) => quillLine(cell, { table: row }));

const quillOps = [
  ...quillLine('Customer call: Northwind Logistics', { header: 1 }),
  { insert: 'Northwind runs ' },
  { insert: '140 dispatchers', attributes: { bold: true } },
  { insert: ' across three depots. They want shift handoffs ' },
  { insert: 'without spreadsheets', attributes: { italic: true } },
  { insert: '. Their pilot workspace is ' },
  { insert: 'northwind-pilot', attributes: { code: true } },
  { insert: '. Notes link back to the ' },
  {
    insert: 'account plan',
    attributes: { link: 'https://platejs.org/docs' },
  },
  { insert: '.\n' },
  ...quillLine('What they asked for', { header: 2 }),
  ...quillLine('Offline edits that merge at the depot', { list: 'bullet' }),
  ...quillLine('Conflicts shown to the shift lead', {
    indent: 1,
    list: 'bullet',
  }),
  ...quillLine('PDF export for the night shift', { list: 'bullet' }),
  ...quillLine(
    'If the handoff takes more than two minutes, nobody will do it.',
    { blockquote: true }
  ),
  ...quillLine('Pilot plan', { header: 2 }),
  ...quillRow('row-depots', ['Depot', 'Start']),
  ...quillRow('row-rotterdam', ['Rotterdam', 'February 3']),
  ...quillRow('row-antwerp', ['Antwerp', 'February 17']),
  ...quillLine('Send the security questionnaire', { list: 'checked' }),
  ...quillLine('Confirm tablet models for each depot', { list: 'unchecked' }),
  ...quillLine('{ "workspace": "northwind-pilot",', { 'code-block': 'json' }),
  ...quillLine('  "offline": true }', { 'code-block': 'json' }),
  {
    insert: { image: DASHBOARD_IMAGE },
    attributes: { alt: 'Handoff volume by depot', width: 480 },
  },
  { insert: '\n' },
];

const quillLossyOps = [
  { insert: 'Budget owner joins the next call', attributes: { spoiler: true } },
  { insert: '\n' },
  { insert: { calendarInvite: { id: 'northwind-followup' } } },
  { insert: '\n' },
  {
    insert: 'Shared drive',
    attributes: { link: 'Sales drive / Northwind' },
  },
  { insert: '\n' },
];

const editorJsBlock = (id: string, type: string, data: object) => ({
  id,
  type,
  data,
});

const editorJsBlocks = [
  editorJsBlock('notes-title', 'header', {
    level: 1,
    text: 'Release notes: offline mode',
  }),
  editorJsBlock('notes-intro', 'paragraph', {
    text: 'Documents now stay <b>fully editable</b> on a plane, in a tunnel, or on <i>bad hotel Wi-Fi</i>. Changes sync when you reconnect. Turn it on with <code class="inline-code">offline: true</code> or read the <a href="https://platejs.org/docs">setup guide</a>.',
  }),
  editorJsBlock('notes-warning', 'warning', {
    message: 'Sign in once while online so the first sync can finish.',
    title: 'Before you travel',
  }),
  editorJsBlock('notes-new', 'header', { level: 2, text: 'What changed' }),
  editorJsBlock('notes-list', 'list', {
    items: [
      { content: 'Edits queue locally for up to 30 days', items: [] },
      {
        content: 'Conflicts open side by side',
        items: [{ content: 'Keep either version, or both', items: [] }],
      },
    ],
    style: 'unordered',
  }),
  editorJsBlock('notes-limits', 'table', {
    content: [
      ['Plan', 'Offline documents'],
      ['Free', '20'],
      ['Team', 'Unlimited'],
    ],
    withHeadings: true,
  }),
  editorJsBlock('notes-code', 'code', {
    code: "createWorkspace({\n  offline: true,\n  retention: '30d',\n});",
    language: 'typescript',
  }),
  editorJsBlock('notes-quote', 'quote', {
    alignment: 'left',
    caption: 'Beta tester, field sales',
    text: 'I wrote the whole proposal between Lisbon and Oslo.',
  }),
  editorJsBlock('notes-rule', 'delimiter', {}),
  editorJsBlock('notes-image', 'image', {
    caption: 'Sync queue after reconnecting',
    file: { url: DASHBOARD_IMAGE },
  }),
];

const editorJsLossyBlocks = [
  editorJsBlock('notes-raw', 'raw', {
    html: '<div class="promo-banner">Upgrade for unlimited documents</div>',
  }),
  editorJsBlock('notes-poll', 'poll', {
    options: ['Yes', 'Not yet'],
    question: 'Will you try offline mode?',
  }),
  editorJsBlock('notes-stretched', 'image', {
    caption: 'Offline badge in the sidebar',
    file: { url: DASHBOARD_IMAGE },
    stretched: true,
  }),
];

const slateBlock = (type: string, children: object[], props?: object) => ({
  type,
  ...props,
  children,
});

const slateParagraph = (text: string) => slateBlock('paragraph', [{ text }]);

const slateRow = (cellType: string, cells: string[]) =>
  slateBlock(
    'table-row',
    cells.map((cell) => slateBlock(cellType, [slateParagraph(cell)]))
  );

const slateBlocks = [
  slateBlock('heading-one', [{ text: 'Design review: settings navigation' }]),
  slateBlock('paragraph', [
    { text: 'Settings grew to ' },
    { bold: true, text: '47 pages' },
    { text: ' in two years, and people ' },
    { italic: true, text: 'search instead of browse' },
    { text: '. We are testing one sidebar behind ' },
    { code: true, text: 'settings_nav_v3' },
    { text: '. Mockups are in the ' },
    slateBlock('link', [{ text: 'design file' }], {
      url: 'https://platejs.org/docs',
    }),
    { text: '.' },
  ]),
  slateBlock(
    'callout',
    [slateParagraph('Keep every existing URL working. Support links to them.')],
    { variant: 'info' }
  ),
  slateBlock('heading-two', [{ text: 'Options we compared' }]),
  slateBlock('table', [
    slateRow('th', ['Option', 'Time to find billing']),
    slateRow('td', ['Current tabs', '21 seconds']),
    slateRow('td', ['Single sidebar', '8 seconds']),
  ]),
  slateBlock('block-quote', [
    slateParagraph('I always end up on the profile page by accident.'),
  ]),
  slateBlock('heading-two', [{ text: 'Decisions' }]),
  slateBlock('numbered-list', [
    slateBlock('list-item', [
      slateParagraph('Group pages by who changes them'),
    ]),
    slateBlock('list-item', [slateParagraph('Pin billing and members first')]),
  ]),
  slateBlock('check-list-item', [{ text: 'Test with five admins' }], {
    checked: true,
  }),
  slateBlock('check-list-item', [{ text: 'Write redirects for old tabs' }], {
    checked: false,
  }),
  slateBlock(
    'code-block',
    [
      slateBlock('code-line', [{ text: "redirect('/settings/billing-v1'," }]),
      slateBlock('code-line', [{ text: "  '/settings/billing');" }]),
    ],
    { language: 'typescript' }
  ),
  slateBlock('image', [{ text: '' }], {
    alt: 'Click map of the current settings tabs',
    url: DASHBOARD_IMAGE,
    width: 480,
  }),
];

const slateLossyBlocks = [
  slateBlock('paragraph', [
    { text: 'Research sessions are ' },
    { commentId: 'c-31', text: 'recorded and tagged' },
    { text: '.' },
  ]),
  slateBlock('figma-frame', [{ text: '' }], { frameId: '12:480' }),
  slateBlock('review-status', [{ text: 'Approved with two follow-ups' }], {
    reviewer: 'Sofia',
  }),
];

const SAMPLE_DOCUMENTS: Record<
  ExternalDocumentFormat,
  (variant: SampleVariant) => unknown
> = {
  blocknote: (variant) =>
    variant === 'lossy'
      ? [...blockNoteBlocks, ...blockNoteLossyBlocks]
      : blockNoteBlocks,
  editorjs: (variant) => ({
    time: 1_768_471_200_000,
    version: '2.30.7',
    blocks:
      variant === 'lossy'
        ? [...editorJsBlocks, ...editorJsLossyBlocks]
        : editorJsBlocks,
  }),
  lexical: (variant) => ({
    root: lexicalNode(
      'root',
      variant === 'lossy'
        ? [...lexicalBlocks, ...lexicalLossyBlocks]
        : lexicalBlocks
    ),
  }),
  prosemirror: (variant) =>
    pmNode(
      'doc',
      variant === 'lossy'
        ? [...proseMirrorBlocks, ...proseMirrorLossyBlocks]
        : proseMirrorBlocks
    ),
  quill: (variant) => ({
    ops: variant === 'lossy' ? [...quillOps, ...quillLossyOps] : quillOps,
  }),
  slate: (variant) =>
    variant === 'lossy' ? [...slateBlocks, ...slateLossyBlocks] : slateBlocks,
  tiptap: (variant) =>
    pmNode(
      'doc',
      variant === 'lossy'
        ? [...tiptapBlocks, ...tiptapLossyBlocks]
        : tiptapBlocks
    ),
};

/** The JSON a real export of each editor would hold, ready to edit in place. */
export const sampleJson = (
  format: ExternalDocumentFormat,
  variant: SampleVariant
) => JSON.stringify(SAMPLE_DOCUMENTS[format](variant), null, 2);
