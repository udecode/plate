import { WorkspaceQueryError } from './errors';
import { parseFtsQuery, segmentFtsText } from './fts-text';
import type {
  DocSearchField,
  DocSearchWeights,
  HybridDocSearchSpec,
  ReciprocalRankEntry,
  ReciprocalRankList,
  VectorIndexAdapter,
} from './types';

const DEFAULT_RRF_K = 60;
const DEFAULT_HYBRID_LIMIT = 20;
const MAX_HYBRID_LIMIT = 1000;
export const MAX_HYBRID_CANDIDATES = 1000;

const compareCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Pure deterministic Reciprocal Rank Fusion (`score = sum(weight / (k + rank))`).
 * Deduplicates keys within each input list (first occurrence wins), validates finite `k > 0`
 * and finite `weight >= 0`, and tie-breaks equal scores by UTF-16 code-unit order.
 */
export const fuseReciprocalRank = <TKey extends string = string>(
  lists: ReadonlyArray<ReciprocalRankList<TKey>>,
  options?: Readonly<{ k?: number; limit?: number }>
): ReadonlyArray<ReciprocalRankEntry<TKey>> => {
  const k = options?.k ?? DEFAULT_RRF_K;

  if (typeof k !== 'number' || !Number.isFinite(k) || k <= 0) {
    throw new RangeError(
      `fuseReciprocalRank requires a finite positive k (received ${String(k)}).`
    );
  }

  const limit = options?.limit;

  if (
    limit !== undefined &&
    (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0)
  ) {
    throw new RangeError(
      `fuseReciprocalRank limit must be a non-negative finite number (received ${String(limit)}).`
    );
  }

  const numLists = lists.length;
  const accum = new Map<TKey, { ranks: Array<number | null>; score: number }>();

  for (let listIndex = 0; listIndex < numLists; listIndex += 1) {
    const list = lists[listIndex];
    const weight = list.weight ?? 1;

    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
      throw new RangeError(
        `fuseReciprocalRank list weight must be a finite non-negative number (received ${String(weight)}).`
      );
    }

    const seen = new Set<TKey>();
    let rank = 0;

    for (const key of list.items) {
      if (seen.has(key)) continue;
      seen.add(key);
      rank += 1;

      let entry = accum.get(key);

      if (!entry) {
        entry = {
          ranks: new Array<number | null>(numLists).fill(null),
          score: 0,
        };
        accum.set(key, entry);
      }
      entry.ranks[listIndex] = rank;
      if (weight > 0) {
        entry.score += weight / (k + rank);
      }
    }
  }

  const sorted: Array<ReciprocalRankEntry<TKey>> = [];

  for (const [key, entry] of accum.entries()) {
    sorted.push(
      Object.freeze({
        key,
        ranks: Object.freeze(entry.ranks),
        score: entry.score,
      })
    );
  }

  sorted.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;

    return compareCodeUnit(a.key, b.key);
  });

  const sliced =
    limit !== undefined ? sorted.slice(0, Math.floor(limit)) : sorted;

  return Object.freeze(sliced);
};

const normalizeVectorInput = (
  vector: readonly number[] | Float32Array,
  expectedDimensions?: number
): readonly number[] => {
  const len = vector.length;

  if (len === 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'hybridSearchDocs vector must not be empty.'
    );
  }
  if (expectedDimensions !== undefined && len !== expectedDimensions) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `hybridSearchDocs vector length (${len}) does not match adapter dimensions (${expectedDimensions}).`
    );
  }

  const out = new Array<number>(len);

  for (let i = 0; i < len; i += 1) {
    const v = vector[i];

    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `hybridSearchDocs vector element at index ${i} must be a finite number.`
      );
    }
    out[i] = v === 0 ? 0 : v;
  }

  return out;
};

export type ValidatedHybridSpec = Readonly<{
  candidateLimit: number;
  hasLexical: boolean;
  hasVector: boolean;
  lexicalWeight: number;
  limit: number;
  offset: number;
  query: string;
  rrfK: number;
  vector: readonly number[] | null;
  vectorWeight: number;
}>;

