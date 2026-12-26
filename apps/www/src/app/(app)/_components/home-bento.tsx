'use client';

import {
  ArrowUpRightIcon,
  GlobeIcon,
  MonitorIcon,
  SmartphoneIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import * as React from 'react';

import type { TemplateAppId } from '@/lib/template-demos';
import { cn } from '@/lib/utils';

import {
  HOME_BENTO_HEIGHT,
  HOME_PRO_APPS,
  HOME_STAGE_BODY_HEIGHT,
  HOME_STARTERS,
  type HomeApp,
  type HomeAppId,
  HomeAppMark,
  HomeDocsPresenceStack,
  type HomeLocale,
  HomeProBadge,
  isHomeProApp,
} from './home-apps';
import {
  AgentGlimpse,
  PaperGlimpse,
  SpaceGlimpse,
} from './home-bento-pro-glimpses';
import {
  BasicGlimpse,
  CommentGlimpse,
  MarkdownGlimpse,
  PagedGlimpse,
  PromptGlimpse,
} from './home-bento-starter-glimpses';
import { HomeDocsFallback } from './home-docs-fallback';

const COPY = {
  cn: { editing: '2 人在线', open: '打开' },
  en: { editing: '2 editing', open: 'Open' },
} as const;

const LazyDocsEditor = dynamic(
  () => import('./home-docs-editor').then((mod) => mod.HomeDocsEditor),
  { loading: HomeDocsFallback, ssr: false }
);

const starter = (id: HomeAppId) =>
  HOME_STARTERS.find((item) => item.id === id) ?? HOME_STARTERS[0];

function TileHeader({
  app,
  children,
  locale,
}: {
  app: HomeApp;
  locale: HomeLocale;
  children?: React.ReactNode;
}) {
  const pro = isHomeProApp(app.id);

  return (
    <div
      className={cn(
        '@container flex h-9 shrink-0 items-center gap-2 border-b px-3',
        pro && 'gap-1.5 bg-muted/25 px-2.5'
      )}
    >
      <HomeAppMark
        className={pro ? 'size-[18px]' : 'size-3.5 text-foreground'}
        id={app.id}
      />
      <h3 className="shrink-0 text-[13px] font-semibold tracking-tight">
        {app.label[locale]}
      </h3>
      {pro && <HomeProBadge />}
      <p
        className={cn(
          'min-w-0 flex-1 truncate text-xs text-muted-foreground @max-[12.5rem]:hidden',
          children && 'max-sm:hidden',
          app.id === 'space' &&
            '2xl:flex-none 2xl:shrink-0 2xl:overflow-visible'
        )}
      >
        {app.brief[locale]}
      </p>
      {app.id === 'space' && (
        <span
          className="flex shrink-0 items-center gap-[3px] text-foreground/65 max-2xl:hidden"
          title={
            locale === 'cn'
              ? '网页端应用，附带桌面端与移动端早期预览'
              : 'Web app, plus desktop and mobile early preview'
          }
        >
          <span className="sr-only">
            {locale === 'cn'
              ? '网页端应用，附带桌面端与移动端早期预览'
              : 'Web app, plus desktop and mobile early preview'}
          </span>
          <GlobeIcon aria-hidden className="size-2.5" />
          <MonitorIcon aria-hidden className="size-2.5" />
          <SmartphoneIcon aria-hidden className="size-2.5" />
        </span>
      )}
      {children}
      <ArrowUpRightIcon
        aria-hidden
        className="ml-auto size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover/tile:text-foreground motion-reduce:transition-none"
      />
    </div>
  );
}

/** A static preview. The whole tile is one button that opens the live editor. */
function GlimpseTile({
  app,
  children,
  className,
  locale,
  onOpen,
}: {
  app: HomeApp;
  children: React.ReactNode;
  locale: HomeLocale;
  onOpen: (id: HomeAppId) => void;
  className?: string;
}) {
  return (
    <article
      className={cn(
        'group/tile relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground transition-[border-color,box-shadow] duration-150 hover:border-foreground/25 hover:shadow-sm motion-reduce:transition-none',
        className
      )}
      data-slot="home-bento-tile"
      data-tile={app.id}
    >
      <TileHeader app={app} locale={locale} />
      <div
        aria-hidden
        className="relative min-h-0 flex-1 overflow-hidden lg:[container-type:size]"
      >
        {children}
      </div>
      <button
        aria-label={`${COPY[locale].open} ${app.label[locale]}`}
        className="absolute inset-0 cursor-pointer rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        type="button"
        onClick={() => onOpen(app.id)}
      />
    </article>
  );
}

const PRO_GLIMPSES: Record<TemplateAppId, React.ReactNode> = {
  agent: <AgentGlimpse />,
  paper: <PaperGlimpse />,
  space: <SpaceGlimpse />,
};

const isScrolledToBottom = (el: HTMLElement) =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= 8;

export function HomeBento({
  expanded,
  locale,
  onOpen,
}: {
  /** Docs fills the stage and every other tile leaves. */
  expanded: boolean;
  locale: HomeLocale;
  onOpen: (id: HomeAppId) => void;
}) {
  const copy = COPY[locale];
  const docs = starter('docs');
  const docsWrapperRef = React.useRef<HTMLDivElement>(null);
  const prevExpandedRef = React.useRef(expanded);
  const [docsAtBottom, setDocsAtBottom] = React.useState(false);

  const syncDocsAtBottom = React.useCallback((target?: HTMLElement | null) => {
    const scroller =
      target ??
      docsWrapperRef.current?.querySelector<HTMLElement>(
        '[data-slot="editor-container"]'
      );

    setDocsAtBottom(scroller ? isScrolledToBottom(scroller) : false);
  }, []);

  React.useEffect(() => {
    const scroller = docsWrapperRef.current?.querySelector<HTMLElement>(
      '[data-slot="editor-container"]'
    );

    if (prevExpandedRef.current !== expanded) {
      prevExpandedRef.current = expanded;

      if (scroller) {
        scroller.scrollTop = 0;
      }
    }

    syncDocsAtBottom(scroller);

    const wrapper = docsWrapperRef.current;

    if (!wrapper || typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(() => syncDocsAtBottom());

    observer.observe(wrapper);

    return () => observer.disconnect();
  }, [expanded, syncDocsAtBottom]);

  const docsTile = (
    <article
      className={cn(
        'group/tile flex min-h-0 min-w-0 flex-col overflow-hidden bg-card text-card-foreground',
        expanded
          ? HOME_STAGE_BODY_HEIGHT
          : 'h-[28rem] rounded-xl border md:col-span-2 lg:col-span-1 lg:h-auto lg:min-h-0'
      )}
      data-slot="home-bento-tile"
      data-tile="docs"
    >
      {!expanded && (
        <button
          aria-label={`${copy.open} ${docs.label[locale]}`}
          className="cursor-pointer text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
          type="button"
          onClick={() => onOpen('docs')}
        >
          <TileHeader app={docs} locale={locale}>
            <HomeDocsPresenceStack label={copy.editing} />
          </TileHeader>
        </button>
      )}
      <div
        ref={docsWrapperRef}
        // Keep the bottom fade while focused so typing never slices the last
        // visible line in half; lift it only when scrolled to the bottom.
        className={cn(
          'min-h-0 flex-1',
          !docsAtBottom &&
            (expanded
              ? '[mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]'
              : '[mask-image:linear-gradient(to_bottom,black_calc(100%-3.5rem),transparent_calc(100%-0.5rem))]')
        )}
        data-slot={expanded ? 'home-starter-canvas' : 'home-docs-live'}
        onScrollCapture={(event) => {
          const { target } = event;

          if (
            target instanceof HTMLElement &&
            target.dataset.slot === 'editor-container'
          ) {
            syncDocsAtBottom(target);
          }
        }}
      >
        <LazyDocsEditor compact={!expanded} />
      </div>
    </article>
  );

  // One tree shape in both modes, so the live editor keeps its state when
  // Docs grows into the stage and shrinks back.
  return (
    <div
      className={cn(
        !expanded && ['flex flex-col gap-3 p-3', HOME_BENTO_HEIGHT]
      )}
      data-slot="home-bento"
    >
      <div
        className={cn(
          !expanded &&
            'grid min-h-0 gap-3 md:grid-cols-2 lg:flex-[2.05] lg:grid-cols-[minmax(0,1.98fr)_minmax(0,1.02fr)_minmax(0,1.05fr)]'
        )}
      >
        {docsTile}
        {!expanded && (
          <GlimpseTile
            app={starter('paged')}
            className="h-[23rem] lg:h-auto"
            locale={locale}
            onOpen={onOpen}
          >
            <PagedGlimpse />
          </GlimpseTile>
        )}
        {!expanded && (
          <div className="grid min-h-0 min-w-0 gap-3 sm:grid-cols-2 md:grid-cols-1 lg:flex lg:flex-col">
            <GlimpseTile
              app={starter('prompt')}
              className="h-52 lg:h-auto lg:flex-[1.35]"
              locale={locale}
              onOpen={onOpen}
            >
              <PromptGlimpse />
            </GlimpseTile>
            <GlimpseTile
              app={starter('markdown')}
              className="h-40 sm:h-52 md:h-auto md:flex-1 lg:flex-1"
              locale={locale}
              onOpen={onOpen}
            >
              <MarkdownGlimpse />
            </GlimpseTile>
          </div>
        )}
      </div>

      {!expanded && (
        <div className="grid min-h-0 gap-3 sm:grid-cols-6 lg:flex-1 lg:grid-cols-5">
          {HOME_PRO_APPS.map((app) => (
            <GlimpseTile
              key={app.id}
              app={app}
              className="h-44 sm:col-span-2 lg:col-span-1 lg:h-auto"
              locale={locale}
              onOpen={onOpen}
            >
              {PRO_GLIMPSES[app.id]}
            </GlimpseTile>
          ))}
          <GlimpseTile
            app={starter('comment')}
            className="h-auto sm:col-span-3 sm:h-48 lg:col-span-1 lg:h-auto"
            locale={locale}
            onOpen={onOpen}
          >
            <CommentGlimpse />
          </GlimpseTile>
          <GlimpseTile
            app={starter('basic')}
            className="h-44 sm:col-span-3 sm:h-48 lg:col-span-1 lg:h-auto"
            locale={locale}
            onOpen={onOpen}
          >
            <BasicGlimpse />
          </GlimpseTile>
        </div>
      )}
    </div>
  );
}
