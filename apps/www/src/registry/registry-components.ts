import type { Registry } from 'shadcn/schema';

import { registryFeatures } from './registry-features';

const registryApi: Registry['items'] = [
  {
    dependencies: ['@ai-sdk/gateway@4', 'ai@7', 'zod'],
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
    dependencies: ['@ai-sdk/gateway@4', 'ai@7'],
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
    dependencies: ['@ai-sdk/gateway@4', 'ai@7', 'zod'],
    description:
      'API route that reads handwritten ink passage images into structured document edits, comments, and answers.',
    files: [
      {
        path: 'app/api/ai/ink-digitize/route.ts',
        target: 'app/api/ai/ink-digitize/route.ts',
        type: 'registry:file',
      },
      {
        path: 'app/api/ai/ink-digitize/ink-digitize-route.ts',
        target: 'app/api/ai/ink-digitize/ink-digitize-route.ts',
        type: 'registry:file',
      },
    ],
    name: 'ink-digitize-api',
    title: 'Ink Digitize API',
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
    dependencies: ['platejs'],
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
    dependencies: ['@ai-sdk/react@4', 'ai@7', 'platejs', 'sonner'],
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
    dependencies: ['platejs'],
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
    dependencies: ['platejs'],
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
    dependencies: ['@ai-sdk/mcp@2', 'platejs'],
    description:
      'Registers editor agent tools on the browser WebMCP context and an in-memory one for in-app agents.',
    files: [
      {
        path: 'components/editor/webmcp.ts',
        type: 'registry:component',
      },
    ],
    name: 'webmcp',
    type: 'registry:component',
  },
];
