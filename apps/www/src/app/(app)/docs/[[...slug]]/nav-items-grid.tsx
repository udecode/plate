'use client';

import { FileTextIcon, SearchIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import {
  createElement,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { Icons } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { getDocIcon } from '@/config/docs-icons';
import { useDedupeNavItems } from '@/hooks/use-dedupe-nav-items';
import { useSlashFocus } from '@/hooks/use-slash-focus';
import { useLocale } from '@/hooks/useLocale';
import { getLocalizedNavTitle } from '@/lib/docs-nav-helpers';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

import { failInvariant } from '../../../../lib/failInvariant';
import {
  countNavCards,
  filterNavSections,
  getNavSectionId,
  getNavSections,
} from './nav-items-filter';
import { NavItemsSectionStrip } from './nav-items-section-strip';

/** A shorter list is faster to read than to filter. */
const FILTER_MIN_ITEMS = 7;

function clearStaleHash() {
  if (window.location.hash) {
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.search}`
    );
  }
}

const CATEGORY_HEADERS: Record<
  string,
  { description: string; descriptionCn: string; title: string; titleCn: string }
> = {
  api: {
    description: 'Browse Plate core, React, and document APIs.',
    descriptionCn: '浏览 Plate 核心、React 与文档 API。',
    title: 'API',
    titleCn: 'API',
  },
  example: {
    description: 'Browse runnable Plate integration examples.',
    descriptionCn: '浏览可运行的 Plate 集成示例。',
    title: 'Examples',
    titleCn: '示例',
  },
  plugin: {
    description: 'Browse editor plugins, behaviors, and UI primitives.',
    descriptionCn: '浏览编辑器功能插件与 UI 原语。',
    title: 'Plugins',
    titleCn: '插件',
  },
};

const GRID_COPY = {
  cn: {
    anchor: (title: string) => `${title}的链接`,
    clear: '清除筛选',
    count: (shown: number, total: number) => `显示 ${shown} / ${total}`,
    empty: (query: string) => `没有与 "${query}" 匹配的结果`,
    emptyHint: '试试更短的关键词，或清除筛选查看全部内容。',
    label: '按标题、描述或分类筛选',
    placeholder: '筛选...',
    sections: '分类',
  },
  en: {
    anchor: (title: string) => `Link to ${title}`,
    clear: 'Clear filter',
    count: (shown: number, total: number) => `Showing ${shown} of ${total}`,
    empty: (query: string) => `No results for "${query}"`,
    emptyHint: 'Try a shorter term, or clear the filter to see everything.',
    label: 'Filter by title, description, or section',
    placeholder: 'Filter...',
    sections: 'Sections',
  },
} as const;

export function NavItemCard({
  category,
  item,
}: {
  category: string;
  item: SidebarNavItem;
}) {
  const locale = useLocale();
  const showIcon = category !== 'api';
  const Icon = showIcon ? (getDocIcon(item, category) ?? FileTextIcon) : null;
  const title = getLocalizedNavTitle(item, locale);

  return (
    <Link
      key={item.href}
      className="block min-w-0 rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      href={hrefWithLocale(
        item.href ?? failInvariant('Expected value to be defined'),
        locale
      )}
    >
      <Card className="h-full min-w-0 border-border/70 bg-card/60 p-0 shadow-none transition-colors hover:border-foreground/20 hover:bg-muted/40">
        <CardContent
          className={cn(
            'flex min-w-0 items-start',
            showIcon ? 'gap-3 p-3' : 'px-4 py-3.5'
          )}
        >
          {Icon ? (
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background">
              {createElement(Icon, { className: 'size-5 text-foreground/80' })}
            </div>
          ) : null}
          <div
            className={cn(
              'min-w-0 flex-1',
              showIcon ? 'space-y-0.5' : 'space-y-1'
            )}
          >
            <CardTitle className="text-sm leading-snug font-medium wrap-anywhere">
              {title}
            </CardTitle>
            {item.description && (
              <p className="line-clamp-2 text-xs leading-snug text-pretty text-muted-foreground">
                {item.description}
              </p>
            )}
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

export function NavItemsGrid({
  category,
  footer,
  groups: initialGroups,
  roots,
}: {
  category: string;
  groups: SidebarNavItem[];
  footer?: ReactNode;
  roots?: SidebarNavItem[];
}) {
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const locale = useLocale();
  const copy = GRID_COPY[locale === 'cn' ? 'cn' : 'en'];
  const groups = useDedupeNavItems(initialGroups);

  useSlashFocus(filterRef);

  useEffect(() => {
    const hash = window.location.hash.slice(1);

    if (!hash) return;

    let id = hash;

    try {
      id = decodeURIComponent(hash);
    } catch {
      // Keep raw hash when it contains invalid percent-encoding.
    }

    const target = document.getElementById(id);

    if (target) {
      target.scrollIntoView({ block: 'start' });
    }
  }, []);

  const allSections = useMemo(() => {
    const lastGroup = groups.at(-1);

    return getNavSections(
      lastGroup && roots?.length
        ? [
            ...groups.slice(0, -1),
            { ...lastGroup, items: [...(lastGroup.items ?? []), ...roots] },
          ]
        : groups
    );
  }, [groups, roots]);
  const query = filter.trim();
  const sections = useMemo(
    () => filterNavSections(allSections, query),
    [allSections, query]
  );
  const shownCount = countNavCards(sections);
  const totalCount = countNavCards(allSections);
  const showFilter = totalCount >= FILTER_MIN_ITEMS;

  const clearFilter = () => {
    clearStaleHash();
    setFilter('');
    filterRef.current?.focus();
  };

  const header = CATEGORY_HEADERS[category];
  const pageTitle = header
    ? locale === 'cn'
      ? header.titleCn
      : header.title
    : undefined;
  const pageDescription = header
    ? locale === 'cn'
      ? header.descriptionCn
      : header.description
    : undefined;

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-6 lg:py-8">
        {pageTitle ? (
          <div className="mb-6 flex flex-col gap-2">
            <h1 className="scroll-m-24 text-[28px] leading-tight font-semibold tracking-[-0.02em] text-balance sm:text-3xl">
              {pageTitle}
            </h1>
            {pageDescription ? (
              <p className="max-w-[75ch] text-[1.05rem] text-muted-foreground sm:text-base sm:text-balance">
                {pageDescription}
              </p>
            ) : null}
          </div>
        ) : null}
        {showFilter && (
          <div className="mb-4">
            <InputGroup className="h-10 rounded-lg bg-background shadow-none sm:h-9 sm:max-w-sm pointer-coarse:h-10">
              <InputGroupAddon>
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                ref={filterRef}
                aria-keyshortcuts="/"
                aria-label={copy.label}
                autoComplete="off"
                className="scroll-mt-32 text-base md:text-sm pointer-coarse:text-base"
                placeholder={copy.placeholder}
                spellCheck={false}
                value={filter}
                onChange={(event) => {
                  clearStaleHash();
                  setFilter(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  if (filter) {
                    clearStaleHash();
                    setFilter('');
                  } else {
                    event.currentTarget.blur();
                  }
                }}
              />
              {filter ? (
                <InputGroupAddon align="inline-end">
                  {query ? (
                    <span
                      aria-hidden
                      className="text-xs font-normal whitespace-nowrap tabular-nums"
                    >
                      {copy.count(shownCount, totalCount)}
                    </span>
                  ) : null}
                  <InputGroupButton
                    aria-label={copy.clear}
                    className="extend-touch-target"
                    size="icon-xs"
                    title={copy.clear}
                    onClick={clearFilter}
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
            <p className="sr-only" role="status">
              {query ? copy.count(shownCount, totalCount) : ''}
            </p>
          </div>
        )}
        {allSections.length > 1 && sections.length > 0 ? (
          <NavItemsSectionStrip
            label={copy.sections}
            locale={locale}
            sections={sections}
          />
        ) : null}
        {query && shownCount === 0 ? (
          <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed px-6 py-12 text-center">
            <div className="flex max-w-full flex-col gap-1">
              <p className="text-sm font-medium wrap-anywhere">
                {copy.empty(query)}
              </p>
              <p className="text-sm text-pretty text-muted-foreground">
                {copy.emptyHint}
              </p>
            </div>
            <Button
              className="pointer-coarse:h-9"
              size="sm"
              variant="outline"
              onClick={clearFilter}
            >
              {copy.clear}
            </Button>
          </div>
        ) : null}
        <div className="space-y-12">
          {sections.map(({ cards, group }, sectionIndex) => {
            const groupTitle = getLocalizedNavTitle(group, locale);
            const hideDuplicateHeading =
              sectionIndex === 0 &&
              Boolean(pageTitle) &&
              groupTitle === pageTitle;
            const groupId = getNavSectionId(group);

            return (
              <section key={group.title ?? group.items?.[0]?.href}>
                {group.title && !hideDuplicateHeading && (
                  <h2
                    id={groupId}
                    className="group mb-4 flex scroll-mt-30 items-baseline gap-2 font-heading text-xl font-semibold tracking-tight"
                  >
                    <span className="min-w-0 text-balance wrap-anywhere">
                      {groupTitle}
                    </span>
                    <span className="shrink-0 text-sm font-normal tracking-normal text-muted-foreground tabular-nums">
                      {cards.length}
                    </span>
                    <a
                      aria-label={copy.anchor(groupTitle ?? group.title)}
                      className="extend-touch-target mt-0.5 -ml-1 shrink-0 self-start rounded-sm p-1 text-muted-foreground/35 transition-colors outline-none group-hover:text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:text-muted-foreground"
                      href={`#${groupId}`}
                    >
                      <Icons.pragma aria-hidden className="size-4" />
                    </a>
                  </h2>
                )}
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {cards.map((item) => (
                    <NavItemCard
                      key={item.href}
                      category={category}
                      item={item}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
        {footer}
      </div>
    </div>
  );
}
