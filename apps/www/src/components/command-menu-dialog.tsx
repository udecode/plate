'use client';

import { createMarkdownRenderer } from 'fumadocs-core/content/md';
import { useDocsSearch as useFumadocsSearch } from 'fumadocs-core/search/client';
import {
  ArrowRight,
  Circle,
  CornerDownLeft,
  Laptop,
  Moon,
  SunMedium,
} from 'lucide-react';
import type { Route } from 'next';
import { useTheme } from 'next-themes';
import { useRouter } from 'next/navigation';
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
import { useMutationObserver } from '@/hooks/use-mutation-observer';
import { useLocale } from '@/hooks/useLocale';
import { getAccountNavLabel, useAccountSession } from '@/lib/account-session';
import { getCommandMenuSearchState } from '@/lib/command-menu-search';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import {
  getSearchResultGroup,
  getSearchResultKey,
  searchResultGroupOrder,
} from '@/lib/search-result-groups';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';
import type {
  MainNavItem,
  NavItemWithChildren,
  SidebarNavItem,
} from '@/types/nav';

import { failInvariant } from '../lib/failInvariant';

const ABSOLUTE_HREF_REGEX = /^[a-z][a-z\d+\-.]*:/i;
const CN_DOCS_PREFIX_REGEX = /^\/cn(?=\/docs)/;
const WHITESPACE_REGEX = /\s+/;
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
const commandMenuCopyableRegistryNames = new Set(
  `
  ai align autoformat basic-blocks
  basic-marks basic-nodes block-menu block-placeholder
  callout code-block column
  comment copilot selection date discussion dnd
  docx docx-export editor-static editor-plugins emoji exit-break
  fixed-toolbar floating-toolbar footnote font indent
  line-height link list markdown math
  media files mention slash suggestion
  tabbable table toc details
  ai-demo align-demo autoformat-demo basic-blocks-demo basic-marks-demo
  basic-nodes-demo block-menu-demo node-selection-demo callout-demo
  code-block-demo collaboration-demo column-demo
  controlled-demo copilot-demo date-demo discussion-demo
  dnd-demo editable-voids-demo emoji-demo equation-demo board-demo
  exit-break-demo find-demo floating-toolbar-demo font-demo
  footnote-demo huge-document-demo hundreds-editors-demo html-demo
  indent-demo link-demo line-height-demo list-demo
  markdown-demo media-demo mention-demo plugin-rules-demo preview-markdown-demo
  select-editor-demo single-block-demo slash-command-demo suggestion-demo tabbable-demo
  table-demo toc-demo details-demo version-history-demo
  ai ai-toolbar-button blockquote callout caption code-block
  code column comment-node date editor
  math board fixed-toolbar floating-toolbar font-size-toolbar-button
  heading highlight horizontal-rule kbd link
  media-image media-toolbar mention paragraph slash
  suggestion table toc details toolbar
  `
    .trim()
    .split(/\s+/)
);
const commandMenuRegistryNameAliases: Record<string, string> = {
  'collaboration-example': 'collaboration-demo',
  'horizontal-rule': 'horizontal-rule',
  'preview-markdown': 'preview-markdown-demo',
  'text-align': 'align',
  'slash-command': 'slash',
};
const selectedMutationObserverOptions: MutationObserverInit = {
  attributeFilter: ['aria-selected'],
  attributes: true,
};

type Query = Awaited<ReturnType<typeof useFumadocsSearch>>['query'];
type IsPlateDocsHref = (href: string) => boolean;
type HighlightCommand = (
  label: string,
  copyPayload?: string,
  copyLabel?: string
) => void;
type Push = ReturnType<typeof useRouter>['push'];

