import type { Registry } from 'shadcn/schema';

export const registryStaticFeatures: Registry['items'] = [
  {
    files: [
      {
        path: 'components/editor/basic-blocks-spec.ts',
        type: 'registry:component',
      },
    ],
    name: 'basic-blocks-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/basic-marks-spec.ts',
        type: 'registry:component',
      },
    ],
    name: 'basic-marks-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/callout-shell.tsx',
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
        path: 'components/editor/code-block-shell.tsx',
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
        path: 'components/editor/column-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'column-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/database-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'database-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/date-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'date-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/field-shell.tsx',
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
        path: 'components/editor/footnote-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'footnote-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/indent-config.ts',
        type: 'registry:component',
      },
    ],
    name: 'indent-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/link-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'link-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/lock-config.ts',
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
        path: 'components/editor/list-shell.tsx',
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
        path: 'components/editor/math-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'math-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/media-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'media-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/mention-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'mention-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/reference-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'reference-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/table-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'table-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/toc-shell.tsx',
        type: 'registry:component',
      },
    ],
    name: 'toc-static',
    type: 'registry:component',
  },
  {
    files: [
      {
        path: 'components/editor/details-shell.tsx',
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
  {
    description:
      'Zero-JS server renderer for branch review inbox folder trees, write-set policy badges, and open cross-doc review comments.',
    files: [],
    meta: {
      docs: [{ route: '/docs/diff', title: 'Diff' }],
      examples: ['branch-review-inbox-demo'],
    },
    name: 'workspace-branch-inbox-static',
    registryDependencies: ['@plate/workspace-branch-inbox'],
    title: 'Workspace Branch Inbox Static',
    type: 'registry:component',
  },
];
