'use client';

import { CircleDashedIcon } from 'lucide-react';
import Link from 'next/link';
import { createElement, useMemo, useState } from 'react';

import { DocBreadcrumb } from '@/app/(app)/docs/[[...slug]]/doc-breadcrumb';
import { Icons } from '@/components/icons';
import { H3 } from '@/components/typography';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { getDocIcon } from '@/config/docs-icons';
import { useDedupeNavItems } from '@/hooks/use-dedupe-nav-items';
import { useLocale } from '@/hooks/useLocale';
import {
  getDocsCategoryGroups,
  getDocSections,
  getDocsNavMeta,
  getLocalizedNavTitle,
  normalizeDocsHref,
} from '@/lib/docs-nav-metadata';
import { getRegistryMetadata } from '@/lib/registry-metadata';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

import { failInvariant } from '../../../../lib/failInvariant';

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
  const Icon = getDocIcon(item, category) ?? CircleDashedIcon;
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

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-6 lg:py-8">
      <div className="mb-8 flex flex-wrap items-center gap-3">
        <div className="font-bold">
          <DocBreadcrumb
            value={category}
            placeholder="Search"
            items={getDocSections()}
          />
        </div>
        {showFilter && (
          <Input
            className={cn(
              'h-9 max-w-xs rounded-lg bg-muted/50 px-3 py-1 text-sm text-foreground shadow-none focus-visible:ring-transparent'
            )}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
            placeholder="Filter..."
          />
        )}
      </div>
      <div className="space-y-12">
        {filteredItems.map((group) => {
          const cards = group.items ? flattenItems(group.items) : [];

          if (cards.length === 0) return null;

          const groupId = group.title?.toLowerCase().replaceAll(' ', '-');

          return (
            <div key={group.title ?? group.items?.[0]?.href}>
              {group.title && (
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
                    {getLocalizedNavTitle(group, locale)}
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
  );
}
