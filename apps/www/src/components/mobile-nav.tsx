'use client';

import type { Route } from 'next';
import Link, { type LinkProps } from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import * as React from 'react';

import { DocsLaneSwitcher } from '@/components/docs-lane-switcher';
import { LabelPill } from '@/components/label-pill';
import { resolveLocaleSwitchHref } from '@/components/languages-dropdown-menu';
import { Button } from '@/components/ui/button';
import {
  preloadDocsSidebar,
  useLazyDocsSidebar,
} from '@/hooks/use-lazy-docs-sidebar';
import { useLocale } from '@/hooks/useLocale';
import { getAccountNavLabel, useAccountSession } from '@/lib/account-session';
import { normalizeDocsHref } from '@/lib/docs-nav-metadata';
import { isDocsNavItemExpanded, selectDocsSidebar } from '@/lib/docs-sidebar';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

const ABSOLUTE_HREF_REGEX = /^[a-z][a-z\d+\-.]*:/i;
const FLATTEN_SECTIONS = new Set(['Components', 'Node Components']);

const i18n = {
  cn: {
    language: '语言',
    menu: '菜单',
    toggleMenu: '切换菜单',
  },
  en: {
    language: 'Language',
    menu: 'Menu',
    toggleMenu: 'Toggle Menu',
  },
};

function getNavTitle(item: SidebarNavItem, locale: string) {
  return locale === 'cn' ? item.titleCn || item.title : item.title;
}

function isExternalHref(href: string) {
  return ABSOLUTE_HREF_REGEX.test(href);
}

function NavLabel({ label }: { label: SidebarNavItem['label'] }) {
  if (!label) return null;

  const values = (Array.isArray(label) ? label : [label]).filter(Boolean);

  if (values.length === 0) return null;

  return (
    <span className="ml-2 inline-flex gap-1 align-middle">
      {values.map((value) => (
        <LabelPill key={value} label={value} />
      ))}
    </span>
  );
}

