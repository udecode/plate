import type { Registry } from 'shadcn/schema';

export const editorComponents: Registry['items'] = [
  {
    dependencies: [],
    description: 'Live editor frame, scroll container, and content components.',
    files: [
      { path: 'components/editor/editor.tsx', type: 'registry:component' },
    ],
    meta: {
      docs: [
        {
          route: '/docs/api/core/plate-components',
          title: 'Node Selection',
        },
      ],
      examples: [
        'editor-default',
        'editor-disabled',
        'editor-full-width',
        'node-selection-demo',
      ],
    },
    name: 'editor',
    title: 'Editor',
    type: 'registry:component',
  },
  {
    dependencies: [],
    description: 'Server-safe static editor component.',
    files: [
      {
        path: 'components/editor/editor-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-static',
    title: 'Static Editor',
    type: 'registry:component',
  },
  {
    description:
      'Document comparison: DocumentDiff renders inline suggestion marks with change navigation, Diff lists filterable change groups, and inlineDiffClassName styles the marks.',
    files: [{ path: 'components/editor/diff.tsx', type: 'registry:component' }],
    meta: {
      examples: ['version-history-demo'],
    },
    name: 'diff',
    title: 'Diff',
    type: 'registry:component',
  },
  {
    description:
      'Three-way merge workspace: MergeView previews merged output, lists conflicts with keep-current, take-incoming, keep-both, and custom controls, and commits directly without suggestions.',
    files: [
      { path: 'components/editor/merge-view.tsx', type: 'registry:component' },
    ],
    meta: {
      examples: ['merge-demo'],
    },
    name: 'merge-view',
    title: 'Merge View',
    type: 'registry:component',
  },
  {
    description: 'A menu for AI-powered content generation and insertion.',
    files: [
      { path: 'components/editor/ai-menu.tsx', type: 'registry:component' },
    ],
    meta: {
      docs: [{ route: '/docs/ai', title: 'AI' }],
      examples: ['ai-demo'],
      label: 'New',
    },
    name: 'ai-menu',
    title: 'AI Menu',
    type: 'registry:component',
  },
  {
    description: 'A toolbar button for accessing AI features.',
    files: [
      {
        path: 'components/editor/ai-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ai', title: 'AI' }],
      examples: ['ai-demo', 'floating-toolbar-demo'],
      label: 'New',
    },
    name: 'ai-toolbar-button',
    title: 'AI Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A dropdown menu for text alignment controls.',
    files: [
      {
        path: 'components/editor/align-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/text-align' }],
      examples: ['align-demo'],
    },
    name: 'align-toolbar-button',
    title: 'Align Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'A dropdown toolbar control to add, rename, copy, remove, and jump to named document bookmarks.',
    files: [
      {
        path: 'components/editor/bookmark-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      label: 'New',
    },
    name: 'bookmark-toolbar-button',
    title: 'Bookmark Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'A dropdown menu that transforms selected text to lowercase, UPPERCASE, or Title Case.',
    files: [
      {
        path: 'components/editor/capitalization-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      label: 'New',
    },
    name: 'capitalization-toolbar-button',
    title: 'Capitalization Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A toolbar button that clears text and block formatting.',
    files: [
      {
        path: 'components/editor/clear-formatting-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/clear-formatting' }],
      examples: ['clear-formatting-demo'],
    },
    name: 'clear-formatting-toolbar-button',
    title: 'Clear Formatting Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'A toolbar button that copies the look of the selection onto the next text you select.',
    files: [
      {
        path: 'components/editor/format-painter-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/format-painter' }],
      examples: ['format-painter-demo'],
    },
    name: 'format-painter-toolbar-button',
    title: 'Format Painter Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'An anchored import popover for Word, Markdown, and HTML with drag-and-drop auto-detection, replace or insert-at-cursor mode, and loss diagnostics.',
    files: [
      {
        path: 'components/editor/import-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/docx', title: 'DOCX' }],
      examples: ['docx-demo', 'export-demo'],
      label: 'New',
    },
    name: 'import-toolbar-button',
    registryDependencies: ['@plate/editor'],
    title: 'Import Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'An anchored export popover for Word, PDF/Print, Markdown, and HTML with clean-copy, suggestion, page layout, and theme controls.',
    files: [
      {
        path: 'components/editor/export-document-shell.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/export-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/examples/export', title: 'Export' }],
      examples: ['export-demo', 'docx-demo'],
      label: 'New',
    },
    name: 'export-toolbar-button',
    registryDependencies: ['@plate/editor'],
    title: 'Export Toolbar Button',
    type: 'registry:component',
  },

  {
    description: 'Inline caption UI for media elements.',
    files: [
      { path: 'components/editor/caption.tsx', type: 'registry:component' },
    ],
    meta: {
      docs: [{ route: '/docs/media', title: 'Media' }],
      examples: [
        'media-demo',
        // 'upload-demo'
      ],
    },
    name: 'caption',
    title: 'Caption',
    type: 'registry:component',
  },
  {
    dependencies: [],
    files: [
      {
        path: 'components/editor/caption-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'caption-static',
    type: 'registry:component',
  },
  {
    description:
      'A color picker toolbar button with text and background color controls.',
    files: [
      {
        path: 'components/editor/font-color-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/font' }],
      examples: ['font-demo'],
    },
    name: 'font-color-toolbar-button',
    title: 'Font Color Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'Toolbar controls for creating comments and discovering every published conversation.',
    files: [
      {
        path: 'components/editor/comment-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/comment' }],
      examples: ['discussion-demo', 'floating-toolbar-demo'],
    },
    name: 'comment-toolbar-button',
    title: 'Comment Toolbar Button',
    type: 'registry:component',
  },
  {
    dependencies: ['fzf@0.5.2'],
    description: 'An editor to select tags.',
    files: [
      {
        path: 'components/editor/select-editor.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/multi-select' }],
      examples: ['select-editor-demo'],
      label: 'New',
    },
    name: 'select-editor',
    title: 'Select Editor',
    type: 'registry:component',
  },
  {
    dependencies: ['frimousse@0.4.0'],
    description: 'A searchable emoji picker with frequent emoji storage.',
    files: [
      {
        path: 'components/editor/emoji-picker.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/emoji' }],
      examples: ['emoji-demo'],
    },
    name: 'emoji-picker',
    title: 'Emoji Picker',
    type: 'registry:component',
  },
  {
    dependencies: [],
    description: 'An emoji picker toolbar button.',
    files: [
      {
        path: 'components/editor/emoji-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/emoji' }],
      examples: ['emoji-demo'],
    },
    name: 'emoji-toolbar-button',
    title: 'Emoji Toolbar Button',
    type: 'registry:component',
  },
  {
    dependencies: [],
    description: 'Toolbar buttons for undo and redo operations.',
    files: [
      {
        path: 'components/editor/history-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/history',
          title: 'History',
        },
      ],
      examples: ['basic-nodes-demo'],
    },
    name: 'history-toolbar-button',
    title: 'History Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'Toolbar controls for bulleted, numbered, and todo lists.',
    files: [
      {
        path: 'components/editor/list-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/list' }],
      examples: ['list-demo'],
    },
    name: 'list-toolbar-button',
    title: 'List Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'Toolbar controls for block indentation.',
    files: [
      {
        path: 'components/editor/indent-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/indent' }],
      examples: ['indent-demo'],
    },
    name: 'indent-toolbar-button',
    title: 'Indent Toolbar Buttons',
    type: 'registry:component',
  },
  {
    description: 'A combobox for inline suggestions.',
    files: [
      {
        path: 'components/editor/inline-combobox.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/rank-options.ts',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/combobox' }],
      examples: ['mention-demo', 'slash-command-demo', 'emoji-demo'],
    },
    name: 'inline-combobox',
    title: 'Inline Combobox',
    type: 'registry:component',
  },
  {
    description:
      'Keyboard-first typed argument form and caret-anchored popover shared by parameterized slash commands, PromptEditor, and CommandBar.',
    files: [
      {
        path: 'components/editor/command-argument-popover.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/command-arguments.ts',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/slash-command' }],
      examples: ['context-chips-demo'],
    },
    name: 'command-argument-popover',
    title: 'Command Argument Popover',
    type: 'registry:component',
  },
  {
    description:
      'A message field for a chat form: multiline input with inline ghost completion, dimmed-delimiter live Markdown styling, expandable @ context chips, # ref pickers, $ skills & pinned Custom Modes, declared {{slot}} Tab-fill, Cmd+S stash, history, Queue & Steer, and parameterized / commands.',
    files: [
      {
        path: 'components/editor/prompt-editor.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-cite.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-message.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-queue.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-markdown-reveal.ts',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
      examples: [
        'prompt-editor-demo',
        'context-chips-demo',
        'element-pick-composer-demo',
        'agent-composer-demo',
      ],
    },
    name: 'prompt-editor',
    title: 'Prompt Editor',
    type: 'registry:component',
  },
  {
    description:
      'Composable Agent Composer chrome for PromptEditor: pinned $ Custom Mode pills, declared {{slot}} strip, Prompt Stash drawer, folded paste attachment strip, voice dictionary cleanup, and Queue & Steer rail.',
    files: [
      {
        path: 'components/editor/prompt-composer-bar.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
      examples: ['agent-composer-demo'],
      label: 'New',
    },
    name: 'agent-composer',
    title: 'Agent Composer',
    type: 'registry:component',
  },
  {
    description:
      'A two-pane agent workspace: thread sidebar with model, access tier and WebMCP controls, a chat column with traces, ask_user questionnaires, Quote to Composer and Queue & Steer, and a live Docs, Board, Ink and Table workbench with revisions and checkpoint rewind.',
    files: [
      {
        path: 'components/editor/agent-starter-questionnaire.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/agent-starter.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
      examples: ['agent-starter-demo'],
      label: 'New',
    },
    name: 'agent-starter',
    title: 'Agent Starter',
    type: 'registry:component',
  },
  {
    dependencies: [],
    description: 'A menu for inserting different types of blocks.',
    files: [
      {
        path: 'components/editor/insert-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      examples: ['basic-nodes-demo'],
    },
    name: 'insert-toolbar-button',
    title: 'Insert Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A menu for controlling text line spacing.',
    files: [
      {
        path: 'components/editor/line-height-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/line-height' }],
      examples: ['line-height-demo'],
    },
    name: 'line-height-toolbar-button',
    title: 'Line Height Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'A popover toolbar control for paragraph borders (top, bottom, left, right, between, width, dash style, color, padding) and full-width paragraph shading.',
    files: [
      {
        path: 'components/editor/paragraph-border-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      label: 'New',
    },
    name: 'paragraph-border-toolbar-button',
    title: 'Paragraph Border Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A toolbar control for link management.',
    files: [
      {
        path: 'components/editor/link-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/link' }],
      examples: ['link-demo'],
    },
    name: 'link-toolbar-button',
    title: 'Link Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A toolbar control for basic text formatting.',
    files: [
      {
        path: 'components/editor/mark-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/basic-marks' }],
      examples: ['basic-marks-demo'],
    },
    name: 'mark-toolbar-button',
    title: 'Mark Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A toolbar interface for media settings.',
    files: [
      {
        path: 'components/editor/media-toolbar.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-toolbar',
    registryDependencies: ['@plate/media-preview-dialog'],
    title: 'Media Toolbar',
    type: 'registry:component',
  },
  {
    dependencies: ['use-file-picker@2.1.2'],
    description: 'Toolbar button for inserting and managing media.',
    files: [
      {
        path: 'components/editor/media-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-toolbar-button',
    registryDependencies: ['@plate/upload'],
    title: 'Media Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'A menu for switching between editor modes and deciding suggestions in the selection, by author, or all at once.',
    files: [
      {
        path: 'components/editor/mode-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      examples: ['basic-nodes-demo'],
    },
    name: 'mode-toolbar-button',
    registryDependencies: ['@plate/suggestion'],
    title: 'Mode Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'A toolbar button that turns the ink Draw tool on or off with the last tool used, and the brush preferences each tool remembers per editor.',
    files: [
      {
        path: 'components/editor/draw-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: { docs: [{ route: '/docs/ink' }], examples: ['ink-demo'] },
    name: 'draw-toolbar-button',
    title: 'Draw Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'Ink visibility dropdown menu to hide ink, preview digitized ink faded, and permanently drop saved digitized ink after confirmation.',
    files: [
      {
        path: 'components/editor/ink-switch-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: { docs: [{ route: '/docs/ink' }], examples: ['ink-demo'] },
    name: 'ink-switch-toolbar-button',
    title: 'Ink Switch Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'Floating ink dock with Pen, Highlighter, Eraser and Lasso, color swatches, width flyout, dimmed ink toggle, lasso actions, and 1-tap Send to the document agent.',
    files: [
      {
        path: 'components/editor/ink-dock.tsx',
        type: 'registry:component',
      },
    ],
    meta: { docs: [{ route: '/docs/ink' }], examples: ['ink-demo'] },
    name: 'ink-dock',
    title: 'Ink Dock',
    type: 'registry:component',
  },
  {
    description:
      'Client-side 6 MB Apache-2.0 PenGPT handwriting synthesis engine, Web Worker, and ruled notebook block that writes style-cloned pen replies directly onto platejs/ink.',
    files: [
      {
        path: 'components/editor/pengpt-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/pengpt-worker.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/pengpt-sheet.tsx',
        type: 'registry:component',
      },
    ],
    meta: { docs: [{ route: '/docs/ink' }], examples: ['pengpt-demo'] },
    name: 'pengpt',
    title: 'Handwriting-back (PenGPT)',
    type: 'registry:component',
  },
  {
    description:
      'Zero-server ink-to-action gesture engine and inline edit popover that turns Plate Ink pen strokes into tracked deletions, paragraph splits, and circled span edits.',
    files: [
      {
        path: 'components/editor/ink-gestures-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/ink-gestures.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/ink', title: 'Ink' },
        { route: '/docs/suggestion', title: 'Suggestions' },
      ],
      examples: ['ink-gestures-demo'],
      label: 'New',
    },
    name: 'ink-gestures',
    registryDependencies: ['@plate/ink', '@plate/suggestion'],
    title: 'Ink Gestures',
    type: 'registry:component',
  },
  {
    description:
      'Black marker redaction with reviewable PII and privileged-clause scanning (SSN, email, phone, IBAN MOD-97, Luhn cards, legal privilege markers, and pluggable AI scanning), undoable accept/dismiss proposals, visibility filtering, and verified clean text or HTML export.',
    files: [
      {
        path: 'components/editor/blackout-redaction-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/blackout-redaction.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ink', title: 'Ink' }],
      examples: ['blackout-redaction-demo'],
      label: 'New',
    },
    name: 'blackout-redaction',
    title: 'Blackout Redaction',
    type: 'registry:component',
  },
  {
    description:
      'Continuous tone and length morph slider: scrub from Short to Casual to Legal as inline red/green AuthoredPlugin word diffs morph live, with one-tap accept, reject, undo, and optional Chrome Rewriter API.',
    files: [
      {
        path: 'components/editor/tone-morph-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/tone-morph.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
      examples: ['tone-morph-demo'],
      label: 'New',
    },
    name: 'tone-morph',
    title: 'Tone & Length Morph',
    type: 'registry:component',
  },
  {
    description:
      'Screenshot-to-table intake: drop a receipt, whiteboard, or invoice photo onto a doc to scan it and stream a calculated LedgerTableKit table row by row with OWASP CWE-1236 safe CSV export and optional BYOK vision extraction.',
    files: [
      {
        path: 'components/editor/screenshot-to-table-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/screenshot-to-table.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/table', title: 'Table' }],
      examples: ['screenshot-to-table-demo'],
      label: 'New',
    },
    name: 'screenshot-to-table',
    registryDependencies: ['@plate/records'],
    title: 'Screenshot-to-Table',
    type: 'registry:component',
  },
  {
    description:
      'Voice-to-ledger fill: hold Space or tap a spoken take to parse messy spoken expenses and inventory into calculated LedgerTableKit rows, streamed cell by cell as tracked suggestions with inline row review.',
    files: [
      {
        path: 'components/editor/voice-ledger-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/voice-ledger.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/table', title: 'Table' },
        { route: '/docs/suggestion', title: 'Suggestions' },
      ],
      examples: ['voice-ledger-demo'],
      label: 'New',
    },
    name: 'voice-ledger',
    title: 'Voice-to-Ledger',
    type: 'registry:component',
  },
  {
    description:
      'CSP-safe Generative UI Live Blocks and Data-Bound Explainers rendered from sanitized json-render specs over copied shadcn components, with two-way Records bindings, Slider/Chart/Diagram/Formula primitives, Collaborative vs Personal CRDT state, SpecStream streaming, and zero-JS RSC static export.',
    files: [
      {
        path: 'components/editor/live-block-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/live-block.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/live-block-static.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/live-block', title: 'Live Blocks' },
        { route: '/docs/ai', title: 'AI' },
      ],
      examples: ['live-block-demo', 'live-explainer-demo'],
      label: 'New',
    },
    name: 'live-block',
    title: 'Live Block',
    type: 'registry:component',
  },
  {
    description:
      'Sketch-to-live-block: circle hand-drawn boxes on an embedded Plate board with an ink lasso, or press Make Real, to compile them into a schema-validated interactive Live Block right below the board.',
    files: [
      {
        path: 'components/editor/sketch-to-block-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/sketch-to-block.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/live-block', title: 'Live Blocks' },
        { route: '/docs/board', title: 'Board' },
        { route: '/docs/ink', title: 'Ink' },
      ],
      examples: ['sketch-to-block-demo'],
      label: 'New',
    },
    name: 'sketch-to-block',
    title: 'Sketch to Block',
    type: 'registry:component',
  },
  {
    description:
      'Ink-over-response steering inside an AI chat: scratch out a bloated plan section or circle an embedded upgrade card with red ink, then send to land scoped word-level tracked diffs only on the marked spots.',
    files: [
      {
        path: 'components/editor/ink-steer-chat-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/ink-steer-chat.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/ink', title: 'Ink' },
        { route: '/docs/ai', title: 'AI' },
        { route: '/docs/suggestion', title: 'Suggestions' },
      ],
      examples: ['ink-steer-chat-demo'],
      label: 'New',
    },
    name: 'ink-steer-chat',
    title: 'Ink Steer Chat',
    type: 'registry:component',
  },
  {
    description:
      'AI chat answers as live calculated tables: an inline trace pill (Thought 3s · 2 tools) expands into tool steps, the assistant drops an editable ledger with exact-decimal formulas, and the card morphs into a Timeline or Chart that recalculates on every cell edit.',
    files: [
      {
        path: 'components/editor/chat-table-morph-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/chat-table-morph.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/ai', title: 'AI' },
        { route: '/docs/table', title: 'Table' },
      ],
      examples: ['chat-table-morph-demo'],
      label: 'New',
    },
    name: 'chat-table-morph',
    title: 'Chat Table Morph',
    type: 'registry:component',
  },
  {
    description:
      'Click-to-inspect composer: turn on Inspect, click any element of a live component preview to drop it into PromptEditor as a chip, and prompts compile into closed, validated prop patches that pulse on the preview with before/after diffs. Zero-token inspector edits share one undo stack with prompts, and version pills, preview pins and Share & Remix ride along.',
    files: [
      {
        path: 'components/editor/element-pick-composer-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/element-pick-composer.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/ai', title: 'AI' },
        { route: '/docs/prompt-editor', title: 'Prompt Editor' },
      ],
      examples: ['element-pick-composer-demo'],
      label: 'New',
    },
    name: 'element-pick-composer',
    title: 'Element Pick Composer',
    type: 'registry:component',
  },
  {
    description:
      'Physical card and direct-mail studio with tactile 3D front/inside/back folding, live multiplayer group signing and vector ink pad, AI/voice inside-letter tracked diffs, 1-of-250 CSV mail merge, bleed/crop-mark preflight, and 300 DPI print-ready PDF export.',
    files: [
      {
        path: 'components/editor/card-studio-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/card-studio.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/suggestion', title: 'Suggestion' },
        { route: '/docs/ink', title: 'Ink' },
      ],
      examples: ['card-studio-demo'],
      label: 'New',
    },
    name: 'card-studio',
    title: 'Physical Card Studio',
    type: 'registry:component',
  },
  {
    description:
      'Live editable 700-page flippable book studio over one Plate PaginationPlugin document: verso/recto spread with 3D corner-drag page turns, physical page-stack scrubber across 61 chapters, full-book search, inline tracked-diff rewrites with live cross-book reflow, and continuous scroll toggle.',
    files: [
      {
        path: 'components/editor/book-studio.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/pagination', title: 'Pagination' },
        { route: '/docs/suggestion', title: 'Suggestion' },
      ],
      examples: ['book-demo'],
      label: 'New',
    },
    name: 'book-studio',
    title: 'Live Book Studio',
    type: 'registry:component',
  },
  {
    description:
      'Forkable artifact card beside a chat: scrub and bookmark revisions, flash tracked word diffs between any two versions, share a redacted #fork= link that strips internal notes, and remix any revision into an editable local copy.',
    files: [
      {
        path: 'components/editor/artifact-fork-remix-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/artifact-fork-remix.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/diff', title: 'Diff' },
        { route: '/docs/suggestion', title: 'Suggestion' },
      ],
      examples: ['artifact-fork-remix-demo'],
      label: 'New',
    },
    name: 'artifact-fork-remix',
    title: 'Artifact Fork & Remix',
    type: 'registry:component',
  },
  {
    description:
      'Voice-to-suggestions recorder, synced word-by-word transcript player, and spoken command applier pinned to any document block or board frame.',
    files: [
      {
        path: 'components/editor/voice-suggestions-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/voice-suggestions.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/suggestion', title: 'Suggestions' },
        { route: '/docs/comment', title: 'Comments' },
        { route: '/docs/board', title: 'Board' },
      ],
      examples: ['voice-suggestions-demo'],
      label: 'New',
    },
    name: 'voice-suggestions',
    registryDependencies: [
      '@plate/board',
      '@plate/discussion',
      '@plate/suggestion',
    ],
    title: 'Voice Suggestions',
    type: 'registry:component',
  },
  {
    description:
      'One-thumb mobile swipe review deck bound to pending Plate tracked suggestions with Safari scroll-lock discipline, flick velocity, and instant undo.',
    files: [
      {
        path: 'components/editor/mobile-diff-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/mobile-diff.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestions' }],
      examples: ['mobile-diff-demo'],
      label: 'New',
    },
    name: 'mobile-diff',
    registryDependencies: ['@plate/suggestion'],
    title: 'Mobile Diff Review',
    type: 'registry:component',
  },
  {
    description:
      'Zero-native-code typed JSON postMessage bridge and host controller for embedding a Plate WebView editor inside Expo, React Native, SwiftUI, Android, or Flutter.',
    files: [
      {
        path: 'components/editor/mobile-webview-bridge.ts',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/mobile', title: 'Mobile WebView' }],
      examples: ['mobile-webview-bridge-demo'],
      label: 'New',
    },
    name: 'mobile-webview-bridge',
    title: 'Mobile WebView Bridge',
    type: 'registry:component',
  },
  {
    description:
      'Animated agent fairies that drop onto a Plate board sticky cluster to organize notes into frames, wire bound arrows, and stream a tracked summary block live.',
    files: [
      {
        path: 'components/editor/board-fairies-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/board-fairies.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/board', title: 'Board' },
        { route: '/docs/suggestion', title: 'Suggestions' },
      ],
      examples: ['board-fairies-demo'],
      label: 'New',
    },
    name: 'board-fairies',
    registryDependencies: ['@plate/suggestion'],
    title: 'Board Fairies',
    type: 'registry:component',
  },
  {
    description:
      'Ephemeral / cursor chat speech bubbles and keyword-triggered emoji particle bursts synchronized over Plate native sync presence.',
    files: [
      {
        path: 'components/editor/cursor-chat-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/cursor-chat.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/sync', title: 'Sync' }],
      examples: ['cursor-chat-demo'],
      label: 'New',
    },
    name: 'cursor-chat',
    title: 'Cursor Chat',
    type: 'registry:component',
  },
  {
    description:
      'Timeline scrubber and tamper-evident HMAC-SHA256 authorship receipt player that separates typed human prose from pasted bursts and AI-generated blocks.',
    files: [
      {
        path: 'components/editor/writing-replay-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/writing-replay.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestions' }],
      examples: ['writing-replay-demo'],
      label: 'New',
    },
    name: 'writing-replay',
    title: 'Writing Replay',
    type: 'registry:component',
  },
  {
    description: 'A menu for additional text formatting options.',
    files: [
      {
        path: 'components/editor/more-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      examples: ['basic-marks-demo'],
    },
    name: 'more-toolbar-button',
    title: 'More Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A resizable wrapper with resize handles.',
    files: [
      {
        path: 'components/editor/resize-handle.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/api/resizable' }],
      examples: ['media-demo'],
    },
    name: 'resize-handle',
    title: 'Resize Handle',
    type: 'registry:component',
  },
  {
    description: 'A menu for table manipulation and formatting.',
    files: [
      {
        path: 'components/editor/table-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['table-demo'],
    },
    name: 'table-toolbar-button',
    title: 'Table Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A toolbar button for wrapping or unwrapping Details blocks.',
    files: [
      {
        path: 'components/editor/details-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/details' }],
      examples: ['details-demo'],
    },
    name: 'details-toolbar-button',
    title: 'Details Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A toolbar menu that inserts a field of each kind.',
    files: [
      {
        path: 'components/editor/field-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/field', title: 'Field' }],
      examples: ['field-authoring-demo', 'field-demo'],
    },
    name: 'field-toolbar-button',
    title: 'Field Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A menu for converting between different block types.',
    files: [
      {
        path: 'components/editor/turn-into-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      examples: ['basic-nodes-demo'],
    },
    name: 'turn-into-toolbar-button',
    title: 'Turn Into Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'Copied sync selection highlights, carets, and AI status pills.',
    files: [
      {
        path: 'components/editor/remote-cursor-overlay.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/sync' }],
      examples: ['collaboration-demo', 'cursor-chat-demo'],
    },
    name: 'remote-cursor-overlay',
    title: 'Remote Cursor Overlay',
    type: 'registry:component',
  },
  {
    description:
      'Pure-CSS middle truncation preserving filename extensions, version suffixes, and leaf paths without JS layout measurement.',
    files: [
      {
        path: 'components/editor/middle-truncate.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'middle-truncate',
    title: 'Middle Truncate',
    type: 'registry:component',
  },
  {
    description:
      'Minimal monochrome Plate AI mark (Plate horizontal bar plus two expressive eyes) with bare and tile variants and eight live states.',
    files: [
      {
        path: 'components/editor/plate-ai-icon.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['ai-demo'],
    },
    name: 'plate-ai-icon',
    title: 'Plate AI Icon',
    type: 'registry:component',
  },
  {
    description:
      'Solo AI caret and activity status pill for editors without SyncPlugin.',
    files: [
      {
        path: 'components/editor/ai-caret.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['ai-demo'],
    },
    name: 'ai-caret',
    title: 'AI Caret',
    type: 'registry:component',
  },
  {
    description:
      'Review panel for kept sync edits and stopped sessions with Apply, Suggest, Diff preview, Copy, Export JSON, Discard, and Recover actions.',
    files: [
      {
        path: 'components/editor/sync-review.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/sync' }],
      examples: ['collaboration-demo'],
    },
    name: 'sync-review',
    title: 'Sync Review',
    type: 'registry:component',
  },
  {
    description:
      'Compact sync status badge showing connection state, queue depth, active grant restrictions, and inline recovery when stopped.',
    files: [
      {
        path: 'components/editor/sync-status-indicator.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/sync' }],
      examples: ['collaboration-demo'],
    },
    name: 'sync-status-indicator',
    title: 'Sync Status Indicator',
    type: 'registry:component',
  },
  {
    description:
      'Live status bar for LocalSyncPlugin showing hydration, saved and offline state, E2EE key epoch, flush and compact controls, and cold-merge conflict resolution.',
    files: [
      {
        path: 'components/editor/local-sync-status.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/local-sync', title: 'Local Sync' }],
      examples: ['local-sync-demo'],
      label: 'New',
    },
    name: 'local-sync-status',
    title: 'Local Sync Status Bar',
    type: 'registry:component',
  },
  {
    description:
      'Markdown vault workspace that edits real .md files in Plate: wikilinks and embeds resolve across notes, a fail-closed CloudSafe pill guards private frontmatter, and external agent edits 3-way merge on reconcile while clashes land in a non-destructive .conflict sidecar.',
    files: [
      {
        path: 'components/editor/markdown-vault-bridge.tsx',
        type: 'registry:component',
      },
      {
        path: 'examples/values/markdown-vault-bridge-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/markdown', title: 'Markdown' }],
      examples: ['markdown-vault-bridge-demo'],
      label: 'New',
    },
    name: 'markdown-vault-bridge',
    title: 'Markdown Vault Bridge',
    type: 'registry:component',
  },
  {
    description:
      'Granola-style meeting notes: one Enhance click expands bold shorthand bullets into a tracked spec with word-level insert and delete diffs, real [[wikilink]] references to vault notes, transcript timestamp citations and live backlinks, while every bold phrase the human wrote stays untouched.',
    files: [
      {
        path: 'components/editor/meeting-to-spec-engine.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/meeting-to-spec.tsx',
        type: 'registry:component',
      },
      {
        path: 'examples/values/meeting-to-spec-value.ts',
        type: 'registry:example',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion', title: 'Suggestion' }],
      examples: ['meeting-to-spec-demo'],
      label: 'New',
    },
    name: 'meeting-to-spec',
    title: 'Meeting to Spec',
    type: 'registry:component',
  },
  {
    description:
      'Search palette for a SQLite workspace query store: BM25 full-text hits with highlighted snippets, facet filters, keyset pagination, a live record rollup and a cache health popover, all refreshed on every workspace change.',
    files: [
      {
        path: 'components/editor/workspace-query-bar.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/workspace', title: 'Workspace' }],
      examples: ['workspace-query-demo'],
      label: 'New',
    },
    name: 'workspace-query-bar',
    title: 'Workspace Query Palette',
    type: 'registry:component',
  },
  {
    description:
      'Split Plate and raw Markdown workbench over a local vault: wikilinks and embeds with backlinks, a CloudSafe badge that blocks private notes at the sync transport, a folder authority lock, coding-agent proposals staged as tracked suggestions, and Keep Plate, Keep Disk or Keep Both resolution for .conflict files.',
    files: [
      {
        path: 'components/editor/vault-bridge-workbench.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        { route: '/docs/workspace', title: 'Workspace' },
        { route: '/docs/markdown', title: 'Markdown' },
      ],
      examples: ['vault-bridge-workbench-demo'],
      label: 'New',
    },
    name: 'vault-bridge-workbench',
    title: 'Vault Bridge Workbench',
    type: 'registry:component',
  },
  {
    description: 'Provider-neutral context menu behavior for Plate UI.',
    files: [
      {
        path: 'bases/ui-sdk/context-menu.tsx',
        target: '@components/editor/context-menu.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-context-menu',
    title: 'Editor Context Menu',
    type: 'registry:component',
  },
  {
    description: 'Provider-neutral dropdown menu behavior for Plate UI.',
    files: [
      {
        path: 'bases/ui-sdk/dropdown-menu.tsx',
        target: '@components/editor/dropdown-menu.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-dropdown-menu',
    title: 'Editor Dropdown Menu',
    type: 'registry:component',
  },
  {
    description: 'Provider-neutral tooltip adapter for Plate UI.',
    files: [
      {
        path: 'bases/ui-sdk/tooltip.tsx',
        target: '@components/editor/tooltip.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-tooltip',
    title: 'Editor Tooltip',
    type: 'registry:component',
  },
  {
    description:
      'Base-agnostic command palette primitives on @ui-sdk/react/command.',
    files: [
      {
        path: 'components/editor/command.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-command',
    title: 'Editor Command',
    type: 'registry:component',
  },
  {
    description:
      'Opt-in WebMCP chrome tool bridge registering @ui-sdk/react snapshot, query, and act tools on document.modelContext beside Plate document tools.',
    files: [
      {
        path: 'components/editor/chrome-webmcp.ts',
        type: 'registry:component',
      },
    ],
    name: 'chrome-webmcp',
    title: 'Chrome WebMCP Bridge',
    type: 'registry:component',
  },
  {
    description:
      'Shared menu close-focus lifecycle and outside-press guard for Plate UI.',
    files: [
      {
        path: 'components/editor/menu-close-focus.tsx',
        type: 'registry:component',
      },
    ],
    name: 'menu-close-focus',
    title: 'Menu Close Focus',
    type: 'registry:component',
  },
  {
    description: 'Provider-neutral anchored floating content for Plate UI.',
    files: [
      {
        path: 'components/editor/floating-popover.tsx',
        type: 'registry:component',
      },
    ],
    name: 'floating-popover',
    title: 'Floating Popover',
    type: 'registry:component',
  },
  {
    description:
      'A customizable toolbar component with various button styles and group',
    files: [
      {
        path: 'bases/ui-sdk/toolbar.tsx',
        target: '@components/editor/toolbar.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      // Add links here if needed
    },
    name: 'toolbar',
    title: 'Toolbar',
    type: 'registry:component',
  },
  {
    description:
      'Keeps a toolbar open while one of its overlays, such as a menu, is open or closing.',
    files: [
      {
        path: 'components/editor/toolbar-overlay.tsx',
        type: 'registry:component',
      },
    ],
    name: 'toolbar-overlay',
    title: 'Toolbar Overlay',
    type: 'registry:component',
  },
  {
    description: 'A toolbar button for toggling suggestion mode in the editor.',
    files: [
      {
        path: 'components/editor/suggestion-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion' }],
    },
    name: 'suggestion-toolbar-button',
    registryDependencies: ['@plate/suggestion'],
    title: 'Suggestion Toolbar Button',
    type: 'registry:component',
  },
];

export const editorNodes: Registry['items'] = [
  {
    description: 'List components.',
    files: [
      { path: 'components/editor/block-list.tsx', type: 'registry:component' },
    ],
    meta: {
      docs: [{ route: '/docs/list' }],
      examples: ['list-demo'],
    },
    name: 'block-list',
    title: 'List',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/block-list-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'block-list-static',
    type: 'registry:component',
  },
  {
    description: 'A quote component for block quotes.',
    files: [
      {
        path: 'components/editor/blockquote.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/blockquote' }],
      examples: ['basic-blocks-demo'],
    },
    name: 'blockquote',
    title: 'Blockquote',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/blockquote-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'blockquote-static',
    type: 'registry:component',
  },
  {
    description: 'An inline component for code snippets.',
    files: [{ path: 'components/editor/code.tsx', type: 'registry:component' }],
    meta: {
      docs: [{ route: '/docs/code' }],
      examples: ['basic-marks-demo'],
    },
    name: 'code',
    title: 'Code',
    type: 'registry:component',
  },
  {
    files: [
      { path: 'components/editor/code-static.tsx', type: 'registry:component' },
    ],
    name: 'code-static',
    type: 'registry:component',
  },
  {
    description: 'A toolbar button for inserting and editing equations.',
    files: [
      {
        path: 'components/editor/equation-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [
        {
          route: '/docs/equation',
          title: 'Equation',
        },
      ],
      examples: ['equation-demo', 'floating-toolbar-demo'],
    },
    name: 'equation-toolbar-button',
    title: 'Equation Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A toolbar control for adjusting font size.',
    files: [
      {
        path: 'components/editor/font-size-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/font' }],
      examples: ['font-demo'],
    },
    name: 'font-size-toolbar-button',
    title: 'Font Size Toolbar Button',
    type: 'registry:component',
  },
  {
    description: 'A heading with multiple level support.',
    files: [
      {
        path: 'components/editor/heading.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/heading' }],
      examples: ['basic-blocks-demo'],
    },
    name: 'heading',
    title: 'Heading',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/heading-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'heading-static',
    type: 'registry:component',
  },
  {
    description: 'A text highlighter with customizable colors.',
    files: [
      {
        path: 'components/editor/highlight.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/highlight' }],
      examples: ['basic-marks-demo'],
    },
    name: 'highlight',
    title: 'Highlight',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/highlight-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'highlight-static',
    type: 'registry:component',
  },
  {
    description: 'A horizontal rule component with focus states.',
    files: [
      {
        path: 'components/editor/horizontal-rule.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/horizontal-rule' }],
      examples: ['basic-blocks-demo'],
    },
    name: 'horizontal-rule',
    title: 'Horizontal Rule',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/horizontal-rule-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'horizontal-rule-static',
    type: 'registry:component',
  },
  {
    description:
      'Image element with lazy loading, resizing capabilities, and optional caption.',
    files: [
      {
        path: 'components/editor/media-image.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }, { route: '/docs/api/resizable' }],
      examples: ['media-demo'],
    },
    name: 'media-image',
    title: 'Media Image',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/media-image-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'media-image-static',
    type: 'registry:component',
  },
  {
    description: 'A modal component for previewing and manipulating images.',
    files: [
      {
        path: 'components/editor/media-preview-dialog.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-preview-dialog',
    title: 'Media Preview Dialog',
    type: 'registry:component',
  },
  {
    description:
      'A dialog for inserting an image, video, audio, file or embed by URL.',
    files: [
      {
        path: 'components/editor/media-url-dialog.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-url-dialog',
    title: 'Media URL Dialog',
    type: 'registry:component',
  },
  {
    description: 'A component for styling keyboard shortcuts.',
    files: [{ path: 'components/editor/kbd.tsx', type: 'registry:component' }],
    meta: {
      docs: [{ route: '/docs/kbd', title: 'Keyboard Input' }],
      examples: ['basic-marks-demo'],
    },
    name: 'kbd',
    title: 'Keyboard Input',
    type: 'registry:component',
  },
  {
    files: [
      { path: 'components/editor/kbd-static.tsx', type: 'registry:component' },
    ],
    name: 'kbd-static',
    type: 'registry:component',
  },
  {
    description: 'An audio player component with caption support.',
    files: [
      {
        path: 'components/editor/media-audio.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-audio',
    title: 'Media Audio',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/media-audio-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'media-audio-static',
    type: 'registry:component',
  },
  {
    description:
      'A component for embedded media content with resizing and caption support.',
    files: [
      {
        path: 'components/editor/media-embed.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }, { route: '/docs/api/resizable' }],
      examples: ['media-demo'],
    },
    name: 'media-embed',
    title: 'Media Embed',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/media-embed-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'media-embed-static',
    type: 'registry:component',
  },
  {
    description:
      'A file attachment component with download capability and caption.',
    files: [
      {
        path: 'components/editor/media-file.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-file',
    title: 'Media File',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/media-file-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'media-file-static',
    type: 'registry:component',
  },
  {
    description:
      'A video player component with YouTube and file upload support.',
    files: [
      {
        path: 'components/editor/media-video.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/media' }, { route: '/docs/api/resizable' }],
      examples: ['media-demo'],
    },
    name: 'media-video',
    title: 'Media Video',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/media-video-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'media-video-static',
    type: 'registry:component',
  },
  {
    dependencies: [],
    description: 'A paragraph block with background color support.',
    files: [
      {
        path: 'components/editor/paragraph.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/basic-blocks' }],
      examples: ['basic-blocks-demo'],
    },
    name: 'paragraph',
    title: 'Paragraph',
    type: 'registry:component',
  },
  {
    dependencies: [],
    files: [
      {
        path: 'components/editor/paragraph-static.tsx',
        type: 'registry:component',
      },
    ],
    name: 'paragraph-static',
    type: 'registry:component',
  },
  {
    description: 'Chat message bubble primitive for the agent sidebar.',
    files: [
      { path: 'components/editor/bubble.tsx', type: 'registry:component' },
    ],
    name: 'bubble',
    title: 'Bubble',
    type: 'registry:component',
  },
  {
    description:
      'Inline tool and status marker primitive for the agent sidebar.',
    files: [
      { path: 'components/editor/marker.tsx', type: 'registry:component' },
    ],
    name: 'marker',
    title: 'Marker',
    type: 'registry:component',
  },
  {
    dependencies: [],
    description: 'Chat message layout primitive for the agent sidebar.',
    files: [
      { path: 'components/editor/message.tsx', type: 'registry:component' },
    ],
    name: 'message',
    title: 'Message',
    type: 'registry:component',
  },
  {
    description:
      'Auto-scrolling chat viewport primitive for the agent sidebar.',
    files: [
      {
        path: 'components/editor/message-scroller.tsx',
        type: 'registry:component',
      },
    ],
    name: 'message-scroller',
    title: 'Message Scroller',
    type: 'registry:component',
  },
];

export const registryEditor: Registry['items'] = [
  ...editorComponents,
  ...editorNodes,
];
