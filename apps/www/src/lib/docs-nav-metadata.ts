import type { SidebarNavItem } from '@/types/nav';

import docsMeta from '../../../../content/docs/meta.json';

const CN_DOCS_PREFIX_REGEX = /^\/cn(?=\/docs)/;
const SEPARATOR_REGEX = /^---(.+)---$/;
const LINK_REGEX = /^\[([^\]]+)\]\(([^)]+)\)$/;

export type DocsCategory = 'api' | 'component' | 'example' | 'guide' | 'plugin';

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

const DOC_SECTIONS: SidebarNavItem[] = [
  {
    items: [
      { href: '/docs', title: 'Docs', titleCn: '文档', value: 'guide' },
      {
        href: '/docs/plugins',
        title: 'Plugins',
        titleCn: '插件',
        value: 'plugin',
      },
      {
        href: '/docs/components',
        title: 'Components',
        titleCn: '组件',
        value: 'component',
      },
      {
        href: '/docs/api',
        title: 'API Reference',
        titleCn: 'API 参考',
        value: 'api',
      },
    ],
  },
];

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
      {
        description: 'Stream Markdown chunks into a live Plate document.',
        href: '/docs/examples/markdown-streaming',
        title: 'Markdown Streaming',
        titleCn: 'Markdown 流式渲染',
      },
    ],
    title: 'Examples',
    titleCn: '示例',
  },
];

const SECTION_CATEGORY_BY_TITLE: Record<string, DocsCategory> = {
  AI: 'plugin',
  API: 'api',
  Blocks: 'plugin',
  'Building Plugins': 'guide',
  'Collaboration & Review': 'plugin',
  Components: 'component',
  'Core Concepts': 'guide',
  'Document API': 'api',
  'Editor Behavior': 'plugin',
  Engine: 'api',
  'For Coding Agents': 'guide',
  'Get Started': 'guide',
  Guides: 'guide',
  Inline: 'plugin',
  'Marks & Styles': 'plugin',
  'Node Components': 'component',
  Overview: 'guide',
  Plugins: 'plugin',
  'Pro & Business': 'guide',
  Serializing: 'plugin',
  'Testing & Debugging': 'guide',
  'Visual & Canvas': 'plugin',
};

const docsOverlay = (docsMeta as { _plate?: DocsMetaOverlay })._plate ?? {};
const rawPages = (docsMeta as { pages?: string[] }).pages ?? [];

export function normalizeDocsHref(href: string) {
  return href.replace(CN_DOCS_PREFIX_REGEX, '');
}

export function getDocsNavMeta(href: string) {
  return docsOverlay.items?.[normalizeDocsHref(href)];
}

export function getDocsSectionTitleCn(title: string) {
  return docsOverlay.sections?.[title];
}

export function getDocSections() {
  return DOC_SECTIONS;
}

export function getSidebarSectionCategory(
  title: string | undefined
): DocsCategory | undefined {
  return title ? SECTION_CATEGORY_BY_TITLE[title] : undefined;
}

const FOLDED_PARENT_HREFS = new Set(['/docs/installation']);

export function foldNestedNavItems(items: SidebarNavItem[]): SidebarNavItem[] {
  const folded: SidebarNavItem[] = [];
  let activeParent: SidebarNavItem | undefined;

  for (const item of items) {
    const href = item.href ? normalizeDocsHref(item.href) : undefined;

    if (
      activeParent?.href &&
      href?.startsWith(`${normalizeDocsHref(activeParent.href)}/`)
    ) {
      activeParent.items = [...(activeParent.items ?? []), item];
      continue;
    }

    if (href && FOLDED_PARENT_HREFS.has(href)) {
      activeParent = { ...item, items: item.items ? [...item.items] : [] };
      folded.push(activeParent);
      continue;
    }

    activeParent = undefined;
    folded.push(item);
  }

  return folded;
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

export function getLocalizedNavTitle(
  item: Pick<SidebarNavItem, 'title' | 'titleCn'>,
  locale: string
) {
  return locale === 'cn' && item.titleCn ? item.titleCn : item.title;
}

function isDocsCategory(value: string): value is DocsCategory {
  return (
    value === 'api' ||
    value === 'component' ||
    value === 'example' ||
    value === 'guide' ||
    value === 'plugin'
  );
}

function navGroupsHaveHref(items: SidebarNavItem[], href: string): boolean {
  for (const item of items) {
    if (item.href && normalizeDocsHref(item.href) === href) return true;
    if (item.items && navGroupsHaveHref(item.items, href)) return true;
  }

  return false;
}

const pluginHrefs = getDocsCategoryGroups('plugin').flatMap((section) =>
  (section.items ?? [])
    .map((item) => (item.href ? normalizeDocsHref(item.href) : null))
    .filter((href): href is string => href !== null)
);

export function getDocsPluginHrefs(): string[] {
  return pluginHrefs;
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
