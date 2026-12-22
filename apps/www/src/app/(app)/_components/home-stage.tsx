'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronLeftIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import Link from 'next/link';
import * as React from 'react';

import { PlaygroundPreview } from '@/components/playground-preview';
import { TemplateEmbedFrame } from '@/components/template-embed-modal';
import { Button } from '@/components/ui/button';
import type { PlaygroundPreviewData } from '@/lib/playground-preview-data';
import { TEMPLATE_DEMOS, type TemplateAppId } from '@/lib/template-demos';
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
import { HomeCopyButton } from './home-copy-button';
import { HomeDock } from './home-dock';

const COPY = {
  cn: {
    back: '概览',
    create: '打开构建器',
    editing: '2 人在线',
    install: '复制安装命令',
    newTab: '新标签页打开',
    pricing: 'Pro 定价',
  },
  en: {
    back: 'Overview',
    create: 'Open in Builder',
    editing: '2 editing',
    install: 'Copy install',
    newTab: 'Open in new tab',
    pricing: 'Pro pricing',
  },
} as const;

type ProBridge = Readonly<{
  copy: Record<
    HomeLocale,
    Readonly<{ cta: string; prompt: string; shortPrompt: string }>
  >;
  target: TemplateAppId;
}>;

const PRO_BRIDGES: Partial<Record<HomeAppId, ProBridge>> = {
  docs: {
    copy: {
      cn: {
        cta: '体验 Space',
        prompt: '需要嵌套页面、数据库与实时同步？',
        shortPrompt: '嵌套页面、数据库与同步？',
      },
      en: {
        cta: 'Try Space',
        prompt: 'Need nested pages, databases, and live sync?',
        shortPrompt: 'Nested pages, databases & sync?',
      },
    },
    target: 'space',
  },
  paged: {
    copy: {
      cn: {
        cta: '体验 Paper',
        prompt: '需要多作者修订、卷宗与 DOCX 往返？',
        shortPrompt: '多作者修订与 DOCX 往返？',
      },
      en: {
        cta: 'Try Paper',
        prompt: 'Need multi-author redlines, dossiers, and DOCX round-trip?',
        shortPrompt: 'Redlines & DOCX round-trip?',
      },
    },
    target: 'paper',
  },
  prompt: {
    copy: {
      cn: {
        cta: '体验 Agent',
        prompt: '需要持久会话、Live Blocks 与 MCP Apps？',
        shortPrompt: '持久会话、Live Blocks 与 MCP？',
      },
      en: {
        cta: 'Try Agent',
        prompt: 'Need persistent threads, Live Blocks, and MCP Apps?',
        shortPrompt: 'Threads, Live Blocks & MCP?',
      },
    },
    target: 'agent',
  },
};

