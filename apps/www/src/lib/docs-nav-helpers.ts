import type { SidebarNavItem } from '@/types/nav';

const ABSOLUTE_HREF_REGEX = /^[a-z][a-z\d+\-.]*:/i;
const CN_DOCS_PREFIX_REGEX = /^\/cn(?=\/docs)/;

export function isAbsoluteHref(href: string) {
  return ABSOLUTE_HREF_REGEX.test(href);
}

export type DocsCategory = 'api' | 'example' | 'guide' | 'plugin';

const SECTION_CATEGORY_BY_TITLE: Record<string, DocsCategory> = {
  AI: 'plugin',
  API: 'api',
  Blocks: 'plugin',
  'Building Plugins': 'guide',
  'Collaboration & Review': 'plugin',
  'Core API': 'api',
  'Core Concepts': 'guide',
  'Document API': 'api',
  'Editor Behavior': 'plugin',
  Engine: 'api',
  'For Coding Agents': 'guide',
  'Get Started': 'guide',
  Guides: 'guide',
  Inline: 'plugin',
  'Marks & Styles': 'plugin',
  Overview: 'guide',
  Plugins: 'plugin',
  'Pro & Business': 'guide',
  Serializing: 'plugin',
  'Testing & Debugging': 'guide',
  'UI Primitives': 'plugin',
  'Visual & Canvas': 'plugin',
};

const FOLDED_PARENT_HREFS = new Set(['/docs/installation', '/docs/migrate']);

export function normalizeDocsHref(href: string) {
  return href.replace(CN_DOCS_PREFIX_REGEX, '');
}

export function getSidebarSectionCategory(
  title: string | undefined
): DocsCategory | undefined {
  return title ? SECTION_CATEGORY_BY_TITLE[title] : undefined;
}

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

export function getLocalizedNavTitle(
  item: Pick<SidebarNavItem, 'title' | 'titleCn'>,
  locale: string
) {
  return locale === 'cn' && item.titleCn ? item.titleCn : item.title;
}

export function getVisibleNavLabels(
  label: SidebarNavItem['label'],
  title?: string
): string[] {
  if (!label) return [];

  const values = (Array.isArray(label) ? label : [label]).filter(Boolean);
  const normalizedTitle = title?.trim().toLowerCase() ?? '';

  return values.filter((value) => {
    const normalizedLabel = value.trim().toLowerCase();

    return (
      normalizedLabel.length > 0 &&
      normalizedTitle !== normalizedLabel &&
      !normalizedTitle.endsWith(` ${normalizedLabel}`)
    );
  });
}

export function isDocsCategory(value: string): value is DocsCategory {
  return (
    value === 'api' ||
    value === 'example' ||
    value === 'guide' ||
    value === 'plugin'
  );
}
