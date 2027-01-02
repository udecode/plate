'use client';

import { useFetchSearch } from 'fumadocs-core/search/client';
import { XIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import { usePathname, useRouter } from 'next/navigation';
import type { Dialog as DialogPrimitive } from 'radix-ui';
import * as React from 'react';

import {
  BlocksGroup,
  commandMenuI18n,
  CommandMenuFooter,
  type CommandMeta,
  CurrentPageGroup,
  DocGroups,
  getCopyPageValue,
  getSearchItemValue,
  normalizeValueKey,
  PagesGroup,
  SearchResultGroups,
  THEME_ITEMS,
  ThemeGroup,
} from '@/components/command-menu-content';
import { copyToClipboardWithMeta } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from '@/components/ui/command';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useLocale } from '@/hooks/useLocale';
import { useAccountSession } from '@/lib/account-session';
import {
  buildCommandBlockItems,
  buildCommandDocGroups,
  getCommandCopyInfo,
  getCommandMenuSearchState,
  groupCommandSearchResults,
  matchesCommandFilter,
} from '@/lib/command-menu-search';
import { getActiveDocMarkdown } from '@/lib/docs-active-markdown';
import { isAbsoluteHref, normalizeDocsHref } from '@/lib/docs-nav-helpers';
import { hrefWithLocale } from '@/lib/withLocale';
import type { MainNavItem, SidebarNavItem } from '@/types/nav';

const DOC_SEARCH_DEBOUNCE_MS = 300;
const MIN_DOC_SEARCH_LENGTH = 2;

