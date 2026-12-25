import { DASHBOARD_IMAGE } from './document-migration-value';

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

export const lexicalNode = (
  type: string,
  children: object[],
  props?: object
) => ({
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

export const lexicalBlocks = [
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

export const lexicalLossyBlocks = [
  lexicalHeading('h2', 'Open questions'),
  lexicalNode('paragraph', [
    lexicalNode('mark', [lexicalText('Does the lift hold after 30 days?')], {
      ids: ['comment-42'],
    }),
  ]),
  { question: 'Roll out to 100%?', type: 'poll', version: 1 },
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

export const slateBlocks = [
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

export const slateLossyBlocks = [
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
