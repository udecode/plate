import type {
  Folder as PageTreeFolder,
  Item as PageTreeItem,
  Node as PageTreeNode,
} from 'fumadocs-core/page-tree';
import type React from 'react';

import {
  type DocsCategory,
  foldNestedNavItems,
  getDocsCategoryGroups,
  getDocsNavMeta,
  getDocsSectionTitleCn,
  getSidebarSectionCategory,
  normalizeDocsHref,
} from '@/lib/docs-nav-metadata';
import type { DocsSidebar } from '@/lib/docs-sidebar';
import { getRegistryMetadata } from '@/lib/registry-metadata';
import { source } from '@/lib/source';
import { hrefWithLocale } from '@/lib/withLocale';
import type { SidebarNavItem } from '@/types/nav';

const COMPONENT_DESCRIPTIONS = new Map<string, string>([
  ...getRegistryMetadata()
    .items.filter((item) => Boolean(item.description))
    .map((item): [string, string] => [
      `/docs/components/${item.name}`,
      item.description ?? '',
    ]),
  [
    '/docs/components/toolbar-buttons',
    'Install individual Plate UI toolbar buttons for fixed and floating toolbars.',
  ],
]);

function nodeNameToString(name: React.ReactNode) {
  if (typeof name === 'string') return name;
  if (typeof name === 'number') return String(name);

  return undefined;
}

// Fumadocs prefixes the locale to every page URL in the cn tree but keeps
// meta.json link URLs as written.
function itemHref(item: PageTreeItem) {
  return normalizeDocsHref(item.url);
}

function withDocsOverlay(item: SidebarNavItem): SidebarNavItem {
  if (!item.href) return item;

  const overlay = getDocsNavMeta(item.href);

  return {
    ...item,
    description: item.description ?? overlay?.description,
    experimental: item.experimental ?? overlay?.experimental,
    keywords: item.keywords ?? overlay?.keywords,
    label: item.label ?? overlay?.label,
    titleCn: item.titleCn ?? overlay?.titleCn,
  };
}

function getNestedRoots(nodes: PageTreeNode[]): PageTreeFolder[] {
  return nodes.flatMap((node) => {
    if (node.type !== 'folder') return [];

    const roots = getNestedRoots(node.children);

    return node.root ? [node, ...roots] : roots;
  });
}

function getRootHref(folder: PageTreeFolder) {
  const href = folder.index && itemHref(folder.index);

  if (!href || href === '/docs') {
    throw new Error(
      `Docs root "${nodeNameToString(folder.name) ?? folder.$id}" needs a "pagesIndex" page below /docs in its meta.json.`
    );
  }

  return href;
}

function pageTreeNodeToNavItem(node: PageTreeNode): SidebarNavItem | null {
  if (node.type === 'separator') return null;

  if (node.type === 'folder' && node.root) {
    const href = getRootHref(node);
    const overlay = getDocsNavMeta(href);

    return withDocsOverlay({
      description: nodeNameToString(node.description),
      href,
      opensRoot: true,
      title: overlay?.title ?? nodeNameToString(node.name),
    });
  }

  if (node.type === 'page') {
    return withDocsOverlay({
      description: nodeNameToString(node.description),
      external: node.external,
      href: itemHref(node),
      title: nodeNameToString(node.name),
    });
  }

  return withDocsOverlay({
    description: nodeNameToString(node.description),
    href: node.index && itemHref(node.index),
    items: node.children
      .map((child) => pageTreeNodeToNavItem(child))
      .filter((item): item is SidebarNavItem => item !== null),
    title: nodeNameToString(node.name),
  });
}

function toSidebarSections(nodes: PageTreeNode[]) {
  const sections: SidebarNavItem[] = [];
  let currentSection: SidebarNavItem | undefined;

  const ensureSection = (title = 'Docs') => {
    if (currentSection) return currentSection;

    currentSection = {
      items: [],
      title,
      titleCn: getDocsSectionTitleCn(title),
    };
    sections.push(currentSection);

    return currentSection;
  };

  for (const node of nodes) {
    if (node.type === 'separator') {
      const title = nodeNameToString(node.name) || 'Docs';

      currentSection = {
        items: [],
        title,
        titleCn: getDocsSectionTitleCn(title),
      };
      sections.push(currentSection);
      continue;
    }

    const item = pageTreeNodeToNavItem(node);

    if (item) {
      ensureSection().items?.push(item);
    }
  }

  return sections
    .filter((section) => section.items?.length)
    .map((section, index) => {
      const normalized =
        index === 0 && section.title === 'Get Started'
          ? { ...section, title: 'Overview', titleCn: '概览' }
          : section;

      return {
        ...normalized,
        items: foldNestedNavItems(normalized.items ?? []),
      };
    });
}

const copyableRegistryNames = getRegistryMetadata()
  .items.filter((item) => item.meta?.registry !== false && !item.meta?.isPro)
  .map((item) => item.name);

const docsSidebarCache = new WeakMap<object, DocsSidebar>();

