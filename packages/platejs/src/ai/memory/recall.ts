import {
  type AgentMemoryEntry,
  stripInvisibleAndControlChars,
  compareCodePoints,
} from './entries';

/** Hard upper bound on memories returned by lexical recall. */
export const MAX_RECALL_RESULTS = 24;

/** Maximum distinct query tokens evaluated during lexical recall or FTS5 query construction. */
export const MAX_SEARCH_TOKENS = 16;

/** Scope, owner, incognito, and limit constraints governing lexical memory recall. */
export type MemoryRecallOptions = Readonly<{
  allowGlobalMemory?: boolean;
  incognito: boolean;
  limit?: number;
  ownerId: string;
  projectId: string | null;
  tenantId: string;
}>;

/** Recalled memory entry paired with its lexical relevance score and matched query tokens. */
export type ScoredMemoryRecall = Readonly<{
  matchedTokens: readonly string[];
  memory: AgentMemoryEntry;
  score: number;
}>;

const TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[a-z0-9]+/gu;

/** Tokenizes a recall query into bounded lowercase search terms safe for FTS5 and lexical matching. */
export function extractMemorySearchTokens(query: string): readonly string[] {
  if (typeof query !== 'string') return Object.freeze([]);
  const normalized = stripInvisibleAndControlChars(query)
    .normalize('NFKC')
    .toLowerCase();
  const matches = normalized.match(TOKEN_RE);
  if (!matches) return Object.freeze([]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of matches) {
    const isAsciiAlnum = /^[a-z0-9]+$/.test(token);
    if (isAsciiAlnum && token.length < 2) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= MAX_SEARCH_TOKENS) break;
  }
  return Object.freeze(out);
}

/** Builds an injection-safe SQLite FTS5 MATCH expression from normalized search tokens. */
export function buildSafeFts5MatchQuery(query: string): string {
  const tokens = extractMemorySearchTokens(query);
  if (tokens.length === 0) return '';
  return tokens.map((token) => `"${token.replaceAll('"', '')}"*`).join(' OR ');
}

/** Ranks active memories matching a query while enforcing owner, scope, and incognito isolation. */
export function recallMemoriesLexical(
  memories: readonly AgentMemoryEntry[],
  query: string,
  options: MemoryRecallOptions
): readonly ScoredMemoryRecall[] {
  if (options.incognito) return Object.freeze([]);

  const limit = Math.max(
    1,
    Math.min(options.limit ?? MAX_RECALL_RESULTS, MAX_RECALL_RESULTS)
  );
  const allowGlobal = options.allowGlobalMemory === true;

  // Strictly scope to caller's active memories BEFORE computing any IDF/scores
  // so foreign tenants, owners, projects, or pending entries can never affect ranking.
  const eligible: AgentMemoryEntry[] = [];
  for (const entry of memories) {
    if (entry.status !== 'active') continue;
    if (entry.tenantId !== options.tenantId) continue;
    if (entry.ownerId !== options.ownerId) continue;

    if (options.projectId === null) {
      if (entry.scope !== 'global') continue;
    } else if (entry.scope === 'project') {
      if (entry.projectId !== options.projectId) continue;
    } else if (!allowGlobal) {
      continue;
    }

    eligible.push(entry);
  }

  const queryTokens = extractMemorySearchTokens(query);

  if (queryTokens.length === 0) {
    const pinnedOnly = eligible
      .filter((entry) => entry.pinned)
      .sort((a, b) => {
        if (b.updatedAtMs !== a.updatedAtMs) {
          return b.updatedAtMs - a.updatedAtMs;
        }
        return compareCodePoints(a.id, b.id);
      })
      .slice(0, limit)
      .map((memory) =>
        Object.freeze({
          matchedTokens: Object.freeze([]),
          memory,
          score: 1,
        })
      );
    return Object.freeze(pinnedOnly);
  }

  // Build document frequency strictly from the caller's eligible active corpus.
  const docTokens = eligible.map((entry) => {
    const contentTokens = extractMemorySearchTokens(entry.content);
    const tagSet = new Set(entry.tags.map((t) => t.toLowerCase()));
    const tf = new Map<string, number>();
    for (const tok of contentTokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    return { entry, len: Math.max(1, contentTokens.length), tagSet, tf };
  });

  const df = new Map<string, number>();
  for (const q of queryTokens) {
    let count = 0;
    for (const doc of docTokens) {
      const hasContent =
        doc.tf.has(q) || Array.from(doc.tf.keys()).some((k) => k.startsWith(q));
      const hasTag =
        doc.tagSet.has(q) || Array.from(doc.tagSet).some((t) => t.includes(q));
      if (hasContent || hasTag) count += 1;
    }
    df.set(q, count);
  }

  const N = Math.max(1, docTokens.length);
  const avgLen =
    docTokens.reduce((acc, d) => acc + d.len, 0) /
    Math.max(1, docTokens.length);
  const k1 = 1.2;
  const b = 0.75;

  const scored: ScoredMemoryRecall[] = [];
  for (const doc of docTokens) {
    let score = 0;
    const matched: string[] = [];

    for (const q of queryTokens) {
      let freq = doc.tf.get(q) ?? 0;
      if (freq === 0) {
        for (const [term, count] of doc.tf.entries()) {
          if (term.startsWith(q)) freq += count * 0.75;
        }
      }
      const tagHit =
        doc.tagSet.has(q) || Array.from(doc.tagSet).some((t) => t.includes(q));

      if (freq > 0 || tagHit) {
        matched.push(q);
        const docFreq = df.get(q) ?? 0;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        if (freq > 0) {
          score +=
            idf *
            ((freq * (k1 + 1)) /
              (freq + k1 * (1 - b + b * (doc.len / Math.max(1, avgLen)))));
        }
        if (tagHit) {
          score += idf * 1.5 + 0.5;
        }
      }
    }

    if (matched.length === 0) continue;
    if (doc.entry.pinned) score += 0.35;

    scored.push(
      Object.freeze({
        matchedTokens: Object.freeze(matched),
        memory: doc.entry,
        score: Math.round(score * 1_000_000) / 1_000_000,
      })
    );
  }

  scored.sort((a, bItem) => {
    if (bItem.score !== a.score) return bItem.score - a.score;
    if (a.memory.pinned !== bItem.memory.pinned) {
      return a.memory.pinned ? -1 : 1;
    }
    if (bItem.memory.updatedAtMs !== a.memory.updatedAtMs) {
      return bItem.memory.updatedAtMs - a.memory.updatedAtMs;
    }
    return compareCodePoints(a.memory.id, bItem.memory.id);
  });

  return Object.freeze(scored.slice(0, limit));
}
