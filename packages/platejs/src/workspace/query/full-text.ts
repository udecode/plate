import { compareStrings } from '../../internal/engine-kit';
import { type DocSummary, readSummaryField } from '../types';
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
const SNIPPET_MARKS = new RegExp(`([${SNIPPET_START}${SNIPPET_END}])`);

/** In the order of the FTS5 columns, which `bm25` and `snippet` count by. */
const FIELDS: readonly DocSearchField[] = ['title', 'body', 'tags', 'aliases'];

const CJK_SEPARATOR = '\u200B';
const CJK_SCRIPTS =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}';
const CJK = new RegExp(`[${CJK_SCRIPTS}]`, 'u');
const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const CJK_EDGE = new RegExp(
  `(?<=[${CJK_SCRIPTS}])(?=[${CJK_SCRIPTS}\\p{L}\\p{N}])|(?<=[\\p{L}\\p{N}])(?=[${CJK_SCRIPTS}])`,
  'gu'
);

/** Splits CJK text into single characters, because `unicode61` takes a whole run of them for one word. */
export const segmentCjk = (raw: string, separator = CJK_SEPARATOR): string =>
  raw.replaceAll(CJK_EDGE, separator);

export const stripSnippetMarks = (raw: string): string =>
  raw.replaceAll(SNIPPET_START, ' ').replaceAll(SNIPPET_END, ' ');

/** Reads `word`, `"a phrase"` and either of them after a minus. A part without a letter or a digit is no term. */
function readTerms(query: string) {
  const text = query
    // oxlint-disable-next-line no-control-regex -- FTS5 ends the text at a NUL, and the others split no word.
    .replaceAll(/[\u0000-\u001F\u007F]/g, ' ')
    .normalize('NFC');
  return [...text.matchAll(/(-?)(?:"([^"]*)"?|([^\s"]+))/g)]
    .map(([, minus, phrase, word]) => ({
      isNegated: minus === '-',
      isPhrase: phrase !== undefined,
      text: (phrase ?? word)
        .split(/\s+/)
        .filter((part) => WORD_CHARACTER.test(part))
        .join(' '),
    }))
    .filter((term) => term.text !== '');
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
  const isTrigram = options?.tokenizer === 'trigram';
  const hasPrefix = options?.prefix !== false && !isTrigram;
  const fields = [...new Set(options?.fields)];
  if (fields.some((field) => !FIELDS.includes(field))) return null;
  const columns = fields
    .map((field) => (field === 'title' ? field : `${field}_text`))
    .join(' ');
  const terms = readTerms(rawQuery);
  const wanted = terms.filter(({ isNegated }) => !isNegated);
  const unwanted = terms.filter(({ isNegated }) => isNegated);
  if (wanted.length === 0) return null;
  const match = (parts: typeof terms, glue: string) => {
    const expr = parts
      .map(({ isPhrase, text }) => {
        if (!isTrigram && CJK.test(text)) return `"${segmentCjk(text, ' ')}"`;
        return `"${text}"${hasPrefix && !isPhrase ? '*' : ''}`;
      })
      .join(glue);
    return columns ? `{${columns}} : (${expr})` : expr;
  };
  return unwanted.length === 0
    ? match(wanted, ' ')
    : `(${match(wanted, ' ')}) NOT (${match(unwanted, ' OR ')})`;
}

export const resolveWeights = (
  weights: DocSearchWeights | undefined
): readonly number[] =>
  FIELDS.map((field) => {
    const weight = weights?.[field] ?? 1;
    const isValid = Number.isFinite(weight) && weight >= 0;
    return isValid ? Math.min(1_000_000, weight) : 1;
  });

/** The FTS5 column that a snippet comes from. SQLite picks the best one for -1. */
export const snippetColumn = (
  fields: readonly DocSearchField[] | undefined
): number => (fields?.length === 1 ? FIELDS.indexOf(fields[0]) : -1);

