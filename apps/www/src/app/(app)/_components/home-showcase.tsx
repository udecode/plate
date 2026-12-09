'use client';

import { ArrowRightIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import * as React from 'react';

import { PlaygroundPreview } from '@/components/playground-preview';
import { Button } from '@/components/ui/button';
import type { PlaygroundPreviewData } from '@/lib/playground-preview-data';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { HomeShowcaseMobile } from './home-showcase-mobile';
import {
  HOME_STARTERS,
  type HomeStarterId,
  HomeStartersShowcase,
} from './home-starters-showcase';
import { HomeTemplatesPreview } from './home-templates-preview';

type ShowcaseTab = HomeStarterId | 'overview' | 'playground' | 'templates';

const LazyHomeSink = dynamic(
  () => import('./home-sink').then((mod) => mod.HomeSink),
  {
    loading: () => (
      <div
        aria-hidden
        className="mx-auto h-[1360px] max-w-[1520px] rounded-xl border bg-card/50"
      />
    ),
    ssr: false,
  }
);

const DESKTOP_MEDIA_QUERY = '(min-width: 768px)';

function subscribeDesktop(onChange: () => void) {
  const media = window.matchMedia(DESKTOP_MEDIA_QUERY);

  media.addEventListener('change', onChange);

  return () => media.removeEventListener('change', onChange);
}

function getDesktopSnapshot() {
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function getDesktopServerSnapshot() {
  return false;
}

const COPY = {
  cn: {
    customizeYourEditor: '在 Create 中自定义编辑器',
    overview: '概览',
    playground: '演示',
    tablist: '首页演示',
    templates: '模板',
  },
  en: {
    customizeYourEditor: 'Customize your editor',
    overview: 'Overview',
    playground: 'Playground',
    tablist: 'Homepage showcase',
    templates: 'Templates',
  },
} as const;

function ShowcaseTabButton({
  active,
  children,
  onSelect,
}: {
  active: boolean;
  children: React.ReactNode;
  onSelect: () => void;
}) {
  return (
    <button
      aria-selected={active}
      className={cn(
        'flex h-7 shrink-0 cursor-pointer items-center justify-center rounded-full px-3 text-sm font-medium whitespace-nowrap transition-colors motion-reduce:transition-none pointer-coarse:h-10 pointer-coarse:px-4',
        active
          ? 'bg-muted text-foreground'
          : 'text-muted-foreground hover:text-foreground'
      )}
      data-active={active ? 'true' : undefined}
      role="tab"
      type="button"
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

export function HomeShowcase({
  locale = 'en',
  playgroundPreviewData,
}: {
  locale?: 'cn' | 'en';
  playgroundPreviewData: PlaygroundPreviewData | null;
}) {
  const [tab, setTab] = React.useState<ShowcaseTab>('markdown');
  const isDesktop = React.useSyncExternalStore(
    subscribeDesktop,
    getDesktopSnapshot,
    getDesktopServerSnapshot
  );
  const copy = COPY[locale];
  const starter = HOME_STARTERS.find((item) => item.id === tab);

  const surfaceTabs: ReadonlyArray<{ id: ShowcaseTab; label: string }> = [
    { id: 'overview', label: copy.overview },
    { id: 'templates', label: copy.templates },
    { id: 'playground', label: copy.playground },
  ];

  return (
    <div className="flex flex-1 flex-col">
      <div className="container-wrapper border-b border-border/60 bg-background">
        <div className="container flex max-w-[1600px] px-4 py-2 md:px-6">
          <div
            aria-label={copy.tablist}
            className="-mx-4 no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-4 md:mx-0 md:px-0"
            role="tablist"
          >
            {HOME_STARTERS.map((item) => (
              <ShowcaseTabButton
                key={item.id}
                active={tab === item.id}
                onSelect={() => setTab(item.id)}
              >
                {item.label[locale]}
              </ShowcaseTabButton>
            ))}
            <span
              aria-hidden
              className="mx-1.5 h-4 w-px shrink-0 bg-border/80"
            />
            {surfaceTabs.map((item) => (
              <ShowcaseTabButton
                key={item.id}
                active={tab === item.id}
                onSelect={() => setTab(item.id)}
              >
                {item.label}
              </ShowcaseTabButton>
            ))}
          </div>
        </div>
      </div>

      {starter && (
        <div
          className="relative container-wrapper flex-1 bg-muted/40 py-4 pb-16 md:pt-4 md:pb-20 dark:bg-background"
          data-home-preview
        >
          <div className="container max-w-[1600px] px-4 md:px-6">
            <HomeStartersShowcase
              locale={locale}
              starterId={starter.id}
              onShowTemplates={() => setTab('templates')}
            />
          </div>
        </div>
      )}

      {tab === 'overview' && (
        <div
          className="theme-neutral relative container-wrapper flex-1 overflow-hidden bg-muted p-0 dark:bg-background"
          data-home-preview
        >
          <div
            aria-hidden
            className="absolute inset-x-0 top-0 z-0 h-96 bg-linear-to-b from-background via-muted to-transparent dark:hidden"
          />

          <section className="relative z-10 px-4 pt-4 pb-40 md:hidden">
            <HomeShowcaseMobile
              locale={locale}
              onOpenStarter={(id) => setTab(id)}
            />
          </section>

          <section className="relative z-10 hidden p-6 pb-24 md:block lg:p-8 lg:pb-28">
            {isDesktop ? (
              <LazyHomeSink />
            ) : (
              <div
                aria-hidden
                className="mx-auto h-[1360px] max-w-[1520px] rounded-xl border bg-card/50"
              />
            )}
          </section>

          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex h-44 items-end justify-center bg-linear-to-t from-background via-muted/85 to-transparent pb-8 lg:h-52 dark:via-background/85">
            <Button
              asChild
              className="pointer-events-auto rounded-full shadow-md pointer-coarse:h-10"
              size="sm"
            >
              <Link href={hrefWithLocale('/create', locale)}>
                {copy.customizeYourEditor}
                <ArrowRightIcon className="size-3.5" />
              </Link>
            </Button>
          </div>
        </div>
      )}

      {tab === 'playground' && (
        <div
          className="relative container-wrapper flex-1 bg-muted/40 py-6 pb-16 dark:bg-background"
          data-home-preview
        >
          <div className="container max-w-screen-2xl px-2 md:px-6">
            {playgroundPreviewData && (
              <PlaygroundPreview {...playgroundPreviewData} />
            )}
          </div>
        </div>
      )}

      {tab === 'templates' && (
        <div
          className="relative container-wrapper flex-1 bg-muted/40 py-6 pb-16 md:py-10 dark:bg-background"
          data-home-preview
        >
          <div className="container max-w-screen-2xl px-4 md:px-6">
            <HomeTemplatesPreview locale={locale} />
          </div>
        </div>
      )}
    </div>
  );
}
