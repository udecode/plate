'use client';

import castArray from 'lodash/castArray.js';
import { ArrowLeftIcon, ArrowRightIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as React from 'react';

import { DocsLaneSwitcher } from '@/components/docs-lane-switcher';
import { ExperimentalBadge } from '@/components/experimental-badge';
import { LabelPill } from '@/components/label-pill';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import { useLocale } from '@/hooks/useLocale';
import { useActivePageToc } from '@/lib/docs-active-toc';
import {
  getLocalizedNavTitle,
  normalizeDocsHref,
} from '@/lib/docs-nav-metadata';
import {
  DOCS_NAV_SCROLL_KEY,
  restoreDocsNavScroll,
  saveDocsNavScroll,
} from '@/lib/docs-nav-scroll';
import {
  type DocsSidebar,
  isDocsNavItemExpanded,
  selectDocsSidebar,
} from '@/lib/docs-sidebar';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

const AGENTS_EXPORTS_SECTION: SidebarNavItem = {
  items: [
    { href: '/llms.txt', title: 'llms.txt', titleCn: 'llms.txt' },
    {
      href: '/llms-agents.txt',
      title: 'llms-agents.txt',
      titleCn: 'llms-agents.txt',
    },
    {
      href: '/llms-guides.txt',
      title: 'llms-guides.txt',
      titleCn: 'llms-guides.txt',
    },
    {
      href: '/llms-plugins.txt',
      title: 'llms-plugins.txt',
      titleCn: 'llms-plugins.txt',
    },
    {
      href: '/llms-pro.txt',
      title: 'llms-pro.txt',
      titleCn: 'llms-pro.txt',
    },
    {
      href: '/pricing.md',
      title: 'pricing.md',
      titleCn: 'pricing.md',
    },
    {
      href: '/llms-full.txt',
      title: 'llms-full.txt',
      titleCn: 'llms-full.txt',
    },
  ],
  title: 'Markdown Exports',
  titleCn: 'Markdown 导出',
};

const LOCALIZED_BUNDLE_HREF_REGEX =
  /^\/llms-(?:agents|guides|plugins|plite|pro)\.txt$/;

function getLabelValues(label: SidebarNavItem['label']) {
  return castArray(label).filter(Boolean);
}

function getStatusLabel(label: SidebarNavItem['label']) {
  return getLabelValues(label).find(
    (value) => value === 'New' || value === 'Updated'
  );
}

function getTextLabels(label: SidebarNavItem['label']) {
  return getLabelValues(label).filter(
    (value) => value !== 'New' && value !== 'Updated'
  );
}

function isExactPathMatch(href: string | undefined, pathname: string) {
  if (!href) return false;

  return normalizeDocsHref(href) === pathname;
}

const docsNavItemButtonClassName =
  'relative h-[30px] w-full max-w-full overflow-hidden border border-transparent text-[0.8125rem] font-normal text-muted-foreground whitespace-nowrap hover:text-foreground data-[active=true]:border-accent data-[active=true]:bg-accent data-[active=true]:font-medium data-[active=true]:text-foreground';

function getNavItemKey(item: SidebarNavItem, index: number, depth: number) {
  return item.href ?? `${depth}:${index}:${String(item.title)}`;
}

function getSectionKey(section: SidebarNavItem, index: number) {
  return section.href ?? section.title ?? String(index);
}

export function DocsNav({ sidebar }: { sidebar: DocsSidebar }) {
  const locale = useLocale();
  const pathname = usePathname();
  const normalizedPathname = normalizeDocsHref(pathname ?? '');
  const view = React.useMemo(
    () => selectDocsSidebar(sidebar, normalizedPathname),
    [sidebar, normalizedPathname]
  );
  const isAgentsPage =
    normalizedPathname === '/docs/agents' ||
    normalizedPathname.startsWith('/docs/agents/');
  const navSections = React.useMemo(() => {
    if (!isAgentsPage) return view.sections;

    const agentsIndex = view.sections.findIndex(
      (section) => section.title === 'For Coding Agents'
    );

    if (agentsIndex === -1) {
      return [...view.sections, AGENTS_EXPORTS_SECTION];
    }

    return [
      ...view.sections.slice(0, agentsIndex + 1),
      AGENTS_EXPORTS_SECTION,
      ...view.sections.slice(agentsIndex + 1),
    ];
  }, [isAgentsPage, view.sections]);

  React.useLayoutEffect(() => {
    restoreDocsNavScroll(DOCS_NAV_SCROLL_KEY);
    saveDocsNavScroll();
  }, [pathname]);

  return navSections.length > 0 ? (
    <Sidebar
      aria-label={locale === 'cn' ? '文档导航' : 'Docs navigation'}
      data-docs-nav=""
      onScrollCapture={saveDocsNavScroll}
      className="sticky top-[calc(var(--header-height)+0.6rem)] z-30 hidden h-[calc(100svh-5rem)] overscroll-none border-r border-border/50 bg-transparent [--sidebar-menu-width:--spacing(56)] lg:flex"
      collapsible="none"
    >
      <SidebarContent
        data-docs-nav-scroll=""
        className="no-scrollbar w-(--sidebar-menu-width) gap-0 overflow-x-hidden overflow-y-auto overscroll-contain px-2.5 pt-6 pb-16"
      >
        {view.backLink ? (
          <div className="mb-5 shrink-0 border-b border-border/60 pb-4">
            <Link
              className="inline-flex items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              href={hrefWithLocale(view.backLink.href, locale)}
            >
              <ArrowLeftIcon className="size-3.5" />
              <span>
                {locale === 'cn' ? view.backLink.titleCn : view.backLink.title}
              </span>
            </Link>
            {view.nested?.title ? (
              <div className="mt-2.5 px-2 font-mono text-xs font-semibold tracking-[0.06em] text-foreground uppercase">
                {view.nested.title}
              </div>
            ) : null}
          </div>
        ) : (
          <DocsLaneSwitcher className="mb-5" lane={view.lane} locale={locale} />
        )}

        <div className="flex flex-col gap-6">
          {navSections.map((section, index) => (
            <DocsNavGroup
              key={getSectionKey(section, index)}
              pathname={normalizedPathname}
              section={section}
            />
          ))}
        </div>
      </SidebarContent>
    </Sidebar>
  ) : null;
}

function DocsNavGroup({
  pathname,
  section,
}: {
  pathname: string;
  section: SidebarNavItem;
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
        <DocsNavItems items={section.items} pathname={pathname} />
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function DocsNavItems({
  depth = 0,
  items,
  pathname,
}: {
  items: SidebarNavItem[];
  pathname: string;
  depth?: number;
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
              />
            </SidebarMenuItem>
          );
        }

        return (
          <SidebarMenuItem key={key}>
            <DocsNavItem current={current} expanded={expanded} item={item} />

            {current && item.href ? (
              <ActivePageInlineToc href={item.href} />
            ) : null}

            {expanded && item.items ? (
              <DocsNavItems
                depth={depth + 1}
                items={item.items}
                pathname={pathname}
              />
            ) : null}
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

function ActivePageInlineToc({ href }: { href: string }) {
  const locale = useLocale();
  const localizedSlug = hrefWithLocale(href, locale);
  const toc = useActivePageToc(localizedSlug);

  if (!toc.length) return null;

  return (
    <ul className="mt-1 mb-1.5 ml-2.5 flex flex-col gap-0.5 border-l border-border/60 pl-2 2xl:hidden">
      {toc.map((entry) => (
        <li key={entry.url}>
          <a
            className="block truncate rounded-sm px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
            href={entry.url}
          >
            {entry.title}
          </a>
        </li>
      ))}
    </ul>
  );
}

function DocsNavItem({
  current,
  expanded,
  item,
}: {
  current: boolean;
  item: SidebarNavItem;
  expanded?: boolean;
}) {
  const locale = useLocale();
  const title = getLocalizedNavTitle(item, locale);
  const textLabels = getTextLabels(item.label);
  const statusLabel = item.experimental
    ? undefined
    : getStatusLabel(item.label);

  if (item.disabled || !item.href) {
    return (
      <SidebarMenuButton className={docsNavItemButtonClassName} disabled>
        <DocsNavItemContent
          expanded={expanded}
          experimental={item.experimental}
          statusLabel={statusLabel}
          textLabels={textLabels}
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
            statusLabel={statusLabel}
            textLabels={textLabels}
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
          statusLabel={statusLabel}
          textLabels={textLabels}
          title={title}
        />
        {item.opensRoot ? (
          <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
        ) : null}
      </Link>
    </SidebarMenuButton>
  );
}

function DocsNavItemContent({
  expanded,
  experimental,
  statusLabel,
  textLabels,
  title,
}: {
  experimental?: true;
  title?: string;
  statusLabel?: string;
  textLabels: string[];
  expanded?: boolean;
}) {
  return (
    <>
      <span className="absolute inset-0 flex bg-transparent" />
      <span className="min-w-0 truncate">{title}</span>

      {experimental ? <ExperimentalBadge compact /> : null}

      {statusLabel ? (
        <span
          className="flex size-2 shrink-0 rounded-full bg-blue-500"
          title={statusLabel}
        />
      ) : null}

      {textLabels.length > 0 || expanded !== undefined ? (
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {textLabels.map((value) => (
            <LabelPill key={value} label={value} />
          ))}
          {expanded === undefined ? null : (
            <ChevronRightIcon
              aria-hidden
              className={cn(
                'size-3.5 text-muted-foreground/70 transition-transform',
                expanded && 'rotate-90'
              )}
            />
          )}
        </span>
      ) : null}
    </>
  );
}
