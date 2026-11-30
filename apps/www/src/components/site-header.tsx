import { GitHubLink } from '@/components/github-link';
import { ModeSwitcher } from '@/components/mode-switcher';
import { Separator } from '@/components/ui/separator';
import { siteConfig } from '@/config/site';
import { getDocsPluginHrefs } from '@/lib/docs-nav-metadata';

import { CommandMenu } from './command-menu';
import { CopyPromptDialog } from './copy-prompt-dialog';
import { LanguagesDropdownMenu } from './languages-dropdown-menu';
import { Logo } from './logo';
import { MainNav } from './main-nav';
import { MobileNav } from './mobile-nav';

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
    href: siteConfig.links.platePro,
    external: true,
    title: 'Templates',
    titleCn: 'Templates',
  },
];
const DESKTOP_NAV_ITEMS = [
  ...siteConfig.navItems,
  {
    external: true,
    href: siteConfig.links.platePro,
    label: 'Templates',
    labelCn: 'Templates',
  },
];

export function SiteHeader() {
  const pluginHrefs = getDocsPluginHrefs();

  return (
    <header className="sticky top-0 z-50 w-full bg-background">
      <div className="container-wrapper px-6 3xl:fixed:px-0">
        <div className="flex h-(--header-height) items-center **:data-[slot=separator]:h-4! 3xl:fixed:container">
          <MobileNav className="flex lg:hidden" items={COMMAND_NAV_ITEMS} />

          <Logo />
          <MainNav
            className="hidden lg:flex"
            items={DESKTOP_NAV_ITEMS}
            pluginHrefs={pluginHrefs}
          />

          <div className="ml-auto flex items-center gap-2 md:flex-1 md:justify-end">
            <CopyPromptDialog
              label="Quickstart"
              variant="outline"
              className="hidden h-8 rounded-md px-2.5 text-xs shadow-none sm:inline-flex"
            />
            <div className="hidden w-full flex-1 md:flex md:w-auto md:flex-none">
              <CommandMenu navItems={COMMAND_NAV_ITEMS} />
            </div>

            <Separator
              orientation="vertical"
              className="ml-2 hidden lg:block"
            />

            <GitHubLink />

            <Separator orientation="vertical" />
            <LanguagesDropdownMenu />
            <ModeSwitcher />
          </div>
        </div>
      </div>
    </header>
  );
}
