import type { Registry } from 'shadcn/schema';

export const registryStaticFeatures: Registry['items'] = [
  {
    files: [
      {
        path: 'components/editor/basic-blocks-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'basic-blocks-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/basic-marks-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'basic-marks-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/callout-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'callout-static',
    type: 'registry:component',
  },
  {
    description:
      'Code block language catalog, aliases, labels and syntax classes.',
    files: [
      {
        path: 'components/editor/code-block-languages.ts',
        type: 'registry:component',
      },
    ],
    name: 'code-block-languages',
    title: 'Code Block Languages',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/code-block-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/code-block-lowlight.ts',
        type: 'registry:component',
      },
    ],
    name: 'code-block-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/column-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'column-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/database-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'database-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/date-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'date-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/field-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/word-field-format.ts',
        type: 'registry:lib',
      },
    ],
    meta: {
      docs: [{ route: '/docs/field', title: 'Field' }],
    },
    name: 'field-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/footnote-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'footnote-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/font-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'font-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/indent-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'indent-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/link-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'link-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/lock-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/lock', title: 'Block Lock' }],
      examples: ['lock-demo'],
    },
    name: 'lock-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/list-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'list-static',
    type: 'registry:component',
  },
  {
    dependencies: ['katex@0.19.1'],
    files: [
      {
        path: 'components/editor/math-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'math-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/media-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'media-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/mention-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'mention-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/reference-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'reference-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/table-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'table-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/toc-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'toc-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/details-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'details-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/plugins-static.ts',
        type: 'registry:component',
      },
    ],
    name: 'editor-plugins-static',
    registryDependencies: ['@plate/editor-static'],
    type: 'registry:component',
  },
];

