import {
  type DocsCategory,
  getSidebarSectionCategory,
  normalizeDocsHref,
} from '@/lib/docs-nav-metadata';
import type { SidebarNavItem } from '@/types/nav';

export type DocsSidebarLane =
  | 'api'
  | 'components'
  | 'docs'
  | 'plite'
  | 'plugins'
  | 'pro';

export type DocsSidebarRoot = {
  href: string;
  title: string;
  sections: SidebarNavItem[];
};

export type DocsSidebar = {
  main: DocsSidebarRoot;
  nested: DocsSidebarRoot[];
};

export type DocsSidebarView = {
  backLink?: { href: string; title: string; titleCn: string };
  lane: DocsSidebarLane;
  nested?: { title: string };
  rootHrefs: string[];
  sections: SidebarNavItem[];
};

const LANE_TO_CATEGORY: Record<
  Exclude<DocsSidebarLane, 'plite' | 'pro'>,
  DocsCategory
> = {
  api: 'api',
  components: 'component',
  docs: 'guide',
  plugins: 'plugin',
};

const NESTED_ROOT_EXTRA_PREFIXES: Record<string, readonly string[]> = {
  '/docs/pro': ['/docs/business'],
};

const isUnder = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

function normalizePathname(pathname: string) {
  return normalizeDocsHref(pathname).replace(/(.)\/$/, '$1');
}

function findNestedRoot(sidebar: DocsSidebar, pathname: string) {
  const path = normalizePathname(pathname);
  let root: DocsSidebarRoot | undefined;
  let bestPrefixLength = -1;

  for (const candidate of sidebar.nested) {
    const prefixes = [
      candidate.href,
      ...(NESTED_ROOT_EXTRA_PREFIXES[candidate.href] ?? []),
    ];

    for (const prefix of prefixes) {
      if (isUnder(path, prefix) && prefix.length > bestPrefixLength) {
        root = candidate;
        bestPrefixLength = prefix.length;
      }
    }
  }

  return root;
}

function sectionHasHref(
  items: SidebarNavItem[] | undefined,
  pathname: string
): boolean {
  for (const item of items ?? []) {
    if (item.href && normalizePathname(item.href) === pathname) return true;
    if (item.items && sectionHasHref(item.items, pathname)) return true;
  }

  return false;
}

/**
 * A nav item's child list stays folded until the reader is on the item or one
 * of its descendants, so long groups such as framework install guides do not
 * push later sections below the fold.
 */
export function isDocsNavItemExpanded(item: SidebarNavItem, pathname: string) {
  const path = normalizePathname(pathname);

  if (item.href && isUnder(path, normalizePathname(item.href))) return true;

  return sectionHasHref(item.items, path);
}

function detectMainLane(
  sections: SidebarNavItem[],
  pathname: string
): Exclude<DocsSidebarLane, 'plite' | 'pro'> {
  if (isUnder(pathname, '/docs/api')) return 'api';
  if (isUnder(pathname, '/docs/components')) return 'components';
  if (isUnder(pathname, '/docs/plugins')) return 'plugins';

  for (const section of sections) {
    if (!sectionHasHref(section.items, pathname)) continue;

    const category = getSidebarSectionCategory(section.title);
    if (category === 'plugin') return 'plugins';
    if (category === 'component') return 'components';
    if (category === 'api') return 'api';
  }

  return 'docs';
}

function selectMainLaneSections(
  sections: SidebarNavItem[],
  lane: Exclude<DocsSidebarLane, 'plite' | 'pro'>
): SidebarNavItem[] {
  const category = LANE_TO_CATEGORY[lane];

  return sections.filter(
    (section) => getSidebarSectionCategory(section.title) === category
  );
}

export function selectDocsSidebar(
  sidebar: DocsSidebar | undefined,
  pathname: string,
  options?: { scope?: 'lane' | 'root' }
): DocsSidebarView {
  if (!sidebar) {
    return { lane: 'docs', rootHrefs: ['/docs'], sections: [] };
  }

  const scope = options?.scope ?? 'lane';
  const rootHrefs = [
    sidebar.main.href,
    ...sidebar.nested.map(({ href }) => href),
  ];
  const nestedRoot = findNestedRoot(sidebar, pathname);

  if (nestedRoot) {
    return {
      backLink: {
        href: sidebar.main.href,
        title: `${sidebar.main.title} Docs`,
        titleCn: `${sidebar.main.title} 文档`,
      },
      lane: nestedRoot.href === '/docs/pro' ? 'pro' : 'plite',
      nested: { title: nestedRoot.title },
      rootHrefs,
      sections: nestedRoot.sections,
    };
  }

  const normalized = normalizePathname(pathname);
  const lane = detectMainLane(sidebar.main.sections, normalized);

  return {
    lane,
    rootHrefs,
    sections:
      scope === 'root'
        ? sidebar.main.sections
        : selectMainLaneSections(sidebar.main.sections, lane),
  };
}

export function entersNestedRoot(
  sidebar: DocsSidebar | undefined,
  href: string
) {
  return Boolean(sidebar && findNestedRoot(sidebar, href));
}

export function isMainDocsHref(sidebar: DocsSidebar | undefined, href: string) {
  if (!sidebar) return false;

  const nestedRoot = findNestedRoot(sidebar, href);

  return !nestedRoot || nestedRoot.href !== '/docs/plite';
}
