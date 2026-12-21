'use client';

import { createMarkdownRenderer } from 'fumadocs-core/content/md';
import { useFetchSearch } from 'fumadocs-core/search/client';
import {
  ArrowRight,
  Circle,
  Copy,
  CornerDownLeft,
  FileText,
  Laptop,
  Moon,
  SunMedium,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { usePathname, useRouter } from 'next/navigation';
import type { Dialog as DialogPrimitive } from 'radix-ui';
import * as React from 'react';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';

import { copyToClipboardWithMeta } from '@/components/copy-button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useLocale } from '@/hooks/useLocale';
import { getAccountNavLabel, useAccountSession } from '@/lib/account-session';
import {
  buildCommandDocGroups,
  getCommandCopyInfo,
  getCommandMenuSearchState,
  groupCommandSearchResults,
} from '@/lib/command-menu-search';
import { getActiveDocMarkdown } from '@/lib/docs-active-markdown';
import {
  getLocalizedNavTitle,
  isAbsoluteHref,
  normalizeDocsHref,
} from '@/lib/docs-nav-helpers';
import { getSearchResultKey } from '@/lib/search-result-groups';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type { MainNavItem, SidebarNavItem } from '@/types/nav';

const DOC_SEARCH_DEBOUNCE_MS = 300;
const MIN_DOC_SEARCH_LENGTH = 2;

const searchMarkdown = createMarkdownRenderer({
  remarkRehypeOptions: { allowDangerousHtml: true },
  rehypePlugins: [
    rehypeRaw,
    [
      rehypeSanitize,
      {
        tagNames: ['p', 'span', 'mark', 'strong', 'em', 'code', 'br'],
        attributes: {},
      },
    ],
  ],
});

const GROUP_CLASSNAME =
  'p-0! **:[[cmdk-group-heading]]:scroll-mt-16 **:[[cmdk-group-heading]]:p-3! **:[[cmdk-group-heading]]:pb-1!';

const ITEM_CLASSNAME =
  'h-9 rounded-md border border-transparent px-3! font-medium data-[selected=true]:border-input data-[selected=true]:bg-input/50';

const THEME_ITEMS = [
  { icon: SunMedium, id: 'light' },
  { icon: Moon, id: 'dark' },
  { icon: Laptop, id: 'system' },
] as const;

const i18n = {
  cn: {
    apiReference: 'API 参考',
    copyCurrentPage: '复制当前页为 Markdown',
    currentPage: '当前页面',
    dark: '深色',
    docsApiSections: '文档 API 区块',
    documentation: '文档',
    goToPage: '打开页面',
    light: '浅色',
    noResults: '没有结果。',
    pages: '页面',
    runCommand: '运行命令',
    search: '搜索',
    searchDescription: '搜索文档。',
    searchDocumentation: '搜索文档...',
    searching: '搜索中...',
    system: '系统',
    theme: '主题',
  },
  en: {
    apiReference: 'API Reference',
    copyCurrentPage: 'Copy current page as Markdown',
    currentPage: 'Current Page',
    dark: 'Dark',
    docsApiSections: 'Docs API Sections',
    documentation: 'Documentation',
    goToPage: 'Go to Page',
    light: 'Light',
    noResults: 'No results found.',
    pages: 'Pages',
    runCommand: 'Run Command',
    search: 'Search',
    searchDescription: 'Search documentation.',
    searchDocumentation: 'Search documentation...',
    searching: 'Searching...',
    system: 'System',
    theme: 'Theme',
  },
} as const;

type CommandMeta = {
  actionLabel: string;
  copyLabel?: string;
  copyPayload?: string;
};

const normalizeValueKey = (value: string) => value.trim().toLowerCase();

function CommandMenuKbd({ className, ...props }: React.ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn(
        "pointer-events-none flex h-5 select-none items-center justify-center gap-1 rounded border bg-background px-1 font-medium font-sans text-[0.7rem] text-muted-foreground [&_svg:not([class*='size-'])]:size-3",
        className
      )}
      {...props}
    />
  );
}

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
  const content = i18n[locale];

  const [commandSearch, setCommandSearch] = React.useState('');
  const [selectedValue, setSelectedValue] = React.useState('');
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
      setSelectedValue('');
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

  const copyPageValue = `action copy current page markdown ${content.copyCurrentPage}`;

  const itemMetaByValue = React.useMemo(() => {
    const map = new Map<string, CommandMeta>();

    if (isDocsPage) {
      map.set(normalizeValueKey(copyPageValue), {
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

    for (const theme of THEME_ITEMS) {
      map.set(normalizeValueKey(content[theme.id]), {
        actionLabel: content.runCommand,
      });
    }

    for (const { group, items } of searchResultGroups) {
      for (const item of items) {
        const value = `${item.content} ${item.type} ${content[group]} ${docsSearch}`;
        map.set(normalizeValueKey(value), {
          actionLabel: content.goToPage,
          ...getCommandCopyInfo(item.url, isPlateDocsHref, registrySet),
        });
      }
    }

    return map;
  }, [
    content,
    copyPageValue,
    docGroups,
    docsSearch,
    isDocsPage,
    isPlateDocsHref,
    registrySet,
    searchResultGroups,
  ]);

  const activeMeta: CommandMeta = itemMetaByValue.get(
    normalizeValueKey(selectedValue)
  ) ?? { actionLabel: content.goToPage };

  const runCommandFromEffect = React.useEffectEvent(runCommand);

  React.useEffect(() => {
    const payload = activeMeta.copyPayload;
    if (!payload) return undefined;

    const down = (e: KeyboardEvent) => {
      if (e.key === 'c' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        runCommandFromEffect(() => {
          void copyToClipboardWithMeta(payload, {
            name: 'copy_npm_command',
            properties: { command: payload },
          });
        });
      }
    };

    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, [activeMeta.copyPayload]);

  const commandFilter = React.useCallback(
    (value: string, searchValue: string, keywords?: string[]) =>
      `${value} ${keywords?.join(' ') ?? ''}`
        .toLowerCase()
        .includes(searchValue.toLowerCase())
        ? 1
        : 0,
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

  const renderDocGroups = (apiOnly: boolean) =>
    docGroups
      .filter((group) => group.isApi === apiOnly)
      .map((group) => (
        <CommandGroup
          key={group.key}
          heading={group.heading}
          className={GROUP_CLASSNAME}
        >
          {group.items.map((item) => (
            <CommandItem
              key={item.key}
              className={ITEM_CLASSNAME}
              keywords={item.keywords}
              value={item.value}
              onSelect={() => runCommand(() => navigate(item.href))}
            >
              <Circle className="size-3.5! shrink-0 text-muted-foreground/70" />
              <span className="truncate">{item.title}</span>
              {item.cue ? (
                <span className="ml-auto shrink-0 truncate pl-2 text-xs font-normal text-muted-foreground">
                  {item.cue}
                </span>
              ) : null}
            </CommandItem>
          ))}
        </CommandGroup>
      ));

  return (
    <Dialog open={open} onOpenChange={updateOpen}>
      <DialogContent
        className="top-[15%]! max-w-[calc(100%-2rem)] translate-y-0! overflow-hidden rounded-xl border-none bg-clip-padding p-2 pb-2 shadow-2xl ring-4 ring-neutral-200/80 !duration-0 data-[state=closed]:!animate-none data-[state=open]:!animate-none sm:max-w-lg sm:pb-11 dark:bg-neutral-900 dark:ring-neutral-800 [&>button]:hidden"
        overlayClassName="data-[state=closed]:!animate-none data-[state=open]:!animate-none"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{content.search}</DialogTitle>
          <DialogDescription>{content.searchDescription}</DialogDescription>
        </DialogHeader>
        <Command
          className="rounded-none bg-transparent **:data-[slot=command-input]:h-9! **:data-[slot=command-input]:py-0 **:data-[slot=command-input-wrapper]:mb-0 **:data-[slot=command-input-wrapper]:h-9! **:data-[slot=command-input-wrapper]:rounded-md **:data-[slot=command-input-wrapper]:border **:data-[slot=command-input-wrapper]:border-input **:data-[slot=command-input-wrapper]:bg-input/50 [&_[cmdk-item]_svg]:size-4"
          filter={commandFilter}
          value={selectedValue}
          onValueChange={setSelectedValue}
        >
          <div className="relative">
            <CommandInput
              className="text-base md:text-sm"
              placeholder={content.searchDocumentation}
              onValueChange={handleSearchChange}
            />
            {docsSearchState.isPending && (
              <div className="pointer-events-none absolute top-1/2 right-3 flex -translate-y-1/2 items-center justify-center">
                <Spinner />
              </div>
            )}
          </div>
          <CommandEmpty className="py-10 text-center text-sm text-muted-foreground">
            {docsSearchState.isPending ? content.searching : content.noResults}
          </CommandEmpty>
          <CommandList
            ref={commandListRef}
            className="no-scrollbar max-h-[min(22rem,60dvh)] scroll-pt-2 scroll-pb-1.5"
          >
            {isDocsPage ? (
              <CommandGroup
                heading={content.currentPage}
                className={GROUP_CLASSNAME}
              >
                <CommandItem
                  className={ITEM_CLASSNAME}
                  keywords={['copy', 'markdown', 'md', 'llm', 'page']}
                  value={copyPageValue}
                  onSelect={() => runCommand(copyCurrentPageMarkdown)}
                >
                  <Copy />
                  <span>{content.copyCurrentPage}</span>
                </CommandItem>
              </CommandGroup>
            ) : null}

            <CommandGroup heading={content.pages} className={GROUP_CLASSNAME}>
              {navItems
                .filter((item): item is MainNavItem & { href: string } =>
                  Boolean(item.href)
                )
                .map((item) => {
                  const title =
                    item.href === '/account'
                      ? getAccountNavLabel(locale, authenticated)
                      : getLocalizedNavTitle(item, locale);

                  return (
                    <CommandItem
                      key={`${item.href}:${item.title ?? ''}`}
                      className={ITEM_CLASSNAME}
                      keywords={[
                        'nav',
                        'navigation',
                        title ?? '',
                        item.title ?? '',
                        item.titleCn ?? '',
                      ]}
                      value={`Page ${title ?? ''} ${item.title ?? ''} ${item.titleCn ?? ''} ${item.href}`}
                      onSelect={() => runCommand(() => navigate(item.href))}
                    >
                      <ArrowRight />
                      <span>{title}</span>
                    </CommandItem>
                  );
                })}
            </CommandGroup>

            {renderDocGroups(false)}

            <CommandGroup heading={content.theme} className={GROUP_CLASSNAME}>
              {THEME_ITEMS.map(({ icon: Icon, id }) => (
                <CommandItem
                  key={id}
                  className={ITEM_CLASSNAME}
                  value={content[id]}
                  onSelect={() => runCommand(() => setTheme(id))}
                >
                  <Icon />
                  <span>{content[id]}</span>
                </CommandItem>
              ))}
            </CommandGroup>

            {renderDocGroups(true)}

            {searchResultGroups.map(({ group, items }) => (
              <CommandGroup
                key={group}
                heading={content[group]}
                className={GROUP_CLASSNAME}
              >
                {items.map((item) => (
                  <CommandItem
                    key={getSearchResultKey(item)}
                    className={cn(ITEM_CLASSNAME, 'font-normal')}
                    data-search-group={group}
                    data-type={item.type}
                    keywords={[
                      item.content,
                      ...(item.breadcrumbs ?? []),
                      item.parentTitle ?? '',
                      docsSearch,
                    ]}
                    value={`${item.content} ${item.type} ${content[group]} ${docsSearch}`}
                    onSelect={() => {
                      router.push(hrefWithLocale(item.url, locale));
                      updateOpen(false);
                    }}
                  >
                    <FileText className="size-3.5! shrink-0 text-muted-foreground/70" />
                    <div className="min-w-0 flex-1 truncate font-sans text-sm text-foreground/90 [&_code]:font-mono [&_code]:text-[0.8125rem] [&_code]:font-normal [&_mark]:bg-transparent [&_mark]:font-medium [&_mark]:text-foreground [&_mark]:underline [&_p]:inline">
                      <searchMarkdown.Markdown>
                        {item.content}
                      </searchMarkdown.Markdown>
                    </div>
                    {item.parentTitle && item.parentTitle !== item.content ? (
                      <span className="ml-auto max-w-[36%] shrink-0 truncate pl-2 text-xs font-normal text-muted-foreground">
                        {item.parentTitle}
                      </span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
        <div className="absolute inset-x-0 bottom-0 z-20 hidden h-10 items-center gap-2 rounded-b-xl border-t border-t-neutral-100 bg-neutral-50 px-4 text-xs font-medium text-muted-foreground sm:flex dark:border-t-neutral-700 dark:bg-neutral-800">
          <CommandMenuKbd>
            <CornerDownLeft />
          </CommandMenuKbd>
          {activeMeta.actionLabel}
          {activeMeta.copyPayload ? (
            <>
              <div className="h-4 w-px bg-border" />
              <CommandMenuKbd>⌘</CommandMenuKbd>
              <CommandMenuKbd>C</CommandMenuKbd>
              <span className="truncate font-mono">{activeMeta.copyLabel}</span>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
