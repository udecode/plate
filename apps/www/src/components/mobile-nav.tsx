'use client';

import { usePathname } from 'next/navigation';
import * as React from 'react';

import { resolveLocaleSwitchHref } from '@/components/languages-dropdown-menu';
import { Button } from '@/components/ui/button';
import {
  preloadDocsSidebar,
  useLazyDocsSidebar,
} from '@/hooks/use-lazy-docs-sidebar';
import { useLocale } from '@/hooks/useLocale';
import { useAccountSession } from '@/lib/account-session';
import { cn } from '@/lib/utils';
import type { SidebarNavItem } from '@/types/nav';

import { MobileNavDocsTree, MobileNavLink } from './mobile-nav-docs-tree';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';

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

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className={cn(
            'extend-touch-target mr-1 size-8 touch-manipulation items-center justify-center px-0 hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0 active:bg-transparent lg:hidden dark:hover:bg-transparent',
            className
          )}
          onFocus={() => {
            preloadDocsSidebar(locale);
          }}
          onPointerEnter={() => {
            preloadDocsSidebar(locale);
          }}
        >
          <div className="relative flex size-8 items-center justify-center">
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
        </Button>
      </PopoverTrigger>
      {/* oxlint-disable-next-line react-doctor/no-transition-all -- [P1 local-invariant] The shared popover owns its transition properties; this caller only sets duration and opaque surface behavior. */}
      <PopoverContent
        className="no-scrollbar h-(--radix-popper-available-height) w-(--radix-popper-available-width) overflow-y-auto overscroll-contain rounded-none border-none bg-background p-0 shadow-none duration-100"
        align="start"
        alignOffset={-16}
        collisionPadding={0}
        side="bottom"
        sideOffset={12}
      >
        <div className="flex flex-col gap-5 overflow-auto p-5 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
          <div className="flex flex-col gap-2.5">
            <div className="px-2 font-mono text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
              {content.menu}
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              {items.map((item) => (
                <MobileNavLink
                  key={item.href ?? item.title ?? 'nav-item'}
                  authenticated={authenticated}
                  className="inline-flex min-h-9 items-center rounded-md px-2 text-base font-medium text-foreground hover:bg-accent"
                  item={item}
                  locale={locale}
                  onOpenChange={setOpen}
                />
              ))}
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
          <MobileNavDocsTree
            authenticated={authenticated}
            locale={locale}
            onOpenChange={setOpen}
            pathname={pathname}
            sidebar={sidebar}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
