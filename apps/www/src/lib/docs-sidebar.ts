import { normalizeDocsHref } from '@/lib/docs-nav-metadata';
import type { SidebarNavItem } from '@/types/nav';

export type DocsSidebarLane =
  | 'agents'
  | 'components'
  | 'docs'
  | 'plite'
  | 'plugins';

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

const isUnder = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

function normalizePathname(pathname: string) {
  return normalizeDocsHref(pathname).replace(/(.)\/$/, '$1');
}

function findNestedRoot(sidebar: DocsSidebar, pathname: string) {
  const path = normalizePathname(pathname);
  let root: DocsSidebarRoot | undefined;

  for (const candidate of sidebar.nested) {
    if (
      isUnder(path, candidate.href) &&
      (!root || candidate.href.length > root.href.length)
    ) {
      root = candidate;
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

function unwrapSectionIntoGroups(section: SidebarNavItem): SidebarNavItem[] {
  const items = section.items ?? [];
  const groups: SidebarNavItem[] = [];
  let looseItems: SidebarNavItem[] = [];

  const flushLoose = () => {
    if (!looseItems.length) return;
    groups.push({
      items: looseItems,
      title: groups.length === 0 ? section.title : undefined,
      titleCn: groups.length === 0 ? section.titleCn : undefined,
    });
    looseItems = [];
  };

  for (const item of items) {
    if (item.items?.length) {
      flushLoose();
      groups.push(
        item.href && !item.href.includes('#')
          ? {
              items: [
                {
                  description: item.description,
                  href: item.href,
                  title: 'Overview',
                  titleCn: '概览',
                },
                ...item.items,
              ],
              title: item.title,
              titleCn: item.titleCn,
            }
          : item
      );
    } else {
      looseItems.push(item);
    }
  }

  flushLoose();

  return groups;
}

function detectMainLane(
  sections: SidebarNavItem[],
  pathname: string
): Exclude<DocsSidebarLane, 'plite'> {
  if (isUnder(pathname, '/docs/agents')) return 'agents';
  if (isUnder(pathname, '/docs/components')) return 'components';
  if (isUnder(pathname, '/docs/plugins')) return 'plugins';

  const pluginsSection = sections.find(
    (section) => section.title === 'Plugins'
  );
  if (pluginsSection && sectionHasHref(pluginsSection.items, pathname)) {
    return 'plugins';
  }

  const componentsSection = sections.find(
    (section) => section.title === 'Components'
  );
  if (componentsSection && sectionHasHref(componentsSection.items, pathname)) {
    return 'components';
  }

  return 'docs';
}

function selectMainLaneSections(
  sections: SidebarNavItem[],
  lane: Exclude<DocsSidebarLane, 'plite'>
): SidebarNavItem[] {
  if (lane === 'agents') {
    const agents = sections.find((section) => section.title === 'Agents');

    return agents ? [agents] : [];
  }

  if (lane === 'plugins') {
    const plugins = sections.find((section) => section.title === 'Plugins');

    return plugins ? unwrapSectionIntoGroups(plugins) : [];
  }

  if (lane === 'components') {
    const components = sections.find(
      (section) => section.title === 'Components'
    );

    return components ? unwrapSectionIntoGroups(components) : [];
  }

  const excludedTitles = new Set(['Agents', 'Components', 'Plugins']);

  return sections.filter((section) => !excludedTitles.has(section.title ?? ''));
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
      lane: 'plite',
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

export function isMainDocsHref(sidebar: DocsSidebar | undefined, href: string) {
  return sidebar !== undefined && !findNestedRoot(sidebar, href);
}
