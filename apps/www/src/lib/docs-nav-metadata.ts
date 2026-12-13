import type { SidebarNavItem } from '@/types/nav';

import docsMeta from '../../../../content/docs/meta.json';
import {
  type DocsCategory,
  foldNestedNavItems,
  getLocalizedNavTitle,
  getSidebarSectionCategory,
  isDocsCategory,
  normalizeDocsHref,
} from './docs-nav-helpers';

export {
  type DocsCategory,
  foldNestedNavItems,
  getLocalizedNavTitle,
  getSidebarSectionCategory,
  normalizeDocsHref,
};

const SEPARATOR_REGEX = /^---(.+)---$/;
const LINK_REGEX = /^\[([^\]]+)\]\(([^)]+)\)$/;

type DocsMetaOverlayItem = {
  description?: string;
  experimental?: true;
  keywords?: string[];
  label?: string | string[];
  title?: string;
  titleCn?: string;
};

type DocsMetaOverlay = {
  items?: Record<string, DocsMetaOverlayItem>;
  sections?: Record<string, string>;
};

const EXAMPLE_FALLBACK_GROUPS: SidebarNavItem[] = [
  {
    items: [
      {
        description: 'Render Plate documents to static HTML.',
        href: '/docs/examples/html-export',
        title: 'HTML Export',
        titleCn: 'HTML 导出',
      },
      {
        description: 'Create and transform Plate documents in Node.js.',
        href: '/docs/examples/server-side',
        title: 'Server-Side',
        titleCn: '服务端',
      },
    ],
    title: 'Examples',
    titleCn: '示例',
  },
];

const docsOverlay = (docsMeta as { _plate?: DocsMetaOverlay })._plate ?? {};
const rawPages = (docsMeta as { pages?: string[] }).pages ?? [];

export function getDocsNavMeta(href: string) {
  return docsOverlay.items?.[normalizeDocsHref(href)];
}

export function getDocsSectionTitleCn(title: string) {
  return docsOverlay.sections?.[title];
}

function parseMetaPagesToSections(): SidebarNavItem[] {
  const sections: SidebarNavItem[] = [];
  let current: SidebarNavItem | undefined;

  for (const entry of rawPages) {
    const sep = SEPARATOR_REGEX.exec(entry);
    if (sep) {
      const title = sep[1].trim();
      current = {
        items: [],
        title,
        titleCn: getDocsSectionTitleCn(title),
      };
      sections.push(current);
      continue;
    }

    const link = LINK_REGEX.exec(entry);
    if (!link) continue;

    const [, rawTitle, rawHref] = link;
    const href = normalizeDocsHref(rawHref);
    const overlay = getDocsNavMeta(href);

    if (!current) {
      current = {
        items: [],
        title: 'Overview',
        titleCn: getDocsSectionTitleCn('Overview'),
      };
      sections.push(current);
    }

    current.items?.push({
      description: overlay?.description,
      experimental: overlay?.experimental,
      href,
      keywords: overlay?.keywords,
      label: overlay?.label,
      title: rawTitle,
      titleCn: overlay?.titleCn,
    });
  }

  return sections
    .filter((section) => section.items && section.items.length > 0)
    .map((section) => ({
      ...section,
      items: foldNestedNavItems(section.items ?? []),
    }));
}

const parsedSections = parseMetaPagesToSections();

export function getDocsCategoryGroups(category: string): SidebarNavItem[] {
  if (!isDocsCategory(category)) return [];
  if (category === 'example') return EXAMPLE_FALLBACK_GROUPS;

  return parsedSections.filter(
    (section) => getSidebarSectionCategory(section.title) === category
  );
}

function navGroupsHaveHref(items: SidebarNavItem[], href: string): boolean {
  for (const item of items) {
    if (item.href && normalizeDocsHref(item.href) === href) return true;
    if (item.items && navGroupsHaveHref(item.items, href)) return true;
  }

  return false;
}

export function slugToCategory(slug?: string[]): DocsCategory {
  const name = slug?.[0];
  const path = normalizeDocsHref(`/docs/${slug?.join('/') || ''}`);

  if (name === 'examples') return 'example';
  if (name === 'components') return 'component';
  if (name === 'plugins') return 'plugin';
  if (name === 'api') return 'api';
  if (navGroupsHaveHref(getDocsCategoryGroups('plugin'), path)) {
    return 'plugin';
  }

  return 'guide';
}
