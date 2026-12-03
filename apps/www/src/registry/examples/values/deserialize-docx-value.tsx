import type { Value } from 'platejs';

const cell = (text: string, header?: boolean) => ({
  children: [
    {
      children: [{ ...(header ? { bold: true } : {}), text }],
      type: 'paragraph',
    },
  ],
  ...(header ? { header: true } : {}),
  type: 'tableCell',
});

const row = (cells: readonly string[], header?: boolean) => ({
  children: cells.map((text) => cell(text, header)),
  type: 'tableRow',
});

const bullet = <T,>(children: T) => ({
  children,
  indent: 1,
  listType: 'bulleted',
  type: 'paragraph',
});

export const deserializeDocxValue: Value = [
  { children: [{ text: 'Word Round-Trip Brief' }], level: 1, type: 'heading' },
  {
    children: [
      { text: 'Paste straight from Microsoft Word or Excel, open ' },
      { bold: true, text: 'Import' },
      {
        text: ' to drop a .docx, .md, or .html file and replace the page or insert at the cursor, or ',
      },
      { bold: true, text: 'Export' },
      { text: ' to Word and import it back to check what survives.' },
    ],
    type: 'paragraph',
  },
  { children: [{ text: 'What stays intact' }], level: 2, type: 'heading' },
  bullet([
    { bold: true, text: 'Formatting' },
    { text: ': bold, ' },
    { italic: true, text: 'italic' },
    { text: ', ' },
    { underline: true, text: 'underline' },
    { text: ', and ' },
    { code: true, text: 'inline code' },
    { text: '.' },
  ]),
  bullet([
    { bold: true, text: 'Tables' },
    { text: ': header rows and cell text, like the one below.' },
  ]),
  bullet([
    { bold: true, text: 'Review' },
    { text: ': Word comments and tracked changes when you choose Replace.' },
  ]),
  {
    children: [
      row(['Source', 'Best path', 'Keeps'], true),
      row(['Word (.docx)', 'Import, Replace', 'Comments, tracked changes']),
      row(['Markdown (.md)', 'Import or paste', 'Headings, lists, code']),
      row(['Excel range', 'Paste', 'Rows and columns']),
    ],
    type: 'table',
  },
  {
    children: [
      {
        children: [
          {
            text: 'Export to Word, edit there, and import the file again: the review trail should come back unchanged.',
          },
        ],
        type: 'paragraph',
      },
    ],
    type: 'blockquote',
  },
];
