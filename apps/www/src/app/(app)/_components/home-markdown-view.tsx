'use client';

import dynamic from 'next/dynamic';
import * as React from 'react';

import { cn } from '@/lib/utils';

import { HOME_STAGE_BODY_HEIGHT } from './home-apps';
import { HOME_MARKDOWN_DOC } from './home-content';
import { EditorSkeleton } from './home-starter-shared';

const LazyMarkdownEditor = dynamic(
  () =>
    import('@/registry/blocks/editor-markdown/components/editor/markdown-editor').then(
      (mod) => mod.MarkdownEditor
    ),
  { loading: EditorSkeleton, ssr: false }
);

export function HomeMarkdownView() {
  const [markdown, setMarkdown] = React.useState(HOME_MARKDOWN_DOC);

  return (
    <LazyMarkdownEditor
      className={cn(
        HOME_STAGE_BODY_HEIGHT,
        'min-h-0 rounded-none border-0 shadow-none'
      )}
      value={markdown}
      onChange={setMarkdown}
    />
  );
}
