import { parseVixieCronField } from '../../internal/edge-cron';
import {
  MAX_CRON_LIST_ITEMS,
  MAX_CRON_LOOKBACK_MINUTES,
  type ParsedCronExpression,
} from './model';

const MINUTE_MS = 60_000;
/** The days of each month in a leap year, so `0 0 29 2 *` is a date and `0 0 30 2 *` is none. */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function parseField(raw: string, min: number, max: number) {
  const isWeekday = max === 7;
  const parsed = parseVixieCronField(raw, min, max, {
    allowSingleStep: false,
    maxLength: 256,
    maxListItems: MAX_CRON_LIST_ITEMS,
    maxStep: isWeekday ? 7 : max - min + 1,
    normalizeSevenToZero: isWeekday,
    trimField: false,
    wildcardMax: isWeekday ? 6 : max,
  });
  return parsed.ok ? parsed : null;
}

/**
 * Reads a five-field UTC cron expression (`minute hour day month weekday`), or returns null.
 * When neither day field starts with `*`, a date that fits one of them is enough. Both 0 and 7 are Sunday.
 * A date that no year has, such as `0 0 30 2 *`, is refused.
 */
export function parseCronExpression(
  expression: string
): ParsedCronExpression | null {
  if (typeof expression !== 'string') return null;
  const trimmed = expression.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseField(fields[0], 0, 59);
  const hours = parseField(fields[1], 0, 23);
  const days = parseField(fields[2], 1, 31);
  const months = parseField(fields[3], 1, 12);
  const weekdays = parseField(fields[4], 0, 7);
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  const firstDay = Math.min(...days.values);
  const hasDate = months.values.some((m) => firstDay <= MONTH_DAYS[m - 1]);
  if (!days.wildcard && weekdays.wildcard && !hasDate) return null;
  return {
    daysOfMonth: days.valueSet,
    daysOfWeek: weekdays.valueSet,
    domWildcard: days.wildcard,
    dowWildcard: weekdays.wildcard,
    expression: trimmed,
    hours: hours.valueSet,
    minutes: minutes.valueSet,
    months: months.valueSet,
  };
}

function isDueAt(cron: ParsedCronExpression, ms: number): boolean {
  const date = new Date(ms);
  if (
    !cron.minutes.has(date.getUTCMinutes()) ||
    !cron.hours.has(date.getUTCHours()) ||
    !cron.months.has(date.getUTCMonth() + 1)
  ) {
    return false;
  }
  const isDay = cron.daysOfMonth.has(date.getUTCDate());
  const isWeekday = cron.daysOfWeek.has(date.getUTCDay());
  return cron.domWildcard || cron.dowWildcard
    ? isDay && isWeekday
    : isDay || isWeekday;
}
const minuteOf = (ms: number) => Math.floor(ms / MINUTE_MS) * MINUTE_MS;

/** Names a UTC minute, such as `2026-12-03T09:00Z`. */
export const formatUtcMinuteSlot = (utcMs: number): string =>
  `${new Date(minuteOf(utcMs)).toISOString().slice(0, 16)}Z`;

/** Whether a cron expression is due in the minute of `nowMs`. */
export function isCronDue(expression: string, nowMs: number): boolean {
  const parsed = Number.isFinite(nowMs) && parseCronExpression(expression);
  return parsed ? isDueAt(parsed, minuteOf(nowMs)) : false;
}

/** The name of the minute of `nowMs` when the expression is due in it, so each run happens once. */
export const computeCronSlotKey = (
  expression: string,
  nowMs: number
): string | null =>
  isCronDue(expression, nowMs) ? formatUtcMinuteSlot(nowMs) : null;

/** Every due minute after `afterMs`, up to `upToMs`. It looks back seven days at most, so a late tick misses nothing and stays cheap. */
export function enumerateDueCronSlots(
  expression: string,
  afterMs: number,
  upToMs: number,
  maxSlots = 60
): readonly string[] {
  const parsed =
    [afterMs, upToMs, maxSlots].every(Number.isFinite) &&
    parseCronExpression(expression);
  if (!parsed) return [];
  const most = Math.max(1, Math.min(1440, Math.floor(maxSlots)));
  const end = minuteOf(upToMs);
  const earliest = end - MAX_CRON_LOOKBACK_MINUTES * MINUTE_MS;
  const slots: string[] = [];
  let ms = Math.max(minuteOf(afterMs) + MINUTE_MS, earliest);
  for (; ms <= end && slots.length < most; ms += MINUTE_MS) {
    if (isDueAt(parsed, ms)) slots.push(formatUtcMinuteSlot(ms));
  }
  return slots;
}
