'use client';

import { ArrowRightIcon, SearchIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { isEditableEventTarget } from '@/lib/is-editable-target';
import { getRetiredDemoAlias } from '@/lib/retired-demo-aliases';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  BLOCKS,
  type BlockTab,
  getBlocksForTab,
  isBlockTab,
} from './blocks-catalog';
import { BLOCKS_GALLERY_COPY, type BlocksLocale } from './blocks-gallery-copy';
import {
  type DemoTopicFilterValue,
  FilteredBlocks,
  TabBlocks,
} from './blocks-gallery-views';
import { BlocksTabRail } from './blocks-tab-rail';

type HashTarget = { behavior: ScrollBehavior; slug: string };

function updateTabUrl(
  nextTab: BlockTab,
  options: { hash: string; mode: 'push' | 'replace' }
) {
  const url = new URL(window.location.href);

  if (nextTab === 'featured') {
    url.searchParams.delete('tab');
  } else {
    url.searchParams.set('tab', nextTab);
  }

  url.hash = options.hash;

  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;

  if (nextUrl === currentUrl) return;

  if (options.mode === 'replace') {
    window.history.replaceState(null, '', nextUrl);
  } else {
    window.history.pushState(null, '', nextUrl);
  }
}

export function BlocksGallery(props: {
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
}) {
  const rawTab = useSearchParams()?.get('tab') ?? null;

  return (
    <BlocksGalleryContent
      {...props}
      tab={isBlockTab(rawTab) ? rawTab : 'featured'}
    />
  );
}

export function BlocksGalleryFallback(props: {
  iframeHeights?: Readonly<Record<string, number>>;
  locale: BlocksLocale;
}) {
  return <BlocksGalleryContent {...props} tab="featured" />;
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
  const copy = BLOCKS_GALLERY_COPY[locale];
  const [hashTarget, setHashTarget] = React.useState<HashTarget | null>(null);
  const [query, setQuery] = React.useState('');
  const [demoTopic, setDemoTopic] = React.useState<DemoTopicFilterValue>('all');
  const deferredQuery = React.useDeferredValue(query);
  // Clearing applies at once so hash and tab targets render in the same pass.
  const filterQuery = query.trim() ? deferredQuery.trim() : '';
  const filtering = filterQuery.length > 0;
  const navRef = React.useRef<HTMLElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const tabRef = React.useRef(tab);

  React.useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  const resetFilters = () => {
    setQuery('');
    setDemoTopic('all');
  };

  const selectTab = (value: BlockTab) => {
    resetFilters();
    setHashTarget(null);
    updateTabUrl(value, { hash: '', mode: 'push' });
  };

  const clearQuery = () => {
    resetFilters();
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

  // The site command menu also opens on `/` from a document listener, so this
  // page claims the key in the capture phase. Docs search keeps Cmd/Ctrl+K.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== '/' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isEditableEventTarget(event) ||
        (event.target instanceof Element &&
          event.target.closest('[role="dialog"]'))
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      inputRef.current?.focus();
      inputRef.current?.select();
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });

    return () =>
      window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  React.useEffect(() => {
    const openHash = (behavior: ScrollBehavior) => {
      const rawSlug = decodeURIComponent(window.location.hash.slice(1));
      const slug = getRetiredDemoAlias(rawSlug)?.target ?? rawSlug;
      const block = BLOCKS.find((item) => item.slug === slug);

      if (!block) {
        setHashTarget(null);

        return;
      }

      setQuery('');
      setDemoTopic('all');
      if (!getBlocksForTab(tabRef.current).includes(block)) {
        updateTabUrl(block.category, { hash: `#${slug}`, mode: 'replace' });
      }
      setHashTarget({ behavior, slug });
    };
    const onHashChange = () =>
      openHash(
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth'
      );

    openHash('auto');
    window.addEventListener('hashchange', onHashChange);

    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // A block in another tab can mount after its hash arrives, so a tab change
  // retries the scroll.
  React.useEffect(() => {
    if (!hashTarget) return;

    document
      .getElementById(hashTarget.slug)
      ?.scrollIntoView({ behavior: hashTarget.behavior, block: 'start' });
  }, [hashTarget, tab]);

  return (
    <div className="container-wrapper flex-1 px-0" data-slot="blocks-gallery">
      <div className="container mx-auto flex max-w-screen-xl flex-col px-4 sm:px-6">
        <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 pt-4 pb-3 md:gap-x-10 md:pt-7 md:pb-5">
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            {copy.heading}
          </h1>
          <p className="col-span-2 row-start-2 max-w-2xl text-sm text-pretty text-muted-foreground md:col-span-1 md:text-base">
            {copy.subtitle}
          </p>
          <div className="col-start-2 row-start-1 -mr-2.5 flex items-center gap-1 md:row-span-2 md:-mb-1 md:self-end">
            <Button
              asChild
              className="extend-touch-target shadow-none"
              size="sm"
              variant="outline"
            >
              <Link
                aria-label={copy.builder}
                href={hrefWithLocale('/create', locale)}
              >
                <span className="sm:hidden">{copy.builderShort}</span>
                <span className="max-sm:hidden">{copy.builder}</span>
              </Link>
            </Button>
            <Button
              asChild
              className="extend-touch-target gap-1 text-muted-foreground hover:text-foreground"
              size="sm"
              variant="ghost"
            >
              <Link
                aria-label={copy.pricing}
                href={hrefWithLocale('/pricing?from=blocks', locale)}
              >
                <span className="sm:hidden">{copy.pricingShort}</span>
                <span className="max-sm:hidden">{copy.pricing}</span>
                <ArrowRightIcon className="size-3.5" />
              </Link>
            </Button>
          </div>
        </header>

        <nav
          ref={navRef}
          aria-label={copy.tabs}
          className="sticky top-(--header-height) z-20 -mx-4 flex min-w-0 flex-col gap-1 border-b bg-background/95 px-4 pt-2 backdrop-blur-xs supports-backdrop-filter:bg-background/85 sm:-mx-6 sm:px-6 md:mx-0 md:flex-row md:items-center md:gap-4 md:px-0 md:pt-0"
        >
          <BlocksTabRail
            filtering={filtering}
            locale={locale}
            tab={tab}
            onSelect={selectTab}
          />
          <div
            className="order-first md:order-none md:w-64 md:shrink-0"
            role="search"
          >
            <InputGroup className="h-9 bg-background shadow-none md:h-8">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                ref={inputRef}
                aria-keyshortcuts="/"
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
                    resetFilters();
                  }
                }}
              />
              {query ? (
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
              ) : (
                <InputGroupAddon
                  aria-hidden
                  align="inline-end"
                  className="hidden group-focus-within/input-group:hidden md:flex pointer-coarse:hidden"
                >
                  <kbd className="pointer-events-none flex h-5 min-w-5 items-center justify-center border bg-muted/60 px-1 font-sans text-[0.7rem]">
                    /
                  </kbd>
                </InputGroupAddon>
              )}
            </InputGroup>
          </div>
        </nav>

        <div
          ref={panelRef}
          className="pt-4 pb-16 md:pt-5 md:pb-24"
          role={filtering ? undefined : 'tabpanel'}
        >
          {filtering ? (
            <FilteredBlocks
              iframeHeights={iframeHeights}
              locale={locale}
              query={filterQuery}
              onClear={clearQuery}
            />
          ) : (
            <TabBlocks
              demoTopic={demoTopic}
              iframeHeights={iframeHeights}
              locale={locale}
              tab={tab}
              onDemoTopicChange={setDemoTopic}
            />
          )}
        </div>
      </div>
    </div>
  );
}
