export const MS_PER_DAY = 86_400_000;

const ISO_DATE_PREFIX_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;

/**
 * Strictly parses an ISO-8601 date (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm...`) into
 * a UTC day integer (days since 1970-01-01). Rejects impossible calendar dates
 * and uses `setUTCFullYear` to avoid two-digit year coercion.
 */
export function parseIsoDate(input: unknown): number | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  const match = ISO_DATE_PREFIX_RE.exec(trimmed);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(d.getTime() / MS_PER_DAY);
}

/** Formats a UTC day integer back into `YYYY-MM-DD`. */
export function formatIsoDate(dayNumber: number): string {
  const d = new Date(Math.trunc(dayNumber) * MS_PER_DAY);
  const rawYear = d.getUTCFullYear();
  const year =
    rawYear < 0
      ? `-${String(Math.abs(rawYear)).padStart(4, '0')}`
      : String(rawYear).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Runs add calendar days from `isoDate`, `deltaDays` within the records formula and workbook engine. */
export function addCalendarDays(
  isoDate: string,
  deltaDays: number
): string | null {
  const base = parseIsoDate(isoDate);
  if (base === null || !Number.isFinite(deltaDays)) return null;
  return formatIsoDate(base + Math.trunc(deltaDays));
}

/** Runs diff calendar days from `startIso`, `endIso` within the records formula and workbook engine. */
export function diffCalendarDays(
  startIso: string,
  endIso: string
): number | null {
  const start = parseIsoDate(startIso);
  const end = parseIsoDate(endIso);
  if (start === null || end === null) return null;
  return end - start;
}

export function getUtcDayOfWeek(dayNumber: number): number {
  return new Date(Math.trunc(dayNumber) * MS_PER_DAY).getUTCDay();
}

/** Runs get month grid days from `year`, `monthIndex0`, `weekStart` within the records formula and workbook engine. */
export function getMonthGridDays(
  year: number,
  monthIndex0: number,
  weekStart: 'monday' | 'sunday' = 'monday'
): readonly string[] {
  const first = new Date(0);
  first.setUTCFullYear(Math.trunc(year), Math.trunc(monthIndex0), 1);
  first.setUTCHours(0, 0, 0, 0);
  const firstDay = Math.floor(first.getTime() / MS_PER_DAY);
  const dow = getUtcDayOfWeek(firstDay);
  const offset = weekStart === 'sunday' ? dow : (dow + 6) % 7;
  const gridStart = firstDay - offset;
  const out: string[] = [];
  for (let i = 0; i < 42; i += 1) {
    out.push(formatIsoDate(gridStart + i));
  }
  return out;
}

/** Runs get week grid days from `anchorIso`, `weekStart` within the records formula and workbook engine. */
export function getWeekGridDays(
  anchorIso: string,
  weekStart: 'monday' | 'sunday' = 'monday'
): readonly string[] {
  const anchor = parseIsoDate(anchorIso);
  if (anchor === null) return [];
  const dow = getUtcDayOfWeek(anchor);
  const offset = weekStart === 'sunday' ? dow : (dow + 6) % 7;
  const start = anchor - offset;
  const out: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    out.push(formatIsoDate(start + i));
  }
  return out;
}