const searchedText = (summary: DocSummary, field: DocSearchField): string => {
  if (field === 'title') return summary.title;
  if (field === 'body') return summary.bodyText ?? '';
  return (summary[field] ?? []).join(' ');
};

/** BM25 over nothing but these hits. The index of SQLite counts hidden rows too, which a score would give away. */
export function scoreHits(
  hits: readonly DocSearchHit[],
  query: string,
  fields: readonly DocSearchField[] | undefined,
  weights: DocSearchWeights | undefined
): DocSearchHit[] {
  const terms = readTerms(query)
    .filter(({ isNegated }) => !isNegated)
    .map(({ text }) => text.toLowerCase());
  const fieldWeights = resolveWeights(weights);
  const rows = hits.map(({ summary }) => {
    const texts = FIELDS.map((field) =>
      !fields?.length || fields.includes(field)
        ? searchedText(summary, field).toLowerCase()
        : ''
    );
    const all = texts.join(' ');
    const words = all.split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
    return { all, length: Math.max(1, words.length), texts };
  });
  const total = rows.reduce((sum, { length }) => sum + length, 0);
  const rarities = terms.map((term) => {
    const count = rows.filter(({ all }) => all.includes(term)).length;
    return Math.log(1 + (hits.length - count + 0.5) / (count + 0.5));
  });
  return hits.map((hit, index) => {
    const { length, texts } = rows[index];
    const norm = 1.2 * (0.25 + (0.75 * length * hits.length) / total);
    let score = 0;
    for (const [at, term] of terms.entries()) {
      const counts = texts.map((text) => text.split(term).length - 1);
      const count = counts.reduce((sum, n, i) => sum + n * fieldWeights[i], 0);
      score += rarities[at] * (count / (count + norm));
    }
    const rounded = Number(score.toFixed(6));
    return { ...hit, score: rounded === 0 ? 0 : -rounded };
  });
}

type SortValue = number | string | null;

function compareSorted(
  { direction, nulls }: QuerySortSpec,
  a: SortValue,
  b: SortValue
): number {
  const isDescending = direction === 'desc';
  if (a === null || b === null) {
    const side = Number(b === null) - Number(a === null);
    return (nulls ? nulls === 'last' : isDescending) ? -side : side;
  }
  const order =
    typeof a === 'number' && typeof b === 'number'
      ? a - b
      : compareStrings(String(a), String(b));
  return isDescending ? -order : order;
}

/** Sorts as `compileOrderBy` lets SQLite do it. */
export function sortHits(
  hits: readonly DocSearchHit[],
  orderBy: readonly QuerySortSpec[] | undefined
): DocSearchHit[] {
  const sorts = orderBy?.length ? orderBy.slice(0, 4) : [{ field: 'score' }];
  const read = (hit: DocSearchHit, field: string) =>
    field === 'score'
      ? hit.score
      : ((readSummaryField(hit.summary, field) ?? null) as SortValue);
  return hits.toSorted((a, b) => {
    for (const sort of sorts) {
      const [left, right] = [read(a, sort.field), read(b, sort.field)];
      const order = compareSorted(sort, left, right);
      if (order !== 0) return order;
    }
    return compareStrings(a.id, b.id);
  });
}

/** Splits a snippet at its marks. `plain` has the marks of the caller instead. */
export function parseSnippet(
  raw: string,
  highlightStart = '',
  highlightEnd = ''
): Readonly<{
  plain: string;
  segments: readonly DocSearchSnippetSegment[];
}> {
  const segments: DocSearchSnippetSegment[] = [];
  let plain = '';
  let highlight = false;
  for (const part of raw.split(SNIPPET_MARKS)) {
    const text = part.replaceAll(CJK_SEPARATOR, '');
    if (part === SNIPPET_START || part === SNIPPET_END) {
      highlight = part === SNIPPET_START;
    } else if (text) {
      segments.push({ highlight, text });
      plain += highlight ? `${highlightStart}${text}${highlightEnd}` : text;
    }
  }
  return { plain, segments };
}
