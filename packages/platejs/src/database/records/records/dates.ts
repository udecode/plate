type WeekStart = 'monday' | 'sunday';

const DAY_MS = 86_400_000;
const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;

export const dateOf = (day: number): Date => new Date(Math.trunc(day) * DAY_MS);
/** Days since 1970-01-01. It reads years below 100 as they are, which `Date.UTC` does not. */
export const dayOf = (year: number, month: number, day = 1): number =>
  new Date(0).setUTCFullYear(year, month, day) / DAY_MS;

/** Formats a UTC day integer back into `YYYY-MM-DD`. */
export function formatIsoDate(dayNumber: number): string {
  const date = dateOf(dayNumber);
  const pad = (part: number, size: number) => String(part).padStart(size, '0');
  const year = date.getUTCFullYear();
  const [month, day] = [date.getUTCMonth() + 1, date.getUTCDate()];
  return `${year < 0 ? '-' : ''}${pad(Math.abs(year), 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}
/**
 * Strictly parses an ISO-8601 date (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm...`) into
 * a UTC day integer (days since 1970-01-01). Rejects impossible calendar dates.
 */
export function parseIsoDate(input: unknown): number | null {
  const match = typeof input === 'string' ? ISO_DATE.exec(input.trim()) : null;
  if (!match) return null;
  const [text, year, month, date] = match;
  const day = dayOf(Number(year), Number(month) - 1, Number(date));
  return text.startsWith(formatIsoDate(day)) ? day : null;
}

/** Runs add calendar days from `isoDate`, `deltaDays` within the records formula and workbook engine. */
export function addCalendarDays(
  isoDate: string,
  deltaDays: number
): string | null {
  const day = parseIsoDate(isoDate);
  return day === null || !Number.isFinite(deltaDays)
    ? null
    : formatIsoDate(day + Math.trunc(deltaDays));
}
/** Runs diff calendar days from `startIso`, `endIso` within the records formula and workbook engine. */
export function diffCalendarDays(
  startIso: string,
  endIso: string
): number | null {
  const [start, end] = [parseIsoDate(startIso), parseIsoDate(endIso)];
  return start === null || end === null ? null : end - start;
}

/** The first day of the week of `day`. */
export function weekOf(day: number, weekStart?: WeekStart): number {
  const weekday = dateOf(day).getUTCDay();
  return day - (weekStart === 'sunday' ? weekday : (weekday + 6) % 7);
}
export const daysFrom = (start: number, count: number): readonly number[] =>
  Array.from({ length: count }, (_, at) => start + at);
/** Runs get month grid days from `year`, `monthIndex0`, `weekStart` within the records formula and workbook engine. */
export const getMonthGridDays = (
  year: number,
  monthIndex0: number,
  weekStart?: WeekStart
): readonly string[] =>
  daysFrom(weekOf(dayOf(year, monthIndex0), weekStart), 42).map(formatIsoDate);
/** Runs get week grid days from `anchorIso`, `weekStart` within the records formula and workbook engine. */
export function getWeekGridDays(
  anchorIso: string,
  weekStart?: WeekStart
): readonly string[] {
  const day = parseIsoDate(anchorIso);
  return day === null
    ? []
    : daysFrom(weekOf(day, weekStart), 7).map(formatIsoDate);
}
