import type { Value } from 'platejs';

import type { SinkIconName, SinkSelectItem } from './sink-types';

export const DOC_VALUE: Value = [
  {
    children: [{ text: 'Plate architecture' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      { text: 'Owner ' },
      {
        children: [{ text: '' }],
        label: 'Alice Chen',
        ref: 'alice',
        type: 'mention',
      },
      { text: ' · Target ' },
      {
        children: [{ text: '' }],
        type: 'date',
        value: '2026-11-27',
      },
      { text: ' · ' },
      {
        children: [{ text: 'platejs.org' }],
        type: 'link',
        url: 'https://platejs.org',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Compose ' },
      { bold: true, text: 'headless plugins' },
      { text: ', ' },
      { highlight: true, text: 'token-driven UI' },
      { text: ', ' },
      { code: true, text: 'createEditor()' },
      { text: ', and ' },
      { kbd: true, text: '⌘J' },
      { text: ' without custom CSS.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            text: 'Keep primitives composable so every theme, radius, and icon set flows through automatically.',
          },
        ],
        type: 'paragraph',
      },
    ],
    type: 'blockquote',
  },
  {
    checked: true,
    children: [{ text: 'Ship UI SDK, Base UI, and Radix editor kits' }],
    indent: 1,
    listType: 'task',
    type: 'paragraph',
  },
  {
    checked: false,
    children: [{ text: 'Verify light, dark, and RTL contrast' }],
    indent: 1,
    listType: 'task',
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            text: 'Type / anywhere or click the toolbar above to format this document live.',
          },
        ],
        type: 'paragraph',
      },
    ],
    icon: '💡',
    type: 'callout',
    variant: 'info',
  },
];

export const CODE_VALUE: Value = [
  {
    children: [
      {
        text: [
          "import { createEditor } from 'platejs';",
          '',
          'export const editor = createEditor({',
          '  plugins: [BlocksKit, AIKit],',
          "  userId: 'alice',",
          '});',
        ].join('\n'),
      },
    ],
    language: 'typescript',
    type: 'codeBlock',
  },
];

export const SUGGESTION_VALUE: Value = [
  {
    children: [
      { text: 'Migrate ' },
      {
        authored: [{ at: 1, author: 'bob', change: 's-1', kind: 'delete' }],
        text: 'legacy ',
      },
      {
        authored: [{ at: 2, author: 'bob', change: 's-1', kind: 'insert' }],
        text: 'composable ',
      },
      { text: 'editor plugins with ' },
      {
        authored: [{ at: 3, author: 'alice', change: 's-2', kind: 'insert' }],
        text: 'multi-author review',
      },
      { text: ' built in.' },
    ],
    type: 'paragraph',
  },
];

export const TABLE_VALUE: Value = [
  {
    children: [
      {
        children: [
          {
            children: [{ children: [{ text: 'Package' }], type: 'paragraph' }],
            header: true,
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: 'Role' }], type: 'paragraph' }],
            header: true,
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: 'Status' }], type: 'paragraph' }],
            header: true,
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [
              {
                children: [{ code: true, text: 'platejs/react' }],
                type: 'paragraph',
              },
            ],
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: 'React adapter' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: 'Stable' }], type: 'paragraph' }],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [
              {
                children: [{ code: true, text: 'platejs' }],
                type: 'paragraph',
              },
            ],
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: 'Plugin kit' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: 'Beta' }], type: 'paragraph' }],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
      {
        children: [
          {
            children: [
              {
                children: [{ code: true, text: 'ui-sdk' }],
                type: 'paragraph',
              },
            ],
            type: 'tableCell',
          },
          {
            children: [
              { children: [{ text: 'Shadcn UI base' }], type: 'paragraph' },
            ],
            type: 'tableCell',
          },
          {
            children: [{ children: [{ text: 'Default' }], type: 'paragraph' }],
            type: 'tableCell',
          },
        ],
        type: 'tableRow',
      },
    ],
    columnWidths: [104, 126, 86],
    type: 'table',
  },
];

