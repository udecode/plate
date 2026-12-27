import { readSummaryField } from '../types';
import type {
  DocSearchField,
  DocSearchHit,
  DocSearchSnippetSegment,
  DocSearchWeights,
  FtsTokenizerSpec,
  QuerySortSpec,
} from './types';

export const SNIPPET_START = '\u0001';

export const SNIPPET_END = '\u0002';

const CJK_FTS_SEP = '\u200B';

const CJK_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function segmentCjkForFts(raw: string): string {
  if (!raw || !CJK_CHAR_RE.test(raw)) return raw;
  let out = '';
  let prevWasCjk = false;
  let prevWasWord = false;
  for (const ch of raw) {
    const isCjk = CJK_CHAR_RE.test(ch);
    const isWord = !isCjk && /[\p{L}\p{N}]/u.test(ch);
    if ((isCjk && (prevWasCjk || prevWasWord)) || (isWord && prevWasCjk)) {
      out += CJK_FTS_SEP;
    }
    out += ch;
    prevWasCjk = isCjk;
    prevWasWord = isWord;
  }
  return out;
}

function stripCjkFtsSeparators(raw: string): string {
  return raw.includes(CJK_FTS_SEP) ? raw.replaceAll(CJK_FTS_SEP, '') : raw;
}

const FTS_COL_MAP: Readonly<Record<DocSearchField, string>> = {
  aliases: 'aliases_text',
  body: 'body_text',
  tags: 'tags_text',
  title: 'title',
};

export function stripSnippetSentinels(raw: string): string {
  return raw.replaceAll(SNIPPET_START, ' ').replaceAll(SNIPPET_END, ' ');
}

function sanitizeFtsInput(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  return out;
}

interface ParsedFtsTerm {
  readonly isPhrase: boolean;
  readonly negated: boolean;
  readonly text: string;
}

