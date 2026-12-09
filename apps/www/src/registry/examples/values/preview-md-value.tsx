import type { Value } from 'platejs';

export const previewMdValue: Value = [
  {
    type: 'heading',
    level: 2,
    children: [
      {
        text: '👀 Preview Markdown',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Plate is flexible enough to add **decorations** that can format text based on its content. For example, this editor has **Markdown** preview decorations on it, to make it _dead_ simple to make an editor with built-in `Markdown` previewing.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: '- List item.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: '> Blockquote paragraph.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: '> > Nested blockquote.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: '> - Quoted list item.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: '---',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: '## Try it out!',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        text: 'Try it out for yourself!',
      },
    ],
  },
];
