import type { Registry } from 'shadcn/schema';

export const registryBlocks: Registry['items'] = [
  {
    categories: ['Editors'],
    description: 'A lossless CommonMark + GFM Markdown editor',
    files: [
      {
        path: 'blocks/editor-markdown/page.tsx',
        target: 'app/editor/page.tsx',
        type: 'registry:page',
      },
      {
        path: 'blocks/editor-markdown/components/editor/markdown-editor.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-markdown',
    type: 'registry:block',
  },
  {
    categories: ['Editors'],
    description: 'An AI chat and agent prompt composer',
    files: [
      {
        path: 'blocks/editor-prompt/page.tsx',
        target: 'app/editor/page.tsx',
        type: 'registry:page',
      },
      {
        path: 'blocks/editor-prompt/components/editor/prompt-composer.tsx',
        type: 'registry:component',
      },
      {
        path: 'blocks/editor-prompt/components/editor/prompt-composer-context.tsx',
        type: 'registry:component',
      },
      {
        path: 'blocks/editor-prompt/components/editor/prompt-composer-defaults.tsx',
        type: 'registry:component',
      },
      {
        path: 'blocks/editor-prompt/components/editor/prompt-composer-messages.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-prompt',
    type: 'registry:block',
  },
  {
    categories: ['Editors'],
    description: 'A compact comment box with mentions, emoji, and attachments',
    files: [
      {
        path: 'blocks/editor-comment/page.tsx',
        target: 'app/editor/page.tsx',
        type: 'registry:page',
      },
      {
        path: 'blocks/editor-comment/components/editor/comment-editor.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-comment',
    type: 'registry:block',
  },
  {
    categories: ['Editors'],
    description:
      'A paginated document editor with ruler, headers, footers, and export',
    files: [
      {
        path: 'blocks/editor-paged/page.tsx',
        target: 'app/editor/page.tsx',
        type: 'registry:page',
      },
      {
        path: 'blocks/editor-paged/components/editor/paged-editor.tsx',
        type: 'registry:component',
      },
      {
        path: 'blocks/editor-paged/components/editor/paged-editor-value.ts',
        type: 'registry:component',
      },
    ],
    name: 'editor-paged',
    type: 'registry:block',
  },
  {
    categories: ['Editors'],
    description: 'An AI editor',
    files: [
      {
        path: 'blocks/editor-ai/page.tsx',
        target: 'app/editor/page.tsx',
        type: 'registry:page',
      },
      {
        path: 'blocks/editor-ai/components/editor/rich-text-editor.tsx',
        type: 'registry:component',
      },
      {
        path: 'blocks/editor-ai/components/editor/rich-text-editor-value.ts',
        type: 'registry:component',
      },
    ],
    name: 'editor-ai',
    type: 'registry:block',
  },
  {
    categories: ['Editors'],
    dependencies: [],
    description: 'A multi-select editor',
    files: [
      {
        path: 'blocks/editor-select/page.tsx',
        target: 'app/editor/page.tsx',
        type: 'registry:page',
      },
    ],
    meta: {
      descriptionSrc: '/docs/multi-select',
    },
    name: 'editor-select',
    type: 'registry:block',
  },
  {
    categories: ['Editors'],
    description: 'A basic editor',
    files: [
      {
        path: 'blocks/editor-basic/page.tsx',
        target: 'app/editor/page.tsx',
        type: 'registry:page',
      },
      {
        path: 'blocks/editor-basic/components/editor/rich-text-editor.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-basic',
    type: 'registry:block',
  },
  {
    categories: ['Serializers'],
    files: [
      {
        path: 'blocks/html-export/page.tsx',
        target: 'app/html/page.tsx',
        type: 'registry:page',
      },
      {
        path: 'components/editor/html-export.tsx',
        type: 'registry:component',
      },
      {
        path: 'blocks/html-export/components/editor/html-export-value.ts',
        type: 'registry:component',
      },
    ],
    meta: {
      rsc: true,
    },
    name: 'html-export',
    type: 'registry:block',
  },
];