const i18n = {
  cn: {
    apiReference: 'API 参考',
    dark: '深色',
    docsApiSections: '文档 API 区块',
    documentation: '文档',
    light: '浅色',
    links: '链接',
    pages: '页面',
    goToPage: '打开页面',
    noResults: '没有结果。',
    runCommand: '运行命令',
    search: '搜索',
    searchDescription: '搜索文档。',
    searchDocumentation: '搜索文档...',
    searchResults: '搜索结果',
    searchShort: '搜索...',
    searching: '搜索中...',
    system: '系统',
    theme: '主题',
  },
  en: {
    apiReference: 'API Reference',
    dark: 'Dark',
    docsApiSections: 'Docs API Sections',
    documentation: 'Documentation',
    light: 'Light',
    links: 'Links',
    pages: 'Pages',
    goToPage: 'Go to Page',
    noResults: 'No results found.',
    runCommand: 'Run Command',
    search: 'Search',
    searchDescription: 'Search documentation.',
    searchDocumentation: 'Search documentation...',
    searchResults: 'Search Results',
    searchShort: 'Search...',
    searching: 'Searching...',
    system: 'System',
    theme: 'Theme',
  },
};

function getNavTitle(item: NavItemWithChildren, locale: string) {
  return locale === 'cn' ? item.titleCn || item.title : item.title;
}

function getCommandMenuItemKey(item: NavItemWithChildren) {
  return `${item.href ?? ''}:${item.title ?? ''}:${item.titleCn ?? ''}`;
}

function isString(value: string | undefined): value is string {
  return Boolean(value);
}

function getItemKeywords(item: NavItemWithChildren, parentTitle = '') {
  return [
    ...(item.keywords ?? []),
    ...(Array.isArray(item.label)
      ? item.label
      : item.label
        ? [item.label]
        : []),
    parentTitle,
    item.titleCn,
  ].filter(isString);
}

function navigateToHref(push: Push, href: Route) {
  if (ABSOLUTE_HREF_REGEX.test(href)) {
    window.open(href, '_blank', 'noopener,noreferrer');
    return;
  }

  push(href);
}

function getCommandMenuRegistryName(href: string) {
  const normalizedPath = href
    .split('#')[0]
    .split('?')[0]
    .replace(CN_DOCS_PREFIX_REGEX, '');
  const slug = normalizedPath.split('/').findLast(Boolean);

  if (!slug) return undefined;

  const candidates = [
    commandMenuRegistryNameAliases[slug],
    `${slug}-kit`,
    `${slug}-demo`,
    `${slug}-node`,
    slug,
  ].filter(isString);

  return candidates.find((name) => commandMenuCopyableRegistryNames.has(name));
}

function getCommandMenuCopyCommand(
  href: string | undefined,
  isPlateDocsHref: IsPlateDocsHref
) {
  if (!href || !isPlateDocsHref(href)) return undefined;

  const registryName = getCommandMenuRegistryName(href);

  return registryName
    ? {
        label: getRegistryInstallCommand(registryName),
        payload: getRegistryClipboardInstallCommand(registryName),
      }
    : undefined;
}

function CommandItems({
  content,
  isPlateDocsHref,
  item,
  locale,
  onHighlight,
  parentTitle = '',
  runCommand,
}: {
  content: (typeof i18n)['en'];
  isPlateDocsHref: IsPlateDocsHref;
  item: NavItemWithChildren;
  locale: string;
  onHighlight: HighlightCommand;
  runCommand: (command: () => unknown) => void;
  parentTitle?: string;
}) {
  const router = useRouter();
  const title = getNavTitle(item, locale);
  const keywords = getItemKeywords(item, parentTitle);
  const copyCommand = getCommandMenuCopyCommand(item.href, isPlateDocsHref);

  return (
    <>
      {item.href && (
        <CommandMenuItem
          key={getCommandMenuItemKey(item)}
          onHighlight={() => {
            onHighlight(
              content.goToPage,
              copyCommand?.payload,
              copyCommand?.label
            );
          }}
          onSelect={() => {
            runCommand(() => {
              navigateToHref(
                (href) => router.push(href),
                hrefWithLocale(
                  item.href ?? failInvariant('Expected value to be defined'),
                  locale
                )
              );
            });
          }}
          keywords={keywords}
          value={`${parentTitle} ${title ?? ''} ${item.titleCn ?? ''} ${
            item.href
          }`}
        >
          <div className="flex items-center justify-center">
            <Circle />
          </div>
          {title}
        </CommandMenuItem>
      )}
      {item.items?.map((child) => (
        <CommandItems
          key={getCommandMenuItemKey(child)}
          content={content}
          isPlateDocsHref={isPlateDocsHref}
          item={child}
          locale={locale}
          onHighlight={onHighlight}
          parentTitle={title ?? parentTitle}
          runCommand={runCommand}
        />
      ))}
    </>
  );
}

