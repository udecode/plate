'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronLeftIcon,
} from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { TEMPLATE_DEMOS } from '@/lib/template-demos';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  getHomeApp,
  HOME_STARTERS,
  type HomeAppId,
  HomeAppMark,
  HomeDocsPresenceStack,
  type HomeLocale,
  HomeProBadge,
  isHomeProApp,
} from './home-apps';
import { HomeCopyButton } from './home-copy-button';
import { PRO_ACTION_COPY, proPricingHref } from './home-stage-pro';

const COPY = {
  cn: {
    back: '概览',
    create: '打开构建器',
    editing: '2 人在线',
    install: '复制安装命令',
  },
  en: {
    back: 'Overview',
    create: 'Open in Builder',
    editing: '2 editing',
    install: 'Copy install',
  },
} as const;

const BAR_BUTTON =
  'h-7 shrink-0 rounded-md px-2 text-xs shadow-none pointer-coarse:h-9';

export function StageBar({
  app,
  locale,
  onBack,
}: {
  app: Exclude<HomeAppId, 'overview'>;
  locale: HomeLocale;
  onBack: () => void;
}) {
  const copy = COPY[locale];
  const proCopy = PRO_ACTION_COPY[locale];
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
        {isHomeProApp(app) && <HomeProBadge />}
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
              <Link href={proPricingHref(app, locale)}>{proCopy.pricing}</Link>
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
                {proCopy.newTab}
                <ArrowUpRightIcon className="size-3.5" />
              </a>
            </Button>
          </>
        ) : (
          <>
            <HomeCopyButton
              key={app}
              className={locale === 'cn' ? 'min-w-29' : 'min-w-27'}
              command={`npx shadcn@latest add @plate/${registry}`}
              label={copy.install}
              locale={locale}
              showLabelOnMobile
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
