import { sha256HexSync } from '../../core/sha256';
import { readSummaryField } from '../shape-filter';
import type { DocSummary, ShapeFilter } from '../types';
import type { FtsTokenizerSpec } from './types';

export const MAX_FTS_FILTER_FIELDS = 32;
const MAX_SCOPE_TOKENS_PER_QUERY = 32;
const MAX_SCOPE_IN_VALUES = 16;
const MAX_POSITIVE_CLAUSES = 32;
const MAX_NEGATIVE_CLAUSES = 16;

const CJK_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const CJK_RUN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu;
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const THAI_RE = /\p{Script=Thai}/u;
const LAO_RE = /\p{Script=Lao}/u;
const KHMER_RE = /\p{Script=Khmer}/u;
const MYANMAR_RE = /\p{Script=Myanmar}/u;
const TOKEN_WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const WORD_START_RE = /^[\p{L}\p{M}\p{N}]/u;
const SYNTHETIC_CJK_BREAK_RE =
  /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\uE001-\uE004])\u200B(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\uE001-\uE004])/gu;

const CJK_FINGERPRINT_PROBE = '产品路线图プロジェクトแผนงาน';

const segmenterCache = new Map<string, Intl.Segmenter | null>();

const getSegmenter = (locale: string): Intl.Segmenter | null => {
  if (segmenterCache.has(locale)) {
    return segmenterCache.get(locale) ?? null;
  }
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') {
    segmenterCache.set(locale, null);

    return null;
  }
  try {
    const seg = new Intl.Segmenter(locale, { granularity: 'word' });

    segmenterCache.set(locale, seg);

    return seg;
  } catch {
    segmenterCache.set(locale, null);

    return null;
  }
};

const localeForCjkRun = (run: string): string => {
  if (KANA_RE.test(run)) return 'ja';
  if (THAI_RE.test(run)) return 'th';
  if (LAO_RE.test(run)) return 'lo';
  if (KHMER_RE.test(run)) return 'km';
  if (MYANMAR_RE.test(run)) return 'my';

  return 'zh';
};

/**
 * Inserts invisible U+200B word boundaries into CJK/Thai runs using `Intl.Segmenter`
 * so SQLite `unicode61` and `porter` tokenizers index individual words without adding
 * visible ASCII spaces to snippets. Leaves non-CJK text and `trigram` indexes untouched.
 */
export const segmentFtsText = (
  text: string,
  tokenizer: FtsTokenizerSpec = 'unicode61'
): string => {
  if (
    tokenizer === 'trigram' ||
    text.length === 0 ||
    !CJK_SCRIPT_RE.test(text)
  ) {
    return text;
  }

  return text.replaceAll(CJK_RUN_RE, (run) => {
    const seg = getSegmenter(localeForCjkRun(run));

    if (!seg) return run;

    const parts: string[] = [];

    for (const item of seg.segment(run)) {
      if (item.segment.length > 0) {
        parts.push(item.segment);
      }
    }

    return parts.length > 1 ? parts.join('\u200B') : run;
  });
};

/** Removes synthetic U+200B boundaries inserted by `segmentFtsText` from FTS5 snippet output. */
export const stripSyntheticCjkBreaks = (text: string): string =>
  text.includes('\u200B') ? text.replaceAll(SYNTHETIC_CJK_BREAK_RE, '') : text;

/** Captures current runtime ICU segmentation behavior for `schemaFingerprint`. */
export const cjkSegmenterFingerprint = (tokenizer: FtsTokenizerSpec): string =>
  tokenizer === 'trigram'
    ? 'none'
    : segmentFtsText(CJK_FINGERPRINT_PROBE, tokenizer);

/** Parsed FTS5 user search query separating positive/negative terms and phrases. */
type ParsedFtsQuery = Readonly<{
  negativePhrases: ReadonlyArray<readonly string[]>;
  negativeTerms: readonly string[];
  positivePhrases: ReadonlyArray<readonly string[]>;
  positiveTerms: readonly string[];
}>;

const extractTokens = (text: string, tokenizer: FtsTokenizerSpec): string[] => {
  const segmented = segmentFtsText(text, tokenizer);
  const raw = segmented.match(TOKEN_WORD_RE);

  if (!raw || raw.length === 0) return [];
  if (tokenizer === 'trigram') {
    return raw.filter((tok) => Array.from(tok).length >= 3);
  }

  return raw;
};

/**
 * Parses user search input into positive/negative terms and phrases.
 * Supports `"quoted phrases"` and whitespace-preceded `-term` / `-"phrase"` exclusions.
 * Hyphenated words (`well-known`) remain positive tokens; unclosed quotes degrade safely to terms.
 */
