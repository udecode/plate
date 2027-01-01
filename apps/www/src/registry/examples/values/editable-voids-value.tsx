import type { NodeJSON } from 'platejs';

export const editableVoidsValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Checkout redesign: launch review' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'One-page checkout cut median completion time by 18% across the 25% canary with zero payment regressions.',
      },
    ],
    type: 'paragraph',
  },
  {
    approved: false,
    children: [{ text: '' }],
    id: 'launch-decision',
    owner: 'Maya Lin',
    question: 'Ship to 100% on Tuesday?',
    rationale: [
      {
        children: [
          { text: 'The canary beat its target, and ' },
          { bold: true, text: 'rollback is one flag' },
          { text: '.' },
        ],
        type: 'paragraph',
      },
      {
        checked: true,
        children: [{ text: 'Load test at 2x peak traffic' }],
        indent: 1,
        listType: 'task',
        type: 'paragraph',
      },
      {
        checked: false,
        children: [{ text: 'Brief support on saved cards' }],
        indent: 1,
        listType: 'task',
        type: 'paragraph',
      },
    ],
    risk: 'medium',
    type: 'editableVoid',
  },
  {
    children: [{ text: 'Rollout plan' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Enable the flag for 100% of US traffic at 09:00 PT, monitor checkout conversion for 2 hours, then roll out EU and APAC.',
      },
    ],
    type: 'paragraph',
  },
];