export function MobileNav({
  className,
  items,
}: {
  items: SidebarNavItem[];
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const locale = useLocale();
  const { authenticated } = useAccountSession();
  const content = i18n[locale];
  const pathname = usePathname() ?? '';
  const sidebar = useLazyDocsSidebar(locale, open);
  const docsView = selectDocsSidebar(sidebar, pathname);
  const navTree = docsView.sections;
  const normalizedPathname = normalizeDocsHref(pathname);
  const showLaneSwitcher =
    Boolean(sidebar) &&
    !docsView.backLink &&
    (normalizedPathname === '/docs' || normalizedPathname.startsWith('/docs/'));

  const renderNavLink = (
    item: SidebarNavItem,
    key: React.Key,
    { className: innerClassName }: { className?: string } = {}
  ) => {
    if (item.disabled || !item.href) return null;

    const href = hrefWithLocale(item.href, locale);
    const external = item.external || isExternalHref(href);

    return (
      <MobileLink
        key={key}
        className={innerClassName}
        onOpenChange={setOpen}
        href={href}
        rel={external ? 'noreferrer' : undefined}
        target={external ? '_blank' : undefined}
      >
        {item.href === '/account'
          ? getAccountNavLabel(locale, authenticated)
          : getNavTitle(item, locale)}
        <NavLabel label={item.label} />
      </MobileLink>
    );
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className={cn(
            'extend-touch-target !p-0 h-8 touch-manipulation items-center justify-start gap-2.5 hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0 active:bg-transparent dark:hover:bg-transparent',
            '-ml-2 mr-2 size-8 px-0 text-base lg:hidden',
            className
          )}
          onFocus={() => {
            preloadDocsSidebar(locale);
          }}
          onPointerEnter={() => {
            preloadDocsSidebar(locale);
          }}
        >
          <div className="relative flex h-8 w-4 items-center justify-center">
            <div className="relative size-4">
              <span
                className={cn(
                  'absolute top-1/2 left-0 block h-0.5 w-4 -translate-y-1/2 bg-foreground transition-transform duration-150 ease-out',
                  open ? '-rotate-45' : '-translate-y-1.5'
                )}
              />
              <span
                className={cn(
                  'absolute top-1/2 left-0 block h-0.5 w-4 -translate-y-1/2 bg-foreground transition-transform duration-150 ease-out',
                  open ? 'rotate-45' : 'translate-y-1'
                )}
              />
            </div>
            <span className="sr-only">{content.toggleMenu}</span>
          </div>
          <span className="flex h-8 items-center text-lg leading-none font-medium">
            {content.menu}
          </span>
        </Button>
      </PopoverTrigger>
      {/* oxlint-disable-next-line react-doctor/no-transition-all -- [P1 local-invariant] The shared popover owns its transition properties; this caller only sets duration and backdrop behavior. */}
      <PopoverContent
        className="no-scrollbar h-(--radix-popper-available-height) w-(--radix-popper-available-width) overflow-y-auto overscroll-contain rounded-none border-none bg-background/90 p-0 shadow-none backdrop-blur duration-100"
        align="start"
        alignOffset={-16}
        side="bottom"
        sideOffset={12}
      >
        <div className="flex flex-col gap-12 overflow-auto p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
          <div className="flex flex-col gap-4">
            <div className="text-sm font-medium text-muted-foreground">
              {content.menu}
            </div>
            <div className="flex flex-col gap-3">
              {items.map((item, index) =>
                renderNavLink(item, item.href ?? item.title ?? index)
              )}
            </div>
          </div>
          <div className="flex flex-col gap-3" data-slot="mobile-nav-language">
            <div className="text-sm font-medium text-muted-foreground">
              {content.language}
            </div>
            <div className="flex items-center gap-2">
              {(
                [
                  { id: 'en', label: 'English' },
                  { id: 'cn', label: '中文' },
                ] as const
              ).map((option) => {
                const active = locale === option.id;

                return (
                  <Button
                    key={option.id}
                    aria-pressed={active}
                    className="h-9 px-3.5 text-sm shadow-none"
                    size="sm"
                    type="button"
                    variant={active ? 'secondary' : 'outline'}
                    onClick={() => {
                      const target = resolveLocaleSwitchHref(
                        pathname,
                        option.id
                      );
                      setOpen(false);
                      if (target !== pathname) window.location.href = target;
                    }}
                  >
                    {option.label}
                  </Button>
                );
              })}
            </div>
          </div>
          <div className="flex flex-col gap-8">
            {showLaneSwitcher ? (
              <DocsLaneSwitcher
                lane={docsView.lane}
                locale={locale}
                size="lg"
                onNavigate={() => setOpen(false)}
              />
            ) : null}
            {navTree.map((section, sectionIndex) => (
              <div key={sectionIndex} className="flex flex-col gap-4">
                <div className="text-sm font-medium text-muted-foreground">
                  {getNavTitle(section, locale)}
                </div>
                <div className="flex flex-col gap-3">
                  {section.items?.map((item) => {
                    const shouldFlatten =
                      !item.title || FLATTEN_SECTIONS.has(item.title);
                    const showChildren =
                      !shouldFlatten &&
                      (!item.href || isDocsNavItemExpanded(item, pathname));

                    if (shouldFlatten && item.items?.length) {
                      return item.items.map((nestedItem) =>
                        renderNavLink(
                          nestedItem,
                          `${section.title}:${nestedItem.href ?? nestedItem.title}`
                        )
                      );
                    }

                    return (
                      <React.Fragment
                        key={`${section.title}:${item.href ?? item.title}`}
                      >
                        {item.href ? (
                          renderNavLink(item, item.href)
                        ) : (
                          <div className="text-lg font-medium">
                            {getNavTitle(item, locale)}
                          </div>
                        )}
                        {showChildren && item.items?.length ? (
                          <div className="ml-4 flex flex-col gap-2">
                            {item.items.map((nestedItem) =>
                              renderNavLink(
                                nestedItem,
                                nestedItem.href ?? nestedItem.title ?? 'item',
                                {
                                  className:
                                    'font-normal text-lg text-muted-foreground',
                                }
                              )
                            )}
                          </div>
                        ) : null}
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function MobileLink({
  children,
  className,
  href,
  onOpenChange,
  ...props
}: Omit<LinkProps<string>, 'href'> & {
  children: React.ReactNode;
  className?: string;
  href: Route;
  onOpenChange?: (open: boolean) => void;
  rel?: string;
  target?: string;
}) {
  const router = useRouter();
  const external = isExternalHref(href);

  return (
    <Link
      className={cn('font-medium text-2xl', className)}
      onClick={(event) => {
        onOpenChange?.(false);

        if (external) return;

        event.preventDefault();
        router.push(href);
      }}
      href={href}
      {...props}
    >
      {children}
    </Link>
  );
}
