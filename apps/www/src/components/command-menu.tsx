'use client';

import { SearchIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import type { Dialog as DialogPrimitive } from 'radix-ui';
import * as React from 'react';

import { CommandMenuDialog } from '@/components/command-menu-dialog';
import { Button } from '@/components/ui/button';
import {
  preloadDocsSidebar,
  useLazyDocsSidebar,
} from '@/hooks/use-lazy-docs-sidebar';
import { useLocale } from '@/hooks/useLocale';
import { isMainDocsHref, selectDocsSidebar } from '@/lib/docs-sidebar';
import { isEditableEventTarget } from '@/lib/is-editable-target';
import { cn } from '@/lib/utils';
import { useMounted } from '@/registry/hooks/use-mounted';
import type { MainNavItem } from '@/types/nav';

const i18n = {
  cn: {
    searchDocumentation: '搜索文档...',
    searchShort: '搜索...',
  },
  en: {
    searchDocumentation: 'Search documentation...',
    searchShort: 'Search...',
  },
};

export function CommandMenu({
  navItems,
  ...props
}: Omit<DialogPrimitive.DialogProps, 'onOpenChange' | 'open'> & {
  navItems: MainNavItem[];
}) {
  const locale = useLocale();
  const content = i18n[locale];
  const [open, setOpen] = React.useState(false);
  const isHydrated = useMounted();
  const openRef = React.useRef(open);
  const pathname = usePathname() ?? '';
  const sidebar = useLazyDocsSidebar(locale, open);
  const sidebarNav = selectDocsSidebar(sidebar, pathname, {
    scope: 'root',
  }).sections;

  React.useEffect(() => {
    openRef.current = open;
  }, [open]);

  const updateOpen = React.useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);

      if (!nextOpen) {
        return;
      }

      preloadDocsSidebar(locale);
    },
    [locale]
  );

  React.useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (
        !(
          (event.key === 'k' && (event.metaKey || event.ctrlKey)) ||
          event.key === '/'
        )
      ) {
        return;
      }

      if (isEditableEventTarget(event)) {
        return;
      }

      event.preventDefault();
      updateOpen(!openRef.current);
    };

    document.addEventListener('keydown', down);

    return () => {
      document.removeEventListener('keydown', down);
    };
  }, [updateOpen]);

  return (
    <>
      <Button
        aria-label={content.searchDocumentation}
        data-command-menu-trigger
        disabled={!isHydrated}
        variant="ghost"
        className={cn(
          'extend-touch-target relative size-8 justify-center rounded-md border border-transparent px-0 text-foreground shadow-none transition-colors hover:bg-accent disabled:opacity-100 md:w-36 md:justify-start md:rounded-lg md:bg-muted md:px-3 md:hover:bg-muted/50 lg:w-40 xl:w-64 dark:md:border-border dark:md:bg-card dark:md:hover:bg-muted/50'
        )}
        onClick={() => {
          updateOpen(true);
        }}
        {...props}
      >
        <SearchIcon aria-hidden="true" className="size-4 md:hidden" />
        <span className="hidden xl:inline-flex">
          {content.searchDocumentation}
        </span>
        <span className="hidden md:inline-flex xl:hidden">
          {content.searchShort}
        </span>
      </Button>

      {open ? (
        <CommandMenuDialog
          isPlateDocsHref={(href) => isMainDocsHref(sidebar, href)}
          navItems={navItems}
          open={open}
          registryNames={sidebar?.registryNames}
          sidebarNav={sidebarNav}
          onOpenChange={updateOpen}
        />
      ) : null}
    </>
  );
}
