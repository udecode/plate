import type { NodeJSON } from 'platejs';

export const suggestedLink = {
  phrase: 'migration guide',
  url: 'https://example.com/v2',
};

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

const milestone = (date: string, text: string) => ({
  children: [{ bold: true, text: date }, { text }],
  indent: 1,
  listType: 'numbered',
  type: 'paragraph',
});

export const inactiveSelectionValue: readonly NodeJSON[] = [
  heading(1, 'Public API v2 Launch Brief'),
  {
    children: [
      { text: 'Version 2 opens to every workspace on ' },
      { bold: true, text: 'January 14' },
      {
        text: `. Version 1 keeps working until June 30, and the ${suggestedLink.phrase} covers each breaking change.`,
      },
    ],
    type: 'paragraph',
  },
  heading(2, 'What changes'),
  {
    children: [
      { bold: true, text: 'Cursor pagination' },
      { text: ' replaces page numbers on every list endpoint.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Scoped keys' },
      { text: ' limit an integration to the workspaces it needs.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  {
    children: [
      { bold: true, text: 'Webhook retries' },
      { text: ' run for 24 hours. See the ' },
      {
        children: [{ text: 'webhook reference' }],
        type: 'link',
        url: 'https://example.com/docs/webhooks',
      },
      { text: '.' },
    ],
    indent: 1,
    listType: 'bulleted',
    type: 'paragraph',
  },
  heading(2, 'Before launch'),
  task('Publish the v2 reference', true),
  task('Move two partner integrations to v2', true),
  task('Email the owners of 340 active v1 keys', false),
  task('Turn on v1 deprecation headers', false),
  heading(2, 'Rollout'),
  milestone('January 14:', ' open v2 to every workspace.'),
  milestone('March 2:', ' stop issuing v1 keys.'),
  milestone('June 30:', ' turn off v1.'),
];
