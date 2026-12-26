import { normalizeDocsHref } from '@/lib/docs-nav-helpers';
import type { SidebarNavItem } from '@/types/nav';

export type NavSection = {
  cards: SidebarNavItem[];
  group: SidebarNavItem;
};

const CATEGORY_INDEX_HREFS = new Set([
  '/docs/api',
  '/docs/examples',
  '/docs/plugins',
]);

const ASCII_ALNUM_RE = /[a-z0-9]/u;

function flattenItems(items: SidebarNavItem[]): SidebarNavItem[] {
  const result: SidebarNavItem[] = [];

  for (const item of items) {
    if (item.href && !CATEGORY_INDEX_HREFS.has(normalizeDocsHref(item.href))) {
      result.push(item);
    }

    if (item.items?.length) {
      result.push(...flattenItems(item.items));
    }
  }

  return result;
}

function splitCamelCase(text: string): string {
  return text
    .replaceAll(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replaceAll(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2');
}

function matchesWordStart(text: string, token: string): boolean {
  if (!text || !token) return false;

  if (!ASCII_ALNUM_RE.test(token[0] ?? '')) {
    return text.includes(token);
  }

  let index = text.indexOf(token);

  while (index !== -1) {
    if (index === 0 || !ASCII_ALNUM_RE.test(text[index - 1] ?? '')) {
      return true;
    }

    index = text.indexOf(token, index + 1);
  }

  return false;
}

function matchesFieldWordStart(raw: string, token: string): boolean {
  if (!raw || !token) return false;

  const lower = raw.toLowerCase();

  if (matchesWordStart(lower, token)) return true;

  const split = splitCamelCase(raw).toLowerCase();

  return split !== lower && matchesWordStart(split, token);
}

function scoreNavItem(
  item: SidebarNavItem,
  query: string,
  tokens: string[]
): number | null {
  const rawTitle = item.title ?? '';
  const rawTitleCn = item.titleCn ?? '';
  const rawDescription = item.description ?? '';
  const title = rawTitle.toLowerCase();
  const titleCn = rawTitleCn.toLowerCase();

  if (title === query || titleCn === query) return 0;
  if (title.startsWith(query) || titleCn.startsWith(query)) return 1;

  if (
    tokens.every(
      (token) =>
        matchesFieldWordStart(rawTitle, token) ||
        matchesFieldWordStart(rawTitleCn, token)
    )
  ) {
    return 2;
  }

  if (
    tokens.every(
      (token) =>
        matchesFieldWordStart(rawTitle, token) ||
        matchesFieldWordStart(rawTitleCn, token) ||
        matchesFieldWordStart(rawDescription, token)
    )
  ) {
    return 3;
  }

  return null;
}

export function getNavSections(groups: SidebarNavItem[]): NavSection[] {
  return groups
    .map((group) => ({ cards: flattenItems(group.items ?? []), group }))
    .filter((section) => section.cards.length > 0);
}

function matchesSectionPrefix(group: SidebarNavItem, query: string): boolean {
  const title = (group.title ?? '').trim().toLowerCase();
  const titleCn = (group.titleCn ?? '').trim().toLowerCase();

  return (
    (Boolean(title) && title.startsWith(query)) ||
    (Boolean(titleCn) && titleCn.startsWith(query))
  );
}

/** Keeps matching cards, best match first, and orders sections by their best card. */
export function filterNavSections(
  sections: NavSection[],
  query: string
): NavSection[] {
  const normalizedQuery = query.trim().toLowerCase();

  if (!normalizedQuery) return sections;

  const tokens = normalizedQuery.split(/\s+/u);

  return sections
    .flatMap(({ cards, group }) => {
      const sectionMatched = matchesSectionPrefix(group, normalizedQuery);
      const ranked = cards
        .flatMap((card) => {
          const rank = scoreNavItem(card, normalizedQuery, tokens);

          if (rank !== null) return [{ card, rank }];
          if (sectionMatched) return [{ card, rank: 4 }];

          return [];
        })
        .sort((a, b) => a.rank - b.rank);

      return ranked.length > 0
        ? [
            {
              bestRank: ranked[0].rank,
              cards: ranked.map(({ card }) => card),
              group,
            },
          ]
        : [];
    })
    .sort((a, b) => a.bestRank - b.bestRank);
}

export const countNavCards = (sections: NavSection[]) =>
  sections.reduce((count, section) => count + section.cards.length, 0);

export const getNavSectionId = (group: SidebarNavItem) =>
  group.title?.toLowerCase().replaceAll(' ', '-');
