'use client';

import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { HomeTemplatesPreview } from '@/app/(app)/_components/home-templates-preview';
import type { ProSliceCategory } from '@/app/(app)/account/account-catalog';
import { LabelPill } from '@/components/label-pill';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { BlockSpecimen } from './block-specimen';
import {
  BLOCK_CATEGORIES,
  BLOCK_CATEGORY_LABELS,
  BLOCK_DEMOS,
  BLOCK_TIERS,
  type BlockDemo,
  type BlockTier,
  getBlockTemplate,
} from './blocks-catalog';

const COPY = {
  cn: {
    all: '全部',
    category: '分类',
    demo: '演示',
    demosDescription:
      '每个演示都是可复制的 MIT 客户端 UI，配套 Plate Pro 的服务端模块。',
    demosHeading: '在线演示',
    docs: '文档',
    earlyAccess: '加入抢先体验',
    empty: '没有符合当前筛选的演示。',
    heading: '区块',
    pricing: '定价',
    proDocs: 'Plate Pro 文档',
    subtitle: `可复制到你代码库中的完整工作区，附带 ${BLOCK_DEMOS.length} 个可交互的在线演示。`,
    templatesDescription: '两个可直接克隆的完整应用模板。',
    templatesHeading: '模板',
    templateDocs: '模板文档',
    templateDemo: '在线演示',
    tier: '授权',
  },
  en: {
    all: 'All',
    category: 'Category',
    demo: 'Demo',
    demosDescription:
      'Each demo is MIT client UI you copy and own, paired with its Plate Pro server slice.',
    demosHeading: 'Live demos',
    docs: 'Docs',
    earlyAccess: 'Join early access',
    empty: 'No demos match these filters.',
    heading: 'Blocks',
    pricing: 'Pricing',
    proDocs: 'Plate Pro docs',
    subtitle: `Copy-owned editor workspaces you install into your codebase, with ${BLOCK_DEMOS.length} live interactive demos.`,
    templatesDescription: 'Two full app templates you clone and ship.',
    templatesHeading: 'Templates',
    templateDocs: 'Template docs',
    templateDemo: 'Live demo',
    tier: 'License',
  },
} as const;

type BlocksLocale = 'cn' | 'en';

const matchesCategory = (demo: BlockDemo, value: 'all' | ProSliceCategory) =>
  value === 'all' || demo.category === value;

