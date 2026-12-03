'use client';

import { ArrowRightIcon } from 'lucide-react';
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
    templatesDescription: '两个可直接克隆上线的完整应用模板。',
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
    templatesDescription: 'Two full app templates you clone and ship.',
  },
} as const;

type BlocksLocale = keyof typeof COPY;

function getTemplateActions(name: 'paper' | 'potion', locale: BlocksLocale) {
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

export function BlocksGallery({ locale }: { locale: BlocksLocale }) {
  const copy = COPY[locale];
  const [tab, setTab] = React.useState<BlockTab>('featured');

  return (
    <div className="container-wrapper flex-1" data-slot="blocks-gallery">
      <div className="container mx-auto flex max-w-screen-xl flex-col px-4 md:px-6">
        <header className="flex max-w-2xl flex-col gap-3 pt-10 pb-8 md:pt-14">
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            {copy.heading}
          </h1>
          <p className="text-base text-pretty text-muted-foreground">
            {copy.subtitle}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <Link
              className="inline-flex items-center gap-1 font-medium text-foreground/85 transition-colors hover:text-foreground"
              href={hrefWithLocale('/docs/pro', locale)}
            >
              {copy.proDocs}
              <ArrowRightIcon className="size-3.5 text-muted-foreground" />
            </Link>
            <span aria-hidden className="h-3.5 w-px bg-border" />
            <button
              className="text-muted-foreground transition-colors hover:text-foreground"
              type="button"
              onClick={() => setTab('templates')}
            >
              {copy.templates}
            </button>
            <span aria-hidden className="h-3.5 w-px bg-border" />
            <Link
              className="text-muted-foreground transition-colors hover:text-foreground"
              href={hrefWithLocale('/pricing', locale)}
            >
              {copy.pricing}
            </Link>
          </div>
        </header>

        <nav
          aria-label={copy.tabs}
          className="sticky top-(--header-height) z-20 -mx-4 no-scrollbar overflow-x-auto border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:-mx-6 md:px-6"
        >
          <div className="flex w-max items-center gap-5" role="tablist">
            {BLOCK_TABS.map((value) => {
              const active = value === tab;

              return (
                <button
                  key={value}
                  aria-selected={active}
                  className={cn(
                    '-mb-px h-10 border-b-2 text-sm whitespace-nowrap transition-colors',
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
                </button>
              );
            })}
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
                  paper: getTemplateActions('paper', locale),
                  potion: getTemplateActions('potion', locale),
                }}
                locale={locale}
              />
            </section>
          ) : (
            <BlockList key={tab} locale={locale} tab={tab} />
          )}
        </div>
      </div>
    </div>
  );
}

function BlockList({ locale, tab }: { locale: BlocksLocale; tab: BlockTab }) {
  const blocks = getBlocksForTab(tab);
  const [visible, setVisible] = React.useState(
    blocks.length > INITIAL_VISIBLE + 1 ? INITIAL_VISIBLE : blocks.length
  );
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
          onClick={() => setVisible(blocks.length)}
        >
          {COPY[locale].showMore(hidden)}
        </Button>
      )}
    </div>
  );
}
