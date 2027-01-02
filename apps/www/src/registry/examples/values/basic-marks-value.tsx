import type { NodeJSON } from 'platejs';

export const basicMarksValue: readonly NodeJSON[] = [
  {
    type: 'heading',
    level: 2,
    children: [
      {
        text: 'Text Formatting',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Add style and emphasis to your text using various formatting options.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Make text ',
      },
      {
        text: 'bold',
        bold: true,
      },
      {
        text: ', ',
      },
      {
        text: 'italic',
        italic: true,
      },
      {
        text: ', ',
      },
      {
        text: 'underlined',
        underline: true,
      },
      {
        text: ', or apply a ',
      },
      {
        text: 'combination',
        bold: true,
        italic: true,
        underline: true,
      },
      {
        text: ' of these styles for emphasis.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Add ',
      },
      {
        text: 'strikethrough',
        strikethrough: true,
      },
      {
        text: ' to indicate deleted content, use ',
      },
      {
        text: 'inline code',
        code: true,
      },
      {
        text: ' for technical terms, or ',
      },
      {
        text: 'highlight',
        highlight: true,
      },
      {
        text: ' important information.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Format mathematical expressions with ',
      },
      {
        text: 'subscript',
        script: 'sub',
      },
      {
        text: ' and ',
      },
      {
        text: 'superscript',
        script: 'sup',
      },
      {
        text: ' text.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Show keyboard shortcuts like ',
      },
      {
        text: '⌘ + B',
        kbd: true,
      },
      {
        text: ' for bold or ',
      },
      {
        text: '⌘ + I',
        kbd: true,
      },
      {
        text: ' for italic formatting.',
      },
    ],
  },
];
