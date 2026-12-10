'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  CopyIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import Link from 'next/link';
import * as React from 'react';

import { copyToClipboardWithMeta } from '@/components/copy-button';
import { PlaygroundPreview } from '@/components/playground-preview';
import { TemplateEmbedFrame } from '@/components/template-embed-modal';
import { Button } from '@/components/ui/button';
import type { PlaygroundPreviewData } from '@/lib/playground-preview-data';
import { TEMPLATE_DEMOS } from '@/lib/template-demos';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  getHomeApp,
  HOME_STAGE_BODY_HEIGHT,
  HOME_STARTERS,
  HomeAppMark,
  HomeDocsPresenceStack,
  type HomeAppId,
  type HomeLocale,
  isHomeAppId,
  isHomeProApp,
} from './home-apps';
import { HomeBento } from './home-bento';
import { HomeDock } from './home-dock';

const COPY = {
  cn: {
    back: '概览',
    blocked: '剪贴板被阻止',
    copied: '已复制',
    copyCommand: '复制安装命令',
    create: '打开构建器',
    editing: '2 人在线',
    install: '复制安装命令',
    newTab: '新标签页打开',
    pricing: 'Pro 定价',
  },
  en: {
    back: 'Overview',
    blocked: 'Clipboard blocked',
    copied: 'Copied',
    copyCommand: 'Copy install command',
    create: 'Open in Builder',
    editing: '2 editing',
    install: 'Copy install',
    newTab: 'Open in new tab',
    pricing: 'Pro pricing',
  },
} as const;

function ViewSkeleton() {
  return (
    <div
      aria-hidden
      className={cn(
        'animate-pulse bg-muted/40 motion-reduce:animate-none',
        HOME_STAGE_BODY_HEIGHT
      )}
    />
  );
}

const LazyPagedView = dynamic(
  () => import('./home-paged-view').then((mod) => mod.HomePagedView),
  { loading: ViewSkeleton, ssr: false }
);
const LazyPromptView = dynamic(
  () => import('./home-starter-views').then((mod) => mod.HomePromptView),
  { loading: ViewSkeleton, ssr: false }
);
const LazyMarkdownView = dynamic(
  () => import('./home-starter-views').then((mod) => mod.HomeMarkdownView),
  { loading: ViewSkeleton, ssr: false }
);
const LazyCommentView = dynamic(
  () => import('./home-starter-views').then((mod) => mod.HomeCommentView),
  { loading: ViewSkeleton, ssr: false }
);
const LazyBasicView = dynamic(
  () => import('./home-starter-views').then((mod) => mod.HomeBasicView),
  { loading: ViewSkeleton, ssr: false }
);

const APP_EVENT = 'home-app-change';

const subscribeApp = (onChange: () => void) => {
  window.addEventListener('popstate', onChange);
  window.addEventListener(APP_EVENT, onChange);

  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(APP_EVENT, onChange);
  };
};

const readApp = () => new URLSearchParams(window.location.search).get('app');

const readServerApp = () => null;

/** The open app lives in `?app=`, so every stage has a link and Back works. */
const useHomeApp = () => {
  const param = React.useSyncExternalStore(
    subscribeApp,
    readApp,
    readServerApp
  );
  const app: HomeAppId = isHomeAppId(param) ? param : 'overview';

  const select = React.useCallback((next: HomeAppId) => {
    const url = new URL(window.location.href);

    if (next === 'overview') url.searchParams.delete('app');
    else url.searchParams.set('app', next);

    window.history.pushState(null, '', url);
    window.dispatchEvent(new Event(APP_EVENT));
  }, []);

  return [app, select] as const;
};

function InstallCommandButton({
  className,
  command,
  locale,
}: {
  className?: string;
  command: string;
  locale: HomeLocale;
}) {
  const copy = COPY[locale];
  const [status, setStatus] = React.useState<'blocked' | 'copied' | 'idle'>(
    'idle'
  );

  React.useEffect(() => {
    if (status === 'idle') return undefined;

    const timeout = window.setTimeout(() => setStatus('idle'), 2000);

    return () => window.clearTimeout(timeout);
  }, [status]);

  return (
    <button
      aria-label={copy.copyCommand}
      className={cn(
        'group inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted motion-reduce:transition-none pointer-coarse:h-9',
        className
      )}
      data-slot="starter-install"
      title={command}
      type="button"
      onClick={async () => {
        setStatus(
          (await copyToClipboardWithMeta(command)) ? 'copied' : 'blocked'
        );
      }}
    >
      <span
        aria-live="polite"
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5',
          status === 'blocked' ? 'text-destructive' : 'text-foreground'
        )}
        role="status"
      >
        {status === 'copied' ? (
          <>
            <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            {copy.copied}
          </>
        ) : status === 'blocked' ? (
          copy.blocked
        ) : (
          <>
            <CopyIcon className="size-3.5 text-muted-foreground group-hover:text-foreground" />
            <span>{copy.install}</span>
          </>
        )}
      </span>
    </button>
  );
}

const BAR_BUTTON =
  'h-7 shrink-0 rounded-md px-2 text-xs shadow-none pointer-coarse:h-9';

