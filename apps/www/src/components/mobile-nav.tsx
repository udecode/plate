'use client';

import { ArrowLeftIcon } from 'lucide-react';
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
import {
  getLocalizedNavTitle,
  isAbsoluteHref,
  normalizeDocsHref,
} from '@/lib/docs-nav-helpers';
import { isDocsNavItemExpanded, selectDocsSidebar } from '@/lib/docs-sidebar';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

const FLATTEN_SECTIONS = new Set<string>();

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
    {
      active = false,
      className: innerClassName,
    }: { active?: boolean; className?: string } = {}
  ) => {
    if (item.disabled || !item.href) return null;

    const href = hrefWithLocale(item.href, locale);
    const external = item.external || isAbsoluteHref(href);

    return (
      <MobileLink
        key={key}
        aria-current={active ? 'page' : undefined}
        className={innerClassName}
        onOpenChange={setOpen}
        href={href}
        rel={external ? 'noreferrer' : undefined}
        target={external ? '_blank' : undefined}
      >
        {item.href === '/account'
          ? getAccountNavLabel(locale, authenticated)
          : getLocalizedNavTitle(item, locale)}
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
            'extend-touch-target mr-2 h-8 w-auto touch-manipulation items-center justify-start gap-2.5 px-0 text-base hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0 active:bg-transparent lg:hidden dark:hover:bg-transparent',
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
                  open ? '-rotate-45' : '-translate-y-[5px]'
                )}
              />
              <span
                className={cn(
                  'absolute top-1/2 left-0 block h-0.5 w-4 -translate-y-1/2 bg-foreground transition-transform duration-150 ease-out',
                  open ? 'rotate-45' : 'translate-y-[3px]'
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
        className="no-scrollbar h-(--radix-popper-available-height) w-(--radix-popper-available-width) overflow-y-auto overscroll-contain rounded-none border-none bg-background/95 p-0 shadow-none backdrop-blur duration-100"
        align="start"
        alignOffset={-16}
        side="bottom"
        sideOffset={12}
      >
        <div className="flex flex-col gap-5 overflow-auto p-5 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
          <div className="flex flex-col gap-2.5">
            <div className="px-2 font-mono text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
              {content.menu}
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              {items.map((item, index) =>
                renderNavLink(item, item.href ?? item.title ?? index, {
                  className:
                    'inline-flex min-h-9 items-center rounded-md px-2 text-base font-medium text-foreground hover:bg-accent',
                })
              )}
            </div>
          </div>
          <div
            className="flex items-center justify-between gap-3 border-y border-border/60 px-2 py-3"
            data-slot="mobile-nav-language"
          >
            <div className="font-mono text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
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
                    className="h-8 px-3 text-xs shadow-none"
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
          <div className="flex flex-col gap-5">
            {docsView.backLink ? (
              <div className="flex flex-col gap-2">
                <MobileLink
                  className="inline-flex min-h-8 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                  href={hrefWithLocale(docsView.backLink.href, locale)}
                  onOpenChange={setOpen}
                >
                  <ArrowLeftIcon className="size-3.5" />
                  <span>
                    {locale === 'cn'
                      ? docsView.backLink.titleCn
                      : docsView.backLink.title}
                  </span>
                </MobileLink>
                {docsView.nested?.title ? (
                  <div className="px-2 font-mono text-xs font-semibold tracking-[0.06em] text-foreground uppercase">
                    {docsView.nested.title}
                  </div>
                ) : null}
              </div>
            ) : showLaneSwitcher ? (
              <DocsLaneSwitcher
                lane={docsView.lane}
                locale={locale}
                size="lg"
                onNavigate={() => setOpen(false)}
              />
            ) : null}
            {navTree.map((section, sectionIndex) => (
              <div key={sectionIndex} className="flex flex-col gap-1.5">
                <div className="px-2 font-mono text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
                  {getLocalizedNavTitle(section, locale)}
                </div>
                <div className="flex flex-col gap-0.5">
                  {section.items?.map((item) => {
                    const shouldFlatten =
                      !item.title || FLATTEN_SECTIONS.has(item.title);
                    const showChildren =
                      !shouldFlatten &&
                      (!item.href || isDocsNavItemExpanded(item, pathname));
                    const isItemActive = Boolean(
                      item.href &&
                      normalizeDocsHref(item.href) === normalizedPathname
                    );

                    if (shouldFlatten && item.items?.length) {
                      return item.items.map((nestedItem) => {
                        const isNestedActive = Boolean(
                          nestedItem.href &&
                          normalizeDocsHref(nestedItem.href) ===
                            normalizedPathname
                        );

                        return renderNavLink(
                          nestedItem,
                          `${section.title}:${nestedItem.href ?? nestedItem.title}`,
                          {
                            active: isNestedActive,
                            className: cn(
                              'inline-flex min-h-9 items-center rounded-md px-2 text-sm font-normal text-muted-foreground hover:text-foreground',
                              isNestedActive &&
                                'bg-accent font-medium text-foreground'
                            ),
                          }
                        );
                      });
                    }

                    return (
                      <React.Fragment
                        key={`${section.title}:${item.href ?? item.title}`}
                      >
                        {item.href ? (
                          renderNavLink(item, item.href, {
                            active: isItemActive,
                            className: cn(
                              'inline-flex min-h-9 items-center rounded-md px-2 text-sm font-normal text-muted-foreground hover:text-foreground',
                              isItemActive &&
                                'bg-accent font-medium text-foreground'
                            ),
                          })
                        ) : (
                          <div className="px-2 py-1 text-xs font-medium text-foreground/80">
                            {getLocalizedNavTitle(item, locale)}
                          </div>
                        )}
                        {showChildren && item.items?.length ? (
                          <div className="ml-3 flex flex-col gap-0.5 border-l border-border/60 pl-2">
                            {item.items.map((nestedItem) => {
                              const isNestedActive = Boolean(
                                nestedItem.href &&
                                normalizeDocsHref(nestedItem.href) ===
                                  normalizedPathname
                              );

                              return renderNavLink(
                                nestedItem,
                                nestedItem.href ?? nestedItem.title ?? 'item',
                                {
                                  active: isNestedActive,
                                  className: cn(
                                    'inline-flex min-h-9 items-center rounded-md px-2 text-sm font-normal text-muted-foreground hover:text-foreground',
                                    isNestedActive &&
                                      'bg-accent font-medium text-foreground'
                                  ),
                                }
                              );
                            })}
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
  const external = isAbsoluteHref(href);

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
