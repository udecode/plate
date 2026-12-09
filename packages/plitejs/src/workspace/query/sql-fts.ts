import { WorkspaceQueryError } from './errors';
import { parseFtsQuery } from './fts-text';
import type {
  DocSearchField,
  DocSearchSnippetSegment,
  FtsTokenizerSpec,
} from './types';

const FTS_FIELD_TO_COLUMN: Readonly<Record<DocSearchField, string>> = {
  aliases: 'aliases_text',
  body: 'body_text',
  tags: 'tags_text',
  title: 'title',
};
const FTS_STORE_FIELD_TO_COLUMN: Readonly<Record<DocSearchField, string>> = {
  aliases: 'aliases_text',
  body: 'body_text',
  tags: 'tags_text',
  title: 'title_fts',
};
const ALL_STORE_CONTENT_COLUMNS = 'title_fts body_text tags_text aliases_text';
const CANONICAL_FTS_FIELDS: readonly DocSearchField[] = [
  'title',
  'body',
  'tags',
  'aliases',
];

const escapeFtsToken = (tok: string): string => tok.replaceAll('"', '""');

const renderParsedFtsUserExpr = (
  rawQuery: string,
  options: Readonly<{
    prefix?: boolean;
    tokenizer?: FtsTokenizerSpec;
  }>
): string | null => {
  const tokenizer = options.tokenizer ?? 'unicode61';
  const prefix = options.prefix ?? true;
  const parsed = parseFtsQuery(rawQuery, tokenizer);
  const positives: string[] = [];

  for (const phrase of parsed.positivePhrases) {
    positives.push(`"${phrase.map(escapeFtsToken).join(' ')}"`);
  }
  for (const tok of parsed.positiveTerms) {
    const escaped = escapeFtsToken(tok);

    positives.push(
      tokenizer === 'trigram' || !prefix ? `"${escaped}"` : `"${escaped}"*`
    );
  }

  if (positives.length === 0) return null;

  const negatives: string[] = [];

  for (const phrase of parsed.negativePhrases) {
    negatives.push(`"${phrase.map(escapeFtsToken).join(' ')}"`);
  }
  for (const tok of parsed.negativeTerms) {
    negatives.push(`"${escapeFtsToken(tok)}"`);
  }

  const posExpr = positives.join(' ');

  if (negatives.length === 0) return posExpr;

  return `(${posExpr}) NOT (${negatives.join(' OR ')})`;
};

