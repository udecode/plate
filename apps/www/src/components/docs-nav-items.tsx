'use client';

import { ArrowRightIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';

import { ExperimentalBadge } from '@/components/experimental-badge';
import { LabelPill } from '@/components/label-pill';
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import { useLocale } from '@/hooks/useLocale';
import {
  getLocalizedNavTitle,
  getVisibleNavLabels,
  normalizeDocsHref,
} from '@/lib/docs-nav-helpers';
import {
  type DocsSidebar,
  entersNestedRoot,
  isDocsNavItemExpanded,
} from '@/lib/docs-sidebar';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

const LOCALIZED_BUNDLE_HREF_REGEX = /^\/llms-(?:agents|pro)\.txt$/;

function isExactPathMatch(href: string | undefined, pathname: string) {
  if (!href) return false;

  return normalizeDocsHref(href) === pathname;
}

const docsNavItemButtonClassName =
  'relative h-[30px] w-full max-w-full overflow-hidden text-[0.8125rem] font-normal text-muted-foreground whitespace-nowrap transition-colors duration-150 hover:bg-sidebar-accent/60 hover:text-foreground motion-reduce:transition-none data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground';

function getNavItemKey(item: SidebarNavItem, index: number, depth: number) {
  return item.href ?? `${depth}:${index}:${String(item.title)}`;
}

export function DocsNavGroup({
  pathname,
  section,
  sidebar,
}: {
  pathname: string;
  section: SidebarNavItem;
  sidebar?: DocsSidebar;
}) {
  const locale = useLocale();
  const sectionTitle = getLocalizedNavTitle(section, locale);

  if (!section.items?.length) return null;

  return (
    <SidebarGroup className="min-h-0 p-0">
      {sectionTitle ? (
        <SidebarGroupLabel className="mb-1.5 h-auto px-2 py-0 font-mono text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
          {sectionTitle}
        </SidebarGroupLabel>
      ) : null}

      <SidebarGroupContent>
        <DocsNavItems
          items={section.items}
          pathname={pathname}
          sidebar={sidebar}
        />
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function DocsNavItems({
  depth = 0,
  items,
  pathname,
  sidebar,
}: {
  items: SidebarNavItem[];
  pathname: string;
  depth?: number;
  sidebar?: DocsSidebar;
}) {
  const locale = useLocale();

  if (!items.length) return null;

  return (
    <SidebarMenu
      className={cn(
        'gap-0.5',
        depth > 0 && 'mt-1 ml-2.5 border-l border-border/60 pl-2'
      )}
    >
      {items.map((item, index) => {
        const key = getNavItemKey(item, index, depth);
        const current = isExactPathMatch(item.href, pathname);
        const expanded = item.items?.length
          ? isDocsNavItemExpanded(item, pathname)
          : undefined;

        if (!item.href && item.items?.length) {
          const groupTitle = getLocalizedNavTitle(item, locale);

          return (
            <SidebarMenuItem key={key} className="mt-2 first:mt-0">
              {groupTitle ? (
                <div className="px-2 py-1 text-xs font-medium text-foreground/80">
                  {groupTitle}
                </div>
              ) : null}
              <DocsNavItems
                depth={depth + 1}
                items={item.items}
                pathname={pathname}
                sidebar={sidebar}
              />
            </SidebarMenuItem>
          );
        }

        return (
          <SidebarMenuItem key={key}>
            <DocsNavItem
              current={current}
              expanded={expanded}
              item={item}
              opensRoot={Boolean(
                item.opensRoot ||
                (item.href && entersNestedRoot(sidebar, item.href))
              )}
            />

            {expanded && item.items ? (
              <DocsNavItems
                depth={depth + 1}
                items={item.items}
                pathname={pathname}
                sidebar={sidebar}
              />
            ) : null}
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

function DocsNavItem({
  current,
  expanded,
  item,
  opensRoot,
}: {
  current: boolean;
  item: SidebarNavItem;
  opensRoot: boolean;
  expanded?: boolean;
}) {
  const locale = useLocale();
  const title = getLocalizedNavTitle(item, locale);
  const labels = getVisibleNavLabels(item.label, title);

  if (item.disabled || !item.href) {
    return (
      <SidebarMenuButton className={docsNavItemButtonClassName} disabled>
        <DocsNavItemContent
          expanded={expanded}
          experimental={item.experimental}
          labels={labels}
          title={title}
        />
      </SidebarMenuButton>
    );
  }

  const isRawExport = item.href.endsWith('.md') || item.href.endsWith('.txt');

  if (isRawExport) {
    const rawHref =
      locale === 'cn' && LOCALIZED_BUNDLE_HREF_REGEX.test(item.href)
        ? `/cn${item.href}`
        : item.href;

    return (
      <SidebarMenuButton asChild className={docsNavItemButtonClassName}>
        <a href={rawHref} rel="noreferrer" target="_blank">
          <DocsNavItemContent
            expanded={expanded}
            experimental={item.experimental}
            labels={labels}
            title={title}
          />
        </a>
      </SidebarMenuButton>
    );
  }

  return (
    <SidebarMenuButton
      asChild
      className={docsNavItemButtonClassName}
      isActive={current}
    >
      <Link
        aria-current={current ? 'page' : undefined}
        href={hrefWithLocale(item.href, locale)}
        rel={item.external ? 'noreferrer' : undefined}
        target={item.external ? '_blank' : undefined}
      >
        <DocsNavItemContent
          expanded={expanded}
          experimental={item.experimental}
          labels={labels}
          opensRoot={opensRoot}
          title={title}
        />
      </Link>
    </SidebarMenuButton>
  );
}

function DocsNavItemContent({
  expanded,
  experimental,
  labels,
  opensRoot = false,
  title,
}: {
  experimental?: true;
  title?: string;
  labels: string[];
  expanded?: boolean;
  opensRoot?: boolean;
}) {
  return (
    <>
      <span className="min-w-0 truncate">{title}</span>

      {experimental ? <ExperimentalBadge compact /> : null}

      {labels.length > 0 || expanded !== undefined || opensRoot ? (
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {labels.map((value) => (
            <LabelPill key={value} label={value} />
          ))}
          {expanded === undefined ? null : (
            <ChevronRightIcon
              aria-hidden
              className={cn(
                'size-3.5 text-muted-foreground/70 transition-transform motion-reduce:transition-none',
                expanded && 'rotate-90'
              )}
            />
          )}
          {opensRoot ? (
            <ArrowRightIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
        </span>
      ) : null}
    </>
  );
}
