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
    dependencies: [],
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
        path: 'examples/values/align-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/basic-blocks-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/basic-marks-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/column-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/date-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/equation-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/font-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/indent-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/line-height-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/link-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/list-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/media-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/mention-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/suggestion-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/table-value.tsx',
        type: 'registry:example',
      },
      {
        path: 'examples/values/toc-value.tsx',
        type: 'registry:example',
      },
    ],
    meta: {
      rsc: true,
    },
    name: 'html-export',
    type: 'registry:block',
  },
];
