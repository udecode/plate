import type { Registry } from 'shadcn/schema';

import { registryFeatures } from './registry-features';

const registryApi: Registry['items'] = [
  {
    dependencies: ['@ai-sdk/gateway@4', 'ai@7', 'zod@4'],
    files: [
      {
        path: 'app/api/ai/command/route.ts',
        target: 'app/api/ai/command/route.ts',
        type: 'registry:file',
      },
    ],
    name: 'ai-api',
    registryDependencies: ['@plate/copilot-api'],
    type: 'registry:file',
  },
  {
    dependencies: ['@ai-sdk/gateway@4', 'ai@7', 'zod@4'],
    files: [
      {
        path: 'app/api/ai/copilot/route.ts',
        target: 'app/api/ai/copilot/route.ts',
        type: 'registry:file',
      },
    ],
    name: 'copilot-api',
    type: 'registry:file',
  },
  {
    dependencies: ['files-sdk@3.2.0'],
    files: [{ path: 'lib/files.ts', type: 'registry:lib' }],
    name: 'files-api',
    type: 'registry:lib',
    title: 'Files Gateway',
  },
  {
    dependencies: [
      '@aws-sdk/client-s3',
      '@aws-sdk/lib-storage',
      '@aws-sdk/s3-presigned-post',
      '@aws-sdk/s3-request-presigner',
      'files-sdk@3.2.0',
    ],
    description: 'Files SDK upload gateway backed by Cloudflare R2.',
    files: [
      {
        path: 'app/api/files/route.ts',
        target: 'app/api/files/route.ts',
        type: 'registry:file',
      },
    ],
    name: 'upload-r2',
    registryDependencies: ['@plate/upload'],
    type: 'registry:file',
    title: 'Upload with R2',
    meta: { docs: [{ route: '/docs/upload' }] },
  },
  {
    dependencies: [
      '@aws-sdk/client-s3',
      '@aws-sdk/lib-storage',
      '@aws-sdk/s3-presigned-post',
      '@aws-sdk/s3-request-presigner',
      'files-sdk@3.2.0',
    ],
    description: 'Files SDK upload gateway backed by Amazon S3.',
    files: [
      {
        path: 'app/api/files/s3-route.ts',
        target: 'app/api/files/route.ts',
        type: 'registry:file',
      },
    ],
    name: 'upload-s3',
    registryDependencies: ['@plate/upload'],
    type: 'registry:file',
    title: 'Upload with S3',
    meta: { docs: [{ route: '/docs/upload' }] },
  },
];

export const registryComponents: Registry['items'] = [
  ...registryFeatures,
  ...registryApi,
  {
    files: [
      {
        path: 'components/editor/settings-dialog.tsx',
        type: 'registry:component',
      },
    ],
    name: 'settings-dialog',
    registryDependencies: ['@plate/ai'],
    type: 'registry:component',
  },
  {
    dependencies: ['@ai-sdk/react@4', 'ai@7'],
    description:
      'Inline Ask AI chat that streams AI drafts, suggestions and comments into the editor.',
    files: [
      {
        path: 'components/editor/use-chat.ts',
        type: 'registry:component',
      },
    ],
    name: 'use-chat',
    type: 'registry:component',
  },
  {
    description:
      'Shared AI model catalog, config store and workspace handoff context with zero platejs/ai imports.',
    files: [
      {
        path: 'components/editor/ai-models.ts',
        type: 'registry:component',
      },
    ],
    name: 'ai-models',
    type: 'registry:component',
  },
  {
    description:
      'Shared AI visibility lens helpers over platejs/ai for reading and serializing editor content.',
    files: [
      {
        path: 'components/editor/ai-lens.ts',
        type: 'registry:component',
      },
    ],
    name: 'ai-lens',
    type: 'registry:component',
  },
  {
    description:
      'Shared AI route, gateway key, model and visibility filter for every AI request.',
    files: [
      {
        path: 'components/editor/ai-config.ts',
        type: 'registry:component',
      },
    ],
    name: 'ai-config',
    type: 'registry:component',
  },
  {
    description:
      'Placeholder card that keeps pending or untrusted remote media from loading.',
    files: [
      {
        path: 'components/editor/inert-remote-media.tsx',
        type: 'registry:component',
      },
    ],
    name: 'inert-remote-media',
    type: 'registry:component',
  },
  {
    description:
      'Popover parts whose trigger takes the same `render` prop on every base.',
    files: [
      {
        path: 'bases/ui-sdk/popover.tsx',
        target: '@components/editor/popover.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-popover',
    title: 'Editor Popover',
    type: 'registry:component',
  },
  {
    description:
      'Dialog parts whose trigger and close take the same `render` prop on every base.',
    files: [
      {
        path: 'bases/ui-sdk/dialog.tsx',
        target: '@components/editor/dialog.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-dialog',
    title: 'Editor Dialog',
    type: 'registry:component',
  },
  {
    description:
      'Sheet parts whose trigger and close take the same `render` prop on every base.',
    files: [
      {
        path: 'bases/ui-sdk/sheet.tsx',
        target: '@components/editor/sheet.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-sheet',
    title: 'Editor Sheet',
    type: 'registry:component',
  },
  {
    description: "Date chip calendar on each base's own shadcn calendar.",
    files: [
      {
        path: 'bases/ui-sdk/date-calendar.tsx',
        target: '@components/editor/date-calendar.tsx',
        type: 'registry:component',
      },
    ],
    name: 'editor-date-calendar',
    title: 'Editor Date Calendar',
    type: 'registry:component',
  },
];
