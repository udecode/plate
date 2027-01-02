import { DASHBOARD_IMAGE } from './document-migration-value';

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

export const blockNoteBlocks = [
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

export const blockNoteLossyBlocks = [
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

export const quillOps = [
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

export const quillLossyOps = [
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

export const editorJsBlocks = [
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

export const editorJsLossyBlocks = [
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