const matchesTier = (demo: BlockDemo, value: 'all' | BlockTier) =>
  value === 'all' || demo.tiers.includes(value);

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
  const [category, setCategory] = React.useState<'all' | ProSliceCategory>(
    'all'
  );
  const [tier, setTier] = React.useState<'all' | BlockTier>('all');

  const visibleDemos = BLOCK_DEMOS.filter(
    (demo) => matchesCategory(demo, category) && matchesTier(demo, tier)
  );

  const categoryOptions = (['all', ...BLOCK_CATEGORIES] as const).map(
    (value) => ({
      count: BLOCK_DEMOS.filter(
        (demo) => matchesCategory(demo, value) && matchesTier(demo, tier)
      ).length,
      label: value === 'all' ? copy.all : BLOCK_CATEGORY_LABELS[value][locale],
      value,
    })
  );
  const tierOptions = (['all', ...BLOCK_TIERS] as const).map((value) => ({
    count: BLOCK_DEMOS.filter(
      (demo) => matchesCategory(demo, category) && matchesTier(demo, value)
    ).length,
    label: value === 'all' ? copy.all : value,
    value,
  }));

  return (
    <div className="container-wrapper flex-1" data-slot="blocks-gallery">
      <div className="container mx-auto flex max-w-screen-xl flex-col gap-14 px-4 py-12 md:px-6 md:py-16">
        <header className="flex max-w-2xl flex-col gap-3">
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
            <Link
              className="text-muted-foreground transition-colors hover:text-foreground"
              href={hrefWithLocale('/pricing', locale)}
            >
              {copy.pricing}
            </Link>
          </div>
        </header>

        <section
          aria-labelledby="blocks-templates"
          className="flex flex-col gap-5"
        >
          <SectionHeading
            description={copy.templatesDescription}
            id="blocks-templates"
            title={copy.templatesHeading}
          />
          <HomeTemplatesPreview
            actions={{
              paper: getTemplateActions('paper', locale),
              potion: getTemplateActions('potion', locale),
            }}
            locale={locale}
          />
        </section>

        <section aria-labelledby="blocks-demos" className="flex flex-col gap-5">
          <SectionHeading
            description={copy.demosDescription}
            id="blocks-demos"
            title={copy.demosHeading}
          />

          <div className="flex flex-col gap-3 border-b border-border/60 pb-4 md:flex-row md:items-center md:justify-between">
            <FilterGroup
              label={copy.category}
              options={categoryOptions}
              value={category}
              onChange={setCategory}
            />
            <FilterGroup
              label={copy.tier}
              options={tierOptions}
              value={tier}
              onChange={setTier}
            />
          </div>

          {visibleDemos.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {visibleDemos.map((demo) => (
                <BlockCard key={demo.name} demo={demo} locale={locale} />
              ))}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed py-12 text-center text-sm text-muted-foreground">
              {copy.empty}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}

function SectionHeading({
  description,
  id,
  title,
}: {
  description: string;
  id: string;
  title: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-xl font-semibold tracking-tight" id={id}>
        {title}
      </h2>
      <p className="text-sm text-pretty text-muted-foreground">{description}</p>
    </div>
  );
}

function FilterGroup<T extends string>({
  label,
  onChange,
  options,
  value,
}: {
  label: string;
  options: ReadonlyArray<{ count: number; label: string; value: T }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      aria-label={label}
      className="flex flex-wrap items-center gap-1"
      data-slot="blocks-filter"
      role="group"
    >
      {options.map((option) => {
        const active = option.value === value;

        return (
          <button
            key={option.value}
            aria-pressed={active}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors',
              active
                ? 'border-border bg-muted font-medium text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
            data-state={active ? 'active' : 'inactive'}
            type="button"
            onClick={() => onChange(option.value)}
          >
            {option.label}
            <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
              {option.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function BlockCard({
  demo,
  locale,
}: {
  demo: BlockDemo;
  locale: BlocksLocale;
}) {
  const copy = COPY[locale];

  return (
    <article
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground"
      data-slot="block-card"
    >
      <div
        aria-hidden
        className="relative h-36 overflow-hidden border-b bg-muted/50"
      >
        <BlockSpecimen name={demo.name} />
      </div>

      <div className="flex flex-1 flex-col gap-1.5 p-5">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate">{demo.domain[locale]}</span>
          <span className="flex shrink-0 gap-1">
            {demo.tiers.map((value) => (
              <LabelPill key={value} label={value} />
            ))}
          </span>
        </div>
        <h3 className="font-semibold tracking-tight">{demo.title}</h3>
        <p className="line-clamp-2 text-sm text-pretty text-muted-foreground">
          {demo.description}
        </p>

        <div className="mt-auto flex items-center gap-3 pt-4">
          <Button
            asChild
            className="h-7 gap-1.5 rounded-md px-2.5 text-xs shadow-none"
            size="sm"
            variant="outline"
          >
            <Link href={{ pathname: demo.demoHref }} prefetch={false}>
              <span className="size-1.5 rounded-full bg-emerald-500" />
              {copy.demo}
            </Link>
          </Button>
          <Link
            className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            href={hrefWithLocale(demo.docHref, locale)}
          >
            {copy.docs}
          </Link>
          <code className="ml-auto min-w-0 truncate font-mono text-[11px] text-muted-foreground">
            {demo.packageName}
          </code>
        </div>
      </div>
    </article>
  );
}
