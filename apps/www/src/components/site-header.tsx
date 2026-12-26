import { GitHubLink } from '@/components/github-link';
import { ModeSwitcher } from '@/components/mode-switcher';
import { Separator } from '@/components/ui/separator';
import { siteConfig } from '@/config/site';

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

export function SiteHeader() {
  return (
    <header
      className="sticky top-0 z-50 w-full bg-background"
      data-slot="site-header"
    >
      <div className="container-wrapper px-4 sm:px-6 3xl:fixed:px-0">
        <div className="no-scrollbar flex h-(--header-height) min-w-0 items-center overflow-x-auto **:data-[slot=separator]:h-4! 3xl:fixed:container">
          <MobileNav
            className="flex shrink-0 lg:hidden"
            items={COMMAND_NAV_ITEMS}
          />

          <Logo />
          <MainNav
            className="no-scrollbar hidden min-w-0 shrink overflow-x-auto lg:flex"
            items={DESKTOP_NAV_ITEMS}
          />

          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2 md:flex-1 md:justify-end">
            <CopyPromptDialog
              hideOnHome
              label="Quickstart"
              labelCn="快速开始"
              variant="outline"
              className="hidden h-8 rounded-md px-2.5 text-xs shadow-none sm:inline-flex"
            />
            <div className="flex shrink-0 items-center">
              <CommandMenu navItems={COMMAND_NAV_ITEMS} />
            </div>

            <Separator
              orientation="vertical"
              className="ml-2 hidden lg:block"
            />

            <GitHubLink />

            <Separator orientation="vertical" />
            <LanguagesDropdownMenu className="hidden md:inline-flex" />
            <ModeSwitcher />
            <Separator orientation="vertical" />
            <AccountLink />
            <NewEditorLink className="hidden md:inline-flex" />
          </div>
        </div>
      </div>
    </header>
  );
}
