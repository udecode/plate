import { isSafeObjectKey } from '../../core';
import { fnv1a64Hex } from '../../core/sensitivity';
import type { ShapeFilter } from '../types';
import type {
  DocSearchField,
  DocSearchHit,
  DocSearchSnippetSegment,
  DocSearchWeights,
  FtsTokenizerSpec,
} from './types';

const SNIPPET_START = '\u0001';
const SNIPPET_END = '\u0002';

const FTS_COL_MAP: Readonly<Record<DocSearchField, string>> = {
  aliases: 'aliases_text',
  body: 'body_text',
  tags: 'tags_text',
  title: 'title',
};

function sanitizeFtsInput(raw: string): string {
  // Strip NUL and C0 control bytes so SQLite never sees embedded NULs.
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  return out;
}

/**
 * Compiles a user-supplied full-text search query into a syntax-safe SQLite FTS5
 * `MATCH` expression, returning `null` when no positive searchable tokens remain
 * or when all requested `fields` are unknown.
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
  const cleaned = sanitizeFtsInput(rawQuery).normalize('NFC').trim();
  if (cleaned.length === 0) return null;

  const positive: string[] = [];
  const negated: string[] = [];

  for (const rawTok of cleaned.split(/\s+/)) {
    const isNeg = rawTok.startsWith('-');
    const stripped = (isNeg ? rawTok.slice(1) : rawTok)
      .replace(/"/g, '')
      .trim();
    if (stripped.length === 0 || !/[\p{L}\p{N}]/u.test(stripped)) continue;
    if (isNeg) {
      negated.push(stripped);
    } else {
      positive.push(stripped);
    }
  }

  // FTS5 requires at least one positive term; pure negation ("-secret") fails closed.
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

  const formatTok = (t: string): string => (usePrefix ? `"${t}"*` : `"${t}"`);
  const wrapCols = (expr: string): string => {
    if (validCols.length === 0) return expr;
    if (validCols.length === 1) return `${validCols[0]} : (${expr})`;
    return `{${validCols.join(' ')}} : (${expr})`;
  };

  const posExpr = wrapCols(positive.map(formatTok).join(' '));
  if (negated.length === 0) return posExpr;

  const negExpr = wrapCols(negated.map(formatTok).join(' OR '));
  return `(${posExpr}) NOT (${negExpr})`;
}

function extractPositiveQueryTokens(rawQuery: string): string[] {
  const cleaned = sanitizeFtsInput(rawQuery).normalize('NFC').trim();
  if (cleaned.length === 0) return [];
  const out: string[] = [];
  for (const rawTok of cleaned.split(/\s+/)) {
    if (rawTok.startsWith('-')) continue;
    const stripped = rawTok.replace(/"/g, '').trim().toLowerCase();
    if (stripped.length > 0 && /[\p{L}\p{N}]/u.test(stripped)) {
      out.push(stripped);
    }
  }
  return out;
}

/**
 * Re-scores cleared search hits using only the cleared result set so hidden rows
 * above `clearance` cannot leak document frequencies via global FTS5 BM25 IDF.
 */
export function rescoreClearedHitsLocally(
  hits: readonly DocSearchHit[],
  rawQuery: string,
  weights?: DocSearchWeights
): DocSearchHit[] {
  const tokens = extractPositiveQueryTokens(rawQuery);
  if (hits.length === 0 || tokens.length === 0) return [...hits];
  const titleW = sanitizeWeight(weights?.title, 1);
  const bodyW = sanitizeWeight(weights?.body, 1);
  const tagsW = sanitizeWeight(weights?.tags, 1);
  const aliasesW = sanitizeWeight(weights?.aliases, 1);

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

  const docCount = hits.length;
  const df = new Map<string, number>();
  const perHitText = hits.map((hit) => {
    const { title } = hit.summary;
    const body = hit.summary.bodyText ?? '';
    const tags = (hit.summary.tags ?? []).join(' ');
    const aliases = (hit.summary.aliases ?? []).join(' ');
    const combined = `${title} ${body} ${tags} ${aliases}`.toLowerCase();
    for (const tok of tokens) {
      if (combined.includes(tok)) {
        df.set(tok, (df.get(tok) ?? 0) + 1);
      }
    }
    return { aliases, body, tags, title };
  });

  return hits.map((hit, i) => {
    const fields = perHitText[i];
    let relevance = 0;
    for (const tok of tokens) {
      const freq = df.get(tok) ?? 0;
      const idf = Math.log(1 + (docCount - freq + 0.5) / (freq + 0.5));
      const tf =
        countOccurrences(fields.title, tok) * titleW +
        countOccurrences(fields.body, tok) * bodyW +
        countOccurrences(fields.tags, tok) * tagsW +
        countOccurrences(fields.aliases, tok) * aliasesW;
      relevance += idf * (tf / (tf + 1.2));
    }
    return {
      ...hit,
      score: -Number(relevance.toFixed(6)),
    };
  });
}

