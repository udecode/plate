import { SearchIcon } from 'lucide-react';

import { HomeTemplatesPreview } from '@/app/(app)/_components/home-templates-preview';
import { Button } from '@/components/ui/button';
import type { TemplateAppId } from '@/lib/template-demos';
import { hrefWithLocale } from '@/lib/withLocale';

import { BlockCardGrid, CompactTemplatesStrip } from './block-card-grid';
import { BlockPreviewFrame } from './block-preview-frame';
import {
  type Block,
  type BlockTab,
  DEMO_TOPIC_LABELS,
  DEMO_TOPICS,
  getBlocksForTab,
  getBlockTemplate,
  searchBlocksCatalog,
} from './blocks-catalog';
import {
  BLOCKS_GALLERY_COPY,
  type BlocksLocale,
  TAB_DESCRIPTIONS,
} from './blocks-gallery-copy';

export type DemoTopicFilterValue = keyof typeof DEMO_TOPIC_LABELS;

const matchesTopic = (block: Block, topic: DemoTopicFilterValue) =>
  topic === 'all' || block.topic === topic;

const DEMO_TOPIC_OPTIONS = (['all', ...DEMO_TOPICS] as const).map((value) => ({
  count: getBlocksForTab('demos').filter((block) => matchesTopic(block, value))
    .length,
  value,
}));

export function TabBlocks({
  demoTopic,
  iframeHeights,
  locale,
  tab,
  onDemoTopicChange,
  onSelectTab,
}: {
  demoTopic: DemoTopicFilterValue;
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
  tab: BlockTab;
  onDemoTopicChange: (value: DemoTopicFilterValue) => void;
  onSelectTab?: (tab: BlockTab) => void;
}) {
  const description = TAB_DESCRIPTIONS[locale][tab];
  const tabBlocks = getBlocksForTab(tab).filter((block) =>
    matchesTopic(block, tab === 'demos' ? demoTopic : 'all')
  );

  return (
    <div className="flex flex-col gap-5 md:gap-6">
      {description && (
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
          <p className="max-w-2xl text-sm text-pretty text-muted-foreground">
            {description}
          </p>
          {tab === 'demos' && (
            <DemoTopicFilter
              locale={locale}
              value={demoTopic}
              onValueChange={onDemoTopicChange}
            />
          )}
        </div>
      )}
      {tab === 'templates' ? (
        <TemplateList locale={locale} />
      ) : tab === 'demos' ? (
        <BlockCardGrid key={tab} blocks={tabBlocks} locale={locale} />
      ) : tab === 'featured' ? (
        <>
          <FeaturedJumpStrip
            blocks={tabBlocks}
            locale={locale}
            onSelectTemplatesTab={() => onSelectTab?.('templates')}
          />
          <BlockList
            key={tab}
            blocks={tabBlocks}
            iframeHeights={iframeHeights}
            locale={locale}
          />
          <CompactTemplatesStrip
            locale={locale}
            onSelectTemplatesTab={() => onSelectTab?.('templates')}
          />
        </>
      ) : (
        <BlockList
          key={tab}
          blocks={tabBlocks}
          iframeHeights={iframeHeights}
          locale={locale}
        />
      )}
    </div>
  );
}