export const MATH_VALUE: Value = [
  {
    children: [
      { text: 'Inline LaTeX like ' },
      {
        children: [{ text: '' }],
        latex: 'E = mc^2',
        type: 'inlineEquation',
      },
      { text: ' and ' },
      {
        children: [{ text: '' }],
        latex: 'ax^2 + bx + c = 0',
        type: 'inlineEquation',
      },
      { text: ' render natively with KaTeX.' },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    latex: '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
    type: 'equation',
  },
  {
    children: [{ text: '' }],
    latex: '\\int_{a}^{b} f(x)\\,dx = F(b) - F(a)',
    type: 'equation',
  },
];

export const CALLOUT_DETAILS_VALUE: Value = [
  {
    children: [
      {
        children: [
          { bold: true, text: 'Tip: ' },
          { text: 'Click any callout emoji to swap it with the live picker.' },
        ],
        type: 'paragraph',
      },
    ],
    icon: '💡',
    type: 'callout',
    variant: 'info',
  },
  {
    children: [
      {
        children: [
          { bold: true, text: 'Heads up: ' },
          { text: 'Theme tokens propagate across light, dark, and RTL modes.' },
        ],
        type: 'paragraph',
      },
    ],
    icon: '⚠️',
    type: 'callout',
    variant: 'warning',
  },
  {
    children: [
      {
        children: [{ text: 'Why semantic Details blocks?' }],
        type: 'summary',
      },
      {
        children: [
          {
            text: 'Body blocks stay nested inside the disclosure node and serialize cleanly to HTML and Markdown.',
          },
        ],
        type: 'paragraph',
      },
    ],
    type: 'details',
  },
  {
    children: [
      {
        children: [{ text: 'Can Details blocks nest?' }],
        type: 'summary',
      },
      {
        children: [
          {
            text: 'Yes. Nested disclosures work as ordinary child blocks.',
          },
        ],
        type: 'paragraph',
      },
    ],
    type: 'details',
  },
];

export const FOOTNOTE_VALUE: Value = [
  {
    children: [
      { text: 'Document changes commit through canonical transactions' },
      {
        children: [{ text: '' }],
        ref: '1',
        type: 'footnoteReference',
      },
      { text: ' and preserve schema invariants across undo and sync' },
      {
        children: [{ text: '' }],
        ref: '2',
        type: 'footnoteReference',
      },
      { text: '.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        children: [
          {
            text: 'Plate validates every document change against the compiled plugin schema.',
          },
        ],
        type: 'paragraph',
      },
    ],
    ref: '1',
    type: 'footnoteDefinition',
  },
  {
    children: [
      {
        children: [
          {
            text: 'Collaborative edits merge peer operations without drifting from DOM selection.',
          },
        ],
        type: 'paragraph',
      },
    ],
    ref: '2',
    type: 'footnoteDefinition',
  },
];

