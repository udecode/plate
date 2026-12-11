'use client';

import { FileTextIcon } from 'lucide-react';
import Link from 'next/link';
import { createElement, useMemo, useState } from 'react';

import { Icons } from '@/components/icons';
import { H3 } from '@/components/typography';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { getDocIcon } from '@/config/docs-icons';
import { useDedupeNavItems } from '@/hooks/use-dedupe-nav-items';
import { useLocale } from '@/hooks/useLocale';
import {
  getDocsCategoryGroups,
  getDocsNavMeta,
  getLocalizedNavTitle,
  normalizeDocsHref,
} from '@/lib/docs-nav-metadata';
import { getRegistryMetadata } from '@/lib/registry-metadata';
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
  component: {
    description: 'Browse copied Plate UI registry components.',
    descriptionCn: '浏览可复制的 Plate UI 组件。',
    title: 'Components',
    titleCn: '组件',
  },
  example: {
    description: 'Browse runnable Plate integration examples.',
    descriptionCn: '浏览可运行的 Plate 集成示例。',
    title: 'Examples',
    titleCn: '示例',
  },
  plugin: {
    description: 'Browse headless editor plugins and behaviors.',
    descriptionCn: '浏览无头编辑器功能与行为插件。',
    title: 'Plugins',
    titleCn: '插件',
  },
};

const CATEGORY_INDEX_HREFS = new Set([
  '/docs/api',
  '/docs/components',
  '/docs/examples',
  '/docs/plugins',
]);

const COMPONENT_DESCRIPTIONS = new Map(
  getRegistryMetadata()
    .items.filter((item) => Boolean(item.description))
    .map((item) => [`/docs/components/${item.name}`, item.description ?? ''])
);

COMPONENT_DESCRIPTIONS.set(
  '/docs/components/toolbar-buttons',
  'Install individual Plate UI toolbar buttons for fixed and floating toolbars.'
);

function getResolvedDescription(item: SidebarNavItem) {
  if (item.description) return item.description;
  if (!item.href) return undefined;

  const normalized = normalizeDocsHref(item.href);

  return (
    getDocsNavMeta(normalized)?.description ??
    COMPONENT_DESCRIPTIONS.get(normalized)
  );
}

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

const filterItems = (
  items: SidebarNavItem[],
  filter: string
): SidebarNavItem[] =>
  items.reduce<SidebarNavItem[]>((acc, item) => {
    const description = getResolvedDescription(item);
    const itemMatches =
      item.title?.toLowerCase().includes(filter) ||
      item.titleCn?.toLowerCase().includes(filter) ||
      description?.toLowerCase().includes(filter);

    const filteredNestedItems = item.items
      ? itemMatches
        ? item.items
        : filterItems(item.items, filter)
      : undefined;

    if (
      itemMatches ||
      (filteredNestedItems && filteredNestedItems.length > 0)
    ) {
      acc.push({
        ...item,
        ...(filteredNestedItems && { items: filteredNestedItems }),
      });
    }

    return acc;
  }, []);

export function NavItemCard({
  category,
  item,
}: {
  category: string;
  item: SidebarNavItem;
}) {
  const locale = useLocale();
  const Icon = getDocIcon(item, category) ?? FileTextIcon;
  const title = getLocalizedNavTitle(item, locale);
  const description = getResolvedDescription(item);

  return (
    <Link
      key={item.href}
      className="block min-w-0 rounded-lg"
      href={hrefWithLocale(
        item.href ?? failInvariant('Expected value to be defined'),
        locale
      )}
    >
      <Card className="h-full min-w-0 bg-muted/30 p-0 transition-shadow duration-200 hover:shadow-md">
        <CardContent className="flex min-w-0 items-center gap-3 p-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-lg border bg-background">
            {createElement(Icon, { className: 'size-5 text-foreground/80' })}
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            <CardTitle className="truncate font-medium text-sm">
              {title}
            </CardTitle>
            {description && (
              <p className="line-clamp-1 text-xs text-muted-foreground">
                {description}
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
  roots,
  showFilter = true,
}: {
  category: string;
  roots?: SidebarNavItem[];
  showFilter?: boolean;
}) {
  const [filter, setFilter] = useState('');
  const locale = useLocale();
  const groups = useDedupeNavItems(getDocsCategoryGroups(category));
  const items = useMemo(() => {
    const lastGroup = groups.at(-1);

    return lastGroup && roots?.length
      ? [
          ...groups.slice(0, -1),
          { ...lastGroup, items: [...(lastGroup.items ?? []), ...roots] },
        ]
      : groups;
  }, [groups, roots]);

  const filteredItems = useMemo(() => {
    if (!showFilter) return items;

    const normalizedFilter = filter.toLowerCase();

    return items
      .map((group) => ({
        ...group,
        items: group.items
          ? filterItems(group.items, normalizedFilter)
          : undefined,
      }))
      .filter((group) => group.items && flattenItems(group.items).length > 0);
  }, [filter, items, showFilter]);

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
            <Input
              className="h-9 w-full rounded-lg bg-muted/50 px-3 py-1 text-sm text-foreground shadow-none focus-visible:ring-transparent sm:max-w-xs"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
              }}
              placeholder="Filter..."
            />
          </div>
        )}
        <div className="space-y-12">
          {filteredItems.map((group, groupIndex) => {
            const cards = group.items ? flattenItems(group.items) : [];

            if (cards.length === 0) return null;

            const groupTitle = getLocalizedNavTitle(group, locale);
            const hideDuplicateHeading =
              groupIndex === 0 && Boolean(pageTitle) && groupTitle === pageTitle;
            const groupId = group.title?.toLowerCase().replaceAll(' ', '-');

            return (
              <div key={group.title ?? group.items?.[0]?.href}>
                {group.title && !hideDuplicateHeading && (
                  <div className="group relative">
                    <H3 id={groupId} className="mt-0 mb-4 scroll-mt-20">
                      <a
                        className={cn(
                          'opacity-0 hover:opacity-100 [@media(hover:hover)]:[.group:hover_&]:opacity-100'
                        )}
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                        href={`#${groupId}`}
                      >
                        <div className="absolute top-1/2 -left-5 -translate-y-1/2 pr-1 leading-none">
                          <Icons.pragma className="size-4 text-muted-foreground" />
                        </div>
                      </a>
                      {groupTitle}
                    </H3>
                  </div>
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
