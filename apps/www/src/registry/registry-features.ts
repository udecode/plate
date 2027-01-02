import type { Registry } from 'shadcn/schema';

import { registryStaticFeatures } from './registry-static-features';

export { registryStaticFeatures };

const component = 'registry:component';

export const registryFeatures: Registry['items'] = [
  ...registryStaticFeatures,
  {
    files: [
      { path: 'components/editor/ai-kit-core.tsx', type: component },
      { path: 'components/editor/ai-lazy-kit.tsx', type: component },
      { path: 'components/editor/ai-lazy-runtime.tsx', type: component },
      { path: 'components/editor/lazy-kit-helpers.tsx', type: component },
      { path: 'components/editor/ai.tsx', type: component },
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
      { path: 'components/editor/block-menu.tsx', type: 'registry:component' },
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
      'Shared streaming Markdown renderer with memoized completed prefix blocks, MarkdownStream tail parsing, InertRemoteMediaPlugin, currency-safe math, and live end-dot anchoring.',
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
    type: component,
  },
  {
    files: [
      { path: 'components/editor/code-block.tsx', type: component },
      {
        path: 'components/editor/code-block-highlight.ts',
        type: component,
      },
      {
        path: 'components/editor/code-block-lowlight.ts',
        type: component,
      },
    ],
    name: 'code-block',
    type: component,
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
      { path: 'components/editor/code-block-codemirror.tsx', type: component },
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
    files: [{ path: 'components/editor/column.tsx', type: component }],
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
      { path: 'components/editor/comment.tsx', type: component },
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
      { path: 'components/editor/discussion.tsx', type: component },
      { path: 'components/editor/discussion-panel-model.tsx', type: component },
      { path: 'components/editor/discussion-popover.tsx', type: component },
      { path: 'components/editor/discussion-sheet.tsx', type: component },
      {
        path: 'components/editor/discussion-shared.ts',
        type: 'registry:lib',
      },
      { path: 'components/editor/discussion-store.tsx', type: component },
      {
        path: 'components/editor/discussion-suggestion-card.tsx',
        type: component,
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
      { path: 'components/editor/floating-discussion.tsx', type: component },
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
      { path: 'components/editor/find.tsx', type: 'registry:component' },
      {
        path: 'components/editor/find-commands.ts',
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
      { path: 'components/editor/dnd.tsx', type: component },
      { path: 'components/editor/block-handle-menu.tsx', type: component },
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
      { path: 'components/editor/create-editor-kit.ts', type: component },
      { path: 'components/editor/media-lazy-kit.tsx', type: component },
      { path: 'components/editor/plugins.ts', type: component },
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
      {
        path: 'components/editor/live-markdown-delimiters.ts',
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
      {
        path: 'components/editor/link-commands.ts',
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
      {
        path: 'components/editor/mention-sources.tsx',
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
      { path: 'components/editor/slash.tsx', type: component },
      { path: 'components/editor/slash-kit.tsx', type: component },
      { path: 'components/editor/slash-commands.tsx', type: component },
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
      {
        path: 'components/editor/suggestion-pill-placement.ts',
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
      {
        path: 'components/editor/suggestion-review-queue.ts',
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
      {
        path: 'components/editor/table-menus.tsx',
        type: 'registry:component',
      },
      {
        path: 'components/editor/table-spec.ts',
        type: 'registry:lib',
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
        path: 'components/editor/ai-block-shell.tsx',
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
        path: 'components/editor/web-bookmark-shell.tsx',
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
        path: 'components/editor/breadcrumb-shell.tsx',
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
];
