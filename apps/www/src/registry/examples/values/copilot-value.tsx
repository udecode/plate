import type { NodeJSON } from 'platejs';

export const copilotValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Sync v2.4 Brief' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      { text: 'Ships to every workspace on ' },
      { bold: true, text: 'January 14' },
      { text: '. Docs freeze a week earlier.' },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Before launch' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [{ text: 'Publish the migration guide' }],
    indent: 1,
    listType: 'numbered',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Load test 10,000 reconnects' }],
    indent: 1,
    listType: 'numbered',
    type: 'paragraph',
  },
  {
    children: [{ text: 'Walk support through the rollout' }],
    indent: 1,
    listType: 'numbered',
    type: 'paragraph',
  },
  {
    children: [{ text: 'What customers get' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Teams upgrading to Sync v2.4 get offline drafts, faster reconnects, and ',
      },
    ],
    type: 'paragraph',
  },
];

export const copilotInitialSuggestion =
  '**automatic conflict recovery** with `sync.reconnect()` across every tab.';