export function getDocsSidebar(locale = 'en'): DocsSidebar {
  const tree = source.getPageTree(locale);
  const cached = docsSidebarCache.get(tree);
  if (cached) return cached;

  const nested = getNestedRoots(tree.children).map((folder) => ({
    href: getRootHref(folder),
    sections: toSidebarSections(folder.children),
    title: nodeNameToString(folder.name) ?? 'Docs',
  }));

  const sidebar: DocsSidebar = {
    main: {
      href: '/docs',
      sections: toSidebarSections(tree.children),
      title: 'Plate',
    },
    nested,
    registryNames: copyableRegistryNames,
  };
  docsSidebarCache.set(tree, sidebar);
  return sidebar;
}

function stripNavItemMetadata(item: SidebarNavItem): SidebarNavItem {
  const { description: _d, keywords: _k, items, ...rest } = item;

  return items ? { ...rest, items: items.map(stripNavItemMetadata) } : rest;
}

export function getDocsNavSidebar(locale = 'en'): DocsSidebar {
  const sidebar = getDocsSidebar(locale);

  return {
    main: {
      ...sidebar.main,
      sections: sidebar.main.sections.map(stripNavItemMetadata),
    },
    nested: sidebar.nested.map((root) => ({
      ...root,
      sections: root.sections.map(stripNavItemMetadata),
    })),
  };
}

export function resolveDocsDescription(href: string, locale = 'en') {
  const normalized = normalizeDocsHref(href);
  const slug =
    normalized === '/docs'
      ? []
      : normalized.replace(/^\/docs\//, '').split('/');
  const page =
    locale === 'cn'
      ? (source.getPage(slug, 'cn') ?? source.getPage(slug, 'en'))
      : source.getPage(slug, 'en');

  return (
    page?.data.description ??
    getDocsNavMeta(normalized)?.description ??
    COMPONENT_DESCRIPTIONS.get(normalized)
  );
}

function enrichNavItemsWithDescriptions(
  items: SidebarNavItem[],
  locale: string
): SidebarNavItem[] {
  return items.map((item) => ({
    ...item,
    description:
      item.description ??
      (item.href ? resolveDocsDescription(item.href, locale) : undefined),
    ...(item.items
      ? { items: enrichNavItemsWithDescriptions(item.items, locale) }
      : {}),
  }));
}

export function getDocsCategoryGroupsWithDescriptions(
  category: DocsCategory,
  locale = 'en'
): SidebarNavItem[] {
  return enrichNavItemsWithDescriptions(
    getDocsCategoryGroups(category),
    locale
  );
}

export function getDocsRootLinks(category: DocsCategory, locale = 'en') {
  const tree = source.getPageTree(locale);

  return toSidebarSections(tree.children).flatMap((section) =>
    getSidebarSectionCategory(section.title) === category
      ? (section.items?.filter((item) => item.opensRoot) ?? [])
      : []
  );
}

function toPagerItem(item: PageTreeItem | undefined, locale: string) {
  if (!item) return null;

  const href = itemHref(item);
  const overlay = getDocsNavMeta(href);

  return {
    href: hrefWithLocale(href, locale),
    title: overlay?.title ?? nodeNameToString(item.name),
    titleCn: overlay?.titleCn,
  };
}

type PagerNeighbours = {
  next: ReturnType<typeof toPagerItem>;
  previous: ReturnType<typeof toPagerItem>;
};

const docsPagerIndexCache = new WeakMap<
  object,
  Map<string, Map<string, PagerNeighbours>>
>();

function getPagerIndex(
  tree: ReturnType<typeof source.getPageTree>,
  locale: string
) {
  let byLocale = docsPagerIndexCache.get(tree);
  if (!byLocale) {
    byLocale = new Map();
    docsPagerIndexCache.set(tree, byLocale);
  }

  let indexMap = byLocale.get(locale);
  if (indexMap) return indexMap;

  indexMap = new Map();
  // Fumadocs' findNeighbour flattens nested root folders into the main
  // root's page list, so /docs/api/react-hooks would page across nested doc roots.
  const sequences = [
    ...getNestedRoots(tree.children).map((folder) =>
      flattenRootPages(folder.children)
    ),
    flattenRootPages(tree.children),
    flattenRootPages(tree.fallback?.children ?? []),
  ];

  for (const sequence of sequences) {
    for (let index = 0; index < sequence.length; index += 1) {
      const href = itemHref(sequence[index]);
      if (indexMap.has(href)) continue;
      indexMap.set(href, {
        next: toPagerItem(sequence[index + 1], locale),
        previous: toPagerItem(sequence[index - 1], locale),
      });
    }
  }

  byLocale.set(locale, indexMap);
  return indexMap;
}

export function getPagerForDoc(
  doc: {
    slug?: string;
  },
  locale = 'en'
) {
  const href = normalizeDocsHref(doc.slug ?? '');
  const tree = source.getPageTree(locale);
  return (
    getPagerIndex(tree, locale).get(href) ?? { next: null, previous: null }
  );
}

function flattenRootPages(nodes: PageTreeNode[]): PageTreeItem[] {
  const pages = nodes.flatMap((node): PageTreeItem[] => {
    if (node.type === 'page') return [node];
    if (node.type !== 'folder' || node.root) return [];

    return node.index
      ? [node.index, ...flattenRootPages(node.children)]
      : flattenRootPages(node.children);
  });

  return pages.filter((item) => itemHref(item).startsWith('/docs'));
}