/** Validates and canonicalizes `DocSearchSpec.fields` (returns `null` when all four columns are searched). */
export const normalizeFtsSearchFields = (
  fields: readonly DocSearchField[] | undefined
): readonly DocSearchField[] | null => {
  if (fields === undefined) return null;
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'searchDocs fields must be a non-empty array of "title", "body", "tags", or "aliases".'
    );
  }

  const seen = new Set<DocSearchField>();

  for (const field of fields) {
    if (!Object.hasOwn(FTS_FIELD_TO_COLUMN, field)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Unknown FTS5 search field "${String(field)}".`
      );
    }
    seen.add(field);
  }

  if (seen.size === CANONICAL_FTS_FIELDS.length) return null;

  return Object.freeze(CANONICAL_FTS_FIELDS.filter((f) => seen.has(f)));
};

/**
 * Safely compiles arbitrary user search input into an FTS5 `MATCH` expression that
 * never throws SQLite FTS5 syntax errors (even on quotes, operators, punctuation, or NUL bytes).
 * Supports `"quoted phrases"`, whitespace-preceded `-term`/`-"phrase"` exclusions, automatic
 * CJK/Thai `Intl.Segmenter` word segmentation (for `unicode61`/`porter`), and optional column
 * scoping via `fields` (e.g. `['title']` -> `{title} : ("tok"*)`).
 * Returns `null` when no positive searchable tokens remain (or for `< 3`-codepoint trigram queries).
 */
export const compileFts5Query = (
  rawQuery: string,
  options: Readonly<{
    fields?: readonly DocSearchField[];
    prefix?: boolean;
    tokenizer?: FtsTokenizerSpec;
  }> = {}
): string | null => {
  const normalizedFields = normalizeFtsSearchFields(options.fields);
  const userExpr = renderParsedFtsUserExpr(rawQuery, options);

  if (userExpr === null) return null;
  if (normalizedFields === null) return userExpr;

  const cols = normalizedFields.map((f) => FTS_FIELD_TO_COLUMN[f]).join(' ');

  return `{${cols}} : (${userExpr})`;
};

/**
 * Internal store compiler targeting the physical FTS5 layout (`title_fts`, optional `scope_tokens`).
 * Scopes user expressions strictly to content columns whenever `scope_tokens` is present and
 * composes any sound `scopeExpr` via `(${userExpr}) AND (${scopeExpr})`.
 */
export const compileStoreFts5Query = (
  rawQuery: string,
  options: Readonly<{
    fields?: readonly DocSearchField[];
    hasScopeTokens?: boolean;
    prefix?: boolean;
    scopeExpr?: string | null;
    tokenizer?: FtsTokenizerSpec;
  }> = {}
): string | null => {
  const normalizedFields = normalizeFtsSearchFields(options.fields);
  const userExpr = renderParsedFtsUserExpr(rawQuery, options);

  if (userExpr === null) return null;

  let scopedUserExpr: string;

  if (normalizedFields !== null) {
    const cols = normalizedFields
      .map((f) => FTS_STORE_FIELD_TO_COLUMN[f])
      .join(' ');

    scopedUserExpr = `{${cols}} : (${userExpr})`;
  } else if (options.hasScopeTokens) {
    scopedUserExpr = `{${ALL_STORE_CONTENT_COLUMNS}} : (${userExpr})`;
  } else {
    scopedUserExpr = userExpr;
  }

  if (options.scopeExpr) {
    return `(${scopedUserExpr}) AND (${options.scopeExpr})`;
  }

  return scopedUserExpr;
};

let sentinelCounter = 0;

/** Creates a per-query collision-free snippet highlight sentinel pair that cannot collide with `ellipsis`. */
export const createSnippetSentinels = (
  ellipsis: string
): Readonly<{ close: string; open: string }> => {
  for (;;) {
    sentinelCounter = (sentinelCounter + 1) >>> 0;
    const rand = Math.floor(Math.random() * 0xff_ff_ff_ff)
      .toString(36)
      .padStart(6, '0');
    const tag = `${sentinelCounter.toString(36)}_${rand}`;
    const open = `\uE001<${tag}>\uE002`;
    const close = `\uE003</${tag}>\uE004`;

    if (!ellipsis.includes(open) && !ellipsis.includes(close)) {
      return Object.freeze({ close, open });
    }
  }
};

/** Parses sentinel-delimited FTS5 snippet output into XSS-safe structured segments and plain text. */
export const parseSnippetSegments = (
  raw: string,
  highlightStart: string,
  highlightEnd: string,
  openSentinel: string,
  closeSentinel: string
): Readonly<{
  segments: readonly DocSearchSnippetSegment[];
  text: string;
}> => {
  const segments: DocSearchSnippetSegment[] = [];
  let plain = '';
  let idx = 0;

  while (idx < raw.length) {
    const open = raw.indexOf(openSentinel, idx);

    if (open === -1) {
      const tail = raw.slice(idx);

      if (tail.length > 0) {
        segments.push(Object.freeze({ highlight: false, text: tail }));
        plain += tail;
      }
      break;
    }
    if (open > idx) {
      const before = raw.slice(idx, open);

      segments.push(Object.freeze({ highlight: false, text: before }));
      plain += before;
    }
    const contentStart = open + openSentinel.length;
    const close = raw.indexOf(closeSentinel, contentStart);

    if (close === -1) {
      const rest = raw.slice(contentStart);

      if (rest.length > 0) {
        segments.push(Object.freeze({ highlight: true, text: rest }));
        plain += `${highlightStart}${rest}${highlightEnd}`;
      }
      break;
    }
    const highlighted = raw.slice(contentStart, close);

    if (highlighted.length > 0) {
      segments.push(Object.freeze({ highlight: true, text: highlighted }));
      plain += `${highlightStart}${highlighted}${highlightEnd}`;
    }
    idx = close + closeSentinel.length;
  }

  return Object.freeze({
    segments: Object.freeze(segments),
    text: plain,
  });
};
