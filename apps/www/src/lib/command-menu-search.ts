import type { SortedResult } from 'fumadocs-core/search';

import {
  type DocsCategory,
  getLocalizedNavTitle,
  getSidebarSectionCategory,
  normalizeDocsHref,
} from '@/lib/docs-nav-helpers';
import {
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import {
  getSearchResultGroup,
  getSearchResultKey,
  type SearchResult,
  searchResultGroupOrder,
} from '@/lib/search-result-groups';
import type { NavItemWithChildren, SidebarNavItem } from '@/types/nav';

const WHITESPACE_REGEX = /\s+/;

const REGISTRY_NAME_ALIASES: Record<string, string> = {
  'collaboration-example': 'collaboration-demo',
  'preview-markdown': 'preview-markdown-demo',
  'slash-command': 'slash',
  'text-align': 'align',
};

const LANE_LABELS: Record<'cn' | 'en', Record<DocsCategory, string>> = {
  cn: { api: 'API', example: '示例', guide: '文档', plugin: '插件' },
  en: { api: 'API', example: 'Examples', guide: 'Docs', plugin: 'Plugins' },
};

export type CommandDocItem = {
  cue?: string;
  href: string;
  key: string;
  keywords: string[];
  title: string;
  value: string;
};

export type CommandDocGroup = {
  heading: string;
  isApi: boolean;
  items: CommandDocItem[];
  key: string;
};

export function getCommandMenuSearchState({
  docsSearch,
  inputSearch,
  isQueryLoading,
  minSearchLength,
}: {
  docsSearch: string;
  inputSearch: string;
  isQueryLoading: boolean;
  minSearchLength: number;
}) {
  const docsSearchValue = docsSearch.trim();
  const inputSearchValue = inputSearch.trim();
  const isDocsSearchActive = docsSearchValue.length >= minSearchLength;
  const isInputSearchActive = inputSearchValue.length >= minSearchLength;
  const isPending =
    isInputSearchActive &&
    (inputSearchValue !== docsSearchValue || isQueryLoading);

  return {
    isDocsSearchActive,
    isInputSearchActive,
    isPending,
    shouldShowSearchResults: isDocsSearchActive && !isPending,
  };
}

function formatSectionHeading(group: SidebarNavItem, locale: 'cn' | 'en') {
  const title = getLocalizedNavTitle(group, locale) ?? '';
  const category = getSidebarSectionCategory(group.title);

  if (!category) return title;

  const lane = LANE_LABELS[locale][category];

  return !title || title.toLowerCase() === lane.toLowerCase()
    ? title || lane
    : `${lane} / ${title}`;
}

function flattenNavItems(
  items: NavItemWithChildren[],
  heading: string,
  locale: 'cn' | 'en',
  parentTitle = ''
): CommandDocItem[] {
  const flattened: CommandDocItem[] = [];

  for (const item of items) {
    const title = getLocalizedNavTitle(item, locale) ?? '';
    const labels = Array.isArray(item.label)
      ? item.label
      : item.label
        ? [item.label]
        : [];

    if (item.href) {
      flattened.push({
        cue: parentTitle && parentTitle !== heading ? parentTitle : undefined,
        href: item.href,
        key: `${item.href}:${title}`,
        keywords: [
          ...(item.keywords ?? []),
          ...labels,
          heading,
          parentTitle,
          item.titleCn ?? '',
        ].filter(Boolean),
        title,
        value: `${heading} ${parentTitle} ${title} ${item.titleCn ?? ''} ${item.href}`,
      });
    }

    if (item.items?.length) {
      flattened.push(
        ...flattenNavItems(item.items, heading, locale, title || parentTitle)
      );
    }
  }

  return flattened;
}

export function buildCommandDocGroups(
  sidebarNav: SidebarNavItem[],
  locale: 'cn' | 'en'
): CommandDocGroup[] {
  return sidebarNav
    .filter((group) => Boolean(group.items?.length))
    .map((group) => {
      const heading = formatSectionHeading(group, locale);

      return {
        heading,
        isApi: group.title === 'API',
        items: flattenNavItems(group.items ?? [], heading, locale),
        key: `${group.title ?? heading}:sidebar`,
      };
    });
}

export function getCommandCopyInfo(
  href: string | undefined,
  isPlateDocsHref: (href: string) => boolean,
  registrySet: ReadonlySet<string>
) {
  if (!href || !isPlateDocsHref(href) || registrySet.size === 0) {
    return undefined;
  }

  const slug = normalizeDocsHref(href.split('#')[0].split('?')[0])
    .split('/')
    .findLast(Boolean);

  if (!slug) return undefined;

  const registryName = [
    REGISTRY_NAME_ALIASES[slug],
    `${slug}-kit`,
    `${slug}-demo`,
    `${slug}-node`,
    slug,
  ].find((name): name is string => Boolean(name) && registrySet.has(name));

  return registryName
    ? {
        copyLabel: getRegistryInstallCommand(registryName),
        copyPayload: getRegistryClipboardInstallCommand(registryName),
      }
    : undefined;
}

export type GroupedSearchResultItem = SearchResult & {
  parentTitle?: string;
};

export function groupCommandSearchResults(
  data: SortedResult[] | 'empty' | undefined,
  pageTitleByHref?: ReadonlyMap<string, string>
) {
  if (!data || !Array.isArray(data)) return [];

  const titleByPageUrl = new Map<string, string>(pageTitleByHref);

  for (const item of data as SearchResult[]) {
    if (item.type === 'page') {
      const pageUrl = normalizeDocsHref(item.url.split('#')[0]);
      titleByPageUrl.set(pageUrl, item.content.replace(/<[^>]+>/g, '').trim());
    }
  }

  const seen = new Set<string>();
  const uniqueResults: GroupedSearchResultItem[] = [];

  for (const item of data as SearchResult[]) {
    const plain = item.content.replace(/<[^>]+>/g, '').trim();

    if (item.type === 'text' && plain.split(WHITESPACE_REGEX).length <= 1) {
      continue;
    }

    const pageUrl = normalizeDocsHref(item.url.split('#')[0]);
    const key = getSearchResultKey(item);
    const dedupeKey = `${pageUrl}:${plain.toLowerCase()}`;

    if (seen.has(key) || seen.has(dedupeKey)) continue;

    seen.add(key);
    seen.add(dedupeKey);

    const parentTitle =
      item.type === 'page'
        ? item.breadcrumbs?.join(' / ')
        : (titleByPageUrl.get(pageUrl) ?? item.breadcrumbs?.[0]);

    uniqueResults.push({ ...item, parentTitle });
  }

  return searchResultGroupOrder
    .map((group) => ({
      group,
      items: uniqueResults.filter(
        (item) => getSearchResultGroup(item) === group
      ),
    }))
    .filter(({ items }) => items.length > 0);
}
