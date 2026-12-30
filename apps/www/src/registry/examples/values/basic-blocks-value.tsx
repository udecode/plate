import type { NodeJSON } from 'platejs';

export const basicBlocksValue: readonly NodeJSON[] = [
  {
    type: 'heading',
    level: 1,
    children: [
      {
        text: 'Heading 1',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'This is a top-level heading, typically used for main titles and major section headers.',
      },
    ],
  },
  {
    type: 'heading',
    level: 2,
    children: [
      {
        text: 'Heading 2',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Secondary headings help organize content into clear sections and subsections.',
      },
    ],
  },
  {
    type: 'heading',
    level: 3,
    children: [
      {
        text: 'Heading 3',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Third-level headings provide further content structure and hierarchy.',
      },
    ],
  },
  {
    type: 'blockquote',
    children: [
      {
        type: 'paragraph',
        children: [
          {
            text: 'Blockquotes can group multiple paragraphs, quoted lists, and replies in one container.',
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: 'Use nested blockquotes when you need to keep the quote hierarchy explicit.',
          },
        ],
      },
      {
        type: 'blockquote',
        children: [
          {
            type: 'paragraph',
            children: [
              {
                text: 'Nested blockquotes keep reply chains readable.',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Use headings to create a clear document structure that helps readers navigate your content effectively. Combine them with blockquotes to emphasize important information.',
      },
    ],
  },
  {
    type: 'horizontalRule',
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
        text: 'Horizontal rules help visually separate different sections of your content, creating clear breaks between topics or ideas.',
      },
    ],
  },
];