export const registryFeatures: Registry['items'] = [
  ...registryStaticFeatures,
  {
    files: [
      {
        path: 'components/editor/ai-kit-core.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/ai.tsx',
        type: 'registry:component',
      },
    ],
    name: 'ai',
    registryDependencies: ['@plate/ai-api'],
    type: 'registry:component',
    description: 'Streaming edits and command menu.',
    title: 'AI',
    meta: {
      docs: [{ route: '/docs/ai', title: 'AI' }],
      examples: ['ai-demo'],
    },
  },
  {
    dependencies: ['@ai-sdk/react@4', 'ai@7'],
    files: [
      {
        path: 'components/editor/agent-chat-context.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/agent-chat-ink.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/agent-chat-message.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/agent-chat.tsx',
        type: 'registry:component',
      },
    ],
    name: 'agent-chat',
    registryDependencies: ['@plate/ai-api'],
    type: 'registry:component',
    description:
      'Sidebar agent chat with suggest/direct editing, active selection and comment chips, handwritten ink review, and opt-in suggest-only WebMCP.',
    title: 'Agent Chat',
    meta: {
      docs: [{ route: '/docs/ai', title: 'AI' }],
      examples: ['ai-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/agent-trace-drawer.tsx',
        type: 'registry:component',
      },
    ],
    name: 'agent-trace-drawer',
    type: 'registry:component',
    description:
      'Inspect live synced agent traces with actor filters and block jump links.',
    title: 'Agent Trace Drawer',
    meta: {
      docs: [{ route: '/docs/sync', title: 'Sync' }],
      examples: ['collaboration-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/align.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/align-config.ts',
        type: 'registry:component',
      },
    ],
    name: 'align',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/autoformat.tsx',
        type: 'registry:component',
      },
    ],
    name: 'autoformat',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/basic-blocks.tsx',
        type: 'registry:component',
      },
    ],
    name: 'basic-blocks',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/basic-marks.tsx',
        type: 'registry:component',
      },
    ],
    name: 'basic-marks',
    registryDependencies: ['@plate/mark-toolbar-button'],
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/basic-nodes.tsx',
        type: 'registry:component',
      },
    ],
    name: 'basic-nodes',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/block-menu.tsx',
        type: 'registry:component',
      },
    ],
    name: 'block-menu',
    type: 'registry:component',
    description: 'A context menu for block-level operations.',
    title: 'Block Menu',
    meta: {
      docs: [{ route: '/docs/block-menu' }],
      examples: ['block-menu-demo'],
    },
  },
  {
    dependencies: [],
    files: [
      {
        path: 'components/editor/block-placeholder.tsx',
        type: 'registry:component',
      },
    ],
    name: 'block-placeholder',
    type: 'registry:component',
  },
  {
    description:
      'Inline and full-page structured databases with table, board, gallery, list, calendar, timeline, and chart views, grouping, column calculations, status, person, file, and timestamp properties, row templates, linked views, AI autofill columns, filtering, sorting, clipboard grid, and pluggable persistence adapters.',
    files: [
      {
        path: 'components/editor/database.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-table.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-table-parts.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-toolbar.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-toolbar-filters.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-board.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-board-dnd.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-cell.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-pickers.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-row-properties.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-views.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-autofill.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-gallery.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-list.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-calendar.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-timeline.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/database-chart.tsx',
        type: 'registry:component',
      },
    ],
    name: 'database',
    title: 'Database',
    type: 'registry:component',
  },
  {
    description:
      'Bounded browser localStorage + memory LRU cache helper enforcing entry count and aggregate byte budgets for artifact snapshots and metadata.',
    files: [
      {
        path: 'components/editor/artifact-storage-cache.ts',
        type: 'registry:lib',
      },
    ],
    name: 'artifact-storage-cache',
    title: 'Artifact Storage Cache',
    type: 'registry:lib',
  },
  {
    description:
      'Shared streaming Markdown renderer with memoized completed prefix blocks, MarkdownStream tail parsing, InertRemoteMediaPlugin, currency-safe remarkMath, and live end-dot anchoring.',
    files: [
      {
        path: 'components/editor/streaming-markdown.tsx',
        type: 'registry:component',
      },
    ],
    name: 'streaming-markdown',
    title: 'Streaming Markdown',
    type: 'registry:component',
  },
  {
    description:
      'Shared Plate diff plugin stack with line-wrapped DiffCodeBlockElement for Docs and Sandbox DocumentDiff views.',
    files: [
      {
        path: 'components/editor/artifact-diff-plugins.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-diff-plugins',
    title: 'Artifact Diff Plugins',
    type: 'registry:component',
  },
  {
    description:
      'Zero-dependency header, menu, and canvas inset tokens shared across workspace shells and artifact modalities.',
    files: [
      {
        path: 'components/editor/artifact-chrome-tokens.ts',
        type: 'registry:component',
      },
    ],
    name: 'artifact-chrome-tokens',
    title: 'Artifact Chrome Tokens',
    type: 'registry:component',
  },
  {
    description:
      'Shared declarative ArtifactHeader and ArtifactModalityShell framing Docs, Sheets, Slides, Whiteboard, Design, and Sandbox over SyncCanvasViewport.',
    files: [
      {
        path: 'components/editor/artifact-modality-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-modality-shell',
    title: 'Artifact Modality Shell',
    type: 'registry:component',
  },
  {
    description:
      'Spreadsheet artifact workspace pairing an exact-decimal ledger with a synced 7-view database: formula columns recomputed on every write, Calculate footers, AI autofill, and a side-peek row drawer with notes and quote-to-chat, persisted as document records for room sync and agent tools.',
    files: [
      {
        path: 'components/editor/artifact-sheets-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/artifact-sheets.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-sheets',
    title: 'Artifact Sheets',
    type: 'registry:component',
  },
  {
    description:
      'Slide deck artifact workspace: filmstrip rail, a live Plate editor per slide that keeps the filmstrip title in sync with the first heading, speaker notes, cite-to-chat, and a keyboard-driven full-screen presenter, with a validated state shape for persistence.',
    files: [
      {
        path: 'components/editor/artifact-slides.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-slides',
    title: 'Artifact Slides',
    type: 'registry:component',
  },
  {
    description:
      'Design artifact workspace: live blocks on a canvas styled by closed-enum design tokens, built-in and saved design presets, and a token inspector with undo. Token edits are document records that sync over a room.',
    files: [
      {
        path: 'components/editor/artifact-design.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-design',
    title: 'Artifact Design',
    type: 'registry:component',
  },
  {
    description:
      'Whiteboard artifact workspace: sticky notes, shapes, arrows, frames and ink on a board whose notes are inserted as their own synced shapes, with cite-to-chat.',
    files: [
      {
        path: 'components/editor/artifact-whiteboard.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-whiteboard',
    title: 'Artifact Whiteboard',
    type: 'registry:component',
  },
  {
    dependencies: ['use-file-picker@2.1.2'],
    files: [
      {
        path: 'components/editor/board.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/board-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/board-styles.tsx',
        type: 'registry:component',
      },
    ],
    name: 'board',
    type: 'registry:component',
    description:
      'A whiteboard block whose notes, free text, shapes, pictures, arrows, frames and pen lines are document blocks.',
    title: 'Board',
    meta: {
      docs: [{ route: '/docs/board' }],
      examples: ['board-demo'],
    },
  },
  {
    description:
      'Pen markup on document text and media, drawn over the Editable with blended highlighters, stylus eraser support, and 1-tap Send to the document agent.',
    files: [
      {
        path: 'components/editor/ink.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ink' }],
      examples: ['ink-demo'],
    },
    name: 'ink',
    registryDependencies: ['@plate/ink-switch-toolbar-button'],
    title: 'Ink',
    type: 'registry:component',
  },
  {
    description:
      'Turn any structured Plate document or whiteboard frames into a Slide Studio workbench and live presentation deck with persisted design tokens, spatial comment pins, Ink markup, embeddable player, speaker console, BroadcastChannel sync, and 16:9 slide print.',
    files: [
      {
        path: 'components/editor/deck-lenses.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/deck-design.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/deck.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/export-document-shell.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/deck-presenter.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/deck-workbench.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/deck-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: { docs: [{ route: '/docs/deck' }], examples: ['deck-demo'] },
    name: 'deck',
    title: 'Deck',
    type: 'registry:component',
  },
  {
    description:
      'Section CODEOWNERS approvals, auto-lock on sign-off, expiring Verified badges, revision-pinned read confirmations, and spec-to-code gate panel.',
    files: [
      {
        path: 'components/editor/approval-panel.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/lock' }],
      examples: ['approvals-demo'],
    },
    name: 'approvals',
    title: 'Approvals',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/callout.tsx',
        type: 'registry:component',
      },
    ],
    name: 'callout',
    type: 'registry:component',
    description:
      'A callout component for highlighting important information with customizable icons, styles, and clickable workflow action buttons.',
    title: 'Callout',
    meta: {
      docs: [{ route: '/docs/callout' }],
      examples: ['callout-demo', 'procedure-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/procedure-runner.tsx',
        type: 'registry:component',
      },
    ],
    name: 'procedure-runner',
    type: 'registry:component',
    description:
      'Run read-only procedure templates with stop steps, fields, and audit logs.',
    title: 'Procedure Runner',
    meta: {
      docs: [{ route: '/docs/callout' }],
      examples: ['procedure-demo'],
    },
  },
  {
    description:
      'Code block frame, language picker and plugin factory shared by the native and CodeMirror code blocks.',
    files: [
      {
        path: 'components/editor/code-block-container.tsx',
        type: 'registry:component',
      },
    ],
    name: 'code-block-container',
    title: 'Code Block Container',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/code-block.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/code-block-lowlight.ts',
        type: 'registry:component',
      },
    ],
    name: 'code-block',
    type: 'registry:component',
    description:
      'A code block with syntax highlighting and language selection.',
    title: 'Code Block',
    meta: {
      docs: [{ route: '/docs/code-block' }],
      examples: ['code-block-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/code-block-codemirror.tsx',
        type: 'registry:component',
      },
    ],
    name: 'code-block-codemirror',
    type: 'registry:component',
    description:
      'A CodeMirror projection for explicitly high-scale code block editors.',
    title: 'Code Block CodeMirror',
    meta: {
      docs: [{ route: '/docs/code-block' }],
      examples: ['code-block-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/code-block-diagram.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/code-block-diagram-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'code-block-diagram',
    type: 'registry:component',
    description:
      'Draw sanitized code blocks in diagram languages with Code, Preview, Both views, Mermaid step-through walkthroughs, Board sync, and zero-JS RSC static rendering.',
    title: 'Code Block Diagram',
    meta: {
      docs: [{ route: '/docs/code-block#diagrams' }],
      examples: ['code-block-demo', 'live-explainer-demo'],
    },
  },
  {
    dependencies: ['pele@1.13.0'],
    files: [
      {
        path: 'components/editor/code-block-diagram-mermaid.ts',
        type: 'registry:component',
      },
    ],
    name: 'code-block-diagram-mermaid',
    type: 'registry:component',
    description: 'Draw Mermaid code blocks.',
    title: 'Code Block Diagram Mermaid',
    meta: {
      docs: [{ route: '/docs/code-block#diagrams' }],
      examples: ['code-block-demo'],
    },
  },
  {
    dependencies: ['@viz-js/viz@3.31.0'],
    files: [
      {
        path: 'components/editor/code-block-diagram-graphviz.ts',
        type: 'registry:component',
      },
    ],
    name: 'code-block-diagram-graphviz',
    type: 'registry:component',
    description: 'Draw Graphviz DOT code blocks.',
    title: 'Code Block Diagram Graphviz',
    meta: {
      docs: [{ route: '/docs/code-block#diagrams' }],
      examples: ['code-block-demo'],
    },
  },
  {
    dependencies: ['flowchart.js@1.18.0'],
    files: [
      {
        path: 'components/editor/code-block-diagram-flowchart.ts',
        type: 'registry:component',
      },
    ],
    name: 'code-block-diagram-flowchart',
    type: 'registry:component',
    description: 'Draw flowchart.js code blocks.',
    title: 'Code Block Diagram Flowchart',
    meta: {
      docs: [{ route: '/docs/code-block#diagrams' }],
      examples: ['code-block-demo'],
    },
  },
  {
    dependencies: ['plantuml-encoder@1.4.0'],
    devDependencies: ['@types/plantuml-encoder'],
    files: [
      {
        path: 'components/editor/code-block-diagram-plantuml.ts',
        type: 'registry:component',
      },
    ],
    name: 'code-block-diagram-plantuml',
    type: 'registry:component',
    description: 'Draw PlantUML code blocks through your own PlantUML server.',
    title: 'Code Block Diagram PlantUML',
    meta: {
      docs: [{ route: '/docs/code-block#diagrams' }],
    },
  },
  {
    files: [
      {
        path: 'components/editor/column.tsx',
        type: 'registry:component',
      },
    ],
    name: 'column',
    type: 'registry:component',
    description: 'Resizable column components for layout.',
    title: 'Column',
    meta: {
      docs: [{ route: '/docs/column' }],
      examples: ['column-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/comment.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/comment-composer.tsx',
        type: 'registry:component',
      },
    ],
    name: 'comment',
    description:
      'Rich comment cards, forms, and styling for package-owned thread records and mapped editor ranges.',
    meta: {
      docs: [{ route: '/docs/comment' }],
      examples: ['comment-demo'],
    },
    title: 'Comment Threads',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/comment-static.ts',
        type: 'registry:component',
      },
    ],
    name: 'comment-static',
    meta: {
      docs: [{ route: '/docs/comment' }],
      examples: ['comment-demo'],
    },
    description:
      'Decoration attributes for static comment ranges and overlaps.',
    title: 'Static Comment Styling',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/discussion.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/discussion-panel-model.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/discussion-popover.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/discussion-shared.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/discussion-store.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/discussion-suggestion-card.tsx',
        type: 'registry:component',
      },
    ],
    name: 'discussion',
    description:
      "A Floating Discussion surface that combines each block's comment threads and authored-change reviews.",
    meta: {
      docs: [{ route: '/docs/discussion' }],
      examples: ['discussion-demo'],
    },
    registryDependencies: ['@plate/suggestion'],
    title: 'Discussion',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/floating-discussion-layout.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/floating-discussion.tsx',
        type: 'registry:component',
      },
    ],
    name: 'floating-discussion',
    description:
      'A right-margin column of comment and suggestion cards that stacks without overlap and falls back to the discussion popover on narrow screens.',
    meta: {
      docs: [{ route: '/docs/discussion' }],
    },
    title: 'Floating Discussion',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/document-starter-pills.tsx',
        type: 'registry:component',
      },
    ],
    name: 'document-starter-pills',
    description:
      'Starter chips for a blank document that hide on the first typed character and come back when the document is blank again.',
    title: 'Document Starter Pills',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/copilot.tsx',
        type: 'registry:component',
      },
    ],
    name: 'copilot',
    type: 'registry:component',
    description:
      'A text suggestion system that displays AI-generated content after the cursor.',
    title: 'Copilot',
    meta: {
      docs: [
        {
          route: '/docs/copilot',
        },
      ],
      examples: ['copilot-demo'],
      //       1. Hover card: a new style of hover card that is more user-friendly. You can **hover** over the ghost text to see the hover card.
      // 2. Marks: support for marks like bold, italic, underline, etc.This means you can see bold text and **links** in the ghost text
      // 3. Backend: complete backend setup.
    },
  },
  {
    files: [
      {
        path: 'components/editor/find.tsx',
        type: 'registry:component',
      },
    ],
    name: 'find',
    registryDependencies: ['@plate/editor'],
    type: 'registry:component',
    description: 'A search bar over the editor’s current text matches.',
    title: 'Find',
    meta: {
      docs: [{ route: '/docs/find' }],
      examples: ['find-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/lint.tsx',
        type: 'registry:component',
      },
    ],
    name: 'lint',
    type: 'registry:component',
    description:
      'Lint rules with severity underlines, a caret popover with fixes, and F8 to move between findings.',
    title: 'Lint',
    meta: {
      docs: [{ route: '/docs/lint' }],
      examples: ['guardrails-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/guardrails.tsx',
        type: 'registry:component',
      },
    ],
    name: 'guardrails',
    type: 'registry:component',
    description:
      'Evasion-resistant terminology, banned-claim, and DLP guardrails over platejs/diagnostics with DiagnosticStore, resilient anchors, lazy quick-fixes, AI draft preview gating, and a live compliance panel.',
    title: 'Compliance Guardrails',
    meta: {
      docs: [{ route: '/docs/lint' }],
      examples: ['guardrails-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/gitsync.tsx',
        type: 'registry:component',
      },
    ],
    name: 'gitsync',
    type: 'registry:component',
    description:
      'Diff-minimal Markdown and MDX source-span patcher, frontmatter editor, and pre-PR diff and link/secret checks over Plate.',
    title: 'Git/MDX Sync',
    meta: {
      docs: [{ route: '/docs/markdown' }],
      examples: ['gitsync-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/date.tsx',
        type: 'registry:component',
      },
    ],
    name: 'date',
    type: 'registry:component',
    description: 'A date field component with calendar picker.',
    title: 'Date',
    meta: {
      docs: [{ route: '/docs/date' }],
      examples: ['date-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/field.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/word-field-format.ts',
        type: 'registry:lib',
      },
    ],
    name: 'field',
    registryDependencies: ['@plate/field-toolbar-button'],
    type: 'registry:component',
    description:
      'A form field chip that one role fills, with a settings popover for its kind, options, counts and condition.',
    title: 'Field',
    meta: {
      docs: [{ route: '/docs/field', title: 'Field' }],
      examples: ['field-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/dnd.tsx',
        type: 'registry:component',
      },
    ],
    name: 'dnd',
    type: 'registry:component',
    description: 'Block drag handles and drop indicators.',
    title: 'Drag and Drop',
    meta: {
      docs: [{ route: '/docs/dnd', title: 'Drag & Drop' }],
      examples: ['dnd-demo', 'dnd-multi-editor-demo'],
      usage: [`createEditor({ plugins: DndKit })`],
      // Click the plus button next to the drag button to insert blocks
    },
  },
  {
    files: [
      {
        path: 'components/editor/docx.tsx',
        type: 'registry:component',
      },
    ],
    name: 'docx',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/docx-source.tsx',
        type: 'registry:component',
      },
    ],
    name: 'docx-source',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/docx-export.tsx',
        type: 'registry:component',
      },
    ],
    name: 'docx-export',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/plugins.ts',
        type: 'registry:component',
      },
    ],
    name: 'editor-plugins',
    title: 'Editor Plugins',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/emoji.tsx',
        type: 'registry:component',
      },
    ],
    name: 'emoji',
    type: 'registry:component',
    description: 'A popup for emoji search and insertion.',
    title: 'Emoji',
    meta: {
      docs: [{ route: '/docs/emoji' }],
      examples: ['emoji-demo'],
    },
  },
  {
    dependencies: [],
    files: [
      {
        path: 'components/editor/exit-break.tsx',
        type: 'registry:component',
      },
    ],
    name: 'exit-break',
    type: 'registry:component',
  },
  {
    dependencies: [],
    files: [
      {
        path: 'components/editor/fixed-toolbar.tsx',
        type: 'registry:component',
      },
    ],
    name: 'fixed-toolbar',
    meta: {
      examples: ['basic-nodes-demo'],
    },
    title: 'Fixed Toolbar',
    type: 'registry:component',
    description:
      'A sticky top toolbar container with horizontal scroll controls.',
  },
  {
    dependencies: [],
    files: [
      {
        path: 'components/editor/fixed-toolbar-buttons.tsx',
        type: 'registry:component',
      },
    ],
    name: 'fixed-toolbar-buttons',
    meta: {
      examples: ['basic-nodes-demo'],
    },
    title: 'Fixed Toolbar Buttons',
    type: 'registry:component',
    description: 'Default formatting buttons and kit for the fixed toolbar.',
  },
  {
    files: [
      {
        path: 'components/editor/floating-toolbar.tsx',
        type: 'registry:component',
      },
    ],
    name: 'floating-toolbar',
    meta: {},
    title: 'Floating Toolbar',
    type: 'registry:component',
    description:
      'A selection-anchored floating toolbar container that docks above touch keyboards.',
  },
  {
    files: [
      {
        path: 'components/editor/floating-toolbar-buttons.tsx',
        type: 'registry:component',
      },
    ],
    name: 'floating-toolbar-buttons',
    meta: {},
    title: 'Floating Toolbar Buttons',
    type: 'registry:component',
    description: 'Default formatting buttons and kit for the floating toolbar.',
  },
  {
    files: [
      {
        path: 'components/editor/footnote.tsx',
        type: 'registry:component',
      },
    ],
    name: 'footnote',
    type: 'registry:component',
    description:
      'Inline footnote references, definitions, and a reference picker.',
    title: 'Footnote',
    meta: {
      docs: [{ route: '/docs/footnote' }],
      examples: ['footnote-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/font.tsx',
        type: 'registry:component',
      },
    ],
    name: 'font',
    registryDependencies: [
      '@plate/font-family-toolbar-button',
      '@plate/font-size-toolbar-button',
      '@plate/font-color-toolbar-button',
    ],
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/indent.tsx',
        type: 'registry:component',
      },
    ],
    name: 'indent',
    registryDependencies: ['@plate/indent-toolbar-button'],
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/line-height.tsx',
        type: 'registry:component',
      },
    ],
    name: 'line-height',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/lock.tsx',
        type: 'registry:component',
      },
    ],
    name: 'lock',
    type: 'registry:component',
    description:
      'Per-block locking that keeps chosen blocks selectable and copyable but not editable.',
    title: 'Lock',
    meta: {
      docs: [{ route: '/docs/lock', title: 'Block Lock' }],
      examples: ['lock-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/formatting.tsx',
        type: 'registry:component',
      },
    ],
    name: 'formatting',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/format-painter.tsx',
        type: 'registry:component',
      },
    ],
    name: 'format-painter',
    type: 'registry:component',
  },
  {
    description:
      'A view-only toggle that displays spaces, non-breaking spaces, tabs, soft line breaks, paragraph endings, and manual breaks over editor decorations.',
    files: [
      {
        path: 'components/editor/non-printing.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      examples: ['non-printing-demo'],
    },
    name: 'non-printing',
    title: 'Non-Printing Characters',
    type: 'registry:component',
  },
  {
    description:
      'Live Markdown editing over plain text: syntax appears at the cursor, tasks toggle on click, and Live, Source, and Read modes switch per view.',
    files: [
      {
        path: 'components/editor/live-markdown.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/live-markdown' }],
      examples: ['live-markdown-demo'],
    },
    name: 'live-markdown',
    title: 'Live Markdown',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/link.tsx',
        type: 'registry:component',
      },
    ],
    name: 'link',
    meta: {
      docs: [{ route: '/docs/link' }],
      examples: ['link-demo'],
    },
    registryDependencies: ['@plate/link-toolbar-button'],
    title: 'Link',
    type: 'registry:component',
    description: 'A component for rendering hyperlinks with hover states.',
  },
  {
    files: [
      {
        path: 'components/editor/list.tsx',
        type: 'registry:component',
      },
    ],
    name: 'list',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/markdown.tsx',
        type: 'registry:component',
      },
    ],
    name: 'markdown',
    type: 'registry:component',
  },
  {
    dependencies: ['katex@0.19.1'],
    files: [
      {
        path: 'components/editor/math.tsx',
        type: 'registry:component',
      },
    ],
    name: 'math',
    registryDependencies: ['@plate/equation-toolbar-button'],
    type: 'registry:component',
    description:
      'Displays a LaTeX equation element with an editable popover for inputting and rendering mathematical expressions.',
    title: 'Math',
    meta: {
      docs: [
        {
          route: '/docs/equation',
          title: 'Equation',
        },
      ],
      examples: ['equation-demo'],
    },
  },
  {
    description: 'Completed image, video, audio, file and embed nodes.',
    files: [
      {
        path: 'components/editor/media.tsx',
        type: 'registry:component',
      },
    ],
    name: 'media',
    type: 'registry:component',
    title: 'Media',
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
  },
  {
    dependencies: ['files-sdk@3.2.0', 'use-file-picker@2.1.2'],
    description:
      'Upload draft slots, progress, retry, cancellation, and copied Files SDK handler.',
    files: [
      {
        path: 'components/editor/upload.tsx',
        type: 'registry:component',
      },
    ],
    name: 'upload',
    type: 'registry:component',
    title: 'Upload',
    meta: { docs: [{ route: '/docs/upload' }], examples: ['media-demo'] },
  },
  {
    description: 'Browser-local uploads for demos and disposable editors.',
    files: [
      {
        path: 'components/editor/upload/browser.ts',
        type: 'registry:component',
      },
    ],
    name: 'upload-browser',
    registryDependencies: ['@plate/upload'],
    type: 'registry:component',
    title: 'Browser Upload',
    meta: { docs: [{ route: '/docs/upload' }], examples: ['upload-demo'] },
  },
  {
    files: [
      {
        path: 'components/editor/mention.tsx',
        type: 'registry:component',
      },
    ],
    name: 'mention',
    type: 'registry:component',
    description:
      'A mention element with customizable prefix and label, powered by a combobox.',
    title: 'Mention',
    meta: {
      docs: [{ route: '/docs/mention' }],
      examples: ['mention-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/pins.tsx',
        type: 'registry:component',
      },
    ],
    name: 'pins',
    type: 'registry:component',
    description:
      'Out-of-band reading highlights, saved inline quotes, agent citation pins, and ?pin=<id> deep-link jump with inline arrival flash.',
    title: 'Pins',
    meta: {
      docs: [
        { route: '/docs/navigation-feedback', title: 'Navigation Feedback' },
      ],
      examples: ['pins-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/reference.tsx',
        type: 'registry:component',
      },
    ],
    name: 'reference',
    type: 'registry:component',
    description:
      'Rename-safe bidirectional wikilinks, hover transclusion cards, version-pinned citation drift badges, and a Backlinks panel.',
    title: 'Reference',
    meta: {
      docs: [{ route: '/docs/reference' }],
      examples: ['reference-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/slash.tsx',
        type: 'registry:component',
      },
    ],
    name: 'slash',
    type: 'registry:component',
    description: 'A command input component for inserting various elements.',
    title: 'Slash Command',
    meta: {
      docs: [{ route: '/docs/slash-command', title: 'Slash' }],
      examples: [
        'slash-command-demo',
        'slash-command-items-demo',
        'context-chips-demo',
      ],
    },
  },
  {
    files: [
      {
        path: 'components/editor/command-bar.tsx',
        type: 'registry:component',
      },
    ],
    name: 'command-bar',
    type: 'registry:component',
    description:
      'Open a Cmd+K command palette with inline argument forms and context chips.',
    title: 'Command Bar',
    meta: {
      docs: [
        { route: '/docs/slash-command', title: 'Slash' },
        { route: '/docs/prompt-editor', title: 'Prompt Editor' },
      ],
      examples: ['context-chips-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/suggestion.tsx',
        type: 'registry:component',
      },
    ],
    name: 'suggestion',
    type: 'registry:component',
    description:
      'Suggestion mode, semantic authored-change attributes, view-local review state, and hover Accept/Reject/Comment quick actions.',
    title: 'Suggestions',
    meta: {
      docs: [{ route: '/docs/suggestion' }],
      examples: ['discussion-demo', 'suggestion-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/suggestion-review-bar.tsx',
        type: 'registry:component',
      },
    ],
    name: 'suggestion-review-bar',
    type: 'registry:component',
    description:
      'Review pending suggestions by keyboard with accept, reject, and filters.',
    title: 'Suggestion Review Bar',
    meta: {
      docs: [{ route: '/docs/suggestion' }],
      examples: ['suggestion-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/tabbable.tsx',
        type: 'registry:component',
      },
    ],
    name: 'tabbable',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/user-directory.tsx',
        type: 'registry:component',
      },
    ],
    name: 'user-directory',
    type: 'registry:component',
    description:
      'Writable React context for resolving comment and suggestion author profiles.',
    title: 'User Directory',
  },
  {
    files: [
      {
        path: 'components/editor/table.tsx',
        type: 'registry:component',
      },
    ],
    name: 'table',
    type: 'registry:component',
    description:
      'A table component with floating toolbar and border customization.',
    title: 'Table',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['table-demo', 'records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/records-workbook.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/records.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/records-query.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/records-dataviz.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/records-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'records',
    type: 'registry:component',
    description:
      'Build ledger tables with exact-decimal formulas and cross-sheet refs.',
    title: 'Records & Ledger',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/records-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'records-static',
    type: 'registry:component',
    description:
      'Static server renderers for calculated ledger tables with cross-sheet formulas, relational workspace tables, and workspace frontmatter query blocks.',
    title: 'Records & Ledger Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-portal.tsx',
        type: 'registry:component',
      },
    ],
    name: 'records-portal',
    type: 'registry:component',
    description:
      'Role-scoped database portals over a relational workspace: View as persona switching, row owner scoping, column and cell access rules, approval actions, conditional intake forms, and a wire payload inspector.',
    title: 'Database Portals',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-portal-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'records-portal-static',
    type: 'registry:component',
    description:
      'Static server renderer that previews what one person sees through a database portal, with schema lock state.',
    title: 'Database Portals Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/row-automations-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/row-automations.tsx',
        type: 'registry:component',
      },
    ],
    name: 'row-automations',
    type: 'registry:component',
    description:
      'Row action buttons with DisableIf guards, status-change and field-change triggers, UTC Vixie cron schedules, atomic approve-and-lock transitions, and scoped external Update Request drawers bound to live Plate tables.',
    title: 'Row Automations',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/row-automations-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'row-automations-static',
    type: 'registry:component',
    description:
      'Static server renderer for row automation tables, button definitions, cron schedules, and recent run logs.',
    title: 'Row Automations Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-tableio-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/records-tableio.tsx',
        type: 'registry:component',
      },
    ],
    name: 'records-tableio',
    type: 'registry:component',
    description:
      'Schema-mapped CSV, XLSX, and Airtable table importer with column inference, primary-key Merge with CSV dry-run diffs, and multi-sheet styled XLSX workbook export.',
    title: 'Table Import & Styled XLSX Export',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-tableio-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'records-tableio-static',
    type: 'registry:component',
    description:
      'Static server renderer for Table I/O merge diff reports with summary pills and cell before-and-after previews.',
    title: 'Table Import & Export Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-autofill-views-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/records-autofill-views-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/records-autofill-views.tsx',
        type: 'registry:component',
      },
    ],
    name: 'records-autofill-views',
    type: 'registry:component',
    description:
      'Reactive BYOK AI Autofill columns (Summarize, Translate, Extract, Classify, Custom prompt), multi-source Linked Views across pages, 12-column Dashboard multi-widget layouts, Feed and Map (Place) views, Conditional color rules, and monotonic auto-increment ID columns.',
    title: 'AI Autofill & Linked Views',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/records-autofill-views-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/records-autofill-views-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'records-autofill-views-static',
    type: 'registry:component',
    description:
      'Zero-JS static server renderer for multi-source Linked Views, Dashboard multi-widget layouts, Feed streams, and inline SVG Map views.',
    title: 'AI Autofill & Linked Views Static',
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['records-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/agent-canvas-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/agent-canvas.tsx',
        type: 'registry:component',
      },
    ],
    name: 'agent-canvas',
    type: 'registry:component',
    description:
      'A chat thread beside a multimodal canvas: Ink steer marks on replies and UI captures, a docked board with Pip, Milo and Sera fairies that cite clusters into chat, and streamed Markdown tables upgraded to live exact-decimal Ledger, Timeline, Chart and Pivot views.',
    title: 'Agent Canvas',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/agent-canvas-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'agent-canvas-static',
    registryDependencies: ['@plate/records-static'],
    type: 'registry:component',
    description:
      'Static server renderers for Agent Canvas threads, Ink steer marks, and chat tables with exact-decimal totals and a spend chart.',
    title: 'Agent Canvas Static',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/agent-artifact-workspace-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/agent-artifact-workspace.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/agent-chat-thread.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/agent-workspace-chat-pane.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/agent-workspace-io.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/agent-workspace-shell.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/agent-workspace-types.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/artifact-chrome-menus.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/artifact-doc-pane.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/artifact-workspace-store.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/artifact-hydration.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/artifact-turn-controller.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/export-document-shell.ts',
        type: 'registry:component',
      },
    ],
    name: 'agent-artifact-workspace',
    type: 'registry:component',
    description:
      'Reusable split-screen or inline live Plate artifact workspace beside chat (Doc, Plan, Code) with word-level streamed tracked diffs, SuggestionReviewBar, DocumentDiff turn review, block review comment chips, permission tiers, per-turn rewind checkpoints, inline version pills with read-only preview and compare, a zero-token Design inspector, and Share & Remix snapshots.',
    title: 'Agent Artifact Workspace',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/agent-artifact-workspace-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'agent-artifact-workspace-static',
    type: 'registry:component',
    description:
      'Static server renderer for Agent Artifact Workspace documents, plans, code snapshots, permission badges, and review comments.',
    title: 'Agent Artifact Workspace Static',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/artifact-sandbox-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/artifact-sandbox.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-sandbox',
    type: 'registry:component',
    description:
      'Sandboxed HTML/React/SVG and SEP-1865 MCP Apps ui:// artifact preview pane with Preview/Code/Diff tabs reusing DocumentDiff, desktop/mobile and light/dark HostContext sync, inline/fullscreen/pip modes, strict opaque srcdoc or cross-origin double-iframe proxy isolation, and live CSP Shield.',
    title: 'Artifact Sandbox Pane',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['mcp-app-artifact-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/artifact-sandbox-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-sandbox-static',
    type: 'registry:component',
    description:
      'Server-safe static snapshot renderer for Artifact Sandbox Pane HTML/SVG and MCP Apps ui:// source previews with compiled CSP summaries.',
    title: 'Artifact Sandbox Pane Static',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['mcp-app-artifact-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/artifact-ux.tsx',
        type: 'registry:component',
      },
    ],
    name: 'artifact-ux',
    type: 'registry:component',
    description:
      'Artifact review UI: a zero-token design inspector over closed tokens with one-step undo and inline v1 · v2 ★ · v3 version pills with bookmarks and read-only preview.',
    title: 'Artifact UX',
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['agent-starter-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/playbook-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/playbook.tsx',
        type: 'registry:component',
      },
    ],
    name: 'playbook',
    type: 'registry:component',
    description:
      'Versioned clause playbooks: clause containers, red-flag review against preferred and fallback positions, and tracked fallback swaps.',
    title: 'Clause Playbook',
    meta: {
      docs: [{ route: '/docs/lock' }],
      examples: ['playbook-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/playbook-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/playbook-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'playbook-static',
    type: 'registry:component',
    description: 'Static server renderer for playbook clause containers.',
    title: 'Clause Playbook Static',
    meta: {
      docs: [{ route: '/docs/lock' }],
      examples: ['playbook-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/toc.tsx',
        type: 'registry:component',
      },
    ],
    name: 'toc',
    type: 'registry:component',
    description:
      'A table of contents component with links to document headings.',
    title: 'Table of Contents',
    meta: {
      docs: [{ route: '/docs/toc' }],
      examples: ['toc-demo'],
      // - Responsive design that adapts to different screen sizes
      // - Dynamic highlighting of the corresponding thumbnail on the right side based on the current section
      // - Hover thumbnail to see the preview of the section with smooth animation
      // - Elegant transition effects when navigating between sections
      // - Animated highlighting of the current section in the sidebar
    },
  },
  {
    files: [
      {
        path: 'components/editor/details.tsx',
        type: 'registry:component',
      },
    ],
    name: 'details',
    registryDependencies: ['@plate/details-toolbar-button'],
    type: 'registry:component',
    description: 'A semantic disclosure block with an editable summary.',
    title: 'Details',
    meta: {
      docs: [{ route: '/docs/details' }],
      examples: ['details-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/template-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/template.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/template-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'template',
    type: 'registry:component',
    description:
      'Locked contract templates with typed variables, conditional if/else clauses, repeating table rows, schema-derived intake forms, signature capture, and isolated batch mail-merge.',
    title: 'Locked Templates & Intake',
    meta: {
      docs: [{ route: '/docs/field', title: 'Field' }],
      examples: ['template-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/document-tabs-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/document-tabs.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/document-tabs-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'document-tabs',
    type: 'registry:component',
    description:
      'Three-level nested document tabs and subtabs with per-tab URLs, collapsible heading outlines, independent Pageless or Paged layouts, and scoped Markdown/HTML exports.',
    title: 'Document Tabs & Subtabs',
    meta: {
      docs: [
        { route: '/docs/toc', title: 'Table of Contents' },
        { route: '/docs/pagination', title: 'Pagination' },
      ],
      examples: ['document-tabs-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/emailpress-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/emailpress.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/emailpress-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'emailpress',
    type: 'registry:component',
    description:
      'Dual-target newsletter and Bento card publisher compiling Plate documents into canonical web HTML and Outlook/Gmail/dark-mode-safe table HTML email with subscriber-tier paywall gating.',
    title: 'Newsletter & Email Dual-Publisher',
    meta: {
      docs: [{ route: '/docs/serializing', title: 'Import & Export' }],
      examples: ['emailpress-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/synced-block-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/synced-block.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/synced-block-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'synced-block',
    type: 'registry:component',
    description:
      'Two-way synced block portals, Loop-style voting tables with quorum tracking, and live status trackers over shared content roots.',
    title: 'Synced Blocks & Loop Components',
    meta: {
      docs: [{ route: '/docs/roots', title: 'Roots' }],
      examples: ['synced-block-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/citation-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/citation.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/citation-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'citation',
    registryDependencies: ['@plate/footnote', '@plate/reference'],
    type: 'registry:component',
    description:
      'Tufte margin sidenotes, auto-numbered @fig/@tbl/@eq/@sec cross-references, BibTeX/CSL bibliographies (APA, Chicago, IEEE, Bluebook), and deterministic span-cited diligence verification.',
    title: 'Citations & Sidenotes',
    meta: {
      docs: [{ route: '/docs/footnote', title: 'Footnote' }],
      examples: ['citations-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/citation-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/citation-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'citation-static',
    type: 'registry:component',
    description:
      'Server-safe static renderer for cross-references and BibTeX/CSL citations.',
    title: 'Citations Static',
    meta: {
      docs: [{ route: '/docs/footnote', title: 'Footnote' }],
      examples: ['citations-demo'],
    },
  },
  {
    files: [
      {
        path: 'components/editor/smart-chip-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/smart-chip.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/smart-chip-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'smart-chip',
    registryDependencies: ['@plate/link'],
    type: 'registry:component',
    description:
      'Live inline smart chips for GitHub PRs, Linear issues, and HubSpot CRM records with viewer-scoped out-of-band field visibility and zero CRDT metadata leakage.',
    title: 'Smart Chips',
    meta: {
      docs: [{ route: '/docs/link', title: 'Link' }],
      examples: ['smart-chip-demo'],
    },
  },
  {
    description:
      'Multi-doc agent WorkspaceBranch review inbox with live MultiBuffer excerpts, cross-doc workspace undo/redo, collapsible folder tree, write-set fences, DocumentDiff viewer, revision-pinned selective cohort merge, locked-clause-safe atomic workspace find/replace, and cross-doc comment triage.',
    files: [
      {
        path: 'components/editor/workspace-branch-inbox-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-branch-inbox.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/diff', title: 'Diff' }],
      examples: ['branch-review-inbox-demo'],
    },
    name: 'workspace-branch-inbox',
    title: 'Workspace Branch Inbox',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS server renderer for WorkspaceBranch review inbox folder trees, write-set policy badges, and open cross-doc review comments.',
    files: [
      {
        path: 'components/editor/workspace-branch-inbox-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/diff', title: 'Diff' }],
      examples: ['branch-review-inbox-demo'],
    },
    name: 'workspace-branch-inbox-static',
    title: 'Workspace Branch Inbox Static',
    type: 'registry:component',
  },
  {
    description:
      'Granola-style meeting notes: Enhance expands bold shorthand into tracked proposals with clickable transcript citations and vault links, push-to-talk or typed spoken edits, and a diarized transcript drawer.',
    files: [
      {
        path: 'components/editor/meeting-notes-workspace-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/meeting-notes-workspace.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
    },
    name: 'meeting-notes-workspace',
    title: 'Meeting Notes Workspace',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS server renderer for meeting notes with transcript citation links that jump to and highlight the cited turn.',
    files: [
      {
        path: 'components/editor/meeting-notes-workspace-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
    },
    name: 'meeting-notes-workspace-static',
    title: 'Meeting Notes Workspace Static',
    type: 'registry:component',
  },
  {
    description:
      'Docked workspace AI drawer with a rich prompt editor (@ pages and blocks, / commands, $ skills, queued and steered follow-ups), streaming Markdown replies with numbered inline citations that jump to the cited block, Research, Slides, Spreadsheets and Visualize modes with deck preview and diagram insert, an MCP Connections manager, editor read and edit-proposal cards, a model picker, a + menu for files, web search and skills, Always ask / Review for me / Auto approval modes clamped by page grants, memory, skills and scheduled-task views, conversation branches, a Search-or-Ask modal, and Share-modal agent access settings.',
    files: [
      {
        path: 'components/editor/workspace-ai-drawer-model.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-formatting.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-session.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-controls.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-edit-cards.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-reply-markdown.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-reply.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-connections-panel.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-panels.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-edits.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-turn-runner.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-threads.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-editor-actions.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-drawer-controller.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-header.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-tools-views.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-composer-tools.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-composer.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-ai-drawer.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
      examples: ['agent-starter-demo'],
    },
    name: 'workspace-ai-drawer',
    title: 'Workspace AI Drawer',
    type: 'registry:component',
  },
  {
    description:
      'Optional extension slots connecting agent-memory (MemoryPanel, ThreadBranchTree) and agent-automations (SkillPluginStudio, ScheduledTasksPanel) into WorkspaceAiDrawer.',
    files: [
      {
        path: 'components/editor/workspace-ai-extensions.tsx',
        type: 'registry:component',
      },
    ],
    name: 'workspace-ai-extensions',
    title: 'Workspace AI Extensions',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS server snapshot of the workspace AI companion: active page, approval mode, linked instructions and skills, scheduled task cadence, and the page agent access policy.',
    files: [
      {
        path: 'components/editor/workspace-ai-drawer-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
      examples: ['agent-starter-demo'],
    },
    name: 'workspace-ai-drawer-static',
    title: 'Workspace AI Drawer Static',
    type: 'registry:component',
  },
  {
    description:
      'In-page tabs: each reader picks a tab without editing the page, Find opens the tab that holds a match, tabs cap at 12, and removing the last tab keeps its content.',
    files: [
      {
        path: 'components/editor/inline-tabs.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/details', title: 'Details' }],
      examples: ['inline-tabs-ai-block-demo'],
    },
    name: 'inline-tabs',
    title: 'Inline Tabs',
    type: 'registry:component',
  },
  {
    description:
      'Server plugin and zero-JS renderer for inline tabs: every tab stacks under its title, with symmetric HTML and Markdown codecs.',
    files: [
      {
        path: 'components/editor/inline-tabs-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/inline-tabs-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/details', title: 'Details' }],
      examples: ['inline-tabs-ai-block-demo'],
    },
    name: 'inline-tabs-static',
    title: 'Inline Tabs Static',
    type: 'registry:component',
  },
  {
    description:
      'Horizontal and vertical page rulers subscribing to usePageLayout(): drag or key page margins, paragraph indents (coupled left + first-line, independent first-line, and right), and left/center/right tab stops, with live guide lines, in/cm snap units, and single-step undo.',
    files: [
      {
        path: 'components/editor/page-ruler-math.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/page-ruler.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      examples: ['pagination-demo'],
    },
    name: 'page-ruler',
    title: 'Page Ruler',
    type: 'registry:component',
  },
  {
    description:
      'Word-grade page chrome: editable first-page, odd/even and per-section headers and footers, section breaks with landscape pages and legal line numbers, auto-numbered captions, live cross-references, a list of figures and tables, watermarks, and Pageless width presets.',
    files: [
      {
        path: 'components/editor/page-chrome.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      examples: ['pagination-demo'],
    },
    name: 'page-chrome',
    title: 'Page Chrome',
    type: 'registry:component',
  },
  {
    description:
      'Page setup dialog for paged and pageless documents: paper size, orientation, margins, page color, pageless width, headers and footers, page numbers, watermark, and line numbers.',
    files: [
      {
        path: 'components/editor/page-setup-dialog.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      examples: ['pagination-demo'],
    },
    name: 'page-setup-dialog',
    title: 'Page Setup Dialog',
    type: 'registry:component',
  },
  {
    description:
      'Server plugins and zero-JS renderers for page chrome: section breaks, page-flow controls, bookmarks, captions, cross-references and lists of captions, with HTML, Markdown and native Word (SEQ, REF, TOC) codecs, plus repeating table headers in print.',
    files: [
      {
        path: 'components/editor/page-chrome-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/page-chrome-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/pagination', title: 'Pagination' }],
      examples: ['pagination-demo'],
    },
    name: 'page-chrome-static',
    title: 'Page Chrome Static',
    type: 'registry:component',
  },
  {
    description:
      'Document audio player (Listen to this tab, Audio Summary, and 2-Speaker Overview with view-local paragraph highlighting and CloudSafe local-only speech), inline AudioButton pills, and continuous SpeculativeLane VoiceTypingBar dictation with voice formatting commands.',
    files: [
      {
        path: 'components/editor/doc-audio.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media', title: 'Media' }],
      examples: ['doc-audio-demo'],
    },
    name: 'doc-audio',
    title: 'Document Audio & Voice',
    type: 'registry:component',
  },
  {
    description:
      'Server plugins and zero-JS static renderer for intent-only inline AudioButton elements and view-local DocAudioPlugin decoration wiring.',
    files: [
      {
        path: 'components/editor/doc-audio-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/doc-audio-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media', title: 'Media' }],
      examples: ['doc-audio-demo'],
    },
    name: 'doc-audio-static',
    title: 'Document Audio Static',
    type: 'registry:component',
  },
  {
    description:
      'Project workspace shell with scoped instructions and pinned files, inspectable MemoryPanel and MemoryPanelSheet with provenance citations, Edit/Pin/Forget, pending-review confirmation, memory import, Incognito zero-persistence toggle, and ThreadBranchTree synced with artifact checkpoints.',
    files: [
      {
        path: 'components/editor/agent-memory.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/agent-memory', title: 'Agent Memory' }],
      examples: ['agent-skills-tasks-demo'],
    },
    name: 'agent-memory',
    title: 'Agent Projects & Memory',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS React Server Component summary rendering Project instructions, pinned files, active memories with provenance citations, and thread branch lineage.',
    files: [
      {
        path: 'components/editor/agent-memory-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/agent-memory', title: 'Agent Memory' }],
      examples: ['agent-skills-tasks-demo'],
    },
    name: 'agent-memory-static',
    title: 'Agent Memory Static',
    type: 'registry:component',
  },
  {
    description:
      'Skill & Plugin Studio (<SkillPluginStudio> compiling skills to PromptSkill with drift badges and 3 canonical OAuth/MCP connectors), recurring <ScheduledTasksPanel> writing tracked AuthoredPlugin diffs into artifacts, and <ToolApprovalCard> with Manual/Auto/Always Ask governance and secret-scrubbed argument diffs.',
    files: [
      {
        path: 'components/editor/agent-automations.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/agent-automations', title: 'Agent Automations' }],
      examples: ['agent-skills-tasks-demo'],
    },
    name: 'agent-automations',
    title: 'Agent Skills, Tasks & Tool Approvals',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS React Server Component summary (<AgentAutomationsSummaryStatic>) and shared neutral badges/formatters for skills, connectors, scheduled tasks, and Org Managed Policy locks.',
    files: [
      {
        path: 'components/editor/agent-automations-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/agent-automations', title: 'Agent Automations' }],
      examples: ['agent-skills-tasks-demo'],
    },
    name: 'agent-automations-static',
    title: 'Agent Automations Static',
    type: 'registry:component',
  },
  {
    description:
      'Deep Research planner and citation workspace: editable <ResearchPlanCard> with plan digest pinning, clamped <ResearchBudgetDial> (Quick/Standard/Deep/Persistent), live collapsible <ResearchProgressRail> bridging <AgentTraceDrawer />, and clickable IEEE [1] verified web and workspace citation pills over CitationKit.',
    files: [
      {
        path: 'components/editor/deep-research.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/deep-research', title: 'Deep Research' }],
      examples: ['deep-research-demo'],
    },
    name: 'deep-research',
    title: 'Deep Research Workspace',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS React Server Component summary (<DeepResearchSummaryStatic>) and neutral source/verification badges for approved research plans, effort budgets, and verified source ledgers.',
    files: [
      {
        path: 'components/editor/deep-research-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/deep-research', title: 'Deep Research' }],
      examples: ['deep-research-demo'],
    },
    name: 'deep-research-static',
    title: 'Deep Research Static',
    type: 'registry:component',
  },
  {
    description:
      'A persistent AI block: a prompt and context scope whose body refreshes as a tracked suggestion you accept or reject, with CloudSafe pages locked.',
    files: [
      {
        path: 'components/editor/ai-block.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/ai-block-prompt-form.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
      examples: ['inline-tabs-ai-block-demo'],
    },
    name: 'ai-block',
    title: 'AI Block',
    type: 'registry:component',
  },
  {
    description:
      'Server plugin and zero-JS renderer for AI blocks: prompt, scope and the last accepted body, with forged approval fields dropped on import.',
    files: [
      {
        path: 'components/editor/ai-block-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/ai-block-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
      examples: ['inline-tabs-ai-block-demo'],
    },
    name: 'ai-block-static',
    title: 'AI Block Static',
    type: 'registry:component',
  },
  {
    description:
      'Web bookmark block: paste a link to get a preview card with title, description, image and site icon, plus open, copy, edit and delete actions. Metadata loading is injected through WebBookmarkProvider.',
    files: [
      {
        path: 'components/editor/web-bookmark.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media', title: 'Media' }],
    },
    name: 'web-bookmark',
    title: 'Web Bookmark',
    type: 'registry:component',
  },
  {
    description:
      'Server plugin and zero-JS renderer for web bookmarks: http(s)-only URLs, bounded metadata, and symmetric HTML, Markdown, DOCX and plain-text codecs.',
    files: [
      {
        path: 'components/editor/web-bookmark-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/web-bookmark-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media', title: 'Media' }],
    },
    name: 'web-bookmark-static',
    title: 'Web Bookmark Static',
    type: 'registry:component',
  },
  {
    description:
      'Breadcrumb block: shows the page path with clickable ancestors. The trail and navigation come from BreadcrumbBlockProvider or plugin state, never from the document.',
    files: [
      {
        path: 'components/editor/breadcrumb.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/toc', title: 'Table of Contents' }],
    },
    name: 'breadcrumb-block',
    title: 'Breadcrumb Block',
    type: 'registry:component',
  },
  {
    description:
      'Server plugin and zero-JS renderer for breadcrumb blocks, with HTML, Markdown and plain-text codecs.',
    files: [
      {
        path: 'components/editor/breadcrumb-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/breadcrumb-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/toc', title: 'Table of Contents' }],
    },
    name: 'breadcrumb-block-static',
    title: 'Breadcrumb Block Static',
    type: 'registry:component',
  },
  {
    description:
      'Page header actions: Copy page as Markdown and Use with AI (ChatGPT, Claude, Copy Markdown for AI), turned off with a shield badge on CloudSafe-private or secret-bearing pages.',
    files: [
      {
        path: 'components/editor/page-ai-menu.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/page-ai-menu-model.ts',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/markdown', title: 'Markdown' }],
      examples: ['inline-tabs-ai-block-demo'],
    },
    name: 'page-ai-menu',
    title: 'Page AI Menu',
    type: 'registry:component',
  },
  {
    description:
      'Role-scoped document sharing dialog, @assignee comment tasks panel, auto-grouped Named Version History panel, and Two-Doc Compare modal with tracked-suggestion insertion.',
    files: [
      {
        path: 'components/editor/doc-share-dialog.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/doc-share', title: 'Document Share & Review' }],
      examples: ['doc-share-demo'],
    },
    name: 'doc-share',
    title: 'Document Share & Review',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS server snapshot of document sharing access: active role, collaborator list, expiring guest links, disableExport policy, open comment tasks, and named version milestones.',
    files: [
      {
        path: 'components/editor/doc-share-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/doc-share', title: 'Document Share & Review' }],
      examples: ['doc-share-demo'],
    },
    name: 'doc-share-static',
    title: 'Document Share Static',
    type: 'registry:component',
  },
  {
    description:
      'Composable #supertags with C3 MRO inherited typed properties, inline property inspector bar, live writable .base Table/Board/Cards view over #9 SQLite JSON1, reactive /= inline formulas, and /button workspace actions.',
    files: [
      {
        path: 'components/editor/supertags-plugin.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/supertags-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/supertags.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/pro/slices/database-block',
          title: 'Workspace Supertags',
        },
      ],
      examples: ['supertags-demo'],
    },
    name: 'supertags',
    title: 'Workspace Supertags',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS server renderer for #supertag pills, /= inline formula chips, /button chips, and static .base table views.',
    files: [
      {
        path: 'components/editor/supertags-plugin.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/supertags-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/pro/slices/database-block',
          title: 'Workspace Supertags',
        },
      ],
      examples: ['supertags-demo'],
    },
    name: 'supertags-static',
    title: 'Workspace Supertags Static',
    type: 'registry:component',
  },
  {
    description:
      'Multi-doc E2EE room toolbar: linked-doc switcher, blind relay inspector, QR and emoji SAS device pairing, instant revocation with a rejected-write check, room-wide key rotation journal, and encrypted .platevault.enc archive export and restore.',
    files: [
      {
        path: 'components/editor/e2ee-room-console.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
      examples: ['local-sync-demo'],
    },
    name: 'e2ee-room-console',
    title: 'E2EE Room Console',
    type: 'registry:component',
  },
  {
    description:
      'Printable 12-word recovery kit with a numbered word grid, QR code, space ID, offline restore command, and a check that the words were written down correctly.',
    files: [
      {
        path: 'components/editor/recovery-kit-sheet.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
      examples: ['local-sync-demo'],
    },
    name: 'recovery-kit-sheet',
    title: 'Recovery Kit Sheet',
    type: 'registry:component',
  },
  {
    description:
      'Server-safe blank recovery kit with 12 numbered boxes to fill in by hand, the space ID, and the offline restore command. Never takes a recovery phrase.',
    files: [
      {
        path: 'components/editor/recovery-kit-sheet-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
      examples: ['local-sync-demo'],
    },
    name: 'recovery-kit-sheet-static',
    title: 'Recovery Kit Sheet Static',
    type: 'registry:component',
  },
  {
    description:
      'Local ZIP/folder workspace migrator for Notion, Obsidian, Logseq, Evernote .enex, Confluence, and .docx into clean .md + Records with rewritten [[wikilinks]], Loss & Fidelity Ledger, and CloudSafe quarantine.',
    files: [
      {
        path: 'components/editor/workspace-migrator-document.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-migrator-review.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-migrator-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/workspace-migrator.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/pro/slices/connectors',
          title: 'Workspace Migrator',
        },
      ],
      examples: ['workspace-migrator-demo'],
    },
    name: 'workspace-migrator',
    title: 'Workspace Migrator',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS server renderer for batch workspace migration summaries, migrated vault document lists, and Loss & Fidelity Ledgers.',
    files: [
      {
        path: 'components/editor/workspace-migrator-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/pro/slices/connectors',
          title: 'Workspace Migrator',
        },
      ],
      examples: ['workspace-migrator-demo'],
    },
    name: 'workspace-migrator-static',
    title: 'Workspace Migrator Static',
    type: 'registry:component',
  },
  {
    description:
      'Inline color-toned status pills bound to org presets or ad-hoc option sets, with a keyboard-accessible option menu and HTML, Markdown, DOCX and plain-text codecs that never forge a preset on paste.',
    files: [
      {
        path: 'components/editor/dropdown-chip-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/dropdown-chip-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/dropdown-chip.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
      examples: ['template-demo'],
    },
    name: 'dropdown-chip',
    title: 'Dropdown Chip',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS server renderer for dropdown status pills with tone and org-preset lock badge.',
    files: [
      {
        path: 'components/editor/dropdown-chip-plugin.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/dropdown-chip-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
      examples: ['template-demo'],
    },
    name: 'dropdown-chip-static',
    title: 'Dropdown Chip Static',
    type: 'registry:component',
  },
  {
    description:
      'Building Blocks picker with save-selection-as-block, @ mention sources for status pills and blocks, and a bottom-bar or side-panel Format AI composer that proposes Match doc format and Match writing style as tracked suggestions.',
    files: [
      {
        path: 'components/editor/format-blocks-static.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/format-blocks.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
      examples: ['template-demo'],
    },
    name: 'format-blocks',
    registryDependencies: ['@plate/dropdown-chip', '@plate/suggestion'],
    title: 'Format Blocks',
    type: 'registry:component',
  },
  {
    description:
      'Zero-JS server summary of a style blueprint, approved org Building Blocks, and dropdown status presets.',
    files: [
      {
        path: 'components/editor/format-blocks-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/format-blocks', title: 'Format Blocks' }],
      examples: ['template-demo'],
    },
    name: 'format-blocks-static',
    registryDependencies: ['@plate/dropdown-chip-static'],
    title: 'Format Blocks Static',
    type: 'registry:component',
  },
];
