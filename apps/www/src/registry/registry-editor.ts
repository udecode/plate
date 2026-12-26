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
      {
        path: 'components/editor/ai-menu-host.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/ai-menu-items.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/ai-menu-preview.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/ai', title: 'AI' }],
      examples: ['ai-demo'],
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
      examples: ['ai-demo'],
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
      'A toolbar button that wraps or unwraps the selected blocks in a blockquote.',
    files: [
      {
        path: 'components/editor/blockquote-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/basic-blocks' }],
    },
    name: 'blockquote-toolbar-button',
    title: 'Blockquote Toolbar Button',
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
      'An anchored import popover and canvas dropzone for Word, Markdown, and HTML with drag-and-drop auto-detection, replace or insert-at-cursor mode, and loss diagnostics.',
    files: [
      {
        path: 'components/editor/import-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/docx', title: 'DOCX' }],
      examples: ['docx-demo', 'export-demo'],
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
      docs: [{ route: '/docs/serializing', title: 'Import & Export' }],
      examples: ['export-demo', 'docx-demo'],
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
      examples: ['discussion-demo'],
    },
    name: 'comment-toolbar-button',
    title: 'Comment Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'Shared emoji reaction pills and picker options for comment threads and editor comments.',
    files: [
      {
        path: 'components/editor/comment-reactions.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/comment' }],
      examples: ['comment-demo'],
    },
    name: 'comment-reactions',
    title: 'Comment Reactions',
    type: 'registry:component',
  },
  {
    description:
      'Single embeddable comment thread with resolve status, reactions, inline edit and delete, mention highlights, attachment chips, and a composer slot.',
    files: [
      {
        path: 'components/editor/comment-thread.tsx',
        type: 'registry:component',
      },
    ],
    name: 'comment-thread',
    title: 'Comment Thread',
    type: 'registry:component',
  },
  {
    description:
      'Passive GFM table, row, cell, and image renderers for Markdown-first editors.',
    files: [
      {
        path: 'components/editor/markdown-elements.tsx',
        type: 'registry:component',
      },
    ],
    name: 'markdown-elements',
    title: 'Markdown Elements',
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
        path: 'components/editor/list-presets.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/list-marker-context-menu.tsx',
        type: 'registry:component',
      },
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
        path: 'components/editor/prompt-editor-types.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/prompt-editor-chips.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-editor-menus.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-editor-source-menus.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/use-prompt-async-search.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/use-prompt-editor-controller.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/prompt-cite.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-cite-dom.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/prompt-token-chip.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-queue.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-composer-attachments.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/prompt-composer-state.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/use-prompt-composer.ts',
        type: 'registry:lib',
      },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
      examples: ['context-chips-demo'],
    },
    name: 'prompt-editor',
    title: 'Prompt Editor',
    type: 'registry:component',
  },
  {
    description:
      'Chat-thread citation reader and scroll-pinning helpers: selection cite popover, reply cite button, assistant inline [n] citation chips, editor block jump-back, and resize scroll-pin hook.',
    files: [
      {
        path: 'components/editor/chat-cite-reader.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/chat-inline-citations.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/chat-scroll-pin.ts',
        type: 'registry:lib',
      },
    ],
    name: 'chat-viewer',
    title: 'Chat Viewer',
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
      {
        path: 'components/editor/prompt-composer-menus.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/prompt-voice-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/prompt-editor' }],
      examples: ['context-chips-demo'],
    },
    name: 'agent-composer',
    title: 'Agent Composer',
    type: 'registry:component',
  },
  {
    description:
      'A two-pane agent workspace: a collapsible thread sidebar, a chat column with a model, access tier and WebMCP settings popover, traces, ask_user questionnaires, Quote to Composer and Queue & Steer, and a live Docs, Board, Ink and Table workbench with agent suggestions to review, revisions and checkpoint rewind.',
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
      'CSP-safe Generative UI Live Blocks and Data-Bound Explainers rendered from sanitized json-render specs over copied shadcn components, with two-way Records bindings, Slider/Chart/Diagram/Formula primitives, Collaborative vs Personal CRDT state, SpecStream streaming, and zero-JS RSC static export.',
    files: [
      {
        path: 'components/editor/live-block-schema.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/live-block-shared.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/live-block-store.ts',
        type: 'registry:component',
      },
      {
        path: 'components/editor/live-block-widgets.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/live-block-registry.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/records-workbook.ts',
        type: 'registry:lib',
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
    registryDependencies: ['@plate/records-static'],
    meta: {
      docs: [
        { route: '/docs/live-block', title: 'Live Blocks' },
        { route: '/docs/ai', title: 'AI' },
      ],
      examples: ['live-explainer-demo'],
    },
    name: 'live-block',
    title: 'Live Block',
    type: 'registry:component',
  },
  {
    description:
      'Live editable 700-page flippable book studio over one Plate PaginationPlugin document: verso/recto spread with 3D corner-drag page turns, physical page-stack scrubber across 61 chapters, full-book search, inline tracked-diff rewrites with live cross-book reflow, and continuous scroll toggle.',
    files: [
      {
        path: 'components/editor/book-studio-model.ts',
        type: 'registry:lib',
      },
      {
        path: 'components/editor/book-studio-mirror.tsx',
        type: 'registry:component',
      },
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
    },
    name: 'book-studio',
    title: 'Live Book Studio',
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
    },
    name: 'mobile-webview-bridge',
    title: 'Mobile WebView Bridge',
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
      docs: [{ route: '/docs/api/utils' }],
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
      examples: ['field-demo'],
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
      examples: ['collaboration-demo'],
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
      'Minimal monochrome Plate AI mark (Plate horizontal bar plus two expressive eyes) with eight live states.',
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
      'Shared outlined status pill with a desktop state dot and distinct non-color mobile state glyphs below md.',
    files: [
      {
        path: 'components/editor/artifact-status-pill.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/sync' }],
      examples: ['collaboration-demo'],
    },
    name: 'artifact-status-pill',
    title: 'Artifact Status Pill',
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
      'Locked block card and inline pill fallback for opaque unknown elements preserved under unknown: preserve.',
    files: [
      {
        path: 'components/editor/unknown-element.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/collaboration' }],
    },
    name: 'unknown-element',
    title: 'Unknown Element',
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
    },
    name: 'local-sync-status',
    title: 'Local Sync Status Bar',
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
      examples: ['vault-bridge-workbench-demo'],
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
      'Shared block type labels, block link copy, and metadata footer for block menus and mobile action sheets.',
    files: [
      {
        path: 'components/editor/block-meta.tsx',
        type: 'registry:component',
      },
    ],
    name: 'block-meta',
    title: 'Block Meta',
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
      docs: [{ route: '/docs/basic-blocks' }],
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
      docs: [{ route: '/docs/basic-marks' }],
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
      examples: ['equation-demo'],
    },
    name: 'equation-toolbar-button',
    title: 'Equation Toolbar Button',
    type: 'registry:component',
  },
  {
    description:
      'A dropdown toolbar button for selecting and clearing font family.',
    files: [
      {
        path: 'components/editor/font-family-toolbar-button.tsx',
        type: 'registry:component',
      },
    ],
    meta: {
      docs: [{ route: '/docs/font' }],
      examples: ['font-demo'],
    },
    name: 'font-family-toolbar-button',
    title: 'Font Family Toolbar Button',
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
      docs: [{ route: '/docs/basic-blocks' }],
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
      docs: [{ route: '/docs/basic-marks' }],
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
      docs: [{ route: '/docs/basic-blocks' }],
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
      docs: [{ route: '/docs/media' }, { route: '/docs/api/utils' }],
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
      docs: [{ route: '/docs/basic-marks', title: 'Basic Marks' }],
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
      docs: [{ route: '/docs/media' }, { route: '/docs/api/utils' }],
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
      docs: [{ route: '/docs/media' }, { route: '/docs/api/utils' }],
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
