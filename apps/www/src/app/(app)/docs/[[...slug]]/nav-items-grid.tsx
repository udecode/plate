'use client';

import { FileTextIcon, SearchIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { createElement, useEffect, useMemo, useRef, useState } from 'react';

import { Icons } from '@/components/icons';
import { H3 } from '@/components/typography';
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
import { useLocale } from '@/hooks/useLocale';
import {
  getLocalizedNavTitle,
  normalizeDocsHref,
} from '@/lib/docs-nav-helpers';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

import { failInvariant } from '../../../../lib/failInvariant';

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
    label: '按标题或描述筛选',
    placeholder: '筛选...',
  },
  en: {
    anchor: (title: string) => `Link to ${title}`,
    clear: 'Clear filter',
    count: (shown: number, total: number) => `Showing ${shown} of ${total}`,
    empty: (query: string) => `No results for "${query}"`,
    emptyHint: 'Try a shorter term, or clear the filter to see everything.',
    label: 'Filter by title or description',
    placeholder: 'Filter...',
  },
} as const;

const CATEGORY_INDEX_HREFS = new Set([
  '/docs/api',
  '/docs/examples',
  '/docs/plugins',
]);

const flattenItems = (items: SidebarNavItem[]): SidebarNavItem[] => {
  const result: SidebarNavItem[] = [];

  for (const item of items) {
    if (item.href && !CATEGORY_INDEX_HREFS.has(normalizeDocsHref(item.href))) {
      result.push(item);
    }

    if (item.items?.length) {
      result.push(...flattenItems(item.items));
    }
  }

  return result;
};

const ASCII_ALNUM_RE = /[a-z0-9]/u;