function scanFtsTerms(rawQuery: string): ParsedFtsTerm[] {
  const cleaned = sanitizeFtsInput(rawQuery).normalize('NFC').trim();
  const terms: ParsedFtsTerm[] = [];
  let i = 0;
  const n = cleaned.length;

  while (i < n) {
    while (i < n && /\s/.test(cleaned[i])) i += 1;
    if (i >= n) break;

    let negated = false;
    if (cleaned[i] === '-') {
      negated = true;
      i += 1;
      if (i >= n || /\s/.test(cleaned[i])) continue;
    }

    if (cleaned[i] === '"') {
      i += 1;
      const closeIdx = cleaned.indexOf('"', i);
      const rawPhrase =
        closeIdx === -1 ? cleaned.slice(i) : cleaned.slice(i, closeIdx);
      i = closeIdx === -1 ? n : closeIdx + 1;
      const words = rawPhrase
        .split(/\s+/)
        .map((w) => w.replace(/"/g, '').trim())
        .filter((w) => w.length > 0 && /[\p{L}\p{N}]/u.test(w));
      if (words.length > 0) {
        terms.push({
          isPhrase: true,
          negated,
          text: words.join(' '),
        });
      }
      continue;
    }

    let end = i;
    while (end < n && !/\s/.test(cleaned[end]) && cleaned[end] !== '"') {
      end += 1;
    }
    const token = cleaned.slice(i, end).replace(/"/g, '').trim();
    i = end;
    if (token.length > 0 && /[\p{L}\p{N}]/u.test(token)) {
      terms.push({ isPhrase: false, negated, text: token });
    }
  }
  return terms;
}

/**
 * Compiles a user-supplied full-text search query into a syntax-safe SQLite FTS5
 * `MATCH` expression, supporting quoted phrases and negation while failing closed
 * on empty/pure-negation queries or unknown column names.
 */
export function compileFts5Query(
  rawQuery: string,
  options?: Readonly<{
    fields?: readonly DocSearchField[];
    prefix?: boolean;
    tokenizer?: FtsTokenizerSpec;
  }>
): string | null {
  const tokenizer = options?.tokenizer ?? 'unicode61';
  const usePrefix = options?.prefix !== false && tokenizer !== 'trigram';
  const scanned = scanFtsTerms(rawQuery);
  const positive = scanned.filter((t) => !t.negated);
  const negated = scanned.filter((t) => t.negated);

  if (positive.length === 0) return null;

  let validCols: string[] = [];
  if (options?.fields && options.fields.length > 0) {
    for (const field of options.fields) {
      const col = Object.hasOwn(FTS_COL_MAP, field)
        ? FTS_COL_MAP[field]
        : undefined;
      if (!col) return null;
      validCols.push(col);
    }
    validCols = [...new Set(validCols)];
    if (validCols.length === 0) return null;
  }

  const formatTerm = (t: ParsedFtsTerm): string => {
    if (tokenizer !== 'trigram' && CJK_CHAR_RE.test(t.text)) {
      const seg = segmentCjkForFts(t.text).replaceAll(CJK_FTS_SEP, ' ');
      return `"${seg}"`;
    }
    return !t.isPhrase && usePrefix ? `"${t.text}"*` : `"${t.text}"`;
  };
  const wrapCols = (expr: string): string => {
    if (validCols.length === 0) return expr;
    return `{${validCols.join(' ')}} : (${expr})`;
  };

  const posExpr = wrapCols(positive.map(formatTerm).join(' '));
  if (negated.length === 0) return posExpr;

  const negExpr = wrapCols(negated.map(formatTerm).join(' OR '));
  return `(${posExpr}) NOT (${negExpr})`;
}

export function rescoreClearedHitsLocally(
  hits: readonly DocSearchHit[],
  rawQuery: string,
  fields?: readonly DocSearchField[],
  weights?: DocSearchWeights
): DocSearchHit[] {
  const terms = scanFtsTerms(rawQuery)
    .filter((t) => !t.negated)
    .map((t) => t.text.toLowerCase());
  if (hits.length === 0 || terms.length === 0) return [...hits];

  const activeFields =
    fields && fields.length > 0
      ? new Set<DocSearchField>(fields)
      : new Set<DocSearchField>(['aliases', 'body', 'tags', 'title']);
  const titleW = activeFields.has('title')
    ? sanitizeWeight(weights?.title, 1)
    : 0;
  const bodyW = activeFields.has('body') ? sanitizeWeight(weights?.body, 1) : 0;
  const tagsW = activeFields.has('tags') ? sanitizeWeight(weights?.tags, 1) : 0;
  const aliasesW = activeFields.has('aliases')
    ? sanitizeWeight(weights?.aliases, 1)
    : 0;

  const countOccurrences = (haystack: string, needle: string): number => {
    if (!haystack || !needle) return 0;
    const lower = haystack.toLowerCase();
    let count = 0;
    let idx = lower.indexOf(needle);
    while (idx !== -1) {
      count += 1;
      idx = lower.indexOf(needle, idx + needle.length);
    }
    return count;
  };

  const countTokens = (text: string): number => {
    const trimmed = text.trim();
    if (!trimmed) return 0;
    return trimmed.split(/[\s\p{P}\p{S}]+/u).filter(Boolean).length;
  };

  const docCount = hits.length;
  const df = new Map<string, number>();
  let totalDocLen = 0;
  const perHit = hits.map((hit) => {
    const title = activeFields.has('title') ? hit.summary.title : '';
    const body = activeFields.has('body') ? (hit.summary.bodyText ?? '') : '';
    const tags = activeFields.has('tags')
      ? (hit.summary.tags ?? []).join(' ')
      : '';
    const aliases = activeFields.has('aliases')
      ? (hit.summary.aliases ?? []).join(' ')
      : '';
    const combined = `${title} ${body} ${tags} ${aliases}`.toLowerCase();
    for (const tok of terms) {
      if (combined.includes(tok)) {
        df.set(tok, (df.get(tok) ?? 0) + 1);
      }
    }
    const docLen = Math.max(1, countTokens(combined));
    totalDocLen += docLen;
    return { aliases, body, docLen, tags, title };
  });
  const avgDocLen = Math.max(1, totalDocLen / Math.max(1, docCount));
  const k1 = 1.2;
  const b = 0.75;

  return hits.map((hit, i) => {
    const row = perHit[i];
    const lengthNorm = k1 * (1 - b + (b * row.docLen) / avgDocLen);
    let relevance = 0;
    for (const tok of terms) {
      const freq = df.get(tok) ?? 0;
      const idf = Math.log(1 + (docCount - freq + 0.5) / (freq + 0.5));
      const tf =
        countOccurrences(row.title, tok) * titleW +
        countOccurrences(row.body, tok) * bodyW +
        countOccurrences(row.tags, tok) * tagsW +
        countOccurrences(row.aliases, tok) * aliasesW;
      relevance += idf * (tf / (tf + lengthNorm));
    }
    const rounded = Number(relevance.toFixed(6));
    return {
      ...hit,
      score: rounded === 0 ? 0 : -rounded,
    };
  });
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortClearedHits(
  hits: DocSearchHit[],
  orderBy: readonly QuerySortSpec[] | undefined
): DocSearchHit[] {
  const specs: readonly QuerySortSpec[] =
    orderBy && orderBy.length > 0
      ? orderBy.slice(0, 4)
      : [{ direction: 'asc', field: 'score' }];

  return hits.sort((a, b) => {
    for (const spec of specs) {
      const dir = spec.direction === 'desc' ? -1 : 1;
      const va =
        spec.field === 'score'
          ? a.score
          : readSummaryField(a.summary, spec.field);
      const vb =
        spec.field === 'score'
          ? b.score
          : readSummaryField(b.summary, spec.field);
      const aNull = va === undefined || va === null;
      const bNull = vb === undefined || vb === null;
      if (aNull !== bNull) {
        if (spec.nulls === 'first') return aNull ? -1 : 1;
        if (spec.nulls === 'last') return aNull ? 1 : -1;
        return (aNull ? -1 : 1) * dir;
      }
      if (aNull && bNull) continue;
      if (typeof va === 'number' && typeof vb === 'number') {
        if (va !== vb) return (va - vb) * dir;
      } else if (typeof va === 'string' && typeof vb === 'string') {
        const cmp = asciiCompare(va, vb);
        if (cmp !== 0) return cmp * dir;
      } else {
        const cmp = asciiCompare(String(va), String(vb));
        if (cmp !== 0) return cmp * dir;
      }
    }
    return asciiCompare(a.id, b.id);
  });
}

export function parseSnippetSegments(
  raw: string,
  highlightStart = '',
  highlightEnd = ''
): {
  readonly plain: string;
  readonly segments: readonly DocSearchSnippetSegment[];
} {
  const segments: DocSearchSnippetSegment[] = [];
  let plain = '';
  let inHighlight = false;
  let buf = '';

  const flush = () => {
    if (buf.length > 0) {
      const clean = stripCjkFtsSeparators(buf);
      if (clean.length > 0) {
        segments.push({ highlight: inHighlight, text: clean });
        plain += inHighlight
          ? `${highlightStart}${clean}${highlightEnd}`
          : clean;
      }
      buf = '';
    }
  };

  for (const ch of raw) {
    if (ch === SNIPPET_START) {
      flush();
      inHighlight = true;
    } else if (ch === SNIPPET_END) {
      flush();
      inHighlight = false;
    } else {
      buf += ch;
    }
  }
  flush();
  return { plain, segments };
}

export function resolveSnippetColumnIndex(
  fields: readonly DocSearchField[] | undefined
): number {
  if (!fields || fields.length !== 1) return -1;
  switch (fields[0]) {
    case 'title': {
      return 0;
    }
    case 'body': {
      return 1;
    }
    case 'tags': {
      return 2;
    }
    case 'aliases': {
      return 3;
    }
    default: {
      return -1;
    }
  }
}

export function sanitizeWeight(
  raw: number | undefined,
  fallback: number
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return fallback;
  }
  return Math.min(1_000_000, raw);
}
