'use client';

import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as React from 'react';

import { DocsLaneSwitcher } from '@/components/docs-lane-switcher';
import { DocsNavGroup } from '@/components/docs-nav-items';
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
} from '@/components/ui/sidebar';
import { seedDocsSidebar } from '@/hooks/use-lazy-docs-sidebar';
import { useLocale } from '@/hooks/useLocale';
import { normalizeDocsHref } from '@/lib/docs-nav-helpers';
import {
  DOCS_NAV_SCROLL_KEY,
  restoreDocsNavScroll,
  saveDocsNavScroll,
} from '@/lib/docs-nav-scroll';
import { type DocsSidebar, selectDocsSidebar } from '@/lib/docs-sidebar';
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
      href: '/bench.md',
      title: 'bench.md',
      titleCn: 'bench.md',
    },
    {
      href: '/compare.md',
      title: 'compare.md',
      titleCn: 'compare.md',
    },
  ],
  title: 'Markdown Exports',
  titleCn: 'Markdown 导出',
};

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

  React.useEffect(() => {
    seedDocsSidebar(locale, sidebar);
  }, [locale, sidebar]);

  React.useLayoutEffect(() => {
    restoreDocsNavScroll(DOCS_NAV_SCROLL_KEY);
    saveDocsNavScroll();
  }, [pathname]);

  return navSections.length > 0 ? (
    <Sidebar
      aria-label={locale === 'cn' ? '文档导航' : 'Docs navigation'}
      data-docs-nav=""
      onScrollCapture={saveDocsNavScroll}
      className="sticky top-(--header-height) z-30 hidden h-[calc(100dvh-var(--header-height))] overscroll-contain border-r border-border/50 bg-transparent [--sidebar-menu-width:--spacing(60)] lg:flex"
      collapsible="none"
    >
      <SidebarHeader className="w-(--sidebar-menu-width) shrink-0 gap-0 border-b border-border/50 pt-8 pr-3 pb-4 pl-6 3xl:fixed:pl-0">
        {view.backLink ? (
          <div className="-my-1 flex h-11 flex-col items-start justify-between">
            <Link
              className="group inline-flex h-5 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              href={hrefWithLocale(view.backLink.href, locale)}
            >
              <ArrowLeftIcon className="size-3.5 transition-transform duration-150 group-hover:-translate-x-0.5 motion-reduce:transition-none" />
              <span>
                {locale === 'cn' ? view.backLink.titleCn : view.backLink.title}
              </span>
            </Link>
            {view.nested?.title ? (
              <div className="w-full truncate px-2 font-mono text-xs leading-4 font-semibold tracking-[0.06em] text-foreground uppercase">
                {view.nested.title}
              </div>
            ) : null}
          </div>
        ) : (
          <DocsLaneSwitcher lane={view.lane} locale={locale} />
        )}
      </SidebarHeader>

      <SidebarContent
        data-docs-nav-scroll=""
        className="no-scrollbar w-(--sidebar-menu-width) gap-0 overflow-x-hidden overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,transparent_0,black_12px,black_calc(100%-24px),transparent_100%)] pt-4 pr-3 pb-16 pl-6 3xl:fixed:pl-0"
      >
        <div className="flex flex-col gap-6">
          {navSections.map((section, index) => (
            <DocsNavGroup
              key={getSectionKey(section, index)}
              pathname={normalizedPathname}
              section={section}
              sidebar={view.backLink ? undefined : sidebar}
            />
          ))}
        </div>
      </SidebarContent>
    </Sidebar>
  ) : null;
}
