'use client';

import { ArrowRightIcon, LayoutTemplateIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { HomeTemplatesPreview } from '@/app/(app)/_components/home-templates-preview';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { BlockPreviewFrame } from './block-preview-frame';
import {
  BLOCK_TAB_LABELS,
  BLOCK_TABS,
  BLOCKS,
  type BlockTab,
  getBlocksForTab,
  getBlockTemplate,
  getTabCount,
} from './blocks-catalog';

const INITIAL_VISIBLE = 5;

const COPY = {
  cn: {
    earlyAccess: '加入抢先体验',
    heading: '区块',
    pricing: '定价',
    proDocs: 'Plate Pro 文档',
    showMore: (count: number) => `再显示 ${count} 个`,
    subtitle: `${BLOCKS.length} 个可交互的编辑器区块，一条命令安装到你的代码库，代码完全归你所有。`,
    tabs: '区块分类',
    templateDemo: '在线演示',
    templateDocs: '模板文档',
    templates: '模板',
    templatesDescription:
      '三个可直接克隆上线的完整应用模板：Potion、Paper 与 Plate Agent。',
  },
  en: {
    earlyAccess: 'Join early access',
    heading: 'Blocks',
    pricing: 'Pricing',
    proDocs: 'Plate Pro docs',
    showMore: (count: number) => `Show ${count} more`,
    subtitle: `${BLOCKS.length} live, interactive editor blocks. Install one with a single command and own the code.`,
    tabs: 'Block categories',
    templateDemo: 'Live demo',
    templateDocs: 'Template docs',
    templates: 'Templates',
    templatesDescription:
      'Three full app templates (Potion, Paper, and Plate Agent) you can clone and ship.',
  },
} as const;

type BlocksLocale = keyof typeof COPY;

function getTemplateActions(
  name: 'agent' | 'paper' | 'potion',
  locale: BlocksLocale
) {
  const copy = COPY[locale];
  const template = getBlockTemplate(name);

  return [
    template.demoHref
      ? { href: template.demoHref, label: copy.templateDemo }
      : { href: hrefWithLocale('/pricing', locale), label: copy.earlyAccess },
    {
      href: hrefWithLocale(template.docsHref, locale),
      label: copy.templateDocs,
    },
  ];
}

type RailOverflow = 'both' | 'left' | 'none' | 'right';

type HashTarget = { behavior: ScrollBehavior; slug: string };

function getRailOverflow(rail: HTMLElement): RailOverflow {
  const left = rail.scrollLeft > 1;
  const right = rail.scrollLeft < rail.scrollWidth - rail.clientWidth - 1;

  if (left && right) return 'both';
  if (left) return 'left';

  return right ? 'right' : 'none';
}

export function BlocksGallery({ locale }: { locale: BlocksLocale }) {
  const copy = COPY[locale];
  const [tab, setTab] = React.useState<BlockTab>('featured');
  const [hashTarget, setHashTarget] = React.useState<HashTarget | null>(null);
  const [railOverflow, setRailOverflow] = React.useState<RailOverflow>('none');
  const railRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const rail = railRef.current;
    const update = () => {
      if (rail) setRailOverflow(getRailOverflow(rail));
    };
    const observer = new ResizeObserver(update);

    if (rail) observer.observe(rail);
    if (rail?.firstElementChild) observer.observe(rail.firstElementChild);
    rail?.addEventListener('scroll', update, { passive: true });

    return () => {
      observer.disconnect();
      rail?.removeEventListener('scroll', update);
    };
  }, []);

  // Scroll only the rail so a tab switch never moves the page vertically.
  React.useEffect(() => {
    const rail = railRef.current;
    const active = rail?.querySelector<HTMLElement>('[data-state="active"]');

    if (!rail || !active) return;

    const railRect = rail.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();

    rail.scrollTo({
      behavior: 'smooth',
      left:
        rail.scrollLeft +
        activeRect.left -
        railRect.left -
        (railRect.width - activeRect.width) / 2,
    });
  }, [tab]);

  React.useEffect(() => {
    const openHash = (behavior: ScrollBehavior) => {
      const slug = decodeURIComponent(window.location.hash.slice(1));
      const block = BLOCKS.find((item) => item.slug === slug);

      if (!block) return;

      setTab((current) =>
        getBlocksForTab(current).includes(block) ? current : block.category
      );
      setHashTarget({ behavior, slug });
    };
    const onHashChange = () => openHash('smooth');

    openHash('auto');
    window.addEventListener('hashchange', onHashChange);

    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  React.useEffect(() => {
    if (!hashTarget) return;

    document
      .getElementById(hashTarget.slug)
      ?.scrollIntoView({ behavior: hashTarget.behavior, block: 'start' });
  }, [hashTarget]);

  return (
    <div className="container-wrapper flex-1" data-slot="blocks-gallery">
      <div className="container mx-auto flex max-w-screen-xl flex-col px-4 md:px-6">
        <header className="flex max-w-2xl flex-col gap-3 pt-8 pb-6 md:pt-10 md:pb-7">
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            {copy.heading}
          </h1>
          <p className="text-base text-pretty text-muted-foreground">
            {copy.subtitle}
          </p>
          <div className="flex flex-wrap items-center gap-1 pt-1 sm:gap-1.5">
            <Button
              className="h-8 gap-1.5 px-2.5 shadow-none has-[>svg]:px-2.5 sm:px-3 sm:has-[>svg]:px-3"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setTab('templates')}
            >
              <LayoutTemplateIcon className="text-muted-foreground" />
              {copy.templates}
              <span className="text-xs text-muted-foreground tabular-nums">
                {getTabCount('templates')}
              </span>
            </Button>
            <Button
              asChild
              className="h-8 gap-1 px-2 text-muted-foreground hover:text-foreground has-[>svg]:px-2 sm:px-2.5 sm:has-[>svg]:px-2.5"
              size="sm"
              variant="ghost"
            >
              <Link href={hrefWithLocale('/docs/pro', locale)}>
                {copy.proDocs}
                <ArrowRightIcon className="size-3.5" />
              </Link>
            </Button>
            <Button
              asChild
              className="h-8 px-2 text-muted-foreground hover:text-foreground sm:px-2.5"
              size="sm"
              variant="ghost"
            >
              <Link href={hrefWithLocale('/pricing', locale)}>
                {copy.pricing}
              </Link>
            </Button>
          </div>
        </header>

        <nav
          aria-label={copy.tabs}
          className="sticky top-(--header-height) z-20 -mx-4 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:-mx-6"
        >
          <div
            ref={railRef}
            className="no-scrollbar overflow-x-auto px-4 data-[overflow=both]:[mask-image:linear-gradient(to_right,transparent,black_2.5rem,black_calc(100%-2.5rem),transparent)] data-[overflow=left]:[mask-image:linear-gradient(to_right,transparent,black_2.5rem)] data-[overflow=right]:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)] md:px-6"
            data-overflow={railOverflow}
          >
            <div className="flex w-max items-center gap-5" role="tablist">
              {BLOCK_TABS.map((value) => {
                const active = value === tab;

                return (
                  <button
                    key={value}
                    aria-selected={active}
                    className={cn(
                      'group -mb-px inline-flex h-10 items-center gap-1.5 border-b-2 text-sm whitespace-nowrap transition-colors',
                      active
                        ? 'border-foreground font-medium text-foreground'
                        : 'border-transparent text-muted-foreground hover:text-foreground'
                    )}
                    data-state={active ? 'active' : 'inactive'}
                    role="tab"
                    type="button"
                    onClick={() => setTab(value)}
                  >
                    {BLOCK_TAB_LABELS[value][locale]}
                    <span
                      className={cn(
                        'text-xs font-normal tabular-nums transition-colors',
                        active
                          ? 'text-muted-foreground'
                          : 'text-muted-foreground/60 group-hover:text-muted-foreground'
                      )}
                    >
                      {getTabCount(value)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </nav>

        <div className="pt-6 pb-16 md:pb-24" role="tabpanel">
          {tab === 'templates' ? (
            <section className="flex flex-col gap-5">
              <p className="text-sm text-pretty text-muted-foreground">
                {copy.templatesDescription}
              </p>
              <HomeTemplatesPreview
                actions={{
                  agent: getTemplateActions('agent', locale),
                  paper: getTemplateActions('paper', locale),
                  potion: getTemplateActions('potion', locale),
                }}
                locale={locale}
              />
            </section>
          ) : (
            <BlockList
              key={tab}
              locale={locale}
              tab={tab}
              targetSlug={hashTarget?.slug}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function BlockList({
  locale,
  tab,
  targetSlug,
}: {
  locale: BlocksLocale;
  tab: BlockTab;
  targetSlug?: string;
}) {
  const blocks = getBlocksForTab(tab);
  const [expanded, setExpanded] = React.useState(
    blocks.length <= INITIAL_VISIBLE + 1
  );
  const targetIndex = blocks.findIndex((block) => block.slug === targetSlug);
  const visible = expanded
    ? blocks.length
    : Math.max(INITIAL_VISIBLE, targetIndex + 1);
  const hidden = blocks.length - visible;

  return (
    <div className="flex flex-col gap-14 md:gap-16">
      {blocks.slice(0, visible).map((block) => (
        <BlockPreviewFrame key={block.slug} block={block} locale={locale} />
      ))}
      {hidden > 0 && (
        <Button
          className="self-center"
          type="button"
          variant="outline"
          onClick={() => setExpanded(true)}
        >
          {COPY[locale].showMore(hidden)}
        </Button>
      )}
    </div>
  );
}
