import {
  LanguagesIcon,
  PlusIcon,
  SearchIcon,
  UserRoundIcon,
} from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';

import { GitHubLink } from '@/components/github-link';
import { ModeSwitcher } from '@/components/mode-switcher';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { siteConfig } from '@/config/site';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { AccountLink } from './account-link';
import { CommandMenu } from './command-menu';
import { CopyPromptDialog } from './copy-prompt-dialog';
import { LanguagesDropdownMenu } from './languages-dropdown-menu';
import { Logo } from './logo';
import { MainNav } from './main-nav';
import { MobileNav } from './mobile-nav';
import { NewEditorLink } from './new-editor-link';

const COMMAND_NAV_ITEMS = [
  {
    href: '/',
    title: 'Home',
    titleCn: '首页',
  },
  ...siteConfig.navItems.map((item) => ({
    href: item.href,
    title: item.label,
    titleCn: item.labelCn,
  })),
  {
    href: '/compare',
    title: 'Compare',
    titleCn: '对比',
  },
  {
    href: '/bench',
    title: 'Benchmarks',
    titleCn: '基准测试',
  },
  {
    href: '/account',
    title: 'Sign in / Account',
    titleCn: '登录 / 账户',
  },
];
const DESKTOP_NAV_ITEMS = siteConfig.navItems.filter(
  (item) => item.href !== '/create'
);

function MobileNavFallback({ locale }: { locale: 'cn' | 'en' }) {
  return (
    <Button
      size="icon"
      variant="ghost"
      className="extend-touch-target mr-1 flex size-8 shrink-0 touch-manipulation items-center justify-center px-0 lg:hidden"
    >
      <div className="relative flex size-8 items-center justify-center">
        <div className="relative size-4">
          <span className="absolute top-1/2 left-0 block h-0.5 w-4 -translate-y-[5px] bg-foreground" />
          <span className="absolute top-1/2 left-0 block h-0.5 w-4 translate-y-[3px] bg-foreground" />
        </div>
        <span className="sr-only">
          {locale === 'cn' ? '切换菜单' : 'Toggle Menu'}
        </span>
      </div>
    </Button>
  );
}

function MainNavFallback({ locale }: { locale: 'cn' | 'en' }) {
  return (
    <nav className="no-scrollbar hidden min-w-0 shrink items-center gap-0 overflow-x-auto lg:flex">
      {DESKTOP_NAV_ITEMS.map((item) => (
        <Button
          key={item.href}
          asChild
          size="sm"
          variant="ghost"
          className="px-2.5"
        >
          <Link
            className="relative items-center text-muted-foreground transition-colors hover:text-foreground"
            href={hrefWithLocale(item.href, locale)}
          >
            {locale === 'cn' ? item.labelCn : item.label}
          </Link>
        </Button>
      ))}
    </nav>
  );
}

function CommandMenuFallback({ locale }: { locale: 'cn' | 'en' }) {
  const full = locale === 'cn' ? '搜索文档...' : 'Search documentation...';
  const short = locale === 'cn' ? '搜索...' : 'Search...';
  return (
    <Button
      aria-label={full}
      data-command-menu-trigger
      disabled
      variant="ghost"
      className={cn(
        'extend-touch-target relative size-8 justify-center rounded-md border border-transparent px-0 text-foreground shadow-none transition-colors hover:bg-accent disabled:opacity-100 md:w-36 md:justify-start md:rounded-lg md:bg-muted md:px-3 md:hover:bg-muted/50 lg:w-40 xl:w-64 dark:md:border-border dark:md:bg-card dark:md:hover:bg-muted/50'
      )}
    >
      <SearchIcon aria-hidden="true" className="size-4 md:hidden" />
      <span className="hidden xl:inline-flex">{full}</span>
      <span className="hidden md:inline-flex xl:hidden">{short}</span>
    </Button>
  );
}

