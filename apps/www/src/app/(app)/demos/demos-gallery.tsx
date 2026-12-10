'use client';

import { ArrowRightIcon, SearchIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { BlockPreviewFrame } from '@/app/(app)/blocks/block-preview-frame';
import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { cn } from '@/lib/utils';

import {
  DEMO_TAB_LABELS,
  DEMO_TABS,
  DEMOS,
  type DemoItem,
  type DemoTab,
  getDemosForTab,
  getDemoTabCount,
} from './demos-catalog';

const INITIAL_VISIBLE = 5;

const SEARCH_INDEX = DEMOS.map((demo) => ({
  demo,
  text: [
    demo.title,
    demo.description,
    demo.slug,
    DEMO_TAB_LABELS[demo.category],
  ]
    .join(' ')
    .toLowerCase(),
  title: demo.title.toLowerCase(),
}));

function filterDemos(query: string): DemoItem[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  return SEARCH_INDEX.filter((entry) =>
    terms.every((term) => entry.text.includes(term))
  )
    .map((entry) => ({
      demo: entry.demo,
      rank: terms.every((term) => entry.title.includes(term)) ? 0 : 1,
    }))
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.demo);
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

export function DemosGallery({
  iframeHeights,
}: {
  iframeHeights?: Readonly<Record<string, number>>;
}) {
  const [tab, setTab] = React.useState<DemoTab>('all');
  const [hashTarget, setHashTarget] = React.useState<HashTarget | null>(null);
  const [railOverflow, setRailOverflow] = React.useState<RailOverflow>('none');
  const [query, setQuery] = React.useState('');
  const deferredQuery = React.useDeferredValue(query);
  const filterQuery = query.trim() ? deferredQuery.trim() : '';
  const filtering = filterQuery.length > 0;
  const railRef = React.useRef<HTMLDivElement>(null);
  const navRef = React.useRef<HTMLElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const selectTab = (value: DemoTab) => {
    setQuery('');
    setTab(value);
  };

  const clearQuery = () => {
    setQuery('');
    inputRef.current?.focus({ preventScroll: true });
  };

  const changeQuery = (value: string) => {
    const nav = navRef.current;
    const panel = panelRef.current;

    if (nav && panel) {
      const offset =
        panel.getBoundingClientRect().top - nav.getBoundingClientRect().bottom;

      if (offset < 0) window.scrollBy({ top: offset });
    }

    setQuery(value);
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
      const demo = DEMOS.find((item) => item.slug === slug);

      if (!demo) return;

      setQuery('');
      setTab((current) =>
        getDemosForTab(current).includes(demo) ? current : demo.category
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
    <div className="container-wrapper flex-1" data-slot="demos-gallery">
      <div className="container mx-auto flex max-w-screen-xl flex-col px-4 md:px-6">
        <header className="flex max-w-2xl flex-col gap-3 pt-8 pb-6 md:pt-10 md:pb-7">
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            Interactive demos
          </h1>
          <p className="text-base text-pretty text-muted-foreground">
            Live concept demos and prototypes built with Plate.
          </p>
          <div className="-ml-2 flex flex-wrap items-center gap-x-1 gap-y-1.5 sm:gap-x-1.5">
            <Button
              asChild
              className="h-8 gap-1 px-2 text-muted-foreground hover:text-foreground has-[>svg]:px-2 sm:px-2.5 sm:has-[>svg]:px-2.5 pointer-coarse:h-10"
              size="sm"
              variant="ghost"
            >
              <Link href="/blocks">
                Browse installable blocks
                <ArrowRightIcon className="size-3.5" />
              </Link>
            </Button>
          </div>
        </header>

        <nav
          ref={navRef}
          aria-label="Demo categories"
          className="sticky top-(--header-height) z-20 flex min-w-0 flex-col border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:flex-row md:items-center md:gap-3"
        >
          <div
            ref={railRef}
            className="no-scrollbar min-w-0 overflow-x-auto data-[overflow=both]:[mask-image:linear-gradient(to_right,transparent,black_2.5rem,black_calc(100%-2.5rem),transparent)] data-[overflow=left]:[mask-image:linear-gradient(to_right,transparent,black_2.5rem)] data-[overflow=right]:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)] md:flex-1"
            data-overflow={railOverflow}
          >
            <div className="flex w-max items-center gap-5" role="tablist">
              {DEMO_TABS.map((value) => {
                const active = !filtering && value === tab;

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
                    onClick={() => selectTab(value)}
                  >
                    {DEMO_TAB_LABELS[value]}
                    <span
                      className={cn(
                        'text-xs font-normal tabular-nums transition-colors',
                        active
                          ? 'text-muted-foreground'
                          : 'text-muted-foreground group-hover:text-foreground'
                      )}
                    >
                      {getDemoTabCount(value)}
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
                aria-label="Filter demos"
                autoComplete="off"
                className="h-full text-base sm:text-sm [&::-webkit-search-cancel-button]:appearance-none"
                enterKeyHint="search"
                placeholder="Filter demos"
                spellCheck={false}
                type="search"
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query) {
                    event.preventDefault();
                    setQuery('');
                  }
                }}
              />
              {query && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    aria-label="Clear filter"
                    className="extend-touch-target"
                    size="icon-xs"
                    title="Clear filter"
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
          className="pt-6 pb-16 md:pb-24"
          role={filtering ? undefined : 'tabpanel'}
        >
          {filtering ? (
            <FilteredDemos
              iframeHeights={iframeHeights}
              query={filterQuery}
              onClear={clearQuery}
            />
          ) : (
            <DemoList
              key={tab}
              iframeHeights={iframeHeights}
              tab={tab}
              targetSlug={hashTarget?.slug}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function FilteredDemos({
  iframeHeights,
  query,
  onClear,
}: {
  iframeHeights?: Readonly<Record<string, number>>;
  query: string;
  onClear: () => void;
}) {
  const demos = filterDemos(query);

  if (demos.length === 0) {
    return (
      <div
        className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-16 text-center"
        role="status"
      >
        <SearchIcon className="size-5 text-muted-foreground" />
        <p className="max-w-full text-sm break-words text-muted-foreground">
          No demos match "{query}".
        </p>
        <Button
          className="h-8 shadow-none pointer-coarse:h-10"
          size="sm"
          type="button"
          variant="outline"
          onClick={onClear}
        >
          Clear filter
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
            {demos.length}
          </span>{' '}
          {demos.length === 1 ? 'match for' : 'matches for'} "{query}"
        </p>
        <Button
          className="extend-touch-target h-7 shrink-0 px-2 text-muted-foreground hover:text-foreground"
          size="sm"
          type="button"
          variant="ghost"
          onClick={onClear}
        >
          Clear
        </Button>
      </div>
      <div className="flex flex-col gap-14 md:gap-16">
        {demos.map((demo) => (
          <BlockPreviewFrame
            key={demo.slug}
            block={demo}
            iframeHeight={iframeHeights?.[demo.slug]}
            locale="en"
            showInstallCommand={false}
          />
        ))}
      </div>
    </div>
  );
}

function DemoList({
  iframeHeights,
  tab,
  targetSlug,
}: {
  iframeHeights?: Readonly<Record<string, number>>;
  tab: DemoTab;
  targetSlug?: string;
}) {
  const demos = getDemosForTab(tab);
  const [expanded, setExpanded] = React.useState(
    demos.length <= INITIAL_VISIBLE + 1
  );
  const targetIndex = demos.findIndex((demo) => demo.slug === targetSlug);
  const visible = expanded
    ? demos.length
    : Math.max(INITIAL_VISIBLE, targetIndex + 1);
  const hidden = demos.length - visible;

  return (
    <div className="flex flex-col gap-14 md:gap-16">
      {demos.slice(0, visible).map((demo) => (
        <BlockPreviewFrame
          key={demo.slug}
          block={demo}
          iframeHeight={iframeHeights?.[demo.slug]}
          locale="en"
          showInstallCommand={false}
        />
      ))}
      {hidden > 0 && (
        <Button
          className="self-center"
          type="button"
          variant="outline"
          onClick={() => setExpanded(true)}
        >
          Show {hidden} more
        </Button>
      )}
    </div>
  );
}