function makeScopeToken(field: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const serialized =
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
      ? `${typeof value}:${String(value)}`
      : JSON.stringify(value);
  return `sf_${fnv1a64Hex(`${field}=${serialized}`)}`;
}

function readPropertyPath(
  props: Readonly<Record<string, unknown>>,
  field: string
): unknown {
  if (!field.startsWith('properties.')) return undefined;
  const segs = field.slice('properties.'.length).split('.');
  let cur: unknown = props;
  for (const seg of segs) {
    if (
      !isSafeObjectKey(seg) ||
      cur === null ||
      typeof cur !== 'object' ||
      Array.isArray(cur)
    ) {
      return undefined;
    }
    const rec = cur as Record<string, unknown>;
    if (!Object.hasOwn(rec, seg)) return undefined;
    cur = rec[seg];
  }
  return cur;
}

export function computeScopeTokens(
  props: Readonly<Record<string, unknown>>,
  fields: readonly string[]
): string {
  if (fields.length === 0) return '';
  const tokens: string[] = [];
  for (const field of fields) {
    const val = readPropertyPath(props, field);
    if (Array.isArray(val)) {
      for (const item of val) {
        const tok = makeScopeToken(field, item);
        if (tok) tokens.push(tok);
      }
    } else {
      const tok = makeScopeToken(field, val);
      if (tok) tokens.push(tok);
    }
  }
  return tokens.join(' ');
}

export function extractScopeFilterTokens(
  filter: ShapeFilter | undefined,
  indexedFields: ReadonlySet<string>,
  depth = 0
): string[] {
  if (!filter || indexedFields.size === 0 || depth > 64) return [];
  if (filter.op === 'and') {
    const out: string[] = [];
    for (const child of filter.filters) {
      out.push(...extractScopeFilterTokens(child, indexedFields, depth + 1));
    }
    return out;
  }
  // Only exact equality can safely prefilter via hashed scope_tokens;
  // `contains` on scalar string fields is substring matching and cannot use full-value hashes.
  if (filter.op === 'eq' && indexedFields.has(filter.field)) {
    const tok = makeScopeToken(filter.field, filter.value);
    return tok ? [tok] : [];
  }
  return [];
}

export function parseSnippetSegments(
  raw: string,
  highlightStart = '',
  highlightEnd = '',
  startMarker = SNIPPET_START,
  endMarker = SNIPPET_END
): {
  readonly plain: string;
  readonly segments: readonly DocSearchSnippetSegment[];
} {
  const segments: DocSearchSnippetSegment[] = [];
  let plain = '';
  let i = 0;
  let inHighlight = false;
  let buf = '';

  const flush = () => {
    if (buf.length > 0) {
      segments.push({ highlight: inHighlight, text: buf });
      plain += inHighlight ? `${highlightStart}${buf}${highlightEnd}` : buf;
      buf = '';
    }
  };

  while (i < raw.length) {
    if (startMarker.length > 0 && raw.startsWith(startMarker, i)) {
      flush();
      inHighlight = true;
      i += startMarker.length;
    } else if (endMarker.length > 0 && raw.startsWith(endMarker, i)) {
      flush();
      inHighlight = false;
      i += endMarker.length;
    } else {
      buf += raw[i];
      i += 1;
    }
  }
  flush();
  return { plain, segments };
}

export function resolveSnippetColumnIndices(
  fields: readonly DocSearchField[] | undefined
): readonly number[] {
  const mapField = (f: DocSearchField): number | null => {
    switch (f) {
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
        return null;
      }
    }
  };
  if (!fields || fields.length === 0) {
    // Prefer body -> title -> tags -> aliases; never inspect column 4 (scope_tokens).
    return [1, 0, 2, 3];
  }
  const out: number[] = [];
  for (const field of fields) {
    const idx = mapField(field);
    if (idx !== null && !out.includes(idx)) out.push(idx);
  }
  return out.length > 0 ? out : [1, 0, 2, 3];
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