function splitCamelCase(text: string): string {
  return text
    .replaceAll(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replaceAll(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2');
}

function matchesWordStart(text: string, token: string): boolean {
  if (!text || !token) return false;

  if (!ASCII_ALNUM_RE.test(token[0] ?? '')) {
    return text.includes(token);
  }

  let index = text.indexOf(token);

  while (index !== -1) {
    if (index === 0 || !ASCII_ALNUM_RE.test(text[index - 1] ?? '')) {
      return true;
    }

    index = text.indexOf(token, index + 1);
  }

  return false;
}

function matchesFieldWordStart(raw: string, token: string): boolean {
  if (!raw || !token) return false;

  const lower = raw.toLowerCase();

  if (matchesWordStart(lower, token)) return true;

  const split = splitCamelCase(raw).toLowerCase();

  return split !== lower && matchesWordStart(split, token);
}

function scoreNavItem(
  item: SidebarNavItem,
  query: string,
  tokens: string[]
): number | null {
  const rawTitle = item.title ?? '';
  const rawTitleCn = item.titleCn ?? '';
  const rawDescription = item.description ?? '';
  const title = rawTitle.toLowerCase();
  const titleCn = rawTitleCn.toLowerCase();

  if (title === query || titleCn === query) return 0;
  if (title.startsWith(query) || titleCn.startsWith(query)) return 1;

  if (
    tokens.every(
      (token) =>
        matchesFieldWordStart(rawTitle, token) ||
        matchesFieldWordStart(rawTitleCn, token)
    )
  ) {
    return 2;
  }

  if (
    tokens.every(
      (token) =>
        matchesFieldWordStart(rawTitle, token) ||
        matchesFieldWordStart(rawTitleCn, token) ||
        matchesFieldWordStart(rawDescription, token)
    )
  ) {
    return 3;
  }

  return null;
}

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
            <CardTitle className="truncate font-medium text-sm">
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
  groups: initialGroups,
  roots,
  showFilter = true,
}: {
  category: string;
  groups: SidebarNavItem[];
  roots?: SidebarNavItem[];
  showFilter?: boolean;
}) {
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const locale = useLocale();
  const copy = GRID_COPY[locale === 'cn' ? 'cn' : 'en'];
  const groups = useDedupeNavItems(initialGroups);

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
  const items = useMemo(() => {
    const lastGroup = groups.at(-1);

    return lastGroup && roots?.length
      ? [
          ...groups.slice(0, -1),
          { ...lastGroup, items: [...(lastGroup.items ?? []), ...roots] },
        ]
      : groups;
  }, [groups, roots]);

  const query = filter.trim();
  const sections = useMemo(() => {
    const normalizedQuery = query.toLowerCase();

    if (!normalizedQuery) {
      return items
        .map((group) => ({
          cards: flattenItems(group.items ?? []),
          group,
        }))
        .filter((section) => section.cards.length > 0);
    }

    const tokens = normalizedQuery.split(/\s+/u);

    return items
      .map((group, sectionIndex) => {
        const rankedCards = flattenItems(group.items ?? [])
          .map((card, cardIndex) => ({
            card,
            cardIndex,
            rank: scoreNavItem(card, normalizedQuery, tokens),
          }))
          .filter(
            (
              entry
            ): entry is {
              card: SidebarNavItem;
              cardIndex: number;
              rank: number;
            } => entry.rank !== null
          )
          .sort((a, b) => a.rank - b.rank || a.cardIndex - b.cardIndex);

        return {
          bestRank: rankedCards[0]?.rank ?? Number.POSITIVE_INFINITY,
          cards: rankedCards.map((entry) => entry.card),
          group,
          sectionIndex,
        };
      })
      .filter((section) => section.cards.length > 0)
      .sort(
        (a, b) => a.bestRank - b.bestRank || a.sectionIndex - b.sectionIndex
      );
  }, [items, query]);
  const shownCount = sections.reduce(
    (count, section) => count + section.cards.length,
    0
  );
  const totalCount = flattenItems(
    items.flatMap((group) => group.items ?? [])
  ).length;

  const clearFilter = () => {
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
      <div className="h-(--top-spacing) shrink-0" />
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-6 lg:py-8">
        {pageTitle ? (
          <div className="mb-6 flex flex-col gap-2">
            <h1 className="scroll-m-24 font-semibold text-[28px] leading-tight tracking-[-0.02em] text-balance sm:text-3xl">
              {pageTitle}
            </h1>
            {pageDescription ? (
              <p className="max-w-[75ch] text-[1.05rem] text-muted-foreground sm:text-balance sm:text-base">
                {pageDescription}
              </p>
            ) : null}
          </div>
        ) : null}
        {showFilter && (
          <div className="mb-8">
            <InputGroup className="h-10 rounded-lg bg-background shadow-none sm:h-9 sm:max-w-sm">
              <InputGroupAddon>
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                ref={filterRef}
                aria-label={copy.label}
                autoComplete="off"
                className="text-base sm:text-sm"
                placeholder={copy.placeholder}
                spellCheck={false}
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && filter) clearFilter();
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
              ) : null}
            </InputGroup>
            <p className="sr-only" role="status">
              {query ? copy.count(shownCount, totalCount) : ''}
            </p>
          </div>
        )}
        {query && shownCount === 0 ? (
          <div className="flex flex-col items-center gap-4 rounded-xl border border-dashed px-6 py-12 text-center">
            <div className="flex max-w-full flex-col gap-1">
              <p className="font-medium text-sm wrap-anywhere">
                {copy.empty(query)}
              </p>
              <p className="text-sm text-pretty text-muted-foreground">
                {copy.emptyHint}
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={clearFilter}>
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
            const groupId = group.title?.toLowerCase().replaceAll(' ', '-');

            return (
              <div key={group.title ?? group.items?.[0]?.href}>
                {group.title && !hideDuplicateHeading && (
                  <H3 id={groupId} className="mt-0 mb-4 scroll-mt-20">
                    <span className="relative">
                      {groupTitle}
                      <a
                        aria-label={copy.anchor(groupTitle ?? group.title)}
                        className="absolute top-1/2 left-full ml-1.5 -translate-y-1/2 rounded-sm p-1 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                        href={`#${groupId}`}
                      >
                        <Icons.pragma aria-hidden className="size-4" />
                      </a>
                    </span>
                  </H3>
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
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
