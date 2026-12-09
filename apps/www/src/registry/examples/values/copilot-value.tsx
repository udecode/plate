import type { Value } from 'platejs';

export const copilotValue: Value = [
  {
    type: 'heading',
    level: 2,
    children: [
      {
        text: 'Copilot',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'numbered',
    children: [
      {
        text: 'Position your cursor at the',
      },
      {
        text: ' end of a paragraph ',
        bold: true,
      },
      {
        text: 'where you want to add or modify text.',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'numbered',
    children: [
      {
        text: 'Press Control + Space to trigger Copilot',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'numbered',
    children: [
      {
        text: 'Copilot will',
      },
      {
        text: ' automatically',
        bold: true,
      },
      {
        text: ' suggest completions as you type.',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'numbered',
    children: [
      {
        text: 'Choose from the suggested completions:',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 2,
    listType: 'bulleted',
    children: [
      {
        text: 'Tab',
        bold: true,
      },
      {
        text: ':',
      },
      {
        text: 'Accept the entire suggested completion',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 2,
    listType: 'bulleted',
    children: [
      {
        text: 'Command + Right Arrow',
        bold: true,
      },
      {
        text: ': Complete one word at a time',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 2,
    listType: 'bulleted',
    children: [
      {
        text: 'Escape',
        bold: true,
      },
      {
        text: ': Cancel the Copilot',
      },
    ],
  },
];