export const parseFtsQuery = (
  rawQuery: string,
  tokenizer: FtsTokenizerSpec = 'unicode61'
): ParsedFtsQuery => {
  const positiveTerms: string[] = [];
  const positivePhrases: Array<readonly string[]> = [];
  const negativeTerms: string[] = [];
  const negativePhrases: Array<readonly string[]> = [];

  if (typeof rawQuery !== 'string') {
    return Object.freeze({
      negativePhrases,
      negativeTerms,
      positivePhrases,
      positiveTerms,
    });
  }

  const stripped = rawQuery.replaceAll('\0', ' ');
  const cleaned = (
    tokenizer === 'trigram' ? stripped : stripped.normalize('NFC')
  ).trim();

  if (cleaned.length === 0) {
    return Object.freeze({
      negativePhrases,
      negativeTerms,
      positivePhrases,
      positiveTerms,
    });
  }

  let positiveCount = 0;
  let negativeCount = 0;
  let i = 0;
  const len = cleaned.length;

  const pushPositiveTerm = (tok: string): void => {
    if (positiveCount >= MAX_POSITIVE_CLAUSES) return;
    positiveTerms.push(tok);
    positiveCount += 1;
  };

  const pushPositivePhrase = (toks: readonly string[]): void => {
    if (toks.length === 0 || positiveCount >= MAX_POSITIVE_CLAUSES) return;
    positivePhrases.push(Object.freeze([...toks]));
    positiveCount += 1;
  };

  const pushNegativeTokens = (toks: readonly string[]): void => {
    const first = toks[0];

    if (first === undefined || negativeCount >= MAX_NEGATIVE_CLAUSES) return;
    if (toks.length === 1) {
      negativeTerms.push(first);
    } else {
      negativePhrases.push(Object.freeze([...toks]));
    }
    negativeCount += 1;
  };

  while (i < len) {
    while (i < len && /\s/u.test(cleaned.charAt(i))) i += 1;
    if (i >= len) break;

    const ch = cleaned.charAt(i);

    // Whitespace-preceded exclusion: -term or -"phrase"
    if (ch === '-' && i + 1 < len) {
      const next = cleaned.charAt(i + 1);

      if (next === '"') {
        const closeQuote = cleaned.indexOf('"', i + 2);

        if (closeQuote !== -1) {
          const inner = cleaned.slice(i + 2, closeQuote);
          const toks = extractTokens(inner, tokenizer);

          pushNegativeTokens(toks);
          i = closeQuote + 1;
          continue;
        }
      } else if (WORD_START_RE.test(next)) {
        let end = i + 1;

        while (
          end < len &&
          !/\s/u.test(cleaned.charAt(end)) &&
          cleaned.charAt(end) !== '"'
        ) {
          end += 1;
        }
        const run = cleaned.slice(i + 1, end);
        const toks = extractTokens(run, tokenizer);

        pushNegativeTokens(toks);
        i = end;
        continue;
      }
    }

    // Quoted phrase: "..." (unclosed quote degrades safely to plain tokens)
    if (ch === '"') {
      const closeQuote = cleaned.indexOf('"', i + 1);

      if (closeQuote !== -1) {
        const inner = cleaned.slice(i + 1, closeQuote);
        const toks = extractTokens(inner, tokenizer);

        pushPositivePhrase(toks);
        i = closeQuote + 1;
        continue;
      }
      i += 1;
      continue;
    }

    // Plain positive run up to next whitespace or quote
    let end = i;

    while (
      end < len &&
      !/\s/u.test(cleaned.charAt(end)) &&
      cleaned.charAt(end) !== '"'
    ) {
      end += 1;
    }
    const run = cleaned.slice(i, end);

    for (const tok of extractTokens(run, tokenizer)) {
      pushPositiveTerm(tok);
    }
    i = end;
  }

  return Object.freeze({
    negativePhrases: Object.freeze(negativePhrases),
    negativeTerms: Object.freeze(negativeTerms),
    positivePhrases: Object.freeze(positivePhrases),
    positiveTerms: Object.freeze(positiveTerms),
  });
};

type ScalarScopeValue = boolean | number | string;

const isScalarScopeValue = (value: unknown): value is ScalarScopeValue =>
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

/** Encodes a `(fieldPath, scalarValue)` pair into an alphanumeric FTS5 scope token. */
const encodeScopeValueToken = (
  fieldPath: string,
  value: ScalarScopeValue
): string => {
  let typeTag: 'b' | 'n' | 's';
  let encoded: string;

  if (typeof value === 'string') {
    typeTag = 's';
    encoded = value;
  } else if (typeof value === 'boolean') {
    typeTag = 'b';
    encoded = value ? '1' : '0';
  } else {
    typeTag = 'n';
    encoded = String(Object.is(value, -0) ? 0 : value);
  }

  return `wqsc${sha256HexSync(`${fieldPath}\0${typeTag}\0${encoded}`).slice(0, 16)}`;
};

