const LITERAL_PUNCTUATION = /[^\p{L}\p{M}\p{N}\s]/u;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const PATTERN_SYNTAX = /[$()*+.?[\\\]^{|}]/g;
const DAY_MS = 24 * 60 * 60 * 1000;

const toSearchLower = (text: string): string => {
  const normalized = text.replaceAll('\u0130', 'i');
  const lower = normalized.toLowerCase();
  if (lower.length === text.length) return lower;
  return Array.from(normalized, (char) => {
    const lowerChar = char.toLowerCase();
    return lowerChar.length === char.length ? lowerChar : char;
  }).join('');
};

/** Relative date range filter for workspace document search. */
export type SearchDateRange = 'any' | 'month' | 'today' | 'week';

/** Ordered recency bucket labels used to group workspace search hits. */
export const RECENCY_GROUPS = [
  'Today',
  'Yesterday',
  'Past week',
  'Past 30 days',
  'Older',
] as const;

/** Union of recency group labels from `RECENCY_GROUPS`. */
export type RecencyGroup = (typeof RECENCY_GROUPS)[number];

/** Text slice tagged with whether it matched the search query. */
export type SearchHighlightSegment = { matched: boolean; text: string };

const startOfLocalDay = (now: Date) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

/** Converts a relative `SearchDateRange` into a local cutoff timestamp in milliseconds. */
export const updatedAfterForRange = (
  range: SearchDateRange,
  now: Date = new Date()
): number | undefined => {
  if (range === 'any') return undefined;
  const days = range === 'today' ? 0 : range === 'week' ? 7 : 30;
  return startOfLocalDay(now) - days * DAY_MS;
};

/** Normalizes whitespace and trims document text into a bounded search preview. */
export const buildSearchPreview = (
  content: string | null | undefined,
  maxLength = 1400
): string | null => {
  if (!content || maxLength <= 0) return null;
  const normalized = content
    .replaceAll(/\r\n?/g, '\n')
    .replaceAll(/[ \t]+/g, ' ')
    .replaceAll(/ ?\n ?/g, '\n')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return null;
  if (normalized.length <= maxLength) return normalized;
  const cut = normalized.slice(0, maxLength);
  const isSplit = /\S/.test(normalized[maxLength]);
  const lastBreak = isSplit ? cut.search(/\s\S*$/) : -1;
  const isLate = lastBreak > Math.floor(maxLength * 0.5);
  return `${(isLate ? cut.slice(0, lastBreak) : cut).trimEnd()}…`;
};

/** Splits text into matched and unmatched segments for search query highlighting. */
export const splitSearchHighlights = (
  text: string,
  query: string
): SearchHighlightSegment[] => {
  if (!text) return [];
  const needle = query.trim();
  if (!needle) return [{ matched: false, text }];
  const lowerText = toSearchLower(text);
  const lowerNeedle = toSearchLower(needle);
  const isLiteral =
    lowerText.includes(lowerNeedle) || LITERAL_PUNCTUATION.test(needle);
  const terms = isLiteral ? [lowerNeedle] : (lowerNeedle.match(WORD) ?? []);
  // The longest term goes first, because a pattern takes the first alternative that fits.
  const pattern = terms
    .toSorted((a, b) => b.length - a.length)
    .map((term) => term.replaceAll(PATTERN_SYNTAX, String.raw`\$&`))
    .join('|');
  const segments: SearchHighlightSegment[] = [];
  const add = (matched: boolean, start: number, end: number) => {
    if (end > start) segments.push({ matched, text: text.slice(start, end) });
  };
  let cursor = 0;
  for (const match of lowerText.matchAll(new RegExp(pattern, 'g'))) {
    add(false, cursor, match.index);
    cursor = match.index + match[0].length;
    add(true, match.index, cursor);
  }
  add(false, cursor, text.length);
  return segments;
};

/** Extracts a query-centered plain-text snippet bounded to `maxLength` characters. */
export const buildSearchSnippet = (
  content: string | null | undefined,
  query: string,
  maxLength = 120
): string | null => {
  const needle = query.trim();
  if (!content || !needle) return null;
  const normalized = content.replaceAll(/\s+/g, ' ').trim();
  if (!normalized) return null;
  const index = toSearchLower(normalized).indexOf(toSearchLower(needle));
  if (index === -1) return null;
  if (normalized.length <= maxLength) return normalized;
  const half = Math.max(0, Math.floor((maxLength - needle.length) / 2));
  let start = Math.max(0, index - half);
  let end = Math.min(normalized.length, start + maxLength);
  start = Math.min(start, Math.max(0, end - maxLength));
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

/** Classifies an update timestamp into a human-readable `RecencyGroup`. */
export const recencyGroupFor = (
  updatedAt: Date | number,
  now: Date = new Date()
): RecencyGroup => {
  const timestamp = updatedAt instanceof Date ? updatedAt.getTime() : updatedAt;
  const age = (startOfLocalDay(now) - timestamp) / DAY_MS;
  if (age <= 0) return 'Today';
  if (age <= 1) return 'Yesterday';
  if (age <= 7) return 'Past week';
  return age <= 30 ? 'Past 30 days' : 'Older';
};

/** Groups search hits into non-empty recency buckets in display order. */
export const groupHitsByRecency = <T extends { updatedAt: Date | number }>(
  hits: readonly T[],
  now: Date = new Date()
): Array<{ group: RecencyGroup; items: T[] }> =>
  RECENCY_GROUPS.map((group) => ({
    group,
    items: hits.filter((hit) => recencyGroupFor(hit.updatedAt, now) === group),
  })).filter(({ items }) => items.length > 0);
