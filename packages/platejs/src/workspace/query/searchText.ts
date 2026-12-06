const WHITESPACE_RUN = /\s+/g;
const CRLF_OR_CR = /\r\n?/g;
const HORIZONTAL_SPACE_RUN = /[ \t]+/g;
const LINE_EDGE_SPACES = /[ \t]*\n[ \t]*/g;
const EXCESS_NEWLINES = /\n{3,}/g;
const WHITESPACE_CHAR = /\s/;
const TRAILING_WORD_BREAK = /\s[^\s]*$/;
const LITERAL_PUNCTUATION = /[^\p{L}\p{M}\p{N}\s]/u;
const HIGHLIGHT_TOKEN_RE = /[\p{L}\p{M}\p{N}]+/gu;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Relative date filter window for workspace search queries. */
export type SearchDateRange = 'any' | 'month' | 'today' | 'week';

/** Ordered recency buckets for grouping search results by `updatedAt`. */
export const RECENCY_GROUPS = [
  'Today',
  'Yesterday',
  'Past week',
  'Past 30 days',
  'Older',
] as const;

/** Label of one recency bucket in `RECENCY_GROUPS`. */
export type RecencyGroup = (typeof RECENCY_GROUPS)[number];

/** One contiguous highlighted or plain slice returned by `splitSearchHighlights`. */
export type SearchHighlightSegment = { matched: boolean; text: string };

const startOfLocalDay = (now: Date) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

/** Computes the local start-of-day epoch cutoff in milliseconds for a `SearchDateRange`, or `undefined` for `'any'`. */
export const updatedAfterForRange = (
  range: SearchDateRange,
  now: Date = new Date()
): number | undefined => {
  if (range === 'any') return undefined;

  const startOfToday = startOfLocalDay(now);

  if (range === 'today') return startOfToday;
  if (range === 'week') return startOfToday - 7 * DAY_MS;

  return startOfToday - 30 * DAY_MS;
};

/** Normalizes whitespace and caps document text cleanly on a word boundary for search previews. */
export const buildSearchPreview = (
  content: string | null | undefined,
  maxLength = 1400
): string | null => {
  if (!content || maxLength <= 0) return null;

  const normalized = content
    .replace(CRLF_OR_CR, '\n')
    .replace(HORIZONTAL_SPACE_RUN, ' ')
    .replace(LINE_EDGE_SPACES, '\n')
    .replace(EXCESS_NEWLINES, '\n\n')
    .trim();

  if (!normalized) return null;
  if (normalized.length <= maxLength) return normalized;

  let end = maxLength;
  const nextChar = normalized[maxLength];

  if (nextChar && !WHITESPACE_CHAR.test(nextChar)) {
    const lastBreak = normalized
      .slice(0, maxLength)
      .search(TRAILING_WORD_BREAK);

    if (lastBreak > Math.floor(maxLength * 0.5)) {
      end = lastBreak;
    }
  }

  return `${normalized.slice(0, end).trimEnd()}…`;
};

/** Splits text into matched and unmatched segments for case-insensitive search highlighting without regex injection. */
export const splitSearchHighlights = (
  text: string,
  query: string
): SearchHighlightSegment[] => {
  if (!text) return [];

  const needle = query.trim();

  if (!needle) return [{ matched: false, text }];

  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const terms =
    lowerText.includes(lowerNeedle) || LITERAL_PUNCTUATION.test(needle)
      ? [lowerNeedle]
      : [
          ...new Set(
            (lowerNeedle.match(HIGHLIGHT_TOKEN_RE) ?? []).filter(Boolean)
          ),
        ].sort((a, b) => b.length - a.length);

  if (terms.length === 0) return [{ matched: false, text }];

  const segments: SearchHighlightSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    let bestIndex = -1;
    let bestLength = 0;

    for (const term of terms) {
      const index = lowerText.indexOf(term, cursor);

      if (
        index !== -1 &&
        (bestIndex === -1 ||
          index < bestIndex ||
          (index === bestIndex && term.length > bestLength))
      ) {
        bestIndex = index;
        bestLength = term.length;
      }
    }

    if (bestIndex === -1) {
      segments.push({ matched: false, text: text.slice(cursor) });
      break;
    }

    if (bestIndex > cursor) {
      segments.push({ matched: false, text: text.slice(cursor, bestIndex) });
    }

    segments.push({
      matched: true,
      text: text.slice(bestIndex, bestIndex + bestLength),
    });
    cursor = bestIndex + bestLength;
  }

  return segments;
};

/** Extracts a bounded, word-snapped snippet centered around the first case-insensitive match of `query`. */
export const buildSearchSnippet = (
  content: string | null | undefined,
  query: string,
  maxLength = 120
): string | null => {
  const needle = query.trim();

  if (!content || !needle) return null;

  const normalized = content.replace(WHITESPACE_RUN, ' ').trim();

  if (!normalized) return null;

  const index = normalized.toLowerCase().indexOf(needle.toLowerCase());

  if (index === -1) return null;

  if (normalized.length <= maxLength) return normalized;

  const half = Math.max(0, Math.floor((maxLength - needle.length) / 2));
  let start = Math.max(0, index - half);
  let end = Math.min(normalized.length, start + maxLength);

  if (end - start < maxLength) {
    start = Math.max(0, end - maxLength);
  }

  if (start > 0) {
    const spaceAfter = normalized.indexOf(' ', start);

    if (spaceAfter !== -1 && spaceAfter < index && spaceAfter - start < 16) {
      start = spaceAfter + 1;
    }
  }

  if (end < normalized.length) {
    const spaceBefore = normalized.lastIndexOf(' ', end);

    if (spaceBefore > index + needle.length && end - spaceBefore < 16) {
      end = spaceBefore;
    }
  }

  const slice = normalized.slice(start, end).trim();

  return `${start > 0 ? '…' : ''}${slice}${end < normalized.length ? '…' : ''}`;
};

/** Classifies a timestamp into a `RecencyGroup` relative to `now`. */
export const recencyGroupFor = (
  updatedAt: Date | number,
  now: Date = new Date()
): RecencyGroup => {
  const timestamp = updatedAt instanceof Date ? updatedAt.getTime() : updatedAt;
  const startOfToday = startOfLocalDay(now);

  if (timestamp >= startOfToday) return 'Today';
  if (timestamp >= startOfToday - DAY_MS) return 'Yesterday';
  if (timestamp >= startOfToday - 7 * DAY_MS) return 'Past week';
  if (timestamp >= startOfToday - 30 * DAY_MS) return 'Past 30 days';

  return 'Older';
};

/** Groups search hits into non-empty recency buckets ordered from `'Today'` to `'Older'`. */
export const groupHitsByRecency = <T extends { updatedAt: Date | number }>(
  hits: readonly T[],
  now: Date = new Date()
): Array<{ group: RecencyGroup; items: T[] }> => {
  const buckets = new Map<RecencyGroup, T[]>();

  for (const hit of hits) {
    const group = recencyGroupFor(hit.updatedAt, now);
    const list = buckets.get(group);

    if (list) {
      list.push(hit);
    } else {
      buckets.set(group, [hit]);
    }
  }

  return RECENCY_GROUPS.flatMap((group) => {
    const items = buckets.get(group);

    return items && items.length > 0 ? [{ group, items }] : [];
  });
};