export function CommandMenuDialog({
  isPlateDocsHref,
  navItems,
  onOpenChange,
  onReady,
  open,
  registryNames,
  sidebarNav,
}: {
  isPlateDocsHref: (href: string) => boolean;
  navItems: MainNavItem[];
  onOpenChange: NonNullable<DialogPrimitive.DialogProps['onOpenChange']>;
  onReady?: () => void;
  open: boolean;
  registryNames?: string[];
  sidebarNav: SidebarNavItem[];
}) {
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const locale = useLocale();
  const { authenticated } = useAccountSession();
  const { setTheme } = useTheme();
  const content = commandMenuI18n[locale];

  const [commandSearch, setCommandSearch] = React.useState('');
  const commandListRef = React.useRef<HTMLDivElement>(null);
  const docsSearchTimeoutRef = React.useRef<
    ReturnType<typeof setTimeout> | undefined
  >(undefined);

  const {
    data: searchData,
    isLoading: isDocsSearchLoading,
    onSearchChange: setDocsSearch,
    search: docsSearch,
  } = useFetchSearch({ delayMs: 0, locale });

  const docsSearchState = getCommandMenuSearchState({
    docsSearch,
    inputSearch: commandSearch,
    isQueryLoading: isDocsSearchLoading,
    minSearchLength: MIN_DOC_SEARCH_LENGTH,
  });

  const normalizedPathname = normalizeDocsHref(pathname);
  const isDocsPage =
    normalizedPathname === '/docs' || normalizedPathname.startsWith('/docs/');
  const registrySet = React.useMemo(
    () => new Set(registryNames),
    [registryNames]
  );

  React.useEffect(() => {
    onReady?.();
  }, [onReady]);

  const updateOpen = React.useCallback(
    (nextOpen: boolean) => {
      onOpenChange(nextOpen);
      if (nextOpen) return;

      setCommandSearch('');
      setDocsSearch('');
      if (docsSearchTimeoutRef.current) {
        clearTimeout(docsSearchTimeoutRef.current);
        docsSearchTimeoutRef.current = undefined;
      }
    },
    [onOpenChange, setDocsSearch]
  );

  React.useEffect(
    () => () => {
      if (docsSearchTimeoutRef.current) {
        clearTimeout(docsSearchTimeoutRef.current);
      }
    },
    []
  );

  const runCommand = React.useCallback(
    (command: () => unknown) => {
      updateOpen(false);
      command();
    },
    [updateOpen]
  );

  const navigate = React.useCallback(
    (rawHref: string) => {
      const href = hrefWithLocale(rawHref, locale);
      if (isAbsoluteHref(href)) {
        window.open(href, '_blank', 'noopener,noreferrer');
        return;
      }
      router.push(href);
    },
    [locale, router]
  );

  const copyCurrentPageMarkdown = React.useCallback(() => {
    const activeMarkdown = getActiveDocMarkdown(pathname);
    if (activeMarkdown) {
      void copyToClipboardWithMeta(activeMarkdown);
      return;
    }
    const cleanPath = pathname.replace(/\/+$/, '');
    if (!cleanPath) return;
    void fetch(`${cleanPath}.md`)
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        if (text) void copyToClipboardWithMeta(text);
      })
      .catch(() => {});
  }, [pathname]);

  const docGroups = React.useMemo(
    () => buildCommandDocGroups(sidebarNav, locale),
    [locale, sidebarNav]
  );

  const blockItems = React.useMemo(
    () => buildCommandBlockItems(locale),
    [locale]
  );

  const pageTitleByHref = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const group of docGroups) {
      for (const item of group.items) {
        map.set(normalizeDocsHref(item.href.split('#')[0]), item.title);
      }
    }
    return map;
  }, [docGroups]);

  const searchResultGroups = React.useMemo(
    () =>
      docsSearchState.shouldShowSearchResults && docsSearch.trim()
        ? groupCommandSearchResults(
            searchData?.items.flatMap((item) =>
              item.type === 'table' ? item.rows : [item]
            ),
            pageTitleByHref
          )
        : [],
    [
      docsSearch,
      docsSearchState.shouldShowSearchResults,
      pageTitleByHref,
      searchData,
    ]
  );

  const itemMetaByValue = React.useMemo(() => {
    const map = new Map<string, CommandMeta>();

    if (isDocsPage) {
      map.set(normalizeValueKey(getCopyPageValue(locale)), {
        actionLabel: content.runCommand,
      });
    }

    for (const group of docGroups) {
      for (const item of group.items) {
        map.set(normalizeValueKey(item.value), {
          actionLabel: content.goToPage,
          ...getCommandCopyInfo(item.href, isPlateDocsHref, registrySet),
        });
      }
    }

    for (const item of blockItems) {
      map.set(normalizeValueKey(item.value), {
        actionLabel: content.goToPage,
        ...getCommandCopyInfo(item.href, isPlateDocsHref, registrySet),
      });
    }

    for (const theme of THEME_ITEMS) {
      map.set(normalizeValueKey(content[theme.id]), {
        actionLabel: content.runCommand,
      });
    }

    for (const { group, items } of searchResultGroups) {
      for (const item of items) {
        const value = getSearchItemValue(item, { docsSearch, group, locale });
        map.set(normalizeValueKey(value), {
          actionLabel: content.goToPage,
          ...getCommandCopyInfo(item.url, isPlateDocsHref, registrySet),
        });
      }
    }

    return map;
  }, [
    blockItems,
    content,
    docGroups,
    docsSearch,
    isDocsPage,
    isPlateDocsHref,
    locale,
    registrySet,
    searchResultGroups,
  ]);

  const commandFilter = React.useCallback(
    (value: string, searchValue: string, keywords?: string[]) =>
      matchesCommandFilter(value, searchValue, keywords),
    []
  );

  const handleSearchChange = React.useCallback(
    (value: string) => {
      const nextDocsSearch =
        value.trim().length >= MIN_DOC_SEARCH_LENGTH ? value : '';
      setCommandSearch(value);
      if (commandListRef.current) commandListRef.current.scrollTop = 0;
      if (docsSearchTimeoutRef.current) {
        clearTimeout(docsSearchTimeoutRef.current);
      }

      if (!nextDocsSearch) {
        docsSearchTimeoutRef.current = undefined;
        React.startTransition(() => setDocsSearch(''));
        return;
      }

      docsSearchTimeoutRef.current = setTimeout(() => {
        React.startTransition(() => setDocsSearch(nextDocsSearch));
      }, DOC_SEARCH_DEBOUNCE_MS);
    },
    [setDocsSearch]
  );

  const hasSearchQuery = commandSearch.trim().length > 0;
  const runNavigate = (href: string) => runCommand(() => navigate(href));

  return (
    <Dialog open={open} onOpenChange={updateOpen}>
      <DialogContent
        className="top-[15%]! flex max-w-[calc(100%-2rem)] translate-y-0! flex-col gap-0 overflow-hidden rounded-xl border bg-popover p-0 text-popover-foreground shadow-2xl ring-1 ring-border/60 !duration-0 data-[state=closed]:!animate-none data-[state=open]:!animate-none sm:max-w-lg"
        overlayClassName="data-[state=closed]:!animate-none data-[state=open]:!animate-none"
        showCloseButton={false}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{content.search}</DialogTitle>
          <DialogDescription>{content.searchDescription}</DialogDescription>
        </DialogHeader>
        <Command
          className="h-auto min-h-0 rounded-none bg-transparent **:data-[slot=command-input-wrapper]:h-12 **:data-[slot=command-input-wrapper]:px-5 [&_[cmdk-item]_svg]:size-4"
          filter={commandFilter}
        >
          <CommandInput
            className="pr-14 text-base sm:pr-7 md:text-sm"
            placeholder={content.searchDocumentation}
            onValueChange={handleSearchChange}
          />
          <CommandEmpty className="py-10 text-center text-sm text-muted-foreground">
            {docsSearchState.isPending ? content.searching : content.noResults}
          </CommandEmpty>
          <CommandList
            ref={commandListRef}
            className="no-scrollbar max-h-[min(22.5rem,60dvh)] scroll-py-2 px-2 pb-2"
          >
            {isDocsPage && !hasSearchQuery ? (
              <CurrentPageGroup
                locale={locale}
                onCopy={() => runCommand(copyCurrentPageMarkdown)}
              />
            ) : null}
            <PagesGroup
              authenticated={authenticated}
              locale={locale}
              navItems={navItems}
              onNavigate={runNavigate}
            />
            <DocGroups
              groups={docGroups.filter((group) => !group.isApi)}
              onNavigate={runNavigate}
            />
            <DocGroups
              groups={docGroups.filter((group) => group.isApi)}
              onNavigate={runNavigate}
            />
            <BlocksGroup
              items={blockItems}
              locale={locale}
              onNavigate={runNavigate}
            />
            <SearchResultGroups
              docsSearch={docsSearch}
              groups={searchResultGroups}
              locale={locale}
              onSelect={(url) => {
                router.push(hrefWithLocale(url, locale));
                updateOpen(false);
              }}
            />
            {isDocsPage && hasSearchQuery ? (
              <CurrentPageGroup
                locale={locale}
                onCopy={() => runCommand(copyCurrentPageMarkdown)}
              />
            ) : null}
            <ThemeGroup
              locale={locale}
              onSelect={(theme) => runCommand(() => setTheme(theme))}
            />
          </CommandList>
          <CommandMenuFooter
            locale={locale}
            metaByValue={itemMetaByValue}
            onCopyCommand={(command) =>
              runCommand(() => {
                void copyToClipboardWithMeta(command, {
                  name: 'copy_npm_command',
                  properties: { command },
                });
              })
            }
          />
        </Command>
        {/* Outside Command, whose keydown handler turns Enter on any child into
            a selection of the active row. */}
        <div className="pointer-events-none absolute top-0 right-3 flex h-12 items-center gap-1 sm:right-5">
          {docsSearchState.isPending && <Spinner />}
          <DialogClose asChild>
            <Button
              aria-label={content.close}
              className="pointer-events-auto extend-touch-target text-muted-foreground sm:hidden"
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <XIcon />
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