/**
 * Encodes a field-level marker indicating a document holds a scalar string at `fieldPath`.
 * Required for sound `contains` pre-filtering when `ShapeFilter` matches substrings on strings.
 */
const encodeScopeStringMarkerToken = (fieldPath: string): string =>
  `wqss${sha256HexSync(`${fieldPath}\0str_any`).slice(0, 16)}`;

/** Builds space-separated FTS5 scope tokens for a document's configured `ftsFilterFields`. */
export const buildScopeTokensForSummary = (
  summary: DocSummary,
  ftsFilterFields: readonly string[]
): string => {
  if (ftsFilterFields.length === 0) return '';

  const tokens = new Set<string>();

  for (const fieldPath of ftsFilterFields) {
    const found = readSummaryField(summary, fieldPath);

    if (!found.present) continue;
    const { value } = found;

    if (typeof value === 'string') {
      tokens.add(encodeScopeValueToken(fieldPath, value));
      tokens.add(encodeScopeStringMarkerToken(fieldPath));
    } else if (isScalarScopeValue(value)) {
      tokens.add(encodeScopeValueToken(fieldPath, value));
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (isScalarScopeValue(item)) {
          tokens.add(encodeScopeValueToken(fieldPath, item));
        }
      }
    }
  }

  if (tokens.size === 0) return '';

  return [...tokens].sort().join(' ');
};

/**
 * Soundly compiles supported `ShapeFilter` subsets over `ftsFilterFields` into an FTS5
 * `scope_tokens` boolean expression. Returns `null` when no sound pre-filter applies.
 * Callers must still evaluate the full SQL `WHERE` predicate for exactness.
 */
export const compileShapeFilterToFtsScope = (
  filter: ShapeFilter,
  ftsFilterFields: ReadonlySet<string>
): string | null => {
  if (ftsFilterFields.size === 0) return null;

  let remaining = MAX_SCOPE_TOKENS_PER_QUERY;

  const take = (count: number): boolean => {
    if (count > remaining) return false;
    remaining -= count;

    return true;
  };

  const visit = (node: ShapeFilter): string | null => {
    switch (node.op) {
      case 'eq': {
        if (!ftsFilterFields.has(node.field)) return null;
        if (!isScalarScopeValue(node.value)) return null;
        if (!take(1)) return null;

        return `scope_tokens : "${encodeScopeValueToken(node.field, node.value)}"`;
      }
      case 'contains': {
        if (!ftsFilterFields.has(node.field)) return null;
        if (!isScalarScopeValue(node.value)) return null;
        if (typeof node.value === 'string') {
          if (!take(2)) return null;
          const elemTok = encodeScopeValueToken(node.field, node.value);
          const strMarker = encodeScopeStringMarkerToken(node.field);

          return `(scope_tokens : "${elemTok}" OR scope_tokens : "${strMarker}")`;
        }
        if (!take(1)) return null;

        return `scope_tokens : "${encodeScopeValueToken(node.field, node.value)}"`;
      }
      case 'in': {
        if (!ftsFilterFields.has(node.field)) return null;
        if (
          node.values.length === 0 ||
          node.values.length > MAX_SCOPE_IN_VALUES
        ) {
          return null;
        }
        const uniqueTokens = new Set<string>();

        for (const val of node.values) {
          if (!isScalarScopeValue(val)) return null;
          uniqueTokens.add(encodeScopeValueToken(node.field, val));
        }
        if (uniqueTokens.size === 0 || !take(uniqueTokens.size)) return null;
        const clauses = [...uniqueTokens].map(
          (tok) => `scope_tokens : "${tok}"`
        );

        return clauses.length === 1
          ? (clauses[0] ?? null)
          : `(${clauses.join(' OR ')})`;
      }
      case 'or': {
        if (node.filters.length === 0) return null;
        const branches: string[] = [];

        for (const child of node.filters) {
          const compiled = visit(child);

          if (compiled === null) return null;
          branches.push(compiled);
        }

        return branches.length === 1
          ? (branches[0] ?? null)
          : `(${branches.join(' OR ')})`;
      }
      case 'and': {
        if (node.filters.length === 0) return null;
        const parts: string[] = [];

        for (const child of node.filters) {
          const compiled = visit(child);

          if (compiled !== null) {
            parts.push(compiled);
          }
        }
        if (parts.length === 0) return null;

        return parts.length === 1
          ? (parts[0] ?? null)
          : `(${parts.join(' AND ')})`;
      }
      default: {
        return null;
      }
    }
  };

  return visit(filter);
};