export const COLUMN_TOC_VALUE: Value = [
  {
    children: [{ text: 'Editor outline' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [{ text: '' }],
    type: 'toc',
  },
  {
    children: [
      {
        children: [
          {
            children: [{ text: 'Schema core' }],
            level: 3,
            type: 'heading',
          },
          {
            children: [{ text: 'Typed plugins, transforms, and history.' }],
            type: 'paragraph',
          },
        ],
        type: 'column',
      },
      {
        children: [
          {
            children: [{ text: 'Shadcn UI' }],
            level: 3,
            type: 'heading',
          },
          {
            children: [{ text: 'Copy-paste kits wired to your theme.' }],
            type: 'paragraph',
          },
        ],
        type: 'column',
      },
    ],
    type: 'columnGroup',
  },
];

export const MEDIA_VALUE: Value = [
  {
    alt: 'Plate rich-text editor preview',
    children: [{ text: 'Resizable image block with editable caption.' }],
    type: 'image',
    url: '/_og.png',
    width: '100%',
  },
  {
    children: [{ text: 'Q4 architecture brief and component audit.' }],
    name: 'plate-architecture.pdf',
    type: 'file',
    url: '#plate-architecture.pdf',
  },
];

export const BOARD_VALUE = {
  children: [
    {
      childRoots: { shapes: 'board:sink' },
      children: [{ text: '' }],
      height: 290,
      type: 'board',
    },
  ],
  roots: {
    'board:sink': [
      {
        children: [
          { children: [{ text: 'Design tokens' }], type: 'paragraph' },
        ],
        fill: 'yellow',
        place: { x: 20, y: 22 },
        shapeId: 'note-1',
        size: { height: 100, width: 146 },
        type: 'boardNote',
        zIndex: 'a0',
      },
      {
        children: [{ children: [{ text: 'Ship kits' }], type: 'paragraph' }],
        fill: 'none',
        geo: 'rectangle',
        place: { x: 236, y: 36 },
        shapeId: 'geo-1',
        size: { height: 72, width: 136 },
        type: 'boardGeo',
        zIndex: 'a1',
      },
      {
        children: [{ children: [{ text: 'sync' }], type: 'paragraph' }],
        end: { anchor: [0, 0.5], shape: 'geo-1', x: 236, y: 72 },
        shapeId: 'arrow-1',
        start: { anchor: [1, 0.5], shape: 'note-1', x: 166, y: 72 },
        type: 'boardArrow',
        zIndex: 'a2',
      },
      {
        children: [{ text: '' }],
        place: { x: 232, y: 132 },
        points: [0, 0.6, 0.5, 0.3, 0.1, 0.6, 0.6, 0.9, 0.6, 1, 0.2, 0.5],
        shapeId: 'stroke-1',
        size: { height: 42, width: 136 },
        type: 'boardStroke',
        zIndex: 'a3',
      },
    ],
  },
};

export const INK_BLOCK_ID = 'sink-ink-1';

export const INK_VALUE: Value = [
  {
    children: [
      {
        text: 'Circle key words, highlight a phrase, or underline text that stays attached as you edit.',
      },
    ],
    id: INK_BLOCK_ID,
    type: 'paragraph',
  },
];

export const LINT_VALUE: Value = [
  {
    children: [
      {
        text: 'Plate is really composable , and basically validates every edit against your schema.',
      },
    ],
    type: 'paragraph',
  },
];

export const SLASH_COMMANDS: ReadonlyArray<{
  icon: SinkIconName;
  label: string;
  shortcut: string;
}> = [
  { icon: 'sparkles', label: 'Ask AI', shortcut: '⌘J' },
  { icon: 'heading1', label: 'Heading 1', shortcut: '#' },
  { icon: 'list', label: 'Bulleted list', shortcut: '-' },
  { icon: 'lightbulb', label: 'Callout', shortcut: '/cal' },
  { icon: 'table', label: 'Table', shortcut: '/tbl' },
  { icon: 'code', label: 'Code block', shortcut: '```' },
  { icon: 'radical', label: 'Equation', shortcut: '$$' },
];

export const TURN_INTO_OPTIONS: ReadonlyArray<{
  icon: SinkIconName;
  label: string;
}> = [
  { icon: 'pilcrow', label: 'Text' },
  { icon: 'heading1', label: 'Heading 1' },
  { icon: 'quote', label: 'Blockquote' },
  { icon: 'code', label: 'Code block' },
];

export const SELECT_LABELS: readonly SinkSelectItem[] = [
  { value: 'Editor' },
  { value: 'AI' },
  { value: 'Markdown' },
  { value: 'Tables' },
  { value: 'Suggestions' },
  { value: 'Comments' },
  { value: 'Math' },
  { value: 'Sync' },
];

export const SELECT_DEFAULT_ITEMS: readonly SinkSelectItem[] = [
  SELECT_LABELS[0],
  SELECT_LABELS[1],
  SELECT_LABELS[2],
];

export const AI_QUICK_PROMPTS = [
  {
    draft:
      'Plate ships composable rich-text plugins built directly on your shadcn theme tokens.',
    label: 'Shorter',
  },
  {
    draft:
      'Every Plate kit maps headings, menus, dialogs, and suggestion marks to your active shadcn preset with zero custom CSS.',
    label: 'Clearer',
  },
  {
    draft:
      'Key points: Base UI & Radix parity, live token inheritance, and built-in multi-author review.',
    label: 'Summarize',
  },
] as const;

export const INITIAL_AI_DRAFT =
  'Plate compiles every editor primitive against your shadcn theme tokens so styles, icons, and radius stay in sync.';
