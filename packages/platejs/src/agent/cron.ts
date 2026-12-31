import { parseVixieCronField } from '../internal/edge-cron';

/** A cron expression, read as UTC. */
export type ParsedAutomationCron = Readonly<{
  daysOfMonth: readonly number[];
  daysOfWeek: readonly number[];
  /** Either day field is enough when no part of either one starts with `*`. */
  eitherDay: boolean;
  expression: string;
  /** When it runs on a day, in minutes after midnight. */
  minutesOfDay: readonly number[];
  months: readonly number[];
}>;

/** How close two runs may be. */
export const MIN_CRON_GAP_MINUTES = 5;

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
/** Two leap days on one weekday can be 40 years apart. */
const HORIZON_DAYS = 41 * 366;
/** Every kind of year next to every kind that can follow it: a calendar repeats after 28 years. */
const CALENDAR_DAYS = 29 * 366;
/** 1 January 2026, in days after the epoch. */
const EPOCH_2026 = 20_454;

const PRESETS: Readonly<Record<string, string>> = {
  '@daily': '0 0 * * *',
  '@hourly': '0 * * * *',
  '@weekly': '0 0 * * 0',
};

function runsOnDay(cron: ParsedAutomationCron, day: number): boolean {
  const date = new Date(day * DAY_MINUTES * MINUTE_MS);
  if (!cron.months.includes(date.getUTCMonth() + 1)) return false;
  const inMonth = cron.daysOfMonth.includes(date.getUTCDate());
  const inWeek = cron.daysOfWeek.includes(date.getUTCDay());
  return cron.eitherDay ? inMonth || inWeek : inMonth && inWeek;
}

function nextDay(cron: ParsedAutomationCron, fromDay: number): number | null {
  for (let day = fromDay; day < fromDay + HORIZON_DAYS; day += 1) {
    if (runsOnDay(cron, day)) return day;
  }
  return null;
}

/** The first run after a time, or `null` when there is none. */
export function computeNextAutomationRunMs(
  cron: ParsedAutomationCron,
  afterMs: number
): number | null {
  if (!Number.isFinite(afterMs)) return null;
  const after = Math.floor(afterMs / MINUTE_MS);
  const today = Math.floor(after / DAY_MINUTES);
  const run = (day: number | null, minute: number | undefined) =>
    day === null || minute === undefined
      ? null
      : (day * DAY_MINUTES + minute) * MINUTE_MS;

  const day = nextDay(cron, today);
  const later = cron.minutesOfDay.find(
    (minute) => day !== null && day * DAY_MINUTES + minute > after
  );
  return later === undefined
    ? run(nextDay(cron, today + 1), cron.minutesOfDay[0])
    : run(day, later);
}

/** The shortest gap between two runs. It is exact when it is below `minGapMinutes`. */
function shortestGapMinutes(
  cron: ParsedAutomationCron,
  firstDay: number,
  minGapMinutes: number
): number {
  const times = cron.minutesOfDay;
  const gaps = times.slice(1).map((time, index) => time - times[index]);
  const overnight = times[0] - Math.max(...times);
  if (DAY_MINUTES + overnight < minGapMinutes) {
    let last = firstDay;
    for (let day = last + 1; day < firstDay + CALENDAR_DAYS; day += 1) {
      if (!runsOnDay(cron, day)) continue;
      gaps.push((day - last) * DAY_MINUTES + overnight);
      if (day === last + 1) break;
      last = day;
    }
  }
  return Math.min(...gaps);
}

/**
 * Reads a five-field UTC cron expression, `@hourly`, `@daily` or `@weekly`.
 * It refuses one that never runs, and one with two runs closer than
 * `minGapMinutes`.
 */
export function parseCron(
  text: string,
  minGapMinutes = MIN_CRON_GAP_MINUTES
):
  | Readonly<{ cron: ParsedAutomationCron; ok: true }>
  | Readonly<{
      fault: 'impossible' | 'malformed' | 'too-frequent';
      ok: false;
      reason: string;
    }> {
  const malformed = (reason: string) =>
    ({ fault: 'malformed', ok: false, reason }) as const;
  if (!Number.isFinite(minGapMinutes)) {
    return malformed('The minimum interval must be a number of minutes.');
  }
  const trimmed = typeof text === 'string' ? text.trim() : '';
  const fields = (PRESETS[trimmed.toLowerCase()] ?? trimmed).split(/\s+/);
  if (fields.length !== 5) {
    return malformed(
      'Cron expression must have 5 UTC fields (min hour dom month dow).'
    );
  }

  const parsed: Array<
    Extract<ReturnType<typeof parseVixieCronField>, { ok: true }>
  > = [];
  for (const [index, [min, max]] of [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 6],
  ].entries()) {
    const field = parseVixieCronField(fields[index], min, max, {
      normalizeSevenToZero: index === 4,
    });
    if (!field.ok) return malformed(field.reason);
    parsed.push(field);
  }
  const [minutes, hours, daysOfMonth, months, daysOfWeek] = parsed;
  const cron: ParsedAutomationCron = {
    daysOfMonth: daysOfMonth.values,
    daysOfWeek: daysOfWeek.values,
    eitherDay: !daysOfMonth.wildcard && !daysOfWeek.wildcard,
    expression: fields.join(' '),
    minutesOfDay: hours.values.flatMap((hour) =>
      minutes.values.map((minute) => hour * 60 + minute)
    ),
    months: months.values,
  };

  const firstDay = nextDay(cron, EPOCH_2026);
  if (firstDay === null) {
    return {
      fault: 'impossible',
      ok: false,
      reason: 'Cron day-of-month never exists in any selected month.',
    };
  }
  const gap = shortestGapMinutes(cron, firstDay, minGapMinutes);
  return gap < minGapMinutes
    ? {
        fault: 'too-frequent',
        ok: false,
        reason: `Cron fires every ${gap}m, below the ${minGapMinutes}-minute minimum interval.`,
      }
    : { cron, ok: true };
}
