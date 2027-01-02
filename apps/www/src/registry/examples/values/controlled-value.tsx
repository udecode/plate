import type { NodeJSON } from 'platejs';

const heading = (level: number, text: string) => ({
  children: [{ text }],
  level,
  type: 'heading',
});

const task = (text: string, checked: boolean) => ({
  checked,
  children: [{ text }],
  indent: 1,
  listType: 'task',
  type: 'paragraph',
});

export const draftValue: readonly NodeJSON[] = [
  heading(1, 'v2.5 Release Notes'),
  {
    children: [
      {
        text: 'Offline drafts and faster search are code complete. Finish the open items below, then send this page to ',
      },
      { bold: true, text: 'Priya Raman' },
      { text: ' for sign-off by Thursday.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          { bold: true, text: 'Draft.' },
          { text: ' Timings come from the staging run on ' },
          { code: true, text: 'release/2.5' },
          { text: '. Confirm them in production before publishing.' },
        ],
        type: 'paragraph',
      },
    ],
    type: 'callout',
    variant: 'warning',
  },
  heading(2, 'Before we publish'),
  task('Merge the migration guide', true),
  task('Upgrade two beta workspaces', true),
  task('Confirm search timings in production', false),
  task('Record the offline drafts walkthrough', false),
  heading(2, 'Highlights'),
  {
    children: [
      { bold: true, text: 'Offline drafts' },
      { text: ' stay on the device and sync when the connection returns.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Search' },
      {
        text: ' returns first results in 90 ms on a 10,000-page workspace, down from 240 ms.',
      },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { code: true, text: 'pages.export()' },
      { text: ' returns Markdown or HTML. See the ' },
      {
        children: [{ text: 'export guide' }],
        type: 'link',
        url: 'https://example.com/docs/export',
      },
      { text: '.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
];

export const publishedValue: readonly NodeJSON[] = [
  heading(1, 'v2.4 Published Release'),
  {
    children: [
      {
        children: [
          { bold: true, text: 'Shipped October 8.' },
          {
            text: ' Live in every workspace, with no rollbacks and no action needed.',
          },
        ],
        type: 'paragraph',
      },
    ],
    type: 'callout',
    variant: 'tip',
  },
  heading(2, 'What shipped'),
  {
    children: [
      { bold: true, text: 'Shared folders' },
      { text: ' give a team one set of permissions for every page inside.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Comment digests' },
      { text: ' bundle new replies into one morning email.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { code: true, text: 'pages.duplicate()' },
      { text: ' copies a page with its comments. See the ' },
      {
        children: [{ text: 'API guide' }],
        type: 'link',
        url: 'https://example.com/docs/api',
      },
      { text: '.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  heading(2, 'Release checklist'),
  task('Move existing folders to shared permissions', true),
  task('Roll out from 5% to 100% over three days', true),
  task('Publish the API guide', true),
  task('Email workspace owners', true),
];
