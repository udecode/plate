import type { PRO_TEMPLATES } from '@/app/(app)/account/account-catalog';
import type { TemplateAppId } from '@/lib/template-demos';

import type { Block, BLOCK_TAB_LABELS } from './blocks-catalog';

export type GallerySearchGroup =
  | { blocks: Block[]; kind: 'blocks' }
  | { kind: 'templates'; templates: TemplateAppId[] };

type SearchIndexFields = {
  description: string;
  tags: string;
  text: string;
  title: string;
  visibleDescription: string;
};

function splitLeadSentence(text: string) {
  const index = text.indexOf('. ');

  return index === -1 ? text : text.slice(0, index + 1);
}

function findTermIndex(haystack: string, term: string) {
  if (!/^[a-z0-9]/u.test(term)) return haystack.indexOf(term);

  let from = 0;

  while (from <= haystack.length - term.length) {
    const index = haystack.indexOf(term, from);

    if (index === -1) return -1;
    if (index === 0 || !/[a-z0-9]/u.test(haystack[index - 1])) return index;
    from = index + 1;
  }

  return -1;
}

function matchesTerm(haystack: string, term: string) {
  return findTermIndex(haystack, term) !== -1;
}

function getSearchRank(entry: SearchIndexFields, terms: readonly string[]) {
  if (!terms.every((term) => matchesTerm(entry.text, term))) return null;
  if (terms.every((term) => matchesTerm(entry.title, term))) return 0;
  if (terms.every((term) => matchesTerm(entry.tags, term))) return 1;
  if (terms.every((term) => matchesTerm(entry.description, term))) return 2;

  return 3;
}

function getMatchOffset(
  entry: SearchIndexFields,
  rank: number,
  terms: readonly string[]
) {
  if (rank !== 2) return 0;

  let earliest = Number.POSITIVE_INFINITY;

  for (const term of terms) {
    const index = findTermIndex(entry.visibleDescription, term);

    if (index !== -1 && index < earliest) {
      earliest = index;
    }
  }

  return earliest;
}

function findMatchedKeywords(
  keywords: readonly string[] | undefined,
  terms: readonly string[]
) {
  if (!keywords?.length) return [];

  const matched: string[] = [];

  for (const term of terms) {
    const keyword = keywords.find((candidate) =>
      matchesTerm(candidate.toLowerCase(), term)
    );

    if (keyword && !matched.includes(keyword)) {
      matched.push(keyword);
    }
  }

  return matched;
}

function getTierPriority(
  item:
    | { block: Block; kind: 'block'; rank: number }
    | { kind: 'template'; rank: number }
) {
  if (item.rank <= 1) {
    if (item.kind === 'template') return 0;
    if (item.block.category === 'starters') return 1;
    if (item.block.tier !== 'Demo') return 2;

    return 3;
  }

  if (item.kind === 'template') return 2;
  if (item.block.category === 'starters') return 0;
  if (item.block.tier !== 'Demo') return 1;

  return 3;
}

// Takes the catalog as input so `blocks-catalog.ts` can bind and export the
// search without this module importing it back at runtime.
export function createBlocksCatalogSearch({
  blocks,
  tabLabels,
  templates,
}: {
  blocks: readonly Block[];
  tabLabels: typeof BLOCK_TAB_LABELS;
  templates: typeof PRO_TEMPLATES;
}) {
  const blockIndex = blocks.map((block) => {
    const title = block.title.toLowerCase();
    const tags = [
      block.title,
      block.slug,
      block.proPack ?? '',
      block.tier,
      tabLabels[block.category].en,
      tabLabels[block.category].cn,
    ]
      .join(' ')
      .toLowerCase();
    const visibleDescription = block.description.toLowerCase();
    const keywords = block.keywords?.join(' ').toLowerCase() ?? '';
    const description = `${tags} ${visibleDescription}`;
    const text = keywords ? `${description} ${keywords}` : description;

    return {
      block,
      description,
      tags,
      text,
      title,
      visibleDescription,
    };
  });

  const templateIndex = templates.map((template) => {
    const title = `${template.title} ${template.name}`.toLowerCase();
    const tags = [
      template.title,
      template.name,
      'pro',
      tabLabels.templates.en,
      tabLabels.templates.cn,
    ]
      .join(' ')
      .toLowerCase();
    const lead = splitLeadSentence(template.description).toLowerCase();
    const description = `${tags} ${lead}`;
    const text = `${tags} ${template.description.toLowerCase()}`;

    return {
      description,
      name: template.name,
      tags,
      text,
      title,
      visibleDescription: lead,
    };
  });

  return function searchBlocksCatalog(query: string): {
    groups: GallerySearchGroup[];
    matchedKeywords: Record<string, readonly string[]>;
    totalMatches: number;
  } {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

    if (terms.length === 0) {
      return { groups: [], matchedKeywords: {}, totalMatches: 0 };
    }

    const ranked: Array<
      | {
          block: Block;
          kind: 'block';
          matchOffset: number;
          order: number;
          rank: number;
        }
      | {
          kind: 'template';
          matchOffset: number;
          name: TemplateAppId;
          order: number;
          rank: number;
        }
    > = [];
    const matchedKeywords: Record<string, readonly string[]> = {};

    let order = 0;

    for (const entry of templateIndex) {
      const rank = getSearchRank(entry, terms);

      if (rank !== null) {
        ranked.push({
          kind: 'template',
          matchOffset: getMatchOffset(entry, rank, terms),
          name: entry.name,
          order,
          rank,
        });
        order += 1;
      }
    }

    for (const entry of blockIndex) {
      const rank = getSearchRank(entry, terms);

      if (rank !== null) {
        if (rank === 3) {
          const matched = findMatchedKeywords(entry.block.keywords, terms);

          if (matched.length > 0) {
            matchedKeywords[entry.block.slug] = matched;
          }
        }
        ranked.push({
          block: entry.block,
          kind: 'block',
          matchOffset: getMatchOffset(entry, rank, terms),
          order,
          rank,
        });
        order += 1;
      }
    }

    ranked.sort(
      (a, b) =>
        a.rank - b.rank ||
        getTierPriority(a) - getTierPriority(b) ||
        a.matchOffset - b.matchOffset ||
        a.order - b.order
    );

    const groups: GallerySearchGroup[] = [];

    for (const item of ranked) {
      const prev = groups.at(-1);

      if (item.kind === 'template') {
        if (prev?.kind === 'templates') {
          prev.templates.push(item.name);
        } else {
          groups.push({ kind: 'templates', templates: [item.name] });
        }
      } else if (prev?.kind === 'blocks') {
        prev.blocks.push(item.block);
      } else {
        groups.push({ blocks: [item.block], kind: 'blocks' });
      }
    }

    return { groups, matchedKeywords, totalMatches: ranked.length };
  };
}
