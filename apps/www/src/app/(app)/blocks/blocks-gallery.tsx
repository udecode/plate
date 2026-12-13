'use client';

import { ArrowRightIcon, SearchIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

import { HomeTemplatesPreview } from '@/app/(app)/_components/home-templates-preview';
import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { getRetiredDemoAlias } from '@/lib/retired-demo-aliases';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { BlockPreviewFrame } from './block-preview-frame';
import {
  BLOCK_TAB_LABELS,
  BLOCK_TABS,
  BLOCKS,
  type Block,
  type BlockTab,
  DEMO_TOPIC_LABELS,
  DEMO_TOPICS,
  type DemoTopic,
  getBlocksForTab,
  getBlockTemplate,
  getTabCount,
  isBlockTab,
} from './blocks-catalog';

const COPY = {
  cn: {
    builder: '打开编辑器构建器',
    clear: '清除',
    clearFilter: '清除筛选',
    demosDescription:
      '基于 Plate 构建的概念原型。标有 Demo 的条目只提供源码，可在线预览并查看代码；MIT、Pro 与 Business 区块及起步模板一条命令安装。',
    demoTopics: '演示主题',
    filter: '筛选区块',
    filterPlaceholder: '筛选区块与演示',
    heading: '区块',
    matches: () => '个结果匹配',
    noMatches: (query: string) => `没有区块或演示匹配 "${query}"。`,
    pricing: 'Pro 与 Business 定价',
    startersDescription:
      '六个免费 MIT 编辑器起步模板，一条命令安装或在构建器中自定义样式与基座。',
    subtitle:
      '开源 Plate 编辑器起步模板、可安装 UI 区块、交互演示与完整应用模板。注册表区块一条命令安装，概念演示可随时查看源码。',
    tabs: '区块分类',
    templateDemo: '在线演示',
    templateDocs: '模板文档',
    templatesDescription:
      '三个可直接克隆上线的完整应用模板：Plate Space、Paper 与 Plate Agent。',
  },
  en: {
    builder: 'Open editor builder',
    clear: 'Clear',
    clearFilter: 'Clear filter',
    demosDescription:
      'Concept prototypes built with Plate. Demo-badged items are source-only: preview them live and read the code. MIT, Pro, and Business blocks and starters install with one command.',
    demoTopics: 'Demo topics',
    filter: 'Filter blocks',
    filterPlaceholder: 'Filter blocks & demos',
    heading: 'Blocks',
    matches: (count: number) => (count === 1 ? 'match for' : 'matches for'),
    noMatches: (query: string) => `No blocks or demos match "${query}".`,
    pricing: 'Pro & Business pricing',
    startersDescription:
      'Six free MIT editor starters you can install with one command or customize in the builder.',
    subtitle:
      'Open-source Plate editor starters, installable UI blocks, interactive demos, and full app templates. Install registry blocks with one command, or inspect concept source.',
    tabs: 'Block categories',
    templateDemo: 'Live demo',
    templateDocs: 'Template docs',
    templatesDescription:
      'Three full app templates (Plate Space, Paper, and Plate Agent) you can clone and ship.',
  },
} as const;

type BlocksLocale = keyof typeof COPY;

type DemoTopicFilterValue = DemoTopic | 'all';

const DEMO_BLOCKS = getBlocksForTab('demos');

const DEMO_TOPIC_OPTIONS = (['all', ...DEMO_TOPICS] as const).map((value) => ({
  count:
    value === 'all'
      ? DEMO_BLOCKS.length
      : DEMO_BLOCKS.filter((block) => block.topic === value).length,
  value,
}));

function getTemplateActions(
  name: 'agent' | 'paper' | 'space',
  locale: BlocksLocale
) {
  const copy = COPY[locale];
  const template = getBlockTemplate(name);

  return [
    template.demoHref
      ? { href: template.demoHref, label: copy.templateDemo }
      : { href: hrefWithLocale('/pricing', locale), label: copy.pricing },
    {
      href: hrefWithLocale(template.docsHref, locale),
      label: copy.templateDocs,
    },
  ];
}

const SEARCH_INDEX = BLOCKS.map((block) => ({
  block,
  text: [
    block.title,
    block.description,
    block.slug,
    block.tier,
    BLOCK_TAB_LABELS[block.category].en,
    BLOCK_TAB_LABELS[block.category].cn,
  ]
    .join(' ')
    .toLowerCase(),
  title: block.title.toLowerCase(),
}));

function filterBlocks(query: string): Block[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  return SEARCH_INDEX.filter((entry) =>
    terms.every((term) => entry.text.includes(term))
  )
    .map((entry) => ({
      block: entry.block,
      rank: terms.every((term) => entry.title.includes(term)) ? 0 : 1,
    }))
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.block);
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

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;

function updateTabUrl(
  nextTab: BlockTab,
  options: { hash?: string; mode?: 'push' | 'replace' } = {}
) {
  if (typeof window === 'undefined') return;

  const url = new URL(window.location.href);

  if (nextTab === 'featured') {
    url.searchParams.delete('tab');
  } else {
    url.searchParams.set('tab', nextTab);
  }

  if (options.hash !== undefined) {
    url.hash = options.hash;
  }

  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;

  if (nextUrl === currentUrl) return;

  if (options.mode === 'replace') {
    window.history.replaceState(null, '', nextUrl);
  } else {
    window.history.pushState(null, '', nextUrl);
  }
}

export function BlocksGallery({
  iframeHeights,
  locale,
}: {
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
}) {
  const searchParams = useSearchParams();
  const rawTab = searchParams?.get('tab') ?? null;
  const tab: BlockTab = isBlockTab(rawTab) ? rawTab : 'featured';

  return (
    <BlocksGalleryContent
      iframeHeights={iframeHeights}
      locale={locale}
      tab={tab}
    />
  );
}

export function BlocksGalleryFallback({
  iframeHeights,
  locale,
}: {
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
}) {
  return (
    <BlocksGalleryContent
      iframeHeights={iframeHeights}
      locale={locale}
      tab="featured"
    />
  );
}

function BlocksGalleryContent({
  iframeHeights,
  locale,
  tab,
}: {
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
  tab: BlockTab;
}) {
  const copy = COPY[locale];
  const [hashTarget, setHashTarget] = React.useState<HashTarget | null>(null);
  const [railOverflow, setRailOverflow] = React.useState<RailOverflow>('none');
  const [query, setQuery] = React.useState('');
  const [demoTopic, setDemoTopic] = React.useState<DemoTopicFilterValue>('all');
  const deferredQuery = React.useDeferredValue(query);
  // Clearing applies at once so hash and tab targets render in the same pass.
  const filterQuery = query.trim() ? deferredQuery.trim() : '';
  const filtering = filterQuery.length > 0;
  const railRef = React.useRef<HTMLDivElement>(null);
  const navRef = React.useRef<HTMLElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const tabRef = React.useRef(tab);

  React.useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  const selectTab = (value: BlockTab) => {
    setQuery('');
    setDemoTopic('all');
    setHashTarget(null);
    updateTabUrl(value, { hash: '', mode: 'push' });
  };

  const clearQuery = () => {
    setQuery('');
    setDemoTopic('all');
    inputRef.current?.focus({ preventScroll: true });
  };

  // Results render at the top of the panel, so pull it under the sticky nav
  // when the reader starts filtering from further down the page.
  const changeQuery = (value: string) => {
    const nav = navRef.current;
    const panel = panelRef.current;

    if (nav && panel) {
      const offset =
        panel.getBoundingClientRect().top - nav.getBoundingClientRect().bottom;

      if (offset < 0) window.scrollBy({ top: offset });
    }

    setQuery(value);
    setDemoTopic('all');
  };

  useIsomorphicLayoutEffect(() => {
    const rail = railRef.current;
    const update = () => {
      if (rail) setRailOverflow(getRailOverflow(rail));
    };

    update();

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
      const rawSlug = decodeURIComponent(window.location.hash.slice(1));
      const slug = getRetiredDemoAlias(rawSlug)?.target ?? rawSlug;
      const block = BLOCKS.find((item) => item.slug === slug);

      if (!block) return;

      setQuery('');
      setDemoTopic('all');
      const currentTab = tabRef.current;
      if (!getBlocksForTab(currentTab).includes(block)) {
        updateTabUrl(block.category, { hash: `#${slug}`, mode: 'replace' });
      }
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
    <div className="container-wrapper flex-1 px-0" data-slot="blocks-gallery">
      <div className="container mx-auto flex max-w-screen-xl flex-col px-4 sm:px-6">
        <header className="flex max-w-2xl flex-col gap-2 pt-5 pb-3 md:gap-3 md:pt-10 md:pb-7">
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            {copy.heading}
          </h1>
          <p className="text-base text-pretty text-muted-foreground">
            {copy.subtitle}
          </p>
          <div className="-ml-2 flex flex-wrap items-center gap-x-1 gap-y-1.5 sm:gap-x-1.5">
            <Button
              asChild
              className="h-8 gap-1 px-2 text-muted-foreground hover:text-foreground has-[>svg]:px-2 sm:px-2.5 sm:has-[>svg]:px-2.5 pointer-coarse:h-10"
              size="sm"
              variant="ghost"
            >
              <Link href={hrefWithLocale('/create', locale)}>
                {copy.builder}
                <ArrowRightIcon className="size-3.5" />
              </Link>
            </Button>
            <Button
              asChild
              className="h-8 gap-1 px-2 text-muted-foreground hover:text-foreground has-[>svg]:px-2 sm:px-2.5 sm:has-[>svg]:px-2.5 pointer-coarse:h-10"
              size="sm"
              variant="ghost"
            >
              <Link href={hrefWithLocale('/pricing', locale)}>
                {copy.pricing}
                <ArrowRightIcon className="size-3.5" />
              </Link>
            </Button>
          </div>
        </header>

        <nav
          ref={navRef}
          aria-label={copy.tabs}
          className="sticky top-(--header-height) z-20 -mx-4 flex min-w-0 flex-col border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:-mx-6 sm:px-6 md:mx-0 md:flex-row md:items-center md:gap-3 md:px-0"
        >
          <div
            ref={railRef}
            className="-mx-4 no-scrollbar min-w-0 snap-x snap-proximity scroll-px-4 overflow-x-auto data-[overflow=both]:[mask-image:linear-gradient(to_right,transparent_0.5rem,rgb(0_0_0/0.25)_1.75rem,black_3.75rem,black_calc(100%-3.75rem),rgb(0_0_0/0.25)_calc(100%-1.75rem),transparent_calc(100%-0.5rem))] data-[overflow=left]:[mask-image:linear-gradient(to_right,transparent_0.5rem,rgb(0_0_0/0.25)_1.75rem,black_3.75rem)] data-[overflow=right]:[mask-image:linear-gradient(to_right,black_calc(100%-3.75rem),rgb(0_0_0/0.25)_calc(100%-1.75rem),transparent_calc(100%-0.5rem))] sm:-mx-6 sm:scroll-px-6 md:mx-0 md:flex-1 md:scroll-px-0"
            data-overflow={railOverflow}
          >
            <div
              className="flex w-max items-center gap-5 px-4 sm:px-6 md:px-0"
              role="tablist"
            >
              {BLOCK_TABS.map((value) => {
                const active = !filtering && value === tab;

                return (
                  <button
                    key={value}
                    aria-selected={active}
                    className={cn(
                      'group -mb-px inline-flex h-10 snap-start items-center gap-1.5 border-b-2 text-sm whitespace-nowrap transition-colors',
                      active
                        ? 'border-foreground font-medium text-foreground'
                        : 'border-transparent text-muted-foreground hover:text-foreground'
                    )}
                    data-state={active ? 'active' : 'inactive'}
                    role="tab"
                    type="button"
                    onClick={() => selectTab(value)}
                  >
                    {BLOCK_TAB_LABELS[value][locale]}
                    <span
                      className={cn(
                        'text-xs font-normal tabular-nums transition-colors',
                        active
                          ? 'text-muted-foreground'
                          : 'text-muted-foreground group-hover:text-foreground'
                      )}
                    >
                      {getTabCount(value)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div
            className="order-first pt-2 md:order-none md:w-60 md:shrink-0 md:p-0"
            role="search"
          >
            <InputGroup className="h-9 shadow-none md:h-8">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                ref={inputRef}
                aria-label={copy.filter}
                autoComplete="off"
                className="h-full text-base sm:text-sm [&::-webkit-search-cancel-button]:appearance-none"
                enterKeyHint="search"
                placeholder={copy.filterPlaceholder}
                spellCheck={false}
                type="search"
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query) {
                    event.preventDefault();
                    setQuery('');
                    setDemoTopic('all');
                  }
                }}
              />
              {query && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    aria-label={copy.clearFilter}
                    className="extend-touch-target"
                    size="icon-xs"
                    title={copy.clearFilter}
                    onClick={clearQuery}
                  >
                    <XIcon />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
          </div>
        </nav>

        <div
          ref={panelRef}
          className="pt-4 pb-16 md:pt-6 md:pb-24"
          role={filtering ? undefined : 'tabpanel'}
        >
          {filtering ? (
            <FilteredBlocks
              iframeHeights={iframeHeights}
              locale={locale}
              query={filterQuery}
              onClear={clearQuery}
            />
          ) : tab === 'templates' ? (
            <section className="flex scroll-mt-28 flex-col gap-5">
              <p className="text-sm text-pretty text-muted-foreground">
                {copy.templatesDescription}
              </p>
              <HomeTemplatesPreview
                actions={{
                  agent: getTemplateActions('agent', locale),
                  paper: getTemplateActions('paper', locale),
                  space: getTemplateActions('space', locale),
                }}
                locale={locale}
              />
            </section>
          ) : (
            <div className="flex flex-col gap-6">
              {tab === 'starters' && (
                <p className="text-sm text-pretty text-muted-foreground">
                  {copy.startersDescription}
                </p>
              )}
              {tab === 'demos' && (
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
                  <p className="max-w-2xl text-sm text-pretty text-muted-foreground">
                    {copy.demosDescription}
                  </p>
                  <DemoTopicFilter
                    locale={locale}
                    value={demoTopic}
                    onValueChange={setDemoTopic}
                  />
                </div>
              )}
              <BlockList
                key={tab}
                iframeHeights={iframeHeights}
                locale={locale}
                tab={tab}
                topic={tab === 'demos' ? demoTopic : 'all'}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DemoTopicFilter({
  locale,
  value,
  onValueChange,
}: {
  locale: BlocksLocale;
  value: DemoTopicFilterValue;
  onValueChange: (value: DemoTopicFilterValue) => void;
}) {
  return (
    <div className="-mx-4 -my-1 no-scrollbar overflow-x-auto px-4 py-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:shrink-0 lg:overflow-visible lg:px-0">
      <div
        aria-label={COPY[locale].demoTopics}
        className="flex w-max items-center gap-1.5"
        role="group"
      >
        {DEMO_TOPIC_OPTIONS.map((option) => {
          const active = option.value === value;

          return (
            <button
              key={option.value}
              aria-pressed={active}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:h-9 pointer-coarse:px-3',
                active
                  ? 'border-foreground/60 bg-secondary text-foreground'
                  : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'
              )}
              data-state={active ? 'on' : 'off'}
              type="button"
              onClick={() => onValueChange(option.value)}
            >
              {DEMO_TOPIC_LABELS[option.value][locale]}
              <span className="text-muted-foreground tabular-nums">
                {option.count}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function FilteredBlocks({
  iframeHeights,
  locale,
  query,
  onClear,
}: {
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
  query: string;
  onClear: () => void;
}) {
  const copy = COPY[locale];
  const blocks = filterBlocks(query);

  if (blocks.length === 0) {
    return (
      <div
        className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-16 text-center"
        role="status"
      >
        <SearchIcon className="size-5 text-muted-foreground" />
        <p className="max-w-full text-sm break-words text-muted-foreground">
          {copy.noMatches(query)}
        </p>
        <Button
          className="h-8 shadow-none pointer-coarse:h-10"
          size="sm"
          type="button"
          variant="outline"
          onClick={onClear}
        >
          {copy.clearFilter}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div
        className="-my-1 flex min-w-0 items-center justify-between gap-3"
        role="status"
      >
        <p className="min-w-0 truncate text-sm text-muted-foreground">
          <span className="font-medium text-foreground tabular-nums">
            {blocks.length}
          </span>{' '}
          {copy.matches(blocks.length)} "{query}"
        </p>
        <Button
          className="extend-touch-target h-7 shrink-0 px-2 text-muted-foreground hover:text-foreground"
          size="sm"
          type="button"
          variant="ghost"
          onClick={onClear}
        >
          {copy.clear}
        </Button>
      </div>
      <div className="flex flex-col gap-14 md:gap-16">
        {blocks.map((block) => (
          <BlockPreviewFrame
            key={block.slug}
            block={block}
            iframeHeight={iframeHeights?.[block.slug]}
            locale={locale}
            showInstallCommand={block.tier !== 'Demo'}
          />
        ))}
      </div>
    </div>
  );
}

function BlockList({
  iframeHeights,
  locale,
  tab,
  topic,
}: {
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
  tab: BlockTab;
  topic: DemoTopicFilterValue;
}) {
  const blocks = getBlocksForTab(tab).filter(
    (block) => topic === 'all' || block.topic === topic
  );

  return (
    <div className="flex flex-col gap-14 md:gap-16">
      {blocks.map((block) => (
        <BlockPreviewFrame
          key={block.slug}
          block={block}
          iframeHeight={iframeHeights?.[block.slug]}
          locale={locale}
          showInstallCommand={block.tier !== 'Demo'}
        />
      ))}
    </div>
  );
}
