import type { Registry } from 'shadcn/schema';

export const registryHooks: Registry['items'] = [
  {
    files: [{ path: 'hooks/use-has-block.ts', type: 'registry:hook' }],
    name: 'use-has-block',
    type: 'registry:hook',
  },
  {
    files: [{ path: 'hooks/use-review-document.ts', type: 'registry:hook' }],
    name: 'use-review-document',
    type: 'registry:hook',
  },
  {
    files: [{ path: 'hooks/use-document-preview.ts', type: 'registry:hook' }],
    name: 'use-document-preview',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-bottom-pin.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-bottom-pin',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-file-attachments.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-file-attachments',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-floating-rect.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-floating-rect',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-horizontal-scroll-fades.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-horizontal-scroll-fades',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-visible-anchor.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-visible-anchor',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-object-url.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-object-url',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-debounce.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-debounce',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-mobile.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-mobile',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-mounted.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-mounted',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-shortcut-props.tsx',
        type: 'registry:hook',
      },
    ],
    name: 'use-shortcut-props',
    type: 'registry:hook',
  },
  {
    files: [
      {
        path: 'hooks/use-title-editor-navigation.ts',
        type: 'registry:hook',
      },
    ],
    name: 'use-title-editor-navigation',
    type: 'registry:hook',
  },
];
