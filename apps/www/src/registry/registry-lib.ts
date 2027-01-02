import type { Registry } from 'shadcn/schema';

export const registryLib: Registry['items'] = [
  {
    files: [{ path: 'lib/editor-document.ts', type: 'registry:lib' }],
    name: 'editor-document',
    type: 'registry:lib',
  },
  {
    dependencies: ['frimousse@0.4.0'],
    description:
      'Loads Emojibase emoji with GitHub shortcodes and ranks emoji searches.',
    files: [
      {
        path: 'lib/emoji-data.ts',
        type: 'registry:lib',
      },
    ],
    name: 'emoji-data',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    files: [
      {
        path: 'lib/inline-suggestion.ts',
        type: 'registry:lib',
      },
    ],
    name: 'suggestion-style',
    type: 'registry:lib',
  },
  {
    description:
      'Shared suggestion review decision, own-change withdrawal, refusal classification, range lookup, and settled comment thread auto-resolution helpers.',
    files: [
      {
        path: 'lib/suggestion-review.ts',
        type: 'registry:lib',
      },
    ],
    name: 'suggestion-review',
    type: 'registry:lib',
  },
  {
    description:
      'Shared leaf block conversion helpers for Block Menu and Turn Into.',
    files: [
      {
        path: 'lib/turn-into-block.ts',
        type: 'registry:lib',
      },
    ],
    name: 'turn-into-block',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Date chip value helpers: optional time and reminder presets stored inside the date value string, relative chip labels, and past-due checks.',
    files: [
      {
        path: 'lib/date-reminder.ts',
        type: 'registry:lib',
      },
    ],
    name: 'date-reminder',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Shared lock and authored-review writability check for copied editor components.',
    files: [
      {
        path: 'lib/edit-guard.ts',
        type: 'registry:lib',
      },
    ],
    name: 'edit-guard',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Decoupled contribution-facet readers for preview mode, authored guards, active discussions, table selection, and plugin slash items.',
    files: [
      {
        path: 'lib/editor-facets.ts',
        type: 'registry:lib',
      },
    ],
    name: 'editor-facets',
    type: 'registry:lib',
  },
  {
    files: [{ path: 'lib/katex-stylesheet.ts', type: 'registry:lib' }],
    name: 'katex-stylesheet',
    type: 'registry:lib',
  },
  {
    description:
      'Places ink on words and blocks of a mounted editor from code.',
    files: [{ path: 'lib/ink-anchored-mark.ts', type: 'registry:lib' }],
    name: 'ink-anchored-mark',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Persisted internal document anchor discovery, unique bookmark slug derivation, label resolution, and in-editor anchor jump helpers.',
    files: [
      {
        path: 'lib/link-anchors.ts',
        type: 'registry:lib',
      },
    ],
    name: 'link-anchors',
    type: 'registry:lib',
  },
  {
    description:
      'CSS color parsing and comparison in sRGB and the per-editor recently used colors that color pickers and slash commands share.',
    files: [
      {
        path: 'lib/editor-colors.ts',
        type: 'registry:lib',
      },
    ],
    name: 'editor-colors',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Arrow-key focus movement for listboxes and swatch grids in editor popovers.',
    files: [
      {
        path: 'lib/option-focus.ts',
        type: 'registry:lib',
      },
    ],
    name: 'option-focus',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Shared per-window ResizeObserver pool for copied editor components.',
    files: [
      {
        path: 'lib/resize-observer.ts',
        type: 'registry:lib',
      },
    ],
    name: 'resize-observer',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Port-based optional sync status hook and refusal check without importing platejs/sync.',
    files: [
      {
        path: 'lib/sync-status.ts',
        type: 'registry:lib',
      },
    ],
    name: 'sync-status',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Spoken editorial feedback clause parser, word timing helper, and fuzzy span matcher.',
    files: [
      {
        path: 'lib/spoken-feedback.ts',
        type: 'registry:lib',
      },
    ],
    name: 'spoken-feedback',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Gives Radix triggers the `render` prop that Base UI and @ui-sdk/react triggers already take.',
    files: [
      {
        path: 'lib/render-element.tsx',
        type: 'registry:lib',
      },
    ],
    name: 'render-element',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Keeps the documents of one page in memory, with one editor each, as a workspace document source.',
    files: [
      {
        path: 'lib/open-documents.ts',
        type: 'registry:lib',
      },
    ],
    name: 'open-documents',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Stages edits, new documents and removals across several open documents until they are merged or rebased.',
    files: [
      {
        path: 'lib/document-branch.ts',
        type: 'registry:lib',
      },
    ],
    name: 'document-branch',
    type: 'registry:lib',
  },
];