function FeaturedJumpStrip({
  blocks,
  locale,
  onSelectTemplatesTab,
}: {
  blocks: readonly Block[];
  locale: BlocksLocale;
  onSelectTemplatesTab: () => void;
}) {
  const copy = BLOCKS_GALLERY_COPY[locale];

  return (
    <div
      aria-label={copy.featuredJump}
      className="-mx-4 no-scrollbar flex scroll-px-4 flex-nowrap items-center gap-1.5 overflow-x-auto overscroll-x-contain px-4 py-0.5 sm:-mx-6 sm:scroll-px-6 sm:px-6 md:mx-0 md:flex-wrap md:px-0"
      data-slot="featured-jump-strip"
    >
      {blocks.map((block) => (
        <a
          key={block.slug}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border/80 bg-background px-2.5 text-xs text-muted-foreground transition-colors outline-none hover:border-foreground/25 hover:bg-muted/50 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:h-9"
          href={`#${block.slug}`}
        >
          <span>{block.title}</span>
        </a>
      ))}
      <button
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-indigo-200/80 bg-indigo-50/60 px-2.5 text-xs font-medium text-indigo-700 transition-colors outline-none hover:bg-indigo-100/70 focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:border-indigo-800/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-950 pointer-coarse:h-9"
        type="button"
        onClick={onSelectTemplatesTab}
      >
        <span>{copy.allTemplates}</span>
      </button>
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
    <div
      aria-label={BLOCKS_GALLERY_COPY[locale].demoTopics}
      className="-mx-4 -my-1 no-scrollbar flex scroll-px-4 flex-nowrap items-center gap-1 overflow-x-auto overscroll-x-contain px-4 py-1 sm:-mx-6 sm:scroll-px-6 sm:gap-1.5 sm:px-6 lg:mx-0 lg:shrink-0 lg:scroll-px-0 lg:px-0"
      role="group"
    >
      {DEMO_TOPIC_OPTIONS.map((option) => (
        <button
          key={option.value}
          aria-pressed={option.value === value}
          className="group inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=off]:text-muted-foreground data-[state=off]:hover:bg-muted/50 data-[state=off]:hover:text-foreground data-[state=on]:border-transparent data-[state=on]:bg-foreground data-[state=on]:text-background sm:gap-1.5 sm:px-2.5 pointer-coarse:h-9"
          data-state={option.value === value ? 'on' : 'off'}
          type="button"
          onClick={() => onValueChange(option.value)}
        >
          {DEMO_TOPIC_LABELS[option.value][locale]}
          <span className="tabular-nums group-data-[state=on]:text-background/70">
            {option.count}
          </span>
        </button>
      ))}
    </div>
  );
}

export function FilteredBlocks({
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
  const copy = BLOCKS_GALLERY_COPY[locale];
  const { groups, matchedKeywords, totalMatches } = searchBlocksCatalog(query);

  if (totalMatches === 0) {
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
      <div className="-my-1 flex min-w-0 items-center gap-3" role="status">
        <p className="min-w-0 truncate text-sm text-muted-foreground">
          <span className="font-medium text-foreground tabular-nums">
            {totalMatches}
          </span>{' '}
          {copy.matches(totalMatches)} "{query}"
        </p>
      </div>
      {groups.map((group) =>
        group.kind === 'templates' ? (
          <TemplateList
            key={`templates-${group.templates.join('-')}`}
            locale={locale}
            templates={group.templates}
          />
        ) : (
          <BlockList
            key={`blocks-${group.blocks.map((block) => block.slug).join('-')}`}
            blocks={group.blocks}
            iframeHeights={iframeHeights}
            locale={locale}
            matchedKeywords={matchedKeywords}
          />
        )
      )}
    </div>
  );
}

function TemplateList({
  locale,
  templates,
}: {
  locale: BlocksLocale;
  templates?: readonly TemplateAppId[];
}) {
  const copy = BLOCKS_GALLERY_COPY[locale];
  const getTemplateActions = (name: TemplateAppId) => [
    {
      href: hrefWithLocale(getBlockTemplate(name).docsHref, locale),
      label: copy.templateDocs,
    },
    {
      href: hrefWithLocale(`/pricing?from=${name}#pro-deliverables`, locale),
      label: copy.templatePricing,
    },
  ];

  return (
    <HomeTemplatesPreview
      actions={{
        agent: getTemplateActions('agent'),
        paper: getTemplateActions('paper'),
        space: getTemplateActions('space'),
      }}
      locale={locale}
      templates={templates}
    />
  );
}

function BlockList({
  blocks,
  iframeHeights,
  locale,
  matchedKeywords,
}: {
  blocks: readonly Block[];
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
  matchedKeywords?: Readonly<Record<string, readonly string[]>>;
}) {
  return (
    <div className="flex flex-col gap-14 md:gap-16">
      {blocks.map((block) => (
        <BlockPreviewFrame
          key={block.slug}
          block={block}
          iframeHeight={iframeHeights?.[block.slug]}
          locale={locale}
          matchedKeywords={matchedKeywords?.[block.slug]}
          showInstallCommand={block.tier === 'MIT'}
        />
      ))}
    </div>
  );
}