function CommandMenuGroup({
  content,
  isPlateDocsHref,
  locale,
  onHighlight,
  runCommand,
  ...group
}: {
  content: (typeof i18n)['en'];
  isPlateDocsHref: IsPlateDocsHref;
  locale: string;
  onHighlight: HighlightCommand;
  runCommand: (command: () => unknown) => void;
} & SidebarNavItem) {
  if (!group.items?.length) return null;

  const title = getNavTitle(group, locale);

  return (
    <CommandGroup heading={title} className={commandMenuGroupClassName}>
      {group.items.map((navItem) => (
        <CommandItems
          key={getCommandMenuItemKey(navItem)}
          content={content}
          isPlateDocsHref={isPlateDocsHref}
          item={navItem}
          locale={locale}
          onHighlight={onHighlight}
          parentTitle={title}
          runCommand={runCommand}
        />
      ))}
    </CommandGroup>
  );
}

function SearchResults({
  content,
  isPlateDocsHref,
  locale,
  query,
  search,
  showResults,
  onHighlight,
  setOpen,
}: {
  content: (typeof i18n)['en'];
  isPlateDocsHref: IsPlateDocsHref;
  locale: string;
  query: Query;
  search: string;
  showResults: boolean;
  onHighlight: HighlightCommand;
  setOpen: (open: boolean) => void;
}) {
  const router = useRouter();

  const uniqueResults = React.useMemo(() => {
    if (!query.data || !Array.isArray(query.data)) {
      return [];
    }

    const seen = new Set<string>();

    return query.data.filter((item) => {
      if (
        item.type === 'text' &&
        item.content.trim().split(WHITESPACE_REGEX).length <= 1
      ) {
        return false;
      }

      const key = getSearchResultKey(item);

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);

      return true;
    });
  }, [query.data]);

  const resultGroups = React.useMemo(
    () =>
      searchResultGroupOrder
        .map((group) => ({
          group,
          items: uniqueResults.filter(
            (item) => getSearchResultGroup(item) === group
          ),
        }))
        .filter(({ items }) => items.length > 0),
    [uniqueResults]
  );

  if (!showResults || !search.trim() || !query.data || query.data === 'empty') {
    return null;
  }

  if (uniqueResults.length === 0) {
    return null;
  }

  return (
    <>
      {resultGroups.map(({ group, items }) => (
        <CommandGroup
          key={group}
          heading={content[group]}
          className={commandMenuGroupClassName}
        >
          {items.map((item) => {
            const copyCommand = getCommandMenuCopyCommand(
              item.url,
              isPlateDocsHref
            );

            return (
              <CommandMenuItem
                key={getSearchResultKey(item)}
                data-search-group={group}
                data-type={item.type}
                onHighlight={() => {
                  onHighlight(
                    content.goToPage,
                    copyCommand?.payload,
                    copyCommand?.label
                  );
                }}
                onSelect={() => {
                  router.push(hrefWithLocale(item.url, locale));
                  setOpen(false);
                }}
                keywords={[item.content, ...(item.breadcrumbs ?? []), search]}
                value={`${item.content} ${item.type} ${content[group]} ${search}`}
              >
                <div className="line-clamp-1 text-sm [&_mark]:bg-transparent [&_mark]:text-foreground [&_mark]:underline">
                  <searchMarkdown.Markdown>
                    {item.content}
                  </searchMarkdown.Markdown>
                </div>
              </CommandMenuItem>
            );
          })}
        </CommandGroup>
      ))}
    </>
  );
}

const commandMenuGroupClassName =
  'p-0! **:[[cmdk-group-heading]]:scroll-mt-16 **:[[cmdk-group-heading]]:p-3! **:[[cmdk-group-heading]]:pb-1!';

