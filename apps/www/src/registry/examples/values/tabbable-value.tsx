import type { Value } from 'platejs';

export const tabbableValue: Value = [
  {
    type: 'heading',
    level: 2,
    children: [
      {
        text: 'Tabbable',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Ensure a smooth tab navigation experience within your editor with the Tabbable plugin.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Properly handle tab orders for void nodes, allowing for seamless navigation and interaction. Without this plugin, DOM elements inside void nodes come after the editor in the tab order.',
      },
    ],
  },
  {
    type: 'tabbableElement',
    children: [
      {
        text: '',
      },
    ],
  },
  {
    type: 'tabbableElement',
    children: [
      {
        text: '',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Place your cursor here and try pressing tab or shift+tab.',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [
      {
        text: 'List item 1',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [
      {
        text: 'List item 2',
      },
    ],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [
      {
        text: 'List item 3',
      },
    ],
  },
  {
    type: 'codeBlock',
    language: 'javascript',
    children: [
      {
        text: 'if (true) {\n// <- Place cursor at start of line and press tab\n}',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'In this example, lists and code blocks handle tab before Tabbable runs. You can restrict Tabbable further with the ',
      },
      {
        text: 'query',
        code: true,
      },
      {
        text: ' option.',
      },
    ],
  },
  {
    type: 'tabbableElement',
    children: [
      {
        text: '',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'When you press tab at the end of the editor, the focus should go to the button below.',
      },
    ],
  },
];
