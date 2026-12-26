import {
  type InterchangeUrlRole,
  isCanonicalBlobUri,
  isSafeInterchangeCssValue,
  sanitizeInterchangeUrl,
} from '../interchange';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;
const TO_DATE_STRING_REGEX =
  /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4})$/;

/** Parse v53 `Date.prototype.toDateString()` values in UTC. */
export const parseLegacyDateValue = (text: string): string | undefined => {
  const match = TO_DATE_STRING_REGEX.exec(text.trim());

  if (!match) return undefined;
  const [, weekday, monthName, dayText, yearText] = match;
  const year = Number(yearText);
  const month = MONTHS.indexOf(monthName as (typeof MONTHS)[number]);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day ||
    WEEKDAYS[date.getUTCDay()] !== weekday
  ) {
    return undefined;
  }

  return `${yearText}-${String(month + 1).padStart(2, '0')}-${dayText}`;
};

const isAllowedMigrationBlobUrl = (trimmed: string): boolean =>
  isCanonicalBlobUri(trimmed) ||
  /^blob:https?:\/\/[^/\s]+\/[A-Za-z0-9._-]+$/i.test(trimmed);

export const validateMigrationUrl = (
  value: unknown,
  role: InterchangeUrlRole
): boolean => {
  if (typeof value !== 'string') return false;
  if (value === '') return true;
  const trimmed = value.trim();

  if (role === 'embed' && !/^https?:\/\//i.test(trimmed)) return false;
  if (role === 'media') {
    if (/^(?:data|mailto|tel):/i.test(trimmed)) return false;
    if (isAllowedMigrationBlobUrl(trimmed)) return true;
  }
  if (role === 'image' && isAllowedMigrationBlobUrl(trimmed)) return true;

  return sanitizeInterchangeUrl(value, role) !== null;
};

const isSafeQuotedFontFamilyList = (value: string): boolean => {
  const trimmed = value.trim();

  if (!trimmed) return false;

  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (const ch of trimmed) {
    const code = ch.charCodeAt(0);

    if (code <= 0x1f || code === 0x7f) return false;

    if (quote) {
      if (ch === '\\') return false;
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (quote !== null) return false;
  parts.push(current.trim());

  if (parts.length === 0) return false;

  for (const part of parts) {
    if (!part) return false;
    if (
      (part.startsWith('"') && part.endsWith('"') && part.length >= 2) ||
      (part.startsWith("'") && part.endsWith("'") && part.length >= 2)
    ) {
      if (part.slice(1, -1).includes(part[0])) return false;
      continue;
    }
    if (!isSafeInterchangeCssValue(part, 'fontFamily')) return false;
  }

  return true;
};

export const validateMigrationCssMark = (
  property: string,
  value: unknown
): boolean =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  (property === 'fontFamily'
    ? isSafeQuotedFontFamilyList(value)
    : isSafeInterchangeCssValue(value, property));
