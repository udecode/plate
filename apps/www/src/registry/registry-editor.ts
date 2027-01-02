import type { Registry } from 'shadcn/schema';

import { registrySurfaces } from './registry-surfaces';

const component = 'registry:component';

export const editorComponents: Registry['items'] = [
  {
    description:
      'Load an optional editor component and retry on the next mount.',
    files: [{ path: 'components/editor/lazy-component.tsx', type: component }],
    name: 'lazy-component',
    type: component,
  },
  {
    description: 'Live editor frame, scroll container, and content components.',
    files: [{ path: 'components/editor/editor.tsx', type: component }],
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
    type: component,
  },
  {
    description: 'Lightweight host action-guard context for editor actions.',
    files: [
      { path: 'components/editor/editor-action-guard.tsx', type: component },
    ],
    name: 'editor-action-guard',
    type: component,
  },
  {
    description: 'Server-safe static editor component.',
    files: [{ path: 'components/editor/editor-shell.tsx', type: component }],
    name: 'editor-static',
    title: 'Static Editor',
    type: component,
  },
  {
    description: 'A menu for AI-powered content generation and insertion.',
    files: [
      { path: 'components/editor/ai-menu.tsx', type: component },
      { path: 'components/editor/ai-menu-host.tsx', type: component },
      { path: 'components/editor/ai-menu-items.tsx', type: component },
      { path: 'components/editor/ai-menu-preview.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/ai', title: 'AI' }],
      examples: ['ai-demo'],
    },
    name: 'ai-menu',
    title: 'AI Menu',
    type: component,
  },
  {
    description: 'A toolbar button for accessing AI features.',
    files: [
      { path: 'components/editor/ai-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/ai', title: 'AI' }],
      examples: ['ai-demo'],
    },
    name: 'ai-toolbar-button',
    title: 'AI Toolbar Button',
    type: component,
  },
  {
    description: 'A dropdown menu for text alignment controls.',
    files: [
      { path: 'components/editor/align-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/text-align' }],
      examples: ['align-demo'],
    },
    name: 'align-toolbar-button',
    title: 'Align Toolbar Button',
    type: component,
  },
  {
    description:
      'A toolbar button that wraps or unwraps the selected blocks in a blockquote.',
    files: [
      {
        path: 'components/editor/blockquote-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/basic-blocks' }],
    },
    name: 'blockquote-toolbar-button',
    title: 'Blockquote Toolbar Button',
    type: component,
  },
  {
    description:
      'A dropdown toolbar control to add, rename, copy, remove, and jump to named document bookmarks.',
    files: [
      {
        path: 'components/editor/bookmark-toolbar-button.tsx',
        type: component,
      },
      {
        path: 'components/editor/bookmark-geometry.ts',
        type: component,
      },
    ],
    name: 'bookmark-toolbar-button',
    title: 'Bookmark Toolbar Button',
    type: component,
  },
  {
    description:
      'A dropdown menu that transforms selected text to lowercase, UPPERCASE, or Title Case.',
    files: [
      {
        path: 'components/editor/capitalization-toolbar-button.tsx',
        type: component,
      },
    ],
    name: 'capitalization-toolbar-button',
    title: 'Capitalization Toolbar Button',
    type: component,
  },
  {
    description: 'A toolbar button that clears text and block formatting.',
    files: [
      {
        path: 'components/editor/clear-formatting-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/clear-formatting' }],
      examples: ['clear-formatting-demo'],
    },
    name: 'clear-formatting-toolbar-button',
    title: 'Clear Formatting Toolbar Button',
    type: component,
  },
  {
    description:
      'A toolbar button that copies the look of the selection onto the next text you select.',
    files: [
      {
        path: 'components/editor/format-painter-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/format-painter' }],
      examples: ['format-painter-demo'],
    },
    name: 'format-painter-toolbar-button',
    title: 'Format Painter Toolbar Button',
    type: component,
  },
  {
    description:
      'An anchored import popover and canvas dropzone for Word, Markdown, and HTML with drag-and-drop auto-detection, replace or insert-at-cursor mode, and loss diagnostics.',
    files: [
      { path: 'components/editor/document-import.ts', type: component },
      { path: 'components/editor/import-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/docx', title: 'DOCX' }],
      examples: ['docx-demo', 'export-demo'],
    },
    name: 'import-toolbar-button',
    registryDependencies: ['@plate/editor'],
    title: 'Import Toolbar Button',
    type: component,
  },
  {
    description:
      'An anchored export popover for Word, PDF/Print, Markdown, and HTML with clean-copy, suggestion, page layout, and theme controls.',
    files: [
      { path: 'components/editor/document-export.ts', type: component },
      { path: 'components/editor/export-document-shell.ts', type: component },
      { path: 'components/editor/export-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/serializing', title: 'Import & Export' }],
      examples: ['export-demo', 'docx-demo'],
    },
    name: 'export-toolbar-button',
    registryDependencies: ['@plate/editor'],
    title: 'Export Toolbar Button',
    type: component,
  },

  {
    description: 'Inline caption UI for media elements.',
    files: [{ path: 'components/editor/caption.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/media', title: 'Media' }],
      examples: [
        'media-demo',
        // 'upload-demo'
      ],
    },
    name: 'caption',
    title: 'Caption',
    type: component,
  },
  {
    description:
      'A color picker toolbar button with text and background color controls.',
    files: [
      {
        path: 'components/editor/font-color-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/font' }],
      examples: ['font-demo'],
    },
    name: 'font-color-toolbar-button',
    title: 'Font Color Toolbar Button',
    type: component,
  },
  {
    description:
      'Toolbar controls for creating comments and discovering every published conversation.',
    files: [
      { path: 'components/editor/comment-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/comment' }],
      examples: ['discussion-demo'],
    },
    name: 'comment-toolbar-button',
    title: 'Comment Toolbar Button',
    type: component,
  },
  {
    description:
      'Shared emoji reaction pills and picker options for comment threads and editor comments.',
    files: [
      { path: 'components/editor/comment-reactions.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/comment' }],
      examples: ['comment-demo'],
    },
    name: 'comment-reactions',
    title: 'Comment Reactions',
    type: component,
  },
  {
    description:
      'Single embeddable comment thread with resolve status, reactions, inline edit and delete, mention highlights, attachment chips, and a composer slot.',
    files: [{ path: 'components/editor/comment-thread.tsx', type: component }],
    name: 'comment-thread',
    title: 'Comment Thread',
    type: component,
  },
  {
    description:
      'Passive GFM table, row, cell, and image renderers for Markdown-first editors.',
    files: [
      { path: 'components/editor/markdown-elements.tsx', type: component },
    ],
    name: 'markdown-elements',
    title: 'Markdown Elements',
    type: component,
  },
  {
    dependencies: ['fzf@0.5.2'],
    description: 'An editor to select tags.',
    files: [
      { path: 'components/editor/select-editor.tsx', type: component },
      { path: 'components/editor/select-tags.ts', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/multi-select' }],
      examples: ['select-editor-demo'],
    },
    name: 'select-editor',
    title: 'Select Editor',
    type: component,
  },
  {
    dependencies: ['frimousse@0.4.0'],
    description: 'A searchable emoji picker with frequent emoji storage.',
    files: [{ path: 'components/editor/emoji-picker.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/emoji' }],
      examples: ['emoji-demo'],
    },
    name: 'emoji-picker',
    title: 'Emoji Picker',
    type: component,
  },
  {
    dependencies: [],
    description: 'An emoji picker toolbar button.',
    files: [
      { path: 'components/editor/emoji-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/emoji' }],
      examples: ['emoji-demo'],
    },
    name: 'emoji-toolbar-button',
    title: 'Emoji Toolbar Button',
    type: component,
  },
  {
    dependencies: [],
    description: 'Toolbar buttons for undo and redo operations.',
    files: [
      { path: 'components/editor/history-toolbar-button.tsx', type: component },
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
    type: component,
  },
  {
    description: 'Toolbar controls for bulleted, numbered, and todo lists.',
    files: [
      { path: 'components/editor/list-presets.tsx', type: component },
      {
        path: 'components/editor/list-marker-context-menu.tsx',
        type: component,
      },
      { path: 'components/editor/list-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/list' }],
      examples: ['list-demo'],
    },
    name: 'list-toolbar-button',
    title: 'List Toolbar Button',
    type: component,
  },
  {
    description: 'Toolbar controls for block indentation.',
    files: [
      { path: 'components/editor/indent-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/indent' }],
      examples: ['indent-demo'],
    },
    name: 'indent-toolbar-button',
    title: 'Indent Toolbar Buttons',
    type: component,
  },
  {
    description: 'A combobox for inline suggestions.',
    files: [
      { path: 'components/editor/inline-combobox.tsx', type: component },
      { path: 'components/editor/inline-combobox-menu.ts', type: component },
      { path: 'components/editor/rank-options.ts', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/combobox' }],
      examples: ['mention-demo', 'slash-command-demo', 'emoji-demo'],
    },
    name: 'inline-combobox',
    title: 'Inline Combobox',
    type: component,
  },
  {
    description:
      'Keyboard-first typed argument form and caret-anchored popover shared by parameterized slash commands, PromptEditor, and CommandBar.',
    files: [
      {
        path: 'components/editor/command-argument-popover.tsx',
        type: component,
      },
      { path: 'components/editor/command-arguments.ts', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/slash-command' }],
      examples: ['context-chips-demo'],
    },
    name: 'command-argument-popover',
    title: 'Command Argument Popover',
    type: component,
  },
  {
    dependencies: [],
    description: 'A menu for inserting different types of blocks.',
    files: [
      { path: 'components/editor/insert-toolbar-button.tsx', type: component },
    ],
    meta: {
      examples: ['basic-nodes-demo'],
    },
    name: 'insert-toolbar-button',
    title: 'Insert Toolbar Button',
    type: component,
  },
  {
    description: 'A menu for controlling text line spacing.',
    files: [
      {
        path: 'components/editor/line-height-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/line-height' }],
      examples: ['line-height-demo'],
    },
    name: 'line-height-toolbar-button',
    title: 'Line Height Toolbar Button',
    type: component,
  },
  {
    description:
      'A popover toolbar control for paragraph borders (top, bottom, left, right, between, width, dash style, color, padding) and full-width paragraph shading.',
    files: [
      {
        path: 'components/editor/paragraph-border-toolbar-button.tsx',
        type: component,
      },
    ],
    name: 'paragraph-border-toolbar-button',
    title: 'Paragraph Border Toolbar Button',
    type: component,
  },
  {
    description: 'A toolbar control for link management.',
    files: [
      { path: 'components/editor/link-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/link' }],
      examples: ['link-demo'],
    },
    name: 'link-toolbar-button',
    title: 'Link Toolbar Button',
    type: component,
  },
  {
    description: 'A toolbar control for basic text formatting.',
    files: [
      { path: 'components/editor/mark-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/basic-marks' }],
      examples: ['basic-marks-demo'],
    },
    name: 'mark-toolbar-button',
    title: 'Mark Toolbar Button',
    type: component,
  },
  {
    description: 'A toolbar interface for media settings.',
    files: [{ path: 'components/editor/media-toolbar.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-toolbar',
    registryDependencies: ['@plate/media-preview-dialog'],
    title: 'Media Toolbar',
    type: component,
  },
  {
    dependencies: ['use-file-picker@2.1.2'],
    description: 'Toolbar button for inserting and managing media.',
    files: [
      { path: 'components/editor/media-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-toolbar-button',
    registryDependencies: ['@plate/upload'],
    title: 'Media Toolbar Button',
    type: component,
  },
  {
    description:
      'A menu for switching between editor modes and deciding suggestions in the selection, by author, or all at once.',
    files: [
      { path: 'components/editor/mode-toolbar-button.tsx', type: component },
    ],
    meta: {
      examples: ['basic-nodes-demo'],
    },
    name: 'mode-toolbar-button',
    registryDependencies: ['@plate/suggestion'],
    title: 'Mode Toolbar Button',
    type: component,
  },
  {
    description:
      'Zero-native-code typed JSON postMessage bridge and host controller for embedding a Plate WebView editor inside Expo, React Native, SwiftUI, Android, or Flutter.',
    files: [
      { path: 'components/editor/mobile-webview-bridge.ts', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/mobile', title: 'Mobile WebView' }],
      examples: ['mobile-webview-bridge-demo'],
    },
    name: 'mobile-webview-bridge',
    title: 'Mobile WebView Bridge',
    type: component,
  },
  {
    description: 'A menu for additional text formatting options.',
    files: [
      { path: 'components/editor/more-toolbar-button.tsx', type: component },
    ],
    meta: {
      examples: ['basic-marks-demo'],
    },
    name: 'more-toolbar-button',
    title: 'More Toolbar Button',
    type: component,
  },
  {
    description: 'A resizable wrapper with resize handles.',
    files: [{ path: 'components/editor/resize-handle.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/api/utils' }],
      examples: ['media-demo'],
    },
    name: 'resize-handle',
    title: 'Resize Handle',
    type: component,
  },
  {
    description: 'A menu for table manipulation and formatting.',
    files: [
      { path: 'components/editor/table-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/table' }],
      examples: ['table-demo'],
    },
    name: 'table-toolbar-button',
    title: 'Table Toolbar Button',
    type: component,
  },
  {
    description: 'A toolbar button for wrapping or unwrapping Details blocks.',
    files: [
      { path: 'components/editor/details-toolbar-button.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/details' }],
      examples: ['details-demo'],
    },
    name: 'details-toolbar-button',
    title: 'Details Toolbar Button',
    type: component,
  },
  {
    description: 'A menu for converting between different block types.',
    files: [
      {
        path: 'components/editor/turn-into-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      examples: ['basic-nodes-demo'],
    },
    name: 'turn-into-toolbar-button',
    title: 'Turn Into Toolbar Button',
    type: component,
  },
  {
    description:
      'Copied sync selection highlights, carets, and AI status pills.',
    files: [
      { path: 'components/editor/remote-cursor-overlay.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/sync' }],
      examples: ['collaboration-demo'],
    },
    name: 'remote-cursor-overlay',
    title: 'Remote Cursor Overlay',
    type: component,
  },
  {
    description:
      'Pure-CSS middle truncation preserving filename extensions, version suffixes, and leaf paths without JS layout measurement.',
    files: [{ path: 'components/editor/middle-truncate.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'middle-truncate',
    title: 'Middle Truncate',
    type: component,
  },
  {
    description:
      'Minimal monochrome Plate AI mark (Plate horizontal bar plus two expressive eyes) with eight live states.',
    files: [{ path: 'components/editor/plate-ai-icon.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['ai-demo'],
    },
    name: 'plate-ai-icon',
    title: 'Plate AI Icon',
    type: component,
  },
  {
    description:
      'Solo AI caret and activity status pill for editors without SyncPlugin.',
    files: [{ path: 'components/editor/ai-caret.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/ai' }],
      examples: ['ai-demo'],
    },
    name: 'ai-caret',
    title: 'AI Caret',
    type: component,
  },
  {
    description:
      'Shared outlined status pill with a desktop state dot and distinct non-color mobile state glyphs below md.',
    files: [
      { path: 'components/editor/artifact-status-pill.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/sync' }],
      examples: ['collaboration-demo'],
    },
    name: 'artifact-status-pill',
    title: 'Artifact Status Pill',
    type: component,
  },
  {
    description:
      'Compact sync status badge showing connection state, queue depth, active grant restrictions, and inline recovery when stopped.',
    files: [
      { path: 'components/editor/sync-status-indicator.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/sync' }],
      examples: ['collaboration-demo'],
    },
    name: 'sync-status-indicator',
    title: 'Sync Status Indicator',
    type: component,
  },
  {
    description:
      'Locked block card and inline pill fallback for opaque unknown elements preserved under unknown: preserve.',
    files: [{ path: 'components/editor/unknown-element.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/collaboration' }],
    },
    name: 'unknown-element',
    title: 'Unknown Element',
    type: component,
  },
  {
    description: 'Provider-neutral context menu behavior for Plate UI.',
    files: [
      {
        path: 'bases/ui-sdk/context-menu.tsx',
        target: '@components/editor/context-menu.tsx',
        type: component,
      },
    ],
    name: 'editor-context-menu',
    title: 'Editor Context Menu',
    type: component,
  },
  {
    description: 'Provider-neutral dropdown menu behavior for Plate UI.',
    files: [
      {
        path: 'bases/ui-sdk/dropdown-menu.tsx',
        target: '@components/editor/dropdown-menu.tsx',
        type: component,
      },
    ],
    name: 'editor-dropdown-menu',
    title: 'Editor Dropdown Menu',
    type: component,
  },
  {
    description: 'Provider-neutral tooltip adapter for Plate UI.',
    files: [
      {
        path: 'bases/ui-sdk/tooltip.tsx',
        target: '@components/editor/tooltip.tsx',
        type: component,
      },
    ],
    name: 'editor-tooltip',
    title: 'Editor Tooltip',
    type: component,
  },
  {
    description: "Command palette parts on each base's own shadcn command.",
    files: [
      {
        path: 'bases/ui-sdk/command.tsx',
        target: '@components/editor/command.tsx',
        type: component,
      },
    ],
    name: 'editor-command',
    title: 'Editor Command',
    type: component,
  },
  {
    description:
      'Opt-in WebMCP chrome tool bridge registering @ui-sdk/react snapshot, query, and act tools on document.modelContext beside Plate document tools.',
    files: [{ path: 'components/editor/chrome-webmcp.ts', type: component }],
    name: 'chrome-webmcp',
    title: 'Chrome WebMCP Bridge',
    type: component,
  },
  {
    description:
      'Shared menu close-focus lifecycle and outside-press guard for Plate UI.',
    files: [
      { path: 'components/editor/menu-close-focus.tsx', type: component },
    ],
    name: 'menu-close-focus',
    title: 'Menu Close Focus',
    type: component,
  },
  {
    description:
      'A customizable toolbar component with various button styles and group',
    files: [
      {
        path: 'bases/ui-sdk/toolbar.tsx',
        target: '@components/editor/toolbar.tsx',
        type: component,
      },
    ],
    name: 'toolbar',
    title: 'Toolbar',
    type: component,
  },
  {
    description:
      'Shared block type labels, block link copy, and metadata footer for block menus and mobile action sheets.',
    files: [{ path: 'components/editor/block-meta.tsx', type: component }],
    name: 'block-meta',
    title: 'Block Meta',
    type: component,
  },
  {
    description: 'A toolbar button for toggling suggestion mode in the editor.',
    files: [
      {
        path: 'components/editor/suggestion-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/suggestion' }],
    },
    name: 'suggestion-toolbar-button',
    registryDependencies: ['@plate/suggestion'],
    title: 'Suggestion Toolbar Button',
    type: component,
  },
];

