'use client';

import { useCommandState } from 'cmdk';
import { createMarkdownRenderer } from 'fumadocs-core/content/md';
import {
  ArrowRight,
  Circle,
  Copy,
  CornerDownLeft,
  FileText,
  Laptop,
  LayoutGrid,
  Moon,
  SunMedium,
} from 'lucide-react';
import * as React from 'react';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';

import { CommandGroup, CommandItem } from '@/components/ui/command';
import { getAccountNavLabel } from '@/lib/account-session';
import type {
  CommandDocGroup,
  CommandDocItem,
  groupCommandSearchResults,
} from '@/lib/command-menu-search';
import { getLocalizedNavTitle } from '@/lib/docs-nav-helpers';
import {
  getSearchResultKey,
  type SearchResult,
  type SearchResultGroup,
} from '@/lib/search-result-groups';
import { cn } from '@/lib/utils';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import type { MainNavItem } from '@/types/nav';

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
  'group/item h-11 rounded-md px-3! font-medium data-[selected=true]:bg-muted data-[selected=true]:text-foreground sm:h-9';

const ITEM_CUE_CLASSNAME =
  'ml-auto shrink-0 truncate pl-2 text-xs font-normal text-muted-foreground group-data-[selected=true]/item:text-foreground/75';

export const THEME_ITEMS = [
  { icon: SunMedium, id: 'light' },
  { icon: Moon, id: 'dark' },
  { icon: Laptop, id: 'system' },
] as const;

export const commandMenuI18n = {
  cn: {
    apiReference: 'API 参考',
    blocks: '区块与演示',
    close: '关闭',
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
    blocks: 'Blocks & Demos',
    close: 'Close',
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

type CommandMenuLocale = keyof typeof commandMenuI18n;

export type CommandMeta = {
  actionLabel: string;
  copyLabel?: string;
  copyPayload?: string;
};

export const normalizeValueKey = (value: string) => value.trim().toLowerCase();

export const getCopyPageValue = (locale: CommandMenuLocale) =>
  `action copy current page markdown ${commandMenuI18n[locale].copyCurrentPage}`;

export const getSearchItemValue = (
  item: SearchResult,
  {
    docsSearch,
    group,
    locale,
  }: {
    docsSearch: string;
    group: SearchResultGroup;
    locale: CommandMenuLocale;
  }
) =>
  `${item.content} ${item.type} ${commandMenuI18n[locale][group]} ${docsSearch}`;

export function CurrentPageGroup({
  locale,
  onCopy,
}: {
  locale: CommandMenuLocale;
  onCopy: () => void;
}) {
  const content = commandMenuI18n[locale];

  return (
    <CommandGroup heading={content.currentPage} className={GROUP_CLASSNAME}>
      <CommandItem
        className={ITEM_CLASSNAME}
        keywords={['copy', 'markdown', 'md', 'llm', 'page']}
        value={getCopyPageValue(locale)}
        onSelect={onCopy}
      >
        <Copy />
        <span>{content.copyCurrentPage}</span>
      </CommandItem>
    </CommandGroup>
  );
}

export function PagesGroup({
  authenticated,
  locale,
  navItems,
  onNavigate,
}: {
  authenticated: boolean;
  locale: CommandMenuLocale;
  navItems: MainNavItem[];
  onNavigate: (href: string) => void;
}) {
  return (
    <CommandGroup
      heading={commandMenuI18n[locale].pages}
      className={GROUP_CLASSNAME}
    >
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
              onSelect={() => onNavigate(item.href)}
            >
              <ArrowRight />
              <span>{title}</span>
            </CommandItem>
          );
        })}
    </CommandGroup>
  );
}

export function DocGroups({
  groups,
  onNavigate,
}: {
  groups: CommandDocGroup[];
  onNavigate: (href: string) => void;
}) {
  return groups.map((group) => (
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
          onSelect={() => onNavigate(item.href)}
        >
          <Circle className="mx-px size-3.5!" />
          <span className="truncate">{item.title}</span>
          {item.cue ? (
            <span className={ITEM_CUE_CLASSNAME}>{item.cue}</span>
          ) : null}
        </CommandItem>
      ))}
    </CommandGroup>
  ));
}