function LanguagesFallback() {
  return (
    <Button
      size="icon"
      variant="ghost"
      className="extend-touch-target hidden size-8 px-0 md:inline-flex"
    >
      <LanguagesIcon className="size-4" />
      <span className="sr-only">Language</span>
    </Button>
  );
}

function AccountLinkFallback({ locale }: { locale: 'cn' | 'en' }) {
  const label = locale === 'cn' ? '登录' : 'Sign in';
  return (
    <Button
      asChild
      size="sm"
      variant="outline"
      className="extend-touch-target h-8 w-8 rounded-md px-0 text-xs shadow-none sm:w-auto sm:px-2.5"
    >
      <Link
        aria-label={
          locale === 'cn' ? '登录或管理账户' : 'Sign in or manage account'
        }
        data-authenticated="false"
        data-slot="account-link"
        href={hrefWithLocale('/account', locale)}
      >
        <span className="relative inline-flex shrink-0">
          <UserRoundIcon className="size-3.5 shrink-0" />
        </span>
        <span className="hidden sm:inline">{label}</span>
      </Link>
    </Button>
  );
}

function NewEditorLinkFallback({ locale }: { locale: 'cn' | 'en' }) {
  return (
    <Button
      asChild
      className="hidden h-8 shrink-0 gap-1 rounded-md px-2.5 text-xs shadow-none md:inline-flex"
      data-slot="new-editor-link"
      size="sm"
      variant="outline"
    >
      <Link href={hrefWithLocale('/create', locale)}>
        <PlusIcon aria-hidden="true" className="size-3.5" />
        <span>{locale === 'cn' ? '新建' : 'New'}</span>
      </Link>
    </Button>
  );
}

export function SiteHeader({ locale = 'en' }: { locale?: 'cn' | 'en' }) {
  return (
    <header
      className="sticky top-0 z-50 w-full bg-background"
      data-slot="site-header"
    >
      <div className="container-wrapper px-4 sm:px-6 3xl:fixed:px-0">
        <div className="no-scrollbar flex h-(--header-height) min-w-0 items-center overflow-x-auto **:data-[slot=separator]:h-4! 3xl:fixed:container">
          <Suspense fallback={<MobileNavFallback locale={locale} />}>
            <MobileNav
              className="flex shrink-0 lg:hidden"
              items={COMMAND_NAV_ITEMS}
            />
          </Suspense>

          <Logo locale={locale} />
          <Suspense fallback={<MainNavFallback locale={locale} />}>
            <MainNav
              className="no-scrollbar hidden min-w-0 shrink overflow-x-auto lg:flex"
              items={DESKTOP_NAV_ITEMS}
            />
          </Suspense>

          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2 md:flex-1 md:justify-end">
            <Suspense fallback={null}>
              <CopyPromptDialog
                hideOnHome
                label="Quickstart"
                labelCn="快速开始"
                variant="outline"
                className="hidden h-8 rounded-md px-2.5 text-xs shadow-none sm:inline-flex"
              />
            </Suspense>
            <div className="flex shrink-0 items-center">
              <Suspense fallback={<CommandMenuFallback locale={locale} />}>
                <CommandMenu navItems={COMMAND_NAV_ITEMS} />
              </Suspense>
            </div>

            <Separator
              orientation="vertical"
              className="ml-2 hidden lg:block"
            />

            <GitHubLink />

            <Separator orientation="vertical" />
            <Suspense fallback={<LanguagesFallback />}>
              <LanguagesDropdownMenu className="hidden md:inline-flex" />
            </Suspense>
            <ModeSwitcher />
            <Separator orientation="vertical" />
            <Suspense fallback={<AccountLinkFallback locale={locale} />}>
              <AccountLink />
            </Suspense>
            <Suspense fallback={<NewEditorLinkFallback locale={locale} />}>
              <NewEditorLink className="hidden md:inline-flex" />
            </Suspense>
          </div>
        </div>
      </div>
    </header>
  );
}