function StageBar({
  app,
  locale,
  onBack,
}: {
  app: Exclude<HomeAppId, 'overview'>;
  locale: HomeLocale;
  onBack: () => void;
}) {
  const copy = COPY[locale];
  const meta = getHomeApp(app);
  const starter = HOME_STARTERS.find((item) => item.id === app);
  const registry = starter?.registry ?? 'editor-kit';
  const createHref =
    starter || app === 'playground'
      ? `/create?editor=${starter?.registry ?? 'editor-ai'}`
      : '/create';

  return (
    <header
      className="flex h-11 items-center gap-2 border-b bg-background px-2 sm:px-2.5"
      data-slot="home-stage-bar"
    >
      <Button
        className={cn(BAR_BUTTON, 'gap-1 ps-1 pe-2 text-muted-foreground')}
        size="sm"
        type="button"
        variant="ghost"
        onClick={onBack}
      >
        <ChevronLeftIcon className="size-3.5" />
        <span className="max-sm:sr-only">{copy.back}</span>
      </Button>
      <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
      <div className="flex min-w-0 flex-1 items-center gap-2 ps-1">
        <HomeAppMark
          className={isHomeProApp(app) ? 'size-[18px]' : 'text-foreground'}
          id={app}
        />
        <h2 className="shrink-0 text-sm font-semibold tracking-tight">
          {meta.label[locale]}
        </h2>
        <p className="hidden min-w-0 truncate text-sm text-muted-foreground md:block">
          {meta.value[locale]}
        </p>
        {app === 'docs' && (
          <span className="hidden lg:inline-flex">
            <HomeDocsPresenceStack label={copy.editing} />
          </span>
        )}
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        {isHomeProApp(app) ? (
          <>
            <Button
              asChild
              className={cn(BAR_BUTTON, 'max-sm:hidden')}
              size="sm"
              variant="ghost"
            >
              <Link href={hrefWithLocale('/pricing', locale)}>
                {copy.pricing}
              </Link>
            </Button>
            <Button asChild className={BAR_BUTTON} size="sm" variant="outline">
              <a
                href={TEMPLATE_DEMOS[app].demoHref}
                rel="noreferrer"
                target="_blank"
              >
                {copy.newTab}
                <ArrowUpRightIcon className="size-3.5" />
              </a>
            </Button>
          </>
        ) : (
          <>
            <InstallCommandButton
              className="max-sm:hidden"
              command={`npx shadcn@latest add @plate/${registry}`}
              locale={locale}
            />
            <Button
              asChild
              className={cn(BAR_BUTTON, 'max-sm:hidden')}
              size="sm"
              variant="outline"
            >
              <Link href={hrefWithLocale(createHref, locale)}>
                <span>{copy.create}</span>
                <ArrowRightIcon className="size-3.5" />
              </Link>
            </Button>
          </>
        )}
      </div>
    </header>
  );
}

function StageView({
  app,
  playgroundPreviewData,
}: {
  app: Exclude<HomeAppId, 'docs' | 'overview'>;
  playgroundPreviewData: PlaygroundPreviewData | null;
}) {
  if (isHomeProApp(app)) {
    const template = TEMPLATE_DEMOS[app];

    return (
      <div
        className={cn(
          'relative overflow-hidden bg-background',
          HOME_STAGE_BODY_HEIGHT
        )}
        data-slot="home-stage-embed"
      >
        <Image
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 size-full object-cover object-top opacity-40 blur-[1px] dark:hidden"
          height={760}
          src={template.lightImage}
          width={1200}
        />
        <Image
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 hidden size-full object-cover object-top opacity-40 blur-[1px] dark:block"
          height={760}
          src={template.darkImage}
          width={1200}
        />
        <TemplateEmbedFrame
          className="relative z-10 bg-transparent"
          demoHref={template.demoHref}
          embedOrigin={template.embedOrigin}
          embedUrl={template.embedUrl}
          title={template.name}
        />
      </div>
    );
  }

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

/**
 * The framed stage: a bento overview that any tile or dock icon swaps for one
 * live editor or one inline Pro app.
 */
export function HomeStage({
  locale = 'en',
  playgroundPreviewData,
}: {
  locale?: HomeLocale;
  playgroundPreviewData: PlaygroundPreviewData | null;
}) {
  const [app, selectApp] = useHomeApp();
  const frameRef = React.useRef<HTMLDivElement>(null);
  const bento = app === 'overview' || app === 'docs';

  const open = (next: HomeAppId) => {
    if (next === app) return;

    selectApp(next);

    // Smoothly bring the stage frame under the sticky header on mobile only.
    if (window.matchMedia('(max-width: 767px)').matches) {
      const behavior = window.matchMedia('(prefers-reduced-motion: reduce)')
        .matches
        ? 'auto'
        : 'smooth';

      requestAnimationFrame(() => {
        if (next === 'overview') {
          window.scrollTo({ behavior, top: 0 });
        } else {
          frameRef.current?.scrollIntoView({ behavior, block: 'start' });
        }
      });
    }
  };

  return (
    <section
      className="container-wrapper flex-1 pb-6 md:pb-8"
      data-slot="home-stage"
    >
      <div className="mx-auto w-full max-w-[1400px] pb-4 md:px-3 md:pb-0">
        <div
          ref={frameRef}
          className="scroll-mt-[calc(var(--header-height)+0.5rem)] overflow-clip rounded-2xl border bg-muted/50 shadow-xs dark:bg-muted/20"
          data-slot="home-starter-frame"
          data-starter={app}
        >
          {app !== 'overview' && (
            <StageBar
              app={app}
              locale={locale}
              onBack={() => open('overview')}
            />
          )}
          <div
            // A new key per stage replays the enter motion; Overview and Docs
            // share one so the live Docs editor is never remounted.
            key={bento ? 'bento' : app}
            className="animate-in fade-in-0 slide-in-from-bottom-1 motion-reduce:animate-none"
            data-app={app}
            data-home-preview
            data-slot={bento ? undefined : 'home-starter-canvas'}
          >
            {bento ? (
              <HomeBento
                expanded={app === 'docs'}
                locale={locale}
                onOpen={open}
              />
            ) : (
              <StageView
                app={app}
                playgroundPreviewData={playgroundPreviewData}
              />
            )}
          </div>
        </div>

        <HomeDock active={app} locale={locale} onSelect={open} />
      </div>
    </section>
  );
}