function CommandMenuItem({
  children,
  className,
  onHighlight,
  ...props
}: React.ComponentProps<typeof CommandItem> & {
  onHighlight?: () => void;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const handleSelectedMutation = React.useCallback(
    (mutations: MutationRecord[]) => {
      for (const mutation of mutations) {
        if (
          mutation.attributeName === 'aria-selected' &&
          ref.current?.getAttribute('aria-selected') === 'true'
        ) {
          onHighlight?.();
          return;
        }
      }
    },
    [onHighlight]
  );

  useMutationObserver(
    ref,
    handleSelectedMutation,
    selectedMutationObserverOptions
  );

  return (
    <CommandItem
      ref={ref}
      className={cn(
        'h-9 rounded-md border border-transparent px-3! font-medium data-[selected=true]:border-input data-[selected=true]:bg-input/50',
        className
      )}
      {...props}
    >
      {children}
    </CommandItem>
  );
}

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
  sidebarNav,
}: {
  isPlateDocsHref: IsPlateDocsHref;
  navItems: MainNavItem[];
  onOpenChange: NonNullable<DialogPrimitive.DialogProps['onOpenChange']>;
  onReady?: () => void;
  open: boolean;
  sidebarNav: SidebarNavItem[];
}) {
  const router = useRouter();
  const locale = useLocale();
  const { authenticated } = useAccountSession();
  const content = i18n[locale];
  const [renderDelayedGroups, setRenderDelayedGroups] = React.useState(false);
  const [copyLabel, setCopyLabel] = React.useState('');
  const [copyPayload, setCopyPayload] = React.useState('');
  const [commandSearch, setCommandSearch] = React.useState('');
  const [selectedCommandValue, setSelectedCommandValue] = React.useState('');
  const [selectedAction, setSelectedAction] = React.useState(content.goToPage);
  const commandListRef = React.useRef<HTMLDivElement>(null);
  const docsSearchTimeoutRef = React.useRef<NodeJS.Timeout | undefined>(
    undefined
  );
  const { setTheme } = useTheme();
  const {
    query,
    search: docsSearch,
    setSearch: setDocsSearch,
  } = useFumadocsSearch({
    delayMs: 0,
    locale,
    type: 'fetch',
  });
  const docsSearchState = getCommandMenuSearchState({
    docsSearch,
    inputSearch: commandSearch,
    isQueryLoading: query.isLoading,
    minSearchLength: MIN_DOC_SEARCH_LENGTH,
  });

  React.useEffect(() => {
    onReady?.();
  }, [onReady]);

  const updateOpen = React.useCallback(
    (nextOpen: boolean) => {
      onOpenChange(nextOpen);

      if (nextOpen) {
        setSelectedCommandValue('');
        setSelectedAction(content.goToPage);
        setCopyLabel('');
        setCopyPayload('');
      } else {
        setRenderDelayedGroups(false);
        setCommandSearch('');
        setSelectedCommandValue('');
        setDocsSearch('');
        setCopyLabel('');
        setCopyPayload('');

        if (docsSearchTimeoutRef.current) {
          clearTimeout(docsSearchTimeoutRef.current);
          docsSearchTimeoutRef.current = undefined;
        }
      }
    },
    [content.goToPage, onOpenChange, setDocsSearch]
  );

  React.useLayoutEffect(() => {
    if (!open) {
      return undefined;
    }

    const frame = requestAnimationFrame(() => {
      const list = commandListRef.current;
      const firstValue = list
        ?.querySelector<HTMLElement>('[cmdk-item]:not([aria-disabled="true"])')
        ?.getAttribute('data-value');

      if (firstValue) {
        setSelectedCommandValue(firstValue);
      }

      if (list) {
        list.scrollTop = 0;
      }
    });

    return () => {
      cancelAnimationFrame(frame);
    };
  }, [
    commandSearch,
    docsSearchState.shouldShowSearchResults,
    open,
    query.data,
    renderDelayedGroups,
  ]);

  const setHighlightedCommand = React.useCallback<HighlightCommand>(
    (label, payload = '', display = payload) => {
      setSelectedAction(label);
      setCopyLabel(display);
      setCopyPayload(payload);
    },
    []
  );

  React.useEffect(() => {
    if (!open) {
      return undefined;
    }

    const frame = requestAnimationFrame(() => {
      setRenderDelayedGroups(true);
    });

    return () => {
      cancelAnimationFrame(frame);
    };
  }, [open]);

  const runCommand = React.useCallback(
    (command: () => unknown) => {
      updateOpen(false);
      command();

      return undefined;
    },
    [updateOpen]
  );
  const runCommandFromEffect = React.useEffectEvent(runCommand);

  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'c' && (e.metaKey || e.ctrlKey) && copyPayload) {
        e.preventDefault();
        runCommandFromEffect(() => {
          void copyToClipboardWithMeta(copyPayload, {
            name: 'copy_npm_command',
            properties: {
              command: copyPayload,
            },
          });
        });
      }
    };

    document.addEventListener('keydown', down);

    return () => {
      document.removeEventListener('keydown', down);
    };
  }, [copyPayload]);

  React.useEffect(
    () => () => {
      if (docsSearchTimeoutRef.current) {
        clearTimeout(docsSearchTimeoutRef.current);
      }
    },
    []
  );

  const commandFilter = React.useCallback(
    (value: string, searchValue: string, keywords?: string[]) => {
      const searchableValue = `${value} ${keywords?.join(' ') ?? ''}`;

      return searchableValue.toLowerCase().includes(searchValue.toLowerCase())
        ? 1
        : 0;
    },
    []
  );

  const handleSearchChange = React.useCallback(
    (value: string) => {
      const nextDocsSearch =
        value.trim().length >= MIN_DOC_SEARCH_LENGTH ? value : '';

      setCommandSearch(value);
      setSelectedCommandValue('');
      setSelectedAction(content.goToPage);
      setCopyLabel('');
      setCopyPayload('');

      if (docsSearchTimeoutRef.current) {
        clearTimeout(docsSearchTimeoutRef.current);
      }

      if (!nextDocsSearch) {
        docsSearchTimeoutRef.current = undefined;

        React.startTransition(() => {
          setDocsSearch('');
        });
        return;
      }

      docsSearchTimeoutRef.current = setTimeout(() => {
        React.startTransition(() => {
          setDocsSearch(nextDocsSearch);
        });
      }, DOC_SEARCH_DEBOUNCE_MS);
    },
    [content.goToPage, setDocsSearch]
  );

  return (
    <Dialog open={open} onOpenChange={updateOpen}>
      <DialogContent
        className="top-[15%]! max-w-[calc(100%-2rem)] translate-y-0! overflow-hidden rounded-xl border-none bg-clip-padding p-2 pb-11 shadow-2xl ring-4 ring-neutral-200/80 !duration-0 data-[state=closed]:!animate-none data-[state=open]:!animate-none sm:max-w-lg dark:bg-neutral-900 dark:ring-neutral-800 [&>button]:hidden"
        overlayClassName="data-[state=closed]:!animate-none data-[state=open]:!animate-none"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{content.search}</DialogTitle>
          <DialogDescription>{content.searchDescription}</DialogDescription>
        </DialogHeader>
        <Command
          className="rounded-none bg-transparent **:data-[slot=command-input]:h-9! **:data-[slot=command-input]:py-0 **:data-[slot=command-input-wrapper]:mb-0 **:data-[slot=command-input-wrapper]:h-9! **:data-[slot=command-input-wrapper]:rounded-md **:data-[slot=command-input-wrapper]:border **:data-[slot=command-input-wrapper]:border-input **:data-[slot=command-input-wrapper]:bg-input/50 [&_[cmdk-item]_svg]:size-5"
          filter={commandFilter}
          value={selectedCommandValue}
          onValueChange={setSelectedCommandValue}
        >
          <div className="relative">
            <CommandInput
              onValueChange={handleSearchChange}
              placeholder={content.searchDocumentation}
            />
            {docsSearchState.isPending && (
              <div className="pointer-events-none absolute top-1/2 right-3 flex -translate-y-1/2 items-center justify-center">
                <Spinner />
              </div>
            )}
          </div>
          <CommandEmpty className="py-12 text-center text-sm text-muted-foreground">
            {docsSearchState.isPending ? content.searching : content.noResults}
          </CommandEmpty>
          <CommandList
            ref={commandListRef}
            className="no-scrollbar min-h-80 scroll-pt-2 scroll-pb-1.5"
          >
            <CommandGroup
              heading={content.pages}
              className={commandMenuGroupClassName}
            >
              {navItems
                .filter((navItem) => navItem.href)
                .map((navItem) => {
                  const isAccountNavItem = navItem.href === '/account';
                  const title = isAccountNavItem
                    ? getAccountNavLabel(locale, authenticated)
                    : getNavTitle(navItem, locale);

                  return (
                    <CommandMenuItem
                      key={getCommandMenuItemKey(navItem)}
                      onHighlight={() => {
                        setHighlightedCommand(content.goToPage);
                      }}
                      onSelect={() => {
                        runCommand(() => {
                          navigateToHref(
                            (href) => router.push(href),
                            hrefWithLocale(
                              navItem.href ??
                                failInvariant('Expected value to be defined'),
                              locale
                            )
                          );
                        });
                      }}
                      keywords={[
                        'nav',
                        'navigation',
                        title ?? '',
                        navItem.title ?? '',
                        navItem.titleCn ?? '',
                      ]}
                      value={`Page ${title ?? ''} ${navItem.title ?? ''} ${navItem.titleCn ?? ''} ${
                        navItem.href ?? ''
                      }`}
                    >
                      <ArrowRight />
                      {title}
                    </CommandMenuItem>
                  );
                })}
            </CommandGroup>

            {renderDelayedGroups ? (
              <>
                {sidebarNav.map((group) =>
                  group.title === 'API' ? null : (
                    <CommandMenuGroup
                      key={`${group.title}:sidebar`}
                      content={content}
                      isPlateDocsHref={isPlateDocsHref}
                      locale={locale}
                      onHighlight={setHighlightedCommand}
                      runCommand={runCommand}
                      {...group}
                    />
                  )
                )}

                <CommandGroup
                  heading={content.theme}
                  className={commandMenuGroupClassName}
                >
                  <CommandMenuItem
                    onHighlight={() => {
                      setHighlightedCommand(content.runCommand);
                    }}
                    onSelect={() => {
                      runCommand(() => setTheme('light'));
                    }}
                  >
                    <SunMedium />
                    {content.light}
                  </CommandMenuItem>
                  <CommandMenuItem
                    onHighlight={() => {
                      setHighlightedCommand(content.runCommand);
                    }}
                    onSelect={() => {
                      runCommand(() => setTheme('dark'));
                    }}
                  >
                    <Moon />
                    {content.dark}
                  </CommandMenuItem>
                  <CommandMenuItem
                    onHighlight={() => {
                      setHighlightedCommand(content.runCommand);
                    }}
                    onSelect={() => {
                      runCommand(() => setTheme('system'));
                    }}
                  >
                    <Laptop />
                    {content.system}
                  </CommandMenuItem>
                </CommandGroup>

                {sidebarNav.map((group) =>
                  group.title !== 'API' ? null : (
                    <CommandMenuGroup
                      key={group.title}
                      content={content}
                      isPlateDocsHref={isPlateDocsHref}
                      locale={locale}
                      onHighlight={setHighlightedCommand}
                      runCommand={runCommand}
                      {...group}
                    />
                  )
                )}
              </>
            ) : null}

            <SearchResults
              content={content}
              isPlateDocsHref={isPlateDocsHref}
              locale={locale}
              query={query}
              search={docsSearch}
              showResults={docsSearchState.shouldShowSearchResults}
              onHighlight={setHighlightedCommand}
              setOpen={updateOpen}
            />
          </CommandList>
        </Command>
        <div className="absolute inset-x-0 bottom-0 z-20 flex h-10 items-center gap-2 rounded-b-xl border-t border-t-neutral-100 bg-neutral-50 px-4 text-xs font-medium text-muted-foreground dark:border-t-neutral-700 dark:bg-neutral-800">
          <CommandMenuKbd>
            <CornerDownLeft />
          </CommandMenuKbd>
          {selectedAction}
          {copyPayload ? (
            <>
              <div className="h-4 w-px bg-border" />
              <CommandMenuKbd>⌘</CommandMenuKbd>
              <CommandMenuKbd>C</CommandMenuKbd>
              <span className="truncate font-mono">{copyLabel}</span>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
