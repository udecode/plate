import { type AgentMemoryEntry, cleanText, compareText } from './entries';

/** Most memories that one recall returns. */
export const MAX_RECALL_RESULTS = 24;

/** A recalled memory, with its score and the words of the query it matched. */
export type ScoredMemoryRecall = Readonly<{
  matchedTokens: readonly string[];
  memory: AgentMemoryEntry;
  score: number;
}>;

const MAX_TOKENS = 16;
/** A run of an unspaced script, or a Latin word of two letters or more. */
const TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[a-z0-9]{2,}/gu;

/** The first 16 search words of a text, each one once. */
export function extractMemorySearchTokens(query: string): readonly string[] {
  if (typeof query !== 'string') return [];
  const words = cleanText(query).toLowerCase().match(TOKEN_RE);

  return [...new Set(words)].slice(0, MAX_TOKENS);
}

/** An FTS5 MATCH expression that finds the words of a query by prefix. */
export const buildSafeFts5MatchQuery = (query: string): string =>
  extractMemorySearchTokens(query)
    .map((token) => `"${token}"*`)
    .join(' OR ');

const byNewest = (a: AgentMemoryEntry, b: AgentMemoryEntry): number =>
  b.updatedAtMs - a.updatedAtMs || compareText(a.id, b.id);

/**
 * Ranks the active memories of one owner for a query with BM25. The scope
 * applies before any score, so memories of others cannot change a rank.
 */
export function recallMemoriesLexical(
  memories: readonly AgentMemoryEntry[],
  query: string,
  options: Readonly<{
    allowGlobalMemory?: boolean;
    incognito: boolean;
    limit?: number;
    ownerId: string;
    projectId: string | null;
    tenantId: string;
  }>
): readonly ScoredMemoryRecall[] {
  const { limit = MAX_RECALL_RESULTS, ownerId, projectId, tenantId } = options;

  if (options.incognito) return [];
  const max = Math.max(1, Math.min(limit, MAX_RECALL_RESULTS));
  const eligible = memories.filter(
    (memory) =>
      memory.status === 'active' &&
      memory.tenantId === tenantId &&
      memory.ownerId === ownerId &&
      (memory.scope === 'global'
        ? projectId === null || options.allowGlobalMemory === true
        : projectId !== null && memory.projectId === projectId)
  );
  const tokens = extractMemorySearchTokens(query);

  if (!tokens.length) {
    return eligible
      .filter(({ pinned }) => pinned)
      .sort(byNewest)
      .slice(0, max)
      .map((memory) => ({ matchedTokens: [], memory, score: 1 }));
  }
  const docs = eligible.map((memory) => {
    const words = extractMemorySearchTokens(memory.content);
    const tags = memory.tags.map((tag) => tag.toLowerCase());
    const hits = tokens.map((token) => ({
      // A word that only starts with the token counts less than the word itself.
      frequency: words.includes(token)
        ? 1
        : 0.75 * words.filter((word) => word.startsWith(token)).length,
      isTag: tags.some((tag) => tag.includes(token)),
    }));

    return { hits, memory, size: Math.max(1, words.length) };
  });
  const total = Math.max(1, docs.length);
  const averageSize = docs.reduce((sum, { size }) => sum + size, 0) / total;
  const weights = tokens.map((_, index) => {
    const count = docs.filter(
      ({ hits }) => hits[index].frequency || hits[index].isTag
    ).length;

    return Math.log(1 + (total - count + 0.5) / (count + 0.5));
  });

  return docs
    .flatMap(({ hits, memory, size }) => {
      const matchedTokens = tokens.filter(
        (_, index) => hits[index].frequency || hits[index].isTag
      );
      let score = 0;

      if (!matchedTokens.length) return [];
      for (const [index, { frequency, isTag }] of hits.entries()) {
        const spread = 1.2 * (0.25 + 0.75 * (size / Math.max(1, averageSize)));

        if (frequency) {
          score += weights[index] * ((frequency * 2.2) / (frequency + spread));
        }
        if (isTag) score += weights[index] * 1.5 + 0.5;
      }
      if (memory.pinned) score += 0.35;

      return [
        {
          matchedTokens,
          memory,
          score: Math.round(score * 1_000_000) / 1_000_000,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.memory.pinned) - Number(a.memory.pinned) ||
        byNewest(a.memory, b.memory)
    )
    .slice(0, max);
}