export function BlocksGroup({
  items,
  locale,
  onNavigate,
}: {
  items: CommandDocItem[];
  locale: CommandMenuLocale;
  onNavigate: (href: string) => void;
}) {
  return (
    <CommandGroup
      heading={commandMenuI18n[locale].blocks}
      className={GROUP_CLASSNAME}
    >
      {items.map((item) => (
        <CommandItem
          key={item.key}
          className={ITEM_CLASSNAME}
          keywords={item.keywords}
          value={item.value}
          onSelect={() => onNavigate(item.href)}
        >
          <LayoutGrid className="mx-px size-3.5!" />
          <span className="truncate">{item.title}</span>
          {item.cue ? (
            <span className={ITEM_CUE_CLASSNAME}>{item.cue}</span>
          ) : null}
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

export function ThemeGroup({
  locale,
  onSelect,
}: {
  locale: CommandMenuLocale;
  onSelect: (theme: (typeof THEME_ITEMS)[number]['id']) => void;
}) {
  const content = commandMenuI18n[locale];

  return (
    <CommandGroup heading={content.theme} className={GROUP_CLASSNAME}>
      {THEME_ITEMS.map(({ icon: Icon, id }) => (
        <CommandItem
          key={id}
          className={ITEM_CLASSNAME}
          value={content[id]}
          onSelect={() => onSelect(id)}
        >
          <Icon />
          <span>{content[id]}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

export function SearchResultGroups({
  docsSearch,
  groups,
  locale,
  onSelect,
}: {
  docsSearch: string;
  groups: ReturnType<typeof groupCommandSearchResults>;
  locale: CommandMenuLocale;
  onSelect: (url: string) => void;
}) {
  return groups.map(({ group, items }) => (
    <CommandGroup
      key={group}
      heading={commandMenuI18n[locale][group]}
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
          value={getSearchItemValue(item, { docsSearch, group, locale })}
          onSelect={() => onSelect(item.url)}
        >
          <FileText className="mx-px size-3.5!" />
          <div className="min-w-0 flex-1 truncate font-sans text-sm text-foreground/90 [&_code]:font-mono [&_code]:text-[0.8125rem] [&_code]:font-normal [&_mark]:bg-transparent [&_mark]:font-medium [&_mark]:text-foreground [&_mark]:underline [&_p]:inline">
            <searchMarkdown.Markdown>{item.content}</searchMarkdown.Markdown>
          </div>
          {item.parentTitle && item.parentTitle !== item.content ? (
            <span className={cn(ITEM_CUE_CLASSNAME, 'max-w-[36%]')}>
              {item.parentTitle}
            </span>
          ) : null}
        </CommandItem>
      ))}
    </CommandGroup>
  ));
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

export function CommandMenuFooter({
  locale,
  metaByValue,
  onCopyCommand,
}: {
  locale: CommandMenuLocale;
  metaByValue: ReadonlyMap<string, CommandMeta>;
  onCopyCommand: (command: string) => void;
}) {
  // Controlling `value` on Command makes cmdk scroll to the row selected before
  // this one, so the selection is read from its store instead. The store holds
  // `undefined` while nothing matches, whatever its type says.
  const selectedValue = useCommandState((state) => state.value || '');
  const content = commandMenuI18n[locale];
  const meta: CommandMeta = metaByValue.get(
    normalizeValueKey(selectedValue)
  ) ?? { actionLabel: content.goToPage };
  const copyFromEffect = React.useEffectEvent(onCopyCommand);

  React.useEffect(() => {
    const payload = meta.copyPayload;
    if (!payload) return undefined;

    const down = (event: KeyboardEvent) => {
      if (event.key === 'c' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        copyFromEffect(payload);
      }
    };

    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, [meta.copyPayload]);

  return (
    <div
      className="hidden h-10 shrink-0 items-center gap-2 border-t bg-muted/50 px-5 text-xs font-medium text-muted-foreground sm:flex"
      data-slot="command-footer"
    >
      {selectedValue ? (
        <>
          <CommandMenuKbd>
            <CornerDownLeft />
          </CommandMenuKbd>
          <span className="shrink-0">{meta.actionLabel}</span>
        </>
      ) : null}
      {meta.copyLabel ? (
        <>
          <div className="h-4 w-px shrink-0 bg-border" />
          <CommandMenuKbd>⌘</CommandMenuKbd>
          <CommandMenuKbd>C</CommandMenuKbd>
          <MiddleTruncate className="font-mono">
            {meta.copyLabel}
          </MiddleTruncate>
        </>
      ) : null}
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
        <CommandMenuKbd>Esc</CommandMenuKbd>
        {content.close}
      </span>
    </div>
  );
}