export const editorNodes: Registry['items'] = [
  {
    description: 'List components.',
    files: [{ path: 'components/editor/block-list.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/list' }],
      examples: ['list-demo'],
    },
    name: 'block-list',
    title: 'List',
    type: component,
  },
  {
    description: 'A quote component for block quotes.',
    files: [{ path: 'components/editor/blockquote.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/basic-blocks' }],
      examples: ['basic-blocks-demo'],
    },
    name: 'blockquote',
    title: 'Blockquote',
    type: component,
  },
  {
    description: 'An inline component for code snippets.',
    files: [{ path: 'components/editor/code.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/basic-marks' }],
      examples: ['basic-marks-demo'],
    },
    name: 'code',
    title: 'Code',
    type: component,
  },
  {
    description: 'A toolbar button for inserting and editing equations.',
    files: [
      {
        path: 'components/editor/equation-toolbar-button.tsx',
        type: component,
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
    type: component,
  },
  {
    description:
      'A dropdown toolbar button for selecting and clearing font family.',
    files: [
      {
        path: 'components/editor/font-family-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/font' }],
      examples: ['font-demo'],
    },
    name: 'font-family-toolbar-button',
    title: 'Font Family Toolbar Button',
    type: component,
  },
  {
    description: 'A toolbar control for adjusting font size.',
    files: [
      {
        path: 'components/editor/font-size-toolbar-button.tsx',
        type: component,
      },
    ],
    meta: {
      docs: [{ route: '/docs/font' }],
      examples: ['font-demo'],
    },
    name: 'font-size-toolbar-button',
    title: 'Font Size Toolbar Button',
    type: component,
  },
  {
    description: 'A heading with multiple level support.',
    files: [{ path: 'components/editor/heading.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/basic-blocks' }],
      examples: ['basic-blocks-demo'],
    },
    name: 'heading',
    title: 'Heading',
    type: component,
  },
  {
    description: 'A text highlighter with customizable colors.',
    files: [{ path: 'components/editor/highlight.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/basic-marks' }],
      examples: ['basic-marks-demo'],
    },
    name: 'highlight',
    title: 'Highlight',
    type: component,
  },
  {
    description: 'A horizontal rule component with focus states.',
    files: [{ path: 'components/editor/horizontal-rule.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/basic-blocks' }],
      examples: ['basic-blocks-demo'],
    },
    name: 'horizontal-rule',
    title: 'Horizontal Rule',
    type: component,
  },
  {
    description:
      'Image element with lazy loading, resizing capabilities, and optional caption.',
    files: [
      { path: 'components/editor/media-image.tsx', type: component },
      { path: 'components/editor/media-image-crop.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/media' }, { route: '/docs/api/utils' }],
      examples: ['media-demo'],
    },
    name: 'media-image',
    title: 'Media Image',
    type: component,
  },
  {
    description: 'A modal component for previewing and manipulating images.',
    files: [
      { path: 'components/editor/media-preview-dialog.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-preview-dialog',
    title: 'Media Preview Dialog',
    type: component,
  },
  {
    description:
      'A dialog for inserting an image, video, audio, file or embed by URL.',
    files: [
      { path: 'components/editor/media-url-dialog.tsx', type: component },
    ],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-url-dialog',
    title: 'Media URL Dialog',
    type: component,
  },
  {
    description: 'A component for styling keyboard shortcuts.',
    files: [{ path: 'components/editor/kbd.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/basic-marks', title: 'Basic Marks' }],
      examples: ['basic-marks-demo'],
    },
    name: 'kbd',
    title: 'Keyboard Input',
    type: component,
  },
  {
    description: 'An audio player component with caption support.',
    files: [{ path: 'components/editor/media-audio.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-audio',
    title: 'Media Audio',
    type: component,
  },
  {
    description:
      'A component for embedded media content with resizing and caption support.',
    files: [{ path: 'components/editor/media-embed.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/media' }, { route: '/docs/api/utils' }],
      examples: ['media-demo'],
    },
    name: 'media-embed',
    title: 'Media Embed',
    type: component,
  },
  {
    description:
      'A file attachment component with download capability and caption.',
    files: [{ path: 'components/editor/media-file.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/media' }],
      examples: ['media-demo'],
    },
    name: 'media-file',
    title: 'Media File',
    type: component,
  },
  {
    description:
      'A video player component with YouTube and file upload support.',
    files: [{ path: 'components/editor/media-video.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/media' }, { route: '/docs/api/utils' }],
      examples: ['media-demo'],
    },
    name: 'media-video',
    title: 'Media Video',
    type: component,
  },
  {
    dependencies: [],
    description: 'A paragraph block with background color support.',
    files: [{ path: 'components/editor/paragraph.tsx', type: component }],
    meta: {
      docs: [{ route: '/docs/basic-blocks' }],
      examples: ['basic-blocks-demo'],
    },
    name: 'paragraph',
    title: 'Paragraph',
    type: component,
  },
  {
    description: 'Chat message bubble primitive for the agent sidebar.',
    files: [{ path: 'components/editor/bubble.tsx', type: component }],
    name: 'bubble',
    title: 'Bubble',
    type: component,
  },
  {
    description:
      'Inline tool and status marker primitive for the agent sidebar.',
    files: [{ path: 'components/editor/marker.tsx', type: component }],
    name: 'marker',
    title: 'Marker',
    type: component,
  },
  {
    dependencies: [],
    description: 'Chat message layout primitive for the agent sidebar.',
    files: [{ path: 'components/editor/message.tsx', type: component }],
    name: 'message',
    title: 'Message',
    type: component,
  },
  {
    description:
      'Auto-scrolling chat viewport primitive for the agent sidebar.',
    files: [
      { path: 'components/editor/message-scroller.tsx', type: component },
    ],
    name: 'message-scroller',
    title: 'Message Scroller',
    type: component,
  },
];

export const registryEditor: Registry['items'] = [
  ...editorComponents,
  ...registrySurfaces,
  ...editorNodes,
];