function ViewSkeleton() {
  return (
    <div
      aria-hidden
      className={cn('flex flex-col bg-background', HOME_STAGE_BODY_HEIGHT)}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b bg-muted/20 px-3">
        <div className="h-4 w-12 animate-pulse rounded bg-muted/70 motion-reduce:animate-none" />
        <div className="h-4 w-px bg-border" />
        <div className="h-4 w-20 animate-pulse rounded bg-muted/70 motion-reduce:animate-none" />
        <div className="h-4 w-16 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
        <div className="ml-auto h-4 w-14 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
      </div>
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-3.5 px-6 pt-8 sm:px-10">
        <div className="h-6 w-2/5 animate-pulse rounded-md bg-muted/70 motion-reduce:animate-none" />
        <div className="h-3.5 w-3/4 animate-pulse rounded bg-muted/50 motion-reduce:animate-none" />
        <div className="mt-2 space-y-2.5">
          <div className="h-3.5 w-full animate-pulse rounded bg-muted/45 motion-reduce:animate-none" />
          <div className="h-3.5 w-11/12 animate-pulse rounded bg-muted/45 motion-reduce:animate-none" />
          <div className="h-3.5 w-4/5 animate-pulse rounded bg-muted/45 motion-reduce:animate-none" />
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

const proPricingHref = (app: TemplateAppId, locale: HomeLocale) =>
  hrefWithLocale(`/pricing?from=${app}#pro-deliverables`, locale);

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

const NO_PRO_APPS: readonly TemplateAppId[] = [];

const readServerProApps = () => NO_PRO_APPS;

const createProAppsReader = () => {
  let opened = NO_PRO_APPS;

  return () => {
    const app = readApp();

    if (isHomeAppId(app) && isHomeProApp(app) && !opened.includes(app)) {
      opened = [...opened, app];
    }

    return opened;
  };
};

/** Every Pro app opened since mount, so its frame stays alive when hidden. */
const useOpenedProApps = () => {
  const [readProApps] = React.useState(createProAppsReader);

  return React.useSyncExternalStore(
    subscribeApp,
    readProApps,
    readServerProApps
  );
};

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
        <h2 className="shrink-0 text-sm font-semibold tracking-tight whitespace-nowrap">
          {meta.label[locale]}
        </h2>
        <p className="hidden min-w-0 flex-1 truncate text-sm text-muted-foreground md:block">
          {meta.value[locale]}
        </p>
        {app === 'docs' && (
          <span className="hidden lg:inline-flex">
            <HomeDocsPresenceStack label={copy.editing} />
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {isHomeProApp(app) ? (
          <>
            {/* Below md, ProMobilePreview carries both of these actions. */}
            <Button
              asChild
              className={cn(BAR_BUTTON, 'max-md:hidden')}
              size="sm"
              variant="ghost"
            >
              <Link href={proPricingHref(app, locale)}>{copy.pricing}</Link>
            </Button>
            <Button
              asChild
              className={cn(BAR_BUTTON, 'max-md:hidden')}
              size="sm"
              variant="outline"
            >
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
            <HomeCopyButton
              className={locale === 'cn' ? 'sm:min-w-29' : 'sm:min-w-27'}
              command={`npx shadcn@latest add @plate/${registry}`}
              label={copy.install}
              locale={locale}
              slot="starter-install"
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

function ProBridgeBar({
  bridge,
  locale,
  onOpen,
}: {
  bridge: ProBridge;
  locale: HomeLocale;
  onOpen: (id: TemplateAppId) => void;
}) {
  const copy = bridge.copy[locale];

  return (
    <div
      className="flex h-9 items-center justify-between gap-2 border-t bg-muted/30 px-2.5 sm:px-3"
      data-pro-target={bridge.target}
      data-slot="home-pro-bridge"
    >
      <p className="min-w-0 truncate text-xs text-muted-foreground">
        <span className="sm:hidden">{copy.shortPrompt}</span>
        <span className="hidden sm:inline">{copy.prompt}</span>
      </p>
      <button
        className="extend-touch-target inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
        type="button"
        onClick={() => onOpen(bridge.target)}
      >
        <HomeAppMark className="size-3.5" id={bridge.target} />
        {copy.cta}
        <ArrowRightIcon className="size-3 text-muted-foreground" />
      </button>
    </div>
  );
}

const DESKTOP_QUERY = '(min-width: 768px)';

const subscribeDesktop = (onChange: () => void) => {
  const media = window.matchMedia(DESKTOP_QUERY);

  media.addEventListener('change', onChange);

  return () => media.removeEventListener('change', onChange);
};

const readDesktop = () => window.matchMedia(DESKTOP_QUERY).matches;

const readServerDesktop = () => false;

const useIsDesktop = () =>
  React.useSyncExternalStore(subscribeDesktop, readDesktop, readServerDesktop);

function ProMobilePreview({
  app,
  locale,
}: {
  app: TemplateAppId;
  locale: HomeLocale;
}) {
  const template = TEMPLATE_DEMOS[app];
  const meta = getHomeApp(app);

  return (
    <div className="flex flex-col gap-4 bg-background p-4">
      <div className="overflow-hidden rounded-xl border bg-muted/30 shadow-xs">
        <Image
          alt={template.name}
          className="aspect-[16/10] w-full object-cover object-left-top dark:hidden"
          height={760}
          src={template.lightImage}
          width={1200}
        />
        <Image
          alt={template.name}
          className="hidden aspect-[16/10] w-full object-cover object-left-top dark:block"
          height={760}
          src={template.darkImage}
          width={1200}
        />
      </div>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-pretty text-muted-foreground">
          {meta.value[locale]}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm">
            <a href={template.demoHref} rel="noreferrer" target="_blank">
              {COPY[locale].newTab}
              <ArrowUpRightIcon className="size-3.5" />
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href={proPricingHref(app, locale)}>
              {COPY[locale].pricing}
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

function StageView({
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
  const isDesktop = useIsDesktop();
  const mountedProApps = useOpenedProApps();
  const frameRef = React.useRef<HTMLDivElement>(null);
  const bento = app === 'overview' || app === 'docs';
  const isPro = isHomeProApp(app);
  const bridge = PRO_BRIDGES[app];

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
      className="container-wrapper flex-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-8"
      data-slot="home-stage"
    >
      <div className="mx-auto w-full max-w-[1400px] md:px-3">
        <div
          ref={frameRef}
          className="scroll-mt-[calc(var(--header-height)+0.5rem)] overflow-clip rounded-2xl border bg-muted/50 shadow-xs dark:bg-muted/20"
          data-slot="home-starter-frame"
          data-starter={app}
          style={
            {
              '--home-stage-footer': bridge ? '2.25rem' : '0px',
            } as React.CSSProperties
          }
        >
          {app !== 'overview' && (
            <StageBar
              app={app}
              locale={locale}
              onBack={() => open('overview')}
            />
          )}
          <div className="relative" data-app={app} data-home-preview>
            {!isPro && (
              <div
                // A new key per stage replays the enter motion; Overview and Docs
                // share one so the live Docs editor is never remounted.
                key={bento ? 'bento' : app}
                className="animate-in fade-in-0 motion-reduce:animate-none"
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
            )}
            {isPro && !isDesktop && (
              <div
                key={`pro-mobile-${app}`}
                className="animate-in fade-in-0 motion-reduce:animate-none"
                data-slot="home-stage-embed"
              >
                <ProMobilePreview app={app} locale={locale} />
              </div>
            )}
            {isDesktop && mountedProApps.length > 0 && (
              <div
                aria-hidden={!isPro || undefined}
                className={cn(
                  'overflow-hidden bg-background',
                  isPro
                    ? cn('relative', HOME_STAGE_BODY_HEIGHT)
                    : 'pointer-events-none invisible absolute inset-0 -z-10'
                )}
              >
                {mountedProApps.map((proId) => {
                  const template = TEMPLATE_DEMOS[proId];
                  const isActive = app === proId;

                  return (
                    <div
                      key={proId}
                      aria-hidden={!isActive || undefined}
                      className={cn(
                        'absolute inset-0 size-full transition-opacity duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                        isActive
                          ? 'visible z-10 opacity-100'
                          : 'pointer-events-none invisible z-0 opacity-0'
                      )}
                      data-slot={
                        isActive
                          ? 'home-stage-embed'
                          : 'home-stage-embed-cached'
                      }
                    >
                      <TemplateEmbedFrame
                        className="size-full bg-background"
                        demoHref={template.demoHref}
                        embedOrigin={template.embedOrigin}
                        embedUrl={template.embedUrl}
                        icon={<HomeAppMark className="size-4" id={proId} />}
                        loadingLabel={
                          locale === 'cn'
                            ? `正在启动 ${template.name}`
                            : `Starting ${template.name}`
                        }
                        poster={{
                          dark: template.darkImage,
                          light: template.lightImage,
                        }}
                        settleDelayMs={proId === 'agent' ? 1600 : 500}
                        title={template.name}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {bridge && (
            <ProBridgeBar bridge={bridge} locale={locale} onOpen={open} />
          )}
        </div>

        <HomeDock active={app} locale={locale} onSelect={open} />
      </div>
    </section>
  );
}
