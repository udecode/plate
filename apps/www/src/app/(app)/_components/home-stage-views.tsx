'use client';

import dynamic from 'next/dynamic';

import { PlaygroundPreview } from '@/components/playground-preview';
import type { PlaygroundPreviewData } from '@/lib/playground-preview-data';
import type { TemplateAppId } from '@/lib/template-demos';
import { cn } from '@/lib/utils';

import { HOME_STAGE_BODY_HEIGHT, type HomeAppId } from './home-apps';

function ViewSkeleton() {
  return (
    <div
      aria-hidden
      className={cn('flex flex-col bg-background', HOME_STAGE_BODY_HEIGHT)}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b bg-muted/40 px-3">
        <div className="h-4 w-12 animate-pulse rounded bg-foreground/10 motion-reduce:animate-none" />
        <div className="h-4 w-px bg-border" />
        <div className="h-4 w-20 animate-pulse rounded bg-foreground/10 motion-reduce:animate-none" />
        <div className="h-4 w-16 animate-pulse rounded bg-foreground/[0.08] motion-reduce:animate-none" />
        <div className="ml-auto h-4 w-14 animate-pulse rounded bg-foreground/[0.08] motion-reduce:animate-none" />
      </div>
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-3.5 px-6 pt-8 sm:px-10">
        <div className="h-6 w-2/5 animate-pulse rounded-md bg-foreground/10 motion-reduce:animate-none" />
        <div className="h-3.5 w-3/4 animate-pulse rounded bg-foreground/[0.08] motion-reduce:animate-none" />
        <div className="mt-2 space-y-2.5">
          <div className="h-3.5 w-full animate-pulse rounded bg-foreground/[0.07] motion-reduce:animate-none" />
          <div className="h-3.5 w-11/12 animate-pulse rounded bg-foreground/[0.07] motion-reduce:animate-none" />
          <div className="h-3.5 w-4/5 animate-pulse rounded bg-foreground/[0.07] motion-reduce:animate-none" />
        </div>
      </div>
    </div>
  );
}

const LazyPagedView = dynamic(
  () => import('./home-paged-view').then((mod) => mod.HomePagedView),
  { loading: ViewSkeleton, ssr: false }
);
const LazyPromptView = dynamic(
  () => import('./home-prompt-view').then((mod) => mod.HomePromptView),
  { loading: ViewSkeleton, ssr: false }
);
const LazyMarkdownView = dynamic(
  () => import('./home-markdown-view').then((mod) => mod.HomeMarkdownView),
  { loading: ViewSkeleton, ssr: false }
);
const LazyCommentView = dynamic(
  () => import('./home-comment-view').then((mod) => mod.HomeCommentView),
  { loading: ViewSkeleton, ssr: false }
);
const LazyBasicView = dynamic(
  () => import('./home-basic-view').then((mod) => mod.HomeBasicView),
  { loading: ViewSkeleton, ssr: false }
);

export function StageView({
  app,
  playgroundPreviewData,
}: {
  app: Exclude<HomeAppId, TemplateAppId | 'docs' | 'overview'>;
  playgroundPreviewData: PlaygroundPreviewData | null;
}) {
  switch (app) {
    case 'basic': {
      return <LazyBasicView />;
    }
    case 'comment': {
      return <LazyCommentView />;
    }
    case 'markdown': {
      return <LazyMarkdownView />;
    }
    case 'paged': {
      return <LazyPagedView />;
    }
    case 'prompt': {
      return <LazyPromptView />;
    }
    default: {
      return playgroundPreviewData ? (
        <div className="p-2 md:p-3">
          <PlaygroundPreview {...playgroundPreviewData} />
        </div>
      ) : null;
    }
  }
}