export const validateHybridSearchSpec = (
  spec: HybridDocSearchSpec,
  config: Readonly<{
    fts: boolean;
    vectorIndex?: VectorIndexAdapter;
  }>
): ValidatedHybridSpec => {
  const query = typeof spec.query === 'string' ? spec.query.trim() : '';
  const hasLexical = query.length > 0;
  const hasVector = spec.vector !== undefined;

  if (!hasLexical && !hasVector) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'hybridSearchDocs requires a non-empty `query`, a `vector`, or both.'
    );
  }
  if (hasLexical && !config.fts) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'hybridSearchDocs lexical `query` requires `fts: true`.'
    );
  }
  if (hasVector && !config.vectorIndex) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'hybridSearchDocs `vector` requires a `vectorIndex` adapter on createWorkspaceQueryStore().'
    );
  }

  const limit = spec.limit ?? DEFAULT_HYBRID_LIMIT;

  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_HYBRID_LIMIT
  ) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `hybridSearchDocs limit must be an integer between 1 and ${MAX_HYBRID_LIMIT}.`
    );
  }

  const offset = spec.offset ?? 0;

  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'hybridSearchDocs offset must be a non-negative integer.'
    );
  }

  const defaultCandidateLimit = Math.min(
    MAX_HYBRID_CANDIDATES,
    Math.max(100, (offset + limit) * 4)
  );
  const candidateLimit = spec.candidateLimit ?? defaultCandidateLimit;

  if (
    typeof candidateLimit !== 'number' ||
    !Number.isInteger(candidateLimit) ||
    candidateLimit < 1 ||
    candidateLimit > MAX_HYBRID_CANDIDATES
  ) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `hybridSearchDocs candidateLimit must be an integer between 1 and ${MAX_HYBRID_CANDIDATES}.`
    );
  }

  if (offset + limit > candidateLimit) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `hybridSearchDocs offset (${offset}) + limit (${limit}) exceeds candidateLimit (${candidateLimit}).`
    );
  }

  const rrfK = spec.rrfK ?? DEFAULT_RRF_K;

  if (typeof rrfK !== 'number' || !Number.isFinite(rrfK) || rrfK <= 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'hybridSearchDocs rrfK must be a finite positive number.'
    );
  }

  const lexicalWeight = spec.lexicalWeight ?? 1;

  if (
    typeof lexicalWeight !== 'number' ||
    !Number.isFinite(lexicalWeight) ||
    lexicalWeight < 0
  ) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'hybridSearchDocs lexicalWeight must be a finite non-negative number.'
    );
  }

  const vectorWeight = spec.vectorWeight ?? 1;

  if (
    typeof vectorWeight !== 'number' ||
    !Number.isFinite(vectorWeight) ||
    vectorWeight < 0
  ) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'hybridSearchDocs vectorWeight must be a finite non-negative number.'
    );
  }

  const vector =
    spec.vector !== undefined
      ? normalizeVectorInput(spec.vector, config.vectorIndex?.dimensions)
      : null;

  return Object.freeze({
    candidateLimit,
    hasLexical,
    hasVector,
    lexicalWeight,
    limit,
    offset,
    query,
    rrfK,
    vector,
    vectorWeight,
  });
};

const BM25_TOKEN_RE = /[\p{L}\p{N}_]+/gu;

const tokenizeForAuthorizedBm25 = (text: string): string[] => {
  if (!text) return [];
  const segmented = segmentFtsText(text).replace(/\u200B/g, ' ');
  const matches = segmented.toLowerCase().match(BM25_TOKEN_RE);

  return matches ?? [];
};

const extractPositiveQueryTerms = (query: string): string[] => {
  const parsed = parseFtsQuery(query);
  const terms: string[] = [];

  for (const term of parsed.positiveTerms) {
    for (const token of tokenizeForAuthorizedBm25(term)) {
      terms.push(token);
    }
  }
  for (const phrase of parsed.positivePhrases) {
    for (const part of phrase) {
      for (const token of tokenizeForAuthorizedBm25(part)) {
        terms.push(token);
      }
    }
  }

  return [...new Set(terms)];
};

export type AuthorizedLexicalRow = Readonly<{
  aliasesText: string;
  bodyText: string;
  docId: string;
  tagsText: string;
  titleText: string;
}>;

/**
 * Recompute BM25 scores strictly from authorized-only corpus statistics (`N`, `df`, `avgdl`)
 * so adding or removing unauthorized documents outside `spec.where` produces byte-identical
 * lexical rankings and RRF scores (strict two-world non-interference).
 */
export const computeAuthorizedBm25Scores = (
  query: string,
  rows: readonly AuthorizedLexicalRow[],
  fields?: readonly DocSearchField[],
  weights?: DocSearchWeights
): ReadonlyMap<string, number> => {
  const scores = new Map<string, number>();
  const terms = extractPositiveQueryTerms(query);
  const n = rows.length;

  if (n === 0 || terms.length === 0) {
    for (const row of rows) scores.set(row.docId, 0);

    return scores;
  }

  const activeFields = new Set<DocSearchField>(
    fields && fields.length > 0 ? fields : ['title', 'body', 'tags', 'aliases']
  );
  const wTitle = activeFields.has('title') ? (weights?.title ?? 10) : 0;
  const wBody = activeFields.has('body') ? (weights?.body ?? 1) : 0;
  const wTags = activeFields.has('tags') ? (weights?.tags ?? 5) : 0;
  const wAliases = activeFields.has('aliases') ? (weights?.aliases ?? 5) : 0;

  const docTermFreqs = new Array<Map<string, number>>(n);
  const docLengths = new Array<number>(n);
  const df = new Map<string, number>();
  let totalLen = 0;

  for (let i = 0; i < n; i += 1) {
    const row = rows[i];
    const tf = new Map<string, number>();
    let weightedLen = 0;

    const addField = (text: string, weight: number) => {
      if (weight <= 0 || !text) return;
      const tokens = tokenizeForAuthorizedBm25(text);

      weightedLen += tokens.length * weight;
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) ?? 0) + weight);
      }
    };

    addField(row.titleText, wTitle);
    addField(row.bodyText, wBody);
    addField(row.tagsText, wTags);
    addField(row.aliasesText, wAliases);

    docTermFreqs[i] = tf;
    docLengths[i] = weightedLen;
    totalLen += weightedLen;

    for (const term of terms) {
      if ((tf.get(term) ?? 0) > 0) {
        df.set(term, (df.get(term) ?? 0) + 1);
      }
    }
  }

  const avgdl = totalLen > 0 ? totalLen / n : 1;
  const k1 = 1.2;
  const b = 0.75;

  for (let i = 0; i < n; i += 1) {
    const tf = docTermFreqs[i];
    const dl = docLengths[i];
    let score = 0;

    for (const term of terms) {
      const freq = tf.get(term) ?? 0;

      if (freq <= 0) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (n - docFreq + 0.5) / (docFreq + 0.5));
      const norm = (freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * dl) / avgdl));

      score += idf * norm;
    }

    // Store negative BM25 (matching SQLite FTS5 convention where lower/more-negative is better).
    scores.set(rows[i].docId, score === 0 ? 0 : -score);
  }

  return scores;
};
