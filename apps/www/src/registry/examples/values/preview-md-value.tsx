import type { NodeJSON } from 'platejs';

export const previewMdValue: readonly NodeJSON[] = [
  { type: 'paragraph', children: [{ text: '# Release 4.2' }] },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Ships **Thursday** behind the `sync-v2` flag. Rollback stays _manual_ until Monday.',
      },
    ],
  },
  { type: 'paragraph', children: [{ text: '## Before we ship' }] },
  {
    type: 'paragraph',
    children: [{ text: '- Run the `orders` migration on staging' }],
  },
  {
    type: 'paragraph',
    children: [{ text: '- Confirm the export fix with support' }],
  },
  {
    type: 'paragraph',
    children: [{ text: '> Offline edits now merge instead of overwriting.' }],
  },
  {
    type: 'paragraph',
    children: [
      { text: '> > Tested with two devices on a dropped connection.' },
    ],
  },
  {
    type: 'paragraph',
    children: [{ text: '> - Keep the fallback banner active through Friday.' }],
  },
  { type: 'paragraph', children: [{ text: '---' }] },
  { type: 'paragraph', children: [{ text: '## Known issues' }] },
  {
    type: 'paragraph',
    children: [
      {
        text: 'See the [guide](https://platejs.org/docs/markdown) before retiring ~~legacy sync~~.',
      },
    ],
  },
  { type: 'paragraph', children: [{ text: '' }] },
];
